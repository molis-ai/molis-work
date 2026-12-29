import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential, partitionPluginScope, pluginPagesFor, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { MolisWorkLocalHost, resolveWebControlToken } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, openHomePluginStore, PREINSTALLED_PACKAGES, readHomePluginInstallations } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { createDesktopWebCore } from "@molis-ai/molis-work-app-desktop";
import { issuesActions, ISSUES_PLUGIN_ID, type CreatedIssue, type Issue } from "@molis-ai/molis-work-plugin-issues";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { openReadOnlyHomeSqlite } from "@molis-ai/molis-work-storage";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";

// Since batch 108 Issues runs in each partition it is added to (specs/unified-partition-plugins §4.2): its records are that partition's.
// Since 109-3 the Home's own plugin runtime runs only the platform's parts (Shelf), and a Host takes no Home fixture: its lifecycle is checked
// on that runtime itself.
const homeUser: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const user = (projectId: string): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["issues:read", "issues:write"] });
const space = (home: string, projectId: string) => ({ project_id: projectId, reference: molisWorkHostProjectReference({ databasePath: join(home, `${projectId}.sqlite`), projectId }) });
const input = { title: "跨入口记录", type: "bug", description: "  点击后没有反馈\n再次点击才出现。\n" };

// A valid PNG with a text chunk, large enough to exercise the real HTTP/MCP body path.
function attachedPng() {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const data = Buffer.from("Comment\0" + "capture context ".repeat(20000)), chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length); chunk.write("tEXt",4); data.copy(chunk,8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
  return {name:"screen.png",data_url:"data:image/png;base64,"+Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]).toString("base64")};
}

// Batch 113-4 ① + SLIM-05: Shelf is a fixed platform part (`ShelfPart`), and `home/home.db` holds the Home's install table lazily.
// A foreign-space database (`C-11`) is refused intact and never overwritten; once moved aside, the next request opens a clean table.
test("ISSUE-01 foreign-space home.db is refused intact and recovers once replaced (C-11)", async () => {
  const home = await mkdtemp(join(tmpdir(), "issue-start-retry-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }), token = resolveWebControlToken({ homeDirectory: home });
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const ordinary = () => fetch(`${origin}/api/settings/plugin-permissions/list`, { method: "POST",
    headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token }, body: "{}" });
  const directory = join(home, "home"), path = join(directory, "home.db");
  const { personalStorageSpace, releaseHeldHomeSqlite } = await import("@molis-ai/molis-work-storage");
  let clean: Buffer;
  const { db } = openHomePluginStore(home);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    clean = await readFile(path);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    db.prepare("UPDATE molis_storage_space SET space_id=?, descriptor=? WHERE singleton=1").run(foreign.spaceId, JSON.stringify(foreign));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally { db.close(); }
  releaseHeldHomeSqlite(home);
  const original = await readFile(path);
  try {
    // Reading the foreign-space home.db refuses intact and leaves the rejected file bytes unchanged.
    assert.throws(() => openHomePluginStore(home), { code: "actions.forbidden" });
    assert.throws(() => readHomePluginInstallations(home), { code: "actions.forbidden" });
    assert.deepEqual(await readFile(path), original);
    // Repair only the isolated fixture by replacing the foreign-space home.db with the clean Home snapshot; the rejected original remains intact beside it.
    await rename(path, join(directory, "rejected.db"));
    await rm(`${path}-wal`, { force: true });
    await rm(`${path}-shm`, { force: true });
    await writeFile(path, clean, { mode: 0o600 });
    releaseHeldHomeSqlite(home);
    const recovered = await ordinary();
    assert.equal(recovered.status, 200, await recovered.clone().text()); await recovered.text();
    // 129-6 ②: the Home's first open installed the release's preinstalled packages; nothing else is in the clean table.
    assert.deepEqual(readHomePluginInstallations(home).map(record => record.manifest.plugin_uuid).filter(id => !PREINSTALLED_PACKAGES.has(id)), [],
      "no Home plugin but the release's preinstalled ones is installed in the clean table");
    await host.homeActionClient().discover(homeUser);
    assert.deepEqual(await readFile(join(directory, "rejected.db")), original);
    await host.close();
    await assert.rejects(host.shelf!.ready(), { code: "actions.plugin_unavailable" });
  } finally {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("ISSUE-01 ISSUE-05 owned web server close finishes Shelf shutdown before its callback", async () => {
  const home = await mkdtemp(join(tmpdir(), "issue-owned-close-"));
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`, token = resolveWebControlToken({ homeDirectory: home });
    const response = await fetch(`${origin}/api/settings/plugin-permissions/list`, { method: "POST",
      headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token }, body: "{}" });
    assert.equal(response.status, 200, await response.clone().text()); await response.text();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (existsSync(join(home, "home", "home.db"))) {
      const db = openReadOnlyHomeSqlite(home, "home");
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").get()) {
          assert.deepEqual(new SqlitePluginRuntimeRepository(db).list().map(row => row.state).filter(state => state === "running"), [], "nothing is left running");
        }
      } finally { db.close(); }
    }
    const restarted = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    try { await restarted.shelf!.ready(); await restarted.homeActionClient().discover(homeUser); }
    finally { await restarted.close(); }
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

test("ISSUE-01 ISSUE-02 Issues starts once per project, keeps its records there and persists; a revoked run refuses writes", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "issue-runtime-")), a = space(home, "a"), b = space(home, "b");
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const catalogs = await Promise.all(Array.from({ length: 4 }, () => host.actionClient(a.reference).discover(user("a"))));
    for (const catalog of catalogs) {
      const own = catalog.filter(view => view.capability_id.startsWith("issues."));
      assert.equal(own.length, 12, "its actions, the search and the directory list it declares"); assert.ok(own.every(view => view.availability.available && view.provider.plugin_id === ISSUES_PLUGIN_ID));
    }
    const { install } = await partitionInstallation(host, a, ISSUES_PLUGIN_ID);
    assert.equal(install.install_id, ISSUES_PLUGIN_ID, "decision 70: the installation is the plugin UUID");
    assert.ok(catalogs[0]!.filter(view => view.capability_id.startsWith("issues.")).every(view => view.provider.plugin_install_id === install.install_id),
      "providers name the installation that owns their grants");
    // SLIM-20 / X1-11: check the frame a page can receive after the Host proves the Issue is readable.
    const bus = pluginPagesFor(home).events;
    const delivered = Promise.withResolvers<Extract<ShellEventFrame, { kind: "invalidate" }>>();
    const stop = bus.subscribe(bus.cursor, frame => {
      if (frame.kind === "invalidate" && frame.plugin_uuid === ISSUES_PLUGIN_ID && frame.partition_id === "a") delivered.resolve(frame);
    });
    const { creation_token: savedToken, ...saved } = await host.actionClient(a.reference).invoke(user("a"), issuesActions.create, input) as CreatedIssue;
    assert.equal(typeof savedToken, "string");
    try {
      const frame = await delivered.promise;
      assert.deepEqual(frame.topics, ["self"]);
      assert.deepEqual(frame.subjects, [{ kind: "issue", id: saved.id }]);
    } finally { stop(); }
    assert.ok(existsSync(partitionPluginScope(home, "a", ISSUES_PLUGIN_ID, install.install_id).libraryPath()), "the record is in project a's own library");
    await host.actionClient(b.reference).discover(user("b"));
    await assert.rejects(host.actionClient(b.reference).invoke(user("b"), issuesActions.read, { id: saved.id }), { code: "actions.missing" }, "project b has no such issue");
    // W1-b: a submitter or entry in the input is dropped; both come from the call, so the issue is the caller's own manual one.
    const named = await host.actionClient(a.reference).invoke(user("a"), issuesActions.create, { ...input, submitter_id: "forged", entered_via: "mcp" } as never) as Issue;
    assert.deepEqual([named.submitter_id, named.entered_via], [saved.submitter_id, saved.entered_via]);
    await host.actionClient(a.reference).invoke(user("a"), issuesActions.delete, { id: named.id });
    await assert.rejects(host.actionClient(a.reference).invoke({ ...user("a"), permissions: [] }, issuesActions.create, input), { code: "actions.forbidden" });
    await host.close(); host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    assert.deepEqual(await host.actionClient(a.reference).invoke(user("a"), issuesActions.read, { id: saved.id }), saved);
    const cancelled = new AbortController(); cancelled.abort();
    const fresh = new AbortController();
    // The dispatcher preserves AbortSignal.reason; a fresh nested signal must not mask its parent's cancellation.
    await assert.rejects(bindActionClient(host.actionClient(a.reference), () => ({ ...user("a"), signal: cancelled.signal }))
      .invoke(issuesActions.create, input, { signal: fresh.signal, beforeEffect: async () => {} }), error => error === cancelled.signal.reason);
    assert.equal((await host.actionClient(a.reference).invoke(user("a"), issuesActions.list, {}) as { items: Issue[] }).items.length, 1);
    const running = await partitionInstallation(host, a, ISSUES_PLUGIN_ID);
    running.platform.supervisor.revoke(ISSUES_PLUGIN_ID); await running.platform.runtime.stop(running.install.install_id);
    // Decision 92 ②: revoke followed by a normal stop switches this installed instance off.
    assert.equal(running.platform.runtime.get(running.install.install_id)?.state, "disabled");
    await assert.rejects(host.actionClient(a.reference).invoke(user("a"), issuesActions.create, input), { code: "actions.plugin_disabled" });
    await host.close(); host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    await host.actionClient(a.reference).discover(user("a"));
    const platform = await host.withProject(a.reference, runtime => runningPluginPlatform(runtime.store, "a", ISSUES_PLUGIN_ID));
    assert.ok(platform);
    // A partition's instance is turned off for the person by taking Issues out of the project's plugin list (project-catalog UPP tests);
    // a revoke of the running instance lasts for that run, and the next start finds the same installation and the same records.
    assert.equal(platform.supervisor.state(ISSUES_PLUGIN_ID)?.status, "running");
    assert.deepEqual(await host.actionClient(a.reference).invoke(user("a"), issuesActions.read, { id: saved.id }), saved);
    assert.equal(platform.runtime.get(install.install_id).installation_generation, install.installation_generation);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("ISSUE-02 ISSUE-04 revoked installation cannot commit a queued write or keep an old route alive", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "issue-revoke-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }), a = space(home, "a");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), logged: HostLogEntry[] = [], restore = captureHostLog(logged);
  try {
    await host.actionClient(a.reference).discover(user("a"));
    const { platform, install } = await partitionInstallation(host, a, ISSUES_PLUGIN_ID);
    const contribution = platform.runtime.contribution(install.install_id);
    assert.ok(contribution);
    const oldRoute = contribution?.routes?.find(route => route.route_id === "issues.create");
    const pending = host.actionClient(a.reference).invoke({ ...user("a"), validate_authority: async () => { entered.resolve(); await release.promise; } }, issuesActions.create, input);
    const refusal = assert.rejects(pending, { code: "actions.provider_changed" });
    await entered.promise;
    // The person stops Issues and switches issues:write off in the permission service (perm-11b).
    await platform.runtime.stop(install.install_id);
    await setServiceSwitch(host.permissions!.service, ISSUES_PLUGIN_ID, a.project_id, "issues:write", false); release.resolve(); await refusal;
    // BL-403: the Host routes requests to the running activation only. Held directly, the stopped activation's route is refused by
    // the Runtime with 403 before its handler runs, so nothing calls the refused client (no log line), and the list below shows the
    // write did not land.
    const answer = await within(Promise.resolve(oldRoute!.handle({ method: "POST", pathname: "/create", actor_id: LOCAL_PERSON_ACTOR_ID, params: {}, query: {}, body: input })));
    assert.notEqual(answer, PENDING);
    const { value } = answer as { value: { status: number; body: { code: string } } };
    assert.equal(value.status, 403);
    assert.equal(value.body.code, "actions.forbidden");
    assert.ok(!logged.some(entry => entry.event === "stopped_service_call" && entry.fields?.plugin_id === ISSUES_PLUGIN_ID
      && entry.fields.service === "actions" && entry.fields.method === "invoke"));
    await setServiceSwitch(host.permissions!.service, ISSUES_PLUGIN_ID, a.project_id, "issues:write", true); await platform.runtime.start(install.install_id);
    const list = await host.actionClient(a.reference).invoke(user("a"), issuesActions.list, {}) as { items: Issue[] };
    assert.equal(list.items.length, 0);
  } finally { restore(); release.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("ISSUE-03 ISSUE-06 ISSUE-07 ISSUE-09 real HTTP and an authorized MCP client share one project's records", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-entry-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const served = await serveTestHost(t, { home, host }), { origin, controlToken: token } = served, clientId = "runtime:issue-check";
  const project = await served.createProject("Issue 录入", [builtinPluginUuid("issues")]), base = `/projects/${project.project_id}/api/plugins/${ISSUES_PLUGIN_ID}`;
  const request = (path: string, body?: unknown, authorized = true) => fetch(origin + path, { method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", origin, referer: `${origin}/projects/${project.project_id}`,
      ...(authorized ? { "x-molis-work-control-token": token } : {}), "x-molis-work-idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const page = await request(`/projects/${project.project_id}`); assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(`data-work-surface="${ISSUES_PLUGIN_ID}"`));
  assert.ok(!html.includes("data-issue-composer"), "the server never draws the editor");
  assert.equal((await request(`${base}/create`, input, false)).status, 403);
  const image = attachedPng();
  assert.ok(image.data_url.length > 256_000);
  assert.equal((await request(`${base}/create`, {...input,images:[{...image,data_url:"https://example.com/x.png"}]})).status,400);
  // S-03: authenticated input is bounded in bytes, including multibyte text.
  assert.equal((await request(`${base}/create`, {title:"界".repeat(4*1024*1024)})).status,413);
  assert.equal((await request(`${base}/list`)).status,200);
  // W1-b: a field the create does not declare is dropped before the handler, so it is saved nowhere.
  const response = await request(`${base}/create`, {...input,images:[image],supplement:"removed-supplement"});
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json() as Issue;
  assert.doesNotMatch(JSON.stringify(saved), /removed-supplement/u);
  assert.deepEqual(saved.images,[image]); assert.equal("supplement" in saved.context,false);
  assert.equal(saved.entered_via, "manual"); assert.equal(saved.context.page?.url, `/projects/${project.project_id}`); assert.equal(saved.context.page?.provenance, "client_reported");
  const tooLargeDefault=await request("/api/settings/mcp/actions",{client_id:clientId,padding:"界".repeat(90000)});
  assert.equal(tooLargeDefault.status, 413);
  assert.equal((await tooLargeDefault.json() as { code: string }).code, "actions.input_too_large");
  changeMcpClientCredential(home, clientId, "connect");
  const before = await served.mcp(clientId, project.project_id);
  assert.equal((await before.client.discover(before.caller)).filter(view => view.capability_id.startsWith("issues.")).length, 0);
  const granted = Object.values(issuesActions).filter(action => action.action.audiences.includes("mcp"));
  await served.grant(clientId, project.project_id, granted.map(action => ({ capability_id: action.capability_id })));
  const { client: mcp, caller } = await served.mcp(clientId, project.project_id);
  const { creation_token: mcpToken, ...created } = await mcp.invoke(caller, issuesActions.create, { ...input, title: "MCP 录入", images:[image] }) as CreatedIssue;
  assert.equal(typeof mcpToken, "string");
  const mcpIssue = await host.actionClient(project.reference).invoke(user(project.project_id), issuesActions.read, { id: created.id }) as Issue;
  assert.deepEqual(created, mcpIssue); assert.deepEqual(mcpIssue.images,[image]);
  assert.equal("creation_token" in mcpIssue, false, "issues.read never discloses creation_token");
  assert.equal(mcpIssue.submitter_id, LOCAL_PERSON_ACTOR_ID); assert.equal(mcpIssue.entered_via, "mcp"); assert.equal(mcpIssue.context.page, null);
  await mcp.invoke(caller, issuesActions.update, { id: saved.id, title: "MCP 修改" });
  const after = await (await request(`${base}/read?id=${saved.id}`)).json() as Issue;
  assert.equal(after.title, "MCP 修改"); assert.deepEqual(after.images,[image]);
  assert.equal((await request(`${base}/update`, { id: saved.id, title: "过期页面" })).status, 200);
  assert.equal(((await (await request(`${base}/read?id=${saved.id}`)).json()) as Issue).title, "过期页面");
  await mcp.invoke(caller, issuesActions.delete, { id: mcpIssue.id });
  await served.revoke(clientId, project.project_id, [{ capability_id: issuesActions.create.capability_id }]);
  await assert.rejects(mcp.invoke(caller, issuesActions.create, input), { code: "mcp.action_revoked" });
  const remaining = await request(`${base}/list`);
  assert.equal((await remaining.json()).items.length, 1);
});

import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import test from "node:test";
import { syncBuiltinESMExports } from "node:module";
import { promises as fs } from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { directoryForHome, molisWorkHostProjectReference, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { COGNIA_ACTION_PERMISSIONS, cogniaActions } from "@molis-ai/molis-work-plugin-cognia";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import type { PluginDirectoryReadRequest, PluginDirectoryReadResult } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { deferred, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture, inPartition, partitionProbe } from "./fixtures/partition-plugin-fixture-b.js";
import { jobProbe } from "./fixtures/plugin-jobs.js";

const vaultOf = (home: string) => join(home, "vault");

function directoryProbe(name: string) {
  const probe = partitionProbe(name);
  probe.permissions.push("directory:read");
  probe.definition.manifest.permissions = [...probe.definition.manifest.permissions, { permission: "directory:read", reason: "Read a selected folder" }];
  let request: PluginDirectoryReadRequest = { grant_id: "missing" };
  // Offered to plugins too, so a plugin's call reaches the read and the service itself decides (RAC-663).
  probe.ask.action = { ...probe.ask.action, audiences: [...probe.ask.action.audiences, "plugin"] };
  probe.definition.manifest = { ...probe.definition.manifest, capabilities: { provides: [] } };
  probe.behavior.ask = async context => JSON.stringify(await context.services!.directory!.read(request));
  return { ...probe, reading: (value: PluginDirectoryReadRequest) => { request = value; } };
}

async function fixture(t: Parameters<typeof serveHomeRuntime>[0]) {
  const a = directoryProbe("directorya"), b = directoryProbe("directoryb");
  let chosen: string | null = null, prompt = "", picks = 0;
  let choose = async () => chosen;
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [a.definition, b.definition] } }, { chooseDirectory: async title => {
    picks++; prompt = title ?? ""; const path = await choose(); return path ? { status: "picked", path } : { status: "cancelled" };
  } });
  // Both probes run in each partition, as members of its main-library group instance (batch 109-3): a grant is chosen in a project, and
  // the person's calls reach the probes there. `space` is that project unless a test names another.
  const space = await f.project("Directory"), at = `/projects/${space.project_id}`;
  const regrant = (probe: typeof a, project = space) => grantPartitionFixture(f.host, project, probe.id, probe.permissions);
  await regrant(a); await regrant(b);
  const vault = join(f.home, "vault"), outside = join(f.home, "outside"); mkdirSync(vault); mkdirSync(outside);
  writeFileSync(join(vault, "inside.md"), "inside"); writeFileSync(join(outside, "secret.md"), "secret"); symlinkSync(outside, join(vault, "escape")); chosen = vault;
  const select = (prefix = at, body: unknown = { plugin_id: a.id }) => f.request(prefix + "/api/host/directory-grants", { method: "POST", body });
  const caller = (probe = a) => person(probe.permissions, space.project_id);
  const read = async (probe = a, context = caller(probe), project = space) => JSON.parse(
    await f.host.actionClient(project.reference).invoke(context, probe.ask, {}) as string) as PluginDirectoryReadResult;
  const listed = () => directoryForHome(f.home).list();
  const platform = async () => (await grantPartitionFixture(f.host, space, a.id)).platform;
  return { ...f, a, b, space, at, regrant, caller, platform, vault, select, read, listed, choice: (next: () => Promise<string | null>) => { choose = next; }, prompt: () => prompt, picks: () => picks };
}

test("S-83 SYS-15 OS selection is the only grant source; real Runtime reads reject traversal, symlinks and other identities", async t => {
  const f = await fixture(t);
  assert.equal((await f.select("", { path: f.home })).status, 400);
  assert.equal((await f.select("", { plugin_id: f.a.id, path: f.home })).status, 400);
  assert.equal(f.picks(), 0, "untrusted paths never reach the system picker");
  const response = await f.select(); assert.equal(response.status, 200, await response.clone().text());
  const grant = await response.json(); assert.equal(grant.root, realpathSync(f.vault)); assert.match(f.prompt(), /directorya/);
  f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
  assert.deepEqual(await f.read(), { outcome: "text", text: "inside", bytes: 6 });
  for (const path of [["..", "outside", "secret.md"], ["escape", "secret.md"], ["/etc"]]) {
    f.a.reading({ grant_id: grant.grant_id, path, kind: "text" }); assert.equal((await f.read()).outcome, "denied");
  }
  f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "bytes" });
  assert.deepEqual(await f.read(), { outcome: "bytes", data: Buffer.from("inside").toString("base64"), bytes: 6 });
  f.b.reading({ grant_id: grant.grant_id }); assert.equal((await f.read(f.b)).outcome, "denied");
  assert.equal((await f.read(f.a, { ...f.caller(), actor_id: "another-person" })).outcome, "denied");
  assert.equal((await f.a.contexts.at(-1)!.services!.directory!.read({ grant_id: grant.grant_id })).outcome, "denied", "outside a Runtime invocation");
  f.choice(async () => "relative"); assert.equal((await f.select()).status, 400);
  f.choice(async () => join(f.vault, "escape")); assert.equal((await f.select()).status, 400);
});

// RAC-664: a new activation of the same installation (a restart, an upgrade) keeps the person's grant (user 2026-10-25, decision 3).
test("S-83 SYS-15 RAC-664 grants stay in the selected project, go with its deletion, and outlive a new activation", async t => {
  const f = await fixture(t), p = await f.project("Directory owner"), q = await f.project("Other project");
  await f.regrant(f.a, p); await f.regrant(f.a, q);
  const response = await f.select(`/projects/${p.project_id}`); assert.equal(response.status, 200, await response.clone().text());
  const grant = await response.json(); f.a.reading({ grant_id: grant.grant_id });
  assert.equal((await f.read(f.a, person(f.a.permissions, p.project_id), p)).outcome, "directory");
  assert.equal((await f.read(f.a, person(f.a.permissions, q.project_id), q)).outcome, "denied");
  assert.equal((await f.read()).outcome, "denied", "nor in a third project");
  await projectDeletedHooksFor(f.home).clear("directory-grants", p.project_id);
  assert.equal((await f.read(f.a, person(f.a.permissions, p.project_id), p)).outcome, "denied");
  const spaceGrant = await (await f.select()).json(); f.a.reading({ grant_id: spaceGrant.grant_id });
  await f.regrant(f.a);
  assert.equal((await f.read()).outcome, "directory", "same installation, new activation: the grant stands until the person takes it back");
});

test("S-83 SYS-15 cancel, revoke and project deletion during selection cannot create a usable late grant", async t => {
  const f = await fixture(t);
  f.choice(async () => null); assert.deepEqual(await (await f.select()).json(), { status: "cancelled" });
  const entered = deferred(), release = deferred();
  f.choice(async () => { entered.resolve(); await release.promise; return f.vault; });
  const pending = f.select(); await entered.promise;
  const platform = await f.platform(); platform.supervisor.revoke(f.a.id); release.resolve();
  assert.equal((await pending).status, 403);
  await platform.supervisor.enable(f.a.id);
  await f.regrant(f.a);
  const project = await f.project("Deleted during selection"), began = deferred(), done = deferred();
  await f.regrant(f.a, project);
  const service = directoryForHome(f.home);
  const waiting = service.select({ plugin_id: f.a.id, actor_id: person([]).actor_id, project_id: project.project_id }, async () => {
    began.resolve(); await done.promise; return { status: "picked", path: f.vault };
  });
  await began.promise; await projectDeletedHooksFor(f.home).clear("directory-grants", project.project_id); done.resolve();
  await assert.rejects(waiting, { code: "actions.forbidden" });
});

for (const invalidation of ["cancel", "revoke", "withdraw"] as const) {
  test(`S-83 SYS-15 RAC-662 ${invalidation} during real file I/O never delivers the buffered file`, async t => {
    const f = await fixture(t), grant = await (await f.select()).json(), entered = deferred(), release = deferred();
    f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
    const originalOpen = fs.open;
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args);
      if (String(args[0]) === join(realpathSync(f.vault), "inside.md")) {
        const originalRead = handle.read.bind(handle);
        t.mock.method(handle, "read", async (...input: Parameters<typeof handle.read>) => {
          const result = await originalRead(...input); entered.resolve(); await release.promise; return result;
        });
      }
      return handle;
    });
    syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const controller = new AbortController();
    const pending = f.read(f.a, { ...f.caller(), signal: controller.signal });
    const rejected = assert.rejects(pending, { cancel: { message: "directory read cancelled" }, revoke: { code: "actions.forbidden" }, withdraw: { code: "plugin.grant_denied" } }[invalidation]);
    try {
      await entered.promise;
      if (invalidation === "cancel") controller.abort(new Error("directory read cancelled"));
      else if (invalidation === "revoke") (await f.platform()).supervisor.revoke(f.a.id);
      else assert.equal((await f.request(`/api/host/directory-grants/grant/${grant.grant_id}`, { method: "DELETE" })).status, 200);
    } finally { release.resolve(); }
    await rejected;
    assert.deepEqual((await f.listed()).flatMap(item => item.reads), [], "what was not delivered is not recorded");
  });
}

const notices = (home: string) => {
  const path = homeSqlitePath(home, "home");
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get()) return [];
    return db.prepare("SELECT content_json, arrived_at FROM notifications WHERE channel_id = 'directory-read'").all()
      .map(row => ({ ...JSON.parse(String(row.content_json)) as { text: OwnedTextRef }, arrived_at: String(row.arrived_at) }));
  } finally { db.close(); }
};

test("S-83 RAC-662 the person takes a grant back at once, and only on the platform's own page", async t => {
  const f = await fixture(t), grant = await (await f.select()).json(), p = await f.project("Grant list");
  f.a.reading({ grant_id: grant.grant_id });
  assert.equal((await f.read()).outcome, "directory");
  assert.equal((await f.select()).status, 200);
  assert.equal((await f.listed()).length, 1, "choosing the same folder again reuses the grant");
  for (const [path, method] of [[`/projects/${p.project_id}/api/host/directory-grants`, "GET"], [`/projects/${p.project_id}/api/host/directory-grants/grant/${grant.grant_id}`, "DELETE"]] as const) {
    assert.notEqual((await f.request(path, { method })).status, 200, `${method} from a project page`);
  }
  assert.equal((await f.request("/api/host/directory-grants/other/x", { method: "DELETE" })).status, 400);
  const page = await f.request(f.at + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: f.a.id } });
  assert.equal(page.status, 200, await page.clone().text());
  const headers = { "x-molis-plugin-page": (await page.json()).page_id as string };
  for (const [path, method] of [["/api/host/directory-grants", "GET"], [`/api/host/directory-grants/grant/${grant.grant_id}`, "DELETE"],
    [`/api/host/directory-grants/plugin/${encodeURIComponent(f.a.id)}`, "DELETE"]] as const) {
    assert.equal((await f.request(path, { method, headers })).status, 403, `${method} ${path} from a plugin's page`);
  }
  assert.equal((await f.listed()).length, 1, "the page took nothing back");
  const listed = await (await f.request("/api/host/directory-grants")).json();
  assert.deepEqual(listed.grants.map((item: { grant_id: string; root: string }) => [item.grant_id, item.root]), [[grant.grant_id, realpathSync(f.vault)]]);
  assert.equal("install_id" in listed.grants[0] || "inode" in listed.grants[0], false, "the page is not given the binding's internals");
  assert.deepEqual(await (await f.request(`/api/host/directory-grants/grant/${grant.grant_id}`, { method: "DELETE" })).json(), { revoked: 1 });
  assert.equal((await f.read()).outcome, "denied", "taken back: refused at once");
  const again = await (await f.select()).json(); f.a.reading({ grant_id: again.grant_id });
  assert.notEqual(again.grant_id, grant.grant_id);
  assert.deepEqual(await (await f.request(`/api/host/directory-grants/plugin/${encodeURIComponent(f.a.id)}`, { method: "DELETE" })).json(), { revoked: 1 });
  assert.equal((await f.read()).outcome, "denied", "all of the plugin's taken back");
});

const directoryRows = (home: string) => {
  const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
  try { return {
    grants: db.prepare("SELECT grant_id, scope_key, subject_key, capability, effect, origin, source, coverage_json, created_at FROM permission_grants WHERE capability LIKE 'plugin:dir:%' ORDER BY grant_id").all(),
  }; } finally { db.close(); }
};

test("S-83 PG049-STATUS-01 settings observes current identity and keeps prior read history without recording another read", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  f.a.reading({ grant_id: grant.grant_id });
  const fresh = await (await f.request("/api/host/directory-grants")).json();
  assert.equal(fresh.grants[0].directory_status, "current");
  assert.equal(fresh.grants[0].read_count, 0);
  // A grant of a plugin in the partition's main-library group is that project's, not one for every space: only a per-partition plugin's is (batch 108).
  assert.equal(fresh.grants[0].project_id, f.space.project_id);
  assert.equal(fresh.grants[0].every_space, false);
  assert.deepEqual(notices(f.home), []);
  assert.equal((await f.read()).outcome, "directory");
  const before = directoryRows(f.home), told = notices(f.home), [recorded] = await f.listed();
  for (const state of ["current", "changed"] as const) {
    if (state === "changed") { renameSync(f.vault, f.vault + "-old"); symlinkSync(f.vault + "-old", f.vault); }
    for (let view = 0; view < 2; view++) {
      const response = await f.request("/api/host/directory-grants"); assert.equal(response.status, 200);
      const { grants } = await response.json();
      assert.equal(grants[0].directory_status, state);
      assert.equal(grants[0].grant_id, grant.grant_id);
      assert.equal(grants[0].read_count, 1);
      assert.equal(grants[0].last_read_at, recorded!.last_read_at);
      assert.deepEqual(grants[0].reads, recorded!.reads);
      for (const secret of ["install_id", "actor_id", "device", "inode"]) assert.equal(secret in grants[0], false);
      assert.deepEqual(directoryRows(f.home), before, "viewing status preserves the grant and its previous reads");
      assert.deepEqual(notices(f.home), told, "viewing is not a plugin read or a notification");
    }
  }
});

for (const change of ["missing", "symlink"] as const) {
  test(`S-83 PG049-STATUS-02 PG049-STATUS-03 ${change} is visible before the first plugin read, which refuses as changed without auto-revoking the person's permanent grant (C-03, P2-02)`, async t => {
    const f = await fixture(t), grant = await (await f.select()).json();
    f.a.reading({ grant_id: grant.grant_id });
    renameSync(f.vault, f.vault + "-old");
    if (change === "symlink") symlinkSync(f.vault + "-old", f.vault);
    const before = directoryRows(f.home), response = await f.request("/api/host/directory-grants");
    assert.equal(response.status, 200);
    const { grants } = await response.json();
    assert.equal(grants.length, 1);
    assert.equal(grants[0].directory_status, "changed");
    assert.equal(grants[0].read_count, 0, "not even one plugin read has happened");
    assert.deepEqual(directoryRows(f.home), before, "status does not revoke or rebind the stored grant");
    assert.deepEqual(notices(f.home), []);
    assert.equal((await f.read()).outcome, "changed", "the existing live read refuses a missing or symlinked folder (C-03)");
    assert.equal((await f.listed()).length, 1, "Decision 70 / P2-02: transient ENOENT or symlink never forges a human caller to auto-revoke the permanent grant");
    assert.equal((await f.read()).outcome, "changed", "reads keep refusing while the directory stays missing or symlinked (C-03)");
    assert.deepEqual(notices(f.home), [], "refused reads create no notices");
    // Restoring the real directory at the same canonical path allows the retained permanent grant to work again.
    if (change === "symlink") rmSync(f.vault);
    renameSync(f.vault + "-old", f.vault);
    assert.equal((await f.listed())[0]!.directory_status, "current");
    assert.equal((await f.read()).outcome, "directory");
  });
}

test("S-83 Decision 70: real directory recreated at the same canonical path keeps its UPS grant (no inode invalidation)", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  f.a.reading({ grant_id: grant.grant_id });
  renameSync(f.vault, f.vault + "-old");
  mkdirSync(f.vault);
  writeFileSync(join(f.vault, "fresh.md"), "fresh");
  assert.equal((await f.listed())[0]!.directory_status, "current");
  assert.equal((await f.read()).outcome, "directory");
});

test("S-83 PG049-STATUS-03 an invalid grant stays withdrawable and an explicit new choice authorizes the replacement", async t => {
  const f = await fixture(t), old = await (await f.select()).json();
  renameSync(f.vault, f.vault + "-old"); symlinkSync(f.vault + "-old", f.vault);
  assert.equal((await f.listed())[0]!.directory_status, "changed");
  assert.deepEqual(await (await f.request(`/api/host/directory-grants/grant/${old.grant_id}`, { method: "DELETE" })).json(), { revoked: 1 });
  f.a.reading({ grant_id: old.grant_id }); assert.equal((await f.read()).outcome, "denied");
  rmSync(f.vault); mkdirSync(f.vault);
  const fresh = await (await f.select()).json();
  assert.notEqual(fresh.grant_id, old.grant_id);
  assert.equal((await f.listed())[0]!.directory_status, "current");
  assert.equal((await (await f.select()).json()).grant_id, fresh.grant_id, "a current same-folder choice still reuses the grant");
  f.a.reading({ grant_id: fresh.grant_id }); assert.equal((await f.read()).outcome, "directory");
});

test("S-83 RAC-663 a background caller reads with the grant; every read is recorded and told, another person or plugin gets nothing", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
  assert.equal((await f.read()).outcome, "text");
  assert.equal((await f.read(f.a, { ...f.caller(), audience: "mcp", actor_id: "mcp-client" })).outcome, "text", "an MCP client acting for the person (user 2026-10-25, B)");
  f.a.reading({ grant_id: grant.grant_id, path: ["..", "outside", "secret.md"], kind: "text" });
  assert.equal((await f.read()).outcome, "denied", "outside the folder");
  f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
  assert.equal((await f.read(f.a, { ...f.caller(), actor_id: "another-person" })).outcome, "denied");
  f.b.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
  assert.equal((await f.read(f.b)).outcome, "denied");
  // Another plugin calling this one's action is not a source the person allowed; the installation's own call (its scheduled wake-up) is.
  const viaPlugin = async (from: typeof f.a) => JSON.parse(await from.contexts.at(-1)!.services!.actions!.invoke(f.a.ask, {}) as string) as PluginDirectoryReadResult;
  f.a.reading({ grant_id: grant.grant_id, path: ["inside.md"], kind: "text" });
  assert.equal((await viaPlugin(f.b)).outcome, "denied", "another plugin's direct call");
  const [listed] = await f.listed();
  assert.equal(listed!.read_count, 3, "the refused callers left no read on the grant");
  assert.deepEqual(listed!.reads.map(read => [read.origin, read.outcome]), [["person", "denied"], ["mcp", "text"], ["person", "text"]]);
  assert.equal(listed!.reads[1]!.caller, "mcp-client");
  const told = notices(f.home);
  assert.equal(told.length, 3, "one for each kind of read of the day: who began it and how it ended");
  // PG049-N01: the saved template reflects the real result; values remain separate for current-language rendering.
  assert.deepEqual(told.map(notice => "key" in notice.text && notice.text.key).sort(), [
    "workbench.assistant-directory.denied-person", "workbench.assistant-directory.read-mcp", "workbench.assistant-directory.read-person",
  ]);
  for (const notice of told) {
    assert.ok("key" in notice.text);
    assert.deepEqual(notice.text.args, [{ name: "plugin", kind: "text", text: "directorya" }, { name: "folder", kind: "text", text: "vault" }]);
  }
  assert.doesNotMatch(JSON.stringify([listed, told]), /inside\.md|secret/, "no file names or content in the record or the notice");
});

// RAC-666: a kept job is one call for its whole life; its reads are told again in each hour. Its call to the installation's own
// plugin-audience action (what a scheduled wake-up is) reads as the installation's own background work.
test("S-83 RAC-666 a kept background job reads with the grant, and the person is told again in each hour it reads", async t => {
  const job = inPartition(jobProbe("directoryjob", "project")), own = { ...job.note, capability_id: "directoryjob.read-own" };
  let request: PluginDirectoryReadRequest = { grant_id: "missing" };
  job.permissions.push("directory:read");
  job.definition.manifest = { ...job.definition.manifest, actions: [...job.definition.manifest.actions!, own],
    permissions: [...job.definition.manifest.permissions, { permission: "directory:read", reason: "Read a selected folder" }] };
  const start = job.definition.start;
  job.definition.start = async context => {
    const contribution = await start(context);
    return { ...contribution, actions: [...contribution.actions!, { ...own, handle: async () => JSON.stringify(await context.services!.directory!.read(request)) }] };
  };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [job.definition] } }, { chooseDirectory: async () => ({ status: "picked", path: vaultOf(f.home) }) });
  // The job's plugin runs in each partition (batch 109-3): its folder is chosen, and its job kept, in a project.
  const project = await f.project("Directory job");
  await grantPartitionFixture(f.host, project, job.id, job.permissions);
  mkdirSync(vaultOf(f.home)); writeFileSync(join(vaultOf(f.home), "inside.md"), "inside");
  const grant = await (await f.request(`/projects/${project.project_id}/api/host/directory-grants`, { method: "POST", body: { plugin_id: job.id } })).json();
  request = { grant_id: grant.grant_id, path: ["inside.md"], kind: "text" };
  const outcomes: string[] = [], arrivals: string[][] = [];
  job.behavior.work = async context => {
    const read = async () => { outcomes.push((await context.services!.directory!.read(request)).outcome); };
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const look = () => { arrivals.push(notices(f.home).map(notice => notice.arrived_at)); };
    try {
      await read(); look(); await read(); look();
      outcomes.push((JSON.parse(await context.services!.actions!.invoke(own, { id: "own" }) as string) as PluginDirectoryReadResult).outcome);
      t.mock.timers.tick(61 * 60_000); await read(); look();
    } finally { t.mock.timers.reset(); }
  };
  assert.equal(await f.host.actionClient(project.reference).invoke(person(job.permissions, project.project_id), job.keep, { id: "scan" }), "kept");
  await job.kept[0]!.done;
  assert.deepEqual(outcomes, ["text", "text", "text", "text"]);
  const [listed] = await directoryForHome(f.home).list();
  assert.deepEqual(listed!.reads.map(read => read.origin), ["background", "background", "background", "background"], "every read of the job is recorded");
  const told = notices(f.home);
  assert.deepEqual(arrivals[1], arrivals[0], "the job's first hour once");
  assert.equal(new Set(arrivals.map(times => times.at(-1))).size, 2, "and again an hour later");
  assert.ok(told.every(({ text }) => "key" in text && text.key === "workbench.assistant-directory.read-background"));
});

test("S-83 RAC-665 a folder moved away or replaced by a symlink is refused as changed without deleting the permanent grant, and explicit UPS deny blocks reads immediately (C-03, P2-02)", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  f.a.reading({ grant_id: grant.grant_id });
  renameSync(f.vault, f.vault + "-moved"); symlinkSync(f.vault + "-moved", f.vault);
  assert.equal((await f.read()).outcome, "changed");
  assert.equal((await f.read()).outcome, "changed", "C-03 keeps refusing every read while replaced by a symlink");
  assert.equal((await f.listed()).length, 1, "P2-02: permanent grant is retained until the person manually revokes it");
  rmSync(f.vault); renameSync(f.vault + "-moved", f.vault);
  assert.equal((await f.read()).outcome, "directory", "restored real directory resumes using the permanent grant");

  // Explicit UPS `deny` on `plugin:dir:<root>` must immediately override the allow row (`P2-02`, `C-09`).
  const permissions = f.host.permissions!.service;
  const deny = await permissions.recordGrant(
    { principal: { kind: "human", entry: "workbench" }, project_id: f.space.project_id },
    {
      scope: { kind: "partition", partitionId: f.space.project_id },
      subjectKey: `plugin:${f.a.id}`,
      capability: `plugin:dir:${grant.root}`,
      origin: "explicit_grant",
      effect: "deny",
    },
  );
  assert.equal((await f.read()).outcome, "denied", "explicit UPS deny refuses directory reads immediately");
  await permissions.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: f.space.project_id }, deny.grantId);
  assert.equal((await f.read()).outcome, "denied", "revoking an explicit deny does not silently re-grant without re-picking");
});

test("S-83 RAC-664 Decision 70: a disabled installation reads nothing (C-09), while uninstall keeps UPS grants for same-UUID reinstall", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  f.a.reading({ grant_id: grant.grant_id });
  const platform = await f.platform();
  // Switched off the way the retired Home route did it (a fixture is no catalog plugin a project can take off): its activation revoked, then stopped.
  platform.supervisor.revoke(f.a.id); await platform.runtime.stop(platform.supervisor.state(f.a.id)!.install_id!);
  await assert.rejects(f.read(), (error: unknown) => error instanceof Error && "code" in error && ["actions.missing", "actions.stopped", "actions.provider_changed", "actions.plugin_unavailable"].includes(String(error.code)), "a disabled plugin's action is not called");
  assert.equal((await f.listed()).length, 1, "the grant waits for the next activation");
  await platform.supervisor.enable(f.a.id); await f.regrant(f.a);
  assert.equal((await f.read()).outcome, "directory");
  const oldInstall = platform.supervisor.installation(f.a.id)!;
  platform.supervisor.revoke(f.a.id);
  await platform.runtime.uninstall(oldInstall.install_id, { retain_private_data: true });

  assert.equal((await f.listed()).length, 1, "Decision 70: uninstall never clears permanent UPS directory grants");
  // Reinstalling the same plugin UUID gets a new installation_generation and seamlessly reuses its existing UPS directory grant without re-picking.
  const reinstalled = platform.runtime.install({ definition: f.a.definition, deployment: "local", grants: [...f.a.permissions] });
  assert.notEqual(reinstalled.install.installation_generation, oldInstall.installation_generation);
  await platform.runtime.start(reinstalled.install.install_id);
  await platform.supervisor.start([{ definition: f.a.definition, grants: [...f.a.permissions] }]);
  await platform.supervisor.enable(f.a.id);
  await f.regrant(f.a);
  assert.equal((await f.read()).outcome, "directory", "reinstalled same UUID seamlessly reuses the existing directory grant");
});

test("F-hc2-07 S-83 directory read refuses a file larger than the 8 MiB limit before allocating a buffer", async t => {
  const f = await fixture(t), grant = await (await f.select()).json();
  const huge = join(f.vault, "oversized.txt");
  writeFileSync(huge, Buffer.alloc(8 * 1024 * 1024 + 1));
  f.a.reading({ grant_id: grant.grant_id, path: ["oversized.txt"], kind: "text" });
  const result = await f.read();
  assert.equal(result.outcome, "too-large");
});

// S-83, UPP-15 (batch 108, user 2026-11-26「照规格迁进本人设置」): Cognia runs in each partition, and the folders the person lets it read are
// the person's, like their settings (spec §4.2 第 4 条): kept at the Home in no project, read by its instance in every space it is added
// to, kept when the space it was chosen in goes; never another person's, and gone at once when the person takes it back.
test("S-83 UPP-15 a per-partition plugin's folder grant is the person's: chosen in one space, read in another, kept when that space goes, refused to another person", async t => {
  const home = mkdtempSync(join(tmpdir(), "directory-person-level-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" }), directories = directoryForHome(home);
  t.after(async () => { await host.close(); rmSync(home, { recursive: true, force: true }); });
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: COGNIA_ACTION_PERMISSIONS };
  const inA = bindActionClient(host.actionClient(molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" })), () => caller);
  const vault = join(home, "shared-vault"); mkdirSync(vault); writeFileSync(join(vault, "note.md"), "Shared evidence");
  await inA.invoke(cogniaActions.workspace, {}); // the person has Cognia open in a: its instance there asks for the folder
  const grant = await directories.select({ plugin_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6", project_id: "a", actor_id: caller.actor_id }, async () => ({ status: "picked", path: vault }));
  assert.ok(grant);
  assert.equal((await directories.list()).find(row => row.grant_id === grant.grant_id)?.project_id, null, "kept at the Home, in no project");
  const elsewhere = molisWorkHostProjectReference({ databasePath: join(home, "b.sqlite"), projectId: "b" });
  const inB = bindActionClient(host.actionClient(elsewhere), () => ({ ...caller, project_id: "b" }));
  const note = async () => Buffer.from((await inB.invoke(cogniaActions.scan, { grant_id: grant.grant_id, path: "." })).files.find(row => row.path === "note.md")!.data!, "base64").toString();
  assert.equal(await note(), "Shared evidence", "chosen in a, read by Cognia in b");
  await projectDeletedHooksFor(home).clear("directory-grants", "a");
  assert.equal(await note(), "Shared evidence", "the space it was chosen in going does not take the person's grant");
  const another = bindActionClient(host.actionClient(elsewhere), () => ({ ...caller, actor_id: "another-person", project_id: "b" }));
  await assert.rejects(another.invoke(cogniaActions.scan, { grant_id: grant.grant_id, path: "." }), { code: "cognia.directory_unavailable" }, "another person reads nothing with it");
  directories.revoke({ grant_id: grant.grant_id }, caller);
  await assert.rejects(inB.invoke(cogniaActions.scan, { grant_id: grant.grant_id, path: "." }), { code: "cognia.directory_unavailable" }, "taken back: refused in every space");
});

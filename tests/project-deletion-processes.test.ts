import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryActions, MEMORY_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/memory";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, molisWorkHostProjectReference, projectDeletedHooksFor, registerAgentSessionsProjectDeletion, type ProjectDeletedOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { homeBusinessTree } from "./fixtures/home-storage-files.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

/**
 * What deleting a project does when the process that deletes it is not the one that has every service: another process
 * holds the Agent runtime (memory lives in it), a Host only forwards to the one that runs it (the stdio MCP's), or the
 * process is only a catalog (the CLI, the uninstaller) with no memory or search service at all. The owner steps that
 * cannot run there stay pending in the receipt for a Host that can; a demo rebuild leaves them to it instead of waiting.
 */
const deletion = (id: string, key = `delete-${id}`) => ({ project_id: id, actor_id: "test-user", delete_confirmed: true, idempotency_key: key });
const pendingOwners = (receipt: { owner_steps: ReadonlyArray<{ owner_id: string; state: string }> }) => receipt.owner_steps.filter(step => step.state === "pending").map(step => step.owner_id);

async function assertDeferred(home: string, ownerId: string, recorded?: string | null) {
  const owner = projectDeletedHooksFor(home).owners().find(entry => entry.id === ownerId);
  assert.ok(owner?.check);
  await assert.rejects(async () => owner.check!(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as { code?: string }).code, "host.project_deleted_deferred");
    assert.equal((error as { elsewhere?: boolean }).elsewhere, true);
    if (recorded !== undefined) assert.equal(recorded, error.message, "the receipt records this owner's deferral");
    return true;
  });
}
/** Compare the full snapshots, including bytes, without writing database contents to the CI log on failure. */
function assertUnchanged(home: string, before: ReturnType<typeof homeBusinessTree>, message: string) {
  const after = homeBusinessTree(home);
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = [...paths].filter(file => !isDeepStrictEqual(before[file], after[file]));
  assert.deepEqual(changed, [], message);
}
function recorder(id: string) {
  const calls: string[] = [];
  const owner: ProjectDeletedOwner = { id, label: null, clear(projectId) { calls.push(projectId); } };
  return { owner, calls };
}
async function scratchHome(t: TestContext): Promise<{ home: string }> {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-processes-"));
  const home = join(directory, "home");
  await withMolisWorkProjectCatalog({ homeDirectory: home }, () => undefined);
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  return { home };
}
/** The Home as an app that has run in it leaves it: an Agent runtime directory and a search index. */
async function ranBefore(home: string): Promise<void> {
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "0.0.0" },
    storageRoot: join(home, "agent-runtime"), modelConfiguration: async () => { throw new Error("Runtime presence must not call a model"); } });
  await adapter.close();
  openTextSearchIndex({ homeDirectory: home }).close();
}
/**
 * Another process holding the Home's Agent runtime, the way a running Molis Work does (`tests/fixtures/agent-storage-owner.ts`
 * opens the runtime through the Agent Host's public entry). It also tells whether the runtime was free: this rejects when
 * some other process, this one included, already holds it.
 */
async function holdAgentRuntime(home: string): Promise<{ release(): Promise<void> }> {
  const script = fileURLToPath(new URL("./fixtures/agent-storage-owner.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", script, home], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let errors = "";
  child.stderr?.on("data", data => { errors += String(data); });
  const release = async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, "exit"); child.kill("SIGKILL"); await exited; }
  };
  try {
    const [message] = await Promise.race([once(child, "message"), once(child, "exit").then(() => { throw new Error(errors || "the process holding the runtime exited"); })]);
    if (message.code) throw new Error(message.code);
    assert.deepEqual(message, { ready: true });
  } catch (error) { await release(); throw error; }
  return { release };
}

test("RAC-105-A-07: a Home Host without an adopted Agent defers existing SDK cleanup while retaining exclusive ownership", { timeout: 180_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  await ranBefore(home);
  // This is a business Host whose transport did not adopt the Agent service. A forwarding stdio has no Home Host.
  const forwarding = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = forwarding.configurePersonalPlanning(home, forwarding.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  t.after(() => forwarding.close());
  const gone = ((await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "要删除的项目", actor_id: "test-user" })))).project_id;

  const deferred = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));

  assert.equal(deferred.deletion.cleanup_state, "pending");
  assert.deepEqual(pendingOwners(deferred.deletion), ["memory", "agent-sessions"], "every other owner cleared; memory and the conversations wait for the executor");
  assert.deepEqual(JSON.parse(deferred.deletion.owner_steps.find(step => step.owner_id === "agent-sessions")?.error!), { code: "host.project_deleted_deferred", text_key: "workbench.project-settings.error.cleanup-elsewhere" });
  assert.deepEqual(JSON.parse(deferred.deletion.owner_steps.find(step => step.owner_id === "memory")?.error!), { code: "host.project_deleted_deferred", text_key: "workbench.project-settings.error.cleanup-elsewhere" });
  for (const owner of ["agent-sessions", "memory"]) await assertDeferred(home, owner);
  await assert.rejects(holdAgentRuntime(home), /agent.storage_busy/, "an idle Home Host already excludes a second execution process");

  // This Home Host ends; the Web server becomes the executor after the original owner actually closes:
  // it finishes what another process left, without anyone asking.
  await forwarding.close();
  withCatalog = withMolisWorkProjectCatalog;
  const executor = new MolisWorkLocalHost({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: executor, controlToken: "project-deletion-processes-0123456789", deletionSweepMs: 100 });
  withCatalog = executor.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog;
  t.after(async () => { await new Promise<void>(resolve => { server.close(() => resolve()); }); await executor.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const deadline = Date.now() + 120_000;
  while ((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjectDeletions())).find(item => item.project_id === gone)?.cleanup_state !== "complete" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  const finished = (await withCatalog({ homeDirectory: home }, catalog => catalog.listProjectDeletions())).find(item => item.project_id === gone);
  assert.equal(finished?.cleanup_state, "complete", finished?.cleanup_error ?? "");
  assert.deepEqual(finished?.owner_steps.filter(step => step.owner_id === "memory" || step.owner_id === "agent-sessions").map(step => [step.owner_id, step.state, step.error]), [["memory", "complete", null], ["agent-sessions", "complete", null]]);
});

test("RAC-105-A-09: a forwarding stdio with no resident refuses binding and deletion without changing the Home or occupying its runtime", { timeout: 180_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  await ranBefore(home);
  const project = (await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "要删除的项目", actor_id: "test-user" })));
  const before = homeBusinessTree(home);
  // As apps/desktop/launchers/mcp/server.ts builds it: the Runtime's Home and the resident Host's address, so every action
  // is forwarded to that Host and this process runs none.
  const server = new MolisWorkServer("runtime", null, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: "project-deletion-processes", host_declares_stable: true } },
    undefined, "http://127.0.0.1:1");
  t.after(() => server.close());
  const call = async (name: string, args: Record<string, unknown>) => (await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as
    { result: { isError: boolean; content: Array<{ text: string }> } }).result;

  const bound = await call("molis_work_v1_context_bind", { project_id: project.project_id });
  assert.equal(bound.isError, true, bound.content[0]?.text);
  assert.match(bound.content[0]?.text ?? "", /actions.service_unavailable/);
  const deleted = await call("molis_work_v1_project_delete", { project_id: project.project_id, delete_confirmed: true, idempotency_key: "mcp-forwarding-delete" });
  assert.equal(deleted.isError, true, deleted.content[0]?.text);
  assert.match(deleted.content[0]?.text ?? "", /actions.service_unavailable/);
  assertUnchanged(home, before, "the forwarding entry has no local Catalog or business fallback");
  assert.equal(existsSync(project.database_path), true);
  assert.deepEqual((await withCatalog({ homeDirectory: home }, catalog => catalog.listRuntimeContextBindings())), []);
  assert.deepEqual((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjectDeletions())), []);
  const free = await holdAgentRuntime(home).catch((error: Error) => error);
  assert.ok(!(free instanceof Error), `the tool call did not take the Agent runtime from the resident Host (${free instanceof Error ? free.message.slice(0, 200) : ""})`);
  if (!(free instanceof Error)) await free.release();
});

test("RAC-105-A-07: a real SDK owner refuses Host and Catalog startup; after release a pending memory receipt finishes through the next Host", { timeout: 180_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  let host: MolisWorkLocalHost | undefined;
  const gone = ((await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "要删除的项目", actor_id: "test-user" })))).project_id;
  const held = await holdAgentRuntime(home);
  t.after(async () => { await held.release(); await host?.close(); });
  const before = homeBusinessTree(home);
  assert.throws(() => { host = new MolisWorkLocalHost({ homeDirectory: home }); }, { code: "storage.owner.busy" });
  assertUnchanged(home, before, "a refused Host initializes no business owner");
  await assert.rejects(openMolisWorkProjectCatalog({ homeDirectory: home }), { code: "storage.owner.busy" });
  assertUnchanged(home, before, "the refused standalone Catalog changes no Home business bytes");
  await held.release();

  const deferred = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));
  assert.equal(deferred.deletion.cleanup_state, "pending");
  assert.deepEqual(pendingOwners(deferred.deletion), ["memory", "agent-sessions"], "the other owners finished; memory and the conversations wait for the process that has the runtime");
  const step = deferred.deletion.owner_steps.find(item => item.owner_id === "memory");
  assert.deepEqual(JSON.parse(step?.error!), { code: "host.project_deleted_deferred", text_key: "workbench.project-settings.error.cleanup-elsewhere" });
  await assertDeferred(home, "memory");
  assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjects())).some(project => project.project_id === gone), false);

  host = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  ensureSystemAgentService(host, home, withCatalog);
  const finished = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));
  assert.equal(finished.replayed, true);
  assert.equal(finished.deletion.cleanup_state, "complete");
  assert.deepEqual(finished.deletion.owner_steps.filter(item => item.owner_id === "memory" || item.owner_id === "agent-sessions").map(item => [item.owner_id, item.state, item.error]), [["memory", "complete", null], ["agent-sessions", "complete", null]]);
});

test("a Host whose runtime has already started clears the memory step itself, whatever transport it serves", { timeout: 180_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  const gone = ((await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ project_id: "project-onboarding-00000000-0000-4000-8000-000000000001", display_name: "要删除的项目", actor_id: "test-user" })))).project_id;
  const seedHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  withCatalog = seedHost.configurePersonalPlanning(home, seedHost.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const client = async (host: MolisWorkLocalHost) => bindActionClient(host.actionClient(molisWorkHostProjectReference({ projectId: gone, databasePath: (await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(gone))).database_path })), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: gone, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  try {
    await ensureSystemAgentService(seedHost, home, withCatalog).ready;
    const actions = await client(seedHost);
    assert.equal((await actions.invoke(memoryActions.write, { text: "本项目周报先写风险" })).outcome, "written");
    assert.equal((await actions.invoke(memoryActions.write, { spaces: ["*"], text: "个人回答使用短段落" })).outcome, "written");
  } finally { await seedHost.close(); withCatalog = withMolisWorkProjectCatalog; }
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  try {
    // No transport adopted the service (no catalog owner), but something needed the runtime, so this process holds it.
    const service = ensureSystemAgentService(host, home);
    await service.ready;
    const result = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject({ ...deletion(gone), actor_id: "runtime:codex:project-deletion" })));

    assert.equal(result.deletion.cleanup_state, "complete", "waiting for another process could never help: this one holds the runtime");
    assert.deepEqual(result.deletion.owner_steps.filter(step => step.owner_id === "memory" || step.owner_id === "agent-sessions").map(step => [step.owner_id, step.state, step.error]), [["memory", "complete", null], ["agent-sessions", "complete", null]]);
    // Reuse the public fixed project identity only after cleanup, so current-authority reads can inspect what was kept for it.
    (await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ project_id: gone, display_name: "重新建立的项目", actor_id: "test-user" })));
    ensureSystemAgentService(host, home, withCatalog);
    assert.deepEqual((await (await client(host)).invoke(memoryActions.list, { spaces: [gone] })).items, []);
    assert.deepEqual((await (await client(host)).invoke(memoryActions.list, { spaces: ["*"] })).items.map(item => item.text), ["个人回答使用短段落"]);
  } finally { await host.close(); }
});

/** What the last upkeep saw among what is used in this project alone. */
const tidyId = (project: string) => JSON.stringify({ spaces: [project], character_id: null });

for (const adopted of [false, true]) test(`RAC-105-A-07: a Host clears ledger-only project notes without starting an SDK (${adopted ? "adopted Agent" : "no Agent service"})`, { timeout: 60_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  t.after(() => host.close());
  if (adopted) ensureSystemAgentService(host, home, withCatalog);
  const gone = ((await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "要删除的项目", actor_id: "test-user" })))).project_id;
  const ledger = openMemoryLedger({ homeDirectory: home });
  t.after(() => ledger.close());
  ledger.saveTask("tidy", "web-user", tidyId(gone), { fingerprint: "seen" }, new Date().toISOString());
  assert.ok(ledger.task("tidy", "web-user", tidyId(gone)));

  const result = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));

  assert.equal(result.deletion.cleanup_state, "complete");
  assert.equal(ledger.task("tidy", "web-user", tidyId(gone)), null, "the ledger forgot the project");
  assert.deepEqual(readdirSync(join(home, "agent-runtime")).filter(name => ![
    ".molis-runtime-owner.db", ".molis-runtime-owner.db-journal", ".molis-runtime-owner.db-wal", ".molis-runtime-owner.db-shm",
  ].includes(name)), [], "the early owner exists, but no SDK data was initialized to clear the ledger");
});

for (const entry of ["unknown", "technical-link"] as const) test(`RAC-105-A-07: ${entry} runtime data cannot be mistaken for owner-only bookkeeping during memory preflight`, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const project = (await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "保留的记忆", actor_id: "test-user" })));
  const ledger = openMemoryLedger({ homeDirectory: home }), marker = tidyId(project.project_id);
  const file = join(home, "agent-runtime", entry === "unknown" ? "unknown-sdk-entry" : ".molis-runtime-owner.db-wal");
  try {
    ledger.saveTask("tidy", "web-user", marker, { fingerprint: "original" }, new Date().toISOString());
    if (entry === "unknown") writeFileSync(file, "original unknown runtime bytes");
    else symlinkSync(join(home, "missing-target"), file);
    const before = homeBusinessTree(home);
    if (entry === "unknown") {
      await assert.rejects(projectDeletedHooksFor(home).ready(), { code: "host.project_deleted_deferred", elsewhere: true });
      await assertDeferred(home, "memory");
    }
    else await assert.rejects(projectDeletedHooksFor(home).ready(), { code: "storage.owner.invalid" });
    assertUnchanged(home, before, "checking runtime ownership leaves every business file unchanged");
    assert.ok(ledger.task("tidy", "web-user", marker), "an unresolved runtime never clears ledger history");
    assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(project.project_id))).project_id, project.project_id);
  } finally { rmSync(file, { force: true }); ledger.close(); await host.close(); }
});

test("a Host finishes the deletions other processes left pending, as it starts and while it runs", { timeout: 60_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  const projects = await withCatalog({ homeDirectory: home }, catalog => Promise.all(["先留下的项目", "后留下的项目"].map(async name =>
    (await catalog.createProject({ display_name: name, actor_id: "test-user" })).project_id)));
  const late = recorder("test-late");
  let ready = false;
  const owner: ProjectDeletedOwner = { ...late.owner, clear(projectId) { late.calls.push(projectId); if (!ready) throw new Error("还没有清好"); } };
  const dispose = projectDeletedHooksFor(home).register(owner);
  t.after(dispose);
  const receipt = async (projectId: string) => (await withCatalog({ homeDirectory: home }, catalog => catalog.listProjectDeletions())).find(item => item.project_id === projectId);
  const settled = async (projectId: string) => {
    const deadline = Date.now() + 20_000;
    while ((await receipt(projectId))?.cleanup_state !== "complete" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    return (await receipt(projectId))?.cleanup_state;
  };
  // Another process deleted it before this Host started.
  assert.equal(((await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(projects[0]!))))).deletion.cleanup_state, "pending");

  ready = true;
  const executor = new MolisWorkLocalHost({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: executor, controlToken: "project-deletion-processes-0123456789", deletionSweepMs: 100 });
  withCatalog = executor.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog;
  t.after(async () => { await new Promise<void>(resolve => { server.close(() => resolve()); }); await executor.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  assert.equal(await settled(projects[0]!), "complete", "starting the Host finished the receipt without anyone asking for it");

  // Another process deletes while this Host runs: its next tick finishes that too.
  ready = false;
  assert.equal(((await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(projects[1]!))))).deletion.cleanup_state, "pending");
  ready = true;
  assert.equal(await settled(projects[1]!), "complete", "a deletion made while the Host runs is finished without a restart");
  assert.deepEqual([...new Set(late.calls)].sort(), [...projects].sort());
});

for (const boundary of ["before", "after"]) test(`ARF-1 crash ${boundary} staging the project resumes from the same durable receipt`, async t => {
  const home = await mkdtemp(join(tmpdir(), "project-stage-crash-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const create = (display_name: string) => catalog.createProject({ display_name, actor_id: "test" });
  const project = await create("To delete"), kept = await create("To keep");
  catalog.close();
  const input = { project_id: project.project_id, actor_id: "test", delete_confirmed: true, idempotency_key: "same-delete" };
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const [home, boundary, input] = process.argv.slice(1);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (!String(to).includes("/.deleting-")) return rename(from, to);
      if (boundary === "after") rename(from, to);
      process.exit(73);
    };
    syncBuiltinESMExports();
    const { openMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
    const catalog = await openMolisWorkProjectCatalog({homeDirectory:home});
    await catalog.deleteProject(JSON.parse(input));
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, home, boundary, JSON.stringify(input)], { encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 73, child.stderr);
  assert.equal(existsSync(project.database_path), boundary === "before");
  await withMolisWorkProjectCatalog({ homeDirectory: home }, async reopened => {
    const receipts = reopened.listProjectDeletions();
    assert.equal(receipts.length, 1);
    assert.ok(!reopened.listProjects().some(item => item.project_id === project.project_id));
    const retry = await reopened.deleteProject(input);
    assert.equal(retry.replayed, true);
    assert.equal(retry.deletion.deletion_id, receipts[0]!.deletion_id);
    assert.equal(retry.deletion.owner_steps.find(step => step.owner_id === "project-directory")?.state, "complete");
    assert.equal(existsSync(project.database_path), false);
    assert.equal(readdirSync(dirname(dirname(project.database_path))).some(name => name.startsWith(".deleting-")), false);
    assert.equal(existsSync(kept.database_path), true);
  });
});

test("ARF-1/MR21-06 a stage with no receipt is never claimed: deleting a project whose directory is gone keeps the stage and the project", async t => {
  const home = await mkdtemp(join(tmpdir(), "stranded-project-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const project = await catalog.createProject({ display_name: "Stranded", actor_id: "test" });
    const root = dirname(dirname(project.database_path)), id = project.project_id;
    // The receipt is written before anything moves, so only something else could have left this stage.
    const stage = join(root, `.deleting-${id}-${crypto.randomUUID()}`);
    renameSync(dirname(project.database_path), stage);
    await assert.rejects(catalog.deleteProject({ project_id: id, actor_id: "test", delete_confirmed: true, idempotency_key: "recover" }), { code: "ENOENT" });
    assert.equal(catalog.listProjects().length, 1);
    assert.deepEqual(catalog.listProjectDeletions(), []);
    assert.equal(existsSync(join(stage, basename(project.database_path))), true);
  });
});

test("the process that runs the Agent runtime does not count a deleted project's conversations cleared when the runtime gives it no way to remove them", async t => {
  const { home } = await scratchHome(t);
  await ranBefore(home);
  const ports = { homeDirectory: home, alive: () => true, executes: () => true, ready: async () => undefined };
  const without = registerAgentSessionsProjectDeletion({ ...ports, agentHost: { adapter: () => ({}) } as never });
  try {
    await assert.rejects(projectDeletedHooksFor(home).ready(), { code: "host.project_conversations_unremovable", text_key: "common.error.project-conversations-unremovable" });
    await assert.rejects(projectDeletedHooksFor(home).clear("agent-sessions", "gone"), { code: "host.project_conversations_unremovable" }, "the step stays pending instead of passing as cleared");
  } finally { without(); }
  const removed: string[] = [];
  const withLifecycle = registerAgentSessionsProjectDeletion({ ...ports, agentHost: { adapter: () => ({ sessionLifecycle: { removeProject: async (id: string) => { removed.push(id); } } }) } as never });
  try {
    assert.equal(await projectDeletedHooksFor(home).clear("agent-sessions", "gone"), true);
    assert.deepEqual(removed, ["gone"]);
  } finally { withLifecycle(); }
});

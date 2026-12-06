import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryActions, MEMORY_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/memory";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { DEMO_PROJECT_ID, MolisWorkLocalHost, ensureSystemAgentService, molisWorkHostProjectReference, projectDeletedHooksFor, registerAgentSessionsProjectDeletion, type ProjectDeletedOwner } from "@molis-ai/molis-work-app-local-host";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { openMemoryLedger, openTextSearchIndex } from "@molis-ai/molis-work-storage";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { homeBusinessTree } from "./fixtures/home-storage-files.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";

/**
 * What deleting a project does when the process that deletes it is not the one that has every service: another process
 * holds the Agent runtime (memory lives in it), a Host only forwards to the one that runs it (the stdio MCP's), or the
 * process is only a catalog (the CLI, the uninstaller) with no memory or search service at all. The owner steps that
 * cannot run there stay pending in the receipt for a Host that can; a demo rebuild leaves them to it instead of waiting.
 */
type Catalog = Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>;
const input = { actor_id: "test-user", user_confirmed: true };
const deletion = (id: string, key = `delete-${id}`) => ({ project_id: id, actor_id: "test-user", delete_confirmed: true, idempotency_key: key });
const pendingOwners = (receipt: { owner_steps: ReadonlyArray<{ owner_id: string; state: string }> }) => receipt.owner_steps.filter(step => step.state === "pending").map(step => step.owner_id);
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
  const adapter = await createPrologueNodeAdapter({ boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "0.0.0" },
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
  assert.match(deferred.deletion.owner_steps.find(step => step.owner_id === "agent-sessions")?.error ?? "", /运行中的 Molis Work/);
  assert.match(deferred.deletion.owner_steps.find(step => step.owner_id === "memory")?.error ?? "", /运行中的 Molis Work/);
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

  const bound = await call("molis_work_v1_context_bind", { project_id: project.project_id, user_confirmed: true });
  assert.equal(bound.isError, true, bound.content[0]?.text);
  assert.match(bound.content[0]?.text ?? "", /actions.service_unavailable/);
  const deleted = await call("molis_work_v1_project_delete", { project_id: project.project_id, delete_confirmed: true, idempotency_key: "mcp-forwarding-delete" });
  assert.equal(deleted.isError, true, deleted.content[0]?.text);
  assert.match(deleted.content[0]?.text ?? "", /actions.service_unavailable/);
  assert.deepEqual(homeBusinessTree(home), before, "the forwarding entry has no local Catalog or business fallback");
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
  assert.deepEqual(homeBusinessTree(home), before, "a refused Host initializes no business owner");
  await assert.rejects(openMolisWorkProjectCatalog({ homeDirectory: home }), { code: "storage.owner.busy" });
  assert.deepEqual(homeBusinessTree(home), before, "the refused standalone Catalog changes no Home business bytes");
  await held.release();

  const deferred = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));
  assert.equal(deferred.deletion.cleanup_state, "pending");
  assert.deepEqual(pendingOwners(deferred.deletion), ["memory", "agent-sessions"], "the other owners finished; memory and the conversations wait for the process that has the runtime");
  const step = deferred.deletion.owner_steps.find(item => item.owner_id === "memory");
  assert.match(step?.error ?? "", /运行中的 Molis Work/);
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
    assert.equal((await actions.invoke(memoryActions.write, { scope: "project", text: "本项目周报先写风险" })).outcome, "written");
    assert.equal((await actions.invoke(memoryActions.write, { scope: "personal", text: "个人回答使用短段落" })).outcome, "written");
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
    // Reuse the public fixed project identity only after cleanup, so current-authority reads can inspect the old scope.
    (await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ project_id: gone, display_name: "重新建立的项目", actor_id: "test-user" })));
    ensureSystemAgentService(host, home, withCatalog);
    assert.deepEqual((await (await client(host)).invoke(memoryActions.list, { scope: "project" })).items, []);
    assert.deepEqual((await (await client(host)).invoke(memoryActions.list, { scope: "personal" })).items.map(item => item.text), ["个人回答使用短段落"]);
  } finally { await host.close(); }
});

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
  ledger.setMarker("web-user", `tidy:project:${gone}`, { seen: true }, new Date().toISOString());
  assert.ok(ledger.marker("web-user", `tidy:project:${gone}`));

  const result = (await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject(deletion(gone))));

  assert.equal(result.deletion.cleanup_state, "complete");
  assert.equal(ledger.marker("web-user", `tidy:project:${gone}`), null, "the ledger forgot the project");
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
  const ledger = openMemoryLedger({ homeDirectory: home }), marker = `tidy:project:${project.project_id}`;
  const file = join(home, "agent-runtime", entry === "unknown" ? "unknown-sdk-entry" : ".molis-runtime-owner.db-wal");
  try {
    ledger.setMarker("web-user", marker, { original: true }, new Date().toISOString());
    if (entry === "unknown") writeFileSync(file, "original unknown runtime bytes");
    else symlinkSync(join(home, "missing-target"), file);
    const before = homeBusinessTree(home);
    if (entry === "unknown") await assert.rejects(projectDeletedHooksFor(home).ready(), /记忆放在 Agent/);
    else await assert.rejects(projectDeletedHooksFor(home).ready(), { code: "storage.owner.invalid" });
    assert.deepEqual(homeBusinessTree(home), before);
    assert.ok(ledger.marker("web-user", marker), "an unresolved runtime never clears ledger history");
    assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(project.project_id))).project_id, project.project_id);
  } finally { rmSync(file, { force: true }); ledger.close(); await host.close(); }
});

test("RAC-105-A-07: an occupied Home refuses its business Host before a demo rebuild, and the rebuild works after ownership is available", { timeout: 180_000 }, async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  let host: MolisWorkLocalHost | undefined;
  const created = (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)));
  const held = await holdAgentRuntime(home);
  t.after(async () => { await held.release(); await host?.close(); });
  const files = recorder("test-files");
  const dispose = projectDeletedHooksFor(home).register(files.owner);
  t.after(dispose);

  assert.equal(created.status, "created", "there is no earlier demo, so there is nothing for the runtime to clear");
  assert.deepEqual(files.calls, []);
  const before = homeBusinessTree(home);
  assert.throws(() => { host = new MolisWorkLocalHost({ homeDirectory: home }); }, { code: "storage.owner.busy" });
  assert.deepEqual(homeBusinessTree(home), before);
  assert.deepEqual(files.calls, [], "no owner cleared a part before the rebuild refused: the runtime is only busy, and a retry can clear it");
  assert.equal(existsSync(created.project.database_path), true, "the demo is as it was");

  await held.release();
  host = new MolisWorkLocalHost({ homeDirectory: home });
  withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  ensureSystemAgentService(host, home, withCatalog);
  const rebuilt = (await withCatalog({ homeDirectory: home }, catalog => catalog.resetDemoProject(input)));
  assert.deepEqual(files.calls, [DEMO_PROJECT_ID]);
  assert.equal(rebuilt.owners_left, undefined, "an executor that has the runtime leaves nothing to anyone");
});

test("a process without the Agent runtime rebuilds the demo, clears what it can, and reports what it left to Molis Work", async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  await ranBefore(home);
  (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)));
  const sparks = () => { const store = openLingguangStore(home, DEMO_PROJECT_ID); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  const addSpark = (title: string) => { const store = openLingguangStore(home, DEMO_PROJECT_ID); store.create({ title, body: "私密" }); store.close(); };
  addSpark("重建前的想法");
  const files = recorder("test-files");
  const dispose = projectDeletedHooksFor(home).register(files.owner);
  t.after(dispose);

  const rebuilt = (await withCatalog({ homeDirectory: home }, catalog => catalog.resetDemoProject(input)));

  assert.equal(rebuilt.status, "reset", "the rebuild is not refused for what only a running Molis Work can clear");
  assert.deepEqual(rebuilt.owners_left, ["memory", "search"], "it says which owners it left");
  assert.deepEqual(files.calls, [DEMO_PROJECT_ID], "every owner that could clear here did");
  assert.deepEqual(sparks(), [], "what the file-level owners kept for the old demo is gone");
  assert.equal(existsSync(rebuilt.project.database_path), true);
});

test("a catalog-only process leaves the memory and search steps pending for the next Host, and the demo is not made again until they are done", async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  await ranBefore(home);
  (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)));

  const removed = (await withCatalog({ homeDirectory: home }, catalog => catalog.removeDemoProject({ project_id: DEMO_PROJECT_ID, actor_id: "test-user", delete_confirmed: true, idempotency_key: "demo-remove-1" })));
  assert.equal(removed.deletion.cleanup_state, "pending", "the receipt is not complete while memory and search are still there");
  assert.deepEqual(pendingOwners(removed.deletion), ["memory", "agent-sessions", "search"]);
  assert.ok(removed.deletion.owner_steps.filter(step => step.state === "complete").length >= 1, "the file-level owners cleared their part");
  await assert.rejects(async () => (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input))), /清理/);
  assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjects())).some(project => project.project_id === DEMO_PROJECT_ID), false, "no demo is made over memories that are still there");

  // The next Host has the services: its owners take the steps over.
  const memory = recorder("memory"), sessions = recorder("agent-sessions"), search = recorder("search");
  const disposers = [memory, sessions, search].map(each => projectDeletedHooksFor(home).register(each.owner));
  try {
    assert.equal(((await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)))).status, "created");
    assert.deepEqual([memory.calls, sessions.calls, search.calls], [[DEMO_PROJECT_ID, DEMO_PROJECT_ID], [DEMO_PROJECT_ID, DEMO_PROJECT_ID], [DEMO_PROJECT_ID, DEMO_PROJECT_ID]], "each ran the pending step of the receipt, then cleared again for the new demo");
    assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjectDeletions())).find(item => item.deletion_id === removed.deletion.deletion_id)?.cleanup_state, "complete");
  } finally { for (const dispose of disposers) dispose(); }
});

test("a catalog-only process makes the demo again over a deletion whose owner steps a Host finished, but not over one recorded before owner steps", async t => {
  const { home } = await scratchHome(t);
  let withCatalog = withMolisWorkProjectCatalog;
  await ranBefore(home);
  (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)));
  // A Host (memory, conversation and search owners of its own) deletes the demo; every step of the receipt is complete.
  const hostOwners = [recorder("memory"), recorder("agent-sessions"), recorder("search")].map(each => projectDeletedHooksFor(home).register(each.owner));
  try {
    const removed = (await withCatalog({ homeDirectory: home }, catalog => catalog.removeDemoProject({ project_id: DEMO_PROJECT_ID, actor_id: "test-user", delete_confirmed: true, idempotency_key: "demo-remove-1" })));
    assert.equal(removed.deletion.cleanup_state, "complete");
  } finally { for (const dispose of hostOwners) dispose(); }

  // Back in a catalog-only process: the receipt says memory and search already ran, so they need not run again.
  assert.equal(((await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)))).status, "created");
  await withCatalog({ homeDirectory: home }, catalog => catalog.removeDemoProject({ project_id: DEMO_PROJECT_ID, actor_id: "test-user", delete_confirmed: true, idempotency_key: "demo-remove-2" }))
    .then(result => assert.equal(result.deletion.cleanup_state, "pending"));
  // A receipt from before owner steps proves nothing about them: with no Host to clear them, no demo is made.
  const receipts = new DatabaseSync(join(home, "projects", "catalog.db"));
  try { receipts.exec("PRAGMA busy_timeout = 5000; DELETE FROM project_deletion_steps; UPDATE project_deletions SET cleanup_state = 'complete', cleanup_error = NULL"); } finally { receipts.close(); }
  await assert.rejects(async () => (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input))), /Molis Work/);
  assert.equal((await withCatalog({ homeDirectory: home }, catalog => catalog.listProjects())).some(project => project.project_id === DEMO_PROJECT_ID), false);
});

test("a catalog-only process in a Home that never ran the app has no memory or search to wait for", async t => {
  const { home } = await scratchHome(t);
  const withCatalog = withMolisWorkProjectCatalog;
  (await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)));
  const removed = (await withCatalog({ homeDirectory: home }, catalog => catalog.removeDemoProject({ project_id: DEMO_PROJECT_ID, actor_id: "test-user", delete_confirmed: true, idempotency_key: "demo-remove-1" })));
  assert.equal(removed.deletion.cleanup_state, "complete");
  assert.deepEqual(removed.deletion.owner_steps.filter(step => ["memory", "agent-sessions", "search"].includes(step.owner_id)).map(step => step.state), ["complete", "complete", "complete"]);
  assert.equal(((await withCatalog({ homeDirectory: home }, catalog => catalog.ensureDemoProject(input)))).status, "created");
  const rebuilt = (await withCatalog({ homeDirectory: home }, catalog => catalog.resetDemoProject(input)));
  assert.equal(rebuilt.status, "reset");
  assert.equal(rebuilt.owners_left, undefined, "nothing was left: there is no runtime or index that could hold anything");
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

test("the public CLI removes the demo, says what waits for a running Molis Work, and does not make the demo again until that is done", { timeout: 180_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-cli-"));
  const home = join(directory, "home");
  t.after(() => rm(directory, { recursive: true, force: true }));
  await withMolisWorkProjectCatalog({ homeDirectory: home }, () => undefined);
  await ranBefore(home);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const demo = (action: string, ...flags: string[]) => spawnSync(process.execPath, [join(root, "dist", "cli", "main.js"), "demo", action, "--home", home, "--confirm", ...flags], { cwd: root, env: process.env, encoding: "utf8" });

  const created = demo("create", "--json");
  assert.equal(created.status, 0, created.stderr);
  const removed = demo("remove");
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /memory、agent-sessions、search/, "it says which data is left for a running Molis Work");
  const again = demo("create");
  assert.notEqual(again.status, 0, "no demo over memories that are still there");
  assert.match(again.stderr + again.stdout, /清理/);

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const receipt = catalog.listProjectDeletions()[0]!;
    assert.equal(receipt.cleanup_state, "pending");
    assert.deepEqual(pendingOwners(receipt), ["memory", "agent-sessions", "search"]);
    assert.equal(catalog.listProjects().some(project => project.project_id === DEMO_PROJECT_ID), false);
  } finally { catalog.close(); }
});

test("the public CLI rebuilds the demo in a Home that has an Agent runtime, and says what it left to a running Molis Work", { timeout: 180_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-cli-reset-"));
  const home = join(directory, "home");
  t.after(() => rm(directory, { recursive: true, force: true }));
  await withMolisWorkProjectCatalog({ homeDirectory: home }, () => undefined);
  await ranBefore(home);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const demo = (action: string, ...flags: string[]) => spawnSync(process.execPath, [join(root, "dist", "cli", "main.js"), "demo", action, "--home", home, "--confirm", ...flags], { cwd: root, env: process.env, encoding: "utf8" });
  const sparks = () => { const store = openLingguangStore(home, DEMO_PROJECT_ID); try { return store.list().map(spark => spark.title); } finally { store.close(); } };

  assert.equal(demo("create").status, 0);
  const store = openLingguangStore(home, DEMO_PROJECT_ID); store.create({ title: "重建前的想法", body: "私密" }); store.close();
  assert.deepEqual(sparks(), ["重建前的想法"]);

  const reset = demo("reset");

  assert.equal(reset.status, 0, `the documented upgrade step works where the app has run: ${reset.stderr}`);
  assert.match(reset.stdout, /已重置/);
  assert.match(reset.stdout, /memory、search/, "it names the data it did not clear");
  assert.match(reset.stdout, /重建 demo/, "and says where to clear it");
  assert.deepEqual(sparks(), [], "what the Home libraries kept for the old demo is cleared");
  const json = demo("reset", "--json");
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).owners_left, ["memory", "search"]);

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    assert.equal(catalog.listProjects().some(project => project.project_id === DEMO_PROJECT_ID), true, "the demo is there");
    assert.deepEqual(catalog.listProjectDeletions(), [], "a rebuild is not a deletion: no receipt");
  } finally { catalog.close(); }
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

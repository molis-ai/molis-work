import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { refreshedOverview } from "./fixtures/overview-read.js";
import type { OverviewKind, OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PREINSTALLED_LIST, ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary, codePackageDefinition, PluginPackageStore, readHomePluginInstallations, readKeptPackage, createPluginPlatform, existingPartitionPluginHost, HomeConsentLedger, LocalProjectDatabase, openHomePluginStore, onPartitionReminder, openProjectVersionStores, overviewRowsFor, partitionChanged, PartitionPlatformServices, PartitionPluginAssembly, partitionOverviewLibraries, partitionPluginScope, pluginInstallRecords, projectPluginPlatform, refreshRunningProjectPlugins, runningProjectPluginState, startPartitionPluginInstance, handleProjectPluginHttp, type PartitionPluginScope, createPersonalCatalogRegistration, ProjectDeletionService } from "@molis-ai/molis-work-app-local-host/testing";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { inDirectoryPass } from "@molis-ai/molis-work-kernel";
import { parsePluginPackage, installIdentity, pluginManifestDigest, SqlitePluginPrivateStorage, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, ensureStorageSpace, openPartitionLibrary, personalStorageSpace, type PartitionLibrary } from "@molis-ai/molis-work-storage";
import { openOverviewIndex } from "@molis-ai/molis-work-service-search";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { codeBundle, packageAuthor } from "./fixtures/code-package.js";
import { packageExtensionHost, servicesCode } from "./fixtures/code-package-services.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";
import { person as runtimePerson, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { DATASET_ACTION_PERMISSIONS, datasetActions, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { SCHEDULE_PLUGIN_ID as SCHEDULE } from "@molis-ai/molis-work-plugin-schedule";
import { jellyActions, jellyManifest } from "@molis-ai/molis-work-plugin-jelly";
import { imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { TODO_ACTION_PERMISSIONS, todoActions, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { bindActionClient, ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, pluginErrors, type PartitionPluginDatabaseDeclaration, type PluginDatabaseDeclaration, type PluginDefinition, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PartitionDeclarationFields } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSettingsActions, overviewRows, partitionDeclarationProblems } from "@molis-ai/molis-work-plugin-sdk";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { partitionPluginMembershipChanged } from "../apps/local-host/dist/partition-plugin-host.js";

const PLUGIN = "ca40ecb6-778e-44c1-948d-8f419406872e";
const declaration: PluginDatabaseDeclaration = { version: 1, schema: "CREATE TABLE notes (note_id TEXT PRIMARY KEY, partition_id TEXT NOT NULL);",
  read_permission: "notes:read", write_permission: "notes:write" };
const record = { install_id: "partition-notes-install" } as PluginInstanceRecord;

async function withPartitions<T>(run: (home: string, a: string, b: string) => Promise<T>): Promise<T> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-work-partition-isolation-")));
  try {
    const [a, b] = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => [
      (await catalog.createProject({ display_name: "项目 A", actor_id: "local-person" })).project_id,
      (await catalog.createProject({ display_name: "项目 B", actor_id: "local-person" })).project_id,
    ]);
    return await run(home, a, b);
  } finally { await rm(home, { recursive: true, force: true }); }
}

const forbidden = { code: "actions.forbidden" };
const unavailable = { code: "actions.plugin_unavailable" };

function openScopedLibrary(scope: PartitionPluginScope, home: string, baseline: PartitionPluginDatabaseDeclaration): PartitionLibrary {
  return openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), baseline),
  });
}

test("UPP-06 S-partition-isolation each (plugin, partition) instance reaches only its own partition's library and files; a path into another partition is refused", async () => withPartitions(async (home, a, b) => {
  const opened = new Map<string, PartitionLibrary>();
  const members = new Map([[PERSONAL_SPACE_PROJECT_ID, [PLUGIN]], [a, [PLUGIN]], [b, [PLUGIN]]]);
  const assembly = new PartitionPluginAssembly({ home, partitioned: id => id === PLUGIN, members: id => members.get(id) ?? [], installation: id => id === PLUGIN ? record : null,
    async start(scope) {
      const library = openScopedLibrary(scope, home, declaration);
      library.writer.prepare("INSERT INTO notes VALUES (?, ?)").run(`note-${scope.partition_id}`, scope.partition_id);
      opened.set(scope.partition_id, library);
      return { async stop() { library.close(); } };
    } });
  try {
    const leases = await Promise.all([PERSONAL_SPACE_PROJECT_ID, a, b].map(id => assembly.acquire(PLUGIN, id, "open")));
    for (const lease of leases) {
      const file = join(partitionRoot(home, lease.scope.partition_id), "libraries", `${PLUGIN}.db`);
      assert.equal(lease.scope.libraryPath(), file, "the library is under the partition's own root (U2)");
      const rows = opened.get(lease.scope.partition_id)!.reader.prepare("SELECT partition_id FROM notes").all().map(row => row.partition_id);
      assert.deepEqual(rows, [lease.scope.partition_id], "each partition's library holds only what its own instance wrote");
    }
    assert.equal(existsSync(join(home, "projects", "personal", "libraries", `${PLUGIN}.db`)), true);
    const [, inA, inB] = leases.map(lease => lease.scope);
    assert.throws(() => inA!.assertOwnPath(inB!.libraryPath()), forbidden, "A's instance is refused B's library");
    assert.throws(() => inA!.assertOwnPath(join(inB!.root, "plugin-files")), forbidden, "and B's plugin files");
    assert.throws(() => inA!.assertOwnPath(join(home, "plugin-runtime")), forbidden, "and anything of the Home above the partitions");
    assert.throws(() => inA!.assertOwnPath(join(inA!.root, "..", b, "molis-work.db")), forbidden, "a path that climbs out is resolved first");
    // A link inside A that points into B is B's, however it is spelled.
    symlinkSync(inB!.root, join(inA!.root, "to-b"));
    assert.throws(() => inA!.assertOwnPath(join(inA!.root, "to-b", "libraries", `${PLUGIN}.db`)), forbidden);
    assert.equal(inA!.assertOwnPath(join(inA!.root, "plugin-files", PLUGIN)), join(inA!.root, "plugin-files", PLUGIN));
    // A libraries directory swapped for a link into B is refused before a library is opened through it.
    const swapped: PartitionPluginScope = partitionPluginScope(home, a, "ec816a07-64a6-4a90-a5d1-0df59fc85458", "other-install");
    mkdirSync(join(inA!.root, "other"), { recursive: true });
    await rm(join(inA!.root, "libraries"), { recursive: true, force: true });
    symlinkSync(join(inB!.root, "libraries"), join(inA!.root, "libraries"));
    assert.throws(() => openScopedLibrary(swapped, home, declaration), forbidden);
    assert.equal(existsSync(join(inB!.root, "libraries", "ec816a07-64a6-4a90-a5d1-0df59fc85458.db")), false, "nothing was created in B");
    for (const lease of leases) lease.release();
  } finally { await assembly.close(); }
}));

test("UPP-06 S-partition-isolation a partition never runs a plugin it did not enable, one that is not installed, or one the old assemblies run", async () => withPartitions(async (home, a, b) => {
  const starts: string[] = [];
  const assembly = new PartitionPluginAssembly({ home, partitioned: id => id !== "2e7d35ed-39b5-49f6-bacd-4277daf7b20c", members: id => id === a ? [PLUGIN, "738fc1c1-396c-4672-a014-60d6be5fcda4"] : [],
    installation: id => id === PLUGIN ? record : null, async start(scope) { starts.push(scope.partition_id); return { async stop() {} }; } });
  await assert.rejects(assembly.acquire(PLUGIN, b, "push"), unavailable, "B did not enable it");
  await assert.rejects(assembly.acquire(PLUGIN, PERSONAL_SPACE_PROJECT_ID, "sync"), unavailable, "nor did the personal space");
  await assert.rejects(assembly.acquire("738fc1c1-396c-4672-a014-60d6be5fcda4", a, "open"), unavailable, "enabled but not installed");
  await assert.rejects(assembly.acquire("2e7d35ed-39b5-49f6-bacd-4277daf7b20c", a, "open"), unavailable, "a plugin the old assemblies run is not started here");
  assert.deepEqual(starts, [], "no refused acquire started anything");
  (await assembly.acquire(PLUGIN, a, "due")).release();
  const twinStarts: string[] = [];
  // Two plugins in one partition can never share a library: each one's path is its own UUID's (no name to collide on).
  const twins = new PartitionPluginAssembly({ home, partitioned: () => true, members: () => [PLUGIN, "6a1ab27c-a868-4ab0-88b9-8b006f7caeef"], installation: () => record,
    async start(scope) { twinStarts.push(scope.libraryPath()); return { async stop() {} }; } });
  for (const plugin of [PLUGIN, "6a1ab27c-a868-4ab0-88b9-8b006f7caeef"]) (await twins.acquire(plugin, a, "open")).release();
  assert.deepEqual(twinStarts, [PLUGIN, "6a1ab27c-a868-4ab0-88b9-8b006f7caeef"].map(id => join(partitionRoot(home, a), "libraries", `${id}.db`)));
  await twins.close();
  assert.deepEqual(starts, [a]);
  await assembly.close();
}));

test("UPP-21 one instance per (plugin, partition): started on first use, shared by concurrent uses, stopped when idle, disabled, uninstalled or its partition goes", async () => withPartitions(async (home, a, b) => {
  let now = 0;
  const events: string[] = [], told: string[] = [];
  const assembly = new PartitionPluginAssembly({ home, idleMs: 1000, now: () => now, partitioned: () => true, members: () => [PLUGIN, "2ee4c49b-7da3-4c2b-bd14-8e8a4b089b4d"],
    lifecycle: event => told.push(`${event.stage} ${event.scope.plugin_id} ${event.scope.partition_id} ${event.reason} ${event.outcome}`),
    installation: id => ({ install_id: `${id.split(".").pop()}-install` } as PluginInstanceRecord),
    async start(scope, reason) { events.push(`start ${scope.plugin_id} ${scope.partition_id} ${reason}`); return { async stop() { events.push(`stop ${scope.plugin_id} ${scope.partition_id}`); } }; } });
  const [first, second] = await Promise.all([assembly.acquire(PLUGIN, a, "open"), assembly.acquire(PLUGIN, a, "due")]);
  assert.equal(events.length, 1, "two uses at once start one instance");
  assert.equal(first.scope, second.scope);
  first.release(); first.release();
  now = 5000;
  assert.equal(await assembly.sweep(), 0, "an instance still in use is not idle");
  second.release();
  now = 5500;
  assert.equal(await assembly.sweep(), 0, "released less than the idle time ago");
  now = 6000;
  assert.equal(await assembly.sweep(), 1);
  assert.deepEqual(assembly.instances(), []);
  for (const [plugin, partition] of [[PLUGIN, a], [PLUGIN, b], ["2ee4c49b-7da3-4c2b-bd14-8e8a4b089b4d", a]] as const) (await assembly.acquire(plugin, partition, "sync")).release();
  await assembly.stopPlugin(PLUGIN, b);
  assert.deepEqual(assembly.instances().map(item => `${item.plugin_id} ${item.partition_id}`).sort(), [`${PLUGIN} ${a}`, `2ee4c49b-7da3-4c2b-bd14-8e8a4b089b4d ${a}`].sort(), "disabling in B stops only B's");
  await assembly.stopPartition(a);
  assert.deepEqual(assembly.instances(), [], "the partition going stops every instance in it");
  assert.equal(events.filter(event => event.startsWith("start")).length, 4);
  // Each start and stop is told with why, for the work records (batch 108).
  assert.deepEqual(told.slice(0, 6), [`start ${PLUGIN} ${a} open succeeded`, `stop ${PLUGIN} ${a} idle succeeded`, `start ${PLUGIN} ${a} sync succeeded`,
    `start ${PLUGIN} ${b} sync succeeded`, `start 2ee4c49b-7da3-4c2b-bd14-8e8a4b089b4d ${a} sync succeeded`, `stop ${PLUGIN} ${b} plugin succeeded`]);
  assert.deepEqual(told.slice(6).sort(), [`stop ${PLUGIN} ${a} partition succeeded`, `stop 2ee4c49b-7da3-4c2b-bd14-8e8a4b089b4d ${a} partition succeeded`].sort());
}));

test("UPP-21 a use waiting for an instance that is stopped while it starts gets no lease on it", async () => withPartitions(async (home, a) => {
  let started!: () => void;
  const stopped: string[] = [];
  const assembly = new PartitionPluginAssembly({ home, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    start: scope => new Promise<{ stop(): Promise<void> }>(resolve => { started = () => resolve({ async stop() { stopped.push(scope.partition_id); } }); }) });
  const waiting = assembly.acquire(PLUGIN, a, "open");
  await new Promise(resolve => setImmediate(resolve));
  const stopping = assembly.stopPlugin(PLUGIN, a);
  started();
  await stopping;
  await assert.rejects(waiting, unavailable, "the plugin was disabled there while it started");
  assert.deepEqual(stopped, [a]);
  assert.deepEqual(assembly.instances(), []);
}));

function partitionNotes(): PluginDefinition {
  return {
    manifest: { plugin_uuid: PLUGIN, name: "Partition notes",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "storage:private", reason: "分区里的笔记库" }, { permission: "notes:read", reason: "读笔记" },
        { permission: "notes:write", reason: "写笔记" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, databases: { partition: declaration } },
    async start() { return {}; },
  } as PluginDefinition;
}

// Batch 107 / 113-4: every project plugin runs as one instance per (plugin, partition) with a `partitionScope`; a platform created without
// a `partitionScope` refuses to run a plugin declaring `databases.partition` and opens no library.
test("UPP-06 S-partition-isolation a platform without partitionScope refuses to run a plugin with a library in each partition", async () => withPartitions(async (home, a) => {
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const store = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const definition = partitionNotes();
  const storage = new SqlitePluginPrivateStorage(store.db);
  const platform = createPluginPlatform({
    project_id: a, actor_id: "local-person", db: store.db, journal: store, ...openProjectVersionStores(store),
    ui: new UiHost(), actions: pluginActions(store, a), home: null,
    privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
  });
  try {
    const report = await platform.start([{ definition }]);
    assert.equal(report.running.includes(PLUGIN), false, JSON.stringify(report));
    const refusedState = platform.supervisor.state(PLUGIN)!;
    assert.equal(platform.runtime.get(refusedState.install_id!)?.last_error_code, "plugin.declaration_invalid", "refused for its declaration, before any library");
    assert.equal(existsSync(partitionLibraryFile(home, a, PLUGIN)), false, "no library was opened for it");
  } finally { await platform.closeCoordination(); store.close(); }
}));

test("UPP-06 S-31 S-partition-isolation the project platform gives a plugin with a library in each partition the library of the project it runs in; a call naming another project or none is refused and makes no library", async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]), b = await f.project("分区 B", [builtinPluginUuid("dataset")]);
  const caller = runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), inA = f.host.actionClient(a.reference);
  await inA.invoke(caller, datasetActions.create, { title: "A 的表" });
  const aLibrary = partitionLibraryFile(f.home, a.project_id, DATASET_PLUGIN_ID), bLibrary = partitionLibraryFile(f.home, b.project_id, DATASET_PLUGIN_ID);
  assert.equal(existsSync(aLibrary), true, "A's table is in A's own library");
  const before = existsSync(bLibrary);
  await assert.rejects(inA.invoke({ ...caller, project_id: b.project_id }, datasetActions.create, { title: "写进 B" }), { code: "actions.scope_mismatch" },
    "A's instance never takes the partition from the call");
  // W1-f 口径（九）裁定 ①（统筹裁定，非用户原话）：只有别的项目看得见的登记，解析时按 actions.missing 拒，不透露「别的项目里有」；旧码 actions.scope_mismatch。
  await assert.rejects(f.host.homeActionClient().invoke({ ...caller, project_id: null }, datasetActions.create, { title: "不在任何项目" }), { code: "actions.missing" },
    "a call in no project reaches no project's instance");
  assert.equal(existsSync(bLibrary), before, "B's library was not made by A's call");
  if (before) assert.deepEqual((await f.host.actionClient(b.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, b.project_id), datasetActions.list, {}) as { items: unknown[] }).items, [], "and holds nothing of A's");
  assert.equal(existsSync(join(f.home, "dataset")), false, "nor a library in the Home");
  assert.equal(existsSync(partitionLibraryFile(f.home, PERSONAL_SPACE_PROJECT_ID, DATASET_PLUGIN_ID)), false, "nor in the personal space");
});

test("UPP-06 S-18 S-52 deleting a project stops its plugin's instance and removes the partition library; a write begun before the deletion is refused and makes no library again", async t => {
  const entered = Promise.withResolvers<void>();
  const f = await serveHomeRuntime(t, { completeText: async (_prompt, options) => {
    entered.resolve();
    // The model answers only once the call is given up: the deletion stops the instance it runs on.
    await new Promise<void>(resolve => { if (options?.signal?.aborted) resolve(); else options?.signal?.addEventListener("abort", () => resolve(), { once: true }); });
    return JSON.stringify({ name: "截止日期" });
  } });
  const gone = await f.project("要删的项目", [builtinPluginUuid("dataset")]), kept = await f.project("留下的项目", [builtinPluginUuid("dataset")]);
  const client = f.host.actionClient(gone.reference), caller = runtimePerson(DATASET_ACTION_PERMISSIONS, gone.project_id);
  const { dataset } = await client.invoke(caller, datasetActions.create, {}) as { dataset: { id: string } };
  await f.host.actionClient(kept.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, kept.project_id), datasetActions.create, { title: "留下" });
  const library = partitionLibraryFile(f.home, gone.project_id, DATASET_PLUGIN_ID);
  assert.equal(existsSync(library), true);
  const refused = assert.rejects(client.invoke(caller, datasetActions.generateAi, { id: dataset.id, prompt: "计划截止日期" }), (error: { code?: string; name?: string }) =>
    error.name === "AbortError" || /^(?:actions\.(?:cancelled|missing|host_closed)|host\.project_closing)$/u.test(error.code ?? ""));
  await entered.promise;
  const response = await f.request(`/api/settings/projects/${gone.project_id}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: "upp06-delete" } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(((await response.json()) as { deletion: { cleanup_state: string } }).deletion.cleanup_state, "complete");
  await refused;
  for (const suffix of ["", "-journal", "-wal", "-shm"]) assert.equal(existsSync(library + suffix), false, `the deleted project's library${suffix} is gone and the call begun before made none again`);
  assert.equal(existsSync(partitionLibraryFile(f.home, kept.project_id, DATASET_PLUGIN_ID)), true, "the other project's library stays");
});

test("UPP-06 S-partition-isolation the per-partition starter runs the plugin on its own partition's library, with the Home's one install table", async () => withPartitions(async (home, a, b) => {
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const store = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const definition = partitionNotes();
  const installs = openHomePluginStore(home);
  const ports = { store, ...openProjectVersionStores(store), projectId: a, actorId: "local-person", homeDirectory: home, actions: pluginActions(store, a),
    escapeHtml: String, translate: (value: string) => value, installedByHand: new Set([definition]) };
  const scope = partitionPluginScope(home, a, PLUGIN, installIdentity(definition.manifest));
  try {
    // Its Manifest is kept on the Home's install row (`plugin_runtime_installs.manifest_json`), never in the partition's library.
    const instance = await startPartitionPluginInstance(ports, scope, [{ definition }], installs.db);
    try {
      const library = join(partitionRoot(home, a), "libraries", `${PLUGIN}.db`);
      assert.equal(existsSync(library), true, "its library is A's own");
      const check = new DatabaseSync(library, { readOnly: true });
      try { assert.deepEqual(check.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(row => row.name), ["context_edges", "events", "idempotency_records", "molis_storage_space", "notes", "sqlite_sequence"]); }
      finally { check.close(); }
      assert.equal(existsSync(join(partitionRoot(home, b), "libraries")), false, "nothing in B");
      // 129-6 ②: the Home's table also holds the release's preinstalled packages; this plugin's installation is recorded once in it.
      const installed = installs.db.prepare("SELECT install_id, manifest_json FROM plugin_runtime_installs WHERE install_id = ?").all(installIdentity(definition.manifest)) as Array<{ install_id: string; manifest_json: string | null }>;
      assert.equal(installed.length, 1, "the installation is recorded once, in the Home's install table");
      assert.ok(installed[0]?.manifest_json, "its Manifest is kept with the installation, in the Home");
      // A partition's library has no install table at all (batch 109).
      assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").all(), [],
        "and the partition's library has no install table");
    } finally { await instance.stop(); }
    const otherInstall = partitionPluginScope(home, a, PLUGIN, "another-install");
    await assert.rejects(startPartitionPluginInstance(ports, otherInstall, [{ definition }], installs.db), /Plugin, installation or partition does not match the entry/u, "a scope for another installation is refused before any start");
    const inB = partitionPluginScope(home, b, PLUGIN, installIdentity(definition.manifest));
    await assert.rejects(startPartitionPluginInstance(ports, inB, [{ definition }], installs.db), /Plugin partition does not match the entry/u, "and one for another partition than the library it is given");
  } finally { installs.db.close(); store.close(); }
}));

// The overview (specs/unified-partition-plugins §6.1, `overview-readers`): read from each partition's own overview table on a read-only
// connection, only where it changed, and given to each caller only as the platform's reader rule allows.
const OVERVIEW_PLUGIN = "71349993-eb92-4b4c-a93e-526c7d1c9766";
const overviewDeclaration: PluginDatabaseDeclaration = { version: 1, schema: `CREATE TABLE todos (id TEXT PRIMARY KEY);\n${OVERVIEW_TABLE_SQL}`,
  read_permission: "todo:read", write_permission: "todo:write" };
const overviewManifest = { plugin_uuid: OVERVIEW_PLUGIN, databases: { partition: overviewDeclaration }, overview_projection: { kinds: ["task"] } } satisfies PartitionDeclarationFields;
const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null } as ActionCallContext;
const assistant = { ...person, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1" } as ActionCallContext;

/** Writes A's and B's overview tables the way a plugin would: through the SDK helper, in the plugin's own transaction. */
function writeTasks(home: string, partition: string, tasks: readonly { id: string; title: string; remind_at?: string }[]) {
  const library = openScopedLibrary(partitionPluginScope(home, partition, OVERVIEW_PLUGIN, "todo-install"), home, overviewDeclaration);
  try {
    const db = library.writer;
    const tx = { get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])), savepoint: () => { throw new Error("unused"); } };
    db.exec("BEGIN");
    for (const task of tasks) overviewRows(tx as never).upsert("task", { row_id: task.id, title: task.title, status: "open", due_at: "2026-12-01T09:00:00.000Z",
      remind_at: task.remind_at ?? null, updated_at: "2026-11-24T09:00:00.000Z" });
    db.exec("COMMIT");
  } finally { library.close(); }
}

test("UPP-34 a row written past the SDK is left out of the overview; the plugin's other rows still show and still ring", async () => withPartitions(async (home, a) => {
  writeTasks(home, a, [{ id: "a1", title: "A 的待办", remind_at: "2026-12-01T08:00:00.000Z" }]);
  const library = openScopedLibrary(partitionPluginScope(home, a, OVERVIEW_PLUGIN, "todo-install"), home, overviewDeclaration);
  try {
    const insert = library.writer.prepare(`INSERT INTO ${OVERVIEW_TABLE} (kind, row_id, title, status, tags_json, remind_at, updated_at) VALUES ('task', ?, '坏行', 'open', ?, ?, '2026-11-24T09:00:00.000Z')`);
    insert.run("bad-tags", "{", null);
    insert.run("bad-time", null, "2026-11-30 08:00");
  } finally { library.close(); }
  const libraries = partitionOverviewLibraries(home, [{ partition_id: a, plugins: [{ install_id: "todo-install", manifest: overviewManifest }] }]);
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("nothing is woken to read the overview"); } } });
  try {
    const { items: rows } = services.readOverview(person, libraries, () => ({ readable: [a], grants: [] }));
    assert.deepEqual(rows.map(row => row.row_id), ["a1"], "the two malformed rows are left out, and reading does not fail");
    assert.deepEqual(services.due.entries().items.map(entry => [entry.entry_key, entry.due_at]), [["task:a1", "2026-12-01T08:00:00.000Z"]], "and a1 still rings");
  } finally { services.close(); }
}));

test("UPP-06 S-partition-isolation the overview does not read a library that a link in one partition leads into another", async () => withPartitions(async (home, a, b) => {
  writeTasks(home, b, [{ id: "b1", title: "B 的待办" }]);
  rmSync(join(partitionRoot(home, a), "libraries"), { recursive: true, force: true });
  symlinkSync(join(partitionRoot(home, b), "libraries"), join(partitionRoot(home, a), "libraries"));
  const libraries = partitionOverviewLibraries(home, [a, b].map(partition_id => ({ partition_id, plugins: [{ install_id: "todo-install", manifest: overviewManifest }] })));
  assert.deepEqual(libraries.map(library => library.partition_id), [b], "A's link into B is not read as A's, so B's rows are never stamped A's");
}));

// One item per page exercises continuation with the existing two-project fixtures.
function allPageItems<T>(read: (request: PageRequest) => Page<T>): T[] {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page = read({ page_size: 1, cursor });
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

async function refreshedOverviewItems(read: (request: PageRequest) => OverviewReadResult | Promise<OverviewReadResult>) {
  let page = await refreshedOverview(() => read({ page_size: 1 }));
  const items = [...page.items];
  while (page.next_cursor !== null) {
    page = await read({ page_size: 1, cursor: page.next_cursor });
    items.push(...page.items);
  }
  return items;
}

function duePartitionsForInstall(home: string, installId: string) {
  const due = openDueRegistry(home);
  try {
    return allPageItems(page => due.entries(page)).filter(entry => entry.install_id === installId).map(entry => entry.partition_id);
  } finally { due.close(); }
}

test("UPP-06 S-partition-isolation the overview gives the person what they can read, the assistant only granted partitions and fields, and every other caller nothing", async () => withPartitions(async (home, a, b) => {
  writeTasks(home, a, [{ id: "a1", title: "A 的待办" }]);
  writeTasks(home, b, [{ id: "b1", title: "B 的待办" }]);
  const libraries = partitionOverviewLibraries(home, [a, b].map(partition_id => ({ partition_id, plugins: [{ install_id: "todo-install", manifest: overviewManifest }] })));
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("nothing is woken to read the overview"); } } });
  try {
    let grants = [{ partition_id: a, fields: ["due_at" as const] }];
    const now = () => ({ readable: [a, b], grants });
    const byPerson = await refreshedOverviewItems(page => services.readOverview(person, libraries, now, page));
    assert.deepEqual(byPerson.map(row => [row.partition_id, row.fields.title]).sort(), [[a, "A 的待办"], [b, "B 的待办"]].sort(), "the person reads A and B");
    assert.deepEqual(byPerson[0]!.install_id, "todo-install", "the installation is the platform's stamp");
    const byAssistant = allPageItems(page => services.readOverview(assistant, libraries, now, page));
    assert.deepEqual(byAssistant.map(row => [row.partition_id, row.fields]), [[a, { due_at: "2026-12-01T09:00:00.000Z" }]], "the assistant gets A's due date, not its title, and nothing of B");
    let calls = 0;
    const revokedInFlight = () => ({ readable: [a, b], grants: calls++ === 0 ? grants : [] });
    assert.deepEqual(allPageItems(page => services.readOverview(assistant, libraries, revokedInFlight, page)), [], "a grant revoked while the read was under way is not delivered");
    grants = [];
    assert.deepEqual(allPageItems(page => services.readOverview(assistant, libraries, now, page)), [], "and the next read has nothing either");
    for (const [label, caller] of [
      ["a project Agent", { ...assistant, actor_id: "agent:runtime-1", project_id: a }],
      ["an MCP client", { ...person, audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } }],
      ["a workflow", { ...person, audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } }],
      ["a plugin", { ...person, audience: "plugin", principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000001" }, plugin_install_id: "todo-install" }],
      ["a call handed on by a plugin", { ...person, delegated_by: "todo-install" }],
    ] as const) assert.throws(() => services.readOverview(caller as ActionCallContext, libraries, now), forbidden, label);
    const onlyB = allPageItems(page => services.readOverview(person, libraries, () => ({ readable: [b], grants: [] }), page));
    assert.deepEqual(onlyB.map(row => row.partition_id), [b], "the person only what they can read now");
  } finally { services.close(); }
}));

test("UPP-34 S-partition-wake-scope a synchronized write into a dormant partition updates the overview without starting anything; a rebuild starts nothing either", async () => withPartitions(async (home, a, b) => {
  writeTasks(home, a, [{ id: "a1", title: "第一条" }]);
  writeTasks(home, b, [{ id: "b1", title: "B 的", remind_at: "2026-11-30T08:00:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, [a, b].map(partition_id => ({ partition_id, plugins: [{ install_id: "todo-install", manifest: overviewManifest }] })));
  const started: string[] = [];
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async (plugin, partition) => { started.push(`${plugin}@${partition}`); throw new Error("not in this test"); } } });
  const access = () => ({ readable: [a, b], grants: [] });
  try {
    assert.equal((await refreshedOverviewItems(page => services.readOverview(person, libraries, access, page))).length, 2);
    const entries = allPageItems(page => services.due.entries(page));
    assert.deepEqual(entries.map(entry => [entry.partition_id, entry.source, entry.entry_key]), [[b, "overview", "task:b1"]],
      "the reminder time read from B's table is a due entry of B: one synced in rings too");
    // Sync writes into A while it is dormant: the platform only marks it, and reads it on the next open.
    writeTasks(home, a, [{ id: "a2", title: "同步来的" }]);
    services.partitionChanged(a);
    const readOne = services.overview.refresh.bind(services.overview), read: string[] = [];
    services.overview.refresh = library => { read.push(library.partition_id); return readOne(library); };
    const reopened = allPageItems(page => services.readOverview(person, libraries, access, page));
    assert.deepEqual(read, [a], "only the dirty library is read");
    assert.deepEqual(reopened.filter(row => row.partition_id === a).map(row => row.fields.title).sort(), ["同步来的", "第一条"]);
    // A rebuild (the index lost, as after a restore) reads every library again, read-only.
    services.close();
    rmSync(join(home, "search"), { recursive: true, force: true });
    const rebuilt = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("unused"); } } });
    try { assert.equal((await refreshedOverviewItems(page => rebuilt.readOverview(person, libraries, access, page))).length, 3); } finally { rebuilt.close(); }
    assert.deepEqual(started, [], "no instance and no supervisor was started for any of it");
  } finally { try { services.close(); } catch { /* closed above */ } }
}));

test("UPP-34 the overview table: the SDK checks row format and retains every valid row, the Manifest names only kinds, and the platform pages through all 501 rows read-only", async () => withPartitions(async (home, a) => {
  // Read the way a Manifest file is read, so a shape the contract does not have (an unknown kind, a column map) reaches the checks.
  const manifest = (fields: object): PartitionDeclarationFields => JSON.parse(JSON.stringify({ plugin_uuid: OVERVIEW_PLUGIN, ...fields }));
  assert.deepEqual(partitionDeclarationProblems(overviewManifest), []);
  assert.equal(partitionDeclarationProblems(manifest({ overview_projection: { kinds: ["task"] } })).length, 1, "the table lives in the plugin's own partition library");
  assert.match(partitionDeclarationProblems(manifest({ databases: { partition: overviewDeclaration }, overview_projection: { kinds: ["task"], columns: { title: "name" } } }))[0]!, /does not accept/u,
    "no column mapping and no SQL");
  assert.match(partitionDeclarationProblems(manifest({ databases: { partition: overviewDeclaration }, overview_projection: { kinds: ["habit"] } }))[0]!, /is not a platform overview kind/u);
  writeTasks(home, a, [{ id: "ok", title: "好的" }]);
  assert.throws(() => writeTasks(home, a, [{ id: "bad", title: "" }]), { code: "actions.input_invalid" });
  assert.throws(() => writeTasks(home, a, [{ id: "bad", title: "x", remind_at: "next tuesday" }]), { code: "actions.input_invalid" });
  const many = Array.from({ length: 500 }, (_, i) => ({ id: `t${i}`, title: `第 ${i} 条` }));
  writeTasks(home, a, many);
  const libraries = partitionOverviewLibraries(home, [{ partition_id: a, plugins: [{ install_id: "todo-install", manifest: overviewManifest }] }]);
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("reading the overview must not start the plugin"); } } });
  try {
    const paged: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const page: OverviewReadResult = await refreshedOverview(() => services.readOverview(person, libraries, () => ({ readable: [a], grants: [] }), { kinds: ["task"], page_size: 200, cursor }));
      paged.push(...page.items.map(row => row.row_id));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor !== null);
    assert.ok(pages > 1, "the 501 rows come back over more than one page");
    assert.deepEqual(paged.sort(), ["ok", ...many.map(row => row.id)].sort());
  } finally { services.close(); }
  const file = join(partitionRoot(home, a), "libraries", `${OVERVIEW_PLUGIN}.db`);
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    const ids = reader.prepare(`SELECT row_id FROM ${OVERVIEW_TABLE} WHERE kind = 'task'`).all().map(row => row.row_id);
    assert.deepEqual(new Set(ids), new Set(["ok", ...many.map(row => row.id)]));
    assert.throws(() => reader.exec(`DELETE FROM ${OVERVIEW_TABLE}`), /readonly/u, "the platform's connection cannot write the plugin's table");
  } finally { reader.close(); }
}));

// S-partition-wake-scope for due entries (§6.1): the one due timer wakes the (plugin, partition) an entry belongs to and nothing else.
const DUE_OWNER = { install_id: "todo-install", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", partition_id: "personal" };
test("UPP-32 S-partition-wake-scope the due timer wakes only the (plugin, partition) an entry belongs to", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-due-wake-"));
  let now = new Date("2026-11-24T10:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now });
  const woken: string[] = [];
  const timer = new DueTimer(due, { now: () => now, wake: async entry => { woken.push(`${entry.plugin_id}@${entry.partition_id}:${entry.entry_key}`); } });
  try {
    for (let i = 0; i < 20; i += 1) due.register({ ...DUE_OWNER, partition_id: `project-${i}` }, { entry_key: "r", due_at: "2026-11-25T00:00:00.000Z" });
    due.register({ ...DUE_OWNER, partition_id: "project-b" }, { entry_key: "now", due_at: "2026-11-24T09:59:00.000Z" });
    await timer.fire();
    assert.deepEqual(woken, ["e09bb1cc-e709-492a-a1f8-b27ed89514c8@project-b:now"], "one of 21 partitions with entries is woken");
    now = new Date("2026-11-25T00:00:01.000Z");
    timer.arm();
    await timer.fire();
    assert.equal(woken.length, 21);
  } finally { timer.close(); due.close(); await rm(home, { recursive: true, force: true }); }
});

/** Waits for a condition the Host reaches on its own (a timer firing), reading it again every 50 ms; fails after `ms`. */
async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) assert.fail(`timed out waiting: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

// Batch 108 item 2 ④: the same rule on the real Host with the real plugins. Todo's reminder (read from its overview table into the due
// registry) and Images' generation deadline (its own due entry) fall due while every partition sleeps; each wakes only its own (plugin,
// partition), opening that partition and no other.
test("UPP-32 S-partition-wake-scope batch 108 on the Host: a Todo reminder and an Images deadline that fall due wake only their own (plugin, partition); the rest stay asleep", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("提醒 A", ["todo", "images"].map(builtinPluginUuid)), b = await f.project("提醒 B", ["todo", "images"].map(builtinPluginUuid)), c = await f.project("提醒 C", ["todo", "images"].map(builtinPluginUuid));
  const host = existingPartitionPluginHost(f.home), services = host?.services;
  assert.ok(host && services, "the Host started the partition services");
  // Advance the due clock only once all three projects have really gone to sleep. Native Host timers still run.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const soon = new Date(Date.now() + 3_000).toISOString(), later = new Date(Date.now() + 86_400_000).toISOString();
  const remind = (p: typeof a, title: string, at: string) => f.host.actionClient(p.reference).invoke(runtimePerson(TODO_ACTION_PERMISSIONS, p.project_id), todoActions.create, { title, remind_at: at });
  await remind(a, "A 到点", soon);
  await remind(b, "B 明天", later);
  await remind(c, "C 明天", later);
  const dueIn = (p: typeof a) => allPageItems(page => services.due.entries({ ...page, partition_id: p.project_id }));
  await until("the reminders are in the due registry", () => [a, b, c].every(p => dueIn(p).length === 1));
  const imagesInstall = installIdentity(imagesManifest);
  const deadline = (p: typeof a, key: string, at: string) => services.registerDue({ install_id: imagesInstall, plugin_id: imagesManifest.plugin_uuid, partition_id: p.project_id }, { entry_key: key, due_at: at });
  deadline(b, "job:probe", soon);
  deadline(a, "job:later", later);
  deadline(c, "job:later", later);
  // Every project closes and every instance stops before the time comes: the partitions sleep.
  for (const p of [a, b, c]) await f.host.closeProject(p.reference);
  await host.assembly.stopPlugin(todoManifest.plugin_uuid);
  await host.assembly.stopPlugin(imagesManifest.plugin_uuid);
  assert.deepEqual(host.assembly.instances(), [], "no instance runs before the time");
  assert.deepEqual(f.host.projects(), [], "and no project is open");

  const fallen = (p: typeof a, plugin: string) => dueIn(p).filter(entry => entry.plugin_id === plugin && Date.parse(entry.due_at) <= Date.parse(soon));
  t.mock.timers.setTime(Date.parse(soon));
  await until("both fallen-due entries are settled", () => fallen(a, todoManifest.plugin_uuid).length === 0 && fallen(b, imagesManifest.plugin_uuid).length === 0);
  assert.deepEqual(host.assembly.instances().map(item => `${item.plugin_id}@${item.partition_id}`).sort(),
    [`${imagesManifest.plugin_uuid}@${b.project_id}`, `${todoManifest.plugin_uuid}@${a.project_id}`].sort(),
    "Todo wakes in A and Images in B; Todo in B, Images in A, C and the personal space stay asleep");
  assert.deepEqual(f.host.projects().map(project => project.project_id).sort(), [a.project_id, b.project_id].sort(), "only the woken partitions are opened; C stays closed");
  assert.deepEqual(dueIn(c).map(entry => entry.due_at), [later, later], "C's entries still wait");
  assert.deepEqual(dueIn(b).filter(entry => entry.plugin_id === todoManifest.plugin_uuid).map(entry => entry.due_at), [later], "B's reminder still waits");
  assert.deepEqual(dueIn(a).filter(entry => entry.plugin_id === imagesManifest.plugin_uuid).map(entry => entry.entry_key), ["job:later"]);
});

// B2R-03/04. Use a wall-clock minute so the public calendar form, registry, timer and final notification agree.
test("UPP-32 a single Jelly event and a weekly occurrence due in a sleeping partition wake only Jelly and notify once each", { timeout: 175_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("Calendar", [builtinPluginUuid("jelly")]), b = await f.project("Unrelated", [builtinPluginUuid("jelly")]);
  const assembly = existingPartitionPluginHost(f.home);
  assert.ok(assembly?.services);
  const when = new Date(Math.ceil((Date.now() + 10_000) / 60_000) * 60_000), day = when.toISOString().slice(0, 10);
  const minute = when.getUTCHours() * 60 + when.getUTCMinutes();
  const end = new Date(when.getTime() + 60_000);
  const schedule = { start_date: day, end_date: end.toISOString().slice(0, 10), start_time: minute, end_time: end.getUTCHours() * 60 + end.getUTCMinutes(), time_zone: "UTC", reminder_minutes: 0 };
  const call = bindActionClient(f.host.actionClient(a.reference), () => runtimePerson(jellyActions.createItem.action.permissions, a.project_id));
  const item = (await call.invoke(jellyActions.createItem,
    { item: { ...schedule, title: "Single calendar reminder" } })).item;
  const series = (await call.invoke(jellyActions.createSeries,
    { series: { ...schedule, title: "Recurring calendar reminder", rule: { unit: "week", every: 1, weekdays: [when.getUTCDay() || 7] } } })).series;
  const keys = ["event:" + item.id, "event:" + series.id + "@" + day].sort();
  const clock = assembly.services;
  const due = () => clock.due.entries({ partition_id: a.project_id }).items.filter(row => keys.includes(row.entry_key));
  assert.deepEqual(due().map(row => row.due_at), [when.toISOString(), when.toISOString()]);
  const attempts = new Map<string, number>();
  t.after(onPartitionReminder(f.home, entry => {
    if (entry.partition_id !== a.project_id) return;
    const count = (attempts.get(entry.entry_key) ?? 0) + 1;
    attempts.set(entry.entry_key, count);
    if (count === 1) throw new Error("interrupt the first delivery receipt for this calendar event");
  }));
  for (const project of [a, b]) await f.host.closeProject(project.reference);
  await assembly.assembly.stopPlugin(jellyManifest.plugin_uuid);
  assert.deepEqual(f.host.projects(), []);
  // The owner's first failed receipt backs off one minute. Budget from the chosen wall-clock minute.
  await until("both calendar reminders were acknowledged", () => !due().length, when.getTime() - Date.now() + 80_000);
  assert.deepEqual([...attempts.keys()].sort(), keys);
  assert.ok(keys.every(key => attempts.get(key) === 2));
  assert.deepEqual(assembly.assembly.instances().map(row => [row.partition_id, row.plugin_id]), [[a.project_id, jellyManifest.plugin_uuid]]);
  assert.deepEqual(f.host.projects().map(row => row.project_id), [a.project_id]);
  await clock.timer.fire();
  assert.deepEqual([...attempts.keys()].sort(), keys);
  assert.ok(keys.every(key => attempts.get(key) === 2));
  const response = await f.request("/api/attention");
  assert.equal(response.status, 200);
  const delivered = (await response.json() as { notifications: PersonNotifications }).notifications.items.filter(notice => notice.open?.project_id === a.project_id);
  for (const key of keys) assert.equal(delivered.filter(notice => JSON.stringify(notice).includes(key.slice(6))).length, 1, "one persistent notice for " + key);
  assert.ok(clock.due.entries({ partition_id: a.project_id }).items.some(row => row.entry_key === "overview:refresh"));
});

// Batch 107-1: the Host's per-partition assembly (`partition-plugin-host.ts`). A plugin with a library in each partition no longer runs on the
// project platform: each partition it is enabled in has its own instance, with the installation in the Home's install table and its lifecycle
// kept by that instance alone (in memory, per (install, partition)).
const DATASET = "2c190cf4-acdf-4090-b805-ddfbc6327da3";
const datasetMembers = [DATASET, SCHEDULE, ...PREINSTALLED_LIST
  .filter(({ manifest }) => manifest.runtime?.scope === "home").map(({ manifest }) => manifest.plugin_uuid)].sort();

test("B2R-04 a dormant future series enters its reminder window after a ten-day shutdown", async t => {
  const f = await serveHomeRuntime(t), a = await f.project("Remote calendar", [builtinPluginUuid("jelly")]), b = await f.project("Other calendar", [builtinPluginUuid("jelly")]);
  const assembly = existingPartitionPluginHost(f.home);
  assert.ok(assembly?.services);
  const current = Date.now(), date = new Date(current + 95 * 86_400_000), day = date.toISOString().slice(0, 10);
  const client = bindActionClient(f.host.actionClient(a.reference), () => runtimePerson(jellyActions.createSeries.action.permissions, a.project_id));
  const { series } = await client.invoke(jellyActions.createSeries, { series: { title: "Beyond the original window", start_date: day, end_date: day,
    time_zone: "UTC", start_time: 600, end_time: 660, reminder_minutes: 5, rule: { unit: "week", every: 1, weekdays: [date.getUTCDay() || 7] } } });
  const registry = assembly.services.due, key = "event:" + series.id + "@" + day;
  assert.ok(!registry.entries({ partition_id: a.project_id }).items.some(row => row.entry_key === key));
  for (const project of [a, b]) await f.host.closeProject(project.reference);
  await assembly.assembly.stopPlugin(jellyManifest.plugin_uuid);
  // Stop the automatic arm in this clock-controlled case. Drive the same durable timer after the long shutdown.
  t.mock.method(assembly.services.timer, "arm", () => {});
  const { LocalHostHttpClient, projectPluginRevision } = await import("@molis-ai/molis-work-test-kit/local-host-http");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const method of ["DELETE", "POST"]) {
    const expected_revision = await projectPluginRevision(web, a.project_id);
    const result = await f.request(`/api/settings/projects/${encodeURIComponent(a.project_id)}/plugins`, { method, body: { plugin_id: builtinPluginUuid("jelly"), expected_revision } });
    assert.equal(result.status, 200);
    assert.equal(registry.entries({ partition_id: a.project_id }).items.some(row => row.entry_key === "overview:refresh"), method === "POST");
    assert.deepEqual(assembly.assembly.instances(), []);
  }
  t.mock.timers.enable({ apis: ["Date"], now: current + 10 * 86_400_000 });
  try {
    await assembly.services.timer.fire();
    assert.equal(registry.entries({ partition_id: a.project_id }).items.find(row => row.entry_key === key)?.due_at, day + "T09:55:00.000Z");
    assert.ok(registry.entries({ partition_id: a.project_id }).items.some(row => row.entry_key === "overview:refresh" && Date.parse(row.due_at) > Date.now()));
    assert.deepEqual(assembly.assembly.instances().map(row => [row.partition_id, row.plugin_id]), [[a.project_id, jellyManifest.plugin_uuid]]);
    t.mock.timers.setTime(Date.parse(day + "T09:55:00.000Z"));
    await assembly.services.timer.fire();
    await assembly.services.timer.fire();
    const response = await f.request("/api/attention");
    assert.equal(response.status, 200);
    const { items: notices } = (await response.json() as { notifications: PersonNotifications }).notifications;
    assert.equal(notices.filter(notice => notice.open?.project_id === a.project_id && JSON.stringify(notice).includes(series.id)).length, 1);
  } finally { t.mock.timers.reset(); }
});

test("B2R-03 B2R-04 Jelly resumes beyond its original window, skips reminders missed during shutdown (User 12-06 §5.3), and delivers upcoming reminders once", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Sleeping calendar", [builtinPluginUuid("jelly")]);
  const assembly = existingPartitionPluginHost(f.home);
  assert.ok(assembly?.services);
  t.mock.method(assembly.services.timer, "arm", () => {});
  const client = bindActionClient(f.host.actionClient(project.reference), () => runtimePerson(jellyActions.createSeries.action.permissions, project.project_id));
  const dayAt = (offset: number) => new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
  const start = Date.now(), keys: string[] = [];
  // Day 95 was missed while shut down (not caught up under User 12-06 §5.3); Day 99 is due at 09:55 UTC when Jelly wakes on Day 99.
  for (const offset of [95, 99]) {
    const day = dayAt(offset);
    const { series } = await client.invoke(jellyActions.createSeries, { series: { title: "Day " + offset, start_date: day, end_date: day,
      time_zone: "UTC", start_time: 600, end_time: 660, reminder_minutes: 5, rule: { unit: "week", every: 1, weekdays: [new Date(day).getUTCDay() || 7], until: day } } });
    keys.push(series.id + "@" + day);
  }
  const registry = assembly.services.due;
  assert.ok(registry.entries({ partition_id: project.project_id }).items.every(entry => !keys.some(key => entry.entry_key === "event:" + key)));
  assert.ok(registry.entries({ partition_id: project.project_id }).items.some(entry => entry.entry_key === "overview:refresh"));
  await f.host.closeProject(project.reference);
  await assembly.assembly.stopPlugin(jellyManifest.plugin_uuid);
  // Jump to day 99 09:55 UTC: day 95 is 4 days overdue (missed during shutdown -> skipped, not backfilled per user 2026-12-06 §5.3),
  // while day 99 is due now and delivered once.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(dayAt(99) + "T09:55:00.000Z") });
  try {
    await assembly.services.timer.fire();
    assert.deepEqual(registry.entries({ partition_id: project.project_id }).items.filter(row => row.source === "overview").map(row => row.entry_key), ["event:" + keys[1]]);
    await assembly.services.timer.fire();
    await assembly.services.timer.fire();
    const response = await f.request("/api/attention");
    assert.equal(response.status, 200);
    const { items: notices } = (await response.json() as { notifications: PersonNotifications }).notifications;
    assert.deepEqual(notices.filter(notice => notice.open?.project_id === project.project_id).map(notice => notice.open?.id), [keys[1]]);
  } finally { t.mock.timers.reset(); }
});

test("UPP-21 BFP-06 each partition sees its current plugin state while one crashing leaves the other instance and the Home installation as they were", async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]), b = await f.project("分区 B", [builtinPluginUuid("dataset")]);
  for (const p of [a, b]) await f.host.actionClient(p.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, p.project_id), datasetActions.create, { title: p.project_id });
  const stateOf = (p: typeof a) => f.host.withProject(p.reference, runtime => runningProjectPluginState(runtime.store, p.project_id));
  const inA = await stateOf(a), inB = await stateOf(b);
  assert.ok(inA && inB);
  const own = projectPluginPlatform(inA, DATASET), other = projectPluginPlatform(inB, DATASET);
  assert.ok(own && other && own !== other, "each partition runs its own instance");
  assert.equal(own.supervisor.state(DATASET)?.status, "running");
  assert.deepEqual(existingPartitionPluginHost(f.home)?.assembly.instances().filter(item => item.plugin_id === DATASET).map(item => item.partition_id).sort(),
    [a.project_id, b.project_id].sort());
  const installId = own.supervisor.state(DATASET)!.install_id!;
  const installs = openHomePluginStore(f.home);
  t.after(() => installs.db.close());
  const homeRows = new SqlitePluginRuntimeRepository(installs.db);
  await f.host.withProject(a.reference, runtime => {
    const records = pluginInstallRecords(runtime.store.db);
    inDirectoryPass(() => {
      assert.equal(records.get(installId)?.state, "running");
      assert.equal(records.list().find(record => record.install_id === installId)?.state, "running");
      own.installRecords.save({ ...own.runtime.get(installId), state: "crashed", recovery_count: 1, last_error_code: "plugin.crashed" });
      assert.equal(records.get(installId)?.state, "crashed");
      assert.equal(records.list().find(record => record.install_id === installId)?.state, "crashed");
    });
  });
  assert.equal(own.runtime.get(installId)?.state, "crashed");
  assert.equal(other.runtime.get(installId)?.state, "running", "B's instance is still running");
  // Every other reader of a partition's records (the person's authority over its actions included) reads that partition's instance.
  assert.equal(await f.host.withProject(b.reference, runtime => pluginInstallRecords(runtime.store.db).get(installId)?.state), "running");
  assert.equal(await f.host.withProject(a.reference, runtime => pluginInstallRecords(runtime.store.db).get(installId)?.state), "crashed");
  // The crash was only written down here: A's instance is put back as running, so it stops as usual when the Home closes.
  own.installRecords.save({ ...own.runtime.get(installId), state: "running", recovery_count: 0, last_error_code: null });
  const facts = homeRows.get(installId);
  assert.equal(facts?.state, "installed", "the Home row keeps what the installation is, not any partition's lifecycle");
  assert.equal(facts?.recovery_count, 0);
  assert.equal(facts?.last_error_code, null);
  // The Home plugin store's connection and the instances' each read the row as it is now: a write through one is the next read through the other.
  homeRows.save({ ...facts!, grants: [...facts!.grants, "extra:probe"] });
  assert.ok(own.runtime.get(installId).grants.includes("extra:probe"), "an instance reads what the Home store wrote");
  assert.ok(other.runtime.get(installId).grants.includes("extra:probe"));
  const current = other.runtime.get(installId)!;
  other.installRecords.save({ ...current, grants: current.grants.filter(grant => grant !== "extra:probe") });
  assert.equal(homeRows.get(installId)?.grants.includes("extra:probe"), false, "and the Home store reads what an instance wrote");
  assert.equal(own.runtime.get(installId).grants.includes("extra:probe"), false);
  assert.equal(f.host.shelf?.records().some(record => record.plugin_id === DATASET), false, "it is not listed on the platform Shelf mount");
});

test("UPP-21 batch 107 taking a plugin out of a partition stops its instance there and drops its due entries there; the other partition keeps both", async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]), b = await f.project("分区 B", [builtinPluginUuid("dataset")]);
  for (const p of [a, b]) await f.host.actionClient(p.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, p.project_id), datasetActions.create, { title: p.project_id });
  const host = existingPartitionPluginHost(f.home), services = host?.services;
  assert.ok(host && services, "the Host started the partition services");
  const installId = installIdentity((await import("@molis-ai/molis-work-plugin-dataset")).datasetManifest);
  const future = new Date(Date.now() + 3_600_000).toISOString();
  for (const p of [a, b]) services.registerDue({ install_id: installId, plugin_id: DATASET, partition_id: p.project_id }, { entry_key: "k", due_at: future });
  const catalog = f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  await catalog.withCatalog({ homeDirectory: f.home }, value => value.commit(() => value.removeProjectPlugin({ project_id: a.project_id, plugin_id: builtinPluginUuid("dataset"), actor_id: "test" })));
  const unfinished = await f.host.withProject(a.reference, runtime => refreshRunningProjectPlugins(runtime.store, a.project_id));
  assert.deepEqual(unfinished?.filter(item => item.plugin_id === DATASET), []);
  assert.deepEqual(host.assembly.instances().filter(item => item.plugin_id === DATASET).map(item => item.partition_id), [b.project_id], "only A's instance stopped");
  const due = openDueRegistry(f.home);
  try {
    assert.deepEqual(due.entries().items.filter(entry => entry.install_id === installId).map(entry => entry.partition_id), [b.project_id], "A's due entry went with it, B's stays");
  } finally { due.close(); }
  await assert.rejects(f.host.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.list, {}), { code: "actions.plugin_disabled" });
});

// A Host with no catalog bound (before `configurePersonalPlanning`, after `releaseHomeSide` while closing, or one that never binds it)
// cannot read a partition's membership: it starts no plugin the app ships, and stops or disables none, so nothing is dropped either.
test("UPP-21 S-partition-isolation a partition whose membership cannot be read starts no shipped plugin and stops or disables none; binding the catalog starts its members", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]);
  await f.host.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.create, { title: "A" });
  const installId = installIdentity((await import("@molis-ai/molis-work-plugin-dataset")).datasetManifest);
  existingPartitionPluginHost(f.home)!.services!.registerDue({ install_id: installId, plugin_id: DATASET, partition_id: a.project_id },
    { entry_key: "k", due_at: new Date(Date.now() + 3_600_000).toISOString() });
  await f.host.close();
  // The project's port wiring as the first Host left it: an unknown round binds no default and takes none off.
  const wiringRows = (db: { prepare(sql: string): { all(): unknown[] } }) => ["plugin_port_bindings", "plugin_input_groups"].flatMap(table => {
    try { return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => JSON.stringify({ table, row })); }
    catch (error) { if (/no such table/u.test(String(error))) return []; throw error; }
  });
  const before = (() => { const db = new DatabaseSync(a.database_path, { readOnly: true }); try { return wiringRows(db); } finally { db.close(); } })();

  const second = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const shipped = new Set(existingPartitionPluginHost(f.home)?.plugins() ?? []);
    const startedIn = () => (existingPartitionPluginHost(f.home)?.assembly.instances() ?? [])
      .filter(item => item.partition_id === a.project_id && item.plugin_id !== "partition-main").map(item => item.plugin_id).sort();
    const enabledIn = () => second.withProject(a.reference, async runtime => {
      const state = await runningProjectPluginState(runtime.store, a.project_id);
      return (state?.partitions?.platforms() ?? []).flatMap(platform => [...platform.supervisor.enabledPluginIds()]);
    });
    const dueIn = () => duePartitionsForInstall(f.home, installId);

    await assert.rejects(second.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.list, {}),
      { code: /^actions\./ }, "a member is not started while membership cannot be read");
    assert.deepEqual(startedIn(), [], "no instance of a shipped plugin is acquired");
    assert.deepEqual((await enabledIn()).filter(id => shipped.has(id)), [], "no supervisor counts a shipped plugin enabled");
    assert.deepEqual(await second.withProject(a.reference, runtime => refreshRunningProjectPlugins(runtime.store, a.project_id)), [], "a round with unknown membership switches nothing");
    assert.deepEqual(dueIn(), [a.project_id], "nothing was disabled: the member's due entry stays");
    // The member's own HTTP routes are refused the same way, and the refusal starts no instance that could receive the page's events.
    const home = await realpath(f.home);
    const routed = await second.withProject(a.reference, runtime => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const server = createServer((request, response) => {
        void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), { store: runtime.store, ...openProjectVersionStores(runtime.store),
          projectId: a.project_id, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions: { project_id: a.project_id } as never })
          .then(handled => { if (!handled) { response.writeHead(404); response.end(); } }, error => { response.writeHead(500); response.end(String(error)); });
      });
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        fetch(`http://127.0.0.1:${port}/api/plugins/${DATASET}/page`).then(response => response.text().then(body => ({ status: response.status, body })))
          .then(resolve, reject).finally(() => server.close());
      });
    }));
    assert.ok(routed.status >= 400 && routed.status !== 500, `a member's route is refused while membership cannot be read (${routed.status} ${routed.body})`);
    assert.deepEqual(startedIn(), [], "the refused route acquired no instance");
    assert.deepEqual((await enabledIn()).filter(id => shipped.has(id)), []);
    assert.deepEqual(await second.withProject(a.reference, runtime => wiringRows(runtime.store.db)), before, "no default wiring row was bound or taken off");

    second.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    await until("the open partition starts its member once the catalog is bound", () => startedIn().includes(DATASET));
    // A round queues behind the one binding started, so this returns once that one has finished starting the members.
    await second.withProject(a.reference, runtime => refreshRunningProjectPlugins(runtime.store, a.project_id));
    assert.deepEqual(startedIn(), datasetMembers, "only the enabled members start");
    assert.ok((await enabledIn()).includes(DATASET));
    await second.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.list, {});
    assert.deepEqual(dueIn(), [a.project_id]);
  } finally { await second.close(); }
});

// Binding the catalog reads every open partition again once (`refreshOpen`), with no retry of its own: a round that fails there is made up
// by the next request into the partition, which reads membership again before it answers (rounds are serialized per partition, so no storm).
test("UPP-21 a failed round when the catalog is bound converges on the next request into the partition", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]);
  await f.host.close();
  const second = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const list = () => second.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.list, {});
    await assert.rejects(list(), { code: /^actions\./ }, "membership cannot be read yet");
    const host = existingPartitionPluginHost(f.home);
    assert.ok(host);
    const startedIn = () => host.assembly.instances().filter(item => item.partition_id === a.project_id && item.plugin_id !== "partition-main").map(item => item.plugin_id);
    const refreshOpen = t.mock.method(host, "refreshOpen", () => Promise.reject(new Error("the binding round failed")));
    second.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    assert.equal(refreshOpen.mock.callCount(), 1);
    assert.deepEqual(startedIn(), [], "the failed round started nothing");
    await list();
    assert.deepEqual(startedIn().sort(), datasetMembers, "the next request read membership again and started the members");
    assert.equal(refreshOpen.mock.callCount(), 1, "nothing retried the binding round on its own");
  } finally { await second.close(); }
});

// A bound catalog that no longer lists the project (recycled here or by sync) is not a membership of nothing: the read is unknown, so the
// running member keeps running, nothing is disabled or unwired, and a refresh starts no new shipped plugin. A project that
// is really deleted is wound down only by the project deletion service.
test("UPP-21 S-partition-isolation a partition the bound catalog no longer lists is unknown: its running member keeps running, nothing is disabled or unwired, and a refresh starts no new shipped plugin", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("分区 A", [builtinPluginUuid("dataset")]);
  await f.host.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.create, { title: "A" });
  const host = existingPartitionPluginHost(f.home), services = host?.services;
  assert.ok(host && services, "the Host started the partition services");
  const installId = installIdentity((await import("@molis-ai/molis-work-plugin-dataset")).datasetManifest);
  services.registerDue({ install_id: installId, plugin_id: DATASET, partition_id: a.project_id }, { entry_key: "k", due_at: new Date(Date.now() + 3_600_000).toISOString() });
  const disabled = t.mock.method(services, "pluginDisabled");
  const shipped = new Set(host.plugins());
  const startedIn = () => host.assembly.instances().filter(item => item.partition_id === a.project_id).map(item => item.plugin_id).sort();
  const enabledIn = () => f.host.withProject(a.reference, async runtime => {
    const state = await runningProjectPluginState(runtime.store, a.project_id);
    return (state?.partitions?.platforms() ?? []).flatMap(platform => [...platform.supervisor.enabledPluginIds()]).filter(id => shipped.has(id)).sort();
  });
  const dueIn = () => duePartitionsForInstall(f.home, installId);
  const wiringRows = () => f.host.withProject(a.reference, runtime => ["plugin_port_bindings", "plugin_input_groups"].flatMap(table => {
    try { return runtime.store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => JSON.stringify({ table, row })); }
    catch (error) { if (/no such table/u.test(String(error))) return []; throw error; }
  }));
  assert.deepEqual(startedIn(), datasetMembers);
  const enabledBefore = await enabledIn(), wiringBefore = await wiringRows();
  assert.ok(enabledBefore.includes(DATASET));

  const catalog = f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  await catalog.withCatalog({ homeDirectory: f.home }, value => value.commit(() => value.recycle.change({ project_id: a.project_id, actor_id: "test", operation_id: "recycle-a", recycled: true }, () => {})));
  assert.equal(await catalog.withCatalog({ homeDirectory: f.home }, value => value.listPartitions().some(item => item.project_id === a.project_id)), false, "the catalog no longer lists A");

  assert.deepEqual(await host.refresh(a.project_id), [], "a round with unknown membership switches nothing");
  assert.deepEqual(await f.host.withProject(a.reference, runtime => refreshRunningProjectPlugins(runtime.store, a.project_id)), []);
  assert.deepEqual(startedIn(), datasetMembers, "the running members are not stopped");
  assert.deepEqual(await enabledIn(), enabledBefore, "and still counted enabled");
  assert.equal(disabled.mock.callCount(), 0, "nothing was disabled: no due entry or overview row is dropped");
  assert.deepEqual(dueIn(), [a.project_id]);
  assert.deepEqual(await wiringRows(), wiringBefore, "no wiring row was bound or taken off");
});

// An unknown membership stops nothing, so the recycle bin cannot lean on it: both ways a project goes there close it first, through the one
// `ProjectDeletionService` and the Host's `closeProject` (the product entry's ports, and the ports the Host hands the personal catalog sync).
test("UPP-21 S-partition-isolation recycling a project, here or by a synced recycle, closes it first: its plugin instance stops, no request or due wake reopens it, its due entry waits and a restore brings it back", { timeout: 175_000 }, async t => {
  // The recycle bin is a personal space's (a local Home deletes instead): the Home is one before its Host starts.
  const owner = personalStorageSpace("https://auth.example.test", "work", "alice");
  const personalHome = await realpath(await mkdtemp(join(tmpdir(), "molis-work-recycle-")));
  ensureStorageSpace(personalHome, owner);
  const f = await serveHomeRuntime(t, { homeDirectory: personalHome });
  const here = await f.project("本机回收", [builtinPluginUuid("dataset")]), synced = await f.project("同步回收", [builtinPluginUuid("dataset")]), kept = await f.project("留下的项目", [builtinPluginUuid("dataset")]);
  for (const p of [here, synced, kept]) await f.host.actionClient(p.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, p.project_id), datasetActions.create, { title: p.project_id });
  const host = existingPartitionPluginHost(f.home), services = host?.services;
  assert.ok(host && services, "the Host started the partition services");
  const installId = installIdentity((await import("@molis-ai/molis-work-plugin-dataset")).datasetManifest);
  for (const p of [here, synced]) services.registerDue({ install_id: installId, plugin_id: DATASET, partition_id: p.project_id }, { entry_key: "k", due_at: new Date(Date.now() + 3_600_000).toISOString() });
  const running = () => host.assembly.instances().filter(item => item.plugin_id === DATASET).map(item => item.partition_id).sort();
  const open = () => f.host.projects().map(row => row.project_id).sort();
  const dueIn = () => duePartitionsForInstall(f.home, installId).sort();
  assert.deepEqual(running(), [here.project_id, synced.project_id, kept.project_id].sort());
  const closed = async (p: typeof here, how: string) => {
    assert.equal(running().includes(p.project_id), false, `${how}: the plugin instance stopped`);
    assert.equal(open().includes(p.project_id), false, `${how}: the project's runtime (its clock and Home jobs) is closed`);
    await assert.rejects(f.host.withProject(p.reference, async () => undefined), { code: "host.project_closing" }, `${how}: a request does not reopen it`);
    await assert.rejects(host.assembly.acquire(DATASET, p.project_id, "due"), unavailable, `${how}: a due wake does not reopen it`);
    assert.equal(running().includes(p.project_id), false);
    assert.equal(dueIn().includes(p.project_id), true, `${how}: its due entry waits for a restore`);
  };
  // The Host's own work (the knowledge catch-up two seconds after a project's last change, say) enters a project in many short turns, so one that
  // was unused a moment ago can be in use again when a door looks. Both doors then refuse, change nothing and say so; whoever asked asks again.
  const inUse = (error: { code?: unknown; details?: { sync_waiting?: unknown } }) => error.code === "catalog.project_task_live" && error.details?.sync_waiting === true;
  const recycledNow = (p: typeof here) => catalog.withCatalog({ homeDirectory: f.home }, value => value.recycle.isRecycled(p.project_id));
  const refused = async (p: typeof here, how: string) => {
    assert.equal(await recycledNow(p), false, `${how}: a refused recycle leaves the project where it was`);
    assert.equal(running().includes(p.project_id), true, `${how}: a refused recycle stops nothing`);
  };

  // ① The product entry: the recycle route of the settings page.
  const catalog = f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  const recycle = async (recycled: boolean, operation: string) => f.request(`/api/settings/projects/${here.project_id}/recycle`, { method: "POST",
    body: { recycled, operation_id: operation } });
  for (;;) {
    await f.host.projectUnused(here.reference);
    const recycled = await recycle(true, "upp21-recycle-here");
    if (recycled.status === 200) break;
    const body = await recycled.text();
    assert.ok(inUse(JSON.parse(body)), body);
    await refused(here, "recycled here");
  }
  await closed(here, "recycled here");

  // ② Another device recycled it: the personal catalog registration receives it through the lifecycle service the Host gives it.
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const lifecycle = new ProjectDeletionService(catalog.withCatalog, { isPanelAlive: () => false,
    isProjectBusy: databasePath => f.host.synchronization.isProjectBusy(databasePath),
    // Closing waits for the call held below: letting it go here makes a recycle that wrongly gets this far land and fail the test, not hang it.
    releaseProject: async databasePath => { finish.resolve(); await f.host.closeProject(databasePath); } });
  const registration = createPersonalCatalogRegistration(f.home, owner.spaceId, "alice", () => {}, catalog.withCatalog, { service: lifecycle, assertChildrenSettled() {} });
  await registration.refresh();
  let revision = 0; const base = new Map<string, number>();
  for (let next = registration.withReplica(r => r.next()); next; next = registration.withReplica(r => r.next())) {
    const event = next; revision++; registration.withReplica(r => r.acknowledge(event.key, event.operationId, revision)); base.set(event.key, revision);
  }
  const remote = { key: synced.project_id, operationId: "upp21-remote-recycle", base: base.get(synced.project_id)!, revision: revision + 1, value: null };
  // One round of sync: a refusal marked `sync_waiting` keeps the event, and the next round receives it again as a retry (`replayDeferred`).
  const receive = async (retry: boolean) => {
    await registration.prepare(remote, { retry });
    await registration.withMutation!({ kind: "receive", event: remote, retry }, () => registration.withReplica(r => r.receive(remote, { retry })));
  };
  const using = f.host.withProject(synced.reference, async () => { entered.resolve(); await finish.promise; });
  await entered.promise;
  try {
    await assert.rejects(receive(false), inUse, "a synced recycle waits while the project is in use");
    await refused(synced, "recycled by sync");
  } finally { finish.resolve(); await using; }
  for (let landed = false; !landed;) {
    await f.host.projectUnused(synced.reference);
    try { await receive(true); landed = true; }
    catch (error) {
      if (!inUse(error as { code?: unknown })) throw error;
      await refused(synced, "recycled by sync");
      // Nothing above waits for more than a microtask: without a turn of the event loop a refusal that never ends would hang here, past the test's timeout.
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  assert.equal(await recycledNow(synced), true, "the synced recycle landed");
  await closed(synced, "recycled by sync");
  assert.deepEqual(running(), [kept.project_id], "the project that stayed keeps its instance");

  // A restore here brings the project, its plugin and its due entry back.
  const restored = await recycle(false, "upp21-restore-here");
  assert.equal(restored.status, 200, await restored.clone().text());
  await f.host.actionClient(here.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, here.project_id), datasetActions.list, {});
  assert.equal(running().includes(here.project_id), true, "the restored project runs its plugin again");
  assert.deepEqual(dueIn(), [here.project_id, synced.project_id].sort());
});

test("partition release joins a failing disable without restoring its stopped instance", async () => withPartitions(async (home, a) => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const failure = new Error("stop failed");
  let starts = 0, stops = 0;
  const assembly = new PartitionPluginAssembly({ home, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    async start() {
      starts++;
      return { async stop() {
        stops++;
        if (stops === 1) { entered.resolve(); await finish.promise; throw failure; }
      } };
    } });
  try {
    (await assembly.acquire(PLUGIN, a, "due")).release();
    const disabling = assembly.stopPlugin(PLUGIN, a);
    await entered.promise;
    let released = false;
    const closing = assembly.stopPartition(a).finally(() => { released = true; });
    const disabled = assert.rejects(disabling, error => error === failure);
    await new Promise(resolve => setImmediate(resolve));
    const early = released;
    finish.resolve();
    await Promise.all([disabled, closing]);
    assert.equal(early, false, "the store cannot close while its instance is still stopping");
    assert.equal(stops, 1);
    assert.equal(assembly.started(PLUGIN, a), undefined);
    (await assembly.acquire(PLUGIN, a, "open")).release();
    assert.equal(starts, 2, "reopening starts a fresh instance");
  } finally { finish.resolve(); await assembly.close(); }
}));

test("a shared stop cannot pass a failed disable that restores the old instance", async () => withPartitions(async (home, a) => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const failure = new Error("stop failed");
  let stops = 0;
  const instance = { async stop() {
    if (++stops === 1) { entered.resolve(); await release.promise; throw failure; }
  } };
  const assembly = new PartitionPluginAssembly({ home, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    async start() { return instance; } });
  try {
    (await assembly.acquire(PLUGIN, a, "due")).release();
    const disabling = assert.rejects(assembly.stopPlugin(PLUGIN, a), error => error === failure);
    await entered.promise;
    const changing = assert.rejects(assembly.stopPlugin(PLUGIN), error => error === failure);
    release.resolve();
    await Promise.all([disabling, changing]);
    assert.equal(assembly.started(PLUGIN, a), instance);
    assert.equal(stops, 1);
  } finally { release.resolve(); await assembly.close(); }
}));

test("removing a sleeping partition member invalidates the due wake's pending catalog read", async () => withPartitions(async (home, a) => {
  const local = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const read = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let pause = false;
  try {
    const catalog = local.configurePersonalPlanning(home, async (options, operation) => {
      const result = await withMolisWorkProjectCatalog(options, operation);
      if (pause) { pause = false; read.resolve(); await resume.promise; }
      return result;
    });
    const member = (enabled: boolean) => catalog({ homeDirectory: home }, current => current.setPartitionPlugins(a, "local-person", { changes: [{ plugin_id: DATASET, enabled }], expected_revision: current.projectPluginMembershipWithRevision(a).revision }));
    await member(true);
    const host = existingPartitionPluginHost(home)!;
    assert.equal(host.isPartitionOpen(a), false);
    pause = true;
    const waking = host.assembly.acquire(DATASET, a, "due");
    await read.promise;
    await member(false);
    partitionPluginMembershipChanged(home, DATASET, a, false);
    resume.resolve();
    await assert.rejects(waking.then(lease => lease.release()), unavailable);
    assert.equal(host.platform(DATASET, a), undefined);
    assert.equal(local.projects().some(project => project.project_id === a), false, "no runtime was opened");
  } finally { resume.resolve(); await local.close(); }
}));

test("UPP-21 idle sweeps and unrelated stops leave a pending membership read valid", async () => withPartitions(async (home, a, b) => {
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  const assembly = new PartitionPluginAssembly({ home, partitioned: () => true, installation: () => record,
    members: async () => { reads++; await gate.promise; return [PLUGIN]; },
    async start() { return { async stop() {} }; } });
  const waiting = assembly.acquire(PLUGIN, a, "open");
  await assembly.sweep();
  await assembly.stopPartition(b);
  await assembly.stopPlugin(PLUGIN, b);
  gate.resolve();
  (await waiting).release();
  await assembly.close();
  assert.equal(reads, 1);
}));

test("UPP-21 batch 107 an instance read as enabled and switched off before it starts never starts; a new instance waits for the old one to finish stopping", async () => withPartitions(async (home, a) => {
  // A use that read the membership before a stop reads it again: the plugin was switched off there in between.
  let enabled = true, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const starts: string[] = [];
  const assembly = new PartitionPluginAssembly({ home, partitioned: () => true, installation: () => record,
    members: async () => { const answer = enabled ? [PLUGIN] : []; await gate; return answer; },
    async start(scope) { starts.push(scope.partition_id); return { async stop() {} }; } });
  const waiting = assembly.acquire(PLUGIN, a, "open");
  await new Promise(resolve => setImmediate(resolve));
  enabled = false;
  await assembly.stopPlugin(PLUGIN, a);
  release();
  await assert.rejects(waiting, unavailable, "it was switched off after the first reading");
  assert.deepEqual(starts, [], "and nothing started");
  await assembly.close();

  // The next instance of the same pair starts only once the stopping one has finished.
  const order: string[] = [];
  let finish!: () => void;
  const stopped = new Promise<void>(resolve => { finish = resolve; });
  let count = 0;
  const twice = new PartitionPluginAssembly({ home, partitioned: () => true, installation: () => record, members: () => [PLUGIN],
    async start() { const n = ++count; order.push(`start ${n}`); return { async stop() { order.push(`stopping ${n}`); if (n === 1) await stopped; order.push(`stopped ${n}`); } }; } });
  (await twice.acquire(PLUGIN, a, "open")).release();
  const stopping = twice.stopPlugin(PLUGIN, a);
  const again = twice.acquire(PLUGIN, a, "open");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ["start 1", "stopping 1"], "the new instance waits");
  finish();
  await stopping;
  (await again).release();
  assert.deepEqual(order, ["start 1", "stopping 1", "stopped 1", "start 2"]);
  await twice.close();
}));

const PARTITION_PACKAGE = "5e5e9806-508b-4f51-9917-045b1670c363";
function partitionSettingsPackage(version: string, keys: readonly string[], database: PluginDatabaseDeclaration = declaration) {
  const action = (operation: string) => ({ capability_id: `${PARTITION_PACKAGE}.settings.${operation}`, title: operation, description: operation, permissions: [] });
  const { read, write } = defineSettingsActions({ scope: "project", read: action("read"), write: { ...action("write"), effect: "local_write" } });
  return parsePluginPackage(codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [read.capability_id]: "return { values: [] };", [write.capability_id]: "return { values: [] };" });
    return { ...manifest, permissions: [{ permission: "storage:private", reason: "分区里的笔记库" }, { permission: "notes:read", reason: "读笔记" },
        { permission: "notes:write", reason: "写笔记" }],
      databases: { partition: database },
      actions: [read, write], settings_entries: { entries: keys.map(key => ({ key, title: { key: `${PARTITION_PACKAGE}.settings.${key.replace(".", "-")}` }, layers: ["project"], schema: { type: "string" } })),
        read: { capability_id: read.capability_id }, write: { capability_id: write.capability_id } },
      };
  }, { pluginId: PARTITION_PACKAGE, version }));
}

test("UPP-21 batch 107 a code package with a library in each partition installs in its partition instance and upgrades there; the old Manifest's settings are read from the Home install table", async () => withPartitions(async (home, a) => {
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const store = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const packages = new PluginPackageStore(home);
  const release = (version: string, keys: string[]) => {
    const bundle = partitionSettingsPackage(version, keys);
    return packages.save(bundle, readKeptPackage(bundle.payload));
  };
  const original = release("1.0.0", ["notes.style", "notes.width"]), replacement = release("2.0.0", ["notes.style"]);
  const extension = await packageExtensionHost(home), worker = { host: async () => extension };
  const first = codePackageDefinition(original, worker), next = codePackageDefinition(replacement, worker);
  const installs = openHomePluginStore(home);
  const ports = { store, ...openProjectVersionStores(store), projectId: a, actorId: "local-person", homeDirectory: home, actions: pluginActions(store, a),
    escapeHtml: String, translate: (value: string) => value };
  const scope = partitionPluginScope(home, a, PARTITION_PACKAGE, installIdentity(first.manifest));
  try {
    const instance = await startPartitionPluginInstance(ports, scope, [{ definition: first, grants: ["storage:private", "notes:read", "notes:write"] }], installs.db);
    try {
      assert.equal(instance.platform.supervisor.state(PARTITION_PACKAGE)?.status, "running");
      const homeRows = new SqlitePluginRuntimeRepository(installs.db);
      assert.equal(homeRows.get(scope.install_id)?.execution, "sandbox", "the Home row retains the plugin execution boundary");
      assert.equal(homeRows.get(scope.install_id)?.package_digest, original.digest);
      // The upgrade drops a setting the old version declared: what the old version declared is read from the Home install table, where its build is.
      const previousManifest = readHomePluginInstallations(home, { installId: scope.install_id })[0]?.manifest;
      assert.ok(previousManifest);
      assert.deepEqual(previousManifest.settings_entries?.entries.map(entry => entry.key), ["notes.style", "notes.width"]);
      const state = await instance.platform.upgrade(PARTITION_PACKAGE, next);
      assert.equal(state?.status, "running");
      assert.equal(homeRows.get(scope.install_id)?.execution, "sandbox", "the replacement keeps the same execution boundary");
      assert.equal(homeRows.get(scope.install_id)?.package_digest, replacement.digest);
      assert.equal(homeRows.get(scope.install_id)?.state, "installed", "and the Home row still holds no lifecycle");
      assert.equal(instance.platform.runtime.get(scope.install_id)?.state, "running", "the partition's instance runs the new content");
      assert.equal(existsSync(join(partitionRoot(home, a), "libraries", `${PARTITION_PACKAGE}.db`)), true, "on A's own library");

      // Decision 88 / Ruling 28 D11: replacing the same UUID with a changed databases.partition version and schema succeeds without locking.
      const evolvedDb: PluginDatabaseDeclaration = {
        ...declaration,
        version: 2,
        schema: `${declaration.schema} CREATE TABLE IF NOT EXISTS note_tags (tag TEXT PRIMARY KEY);`,
      };
      const evolvedBundle = partitionSettingsPackage("3.0.0", ["notes.style"], evolvedDb);
      const evolved = packages.save(evolvedBundle, readKeptPackage(evolvedBundle.payload));
      const evolvedState = await instance.platform.upgrade(PARTITION_PACKAGE, codePackageDefinition(evolved, worker));
      assert.equal(evolvedState?.status, "running", "same-UUID replacement with changed databases.partition schema succeeds (D11)");
      assert.equal(homeRows.get(scope.install_id)?.package_digest, evolved.digest);
      const opened = openScopedLibrary(scope, home, evolvedDb);
      try {
        const tables = (opened.reader.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(row => row.name);
        assert.ok(tables.includes("notes") && tables.includes("note_tags"), "partition library preserves existing table and applies new table idempotently");
      } finally { opened.close(); }
    } finally { await instance.stop(); }
  } finally { await extension.stop(); installs.db.close(); store.close(); }
}));

test("UPP-06 S-75 ⑥ production startPartitionPluginInstance without installedByHand refuses non-host in-process plugin", async () => withPartitions(async (home, a) => {
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const store = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const definition = partitionNotes();
  const installs = openHomePluginStore(home);
  const ports = { store, ...openProjectVersionStores(store), projectId: a, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions: pluginActions(store, a) };
  const scope = partitionPluginScope(home, a, PLUGIN, installIdentity(definition.manifest));
  try {
    await assert.rejects(
      startPartitionPluginInstance(ports, scope, [{ definition }], installs.db),
      (error: unknown) => error instanceof ActionError && error.code === "actions.plugin_unavailable"
        && (error.details as { code?: unknown } | undefined)?.code === "plugin.in_process_denied",
      "omitting installedByHand must deny non-host in-process plugins (S-75 ⑥)",
    );
    // 129-6 ②: the Home's table holds the release's preinstalled packages; the refused plugin left no row of its own.
    assert.equal((installs.db.prepare("SELECT count(*) AS count FROM plugin_runtime_installs WHERE install_id = ?").get(installIdentity(definition.manifest)) as { count: number }).count, 0, "no install row persisted on refusal");
    assert.equal(existsSync(join(partitionRoot(home, a), "libraries")), false, "no partition library created on refusal");
  } finally { installs.db.close(); store.close(); }
}));

for (const change of ["uninstall", "upgrade", "reinstall"] as const) {
  test(`a late partition stop cannot overwrite a committed ${change} in the Home install table`, async () => withPartitions(async (home, a, b) => {
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    const storeA = new LocalProjectDatabase(join(partitionRoot(home, a), "molis-work.db"));
    const storeB = new LocalProjectDatabase(join(partitionRoot(home, b), "molis-work.db"));
    const installs = openHomePluginStore(home), rows = new SqlitePluginRuntimeRepository(installs.db);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const definition: PluginDefinition = { ...partitionNotes(), async stop(context) {
      if (context.project_id === b) { entered.resolve(); await release.promise; }
    } };
    const next = { ...definition, manifest: { ...definition.manifest, name: "Updated notes" } };
    const start = (projectId: string, store: LocalProjectDatabase) => startPartitionPluginInstance({
      store, ...openProjectVersionStores(store), projectId, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home,
      actions: pluginActions(store, projectId), installedByHand: new Set([definition, next]),
    }, partitionPluginScope(home, projectId, PLUGIN, installIdentity(definition.manifest)), [{ definition }], installs.db);
    try {
      const first = await start(a, storeA);
      try {
        const other = await start(b, storeB), original = rows.get(PLUGIN)!;
        const closing = other.stop();
        let committed: PluginInstanceRecord | null;
        try {
          await Promise.race([entered.promise, closing]);
          if (change === "upgrade") {
            assert.equal((await first.platform.upgrade(PLUGIN, next))?.status, "running");
          } else {
            await first.platform.runtime.uninstall(PLUGIN, { retain_private_data: true });
            if (change === "reinstall") first.platform.runtime.install({ definition, deployment: "local", grants: original.grants });
          }
          committed = rows.get(PLUGIN);
          assert.ok(committed);
          assert.equal(committed.state, change === "uninstall" ? "uninstalled" : "installed");
          assert.equal(committed.manifest_digest, change === "upgrade" ? pluginManifestDigest(next.manifest) : original.manifest_digest);
          assert.equal(committed.installation_generation === original.installation_generation, change !== "reinstall");
        } finally { release.resolve(); await closing; }
        assert.deepEqual(rows.get(PLUGIN), committed);
      } finally { await first.stop(); }
    } finally { installs.db.close(); storeA.close(); storeB.close(); await host.close(); }
  }));
}

test("UPP-06 UPP-21 two partitions sharing Home plugin-runtime.db isolate instance runtime state: stopping or crashing B never breaks A or skips A's stop hook", async () => withPartitions(async (home, a, b) => {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const storeA = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const storeB = new LocalProjectDatabase(partitionRoot(home, b) + "/molis-work.db");
  const installs = openHomePluginStore(home);
  const writeNoteAction: ActionDefinition<{ id: string }, { count: number; partition: string }> = {
    capability_id: "com.example.partition-notes.write",
    operation: "command",
    action: {
      title: "写分区笔记", description: "在当前分区写入一条笔记", kind: "operation", effect: "local_write", scope: "project",
      audiences: ["user", "plugin"], permissions: ["notes:read", "notes:write"], subject_kinds: [],
      input_schema: { type: "object", properties: { id: { type: "string", minLength: 1 } }, required: ["id"] },
      output_schema: { type: "object", properties: { count: { type: "integer" }, partition: { type: "string" } }, required: ["count", "partition"] },
    },
  };
  const stopped: string[] = [];
  const started: string[] = [];
  let failStartOn: string | null = null;
  const definition: PluginDefinition = {
    manifest: { ...partitionNotes().manifest, actions: [writeNoteAction] },
    async start(context) {
      if (failStartOn === context.project_id) throw new Error("partition B start failed");
      started.push(context.project_id!);
      const db = context.services?.database;
      assert.ok(db, "per-partition instance receives services.database");
      return {
        views: [],
        actions: [bindActionHandler(writeNoteAction, async input => {
          await db.transaction(tx => {
            tx.run("INSERT INTO notes (note_id, partition_id) VALUES (?, ?)", [input.id, context.project_id!]);
          });
          const rows = db.all("SELECT note_id FROM notes");
          return { count: rows.length, partition: context.project_id! };
        })],
      };
    },
    async stop(context) { stopped.push(context.project_id!); },
  };
  const actionsA = pluginActions(storeA, a);
  const actionsB = pluginActions(storeB, b);
  const installId = installIdentity(definition.manifest);
  const scopeA = partitionPluginScope(home, a, PLUGIN, installId);
  const scopeB = partitionPluginScope(home, b, PLUGIN, installId);
  const portsA = { store: storeA, ...openProjectVersionStores(storeA), projectId: a, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions: actionsA, installedByHand: new Set([definition]) };
  const portsB = { store: storeB, ...openProjectVersionStores(storeB), projectId: b, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions: actionsB, installedByHand: new Set([definition]) };
  const callerFor = (projectId: string): ActionCallContext => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write"],
  });
  // In-process code registers under its plugin_id (`resolveActionProviderId`: the provider is where the code runs).
  const ref = { capability_id: writeNoteAction.capability_id, provider_id: definition.manifest.plugin_uuid };
  try {
    const instanceA = await startPartitionPluginInstance(portsA, scopeA, [{ definition }], installs.db);
    const instanceB = await startPartitionPluginInstance(portsB, scopeB, [{ definition }], installs.db);
    assert.deepEqual(started, [a, b]);
    // 129-6 ②: beside the release's preinstalled packages, this plugin has one row both partitions share.
    const homeRows = installs.db.prepare("SELECT record_json FROM plugin_runtime_installs WHERE install_id = ?").all(installId) as Array<{ record_json: string }>;
    assert.equal(homeRows.length, 1, "one shared Home install row for both partitions");
    assert.equal((JSON.parse(homeRows[0]!.record_json) as PluginInstanceRecord).state, "installed", "shared Home row keeps durable installed state rather than transient partition running state");

    assert.deepEqual(await actionsA.client.invoke(callerFor(a), ref, { id: "a-1" }), { count: 1, partition: a });
    assert.deepEqual(await actionsB.client.invoke(callerFor(b), ref, { id: "b-1" }), { count: 1, partition: b });

    // Stopping B must not corrupt Home's install row or break A's live actions / owned action invocation.
    await instanceB.stop();
    assert.deepEqual(stopped, [b], "B's stop hook ran");
    assert.deepEqual(await actionsA.client.invoke(callerFor(a), ref, { id: "a-2" }), { count: 2, partition: a }, "A keeps serving actions after B stopped");

    // Crashing B on restart must not mark Home crashed or break A either.
    failStartOn = b;
    await assert.rejects(startPartitionPluginInstance(portsB, scopeB, [{ definition }], installs.db), unavailable);
    failStartOn = null;
    assert.deepEqual(await actionsA.client.invoke(callerFor(a), ref, { id: "a-3" }), { count: 3, partition: a }, "A keeps serving actions after B crashed on start");

    // Stopping A afterwards must genuinely execute A's stop() hook and close its resources (not skipped by shutdownStops).
    await instanceA.stop();
    assert.deepEqual(stopped, [b, a], "A's stop hook genuinely ran after B had already stopped");
    await assert.rejects(actionsA.client.invoke(callerFor(a), ref, { id: "a-after-stop" }), { code: "actions.missing" });

    // Direct check on createPluginPlatform: invokeOwnedAction in A stays alive after B stops, and B's DB still has only its own row.
    const storageA = new SqlitePluginPrivateStorage(storeA.db), storageB = new SqlitePluginPrivateStorage(storeB.db);
    const makePlatform = (projectId: string, store: LocalProjectDatabase, storage: SqlitePluginPrivateStorage, scope: PartitionPluginScope) =>
      createPluginPlatform({
        project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, db: store.db, journal: store, ...openProjectVersionStores(store),
        ui: new UiHost(), privateStorageFor: (ctx, m) => storage.forPlugin(ctx, m),
        actions: pluginActions(store, projectId), home: { directory: home, completeText: () => null, consents: new HomeConsentLedger(home), assertStorageOwner: () => ({} as never), storedServiceAllows: () => undefined },
        inProcess: { admit: new Set([definition]) }, installDatabase: installs.db, partitionScope: scope,
      });
    const platformA = makePlatform(a, storeA, storageA, scopeA);
    const platformB = makePlatform(b, storeB, storageB, scopeB);
    try {
      await platformA.start([{ definition }]);
      await platformB.start([{ definition }]);
      const recA = platformA.runtime.get(installId);
      assert.equal(recA.state, "running");
      await platformB.runtime.stop(installId, { preserve_enabled: true });
      assert.equal(platformB.runtime.get(installId).state, "installed");
      assert.equal(platformA.runtime.get(installId).state, "running", "A's platform still sees its own running state after B stopped");
      const invoked = await platformA.invokeOwnedAction(
        { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: a, plugin_id: PLUGIN, install_id: installId, installation_generation: recA.installation_generation },
        ref,
        { id: "a-owned" },
        { beforeEffect: async () => {} },
      );
      assert.deepEqual(invoked, { count: 4, partition: a }, "invokeOwnedAction on A succeeds after B stopped");
      await platformB.runtime.start(installId);
      await platformB.runtime.reportCrash(installId, "plugin.process_crashed");
      assert.equal(platformB.runtime.get(installId).state, "crashed");
      assert.equal(platformA.runtime.get(installId).state, "running", "B crashing never poisons A's state");
      const checkCap = platformA.runtime.capturePermission(installId, "notes:write");
      assert.doesNotThrow(() => checkCap(), "A's captured permission holds even while B is crashed");
      await platformA.runtime.stop(installId, { preserve_enabled: true });
      assert.equal(platformA.runtime.get(installId).state, "installed");
    } finally {
      await platformB.closeCoordination();
      await platformA.closeCoordination();
    }
    const dbB = new DatabaseSync(join(partitionRoot(home, b), "libraries", `${PLUGIN}.db`), { readOnly: true });
    try { assert.deepEqual(dbB.prepare("SELECT note_id FROM notes").all().map(r => r.note_id), ["b-1"]); }
    finally { dbB.close(); }
  } finally { installs.db.close(); storeA.close(); storeB.close(); await host.close(); }
}));

test("UPP-06 S-partition-isolation S-64 real sandbox ownerFiles and project_database stay confined to each partition; symlinked plugin-files into B is refused on start and on uninstall", async () => withPartitions(async (home, a, b) => {
  const probeA = ownerFilesProbe("iso-files", "project");
  const probeB = ownerFilesProbe("iso-files", "project");
  probeA.sandboxed();
  probeB.sandboxed();
  const projA = ownerFilesProject(home, { file: partitionRoot(home, a) + "/molis-work.db", projectId: a });
  const projB = ownerFilesProject(home, { file: partitionRoot(home, b) + "/molis-work.db", projectId: b });
  try {
    const recA = projA.platform.runtime.install({ definition: probeA.definition, deployment: "local", grants: probeA.permissions }).install;
    const recB = projB.platform.runtime.install({ definition: probeB.definition, deployment: "local", grants: probeB.permissions }).install;
    await projA.platform.runtime.start(recA.install_id);
    await projB.platform.runtime.start(recB.install_id);

    probeA.behavior.write = client => client.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("from-A")));
    probeB.behavior.write = client => client.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("from-B")));
    await projA.client.invoke(probeA.caller(a), probeA.writeAction, {});
    await projB.client.invoke(probeB.caller(b), probeB.writeAction, {});
    const fileA = join(partitionRoot(home, a), "plugin-files", probeA.id, "catalog.json");
    const fileB = join(partitionRoot(home, b), "plugin-files", probeB.id, "catalog.json");
    assert.equal(readFileSync(fileA, "utf8"), "from-A");
    assert.equal(readFileSync(fileB, "utf8"), "from-B");

    // Path traversal from A trying to climb into B is refused.
    probeA.behavior.read = client => client.read(`../../../${b}/plugin-files/${probeB.id}/catalog.json`);
    await assert.rejects(projA.client.invoke(probeA.caller(a), probeA.readAction, {}), { code: "host.owner_file_invalid" });

    // Swap A's plugin-files directory for a symlink pointing into B's plugin-files:
    // both restarting A and uninstalling A (retain_private_data: false) MUST refuse and leave B's file intact.
    await projA.platform.runtime.stop(recA.install_id);
    const holderA = join(partitionRoot(home, a), "plugin-files");
    const holderB = join(partitionRoot(home, b), "plugin-files");
    rmSync(holderA, { recursive: true, force: true });
    symlinkSync(holderB, holderA);

    await assert.rejects(projA.platform.runtime.start(recA.install_id), { code: "plugin.executor_failed" });
    assert.equal(projA.platform.runtime.get(recA.install_id).last_error_code, "actions.forbidden", "sandboxOwnerFilesFor refuses symlink into partition B before mkdirSync/open");

    await assert.rejects(
      projA.platform.runtime.uninstall(recA.install_id, { retain_private_data: false }),
      { code: pluginErrors.declaration_invalid("x", { key: "" }).code },
      "removing the uninstalled plugin's files (removePluginOwnerFiles) refuses to follow partition A's symlink into partition B",
    );
    assert.equal(readFileSync(fileB, "utf8"), "from-B", "partition B's owner files are completely untouched");
  } finally {
    await projA.close();
    await projB.close();
  }

  // Real services.database partition isolation: each partition's plugin instance only sees its own partition's library.
  const projDecl: PartitionPluginDatabaseDeclaration = {
    version: 1,
    schema: "CREATE TABLE pitems (item_id TEXT PRIMARY KEY, owner_partition TEXT NOT NULL);",
    read_permission: "pitems:read", write_permission: "pitems:write",
  };
  const writeItem: ActionDefinition<{ id: string }, string[]> = {
    capability_id: "com.example.pitems.write", operation: "command",
    action: {
      title: "写分区表", description: "写入分区独立库插件表", kind: "operation", effect: "local_write", scope: "project",
      audiences: ["user"], permissions: ["pitems:read", "pitems:write"], subject_kinds: [],
      input_schema: { type: "object", properties: { id: { type: "string", minLength: 1 } }, required: ["id"] },
    },
  };
  const projDef: PluginDefinition = {
    manifest: {
      plugin_uuid: "ee026aed-7932-416d-8406-34027162ad58", name: "PItems",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [
        { permission: "storage:private", reason: "private" },
        { permission: "pitems:read", reason: "read" },
        { permission: "pitems:write", reason: "write" },
      ],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      actions: [writeItem], databases: { partition: projDecl },
    },
    async start(context) {
      const pdb = context.services?.database;
      assert.ok(pdb, "database is bound");
      return {
        views: [], actions: [bindActionHandler(writeItem, async input => {
          await pdb.transaction(tx => {
            tx.run("INSERT INTO pitems (item_id, owner_partition) VALUES (?, ?)", [input.id, context.project_id!]);
          });
          return pdb.all("SELECT item_id FROM pitems ORDER BY item_id").map(row => String(row.item_id));
        })],
      };
    },
  };
  const storeA = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const storeB = new LocalProjectDatabase(partitionRoot(home, b) + "/molis-work.db");
  const actionsA = pluginActions(storeA, a), actionsB = pluginActions(storeB, b);
  const storageA = new SqlitePluginPrivateStorage(storeA.db), storageB = new SqlitePluginPrivateStorage(storeB.db);
  const homeSide = testPluginPlatformHome(home, () => null);
  const platA = createPluginPlatform({ project_id: a, actor_id: LOCAL_PERSON_ACTOR_ID, db: storeA.db, journal: storeA, ...openProjectVersionStores(storeA), ui: new UiHost(), privateStorageFor: (c, m) => storageA.forPlugin(c, m), actions: actionsA, home: homeSide, partitionScope: partitionPluginScope(home, a, projDef.manifest.plugin_uuid, projDef.manifest.plugin_uuid), inProcess: { admit: new Set([projDef]) } });
  const platB = createPluginPlatform({ project_id: b, actor_id: LOCAL_PERSON_ACTOR_ID, db: storeB.db, journal: storeB, ...openProjectVersionStores(storeB), ui: new UiHost(), privateStorageFor: (c, m) => storageB.forPlugin(c, m), actions: actionsB, home: homeSide, partitionScope: partitionPluginScope(home, b, projDef.manifest.plugin_uuid, projDef.manifest.plugin_uuid), inProcess: { admit: new Set([projDef]) } });
  try {
    await platA.start([{ definition: projDef }]);
    await platB.start([{ definition: projDef }]);
    const ref = { capability_id: writeItem.capability_id, provider_id: projDef.manifest.plugin_uuid };
    const rowsA = await actionsA.client.invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: a, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pitems:read", "pitems:write"] }, ref, { id: "only-a" });
    const rowsB = await actionsB.client.invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: b, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pitems:read", "pitems:write"] }, ref, { id: "only-b" });
    assert.deepEqual(rowsA, ["only-a"]);
    assert.deepEqual(rowsB, ["only-b"]);
  } finally {
    await platA.closeCoordination();
    await platB.closeCoordination();
    storeA.close();
    storeB.close();
  }
}));

test("UPP-06 S-82 S-147 per-partition plugin declaring settings_entries starts in multiple partitions and upgrades without self-conflict, another plugin may name the same setting, and illegal partition upgrade SQL is refused", async () => withPartitions(async (home, a, b) => {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const storeA = new LocalProjectDatabase(partitionRoot(home, a) + "/molis-work.db");
  const storeB = new LocalProjectDatabase(partitionRoot(home, b) + "/molis-work.db");
  const installs = openHomePluginStore(home);
  const makeSettingsPlugin = (pluginId: string, version: string, key: string, extra: Partial<PluginDefinition["manifest"]> = {}): PluginDefinition => {
    const { read, write } = defineSettingsActions({
      scope: "project",
      read: { capability_id: `${pluginId}.settings.read`, title: "read", description: "read", permissions: [] },
      write: { capability_id: `${pluginId}.settings.write`, effect: "local_write", title: "write", description: "write", permissions: [] },
    });
    return {
      manifest: {
        plugin_uuid: pluginId, name: version === "1.0.0" ? pluginId : `${pluginId} (${version})`,
        publisher: { publisher_id: "example" },
        entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
        permissions: [
          { permission: "storage:private", reason: "db" },
          { permission: "notes:read", reason: "read" },
          { permission: "notes:write", reason: "write" },
        ],
        capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
        actions: [read, write],
        settings_entries: {
          entries: [{ key, title: { key: `${pluginId.split(".").pop()}.settings.title` }, layers: ["project"], schema: { type: "string" } }],
          read: { capability_id: read.capability_id },
          write: { capability_id: write.capability_id },
        },
        databases: { partition: declaration },
        ...extra,
      },
      async start() {
        return { actions: [bindActionHandler(read, () => ({ values: [] })), bindActionHandler(write, () => ({ values: [] }))] };
      },
    };
  };
  const v1 = makeSettingsPlugin("22e1d958-e830-4aef-a384-57cae077ff25", "1.0.0", "pnotes.mode");
  const v2 = makeSettingsPlugin("22e1d958-e830-4aef-a384-57cae077ff25", "2.0.0", "pnotes.mode");
  const rival = makeSettingsPlugin("8080ac74-1f40-4b93-a6fe-817c0bef6e39", "1.0.0", "pnotes.mode");
  const installId = installIdentity(v1.manifest);
  const scopeA = partitionPluginScope(home, a, v1.manifest.plugin_uuid, installId);
  const scopeB = partitionPluginScope(home, b, v1.manifest.plugin_uuid, installId);
  const storageA = new SqlitePluginPrivateStorage(storeA.db), storageB = new SqlitePluginPrivateStorage(storeB.db);
  const homePort = { directory: home, completeText: () => null, consents: new HomeConsentLedger(home), assertStorageOwner: () => ({} as never), storedServiceAllows: () => undefined };
  const platA = createPluginPlatform({ project_id: a, actor_id: LOCAL_PERSON_ACTOR_ID, db: storeA.db, journal: storeA, ...openProjectVersionStores(storeA), ui: new UiHost(), privateStorageFor: (c, m) => storageA.forPlugin(c, m), actions: pluginActions(storeA, a), home: homePort, inProcess: { admit: new Set([v1, v2, rival]) }, installDatabase: installs.db, partitionScope: scopeA });
  const platB = createPluginPlatform({ project_id: b, actor_id: LOCAL_PERSON_ACTOR_ID, db: storeB.db, journal: storeB, ...openProjectVersionStores(storeB), ui: new UiHost(), privateStorageFor: (c, m) => storageB.forPlugin(c, m), actions: pluginActions(storeB, b), home: homePort, inProcess: { admit: new Set([v1, v2]) }, installDatabase: installs.db, partitionScope: scopeB });
  try {
    const repA = await platA.start([{ definition: v1 }]);
    assert.deepEqual(repA.running, [v1.manifest.plugin_uuid], `v1 must start without settings_entries self-conflict: ${JSON.stringify(repA)}`);
    const repB = await platB.start([{ definition: v1 }]);
    assert.deepEqual(repB.running, [v1.manifest.plugin_uuid], `second partition must also start without self-conflict: ${JSON.stringify(repB)}`);

    const upgraded = await platA.upgrade(v1.manifest.plugin_uuid, v2);
    assert.equal(upgraded?.status, "running", `upgrade reading v1 release from Home install table must succeed: ${JSON.stringify(upgraded)}`);

    // A setting is named under the plugin that declares it (user decision 2026-11-28, batch 109): another plugin may declare the same key.
    // S-82 keeps the Home-wide owners of artifact types and link kinds, which this plugin declares none of.
    assert.doesNotThrow(
      () => platA.runtime.install({ definition: rival, deployment: "local", grants: ["storage:private", "notes:read", "notes:write"] }),
    );
  } finally {
    await platB.runtime.stop(installId, { preserve_enabled: true }).catch(() => {});
    await platA.runtime.stop(installId, { preserve_enabled: true }).catch(() => {});
    await platB.closeCoordination();
    await platA.closeCoordination();
    installs.db.close();
    storeA.close();
    storeB.close();
    await host.close();
  }
}));

test("UPP-21 sweep does not stop an instance with pending start waiters, and stopping a failing start does not throw spurious AggregateError", async () => withPartitions(async (home, a) => {
  let now = 0;
  let resolveStart!: () => void;
  let stops = 0;
  const assembly = new PartitionPluginAssembly({
    home, idleMs: 1000, now: () => now, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    start: () => new Promise<{ stop(): Promise<void> }>(resolve => {
      resolveStart = () => resolve({ async stop() { stops += 1; } });
    }),
  });
  const acquiring = assembly.acquire(PLUGIN, a, "open");
  await new Promise(resolve => setImmediate(resolve));
  now = 5000;
  assert.equal(await assembly.sweep(), 0, "sweep skips an instance while callers await its start");
  assert.equal(stops, 0);
  resolveStart();
  const lease = await acquiring;
  assert.equal(lease.scope.partition_id, a);
  lease.release();
  now = 7000;
  assert.equal(await assembly.sweep(), 1, "once released and idle, sweep stops it");
  assert.equal(stops, 1);

  let rejectStart!: (error: Error) => void;
  const failing = new PartitionPluginAssembly({
    home, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    start: () => new Promise<{ stop(): Promise<void> }>((_resolve, reject) => { rejectStart = reject; }),
  });
  const pendingAcquire = failing.acquire(PLUGIN, a, "open");
  await new Promise(resolve => setImmediate(resolve));
  const concurrentStop = failing.stopPlugin(PLUGIN, a);
  rejectStart(new Error("boom-on-start"));
  await concurrentStop; // Must resolve without throwing AggregateError for a start that never produced a handle.
  await assert.rejects(pendingAcquire, /boom-on-start/u);
  assert.deepEqual(failing.instances(), []);
}));

// UPP-05, G3 (decisions 66 and 88 D13): a plugin's library is one partition's, so no shipped plugin keeps a `project_id` in a table of its own.
// Read from the tables its declaration really makes; a query that still narrowed by that column could not be prepared over them.
test("UPP-05 S-partition-isolation no shipped plugin's partition library has a project_id column", () => {
  const libraries = PREINSTALLED_LIST.flatMap(({ plugin_uuid, manifest }) => manifest.databases?.partition ? [{ package_name: `${manifest.name} (${plugin_uuid})`, declared: manifest.databases.partition }] : []);
  assert.ok(libraries.length > 0, "the shipped plugins declare partition libraries");
  for (const { package_name, declared } of libraries) {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(declared.schema);
      const columns = db.prepare("SELECT m.name AS table_name, c.name AS column_name FROM sqlite_schema m, pragma_table_info(m.name) c WHERE m.type = 'table'").all();
      assert.ok(columns.length > 0, `${package_name} makes tables`);
      assert.deepEqual(columns.filter(row => row.column_name === "project_id").map(row => row.table_name), [], package_name);
    } finally { db.close(); }
  }
});

test("F-hc2-18: releasing a partition while refresh is in flight leaves zero leaked instances or failure records", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("并发释放分区", [builtinPluginUuid("dataset")]);
  await f.host.actionClient(a.reference).invoke(runtimePerson(DATASET_ACTION_PERMISSIONS, a.project_id), datasetActions.create, { title: "初始" });
  const partitionHost = existingPartitionPluginHost(f.home);
  assert.ok(partitionHost, "the Home runs the partition plugin host");
  await partitionHost.assembly.stopPlugin(DATASET, a.project_id);
  const refreshing = partitionHost.refresh(a.project_id);
  await partitionHost.releasePartition(a.project_id);
  await refreshing;
  assert.deepEqual(partitionHost.assembly.instances().filter(item => item.partition_id === a.project_id), []);
  assert.equal(partitionHost.failure(a.project_id, DATASET), undefined);
});

test("UPP-06 S-partition-isolation overview.read@1: the person reads every partition's waiting entries, the assistant only what the person granted in its settings, revoked at once; other callers are refused", { timeout: 60_000 }, async t => {
  const { openTestHome } = await import("./fixtures/test-home.js");
  const { ATTENTION_OVERVIEW_SOURCE } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { OVERVIEW_PROVIDER_ID, overviewReadAction } = await import("@molis-ai/molis-work-contracts/platform/plugin");
  const { PERSONAL_SPACE_PROJECT_ID } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { capability } = await import("@molis-ai/molis-work-contracts/platform/permissions");
  let inaccessible: string | undefined;
  const home = await openTestHome(t, { host: { overviewProjectAccess: (_caller, id) => id !== inaccessible } });
  const a = await home.createProject("总览 A", ["todo", "goals"].map(builtinPluginUuid)), b = await home.createProject("总览 B", ["todo", "goals"].map(builtinPluginUuid));
  for (const project of [a, b]) await home.host.actionClient(project.reference).invoke(
    runtimePerson(TODO_ACTION_PERMISSIONS, project.project_id), todoActions.create, { title: project.project_id });
  // Two "waiting on you" entries of the kind Goals declares, written in Goals' own partition library, one per project, and one
  // already done that is not shown.
  const goals = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const { ATTENTION_TABLE_SQL } = await import("@molis-ai/molis-work-contracts/platform/plugin");
  const { bindDatabaseSpace } = await import("@molis-ai/molis-work-storage");
  const space = ensureStorageSpace(home.home);
  for (const [project, entry, status] of [[a, "wait-a", "open"], [b, "wait-b", "in_progress"], [a, "done-a", "done"]] as const) {
    const file = partitionPluginScope(home.home, project.project_id, goals, goals).libraryPath();
    mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA journal_mode=WAL; ${ATTENTION_TABLE_SQL.replace(/CREATE (TABLE|INDEX) /g, "CREATE $1 IF NOT EXISTS ")}`);
      bindDatabaseSpace(db, space);
      db.prepare(`INSERT INTO molis_attention_entries (entry_id, subject_type, subject_id, reason, status, detail_json, revision, incarnation, created_at, updated_at, completed_at)
        VALUES (?, 'goal_decision', ?, 'goal_decision', ?, '{}', 1, 'incarnation-1', '2026-11-26T09:00:00.000Z', '2026-11-26T09:00:00.000Z', ?)`)
        .run(entry, `subject-${entry}`, status, status === "done" ? "2026-11-26T09:00:00.000Z" : null);
    } finally { db.close(); }
  }
  // Written past the owner, so the overview is told as an owner's write tells it.
  for (const project of [a, b]) partitionChanged(home.home, project.project_id, ATTENTION_OVERVIEW_SOURCE);
  const client = home.host.homeActionClient(), read = { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID };
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null } as ActionCallContext;
  const assistant = { ...person, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1" } as ActionCallContext;
  const readKind = (caller: ActionCallContext, kind: OverviewKind) => refreshedOverviewItems(page =>
    client.invoke(caller, read, { kinds: [kind], ...page }) as Promise<OverviewReadResult>);
  const rows = async (caller: ActionCallContext) => (await readKind(caller, "notification"))
    .filter(row => row.install_id === ATTENTION_OVERVIEW_SOURCE).map(row => [row.partition_id, row.row_id, row.fields] as const).sort();

  const byPerson = await rows(person);
  assert.deepEqual(byPerson.map(([partition, id]) => [partition, id]), [[a.project_id, `${goals}:wait-a`], [b.project_id, `${goals}:wait-b`]].sort(),
    "the person reads both projects' open entries; a done one is not listed");
  assert.equal(byPerson[0]![2].title, "goal_decision", "the row carries the owner's reason word, not a copy of the object");
  assert.deepEqual(await rows(assistant), [], "D-13/C-11: the assistant reads nothing until Personal Space cross-space switch enables a project");

  // D-13: Personal Space › Space Settings cross-space switch stored in UnifiedPermissionService.
  const permissions = home.host.permissions!.service;
  const toggleCross = (cap: string, enabled: boolean) => permissions.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID },
    { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: cap, enabled },
  );
  // Ticking A alone without turning on master space:cross still grants nothing (default blind).
  await toggleCross(capability.spaceUse(a.project_id), true);
  assert.deepEqual(await rows(assistant), [], "ticking a space without space:cross stays blind");
  await toggleCross(capability.spaceCross, true);
  const gotA = await rows(assistant);
  assert.deepEqual(gotA.map(([partition, id]) => [partition, id]), [[a.project_id, `${goals}:wait-a`]], "enabled A: A's entry is returned, nothing of B");
  assert.equal(gotA[0]![2].title, "goal_decision");
  await toggleCross(capability.spaceUse(a.project_id), false);
  assert.deepEqual(await rows(assistant), [], "C-09: unchecking A takes effect on the next read");

  await toggleCross(capability.spaceUse("all"), true);
  assert.equal((await rows(assistant)).length, 2, "space:use:all covers both A and B");
  const tasks = async () => (await readKind(assistant, "task")).map(task => task.fields.title).sort();
  assert.deepEqual(await tasks(), [a.project_id, b.project_id].sort());
  inaccessible = a.project_id;
  assert.deepEqual(await tasks(), [b.project_id], "the same live deny removes A from plugin summaries as from platform notifications");
  assert.deepEqual((await rows(assistant)).map(([id]) => id), [b.project_id], "live project access narrows an unchanged cross-space grant on a warm cache");
  assert.deepEqual((await rows(person)).map(([id]) => id), [b.project_id]);
  await toggleCross(capability.spaceCross, false);
  assert.deepEqual(await rows(assistant), [], "C-09: turning off space:cross immediately revokes all cross-space overview reads");

  for (const [label, caller] of [
    ["an Agent of its own (not the person)", { ...assistant, actor_id: "agent:runtime-1" }],
    ["an MCP client", { ...person, audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } }],
    ["a workflow", { ...person, audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } }],
    // As the Host builds a call a plugin's action directory hands on from the person's direct entry (P0-B: it carries the entry's proof).
    ["a call handed on by a plugin", { ...person, delegated_by: "some-install", delegated_audience: "user", delegated_from_person: true }],
  ] as const) await assert.rejects(client.invoke(caller as ActionCallContext, read, {}), (error: ActionError) => error.code === "actions.forbidden" || error.code === "actions.unavailable", label);
  // Without the Host's proof of the person's direct entry, the plugin that handed it on answers for the target itself and is refused first.
  await assert.rejects(client.invoke({ ...person, delegated_by: "some-install" } as ActionCallContext, read, {}), { code: "actions.plugin_permission" },
    "a call handed on by a plugin without the person's entry proof");
});

test("UPP-06 S-partition-isolation AP-01 partitionOverviewLibraries, attentionOverviewLibrary, and overview index reject symlink escapes across partitions", async () => withPartitions(async (home, a, b) => {
  const codingId = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const partManifest = { plugin_uuid: codingId, databases: { partition: { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "r", write_permission: "w" } }, overview_projection: { kinds: ["background_task"] } } as never;
  const dbBPath = join(partitionRoot(home, b), "molis-work.db");
  const dbB = new LocalProjectDatabase(dbBPath);
  dbB.close();
  const codingLibB = openScopedLibrary(partitionPluginScope(home, b, codingId, "coding-install"), home, { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "r", write_permission: "w" });
  try {
    codingLibB.writer.prepare(`INSERT INTO ${OVERVIEW_TABLE} (kind, row_id, title, state, waiting, updated_at)
      VALUES ('background_task', 's-b', 'B 的秘密任务', 'running', 0, '2026-11-26T09:00:00.000Z')`).run();
  } finally { codingLibB.close(); }
  const codingLibBPath = partitionPluginScope(home, b, codingId, "coding-install").libraryPath();
  const codingLibAPath = partitionPluginScope(home, a, codingId, "coding-install").libraryPath();
  mkdirSync(dirname(codingLibAPath), { recursive: true });
  rmSync(codingLibAPath, { force: true });
  symlinkSync(codingLibBPath, codingLibAPath);

  // Replace A's molis-work.db with a symlink pointing to B's molis-work.db.
  const dbAPath = join(partitionRoot(home, a), "molis-work.db");
  rmSync(dbAPath, { force: true });
  symlinkSync(dbBPath, dbAPath);

  assert.throws(() => attentionOverviewLibrary(home, a), forbidden, "attentionOverviewLibrary rejects symlinked molis-work.db");
  const resolved = partitionOverviewLibraries(home, [a, b].map(partition_id => ({ partition_id, plugins: [{ install_id: "coding-install", manifest: partManifest }] })));
  assert.deepEqual(resolved.map(library => library.partition_id), [b], "partitionOverviewLibraries skips symlinked partition library in A");

  // Defense in depth: even if a library descriptor with A's symlinked path reaches readLibrary or readOverview directly, it is refused and returns null/empty.
  const index = openOverviewIndex({ homeDirectory: home, partitionRoot });
  try {
    assert.equal(index.readLibrary({ partition_id: a, install_id: "coding-install", plugin_id: codingId, path: codingLibAPath, kinds: ["background_task"] }), null);
  } finally { index.close(); }
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("never woken"); } } });
  try {
    const forgedAttention = { partition_id: a, install_id: ATTENTION_OVERVIEW_SOURCE, plugin_id: ATTENTION_OVERVIEW_SOURCE, path: dbAPath, kinds: ["notification"] as const, table: "attention" as const };
    assert.deepEqual(services.overview.refresh(forgedAttention).next(), { done: true, value: null }, "readAttentionLibrary refuses symlinked molis-work.db");
    const items = allPageItems(page => services.readOverview(runtimePerson([], null), [forgedAttention], () => ({ readable: [a], grants: [] }), page));
    assert.deepEqual(items, []);
  } finally { services.close(); }
}));

test("UPP-34 V11 AP-03 AP-17 AP-06 AP-10 AP-11 Host partitionChanged arms synced dormant reminders, overview reads dormant installed packages, disabling main-DB plugins clears stale rows, and live recheck/mid-start stop hold", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const a = await f.project("休眠提醒 A", ["todo", "images"].map(builtinPluginUuid));
  const host = existingPartitionPluginHost(f.home), services = host?.services;
  assert.ok(host && services, "the Host started partition services");

  // AP-03: close partition A and stop Todo, then write a reminder directly to A's todo.db (simulating cross-device sync).
  await f.host.closeProject(a.reference);
  await host.assembly.stopPlugin(todoManifest.plugin_uuid);
  assert.deepEqual(host.assembly.instances(), [], "no plugin instance running before sync arrival");
  const todoInstall = installIdentity(todoManifest);
  // A future reminder: B2R-03 below re-enables Todo and expects the same reminder to still be due, so it must not be a fixed calendar date that runs out.
  const remindAt = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 7 * 86_400_000).toISOString();
  const todoLib = openScopedLibrary(partitionPluginScope(f.home, a.project_id, todoManifest.plugin_uuid, todoInstall), f.home, todoManifest.databases!.partition!);
  try {
    const db = todoLib.writer;
    const tx = { get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])), savepoint: () => { throw new Error("unused"); } };
    db.exec("BEGIN");
    overviewRows(tx as never).upsert("task", { row_id: "synced-dormant-1", title: "休眠同步提醒", status: "open", remind_at: remindAt, updated_at: "2026-11-26T10:00:00.000Z" });
    db.exec("COMMIT");
  } finally { todoLib.close(); }
  partitionChanged(f.home, a.project_id);
  assert.deepEqual(host.assembly.instances(), [], "partitionChanged wakes zero plugins");
  assert.deepEqual(services.due.entries({ partition_id: a.project_id }).items.map(entry => [entry.entry_key, entry.due_at]), [["task:synced-dormant-1", remindAt]],
    "V11: synced reminder in dormant partition immediately populates due-registry without opening Overview");

  // B2R-03: disabling clears the timer. A later explicit enable restores the same future reminder before any overview read.
  const { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } = await import("@molis-ai/molis-work-test-kit/local-host-http");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const method of ["DELETE", "POST"]) {
    const expected_revision = await projectPluginRevision(web, a.project_id);
    const result = await f.request(`/api/settings/projects/${encodeURIComponent(a.project_id)}/plugins`, {
      method, body: { plugin_id: builtinPluginUuid("todo"), expected_revision },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(services.due.entries({ partition_id: a.project_id }).items.map(entry => [entry.entry_key, entry.due_at]),
      method === "POST" ? [["task:synced-dormant-1", remindAt]] : []);
  }
  assert.deepEqual(host.assembly.instances(), [], "reading the retained projection never starts a plugin");

  // AP-17: dormant third-party partition plugin installed in Home plugin-runtime.db is discovered read-only by overviewRowsFor.
  const thirdPartyId = "880875cc-aa8b-435e-88ad-7c32e88fd81d";
  const thirdPartyDecl: PartitionPluginDatabaseDeclaration = { version: 1, schema: `CREATE TABLE items (id TEXT PRIMARY KEY);\n${OVERVIEW_TABLE_SQL}`,
    read_permission: "dormant:read", write_permission: "dormant:write" };
  const thirdPartyManifest: PluginManifest = {
    plugin_uuid: thirdPartyId, name: "Dormant Tasks",
    publisher: { publisher_id: "third" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "storage:private", reason: "db" }, { permission: "dormant:read", reason: "r" }, { permission: "dormant:write", reason: "w" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: thirdPartyDecl }, overview_projection: { kinds: ["task"] },
  };
  const thirdInstallId = installIdentity(thirdPartyManifest);
  const homeStore = openHomePluginStore(f.home);
  try {
    const installsRepo = new SqlitePluginRuntimeRepository(homeStore.db);
    installsRepo.save({
      install_id: thirdInstallId, plugin_id: thirdPartyId, deployment: "local", selected_entrypoint: "./index.js",
      execution: "sandbox", state: "installed", publisher_id: "third", manifest_digest: pluginManifestDigest(thirdPartyManifest), grants: ["storage:private", "dormant:read", "dormant:write"], installed_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z",
      uninstalled_at: null, retain_private_data: false, installation_generation: "gen-1", recovery_count: 0, last_error_code: null,
    }, thirdPartyManifest);
  } finally { homeStore.db.close(); }
  const thirdLib = openScopedLibrary(partitionPluginScope(f.home, a.project_id, thirdPartyId, thirdInstallId), f.home, thirdPartyDecl);
  try {
    const db = thirdLib.writer;
    const tx = { get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])), savepoint: () => { throw new Error("unused"); } };
    db.exec("BEGIN");
    overviewRows(tx as never).upsert("task", { row_id: "ext-1", title: "第三方休眠待办", status: "open", updated_at: "2026-11-26T10:00:00.000Z" });
    db.exec("COMMIT");
  } finally { thirdLib.close(); }
  partitionChanged(f.home, a.project_id, thirdInstallId);

  const overviewSource = { home: f.home, reach: (partitionId: string) => f.host.projectPluginReach(partitionId) };
  const localPerson = runtimePerson([], null);
  const beforeEnable = await overviewRowsFor(overviewSource, localPerson, [{ project_id: a.project_id, display_name: "A" }], () => [], { kinds: ["task"], page_size: 50 });
  assert.ok(beforeEnable);
  assert.ok(!beforeEnable.items.some(row => row.plugin_id === thirdPartyId), "installation alone does not expose a dormant plugin's rows");
  await addProjectPlugin(web, a.project_id, thirdPartyId);
  const thirdRead = await overviewRowsFor(overviewSource, localPerson, [{ project_id: a.project_id, display_name: "A" }], () => [], { kinds: ["task"], page_size: 50 });
  assert.ok(thirdRead?.items.some(row => row.plugin_id === thirdPartyId && row.row_id === "ext-1"), "dormant third-party plugin row appears in overview without waking plugin");
  assert.deepEqual(host.assembly.instances(), [], "still zero wakes");

  // A corrupt third-party manifest cannot suppress a healthy installation in the same partition.
  const damaged = openHomePluginStore(f.home);
  try { damaged.db.prepare("UPDATE plugin_runtime_installs SET manifest_json = ? WHERE install_id = ?").run("{}", thirdInstallId); }
  finally { damaged.db.close(); }
  partitionChanged(f.home, a.project_id, todoInstall);
  const remaining = await overviewRowsFor(overviewSource, localPerson, [{ project_id: a.project_id, display_name: "A" }], () => [], { kinds: ["task"], page_size: 50 });
  assert.ok(remaining);
  assert.ok(remaining.items.some(row => row.install_id === todoInstall));
  assert.ok(!remaining.items.some(row => row.install_id === thirdInstallId));

  // AP-10: recheckPartitions / live readable drops rows from a partition removed mid-read.
  const liveRecheck = await overviewRowsFor(overviewSource, localPerson, [{ project_id: a.project_id, display_name: "A" }], () => [], { kinds: ["task"], page_size: 50 }, {
    recheckPartitions: async () => [],
  });
  assert.deepEqual(liveRecheck?.items, [], "partition removed before recheck delivers zero rows");

  // AP-06: disabling a partition-DB plugin (Images) clears its overview_rows in search.db.
  const { imagesManifest } = await import("@molis-ai/molis-work-plugin-images");
  const imagesInstallId = installIdentity(imagesManifest);
  const imagesLib = openScopedLibrary(partitionPluginScope(f.home, a.project_id, imagesManifest.plugin_uuid, imagesInstallId), f.home, imagesManifest.databases!.partition!);
  try {
    const db = imagesLib.writer;
    const tx = { get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])), savepoint: () => { throw new Error("unused"); } };
    db.exec("BEGIN");
    overviewRows(tx as never).upsert("background_task", { row_id: "stale-image-1", title: "旧图片任务", state: "running", waiting: false, updated_at: "2026-11-26T10:00:00.000Z" });
    db.exec("COMMIT");
  } finally { imagesLib.close(); }
  partitionChanged(f.home, a.project_id, imagesInstallId);
  const beforeDisable = await overviewRowsFor(overviewSource, localPerson, [{ project_id: a.project_id, display_name: "A" }], () => [], { kinds: ["background_task"], page_size: 50 });
  assert.ok(beforeDisable?.items.some(row => row.install_id === imagesInstallId && row.row_id === "stale-image-1"));
  const revision = await projectPluginRevision(web, a.project_id);
  const activeProjects = [{ project_id: a.project_id, display_name: "A" }];
  const afterDisable = await overviewRowsFor(overviewSource, localPerson, activeProjects, () => [], { kinds: ["background_task"], page_size: 50 }, {
    recheckPartitions: async () => {
      const result = await f.request(`/api/settings/projects/${encodeURIComponent(a.project_id)}/plugins`, { method: "DELETE", body: { plugin_id: builtinPluginUuid("images"), expected_revision: revision } });
      assert.equal(result.status, 200);
      return activeProjects;
    },
  });
  assert.ok(afterDisable && !afterDisable.items.some(row => row.install_id === imagesInstallId), "removing just the installation during the read drops its rows");
  const verifySearch = openOverviewIndex({ homeDirectory: f.home, partitionRoot });
  try {
    assert.deepEqual(verifySearch.rows({ partitions: [a.project_id], kinds: ["background_task"], page_size: 50 }).items.filter(row => row.install_id === imagesInstallId), [],
      "and clears overview_rows in search.db");
  } finally { verifySearch.close(); }

  // AP-11: PartitionPluginAssembly.hasActiveOrStarting reports true during an in-flight start while started() is still undefined.
  let finishStart!: () => void;
  const startingAssembly = new PartitionPluginAssembly({
    home: f.home, partitioned: () => true, members: () => [PLUGIN], installation: () => record,
    start: () => new Promise<{ stop(): Promise<void> }>(resolve => { finishStart = () => resolve({ async stop() {} }); }),
  });
  const pendingAcquire = startingAssembly.acquire(PLUGIN, a.project_id, "due");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(startingAssembly.started(PLUGIN, a.project_id), undefined);
  assert.equal(startingAssembly.hasActiveOrStarting(PLUGIN, a.project_id), true, "mid-startup plugin is detected as active-or-starting");
  const stoppingMidStart = startingAssembly.stopPlugin(PLUGIN, a.project_id);
  finishStart();
  await stoppingMidStart;
  await assert.rejects(pendingAcquire, unavailable);
  assert.equal(startingAssembly.hasActiveOrStarting(PLUGIN, a.project_id), false);
});

test("PR-09 / P0-17: query-only or aborted plugin calls cannot mutate due entries or person settings", async () => withPartitions(async (home, a) => {
  const { pluginDueFor, pluginPersonSettingsFor } = await import("../apps/local-host/dist/partition-platform-services.js");
  const { runInPluginAction } = await import("@molis-ai/molis-work-plugin-runtime");
  const { createActionDefinition } = await import("@molis-ai/molis-work-plugin-sdk");
  const installId = "pr09-install";
  const instance = { install_id: installId, installation_generation: "1" };
  const scope = partitionPluginScope(home, a, PLUGIN, installId);
  const manifest: PluginManifest = {
    plugin_uuid: PLUGIN, name: "pr09-probe", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    person_settings: { keys: [{ key: "mode", kind: "preference", portable: true }] },
  };
  const lifetime = new AbortController();
  const due = pluginDueFor(home, scope, manifest, { ...instance, requireGrant: () => {} }, () => {})!;
  const settings = pluginPersonSettingsFor(home, manifest, instance, () => {}, lifetime.signal)!;
  const queryDef = createActionDefinition("pr09.read", "query", {
    title: "read", description: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" },
  });
  const cmdDef = createActionDefinition("pr09.write", "local_write", {
    title: "write", description: "write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" },
  });
  const baseCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: a, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [],
    beforeEffect: async () => {},
  };
  const aborted = new AbortController();
  aborted.abort();

  for (const [label, def, signal] of [
    ["query", queryDef, new AbortController().signal],
    ["aborted command", cmdDef, aborted.signal],
  ] as const) {
    const callScope = { ...instance, definition: def, caller: { ...baseCaller, signal } as never };
    const isRefused = (error: unknown) => {
      const code = (error as { code?: string }).code;
      return (error instanceof Error && error.name === "AbortError") || code === "actions.forbidden" || code === "actions.cancelled";
    };
    assert.throws(() => runInPluginAction(callScope, () => due.register({ entry_key: "k1", due_at: "2026-12-31T00:00:00.000Z" })), isRefused, `due.register ${label}`);
    assert.throws(() => runInPluginAction(callScope, () => due.cancel("k1")), isRefused, `due.cancel ${label}`);
    assert.throws(() => runInPluginAction(callScope, () => settings.set("mode", "dark")), isRefused, `settings.set ${label}`);
    assert.throws(() => runInPluginAction(callScope, () => settings.setMany([{ key: "mode", value: "dark" }])), isRefused, `settings.setMany ${label}`);
    assert.throws(() => runInPluginAction(callScope, () => settings.remove("mode")), isRefused, `settings.remove ${label}`);
  }
  const registry = openDueRegistry(home);
  try {
    assert.equal(registry.entries({ partition_id: a, install_id: installId, source: "plugin" }, installId).items.length, 0);
  } finally {
    registry.close();
  }
  lifetime.abort();
}));

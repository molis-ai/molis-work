import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, homelessInstallDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryPluginRuntimeRepository, lifecycleGuarded, PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { listedPackage, ownersOf } from "./fixtures/isolated-host.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";

// Install means grant (user decision 2026-11-28, docs/releases/POLICY.md section 7.8): a plugin holds every permission its Manifest
// declares. A preinstalled plugin's install, and each release's package of it, holds what that package declares (129-6 ②); a fresh install
// of any other plugin holds them too. Nothing changes a record's grants at a start: the person's switch is kept in the permission service
// (perm-11b), so a narrower record below is one written straight into the install table, and it stays as written.

const PLUGIN_ID = "12e73bbe-3d48-453a-a618-0f63331bafd7";
const CORE = { permission: "grants:core", reason: "插件没有它就不能运行" } as const;
const EXTRA = { permission: "grants:extra", reason: "插件的一部分功能要用它" } as const;
const NEWER = { permission: "grants:newer", reason: "只有新构建声明的能力" } as const;
const CALLER_PERMISSIONS = [CORE.permission, EXTRA.permission, NEWER.permission];

const USE_EXTRA: ActionDefinition<Record<string, never>, string> = {
  capability_id: "grants.use-extra", operation: "query",
  action: { title: "用那项权限", description: "安装持有那项权限才可用", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [EXTRA.permission],
    subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "string" } },
};

function build(version: string, permissions: PluginManifest["permissions"]): PluginDefinition {
  const manifest: PluginManifest = {
    plugin_uuid: PLUGIN_ID, name: `Bundled grants fixture ${version}`,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [USE_EXTRA],
  };
  return { manifest, async start() { return { views: [], actions: [{ ...USE_EXTRA, handle: () => "used" }] }; }, async stop() {} };
}

/** One Host process over the project database in `directory`: the platform the way a start builds it. */
function hostProcess(directory: string, sharedInstalls = false) {
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const platform = createPluginPlatform({
    actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    ...(sharedInstalls ? { installDatabase: homelessInstallDatabase(store.db) } : {}),
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), home: null, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
  });
  const grants = () => platform.runtime.list().find(record => record.plugin_id === PLUGIN_ID)!.grants;
  const installId = () => platform.runtime.list().find(record => record.plugin_id === PLUGIN_ID)!.install_id;
  /** Whether the action that needs EXTRA can be called, as the person's page would see it. */
  const availability = async () => (await actions.client.discover({ actor_id: "tester", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: CALLER_PERMISSIONS }))
    .find(row => row.capability_id === USE_EXTRA.capability_id)?.availability;
  return { store, platform, grants, installId, availability };
}

function withDirectory(run: (directory: string) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "bundled-grants-"));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

for (const layer of ["memory", "guarded", "partition"] as const) {
  test("the installation list filters by plugin in the " + layer + " repository", withDirectory(async directory => {
    const host = hostProcess(directory, true);
    try {
      const sqlite = new SqlitePluginRuntimeRepository(homelessInstallDatabase(host.store.db));
      const repository: PluginRuntimeRepository = layer === "partition" ? host.platform.installRecords
        : layer === "guarded" ? lifecycleGuarded(sqlite) : new MemoryPluginRuntimeRepository();
      const record = host.platform.runtime.install({ definition: build("1.0.0", [CORE, EXTRA]), deployment: "local" }).install;
      const other = "dd3f340a-da5d-464a-9163-26fe0915d98e";
      repository.save(record);
      repository.save({ ...record, plugin_id: other, install_id: other });
      assert.equal(repository.list().length, 2);
      assert.deepEqual(repository.list(PLUGIN_ID).map(row => row.plugin_id), [PLUGIN_ID]);
      assert.deepEqual(repository.list(other).map(row => row.plugin_id), [other]);
      assert.deepEqual(repository.list("unknown"), []);
    } finally { await host.platform.closeCoordination(); host.store.close(); }
  }));
}

test("a plugin is installed with every permission its Manifest declares, so an action that needs any of them works",
  withDirectory(async directory => {
    const other = hostProcess(directory);
    try {
      const report = await other.platform.start([{ definition: build("1.0.0", [CORE, EXTRA]) }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(other.grants(), [CORE.permission, EXTRA.permission], "the consent at install allows every declared permission");
      assert.deepEqual(await other.availability(), { available: true });
    } finally { other.store.close(); }
  }));

/**
 * An installation record stored with fewer grants than its Manifest declares, which no Host path writes (install means grant): written
 * straight into the install table while the plugin is stopped, then started again.
 */
async function narrowTo(host: ReturnType<typeof hostProcess>, grants: string[]) {
  const installId = host.installId();
  await host.platform.runtime.stop(installId);
  // A platform without a Home keeps its install table beside its library (`homelessInstallDatabase`).
  const table = new SqlitePluginRuntimeRepository(homelessInstallDatabase(host.store.db));
  table.save({ ...table.get(installId)!, grants });
  await host.platform.runtime.start(installId);
}

test("129-6 a record that lost a declared permission is not topped up at the next start: what it holds changes only with a release's package or the person",
  withDirectory(async directory => {
    const first = hostProcess(directory);
    try {
      await first.platform.start([{ definition: build("1.0.0", [CORE, EXTRA]) }]);
      await narrowTo(first, [CORE.permission]);
      assert.deepEqual(first.grants(), [CORE.permission]);
      assert.equal((await first.availability())?.available, false, "while the installation does not hold it the action that needs it is unavailable");
    } finally { first.store.close(); }
    const next = hostProcess(directory);
    try {
      const report = await next.platform.start([{ definition: build("1.0.0", [CORE, EXTRA]), grants: [CORE.permission] }]);
      assert.deepEqual(report.running, [PLUGIN_ID], "the entry names the row's grants, so the start replays it");
      assert.deepEqual(next.grants(), [CORE.permission]);
      assert.equal((await next.availability())?.available, false);
    } finally { next.store.close(); }
  }));

const listedBuild = (permissions: PluginManifest["permissions"], digest: string) => listedPackage(build(digest, permissions), digest.repeat(64));

test("concurrent in-memory libraries do not share installations or create a file beside the test", t => {
  const open = () => {
    const db = openTestSqlite(":memory:");
    t.after(() => db.close());
    const installs = homelessInstallDatabase(db) as SqliteDatabase;
    t.after(() => installs.close());
    return { db, installs };
  };
  const left = open(), right = open();
  const pkg = listedBuild([CORE, EXTRA], "a");
  const first = new PluginRuntime(new SqlitePluginRuntimeRepository(left.installs), undefined, { owners: ownersOf([pkg]) });
  const { install } = first.installPreinstalled(pkg);
  assert.equal(new SqlitePluginRuntimeRepository(homelessInstallDatabase(left.db)).get(install.install_id)?.plugin_id, PLUGIN_ID);
  assert.deepEqual(new SqlitePluginRuntimeRepository(right.installs).list(), []);
  for (const { installs } of [left, right]) {
    assert.equal(installs.prepare<[], { file: string }>("PRAGMA database_list").get()?.file, "");
  }
});

test("129-6 a newer release's package holds every permission it declares, new ones in, dropped ones out, and the install stays the same one", () => {
  const repository = new MemoryPluginRuntimeRepository();
  const first = listedBuild([CORE, EXTRA], "a"), installed = new PluginRuntime(repository, undefined, { owners: ownersOf([first]) }).installPreinstalled(first).install;
  repository.save({ ...installed, grants: [CORE.permission] });
  const newer = listedBuild([CORE, EXTRA, NEWER], "b");
  const followed = new PluginRuntime(repository, undefined, { owners: ownersOf([newer]) }).installPreinstalled(newer).install;
  assert.deepEqual([followed.install_id, followed.installation_generation], [installed.install_id, installed.installation_generation], "the same installation, so its private data stays attached");
  assert.deepEqual(followed.grants, [CORE.permission, EXTRA.permission, NEWER.permission]);
  const narrower = listedBuild([CORE, EXTRA], "c");
  assert.deepEqual(new PluginRuntime(repository, undefined, { owners: ownersOf([narrower]) }).installPreinstalled(narrower).install.grants, [CORE.permission, EXTRA.permission],
    "a permission the newer package no longer declares is dropped");
});

test("129-6 a person's install of a listed package holds what the person gave; the release's install holds every declared permission; installing again replays",
  () => {
    const declared = [CORE.permission, EXTRA.permission];
    for (const given of [undefined, [], [CORE.permission], declared]) {
      const listed = listedBuild([CORE, EXTRA], "a"), runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf([listed]) });
      const label = JSON.stringify(given);
      const installed = runtime.install({ definition: listed, deployment: "local", ...(given ? { grants: given } : {}) });
      assert.deepEqual(installed.install.grants, given ?? declared, `grants ${label}: the person's install holds what it was given, or every declared permission`);
      const repeated = runtime.install({ definition: listed, deployment: "local", ...(given ? { grants: given } : {}) });
      assert.equal(repeated.replayed, true, `grants ${label}: the same package again changes nothing`);
      assert.throws(() => runtime.install({ definition: listed, deployment: "local", grants: given?.length === 0 ? declared : [] }),
        (error: unknown) => (error as { code?: string }).code === "plugin.state_invalid", `grants ${label}: a repeated install naming other grants is a silent grant change`);
    }
    const listed = listedBuild([CORE, EXTRA], "a");
    assert.deepEqual(new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf([listed]) }).installPreinstalled(listed).install.grants, declared);
  });

// Every permission without asking is for the package the release lists for its UUID. Another package of that UUID is not the release's,
// whoever made its definition (S-34, S-75): it is refused, with grants or without, and the Runtime keeps no record of it.
test("129-6 another package of a preinstalled UUID is never installed, by the release or the person, and the Runtime keeps no record of it",
  () => {
    const listed = listedBuild([CORE, EXTRA], "a"), other = { ...listed, package_digest: "f".repeat(64) };
    const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf([listed]) });
    for (const grants of [undefined, [], [CORE.permission], [CORE.permission, EXTRA.permission]]) {
      assert.throws(() => runtime.install({ definition: other, deployment: "local", ...(grants ? { grants } : {}) }),
        (error: unknown) => (error as { code?: string }).code === "plugin.id_namespace_conflict", `grants ${JSON.stringify(grants)}`);
    }
    assert.throws(() => runtime.installPreinstalled(other), (error: unknown) => (error as { code?: string }).code === "plugin.id_namespace_conflict");
    assert.deepEqual(runtime.list(), []);
    // A package of a UUID the release does not preinstall holds exactly what the person confirmed.
    const unlisted = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf() });
    assert.deepEqual(unlisted.install({ definition: other, deployment: "local", grants: [CORE.permission] }).install.grants, [CORE.permission]);
  });

test("SLIM-03 defaultGrants preserves held grants across uninstall and reinstall of the same UUID instead of resetting them",
  withDirectory(async directory => {
    const first = hostProcess(directory);
    const definition = build("1.0.0", [CORE, EXTRA]);
    try {
      const report = await first.platform.start([{ definition, grants: [CORE.permission] }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(first.grants(), [CORE.permission]);
      await first.platform.runtime.uninstall(first.installId(), { retain_private_data: true });
      assert.equal(first.platform.runtime.get(first.installId()).state, "uninstalled");
    } finally { first.store.close(); }

    const second = hostProcess(directory);
    try {
      const report = await second.platform.start([{ definition }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(second.grants(), [CORE.permission], "reinstalling via supervisor without explicit grants preserves the uninstalled UUID's held grants");
    } finally { second.store.close(); }
  }));

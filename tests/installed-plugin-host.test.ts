import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageText } from "./fixtures/page-text.js";
import { startService } from './fixtures/integration-plugins.js';
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import { homeSqlitePath, openAssetBlobStore, openHomeBlockDatabase } from '@molis-ai/molis-work-storage';
import { SYNC_HOME_TABLES } from '@molis-ai/molis-work-module-sync-replication';
import { openOverviewIndex } from '@molis-ai/molis-work-service-search';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from '@molis-ai/molis-work-contracts/platform/actions';
import { PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL, pluginManifestDigest, pluginPackageDigest, PluginRuntime, PluginSupervisor, readInstalledManifest, SqlitePluginRuntimeRepository, type PluginOwners } from '@molis-ai/molis-work-plugin-runtime';
import { OVERVIEW_PROVIDER_ID, OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, PLUGIN_PACKAGE_FILES, overviewReadAction, type OverviewReadResult, type PluginDefinition, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { t as uiText } from '@molis-ai/molis-work-plugin-sdk/ui';
import { LocalProjectDatabase, openProjectVersionStores, PREINSTALLED_PACKAGES, type PluginPlatform } from '@molis-ai/molis-work-app-local-host';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
import { seedDemoBoard, DEMO_PROJECT_ID, runningPluginDirectory } from '@molis-ai/molis-work-app-local-host';
import { closeHomeExtensionHost, HomeConsentLedger, MolisWorkLocalHost, openHomePluginStore, PLUGIN_INSTALL_PERMISSIONS, PluginPackageStore, molisWorkHostProjectReference, pluginControlActions, pluginInstallActions, readKeptPackage, readPartitionPrivateValues, releaseProjectPlugins } from '@molis-ai/molis-work-app-local-host';
import type { InstalledRelease } from '../apps/local-host/dist/installed-release.js';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import type { ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { projectInstallation } from './fixtures/installed-package-host.js';
import { ensureInstalledPlugins, releaseInstalledPlugins } from '../apps/local-host/dist/installed-plugin-host.js';
import { installedPluginManifest } from '../apps/local-host/dist/installed-stage-identity.js';
import {
  existingPartitionPluginHost, PARTITION_PLUGIN_IDLE_MS, partitionPluginScope, projectActionAvailability, runningPartitionPlatformServices,
} from '@molis-ai/molis-work-app-local-host';
import { withConnectorConnections } from '@molis-ai/molis-work-service-connectors';
import { pluginBindingScope } from '@molis-ai/molis-work-service-connectors/testing';
import { createPackageProject, openTestHome } from './fixtures/test-home.js';
import { ref as actionRef } from './fixtures/home-sandbox.js';
import { FEED_PLUGIN_ID } from '@molis-ai/molis-work-plugin-feed';
import { fireScheduleDue, openScheduleDatabase } from './fixtures/schedule-runtime.js';
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from './fixtures/plugin-callers.js';
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, packageAuthor, codeBundle, withStage } from './fixtures/code-package.js';
import { CONTENT_PLUGIN_ID, contentBundle } from './fixtures/content-package.js';
import { servicesCode } from './fixtures/code-package-services.js';
import { refreshedOverview } from './fixtures/overview-read.js';
import { DatabaseSync } from 'node:sqlite';

const sandboxTimeout = { timeout: 30_000 };
/** The Home's one install table (batch 109-3: a project library keeps none), over a connection of the test's own, closed once `use` returns. */
const withInstalls = <T>(home: string, use: (rows: SqlitePluginRuntimeRepository, db: ReturnType<typeof openHomePluginStore>['db']) => T): T => {
  const { db } = openHomePluginStore(home);
  try { return use(new SqlitePluginRuntimeRepository(db), db); } finally { db.close(); }
};
const caller = { actor_id: 'owner', audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [], project_id: DEMO_PROJECT_ID };
// 47-1 B: the Host opens a project's installed plugins itself, on the project's one platform (`installedPluginsOf`, reached from the prepared
// action entry); a prepared read alone opens nothing. A test asks the Host to open them first, so the owner it then holds is the Host's own,
// never one opened beside it with the test's wiring (whose catalog reads would wait on that same opening).
const openedByHost = async (host: MolisWorkLocalHost, ref: NonNullable<Parameters<MolisWorkLocalHost['inspectActions']>[1]>) => {
  await host.inspectActions({ ...caller, project_id: ref.project_id }, ref);
  return host;
};

/** `neverInstalled`: the Runtime has no row for the plugin yet, as for a plugin that is published but has never been installed.
 * `fixedPluginId`: the generated plugin id to use instead of a random one, so a test can control where it sorts. */
/**
 * 129-6 ⑤a: the installed-package host owns every installation that runs a package, the release's preinstalled ones too (their Home-scope
 * service plugins are members of every partition). These cases are about the packages they install: their rows, without the release's.
 */
const ours = <Row extends { readonly pluginId?: string; readonly plugin_id?: string }>(rows: readonly Row[]): Row[] =>
  rows.filter(row => !PREINSTALLED_PACKAGES.has(row.pluginId ?? row.plugin_id ?? ''));

/**
 * A board opened without a Host: its installed plugins and the project's own platform they run on (opened with them, 47-1 B) are both
 * released, or the project's built-in plugins (Schedule's reconcile job) keep the test process alive. With no Host to end it, the test also
 * ends the Home's ExtensionHost (`closeHomeExtensionHost`), as the Host does when it closes.
 */
async function releaseBoard(store: LocalProjectDatabase, projectId: string) {
  try { await releaseInstalledPlugins(store, projectId); } finally { await releaseProjectPlugins(store, projectId); }
}

/**
 * The fixture's actions: capability id → handler body (see `servicesCode`), its operation and input. A project's registry keys an action by
 * its id and version, so a second plugin installed beside the fixture in the same project names its actions under another `prefix`.
 */
const fixtureActions = (lookup: boolean, prefix = 'installedfixture'): Record<string, { body: string; operation: 'query' | 'command'; input: Record<string, unknown> }> => ({
  [prefix + '.save']: { operation: 'command', input: { type: 'object', required: ['value'], properties: { value: { type: 'string' } } },
    body: "services.storage.set('value', input.value); return input.value;" },
  [prefix + '.read']: { operation: 'query', input: { type: 'null' }, body: "return services.storage.get('value') ?? 'empty';" },
  [prefix + '.schedule']: { operation: 'command', input: { type: 'string' },
    body: "return (await services.actions.invoke({ capability_id: 'schedules.add', version: 1 }, { operation: '" + prefix + ".save', at: input, input: { value: 'scheduled' }, notify_done: false })).scheduleId;" },
  ...(lookup ? { [prefix + '.lookup']: { operation: 'command' as const, input: { type: 'null' },
    body: "const value = await services.actions.invoke({ capability_id: 'fixture.lookup', version: 1 }, null); services.storage.set('value', value); return value;" } } : {}),
});

/** The fixture's action `operation` (`save`, `read`, `schedule`, `lookup`) as the Host offers it under the installation's provider. */
const fixtureAction = (release: { pluginId: string }, operation: string) => ({ capability_id: 'installedfixture.' + operation, provider_id: release.pluginId });

/** A partition library with the overview table, and the action that adds a task row to it through the plugin's own database service. */
const OVERVIEW_PERMISSIONS = ['installedfixture:overview-read', 'installedfixture:overview-write'];
const overviewFixture = (prefix = 'installedfixture') => ({
  databases: { partition: { version: 1, read_permission: OVERVIEW_PERMISSIONS[0]!, write_permission: OVERVIEW_PERMISSIONS[1]!, schema: OVERVIEW_TABLE_SQL } },
  overview_projection: { kinds: ['task'] },
  action: { [prefix + '.task']: { operation: 'command' as const, input: { type: 'object', required: ['value'], properties: { value: { type: 'string' } } },
    body: `await services.database.transaction(tx => tx.run("INSERT INTO ${OVERVIEW_TABLE} (kind, row_id, title, status, updated_at) VALUES ('task', ?, ?, 'open', '2026-12-05T09:00:00.000Z')", [input.value, input.value])); return input.value;` } },
});

const OWNER_FILES = ['owner-files:read', 'owner-files:write'] as const;

function keptFixture(home: string, publisher: ReturnType<typeof packageAuthor>, pluginId: string, version: number,
  options: { lookup?: boolean; code?: string; prefix?: string; overview?: boolean; ownerFiles?: boolean } = {}): InstalledRelease {
  const overview = options.overview ? overviewFixture(options.prefix) : undefined;
  const actions = { ...fixtureActions(options.lookup === true, options.prefix), ...overview?.action };
  const bundle = codeBundle(publisher, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = options.code ?? servicesCode(Object.fromEntries(Object.entries(actions).map(([id, action]) => [id, action.body])));
    // These startup failure probes need a page so the entrypoint runs when the project opens.
    if (options.code !== undefined) withStage(files, manifest);
    // A plugin is its UUID and its content: revision N is the same plugin with other content.
    return { ...manifest, summary: 'Revision ' + version,
      permissions: [{ permission: 'storage:private', reason: 'Keep the value' }, { permission: 'capabilities:call', reason: 'Schedule its own save' },
        ...(overview ? OVERVIEW_PERMISSIONS.map(permission => ({ permission, reason: 'Its overview rows' })) : []),
        ...(options.ownerFiles ? OWNER_FILES.map(permission => ({ permission, reason: 'Its own files' })) : [])],
      ...(overview ? { databases: overview.databases, overview_projection: overview.overview_projection } : {}),
      ...(options.ownerFiles ? { owner_files: { entries: [{ name: 'notes', kind: 'directory' }], read_permission: OWNER_FILES[0], write_permission: OWNER_FILES[1] } } : {}),
      capabilities: { provides: [] },
      actions: Object.entries(actions).map(([capability_id, action]) => ({ capability_id, operation: action.operation, action: {
        title: capability_id, description: 'Fixture', scope: 'project', audiences: ['user', 'agent', 'workflow', 'mcp', 'plugin'], permissions: [], subject_kinds: [],
        kind: action.operation === 'query' ? 'query' : 'operation', effect: action.operation === 'query' ? 'read' : 'local_write',
        input_schema: action.input, output_schema: { type: 'string' } } })) } as PluginManifest;
  }, { pluginId, name: 'Installed fixture' });
  const store = new PluginPackageStore(home);
  return store.save(bundle, readKeptPackage(bundle.payload));
}

// UUID-11. Seed the Home row with the same package identity as a real install. The Host reopens the saved entrypoint on restore.
const seedPackageInstall = (runtime: PluginRuntime, release: InstalledRelease, grants: string[]) =>
  runtime.install({ definition: { execution: 'sandbox', manifest: release.packaged.manifest, package_digest: release.digest,
    async start() { return {}; } }, deployment: 'local', grants }).install;

async function publishedFixture(home: string, name: string, lookup = false, neverInstalled = false, fixedPluginId?: string,
  at?: { databasePath: string; projectId: string }, prefix?: string, overview = false, ownerFiles = false) {
  const databasePath = at?.databasePath ?? join(home, name + '.sqlite'), projectId = at?.projectId ?? DEMO_PROJECT_ID;
  if (!at) seedDemoBoard(databasePath);
  const pluginId = fixedPluginId ?? randomUUID();
  const publisher = packageAuthor(), release = keptFixture(home, publisher, pluginId, 1, { lookup, prefix, overview, ownerFiles });
  // Each candidate is a separate package under this UUID. Its code and data compatibility are part of the saved bytes.
  const next = (version: number, options: { code?: string } = {}) => keptFixture(home, publisher, pluginId, version, { lookup, prefix, overview, ...options });
  // The installation is kept in the Home's one install table; with no catalog for this project, every row there is installed here.
  const install = withInstalls(home, (rows, db) => {
    const runtime = new PluginRuntime(rows, undefined, { owners: ISOLATED_OWNERS });
    const installed = seedPackageInstall(runtime, release, ['storage:private', 'capabilities:call', ...(overview ? OVERVIEW_PERMISSIONS : [])]);
    if (neverInstalled) db.prepare('DELETE FROM plugin_runtime_installs WHERE install_id = ?').run(installed.install_id);
    return installed;
  });
  return { databasePath, projectId, catalogued: at !== undefined, release, publisher, next, install, ref: molisWorkHostProjectReference({ databasePath, projectId }) };
}

/**
 * The same published package in a project the Home's catalog holds, as one of its members. Batch 109-3 (user decision 2026-11-28): the Home's
 * install row keeps only installs, upgrades and uninstalls; a person's 「停用」 in a project is kept in that partition's `partition_plugins`
 * row, so a case about it holding after a Host restart needs a catalogued project and the person's own door.
 */
async function cataloguedFixture(home: string, name: string, overview = false) {
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: name, actor_id: 'test-user' }));
  const fixture = await publishedFixture(home, name, false, false, undefined, { databasePath: project.database_path, projectId: project.project_id }, undefined, overview);
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.setPartitionPlugins(project.project_id, 'test-user', { changes: [{ plugin_id: fixture.release.pluginId, enabled: true }], expected_revision: catalog.projectPluginMembershipWithRevision(project.project_id).revision });
  });
  return fixture;
}

// A code package declares its own actions, `execution.cost` included: the Host offers them as declared and never derives them from what they call
// (the studio's generated packages, whose cost the Host refreshed from their steps, are gone with the sandbox format, batch 113 X-2a).
test('Host discovery and invocation keep the installed identity across an upgrade and never run what the actions call', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-public-policy-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', true);
  const reader = callerPlugin('costreader');
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", pluginFixtures: { project: [reader.definition] } }), client = host.actionClient(fixture.ref);
  let dispose = () => {}, calls = 0;
  const register = () => {
    dispose();
    const definition: ActionDefinition = { capability_id: 'fixture.lookup', operation: 'query', action: { title: 'Lookup', description: 'Fixture', kind: 'query', effect: "read", scope: 'project',
      audiences: ['plugin'], permissions: [], subject_kinds: [], input_schema: { type: 'null' }, output_schema: { type: 'string' } } };
    dispose = host.actionRegistry(fixture.ref).registerProvider({ provider: { provider_id: 'fixture', title: 'Fixture', kind: 'system', project_id: DEMO_PROJECT_ID }, definitions: [definition],
      handlers: [{ ...definition, handle: () => { calls++; return 'looked up'; } }] });
  };
  const action = (operation: string) => fixtureAction(fixture.release, operation);
  try {
    register();
    // A plugin discovers as the caller the Host issued its session; the other audiences are the person's own call context.
    const probe = registerProbe(host.actionRegistry(fixture.ref), 'project');
    await startProjectPlugins(host, fixture.ref);
    const asPlugin = callAs(await issuedCaller(probe, reader, DEMO_PROJECT_ID), []);
    for (const audience of ['user', 'agent', 'mcp', 'workflow', 'plugin'] as const) {
      const views = await client.discover(audience === 'plugin' ? asPlugin : { ...caller, audience });
      assert.ok(views.some(view => view.capability_id === action('lookup').capability_id), audience + ' discovers the installed action');
    }
    assert.equal(calls, 0, 'discovery never calls the dependency');
    assert.equal(await client.invoke(caller, action('lookup'), null), 'looked up');
    assert.equal(await client.invoke(caller, action('read'), null), 'looked up');
    assert.equal(calls, 1);
    const installed = await (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: DEMO_PROJECT_ID, homeDirectory: home,
      actions: { registry: host.actionRegistry(fixture.ref), client: { ...client, ...host.syncActionClient(fixture.ref) }, project_id: DEMO_PROJECT_ID } }));
    assert.equal(ours(installed.records())[0]!.manifest_digest, fixture.install.manifest_digest);
    assert.equal(ours(installed.records())[0]!.install_id, fixture.install.install_id);
    const next = fixture.next(2);
    await installed.lifecycle('upgrade', next, { consent: true });
    // A newer package of the same plugin answers under the same action: the installation is the same one, its package the new one.
    assert.equal(await client.invoke(caller, action('lookup'), null), 'looked up');
    assert.equal(ours(installed.records())[0]!.install_id, fixture.install.install_id);
    assert.notEqual(ours(installed.records())[0]!.manifest_digest, fixture.install.manifest_digest);
    await installed.lifecycle('disable', next);
    assert.equal((await client.discover(caller)).some(view => view.capability_id.startsWith('installedfixture.')), false);
    await assert.rejects(client.invoke(caller, action('read'), null), { code: 'actions.plugin_disabled' });
    await installed.lifecycle('enable', next);
    dispose();
    await assert.rejects(client.invoke(caller, action('lookup'), null), { code: "actions.dependency_missing" });
    assert.equal(await client.invoke(caller, action('read'), null), 'looked up', 'missing dependency cannot change committed local data');
  } finally { dispose(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

for (const installation of ['retained', 'lifecycle'] as const) {
test(`QEA-81 SYS-15-S1 Host restores ${installation} installed actions and scheduled operations, retains data across restart and leaves authoring untouched`, sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-headless-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, installation === 'lifecycle'), { release, ref } = fixture;
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const action = (operation: string) => fixtureAction(release, operation);
  try {
    if (installation === 'lifecycle') {
      const installed = await (await openedByHost(host, ref)).withProject(ref, runtime => ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: DEMO_PROJECT_ID, homeDirectory: home,
        actions: { registry: host.actionRegistry(ref), client: { ...host.actionClient(ref), ...host.syncActionClient(ref) }, project_id: DEMO_PROJECT_ID } }));
      await installed.lifecycle('install', release, { consent: true });
      const record = ours(installed.records())[0]!;
      assert.deepEqual([record.execution, record.plugin_id, record.package_digest], ['sandbox', release.packaged.manifest.plugin_uuid, release.digest]);
      assert.ok(record.grants.includes('capabilities:call'), 'installing granted scheduling with the rest');
    }
    await host.inspectActions(caller, ref);
    const client = host.actionClient(ref), discovered = await client.discover(caller);
    assert.equal(discovered.filter(view => view.capability_id.startsWith('installedfixture.')).length, 3);
    const privateValues = () => host.withProject(ref, () => readPartitionPrivateValues(partitionRoot(home, ref.project_id), fixture.install.install_id, home));
    const beforeRead = await privateValues();
    assert.equal(await client.invoke(caller, action('read'), null), 'empty', 'null reaches the declared contract unchanged');
    assert.deepEqual(await privateValues(), beforeRead, 'SYS-15-S1 a sandbox query never persists an unchanged private snapshot');
    assert.equal(await client.invoke(caller, action('save'), { value: 'original data' }), 'original data');
    const at = Date.now() + 60_000;
    await client.invoke(caller, action('schedule'), new Date(at).toISOString());
    await host.close();
    assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.state), 'installed', 'normal Host close preserves enabled intent');
    host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
    await host.inspectActions(caller, ref);
    assert.equal(await host.actionClient(ref).invoke(caller, action('read'), null), 'original data');
    await host.withProject(ref, async () => {
      const scheduleStorage = openScheduleDatabase(home, DEMO_PROJECT_ID);
      try {
        const dueEntries = () => runningPartitionPlatformServices(home)!.due.entries({ partition_id: DEMO_PROJECT_ID }).items
          // Schedule's own look back, should this time pass with nobody there; it is gone once nothing is waited for.
          .filter(entry => entry.entry_key !== OVERVIEW_REFRESH_ENTRY_KEY);
        // Demo Feed sources are manual, so the one time waited for is this test's own (RAC-1170, RAC-1171): its operation's side effect
        // is the `read` answering 'scheduled' below, and nothing is waited for after it.
        assert.deepEqual(dueEntries().map(entry => [entry.plugin_id === FEED_PLUGIN_ID, entry.entry_key.replace(/:.*/u, ''), entry.due_at]), [[false, 'operation', new Date(at).toISOString()]]);
        assert.deepEqual(await fireScheduleDue(home, DEMO_PROJECT_ID, new Date(at + 1000)), { invoked: 1, failed: 0, skipped: 0 });
        assert.deepEqual([dueEntries(), scheduleStorage.db.prepare('SELECT state FROM schedule_runs').all().map(row => (row as { state: string }).state)], [[], ['succeeded']]);
        assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.manifest_digest), fixture.install.manifest_digest, 'no same-version manifest rewrite');
      } finally { scheduleStorage.close(); }
    });
    assert.equal(await host.actionClient(ref).invoke(caller, action('read'), null), 'scheduled');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
}

test('explicitly disabled installations stay disabled after Host restart and only an explicit enable restores discovery', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-disabled-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture), here = rig.caller;
  try {
    await rig.control();
    await rig.switchOff();
    assert.deepEqual(await rig.switchedOff(), [fixture.release.pluginId], "the person's 停用 is kept in the partition's member row");
    assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.state), 'installed', "the Home's install row is not touched");
    await rig.host.close(); rig.reopen();
    assert.equal((await rig.host.actionClient(fixture.ref).discover(here)).some(view => view.capability_id.startsWith('installedfixture.')), false);
    await assert.rejects(rig.host.actionClient(fixture.ref).invoke(here, fixtureAction(fixture.release, 'read'), null), { code: 'actions.plugin_disabled' });
    const restored = await rig.control(); assert.equal(ours(restored.installations())[0]?.state, 'disabled');
    await rig.switchOn();
    assert.deepEqual(await rig.switchedOff(), []);
    assert.equal(await rig.generated(), 3);
    const action = (operation: string) => fixtureAction(fixture.release, operation);
    await rig.host.actionClient(fixture.ref).invoke(here, action('save'), { value: 'kept across reinstall' });
    await restored.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.equal(await rig.generated(), 0);
    await restored.lifecycle('install', fixture.release, { consent: true });
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(here, action('read'), null), 'kept across reinstall');
    await restored.lifecycle('uninstall', fixture.release, { keepData: false });
    await restored.lifecycle('install', fixture.release, { consent: true });
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(here, action('read'), null), 'empty', 'deleting data removes the actual private values before reinstallation');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an installation is restored from its install record alone, and a missing package is reported without borrowing another installation or granting what the package declares', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-recovery-'));
  const first = await publishedFixture(home, 'first'), second = await publishedFixture(home, 'second', false, false, undefined, undefined, 'installedsecond');
  const stores = [first, second].map(fixture => new LocalProjectDatabase(fixture.databasePath));
  try {
    const [one, two] = await Promise.all(stores.map(store => ensureInstalledPlugins({ store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, homeDirectory: home })));
    const context = { ...caller, project_id: DEMO_PROJECT_ID };
    // Both libraries say they are the demo partition of the one Home, so they share its one platform, whose Runtime registers its plugins'
    // actions through the handle of the library that opened it: what the partition serves is read through both.
    const served = async (prefix: string) => (await Promise.all([one, two].map(installed => installed.actions.client.discover(context))))
      .flat().filter(view => view.capability_id.startsWith(prefix)).length;
    // User decision 2026-12-04: no approval is kept beside the install record, so none is looked for. The record is written only after the person's
    // confirmation (S-84), and an installation it lists runs again after a restart with what it was granted.
    assert.equal(await served('installedfixture.'), 3, 'restored from the install record, with no separate approval');
    assert.equal(await served('installedsecond.'), 3);
    assert.equal(one.recoveryErrors.get(first.release.pluginId), undefined, 'nothing is reported missing for it');
    assert.equal(one.installations().find(view => view.pluginId === first.release.pluginId)?.state, 'running');
    await releaseInstalledPlugins(stores[1]!, DEMO_PROJECT_ID);
    // The packages the Home kept are gone, this installation's among them: nothing else stands in for it, the studio's own record least of all.
    await rm(join(home, 'plugin-packages'), { recursive: true, force: true });
    const missing = await ensureInstalledPlugins({ store: stores[1]!, ...openProjectVersionStores(stores[1]!), projectId: DEMO_PROJECT_ID, homeDirectory: home });
    assert.ok(missing.recoveryErrors.get(second.release.pluginId), 'the person is told the installation cannot be read back');
    assert.equal(ours(missing.installations())[0]?.state, 'failed');
    assert.equal((await missing.actions.client.discover(context)).some(view => view.capability_id.startsWith('installedsecond.')), false);
  } finally {
    // Both libraries say they are the demo partition of the one Home: its project platform goes only once neither runs installed plugins on it.
    try { for (const store of stores) await releaseInstalledPlugins(store, DEMO_PROJECT_ID); }
    finally { for (const store of stores) { await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); } await closeHomeExtensionHost(home); await rm(home, { recursive: true, force: true }); }
  }
});

async function hostWithProject(home: string, fixture: Awaited<ReturnType<typeof publishedFixture>>) {
  const projectId = fixture.projectId, here = { ...caller, project_id: projectId };
  let catalog: typeof withMolisWorkProjectCatalog = withMolisWorkProjectCatalog;
  const open = () => {
    const opened = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
    // The open Host holds the Home's catalog: what the person switched off is read through its own handle.
    if (fixture.catalogued) catalog = opened.configurePersonalPlanning(home, withMolisWorkProjectCatalog) as typeof withMolisWorkProjectCatalog;
    return opened;
  };
  let host = open();
  const control = async () => (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId, homeDirectory: home,
    actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: projectId } }));
  const generated = async () => (await host.actionClient(fixture.ref).discover(here)).filter(view => view.capability_id.startsWith('installedfixture.')).length;
  // The person's own door in the project (`plugins.installed.disable` / `enable`): what keeps 「停用」 across a restart (batch 109-3).
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: 'management' as const, conversation_ref: 'installed:switch', message_ref: 'installed:switch' } };
  const switchOff = () => host.actionClient(fixture.ref).invoke(person, pluginControlActions.disable, { plugin_id: fixture.release.pluginId });
  const switchOn = async () => {
    const rows = (await host.actionClient(fixture.ref).invoke(person, pluginInstallActions.installed, {}) as { plugins: ProjectPluginInstalledView[] }).plugins;
    const row = rows.find(item => item.plugin_id === fixture.release.pluginId);
    assert.ok(row, 'the project lists the installation');
    return host.actionClient(fixture.ref).invoke(person, pluginControlActions.enable, { plugin_id: fixture.release.pluginId, expected_installation: projectInstallation(row) });
  };
  /** The partition members the person switched off here (「停用」), as the catalog keeps them, read while this Host is open. */
  const switchedOff = () => catalog({ homeDirectory: home }, opened => opened.disabledPartitionPlugins(projectId));
  /** Writes the package's partition membership straight into the catalog this Host holds, as a membership `set` does before it refreshes. */
  const member = (enabled: boolean, pluginId = fixture.release.pluginId) => catalog({ homeDirectory: home }, opened => opened.setPartitionPlugins(projectId, 'test-user', { changes: [{ plugin_id: pluginId, enabled }], expected_revision: opened.projectPluginMembershipWithRevision(projectId).revision }));
  return { control, generated, switchOff, switchOn, switchedOff, member, caller: here, get host() { return host; }, reopen() { host = open(); return host; } };
}

test('a failed initial membership read withdraws the installation directory reader', async t => {
  const home = await mkdtemp(join(tmpdir(), 'installed-read-failure-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const { databasePath, projectId, install } = await publishedFixture(home, 'project');
  const store = new LocalProjectDatabase(databasePath);
  try {
    const failure = new Error('catalog unavailable');
    const options = { store, ...openProjectVersionStores(store), projectId, homeDirectory: home };
    await assert.rejects(ensureInstalledPlugins({ ...options, membership: async () => { throw failure; } }), error => error === failure);
    const manifest = t.mock.method(PluginSupervisor.prototype, 'manifest');
    const lookup = () => installedPluginManifest(store.db, install.install_id)?.manifest.plugin_uuid;
    assert.equal(lookup(), install.plugin_id, 'the stored manifest remains readable');
    assert.equal(manifest.mock.callCount(), 0, 'the failed platform no longer participates in lookups');
    const reopened = await ensureInstalledPlugins({ ...options, membership: async () => ({ state: 'known', value: { plugins: [], disabled: [] } }) });
    manifest.mock.resetCalls();
    assert.equal(lookup(), install.plugin_id);
    // 129-6 ⑤a: the reopened host is asked first and once; the release's Home-scope plugins it brought up here are asked after it.
    assert.equal(manifest.mock.calls.filter(call => call.this === reopened.platform.supervisor).length, 1);
    assert.equal(manifest.mock.calls[0]?.this, reopened.platform.supervisor);
  } finally { await releaseBoard(store, projectId); store.close(); await rm(home, { recursive: true, force: true }); }
});

test('concurrent package restore and partition refresh leave only one open lease', async t => {
  const home = await mkdtemp(join(tmpdir(), 'installed-refresh-lease-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), { projectId, release: { pluginId } } = fixture;
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const { revision, plugins } = catalog.projectPluginMembershipWithRevision(projectId);
    catalog.setPartitionPlugins(projectId, 'test-user', { expected_revision: revision, changes: plugins.map(plugin_id => ({ plugin_id, enabled: false })) });
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const rig = await hostWithProject(home, fixture);
  const attached = Promise.withResolvers<void>(), acquiring = Promise.withResolvers<boolean>();
  let concurrent = false;
  try {
    const host = existingPartitionPluginHost(home)!;
    const assembly = host.assembly, attach = assembly.attach.bind(assembly), acquire = assembly.acquire.bind(assembly);
    // Let the refresh ask for the same instance before the restore stores its open lease.
    t.mock.method(assembly, 'attach', async (...args: Parameters<typeof attach>) => {
      const result = await attach(...args);
      if (args[0] === pluginId) { attached.resolve(); concurrent = await acquiring.promise; }
      return result;
    });
    t.mock.method(assembly, 'acquire', (...args: Parameters<typeof acquire>) => {
      if (args[0] === pluginId) acquiring.resolve(true);
      return acquire(...args);
    });
    // The package joins between opening the partition and reading its installed packages.
    const restoring = rig.host.withProject(fixture.ref, runtime => ensureInstalledPlugins({
      store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId, homeDirectory: home, actorId: LOCAL_PERSON_ACTOR_ID,
      membership: async () => ({ state: 'known', value: { plugins: (await rig.member(true)).plugins, disabled: [] } }),
    }));
    await Promise.race([attached.promise, restoring]);
    const refreshing = host.refresh(projectId).finally(() => acquiring.resolve(false));
    await restoring;
    assert.deepEqual(await refreshing, []);
    assert.ok(concurrent, 'the refresh requested the package while its restore was pending');
    const instance = assembly.started(pluginId, projectId);
    assert.ok(instance);
    assert.equal(instance.platform.supervisor.state(pluginId)?.status, 'running');
    // A failed disable keeps the instance for a later stop, but releases the partition's lease.
    const failure = new Error('disable failed');
    t.mock.method(instance, 'stop', async () => { throw failure; }, { times: 1 });
    await assert.rejects(host.stopPlugin(pluginId, projectId), error => error === failure);
    assert.equal(assembly.started(pluginId, projectId), instance);
    t.mock.timers.tick(PARTITION_PLUGIN_IDLE_MS);
    await assembly.sweep();
    assert.equal(assembly.hasActiveOrStarting(pluginId, projectId), false, 'the idle instance can be collected');
  } finally { acquiring.resolve(false); await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

async function sharedInstallation(t: TestContext) {
  const home = await openTestHome(t);
  const a = await createPackageProject(home, 'First'), b = await createPackageProject(home, 'Second');
  const publisher = packageAuthor(), first = contentBundle(publisher);
  await a.install(first);
  await b.install(first);
  const partitions = existingPartitionPluginHost(home.home)!;
  const other = home.host.projects().find(row => row.project_id === b.project_id)!;
  const row = () => withInstalls(home.home, rows => rows.get(CONTENT_PLUGIN_ID)!);
  assert.equal(partitions.platform(CONTENT_PLUGIN_ID, b.project_id)?.supervisor.state(CONTENT_PLUGIN_ID)?.status, 'running');
  return { a, b, partitions, closeB: () => home.host.closeProject(other), row, next: contentBundle(publisher, { version: '2' }) };
}

for (const change of ['uninstall', 'upgrade'] as const) {
  test(`a shared ${change} waits for the other partition's stop before changing the installation`, async t => {
    const { a, b, partitions, closeB, row, next } = await sharedInstallation(t);
    const original = row();
    const stopping = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const instance = partitions.assembly.started(CONTENT_PLUGIN_ID, b.project_id)!;
    const stop = instance.stop.bind(instance);
    t.mock.method(instance, 'stop', async () => {
      stopping.resolve();
      await release.promise;
      await stop();
    });
    const closing = closeB();
    await Promise.race([stopping.promise, closing]);
    const reached = Promise.withResolvers<void>(), stopPlugin = partitions.stopPlugin.bind(partitions);
    t.mock.method(partitions, 'stopPlugin', (...args: Parameters<typeof stopPlugin>) => {
      if (args[0] === CONTENT_PLUGIN_ID && args[2] === a.project_id) reached.resolve();
      return stopPlugin(...args);
    });
    const changing = change === 'uninstall' ? a.uninstall(CONTENT_PLUGIN_ID) : a.install(next);
    try {
      await Promise.race([reached.promise, changing]);
      await nextTurn();
      assert.deepEqual(row(), original, 'the old instance is still stopping');
    } finally {
      release.resolve();
      await Promise.all([closing, changing]);
    }
    const current = row();
    assert.equal(current.state, change === 'uninstall' ? 'uninstalled' : 'installed');
    assert.equal(current.package_digest, change === 'uninstall' ? original.package_digest : pluginPackageDigest(next.payload));
    assert.equal(current.installation_generation, original.installation_generation);
    const reopened = (await b.overview()).find(item => item.plugin_id === CONTENT_PLUGIN_ID);
    assert.equal(reopened?.state, change === 'uninstall' ? undefined : 'running');
    assert.equal(reopened?.manifest_digest, change === 'uninstall' ? undefined : current.manifest_digest);
    assert.deepEqual(row(), current);
  });
}

test('a version switch cannot enable a restored instance after its partition closes', async t => {
  const { a, b, partitions, closeB, row, next } = await sharedInstallation(t);
  const started = Promise.withResolvers<PluginPlatform>(), release = Promise.withResolvers<void>();
  const start = PluginRuntime.prototype.start;
  t.mock.method(PluginRuntime.prototype, 'start', function(this: PluginRuntime, ...args: Parameters<typeof start>) {
    const result = start.apply(this, args);
    const platform = partitions.platform(CONTENT_PLUGIN_ID, b.project_id);
    if (this !== platform?.runtime || args[0] !== CONTENT_PLUGIN_ID) return result;
    // Hold the completed start until the closing partition has revoked it in the supervisor.
    return result.then(async receipt => { started.resolve(platform); await release.promise; return receipt; });
  });
  const changing = a.install(next);
  const restoring = await Promise.race([started.promise, changing]);
  assert.ok(restoring);
  const revoked = Promise.withResolvers<void>(), revoke = restoring.supervisor.revoke.bind(restoring.supervisor);
  t.mock.method(restoring.supervisor, 'revoke', (...args: Parameters<typeof revoke>) => { revoke(...args); revoked.resolve(); });
  const closing = closeB();
  try { await Promise.race([revoked.promise, closing]); }
  finally { release.resolve(); }
  await Promise.all([closing, changing]);
  assert.equal(partitions.platform(CONTENT_PLUGIN_ID, b.project_id), undefined);
  assert.equal(restoring.supervisor.state(CONTENT_PLUGIN_ID)?.code, 'plugin.revoked');
  assert.notEqual(restoring.runtime.get(CONTENT_PLUGIN_ID).state, 'running');
  assert.equal(row().package_digest, pluginPackageDigest(next.payload));
  assert.equal((await b.overview()).find(item => item.plugin_id === CONTENT_PLUGIN_ID)?.state, 'running');
  assert.notEqual(partitions.platform(CONTENT_PLUGIN_ID, b.project_id), restoring);
});

test('a disabled installation switches versions and stays disabled, before and after a restart, and enable starts the version it is on', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-disabled-upgrade-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  // The Home's install row moves with the version; the person's 「停用」 is the partition's (batch 109-3).
  const stateOnDisk = async () => ({ ...withInstalls(home, rows => { const record = rows.get(fixture.install.install_id); return record && { state: record.state, package_digest: record.package_digest }; }),
    // Read with the Host closed: the catalog is opened on its own.
    off: (await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(fixture.projectId))).includes(fixture.release.pluginId) });
  const rows = (installed: Awaited<ReturnType<typeof rig.control>>) => ours(installed.installations()).map(({ state }) => ({ state }));
  const action = fixtureAction;
  try {
    const installed = await rig.control();
    await rig.switchOff();
    const v2 = fixture.next(2);
    await installed.lifecycle('upgrade', v2, { consent: true });
    assert.deepEqual(rows(installed), [{ state: 'disabled' }], 'the package moved and the plugin is still off');
    assert.equal(await rig.generated(), 0, 'nothing of it is offered while it is off');
    // A code package declares no route of its own: its actions are the only way in, and while it is off they run nothing.
    const off = await rig.host.actionClient(fixture.ref).invoke({ ...caller, project_id: fixture.projectId }, action(fixture.release, 'read'), null).then(() => undefined, (error: unknown) => error);
    assert.equal((off as { code?: string } | undefined)?.code, 'actions.plugin_disabled', 'the disabled installation refuses the call');
    await rig.host.close();
    assert.deepEqual(await stateOnDisk(), { state: 'installed', package_digest: v2.digest, off: true }, 'the record on disk moved and the plugin is still off here');

    rig.reopen();
    const restored = await rig.control();
    assert.deepEqual(rows(restored), [{ state: 'disabled' }]);
    assert.equal(await rig.generated(), 0, 'a restart does not bring it back');
    const v3 = fixture.next(3);
    await restored.lifecycle('upgrade', v3, { consent: true });
    assert.deepEqual(rows(restored), [{ state: 'disabled' }], 'after a restart the Supervisor knows nothing of it, and the switch still works');
    assert.equal(await rig.generated(), 0);
    await rig.host.close();
    assert.deepEqual(await stateOnDisk(), { state: 'installed', package_digest: v3.digest, off: true });

    rig.reopen();
    const again = await rig.control();
    assert.deepEqual(rows(again), [{ state: 'disabled' }]);
    await rig.switchOn();
    assert.deepEqual(rows(again), [{ state: 'running' }], 'enable starts the version the installation is on, whatever release the caller names');
    assert.equal(await rig.generated(), 3);
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(rig.caller, action(v3, 'read'), null), 'empty');
    await again.lifecycle('upgrade', fixture.next(4), { consent: true });
    assert.deepEqual(rows(again), [{ state: 'running' }], 'an enabled installation switches as before');
    // UUID-12. The consent to the previous switch does not authorize reusing the earlier package.
    await assert.rejects(again.lifecycle('upgrade', v2), { code: 'plugin.upgrade_required' });
    assert.deepEqual(rows(again), [{ state: 'running' }]);
    await again.lifecycle('upgrade', v2, { consent: true });
    assert.equal(ours(again.records())[0]!.package_digest, v2.digest);
    assert.deepEqual(rows(again), [{ state: 'running' }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// C-09: an installed package reads its partition's membership through the same read as a shipped plugin. Unknown (no catalog bound) lists and
// starts none of it, so a 「停用」 kept in the catalog cannot be skipped by a Host that has not read it yet; once a catalog is bound, the next
// request into the partition (here the action listing, `refreshPublicActions`) reads it and starts the member.
test('UPP-21 S-partition-isolation an installed package follows the membership read of the shipped plugins: unknown lists and starts none, a bound catalog starts the member and keeps a switched-off one off', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-membership-unknown-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), here = { ...caller, project_id: fixture.projectId };
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: fixture.projectId, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: 'management' as const, conversation_ref: 'installed:unknown', message_ref: 'installed:unknown' } };
  const control = async (host: MolisWorkLocalHost) => (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems,
    projectId: fixture.projectId, homeDirectory: home, actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: fixture.projectId } }));
  const listed = (installed: Awaited<ReturnType<typeof control>>) => installed.installations().filter(row => row.pluginId === fixture.release.pluginId).map(row => row.state);
  const generated = async (host: MolisWorkLocalHost) => (await host.actionClient(fixture.ref).discover(here)).filter(view => view.capability_id.startsWith('installedfixture.')).length;
  const read = fixtureAction(fixture.release, 'read');
  let host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    assert.deepEqual(listed(await control(host)), [], 'membership cannot be read: the package is not listed here');
    assert.equal(await generated(host), 0, 'and none of its actions is offered');
    await assert.rejects(host.actionClient(fixture.ref).invoke(here, read, null), { code: "actions.missing" });
    host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    assert.ok(await generated(host) > 0, 'the next request after binding reads the catalog and offers the member\'s actions');
    assert.deepEqual(listed(await control(host)), ['running'], 'a bound catalog lists the member and starts it');
    await host.actionClient(fixture.ref).invoke(person, pluginControlActions.disable, { plugin_id: fixture.release.pluginId });
    await host.close();

    // The person switched it off here: a Host that cannot read membership yet does not bring it back.
    host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    assert.deepEqual(listed(await control(host)), [], 'unknown membership lists nothing of it');
    assert.equal(await generated(host), 0);
    await assert.rejects(host.actionClient(fixture.ref).invoke(here, read, null), { code: "actions.missing" });
    host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    assert.equal(await generated(host), 0, 'the next request after binding reads the 「停用」: nothing of it is offered');
    assert.deepEqual(listed(await control(host)), ['disabled'], 'the bound catalog reads the 「停用」 and keeps it off');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// P1-10: a membership `set` and a read of the partition both refresh the installed plugins (`refreshPublicActions`). When the read reaches the
// member first and starts it, the `set` that arrives meanwhile waits for that start instead of passing it by, so it never returns before the
// member it brought back runs. The start is held at the partition's own restore (where both refreshes meet), so the case needs no plugin process
// and guards on every platform: while it is held the supervisor knows the member as starting, as it does while a real start is under way.
test('P1-10 a refresh that reaches an installation another refresh is starting returns only once that start has finished', { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'installed-refresh-join-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture), pluginId = fixture.release.pluginId;
  try {
    await rig.member(false);
    const installed = await rig.control();
    let status: 'starting' | 'running' | undefined, starts = 0, entered!: () => void, release!: () => void, listedAgain: (() => void) | undefined;
    const entering = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const order: string[] = [];
    const supervisor = installed.platform.supervisor, state = supervisor.state.bind(supervisor);
    t.mock.method(supervisor, 'state', (id: string) => id === pluginId && status ? { plugin_id: id, status, install_id: fixture.install.install_id, code: null, message: null } : state(id));
    t.mock.method(installed.recovery, 'restoreOne', async () => { starts++; status = 'starting'; entered(); await held; status = 'running'; order.push('started'); });
    // The installations a refresh walks are read from the partition's Runtime: once the second refresh reads them, it is at the member.
    const runtime = installed.platform.runtime, list = runtime.list.bind(runtime);
    t.mock.method(runtime, 'list', () => { listedAgain?.(); return list(); });
    await rig.member(true);
    const read = installed.refreshPublicActions();
    await entering;
    const atMember = new Promise<void>(resolve => { listedAgain = resolve; });
    const set = installed.refreshPublicActions().then(() => { order.push('set returned'); });
    await atMember;
    listedAgain = undefined;
    await new Promise(resolve => setImmediate(resolve));
    release();
    await Promise.all([read, set]);
    assert.equal(starts, 1, 'the member is started once, by the refresh that reached it first');
    assert.deepEqual(order, ['started', 'set returned'], 'the refresh that came second returns only once the member it found starting has started');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// P1-10: only the outermost refresh waits on a start under way. A refresh that started Y before X was a member, and one that started X after,
// each run a refresh nested inside their start (as a start that refreshes the partition does); each nested refresh reaches the other start
// while it is under way. Were nested refreshes to wait, the two starts would wait on each other and neither refresh would return.
test('P1-10 refreshes nested in two starts that reach each other while both are under way do not wait on each other', { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'installed-refresh-nested-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project');
  const second = await publishedFixture(home, 'second', false, false, undefined, { databasePath: fixture.databasePath, projectId: fixture.projectId });
  const rig = await hostWithProject(home, fixture);
  // A refresh goes through the installations in install-id order: X is the one it reaches first, so the refresh that starts X has not yet
  // reached Y (already starting) when X's start begins.
  const [first, later] = [fixture, second].sort((a, b) => a.install.install_id < b.install.install_id ? -1 : 1);
  const x = first!.release.pluginId, y = later!.release.pluginId;
  try {
    await rig.member(false);
    const installed = await rig.control();
    const status = new Map<string, 'starting' | 'running'>(), entered = new Map<string, () => void>(), order: string[] = [];
    const enteredOf = (id: string) => new Promise<void>(resolve => { entered.set(id, resolve); });
    const yEntered = enteredOf(y), xEntered = enteredOf(x), both = Promise.all([xEntered, yEntered]);
    const supervisor = installed.platform.supervisor, state = supervisor.state.bind(supervisor);
    t.mock.method(supervisor, 'state', (id: string) => {
      const now = status.get(id);
      return now ? { plugin_id: id, status: now, install_id: id === x ? first!.install.install_id : later!.install.install_id, code: null, message: null } : state(id);
    });
    t.mock.method(installed.recovery, 'restoreOne', async (record: { plugin_id: string }) => {
      const id = record.plugin_id;
      status.set(id, 'starting'); entered.get(id)?.();
      await both;
      await installed.refreshPublicActions();
      status.set(id, 'running'); order.push(id === x ? 'x started' : 'y started');
    });
    await rig.member(true, y);
    const startingY = installed.refreshPublicActions();
    await yEntered;
    await rig.member(true, x);
    const startingX = installed.refreshPublicActions();
    await Promise.all([startingX, startingY]);
    assert.deepEqual([...order].sort(), ['x started', 'y started'], 'both starts finish, and both refreshes return');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a quarantined installation is refused a version switch with a reason, before anything is asked of the Supervisor', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-quarantined-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  withInstalls(home, rows => rows.save({ ...fixture.install, state: 'quarantined' }));
  const rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), next = fixture.next(2), pluginPlatform = await installed.platformOf(fixture.release.pluginId, fixture.install.install_id);
    const snapshot = () => ({ supervisor: pluginPlatform.supervisor.state(fixture.release.pluginId), installation: pluginPlatform.runtime.get(fixture.install.install_id) });
    const before = structuredClone(snapshot()), calls = { upgrade: 0 };
    const upgrade = pluginPlatform.upgrade.bind(pluginPlatform);
    pluginPlatform.upgrade = (...args) => { calls.upgrade++; return upgrade(...args); };
    await assert.rejects(installed.lifecycle('upgrade', next, { consent: true }), { code: 'plugin.quarantined', text_key: 'workbench.installed.error.quarantined' });
    assert.deepEqual(snapshot(), before, 'a refused upgrade leaves the restored declaration and the installation unchanged');
    assert.deepEqual(calls, { upgrade: 0 }, 'the refused version switch never reaches the Supervisor');
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', next, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }], 'uninstalling and installing again is the way out');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('UPP-34 113 item 20 S2 a version switch marks the installation\'s overview before the Runtime commits: a Host that stops right after the commit reads its library again when it is opened, new rows included', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-overview-mark-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project', true);
  const rig = await hostWithProject(home, fixture);
  try {
    const next = fixture.next(2), pluginId = fixture.release.pluginId, installId = fixture.install.install_id;
    const state = () => {
      const index = openOverviewIndex({ homeDirectory: home, partitionRoot });
      try { return index.state(fixture.projectId, installId)?.dirty; } finally { index.close(); }
    };
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: 'human' as const, entry: 'workbench' as const }, permissions: [], project_id: null };
    const tasks = async () => (await refreshedOverview(() => rig.host.homeActionClient().invoke(person, { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, { kinds: ['task'] }) as Promise<OverviewReadResult>))
      .items.filter(row => row.plugin_id === pluginId).map(row => [row.partition_id, row.row_id]);
    // The plugin writes a task row through its own database service: the overview joins that write and reads it right after.
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(rig.caller, fixtureAction(fixture.release, 'task'), { value: 'before' }), 'before');
    assert.equal(state(), false, 'read right after the write: current');
    assert.deepEqual(await tasks(), [[fixture.projectId, 'before']]);
    // The Runtime commits the new version and the Host stops right then: nothing after the commit runs, the read after it included. The row
    // the commit leaves in the library is written straight into the file, and the overview index is kept as it is on disk at that moment: the
    // switch's own code still runs its read afterwards in this process, so what a stopped Host leaves is put back once it has closed.
    const stopped = new Error('the Host stops right after the Runtime\'s commit');
    const search = homeSqlitePath(realpathSync(home), 'search'), atCommitIndex = join(home, 'overview-at-commit.sqlite');
    let atCommit: boolean | undefined;
    // A package with a partition library runs on the partition's platform, and switches version there.
    const installed = await rig.control(), running = installed.platformFor(pluginId);
    assert.notEqual(running, installed.platform);
    running.upgrade = async () => {
      const library = new DatabaseSync(join(partitionRoot(home, fixture.projectId), 'libraries', `${pluginId}.db`));
      try { library.prepare(`INSERT INTO ${OVERVIEW_TABLE} (kind, row_id, title, status, updated_at) VALUES ('task', 'after', 'after', 'open', '2026-12-05T10:00:00.000Z')`).run(); } finally { library.close(); }
      atCommit = state();
      const index = new DatabaseSync(search);
      try { index.exec(`VACUUM INTO '${atCommitIndex}'`); } finally { index.close(); }
      throw stopped;
    };
    await assert.rejects(installed.lifecycle('upgrade', next, { consent: true }), stopped);
    assert.equal(atCommit, true, 'the installation is already marked on disk when the Runtime commits');
    await rig.host.close();
    for (const suffix of ['-wal', '-shm']) await rm(search + suffix, { force: true });
    await copyFile(atCommitIndex, search);
    assert.equal(state(), true, 'the overview a Host leaves when it stops right after the commit still finds the installation marked');
    // The Host opened again reads the library before it answers: the row the commit left is there, and the installation is current.
    rig.reopen();
    assert.deepEqual((await tasks()).sort(), [[fixture.projectId, 'after'], [fixture.projectId, 'before']], 'the reopened overview reads the library again, new row included');
    assert.equal(state(), false);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that cannot start leaves nothing behind: no crashed record, and it can be tried again', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-install-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), pluginId = fixture.release.pluginId;
    await installed.lifecycle('uninstall', fixture.release, { keepData: false });
    const broken = fixture.next(2, { code: "throw new Error('broken bundle');" });
    await assert.rejects(installed.lifecycle('install', broken, { consent: true }), { code: 'actions.execution_failed', text_key: 'workbench.installed.error.install-failed', details: { install_phase: 'start' } });
    assert.ok(installed.platform.runtime.list().some(record => record.plugin_id === pluginId), 'the failed install left its uninstalled row');
    assert.deepEqual(ours(installed.records()), [], 'no crashed record blocks the next install');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    await assert.rejects(installed.lifecycle('enable', fixture.release), { code: 'actions.missing', text_key: 'workbench.installed.error.not-installed' });

    await installed.lifecycle('install', fixture.release, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails over kept data puts the uninstalled record back exactly as it was, and the data stays for the next install', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-over-kept-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = fixtureAction;
  const broken = "throw new Error('broken bundle');";
  const rows = () => rig.host.withProject(fixture.ref, () => readPartitionPrivateValues(partitionRoot(home, fixture.ref.project_id), fixture.install.install_id, home));
  const row = (installed: Awaited<ReturnType<typeof rig.control>>) => installed.platform.runtime.get(fixture.install.install_id);
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref);
    await client.invoke(caller, action(fixture.release, 'save'), { value: 'old data' });
    // SLIM-05: plugin_private_values lands in <partition>/libraries/<uuid>.db, never in shared molis-work.db.
    const sharedRows = await rig.host.withProject(fixture.ref, runtime => runtime.store.db.prepare('SELECT count(*) AS n FROM plugin_private_values WHERE install_id = ?').get(fixture.install.install_id) as { n: number });
    assert.equal(sharedRows.n, 0, 'plugin KV never lands in shared molis-work.db');
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const before = row(installed), data = await rows();
    assert.ok(before.state === 'uninstalled' && before.retain_private_data && data.length > 0);

    // An install over the kept data fails: the record and the kept data stay intact for the next install.
    const v2 = fixture.next(2);
    const pluginPlatform = installed.platformFor(fixture.release.pluginId);
    const start = pluginPlatform.start;
    pluginPlatform.start = async () => {
      throw new Error('start failed');
    };
    await assert.rejects(installed.lifecycle('install', v2, { consent: true }), /start failed/);
    pluginPlatform.start = start;
    assert.deepEqual(row(installed), before);
    assert.deepEqual(await rows(), data, 'kept data stays intact across a failed reinstall');
    await assert.rejects(installed.lifecycle('install', fixture.next(4, { code: broken }), { consent: true }), { code: 'actions.execution_failed', text_key: 'workbench.installed.error.install-failed', details: { install_phase: 'start' } });
    assert.deepEqual(row(installed), before);

    await installed.lifecycle('install', v2, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
    assert.equal(await client.invoke(caller, action(v2, 'read'), null), 'old data', 'the data the person kept is still there for the UUID');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// The library in each partition is named for the plugin's UUID alone (`<partition>/libraries/<plugin_uuid>.db`), so an uninstall that keeps nothing
// takes it in every partition on disk whatever the installation's Manifest declares now: none of it is left for whatever installs under the UUID
// next. Every partition is checked first: a `libraries/` that is a link refuses the whole clean-up, nothing is removed anywhere, the uninstall
// stays unfinished, and the retry, once the link is gone, finishes it (S-91, S-partition-isolation).
test("S-91 S-partition-isolation an uninstall that keeps nothing removes the UUID's library in every partition whatever the Manifest declares; a link in one partition refuses it all and the retry finishes", sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-partition-libraries-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  // This version declares no partition library: what an earlier version left under its UUID is still its own.
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const pluginId = fixture.release.pluginId, real = realpathSync(home);
  const here = join(partitionRoot(real, fixture.projectId), 'libraries'), personal = join(partitionRoot(real, PERSONAL_SPACE_PROJECT_ID), 'libraries');
  const outside = await mkdtemp(join(tmpdir(), 'installed-partition-outside-')), linked = join(real, 'projects', 'linked-partition');
  const theirs = join(here, `${randomUUID()}.db`);
  try {
    for (const folder of [here, personal]) await mkdir(folder, { recursive: true });
    for (const file of [join(here, `${pluginId}.db`), join(here, `${pluginId}.db-wal`), join(personal, `${pluginId}.db`), theirs, join(outside, `${pluginId}.db`)]) await writeFile(file, 'library');
    await mkdir(linked, { recursive: true });
    await symlink(outside, join(linked, 'libraries'));
    const present = async () => (await Promise.all([join(here, `${pluginId}.db`), join(here, `${pluginId}.db-wal`), join(personal, `${pluginId}.db`)]
      .map(file => readFile(file, 'utf8').then(() => true, () => false))));
    const assets = openAssetBlobStore(home), fixed = randomUUID();
    await assets.put({ asset_uuid: fixed, owner: pluginId as Parameters<typeof assets.put>[0]['owner'], object_id: 'note-1', partition_id: fixture.projectId, media_type: 'text/plain', content: Buffer.from('fixed') });
    // How far its collections were synced, and those of another plugin.
    const other = randomUUID(), progress = <T>(run: (db: ReturnType<typeof openHomeBlockDatabase>) => T) => { const db = openHomeBlockDatabase(real, SYNC_HOME_TABLES); try { return run(db); } finally { db.close(); } };
    progress(db => { for (const plugin of [pluginId, other]) for (const table of ['sync_stream_cursors', 'sync_partition_cursors']) db.prepare(`INSERT INTO ${table} VALUES (?,7)`).run(JSON.stringify([plugin, 'items'])); });
    const synced = () => progress(db => ['sync_stream_cursors', 'sync_partition_cursors'].map(table => db.prepare(`SELECT json_extract(namespace,'$[0]') AS plugin FROM ${table} ORDER BY rowid`).all().map(row => row.plugin === pluginId ? 'its' : 'other')));
    const installed = await rig.control();
    await assert.rejects(installed.lifecycle('uninstall', fixture.release, { keepData: false }), { code: 'plugin.declaration_invalid', text_key: 'workbench.partition.error.unsafe-folder' });
    assert.deepEqual(synced(), [['its', 'other'], ['its', 'other']]);
    assert.deepEqual(await present(), [true, true, true], 'a link in one partition: nothing is removed in any');
    assert.equal(await readFile(join(outside, `${pluginId}.db`), 'utf8'), 'library', 'and what the link points at is untouched');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).last_error_code, 'plugin.uninstall_cleanup_pending', 'the uninstall stays unfinished, for the retry');

    assert.equal(assets.record(fixed)?.local, true, 'nor is the content of a version it fixed');

    await rm(join(linked, 'libraries'));
    await installed.lifecycle('uninstall', fixture.release, { keepData: false });
    assert.deepEqual(await present(), [false, false, false], 'the retry takes the library and its sidecars in every partition');
    assert.deepEqual(synced(), [['other'], ['other']], 'a later installation reads its collections from their start');
    assert.equal(assets.record(fixed), null, 'and the content of the versions it fixed');
    assert.equal(await readFile(theirs, 'utf8'), 'library', 'another plugin\'s library beside it stays');
    assert.equal(await readFile(join(outside, `${pluginId}.db`), 'utf8'), 'library');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).last_error_code, null);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('when taking back a failed install fails too, the person is told about both', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-cleanup-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), pluginPlatform = installed.platformFor(fixture.release.pluginId), runtime = pluginPlatform.runtime, abandon = runtime.abandonInstall.bind(runtime), start = pluginPlatform.start;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const startFailure = new Error('start failed'), stopFailure = new Error('stop failed');
    pluginPlatform.start = async () => { throw startFailure; };
    runtime.abandonInstall = async () => { throw stopFailure; };
    await assert.rejects(installed.lifecycle('install', fixture.release, { consent: true }), (error: unknown) =>
      error instanceof AggregateError && error instanceof ActionError && error.code === 'actions.execution_failed' &&
      error.text_key === 'workbench.installed.error.rollback-incomplete' && error.recovery === 'check_result' &&
      error.cause === startFailure && error.errors.length === 2 && error.errors[0] === startFailure && error.errors[1] === stopFailure);
    runtime.abandonInstall = abandon; pluginPlatform.start = start;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails after another install replaced it leaves that install alone: its data, actions and running code', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-replaced-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => fixtureAction(fixture.release, operation);
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), pluginId = fixture.release.pluginId, installId = fixture.install.install_id;
    const pluginPlatform = installed.platformFor(pluginId);
    await client.invoke(caller, action('save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const earlier = pluginPlatform.runtime.get(installId);

    // The first install waits in start; while it waits the person uninstalls it and installs again, and that install finishes.
    const start = pluginPlatform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let attempts = 0;
    pluginPlatform.start = async (...args: Parameters<typeof start>) => {
      if (attempts++) return start.apply(pluginPlatform, args);
      entered.resolve(); await gate.promise; throw new Error('start failed');
    };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true });
    await client.invoke(caller, action('save'), { value: 'newer data' });
    const replacing = pluginPlatform.runtime.get(installId);
    assert.equal(replacing.state, 'running');
    assert.notEqual(replacing.installation_generation, earlier.installation_generation, 'the second install is a new installation');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError), 'the first install fails with its own reason: it had nothing of its own left to undo');
    assert.deepEqual(pluginPlatform.runtime.get(installId), replacing, 'the row is still the second install\'s');
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
    assert.equal(await client.invoke(caller, action('read'), null), 'newer data', 'the first install did not put the old data back over it');
    assert.equal(pluginPlatform.supervisor.state(pluginId)?.status, 'running', 'nor revoke it');
    assert.equal(await client.invoke(caller, action('save'), { value: 'still writable' }), 'still writable');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a first-ever install that fails after the person uninstalled it and installed again leaves that install alone: its data, actions and running code', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-first-failed-replaced-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, true), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => fixtureAction(fixture.release, operation);
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), pluginId = fixture.release.pluginId, installId = fixture.install.install_id;
    assert.equal(installed.platform.runtime.list().find(item => item.install_id === installId), undefined, 'nothing was ever installed: the first install has no uninstalled record to go back to');
    const pluginPlatform = await installed.platformOf(pluginId, installId);

    // The first install waits in start; while it waits the person uninstalls it and installs again, and that install finishes.
    const start = pluginPlatform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let attempts = 0;
    pluginPlatform.start = async (...args: Parameters<typeof start>) => {
      if (attempts++) return start.apply(pluginPlatform, args);
      entered.resolve(); await gate.promise; throw new Error('start failed');
    };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    const first = pluginPlatform.runtime.get(installId);
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true });
    await client.invoke(caller, action('save'), { value: 'newer data' });
    const replacing = pluginPlatform.runtime.get(installId);
    assert.equal(replacing.state, 'running');
    assert.notEqual(replacing.installation_generation, first.installation_generation, 'the second install is a new installation');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError), 'the first install fails with its own reason: it had nothing of its own left to undo');
    assert.deepEqual(pluginPlatform.runtime.get(installId), replacing, 'the row is still the second install\'s');
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
    assert.equal(await client.invoke(caller, action('read'), null), 'newer data', 'the first install did not delete the data');
    assert.equal(pluginPlatform.supervisor.state(pluginId)?.status, 'running', 'nor revoke it');
    assert.equal(await client.invoke(caller, action('save'), { value: 'still writable' }), 'still writable');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails over kept data does not undo the person\'s choice to discard that data while it was starting', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-discarded-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => fixtureAction(fixture.release, operation);
  const rows = () => rig.host.withProject(fixture.ref, () => readPartitionPrivateValues(partitionRoot(home, fixture.ref.project_id), fixture.install.install_id, home));
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), installId = fixture.install.install_id;
    await client.invoke(caller, action('save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.ok((await rows()).length > 0);

    // The install waits in start; while it waits the person uninstalls it and does not keep the data; then the install fails.
    const pluginPlatform = installed.platformFor(fixture.release.pluginId);
    const start = pluginPlatform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    pluginPlatform.start = async () => { entered.resolve(); await gate.promise; throw new Error('start failed'); };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    await installed.lifecycle('uninstall', fixture.release, { keepData: false });
    const discarded = pluginPlatform.runtime.get(installId);
    assert.ok(discarded.state === 'uninstalled' && !discarded.retain_private_data);
    assert.deepEqual(await rows(), [], 'the person discarded the data');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError));
    pluginPlatform.start = start;
    assert.deepEqual(pluginPlatform.runtime.get(installId), discarded, 'the record is the one the person left, not the one before the attempt');
    assert.deepEqual(await rows(), [], 'and the data they discarded did not come back');
    await installed.lifecycle('install', fixture.release, { consent: true });
    assert.equal(await client.invoke(caller, action('read'), null), 'empty', 'a later install starts fresh');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('RAC-609-UNINSTALL-01 after an uninstall the directory loses the real installation and a newer published version can be installed again, with the kept data or without it', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-reinstall-newer-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = fixtureAction;
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref);
    const listed = () => runningPluginDirectory(installed.platformFor(fixture.release.pluginId).supervisor).some(entry => entry.plugin_id === fixture.release.pluginId);
    await client.invoke(caller, action(fixture.release, 'save'), { value: 'kept across versions' });
    assert.equal(listed(), true, 'the installed plugin is in the real Host directory before the uninstall');
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    assert.equal(listed(), false, 'the next directory read after a retaining Host uninstall has no entry');
    assert.deepEqual(ours(installed.installations()), []);

    const v2 = fixture.next(2);
    await installed.lifecycle('install', v2, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
    assert.equal(listed(), true, 'the new installation returns to the directory');
    assert.equal(await client.invoke(caller, action(v2, 'read'), null), 'kept across versions', 'the data the uninstall kept is there for the new version');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).installation_generation !== fixture.install.installation_generation, true, 'it is a new installation');

    await installed.lifecycle('uninstall', v2, { keepData: false });
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    assert.equal(listed(), false, 'dropping private data also leaves no entry on the next directory read');
    const v3 = fixture.next(3);
    await installed.lifecycle('install', v3, { consent: true });
    assert.deepEqual(ours(installed.installations()).map(({ state }) => ({ state })), [{ state: 'running' }]);
    assert.equal(listed(), true, 'installing after data deletion returns the fresh installation to the directory');
    assert.equal(await client.invoke(caller, action(v3, 'read'), null), 'empty', 'deleted data stays deleted');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a failing installed plugin is recorded with its own reason at startup, not another plugin\'s', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-restore-error-')), databasePath = join(home, 'project.sqlite'); seedDemoBoard(databasePath);
  let store = new LocalProjectDatabase(databasePath);
  // Installations are kept in the Home's one install table (batch 109-3).
  const installs = openHomePluginStore(home);
  try {
    const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(installs.db), undefined, { owners: ISOLATED_OWNERS });
    const publisher = packageAuthor();
    // Installation IDs are plugin UUIDs, so these sort in the same order for restoration and error reporting.
    const first = '00000000-0000-4000-8000-000000000001', second = '00000000-0000-4000-8000-000000000002';
    const installIdOf = (pluginId: string) => pluginId;
    const make = async (pluginId: string, code: string, grants: string[]) => {
      const release = keptFixture(home, publisher, pluginId, 1, { code });
      const install = seedPackageInstall(runtime, release, grants);
      assert.equal(install.install_id, installIdOf(pluginId), 'the order below is the order of the real installation ids');
      return pluginId;
    };
    // Its code reads its private storage as it starts, and the installation was given no grant for it.
    const lacksGrant = await make(first, "export default { start(context) { context.services.storage.get('value'); return { views: [], actions: [] }; } };\n", []);
    const brokenBundle = await make(second, "throw new Error('broken bundle');\n", ['storage:private']);
    // 104-2: a runtime code and a platform key named by the plugin's own start are still its entrypoint failing, in the Host's words.
    const forgedStart = await make('00000000-0000-4000-8000-000000000003', "export default { start() { throw Object.assign(new Error('forged'), "
      + "{ name: 'ActionError', code: 'plugin.executor_failed', kind: 'invalid', text_key: 'workbench.plugin-runtime.error.permission-required' }); } };\n", ['storage:private']);
    store.close(); installs.db.close(); store = new LocalProjectDatabase(databasePath);
    const installed = await runWithLocale('zh', () => ensureInstalledPlugins({ store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, homeDirectory: home }));
    for (const [pluginId, code, key] of [
      [lacksGrant, 'plugin.grant_denied', 'workbench.plugin-runtime.error.permission-required'],
      [brokenBundle, 'plugin.executor_failed', 'workbench.project-plugin-stages.start-failed'],
      [forgedStart, 'plugin.executor_failed', 'workbench.project-plugin-stages.start-failed'],
    ] as const) {
      const supervisor = installed.platformFor(pluginId).supervisor;
      for (const locale of ['zh', 'en', 'ja'] as const) runWithLocale(locale, () => {
        const state = supervisor.state(pluginId);
        assert.equal(state?.code, code);
        assert.equal(state?.text_key, key);
        assert.equal(state?.message, uiText.text(key), 'the same failure follows the reader’s language');
        if (locale === 'zh') assert.equal(installed.recoveryErrors.get(pluginId), state?.message);
      });
    }
  } finally { await releaseBoard(store, DEMO_PROJECT_ID); store.close(); if (installs.db.isOpen) installs.db.close(); await closeHomeExtensionHost(home); await rm(home, { recursive: true, force: true }); }
});

test('closing a project releases every owner and closes its database even when one release fails, and still reports the failure', { ...sandboxTimeout, timeout: 90_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-close-failure-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  let closedReferences = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", onRuntimeClose: () => { closedReferences++; } });
  try {
    const { store, installed } = await (await openedByHost(host, fixture.ref)).withProject(fixture.ref, async runtime => ({ store: runtime.store, installed: await ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: DEMO_PROJECT_ID, homeDirectory: home,
      actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: DEMO_PROJECT_ID } }) }));
    assert.equal(ours(installed.installations())[0]?.state, 'running');
    // The process really stops, then the stop reports a failure: the installed plugins are the first release to fail.
    const pluginPlatform = installed.platformFor(fixture.release.pluginId);
    const stop = pluginPlatform.runtime.stop.bind(pluginPlatform.runtime);
    const failing = ours(installed.installations())[0]!.record.install_id;
    pluginPlatform.runtime.stop = async (...args: Parameters<typeof stop>) => { const receipt = await stop(...args); if (args[0] === failing) throw new Error('stop failed'); return receipt; };

    await assert.rejects(host.closeProject(fixture.ref), { code: 'actions.execution_failed', text_key: 'workbench.installed.error.stop-failed' });
    assert.throws(() => store.db.prepare('SELECT 1').get(), /The database connection is not open/u, 'the release steps after the failing one ran, so the project database is closed');
    assert.equal(closedReferences, 1, 'the close was announced');
    assert.deepEqual(host.status().projects, [], 'the Host no longer lists the project');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// W2-18-UPGRADE-SECRETS-01: real Runtime/Supervisor and exposed actions; under SLIM-14 (no same-UUID rollback), a late catalog failure leaves the switched release intact and retryable, while concurrent disable/enable choices stand.
for (const choice of ['catalog-failure', 'disable', 'disable-enable'] as const)
  test(`an upgrade preserves ${choice === 'catalog-failure' ? 'the switched release on catalog failure without rollback' : 'the newer ' + choice + ' choice'}`, sandboxTimeout, async t => {
    const home = await mkdtemp(join(tmpdir(), 'installed-upgrade-secrets-')), fixture = await publishedFixture(home, 'project');
    const store = new LocalProjectDatabase(fixture.databasePath), service = new ActionService();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), reexposed = Promise.withResolvers<void>();
    let armed = false, armedOnce = false, exposures = 0;
    const register = service.registerProvider.bind(service);
    t.mock.method(service, 'registerProvider', (registration: Parameters<typeof register>[0]) => {
      const dispose = register(registration);
      // A package's actions keep their version across its versions: what is counted is each exposure once the upgrade began (its own, then the enable's).
      if (armedOnce && registration.definitions.some(definition => definition.capability_id === 'installedfixture.read')
        && ++exposures === 2) reexposed.resolve();
      return dispose;
    });
    const installed = await ensureInstalledPlugins({ store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, homeDirectory: home, actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID } });
    const pluginPlatform = installed.platformFor(fixture.release.pluginId);
    const upgrade = pluginPlatform.upgrade.bind(pluginPlatform);
    t.mock.method(pluginPlatform, 'upgrade', async (...args: Parameters<typeof upgrade>) => {
      const state = await upgrade(...args);
      if (armed) { armed = false; entered.resolve(); await release.promise; if (choice === 'catalog-failure') throw new Error('controlled catalog failure'); }
      return state;
    });
    const pluginId = fixture.release.pluginId, v2 = fixture.next(2);
    try {
      armed = armedOnce = true; const pending = installed.lifecycle('upgrade', v2, { consent: true });
      const rejected = assert.rejects(pending, choice === 'catalog-failure' ? { message: 'controlled catalog failure' } : { code: 'actions.execution_failed' });
      await entered.promise;
      let enabling: Promise<void> | undefined;
      if (choice !== 'catalog-failure') await installed.lifecycle('disable', v2);
      if (choice === 'disable-enable') { enabling = installed.lifecycle('enable', v2); await reexposed.promise; }
      release.resolve(); await rejected; await enabling;
      const record = installed.records().find(record => record.plugin_id === pluginId)!;
      if (choice === 'catalog-failure') {
        assert.equal(record.package_digest, v2.digest); assert.equal(record.state, 'running');
      } else {
        assert.equal(record.package_digest, v2.digest); assert.equal(record.state, choice === 'disable' ? 'disabled' : 'running');
      }
      if (choice === 'catalog-failure') {
        const v3 = fixture.next(3);
        await installed.lifecycle('upgrade', v3, { consent: true });
        assert.equal(ours(installed.records())[0]!.package_digest, v3.digest);
      }
    } finally { release.resolve(); await releaseBoard(store, DEMO_PROJECT_ID); store.close(); await closeHomeExtensionHost(home); await rm(home, { recursive: true, force: true }); }
  });

test("S-71 SLIM-03 the creator host's uninstall preserves the plugin's installation slot and record bindings across uninstall and reinstall until explicitly unbound", sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-connection-bindings-'));
  const fixture = await publishedFixture(home, 'first'), copy = join(home, 'second.sqlite');
  await copyFile(fixture.databasePath, copy);
  const projects = [DEMO_PROJECT_ID, DEMO_PROJECT_ID + '0'], stores = [fixture.databasePath, copy].map(path => new LocalProjectDatabase(path));
  const install_id = fixture.install.install_id, pluginId = fixture.release.pluginId;
  const bearer = 'fixture-bearer-value-for-s72';
  await startService(home, 'github');
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: 'github', displayName: 'GitHub', token: bearer }));
  const mine = [pluginBindingScope({ install_id }), ...projects.map(project_id => pluginBindingScope({ install_id, project_id, record_key: 'src-1' }))];
  const neighbour = [pluginBindingScope({ install_id: install_id + '0' }), pluginBindingScope({ install_id: install_id + '0', project_id: projects[0]!, record_key: 'src-1' })];
  for (const scope of [...mine, ...neighbour]) {
    withConnectorConnections(home, store => store.bind({ scopeId: scope, pluginId, slotId: 'feed', serviceId: 'github', connectionId: connection.connection_id }));
  }
  const left = () => [...mine, ...neighbour].filter(scope => withConnectorConnections(home, store => store.binding(scope, pluginId, 'feed')) !== null);
  try {
    const [one, two] = await Promise.all(stores.map((store, index) => ensureInstalledPlugins({ store, ...openProjectVersionStores(store), projectId: projects[index]!, homeDirectory: home })));
    await one.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.deepEqual(left(), [...mine, ...neighbour], 'Decision 70 / SLIM-03: uninstall preserves the plugin slot and record bindings');
    // Batch 109-3: the Home holds one installation, which both libraries see; the uninstall took it, so the second project has none to take.
    await assert.rejects(two.lifecycle('uninstall', fixture.release, { keepData: false }), { code: 'actions.missing', text_key: 'workbench.installed.error.not-installed' });
    assert.deepEqual(left(), [...mine, ...neighbour]);
    // Explicit user unbind clears only this plugin's unbound scopes; neighbour stays untouched.
    for (const scope of mine) withConnectorConnections(home, store => store.unbind(scope, pluginId, 'feed'));
    assert.deepEqual(left(), neighbour, 'explicit unbind removes only the unbound scopes, never a neighbouring identity');
  } finally { for (const [index, store] of stores.entries()) { await releaseBoard(store, projects[index]!); store.close(); } await closeHomeExtensionHost(home); await rm(home, { recursive: true, force: true }); }
});

async function packageInstallFixture() {
  const home = await mkdtemp(join(tmpdir(), 't2-first-install-'));
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = join(home, 'project.sqlite'); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const ledger = new HomeConsentLedger(home), packages = new PluginPackageStore(home);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: DEMO_PROJECT_ID, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: 'management' as const, conversation_ref: 't2-first:install', message_ref: 't2-first:confirm' } };
  const confirm = async (bundle: PluginPackageBundle) => {
    const client = host.actionClient(reference);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle }) as { preview_id: string };
    return client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
  };
  const control = async () => (await openedByHost(host, reference)).withProject(reference, runtime => ensureInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: DEMO_PROJECT_ID, homeDirectory: home,
    actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, project_id: DEMO_PROJECT_ID } }));
  await control();
  return { home, reference, ledger, packages, confirm, control,
    get host() { return host; }, async reopen() { await host.close(); host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }); return control(); },
    async close() { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } } };
}

test('UUID-11 T2-FIX-02 a failed package install retains the confirmed bytes for retry and offers no actions after restart', sandboxTimeout, async () => {
  const h = await packageInstallFixture(), publisher = packageAuthor();
  const bundle = codeBundle(publisher, (files, manifest) => { withStage(files, manifest); files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('T2 package startup failed');"; });
  const confirm = () => h.confirm(bundle);
  try {
    await assert.rejects(confirm(), { code: 'actions.execution_failed', text_key: 'workbench.installed.error.install-failed', details: { install_phase: 'start' } });
    const directories = await readdir(join(h.home, 'plugin-packages'));
    assert.equal(directories.length, 1);
    const release = h.packages.load(PACKAGE_PLUGIN_ID, pluginPackageDigest(bundle.payload));
    const saved = join(release.directory, 'bundle.json'), bytes = await readFile(saved);
    const keptDigests = () => readdir(join(h.home, 'plugin-packages', PACKAGE_PLUGIN_ID));
    assert.deepEqual(await keptDigests(), [release.digest]);
    const absent = async () => {
      const installed = await h.control();
      assert.deepEqual(installed.records().filter(row => row.plugin_id === PACKAGE_PLUGIN_ID), []);
      assert.equal(installed.releaseFor(PACKAGE_PLUGIN_ID), undefined, 'a kept package alone is not an installed release');
      await assert.rejects(installed.lifecycle('enable', release), { code: 'actions.missing', text_key: 'workbench.installed.error.not-installed' });
      const actions = await h.host.actionClient(h.reference).discover(caller);
      assert.ok(!actions.some(view => view.capability_id === PACKAGE_ACTIONS.list), 'no action from the failed package is executable');
    };
    await absent();
    await h.reopen(); await absent();
    await assert.rejects(confirm(), { code: 'actions.execution_failed', text_key: 'workbench.installed.error.install-failed', details: { install_phase: 'start' } });
    assert.deepEqual(await readdir(join(h.home, 'plugin-packages')), directories, 'retry reuses the immutable package directory');
    assert.deepEqual(await keptDigests(), [release.digest]);
    assert.deepEqual(await readFile(saved), bytes); await absent();
  } finally { await h.close(); }
});

test('UUID-12 T2-FIX-05 BL623-02 rollback and an explicit upgrade to identical package bytes leave the installation intact', sandboxTimeout, async () => {
  const h = await packageInstallFixture(), publisher = packageAuthor(), bundle = codeBundle(publisher);
  try {
    await h.confirm(bundle);
    const installed = await h.control(), release = h.packages.load(PACKAGE_PLUGIN_ID);
    const records = () => installed.platformFor(PACKAGE_PLUGIN_ID).runtime.list().filter(row => row.plugin_id === PACKAGE_PLUGIN_ID);
    const before = records();
    assert.equal(before[0]!.state, 'running', 'the package is genuinely installed and started before the refusals');
    const bytes = await readFile(join(release.directory, 'bundle.json'));
    // A public install of the same bytes is idempotent. These explicit lifecycle requests have no replacement to apply.
    for (const action of ['upgrade', 'rollback'] as const) {
      await assert.rejects(installed.lifecycle(action as 'upgrade', release, { consent: true }), error => error instanceof ActionError
        && error.code === (action === 'upgrade' ? 'plugin.upgrade_required' : 'plugin.state_invalid'));
      assert.deepEqual(records(), before);
      assert.deepEqual(await readFile(join(release.directory, 'bundle.json')), bytes);
      assert.equal(installed.releaseFor(PACKAGE_PLUGIN_ID)?.digest, release.digest);
    }
  } finally { await h.close(); }
});

// RAC-1150 T-032: a crashed installation is still something the person can switch off: the disable withdraws its actions
// and succeeds instead of refusing with plugin.state_invalid.
// RAC-1195 T-034: the Runtime records that switch-off as disabled, with the crash code kept, and the Host's restart reads only that
// record: after a clean close and reopen it is still off (no actions offered), and only an explicit enable starts it.
test('RAC-1150 RAC-1195 disabling a crashed installation withdraws it, records it disabled, and it stays disabled after a Host restart', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-crashed-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platformFor(fixture.release.pluginId).runtime;
    await runtime.reportCrash(fixture.install.install_id);
    assert.equal(runtime.get(fixture.install.install_id)?.state, 'crashed');
    await rig.switchOff();
    assert.equal(await rig.generated(), 0);
    const record = runtime.get(fixture.install.install_id);
    assert.equal(record?.state, 'disabled', 'after the disable the record is what the person chose');
    assert.equal(record?.last_error_code, 'plugin.process_crashed', 'the crash stays on the record');

    await rig.host.close(); rig.reopen();
    const restored = await rig.control();
    assert.equal(ours(restored.installations())[0]?.state, 'disabled', 'the restart does not try to start it again');
    assert.equal(await rig.generated(), 0);
    await rig.switchOn();
    assert.equal(await rig.generated(), 3, 'enable starts it and offers its actions again');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// 129-6 ⑤a P8: a preinstalled plugin whose Home row is off or quarantined has no partition entry, as a person's package has none. Where it is
// a member, the installed-package host brings it back off; taken out and added back it comes back as it was (a rejoin undoes only the stop the
// take-out itself made, never an off the Home row holds); the person's door brings one that is off back on and it answers. A partition never writes
// these states to a Home row (`pluginInstallRecords` keeps only installed and uninstalled there), so they come from the row itself.
test('129-6 P8 a preinstalled plugin off or quarantined in the Home comes back off and stays so across a rejoin; one off is brought back by the person', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-preinstalled-held-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const GOALS = '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891', TODO = 'e09bb1cc-e709-492a-a1f8-b27ed89514c8';
  withInstalls(home, rows => {
    rows.save({ ...rows.get(GOALS)!, state: 'disabled' });
    rows.save({ ...rows.get(TODO)!, state: 'quarantined' });
  });
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: fixture.projectId,
    permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: 'management' as const, conversation_ref: 'installed:p8', message_ref: 'installed:p8' } };
  const call = async (pluginId: string, capability_id: string) => rig.host.actionClient(fixture.ref).invoke(await rig.host.localPersonContext(fixture.ref), { capability_id, provider_id: pluginId }, {});
  try {
    await rig.member(true, GOALS); await rig.member(true, TODO);
    const installed = await rig.control();
    await installed.refreshPublicActions();
    const stateOf = (pluginId: string) => installed.installations().find(row => row.pluginId === pluginId)?.state;
    assert.deepEqual([stateOf(GOALS), stateOf(TODO)], ['disabled', 'quarantined'], 'each comes back off where it is a member');
    assert.deepEqual(existingPartitionPluginHost(home)!.plugins().filter(id => id === GOALS || id === TODO), [], 'neither has a partition entry');
    await assert.rejects(call(GOALS, 'goals.resume.summary'), { code: 'actions.missing' }, 'off, it answers no call');
    await assert.rejects(call(TODO, 'todo.items.list'), { code: 'actions.missing' }, 'quarantined, it answers no call');

    // Taken out of the project and added back: it was off when it left, so it comes back off.
    await rig.member(false, GOALS); await installed.refreshPublicActions();
    await rig.member(true, GOALS); await installed.refreshPublicActions();
    assert.equal(stateOf(GOALS), 'disabled', 'a rejoin does not undo the off its Home row holds');
    await assert.rejects(call(GOALS, 'goals.resume.summary'), { code: 'actions.missing' });

    // The person's door: enable the row the settings page shows, release the quarantine as the page's restart does.
    const rows = (await rig.host.actionClient(fixture.ref).invoke(person, pluginInstallActions.installed, {}) as { plugins: ProjectPluginInstalledView[] }).plugins;
    const goalsRow = rows.find(item => item.plugin_id === GOALS);
    assert.ok(goalsRow?.uninstall_target, 'the settings page lists it with its installation');
    assert.deepEqual(await rig.host.actionClient(fixture.ref).invoke(person, pluginControlActions.enable, { plugin_id: GOALS, expected_installation: projectInstallation(goalsRow) }),
      { plugin_id: GOALS, state: 'running' });
    assert.ok(await call(GOALS, 'goals.resume.summary'), 'switched on, it answers');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1150 T-032: the same for an installation the Runtime already quarantined after repeated crashes.
test('RAC-1150 disabling a quarantined installation withdraws it and keeps the quarantine on the record', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-quarantined-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  withInstalls(home, rows => rows.save({ ...fixture.install, state: 'quarantined' }));
  const rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = (await installed.platformOf(fixture.release.pluginId, fixture.install.install_id)).runtime;
    assert.equal(runtime.get(fixture.install.install_id)?.state, 'quarantined');
    await installed.lifecycle('disable', fixture.release);
    assert.equal(await rig.generated(), 0);
    assert.equal(runtime.get(fixture.install.install_id)?.state, 'quarantined');
    await runtime.recover(fixture.install.install_id, { release_quarantine: true }); await installed.lifecycle('disable', fixture.release);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1152 T-032: only plugin.state_invalid is let through by the disable; a stop that really failed (plugin.executor_failed here) is still
// reported to the person and its actions stay offered.
test('RAC-1152 disabling an installation whose stop fails reports the failure instead of swallowing it', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-stop-failed-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platformFor(fixture.release.pluginId).runtime, stop = runtime.stop.bind(runtime);
    runtime.stop = async () => { throw new ActionError('plugin.executor_failed', '停止钩子失败', { text_key: "" }); };
    await assert.rejects(installed.lifecycle('disable', fixture.release), (error: unknown) => error instanceof ActionError && error.code === 'plugin.executor_failed');
    runtime.stop = stop;
    assert.ok(await rig.generated() > 0, 'a disable that did not stop it leaves its actions offered');
    // The Host still owns a running instance, so switch it off for real before closing the Home.
    await installed.lifecycle('disable', fixture.release);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1151 T-032: an exposure that fails reports its own error even when the installation crashes while the exposure is registering its
// actions; the crash is not a second failure to report over the first. Since T-034 the cleanup's stop records the installation disabled
// instead of being refused, and the crash, waiting on the same installation lock, does not start it again.
test('RAC-1151 an exposure failure keeps its own error when the installation crashes under the cleanup', sandboxTimeout, async t => {
  const home = await mkdtemp(join(tmpdir(), 'installed-exposure-refused-'));
  const fixture = await publishedFixture(home, 'project'), store = new LocalProjectDatabase(fixture.databasePath), service = new ActionService();
  let armed = false, crash: Promise<unknown> | undefined;
  let runtime: { reportCrash(installId: string): Promise<unknown> } | undefined;
  try {
    const register = service.registerProvider.bind(service);
    t.mock.method(service, 'registerProvider', (registration: Parameters<typeof register>[0]) => {
      if (armed && registration.definitions.some(definition => definition.capability_id.startsWith('installedfixture.'))) {
        armed = false; crash = runtime?.reportCrash(fixture.install.install_id).then(() => undefined, (error: unknown) => error);
        // What a registry refuses with: a structured error the Runtime passes on (an opaque one it reduces to a generic start failure).
        throw new ActionError('actions.execution_failed', 'controlled exposure failure', { text_key: "" });
      }
      return register(registration);
    });
    const installed = await ensureInstalledPlugins({ store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, homeDirectory: home, actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID } });
    const pluginRuntime = installed.platformFor(fixture.release.pluginId).runtime;
    runtime = pluginRuntime;
    await installed.lifecycle('disable', fixture.release);
    armed = true;
    await assert.rejects(installed.lifecycle('enable', fixture.release, {}), { code: 'plugin.contribution_unredeemed', text_key: 'workbench.installed.error.enable-failed' });
    assert.equal(installed.recoveryErrors.code(fixture.release.pluginId), 'plugin.contribution_unredeemed');
    assert.equal(runWithLocale('zh', () => installed.recoveryErrors.get(fixture.release.pluginId)), pageText('zh')('workbench.installed.error.enable-failed'));
    // The failed exposure left nothing of its own registered: the cleanup withdrew the plugin before it stopped the installation.
    assert.deepEqual(
      service.inspect(caller).filter(view => view.provider.plugin_id === fixture.release.pluginId),
      [],
      'the failed exposure withdraws the actions it had exposed',
    );
    // The cleanup's stop switched the installation off instead of being refused.
    assert.equal(pluginRuntime.get(fixture.install.install_id)?.state, 'disabled');
    // The Runtime exposes a code package's actions while it starts it, under the installation's lock: the crash reported meanwhile waits for
    // that lock and lands on the installation the cleanup switched off, which it does not start again.
    assert.equal(((await crash) as { code?: string } | undefined)?.code, 'plugin.state_invalid');
    assert.equal(pluginRuntime.get(fixture.install.install_id)?.state, 'disabled');
  } finally {
    try { await releaseBoard(store, DEMO_PROJECT_ID); } catch { /* the case already reported its failure */ }
    try { store.close(); } catch { /* the case already reported its failure */ }
    await closeHomeExtensionHost(home);
    await rm(home, { recursive: true, force: true });
  }
});

// RAC-1196 T-035: the Host must stop only the installations the Runtime still reports as running. A record crashed in the Runtime
// while the Supervisor still shows running must not turn the whole close into a failure. Batch 109-3 (user decision 2026-11-28): a stop the
// system made (a crash) is the partition instance's, in its memory; the Home's install row keeps installs only, and a restart runs it again.
test('RAC-1196 closing the Host over a crashed installation does not fail; the crash is not written to the install row and a restart runs it again', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-crashed-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), pluginPlatform = installed.platformFor(fixture.release.pluginId), runtime = pluginPlatform.runtime, id = fixture.install.install_id;
    await runtime.reportCrash(id);
    assert.equal(runtime.get(id)?.state, 'crashed');
    assert.equal(pluginPlatform.supervisor.state(fixture.release.pluginId)?.status, 'running');
    await rig.host.close();
    assert.deepEqual(withInstalls(home, rows => { const row = rows.get(id); return row && [row.state, row.last_error_code]; }), ['installed', null],
      "the crash was the instance's: the Home's install row is as the install left it");
    rig.reopen();
    const reopened = await rig.control();
    assert.equal(ours(reopened.installations())[0]?.state, 'running', 'a restart runs it again');
    assert.ok(await rig.generated() > 0, 'and its actions are offered');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1197 T-035: an installation that someone stopped with preserve_enabled is still running in the Supervisor's mirror; closing
// the Host must not fail on it a second time, and a restart runs it again.
test('RAC-1197 closing the Host does not reject for an installation stopped with preserve_enabled and a restart runs it', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-installed-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), pluginPlatform = installed.platformFor(fixture.release.pluginId), runtime = pluginPlatform.runtime, id = fixture.install.install_id;
    await runtime.stop(id, { preserve_enabled: true });
    assert.equal(runtime.get(id)?.state, 'installed');
    assert.equal(pluginPlatform.supervisor.state(fixture.release.pluginId)?.status, 'running');
    await rig.host.close();
    rig.reopen();
    const reopened = await rig.control();
    assert.equal(ours(reopened.installations())[0]?.state, 'running');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1696 T-161: an installation someone stopped with preserve_enabled is installed in the Runtime while the Supervisor's mirror still says
// running (RAC-1197). The person's disable of it is a switch-off like a crashed one's (RAC-1150, RAC-1195): the Runtime records it disabled
// with no error code, its actions are withdrawn, a restart leaves it off, and only an explicit enable runs it again.
test('RAC-1696 disabling an installation stopped with preserve_enabled records it disabled, withdraws it, and it stays disabled after a Host restart', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-preserved-disable-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), pluginPlatform = installed.platformFor(fixture.release.pluginId), runtime = pluginPlatform.runtime, id = fixture.install.install_id;
    assert.equal(await rig.generated(), 3, 'it runs with its actions offered before anyone stops it');
    await runtime.stop(id, { preserve_enabled: true });
    assert.equal(runtime.get(id)?.state, 'installed', 'the stop keeps it startable');
    assert.equal(pluginPlatform.supervisor.state(fixture.release.pluginId)?.status, 'running', 'the Supervisor still counts it as running');
    await rig.switchOff();
    assert.equal(await rig.generated(), 0, 'nothing of it is offered');
    const record = runtime.get(id);
    assert.equal(record?.state, 'disabled', 'the record is what the person chose, not installed again');
    assert.equal(record?.last_error_code, null, 'there was no crash to keep');

    await rig.host.close(); rig.reopen();
    const restored = await rig.control();
    assert.equal(ours(restored.installations())[0]?.state, 'disabled', 'the restart does not run it again');
    assert.equal(await rig.generated(), 0, 'none of its actions is offered');
    await rig.switchOn();
    assert.equal(ours(restored.installations())[0]?.state, 'running', 'only an explicit enable runs it');
    assert.equal(await rig.generated(), 3, 'enable offers its actions again');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1198 T-035: a running installation is still stopped by the close, exactly once, keeping the enabled bit; a restart runs it.
test('RAC-1198 closing the Host stops a running installation exactly once with preserve_enabled and a restart runs it', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-running-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platformFor(fixture.release.pluginId).runtime, id = fixture.install.install_id, stop = runtime.stop.bind(runtime);
    const calls: Array<{ install_id: string; options: unknown }> = [];
    // The built-in plugins on the project's platform (47-1 B) stop too; this counts the installation's own stops.
    runtime.stop = async (...args: Parameters<typeof stop>) => { if (args[0] === id) calls.push({ install_id: args[0], options: args[1] }); return stop(...args); };
    await rig.host.close();
    assert.deepEqual(calls, [{ install_id: id, options: { preserve_enabled: true } }]);
    await rig.host.close();
    assert.deepEqual(calls, [{ install_id: id, options: { preserve_enabled: true } }], 'a second close stops nothing');
    rig.reopen();
    const reopened = await rig.control();
    assert.equal(ours(reopened.installations())[0]?.state, 'running');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1199 T-035: when the Runtime record itself cannot be read, that failure joins the same 安装插件停止失败 rejection, the loop
// still revokes every enabled installation, and nothing is stopped on a record the Host could not read.
test('RAC-1199 closing the Host aggregates a Runtime read failure, revokes the installation and stops nothing', sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-read-failure-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  let undo: (() => void) | undefined;
  try {
    const installed = await rig.control(), platform = installed.platformFor(fixture.release.pluginId), runtime = platform.runtime, id = fixture.install.install_id;
    // The close below cannot stop what it cannot read, so let go of the live process first: a Home that fails to close has no
    // second chance to stop it. The record stays installed and the Supervisor still counts it as running, exactly like RAC-1197.
    await runtime.stop(id, { preserve_enabled: true });
    const injected = new Error('the Runtime record cannot be read');
    const get = runtime.get.bind(runtime), stop = runtime.stop.bind(runtime), revoke = platform.supervisor.revoke.bind(platform.supervisor);
    const revoked: string[] = [], stopped: string[] = [];
    runtime.get = (installId: string) => { if (installId === id) throw injected; return get(installId); };
    // The built-in plugins on the project's platform (47-1 B) are stopped and revoked by the project's own release; these watch the installation.
    const own = (installId: string) => installId === id, ownPlugin = (pluginId: string) => pluginId === fixture.release.pluginId;
    runtime.stop = async (...args: Parameters<typeof stop>) => { if (own(args[0])) stopped.push(args[0]); return stop(...args); };
    platform.supervisor.revoke = (pluginId: string) => { if (ownPlugin(pluginId)) revoked.push(pluginId); revoke(pluginId); };
    undo = () => { runtime.get = get; runtime.stop = stop; platform.supervisor.revoke = revoke; };
    await assert.rejects(rig.host.close(), (error: unknown) => error instanceof AggregateError && error instanceof ActionError && error.code === 'actions.execution_failed' && error.text_key === 'workbench.installed.error.stop-failed' && error.errors.includes(injected));
    assert.deepEqual(stopped, [], 'nothing is stopped on a record the Host could not read');
    assert.deepEqual(revoked, [fixture.release.pluginId], 'the loop still revokes the installation');
  } finally {
    undo?.();
    await rig.host.close().catch(error => { if (!(error instanceof AggregateError)) throw error; });
    await rm(home, { recursive: true, force: true });
  }
});

// RAC-2406 T-172 review / T-275: the Host close's own call site, not only the shared closePlugin that the project's RAC-1922/1923 pin.
// An installation whose record is gone when the close comes to it is one failure of the aggregate, its instance is let go, and the other
// installation still stops kept enabled. Both plugin ids are fixed so the close order (enabledPluginIds sorts its keys) is the same every
// run: the record that goes is first, then last. The first order is where "keep going after a failure" is observable — with the record that
// goes last there is nothing after it the loop could skip.
for (const [order, gonePluginId, keptPluginId] of [
  ['first', 'a0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001'],
  ['last', 'f0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'],
] as const) test(`RAC-2406 closing the Host keeps going when the installation record is gone ${order} in the close order`, { ...sandboxTimeout, timeout: 90_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-record-gone-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, false, keptPluginId);
  // A second installation in the same project, so the close has another one to keep going with.
  const pluginId = gonePluginId, release = keptFixture(home, packageAuthor(), pluginId, 1, { prefix: 'installedsecond' });
  const install = withInstalls(home, rows => seedPackageInstall(new PluginRuntime(rows, undefined, { owners: ISOLATED_OWNERS }),
    release, ['storage:private', 'capabilities:call']));
  const second = { pluginId, installId: install.install_id };
  const gone = second, kept = fixture.install;
  const rig = await hostWithProject(home, fixture);
  let saved: Record<string, unknown> | undefined;
  try {
    const installed = await rig.control();
    const gonePlatform = installed.platformFor(gone.pluginId), keptPlatform = installed.platformFor(fixture.release.pluginId);
    assert.deepEqual(ours(installed.installations()).map(entry => entry.state), ['running', 'running'], 'both installations run before the close');
    assert.ok(gonePlatform.runtime.contribution(gone.installId), 'the installation whose record goes has a contribution before the close');
    assert.ok(keptPlatform.runtime.contribution(kept.install_id), 'the installation that stays keeps its contribution before the close');
    // The close walks owned plugin ids sorted ascending: the order is exactly both plugin ids, in the order this case built them.
    const closeOrder = ours(installed.installations()).map(entry => entry.pluginId).sort();
    const expectedOrder = order === 'first' ? [gone.pluginId, fixture.release.pluginId] : [fixture.release.pluginId, gone.pluginId];
    assert.deepEqual(closeOrder, expectedOrder, `the close order is exactly both plugin ids, ascending (the ${order} one goes)`);
    saved = withInstalls(home, (_rows, db) => db.prepare('SELECT * FROM plugin_runtime_installs WHERE install_id = ?').get(gone.installId) as Record<string, unknown> | undefined);
    assert.ok(saved, 'the second record exists before the close');
    withInstalls(home, (_rows, db) => { db.prepare('DELETE FROM plugin_runtime_installs WHERE install_id = ?').run(gone.installId); });
    await assert.rejects(rig.host.close(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, 'actions.execution_failed');
      assert.equal(error.text_key, 'workbench.installed.error.stop-failed');
      assert.equal(error.errors.length, 1, 'one failure for the record that is gone, none for the installation that closes normally');
      assert.equal((error.errors[0] as { code?: string }).code, 'plugin.definition_missing');
      return true;
    });
    assert.equal(gonePlatform.runtime.contribution(gone.installId), null, 'the installation whose record is gone keeps no contribution');
    withInstalls(home, rows => {
      assert.equal(rows.get(kept.install_id)?.state, 'installed', 'the other installation stopped kept enabled');
      assert.equal(rows.get(gone.installId), null);
    });
    assert.equal(keptPlatform.supervisor.state(fixture.release.pluginId)?.code, 'plugin.revoked', `${fixture.release.pluginId} is revoked`);
    assert.equal(gonePlatform.supervisor.state(gone.pluginId)?.code, 'plugin.revoked', `${gone.pluginId} is revoked`);
  } finally {
    if (saved) {
      withInstalls(home, (rows, db) => {
        if (!rows.get(gone.installId)) {
          const columns = Object.keys(saved!);
          db.prepare(`INSERT INTO plugin_runtime_installs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
            .run(...columns.map(column => saved![column] as never));
        }
      });
    }
    await rig.host.close().catch(error => { if (!(error instanceof AggregateError)) throw error; });
    await rm(home, { recursive: true, force: true });
  }
});

test('P0-1 host-01: installed external app plugin wakes onDue while its partition is closed and respects partition membership in projectPluginJudge', { timeout: 60_000 }, async t => {
  const pluginId = 'b1c2d3e4-5678-4abc-8def-112233445566';
  const scheduleAction = 'dormant.due.schedule';
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    manifest.databases = {
      partition: {
        version: 1,
        schema: 'CREATE TABLE IF NOT EXISTS due_log (entry_key TEXT PRIMARY KEY, delivered_at TEXT NOT NULL);',
        read_permission: 'storage:private',
        write_permission: 'storage:private',
      },
    };
    manifest.actions = [{
      capability_id: scheduleAction,
      operation: 'command',
      action: {
        local_id: 'due.schedule',
        title: 'Schedule dormant due',
        description: 'Register a due entry to wake while closed',
        kind: 'operation',
        effect: 'local_write',
        scope: 'project',
        audiences: ['user'],
        permissions: [],
        subject_kinds: [],
        input_schema: { type: 'object', properties: { entry_key: { type: 'string' }, due_at: { type: 'string' } }, required: ['entry_key', 'due_at'] },
        output_schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      },
    }];
    files[PLUGIN_PACKAGE_FILES.entry] = `export default {
      start(context) {
        return {
          views: [],
          actions: [{
            capability_id: ${JSON.stringify(scheduleAction)},
            version: 1,
            handle: (_caller, input) => {
              context.services.due.register({ entry_key: input.entry_key, due_at: input.due_at });
              return { ok: true };
            },
          }],
          async onDue(delivery, dueContext) {
            await context.services.database.transaction(tx => {
              tx.run('INSERT OR REPLACE INTO due_log (entry_key, delivered_at) VALUES (?, ?)', [delivery.entry_key, delivery.delivered_at]);
            }, { before: dueContext.beforeEffect });
            return { reminder: null };
          },
        };
      },
    };\n`;
  }, { pluginId, name: 'Dormant due package' });

  const home = await openTestHome(t);
  const project = await home.createProject('Dormant external due', []);
  const person = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: 'user' as const,
    principal: { kind: 'human' as const, entry: 'workbench' as const },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS, 'storage:private'],
    user_action: { source: 'management' as const, conversation_ref: 'host01', message_ref: 'install-dormant' },
  };
  const client = home.host.actionClient(project.reference);
  const preview = await client.invoke(person, actionRef(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(person, actionRef(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const dueAt = new Date(Date.now() + 10 * 60_000);
  await client.invoke(person, { capability_id: scheduleAction, provider_id: pluginId }, { entry_key: 'dormant-1', due_at: dueAt.toISOString() });

  // Enabled external package is judged reachable in its partition.
  assert.equal(home.host.currentProjectPluginReach(project.project_id)?.(pluginId), true);

  // Close the partition completely so no open instance remains in the unified assembly.
  await home.host.closeProject(project.reference);
  assert.equal(home.host.projects().some(row => row.project_id === project.project_id), false, 'project is closed');
  assert.equal(existingPartitionPluginHost(home.home)?.platform(pluginId, project.project_id), undefined, 'no open plugin instance remains');

  // Fire the Home due timer while the partition is closed: external package must cold-wake through the unified entries+assembly path and run `onDue`.
  const services = runningPartitionPlatformServices(home.home);
  assert.ok(services, 'partition platform services are running');
  await services.timer.fire(new Date(dueAt.getTime() + 1000));

  const scope = partitionPluginScope(home.home, project.project_id, pluginId, pluginId);
  const db = new DatabaseSync(scope.libraryPath(), { readOnly: true });
  try {
    const rows = db.prepare('SELECT entry_key FROM due_log ORDER BY entry_key').all() as Array<{ entry_key: string }>;
    assert.deepEqual(rows.map(row => row.entry_key), ['dormant-1'], 'closed-partition due wake delivered onDue to external package');
  } finally {
    db.close();
  }

  // Opening the partition while the cold-woken external package is alive seamlessly reuses the exact same assembly platform (no packaged split).
  const partitionHost = existingPartitionPluginHost(home.home);
  const coldPlatform = partitionHost?.platform(pluginId, project.project_id);
  assert.ok(coldPlatform, 'cold-woken external package instance is active in unified assembly');
  await home.host.inspectActions(person, project.reference);
  assert.equal(partitionHost!.platform(pluginId, project.project_id), coldPlatform, 'openPartition reuses the unified assembly instance without killing it');
  assert.equal(partitionHost!.plugins().includes(pluginId), true, 'external package lives in unified entries/plugins table');

  // C-09: `stopPlugin` tears down cold-woken unified external assembly instances cleanly.
  const dueAt2 = new Date(dueAt.getTime() + 60_000);
  await client.invoke(person, { capability_id: scheduleAction, provider_id: pluginId }, { entry_key: 'dormant-2', due_at: dueAt2.toISOString() });
  await home.host.closeProject(project.reference);
  await services.timer.fire(new Date(dueAt2.getTime() + 1000));
  assert.ok(partitionHost!.platform(pluginId, project.project_id), 'cold-woken external instance is active before stopPlugin');
  await partitionHost!.stopPlugin(pluginId, project.project_id);
  assert.equal(partitionHost!.platform(pluginId, project.project_id), undefined, 'stopPlugin stops unified external assembly instance');

  // Unified `projectActionAvailability` enforces partition membership for external packages just like built-in plugins (`P0-1 / host-01`).
  const actionAvail = projectActionAvailability(home.withCatalog, home.home);
  const extView = { provider: { provider_id: pluginId, title: 'Dormant due package', kind: 'plugin' as const, plugin_id: pluginId, project_id: project.project_id } };
  assert.deepEqual(await actionAvail(person, extView), { available: true });

  // Disabling the external package in this partition flips BOTH `projectPluginJudge` and `projectActionAvailability` to disabled.
  await home.withCatalog({ homeDirectory: home.home }, catalog => {
    catalog.setPartitionPluginDisabled(project.project_id, pluginId, LOCAL_PERSON_ACTOR_ID, true);
  });
  assert.equal(home.host.currentProjectPluginReach(project.project_id)?.(pluginId), false);
  const disabledAvail = await actionAvail(person, extView);
  assert.equal(disabledAvail.available, false);
  assert.equal(disabledAvail.code, 'actions.plugin_disabled');

  // C-09: Re-enabling in the partition restores reachability, then disabling/uninstalling at Home level flips reachability back to `false`
  // even while `project_plugins` still retains the UUID.
  await home.withCatalog({ homeDirectory: home.home }, catalog => {
    catalog.setPartitionPluginDisabled(project.project_id, pluginId, LOCAL_PERSON_ACTOR_ID, false);
  });
  assert.equal(home.host.currentProjectPluginReach(project.project_id)?.(pluginId), true);
  withInstalls(home.home, rows => {
    const record = rows.list().find(item => item.plugin_id === pluginId);
    assert.ok(record, 'Home install record exists');
    rows.save({ ...record, state: 'disabled' });
  });
  assert.equal(home.host.currentProjectPluginReach(project.project_id)?.(pluginId), false, 'Home-disabled package is refused even when still in project_plugins');
  withInstalls(home.home, rows => {
    const record = rows.list().find(item => item.plugin_id === pluginId);
    assert.ok(record);
    rows.save({ ...record, state: 'uninstalled', package_digest: undefined });
  });
  assert.equal(home.host.currentProjectPluginReach(project.project_id)?.(pluginId), false, 'Home-uninstalled package is refused even when still in project_plugins');
});

test('readInstalledManifest returns a deeply frozen manifest and PluginSupervisor.restart honors release_quarantine during concurrent plain restart', async t => {
  const repoDb = new DatabaseSync(':memory:');
  t.after(() => repoDb.close());
  repoDb.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
  const repo = new SqlitePluginRuntimeRepository(repoDb);
  const sampleManifest: PluginManifest = {
    plugin_uuid: '11111111-1111-4111-8111-111111111111',
    name: 'Frozen Sample',
    publisher: { publisher_id: 'local' },
    entrypoints: [{ deployment: 'local', entrypoint: './index.mjs' }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const now = new Date().toISOString();
  const sampleRecord = {
    install_id: 'inst-frozen',
    installation_generation: 'g1',
    plugin_id: sampleManifest.plugin_uuid,
    publisher_id: 'local',
    manifest_digest: pluginManifestDigest(sampleManifest),
    deployment: 'local' as const,
    selected_entrypoint: './index.mjs',
    grants: [] as string[],
    execution: 'sandbox' as const,
    state: 'installed' as const,
    recovery_count: 0,
    last_error_code: null,
    installed_at: now,
    updated_at: now,
    uninstalled_at: null,
    retain_private_data: false,
  };
  repo.save(sampleRecord, sampleManifest);
  const loaded = readInstalledManifest(repoDb, sampleRecord);
  assert.ok(loaded);
  assert.equal(Object.isFrozen(loaded), true);
  assert.equal(Object.isFrozen(loaded.publisher), true);
  assert.throws(() => { (loaded as { name: string }).name = 'mutated'; }, TypeError);

  const noOwners: PluginOwners = {
    ids: new Set(),
    preinstalled: { has: () => false, matches: () => false },
    ruleKeyOwners: () => new Map(),
    textPrefixOwners: () => new Map(),
  };
  let shouldFail = true;
  const flakyGate = Promise.withResolvers<void>();
  const flakyDef: PluginDefinition = {
    manifest: { ...sampleManifest, plugin_uuid: '22222222-2222-4222-8222-222222222222' },
    async start() {
      await flakyGate.promise;
      if (shouldFail) throw new Error('boom');
      return { actions: [] };
    },
  };
  const supRuntime = new PluginRuntime(undefined, undefined, { owners: noOwners, maxRecoveryAttempts: 1 });
  const supervisor = new PluginSupervisor(supRuntime);
  flakyGate.resolve();
  await supervisor.start([{ definition: flakyDef, grants: [] }]);
  await supervisor.restart(flakyDef.manifest.plugin_uuid);
  assert.equal(supervisor.state(flakyDef.manifest.plugin_uuid)?.code, 'plugin.quarantined');
  shouldFail = false;
  const [plain, released] = await Promise.all([
    supervisor.restart(flakyDef.manifest.plugin_uuid),
    supervisor.restart(flakyDef.manifest.plugin_uuid, { release_quarantine: true }),
  ]);
  assert.equal(plain.status, 'failed');
  assert.equal(released.status, 'running', 'explicit release_quarantine: true was not swallowed by concurrent plain restart');
});

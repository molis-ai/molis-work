import { ISOLATED_HOST_IDS } from "./fixtures/isolated-host.js";
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import type { AgentRelease } from '@molis-ai/molis-work-app-local-host';
import { effectsFromContract } from '@molis-ai/molis-work-plugin-sdk';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionPolicy } from '@molis-ai/molis-work-contracts/platform/actions';
import { PluginRuntime, SqlitePluginPrivateStorage, SqlitePluginRuntimeRepository } from '@molis-ai/molis-work-plugin-runtime';
import type { PluginDefinition, PluginPackageBundle, PluginProjectStatements } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxPluginContract } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { LocalProjectDatabase } from '@molis-ai/molis-work-app-local-host';
import { seedDemoBoard, DEMO_PROJECT_ID, runningPluginDirectory } from '@molis-ai/molis-work-app-local-host';
import { acquireUpgradedHomeOwner, HomeConsentLedger, MolisWorkLocalHost, openHomePluginStore, PLUGIN_INSTALL_PERMISSIONS, projectedPermissionDeclarations, PluginInstallService, SandboxPackageStore, molisWorkHostProjectReference, pluginControlActions, pluginInstallActions, readMcpToolPreference, releaseProjectPlugins } from '@molis-ai/molis-work-app-local-host';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import type { ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { projectInstallation } from './fixtures/signed-package-host.js';
import { ensureInstalledPlugins, releaseInstalledPlugins } from '../apps/local-host/dist/installed-plugin-host.js';
import { sandboxedPluginDefinition } from '../apps/local-host/dist/installed-plugin-sandbox-definition.js';
import { exposedActionId } from '../apps/local-host/dist/installed-plugin-exposed-actions.js';
import { studioStorage } from '../apps/local-host/dist/installed-release-shape.js';
import { scheduleServiceFor, withConnectorConnections } from '@molis-ai/molis-work-app-local-host';
import { FEED_PLUGIN_ID } from '@molis-ai/molis-work-plugin-feed';
import { SCHEDULE_OPERATION_WAKEUP, SCHEDULE_PLUGIN_ID } from '@molis-ai/molis-work-plugin-schedule';
import { pluginBindingScope } from '@molis-ai/molis-work-service-connector-host';
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from './fixtures/plugin-callers.js';
import { agentDefinitionsFor } from '../apps/local-host/dist/agent-definitions/agent-definitions.js';
import { builtinRegistrations } from '../apps/local-host/dist/agent-definitions/builtin-agents.js';
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from './fixtures/sandbox-package.js';
import { packagedStudioRelease } from './fixtures/studio-package.js';
import { openTestHome } from './fixtures/test-home.js';

const mac = { skip: process.platform !== 'darwin', timeout: 30_000 };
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

test('BSH-03 S-59 a real installed project SQL child exits before the Host releases the Home lease', { timeout: 20_000 }, async t => {
  const permissions = ['storage:private', 'fixture:read', 'fixture:write'], pluginId = '9489aff2-5da9-49fa-b5c4-049067dc11ca';
  const capture: { statements?: PluginProjectStatements } = {};
  const definition: PluginDefinition = { execution: 'sandbox', manifest: {
    plugin_uuid: pluginId, version: '1.0.0', name: 'Statement fixture', kind: 'app',
    publisher: { publisher_id: 'fixture', signature: 'statement-fixture' }, entrypoints: [{ deployment: 'local', entrypoint: './index.mjs' }],
    permissions: permissions.map(permission => ({ permission, reason: 'Read fixture data' })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    databases: { project: { store_name: 'fixture', version: 1, read_permission: 'fixture:read', write_permission: 'fixture:write',
      schema: 'CREATE TABLE fixture_rows (id TEXT PRIMARY KEY);' } },
    upgrade_compatibility: { compatible_from_versions: ['1.0.0'], migratable_from_versions: [] },
  }, async start(context) { capture.statements = context.services?.project_statements; return { kind: 'app' }; } };
  const home = await openTestHome(t);
  const project = await home.createProject('Close with a native child');
  const installed = await home.host.withProject(project.reference, ({ store }) =>
    ensureInstalledPlugins({ store, projectId: project.project_id, homeDirectory: home.home, actorId: LOCAL_PERSON_ACTOR_ID }));
  // The project's platform also runs its built-in plugins (47-1 B); the report names this fixture among them.
  assert.ok((await installed.platform.start([{ definition, trust: { level: 'unsigned' }, grants: permissions }])).running.includes(pluginId));
  assert.ok(capture.statements);

  const spawned: { child?: ChildProcess } = {};
  const prototype = ChildProcess.prototype as ChildProcess & { spawn(options: { args: readonly string[] }): void };
  const spawnChild = prototype.spawn;
  t.mock.method(prototype, 'spawn', function(this: ChildProcess, options: { args: readonly string[] }) {
    const started = Reflect.apply(spawnChild, this, [options]);
    if (!options.args.some(arg => arg.endsWith('/project-statement-worker.js'))) return started;
    spawned.child = this;
    const send = this.send;
    t.mock.method(this, 'send', function(this: ChildProcess, ...args: Parameters<ChildProcess['send']>) {
      const request = args[0] as { op?: string; limits?: { rssMb: number } };
      // This fixture observes shutdown ordering, independent of the SQL startup RSS cap.
      if (request?.op === 'open') args[0] = { ...request, limits: { ...request.limits, rssMb: 512 } };
      return Reflect.apply(send, this, args);
    });
    return started;
  });
  assert.deepEqual(await capture.statements.get('SELECT 1 AS live', [], { bytes: 100 }, t.signal), { live: 1 });
  const child = spawned.child, pid = child?.pid;
  assert.ok(child && pid);
  const exit = once(child, 'close'), stopping = Promise.withResolvers<void>(), kill = ChildProcess.prototype.kill;
  t.mock.method(child, 'kill', function(this: ChildProcess, signal?: NodeJS.Signals | number) {
    if (signal === 'SIGKILL') { stopping.resolve(); return true; }
    return Reflect.apply(kill, this, [signal]);
  });
  await home.close();
  const closing = home.host.close();
  try {
    await Promise.race([stopping.promise, closing.then(() => assert.fail('Host closed before signalling the SQL child'))]);
    const closedEarly = await Promise.race([closing.then(() => true), sleep(100, false)]);
    assert.equal(process.kill(pid, 0), true);
    assert.throws(() => acquireUpgradedHomeOwner(home.home).release(), { code: 'storage.owner.busy' });
    assert.equal(closedEarly, false);
  } finally {
    Reflect.apply(kill, child, ['SIGKILL']);
    await exit;
    await closing;
  }
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  acquireUpgradedHomeOwner(home.home).release();
});

/** `neverInstalled`: the Runtime has no row for the plugin yet, as for a plugin that is published but has never been installed.
 * `fixedPluginId`: the generated plugin id to use instead of a random one, so a test can control where it sorts. */
/**
 * A board opened without a Host: its installed plugins and the project's own platform they run on (opened with them, 47-1 B) are both
 * released, or the project's built-in plugins (Schedule's reconcile job) keep the test process alive.
 */
async function releaseBoard(store: LocalProjectDatabase, projectId: string) {
  try { await releaseInstalledPlugins(store, projectId); } finally { await releaseProjectPlugins(store, projectId); }
}

/** The effects a fixture release's bundle is built with (the old studio's `buildManifest`, which these fixtures still need). */
const buildManifest = (contract: SandboxPluginContract) => ({ version: 1 as const, pluginId: contract.pluginId, revision: contract.revision, effects: effectsFromContract(contract) });

async function publishedFixture(home: string, name: string, lookup = false, secretRefs: string[] = [], neverInstalled = false, fixedPluginId?: string,
  at?: { databasePath: string; projectId: string }) {
  const databasePath = at?.databasePath ?? join(home, name + '.sqlite'), projectId = at?.projectId ?? DEMO_PROJECT_ID;
  if (!at) seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath), storage = studioStorage(store.db, projectId);
  const buildId = randomUUID(), pluginId = fixedPluginId ?? buildId;
  const contract: SandboxPluginContract = { version: 1, pluginId, revision: 'one', entities: [], pages: [], acceptance: [], operations: [
    { id: 'save', kind: 'command', effect: 'local_write', input: { type: 'object', required: ['value'], properties: { value: { type: 'string' } } }, output: { type: 'string' }, effects: { storage: ['write'] }, errors: [], examples: [{ input: { value: 'value' }, output: 'value' }] },
    { id: 'read', kind: 'query', input: { type: 'null' }, output: { type: 'string' }, effects: { storage: ['read'] }, errors: [], examples: [{ input: null, output: 'empty' }] },
    { id: 'schedule', kind: 'command', effect: 'local_write', input: { type: 'string' }, output: { type: 'string' }, effects: { capabilities: ['schedules.add'] }, errors: [], examples: [{ input: '2026-09-28T01:00:00Z', output: 'id' }] },
  ] };
  if (secretRefs.length) contract.operations.push({ id: 'fetch', kind: 'command', effect: 'local_write', input: { type: 'null' }, output: { type: 'string' },
    effects: { networkDomains: ['api.example.test'], secretRefs }, errors: [], examples: [{ input: null, output: 'fetched' }] });
  if (lookup) contract.operations.push({ id: 'lookup', kind: 'command', effect: 'local_write', input: { type: 'null' }, output: { type: 'string' },
    effects: { capabilities: ['fixture.lookup'], storage: ['write'] }, errors: [], examples: [{ input: null, output: 'looked up' }] });
  const bundlePath = join(home, name + '.mjs');
  // The code implements exactly the operations its contract names (the sandbox refuses any other set), so a version that adds `fetch` brings it.
  const write = (value: Pick<AgentRelease, 'bundlePath' | 'design'>) => writeFileSync(value.bundlePath, `export const operations={save:async(input,sdk)=>{await sdk.storage.set('value',input.value);return input.value},read:async(_,sdk)=>await sdk.storage.get('value')??'empty',schedule:async(at,sdk)=>(await sdk.capability.call('schedules.add',{operation:'save',at,input:{value:'scheduled'},inbox:false})).scheduleId${value.design.contract.operations.some(operation => operation.id === 'fetch') ? ",fetch:async()=>'fetched'" : ''}${lookup ? ",lookup:async(_,sdk)=>{const value=await sdk.capability.call('fixture.lookup',null);await sdk.storage.set('value',value);return value}" : ''}};`);
  const raw: AgentRelease = { buildId, pluginId, version: 1, directory: home, bundlePath, packagePath: home,
    prompts: [{ id: 'summary', title: 'Summary', purpose: 'Summarize notes', body: 'Shipped instruction' }],
    design: { id: 'one', catalog: 'actions/1', title: 'Installed fixture', description: 'Fixture', rationale: 'Fixture', journey: [], contract, parts: [], acceptance: [] },
    nodes: [], manifest: buildManifest(contract), permissions: {}, publishedAt: new Date().toISOString() };
  write(raw);
  // What the studio publishes and an installation runs: the release's signed package, kept in the Home under a pinned publisher (PG-083).
  const publisher = newPublisher(), release = packagedStudioRelease(home, raw, publisher);
  /**
   * Another version of the same plugin by the same publisher; `change` edits what it is made from. It upgrades (and reads the data of) every
   * version before it unless `upgradesFrom` says otherwise, and `code` stands in for its entrypoint (a package is what it was signed as: a
   * version that cannot start is a package of its own, never a file changed afterwards).
   */
  const next = (version: number, change: (value: AgentRelease) => void = () => undefined, options: { upgradesFrom?: readonly number[]; code?: string } = {}) => {
    const value: AgentRelease = structuredClone({ ...raw, version, bundlePath: join(home, name + '-v' + version + '.mjs') }); change(value); write(value);
    if (options.code !== undefined) writeFileSync(value.bundlePath, options.code);
    return packagedStudioRelease(home, value, publisher, { upgradesFrom: options.upgradesFrom ?? Array.from({ length: version - 1 }, (_, index) => index + 1) });
  };
  storage.set('plugin-builder:agent-studio:approved:' + pluginId, JSON.stringify(release.permissions));
  // The installation is kept in the Home's one install table; with no catalog for this project, every row there is installed here.
  const install = withInstalls(home, (rows, db) => {
    const runtime = new PluginRuntime(rows, undefined, { hostIds: ISOLATED_HOST_IDS, permissionDeclarations: projectedPermissionDeclarations });
    // The person switched on what the operations use (BL-701): the platform capabilities.
    const installed = runtime.install({ trust: release.packaged!.trust, definition: sandboxedPluginDefinition(release, release.permissions, release.packaged!.manifest), deployment: 'local',
      grants: ['storage:private', 'capabilities:call', ...(secretRefs.length ? ['network:request', 'secret:use'] : [])] }).install;
    if (neverInstalled) db.prepare('DELETE FROM plugin_runtime_installs WHERE install_id = ?').run(installed.install_id);
    return installed;
  });
  store.close();
  return { databasePath, projectId, catalogued: at !== undefined, release, raw, publisher, next, install, ref: molisWorkHostProjectReference({ databasePath, projectId }) };
}

/**
 * The same published package in a project the Home's catalog holds, as one of its members. Batch 109-3 (user decision 2026-11-28): the Home's
 * install row keeps only installs, upgrades and uninstalls; a person's 「停用」 in a project is kept in that partition's `partition_plugins`
 * row, so a case about it holding after a Host restart needs a catalogued project and the person's own door.
 */
async function cataloguedFixture(home: string, name: string) {
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: name, actor_id: 'test-user' }));
  const fixture = await publishedFixture(home, name, false, [], false, undefined, { databasePath: project.database_path, projectId: project.project_id });
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.setProjectPlugin(project.project_id, 'test-user', { plugin_id: fixture.release.pluginId, enabled: true,
      expected_revision: catalog.projectPluginMembershipWithRevision(project.project_id).revision });
  });
  return fixture;
}

test('Host discovery and invocation refresh generated cost without rewriting installed identity or running its capabilities', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-public-policy-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', true);
  const reader = callerPlugin('costreader', 'project');
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", pluginFixtures: { project: [reader.definition] } }), client = host.actionClient(fixture.ref);
  let dispose = () => {}, calls = 0;
  const register = (cost: ActionExecutionPolicy['cost'], version = 1) => {
    dispose();
    const definition: ActionDefinition = { capability_id: 'fixture.lookup', version, operation: 'query', action: { title: 'Lookup', description: 'Fixture', kind: 'query', effect: "read", scope: 'project',
      audiences: ['plugin'], permissions: [], subject_kinds: [], execution: { cost }, input_schema: { type: 'null' }, output_schema: { type: 'string' } } };
    dispose = host.actionRegistry(fixture.ref).registerProvider({ provider: { provider_id: 'fixture', title: 'Fixture', kind: 'system', project_id: DEMO_PROJECT_ID }, definitions: [definition],
      handlers: [{ ...definition, handle: () => { calls++; return 'looked up'; } }] });
  };
  const action = (id: string, version = 1) => ({ capability_id: exposedActionId(fixture.release, id), version, provider_id: 'plugin:' + fixture.release.pluginId });
  try {
    register('none');
    assert.equal((await client.discover(caller)).find(view => view.capability_id === action('lookup').capability_id)!.action.execution?.cost, 'none');
    register('metered', 2);
    // A plugin discovers as the caller the Host issued its session; the other audiences are the person's own call context.
    const probe = registerProbe(host.actionRegistry(fixture.ref), 'project');
    await startProjectPlugins(host, fixture.ref);
    const asPlugin = callAs(await issuedCaller(probe, reader, DEMO_PROJECT_ID), []);
    for (const audience of ['user', 'agent', 'mcp', 'workflow', 'plugin'] as const) {
      const views = await client.discover(audience === 'plugin' ? asPlugin : { ...caller, audience });
      assert.equal(views.find(view => view.capability_id === action('lookup').capability_id)!.action.execution?.cost, 'metered');
      assert.equal(views.find(view => view.capability_id === action('read').capability_id)!.action.execution?.cost, 'none');
    }
    assert.equal(calls, 0, 'discovery never calls the dependency');
    assert.equal(await client.invoke(caller, action('lookup'), null), 'looked up');
    assert.equal(await client.invoke(caller, action('read'), null), 'looked up');
    assert.equal(calls, 1);
    register('none', 3);
    // Invoke without a preceding discovery also refreshes the public declaration.
    assert.equal(await client.invoke(caller, action('lookup'), null), 'looked up');
    const installed = await (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, projectId: DEMO_PROJECT_ID, homeDirectory: home,
      actions: { registry: host.actionRegistry(fixture.ref), client, project_id: DEMO_PROJECT_ID } }));
    assert.equal((await installed.catalog()).find(entry => entry.id === action('lookup').capability_id)!.execution.cost, 'none');
    assert.equal(installed.records()[0]!.manifest_digest, fixture.install.manifest_digest);
    assert.equal(installed.records()[0]!.install_id, fixture.install.install_id);
    const next = fixture.next(2);
    await installed.lifecycle('upgrade', next);
    // A newer package of the same plugin answers under the same action: the installation is the same one, its package the new one.
    assert.equal(await client.invoke(caller, action('lookup'), null), 'looked up');
    assert.equal(installed.records()[0]!.install_id, fixture.install.install_id);
    assert.equal(installed.records()[0]!.version, '2.0.0');
    assert.notEqual(installed.records()[0]!.manifest_digest, fixture.install.manifest_digest);
    await installed.lifecycle('disable', next);
    assert.equal((await installed.catalog()).some(entry => entry.id.startsWith('generated.')), false);
    await installed.lifecycle('enable', next);
    dispose();
    assert.equal((await client.discover(caller)).find(view => view.capability_id === action('lookup').capability_id)!.action.execution?.cost, 'unknown');
    await assert.rejects(client.invoke(caller, action('lookup'), null));
    assert.equal(await client.invoke(caller, action('read'), null), 'looked up', 'missing dependency cannot change committed local data');
  } finally { dispose(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an in-flight catalog inspection cannot restore generated registrations after the installation owner closes', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-catalog-close-')), fixture = await publishedFixture(home, 'project');
  const store = new LocalProjectDatabase(fixture.databasePath), service = new ActionService();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let hold = false;
  try {
    const installed = await ensureInstalledPlugins({ store, projectId: DEMO_PROJECT_ID, homeDirectory: home, actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID,
      inspect: async caller => { const snapshot = service.inspect(caller); if (hold) { entered.resolve(); await release.promise; } return snapshot; } } });
    hold = true;
    const pending = installed.catalog(); await entered.promise;
    await installed.close(); release.resolve();
    assert.deepEqual(await pending, []);
    // The project's built-in plugins keep their actions on the platform they share (47-1 B); no generated one comes back.
    assert.deepEqual(service.discover(caller).filter(view => view.capability_id.startsWith('generated.')), []);
  } finally { release.resolve(); await releaseBoard(store, DEMO_PROJECT_ID); store.close(); await rm(home, { recursive: true, force: true }); }
});

for (const installation of ['retained', 'lifecycle'] as const) {
test(`QEA-81 SYS-15-S1 Host restores ${installation} installed actions and scheduled operations, retains data across restart and leaves authoring untouched`, mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-headless-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, [], installation === 'lifecycle'), { release, ref } = fixture;
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const action = (operation: string) => ({ capability_id: exposedActionId(release, operation), version: 1, provider_id: 'plugin:' + release.pluginId });
  try {
    if (installation === 'lifecycle') {
      const installed = await (await openedByHost(host, ref)).withProject(ref, runtime => ensureInstalledPlugins({ store: runtime.store, projectId: DEMO_PROJECT_ID, homeDirectory: home,
        actions: { registry: host.actionRegistry(ref), client: host.actionClient(ref), project_id: DEMO_PROJECT_ID } }));
      await installed.lifecycle('install', release, { consent: true });
      const record = installed.records()[0]!;
      assert.equal(record.publisher_trust, 'pinned', 'PBU-47-9 a plugin the studio made is installed from its signed package, under the publisher the person pinned');
      assert.ok(record.grants.includes('capabilities:call'), 'installing granted scheduling with the rest');
    }
    await host.inspectActions(caller, ref);
    const client = host.actionClient(ref), discovered = await client.discover(caller);
    assert.equal(discovered.filter(view => view.capability_id.startsWith('generated.')).length, 3);
    const privateValues = () => host.withProject(ref, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(fixture.install.install_id));
    const beforeRead = await privateValues();
    assert.equal(await client.invoke(caller, action('read'), null), 'empty', 'null reaches the declared contract unchanged');
    assert.deepEqual(await privateValues(), beforeRead, 'SYS-15-S1 a sandbox query never persists an unchanged private snapshot');
    assert.equal(await client.invoke(caller, action('save'), { value: 'original data' }), 'original data');
    const at = Date.now() + 1500;
    await client.invoke(caller, action('schedule'), new Date(at).toISOString());
    await host.close();
    assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.state), 'installed', 'normal Host close preserves enabled intent');
    host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
    await host.inspectActions(caller, ref);
    assert.equal(await host.actionClient(ref).invoke(caller, action('read'), null), 'original data');
    await host.withProject(ref, async runtime => {
      const clock = scheduleServiceFor(runtime.store.db);
      // Demo Feed sources are manual: without an enabled auto-pull source, Feed leaves no enabled wakeup on the clock.
      const feedJobs = clock.list(FEED_PLUGIN_ID).filter(job => job.capability_id === 'feed.sources.wake' && job.enabled);
      const own = clock.list(SCHEDULE_PLUGIN_ID).filter(job => job.capability_id === SCHEDULE_OPERATION_WAKEUP);
      assert.equal(own.length, 1, JSON.stringify(clock.list()));
      assert.equal(feedJobs.length, 0, JSON.stringify(clock.list()));
      const tickAt = new Date(at + 1000);
      // RAC-1170: the tick reaches this test's own one-shot task, which is due and enabled at that moment; its operation's side
      // effect is the `read` answering 'scheduled' below, and the tick marks its last_wakeup done.
      assert.equal(own[0]!.enabled, true, JSON.stringify(clock.list()));
      assert.ok(Date.parse(own[0]!.next_due_at) <= tickAt.getTime(), JSON.stringify(clock.list()));
      // RAC-1171: the receipt counts every due task of the whole project clock (here only this one-shot operation).
      const due = clock.list().filter(job => job.enabled && Date.parse(job.next_due_at) <= tickAt.getTime());
      assert.deepEqual(due.map(job => job.job_id), [own[0]!.job_id], JSON.stringify(clock.list()));
      assert.deepEqual(await clock.tick(tickAt), { invoked: 1, failed: 0, skipped: 0 }, JSON.stringify(clock.list()));
      assert.equal(clock.get(own[0]!.job_id)?.last_wakeup?.status, 'ok');
      assert.deepEqual(clock.list().filter(job => job.enabled).map(job => [job.plugin_id, job.capability_id]), []);
      assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.manifest_digest), fixture.install.manifest_digest, 'no same-version manifest rewrite');
    });
    assert.equal(await host.actionClient(ref).invoke(caller, action('read'), null), 'scheduled');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
}

// SECURITY-INVARIANTS S-task-grant-subjects ⑩: what the person let a project installation's background tasks read goes with that installation when it
// is uninstalled there (the installed-plugin lifecycle's `forget`), and only that: the same installation's tasks in another project, and
// another installation's tasks here, keep theirs. The grants are written as an earlier `agent.task_grants.set` left them (setup only).
test("S-task-grant-subjects uninstalling a plugin from a project takes its tasks' grants there with it, and leaves another project's and another installation's", mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-task-grants-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  try {
    const installed = await (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, projectId: DEMO_PROJECT_ID, homeDirectory: home,
      actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: DEMO_PROJECT_ID } }));
    const install = fixture.install.install_id;
    const grant = (project_id: string, install_id: string) => ({ client_id: `agent:task:${project_id}:${install_id}:daily`, project_id, capability_id: 'fixture.read',
      version: 1, provider_id: 'fixture', permissions: [], enabled: true, generation: randomUUID() });
    const kept = [grant('project-elsewhere', install), grant(DEMO_PROJECT_ID, 'plugin-install-another')];
    await mkdir(join(home, 'config'), { recursive: true });
    await writeFile(join(home, 'config', 'mcp-tools.json'), `${JSON.stringify({ version: 1, action_grants: [grant(DEMO_PROJECT_ID, install), ...kept] }, null, 2)}\n`);
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.deepEqual((await readMcpToolPreference(home)).action_grants.map(row => row.client_id).sort(), kept.map(row => row.client_id).sort(),
      'kept data or not, what its tasks in this project could read goes with it');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test('explicitly disabled installations stay disabled after Host restart and only an explicit enable restores discovery', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-disabled-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture), here = rig.caller;
  try {
    await rig.control();
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const promptState = () => { const source = registry.prompt(key).source; return source.kind === 'plugin' ? source.state : undefined; };
    assert.equal(promptState(), 'enabled');
    registry.save(key, 'Edited instruction', null, 'person');
    await rig.switchOff();
    assert.equal(promptState(), 'disabled');
    assert.deepEqual(await rig.switchedOff(), [fixture.release.pluginId], "the person's 停用 is kept in the partition's member row");
    assert.equal(withInstalls(home, rows => rows.get(fixture.install.install_id)?.state), 'installed', "the Home's install row is not touched");
    await rig.host.close(); rig.reopen();
    assert.equal((await rig.host.actionClient(fixture.ref).discover(here)).some(view => view.capability_id.startsWith('generated.')), false);
    const restored = await rig.control(); assert.equal(restored.installations()[0]?.state, 'disabled');
    assert.equal(registry.prompt(key).effective, 'user');
    assert.equal(promptState(), 'disabled');
    await rig.switchOn();
    assert.equal(promptState(), 'enabled');
    assert.deepEqual(await rig.switchedOff(), []);
    assert.equal(await rig.generated(), 3);
    const action = (operation: string) => ({ capability_id: exposedActionId(fixture.release, operation), version: 1, provider_id: 'plugin:' + fixture.release.pluginId });
    await rig.host.actionClient(fixture.ref).invoke(here, action('save'), { value: 'kept across reinstall' });
    await restored.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.equal(registry.hasPrompt(fixture.release.pluginId, 'summary'), false);
    assert.equal(await rig.generated(), 0);
    await restored.lifecycle('install', fixture.release, { consent: true });
    assert.equal(registry.prompt(key).effective, 'user');
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(here, action('read'), null), 'kept across reinstall');
    await restored.lifecycle('uninstall', fixture.release, { keepData: false });
    await restored.lifecycle('install', fixture.release, { consent: true });
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(here, action('read'), null), 'empty', 'deleting data removes the actual private values before reinstallation');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a missing package or approval is reported without borrowing another installation or granting what the package declares', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-recovery-'));
  const first = await publishedFixture(home, 'first'), second = await publishedFixture(home, 'second');
  const stores = [first, second].map(fixture => new LocalProjectDatabase(fixture.databasePath));
  try {
    const raw = studioStorage(stores[0]!.db, DEMO_PROJECT_ID);
    raw.delete('plugin-builder:agent-studio:approved:' + first.release.pluginId);
    const [one, two] = await Promise.all(stores.map(store => ensureInstalledPlugins({ store, projectId: DEMO_PROJECT_ID, homeDirectory: home })));
    assert.match(one.recoveryErrors.get(first.release.pluginId) ?? '', /批准记录/);
    assert.equal(one.installations()[0]?.state, 'failed');
    const context = { ...caller, project_id: DEMO_PROJECT_ID };
    assert.equal((await one.actions.client.discover(context)).some(view => view.capability_id.startsWith('generated.')), false);
    assert.equal((await two.actions.client.discover(context)).filter(view => view.capability_id.startsWith('generated.')).length, 3);
    await assert.rejects(one.lifecycle('enable', first.release), /批准记录/);
    await one.lifecycle('uninstall', first.release, { keepData: true });
    // Neither library is in a catalog, so both see every row of the Home's one install table (batch 109-3): the other fixture's installation stays.
    assert.deepEqual(one.records().filter(record => record.plugin_id === first.release.pluginId), [], 'a cold installation with no approval can still be explicitly removed');
    await one.lifecycle('install', first.release, { consent: true });
    assert.equal((await one.actions.client.discover(context)).filter(view => view.capability_id.startsWith('generated.')).length, 3, 'new consent repairs a missing approval without borrowing another installation');
    await releaseInstalledPlugins(stores[1]!, DEMO_PROJECT_ID);
    // The packages the Home kept are gone, this installation's among them: nothing else stands in for it, the studio's own record least of all.
    await rm(join(home, 'plugin-packages'), { recursive: true, force: true });
    const missing = await ensureInstalledPlugins({ store: stores[1]!, projectId: DEMO_PROJECT_ID, homeDirectory: home });
    assert.ok(missing.recoveryErrors.get(second.release.pluginId), 'the person is told the installation cannot be read back');
    assert.equal(missing.installations()[0]?.state, 'failed');
    assert.equal((await missing.actions.client.discover(context)).some(view => view.capability_id.startsWith('generated.')), false);
  } finally {
    // Both libraries say they are the demo partition of the one Home: its project platform goes only once neither runs installed plugins on it.
    try { for (const store of stores) await releaseInstalledPlugins(store, DEMO_PROJECT_ID); }
    finally { for (const store of stores) { await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); } await rm(home, { recursive: true, force: true }); }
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
  const control = async () => (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store, projectId, homeDirectory: home,
    actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: projectId } }));
  const generated = async () => (await host.actionClient(fixture.ref).discover(here)).filter(view => view.capability_id.startsWith('generated.')).length;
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
  return { control, generated, switchOff, switchOn, switchedOff, caller: here, get host() { return host; }, reopen() { host = open(); return host; } };
}

test('a disabled installation switches versions and stays disabled, before and after a restart, and enable starts the version it is on', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-disabled-upgrade-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  // The Home's install row moves with the version; the person's 「停用」 is the partition's (batch 109-3).
  const stateOnDisk = async () => ({ ...withInstalls(home, rows => { const record = rows.get(fixture.install.install_id); return record && { state: record.state, version: record.version }; }),
    // Read with the Host closed: the catalog is opened on its own.
    off: (await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(fixture.projectId))).includes(fixture.release.pluginId) });
  const rows = (installed: Awaited<ReturnType<typeof rig.control>>) => installed.installations().map(({ state, version }) => ({ state, version }));
  const action = (release: AgentRelease, operation: string) => ({ capability_id: exposedActionId(release, operation), version: release.version, provider_id: 'plugin:' + release.pluginId });
  try {
    const installed = await rig.control();
    await rig.switchOff();
    const v2 = fixture.next(2);
    await installed.lifecycle('upgrade', v2);
    assert.deepEqual(rows(installed), [{ state: 'disabled', version: 2 }], 'the version moved and the plugin is still off');
    assert.equal(await rig.generated(), 0, 'nothing of it is offered while it is off');
    const router = await installed.platform.router().dispatch({ method: 'POST', pathname: '/api/plugins/' + fixture.release.pluginId + '/call', actor_id: 'owner', body: { operation: 'read', input: null } });
    // W3-02-C: the router answers a plugin that is not enabled with the platform's code (it was 404 plugin_not_enabled).
    assert.equal(router?.status, 403, 'and it runs nothing');
    assert.equal((router?.body as { code?: string }).code, 'actions.plugin_disabled');
    await rig.host.close();
    assert.deepEqual(await stateOnDisk(), { state: 'installed', version: '2.0.0', off: true }, 'the record on disk moved and the plugin is still off here');

    rig.reopen();
    const restored = await rig.control();
    assert.deepEqual(rows(restored), [{ state: 'disabled', version: 2 }]);
    assert.equal(await rig.generated(), 0, 'a restart does not bring it back');
    const v3 = fixture.next(3);
    await restored.lifecycle('upgrade', v3);
    assert.deepEqual(rows(restored), [{ state: 'disabled', version: 3 }], 'after a restart the Supervisor knows nothing of it, and the switch still works');
    assert.equal(await rig.generated(), 0);
    await rig.host.close();
    assert.deepEqual(await stateOnDisk(), { state: 'installed', version: '3.0.0', off: true });

    rig.reopen();
    const again = await rig.control();
    assert.deepEqual(rows(again), [{ state: 'disabled', version: 3 }]);
    await rig.switchOn();
    assert.deepEqual(rows(again), [{ state: 'running', version: 3 }], 'enable starts the version the installation is on, whatever release the caller names');
    assert.equal(await rig.generated(), 3);
    assert.equal(await rig.host.actionClient(fixture.ref).invoke(rig.caller, action(v3, 'read'), null), 'empty');
    await again.lifecycle('upgrade', fixture.next(4));
    assert.deepEqual(rows(again), [{ state: 'running', version: 4 }], 'an enabled installation switches as before');
    // PBU-47-9: a signed package is replaced by a newer one and by nothing else; there is no way back to an earlier version.
    await assert.rejects(again.lifecycle('upgrade', v2), { code: 'plugin.upgrade_required' });
    assert.deepEqual(rows(again), [{ state: 'running', version: 4 }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// C-09: an installed package reads its partition's membership through the same read as a shipped plugin. Unknown (no catalog bound) lists and
// starts none of it, so a 「停用」 kept in the catalog cannot be skipped by a Host that has not read it yet; once a catalog is bound, the next
// request into the partition (here the action listing, `refreshPublicActions`) reads it and starts the member.
test('UPP-21 S-partition-isolation a signed package follows the membership read of the shipped plugins: unknown lists and starts none, a bound catalog starts the member and keeps a switched-off one off', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-membership-unknown-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), here = { ...caller, project_id: fixture.projectId };
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: fixture.projectId, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: 'management' as const, conversation_ref: 'installed:unknown', message_ref: 'installed:unknown' } };
  const control = async (host: MolisWorkLocalHost) => (await openedByHost(host, fixture.ref)).withProject(fixture.ref, runtime => ensureInstalledPlugins({ store: runtime.store,
    projectId: fixture.projectId, homeDirectory: home, actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: fixture.projectId } }));
  const listed = (installed: Awaited<ReturnType<typeof control>>) => installed.installations().filter(row => row.pluginId === fixture.release.pluginId).map(row => row.state);
  const generated = async (host: MolisWorkLocalHost) => (await host.actionClient(fixture.ref).discover(here)).filter(view => view.capability_id.startsWith('generated.')).length;
  const read = { capability_id: exposedActionId(fixture.release, 'read'), version: fixture.release.version, provider_id: 'plugin:' + fixture.release.pluginId };
  let host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    assert.deepEqual(listed(await control(host)), [], 'membership cannot be read: the package is not listed here');
    assert.equal(await generated(host), 0, 'and none of its actions is offered');
    await assert.rejects(host.actionClient(fixture.ref).invoke(here, read, null));
    host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    assert.ok(await generated(host) > 0, 'the next request after binding reads the catalog and offers the member\'s actions');
    assert.deepEqual(listed(await control(host)), ['running'], 'a bound catalog lists the member and starts it');
    await host.actionClient(fixture.ref).invoke(person, pluginControlActions.disable, { plugin_id: fixture.release.pluginId });
    await host.close();

    // The person switched it off here: a Host that cannot read membership yet does not bring it back.
    host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    assert.deepEqual(listed(await control(host)), [], 'unknown membership lists nothing of it');
    assert.equal(await generated(host), 0);
    await assert.rejects(host.actionClient(fixture.ref).invoke(here, read, null));
    host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    assert.equal(await generated(host), 0, 'the next request after binding reads the 「停用」: nothing of it is offered');
    assert.deepEqual(listed(await control(host)), ['disabled'], 'the bound catalog reads the 「停用」 and keeps it off');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a version of a disabled installation that uses more is approved as its package declares it: the approval moves with the version', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-disabled-consent-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control();
    await installed.lifecycle('disable', fixture.release);
    // What the person is asked is the install sheet's question (tests/plugin-package-install-preview.test.ts); what reaches here is the confirmed package.
    const wider = fixture.next(2, value => { value.design.contract.operations.push({ id: 'fetch', kind: 'command', effect: 'local_write', input: { type: 'null' }, output: { type: 'string' },
      effects: { networkDomains: ['api.example.test'] }, errors: [], examples: [{ input: null, output: 'fetched' }] }); });
    assert.deepEqual(installed.installations().map(({ state, version, effects }) => ({ state, version, domains: effects.networkDomains ?? [] })), [{ state: 'disabled', version: 1, domains: [] }]);
    await installed.lifecycle('upgrade', wider);
    assert.deepEqual(installed.installations().map(({ state, version, effects }) => ({ state, version, domains: effects.networkDomains })), [{ state: 'disabled', version: 2, domains: ['api.example.test'] }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a quarantined installation is refused a version switch with a reason, before anything is asked of the Supervisor', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-quarantined-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  withInstalls(home, rows => rows.save({ ...fixture.install, state: 'quarantined' }));
  const rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), next = fixture.next(2);
    const snapshot = () => ({ supervisor: installed.platform.supervisor.state(fixture.release.pluginId), installation: installed.platform.runtime.get(fixture.install.install_id) });
    const before = structuredClone(snapshot()), calls = { upgrade: 0, rollback: 0 };
    const upgrade = installed.platform.upgrade.bind(installed.platform), rollback = installed.platform.rollback.bind(installed.platform);
    installed.platform.upgrade = (...args) => { calls.upgrade++; return upgrade(...args); };
    installed.platform.rollback = (...args) => { calls.rollback++; return rollback(...args); };
    await assert.rejects(installed.lifecycle('upgrade', next), /隔离/);
    assert.deepEqual(snapshot(), before, 'a refused upgrade leaves the restored declaration and the installation unchanged');
    assert.deepEqual(calls, { upgrade: 0, rollback: 0 }, 'the refused version switch never reaches the Supervisor');
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', next, { consent: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 2 }], 'uninstalling and installing again is the way out');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that cannot start leaves nothing behind: no secrets, no approval, no crashed record, and it can be tried again', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-install-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, ['weather']), rig = await hostWithProject(home, fixture);
  const secret = { name: 'weather', header: 'X-Api-Key', value: 'k-123' }, approvalKey = 'plugin-builder:agent-studio:approved:' + fixture.release.pluginId;
  try {
    const installed = await rig.control(), pluginId = fixture.release.pluginId;
    await installed.lifecycle('uninstall', fixture.release, { keepData: false });
    const broken = fixture.next(2, undefined, { code: "throw new Error('broken bundle');" });
    await assert.rejects(installed.lifecycle('install', broken, { consent: true, secrets: [secret] }), /安装没有完成/);
    // Secrets are the installation's (batch 109-3): no installation of this plugin, the failed one included, kept what was typed.
    const tried = installed.platform.runtime.list().filter(record => record.plugin_id === pluginId);
    assert.ok(tried.length >= 1, 'the failed install left its uninstalled row');
    for (const record of tried) {
      assert.deepEqual(installed.secrets.list(record.install_id), [], 'the secret from the consent dialog was not kept');
      assert.equal(await installed.secrets.resolve(record.install_id, 'weather'), null);
    }
    assert.equal(installed.storage.get(approvalKey), null, 'no approval for an installation that does not exist');
    assert.deepEqual(installed.records(), [], 'no crashed record blocks the next install');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    await assert.rejects(installed.lifecycle('enable', fixture.release), /还没有安装/);

    await assert.rejects(installed.lifecycle('install', fixture.release, { consent: true, secrets: [{ ...secret, name: 'other' }] }), /没有声明/);
    assert.deepEqual(installed.records(), [], 'a secret the release never named is refused before anything is installed');

    await installed.lifecycle('install', fixture.release, { consent: true, secrets: [secret] });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 1 }]);
    const finished = installed.records().find(record => record.plugin_id === pluginId)!.install_id;
    assert.deepEqual(installed.secrets.list(finished), [{ name: 'weather', header: 'X-Api-Key' }], 'a finished install keeps what the person typed');
    assert.deepEqual(await installed.secrets.resolve(finished, 'weather'), { header: 'X-Api-Key', value: 'k-123' });
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a reinstall that cannot read the data an uninstall kept is refused until the person agrees to drop it, and a failed one gives the data back', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-discard-kept-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = (release: AgentRelease, operation: string) => ({ capability_id: exposedActionId(release, operation), version: release.version, provider_id: 'plugin:' + release.pluginId });
  const kept = () => rig.host.withProject(fixture.ref, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(fixture.install.install_id).length);
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref);
    await client.invoke(caller, action(fixture.release, 'save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const v3 = fixture.next(3, undefined, { upgradesFrom: [] });   // v3 does not say it reads the data of any earlier version
    assert.ok(await kept() > 0);
    await assert.rejects(installed.lifecycle('install', v3, { consent: true }), (error: { code?: string; message: string }) => error.code === 'plugin.kept_data_incompatible' && /放弃/.test(error.message));
    await assert.rejects(installed.lifecycle('install', v3, { consent: true, discardKeptData: false }), (error: { code?: string }) => error.code === 'plugin.kept_data_incompatible');
    assert.deepEqual(installed.records(), [], 'a refused install changes nothing');
    assert.ok(await kept() > 0, 'and the data is still there');

    const broken = fixture.next(4, undefined, { upgradesFrom: [], code: "throw new Error('broken bundle');" });
    await assert.rejects(installed.lifecycle('install', broken, { consent: true, discardKeptData: true }), /安装没有完成/);
    assert.deepEqual(installed.records(), []);
    assert.ok(await kept() > 0, 'an install that fails after the person agreed does not cost them the data');

    await installed.lifecycle('install', v3, { consent: true, discardKeptData: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 3 }]);
    assert.equal(await client.invoke(caller, action(v3, 'read'), null), 'empty', 'the new version starts fresh');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails over kept data puts the uninstalled record back exactly as it was, so the next install is still asked', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-over-kept-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = (release: AgentRelease, operation: string) => ({ capability_id: exposedActionId(release, operation), version: release.version, provider_id: 'plugin:' + release.pluginId });
  const broken = "throw new Error('broken bundle');";
  const rows = () => rig.host.withProject(fixture.ref, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(fixture.install.install_id));
  const row = (installed: Awaited<ReturnType<typeof rig.control>>) => installed.platform.runtime.get(fixture.install.install_id);
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref);
    await client.invoke(caller, action(fixture.release, 'save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const before = row(installed), data = await rows();
    assert.ok(before.state === 'uninstalled' && before.retain_private_data && data.length > 0);

    // The person agreed to drop the old data and the install then failed: the record is the one the question was asked about.
    const v3 = fixture.next(3, undefined, { upgradesFrom: [], code: broken });   // reads no earlier version's data, and cannot start
    // B47-K4: a synchronous files-owner refusal also leaves the original row, generation and private values intact.
    const fileRoot = join(partitionRoot(home, fixture.ref.project_id), 'plugin-files');
    await mkdir(fileRoot, {recursive: true});
    const root = join(fileRoot, before.install_id), outside = await mkdtemp(join(home, 'unrelated-'));
    await symlink(outside, root);
    await assert.rejects(installed.lifecycle('install', v3, { consent: true, discardKeptData: true }), {code: 'actions.forbidden'});
    assert.deepEqual(row(installed), before);
    assert.deepEqual(await rows(), data);
    await rm(root);
    await assert.rejects(installed.lifecycle('install', v3, { consent: true, discardKeptData: true }), /安装没有完成/);
    assert.deepEqual(row(installed), before, 'same version, digest, installation generation and kept-data flag');
    assert.deepEqual(await rows(), data, 'and the same data');
    assert.deepEqual(installed.records(), []);
    await assert.rejects(installed.lifecycle('install', v3, { consent: true }), (error: { code?: string }) => error.code === 'plugin.kept_data_incompatible', 'a plain retry is asked again, not let through');

    // The same for an install that is allowed over the data: it fails, and the record and the data stay what the uninstall left.
    const v2 = fixture.next(2);   // v2 names v1 as a version it upgrades, so it declares it can read v1's data
    const start = installed.platform.start;
    installed.platform.start = async () => {
      await rig.host.withProject(fixture.ref, runtime => runtime.store.db.prepare('INSERT INTO plugin_private_values (install_id, item_key, item_value) VALUES (?, ?, ?)').run(fixture.install.install_id, 'stray', 'written by the attempt'));
      throw new Error('start failed');
    };
    await assert.rejects(installed.lifecycle('install', v2, { consent: true }), /start failed/);
    installed.platform.start = start;
    assert.deepEqual(row(installed), before);
    assert.deepEqual(await rows(), data, 'what the failed attempt wrote is not added to the kept data');
    await assert.rejects(installed.lifecycle('install', fixture.next(4, undefined, { code: broken }), { consent: true }), /安装没有完成/);
    assert.deepEqual(row(installed), before);

    await installed.lifecycle('install', v2, { consent: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 2 }]);
    assert.equal(await client.invoke(caller, action(v2, 'read'), null), 'old data', 'the data the person kept is still there for the version that can read it');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('when taking back a failed install fails too, the person is told about both', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-cleanup-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, abandon = runtime.abandonInstall.bind(runtime), start = installed.platform.start;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    installed.platform.start = async () => { throw new Error('start failed'); };
    runtime.abandonInstall = async () => { throw new Error('stop failed'); };
    await assert.rejects(installed.lifecycle('install', fixture.release, { consent: true }), (error: Error & { errors?: Error[] }) =>
      /start failed/.test(error.message) && /stop failed/.test(error.message) && error.errors?.length === 2 && (error.cause as Error).message === 'start failed');
    runtime.abandonInstall = abandon; installed.platform.start = start;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 1 }]);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails after another install replaced it leaves that install alone: its data, secrets, approval, actions and running code', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-replaced-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, ['weather']), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => ({ capability_id: exposedActionId(fixture.release, operation), version: 1, provider_id: 'plugin:' + fixture.release.pluginId });
  const secret = { name: 'weather', header: 'X-Api-Key', value: 'k-123' }, approvalKey = 'plugin-builder:agent-studio:approved:' + fixture.release.pluginId;
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), pluginId = fixture.release.pluginId, installId = fixture.install.install_id;
    await client.invoke(caller, action('save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    const earlier = installed.platform.runtime.get(installId);

    // The first install waits in start; while it waits the person uninstalls it and installs again, and that install finishes.
    const start = installed.platform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let attempts = 0;
    installed.platform.start = async (...args: Parameters<typeof start>) => {
      if (attempts++) return start.apply(installed.platform, args);
      entered.resolve(); await gate.promise; throw new Error('start failed');
    };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true, secrets: [secret] });
    await client.invoke(caller, action('save'), { value: 'newer data' });
    const replacing = installed.platform.runtime.get(installId);
    assert.equal(replacing.state, 'running');
    assert.notEqual(replacing.installation_generation, earlier.installation_generation, 'the second install is a new installation');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError), 'the first install fails with its own reason: it had nothing of its own left to undo');
    assert.deepEqual(installed.platform.runtime.get(installId), replacing, 'the row is still the second install\'s');
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 1 }]);
    assert.equal(await client.invoke(caller, action('read'), null), 'newer data', 'the first install did not put the old data back over it');
    assert.deepEqual(installed.secrets.list(installId), [{ name: 'weather', header: 'X-Api-Key' }], 'nor remove its secrets');
    assert.deepEqual(await installed.secrets.resolve(installId, 'weather'), { header: 'X-Api-Key', value: 'k-123' });
    assert.notEqual(installed.storage.get(approvalKey), null, 'nor its approval');
    assert.equal(installed.platform.supervisor.state(pluginId)?.status, 'running', 'nor revoke it');
    assert.equal(await client.invoke(caller, action('save'), { value: 'still writable' }), 'still writable');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a first-ever install that fails after the person uninstalled it and installed again leaves that install alone: its data, secrets, approval, actions and running code', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-first-failed-replaced-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, ['weather'], true), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => ({ capability_id: exposedActionId(fixture.release, operation), version: 1, provider_id: 'plugin:' + fixture.release.pluginId });
  const secret = { name: 'weather', header: 'X-Api-Key', value: 'k-123' }, approvalKey = 'plugin-builder:agent-studio:approved:' + fixture.release.pluginId;
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), pluginId = fixture.release.pluginId, installId = fixture.install.install_id;
    assert.equal(installed.platform.runtime.list().find(item => item.install_id === installId), undefined, 'nothing was ever installed: the first install has no uninstalled record to go back to');

    // The first install waits in start; while it waits the person uninstalls it and installs again, and that install finishes.
    const start = installed.platform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let attempts = 0;
    installed.platform.start = async (...args: Parameters<typeof start>) => {
      if (attempts++) return start.apply(installed.platform, args);
      entered.resolve(); await gate.promise; throw new Error('start failed');
    };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    const first = installed.platform.runtime.get(installId);
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    await installed.lifecycle('install', fixture.release, { consent: true, secrets: [secret] });
    await client.invoke(caller, action('save'), { value: 'newer data' });
    const replacing = installed.platform.runtime.get(installId);
    assert.equal(replacing.state, 'running');
    assert.notEqual(replacing.installation_generation, first.installation_generation, 'the second install is a new installation');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError), 'the first install fails with its own reason: it had nothing of its own left to undo');
    assert.deepEqual(installed.platform.runtime.get(installId), replacing, 'the row is still the second install\'s');
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 1 }]);
    assert.equal(await client.invoke(caller, action('read'), null), 'newer data', 'the first install did not delete the data');
    assert.deepEqual(installed.secrets.list(installId), [{ name: 'weather', header: 'X-Api-Key' }], 'nor remove its secrets');
    assert.deepEqual(await installed.secrets.resolve(installId, 'weather'), { header: 'X-Api-Key', value: 'k-123' });
    assert.notEqual(installed.storage.get(approvalKey), null, 'nor its approval');
    assert.equal(installed.platform.supervisor.state(pluginId)?.status, 'running', 'nor revoke it');
    assert.equal(await client.invoke(caller, action('save'), { value: 'still writable' }), 'still writable');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('an install that fails over kept data does not undo the person\'s choice to discard that data while it was starting', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-failed-discarded-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, ['weather']), rig = await hostWithProject(home, fixture);
  const action = (operation: string) => ({ capability_id: exposedActionId(fixture.release, operation), version: 1, provider_id: 'plugin:' + fixture.release.pluginId });
  const rows = () => rig.host.withProject(fixture.ref, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(fixture.install.install_id));
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref), installId = fixture.install.install_id;
    await client.invoke(caller, action('save'), { value: 'old data' });
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.ok((await rows()).length > 0);

    // The install waits in start; while it waits the person uninstalls it and does not keep the data; then the install fails.
    const start = installed.platform.start, entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    installed.platform.start = async () => { entered.resolve(); await gate.promise; throw new Error('start failed'); };
    const failing = installed.lifecycle('install', fixture.release, { consent: true }); failing.catch(() => {});
    await entered.promise;
    await installed.lifecycle('uninstall', fixture.release, { keepData: false });
    const discarded = installed.platform.runtime.get(installId);
    assert.ok(discarded.state === 'uninstalled' && !discarded.retain_private_data);
    assert.deepEqual(await rows(), [], 'the person discarded the data');

    gate.resolve();
    await assert.rejects(failing, (error: Error) => error.message === 'start failed' && !(error instanceof AggregateError));
    installed.platform.start = start;
    assert.deepEqual(installed.platform.runtime.get(installId), discarded, 'the record is the one the person left, not the one before the attempt');
    assert.deepEqual(await rows(), [], 'and the data they discarded did not come back');
    await installed.lifecycle('install', fixture.release, { consent: true });
    assert.equal(await client.invoke(caller, action('read'), null), 'empty', 'a later install starts fresh');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('RAC-609-UNINSTALL-01 after an uninstall the directory loses the real installation and a newer published version can be installed again, with the kept data or without it', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-reinstall-newer-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  const action = (release: AgentRelease, operation: string) => ({ capability_id: exposedActionId(release, operation), version: release.version, provider_id: 'plugin:' + release.pluginId });
  try {
    const installed = await rig.control(), client = rig.host.actionClient(fixture.ref);
    const listed = () => runningPluginDirectory(installed.platform.supervisor).some(entry => entry.plugin_id === fixture.release.pluginId);
    await client.invoke(caller, action(fixture.release, 'save'), { value: 'kept across versions' });
    assert.equal(listed(), true, 'the installed plugin is in the real Host directory before the uninstall');
    await installed.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    assert.equal(listed(), false, 'the next directory read after a retaining Host uninstall has no entry');
    assert.deepEqual(installed.installations(), []);

    const v2 = fixture.next(2);
    await installed.lifecycle('install', v2, { consent: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 2 }]);
    assert.equal(listed(), true, 'the new installation returns to the directory');
    assert.equal(await client.invoke(caller, action(v2, 'read'), null), 'kept across versions', 'the data the uninstall kept is there for the new version');
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).installation_generation !== fixture.install.installation_generation, true, 'it is a new installation');

    await installed.lifecycle('uninstall', v2, { keepData: false });
    assert.equal(installed.platform.runtime.get(fixture.install.install_id).state, 'uninstalled');
    assert.equal(listed(), false, 'dropping private data also leaves no entry on the next directory read');
    const v3 = fixture.next(3);
    await installed.lifecycle('install', v3, { consent: true });
    assert.deepEqual(installed.installations().map(({ state, version }) => ({ state, version })), [{ state: 'running', version: 3 }]);
    assert.equal(listed(), true, 'installing after data deletion returns the fresh installation to the directory');
    assert.equal(await client.invoke(caller, action(v3, 'read'), null), 'empty', 'deleted data stays deleted');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

test('a failing installed plugin is recorded with its own reason at startup, not another plugin\'s', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-restore-error-')), databasePath = join(home, 'project.sqlite'); seedDemoBoard(databasePath);
  let store = new LocalProjectDatabase(databasePath);
  // Installations are kept in the Home's one install table (batch 109-3).
  const installs = openHomePluginStore(home);
  try {
    const storage = studioStorage(store.db, DEMO_PROJECT_ID), runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(installs.db), undefined, { hostIds: ISOLATED_HOST_IDS, permissionDeclarations: projectedPermissionDeclarations });
    const publisher = newPublisher();
    const installIdOf = (buildId: string) => 'plugin-install-' + createHash('sha256').update(buildId + '\u0000' + publisher.identity).digest('hex').slice(0, 32);
    // The plugin restored first also sorts first by plugin id, so the Supervisor's sorted failure list starts with it.
    let first = '', second = '';
    for (let n = 1; !first; n++) {
      const a = '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), b = '00000000-0000-4000-8000-' + String(n + 500).padStart(12, '0');
      if (installIdOf(a) < installIdOf(b)) { first = a; second = b; }
    }
    const make = async (buildId: string, bundle: string, grants: string[]) => {
      const pluginId = buildId;
      const contract: SandboxPluginContract = { version: 1, pluginId, revision: 'one', entities: [], pages: [], acceptance: [], operations: [
        { id: 'read', kind: 'query', input: { type: 'null' }, output: { type: 'string' }, effects: { storage: ['read'] }, errors: [], examples: [{ input: null, output: 'empty' }] }] };
      const bundlePath = join(home, buildId + '.mjs'); await writeFile(bundlePath, bundle);
      const release = packagedStudioRelease(home, { buildId, pluginId, version: 1, directory: home, bundlePath, packagePath: home, prompts: [],
        design: { id: 'one', catalog: 'actions/1', title: 'Fixture ' + buildId.slice(-3), description: 'F', rationale: 'F', journey: [], contract, parts: [], acceptance: [] },
        nodes: [], manifest: buildManifest(contract), permissions: { storage: ['read'] }, publishedAt: new Date().toISOString() } satisfies AgentRelease, publisher);
      storage.set('plugin-builder:agent-studio:approved:' + pluginId, JSON.stringify(release.permissions));
      const { install } = runtime.install({ trust: release.packaged!.trust, definition: sandboxedPluginDefinition(release, release.permissions, release.packaged!.manifest), deployment: 'local', grants });
      assert.equal(install.install_id, installIdOf(buildId), 'the order below is the order of the real installation ids');
      return pluginId;
    };
    const lacksGrant = await make(first, "export const operations={read:async()=>'empty'};", []);
    const brokenBundle = await make(second, "throw new Error('broken bundle');", ['storage:private']);
    store.close(); installs.db.close(); store = new LocalProjectDatabase(databasePath);
    const installed = await ensureInstalledPlugins({ store, projectId: DEMO_PROJECT_ID, homeDirectory: home });
    const reasonOf = (pluginId: string) => installed.platform.supervisor.state(pluginId)?.message;
    assert.match(reasonOf(lacksGrant) ?? '', /grant/);
    assert.match(reasonOf(brokenBundle) ?? '', /entrypoint/);
    assert.equal(installed.recoveryErrors.get(lacksGrant), reasonOf(lacksGrant));
    assert.equal(installed.recoveryErrors.get(brokenBundle), reasonOf(brokenBundle), 'each plugin shows what went wrong with it');
  } finally { await releaseBoard(store, DEMO_PROJECT_ID); store.close(); if (installs.db.isOpen) installs.db.close(); await rm(home, { recursive: true, force: true }); }
});

test('closing a project releases every owner and closes its database even when one release fails, and still reports the failure', { ...mac, timeout: 90_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-close-failure-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project');
  let closedReferences = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", onRuntimeClose: () => { closedReferences++; } });
  try {
    const { store, installed } = await (await openedByHost(host, fixture.ref)).withProject(fixture.ref, async runtime => ({ store: runtime.store, installed: await ensureInstalledPlugins({ store: runtime.store, projectId: DEMO_PROJECT_ID, homeDirectory: home,
      actions: { registry: host.actionRegistry(fixture.ref), client: { ...host.actionClient(fixture.ref), ...host.syncActionClient(fixture.ref) }, project_id: DEMO_PROJECT_ID } }) }));
    assert.equal(installed.installations()[0]?.state, 'running');
    // The process really stops, then the stop reports a failure: the installed plugins are the first release to fail.
    const stop = installed.platform.runtime.stop.bind(installed.platform.runtime);
    // Only the installed plugin's stop fails: the built-in plugins on the same platform (47-1 B) stop as usual.
    const failing = installed.installations()[0]!.record.install_id;
    installed.platform.runtime.stop = async (...args: Parameters<typeof stop>) => { await stop(...args); if (args[0] === failing) throw new Error('stop failed'); };

    await assert.rejects(host.closeProject(fixture.ref), /安装插件停止失败/);
    assert.throws(() => store.db.prepare('SELECT 1').get(), /The database connection is not open/u, 'the release steps after the failing one ran, so the project database is closed');
    assert.equal(closedReferences, 1, 'the close was announced');
    assert.deepEqual(host.status().projects, [], 'the Host no longer lists the project');
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// W2-18-UPGRADE-SECRETS-01: real Runtime/Supervisor, catalog inspection, sealed storage and exposed actions.
for (const choice of ['catalog-failure', 'disable', 'disable-enable'] as const)
  test(`an upgrade with new consent secrets preserves ${choice === 'catalog-failure' ? 'the old release on catalog failure' : 'the newer ' + choice + ' choice'}`, mac, async t => {
    const home = await mkdtemp(join(tmpdir(), 'installed-upgrade-secrets-')), fixture = await publishedFixture(home, 'project', false, ['weather']);
    const store = new LocalProjectDatabase(fixture.databasePath), service = new ActionService();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), reexposed = Promise.withResolvers<void>();
    let armed = false, armedOnce = false, inspections = 0, exposures = 0;
    const register = service.registerProvider.bind(service);
    t.mock.method(service, 'registerProvider', registration => {
      const dispose = register(registration);
      // A package's actions keep their version across its versions: what is counted is each exposure once the upgrade began (its own, then the enable's).
      if (armedOnce && registration.definitions.some(definition => definition.capability_id === exposedActionId(fixture.release, 'read'))
        && ++exposures === 2) reexposed.resolve();
      return dispose;
    });
    const installed = await ensureInstalledPlugins({ store, projectId: DEMO_PROJECT_ID, homeDirectory: home, actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID,
      inspect: async actor => {
        const snapshot = service.inspect(actor);
        if (armed && inspections++ === 0) { entered.resolve(); await release.promise; if (choice === 'catalog-failure') { armed = false; throw new Error('controlled catalog failure'); } }
        return snapshot;
      } } });
    const pluginId = fixture.release.pluginId, old = { name: 'weather', header: 'X-Api-Key', value: randomUUID() }, replacement = { ...old, value: randomUUID() };
    const fresh = { name: 'new-provider', header: 'Authorization', value: randomUUID() };
    const secretsOf = installed.records().find(record => record.plugin_id === fixture.release.pluginId)!.install_id;
    installed.secrets.save(secretsOf, old);
    const v2 = fixture.next(2, value => { value.design.contract.operations.find(operation => operation.id === 'fetch')!.effects.secretRefs = ['weather', 'new-provider']; });
    const approvalKey = 'plugin-builder:agent-studio:approved:' + pluginId, beforeApproval = installed.storage.get(approvalKey);
    try {
      armed = armedOnce = true; const pending = installed.lifecycle('upgrade', v2, { consent: true, secrets: [replacement, fresh] });
      const rejected = assert.rejects(pending);
      await entered.promise;
      let enabling: Promise<void> | undefined;
      if (choice !== 'catalog-failure') await installed.lifecycle('disable', v2);
      if (choice === 'disable-enable') { enabling = installed.lifecycle('enable', v2); await reexposed.promise; }
      release.resolve(); await rejected; await enabling;
      const record = installed.records().find(record => record.plugin_id === pluginId)!;
      if (choice === 'catalog-failure') {
        assert.equal(record.version, '1.0.0'); assert.equal(record.state, 'running');
        assert.deepEqual(await installed.secrets.resolve(secretsOf, old.name), { header: old.header, value: old.value });
        assert.equal(await installed.secrets.resolve(secretsOf, fresh.name), null); assert.equal(installed.storage.get(approvalKey), beforeApproval);
      } else {
        assert.equal(record.version, '2.0.0'); assert.equal(record.state, choice === 'disable' ? 'disabled' : 'running');
        assert.deepEqual(await installed.secrets.resolve(secretsOf, fresh.name), { header: fresh.header, value: fresh.value });
        assert.deepEqual(await installed.secrets.resolve(secretsOf, old.name), { header: replacement.header, value: replacement.value });
      }
      assert.ok(!JSON.stringify(installed.secrets.list(secretsOf)).includes(fresh.value));
      assert.ok(!installed.storage.get(approvalKey)!.includes(replacement.value));
      if (choice === 'catalog-failure') {
        await installed.lifecycle('upgrade', v2, { consent: true, secrets: [replacement, fresh] });
        assert.equal(installed.records()[0]!.version, '2.0.0');
        assert.deepEqual(await installed.secrets.resolve(secretsOf, fresh.name), { header: fresh.header, value: fresh.value });
      }
    } finally { release.resolve(); await releaseBoard(store, DEMO_PROJECT_ID); store.close(); await rm(home, { recursive: true, force: true }); }
  });

test("S-71 RAC-865 the creator host's uninstall of the only installation the Home can see takes its slot and its record bindings, never those of an identity that begins like it", mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-connection-bindings-'));
  const fixture = await publishedFixture(home, 'first'), copy = join(home, 'second.sqlite');
  await copyFile(fixture.databasePath, copy);
  // Two projects whose ids are a prefix pair, outside any catalog: the Home sees no other place that has the installation, so it goes
  // with this uninstall. Whether the slot stays while another project installs it is S-71 RAC-861 (security-invariants-installation-bindings.test.ts).
  const projects = [DEMO_PROJECT_ID, DEMO_PROJECT_ID + '0'], stores = [fixture.databasePath, copy].map(path => new LocalProjectDatabase(path));
  const install_id = fixture.install.install_id, pluginId = fixture.release.pluginId;
  const bearer = 'fixture-bearer-value-for-s72';
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: 'github', displayName: 'GitHub', token: bearer }));
  const mine = [pluginBindingScope({ install_id }), ...projects.map(project_id => pluginBindingScope({ install_id, project_id, record_key: 'src-1' }))];
  const neighbour = [pluginBindingScope({ install_id: install_id + '0' }), pluginBindingScope({ install_id: install_id + '0', project_id: projects[0]!, record_key: 'src-1' })];
  for (const scope of [...mine, ...neighbour]) {
    withConnectorConnections(home, store => store.bind({ scopeId: scope, pluginId, slotId: 'feed', serviceId: 'github', connectionId: connection.connection_id }));
  }
  const left = () => [...mine, ...neighbour].filter(scope => withConnectorConnections(home, store => store.binding(scope, pluginId, 'feed')) !== null);
  try {
    const [one, two] = await Promise.all(stores.map((store, index) => ensureInstalledPlugins({ store, projectId: projects[index]!, homeDirectory: home })));
    await one.lifecycle('uninstall', fixture.release, { keepData: true });
    assert.deepEqual(left(), neighbour, 'the installation went with its slot and both records; the identity that only begins like it stays');
    // Batch 109-3: the Home holds one installation, which both libraries see; the uninstall took it, so the second project has none to take.
    await assert.rejects(two.lifecycle('uninstall', fixture.release, { keepData: false }), /还没有安装/);
    assert.deepEqual(left(), neighbour);
  } finally { for (const [index, store] of stores.entries()) { await releaseBoard(store, projects[index]!); store.close(); } await rm(home, { recursive: true, force: true }); }
});

async function signedInstallFixture() {
  const home = await mkdtemp(join(tmpdir(), 't2-first-install-'));
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = join(home, 'project.sqlite'); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const ledger = new HomeConsentLedger(home), packages = new SandboxPackageStore(home);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: DEMO_PROJECT_ID, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: 'management' as const, conversation_ref: 't2-first:install', message_ref: 't2-first:confirm' } };
  const confirm = async (bundle: PluginPackageBundle) => {
    const client = host.actionClient(reference);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle }) as { preview_id: string };
    return client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: preview.preview_id, consent: true, pin_label: 'Test publisher' });
  };
  const control = async () => (await openedByHost(host, reference)).withProject(reference, runtime => ensureInstalledPlugins({ store: runtime.store, projectId: DEMO_PROJECT_ID, homeDirectory: home,
    actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, project_id: DEMO_PROJECT_ID } }));
  await control();
  return { home, reference, ledger, packages, confirm, control,
    get host() { return host; }, async reopen() { await host.close(); host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }); return control(); },
    async close() { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } } };
}

test('T2-FIX-02 a failed signed-package install keeps its pin and immutable package, but no installation can run, also after restart', mac, async () => {
  const h = await signedInstallFixture(), publisher = newPublisher();
  const bundle = signedPackage(publisher, files => { files['plugin.mjs'] = "throw new Error('T2 package startup failed');"; });
  const confirm = () => h.confirm(bundle);
  try {
    await assert.rejects(confirm(), /安装没有完成/);
    const pins = h.ledger.publishers();
    assert.equal(pins.length, 1); assert.equal(pins[0]!.key_id, publisher.identity);
    const directories = await readdir(join(h.home, 'plugin-packages'));
    assert.equal(directories.length, 1);
    const saved = join(h.home, 'plugin-packages', directories[0]!, 'bundle.json'), bytes = await readFile(saved);
    const release = h.packages.load(PACKAGE_PLUGIN_ID, publisher.identity, '1.0.0');
    const absent = async () => {
      const installed = await h.control();
      assert.deepEqual(installed.records().filter(row => row.plugin_id === PACKAGE_PLUGIN_ID), []);
      assert.equal(installed.releaseFor(PACKAGE_PLUGIN_ID), undefined, 'a kept package alone is not an installed release');
      await assert.rejects(installed.lifecycle('enable', release), /还没有安装/);
      const actions = await h.host.actionClient(h.reference).discover(caller);
      assert.ok(!actions.some(view => view.capability_id === exposedActionId(release, 'notes.list')), 'no action from the failed package is executable');
    };
    await absent();
    await h.reopen(); await absent();
    await assert.rejects(confirm(), /安装没有完成/);
    assert.deepEqual(h.ledger.publishers(), pins, 'retry does not replace the person\'s pin');
    assert.deepEqual(await readdir(join(h.home, 'plugin-packages')), directories, 'retry reuses the immutable package directory');
    assert.deepEqual(await readFile(saved), bytes); await absent();
  } finally { await h.close(); }
});

test('T2-FIX-05 BL623-02 a rollback returns plugin.state_invalid, and an upgrade to the version already installed plugin.upgrade_required, without changing the installation, approval, pin or package', mac, async () => {
  const h = await signedInstallFixture(), publisher = newPublisher(), bundle = signedPackage(publisher);
  try {
    await h.confirm(bundle);
    const installed = await h.control(), release = h.packages.load(PACKAGE_PLUGIN_ID, publisher.identity, '1.0.0');
    const records = () => installed.platform.runtime.list().filter(row => row.plugin_id === PACKAGE_PLUGIN_ID);
    const before = records(), approvalKey = 'plugin-builder:agent-studio:approved:' + PACKAGE_PLUGIN_ID;
    assert.equal(before[0]!.state, 'running', 'the package is genuinely installed and started before the refusals');
    const approval = installed.storage.get(approvalKey), pins = h.ledger.publishers(), bytes = await readFile(release.bundlePath);
    // An installation moves to a newer package and nowhere else (PBU-47-9): the lifecycle has no rollback, and a caller that asks for one all the same is refused.
    for (const action of ['upgrade', 'rollback'] as const) {
      await assert.rejects(installed.lifecycle(action as 'upgrade', release, { consent: true }), error => error instanceof ActionError
        && error.code === (action === 'upgrade' ? 'plugin.upgrade_required' : 'plugin.state_invalid'));
      assert.deepEqual(records(), before); assert.equal(installed.storage.get(approvalKey), approval);
      assert.deepEqual(h.ledger.publishers(), pins); assert.deepEqual(await readFile(release.bundlePath), bytes);
      assert.equal(installed.releaseFor(PACKAGE_PLUGIN_ID)?.packaged?.manifest.version, '1.0.0');
    }
  } finally { await h.close(); }
});

test('RAC-392 S-87 an installation of a publisher taken back is stopped when the project opens, cannot be enabled, is not read back from its package, and says why', mac, async () => {
  const h = await signedInstallFixture(), publisher = newPublisher(), bundle = signedPackage(publisher);
  try {
    await h.confirm(bundle);
    const release = h.packages.load(PACKAGE_PLUGIN_ID, publisher.identity, '1.0.0');
    new PluginInstallService({ ledger: h.ledger, packages: h.packages, installInProject: async () => undefined, installInHome: async () => undefined, installed: async () => [], control: async () => 'disabled' }).revokePublisher(publisher.identity);
    const stopped = async () => {
      const installed = await h.control();
      assert.notEqual(installed.platform.runtime.list().find(row => row.plugin_id === PACKAGE_PLUGIN_ID)?.state, 'running', 'stopped, not left running');
      assert.notEqual(installed.platform.supervisor.state(PACKAGE_PLUGIN_ID)?.status, 'running', 'the Supervisor does not run it either');
      await assert.rejects(installed.lifecycle('enable', release, {}), (error: unknown) => error instanceof ActionError && error.code === 'plugin.publisher_revoked');
      assert.equal(installed.releaseFor(PACKAGE_PLUGIN_ID), undefined, 'a package of a publisher taken back is not read back for a run');
      assert.match(installed.recoveryErrors.get(PACKAGE_PLUGIN_ID) ?? '', /撤销/, 'the person is told why');
      assert.equal(h.packages.load(PACKAGE_PLUGIN_ID, publisher.identity, '1.0.0').pluginId, PACKAGE_PLUGIN_ID, 'the kept package and its data are not removed');
    };
    await stopped();
    await h.reopen(); await stopped();
  } finally { await h.close(); }
});

test('RAC-392 S-87 a Host restarted right after a publisher was taken back, before any project looked, does not start what it signed, although the package verifies as pinned', mac, async () => {
  const h = await signedInstallFixture(), publisher = newPublisher(), bundle = signedPackage(publisher);
  try {
    await h.confirm(bundle);
    const running = await h.control();
    assert.equal(running.platform.runtime.list().find(row => row.plugin_id === PACKAGE_PLUGIN_ID)?.state, 'running', 'it was running when the publisher was taken back');
    const release = h.packages.load(PACKAGE_PLUGIN_ID, publisher.identity, '1.0.0');
    new PluginInstallService({ ledger: h.ledger, packages: h.packages, installInProject: async () => undefined, installInHome: async () => undefined, installed: async () => [], control: async () => 'disabled' }).revokePublisher(publisher.identity);
    // The restart is the first thing that looks: the installation's record still says it runs, and the package on disk still verifies against its pin.
    const restarted = await h.reopen();
    assert.notEqual(restarted.platform.runtime.list().find(row => row.plugin_id === PACKAGE_PLUGIN_ID)?.state, 'running', 'not started again');
    assert.notEqual(restarted.platform.supervisor.state(PACKAGE_PLUGIN_ID)?.status, 'running', 'the Supervisor does not run it either');
    await assert.rejects(restarted.lifecycle('enable', release, {}), (error: unknown) => error instanceof ActionError && error.code === 'plugin.publisher_revoked');
    assert.match(restarted.recoveryErrors.get(PACKAGE_PLUGIN_ID) ?? '', /撤销/, 'the person is told why');
  } finally { await h.close(); }
});

// RAC-1150 T-032: a crashed installation is still something the person can switch off: the disable withdraws its prompts and actions
// and succeeds instead of refusing with plugin.state_invalid.
// RAC-1195 T-034: the Runtime records that switch-off as disabled, with the crash code kept, and the Host's restart reads only that
// record: after a clean close and reopen it is still off (prompts disabled, no actions offered), and only an explicit enable starts it.
test('RAC-1150 RAC-1195 disabling a crashed installation withdraws it, records it disabled, and it stays disabled after a Host restart', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-crashed-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime;
    await runtime.reportCrash(fixture.install.install_id);
    assert.equal(runtime.get(fixture.install.install_id)?.state, 'crashed');
    await rig.switchOff();
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const promptState = () => { const source = registry.prompt(key).source; return source.kind === 'plugin' ? source.state : undefined; };
    assert.equal(promptState(), 'disabled');
    assert.equal((await installed.catalog()).some(entry => entry.id.startsWith('generated.')), false);
    assert.equal(await rig.generated(), 0);
    const record = installed.platform.runtime.get(fixture.install.install_id);
    assert.equal(record?.state, 'disabled', 'after the disable the record is what the person chose');
    assert.equal(record?.last_error_code, 'plugin.process_crashed', 'the crash stays on the record');

    await rig.host.close(); rig.reopen();
    const restored = await rig.control();
    assert.equal(restored.installations()[0]?.state, 'disabled', 'the restart does not try to start it again');
    assert.equal(promptState(), 'disabled');
    assert.equal(await rig.generated(), 0);
    await rig.switchOn();
    assert.equal(promptState(), 'enabled');
    assert.equal(await rig.generated(), 3, 'enable starts it and offers its actions again');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1150 T-032: the same for an installation the Runtime already quarantined after repeated crashes.
test('RAC-1150 disabling a quarantined installation withdraws it and keeps the quarantine on the record', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-quarantined-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime;
    for (let attempt = 0; attempt < 3; attempt++) { await runtime.reportCrash(fixture.install.install_id); await runtime.recover(fixture.install.install_id); }
    await runtime.reportCrash(fixture.install.install_id);
    await assert.rejects(runtime.recover(fixture.install.install_id), { code: 'plugin.quarantined' });
    assert.equal(runtime.get(fixture.install.install_id)?.state, 'quarantined');
    await installed.lifecycle('disable', fixture.release);
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const prompt = registry.prompt(key).source;
    assert.equal(prompt.kind === 'plugin' ? prompt.state : undefined, 'disabled');
    assert.equal((await installed.catalog()).some(entry => entry.id.startsWith('generated.')), false);
    assert.equal(installed.platform.runtime.get(fixture.install.install_id)?.state, 'quarantined');
    await runtime.recover(fixture.install.install_id, { release_quarantine: true }); await installed.lifecycle('disable', fixture.release);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1152 T-032: only plugin.state_invalid is let through by the disable; a stop that really failed (plugin.executor_failed here) is still
// reported to the person and the prompts stay enabled.
test('RAC-1152 disabling an installation whose stop fails reports the failure instead of swallowing it', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-stop-failed-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, stop = runtime.stop.bind(runtime);
    runtime.stop = async () => { throw new ActionError('plugin.executor_failed', '停止钩子失败'); };
    await assert.rejects(installed.lifecycle('disable', fixture.release), (error: unknown) => error instanceof ActionError && error.code === 'plugin.executor_failed');
    runtime.stop = stop;
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const prompt = registry.prompt(key).source;
    assert.equal(prompt.kind === 'plugin' ? prompt.state : undefined, 'enabled', 'a disable that did not stop it leaves the prompts on');
    // The Host still owns a running instance, so switch it off for real before closing the Home.
    await installed.lifecycle('disable', fixture.release);
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1151 T-032: an exposure that fails reports its own error even when the installation crashed while the exposure was reading the
// catalog; the crash is not a second failure to report over the first. Since T-034 the cleanup's stop records that crashed installation
// disabled instead of being refused.
test('RAC-1151 an exposure failure keeps its own error when the installation crashes under the cleanup', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-exposure-refused-'));
  const fixture = await publishedFixture(home, 'project'), store = new LocalProjectDatabase(fixture.databasePath), service = new ActionService();
  let armed = false;
  let runtime: { reportCrash(installId: string): Promise<unknown> } | undefined;
  try {
    const installed = await ensureInstalledPlugins({ store, projectId: DEMO_PROJECT_ID, homeDirectory: home, actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID,
      inspect: async actor => {
        const snapshot = service.inspect(actor);
        if (armed) { armed = false; void runtime?.reportCrash(fixture.install.install_id); throw new Error('controlled exposure failure'); }
        return snapshot;
      } } });
    runtime = installed.platform.runtime;
    await installed.lifecycle('disable', fixture.release);
    armed = true;
    await assert.rejects(installed.lifecycle('enable', fixture.release, {}), (error: unknown) => error instanceof Error && error.message === 'controlled exposure failure');
    assert.match(installed.recoveryErrors.get(fixture.release.pluginId) ?? '', /controlled exposure failure/);
    // The failed exposure left nothing of its own registered: the cleanup withdrew the plugin before it stopped the installation.
    assert.deepEqual(
      service.inspect(caller).filter(view => view.provider.plugin_id === fixture.release.pluginId),
      [],
      'the failed exposure withdraws the actions it had exposed',
    );
    // The cleanup's stop switched the crashed installation off instead of being refused.
    assert.equal(installed.platform.runtime.get(fixture.install.install_id)?.state, 'disabled');
  } finally {
    try { await releaseBoard(store, DEMO_PROJECT_ID); } catch { /* the case already reported its failure */ }
    try { store.close(); } catch { /* the case already reported its failure */ }
    await rm(home, { recursive: true, force: true });
  }
});

// RAC-1196 T-035: the Host must stop only the installations the Runtime still reports as running. A record crashed in the Runtime
// while the Supervisor still shows running must not turn the whole close into a failure. Batch 109-3 (user decision 2026-11-28): a stop the
// system made (a crash) is the partition instance's, in its memory; the Home's install row keeps installs only, and a restart runs it again.
test('RAC-1196 closing the Host over a crashed installation does not fail; the crash is not written to the install row and a restart runs it again', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-crashed-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, id = fixture.install.install_id;
    await runtime.reportCrash(id);
    assert.equal(runtime.get(id)?.state, 'crashed');
    assert.equal(installed.platform.supervisor.state(fixture.release.pluginId)?.status, 'running');
    await rig.host.close();
    assert.deepEqual(withInstalls(home, rows => { const row = rows.get(id); return row && [row.state, row.last_error_code]; }), ['installed', null],
      "the crash was the instance's: the Home's install row is as the install left it");
    rig.reopen();
    const reopened = await rig.control();
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const prompt = registry.prompt(key).source;
    assert.equal(reopened.installations()[0]?.state, 'running', 'a restart runs it again');
    assert.equal(prompt.kind === 'plugin' ? prompt.state : undefined, 'enabled', 'and its prompt applies');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1197 T-035: an installation that someone stopped with preserve_enabled is still running in the Supervisor's mirror; closing
// the Host must not fail on it a second time, and a restart runs it again.
test('RAC-1197 closing the Host does not reject for an installation stopped with preserve_enabled and a restart runs it', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-installed-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, id = fixture.install.install_id;
    await runtime.stop(id, { preserve_enabled: true });
    assert.equal(runtime.get(id)?.state, 'installed');
    assert.equal(installed.platform.supervisor.state(fixture.release.pluginId)?.status, 'running');
    await rig.host.close();
    rig.reopen();
    const reopened = await rig.control();
    assert.equal(reopened.installations()[0]?.state, 'running');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1696 T-161: an installation someone stopped with preserve_enabled is installed in the Runtime while the Supervisor's mirror still says
// running (RAC-1197). The person's disable of it is a switch-off like a crashed one's (RAC-1150, RAC-1195): the Runtime records it disabled
// with no error code, the prompts and actions are withdrawn, a restart leaves it off, and only an explicit enable runs it again.
test('RAC-1696 disabling an installation stopped with preserve_enabled records it disabled, withdraws it, and it stays disabled after a Host restart', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-preserved-disable-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await cataloguedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, id = fixture.install.install_id;
    const registry = agentDefinitionsFor(home, builtinRegistrations), key = fixture.release.pluginId + '/summary';
    const promptState = () => { const source = registry.prompt(key).source; return source.kind === 'plugin' ? source.state : undefined; };
    assert.equal(promptState(), 'enabled', 'it runs with its prompts enabled before anyone stops it');
    await runtime.stop(id, { preserve_enabled: true });
    assert.equal(runtime.get(id)?.state, 'installed', 'the stop keeps it startable');
    assert.equal(installed.platform.supervisor.state(fixture.release.pluginId)?.status, 'running', 'the Supervisor still counts it as running');
    await rig.switchOff();
    assert.equal(promptState(), 'disabled', 'the disable withdraws its prompts');
    assert.equal((await installed.catalog()).some(entry => entry.id.startsWith('generated.')), false, 'and its actions from the catalog');
    assert.equal(await rig.generated(), 0, 'nothing of it is offered');
    const record = runtime.get(id);
    assert.equal(record?.state, 'disabled', 'the record is what the person chose, not installed again');
    assert.equal(record?.last_error_code, null, 'there was no crash to keep');

    await rig.host.close(); rig.reopen();
    const restored = await rig.control();
    assert.equal(restored.installations()[0]?.state, 'disabled', 'the restart does not run it again');
    assert.equal(promptState(), 'disabled', 'its prompts stay disabled');
    assert.equal(await rig.generated(), 0, 'none of its actions is offered');
    await rig.switchOn();
    assert.equal(restored.installations()[0]?.state, 'running', 'only an explicit enable runs it');
    assert.equal(promptState(), 'enabled', 'enable switches its prompts on again');
    assert.equal(await rig.generated(), 3, 'enable offers its actions again');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1198 T-035: a running installation is still stopped by the close, exactly once, keeping the enabled bit; a restart runs it.
test('RAC-1198 closing the Host stops a running installation exactly once with preserve_enabled and a restart runs it', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-running-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  try {
    const installed = await rig.control(), runtime = installed.platform.runtime, id = fixture.install.install_id, stop = runtime.stop.bind(runtime);
    const calls: Array<{ install_id: string; options: unknown }> = [];
    // The built-in plugins on the project's platform (47-1 B) stop too; this counts the installation's own stops.
    runtime.stop = async (...args: Parameters<typeof stop>) => { if (args[0] === id) calls.push({ install_id: args[0], options: args[1] }); return stop(...args); };
    await rig.host.close();
    assert.deepEqual(calls, [{ install_id: id, options: { preserve_enabled: true } }]);
    await rig.host.close();
    assert.deepEqual(calls, [{ install_id: id, options: { preserve_enabled: true } }], 'a second close stops nothing');
    rig.reopen();
    const reopened = await rig.control();
    assert.equal(reopened.installations()[0]?.state, 'running');
  } finally { await rig.host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-1199 T-035: when the Runtime record itself cannot be read, that failure joins the same 安装插件停止失败 rejection, the loop
// still revokes every enabled installation, and nothing is stopped on a record the Host could not read.
test('RAC-1199 closing the Host aggregates a Runtime read failure, revokes the installation and stops nothing', mac, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-read-failure-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project'), rig = await hostWithProject(home, fixture);
  let undo: (() => void) | undefined;
  try {
    const installed = await rig.control(), platform = installed.platform, runtime = platform.runtime, id = fixture.install.install_id;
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
    await assert.rejects(rig.host.close(), (error: unknown) => error instanceof AggregateError && error.message === '安装插件停止失败' && error.errors.includes(injected));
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
] as const) test(`RAC-2406 closing the Host keeps going when the installation record is gone ${order} in the close order`, { ...mac, timeout: 90_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'installed-record-gone-close-'));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const fixture = await publishedFixture(home, 'project', false, [], false, keptPluginId);
  // A second installation in the same project, so the close has another one to keep going with.
  const store = new LocalProjectDatabase(fixture.databasePath);
  let second: { pluginId: string; installId: string } | undefined;
  try {
    const storage = studioStorage(store.db, DEMO_PROJECT_ID);
    const buildId = randomUUID(), pluginId = gonePluginId;
    const contract: SandboxPluginContract = { version: 1, pluginId, revision: 'one', entities: [], pages: [], acceptance: [], operations: [
      { id: 'read', kind: 'query', input: { type: 'null' }, output: { type: 'string' }, effects: { storage: ['read'] }, errors: [], examples: [{ input: null, output: 'empty' }] }] };
    const bundlePath = join(home, buildId + '.mjs'); await writeFile(bundlePath, "export const operations={read:async()=>'empty'};");
    const release = packagedStudioRelease(home, { buildId, pluginId, version: 1, directory: home, bundlePath, packagePath: home, prompts: [],
      design: { id: 'one', catalog: 'actions/1', title: 'Second fixture', description: 'F', rationale: 'F', journey: [], contract, parts: [], acceptance: [] },
      nodes: [], manifest: buildManifest(contract), permissions: { storage: ['read'] }, publishedAt: new Date().toISOString() } satisfies AgentRelease, newPublisher());
    storage.set('plugin-builder:agent-studio:approved:' + pluginId, JSON.stringify(release.permissions));
    const install = withInstalls(home, rows => new PluginRuntime(rows, undefined, { hostIds: ISOLATED_HOST_IDS, permissionDeclarations: projectedPermissionDeclarations })
      .install({ trust: release.packaged!.trust, definition: sandboxedPluginDefinition(release, release.permissions, release.packaged!.manifest), deployment: 'local', grants: ['storage:private'] }).install);
    second = { pluginId, installId: install.install_id };
  } finally { store.close(); }
  assert.ok(second);
  const gone = second, kept = fixture.install;
  const rig = await hostWithProject(home, fixture);
  let saved: Record<string, unknown> | undefined;
  try {
    const installed = await rig.control(), platform = installed.platform;
    assert.deepEqual(installed.installations().map(entry => entry.state), ['running', 'running'], 'both installations run before the close');
    assert.ok(platform.runtime.contribution(gone.installId), 'the installation whose record goes has a contribution before the close');
    assert.ok(platform.runtime.contribution(kept.install_id), 'the installation that stays keeps its contribution before the close');
    // The close walks enabledPluginIds (sorted ascending): the order is exactly both plugin ids, in the order this case built them.
    // The expected array is written per case rather than sorted, so swapping the two fixture ids for the two orders also breaks the
    // labels; comparing the whole array still fails when the close order is empty (an indexOf would see -1 === -1).
    // The project's platform also runs its built-in plugins (47-1 B); the installed host closes only its own, in the same order.
    const closeOrder = platform.supervisor.enabledPluginIds().filter(pluginId => pluginId === gone.pluginId || pluginId === fixture.release.pluginId);
    const expectedOrder = order === 'first' ? [gone.pluginId, fixture.release.pluginId] : [fixture.release.pluginId, gone.pluginId];
    assert.deepEqual(closeOrder, expectedOrder, `the close order is exactly both plugin ids, ascending (the ${order} one goes)`);
    saved = withInstalls(home, (_rows, db) => db.prepare('SELECT * FROM plugin_runtime_installs WHERE install_id = ?').get(gone.installId) as Record<string, unknown> | undefined);
    assert.ok(saved, 'the second record exists before the close');
    withInstalls(home, (_rows, db) => { db.prepare('DELETE FROM plugin_runtime_installs WHERE install_id = ?').run(gone.installId); });
    await assert.rejects(rig.host.close(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /安装插件停止失败/);
      assert.equal(error.errors.length, 1, 'one failure for the record that is gone, none for the installation that closes normally');
      assert.equal((error.errors[0] as { code?: string }).code, 'plugin.definition_missing');
      return true;
    });
    assert.equal(platform.runtime.contribution(gone.installId), null, 'the installation whose record is gone keeps no contribution');
    withInstalls(home, rows => {
      assert.equal(rows.get(kept.install_id)?.state, 'installed', 'the other installation stopped kept enabled');
      assert.equal(rows.get(gone.installId), null);
    });
    for (const pluginId of [fixture.release.pluginId, gone.pluginId]) assert.equal(platform.supervisor.state(pluginId)?.code, 'plugin.revoked', `${pluginId} is revoked`);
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

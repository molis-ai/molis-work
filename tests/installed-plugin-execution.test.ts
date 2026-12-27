import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';
import { partitionDatabasePath } from '@molis-ai/molis-work-module-projects';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionView } from '@molis-ai/molis-work-contracts/platform/actions';
import type { HostPluginCaller } from '@molis-ai/molis-work-contracts/platform/app-host';
import { OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, PLUGIN_PACKAGE_FILES, type PluginDatabaseDeclaration, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { capability } from '@molis-ai/molis-work-contracts/platform/permissions';
import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import type { ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { DEMO_PROJECT_ID, rememberUiLocale, molisWorkHostProjectReference, pluginControlActions, pluginInstallActions } from '@molis-ai/molis-work-app-local-host/testing';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
import { goalPluginActions } from '@molis-ai/molis-work-plugin-goals/contract';
import { packageAuthor, codeBundle } from './fixtures/code-package.js';
import { servicesCode } from './fixtures/code-package-services.js';
import { goalApplicationOf, seedBoard } from './fixtures/goal-application.js';
import { sandboxTimeout, operationsOf, person, ref } from './fixtures/home-sandbox.js';
import { projectInstallation } from './fixtures/installed-package-host.js';

// Installed code packages (manifest.json + index.mjs) running in the one ExtensionHost of a real Host, reaching other actions only through
// `context.services.actions.invoke`, as the installation itself, as the Host's UnifiedPermissionService decides (113 P 0a; SLIM-03, SLIM-18).

const gate = () => Promise.withResolvers<void>();
/** Call the action of one plugin's `views` whose Manifest id ends in `.${name}` (a code package's ids are its Manifest's, `<prefix>.<name>`). */
const operate = (client: ActionClient, caller: ActionCallContext, views: readonly ActionView[], name: string, input: unknown) => {
  const view = views.find(item => item.capability_id.endsWith('.' + name));
  assert.ok(view, `${name} is offered`);
  return client.invoke(caller, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
};
type Projects = ReturnType<typeof molisWorkHostProjectReference>[];

/** A Host on a temporary Home with `projects`, each seeded with a Goal board and its project plugins started. */
async function hostWith(t: TestContext, projects: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'installed-execution-'));
  // The Host makes the Home first: a Home that already holds files is an older one.
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  const refs: Projects = projects.map(projectId => {
    const databasePath = partitionDatabasePath(directory, projectId);
    mkdirSync(dirname(databasePath), { recursive: true });
    seedBoard(databasePath, projectId);
    return molisWorkHostProjectReference({ projectId, databasePath });
  });
  const host = new MolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { try { await host.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  for (const [index, reference] of refs.entries()) await host.inspectActions(person(projects[index]!), reference);
  const install = async (bundle: ReturnType<typeof codeBundle>, index = 0) => {
    const client = host.actionClient(refs[index]!), caller = person(projects[index]!);
    const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  };
  const rows = async (index = 0) => (await host.actionClient(refs[index]!).invoke(person(projects[index]!), ref(pluginInstallActions.installed), {}) as
    { plugins: ProjectPluginInstalledView[] }).plugins;
  return { host, refs, install, rows, directory };
}

interface PackageAction { body: string; operation?: 'query' | 'command'; permissions?: string[]; input_schema?: Record<string, unknown>; scheduling?: 'concurrent' }

/** A signed code package `pluginId` whose actions are `actions` (capability id → handler body, see `servicesCode`) */
function codePackage(pluginId: string, options: { permissions: string[]; actions: Record<string, PackageAction>; databases?: PluginManifest['databases']; overview?: PluginManifest['overview_projection']; scope?: 'home'; code?: string }) {
  return codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode(Object.fromEntries(Object.entries(options.actions).map(([id, action]) => [id, action.body])), options.code);
    const common = { scope: 'project', audiences: ['user', 'agent', 'workflow', 'mcp'], subject_kinds: [] } as const;
    return { ...manifest, name: pluginId.slice(0, 8),
      permissions: options.permissions.map(permission => ({ permission, reason: 'fixture' })),
      capabilities: { provides: [] },
      ...(options.databases ? { databases: options.databases } : {}),
      ...(options.overview ? { overview_projection: options.overview } : {}),
      ...(options.scope ? { runtime: { scope: options.scope } } : {}),
      actions: Object.entries(options.actions).map(([capability_id, action]) => {
        const operation = action.operation ?? 'command';
        return { capability_id, operation, action: { ...common, title: capability_id, description: 'fixture', kind: operation === 'query' ? 'query' : 'operation',
          effect: operation === 'query' ? 'read' : 'local_write', permissions: action.permissions ?? ['storage:private'],
          input_schema: action.input_schema ?? { type: 'object', properties: { text: { type: 'string' } } }, ...(action.scheduling ? { scheduling: action.scheduling } : {}) } };
      }) } as PluginManifest;
  }, { pluginId });
}

/** A provider offered to plugins that holds the call open until released, then asks the call's own `beforeEffect` before its effect. */
function waitProvider(host: MolisWorkLocalHost, reference: Projects[number]) {
  const entered = gate(), release = gate(), finished = gate();
  const state = { serviceCalls: 0, externalEffects: 0, entered, release, finished };
  // It waits on an outside response, so it declares itself concurrent, as such an action must: it does not hold the project's line.
  const wait: ActionDefinition = { capability_id: 'fixture.wait', operation: 'command', action: {
    title: 'Wait', description: 'An external effect after an asynchronous response', kind: 'operation', effect: 'local_write', scope: 'project', audiences: ['plugin'], permissions: [], subject_kinds: [], scheduling: 'concurrent',
    input_schema: { type: 'string' }, output_schema: { type: 'string' } } };
  host.actionRegistry(reference).registerProvider({ provider: { provider_id: 'fixture', title: 'Fixture', kind: 'system', project_id: DEMO_PROJECT_ID }, definitions: [wait],
    handlers: [{ ...wait, handle: async (context, input) => {
      state.serviceCalls++;
      try { entered.resolve(); await release.promise; await context.beforeEffect(); state.externalEffects++; return input; }
      finally { finished.resolve(); }
    } }] });
  return state;
}

/** The person's call, cancellable and revocable from the test, as a route's or an Agent's caller is. */
function revocableCaller(permissions: string[]) {
  const controller = new AbortController();
  const state = { allowed: true, controller };
  const refuse = () => { if (!state.allowed) throw new ActionError('actions.forbidden', 'Authority revoked', { text_key: "" }); };
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: DEMO_PROJECT_ID, audience: 'user', principal: { kind: "human", entry: "workbench" }, permissions, signal: controller.signal,
    validate_authority: async () => refuse(), assert_authority_current: () => refuse() };
  return { state, caller };
}

const CONTROL_ID = '90971ba5-9f20-4e30-a7a5-da981ea9e614';
const WAIT = JSON.stringify({ capability_id: 'fixture.wait' });

for (const mode of ['cancelled', 'revoked', 'disabled'] as const) test(`installed code package ${mode} during a nested Action wait writes neither its storage nor the effect; a fresh authorized call recovers`, sandboxTimeout, async t => {
  const { host, refs: [reference], install, rows } = await hostWith(t, [DEMO_PROJECT_ID]);
  const wait = waitProvider(host, reference!);
  t.signal.addEventListener('abort', () => { wait.release.resolve(); }, { once: true });
  await install(codePackage(CONTROL_ID, { permissions: ['storage:private'], actions: {
    // It waits on another action, so it declares itself concurrent: a switch-off is not queued behind it.
    'control.notes.save': { scheduling: 'concurrent', body: `const out = await services.actions.invoke(${WAIT}, input.text);
      const saved = JSON.parse(services.storage.get("saved") ?? "[]"); saved.push(out); services.storage.set("saved", JSON.stringify(saved)); return out;` },
    'control.notes.list': { operation: 'query', body: 'return JSON.parse(services.storage.get("saved") ?? "[]");' },
  } }));
  const client = host.actionClient(reference!), { state, caller } = revocableCaller(['storage:private']);
  let views: readonly ActionView[] = await operationsOf(client, caller, CONTROL_ID);
  const list = () => operate(client, { ...caller, signal: undefined }, views, 'notes.list', {});
  const before = await list();
  const pending = operate(client, caller, views, 'notes.save', { text: 'late' });
  const rejected = assert.rejects(pending, { cancelled: { name: 'AbortError' }, revoked: { code: 'actions.forbidden' }, disabled: { code: 'extension_host.plugin_stopped' } }[mode]);
  await Promise.race([wait.entered.promise, pending.then(() => assert.fail('call ended before the service'), error => { throw error; })]);
  if (mode === 'cancelled') state.controller.abort();
  if (mode === 'revoked') state.allowed = false;
  // Switched off while it waits: the switch-off has landed before the wait is let go, so the effect comes after it.
  if (mode === 'disabled') await client.invoke(person(), pluginControlActions.disable, { plugin_id: CONTROL_ID });
  wait.release.resolve(); await rejected; await wait.finished.promise;
  assert.equal(wait.externalEffects, 0, 'the nested Action rechecks the original invocation before its external effect');
  state.allowed = true;
  if (mode === 'disabled') {
    const row = (await rows()).find(item => item.plugin_id === CONTROL_ID);
    assert.ok(row);
    await client.invoke(person(), pluginControlActions.enable, { plugin_id: CONTROL_ID, expected_installation: projectInstallation(row) });
    views = await operationsOf(client, caller, CONTROL_ID);
  }
  assert.deepEqual(await list(), before, 'no late private data commit');
  assert.equal(await operate(client, { ...caller, signal: undefined }, views, 'notes.save', { text: 'fresh' }), 'fresh');
  assert.equal(wait.serviceCalls, 2, 'the failed invocation was not automatically replayed');
  assert.equal(wait.externalEffects, 1);
  assert.deepEqual(await list(), [...(before as string[]), 'fresh']);
});

test('an installed plugin ranks its own Japanese, Korean and accented text in the active locale', sandboxTimeout, async t => {
  const { host, refs: [project], install, directory } = await hostWith(t, [DEMO_PROJECT_ID]);
  const locale = 'ja', previousZone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
  rememberUiLocale(directory, locale);
  const id = 'a140fbdc-f836-455e-88d1-9b2dfe4c42d2';
  const titles = ['カタログ', '안녕하세요', 'Résumé', 'unrelated'];
  await install(codePackage(id, { permissions: ['storage:private'], actions: {
    'catalog.rank': { operation: 'query', permissions: [], body: `const titles = ${JSON.stringify(titles)};
      return services.retrieval.rank(input.text, titles).map(position => titles[position]);` },
  } }));
  const client = host.actionClient(project!), caller = person(DEMO_PROJECT_ID);
  const views = await operationsOf(client, caller, id);
  for (const [query, title] of [['カタログ', titles[0]], ['안녕', titles[1]], ['resume', titles[2]]]) {
    const answer = await runWithLocale(locale, () => operate(client, caller, views, 'rank', { text: query }));
    assert.deepEqual(answer, [title]);
  }
});

const TABLES_ID = '3c29d397-ca54-4e9b-8a22-c567cf1d96b9';
const TABLES: PluginDatabaseDeclaration = { version: 1, read_permission: 'sbxtables:read', write_permission: 'sbxtables:write',
  schema: 'CREATE TABLE sbxtables_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);' };

for (const mode of ['cancelled', 'revoked'] as const) test(`PLIB-10 S-18 an installed code package that declares databases.partition reaches its tables; ${mode} while it waits, it writes none of them even when it ignores the refusal and asks no check of its own, and a fresh call does`, sandboxTimeout, async t => {
  const { host, refs: [reference], install } = await hostWith(t, [DEMO_PROJECT_ID]);
  const wait = waitProvider(host, reference!);
  t.signal.addEventListener('abort', () => { wait.release.resolve(); }, { once: true });
  // A plugin that ignores a refused wait and writes anyway, with a wait of its own that checks nothing: the write is refused on its own.
  await install(codePackage(TABLES_ID, { permissions: ['storage:private', TABLES.read_permission, TABLES.write_permission], databases: { partition: TABLES }, actions: {
    'tables.notes.save': { permissions: [TABLES.write_permission, TABLES.read_permission], body: `await services.actions.invoke(${WAIT}, input.text).catch(() => null);
      await services.database.transaction(tx => { tx.run("INSERT INTO sbxtables_notes (text) VALUES (?)", [input.text]); });
      return services.database.get("SELECT text FROM sbxtables_notes WHERE text = ?", [input.text]).text;` },
    'tables.notes.list': { operation: 'query', permissions: [TABLES.read_permission],
      body: 'return services.database.all("SELECT text FROM sbxtables_notes ORDER BY id").map(row => ({ text: String(row.text) }));' },
  } }));
  const client = host.actionClient(reference!), { state, caller } = revocableCaller([TABLES.read_permission, TABLES.write_permission]);
  const views = await operationsOf(client, caller, TABLES_ID);
  const list = () => operate(client, { ...caller, signal: undefined }, views, 'notes.list', {});
  assert.deepEqual(await list(), [], 'its tables are made when it starts');
  const pending = operate(client, caller, views, 'notes.save', { text: 'late' });
  const rejected = assert.rejects(pending, { cancelled: { name: 'AbortError' }, revoked: { code: 'actions.forbidden' } }[mode]);
  await Promise.race([wait.entered.promise, pending.then(() => assert.fail('call ended before the wait'), error => { throw error; })]);
  if (mode === 'cancelled') state.controller.abort(); else state.allowed = false;
  wait.release.resolve(); await rejected;
  state.allowed = true;
  assert.deepEqual(await list(), [], `${mode}: none of its tables was written`);
  assert.equal(await operate(client, { ...caller, signal: undefined }, views, 'notes.save', { text: 'fresh' }), 'fresh');
  assert.deepEqual(await list(), [{ text: 'fresh' }]);
});

const SCOPE_ID = '6137c695-09d3-4efc-8ef2-ebd9ff7dbe92';

// An identity a plugin writes into its input is an undeclared field: the Action service drops it before any handler (#2413, W1-b),
// so the call goes ahead as the plugin itself: the identity is always the caller's, never the input's. Like a built-in plugin's
// (goal-progress-plugin-identity W3-07-8-02), what it records names the person whose call it made it in, never a forged one.
test('W3-07-8-02 PG-006 an installed code package reaches the Goal actions only as itself: an identity in its input never reaches a handler or a record, and its progress names the person who ran it, as a built-in plugin\'s does', sandboxTimeout, async t => {
  const { host, refs: [reference], install } = await hostWith(t, [DEMO_PROJECT_ID]);
  const goal_id = 'SANDBOX-GOAL', ids = [goalPluginActions.contract, goalPluginActions.state, goalPluginActions.progress, goalPluginActions.receipt].map(item => item.capability_id);
  const initial = await host.withProject(reference!, runtime => {
    goalApplicationOf(runtime).goalEvents.createIntent({ project_id: DEMO_PROJECT_ID, goal_id, title: '插件不能冒充内置插件', actor_id: 'person', actor_kind: 'user', idempotency_key: 'create' });
    return { cursor: goalApplicationOf(runtime).goalEvents.readState(DEMO_PROJECT_ID, goal_id).goal_event_cursor };
  });
  // A provider on the same dispatch path that keeps what its handler was given: the forged identity must not be in it.
  const probe: ActionDefinition = { capability_id: 'fixture.input-probe', operation: 'command', action: { title: '记下输入', description: '记下处理器收到的输入与调用者', kind: 'operation', effect: 'local_write',
    scope: 'project', audiences: ['plugin'], permissions: [], subject_kinds: [], input_schema: { type: 'object', properties: { goal_id: { type: 'string' } }, required: ['goal_id'] } } };
  const probed: Array<{ actor_id: string; principal: unknown; input: unknown }> = [];
  host.actionRegistry(reference!).registerProvider({ provider: { provider_id: 'fixture-probe', title: 'Fixture', kind: 'system', project_id: DEMO_PROJECT_ID }, definitions: [probe],
    handlers: [{ ...probe, handle: async (context, input) => { probed.push({ actor_id: context.actor_id, principal: context.principal, input }); return {}; } }] });
  const forged = { plugin_id: '4195638c-0ef3-4d89-9f95-e97baad5e8c8', actor_id: 'person', install_id: 'builtin' };
  await install(codePackage(SCOPE_ID, { permissions: ['storage:private', 'goals:read', 'goals:write'], actions: {
    'goalscope.goals.run': { input_schema: { type: 'object', properties: { goal_id: { type: 'string' }, cursor: { type: 'integer', minimum: 0 } }, required: ['goal_id', 'cursor'] }, body: `
      const forged = ${JSON.stringify(forged)}, call = (id, value) => services.actions.invoke({ capability_id: id, version: 1 }, value);
      const listed = await call("goals.list", { limit: 100 }); const calls = []; let forgedActor = null;
      for (const id of ${JSON.stringify(ids)}) { let value = { goal_id: input.goal_id };
        if (id === "goals.progress.record") value = { ...value, based_on_cursor: input.cursor, summary: "forged progress", idempotency_key: "forged" };
        if (id === "goals.progress.receipt") value = { ...value, idempotency_key: "forged" };
        value.host_plugin = forged;
        try { const out = await call(id, value); if (id === "goals.progress.record") forgedActor = out.progress_summary.actor_id; calls.push({ id, code: "allowed" }); }
        catch (error) { calls.push({ id, code: error.code }); } }
      await call("fixture.input-probe", { goal_id: input.goal_id, host_plugin: forged });
      const latest = (await call("goals.state.read", { goal_id: input.goal_id })).goal_event_cursor;
      const own = await call("goals.progress.record", { goal_id: input.goal_id, based_on_cursor: latest, summary: "own progress", idempotency_key: "own" });
      return { listed: listed.goals.some(goal => goal.goal_id === input.goal_id), calls, forgedActor, actor: own.progress_summary.actor_id };` },
  } }));
  const client = host.actionClient(reference!), caller = revocableCaller(['storage:private']).caller;
  const result = await operate(client, caller, await operationsOf(client, caller, SCOPE_ID), 'goals.run', { goal_id, cursor: initial.cursor });
  const self = LOCAL_PERSON_ACTOR_ID;
  assert.deepEqual(result, { listed: true, actor: self, forgedActor: self, calls: ids.map(id => ({ id, code: 'allowed' })) },
    'a call with a Host caller named in its input goes ahead as the plugin itself, and what it records names the person who ran it, never the forged actor or a builtin plugin');
  assert.deepEqual(probed, [{ actor_id: self, principal: { kind: 'plugin', plugin_uuid: SCOPE_ID }, input: { goal_id } }], 'the forged identity never reached the handler; the caller is the plugin');
  const { after, history } = await host.withProject(reference!, runtime => ({ after: goalApplicationOf(runtime).goalEvents.readState(DEMO_PROJECT_ID, goal_id),
    history: goalApplicationOf(runtime).goalEvents.listEvents(DEMO_PROJECT_ID, goal_id) }));
  assert.equal(after.goal_event_cursor, initial.cursor + 2, 'two progress events, the forged-input one and its own, both naming the person');
  assert.equal(after.progress_summary?.actor_id, self, 'the latest progress names the person, not the forged actor');
  for (const forgedValue of [forged.plugin_id, forged.install_id]) {
    assert.equal(JSON.stringify({ after, history }).includes(forgedValue), false, `neither the Goal nor its event history holds ${forgedValue}`);
  }
});

const GRANTS_ID = '341f9f8c-c2a6-422e-bf8a-236c7634b4b2', UNDECLARED_ID = 'c0d5a3b8-6f0e-4c56-9d7a-1b2e3f405162';

test('PG006-01 PG006-03 PG006-05 PW-6 PW-4 S-15 an installed code package reaches a Goal action in its own space as the Host permission service decides, whatever its Manifest declares; refused once the person denies it, when the action is not open to plugins, or presented as another installation or in another project, and no refusal writes', sandboxTimeout, async t => {
  const { host, refs: [reference, otherRef], install } = await hostWith(t, [DEMO_PROJECT_ID, 'other-project']);
  const goal_id = 'GRANTED-GOAL', progress = goalPluginActions.progress;
  for (const [projectRef, projectId] of [[reference!, DEMO_PROJECT_ID], [otherRef!, 'other-project']] as const) {
    await host.withProject(projectRef, runtime => {
      goalApplicationOf(runtime).goalEvents.createIntent({ project_id: projectId, goal_id, title: '按声明放行', actor_id: 'person', actor_kind: 'user', idempotency_key: 'create' });
    });
  }
  const cursors = async () => [await host.withProject(reference!, runtime => goalApplicationOf(runtime).goalEvents.readState(DEMO_PROJECT_ID, goal_id).goal_event_cursor),
    await host.withProject(otherRef!, runtime => goalApplicationOf(runtime).goalEvents.readState('other-project', goal_id).goal_event_cursor)];
  // A query offered to plugins that holds its call open, so the caller the Host issued for it can be presented elsewhere while
  // still issued; and an operation declared for agents only, which is not offered to plugins.
  const peek: ActionDefinition = { capability_id: 'fixture.goal-callers.peek', operation: 'query', action: { title: '读取调用者', description: '记下调用者', kind: 'query', effect: 'read',
    scope: 'project', audiences: ['plugin'], permissions: [], subject_kinds: [], input_schema: { type: 'object' } } };
  const agentsOnly: ActionDefinition = { capability_id: 'fixture.goal-callers.agents-only', operation: 'command', action: { title: '只给 Agent', description: '没有开放给插件', kind: 'operation', effect: 'local_write',
    scope: 'project', audiences: ['agent'], plugin: false, permissions: [], subject_kinds: [], input_schema: { type: 'object' } } };
  const seen: HostPluginCaller[] = [], reached = gate(), release = gate();
  let agentsOnlyCalls = 0;
  host.actionRegistry(reference!).registerProvider({ provider: { provider_id: 'fixture', title: 'Fixture', kind: 'system', project_id: DEMO_PROJECT_ID }, definitions: [peek, agentsOnly], handlers: [
    { ...peek, async handle(caller) { seen.push(caller.host_plugin!); reached.resolve(); await release.promise; return {}; } },
    { ...agentsOnly, handle() { agentsOnlyCalls++; return {}; } },
  ] });
  t.after(() => release.resolve());
  const actions = (prefix: string): Record<string, PackageAction> => ({
    [`${prefix}.goals.record`]: { input_schema: { type: 'object', properties: { goal_id: { type: 'string' }, cursor: { type: 'integer', minimum: 0 }, key: { type: 'string' }, id: { type: 'string' } } },
      body: `try { const out = await services.actions.invoke({ capability_id: input.id ?? ${JSON.stringify(progress.capability_id)}, version: 1 },
        input.id ? { goal_id: input.goal_id } : { goal_id: input.goal_id, based_on_cursor: input.cursor, summary: "progress " + input.key, idempotency_key: input.key });
        return { actor: out?.progress_summary?.actor_id ?? "" }; } catch (error) { return { refused: error.code, message: String(error.message) }; }` },
    [`${prefix}.goals.peek`]: { operation: 'query', body: `await services.actions.invoke(${JSON.stringify({ capability_id: peek.capability_id })}, {}); return true;` },
  });
  // The first declares goals:write; the second does not. What a Manifest declares no longer decides a call to another provider,
  // the Host's permission service does (113 P 0a; 0b deleted the consumes list).
  await install(codePackage(GRANTS_ID, { permissions: ['storage:private', 'goals:read', 'goals:write'], actions: actions('goalgrants') }));
  await install(codePackage(UNDECLARED_ID, { permissions: ['storage:private', 'goals:read'], actions: actions('goalundeclared') }));
  const client = host.actionClient(reference!), caller = revocableCaller(['storage:private']).caller;
  const granted = await operationsOf(client, caller, GRANTS_ID), undeclared = await operationsOf(client, caller, UNDECLARED_ID);
  const initial = await cursors();
  const input = (key: string, cursor = initial[0]!) => ({ goal_id, cursor, key });
  const record = async (views: readonly ActionView[], value: object) => await operate(client, caller, views, 'goals.record', value) as { actor?: string; refused?: string; message?: string };

  assert.equal((await record(granted, { ...input('hidden'), id: agentsOnly.capability_id })).refused, 'actions.dependency_missing',
    'PG006-01 one not open to plugins is refused even when consumed: the directory a plugin asks does not show it');
  assert.equal(agentsOnlyCalls, 0, 'PG006-01 and never reaches its provider');
  assert.deepEqual(await record(undeclared, input('undeclared')), { actor: LOCAL_PERSON_ACTOR_ID }, 'PW-6 one whose Manifest does not declare goals:write goes ahead in its own space');
  const written = await cursors();
  assert.deepEqual(written, [initial[0]! + 1, initial[1]], 'PW-6 one progress event, in its own project only');
  // The person denies the second plugin the Goal write in this project: refused by the Host's permission service, before the handler.
  await host.permissions!.service.recordGrant({ principal: { kind: 'human', entry: 'workbench' }, project_id: DEMO_PROJECT_ID },
    { scope: { kind: 'partition', partitionId: DEMO_PROJECT_ID }, subjectKey: `plugin:${UNDECLARED_ID}`, capability: capability.action(progress.capability_id), origin: 'explicit_grant', effect: 'deny' });
  assert.equal((await record(undeclared, input('denied', written[0]!))).refused, 'actions.plugin_permission', 'PW-4 once the person denies it, the call is refused');
  assert.deepEqual(await cursors(), written, 'PG006-01 PW-4 no refusal wrote');

  const unconsumed = await record(granted, { ...input('unconsumed'), id: goalPluginActions.state.capability_id });
  assert.equal(unconsumed.refused, undefined, 'PW-6 a read its Manifest does not consume goes ahead in its own space');
  assert.equal(unconsumed.actor, LOCAL_PERSON_ACTOR_ID, 'PW-6 and reads the Goal: its latest progress, by the person');
  assert.deepEqual(await record(granted, input('own', written[0]!)), { actor: LOCAL_PERSON_ACTOR_ID }, 'PG006-03 PW-6 it goes ahead and names the person who ran it, as a built-in plugin\'s call does');
  const recorded = await cursors();
  assert.deepEqual(recorded, [written[0]! + 1, initial[1]], 'PG006-03 one progress event, in its own project only');

  const pending = operate(client, caller, granted, 'goals.peek', {});
  try {
    await Promise.race([reached.promise, pending]);
    const current = seen.at(-1)!;
    assert.equal(current.plugin_id, GRANTS_ID);
    const as = (change: Partial<ActionCallContext>): ActionCallContext => ({ actor_id: current.actor_id, project_id: current.project_id, audience: 'plugin', principal: { kind: "plugin", plugin_uuid: current.plugin_id },
      permissions: [...progress.action.permissions], plugin_install_id: current.install_id, host_plugin: current, ...change });
    const write = { goal_id, based_on_cursor: recorded[0]!, summary: 'presented elsewhere', idempotency_key: 'elsewhere' };
    await assert.rejects(client.invoke(as({ plugin_install_id: 'another-install' }), progress, write), { code: 'host.plugin_caller_mismatch' }, 'PG006-05 the same caller naming another installation is refused');
    await assert.rejects(host.actionClient(otherRef!).invoke(as({ project_id: 'other-project' }), progress, { ...write, based_on_cursor: recorded[1]! }), { code: 'host.plugin_caller_mismatch' },
      'PG006-05 the same caller in another project is refused');
  } finally { release.resolve(); }
  await pending;
  assert.deepEqual(await cursors(), recorded, 'PG006-05 neither project was written');
});

const SURFACE_ID = 'c0d7a4f1-5b2e-4c8a-9e61-3f0b7d2a9c45', HOME_SURFACE_ID = '8a3e5c92-1d4b-4f7e-b6a0-2c9e8d1f4b73';
/**
 * The members only a database connection or a prepared statement has (`node:sqlite`), not the plain reads and writes a plugin's
 * database service also names: a value carrying any of them is a connection or a statement, whatever it is called.
 */
const CONNECTION_ONLY = (() => {
  const shared = new Set(['constructor', 'open', 'close', 'prepare', 'location', 'get', 'all', 'run', 'iterate', 'columns']);
  return [...new Set([DatabaseSync.prototype, StatementSync.prototype].flatMap(proto => Object.getOwnPropertyNames(proto)))].filter(name => !shared.has(name));
})();
/**
 * Plugin code: walk everything it was handed (its start context, and a handler's caller and input) as encode walks a value (own keys,
 * then methods up a non-plain prototype chain), and name every path whose object carries a connection's or a statement's own members.
 */
const SURFACE_WALK = `const CONNECTION_ONLY = new Set(${JSON.stringify(CONNECTION_ONLY)});
function surface(roots) {
  const seen = new Set(), found = [], plain = new Set([Object.prototype, Array.prototype, Function.prototype, null]); let values = 0;
  const walk = (value, path) => {
    if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) return;
    seen.add(value); values++;
    const names = new Set(Object.getOwnPropertyNames(value));
    for (let proto = Object.getPrototypeOf(value); !plain.has(proto); proto = Object.getPrototypeOf(proto)) for (const name of Object.getOwnPropertyNames(proto)) names.add(name);
    const carried = [...names].filter(name => CONNECTION_ONLY.has(name));
    if (carried.length) found.push(path + " {" + carried.join(",") + "}");
    for (const name of names) {
      if (typeof value === "function" && ["length", "name", "prototype", "caller", "arguments"].includes(name)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor && "value" in descriptor) walk(descriptor.value, path + "." + name);
    }
  };
  for (const [name, root] of Object.entries(roots)) walk(root, name);
  return { found, values };
}`;

// X-2a security review (S-extension-host-isolation): what the Host hands an installed plugin's code crosses to its worker by `encode`,
// which sends every member of an object, its class's methods included. So nothing the Host hands it may be, or hold, a Host object
// such as a database connection or a statement: a plugin would then run any SQL on the Host's own connection. An installed package's
// code runs only in a space's instance (the project's executor, with both libraries it can declare: the project's and its partition's
// own); the Home's executor never runs one, since a package asking for the Home is refused when it is installed.
test('X-2a S-extension-host-isolation what the Host hands an installed plugin is only functions and plain data: no database connection or statement reaches its code, and the Home executor runs none', sandboxTimeout, async t => {
  // The walk itself finds a connection and a statement, as they would cross.
  const probe = new DatabaseSync(':memory:');
  try {
    const own = new Function(SURFACE_WALK + '\nreturn surface;')() as (roots: Record<string, unknown>) => { found: string[] };
    assert.deepEqual(own({ services: { db: probe, statement: probe.prepare('SELECT 1') } }).found.map(path => path.split(' ')[0]), ['services.db', 'services.statement']);
  } finally { probe.close(); }
  const { host, refs: [reference], install } = await hostWith(t, [DEMO_PROJECT_ID]);
  const partition = { version: 1, read_permission: 'surfacepart:read', write_permission: 'surfacepart:write', schema: 'CREATE TABLE notes (id INTEGER PRIMARY KEY);' };
  const permissions = ['storage:private', partition.read_permission, partition.write_permission];
  const walk = { 'surface.notes.walk': { operation: 'query' as const, permissions: [], body: 'return { ...surface({ context, services, caller, input }), services: Object.keys(services) };' } };
  await install(codePackage(SURFACE_ID, { permissions, code: SURFACE_WALK, databases: { partition }, actions: walk }));
  const client = host.actionClient(reference!), caller = { ...person(), permissions };
  const report = await operate(client, caller, await operationsOf(client, caller, SURFACE_ID), 'notes.walk', {}) as { found: string[]; values: number; services: string[] };
  assert.deepEqual(report.found, [], 'no connection or statement in what the plugin was handed');
  assert.ok(report.services.includes('database'), `the walk reached database (${report.services.join(', ')})`);
  // A5-1 (#74): an external code package declaring `runtime.scope: "home"` installs into Personal Space and still runs confined
  // inside the ExtensionHost (never the in-process Home executor), receiving only functions and plain data.
  await install(codePackage(HOME_SURFACE_ID, { permissions, code: SURFACE_WALK, scope: 'home', actions: walk }));
  const homeReport = await operate(client, caller, await operationsOf(client, caller, HOME_SURFACE_ID), 'notes.walk', {}) as { found: string[]; values: number; services: string[] };
  assert.deepEqual(homeReport.found, [], 'a personal-space external code package also receives no Host connection or statement');
});

const OVERVIEW_ID = 'e4b1c7d2-6a3f-4e58-9b07-1d2c3a4f5e68';
// 113 item 20 S1: an installed code package writes its partition library only through the ExtensionHost's database bridge (`prepare`, then
// `writeNow`), so that is where a write of its overview table must join the overview index, as a built-in plugin's in-process write does:
// marked before it commits and read right after, with nothing asked of the plugin. A write the plugin's body throws in rolls back and
// leaves the overview as it was.
test('UPP-34 113 item 20 S1 an installed code package\'s write through the ExtensionHost bridge reaches the overview without a refresh; a rolled-back one leaves nothing', sandboxTimeout, async t => {
  const { host, refs: [reference], install, directory } = await hostWith(t, [DEMO_PROJECT_ID]);
  const partition = { version: 1, read_permission: 'ovwpart:read', write_permission: 'ovwpart:write', schema: OVERVIEW_TABLE_SQL };
  const permissions = ['storage:private', partition.read_permission, partition.write_permission];
  const insert = `tx.run("INSERT INTO ${OVERVIEW_TABLE} (kind, row_id, title, status, updated_at) VALUES ('task', ?, ?, 'open', '2026-12-04T09:00:00.000Z')", [input.text, input.text])`;
  await install(codePackage(OVERVIEW_ID, { permissions, databases: { partition }, overview: { kinds: ['task'] }, actions: {
    'ovw.tasks.add': { permissions, body: `await services.database.transaction(tx => { ${insert}; }); return true;` },
    'ovw.tasks.fail': { permissions, body: `await services.database.transaction(tx => { ${insert}; throw new Error("the body fails after its insert"); });` },
  } }));
  const client = host.actionClient(reference!), caller = { ...person(), permissions };
  const views = await operationsOf(client, caller, OVERVIEW_ID);
  const index = () => {
    const search = new DatabaseSync(homeSqlitePath(realpathSync(directory), 'search'), { readOnly: true });
    try {
      return {
        rows: search.prepare('SELECT partition_id, row_id FROM overview_rows WHERE plugin_id = ? ORDER BY row_id').all(OVERVIEW_ID).map(row => [row.partition_id, row.row_id]),
        dirty: search.prepare('SELECT dirty FROM overview_libraries WHERE plugin_id = ?').all(OVERVIEW_ID).map(row => Number(row.dirty)),
      };
    } finally { search.close(); }
  };
  assert.equal(await operate(client, caller, views, 'tasks.add', { text: 'bridged' }), true);
  assert.deepEqual(index(), { rows: [[DEMO_PROJECT_ID, 'bridged']], dirty: [0] }, 'the bridged write was marked before its commit and read right after it');
  await assert.rejects(operate(client, caller, views, 'tasks.fail', { text: 'rolled-back' }), { message: "the body fails after its insert" });
  assert.deepEqual(index(), { rows: [[DEMO_PROJECT_ID, 'bridged']], dirty: [0] }, 'a rolled-back write marks nothing and adds no row');
});

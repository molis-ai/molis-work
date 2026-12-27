import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { runningProjectPlatforms } from "../apps/local-host/dist/periodic-tasks.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  HOST_CONNECTION_CHANGED_EVENT, HOST_CONNECTIONS_OBSERVE_PERMISSION, HOST_EVENT_SOURCE, HOST_EVENT_TYPES, HOST_WORKSPACE_CHANGED_EVENT,
  type PluginDefinition, type PluginEventRecord, type PluginEventSubscribeDeclaration, type PluginManifest, type PluginPermissionDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  announceConnectionChanged, createPluginPlatform, DEMO_PROJECT_ID, ensureProjectPlugins, LocalProjectDatabase, openProjectVersionStores,
  releaseProjectPlugins, seedDemoBoard, servicePermission,
} from "@molis-ai/molis-work-app-local-host/testing";
import { CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, connectorManagementActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { PluginHostEvents, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { openTestHome } from "./fixtures/test-home.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// FI-4 platform half, S-54: a connection of the Home changing is announced as `host.connection.changed@1` (broadcast, permission
// `connections:observe`) to the installations of the projects whose platform runs now, with only the connection's id; what a subscriber
// does with it, and whether the connection is usable, it reads itself through `connectors.connection.availability`, which answers a plugin
// that holds the same permission with a yes or no and nothing else.

const S = "14b9ea49-4de3-49d6-95b8-989c1ffef489", V = "247108d5-0e91-4f2e-b9ad-8b268cde2da5", D = "4d0fe064-6745-4632-9d84-630fbee7c6ec";
const CHANGED: PluginEventSubscribeDeclaration = { event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1 };
const OBSERVE: PluginPermissionDeclaration = { permission: HOST_CONNECTIONS_OBSERVE_PERMISSION, reason: "连接变了就重读" };
const PAYLOAD = { connection_id: "conn-1" };

function manifestFor(pluginId: string, subscribes: PluginEventSubscribeDeclaration[], permissions: PluginPermissionDeclaration[]): PluginManifest {
  return { plugin_uuid: pluginId, name: pluginId,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    events: { publishes: [], subscribes }, actions: [] } as PluginManifest;
}

/** A plugin that records what it hears. */
function probe(pluginId: string, subscribes: PluginEventSubscribeDeclaration[], permissions: PluginPermissionDeclaration[]) {
  const heard: PluginEventRecord[] = [];
  const definition: PluginDefinition = { manifest: manifestFor(pluginId, subscribes, permissions), async start() {
    // A plugin that subscribes to nothing may not hand over a handler at all.
    return { views: [], actions: [], ...subscribes.length === 0 ? {} : { onEvent: async (record: PluginEventRecord) => { heard.push(record); } } };
  } };
  return { definition, heard };
}

async function platform(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "connection-changed-")), file = join(home, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID), privateStorage = new SqlitePluginPrivateStorage(store.db);
  // What each plugin holds is the person's switch in the permission service, as the Host's Runtime asks it (perm-11b).
  const permissions = testPermissionService();
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest), home: null,
    servicePermits: servicePermission(() => permissions, DEMO_PROJECT_ID) });
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const watcher = probe(S, [CHANGED], [OBSERVE]), switchedOff = probe(V, [CHANGED], [OBSERVE]), deaf = probe(D, [], []);
  const report = await running.start([watcher, switchedOff, deaf].map(item => (preinstalledEntry(running, item.definition))));
  assert.deepEqual(report.failed, [], JSON.stringify(report));
  const installOf = (pluginId: string) => running.runtime.list().find(install => install.plugin_id === pluginId)!;
  /** The person switching one permission of a plugin off in the permission service. */
  const switchOff = (pluginId: string, permission: string) => setServiceSwitch(permissions, pluginId, DEMO_PROJECT_ID, permission, false);
  return { running, watcher, switchedOff, deaf, installOf, switchOff };
}

test("RAC-493a S-54 a connection change goes only to a subscriber that holds connections:observe, declared and granted, and names only the connection", async t => {
  const { running, watcher, switchedOff, deaf, installOf, switchOff } = await platform(t);
  // An installation the person switched it off for in the permission service: still declared and installed with it, no longer held.
  await switchOff(V, OBSERVE.permission);
  assert.deepEqual(installOf(V).grants, [OBSERVE.permission]);

  assert.equal(running.hostEvents.broadcast({ event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1, payload: PAYLOAD }), 1);
  await running.hostEvents.drain();
  const [record] = watcher.heard;
  assert.equal(watcher.heard.length, 1);
  assert.equal(record!.event_type_id, HOST_CONNECTION_CHANGED_EVENT);
  assert.deepEqual(record!.payload, PAYLOAD);
  assert.deepEqual(Object.keys(record!.payload as object), ["connection_id"], "not whether it is usable, not its service, account or label");
  assert.equal(record!.source_plugin_id, HOST_EVENT_SOURCE);
  assert.equal(record!.source_install_id, HOST_EVENT_SOURCE);
  assert.equal(record!.correlation_id, null);
  assert.equal(record!.sequence, 0, "not in the event log");
  assert.deepEqual(switchedOff.heard, [], "declared but switched off");
  assert.deepEqual(deaf.heard, [], "does not subscribe");
  assert.deepEqual(running.events.log(DEMO_PROJECT_ID).filter(item => item.event_type_id.startsWith("host.")), []);
});

test("RAC-493a S-54 the type table fixes a connection change as a broadcast with its permission, and a Manifest that subscribes must declare it", async t => {
  const type = HOST_EVENT_TYPES.find(item => item.event_type_id === HOST_CONNECTION_CHANGED_EVENT);
  assert.deepEqual(type, { event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1, delivery: "broadcast", permission: HOST_CONNECTIONS_OBSERVE_PERMISSION });
  const { running, installOf } = await platform(t);
  assert.throws(() => running.hostEvents.notify({ plugin_id: S, install_id: installOf(S).install_id }, { event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1, payload: PAYLOAD }),
    { code: "plugin.event_type_invalid", text_key: "common.error.invalid", message: /host\.connection\.changed@1\b.*\bbroadcast\b/u });
  const parse = (permissions: PluginPermissionDeclaration[]) => parsePluginManifest(manifestFor(S, [CHANGED], permissions));
  assert.doesNotThrow(() => parse([OBSERVE]));
  for (const permissions of [[], [{ ...OBSERVE, permission: "workspace:read" }]]) {
    assert.throws(() => parse(permissions), declarationRefusal(/Subscribing to host event host\.connection\.changed@1 requires declaring permission connections:observe/));
  }
  assert.notEqual(HOST_CONNECTION_CHANGED_EVENT, HOST_WORKSPACE_CHANGED_EVENT);
});

/** The Host on a temporary Home, and the demo project's plugin platform running on that Home, with every broadcast it makes recorded. */
async function runningHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "connection-announce-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  seedDemoBoard(join(home, "project.sqlite"));
  const store = new LocalProjectDatabase(join(home, "project.sqlite")), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const, actions,
    capabilities: { async invoke<_I, O>(): Promise<O> { return { workspaces: [], selected: null } as O; } } };
  const heard: { host: PluginHostEvents; project: string | null; event: string; payload: unknown }[] = [];
  const original = PluginHostEvents.prototype.broadcast;
  t.mock.method(PluginHostEvents.prototype, "broadcast", function (this: PluginHostEvents, input: Parameters<typeof original>[0]) {
    if (input.event_type_id === HOST_CONNECTION_CHANGED_EVENT) heard.push({ host: this, project: DEMO_PROJECT_ID, event: input.event_type_id, payload: input.payload });
    return original.call(this, input);
  });
  /**
   * One announcement reaches every platform the project runs on (its own, and each per-partition plugin's instance, batch 107), one
   * broadcast each, one after another: they are one row here, and no platform hears one announcement twice.
   */
  const announced = () => {
    const rows: { hosts: Set<PluginHostEvents>; item: { project: string | null; event: string; payload: unknown } }[] = [];
    for (const { host, ...item } of heard) {
      const last = rows.at(-1);
      if (last && JSON.stringify(last.item) === JSON.stringify(item) && !last.hosts.has(host)) last.hosts.add(host);
      else rows.push({ hosts: new Set([host]), item });
    }
    return rows.map(row => row.item);
  };
  t.after(async () => { await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await host.close(); await rm(home, { recursive: true, force: true }); });
  return { home, host, ports, store, heard, get broadcasts() { return announced(); } };
}

test("RAC-493a S-54 a connection change is announced to the projects of that Home whose platform runs, starts none, and tells a released or another Home's nothing", async t => {
  const s = await runningHome(t);
  await announceConnectionChanged(s.home, "conn-1");
  assert.deepEqual(s.broadcasts, [], "no platform running: nothing is started to hear it");
  await ensureProjectPlugins(s.ports);
  const expected = (await runningProjectPlatforms(s.home)).map(({ platform }) => platform.hostEvents);
  assert.ok(expected.length > 1, "fixture includes distinct running recipients");
  await announceConnectionChanged(s.home, "conn-1");
  assert.equal(s.heard.length, expected.length, "one delivery to each running platform");
  for (const recipient of expected) assert.equal(s.heard.filter(item => item.host === recipient).length, 1);
  assert.deepEqual(s.broadcasts, [{ project: DEMO_PROJECT_ID, event: HOST_CONNECTION_CHANGED_EVENT, payload: { connection_id: "conn-1" } }]);
  await announceConnectionChanged(s.home + "-other", "conn-2");
  assert.equal(s.broadcasts.length, 1, "another Home's connection is no business of this Home's projects");
  await releaseProjectPlugins(s.store, DEMO_PROJECT_ID);
  await announceConnectionChanged(s.home, "conn-3");
  assert.equal(s.broadcasts.length, 1, "a released project does not run");
});

test("RAC-493a S-54 the Host's own connection changes announce themselves: disabling and removing a connection reach a running project, and a failed delivery does not fail the change", async t => {
  const s = await runningHome(t);
  await ensureProjectPlugins(s.ports);
  const client = s.host.homeActionClient();
  const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE] };
  const account = withConnectorConnections(s.home, store => store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-private-token" }));
  await client.invoke(caller, connectorManagementActions.control, { connection_id: account.connection_id, action: "disable" });
  assert.deepEqual(s.broadcasts.map(item => item.payload), [{ connection_id: account.connection_id }]);
  t.mock.method(PluginHostEvents.prototype, "broadcast", () => { throw new Error("delivery failed"); });
  const removed = await client.invoke(caller, connectorManagementActions.remove, { connection_id: account.connection_id }) as { removed: boolean };
  assert.equal(removed.removed, true, "the change is committed whether or not anyone could be told");
});

/** A plugin whose one action asks the Host whether a connection is usable, as the installation (plugin audience, its own grants). */
function asker(name: string, permissions: string[]) {
  const id = testPluginUuid(`com.example.${name}`);
  const action: ActionDefinition<{ connection_id: string }, unknown> = { capability_id: `${name}.ask`, operation: "command", action: {
    title: "Ask", description: "连接可用性探针", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: ["storage:private"],
    subject_kinds: [], input_schema: { type: "object", properties: { connection_id: { type: "string" } }, required: ["connection_id"] } } };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "actions:invoke", ...permissions].map(permission => ({ permission, reason: "连接可用性探针" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, actions: [action] },
  async start(context) {
    return { actions: [{ ...action, handle: async (_caller, raw) => context.services!.actions!.dependencies!.invoke(connectorManagementActions.availability, raw) }] };
  } };
  return { id, action, definition };
}

test("RAC-493a PW-6 PW-4 S-54 connectors.connection.availability answers a plugin in the project yes or no and nothing else, only for a connection bound to that plugin's own installation, unless the person denies it", async t => {
  const holder = asker("connholder", [HOST_CONNECTIONS_OBSERVE_PERMISSION]), without = asker("connwithout", []);
  // Both run in a project's partition (batch 109-3), each granted everything it declares.
  const served = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [holder.definition, without.definition] } } });
  const project = await served.createProject("Connection availability"), client = served.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["storage:private"] };
  await served.host.inspectActions(caller, project.reference);
  const installs: string[] = [];
  for (const probe of [holder, without]) {
    const installation = await partitionInstallation(served.host, project, probe.id);
    await installation.regrant(probe.definition.manifest.permissions.map(row => row.permission));
    installs.push(installation.install.install_id);
  }
  const ask = (probe: typeof holder, id: string) => client.invoke(caller, probe.action, { connection_id: id });
  const account = withConnectorConnections(served.home, store => store.createToken({ serviceId: "github", displayName: "Work account label", token: "fixture-private-token" }));
  const bind = (scopeId: string, pluginId = holder.id) => withConnectorConnections(served.home, store => store.bind({ scopeId, pluginId, slotId: "account", serviceId: "github", connectionId: account.connection_id }));
  // Batch 113 P3: the person's connections are Home-wide, not the space's. One bound to no slot of this plugin, or to a record of this
  // installation in another project, is answered as an unknown one is.
  assert.deepEqual(await ask(holder, account.connection_id), { connection_id: account.connection_id, available: false }, "a connection bound to no slot of the plugin");
  bind(pluginBindingScope({ install_id: installs[0]!, project_id: "another-project", record_key: "source-1" }));
  assert.deepEqual(await ask(holder, account.connection_id), { connection_id: account.connection_id, available: false }, "a connection bound in another project");
  bind(pluginBindingScope({ install_id: installs[0]! }));
  const answer = await ask(holder, account.connection_id);
  assert.deepEqual(answer, { connection_id: account.connection_id, available: true });
  assert.doesNotMatch(JSON.stringify(answer), /fixture-private-token|Work account label|github|credential_ref/);
  // PW-6: a plugin that never declared connections:observe is answered the same yes for the connection bound to it.
  bind(pluginBindingScope({ install_id: installs[1]! }), without.id);
  assert.deepEqual(await ask(without, account.connection_id), { connection_id: account.connection_id, available: true });
  withConnectorConnections(served.home, store => store.disconnect(account.connection_id));
  assert.deepEqual(await ask(holder, account.connection_id), { connection_id: account.connection_id, available: false });
  assert.deepEqual(await ask(holder, "no-such-connection"), { connection_id: "no-such-connection", available: false }, "an unknown connection is not told apart from an unusable one");
  await assert.rejects(ask(holder, "Bad Id!"), { code: "actions.input_invalid" });
  // 113 P 0a: the Host's permission service decides, not the permission the Manifest names. PW-6: in its own project a plugin that never
  // declared connections:observe is answered the same yes or no; PW-4: once the person denies it the action, it is refused and the action does not run.
  assert.deepEqual(await ask(without, account.connection_id), { connection_id: account.connection_id, available: false });
  await served.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${without.id}`, capability: capability.action(connectorManagementActions.availability.capability_id), origin: "explicit_grant", effect: "deny" });
  await assert.rejects(ask(without, account.connection_id), { code: "actions.plugin_permission" }, "PW-4 a plugin the person denied is refused");
  assert.deepEqual(await ask(holder, account.connection_id), { connection_id: account.connection_id, available: false }, "the other plugin is not");
  // Nobody but a plugin is an audience of the action, and a plugin's identity is the Host's to issue.
  const direct = (context: ActionCallContext) => client.invoke(context, connectorManagementActions.availability as ActionDefinition<{ connection_id: string }, unknown>, { connection_id: account.connection_id });
  for (const audience of ["user", "agent", "mcp", "workflow"] as const) {
    await assert.rejects(direct({ ...caller, audience, permissions: [HOST_CONNECTIONS_OBSERVE_PERMISSION, CONNECTOR_MANAGEMENT_READ] }), { code: "actions.forbidden" }, audience);
  }
  await assert.rejects(direct({ ...caller, actor_id: `plugin:${holder.id}`, audience: "plugin", permissions: [HOST_CONNECTIONS_OBSERVE_PERMISSION] }), { code: "host.plugin_caller_invalid" });
});

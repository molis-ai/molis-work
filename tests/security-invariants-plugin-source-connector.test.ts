import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { createGithubIntegrationPlugin, createGmailIntegrationPlugin } from "@molis-ai/molis-work-integration-catalog";
import { startFixture, tokenCard } from "./fixtures/integration-plugins.js";
import { createConnectorSourcePort, createPluginPlatform, homeIntegrationRegistry, IntegrationRegistry, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorPluginSlotActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { FEED_PLUGIN_ID, feedManifest, feedQueryActions, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderPort, PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding, IntegrationSourceBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorPullReceipt, ConnectorSignalDraft } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { assertPluginActionCurrent, createPluginConnectorSourceClient, runInPluginAction, type PluginConnectorPort } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath, resolveMolisWorkHome } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { payloadOf } from "./fixtures/code-package.js";
import { person } from "./fixtures/home-sandbox.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// FI-4 step 4c-4 (S-97 provisional, specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §12): `services.sourcePull.connector` lets a
// plugin pull an account source through the Home's integration registry. The account is the one the person bound to the plugin's `per_record`
// slot for that record (S-71); the plugin never names a connection or a credential. RAC-1020 (what the Runtime refuses before the Host is
// asked), RAC-1021 (a call that loses its authority), RAC-1022 (the Host's side: the binding, the registry, the receipt), RAC-1023 (through
// a real platform). RAC numbers are provisional until the coordinator assigns the range.

const PLUGIN = "67e5e95a-ccce-4727-a7c8-5b31ad6d204e", INSTALL = "plugin-install-connector-source", CONNECTIONS = "connections:use";
const FILES = "example:files:write";
const CONNECTOR = "sources:pull_connector", SECRET_VALUE = "fixture-token-value-for-s99-connector";
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

const manifest = {
  plugin_uuid: PLUGIN, name: "Connector source",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [{ permission: CONNECTIONS, reason: "连接服务测试声明" }, { permission: CONNECTOR, reason: "账号来源测试声明" }],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  connections: { slots: [{ slot_id: "github", service_id: "github", reason: "按来源取", binding: "per_record" }, { slot_id: "account", service_id: "github", reason: "读取账号" }] },
} as PluginManifest;

const EVENT: ConnectorRawEvent = { raw_event_id: "raw-1", provider_dedupe_id: "dedupe-1", occurred_at: "2026-10-26T01:00:00.000Z", observed_at: "2026-10-26T01:00:01.000Z", payload: { title: "t" } };
const DRAFT: ConnectorSignalDraft = { kind: "notification", occurred_at: EVENT.occurred_at, observed_at: EVENT.observed_at, payload: { title: "t" }, provenance: {} };
const RECEIPT: ConnectorPullReceipt = { receipt_id: "receipt-1", driver_id: "github", started_at: EVENT.observed_at, completed_at: EVENT.observed_at,
  result: { ok: true, mode: "live", events: [EVENT], cursor_after: "c1" } };

interface Calls { open: number; pull: number; adapt: number; accounts: number; saves?: unknown[] }
/** A Host side that counts what reaches it; `extra` replaces a method. */
function stub(calls: Calls, extra: Partial<PluginConnectorPort> = {}): PluginConnectorPort {
  return {
    async configure(request) { return request; },
    async pullConfigured() { calls.pull += 1; return RECEIPT; },
    async verifyDelivery() { throw new Error("Unexpected delivery retry"); },
    async open() { calls.open += 1; return { plugin_id: "07f1ab23-3499-4e60-b804-8c6150d9c277", version: "1.3.0" }; },
    async pull() { calls.pull += 1; return RECEIPT; },
    async saveAttachment(target, request, run, receive) {
      (calls.saves ??= []).push({ record_key: target.record_key, ...request });
      return receive((async function* () { yield Buffer.from("file"); })(), async () => { run.current(); });
    },
    async adapt() { calls.adapt += 1; return DRAFT; },
    async catalog() { return []; },
    async accounts(ids) { calls.accounts += 1; return Object.fromEntries(ids.map(id => [id, { bound: false, pullable: true, title: id === "github" ? "GitHub" : id }])); },
    ...extra,
  };
}
const fresh = (): Calls => ({ open: 0, pull: 0, adapt: 0, accounts: 0 });
const total = (calls: Calls) => calls.open + calls.pull + calls.adapt + calls.accounts;

interface Shape { declared?: string[]; held?: string[]; concurrent?: boolean; kind?: "query" | "command"; project_id?: string | null }

/** The plugin's client over `port`, and a way to run code as its own action with the given declarations. */
function rig(port: PluginConnectorPort, instance: { project_id?: string; plugin_id?: string; install_id?: string } = {}, connections = manifest.connections) {
  const install_id = instance.install_id ?? INSTALL;
  const state = { active: true, granted: true, allowed: true, abort: new AbortController(), beforeEffect: async (): Promise<void> => {
    if (!state.allowed) throw new ActionError("actions.forbidden", "调用已撤销", { text_key: "" });
  } };
  const granted: string[] = [], received: string[] = [];
  const client = createPluginConnectorSourceClient({ ...manifest, permissions: [...manifest.permissions, { permission: FILES, reason: "存附件" }], connections, plugin_uuid: instance.plugin_id ?? PLUGIN }, port, {
    files: { write_permission: FILES, async receive(relative, body, commit) { let byte_length = 0; for await (const part of body) byte_length += part.length; await commit(); received.push(relative); return { byte_length }; } }, install_id, installation_generation: "g1",
    ...(instance.project_id ? { project_id: instance.project_id } : {}),
    assertActive: () => { if (!state.active) throw new ActionError("actions.forbidden", "实例已停止", { text_key: "" }); },
    requireGrant: permission => { granted.push(permission); if (!state.granted) throw new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }); },
    // The Host asks a pure read as a read (总规范 §5.9 统筹口径二十四); here `granted` stands for the person's switch either way.
    requireRead: () => { if (!state.granted) throw new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }); } });
  const inAction = <T>(run: () => T, shape: Shape = {}): T => {
    const declared = shape.declared ?? [CONNECTIONS, CONNECTOR], held = shape.held ?? declared, kind = shape.kind ?? "command";
    const definition: ActionDefinition = { capability_id: "example.connector.pull", operation: kind, action: {
      title: "pull", description: "probe", scope: "project", kind: kind === "query" ? "query" : "operation", effect: kind === "query" ? "read" : "local_write", subject_kinds: [], audiences: ["user"],
      permissions: declared, ...(shape.concurrent === false ? {} : { scheduling: "concurrent" as const }), input_schema: { type: "object" } } };
    const project_id = shape.project_id === undefined ? "p-1" : shape.project_id;
    return runInPluginAction({ install_id, installation_generation: "g1", definition, caller: { permissions: held, project_id, signal: state.abort.signal,
      beforeEffect: () => state.beforeEffect(), query_only: kind === "query" ? true : undefined } as unknown as ActionExecutionContext }, run);
  };
  return { client, inAction, state, granted, received };
}
const pullRequest = { slot_id: "github", integration_id: "github", record_key: "src-1", cursor: null };
const saveRequest = { slot_id: "github", integration_id: "github", record_key: "src-1", item_id: "m1", attachment_id: "2", file: "attachments/m1/a" };
const adaptRequest = { slot_id: "github", integration_id: "github", record_key: "src-1", event: EVENT };

test("S-97 RAC-1020: connector pulls exist only inside the plugin's own concurrent call that declares and holds both permissions", async () => {
  const calls = fresh(), { client, inAction, state } = rig(stub(calls), { project_id: "p-1" });
  // Outside every call: `start`, a timer.
  await assert.rejects(client.pull(pullRequest), code("plugin.source_pull_connector_call_required"));
  await assert.rejects(client.open("github", "github"), code("plugin.source_pull_connector_call_required"));
  await assert.rejects(client.accounts(["github"]), code("plugin.source_pull_connector_call_required"));
  // Declared but not held, held but not declared, either of the two.
  for (const [declared, held] of [[[CONNECTIONS], [CONNECTIONS]], [[CONNECTOR], [CONNECTOR]], [[CONNECTIONS, CONNECTOR], [CONNECTIONS]], [[CONNECTIONS, CONNECTOR], [CONNECTOR]],
    [[CONNECTIONS, CONNECTOR], []], [[], [CONNECTIONS, CONNECTOR]]] as const) {
    await assert.rejects(inAction(() => client.pull(pullRequest), { declared: [...declared], held: [...held] }), code("plugin.source_pull_connector_permission_undeclared"), `${declared} / ${held}`);
    await assert.rejects(inAction(() => client.open("github", "github"), { declared: [...declared], held: [...held] }), code("plugin.source_pull_connector_permission_undeclared"), `${declared} / ${held}`);
    await assert.rejects(inAction(() => client.adapt(adaptRequest), { declared: [...declared], held: [...held] }), code("plugin.source_pull_connector_permission_undeclared"), `${declared} / ${held}`);
  }
  // Which accounts exist names no record and nothing of the account: a pure read (batch 113 P3, 总规范 §5.9 统筹口径二十四). Any call of this
  // installation may ask, its action naming the permissions or not; the person turning the connector permission off refuses it before the Host.
  const none = { github: { bound: false, pullable: true, title: "GitHub" } };
  assert.deepEqual(await inAction(() => client.accounts(["github"]), { declared: [CONNECTIONS], held: [CONNECTIONS] }), none);
  assert.deepEqual(await inAction(() => client.accounts(["github"]), { declared: [], held: [] }), none);
  state.granted = false;
  const asked = calls.accounts;
  await assert.rejects(inAction(() => client.accounts(["github"]), { declared: [CONNECTOR], held: [CONNECTOR] }), code("actions.forbidden"));
  assert.equal(calls.accounts, asked, "turned off: the Host is not asked");
  state.granted = true;
  assert.deepEqual(await inAction(() => client.accounts(["github"]), { declared: [CONNECTOR], held: [CONNECTOR] }), { github: { bound: false, pullable: true, title: "GitHub" } });
  const reached = calls.accounts;
  // A pull is concurrent and may write: a serial action and a read-only call are refused; adapting and asking are pure, so a read-only call may.
  await assert.rejects(inAction(() => client.pull(pullRequest), { concurrent: false }), code("plugin.source_pull_connector_action_not_concurrent"));
  await assert.rejects(inAction(() => client.pull(pullRequest), { kind: "query" }), code("plugin.source_pull_connector_read_only"));
  assert.deepEqual(await inAction(() => client.adapt(adaptRequest), { kind: "query" }), DRAFT);
  // Another installation's call cannot use this one's client.
  const other = rig(stub(fresh()), { install_id: "plugin-install-other", project_id: "p-1" });
  await assert.rejects(other.inAction(() => client.pull(pullRequest)), code("plugin.source_pull_connector_call_required"));
  assert.deepEqual([calls.open, calls.pull, calls.adapt, calls.accounts], [0, 0, 1, reached], "none of the refused calls reached the Host");
});

test("S-57 S-64 a file is saved only inside the plugin's own concurrent command that also holds the right to write its files, and nothing is kept once that is gone", async () => {
  const calls = fresh(), { client, inAction, state, granted, received } = rig(stub(calls), { project_id: "p-1" }), all = [CONNECTIONS, CONNECTOR, FILES];
  const save = (shape: Shape = {}, more = {}) => inAction(() => client.saveAttachment!({ ...saveRequest, ...more }), { declared: all, ...shape });
  await assert.rejects(client.saveAttachment!(saveRequest), code("plugin.source_pull_connector_call_required"));
  for (const lacking of all) for (const shape of [{ held: all.filter(one => one !== lacking) }, { declared: all.filter(one => one !== lacking), held: all }]) {
    await assert.rejects(save(shape), code("plugin.source_pull_connector_permission_undeclared"), lacking);
  }
  await assert.rejects(save({ concurrent: false }), code("plugin.source_pull_connector_action_not_concurrent"));
  await assert.rejects(save({ kind: "query" }), code("plugin.source_pull_connector_read_only"));
  for (const more of [{ connection_id: "c" }, { file: "" }, { item_id: 1 }, { slot_id: "account" }]) await assert.rejects(save({}, more), (error: unknown) => error instanceof ActionError && /^plugin\.source_pull_connector_(?:request_invalid|slot_undeclared)$/u.test(error.code));
  state.granted = false;
  await assert.rejects(save(), code("actions.forbidden"));
  state.granted = true;
  assert.equal(calls.saves, undefined, "none of these reached the Host");
  assert.deepEqual(await save(), { byte_length: 4 });
  assert.deepEqual(calls.saves, [{ record_key: "src-1", integration_id: "github", item_id: "m1", attachment_id: "2" }]);
  assert.ok(granted.includes("storage:private"));
  // Withdrawn while the file arrives: asked again after the last byte, before it is kept.
  const late = rig(stub(fresh(), { async saveAttachment(_target, _request, _run, receive) { return receive((async function* () { yield Buffer.from("file"); late.state.allowed = false; })(), async () => {}); } }), { project_id: "p-1" });
  await assert.rejects(late.inAction(() => late.client.saveAttachment!(saveRequest), { declared: all }), code("actions.forbidden"));
  assert.deepEqual([received, late.received], [["attachments/m1/a"], []]);
});

test("S-97 RAC-1020: the slot is the Manifest's per_record slot and the record is the call's project's; a request is closed and carries no account", async () => {
  const calls = fresh(), { client, inAction } = rig(stub(calls), { project_id: "p-1" });
  const refuses = async (request: unknown, expected: string, shape?: Shape) =>
    assert.rejects(inAction(() => client.pull(request as typeof pullRequest), shape), code(expected), JSON.stringify(request));
  // A slot that is not declared, one declared per installation, and a name that is not a name.
  for (const slot_id of ["other", "account", "", 7, null, undefined]) await refuses({ ...pullRequest, slot_id }, "plugin.source_pull_connector_slot_undeclared");
  await assert.rejects(inAction(() => client.open("account", "github")), code("plugin.source_pull_connector_slot_undeclared"));
  await assert.rejects(inAction(() => client.adapt({ ...adaptRequest, slot_id: "account" })), code("plugin.source_pull_connector_slot_undeclared"));
  // The record key and the project are those of `services.connections`.
  for (const record_key of ["", "a/b", "a:b", "x".repeat(129), 7, null, undefined]) await refuses({ ...pullRequest, record_key }, "plugin.connections_record_key_invalid");
  await refuses(pullRequest, "plugin.connections_project_required", { project_id: null });
  const elsewhere = rig(stub(calls), { project_id: "p-2" });
  await assert.rejects(elsewhere.inAction(() => elsewhere.client.pull(pullRequest), { project_id: "p-1" }), code("plugin.connections_project_required"));
  // No account in the request, however it is spelled: neither a field, nor a setting.
  for (const extra of [{ connection_id: "c1" }, { credential_ref: "ref" }, { token_refs: { access: "a" } }, { config: {} }, { headers: {} }, { url: "https://x.example" }, { source_id: "s" }]) {
    await refuses({ ...pullRequest, ...extra }, "plugin.source_pull_connector_request_invalid");
  }
  for (const key of ["token_refs", "connection_id", "credential_ref", "config", "_hidden", "Scope", "a-b", "", "x".repeat(33)]) {
    await refuses({ ...pullRequest, settings: { [key]: "v" } }, "plugin.source_pull_connector_request_invalid");
  }
  await refuses({ ...pullRequest, settings: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, "v"])) }, "plugin.source_pull_connector_request_invalid");
  for (const settings of [{ scope: 1 }, { scope: "x".repeat(513) }, { scope: { nested: "x" } }, [], "scope", null]) await refuses({ ...pullRequest, settings }, "plugin.source_pull_connector_request_invalid");
  for (const integration_id of ["", "Github", "git hub", "../github", "x".repeat(101), 7, null, undefined]) await refuses({ ...pullRequest, integration_id }, "plugin.source_pull_connector_request_invalid");
  for (const intent of [{ sync_mode: "" }, { sync_mode: 1 }, { sync_mode: "x".repeat(41) }, { connection: "c1" }, [], "normal"]) await refuses({ ...pullRequest, intent }, "plugin.source_pull_connector_request_invalid");
  await refuses({ ...pullRequest, cursor: "x".repeat(64 * 1024 + 1) }, "plugin.source_pull_connector_request_invalid");
  await refuses({ ...pullRequest, cursor: () => 1 }, "plugin.source_pull_connector_request_invalid");
  await refuses(null, "plugin.source_pull_connector_request_invalid");
  await refuses([], "plugin.source_pull_connector_request_invalid");
  // An event to adapt is the connector's own shape, bounded, and nothing else.
  for (const event of [null, {}, { ...EVENT, connection_id: "c1" }, { ...EVENT, raw_event_id: "" }, { ...EVENT, payload: [] }, { ...EVENT, payload: null },
    { ...EVENT, observed_at: 7 }, { ...EVENT, payload: { text: "x".repeat(1024 * 1024) } }]) {
    await assert.rejects(inAction(() => client.adapt({ ...adaptRequest, event } as typeof adaptRequest)), code("plugin.source_pull_connector_request_invalid"), JSON.stringify(event)?.slice(0, 80));
  }
  await assert.rejects(inAction(() => client.adapt({ ...adaptRequest, credential_ref: "r" } as typeof adaptRequest)), code("plugin.source_pull_connector_request_invalid"));
  // Only the services the Manifest declared a slot for can be asked about.
  for (const ids of [["gmail"], ["github", "gmail"], "github", [7], Array.from({ length: 65 }, () => "github"), null]) {
    await assert.rejects(inAction(() => client.accounts(ids as string[])), code("plugin.source_pull_connector_request_invalid"), JSON.stringify(ids)?.slice(0, 60));
  }
  assert.equal(total(calls), 0, "none of these reached the Host");
});

test("S-97 RAC-1020: what the Host's side returns is rebuilt, so no connection, reference or extra field reaches the plugin", async () => {
  // Variables, not literals: the extra fields are the point, and a literal would be refused for having them.
  const adapter = { plugin_id: "07f1ab23-3499-4e60-b804-8c6150d9c277", version: "1.3.0", connection_id: "c1", credential_ref: "ref" };
  const receipt = { ...RECEIPT, connection_id: "c1", credential_ref: "ref", token_refs: { access: "a" } };
  const accounts = { github: { bound: true, pullable: true, title: "GitHub", connection_id: "c1", display_name: "Work", credential_ref: "ref" } };
  const { client, inAction } = rig(stub(fresh(), { open: async () => adapter, pull: async () => receipt, accounts: async () => accounts }), { project_id: "p-1" });
  assert.deepEqual(await inAction(() => client.open("github", "github")), { adapter: { plugin_id: "07f1ab23-3499-4e60-b804-8c6150d9c277" } });
  assert.deepEqual(Object.keys(await inAction(() => client.pull(pullRequest))).sort(), ["completed_at", "driver_id", "receipt_id", "result", "started_at"]);
  assert.deepEqual(await inAction(() => client.accounts(["github"]), { declared: [CONNECTOR] }), { github: { bound: true, pullable: true, title: "GitHub" } });
  // What it gets is a copy: changing it changes nothing the Host's side holds.
  const answer = await inAction(() => client.pull(pullRequest));
  if (answer.result.ok) answer.result.events.length = 0;
  assert.equal(RECEIPT.result.ok && RECEIPT.result.events.length, 1);
});

test("S-97 120-4 an event that also says something to who waits for it is taken in by a plugin's source like any other, and its adapter is not told that", async () => {
  const given: unknown[] = [], { client, inAction } = rig(stub(fresh(), { adapt: async (_target, _integration, event) => { given.push(event); return DRAFT; } }), { project_id: "p-1" }), { event } = adaptRequest;
  assert.deepEqual(await inAction(() => client.adapt({ ...adaptRequest, event: { ...event, message: { kind: "mention", id: "1", what: "made" } } })), DRAFT);
  assert.deepEqual(given, [event]);
});

test("S-97 RAC-1021: a pull whose call is cancelled, revoked, stopped or refused by the action writes nothing after that and hands back no events", { timeout: 30_000 }, async t => {
  type State = ReturnType<typeof rig>["state"];
  const faults = [
    { name: "cancelled", invalidate: (state: State) => state.abort.abort(), refuses: (error: unknown) => error instanceof Error && error.name === "AbortError" },
    { name: "grant withdrawn", invalidate: (state: State) => { state.granted = false; }, refuses: code("actions.forbidden") },
    { name: "instance stopped", invalidate: (state: State) => { state.active = false; }, refuses: code("actions.forbidden") },
    { name: "beforeEffect refused", invalidate: (state: State) => { state.allowed = false; }, refuses: code("actions.forbidden") },
  ];
  for (const phase of ["before the Host is asked", "while the Host is pulling"] as const) for (const fault of faults) await t.test(`${fault.name} ${phase}`, async () => {
    const calls = fresh();
    let release!: () => void, entered!: () => void;
    const inside = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const { client, inAction, state } = rig(stub(calls, { async pull(_target, _request, run) {
      calls.pull += 1; entered();
      await held;
      // The Host's side checks again before it returns what it pulled.
      await run.beforeEffect();
      return RECEIPT;
    } }), { project_id: "p-1" });
    if (phase === "before the Host is asked") {
      fault.invalidate(state);
      await assert.rejects(inAction(() => client.pull(pullRequest)), fault.refuses);
      assert.equal(calls.pull, 0, "a refused call must not reach the Host");
    } else {
      const pending = inAction(() => client.pull(pullRequest));
      await inside;
      fault.invalidate(state); release();
      await assert.rejects(pending, fault.refuses);
      assert.equal(calls.pull, 1);
    }
  });
});

// ── The Host's side ──────────────────────────────────────────────────────────────────────────────────────────────────

function recordingSource(registry: IntegrationRegistry, sync?: (binding: IntegrationBinding) => void | Promise<void>) {
  const bindings: IntegrationBinding[] = [], syncs: IntegrationSourceBinding[] = [];
  // Pair each provider call with the account the Host resolved, even when two pulls overlap.
  const resolved = new AsyncLocalStorage<IntegrationSourceBinding>();
  const providerFor = (binding: IntegrationBinding): IntegrationProviderPort => {
    const account = resolved.getStore()!;
    bindings.push(binding);
    return {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "ok" }; },
      async sync() {
        syncs.push(account); await sync?.(binding);
        return { ok: true, mode: "live", items: [{ externalId: "n1", title: "Review requested", summary: "A pull request wants your review" }], cursor: "c1" };
      },
    };
  };
  const bindSource = registry.bind.bind(registry);
  registry.bind = (...args) => resolved.run(args[2], () => bindSource(...args));
  return { bindings, syncs, registry, providerFor };
}

/** A Home with the github slot of record src-1 in project p-1. */
async function hostRig(t: TestContext, options: { registry?: IntegrationRegistry; sync?: (binding: IntegrationBinding) => void | Promise<void> } = {}) {
  const home = await mkdtemp(join(tmpdir(), "connector-source-home-")), project_id = "p-1";
  t.after(() => rm(home, { recursive: true, force: true }));
  const { bindings, syncs, registry, providerFor } = recordingSource(options.registry ?? await homeIntegrationRegistry(home), options.sync);
  // Give the two sources stable fixture titles, independent of the names translated for the settings page.
  for (const create of [createGithubIntegrationPlugin, createGmailIntegrationPlugin]) {
    const definition = create({ providerFor }), { manifest } = definition;
    const connection_services = manifest.connection_services!.map(service => ({ ...service, title: service.service_id }));
    await startFixture(registry, { ...definition, manifest: { ...manifest, connection_services } }, project_id);
  }
  const port = createConnectorSourcePort({ home, partitionId: project_id, registry: async () => registry });
  const target = { plugin_id: PLUGIN, install_id: INSTALL, slot_id: "github", service_id: "github", project_id, record_key: "src-1" };
  const retained: Array<() => void> = [];
  const run = { signal: new AbortController().signal, current() {}, async beforeEffect() {}, retainProvider(validate: () => void) { retained.push(validate); } };
  const connect = (serviceId = "github") => withConnectorConnections(home, store => store.createToken({ serviceId, displayName: "Work", token: SECRET_VALUE }));
  const bind = (connectionId: string, scope = target, serviceId = "github") => withConnectorConnections(home, store => store.bind({
    scopeId: pluginBindingScope({ install_id: scope.install_id, project_id: scope.project_id, record_key: scope.record_key }), pluginId: scope.plugin_id, slotId: scope.slot_id, serviceId, connectionId }));
  const switchAccount = (from: string, to: string) => withConnectorConnections(home, store => store.bind({
    scopeId: pluginBindingScope(target), pluginId: target.plugin_id, slotId: target.slot_id, serviceId: "github", connectionId: to, expectedConnectionId: from }));
  const request = { integration_id: "github", cursor: null as unknown };
  return { home, port, target, run, retained, connect, bind, switchAccount, request, bindings, syncs, registry };
}
const needsAuth = (receipt: ConnectorPullReceipt) => !receipt.result.ok && receipt.result.failure === "needs_auth";

test("S-97 S-71 E2 Feed binds and pulls an installed catalog source only for the person's record and while its provider is installed", async t => {
  const h = await openTestHome(t), project = await h.createProject("Catalog accounts", ["feed", "inbox"].map(builtinPluginUuid));
  const client = typedActionClient(h.host.actionClient(project.reference));
  const installer = person(project.project_id), owner = { ...await h.host.localPersonContext(project.reference), locale: "ja" as const };
  const service = "field-notes", integration_id = "new-observations", secondSource = "field-reports", nonSource = "archived-documents";
  const base = integrationPackage(undefined, { serviceId: service, integrationId: integration_id, connectionsUse: true }).payload.manifest;
  const provider = { ...base, connection_services: [...base.connection_services!, { ...base.connection_services![0]!, service_id: nonSource }],
    integrations: [...base.integrations!, { kind: "source" as const, service_id: service, integration_id: secondSource },
      { kind: "document_import" as const, service_id: nonSource, integration_id: nonSource, document_source: nonSource, connection_methods: ["token" as const] }] };
  // The installed driver asks its scoped account client which account the person selected. Only the resulting event goes to Feed.
  const entry = `export default { start() { function source({ source_id }) {
    return { connector_driver: { driver_id: "observations", async health() { return { ok: true, status: "connected" }; },
      async poll(_request, control) {
        const account = await control.account.describe(), at = new Date().toISOString();
        return { ok: true, mode: "live", cursor_after: source_id, events: [{ raw_event_id: source_id, provider_dedupe_id: source_id,
          occurred_at: at, observed_at: at, payload: { externalId: source_id, title: account.display_name, summary: source_id } }] };
      } },
      signal_adapter: { adapter: { plugin_id: ${JSON.stringify(base.plugin_uuid)} }, toSignalDraft(event) {
        return { kind: "update", occurred_at: event.occurred_at, observed_at: event.observed_at, payload: event.payload, provenance: {} };
      } } };
  }
  return { sources: { "${integration_id}": source, "${secondSource}": source },
    documents: { "${nonSource}": { async read({ url }) {
      return { title: "Archived document", content: "Field notes", source_url: url, source_id: "archive", format: "text", warnings: [] };
    } } } }; } };`;
  const offers = async () => (await client.invoke(owner, feedQueryActions.connections, {})).others ?? [];
  assert.ok(!(await offers()).some(row => row.service_id === service));
  const { preview_id } = await client.invoke(installer, pluginInstallActions.preview, { bundle: { payload: payloadOf(provider, { "index.mjs": entry }) } });
  await client.invoke(installer, pluginInstallActions.confirm, { preview_id, consent: true });
  const accountName = "観測用アカウント";
  const { connection } = await h.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections",
    { ...await tokenCard(h.home, service), display_name: accountName, token: SECRET_VALUE });
  assert.ok((await offers()).some(row => row.service_id === service && row.integration_id === integration_id && row.bound));
  const name = "観測  メモ";
  const { source } = await client.invoke(owner, feedSourceActions.add_account, { service, integration_id, name });
  const second = await client.invoke(owner, feedSourceActions.add_account, { service, integration_id: secondSource, name });
  assert.equal(source.name, name);
  assert.notEqual(second.source.source_id, source.source_id);
  const record = { plugin_id: FEED_PLUGIN_ID, install_id: FEED_PLUGIN_ID, slot_id: service, service_id: service, record_key: source.source_id, connection_id: connection.connection_id };
  const api = `/projects/${project.project_id}/api/host`;
  const { page_id } = await h.web.post<{ page_id: string }>(api + "/plugin-pages", { plugin_id: FEED_PLUGIN_ID });
  const picked = await fetch(h.origin + api + "/plugin-page-slot", { method: "POST", headers: { origin: h.origin, "content-type": "application/json",
    "x-molis-context-page": page_id, "x-molis-work-control-token": h.controlToken, "x-molis-work-idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ mode: "bind", slot_id: service, record_key: source.source_id, connection_id: connection.connection_id }) });
  assert.equal(picked.status, 200, await picked.clone().text());
  assert.equal((await picked.json()).connection.connection_id, connection.connection_id);
  const pulled = await client.invoke(owner, feedSourceActions.sync, { source_id: source.source_id });
  assert.equal(pulled.run.outcome, "completed");
  assert.ok((await client.invoke(owner, feedQueryActions.snapshot, {})).items.some(item => item.source_id === source.source_id && item.title === accountName));

  const port = createConnectorSourcePort({ home: h.home, partitionId: project.project_id, registry: () => homeIntegrationRegistry(h.home) });
  const other = rig(port, { project_id: project.project_id, plugin_id: FEED_PLUGIN_ID, install_id: "another-installation" }, feedManifest.connections);
  const request = { slot_id: service, integration_id, record_key: source.source_id, cursor: null };
  const pull = (input: typeof request) => other.inAction(() => other.client.pull(input), { project_id: project.project_id });
  assert.ok(needsAuth(await pull(request)), "the identical project, slot and record do not share another installation's account");
  assert.ok(!(await offers()).some(row => row.service_id === nonSource));
  await assert.rejects(client.invoke(owner, connectorPluginSlotActions.bindRecord, { ...record, service_id: nonSource, slot_id: nonSource }), code("connector.plugin_slots.slot_undeclared"));
  await assert.rejects(pull({ ...request, slot_id: nonSource, integration_id: nonSource }), code("connector.source_pull.integration_unavailable"));
  await assert.rejects(pull({ ...request, integration_id: nonSource }), code("connector.source_pull.integration_unavailable"));

  const { plugins } = await client.invoke(installer, pluginInstallActions.installed, {});
  const target = plugins.find(row => row.plugin_id === provider.plugin_uuid)?.uninstall_target;
  assert.ok(target);
  await h.web.post(`/projects/${project.project_id}/api/plugin-trust/installed/uninstall`, { plugin_id: provider.plugin_uuid, keep_data: true, target });
  assert.ok(!(await offers()).some(row => row.service_id === service));
  await assert.rejects(client.invoke(owner, connectorPluginSlotActions.bindRecord, record), code("connector.plugin_slots.slot_undeclared"));
  // Even the installation that still has the person's binding cannot use the withdrawn service.
  const feed = rig(port, { project_id: project.project_id, plugin_id: FEED_PLUGIN_ID, install_id: FEED_PLUGIN_ID }, feedManifest.connections);
  await assert.rejects(feed.inAction(() => feed.client.pull(request), { project_id: project.project_id }), code("connector.source_pull.integration_unavailable"));
});

test("S-97 RAC-1022: a record's pull uses the account the person bound to it, resolved by the platform, and the receipt names none of it", { timeout: 60_000 }, async t => {
  const f = await hostRig(t), account = f.connect();
  f.bind(account.connection_id);
  const receipt = await f.port.pull(f.target, f.request, f.run);
  assert.equal(receipt.result.ok, true);
  assert.equal(receipt.result.ok && receipt.result.events.length, 1);
  assert.equal(f.bindings[0]!.connection_id, null);
  assert.equal(f.bindings[0]!.credential_ref, null);
  assert.equal(f.syncs.length, 1);
  assert.equal(f.syncs[0]!.connection_id, account.connection_id);
  assert.equal(f.syncs[0]!.credential_ref, account.credential_ref);
  assert.equal(f.syncs[0]!.source_id, "src-1");
  assert.ok(account.credential_ref);
  const text = JSON.stringify(receipt);
  for (const secret of [account.connection_id, account.credential_ref!, SECRET_VALUE, "token_refs"]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(Object.keys(receipt).sort(), ["completed_at", "driver_id", "receipt_id", "result", "started_at"]);
});

test("S-97 a pending delivery keeps its original account and scope through commit, without another poll", async t => {
  const f = await hostRig(t), first = f.connect(), other = f.connect();
  f.bind(first.connection_id);
  const { client, inAction, state } = rig(f.port, { project_id: f.target.project_id });
  const settings = { scope: "selected" };
  let marker = "";
  const receipt = await inAction(() => client.pull({ ...pullRequest, settings }, { onDeliveryScope: value => { marker = value; } }));
  assert.ok(receipt.result.ok && marker);
  assert.equal(JSON.stringify(receipt).includes(marker), false);
  assert.deepEqual(Object.keys(receipt).sort(), ["completed_at", "driver_id", "receipt_id", "result", "started_at"]);
  const check = { slot_id: f.target.slot_id, integration_id: f.request.integration_id, record_key: f.target.record_key, settings, delivery_scope: marker };
  const retry = () => client.verifyDelivery(check);
  const changed = code("connector.source_pull.connection_changed");
  const save = () => assertPluginActionCurrent({ install_id: INSTALL, installation_generation: "g1" });
  withConnectorConnections(f.home, store => store.rename(first.connection_id, "Other label"));
  await inAction(async () => { await retry(); save(); });
  await assert.rejects(inAction(() => client.verifyDelivery({ ...check, settings: { scope: "other" } })), changed);
  await assert.rejects(inAction(retry, { held: [CONNECTOR] }), code("plugin.source_pull_connector_permission_undeclared"));
  await assert.rejects(inAction(retry, { kind: "query" }), code("plugin.source_pull_connector_read_only"));
  await inAction(async () => {
    await retry();
    state.granted = false;
    assert.throws(save, code("actions.forbidden"));
    state.granted = true;
  });
  await inAction(async () => {
    await retry();
    f.switchAccount(first.connection_id, other.connection_id);
    f.switchAccount(other.connection_id, first.connection_id);
    assert.throws(save, changed);
  });
  f.switchAccount(first.connection_id, other.connection_id);
  await assert.rejects(inAction(retry), changed);
  f.switchAccount(other.connection_id, first.connection_id);
  await inAction(async () => { await retry(); save(); });
  withConnectorConnections(f.home, store => store.replaceToken(first.connection_id, SECRET_VALUE + "-new"));
  await assert.rejects(inAction(retry), changed);
  assert.equal(f.syncs.length, 1);
});

test("S-97 RAC-1022: a record with no usable account is a needs_auth receipt and the provider is never called", { timeout: 60_000 }, async t => {
  const f = await hostRig(t), account = f.connect(), other = f.connect();
  f.bind(account.connection_id);
  // Another record, project, installation or plugin: the binding is not theirs.
  for (const target of [{ ...f.target, record_key: "src-2" }, { ...f.target, record_key: "src" }, { ...f.target, project_id: "p-2" }, { ...f.target, install_id: `${INSTALL}x` },
    { ...f.target, plugin_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458" }, { ...f.target, slot_id: "other" }]) {
    assert.equal(needsAuth(await f.port.pull(target, f.request, f.run)), true, JSON.stringify(target));
  }
  // A binding of an account that is not of the slot's service, one that was disconnected, one that was switched off.
  f.bind(other.connection_id, { ...f.target, record_key: "src-3" }, "github");
  withConnectorConnections(f.home, store => store.disconnect(other.connection_id));
  assert.equal(needsAuth(await f.port.pull({ ...f.target, record_key: "src-3" }, f.request, f.run)), true, "disconnected");
  assert.equal(f.syncs.length, 0, "the provider was not called once");
  // Once the person binds one, it works; after the person takes it away, it stops.
  assert.equal((await f.port.pull(f.target, f.request, f.run)).result.ok, true);
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  assert.equal(needsAuth(await f.port.pull(f.target, f.request, f.run)), true);
  assert.equal(f.syncs.length, 1);
});

test("S-97 RAC-1022: a Home that never saved an account answers needs_auth without creating the connections registry", { timeout: 60_000 }, async t => {
  // Give the port a catalog without writing any service or account tables in the Home under test.
  const f = await hostRig(t, { registry: new IntegrationRegistry() });
  assert.equal(needsAuth(await f.port.pull(f.target, f.request, f.run)), true);
  assert.deepEqual(await f.port.accounts(["github", "gmail"]), { github: { bound: false, pullable: true, title: "github" }, gmail: { bound: false, pullable: true, title: "gmail" } });
  assert.equal(existsSync(homeSqlitePath(f.home, "connectors")), false);
  if (existsSync(homeSqlitePath(f.home, "home"))) {
    const db = new DatabaseSync(homeSqlitePath(f.home, "home"), { readOnly: true });
    try { assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_connections'").get(), undefined); } finally { db.close(); }
  }
});

test("S-97 RAC-1022: the integration must be a registered source of the slot's service, and settings cannot carry the account", { timeout: 60_000 }, async t => {
  const f = await hostRig(t), account = f.connect();
  f.bind(account.connection_id);
  const unavailable = code("connector.source_pull.integration_unavailable");
  await assert.rejects(f.port.pull(f.target, { ...f.request, integration_id: "gmail" }, f.run), unavailable);
  await assert.rejects(f.port.pull(f.target, { ...f.request, integration_id: "nothing" }, f.run), unavailable);
  await assert.rejects(f.port.pull({ ...f.target, service_id: "gmail" }, f.request, f.run), unavailable);
  await assert.rejects(f.port.open("gmail", "github"), unavailable);
  await assert.rejects(f.port.adapt({ ...f.target, service_id: "gmail" }, "github", EVENT), unavailable);
  assert.equal(f.syncs.length, 0);
  // A Host asked anyway drops the names that belong to the account.
  await f.port.pull(f.target, { ...f.request, settings: { scope: "inbox", connection_id: "someone-else", credential_ref: "ref", token_refs: "x", config: "x" } }, f.run);
  assert.deepEqual(f.syncs[0]!.config, { scope: "inbox" });
  assert.equal(f.syncs[0]!.connection_id, account.connection_id);
});

test("S-97 RAC-1022: an account changed in the middle of a pull is refused, and the events of two accounts are never mixed", { timeout: 60_000 }, async t => {
  let swap: (() => void) | undefined;
  const f = await hostRig(t, { sync: () => swap?.() }), first = f.connect(), second = f.connect();
  f.bind(first.connection_id);
  // BL-921: retrying the current account with a precondition leaves its in-flight pull alive.
  swap = () => f.switchAccount(first.connection_id, first.connection_id);
  await f.port.pull(f.target, f.request, f.run);
  swap = () => f.switchAccount(first.connection_id, second.connection_id);
  await assert.rejects(f.port.pull(f.target, f.request, f.run), { code: "connector.request.changed", text_key: "workbench.connectors.error.request-binding-changed" });
  // A disconnect aborts the requests in flight on that account itself, before the platform's own recheck.
  swap = () => withConnectorConnections(f.home, store => store.disconnect(second.connection_id));
  await assert.rejects(f.port.pull(f.target, f.request, f.run), { code: "connector.request.changed", text_key: "workbench.connectors.error.request-changed" });
  assert.equal(f.syncs.length, 3);
});

function pullBarrier() {
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { reached, release, async hold() { entered(); await wait; } };
}

test("S-97 FI-C-01: binding changes during registry bind or the final authorization wait send nothing", { timeout: 60_000 }, async t => {
  for (const at of ["bind", "beforeEffect"]) for (const change of ["unbind", "swap", "project"]) {
    await t.test(`${at}/${change}`, async t => {
      const f = await hostRig(t), account = f.connect(), other = f.connect(), gate = pullBarrier();
      f.bind(account.connection_id);
      if (at === "bind") {
        const bind = f.registry.bind.bind(f.registry);
        f.registry.bind = async (...args) => { const bound = await bind(...args); await gate.hold(); return bound; };
      } else f.run.beforeEffect = gate.hold;
      const pending = f.port.pull(f.target, f.request, f.run);
      const rejected = assert.rejects(pending, { code: "connector.request.changed", text_key: "workbench.connectors.error.request-binding-changed" });
      try {
        await gate.reached;
        withConnectorConnections(f.home, store => {
          if (change === "unbind") store.unbind(pluginBindingScope(f.target), PLUGIN, "github");
          else if (change === "swap") f.switchAccount(account.connection_id, other.connection_id);
          else store.forgetProjectBindings(f.target.project_id);
        });
      } finally { gate.release(); }
      await rejected;
      assert.equal(f.syncs.length, 0, "the old account never entered its provider");
    });
  }
});

/** The registry's binding for this rig, with its driver's poll replaced: what a provider's own code could answer or throw. */
function withPoll(f: Awaited<ReturnType<typeof hostRig>>, poll: () => Promise<ConnectorPullReceipt["result"]>) {
  const bind = f.registry.bind.bind(f.registry);
  f.registry.bind = async (...args) => { const bound = await bind(...args); return { ...bound, connector_driver: { ...bound.connector_driver, poll } }; };
}

test("S-97 J2A-01: a provider event without its ids, real times or an object payload fails the whole pull", { timeout: 60_000 }, async t => {
  const good: ConnectorRawEvent = { raw_event_id: "e1", provider_dedupe_id: "d1", occurred_at: "2026-11-30T00:00:00.000Z", observed_at: "2026-11-30T00:00:01.000Z", payload: { title: "ok" } };
  const bad: Array<[string, unknown]> = [["blank id", { ...good, raw_event_id: " " }], ["no dedupe id", { ...good, provider_dedupe_id: undefined }],
    ["not a date", { ...good, occurred_at: "not-a-date" }], ["no observed time", { ...good, observed_at: "" }], ["array payload", { ...good, payload: [] }],
    ["null payload", { ...good, payload: null }], ["not an event", "event"]];
  for (const [name, event] of bad) {
    await t.test(name, async t => {
      const f = await hostRig(t), account = f.connect();
      f.bind(account.connection_id);
      withPoll(f, async () => ({ ok: true, mode: "live", events: [good, event as ConnectorRawEvent], cursor_after: null }));
      await assert.rejects(f.port.pull(f.target, f.request, f.run), { code: "connector.source_pull.provider_invalid" });
    });
  }
  await t.test("no result at all", async t => {
    const f = await hostRig(t), account = f.connect();
    f.bind(account.connection_id);
    // A driver is plugin code: what it hands back is parsed data, not a typed value, so `null` arrives the way a plugin would send it.
    withPoll(f, async () => JSON.parse("null"));
    await assert.rejects(f.port.pull(f.target, f.request, f.run), { code: "connector.source_pull.provider_invalid" });
  });
  const f = await hostRig(t), account = f.connect();
  f.bind(account.connection_id);
  withPoll(f, async () => ({ ok: true, mode: "live", events: [good], cursor_after: null }));
  const receipt = await f.port.pull(f.target, f.request, f.run);
  assert.deepEqual(receipt.result.ok && receipt.result.events, [good], "a well-formed event is handed on");
});

test("S-97 a malformed source receipt is neither an empty page nor a declared provider failure", async t => {
  const f = await hostRig(t), account = f.connect();
  f.bind(account.connection_id);
  let answer: unknown;
  withPoll(f, async () => answer as ConnectorPullReceipt["result"]);
  const empty = { ok: true, mode: "live", events: [], cursor_after: null };
  const refused = { ok: false, mode: "live", failure: "network", message: "Timed out" };
  const details = { outcome: "completed", requirement_met: true, receipts: [], budget: {}, warnings: [] };
  for (answer of [{}, { ...empty, ok: "false" }, { ...empty, mode: "unknown" }, { ok: true, mode: "live", events: [] },
    { ...empty, more: "false" }, { ...empty, events: new Array(1) }, { ...empty, events: [{ ...EVENT, evidence: {} }] },
    { ...empty, events: [{ ...EVENT, material: { text: "body", content_type: "text/plain", provenance: [] } }] },
    { ...empty, events: [{ ...EVENT, version: false }] }, { ...empty, details: { ...details, recovery: "skip" } },
    { ...empty, details: { ...details, warnings: null } }, { ...empty, details: { ...details, receipts: [false] } },
    { ...refused, failure: "unknown" }, { ...refused, message: null }, { ...refused, mode: "fixture" }, { ...refused, http_status: "502" },
    { ...refused, action: true }, { ...refused, retry_after_at: 500 }]) {
    await assert.rejects(f.port.pull(f.target, f.request, f.run), { code: "connector.source_pull.provider_invalid",
      text_key: "workbench.connectors.error.source-failed" }, JSON.stringify(answer));
  }
  for (answer of [empty, { ...empty, mode: "fixture", details }, refused, { ...refused, failure: "stale_history", cursor_after: "checkpoint" }]) {
    assert.deepEqual((await f.port.pull(f.target, f.request, f.run)).result, answer);
  }
});

test("S-97 C-02: what a provider's driver throws leaves as a fixed failure, never with the token or URL it carried", { timeout: 60_000 }, async t => {
  const leaks = [new Error(`GET https://work:${SECRET_VALUE}@api.example.com/notifications failed`),
    new ActionError("actions.invalid", `token ${SECRET_VALUE} refused by https://api.example.com/?access_token=${SECRET_VALUE}`, { text_key: "" }), `raw ${SECRET_VALUE}`];
  for (const thrown of leaks) {
    const f = await hostRig(t), account = f.connect();
    f.bind(account.connection_id);
    withPoll(f, async () => { throw thrown; });
    const error = await f.port.pull(f.target, f.request, f.run).then(() => assert.fail("the pull must fail"), (caught: unknown) => caught as ActionError);
    assert.equal(error.code, "connector.source_pull.provider_failed");
    const text = `${error.message} ${JSON.stringify(error)} ${String(error.stack)}`;
    for (const secret of [SECRET_VALUE, "api.example.com", account.connection_id]) assert.equal(text.includes(secret), false, secret);
  }
});

test("S-97 FI-C-01: ABA never revives an old pull and does not cancel another record on the same account", { timeout: 60_000 }, async t => {
  for (const via of ["unbind", "other-account"]) await t.test(via, async t => {
    const gate = pullBarrier(); let first = true;
    const f = await hostRig(t, { sync: async binding => { if (binding.source_id === "src-1" && first) { first = false; await gate.hold(); } } });
    const a = f.connect(), b = f.connect(), other = { ...f.target, record_key: "src-other" };
    f.bind(a.connection_id); f.bind(a.connection_id, other);
    const old = f.port.pull(f.target, f.request, f.run);
    const rejected = assert.rejects(old, { code: "connector.request.changed", text_key: "workbench.connectors.error.request-binding-changed" });
    try {
      await gate.reached;
      if (via === "unbind") {
        withConnectorConnections(f.home, store => store.unbind(pluginBindingScope(f.target), PLUGIN, "github"));
        f.bind(a.connection_id);
      } else {
        f.switchAccount(a.connection_id, b.connection_id);
        f.switchAccount(b.connection_id, a.connection_id);
      }
      assert.equal((await f.port.pull(other, f.request, f.run)).result.ok, true, "another slot on A remains authorized");
    } finally { gate.release(); }
    await rejected;
    assert.equal((await f.port.pull(f.target, f.request, f.run)).result.ok, true, "a new pull may use the newly bound A");
    assert.equal(f.syncs.length, 3);
  });
});

test("S-97 RAC-1022: adapting uses the registry's adapter with no account, and accounts answers only whether the Home has one", { timeout: 60_000 }, async t => {
  const f = await hostRig(t);
  // The installed adapter as its Manifest says it now: the version moves with the package (1.4.0 since W5-11 slice 4), the assertion does not.
  assert.deepEqual(await f.port.open("github", "github"), { plugin_id: "07f1ab23-3499-4e60-b804-8c6150d9c277" });
  const draft = await f.port.adapt(f.target, "github", { ...EVENT, payload: { externalId: "n1", title: "Review requested", summary: "s" } });
  assert.equal(typeof draft.kind, "string");
  assert.equal(f.bindings.at(-1)!.connection_id, null, "adapting touched no account");
  assert.deepEqual(await f.port.accounts(["github", "gmail"]), { github: { bound: false, pullable: true, title: "github" }, gmail: { bound: false, pullable: true, title: "gmail" } });
  // The Home's own question (is there a GitHub or Gmail account at all), not the record's: the answer is a boolean and names nothing.
  const account = f.connect();
  const answer = await f.port.accounts(["github", "gmail"]);
  assert.deepEqual(answer, { github: { bound: true, pullable: true, title: "github" }, gmail: { bound: false, pullable: true, title: "gmail" } });
  assert.equal(JSON.stringify(answer).includes(account.connection_id), false);
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  assert.deepEqual(await f.port.accounts(["github"]), { github: { bound: false, pullable: true, title: "github" } });
});

// ── Through a real platform ──────────────────────────────────────────────────────────────────────────────────────────

test("S-97 RAC-1023: through the platform, a plugin pulls with the person's binding only, an installation without the permission gets no connector, and another installation's binding is not its own", { timeout: 120_000 }, async t => {
  let stop = async () => {}; t.after(() => stop());
  const home = resolveMolisWorkHome(), test_ = await openTestHome(t);
  const project = await test_.createProject("Connector source", [builtinPluginUuid("feed")]), reference = project.reference;
  const runtime = await test_.host.withProject(reference, runtime => runtime);
  const { syncs, registry, providerFor } = recordingSource(await homeIntegrationRegistry(home));
  await startFixture(registry, createGithubIntegrationPlugin({ providerFor }), reference.project_id);
  const owned = new Set<string>(), registryActions = test_.host.actionRegistry(reference);
  const client = { ...test_.host.actionClient(reference), ...test_.host.syncActionClient(reference) };
  const ports = { db: runtime.store.db, appendEvent: (event: Parameters<typeof runtime.store.appendEvent>[0]) => runtime.store.appendEvent(event), eventCursor: (id: string) => runtime.store.eventCursor(id) };
  const platform = createPluginPlatform({ db: runtime.store.db, project_id: reference.project_id, actor_id: "fixture-person", actions: { registry: registryActions, client, project_id: reference.project_id }, home: null,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set() {}, delete: () => false }),
    sourcePullIntegrations: async () => registry });
  stop = async () => {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (owned.has(record.plugin_id) && record.state === "running") await platform.runtime.stop(record.install_id);
  };
  const start = async (name: string, permissions: string[]) => {
    const id = testPluginUuid(`com.example.${name}`);
    owned.add(id);
    const run: ActionDefinition<Record<string, never>, unknown> = { capability_id: `${name}.run`, operation: "command", action: { title: "run", description: "Pulls an account source",
      scope: "project", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user"], permissions, scheduling: "concurrent", input_schema: { type: "object" }, output_schema: {} } };
    const contexts: Array<{ services: PluginHostServices | undefined }> = [];
    let work: (services: PluginHostServices, caller: ActionExecutionContext) => Promise<unknown> = async () => null;
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: permissions.map(permission => ({ permission, reason: "Pull an account source" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [run],
      connections: { slots: [{ slot_id: "github", service_id: "github", reason: "按来源取", binding: "per_record" }] } },
    async start(value) { contexts.push({ services: value.services }); return { actions: [{ ...run, handle: (caller: ActionExecutionContext) => work(value.services!, caller) }] }; } };
    const report = await platform.start([preinstalledEntry(platform, definition)]); assert.deepEqual(report.failed, []);
    await test_.withCatalog({ homeDirectory: test_.home }, catalog =>
      catalog.addProjectPlugin({ project_id: reference.project_id, plugin_id: id, actor_id: "owner" }));
    const install = platform.runtime.list().find(record => record.plugin_id === id)!;
    const user = (held: string[]): ActionCallContext => ({ actor_id: "owner", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: held });
    return { install, services: () => contexts.at(-1)!.services!, in: (body: typeof work) => { work = body; return client.invoke(user(permissions), run, {}); } };
  };
  const both = await start("connsrcboth", [CONNECTIONS, CONNECTOR]), onlyConnections = await start("connsrcnone", [CONNECTIONS]), second = await start("connsrcsecond", [CONNECTIONS, CONNECTOR]);
  assert.equal(onlyConnections.services().sourcePull, undefined);
  assert.deepEqual(Object.keys(both.services().sourcePull!), ["connector"]);
  // The person can retry a pending delivery within its original scope (specs/ux-walkthrough-repairs/spec.md).
  assert.deepEqual(Object.keys(both.services().sourcePull!.connector!).sort(), ["accounts", "adapt", "catalog", "configure", "open", "pull", "verifyDelivery"]);
  const request = { slot_id: "github", integration_id: "github", record_key: "src-1", cursor: null };
  const scopes: string[] = [];
  const pull = (who: typeof both) => who.in(services => services.sourcePull!.connector!.pull(request, {
    onDeliveryScope(value) { scopes.push(value); },
  })) as Promise<ConnectorPullReceipt>;
  // Nothing is bound: the source needs the person.
  assert.equal(needsAuth(await pull(both)), true);
  assert.equal(scopes.length, 0);
  assert.deepEqual(await both.in(services => services.sourcePull!.connector!.accounts(["github"])), { github: { bound: false, pullable: true, title: "GitHub" } });
  // The person binds an account to the first installation's record; the second installation, with the same Manifest, does not get it.
  const account = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Work", token: SECRET_VALUE }));
  withConnectorConnections(home, store => store.bind({ scopeId: pluginBindingScope({ install_id: both.install.install_id, project_id: reference.project_id, record_key: "src-1" }),
    pluginId: both.install.plugin_id, slotId: "github", serviceId: "github", connectionId: account.connection_id }));
  const receipt = await pull(both);
  assert.equal(receipt.result.ok, true);
  assert.equal(JSON.stringify(receipt).includes(account.connection_id), false);
  assert.equal(syncs.length, 1);
  assert.equal(syncs[0]!.connection_id, account.connection_id);
  assert.equal(needsAuth(await pull(second)), true);
  assert.equal(scopes.length, 1);
  const retry = (who: typeof both) => who.in(async services => {
    await services.sourcePull!.connector!.verifyDelivery({ slot_id: request.slot_id, integration_id: request.integration_id,
      record_key: request.record_key, delivery_scope: scopes[0]! });
    return "verified";
  });
  assert.equal(await retry(both), "verified");
  await assert.rejects(retry(second), code("connector.source_pull.account_unavailable"));
  assert.equal(syncs.length, 1, "the second installation's pull did not reach the provider");
  // A pull kept past the end of its action is refused.
  let late: Promise<unknown> | undefined;
  await both.in(async services => { late = Promise.resolve().then(() => new Promise(resolve => setTimeout(resolve, 20))).then(() => services.sourcePull!.connector!.pull(request)); return "finished"; });
  await assert.rejects(late!, { code: "actions.expired" });
  assert.equal(syncs.length, 1, "the late pull did not reach the provider");
  // The plugin cannot name an account to borrow the first one's.
  await assert.rejects(second.in(services => services.sourcePull!.connector!.pull({ ...request, connection_id: account.connection_id } as typeof request)), code("plugin.source_pull_connector_request_invalid"));
  assert.equal(syncs.length, 1);
  // The person takes the account away: the next pull is needs_auth again, and the platform reports no account.
  withConnectorConnections(home, store => store.disconnect(account.connection_id));
  assert.equal(needsAuth(await pull(both)), true);
  assert.deepEqual(await both.in(services => services.sourcePull!.connector!.accounts(["github"])), { github: { bound: false, pullable: true, title: "GitHub" } });
});


// RAC-2615: a provider failure is still an outcome of that provider. The platform must hold its guard before awaiting it.
test("RAC-2615-OUTCOME the Runtime retains both successful and ordinary failed provider outcomes for later writes", async () => {
  for (const fails of [false, true]) {
    let live = true, writes = 0;
    const calls = fresh(), upstream = new Error("Fixture upstream failure");
    const { client, inAction } = rig(stub(calls, { async pull(_target, _request, run) {
      calls.pull += 1;
      run.retainProvider(() => { if (!live) throw new ActionError("actions.provider_replaced", "原提供实例已变化", { text_key: "" }); });
      if (fails) throw upstream;
      return RECEIPT;
    } }));
    await inAction(async () => {
      if (fails) await assert.rejects(client.pull(pullRequest), error => error === upstream);
      else assert.deepEqual(await client.pull(pullRequest), RECEIPT);
      const write = () => { assertPluginActionCurrent({ install_id: INSTALL, installation_generation: "g1" }); writes += 1; };
      write();
      live = false;
      assert.throws(write, code("actions.provider_replaced"), "catching the provider outcome cannot discard its authority check");
      await assert.rejects(client.pull(pullRequest), code("actions.provider_replaced"));
    });
    assert.equal(writes, 1, "only an outcome of the still-current provider could be committed");
    assert.equal(calls.pull, 1, "the stale invocation cannot dispatch another provider request");
  }
});

test("RAC-2615-HOST the Host source port retains the actual registry provider for its consumer", async t => {
  const f = await hostRig(t), account = f.connect();
  f.bind(account.connection_id);
  assert.equal((await f.port.pull(f.target, f.request, f.run)).result.ok, true);
  assert.equal(f.retained.length, 1);
  f.retained[0]!();
  f.registry.detach(f.registry.integration("github")!.plugin_id);
  assert.throws(f.retained[0]!, code("plugin.integration_unavailable"));
});

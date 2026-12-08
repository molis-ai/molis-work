// S-108: who may switch the account a consumer uses (spec assistant-service-connections §13.4): the contract every consumer's switch is
// declared with, then the Host's aggregate and the two consumers it holds (model providers, plugin connection slots).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { connectorAccountActionProvider, connectorPluginSlotSwitch, connectorUsagesSwitchAction, modelProviderSwitch, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { pluginBindingScope } from "@molis-ai/molis-work-app-local-host";
import { ActionError, actionReachesAudience, type ActionAudience, type ActionCallContext, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_USAGES_SWITCH_INPUT_TYPE, CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE, defineConnectorUsagesSwitchAction } from "@molis-ai/molis-work-contracts/services/connector-host";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { LocalHostHttpClient, isLocalHostHttpError } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openTestHome } from "./fixtures/test-home.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";

const switchAction = defineConnectorUsagesSwitchAction("example.connection.switch", "换用账号", ["connectors:management:write"], "home");

test("S-108 RAC-2940 only the person reaches a consumer's switch: Agent, MCP, workflow and plugin callers are refused", () => {
  const others: ActionAudience[] = ["agent", "mcp", "workflow", "plugin"];
  assert.equal(actionReachesAudience(switchAction.action, "user"), true);
  for (const audience of others) assert.equal(actionReachesAudience(switchAction.action, audience), false, audience);
  assert.deepEqual(switchAction.action.audiences, ["user"]);
  assert.equal(switchAction.operation, "command");
  assert.equal(switchAction.action.effect, "local_write");
});

test("S-108 RAC-2941 a switch input names only the two connections and the usages, never who calls or where", () => {
  const input = compileActionSchema(switchAction.action.input_schema);
  assert.equal(input({ from_connection_id: "a", to_connection_id: "b" }), true);
  assert.equal(input({ from_connection_id: "a", to_connection_id: "b", usage_ids: ["slot-1"] }), true);
  // Who calls, where, or a credential is dropped before the handler (batch 113 W1-b).
  for (const trusted of ["actor_id", "project_id", "install_id", "audience", "credential"]) {
    assert.deepEqual(assertActionInput(switchAction.action.input_schema, { from_connection_id: "a", to_connection_id: "b", [trusted]: "x" }), { from_connection_id: "a", to_connection_id: "b" }, trusted);
  }
  assert.equal(input({ to_connection_id: "b" }), false);
  assert.equal(input({ from_connection_id: "", to_connection_id: "b" }), false);
  assert.equal(input({ from_connection_id: "a", to_connection_id: "b", usage_ids: [] }), false);
  const output = compileActionSchema(switchAction.action.output_schema!);
  assert.equal(output({ switched: ["slot-1"], refused: [{ usage_id: "slot-2", code: "connector.plugin_slots.slot_undeclared" }] }), true);
  // A refusal says which usage and a stable `<owner>.<reason>` code; anything else a consumer adds is not passed on (RAC-2941, below).
  for (const code of ["这个账号已经失效", "the account was revoked", "connector", "Connector.Slot", "connector.plugin slots"]) {
    assert.equal(output({ switched: [], refused: [{ usage_id: "slot-2", code }] }), false, code);
  }
});

// The Host's half (§13.4): the aggregate and the two consumers it holds, through a real Home's action client.
const user: ActionCallContext = { actor_id: "switch-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: ["connectors:management:read", "connectors:management:write"] };
type Report = { results: Array<{ capability_id: string; switched: string[]; refused: Array<{ usage_id: string; code: string }> }>; failed: Array<{ capability_id: string; code: string }> };
const switchAll = (client: ActionClient, from: string, to: string, caller: ActionCallContext = user) => client.invoke(caller, connectorUsagesSwitchAction, { from_connection_id: from, to_connection_id: to }) as Promise<Report>;
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

async function modelHome(t: TestContext) {
  const home = await openTestHome(t), client = home.host.homeActionClient();
  const [a, b, other, image] = withConnectorConnections(home.home, store => [
    store.createToken({ serviceId: "model-api", displayName: "Key A", token: "fixture-switch-key-a" }),
    store.createToken({ serviceId: "model-api", displayName: "Key B", token: "fixture-switch-key-b" }),
    store.createToken({ serviceId: "model-api", displayName: "Key elsewhere", token: "fixture-switch-key-c" }),
    store.createToken({ serviceId: "mcp-bearer", displayName: "Other service key", token: "fixture-switch-other-service" }),
  ]);
  withConnectorConnections(home.home, store => {
    store.assertTarget(a!.connection_id, "model-api", "https://model.example/v1");
    store.assertTarget(b!.connection_id, "model-api", "https://model.example/v1");
    store.assertTarget(other!.connection_id, "model-api", "https://other.example/v1");
  });
  const models = home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog);
  await models({ homeDirectory: home.home }, catalog => {
    for (const [provider_id, base_url] of [["here", "https://model.example/v1"], ["there", "https://other.example/v1"]] as const) {
      catalog.models.upsert({ provider_id, display_name: provider_id, base_url, api_format: "openai-chat-completions", credential_ref: a!.credential_ref!, models: [{ model_id: "text-1", enabled: true }] });
    }
  });
  const keyOf = (provider_id: string) => models({ homeDirectory: home.home }, catalog => catalog.models.get(provider_id)?.credential_ref);
  return { home, client, a: a!, b: b!, other: other!, image: image!, keyOf };
}

test("S-108 RAC-2942 an Agent or MCP cannot switch; two services, the same account or an account not connected moves nothing", { timeout: 60_000 }, async t => {
  const { home, client, a, b, image, keyOf } = await modelHome(t);
  for (const audience of ["agent", "mcp"] as const) await assert.rejects(switchAll(client, a.connection_id, b.connection_id, { ...user, audience }), code("actions.forbidden"), audience);
  await assert.rejects(switchAll(client, a.connection_id, image.connection_id), code("connector.switch.service_mismatch"));
  await assert.rejects(switchAll(client, a.connection_id, a.connection_id), code("connector.switch.same_connection"));
  withConnectorConnections(home.home, store => store.disconnect(b.connection_id));
  await assert.rejects(switchAll(client, a.connection_id, b.connection_id), code("connector.switch.target_unavailable"));
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [a.credential_ref, a.credential_ref], "every provider keeps the key it had");
});

test("S-108 RAC-2943 a model provider takes the new key only for the address that key was saved for; one at another address is refused alone", { timeout: 60_000 }, async t => {
  const { client, a, b, keyOf } = await modelHome(t);
  const report = await switchAll(client, a.connection_id, b.connection_id);
  const models = report.results.find(result => result.capability_id === modelProviderSwitch.capability_id)!;
  assert.deepEqual(models.switched, ["here"]);
  assert.deepEqual(models.refused, [{ usage_id: "there", code: "model_provider.origin_mismatch" }]);
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [b.credential_ref, a.credential_ref]);
  assert.doesNotMatch(JSON.stringify(report), /fixture-switch-key/, "no key in the answer");
});

test("S-108 RAC-2941 the page hears a consumer's refusal as its usage and code only: free text or a credential the consumer adds is not passed on", { timeout: 60_000 }, async t => {
  const { home, a, b } = await modelHome(t);
  const consumer = { capability_id: "example.connection.switch", provider: { provider_id: "system.example", title: "示例", kind: "system" },
    availability: { available: true }, action: switchAction.action };
  const stub = {
    discover: async () => [consumer],
    invoke: async () => ({ switched: ["slot-1"], refused: [{ usage_id: "slot-2", code: "connector.plugin_slots.slot_undeclared", message: "token fixture-switch-key-a" }], note: "fixture-switch-key-b" }),
  };
  const handler = connectorAccountActionProvider(home.home, () => {}, undefined, undefined, () => stub as never).handlers.find(entry => entry.capability_id === connectorUsagesSwitchAction.capability_id)!;
  const report = await handler.handle({ ...user, beforeEffect: async () => {} } as never, { from_connection_id: a.connection_id, to_connection_id: b.connection_id }) as Report;
  assert.deepEqual(report.results.map(result => [result.switched, result.refused]), [[["slot-1"], [{ usage_id: "slot-2", code: "connector.plugin_slots.slot_undeclared" }]]]);
  assert.doesNotMatch(JSON.stringify(report), /fixture-switch-key|token/, "nothing the consumer added reaches the page");
});

/** A Home with two GitHub accounts and three plugin slots bound to the first; only `install-declared` declares its slot. */
async function slotHome(t: TestContext, declareEverywhere = false) {
  const home = await mkdtemp(join(tmpdir(), "connection-switch-")); t.after(() => rm(home, { recursive: true, force: true }));
  const [a, b] = withConnectorConnections(home, store => [
    store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-switch-github-a" }),
    store.createToken({ serviceId: "github", displayName: "Personal", token: "fixture-switch-github-b" }),
  ]);
  const plugin_id = "0fabadf2-c747-4678-a152-e7d7d729cb1e";
  withConnectorConnections(home, store => {
    for (const install_id of ["install-declared", "install-undeclared"]) store.bind({ scopeId: pluginBindingScope({ install_id }), pluginId: plugin_id, slotId: "account", serviceId: "github", connectionId: a!.connection_id });
    store.bind({ scopeId: pluginBindingScope({ install_id: "install-declared", project_id: "project-1", record_key: "repo-1" }), pluginId: plugin_id, slotId: "repos", serviceId: "github", connectionId: a!.connection_id });
  });
  const declarations = { projectNames: async () => new Map(), manifest: async (install_id: string) => ({ connections: { slots: declareEverywhere || install_id === "install-declared"
    ? [{ slot_id: "account", service_id: "github" }, { slot_id: "repos", service_id: "github", binding: "per_record" as const }] : [] } }) };
  const handler = connectorAccountActionProvider(home, () => {}, undefined, undefined, undefined, declarations as never).handlers.find(entry => entry.capability_id === connectorPluginSlotSwitch.capability_id)!;
  const bound = () => withConnectorConnections(home, store => store.pluginBindings(a!.connection_id).length);
  return { home, a: a!, b: b!, plugin_id, handler, bound };
}
const usage = (install_id: string, plugin_id: string, slot_id: string, project_id: string | null = null) => JSON.stringify([install_id, plugin_id, slot_id, project_id]);

test("S-108 RAC-2944 a plugin slot is switched only where binding it would pass: an undeclared slot, a record outside the caller's project and an account made for another package are refused alone", { timeout: 30_000 }, async t => {
  const { home, a, b, plugin_id, handler, bound } = await slotHome(t);
  const call = (caller: ActionCallContext, input: object) => Promise.resolve(handler.handle({ ...caller, beforeEffect: async () => {} } as never, { from_connection_id: a.connection_id, to_connection_id: b.connection_id, ...input })) as Promise<{ switched: string[]; refused: Array<{ usage_id: string; code: string }> }>;
  withConnectorConnections(home, store => store.declarers.pin(b.connection_id, { plugin_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458", install_id: "install-other", plugin_title: "Other" }));
  const pinned = await call(user, { usage_ids: [usage("install-declared", plugin_id, "account")] });
  // P2-01 (#70): the person may reuse/switch a connected account originally added for another plugin; switch it back to `a` before testing `c`.
  assert.deepEqual(pinned, { switched: [usage("install-declared", plugin_id, "account")], refused: [] });
  await call(user, { from_connection_id: b.connection_id, to_connection_id: a.connection_id, usage_ids: [usage("install-declared", plugin_id, "account")] });
  assert.equal(bound(), 3);
  const [, c] = withConnectorConnections(home, store => [null, store.createToken({ serviceId: "github", displayName: "Another", token: "fixture-switch-github-c" })]);
  const report = await call(user, { to_connection_id: c!.connection_id });
  assert.deepEqual(report.switched, [usage("install-declared", plugin_id, "account")]);
  assert.deepEqual(report.refused.map(entry => entry.code).sort(), ["connector.plugin_slots.project_required", "connector.plugin_slots.slot_undeclared"]);
  assert.equal(bound(), 2, "the undeclared slot and the record stay on the first account");
  // BL-921: both requests discover the same record before either commits. Only the winner can report it switched.
  const recordUse = usage("install-declared", plugin_id, "repos", "project-1");
  const input = { from_connection_id: a.connection_id, to_connection_id: c!.connection_id, usage_ids: [recordUse] };
  const projectCaller = { ...user, project_id: "project-1" };
  const stale = await handler.handle({ ...projectCaller, beforeEffect: async () => {
    const winner = await call(projectCaller, input);
    assert.deepEqual(winner.switched, [recordUse]);
  } } as never, input);
  assert.deepEqual(stale, { switched: [], refused: [{ usage_id: recordUse, code: "connector.plugin_slots.usage_missing" }] });
  const recordScope = pluginBindingScope({ install_id: "install-declared", project_id: "project-1", record_key: "repo-1" });
  assert.equal(withConnectorConnections(home, store => store.binding(recordScope, plugin_id, "repos"))?.connection_id, c!.connection_id);
});

test("S-108 RAC-2945 a switch called off part way changes nothing more: what was switched stays, what was not is left", { timeout: 30_000 }, async t => {
  const { a, b, plugin_id, handler, bound } = await slotHome(t, true);
  let effects = 0;
  await assert.rejects(Promise.resolve(handler.handle({ ...user, beforeEffect: async () => { if (++effects > 1) throw new ActionError("actions.cancelled", "已取消"); } } as never,
    { from_connection_id: a.connection_id, to_connection_id: b.connection_id, usage_ids: [usage("install-declared", plugin_id, "account"), usage("install-undeclared", plugin_id, "account")] })),
  code("actions.cancelled"));
  assert.equal(bound(), 2, "the first was switched before the call was called off; the second still has the first account");
});

test("S-108 RAC-2946 a consumer switch called directly does every check itself: two services, an account not connected and one made for another package are refused, and an Agent or MCP is refused by audience", { timeout: 60_000 }, async t => {
  const { home, client, a, b, image, keyOf } = await modelHome(t);
  const [work, pinned] = withConnectorConnections(home.home, store => [
    store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-switch-direct-a" }),
    store.createToken({ serviceId: "github", displayName: "Made for another package", token: "fixture-switch-direct-b" }),
  ]);
  withConnectorConnections(home.home, store => {
    store.bind({ scopeId: pluginBindingScope({ install_id: "install-direct" }), pluginId: "0fabadf2-c747-4678-a152-e7d7d729cb1e", slotId: "account", serviceId: "github", connectionId: work!.connection_id });
    store.declarers.pin(pinned!.connection_id, { plugin_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458", install_id: "install-other", plugin_title: "Other" });
  });
  const direct = (consumer: typeof modelProviderSwitch, from: string, to: string, caller: ActionCallContext = user) =>
    client.invoke(caller, { capability_id: consumer.capability_id, provider_id: "system.connectors" }, { from_connection_id: from, to_connection_id: to }) as Promise<{ switched: string[]; refused: Array<{ usage_id: string; code: string }> }>;
  for (const consumer of [modelProviderSwitch, connectorPluginSlotSwitch]) {
    for (const audience of ["agent", "mcp"] as const) await assert.rejects(direct(consumer, a.connection_id, b.connection_id, { ...user, audience }), code("actions.forbidden"), `${consumer.capability_id} for ${audience}`);
    await assert.rejects(direct(consumer, a.connection_id, image.connection_id), code("connector.switch.service_mismatch"));
  }
  // P2-01 (#70): cross-plugin pinning (`connection_pinned`) is gone; an undeclared/missing installation still refuses on installation check.
  const slot = await direct(connectorPluginSlotSwitch, work!.connection_id, pinned!.connection_id);
  assert.deepEqual(slot, { switched: [], refused: [{ usage_id: usage("install-direct", "0fabadf2-c747-4678-a152-e7d7d729cb1e", "account"), code: "connector.plugin_slots.installation_missing" }] });
  assert.equal(withConnectorConnections(home.home, store => store.pluginBindings(work!.connection_id).length), 1, "an unowned/missing installation still refuses");
  withConnectorConnections(home.home, store => store.disconnect(b.connection_id));
  for (const consumer of [modelProviderSwitch, connectorPluginSlotSwitch]) await assert.rejects(direct(consumer, a.connection_id, b.connection_id), code("connector.switch.target_unavailable"));
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [a.credential_ref, a.credential_ref], "no provider took another key");
});

test("S-108 RAC-2947 a switch a plugin declares is never called: it goes into failed until the platform can tell a nested call (BL-1045)", { timeout: 30_000 }, async t => {
  const { home, a, b } = await slotHome(t);
  const pluginConsumer = { capability_id: "example.connection.switch", provider: { provider_id: "0fabadf2-c747-4678-a152-e7d7d729cb1e", title: "Example" },
    action: { input_type: CONNECTOR_USAGES_SWITCH_INPUT_TYPE, output_type: CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE }, availability: { available: true } };
  const client = { discover: async () => [pluginConsumer], invoke: async () => assert.fail("a plugin's switch is not called") };
  const aggregate = connectorAccountActionProvider(home, () => {}, undefined, undefined, () => client as never).handlers.find(entry => entry.capability_id === connectorUsagesSwitchAction.capability_id)!;
  const report = await aggregate.handle({ ...user, beforeEffect: async () => {} } as never, { from_connection_id: a.connection_id, to_connection_id: b.connection_id });
  assert.deepEqual(report, { results: [], failed: [{ capability_id: "example.connection.switch", provider_id: "0fabadf2-c747-4678-a152-e7d7d729cb1e", code: "connector.switch.consumer_unsupported" }] });
});

// ASC-59: the settings page reaches where a connection is used, and the switch, only through the routes that call the same two actions as
// the person (the page's control token, its origin); nothing in the request decides who asks, and the action checks both connections itself.
const refusal = (expected: { status?: number; code?: string | RegExp }) => (error: unknown) => {
  assert.ok(isLocalHostHttpError(error), String(error));
  if (expected.status !== undefined) assert.equal(error.status, expected.status);
  if (typeof expected.code === "string") assert.equal(error.code, expected.code);
  else if (expected.code) assert.match(error.code ?? "", expected.code);
  return true;
};

test("S-108 ASC-59 the settings page's switch moves nothing for another service's connection, or a request without the Home's control token", { timeout: 60_000 }, async t => {
  const { home, a, b, image, keyOf } = await modelHome(t);
  const switchPath = (to: string) => `/api/settings/connectors/connections/${to}/switch`;
  await assert.rejects(home.web.post(switchPath(image.connection_id), { from_connection_id: a.connection_id }), refusal({ code: "connector.switch.service_mismatch" }));
  await assert.rejects(home.web.post(switchPath(a.connection_id), { from_connection_id: a.connection_id }), refusal({ code: "connector.switch.same_connection" }));
  const forged = new LocalHostHttpClient({ origin: home.origin, controlToken: "not-this-homes-control-token" });
  await assert.rejects(forged.post(switchPath(b.connection_id), { from_connection_id: a.connection_id }), refusal({ status: 403 }));
  // Everything the page sends but its control token: the same origin, JSON and a fresh one-time key. Only the missing token is left to refuse.
  const unsigned = await fetch(home.origin + switchPath(b.connection_id), { method: "POST", redirect: "error", body: JSON.stringify({ from_connection_id: a.connection_id }),
    headers: { accept: "application/json", origin: home.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() } });
  assert.deepEqual([unsigned.status, ((await unsigned.json()) as { code?: string }).code], [403, "host.request_refused"], "a request without the page's token is refused");
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [a.credential_ref, a.credential_ref], "every provider keeps the key it had");
});

test("ASC-59 the settings page reads where the old connection is used and switches it through connectors.usages.read@1 and connectors.usages.switch@1", { timeout: 60_000 }, async t => {
  const { home, a, b, keyOf } = await modelHome(t);
  const read = await home.web.get<{ usages: Array<{ usage_id: string; source: { capability_id: string } }>; issues: string[] }>(`/api/settings/connectors/connections/${a.connection_id}/usages`);
  assert.deepEqual(read.usages.map(usage => usage.usage_id).sort(), ["here", "there"]);
  // A body that names who asks, where, or which installation is dropped before the handler (batch 113 W1-b): the switch is the person's own,
  // in this Home, and none of those values is kept anywhere.
  const named = { actor_id: "forged-switch-actor", project_id: "forged-switch-project", audience: "forged-switch-audience", install_id: "forged-switch-install" };
  const report = await home.web.post<Report>(`/api/settings/connectors/connections/${b.connection_id}/switch`, { from_connection_id: a.connection_id, ...named });
  for (const forged of Object.values(named)) assertWrittenNowhere(home.home, forged, "who asks, as the body said it");
  const models = report.results.find(result => result.capability_id === modelProviderSwitch.capability_id)!;
  assert.deepEqual(models.switched, ["here"]);
  assert.deepEqual(models.refused, [{ usage_id: "there", code: "model_provider.origin_mismatch" }]);
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [b.credential_ref, a.credential_ref]);
  // Asking again moves nothing more: what is already on the new connection is no longer a use of the old one.
  const again = await home.web.post<Report>(`/api/settings/connectors/connections/${b.connection_id}/switch`, { from_connection_id: a.connection_id });
  assert.deepEqual(again.results.flatMap(result => result.switched), []);
  assert.deepEqual([await keyOf("here"), await keyOf("there")], [b.credential_ref, a.credential_ref]);
});

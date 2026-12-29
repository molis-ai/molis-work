import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalHost, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { callAs, callerPlugin, issuedCaller, registerProbe, startPlugin } from "./fixtures/plugin-callers.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: ["data:write"] };
const definition: ActionDefinition = { capability_id: "fixture.sync", operation: "command",
  action: { title: "事务内写入", description: "同步保存数据", kind: "operation", effect: "local_write", scope: "project", audiences: ["plugin"],
    permissions: ["data:write"], subject_kinds: [], input_schema: { type: "integer", minimum: 1 }, output_schema: { type: "integer", minimum: 1 } } };
const provider = { provider_id: "data", kind: "system" as const, title: "Data", project_id: "project" };
/**
 * The permission port the kernel dispatch tests stand in for: same-space calls pass, as the Host's `check()` lets them (113 P 0a PW-6), except a
 * plugin the person denied (PW-4).
 */
const DENIED_PLUGIN = "00000000-0000-4000-8000-00000000d0e1";
const pluginPermits = (context: ActionCallContext) => !(context.principal?.kind === "plugin" && context.principal.plugin_uuid === DENIED_PLUGIN);
const deniedCaller: ActionCallContext = { ...caller, principal: { kind: "plugin", plugin_uuid: DENIED_PLUGIN } };
const errorCode = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

/** The plugin `pluginCaller` starts; a Host test's permission service counts it enabled. */
const SYNC_PLUGIN = testPluginUuid("com.example.sync");
/** A plugin that holds `data:write`, started in the bare Host's project: the call context it presents is one the Host issued it. */
async function pluginCaller<R>(host: LocalHost<R>, reference: { project_id: string; storage_key: string }, store: LocalProjectDatabase): Promise<ActionCallContext> {
  const probe = registerProbe(host.actionRegistry(reference), "project"), plugin = callerPlugin("sync", { "data:write": true });
  await startPlugin(host, reference, store, plugin);
  return callAs(await issuedCaller(probe, plugin, reference.project_id), ["data:write"]);
}

test("113 P 0a PW-4 sync and async dispatch share registration, schemas, the permission answer and exact provider lifecycle", async () => {
  const service = new ActionService(undefined, { pluginPermits }); let writes = 0;
  const register = () => service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition,
    execution: "sync", handle: (_context, input) => { writes++; return input; } }] });
  let dispose = register();
  assert.deepEqual(service.discover({ ...caller, audience: "mcp" }), []);
  assert.equal(service.invokeSync(caller, definition, 2), 2);
  assert.equal(await service.invoke(caller, definition, 3), 3);
  assert.throws(() => service.invokeSync(caller, definition, 0), errorCode("actions.input_invalid"));
  assert.throws(() => service.invokeSync(deniedCaller, definition, 1), errorCode("actions.plugin_permission"));
  assert.throws(() => service.invokeSync({ ...caller, project_id: "other" }, definition, 1), { code: "actions.missing" });
  assert.throws(() => service.invokeSync(caller, { ...definition, provider_id: "replacement" }, 1), errorCode("actions.provider_changed"));
  assert.throws(() => service.invokeSync({ ...caller, validate_authority: async () => { throw new Error("revoked"); } }, definition, 1), errorCode("actions.async_required"));
  assert.throws(() => service.invokeSync({ ...caller, validate_authority: () => { dispose(); dispose = register(); } }, definition, 1), errorCode("actions.provider_changed"));
  assert.equal(writes, 2, "rejected input/authority cannot enter the write handler");
  dispose(); assert.throws(() => service.invokeSync(caller, definition, 1), errorCode("actions.missing"));
  await new Promise(resolve => setImmediate(resolve));
});

// OCL-01 OCL-03: the two settlement paths (async `invoke` and `invokeSync`) tell the collection exit once each, with the call's own
// number, input and result; a refusal before the handler is told too, and only the exit decides what content may be kept.
test("113 P 0a PW-4 both dispatch paths tell the collection exit once, with the input and result, refusals included", async () => {
  const seen: { call_id: string; capability_id: string; invocation_id: string; parent?: string; started: boolean; ok: boolean; input: unknown; result: unknown }[] = [];
  const service = new ActionService(undefined, { pluginPermits, observed: (call, action, observation) => {
    seen.push({ call_id: call.call_id, capability_id: action.capability_id, invocation_id: observation.invocation_id,
      ...(observation.parent_invocation_id ? { parent: observation.parent_invocation_id } : {}), started: observation.handler_started,
      ok: observation.outcome.ok, input: observation.input, result: observation.result });
  } });
  const dispose = service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition,
    execution: "sync", handle: (_context, input) => input }] });
  assert.equal(service.invokeSync({ ...caller, call_id: "sync-op" }, definition, 2), 2);
  assert.equal(await service.invoke({ ...caller, call_id: "async-op" }, definition, 3), 3);
  await assert.rejects(service.invoke({ ...deniedCaller, call_id: "refused-op" }, definition, 4), errorCode("actions.plugin_permission"));
  assert.deepEqual(seen.map(entry => [entry.call_id, entry.capability_id, entry.started, entry.ok, entry.input, entry.result]), [
    ["sync-op", "fixture.sync", true, true, 2, 2],
    ["async-op", "fixture.sync", true, true, 3, 3],
    ["refused-op", "fixture.sync", false, false, 4, undefined],
  ]);
  assert.equal(new Set(seen.map(entry => entry.invocation_id)).size, 3, "each call has its own invocation number");
  assert.ok(seen.every(entry => entry.parent === undefined), "top-level calls name no parent");
  dispose();
});

test("unmarked handlers never start synchronously; declared synchronous output is checked", async () => {
  const service = new ActionService(undefined, { pluginPermits }); let entered = 0;
  let dispose = service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, handle: async () => { entered++; return 1; } }] });
  assert.throws(() => service.invokeSync(caller, definition, 1), errorCode("actions.async_required"));
  assert.equal(entered, 0);
  assert.equal(await service.invoke(caller, definition, 1), 1);
  dispose();
  dispose = service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, execution: "sync", handle: () => "invalid" }] });
  // The write already happened: its result is handed over as it is, not turned into a failure (decision 70, D-34).
  assert.equal(service.invokeSync(caller, definition, 1), "invalid");
  assert.equal(await service.invoke(caller, definition, 1), "invalid");
  dispose();
});

test("Host sync dispatch cannot bypass policy, cancellation or project lifetime", async () => {
  let writes = 0, policy: ActionAvailability | Promise<ActionAvailability> = { available: true };
  const permits = hostPluginPermits(SYNC_PLUGIN);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits, actionAvailability: () => policy });
  const reference = { project_id: "project", storage_key: "memory:sync" };
  const directory = mkdtempSync(join(tmpdir(), "molis-action-sync-")), store = new LocalProjectDatabase(join(directory, "project.db"));
  await host.withRuntime(reference, () => {});
  const client = host.syncActionClient(reference);
  host.actionRegistry(reference).registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, execution: "sync", handle: () => ++writes }] });
  try {
    const caller = await pluginCaller(host, reference, store);
    assert.equal(client.invokeSync(caller, definition, 1), 1);
    policy = { available: false, code: "test.revoked", reason: "已撤销" };
    assert.throws(() => client.invokeSync(caller, definition, 1), errorCode("test.revoked"));
    policy = Promise.resolve({ available: true });
    assert.throws(() => client.invokeSync(caller, definition, 1), errorCode("actions.async_required"));
    policy = { available: true };
    const signal = AbortSignal.abort(), cancelled = { ...caller, signal };
    const reason = (error: unknown) => error === signal.reason;
    for (const action of [definition, { ...definition, capability_id: "fixture.missing" }]) {
      await assert.rejects(host.actionClient(reference).invoke(cancelled, action, 1), reason);
      assert.throws(() => client.invokeSync(cancelled, action, 1), reason);
    }
    assert.throws(() => client.invokeSync({ ...caller, project_id: "other" }, definition, 1), errorCode("actions.scope_mismatch"));
    assert.throws(() => client.invokeSync({ ...caller, audience: "mcp" }, definition, 1), errorCode("actions.forbidden"));
    assert.equal(writes, 1);
    await host.closeProject(reference);
    await host.withRuntime(reference, () => {});
    host.actionRegistry(reference).registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, execution: "sync", handle: () => ++writes }] });
    assert.throws(() => client.invokeSync(caller, definition, 1), { code: "host.project_closing", text_key: "workbench.local.error.project-closed" });
    assert.equal(host.syncActionClient(reference).invokeSync(caller, definition, 1), 2);
  } finally { await host.close(); permits.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("sync SDK dispatch cannot enter public actions or skip an asynchronous dependency policy", async () => {
  let writes = 0;
  const dependency: ActionDefinition = { ...definition, capability_id: "fixture.dependency" };
  const root: ActionDefinition = { ...definition, action: { ...definition.action, required_actions: [dependency] } };
  const shared: ActionDefinition = { ...definition, capability_id: "fixture.public", action: { ...definition.action, audiences: ["plugin", "user"] } };
  const permits = hostPluginPermits(SYNC_PLUGIN);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits, actionAvailability: (_context, view) =>
    view.capability_id === dependency.capability_id ? Promise.resolve({ available: true as const }) : { available: true as const } });
  const reference = { project_id: "project", storage_key: "memory:dependencies" };
  const directory = mkdtempSync(join(tmpdir(), "molis-action-sync-")), store = new LocalProjectDatabase(join(directory, "project.db"));
  await host.withRuntime(reference, () => {});
  host.actionRegistry(reference).registerProvider({ provider, definitions: [root, dependency, shared], handlers: [root, dependency, shared].map(action => ({
    ...action, execution: "sync", handle: () => ++writes,
  })) });
  try {
    const caller = await pluginCaller(host, reference, store);
    for (const action of [root, shared]) assert.throws(() => host.syncActionClient(reference).invokeSync(caller, action, 1), errorCode("actions.async_required"));
    assert.equal(writes, 0);
    // The person reaches the shared action on the asynchronous entry. Their call carries no plugin's issued caller: one that did
    // would speak for the plugin on an audience it was not checked for, and the gateway refuses it (PG110-12).
    const { host_plugin: _plugin, plugin_install_id: _install, ...person } = caller;
    assert.equal(await host.actionClient(reference).invoke({ ...person, audience: "user" }, shared, 1), 1);
  } finally { await host.close(); permits.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("a refused synchronous call is settled once, as not executed, with the call's id", () => {
  const rows: Array<[string, string | undefined, boolean | undefined, string]> = [];
  const service = new ActionService(undefined, { pluginPermits, settled: (call, action, outcome) => {
    rows.push([action.capability_id, outcome.ok ? undefined : outcome.code, outcome.ok ? undefined : outcome.refused, call.call_id]);
  } });
  service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, execution: "sync", handle: (_context, input) => input }] });
  assert.throws(() => service.invokeSync({ ...caller, validate_authority: async () => { throw new Error("revoked"); } }, definition, 1), errorCode("actions.async_required"));
  assert.throws(() => service.invokeSync({ ...caller, call_id: "operation-7" }, definition, 0), errorCode("actions.input_invalid"));
  assert.deepEqual(rows.map(row => row.slice(0, 3)), [[definition.capability_id, "actions.async_required", true], [definition.capability_id, "actions.input_invalid", true]]);
  assert.match(rows[0]![3], /^[0-9a-f-]{36}$/u);
  assert.equal(rows[1]![3], "operation-7");
});

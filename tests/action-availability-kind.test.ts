import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionClient, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService, CapabilityRegistry } from "@molis-ai/molis-work-kernel";
import { actionHttpStatus, bindOwnerPluginAction, ownerAvailability } from "@molis-ai/molis-work-plugin-sdk";

const action: ActionDefinition<Record<string, never>, null> = { capability_id: "example.availability.save", operation: "command", action: {
  title: "Save", description: "A write guarded by its owner", kind: "operation", effect: "local_write", scope: "home", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "null" },
} };
const caller: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const unavailable: ActionAvailability = { available: false, code: "example.unavailable", reason: "Cannot publish in this environment", kind: "conflict",
  text_key: "common.error.conflict" };
const rejected = (error: unknown) => {
  assert.ok(error instanceof ActionError);
  assert.deepEqual([error.code, error.message, error.kind, actionHttpStatus(error), error.text_key],
    ["example.unavailable", unavailable.reason, "conflict", 409, "common.error.conflict"]);
  return true;
};

// ARCV-11 covers registry and ActionService refusals through the public kernel entry.
test("W3-02-G1-02 registry and action dispatch preserve availability kind and refuse before a business write", async () => {
  const registry = new CapabilityRegistry<ActionCallContext>();
  let writes = 0;
  registry.register(action, () => { writes++; return null; }, { availability: () => unavailable });
  await assert.rejects(registry.invoke(caller, action, {}), rejected);
  const service = new ActionService();
  let state: ActionAvailability = unavailable;
  service.registerProvider({ provider: { provider_id: "example", title: "Example", kind: "plugin" }, definitions: [action],
    handlers: [{ ...action, availability: () => state, handle: () => { writes++; return null; } }] });
  await assert.rejects(service.invoke(caller, action, {}), rejected);
  state = { available: false, code: "example.unclassified", reason: "Unclassified" };
  await assert.rejects(service.invoke(caller, action, {}), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.deepEqual([error.code, error.message, error.kind, actionHttpStatus(error), error.text_key],
      ["example.unclassified", "Unclassified", undefined, 400, "common.error.invalid"]);
    return true;
  });
  assert.equal(writes, 0);
});

test("W3-02-G1-02 SDK owner binding preserves dependency and before-write availability kind", async () => {
  const service = new ActionService();
  let writes = 0;
  // The plugin's own registration is its provider's (W1-f: looked up by that provider, so the provider id is the plugin context's).
  service.registerProvider({ provider: { provider_id: "install", title: "Example", kind: "plugin", plugin_install_id: "install" }, definitions: [action],
    handlers: [{ ...action, availability: () => unavailable, handle: () => { writes++; return null; } }] });
  const bound = bindActionClient(service, () => caller);
  const context: PluginStartContext = { actor_id: "owner", plugin_id: "c21ab03d-e2f2-41be-81b2-e954e7313cfc", install_id: "install", installation_generation: "1", provider_id: "install",
    // The dependency answers unavailable through the plugin's own action client, as `services.actions.availability` asks the Host.
    deployment: "local", grants: [], requireGrant: () => undefined, services: { actions: { ...bound, availability: () => unavailable, invokeQuery: async () => null as never },
      ui: { register: () => undefined, unregister: () => undefined, invalidate: () => undefined } } };
  const execution: ActionExecutionContext = { ...caller, beforeEffect: async () => undefined };
  const beforeDependency = bindOwnerPluginAction(context, action, () => { writes++; return null; }, [action]);
  await assert.rejects(Promise.resolve(beforeDependency.handle(execution, {})), rejected);
  const beforeWrite = bindOwnerPluginAction(context, action, () => { writes++; return null; });
  await assert.rejects(Promise.resolve(beforeWrite.handle(execution, {})), rejected);
  assert.equal(writes, 0);
  // What it asks is said beside it, so the Host answers the same itself: the owner first, then each dependency.
  assert.deepEqual([beforeDependency.availability_asks, beforeWrite.availability_asks], [[{ capability_id: action.capability_id, provider_id: undefined }], []]);
  const stranger = { ...caller, actor_id: "someone else" };
  for (const binding of [beforeDependency, beforeWrite]) for (const asking of [caller, stranger])
    assert.deepEqual(ownerAvailability(context, binding.availability_asks!, asking), binding.availability!(asking));
  assert.deepEqual([ownerAvailability(context, [action], caller), ownerAvailability(context, [], caller)], [unavailable, { available: true }]);
  assert.equal((ownerAvailability(context, [action], stranger) as { code?: string }).code, "actions.owner_mismatch");
});

test("registry dispatch keys a call by id, version and project without copying the definition's schemas", async () => {
  const registry = new CapabilityRegistry<ActionCallContext>();
  let calls = 0;
  registry.register(action, () => { calls++; return null; });
  // A definition whose contract cannot be read: a dispatch that copied it would throw here.
  const keyOnly: Parameters<typeof registry.invoke>[1] = { capability_id: ` ${action.capability_id} `, operation: action.operation,
    get action(): never { throw new Error("the call copied the action contract"); } };
  for (let i = 0; i < 50; i++) await registry.invoke(caller, keyOnly, {});
  assert.equal(calls, 50);
  await assert.rejects(registry.invoke(caller, { ...action, operation: "query" }, {}), (error: unknown) => (error as { code?: string }).code === "kernel.capability_missing");
  await assert.rejects(registry.invoke(caller, { ...action, action_provider: { provider_id: "elsewhere", title: "Elsewhere", kind: "plugin", project_id: "other-project" } }, {}),
    (error: unknown) => (error as { code?: string }).code === "kernel.capability_missing");
  assert.equal(calls, 50);
});

// AC-06 covers retained authority through the public action contract and Kernel.
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type RetainedActionAuthority, type ActionAudience, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";

const action: ActionDefinition = { capability_id: "fixture.deferred", version: 1, operation: "command", action: {
  title: "Deferred", description: "Retained registration", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "null" }, execution: { cost: "none", timeout_ms: 1000 },
} };
const caller = { actor_id: "owner", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "a", permissions: [] };

test("PAS-10: retained background authority outlives the start handler but rejects replacement, cancellation and revocation", async () => {
  const service = new ActionService();let guard!: () => Promise<void>, execution!: ActionExecutionContext;
  const register = () => service.registerProvider({ provider: { provider_id: "owner", title: "Owner", kind: "system", project_id: "a" }, definitions: [action],
    handlers: [{ ...action, handle: context => { execution = context;guard = context.retainAuthority!([{ ...action, provider_id: "owner" }]);return null; } }] });
  let dispose = register();let allowed = true;
  const signal = new AbortController();
  try {
    await service.invoke({ ...caller, signal: signal.signal, validate_authority: () => { if (!allowed) throw new ActionError("actions.revoked", "Revoked"); } }, action, {});
    assert.equal(execution.signal?.aborted, true, "the start action's execution lifetime ended");
    await assert.rejects(execution.beforeEffect(), { code: "actions.expired" });
    await guard();
    allowed = false;await assert.rejects(guard(), { code: "actions.revoked" });allowed = true;
    dispose();dispose = register();await assert.rejects(guard(), { code: "actions.provider_changed" });
    await service.invoke({ ...caller, signal: signal.signal }, action, {});
    signal.abort();await assert.rejects(guard(), { name: "AbortError" });
    assert.throws(() => execution.retainAuthority!([action]), { code: "actions.expired" });
  } finally { dispose(); }
});

test("PAS-10: retained authority refuses a provider replaced while authorization is awaiting", async () => {
  const service = new ActionService();let guard!: () => Promise<void>;
  const register = () => service.registerProvider({ provider: { provider_id: "owner", title: "Owner", kind: "system", project_id: "a" }, definitions: [action],
    handlers: [{ ...action, handle: context => { guard = context.retainAuthority!([action]);return null; } }] });
  let dispose = register();const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();let hold = false;
  try {
    await service.invoke({ ...caller, validate_authority: async () => { if (hold) { entered.resolve();await release.promise; } } }, action, {});
    hold = true;const checking = guard();const rejected = assert.rejects(checking, { code: "actions.provider_changed" });
    await entered.promise;dispose();dispose = register();release.resolve();await rejected;
  } finally { release.resolve();dispose(); }
});

test("PAS-10 S-43: a guard retained as workflow admits a target only workflow reaches, still refuses one workflow does not reach, and still rejects its replacement", async () => {
  const service = new ActionService();
  const reaching = (capability_id: string, audiences: ActionAudience[]): ActionDefinition => ({ ...action, capability_id, action: { ...action.action, audiences } });
  const workflowOnly = reaching("fixture.workflow_only", ["workflow"]), userOnly = reaching("fixture.user_only", ["user"]);
  const registerTargets = () => service.registerProvider({ provider: { provider_id: "targets", title: "Targets", kind: "system", project_id: "a" },
    definitions: [workflowOnly, userOnly], handlers: [workflowOnly, userOnly].map(definition => ({ ...definition, handle: () => null })) });
  let guard!: RetainedActionAuthority;
  const refusals: unknown[] = [];
  const holder = service.registerProvider({ provider: { provider_id: "holder", title: "Holder", kind: "system", project_id: "a" }, definitions: [action],
    handlers: [{ ...action, handle: context => {
      // The caller is a person (user audience): without the option a workflow-only target is not admitted; with it, a user-only one is not.
      for (const attempt of [() => context.retainAuthority!([workflowOnly]), () => context.retainAuthority!([userOnly], { audience: "workflow" })]) {
        try { attempt(); refusals.push(null); } catch (error) { refusals.push((error as ActionError).code); }
      }
      guard = context.retainAuthority!([workflowOnly], { audience: "workflow" });
      return null;
    } }] });
  let targets = registerTargets();
  try {
    await service.invoke(caller, action, {});
    assert.deepEqual(refusals, ["actions.forbidden", "actions.forbidden"]);
    await guard(); guard.assertCurrent();
    targets(); targets = registerTargets();
    await assert.rejects(guard(), { code: "actions.provider_changed" });
    assert.throws(() => guard.assertCurrent(), { code: "actions.provider_changed" });
  } finally { holder(); targets(); }
});

test("PAS-10 PW-6 S-15: a plugin calling as itself retains a target outside its call's pin as its own new call, which the Host permission service decides; a person's call or a generated home page's keeps its pin", async () => {
  const allowed = new Set([action.capability_id, "fixture.plugin_target"]);
  const service = new ActionService(undefined, { pluginPermits: (_context, definition) => allowed.has(definition.capability_id) });
  const holderAction: ActionDefinition = { ...action, action: { ...action.action, audiences: ["user", "plugin"] } };
  const pluginTarget: ActionDefinition = { ...action, capability_id: "fixture.plugin_target", action: { ...action.action, audiences: ["plugin"] } };
  const targets = service.registerProvider({ provider: { provider_id: "targets", title: "Targets", kind: "system", project_id: "a" },
    definitions: [pluginTarget], handlers: [{ ...pluginTarget, handle: () => null }] });
  const seen: unknown[] = [];
  let guard: RetainedActionAuthority | undefined;
  const holder = service.registerProvider({ provider: { provider_id: "holder", title: "Holder", kind: "system", project_id: "a" }, definitions: [holderAction],
    handlers: [{ ...holderAction, handle: context => {
      try { guard = context.retainAuthority!([pluginTarget]); seen.push(null); } catch (error) { seen.push((error as ActionError).code); }
      return null;
    } }] });
  const plugin = { actor_id: "owner", audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: "a2f0c1de-0000-4000-8000-000000000001" }, project_id: "a", permissions: [],
    allowed_actions: [{ ...holderAction, provider_id: "holder" }] };
  try {
    await service.invoke(plugin, holderAction, {});
    // The kernel tells the plugin's own call apart: the target is pinned on its own and the Host's answer decides, here and on every check.
    assert.deepEqual(seen, [null]);
    await guard!(); guard!.assertCurrent();
    allowed.delete(pluginTarget.capability_id);
    await assert.rejects(guard!(), { code: "actions.plugin_permission" });
    // A person's call is not a plugin's own call: it is still judged as before and does not reach the target.
    seen.length = 0; guard = undefined;
    await service.invoke({ ...caller, allowed_actions: [{ ...holderAction, provider_id: "holder" }] }, holderAction, {});
    assert.deepEqual(seen, ["actions.forbidden"]);
    // Nor is a generated home page's call, whatever principal it names: its approved list stays the pin.
    seen.length = 0; guard = undefined;
    await service.invoke({ ...plugin, home_page: { kind: "home-page", project_id: "a", page_id: "p", version: 1 } }, holderAction, {});
    assert.deepEqual(seen, ["actions.forbidden"]);
  } finally { holder(); targets(); }
});

test("PAS-10: retaining another project's or provider's action never grants authority", async () => {
  const service = new ActionService();
  const other = { ...action, capability_id: "fixture.private" };
  service.registerProvider({ provider: { provider_id: "foreign", title: "Foreign", kind: "system", project_id: "b" }, definitions: [other], handlers: [{ ...other, handle: () => null }] });
  service.registerProvider({ provider: { provider_id: "owner", title: "Owner", kind: "system", project_id: "a" }, definitions: [action], handlers: [{ ...action, handle: context => {
    assert.throws(() => context.retainAuthority!([other]), { code: "actions.forbidden" });
    assert.throws(() => context.retainAuthority!([{ ...action, provider_id: "forged" }]), { code: "actions.forbidden" });
    return null;
  } }] });
  await service.invoke(caller, action, {});
});

test("PAS-10 S-18-102-01: retained authority rechecks the original synchronous caller after permission validation waits", async () => {
  const service = new ActionService(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let guard!: RetainedActionAuthority, held = false, current = true;
  const dispose = service.registerProvider({ provider: { provider_id: "owner", title: "Owner", kind: "system", project_id: "a" }, definitions: [action],
    handlers: [{ ...action, handle: context => { guard = context.retainAuthority!([action]); return null; } }] });
  try {
    await service.invoke({ ...caller, validate_permissions: async () => { if (held) { entered.resolve(); await release.promise; } },
      assert_authority_current: () => { if (!current) throw new ActionError("actions.revoked", "Original authority revoked"); } }, action, {});
    held = true; const rejected = assert.rejects(guard(), { code: "actions.revoked" });
    await entered.promise; current = false; release.resolve(); await rejected;
    assert.throws(() => guard.assertCurrent(), { code: "actions.revoked" });
  } finally { release.resolve(); dispose(); }
});

test("PAS-10 S-18-102-01: an asynchronous final checker cannot approve retained authority", async () => {
  const service = new ActionService(); let guard!: RetainedActionAuthority, asynchronous = false;
  const dispose = service.registerProvider({ provider: { provider_id: "owner", title: "Owner", kind: "system", project_id: "a" }, definitions: [action],
    handlers: [{ ...action, handle: context => { guard = context.retainAuthority!([action]); return null; } }] });
  try {
    await service.invoke({ ...caller, assert_authority_current: () => asynchronous ? Promise.resolve() : undefined }, action, {});
    asynchronous = true;
    assert.throws(() => guard.assertCurrent(), { code: "actions.async_required" });
    await assert.rejects(guard(), { code: "actions.async_required" });
  } finally { dispose(); }
});

import { ActionError, READ_ONLY_EFFECTS, narrowAllowedEffects, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryNonBlockingCall } from "./non-blocking.js";
import { runInPluginAction, type PluginInstance } from "./action-scope.js";
import { pluginCallbackContext } from "./callback-context.js";

/** Availability reads the same owner's settings, but never acquires execution or background authority. */
export function pluginActionAvailability(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext,
  read: (context: ActionCallContext) => ActionAvailability): ActionAvailability {
  return pluginReadOnlyCallback(instance, definition, caller, read);
}

/** Non-blocking counterpart to `pluginActionAvailability`: runs the synchronous authority precheck before yielding, then invokes the worker stub without `Atomics.wait`. */
export function pluginActionAvailabilityAsync(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext,
  read: (context: ActionCallContext) => ActionAvailability): Promise<ActionAvailability> {
  return pluginReadOnlyCallbackAsync(instance, definition, caller, read);
}

/** One synchronous callback of the original owner; its services stay read-only and expire on return. */
export function pluginReadOnlyCallback<T>(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext, read: (context: ActionCallContext) => T): T {
  let active = true;
  const check = () => {
    if (!active) throw new ActionError("actions.expired", "The action availability check has ended", { text_key: "common.error.conflict" });
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Availability authority check must be synchronous");
  };
  // A read-only callback never carries a round's report binding: only the report command itself may write (S-task-grant-subjects).
  const context = { ...caller, plugin_round_report: undefined, query_only: true as const, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS),
    retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "Availability checks cannot perform actions or writes", { text_key: "common.error.forbidden" }); } };
  try {
    check();
    return runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller: context },
      () => requireSynchronous(read(pluginCallbackContext(context)), "Availability check must be synchronous"));
  } finally { active = false; }
}

/** Non-blocking counterpart to `pluginReadOnlyCallback` for ExtensionHost stubs during async directory passes. */
export async function pluginReadOnlyCallbackAsync<T>(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext, read: (context: ActionCallContext) => T): Promise<T> {
  let active = true;
  const check = () => {
    if (!active) throw new ActionError("actions.expired", "The action availability check has ended", { text_key: "common.error.conflict" });
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Availability authority check must be synchronous");
  };
  // A read-only callback never carries a round's report binding: only the report command itself may write (S-task-grant-subjects).
  const context = { ...caller, plugin_round_report: undefined, query_only: true as const, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS),
    retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "Availability checks cannot perform actions or writes", { text_key: "common.error.forbidden" }); } };
  try {
    check();
    const result = await runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller: context }, () => {
      const view = pluginCallbackContext(context);
      const pending = tryNonBlockingCall(read, [view], { requireSynchronous: true });
      return pending ?? requireSynchronous(read(view), "Availability check must be synchronous");
    });
    caller.signal?.throwIfAborted();
    return result;
  } finally { active = false; }
}

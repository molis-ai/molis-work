import {
  type ActionAvailability, type ActionCallContext, type ActionSceneDefinition, type ActionSceneExecutionContext, type ActionSceneHandlerBinding,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./non-blocking.js";
import { pluginCallCaller, pluginSceneBeforeEffect, runInPluginScene, type PluginInstance } from "./action-scope.js";
import { pluginCallbackContext } from "./callback-context.js";
import { refusalFromAvailability, type PluginRefusalDoor } from "./plugin-refusal-door.js";

/** Every plugin scene callback has its own declared purpose; only the Kernel supplies its execution control. */
export function pluginSceneHandler(declaration: ActionSceneDefinition, handler: ActionSceneHandlerBinding, instance: PluginInstance,
  grantAvailability: (permissions: readonly string[], own?: (context: ActionCallContext) => ActionAvailability) => (context: ActionCallContext) => ActionAvailability,
  refusals: PluginRefusalDoor,
): ActionSceneHandlerBinding {
  const within = <C extends ActionCallContext, T>(called: C, read_only: boolean, handle: (copy: C) => T): T => {
    // A callback that may write is handed a `beforeEffect` that notes it returned; the platform services a scene writes through ask for it.
    const effect = read_only ? undefined : { passed: false };
    // One that may write also follows the activation (C-09): stopped or a grant revoked, it ends. A read-only one (a directory pass runs
    // one per scene) keeps only its caller's signal, and writes nothing either way. The scope keeps `called` itself; only the view is a copy.
    const caller = read_only ? called : pluginCallCaller(instance, called);
    return refusals.guard(() => runInPluginScene({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, scene: declaration, read_only, caller: called, signal: caller.signal, ...(effect ? { effect } : {}) },
      () => {
        const copy = pluginCallbackContext(caller, effect ? view => {
          const before = (view as Partial<ActionSceneExecutionContext>).beforeEffect;
          return before ? { ...view, beforeEffect: pluginSceneBeforeEffect(before, effect, caller.signal) } : view;
        } : undefined);
        return handle(copy);
      }));
  };
  const configuration = grantAvailability(declaration.configuration_permissions ?? []);
  const bindings: ActionSceneHandlerBinding["bindings"] = caller => within(caller, true, copy => handler.bindings(copy));
  if (hasNonBlockingCall(handler.bindings)) {
    attachNonBlockingCall(bindings, ([caller]) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.bindings, [copy]) ?? handler.bindings(copy))));
  }
  const ownAvailability = handler.availability ? (() => {
    const sync = (caller: ActionCallContext) => within(caller, true, copy => handler.availability!(copy));
    return hasNonBlockingCall(handler.availability)
      ? attachNonBlockingCall(sync, ([caller], options) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.availability!, [copy], options) ?? handler.availability!(copy))))
      : sync;
  })() : undefined;
  const ownConfigAvailability = handler.configuration_availability ? (() => {
    const sync = (caller: ActionCallContext) => within(caller, true, copy => handler.configuration_availability!(copy));
    return hasNonBlockingCall(handler.configuration_availability)
      ? attachNonBlockingCall(sync, ([caller], options) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.configuration_availability!, [copy], options) ?? handler.configuration_availability!(copy))))
      : sync;
  })() : undefined;
  return { ...handler,
    bindings,
    availability: grantAvailability(declaration.permissions, ownAvailability ?? (caller => within(caller, true, () => ({ available: true })))),
    configuration_availability: grantAvailability(declaration.configuration_permissions ?? [],
      ownConfigAvailability ?? (caller => within(caller, true, () => ({ available: true })))),
    ...(handler.targets ? { targets: (caller: ActionCallContext) => within(caller, true, async copy => {
      const targets = await (tryNonBlockingCall(handler.targets!, [copy]) ?? handler.targets!(copy)), state = configuration(caller);
      return targets.map(target => {
        const activation = grantAvailability(target.activation_permissions ?? [])(caller);
        const own = target.availability && refusals.availability(target.availability), activationOwn = target.activation_availability && refusals.availability(target.activation_availability);
        return { ...target, ...(own ? { availability: own } : {}), ...(activationOwn ? { activation_availability: activationOwn } : {}),
          ...(!state.available ? { availability: state } : {}), ...(!activation.available ? { activation_availability: activation } : {}) };
      });
    }) } : {}),
    ...(handler.prepare ? { prepare: (caller: ActionCallContext, event: unknown) => within(caller, true, copy => handler.prepare!(copy, event)) } : {}),
    bind: (caller, binding, options) => {
      const state = grantAvailability(options?.required_permissions ?? declaration.configuration_permissions ?? [])(caller);
      if (!state.available) throw refusalFromAvailability(state);
      return within(caller, false, copy => handler.bind(copy, binding, options));
    },
    consume: (caller, input, result, execution) => within(caller, false, copy => handler.consume(copy, input, result, execution)),
    ...(handler.failed ? { failed: (caller, input, error, execution) => within(caller, false, copy => handler.failed!(copy, input, error, execution)) } : {}),
  };
}

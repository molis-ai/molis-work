import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The call as plugin code sees it: only the fields the one table lets a plugin see (`action-call-fields.ts`), copied, so that what it writes
 * into its view never reaches the Host's caller (W1-e).
 */
export function pluginCallbackContext<C extends ActionCallContext>(caller: C, finish?: (view: C) => C): C {
  const view: C = { ...callFieldsFor(caller, "plugin"), permissions: [...caller.permissions],
    ...(caller.principal ? { principal: { ...caller.principal } } : {}),
    ...(caller.user_action ? { user_action: { ...caller.user_action } } : {}),
    ...(caller.scene_binding ? { scene_binding: { ...caller.scene_binding } } : {}),
    ...(caller.assistant_reply ? { assistant_reply: structuredClone(caller.assistant_reply) } : {}),
    ...(caller.original_input ? { original_input: structuredClone(caller.original_input) } : {}),
  };
  const references = view.allowed_actions ?? caller.allowed_actions;
  if (caller.signal) followSignal(view, caller.signal);
  // Action and scene assembly may spread the view. Install the lazy property only on the object the plugin will see.
  const callback = finish ? finish(view) : view;
  if (references) {
    let own: { readonly value: ActionCallContext["allowed_actions"] } | undefined;
    Object.defineProperty(callback, "allowed_actions", { configurable: true, enumerable: true,
      get: () => (own ??= { value: references.map(reference => ({ ...reference })) }).value,
      set: (value: ActionCallContext["allowed_actions"]) => { own = { value }; } });
  }
  return callback;
}

/**
 * The view's own signal, which follows the Runtime's: made the first time it is read, and the plugin may set it like any field.
 * Each one stays a dependant of the long-lived signal it follows until it is collected, and Node walks all of them as each is
 * (a directory pass hands one to every action's availability check), so a callback that never reads it costs nothing.
 */
function followSignal(view: ActionCallContext, source: AbortSignal): void {
  let own: { readonly signal: AbortSignal | undefined } | undefined;
  Object.defineProperty(view, "signal", { configurable: true, enumerable: true,
    get: () => (own ??= { signal: AbortSignal.any([source]) }).signal, set: (signal?: AbortSignal) => { own = { signal }; } });
}

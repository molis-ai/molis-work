import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";

/** Plugin code receives no Host-issued identity and can edit its view without changing the Runtime's original controls. */
export function pluginCallbackContext<C extends ActionCallContext>(caller: C, finish?: (view: C) => C): C {
  // `principal` is copied like every other nested control: a plugin that writes into its view never reaches the Host's caller (W1-e).
  const view = dropIssuedIdentity({ ...caller, permissions: [...caller.permissions],
    ...(caller.principal ? { principal: { ...caller.principal } } : {}),
    ...(caller.page_context ? { page_context: { ...caller.page_context } } : {}),
    ...(caller.user_action ? { user_action: { ...caller.user_action } } : {}),
    ...(caller.scene_binding ? { scene_binding: { ...caller.scene_binding } } : {}),
    ...(caller.assistant_reply ? { assistant_reply: structuredClone(caller.assistant_reply) } : {}),
    ...(caller.original_input ? { original_input: structuredClone(caller.original_input) } : {}),
  });
  Reflect.deleteProperty(view, "delegated_from_person");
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

/**
 * The caller an availability check runs its scope with: only what the Host issues is taken off. Plugin code never sees this one
 * (`pluginActionAvailability` and a scene's own check hand it a `pluginCallbackContext` of its own), and every row of a directory
 * passes here, so nothing else is copied.
 */
export function withoutIssuedIdentity<C extends ActionCallContext>(caller: C): C {
  return dropIssuedIdentity({ ...caller });
}

function dropIssuedIdentity<C extends ActionCallContext>(view: C): C {
  Reflect.deleteProperty(view, "host_plugin");
  Reflect.deleteProperty(view, "account");
  Reflect.deleteProperty(view, "reviewed_account");
  Reflect.deleteProperty(view, "account_visible");
  Reflect.deleteProperty(view, "selected_files");
  Reflect.deleteProperty(view, "artifact_read_callers");
  Reflect.deleteProperty(view, "subject_state_capture");
  Reflect.deleteProperty(view, "assert_memory_sources_current");
  Reflect.deleteProperty(view, "runtime_memory");
  Reflect.deleteProperty(view, "memory_context_selection");
  Reflect.deleteProperty(view, "memory_session");
  Reflect.deleteProperty(view, "stage_scene_metadata");
  // The calling plugin's name: `pluginActionProvider` sets it from the issued caller after this, never from what the call carried.
  Reflect.deleteProperty(view, "calling_plugin_uuid");
  Reflect.deleteProperty(view, "calling_install_id");
  // Who a round's Skill reads are for is the Host's word on its own calls to `system.skills` only (S-skill-delegation); a plugin's code never sees it.
  Reflect.deleteProperty(view, "skill_round");
  Reflect.deleteProperty(view, "plugin_round_report");
  // Whether the call entered as the person's own is the Runtime's word (`pluginActionProvider` sets it after this), never what a caller carried.
  Reflect.deleteProperty(view, "direct_person_entry");
  return view;
}

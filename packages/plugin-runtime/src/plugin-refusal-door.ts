import { ActionError, isActionErrorKind, isSharedRefusalTextKey, pluginMayNameTextKey, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Apply the contract's `pluginMayNameTextKey` rule to a plugin's failures and availability. Strip a foreign key and its arguments
 * together, preserving the plugin's code, kind, details and message.
 */
export interface PluginRefusalDoor {
  error(thrown: unknown): unknown;
  availability(state: ActionAvailability): ActionAvailability;
  guard<T>(run: () => T): T;
}

const vouched = new WeakSet<object>();
const refusedBy = new WeakMap<object, object>();

/**
 * The activation whose action refused with words under its own prefix: recorded by the Runtime's door around that action, never read from
 * the failure. The Host reads those words from this activation's own language files at every exit (local-host `pluginRefusalWords`).
 */
export function refusingActivation(failure: unknown): object | undefined {
  return failure && typeof failure === "object" ? refusedBy.get(failure) : undefined;
}

/**
 * A failure the platform raised itself around a plugin's call — the extension host's "this plugin is not answering" — whose words are the
 * Host's own: it passes the plugin's door as it is. Only Host code holds this; a plugin's code in the extension process cannot reach it.
 */
export function platformRefusal<E extends object>(error: E): E {
  vouched.add(error);
  return error;
}

/** `activation` is the running instance whose actions pass this door; a failure naming its own words is recorded as its (`refusingActivation`). */
export function pluginRefusalDoor(textPrefix: string, activation: object): PluginRefusalDoor {
  const mayName = (key: unknown): boolean => typeof key !== "string" || pluginMayNameTextKey(key, textPrefix);
  const error = (thrown: unknown): unknown => {
    if (!thrown || typeof thrown !== "object" || vouched.has(thrown)) return thrown;
    const failure = thrown as { readonly code?: unknown; readonly message?: unknown; readonly name?: unknown; readonly stack?: unknown; readonly kind?: unknown; readonly details?: unknown; readonly text_key?: unknown };
    if (mayName(failure.text_key)) {
      if (typeof failure.text_key === "string" && !isSharedRefusalTextKey(failure.text_key)) refusedBy.set(thrown, activation);
      return thrown;
    }
    // Rebuilt rather than edited: a frozen error cannot lose a field, and `cause` would carry the key along.
    const message = typeof failure.message === "string" ? failure.message : "";
    const details = failure.details && typeof failure.details === "object" && !Array.isArray(failure.details) ? failure.details as Record<string, unknown> : undefined;
    const rebuilt = typeof failure.code === "string"
      ? new ActionError(failure.code, message, { ...(isActionErrorKind(failure.kind) ? { kind: failure.kind } : {}), ...(details ? { details } : {}) })
      : Object.assign(new Error(message), typeof failure.name === "string" ? { name: failure.name } : {});
    if (typeof failure.stack === "string") rebuilt.stack = failure.stack;
    return rebuilt;
  };
  const availability = (state: ActionAvailability): ActionAvailability => {
    if (state.available || mayName(state.text_key)) return state;
    const { text_key: _key, text_args: _args, ...rest } = state;
    return rest;
  };
  const guard = <T>(run: () => T): T => {
    let result: T;
    try { result = run(); } catch (thrown) { throw error(thrown); }
    return result instanceof Promise ? result.then(undefined, (thrown: unknown) => { throw error(thrown); }) as T : result;
  };
  return { error, availability, guard };
}

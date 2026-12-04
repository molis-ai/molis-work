import { ActionError, isActionErrorKind, isSharedRefusalTextKey, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The words a plugin may name when it refuses (batch 113): its own (`<text_prefix>.…`) and the shared refusal words
 * (`isSharedRefusalTextKey`). A plugin's failure or availability naming any other key — the Host's `workbench.*` sentences, another
 * owner's, a shared entry outside the refusal words — is passed on without its `text_key`/`text_args`, so the Host's error exits, which
 * read any registered key, never say another owner's words for a plugin. Its code, kind, details and its own message stay as they were.
 */
export interface PluginRefusalDoor {
  error(thrown: unknown): unknown;
  availability(state: ActionAvailability): ActionAvailability;
  guard<T>(run: () => T): T;
}

const vouched = new WeakSet<object>();

/**
 * A failure the platform raised itself around a plugin's call — the extension host's "this plugin is not answering" — whose words are the
 * Host's own: it passes the plugin's door as it is. Only Host code holds this; a plugin's code in the extension process cannot reach it.
 */
export function platformRefusal<E extends object>(error: E): E {
  vouched.add(error);
  return error;
}

export function pluginRefusalDoor(textPrefix: string): PluginRefusalDoor {
  const mayName = (key: unknown): boolean => typeof key !== "string" || key.trim().startsWith(`${textPrefix}.`) || isSharedRefusalTextKey(key);
  const error = (thrown: unknown): unknown => {
    if (!thrown || typeof thrown !== "object" || vouched.has(thrown)) return thrown;
    const failure = thrown as { readonly code?: unknown; readonly message?: unknown; readonly name?: unknown; readonly stack?: unknown; readonly kind?: unknown; readonly details?: unknown; readonly text_key?: unknown };
    if (failure.text_key === undefined || mayName(failure.text_key)) return thrown;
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

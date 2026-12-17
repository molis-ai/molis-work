import { ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, isActionErrorKind, platformErrorKind, isActionRecovery, isSharedRefusalTextKey, pluginMayNameTextKey, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";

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
const fromPluginCode = new WeakSet<object>();

/**
 * A failure of a plugin's own code: one that arrived from its process (the extension host rebuilds it there), or one that passed its
 * refusal door in either process. It never becomes the platform's: the Host does not vouch for it, and it reads only in its owner's words,
 * a shared refusal word or its kind's sentence, never a sentence or next step only the platform may give (a model, sync or code sentence).
 */
export function pluginRaised<E extends object>(error: E): E {
  fromPluginCode.add(error);
  return error;
}

export function isPluginRaised(failure: unknown): boolean {
  return !!failure && typeof failure === "object" && fromPluginCode.has(failure);
}

/** The activation whose action refused, whose dictionary reads its key: recorded even when its key is absent or stripped. */
export function refusingActivation(failure: unknown): object | undefined {
  return failure && typeof failure === "object" ? refusedBy.get(failure) : undefined;
}

/** Discovery returns availability, not the thrown error. Keep the door's attribution when the Host reports that refusal. */
export function refusalFromAvailability(state: Extract<ActionAvailability, { available: false }>): ActionError {
  const error = actionErrorFromAvailability(state);
  const activation = refusedBy.get(state);
  if (activation) refusedBy.set(error, activation);
  if (fromPluginCode.has(state)) fromPluginCode.add(error);
  return error;
}

/**
 * Copy the door's plugin ownership and attribution onto a rebuilt refusal (e.g. `assistantFailure`) so a non-`ActionError`
 * coded object raised by a plugin never loses `isPluginRaised` or `refusingActivation`.
 */
export function copyPluginRefusalOrigin<E extends object>(source: unknown, target: E): E {
  if (isPluginRaised(source)) fromPluginCode.add(target);
  const activation = refusingActivation(source);
  if (activation) refusedBy.set(target, activation);
  return target;
}

/**
 * A failure the platform raised itself around a plugin's call — the extension host's "this plugin is not answering" — whose words are the
 * Host's own: it passes the plugin's door as it is. Only Host code holds this; a plugin's code in the extension process cannot reach it.
 */
export function platformRefusal<E extends object>(error: E): E {
  vouched.add(error);
  return error;
}

/**
 * Whether a failure is one the Host knows the owner of: its own (`platformRefusal`), or an owner's refusal a door already attributed.
 * A plugin that lets it through unchanged passes it on as it was raised, never as its own.
 */
export function isOwnedRefusal(failure: unknown): boolean {
  return !!failure && typeof failure === "object" && (vouched.has(failure) || refusedBy.has(failure));
}

/**
 * A platform service's client as a plugin is given it: what it refuses is the platform's own refusal (`platformRefusal`), so it keeps its
 * words when the plugin lets it through. Only the Host wraps its own clients; a plugin cannot vouch for what it raises itself.
 */
export function platformClient<T extends object>(client: T): T {
  const vouch = (error: unknown): unknown => error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
  const wrapped = Object.fromEntries(Object.entries(client).map(([name, value]) => [name, typeof value !== "function" ? value
    : (...args: unknown[]) => {
      try {
        const result: unknown = value.apply(client, args);
        return result instanceof Promise ? result.catch((error: unknown) => { throw vouch(error); }) : result;
      } catch (error) { throw vouch(error); }
    }]));
  return Object.freeze(wrapped) as T;
}

/** `activation` is the running instance whose actions pass this door. */
export function pluginRefusalDoor(textPrefix: string, activation: object): PluginRefusalDoor {
  const mayName = (key: unknown): boolean => typeof key !== "string" || pluginMayNameTextKey(key, textPrefix);
  // Whatever passes is the plugin's own (`pluginRaised`), a shared key included: in this process as in the extension host's.
  const attribute = <T extends object>(failure: T, key?: unknown): T => {
    if (typeof key !== "string" || !isSharedRefusalTextKey(key)) refusedBy.set(failure, activation);
    return pluginRaised(failure);
  };
  const error = (thrown: unknown): unknown => {
    // The platform's own refusal, or one another owner's door already attributed, keeps its owner and its words.
    if (!thrown || typeof thrown !== "object" || vouched.has(thrown) || refusedBy.has(thrown)) return thrown;
    const failure = thrown as { readonly code?: unknown; readonly message?: unknown; readonly name?: unknown; readonly stack?: unknown; readonly kind?: unknown; readonly details?: unknown; readonly text_key?: unknown; readonly recovery?: unknown };
    if (mayName(failure.text_key)) return attribute(thrown, failure.text_key);
    // Rebuilt rather than edited: a frozen error cannot lose a field, and `cause` would carry the key along.
    const message = typeof failure.message === "string" ? failure.message : "";
    const details = failure.details && typeof failure.details === "object" && !Array.isArray(failure.details) ? failure.details as Record<string, unknown> : undefined;
    // A key the plugin may not name gives way to the shared sentence for its kind.
    const kind = typeof failure.code === "string" ? isActionErrorKind(failure.kind) ? failure.kind : platformErrorKind(failure.code) ?? "invalid" : "internal";
    const rebuilt = typeof failure.code === "string"
      ? new ActionError(failure.code, message, { ...(isActionErrorKind(failure.kind) ? { kind: failure.kind } : {}), ...(details ? { details } : {}),
        text_key: ACTION_ERROR_TEXT_KEYS[kind], ...(isActionRecovery(failure.recovery) ? { recovery: failure.recovery } : {}) })
      : Object.assign(new Error(message), typeof failure.name === "string" ? { name: failure.name } : {});
    if (typeof failure.stack === "string") rebuilt.stack = failure.stack;
    return attribute(rebuilt);
  };
  const availability = (state: ActionAvailability): ActionAvailability => {
    if (state.available) return state;
    if (mayName(state.text_key)) return attribute(state, state.text_key);
    const { text_key: _key, text_args: _args, ...rest } = state;
    return attribute(rest);
  };
  const guard = <T>(run: () => T): T => {
    let result: T;
    try { result = run(); } catch (thrown) { throw error(thrown); }
    return result instanceof Promise ? result.then(undefined, (thrown: unknown) => { throw error(thrown); }) as T : result;
  };
  return { error, availability, guard };
}

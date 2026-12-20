import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind } from "./action-errors.js";
import { requireSynchronous } from "./action-execution.js";
import type { ActionAvailability, ActionCallContext, ActionDefinition, ActionExecutionContext, ActionReference, ActionView, ExactActionReference, RetainedActionAuthority } from "./actions.js";
import { compareCodeUnits } from "./json.js";

export interface ActionClient {
  discover(context: ActionCallContext): readonly ActionView[] | Promise<readonly ActionView[]>;
  /** The one view of `reference` this caller's directory shows. Every client answers it: no caller falls back to reading the whole directory. */
  discoverOne(context: ActionCallContext, reference: ActionReference): ActionView | undefined | Promise<ActionView | undefined>;
  invoke(context: ActionCallContext, reference: ActionReference, input: unknown): Promise<unknown>;
}

/** Composition port for transaction-bound SDK operations. Never waits or skips async authority. */
export interface SyncActionClient {
  invokeSync(context: ActionCallContext, reference: ActionReference, input: unknown): unknown;
}

/** One progress event a running action reports; on a streamed route the Host writes it as a `progress` line. */
export type ActionProgressEvent = Parameters<NonNullable<ActionCallContext["on_progress"]>>[0];

/** Where a call's progress goes. It carries no identity or authority, so it never changes whose call this is. */
export interface ActionInvokeTransport { readonly on_progress?: (event: ActionProgressEvent) => void }

/** An entrypoint binds its authenticated context once; callers supply only business input. */
export interface BoundActionClient {
  discover(): Promise<readonly ActionView[]>;
  discoverOne(reference: ActionReference): Promise<ActionView | undefined>;
  invoke<Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "page_context" | "locale" | "assert_authority_current" | "retainBackgroundAuthority" | "query_only" | "assert_memory_sources_current">, transport?: ActionInvokeTransport): Promise<Output>;
}

/**
 * `actions` with each one pinned to `provider_id`. A caller that means one provider's action names it (batch 113 W1-f): plugins may
 * share an action identity, and a reference without a provider is ambiguous once two do, so a platform call pinned here is neither
 * taken by a same-named action nor stopped by the ambiguity. The owner's contract keeps its constants provider-free; the provider
 * is the one its registration names, and the caller adds it.
 */
export function pinProvider<T extends Readonly<Record<string, ActionReference>>>(actions: T, provider_id: string): { readonly [K in keyof T]: T[K] & { readonly provider_id: string } } {
  return Object.fromEntries(Object.entries(actions).map(([key, action]) => [key, { ...action, provider_id }])) as { readonly [K in keyof T]: T[K] & { readonly provider_id: string } };
}

/** Single conversion from an unavailable `ActionAvailability` to an `ActionError`, preserving `kind`, `text_key`, and `text_args`. */
export function actionErrorFromAvailability(
  availability: Extract<ActionAvailability, { readonly available: false }>,
  fallback?: { readonly code?: string; readonly reason?: string },
): ActionError {
  const code = availability.code || fallback?.code || "actions.unavailable";
  return new ActionError(
    code,
    availability.reason || fallback?.reason || "Action is no longer available",
    {
      ...(availability.kind !== undefined ? { kind: availability.kind } : {}),
      text_key: availability.text_key ?? ACTION_ERROR_TEXT_KEYS[availability.kind ?? platformErrorKind(code) ?? "invalid"],
      ...(availability.text_args !== undefined ? { text_args: availability.text_args } : {}),
    },
  );
}

const matchesActionReference = (view: ActionView, reference: ActionReference): boolean =>
  view.capability_id === reference.capability_id
  && (!reference.provider_id || view.provider.provider_id === reference.provider_id);

/**
 * The view a directory shows for `reference`: the same id and version, and the same provider when the reference names one. The one
 * match rule, for a client whose directory has no lookup of one action (a transport that only lists) and for test doubles; a
 * directory with two such providers names none and answers as the registry does (`resolveAction`, batch 113 W1-f): the visible
 * `actions.provider_ambiguous` with every candidate, in provider-id order.
 */
export function actionViewFor(views: readonly ActionView[], reference: ActionReference): ActionView | undefined {
  const matches = views.filter(view => matchesActionReference(view, reference));
  // Two providers of the same id and version, the reference naming neither: none is picked for the caller.
  if (matches.length > 1) {
    const candidates = matches.map(view => ({ provider_id: view.provider.provider_id, ...(view.provider.plugin_id ? { plugin_id: view.provider.plugin_id } : {}),
      title: view.provider.title, ...(view.action.description ? { summary: view.action.description } : {}) }))
      .sort((left, right) => compareCodeUnits(left.provider_id, right.provider_id));
    throw new ActionError("actions.provider_ambiguous", "Multiple providers match the action reference", { details: { candidates }, text_key: "common.error.same-name-choice" });
  }
  return matches[0];
}

/**
 * Look up one action by reference without listing the whole directory when the client provides `discoverOne` and the
 * reference names its provider. Without a provider, or on a client that only lists, falls back to listing via `actionViewFor`.
 */
export async function exactActionView(
  client: Pick<ActionClient, "discover"> & Partial<Pick<ActionClient, "discoverOne">>,
  caller: ActionCallContext,
  reference: ActionReference,
): Promise<ActionView | undefined> {
  if (reference.provider_id && client.discoverOne) {
    const view = await client.discoverOne(caller, reference);
    return view && matchesActionReference(view, reference) ? view : undefined;
  }
  return actionViewFor(await client.discover(caller), reference);
}

/** `exactActionView` for a client already bound to its caller. */
export async function exactBoundActionView(
  client: Pick<BoundActionClient, "discover"> & Partial<Pick<BoundActionClient, "discoverOne">>,
  reference: ActionReference,
): Promise<ActionView | undefined> {
  if (reference.provider_id && client.discoverOne) {
    const view = await client.discoverOne(reference);
    return view && matchesActionReference(view, reference) ? view : undefined;
  }
  return actionViewFor(await client.discover(), reference);
}

export function bindActionClient(client: ActionClient, context: () => ActionCallContext): BoundActionClient {
  return {
    discover: async () => client.discover(context()),
    discoverOne: async reference => client.discoverOne(context(), reference),
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "page_context" | "locale" | "assert_authority_current" | "retainBackgroundAuthority" | "query_only" | "assert_memory_sources_current">, transport?: ActionInvokeTransport) => {
      const bound = context(), caller = transport?.on_progress ? { ...bound, on_progress: transport.on_progress } : bound;
      return await client.invoke(control ? { ...caller, query_only: caller.query_only || control.query_only || undefined, signal: caller.signal && control.signal ? AbortSignal.any([caller.signal, control.signal]) : control.signal ?? caller.signal, page_context: control.page_context ?? caller.page_context, locale: control.locale ?? caller.locale,
        retain_background_authority: control.retainBackgroundAuthority ? (references, additionalPermissions) => boundBackgroundAuthority(caller, definition, references, control.retainBackgroundAuthority!(), additionalPermissions) : undefined,
        assert_memory_sources_current: caller.assert_memory_sources_current || control.assert_memory_sources_current ? sources => {
          requireSynchronous(caller.assert_memory_sources_current?.(sources), "Source check must complete synchronously");
          requireSynchronous(control.assert_memory_sources_current?.(sources), "Source check must complete synchronously");
        } : undefined,
        ...withControlChecks(caller, control) } : caller, definition, input) as Output;
    } };
}

/**
 * A caller's two authority checks with a control in front of each: the control's fence before the caller's own validation, and
 * the control's final check before the caller's, both synchronous at the dispatcher's last boundary. Every client that carries a
 * control into a call it makes (a bound client, the person's own client, a plugin's delegated call) joins it here, so a control
 * that says the call no longer counts stops it whoever forwards it.
 */
export function withControlChecks(caller: ActionCallContext, control: Pick<ActionExecutionContext, "beforeEffect" | "assert_authority_current">): Pick<ActionCallContext, "validate_authority" | "assert_authority_current"> {
  return {
    validate_authority: async reference => {
      await control.beforeEffect();
      await caller.validate_authority?.(reference);
    },
    assert_authority_current: (reference, requiredPermissions) => {
      // The control belongs to its original caller; the bound caller owns the child's reference and permissions.
      requireSynchronous(control.assert_authority_current?.(), "Final authority check must complete synchronously");
      requireSynchronous(caller.assert_authority_current?.(reference, requiredPermissions), "Final authority check must complete synchronously");
    },
  };
}

/** Keep both identities when a bound client accepts work on behalf of a parent. */
function boundBackgroundAuthority(caller: ActionCallContext, definition: ActionDefinition, references: readonly ActionReference[], parent: RetainedActionAuthority, additionalPermissions: readonly string[] = []): RetainedActionAuthority {
  const required = [...new Set([...definition.action.permissions, ...additionalPermissions])];
  if (!required.every(permission => caller.permissions.includes(permission))) {
    parent.dispose?.();
    throw new ActionError("actions.forbidden", "Cannot retain authority the caller lacks", { text_key: "common.error.forbidden" });
  }
  let own: RetainedActionAuthority | undefined;
  try {
    own = caller.retain_background_authority?.(references, additionalPermissions);
  } catch (error) {
    parent.dispose?.();
    throw error;
  }
  const signals = [parent.signal, own?.signal].filter((s): s is AbortSignal => s !== undefined);
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  const dispose = parent.dispose || own?.dispose ? () => { parent.dispose?.(); own?.dispose?.(); } : undefined;
  const check = () => {
    requireSynchronous(parent.assertCurrent());
    assertCallerAuthorityCurrent(caller, references, required, own);
  };
  return Object.assign(async () => {
    check();
    await parent();
    if (own) await own();
    else {
      for (const ref of references) await caller.validate_authority?.(ref);
      await caller.validate_permissions?.(required);
    }
    check();
  }, {
    assertCurrent: check,
    ...(signal ? { signal } : {}),
    ...(dispose ? { dispose } : {}),
  });
}

function assertCallerAuthorityCurrent(caller: ActionCallContext, references: readonly ActionReference[], required: readonly string[], retained?: RetainedActionAuthority): void {
  if (retained) {
    requireSynchronous(retained.assertCurrent());
    return;
  }
  caller.signal?.throwIfAborted();
  for (const ref of references) requireSynchronous(caller.assert_authority_current?.(ref, required));
}

/** Keep the originating operation's transport authority when it calls a nested action or scene.
 * This does not grant permissions; the dispatcher still checks each target's current registration and policy.
 * An origin without a provider is the running action itself: its provider is the one the dispatcher resolved (PG-030). */
export function retainActionAuthority<Context extends ActionCallContext>(context: Context, origin: ActionReference, beforeEffect?: () => Promise<void>): Context {
  const validate = context.validate_authority;
  const assertCurrent = context.assert_authority_current;
  const pinned = pinnedOrigin(context, origin);
  if (!validate && !beforeEffect && !assertCurrent) return context;
  return { ...context, validate_authority: async (reference: ActionReference) => {
    await validate?.(pinned);
    if (reference.capability_id !== pinned.capability_id || reference.provider_id !== pinned.provider_id) await validate?.(reference);
    await beforeEffect?.();
  }, assert_authority_current: (reference?: ActionReference, requiredPermissions?: readonly string[]) => {
    requireSynchronous(assertCurrent?.(), "Final authority check must complete synchronously");
    requireSynchronous(assertCurrent?.(pinned, requiredPermissions), "Final authority check must complete synchronously");
    if (reference && (reference.capability_id !== pinned.capability_id || reference.provider_id !== pinned.provider_id)) {
      requireSynchronous(assertCurrent?.(reference, requiredPermissions), "Final authority check must complete synchronously");
    }
  } };
}

function pinnedOrigin(context: ActionCallContext, origin: ActionReference): ExactActionReference {
  if (origin.provider_id) return { capability_id: origin.capability_id, provider_id: origin.provider_id };
  const running = (context as Partial<ActionExecutionContext>).current_action;
  if (running?.capability_id !== origin.capability_id) {
    throw new ActionError("actions.reference_invalid", "Only an executing action may omit the provider", { text_key: "common.error.invalid" });
  }
  return { capability_id: running.capability_id, provider_id: running.provider_id };
}

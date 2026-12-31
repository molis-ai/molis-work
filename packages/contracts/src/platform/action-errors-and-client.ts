import type { TextArgs } from "./ui-surface-types.js";
import type { ActionAvailability, ActionCallContext, ActionDefinition, ActionExecutionContext, ActionReference, ActionView, ExactActionReference, RetainedActionAuthority } from "./actions.js";
import { compareCodeUnits } from "./json.js";

// ── action-errors.ts ──

/** The sorts of failure, each with one HTTP status in the plugin SDK. 401, 410, 415 and 422 have no kind: they misdescribe who failed. */
export const ACTION_ERROR_KIND_NAMES = ["invalid", "forbidden", "not_found", "conflict", "too_large", "rate_limited", "cancelled", "internal", "upstream", "unavailable", "timeout"] as const;
export type ActionErrorKind = (typeof ACTION_ERROR_KIND_NAMES)[number];

export const ACTION_ERROR_TEXT_KEYS = {
  invalid: "common.error.invalid",
  forbidden: "common.error.forbidden",
  not_found: "common.error.not-found",
  conflict: "common.error.conflict",
  too_large: "common.error.too-large",
  rate_limited: "common.error.rate-limited",
  cancelled: "common.error.cancelled",
  internal: "common.error.internal",
  upstream: "common.error.upstream",
  unavailable: "common.error.unavailable",
  timeout: "common.error.timeout",
} as const satisfies Record<ActionErrorKind, string>;

export interface ActionErrorText {
  readonly key: string;
  readonly args?: TextArgs;
}

/**
 * What the person can do next about a failure, as a typed action a page offers as a button. The failure's owner names it (in the
 * code's declaration, or where it raises); a page offers only the ones it can carry out and never picks one from the words.
 * - `retry`: running the same request again is safe, because nothing it was to do was done.
 * - `retry_save`: the answer is kept; only saving it is tried again, without asking the model again.
 * - `check_result`: whether it was done is not known; look at the result before doing anything again. Never offered with `retry`.
 * - `open_model_settings`, `reconnect`: the person's model or service connection needs fixing first.
 * - `adjust_materials`: what was sent is too large for the model; change what is sent and try again.
 * - `ask_person`: it is the person's own to do, and was asked for with nobody there. Nothing went wrong and nothing was done: it waits for their
 *   press, which does it as them. A page has no button for it; whoever runs work with nobody there offers the press.
 */
export const ACTION_RECOVERY_NAMES = ["retry", "retry_save", "check_result", "open_model_settings", "reconnect", "adjust_materials", "ask_person"] as const;
export type ActionRecovery = (typeof ACTION_RECOVERY_NAMES)[number];

export function isActionRecovery(value: unknown): value is ActionRecovery {
  return typeof value === "string" && (ACTION_RECOVERY_NAMES as readonly string[]).includes(value);
}

/** Where the platform's own steps lead: the settings page that fixes the failure. Every other step is the caller's to carry out. */
export const ACTION_RECOVERY_SETTINGS = { open_model_settings: "/settings/models", reconnect: "/settings/connections" } as const satisfies Partial<Record<ActionRecovery, string>>;

export interface ActionErrorOptions {
  /** Without one, the platform table (`ACTION_ERROR_KINDS`) says what a code is; a code nobody classified is a caller mistake (`invalid`). */
  readonly kind?: ActionErrorKind;
  /** Owner data the caller may need, e.g. the current version of a record that was changed under it. Shown to the caller as is. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** The words for the person: the owner's key (or a shared one, `common.error.<kind>`), read at the exit in the reader's language (decision 97). */
  readonly text_key: string;
  /** Placeholder values for `text_key`. A list, number or date is formatted where the words are shown, in the reader's language, never at the raise. */
  readonly text_args?: TextArgs;
  /** The next step this failure offers; without one, the step its platform code implies (`platformErrorRecovery`), if any. */
  readonly recovery?: ActionRecovery;
  readonly cause?: unknown;
}

const ACTION_ERROR_BRAND = /* @__PURE__ */ Symbol.for("molis.work.ActionError");

/**
 * On a Host refusal a plugin in another process was handed: the Host's ref for it (`extension-host/marshal.ts` sets it with the same
 * registry key). A body the plugin answers with carries it as `platform_ref`, so the Host's exit can tell its own refusal by it and
 * read the Host's words; the ref never leaves the Host.
 */
export const PLATFORM_REFUSAL_REF = /* @__PURE__ */ Symbol.for("molis.work.platformRefusalRef");

export class ActionError extends Error {
  // `declare`: no own field unless the error was given one, so a plain error stays `{ name, code, message }`.
  declare readonly kind?: ActionErrorKind;
  declare readonly details?: Readonly<Record<string, unknown>>;
  declare readonly text_key?: string;
  declare readonly text_args?: TextArgs;
  declare readonly recovery?: ActionRecovery;

  // The words are required by type; a caller the compiler did not see (a plugin's JavaScript) still gets an error, read by its kind.
  constructor(readonly code: string, message: string, options: ActionErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ActionError";
    if (options?.kind) this.kind = options.kind;
    if (options?.details) this.details = options.details;
    if (options?.text_key) this.text_key = options.text_key;
    if (options?.text_args) this.text_args = options.text_args;
    const recovery = options?.recovery ?? platformErrorRecovery(code);
    if (recovery) this.recovery = recovery;
  }

  get [ACTION_ERROR_BRAND](): true { return true; }

  /** Recognize ActionErrors constructed by another bundled copy of contracts or rebuilt across ExtensionHost IPC. */
  static [Symbol.hasInstance](this: { readonly prototype: object }, value: unknown): boolean {
    if (!(value instanceof Error)) return false;
    if (Object.prototype.isPrototypeOf.call(this.prototype, value)) return true;
    return this === ActionError && (value as { readonly [ACTION_ERROR_BRAND]?: unknown })[ACTION_ERROR_BRAND] === true;
  }
}

/** Whether a value is a promise or anything else with a `then` method, whichever realm or library made it. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { readonly then?: unknown } | null | undefined)?.then === "function";
}

export function requireSynchronous<T>(value: T, message = "This operation requires an asynchronous call"): Exclude<T, PromiseLike<unknown>> {
  if (isThenable(value)) {
    // Observe an already running promise's rejection. Promise.resolve would start a
    // lazy thenable even though the operation has been refused. The native method
    // checks the promise's internal slots without invoking the caller's then.
    try { void Promise.prototype.then.call(value, undefined, () => undefined); }
    catch { /* A non-promise thenable is refused below just like a promise. */ }
    throw new ActionError("actions.async_required", message, { text_key: "common.error.internal" });
  }
  return value as Exclude<T, PromiseLike<unknown>>;
}

/** What a check made of others asks: a signal that must not have aborted, or a function, with the words it is asked with. */
export type CheckPart = AbortSignal | (() => unknown) | { readonly ask: (word: string) => unknown; readonly word: string };
/** Shared by the symbol registry: a plugin's package carries its own copy of this file. */
export const CHECK_PARTS: unique symbol = Symbol.for("molis.work.checkParts") as never;

/**
 * One check that asks others in order and nothing else; the first that throws ends it. It says what it asks (`CHECK_PARTS`), so where the
 * Host holds a plugin's check that only asks the Host's own functions, it asks them itself instead of waiting for the plugin's process
 * to ask them back (`extension-host/peer.ts`). A check with anything of its own to decide is written as a plain function.
 */
export function checkAll(...asked: readonly (CheckPart | undefined)[]): () => void {
  const parts = asked.flatMap((part): readonly CheckPart[] => !part ? [] : typeof part === "function" ? (part as { readonly [CHECK_PARTS]?: readonly CheckPart[] })[CHECK_PARTS] ?? [part] : [part]);
  return Object.defineProperty(() => {
    for (const part of parts) {
      if ("throwIfAborted" in part) part.throwIfAborted();
      else requireSynchronous(typeof part === "function" ? part() : part.ask(part.word), "Final authority check must be synchronous");
    }
  }, CHECK_PARTS, { value: parts });
}

/** Minimal caller shape checked by `assertCallerCurrent`: any `ActionCallContext`, `ActionExecutionContext`, or execution control. */
export type CallerCurrentCheck = {
  readonly signal?: AbortSignal;
  readonly assert_authority_current?: (reference?: ActionReference, requiredPermissions?: readonly string[]) => void;
};

/**
 * Synchronously verify that a caller's cancellation signal has not fired and its authority is still current (`C-09`).
 * Rejects async `assert_authority_current` implementations via `requireSynchronous`.
 */
export function assertCallerCurrent(
  caller: CallerCurrentCheck,
  reference?: ActionReference,
  requiredPermissions?: readonly string[],
): void {
  caller.signal?.throwIfAborted();
  if (!caller.assert_authority_current) return;
  if (reference === undefined && requiredPermissions === undefined) {
    requireSynchronous(caller.assert_authority_current(), "Final authority check must complete synchronously");
    return;
  }
  requireSynchronous(
    caller.assert_authority_current(reference, requiredPermissions),
    "Final authority check must complete synchronously",
  );
}

/** For an Error of another class that carries one of our codes, its kind and its words: every exit then reads it as an `ActionError`. */
export function asActionError<E extends Error & { readonly code: string }>(error: E): E {
  return Object.defineProperty(error, ACTION_ERROR_BRAND, { value: true });
}

/** Reads a non-empty string `code` field from an unknown error-like value without relying on `instanceof`. */
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code } = error as { readonly code?: unknown };
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

/** Reads an error's message without assuming `error` is an `Error` instance. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether `error` carries a string `code` starting with `prefix` (read by shape, never `instanceof`, so errors
 * constructed by another bundled copy of contracts or rebuilt across ExtensionHost IPC still match).
 */
export function hasErrorCodePrefix(error: unknown, prefix: string): error is { readonly code: string } {
  const code = errorCode(error);
  return code !== undefined && code.startsWith(prefix);
}

const K_INVALID = "invalid", K_FORBIDDEN = "forbidden", K_NOT_FOUND = "not_found", K_CONFLICT = "conflict",
  K_TOO_LARGE = "too_large", K_RATE_LIMITED = "rate_limited", K_CANCELLED = "cancelled", K_INTERNAL = "internal",
  K_UPSTREAM = "upstream", K_UNAVAILABLE = "unavailable", K_TIMEOUT = "timeout";

/**
 * The platform's own codes (`actions.*`, and the protocol codes the helpers in this package raise) and what sort of failure each is.
 * One row for every code that exists: a row is a current code, not an alias, and goes when its last raise site goes. An owner's
 * codes are not here; the owner gives each its kind with `defineErrorCodes`.
 */
export const ACTION_ERROR_KINDS = {
  // The caller may not do this, here or at all.
  "actions.forbidden": K_FORBIDDEN, "actions.scope_mismatch": K_FORBIDDEN, "actions.owner_mismatch": K_FORBIDDEN, "actions.plugin_permission": K_FORBIDDEN,
  "actions.home_mismatch": K_FORBIDDEN, "actions.plugin_disabled": K_FORBIDDEN, "actions.unauthenticated": K_FORBIDDEN,
  // It leaves this computer, and only the person may say so, at the time and for this one (C-08): nothing that runs by itself does it.
  "actions.person_required": K_FORBIDDEN,
  // The thing asked for is not there (any more).
  "actions.missing": K_NOT_FOUND, "actions.binding_missing": K_NOT_FOUND, "actions.judgment_deleted": K_NOT_FOUND, "actions.judgment_use_missing": K_NOT_FOUND,
  "actions.recommendation_missing": K_NOT_FOUND, "actions.subject_unavailable": K_NOT_FOUND,
  // It changed under the caller, or two things claim the same place: read again and decide again. The whole `actions.event_*` and
  // `actions.offer_*` families are here because the Home dock has always answered 409 for them.
  "actions.conflict": K_CONFLICT, "actions.subject_changed": K_CONFLICT, "actions.binding_changed": K_CONFLICT, "actions.provider_changed": K_CONFLICT, "actions.host_replaced": K_CONFLICT,
  "actions.provider_replaced": K_CONFLICT, "actions.definition_changed": K_CONFLICT, "actions.configuration_changed": K_CONFLICT, "actions.expired": K_CONFLICT,
  "actions.offer_changed": K_CONFLICT, "actions.offer_invalid": K_CONFLICT, "actions.offer_source_changed": K_CONFLICT,
  "actions.event_changed": K_CONFLICT, "actions.event_invalid": K_CONFLICT, "actions.event_source_changed": K_CONFLICT,
  "actions.judgment_use_reserved": K_CONFLICT,
  // The id of a request that was done is used for something else: what is asked now needs an id of its own.
  "actions.request_reused": K_CONFLICT,
  // The input or the declaration is wrong.
  "actions.input_invalid": K_INVALID, "actions.project_required": K_INVALID, "actions.reference_invalid": K_INVALID,
  "actions.binding_invalid": K_INVALID, "actions.transport_invalid": K_INVALID, "actions.usage_invalid": K_INVALID, "actions.schema_invalid": K_INVALID,
  "actions.definition_invalid": K_INVALID, "actions.provider_invalid": K_INVALID, "actions.target_invalid": K_INVALID, "actions.judgment_incompatible": K_INVALID,
  "actions.judgment_use_ambiguous": K_INVALID, "actions.subject_incompatible": K_INVALID, "actions.subject_mismatch": K_INVALID, "actions.subject_ambiguous": K_INVALID,
  "actions.recommendation_incompatible": K_INVALID, "actions.gateway_mismatch": K_INVALID, "actions.home_required": K_INVALID, "actions.dependency_cycle": K_INVALID,
  "actions.provider_ambiguous": K_INVALID,
  "actions.input_too_large": K_TOO_LARGE,
  "actions.rate_limited": K_RATE_LIMITED,
  "actions.cancelled": K_CANCELLED,
  "actions.timeout": K_TIMEOUT,
  // Not available now: something it needs is off, not set up, not running, or not reachable.
  "actions.connection_required": K_UNAVAILABLE, "actions.unredeemed": K_UNAVAILABLE, "actions.plugin_unavailable": K_UNAVAILABLE,
  "actions.service_unavailable": K_UNAVAILABLE, "actions.host_closed": K_UNAVAILABLE, "actions.connection_unavailable": K_UNAVAILABLE,
  "actions.configuration_unavailable": K_UNAVAILABLE, "actions.dependency_unknown": K_UNAVAILABLE, "actions.dependency_missing": K_UNAVAILABLE,
  "actions.provider_stopped": K_UNAVAILABLE, "actions.stopped": K_UNAVAILABLE, "actions.source_unavailable": K_UNAVAILABLE,
  "actions.recommendation_unavailable": K_UNAVAILABLE, "actions.schema_unsupported": K_UNAVAILABLE, "actions.unavailable": K_UNAVAILABLE,
  // No usable text model is set up for this call (none chosen, the chosen one gone, or one that cannot take what is sent).
  "actions.model_required": K_UNAVAILABLE,
  "actions.reauthorize": K_UNAVAILABLE, "actions.mcp_unavailable": K_UNAVAILABLE, "actions.binding_disabled": K_UNAVAILABLE,
  "actions.binding_required": K_UNAVAILABLE, "actions.discovery_required": K_UNAVAILABLE, "actions.host_context_missing": K_UNAVAILABLE,
  // Something we called did not answer completely.
  "actions.delivery_unknown": K_UPSTREAM,
  // Our own failure, or an outcome we cannot tell.
  "actions.execution_failed": K_INTERNAL, "actions.judgment_failed": K_INTERNAL,
  "actions.async_required": K_INTERNAL, "actions.output_invalid": K_INTERNAL, "actions.outcome_unknown": K_INTERNAL,
  // The protocol codes the helpers in this package raise.
  "placement.same_location": K_INVALID, "search.entry_duplicate": K_INVALID, "files.entry_duplicate": K_INVALID,
} as const satisfies Readonly<Record<string, ActionErrorKind>>;

/**
 * The next step a platform code implies, whoever raises it: the outcome is not known, or a connection the call needs is missing.
 * A raise site may still name another.
 */
const ACTION_ERROR_RECOVERIES: Readonly<Partial<Record<keyof typeof ACTION_ERROR_KINDS, ActionRecovery>>> = {
  "actions.outcome_unknown": "check_result", "actions.delivery_unknown": "check_result",
  "actions.connection_required": "reconnect", "actions.reauthorize": "reconnect", "actions.binding_required": "reconnect",
  "actions.model_required": "open_model_settings",
};

export function platformErrorRecovery(code: string): ActionRecovery | undefined {
  return Object.hasOwn(ACTION_ERROR_RECOVERIES, code) ? ACTION_ERROR_RECOVERIES[code as keyof typeof ACTION_ERROR_RECOVERIES] : undefined;
}

/** `<prefix>.<reason>`: lower-case words joined by dots, the owner's name first. */
export const ACTION_ERROR_CODE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/u;
const OWNER_PREFIX = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/u;
const ERROR_REASON = /^[a-z][a-z0-9_]*$/u;

export function isActionErrorKind(value: unknown): value is ActionErrorKind {
  return typeof value === "string" && (ACTION_ERROR_KIND_NAMES as readonly string[]).includes(value);
}

/** What sort of failure a platform code is, or nothing when the code is an owner's. */
export function platformErrorKind(code: string): ActionErrorKind | undefined {
  return Object.hasOwn(ACTION_ERROR_KINDS, code) ? ACTION_ERROR_KINDS[code as keyof typeof ACTION_ERROR_KINDS] : undefined;
}

/** What `defineErrorCodes` gives back: one function per declared reason, each raising that code's `ActionError`. */
export type ErrorCodeRaisers<Reasons extends Readonly<Record<string, ActionErrorKind>>> = {
  readonly [Reason in keyof Reasons & string]: (
    message: string,
    text: ActionErrorText,
    details?: Readonly<Record<string, unknown>>,
    /** This one failure's next step, when it differs from the code's: one code an owner raises for several underlying causes. */
    recovery?: ActionRecovery,
  ) => ActionError;
};

function declaredCode(prefix: string, reason: string, kind: unknown): string {
  if (!ERROR_REASON.test(reason)) throw new TypeError(`Invalid error reason ${JSON.stringify(reason)}: start with a lowercase letter and use lowercase letters, digits or underscores`);
  const code = `${prefix}.${reason}`;
  if (!isActionErrorKind(kind)) throw new TypeError(`Unknown kind ${JSON.stringify(kind)} for ${code}: expected one of ${ACTION_ERROR_KIND_NAMES.join(", ")}`);
  if (platformErrorKind(code)) throw new TypeError(`Cannot redeclare platform error code ${code}`);
  return code;
}

/**
 * An owner declares its codes once, `defineErrorCodes("notes", { not_found: "not_found" })`; each entry raises an `ActionError` with the code
 * `<prefix>.<reason>` and that kind. The prefix is the owner's name (a second word after it groups a family: `notes.event`); `actions`
 * is the platform's, and a platform code cannot be declared again. `recoveries` names the next step a code offers the person, for the
 * codes whose meaning implies one (`{ save_failed: "retry_save" }`).
 */
export function defineErrorCodes<const Reasons extends Readonly<Record<string, ActionErrorKind>>>(prefix: string, reasons: Reasons,
  recoveries?: Readonly<{ [Reason in keyof Reasons]?: ActionRecovery }>): ErrorCodeRaisers<Reasons> {
  if (!OWNER_PREFIX.test(prefix)) throw new TypeError(`Invalid error prefix ${JSON.stringify(prefix)}: use dot-separated owner names starting with a lowercase letter`);
  if (prefix.split(".")[0] === "actions") throw new TypeError(`Error prefix ${JSON.stringify(prefix)} is reserved for platform actions`);
  const raise = (code: string, kind: ActionErrorKind, codeStep: ActionRecovery | undefined) => (
    message: string,
    text: ActionErrorText,
    details?: Readonly<Record<string, unknown>>,
    recovery?: ActionRecovery,
  ) => new ActionError(code, message, { kind, details, text_key: text?.key, text_args: text?.args, recovery: recovery ?? codeStep });
  const declared: Readonly<Record<string, unknown>> = recoveries ?? {};
  for (const [reason, recovery] of Object.entries(declared)) {
    if (!Object.hasOwn(reasons, reason)) throw new TypeError(`Recovery for ${prefix}.${reason} names a reason that is not declared`);
    if (!isActionRecovery(recovery)) throw new TypeError(`Recovery ${JSON.stringify(recovery)} of ${prefix}.${reason} is not one of ${ACTION_RECOVERY_NAMES.join(", ")}`);
  }
  return Object.fromEntries(Object.entries(reasons).map(([reason, kind]) => [reason,
    raise(declaredCode(prefix, reason, kind), kind, declared[reason] as ActionRecovery | undefined)])) as ErrorCodeRaisers<Reasons>;
}

// ── action-client.ts ──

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

/** What a caller may hand on from the call it is running in: cancellation, checks and language, never an identity or what the Host knows of it. */
export type ActionClientControl = Pick<ActionExecutionContext, "signal" | "beforeEffect" | "locale" | "assert_authority_current" | "retainBackgroundAuthority" | "query_only" | "assert_memory_sources_current">;

/** An entrypoint binds its authenticated context once; callers supply only business input. */
export interface BoundActionClient {
  discover(): Promise<readonly ActionView[]>;
  discoverOne(reference: ActionReference): Promise<ActionView | undefined>;
  invoke<Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: ActionClientControl, transport?: ActionInvokeTransport): Promise<Output>;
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
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: ActionClientControl, transport?: ActionInvokeTransport) => {
      const bound = context(), caller = transport?.on_progress ? { ...bound, on_progress: transport.on_progress } : bound;
      return await client.invoke(control ? { ...caller, query_only: caller.query_only || control.query_only || undefined, signal: caller.signal && control.signal ? AbortSignal.any([caller.signal, control.signal]) : control.signal ?? caller.signal, locale: control.locale ?? caller.locale,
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
    // Each side answers for a target itself; a side that cannot refuses.
    forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[] }) => {
      check();
      if (!parent.forTargets || own && !own.forTargets) throw new ActionError("actions.forbidden", "This background authority does not reach other actions", { text_key: "common.error.forbidden" });
      const reached = own ? { ...caller, retain_background_authority: (refs: readonly ActionReference[], permissions?: readonly string[]) => own.forTargets!(refs, { permissions }) } : caller;
      return boundBackgroundAuthority(reached, definition, targets, parent.forTargets(targets, options), options?.permissions);
    },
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

/** Keep the originating operation's transport authority when it calls a nested action.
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

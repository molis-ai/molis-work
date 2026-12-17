// One error model (specs/archive/repository-anti-corruption W3-02). An error is a code, a message, and optionally a kind and details.
// The code says whose error it is: `<owner>.<reason>`, the owner's name first. The kind says what sort of failure it is, and the
// transport (plugin SDK `actionHttpStatus`) derives its status from the kind, so no plugin keeps a status table of its own.

import type { TextArgs } from "./ui-text.js";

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
 */
export const ACTION_RECOVERY_NAMES = ["retry", "retry_save", "check_result", "open_model_settings", "reconnect", "adjust_materials"] as const;
export type ActionRecovery = (typeof ACTION_RECOVERY_NAMES)[number];

export function isActionRecovery(value: unknown): value is ActionRecovery {
  return typeof value === "string" && (ACTION_RECOVERY_NAMES as readonly string[]).includes(value);
}

/** Where the platform's own steps lead: the settings page that fixes the failure. Every other step is the caller's to carry out. */
export const ACTION_RECOVERY_SETTINGS = { open_model_settings: "/settings/models", reconnect: "/settings/connectors" } as const satisfies Partial<Record<ActionRecovery, string>>;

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

const ACTION_ERROR_BRAND = Symbol.for("molis.work.ActionError");

/**
 * On a Host refusal a plugin in another process was handed: the Host's ref for it (`extension-host/marshal.ts` sets it with the same
 * registry key). A body the plugin answers with carries it as `platform_ref`, so the Host's exit can tell its own refusal by it and
 * read the Host's words; the ref never leaves the Host.
 */
export const PLATFORM_REFUSAL_REF = Symbol.for("molis.work.platformRefusalRef");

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

  /** Recognize ActionErrors constructed by another bundled copy of contracts or rebuilt across ExtensionHost IPC. */
  static [Symbol.hasInstance](this: { readonly prototype: object }, value: unknown): boolean {
    if (!(value instanceof Error)) return false;
    if (Object.prototype.isPrototypeOf.call(this.prototype, value)) return true;
    return this === ActionError && (value as { readonly [ACTION_ERROR_BRAND]?: unknown })[ACTION_ERROR_BRAND] === true;
  }
}

Object.defineProperty(ActionError.prototype, ACTION_ERROR_BRAND, { value: true });

/** For an Error of another class that carries one of our codes, its kind and its words: every exit then reads it as an `ActionError`. */
export function asActionError<E extends Error & { readonly code: string }>(error: E): E {
  return Object.defineProperty(error, ACTION_ERROR_BRAND, { value: true });
}

const [K_INVALID, K_FORBIDDEN, K_NOT_FOUND, K_CONFLICT, K_TOO_LARGE, K_RATE_LIMITED, K_CANCELLED, K_INTERNAL, K_UPSTREAM, K_UNAVAILABLE, K_TIMEOUT] = ACTION_ERROR_KIND_NAMES;

/**
 * The platform's own codes (`actions.*`, and the protocol codes the helpers in this package raise) and what sort of failure each is.
 * One row for every code that exists: a row is a current code, not an alias, and goes when its last raise site goes. An owner's
 * codes are not here; the owner gives each its kind with `defineErrorCodes`.
 */
export const ACTION_ERROR_KINDS = {
  // The caller may not do this, here or at all.
  "actions.forbidden": K_FORBIDDEN, "actions.scope_mismatch": K_FORBIDDEN, "actions.owner_mismatch": K_FORBIDDEN, "actions.plugin_permission": K_FORBIDDEN,
  "actions.home_mismatch": K_FORBIDDEN, "actions.plugin_disabled": K_FORBIDDEN, "actions.unauthenticated": K_FORBIDDEN,
  // The thing asked for is not there (any more).
  "actions.missing": K_NOT_FOUND, "actions.binding_missing": K_NOT_FOUND, "actions.judgment_deleted": K_NOT_FOUND, "actions.scene_missing": K_NOT_FOUND,
  "actions.recommendation_missing": K_NOT_FOUND, "actions.subject_unavailable": K_NOT_FOUND,
  // It changed under the caller, or two things claim the same place: read again and decide again. The whole `actions.event_*` and
  // `actions.offer_*` families are here because the Home dock has always answered 409 for them.
  "actions.conflict": K_CONFLICT, "actions.subject_changed": K_CONFLICT, "actions.binding_changed": K_CONFLICT, "actions.provider_changed": K_CONFLICT, "actions.host_replaced": K_CONFLICT,
  "actions.provider_replaced": K_CONFLICT, "actions.definition_changed": K_CONFLICT, "actions.configuration_changed": K_CONFLICT, "actions.expired": K_CONFLICT,
  "actions.offer_changed": K_CONFLICT, "actions.offer_invalid": K_CONFLICT, "actions.offer_source_changed": K_CONFLICT,
  "actions.event_changed": K_CONFLICT, "actions.event_invalid": K_CONFLICT, "actions.event_source_changed": K_CONFLICT,
  "actions.scene_duplicate": K_CONFLICT,
  // The input or the declaration is wrong.
  "actions.input_invalid": K_INVALID, "actions.project_required": K_INVALID, "actions.reference_invalid": K_INVALID,
  "actions.binding_invalid": K_INVALID, "actions.transport_invalid": K_INVALID, "actions.usage_invalid": K_INVALID, "actions.schema_invalid": K_INVALID,
  "actions.definition_invalid": K_INVALID, "actions.provider_invalid": K_INVALID, "actions.target_invalid": K_INVALID, "actions.scene_incompatible": K_INVALID,
  "actions.scene_ambiguous": K_INVALID, "actions.subject_incompatible": K_INVALID, "actions.subject_mismatch": K_INVALID, "actions.subject_ambiguous": K_INVALID,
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

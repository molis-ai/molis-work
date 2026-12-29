import type { PluginConnectionMethod } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isRecord } from "./json-value.js";
import { ACTION_ERROR_CODE, PLATFORM_REFUSAL_REF, ACTION_ERROR_KIND_NAMES, ACTION_ERROR_TEXT_KEYS, ActionError, isActionErrorKind, isActionRecovery, platformErrorKind, type ActionErrorKind, type ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
export { errorCode, hasErrorCodePrefix } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { trySharedUiText } from "./ui/text.js";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { readTextArgs, type TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";

/** One call's fetch: the final authorization wait is followed by a synchronous check and the actual transport with no wait between. */
export function controlledConnectorFetch<Input>(fetchImpl: (input: Input, init?: RequestInit) => Promise<Response>, control: ConnectorCallControl) {
  return async function(this: unknown, input: Input, init?: RequestInit): Promise<Response> {
    const signal = AbortSignal.any([control.signal, ...(init?.signal ? [init.signal] : [])]);
    await control.beforeEffect(); control.current(); signal.throwIfAborted();
    const response = await fetchImpl.call(this, input, { ...init, signal });
    await control.beforeEffect(); control.current(); signal.throwIfAborted();
    return response;
  };
}

/** Credential and hop-by-hop headers owned by the Host and stripped before forwarding to `control.account.request`. */
export const STRIPPED_ACCOUNT_HEADERS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token", "x-subscription-token", "x-api-key",
  "host", "connection", "content-length", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "proxy-connection", "expect",
  "user-agent",
]);

function extractAccountHeaders(raw: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  if (raw instanceof Headers) {
    raw.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!STRIPPED_ACCOUNT_HEADERS.has(lower)) out[lower] = value;
    });
    return out;
  }
  const entries = Array.isArray(raw) ? raw : Object.entries(raw);
  for (const [key, value] of entries) {
    const lower = String(key).toLowerCase();
    if (!STRIPPED_ACCOUNT_HEADERS.has(lower) && value !== undefined) out[lower] = String(value);
  }
  return out;
}

/** Route integration HTTP requests strictly through `control.account.request(...)` so Host-owned credentials never enter plugin workers. */
export function createAccountFetch(control: ConnectorCallControl): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    if (!control.account) {
      throw new ActionError("actions.unavailable", "source account is unavailable", { text_key: "common.error.unavailable" });
    }
    const method = (init?.method ?? "GET").toUpperCase() as PluginConnectionMethod;
    const headers = extractAccountHeaders(init?.headers);
    const body = typeof init?.body === "string" ? init.body : undefined;
    const response = await control.account.request({
      url: input,
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    const { status, headers: responseHeaders } = response;
    return new Response(
      status === 204 || status === 205 || status === 304 ? null : response.body,
      { status, headers: responseHeaders },
    );
  };
}

// One error model (specs/archive/repository-anti-corruption W3-02): the transport derives the status from the failure's kind, and every
// entry writes the same body, { error, code, details? }. Failures are read by shape, never by `instanceof`: a Runtime bundle or the
// Studio iframe can hold its own copy of the ActionError class.

/** The one HTTP status of each kind, and the only place that holds these numbers. */
const KIND_STATUS: Readonly<Record<ActionErrorKind, number>> = {
  invalid: 400, forbidden: 403, not_found: 404, conflict: 409, too_large: 413, rate_limited: 429,
  cancelled: 499, internal: 500, upstream: 502, unavailable: 503, timeout: 504,
};

const STATUS_KIND = /* @__PURE__ */ (() => new Map<number, ActionErrorKind>([
  ...ACTION_ERROR_KIND_NAMES.map(kind => [KIND_STATUS[kind], kind] as const),
  [401, "forbidden"],
]))();

/** The code of a failure that has none of ours: it is a bug or an outage, not a mistake of the caller. */
const FALLBACK_CODE = "actions.execution_failed";

const FALLBACK_MESSAGE = "Action execution failed";

/** The shared words such a failure names, so every exit (the Host's included) tells the generic sentence by its key, never by its words. */
const FALLBACK_TEXT_KEY = "common.error.internal";

/** Resolve the generic failure fallback in the active UI locale when a UI text context is installed. */
function fallbackMessage(): string {
  return trySharedUiText(FALLBACK_TEXT_KEY) ?? FALLBACK_MESSAGE;
}

/** A failure that says only the generic sentence: our fallback code naming the fallback words. */
const isGenericFailure = (failure: { code?: unknown; text_key?: unknown } | undefined): boolean =>
  failure?.code === FALLBACK_CODE && failure.text_key === FALLBACK_TEXT_KEY;

export interface ActionErrorBody {
  /** The message, in the language the exit's `translate` hook gives it (none by default). */
  readonly error: string;
  readonly code: string;
  /** Owner data about the failure; the only place an owner puts anything. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** The shared words the failure names for itself (`ActionError` `text_key`/`text_args`), so an exit on the far side of a process or
   * HTTP boundary can still answer in the page's language. */
  readonly text_key?: string;
  readonly text_args?: TextArgs;
  /** The next step the failure offers the person (`ActionError` `recovery`), so a page across a process or HTTP boundary offers the same one. */
  readonly recovery?: ActionRecovery;
  /** The Host's diagnostic number of the call, stamped by the Host's exits, never by this SDK. */
  readonly call_id?: string;
  /** A Host refusal this plugin hands back as it was given (`PLATFORM_REFUSAL_REF`): the Host's exit reads it and removes it. */
  readonly platform_ref?: string;
}

export interface ActionErrorBodyOptions {
  /** Where the Host translates a message server-side today (the artifact edge); every other exit passes nothing. */
  translate?(message: string): string;
}

interface CodedFailure {
  readonly code: string;
  readonly message: string;
  readonly kind?: unknown;
  readonly details?: unknown;
  readonly text_key?: unknown;
  readonly text_args?: unknown;
  readonly recovery?: unknown;
}

/** A code of ours, including the shared cloud and Home tenant refusal. */
const isModelCode = (code: unknown): code is string => code === TEAM_POLICY_DENIED || (typeof code === "string" && ACTION_ERROR_CODE.test(code));

/** A failure that carries a code of ours and a message, whichever class made it. Anything else is read as having no code at all, so its kind,
 * its body code and its details cannot disagree about whether the failure is ours. */
function codedFailure(error: unknown): CodedFailure | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, message } = error as Record<string, unknown>;
  return isModelCode(code) && typeof message === "string" ? error as CodedFailure : undefined;
}

/** Cross-realm abort error detection: matches DOMException, Error, or plain objects with `name === "AbortError"` or `code === "ABORT_ERR"`. */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === "AbortError" || candidate.code === "ABORT_ERR";
}

/**
 * Whether a failure carries a code of ours, read by shape: what an exit answers by its kind (`actionErrorResponse`) rather than with
 * its generic sentence. The SDK's route binder and the Plugin Runtime's route dispatch (BL-404) ask it.
 */
export function isCodedFailure(error: unknown): boolean {
  return codedFailure(error) !== undefined;
}

/**
 * Cross-realm `ActionError` check by shape (never `instanceof`). Optionally asserts an exact `code`.
 */
export function isActionError(
  error: unknown,
  code?: string,
): error is { code: string; message: string; kind?: ActionErrorKind; details?: Record<string, unknown>; text_key?: string; text_args?: TextArgs } {
  const failure = codedFailure(error);
  return failure !== undefined && (code === undefined || failure.code === code);
}

/**
 * What sort of failure this is: the failure's own kind, else what the platform table says its code is. A code of ours
 * (`<owner>.<reason>`) that nobody classified is a caller's mistake; anything else (no code, a system error code, a thrown string) is internal.
 * A failure of the second kind answers with the code `actions.execution_failed` and `common.error.internal`; its raw message, foreign code,
 * and details are never passed on to callers (C-02).
 */
export function actionErrorKind(error: unknown): ActionErrorKind {
  const failure = codedFailure(error);
  if (!failure) return "internal";
  if (isActionErrorKind(failure.kind)) return failure.kind;
  if (failure.code === TEAM_POLICY_DENIED) return "forbidden";
  // An owner's own `<owner>.not_found` says the same without its kind, as a code that crossed a boundary may come.
  return platformErrorKind(failure.code) ?? (failure.code.endsWith(".not_found") ? "not_found" : "invalid");
}

export function actionHttpStatus(error: unknown): number {
  return KIND_STATUS[actionErrorKind(error)];
}

export function actionErrorBody(error: unknown, options: ActionErrorBodyOptions = {}): ActionErrorBody {
  const failure = codedFailure(error);
  // C-02: never expose uncoded raw Error.message (e.g. OS paths, SQLite internals) to callers.
  if (!failure) {
    const message = fallbackMessage();
    return {
      error: options.translate ? options.translate(message) : message,
      code: FALLBACK_CODE,
      text_key: FALLBACK_TEXT_KEY,
    };
  }
  const raw = failure.message;
  const code = failure.code;
  const words = !raw && code === FALLBACK_CODE && !failure.text_key ? { text_key: FALLBACK_TEXT_KEY } : textOf(failure);
  const message = !raw || (isGenericFailure(failure) && !options.translate) ? fallbackMessage() : raw;
  return {
    error: options.translate ? options.translate(message) : message,
    code,
    ...(isRecord(failure.details) ? { details: { ...failure.details } } : {}),
    ...words,
    ...(isActionRecovery(failure.recovery) ? { recovery: failure.recovery } : {}),
    ...(typeof (error as Record<symbol, unknown> | null)?.[PLATFORM_REFUSAL_REF] === "string" ? { platform_ref: (error as Record<symbol, string>)[PLATFORM_REFUSAL_REF] } : {}),
  };
}

/** The failure's own words, kept only as a key and the arguments `TextArgs` allows. */
function textOf(source: { text_key?: unknown; text_args?: unknown } | undefined): Pick<ActionErrorBody, "text_key" | "text_args"> {
  if (typeof source?.text_key !== "string" || source.text_key === "") return {};
  const args = readTextArgs(source.text_args);
  return { text_key: source.text_key, ...(args ? { text_args: args } : {}) };
}

const ANSWERED_FAILURE = /* @__PURE__ */ Symbol.for("molis.work.answeredFailure");

export function actionErrorResponse(error: unknown, options: ActionErrorBodyOptions = {}): { status: number; body: ActionErrorBody } {
  return Object.defineProperty({ status: actionHttpStatus(error), body: actionErrorBody(error, options) }, ANSWERED_FAILURE, { value: error });
}

/**
 * The failure an answer was made from (`actionErrorResponse`), in the process that made it; nothing once the answer crossed a process.
 * A plugin route's dispatch reads it to tell a refusal whose owner the Host knows (its own, handed to the plugin) from the plugin's own words.
 */
export function answeredFailure(answer: unknown): unknown {
  return answer && typeof answer === "object" ? (answer as Record<symbol, unknown>)[ANSWERED_FAILURE] : undefined;
}

const RESPONSE_WORDS = /* @__PURE__ */ Symbol.for("molis.work.responseWords");

/** The words the answering exit already chose for a failure rebuilt from its response (`actionErrorFromResponse`), for an exit that passes it on. */
export function responseWords(error: unknown): string | undefined {
  const words = error && typeof error === "object" ? (error as Record<symbol, unknown>)[RESPONSE_WORDS] : undefined;
  return typeof words === "string" ? words : undefined;
}

/** The failure a response stands for, so a caller on the other side of HTTP sees the same code, kind and details. */
export function actionErrorFromResponse(status: number, body: unknown): ActionError {
  const answer = isRecord(body) ? body : {};
  const code = isModelCode(answer.code) ? answer.code : FALLBACK_CODE;
  const kind = (code !== FALLBACK_CODE ? platformErrorKind(code) : undefined)
    ?? STATUS_KIND.get(status)
    ?? (status >= 400 && status < 500 ? "invalid" : "internal");
  const raw = typeof answer.error === "string" && answer.error !== "" ? answer.error : "";
  const words = !raw && code === FALLBACK_CODE ? { text_key: FALLBACK_TEXT_KEY } : textOf(answer);
  const message = !raw || isGenericFailure({ code, ...words }) ? fallbackMessage() : raw;
  const error = new ActionError(code, message, { kind, ...(isRecord(answer.details) ? { details: answer.details } : {}),
    text_key: words.text_key ?? ACTION_ERROR_TEXT_KEYS[kind], ...(words.text_args ? { text_args: words.text_args } : {}),
    ...(isActionRecovery(answer.recovery) ? { recovery: answer.recovery } : {}) });
  if (raw) Object.defineProperty(error, RESPONSE_WORDS, { value: raw });
  return error;
}

/** The latest time a JavaScript date can hold; a `Retry-After` past it names no time at all. */
const LATEST_TIME = 8.64e15;

/**
 * When a service asked to be retried (`Retry-After`, RFC 9110 §10.2.3), in milliseconds since the epoch: delay-seconds counted from `now`,
 * or an HTTP date. Absent, unreadable or past any date it is undefined, and the caller keeps its own wait.
 */
export function parseRetryAfter(header: string | null | undefined, now: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  const at = /^\d+$/u.test(value) ? now + Number(value) * 1_000 : Date.parse(value);
  return Number.isFinite(at) && Math.abs(at) <= LATEST_TIME ? at : undefined;
}

/** Runs `run` in a savepoint of its own: kept as a whole, or undone as a whole when it throws. */
export function withSavepoint<T>(db: { exec(sql: string): unknown }, name: string, run: () => T): T {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = run();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`));
    throw error;
  }
}

/** D0056/D0294: a failed rollback is diagnostic; it must never replace the failure that caused it. */
export function rollbackPreservingError(original: unknown, rollback: () => unknown): void {
  try { rollback(); }
  catch (rollbackError) {
    // Preserve the original identity and any existing cause. Frozen errors and primitive throws remain unchanged.
    const isErrorLike = original !== null && typeof original === "object"
      && typeof (original as { message?: unknown }).message === "string"
      && typeof (original as { name?: unknown }).name === "string";
    if (isErrorLike && Object.isExtensible(original)) {
      try { Object.defineProperty(original, "rollbackError", { value: rollbackError, configurable: true }); }
      catch { /* Diagnostic attachment must not replace the original error either. */ }
    }
  }
}

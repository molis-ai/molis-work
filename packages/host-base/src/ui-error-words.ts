import { syncErrorTextKey as syncErrorKey } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { isActionRecovery, isPlatformTextKey, isSharedRefusalTextKey, platformErrorKind, pluginMayNameTextKey, ACTION_ERROR_TEXT_KEYS, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginRaised, refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import { readTextArgs, type OwnedTextRef, type TextArg } from "@molis-ai/molis-work-contracts/platform/ui";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { actionErrorResponse, isRecord, syncReasonText, type ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader, firstLocaleMatch, matchLocale, say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { activeLocale, defaultPlatformLocale, pageLocale, platformLanguage, platformLocales, platformText } from "./request-locale.js";

// Centralized Host error localization edge (single source: `apps/workbench/resources/locales/*.json`).
// Resolves owned `text_key` (or plugin dictionary words for a plugin's own refusal), sync/model reasons,
// then structured code / kind / HTTP status to `common.error.*`; never forwards raw `Error.message`,
// while preserving `code`, `details`, `recovery`, and `call_id` / `diagnostic_id`.

const COMMON_ERROR_KEYS = [
  "common.error.invalid",
  "common.error.forbidden",
  "common.error.not-found",
  "common.error.judgment-deleted",
  "common.error.conflict",
  "common.error.too-large",
  "common.error.agent-material-too-large",
  "common.error.agent-materials-too-large",
  "common.error.image-over-runtime-size",
  "common.error.images-over-runtime-total",
  "common.error.runtime-room-full",
  "common.error.rate-limited",
  "common.error.cancelled",
  "common.error.internal",
  "common.error.upstream",
  "common.error.unavailable",
  "common.error.timeout",
  "common.error.account-session-expired",
  "common.error.account-service-unavailable",
  "common.error.account-busy",
  "common.error.account-config-incomplete",
  "common.error.account-config-missing-env",
  "common.error.account-config-invalid-env",
  "common.error.account-credential-store",
  "common.error.account-changed",
  "common.error.account-not-ready",
  "common.error.account-switching",
  "common.error.account-page-expired",
  "common.error.account-local-only-disabled",
  "common.error.sync-unavailable",
  "common.error.sync-personal-required",
  "common.error.sync-quota-exceeded",
  "common.error.sync-rate-limited",
  "common.error.sync-purge-disabled",
  "common.error.sync-confirm-purge",
  "common.error.sync-read-only",
  "common.error.team-policy-denied",
  "common.error.sync-conflict-review",
  "common.error.plugin-disabled",
  "common.error.plugin-unavailable",
  "common.error.same-name-choice",
  "common.error.connection-required",
  "common.error.storage-busy",
  "common.error.storage-no-space",
  "common.error.storage-unavailable",
  "common.error.path-protected",
  "common.error.secret-entry-unreadable",
  "common.error.outcome-unknown",
  "common.error.method-not-allowed",
  "common.error.endpoint-not-found",
  "common.error.service-stopping",
  "common.error.browser-no-page",
  "common.error.browser-file-too-large",
  "common.error.browser-download-missing",
  "common.error.browser-auth-failed",
  "common.error.model-auth",
  "common.error.model-permission",
  "common.error.model-quota",
  "common.error.model-required",
  "common.error.project-mismatch",
  "common.error.model-rate-limit",
  "common.error.model-unavailable",
  "common.error.model-network",
  "common.error.model-context-overflow",
  "common.error.model-refused",
  "common.error.model-output-truncated",
  "common.error.model-failed",
  "common.error.model-request-refused",
  "common.error.model-keyless-remote",
  "common.error.model-timed-out",
] as const;

export type CommonErrorKey = (typeof COMMON_ERROR_KEYS)[number];

const CODE_KEYS: Readonly<Record<string, CommonErrorKey>> = {
  // Platform codes (strictly validated against ACTION_ERROR_KINDS)
  "actions.input_invalid": "common.error.invalid",
  "actions.input_too_large": "common.error.too-large",
  "actions.forbidden": "common.error.forbidden",
  "actions.scope_mismatch": "common.error.forbidden",
  "actions.owner_mismatch": "common.error.forbidden",
  "actions.plugin_permission": "common.error.forbidden",
  "actions.home_mismatch": "common.error.forbidden",
  "actions.unauthenticated": "common.error.forbidden",
  "actions.plugin_disabled": "common.error.plugin-disabled",
  "actions.missing": "common.error.not-found",
  "actions.binding_missing": "common.error.not-found",
  "actions.judgment_deleted": "common.error.judgment-deleted",
  "actions.scene_missing": "common.error.not-found",
  "actions.recommendation_missing": "common.error.not-found",
  "actions.subject_unavailable": "common.error.not-found",
  "actions.conflict": "common.error.conflict",
  "actions.subject_changed": "common.error.conflict",
  "actions.rate_limited": "common.error.rate-limited",
  "actions.cancelled": "common.error.cancelled",
  "actions.timeout": "common.error.timeout",
  "actions.connection_required": "common.error.connection-required",
  "actions.connection_unavailable": "common.error.connection-required",
  "actions.reauthorize": "common.error.connection-required",
  "actions.binding_required": "common.error.connection-required",
  "actions.binding_disabled": "common.error.connection-required",
  "actions.plugin_unavailable": "common.error.plugin-unavailable",
  "actions.model_required": "common.error.model-required",
  // Two plugins offer a scene or action under the same name and the call named neither: the person picks which (user decision 94).
  "actions.provider_ambiguous": "common.error.same-name-choice",
  "actions.scene_ambiguous": "common.error.same-name-choice",
  "actions.service_unavailable": "common.error.unavailable",
  "actions.unavailable": "common.error.unavailable",
  "actions.host_closed": "common.error.unavailable",
  // The request may already have taken effect: the person checks the result before trying again (never "try again in a moment").
  "actions.delivery_unknown": "common.error.outcome-unknown",
  "actions.outcome_unknown": "common.error.outcome-unknown",
  "vcs.uncertain": "common.error.outcome-unknown",
  "actions.execution_failed": "common.error.internal",
  // Every page and plugin that passes on the model runtime's refusal of a picture says the same: its own words stay in `details.reason`.
  "agent.material_too_large": "common.error.agent-material-too-large",
  "agent.material_batch_too_large": "common.error.agent-materials-too-large",
  "agent.material_capacity_full": "common.error.runtime-room-full",
  "agent.image_over_runtime_size": "common.error.image-over-runtime-size",
  "agent.images_over_runtime_total": "common.error.images-over-runtime-total",
  // Account & space codes (horizontal/account is upstream English — always localized at Host exit)
  "account.login_required": "common.error.account-session-expired",
  "account.invalid_configuration": "common.error.account-config-incomplete",
  "account.unavailable": "common.error.account-service-unavailable",
  "account.conflict": "common.error.conflict",
  "account.rate_limited": "common.error.rate-limited",
  "account.forbidden": "common.error.forbidden",
  "account.not_found": "common.error.not-found",
  "account.invalid_request": "common.error.invalid",
  "account.upstream_invalid": "common.error.upstream",
  "account.cancelled": "common.error.cancelled",
  "account.timeout": "common.error.timeout",
  "space.changed": "common.error.account-changed",
  "space.unavailable": "common.error.account-not-ready",
  [TEAM_POLICY_DENIED]: "common.error.team-policy-denied",
  // Storage, host, IM, sandbox, connector, sync codes
  "storage.owner.busy": "common.error.storage-busy",
  "storage.schema_version_mismatch": "common.error.storage-unavailable",
  "storage.secret_entry_invalid": "common.error.secret-entry-unreadable",
  "storage.secret_entry_decryption_failed": "common.error.secret-entry-unreadable",
  "host.request_path_invalid": "common.error.invalid",
  "im.stopping": "common.error.service-stopping",
  "im.server.host_denied": "common.error.forbidden",
  "im.server.catalog_unavailable": "common.error.unavailable",
  "sandbox.storage_unavailable": "common.error.unavailable",
  "sandbox.storage_unsupported": "common.error.unavailable",
  "sandbox.storage_conflict": "common.error.conflict",
  "connector.check.rate_limited": "common.error.rate-limited",
  "connector.read.refused": "common.error.upstream",
  "connector.read.unreachable": "common.error.upstream",
  "connector.read.answered": "common.error.upstream",
};

// Codes with {count} must go through presentSyncProblems, which supplies the count.
function syncRefusalWords(record: { code?: unknown; details?: unknown }, locale?: string | null): string | null {
  const details = record.details;
  const reason = details && typeof details === "object" && "reason" in details ? details.reason : undefined;
  const collectionId = details && typeof details === "object" && "collection_id" in details ? details.collection_id : undefined;
  const key = syncErrorKey(reason, collectionId) ?? syncErrorKey(record.code, collectionId);
  return key ? readWorkbenchText(key, locale, typeof collectionId === "string" ? textArgs({collection_id: collectionId}) : undefined) : null;
}

const fallbackReaders = new Map<string, ReturnType<typeof createTextReader>>();

function resolveWorkbenchLocale(locale: string | null | undefined): string {
  return matchLocale(locale, platformLocales(), platformText().words.default);
}

function fallbackReaderFor(locale: string) {
  let reader = fallbackReaders.get(locale);
  if (!reader) {
    const fallback = platformText().words.default;
    const packs = [...new Set([locale, fallback])].flatMap((tag) => platformText().words.pack(tag) ?? []);
    reader = createTextReader({ locale, packs, intlLocale: (tag) => platformLanguage(tag)?.intl });
    fallbackReaders.set(locale, reader);
  }
  return reader;
}

/** Read any workbench locale key from its single source of truth (`apps/workbench/resources/locales/*.json`), with or without `installHostUiText()`. */
export function readWorkbenchText(key: string, localeOverride?: string | null, args?: readonly TextArg[]): string {
  return readWorkbenchRef({ owner: platformText().words.owner, key, ...(args?.length ? { args } : {}) }, localeOverride);
}

const TEXT_MODEL_MISSING_FOR = "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose";
const MODEL_SETTINGS_PAGE = "workbench.settings-sections.models";

/** A saved Host message already binds its owner and arguments. Render it with the same locale selection and cached packs. */
export function readWorkbenchRef(ref: Extract<OwnedTextRef, { key: string }>, localeOverride?: string | null): string {
  const locale = resolveWorkbenchLocale(localeOverride ?? activeLocale() ?? pageLocale() ?? defaultPlatformLocale());
  // Resolve the model settings page name at exit time in the viewer's locale rather than baking it at raise time (Decision 97).
  if (ref.key === TEXT_MODEL_MISSING_FOR && !ref.args?.some(arg => arg.name === "page")) {
    ref = { ...ref, args: [...(ref.args ?? []), ...textArgs({ page: readWorkbenchText(MODEL_SETTINGS_PAGE, locale) })] };
  }
  if (platformText().hostTextInstalled()) return say.text(ref, { locale });
  return fallbackReaderFor(locale).text(ref);
}

export function readErrorWord(key: CommonErrorKey, localeOverride?: string | null): string {
  return readWorkbenchText(key, localeOverride);
}

function statusToErrorKey(status: number): CommonErrorKey {
  if (status === 401) return "common.error.account-session-expired";
  if (status === 403) return "common.error.forbidden";
  if (status === 404) return "common.error.not-found";
  if (status === 405) return "common.error.method-not-allowed";
  if (status === 408 || status === 504) return "common.error.timeout";
  if (status === 409) return "common.error.conflict";
  if (status === 413) return "common.error.too-large";
  if (status === 429) return "common.error.rate-limited";
  if (status === 499) return "common.error.cancelled";
  if (status === 502) return "common.error.upstream";
  if (status === 503) return "common.error.unavailable";
  if (status >= 400 && status < 500) return "common.error.invalid";
  return "common.error.internal";
}

/**
 * The provider's reason a model call failed, read by the Host from the code: `model_provider.<reason>`, or that code as `details.reason`
 * beside `plugin.model_failed`. A plugin names no words or step for it: the Host gives both from the reason.
 */
function modelFailureReason(code: unknown, details: unknown): string | undefined {
  const raised = code === "plugin.model_failed" && isRecord(details) ? details.reason : code;
  return typeof raised === "string" && raised.startsWith("model_provider.") ? raised.slice("model_provider.".length) : undefined;
}

function modelFailureWords(code: unknown, details: unknown, localeOverride?: string | null): string | undefined {
  const reason = modelFailureReason(code, details);
  return reason ? platformText().modelFailureText(reason, localeOverride) : undefined;
}

/**
 * A plugin's model call the provider failed, in the Host's words for its reason; null for any other body. The plugin's own step goes
 * first: it knows what its action already did. Without one the Host offers only a step that repeats nothing, never `retry`: it cannot
 * tell whether the action wrote anything before its model call failed.
 */
function pluginModelFailure(body: { readonly code?: unknown; readonly details?: unknown; readonly recovery?: unknown }, localeOverride?: string | null):
  Pick<ActionErrorBody, "error" | "recovery"> | null {
  const reason = body.code === "plugin.model_failed" ? modelFailureReason(body.code, body.details) : undefined;
  const error = reason ? platformText().modelFailureText(reason, localeOverride) : undefined;
  if (!reason || error === undefined) return null;
  const named = platformText().modelFailureRecovery(reason);
  const recovery = isActionRecovery(body.recovery) ? body.recovery : named === "retry" ? undefined : named;
  return { error, ...(recovery ? { recovery } : {}) };
}

const KIND_KEYS: ReadonlySet<string> = new Set(Object.values(ACTION_ERROR_TEXT_KEYS));

/** Whether a body names no key, or only one of the kinds' shared sentences (what a refusal with nothing more to say carries). */
function kindSentenceOnly(body: { readonly text_key?: unknown }): boolean {
  return typeof body.text_key !== "string" || KIND_KEYS.has(body.text_key);
}

/** What a plugin's own answer with no words it may name reads as: its status's kind sentence, never one only the platform says (a 401's "signed out"). */
function kindKeyOfStatus(status: number): CommonErrorKey {
  const key = statusToErrorKey(status);
  return KIND_KEYS.has(key) ? key : "common.error.invalid";
}

function keyForError(code: string | undefined, details: unknown, status: number): CommonErrorKey {
  if (code) {
    const reason = isRecord(details) ? details.reason : undefined;
    if (code === "account.unavailable" && reason === "credential_store") {
      return "common.error.account-credential-store";
    }
    if (code === "account.conflict") {
      if (reason === "busy") return "common.error.account-busy";
      if (reason === "changed") return "common.error.account-changed";
    }
    if (Object.hasOwn(CODE_KEYS, code)) return CODE_KEYS[code]!;
    if (code.startsWith("account.")) return "common.error.account-service-unavailable";
    if (code.startsWith("sync_replication.") || code.startsWith("sync.")) return "common.error.sync-unavailable";
    const platformKind = platformErrorKind(code);
    if (platformKind) return ACTION_ERROR_TEXT_KEYS[platformKind];
  }
  return statusToErrorKey(status);
}

export function readSyncReason(code: string, options: {
  count?: number; collection_id?: string; waiting?: boolean; plugin?: () => PluginTextReader | null;
} = {}): string {
  const {count, collection_id, waiting, plugin} = options;
  if (plugin && code.includes(".error.")) {
    const reader = plugin(), pack = reader?.pack(reader.default);
    const reference = pack && syncReasonText(code, pack.messages);
    if (reference) {
      const words = pluginRefusalWords(reference, reader);
      if (words !== null) return words;
    }
  }
  const key = syncErrorKey(code, collection_id) ?? (Object.hasOwn(CODE_KEYS, code) ? CODE_KEYS[code] : undefined)
    ?? (waiting ? "workbench.sync-error.dependency-pending" : "common.error.sync-unavailable");
  const args: Record<string, string | number> = {};
  if (typeof count === "number") args.count = count;
  if (typeof collection_id === "string") args.collection_id = collection_id;
  return readWorkbenchText(key, undefined, textArgs(args));
}

/**
 * The words a failure body is read in (decision 97): the key it names (the plugin's own, when the Host reads its route with that
 * plugin's dictionary, or a shared refusal key), its sync or model reason, then its code's sentence, its kind's or its status's.
 * Never its message: that is for developers. Structured fields (`code`, `details`, `call_id`, `recovery`) stay as they are.
 */
/**
 * The words for a body, and whether they are its own key's: a body never names a key whose words it does not show. `pluginOwned` is a
 * plugin's own failure or route answer: it reads only in the words it may name or its kind's sentence, since a sync, model or code
 * sentence, and the next step that comes with it, are the platform's to say.
 */
function bodyWords(record: Record<string, unknown>, status: number, locale: string | null | undefined, reader?: PluginTextReader | null,
  pluginOwned = false): Pick<ActionErrorBody, "error" | "recovery"> & { keyed: boolean } {
  const own = reader ? pluginRefusalWords(record, reader, locale) : null;
  if (own !== null) return { error: own, keyed: true };
  if (pluginOwned) {
    const shared = sharedRefusalWords(record, locale);
    return shared !== null ? { error: shared, keyed: true } : { error: readErrorWord(kindKeyOfStatus(status), locale), keyed: false };
  }
  const sync = syncRefusalWords(record, locale);
  if (sync !== null) return { error: sync, keyed: true };
  // A model failure whose key is only its kind's sentence reads its reason, which says more; any other shared key reads as named.
  const modelFailure = pluginModelFailure(record, locale);
  if (modelFailure !== null && kindSentenceOnly(record)) return { ...modelFailure, keyed: false };
  const shared = sharedRefusalWords(record, locale);
  if (shared !== null) return { error: shared, keyed: true };
  if (modelFailure !== null) return { ...modelFailure, keyed: false };
  const modelWords = modelFailureWords(record.code, record.details, locale);
  if (modelWords !== undefined) return { error: modelWords, keyed: false };
  return { error: readErrorWord(keyForError(typeof record.code === "string" ? record.code : undefined, record.details, status), locale), keyed: false };
}

/** A `{ error, code?, ... }` HTTP error body in the reader's words; `reader` is the dictionary of the plugin whose route answered, when one did. */
export function localizeWebErrorBody(status: number, value: unknown, localeOverride?: string | null, reader?: PluginTextReader | null): unknown {
  if (status < 400 || !isRecord(value)) return value;
  // A Host refusal's ref (`platform_ref`) is the Host's own; it never leaves (`restoredPlatformRefusal` reads it first).
  const { platform_ref: _ref, ...record } = value as Record<string, unknown>;
  if (typeof record.error !== "string") return record;
  // A plugin route's body (`reader` given, null for a plugin with no dictionary) is the plugin's own answer: it never passed a refusal door,
  // and a Host refusal it hands back unchanged is restored before this (`restoredPlatformRefusal`).
  const pluginRoute = reader !== undefined;
  const { keyed, ...words } = bodyWords(record, status, localeOverride ?? activeLocale() ?? pageLocale(), reader, pluginRoute);
  // A key stays with its body: a plugin's own key is read by its page with its own dictionary. A platform key a plugin route's body shows
  // no words for is not its to name: it goes.
  const foreign = pluginRoute && !keyed && typeof record.text_key === "string" && isPlatformTextKey(record.text_key);
  return { ...(foreign ? stripTextKey(record) : record), ...words };
}


function workbenchHasKey(key: string): boolean {
  const messages = platformText().words.pack(platformText().words.default)?.messages;
  return Boolean(messages && Object.hasOwn(messages, key));
}

export function actionErrorTextArgs(raw: unknown): TextArg[] | undefined {
  const args = readTextArgs(raw);
  return args ? textArgs(args) : undefined;
}

/** A route response body carries no trusted owner, so it can name only shared refusal words. */
function sharedRefusalWords(body: { readonly text_key?: unknown; readonly text_args?: unknown }, localeOverride?: string | null): string | null {
  return pluginRefusalWords(body, null, localeOverride);
}

/**
 * The one reading of the words a plugin's refusal names by `text_key` (batch 113 B2, coordinator 12-04 option A and 12-05), at the route exit
 * and the action exit alike. `reader` is the language files of the running activation whose route or action the Host itself called — the
 * route's installation (`runningPluginText`), or the activation the Runtime's door recorded for the action (`refusingActivation`) — never an
 * owner the body or failure names. Which keys it may name is the contract's one rule (`pluginMayNameTextKey`): a shared refusal word reads
 * from the workbench's words, a key under the reader's own prefix from that reader's file for the current language. Anything else, or a
 * language its files lack, answers null, and the caller falls back as before (the kind's shared words, never another language). Arguments
 * are plain strings and numbers, set in as text.
 */
function canonicalLocale(tag: string): string {
  try { return Intl.getCanonicalLocales(tag)[0] ?? tag; } catch { return tag; }
}

export function pluginRefusalWords(body: { readonly text_key?: unknown; readonly text_args?: unknown }, reader: PluginTextReader | null | undefined,
  localeOverride?: string | null): string | null {
  const key = typeof body.text_key === "string" ? body.text_key.trim() : "";
  if (!key || !pluginMayNameTextKey(key, reader?.textOwner.prefix)) return null;
  const args = actionErrorTextArgs(body.text_args);
  if (isSharedRefusalTextKey(key)) return workbenchHasKey(key) ? readWorkbenchText(key, localeOverride, args) : null;
  if (!reader) return null;
  const requested = (localeOverride ?? activeLocale() ?? pageLocale() ?? defaultPlatformLocale()).trim();
  // Language tags compare without case (sweep-20): `firstLocaleMatch` hands each candidate in lower case, and a plugin's pack is keyed as
  // it declared it, so each candidate is also tried in its canonical spelling (`zh-cn` → `zh-CN`).
  const tag = firstLocaleMatch([requested], candidate => [candidate, canonicalLocale(candidate)].find(spelling => reader.pack(spelling)));
  const pack = tag ? reader.pack(tag) : null;
  if (!tag || !pack || !Object.hasOwn(pack.messages, key)) return null;
  return createTextReader({ locale: tag, packs: [pack], intlLocale: (value) => platformLanguage(value)?.intl })
    .text({ owner: reader.owner, key, ...(args?.length ? { args } : {}) });
}


/**
 * Resolve an optional structured `text_key` (+ `text_args`) carried by an `ActionError` (or cross-realm error shape). A plugin action's
 * refusal in its own words reads them from the activation that refused (`pluginRefusalWords`); any other is the Host's own, read from the
 * workbench's words.
 */
export function resolveActionErrorText(error: unknown, localeOverride?: string | null): string | null {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as { text_key?: unknown; text_args?: unknown };
  if (typeof candidate.text_key !== "string" || !candidate.text_key.trim()) return null;
  const activation = refusingActivation(error);
  if (activation) return pluginRefusalWords(candidate, pluginTextReader(activation), localeOverride);
  // A plugin-raised error without a recorded activation may still name only shared refusal words, never arbitrary `workbench.*` keys.
  if (isPluginRaised(error)) return sharedRefusalWords(candidate, localeOverride);
  const key = candidate.text_key.trim();
  if (!workbenchHasKey(key)) return null;
  return readWorkbenchText(key, localeOverride, actionErrorTextArgs(candidate.text_args));
}

/**
 * What a failure says beyond its kind, as the person reads it: its own sentence, or the reason a model call failed. Null when it carries only its
 * kind's shared sentence. For the built-in AI, which has the code and the kind beside it: "try again later" would tell it nothing but to repeat.
 */
export function ownRefusalWords(error: unknown, localeOverride?: string | null): string | null {
  if (typeof error !== "object" || error === null) return null;
  if (!kindSentenceOnly(error)) return resolveActionErrorText(error, localeOverride);
  return isPluginRaised(error) ? null : pluginModelFailure(error, localeOverride)?.error ?? null;
}

function stripTextKey<B extends { readonly text_key?: unknown; readonly text_args?: unknown }>(body: B): Omit<B, "text_key" | "text_args"> {
  if (body.text_key === undefined && body.text_args === undefined) return body;
  const { text_key: _key, text_args: _args, ...stripped } = body;
  return stripped;
}

export interface GatewayActionErrorOptions {
  /**
   * Set when the gateway error originated from a non-platform action provider (plugin or external MCP server),
   * so forged `workbench.*` / host-only `text_key` values are stripped even when `refusingActivation` is absent (Decision 97).
   */
  readonly pluginTextPrefix?: string | null;
}

/**
 * A machine gateway's answer to a failure (`action-gateway-http.ts`, `mcp-context-gateway.ts`). A plugin's refusal in its own words reads
 * them the way the pages do (`resolveActionErrorText`, from the activation the Runtime's door recorded), in `locale` (user 12-05: MCP gets
 * the plugin's own sentence too). If ownership or locale resolution rejects a plugin's `text_key`, strip `text_key` and `text_args` so a
 * forwarding MCP process cannot later resolve spoofed `workbench.*` platform keys as if they were the Host's own (Decision 97).
 * Every branch gives words, so the gateways write the body as it is.
 */
export function gatewayActionErrorResponse(
  error: unknown,
  locale: string | null,
  options?: GatewayActionErrorOptions,
): { status: number; body: ActionErrorBody } {
  // A plugin's own failure never reads a sentence only the platform says; the Host's own, passed on by a plugin's action, still does.
  const response = actionErrorResponse(error), activation = refusingActivation(error), owned = isPluginRaised(error);
  const { platform_ref: _ref, ...cleanBody } = response.body;
  if (!owned) {
    const modelFailure = pluginModelFailure(cleanBody, locale);
    if (modelFailure !== null) return { status: response.status, body: { ...stripTextKey(cleanBody), ...modelFailure } };
  }
  const key = cleanBody.text_key;
  const mayName = activation !== undefined || typeof key !== "string"
    || (options && "pluginTextPrefix" in options ? isSharedRefusalTextKey(key) : workbenchHasKey(key.trim()));
  const own = mayName ? resolveActionErrorText(error, locale) : null;
  if (own !== null) return { status: response.status, body: { ...cleanBody, error: own } };
  // No words of its own that this caller may read: the key goes, and the words are its code's (never the message).
  const body = typeof key === "string" ? stripTextKey(cleanBody) : cleanBody;
  const { keyed: _keyed, ...words } = bodyWords(body as unknown as Record<string, unknown>, response.status, locale, undefined, owned);
  return { status: response.status, body: { ...body, ...words } };
}

/** Only the original refusal carries its trusted owner: its own key reads with that owner's dictionary. A plugin's own failure with no
 * words it may name reads as its kind (`bodyWords`); any other failure goes on to the body's words. */
function webRefusalWords(error: unknown, { status, body }: ReturnType<typeof actionErrorResponse>, locale?: string | null): string | null {
  const owned = isPluginRaised(error);
  // The Host's model failure that names only its kind's sentence (one a plugin's process handed back, say) reads its reason, which says more.
  const modelFailure = !owned && kindSentenceOnly(body) ? pluginModelFailure(body, locale) : null;
  if (modelFailure !== null) return modelFailure.error;
  const keyed = resolveActionErrorText(error, locale);
  return keyed !== null || !owned ? keyed : bodyWords(body as unknown as Record<string, unknown>, status, locale, undefined, true).error;
}

/** Build a localized, sanitized `{ status, body }` from any thrown failure, preserving `code` and `details`. */
export function localizeActionErrorResponse(error: unknown, localeOverride?: string | null): { status: number; body: ActionErrorBody } {
  const response = actionErrorResponse(error);
  const { platform_ref: _ref, ...cleanBody } = response.body;
  const owned = isPluginRaised(error);
  const words = webRefusalWords(error, { status: response.status, body: cleanBody }, localeOverride);
  if (words !== null) {
    // If a plugin-raised error carried a platform key that `resolveActionErrorText` rejected, strip it so it never rides along in `body.text_key`.
    const foreignPlatformKey = owned && typeof cleanBody.text_key === "string" && isPlatformTextKey(cleanBody.text_key)
      && resolveActionErrorText(error, localeOverride) === null;
    const body = foreignPlatformKey ? stripTextKey(cleanBody) : cleanBody;
    const recovery = (owned ? undefined : pluginModelFailure(body)?.recovery) ?? body.recovery;
    return { status: response.status, body: { ...body, error: words, ...(recovery ? { recovery } : {}) } };
  }
  const localized = localizeWebErrorBody(response.status, cleanBody, localeOverride) as ActionErrorBody;
  return { status: response.status, body: localized };
}

/**
 * The words for any caught failure (decision 97): the words it names, else its code's, else `fallbackKey`. A string, an uncoded error
 * and a failure with nothing of its own to say read as `fallbackKey`; no message is ever shown.
 */
export function localizeWebErrorMessage(
  error: unknown,
  fallbackKey: CommonErrorKey = "common.error.internal",
  localeOverride?: string | null,
): string {
  const locale = localeOverride ?? activeLocale() ?? pageLocale();
  if (errorCode(error) === undefined) return readErrorWord(fallbackKey, locale);
  const response = actionErrorResponse(error);
  const words = webRefusalWords(error, response, locale);
  if (words !== null) return words;
  if (response.body.code === "actions.execution_failed" && !response.body.text_key) return readErrorWord(fallbackKey, locale);
  return bodyWords(response.body as unknown as Record<string, unknown>, response.status, locale).error;
}

import { syncErrorKey } from "./sync-error-keys.js";
import { isActionRecovery, isSharedRefusalTextKey, platformErrorKind, pluginMayNameTextKey, ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import type { OwnedTextRef, TextArg } from "@molis-ai/molis-work-contracts/platform/ui";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { MODEL_FAILURE_TEXT_KEYS, modelFailureRecovery, type ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { actionErrorResponse, isRecord, syncReasonText, type ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader, firstLocaleMatch, matchLocale, say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { hasHostUiText, workbenchPlatformText } from "./ui-text-provider.js";
import { activeLocale, DEFAULT_WEB_LOCALE, pageLocale, WEB_LOCALES, webLanguage } from "./web-locale.js";

// Centralized Host error localization & sanitization edge (single source: `apps/workbench/resources/locales/*.json`).
// Layer 1 maps structured ActionError code / kind / HTTP status to `common.error.*`.
// Layer 2 detects technical/raw/opposite-language leaks (Prologue codes, SYNC_*, AJV pointers,
// raw driver/network/OS paths, horizontal/account English messages in zh/ja, Chinese in en/ja)
// and replaces them cleanly while preserving `code`, `details`, and `call_id` / `diagnostic_id`.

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
  "actions.delivery_unknown": "common.error.upstream",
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

const ALWAYS_LOCALIZE_CODES = new Set<string>([
  "space.changed",
  "space.unavailable",
  TEAM_POLICY_DENIED,
  "storage.owner.busy",
  "im.stopping",
  "im.server.host_denied",
  "im.server.catalog_unavailable",
  "sandbox.storage_unavailable",
  "sandbox.storage_unsupported",
  "sandbox.storage_conflict",
  "agent.material_too_large",
  "agent.material_batch_too_large",
  "agent.material_capacity_full",
  "agent.image_over_runtime_size",
  "agent.images_over_runtime_total",
]);

// Codes with {count} must go through presentSyncProblems, which supplies the count.
function syncRefusalWords(record: { code?: unknown; details?: unknown }, locale?: string | null): string | null {
  const details = record.details;
  const reason = details && typeof details === "object" && "reason" in details ? details.reason : undefined;
  const collectionId = details && typeof details === "object" && "collection_id" in details ? details.collection_id : undefined;
  const key = syncErrorKey(reason, collectionId) ?? syncErrorKey(record.code, collectionId);
  return key ? readWorkbenchText(key, locale, typeof collectionId === "string" ? textArgs({collection_id: collectionId}) : undefined) : null;
}

/** The script heuristics below know these languages; no language is Chinese, any other is read as English. */
const HEURISTIC_LANGUAGES = ["zh", "en", "ja"] as const;
function baseLanguageOf(locale: string | null | undefined): (typeof HEURISTIC_LANGUAGES)[number] {
  return locale?.trim() ? matchLocale(locale, HEURISTIC_LANGUAGES, "en") : "zh";
}

const fallbackReaders = new Map<string, ReturnType<typeof createTextReader>>();

function resolveWorkbenchLocale(locale: string | null | undefined): string {
  return matchLocale(locale, WEB_LOCALES, workbenchPlatformText.default);
}

function fallbackReaderFor(locale: string) {
  let reader = fallbackReaders.get(locale);
  if (!reader) {
    const fallback = workbenchPlatformText.default;
    const packs = [...new Set([locale, fallback])].flatMap((tag) => workbenchPlatformText.pack(tag) ?? []);
    reader = createTextReader({ locale, packs, intlLocale: (tag) => webLanguage(tag)?.intl });
    fallbackReaders.set(locale, reader);
  }
  return reader;
}

/** Read any workbench locale key from its single source of truth (`apps/workbench/resources/locales/*.json`), with or without `installHostUiText()`. */
export function readWorkbenchText(key: string, localeOverride?: string | null, args?: readonly TextArg[]): string {
  return readWorkbenchRef({ owner: workbenchPlatformText.owner, key, ...(args?.length ? { args } : {}) }, localeOverride);
}

/** A saved Host message already binds its owner and arguments. Render it with the same locale selection and cached packs. */
export function readWorkbenchRef(ref: Extract<OwnedTextRef, { key: string }>, localeOverride?: string | null): string {
  const locale = resolveWorkbenchLocale(localeOverride ?? activeLocale() ?? pageLocale() ?? DEFAULT_WEB_LOCALE);
  if (hasHostUiText()) return say.text(ref, { locale });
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
 * 兜底（决定 90）：只读没有文案键的报错原文，结果只会换成通用说法，从不驱动业务决定。
 * Layer 2 detector: recognizes raw technical strings (Prologue error codes, SYNC_*, AJV schema paths,
 * raw network/driver/OS errors, stack traces, file paths, hardcoded fallback) and maps them to a warm
 * `common.error.*` key. Returns null when the message is already clean user-facing prose.
 */
function classifyTechnicalMessage(message: string): CommonErrorKey | null {
  const trimmed = message.trim();
  if (!trimmed) return "common.error.internal";

  // Prologue codes whose meaning is not the model's: checked first, since their messages may quote a timeout or a model failure.
  if (/\bEFFECT_RECONCILE_REQUIRED\b/u.test(trimmed)) return "common.error.outcome-unknown";
  if (/\bROOT_PATH_PROTECTED\b/u.test(trimmed)) return "common.error.path-protected";
  if (/\bSTORAGE_UNAVAILABLE\b/u.test(trimmed)) return "common.error.storage-unavailable";
  // The shared pool is full: its own code, apart from one item or one batch being too large.
  if (/\bRESOURCE_CAPACITY_FULL\b/u.test(trimmed)) return "common.error.runtime-room-full";

  // Prologue / model codes
  if (/\bMODEL_AUTH\b/u.test(trimmed) || (/\bMODEL_HTTP_ERROR\b/u.test(trimmed) && /\b(?:401|403)\b/u.test(trimmed))) {
    return "common.error.model-auth";
  }
  if (/\bMODEL_RATE_LIMITED\b/u.test(trimmed) || (/\bMODEL_HTTP_ERROR\b/u.test(trimmed) && /\b(?:429|529)\b/u.test(trimmed))) {
    return "common.error.model-rate-limit";
  }
  if (/\b(?:MODEL_CONTEXT_OVERFLOW|CONTEXT_BUDGET_EXCEEDED)\b/u.test(trimmed)) {
    return "common.error.model-context-overflow";
  }
  if (/\bMODEL_NETWORK_FAILED\b/u.test(trimmed)) {
    return "common.error.model-network";
  }
  if (/\bMODEL_REFUSED\b/u.test(trimmed)) {
    return "common.error.model-refused";
  }
  if (/\bMODEL_OUTPUT_TRUNCATED\b/u.test(trimmed)) {
    return "common.error.model-output-truncated";
  }
  if (/\bMODEL_UNAVAILABLE\b/u.test(trimmed) || (/\bMODEL_HTTP_ERROR\b/u.test(trimmed) && /\b50[0234]\b/u.test(trimmed))) {
    return "common.error.model-unavailable";
  }
  if (/\b(?:MODEL|AGENT|CONTEXT|RUN|TOOL|EFFECT|RUNTIME)_[A-Z0-9_]+\b/u.test(trimmed) || /\bMEMORY_SCOPE_DENIED\b/u.test(trimmed)) {
    return "common.error.model-failed";
  }

  // Sync & login codes
  if (/\bSYNC_RATE_LIMITED\b/u.test(trimmed)) return "common.error.sync-rate-limited";
  if (/\b(?:SYNC_QUOTA_EXCEEDED|QUOTA_EXCEEDED)\b/u.test(trimmed)) return "common.error.sync-quota-exceeded";
  if (/\bSYNC_READ_ONLY\b/u.test(trimmed)) return "common.error.sync-read-only";
  if (/\bSYNC_[A-Z0-9_]+\b/u.test(trimmed)) return "common.error.sync-unavailable";
  if (/\bLOGIN_REQUIRED\b/u.test(trimmed)) return "common.error.account-session-expired";
  if (/\bLOGIN_CANCELLED\b/u.test(trimmed)) return "common.error.cancelled";

  // AJV JSON schema validation leaks. The action service's own refusal names which field and why in shared words
  // (`common.input-mismatch.*`, or the kind's sentence for the whole input, read before this); what is left is AJV's own wording.
  if (
    /(?:^|[\s;,：])\/[A-Za-z0-9_/-]+\s+(?:must|minLength|maxLength|minimum|maximum|additionalProperties|required|type|enum|format|pattern|const|oneOf|anyOf|items)\b/u.test(trimmed)
    || /\bmust (?:have required property|NOT have additional properties|match format|be (?:string|number|integer|boolean|object|array))\b/u.test(trimmed)
  ) {
    return "common.error.invalid";
  }

  // Storage / SQLite / OS / network raw driver errors
  if (/\b(?:SQLITE_BUSY|database is locked)\b/iu.test(trimmed)) return "common.error.storage-busy";
  if (/\b(?:ENOSPC|SQLITE_FULL)\b/u.test(trimmed)) return "common.error.storage-no-space";
  if (/\b(?:ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|fetch failed|UND_ERR_[A-Z_]+)\b/iu.test(trimmed)) {
    return "common.error.upstream";
  }
  if (/\b(?:ETIMEDOUT|AbortError|TimeoutError)\b/u.test(trimmed)) return "common.error.timeout";
  if (/\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ERR_SQLITE_ERROR|SQLITE_[A-Z_]+)\b/u.test(trimmed)) {
    return "common.error.internal";
  }

  // Stack traces, JS native error prefixes, raw OS / file paths
  if (/\n\s*at\s+/u.test(trimmed)) return "common.error.internal";
  if (/^(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|EvalError|AssertionError):/u.test(trimmed)) {
    return "common.error.internal";
  }
  if (/(?:^|[\s(:`"'=])(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|\/private\/|\/etc\/|\/opt\/|\/Library\/|file:\/\/\/|[A-Za-z]:\\)/u.test(trimmed)) {
    return "common.error.internal";
  }
  return null;
}

// 兜底（决定 90）：报错没有文案键时，判断原文是否与界面语言一致；不一致只换成通用说法。
const QUOTED_SEGMENTS = /「[^」]*」|『[^』]*』|“[^”]*”|《[^》]*》|"[^"]*"|(?<!\w)'[^']*'(?!\w)|`[^`]*`/gu;
const NEUTRAL_PROPER_NOUNS = /\b(?:Molis Work|Molis|JSON|HTTP|HTTPS|URL|URI|API|MCP|OAuth|ID|MB|KB|GB|UTF-8|CSV|PDF|PNG|SVG|HTML|CSS|DOM|SSE|WS|tokens?|GitHub|Slack|Linear|Notion|Google|OpenAI|Anthropic|Gemini|Claude)\b/giu;
const ENGLISH_PROSE_WORD = /\b(?:is|are|was|were|be|been|being|has|have|had|do|does|did|can|could|will|would|may|might|must|not|no|can['’]t|couldn['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|doesn['’]t|didn['’]t|won['’]t|don['’]t|the|a|an|this|that|these|those|your|you|it|its|for|with|from|into|by|to|in|on|of|at|as|or|and|but|if|while|when|during|before|after|already|still|yet|only|cannot|unable|failed|missing|found|updated|changed|deleted|moved|locked|expired|invalid|denied|refused|blocked|closed|stopped|canceled|cancelled|required|available|unavailable|exceeded|reached|unexpected|try|check|refresh|please)\b/iu;
// Simplified-Chinese-only characters (absent from Japanese UI copy) and Chinese-only prose cues.
const SIMPLIFIED_CHINESE_CHAR = /[请这还经给让进过说对为从错误权无试载录览页网络连账输验证据删读开关启复选择确认处资务户仅须应该够暂时败异损坏锁绝访问长别备夹库换变编辑译语设项标题图频视导归档隐藏显执动态结获发传达响线离缓临满节键值队链址协议书鉴凭绑销创齐总计统报历记笔简详细谢帮于并则谁么吗呢吧们您找扔丢拿摆挂拆拼册扫识压缩冻唤份邀驳办搁迟效溃]/u;
const CHINESE_PROSE_CUE = /[，；]|没有|不是|不会|不到|不对|不够|不支持|不存在|找不到|已经|正在|尚未|只能|这里|这个|这项|这段|这次|这些|稍后|重试|错误|失败|无效|不可用|未找到|已过期|已停用|已关闭|已删除|已存在|已被/u;
const JAPANESE_HIRAGANA_PROSE = /[\p{Script=Hiragana}]{2,}|[のはがをにでとただけも]/u;

/**
 * Layer 2 detector: checks whether an unquoted error sentence is written in a different language
 * than the active UI locale (e.g. raw Chinese backend text in en/ja UI, raw English in zh/ja UI),
 * while preserving localized sentences that embed unquoted foreign titles (e.g. project or file names)
 * and short pure-kanji Japanese errors.
 */
function isWrongLanguageForLocale(message: string, locale: string, status = 500): boolean {
  const core = message.replace(QUOTED_SEGMENTS, " ").replace(NEUTRAL_PROPER_NOUNS, " ").trim();
  if (!core) return false;
  const hanMatches = core.match(/\p{Script=Han}/gu);
  const kanaMatches = core.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hiraganaCount = core.match(/\p{Script=Hiragana}/gu)?.length ?? 0;
  const hanCount = hanMatches?.length ?? 0;
  const kanaCount = kanaMatches?.length ?? 0;
  const hasHan = hanCount > 0;
  const hasKana = kanaCount > 0;
  const latinWords = core.match(/\b[A-Za-z][A-Za-z'’]{1,}\b/gu) ?? [];
  const hasLatinWord = latinWords.length > 0;
  const hasChineseCue = SIMPLIFIED_CHINESE_CHAR.test(core) || CHINESE_PROSE_CUE.test(core);
  const base = baseLanguageOf(locale);
  switch (base) {
    case "zh": {
      // Preserve clean domain/test English 4xx refusals in zh; only localize unexpected 5xx English prose (F-hc2-27).
      if (status >= 500 && !hasHan && hasLatinWord) {
        const hasCjkSentencePunct = /[。！？；，]/u.test(core);
        if (!hasCjkSentencePunct && latinWords.length >= 4 && ENGLISH_PROSE_WORD.test(core)) return true;
      }
      if (!hasKana) return false;
      if (!hasHan) return true;
      // Keep localized Chinese sentences that embed an unquoted katakana/short kana title (real Japanese prose uses hiragana).
      if (hasChineseCue && (hiraganaCount === 0 || (hiraganaCount < 2 && hanCount >= kanaCount))) return false;
      return hiraganaCount >= 2 || kanaCount > hanCount || !hasChineseCue;
    }
    case "ja": {
      if (!hasHan && !hasKana) return hasLatinWord;
      if (hasChineseCue) {
        // Catch Chinese prose even when it embeds an unquoted kana title, while keeping Japanese sentences embedding a short Chinese title.
        const isJapaneseProse = hiraganaCount >= 3 && JAPANESE_HIRAGANA_PROSE.test(core) && !/[，；]/u.test(core);
        return !isJapaneseProse;
      }
      // Keep concise pure-kanji Japanese errors (e.g. "接続切断", "認証失敗") while catching longer Han-only prose.
      if (!hasKana && hasHan) return hanCount >= 7;
      return false;
    }
    default: {
      if (!hasHan && !hasKana) return false;
      const cjkCount = hanCount + kanaCount;
      const hasCjkSentencePunct = /[。！？；，]/u.test(core);
      const latinLetters = latinWords.reduce((sum, word) => sum + word.replace(/['’]/gu, "").length, 0);
      const isEnglishProse = !hasCjkSentencePunct
        && latinWords.length >= 2
        && ENGLISH_PROSE_WORD.test(core)
        && (latinLetters >= cjkCount || latinWords.length >= 3);
      return !isEnglishProse;
    }
  }
}

/**
 * The provider's reason a model call failed, read by the Host from the code: `model_provider.<reason>`, or that code as `details.reason`
 * beside `plugin.model_failed`. A plugin names no words or step for it: the Host gives both from the reason.
 */
function modelFailureReasonOf(code: unknown, details: unknown): ModelProviderCheckReason | undefined {
  const raised = code === "plugin.model_failed" && isRecord(details) ? details.reason : code;
  if (typeof raised !== "string" || !raised.startsWith("model_provider.")) return undefined;
  const reason = raised.slice("model_provider.".length);
  return Object.hasOwn(MODEL_FAILURE_TEXT_KEYS, reason) ? reason as ModelProviderCheckReason : undefined;
}

function modelFailureKey(code: unknown, details: unknown): CommonErrorKey | undefined {
  const reason = modelFailureReasonOf(code, details);
  return reason ? MODEL_FAILURE_TEXT_KEYS[reason] : undefined;
}

/**
 * A plugin's model call the provider failed, in the Host's words for its reason; null for any other body. The plugin's own step goes
 * first: it knows what its action already did. Without one the Host offers only a step that repeats nothing, never `retry`: it cannot
 * tell whether the action wrote anything before its model call failed.
 */
export function pluginModelFailure(body: { readonly code?: unknown; readonly details?: unknown; readonly recovery?: unknown }, localeOverride?: string | null):
  Pick<ActionErrorBody, "error" | "recovery"> | null {
  const reason = body.code === "plugin.model_failed" ? modelFailureReasonOf(body.code, body.details) : undefined;
  if (!reason) return null;
  const named = modelFailureRecovery(reason);
  const recovery = isActionRecovery(body.recovery) ? body.recovery : named === "retry" ? undefined : named;
  return { error: readErrorWord(MODEL_FAILURE_TEXT_KEYS[reason], localeOverride), ...(recovery ? { recovery } : {}) };
}

function keyForError(code: string | undefined, details: unknown, status: number): CommonErrorKey {
  if (code) {
    const modelKey = modelFailureKey(code, details);
    if (modelKey) return modelKey;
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

function shouldAlwaysLocalizeCode(code: string | undefined): boolean {
  if (!code) return false;
  return code.startsWith("account.") || ALWAYS_LOCALIZE_CODES.has(code);
}

/**
 * Localize & sanitize a `{ error, code?, details?, ... }` HTTP error body without touching
 * structured fields (`code`, `details`, `call_id`, `diagnostic_id`).
 */
export function localizeWebErrorBody(status: number, value: unknown, localeOverride?: string | null): unknown {
  if (status < 400 || typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.error !== "string") return value;

  const syncWords = syncRefusalWords(record, localeOverride);
  if (syncWords !== null) return { ...record, error: syncWords };
  const raw = record.error;
  const code = typeof record.code === "string" ? record.code : undefined;
  const locale = localeOverride ?? activeLocale() ?? pageLocale();
  // A body that names shared words (SDK `actionErrorBody` keeps `text_key`, also across the extension process) answers with them. A body can
  // come from any plugin, so only shared refusal words count here: the scene-mismatch words and the one sentence per kind of failure, and
  // only a key the Host has. A plugin cannot make the Host say its own `workbench.*` words, another owner's, or a general-purpose `common.*` entry that
  // carries free text; any other key reads as no key. Arguments are plain strings and numbers, set into the words as text.
  const keyed = sharedRefusalWords(record, localeOverride);
  if (keyed !== null) return { ...record, error: keyed };
  const modelFailure = pluginModelFailure(record, locale);
  if (modelFailure !== null) return { ...record, ...modelFailure };
  if (code?.startsWith("account.")) return { ...record, error: readErrorWord(keyForError(code, record.details, status), locale) };

  const technicalKey = classifyTechnicalMessage(raw);
  if (technicalKey) {
    const resolvedKey = code && (code.startsWith("storage.") || code === "actions.outcome_unknown")
      ? keyForError(code, record.details, status)
      : technicalKey;
    return { ...record, error: readErrorWord(resolvedKey, locale) };
  }

  if (shouldAlwaysLocalizeCode(code)) {
    return { ...record, error: readErrorWord(keyForError(code, record.details, status), locale) };
  }

  if (locale && isWrongLanguageForLocale(raw, locale, status)) {
    return { ...record, error: readErrorWord(keyForError(code, record.details, status), locale) };
  }

  return value;
}

const GATEWAY_OS_PATH = /(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|\/private\/|\/etc\/|\/opt\/|\/Library\/|file:\/\/\/|[A-Za-z]:\\)[^\s"'`,)\]]+/gu;

/**
 * Sanitize machine-gateway `{ error, code?, details?, ... }` responses (`R-07`): scrubs raw OS paths,
 * stack traces, and upstream `account.*` raw English while preserving contract schema hints and
 * uncoded resident error names (such as `ENOENT`, `W3-02-G1-01`) expected by CLI/MCP forwarding clients.
 */
export function sanitizeGatewayErrorBody(status: number, value: unknown, localeOverride?: string | null): unknown {
  if (status < 400 || typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.error !== "string") return value;
  const syncWords = syncRefusalWords(record, localeOverride);
  if (syncWords !== null) return { ...record, error: syncWords };
  const raw = record.error;
  const trimmed = raw.trim();
  const code = typeof record.code === "string" ? record.code : undefined;
  const locale = localeOverride ?? activeLocale() ?? pageLocale();
  if (shouldAlwaysLocalizeCode(code)) {
    return { ...record, error: readErrorWord(keyForError(code, record.details, status), locale) };
  }
  if (/\n\s*at\s+/u.test(trimmed)) {
    return { ...record, error: readErrorWord(keyForError(code, record.details, status), locale) };
  }
  if (GATEWAY_OS_PATH.test(raw)) {
    GATEWAY_OS_PATH.lastIndex = 0;
    return { ...record, error: raw.replace(GATEWAY_OS_PATH, "[path]") };
  }
  return value;
}

function workbenchHasKey(key: string): boolean {
  const messages = workbenchPlatformText.pack(workbenchPlatformText.default)?.messages;
  return Boolean(messages && Object.hasOwn(messages, key));
}

function actionErrorTextArgs(raw: unknown): TextArg[] | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const entries: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "number") {
      entries[name] = value;
    }
  }
  return Object.keys(entries).length ? textArgs(entries) : undefined;
}

/** A route response body carries no trusted owner, so it can name only shared refusal words. */
export function sharedRefusalWords(body: { readonly text_key?: unknown; readonly text_args?: unknown }, localeOverride?: string | null): string | null {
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
  const requested = (localeOverride ?? activeLocale() ?? pageLocale() ?? DEFAULT_WEB_LOCALE).trim();
  // Language tags compare without case (sweep-20): `firstLocaleMatch` hands each candidate in lower case, and a plugin's pack is keyed as
  // it declared it, so each candidate is also tried in its canonical spelling (`zh-cn` → `zh-CN`).
  const tag = firstLocaleMatch([requested], candidate => [candidate, canonicalLocale(candidate)].find(spelling => reader.pack(spelling)));
  const pack = tag ? reader.pack(tag) : null;
  if (!tag || !pack || !Object.hasOwn(pack.messages, key)) return null;
  return createTextReader({ locale: tag, packs: [pack], intlLocale: (value) => webLanguage(value)?.intl })
    .text({ owner: reader.owner, key, ...(args?.length ? { args } : {}) });
}

/** A refusal body (status 400 and up) of the plugin `reader` reads for, with its own words when it names them (`pluginRefusalWords`). */
export function withPluginRefusalWords(status: number, body: unknown, reader: PluginTextReader | null | undefined, localeOverride?: string | null): unknown {
  if (status < 400 || !reader || typeof body !== "object" || body === null || Array.isArray(body)) return body;
  const words = pluginRefusalWords(body as { text_key?: unknown; text_args?: unknown }, reader, localeOverride);
  return words === null ? body : { ...(body as Record<string, unknown>), error: words };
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
  const key = candidate.text_key.trim();
  if (!workbenchHasKey(key)) return null;
  return readWorkbenchText(key, localeOverride, actionErrorTextArgs(candidate.text_args));
}

function stripTextKey(body: ActionErrorBody): ActionErrorBody {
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
 * `sendLocalGatewayJson` still scrubs paths and stacks after.
 */
export function gatewayActionErrorResponse(
  error: unknown,
  locale: string | null,
  options?: GatewayActionErrorOptions,
): { status: number; body: ActionErrorBody } {
  const response = actionErrorResponse(error);
  const activation = refusingActivation(error);
  if (activation) {
    const words = resolveActionErrorText(error, locale);
    if (words !== null) return { status: response.status, body: { ...response.body, error: words } };
    const body = stripTextKey(response.body), modelFailure = pluginModelFailure(body, locale);
    return { status: response.status, body: modelFailure ? { ...body, ...modelFailure } : body };
  }
  const modelFailure = pluginModelFailure(response.body, locale);
  if (modelFailure !== null) return { status: response.status, body: { ...stripTextKey(response.body), ...modelFailure } };
  const key = response.body.text_key;
  if (typeof key === "string") {
    if (options && "pluginTextPrefix" in options) {
      if (!isSharedRefusalTextKey(key)) return { status: response.status, body: stripTextKey(response.body) };
    } else if (!workbenchHasKey(key.trim())) {
      return { status: response.status, body: stripTextKey(response.body) };
    }
  }
  return response;
}

/** Only the original refusal carries its trusted owner. A plugin's diagnostic message is never page text,
 * even if it is in the page language. Unkeyed Host errors keep the transition rules below until 104-2. */
function webRefusalWords(error: unknown, { status, body }: ReturnType<typeof actionErrorResponse>, locale?: string | null): string | null {
  const keyed = resolveActionErrorText(error, locale);
  if (keyed !== null || !refusingActivation(error)) return keyed;
  return syncRefusalWords(body, locale) ?? readErrorWord(keyForError(body.code, body.details, status), locale);
}

/** Build a localized, sanitized `{ status, body }` from any thrown failure, preserving `code` and `details`. */
export function localizeActionErrorResponse(error: unknown, localeOverride?: string | null): { status: number; body: ActionErrorBody } {
  const response = actionErrorResponse(error);
  const words = webRefusalWords(error, response, localeOverride);
  if (words !== null) {
    const recovery = pluginModelFailure(response.body)?.recovery ?? response.body.recovery;
    return { status: response.status, body: { ...response.body, error: words, ...(recovery ? { recovery } : {}) } };
  }
  const localized = localizeWebErrorBody(response.status, response.body, localeOverride) as ActionErrorBody;
  return { status: response.status, body: localized };
}

/** Convert any caught error into a single localized, leak-free user-facing message string. */
export function localizeWebErrorMessage(
  error: unknown,
  fallbackKey: CommonErrorKey = "common.error.internal",
  localeOverride?: string | null,
): string {
  const locale = localeOverride ?? activeLocale() ?? pageLocale();
  if (typeof error === "string") {
    const technicalKey = classifyTechnicalMessage(error);
    if (technicalKey) return readErrorWord(technicalKey, locale);
    if (locale && isWrongLanguageForLocale(error, locale)) return readErrorWord(fallbackKey, locale);
    return error.trim() || readErrorWord(fallbackKey, locale);
  }
  const response = actionErrorResponse(error);
  const words = webRefusalWords(error, response, locale);
  if (words !== null) return words;
  const syncWords = syncRefusalWords(response.body, locale) ?? pluginModelFailure(response.body, locale)?.error ?? null;
  if (syncWords !== null) return syncWords;
  const raw = response.body.error;
  const code = response.body.code;
  // A failure with nothing of its own to say names the generic sentence by its key (the SDK's fallback): here that is the caller's fallback.
  if (code === "actions.execution_failed" && response.body.text_key === "common.error.internal") return readErrorWord(fallbackKey, locale);
  if (code?.startsWith("account.")) return readErrorWord(keyForError(code, response.body.details, response.status), locale);
  const technicalKey = classifyTechnicalMessage(raw);
  if (technicalKey) {
    const key = code === "actions.execution_failed" && fallbackKey !== "common.error.internal" && technicalKey === "common.error.internal"
      ? fallbackKey
      : technicalKey;
    return readErrorWord(key, locale);
  }
  if (shouldAlwaysLocalizeCode(code)) {
    return readErrorWord(keyForError(code, response.body.details, response.status), locale);
  }
  if (locale && isWrongLanguageForLocale(raw, locale, response.status)) {
    const key = code === "actions.execution_failed" ? fallbackKey : keyForError(code, response.body.details, response.status);
    return readErrorWord(key, locale);
  }
  return raw;
}

/**
 * Sanitize an error message before storing/showing it in an assistant notice `{ label, original }`.
 * Keeps clean domain messages in the active locale; replaces technical leaks or opposite-language
 * strings with a warm localized sentence.
 */
export function sanitizeErrorForNotice(error: unknown, fallbackKey: CommonErrorKey = "common.error.internal"): string {
  return localizeWebErrorMessage(error, fallbackKey);
}

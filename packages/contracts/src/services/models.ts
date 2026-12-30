import { defineErrorCodes, type ActionErrorKind, type ActionRecovery } from "../platform/action-errors-and-client.js";

/** The request shapes the product speaks (SLIM-11 unifies text, image, and TypeSafe providers under ModelProviderRecord). */
// R8: protocol catalog. These identifiers are shared by settings, plugins, persisted records and inference.
export const IMAGE_MODEL_API_FORMATS = ["openai-images", "gemini-images"] as const;
export type ImageModelApiFormat = (typeof IMAGE_MODEL_API_FORMATS)[number];
export function isImageModelApiFormat(value: unknown): value is ImageModelApiFormat {
  return IMAGE_MODEL_API_FORMATS.some(format => value === format);
}

/** Speech to text: a recording goes up as a file, its words come back. */
export const TRANSCRIPTION_MODEL_API_FORMATS = ["openai-transcriptions"] as const;
type TranscriptionModelApiFormat = (typeof TRANSCRIPTION_MODEL_API_FORMATS)[number];
export function isTranscriptionModelApiFormat(value: unknown): value is TranscriptionModelApiFormat {
  return TRANSCRIPTION_MODEL_API_FORMATS.some(format => value === format);
}

const textFormats = ["anthropic-messages", "openai-chat-completions"] as const;
export type ModelApiFormat = (typeof textFormats)[number] | ImageModelApiFormat | TranscriptionModelApiFormat | "typesafe";
export const TEXT_MODEL_API_FORMATS: readonly ModelApiFormat[] = textFormats;
/** The formats a service bills by tokens, so the person's price for a model gives an amount. */
export const PRICED_MODEL_API_FORMATS: readonly ModelApiFormat[] = [...textFormats, ...TRANSCRIPTION_MODEL_API_FORMATS];
export const ALL_MODEL_API_FORMATS: readonly ModelApiFormat[] = [...textFormats, ...IMAGE_MODEL_API_FORMATS, ...TRANSCRIPTION_MODEL_API_FORMATS, "typesafe"];

// R8 (A2#35): the person can adjust this provider-stream idle guard independently of any round budget.
export const DEFAULT_MODEL_IDLE_MINUTES = 10;
export const MODEL_IDLE_SETTING = "model.idle_minutes";
export const MILLISECONDS_PER_MINUTE = 60_000;
// A duration must still be exactly representable in milliseconds at the SDK boundary.
export const MODEL_IDLE_MINUTES_SCHEMA = { type: "integer", minimum: 1, maximum: Math.floor(Number.MAX_SAFE_INTEGER / MILLISECONDS_PER_MINUTE) } as const;
export function isModelIdleMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MODEL_IDLE_MINUTES_SCHEMA.minimum && value <= MODEL_IDLE_MINUTES_SCHEMA.maximum;
}

/**
 * The person's backup for their default text model in single calls (104-1). Off unless set. It is used only for a call that names no
 * model, only after a temporary failure, and only while the backup's service is still the one the person confirmed: `confirmed_origin`
 * is the origin they saw when choosing it, so a backup moved to another address is not confirmed until they choose it again.
 */
export const MODEL_FALLBACK_SETTING = "model.fallback_selection";
export interface ModelFallbackSelection { provider_id: string; model_id: string; confirmed_origin: string }
/** `{}` is off, the default. */
export type ModelFallbackSetting = ModelFallbackSelection | { [K in keyof ModelFallbackSelection]?: never };
export const MODEL_FALLBACK_SCHEMA = { type: "object", required: [] as string[], properties: {
  provider_id: { type: "string", minLength: 1 }, model_id: { type: "string", minLength: 1 }, confirmed_origin: { type: "string", minLength: 1 } } } as const;
export function isModelFallbackSetting(value: unknown): value is ModelFallbackSetting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const fields = Object.entries(value);
  return fields.length === 0 || (fields.length === 3 && ["provider_id", "model_id", "confirmed_origin"]
    .every(name => typeof (value as Record<string, unknown>)[name] === "string" && ((value as Record<string, string>)[name] as string).trim() !== ""));
}

/**
 * The model the person has judgments made by (124-3a, decision 112 ⑤): rules, sorting and suggestions. `{}`, the default, follows their
 * default text model; so does a choice that is switched off or gone, and the settings sentence says so.
 */
export const JUDGMENT_MODEL_SETTING = "model.judgment_selection";
/**
 * The model that writes and works when nothing names one: the Assistant, Coding, drafts. `{}`, the default, is the first of the person's
 * services that can be used; so is a choice that is switched off or gone. While the platform's models are in use, theirs answers instead.
 */
export const DEFAULT_MODEL_SETTING = "model.default_selection";
/**
 * The model that makes pictures when nothing names one. `{}`, the default, is the first of the person's image models that can be used; so is
 * a choice that is switched off or gone. The platform's models make no pictures, so this holds while they are in use too.
 */
export const IMAGE_MODEL_SETTING = "model.image_selection";
export interface ModelChoice { provider_id: string; model_id: string }
export type ModelChoiceSetting = ModelChoice | { [K in keyof ModelChoice]?: never };
export const MODEL_CHOICE_SCHEMA = { type: "object", required: [] as string[], properties: {
  provider_id: { type: "string", minLength: 1 }, model_id: { type: "string", minLength: 1 } } } as const;
export function isModelChoice(value: unknown): value is ModelChoiceSetting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { provider_id, model_id, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) return false;
  if (provider_id === undefined && model_id === undefined) return true;
  return typeof provider_id === "string" && provider_id.trim() !== "" && typeof model_id === "string" && model_id.trim() !== "";
}

/** The window the runtime assumes for a model that states none (`DEFAULT_CONTEXT_WINDOW_TOKENS` of the SDK), said in the settings. */
export const ASSUMED_MODEL_WINDOW_TOKENS = 120_000;
/** The person's compaction rate for a model. The top leaves the reply some room; the runtime reserves the rest (`prologue-frozen.ts`). */
export const COMPACT_AT_PERCENT = { minimum: 1, maximum: 95 } as const;
export function isCompactAtPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= COMPACT_AT_PERCENT.minimum && value <= COMPACT_AT_PERCENT.maximum;
}

/**
 * What a model costs, as the person set it (75-A, decision 99 ⑥): amounts in `currency` per million tokens. A cache tier left out is billed
 * at the input rate. The product's one price table is these fields of the person's model settings; nothing else holds a price.
 */
export interface ModelPrice {
  /** ISO 4217 code, upper case (`USD`, `CNY`). */
  currency: string;
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

/** Price editor choices. No credentials, addresses or connection identifiers leave the catalog here. */
export interface ModelPriceChoice {
  readonly provider_id: string;
  readonly provider_name: string;
  readonly model_id: string;
  readonly protocol: string;
  readonly updated_at: string;
  readonly local: boolean;
  readonly price?: ModelPrice;
}

/** A price the store keeps and the estimator uses: a currency code and amounts that are finite and not negative. */
export function isModelPrice(value: unknown): value is ModelPrice {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const price = value as Record<string, unknown>;
  const amount = (field: unknown) => typeof field === "number" && Number.isFinite(field) && field >= 0;
  return Object.keys(price).every(key => ["currency", "input", "output", "cache_read", "cache_write"].includes(key))
    // A currency is a code, not a word read for meaning: the format alone keeps two spellings of one currency from being summed apart.
    && typeof price.currency === "string" && /^[A-Z]{3}$/.test(price.currency)
    && amount(price.input) && amount(price.output)
    && (price.cache_read === undefined || amount(price.cache_read)) && (price.cache_write === undefined || amount(price.cache_write));
}

export interface ModelRecord {
  /** Exactly what the provider expects in the request. Not a display name. */
  model_id: string;
  display_name?: string;
  /** The largest context window the model takes, in tokens, as the person filled it in. Absent means unknown — never guessed. */
  context_tokens?: number;
  /** Optional per-model output token ceiling set by the person. Absent leaves output sizing to the provider/protocol default. */
  max_output_tokens?: number;
  /** At what percentage of that window a conversation is compacted. Absent: each Agent's own line applies. */
  compact_at_percent?: number;
  vision?: boolean;
  /**
   * The person marked that this model takes a reasoning effort (low, medium, high) in its request. Absent: not marked,
   * and no effort is offered or sent — accepting the field is the provider's matter, not something a format implies.
   */
  reasoning_effort?: boolean;
  /**
   * The person marked that this model takes an explicit "thinking off" in its request. Some models think whenever nothing is said, and
   * others answer the field with an error, even within one service. Absent: not marked, and turning thinking off sends no field.
   */
  thinking_off?: boolean;
  /** The person's price for this model. Absent: no amount is estimated for it, only its tokens are shown (75-A). */
  price?: ModelPrice;
  enabled: boolean;
}

/**
 * How hard to try for a cached prompt prefix.
 *
 * `required` fails rather than falling back. A caller that asked for a
 * guaranteed hit and silently got a full-price call learns nothing at the
 * time, and finds out from the bill.
 */
export type ModelPromptCacheMode = "off" | "best-effort" | "required";

/** The cache mode a provider that names none gets (D-53): ask for a cached prefix where the protocol has one, never fail for want of it. */
export const DEFAULT_PROMPT_CACHE_MODE: ModelPromptCacheMode = "best-effort";

/**
 * How a provider is reached. `key`: with the API key its connection holds. `none`: with no key at all, as a model served on this
 * machine (Ollama, LM Studio) is (D-30); the runtime sends no key to it, and reaches only a loopback address that way.
 * `molis_account`: the managed Molis platform-credit gateway, reached with the signed-in account's central access token. No upstream
 * key lives in the local SecretStore; the Host trusts only its own built-in managed provider (`molis-managed`).
 */
export type ModelAuthMode = "key" | "none" | "molis_account";

/** What stands for the signed-in account's session where a model's key is named: only the Molis gateway is reached with it. */
export const MANAGED_CREDENTIAL_REF = "molis-account-session";

/** Managed platform model IDs and display names, shared by the model service and workbench settings. */
// R8: product catalog of managed platform models.
export const MANAGED_MODEL_DISPLAY_NAMES = /* @__PURE__ */ Object.freeze({
  "molis/deepseek-flash": "DeepSeek V4.1 Flash",
  "molis/deepseek-v4-pro": "DeepSeek V4 Pro",
} as const);
export type ManagedModelId = keyof typeof MANAGED_MODEL_DISPLAY_NAMES;
export const MANAGED_MODEL_IDS = /* @__PURE__ */ Object.freeze(
  Object.keys(MANAGED_MODEL_DISPLAY_NAMES) as readonly ManagedModelId[],
);

export function managedModelDisplayName(modelId: string | null | undefined): string {
  if (!modelId) return "";
  return Object.prototype.hasOwnProperty.call(MANAGED_MODEL_DISPLAY_NAMES, modelId)
    ? MANAGED_MODEL_DISPLAY_NAMES[modelId as ManagedModelId]
    : modelId;
}

/**
 * A fixed thinking budget (BLIND-19): the model may spend up to `budget_tokens` thinking before it answers. This is the shape
 * Claude 3.7 / 4 and most Anthropic-compatible gateways accept; the protocol's own floor and the room left for the answer are
 * reconciled by the model runtime, not refused here.
 */
export interface ModelThinkingBudget { type: "enabled"; budget_tokens: number }

/** Thinking on: `adaptive` lets the model decide how much, a budget caps it. */
export type ModelThinking = "adaptive" | ModelThinkingBudget;

/**
 * Whether the model thinks before answering. It costs more tokens and time, so it is the user's choice per provider and is off
 * unless they turn it on.
 */
export type ModelThinkingMode = "off" | ModelThinking;

/** A thinking choice as stored and compared: the word, or the budget object. Anything else is not one. */
export function isModelThinkingMode(value: unknown): value is ModelThinkingMode {
  if (value === "off" || value === "adaptive") return true;
  if (typeof value !== "object" || value === null) return false;
  const budget = value as Record<string, unknown>;
  return Object.keys(budget).length === 2 && budget.type === "enabled"
    && typeof budget.budget_tokens === "number" && Number.isSafeInteger(budget.budget_tokens) && budget.budget_tokens > 0;
}

/** Whether two thinking choices are the same (a budget compares by its size). */
export function sameThinkingMode(a: ModelThinkingMode | undefined, b: ModelThinkingMode | undefined): boolean {
  const left = a ?? "off", right = b ?? "off";
  return typeof left === "object" && typeof right === "object" ? left.budget_tokens === right.budget_tokens : left === right;
}

export interface ModelProviderRecord {
  provider_id: string;
  display_name: string;
  /** Base URL as the user typed it, without a trailing slash. */
  base_url: string;
  api_format: ModelApiFormat;
  /** Opaque handle into the secret store. Never the key itself. Empty while no key was given, and always for `auth_mode: "none"`. */
  credential_ref: string;
  /** Absent means `key`. */
  auth_mode?: ModelAuthMode;
  enabled: boolean;
  /** Absent means `DEFAULT_PROMPT_CACHE_MODE` (`best-effort`). `off` behaves exactly as if caching did not exist. */
  prompt_cache?: ModelPromptCacheMode;
  /** Absent means `off`: a model marked `thinking_off` is told so, any other is sent no thinking field. `adaptive` or a budget (`{ type: "enabled", budget_tokens }`) turns it on. */
  thinking?: ModelThinkingMode;
  models: ModelRecord[];
  created_at: string;
  updated_at: string;
}

/**
 * Whether this format has a cache breakpoint **we** can set.
 *
 * Anthropic-compatible takes a `cache_control` marker on the system block (or,
 * with no system block, on the last user message), so the choice is ours. OpenAI-compatible caches prefixes on the provider's side
 * with no field for us to set — which is not the same as "this model does not
 * cache", and not something we can promise on the user's behalf.
 */
export function promptCacheIsClientControlled(format: ModelApiFormat): boolean {
  return format === "anthropic-messages";
}

/**
 * Why this provider cannot have the cache mode it was given, or null when it can.
 *
 * Checked when the provider is **saved**, not when a Run starts. Asking for a
 * guaranteed cache hit on a protocol with no breakpoint is a configuration
 * mistake, and the moment to say so is while the user is looking at the field
 * they just changed — not at the first Run, days later, in a different screen.
 */
export function inspectPromptCacheChoice(
  provider: Pick<ModelProviderRecord, "api_format" | "prompt_cache">,
): string | null {
  if ((provider.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE) !== "required") return null;
  if (promptCacheIsClientControlled(provider.api_format)) return null;
  return "This API format does not support client-controlled prompt cache breakpoints";
}

/** Why this provider cannot think, or null when it can. Text model formats (Anthropic thinking and OpenAI-compatible reasoning_effort) support it. */
export function inspectThinkingChoice(provider: Pick<ModelProviderRecord, "api_format" | "thinking">): string | null {
  if ((provider.thinking ?? "off") === "off" || TEXT_MODEL_API_FORMATS.includes(provider.api_format)) return null;
  return "This API format does not support thinking mode";
}

/**
 * Whether a provider can actually be used right now.
 *
 * `needs-credential` and `disabled` are different situations and the settings
 * page shows them differently: one is unfinished setup, the other is a choice.
 */
export type ModelProviderStatus = "ready" | "needs-credential" | "credential-unavailable" | "no-models" | "disabled";

export interface ModelProviderHealth {
  provider_id: string;
  status: ModelProviderStatus;
  credential_status?: "present" | "missing" | "unavailable";
  /** Shown next to the provider. Empty when ready. */
  detail: string;
  /**
   * The last real check of this provider (address, format, model and key together). Absent when it was never checked, so
   * "never verified" and "verified" stay apart; `current` is false once the provider or its key changed after the check. Projected
   * from the last check of the `model-api` connection that holds the key, by its `subject`; not kept as a record of its own.
   */
  last_check?: ModelProviderCheck;
}

/**
 * Why a model call or a provider check failed for the provider's reason: a closed set, raised as `model_provider.<reason>` with that kind.
 * A model call gets its reason where the runtime's error comes in (agent-host `modelFailureReason`), the same for a single call and a
 * run. `key_rejected` is the key itself refused (401), `permission_denied` a key that may not use this model or feature (403),
 * `quota_exhausted` an account with nothing left, apart from `rate_limited` (wait and try again). `check_failed` is only a check's.
 */
export const MODEL_PROVIDER_REASONS = {
  key_rejected: "forbidden", permission_denied: "forbidden", quota_exhausted: "rate_limited", rate_limited: "rate_limited",
  request_refused: "invalid", provider_failed: "upstream", unreachable: "unavailable", keyless_remote: "invalid", timed_out: "timeout",
  response_invalid: "upstream", context_overflow: "too_large", content_refused: "upstream", output_truncated: "upstream", check_failed: "internal",
} as const satisfies Readonly<Record<string, ActionErrorKind>>;
export type ModelProviderCheckReason = keyof typeof MODEL_PROVIDER_REASONS;

/**
 * What the person can do about each reason. A model call that failed did nothing else, so trying it again is safe where waiting helps;
 * a refusal of the key, the account or the request is fixed in the model settings first. A refused or cut-off answer offers no step.
 */
export const MODEL_FAILURE_RECOVERIES = {
  key_rejected: "open_model_settings", permission_denied: "open_model_settings", quota_exhausted: "open_model_settings",
  rate_limited: "retry", request_refused: "open_model_settings", provider_failed: "retry", unreachable: "retry",
  keyless_remote: "open_model_settings", timed_out: "retry", response_invalid: "retry", context_overflow: "adjust_materials",
  check_failed: "open_model_settings",
} as const satisfies Readonly<Partial<Record<ModelProviderCheckReason, ActionRecovery>>>;
export const modelProviderCheckErrors = /* @__PURE__ */ defineErrorCodes("model_provider", MODEL_PROVIDER_REASONS, MODEL_FAILURE_RECOVERIES);

export function modelFailureRecovery(reason: ModelProviderCheckReason): ActionRecovery | undefined {
  return Object.hasOwn(MODEL_FAILURE_RECOVERIES, reason) ? MODEL_FAILURE_RECOVERIES[reason as keyof typeof MODEL_FAILURE_RECOVERIES] : undefined;
}

/**
 * The workbench's words for each reason. They are the Host's: it says them by the code (and, on `plugin.model_failed`, `details.reason`),
 * and they are not among the shared words a plugin may name.
 */
export const MODEL_FAILURE_TEXT_KEYS = {
  key_rejected: "common.error.model-auth", permission_denied: "common.error.model-permission", quota_exhausted: "common.error.model-quota",
  rate_limited: "common.error.model-rate-limit", request_refused: "common.error.model-request-refused", provider_failed: "common.error.model-unavailable",
  unreachable: "common.error.model-network", keyless_remote: "common.error.model-keyless-remote",
  timed_out: "common.error.model-timed-out", response_invalid: "common.error.model-failed",
  context_overflow: "common.error.model-context-overflow", content_refused: "common.error.model-refused",
  output_truncated: "common.error.model-output-truncated", check_failed: "common.error.model-failed",
} as const satisfies Record<ModelProviderCheckReason, string>;

export interface ModelProviderCheck {
  at: string;
  outcome: "connected" | "failed";
  /** A stable reason when it failed: `model_provider.<reason>` of `MODEL_PROVIDER_REASONS`. */
  code?: string;
  /** Set when the service asked to wait (rate limit). */
  retry_at?: string;
  current: boolean;
}

/**
 * Judge a provider from its record plus whether its secret is actually present.
 *
 * `hasCredential` is asked of the secret store rather than stored on the
 * record: a record claiming a key exists would go stale the moment the key is
 * deleted, and the page would show a usable provider that cannot run.
 */
export function providerHealth(
  provider: ModelProviderRecord,
  hasCredential: boolean,
): ModelProviderHealth {
  if (!provider.enabled) {
    return { provider_id: provider.provider_id, status: "disabled", detail: "Disabled" };
  }
  if (!hasCredential && provider.auth_mode !== "none" && provider.auth_mode !== "molis_account") {
    return { provider_id: provider.provider_id, status: "needs-credential", detail: "API key not configured" };
  }
  if (provider.api_format !== "typesafe" && !provider.models.some((model) => model.enabled)) {
    return { provider_id: provider.provider_id, status: "no-models", detail: "No models enabled" };
  }
  return { provider_id: provider.provider_id, status: "ready", detail: "" };
}

const TRAILING_SLASHES = /\/+$/u;

function hasCompletionEndpoint(base: string): boolean {
  try {
    return /\/(?:chat\/)?completions$/iu.test(new URL(base).pathname);
  } catch {
    return /\/(?:chat\/)?completions$/iu.test(base);
  }
}

export function anthropicApiUrl(base: string, resource: "messages" | "models"): string {
  if (base.endsWith("/messages")) return base.slice(0, -"messages".length) + resource;
  return base.endsWith("/v1") ? `${base}/${resource}` : `${base}/v1/${resource}`;
}

// R8: third-party wire format. Both model listing and inference negotiate this Anthropic API revision.
export function anthropicHeaders(apiKey: string): Record<string, string> {
  return { "anthropic-version": "2023-06-01", ...(apiKey ? { "x-api-key": apiKey } : {}) };
}

/**
 * Where a model request goes, per API format. Both text shapes are exercised against a live provider by `scripts/verify-model.mjs`.
 */
export function modelEndpointUrl(
  provider: Pick<ModelProviderRecord, "base_url" | "api_format">,
  model?: string,
): string {
  const base = provider.base_url.trim().replace(TRAILING_SLASHES, "");
  if (provider.api_format === "anthropic-messages") {
    return anthropicApiUrl(base, "messages");
  }
  // R8: third-party wire formats for image generation endpoints.
  if (provider.api_format === "openai-images") {
    return /\/images\/generations$/iu.test(base) ? base : `${base}/images/generations`;
  }
  if (provider.api_format === "gemini-images") {
    return model ? `${base}/models/${encodeURIComponent(model)}:generateContent` : base;
  }
  if (provider.api_format === "openai-transcriptions") {
    return /\/audio\/transcriptions$/iu.test(base) ? base : `${base}/audio/transcriptions`;
  }
  if (provider.api_format === "typesafe") {
    return base;
  }
  return hasCompletionEndpoint(base) ? base : `${base}/chat/completions`;
}

/**
 * One provider choice the Host offers, as the page draws it. The models own the catalog (names, addresses, model names);
 * the page is told the name to show and what the template fills in, so it can say what is still missing, and never sees
 * an address.
 */
export interface ModelTemplateChoice {
  readonly template_id: string;
  /** The Chinese wording is the key the page translates; a brand name with no Chinese is the same in every language. */
  readonly display_name: string;
  /** Whether choosing it fills the Base URL; the blank forms for a request shape do not. */
  readonly fills_base_url: boolean;
  /** Whether choosing it fills a model ID the provider keeps stable. */
  readonly fills_model: boolean;
  /** A model served on this machine, reached without a key (D-30): the form asks for none. */
  readonly no_key?: true;
  /** A service that makes pictures and writes nothing: offered under its own heading, and never as the first model of a new Home. */
  readonly makes_images?: true;
}

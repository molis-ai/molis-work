import type { ModelWireTraits } from "@molis-ai/molis-work-service-agent-host";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { KeychainUnavailableError } from "@molis-ai/molis-work-storage";
import type {
  ModelApiFormat,
  ModelProviderHealth,
  ModelProviderRecord,
  ModelPromptCacheMode,
  ModelAuthMode,
  ModelRecord,
  ModelTemplateChoice,
  ModelThinkingMode,
} from "@molis-ai/molis-work-contracts/services/models";
import {
  ALL_MODEL_API_FORMATS,
  COMPACT_AT_PERCENT,
  DEFAULT_PROMPT_CACHE_MODE,
  inspectPromptCacheChoice,
  inspectThinkingChoice,
  isCompactAtPercent,
  isImageModelApiFormat,
  isModelPrice,
  isModelThinkingMode,
  providerHealth,
} from "@molis-ai/molis-work-contracts/services/models";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";

/**
 * Where configured model providers live.
 *
 * The records sit in the Home catalog because a provider is a property of this
 * installation, not of one project. The **key never touches this table**: it is
 * held by a `model-api` service connection, and `credential_ref` is that
 * connection's reference. Anything that reads providers — settings, logs,
 * exports — therefore cannot leak a credential.
 */

export interface ModelProviderSqlite {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
}

/** The provider metadata a credential reader checks before decrypting a `model-api` connection's key. */
export type ModelSecretTarget = Pick<ModelProviderRecord, "credential_ref" | "base_url">;

/** The slice of the Host's secret store this needs: it reads a connection's key, never writes one. */
export interface ModelSecretPort {
  get(authRef: string, provider?: ModelSecretTarget): string | null;
}

const providersChanged = new Set<(home: string) => void>();
/** Hears every change of a Home's model providers until the returned disposer is called. */
export function onModelProvidersChanged(listener: (home: string) => void): () => void {
  providersChanged.add(listener);
  return () => { providersChanged.delete(listener); };
}
export function modelProvidersChanged(home: string): void { for (const listener of [...providersChanged]) listener(home); }

const modelProviderErrors = defineErrorCodes("model_provider", {
  invalid: "invalid",
});

export function createModelProviderTables(db: ModelProviderSqlite): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_providers (
      provider_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_format TEXT NOT NULL,
      credential_ref TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      prompt_cache TEXT NOT NULL DEFAULT 'best-effort',
      models_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      thinking TEXT NOT NULL DEFAULT 'off',
      auth_mode TEXT NOT NULL DEFAULT 'key'
    );
    CREATE INDEX IF NOT EXISTS model_providers_enabled_idx
      ON model_providers(enabled, display_name);
    CREATE TABLE IF NOT EXISTS model_preferences (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

const API_FORMATS: readonly ModelApiFormat[] = ALL_MODEL_API_FORMATS;
const PROMPT_CACHE_MODES: readonly ModelPromptCacheMode[] = ["off", "best-effort", "required"];
const AUTH_MODES: readonly ModelAuthMode[] = ["key", "none"];
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

type Row = Record<string, unknown>;

/** The thinking column holds the word (`off`, `adaptive`) or a budget as JSON (BLIND-19). One that cannot be read is off. */
function readThinking(value: unknown): ModelThinkingMode {
  const text = String(value ?? "off");
  if (!text.startsWith("{")) return isModelThinkingMode(text) ? text : "off";
  try { const parsed: unknown = JSON.parse(text); return isModelThinkingMode(parsed) ? parsed : "off"; } catch { return "off"; }
}

function writeThinking(value: ModelThinkingMode | undefined): string {
  return typeof value === "object" ? JSON.stringify({ type: "enabled", budget_tokens: value.budget_tokens }) : value ?? "off";
}

function mapProvider(row: Row): ModelProviderRecord {
  let models: ModelRecord[] = [];
  try {
    const parsed: unknown = JSON.parse(String(row.models_json ?? "[]"));
    if (Array.isArray(parsed)) models = parsed as ModelRecord[];
  } catch {
    // A row whose model list cannot be read still describes a real provider.
    // Dropping the provider would hide it from settings, where it can be fixed.
    models = [];
  }
  return {
    provider_id: String(row.provider_id),
    display_name: String(row.display_name),
    base_url: String(row.base_url),
    api_format: String(row.api_format) as ModelApiFormat,
    credential_ref: String(row.credential_ref),
    ...(row.auth_mode === "none" ? { auth_mode: "none" as const }
      : row.auth_mode === "molis_account" ? { auth_mode: "molis_account" as const } : {}),
    enabled: Number(row.enabled) === 1,
    prompt_cache: String(row.prompt_cache) as ModelPromptCacheMode,
    thinking: readThinking(row.thinking),
    models,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export interface ModelProviderInput {
  provider_id: string;
  display_name: string;
  base_url: string;
  api_format: ModelApiFormat;
  enabled?: boolean;
  /** Absent keeps what the provider had (`key` for a new one). */
  auth_mode?: ModelAuthMode;
  prompt_cache?: ModelPromptCacheMode;
  thinking?: ModelThinkingMode;
  models?: readonly ModelRecord[];
}

export interface ModelProviderStoreOptions {
  db: ModelProviderSqlite;
  secrets: ModelSecretPort;
  now?: () => Date;
  onChanged?: () => void;
}

export function readModelPreference(db: ModelProviderSqlite, key: string): string | null {
  const row = db.prepare("SELECT value FROM model_preferences WHERE key = ?").get(key) as { value?: unknown } | undefined;
  return typeof row?.value === "string" ? row.value : null;
}

export function writeModelPreference(db: ModelProviderSqlite, key: string, value: string): void {
  db.prepare("INSERT INTO model_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export class ModelProviderStore {
  readonly #db: ModelProviderSqlite;
  readonly #secrets: ModelSecretPort;
  readonly #now: () => Date;
  readonly #onChanged?: () => void;

  constructor(options: ModelProviderStoreOptions) {
    this.#db = options.db;
    this.#secrets = options.secrets;
    this.#now = options.now ?? (() => new Date());
    this.#onChanged = options.onChanged;
  }

  list(): ModelProviderRecord[] {
    return (this.#db.prepare(
      "SELECT * FROM model_providers ORDER BY display_name, provider_id",
    ).all() as Row[]).map(mapProvider);
  }

  /** Structured model-track preferences stored beside providers, never as provider credentials. */
  getPreference(key: string): string | null {
    return readModelPreference(this.#db, key);
  }

  setPreference(key: string, value: string): void {
    writeModelPreference(this.#db, key, value);
  }

  get(providerId: string): ModelProviderRecord | null {
    const row = this.#db.prepare(
      "SELECT * FROM model_providers WHERE provider_id = ?",
    ).get(providerId) as Row | undefined;
    return row ? mapProvider(row) : null;
  }

  /**
   * Save a provider. A new one names its connection's `credential_ref`; an existing one keeps its own unless given another. One saved
   * without a key yet is kept as it is (the page says it still needs one); one reached without a key (`auth_mode: "none"`) holds none.
   */
  upsert(input: ModelProviderInput & { credential_ref?: string }): ModelProviderRecord {
    const existing = this.get(input.provider_id);
    const record = this.check(input);
    record.credential_ref = record.auth_mode === "none" ? "" : input.credential_ref?.trim() || existing?.credential_ref || "";
    this.#db.prepare(`
      INSERT INTO model_providers
        (provider_id, display_name, base_url, api_format, credential_ref, enabled, prompt_cache, thinking, auth_mode, models_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET
        display_name = excluded.display_name,
        base_url = excluded.base_url,
        api_format = excluded.api_format,
        credential_ref = excluded.credential_ref,
        enabled = excluded.enabled,
        prompt_cache = excluded.prompt_cache,
        thinking = excluded.thinking,
        auth_mode = excluded.auth_mode,
        models_json = excluded.models_json,
        updated_at = excluded.updated_at
    `).run(
      record.provider_id, record.display_name, record.base_url, record.api_format,
      record.credential_ref, record.enabled ? 1 : 0, record.prompt_cache, writeThinking(record.thinking), record.auth_mode ?? "key",
      JSON.stringify(record.models), record.created_at, record.updated_at,
    );
    this.#onChanged?.();
    return record;
  }

  /** The record `upsert` would write, without its credential; throws what `upsert` would refuse. Writes nothing. */
  check(input: ModelProviderInput): ModelProviderRecord {
    if (!PROVIDER_ID.test(input.provider_id)) {
      throw modelProviderErrors.invalid("Invalid provider ID", { key: "common.error.invalid" });
    }
    if (input.provider_id === "molis-managed") {
      throw modelProviderErrors.invalid("The managed model cannot be saved as a custom provider", { key: "workbench.model-settings-http.provider-form-invalid" });
    }
    if (!API_FORMATS.includes(input.api_format)) {
      throw modelProviderErrors.invalid("Unknown provider API format", { key: "common.error.invalid" });
    }
    let endpoint: URL;
    try { endpoint = new URL(input.base_url); }
    catch { throw modelProviderErrors.invalid("Incomplete provider URL", { key: "workbench.model-provider-list.base-url-must-be-full-address" }); }
    const localHttp = isLoopbackHttpUrl(endpoint);
    if ((!localHttp && endpoint.protocol !== "https:") || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw modelProviderErrors.invalid("Invalid provider origin or URL components", { key: "workbench.model-provider-list.base-url-must-use-https-http-machine-no" });
    }
    if (input.models !== undefined && (input.models.some((model) =>
      typeof model.model_id !== "string" || !model.model_id.trim()
      || typeof model.enabled !== "boolean"
      || (model.context_tokens !== undefined && (!Number.isSafeInteger(model.context_tokens) || model.context_tokens <= 0))
      || (model.max_output_tokens !== undefined && (!Number.isSafeInteger(model.max_output_tokens) || model.max_output_tokens <= 0))
      || (model.compact_at_percent !== undefined && !isCompactAtPercent(model.compact_at_percent)))
      || new Set(input.models.map((model) => model.model_id)).size !== input.models.length)) {
      throw modelProviderErrors.invalid("Invalid model name, limits or compaction threshold", { key: "workbench.model-provider-setup.error.model-fields", args: { minimum: COMPACT_AT_PERCENT.minimum, maximum: COMPACT_AT_PERCENT.maximum } });
    }
    // 75-A: a price is kept only whole, so the estimate never reads a half-filled one as free or as another currency.
    if (input.models?.some(model => model.price !== undefined && !isModelPrice(model.price))) {
      throw modelProviderErrors.invalid("Invalid model price", { key: "workbench.model-provider-setup.error.model-price" });
    }
    const existing = this.get(input.provider_id);
    // Usage and the model form compare this version even when the two writes fall in the same millisecond.
    const at = new Date(Math.max(this.#now().getTime(), existing ? Date.parse(existing.updated_at) + 1 : 0)).toISOString();
    const promptCache = input.prompt_cache ?? existing?.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE;
    if (!PROMPT_CACHE_MODES.includes(promptCache)) {
      throw modelProviderErrors.invalid("Invalid prompt cache mode", { key: "common.error.invalid" });
    }
    // Refused here, while the user is looking at the field they just changed —
    // not at the first Run, days later, on a different screen.
    const cacheProblem = inspectPromptCacheChoice({
      api_format: input.api_format,
      prompt_cache: promptCache,
    });
    if (cacheProblem !== null) {
      throw modelProviderErrors.invalid("Provider cannot require prompt caching", { key: "workbench.model-provider-setup.error.cache-unsupported" });
    }
    const thinking = input.thinking ?? existing?.thinking ?? "off";
    if (!isModelThinkingMode(thinking)) throw modelProviderErrors.invalid("Invalid thinking mode", { key: "common.error.invalid" });
    const thinkingProblem = inspectThinkingChoice({ api_format: input.api_format, thinking });
    if (thinkingProblem !== null) throw modelProviderErrors.invalid("Provider does not support thinking", { key: "workbench.model-provider-setup.error.thinking-unsupported" });
    const authMode = input.auth_mode ?? existing?.auth_mode ?? "key";
    if (!AUTH_MODES.includes(authMode)) throw modelProviderErrors.invalid("Invalid provider authentication mode", { key: "common.error.invalid" });
    const record: ModelProviderRecord = {
      provider_id: input.provider_id,
      display_name: input.display_name.trim() === "" ? input.provider_id : input.display_name.trim(),
      base_url: input.base_url.trim().replace(/\/+$/u, ""),
      api_format: input.api_format,
      credential_ref: authMode === "none" ? "" : existing?.credential_ref ?? "",
      ...(authMode === "none" ? { auth_mode: "none" as const } : {}),
      enabled: input.enabled ?? existing?.enabled ?? true,
      prompt_cache: promptCache,
      thinking,
      models: [...(input.models ?? existing?.models ?? [])],
      created_at: existing?.created_at ?? at,
      updated_at: at,
    };
    return record;
  }

  /** Remove a provider. Its key belongs to the connection, which stays in Connectors. */
  remove(providerId: string): boolean {
    if (this.get(providerId) === null) return false;
    this.#db.prepare("DELETE FROM model_providers WHERE provider_id = ?").run(providerId);
    this.#onChanged?.();
    return true;
  }

  /** Whether a key is really stored and currently usable for this provider's origin. Asked of the secret port, never cached on the row. */
  hasCredential(providerId: string): boolean {
    const existing = this.get(providerId);
    if (existing === null || !existing.credential_ref) return false;
    const value = this.#secrets.get(existing.credential_ref, existing);
    return typeof value === "string" && value.trim() !== "";
  }

  health(): ModelProviderHealth[] {
    return this.list().map((provider) => {
      try {
        const present = this.hasCredential(provider.provider_id);
        return { ...providerHealth(provider, present), credential_status: present ? "present" as const : "missing" as const };
      } catch (error) {
        return { provider_id: provider.provider_id, status: "credential-unavailable" as const,
          credential_status: "unavailable" as const,
          detail: error instanceof KeychainUnavailableError
            ? readWorkbenchText("workbench.model-provider-setup.error.keychain-stopped")
            : readWorkbenchText("workbench.model-provider-setup.error.keychain-unavailable") };
      }
    });
  }

  /**
   * One saved provider with its key, or null when it cannot be used as it is saved. Which model a call uses when none is named is
   * `selectConfiguredTextModel`'s to say (`configured-models.ts`).
   *
   * Returns null rather than a half-filled object: a caller that got a record
   * with an empty key would fail at the provider instead of at setup, where the
   * user can actually fix it.
   */
  resolveConfiguration({ provider_id, model_id }: { provider_id: string; model_id?: string }): {
    provider: ModelProviderRecord;
    model: ModelRecord;
    api_key: string;
    wire?: ModelWireTraits;
  } | null {
    const provider = this.get(provider_id);
    const model = provider?.models.find(entry => entry.enabled && (model_id === undefined || entry.model_id === model_id));
    if (!provider?.enabled || model === undefined) return null;
    // Reached without a key: the Run sends none (`auth_mode: "none"`, D-30).
    if (provider.auth_mode === "none") return { provider, model, api_key: "" };
    const apiKey = provider.credential_ref ? this.#secrets.get(provider.credential_ref, provider) : null;
    if (typeof apiKey !== "string" || apiKey.trim() === "") return null;
    const wire = knownWireTraits(provider);
    return { provider, model, api_key: apiKey, ...(wire ? { wire } : {}) };
  }
}

// ── Built-in model provider templates ────────────────────────────────────────────────────────────────────────────────

/**
 * A provider the first-time setup offers as one click.
 *
 * A template is only a starting form: the name, the address, the format and, where the provider has a model name that
 * stays put, that model. It holds no key and nothing about the user; saving still goes through the same check as a
 * form filled in by hand, so a wrong address or a model name that has moved is told at save, not at the first Run.
 */
interface ModelProviderTemplate {
  /** Lower-case key used in the settings address (`?template=`). Not a provider id: saving mints a fresh one. */
  template_id: string;
  /** The brand or the default title placed in the editable name field. */
  display_name: string;
  /** A platform label for template names that vary with the language. */
  display_name_key?: string;
  base_url: string;
  api_format: ModelApiFormat;
  /**
   * Models whose names the provider keeps stable (aliases), each with the window its documentation promises; the person can change
   * it. Empty when we cannot promise a name: the person types it.
   */
  models: readonly Pick<ModelRecord, "model_id" | "context_tokens" | "price" | "thinking_off">[];
  /** Where the person gets a key: the console and its section, as a stable interface key (no link to follow blind). */
  key_hint: string;
  /** The sizes (or, for Gemini, aspect ratios) an image template's model takes. */
  sizes?: readonly string[];
  /** `none`: a model served on this machine, reached without a key (D-30). Absent: the provider needs a key. */
  auth_mode?: "none";
  /** How this service reads a request, as tried against it. */
  wire?: ModelWireTraits;
}

/** A saved provider is one of the known services when it is reached at the same address in the same format. The `/v1` at its end is optional. */
function knownWireTraits(provider: Pick<ModelProviderRecord, "base_url" | "api_format">): ModelWireTraits | undefined {
  const address = (url: string) => url.replace(/\/+$/, "").replace(/\/v1$/, "");
  return MODEL_PROVIDER_TEMPLATES.find(known => known.wire && known.api_format === provider.api_format && address(known.base_url) === address(provider.base_url))?.wire;
}

/**
 * MiniMax's Anthropic-compatible base address, mainland China. The one place that writes it: the MiniMax template below
 * and the development-only `MINIMAX_API_KEY` default (`host-complete-text.ts`) both read it, so the product has a single
 * "China default" for MiniMax. MiniMax's documentation moved to platform.minimax.cn (platform.minimaxi.com redirects
 * there) and its Anthropic-compatible page sets `ANTHROPIC_BASE_URL=https://api.minimax.cn/anthropic` (2026-10-10).
 */
export const MINIMAX_ANTHROPIC_BASE_URL = "https://api.minimax.cn/anthropic";

// R8: provider catalog data. Gemini serves its OpenAI-compatible interface under this API root.
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const TEMPLATE_DISPLAY_NAME: Readonly<Record<string, string>> = {
  qwen: "workbench.model-provider-template.qwen-name",
  kimi: "workbench.model-provider-template.kimi-name",
  glm: "workbench.model-provider-template.glm-name",
  "anthropic-compatible": "workbench.model-provider-template.anthropic-compatible-name",
  "openai-compatible": "workbench.model-provider-template.openai-compatible-name",
  "openai-images": "workbench.model-provider-template.openai-images-name",
  "gemini-images": "workbench.model-provider-template.gemini-images-name",
  "compatible-images": "workbench.model-provider-template.compatible-images-name",
};
const TEMPLATE_KEY_HINT: Readonly<Record<string, string>> = {
  anthropic: "workbench.model-provider-template.anthropic-key",
  openai: "workbench.model-provider-template.openai-key",
  deepseek: "workbench.model-provider-template.deepseek-key",
  minimax: "workbench.model-provider-template.minimax-key",
  qwen: "workbench.model-provider-template.qwen-key",
  kimi: "workbench.model-provider-template.kimi-key",
  glm: "workbench.model-provider-template.glm-key",
  openrouter: "workbench.model-provider-template.openrouter-key",
  gemini: "workbench.model-provider-template.gemini-key",
  ollama: "workbench.model-provider-template.local-no-key",
  "lm-studio": "workbench.model-provider-template.local-no-key",
};
const ANY_CONSOLE = "workbench.settings-models.find-api-key-services-console";

export const MODEL_PROVIDER_TEMPLATES: readonly ModelProviderTemplate[] = [
  { template_id: "anthropic", display_name: "Anthropic", base_url: "https://api.anthropic.com", api_format: "anthropic-messages", models: [],
    key_hint: TEMPLATE_KEY_HINT.anthropic! },
  { template_id: "openai", display_name: "OpenAI", base_url: "https://api.openai.com/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.openai! },
  // Editable defaults only, checked 2026-12-19. DeepSeek off-peak (peak is double), MiniMax standard up to 512K.
  // https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ · https://platform.minimax.cn/docs/pricing/overview
  { template_id: "deepseek", display_name: "DeepSeek", base_url: "https://api.deepseek.com", api_format: "openai-chat-completions", models: [{ model_id: "deepseek-flash", context_tokens: 1_000_000,
    // It thinks unless told not to: https://api-docs.deepseek.com/guides/thinking_mode (2026-12-22).
    thinking_off: true,
    price: { currency: "CNY", input: 1, output: 4, cache_read: 0.02 } }],
    // Its cache goes by exact prefix (https://api-docs.deepseek.com/guides/kv_cache). Tried 2026-12-23: reasoning left out changes how the
    // earlier steps are read.
    wire: { replay_reasoning: true },
  key_hint: TEMPLATE_KEY_HINT.deepseek! },
  // R8 (provider catalog): the settings form and the dev/test environment share MiniMax’s endpoint, protocol and model.
  // MiniMax states up to 1M for M3 and guarantees 512K (minimax.io/models/text/m3, 2026-12-12).
  { template_id: "minimax", display_name: "MiniMax", base_url: MINIMAX_ANTHROPIC_BASE_URL, api_format: "anthropic-messages", models: [{ model_id: "MiniMax-M3", context_tokens: 512_000,
    price: { currency: "CNY", input: 2.1, output: 8.4, cache_read: 0.42 } }],
  key_hint: TEMPLATE_KEY_HINT.minimax! },
  { template_id: "qwen", display_name: "通义千问（阿里云）", display_name_key: TEMPLATE_DISPLAY_NAME.qwen, base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.qwen! },
  { template_id: "kimi", display_name: "Kimi（月之暗面）", display_name_key: TEMPLATE_DISPLAY_NAME.kimi, base_url: "https://api.moonshot.cn/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.kimi! },
  { template_id: "glm", display_name: "GLM（智谱）", display_name_key: TEMPLATE_DISPLAY_NAME.glm, base_url: "https://open.bigmodel.cn/api/paas/v4", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.glm! },
  { template_id: "openrouter", display_name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.openrouter! },
  { template_id: "gemini", display_name: "Gemini", base_url: `${GEMINI_BASE_URL}/openai`, api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.gemini! },
  // Models served on this machine, at each app's default port, reached without a key (BLIND-18).
  { template_id: "ollama", display_name: "Ollama", base_url: "http://127.0.0.1:11434/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT.ollama!, auth_mode: "none" },
  { template_id: "lm-studio", display_name: "LM Studio", base_url: "http://127.0.0.1:1234/v1", api_format: "openai-chat-completions", models: [],
    key_hint: TEMPLATE_KEY_HINT["lm-studio"]!, auth_mode: "none" },
  { template_id: "anthropic-compatible", display_name: "Anthropic 兼容", display_name_key: TEMPLATE_DISPLAY_NAME["anthropic-compatible"], base_url: "", api_format: "anthropic-messages", models: [], key_hint: ANY_CONSOLE },
  { template_id: "openai-compatible", display_name: "OpenAI 兼容", display_name_key: TEMPLATE_DISPLAY_NAME["openai-compatible"], base_url: "", api_format: "openai-chat-completions", models: [], key_hint: ANY_CONSOLE },
  // R8: provider catalog data. The services that make pictures, with the sizes their model takes; Gemini's own endpoint takes aspect ratios.
  { template_id: "openai-images", display_name: "OpenAI 生图", display_name_key: TEMPLATE_DISPLAY_NAME["openai-images"], base_url: "https://api.openai.com/v1", api_format: "openai-images",
    models: [{ model_id: "gpt-image-1.5" }], sizes: ["1024x1024", "1536x1024", "1024x1536", "auto"], key_hint: TEMPLATE_KEY_HINT.openai! },
  { template_id: "gemini-images", display_name: "Gemini 生图", display_name_key: TEMPLATE_DISPLAY_NAME["gemini-images"], base_url: GEMINI_BASE_URL, api_format: "gemini-images",
    models: [{ model_id: "gemini-3.1-flash-image" }], sizes: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"], key_hint: TEMPLATE_KEY_HINT.gemini! },
  { template_id: "compatible-images", display_name: "OpenAI 兼容生图", display_name_key: TEMPLATE_DISPLAY_NAME["compatible-images"], base_url: "", api_format: "openai-images", models: [], key_hint: ANY_CONSOLE },
];

const addressOf = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/u, "");

function templateAt(baseUrl: string, templateId?: string | null): ModelProviderTemplate | undefined {
  const address = addressOf(baseUrl);
  return modelProviderTemplate(templateId) ?? MODEL_PROVIDER_TEMPLATES.find(one => one.base_url !== "" && one.base_url === address);
}

/** Where to get a key for the provider the settings page shows. */
export function modelKeyHint(baseUrl: string, templateId?: string | null): string {
  const template = templateAt(baseUrl, templateId);
  return template && TEMPLATE_KEY_HINT[template.template_id] ? uiText.text(TEMPLATE_KEY_HINT[template.template_id]!) : uiText.text(ANY_CONSOLE);
}

/** Whether the address is the one a template fills in, so the page may say the template filled it (and not of a custom one). */
export function modelAddressFromTemplate(baseUrl: string, templateId?: string | null): boolean {
  const template = templateAt(baseUrl, templateId);
  return template !== undefined && template.base_url !== "" && template.base_url === addressOf(baseUrl);
}

/** A saved connection may have been renamed or redirected. Only a known endpoint earns the vendor mark. */
export function modelTemplateIdForAddress(baseUrl: string): string | undefined {
  return baseUrl ? templateAt(baseUrl)?.template_id : undefined;
}

/** The template an address names, or null for anything else (an unknown id opens the blank form). */
export function modelProviderTemplate(templateId: string | null | undefined): ModelProviderTemplate | null {
  return MODEL_PROVIDER_TEMPLATES.find(template => template.template_id === templateId) ?? null;
}

/** The translated suggestion is resolved only when the person sees the template, before they can edit it. */
export function modelTemplateName(template: ModelProviderTemplate): string {
  return template.display_name_key ? uiText.text(TEMPLATE_DISPLAY_NAME[template.template_id]!) : template.display_name;
}

/** What the settings page is given: the name to draw and what the template fills in, never an address or a model name. */
export function modelTemplateChoices(): readonly ModelTemplateChoice[] {
  return MODEL_PROVIDER_TEMPLATES.map(template => ({
    template_id: template.template_id,
    display_name: modelTemplateName(template),
    fills_base_url: template.base_url !== "",
    fills_model: template.models.length > 0,
    ...(template.auth_mode === "none" ? { no_key: true as const } : {}),
    ...(isImageModelApiFormat(template.api_format) ? { makes_images: true as const } : {}),
  }));
}

/** The sizes or aspect ratios an image model takes, for a model of the catalog at its own address; any other service knows its own. */
export function imageModelSizes(provider: Pick<ModelProviderRecord, "base_url" | "api_format">, modelId: string): readonly string[] | undefined {
  return MODEL_PROVIDER_TEMPLATES.find(known => known.sizes && known.api_format === provider.api_format && known.base_url === addressOf(provider.base_url)
    && known.models.some(model => model.model_id === modelId))?.sizes;
}

import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { KeychainUnavailableError } from "@molis-ai/molis-work-storage";
import type {
  ModelApiFormat,
  ModelProviderHealth,
  ModelProviderRecord,
  ModelPromptCacheMode,
  ModelAuthMode,
  ModelRecord,
  ModelThinkingMode,
} from "@molis-ai/molis-work-contracts/modules/model-providers";
import {
  ALL_MODEL_API_FORMATS,
  COMPACT_AT_PERCENT,
  DEFAULT_PROMPT_CACHE_MODE,
  TEXT_MODEL_API_FORMATS,
  inspectPromptCacheChoice,
  inspectThinkingChoice,
  isCompactAtPercent,
  isModelPrice,
  isModelThinkingMode,
  providerHealth,
} from "@molis-ai/molis-work-contracts/modules/model-providers";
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
    ...(row.auth_mode === "none" ? { auth_mode: "none" as const } : {}),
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
   * The configuration one Run needs, or null when nothing usable is configured.
   *
   * Returns null rather than a half-filled object: a caller that got a record
   * with an empty key would fail at the provider instead of at setup, where the
   * user can actually fix it.
   */
  resolveConfiguration(input?: { provider_id?: string; model_id?: string; api_formats?: readonly ModelApiFormat[] }): {
    provider: ModelProviderRecord;
    model: ModelRecord;
    api_key: string;
  } | null {
    const candidates = input?.provider_id === undefined
      ? this.list()
      : [this.get(input.provider_id)].filter((entry): entry is ModelProviderRecord => entry !== null);
    const allowedFormats = input?.api_formats ?? (input?.provider_id === undefined ? TEXT_MODEL_API_FORMATS : ALL_MODEL_API_FORMATS);
    for (const provider of candidates) {
      if (!provider.enabled || !allowedFormats.includes(provider.api_format)) continue;
      let model = provider.models.find((entry) =>
        entry.enabled && (input?.model_id === undefined || entry.model_id === input.model_id));
      if (model === undefined && provider.api_format === "typesafe" && provider.models.length === 0) {
        model = { model_id: input?.model_id?.trim() || "systemone", enabled: true };
      }
      if (model === undefined) continue;
      // Reached without a key: the Run sends none (`auth_mode: "none"`, D-30).
      if (provider.auth_mode === "none") return { provider, model, api_key: "" };
      if (!provider.credential_ref) continue;
      const apiKey = this.#secrets.get(provider.credential_ref, provider);
      if (typeof apiKey !== "string" || apiKey.trim() === "") continue;
      return { provider, model, api_key: apiKey };
    }
    return null;
  }
}

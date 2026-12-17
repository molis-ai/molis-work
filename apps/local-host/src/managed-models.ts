import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelProviderRecord, ModelRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { LocalSqliteStorage, readStorageSpace } from "@molis-ai/molis-work-storage";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { ModelProviderStore } from "./model-provider-store.js";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { assertCurrentCatalog, assertOwnedCatalog, initializeCatalog } from "./catalog-schema.js";

export const MANAGED_PROVIDER_ID = "molis-managed";
export const MANAGED_CREDENTIAL_REF = "molis-account-session";
export const MANAGED_MODEL_IDS = ["molis/deepseek-flash", "molis/deepseek-v4-pro"] as const;
export type ManagedModelId = (typeof MANAGED_MODEL_IDS)[number];
export const DEFAULT_MANAGED_MODEL_ID: ManagedModelId = "molis/deepseek-flash";
export type ManagedTrack = "managed" | "byok";
export type ManagedSpaceKind = "local" | "personal" | "team";

export const MANAGED_PREFERENCE_KEYS = {
  activeTrack: "model.active_track",
  modelId: "model.managed_model_id",
} as const;

export interface ManagedModelDefinition {
  readonly model_id: ManagedModelId;
  readonly display_name: string;
  readonly supports_vision: boolean;
  readonly context_tokens: number;
  readonly max_output_tokens: number;
  readonly est_credits_hint: string;
}

export const MANAGED_MODEL_DEFINITIONS: readonly ManagedModelDefinition[] = [
  {
    model_id: "molis/deepseek-flash",
    display_name: "DeepSeek V4.1 Flash",
    supports_vision: true,
    context_tokens: 1_000_000,
    max_output_tokens: 8192,
    est_credits_hint: "≈ 25–201 Credits",
  },
  {
    model_id: "molis/deepseek-v4-pro",
    display_name: "DeepSeek V4 Pro",
    supports_vision: false,
    context_tokens: 1_000_000,
    max_output_tokens: 8192,
    est_credits_hint: "≈ 202+ Credits",
  },
];

export function isManagedModelId(value: unknown): value is ManagedModelId {
  return value === "molis/deepseek-flash" || value === "molis/deepseek-v4-pro";
}

export interface ManagedPreferences {
  readonly active_track?: ManagedTrack;
  readonly model_id: ManagedModelId;
}

export interface ManagedModelChoice {
  readonly model_id: string;
  readonly display_name: string;
  readonly supports_vision: boolean;
  readonly context_tokens: number;
  readonly est_credits_hint: string;
}

export interface ManagedSettingsView {
  readonly signed_in: boolean;
  readonly space_kind: ManagedSpaceKind;
  readonly owner_kind: "USER" | "TENANT";
  readonly active_track: ManagedTrack;
  readonly selected_model_id: string;
  readonly available_credits: number | null;
  readonly monthly_used_credits: number | null;
  readonly monthly_request_count: number | null;
  readonly cache_hit_ratio: number | null;
  readonly plan_name: string | null;
  readonly period_ends_at: number | null;
  readonly billing_console_url: string | null;
  readonly unavailable_reason: string | null;
  readonly models: readonly ManagedModelChoice[];
}

export interface ManagedAccountAuthority {
  readonly lease: PersonalAccountLease;
  assertCurrent(): void;
}

function parseIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function parseRatioOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseTextOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function parsePreferences(track: string | null, model: string | null): ManagedPreferences {
  const active_track = track === "managed" || track === "byok" ? track : undefined;
  const model_id = isManagedModelId(model) ? model : DEFAULT_MANAGED_MODEL_ID;
  return { ...(active_track === undefined ? {} : { active_track }), model_id };
}

export function managedPreferences(store: Pick<ModelProviderStore, "getPreference"> | undefined | null): ManagedPreferences {
  if (!store) return { model_id: DEFAULT_MANAGED_MODEL_ID };
  return parsePreferences(
    store.getPreference(MANAGED_PREFERENCE_KEYS.activeTrack),
    store.getPreference(MANAGED_PREFERENCE_KEYS.modelId),
  );
}

function withPreferenceDatabase<T>(home: string, create: boolean, run: (read: (key: string) => string | null, write: (key: string, value: string) => void) => T): T {
  const path = join(home, "projects", "catalog.db");
  let storage: LocalSqliteStorage | undefined;
  const existed = existsSync(path);
  if (!existed) {
    if (!create) return run(() => null, () => undefined);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    storage = new LocalSqliteStorage(path);
    initializeCatalog(storage);
  } else {
    storage = new LocalSqliteStorage(path);
    assertOwnedCatalog(storage, path);
    assertCurrentCatalog(storage, path);
  }
  try {
    const db = storage.db;
    db.exec("CREATE TABLE IF NOT EXISTS model_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const read = (key: string) => {
      const row = db.prepare("SELECT value FROM model_preferences WHERE key = ?").get(key) as { value?: unknown } | undefined;
      return typeof row?.value === "string" ? row.value : null;
    };
    const write = (key: string, value: string) => {
      db.prepare("INSERT INTO model_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    };
    return run(read, write);
  } finally {
    storage.close();
  }
}

export function readManagedPreferences(home: string, store?: Pick<ModelProviderStore, "getPreference"> | null): ManagedPreferences {
  if (store) return managedPreferences(store);
  try {
    return withPreferenceDatabase(home, false, read => parsePreferences(
      read(MANAGED_PREFERENCE_KEYS.activeTrack),
      read(MANAGED_PREFERENCE_KEYS.modelId),
    ));
  } catch {
    return { model_id: DEFAULT_MANAGED_MODEL_ID };
  }
}

export function saveManagedPreferences(
  home: string,
  patch: { active_track?: ManagedTrack; model_id?: ManagedModelId },
  store?: Pick<ModelProviderStore, "getPreference" | "setPreference"> | null,
): ManagedPreferences {
  if (store) {
    if (patch.active_track !== undefined) store.setPreference(MANAGED_PREFERENCE_KEYS.activeTrack, patch.active_track);
    if (patch.model_id !== undefined) store.setPreference(MANAGED_PREFERENCE_KEYS.modelId, patch.model_id);
    return managedPreferences(store);
  }
  return withPreferenceDatabase(home, true, (read, write) => {
    if (patch.active_track !== undefined) write(MANAGED_PREFERENCE_KEYS.activeTrack, patch.active_track);
    if (patch.model_id !== undefined) write(MANAGED_PREFERENCE_KEYS.modelId, patch.model_id);
    return parsePreferences(read(MANAGED_PREFERENCE_KEYS.activeTrack), read(MANAGED_PREFERENCE_KEYS.modelId));
  });
}

export function managedSpaceOf(home: string): { space: StorageSpace | null; spaceKind: ManagedSpaceKind; teamId: string | null; ownerKind: "USER" | "TENANT" } {
  const space = readStorageSpace(home);
  if (space?.kind === "team" && space.teamId) {
    return { space, spaceKind: "team", teamId: space.teamId, ownerKind: "TENANT" };
  }
  if (space?.kind === "personal") {
    return { space, spaceKind: "personal", teamId: null, ownerKind: "USER" };
  }
  return { space, spaceKind: "local", teamId: null, ownerKind: "USER" };
}

/** Trusted endpoint built only from the configured cloud service and the current Home's space. */
export function managedEndpoint(home: string): string | undefined {
  const endpoint = cloudServiceEndpoint()?.endpoint;
  if (!endpoint) return undefined;
  const base = endpoint.replace(/\/+$/u, "");
  const { spaceKind, teamId } = managedSpaceOf(home);
  if (spaceKind === "team") {
    return teamId ? `${base}/v1/ai/team/${encodeURIComponent(teamId)}` : undefined;
  }
  return `${base}/v1/ai/${spaceKind}`;
}

const owners = new Map<string, { authority: ManagedAccountAuthority; release(): void }>();

export function clearManagedStatusCache(): void {
  statusCache.clear();
}

export function bindManagedAccount(home: string, authority: ManagedAccountAuthority): () => void {
  const lease = authority.lease;
  const wrappedAuthority: ManagedAccountAuthority = {
    lease,
    assertCurrent() {
      authority.assertCurrent();
      lease.assertCurrent();
    },
  };
  const onAbort = () => {
    const current = owners.get(home);
    if (current?.authority === wrappedAuthority) owners.delete(home);
    clearManagedStatusCache();
  };
  const entry = {
    authority: wrappedAuthority,
    release: () => { lease.signal.removeEventListener("abort", onAbort); },
  };
  owners.set(home, entry);
  lease.signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    const current = owners.get(home);
    if (current === entry) owners.delete(home);
    entry.release();
    clearManagedStatusCache();
  };
}

export function managedAccountLease(home: string): PersonalAccountLease | undefined {
  const entry = owners.get(home);
  if (!entry) return undefined;
  const lease = entry.authority.lease;
  const assertCurrent = () => {
    if (owners.get(home) !== entry) {
      throw new ActionError("actions.forbidden", "managed model binding ended", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
    entry.authority.assertCurrent();
  };
  try {
    assertCurrent();
  } catch {
    if (owners.get(home) === entry) owners.delete(home);
    return undefined;
  }
  return {
    userId: lease.userId,
    applicationId: lease.applicationId,
    authOrigin: lease.authOrigin,
    signal: lease.signal,
    assertCurrent,
    accessToken(rejectedToken?: string) {
      assertCurrent();
      return lease.accessToken(rejectedToken);
    },
  };
}

export function managedModelRecord(home: string, modelId: ManagedModelId = DEFAULT_MANAGED_MODEL_ID): { provider: ModelProviderRecord; model: ModelRecord } | undefined {
  const endpoint = managedEndpoint(home);
  const lease = managedAccountLease(home);
  const definition = MANAGED_MODEL_DEFINITIONS.find(item => item.model_id === modelId);
  if (!endpoint || !lease || !definition) return undefined;
  try {
    lease.assertCurrent();
  } catch {
    return undefined;
  }
  const model: ModelRecord = {
    model_id: definition.model_id,
    display_name: definition.display_name,
    context_tokens: definition.context_tokens,
    max_output_tokens: definition.max_output_tokens,
    vision: definition.supports_vision,
    reasoning_effort: true,
    enabled: true,
  };
  const provider: ModelProviderRecord = {
    provider_id: MANAGED_PROVIDER_ID,
    display_name: "Molis 积分",
    base_url: endpoint,
    api_format: "openai-chat-completions",
    credential_ref: MANAGED_CREDENTIAL_REF,
    auth_mode: "molis_account",
    enabled: true,
    prompt_cache: "best-effort",
    thinking: "off",
    models: [model],
    created_at: "managed",
    updated_at: "managed",
  };
  return { provider, model };
}

export function isTrustedManagedProvider(home: string, provider: Pick<ModelProviderRecord, "provider_id" | "auth_mode" | "base_url">): boolean {
  if (provider.provider_id !== MANAGED_PROVIDER_ID || provider.auth_mode !== "molis_account") return false;
  const endpoint = managedEndpoint(home);
  if (!endpoint || provider.base_url !== endpoint) return false;
  return Boolean(managedAccountLease(home));
}

interface CachedStatus {
  readonly expiresAt: number;
  readonly value: ManagedStatusPayload;
}

interface ManagedStatusPayload {
  available_credits: number;
  monthly_used_credits: number | null;
  monthly_request_count: number | null;
  cache_hit_ratio: number | null;
  plan_name: string | null;
  period_ends_at: number | null;
  billing_console_url: string | null;
  models: ReadonlyMap<string, { display_name?: string; supports_vision?: boolean; context_tokens?: number }>;
}

const statusCache = new Map<string, CachedStatus>();
const STATUS_CACHE_TTL_MS = 15_000;
const STATUS_TIMEOUT_MS = 8_000;

function parseStatusPayload(json: unknown): ManagedStatusPayload {
  const root = json && typeof json === "object" ? json as Record<string, unknown> : {};
  const data = root.data && typeof root.data === "object" ? root.data as Record<string, unknown> : root;
  const available = parseIntOrNull(data.available_credits ?? data.availableCredits);
  if (available === null || available < 0) throw new Error("MANAGED_STATUS_INVALID");
  const models = new Map<string, { display_name?: string; supports_vision?: boolean; context_tokens?: number }>();
  const rawModels = Array.isArray(data.models) ? data.models : [];
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : typeof row.model_id === "string" ? row.model_id : null;
    if (!id || !isManagedModelId(id)) continue;
    models.set(id, {
      ...(typeof row.display_name === "string" ? { display_name: row.display_name } : {}),
      ...(typeof row.supports_vision === "boolean" ? { supports_vision: row.supports_vision } : {}),
      ...(typeof row.context_tokens === "number" && Number.isSafeInteger(row.context_tokens) ? { context_tokens: row.context_tokens } : {}),
    });
  }
  return {
    available_credits: available,
    monthly_used_credits: parseIntOrNull(data.monthly_used_credits ?? data.monthlyUsedCredits),
    monthly_request_count: parseIntOrNull(data.monthly_request_count ?? data.monthlyRequestCount),
    cache_hit_ratio: parseRatioOrNull(data.cache_hit_ratio ?? data.cacheHitRatio),
    plan_name: parseTextOrNull(data.plan_name ?? data.planName),
    period_ends_at: parseIntOrNull(data.period_ends_at ?? data.periodEndsAt),
    billing_console_url: parseTextOrNull(data.billing_console_url ?? data.billingConsoleUrl),
    models,
  };
}

export interface ManagedSettingsOptions {
  readonly lease?: PersonalAccountLease | null;
  readonly preferences?: ManagedPreferences;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

export async function managedSettingsView(home: string, options: ManagedSettingsOptions = {}): Promise<ManagedSettingsView> {
  const { spaceKind, teamId, ownerKind } = managedSpaceOf(home);
  const lease = options.lease === undefined ? managedAccountLease(home) : options.lease;
  const preferences = options.preferences ?? readManagedPreferences(home);
  const now = options.now ?? Date.now;
  const endpoint = managedEndpoint(home);
  const serviceBase = cloudServiceEndpoint()?.endpoint?.replace(/\/+$/u, "");
  const signedIn = Boolean(lease);
  let unavailableReason: string | null = null;
  let payload: ManagedStatusPayload | undefined;
  if (!signedIn) {
    unavailableReason = "not_signed_in";
  } else if (!endpoint || !serviceBase || !lease) {
    unavailableReason = "cloud_unavailable";
  } else {
    const key = `${lease.userId}:${spaceKind}:${teamId ?? ""}:${endpoint}`;
    const cached = statusCache.get(key);
    if (cached && cached.expiresAt > now()) {
      payload = cached.value;
    } else {
      try {
        lease.assertCurrent();
        const token = await lease.accessToken();
        const url = new URL(`${serviceBase}/v1/ai/status`);
        url.searchParams.set("spaceKind", spaceKind);
        if (teamId) url.searchParams.set("teamId", teamId);
        const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
        const response = await (options.fetchImpl ?? fetch)(url, {
          method: "GET",
          redirect: "error",
          headers: { Authorization: `Bearer ${token}` },
          signal,
        });
        if (!response.ok) throw new Error("MANAGED_STATUS_UNAVAILABLE");
        payload = parseStatusPayload(await response.json());
        statusCache.set(key, { expiresAt: now() + STATUS_CACHE_TTL_MS, value: payload });
      } catch {
        unavailableReason = "gateway_unavailable";
      }
    }
  }
  const available = payload ? payload.available_credits : null;
  const activeTrack = preferences.active_track ?? (signedIn && (available ?? 0) > 0 ? "managed" : "byok");
  const models: ManagedModelChoice[] = MANAGED_MODEL_DEFINITIONS.map(definition => {
    const remote = payload?.models.get(definition.model_id);
    return {
      model_id: definition.model_id,
      display_name: remote?.display_name ?? definition.display_name,
      supports_vision: remote?.supports_vision ?? definition.supports_vision,
      context_tokens: remote?.context_tokens ?? definition.context_tokens,
      est_credits_hint: definition.est_credits_hint,
    };
  });
  return {
    signed_in: signedIn,
    space_kind: spaceKind,
    owner_kind: ownerKind,
    active_track: activeTrack,
    selected_model_id: preferences.model_id,
    available_credits: available,
    monthly_used_credits: payload?.monthly_used_credits ?? null,
    monthly_request_count: payload?.monthly_request_count ?? null,
    cache_hit_ratio: payload?.cache_hit_ratio ?? null,
    plan_name: payload?.plan_name ?? null,
    period_ends_at: payload?.period_ends_at ?? null,
    billing_console_url: payload?.billing_console_url ?? null,
    unavailable_reason: unavailableReason,
    models,
  };
}

export function managedChoiceList(home: string, selectedModelId: ManagedModelId = DEFAULT_MANAGED_MODEL_ID): { provider_id: string; model_id: string; label: string; vision?: boolean; reasoning_effort: boolean }[] {
  const selected = managedModelRecord(home, selectedModelId);
  if (!selected) return [];
  return MANAGED_MODEL_DEFINITIONS.flatMap(definition => {
    const record = managedModelRecord(home, definition.model_id);
    if (!record) return [];
    return [{
      provider_id: MANAGED_PROVIDER_ID,
      model_id: definition.model_id,
      label: `${record.provider.display_name} · ${definition.display_name}`,
      vision: definition.supports_vision,
      reasoning_effort: true,
    }];
  });
}


import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelProviderRecord, ModelRecord } from "@molis-ai/molis-work-contracts/services/models";
import { dropHomeTable, dropHomeTablesWhere, existingHomeTable, homeSlot, homeTable, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { PrologueInferenceError } from "@molis-ai/molis-work-service-agent-host";
import type { ManagedModelRetryControl, PrologueInferenceClient, PrologueTextInput } from "@molis-ai/molis-work-service-agent-host";
import { LocalSqliteStorage, readStorageSpace } from "@molis-ai/molis-work-storage";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import type { ModelProviderStore } from "./model-provider-store.js";
import { modelHost } from "./model-host.js";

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

export interface ManagedModelPricing {
  readonly input_hit_credits_per_1m: string;
  readonly input_miss_credits_per_1m: string;
  readonly output_credits_per_1m: string;
}

export interface ManagedModelDefinition {
  readonly model_id: ManagedModelId;
  readonly display_name: string;
  readonly supports_vision: boolean;
  readonly context_tokens: number;
  /** Effective default output ceiling for this model (v2026.12 `default_max_output`). */
  readonly max_output_tokens: number;
  /** Hard provider ceiling for this model (v2026.12 `hard_max_output`). */
  readonly hard_max_output_tokens: number;
  readonly pricing: ManagedModelPricing;
  readonly est_credits_hint: string;
}

/** v2026.12 published pricing in micro-credit units (1 credit = 10^8 units), kept as decimal strings. */
const MANAGED_PRICING: Readonly<Record<ManagedModelId, ManagedModelPricing>> = {
  "molis/deepseek-flash": {
    input_hit_credits_per_1m: "46000000",
    input_miss_credits_per_1m: "2300000000",
    output_credits_per_1m: "9200000000",
  },
  "molis/deepseek-v4-pro": {
    input_hit_credits_per_1m: "345000000",
    input_miss_credits_per_1m: "10350000000",
    output_credits_per_1m: "31050000000",
  },
};

const UNITS_PER_CREDIT = 100_000_000n;
const TOKENS_PER_MILLION = 1_000_000n;

/** Canonical non-negative decimal integer string (cross-service amounts never arrive as JS numbers). */
export function isManagedDecimalAmount(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]*)$/u.test(value);
}

function parseDecimalAmountOrNull(value: unknown): string | null | "invalid" {
  if (value === undefined || value === null) return null;
  return isManagedDecimalAmount(value) ? value : "invalid";
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

function formatCredits(units: bigint): string {
  const whole = units / UNITS_PER_CREDIT;
  const fraction = ((units % UNITS_PER_CREDIT) * 100n + UNITS_PER_CREDIT / 2n) / UNITS_PER_CREDIT;
  if (fraction === 100n) return (whole + 1n).toString();
  return `${whole}.${fraction.toString().padStart(2, "0")}`;
}

/** Credits for a representative 1M input prompt plus the model's default output, from integer price strings. */
export function managedEstimateHint(pricing: ManagedModelPricing, defaultMaxOutput: number): string {
  const outputPerMillion = BigInt(pricing.output_credits_per_1m);
  const outputUnits = ceilDiv(outputPerMillion * BigInt(defaultMaxOutput), TOKENS_PER_MILLION);
  const low = BigInt(pricing.input_hit_credits_per_1m) + outputUnits;
  const high = BigInt(pricing.input_miss_credits_per_1m) + outputUnits;
  return `≈ ${formatCredits(low)}–${formatCredits(high)} Credits`;
}

/** Effective output ceiling for a balance expressed as a canonical decimal string; null when balance is unknown. */
export function managedEffectiveMaxOutput(
  availableUnits: string | null,
  pricing: ManagedModelPricing,
  defaultMaxOutput: number,
): number | null {
  if (availableUnits === null || !isManagedDecimalAmount(availableUnits)) return null;
  const perMillion = BigInt(pricing.output_credits_per_1m);
  if (perMillion <= 0n) return 0;
  const allowed = (BigInt(availableUnits) * TOKENS_PER_MILLION) / perMillion;
  const cap = BigInt(defaultMaxOutput);
  return Number(allowed < cap ? allowed : cap);
}

const MODEL_OUTPUT_LIMITS: Readonly<Record<ManagedModelId, { defaultMax: number; hardMax: number }>> = {
  "molis/deepseek-flash": { defaultMax: 16384, hardMax: 32768 },
  "molis/deepseek-v4-pro": { defaultMax: 32768, hardMax: 32768 },
};

function managedDefinition(modelId: ManagedModelId, displayName: string, supportsVision: boolean): ManagedModelDefinition {
  const pricing = MANAGED_PRICING[modelId];
  const limits = MODEL_OUTPUT_LIMITS[modelId];
  return {
    model_id: modelId,
    display_name: displayName,
    supports_vision: supportsVision,
    context_tokens: 1_000_000,
    max_output_tokens: limits.defaultMax,
    hard_max_output_tokens: limits.hardMax,
    pricing,
    est_credits_hint: managedEstimateHint(pricing, limits.defaultMax),
  };
}

export const MANAGED_MODEL_DEFINITIONS: readonly ManagedModelDefinition[] = [
  managedDefinition("molis/deepseek-flash", "DeepSeek V4.1 Flash", true),
  managedDefinition("molis/deepseek-v4-pro", "DeepSeek V4 Pro", false),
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
  /** Effective default output ceiling (v2026.12 default_max_output). */
  readonly max_output_tokens: number;
  readonly hard_max_output_tokens: number;
  /** Output tokens the current string balance can still afford, capped at the default output. */
  readonly effective_max_output_tokens: number | null;
  readonly output_downgraded: boolean;
  readonly input_hit_credits_per_1m: string;
  readonly input_miss_credits_per_1m: string;
  readonly output_credits_per_1m: string;
  readonly est_credits_hint: string;
}

export interface ManagedSettingsView {
  readonly signed_in: boolean;
  readonly status_pending?: boolean;
  readonly space_kind: ManagedSpaceKind;
  readonly owner_kind: "USER" | "TENANT";
  readonly active_track: ManagedTrack;
  readonly selected_model_id: string;
  /** Canonical decimal string; null only when no status was read. */
  readonly available_credits: string | null;
  readonly reserved_credits: string | null;
  readonly monthly_used_credits: string | null;
  readonly monthly_request_count: number | null;
  readonly cache_hit_ratio: number | null;
  readonly plan_name: string | null;
  readonly period_ends_at: number | null;
  readonly billing_console_url: string | null;
  readonly unavailable_reason: string | null;
  /** True when the current balance lowers any model's effective output below its default. */
  readonly output_downgraded: boolean;
  /** True when the space is signed in and its string balance is exactly zero. */
  readonly balance_insufficient: boolean;
  readonly models: readonly ManagedModelChoice[];
}

/** The person's signed-in account as the platform's models need it: who pays, and the token a request carries. */
export interface ManagedAccountLease {
  readonly userId: string;
  readonly applicationId: string;
  readonly authOrigin: string;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  accessToken(rejectedToken?: string): Promise<string>;
}

export interface ManagedAccountAuthority {
  readonly lease: ManagedAccountLease;
  assertCurrent(): void;
}

function parseIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function parseTokenLimitOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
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

export function effectiveManagedTrack(preferences: Pick<ManagedPreferences, "active_track">): ManagedTrack {
  return preferences.active_track === "managed" ? "managed" : "byok";
}

function withPreferenceDatabase<T>(home: string, create: boolean, run: (read: (key: string) => string | null, write: (key: string, value: string) => void) => T): T {
  const path = join(home, "projects", "catalog.db");
  const existed = existsSync(path);
  if (!existed && !create) return run(() => null, () => undefined);
  if (!existed) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const storage = create
    ? new LocalSqliteStorage(path)
    : new LocalSqliteStorage(path, { readonly: true, fileMustExist: true });
  try {
    if (existed) modelHost().catalog.assertCurrent(storage, path);
    else modelHost().catalog.initialize(storage);
    const db = storage.db;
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
  const endpoint = modelHost().cloudEndpoint();
  if (!endpoint) return undefined;
  const base = endpoint.replace(/\/+$/u, "");
  const { spaceKind, teamId } = managedSpaceOf(home);
  if (spaceKind === "team") {
    return teamId ? `${base}/v1/ai/team/${encodeURIComponent(teamId)}` : undefined;
  }
  return `${base}/v1/ai/${spaceKind}`;
}

interface ManagedOwnerEntry {
  readonly authority: ManagedAccountAuthority;
  release(): void;
}

// Account bindings follow the caller's lease/abort signal (often created before or without a Host), so they leave via release()/abort.
const managedOwners = homeSlot<{ current?: ManagedOwnerEntry }>("managed-model-owners", () => ({}), {
  lifetime: "process",
  release: holder => {
    holder.current?.release();
    holder.current = undefined;
  },
});

export function clearManagedStatusCache(home?: string): void {
  if (home !== undefined) dropHomeTable(home, managedStatusCaches);
  else dropHomeTablesWhere(managedStatusCaches, () => true);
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
  const holder = homeTable(home, managedOwners);
  const onAbort = () => {
    if (holder.current === entry) {
      holder.current = undefined;
      dropHomeTable(home, managedOwners, holder);
      clearManagedStatusCache(home);
    }
  };
  const entry: ManagedOwnerEntry = {
    authority: wrappedAuthority,
    release: () => { lease.signal.removeEventListener("abort", onAbort); },
  };
  holder.current?.release();
  clearManagedStatusCache(home);
  holder.current = entry;
  lease.signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    if (holder.current === entry) {
      holder.current = undefined;
      dropHomeTable(home, managedOwners, holder);
      clearManagedStatusCache(home);
    }
    entry.release();
  };
}

export function managedAccountLease(home: string): ManagedAccountLease | undefined {
  const holder = existingHomeTable(home, managedOwners);
  const entry = holder?.current;
  if (!entry) return undefined;
  const lease = entry.authority.lease;
  const assertCurrent = () => {
    if (existingHomeTable(home, managedOwners)?.current !== entry) {
      throw new ActionError("actions.forbidden", "managed model binding ended", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
    entry.authority.assertCurrent();
  };
  try {
    assertCurrent();
  } catch {
    if (holder.current === entry) {
      holder.current = undefined;
      dropHomeTable(home, managedOwners, holder);
      entry.release();
      clearManagedStatusCache(home);
    }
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
    display_name: readWorkbenchText("workbench.settings-models.managed-track-title"),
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
  readonly freshUntil: number;
  readonly staleUntil: number;
  readonly value: ManagedStatusPayload;
}

interface ManagedStatusModel {
  readonly display_name?: string;
  readonly supports_vision?: boolean;
  readonly context_tokens?: number;
  readonly default_max_output?: number;
  readonly hard_max_output?: number;
  readonly pricing?: { readonly input_hit_credits_per_1m?: string; readonly input_miss_credits_per_1m?: string; readonly output_credits_per_1m?: string };
}

interface ManagedStatusPayload {
  available_credits: string;
  reserved_credits: string | null;
  monthly_used_credits: string | null;
  monthly_request_count: number | null;
  cache_hit_ratio: number | null;
  plan_name: string | null;
  period_ends_at: number | null;
  billing_console_url: string | null;
  models: ReadonlyMap<string, ManagedStatusModel>;
}

interface StatusRead {
  replacement?: StatusRead;
  readonly forced: boolean;
  readonly controller: AbortController;
  readonly promise: Promise<ManagedStatusPayload | undefined>;
  readonly waiters: { count: number };
}

interface StatusCache {
  readonly key: string;
  readonly signal: AbortSignal;
  readonly detach: () => void;
  completed?: CachedStatus;
  inFlight?: StatusRead;
}

// Only the current subject of a Home may keep data. A switch away and back starts a new generation.
const managedStatusCaches = homeSlot<{ current?: StatusCache }>("managed-model-status-cache", () => ({}), {
  release({ current }) {
    current?.detach();
    current?.inFlight?.controller.abort();
  },
});
const STATUS_STALE_MS = 5 * 60_000;
const STATUS_CACHE_TTL_MS = 15_000;
const STATUS_TIMEOUT_MS = 8_000;

function requiredDecimalAmount(value: unknown, field: string): string {
  if (!isManagedDecimalAmount(value)) throw new Error(`MANAGED_STATUS_INVALID:${field}`);
  return value;
}

function optionalDecimalAmount(value: unknown, field: string): string | null {
  const parsed = parseDecimalAmountOrNull(value);
  if (parsed === "invalid") throw new Error(`MANAGED_STATUS_INVALID:${field}`);
  return parsed;
}

function parseStatusPayload(json: unknown): ManagedStatusPayload {
  const root = json && typeof json === "object" ? json as Record<string, unknown> : {};
  const data = root.data && typeof root.data === "object" ? root.data as Record<string, unknown> : root;
  const available = requiredDecimalAmount(data.available_credits ?? data.availableCredits, "available_credits");
  const reserved = optionalDecimalAmount(data.reserved_credits ?? data.reservedCredits, "reserved_credits");
  const monthlyUsed = optionalDecimalAmount(data.monthly_used_credits ?? data.monthlyUsedCredits, "monthly_used_credits");
  const models = new Map<string, ManagedStatusModel>();
  const rawModels = Array.isArray(data.models) ? data.models : [];
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : typeof row.model_id === "string" ? row.model_id : null;
    if (!id || !isManagedModelId(id)) continue;
    const pricing: { input_hit_credits_per_1m?: string; input_miss_credits_per_1m?: string; output_credits_per_1m?: string } = {};
    for (const field of ["input_hit_credits_per_1m", "input_miss_credits_per_1m", "output_credits_per_1m"] as const) {
      if (row[field] === undefined || row[field] === null) continue;
      pricing[field] = requiredDecimalAmount(row[field], `models.${field}`);
    }
    models.set(id, {
      ...(typeof row.display_name === "string" ? { display_name: row.display_name } : {}),
      ...(typeof row.supports_vision === "boolean" ? { supports_vision: row.supports_vision } : {}),
      ...(typeof row.context_tokens === "number" && Number.isSafeInteger(row.context_tokens) ? { context_tokens: row.context_tokens } : {}),
      ...(parseTokenLimitOrNull(row.default_max_output ?? row.defaultMaxOutput) === null ? {} : { default_max_output: parseTokenLimitOrNull(row.default_max_output ?? row.defaultMaxOutput)! }),
      ...(parseTokenLimitOrNull(row.hard_max_output ?? row.hardMaxOutput) === null ? {} : { hard_max_output: parseTokenLimitOrNull(row.hard_max_output ?? row.hardMaxOutput)! }),
      ...(Object.keys(pricing).length ? { pricing } : {}),
    });
  }
  return {
    available_credits: available,
    reserved_credits: reserved,
    monthly_used_credits: monthlyUsed,
    monthly_request_count: parseIntOrNull(data.monthly_request_count ?? data.monthlyRequestCount),
    cache_hit_ratio: parseRatioOrNull(data.cache_hit_ratio ?? data.cacheHitRatio),
    plan_name: parseTextOrNull(data.plan_name ?? data.planName),
    period_ends_at: parseIntOrNull(data.period_ends_at ?? data.periodEndsAt),
    billing_console_url: parseTextOrNull(data.billing_console_url ?? data.billingConsoleUrl),
    models,
  };
}

export interface ManagedSettingsOptions {
  readonly lease?: ManagedAccountLease | null;
  readonly preferences?: ManagedPreferences;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly mode?: "live" | "swr" | "nonblocking";
  readonly bypassCache?: boolean;
  readonly signal?: AbortSignal;
}

type ManagedSpace = ReturnType<typeof managedSpaceOf>;

function statusKey(lease: ManagedAccountLease, { space, spaceKind, teamId }: ManagedSpace, base: string): string {
  return JSON.stringify([lease.userId, lease.applicationId, lease.authOrigin, space?.spaceId, spaceKind, teamId,
    space?.ownerUserId, space?.applicationId, space?.issuer, base]);
}

function statusCache(home: string, key: string, signal: AbortSignal): StatusCache {
  const previous = existingHomeTable(home, managedStatusCaches)?.current;
  if (previous?.key === key && previous.signal === signal) return previous;
  clearManagedStatusCache(home);
  const slot = homeTable(home, managedStatusCaches);
  const onAbort = () => dropHomeTable(home, managedStatusCaches, slot);
  signal.addEventListener("abort", onAbort, { once: true });
  const cache = { key, signal, detach: () => signal.removeEventListener("abort", onAbort) };
  slot.current = cache;
  return cache;
}

function assertStatusCurrent(home: string, lease: ManagedAccountLease, cache: StatusCache): void {
  lease.signal.throwIfAborted();
  lease.assertCurrent();
  const base = modelHost().cloudEndpoint()?.replace(/\/+$/u, "");
  if (existingHomeTable(home, managedStatusCaches)?.current !== cache) throw new Error("MANAGED_STATUS_CHANGED");
  if (!base || statusKey(lease, managedSpaceOf(home), base) !== cache.key) {
    clearManagedStatusCache(home);
    throw new Error("MANAGED_STATUS_CHANGED");
  }
}

async function waitForStatus<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

function readStatus(home: string, lease: ManagedAccountLease, cache: StatusCache, url: URL, options: ManagedSettingsOptions): StatusRead {
  const forced = options.bypassCache === true;
  if (cache.inFlight && !cache.inFlight.controller.signal.aborted && (!forced || cache.inFlight.forced)) return cache.inFlight;
  const prior = cache.inFlight;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, lease.signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
  // Register before asking for a token. A clear or a force refresh can supersede this turn.
  const request = Promise.resolve().then(async () => {
    signal.throwIfAborted();
    assertStatusCurrent(home, lease, cache);
    const token = await lease.accessToken();
    signal.throwIfAborted();
    assertStatusCurrent(home, lease, cache);
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: "GET", redirect: "error", headers: { Authorization: `Bearer ${token}` }, signal,
    });
    if (response.status === 401 || response.status === 403) {
      signal.throwIfAborted();
      assertStatusCurrent(home, lease, cache);
      if (cache.inFlight?.controller === controller) cache.completed = undefined;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("MANAGED_STATUS_UNAVAILABLE");
    }
    return parseStatusPayload(await response.json());
  });
  const promise = waitForStatus(request, signal).then(value => {
    const freshUntil = (options.now ?? Date.now)() + STATUS_CACHE_TTL_MS;
    signal.throwIfAborted();
    assertStatusCurrent(home, lease, cache);
    if (cache.inFlight?.promise !== promise) return undefined;
    cache.completed = { value, freshUntil, staleUntil: freshUntil + STATUS_STALE_MS };
    return value;
  }).catch(() => undefined).finally(() => {
    if (cache.inFlight?.promise === promise) cache.inFlight = undefined;
  });
  // Transfer the shared count synchronously, before aborting the old transport.
  // Each caller owns one slot across both generations, even during handoff.
  const waiters = prior && !prior.controller.signal.aborted ? prior.waiters : { count: 0 };
  const read = { forced, controller, promise, waiters };
  cache.inFlight = read;
  if (prior && !prior.controller.signal.aborted) {
    prior.replacement = read;
    prior.controller.abort();
  }
  return read;
}

// Background preheating is itself a waiter. Disconnecting one HTTP reader cannot cancel its peers.
async function joinStatus(read: StatusRead, signal?: AbortSignal): Promise<ManagedStatusPayload | undefined> {
  read.waiters.count++;
  try {
    for (;;) {
      const value = await (signal ? waitForStatus(read.promise, signal) : read.promise);
      signal?.throwIfAborted();
      if (!read.replacement) return value;
      read = read.replacement;
    }
  } catch {
    return undefined;
  } finally {
    if (--read.waiters.count === 0 && signal?.aborted) (read.replacement ?? read).controller.abort();
  }
}

/** Details and drafts need the local track and choices without starting a status request. */
export function localManagedSettingsView(home: string, options: Pick<ManagedSettingsOptions, "lease" | "preferences"> = {}): ManagedSettingsView {
  const lease = options.lease === undefined ? managedAccountLease(home) : options.lease;
  return assembleManagedSettings(managedSpaceOf(home), options.preferences ?? readManagedPreferences(home), Boolean(lease), lease ? null : "not_signed_in");
}

export async function managedSettingsView(home: string, options: ManagedSettingsOptions = {}): Promise<ManagedSettingsView> {
  const space = managedSpaceOf(home);
  const lease = options.lease === undefined ? managedAccountLease(home) : options.lease;
  const preferences = options.preferences ?? readManagedPreferences(home);
  if (!lease) return assembleManagedSettings(space, preferences, false, "not_signed_in");
  const base = modelHost().cloudEndpoint()?.replace(/\/+$/u, "");
  if (!base) return assembleManagedSettings(space, preferences, true, "cloud_unavailable");
  try {
    options.signal?.throwIfAborted();
    lease.signal.throwIfAborted();
    lease.assertCurrent();
    const cache = statusCache(home, statusKey(lease, space, base), lease.signal);
    const cached = options.bypassCache ? undefined : cache.completed;
    const now = (options.now ?? Date.now)();
    if (cached && now < cached.freshUntil) return assembleManagedSettings(space, preferences, true, null, cached.value);
    const url = new URL(`${base}/v1/ai/status`);
    url.searchParams.set("spaceKind", space.spaceKind);
    if (space.teamId) url.searchParams.set("teamId", space.teamId);
    const read = readStatus(home, lease, cache, url, options);
    const result = joinStatus(read, options.signal);
    const stale = cached && now < cached.staleUntil ? cached.value : undefined;
    if (!options.bypassCache && (options.mode === "nonblocking" || (options.mode === "swr" && stale))) {
      return assembleManagedSettings(space, preferences, true, null, stale, true);
    }
    const value = await result;
    options.signal?.throwIfAborted();
    assertStatusCurrent(home, lease, cache);
    return assembleManagedSettings(space, preferences, true, value ? null : "gateway_unavailable", value);
  } catch {
    return assembleManagedSettings(space, preferences, true, "gateway_unavailable");
  }
}

function assembleManagedSettings(
  { spaceKind, ownerKind }: ManagedSpace, preferences: ManagedPreferences, signedIn: boolean,
  unavailableReason: string | null, payload?: ManagedStatusPayload, pending = false,
): ManagedSettingsView {
  const available = payload ? payload.available_credits : null;
  const balance = available === null ? null : BigInt(available);
  const activeTrack = effectiveManagedTrack(preferences);
  const models: ManagedModelChoice[] = MANAGED_MODEL_DEFINITIONS.map(definition => {
    const remote = payload?.models.get(definition.model_id);
    const defaultMax = remote?.default_max_output ?? definition.max_output_tokens;
    const hardMax = remote?.hard_max_output ?? definition.hard_max_output_tokens;
    const pricing: ManagedModelPricing = {
      input_hit_credits_per_1m: remote?.pricing?.input_hit_credits_per_1m ?? definition.pricing.input_hit_credits_per_1m,
      input_miss_credits_per_1m: remote?.pricing?.input_miss_credits_per_1m ?? definition.pricing.input_miss_credits_per_1m,
      output_credits_per_1m: remote?.pricing?.output_credits_per_1m ?? definition.pricing.output_credits_per_1m,
    };
    const effectiveMax = managedEffectiveMaxOutput(available, pricing, defaultMax);
    return {
      model_id: definition.model_id,
      display_name: remote?.display_name ?? definition.display_name,
      supports_vision: remote?.supports_vision ?? definition.supports_vision,
      context_tokens: remote?.context_tokens ?? definition.context_tokens,
      max_output_tokens: defaultMax,
      hard_max_output_tokens: hardMax,
      effective_max_output_tokens: effectiveMax,
      output_downgraded: effectiveMax !== null && effectiveMax < defaultMax,
      input_hit_credits_per_1m: pricing.input_hit_credits_per_1m,
      input_miss_credits_per_1m: pricing.input_miss_credits_per_1m,
      output_credits_per_1m: pricing.output_credits_per_1m,
      est_credits_hint: managedEstimateHint(pricing, defaultMax),
    };
  });
  return {
    signed_in: signedIn,
    ...(pending ? { status_pending: true } : {}),
    space_kind: spaceKind,
    owner_kind: ownerKind,
    active_track: activeTrack,
    selected_model_id: preferences.model_id,
    available_credits: available,
    reserved_credits: payload?.reserved_credits ?? null,
    monthly_used_credits: payload?.monthly_used_credits ?? null,
    monthly_request_count: payload?.monthly_request_count ?? null,
    cache_hit_ratio: payload?.cache_hit_ratio ?? null,
    plan_name: payload?.plan_name ?? null,
    period_ends_at: payload?.period_ends_at ?? null,
    billing_console_url: payload?.billing_console_url ?? null,
    unavailable_reason: unavailableReason,
    output_downgraded: models.some(model => model.output_downgraded),
    balance_insufficient: signedIn && balance !== null && balance === 0n,
    models,
  };
}

export function managedChoiceList(home: string, selectedModelId: ManagedModelId = DEFAULT_MANAGED_MODEL_ID): { provider_id: string; model_id: string; label: string; vision?: boolean; reasoning_effort: boolean }[] {
  const selected = managedModelRecord(home, selectedModelId);
  if (!selected) return [];
  // The one the person set as the default comes first: a list is started from its first.
  const others = MANAGED_MODEL_DEFINITIONS.filter(definition => definition.model_id !== selectedModelId);
  return [...MANAGED_MODEL_DEFINITIONS.filter(definition => definition.model_id === selectedModelId), ...others].flatMap(definition => {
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


/** Maximum extra attempts a managed call may make after the first one (never SDK-driven). */
export const MANAGED_MAX_EXTRA_RETRIES = 2;

const MANAGED_RETRY_MARK = Symbol.for("molis-work.managed-retry-client");

export interface ManagedRetryAttempt {
  readonly attempt: number;
  readonly willRetry: boolean;
  readonly status?: number;
  readonly code?: string;
}

export interface ManagedRetryOptions {
  readonly lease?: () => ReturnType<typeof managedAccountLease>;
  /** Base backoff delay between attempts; tests may pass 0. */
  readonly retryDelayMs?: number;
  readonly sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  /** Structured attempt observation only: never receives prompt, reply or credentials. */
  readonly onAttempt?: (attempt: ManagedRetryAttempt) => void;
}

export interface ManagedFailureFacts {
  readonly contentReceived: boolean;
  readonly aborted: boolean;
}

/** Why an attempt is a managed call: only the trusted managed credential reaches this wrapper. */
export function isManagedInferenceInput(input: { readonly credential_ref?: unknown } | null | undefined): boolean {
  return Boolean(input) && input!.credential_ref === MANAGED_CREDENTIAL_REF;
}

export function isManagedRetryClient(client: unknown): boolean {
  return Boolean(client && typeof client === "object" && (client as Record<symbol, unknown>)[MANAGED_RETRY_MARK] === true);
}

function errorRecord(error: unknown): Record<string, unknown> | undefined {
  return error && typeof error === "object" ? error as Record<string, unknown> : undefined;
}

function errorStatus(error: unknown): number | undefined {
  const record = errorRecord(error);
  const status = record?.status;
  return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}

function errorCode(error: unknown): string | undefined {
  const record = errorRecord(error);
  const gateway = errorRecord(record?.gateway);
  const gatewayCode = gateway?.code;
  if (typeof gatewayCode === "string" && gatewayCode) return gatewayCode;
  const code = record?.code;
  return typeof code === "string" && code ? code : undefined;
}

function explicitRetryable(error: unknown, depth = 0): boolean | undefined {
  if (!error || typeof error !== "object" || depth > 2) return undefined;
  const record = error as Record<string, unknown>;
  const gateway = errorRecord(record.gateway);
  if (gateway && typeof gateway.retryable === "boolean") return gateway.retryable;
  if (typeof record.retryable === "boolean") return record.retryable;
  const detail = errorRecord(record.error) ?? errorRecord(record.details);
  if (detail && typeof detail.retryable === "boolean") return detail.retryable;
  return record.cause === undefined ? undefined : explicitRetryable(record.cause, depth + 1);
}

const MANAGED_FEE_KEYS = ["settledCredits", "billedUnits", "chargedCredits", "fee", "feeUnits"] as const;

function feeFieldState(value: unknown): "zero" | "positive" | "unknown" {
  if (typeof value === "string") {
    if (!isManagedDecimalAmount(value)) return "unknown";
    return BigInt(value) === 0n ? "zero" : "positive";
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return "unknown";
    return value === 0 ? "zero" : "positive";
  }
  return "unknown";
}

/** Any fee evidence that is not an explicit zero blocks managed retry; unknown fee is not confirmed zero. */
function feeBlocksRetry(error: unknown): boolean {
  const record = errorRecord(error);
  if (!record) return false;
  for (const key of MANAGED_FEE_KEYS) {
    if (!(key in record)) continue;
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (feeFieldState(value) !== "zero") return true;
  }
  const details = errorRecord(record.details);
  return details ? feeBlocksRetry(details) : false;
}

function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const record = errorRecord(error);
  if (!record) return false;
  if (record.name === "AbortError" || record.code === "ABORT_ERR") return true;
  const cause = errorRecord(record.cause);
  return Boolean(cause && (cause.name === "AbortError" || cause.code === "ABORT_ERR"));
}

/**
 * Managed-only retry gate: only an explicit gateway `retryable:true`, no fee evidence other than explicit zero,
 * and no content received. Missing metadata or unknown result never retries; no HTTP status or error-name fallback.
 */
export function isManagedRetryableFailure(error: unknown, facts: ManagedFailureFacts): boolean {
  if (facts.aborted || facts.contentReceived) return false;
  if (error instanceof ActionError && !(error instanceof PrologueInferenceError && error.gateway)) return false;
  if (isAbortFailure(error)) return false;
  if (feeBlocksRetry(error)) return false;
  return explicitRetryable(error) === true;
}

/**
 * Managed retry control injected into the system agent runtime adapter. The retry decision and backoff stay owned here;
 * the adapter only executes attempts and reports bounded gateway metadata (never body or credentials).
 */
export function managedModelRetryControl(): ManagedModelRetryControl {
  return {
    maxExtraRetries: MANAGED_MAX_EXTRA_RETRIES,
    shouldRetry: failure => isManagedRetryableFailure(
      failure.gateway === undefined ? { status: failure.status } : { status: failure.status, gateway: failure.gateway },
      { contentReceived: failure.contentReceived, aborted: failure.aborted },
    ),
    retryDelayMs: attempt => 200 * attempt,
  };
}

function abortableWait(delayMs: number, signal?: AbortSignal, sleep?: ManagedRetryOptions["sleep"]): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (delayMs <= 0) return Promise.resolve();
  if (sleep) return sleep(delayMs, signal);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function progressTracker(input: PrologueTextInput, state: { contentReceived: boolean }): PrologueTextInput {
  const original = input.onProgress;
  return {
    ...input,
    onProgress: event => {
      const typed = event as { type?: string; text?: unknown };
      if (typed.type === "text-delta" && typeof typed.text === "string" && typed.text.length > 0) state.contentReceived = true;
      original?.(event);
    },
  };
}

export async function runManagedWithRetry<T>(
  input: PrologueTextInput,
  call: (input: PrologueTextInput) => Promise<T>,
  options?: ManagedRetryOptions,
): Promise<T> {
  if (!options || !isManagedInferenceInput(input)) return call(input);
  const signal = input.signal;
  const maxAttempts = 1 + MANAGED_MAX_EXTRA_RETRIES;
  const baseDelay = options.retryDelayMs ?? 200;
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    options.lease?.()?.assertCurrent();
    const state = { contentReceived: false };
    const attemptInput = progressTracker(input, state);
    try {
      const result = await call(attemptInput);
      options.onAttempt?.({ attempt, willRetry: false });
      return result;
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      const canRetry = attempt < maxAttempts && isManagedRetryableFailure(error, { contentReceived: state.contentReceived, aborted: false });
      const status = errorStatus(error);
      const code = errorCode(error);
      options.onAttempt?.({ attempt, willRetry: canRetry, ...(status === undefined ? {} : { status }), ...(code === undefined ? {} : { code }) });
      if (!canRetry) throw error;
      options.lease?.()?.assertCurrent();
      await abortableWait(baseDelay * attempt, signal, options.sleep);
    }
  }
}

export function markManagedRetryClient(client: PrologueInferenceClient): PrologueInferenceClient {
  return Object.defineProperty(client, MANAGED_RETRY_MARK, { value: true });
}

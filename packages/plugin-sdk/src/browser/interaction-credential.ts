/// <reference lib="dom" />

/**
 * Parent-issued, short-lived, single-use cross-frame interaction credentials (BLIND-22, C-05/C-08)
 * plus Web Storage and serialized directory prefix state helpers bundled into the zero-import
 * `@molis-ai/molis-work-plugin-sdk/browser` leaf.
 */
export const INTERACTION_CREDENTIAL_TTL_MS = 5_000;

/** Prefix for a single-use child claim token correlated with an in-flight authenticated `interaction-claim`. */
export const INTERACTION_CLAIM_PREFIX = "claim:";

export interface InteractionCredential {
  readonly token: string;
  readonly expiresAt: number;
  readonly claimId?: string;
}

export interface InteractionCredentialIssuerOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomToken?: () => string;
}

export interface InteractionCredentialIssuer {
  issue(options?: { readonly claimId?: string }): InteractionCredential;
  /** Bind a claim id onto an existing unbound active credential without extending its TTL or stockpiling. */
  bindClaim(claimId: string): InteractionCredential | null;
  consume(token: unknown): boolean;
  revokeAll(): void;
  hasActive(): boolean;
}

export interface InteractionCredentialWallet {
  receive(credential: InteractionCredential): void;
  /** Record a pending authenticated claim sent to the parent so same-tick actions correlate without FIFO races. */
  beginClaim(claimId: string, ttlMs?: number): void;
  take(): string | undefined;
  hasValid(): boolean;
  clear(): void;
}

function defaultInteractionToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function validClaimId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/** Parent-side issuer for one framed plugin view (holds at most one active single-use credential). */
export function createInteractionCredentialIssuer(options: InteractionCredentialIssuerOptions = {}): InteractionCredentialIssuer {
  const ttlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const randomToken = options.randomToken ?? defaultInteractionToken;
  let current: InteractionCredential | null = null;

  const prune = (): void => {
    if (current && now() > current.expiresAt) current = null;
  };

  return {
    issue(issueOptions?: { readonly claimId?: string }): InteractionCredential {
      const claimId = validClaimId(issueOptions?.claimId) ? issueOptions.claimId : undefined;
      const issued: InteractionCredential = {
        token: randomToken(),
        expiresAt: now() + ttlMs,
        ...(claimId !== undefined ? { claimId } : {}),
      };
      current = issued;
      return issued;
    },
    bindClaim(claimId: string): InteractionCredential | null {
      prune();
      if (!current || current.claimId !== undefined || !validClaimId(claimId)) return null;
      current = { token: current.token, expiresAt: current.expiresAt, claimId };
      return current;
    },
    consume(token: unknown): boolean {
      prune();
      if (typeof token !== "string" || !token || token.length > 128 + INTERACTION_CLAIM_PREFIX.length) return false;
      if (!current) return false;
      if (token.startsWith(INTERACTION_CLAIM_PREFIX)) {
        const claimId = token.slice(INTERACTION_CLAIM_PREFIX.length);
        if (!validClaimId(claimId) || current.claimId !== claimId) return false;
      } else {
        if (token.length > 128 || current.token !== token) return false;
      }
      const valid = now() <= current.expiresAt;
      current = null;
      return valid;
    },
    revokeAll(): void {
      current = null;
    },
    hasActive(): boolean {
      prune();
      return current !== null;
    },
  };
}

/** Child-side closed-over credential holder (never exposed to untrusted plugin scripts). */
export function createInteractionCredentialWallet(options: { readonly now?: () => number; readonly ttlMs?: number } = {}): InteractionCredentialWallet {
  const now = options.now ?? (() => Date.now());
  const defaultTtlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  let held: InteractionCredential | null = null;
  let pendingClaim: { readonly claimId: string; readonly expiresAt: number } | null = null;
  const consumedClaims = new Set<string>();

  const prune = (): void => {
    const t = now();
    if (held && t > held.expiresAt) held = null;
    if (pendingClaim && t > pendingClaim.expiresAt) pendingClaim = null;
  };

  return {
    receive(credential: InteractionCredential): void {
      if (!credential || typeof credential.token !== "string" || !credential.token || credential.token.length > 128
        || typeof credential.expiresAt !== "number" || !Number.isFinite(credential.expiresAt)) return;
      if (validClaimId(credential.claimId) && consumedClaims.delete(credential.claimId)) {
        // The parent can first send this token on focus, then bind the same token to the claim we already spent.
        if (held?.token === credential.token) held = null;
        return;
      }
      if (now() > credential.expiresAt) {
        held = null;
        return;
      }
      // The answer to an earlier press, arriving after a later one claimed: the parent has replaced it by now.
      if (pendingClaim && validClaimId(credential.claimId) && credential.claimId !== pendingClaim.claimId) return;
      if (validClaimId(credential.claimId) && pendingClaim?.claimId === credential.claimId) {
        pendingClaim = null;
      }
      held = {
        token: credential.token,
        expiresAt: credential.expiresAt,
        ...(validClaimId(credential.claimId) ? { claimId: credential.claimId } : {}),
      };
    },
    beginClaim(claimId: string, ttlMs = defaultTtlMs): void {
      if (!validClaimId(claimId)) return;
      pendingClaim = { claimId, expiresAt: now() + ttlMs };
    },
    take(): string | undefined {
      prune();
      const token = held?.token;
      held = null;
      if (pendingClaim) {
        const { claimId } = pendingClaim;
        pendingClaim = null;
        consumedClaims.add(claimId);
        if (consumedClaims.size > 16) {
          const oldest = consumedClaims.values().next().value;
          if (oldest !== undefined) consumedClaims.delete(oldest);
        }
        return token ?? INTERACTION_CLAIM_PREFIX + claimId;
      }
      return token;
    },
    hasValid(): boolean {
      prune();
      return held !== null || pendingClaim !== null;
    },
    clear(): void {
      held = null;
      pendingClaim = null;
    },
  };
}

/** Target storage for safe browser storage helpers (`"local"`, `"session"`, or a custom `Storage`). */
export type BrowserStorage = Storage | "local" | "session" | null;
function resolveBrowserStorage(storage: BrowserStorage = "local"): Storage | null {
  try {
    if (storage === "local") return typeof localStorage === "undefined" ? null : localStorage;
    if (storage === "session") return typeof sessionStorage === "undefined" ? null : sessionStorage;
    return storage;
  } catch { return null; }
}
/** Read a string from Web Storage, returning `null` when unavailable or blocked. */
export function readStoredText(key: string, storage: BrowserStorage = "local"): string | null {
  try { return resolveBrowserStorage(storage)?.getItem(key) ?? null; } catch { return null; }
}
/** Write or remove (`value === null`) a string in Web Storage; returns `false` when unavailable or full. */
export function writeStoredText(key: string, value: string | null, storage: BrowserStorage = "local"): boolean {
  try {
    const target = resolveBrowserStorage(storage);
    if (!target) return false;
    if (value === null) target.removeItem(key);
    else target.setItem(key, value);
    return true;
  } catch { return false; }
}
/** Read and JSON-parse a value from Web Storage, returning `fallback` when absent, blocked, or invalid JSON. */
export function readStoredJson<T>(key: string, fallback: T, storage: BrowserStorage = "local"): T {
  const raw = readStoredText(key, storage);
  if (raw === null) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
/** JSON-stringify and write a value to Web Storage; returns `false` when unavailable, full, or unserializable. */
export function writeStoredJson(key: string, value: unknown, storage: BrowserStorage = "local"): boolean {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? false : writeStoredText(key, serialized, storage);
  } catch { return false; }
}

/** Lexicographically compare two tuple keys using deterministic UTF-16 code unit order for strings. */
export function compareTupleKeys(left: readonly (string | number | null)[], right: readonly (string | number | null)[], descending = false): number {
  const sign = descending ? -1 : 1, length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const a = left[i]!, b = right[i]!;
    if (a === b) continue;
    if (a === null) return -1 * sign;
    if (b === null) return 1 * sign;
    return (typeof a === typeof b ? (a < b ? -1 : 1) : (typeof a < typeof b ? -1 : 1)) * sign;
  }
  return (left.length - right.length) * sign;
}

export interface DirectoryStateOptions<T, K = readonly [string, string]> {
  readonly pageSize: number;
  readonly idOf: (row: T) => string;
  readonly keyOf: (row: T) => K;
  readonly compare: (left: K, right: K) => number;
  readonly parseCursor?: (cursor: string) => K;
  readonly formatCursor?: (key: K) => string;
}
export interface DirectoryState<T> {
  records: T[]; depth: number; next: string | null;
  read(run: () => Promise<void>): Promise<void>;
  applyPage(page: { readonly items: readonly T[]; readonly next_cursor: string | null }, more: boolean): void;
  applyChanges(changes: ReadonlyMap<string, T | null>): void;
}
/** Serialized directory prefix state: merges paged loads and boundary-clipped incremental updates in order. */
export function createDirectoryState<T extends object, K = readonly [string, string]>(options: DirectoryStateOptions<T, K>): DirectoryState<T> {
  const { pageSize, idOf, keyOf, compare } = options;
  const parseCursor = options.parseCursor ?? ((cursor: string) => JSON.parse(cursor) as K);
  const formatCursor = options.formatCursor ?? ((key: K) => JSON.stringify(key));
  let pending = Promise.resolve();
  const state: DirectoryState<T> = {
    records: [], depth: pageSize, next: null,
    read(run) {
      const result = pending.then(run);
      pending = result.catch(() => {});
      return result;
    },
    applyPage(page, more) {
      if (more) {
        const byId = new Map(state.records.map(row => [idOf(row), row]));
        for (const row of page.items) byId.set(idOf(row), row);
        state.records = [...byId.values()].sort((a, b) => compare(keyOf(a), keyOf(b)));
        state.depth += pageSize;
      } else state.records = [...page.items];
      state.next = page.next_cursor;
    },
    applyChanges(changes) {
      const byId = new Map(state.records.map(row => [idOf(row), row]));
      const boundary = state.next === null ? null : parseCursor(state.next);
      for (const [id, row] of changes) {
        if (row && (!boundary || compare(keyOf(row), boundary) <= 0)) {
          const existing = byId.get(id);
          byId.set(id, existing ? { ...existing, ...row } : row);
        } else byId.delete(id);
      }
      state.records = [...byId.values()].sort((a, b) => compare(keyOf(a), keyOf(b)));
      if (state.records.length > state.depth) {
        state.records.length = state.depth;
        state.next = formatCursor(keyOf(state.records[state.depth - 1]!));
      }
    },
  };
  return state;
}

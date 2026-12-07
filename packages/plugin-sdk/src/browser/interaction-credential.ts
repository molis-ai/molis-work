/**
 * Parent-issued, short-lived, single-use cross-frame interaction credentials (BLIND-22, C-05/C-08).
 *
 * Only the trusted parent shell may mint credentials (upon observing a genuine trusted user gesture on a
 * visible, focused frame). Opaque `srcdoc` children hold received tokens in a closed-over wallet and
 * attach them once to privileged `MessagePort` requests; forged, expired, or replayed tokens are refused.
 */

export const INTERACTION_CREDENTIAL_TTL_MS = 5_000;

export interface InteractionCredential {
  readonly token: string;
  readonly expiresAt: number;
}

export interface InteractionCredentialIssuerOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomToken?: () => string;
}

export interface InteractionCredentialIssuer {
  issue(): InteractionCredential;
  consume(token: unknown): boolean;
  revokeAll(): void;
  hasActive(): boolean;
}

export interface InteractionCredentialWallet {
  receive(credential: InteractionCredential): void;
  take(): string | undefined;
  hasValid(): boolean;
  clear(): void;
}

function defaultRandomToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Parent-side issuer for one framed plugin view.
 * Holds at most one active single-use credential at a time so one user gesture never stockpiles
 * multiple privileged operations.
 */
export function createInteractionCredentialIssuer(options: InteractionCredentialIssuerOptions = {}): InteractionCredentialIssuer {
  const ttlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const randomToken = options.randomToken ?? defaultRandomToken;
  let current: InteractionCredential | null = null;

  const prune = (): void => {
    if (current && now() > current.expiresAt) current = null;
  };

  return {
    issue(): InteractionCredential {
      const issued: InteractionCredential = { token: randomToken(), expiresAt: now() + ttlMs };
      current = issued;
      return issued;
    },
    consume(token: unknown): boolean {
      prune();
      if (typeof token !== "string" || !token || token.length > 128) return false;
      if (!current || current.token !== token) return false;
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

/**
 * Child-side closed-over credential holder (never exposed to untrusted plugin scripts).
 */
export function createInteractionCredentialWallet(options: { readonly now?: () => number } = {}): InteractionCredentialWallet {
  const now = options.now ?? (() => Date.now());
  let held: InteractionCredential | null = null;

  const prune = (): void => {
    if (held && now() > held.expiresAt) held = null;
  };

  return {
    receive(credential: InteractionCredential): void {
      if (!credential || typeof credential.token !== "string" || !credential.token || credential.token.length > 128
        || typeof credential.expiresAt !== "number" || !Number.isFinite(credential.expiresAt)) return;
      if (now() > credential.expiresAt) {
        held = null;
        return;
      }
      held = { token: credential.token, expiresAt: credential.expiresAt };
    },
    take(): string | undefined {
      prune();
      if (!held) return undefined;
      const token = held.token;
      held = null;
      return token;
    },
    hasValid(): boolean {
      prune();
      return held !== null;
    },
    clear(): void {
      held = null;
    },
  };
}

import type {
  AccountCallControl,
  AccountEnvelope,
  AccountEnvironmentConfig,
  AccountOperationInput,
  AccountView,
  SessionView,
  UserView,
} from "@molis-ai/molis-work-contracts/services/account";
import {
  accountFail,
  accountOperation,
  buildAccountHeaders,
  checkAccountControl,
  isRecord,
  prepareOperation,
  sendOperation,
} from "./client.js";
import { validateNamed } from "./upstream/validate.js";

/** Host owns the encrypted atomic storage; this service owns the record format. */
export interface AccountSessionStorage {
  read(): unknown | null;
  write(record: unknown): void;
}
export interface AccountSessionManagerPorts {
  readonly storage: AccountSessionStorage;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
  readonly tokenTimeoutMs?: number;
}
export interface AccountLoginAttempt {
  readonly id: string;
  readonly signal: AbortSignal;
  assertCurrent(): void;
}
export type AccountLogoutScope = "CURRENT_LOGIN" | "ALL_MOLIS_PRODUCTS";
export interface AccountLogoutResult {
  readonly localCleared: true;
  readonly remoteRevocation: "CONFIRMED" | "UNCONFIRMED";
}
export interface AccountAuthenticationSession {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  invoke(
    operationId: string,
    input: AccountOperationInput,
    control: AccountCallControl,
    proof?: { reference: string; value: string },
  ): Promise<AccountEnvelope>;
}
export interface AccountSessionManager {
  /** Trusted Host transport only; never exposed by browser, actions, plugins or MCP. */
  accessToken(control: AccountCallControl, rejectedToken?: string): Promise<string>;
  authentication(control: AccountCallControl): Promise<AccountAuthenticationSession>;
  readSession(control: AccountCallControl): Promise<AccountView>;
  /** Whose login this computer holds or last held (signed in, offline or expired), read locally with no call; null when nobody signed in or after logout. */
  localOwner(): UserView | null;
  invoke(operationId: string, input: AccountOperationInput, control: AccountCallControl): Promise<AccountEnvelope>;
  activity(input: unknown, control: AccountCallControl): Promise<SessionView>;
  logout(scope: AccountLogoutScope, idempotencyKey: string, control: AccountCallControl): Promise<AccountLogoutResult>;
  beginLogin(control: AccountCallControl): AccountLoginAttempt;
  completeLogin(attempt: AccountLoginAttempt, tokenSet: unknown, control: AccountCallControl): Promise<AccountView>;
  cancelLogin(attempt: AccountLoginAttempt): void;
  close(): Promise<void>;
}

/** Private protocol material: never exported through contracts or a browser response. */
export interface SessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: "Bearer";
  readonly accessExpiresAt: string;
  readonly session: SessionView;
}
export interface LogoutReceipt {
  readonly scope: AccountLogoutScope;
  readonly keyDigest: string;
  readonly remoteRevocation: AccountLogoutResult["remoteRevocation"];
}
interface SavedBase {
  readonly version: 1;
  readonly binding: string;
  readonly epoch: number;
}
export type ActiveAccount = SavedBase & {
  readonly state: "ACTIVE";
  readonly tokens: SessionTokens;
  readonly user: UserView;
};
export type SavedAccount =
  | ActiveAccount
  | (SavedBase & { readonly state: "REFRESHING"; readonly user: UserView; readonly session: SessionView })
  | (SavedBase & { readonly state: "OFFLINE"; readonly user: UserView })
  /** The login ended. At its own end time the person stays (`user`): this computer's space remains theirs (C-11) until another login
   * replaces it. Ended earlier (revoked on another device, account disabled, signed out everywhere) the person leaves: no `user`. */
  | (SavedBase & { readonly state: "EXPIRED"; readonly user?: UserView })
  | (SavedBase & { readonly state: "EMPTY"; readonly receipt?: LogoutReceipt });
type SavedContents = SavedAccount extends infer T ? (T extends SavedAccount ? Omit<T, keyof SavedBase> : never) : never;

const exact = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).every((key) => fields.includes(key));

export const isSessionExpired = (session: SessionView, now: number): boolean =>
  Math.min(Date.parse(session.idleExpiresAt), Date.parse(session.absoluteExpiresAt)) <= now;

export function validSession(config: AccountEnvironmentConfig, value: unknown): value is SessionView {
  return (
    validateNamed("SessionView", value) &&
    isRecord(value) &&
    value.clientId === config.clientId &&
    value.applicationId === config.applicationId &&
    Date.parse(String(value.authenticatedAt)) <= Date.parse(String(value.lastActiveAt)) &&
    Date.parse(String(value.lastActiveAt)) < Date.parse(String(value.idleExpiresAt)) &&
    Date.parse(String(value.authenticatedAt)) < Date.parse(String(value.absoluteExpiresAt))
  );
}

export function validUser(config: AccountEnvironmentConfig, value: unknown): value is UserView {
  return validateNamed("UserView", value) && isRecord(value) && value.issuer === config.authOrigin;
}

export function sessionTokens(config: AccountEnvironmentConfig, value: unknown): SessionTokens {
  if (
    !validateNamed("TokenSet", value) ||
    !isRecord(value) ||
    !validSession(config, value.session) ||
    Date.parse(String(value.accessExpiresAt)) >
      Math.min(Date.parse(value.session.idleExpiresAt), Date.parse(value.session.absoluteExpiresAt))
  ) {
    throw accountFail.upstream("Account tokens do not match this Host");
  }
  return {
    accessToken: String(value.accessToken),
    refreshToken: String(value.refreshToken),
    tokenType: "Bearer",
    accessExpiresAt: String(value.accessExpiresAt),
    session: structuredClone(value.session),
  };
}

function isSaved(config: AccountEnvironmentConfig, binding: string, raw: unknown): raw is SavedAccount {
  const base = ["version", "binding", "epoch", "state"];
  if (
    !isRecord(raw) ||
    raw.version !== 1 ||
    raw.binding !== binding ||
    !Number.isSafeInteger(raw.epoch) ||
    Number(raw.epoch) < 0
  ) {
    throw accountFail.unavailable("Account session storage is invalid", { reason: "credential_store" });
  }
  if (raw.state === "EMPTY") {
    return (
      exact(raw, [...base, "receipt"]) &&
      (raw.receipt === undefined ||
        (isRecord(raw.receipt) &&
          exact(raw.receipt, ["scope", "keyDigest", "remoteRevocation"]) &&
          ["CURRENT_LOGIN", "ALL_MOLIS_PRODUCTS"].includes(String(raw.receipt.scope)) &&
          typeof raw.receipt.keyDigest === "string" &&
          /^[a-f0-9]{64}$/u.test(raw.receipt.keyDigest) &&
          ["CONFIRMED", "UNCONFIRMED"].includes(String(raw.receipt.remoteRevocation))))
    );
  }
  if (raw.state === "EXPIRED") {
    return raw.user === undefined ? exact(raw, base) : exact(raw, [...base, "user"]) && validUser(config, raw.user);
  }
  if (raw.state === "OFFLINE") return exact(raw, [...base, "user"]) && validUser(config, raw.user);
  if (raw.state === "REFRESHING") {
    return exact(raw, [...base, "user", "session"]) && validUser(config, raw.user) && validSession(config, raw.session);
  }
  if (raw.state === "ACTIVE") {
    try {
      sessionTokens(config, raw.tokens);
      return exact(raw, [...base, "tokens", "user"]) && validUser(config, raw.user);
    } catch {
      return false;
    }
  }
  return false;
}

/** The only persistent record owner. Host's exclusive Home lease makes writes single-owner. */
export function createSessionState(config: AccountEnvironmentConfig, storage: AccountSessionStorage) {
  const binding = JSON.stringify([
    config.environmentId,
    config.authOrigin,
    config.applicationId,
    config.clientId,
    config.productOrigin,
  ]);
  let saved: SavedAccount | undefined;
  let loaded = false;
  const state = {
    epoch: 0,
    closed: false,
    controller: new AbortController(),
    assertOpen(): void {
      if (state.closed) throw accountFail.cancelled("Account Host is closing");
    },
    assertEpoch(expected: number): void {
      state.assertOpen();
      if (expected !== state.epoch) throw accountFail.changed();
    },
    load(): SavedAccount {
      state.assertOpen();
      if (!loaded) {
        let raw: unknown;
        try {
          raw = storage.read();
        } catch {
          throw accountFail.storeUnavailable("Account session storage is unavailable");
        }
        if (raw === null) saved = { version: 1, binding, epoch: 0, state: "EMPTY" };
        else if (isSaved(config, binding, raw)) saved = structuredClone(raw);
        else throw accountFail.unavailable("Account session storage is invalid", { reason: "credential_store" });
        state.epoch = saved.epoch;
        loaded = true;
      }
      return saved!;
    },
    write(contents: SavedContents): SavedAccount {
      state.assertOpen();
      const record = { version: 1 as const, binding, epoch: state.epoch, ...contents } as SavedAccount;
      try {
        storage.write(structuredClone(record));
      } catch {
        throw accountFail.storeUnavailable("Account session storage could not be saved");
      }
      saved = record;
      loaded = true;
      return record;
    },
    invalidate(): void {
      if (!Number.isSafeInteger(state.epoch + 1))
        throw accountFail.unavailable("Account session generation is exhausted");
      state.epoch += 1;
      state.controller.abort();
      state.controller = new AbortController();
    },
    close(): void {
      state.invalidate();
      state.closed = true;
      state.controller.abort();
    },
  };
  return state;
}

export type AccountSessionState = ReturnType<typeof createSessionState>;

export interface AccountRefreshJob {
  readonly base: ActiveAccount;
  readonly participants: Set<AccountCallControl>;
  readonly controller: AbortController;
  produced?: SessionTokens;
  promise?: Promise<void>;
  hasActiveParticipant(): boolean;
  assertParticipant(): void;
  wait(control: AccountCallControl): Promise<void>;
}

export async function raceWithControl<T>(
  participants: Set<AccountCallControl>,
  promise: Promise<T>,
  control: AccountCallControl,
  onLeave?: () => void,
): Promise<T> {
  checkAccountControl(control);
  participants.add(control);
  let stop: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    stop = () => {
      participants.delete(control);
      onLeave?.();
      reject(accountFail.cancelled());
    };
    control.signal?.addEventListener("abort", stop, { once: true });
  });
  try {
    const result = await Promise.race([promise, cancelled]);
    checkAccountControl(control);
    return result;
  } finally {
    participants.delete(control);
    if (stop) control.signal?.removeEventListener("abort", stop);
    onLeave?.();
  }
}

/** One Host-owned rotation; each waiter retains its own authority and cancellation. */
export function createRefreshJob(base: ActiveAccount): AccountRefreshJob {
  const participants = new Set<AccountCallControl>();
  const controller = new AbortController();
  const hasActiveParticipant = (): boolean => {
    for (const participant of participants) {
      try {
        checkAccountControl(participant);
        return true;
      } catch {
        /* Another original participant may still be authorized. */
      }
    }
    return false;
  };
  const checkAbort = (): void => {
    if (!hasActiveParticipant()) controller.abort();
  };
  const job: AccountRefreshJob = {
    base,
    participants,
    controller,
    hasActiveParticipant,
    assertParticipant(): void {
      if (!hasActiveParticipant()) throw accountFail.cancelled("Account refresh has no active request");
    },
    wait: (control) => raceWithControl(participants, job.promise!, control, checkAbort),
  };
  return job;
}

type PrivateAccountOperation = "exchangeToken" | "getMe" | "logoutCurrent" | "logoutAll";

/** Separate from mutable current credentials: bootstrap and revocation must not borrow a later login. */
export async function privateAccountRequest(
  config: AccountEnvironmentConfig,
  fetcher: typeof fetch,
  id: PrivateAccountOperation,
  input: AccountOperationInput,
  signal: AbortSignal,
  accessToken?: string,
  timeoutMs?: number,
): Promise<AccountEnvelope> {
  if (signal.aborted) throw accountFail.cancelled();
  const operation = accountOperation(id);
  const prepared = prepareOperation(config, operation, input);
  if (prepared.requiresSession && !accessToken) throw accountFail.loginRequired();
  if (accessToken && isRecord(input.body) && "refreshProof" in input.body) {
    throw accountFail.invalid("Conflicting account credentials");
  }
  const headers = buildAccountHeaders(config, input, accessToken);
  return sendOperation(
    fetcher,
    prepared.url,
    operation,
    {
      method: operation.method,
      headers,
      signal,
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    },
    timeoutMs,
  );
}

export async function identifyAccountTokens(
  config: AccountEnvironmentConfig,
  fetcher: typeof fetch,
  input: unknown,
  signal: AbortSignal,
  timeoutMs?: number,
): Promise<{ tokens: SessionTokens; user: UserView; capabilities: readonly string[] }> {
  const tokens = sessionTokens(config, input);
  const result = await privateAccountRequest(config, fetcher, "getMe", {}, signal, tokens.accessToken, timeoutMs);
  const value = result.data;
  if (
    !isRecord(value) ||
    !validUser(config, value.user) ||
    !validSession(config, value.session) ||
    value.session.loginSessionId !== tokens.session.loginSessionId ||
    value.session.authenticatedAt !== tokens.session.authenticatedAt ||
    value.session.absoluteExpiresAt !== tokens.session.absoluteExpiresAt ||
    !Array.isArray(value.platformCapabilities)
  ) {
    throw accountFail.forbidden("Account identity does not match the issued session");
  }
  return { tokens: { ...tokens, session: value.session }, user: value.user, capabilities: value.platformCapabilities };
}

export function sameLogin(left: SessionView, right: SessionView): boolean {
  return (
    left.loginSessionId === right.loginSessionId &&
    left.applicationId === right.applicationId &&
    left.clientId === right.clientId &&
    left.authenticatedAt === right.authenticatedAt &&
    left.absoluteExpiresAt === right.absoluteExpiresAt
  );
}

/** Activity does not advance the revocation revision; lastActiveAt orders responses within that revision. */
export function latestAccountSession(current: SessionView, incoming: SessionView): SessionView {
  return incoming.sessionRevision > current.sessionRevision ||
    (incoming.sessionRevision === current.sessionRevision &&
      Date.parse(incoming.lastActiveAt) > Date.parse(current.lastActiveAt))
    ? incoming
    : current;
}

import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountCallControl, AccountEnvironmentConfig, AccountView, LoginCapabilities, UserView } from "@molis-ai/molis-work-contracts/services/account";
import {
  accountErrors, createAccountAuthentication, createAccountSessionManager, parseAccountEnvironment,
  type AccountSessionManager,
} from "@molis-ai/molis-work-service-account";
import { assertSecretStoreWritable, createLazyFileSecretStore, personalStorageSpace, type SecretStore } from "@molis-ai/molis-work-storage";
import { configuredAccountEnvironment, localAccountGeneration } from "./active-release-profile.js";
import { resolveConfiguredHome } from "./product-home.js";
import { connectionClosed, pageOwnRequest, type WebSessionConnection } from "@molis-ai/molis-work-host-base";

/**
 * Where the account's credentials are kept, and the question asked before anything is sent: can `security/secrets.json` take this login's
 * write. A login whose credentials could not be kept does not start a transaction or spend an authorization code.
 */
export interface AccountSecrets extends Pick<SecretStore, "get" | "put" | "delete"> { assertWritable(): void }

/** The vault of the Home the store is opened on, asked as its own writes ask it (`assertSecretStoreWritable`). */
export function fileAccountSecrets(): AccountSecrets {
  const home = resolveConfiguredHome();
  const store = createLazyFileSecretStore(home);
  return { get: ref => store.get(ref), put: (ref, value) => store.put(ref, value), delete: ref => store.delete(ref), assertWritable: () => { assertSecretStoreWritable(home); store.backend(); } };
}

export type PersonalCloudConfig = AccountEnvironmentConfig;
/**
 * The one Host projection of the contract user used by the page status and by every account lease. The Home account
 * API returns the same `UserView` through `AccountView`; this projection must never hold a second user record.
 */
export type PersonalIdentity = Readonly<Pick<UserView, "userId" | "displayName" | "email"> & { applicationId: string }>;
export function personalIdentity(user: Pick<UserView, "userId" | "displayName" | "email">, applicationId: string): PersonalIdentity {
  return { userId: user.userId, displayName: user.displayName, email: user.email ?? null, applicationId };
}
export interface PersonalAccountLease {
  readonly userId: string; readonly applicationId: string; readonly authOrigin: string; readonly signal: AbortSignal;
  assertCurrent(): void;
  accessToken(rejectedToken?: string): Promise<string>;
}
export function personalCloudConfig(env?: NodeJS.ProcessEnv): PersonalCloudConfig | null {
  const configuration = configuredAccountEnvironment(env);
  return configuration ? parseAccountEnvironment(configuration) : null;
}

type Authentication = ReturnType<typeof createAccountAuthentication>;
interface SessionOwner { manager: AccountSessionManager; authentication: Authentication; record: unknown | null; persistent: boolean }

/** "The same person" is the same personal space: the key the Host picks it by (space-web-server: issuer, application, user; no team). */
const spaceOfPerson = (person: Pick<PersonalAccountLease, "authOrigin" | "applicationId" | "userId">): string =>
  personalStorageSpace(person.authOrigin, person.applicationId, person.userId).spaceId;
const spaceOfUser = (config: PersonalCloudConfig, user: Pick<UserView, "userId">): string =>
  spaceOfPerson({ authOrigin: config.authOrigin, applicationId: config.applicationId, userId: user.userId });
const retireOwner = (closing: Set<Promise<void>>, owner: SessionOwner): void => {
  const pending = owner.manager.close();
  closing.add(pending);
  void pending.finally(() => closing.delete(pending)).catch(() => undefined);
};
const authControl = (assertCurrent: () => void): AccountCallControl => ({ assertCurrent });
const assertAuthVaultWritable = (secrets: AccountSecrets, onError: () => void): void => {
  try { secrets.assertWritable(); } catch (error) { onError(); throw error; }
};

/** The installation owns one active Auth session. A replacement has no Home authority until explicitly adopted. */
export class PersonalAuth {
  private cached?: { value: LoginCapabilities; until: number };
  private loading?: Promise<LoginCapabilities>;

  cachedCapabilities() {
    return this.cached && this.cached.until > this.now() ? this.cached.value : undefined;
  }

  async capabilities(): Promise<LoginCapabilities> {
    this.assertCurrent();
    const hit = this.cachedCapabilities();
    if (hit) return hit;
    if (!this.loading) {
      this.loading = this.active.authentication.capabilities(authControl(() => this.assertCurrent())).then(data => {
        this.assertCurrent();
        const value = Object.freeze({ methods: Object.freeze([...(data as LoginCapabilities).methods]) });
        // An empty list is kept no more than a failure is: the next read asks again.
        if (value.methods.length) this.cached = { value, until: this.now() + 300_000 };
        return value;
      }).finally(() => { this.loading = undefined; });
    }
    return this.loading;
  }

  private epoch = 0;
  private controller = new AbortController();
  private pending: string | null = null;
  private expires = 0;
  private user: PersonalIdentity | null = null;
  private closed = false;
  private offline = false;
  private expiredLogin = false;
  private cloud = new AbortController();
  private closing = new Set<Promise<void>>();
  private active: SessionOwner;
  private candidate: SessionOwner | undefined;
  private readonly key: string;
  readonly sessions: AccountSessionManager;

  constructor(readonly config: PersonalCloudConfig, private readonly secrets: AccountSecrets, private readonly http: typeof fetch = fetch, private readonly now = () => Date.now()) {
    const generation = localAccountGeneration();
    const scope = generation ? { config, generation } : config;
    this.key = `molis.installation.account:${sha256Json(scope)}`;
    this.active = this.owner(true);
    // Home borrows this stable port, while its original installation lease fences every operation.
    this.sessions = new Proxy(this.active.manager, {
      get: (_target, key) => {
        const value = Reflect.get(this.active.manager, key);
        return typeof value === "function" ? value.bind(this.active.manager) : value;
      },
    });
  }

  private owner(persistent: boolean): SessionOwner {
    const owner = {} as SessionOwner;
    owner.persistent = persistent;
    owner.record = null;
    owner.manager = createAccountSessionManager(this.config, {
      fetch: this.http, now: this.now, storage: {
        read: () => { if (!owner.persistent) return owner.record; const raw = this.secrets.get(this.key); return raw ? JSON.parse(raw) : null; },
        write: value => {
          if (owner.persistent) { this.assertCurrent(); this.secrets.put(this.key, JSON.stringify(value)); this.accept(value); }
          owner.record = value;
        },
      },
    });
    owner.authentication = createAccountAuthentication(this.config, owner.manager, this.http, { now: this.now });
    return owner;
  }

  async drained(): Promise<void> { await Promise.allSettled([...this.closing]); }

  private accept(value: unknown, replaceLogin = false): void {
    const record = value as { state?: string; user?: Pick<UserView, "userId" | "displayName" | "email"> } | null;
    const next = record?.user ? personalIdentity(record.user, this.config.applicationId) : null;
    // An expired login keeps its person (BLIND-10): the same identity, epoch and lease, so their space stays open and only the cloud stops.
    const expired = record?.state === "EXPIRED" && !!next;
    if (expired && !this.expiredLogin) this.cloud.abort();
    if (!expired && this.cloud.signal.aborted) this.cloud = new AbortController();
    this.expiredLogin = expired;
    if (replaceLogin || (next?.userId ?? null) !== (this.user?.userId ?? null)) {
      this.epoch++; this.controller.abort(); this.controller = new AbortController();
    }
    this.user = next;
  }

  assertCurrent(): void { if (this.closed) throw new Error("ACCOUNT_HOST_CLOSED"); }
  get authentication(): Authentication { assertAuthVaultWritable(this.secrets, () => this.cancelLogin()); return this.candidate?.authentication ?? this.active.authentication; }
  offlineCached(): boolean { return this.offline; }
  /** The login ended (refused or past its time) while its person still owns this computer's space: cloud work waits for a new login. */
  expired(): boolean { return this.expiredLogin; }
  /** Aborts when the current login expires; cloud work (sync) listens to it, the local space does not. A new login gives a fresh one. */
  cloudSignal(): AbortSignal { return this.cloud.signal; }
  identity(): PersonalIdentity | null { return this.user; }
  accountGeneration(): number { return this.epoch; }

  accountLease(): PersonalAccountLease {
    const identity = this.user;
    if (!identity) throw new Error("LOGIN_REQUIRED");
    const epoch = this.epoch, signal = this.controller.signal;
    const assertCurrent = () => { if (signal.aborted || epoch !== this.epoch) throw new ActionError("space.changed", "REPLICA_ACCOUNT_MISMATCH", { kind: "conflict", text_key: "common.error.account-changed" }); };
    return {
      ...identity, authOrigin: this.config.authOrigin, signal, assertCurrent,
      accessToken: async rejectedToken => {
        assertCurrent();
        const token = await this.sessions.accessToken({ signal, assertCurrent }, rejectedToken);
        assertCurrent();
        return token;
      },
    };
  }

  async currentIdentity(): Promise<PersonalIdentity | null> {
    const owner = this.active, view = await owner.manager.readSession(authControl(() => this.assertCurrent()));
    if (owner !== this.active) throw new ActionError("space.changed", "REPLICA_ACCOUNT_MISMATCH", { kind: "conflict", text_key: "common.error.account-changed" });
    this.offline = view.state === "OFFLINE_CACHED";
    this.accept(view.state === "EXPIRED" ? { state: "EXPIRED", user: owner.manager.localOwner() } : view.state === "AUTHENTICATED" || view.state === "OFFLINE_CACHED" ? { user: view.user } : null);
    return this.user;
  }

  async accessToken(): Promise<string> { return this.sessions.accessToken(authControl(() => this.assertCurrent())); }
  callbackState(): string | null { this.loginPending(); return this.pending; }
  loginPending(): boolean { if (this.pending && this.expires <= this.now()) this.cancelLogin(); return this.pending !== null; }

  async begin(redirect: string, _desktop = false, _force = false): Promise<string> {
    this.assertCurrent(); assertAuthVaultWritable(this.secrets, () => this.cancelLogin()); if (this.user || this.sessions.localOwner()) await this.currentIdentity();
    const url = new URL(redirect);
    if (url.origin !== this.config.productOrigin || url.pathname !== "/account/callback" || url.search || url.hash) throw new Error("INVALID_LOGIN_CALLBACK");
    this.cancelLogin(); this.candidate = this.owner(false); this.pending = randomBytes(32).toString("base64url"); this.expires = this.now() + 600000;
    return `${this.config.productOrigin}/?accountLogin=${encodeURIComponent(this.pending)}`;
  }

  /** Candidate tokens are validated by the account session owner before the installation receives them. */
  async adoptLogin(attachOnly: boolean, verified?: AccountView): Promise<AccountView> {
    assertAuthVaultWritable(this.secrets, () => this.cancelLogin());
    const candidate = this.candidate, nonce = this.pending;
    if (!candidate || !nonce || !this.loginPending()) throw new Error("INVALID_LOGIN_CALLBACK");
    const check = () => { this.assertCurrent(); if (this.candidate !== candidate || this.pending !== nonce || !this.loginPending()) throw new Error("LOGIN_CANCELLED"); };
    const view = verified ?? await candidate.manager.readSession({ assertCurrent: check }); check();
    const saved = candidate.record as { state?: string; user?: UserView; tokens?: { session?: { loginSessionId: string } } } | null;
    if (view.state !== "AUTHENTICATED" || saved?.state !== "ACTIVE" || saved.user?.userId !== view.user.userId ||
        saved.tokens?.session?.loginSessionId !== view.session.loginSessionId) {
      throw accountErrors.forbidden("Login candidate mismatch", { key: "common.error.forbidden" });
    }
    // The same person signing in again after their login expired takes the login back here; anyone else stays a browser check.
    const renewing = this.expiredLogin && !!this.user && spaceOfUser(this.config, view.user) === spaceOfUser(this.config, this.user);
    if (attachOnly && !renewing) {
      try {
        const lease = this.accountLease();
        // Said in the login window: this computer's space stays with its own person; changing who is signed in is 切换账号.
        if (spaceOfUser(this.config, view.user) !== spaceOfPerson(lease)) throw accountErrors.forbidden("Browser verification belongs to another account", { key: "workbench.personal-account.another-account-signed-in" });
        lease.assertCurrent();
      } finally { await candidate.manager.logout("CURRENT_LOGIN", randomBytes(24).toString("hex"), { assertCurrent: check }); }
      check(); candidate.authentication.close(); await candidate.manager.close(); check(); this.candidate = undefined; return this.sessions.readSession(authControl(() => this.assertCurrent()));
    }
    const previous = this.active;
    // Persist first. Failure leaves A authoritative and the candidate isolated.
    this.secrets.put(this.key, JSON.stringify(candidate.record)); check();
    previous.persistent = false; candidate.persistent = true; this.active = candidate; this.candidate = undefined;
    this.accept({ user: view.user }, !renewing); previous.authentication.close();
    await previous.manager.logout("CURRENT_LOGIN", randomBytes(24).toString("hex"), authControl(() => this.assertCurrent())).catch(() => undefined);
    retireOwner(this.closing, previous);
    return view;
  }

  cancel(state: string): void { if (state !== this.pending) throw new Error("INVALID_LOGIN_CALLBACK"); this.cancelLogin(); }
  cancelLogin(): void {
    this.pending = null; const candidate = this.candidate; this.candidate = undefined;
    candidate?.authentication.close(); if (candidate) retireOwner(this.closing, candidate);
  }
  finishLogin(): void { this.pending = null; }
  async logout(scope: "CURRENT_LOGIN" | "ALL_MOLIS_PRODUCTS" = "CURRENT_LOGIN"): Promise<boolean> {
    this.cancelLogin(); this.active.authentication.close();
    const result = await this.sessions.logout(scope, randomBytes(24).toString("hex"), authControl(() => this.assertCurrent()));
    return result.remoteRevocation === "CONFIRMED";
  }
  suspend(): void { this.cached = undefined; this.cancelLogin(); this.closed = true; this.controller.abort(); this.active.authentication.close(); retireOwner(this.closing, this.active); }
  async safeView(control: AccountCallControl): Promise<AccountView> { return this.sessions.readSession(control); }
}

export interface AccountNavigation { id: string; returnTo: string; complete: boolean; expires: number }
export interface WebAccountSession {
  id: string; auth: PersonalAuth; expires: number; navigation: AccountNavigation | null; space: "local" | "account"; generation: number; authenticated: boolean; lease?: PersonalAccountLease;
  /** Open page connections (an event stream, a WebSocket) the guard let through: while one is open the session does not expire. */
  live: number;
}
export const WEB_ACCOUNT_COOKIE = "molis-work-session";
/** How long an account page session lives without being used: each request that finds it current moves its end to now + TTL (the user's choice, 2026-12-02). */
const SESSION_TTL = 8 * 60 * 60 * 1000;

/** Local web-host sessions. No OS credential access, no tokens in cookies or on disk.
 * Process restart intentionally signs web clients out. Not a distributed cloud store.
 */
export class PersonalWebSessions {
  private sessions = new Map<string, WebAccountSession>();
  private expiryTimers = new Map<WebAccountSession, NodeJS.Timeout>();
  constructor(private now = () => Date.now()) {}

  private sweep(): void {
    for (const session of this.sessions.values()) if (session.live === 0 && session.expires <= this.now()) this.remove(session);
  }

  /** Reads the cookie's session and never renews it: the Host's own and repeated checks (sync, attachments, sweeps) are not use. */
  get(cookie: string | undefined): WebAccountSession | null {
    this.sweep();
    const values = cookie?.split(";").map(part => part.trim()).filter(part => part.startsWith(WEB_ACCOUNT_COOKIE + "=")) ?? [];
    if (values.length !== 1) return null;
    const session = this.sessions.get(values[0]!.slice(WEB_ACCOUNT_COOKIE.length + 1));
    if (!session) return null;
    if (session.generation !== session.auth.accountGeneration()) { this.remove(session); return null; }
    try { session.lease?.assertCurrent(); }
    catch { this.remove(session); return null; }
    return session;
  }

  /** Use moves the session's end to now + TTL. Called once per request, after the common HTTP guard let it through, and only for
   * the page's own request (see pageOwnRequest). Only a session that passes every check of `get` is renewed: one of another account
   * generation or with a lease no longer current is removed, and renewing never stands in for the lease's own refresh with Auth. */
  renew(cookie: string | undefined, use: IncomingMessage, connection?: WebSessionConnection): void {
    if (!pageOwnRequest(use)) return;
    const session = this.get(cookie);
    if (!session) return;
    session.expires = this.now() + SESSION_TTL;
    // A page still connected is in use: its 8 idle hours start when its last connection closes (the user's choice, 2026-12-02).
    // A removed session (logout, switch, a lease no longer current) is not brought back by its connections closing.
    if (!connection || connectionClosed(connection)) return;
    session.live++;
    connection.once("close", () => {
      session.live--;
      if (session.live === 0 && this.sessions.get(session.id) === session) session.expires = Math.max(session.expires, this.now() + SESSION_TTL);
    });
  }

  /** The timer is only a sweep: when it fires it reads the session's end, which use may have moved, and waits again or removes it. */
  private expireAt(session: WebAccountSession, delay: number): void {
    const timer = setTimeout(() => {
      if (this.sessions.get(session.id) !== session) return;
      const left = session.expires - this.now();
      if (session.live > 0) this.expireAt(session, SESSION_TTL); else if (left > 0) this.expireAt(session, left); else this.remove(session);
    }, delay);
    timer.unref(); this.expiryTimers.set(session, timer);
  }

  adopt(auth: PersonalAuth, authenticated = true): WebAccountSession {
    this.sweep();
    if (this.sessions.size >= 256) throw new Error("WEB_SESSION_CAPACITY");
    const session: WebAccountSession = {
      id: randomBytes(32).toString("base64url"), auth, expires: this.now() + SESSION_TTL, navigation: null,
      space: authenticated && auth.identity() ? "account" : "local", authenticated, generation: auth.accountGeneration(), live: 0,
      ...(authenticated && auth.identity() ? { lease: auth.accountLease() } : {}),
    };
    this.sessions.set(session.id, session);
    this.expireAt(session, SESSION_TTL);
    return session;
  }

  remove(session: WebAccountSession): void { clearTimeout(this.expiryTimers.get(session)); this.expiryTimers.delete(session); this.sessions.delete(session.id); session.navigation = null; }
  close(): void { for (const session of this.sessions.values()) this.remove(session); }
  cookie(session: WebAccountSession | null, secure: boolean): string {
    // A session's cookie lasts the browser's session: the Host's idle end is the only one. Signing out still clears it (Max-Age=0).
    return `${WEB_ACCOUNT_COOKIE}=${session?.id ?? ""}; Path=/; HttpOnly; SameSite=Lax${session ? "" : "; Max-Age=0"}${secure ? "; Secure" : ""}`;
  }
}

// Rust reads this owner-only file and sends a header to the fixed local host.
// Never put this capability in a browser cookie, page script, HTML or URL.
export const NATIVE_SESSION_FILE = "config/native-session-token";
export const NATIVE_SESSION_HEADER = "x-molis-work-native-session";

export function createPersonalNativeSession(homeDirectory: string) {
  const file = path.join(homeDirectory, NATIVE_SESSION_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const token = readPersonalNativeSession(homeDirectory);
  const expected = Buffer.from(token);
  return (request: IncomingMessage): boolean => {
    const value = request.headers[NATIVE_SESSION_HEADER];
    if (typeof value !== "string") return false;
    const supplied = Buffer.from(value);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  };
}

/** Read the existing OS capability; a forwarding client never creates a native identity. */
export function readPersonalNativeSession(homeDirectory: string): string {
  const file = path.join(homeDirectory, NATIVE_SESSION_FILE);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let token: string;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 128 || (process.platform !== "win32" &&
      ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) {
      throw new Error("NATIVE_SESSION_FILE_UNSAFE");
    }
    token = fs.readFileSync(fd, "utf8").trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("NATIVE_SESSION_FILE_INVALID");
  } finally { fs.closeSync(fd); }
  return token;
}

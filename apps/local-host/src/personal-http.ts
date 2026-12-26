import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountCallControl, AccountView } from "@molis-ai/molis-work-contracts/services/account";
import { readErrorWord, WEB_PAGE_SESSION_HEADER, webPageToken, type CommonErrorKey, type WebSessionConnection } from "@molis-ai/molis-work-host-base";
import { accountErrors } from "@molis-ai/molis-work-service-account";
import { AccountRefreshPages, handleAccountHttp, type AccountHostBinding } from "./account-host.js";
import { describeAccountConfigState } from "./active-release-profile.js";
import {
  fileAccountSecrets, PersonalAuth, personalCloudConfig, PersonalWebSessions, WEB_ACCOUNT_COOKIE,
  type AccountNavigation, type PersonalAccountLease, type WebAccountSession,
} from "./personal-auth.js";
import { TeamAccessRevoked } from "./team-spaces.js";
import { requestHost, respondLocalWebRefusal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

/** The account protocol uses 401 to ask for sign-in. Other refusals use their ordinary status. */
export function personalSignInRequired(response: ServerResponse, text_key: CommonErrorKey = "common.error.account-session-expired") {
  respondLocalWebRefusal({ respond: (_, body) => writeLocalJson(response, 401, body) },
    new ActionError("actions.unauthenticated", "Personal session unavailable", { text_key }));
}

/** The account owner's existing page cohort over HTTP; owns only its open event responses. */
export function createPersonalPageHttp(refreshPages: AccountRefreshPages) {
  const streams = new Set<ServerResponse>();
  function handle(request: IncomingMessage, response: ServerResponse, url: URL, service: PersonalAuth | null, authenticated: boolean): boolean {
    if (url.pathname !== "/api/personal/prepare" && url.pathname !== "/api/personal/events") return false;
    const revoked = () => { response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }); response.end("data: " + JSON.stringify({ type: "revoked", preparation: null }) + "\n\n"); };
    if (!service?.identity() || !authenticated) { if (request.method === "GET" && url.pathname === "/api/personal/events") revoked(); else personalSignInRequired(response); return true; }
    const lease = service.accountLease(), page = url.searchParams.get("page") ?? "", id = url.searchParams.get("id") ?? "";
    if (request.method === "GET" && url.pathname === "/api/personal/events") {
      try { refreshPages.connection(page, lease, url.searchParams.get("binding") ?? ""); }
      catch { revoked(); return true; }
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      const send = (event: unknown) => { if (!response.writableEnded) response.write("data: " + JSON.stringify(event) + "\n\n"); if (event && typeof event === "object" && "type" in event && event.type === "revoked") response.end(); };
      streams.add(response); const unsubscribe = refreshPages.subscribe(page, send);
      const heartbeat = setInterval(() => send({ type: "heartbeat" }), 10_000); heartbeat.unref();
      response.once("close", () => { clearInterval(heartbeat); streams.delete(response); unsubscribe(); }); return true;
    }
    if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
    const action = url.searchParams.get("action");
    let preparation;
    if (action === "start") {
      const intent = url.searchParams.get("intent");
      if (intent !== "switch" && intent !== "logout") { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account preparation request", { text_key: "common.error.invalid" })); return true; }
      preparation = refreshPages.start(page, lease, intent);
    } else if (action === "ack") preparation = refreshPages.acknowledge(page, lease, id);
    else if (action === "cancel") refreshPages.cancel(page, lease, id);
    else if (action === "rest") refreshPages.rest(page, lease);
    else if (action === "leave") refreshPages.leave(page, lease);
    else { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account preparation request", { text_key: "common.error.invalid" })); return true; }
    sendLocalWebJson(response, 200, preparation ?? { ready: false, preparation: null }); return true;
  }
  return Object.assign(handle, { close() { for (const stream of streams) stream.end(); streams.clear(); } });
}

interface InstallationLogin {
  auth: PersonalAuth;
  nonce: string;
  native: boolean;
  attachOnly: boolean;
  expires: number;
  complete: boolean;
  assertCurrent(): void;
  completeLogin(response: ServerResponse, verified: AccountView | undefined, opening: () => void): Promise<AccountView>;
  fail(): void;
  accepts(request: IncomingMessage): boolean;
}

/** Installation login uses the same credential protocol as Home. It has no business-action authority. */
export function createPersonalAccountProtocol(current: () => InstallationLogin | null) {
  let completion: { nonce: string; handle: string; account: AccountView } | undefined;
  const progress = new EventTarget();
  const owns = (request: IncomingMessage, url: URL) => {
    const login = current();
    if (!login || login.expires <= Date.now() || !login.accepts(request)) return false;
    if (url.pathname === "/account/callback") {
      const host = requestHost(request);
      if (!host) return false;
      const callback = new URL(url.pathname + url.search, `http://${host}`);
      return login.auth.authentication.matchesCallback(callback, request.headers.origin);
    }
    return url.pathname.startsWith("/api/account/") && request.headers["x-molis-account-login"] === login.nonce;
  };
  return {
    owns,
    entry(url: URL) { const login = current(); return !!login && !login.complete && login.expires > Date.now() && url.pathname === "/" && url.searchParams.get("accountLogin") === login.nonce; },
    async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
      const pending = current();
      if (pending && !pending.complete && pending.expires <= Date.now() && pending.accepts(request) &&
          request.headers["x-molis-account-login"] === pending.nonce) {
        sendLocalWebJson(response, 403, { code: "TRANSACTION_EXPIRED", error: readErrorWord("common.error.account-page-expired") });
        return true;
      }
      if (!owns(request, url)) throw accountErrors.forbidden("Installation login is not current", { key: "common.error.account-page-expired" });
      const login = current()!;
      if (login.complete && request.method !== "GET") throw accountErrors.forbidden("Installation login is already complete", { key: "common.error.account-page-expired" });
      const check = () => {
        try { login.auth.assertCurrent(); login.assertCurrent(); } catch { throw accountErrors.cancelled("Installation login ended", { key: "common.error.cancelled" }); }
        if (login.expires <= Date.now()) throw accountErrors.cancelled("Installation login expired", { key: "common.error.account-session-expired" });
      };
      const run: AccountHostBinding["run"] = async (origin, signal, operation) => {
        check(); if (origin !== login.auth.config.productOrigin) throw accountErrors.forbidden("Account product origin mismatch", { key: "common.error.forbidden" });
        const control: AccountCallControl = { signal, authority: check, assertCurrent: () => { check(); if (signal.aborted) throw accountErrors.cancelled("Installation login cancelled", { key: "common.error.cancelled" }); } };
        try { const result = await operation(login.auth.sessions, control); control.assertCurrent(); return result; }
        catch (error) { if (error instanceof Error && "code" in error && error.code === "account.forbidden") throw error; control.assertCurrent(); throw error; }
      };
      if (request.method === "GET" && url.pathname === "/api/account/auth/login/opening") {
        check();
        const finish = () => {
          response.off("close", finish);
          clearTimeout(timeout);
          progress.removeEventListener(login.nonce, finish);
          if (!response.destroyed) {
            const attempt = current();
            sendLocalWebJson(response, 200, { data: { opening: attempt?.nonce === login.nonce && attempt.complete } });
          }
        };
        const timeout = setTimeout(finish, Math.min(60_000, login.expires - Date.now()));
        response.once("close", finish);
        progress.addEventListener(login.nonce, finish, { once: true });
        if (login.complete) finish();
        return true;
      }
      const binding: AccountHostBinding = {
        home: "installation", configuration: JSON.stringify(login.auth.config), storage: undefined, fetch: undefined, assertAccountCurrent: check,
        session: () => login.auth.sessions, run, matchesNativeCallback: (callback, origin) => login.native && login.auth.authentication.matchesNativeCallback(callback, origin),
        read: (origin, signal) => run(origin, signal, async (manager, control) => (login.complete ? manager.readSession(control) : { state: "ANONYMOUS" })),
        manage: async () => { throw accountErrors.forbidden("Complete installation login before managing the account", { key: "workbench.personal.error.finish-login" }); },
        authenticate: (origin, signal, operation) => run(origin, signal, async (_manager, control) => {
          const owner = login.auth.authentication;
          const adopt = async (verified?: AccountView) => {
            control.assertCurrent();
            try {
              const account = await login.completeLogin(response, verified, () => progress.dispatchEvent(new Event(login.nonce)));
              control.assertCurrent();
              return account;
            } catch (error) { login.fail(); throw error; }
          };
          const auth = {
            ...owner,
            callback: (callback: URL, origin: string | undefined, guard: AccountCallControl) =>
              owner.callback(callback, origin, guard, async (verified, handle) => {
                const account = await adopt(verified);
                completion = { nonce: login.nonce, handle, account };
                return account;
              }),
            async get(handle: string, guard: AccountCallControl, wait?: boolean) {
              const done = () => completion?.nonce === login.nonce && completion.handle === handle
                ? { handle, status: "CONSUMED", nextStep: "NONE", expiresAt: new Date(login.expires).toISOString(), account: completion.account } : undefined;
              guard.assertCurrent();
              return done() ?? await owner.get(handle, guard, wait).catch(error => {
                guard.assertCurrent();
                const view = done();
                if (view) return view;
                throw error;
              });
            },
          };
          let result: unknown = await operation(auth, control);
          const reply = result as { account?: AccountView };
          if (request.method === "POST" && !login.complete && reply?.account) result = { account: await adopt(reply.account) };
          return result as Awaited<ReturnType<typeof operation>>;
        }),
      };
      return handleAccountHttp(request, response, url, binding, () => login.native);
    },
  };
}

/** Only real local work surfaces can be resumed; never redirect to a caller's origin. */
export function personalReturnPath(raw: string | null): string {
  const fallback = "/";
  if (!raw || raw.length > 4096 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\r\n]/.test(raw)) return fallback;
  const path = raw.split(/[?#]/u, 1)[0]!;
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.startsWith("//") || decoded.includes("\\") || decoded.includes("%")) return fallback;
  } catch { return fallback; }
  const url = new URL(raw, "http://local.invalid");
  if (url.origin !== "http://local.invalid" || !(/^\/$|^\/projects(?:\/|$)|^\/settings(?:\/|$)|^\/onboarding$/.test(url.pathname))) return fallback;
  return url.pathname + url.search + url.hash;
}

interface NativeTicket { auth: PersonalAuth; lease: PersonalAccountLease; expires: number }

/** Configuration and credential access stay with the account HTTP owner; callers cache the successful Auth. */
function loadPersonalAuth(): { auth: PersonalAuth | null; errorKey: CommonErrorKey | "" } {
  let config;
  try { config = personalCloudConfig(); }
  catch { return { auth: null, errorKey: "common.error.account-config-incomplete" }; }
  try { return { auth: config ? new PersonalAuth(config, fileAccountSecrets()) : null, errorKey: "" }; }
  catch { return { auth: null, errorKey: "common.error.account-credential-store" }; }
}

/** Ticket use is single shot, including a refused attempt; it never borrows a later account lease. */
function consumeNativeTicket(tickets: Map<string, NativeTicket>, auth: PersonalAuth | null, key: string): PersonalAuth | null {
  const ticket = tickets.get(key); tickets.delete(key);
  try { ticket?.lease.assertCurrent(); } catch { return null; }
  return ticket && ticket.expires >= Date.now() && ticket.auth === auth && auth?.identity() ? auth : null;
}

function issueNativeTicket(tickets: Map<string, NativeTicket>, service: PersonalAuth): string | undefined {
  for (const [key, value] of tickets) if (value.expires < Date.now()) tickets.delete(key);
  if (tickets.size >= 32) return undefined;
  const ticket = randomBytes(32).toString("base64url");
  tickets.set(ticket, { auth: service, lease: service.accountLease(), expires: Date.now() + 30000 });
  return ticket;
}

/** Native WebView attachment owns the existing cached web session and its one-shot tickets, never Auth identity. */
function createNativeWebAttachment(webSessions: PersonalWebSessions) {
  let current: WebAccountSession | null = null;
  const tickets = new Map<string, NativeTicket>();
  const session = (service: PersonalAuth) => {
    if (!current || !webSessions.get(webSessions.cookie(current, false))) current = webSessions.adopt(service);
    return current;
  };
  return {
    session,
    owns(candidate: WebAccountSession | null) { return candidate !== null && candidate === current; },
    issue: (service: PersonalAuth) => issueNativeTicket(tickets, service),
    clear() { tickets.clear(); },
    handle(request: IncomingMessage, response: ServerResponse, url: URL, origin: string, auth: PersonalAuth | null): boolean {
      if (request.method !== "POST" || url.pathname !== "/api/personal/native-attach") return false;
      const service = consumeNativeTicket(tickets, auth, url.searchParams.get("ticket") ?? "");
      if (!service) { personalSignInRequired(response); return true; }
      response.setHeader("Set-Cookie", webSessions.cookie(session(service), origin.startsWith("https:")));
      sendLocalWebJson(response, 200, { attached: true }); return true;
    },
  };
}

/** A browser status request retains its original lease even if its shared session object is rotated during an await. */
function browserStatusFence(desktop: boolean, session: WebAccountSession | null, response: ServerResponse, configured: boolean) {
  const authenticated = !desktop && !!session?.authenticated, lease = session?.lease, expires = session?.expires ?? 0;
  return () => {
    if (!authenticated) return true;
    try { if (lease && expires > Date.now()) { lease.assertCurrent(); return true; } } catch { /* The request's original browser lease was revoked. */ }
    sendLocalWebJson(response, 200, { configured, identity: null, accountChanged: true, ready: false, switching: false }); return false;
  };
}

function respondAnonymousPersonalStatus(response: ServerResponse, cookie: string | undefined, accountGeneration: number | undefined): void {
  const configState = describeAccountConfigState();
  sendLocalWebJson(response, 200, {
    configured: configState.configured, identity: null,
    accountChanged: cookie?.split(";").some(part => part.trim().startsWith(WEB_ACCOUNT_COOKIE + "=")) ?? false,
    accountGeneration, ready: false, switching: false,
    ...(!configState.configured ? {
      configReason: configState.reason,
      configHint: configState.reason === "missing_env"
        ? readErrorWord("common.error.account-config-missing-env")
        : readErrorWord("common.error.account-config-invalid-env"),
    } : {}),
  });
}

export type SpaceTarget = { kind: "local" | "personal" } | { kind: "team"; teamId: string };

interface PersonalAccountEnvironment {
  ready(retry?: boolean): Promise<void>;
  loginDelivered?(): void;
  status(): { localSpace?: boolean; ready: boolean; switching: boolean; error?: string; viewScope?: string; teamSpace?: boolean };
  refreshTeam?(lease: ReturnType<PersonalAuth["accountLease"]>): Promise<void>;
  selectSpace?(lease: ReturnType<PersonalAuth["accountLease"]>, target: SpaceTarget, assertPrepared: () => void): Promise<void>;
}

async function respondPersonalStatus({ desktop, session, response, service, setupErrorKey, url, refreshPages, environment, nativeAttachment, navigation }: {
  desktop: boolean; session: WebAccountSession | null; response: ServerResponse; service: PersonalAuth | null; setupErrorKey: CommonErrorKey | ""; url: URL;
  refreshPages: AccountRefreshPages; environment?: PersonalAccountEnvironment; nativeAttachment: ReturnType<typeof createNativeWebAttachment>;
  navigation: AccountNavigation | null;
}): Promise<void> {
  const statusCurrent = browserStatusFence(desktop, session, response, !!service);
  const proof = response.req.headers[WEB_PAGE_SESSION_HEADER];
  if (desktop && setupErrorKey) { sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account setup failed", { text_key: setupErrorKey })); return; }
  let generation = service?.accountGeneration(); const restoring = desktop && !service?.identity();
  let offline = false;
  let identity: ReturnType<PersonalAuth["identity"]> = null;
  try {
    identity = !desktop && !session?.authenticated ? null : await service?.currentIdentity() ?? null;
    offline = !!identity && !!service?.offlineCached(); if (restoring) generation = service?.accountGeneration();
  } catch {
    offline = true;
    identity = desktop || session?.authenticated ? service?.identity() ?? null : null;
  }
  if (!statusCurrent()) return;
  const lease = identity && service ? service.accountLease() : null;
  if (lease && (generation !== service?.accountGeneration() || proof !== undefined && webPageToken(response.req) !== proof)) {
    sendLocalWebJson(response, 200, { configured: !!service, identity: null, accountChanged: true, ready: false, switching: false });
    return;
  }
  const page = url.searchParams.get("page");
  const pageBinding = lease && page ? refreshPages.register(page, lease) : undefined;
  if (lease) try { await environment?.ready(); await environment?.refreshTeam?.(lease); } catch { /* The environment status retains the cleanup or initialization failure. */ }
  if (!statusCurrent()) return;
  if (lease && (lease.signal.aborted || generation !== service?.accountGeneration())) {
    sendLocalWebJson(response, 200, { configured: !!service, identity: null, accountChanged: true, ready: false, switching: false }); return;
  }
  const { localSpace, ...status }: ReturnType<PersonalAccountEnvironment["status"]> = lease ? (environment?.status() ?? { ready: true, switching: false }) : { ready: false, switching: false };
  // The native lease already proves this local account. A failed upstream check must not strand its WebView with a stale cookie.
  const nativeSession = desktop && lease && service && status.ready ? nativeAttachment.session(service) : null;
  const browserSessionTicket = nativeSession && service ? nativeAttachment.issue(service) : undefined;
  const completed = !offline && status.ready && !!navigation?.complete && navigation.expires > Date.now() && url.searchParams.get("attempt") === navigation.id;
  sendLocalWebJson(response, 200, {
    configured: !!service, identity, ...(offline ? { offline: true } : {}), ...(identity && service?.expired() ? { expired: true } : {}),
    ...(pageBinding ? { pageBinding } : {}), accountGeneration: service?.accountGeneration(), loginPending: service?.loginPending() ?? false,
    preparation: lease ? refreshPages.snapshot(lease) : null, ...status,
    space: lease && !localSpace ? "account" : "local",
    ...(browserSessionTicket ? { browserSessionTicket } : {}),
    ...(completed ? { loginCompleted: true, returnTo: navigation!.returnTo } : {}),
  });
}

/** Anonymous entry owns Cookie creation; a refused competitor cannot overwrite the pending owner. */
async function openAnonymousSession(load: () => PersonalAuth | null, sessions: PersonalWebSessions, pending: () => AccountNavigation | null, response: ServerResponse, origin: string, current: () => boolean): Promise<WebAccountSession | null> {
  try {
    const shared = load(); if (!shared) throw new Error("LOGIN_REQUIRED");
    const navigation = pending();
    const occupied = () => shared.loginPending() || (!!pending() && !pending()!.complete && pending()!.expires > Date.now());
    // Admission retains the original page/attempt across upstream identity reads.
    if (occupied()) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" })); return null; }
    await shared.currentIdentity();
    if (!current()) { sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Account page no longer current", { text_key: "common.error.account-page-expired" })); return null; }
    if (occupied() || navigation !== pending()) {
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" })); return null;
    }
    const session = sessions.adopt(shared, false);
    response.setHeader("Set-Cookie", sessions.cookie(session, origin.startsWith("https:"))); return session;
  } catch { sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account service unavailable", { text_key: "common.error.account-service-unavailable" })); return null; }
}

interface PendingLoginState {
  auth: PersonalAuth | null;
  setupErrorKey: CommonErrorKey | "";
  desktopNavigation: AccountNavigation | null;
  pendingNavigation: AccountNavigation | null;
  pendingNative: boolean;
  pendingAttachOnly: boolean;
  pendingLocal: boolean;
  localOwner?: AbortSignal;
  adoptingLocal?: { generation: number };
  loginNonce: string | null;
  pendingBrowser: WebAccountSession | null;
}

function clearPendingLogin(state: PendingLoginState): void {
  state.pendingNavigation = null;
  state.pendingBrowser = null;
  state.loginNonce = null;
}

function buildInstallationLogin(state: PendingLoginState, webSessions: PersonalWebSessions, environment?: PersonalAccountEnvironment): InstallationLogin | null {
  const service = state.auth, navigation = state.pendingNavigation, nonce = state.loginNonce;
  if (!service || !navigation || !nonce) return null;
  return {
    auth: service, nonce, native: state.pendingNative, attachOnly: state.pendingAttachOnly, expires: navigation.expires, complete: navigation.complete,
    accepts(request: IncomingMessage) { return state.pendingNative || webSessions.get(request.headers.cookie) === state.pendingBrowser; },
    assertCurrent() { if (state.auth !== service || state.pendingNavigation !== navigation || state.loginNonce !== nonce || (!navigation.complete && !service.loginPending())) throw new Error("LOGIN_CANCELLED"); },
    fail() {
      if (!navigation.complete && state.pendingNavigation === navigation) {
        service.cancelLogin();
        clearPendingLogin(state);
      }
    },
    async completeLogin(response: ServerResponse, verified: AccountView | undefined, opening: () => void) {
      // adoptLogin verified the candidate AUTHENTICATED view and persisted it. A later confirmation read can
      // fail for network reasons that must not turn this committed login back into "not signed in"; the next
      // status request recovers the identity and the page navigation continues.
      const generation = service.accountGeneration(), expired = service.expired();
      const entering = state.pendingLocal && !state.pendingAttachOnly ? { generation } : undefined;
      state.adoptingLocal = entering;
      let account: AccountView;
      try {
        account = await service.adoptLogin(state.pendingAttachOnly, verified);
        if (state.pendingNavigation !== navigation || state.loginNonce !== nonce) throw new Error("LOGIN_CANCELLED");
        if (entering && service.accountGeneration() !== generation) state.localOwner = service.accountLease().signal;
      } finally {
        if (state.adoptingLocal === entering) state.adoptingLocal = undefined;
      }
      navigation.complete = true;
      opening();
      // The same person took their expired login back from their own signed-in page: same person, same pages, so that page keeps
      // its session and nothing reloads (BLIND-10). Every other completion gets a fresh page session.
      const renewedInPlace = expired && !service.expired() && service.accountGeneration() === generation && !!state.pendingBrowser?.authenticated;
      if (!state.pendingNative && !renewedInPlace) {
        const session = webSessions.adopt(service); session.navigation = navigation;
        if (state.pendingBrowser) webSessions.remove(state.pendingBrowser);
        state.pendingBrowser = session;
        response.setHeader("Set-Cookie", webSessions.cookie(session, service.config.productOrigin.startsWith("https:")));
      }
      // Anonymous auto-entry must not replace this attempt while its final account read or response is still pending.
      let deliveredOnce = false;
      const delivered = () => { if (!deliveredOnce && state.pendingNavigation === navigation) { deliveredOnce = true; if (service.accountGeneration() !== generation) environment?.loginDelivered?.(); service.finishLogin(); } };
      response.once("finish", delivered); response.once("close", delivered);
      await environment?.ready(true);
      return account;
    },
  };
}

async function handlePersonalSpaceSwitch(
  url: URL, response: ServerResponse, service: PersonalAuth, desktop: boolean, session: WebAccountSession | null,
  refreshPages: AccountRefreshPages, environment?: PersonalAccountEnvironment,
): Promise<boolean> {
  const kind = url.searchParams.get("kind");
  if (url.searchParams.getAll("kind").length !== 1 || (kind !== "local" && kind !== "personal" && kind !== "team") || (kind !== "team" && url.searchParams.has("teamId"))) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid space selection", { text_key: "common.error.invalid" })); return true; }
  if (!service.identity() || (!desktop && !session?.authenticated)) { personalSignInRequired(response); return true; }
  const status = environment?.status();
  if (kind === "team" || status?.teamSpace || (kind === "local") !== !!status?.localSpace || url.searchParams.has("preparation")) {
    const teamIds = url.searchParams.getAll("teamId"), teamId = teamIds[0];
    if (!environment?.selectSpace || (kind === "team" && (teamIds.length !== 1 || !/^[a-z0-9][a-z0-9._:-]{0,159}$/iu.test(teamId!)))) {
      sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account request", { text_key: "common.error.invalid" })); return true;
    }
    const page = url.searchParams.get("page") ?? "", preparation = url.searchParams.get("preparation") ?? "", lease = service.accountLease();
    refreshPages.requirePrepared(page, lease, preparation, "switch");
    try {
      await environment.selectSpace(lease, kind === "team" ? { kind, teamId: teamId! } : { kind }, () => {
        lease.assertCurrent();
        if (refreshPages.snapshot(lease)?.id !== preparation) throw new Error("SPACE_SWITCH_CANCELLED");
      });
    } catch (error) {
      if (!lease.signal.aborted && refreshPages.snapshot(lease)?.id === preparation) refreshPages.cancel(page, lease, preparation);
      if (error instanceof TeamAccessRevoked) {
        respondLocalWebRefusal({ respond: (_, body) => writeLocalJson(response, 403, { ...body, code: error.code }) },
          new ActionError("actions.forbidden", "Team access revoked", { text_key: "common.error.account-changed" })); return true;
      }
      throw error;
    }
    refreshPages.revokeSpace(lease);
  } else await environment?.ready(true);
  sendLocalWebJson(response, 200, { redirectTo: "/" }); return true;
}

const PERSONAL_ROUTES = ["/api/personal/status", "/api/personal/login", "/api/personal/switch", "/api/personal/logout", "/api/personal/space", "/api/personal/native-attach", "/api/personal/login-cancel", "/api/personal/prepare", "/api/personal/events"];

/** Construct lazily in the server's Home scope; no credentials/configuration means no network. */
export function createPersonalAccountHttp(isNativeRequest: (request: IncomingMessage) => boolean = () => false, environment?: PersonalAccountEnvironment) {
  const state: PendingLoginState = { auth: null, setupErrorKey: "", desktopNavigation: null, pendingNavigation: null, pendingNative: false, pendingAttachOnly: false, pendingLocal: false, loginNonce: null, pendingBrowser: null };
  const webSessions = new PersonalWebSessions();
  const refreshPages = new AccountRefreshPages(30_000, () => state.auth?.cancelLogin());
  const pageHttp = createPersonalPageHttp(refreshPages);
  const nativeAttachment = createNativeWebAttachment(webSessions);
  function getAuth(): PersonalAuth | null {
    if (state.auth) return state.auth;
    const loaded = loadPersonalAuth(); state.setupErrorKey = loaded.errorKey; return state.auth = loaded.auth;
  }
  const protocol = createPersonalAccountProtocol(() => buildInstallationLogin(state, webSessions, environment));
  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, origin: string): Promise<boolean> {
    const desktop = isNativeRequest(request), home = personalReturnPath(url.searchParams.get("returnTo"));
    if (request.method === "GET" && url.pathname === "/") return false;
    // The personal route owns only these names; the installation callback is handled by the account protocol.
    if (!PERSONAL_ROUTES.includes(url.pathname)) return false;
    response.setHeader("Cache-Control", "no-store"); response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("X-Frame-Options", "DENY");
    if (nativeAttachment.handle(request, response, url, origin, state.auth)) return true;
    let session = desktop ? null : webSessions.get(request.headers.cookie);
    if (request.method === "GET" && url.pathname === "/api/personal/status" && !desktop && !session) {
      respondAnonymousPersonalStatus(response, request.headers.cookie, state.auth?.accountGeneration()); return true;
    }
    let config; try { config = personalCloudConfig(); } catch { /* Session cleanup is best effort; no authenticated response is returned. */ }
    const configured = !!config, startingLogin = request.method === "POST" && ["/api/personal/login", "/api/personal/switch"].includes(url.pathname);
    if (request.method === "GET" && url.pathname === "/api/personal/login" && url.searchParams.get("entry") === "1") {
      const owner = getAuth();
      if (!owner) {
        sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account unavailable", { text_key: state.setupErrorKey || "common.error.account-not-ready" }));
        return true;
      }
      sendLocalWebJson(response, 200, await owner.capabilities());
      return true;
    }
    if (startingLogin && (!config || config.productOrigin !== origin)) {
      // Refuse before opening credentials or allocating an anonymous session. The callback stays pinned.
      sendLocalWebRefusal(response, config
        ? new ActionError("actions.service_unavailable", "Login callback origin mismatch", { text_key: "common.error.account-callback-origin", text_args: { port: new URL(config.productOrigin).port || "80" } })
        : new ActionError("actions.service_unavailable", "Account configuration unavailable", { text_key: config === null ? "common.error.account-config-missing-env" : "common.error.account-config-invalid-env" }));
      return true;
    }
    if (!desktop && !session && startingLogin) {
      session = await openAnonymousSession(getAuth, webSessions, () => state.pendingNavigation, response, origin, () => request.headers[WEB_PAGE_SESSION_HEADER] === undefined || webPageToken(request) === request.headers[WEB_PAGE_SESSION_HEADER]);
      if (!session) return true;
    }
    const service = desktop ? getAuth() : session?.auth ?? null;
    let navigation = desktop ? state.desktopNavigation : session?.navigation ?? null;
    try {
      if (request.method === "GET" && url.pathname === "/api/personal/status") {
        await respondPersonalStatus({ desktop, session, response, service, setupErrorKey: state.setupErrorKey, url, refreshPages, environment, nativeAttachment, navigation }); return true;
      }
      if (request.method === "GET" && url.pathname === "/api/personal/events") return pageHttp(request, response, url, service, desktop || !!session?.authenticated);
      if (!service) {
        const key = desktop && state.setupErrorKey ? state.setupErrorKey : "common.error.account-session-expired";
        if (configured) personalSignInRequired(response, key);
        else sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account service not configured", { text_key: key }));
        return true;
      }
      if (!desktop && !session?.authenticated && !["/api/personal/login", "/api/personal/switch", "/api/personal/login-cancel"].includes(url.pathname)) { personalSignInRequired(response); return true; }
      if (request.method === "POST" && url.pathname === "/api/personal/login-cancel") {
        if (!navigation || navigation.complete || navigation.id !== url.searchParams.get("attempt") || (navigation !== state.pendingNavigation && (state.pendingNavigation !== null || service.loginPending()))) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Login attempt no longer current", { text_key: "common.error.account-page-expired" })); return true; }
        service.cancelLogin(); clearPendingLogin(state);
        if (service.identity() && (desktop || session?.authenticated)) { const lease = service.accountLease(), preparation = refreshPages.snapshot(lease); if (preparation) refreshPages.cancel(preparation.ownerPageId, lease, preparation.id); }
        sendLocalWebJson(response, 200, { cancelled: true }); return true;
      }
      if (pageHttp(request, response, url, service, desktop || !!session?.authenticated)) return true;
      if (request.method === "POST" && url.pathname === "/api/personal/space") return await handlePersonalSpaceSwitch(url, response, service, desktop, session, refreshPages, environment);
      if (startingLogin) {
        const fromForm = url.pathname === "/api/personal/login" && url.searchParams.get("entry") === "1";
        const local = url.pathname === "/api/personal/switch" && !!environment?.status().localSpace;
        if (fromForm && state.pendingNavigation && !state.pendingNavigation.complete && state.pendingNavigation.expires > Date.now()) {
          // The form's next try names its attempt and starts anew. A form that was reloaded or reopened no longer knows it: the browser
          // (or desktop shell) that made the attempt gets the same one back below (WUA-29). Nobody else's attempt is touched.
          const named = request.headers["x-molis-account-login"];
          if (!state.loginNonce || named !== undefined && named !== state.loginNonce ||
              navigation !== state.pendingNavigation || state.pendingNative !== desktop || (!desktop && session !== state.pendingBrowser)) {
            sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" }));
            return true;
          }
          if (named !== undefined) service.cancelLogin();
        }
        // Reopening an anonymous entry resumes only its own installation attempt; it never replaces a different browser's login.
        if (url.pathname === "/api/personal/login" && service.loginPending() && navigation === state.pendingNavigation && navigation && !navigation.complete && navigation.expires > Date.now() && state.loginNonce && state.pendingNative === desktop && (desktop ? !service.identity() : session === state.pendingBrowser && !session?.authenticated)) {
          const resume = new URL("/", origin); resume.searchParams.set("accountLogin", state.loginNonce);
          sendLocalWebJson(response, 200, { loginUrl: resume.href, loginAttempt: navigation.id }); return true;
        }
        if (service.loginPending() || (!desktop && !session?.authenticated && !!service.identity() && refreshPages.snapshot(service.accountLease()))) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" })); return true; }
        // Signing in again after the login expired only takes the same person's login back (BLIND-10): nothing changes hands, so no
        // page prepares, and another account is refused at the callback. Changing who is signed in stays with 切换账号.
        const renew = url.pathname === "/api/personal/login" && (desktop || !!session?.authenticated) && service.expired();
        if (!renew && service.identity() && (desktop || session?.authenticated)) refreshPages.requirePrepared(url.searchParams.get("page") ?? "", service.accountLease(), url.searchParams.get("preparation") ?? "", "switch");
        const attempt = { id: randomUUID(), returnTo: home, complete: false, expires: Date.now() + 600000 };
        state.pendingNavigation = attempt; navigation = attempt; if (session) session.navigation = attempt; else state.desktopNavigation = attempt;
        // A candidate has no Home authority until verification and the installation handoff both succeed.
        state.loginNonce = null; state.pendingNative = desktop; state.pendingLocal = local; state.pendingAttachOnly = renew || (!desktop && !session?.authenticated && !!service.identity()); state.pendingBrowser = session;
        const loginUrl = await service.begin(`${origin}/account/callback`, desktop, url.pathname === "/api/personal/switch");
        state.loginNonce = service.callbackState();
        sendLocalWebJson(response, 200, { loginUrl, loginAttempt: attempt.id }); return true;
      }
      if (request.method === "POST" && url.pathname === "/api/personal/logout") {
        refreshPages.requirePrepared(url.searchParams.get("page") ?? "", service.accountLease(), url.searchParams.get("preparation") ?? "", "logout");
        navigation = null; if (desktop) state.desktopNavigation = null;
        const scope = url.searchParams.get("scope") ?? "CURRENT_LOGIN";
        if (scope !== "CURRENT_LOGIN" && scope !== "ALL_MOLIS_PRODUCTS") { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account request", { text_key: "common.error.invalid" })); return true; }
        const remoteRevoked = await service.logout(scope);
        nativeAttachment.clear(); clearPendingLogin(state); state.desktopNavigation = null; await environment?.ready(true);
        if (session) { webSessions.remove(session); session = null; response.setHeader("Set-Cookie", webSessions.cookie(null, origin.startsWith("https:"))); }
        sendLocalWebJson(response, 200, { signedOut: true, remoteRevoked, redirectTo: home }); return true;
      }
      writeLocalJson(response, 405, { error: "Method not allowed" });
    } catch (error) {
      const failedLogin = ["/api/personal/login", "/api/personal/switch"].includes(url.pathname) && navigation !== null && navigation === state.pendingNavigation;
      if (failedLogin) {
        service?.cancelLogin(); clearPendingLogin(state);
        if (desktop && state.desktopNavigation === navigation) state.desktopNavigation = null;
        else if (session && session.navigation === navigation) session.navigation = null;
      }
      if (failedLogin && service?.identity() && (desktop || session?.authenticated)) {
        const lease = service.accountLease(), preparation = refreshPages.snapshot(lease); if (preparation) refreshPages.cancel(preparation.ownerPageId, lease, preparation.id);
      }
      // A refusal keeps its own status, code and words (an expired page preparation is 403 `actions.forbidden`, RB-P1-06); only a failure
      // with no code of its own reads as the account service being unavailable. Words are localized at this exit, never the raw message.
      sendLocalWebRefusal(response, error instanceof ActionError ? error
        : new ActionError("actions.service_unavailable", "Account service unavailable", { text_key: "common.error.account-service-unavailable" }));
    }
    return true;
  }
  return Object.assign(handle, {
    protocol,
    localSelected(lease: PersonalAccountLease) {
      return state.localOwner === lease.signal || !!state.adoptingLocal && state.adoptingLocal.generation !== state.auth?.accountGeneration();
    },
    selectLocal(lease: PersonalAccountLease, local: boolean) {
      lease.assertCurrent();
      state.localOwner = local ? lease.signal : undefined;
    },
    cachedCapabilities: () => state.auth?.cachedCapabilities(),
    async drained() { await state.auth?.drained(); },
    async restore() { await getAuth()?.currentIdentity(); },
    revokeSpacePages: (lease: ReturnType<PersonalAuth["accountLease"]>) => refreshPages.revokeSpace(lease),
    preparing() { const service = getAuth(); return !!service?.identity() && !!refreshPages.snapshot(service.accountLease()); },
    current() { const service = getAuth(); return service?.identity() ? nativeAttachment.session(service) : null; },
    /** The page's own request that the common HTTP guard let through is use of its account session (S-account-refresh). */
    renew(request: IncomingMessage, connection?: WebSessionConnection) { if (!isNativeRequest(request)) webSessions.renew(request.headers.cookie, request, connection); },
    context(request: IncomingMessage, nativeOnly = false) {
      const current = isNativeRequest(request) ? (state.auth ? nativeAttachment.session(state.auth) : null) : webSessions.get(request.headers.cookie);
      return current?.authenticated && current.auth.identity() && (!nativeOnly || nativeAttachment.owns(current)) ? current : null;
    },
    close() { pageHttp.close(); refreshPages.close(); webSessions.close(); state.auth?.suspend(); state.desktopNavigation = null; nativeAttachment.clear(); },
  });
}

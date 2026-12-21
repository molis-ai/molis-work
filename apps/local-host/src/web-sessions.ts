import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { loopbackHost } from "@molis-ai/molis-work-contracts/platform/loopback";
import { resolveConfiguredHome } from "./product-home.js";

export const WEB_CONTROL_TOKEN_RELATIVE_PATH = "config/web-control-token";

export function resolveWebControlToken(options: {
  controlToken?: string;
  homeDirectory?: string;
  renew?: boolean;
}): string {
  const injected = options.controlToken?.trim();
  if (injected) {
    if (injected.length < 32 || injected.length > 512) throw new Error("Invalid web control token length");
    return injected;
  }
  const home = resolveConfiguredHome(options.homeDirectory);
  const filePath = path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH);
  if (!options.renew) try {
    const existing = fs.readFileSync(filePath, "utf8").trim();
    if (existing.length >= 32 && existing.length <= 512 && !/[\r\n\0]/.test(existing)) return existing;
  } catch { /* First start, or the file is missing. */ }
  const token = randomBytes(32).toString("base64url");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}

/** Constant-time check of a supplied control token. It comes from a header or page JSON: anything but a string is a failed login. */
export function controlTokenMatches(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || !actual) return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

/** SYS-14: a fresh challenge authenticates these exact health bytes without disclosing the Home key. */
export function webHealthProof(token: string, challenge: string, body: Buffer | string): Buffer {
  return createHmac("sha256", token).update(challenge + "\n").update(body).digest();
}

export function sendWebHealth(response: ServerResponse, status: number, payload: unknown, token: string, challenge: string | null): void {
  if (challenge !== null && !/^[A-Za-z0-9_-]{43}$/.test(challenge)) { response.writeHead(400); response.end(); return; }
  const body = JSON.stringify(payload);
  const proof = challenge === null ? undefined : webHealthProof(token, challenge, body).toString("base64url");
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "content-length": Buffer.byteLength(body), ...(proof ? { "x-molis-work-proof": proof } : {}),
  });
  response.end(body);
}

export const WEB_PAGE_SESSION_HEADER = "x-molis-work-page-session";
export const UI_LANGUAGE_PREVIEW_HEADER = "x-molis-work-ui-locale";
const COOKIE_PREFIX = "molis-work-web-";
/** How long a page session lives without being used. Each accepted HTTP request moves its end to now + TTL (the user's choice, 2026-12-02). */
const TTL = 8 * 60 * 60 * 1000;

interface Session {
  id: string;
  proof: string;
  origin: string;
  scope: string;
  expires: number;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  /** Open connections (an event stream, a WebSocket) the guard let through for this session: while one is open it does not expire. */
  live: number;
}
/** A connection a session holds open: an HTTP response (an event stream) or a WebSocket. */
export interface WebSessionConnection { once(event: "close", listener: () => void): unknown; readonly closed?: boolean; readonly readyState?: number }
/** Already closed: a response that ended, or a WebSocket closing or closed (readyState 2 or 3). */
export const connectionClosed = (connection: WebSessionConnection): boolean => connection.closed === true || (connection.readyState ?? 0) > 1;
interface RequestSession {
  owner: WebSessions;
  session: Session | null;
  candidates: readonly Session[];
  expected: string;
  statusRead: boolean;
  nativeCaller?: AbortSignal;
}
const requestSessions = new WeakMap<IncomingMessage, RequestSession>();
const requestUses = new WeakMap<IncomingMessage, (connection?: WebSessionConnection) => void>();
const currentRequest = new AsyncLocalStorage<IncomingMessage>();
export const pageSessionForbidden = () => new ActionError("actions.forbidden", "Web page session expired", { text_key: "common.error.account-page-expired" });

/** A public revision marker, never accepted as authorization. */
export function webPageScope(control: string): string {
  return createHash("sha256").update("molis-web-scope\n" + control).digest("base64url");
}

/** Transport sessions own no account or plugin facts. A separate account cookie still selects the identity. */
export class WebSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly nativeCallers = new Map<string, AbortController>();
  private readonly suffix: string;
  constructor(home: string, private readonly now: () => number = Date.now, private readonly ttl = TTL) {
    this.suffix = createHash("sha256").update(home).digest("hex").slice(0, 16);
  }
  private origin(request: IncomingMessage): string | null {
    const host = loopbackHost(request.headers.host);
    return host ? "http://" + host : null;
  }
  private name(origin: string): string {
    return COOKIE_PREFIX + this.suffix + "-" + createHash("sha256").update(origin).digest("hex").slice(0, 12);
  }
  private cookieName(session: Session): string {
    return this.name(session.origin) + "-" + session.proof.split(".")[0];
  }
  private read(request: IncomingMessage, origin: string): Session[] {
    const prefix = this.name(origin) + "-";
    const values = request.headers.cookie?.split(";").map(value => value.trim()).filter(value => value.startsWith(prefix)) ?? [];
    const names = values.map(value => value.slice(0, value.indexOf("=")));
    if (new Set(names).size !== names.length) return [];
    return values.flatMap((value, index) => {
      const session = this.sessions.get(value.slice(value.indexOf("=") + 1));
      if (!session) return [];
      if (!this.valid(session)) { this.remove(session); return []; }
      return session.origin === origin && names[index] === this.cookieName(session) ? [session] : [];
    });
  }
  private valid(session: Session): boolean {
    return this.sessions.get(session.id) === session && !session.abort.signal.aborted && (session.live > 0 || session.expires > this.now());
  }
  private remove(session: Session): void {
    this.sessions.delete(session.id); clearTimeout(session.timer); session.abort.abort();
  }
  /** The timer is only a sweep: when it fires it reads the session's end, which use may have moved, and waits again or removes it. */
  private expireAt(session: Session, delay: number): void {
    session.timer = setTimeout(() => {
      if (this.sessions.get(session.id) !== session) return;
      const left = session.expires - this.now();
      // A page still connected is in use: its 8 idle hours start when its last connection closes (the user's choice, 2026-12-02).
      if (session.live > 0) this.expireAt(session, this.ttl); else if (left > 0) this.expireAt(session, left); else this.remove(session);
    }, delay);
    session.timer.unref();
  }
  private create(origin: string, control: string): Session {
    for (const session of this.sessions.values()) if (!this.valid(session)) this.remove(session);
    if (this.sessions.size >= 256) throw new Error("Web session capacity exceeded");
    const scope = webPageScope(control), id = randomBytes(32).toString("base64url");
    // The two halves of the transport tag separately name the shared cursor/lock and the channel. Neither authenticates a request.
    const session: Session = { id, origin, scope, proof: [randomBytes(32).toString("base64url"), scope, randomBytes(32).toString("hex")].join("."),
      expires: this.now() + this.ttl, abort: new AbortController(), live: 0 };
    this.expireAt(session, this.ttl); this.sessions.set(id, session); return session;
  }
  /** Issuance happens only for a trusted page navigation, never an API or socket request. */
  bind(request: IncomingMessage, expected: string, response?: ServerResponse): void {
    const bound = requestSessions.get(request);
    if (bound?.owner === this && bound.expected === expected) return;
    const origin = this.origin(request);
    const candidates = origin ? this.read(request, origin) : [];
    const proof = request.headers[WEB_PAGE_SESSION_HEADER], scope = webPageScope(expected);
    let session = proof === undefined ? candidates.find(value => value.scope === scope) ?? candidates[0] ?? null
      : candidates.find(value => controlTokenMatches(value.proof, proof)) ?? null;
    let url: URL;
    try {
      const rawUrl = request.url ?? "/";
      url = new URL(rawUrl, "http://localhost");
      if (url.origin !== "http://localhost" && !rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
        requestSessions.set(request, { owner: this, session: null, candidates: [], expected, statusRead: false });
        return;
      }
    } catch {
      requestSessions.set(request, { owner: this, session: null, candidates: [], expected, statusRead: false });
      return;
    }
    const page = request.method === "GET" && !/^(?:\/api(?:\/|$)|\/projects\/[^/]+\/api(?:\/|$)|\/assets\/|\/health$|\/locale$|\/account\/callback$)/.test(url.pathname);
    const site = request.headers["sec-fetch-site"], source = request.headers.origin;
    const trustedPage = request.headers[UI_LANGUAGE_PREVIEW_HEADER] === undefined && request.headers["x-molis-work-control-token"] === undefined && site !== "cross-site" && (source === undefined || source === origin) && request.headers["sec-fetch-dest"] !== "empty";
    if (response && origin && page && trustedPage && (!session || session.scope !== webPageScope(expected))) {
      if (session) this.remove(session);
      session = this.create(origin, expected);
      candidates.push(session);
      response.appendHeader("Set-Cookie", this.cookieName(session) + "=" + session.id + "; Path=/; HttpOnly; SameSite=Strict");
      // Cookies last the browser's session and each session has its own name, so a name whose session has ended is cleared here;
      // a live session of another scope (another window) keeps its cookie.
      const prefix = this.name(origin) + "-";
      for (const value of request.headers.cookie?.split(";").map(part => part.trim()).filter(part => part.startsWith(prefix) && part.includes("=")) ?? []) {
        const known = this.sessions.get(value.slice(value.indexOf("=") + 1));
        if (!known || !this.valid(known)) response.appendHeader("Set-Cookie", value.slice(0, value.indexOf("=")) + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
      }
    }
    const context: RequestSession = { owner: this, session, candidates, expected, statusRead: request.method === "GET" && url.pathname === "/api/personal/status" };
    requestSessions.set(request, context);
    if (!session && webRequestAuthenticated(request, expected)) {
      // Capture the credential's current lifetime at admission, before an async handler can outlive its caller.
      let caller = this.nativeCallers.get(scope);
      if (!caller) this.nativeCallers.set(scope, caller = new AbortController());
      context.nativeCaller = caller.signal;
    }
    if (response && session && !url.pathname.startsWith("/api/personal/") && url.pathname !== "/account/callback") {
      const cancel = () => { if (!response.writableEnded) response.destroy(); };
      const cleanup = () => session.abort.signal.removeEventListener("abort", cancel);
      session.abort.signal.addEventListener("abort", cancel, { once: true });
      response.once("close", cleanup); response.once("finish", cleanup);
    }
  }
  pageToken(request: IncomingMessage): string {
    const context = requestSessions.get(request);
    return context?.owner === this && context.session && this.valid(context.session) ? context.session.proof : "";
  }
  accepts(context: Pick<RequestSession, "session" | "expected">, proof: unknown, statusRead = false): boolean {
    const session = context.session;
    return !!session && this.valid(session) && (statusRead || session.scope === webPageScope(context.expected)) && controlTokenMatches(session.proof, proof);
  }
  /** Use moves a session's end to now + TTL: only a session still valid, of the current scope and of this proof, so nothing ended comes back. */
  renew(context: Pick<RequestSession, "session" | "expected">, proof: unknown): boolean {
    if (!context.session || !this.accepts(context, proof)) return false;
    context.session.expires = this.now() + this.ttl;
    return true;
  }
  /** A connection the guard let through keeps its session from expiring while open; its 8 idle hours start when the last one closes.
   * A revoked or removed session is not brought back: its connections were aborted with it. */
  hold(session: Session, connection: WebSessionConnection): void {
    if (connectionClosed(connection) || !this.valid(session)) return;
    session.live++;
    connection.once("close", () => {
      session.live--;
      if (session.live === 0 && this.sessions.get(session.id) === session) session.expires = Math.max(session.expires, this.now() + this.ttl);
    });
  }
  revoke(request: IncomingMessage): void {
    const context = requestSessions.get(request);
    if (context?.owner === this && context.session) this.remove(context.session);
  }
  nativeCallerSignal(control: string): AbortSignal {
    const scope = webPageScope(control);
    let caller = this.nativeCallers.get(scope);
    if (!caller) this.nativeCallers.set(scope, caller = new AbortController());
    return caller.signal;
  }
  revokeScope(control: string): void {
    const scope = webPageScope(control);
    const caller = this.nativeCallers.get(scope);
    this.nativeCallers.delete(scope);
    caller?.abort();
    for (const session of this.sessions.values()) if (session.scope === scope) this.remove(session);
  }
  close(): void {
    for (const caller of this.nativeCallers.values()) caller.abort();
    this.nativeCallers.clear();
    for (const session of this.sessions.values()) this.remove(session);
  }
}

/** A browser proof cannot stand alone, be used as a control credential, or borrow another cookie. */
export function webRequestAuthenticated(request: IncomingMessage, control: string): boolean {
  const context = requestSessions.get(request), proof = request.headers[WEB_PAGE_SESSION_HEADER];
  if (proof !== undefined) return !!context && context.expected === control && context.owner.accepts(context, proof, context.statusRead);
  if (request.headers["sec-fetch-site"] !== undefined || request.headers.cookie?.includes(COOKIE_PREFIX)) return false;
  return controlTokenMatches(control, request.headers["x-molis-work-control-token"]);
}

/** Verify the request against the control credential captured by WebSessions.bind. */
export function boundWebRequestAuthenticated(request: IncomingMessage): boolean {
  const bound = requestSessions.get(request);
  return !!bound && webRequestAuthenticated(request, bound.expected);
}

/** The request's transport credential was captured before the renderer received its page proof. */
export function webManagementAuthenticated(request: IncomingMessage): boolean {
  const bound = requestSessions.get(request);
  return Boolean(bound && (webRequestAuthenticated(request, bound.expected)
    || request.method === "GET" && webBrowserReadAuthenticated(request, bound.expected)));
}

/** Browser reads may omit the CSRF header (images/frames), but never the current HttpOnly session. */
export function webBrowserReadAuthenticated(request: IncomingMessage, control: string): boolean {
  const context = requestSessions.get(request);
  return !!context?.session && context.expected === control && context.owner.accepts(context, context.session.proof, context.statusRead);
}

/** Called only after the common HTTP mutation guard; a session can revoke only itself. */
export function handleWebSessionHttp(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
  if (request.method !== "DELETE" || url.pathname !== "/api/web-session") return false;
  const context = requestSessions.get(request);
  if (!context?.session || !context.owner.accepts(context, request.headers[WEB_PAGE_SESSION_HEADER])) throw pageSessionForbidden();
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  response.end("{}"); context.owner.revoke(request); return true;
}

/** Socket authority retains the original session; expiry/revocation closes it and never adopts a successor. */
export function webSocketAuthority(request: IncomingMessage, control: string, proof: unknown): { valid(): boolean; signal?: AbortSignal; hold?(connection: WebSessionConnection): void } | null {
  const context = requestSessions.get(request);
  const session = context?.candidates.find(value => controlTokenMatches(value.proof, proof));
  const selected = context && session ? { ...context, session } : null;
  if (selected?.expected === control && selected.owner.accepts(selected, proof)) {
    if (request.headers.origin !== selected.session.origin) return null;
    return { valid: () => selected.owner.accepts(selected, proof), signal: selected.session.abort.signal,
      hold: connection => {
        if (!pageOwnRequest(request) || !selected.owner.renew(selected, proof)) return;
        selected.owner.hold(selected.session, connection);
        requestUses.get(request)?.(connection);
      } };
  }
  if (request.headers.cookie?.includes(COOKIE_PREFIX) || request.headers["sec-fetch-site"] !== undefined || !controlTokenMatches(control, proof)) return null;
  const signal = context?.nativeCaller ?? (context?.expected === control ? context.owner.nativeCallerSignal(control) : undefined);
  return signal ? { valid: () => !signal.aborted, signal } : { valid: () => true };
}

export function webPageToken(request: IncomingMessage): string { return requestSessions.get(request)?.owner.pageToken(request) ?? ""; }
/** A trusted browser document is fetching a page projection, never an opaque child or a CLI credential. */
export function shellPageRead(request: IncomingMessage, origin: string): boolean {
  const context = requestSessions.get(request);
  return !!context && context.owner.accepts(context, request.headers[WEB_PAGE_SESSION_HEADER])
    && request.headers[UI_LANGUAGE_PREVIEW_HEADER] === undefined
    && request.headers["x-molis-plugin-page"] === undefined && request.headers["x-molis-context-page"] === undefined && request.headers["x-molis-home-page"] === undefined
    && (request.headers.origin === undefined || request.headers.origin === origin)
    && (request.headers["sec-fetch-site"] === undefined || request.headers["sec-fetch-site"] === "same-origin");
}

/**
 * Called by the common HTTP guard once it lets a request through, never before: a request refused anywhere in the guard does not
 * renew. The page's proof, when it sent one, must be its session's; a read that carries only the cookie (a navigation, an image) is
 * the cookie's session. Only a request the browser attributes to the page itself or to the person (no Sec-Fetch-Site, same-origin or
 * none) is use: another site, or another port of this machine, cannot keep an idle session alive by sending its cookie.
 */
export function renewWebSession(request: IncomingMessage, response: ServerResponse): void {
  const context = requestSessions.get(request);
  // Only an event stream (EventSource always asks for text/event-stream) holds its session open; an ordinary request in flight does
  // not, so a session that ends while a request waits still refuses that request's effect.
  const stream = request.method === "GET" && request.headers.accept?.includes("text/event-stream") ? response : undefined;
  const renewed = !!context?.session && pageOwnRequest(request) && context.owner.renew(context, request.headers[WEB_PAGE_SESSION_HEADER] ?? context.session.proof);
  if (renewed && stream) context!.owner.hold(context!.session!, stream);
  // The account session is held open only by a page's stream: one whose page session the guard just accepted.
  requestUses.get(request)?.(renewed ? stream : undefined);
}

/** Another session this request may use (the account session): renewed, and held by the request's connection, where the guard
 * renews the page session, never earlier. */
export function renewOnWebSessionUse(request: IncomingMessage, renew: (connection?: WebSessionConnection) => void): void {
  requestUses.set(request, renew);
}

/** The browser sent this request for the page itself or for the person, not for another site or another local port (S-web-sessions, S-account-refresh). */
export function pageOwnRequest(request: IncomingMessage): boolean {
  const site = request.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

export function revokeWebSession(request: IncomingMessage): void { requestSessions.get(request)?.owner.revoke(request); }

export function withWebSessionRequest<T>(request: IncomingMessage, operation: () => T): T { return currentRequest.run(request, operation); }

/** Leave any inherited HTTP request's web session when starting host-owned background work (search/knowledge refresh). */
export function outsideWebSessionRequest<T>(operation: () => T): T { return currentRequest.exit(operation); }

/** Prepared workbench actions belong to an actual page session, never the bare control credential. */
export function webSurfaceSession(): AbortSignal | undefined {
  const request = currentRequest.getStore(), context = request ? requestSessions.get(request) : undefined;
  if (context?.session && context.owner.accepts(context, request?.headers[WEB_PAGE_SESSION_HEADER])) return context.session.abort.signal;
  return undefined;
}

/** Capture before any await; later effects never borrow a new session or a new account. */
export function captureWebSessionAuthority(): (reader?: IncomingMessage) => void {
  const request = currentRequest.getStore(), context = request ? requestSessions.get(request) : undefined;
  // Keep the session and scope this request started with; a later replacement of the request's record is not this authority.
  const owner = context?.owner, session = context?.session, expected = context?.expected;
  const capturedProof = request?.headers[WEB_PAGE_SESSION_HEADER] ?? session?.proof;
  return reader => {
    if (!reader && !session) return;
    const current = reader ? requestSessions.get(reader) : undefined;
    const proof = reader ? reader.headers[WEB_PAGE_SESSION_HEADER] : capturedProof;
    if (!owner || !session || (reader && (!current || current.owner !== owner || current.session !== session))
      || !owner.accepts({ session, expected: reader ? current!.expected : expected! }, proof))
      throw pageSessionForbidden();
  };
}

function pageCaller(): IncomingMessage {
  const reader = currentRequest.getStore();
  if (!reader) throw pageSessionForbidden();
  return reader;
}

/** What a page keeps of the transport that opened it: the signal that ends with it and the two checks that it is still current. */
export interface PageTransport {
  readonly signal: AbortSignal;
  assertCurrent(reader?: IncomingMessage): void;
  assertCaller(): void;
}

/** A page follows its issuing WebSession or the native caller authenticated by this host's control credential. */
export function capturePageTransport(): PageTransport | undefined {
  const request = currentRequest.getStore();
  if (!request) return undefined;
  const context = requestSessions.get(request);
  if (!context) throw pageSessionForbidden();
  const { owner, expected, session } = context;
  if (session) {
    const assertCurrent = captureWebSessionAuthority();
    assertCurrent();
    return {
      signal: session.abort.signal,
      assertCurrent,
      assertCaller() {
        const reader = pageCaller();
        const caller = requestSessions.get(reader);
        // A failed HTML render can release its own grants before the document receives the page proof.
        if (reader.method === "GET" && reader.headers[WEB_PAGE_SESSION_HEADER] === undefined
          && caller?.owner === owner && caller.session === session && webBrowserReadAuthenticated(reader, expected)) return;
        assertCurrent(reader);
      },
    };
  }
  const signal = context.nativeCaller;
  if (!signal || request.socket.destroyed) throw pageSessionForbidden();
  const assertCurrent = (reader?: IncomingMessage) => {
    if (signal.aborted || (reader && (requestSessions.get(reader)?.nativeCaller !== signal || !webRequestAuthenticated(reader, expected)))) {
      throw pageSessionForbidden();
    }
  };
  assertCurrent(request);
  return { signal, assertCurrent, assertCaller: () => assertCurrent(pageCaller()) };
}

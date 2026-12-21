import { LOCAL_JSON_CONTROL_BYTES } from "./native-plugin-http.js";
import { boundWebRequestAuthenticated, webRequestAuthenticated, webBrowserReadAuthenticated, handleWebSessionHttp, renewWebSession } from "./web-sessions.js";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import type { IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname, isLoopbackHttpOrigin, loopbackHost } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import { withRecordedCallId } from "./call-id-response.js";
import { hostLog } from "./host-log.js";
import { hostErrors } from "./host-errors.js";
import { localizeActionErrorResponse, localizeWebErrorBody } from "./ui-error-words.js";
import { activeLocale, resolveWebLocale } from "./web-locale.js";

/**
 * A person's own navigation to a top-level page (address bar, link, refresh, history), as the browser reports it. A page's
 * fetch() and a frame never carry it, so parts of the workbench that are also served as pages send only these into it.
 */
export function isTopLevelNavigation(request: IncomingMessage): boolean {
  return request.method === "GET" && requestHeader(request, "sec-fetch-mode") === "navigate" && requestHeader(request, "sec-fetch-dest") === "document";
}

export function requestHeader(request: Pick<IncomingMessage, "headers">, name: string): string | undefined {
  const candidates = [request.headers[name]];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) return value[0];
  }
  return undefined;
}

/** Default strict CSP for local workbench and plugin HTML documents (S-21). */
export const LOCAL_PAGE_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com https://avatars.githubusercontent.com; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'";

/** Parses an incoming HTTP request target without throwing on malformed paths or IPv6 literals. */
export function parseLocalRequestUrl(raw: string | undefined): URL | null {
  const value = raw ?? "/";
  try {
    const parsed = new URL(value, "http://localhost");
    if (parsed.origin !== "http://localhost" && !value.startsWith("http://") && !value.startsWith("https://")) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Tracks client disconnect for an in-flight HTTP request and cleans up its listeners once the handler ends.
 * Covers both `request.aborted` and premature `response.close` (before `response.writableEnded`).
 */
export function requestAbortSignal(
  request: IncomingMessage,
  response: ServerResponse,
  reason: string | Error = "Request connection closed",
): { readonly signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const abort = () => {
    if (!response.writableEnded && !controller.signal.aborted) {
      controller.abort(typeof reason === "string" ? new Error(reason) : reason);
    }
  };
  if (request.aborted || (response.destroyed && !response.writableEnded)) abort();
  request.once("aborted", abort);
  response.once("close", abort);
  return {
    signal: controller.signal,
    dispose() {
      request.removeListener("aborted", abort);
      response.removeListener("close", abort);
    },
  };
}

export function writeLocalJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent) return;
  if (response.destroyed) {
    response.statusCode = status;
    response.end();
    return;
  }
  const answer = withRecordedCallId(status, value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...answer.headers,
  });
  response.end(JSON.stringify(answer.body));
}

export function sendLocalGatewayJson(response: ServerResponse, status: number, value: unknown): void {
  const sanitized = status >= 400 ? localizeWebErrorBody(status, value) : value;
  writeLocalJson(response, status, sanitized);
}

export function sendLocalWebJson(response: ServerResponse, status: number, value: unknown, localeOverride?: string | null): void {
  const sanitized = status >= 400 ? localizeWebErrorBody(status, value, localeOverride) : value;
  writeLocalJson(response, status, sanitized);
}

/** Shared RFC 9110 405 response localized via `common.error.method-not-allowed`. */
export function sendMethodNotAllowed(response: ServerResponse, allow?: readonly string[], localeOverride?: string | null): void {
  if (allow?.length && !response.headersSent) response.setHeader("allow", allow.join(", "));
  sendLocalWebJson(response, 405, { error: "Method not allowed" }, localeOverride);
}

/**
 * A refusal answers by its kind and with its code (SDK `actionErrorResponse`), the same as every other exit. Anything that is not
 * an ActionError is not a refusal: it goes on to the Host's unhandled answer (`sendUnhandledWebError`), logged, without its message.
 */
export function respondLocalWebRefusal(exit: { respond(status: number, body: ActionErrorBody): void }, error: unknown): void {
  if (!(error instanceof ActionError)) throw error;
  const answer = localizeActionErrorResponse(error);
  exit.respond(answer.status, answer.body);
}

/**
 * The same refusal written as it is: `respondLocalWebRefusal` has already put it in the page's language, including the text the
 * refusal names itself. Going through `sendLocalWebJson` would localize it a second time and replace that text with the generic
 * word for its code (every `account.*` code is replaced there).
 */
export function sendLocalWebRefusal(response: ServerResponse, error: unknown): void {
  respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status, body) }, error);
}

/** One part of a request path, decoded. A part that is not valid percent-encoding is the caller's mistake, so it is refused as invalid. */
export function decodeLocalWebPathPart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw hostErrors.request_path_invalid("Invalid request path encoding", { key: "common.error.invalid" });
  }
}

/**
 * An address the server has no page or API for. A person's own navigation to it goes back to the projects, which say there was no page
 * there (the fragment never reaches the server, so the projects' address stays its own); any other caller gets the refusal as JSON.
 */
export function sendLocalWebNotFound(request: IncomingMessage, response: ServerResponse): void {
  if (!isTopLevelNavigation(request)) return sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" }));
  response.writeHead(303, { location: "/#page-not-found", "cache-control": "no-store" });
  response.end();
}

/** Unexpected route failures are logged. Only structured responses carry the diagnostic call id. */
export function sendUnhandledWebError(response: ServerResponse, error: unknown, request?: IncomingMessage,
  unavailablePage?: { render(): string; csp: string }): void {
  // A reset of this aborted body is request cancellation; unrelated upstream or handler errors retain their diagnostic.
  if(request?.aborted&&request.errored===error&&error instanceof Error&&"code" in error&&error.code==="ECONNRESET")return;
  hostLog.error("web", "request_failed", error);
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const failed = error instanceof ActionError ? error : new ActionError("actions.execution_failed", "Unhandled web request failure",
    { text_key: activeLocale() ? "workbench.http.request-could-not-be-completed-please-try-again" : "common.error.internal" });
  const answer = localizeActionErrorResponse(failed);
  if (answer.status === 503 && unavailablePage) {
    const html = unavailablePage.render();
    response.writeHead(answer.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": unavailablePage.csp, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    response.end(html);
    return;
  }
  writeLocalJson(response, answer.status, { ...answer.body, diagnostic_id: currentCallId() });
}

/** R8 / L5-14: bound the local replay cache while keeping every in-flight mutation. */
const MAX_MUTATION_KEYS = 4096;

export type LocalMutationState = "in_flight" | "complete";

const pendingMutationFinalizers = new WeakMap<Map<string, LocalMutationState>, WeakMap<ServerResponse, () => void>>();
const failedMutationResponses = new WeakSet<ServerResponse>();

/** Marks a response whose HTTP status is 2xx (such as an NDJSON stream) as failed so its one-time mutation key is released for retry. */
export function markMutationResponseFailed(response: ServerResponse): void {
  failedMutationResponses.add(response);
}

/** Releases any still-in-flight mutation key owned by `mutationKeys` once its handler exits without ending the response (e.g. disconnected client). */
export function finalizeLocalMutation(response: ServerResponse, mutationKeys: Map<string, LocalMutationState>): void {
  pendingMutationFinalizers.get(mutationKeys)?.get(response)?.();
}

/** Every refusal of the Host, Origin and control-token checks is this one answer, so a refused caller cannot tell which check it failed. Returns false: the request is not allowed. */
function refuse(response: ServerResponse, locale?: string | null): false {
  const refusal = hostErrors.request_refused("Local control request rejected", { key: "workbench.http.local-control-request-was-rejected" });
  const { status, body } = localizeActionErrorResponse(refusal, locale ?? activeLocale());
  writeLocalJson(response, status, { error: body.error, code: body.code });
  return false;
}

export { refuse as refuseLocalWebRequest };
/** The `host:port` the request was addressed to when that is this machine, else null (DNS rebinding; security invariant S-02). */
export function requestHost(request: IncomingMessage): string | null {
  return loopbackHost(request.headers.host);
}

/**
 * A sandboxed plugin frame (srcdoc, no allow-same-origin) inherits this page policy. In that opaque frame WebKit does not
 * treat 'self' as this page's origin, so the frame's scripts and styles never load and the surface never gets ready.
 * Naming the same loopback origin explicitly does not widen what the parent page can load. Chrome already treats 'self' as
 * the parent origin there, which is why the same page opens in Chrome.
 */
export function opaquePluginFramePolicy(policy: string, origin: string): string {
  const parsed = URL.canParse(origin) ? new URL(origin) : null;
  if (!parsed || !isLoopbackHttpOrigin(parsed) || parsed.origin !== origin || policy.includes(origin) || !policy.includes("script-src 'self'")) return policy;
  let next = policy;
  for (const name of ["img-src", "style-src", "script-src"]) next = next.replace(`${name} 'self'`, `${name} 'self' ${origin}`);
  if (!next.includes("font-src ")) next += `; font-src 'self' ${origin}`;
  return next;
}

function headerMap(value: unknown): OutgoingHttpHeaders | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as OutgoingHttpHeaders;
}

function allowOpaquePluginFrame(response: ServerResponse, origin: string): void {
  const writeHead = response.writeHead;
  const patched = function (this: ServerResponse, ...args: unknown[]) {
    const headers = headerMap(args.length >= 3 ? args[2] : args[1]);
    const key = headers ? Object.keys(headers).find(name => name.toLowerCase() === "content-security-policy") : undefined;
    if (headers && key && typeof headers[key] === "string") headers[key] = opaquePluginFramePolicy(headers[key], origin);
    else {
      const current = this.getHeader("content-security-policy");
      if (typeof current === "string") this.setHeader("content-security-policy", opaquePluginFramePolicy(current, origin));
    }
    return Reflect.apply(writeHead, this, args) as ServerResponse;
  };
  response.writeHead = patched as ServerResponse["writeHead"];
}

function requestRefusalLocale(request: IncomingMessage): string {
  return activeLocale() ?? resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
}

/**
 * What every request of the web host meets before any route (S-02, S-21). The answer is marked as one that no other origin's frame may show
 * (clickjacking: the pages carry the browser page session, while the control token never enters any page, see S-web-sessions, and the plugin Studio's pages set no CSP of their own, so the rule is made once, here);
 * and a request not addressed to this machine by a loopback name is refused with 403 (DNS rebinding). Returns true when it has answered.
 */
export function refuseForeignRequest(request: IncomingMessage, response: ServerResponse): boolean {
  response.setHeader("x-frame-options", "SAMEORIGIN");
  const host = requestHost(request);
  const opaqueFrame = requestHeader(request, "sec-fetch-dest") === "iframe" && requestHeader(request, "sec-fetch-site") === "cross-site";
  if (host && !opaqueFrame) {
    allowOpaquePluginFrame(response, `http://${host}`);
    return false;
  }
  refuse(response, requestRefusalLocale(request));
  return true;
}

/**
 * Mutations the control token guards: the API of the host and of a project. A state-changing request anywhere else is
 * refused rather than left to a handler that forgot to ask for the token (S-03). The IM mount (`/im/…`) is the one other
 * place that accepts a POST: it checks Host, Origin, Fetch Metadata and its own session itself (modules/local-collab/src/http.ts).
 */
function isGuardedMutationPath(pathname: string): boolean {
  return pathname.startsWith("/api/") || /^\/projects\/[^/]+\/api(?:\/|$)/.test(pathname);
}
const SELF_GUARDED_MOUNT = /^\/im(?:\/|$)/;

/** Account reads and the shell event bus require the same local control proof as writes.
 * Browsers omit Origin on same-origin GET; only an exact same-origin Referer may replace it.
 */
function authorizePrivateRead(request: IncomingMessage, response: ServerResponse, host: string, authenticated: boolean): boolean {
  const locale = requestRefusalLocale(request);
  if (!authenticated) return refuse(response, locale);
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return refuse(response, locale);
  const origin = request.headers.origin, referer = request.headers.referer;
  const proof = origin === undefined ? referer : origin;
  if (typeof proof !== "string") return refuse(response, locale);
  try {
    const parsed = new URL(proof);
    if (parsed.username || parsed.password || parsed.origin !== `http://${host}` || !isLoopbackHostname(parsed.hostname)) return refuse(response, locale);
    if (origin !== undefined && origin !== parsed.origin) return refuse(response, locale);
  } catch { return refuse(response, locale); }
  return true;
}

export function authorizeLocalWebRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  controlToken: string,
  mutationKeys: Map<string, LocalMutationState>,
): boolean {
  const locale = requestRefusalLocale(request);
  const host = requestHost(request);
  if (!host) return refuse(response, locale);
  if (request.headers["x-molis-work-page-session"] !== undefined && !webRequestAuthenticated(request, controlToken)) return refuse(response, locale);
  if (!request.method || ["GET", "HEAD"].includes(request.method)) {
    if (request.headers["sec-fetch-site"] !== undefined && isGuardedMutationPath(url.pathname) && !webBrowserReadAuthenticated(request, controlToken)) return refuse(response, locale);
    // Resolve the project first. A missing project has its catalog 404; a live one goes through the canonical stream guard.
    const projectEvents = /^\/projects\/[^/]+\/api\/events$/u.test(url.pathname);
    if (request.method === "GET" && projectEvents) return true;
    const allowed = projectEvents || url.pathname === "/api/events" || url.pathname === "/api/account" || url.pathname.startsWith("/api/account/")
      ? authorizePrivateRead(request, response, host, webRequestAuthenticated(request, controlToken)) : true;
    if (allowed) renewWebSession(request, response);
    return allowed;
  }
  if (!isGuardedMutationPath(url.pathname)) {
    if (SELF_GUARDED_MOUNT.test(url.pathname)) return true;
    return refuse(response, locale);
  }
  const originValue = request.headers.origin;
  let origin: URL;
  try {
    if (typeof originValue !== "string") throw new Error("missing origin");
    origin = new URL(originValue);
  } catch {
    return refuse(response, locale);
  }
  if (origin.protocol !== "http:" || !isLoopbackHostname(origin.hostname) || origin.host !== host) return refuse(response, locale);
  if (!webRequestAuthenticated(request, controlToken)) return refuse(response, locale);
  const idempotencyKey = requestHeader(request, "x-molis-work-idempotency-key");
  if (
    typeof idempotencyKey !== "string"
    || idempotencyKey.length < 8
    || idempotencyKey.length > 200
  ) {
    sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing or invalid mutation key", { text_key: "workbench.http.request-missing-valid-one-time-operation-key" }));
    return false;
  }
  const prior = mutationKeys.get(idempotencyKey);
  if (prior === "in_flight") {
    sendLocalWebRefusal(response, new ActionError("request.in_flight", "Mutation already in flight", { kind: "conflict", text_key: "workbench.http.action-already-being-submitted" }));
    return false;
  }
  if (prior === "complete") {
    sendLocalWebRefusal(response, new ActionError("actions.conflict", "Mutation already submitted", { text_key: "workbench.http.action-was-already-submitted-will-not-run-again" }));
    return false;
  }
  mutationKeys.set(idempotencyKey, "in_flight");
  let mapFinalizers = pendingMutationFinalizers.get(mutationKeys);
  if (!mapFinalizers) {
    mapFinalizers = new WeakMap<ServerResponse, () => void>();
    pendingMutationFinalizers.set(mutationKeys, mapFinalizers);
  }
  let settled = false;
  const settle = (abandoned = false) => {
    if (settled) return;
    settled = true;
    mapFinalizers.delete(response);
    if (!abandoned && !failedMutationResponses.has(response) && (response.headersSent || response.writableEnded) && response.statusCode >= 200 && response.statusCode < 400) {
      mutationKeys.set(idempotencyKey, "complete");
      if (mutationKeys.size > MAX_MUTATION_KEYS) {
        for (const [key, state] of mutationKeys) {
          if (mutationKeys.size <= MAX_MUTATION_KEYS) break;
          if (state === "complete") mutationKeys.delete(key);
        }
      }
    } else {
      mutationKeys.delete(idempotencyKey);
    }
  };
  mapFinalizers.set(response, () => settle(!response.writableEnded));
  response.once("finish", () => settle(false));
  // A client that goes away (a closed dialog, a timeout) before the answer is written never makes the response "finish", yet
  // the handler still runs to its end. The key settles with what the handler ends the response with, not with the socket:
  // until then it stays in flight, and the retry the page really makes is not refused for good.
  response.once("close", () => {
    if (settled) return;
    if (response.writableEnded) return settle(false);
    const end = response.end;
    response.end = function (this: ServerResponse, ...args: Parameters<ServerResponse["end"]>) { const result = end.apply(this, args); settle(false); return result; } as ServerResponse["end"];
  });
  if (handleWebSessionHttp(request, response, url)) return false;
  // Every check above passed: this is the page in use, and its session's end moves on (S-web-sessions, WAS-05).
  renewWebSession(request, response);
  return true;
}

/** The live project's stream address redirects to the one Home bus only for an authenticated shell. */
export function redirectProjectShellEvents(request: IncomingMessage, response: ServerResponse): void {
  const host = requestHost(request);
  if (!host) { refuse(response, requestRefusalLocale(request)); return; }
  if (!authorizePrivateRead(request, response, host, boundWebRequestAuthenticated(request))) return;
  response.writeHead(307, { location: "/api/events", "cache-control": "no-store" });
  response.end();
}

/**
 * A platform route's JSON body: an object, or `{}` when empty. Anything else (`null`, an array, a number, a string) is an input error,
 * refused like JSON that does not parse, before the route's handler reads a field of it.
 */
export async function readLocalWebBody(request: IncomingMessage, maximumBytes = LOCAL_JSON_CONTROL_BYTES): Promise<Record<string, unknown>> {
  const body = await readLocalWebJson(request, maximumBytes);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ActionError("actions.input_invalid", "Expected a JSON object", { kind: "invalid", text_key: "common.error.invalid" });
  return body as Record<string, unknown>;
}

/** Any JSON value as it was sent (`{}` when empty), bounded in UTF-8 bytes. A plugin route's input is the plugin's to check, whatever its shape. */
export function readLocalWebJson(request: IncomingMessage, maximumBytes = LOCAL_JSON_CONTROL_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = "", bytes = 0, rejected = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (rejected) return;
      bytes += Buffer.byteLength(chunk, "utf8");
      if (bytes > maximumBytes) {
        rejected = true;
        body = "";
        reject(new ActionError("actions.input_too_large", "JSON request exceeds the byte limit", { details: { max_bytes: maximumBytes }, text_key: "common.error.request-too-large", text_args: { limit: maximumBytes } }));
        return;
      }
      body += chunk;
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        resolve(body ? JSON.parse(body) as unknown : {});
      } catch {
        reject(new ActionError("actions.input_invalid", "Malformed JSON request", { kind: "invalid", text_key: "common.error.invalid" }));
      }
    });
    request.on("error", reject);
  });
}

// A successful POST can commit local bookkeeping without changing any portable content.
// This hint is set by the route owner, never by an incoming header or request body.
const unchangedSyncResponses = new WeakSet<ServerResponse>();
export function markSyncUnchanged(response: ServerResponse): void { unchangedSyncResponses.add(response); }
export function shouldNotifySync(response: ServerResponse): boolean {
  return response.statusCode >= 200 && response.statusCode < 300 && !unchangedSyncResponses.has(response);
}

/** Closing the listener is not enough: the caller may exit or remove its Home as soon as the callback runs. */
export function awaitWebServerShutdown(server: Server, stopStreams: () => void, disposeTransport: () => Promise<void>,
  disposeOwner: () => Promise<void> = async () => undefined): () => Promise<void> {
  const close = server.close.bind(server);
  let listenerClosed = false, disposal: Promise<void> | undefined;
  const shutdown = () => disposal ??= (async () => {
    stopStreams();
    if (!listenerClosed) await new Promise<void>((resolve, reject) => close(error => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") { reject(error); return; }
      listenerClosed = true; resolve();
    }));
    await disposeTransport();
  })().catch(error => { disposal = undefined; throw error; });
  server.close = callback => {
    void shutdown().then(disposeOwner).then(() => callback?.(), reason => {
      const failure = reason instanceof Error ? reason : new Error(String(reason));
      if (callback) callback(failure);
      else server.emit("error", failure);
    });
    return server;
  };
  return shutdown;
}

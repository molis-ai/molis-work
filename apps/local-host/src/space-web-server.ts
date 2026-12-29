import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  secretMatches, hostErrors, localizeActionErrorResponse, readErrorWord, receiveUpgrades, renewOnWebSessionUse,
  revokeWebSession, runWithLocale, trackHostListener, webPageToken, webRequestAuthenticated,
  WebSessions, webSurfaceSession, withWebSessionRequest,
} from "@molis-ai/molis-work-host-base";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { actionGatewayOperation, readActionGatewayBody } from "./action-gateway-http.js";
import { serveHomeSnapshot } from "./home-backup.js";
import { retainInitializationCleanup } from "./home-storage-lifetime.js";
import { attachHostPresence } from "./host-endpoint.js";
import { resolveConfiguredHome } from "./product-home.js";
import { serveAccountFrameFile } from "./project-plugin-http.js";
import { serveSpaceSync } from "./space-sync-http.js";
import {
  createSpaceContext, dispatchNativeAccountCallback, dispatchPersonalSurface,
  refuseTeamWrite, spaceChangedError, type SelectedSpace, type SpaceContext, type SpaceWebSurface,
} from "./space-web-context.js";
import { handleTeamWorkbench } from "./team-workbench-http.js";
import { handleTeamProjects } from "./team-project-http.js";
import { handleTeamAiHttp } from "./team-ai.js";
import { handleTeamMemoryHttp } from "./team-memory-http.js";
import { accountSpace } from "./team-spaces.js";
import { installHostUiText } from "./ui-text-provider.js";
import { sendWebHealth } from "./web-control-token.js";
import {
  authorizeLocalWebRequest, awaitWebServerShutdown, finalizeLocalMutation, parseLocalRequestUrl,
  refuseForeignRequest, refuseLocalWebRequest, sendLocalWebJson, sendLocalWebRefusal,
  shouldNotifySync, writeLocalJson,
} from "./web-http.js";
import { resolveWebLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { WebServerOptions } from "./web-routing.js";
import { serviceProcessId } from "./web-runtime-settings.js";

export type { SpaceWebSurface } from "./space-web-context.js";

interface AccountEntryRenderer {
  render(token: string, request: IncomingMessage, url: URL, message?: string, methods?: readonly string[]): string;
  renderSameOriginEntry(): string;
  asset(request: IncomingMessage, response: ServerResponse, url: URL): boolean | Promise<true>;
}

const ACCOUNT_PAGE_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";

/** Couples owner-entry page revocation to root-scope revocation without revoking active login protocol windows. */
class InstallationWebSessions extends WebSessions {
  constructor(home: string, private readonly entrySessions: WebSessions) { super(home); }
  override revokeScope(control: string): void {
    super.revokeScope(control);
    this.entrySessions.revokeScope(control);
  }
}

interface SpaceSessionPools {
  readonly sessions: WebSessions;
  readonly loginSessions: WebSessions;
  readonly entrySessions: WebSessions;
}

function bindSpaceSockets(server: http.Server, sessions: WebSessions, { surface, selection, attach, account }: Pick<SpaceContext, "surface" | "selection" | "attach" | "account">): void {
  receiveUpgrades(server, async (request, socket, head) => {
    const selected = selection(request);
    if (!selected.session) throw spaceChangedError();
    const entry = await surface(selected);
    // Gone while the account was settling: there is no `close` left to take it out of the space's connections again.
    if (socket.destroyed) return true;
    sessions.bind(request, entry.token);
    // The socket's own guard (webSocketAuthority) holds the account session open with the page session, never this entry.
    renewOnWebSessionUse(request, connection => account.renew(request, connection));
    const valid = attach(entry, request);
    if (!valid() || entry.readOnly()) throw spaceChangedError();
    entry.connections.set(socket, valid);
    socket.once("close", () => entry.connections.delete(socket));
    return entry.server.handleUpgrade(request, socket, head);
  });
}

/** `text_key`: a tool that comes from outside is told to open the workbench, for nobody may ever have signed in there. */
const refuseSignedOut = (response: ServerResponse, text_key = "common.error.account-session-expired"): void =>
  writeLocalJson(response, 401, localizeActionErrorResponse(new ActionError("actions.forbidden", "Nobody is signed in", { text_key })).body);

function respondAccountPreparation(response: ServerResponse, render?: () => string): void {
  if (!render) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account switch in progress", { text_key: "common.error.account-switching" })); return; }
  response.writeHead(409, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": ACCOUNT_PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", Refresh: "1" });
  response.end(render());
}

function handleSpaceHealth(ctx: SpaceContext, request: IncomingMessage, response: ServerResponse, url: URL, rootMaintenance: Set<Promise<void>>): void {
  const gatewayHome = request.headers["x-molis-work-home-id"];
  const entry = [...ctx.surfaces.values()].find(item => actionGatewayHomeId(item.home) === gatewayHome && ctx.isAccountReady(item.space.spaceId));
  const scoped = gatewayHome && gatewayHome !== actionGatewayHomeId(ctx.home);
  const knownScoped = scoped
    ? ([...ctx.surfaces.values()].find(item => actionGatewayHomeId(item.home) === gatewayHome)
      ?? [...ctx.retiring.values()].find(item => actionGatewayHomeId(item.home) === gatewayHome))
    : undefined;
  let rootInFlight = 0;
  for (const state of ctx.mutations.values()) if (state === "in_flight") rootInFlight += 1;
  const activeWork = [...ctx.surfaces.values()].reduce((sum, item) => sum + (item.server.activeWorkCount?.() ?? 0), 0)
    + Math.max(rootInFlight, rootMaintenance.size) + Math.max(ctx.retiring.size, ctx.isSpaceTransitioning() ? 1 : 0);
  sendWebHealth(response, scoped && !entry ? 503 : 200, {
    status: scoped && !entry ? "starting" : "ok", process_id: process.pid, service_process_id: serviceProcessId(),
    desktop_tui: true, active_work: activeWork, space_transitioning: ctx.isSpaceTransitioning(), account_required: !entry,
  }, entry?.token ?? knownScoped?.token ?? ctx.rootToken, url.searchParams.get("challenge"));
}

async function handleSpaceGateway(ctx: SpaceContext, options: WebServerOptions, rootMaintenance: Set<Promise<void>>, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const gatewayHome = request.headers["x-molis-work-home-id"];
  const rootGateway = !gatewayHome || gatewayHome === actionGatewayHomeId(ctx.home);
  const gatewayOperation = rootGateway ? actionGatewayOperation(request) : null;
  if (rootGateway && gatewayOperation === "account.connect") {
    if (!ctx.native(request)) { refuseLocalWebRequest(response); return; }
    if (!authorizeLocalWebRequest(request, response, url, ctx.rootToken, ctx.mutations)) return;
    if (request.method !== "POST") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return; }
    if (ctx.account.preparing()) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account busy", { text_key: "common.error.account-busy" })); return; }
    try { await ctx.account.restore(); await ctx.settleAccount(true); } catch (error) { sendLocalWebRefusal(response, error); return; }
    if (!ctx.account.current()) { refuseSignedOut(response, "workbench.mcp-access.error.sign-in"); return; }
    const selected = ctx.selection(request), entry = ctx.surfaces.get(selected.space.spaceId);
    if (!entry || !ctx.isAccountReady(entry.space.spaceId)) { sendLocalWebRefusal(response, new ActionError("actions.unavailable", "Account unavailable", { text_key: "common.error.account-not-ready" })); return; }
    sendLocalWebJson(response, 200, { homeDirectory: entry.home, controlToken: entry.token });
    return;
  }
  if (ctx.account.preparing()) { sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account switch in progress", { text_key: "common.error.account-switching" })); return; }
  // The local space lives in the installation's own folder, so its Home and the installation's have one name. Only a snapshot is the
  // installation's; everything else is the space's that is open there, like any other space's.
  const entry = gatewayOperation === "home.snapshot" ? undefined
    : [...ctx.surfaces.values()].find(item => actionGatewayHomeId(item.home) === (gatewayHome || actionGatewayHomeId(ctx.home)));
  const active = () => !!entry && [...entry.users.values()].some(valid => valid());
  if (rootGateway && !active()) {
    if (!authorizeLocalWebRequest(request, response, url, ctx.rootToken, ctx.mutations)) return;
    if (request.method !== "POST") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return; }
    if (gatewayOperation !== "home.snapshot") { refuseLocalWebRequest(response); return; }
    const pending = serveHomeSnapshot(request, response, () => readActionGatewayBody(request, "home.snapshot"), ctx.home, options.localHost ?? null);
    rootMaintenance.add(pending);
    try { await pending; } finally { rootMaintenance.delete(pending); }
    return;
  }
  if (entry && active() && secretMatches(entry.token, request.headers["x-molis-work-control-token"])) {
    if (refuseTeamWrite(entry, request, response, url)) return;
    entry.responses.set(response, active);
    response.once("close", () => entry.responses.delete(response));
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method ?? "")) {
      response.once("finish", () => { if (shouldNotifySync(response) && active()) ctx.notifySyncChange(entry.space.spaceId); });
    }
    entry.server.handleRequest(request, response);
    return;
  }
  refuseLocalWebRequest(response);
}

async function handleSpaceSyncRoute(ctx: SpaceContext, selected: SelectedSpace, token: string, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const { session } = selected;
  if (!session) { refuseLocalWebRequest(response); return; }
  const expectedSpace = request.headers["x-molis-sync-space"];
  if (expectedSpace && expectedSpace !== selected.space.spaceId) { sendLocalWebRefusal(response, spaceChangedError()); return; }
  if (!webRequestAuthenticated(request, token)) { sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Account changed", { text_key: "common.error.account-changed" })); return; }
  if (!authorizeLocalWebRequest(request, response, url, token, ctx.mutations)) return;
  if (url.pathname.startsWith("/api/sync/copy/") && ctx.account.preparing()) { respondAccountPreparation(response); return; }
  await serveSpaceSync({
    request, response, url, spaceId: selected.space.spaceId,
    local: selected.space.kind === "local", team: selected.space.kind === "team",
    teamHome: selected.space.kind === "team" ? selected.directory : undefined,
    readOnly: () => ctx.surfaces.get(selected.space.spaceId)?.readOnly() === true,
    expired: () => session.auth.expired(),
    signedIn: () => session.auth.identity() != null,
    service: () => { if (!selected.current?.()) throw spaceChangedError(); return ctx.syncFor(selected, request); },
    copy: () => ctx.copyContextFor(selected, request, response),
  });
  if (request.method === "POST" && url.pathname === "/api/sync/copy/execute" && response.statusCode === 200 && selected.space.kind === "personal") {
    const targetSpaceId = selected.space.spaceId;
    if (!ctx.notifySyncChange(targetSpaceId)) void ctx.resume(request).then(() => { ctx.notifySyncChange(targetSpaceId); });
  }
}

function isTeamOrSpacesRoute(pathname: string): boolean {
  return pathname === "/api/team-workbench" || pathname === "/api/team-projects" || pathname === "/api/team-ai" || pathname === "/api/team-memory" || pathname.startsWith("/api/team-memory/") || pathname === "/api/spaces";
}

/** Signed in already: a request with no session got no further than the sign-in page. */
async function handleSpaceTeamAndSpacesRoute(ctx: SpaceContext, selected: SelectedSpace, token: string, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  if (url.pathname === "/api/team-workbench" || url.pathname === "/api/team-projects" || url.pathname === "/api/team-ai" || url.pathname === "/api/team-memory" || url.pathname.startsWith("/api/team-memory/")) {
    const page = webSurfaceSession();
    if (selected.space.kind !== "team" || !selected.space.teamId || !page || !webRequestAuthenticated(request, token)) { refuseLocalWebRequest(response); return; }
    if (!authorizeLocalWebRequest(request, response, url, token, ctx.mutations)) return;
    const entry = await ctx.surface(selected), valid = ctx.attach(entry, request), lease = selected.session!.auth.accountLease();
    const authority = {
      lease, teamId: selected.space.teamId,
      assertCurrent: () => {
        if (page.aborted) throw spaceChangedError();
        lease.assertCurrent();
        if (ctx.isStopping() || !valid()) throw new ActionError("actions.forbidden", "The team space changed", { text_key: "common.error.account-changed" });
      },
    };
    authority.assertCurrent();
    if (url.pathname === "/api/team-workbench") {
      await handleTeamWorkbench(request,response,url,authority,entry.home,() => entry.teamStatus?.() ?? null);
      if (request.method === "POST" && response.statusCode === 200 && valid()) ctx.notifySyncChange(selected.space.spaceId);
    } else if (url.pathname === "/api/team-projects") {
      await handleTeamProjects(request, response, url, authority);
      if (request.method === "POST" && response.statusCode === 200 && valid()) {
        await ctx.refreshTeam(lease);
        if (valid()) ctx.notifySyncChange(selected.space.spaceId);
      }
    }
    else if (url.pathname === "/api/team-ai") await handleTeamAiHttp(request, response, authority, ctx.home, entry.home, page);
    else await handleTeamMemoryHttp(request, response, url, { ...authority, home: entry.home });
    return;
  }
  if (!authorizeLocalWebRequest(request, response, url, token, ctx.mutations)) return;
  if (request.method !== "GET") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return; }
  const view = url.searchParams.get("view");
  if (view === "teams" || view === "directory") {
    if (!webRequestAuthenticated(request, token)) { refuseLocalWebRequest(response); return; }
    sendLocalWebJson(response, 200, await ctx.teamSpaces(selected, view === "directory"));
    return;
  }
  sendLocalWebJson(response, 200, { current: selected.space, spaces: [ctx.local, accountSpace(selected.session!.auth.accountLease())] });
}

/**
 * The desktop shell calls for itself too (Shelf hotkeys, the drop wheel, clipboard history, a page's files, onboarding uploads). It holds
 * the installation's two owner-only credentials and no account's, so in the signed-in account's space a request that carries both of them
 * carries that space's token from here on: what `account.connect` hands the same two credentials, in one step. One of them alone changes
 * nothing, a request while a switch is being prepared is left to be refused, and every guard after this still judges the request.
 */
function admitDesktopShell(ctx: SpaceContext, selected: SelectedSpace, token: string, request: IncomingMessage): void {
  if (selected.space.kind === "local" || ctx.account.preparing() || !ctx.native(request)
    || !secretMatches(ctx.rootToken, request.headers["x-molis-work-control-token"])) return;
  request.headers["x-molis-work-control-token"] = token;
}

async function handleSpaceWebRequest(
  ctx: SpaceContext,
  options: WebServerOptions,
  server: http.Server,
  { sessions, loginSessions, entrySessions }: SpaceSessionPools,
  rootMaintenance: Set<Promise<void>>,
  accountEntry: AccountEntryRenderer | undefined,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (ctx.isStopping()) { sendLocalWebRefusal(response, new ActionError("actions.unavailable", "Service stopping", { text_key: "common.error.service-stopping" })); return; }
  const url = parseLocalRequestUrl(request.url);
  if (refuseForeignRequest(request, response)) return;
  if (!url) { sendLocalWebRefusal(response, hostErrors.request_path_invalid("Invalid workspace route", { key: "common.error.invalid" })); return; }
  if (request.method === "GET" && url.pathname.startsWith("/projects/") && serveAccountFrameFile(request, response, url, () => {
    const active = ctx.activeSurface();
    if (!active) return undefined;
    const valid = () => ctx.activeSurface() === active && !ctx.account.preparing() && ctx.isAccountReady(active.space.spaceId);
    if (!valid()) return undefined;
    active.responses.set(response, valid);
    response.once("close", () => active.responses.delete(response));
    return active.home;
  })) return;
  if (accountEntry && url.pathname === "/" && request.method === "GET" && request.headers["sec-fetch-site"] === "cross-site" && request.headers["sec-fetch-dest"] === "document" && request.headers.origin === undefined) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": ACCOUNT_PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
    response.end(accountEntry.renderSameOriginEntry()); return;
  }
  if (url.pathname === "/health") { handleSpaceHealth(ctx, request, response, url, rootMaintenance); return; }
  if (url.pathname === ACTION_GATEWAY_PATH) { await handleSpaceGateway(ctx, options, rootMaintenance, request, response, url); return; }
  const selected = ctx.selection(request);
  renewOnWebSessionUse(request, connection => ctx.account.renew(request, connection));
  let token = selected.space.kind === "local" ? ctx.rootToken : ctx.tokenFor(selected);
  const callback = url.pathname === "/account/callback";
  const unifiedCallback = callback && (url.searchParams.has("transactionId") || url.searchParams.has("result"));
  const installationProtocol = ctx.account.protocol.owns(request, url) || (url.pathname.startsWith("/api/account/") && request.headers["x-molis-account-login"] !== undefined);
  const idleEntry = !selected.session && url.pathname === "/" && url.searchParams.get("accountEntry") === "1" && !url.searchParams.has("accountLogin");
  const installationEntry = request.method === "GET" && !!accountEntry && (idleEntry || ctx.account.protocol.entry(url));
  const entryRequest = url.pathname === "/api/personal/login" && url.searchParams.get("entry") === "1" ||
    selected.space.kind === "local" && url.pathname === "/api/personal/login-cancel";
  const apiRequest = url.pathname.startsWith("/api/") || /^\/projects\/[^/]+\/api(?:\/|$)/.test(url.pathname);
  const documentRequest = request.method === "GET" && !apiRequest;
  const protocolToken = installationProtocol && request.headers["x-molis-work-page-session"] !== undefined ? ctx.rootToken : token;
  const accountPath = installationProtocol || url.pathname.startsWith("/api/personal/") || url.pathname === "/account" || (callback && !unifiedCallback);
  if (!accountPath) admitDesktopShell(ctx, selected, token, request);
  const proofScope = installationEntry || entryRequest ? ctx.rootToken : protocolToken;
  if ((entryRequest || installationProtocol) && request.headers["x-molis-work-page-session"] !== undefined) {
    (selected.session ? sessions : entrySessions).bind(request, ctx.rootToken);
    if (!webRequestAuthenticated(request, ctx.rootToken)) loginSessions.bind(request, ctx.rootToken, response);
  } else if (installationEntry || installationProtocol || entryRequest) {
    loginSessions.bind(request, proofScope, response);
  } else if (!selected.session) {
    entrySessions.bind(request, proofScope, documentRequest && accountEntry ? response : undefined);
  } else {
    sessions.bind(request, proofScope, response);
  }
  const address = server.address();
  const origin = loopbackOrigin(address && typeof address === "object" ? address.port : DEFAULT_HOST_PORT);
  if (accountEntry?.asset(request, response, url)) return;
  if (installationEntry && accountEntry) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": ACCOUNT_PAGE_CSP, "x-content-type-options": "nosniff" });
    response.end(accountEntry.render(webPageToken(request), request, url, undefined, ctx.account.cachedCapabilities()?.methods)); return;
  }
  if (url.pathname.startsWith("/api/sync")) { await handleSpaceSyncRoute(ctx, selected, token, request, response, url); return; }
  if (accountPath) {
    const authToken = entryRequest || ctx.native(request) || secretMatches(ctx.rootToken, request.headers["x-molis-work-control-token"]) ? ctx.rootToken : protocolToken;
    if (!authorizeLocalWebRequest(request, response, url, authToken, ctx.mutations)) return;
    if (!await (installationProtocol ? ctx.account.protocol.handle(request, response, url) : ctx.account(request, response, url, origin))) {
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown account route", { text_key: "common.error.endpoint-not-found" }));
    }
    if (url.pathname === "/api/personal/logout" && response.statusCode === 200) revokeWebSession(request);
    ctx.sweep(); await ctx.resume(request); return;
  }
  if (!selected.session) {
    if (unifiedCallback) {
      const entry = ctx.activeSurface();
      if (entry && !ctx.account.preparing() && dispatchNativeAccountCallback(request, response, url, entry, () => ctx.isAccountReady(entry.space.spaceId))) return;
      refuseLocalWebRequest(response); return;
    }
    // Signing in comes first (decision 70, ASR-02): with nobody signed in, the device's own space is as closed as any other, whatever
    // credential the request holds, the desktop shell's pair (S-14) and the installation's control token included.
    if (documentRequest && accountEntry) {
      url.searchParams.delete("accountLogin");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": ACCOUNT_PAGE_CSP, "x-content-type-options": "nosniff" });
      response.end(accountEntry.render(webPageToken(request), request, url, undefined, ctx.account.cachedCapabilities()?.methods));
    } else refuseSignedOut(response);
    return;
  }
  if (ctx.account.preparing()) {
    respondAccountPreparation(response, request.method === "GET" && !url.pathname.startsWith("/api/") && accountEntry ? () => accountEntry.render(webPageToken(request), request, url, readErrorWord("common.error.account-switching")) : undefined);
    return;
  }
  if (!ctx.isAccountReady(selected.space.spaceId)) {
    await ctx.settleAccount();
    if (!ctx.isAccountReady(selected.space.spaceId) || ctx.account.context(request) !== selected.session) throw spaceChangedError();
  }
  token = ctx.tokenFor(selected);
  if (isTeamOrSpacesRoute(url.pathname)) { await handleSpaceTeamAndSpacesRoute(ctx, selected, token, request, response, url); return; }
  const supplied = request.headers["x-molis-work-control-token"];
  if (supplied && !secretMatches(token, supplied)) {
    if (["GET", "HEAD"].includes(request.method ?? "")) sendLocalWebRefusal(response, spaceChangedError());
    else refuseLocalWebRequest(response);
    return;
  }
  // Dispatch an open Home without yielding, so the core's synchronous request guards run before the HTTP parser continues with the body.
  const entry = ctx.surfaces.get(selected.space.spaceId) ?? await ctx.surface(selected), valid = ctx.attach(entry, request);
  dispatchPersonalSurface(entry, request, response, url, valid, ctx.notifySyncChange);
  void ctx.resume(request);
}

/** One public listener. Each scope owns its Host, databases, caches and timers. */
export function createSpaceWebServer(
  options: WebServerOptions,
  createCore: (options: WebServerOptions) => SpaceWebSurface,
  withCatalog?: LocalWebCatalogRunner,
  accountEntry?: AccountEntryRenderer,
): http.Server {
  installHostUiText();
  let server: http.Server;
  const home = resolveConfiguredHome(options.homeDirectory);
  const loginSessions = new WebSessions(home + ":installation-login");
  const entrySessions = new WebSessions(home + ":owner-entry");
  const sessions = new InstallationWebSessions(home, entrySessions);
  const sessionPools: SpaceSessionPools = { sessions, loginSessions, entrySessions };
  options = { ...options, webSessions: sessions };
  const ctx = createSpaceContext(options, createCore, withCatalog, () => server?.address() ?? null);
  const rootMaintenance = new Set<Promise<void>>();
  let timer: ReturnType<typeof setInterval> | undefined, shutdown: (() => Promise<void>) | undefined;
  try {
    server = trackHostListener(http.createServer((request, response) => {
      const requestLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
      void withWebSessionRequest(request, () => runWithLocale(requestLocale, () => runWithMolisWorkHome(ctx.home, () => withCallId(newCallId(), async () => {
        try {
          await handleSpaceWebRequest(ctx, options, server, sessionPools, rootMaintenance, accountEntry, request, response);
        } catch (error) {
          if (!response.headersSent && error instanceof ActionError) { sendLocalWebRefusal(response, error); return; }
          if (!response.headersSent) {
            const fallbackUrl = parseLocalRequestUrl(request.url);
            if (request.method === "GET" && fallbackUrl && !fallbackUrl.pathname.startsWith("/api/") && accountEntry) {
              response.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": ACCOUNT_PAGE_CSP, "x-content-type-options": "nosniff" });
              response.end(accountEntry.render(webPageToken(request), request, fallbackUrl, readErrorWord("common.error.account-not-ready")));
            } else sendLocalWebRefusal(response, new ActionError("space.unavailable", "Space unavailable", { kind: "unavailable", text_key: "common.error.account-not-ready" }));
          } else response.destroy();
        } finally {
          finalizeLocalMutation(response, ctx.mutations);
        }
      }))));
    }));
    bindSpaceSockets(server, sessions, ctx);
    attachHostPresence(server, ctx.home);
    timer = setInterval(ctx.sweep, 1000);
    timer.unref();
    shutdown = awaitWebServerShutdown(server, () => { clearInterval(timer); sessions.close(); loginSessions.close(); entrySessions.close(); ctx.stop(); }, async () => {
      await Promise.allSettled([...rootMaintenance]);
      await ctx.releaseRetired(true);
      await ctx.account.drained();
    });
    return server;
  } catch (error) {
    throw retainInitializationCleanup(error, async () => {
      clearInterval(timer); ctx.stop();
      if (shutdown) await shutdown();
      else if (server) await new Promise<void>((resolve, reject) => server.close(err => {
        if (err && errorCode(err) !== "ERR_SERVER_NOT_RUNNING") reject(err); else resolve();
      }));
    }, "web_initialization_cleanup_failed");
  }
}

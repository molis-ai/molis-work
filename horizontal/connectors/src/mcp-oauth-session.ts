import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { type AuthResult, type OAuthClientProvider, UnauthorizedError, auth, extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { fetchWithinOrigin } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { mcpConnectWait, type McpWaits, validMcpSignInHeader, validMcpWait } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { McpClientError, type McpSession } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { assertSecretStoreWritable, homeKey } from "@molis-ai/molis-work-storage";
import { publicAddress, untilAborted } from "@molis-ai/molis-work-host-base";
import { connectorHost } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import {
  type McpDispatchWatch, inspectMcpSession, MCP_MESSAGE_MAX_CHARS, openMcpProgram, trackMcpDispatch,
} from "./mcp-local.js";
import {
  assertMcpAuthorizationPending, checkMcpOrigin, commitMcpConnection, guardConnectorMcpFetch,
  type McpConfiguration, type McpConnectionBinding, mcpConnectionIdentity, type McpOperationControl, mcpHostSession,
  type McpOperationAuthority, mcpOperationAuthority, type McpRequestOptions, type McpServerConfiguration,
  mcpSourcePin, noOperation, productMcpClientEligible, type resolveMcpServer, type StoredMcpConfiguration,
} from "./mcp-pool.js";
import { beginConnectorAuthorization, checkConnectorSetupSubmission, connectionAuthorization, connectorProductAuth, finishConnectorAuthorization } from "./oauth-authorization.js";
import { mcpAuthentication, mcpServerFor } from "./oauth-declarations.js";
import { type SharedRefresh, type SharedRefreshRun, startSharedRefresh } from "./oauth-refresh.js";
import { assertConnectorCredentialVault, MCP_CALLBACK as CALLBACK, saveConnectorAuthorizationPresentation } from "./service-records.js";
import { type StdioMcpLaunch, stdioMcpLaunch } from "./stdio-mcp-launch.js";
import {
  connectorProtocolSecrets, withConnectorConnections, withConnectorProtocols,
} from "./store-lifecycle.js";

export interface StartMcpConnectionInput {
  serviceId: string; displayName: string; endpoint?: string; clientId?: string; clientSecret?: string;
  token?: string; origin?: string; connectionId?: string; expectedRevision?: string; redirectUri?: string; setupId?: string;
  /** Left out for an address the person typed, the server decides: it lets the connection in, or asks for a sign-in. */
  authentication?: "none" | "bearer" | "oauth";
  signInHeader?: string;
  waits?: McpWaits;
}

export interface McpSessionEnv {
  readonly options: {
    readonly testServers?: Readonly<Record<string, McpServerConfiguration>>;
    /** Tests swap the pinned package of a declared server for a fixture. */
    readonly declaredLaunch?: (launch: StdioMcpLaunch) => StdioMcpLaunch;
  };
  readonly now: () => number;
  readonly serialized: <T>(home: string, id: string, operation: () => Promise<T>) => Promise<T>;
  readonly resolveServer: (home: string, serviceId: string, requested?: string) => ReturnType<typeof resolveMcpServer>;
}

function callbackOrigin(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw connectorErrors["connector.mcp.configuration"]("Invalid local callback origin", { key: "workbench.connectors.error.local-only" }); }
  if (!isLoopbackHttpOrigin(url)) throw connectorErrors["connector.mcp.configuration"]("Invalid local callback origin", { key: "workbench.connectors.error.local-only" });
  return url.origin;
}

function mcpCallback(input: StartMcpConnectionInput, mode: McpConfiguration["mode"]) {
  if (mode === "none" && input.origin === undefined && input.redirectUri === undefined) return { origin: "", redirectUri: "" };
  const origin = callbackOrigin(input.origin ?? ""), redirectUri = input.redirectUri?.trim() || origin + CALLBACK;
  const redirect = new URL(redirectUri);
  if (redirect.username || redirect.password || redirect.search || redirect.hash || (redirect.protocol !== "https:" && redirectUri !== origin + CALLBACK)) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP redirect URI", { key: "workbench.connectors.error.redirect-invalid" });
  return { origin, redirectUri };
}

function checkedConnectionChoices(input: StartMcpConnectionInput): Pick<McpConfiguration, "signInHeader" | "waits"> {
  const signInHeader = input.signInHeader?.trim() || undefined, { waits } = input;
  if ((signInHeader || waits) && input.serviceId !== CUSTOM_MCP_SERVICE) throw connectorErrors["connector.mcp.configuration"]("Sign-in header and waits apply to a typed MCP address only", { key: "common.error.invalid" });
  if (signInHeader && !validMcpSignInHeader(signInHeader)) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP sign-in header name", { key: "workbench.connectors.error.header-name" });
  if (signInHeader && !input.token?.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing MCP sign-in header value", { key: "workbench.connectors.error.header-value" });
  if (waits && !(validMcpWait(waits.connect_timeout_ms) && validMcpWait(waits.idle_timeout_ms))) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP waits", { key: "common.error.invalid" });
  return { ...(signInHeader ? { signInHeader } : {}), ...(waits ? { waits: { connect_timeout_ms: waits.connect_timeout_ms, idle_timeout_ms: waits.idle_timeout_ms } } : {}) };
}

/**
 * The person's connect wait over one whole attempt: finding the sign-in, the handshake and reading what the server offers. Silence at any
 * of them ends the attempt; without a wait only the caller's own signal does. It is over as a timeout is: nobody's authority went with it.
 */
export const connectWait = (waits: McpWaits | undefined, signal?: AbortSignal) => mcpConnectWait(waits?.connect_timeout_ms,
  () => new ActionError("connector.mcp.provider", "MCP server did not answer while connecting", { kind: "timeout", text_key: "workbench.connectors.error.mcp-no-answer", text_args: { seconds: (waits?.connect_timeout_ms ?? 0) / 1000 } }), signal);
export type ConnectWait = ReturnType<typeof connectWait>;

/**
 * The app the person registered for a connection, kept with it so that signing in again does not ask for it again. An app the server
 * registered by itself carries its return addresses and is registered anew.
 */
function ownRegisteredApp(home: string, connectionId: string): string | undefined {
  const raw = connectorProtocolSecrets(home, connectionId).get("client");
  return raw && !("redirect_uris" in (JSON.parse(raw) as OAuthClientInformationMixed)) ? raw : undefined;
}

const refusalStatus = (error: unknown) =>
  error instanceof McpClientError && (error.http_status === 401 || error.http_status === 403) ? error.http_status : undefined;

/** An address without a current MCP server says so; a typed sign-in that was turned down marks its own field instead of blaming the address. */
function refusedSignIn(error: unknown, config: McpConfiguration): unknown {
  if (error instanceof McpClientError && (error.http_status === 404 || error.http_status === 405)) {
    return connectorErrors["connector.mcp.configuration"]("Address does not answer as an MCP server", { key: "workbench.connectors.error.mcp-address" }, { http_status: error.http_status });
  }
  const status = config.mode === "bearer" ? refusalStatus(error) : undefined;
  if (status === undefined) return error;
  return connectorErrors["connector.mcp.authorization"]("MCP server refused the sign-in", config.signInHeader
    ? { key: "workbench.connectors.error.header-refused", args: { header: config.signInHeader, status } }
    : { key: "workbench.connectors.error.mcp-refused", args: { status } }, { http_status: status });
}

/**
 * The server decides how to sign in to an address the person only typed: it lets the connection in, or it asks and its own sign-in page
 * follows. A page that takes registered apps only needs the app's client ID; no page at all needs the header.
 */
async function connectUndecided(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, state: string, control: McpRequestOptions) {
  try { return await useMcpSession(env, home, config, authority, inspectMcpSession, state, control); }
  catch (error) { if (refusalStatus(error) !== 401) throw error; }
  config.mode = "oauth";
  try { return await useMcpSession(env, home, config, authority, inspectMcpSession, state, control); }
  catch (error) {
    control.signal?.throwIfAborted();
    if (error instanceof ActionError) throw error;
    const page = config.discovery?.authorizationServerMetadata;
    if (page && !page.registration_endpoint) throw connectorErrors["connector.mcp.authorization"]("MCP sign-in page takes registered apps only", { key: "workbench.connectors.error.client-needed" }, { http_status: 401 });
    throw connectorErrors["connector.mcp.authorization"]("MCP server asks for a sign-in it offers no page for", { key: "workbench.connectors.error.sign-in-needed" }, { http_status: 401 });
  }
}

/** The answer read whole, up to the size of one message. */
async function boundedAnswer(response: Response): Promise<Response> {
  const reader = response.body?.getReader();
  if (!reader) return response;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > MCP_MESSAGE_MAX_CHARS) { void reader.cancel().catch(() => {}); throw new McpClientError("too_large"); }
    parts.push(part.value);
  }
  return new Response(Buffer.concat(parts), { status: response.status, statusText: response.statusText, headers: response.headers });
}

function readOAuthCredential<T extends { issuer?: string }>(raw: string | null, allowUnbound = false): T | undefined {
  if (!raw) return undefined;
  const credential = JSON.parse(raw) as T;
  if (!allowUnbound && !credential.issuer?.trim()) throw connectorErrors["connector.mcp.authorization"]("MCP credentials lack an issuer", { key: "workbench.connectors.error.issuer-missing" });
  return credential;
}

/** Checks vault writability before SDK `auth()` issues any registration, token exchange, or refresh request (S-upgrade-too-new-untouched). */
function storedClient(home: string, secrets: ReturnType<typeof connectorProtocolSecrets>, stdio: boolean): OAuthClientInformationMixed | undefined {
  if (!stdio) assertSecretStoreWritable(home);
  return readOAuthCredential<OAuthClientInformationMixed>(secrets.get("client"), stdio);
}

function bindStagedOAuthClient(secrets: ReturnType<typeof connectorProtocolSecrets>, issuer: string, staged: boolean): void {
  const raw = staged ? secrets.get("client") : null;
  if (!raw) return;
  const client = JSON.parse(raw) as OAuthClientInformationMixed;
  if (!client.issuer) secrets.put("client", JSON.stringify({ ...client, issuer }));
}

// ---------------------------------------------------------------------------
// MCP OAuth session, S-95 shared renewal & signed fetch
// ---------------------------------------------------------------------------

export function createMcpOAuthSession(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, state?: string, operation: () => McpRequestOptions = noOperation, answered: () => void = () => {}, settle?: () => Promise<() => void>) {
  const secrets = connectorProtocolSecrets(home, config.sessionId);
  const checkActive = () => {
    const control = operation();
    control.signal?.throwIfAborted();
    if (state) assertMcpAuthorizationPending(home, state, env.now());
    authority.check();
    requireSynchronous(control.assertCurrent?.());
  };
  let authorizationUrl: string | undefined;
  const saveDiscovery = () => {
    if (state) { checkActive(); withConnectorProtocols(home, store => store.update(state, config)); return; }
    if (config.sessionId !== config.connectionId) return;
    checkActive();
    withConnectorProtocols(home, store => {
      const saved = store.get<McpConfiguration>(config.connectionId);
      if (!saved) return;
      const { discovery: _, ...rest } = saved;
      store.save(config.discovery === undefined ? rest : { ...rest, discovery: config.discovery } as McpConfiguration);
    });
  };
  const oauth: OAuthClientProvider = {
    redirectUrl: config.redirectUri,
    get clientMetadata() {
      const client = oauth.clientInformation() as OAuthClientInformationMixed | undefined;
      return { client_name: "Molis", client_uri: "https://molis.ai", redirect_uris: [config.redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: client?.client_secret ? "client_secret_post" : "none" };
    },
    state: () => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization state expired", { key: "workbench.connectors.error.authorization-ended" }); return state; },
    clientInformation: () => { checkActive(); return storedClient(home, secrets, Boolean(authority.server.stdio)); },
    saveClientInformation: client => { checkActive(); secrets.put("client", JSON.stringify(client)); },
    tokens: () => { checkActive(); return readOAuthCredential<OAuthTokens>(secrets.get("oauth")); },
    saveTokens: async tokens => {
      const mayKeep = await settle?.();
      mayKeep?.(); checkActive();
      secrets.put("oauth", JSON.stringify(tokens));
      secrets.put("access", tokens.access_token);
      if (tokens.expires_in !== undefined) secrets.put("expires", String(env.now() + tokens.expires_in * 1000));
      else secrets.delete("expires");
    },
    saveCodeVerifier: verifier => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" }); secrets.put("verifier", verifier); },
    codeVerifier: () => { checkActive(); const verifier = secrets.get("verifier"); if (!verifier) throw connectorErrors["connector.mcp.authorization"]("Missing MCP authorization verifier", { key: "workbench.connectors.error.reconnect" }); return verifier; },
    redirectToAuthorization: url => {
      checkActive();
      if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
      checkMcpOrigin(url, authority.oauthOrigins);
      const local = url.origin === new URL(config.endpoint).origin && (env.options.testServers || config.serviceId === CUSTOM_MCP_SERVICE && isLoopbackHttpUrl(url));
      const host = url.hostname.replace(/^\[|\]$/gu, "");
      if (url.username || url.password || (url.protocol !== "https:" && !local) || (url.protocol === "https:" && !env.options.testServers && isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.authorization"]("Invalid MCP authorization URL", { key: "workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry" });
      authorizationUrl = url.href;
    },
    discoveryState: () => { checkActive(); return config.discovery; },
    saveDiscoveryState: discovery => {
      checkActive();
      if (authority.oauthOrigins) {
        const metadata = discovery.authorizationServerMetadata;
        for (const address of [discovery.authorizationServerUrl, metadata?.authorization_endpoint, metadata?.token_endpoint, metadata?.registration_endpoint]) {
          if (address) checkMcpOrigin(new URL(address), authority.oauthOrigins);
        }
      }
      bindStagedOAuthClient(secrets, discovery.authorizationServerUrl, Boolean(state));
      config.discovery = discovery;
      saveDiscovery();
    },
    invalidateCredentials: async scope => {
      const mayKeep = await settle?.();
      mayKeep?.(); checkActive();
      if (scope === "all" || scope === "tokens") for (const name of ["oauth", "access", "expires"]) secrets.delete(name);
      if (scope === "all" || scope === "client") secrets.delete("client");
      if (scope === "all" || scope === "verifier") secrets.delete("verifier");
      if (scope === "all" || scope === "discovery") { delete config.discovery; saveDiscovery(); }
    },
  };
  const send = guardConnectorMcpFetch(config, authority, checkActive, operation, Boolean(env.options.testServers));
  const reached: typeof fetch = async (input, init) => { const response = await send(input, init); answered(); return response; };
  /** What a sign-in reads: discovery, registration and tokens. The SDK reads each answer whole, so it is bounded here (L5-16). */
  const signIn: typeof fetch = async (input, init) => boundedAnswer(await reached(input, init));
  /** Signs in again as this connection: during its authorization by itself, afterwards for everyone who uses it. */
  const renew = (asked: McpSignInAsked = {}): Promise<AuthResult> => state ? auth(oauth, { serverUrl: config.endpoint, ...asked, fetchFn: signIn })
    : renewMcpSignIn(env, home, config, authority, operation, answered, asked);
  return { oauth, secrets, checkActive, authorizationUrl: () => authorizationUrl, fetch: reached, signIn, renew };
}

export type McpOAuthSession = ReturnType<typeof createMcpOAuthSession>;
/** What a server that refused a request said to sign in with. */
interface McpSignInAsked { readonly resourceMetadataUrl?: URL; readonly scope?: string }

const renewals = new Map<string, SharedRefresh<AuthResult>>();
const RENEWAL_REQUEST_MS = 25_000;

/**
 * Renews a connection's expired sign-in, once for everyone who waits for it. A refresh token is often good for one use, so a renewal that was sent
 * goes on by its own clock when its callers stop, and its tokens are kept: the connection stays signed in. When a caller lost its authority meanwhile,
 * or the connection was turned off, signed in again or changed, nothing of the answer is kept (S-95).
 */
async function renewMcpSignIn(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, operation: () => McpRequestOptions,
  answered: () => void, asked: McpSignInAsked): Promise<AuthResult> {
  const held = operation(), signal = held.signal ?? new AbortController().signal;
  const call = { signal, beforeEffect: async () => { await held.beforeDispatch?.(); }, current: () => {
    requireSynchronous(held.assertCurrent?.());
    // Another control is in its place once the operation is over; one that refuses says the session was withdrawn.
    const now = operation();
    if (now !== held) requireSynchronous(now.assertCurrent?.());
  } };
  const key = JSON.stringify([homeKey(home), config.connectionId]);
  let going = renewals.get(key);
  while (going && !going.open) { await untilAborted(going.done, signal); going = renewals.get(key); }
  if (going) return untilAborted(going.join(call), signal);
  const started = startSharedRefresh(call, refresh => sendRenewal(env, home, config, authority, refresh, answered, asked));
  renewals.set(key, started);
  void started.done.then(() => { if (renewals.get(key) === started) renewals.delete(key); });
  return untilAborted(started.first, signal);
}

async function sendRenewal(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, refresh: SharedRefreshRun,
  answered: () => void, asked: McpSignInAsked): Promise<AuthResult> {
  const read = { authorization: connectionAuthorization(home, config.connectionId), token: connectorProtocolSecrets(home, config.sessionId).get("oauth") };
  const dispatch = trackMcpDispatch();
  // Up to the moment the refresh token leaves it is the callers' request; from then on only the connection itself is asked about.
  const control: McpRequestOptions = { beforeDispatch: () => refresh.control.beforeEffect(), assertCurrent: () => { if (!dispatch.dispatched()) refresh.control.current(); }, dispatch };
  // Asked once more right before anything is written, with no wait in between.
  const mayKeep = () => {
    if (refresh.outcome() === "discard") throw connectorErrors["connector.mcp.authorization"]("Renewal callers lost authorization", { key: "workbench.connectors.error.refresh-withdrawn" });
    if (connectorProtocolSecrets(home, config.sessionId).get("oauth") !== read.token || connectionAuthorization(home, config.connectionId) !== read.authorization)
      throw connectorErrors["connector.mcp.authorization"]("Connection reauthorized during renewal", { key: "workbench.connectors.error.reauthorized" });
  };
  const settle = async () => { await refresh.settle(); return mayKeep; };
  const session = createMcpOAuthSession(env, home, config, authority, undefined, () => control, answered, settle);
  return auth(session.oauth, { serverUrl: config.endpoint, ...asked, fetchFn: (input, init) => session.signIn(input, { ...init, signal: AbortSignal.timeout(RENEWAL_REQUEST_MS) }) });
}

export async function refreshRemoteMcp(now: () => number, config: McpConfiguration, session: McpOAuthSession, state?: string): Promise<string | undefined> {
  const expires = Number(session.secrets.get("expires"));
  if (config.mode === "oauth" && ((state && !session.secrets.get("access")) || (expires > 0 && expires <= now() + 30_000))) {
    await session.renew();
    session.checkActive();
    return session.authorizationUrl();
  }
}

/**
 * Signs each request in as the connection does. An expired sign-in is renewed and the refused request sent once more; a server that asks for
 * more than was granted gets one new sign-in for it. The event stream is an extra, so a refusal there renews nothing.
 */
function signedFetch(config: McpConfiguration, authority: McpOperationAuthority, session: McpOAuthSession): typeof fetch {
  const send = fetchWithinOrigin(session.fetch);
  const token = config.mode === "bearer" ? session.secrets.get("access") : null;
  if (config.mode === "bearer" && !token) throw connectorErrors["connector.mcp.authorization"]("Missing MCP bearer token", { key: "workbench.connectors.error.reconnect" });
  let renewed = false, scopeAsked: string | undefined;
  const signed: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers), access = config.mode === "oauth" ? (await session.oauth.tokens())?.access_token : token;
    if (access) headers.set(config.signInHeader ?? "Authorization", config.signInHeader ? access : `${config.mode === "oauth" ? "Bearer" : authority.server.tokenScheme ?? "Bearer"} ${access}`);
    const response = await send(input as string, { ...init, headers });
    if (response.ok) { renewed = false; scopeAsked = undefined; }
    if (config.mode !== "oauth" || init?.method !== "POST" || response.status !== 401 && response.status !== 403) return response;
    const challenge = response.headers.get("www-authenticate"), { resourceMetadataUrl, scope, error } = extractWWWAuthenticateParams(response);
    if (response.status === 401 ? renewed : error !== "insufficient_scope" || scopeAsked === challenge) return response;
    if (response.status === 401) renewed = true; else scopeAsked = challenge ?? undefined;
    await response.body?.cancel();
    if (await session.renew({ resourceMetadataUrl, scope }) !== "AUTHORIZED") throw new UnauthorizedError();
    return signed(input, init);
  };
  return signed;
}

export async function openRemoteMcp(home: string, config: McpConfiguration, authority: McpOperationAuthority, session: McpOAuthSession, wait: ConnectWait,
  events: Partial<Pick<McpConnectionBinding, "changed" | "ended">> = {}): Promise<{ session?: McpSession; authorizationUrl?: string }> {
  const signed = signedFetch(config, authority, session);
  wait.signal.throwIfAborted();
  try {
    const opened = await connectorHost().mcp.openRemote(home, { endpoint: config.endpoint, fetch: signed, signal: wait.signal,
      max_message_chars: MCP_MESSAGE_MAX_CHARS, idle_timeout_ms: config.waits?.idle_timeout_ms, onNotification: listingChanged(events), onEnded: () => events.ended?.() });
    try { session.checkActive(); } catch (error) { await opened.close(); throw error; }
    return { session: opened };
  } catch (error) {
    if (session.authorizationUrl()) return { authorizationUrl: session.authorizationUrl() };
    throw wait.failure() ?? error;
  }
}

/** What was listed no longer holds once the server says so. */
export const listingChanged = (events: Partial<Pick<McpConnectionBinding, "changed">>) => (method: string) => {
  if (method === "notifications/tools/list_changed" || method === "notifications/resources/list_changed") events.changed?.();
};

function resolveStdioLaunch(authority: McpOperationAuthority, config: McpConfiguration, session: McpOAuthSession) {
  const info = session.oauth.clientInformation() as OAuthClientInformationMixed | undefined;
  if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("Missing local MCP client credentials", { key: "workbench.connectors.error.app-required" });
  return stdioMcpLaunch(authority.server.stdio!, { client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") });
}

type SessionUse<T> = (session: McpSession, wait: ConnectWait) => Promise<T>;

export async function useMcpSession<T>(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, run: SessionUse<T>, state?: string, control: McpRequestOptions = {}): Promise<{ result?: T; authorizationUrl?: string }> {
  const wait = connectWait(config.waits, control.signal), attempt: McpRequestOptions = { ...control, signal: wait.signal };
  const session = createMcpOAuthSession(env, home, config, authority, state, () => attempt, wait.answered);
  try { return await useMcpAttempt(env, home, config, authority, run, session, wait, state, control); }
  catch (error) { throw wait.failure() ?? error; }
  finally { wait.done(); }
}

async function useMcpAttempt<T>(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, run: SessionUse<T>, session: McpOAuthSession,
  wait: ConnectWait, state: string | undefined, control: McpRequestOptions): Promise<{ result?: T; authorizationUrl?: string }> {
  const { signal } = wait;
  signal.throwIfAborted(); session.checkActive();
  let opened: { session?: McpSession; authorizationUrl?: string };
  if (authority.server.stdio) {
    opened = { session: await openDeclaredProgram(env, home, config, authority, session, control, () => ({ assertCurrent: session.checkActive, dispatch: control.dispatch }), { signal }) };
  } else {
    const authorizationUrl = await refreshRemoteMcp(env.now, config, session, state);
    opened = authorizationUrl ? { authorizationUrl } : await openRemoteMcp(home, config, authority, session, wait);
  }
  if (!opened.session) return { authorizationUrl: opened.authorizationUrl };
  try {
    const result = await run(opened.session, wait);
    session.checkActive();
    signal.throwIfAborted();
    return { result };
  } catch (error) {
    if (session.authorizationUrl()) return { authorizationUrl: session.authorizationUrl() };
    throw error;
  } finally { await opened.session.close().catch(() => {}); }
}

/** A server a plugin declares as a package of the release, run by the Host's own Node (`stdio-mcp-launch.ts`). */
export async function openDeclaredProgram(env: McpSessionEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, session: McpOAuthSession, control: McpOperationControl,
  current: () => McpDispatchWatch, events: { signal?: AbortSignal } & Partial<Pick<McpConnectionBinding, "changed" | "ended">>): Promise<McpSession> {
  const pinned = resolveStdioLaunch(authority, config, session), launch = env.options.declaredLaunch?.(pinned) ?? pinned;
  await control.beforeDispatch?.();
  events.signal?.throwIfAborted();
  session.checkActive();
  requireSynchronous(control.assertCurrent?.());
  const opened = await openMcpProgram(home, { executable: launch.command, args: launch.args, cwd: null, environment: launch.env, isolation: "if-available", own_folder: config.connectionId, own_home: true,
    signal: events.signal, onNotification: listingChanged(events), onEnded: () => events.ended?.() }, current);
  try { session.checkActive(); } catch (error) { await opened.close(); throw error; }
  return opened;
}

// ---------------------------------------------------------------------------
// MCP authorization start & callback completion (S-37, S-75, S-104)
// ---------------------------------------------------------------------------

export function startMcpConnectionImpl(env: McpSessionEnv, home: string, input: StartMcpConnectionInput, control: McpRequestOptions = {}) {
  return env.serialized(home, input.connectionId ?? "new", async () => {
    control.signal?.throwIfAborted();
    const resolved = await env.resolveServer(home, input.serviceId, input.endpoint);
    const { endpoint, server } = resolved;
    const displayName = input.displayName?.trim();
    if (!displayName) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
    const token = input.token?.trim();
    if (token && (token.length < 8 || token.length > 16_384 || /[\r\n]/u.test(token))) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP bearer token format", { key: "workbench.connectors.error.key-invalid" });
    const undecided = input.serviceId === CUSTOM_MCP_SERVICE && input.authentication === undefined && !token && !input.clientId?.trim();
    const mode = undecided ? "none" : mcpAuthentication(input, server), choices = checkedConnectionChoices(input);
    const { origin, redirectUri } = mcpCallback(input, mode);
    if (resolved.owner && server.stdio) assertConnectorCredentialVault(home);
    else if (resolved.owner) {
      if (mode === "oauth" && redirectUri !== origin + CALLBACK) throw connectorErrors["connector.mcp.authorization"]("MCP requires the registered local redirect", { key: "workbench.connectors.error.redirect-local" });
      if (mode !== "oauth" && (input.clientId?.trim() || input.clientSecret?.trim())) throw connectorErrors["connector.mcp.authorization"]("Client credentials supplied outside OAuth", { key: "workbench.connectors.error.app-unsupported" });
      if (mode !== "none") assertConnectorCredentialVault(home);
    }
    const connectionId = input.connectionId ?? randomUUID();
    const config: McpConfiguration = { connectionId, serviceId: input.serviceId, protocol: "mcp", displayName, endpoint, redirectUri,
      sessionId: randomUUID(), mode, transport: "http", ...(server.tokenScheme ? { tokenScheme: server.tokenScheme } : {}), ...choices };
    if (resolved.owner) {
      config.source = mcpSourcePin(resolved.owner, endpoint, mode);
      config.sourceGeneration = mcpHostSession + resolved.owner.installation_generation;
    }
    const authority = mcpOperationAuthority(config, resolved, true);
    authority.check(); control.signal?.throwIfAborted();
    const originalDefault = resolved.owner ? mcpServerFor(resolved.owner.method) : undefined;
    if (!server.stdio && server.auth !== "none" && !input.clientId?.trim() && !input.clientSecret?.trim() && !token &&
      endpoint === originalDefault?.endpoint && (!input.endpoint || input.endpoint === originalDefault.endpoint) && productMcpClientEligible(input.serviceId, resolved.owner)) {
      const product = connectorProductAuth(input.serviceId, "mcp");
      if (product) input = { ...input, clientId: product.clientId, clientSecret: product.clientSecret };
    }
    await control.beforeDispatch?.(); control.signal?.throwIfAborted(); authority.check();
    checkConnectorSetupSubmission(home, input.setupId, { service_id: input.serviceId, method: "mcp", endpoint, authentication: mode, transport: "http", connection_id: input.connectionId });
    if (mode === "oauth" && server.registration === "manual" && !input.clientId?.trim()) throw connectorErrors["connector.mcp.configuration"]("MCP requires a registered OAuth client", { key: "workbench.connectors.error.client-id" });
    if (input.connectionId !== undefined) {
      const previous = withConnectorConnections(home, (store, read) => {
        const row = store.get(connectionId), original = read<StoredMcpConfiguration>(connectionId);
        if (!row || row.auth_method !== "mcp" || !original || original.protocol !== "mcp" || row.updated_at !== input.expectedRevision
          || mcpConnectionIdentity(original) !== mcpConnectionIdentity(config)) {
          throw connectorErrors["connector.mcp.configuration"]("MCP reauthorization requires the original connection, target and revision", { key: "workbench.connectors.error.mcp-new" });
        }
        return row;
      }, "required");
      config.previousRevision = previous.updated_at;
      config.previousDisconnectedAt = previous.disconnected_at;
      config.displayName = previous.display_name;
    }
    const secrets = connectorProtocolSecrets(home, config.sessionId);
    if (token) secrets.put("access", token);
    const app = input.clientId?.trim() ? JSON.stringify({ client_id: input.clientId.trim(), ...(input.clientSecret?.trim() ? { client_secret: input.clientSecret.trim() } : {}) })
      : mode === "oauth" && input.connectionId !== undefined ? ownRegisteredApp(home, connectionId) : undefined;
    if (app) secrets.put("client", app);
    const state = withConnectorProtocols(home, store => store.begin(origin, config, env.now()));
    const authorizationId = beginConnectorAuthorization(home, state, connectionId, input.serviceId, env.now(), input.setupId);
    try {
      const connected = undecided ? await connectUndecided(env, home, config, authority, state, control)
        : await useMcpSession(env, home, config, authority, inspectMcpSession, state, control);
      authority.check(); assertMcpAuthorizationPending(home, state, env.now());
      if (connected.authorizationUrl) { withConnectorProtocols(home, store => store.update(state, config)); saveConnectorAuthorizationPresentation(home, authorizationId, { authorization_url: connected.authorizationUrl }); return { connectionId, authorizationId, authorizationUrl: connected.authorizationUrl }; }
      if (!connected.result) throw connectorErrors["connector.mcp.provider"]("MCP initialization incomplete", { key: "workbench.connectors.error.mcp-failed" });
      if (config.mode === "oauth" && !secrets.get("access")) throw connectorErrors["connector.mcp.authorization"]("MCP authorization returned no access token", { key: "workbench.connectors.error.auth-permissions" });
      await control.beforeDispatch?.(); control.signal?.throwIfAborted();
      commitMcpConnection(home, config, state, env.now(), authority.commit, authority.source);
      withConnectorProtocols(home, store => store.discard(state));
      return { connectionId, authorizationId, ...connected.result };
    } catch (error) {
      finishConnectorAuthorization(home, state, "failed"); withConnectorProtocols(home, store => store.discard(state)); secrets.clear();
      if (server.stdio && input.connectionId === undefined) await connectorHost().mcp.forgetProgram(home, connectionId).catch(() => {});
      throw refusedSignIn(error, config);
    }
  });
}

export async function completeMcpAuthorizationImpl(env: McpSessionEnv, home: string, input: { state?: string; code?: string; origin: string; returnedUrl?: string; error?: string; callback?: string }) {
  const returned = input.returnedUrl ? new URL(input.returnedUrl) : null;
  const state = returned?.searchParams.get("state") || input.state || "";
  const code = returned?.searchParams.get("code") || input.code || "";
  let config: McpConfiguration;
  try { config = withConnectorProtocols(home, store => store.consume<McpConfiguration>(state, callbackOrigin(input.origin), env.now(), "mcp")).configuration; }
  catch { throw connectorErrors["connector.mcp.authorization"]("MCP authorization session is invalid or no longer usable", { key: "workbench.connectors.error.mcp-session" }); }
  return env.serialized(home, config.connectionId, async () => {
    try {
      const resolved = await env.resolveServer(home, config.serviceId, config.endpoint);
      const authority = mcpOperationAuthority(config, resolved, true);
      let wait: ConnectWait | undefined, attempt: McpRequestOptions = {};
      const session = createMcpOAuthSession(env, home, config, authority, state, () => attempt, () => wait?.answered());
      session.checkActive();
      if (config.protocol !== "mcp") throw connectorErrors["connector.mcp.authorization"]("MCP callback protocol mismatch", { key: "workbench.connectors.error.authorization-method" });
      const callback = returned ? returned.origin + returned.pathname : input.callback ?? input.origin + CALLBACK;
      if (callback !== config.redirectUri || returned?.username || returned?.password || returned?.hash) throw connectorErrors["connector.mcp.authorization"]("MCP redirect URI mismatch", { key: "workbench.connectors.error.redirect-mismatch" });
      if (input.error || returned?.searchParams.get("error")) throw connectorErrors["connector.mcp.authorization"]("MCP authorization cancelled or refused", { key: "workbench.connectors.error.authorization-denied" });
      if (!code.trim()) throw connectorErrors["connector.mcp.authorization"]("Missing MCP authorization code", { key: "workbench.connectors.error.code-missing" });
      wait = connectWait(config.waits); attempt = { signal: wait.signal };
      try { await auth(session.oauth, { serverUrl: config.endpoint, authorizationCode: code, fetchFn: session.signIn }); }
      catch (error) { throw wait.failure() ?? error; }
      finally { wait.done(); }
      const connected = await useMcpSession(env, home, config, authority, inspectMcpSession, state);
      if (!connected.result) throw connectorErrors["connector.mcp.authorization"]("MCP authorization incomplete", { key: "workbench.connectors.error.authorization-incomplete" });
      commitMcpConnection(home, config, state, env.now(), authority.commit, authority.source);
      return { connectionId: config.connectionId, serviceId: config.serviceId, ...connected.result };
    } catch (error) {
      finishConnectorAuthorization(home, state, (input.error || returned?.searchParams.get("error")) === "access_denied" ? "cancelled" : "failed");
      throw error;
    } finally { withConnectorProtocols(home, store => store.discard(state)); }
  });
}

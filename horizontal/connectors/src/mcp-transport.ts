import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { type AuthResult, type OAuthClientProvider, UnauthorizedError, auth, extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { fetchWithinOrigin } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { type ActionCallContext, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { mcpConnectWait, type McpWaits, validMcpSignInHeader, validMcpWait } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { type CallPrincipal, capability, mcpActionReference, type PermissionRevokedEvent, permissionSubjectOf, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { McpClientError, type McpSession } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { assertSecretStoreWritable } from "@molis-ai/molis-work-storage";
import { publicAddress, untilAborted } from "@molis-ai/molis-work-host-base";
import { connectorHost } from "./connector-host.js";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, connectorMcpProviderId, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_PERMISSION } from "./connector-permissions.js";
import {
  type McpDispatchWatch, inspectMcpSession, localMcpConnectionState, localMcpFailure, MCP_MESSAGE_MAX_CHARS, type McpInspection, mcpResult, openLocalMcpSession, openMcpProgram,
  trackMcpDispatch, UnusableMcpResult,
} from "./mcp-local.js";
import {
  activeMcpOperation, assertMcpAuthorizationPending, checkMcpOrigin, commitMcpConnection, createMcpConnectionPool, guardConnectorMcpFetch,
  type McpConfiguration, type McpConnectionBinding, mcpConnectionIdentity, type McpOperationControl, mcpCredentialBridge, mcpHostSession, type McpIdleRelease,
  type McpOperationAuthority, mcpOperationAuthority, type McpRequestOptions, type McpServerConfiguration, type McpSessionOwner, type McpSessionView,
  mcpSourcePin, mcpWithdrawalOf, noOperation, type OpenedMcpConnection, type PooledMcpConnection, productMcpClientEligible, resolveMcpServer,
  type StoredMcpConfiguration,
} from "./mcp-pool.js";
import { beginConnectorAuthorization, checkConnectorSetupSubmission, connectionAuthorization, connectorProductAuth, finishConnectorAuthorization } from "./oauth-authorization.js";
import { mcpAuthentication, mcpServerFor } from "./oauth-declarations.js";
import { type SharedRefresh, type SharedRefreshRun, startSharedRefresh } from "./oauth-refresh.js";
import { assertConnectorCredentialVault, MCP_CALLBACK as CALLBACK, saveConnectorAuthorizationPresentation } from "./service-records.js";
import { type StdioMcpLaunch, stdioMcpLaunch } from "./stdio-mcp-launch.js";
import {
  connectorProtocolSecrets, createSerializedQueue, mcpInputFingerprint, withConnectorConnections, withConnectorProtocols, withConnectorRequest,
} from "./store-lifecycle.js";

export interface StartMcpConnectionInput {
  serviceId: string; displayName: string; endpoint?: string; clientId?: string; clientSecret?: string;
  token?: string; origin?: string; connectionId?: string; expectedRevision?: string; redirectUri?: string; setupId?: string;
  /** Left out for an address the person typed, the server decides: it lets the connection in, or asks for a sign-in. */
  authentication?: "none" | "bearer" | "oauth";
  signInHeader?: string;
  waits?: McpWaits;
}

export const MCP_PERSON_SUBJECT = "person";

interface McpToolRequestOptions extends McpRequestOptions {
  expectedInputFingerprint?: string;
  onInspection?(inspection: McpInspection): void;
}

interface ConnectorMcpHostOptions {
  testServers?: Readonly<Record<string, McpServerConfiguration>>;
  now?: () => number;
  /** Tests swap the pinned package of a declared server for a fixture. */
  declaredLaunch?: (launch: StdioMcpLaunch) => StdioMcpLaunch;
  idleRelease?: McpIdleRelease;
}

interface McpHostEnv {
  readonly options: ConnectorMcpHostOptions;
  readonly now: () => number;
  readonly pool: ReturnType<typeof createMcpConnectionPool>;
  readonly serialized: <T>(home: string, id: string, operation: () => Promise<T>) => Promise<T>;
  readonly resolveServer: (home: string, serviceId: string, requested?: string) => ReturnType<typeof resolveMcpServer>;
  readonly active: (home: string, id: string) => ReturnType<typeof activeMcpOperation>;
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
const connectWait = (waits: McpWaits | undefined, signal?: AbortSignal) => mcpConnectWait(waits?.connect_timeout_ms,
  () => new ActionError("connector.mcp.provider", "MCP server did not answer while connecting", { kind: "timeout", text_key: "workbench.connectors.error.mcp-no-answer", text_args: { seconds: (waits?.connect_timeout_ms ?? 0) / 1000 } }), signal);
type ConnectWait = ReturnType<typeof connectWait>;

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
async function connectUndecided(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, state: string, control: McpRequestOptions) {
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

function safeError(error: unknown, refusal?: number): ActionError {
  const connectionRefusal = error instanceof ActionError && error.code.startsWith("connector.connection.") && Object.hasOwn(connectorErrors, error.code);
  if (error instanceof ActionError && !connectionRefusal) return error;
  if (error instanceof UnauthorizedError) return connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.mcp-reauthorize" });
  if (error instanceof McpClientError && error.failure === "too_large") {
    return connectorErrors["connector.mcp.provider"]("MCP message exceeds the size limit", { key: "workbench.connectors.error.response-limit", args: { limit: MCP_MESSAGE_MAX_CHARS / 1024 / 1024 } });
  }
  const answer = !(error instanceof McpClientError) ? undefined : error.http_status !== undefined ? { http_status: error.http_status }
    : refusal !== undefined && error.jsonrpc_code === refusal ? { jsonrpc_code: refusal } : undefined;
  return connectorErrors["connector.mcp.provider"]("MCP request failed", { key: "workbench.connectors.error.mcp-failed" }, answer);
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

function refusalNow(check: () => void): ActionError | undefined {
  try { check(); return undefined; }
  catch (error) { return error instanceof ActionError ? error : undefined; }
}

function keepsConnection(error: unknown): boolean {
  if (error instanceof McpClientError) return error.jsonrpc_code !== undefined;
  return error instanceof UnusableMcpResult || error instanceof ActionError && error.code.startsWith("actions.");
}

// ---------------------------------------------------------------------------
// Decomposed MCP host operations
// ---------------------------------------------------------------------------

function createMcpOAuthSession(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, state?: string, operation: () => McpRequestOptions = noOperation, answered: () => void = () => {}, settle?: () => Promise<() => void>) {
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

type McpOAuthSession = ReturnType<typeof createMcpOAuthSession>;
/** What a server that refused a request said to sign in with. */
interface McpSignInAsked { readonly resourceMetadataUrl?: URL; readonly scope?: string }

const renewals = new Map<string, SharedRefresh<AuthResult>>();
const RENEWAL_REQUEST_MS = 25_000;

/**
 * Renews a connection's expired sign-in, once for everyone who waits for it. A refresh token is often good for one use, so a renewal that was sent
 * goes on by its own clock when its callers stop, and its tokens are kept: the connection stays signed in. When a caller lost its authority meanwhile,
 * or the connection was turned off, signed in again or changed, nothing of the answer is kept (S-95).
 */
async function renewMcpSignIn(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, operation: () => McpRequestOptions,
  answered: () => void, asked: McpSignInAsked): Promise<AuthResult> {
  const held = operation(), signal = held.signal ?? new AbortController().signal;
  const call = { signal, beforeEffect: async () => { await held.beforeDispatch?.(); }, current: () => {
    requireSynchronous(held.assertCurrent?.());
    // Another control is in its place once the operation is over; one that refuses says the session was withdrawn.
    const now = operation();
    if (now !== held) requireSynchronous(now.assertCurrent?.());
  } };
  const key = JSON.stringify([resolve(home), config.connectionId]);
  let going = renewals.get(key);
  while (going && !going.open) { await untilAborted(going.done, signal); going = renewals.get(key); }
  if (going) return untilAborted(going.join(call), signal);
  const started = startSharedRefresh(call, refresh => sendRenewal(env, home, config, authority, refresh, answered, asked));
  renewals.set(key, started);
  void started.done.then(() => { if (renewals.get(key) === started) renewals.delete(key); });
  return untilAborted(started.first, signal);
}

async function sendRenewal(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, refresh: SharedRefreshRun,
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

async function refreshRemoteMcp(now: () => number, config: McpConfiguration, session: McpOAuthSession, state?: string): Promise<string | undefined> {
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

async function openRemoteMcp(home: string, config: McpConfiguration, authority: McpOperationAuthority, session: McpOAuthSession, wait: ConnectWait,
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
const listingChanged = (events: Partial<Pick<McpConnectionBinding, "changed">>) => (method: string) => {
  if (method === "notifications/tools/list_changed" || method === "notifications/resources/list_changed") events.changed?.();
};

function resolveStdioLaunch(authority: McpOperationAuthority, config: McpConfiguration, session: McpOAuthSession) {
  const info = session.oauth.clientInformation() as OAuthClientInformationMixed | undefined;
  if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("Missing local MCP client credentials", { key: "workbench.connectors.error.app-required" });
  return stdioMcpLaunch(authority.server.stdio!, { client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") });
}

type SessionUse<T> = (session: McpSession, wait: ConnectWait) => Promise<T>;

async function useMcpSession<T>(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, run: SessionUse<T>, state?: string, control: McpRequestOptions = {}): Promise<{ result?: T; authorizationUrl?: string }> {
  const wait = connectWait(config.waits, control.signal), attempt: McpRequestOptions = { ...control, signal: wait.signal };
  const session = createMcpOAuthSession(env, home, config, authority, state, () => attempt, wait.answered);
  try { return await useMcpAttempt(env, home, config, authority, run, session, wait, state, control); }
  catch (error) { throw wait.failure() ?? error; }
  finally { wait.done(); }
}

async function useMcpAttempt<T>(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, run: SessionUse<T>, session: McpOAuthSession,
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
async function openDeclaredProgram(env: McpHostEnv, home: string, config: McpConfiguration, authority: McpOperationAuthority, session: McpOAuthSession, control: McpOperationControl,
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

async function openPooledMcp(env: McpHostEnv, home: string, config: StoredMcpConfiguration, authority: McpOperationAuthority, binding: McpConnectionBinding): Promise<OpenedMcpConnection> {
  const events = { changed: () => binding.changed(), ended: () => binding.ended() }, { signal } = binding.control;
  if (config.transport === "stdio") {
    try {
      return { session: await openLocalMcpSession(home, config, localMcpConnectionState(home, config).environment, () => binding.control,
        { signal, onNotification: listingChanged(events), onEnded: events.ended }) };
    } catch (error) { signal?.throwIfAborted(); throw error instanceof McpClientError ? localMcpFailure(error, config.launch) : error; }
  }
  // Until it is open, and each time its sign-in is renewed, the connection is under the connect wait; afterwards a call has its own.
  // A session withdrawn meanwhile has another control in the binding, which refuses the next request (S-mcp-session-pool).
  let opening: { readonly of: McpRequestOptions; readonly control: McpRequestOptions; readonly wait: ConnectWait } | undefined;
  const session = createMcpOAuthSession(env, home, config, authority, undefined, () => opening?.of === binding.control ? opening.control : binding.control, () => opening?.wait.answered());
  const connecting = async <T>(run: (wait: ConnectWait) => Promise<T>): Promise<T> => {
    const wait = connectWait(config.waits, binding.control.signal);
    opening = { of: binding.control, control: { ...binding.control, signal: wait.signal }, wait };
    try { return await run(wait); }
    catch (error) { throw wait.failure() ?? error; }
    finally { wait.done(); opening = undefined; }
  };
  session.checkActive();
  const reauthorize = () => connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
  if (authority.server.stdio) {
    return { session: await openDeclaredProgram(env, home, config, authority, session, binding.control,
      () => ({ assertCurrent: () => { session.checkActive(); requireSynchronous(binding.control.assertCurrent?.()); }, dispatch: binding.control.dispatch }), { signal, ...events }) };
  }
  const opened = await connecting(async wait => {
    if (await refreshRemoteMcp(env.now, config, session)) throw reauthorize();
    return openRemoteMcp(home, config, authority, session, wait, events);
  });
  if (!opened.session) throw reauthorize();
  const prepare = async () => {
    session.checkActive();
    if (await connecting(() => refreshRemoteMcp(env.now, config, session))) throw reauthorize();
  };
  return { session: opened.session, prepare };
}

function fingerprintOf(home: string, config: StoredMcpConfiguration, identity: string, revision: string, stdio: boolean): string {
  const secrets = connectorProtocolSecrets(home, config.transport === "stdio" ? config.connectionId : config.sessionId);
  const credentials = config.transport === "stdio" ? [secrets.get("environment")] : stdio ? [secrets.get("client"), secrets.get("access")] : config.mode === "bearer" ? [secrets.get("access")] : [];
  return createHash("sha256").update(JSON.stringify([identity, revision, credentials])).digest("hex");
}

function startMcpConnectionImpl(env: McpHostEnv, home: string, input: StartMcpConnectionInput, control: McpRequestOptions = {}) {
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

async function completeMcpAuthorizationImpl(env: McpHostEnv, home: string, input: { state?: string; code?: string; origin: string; returnedUrl?: string; error?: string; callback?: string }) {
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

interface McpOperation {
  readonly signal: AbortSignal;
  readonly waits?: McpWaits;
  checkCurrent(): void;
  /** Sends the one request this operation is for; whether the server answered it decides what can be said of a failure. */
  ask<S extends AnySchema>(method: "tools/call" | "resources/read", params: Record<string, unknown>, schema: S): Promise<SchemaOutput<S>>;
}

function runMcpConnectionImpl<T>(env: McpHostEnv, home: string, id: string, reqOptions: McpRequestOptions,
  run: (connection: PooledMcpConnection, operation: McpOperation) => Promise<T>) {
  return withConnectorRequest(home, id, reqOptions.signal, request => env.serialized(home, id, async () => {
    request.throwIfAborted();
    const own = new AbortController(), signal = own.signal, follow = () => own.abort(request.reason);
    request.addEventListener("abort", follow, { once: true });
    try {
      const { config, authority, identity } = await env.active(home, id);
      authority.check();
      const local = config.transport === "stdio" ? localMcpConnectionState(home, config) : undefined;
      const revision = local?.revision ?? withConnectorConnections(home, store => store.require(id), "required").updated_at;
      const checkCurrent = () => { authority.check(); signal.throwIfAborted(); requireSynchronous(reqOptions.assertCurrent?.()); };
      const waits = config.transport === "stdio" ? undefined : config.waits;
      let reported = false;
      const report = () => { if (!reported) { reported = true; reqOptions.onBusinessDispatch?.(); } };
      const beforeDispatch = local ? async () => { await reqOptions.beforeDispatch?.(); local.check(); } : reqOptions.beforeDispatch;
      const target = { home, id, project: reqOptions.session?.project ?? null, subject: reqOptions.session?.subject ?? MCP_PERSON_SUBJECT, delegator: reqOptions.session?.delegator,
        fingerprint: fingerprintOf(home, config, identity, revision, Boolean(authority.server.stdio)), idleMs: waits?.idle_timeout_ms };
      let dispatch = trackMcpDispatch(report);
      const attempt = () => { dispatch = trackMcpDispatch(report); return { signal, beforeDispatch, assertCurrent: checkCurrent, dispatch }; };
      try {
        if (local) { await beforeDispatch?.(); signal.throwIfAborted(); }
        const result = await env.pool.use(target, attempt,
          binding => openPooledMcp(env, home, config, authority, binding),
          async connection => {
            const answer = await run(connection, { signal, checkCurrent, waits, async ask(method, params, schema) {
              const sent = dispatch;
              try {
                const result = await connection.session.request(method, params, { signal });
                sent.answer();
                return mcpResult(schema, result);
              } catch (error) {
                if (error instanceof McpClientError && error.jsonrpc_code !== undefined) sent.answer(error.jsonrpc_code);
                throw error;
              }
            } });
            if (local) { await beforeDispatch?.(); signal.throwIfAborted(); }
            return answer;
          },
          error => !signal.aborted && (!dispatch.dispatched() || dispatch.answered()) && keepsConnection(error),
          () => !dispatch.dispatched() || reqOptions.readOnly === true);
        checkCurrent();
        return result;
      } catch (error) {
        const withdrawn = refusalNow(() => { authority.check(); local?.check(); }) ?? mcpWithdrawalOf(error);
        if (!dispatch.dispatched()) throw withdrawn ?? error;
        if (withdrawn) throw new ActionError("actions.outcome_unknown", "MCP call dispatched without a reliable result", { text_key: "common.service.unknown", details: { cause: withdrawn.code } });
        const handled = safeError(error, dispatch.refusal());
        if (handled.code === "connector.mcp.provider" && typeof handled.details?.jsonrpc_code === "number") throw handled;
        throw new ActionError("actions.outcome_unknown", "MCP call dispatched without a reliable result", { text_key: "common.service.unknown", details: handled.details });
      }
    } finally { request.removeEventListener("abort", follow); }
  }));
}

const outputSchemas = new AjvJsonSchemaValidator();
/** A tool that says what its result looks like must return it so, unless it reports an error. */
function assertStructuredResult(schema: Record<string, unknown>, result: SchemaOutput<typeof CallToolResultSchema>): void {
  if (!result.structuredContent && result.isError) return;
  if (!result.structuredContent || !outputSchemas.getValidator(schema)(result.structuredContent).valid) throw new UnusableMcpResult("MCP tool result does not match its output schema");
}

/** Preset addresses stay pinned; the generic MCP entry validates the address the person explicitly supplied. */
export function createConnectorMcpHost(options: ConnectorMcpHostOptions = {}) {
  if ((options.testServers || options.declaredLaunch || options.idleRelease) && process.env.NODE_ENV !== "test") throw new Error("MCP test endpoints require NODE_ENV=test");
  const now = options.now ?? Date.now;
  const pool = createMcpConnectionPool({ idleRelease: options.idleRelease, now });
  const env: McpHostEnv = {
    options, now, pool,
    serialized: createSerializedQueue(error => safeError(error)),
    resolveServer: (home, serviceId, requested) => resolveMcpServer(home, serviceId, requested, options.testServers),
    active: (home, id) => activeMcpOperation(home, id, options.testServers),
  };
  const listOn = async (connection: PooledMcpConnection, signal: AbortSignal, waits: McpWaits | undefined) => {
    const since = connection.listing(), wait = connectWait(waits, signal);
    try {
      const listed = await inspectMcpSession(connection.session, wait);
      connection.remember(listed, since);
      return listed;
    } finally { wait.done(); }
  };
  const inspectMcpConnection = (home: string, id: string, reqOptions: McpRequestOptions = {}) => runMcpConnectionImpl(env, home, id, reqOptions, (connection, { signal, waits }) => listOn(connection, signal, waits));
  const getMcpConnectionDescriptor = async (home: string, id: string, reqOptions: { signal?: AbortSignal } = {}) => {
    const { config: before, authority } = await env.active(home, id);
    const row = withConnectorConnections(home, store => store.require(id), "required");
    const revision = createHash("sha256").update(JSON.stringify([row.updated_at, before.transport === "stdio" ? before.launch : before.endpoint, before.mode])).digest("hex");
    const capabilities = await inspectMcpConnection(home, id, reqOptions);
    authority.check();
    if (withConnectorConnections(home, store => store.require(id), "required").updated_at !== row.updated_at) throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
    return { kind: "mcp" as const, connection_id: id, service_id: row.service_id, display_name: row.display_name, revision, available: true, ...capabilities };
  };
  const callMcpConnectionTool = (home: string, id: string, name: string, args: Record<string, unknown>, reqOptions: McpToolRequestOptions = {}) =>
    runMcpConnectionImpl(env, home, id, reqOptions, async (connection, { signal, checkCurrent, waits, ask }) => {
      if (!name.trim() || name.length > 256) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP tool name", { key: "workbench.connectors.error.tool-invalid" });
      const kept = connection.inspection;
      let available: Awaited<ReturnType<typeof listOn>>;
      if (kept) {
        available = kept;
      } else {
        available = await listOn(connection, signal, waits);
        await reqOptions.beforeDispatch?.(); signal.throwIfAborted(); checkCurrent();
        reqOptions.onInspection?.(available);
      }
      const tool = available.tools.find(entry => entry.name === name);
      if (!tool) throw new ActionError("actions.provider_changed", "MCP tool no longer available", { text_key: "workbench.connectors.error.tool-missing" });
      if (reqOptions.expectedInputFingerprint && reqOptions.expectedInputFingerprint !== mcpInputFingerprint(tool.inputSchema)) {
        throw new ActionError("actions.provider_changed", "MCP tool input schema changed", { text_key: "workbench.connectors.error.tool-changed" });
      }
      await reqOptions.beforeDispatch?.(); signal.throwIfAborted(); checkCurrent();
      const result = await ask("tools/call", { name, arguments: args }, CallToolResultSchema);
      if (tool.outputSchema) assertStructuredResult(tool.outputSchema, result);
      return result;
    });
  const readMcpConnectionResource = (home: string, id: string, uri: string, reqOptions: McpRequestOptions = {}) =>
    runMcpConnectionImpl(env, home, id, reqOptions, async (_connection, { signal, checkCurrent, ask }) => {
      if (!uri.trim() || uri.length > 4096) throw connectorErrors["connector.mcp.configuration"]("Invalid resource URI", { key: "workbench.connectors.error.resource-invalid" });
      await reqOptions.beforeDispatch?.(); signal.throwIfAborted(); checkCurrent();
      return ask("resources/read", { uri }, ReadResourceResultSchema);
    });
  const resolveMcpConnectionToken = (home: string, id: string, endpoint: string, control?: McpRequestOptions) => env.serialized(home, id, async () => {
    const { config, authority } = await env.active(home, id);
    if (config.transport === "stdio") throw connectorErrors["connector.mcp.configuration"]("Local MCP credentials cannot be reused remotely", { key: "common.error.invalid" });
    if (!mcpCredentialBridge(config)) throw connectorErrors["connector.mcp.configuration"]("MCP connection requires the managed transport", { key: "workbench.connectors.error.use-tools" });
    if (new URL(endpoint).href !== config.endpoint) throw connectorErrors["connector.mcp.configuration"]("MCP endpoint does not match the bound URL", { key: "workbench.connectors.error.endpoint-mismatch" });
    const ready = await useMcpSession(env, home, config, authority, async () => true, undefined, control);
    if (!ready.result) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
    authority.check();
    return connectorProtocolSecrets(home, id).get("access") ?? null;
  });
  return {
    startMcpConnection: (home: string, input: StartMcpConnectionInput, control?: McpRequestOptions) => startMcpConnectionImpl(env, home, input, control),
    completeMcpAuthorization: (home: string, input: { state?: string; code?: string; origin: string; returnedUrl?: string; error?: string; callback?: string }) => completeMcpAuthorizationImpl(env, home, input),
    inspectMcpConnection, callMcpConnectionTool, readMcpConnectionResource, getMcpConnectionDescriptor, resolveMcpConnectionToken,
    openMcpConnections: pool.openConnections,
    closeMcpConnections: pool.closeHome,
    withdrawMcpSessions: pool.withdraw,
  };
}

let defaultConnectorMcpHost: ReturnType<typeof createConnectorMcpHost> | undefined;
const defaultMcpHost = () => defaultConnectorMcpHost ??= createConnectorMcpHost();

export const startMcpConnection: ReturnType<typeof createConnectorMcpHost>["startMcpConnection"] = (...args) => defaultMcpHost().startMcpConnection(...args);
export const completeMcpAuthorization: ReturnType<typeof createConnectorMcpHost>["completeMcpAuthorization"] = (...args) => defaultMcpHost().completeMcpAuthorization(...args);
export const inspectMcpConnection: ReturnType<typeof createConnectorMcpHost>["inspectMcpConnection"] = (...args) => defaultMcpHost().inspectMcpConnection(...args);
export const callMcpConnectionTool: ReturnType<typeof createConnectorMcpHost>["callMcpConnectionTool"] = (...args) => defaultMcpHost().callMcpConnectionTool(...args);
export const readMcpConnectionResource: ReturnType<typeof createConnectorMcpHost>["readMcpConnectionResource"] = (...args) => defaultMcpHost().readMcpConnectionResource(...args);
export const getMcpConnectionDescriptor: ReturnType<typeof createConnectorMcpHost>["getMcpConnectionDescriptor"] = (...args) => defaultMcpHost().getMcpConnectionDescriptor(...args);
export const resolveMcpConnectionToken: ReturnType<typeof createConnectorMcpHost>["resolveMcpConnectionToken"] = (...args) => defaultMcpHost().resolveMcpConnectionToken(...args);
export const openMcpConnections: ReturnType<typeof createConnectorMcpHost>["openMcpConnections"] = (...args) => defaultMcpHost().openMcpConnections(...args);
export const withdrawMcpSessions: ReturnType<typeof createConnectorMcpHost>["withdrawMcpSessions"] = (...args) => defaultMcpHost().withdrawMcpSessions(...args);

// ---------------------------------------------------------------------------
// Session ownership & C-09 revocation matching
// ---------------------------------------------------------------------------

const subjectOf = (principal: CallPrincipal) =>
  principal.kind === "plugin" || principal.kind === "mcp_client" ? subjectKeyOf(permissionSubjectOf(principal)) : MCP_PERSON_SUBJECT;

export function mcpSessionOwner(caller: Pick<ActionCallContext, "project_id" | "principal" | "delegated_by">): McpSessionOwner {
  return { project: caller.project_id, subject: subjectOf(caller.principal), ...(caller.delegated_by && { delegator: caller.delegated_by }) };
}

const pluginSessions = (pluginUuid: string) => (session: McpSessionOwner) =>
  session.subject === subjectKeyOf({ kind: "plugin", pluginUuid }) || session.delegator === pluginUuid;

export function closeInstallationMcpSessions(home: string, record: { plugin_id: string }): Promise<void> {
  return withdrawMcpSessions(home, pluginSessions(record.plugin_id), new ActionError("actions.plugin_unavailable", "Plugin uninstalled", { text_key: "workbench.connectors.error.plugin-removed" }));
}

export const closeProjectMcpSessions = (home: string, projectId: string): Promise<void> =>
  withdrawMcpSessions(home, owner => owner.project === projectId, new ActionError("actions.unavailable", "Project deleted", { text_key: "workbench.subject-reader.containing-project-was-deleted" }));

const reachesMcpSessions = (cap: string) => cap === EXTERNAL_MCP_PERMISSION
  || cap === capability.clientUse
  || cap === capability.service("connections:use")
  || cap === capability.spaceCross
  || cap.startsWith("space:use:")
  || cap.startsWith(`action:${CONNECTOR_MCP_CAPABILITY_PREFIX}`)
  || cap === capability.mcpTrustAnnotations
  || cap.startsWith("mcp-tool:");

export function mcpSessionsRevokedBy(event: PermissionRevokedEvent): ((session: McpSessionView) => boolean) | undefined {
  if (event.capability === capability.mcpTrustAnnotations && event.scopeKey !== "home") return undefined;
  const clientAction = event.subjectKey.startsWith("mcp_client:") && event.capability.startsWith("action:");
  const action = clientAction ? mcpActionReference(event.capability) : undefined;
  if (clientAction ? !action?.capability_id.startsWith(CONNECTOR_MCP_CAPABILITY_PREFIX) : !reachesMcpSessions(event.capability)) return undefined;
  if (event.capability === capability.spaceCross) return () => true;
  if (event.capability.startsWith("space:use:")) {
    const targetSpace = event.capability.slice("space:use:".length);
    return targetSpace === "all"
      ? () => true
      : session => session.project === targetSpace || session.project === PERSONAL_SPACE_PROJECT_ID;
  }
  const project = event.scopeKey.startsWith("partition:") ? event.scopeKey.slice("partition:".length) : undefined;
  const subject = event.subjectKey, named = (prefix: string) => subject.startsWith(prefix) ? subject.slice(prefix.length) : undefined;
  const plugin = named("plugin:"), client = named("mcp_client:"), server = named("mcp:");
  const whose = plugin !== undefined ? pluginSessions(plugin)
    : server !== undefined ? (session: McpSessionView) => session.id === server
    : (session: McpSessionView) => session.subject === (client !== undefined ? subject : MCP_PERSON_SUBJECT);
  return session => (project === undefined || session.project === project) && whose(session)
    && (!action || action.provider_id === connectorMcpProviderId(session.id));
}

export function closeRevokedMcpSessions(home: string, event: PermissionRevokedEvent, withdraw = withdrawMcpSessions): Promise<void> {
  const match = mcpSessionsRevokedBy(event);
  return match ? withdraw(home, match, new ActionError("actions.forbidden", "Authorization revoked", { text_key: "workbench.mcp-access.access-revoked" })) : Promise.resolve();
}

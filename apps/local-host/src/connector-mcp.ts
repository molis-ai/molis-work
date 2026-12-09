import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { beginConnectorAuthorization, finishConnectorAuthorization } from "./connector-authorization-status.js";
import { checkConnectorSetupSubmission } from "./connector-setup-submission.js";
import { saveConnectorAuthorizationPresentation } from "./connector-authorization-presentation.js";
import { assertMcpAuthorizationPending, commitMcpConnection } from "./connector-mcp-commit.js";
import { CUSTOM_MCP_SERVICE, localMcpServer, mcpAuthentication, mcpServerFor, requiresMcpDeclaration } from "./connector-mcp-endpoint.js";
import { randomUUID } from "node:crypto";
import { connectorProductAuth } from "./connector-product-auth.js";
import { createHash } from "node:crypto";
import { connectorHomeKey, withConnectorRequest } from "./connector-lifecycle.js";
import { ActionError, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION, mcpInputFingerprint } from "./mcp-tool-actions.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { auth, UnauthorizedError, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport, SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import type { StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpProcessGroupTransport } from "./connector-mcp-stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { LocalMcpLaunch, LocalMcpLaunchInput } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { connectorProtocolSecrets, withConnectorProtocols, type ConnectorProtocolConfiguration } from "./connector-protocol-store.js";
import { assertSecretStoreWritable } from "@molis-ai/molis-work-storage";
import { isIP } from "node:net";
import { isLoopbackHttpOrigin, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { PRODUCT_VERSION } from "./product-version.js";
import { publicAddress, sendPublicHttpsResponse } from "./public-https.js";
import { activeMcpOperation, resolveMcpServer, mcpOperationAuthority, mcpSourcePin, productMcpClientEligible, type McpSourcePin, type McpOperationAuthority, type StoredMcpConfiguration } from "./connector-mcp-configuration.js";
import { businessMcpRequestId, localMcpConnectionState, openLocalMcpClient, trackMcpDispatch, watchMcpReplies, watchMcpStdioDispatch, type McpDispatch, type McpDispatchWatch } from "./connector-local-mcp.js";
import { createMcpConnectionPool, mcpWithdrawalOf, type McpConnectionBinding, type McpIdleRelease, type McpSessionOwner, type McpSessionView, type OpenedMcpConnection, type PooledMcpConnection } from "./connector-mcp-pool.js";
import { permissionSubjectOf, subjectKeyOf, type CallPrincipal, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";

export interface McpServerConfiguration {
  endpoint: string;
  auth?: "oauth" | "bearer" | "either" | "none";
  registration?: "manual";
  tokenScheme?: "Sentry-Bearer";
  endpointPattern?: RegExp;
  stdio?: boolean;
  /** How a declared local stdio server is started (its driver's launch). */
  launch?(input: LocalMcpLaunchInput): LocalMcpLaunch;
}

const CALLBACK = "/api/settings/connectors/methods/mcp/callback";
const REQUEST_TIMEOUT = 30_000;
/**
 * The most one message from an MCP server over HTTP may take: a JSON answer whole, or one event of an event stream (the stream itself
 * may run as long as the server keeps it open). The SDK holds a message in memory until it ends, so this bounds what one server can make
 * the Host hold (a DoS bound, not a business limit); a message past it ends that request or stream as the server's failure.
 */
export const MCP_MESSAGE_MAX_BYTES = 16 * 1024 * 1024;
export interface McpConfiguration extends ConnectorProtocolConfiguration {
  protocol: "mcp";
  endpoint: string;
  displayName: string;
  redirectUri: string;
  sessionId: string;
  mode: "oauth" | "bearer" | "none";
  transport: "http" | "sse";
  discovery?: OAuthDiscoveryState;
  source?: McpSourcePin;
  /** Pending authorization only; removed before the stable protocol record is committed. */
  sourceGeneration?: string;
  tokenScheme?: "Sentry-Bearer";
  previousRevision?: string;
  previousDisconnectedAt?: string | null;
}

export interface StartMcpConnectionInput {
  serviceId: string; displayName: string; endpoint?: string; clientId?: string; clientSecret?: string;
  token?: string; origin?: string; connectionId?: string; redirectUri?: string; settingsStart?: boolean; setupId?: string;
  authentication?: "none" | "bearer" | "oauth";
  transport?: "http" | "sse";
}
import { inspectMcpClient as inspect, type McpInspection } from "./connector-mcp-inspection.js";
export type { McpInspection } from "./connector-mcp-inspection.js";
/** Host-only authority and contract checks; never serialized into MCP requests. */
interface McpRequestOptions {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertCurrent?(): void;
  /** The pooled connection was retired: even its own event stream is refused (`McpOperationControl.retired`). */
  retired?(): void;
  onBusinessDispatch?: () => void;
  dispatch?: McpDispatch;
  /** Who the call is made for: a connection's server session or child is shared only by calls of the same project and principal. Absent: the person, outside any project. */
  session?: McpSessionOwner;
  /** The operation only reads: after the server says it ended the session, it may be sent again on a new one even if it was sent. */
  readOnly?: boolean;
}
/** The person's own principals (the person, their assistant, their tasks and workflows, the Host itself): one subject (`McpSessionOwner`). */
export const MCP_PERSON_SUBJECT = "person";
interface McpToolRequestOptions extends McpRequestOptions {
  expectedInputFingerprint?: string;
  onInspection?(inspection: McpInspection): void;
}

function callbackOrigin(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw connectorErrors["connector.mcp.configuration"]("本机回调地址无效"); }
  if (!isLoopbackHttpOrigin(url)) {
    throw connectorErrors["connector.mcp.configuration"]("授权回调必须使用本机 HTTP 地址");
  }
  return url.origin;
}
function mcpCallback(input: StartMcpConnectionInput, mode: McpConfiguration["mode"]) {
  if (mode === "none" && input.origin === undefined && input.redirectUri === undefined) return { origin: "", redirectUri: "" };
  const origin = callbackOrigin(input.origin ?? ""), redirectUri = input.redirectUri?.trim() || origin + CALLBACK;
  const redirect = new URL(redirectUri);
  if (redirect.username || redirect.password || redirect.search || redirect.hash || (redirect.protocol !== "https:" && redirectUri !== origin + CALLBACK)) throw connectorErrors["connector.mcp.configuration"]("请使用当前本机回调或已登记的 HTTPS 回调地址");
  return { origin, redirectUri };
}
function authorizationError(message: string): ActionError { return connectorErrors["connector.mcp.authorization"](message); }
function safeError(error: unknown, refusal?: number): ActionError {
  const connectionRefusal = error instanceof ActionError && error.code.startsWith("connector.connection.") && Object.hasOwn(connectorErrors, error.code);
  if (error instanceof ActionError && !connectionRefusal) return error;
  if (error instanceof UnauthorizedError) return authorizationError("MCP 需要重新授权，请检查账号权限或 OAuth 应用配置");
  // Only what the server did, never its text. A JSON-RPC number also exists in client-side errors.
  const answer = error instanceof StreamableHTTPError && typeof error.code === "number" && error.code >= 400 ? { http_status: error.code }
    : error instanceof McpError && refusal !== undefined && error.code === refusal ? { jsonrpc_code: refusal } : undefined;
  return connectorErrors["connector.mcp.provider"]("MCP 连接失败，请检查服务地址、账号权限和 OAuth 应用配置后重试", answer);
}

function readOAuthCredential<T extends { issuer?: string }>(raw: string | null, allowUnbound = false): T | undefined {
  if (!raw) return undefined;
  const credential = JSON.parse(raw) as T;
  if (!allowUnbound && !credential.issuer?.trim()) throw authorizationError("MCP 授权凭据缺少签发方，请重新连接");
  return credential;
}

/**
 * The client as the SDK's `auth()` reads it, first, before each request whose answer it saves in the vault: registration, the code's exchange,
 * a refresh. So the vault is asked here (`assertSecretStoreWritable`), before any of them goes. A Feishu/Lark child only reads the client to start.
 */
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

interface ConnectorMcpHostOptions {
  testServers?: Readonly<Record<string, McpServerConfiguration>>;
  now?: () => number;
  /** Tests only: builds the transport for a local stdio server, so a test sees exactly what the Host starts it with. */
  stdioTransport?: (parameters: StdioServerParameters) => Transport;
  /** Tests only: when a pooled connection nobody uses is let go (by default after five quiet minutes). */
  idleRelease?: McpIdleRelease;
}

async function readMcpFetchBody(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Uint8Array | undefined> {
  const raw = init?.body !== undefined ? init.body : input instanceof Request ? await input.clone().arrayBuffer() : undefined;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") return Buffer.from(raw, "utf8");
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof URLSearchParams) return Buffer.from(raw.toString(), "utf8");
  if (raw instanceof Blob) return new Uint8Array(await raw.arrayBuffer());
  throw connectorErrors["connector.mcp.configuration"]("MCP 请求正文格式不受支持");
}

/** Where a remote MCP request, or a redirect of one, may go on the public path: https, no credentials in the address, an address written into it only a public one. */
function publicMcpTarget(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (url.username || url.password || url.protocol !== "https:" || (isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.configuration"]("MCP 授权服务返回了不安全的地址");
}

/** A request made for no operation (finishing an authorization): the same object every time, so it stays its own operation. */
const NO_OPERATION: McpRequestOptions = Object.freeze({});
const noOperation = () => NO_OPERATION;

/**
 * `response` with each of its messages held to `maxBytes` ({@link MCP_MESSAGE_MAX_BYTES}): for an event stream each event, counted
 * afresh after the blank line that ends the one before; for any other body the whole of it.
 */
export function limitMcpMessages(response: Response, maxBytes: number): Response {
  if (!response.body) return response;
  const events = /^text\/event-stream\b/iu.test(response.headers.get("content-type") ?? ""), reader = response.body.getReader();
  let size = 0, lineStart = true, afterCarriageReturn = false;
  const over = (chunk: Uint8Array): boolean => {
    if (!events) return (size += chunk.byteLength) > maxBytes;
    for (const byte of chunk) {
      if (byte === 0x0a && afterCarriageReturn) { afterCarriageReturn = false; continue; } // CRLF ends one line
      afterCarriageReturn = byte === 0x0d;
      if (byte === 0x0a || byte === 0x0d) {
        if (lineStart) size = 0; // a blank line ends the event
        lineStart = true;
        continue;
      }
      lineStart = false;
      if (++size > maxBytes) return true;
    }
    return false;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        if (over(value)) {
          void reader.cancel().catch(() => {});
          controller.error(connectorErrors["connector.mcp.provider"](`MCP 服务返回的单条消息太大（超过 ${maxBytes / 1024 / 1024}MB）`));
          return;
        }
        controller.enqueue(value);
      } catch (error) { controller.error(error); }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** The event stream a client opens with GET for the server's own messages (Streamable HTTP and the old SSE transport alike). */
function isEventStreamRequest(method: string, headers: Headers): boolean {
  return method.toUpperCase() === "GET" && /\btext\/event-stream\b/iu.test(headers.get("accept") ?? "");
}

/**
 * The transport may retry an authenticated POST. Keep effect tracking at the actual transport boundary. `operation` is the call using
 * the connection now (a pooled connection's changes from one call to the next); a request belongs to the one it started under, and
 * every check after a wait also asks that it still is: a withdrawal swaps in a control that refuses, and a later call brings its own.
 * The event stream is the connection's own, not an operation's: it opens and reopens between operations and across them, so it is
 * checked only against what the connection stands on (the connection still active, the pooled connection not retired), carries no
 * operation's signal or effect check, and is closed by the transport itself when the connection closes.
 */
function guardConnectorMcpFetch(config: McpConfiguration, checkActive: () => void, operation: () => McpRequestOptions, testEndpoints: boolean): typeof fetch {
  return async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((value, key) => mergedHeaders.set(key, value));
    const control = operation();
    const own = isEventStreamRequest(method, mergedHeaders);
    const { signal, beforeDispatch, dispatch }: McpRequestOptions = own ? {} : control;
    const current = own ? () => {
      checkActive();
      operation().retired?.();
    } : () => {
      checkActive();
      if (operation() !== control) throw new Error("MCP operation ended");
    };
    current();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const configured = new URL(config.endpoint);
    const permittedLocal = url.origin === configured.origin && (testEndpoints || isLoopbackHttpUrl(configured) && (config.serviceId === CUSTOM_MCP_SERVICE || localMcpServer(config.serviceId)?.loopback === true));
    if (!permittedLocal) publicMcpTarget(url);
    else if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:")) throw connectorErrors["connector.mcp.configuration"]("MCP 授权服务返回了不安全的地址");
    await beforeDispatch?.();
    current();
    init?.signal?.throwIfAborted();
    if (dispatch && method === "POST" && typeof init?.body === "string" && /^application\/json(?:\s*;|$)/iu.test(mergedHeaders.get("content-type") ?? "")) {
      const id = businessMcpRequestId(JSON.parse(init.body));
      if (id !== undefined) dispatch.send(id);
    }
    if (permittedLocal) {
      // The server has REQUEST_TIMEOUT to answer, as on the public path; what it streams after that is the caller's (a request's own
      // timeout, or for the event stream, as long as the server keeps it open), each message held to MCP_MESSAGE_MAX_BYTES.
      const answered = new AbortController();
      const deadline = setTimeout(() => answered.abort(new DOMException("The MCP server did not answer in time", "TimeoutError")), REQUEST_TIMEOUT);
      let response: Response;
      try {
        response = await fetch(input, { ...init, redirect: "error", signal: AbortSignal.any([answered.signal, ...(init?.signal ? [init.signal] : []), ...(signal ? [signal] : [])]) });
      } finally { clearTimeout(deadline); }
      current();
      return limitMcpMessages(response, MCP_MESSAGE_MAX_BYTES);
    }
    const body = await readMcpFetchBody(input, init);
    const requestSignal = AbortSignal.any([...(init?.signal ? [init.signal] : []), ...(signal ? [signal] : [])]);
    const response = await sendPublicHttpsResponse({
      url,
      method,
      headers: Object.fromEntries(mergedHeaders.entries()),
      ...(body !== undefined ? { body } : {}),
      signal: requestSignal,
      timeoutMs: REQUEST_TIMEOUT,
      ...(beforeDispatch ? { beforeEffect: async () => { await beforeDispatch(); } } : {}),
      current,
      // A redirect goes only where a request of its own could (the same rule as the first hop), and comes back as it is otherwise.
      // The bearer stays behind on another origin.
      redirect: { check: publicMcpTarget, credentials: [] },
      // The outcome the door gives a failure is not used here: a business MCP request is already recorded as sent by `dispatch.send(id)`
      // above, before it leaves, and its caller keeps the account of what may have taken effect from that.
      failure: (reason, detail) => reason === "private_address"
        ? connectorErrors["connector.mcp.configuration"]("MCP 授权服务返回了不安全的地址")
        : connectorErrors["connector.mcp.provider"](detail),
    });
    current();
    // As on the local path: REQUEST_TIMEOUT up to the last hop's answer, then each message held to MCP_MESSAGE_MAX_BYTES.
    return limitMcpMessages(response, MCP_MESSAGE_MAX_BYTES);
  };
}

/**
 * Starts a declared local stdio MCP server as a child process of its own: its driver builds the launch (pinned package, only the
 * variables it needs, an empty working directory of its own). Closing the connection ends the child and removes that directory; the Home's
 * ledger records the child while it runs.
 */
async function openStdioMcpChild(home: string, launch: LocalMcpLaunch, stdioTransport: ConnectorMcpHostOptions["stdioTransport"], watch: () => McpDispatchWatch,
  use: McpRequestOptions & { checkActive?: () => void }): Promise<OpenedMcpConnection> {
  const client = new Client({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
  const close = async () => {
    await client.close().catch(() => {}); // A connection that is already closed has nothing left to close.
    launch.cleanup();
  };
  const abort = () => { void client.close().catch(() => {}); };
  try {
    const parameters: StdioServerParameters = { command: launch.command, args: launch.args, env: launch.env, cwd: launch.cwd, stderr: "pipe" };
    const transport = stdioTransport ? stdioTransport(parameters) : new McpProcessGroupTransport(parameters, home);
    watchMcpStdioDispatch(transport, watch);
    // A child that lives on would block once its stderr pipe fills; its diagnostics may hold credentials, so they are read and dropped.
    (transport as { stderr?: { on?(event: "data", listener: () => void): unknown } | null }).stderr?.on?.("data", () => undefined);
    await use.beforeDispatch?.();
    use.signal?.throwIfAborted();
    use.checkActive?.();
    requireSynchronous(use.assertCurrent?.());
    use.signal?.addEventListener("abort", abort, { once: true });
    await client.connect(transport, { timeout: 60_000, signal: use.signal });
    use.checkActive?.();
    // Notices come over the child's own pipe, open for as long as the child runs; when it ends, the connection closes.
    return { client, close, pushChannel: () => 0 };
  } catch (error) {
    await close();
    throw error;
  } finally { use.signal?.removeEventListener("abort", abort); }
}

/** One use of a declared local stdio server: the child is started for it and ended after it, however it ends. */
async function runStdioMcpChild<T>(home: string, launch: LocalMcpLaunch, use: Pick<ConnectorMcpHostOptions, "stdioTransport"> & McpRequestOptions & { checkActive?: () => void },
  run: (client: Client) => Promise<T>): Promise<{ result: T }> {
  const opened = await openStdioMcpChild(home, launch, use.stdioTransport, () => ({ assertCurrent: use.checkActive, dispatch: use.dispatch }), use);
  const abort = () => { void opened.client.close().catch(() => {}); }; // Aborting closes the connection.
  use.signal?.addEventListener("abort", abort, { once: true });
  try {
    const result = await run(opened.client);
    use.checkActive?.();
    use.signal?.throwIfAborted();
    return { result };
  } finally { // The result (or the error) is already in hand.
    use.signal?.removeEventListener("abort", abort);
    await opened.close();
  }
}

/**
 * Follows the event stream a Streamable HTTP client opens with GET for the server's own messages: `channel()` names the stream while it
 * is open and is undefined when the server offers none (405) or it has ended, so a listing is kept only while change notices can arrive.
 */
function watchEventStream(fetchFn: typeof fetch): { fetch: typeof fetch; channel(): number | undefined } {
  let opened = 0, open = false;
  const watched: typeof fetch = async (input, init) => {
    const response = await fetchFn(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET" || !response.ok || !response.body || !/^text\/event-stream\b/iu.test(response.headers.get("content-type") ?? "")) return response;
    const stream = ++opened, reader = response.body.getReader();
    open = true;
    const ended = () => { if (opened === stream) open = false; };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            ended();
            controller.close();
          } else controller.enqueue(value);
        } catch (error) {
          ended();
          controller.error(error);
        }
      },
      cancel(reason) {
        ended();
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return { fetch: watched, channel: () => open ? opened : undefined };
}

/** The Host's own refusal now (the connection was disabled, disconnected or removed, or authority withdrawn), if there is one. */
function refusalNow(check: () => void): ActionError | undefined {
  try {
    check();
    return undefined;
  } catch (error) {
    return error instanceof ActionError ? error : undefined;
  }
}

/** A failure after which a pooled connection is still in a known state: the server answered, or the Host refused before sending. */
function keepsConnection(error: unknown): boolean {
  if (error instanceof McpError) return error.code !== ErrorCode.RequestTimeout && error.code !== ErrorCode.ConnectionClosed;
  return error instanceof ActionError && error.code.startsWith("actions.");
}

/** Preset addresses stay pinned; the generic MCP entry validates the address the person explicitly supplied. */
export function createConnectorMcpHost(options: ConnectorMcpHostOptions = {}) {
  if ((options.testServers || options.stdioTransport || options.idleRelease) && process.env.NODE_ENV !== "test") throw new Error("MCP test endpoints require NODE_ENV=test");
  const now = options.now ?? Date.now;
  const pool = createMcpConnectionPool({ idleRelease: options.idleRelease, now });
  const queues = new Map<string, Promise<unknown>>();
  const serialized = async <T>(home: string, id: string, operation: () => Promise<T>): Promise<T> => {
    const key = JSON.stringify([connectorHomeKey(home), id]);
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation); // Only the order is chained: the previous operation's failure was already answered to its own caller.
    queues.set(key, next);
    try { return await next; } catch (error) { throw safeError(error); }
    finally { if (queues.get(key) === next) queues.delete(key); }
  };
  const resolveServer = (home: string, serviceId: string, requested?: string) => resolveMcpServer(home, serviceId, requested, options.testServers);
  const active = (home: string, id: string) => activeMcpOperation(home, id, options.testServers);
  function provider(home: string, config: McpConfiguration, authority: McpOperationAuthority, state?: string, operation: () => McpRequestOptions = noOperation) {
    const secrets = connectorProtocolSecrets(home, config.sessionId);
    const checkActive = () => {
      const control = operation();
      control.signal?.throwIfAborted();
      if (state) assertMcpAuthorizationPending(home, state, now());
      authority.check();
      requireSynchronous(control.assertCurrent?.());
    };
    let authorizationUrl: string | undefined;
    // Only the discovery is this session's to write: the saved connection is read now, so an edit made while it was open is kept.
    const saveDiscovery = () => {
      if (state) { checkActive(); withConnectorProtocols(home, store => store.update(state, config)); return; }
      if (config.sessionId !== config.connectionId) return;
      checkActive();
      withConnectorProtocols(home, store => {
        const saved = store.get<McpConfiguration>(config.connectionId);
        if (!saved) return;
        const { discovery: _, ...rest } = saved;
        const next: McpConfiguration = config.discovery === undefined ? rest : { ...rest, discovery: config.discovery };
        store.save(next);
      });
    };
    const oauth: OAuthClientProvider = {
      redirectUrl: config.redirectUri,
      get clientMetadata() {
        const client = oauth.clientInformation() as OAuthClientInformationMixed | undefined;
        return { client_name: "Molis", client_uri: "https://molis.ai", redirect_uris: [config.redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: client?.client_secret ? "client_secret_post" : "none" };
      },
      state: () => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP 授权已失效，请重新连接"); return state; },
      clientInformation: () => { checkActive(); return storedClient(home, secrets, Boolean(authority.server.stdio)); },
      saveClientInformation: client => { checkActive?.(); secrets.put("client", JSON.stringify(client)); },
      tokens: () => { checkActive?.(); return readOAuthCredential<OAuthTokens>(secrets.get("oauth")); },
      saveTokens: tokens => {
        checkActive?.();
        secrets.put("oauth", JSON.stringify(tokens));
        secrets.put("access", tokens.access_token);
        if (tokens.expires_in !== undefined) secrets.put("expires", String(now() + tokens.expires_in * 1000));
        else secrets.delete("expires");
      },
      saveCodeVerifier: verifier => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP 需要重新授权"); secrets.put("verifier", verifier); },
      codeVerifier: () => { checkActive(); const verifier = secrets.get("verifier"); if (!verifier) throw connectorErrors["connector.mcp.authorization"]("授权校验信息缺失，请重新连接"); return verifier; },
      redirectToAuthorization: url => {
        checkActive();
        if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP 需要重新授权");
        const local = url.origin === new URL(config.endpoint).origin && (options.testServers || config.serviceId === CUSTOM_MCP_SERVICE && isLoopbackHttpUrl(url));
        const host = url.hostname.replace(/^\[|\]$/gu, "");
        if (url.username || url.password || (url.protocol !== "https:" && !local) || (url.protocol === "https:" && !options.testServers && isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.authorization"]("MCP 返回的授权地址无效");
        authorizationUrl = url.href;
      },
      discoveryState: () => { checkActive(); return config.discovery; },
      saveDiscoveryState: discovery => { checkActive?.(); bindStagedOAuthClient(secrets, discovery.authorizationServerUrl, Boolean(state)); config.discovery = discovery; saveDiscovery(); },
      invalidateCredentials: scope => {
        checkActive?.();
        if (scope === "all" || scope === "tokens") for (const name of ["oauth", "access", "expires"]) secrets.delete(name);
        if (scope === "all" || scope === "client") secrets.delete("client");
        if (scope === "all" || scope === "verifier") secrets.delete("verifier");
        if (scope === "all" || scope === "discovery") { delete config.discovery; saveDiscovery(); }
      },
    };
    return { oauth, secrets, checkActive, authorizationUrl: () => authorizationUrl, fetch: guardConnectorMcpFetch(config, checkActive, operation, Boolean(options.testServers)) };
  }
  /** An OAuth token about to expire is refreshed before use; when the person must authorize again, where to send them. */
  async function refreshRemote(config: McpConfiguration, session: ReturnType<typeof provider>, state?: string): Promise<string | undefined> {
    const expires = Number(session.secrets.get("expires"));
    // Some official servers also expose anonymous tools. A user asking to link
    // an account must still authorize, even if initialize would succeed publicly.
    if (config.mode === "oauth" && ((state && !session.secrets.get("access")) || (expires > 0 && expires <= now() + 30_000))) {
      await auth(session.oauth, { serverUrl: config.endpoint, fetchFn: session.fetch });
      session.checkActive();
      return session.authorizationUrl();
    }
  }
  /** Connects to a remote server over its transport (SSE only for a server that answers 404/405 to streamable HTTP before initialize). The caller closes it. */
  async function openRemote(config: McpConfiguration, authority: McpOperationAuthority, session: ReturnType<typeof provider>, signal: AbortSignal | undefined,
    watch: () => McpDispatchWatch): Promise<{ client?: Client; authorizationUrl?: string } & Pick<OpenedMcpConnection, "pushChannel" | "ended">> {
    const token = config.mode === "bearer" ? session.secrets.get("access") : null;
    if (config.mode === "bearer" && !token) throw connectorErrors["connector.mcp.authorization"]("MCP 令牌缺失，请重新连接");
    const headers = token ? { Authorization: `${authority.server.tokenScheme ?? "Bearer"} ${token}` } : undefined;
    let initialized = false;
    const connect = async (kind: "http" | "sse") => {
      const client = new Client({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
      const push = kind === "http" ? watchEventStream(session.fetch) : undefined;
      const transportOptions = { authProvider: config.mode === "oauth" ? session.oauth : undefined, requestInit: headers ? { headers } : undefined, fetch: push?.fetch ?? session.fetch };
      const transport = kind === "http" ? new StreamableHTTPClientTransport(new URL(config.endpoint), transportOptions) : new SSEClientTransport(new URL(config.endpoint), transportOptions);
      watchMcpReplies(transport, watch);
      const abort = () => { void client.close().catch(() => {}); }; // Aborting closes the connection; a connection that is already closed has nothing left to close.
      signal?.addEventListener("abort", abort, { once: true });
      try {
        await client.connect(transport, { timeout: REQUEST_TIMEOUT, signal });
        initialized = true;
        session.checkActive?.();
        config.transport = kind;
        if (transport instanceof StreamableHTTPClientTransport) {
          // MCP: a 404 for a request that carried the session id means the server ended that session and did not handle the request.
          return { client, pushChannel: push!.channel, ended: (error: unknown) => error instanceof StreamableHTTPError && error.code === 404 && transport.sessionId !== undefined };
        }
        // The old SSE transport has its event stream as the only way back: once it breaks, replies and notices may be lost, so the
        // connection is closed (the next operation opens a new one). What was in flight has no reliable outcome; it is not sent again.
        client.onerror = error => { if (error instanceof SseError) void client.close().catch(() => {}); };
        return { client, pushChannel: () => 0 };
      } catch (error) {
        await client.close().catch(() => {}); // The connection's own failure already owns the outcome.
        throw error;
      }
      finally { signal?.removeEventListener("abort", abort); }
    };
    try { return await connect(config.transport); }
    catch (error) {
      if (session.authorizationUrl()) return { authorizationUrl: session.authorizationUrl() };
      if (!initialized && config.transport === "http" && error instanceof StreamableHTTPError && [404, 405].includes(error.code ?? 0)) {
        try { return await connect("sse"); }
        catch (fallbackError) { if (session.authorizationUrl()) return { authorizationUrl: session.authorizationUrl() }; throw fallbackError; }
      }
      throw error;
    }
  }
  /** One use of a server outside the pool (setting up and authorizing a connection): connected for it and closed after it. */
  async function useClient<T>(home: string, config: McpConfiguration, authority: McpOperationAuthority, run: (client: Client) => Promise<T>, state?: string, control: McpRequestOptions = {}): Promise<{ result?: T; authorizationUrl?: string }> {
    const { signal } = control, session = provider(home, config, authority, state, () => control);
    signal?.throwIfAborted(); session.checkActive();
    if (authority.server.stdio) {
      const info = session.oauth.clientInformation() as OAuthClientInformationMixed | undefined;
      if (!authority.server.launch) throw connectorErrors["connector.mcp.configuration"]("这个本机 MCP 没有声明启动方式");
      if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("这个本机 MCP 需要应用的 ID 与密钥");
      return runStdioMcpChild(home, authority.server.launch({ client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") }),
        { ...control, stdioTransport: options.stdioTransport, checkActive: session.checkActive }, run);
    }
    const authorizationUrl = await refreshRemote(config, session, state);
    if (authorizationUrl) return { authorizationUrl };
    const opened = await openRemote(config, authority, session, signal, () => control);
    if (!opened.client) return { authorizationUrl: opened.authorizationUrl };
    const client = opened.client, abort = () => { void client.close().catch(() => {}); }; // Aborting closes the connection.
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await run(client);
      session.checkActive?.();
      signal?.throwIfAborted();
      return { result };
    } catch (error) {
      if (session.authorizationUrl()) return { authorizationUrl: session.authorizationUrl() };
      throw error;
    } finally { // The result (or the error) is already in hand.
      signal?.removeEventListener("abort", abort);
      await client.close().catch(() => {});
    }
  }

  /**
   * Opens the pooled connection for `config`. Its checks read `binding.control`, the operation using it now, so each later
   * operation is checked as itself; the configuration and the authority it was opened under stay those of its fingerprint.
   */
  async function openPooled(home: string, config: StoredMcpConfiguration, authority: McpOperationAuthority, binding: McpConnectionBinding): Promise<OpenedMcpConnection> {
    const signal = binding.control.signal;
    if (config.transport === "stdio") {
      const client = await openLocalMcpClient(home, config, localMcpConnectionState(home, config).environment, () => binding.control, signal);
      return { client, close: () => client.close(), pushChannel: () => 0 };
    }
    const session = provider(home, config, authority, undefined, () => binding.control);
    session.checkActive();
    const reauthorize = () => connectorErrors["connector.mcp.authorization"]("MCP 需要重新授权");
    if (authority.server.stdio) {
      const info = session.oauth.clientInformation() as OAuthClientInformationMixed | undefined;
      if (!authority.server.launch) throw connectorErrors["connector.mcp.configuration"]("这个本机 MCP 没有声明启动方式");
      if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("这个本机 MCP 需要应用的 ID 与密钥");
      const launch = authority.server.launch({ client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") });
      return openStdioMcpChild(home, launch, options.stdioTransport, () => ({ assertCurrent: session.checkActive, dispatch: binding.control.dispatch }), { ...binding.control, checkActive: session.checkActive });
    }
    if (await refreshRemote(config, session)) throw reauthorize();
    const opened = await openRemote(config, authority, session, signal, () => binding.control);
    if (!opened.client) throw reauthorize();
    const client = opened.client;
    const prepare = async () => {
      session.checkActive();
      if (await refreshRemote(config, session)) throw reauthorize();
    };
    return { client, close: () => client.close(), prepare, pushChannel: opened.pushChannel, ended: opened.ended };
  }

  /** What the pooled connection was opened with: its configuration revision and, where the connection carries them, its credentials. */
  function fingerprintOf(home: string, config: StoredMcpConfiguration, identity: string, revision: string, stdio: boolean): string {
    const secrets = connectorProtocolSecrets(home, config.transport === "stdio" ? config.connectionId : config.sessionId);
    // An OAuth connection reads its token at each request, so a refresh is not a new connection; any other credential is fixed when it opens.
    const credentials = config.transport === "stdio" ? [secrets.get("environment")] : stdio ? [secrets.get("client"), secrets.get("access")] : config.mode === "bearer" ? [secrets.get("access")] : [];
    return createHash("sha256").update(JSON.stringify([identity, revision, credentials])).digest("hex");
  }

  const startMcpConnection = async (home: string, input: StartMcpConnectionInput, control: McpRequestOptions = {}) => serialized(home, input.connectionId ?? "new", async () => {
    control.signal?.throwIfAborted();
    const resolved = await resolveServer(home, input.serviceId, input.endpoint);
    const { endpoint, server } = resolved;
    const displayName = input.displayName?.trim();
    if (!displayName || displayName.length > 100) throw connectorErrors["connector.mcp.configuration"]("连接名称不能为空且最多 100 个字符");
    const token = input.token?.trim();
    if (token && (token.length < 8 || token.length > 16_384 || /[\r\n]/u.test(token))) throw connectorErrors["connector.mcp.configuration"]("MCP 令牌格式无效");
    const mode = mcpAuthentication(input, server);
    const { origin, redirectUri } = mcpCallback(input, mode);
    const connectionId = randomUUID();
    const config: McpConfiguration = { connectionId, serviceId: input.serviceId, protocol: "mcp", displayName, endpoint, redirectUri,
      sessionId: randomUUID(), mode, transport: input.transport ?? "http", ...(server.tokenScheme ? { tokenScheme: server.tokenScheme } : {}) };
    if (resolved.owner && requiresMcpDeclaration(input.serviceId, endpoint)) {
      config.source = mcpSourcePin(resolved.owner, endpoint, mode);
      config.sourceGeneration = resolved.owner.installation_generation;
    }
    const authority = mcpOperationAuthority(config, resolved, true);
    authority.check(); control.signal?.throwIfAborted();
    // A product client belongs to the original build identity and its original default resource, before the setting is even read.
    const originalDefault = resolved.owner ? mcpServerFor(input.serviceId, resolved.owner.method) : undefined;
    if (server.auth !== "none" && !input.clientId?.trim() && !input.clientSecret?.trim() && !token &&
      endpoint === originalDefault?.endpoint && (!input.endpoint || input.endpoint === originalDefault.endpoint) && productMcpClientEligible(input.serviceId, resolved.owner)) {
      const product = connectorProductAuth(input.serviceId, "mcp");
      if (product) input = { ...input, clientId: product.clientId, clientSecret: product.clientSecret };
    }
    await control.beforeDispatch?.(); control.signal?.throwIfAborted(); authority.check();
    checkConnectorSetupSubmission(home, input.setupId, { service_id: input.serviceId, method: "mcp", endpoint, authentication: mode, transport: input.transport ?? "http", connection_id: input.connectionId });
    if (input.transport !== undefined && !["http", "sse"].includes(input.transport)) throw connectorErrors["connector.mcp.configuration"]("MCP 传输方式无效");
    if (mode === "oauth" && server.registration === "manual" && !input.clientId?.trim()) throw connectorErrors["connector.mcp.configuration"]("此 MCP 服务需要预先注册的 OAuth Client ID；请先配置官方应用");
    // MCP does not define a stable account identity. An explicit new authorization
    // gets a new connection so it cannot silently switch consumers to another account.
    if (input.connectionId) throw connectorErrors["connector.mcp.configuration"]("MCP 新授权请新建连接，避免替换原账号；已有授权会自动刷新");
    const secrets = connectorProtocolSecrets(home, config.sessionId);
    if (token) secrets.put("access", token);
    if (input.clientId?.trim()) secrets.put("client", JSON.stringify({ client_id: input.clientId.trim(), ...(input.clientSecret?.trim() ? { client_secret: input.clientSecret.trim() } : {}) }));
    const state = withConnectorProtocols(home, store => store.begin(origin, config, now()));
    const authorizationId = beginConnectorAuthorization(home, state, connectionId, input.serviceId, now(), input.setupId, input.settingsStart);
    try {
      const connected = await useClient(home, config, authority, inspect, state, control);
      authority.check(); assertMcpAuthorizationPending(home, state, now());
      if (connected.authorizationUrl) { withConnectorProtocols(home, store => store.update(state, config)); saveConnectorAuthorizationPresentation(home, authorizationId, { authorization_url: connected.authorizationUrl }); return { connectionId, authorizationId, authorizationUrl: connected.authorizationUrl }; }
      if (!connected.result) throw connectorErrors["connector.mcp.provider"]("MCP 未完成初始化");
      if (config.mode === "oauth" && !secrets.get("access")) throw connectorErrors["connector.mcp.authorization"]("MCP 未取得访问令牌，请检查 OAuth 应用配置");
      await control.beforeDispatch?.(); control.signal?.throwIfAborted();
      const result = commitMcpConnection(home, config, state, now(), authority.commit, authority.source);
      withConnectorProtocols(home, store => store.discard(state));
      return result.status === "pending" ? { connectionId, authorizationId, ...result } : { connectionId, authorizationId, ...connected.result };
    } catch (error) { finishConnectorAuthorization(home, state, "failed"); withConnectorProtocols(home, store => store.discard(state)); secrets.clear(); throw error; }
  });
  const completeMcpAuthorization = async (home: string, input: { state?: string; code?: string; origin: string; returnedUrl?: string; error?: string }) => {
    const returned = input.returnedUrl ? new URL(input.returnedUrl) : null;
    const state = returned?.searchParams.get("state") || input.state || "";
    const code = returned?.searchParams.get("code") || input.code || "";
    let config: McpConfiguration;
    try {
      config = withConnectorProtocols(home, store => store.consume<McpConfiguration>(state, callbackOrigin(input.origin), now())).configuration;
    } catch { throw connectorErrors["connector.mcp.authorization"]("MCP 授权会话无效、已取消、已过期或已使用，请重新连接"); }
    return serialized(home, config.connectionId, async () => {
      const secrets = connectorProtocolSecrets(home, config.sessionId);
      try {
        const resolved = await resolveServer(home, config.serviceId, config.endpoint);
        const authority = mcpOperationAuthority(config, resolved, true);
        const session = provider(home, config, authority, state);
        session.checkActive?.();
        if (config.protocol !== "mcp") throw connectorErrors["connector.mcp.authorization"]("授权方式不匹配");
        if (returned && returned.origin + returned.pathname !== config.redirectUri) throw connectorErrors["connector.mcp.authorization"]("返回地址不匹配本次授权");
        if (input.error || returned?.searchParams.get("error")) throw connectorErrors["connector.mcp.authorization"]("授权被取消或拒绝");
        if (!code.trim()) throw connectorErrors["connector.mcp.authorization"]("MCP 未返回授权码，请重新连接");
        await auth(session.oauth, { serverUrl: config.endpoint, authorizationCode: code, fetchFn: session.fetch });
        const connected = await useClient(home, config, authority, inspect, state);
        if (!connected.result) throw connectorErrors["connector.mcp.authorization"]("MCP 授权未完成，请重新连接");
        const result = commitMcpConnection(home, config, state, now(), authority.commit, authority.source);
        return { connectionId: config.connectionId, serviceId: config.serviceId, ...(result.status === "pending" ? result : connected.result) };
      } catch (error) {
        finishConnectorAuthorization(home, state, (input.error || returned?.searchParams.get("error")) === "access_denied" ? "cancelled" : "failed");
        throw error;
      } finally { secrets.clear(); }
    });
  };
  const runConnection = <T>(home: string, id: string, options: McpRequestOptions, run: (connection: PooledMcpConnection, signal: AbortSignal, checkCurrent: () => void) => Promise<T>) =>
    withConnectorRequest(home, id, options.signal, request => serialized(home, id, async () => {
      request.throwIfAborted();
      // The SDK cancels a request whenever its signal aborts, even long after the answer, and `request` aborts when the operation
      // ends. On a reused connection that would send a cancellation for every earlier request, so the SDK gets a signal that
      // follows `request` only while this operation runs.
      const own = new AbortController(), signal = own.signal, follow = () => own.abort(request.reason);
      request.addEventListener("abort", follow, { once: true });
      try {
        const { config, authority, identity } = await active(home, id);
        authority.check();
        const local = config.transport === "stdio" ? localMcpConnectionState(home, config) : undefined;
        const revision = local?.revision ?? withConnectorConnections(home, store => store.require(id), "required").updated_at;
        const checkCurrent = () => { authority.check(); signal.throwIfAborted(); requireSynchronous(options.assertCurrent?.()); };
        let reported = false;
        const report = () => { if (!reported) { reported = true; options.onBusinessDispatch?.(); } };
        // A local program's connection must still be enabled and unchanged at each step, as when it was opened.
        const beforeDispatch = local ? async () => { await options.beforeDispatch?.(); local.check(); } : options.beforeDispatch;
        const target = { home, id, project: options.session?.project ?? null, subject: options.session?.subject ?? MCP_PERSON_SUBJECT, delegator: options.session?.delegator,
          fingerprint: fingerprintOf(home, config, identity, revision, Boolean(authority.server.stdio)) };
        let dispatch = trackMcpDispatch(report);
        // Each attempt has its own dispatch record: a request the server ended its session without handling is sent once more (`pool.use`).
        const attempt = () => {
          dispatch = trackMcpDispatch(report);
          return { signal, beforeDispatch, assertCurrent: checkCurrent, dispatch };
        };
        try {
          if (local) { await beforeDispatch?.(); signal.throwIfAborted(); }
          const result = await pool.use(target, attempt,
            binding => openPooled(home, config, authority, binding),
            async connection => {
              const result = await run(connection, signal, checkCurrent);
              if (local) { await beforeDispatch?.(); signal.throwIfAborted(); }
              return result;
            },
            error => !signal.aborted && (!dispatch.dispatched() || dispatch.answered()) && keepsConnection(error),
            () => !dispatch.dispatched() || options.readOnly === true);
          checkCurrent();
          return result;
        } catch (error) {
          // A connection closed because the person disabled, disconnected or removed it, or its session was withdrawn (a deleted project,
          // an uninstalled plugin, a revoked grant), says so (C-09), never as a server or OAuth failure.
          const withdrawn = refusalNow(() => {
            authority.check();
            local?.check();
          }) ?? mcpWithdrawalOf(error);
          if (!dispatch.dispatched()) throw withdrawn ?? error;
          if (withdrawn) throw new ActionError("actions.outcome_unknown", "MCP 已派发但没有可靠结果，请先核对实际结果", { details: { cause: withdrawn.code } });
          const handled = safeError(error, dispatch.refusal());
          if (handled.code === "connector.mcp.provider" && typeof handled.details?.jsonrpc_code === "number") throw handled;
          throw new ActionError("actions.outcome_unknown", "MCP 已派发但没有可靠结果，请先核对实际结果", { details: handled.details });
        }
      } finally { request.removeEventListener("abort", follow); }
    }));
  /** Lists the server's tools and resources on the connection and keeps the listing while the server says it announces changes. */
  const listOn = async (connection: PooledMcpConnection, signal: AbortSignal) => {
    const since = connection.listing();
    const listed = await inspect(connection.client, signal);
    connection.remember(listed, since);
    return listed;
  };
  /** An explicit check always lists again. */
  const inspectMcpConnection = (home: string, id: string, options: McpRequestOptions = {}) => runConnection(home, id, options, listOn);
  const getMcpConnectionDescriptor = async (home: string, id: string, options: { signal?: AbortSignal } = {}) => {
    const { config: before, authority } = await active(home, id);
    const row = withConnectorConnections(home, store => store.require(id), "required");
    const revision = createHash("sha256").update(JSON.stringify([row.updated_at, before.transport === "stdio" ? before.launch : before.endpoint, before.mode])).digest("hex");
    const capabilities = await inspectMcpConnection(home, id, options);
    authority.check();
    if (withConnectorConnections(home, store => store.require(id), "required").updated_at !== row.updated_at) throw connectorErrors["connector.mcp.configuration"]("连接已改变，请重新读取");
    return { kind: "mcp" as const, connection_id: id, service_id: row.service_id, display_name: row.display_name, revision, available: true, ...capabilities };
  };
  // A call goes by the tools as listed on its connection: listed again unless the server announces changes and has announced none.
  const callMcpConnectionTool = (home: string, id: string, name: string, args: Record<string, unknown>, options: McpToolRequestOptions = {}) => runConnection(home, id, options, async (connection, signal, checkCurrent) => {
    if (!name.trim() || name.length > 256) throw connectorErrors["connector.mcp.configuration"]("MCP 工具名称无效");
    const kept = connection.inspection;
    const available = kept ?? await listOn(connection, signal);
    await options.beforeDispatch?.(); signal.throwIfAborted();
    checkCurrent();
    // Only a listing made now is news (it confirms the connection and may show a change); a kept one was reported when it was made.
    if (!kept) options.onInspection?.(available);
    const tool = available.tools.find(tool => tool.name === name);
    if (!tool) throw new ActionError("actions.provider_changed", "此连接已不再提供所选工具，请重新选择");
    if (options.expectedInputFingerprint && options.expectedInputFingerprint !== mcpInputFingerprint(tool.inputSchema)) {
      throw new ActionError("actions.provider_changed", "MCP 工具的参数合同已变化，原引用已保留，请重新选择并授权");
    }
    await options.beforeDispatch?.();
    signal.throwIfAborted(); checkCurrent();
    return connection.client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT, signal });
  });
  const readMcpConnectionResource = (home: string, id: string, uri: string, options: McpRequestOptions = {}) => runConnection(home, id, options, async ({ client }, signal, checkCurrent) => {
    if (!uri.trim() || uri.length > 4096) throw connectorErrors["connector.mcp.configuration"]("资源 URI 无效");
    await options.beforeDispatch?.();
    signal.throwIfAborted(); checkCurrent();
    return client.readResource({ uri }, { timeout: REQUEST_TIMEOUT, signal });
  });
  const resolveMcpConnectionToken = (home: string, id: string, endpoint: string) => serialized(home, id, async () => {
    const { config, authority } = await active(home, id);
    if (config.transport === "stdio") throw connectorErrors["connector.mcp.configuration"]("本地 MCP 没有可供远程连接复用的令牌");
    if (new URL(endpoint).href !== config.endpoint) throw connectorErrors["connector.mcp.configuration"]("MCP 连接只能用于已绑定的完整服务地址");
    const ready = await useClient(home, config, authority, async () => true);
    if (!ready.result) throw connectorErrors["connector.mcp.authorization"]("MCP 需要重新授权");
    authority.check();
    return connectorProtocolSecrets(home, id).get("access") ?? null;
  });
  return { startMcpConnection, completeMcpAuthorization, inspectMcpConnection, callMcpConnectionTool, readMcpConnectionResource, getMcpConnectionDescriptor, resolveMcpConnectionToken,
    /** The connections kept open in this Home now, by id. */
    openMcpConnections: pool.openConnections,
    /** Closes this Home's open connections now (the Host also does it when it closes). */
    closeMcpConnections: pool.closeHome,
    /** Closes this Home's open connections of the owners that match, now (a deleted project, an uninstalled plugin, a withdrawn grant). */
    withdrawMcpSessions: pool.withdraw };
}

export const { startMcpConnection, completeMcpAuthorization, inspectMcpConnection, callMcpConnectionTool, readMcpConnectionResource, getMcpConnectionDescriptor, resolveMcpConnectionToken, withdrawMcpSessions } = createConnectorMcpHost();

/**
 * A call principal as a session owner: a plugin and an external MCP client by their permission subject key (`plugin:<uuid>`,
 * `mcp_client:<id>`), every other kind is the person's own and shares the person's session (user decision 2026-12-03).
 */
const subjectOf = (principal: CallPrincipal) =>
  principal.kind === "plugin" || principal.kind === "mcp_client" ? subjectKeyOf(permissionSubjectOf(principal)) : MCP_PERSON_SUBJECT;

/**
 * Whose server session an action call shares (`McpSessionOwner`): its project, and the subject of the Host-signed `principal` of the call
 * context, the one source of who is calling (C-05; `audience` and `actor_id` are not read). A call a plugin handed in (`delegated_by`)
 * carries its original caller's principal and records the plugin as `delegator`: it keeps a session apart from that caller's direct one
 * (an external MCP client relayed through a plugin never shares the person's session through the same plugin), and closes with either.
 */
export function mcpSessionOwner(caller: Pick<ActionCallContext, "project_id" | "principal" | "delegated_by">): McpSessionOwner {
  return { project: caller.project_id, subject: subjectOf(caller.principal), ...(caller.delegated_by && { delegator: caller.delegated_by }) };
}
/** A plugin's sessions: its own calls, the calls it handed in for others, and the calls another plugin handed in for it. */
const pluginSessions = (pluginUuid: string) => (session: McpSessionOwner) =>
  session.subject === subjectKeyOf({ kind: "plugin", pluginUuid }) || session.delegator === pluginUuid;
/**
 * An uninstalled or reinstalled plugin's sessions close now (C-09), in every project: since batch 109 one installation is the Home's and an
 * uninstall from any project takes it off everywhere. Its own calls, the calls it relayed and the calls relayed for it close; nobody else's.
 * A session's owner names the plugin by `plugin_uuid` only, so while another installation of the same plugin (another signature,
 * `pluginHeldElsewhereExcluding`) is still installed, its sessions close too, on purpose: closing more is safe (the next call opens a new
 * session under the authority it then has) and closing less would leave a removed installation's session talking to the server.
 */
export function closeInstallationMcpSessions(home: string, record: { plugin_id: string }): Promise<void> {
  return withdrawMcpSessions(home, pluginSessions(record.plugin_id), new ActionError("actions.plugin_unavailable", "插件已卸载"));
}
/** A deleted project's sessions close now. */
export const closeProjectMcpSessions = (home: string, projectId: string): Promise<void> =>
  withdrawMcpSessions(home, owner => owner.project === projectId, new ActionError("actions.unavailable", "所在项目已删除"));

/** Whether a revoked grant's capability is one an MCP connection's call relies on: the external MCP permission, a connector action, or an MCP tool. */
const reachesMcpSessions = (capability: string) => capability === EXTERNAL_MCP_PERMISSION
  || capability.startsWith(`action:${CONNECTOR_MCP_CAPABILITY_PREFIX}`) || capability.startsWith("mcp-tool:");

/**
 * The open sessions a revocation in the unified permission service stops (C-09), or none when its capability is not one an MCP call relies
 * on. Its scope narrows to the project (`partition:<id>`) or covers every project (`home`); its subject names whose sessions: a plugin's
 * (`plugin:<uuid>`: as for an uninstall), one MCP server's (`mcp:<connection>`: whoever uses it), an external MCP client's
 * (`mcp_client:<id>`), or else the person's (the person, the assistant, a task, a workflow); a client's or the person's include the calls a
 * plugin handed in for them. Matched by the session's fields, never by spelling.
 */
export function mcpSessionsRevokedBy(event: PermissionRevokedEvent): ((session: McpSessionView) => boolean) | undefined {
  if (!reachesMcpSessions(event.capability)) return undefined;
  // A scope it cannot read closes in every project: closing too many only reopens them on the next call.
  const project = event.scopeKey.startsWith("partition:") ? event.scopeKey.slice("partition:".length) : undefined;
  const subject = event.subjectKey, named = (prefix: string) => subject.startsWith(prefix) ? subject.slice(prefix.length) : undefined;
  const plugin = named("plugin:"), client = named("mcp_client:"), server = named("mcp:");
  const whose = plugin !== undefined ? pluginSessions(plugin)
    : server !== undefined ? (session: McpSessionView) => session.id === server
    : (session: McpSessionView) => session.subject === (client !== undefined ? subject : MCP_PERSON_SUBJECT);
  return session => (project === undefined || session.project === project) && whose(session);
}
/** Closes the sessions a revocation stops, now; the calls on them report the revocation (`actions.forbidden`). */
export function closeRevokedMcpSessions(home: string, event: PermissionRevokedEvent, withdraw = withdrawMcpSessions): Promise<void> {
  const match = mcpSessionsRevokedBy(event);
  return match ? withdraw(home, match, new ActionError("actions.forbidden", "授权已撤销")) : Promise.resolve();
}

import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ResourceListChangedNotificationSchema, ToolListChangedNotificationSchema, type RequestId } from "@modelcontextprotocol/sdk/types.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { MCP_DEFAULT_WAITS, type McpWaits } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { declaredMcpMethod, type PluginMcpMethodDeclaration, type PluginMcpStdioDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { homeKey } from "@molis-ai/molis-work-storage";
import { type PublicLookup, publicAddress, sendPublicHttpsResponse } from "@molis-ai/molis-work-host-base";
import { connectorHost, type ConnectorIntegrations, type McpServiceOwner } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import { businessMcpRequestId, type LocalMcpConfiguration, type McpDispatch, type McpDispatchWatch, type McpInspection } from "./mcp-local.js";
import { connectorAuthorizationPending, submitConnectorActivation } from "./oauth-authorization.js";
import { mcpEndpointFor, mcpServerFor } from "./oauth-declarations.js";
import { mcpOAuthOrigins } from "./service-records.js";
import type { ConnectorProtocolConfiguration } from "./store-connections.js";
import { connectorProtocolSecrets, onConnectorResourcesClose, subscribeConnectorChanges, withConnectorConnections } from "./store-lifecycle.js";

// ---------------------------------------------------------------------------
// MCP configuration, source pinning & commit
// ---------------------------------------------------------------------------

export interface McpServerConfiguration {
  endpoint: string;
  auth?: "oauth" | "bearer" | "either" | "none";
  registration?: "manual";
  tokenScheme?: "Sentry-Bearer";
  endpointPattern?: RegExp;
  stdio?: PluginMcpStdioDeclaration;
  loopback?: true;
}

/** R8 L5-16: bounds one JSON answer or one SSE event held in Host memory by the MCP SDK. */
export const MCP_MESSAGE_MAX_BYTES = 16 * 1024 * 1024;

export interface McpConfiguration extends ConnectorProtocolConfiguration {
  protocol: "mcp";
  endpoint: string;
  displayName: string;
  redirectUri: string;
  sessionId: string;
  mode: "oauth" | "bearer" | "none";
  transport: "http" | "sse";
  /** The header the saved sign-in is sent in as it is; without one it goes out as a bearer token. */
  signInHeader?: string;
  /** Set by the person for an address they typed. */
  waits?: McpWaits;
  discovery?: OAuthDiscoveryState;
  source?: McpSourcePin;
  sourceGeneration?: string;
  tokenScheme?: "Sentry-Bearer";
  previousRevision?: string;
  previousDisconnectedAt?: string | null;
}

export interface McpRequestOptions {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertCurrent?(): void;
  retired?(): void;
  onBusinessDispatch?: () => void;
  dispatch?: McpDispatch;
  session?: McpSessionOwner;
  readOnly?: boolean;
}

const NO_OPERATION: McpRequestOptions = Object.freeze({});
export const noOperation = () => NO_OPERATION;

export type StoredMcpConfiguration = McpConfiguration | LocalMcpConfiguration;

/** Stable data kept with the connection; an installation's current generation is deliberately separate. */
export interface McpSourcePin {
  readonly stdio?: true;
  readonly plugin_id: string;
  readonly install_id: string;
  readonly declaration: string;
  readonly endpoint: string;
  readonly mode: McpConfiguration["mode"];
}
export interface McpSourceSnapshot extends McpSourcePin {
  readonly installation_generation: string;
}
/** Internal final-commit authority, never serialized or accepted from an action/form. */
export type McpSourceCheck = (config: McpConfiguration, snapshot?: McpSourceSnapshot) => void;

export interface McpOperationAuthority {
  readonly server: McpServerConfiguration;
  readonly source?: McpSourceSnapshot;
  check(): void;
  readonly commit: McpSourceCheck;
  readonly oauthOrigins?: readonly string[];
}

export async function resolveMcpServer(home: string, serviceId: string, requested?: string, testServers?: Readonly<Record<string, McpServerConfiguration>>) {
  const registry = await connectorHost().integrations.running(home), owner = registry.mcpOwner(serviceId);
  const server = testServers ? (Object.hasOwn(testServers, serviceId) ? testServers[serviceId] : undefined) : mcpServerFor(owner?.method, requested);
  const endpoint = mcpEndpointFor(server ? { [serviceId]: server } : {}, serviceId, requested, Boolean(testServers));
  const remote = !testServers && owner && "auth" in owner.method && !server?.loopback ? owner.method : undefined;
  const oauthOrigins = remote ? mcpOAuthOrigins(remote) : owner ? [new URL(endpoint).origin] : undefined;
  return { registry, owner, endpoint, oauthOrigins, server: server ?? { endpoint, auth: "either" as const } };
}

export function mcpOperationAuthority(config: McpConfiguration, resolved: Awaited<ReturnType<typeof resolveMcpServer>>, pending: boolean,
  current: () => void = () => {}): McpOperationAuthority {
  const source = captureMcpSource(resolved.registry, config, pending), commit = mcpSourceCheck(resolved.registry);
  return { server: resolved.server, oauthOrigins: resolved.oauthOrigins, source, commit, check: () => { current(); commit(config, source); } };
}

/** Capture one source generation for the whole operation; address validation belongs to its protocol Host. */
export async function captureMcpOperationSource(home: string, id: string) {
  const { config, revision } = activeMcpConfiguration(home, id);
  const registry = await connectorHost().integrations.running(home);
  const source = config.transport === "stdio" ? undefined : captureMcpSource(registry, config);
  const identity = mcpConnectionIdentity(config);
  const check = () => {
    const latest = activeMcpConfiguration(home, id);
    if (mcpConnectionIdentity(latest.config) !== identity) {
      throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
    }
    if (latest.config.transport !== "stdio") assertMcpSource(registry, latest.config, source);
  };
  const checkCredential = () => {
    check();
    if (activeMcpConfiguration(home, id).revision !== revision) throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
  };
  checkCredential();
  return { config, registry, source, identity, check, checkCredential };
}

/** D-22. The durable source pin identifies the service. Its running generation is still fenced by assertMcpSource. */
export function mcpConnectionIdentity(config: StoredMcpConfiguration) {
  return createHash("sha256").update(JSON.stringify([config.connectionId, mcpOperationTarget(config),
    config.transport === "stdio" ? null : config.source ?? null])).digest("hex");
}

function mcpOperationTarget(config: StoredMcpConfiguration) {
  return [config.serviceId, config.transport, config.mode, config.transport === "stdio"
    ? config.launch : [config.endpoint, config.tokenScheme ?? null]];
}

/** Persistent stable pins are checked once before this operation captures its current generation. */
export async function activeMcpOperation(home: string, id: string, testServers?: Readonly<Record<string, McpServerConfiguration>>):
Promise<{ config: StoredMcpConfiguration; authority: McpOperationAuthority; identity: string }> {
  const captured = await captureMcpOperationSource(home, id), { config, registry, source, identity } = captured;
  if (config.transport === "stdio") return { config, identity, authority: { server: { endpoint: "" }, check: captured.checkCredential, commit: () => {} } };
  const resolved = await resolveMcpServer(home, config.serviceId, config.endpoint, testServers);
  const authority = { server: resolved.server, oauthOrigins: resolved.oauthOrigins, source, commit: mcpSourceCheck(registry), check: () => {
    captured.checkCredential();
    if (config.tokenScheme !== resolved.server.tokenScheme) throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
  } };
  authority.check();
  return { config, authority, identity };
}

/** Saved with each connection, reading listed fields only so key ordering never forces re-login. */
export function mcpDeclarationFingerprint(method: PluginMcpMethodDeclaration): string {
  const fields = "auth" in method ? [method.kind, method.endpoint, method.auth, method.registration ?? "dynamic",
    method.endpoint_pattern?.source ?? null, method.endpoint_pattern?.flags ?? null, method.token_scheme ?? "Bearer", ...(method.oauth_origins ? [method.oauth_origins] : [])]
    : "stdio" in method ? [method.kind, method.endpoint, method.stdio.package, method.stdio.entry, method.stdio.args, Object.entries(method.stdio.environment).sort()]
    : [method.kind, method.loopback];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function mcpSourcePin(owner: McpServiceOwner, endpoint: string, mode: McpConfiguration["mode"]): McpSourcePin {
  return { plugin_id: owner.plugin_id, install_id: owner.install_id,
    declaration: mcpDeclarationFingerprint(owner.method), endpoint, mode, ...("stdio" in owner.method ? { stdio: true } : {}) };
}

function samePin(left: McpSourcePin | undefined, right: McpSourcePin): boolean {
  return Boolean(left && left.plugin_id === right.plugin_id && left.install_id === right.install_id && left.declaration === right.declaration && left.endpoint === right.endpoint && left.mode === right.mode && left.stdio === right.stdio);
}

/** A changed or withdrawn service cannot revive an operation that began before the change. */
export function assertMcpSource(registry: ConnectorIntegrations, config: McpConfiguration, snapshot?: McpSourceSnapshot): void {
  if (config.serviceId === CUSTOM_MCP_SERVICE) return;
  const owner = registry.mcpOwner(config.serviceId);
  if (!owner || !snapshot || owner.installation_generation !== snapshot.installation_generation) throw connectorErrors["connector.mcp.configuration"]("MCP provider installation changed", { key: "workbench.connectors.error.mcp-owner" });
  const pin = mcpSourcePin(owner, config.endpoint, config.mode);
  if (!samePin(config.source, pin) || !samePin(snapshot, pin)) throw connectorErrors["connector.mcp.configuration"]("MCP provider declaration is missing or changed", { key: "workbench.connectors.error.mcp-owner" });
}

// A pending authorization cannot be redeemed by a different Host process (S-37).
export const mcpHostSession = randomUUID();

export function captureMcpSource(registry: ConnectorIntegrations, config: McpConfiguration, pending = false): McpSourceSnapshot | undefined {
  if (config.serviceId === CUSTOM_MCP_SERVICE) return undefined;
  const owner = registry.mcpOwner(config.serviceId);
  if (!owner || !config.source) throw connectorErrors["connector.mcp.configuration"]("MCP provider declaration is missing or changed", { key: "workbench.connectors.error.mcp-owner" });
  if (pending && config.sourceGeneration !== mcpHostSession + owner.installation_generation) {
    throw connectorErrors["connector.mcp.configuration"]("MCP provider installation changed", { key: "workbench.connectors.error.mcp-owner" });
  }
  const snapshot = { ...config.source, installation_generation: owner.installation_generation };
  assertMcpSource(registry, config, snapshot);
  return snapshot;
}

export function mcpSourceCheck(registry: ConnectorIntegrations): McpSourceCheck {
  return (config, snapshot) => assertMcpSource(registry, config, snapshot);
}

type OriginalMcpContribution = Pick<McpServiceOwner, "plugin_id"> & { readonly declaration: string };
let originalMcpContributions: ReadonlyMap<string, OriginalMcpContribution> | undefined;

export function productMcpClientEligible(serviceId: string, owner: McpServiceOwner | undefined): boolean {
  if (!owner?.home) return false;
  if (!connectorHost().release.runsOwnPackage(owner.home, owner.install_id, owner.plugin_id)) return false;
  return originalMcpClient(serviceId, owner.plugin_id, mcpDeclarationFingerprint(owner.method));
}

function originalMcpClient(serviceId: string, plugin: string, declaration: string): boolean {
  if (!originalMcpContributions) {
    const contributions = new Map<string, OriginalMcpContribution>();
    for (const manifest of connectorHost().release.manifests()) for (const service of manifest.connection_services ?? []) {
      const method = service.auth.methods.find(declaredMcpMethod);
      if (method) contributions.set(service.service_id, { plugin_id: manifest.plugin_uuid, declaration: mcpDeclarationFingerprint(method) });
    }
    originalMcpContributions = contributions;
  }
  const original = originalMcpContributions.get(serviceId);
  return Boolean(original && plugin === original.plugin_id && declaration === original.declaration);
}

/** Only custom endpoints and the release's exact approved clients may export a token over the Agent bridge. */
export function mcpCredentialBridge(config: McpConfiguration): boolean {
  if (config.serviceId === CUSTOM_MCP_SERVICE) return true;
  return Boolean(config.source && originalMcpClient(config.serviceId, config.source.plugin_id, config.source.declaration));
}

function activeMcpConfiguration(home: string, id: string) {
  return withConnectorConnections(home, (store, readProtocol) => {
    const connection = store.require(id);
    if (connection.auth_method !== "mcp" || !connection.enabled || connection.disconnected_at) throw connectorErrors["connector.mcp.disconnected"]("MCP connection disconnected", { key: "workbench.connectors.error.disconnected" });
    if (store.addressChange(connection)) throw connectorErrors["connector.mcp.configuration"]("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
    const config = readProtocol<StoredMcpConfiguration>(id);
    if (!config || config.protocol !== "mcp" || config.serviceId !== connection.service_id) throw connectorErrors["connector.mcp.configuration"]("MCP configuration missing or mismatched", { key: "workbench.connectors.error.reconnect" });
    return { config, revision: connection.updated_at };
  }, "required");
}

export function assertMcpAuthorizationPending(home: string, state: string, now: number): void {
  if (!connectorAuthorizationPending(home, state, now)) throw connectorErrors["connector.mcp.authorization"]("MCP authorization is no longer pending", { key: "workbench.connectors.error.authorization-ended" });
}

/** Synchronous owner commit: cancellation cannot interleave after the final authority check. */
export function commitMcpConnection(home: string, config: McpConfiguration, state: string, now: number, check: McpSourceCheck, declaration?: McpSourceSnapshot) {
  assertMcpAuthorizationPending(home, state, now);
  check(config, declaration);
  const previous = withConnectorConnections(home, store => store.get(config.connectionId), true);
  if (previous && (previous.updated_at !== config.previousRevision || previous.disconnected_at !== config.previousDisconnectedAt)) throw connectorErrors["connector.mcp.configuration"]("Connection changed during MCP authorization", { key: "workbench.connectors.error.authorization-changed" });
  const staged = connectorProtocolSecrets(home, config.sessionId);
  const final = connectorProtocolSecrets(home, config.connectionId);
  const credentials = Object.fromEntries(["oauth", "access", "expires", "client"].map(name => [final.reference(name), staged.get(name)]));
  const saved = { ...config, sessionId: config.connectionId };
  delete saved.previousRevision;
  delete saved.previousDisconnectedAt;
  delete saved.sourceGeneration;
  return submitConnectorActivation(home, state, { kind: "mcp", declaration, target: { connectionId: config.connectionId, expectedRevision: config.previousRevision },
    credentials, protocol: saved, input: { connectionId: config.connectionId, serviceId: config.serviceId, displayName: config.displayName,
      endpoint: config.endpoint, credentialRef: config.mode === "none" ? null : final.reference("access"),
      refreshRef: config.mode === "oauth" ? final.reference("oauth") : null, expiresRef: config.mode === "oauth" ? final.reference("expires") : null } }, check);
}

// ---------------------------------------------------------------------------
// Scoped MCP connection pool (C-02, C-09, C-11)
// ---------------------------------------------------------------------------

export interface McpOperationControl extends McpDispatchWatch {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  retired?(): void;
}
export interface McpConnectionBinding { control: McpOperationControl }
export interface OpenedMcpConnection {
  client: Client;
  prepare?(): Promise<void>;
  pushChannel?(): number | undefined;
  ended?(error: unknown): boolean;
  close(): Promise<void>;
}
export interface McpListingStart { readonly generation: number; readonly channel: number | undefined }
export interface PooledMcpConnection {
  readonly client: Client;
  readonly inspection?: McpInspection;
  listing(): McpListingStart;
  remember(inspection: McpInspection, since: McpListingStart): void;
}
export interface McpSessionOwner { project: string | null; subject: string; delegator?: string }
export interface McpSessionView extends McpSessionOwner { readonly id: string }

const withdrawals = new WeakSet<object>();

export function mcpWithdrawalOf(error: unknown): ActionError | undefined {
  return typeof error === "object" && error !== null && withdrawals.has(error) ? error as ActionError : undefined;
}

export interface McpPoolTarget extends McpSessionOwner { home: string; id: string; fingerprint: string; idleMs?: number }
export type McpIdleRelease = (release: () => void, idleMs: number) => () => void;

interface PoolEntry extends McpSessionOwner {
  readonly home: string;
  readonly id: string;
  readonly fingerprint: string;
  readonly binding: McpConnectionBinding;
  opened?: Promise<OpenedMcpConnection>;
  connection?: OpenedMcpConnection;
  pooled?: PooledMcpConnection;
  busy: number;
  turn: Promise<void>;
  cancelIdle?: () => void;
  closed?: Promise<void>;
  withdrawal?: ActionError;
}

const IDLE: McpOperationControl = Object.freeze({});
function closedControl(entry: { withdrawal?: ActionError }): McpOperationControl {
  const refuse = () => { throw entry.withdrawal ?? new Error("MCP connection closed"); };
  return Object.freeze({ beforeDispatch: refuse, assertCurrent: refuse, retired: refuse });
}

export const MCP_LISTING_MAX_AGE_MS = 5 * 60_000;
const afterQuietSpell: McpIdleRelease = (release, idleMs) => {
  const timer = setTimeout(release, idleMs);
  timer.unref?.();
  return () => clearTimeout(timer);
};

function pooledConnection(entry: PoolEntry, opened: OpenedMcpConnection, now: () => number, retire: (entry: PoolEntry) => Promise<void>): PooledMcpConnection {
  let generation = 0;
  let kept: { inspection: McpInspection; channel: number; at: number } | undefined;
  const forget = () => { generation++; kept = undefined; };
  opened.client.setNotificationHandler(ToolListChangedNotificationSchema, forget);
  opened.client.setNotificationHandler(ResourceListChangedNotificationSchema, forget);
  const onclose = opened.client.onclose;
  opened.client.onclose = () => { onclose?.(); void retire(entry); };
  const channel = () => opened.pushChannel?.();
  return {
    client: opened.client,
    get inspection() { return kept && kept.channel === channel() && now() - kept.at < MCP_LISTING_MAX_AGE_MS ? kept.inspection : undefined; },
    listing: () => ({ generation, channel: channel() }),
    remember(inspection, since) {
      const announces = opened.client.getServerCapabilities()?.tools?.listChanged === true;
      kept = announces && since.generation === generation && since.channel !== undefined && since.channel === channel() ? { inspection, channel: since.channel, at: now() } : undefined;
    },
  };
}

/** One live MCP connection per (Home, connection, project, subject, delegator, fingerprint) with immediate C-09 withdrawal. */
export function createMcpConnectionPool(options: { idleRelease?: McpIdleRelease; now?: () => number } = {}) {
  const idleRelease = options.idleRelease ?? afterQuietSpell;
  const now = options.now ?? Date.now;
  const entries = new Map<string, PoolEntry>();
  const homes = new Map<string, () => void>();
  const keyOf = (home: string, id: string, owner: McpSessionOwner) => JSON.stringify([home, id, owner.project, owner.subject, owner.delegator ?? null]);

  function watchHome(home: string) {
    if (!homes.has(home)) homes.set(home, subscribeConnectorChanges(home, id => { void close(home, id); }));
  }
  function unwatchIdleHome(home: string) {
    if ([...entries.values()].some(entry => entry.home === home)) return;
    homes.get(home)?.();
    homes.delete(home);
  }
  function retire(entry: PoolEntry, withdrawal?: ActionError): Promise<void> {
    if (entry.closed) return entry.closed;
    entry.withdrawal = withdrawal;
    if (withdrawal) withdrawals.add(withdrawal);
    const key = keyOf(entry.home, entry.id, entry);
    if (entries.get(key) === entry) entries.delete(key);
    entry.cancelIdle?.();
    entry.binding.control = closedControl(entry);
    entry.closed = entry.opened ? entry.opened.then(opened => opened.close(), () => {}).catch(() => {}) : Promise.resolve();
    unwatchIdleHome(entry.home);
    return entry.closed;
  }

  async function close(home: string, id: string): Promise<void> {
    const name = homeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && entry.id === id).map(entry => retire(entry)));
  }
  async function closeHome(home: string): Promise<void> {
    const name = homeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name).map(entry => retire(entry)));
  }
  async function withdraw(home: string, match: (session: McpSessionView) => boolean, reason: ActionError): Promise<void> {
    const name = homeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && match(entry)).map(entry => retire(entry, reason)));
  }
  onConnectorResourcesClose(closeHome);

  async function useOnce<T>(target: McpPoolTarget, control: McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, outcome: { ended: boolean }): Promise<T> {
    const name = homeKey(target.home), key = keyOf(name, target.id, target);
    let entry = entries.get(key);
    if (entry && entry.fingerprint !== target.fingerprint) { await retire(entry); entry = undefined; }
    if (!entry) {
      entry = { home: name, id: target.id, project: target.project, subject: target.subject, delegator: target.delegator, fingerprint: target.fingerprint, binding: { control: IDLE }, busy: 0, turn: Promise.resolve() };
      entries.set(key, entry);
      watchHome(name);
    }
    const current = entry;
    current.cancelIdle?.(); current.cancelIdle = undefined; current.busy++;
    const before = current.turn;
    let done!: () => void;
    current.turn = new Promise(resolve => { done = resolve; });
    try {
      await before;
      control.signal?.throwIfAborted();
      if (current.closed) throw current.withdrawal ?? new Error("MCP connection closed");
      current.binding.control = control;
      const reused = Boolean(current.opened);
      current.opened ??= open(current.binding).then(opened => {
        current.connection = opened;
        current.pooled = pooledConnection(current, opened, now, retire);
        return opened;
      });
      const opened = await current.opened;
      control.signal?.throwIfAborted();
      if (current.closed) throw current.withdrawal ?? new Error("MCP connection closed");
      if (reused) await opened.prepare?.();
      return await run(current.pooled!);
    } catch (error) {
      outcome.ended = current.connection?.ended?.(error) === true;
      if (outcome.ended || !current.pooled || current.closed || !keep(error)) await retire(current);
      throw current.withdrawal ?? error;
    } finally {
      current.busy--;
      if (!current.closed) current.binding.control = IDLE;
      if (!current.closed && current.busy === 0) current.cancelIdle = idleRelease(() => { void retire(current); }, target.idleMs ?? MCP_DEFAULT_WAITS.idle_timeout_ms);
      done();
    }
  }

  async function use<T>(target: McpPoolTarget, control: () => McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, resend: () => boolean): Promise<T> {
    const first = { ended: false };
    try { return await useOnce(target, control(), open, run, keep, first); }
    catch (error) { if (!first.ended || mcpWithdrawalOf(error) || !resend()) throw error; }
    return useOnce(target, control(), open, run, keep, { ended: false });
  }

  const openConnections = (home: string) => [...new Set([...entries.values()].filter(entry => entry.home === homeKey(home) && !entry.closed).map(entry => entry.id))];
  return { use, close, closeHome, withdraw, openConnections };
}

// ---------------------------------------------------------------------------
// Public-HTTPS / SSE fetch & size guard for remote MCP transports
// ---------------------------------------------------------------------------

async function readMcpFetchBody(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Uint8Array | undefined> {
  const raw = init?.body !== undefined ? init.body : input instanceof Request ? await input.clone().arrayBuffer() : undefined;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") return Buffer.from(raw, "utf8");
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof URLSearchParams) return Buffer.from(raw.toString(), "utf8");
  if (raw instanceof Blob) return new Uint8Array(await raw.arrayBuffer());
  throw connectorErrors["connector.mcp.configuration"]("Unsupported MCP request body", { key: "common.error.invalid" });
}

function publicMcpTarget(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (url.username || url.password || url.protocol !== "https:" || (isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.configuration"]("Unsafe MCP authorization URL", { key: "workbench.connectors.error.authorization-address" });
}

export function checkMcpOrigin(url: URL, oauthOrigins?: readonly string[], resourceOrigin?: string): void {
  if (oauthOrigins && !oauthOrigins.includes(url.origin) && url.origin !== resourceOrigin) throw connectorErrors["connector.mcp.authorization"]("Unconfirmed MCP authorization origin", { key: "workbench.connectors.error.authorization-origin" });
}

/** Bounds each message of an HTTP/SSE MCP response to `maxBytes` (L5-16). */
export function limitMcpMessages(response: Response, maxBytes: number): Response {
  if (!response.body) return response;
  const events = /^text\/event-stream\b/iu.test(response.headers.get("content-type") ?? ""), reader = response.body.getReader();
  let size = 0, lineStart = true, afterCarriageReturn = false;
  const over = (chunk: Uint8Array): boolean => {
    if (!events) return (size += chunk.byteLength) > maxBytes;
    for (const byte of chunk) {
      if (byte === 0x0a && afterCarriageReturn) { afterCarriageReturn = false; continue; }
      afterCarriageReturn = byte === 0x0d;
      if (byte === 0x0a || byte === 0x0d) {
        if (lineStart) size = 0;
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
          controller.error(connectorErrors["connector.mcp.provider"]("MCP message exceeds the size limit", { key: "workbench.connectors.error.response-limit", args: { limit: maxBytes / 1024 / 1024 } }));
          return;
        }
        controller.enqueue(value);
      } catch (error) { controller.error(error); }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function isEventStreamRequest(method: string, headers: Headers): boolean {
  return method.toUpperCase() === "GET" && /\btext\/event-stream\b/iu.test(headers.get("accept") ?? "");
}

/** Public-HTTPS / origin-pinned / dispatch-tracked fetch wrapper for remote MCP transports (S-10, C-04, C-09). */
export function guardConnectorMcpFetch(config: McpConfiguration, { server, oauthOrigins }: McpOperationAuthority, checkActive: () => void, operation: () => McpRequestOptions, testEndpoints: boolean, lookup?: PublicLookup): typeof fetch {
  return async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((value, key) => mergedHeaders.set(key, value));
    const control = operation();
    const own = isEventStreamRequest(method, mergedHeaders);
    const { signal, beforeDispatch, dispatch }: McpRequestOptions = own ? {} : control;
    const current = own ? () => { checkActive(); operation().retired?.(); }
      : () => { checkActive(); if (operation() !== control) throw connectorErrors["connector.mcp.provider"]("MCP operation ended", { key: "common.error.invalid" }); };
    current();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const configured = new URL(config.endpoint);
    checkMcpOrigin(url, oauthOrigins, configured.origin);
    const permittedLocal = url.origin === configured.origin && (testEndpoints || isLoopbackHttpUrl(configured) && (config.serviceId === CUSTOM_MCP_SERVICE || server.loopback && url.href === configured.href));
    if (!permittedLocal) publicMcpTarget(url);
    else if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:")) throw connectorErrors["connector.mcp.configuration"]("Unsafe MCP authorization URL", { key: "workbench.connectors.error.authorization-address" });
    await beforeDispatch?.();
    current();
    init?.signal?.throwIfAborted();
    let pendingBusinessId: RequestId | undefined;
    if (dispatch && method === "POST" && typeof init?.body === "string" && /^application\/json(?:\s*;|$)/iu.test(mergedHeaders.get("content-type") ?? "")) {
      pendingBusinessId = businessMcpRequestId(JSON.parse(init.body));
    }
    const markDispatched = () => {
      if (pendingBusinessId !== undefined && dispatch && !dispatch.dispatched()) dispatch.send(pendingBusinessId);
    };
    const requestSignal = AbortSignal.any([...(init?.signal ? [init.signal] : []), ...(signal ? [signal] : [])]);
    if (permittedLocal) {
      markDispatched();
      const response = await fetch(input, { ...init, redirect: "error", signal: requestSignal });
      current();
      return limitMcpMessages(response, MCP_MESSAGE_MAX_BYTES);
    }
    const body = await readMcpFetchBody(input, init);
    const response = await sendPublicHttpsResponse({
      url, method, headers: Object.fromEntries(mergedHeaders.entries()),
      ...(body !== undefined ? { body } : {}),
      signal: requestSignal,
      ...(lookup ? { lookup } : {}),
      ...(beforeDispatch || pendingBusinessId !== undefined ? { beforeEffect: async () => { await beforeDispatch?.(); current(); markDispatched(); } } : {}),
      current,
      redirect: oauthOrigins ? "manual" : { check: publicMcpTarget, credentials: config.signInHeader ? [config.signInHeader] : [] },
      failure: (reason, _detail, outcome) => {
        if (outcome === "unknown") return new ActionError("actions.outcome_unknown", "MCP call dispatched without a reliable result", { text_key: "common.service.unknown" });
        return reason === "private_address"
          ? connectorErrors["connector.mcp.configuration"]("Unsafe MCP authorization URL", { key: "workbench.connectors.error.authorization-address" })
          : connectorErrors["connector.mcp.provider"]("MCP transport failed", { key: "workbench.connectors.error.mcp-failed" });
      },
    });
    current();
    return limitMcpMessages(response, MCP_MESSAGE_MAX_BYTES);
  };
}

export function watchEventStream(fetchFn: typeof fetch): { fetch: typeof fetch; channel(): number | undefined } {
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
          if (done) { ended(); controller.close(); } else controller.enqueue(value);
        } catch (error) { ended(); controller.error(error); }
      },
      cancel(reason) { ended(); return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return { fetch: watched, channel: () => open ? opened : undefined };
}

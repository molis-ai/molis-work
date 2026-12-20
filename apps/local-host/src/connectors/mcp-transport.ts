import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { isAbsolute, join } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { type OAuthClientProvider, type OAuthDiscoveryState, UnauthorizedError, auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type { LocalMcpSetupInput } from "./action-schema.js";
import { ConnectorMcpClient } from "./mcp-client.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport, SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { type StdioServerParameters, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, type JSONRPCMessage, McpError, type RequestId, ResourceListChangedNotificationSchema, ToolListChangedNotificationSchema, isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";
import { type ActionCallContext, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { type StdioMcpLaunch, stdioMcpLaunch } from "../stdio-mcp-launch.js";
import { hostChildEnvironment, inheritableEnvironment, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { isLoopbackHttpOrigin, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { type CallPrincipal, capability, mcpActionReference, type PermissionRevokedEvent, permissionSubjectOf, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { declaredMcpMethod, type PluginMcpMethodDeclaration, type PluginMcpStdioDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { assertSecretStoreWritable } from "@molis-ai/molis-work-storage";
import { hostLog } from "../host-log.js";
import { connectorMcpProviderId } from "../local-provider-permissions.js";
import { type IntegrationRegistry, type McpServiceOwner, homeIntegrationRegistry } from "../integration-registry.js";
import { PREINSTALLED_LIST, isPreinstalledRecord } from "../preinstalled-packages.js";
import { withReadOnlyHomePluginStore } from "../home-plugin-store.js";
import { readPluginRuntimeRecord } from "@molis-ai/molis-work-plugin-runtime";
import { PRODUCT_VERSION } from "../product-version.js";
import { publicAddress, sendPublicHttpsResponse, type PublicLookup } from "../public-https.js";
import { assertConnectorCredentialVault, MCP_CALLBACK as CALLBACK, mcpOAuthOrigins } from "./install-auth.js";
import { type ConnectorSetupPlan, beginConnectorAuthorization, checkConnectorSetupSubmission, connectorAuthorizationPending, connectorProductAuth, finishConnectorAuthorization, saveConnectorAuthorizationPresentation, startConnectorSetupSubmission, submitConnectorActivation } from "./oauth.js";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, CUSTOM_MCP_SERVICE, type ConnectorProtocolConfiguration, EXTERNAL_MCP_PERMISSION, connectorHomeKey, connectorProtocolSecrets, mcpInputFingerprint, onConnectorResourcesClose, subscribeConnectorChanges, withConnectorConnections, withConnectorProtocols, withConnectorRequest } from "./store.js";
import { type ConnectorActivation, activateConnectorConnection, mcpAuthentication, mcpEndpointFor, mcpServerFor } from "./oauth.js";

// ---------------------------------------------------------------------------
// connector-mcp-configuration.ts
// ---------------------------------------------------------------------------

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

/** The same current declaration supplies directory/setup data and the network operation's effective server. */
export async function resolveMcpServer(home: string, serviceId: string, requested?: string, testServers?: Readonly<Record<string, McpServerConfiguration>>) {
  const registry = await homeIntegrationRegistry(home), owner = registry.mcpOwner(serviceId);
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
  const registry = await homeIntegrationRegistry(home);
  const source = config.transport === "stdio" ? undefined : captureMcpSource(registry, config);
  const identity = mcpConnectionIdentity(config);
  const check = () => {
    const latest = activeMcpConfiguration(home, id);
    if (mcpConnectionIdentity(latest.config) !== identity) {
      throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
    }
    if (latest.config.transport !== "stdio") assertMcpSource(registry, latest.config, source);
  };
  // C-02. A credential exchange remains bound to the revision it actually read.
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

/** Saved with each connection, so it reads the listed fields only: how a Manifest orders its keys must not ask anyone to sign in again. */
export function mcpDeclarationFingerprint(method: PluginMcpMethodDeclaration): string {
  // The pin keeps the address beside this, which already tells a remote server from its desktop app.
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
export function assertMcpSource(registry: IntegrationRegistry, config: McpConfiguration, snapshot?: McpSourceSnapshot): void {
  if (config.serviceId === CUSTOM_MCP_SERVICE) return;
  const owner = registry.mcpOwner(config.serviceId);
  if (!owner || !snapshot || owner.installation_generation !== snapshot.installation_generation) throw connectorErrors["connector.mcp.configuration"]("MCP provider installation changed", { key: "workbench.connectors.error.mcp-owner" });
  const pin = mcpSourcePin(owner, config.endpoint, config.mode);
  if (!samePin(config.source, pin) || !samePin(snapshot, pin)) throw connectorErrors["connector.mcp.configuration"]("MCP provider declaration is missing or changed", { key: "workbench.connectors.error.mcp-owner" });
}

// A pending authorization cannot be redeemed by a different Host process (S-37). Partitions share that Host.
const mcpHostSession = randomUUID();

export function captureMcpSource(registry: IntegrationRegistry, config: McpConfiguration, pending = false): McpSourceSnapshot | undefined {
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

export function mcpSourceCheck(registry: IntegrationRegistry): McpSourceCheck {
  return (config, snapshot) => assertMcpSource(registry, config, snapshot);
}

type OriginalMcpContribution = Pick<McpServiceOwner, "plugin_id"> & { readonly declaration: string };
let originalMcpContributions: ReadonlyMap<string, OriginalMcpContribution> | undefined;

/**
 * Derived once from the Manifests of the release's preinstalled packages, never from the Home's current claimant: the owner's installation
 * must run the package the release lists for its UUID (129-6 ②), and declare the method as that package does.
 */
export function productMcpClientEligible(serviceId: string, owner: McpServiceOwner | undefined): boolean {
  if (!owner?.home) return false;
  // Read here, only where a product client is chosen: the owner's row in its Home must run the listed package of its UUID.
  const record = withReadOnlyHomePluginStore(owner.home, db => readPluginRuntimeRecord(db, owner.install_id));
  if (record?.plugin_id !== owner.plugin_id || !isPreinstalledRecord(record)) return false;
  return originalMcpClient(serviceId, owner.plugin_id, mcpDeclarationFingerprint(owner.method));
}

function originalMcpClient(serviceId: string, plugin: string, declaration: string): boolean {
  if (!originalMcpContributions) {
    const contributions = new Map<string, OriginalMcpContribution>();
    for (const { manifest } of PREINSTALLED_LIST) for (const service of manifest.connection_services ?? []) {
      const method = service.auth.methods.find(declaredMcpMethod);
      if (method) contributions.set(service.service_id, { plugin_id: manifest.plugin_uuid,
        declaration: mcpDeclarationFingerprint(method) });
    }
    originalMcpContributions = contributions;
  }
  const original = originalMcpContributions.get(serviceId);
  return Boolean(original && plugin === original.plugin_id && declaration === original.declaration);
}

/** The Agent bridge cannot enforce a service's discovery restrictions. Only the deployment's exact approved clients can export a token. */
export function mcpCredentialBridge(config: McpConfiguration): boolean {
  if (config.serviceId === CUSTOM_MCP_SERVICE) return true;
  return Boolean(config.source && originalMcpClient(config.serviceId, config.source.plugin_id, config.source.declaration));
}

/** Protocol owner validates remote addresses and local launch configurations on their separate paths. */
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

// ---------------------------------------------------------------------------
// connector-mcp-inspection.ts
// ---------------------------------------------------------------------------

type Tools = Awaited<ReturnType<Client["listTools"]>>["tools"];
type Resources = Awaited<ReturnType<Client["listResources"]>>["resources"];
export type McpInspection = { tools: Tools; resources: Resources };

export async function inspectMcpClient(client: Client, signal?: AbortSignal): Promise<McpInspection> {
  const capabilities = client.getServerCapabilities();
  const tools: Tools = [];
  const resources: Resources = [];
  if (capabilities?.tools) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do { const page = await client.listTools(cursor ? { cursor } : undefined, { signal }); tools.push(...page.tools); cursor = page.nextCursor; if (cursor && seen.has(cursor)) throw connectorErrors["connector.mcp.provider"]("Repeated MCP tool cursor", { key: "common.error.invalid" }); if (cursor) seen.add(cursor); } while (cursor);
  }
  if (capabilities?.resources) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do { const page = await client.listResources(cursor ? { cursor } : undefined, { signal }); resources.push(...page.resources); cursor = page.nextCursor; if (cursor && seen.has(cursor)) throw connectorErrors["connector.mcp.provider"]("Repeated MCP resource cursor", { key: "common.error.invalid" }); if (cursor) seen.add(cursor); } while (cursor);
  }
  return { tools, resources };
}

// ---------------------------------------------------------------------------
// connector-mcp-commit.ts
// ---------------------------------------------------------------------------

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
  const result = submitConnectorActivation(home, state, { kind: "mcp", declaration, target: { connectionId: config.connectionId, expectedRevision: config.previousRevision },
    credentials, protocol: saved, input: { connectionId: config.connectionId, serviceId: config.serviceId, displayName: config.displayName,
      endpoint: config.endpoint, credentialRef: config.mode === "none" ? null : final.reference("access"),
      refreshRef: config.mode === "oauth" ? final.reference("oauth") : null, expiresRef: config.mode === "oauth" ? final.reference("expires") : null } }, check);
  return result;
}

// ---------------------------------------------------------------------------
// connector-mcp-process-groups.ts
// ---------------------------------------------------------------------------

/**
 * The local MCP programs a Host of this Home has running, each as a process group of its own (POSIX). Each Host keeps its own ledger file
 * in the Home's `connectors/mcp-process-groups/`, named by the Host's pid and start time, so two Hosts of one Home (a second start before
 * the single-instance check, the CLI's local fallback, a test) never rewrite each other's rows. A row is written when a program starts and
 * taken out once its whole group has ended. A Host that crashed or was killed leaves its file, and the Host that next takes the Home's
 * lock ends those groups (C-09): only files whose Host is no longer running (its pid gone, or now a process started at another time), and
 * in them only groups still led by the program that was started then. The files are readable and writable only by this account.
 */
export interface McpProcessGroup { readonly pid: number; readonly started: string; readonly command: string; readonly args: readonly string[] }
interface HostIdentity { readonly pid: number; readonly started: string }

const PROCESS_GROUP_GRACE_MS = 2_000;
const run = promisify(execFile);
const ledgerDirectory = (home: string) => join(home, "connectors", "mcp-process-groups");

/** When a process started, as `ps` shows it (`lstart`, whitespace collapsed); null when it is not running. Paired with the pid it names one process. */
async function startedAt(pid: number): Promise<string | null> {
  try { return (await run("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false })).stdout.trim().replace(/\s+/gu, " ") || null; }
  catch { return null; }
}

let self: Promise<HostIdentity | null> | undefined;
const thisHost = () => self ??= startedAt(process.pid).then(started => started ? { pid: process.pid, started } : null);
/** This process's rows, per Home: written whole to this Host's own file after every change. */
const mine = new Map<string, Map<number, McpProcessGroup>>();

const fileOf = (home: string, host: HostIdentity) => join(ledgerDirectory(home), `${host.pid}-${host.started.replace(/[^0-9A-Za-z]+/gu, "-")}.json`);

function writeMine(home: string, host: HostIdentity): void {
  const rows = [...mine.get(home)?.values() ?? []], file = fileOf(home, host);
  if (!rows.length) { rmSync(file, { force: true }); return; }
  const temp = `${file}.tmp`;
  mkdirSync(ledgerDirectory(home), { recursive: true, mode: 0o700 });
  writeFileSync(temp, JSON.stringify({ host, groups: rows }), { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * A group this Host started, kept until {@link forgetMcpProcessGroup}; the transport waits for it before forgetting. A ledger that cannot
 * be written, or a start time `ps` cannot tell, only loses the crash cleanup of that group.
 */
export async function rememberMcpProcessGroup(home: string, group: Omit<McpProcessGroup, "started">): Promise<void> {
  try {
    const [host, started] = await Promise.all([thisHost(), startedAt(group.pid)]);
    if (!host || !started) return;
    let rows = mine.get(home);
    if (!rows) mine.set(home, rows = new Map());
    rows.set(group.pid, { ...group, started });
    writeMine(home, host);
  } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

/** The group has ended (or the Host has done all it does to end it). */
export async function forgetMcpProcessGroup(home: string, pid: number): Promise<void> {
  try {
    const host = await thisHost(), rows = mine.get(home);
    if (!host || !rows?.delete(pid)) return;
    if (!rows.size) mine.delete(home);
    writeMine(home, host);
  } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

function readLedger(file: string): { host: HostIdentity; groups: McpProcessGroup[] } | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as { host?: Partial<HostIdentity>; groups?: unknown };
    const host = value?.host;
    if (!host || !Number.isInteger(host.pid) || typeof host.started !== "string" || !Array.isArray(value.groups)) return null;
    const groups = value.groups.filter((row): row is McpProcessGroup => Number.isInteger(row?.pid) && row.pid > 1 && typeof row.started === "string"
      && typeof row.command === "string" && Array.isArray(row.args) && row.args.every((arg: unknown) => typeof arg === "string"));
    return { host: { pid: host.pid as number, started: host.started }, groups };
  } catch { return null; }
}

/**
 * Called by the Host that has just taken the Home's lock (`acquireHomeOwner`). Takes each ledger file whose Host is no longer
 * running and ends each group in it still led by the program it started: the leader still has the recorded start time, its pid is the
 * group's id, and its command line is that program's (`ps` shows a script as its interpreter and the script, so the command's name and
 * the arguments are matched, not the whole line). A file whose Host still runs is left as it is; a group whose leader is gone, or whose
 * id now belongs to another process, is left alone.
 */
export async function endLeftoverMcpProcessGroups(home: string): Promise<void> {
  if (process.platform === "win32") return;
  let names: string[];
  try { names = readdirSync(ledgerDirectory(home)).filter(name => name.endsWith(".json")); } catch { return; }
  await Promise.all(names.map(async name => {
    const file = join(ledgerDirectory(home), name), ledger = readLedger(file);
    if (ledger && await startedAt(ledger.host.pid) === ledger.host.started) return; // its Host still runs: the rows are its own
    // Taking the file is what claims its rows: of two Hosts that read it, only the one whose removal succeeds ends the groups.
    try { rmSync(file); } catch { return; }
    await Promise.all((ledger?.groups ?? []).map(row => endIfOurs(row).catch(error => hostLog.warn("connections", "mcp_process_group_cleanup_failed", error))));
  }));
}

/** Whether `line` (a `ps` command line) is the program `row` started. */
function isLeftoverLeader(row: McpProcessGroup, line: string): boolean {
  const name = row.command.split("/").pop() ?? row.command, args = row.args.join(" ");
  const words = line.trim().split(/\s+/u);
  return words.some(word => (word.split("/").pop() ?? word) === name) && (args ? line.trimEnd().endsWith(` ${args}`) : true);
}

async function endIfOurs(row: McpProcessGroup): Promise<void> {
  if (await startedAt(row.pid) !== row.started) return;
  let listed: string;
  try { listed = (await run("ps", ["-ww", "-o", "pgid=,command=", "-p", String(row.pid)], { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false })).stdout; }
  catch { return; /* not running */ }
  const match = /^\s*(\d+)\s+(.*)$/su.exec(listed.trim());
  if (!match || Number(match[1]) !== row.pid || !isLeftoverLeader(row, match[2] ?? "")) return;
  if (!signalGroup(row.pid, "SIGTERM")) return;
  const deadline = Date.now() + PROCESS_GROUP_GRACE_MS;
  while (Date.now() < deadline && groupRunning(row.pid)) await new Promise(resolve => setTimeout(resolve, 100).unref());
  if (groupRunning(row.pid)) signalGroup(row.pid, "SIGKILL");
}

function groupRunning(pid: number): boolean {
  try { process.kill(-pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
function signalGroup(pid: number, name: NodeJS.Signals): boolean {
  try { process.kill(-pid, name); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// connector-mcp-stdio.ts
// ---------------------------------------------------------------------------

const STDIO_GRACE_MS = 2_000;

/** A declared variable on C-06's block list, named so the person knows which one to take out and why. */
export const startupCodeVariableRefused = (name: string) => connectorErrors["connector.mcp.configuration"]("Disallowed startup environment variable", { key: "workbench.settings-connector-local.error.startup-code-variable", args: { name } }, { variable: name });
const groups = process.platform !== "win32";
const pause = () => new Promise<void>(resolve => setTimeout(resolve, STDIO_GRACE_MS).unref());

/** Whether the program is still there: on POSIX any process of its group (a launcher's child outlives it), on Windows the child itself. */
function running(child: ChildProcess, pid: number): boolean {
  if (!groups) return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
function signal(child: ChildProcess, pid: number, name: NodeJS.Signals): void {
  try { if (groups) process.kill(-pid, name); else child.kill(name); } catch { /* already gone */ }
}

/**
 * A local MCP program over stdio, started as the SDK's `StdioClientTransport` starts it (its small default set of inherited variables, no
 * shell), except that the inherited `PATH` keeps only absolute entries, a declared variable on C-06's block list is refused before
 * anything starts (every stdio MCP server, the person's own and the declared ones, starts here), and on POSIX it runs as a process group
 * of its own and closing ends the whole group: a launcher (`npx`, `uvx`) and the server it started end together, not only the direct child (C-09). Closing ends stdin first, then sends SIGTERM and, if any of the group is left, SIGKILL,
 * 2 seconds apart. Given the Home, the group is written in this Host's ledger file in the Home while it runs, so the Host that next takes
 * the Home's lock ends it if this one crashes before closing it (`endLeftoverMcpProcessGroups`). The program's stderr is a stream from the start, so a caller can drain it before connecting.
 */
export class McpProcessGroupTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly stderr = new PassThrough();
  /** The direct child while it runs: what messages are written to. */
  private child?: ChildProcess;
  /**
   * The child this transport started, until `close`: kept after the child itself exits, because on POSIX what it started may still run in
   * its group and closing must still end them.
   */
  private started?: ChildProcess;
  private readonly buffer = new ReadBuffer();
  /** The ledger row being written for the started group: closing waits for it, so the row is never written after it was taken out. */
  private recorded: Promise<void> = Promise.resolve();

  /** `home`: the Home whose ledger records the group while it runs (POSIX). */
  constructor(private readonly parameters: StdioServerParameters, private readonly home?: string) {}

  /** The direct child's pid (the group's id on POSIX), once started. */
  get pid(): number | null { return this.started?.pid ?? null; }

  start(): Promise<void> {
    if (this.started) throw connectorErrors["connector.mcp.provider"]("MCP stdio transport already started", { key: "common.error.invalid" });
    const declared = Object.keys(this.parameters.env ?? {}).find(isStartupCodeVariable);
    if (declared) return Promise.reject(startupCodeVariableRefused(declared));
    return new Promise((resolve, reject) => {
      const child = spawn(this.parameters.command, this.parameters.args ?? [], { env: { ...inheritableEnvironment(getDefaultEnvironment(), LOCAL_SEARCH_PATH_SYNTAX), ...this.parameters.env },
        cwd: this.parameters.cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, detached: groups, windowsHide: true });
      this.child = child;
      this.started = child;
      child.on("error", error => {
        reject(error);
        this.onerror?.(error);
      });
      child.on("spawn", () => {
        if (groups && this.home && child.pid !== undefined)
          this.recorded = rememberMcpProcessGroup(this.home, { pid: child.pid, command: this.parameters.command, args: [...this.parameters.args ?? []] });
        resolve();
      });
      child.on("close", () => {
        if (this.child === child) this.child = undefined;
        this.onclose?.();
      });
      child.stdin?.on("error", error => this.onerror?.(error));
      child.stdout?.on("error", error => this.onerror?.(error));
      child.stdout?.on("data", (chunk: Buffer) => {
        this.buffer.append(chunk);
        for (;;) {
          let message: JSONRPCMessage | null;
          try {
            message = this.buffer.readMessage();
          } catch (error) {
            this.onerror?.(error as Error);
            continue; // That line is dropped.
          }
          if (!message) break;
          this.onmessage?.(message);
        }
      });
      child.stderr?.pipe(this.stderr);
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin) return Promise.reject(new Error("Not connected"));
    return new Promise(resolve => { if (stdin.write(serializeMessage(message))) resolve(); else stdin.once("drain", () => resolve()); });
  }

  async close(): Promise<void> {
    const child = this.started;
    this.child = undefined;
    this.started = undefined;
    this.buffer.clear();
    const pid = child?.pid;
    if (!child || pid === undefined) return;
    try { await this.end(child, pid); }
    finally { if (groups && this.home) { await this.recorded; await forgetMcpProcessGroup(this.home, pid); } }
  }

  private async end(child: ChildProcess, pid: number): Promise<void> {
    const gone = () => child.exitCode !== null || child.signalCode !== null;
    const exited = gone() ? Promise.resolve() : new Promise<void>(resolve => child.once("exit", () => resolve()));
    const settle = () => Promise.race([exited, pause()]);
    try { child.stdin?.end(); } catch { /* already closed */ }
    await settle();
    if (!running(child, pid)) return;
    // A child already gone leaves only what it started: they get the same grace.
    const left = gone();
    signal(child, pid, "SIGTERM");
    await (left ? pause() : settle());
    if (running(child, pid)) signal(child, pid, "SIGKILL");
  }
}

// ---------------------------------------------------------------------------
// connector-mcp-pool.ts
// ---------------------------------------------------------------------------

/** What the operation now using a connection checks before each message it sends; between operations nothing is set. */
export interface McpOperationControl extends McpDispatchWatch {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  /** Set only once the connection is retired: refuses even a request the connection makes on its own (its event stream). */
  retired?(): void;
}

/** Who is using a pooled connection now: its transport reads `control` at each message, never a copy. */
export interface McpConnectionBinding { control: McpOperationControl }

export interface OpenedMcpConnection {
  client: Client;
  /** Runs before each later operation that reuses the connection (an OAuth token close to expiry is refreshed here). */
  prepare?(): Promise<void>;
  /**
   * The channel the server's change notices arrive on, while it is open: the same number for as long as it stays open without a break,
   * undefined while there is none (an HTTP server that offers no event stream, or one whose stream has dropped). Absent: never one.
   */
  pushChannel?(): number | undefined;
  /** Whether a failure says the server ended this session without handling the request (an HTTP 404 for its session id). */
  ended?(error: unknown): boolean;
  close(): Promise<void>;
}

/** The point a listing started from: kept only if nothing changed while it ran. */
export interface McpListingStart { readonly generation: number; readonly channel: number | undefined }

export interface PooledMcpConnection {
  readonly client: Client;
  /**
   * The tools and resources as last listed on this connection, kept only while the server announces changes (`tools.listChanged`)
   * over a channel that has stayed open since, no change has arrived, and for at most {@link MCP_LISTING_MAX_AGE_MS}. Undefined means:
   * list again before relying on them.
   */
  readonly inspection?: McpInspection;
  /** Taken before a listing is requested. */
  listing(): McpListingStart;
  /** Keeps a listing started at `since`, unless a change was announced or the channel broke while it ran. */
  remember(inspection: McpInspection, since: McpListingStart): void;
}

/**
 * Who shares one server session: the project the call is made in (null outside any), whose call it is (`subject`: the permission subject
 * key of the call's signed `principal`, `plugin:<uuid>` or `mcp_client:<id>`, or `person` for the person's own principals), and the plugin
 * that handed it in for that subject, if one did (`delegator`, its UUID; `mcpSessionOwner`). Both stay fields, never folded into one string,
 * so a revocation or an uninstall matches the subject or the plugin it names wherever the session came from.
 */
export interface McpSessionOwner { project: string | null; subject: string; delegator?: string }

/** An open session as `withdraw` matches it: its owner and the connection it is on. */
export interface McpSessionView extends McpSessionOwner { readonly id: string }

/** The Host's own refusals `withdraw` closed sessions with; an operation they stopped throws one as it is. */
const withdrawals = new WeakSet<object>();

/**
 * The refusal an operation stopped with because its session was withdrawn (a deleted project, an uninstalled plugin, a revoked grant):
 * the Host's own refusal that says why, never the transport's "connection closed". Undefined for any other error.
 */
export function mcpWithdrawalOf(error: unknown): ActionError | undefined {
  return typeof error === "object" && error !== null && withdrawals.has(error) ? error as ActionError : undefined;
}

/** Which pooled connection an operation runs on. */
export interface McpPoolTarget extends McpSessionOwner { home: string; id: string; fingerprint: string }

/** When the pool lets go of a connection nobody used for a while; returns how to call that off. */
export type McpIdleRelease = (release: () => void) => () => void;

interface Entry extends McpSessionOwner {
  readonly home: string;
  readonly id: string;
  readonly fingerprint: string;
  readonly binding: McpConnectionBinding;
  opened?: Promise<OpenedMcpConnection>;
  connection?: OpenedMcpConnection;
  pooled?: PooledMcpConnection;
  /** Operations holding or waiting for the entry; it is released only when none is left. */
  busy: number;
  /** One operation at a time: each waits for the one before it on this entry. */
  turn: Promise<void>;
  cancelIdle?: () => void;
  closed?: Promise<void>;
  /** Why `withdraw` closed it, for the operation it stopped and any queued behind it. */
  withdrawal?: ActionError;
}

const IDLE: McpOperationControl = Object.freeze({});
/**
 * What a retired connection's transport reads from then on: every check refuses with the reason it was closed. Its close follows on a
 * later turn, so a request between the two is refused here and never leaves.
 */
function closedControl(entry: { withdrawal?: ActionError }): McpOperationControl {
  const refuse = () => { throw entry.withdrawal ?? new Error("MCP connection closed"); };
  return Object.freeze({ beforeDispatch: refuse, assertCurrent: refuse, retired: refuse });
}
/** Resource reclaim, not a limit: an operation after it opens a new connection. */
export const MCP_IDLE_RELEASE_MS = 5 * 60_000;
/**
 * How long a kept listing is relied on at most. The event stream has no heartbeat, so a stream that went silent under a half-open
 * connection is not told apart from a quiet one; past this a call lists again. Freshness, not a limit on what is listed.
 */
export const MCP_LISTING_MAX_AGE_MS = 5 * 60_000;
const afterQuietSpell: McpIdleRelease = release => {
  const timer = setTimeout(release, MCP_IDLE_RELEASE_MS);
  timer.unref?.();
  return () => clearTimeout(timer);
};

/**
 * One live MCP connection per (Home, connection, project, subject, delegator, fingerprint): opened on first use, reused by later
 * operations one at a time, closed after a quiet spell, and closed at once when the connection is changed, disabled, revoked or removed,
 * or the Host closes (C-09); `withdraw` closes the ones of a deleted project, an uninstalled plugin or a revoked grant. Neither projects
 * nor subjects, nor what a plugin hands in for one, share a server session or a child process (C-02, C-11). The fingerprint is the
 * configuration and credential revision it was opened with; a different one is a different connection.
 */
export function createMcpConnectionPool(options: { idleRelease?: McpIdleRelease; now?: () => number } = {}) {
  const idleRelease = options.idleRelease ?? afterQuietSpell;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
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

  function retire(entry: Entry, withdrawal?: ActionError): Promise<void> {
    if (entry.closed) return entry.closed;
    entry.withdrawal = withdrawal;
    if (withdrawal) withdrawals.add(withdrawal);
    const key = keyOf(entry.home, entry.id, entry);
    if (entries.get(key) === entry) entries.delete(key);
    entry.cancelIdle?.();
    entry.binding.control = closedControl(entry);
    // One that never opened has nothing to close; one its server already closed has nothing left to close.
    entry.closed = entry.opened ? entry.opened.then(opened => opened.close(), () => {}).catch(() => {}) : Promise.resolve();
    unwatchIdleHome(entry.home);
    return entry.closed;
  }

  /** Closes every open connection of this connection id in the Home, whatever project and subject it was opened for. */
  async function close(home: string, id: string): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && entry.id === id).map(entry => retire(entry)));
  }
  async function closeHome(home: string): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name).map(entry => retire(entry)));
  }
  /**
   * Closes the Home's connections whose owner matches, now. The operation on one, and any queued behind it, stops with
   * `reason` itself, so the caller reports that refusal (not dispatched) or an unknown outcome caused by it.
   */
  async function withdraw(home: string, match: (session: McpSessionView) => boolean, reason: ActionError): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && match(entry)).map(entry => retire(entry, reason)));
  }
  onConnectorResourcesClose(closeHome);

  function pooledOn(entry: Entry, opened: OpenedMcpConnection): PooledMcpConnection {
    let generation = 0;
    let kept: { inspection: McpInspection; channel: number; at: number } | undefined;
    const forget = () => {
      generation++;
      kept = undefined;
    };
    opened.client.setNotificationHandler(ToolListChangedNotificationSchema, forget);
    opened.client.setNotificationHandler(ResourceListChangedNotificationSchema, forget);
    // The server ended it (the program exited, the session was dropped): the next operation opens a new one.
    const onclose = opened.client.onclose;
    opened.client.onclose = () => {
      onclose?.();
      void retire(entry);
    };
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

  /**
   * Runs one operation on the pooled connection, after any operation already on it. After a failure, `keep` says whether the connection
   * is still in a known state: an answer from the server, or a refusal of the Host's own before anything was sent, keeps it; a cancelled
   * or unanswered request closes it, so nothing the server may still be doing is reused. When the connection says the server ended its
   * session, the operation runs once more on a new connection, with a fresh `control`, only if `resend` allows it (nothing of it was sent,
   * or it only reads): a proxy or server may answer 404 after it did the work, and a write is never done twice. Nothing else is retried.
   */
  async function use<T>(target: McpPoolTarget, control: () => McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, resend: () => boolean): Promise<T> {
    const first = { ended: false };
    try { return await useOnce(target, control(), open, run, keep, first); }
    catch (error) { if (!first.ended || mcpWithdrawalOf(error) || !resend()) throw error; }
    return useOnce(target, control(), open, run, keep, { ended: false });
  }

  async function useOnce<T>(target: McpPoolTarget, control: McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, outcome: { ended: boolean }): Promise<T> {
    const name = connectorHomeKey(target.home), key = keyOf(name, target.id, target);
    let entry = entries.get(key);
    if (entry && entry.fingerprint !== target.fingerprint) {
      await retire(entry);
      entry = undefined;
    }
    if (!entry) {
      entry = { home: name, id: target.id, project: target.project, subject: target.subject, delegator: target.delegator, fingerprint: target.fingerprint, binding: { control: IDLE }, busy: 0, turn: Promise.resolve() };
      entries.set(key, entry);
      watchHome(name);
    }
    const current = entry;
    current.cancelIdle?.();
    current.cancelIdle = undefined;
    current.busy++;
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
        current.pooled = pooledOn(current, opened);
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
      // A withdrawal while it ran surfaces as the transport closing under it: say why it was closed instead.
      throw current.withdrawal ?? error;
    } finally {
      current.busy--;
      if (!current.closed) current.binding.control = IDLE;
      if (!current.closed && current.busy === 0) current.cancelIdle = idleRelease(() => { void retire(current); });
      done();
    }
  }

  /** The connections open now in this Home, by connection id (once each, however many projects and subjects use it). */
  const openConnections = (home: string) => [...new Set([...entries.values()].filter(entry => entry.home === connectorHomeKey(home) && !entry.closed).map(entry => entry.id))];

  return { use, close, closeHome, withdraw, openConnections };
}

// ---------------------------------------------------------------------------
// connector-local-mcp.ts
// ---------------------------------------------------------------------------

export interface LocalMcpLaunch {
  executable: string;
  args: string[];
  cwd: string;
  environment_names: string[];
}
export interface LocalMcpConfiguration extends ConnectorProtocolConfiguration {
  protocol: "mcp";
  transport: "stdio";
  mode: "none" | "environment";
  displayName: string;
  launch: LocalMcpLaunch;
}
const localMcpInvalid = () => connectorErrors["connector.mcp.configuration"]("Invalid local MCP launch configuration", { key: "workbench.connectors.error.local-invalid" });
/** The program is not on this machine: the person installs it themselves (the Host installs nothing) and checks again. */
const programMissing = () => connectorErrors["connector.mcp.configuration"]("Local MCP executable not found", { key: "workbench.settings-connector-local.error.program-missing" }, { missing: "program" });
// PATH comes from the launch's base environment and SHELL is the person's, so a declaration cannot name them. Variables a runtime acts
// on at start-up, and the home and configuration directories (`HOME`, `XDG_CONFIG_HOME`, `APPDATA`…), are C-06's one block list
// (`isStartupCodeVariable`) and are refused by name.
const platformEnvironment = new Set(["PATH", "SHELL"]);
// On top of that list, a runtime's whole family of names is refused by its prefix, not name by name: a runtime reads options, module paths
// and start-up code from its own family (CLASSPATH, PERL5LIB, NODE_EXTRA_CA_CERTS, PHP_INI_SCAN_DIR…), and new ones appear between
// releases (the person chose to keep the whole family refused, 2026-12-03).
const runtimeFamilyEnvironment = /^(?:CLASSPATH|JAVA_.*|JDK_.*|PYTHON.*|PERL.*|RUBY.*|NODE_.*|DOTNET_.*|PHP.*|LUA_.*|NPM_CONFIG_.*)$/u;

export function businessMcpRequestId(message: unknown): RequestId | undefined {
  if (isJSONRPCRequest(message) && (message.method === "tools/call" || message.method === "resources/read")) return message.id;
}

export function trackMcpDispatch(onDispatch?: () => void) {
  let id: RequestId | undefined, reply: { code?: number } | undefined;
  return {
    dispatched: () => id !== undefined,
    answered: () => reply !== undefined,
    refusal: () => reply?.code,
    send(requestId: RequestId) {
      if (id !== undefined) throw connectorErrors["connector.mcp.provider"]("MCP tool call was already dispatched", { key: "common.service.unknown" });
      id = requestId;
      onDispatch?.();
    },
    observe(message: unknown) {
      if (id === undefined || reply) return;
      if (isJSONRPCErrorResponse(message) && message.id === id) reply = { code: message.error.code };
      else if (isJSONRPCResultResponse(message) && message.id === id) reply = {};
    },
  };
}

export type McpDispatch = ReturnType<typeof trackMcpDispatch>;
/** The operation using a transport now. A pooled connection is used by one operation after another, so it is read at each message. */
export interface McpDispatchWatch { assertCurrent?(): void; dispatch?: McpDispatch }

export function watchMcpReplies(transport: Transport, current: () => McpDispatchWatch): void {
  const original = transport.onmessage;
  transport.onmessage = (message, extra) => { current().dispatch?.observe(message); original?.(message, extra); };
}

/** Check the operation's authority immediately before the existing transport writes a business request to its pipe. */
export function watchMcpStdioDispatch(transport: Transport, current: () => McpDispatchWatch): void {
  watchMcpReplies(transport, current);
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    const id = businessMcpRequestId(message);
    if (id !== undefined) {
      const operation = current();
      requireSynchronous(operation.assertCurrent?.());
      operation.dispatch?.send(id);
    }
    return send(message, options);
  };
}

/** Persist canonical paths, so a later symlink change cannot redirect a previously selected launch. */
export function validateLocalMcpLaunch(input: LocalMcpLaunch): LocalMcpLaunch {
  if (!isAbsolute(input.executable) || !isAbsolute(input.cwd) || input.args.length > 64 || input.args.some(arg => typeof arg !== "string" || arg.length > 8192 || arg.includes("\0"))) throw localMcpInvalid();
  if (input.environment_names.length > 32 || new Set(input.environment_names).size !== input.environment_names.length || input.environment_names.some(name => !/^[A-Z_][A-Z0-9_]{0,99}$/u.test(name) || platformEnvironment.has(name))) throw localMcpInvalid();
  const startupCode = input.environment_names.find(isStartupCodeVariable);
  if (startupCode) throw startupCodeVariableRefused(startupCode);
  if (input.environment_names.some(name => runtimeFamilyEnvironment.test(name))) throw localMcpInvalid();
  let executable: string;
  try { executable = realpathSync(input.executable); } catch { throw programMissing(); }
  try {
    const cwd = realpathSync(input.cwd);
    if (!statSync(executable).isFile() || !statSync(cwd).isDirectory()) throw localMcpInvalid();
    accessSync(executable, constants.X_OK);
    return { executable, cwd, args: [...input.args], environment_names: [...input.environment_names] };
  } catch { throw localMcpInvalid(); }
}

/** Values are accepted only by the protected form and kept in the existing secret owner. */
export function localMcpEnvironment(launch: LocalMcpLaunch, values: Record<string, string>): Record<string, string> {
  if (Object.keys(values).length !== launch.environment_names.length || launch.environment_names.some(name => typeof values[name] !== "string" || !values[name] || values[name].includes("\0") || values[name].length > 65536)) throw localMcpInvalid();
  return Object.fromEntries(launch.environment_names.map(name => [name, values[name]!]));
}

/**
 * Starts the person's own local MCP program and connects to it; the caller closes the client, which ends the program. The operation
 * starting it must still be current, checked before the program is started at all. The Home's ledger records the program while it runs.
 */
export async function openLocalMcpClient(home: string, config: LocalMcpConfiguration, environment: Record<string, string>, current: () => McpDispatchWatch,
  signal?: AbortSignal): Promise<Client> {
  const launch = validateLocalMcpLaunch(config.launch);
  if (launch.executable !== config.launch.executable || launch.cwd !== config.launch.cwd) throw localMcpInvalid();
  const values = localMcpEnvironment(launch, environment);
  const client = new ConnectorMcpClient({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
  const transport = new McpProcessGroupTransport({ command: launch.executable, args: launch.args, cwd: launch.cwd, env: values, stderr: "pipe" }, home);
  watchMcpStdioDispatch(transport, current);
  // Child diagnostics may contain credentials. Drain without logging or returning their bytes.
  transport.stderr?.on("data", () => undefined);
  const abort = () => { void client.close().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    requireSynchronous(current().assertCurrent?.());
    signal?.addEventListener("abort", abort, { once: true });
    await client.connect(transport, { signal });
    return client;
  } catch (error) {
    await client.close().catch(() => {}); // The connection's own failure already owns the outcome.
    throw error;
  }
  finally { signal?.removeEventListener("abort", abort); }
}

/** One use of a local MCP program, started for it and ended after it (checking a program before it is saved). */
export async function useLocalMcpClient<T>(home: string, config: LocalMcpConfiguration, environment: Record<string, string>,
  options: { signal?: AbortSignal; beforeDispatch?(): void | Promise<void>; assertCurrent?(): void; dispatch?: McpDispatch }, run: (client: Client) => Promise<T>): Promise<{ result: T }> {
  await options.beforeDispatch?.();
  options.signal?.throwIfAborted();
  const client = await openLocalMcpClient(home, config, environment, () => options, options.signal);
  try {
    await options.beforeDispatch?.(); options.signal?.throwIfAborted();
    const result = await run(client);
    await options.beforeDispatch?.(); options.signal?.throwIfAborted();
    return { result };
  } finally { await client.close().catch(() => {}); } // The business result/error already owns the outcome.
}

/** The saved environment of a local MCP connection, and a check that the connection is still enabled and unchanged since `revision`. */
export function localMcpConnectionState(home: string, config: LocalMcpConfiguration) {
  const revision = withConnectorConnections(home, store => store.require(config.connectionId), "required").updated_at;
  const raw = connectorProtocolSecrets(home, config.connectionId).get("environment");
  const environment: Record<string, string> = raw ? JSON.parse(raw) : {};
  return { revision, environment, check() {
    const current = withConnectorConnections(home, store => store.require(config.connectionId), "required");
    if (!current.enabled || current.disconnected_at || current.updated_at !== revision) throw connectorErrors["connector.mcp.disconnected"]("Local MCP connection disabled or changed", { key: "workbench.connectors.error.changed" });
  } };
}

// ---------------------------------------------------------------------------
// connector-local-mcp-plan.ts
// ---------------------------------------------------------------------------

export type LocalMcpSetup = Omit<LocalMcpSetupInput, "display_name" | "connection_id">;

/** Preparation validates the exact plan without starting the selected program. */
export function localMcpSetupPlan(home: string, input: LocalMcpSetupInput): ConnectorSetupPlan {
  if (!input.display_name.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  const launch = validateLocalMcpLaunch({ executable: input.source.executable, args: input.args, cwd: input.cwd, environment_names: input.environment_names });
  const previous = input.connection_id ? withConnectorConnections(home, store => store.require(input.connection_id!, CUSTOM_MCP_SERVICE), "required") : undefined;
  if (previous && previous.auth_method !== "mcp") throw connectorErrors["connector.connection.invalid"]("Cannot replace a non-MCP connection with a local MCP server", { key: "workbench.connectors.error.local-new" });
  return { service_id: CUSTOM_MCP_SERVICE, method: "mcp", display_name: input.display_name.trim(), transport: "stdio",
    ...(previous ? { connection_id: previous.connection_id } : {}),
    local_setup: { source: { kind: "executable", executable: launch.executable }, args: launch.args, cwd: launch.cwd, environment_names: launch.environment_names } };
}

// ---------------------------------------------------------------------------
// connector-local-mcp-setup.ts
// ---------------------------------------------------------------------------

/** Called by the protected setup owner, after its concrete execution plan is authorized. */
export async function connectLocalMcp(home: string, input: { displayName: string; launch: LocalMcpLaunch;
  environment: Record<string, string>; connectionId?: string; expectedRevision?: string; setupId?: string },
  options: { signal?: AbortSignal; beforeDispatch(): void | Promise<void>; submission?: ReturnType<typeof startConnectorSetupSubmission> }) {
  if (!input.displayName.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  const launch = validateLocalMcpLaunch(input.launch), environment = localMcpEnvironment(launch, input.environment);
  const id = input.connectionId ?? randomUUID();
  const previous = withConnectorConnections(home, store => store.get(id), true);
  if (previous?.updated_at !== input.expectedRevision || Boolean(input.connectionId) !== Boolean(previous) || previous && (previous.service_id !== CUSTOM_MCP_SERVICE || previous.auth_method !== "mcp")) throw connectorErrors["connector.connection.invalid"]("Original connection changed during local MCP setup", { key: "workbench.connectors.error.setup-changed" });
  const pending = options.submission ?? startConnectorSetupSubmission(home, input.setupId, { service_id: CUSTOM_MCP_SERVICE, method: "mcp", display_name: input.displayName.trim(),
    ...(input.connectionId ? { connection_id: input.connectionId } : {}), transport: "stdio", local_launch: launch });
  const config: LocalMcpConfiguration = { connectionId: id, serviceId: CUSTOM_MCP_SERVICE, protocol: "mcp", transport: "stdio", displayName: input.displayName.trim(),
    mode: launch.environment_names.length ? "environment" : "none", launch };
  const current = async () => {
    await options.beforeDispatch(); options.signal?.throwIfAborted(); pending?.assertCurrent();
    if (withConnectorConnections(home, store => store.get(id), true)?.updated_at !== previous?.updated_at) throw connectorErrors["connector.connection.invalid"]("Original connection changed during local MCP setup", { key: "workbench.connectors.error.setup-changed" });
  };
  try {
    const inspection = await withConnectorRequest(home, id, options.signal, signal => useLocalMcpClient(home, config, environment, { signal, beforeDispatch: current }, client => inspectMcpClient(client, signal)));
    await current();
    const reference = connectorProtocolSecrets(home, id).reference("environment");
    const completion: ConnectorActivation = { kind: "mcp", target: { connectionId: id, expectedRevision: previous?.updated_at }, protocol: config,
      input: { connectionId: id, serviceId: CUSTOM_MCP_SERVICE, displayName: config.displayName, transport: "stdio", credentialRef: launch.environment_names.length ? reference : null },
      credentials: { [reference]: launch.environment_names.length ? JSON.stringify(environment) : null } };
    const status = pending ? pending.submit(completion) : { status: "connected" as const, connection: activateConnectorConnection(home, completion) };
    return { connectionId: id, ...status, ...inspection.result };
  } catch (error) {
    pending?.fail();
    if (error instanceof ActionError) throw error;
    if (options.signal?.aborted) throw options.signal.reason;
    throw connectorErrors["connector.mcp.provider"]("Local MCP startup or discovery failed", { key: "workbench.connectors.error.local-failed" });
  }
}

// ---------------------------------------------------------------------------
// connector-mcp.ts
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

/**
 * R8 L5-16. The most one message from an MCP server over HTTP may take: a JSON answer whole, or one event of an event stream (the stream itself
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
  token?: string; origin?: string; connectionId?: string; expectedRevision?: string; redirectUri?: string; setupId?: string;
  authentication?: "none" | "bearer" | "oauth";
  transport?: "http" | "sse";
}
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
  try { url = new URL(raw); } catch { throw connectorErrors["connector.mcp.configuration"]("Invalid local callback origin", { key: "workbench.connectors.error.local-only" }); }
  if (!isLoopbackHttpOrigin(url)) {
    throw connectorErrors["connector.mcp.configuration"]("Invalid local callback origin", { key: "workbench.connectors.error.local-only" });
  }
  return url.origin;
}
function mcpCallback(input: StartMcpConnectionInput, mode: McpConfiguration["mode"]) {
  if (mode === "none" && input.origin === undefined && input.redirectUri === undefined) return { origin: "", redirectUri: "" };
  const origin = callbackOrigin(input.origin ?? ""), redirectUri = input.redirectUri?.trim() || origin + CALLBACK;
  const redirect = new URL(redirectUri);
  if (redirect.username || redirect.password || redirect.search || redirect.hash || (redirect.protocol !== "https:" && redirectUri !== origin + CALLBACK)) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP redirect URI", { key: "workbench.connectors.error.redirect-invalid" });
  return { origin, redirectUri };
}
function safeError(error: unknown, refusal?: number): ActionError {
  const connectionRefusal = error instanceof ActionError && error.code.startsWith("connector.connection.") && Object.hasOwn(connectorErrors, error.code);
  if (error instanceof ActionError && !connectionRefusal) return error;
  if (error instanceof UnauthorizedError) return connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.mcp-reauthorize" });
  // Only what the server did, never its text. A JSON-RPC number also exists in client-side errors.
  const answer = error instanceof StreamableHTTPError && typeof error.code === "number" && error.code >= 400 ? { http_status: error.code }
    : error instanceof McpError && refusal !== undefined && error.code === refusal ? { jsonrpc_code: refusal } : undefined;
  return connectorErrors["connector.mcp.provider"]("MCP request failed", { key: "workbench.connectors.error.mcp-failed" }, answer);
}

function readOAuthCredential<T extends { issuer?: string }>(raw: string | null, allowUnbound = false): T | undefined {
  if (!raw) return undefined;
  const credential = JSON.parse(raw) as T;
  if (!allowUnbound && !credential.issuer?.trim()) throw connectorErrors["connector.mcp.authorization"]("MCP credentials lack an issuer", { key: "workbench.connectors.error.issuer-missing" });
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
  throw connectorErrors["connector.mcp.configuration"]("Unsupported MCP request body", { key: "common.error.invalid" });
}

/** Where a remote MCP request, or a redirect of one, may go on the public path: https, no credentials in the address, an address written into it only a public one. */
function publicMcpTarget(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (url.username || url.password || url.protocol !== "https:" || (isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.configuration"]("Unsafe MCP authorization URL", { key: "workbench.connectors.error.authorization-address" });
}

function checkMcpOrigin(url: URL, oauthOrigins?: readonly string[], resourceOrigin?: string): void {
  if (oauthOrigins && !oauthOrigins.includes(url.origin) && url.origin !== resourceOrigin) throw connectorErrors["connector.mcp.authorization"]("Unconfirmed MCP authorization origin", { key: "workbench.connectors.error.authorization-origin" });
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
export function guardConnectorMcpFetch(config: McpConfiguration, { server, oauthOrigins }: McpOperationAuthority, checkActive: () => void, operation: () => McpRequestOptions, testEndpoints: boolean, lookup?: PublicLookup): typeof fetch {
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
      if (operation() !== control) throw connectorErrors["connector.mcp.provider"]("MCP operation ended", { key: "common.error.invalid" });
    };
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
      url,
      method,
      headers: Object.fromEntries(mergedHeaders.entries()),
      ...(body !== undefined ? { body } : {}),
      signal: requestSignal,
      ...(lookup ? { lookup } : {}),
      ...(beforeDispatch || pendingBusinessId !== undefined ? { beforeEffect: async () => { await beforeDispatch?.(); current(); markDispatched(); } } : {}),
      current,
      // A redirect goes only where a request of its own could (the same rule as the first hop), and comes back as it is otherwise.
      // The bearer stays behind on another origin.
      redirect: oauthOrigins ? "manual" : { check: publicMcpTarget, credentials: [] },
      // `dispatch.send(id)` runs only inside `beforeEffect` after address validation passes, so a pre-send SSRF/connect refusal stays non-unknown.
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

/**
 * Starts a declared local stdio MCP server as a child process of its own: the Host builds the launch (pinned package, only the
 * variables it needs, an empty working directory of its own). Closing the connection ends the child and removes that directory; the Home's
 * ledger records the child while it runs.
 */
async function openStdioMcpChild(home: string, launch: StdioMcpLaunch, stdioTransport: ConnectorMcpHostOptions["stdioTransport"], watch: () => McpDispatchWatch,
  use: McpRequestOptions & { checkActive?: () => void }): Promise<OpenedMcpConnection> {
  const client = new ConnectorMcpClient({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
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
    await client.connect(transport, { signal: use.signal });
    use.checkActive?.();
    // Notices come over the child's own pipe, open for as long as the child runs; when it ends, the connection closes.
    return { client, close, pushChannel: () => 0 };
  } catch (error) {
    await close();
    throw error;
  } finally { use.signal?.removeEventListener("abort", abort); }
}

/** One use of a declared local stdio server: the child is started for it and ended after it, however it ends. */
async function runStdioMcpChild<T>(home: string, launch: StdioMcpLaunch, use: Pick<ConnectorMcpHostOptions, "stdioTransport"> & McpRequestOptions & { checkActive?: () => void },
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
      state: () => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization state expired", { key: "workbench.connectors.error.authorization-ended" }); return state; },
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
      saveCodeVerifier: verifier => { checkActive(); if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" }); secrets.put("verifier", verifier); },
      codeVerifier: () => { checkActive(); const verifier = secrets.get("verifier"); if (!verifier) throw connectorErrors["connector.mcp.authorization"]("Missing MCP authorization verifier", { key: "workbench.connectors.error.reconnect" }); return verifier; },
      redirectToAuthorization: url => {
        checkActive();
        if (!state) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
        checkMcpOrigin(url, authority.oauthOrigins);
        const local = url.origin === new URL(config.endpoint).origin && (options.testServers || config.serviceId === CUSTOM_MCP_SERVICE && isLoopbackHttpUrl(url));
        const host = url.hostname.replace(/^\[|\]$/gu, "");
        if (url.username || url.password || (url.protocol !== "https:" && !local) || (url.protocol === "https:" && !options.testServers && isIP(host) && !publicAddress(host))) throw connectorErrors["connector.mcp.authorization"]("Invalid MCP authorization URL", { key: "workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry" });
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
      invalidateCredentials: scope => {
        checkActive?.();
        if (scope === "all" || scope === "tokens") for (const name of ["oauth", "access", "expires"]) secrets.delete(name);
        if (scope === "all" || scope === "client") secrets.delete("client");
        if (scope === "all" || scope === "verifier") secrets.delete("verifier");
        if (scope === "all" || scope === "discovery") { delete config.discovery; saveDiscovery(); }
      },
    };
    return { oauth, secrets, checkActive, authorizationUrl: () => authorizationUrl, fetch: guardConnectorMcpFetch(config, authority, checkActive, operation, Boolean(options.testServers)) };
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
    if (config.mode === "bearer" && !token) throw connectorErrors["connector.mcp.authorization"]("Missing MCP bearer token", { key: "workbench.connectors.error.reconnect" });
    const headers = token ? { Authorization: `${authority.server.tokenScheme ?? "Bearer"} ${token}` } : undefined;
    let initialized = false;
    const connect = async (kind: "http" | "sse") => {
      const client = new ConnectorMcpClient({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
      const push = kind === "http" ? watchEventStream(session.fetch) : undefined;
      const transportOptions = { authProvider: config.mode === "oauth" ? session.oauth : undefined, requestInit: headers ? { headers } : undefined, fetch: push?.fetch ?? session.fetch };
      const transport = kind === "http" ? new StreamableHTTPClientTransport(new URL(config.endpoint), transportOptions) : new SSEClientTransport(new URL(config.endpoint), transportOptions);
      watchMcpReplies(transport, watch);
      const abort = () => { void client.close().catch(() => {}); }; // Aborting closes the connection; a connection that is already closed has nothing left to close.
      signal?.addEventListener("abort", abort, { once: true });
      try {
        await client.connect(transport, { signal });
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
      if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("Missing local MCP client credentials", { key: "workbench.connectors.error.app-required" });
      return runStdioMcpChild(home, stdioMcpLaunch(authority.server.stdio, { client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") }),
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
    const reauthorize = () => connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
    if (authority.server.stdio) {
      const info = session.oauth.clientInformation() as OAuthClientInformationMixed | undefined;
      if (!info?.client_id || !info.client_secret) throw connectorErrors["connector.mcp.configuration"]("Missing local MCP client credentials", { key: "workbench.connectors.error.app-required" });
      const launch = stdioMcpLaunch(authority.server.stdio, { client_id: info.client_id, client_secret: info.client_secret, origin: new URL(config.endpoint).origin, access_token: session.secrets.get("access") });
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
    if (!displayName) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
    const token = input.token?.trim();
    if (token && (token.length < 8 || token.length > 16_384 || /[\r\n]/u.test(token))) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP bearer token format", { key: "workbench.connectors.error.key-invalid" });
    const mode = mcpAuthentication(input, server);
    const { origin, redirectUri } = mcpCallback(input, mode);
    if (resolved.owner && server.stdio) assertConnectorCredentialVault(home);
    else if (resolved.owner) {
      if (mode === "oauth" && redirectUri !== origin + CALLBACK) throw connectorErrors["connector.mcp.authorization"]("MCP requires the registered local redirect", { key: "workbench.connectors.error.redirect-local" });
      if (mode !== "oauth" && (input.clientId?.trim() || input.clientSecret?.trim())) throw connectorErrors["connector.mcp.authorization"]("Client credentials supplied outside OAuth", { key: "workbench.connectors.error.app-unsupported" });
      if (mode !== "none") assertConnectorCredentialVault(home);
    }
    const connectionId = input.connectionId ?? randomUUID();
    const config: McpConfiguration = { connectionId, serviceId: input.serviceId, protocol: "mcp", displayName, endpoint, redirectUri,
      sessionId: randomUUID(), mode, transport: input.transport ?? "http", ...(server.tokenScheme ? { tokenScheme: server.tokenScheme } : {}) };
    if (resolved.owner) {
      config.source = mcpSourcePin(resolved.owner, endpoint, mode);
      config.sourceGeneration = mcpHostSession + resolved.owner.installation_generation;
    }
    const authority = mcpOperationAuthority(config, resolved, true);
    authority.check(); control.signal?.throwIfAborted();
    // A product client belongs to the original build identity and its original default resource, before the setting is even read.
    const originalDefault = resolved.owner ? mcpServerFor(resolved.owner.method) : undefined;
    if (!server.stdio && server.auth !== "none" && !input.clientId?.trim() && !input.clientSecret?.trim() && !token &&
      endpoint === originalDefault?.endpoint && (!input.endpoint || input.endpoint === originalDefault.endpoint) && productMcpClientEligible(input.serviceId, resolved.owner)) {
      const product = connectorProductAuth(input.serviceId, "mcp");
      if (product) input = { ...input, clientId: product.clientId, clientSecret: product.clientSecret };
    }
    await control.beforeDispatch?.(); control.signal?.throwIfAborted(); authority.check();
    checkConnectorSetupSubmission(home, input.setupId, { service_id: input.serviceId, method: "mcp", endpoint, authentication: mode, transport: input.transport ?? "http", connection_id: input.connectionId });
    if (input.transport !== undefined && !["http", "sse"].includes(input.transport)) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP transport", { key: "common.error.invalid" });
    if (mode === "oauth" && server.registration === "manual" && !input.clientId?.trim()) throw connectorErrors["connector.mcp.configuration"]("MCP requires a registered OAuth client", { key: "workbench.connectors.error.client-id" });
    // D-22 / C-02. Only an explicit re-login on the original target and revision may replace credentials.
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
    if (input.clientId?.trim()) secrets.put("client", JSON.stringify({ client_id: input.clientId.trim(), ...(input.clientSecret?.trim() ? { client_secret: input.clientSecret.trim() } : {}) }));
    const state = withConnectorProtocols(home, store => store.begin(origin, config, now()));
    const authorizationId = beginConnectorAuthorization(home, state, connectionId, input.serviceId, now(), input.setupId);
    try {
      const connected = await useClient(home, config, authority, inspectMcpClient, state, control);
      authority.check(); assertMcpAuthorizationPending(home, state, now());
      if (connected.authorizationUrl) { withConnectorProtocols(home, store => store.update(state, config)); saveConnectorAuthorizationPresentation(home, authorizationId, { authorization_url: connected.authorizationUrl }); return { connectionId, authorizationId, authorizationUrl: connected.authorizationUrl }; }
      if (!connected.result) throw connectorErrors["connector.mcp.provider"]("MCP initialization incomplete", { key: "workbench.connectors.error.mcp-failed" });
      if (config.mode === "oauth" && !secrets.get("access")) throw connectorErrors["connector.mcp.authorization"]("MCP authorization returned no access token", { key: "workbench.connectors.error.auth-permissions" });
      await control.beforeDispatch?.(); control.signal?.throwIfAborted();
      commitMcpConnection(home, config, state, now(), authority.commit, authority.source);
      withConnectorProtocols(home, store => store.discard(state));
      return { connectionId, authorizationId, ...connected.result };
    } catch (error) { finishConnectorAuthorization(home, state, "failed"); withConnectorProtocols(home, store => store.discard(state)); secrets.clear(); throw error; }
  });
  const completeMcpAuthorization = async (home: string, input: { state?: string; code?: string; origin: string; returnedUrl?: string; error?: string; callback?: string }) => {
    const returned = input.returnedUrl ? new URL(input.returnedUrl) : null;
    const state = returned?.searchParams.get("state") || input.state || "";
    const code = returned?.searchParams.get("code") || input.code || "";
    let config: McpConfiguration;
    try {
      config = withConnectorProtocols(home, store => store.consume<McpConfiguration>(state, callbackOrigin(input.origin), now(), "mcp")).configuration;
    } catch { throw connectorErrors["connector.mcp.authorization"]("MCP authorization session is invalid or no longer usable", { key: "workbench.connectors.error.mcp-session" }); }
    return serialized(home, config.connectionId, async () => {
      try {
        const resolved = await resolveServer(home, config.serviceId, config.endpoint);
        const authority = mcpOperationAuthority(config, resolved, true);
        const session = provider(home, config, authority, state);
        session.checkActive?.();
        if (config.protocol !== "mcp") throw connectorErrors["connector.mcp.authorization"]("MCP callback protocol mismatch", { key: "workbench.connectors.error.authorization-method" });
        const callback = returned ? returned.origin + returned.pathname : input.callback ?? input.origin + CALLBACK;
        if (callback !== config.redirectUri || returned?.username || returned?.password || returned?.hash) throw connectorErrors["connector.mcp.authorization"]("MCP redirect URI mismatch", { key: "workbench.connectors.error.redirect-mismatch" });
        if (input.error || returned?.searchParams.get("error")) throw connectorErrors["connector.mcp.authorization"]("MCP authorization cancelled or refused", { key: "workbench.connectors.error.authorization-denied" });
        if (!code.trim()) throw connectorErrors["connector.mcp.authorization"]("Missing MCP authorization code", { key: "workbench.connectors.error.code-missing" });
        await auth(session.oauth, { serverUrl: config.endpoint, authorizationCode: code, fetchFn: session.fetch });
        const connected = await useClient(home, config, authority, inspectMcpClient, state);
        if (!connected.result) throw connectorErrors["connector.mcp.authorization"]("MCP authorization incomplete", { key: "workbench.connectors.error.authorization-incomplete" });
        commitMcpConnection(home, config, state, now(), authority.commit, authority.source);
        return { connectionId: config.connectionId, serviceId: config.serviceId, ...connected.result };
      } catch (error) {
        finishConnectorAuthorization(home, state, (input.error || returned?.searchParams.get("error")) === "access_denied" ? "cancelled" : "failed");
        throw error;
      } finally {
        withConnectorProtocols(home, store => store.discard(state));
      }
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
          if (withdrawn) throw new ActionError("actions.outcome_unknown", "MCP call dispatched without a reliable result", { text_key: "common.service.unknown", details: { cause: withdrawn.code } });
          const handled = safeError(error, dispatch.refusal());
          if (handled.code === "connector.mcp.provider" && typeof handled.details?.jsonrpc_code === "number") throw handled;
          throw new ActionError("actions.outcome_unknown", "MCP call dispatched without a reliable result", { text_key: "common.service.unknown", details: handled.details });
        }
      } finally { request.removeEventListener("abort", follow); }
    }));
  /** Lists the server's tools and resources on the connection and keeps the listing while the server says it announces changes. */
  const listOn = async (connection: PooledMcpConnection, signal: AbortSignal) => {
    const since = connection.listing();
    const listed = await inspectMcpClient(connection.client, signal);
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
    if (withConnectorConnections(home, store => store.require(id), "required").updated_at !== row.updated_at) throw connectorErrors["connector.mcp.configuration"]("MCP connection changed", { key: "workbench.connectors.error.changed" });
    return { kind: "mcp" as const, connection_id: id, service_id: row.service_id, display_name: row.display_name, revision, available: true, ...capabilities };
  };
  // A call goes by the tools as listed on its connection: listed again unless the server announces changes and has announced none.
  const callMcpConnectionTool = (home: string, id: string, name: string, args: Record<string, unknown>, options: McpToolRequestOptions = {}) => runConnection(home, id, options, async (connection, signal, checkCurrent) => {
    if (!name.trim() || name.length > 256) throw connectorErrors["connector.mcp.configuration"]("Invalid MCP tool name", { key: "workbench.connectors.error.tool-invalid" });
    const kept = connection.inspection;
    const available = kept ?? await listOn(connection, signal);
    await options.beforeDispatch?.(); signal.throwIfAborted();
    checkCurrent();
    // Only a listing made now is news (it confirms the connection and may show a change); a kept one was reported when it was made.
    if (!kept) options.onInspection?.(available);
    const tool = available.tools.find(tool => tool.name === name);
    if (!tool) throw new ActionError("actions.provider_changed", "MCP tool no longer available", { text_key: "workbench.connectors.error.tool-missing" });
    if (options.expectedInputFingerprint && options.expectedInputFingerprint !== mcpInputFingerprint(tool.inputSchema)) {
      throw new ActionError("actions.provider_changed", "MCP tool input schema changed", { text_key: "workbench.connectors.error.tool-changed" });
    }
    await options.beforeDispatch?.();
    signal.throwIfAborted(); checkCurrent();
    return connection.client.callTool({ name, arguments: args }, undefined, { signal });
  });
  const readMcpConnectionResource = (home: string, id: string, uri: string, options: McpRequestOptions = {}) => runConnection(home, id, options, async ({ client }, signal, checkCurrent) => {
    if (!uri.trim() || uri.length > 4096) throw connectorErrors["connector.mcp.configuration"]("Invalid resource URI", { key: "workbench.connectors.error.resource-invalid" });
    await options.beforeDispatch?.();
    signal.throwIfAborted(); checkCurrent();
    return client.readResource({ uri }, { signal });
  });
  const resolveMcpConnectionToken = (home: string, id: string, endpoint: string, control?: McpRequestOptions) => serialized(home, id, async () => {
    const { config, authority } = await active(home, id);
    if (config.transport === "stdio") throw connectorErrors["connector.mcp.configuration"]("Local MCP credentials cannot be reused remotely", { key: "common.error.invalid" });
    if (!mcpCredentialBridge(config)) throw connectorErrors["connector.mcp.configuration"]("MCP connection requires the managed transport", { key: "workbench.connectors.error.use-tools" });
    if (new URL(endpoint).href !== config.endpoint) throw connectorErrors["connector.mcp.configuration"]("MCP endpoint does not match the bound URL", { key: "workbench.connectors.error.endpoint-mismatch" });
    const ready = await useClient(home, config, authority, async () => true, undefined, control);
    if (!ready.result) throw connectorErrors["connector.mcp.authorization"]("MCP authorization required", { key: "workbench.connectors.error.reconnect" });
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

let defaultConnectorMcpHost: ReturnType<typeof createConnectorMcpHost> | undefined;
const defaultMcpHost = () => defaultConnectorMcpHost ??= createConnectorMcpHost();

export const startMcpConnection: ReturnType<typeof createConnectorMcpHost>["startMcpConnection"] = (...args) => defaultMcpHost().startMcpConnection(...args);
export const completeMcpAuthorization: ReturnType<typeof createConnectorMcpHost>["completeMcpAuthorization"] = (...args) => defaultMcpHost().completeMcpAuthorization(...args);
export const inspectMcpConnection: ReturnType<typeof createConnectorMcpHost>["inspectMcpConnection"] = (...args) => defaultMcpHost().inspectMcpConnection(...args);
export const callMcpConnectionTool: ReturnType<typeof createConnectorMcpHost>["callMcpConnectionTool"] = (...args) => defaultMcpHost().callMcpConnectionTool(...args);
export const readMcpConnectionResource: ReturnType<typeof createConnectorMcpHost>["readMcpConnectionResource"] = (...args) => defaultMcpHost().readMcpConnectionResource(...args);
export const getMcpConnectionDescriptor: ReturnType<typeof createConnectorMcpHost>["getMcpConnectionDescriptor"] = (...args) => defaultMcpHost().getMcpConnectionDescriptor(...args);
export const resolveMcpConnectionToken: ReturnType<typeof createConnectorMcpHost>["resolveMcpConnectionToken"] = (...args) => defaultMcpHost().resolveMcpConnectionToken(...args);
export const withdrawMcpSessions: ReturnType<typeof createConnectorMcpHost>["withdrawMcpSessions"] = (...args) => defaultMcpHost().withdrawMcpSessions(...args);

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
 * Sessions for this UUID close across the Home, including delegated calls (C-09).
 */
export function closeInstallationMcpSessions(home: string, record: { plugin_id: string }): Promise<void> {
  return withdrawMcpSessions(home, pluginSessions(record.plugin_id), new ActionError("actions.plugin_unavailable", "Plugin uninstalled", { text_key: "workbench.connectors.error.plugin-removed" }));
}
/** A deleted project's sessions close now. */
export const closeProjectMcpSessions = (home: string, projectId: string): Promise<void> =>
  withdrawMcpSessions(home, owner => owner.project === projectId, new ActionError("actions.unavailable", "Project deleted", { text_key: "workbench.subject-reader.containing-project-was-deleted" }));

/** Whether a revoked grant's capability is one an MCP connection's call relies on (`C-09`). */
const reachesMcpSessions = (cap: string) => cap === EXTERNAL_MCP_PERMISSION
  || cap === capability.clientUse
  || cap === capability.service("connections:use")
  || cap === capability.spaceCross
  || cap.startsWith("space:use:")
  || cap.startsWith(`action:${CONNECTOR_MCP_CAPABILITY_PREFIX}`)
  || cap === capability.mcpTrustAnnotations
  || cap.startsWith("mcp-tool:");

/**
 * The open sessions a revocation in the unified permission service stops (C-09), or none when its capability is not one an MCP call relies
 * on. Its scope narrows to the project (`partition:<id>`) or covers every project (`home`); its subject names whose sessions: a plugin's
 * (`plugin:<uuid>`: as for an uninstall), one MCP server's (`mcp:<connection>`: whoever uses it), an external MCP client's
 * (`mcp_client:<id>`), or else the person's (the person, the assistant, a task, a workflow); a client's or the person's include the calls a
 * plugin handed in for them. Matched by the session's fields, never by spelling.
 */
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
  // A scope it cannot read closes in every project: closing too many only reopens them on the next call.
  const project = event.scopeKey.startsWith("partition:") ? event.scopeKey.slice("partition:".length) : undefined;
  const subject = event.subjectKey, named = (prefix: string) => subject.startsWith(prefix) ? subject.slice(prefix.length) : undefined;
  const plugin = named("plugin:"), client = named("mcp_client:"), server = named("mcp:");
  const whose = plugin !== undefined ? pluginSessions(plugin)
    : server !== undefined ? (session: McpSessionView) => session.id === server
    : (session: McpSessionView) => session.subject === (client !== undefined ? subject : MCP_PERSON_SUBJECT);
  return session => (project === undefined || session.project === project) && whose(session)
    && (!action || action.provider_id === connectorMcpProviderId(session.id));
}
/** Closes the sessions a revocation stops, now; the calls on them report the revocation (`actions.forbidden`). */
export function closeRevokedMcpSessions(home: string, event: PermissionRevokedEvent, withdraw = withdrawMcpSessions): Promise<void> {
  const match = mcpSessionsRevokedBy(event);
  return match ? withdraw(home, match, new ActionError("actions.forbidden", "Authorization revoked", { text_key: "workbench.mcp-access.access-revoked" })) : Promise.resolve();
}

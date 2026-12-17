import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { AsyncResource } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { createPrologueError, isPrologueError, redactMcpError, type ExactRef, type McpRequestGuard, type PrologueError, type Runtime, type ToolAbort } from "@prologue/sdk";
import { realpath } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { mcpReadTrust, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mcpToolEffect, type McpToolAnnotations } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectScope } from "../review-permissions.js";
import type { AgentMcpSourceRef, AgentMcpLibrary, AgentMcpOperationControl, AgentMcpServerInput, AgentMcpServerView, AgentMcpToolDescriptor, AgentMcpToolRef, AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { canonicalJsonText, createInFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReviewDecisionControl } from "../review-decisions.js";
import type { DispatchControl } from "./prologue-node-kit.js";
import type { HeldMcpTool, McpTransport } from "./prologue-mcp-dispatch.js";
import { agentErrors } from "../errors.js";

export type HostMcpConnection = string | { credentialRef?: string; revision: string;
  /** A credential change may refresh this transport, a different source must not. */
  identity?: string;
  assertSourceCurrent?: () => void;
  /** Trusted synchronous check of this resolution's original source; never saved in SDK configuration. */
  assertCurrent?: () => void } | null;
type McpControl = ReviewDecisionControl & { signal?: AbortSignal };
export type SaveMcpConnection = (input: { label: string; endpoint: string; secret: string }, assertCurrent: () => void) => Promise<{ connection_id: string; discard(): void | Promise<void>; assertCurrent?(): void }>;

function mcpCancelledError(message = "MCP operation cancelled."): ActionError {
  return new ActionError("actions.cancelled", message, { text_key: "common.error.cancelled" });
}

function cancelledFromSignal(signal?: AbortSignal, fallbackMessage = "MCP operation cancelled."): ActionError {
  const reason = signal?.reason;
  if (reason instanceof ActionError) return reason;
  return mcpCancelledError(fallbackMessage);
}

function isMcpCancellationError(error: unknown): boolean {
  if (isPrologueError(error) && error.code === "CANCELLED") return true;
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

type McpFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

function mcpFailure(error: unknown): Error {
  if (error instanceof ActionError) return new ActionError(error.code, redactMcpError(error), {
    kind: error.kind, details: error.details, recovery: error.recovery,
    text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "internal"], text_args: error.text_args,
  });
  if (isMcpCancellationError(error)) return mcpCancelledError();
  if (isPrologueError(error)) {
    const key = Object.hasOwn(PROLOGUE_MCP_TEXT_KEYS, error.code)
      ? PROLOGUE_MCP_TEXT_KEYS[error.code as keyof typeof PROLOGUE_MCP_TEXT_KEYS]
      : "common.error.upstream";
    return agentErrors.mcp_refused(`MCP operation failed (${error.code})`, { key });
  }
  return new Error(redactMcpError(error));
}

/** Maps non-cancellation Prologue SDK refusals to full shared refusal keys so localized UI never shows raw English 400 prose (Decision 97). */
const PROLOGUE_MCP_TEXT_KEYS = {
  EFFECT_NOT_AUTHORIZED: "common.error.forbidden",
  POLICY_DENIED: "common.error.forbidden",
  NETWORK_TARGET_DENIED: "common.error.forbidden",
  NETWORK_CHANNEL_DENIED: "common.error.forbidden",
  COMMAND_DENIED: "common.error.forbidden",
  ROOT_PATH_DENIED: "common.error.forbidden",
  ROOT_PATH_PROTECTED: "common.error.forbidden",
  MCP_AUTH_REDIRECT_DENIED: "common.error.forbidden",
  MCP_AUTH_FAILED: "common.service.reauth-required",
  MCP_AUTH_STATE_MISMATCH: "common.service.reauth-required",
  NETWORK_CREDENTIAL_ORIGIN_MISMATCH: "common.service.reauth-required",
  CREDENTIAL_USE_TOKEN_EXPIRED: "common.service.reauth-required",
  CREDENTIAL_USE_TOKEN_SPENT: "common.service.reauth-required",
  TOOL_TIMEOUT: "common.error.timeout",
  LEASE_WAIT_TIMEOUT: "common.error.timeout",
  MCP_NOT_CONNECTED: "common.error.unavailable",
  MCP_NOT_REATTACHED: "common.error.unavailable",
  HOST_TRANSPORT_UNAVAILABLE: "common.error.unavailable",
  STORAGE_UNAVAILABLE: "common.error.unavailable",
  NETWORK_RESOLVE_FAILED: "common.error.unavailable",
  STORAGE_CONFLICT: "common.error.conflict",
  MCP_RESOURCE_TOO_LARGE: "common.error.too-large",
  EFFECT_RECONCILE_REQUIRED: "common.service.unknown",
  STORAGE_RECONCILE_REQUIRED: "common.service.unknown",
  STORAGE_KEY_INVALID: "common.error.invalid",
  MCP_PROMPT_ARGUMENTS_INVALID: "common.error.invalid",
} as const satisfies Partial<Record<PrologueError["code"], string>>;

/** Preserves SDK `CANCELLED` across Prologue dispatch and collection write guards, which only forward Prologue codes. */
function sdkDispatchControl(control: ReviewDecisionControl): ReviewDecisionControl {
  const toSdkError = (error: unknown): never => {
    if (error instanceof ActionError && error.code === "actions.cancelled") {
      throw createPrologueError("CANCELLED", "MCP operation cancelled");
    }
    throw error;
  };
  return {
    assertCurrent() {
      try { control.assertCurrent(); }
      catch (error) { toSdkError(error); }
    },
    async beforeEffect() {
      try { await control.beforeEffect(); }
      catch (error) { toSdkError(error); }
    },
  };
}

function operationControl(options?: AgentMcpOperationControl, signal = options?.signal): McpControl {
  const assertCurrent = () => {
    if (signal?.aborted) throw cancelledFromSignal(signal);
    if (options?.signal?.aborted) throw cancelledFromSignal(options.signal);
    requireSynchronous(options?.assertCurrent?.());
  };
  return { signal, assertCurrent, beforeEffect: async () => { assertCurrent(); await options?.beforeDispatch?.(); assertCurrent(); } };
}
const KIND = "molis-mcp";
/** The project MCP configurations: one App collection of header-only records (no secret goes in a header). */
function configurations(runtime: Runtime) {
  if (!runtime.collections.list().some(one => one.id === KIND)) runtime.collections.register({ id: KIND, sensitivity: "header-only" });
  return runtime.collections.open(KIND);
}
/** Writes a configuration at the version it was read at (`0`: it must not exist yet). */
const saveConfiguration = (runtime: Runtime, id: string, expectedVersion: number, header: Readonly<Record<string, unknown>>) =>
  expectedVersion === 0 ? configurations(runtime).create({ id, header }) : configurations(runtime).update({ id, expectedVersion, header });
/** Each configuration has a distinct SDK connection identity; old calls cannot target a replacement. */
export const mcpConnectionId = (ref: AgentMcpSourceRef) => `${ref.server}@${ref.configuration_version}`;
/**
 * A tool's shape as chosen, so a tool whose shape changed is chosen again. The earlier package's fingerprint covered the
 * tool's input shape alone (after its own annotation normalization; the tool's name was matched beside it); this one covers
 * the name and the input shape as the service declares it now (the package keeps it verbatim), with keys sorted so their
 * order never counts.
 */
export const mcpToolVersion = (tool: { readonly name: string; readonly inputShape: unknown }) =>
  createHash("sha256").update(canonicalJsonText({ name: tool.name, input: tool.inputShape }, "null")).digest("hex");
interface Saved extends Omit<AgentMcpServerInput, "auth" | "expected_version">, AgentSkillOwner {
  id: string; credential_ref?: ExactRef<"credential">; auth_connection_id?: string; removed?: boolean;
  /** Canonical HTTP URL used for dispatch and credential binding. `endpoint` is the person's spelling. */
  endpoint_url?: string;
}
const sameOwner = (a: AgentSkillOwner, b: AgentSkillOwner) => a.project_id === b.project_id && a.plugin_id === b.plugin_id;
function text(value: unknown, key: string, max?: number) {
  if (typeof value !== "string" || !value.trim() || (max !== undefined && value.length > max) || /[\x00\r\n]/.test(value)) throw agentErrors.mcp_refused("Invalid MCP configuration field", { key });
  return value.trim();
}
function canonicalEndpoint(value: string) {
  const url = new URL(value);
  // Decision 90, C-02: credential-shaped query keys only make the address validation stricter.
  if (url.username || url.password || url.hash || [...url.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/i.test(key))) throw agentErrors.mcp_refused("MCP endpoint contains credentials or a fragment", { key: "workbench.agent-host.error.service-address-auth" });
  if (url.protocol !== "https:" && !isLoopbackHttpUrl(url)) throw agentErrors.mcp_refused("Non-loopback MCP endpoints require HTTPS", { key: "workbench.agent-host.error.service-https" });
  return url.toString();
}

async function prepareMcpAuthentication(input: AgentMcpServerInput, previous: Saved | undefined, address: string,
  options: McpLibraryOptions, control: McpControl): Promise<{ connection_id?: string; discard?: () => void | Promise<void>; assertCurrent?: () => void }> {
  if (input.auth?.kind === "none") return {};
  if (input.auth?.kind === "keep-existing") {
    if (previous?.endpoint_url !== address || !previous.auth_connection_id) throw agentErrors.mcp_refused("No reusable credentials for this endpoint", { key: "workbench.agent-host.error.service-reenter" });
    return { connection_id: previous.auth_connection_id };
  }
  if (input.auth?.kind === "replace-secret") {
    if (!options.saveConnection) throw agentErrors.mcp_refused("MCP credential saving is unavailable", { key: "workbench.agent-host.error.service-add-connection" });
    await control.beforeEffect();
    control.assertCurrent();
    return options.saveConnection({ label: input.label, endpoint: address, secret: text(input.auth.secret, "workbench.agent-host.error.service-auth", 16384) }, control.assertCurrent);
  }
  if (input.auth?.kind === "connection") {
    const connection_id = text(input.auth.connection_id, "common.service.account-unavailable", 128);
    const source = await options.resolveConnection?.(connection_id, address, control);
    if (!source) throw agentErrors.mcp_refused("Selected MCP connection is unavailable", { key: "common.service.account-unavailable" });
    return { connection_id, assertCurrent: typeof source === "string" ? undefined : source.assertCurrent };
  }
  throw agentErrors.mcp_refused("MCP authentication method is missing", { key: "workbench.agent-host.error.service-choose-auth" });
}

/** An HTTP server's tools touch no files; the runner still needs an authorized root, so it gets the system temporary directory. */
let temporaryRoot: Promise<string> | undefined;
const callRoot = () => temporaryRoot ??= realpath(tmpdir());

/** SDK invoke.signal cancels approval waits; the runner's public abort port cancels transport work. */
function callAbort(signal: AbortSignal, deadline?: ToolAbort): ToolAbort {
  return {
    requested: () => signal.aborted || deadline?.requested() === true,
    subscribe(listener) {
      const onAbort = () => { void Promise.resolve().then(listener).catch(() => undefined); };
      signal.addEventListener("abort", onAbort, { once: true });
      const stop = deadline?.subscribe(listener);
      if (signal.aborted) onAbort();
      return () => { signal.removeEventListener("abort", onAbort); stop?.(); };
    },
  };
}

async function listMcpConfigurations(runtime: Runtime, view: (saved: Saved, version: number) => AgentMcpServerView) {
  const rows: Array<{ owner: AgentSkillOwner; server: AgentMcpServerView }> = [];let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const listed = await configurations(runtime).list({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const record of listed.rows) {
      const saved = record.header as unknown as Saved;
      if (!saved.removed) rows.push({ owner: { project_id: saved.project_id, plugin_id: saved.plugin_id }, server: view(saved, record.version) });
    }
    if (!listed.cursor) return rows;cursor = listed.cursor;
  }
  throw new Error("MCP configuration listing exceeded the page limit");
}

interface McpLibraryOptions {
  permissions: UnifiedPermissionService;
  withStorageGuard<T>(control: ReviewDecisionControl, operation: () => Promise<T>): Promise<T>;
  withDispatchGuard<T>(guard: DispatchControl, operation: () => Promise<T>): Promise<T>;
  requestGuard(transport: McpTransport): McpRequestGuard;
  resolveConnection?: (connectionId: string, endpoint: string, control?: McpControl) => HostMcpConnection | Promise<HostMcpConnection>;
  subscribeConnections?: (listener: (connectionId: string) => void) => () => void;
  saveConnection?: SaveMcpConnection;
  directoryAuthorized?: (projectId: string, directory: string) => Promise<boolean>;
  holdDirectory?: (projectId: string, directory: string) => Promise<(ReviewDecisionControl & { identity: string }) | undefined>;
  credentialRefFor?: (ref: string, control?: McpControl) => Promise<ExactRef<"credential">>;
}
type Held = { saved: Saved; version: number };
const findConnection = (runtime: Runtime, id: string) => runtime.mcp.list().find(item => item.id === id);

async function heldConfiguration(runtime: Runtime, owner: AgentSkillOwner, id: string): Promise<Held> {
  const record = await configurations(runtime).get(id);
  if (!record || record.header.removed || !sameOwner(record.header as unknown as Saved, owner)) throw agentErrors.mcp_refused("MCP configuration not found in this project", { key: "workbench.agent-host.error.service-missing" });
  return { saved: record.header as unknown as Saved, version: record.version };
}

async function closeConnections(state: Pick<McpState, "runtime" | "transports" | "withDispatchGuard">, id: string, control?: ReviewDecisionControl) {
  const { runtime, transports, withDispatchGuard } = state;
  let firstError: unknown;
  for (const conn of runtime.mcp.list().filter(item => item.id === id || item.id.startsWith(id + "@"))) {
    await control?.beforeEffect();
    control?.assertCurrent();
    const transport = transports.get(conn.id);
    transports.delete(conn.id);
    const disconnect = () => runtime.disconnectMcp(conn.ref);
    try {
      if (transport) await withDispatchGuard({ ...(control ?? operationControl()), mcp: { maintenance: transport } }, disconnect);
      else await disconnect();
    } catch (error) {
      firstError ??= error;
    } finally {
      try { runtime.mcp.remove(conn.ref); } catch (error) { firstError ??= error; }
    }
  }
  if (firstError !== undefined) throw firstError;
}

function serverView(runtime: Runtime, saved: Saved, version: number, transports: ReadonlyMap<string, McpTransport>, busy: ReadonlyMap<string, { action: string }>, serverFailures: ReadonlyMap<string, McpFailure>): AgentMcpServerView {
  const failure = serverFailures.get(saved.id);
  const conn = findConnection(runtime, mcpConnectionId({ server: saved.id, configuration_version: version }));
  const tools = conn?.health === "connected" ? runtime.mcp.snapshotOf(conn.ref).tools.map(tool => ({ server: saved.id, tool: tool.name, version: mcpToolVersion(tool), configuration_version: version, description: tool.description })) : [];
  const connection_identity = conn && transports.get(conn.id)?.identity || projectIdentity(saved);
  return { id: saved.id, version, connection_identity, label: saved.label, enabled: saved.enabled, transport: saved.transport, timeout_ms: saved.timeout_ms,
    ...(saved.transport === "stdio" ? { directory: saved.directory, executable: saved.executable, argv: saved.argv } : { endpoint: saved.endpoint }),
    credential: saved.credential_ref || saved.auth_connection_id ? "present" : "none",
    ...(saved.auth_connection_id ? { auth_connection_id: saved.auth_connection_id } : {}),
    health: conn?.health ?? "disconnected", tools, resources: conn?.health === "connected" ? [...runtime.mcp.snapshotOf(conn.ref).resources] : [],
    ...(busy.has(saved.id) ? { busy: busy.get(saved.id)!.action } : {}),
    ...(failure ? { error: tryUiText(failure.text_key ?? "common.error.internal", failure.text_args) ?? failure.code } : {}) };
}

async function resolveHostCredential(options: McpLibraryOptions, saved: Saved, control?: McpControl) {
  const resolved = await options.resolveConnection?.(saved.auth_connection_id!, saved.endpoint_url!, control);
  if (!resolved) throw agentErrors.mcp_refused("Could not resolve the saved MCP connection", { key: "common.service.reauth-required" });
  const ref = typeof resolved === "string" ? resolved : resolved.credentialRef;
  if (ref && !options.credentialRefFor) throw new Error("MCP credential resolver is not configured");
  const assertCurrent = typeof resolved === "string" ? undefined : resolved.assertCurrent;
  const exchange = operationControl({ signal: control?.signal, beforeDispatch: control?.beforeEffect, assertCurrent: () => { control?.assertCurrent(); requireSynchronous(assertCurrent?.()); } });
  exchange.assertCurrent();
  const credentialRef = ref ? await options.credentialRefFor!(ref, exchange) : undefined;
  exchange.assertCurrent();
  return { credentialRef, revision: typeof resolved === "string" ? undefined : resolved.revision, assertCurrent,
    identity: typeof resolved === "string" ? undefined : resolved.identity,
    assertSourceCurrent: typeof resolved === "string" ? undefined : resolved.assertSourceCurrent };
}

/** The configuration a save stores, checked per transport; an HTTP server's new credential is handed back to discard if the save fails. */
async function savedConfiguration(owner: AgentSkillOwner, id: string, input: AgentMcpServerInput, previous: Saved | undefined, options: McpLibraryOptions, control: McpControl): Promise<{ saved: Saved; discard?: () => void | Promise<void>; assertCurrent?: () => void }> {
  const base = { ...owner, id, label: text(input.label, "workbench.agent-host.error.service-name"), enabled: input.enabled, timeout_ms: input.timeout_ms };
  if (input.transport === "stdio") {
    if (!input.directory?.realpath_verified || !input.directory.canonical_path) throw agentErrors.mcp_refused("MCP requires a verified workspace", { key: "workbench.agent-host.error.service-folder" });
    const count = 64, length = 4096;
    if (!Array.isArray(input.argv) || input.argv.length > count || input.argv.some(arg => typeof arg !== "string" || arg.length > length || arg.includes("\0"))) {
      throw agentErrors.mcp_refused("Invalid MCP launch arguments", { key: "workbench.agent-host.error.service-arguments", args: { count, length } });
    }
    return { saved: { ...base, transport: "stdio", directory: { ...input.directory }, executable: text(input.executable, "workbench.agent-host.error.service-program", 4096), argv: [...input.argv] } };
  }
  if (input.transport === "http") {
    const endpoint = text(input.endpoint, "workbench.agent-host.error.service-address");
    const address = canonicalEndpoint(endpoint);
    const prepared = await prepareMcpAuthentication(input, previous, address, options, control);
    return { saved: { ...base, transport: "http", endpoint, endpoint_url: address, ...(prepared.connection_id ? { auth_connection_id: prepared.connection_id } : {}) }, discard: prepared.discard, assertCurrent: prepared.assertCurrent };
  }
  throw agentErrors.mcp_refused("Unsupported MCP transport", { key: "workbench.agent-host.error.service-transport" });
}

/** What connecting and checking a configuration share with the library that owns it. */
interface McpState {
  permissions: UnifiedPermissionService;
  runtime: Runtime;
  transports: Map<string, McpTransport>;
  linked: Map<string, { account: string; refresh?: boolean; credential?: string; revision?: string; identity?: string; assertSourceCurrent?: () => void }>;
  invalidated: Set<string>;
  held(owner: AgentSkillOwner, id: string): Promise<Held>;
  assertDirectory(saved: Saved): Promise<void>;
  holdDirectory(saved: Saved): Promise<ReviewDecisionControl & { identity?: string }>;
  resolveHost(saved: Saved, control?: McpControl): ReturnType<typeof resolveHostCredential>;
  withDispatchGuard: McpLibraryOptions["withDispatchGuard"];
  requestGuard: McpLibraryOptions["requestGuard"];
  refreshSelected(saved: Saved, options?: AgentMcpOperationControl): Promise<void>;
}

async function connectTransport(state: McpState, transport: McpTransport, dispatch: McpControl,
  connect: () => ReturnType<Runtime["connectMcp"]>) {
  state.transports.set(transport.connection, transport);
  try {
    await dispatch.beforeEffect();
    await state.withDispatchGuard({ ...sdkDispatchControl(dispatch), mcp: { maintenance: transport } }, connect);
    dispatch.assertCurrent();
  } catch (error) {
    await closeConnections(state, transport.connection).catch(() => undefined);
    throw error;
  }
}

/** Connect one saved configuration over its transport and adopt its tools; a changed account or a cancel closes it again. */
async function connectConfiguration(state: McpState, { saved }: Held, connectionId: string, abort: AbortController, dispatch: McpControl) {
  const { runtime, linked, invalidated } = state, id = saved.id;
  if (!saved.enabled) throw agentErrors.mcp_refused("MCP server is disabled", { key: "workbench.agent-host.error.service-disabled" });
  if (findConnection(runtime, connectionId)?.health === "connected") throw agentErrors.mcp_refused("MCP server is already connected", { key: "workbench.agent-host.error.service-connected" });
  invalidated.delete(id);
  linked.delete(id);
  const conn = findConnection(runtime, connectionId) ?? runtime.mcp.add({ id: connectionId, label: saved.label, transport: saved.transport, enabled: true, protocolMajor: 1 });
  if (saved.transport === "stdio") {
    const control = await state.holdDirectory(saved);
    await dispatch.beforeEffect();
    dispatch.assertCurrent();
    const root = await runtime.workspace.authorize({ path: saved.directory!.canonical_path });
    const identity = projectIdentity(saved, control.identity);
    const transport: Extract<McpTransport, { kind: "stdio" }> = { source: id, connection: connectionId, kind: "stdio", control, identity };
    await connectTransport(state, transport, dispatch,
      () => runtime.connectMcp({ ref: conn.ref, signal: abort.signal, transport: { kind: "stdio", rootRef: root.ref,
        executable: saved.executable!, argv: saved.argv!, cwd: ".", requestTimeoutMs: saved.timeout_ms,
        guard: state.requestGuard(transport),
      } }));
  } else {
    if (saved.credential_ref) throw agentErrors.mcp_refused("MCP credentials were not persisted", { key: "workbench.agent-host.error.service-auth-missing" });
    let credentialRef: ExactRef<"credential"> | undefined;
    let sourceCurrent: (() => void) | undefined, sourceIdentity: string | undefined;
    if (saved.auth_connection_id) {
      linked.set(saved.id, { account: saved.auth_connection_id });
      const host = await state.resolveHost(saved, dispatch);
      credentialRef = host.credentialRef;
      sourceCurrent = host.assertCurrent;
      sourceIdentity = host.identity;
      linked.set(saved.id, { account: saved.auth_connection_id, credential: JSON.stringify(credentialRef), revision: host.revision,
        identity: host.identity, assertSourceCurrent: host.assertSourceCurrent });
    }
    if (invalidated.has(id)) throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" });
    const assertCurrent = () => {
      requireSynchronous(sourceCurrent?.());
      if (invalidated.has(id)) throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" });
    };
    const identity = !saved.auth_connection_id || sourceIdentity && sourceCurrent ? projectIdentity(saved, sourceIdentity) : undefined;
    const transport: McpTransport = { source: id, connection: connectionId, kind: "http", endpoint: saved.endpoint_url!, credential: credentialRef, identity,
      control: { beforeEffect: assertCurrent, assertCurrent } };
    await connectTransport(state, transport, dispatch,
      () => runtime.connectMcp({ ref: conn.ref, signal: abort.signal, transport: { kind: "http", endpoint: saved.endpoint_url!, requestTimeoutMs: saved.timeout_ms,
        guard: state.requestGuard(transport), ...(credentialRef ? { credentialRef } : {}) } }));
  }
  if (invalidated.has(id)) { await closeConnections(state, id).catch(() => undefined); throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" }); }
  if (abort.signal.aborted) { await closeConnections(state, id).catch(() => undefined); throw cancelledFromSignal(abort.signal, "MCP connection cancelled."); }
  dispatch.assertCurrent();
  runtime.adoptMcpTools(conn.ref);
}

/** D-22. Neither an SDK configuration counter nor a token timestamp identifies the server. */
function projectIdentity(saved: Saved, source?: string) {
  const target = saved.transport === "stdio" ? [saved.directory?.canonical_path, saved.executable, saved.argv]
    : [saved.endpoint_url, saved.auth_connection_id];
  return createHash("sha256").update(JSON.stringify([saved.project_id, saved.plugin_id, saved.id, saved.transport, target, source])).digest("hex");
}

function holdMcpTransport(state: McpState, owner: AgentSkillOwner, ref: AgentMcpSourceRef): Promise<McpTransport> {
  return state.held(owner, ref.server).then(async ({ saved, version }) => {
    // Only a notified same-source credential change needs a mid-round reconnect.
    if (saved.enabled && state.linked.get(saved.id)?.refresh) await state.refreshSelected(saved);
    const id = mcpConnectionId({ server: saved.id, configuration_version: version }), transport = state.transports.get(id);
    if (!saved.enabled || !transport || findConnection(state.runtime, id)?.health !== "connected") {
      throw agentErrors.mcp_refused("Original MCP connection is disabled or disconnected", { key: "workbench.agent-host.error.service-disconnected" });
    }
    transport.control.assertCurrent();
    return transport;
  });
}

async function holdMcpTool(state: McpState, owner: AgentSkillOwner, ref: AgentMcpToolRef, args: Readonly<Record<string, unknown>>): Promise<HeldMcpTool> {
  const transport = await holdMcpTransport(state, owner, ref);
  const liveTool = () => {
    const conn = findConnection(state.runtime, transport.connection);
    if (state.transports.get(transport.connection) !== transport || conn?.health !== "connected") return undefined;
    return state.runtime.mcp.snapshotOf(conn.ref).tools.find(tool => tool.name === ref.tool);
  };
  const original = liveTool(), identity = transport.identity, scope = projectScope(owner.project_id);
  if (!original || mcpToolVersion(original) !== ref.version
    || identity && "connection_identity" in ref && ref.connection_identity !== identity) {
    throw agentErrors.mcp_refused("Original MCP tool or connection has changed", { key: "workbench.prologue.error.tool-changed" });
  }
  const annotations = (original as { annotations?: McpToolAnnotations }).annotations;
  const trust = () => identity && mcpReadTrust(state.permissions, scope, ref.server, identity);
  const grant = trust(), trusted_read = mcpToolEffect(annotations, !!grant) === "read";
  const assertCurrent = () => {
    const current = liveTool();
    if (!current || !isDeepStrictEqual(current, original) || trusted_read && grant !== trust()) {
      throw agentErrors.mcp_refused("Original MCP tool or connection is unavailable", { key: "workbench.agent-host.error.service-disconnected" });
    }
    transport.control.assertCurrent();
  };
  const beforeEffect = async () => { assertCurrent(); await transport.control.beforeEffect(); assertCurrent(); };
  assertCurrent();
  const facts = identity ? { scope, server: ref.server, tool: ref.tool, connection_identity: identity,
    input_schema: structuredClone(original.inputShape as Record<string, unknown>), annotations } : undefined;
  return { transport, tool: ref.tool, facts, trusted_read, args: structuredClone(args), beforeEffect, assertCurrent };
}

async function validateMcpSources(state: McpState, owner: AgentSkillOwner, selected: readonly AgentMcpSourceRef[]) {
  const resolved: AgentMcpSourceRef[] = [];
  for (const ref of selected) {
    const {saved,version} = await state.held(owner,ref.server);
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    if(!saved.enabled || findConnection(state.runtime, connectionId)?.health !== "connected") throw agentErrors.mcp_refused("MCP source is disabled or disconnected", { key: "workbench.agent-host.error.service-disconnected" });
    await state.refreshSelected(saved);
    resolved.push({server:saved.id,configuration_version:version,server_label:saved.label});
  }
  return resolved;
}

async function validateMcpTools(state: McpState, owner: AgentSkillOwner, selected: readonly AgentMcpToolRef[], control?: AgentMcpOperationControl) {
  const { runtime } = state, resolved = [];
  for (const ref of selected) {
    const { saved, version } = await state.held(owner, ref.server);
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    const conn = findConnection(runtime, connectionId);
    if (!saved.enabled || conn?.health !== "connected") throw agentErrors.mcp_refused("Selected MCP server is disabled or disconnected", { key: "workbench.agent-host.error.service-selection" });
    await state.assertDirectory(saved);
    await state.refreshSelected(saved, control);
    const refreshed = findConnection(runtime, connectionId);
    if (!refreshed || refreshed.health !== "connected") throw agentErrors.mcp_refused("MCP connection is closed", { key: "workbench.agent-host.error.service-disconnected" });
    const tool = runtime.mcp.snapshotOf(refreshed.ref).tools.find(tool => tool.name === ref.tool);
    if (!tool) throw agentErrors.mcp_refused("Selected MCP tool no longer exists", { key: "workbench.agent-host.error.service-tool-missing" });
    const identity = state.transports.get(connectionId)?.identity;
    const trust = identity && mcpReadTrust(state.permissions, projectScope(owner.project_id), saved.id, identity);
    const annotations = (tool as { annotations?: McpToolAnnotations }).annotations;
    resolved.push({ server: saved.id, tool: tool.name, version: mcpToolVersion(tool), configuration_version: version,
      server_label: saved.label, connection_identity: identity ?? projectIdentity(saved), trusted_read: mcpToolEffect(annotations, !!trust) === "read" });
  }
  return resolved;
}

function connectedTools({ runtime, permissions }: McpState, owner: AgentSkillOwner, servers: readonly AgentMcpServerView[]) {
  const rows: AgentMcpToolDescriptor[] = [];
  for (const server of servers) {
    const conn = server.health === "connected" ? findConnection(runtime, mcpConnectionId({ server: server.id, configuration_version: server.version })) : undefined;
    if (!conn || !server.enabled) continue;
    const trust = mcpReadTrust(permissions, projectScope(owner.project_id), server.id, server.connection_identity);
    for (const tool of runtime.mcp.snapshotOf(conn.ref).tools) {
      const annotations = (tool as { annotations?: AgentMcpToolDescriptor["annotations"] }).annotations;
      rows.push({
        server: server.id,
        server_label: server.label,
        connection_identity: server.connection_identity,
        trusted_read: mcpToolEffect(annotations, !!trust) === "read",
        configuration_version: server.version,
        tool: tool.name,
        version: mcpToolVersion(tool),
        description: tool.description ?? "",
        input_schema: structuredClone(tool.inputShape as Record<string, unknown>),
        ...(annotations ? { annotations: structuredClone(annotations) } : {}),
      });
    }
  }
  return rows;
}

/** Configuration belongs to the project; connection, tools and effects belong to SDK. */
export function createPrologueMcpLibrary(runtime: Runtime, options: McpLibraryOptions) {
  const linked: McpState["linked"] = new Map();
  const transports = new Map<string, McpTransport>();
  const invalidated = new Set<string>();
  const busy = new Map<string, { action: string; abort: AbortController }>();
  const serverFailures = new Map<string, McpFailure>();
  const connection = (id: string) => findConnection(runtime, id);
  const held = (owner: AgentSkillOwner, id: string) => heldConfiguration(runtime, owner, id);
  const view = (saved: Saved, version: number) => serverView(runtime, saved, version, transports, busy, serverFailures);
  const close = (id: string, control?: ReviewDecisionControl) => closeConnections({ runtime, transports, withDispatchGuard: options.withDispatchGuard }, id, control);
  const unsubscribe = options.subscribeConnections?.(account => {
    for (const [id, link] of linked) if (link.account === account) {
      if (link.assertSourceCurrent) {
        try { link.assertSourceCurrent(); link.refresh = true; continue; }
        catch { /* A disabled, removed or replaced source ends the transport. */ }
      }
      invalidated.add(id);
      void close(id).catch(() => { serverFailures.set(id, { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-account-changed" }); });
    }
  });
  const resolveHost = (saved: Saved, control?: McpControl) => resolveHostCredential(options, saved, control);
  const credentialsChanged = (id: string, current: Awaited<ReturnType<typeof resolveHost>>) => {
    const previous = linked.get(id);
    if (!previous || previous.identity !== current.identity) throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" });
    // A replacement installation cannot reuse the original process even if it declares the same endpoint.
    try { previous.assertSourceCurrent?.(); }
    catch { throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" }); }
    previous.refresh = false;
    return previous.revision !== current.revision || previous.credential !== JSON.stringify(current.credentialRef);
  };
  const refreshSelectedUnderLock = async (record: Held, connectionId: string, abort: AbortController, dispatch: McpControl) => {
    const { saved } = record;
    if (!saved.auth_connection_id) return undefined;
    try {
      if (invalidated.has(saved.id)) throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" });
      const current = await resolveHost(saved, dispatch);
      if (credentialsChanged(saved.id, current)) {
        await close(saved.id, dispatch);
        await connectConfiguration(state, record, connectionId, abort, dispatch);
      }
      current.assertCurrent?.();
      return current.assertCurrent;
    } catch (error) { dispatch.assertCurrent(); await close(saved.id).catch(() => undefined); throw error; }
  };
  const refreshSelected = async (saved: Saved, callOptions?: AgentMcpOperationControl) => {
    if (!saved.auth_connection_id) return;
    const dispatch = operationControl(callOptions);
    try {
      if (invalidated.has(saved.id)) throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" });
      const current = await resolveHost(saved, dispatch);
      if (credentialsChanged(saved.id, current)) {
        await close(saved.id, dispatch);
        await library.control(saved, saved.id, "connect", callOptions);
      }
      current.assertCurrent?.();
    } catch (error) { dispatch.assertCurrent(); await close(saved.id).catch(() => undefined); throw error; }
  };
  const queues = new Map<string, Promise<void>>();
  const locked = async <T>(id: string, action: string, work: (abort: AbortController) => Promise<T>) => {
    const previous = queues.get(id);
    if (previous && action !== "save") throw agentErrors.mcp_refused("Another MCP operation is in progress", { key: "workbench.agent-host.error.service-busy" });
    const result = (previous ?? Promise.resolve()).then(async () => {
      const abort = new AbortController();
      busy.set(id, { action, abort });
      serverFailures.delete(id);
      try { return await work(abort); }
      catch (error) {
        const failure = mcpFailure(error);
        // Keep facts only. The next list request may be in a different language.
        serverFailures.set(id, failure instanceof ActionError
          ? { code: failure.code, text_key: failure.text_key, text_args: failure.text_args }
          : { code: "actions.execution_failed", text_key: "common.error.internal" });
        throw failure;
      }
      finally { busy.delete(id); }
    });
    const tail = result.then(() => {}, () => {});
    queues.set(id, tail);
    try { return await result; }
    finally { if (queues.get(id) === tail) queues.delete(id); }
  };
  const assertDirectory = async (saved: Saved) => {
    if (saved.transport === "stdio" && options.directoryAuthorized && !await options.directoryAuthorized(saved.project_id, saved.directory!.canonical_path)) throw agentErrors.mcp_refused("MCP workspace authorization was revoked", { key: "workbench.agent-host.error.service-folder-revoked" });
  };
  const holdDirectory = async (saved: Saved) => {
    const directory = saved.directory!.canonical_path;
    if (options.holdDirectory) {
      const control = await options.holdDirectory(saved.project_id, directory);
      if (!control) throw agentErrors.mcp_refused("MCP workspace authorization was revoked", { key: "workbench.agent-host.error.service-folder-revoked" });
      return control;
    }
    const assertCurrent = () => {
      const current = statSync(directory);
      if (!current.isDirectory() || realpathSync.native(directory) !== directory) throw agentErrors.mcp_refused("MCP workspace path changed", { key: "workbench.agent-host.error.service-folder-changed" });
    };
    await assertDirectory(saved);
    assertCurrent();
    return { assertCurrent, beforeEffect: async () => { await assertDirectory(saved); assertCurrent(); } };
  };
  const state: McpState = { permissions: options.permissions, runtime, transports, linked, invalidated, held, assertDirectory, holdDirectory, resolveHost, withDispatchGuard: options.withDispatchGuard,
    requestGuard: options.requestGuard, refreshSelected };
  type ReconnectParticipant = {
    readonly signal?: AbortSignal;
    readonly assertCurrent?: () => void;
    readonly beforeDispatch?: () => void | Promise<void>;
  };
  const waitForCleanup = (cleanup: Promise<void>, signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(cancelledFromSignal(signal));
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(cancelledFromSignal(signal));
      signal.addEventListener("abort", onAbort, { once: true });
      cleanup.then(
        () => { signal.removeEventListener("abort", onAbort); resolve(); },
        () => { signal.removeEventListener("abort", onAbort); resolve(); },
      );
    });
  };
  // Detached from any caller's AsyncLocalStorage dispatch/effect frame so a cancelled or revoked leader cannot kill a shared reconnect (C-09).
  const runDetachedReconnect = AsyncResource.bind(<T>(work: () => Promise<T>): Promise<T> => work());
  const reconnecting = createInFlightCoalescer<void>();
  const reconnectWaiters = new Map<string, Set<ReconnectParticipant>>();
  const finishingReconnects = new Map<string, Promise<void>>();
  const sharedReconnectControl = (group: Set<ReconnectParticipant>, sharedSignal: AbortSignal): Required<AgentMcpOperationControl> => {
    const checkParticipantSync = (participant: ReconnectParticipant): { ok: true } | { ok: false; error: unknown } => {
      if (participant.signal?.aborted) {
        group.delete(participant);
        return { ok: false, error: cancelledFromSignal(participant.signal) };
      }
      try {
        requireSynchronous(participant.assertCurrent?.());
        return { ok: true };
      } catch (error) {
        group.delete(participant);
        return { ok: false, error };
      }
    };
    const assertCurrent = () => {
      if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
      let lastError: unknown;
      for (const participant of [...group]) {
        const check = checkParticipantSync(participant);
        if (check.ok) return;
        lastError = check.error;
      }
      throw lastError ?? cancelledFromSignal(sharedSignal);
    };
    const beforeDispatch = async () => {
      if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
      const tried = new Set<ReconnectParticipant>();
      let lastError: unknown;
      while (true) {
        if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
        let candidate: ReconnectParticipant | undefined;
        for (const participant of group) {
          if (!tried.has(participant)) { candidate = participant; break; }
        }
        if (!candidate) break;
        tried.add(candidate);
        const before = checkParticipantSync(candidate);
        if (!before.ok) {
          lastError = before.error;
          continue;
        }
        try {
          await candidate.beforeDispatch?.();
        } catch (error) {
          group.delete(candidate);
          lastError = error;
          continue;
        }
        const after = checkParticipantSync(candidate);
        if (after.ok) return;
        lastError = after.error;
      }
      throw lastError ?? cancelledFromSignal(sharedSignal);
    };
    return { signal: sharedSignal, assertCurrent, beforeDispatch };
  };
  const prepare = async (owner: AgentSkillOwner, ref: AgentMcpSourceRef, callOptions: NonNullable<Parameters<NonNullable<AgentMcpLibrary["call"]>>[3]>) => {
    const assertCaller = () => {
      if (callOptions.signal?.aborted) throw cancelledFromSignal(callOptions.signal);
      requireSynchronous(callOptions.assertCurrent?.());
    };
    assertCaller();
    const { saved, version } = await held(owner, ref.server);
    assertCaller();
    if (!saved.enabled) throw agentErrors.mcp_refused("MCP server is disabled", { key: "workbench.agent-host.error.service-disabled" });
    await assertDirectory(saved);
    assertCaller();
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    if (connection(connectionId)?.health !== "connected") {
      // Bind each participant's checks to its own async context so shared reconnect verification stays isolated per waiter.
      const participant: ReconnectParticipant = {
        signal: callOptions.signal,
        ...(callOptions.assertCurrent ? { assertCurrent: AsyncResource.bind(callOptions.assertCurrent) } : {}),
        ...(callOptions.beforeDispatch ? { beforeDispatch: AsyncResource.bind(callOptions.beforeDispatch) } : {}),
      };
      let joinedGroup = reconnecting.has(connectionId) ? reconnectWaiters.get(connectionId) : undefined;
      const onParticipantAbort = () => { joinedGroup?.delete(participant); };
      callOptions.signal?.addEventListener("abort", onParticipantAbort, { once: true });
      if (joinedGroup) joinedGroup.add(participant);
      try {
        await reconnecting.run(
          connectionId,
          sharedSignal => {
            const group = new Set<ReconnectParticipant>([participant]);
            joinedGroup = group;
            reconnectWaiters.set(connectionId, group);
            const onSharedAbort = () => {
              if (reconnectWaiters.get(connectionId) === group) reconnectWaiters.delete(connectionId);
            };
            sharedSignal.addEventListener("abort", onSharedAbort, { once: true });
            const sharedControl = sharedReconnectControl(group, sharedSignal);
            const prior = finishingReconnects.get(saved.id);
            const attempt = runDetachedReconnect(async () => {
              if (prior) {
                await waitForCleanup(prior, sharedSignal);
                sharedControl.assertCurrent();
              }
              if (connection(connectionId)?.health === "connected") return;
              await library.control(owner, saved.id, "connect", sharedControl);
            });
            const cleanup = Promise.allSettled([prior, attempt]).then(() => undefined);
            finishingReconnects.set(saved.id, cleanup);
            void cleanup.then(() => {
              if (finishingReconnects.get(saved.id) === cleanup) finishingReconnects.delete(saved.id);
            });
            return attempt.finally(() => {
              sharedSignal.removeEventListener("abort", onSharedAbort);
              if (reconnectWaiters.get(connectionId) === group) reconnectWaiters.delete(connectionId);
            });
          },
          {
            signal: callOptions.signal,
            assertCurrent: assertCaller,
            onAbort: () => cancelledFromSignal(callOptions.signal),
          },
        );
      } finally {
        callOptions.signal?.removeEventListener("abort", onParticipantAbort);
        joinedGroup?.delete(participant);
      }
    }
    assertCaller();
    await callOptions.beforeDispatch?.();
    assertCaller();
    await assertDirectory(saved);
    assertCaller();
  };
  const library: AgentMcpLibrary = {
    catalog: () => listMcpConfigurations(runtime, view),
    async list(owner) { return (await library.catalog!()).filter(entry => sameOwner(entry.owner, owner)).map(entry => entry.server); },
    async save(owner, input, callOptions) {
      const id = input.id ?? `mcp-${randomUUID()}`;
      const control = operationControl(callOptions);
      return locked(id, "save", async () => {
        const previous = input.id ? await held(owner, id) : undefined;
        control.assertCurrent();
        if ((input.auth?.kind === "replace-secret" || input.auth?.kind === "connection") && input.expected_version !== (previous?.version ?? 0)) {
          throw agentErrors.mcp_refused("MCP configuration changed before credential binding", { key: "workbench.agent-host.error.service-settings-changed" });
        }
        // [L5] Clamp timeout only to JS 32-bit timer physical ceiling (Decision 70); no single-user CAS refusal.
        if (typeof input.enabled !== "boolean" || !Number.isInteger(input.timeout_ms) || input.timeout_ms < 1000 || input.timeout_ms > MAX_TIMER_MS) throw agentErrors.mcp_refused("Invalid MCP enabled flag or timeout", { key: "workbench.agent-host.error.service-timeout" });
        const { saved, discard, assertCurrent } = await savedConfiguration(owner, id, input, previous?.saved, options, control);
        const commitControl = { beforeEffect: control.beforeEffect, assertCurrent: () => { control.assertCurrent(); requireSynchronous(assertCurrent?.()); } };
        // Changing configuration first closes the old transport; a failed save never implies it is still connected.
        try {
          await close(id, commitControl);
          const committed = await options.withStorageGuard(sdkDispatchControl(commitControl), () => saveConfiguration(runtime, id, previous?.version ?? 0, { ...saved }));
          return view(saved, committed.version);
        } catch (error) { await discard?.(); throw error; }
      });
    },
    async control(owner, id, action, callOptions) {
      if (action === "cancel") {
        const control = operationControl(callOptions);
        await held(owner, id);
        await control.beforeEffect();
        control.assertCurrent();
        const operation = busy.get(id);
        if (operation?.action === "connect" || operation?.action === "refresh") operation.abort.abort();
        return;
      }
      await locked(id, action, async abort => {
        let assertCurrent: (() => void) | undefined;
        const cancelled = () => abort.abort(callOptions?.signal?.reason);
        if (callOptions?.signal?.aborted) abort.abort(callOptions.signal.reason);
        else callOptions?.signal?.addEventListener("abort", cancelled, { once: true });
        const dispatch = operationControl({ ...callOptions, assertCurrent: () => { requireSynchronous(callOptions?.assertCurrent?.()); requireSynchronous(assertCurrent?.()); } }, abort.signal);
        try {
          const record = await held(owner, id);
          await dispatch.beforeEffect();
          dispatch.assertCurrent();
          const connectionId = mcpConnectionId({ server: id, configuration_version: record.version });
          if (action === "connect") await connectConfiguration(state, record, connectionId, abort, dispatch);
          else if (action === "refresh") {
            if (!record.saved.enabled) throw agentErrors.mcp_refused("MCP server is disabled", { key: "workbench.agent-host.error.service-disabled" });
            assertCurrent = await refreshSelectedUnderLock(record, connectionId, abort, dispatch);
            await assertDirectory(record.saved);
            const conn = connection(connectionId);
            const transport = transports.get(connectionId);
            if (conn?.health !== "connected" || !transport) throw agentErrors.mcp_refused("MCP connection is closed", { key: "workbench.agent-host.error.service-disconnected" });
            await options.withDispatchGuard({ ...sdkDispatchControl(dispatch), mcp: { maintenance: transport } }, () => runtime.refreshMcp({ ref: conn.ref, signal: abort.signal }));
            await dispatch.beforeEffect(); await assertDirectory(record.saved);
            dispatch.assertCurrent();
            runtime.adoptMcpTools(conn.ref);
          } else if (action === "disconnect") await close(id, dispatch);
          else if (action === "remove") {
            await close(id, dispatch);
            await options.withStorageGuard(sdkDispatchControl(dispatch), () => saveConfiguration(runtime, id, record.version, { ...record.saved, enabled: false, removed: true }));
          } else throw agentErrors.mcp_refused("Unsupported MCP control action", { key: "common.error.invalid" });
        } finally { callOptions?.signal?.removeEventListener("abort", cancelled); }
      });
    },
    validateSources: (owner, selected) => validateMcpSources(state, owner, selected),
    async tools(owner) { return connectedTools(state, owner, await library.list(owner)); },
    live(ref) {
      const conn = connection(mcpConnectionId(ref))
        ?? runtime.mcp.list().find(item => item.id.startsWith(`${ref.server}@`) && item.health === "connected");
      return conn?.health === "connected" && runtime.mcp.snapshotOf(conn.ref).tools.some(tool => tool.name === ref.tool);
    },
    call: (...args) => callMcpTool(state, library, prepare, ...args),
    validate: (owner, selected, control) => validateMcpTools(state, owner, selected, control),
  };
  return Object.assign(library, {
    holdTransport: (owner: AgentSkillOwner, ref: AgentMcpSourceRef) => holdMcpTransport(state, owner, ref),
    holdTool: (owner: AgentSkillOwner, ref: AgentMcpToolRef, args: Readonly<Record<string, unknown>>) => holdMcpTool(state, owner, ref, args),
    async dispose() {
      unsubscribe?.();
      await Promise.all([...new Set([...transports.values()].map(transport => transport.source))].map(id => close(id)));
      linked.clear();
    },
  });
}

async function callMcpTool(state: McpState, library: AgentMcpLibrary,
  prepare: (owner: AgentSkillOwner, ref: AgentMcpSourceRef, options: NonNullable<Parameters<NonNullable<AgentMcpLibrary["call"]>>[3]>) => Promise<void>,
  ...[owner, ref, args, callOptions = {}]: Parameters<NonNullable<AgentMcpLibrary["call"]>>
) {
  const { runtime, held, assertDirectory, resolveHost, withDispatchGuard } = state;
  const connection = (id: string) => runtime.mcp.list().find(item => item.id === id);
  let assertSourceCurrent: (() => void) | undefined;
  const assertCurrent = () => {
    // This guard runs before dispatch. Preserve cancellation through the SDK's
    // public error contract; an arbitrary DOM AbortError is otherwise an App denial.
    if (callOptions.signal?.aborted) throw createPrologueError("CANCELLED", "MCP call cancelled before dispatch.");
    requireSynchronous(callOptions.assertCurrent?.());
    requireSynchronous(assertSourceCurrent?.());
  };
  const beforeDispatch = async () => {
    assertCurrent();
    try { await callOptions.beforeDispatch?.(); await assertDirectory((await held(owner, ref.server)).saved); }
    finally { assertCurrent(); }
  };
  return withDispatchGuard({ beforeEffect: beforeDispatch, assertCurrent }, async () => {
    await beforeDispatch();
    const { saved: initial } = await held(owner, ref.server);
    if (initial.auth_connection_id) assertSourceCurrent = (await resolveHost(initial, { signal: callOptions.signal, beforeEffect: beforeDispatch, assertCurrent })).assertCurrent;
    assertSourceCurrent?.();
    await prepare(owner, ref, {
      ...callOptions,
      assertCurrent: () => {
        requireSynchronous(callOptions.assertCurrent?.());
        requireSynchronous(assertSourceCurrent?.());
      },
    });
    assertSourceCurrent?.();
    const [checked] = await library.validate(owner, [ref], { ...callOptions, beforeDispatch, assertCurrent });
    assertSourceCurrent?.();
    if (!checked || callOptions.connection_identity !== undefined && checked.connection_identity !== callOptions.connection_identity
      || callOptions.trusted_read !== undefined && (checked.trusted_read !== callOptions.trusted_read || checked.version !== ref.version)) {
      throw agentErrors.mcp_refused("Original MCP tool or connection has changed", { key: "workbench.prologue.error.tool-changed" });
    }
    let dispatched = false;
    const tool = { ...await holdMcpTool(state, owner, checked!, args), onDispatch: () => {
      if (dispatched) throw createPrologueError("EFFECT_RECONCILE_REQUIRED", "The original MCP request was already dispatched.");
      dispatched = true;
      callOptions.onBusinessDispatch?.();
    } };
    const { saved } = await held(owner, checked!.server);
    assertSourceCurrent?.();
    const name = `mcp:${mcpConnectionId(checked!)}/${checked!.tool}`;
    // Adopted on connect; adopting again after a reconnect keeps the catalog on the live shape.
    const conn = connection(mcpConnectionId(checked!));
    if (!conn || conn.health !== "connected") throw Object.assign(createPrologueError("EFFECT_NOT_AUTHORIZED", "The original MCP connection is closed"),
      { text_key: "workbench.agent-host.error.service-disconnected" });
    if (!runtime.tools.get(name)) runtime.adoptMcpTools(conn.ref);
    const root = await runtime.workspace.authorize({ path: saved.transport === "stdio" ? saved.directory!.canonical_path : await callRoot() });
    assertSourceCurrent?.();
    const run = runtime.createSystemToolRunner(root.ref);
    const observation = await runtime.createToolInvoker().invoke({
      request: { name, args: { ...args } },
      run: async request => {
        await beforeDispatch();
        try {
          await tool.beforeEffect();
          const result = await withDispatchGuard({ beforeEffect: () => {}, assertCurrent: () => {}, mcp: {
            tool: (name, actual, matches) => name === tool.tool && matches(tool.transport) && isDeepStrictEqual(actual, tool.args) ? tool : undefined,
          } }, () => run(callOptions.signal ? { ...request, abort: callAbort(callOptions.signal, request.abort) } : request));
          try { assertCurrent(); tool.assertCurrent(); }
          catch (error) {
            if (!dispatched) throw error;
            throw createPrologueError("EFFECT_RECONCILE_REQUIRED", "The original MCP request was dispatched but its result can no longer be used.");
          }
          callOptions.onBusinessResult?.("succeeded"); return result;
        } catch (error) {
          if (dispatched) callOptions.onBusinessResult?.(isPrologueError(error) && error.code === "MCP_CALL_FAILED" ? "failed" : "unknown");
          throw error;
        }
      },
      recheck: async () => { await beforeDispatch(); return library.live!(checked!); },
      now: await runtime.readClock(),
      ...(callOptions.signal ? { signal: callOptions.signal } : {}),
      // This call was already authorized by the Molis action directory for its caller (local user, workflow or granted client);
      // the SDK still records it as an external write and runs it through its own chain.
      onAwaiting: effect => {
        if (!effect.pending) return;
        void runtime.effects.answer(effect.pending!.ref, { kind: "effect-approval", answer: "allow" }).catch(() => undefined);
      },
    });
    assertSourceCurrent?.();
    return { text: observation.text, truncated: observation.truncated };
  });
}

import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import type { ExactRef, McpRequestGuard, Runtime } from "@prologue/sdk";
import { mcpConnectWait, validMcpWait } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpLibrary, AgentMcpOperationControl, AgentMcpServerInput, AgentMcpServerView, AgentMcpSourceRef, AgentMcpToolRef, AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { inheritedByPrograms, runnerCaches } from "./mcp-client.js";
import {
  callMcpTool,
  connectedTools,
  createMcpReconnectPreparer,
  findConnection,
  type Held,
  heldConfiguration,
  holdMcpTool,
  holdMcpTransport,
  type McpLibraryOptions,
  type McpState,
  programFolderName,
  projectIdentity,
  type ResolvedHostCredential,
  validateMcpSources,
  validateMcpTools,
} from "./prologue-mcp-calls.js";
import {
  cancelledFromSignal,
  canonicalEndpoint,
  configurations,
  type McpControl,
  type McpFailure,
  mcpConnectionId,
  mcpFailure,
  mcpText,
  mcpToolVersion,
  type McpTransport,
  operationControl,
  sameOwner,
  saveConfiguration,
  type Saved,
  sdkDispatchControl,
} from "./prologue-mcp-dispatch.js";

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
    return options.saveConnection({ label: input.label, endpoint: address, secret: mcpText(input.auth.secret, "workbench.agent-host.error.service-auth", 16384) }, control.assertCurrent);
  }
  if (input.auth?.kind === "connection") {
    const connection_id = mcpText(input.auth.connection_id, "common.service.account-unavailable", 128);
    const source = await options.resolveConnection?.(connection_id, address, control);
    if (!source) throw agentErrors.mcp_refused("Selected MCP connection is unavailable", { key: "common.service.account-unavailable" });
    return { connection_id, assertCurrent: typeof source === "string" ? undefined : source.assertCurrent };
  }
  throw agentErrors.mcp_refused("MCP authentication method is missing", { key: "workbench.agent-host.error.service-choose-auth" });
}

async function listMcpConfigurations(runtime: Runtime, view: (saved: Saved, version: number) => AgentMcpServerView) {
  const rows: Array<{ owner: AgentSkillOwner; server: AgentMcpServerView }> = []; let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const listed = await configurations(runtime).list({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const record of listed.rows) {
      const saved = record.header as unknown as Saved;
      if (!saved.removed) rows.push({ owner: { project_id: saved.project_id, plugin_id: saved.plugin_id }, server: view(saved, record.version) });
    }
    if (!listed.cursor) return rows; cursor = listed.cursor;
  }
  throw new Error("MCP configuration listing exceeded the page limit");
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
  return { id: saved.id, version, connection_identity, label: saved.label, enabled: saved.enabled, transport: saved.transport, connect_timeout_ms: saved.connect_timeout_ms, idle_timeout_ms: saved.idle_timeout_ms,
    ...(saved.transport === "stdio" ? { directory: saved.directory, executable: saved.executable, argv: saved.argv } : { endpoint: saved.endpoint }),
    credential: saved.credential_ref || saved.auth_connection_id ? "present" : "none",
    ...(saved.auth_connection_id ? { auth_connection_id: saved.auth_connection_id } : {}),
    health: conn?.health ?? "disconnected", tools, resources: conn?.health === "connected" ? [...runtime.mcp.snapshotOf(conn.ref).resources] : [],
    ...(busy.has(saved.id) ? { busy: busy.get(saved.id)!.action } : {}),
    ...(failure ? { error: tryUiText(failure.text_key ?? "common.error.internal", failure.text_args) ?? failure.code } : {}) };
}

async function resolveHostCredential(options: McpLibraryOptions, saved: Saved, control?: McpControl): Promise<ResolvedHostCredential> {
  const resolved = await options.resolveConnection?.(saved.auth_connection_id!, saved.endpoint_url!, control);
  if (!resolved) throw agentErrors.mcp_refused("Could not resolve the saved MCP connection", { key: "common.service.reauth-required" });
  const ref = typeof resolved === "string" ? resolved : resolved.credentialRef;
  if (ref && !options.credentialRefFor) throw new Error("MCP credential resolver is not configured");
  const assertCurrent = typeof resolved === "string" ? undefined : resolved.assertCurrent;
  const exchange = operationControl({ signal: control?.signal, beforeDispatch: control?.beforeEffect, assertCurrent: () => { control?.assertCurrent(); requireSynchronous(assertCurrent?.()); } });
  exchange.assertCurrent();
  const credentialRef = ref ? await options.credentialRefFor!(ref, exchange) : undefined;
  exchange.assertCurrent();
  return { credentialRef, credentialHeader: typeof resolved === "string" ? undefined : resolved.credentialHeader, revision: typeof resolved === "string" ? undefined : resolved.revision, assertCurrent,
    identity: typeof resolved === "string" ? undefined : resolved.identity,
    assertSourceCurrent: typeof resolved === "string" ? undefined : resolved.assertSourceCurrent };
}

/** The configuration a save stores, checked per transport; an HTTP server's new credential is handed back to discard if the save fails. */
async function savedConfiguration(owner: AgentSkillOwner, id: string, input: AgentMcpServerInput, previous: Saved | undefined, options: McpLibraryOptions, control: McpControl): Promise<{ saved: Saved; discard?: () => void | Promise<void>; assertCurrent?: () => void }> {
  const base = { ...owner, id, label: mcpText(input.label, "workbench.agent-host.error.service-name"), enabled: input.enabled, connect_timeout_ms: input.connect_timeout_ms, idle_timeout_ms: input.idle_timeout_ms };
  if (input.transport === "stdio") {
    if (!input.directory?.realpath_verified || !input.directory.canonical_path) throw agentErrors.mcp_refused("MCP requires a verified workspace", { key: "workbench.agent-host.error.service-folder" });
    const count = 64, length = 4096;
    if (!Array.isArray(input.argv) || input.argv.length > count || input.argv.some(arg => typeof arg !== "string" || arg.length > length || arg.includes("\0"))) {
      throw agentErrors.mcp_refused("Invalid MCP launch arguments", { key: "workbench.agent-host.error.service-arguments", args: { count, length } });
    }
    return { saved: { ...base, transport: "stdio", directory: { ...input.directory }, executable: mcpText(input.executable, "workbench.agent-host.error.service-program", 4096), argv: [...input.argv] } };
  }
  if (input.transport === "http") {
    const endpoint = mcpText(input.endpoint, "workbench.agent-host.error.service-address");
    const address = canonicalEndpoint(endpoint);
    const prepared = await prepareMcpAuthentication(input, previous, address, options, control);
    return { saved: { ...base, transport: "http", endpoint, endpoint_url: address, ...(prepared.connection_id ? { auth_connection_id: prepared.connection_id } : {}) }, discard: prepared.discard, assertCurrent: prepared.assertCurrent };
  }
  throw agentErrors.mcp_refused("Unsupported MCP transport", { key: "workbench.agent-host.error.service-transport" });
}

async function connectTransport(state: McpState, saved: Saved, transport: McpTransport, signal: AbortSignal, dispatch: McpControl,
  connect: (attempt: { readonly signal: AbortSignal; readonly guard: McpRequestGuard }) => ReturnType<Runtime["connectMcp"]>) {
  state.transports.set(transport.connection, transport);
  const wait = mcpConnectWait(saved.connect_timeout_ms,
    () => agentErrors.mcp_refused("MCP server did not answer while connecting", { key: "workbench.connectors.error.mcp-no-answer", args: { seconds: saved.connect_timeout_ms / 1000 } }), signal);
  const requests = state.requestGuard(transport);
  // The next request goes out only once the one before it was answered.
  const guard: McpRequestGuard = { ...requests, authorizeRequest: request => { wait.answered(); return requests.authorizeRequest(request); } };
  try {
    await dispatch.beforeEffect();
    await state.withDispatchGuard({ ...sdkDispatchControl(dispatch), mcp: { maintenance: transport } }, () => connect({ signal: wait.signal, guard }));
    dispatch.assertCurrent();
  } catch (error) {
    await closeConnections(state, transport.connection).catch(() => undefined);
    throw wait.failure() ?? error;
  } finally { wait.done(); }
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
    const identity = projectIdentity(saved, control.identity), folder = await state.programFolders?.folder(programFolderName(id));
    const transport: Extract<McpTransport, { kind: "stdio" }> = { source: id, connection: connectionId, kind: "stdio", control, identity };
    await connectTransport(state, saved, transport, abort.signal, dispatch,
      ({ signal, guard }) => runtime.connectMcp({ ref: conn.ref, signal, transport: { kind: "stdio", rootRef: root.ref,
        executable: saved.executable!, argv: saved.argv!, cwd: ".", envAllowlist: inheritedByPrograms(), requestTimeoutMs: saved.idle_timeout_ms, guard,
        // Isolated to its project like a command, with the network a server needs. Its tools still follow the conversation's own network switch.
        program: { network: "open", ...(folder ? { directory: folder, env: runnerCaches(folder) } : {}) },
      } }));
  } else {
    if (saved.credential_ref) throw agentErrors.mcp_refused("MCP credentials were not persisted", { key: "workbench.agent-host.error.service-auth-missing" });
    let credentialRef: ExactRef<"credential"> | undefined, credentialHeader: string | undefined;
    let sourceCurrent: (() => void) | undefined, sourceIdentity: string | undefined;
    if (saved.auth_connection_id) {
      linked.set(saved.id, { account: saved.auth_connection_id });
      const host = await state.resolveHost(saved, dispatch);
      credentialRef = host.credentialRef;
      credentialHeader = host.credentialHeader;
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
    await connectTransport(state, saved, transport, abort.signal, dispatch,
      ({ signal, guard }) => runtime.connectMcp({ ref: conn.ref, signal, transport: { kind: "http", endpoint: saved.endpoint_url!, requestTimeoutMs: saved.idle_timeout_ms, guard, ...(credentialRef ? { credentialRef, ...(credentialHeader ? { credentialHeader } : {}) } : {}) } }));
  }
  if (invalidated.has(id)) { await closeConnections(state, id).catch(() => undefined); throw agentErrors.mcp_refused("MCP account changed", { key: "workbench.agent-host.error.service-account-changed" }); }
  if (abort.signal.aborted) { await closeConnections(state, id).catch(() => undefined); throw cancelledFromSignal(abort.signal, "MCP connection cancelled."); }
  dispatch.assertCurrent();
  runtime.adoptMcpTools(conn.ref);
}

type OperationLock = <T>(id: string, action: string, work: (abort: AbortController) => Promise<T>) => Promise<T>;

function createMcpOperationLock(busy: Map<string, { action: string; abort: AbortController }>, serverFailures: Map<string, McpFailure>): OperationLock {
  const queues = new Map<string, Promise<void>>();
  return async (id, action, work) => {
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
}

function createMcpDirectoryGuards(options: McpLibraryOptions) {
  const assertDirectory = async (saved: Saved) => {
    if (saved.transport === "stdio" && options.directoryAuthorized && !await options.directoryAuthorized(saved.project_id, saved.directory!.canonical_path)) {
      throw agentErrors.mcp_refused("MCP workspace authorization was revoked", { key: "workbench.agent-host.error.service-folder-revoked" });
    }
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
  return { assertDirectory, holdDirectory };
}

function createMcpCredentialRefresh(
  linked: McpState["linked"],
  invalidated: Set<string>,
  options: McpLibraryOptions,
  resolveHost: McpState["resolveHost"],
  close: (id: string, control?: ReviewDecisionControl) => Promise<void>,
  serverFailures: Map<string, McpFailure>,
  getState: () => McpState,
  connectServer: (owner: AgentSkillOwner, id: string, callOptions?: AgentMcpOperationControl) => Promise<void>,
) {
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
  const credentialsChanged = (id: string, current: ResolvedHostCredential) => {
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
        await connectConfiguration(getState(), record, connectionId, abort, dispatch);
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
        await connectServer(saved, saved.id, callOptions);
      }
      current.assertCurrent?.();
    } catch (error) { dispatch.assertCurrent(); await close(saved.id).catch(() => undefined); throw error; }
  };
  return { unsubscribe, refreshSelectedUnderLock, refreshSelected };
}

async function saveMcpServer(
  state: McpState,
  options: McpLibraryOptions,
  view: (saved: Saved, version: number) => AgentMcpServerView,
  close: (id: string, control?: ReviewDecisionControl) => Promise<void>,
  locked: OperationLock,
  owner: AgentSkillOwner,
  input: AgentMcpServerInput,
  callOptions?: AgentMcpOperationControl,
): Promise<AgentMcpServerView> {
  const id = input.id ?? `mcp-${randomUUID()}`;
  const control = operationControl(callOptions);
  return locked(id, "save", async () => {
    const previous = input.id ? await state.held(owner, id) : undefined;
    control.assertCurrent();
    if ((input.auth?.kind === "replace-secret" || input.auth?.kind === "connection") && input.expected_version !== (previous?.version ?? 0)) {
      throw agentErrors.mcp_refused("MCP configuration changed before credential binding", { key: "workbench.agent-host.error.service-settings-changed" });
    }
    // [L5] The waits are bounded only by the JS 32-bit timer (Decision 70); no single-user CAS refusal.
    if (typeof input.enabled !== "boolean" || !validMcpWait(input.connect_timeout_ms) || !validMcpWait(input.idle_timeout_ms)) throw agentErrors.mcp_refused("Invalid MCP enabled flag or timeout", { key: "workbench.agent-host.error.service-timeout" });
    const { saved, discard, assertCurrent } = await savedConfiguration(owner, id, input, previous?.saved, options, control);
    const commitControl = { beforeEffect: control.beforeEffect, assertCurrent: () => { control.assertCurrent(); requireSynchronous(assertCurrent?.()); } };
    // Changing configuration first closes the old transport; a failed save never implies it is still connected.
    try {
      await close(id, commitControl);
      const committed = await options.withStorageGuard(sdkDispatchControl(commitControl), () => saveConfiguration(state.runtime, id, previous?.version ?? 0, { ...saved }));
      return view(saved, committed.version);
    } catch (error) { await discard?.(); throw error; }
  });
}

async function controlMcpServer(
  state: McpState,
  options: McpLibraryOptions,
  busy: ReadonlyMap<string, { action: string; abort: AbortController }>,
  locked: OperationLock,
  close: (id: string, control?: ReviewDecisionControl) => Promise<void>,
  discard: (record: Held) => Promise<void>,
  refreshSelectedUnderLock: (record: Held, connectionId: string, abort: AbortController, dispatch: McpControl) => Promise<(() => void) | undefined>,
  owner: AgentSkillOwner,
  id: string,
  action: "connect" | "disconnect" | "refresh" | "cancel" | "remove",
  callOptions?: AgentMcpOperationControl,
): Promise<void> {
  if (action === "cancel") {
    const control = operationControl(callOptions);
    await state.held(owner, id);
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
      const record = await state.held(owner, id);
      await dispatch.beforeEffect();
      dispatch.assertCurrent();
      const connectionId = mcpConnectionId({ server: id, configuration_version: record.version });
      if (action === "connect") await connectConfiguration(state, record, connectionId, abort, dispatch);
      else if (action === "refresh") {
        if (!record.saved.enabled) throw agentErrors.mcp_refused("MCP server is disabled", { key: "workbench.agent-host.error.service-disabled" });
        assertCurrent = await refreshSelectedUnderLock(record, connectionId, abort, dispatch);
        await state.assertDirectory(record.saved);
        const conn = findConnection(state.runtime, connectionId);
        const transport = state.transports.get(connectionId);
        if (conn?.health !== "connected" || !transport) throw agentErrors.mcp_refused("MCP connection is closed", { key: "workbench.agent-host.error.service-disconnected" });
        await options.withDispatchGuard({ ...sdkDispatchControl(dispatch), mcp: { maintenance: transport } }, () => state.runtime.refreshMcp({ ref: conn.ref, signal: abort.signal }));
        await dispatch.beforeEffect(); await state.assertDirectory(record.saved);
        dispatch.assertCurrent();
        state.runtime.adoptMcpTools(conn.ref);
      } else if (action === "disconnect") await close(id, dispatch);
      else if (action === "remove") {
        await close(id, dispatch);
        await options.withStorageGuard(sdkDispatchControl(dispatch), () => discard(record));
      } else throw agentErrors.mcp_refused("Unsupported MCP control action", { key: "common.error.invalid" });
    } finally { callOptions?.signal?.removeEventListener("abort", cancelled); }
  });
}

/** Configuration belongs to the project; connection, tools and effects belong to SDK. */
export function createPrologueMcpLibrary(runtime: Runtime, options: McpLibraryOptions) {
  const linked: McpState["linked"] = new Map();
  const transports = new Map<string, McpTransport>();
  const invalidated = new Set<string>();
  const busy = new Map<string, { action: string; abort: AbortController }>();
  const serverFailures = new Map<string, McpFailure>();
  const held = (owner: AgentSkillOwner, id: string) => heldConfiguration(runtime, owner, id);
  const view = (saved: Saved, version: number) => serverView(runtime, saved, version, transports, busy, serverFailures);
  const close = (id: string, control?: ReviewDecisionControl) => closeConnections({ runtime, transports, withDispatchGuard: options.withDispatchGuard }, id, control);
  /** What its program kept goes first, then the configuration: a folder that would not go leaves the server listed, to be removed again. */
  const discard = async ({ saved, version }: Held) => {
    await options.programFolders?.forget(programFolderName(saved.id));
    await saveConfiguration(runtime, saved.id, version, { ...saved, enabled: false, removed: true });
  };
  const resolveHost = (saved: Saved, control?: McpControl) => resolveHostCredential(options, saved, control);
  const locked = createMcpOperationLock(busy, serverFailures);
  const { assertDirectory, holdDirectory } = createMcpDirectoryGuards(options);
  const { unsubscribe, refreshSelectedUnderLock, refreshSelected } = createMcpCredentialRefresh(
    linked, invalidated, options, resolveHost, close, serverFailures, () => state, (owner, id, callOptions) => library.control(owner, id, "connect", callOptions),
  );
  const state: McpState = {
    permissions: options.permissions, runtime, transports, linked, invalidated, held, assertDirectory, holdDirectory,
    resolveHost, withDispatchGuard: options.withDispatchGuard, programFolders: options.programFolders, requestGuard: options.requestGuard, refreshSelected,
  };
  const prepare = createMcpReconnectPreparer(state, (owner, serverId, sharedControl) => library.control(owner, serverId, "connect", sharedControl));
  const library: AgentMcpLibrary = {
    catalog: () => listMcpConfigurations(runtime, view),
    async list(owner) { return (await library.catalog!()).filter(entry => sameOwner(entry.owner, owner)).map(entry => entry.server); },
    save: (owner, input, callOptions) => saveMcpServer(state, options, view, close, locked, owner, input, callOptions),
    control: (owner, id, action, callOptions) => controlMcpServer(state, options, busy, locked, close, discard, refreshSelectedUnderLock, owner, id, action, callOptions),
    validateSources: (owner, selected) => validateMcpSources(state, owner, selected),
    async tools(owner) { return connectedTools(state, owner, await library.list(owner)); },
    live(ref) {
      const conn = findConnection(runtime, mcpConnectionId(ref))
        ?? runtime.mcp.list().find(item => item.id.startsWith(`${ref.server}@`) && item.health === "connected");
      return conn?.health === "connected" && runtime.mcp.snapshotOf(conn.ref).tools.some(tool => tool.name === ref.tool);
    },
    call: (...args) => callMcpTool(state, library, prepare, ...args),
    validate: (owner, selected, control) => validateMcpTools(state, owner, selected, control),
  };
  return Object.assign(library, {
    holdTransport: (owner: AgentSkillOwner, ref: AgentMcpSourceRef) => holdMcpTransport(state, owner, ref),
    holdTool: (owner: AgentSkillOwner, ref: AgentMcpToolRef, args: Readonly<Record<string, unknown>>) => holdMcpTool(state, owner, ref, args),
    async removeProject(projectId: string) {
      for (const { owner, server } of await listMcpConfigurations(runtime, view)) {
        if (owner.project_id !== projectId) continue;
        await close(server.id);
        await discard(await held(owner, server.id));
      }
    },
    async dispose() {
      unsubscribe?.();
      await Promise.all([...new Set([...transports.values()].map(transport => transport.source))].map(id => close(id)));
      linked.clear();
    },
  });
}

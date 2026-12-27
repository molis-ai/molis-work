import { createHash } from "node:crypto";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { CallToolResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { type ActionCallContext, ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { McpWaits } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { type CallPrincipal, capability, mcpActionReference, type PermissionRevokedEvent, permissionSubjectOf, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { McpClientError } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, connectorMcpProviderId, EXTERNAL_MCP_PERMISSION } from "./connector-permissions.js";
import {
  inspectMcpSession, localMcpConnectionState, localMcpFailure, MCP_MESSAGE_MAX_CHARS, type McpInspection, mcpResult, openLocalMcpSession,
  trackMcpDispatch, UnusableMcpResult,
} from "./mcp-local.js";
import {
  completeMcpAuthorizationImpl, type ConnectWait, connectWait, createMcpOAuthSession, listingChanged, type McpSessionEnv,
  openDeclaredProgram, openRemoteMcp, refreshRemoteMcp, startMcpConnectionImpl, type StartMcpConnectionInput, useMcpSession,
} from "./mcp-oauth-session.js";
import {
  activeMcpOperation, createMcpConnectionPool, type McpConnectionBinding, mcpCredentialBridge, type McpIdleRelease,
  type McpOperationAuthority, type McpRequestOptions, type McpServerConfiguration, type McpSessionOwner, type McpSessionView,
  mcpWithdrawalOf, type OpenedMcpConnection, type PooledMcpConnection, resolveMcpServer, type StoredMcpConfiguration,
} from "./mcp-pool.js";
import type { StdioMcpLaunch } from "./stdio-mcp-launch.js";
import {
  connectorProtocolSecrets, createSerializedQueue, mcpInputFingerprint, withConnectorConnections, withConnectorRequest,
} from "./store-lifecycle.js";

export type { StartMcpConnectionInput } from "./mcp-oauth-session.js";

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

interface McpHostEnv extends McpSessionEnv {
  readonly options: ConnectorMcpHostOptions;
  readonly pool: ReturnType<typeof createMcpConnectionPool>;
  readonly active: (home: string, id: string) => ReturnType<typeof activeMcpOperation>;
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

function refusalNow(check: () => void): ActionError | undefined {
  try { check(); return undefined; }
  catch (error) { return error instanceof ActionError ? error : undefined; }
}

function keepsConnection(error: unknown): boolean {
  if (error instanceof McpClientError) return error.jsonrpc_code !== undefined;
  return error instanceof UnusableMcpResult || error instanceof ActionError && error.code.startsWith("actions.");
}

// ---------------------------------------------------------------------------
// Pooled MCP connection opening & JSON-RPC execution
// ---------------------------------------------------------------------------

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

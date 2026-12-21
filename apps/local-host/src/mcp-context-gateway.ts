import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { isRuntimeContextMcpTool } from "@molis-ai/molis-work-app-mcp";
import { ActionError, bindActionClient, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RuntimeProjectApplicationApi, RuntimeProjectConnectionState } from "@molis-ai/molis-work-contracts/platform/app-host";
import { withCallId } from "@molis-ai/molis-work-kernel";
import { actionGatewayHomeId } from "./action-gateway.js";
import { closedRecord, readContextMetadata, readProtocolContext, type ContextCacheUpdate } from "./mcp-context-envelope.js";
import { localMcpContextTools, lookupContextTool } from "./mcp-context-tools.js";
import { requireMcpRuntimeContextHost } from "./mcp-authority.js";
import { runtimeConnectionIdentity } from "./mcp-event-identity.js";
import { authorizeMcpActions } from "./mcp-action-client.js";
import { assertMcpStartInput } from "./mcp-start-preflight.js";
import { RuntimeProjectConnection } from "./runtime-project-connection.js";
import { createRuntimePanelSessionLinker } from "./runtime-panel-session.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { requestAbortSignal, sendLocalGatewayJson as sendLocalWebJson, writeLocalJson } from "./web-http.js";
import { homeHostUrl } from "./host-endpoint.js";
import { gatewayActionErrorResponse, type GatewayActionErrorOptions } from "@molis-ai/molis-work-host-base";
import { lastUsedLocale } from "./ui-locale-memory.js";

export interface ContextGatewayOwner {
  home: string; host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects; withCatalog: LocalWebCatalogRunner; deletion: ProjectDeletionPorts;
}

/** The gateway's `context.*`, reached after the existing Home token, Origin and one-time-key gate. No catalog opens during describe or validation. */
export async function serveRuntimeContext(request: IncomingMessage, response: ServerResponse, rawBody: Record<string, unknown>, owner: ContextGatewayOwner): Promise<void> {
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "The Runtime context connection was closed", { text_key: "common.error.cancelled" }));
  const instance = owner.host.instanceId;
  let cache: ContextCacheUpdate = { kind: "none" };
  const check = () => {
    disconnected.signal.throwIfAborted();
    if (owner.host.instanceId !== instance || owner.host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "The original resident service has closed", { text_key: "common.error.unavailable" });
  };
  try {
    const body = closedRecord(rawBody, ["operation", "home_id", "instance_id", "metadata", "protocol", "tool", "call_id"]);
    if (body.home_id !== actionGatewayHomeId(owner.home)) throw new ActionError("actions.home_mismatch", "The connected resident service belongs to another Home", { text_key: "common.error.forbidden" });
    check();
    if (body.operation === "context.describe") {
      if (Object.keys(body).some(key => !["operation", "home_id"].includes(key))) throw new ActionError("actions.input_invalid", "Invalid context discovery arguments", { text_key: "common.error.invalid" });
      sendLocalWebJson(response, 200, { instance_id: instance }); return;
    }
    if (typeof body.operation !== "string" || !["context.tool", "context.restore", "context.alias"].includes(body.operation) || !isUuid(body.call_id)) throw new ActionError("actions.input_invalid", "Invalid context operation", { text_key: "common.error.invalid" });
    if (body.instance_id !== instance) throw new ActionError("actions.host_replaced", "Resident service restarted", { text_key: "workbench.mcp-access.error.rediscover" });
    const host = readContextMetadata(body.metadata, owner.home), protocol = readProtocolContext(body.protocol);
    // Identity is derived before any owner storage is opened, never read from a tool argument.
    runtimeConnectionIdentity(requireMcpRuntimeContextHost({ runtimeContextHost: host }, protocol), protocol);
    await withCallId(body.call_id, async () => {
      let invokedErrorOptions: GatewayActionErrorOptions | undefined;
      try {
        const result = await executeContext(owner, body, host, protocol, disconnected.signal, check, update => { cache = update; }, options => { invokedErrorOptions = options; });
        check();
        sendLocalWebJson(response, 200, { instance_id: instance, result, cache });
      } catch (error) {
        const failed = gatewayActionErrorResponse(error, lastUsedLocale(owner.home), invokedErrorOptions);
        if (!response.destroyed) writeLocalJson(response, failed.status, { ...failed.body, instance_id: instance, cache });
      }
    });
  } catch (error) {
    const failed = gatewayActionErrorResponse(error, lastUsedLocale(owner.home));
    if (!response.destroyed) writeLocalJson(response, failed.status, { ...failed.body, instance_id: instance, cache });
  } finally { disconnected.dispose(); }
}

async function executeContext(owner: ContextGatewayOwner, body: Record<string, unknown>,
  host: ReturnType<typeof readContextMetadata>, protocol: ReturnType<typeof readProtocolContext>, signal: AbortSignal,
  check: () => void, update: (cache: ContextCacheUpdate) => void,
  setErrorOptions: (options: GatewayActionErrorOptions | undefined) => void): Promise<string | null> {
  const withCatalog: LocalWebCatalogRunner = (options, operation) => owner.withCatalog(options, catalog => { check(); return operation(catalog); });
  const link = createRuntimePanelSessionLinker({ withCatalog: (homeDirectory, operation) => withCatalog({ homeDirectory }, catalog => operation({
    aliasTerminalSession: async input => { check(); await catalog.commit(() => { check(); catalog.terminalPanels.aliasSession(input); }); },
  })), isMissingPanel: error => error instanceof ActionError && error.code === "actions.missing" });
  let linking: Promise<void> | undefined;
  const alias = () => linking ??= link(host, protocol.runtimeSessionId);
  if (body.operation === "context.alias") {
    if (body.tool !== undefined) throw new ActionError("actions.input_invalid", "A panel alias cannot carry tool arguments", { text_key: "common.error.invalid" });
    await alias();
    return null;
  }
  const state = new RuntimeProjectConnection(), connection = recordedConnection(state, update);
  const requiredHost = () => requireMcpRuntimeContextHost({ runtimeContextHost: host }, protocol);
  if (body.operation === "context.restore") {
    if (body.tool !== undefined) throw new ActionError("actions.input_invalid", "A connection restore cannot carry tool arguments", { text_key: "common.error.invalid" });
    const effective = requiredHost();
    const resolution = await withCatalog({ homeDirectory: owner.home }, catalog => catalog.resolveRuntimeContext(effective.runtimeContext));
    if (resolution.status === "bound" && resolution.connection) connection.accept({ projectId: resolution.connection.project_id,
      databasePath: resolution.connection.database_path, webBaseUrl: effective.webBaseUrl ?? homeHostUrl(owner.home) }, effective.runtimeContext);
    return null;
  }
  const tool = closedRecord(body.tool, ["name", "arguments"]);
  if (typeof tool.name !== "string" || !isRuntimeContextMcpTool(tool.name)) throw new ActionError("actions.input_invalid", "Only existing Runtime connection tools are accepted here", { text_key: "common.error.invalid" });
  if (!tool.arguments || typeof tool.arguments !== "object" || Array.isArray(tool.arguments)) throw new ActionError("actions.input_invalid", "Connection tool arguments must be an object", { text_key: "common.error.invalid" });
  assertMcpStartInput("runtime", tool.name, tool.arguments as Record<string, unknown>);
  const { client_id: clientId, runtime_session_id: sessionId } = runtimeConnectionIdentity(requiredHost(), protocol);
  const callerIn = (projectId: string | null): ActionCallContext => ({ actor_id: clientId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId },
    project_id: projectId, permissions: [], signal, ...(sessionId ? { runtime_session_id: sessionId } : {}) });
  const deletion = new ProjectDeletionService(withCatalog, { isPanelAlive: panel => { check(); return owner.deletion.isPanelAlive(panel); },
    releaseProject: async database => { check(); await owner.deletion.releaseProject(database); check(); } });
  const tools = localMcpContextTools(owner.host, { catalogs: { withCatalog: async (homeDirectory, operation) => {
    // The original factory refuses tool-supplied identity before it requests this scope. A rejected actor cannot write an alias first.
    await alias(); return withCatalog({ homeDirectory }, catalog => operation(guardedContextCatalog(catalog, check)));
  } },
    connection, requireHost: requiredHost,
    // MCP has no dialog to ask: the files in the default location stay where they are, whatever the request carries (SSC-23).
    deleteProject: async (input, runtimeHost, context) => { await alias(); return deletion.deleteProject(owner.home, { ...input, actor_id: runtimeConnectionIdentity(runtimeHost, context).actor_id, output_files: "keep" }); },
    contextSignal: () => signal,
    contextActions: async () => {
      check();
      const reference = state.connection ? molisWorkHostProjectReference(state.connection) : undefined;
      const { service, context } = await authorizeMcpActions(owner.host, callerIn(reference?.project_id ?? null), reference, check, check, check);
      await service.discover(context); check();
      const guarded = {
        discover: (caller: ActionCallContext) => service.discover(caller),
        discoverOne: (caller: ActionCallContext, ref: ActionReference) => service.discoverOne(caller, ref),
        invoke: async (caller: ActionCallContext, ref: ActionReference, input: unknown) => {
          const target = owner.host.inspectOneActionMetadata(caller, ref, reference);
          setErrorOptions(target && target.provider.kind !== "system" ? { pluginTextPrefix: target.provider.text_prefix ?? null } : undefined);
          const result = await service.invoke(caller, ref, input);
          setErrorOptions(undefined);
          return result;
        },
      };
      return bindActionClient(guarded, () => context);
    },
  });
  const handler = lookupContextTool(tools, tool.name);
  if (!handler) throw new ActionError("actions.input_invalid", "No handler is registered for this connection tool", { text_key: "common.error.invalid" });
  return handler(tool.arguments as Record<string, unknown>, protocol);
}

function guardedContextCatalog(catalog: Parameters<Parameters<LocalWebCatalogRunner>[1]>[0], check: () => void): RuntimeProjectApplicationApi {
  return {
    resolveRuntimeContext: (...input) => { check(); return catalog.resolveRuntimeContext(...input); },
    listProjects: () => { check(); return catalog.listProjects(); },
    listPartitions: () => {
      check();
      return catalog.listPartitions();
    },
    bindRuntimeContext: (...input) => { check(); return catalog.bindRuntimeContext(...input); },
    unbindRuntimeContext: input => { check(); return catalog.unbindRuntimeContext(input); },
    rejectRuntimeContextSuggestion: input => { check(); return catalog.rejectRuntimeContextSuggestion(input); },
    createProjectAndBindRuntimeContext: input => { check(); return catalog.createProjectAndBindRuntimeContext(input, check); },
  };
}

function recordedConnection(state: RuntimeProjectConnection, update: (cache: ContextCacheUpdate) => void): RuntimeProjectConnectionState {
  return {
    get connection() { return state.connection; }, set connection(value) { state.connection = value; },
    get explicit() { return state.explicit; }, observe: context => state.observe(context),
    clear: (clearRefresh = true) => { state.clear(clearRefresh); update({ kind: "clear", clearRefresh }); },
    accept: (connection, context) => { state.accept(connection, context); update({ kind: "accept", connection }); },
  };
}

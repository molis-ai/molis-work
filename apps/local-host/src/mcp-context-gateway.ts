import { realpathSync } from "node:fs";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { createMcpContextPresenter, createMcpRuntimeContextHandlers, isRuntimeContextMcpTool, type McpResumeSection, type McpRuntimeContextPorts, type McpToolCallContext } from "@molis-ai/molis-work-app-mcp";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { ActionError, bindActionClient, isResumeSummaryAction, type ActionCallContext, type ActionReference, type ActionView, type BoundActionClient, type ResumeSummary, type ResumeSummaryInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost, RuntimeProjectApplicationApi, RuntimeProjectConnectionState } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { gatewayActionErrorResponse, readWorkbenchText, type GatewayActionErrorOptions } from "@molis-ai/molis-work-host-base";
import { currentCallId, markCallRecorded, newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { actionErrorFromResponse, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { recordedCallIdField } from "./native-plugin-http.js";
import { homeHostUrl } from "./host-endpoint.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { authorizeMcpActions, requirePersonalConfirmation } from "./mcp-action-client.js";
import { assertMcpStartInput, projectWorkspaceContext, requireMcpRuntimeContextHost, runtimeConnectionIdentity, workspaceContextReader } from "./mcp-authority.js";
import { authenticateMcpClientProof, createMcpClientProof } from "./mcp-client-credentials.js";
import { createPresentationError, mcpFailureWords } from "./mcp-request-lifetime.js";
import { lastUsedLocale, resolveConfiguredHome } from "./product-home.js";
import { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
import { modelUncertainDelivery, postToResidentHost, residentHostOrigin } from "./resident-host-request.js";
import { createRuntimePanelSessionLinker, RuntimeProjectConnection } from "./runtime-context.js";
import { visibleProjects } from "./team-project-scope.js";
import { requestAbortSignal, sendLocalGatewayJson as sendLocalWebJson, writeLocalJson } from "./web-http.js";
import { recordMcpProjectDeletionCall, type LocalWebCatalogRunner } from "./web-project-settings.js";

export type ContextCacheUpdate = { kind: "none" } | { kind: "clear"; clearRefresh: boolean }
  | { kind: "deleted"; deleted_project_id: string }
  | { kind: "accept"; connection: MolisWorkRuntimeConnection | null };
export type RuntimeHostMetadata = Omit<MolisWorkRuntimeContextHost, "homeDirectory">;

const invalidEnvelope = () => new ActionError("actions.input_invalid", "Invalid Runtime context transport arguments", { text_key: "common.error.invalid" });
const optionalText = (value: unknown): value is string | null | undefined => value === undefined || value === null || nonEmptyText(value);
const nonEmptyText = (value: unknown): value is string => typeof value === "string" && value.length <= 4096 && Boolean(value.trim());

export function closedRecord(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some(key => !fields.includes(key))) throw invalidEnvelope();
  return value as Record<string, unknown>;
}

/** Only host/protocol metadata crosses this envelope; tool arguments stay in their own object. */
export function runtimeHostMetadata(host: MolisWorkRuntimeContextHost): RuntimeHostMetadata {
  const { homeDirectory: _home, ...metadata } = host;
  return structuredClone(metadata);
}

export function readContextMetadata(value: unknown, homeDirectory: string): MolisWorkRuntimeContextHost {
  const host = closedRecord(value, ["runtimeContext", "webBaseUrl", "molisWorkSessionId", "nativeRuntimeSessionId", "hostWorkContextId", "panelId"]);
  const context = closedRecord(host.runtimeContext, ["runtime_id", "stable_work_context_id", "host_declares_stable", "workspace"]);
  if (!nonEmptyText(context.runtime_id) || !(context.stable_work_context_id === null || nonEmptyText(context.stable_work_context_id))
    || typeof context.host_declares_stable !== "boolean") throw invalidEnvelope();
  let workspace: MolisWorkRuntimeContextHost["runtimeContext"]["workspace"];
  if (context.workspace !== undefined && context.workspace !== null) {
    const supplied = closedRecord(context.workspace, ["canonical_path", "realpath_verified"]);
    if (!nonEmptyText(supplied.canonical_path) || !isAbsolute(supplied.canonical_path) || typeof supplied.realpath_verified !== "boolean") throw invalidEnvelope();
    if (supplied.realpath_verified) {
      try { if (realpathSync(supplied.canonical_path) !== supplied.canonical_path) throw invalidEnvelope(); }
      catch { throw invalidEnvelope(); }
    }
    workspace = { canonical_path: supplied.canonical_path, realpath_verified: supplied.realpath_verified };
  }
  for (const key of ["webBaseUrl", "molisWorkSessionId", "nativeRuntimeSessionId", "hostWorkContextId", "panelId"]) if (!optionalText(host[key])) throw invalidEnvelope();
  return {
    homeDirectory,
    runtimeContext: { runtime_id: context.runtime_id, stable_work_context_id: context.stable_work_context_id, host_declares_stable: context.host_declares_stable, ...(workspace ? { workspace } : {}) },
    ...(host.webBaseUrl ? { webBaseUrl: host.webBaseUrl as string } : {}),
    molisWorkSessionId: host.molisWorkSessionId as string | null | undefined,
    nativeRuntimeSessionId: host.nativeRuntimeSessionId as string | null | undefined,
    hostWorkContextId: host.hostWorkContextId as string | null | undefined,
    panelId: host.panelId as string | null | undefined,
  };
}

export function readProtocolContext(value: unknown): McpToolCallContext {
  const context = closedRecord(value, ["runtimeSessionId", "runtimeSessionIdSource"]);
  if (!(context.runtimeSessionId === null || nonEmptyText(context.runtimeSessionId))) throw invalidEnvelope();
  switch (context.runtimeSessionIdSource) {
    case null: case "threadId": case "sessionId": case "molis-work/sessionId":
      return { runtimeSessionId: context.runtimeSessionId, runtimeSessionIdSource: context.runtimeSessionIdSource };
    default: throw invalidEnvelope();
  }
}

/** The getter cannot expose mutable authority that bypasses the transport's subject-change cancellation. */
export function frozenRuntimeHost(value: MolisWorkRuntimeContextHost): MolisWorkRuntimeContextHost {
  const host = structuredClone(value);
  if (host.runtimeContext.workspace) Object.freeze(host.runtimeContext.workspace);
  Object.freeze(host.runtimeContext);
  return Object.freeze(host);
}

/** One explicitly pinned request. An unavailable or ambiguous resident never causes a local catalog fallback. */
export async function forwardMcpContext(options: {
  url: string; controlToken?: string; credentialHomeDirectory?: string; host: MolisWorkRuntimeContextHost; context: McpToolCallContext; signal: AbortSignal;
  operation: "tool" | "restore" | "alias"; tool?: { name: string; arguments: Record<string, unknown> };
  checkCurrent(): void; updateCache(update: ContextCacheUpdate): void;
}): Promise<string | null> {
  const home = options.host.homeDirectory;
  if (!home) throw new ActionError("actions.home_required", "Missing Home for context forwarding", { text_key: "common.error.invalid" });
  const origin = residentHostOrigin(options.url), homeId = actionGatewayHomeId(home);
  const metadata = runtimeHostMetadata(options.host), protocol = structuredClone(options.context);
  const tool = options.tool ? structuredClone(options.tool) : undefined;
  const callId = currentCallId() ?? newCallId(), { client_id: clientId } = runtimeConnectionIdentity(options.host, options.context);
  const request = async (body: Record<string, unknown>) => {
    options.checkCurrent(); options.signal.throwIfAborted();
    const answer = await postToResidentHost({
      origin, homeDirectory: home, controlToken: options.controlToken, homeId, path: ACTION_GATEWAY_PATH,
      clientProof: createMcpClientProof(options.credentialHomeDirectory ?? home, clientId, home, typeof body.instance_id === "string" ? body.instance_id : null),
      signal: options.signal, uncertain: modelUncertainDelivery("Resolve the current connection again and check the original request's result; it is not resent automatically."),
      body: { ...body, home_id: homeId },
    });
    options.checkCurrent(); options.signal.throwIfAborted();
    if (!answer) throw new ActionError("actions.service_unavailable", "Resident service not connected", { text_key: "common.error.unavailable" });
    return answer;
  };
  const description = await request({ operation: "context.describe" });
  if (!description.ok) throw actionErrorFromResponse(description.status, description.body);
  const instance = description.body.instance_id;
  if (typeof instance !== "string" || !instance) throw new ActionError("actions.transport_invalid", "Invalid response from the resident context service", { text_key: "common.error.invalid" });
  const answer = await request({ operation: `context.${options.operation}`, instance_id: instance, metadata, protocol, call_id: callId, ...(tool ? { tool } : {}) });
  if (answer.body.instance_id !== instance) {
    if (!answer.ok && answer.body.instance_id === undefined) throw actionErrorFromResponse(answer.status, answer.body);
    throw new ActionError("actions.host_replaced", "Resident service replaced", { text_key: "workbench.mcp-access.error.rediscover" });
  }
  if (answer.body.call_id === callId && currentCallId() === callId) markCallRecorded();
  if (answer.body.cache !== undefined) options.updateCache(readCache(answer.body.cache));
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  const result = answer.body.result;
  if (!(typeof result === "string" || result === null)) throw new ActionError("actions.transport_invalid", "Invalid resident context result", { text_key: "common.error.invalid" });
  return result;
}

function readCache(value: unknown): ContextCacheUpdate {
  const cache = closedRecord(value, ["kind", "connection", "clearRefresh", "deleted_project_id"]);
  if (cache.kind === "deleted" && nonEmptyText(cache.deleted_project_id)) {
    return { kind: "deleted", deleted_project_id: cache.deleted_project_id };
  }
  if (cache.kind === "none") return { kind: "none" };
  if (cache.kind === "clear" && typeof cache.clearRefresh === "boolean") return { kind: "clear", clearRefresh: cache.clearRefresh };
  if (cache.kind === "accept") {
    if (cache.connection === null) return { kind: "accept", connection: null };
    const connection = closedRecord(cache.connection, ["projectId", "databasePath", "webBaseUrl"]);
    if (typeof connection.projectId === "string" && typeof connection.databasePath === "string" && typeof connection.webBaseUrl === "string") {
      return { kind: "accept", connection: { projectId: connection.projectId, databasePath: connection.databasePath, webBaseUrl: connection.webBaseUrl } };
    }
  }
  throw new ActionError("actions.transport_invalid", "Invalid resident context connection state", { text_key: "common.error.invalid" });
}

/** Both embedded and resident MCP use the same conversions and catalog scope. */
export function localMcpContextTools(host: Pick<HostAuthorizationAccess, "permissions">, ports: Omit<McpRuntimeContextPorts, "createError" | "presentResolution" | "authorizeBinding" | "actorFor"> & {
  contextSignal(): AbortSignal;
  contextActions(context: McpToolCallContext): Promise<BoundActionClient>;
}) {
  return createMcpRuntimeContextHandlers({
    ...ports,
    createError: createPresentationError,
    readText: (key, runtime) => readWorkbenchText(key, lastUsedLocale(runtime.homeDirectory ?? resolveConfiguredHome())),
    actorFor: (runtime, call) => runtimeConnectionIdentity(runtime, call).actor_id,
    authorizeBinding(projectId, runtime, call) {
      const identity = runtimeConnectionIdentity(runtime, call);
      requirePersonalConfirmation(host, {
        actor_id: identity.client_id, project_id: projectId, audience: "mcp", permissions: [],
        principal: { kind: "mcp_client", client_id: identity.client_id }, ...(identity.runtime_session_id ? { runtime_session_id: identity.runtime_session_id } : {}),
      });
    },
    presentResolution(resolution, runtime, call) {
      const locale = lastUsedLocale(runtime.homeDirectory ?? resolveConfiguredHome());
      const words = (error: unknown) => mcpFailureWords(error, locale);
      let actionsPromise: Promise<BoundActionClient> | undefined;
      const actions = () => actionsPromise ??= ports.contextActions(call).catch(error => { actionsPromise = undefined; throw error; });
      const present = createMcpContextPresenter({
        homeHostUrl, connection: ports.connection, createError: createPresentationError, contextSignal: ports.contextSignal, words,
        readGuidance: async () => {
          const guidance = await (await actions()).invoke(pinnedProjectGuidanceRead, {}) as ProjectGuidanceView;
          return { guidance, runtime_prompt_prefix: projectGuidancePrompt(guidance.entries) };
        },
        readResumeSections: async () => readResumeSections(await actions(), words),
      });
      return present(resolution, runtime);
    },
  });
}

export function lookupContextTool(tools: ReturnType<typeof localMcpContextTools>, name: string):
  ((input: Record<string, unknown>, context: McpToolCallContext) => Promise<string>) | undefined {
  return Object.hasOwn(tools, name) ? tools[name as keyof typeof tools] : undefined;
}

async function readResumeSections(actions: BoundActionClient, words: (error: unknown) => string): Promise<McpResumeSection[]> {
  const views = (await actions.discover()).filter(view => view.availability.available && isResumeSummaryAction(view.action));
  return Promise.all(views.map(async (view): Promise<McpResumeSection> => {
    const plugin = { plugin_id: view.provider.plugin_id ?? view.provider.provider_id, plugin: view.provider.title };
    try {
      const summary = await actions.invoke<ResumeSummaryInput, ResumeSummary>({ ...view, provider_id: view.provider.provider_id }, {});
      return { ...plugin, summary };
    } catch (error) {
      if (!(error instanceof ActionError) || ["actions.cancelled", "actions.scope_mismatch", "actions.transport_invalid"].includes(error.code)) throw error;
      return { ...plugin, error: { code: error.code, message: words(error) } };
    }
  }));
}

export interface ContextGatewayOwner {
  home: string; credentialHome: string; host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects & Pick<HostHomeParts, "callLog">; withCatalog: LocalWebCatalogRunner; deletion: ProjectDeletionPorts;
}

/**
 * The gateway's `context.*`, reached after the existing Home token, Origin and one-time-key gate. Like every action, a connection tool is
 * the registered client's own (S-mcp-client-credentials): once its connection is removed it can no longer list, create or bind a project.
 * No catalog opens during describe or validation.
 */
export async function serveRuntimeContext(request: IncomingMessage, response: ServerResponse, rawBody: Record<string, unknown>, owner: ContextGatewayOwner): Promise<void> {
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "The Runtime context connection was closed", { text_key: "common.error.cancelled" }));
  const instance = owner.host.instanceId;
  let cache: ContextCacheUpdate = { kind: "none" };
  let identity: ReturnType<typeof authenticateMcpClientProof> | undefined;
  const check = () => {
    disconnected.signal.throwIfAborted();
    identity?.assertCurrent();
    if (owner.host.instanceId !== instance || owner.host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "The original resident service has closed", { text_key: "common.error.unavailable" });
  };
  try {
    const body = closedRecord(rawBody, ["operation", "home_id", "instance_id", "metadata", "protocol", "tool", "call_id"]);
    if (body.home_id !== actionGatewayHomeId(owner.home)) throw new ActionError("actions.home_mismatch", "The connected resident service belongs to another Home", { text_key: "common.error.forbidden" });
    identity = authenticateMcpClientProof(owner.credentialHome, owner.home, instance, request.headers["x-molis-work-client-proof"], body.operation !== "context.describe");
    check();
    if (body.operation === "context.describe") {
      if (Object.keys(body).some(key => !["operation", "home_id"].includes(key))) throw new ActionError("actions.input_invalid", "Invalid context discovery arguments", { text_key: "common.error.invalid" });
      sendLocalWebJson(response, 200, { instance_id: instance }); return;
    }
    if (typeof body.operation !== "string" || !["context.tool", "context.restore", "context.alias"].includes(body.operation) || !isUuid(body.call_id)) throw new ActionError("actions.input_invalid", "Invalid context operation", { text_key: "common.error.invalid" });
    if (body.instance_id !== instance) throw new ActionError("actions.host_replaced", "Resident service restarted", { text_key: "workbench.mcp-access.error.rediscover" });
    const host = readContextMetadata(body.metadata, owner.home), protocol = readProtocolContext(body.protocol);
    if (runtimeConnectionIdentity(requireMcpRuntimeContextHost({ runtimeContextHost: host }, protocol), protocol).client_id !== identity.clientId) {
      throw new ActionError("actions.scope_mismatch", "Runtime differs from the client the credential names", { text_key: "common.error.forbidden" });
    }
    await withCallId(body.call_id, async () => {
      let invokedErrorOptions: GatewayActionErrorOptions | undefined;
      try {
        const result = await executeContext(owner, body, host, protocol, disconnected.signal, check, update => { cache = update; }, options => { invokedErrorOptions = options; });
        check();
        sendLocalWebJson(response, 200, { instance_id: instance, result, cache, ...recordedCallIdField() });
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
  const link = createRuntimePanelSessionLinker({
    withCatalog: (homeDirectory, operation) => withCatalog({ homeDirectory }, catalog => operation({
      aliasTerminalSession: async input => { check(); await catalog.commit(() => { check(); catalog.terminalPanels.aliasSession(input); }); },
    })),
    isMissingPanel: error => error instanceof ActionError && error.code === "actions.missing",
  });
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
  if (!isRecord(tool.arguments)) throw new ActionError("actions.input_invalid", "Connection tool arguments must be an object", { text_key: "common.error.invalid" });
  assertMcpStartInput("runtime", tool.name, tool.arguments as Record<string, unknown>);
  const { client_id: clientId, runtime_session_id: sessionId } = runtimeConnectionIdentity(requiredHost(), protocol);
  const callerIn = (projectId: string | null): ActionCallContext => ({
    actor_id: clientId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId },
    project_id: projectId, permissions: [], signal,
    ...(projectId ? { context_reader: workspaceContextReader(() => projectWorkspaceContext(withCatalog, owner.home, projectId)) } : {}),
    ...(sessionId ? { runtime_session_id: sessionId } : {}),
  });
  const deletion = new ProjectDeletionService(withCatalog, {
    isPanelAlive: panel => { check(); return owner.deletion.isPanelAlive(panel); },
    releaseProject: async database => { check(); await owner.deletion.releaseProject(database); check(); },
  });
  const tools = localMcpContextTools(owner.host, {
    catalogs: { withCatalog: async (homeDirectory, operation) => {
      await alias(); return withCatalog({ homeDirectory }, catalog => operation(guardedContextCatalog(catalog, check)));
    } },
    connection, requireHost: requiredHost,
    deleteProject: async (input, runtimeHost, context) => {
      await alias();
      const identity = runtimeConnectionIdentity(runtimeHost, context);
      const result = await deletion.deleteProject(owner.home, { ...input, actor_id: identity.actor_id, output_files: "keep" });
      recordMcpProjectDeletionCall(owner.host.callLog, identity.actor_id);
      return result;
    },
    contextSignal: () => signal,
    contextActions: async () => {
      check();
      const reference = state.connection ? molisWorkHostProjectReference(state.connection) : undefined;
      const { service, context } = await authorizeMcpActions(owner.host, callerIn(reference?.project_id ?? null), reference, check, check, check);
      let cached: readonly ActionView[] | undefined = await service.discover(context); check();
      const guarded = {
        discover: (caller: ActionCallContext) => {
          check();
          if (cached && caller === context) { const views = cached; cached = undefined; return Promise.resolve(views); }
          return service.discover(caller);
        },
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
    listProjects: () => { check(); return visibleProjects(catalog.homeDirectory, catalog.listProjects()); },
    listPartitions: () => { check(); return visibleProjects(catalog.homeDirectory, catalog.listPartitions()); },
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
    clear(target, clearRefresh = true) {
      state.clear(target, clearRefresh);
      update("deleted_project_id" in target ? { kind: "deleted", deleted_project_id: target.deleted_project_id } : { kind: "clear", clearRefresh });
    },
    accept: (connection, context) => { state.accept(connection, context); update({ kind: "accept", connection }); },
  };
}

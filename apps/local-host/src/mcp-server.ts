import {
  MCP_SERVER_INFO as SERVER_INFO,
  changesRuntimeConnection, createActionMcpPorts, isRuntimeContextMcpTool, MOLIS_WORK_ACTION_TOOL_PREFIX, molisWorkActionToolName,
  type McpToolCallContext, type McpToolResult, type McpRuntimeContextPorts,
} from "@molis-ai/molis-work-app-mcp";
import { ActionError, bindActionClient, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionClient, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import { LocalActionGatewayClient } from "./action-gateway.js";
import { workspaceRefFor } from "./agent-host-composition.js";
import { localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { homeHostUrl } from "./host-endpoint.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { authorizeMcpActions, refuseUnlistedMcpTool } from "./mcp-action-client.js";
import {
  assembleMcpCatalog, assertMcpProjectConnected, assertMcpStartInput, assertMcpToolAllowed, findAssembledMcpTool,
  isPlatformMcpTool, mcpErrors, mcpResidentUnavailable, projectWorkspaceContext, requireMcpRuntimeContextHost, runtimeConnectionIdentity, runtimeSessionActor, workspaceContextReader,
  type AssembledMcpCatalog,
} from "./mcp-authority.js";
import { McpConnectionGate } from "./mcp-connection-gate.js";
import { forwardMcpContext, frozenRuntimeHost, localMcpContextTools, lookupContextTool, type ContextCacheUpdate } from "./mcp-context-gateway.js";
import { callMcpV1Tool, ensureMcpRequestResident, handleLocalMcpRequest, mcpFailureWords, mcpRequestSignal, mcpResidentManagement } from "./mcp-request-lifetime.js";
import { waitForAttempt, type EnsureMcpResidentHost } from "./mcp-resident-start.js";
import { lastUsedLocale, resolveConfiguredHome } from "./product-home.js";
import { projectActionAvailability } from "./project-plugin-state.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { ProjectDeletionService } from "./project-deletion-service.js";
import { createMolisWorkLocalHost, type MolisWorkLocalHost } from "./project-host.js";
import { connectResidentAccount, modelAccountUncertain, type ResidentAccountConnection } from "./management-action-client.js";
import { createRuntimePanelSessionLinker, runtimeContextHostFromEnvironment, RuntimeProjectConnection } from "./runtime-context.js";
import { ensureSystemAgentService } from "./system-agent-service.js";
import { recordMcpProjectDeletionCall, type LocalWebCatalogRunner } from "./web-project-settings.js";

export type MolisWorkMcpAudience = "runtime" | "management";
export type MolisWorkMcpToolCallContext = McpToolCallContext;
const EMPTY_TOOL_CALL_CONTEXT: MolisWorkMcpToolCallContext = { runtimeSessionId: null, runtimeSessionIdSource: null };

interface ResidentAttempt {
  readonly home: string;
  readonly controller: AbortController;
  readonly promise: Promise<ResidentAccountConnection>;
  waiters: number;
  settled: boolean;
}

interface McpCatalogCache {
  readonly audience: MolisWorkMcpAudience;
  readonly connection: MolisWorkRuntimeConnection | null;
  readonly host: MolisWorkRuntimeContextHost | null;
  readonly catalog: LoadedMcpCatalog;
}

/** A catalog with the resident instance it was read from: a call made from it goes to that instance or is refused. */
type LoadedMcpCatalog = AssembledMcpCatalog & { readonly instanceId?: string; readonly actionServiceError?: ActionError };

/** What a request needs of its session's connection: to change it, to have it restored first, or nothing (listing the projects). */
type ConnectionNeed = "change" | "restored" | "none";

interface McpServerInternals {
  readonly audience: MolisWorkMcpAudience;
  readonly connectionState: RuntimeProjectConnection;
  readonly runtimeConnection: MolisWorkRuntimeConnection | null;
  readonly runtimeContextHost: MolisWorkRuntimeContextHost | null;
  readonly localHost: MolisWorkLocalHost;
  readonly ownsLocalHost: boolean;
  readonly withCatalog: LocalWebCatalogRunner;
  readonly actionServiceUrl?: string;
  readonly ensureResident?: EnsureMcpResidentHost;
  readonly transportLifetime: AbortController;
  readonly contextTools: ReturnType<typeof localMcpContextTools>;
  readonly linkPanelSession: ReturnType<typeof createRuntimePanelSessionLinker>;
  catalogCache?: McpCatalogCache;
  residentAccount?: ResidentAttempt;
  notifyToolsChanged(): void;
  clearResidentAccount(reason?: unknown): void;
  connectedResident(signal: AbortSignal): Promise<ResidentAccountConnection>;
  onConnection<T>(callContext: McpToolCallContext, need: ConnectionNeed, run: () => Promise<T>): Promise<T>;
  forwardContext(operation: "tool" | "restore" | "alias", context: McpToolCallContext, tool?: { name: string; arguments: Record<string, unknown> }): Promise<string | null>;
}

/** Sole outbound MCP process. Host owns project lifetimes and protocol adapters own transport. */
export class LocalMcpServer {
  audience: MolisWorkMcpAudience;
  private readonly connectionState: RuntimeProjectConnection;
  private readonly toolsChangedListeners = new Set<() => void>();
  private residentAccount?: ResidentAttempt;
  private catalogCache?: McpCatalogCache;
  private currentRuntimeHost: MolisWorkRuntimeContextHost | null = null;
  private transportLifetime = new AbortController();
  private readonly connectionGate = new McpConnectionGate();
  private readonly contextTools: ReturnType<typeof localMcpContextTools>;
  private readonly linkPanelSession: ReturnType<typeof createRuntimePanelSessionLinker>;
  private readonly localHost: MolisWorkLocalHost;
  private readonly ownsLocalHost: boolean;
  private readonly withCatalog: LocalWebCatalogRunner;

  get runtimeConnection(): MolisWorkRuntimeConnection | null { return this.connectionState.connection; }
  set runtimeConnection(connection: MolisWorkRuntimeConnection | null) {
    const previous = this.connectionState.connection;
    this.catalogCache = undefined;
    this.connectionState.connection = connection;
    if (previous?.projectId !== connection?.projectId || previous?.databasePath !== connection?.databasePath) this.notifyToolsChanged();
  }

  get runtimeContextHost(): MolisWorkRuntimeContextHost | null { return this.currentRuntimeHost; }
  set runtimeContextHost(value: MolisWorkRuntimeContextHost | null) {
    if (value !== this.currentRuntimeHost) {
      this.clearResidentAccount(mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }));
      this.catalogCache = undefined;
      this.transportLifetime.abort(mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }));
      this.transportLifetime = new AbortController();
      this.currentRuntimeHost = value ? frozenRuntimeHost(value) : null;
    }
  }

  constructor(
    withMolisWorkProjectCatalog: LocalWebCatalogRunner,
    audience?: MolisWorkMcpAudience | null,
    runtimeConnection?: MolisWorkRuntimeConnection | null,
    runtimeContextHost?: MolisWorkRuntimeContextHost | null,
    localHost?: MolisWorkLocalHost,
    private readonly actionServiceUrl?: string,
    private readonly ensureResident?: EnsureMcpResidentHost,
  ) {
    this.audience = audience ?? (readProductEnv("MCP_AUDIENCE") === "management" ? "management" : "runtime");
    this.withCatalog = withMolisWorkProjectCatalog;
    this.connectionState = new RuntimeProjectConnection(runtimeConnection ?? null);
    this.runtimeContextHost = runtimeContextHost ?? (this.runtimeConnection ? null : runtimeContextHostFromEnvironment());
    this.ownsLocalHost = !localHost;
    const home = this.runtimeContextHost?.homeDirectory;
    this.localHost = localHost ?? createMolisWorkLocalHost(this.actionServiceUrl ? {} : {
      homeDirectory: home,
      actionAvailability: home ? projectActionAvailability((settings, op) => this.withCatalog(settings, op), home) : undefined,
      ...(home ? mcpDirectoryPorts(this.withCatalog, home) : {}),
    });
    if (!this.actionServiceUrl && home) {
      this.withCatalog = this.localHost.configurePersonalPlanning(home, this.withCatalog);
      ensureSystemAgentService(this.localHost, home, this.withCatalog);
    }
    this.contextTools = localMcpContextTools(this.localHost, {
      catalogs: { withCatalog: (homeDirectory, op) => this.withCatalog({ homeDirectory }, op) },
      connection: this.connectionState,
      requireHost: context => requireMcpRuntimeContextHost(this, context),
      deleteProject: (request, host, context) => this.deleteProject(request, host, context),
      contextSignal: () => mcpRequestSignal(this.transportLifetime.signal),
      contextActions: async context => {
        const actions = await buildAuthorizedActions(this.internals(), context);
        let cached: readonly ActionView[] | undefined = await actions.service.discover(actions.context);
        const service: ActionClient = {
          discover: caller => {
            if (cached && caller === actions.context) { const views = cached; cached = undefined; return Promise.resolve(views); }
            return actions.service.discover(caller);
          },
          discoverOne: (caller, ref) => actions.service.discoverOne(caller, ref),
          invoke: (caller, ref, input) => actions.service.invoke(caller, ref, input),
        };
        return bindActionClient(service, () => actions.context);
      },
    });
    this.linkPanelSession = createRuntimePanelSessionLinker({
      withCatalog: (homeDirectory, op) => this.withCatalog({ homeDirectory }, catalog => op({
        aliasTerminalSession: async input => { await catalog.commit(() => { catalog.terminalPanels.aliasSession(input); }); },
      })),
      isMissingPanel: error => error instanceof ActionError && error.code === "actions.missing",
    });
  }

  onToolsChanged(listener: () => void): () => void {
    this.toolsChangedListeners.add(listener);
    return () => { this.toolsChangedListeners.delete(listener); };
  }

  private notifyToolsChanged(): void {
    for (const listener of this.toolsChangedListeners) listener();
  }

  private internals(): McpServerInternals {
    const self = this;
    return {
      get audience() { return self.audience; },
      connectionState: self.connectionState,
      get runtimeConnection() { return self.runtimeConnection; },
      get runtimeContextHost() { return self.runtimeContextHost; },
      localHost: self.localHost,
      ownsLocalHost: self.ownsLocalHost,
      withCatalog: self.withCatalog,
      actionServiceUrl: self.actionServiceUrl,
      ensureResident: self.ensureResident,
      get transportLifetime() { return self.transportLifetime; },
      contextTools: self.contextTools,
      linkPanelSession: self.linkPanelSession,
      get catalogCache() { return self.catalogCache; },
      set catalogCache(value) { self.catalogCache = value; },
      get residentAccount() { return self.residentAccount; },
      set residentAccount(value) { self.residentAccount = value; },
      notifyToolsChanged: () => self.notifyToolsChanged(),
      clearResidentAccount: reason => self.clearResidentAccount(reason),
      connectedResident: signal => self.connectedResident(signal),
      onConnection: (ctx, need, run) => self.onConnection(ctx, need, run),
      forwardContext: (op, ctx, tool) => self.forwardContext(op, ctx, tool),
    };
  }

  private async deleteProject(request: Parameters<McpRuntimeContextPorts["deleteProject"]>[0], host: MolisWorkRuntimeContextHost, callContext: McpToolCallContext) {
    const identity = runtimeConnectionIdentity(host, callContext);
    const result = await new ProjectDeletionService(this.withCatalog, { isPanelAlive: () => false, releaseProject: async databasePath => { await this.localHost.closeProject(databasePath); } })
      // MCP has no dialog to ask: the files in the default location stay where they are, whatever the request carries (SSC-23).
      .deleteProject(host.homeDirectory, { ...request, actor_id: identity.actor_id, output_files: "keep" });
    recordMcpProjectDeletionCall(this.localHost.callLog, identity.actor_id);
    return result;
  }

  private clearResidentAccount(reason?: unknown): void {
    const existing = this.residentAccount;
    this.residentAccount = undefined;
    if (existing && !existing.settled) existing.controller.abort(reason);
  }

  private connectedResident(signal: AbortSignal): Promise<ResidentAccountConnection> {
    return coalesceResidentAccount(this.internals(), signal);
  }

  /**
   * Runs one request on the project connection of its session. A tool that changes the connection has it alone; so has a call whose session's
   * connection is not the one held, until it is restored. Everything else shares it.
   */
  private async onConnection<T>(callContext: McpToolCallContext, need: ConnectionNeed, run: () => Promise<T>): Promise<T> {
    const session = need === "restored" && this.audience === "runtime" && !this.connectionState.explicit && this.runtimeContextHost?.homeDirectory
      ? requireMcpRuntimeContextHost(this, callContext).runtimeContext : null;
    const use = await this.connectionGate.enter(() => need === "change" || (session !== null && !this.connectionState.holds(session)), mcpRequestSignal(this.transportLifetime.signal));
    try {
      if (need === "restored" && use.alone) {
        try { await this.restoreBoundSessionConnection(callContext); }
        catch (error) { if (!this.actionServiceUrl || !mcpResidentUnavailable(error)) throw error; }
        use.share();
      }
      return await run();
    } finally { use.leave(); }
  }

  private async restoreBoundSessionConnection(callContext: McpToolCallContext): Promise<void> {
    if (!this.runtimeContextHost?.homeDirectory) return;
    const host = requireMcpRuntimeContextHost(this, callContext);
    if (this.runtimeConnection && this.connectionState.observe(host.runtimeContext) === "current") return;
    if (this.actionServiceUrl) { await this.forwardContext("restore", callContext); return; }
    const resolution = await this.withCatalog({ homeDirectory: host.homeDirectory }, catalog => catalog.resolveRuntimeContext(host.runtimeContext));
    if (resolution.status !== "bound" || !resolution.connection) return;
    this.catalogCache = undefined;
    this.connectionState.accept({
      projectId: resolution.connection.project_id,
      databasePath: resolution.connection.database_path,
      webBaseUrl: host.webBaseUrl ?? homeHostUrl(host.homeDirectory),
    }, host.runtimeContext);
  }

  async callTool(name: string, arguments_: Record<string, unknown>, callContext: MolisWorkMcpToolCallContext = EMPTY_TOOL_CALL_CONTEXT): Promise<string> {
    const result = await dispatchMcpToolResult(this.internals(), name, arguments_, callContext);
    return typeof result === "string" ? result : JSON.stringify(result.structuredContent ?? result.content);
  }

  private async forwardContext(operation: "tool" | "restore" | "alias", context: McpToolCallContext,
    tool?: { name: string; arguments: Record<string, unknown> }): Promise<string | null> {
    const host = this.runtimeContextHost;
    if (!host) throw mcpErrors.context_host_missing("Missing MCP runtime context host (MOLIS_WORK_RUNTIME_ID is not set; connect this tool from Settings -> External AI Tools)", { key: "workbench.mcp-access.error.context-host-missing" });
    const signal = mcpRequestSignal(this.transportLifetime.signal, this.connectionState.signal);
    if (!host.homeDirectory) throw new ActionError("actions.home_required", "MCP auto-start needs an explicit Runtime Home", { text_key: "common.error.invalid" });
    const connected = await this.connectedResident(signal);
    signal.throwIfAborted();
    const cacheContext = requireMcpRuntimeContextHost({ runtimeContextHost: host }, context).runtimeContext;
    const previous = this.runtimeConnection;
    try {
      return await forwardMcpContext({
        url: this.actionServiceUrl!, host: { ...host, homeDirectory: connected.homeDirectory }, controlToken: connected.controlToken, credentialHomeDirectory: host.homeDirectory, context, operation, tool, signal,
        checkCurrent: () => { signal.throwIfAborted(); if (this.runtimeContextHost !== host) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }); },
        updateCache: (update: ContextCacheUpdate) => {
          this.catalogCache = undefined;
          if (update.kind === "clear") this.connectionState.clear(cacheContext, update.clearRefresh);
          else if (update.kind === "deleted") this.connectionState.clear(update);
          else if (update.kind === "accept") this.connectionState.accept(update.connection, cacheContext);
        },
      });
    } finally {
      const current = this.runtimeConnection;
      if (previous?.projectId !== current?.projectId || previous?.databasePath !== current?.databasePath) this.notifyToolsChanged();
    }
  }

  async close(): Promise<void> {
    this.catalogCache = undefined;
    const reason = new ActionError("actions.cancelled", "The MCP entry has closed", { text_key: "common.error.cancelled" });
    this.clearResidentAccount(reason);
    this.transportLifetime.abort(reason);
    if (this.ownsLocalHost) await this.localHost.close();
  }

  async handleMessage(message: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    return handleLocalMcpRequest(message, signal, {
      tools: async context => {
        const state = this.internals();
        const { tools, actionServiceError } = await state.onConnection(context, "restored", () => loadMcpCatalog(state, context));
        return actionServiceError?.code === "mcp.personal_confirmation_pending"
          ? { tools, _meta: { "molis-work/personal-access": { code: actionServiceError.code, message: localizeWebErrorMessage(actionServiceError, "common.error.forbidden", lastUsedLocale(this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome())) } } }
          : { tools };
      },
      callTool: (name, input, context) => dispatchMcpToolResult(this.internals(), name, input, context),
      words: error => mcpFailureWords(error, lastUsedLocale(this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome())),
    });
  }
}

function mcpDirectoryPorts(withCatalog: LocalWebCatalogRunner, homeDirectory: string) {
  const catalog = <T>(operation: (catalog: MolisWorkProjectCatalog) => T) => withCatalog({ homeDirectory }, operation);
  return {
    workspacesFor: (projectId: string) => catalog(item => item.listWorkspaceDirectory(projectId)),
    workspaceFor: (projectId: string) => catalog(item => workspaceRefFor(item, projectId)),
    directoriesFor: (projectId: string) => catalog(item => item.projectDirectories(projectId)),
    prepareDirectory: (projectId: string, workspaceId: string, mode: "read" | "write") => catalog(item => item.prepareWorkspaceDirectory(projectId, workspaceId, mode)),
  };
}

/** Coalesces concurrent resident account connects onto one ref-counted `AbortController` (`S-inflight-dedupe` / `C-09`). */
async function coalesceResidentAccount(state: McpServerInternals, signal: AbortSignal): Promise<ResidentAccountConnection> {
  const home = state.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome();
  await ensureMcpRequestResident(state.ensureResident, home, state.actionServiceUrl!, signal);
  signal.throwIfAborted();
  let attempt = state.residentAccount;
  if (attempt && attempt.home !== home) {
    state.clearResidentAccount(mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }));
    attempt = undefined;
  }
  if (!attempt) {
    const controller = new AbortController();
    const created: ResidentAttempt = {
      home, controller,
      promise: connectResidentAccount(home, state.actionServiceUrl!, modelAccountUncertain, controller.signal),
      waiters: 0, settled: false,
    };
    void created.promise.then(
      () => { created.settled = true; },
      () => { created.settled = true; if (state.residentAccount === created) state.residentAccount = undefined; },
    );
    state.residentAccount = attempt = created;
  }
  attempt.waiters += 1;
  try {
    return await waitForAttempt(attempt.promise, signal);
  } finally {
    attempt.waiters -= 1;
    if (attempt.waiters === 0 && !attempt.settled) {
      attempt.controller.abort(new ActionError("actions.cancelled", "Nobody is waiting for this MCP's resident connection any more", { text_key: "common.error.cancelled" }));
      if (state.residentAccount === attempt) state.residentAccount = undefined;
    }
  }
}

function currentMcpActions(state: McpServerInternals) {
  const connection = state.runtimeConnection;
  const reference = connection ? molisWorkHostProjectReference(connection) : null;
  const clientId = state.runtimeContextHost ? `runtime:${state.runtimeContextHost.runtimeContext.runtime_id}` : "local-mcp";
  const context: ActionCallContext = {
    actor_id: clientId, project_id: reference?.project_id ?? null, audience: "mcp",
    principal: { kind: "mcp_client", client_id: clientId }, permissions: [],
    ...(reference ? { context_reader: workspaceContextReader(() => projectWorkspaceContext(state.withCatalog, state.runtimeContextHost?.homeDirectory, reference.project_id)) } : {}),
  };
  const service = reference ? state.localHost.actionClient(reference) : state.localHost.homeActionClient();
  return { service, context };
}

async function buildAuthorizedActions(
  state: McpServerInternals,
  sessionCall?: McpToolCallContext,
  known?: (name: string) => ActionReference | undefined,
  instanceId?: string,
) {
  const connection = state.runtimeConnection;
  const current = currentMcpActions(state);
  const sessionActor = (call: McpToolCallContext) => runtimeSessionActor(state.runtimeContextHost, call) ?? undefined;
  const auditActor = sessionCall ? sessionActor(sessionCall) : undefined;
  const runtimeSessionId = auditActor?.slice(current.context.actor_id.length + 1);
  if (auditActor) current.context = { ...current.context, audit_actor_id: auditActor, runtime_session_id: runtimeSessionId };
  const signal = mcpRequestSignal(state.connectionState.signal, state.transportLifetime.signal);
  const checkContext = () => {
    signal.throwIfAborted();
    if (state.runtimeConnection !== connection || currentMcpActions(state).context.actor_id !== current.context.actor_id
      || (sessionCall && sessionActor(sessionCall) !== auditActor)) {
      throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
    }
  };
  const home = state.runtimeContextHost?.homeDirectory;
  if (state.actionServiceUrl) {
    if (!home) throw new ActionError("actions.home_required", "A cross-process action needs an explicit Runtime Home", { text_key: "common.error.invalid" });
    const connected = await state.connectedResident(signal);
    checkContext();
    const service = new LocalActionGatewayClient({
      url: state.actionServiceUrl, homeDirectory: connected.homeDirectory, controlToken: connected.controlToken,
      credentialHomeDirectory: home, clientId: current.context.actor_id, projectId: current.context.project_id,
      runtimeSessionId, ...(instanceId ? { instanceId } : {}),
    });
    const context: ActionCallContext = { ...current.context, signal, validate_authority: checkContext };
    return { service, context, ports: createActionMcpPorts({ service, context: () => context, serverInfo: SERVER_INFO, toolName: molisWorkActionToolName, known }) };
  }
  const reference = state.runtimeConnection ? molisWorkHostProjectReference(state.runtimeConnection) : undefined;
  const { context } = await authorizeMcpActions(state.localHost, current.context, reference, checkContext, checkContext, () => {
    if (state.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "The original system service has closed", { text_key: "common.error.unavailable" });
  });
  return { ...current, context, ports: createActionMcpPorts({ service: current.service, context: () => context, serverInfo: SERVER_INFO, toolName: molisWorkActionToolName, known }) };
}

async function loadMcpCatalog(
  state: McpServerInternals,
  callContext: McpToolCallContext,
): Promise<LoadedMcpCatalog> {
  const audience = state.audience, connection = state.runtimeConnection, host = state.runtimeContextHost;
  let discovered: readonly ActionView[];
  let localGrants: ActionCallContext["allowed_actions"];
  let actionServiceError: ActionError | undefined;
  let instanceId: string | undefined;
  try {
    const actions = await buildAuthorizedActions(state, callContext);
    discovered = await actions.service.discover(actions.context);
    instanceId = actions.service instanceof LocalActionGatewayClient ? actions.service.instanceId : undefined;
    localGrants = actions.context.allowed_actions;
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    const personal = connection?.projectId === PERSONAL_SPACE_PROJECT_ID
      && (error.code === "mcp.personal_confirmation_pending" || error.code === "mcp.action_revoked");
    const residentFallback = state.actionServiceUrl && (audience === "management" || mcpResidentUnavailable(error));
    if (!personal && !residentFallback) throw error;
    actionServiceError = error;
    discovered = [];
  }
  const catalog = assembleMcpCatalog({
    audience: state.audience, actions: discovered, actionToolName: molisWorkActionToolName,
    authorized_actions: state.actionServiceUrl ? discovered.map(view => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id })) : localGrants,
  });
  if (actionServiceError) {
    state.catalogCache = undefined;
    const keepManagement = audience === "management" && actionServiceError.code !== "mcp.personal_confirmation_pending";
    const platformAvailable = (name: string) => isRuntimeContextMcpTool(name) || (keepManagement && isPlatformMcpTool(name));
    return {
      ...catalog, actionServiceError,
      tools: catalog.tools.filter(tool => platformAvailable(tool.name)),
      entries: catalog.entries.filter(entry => platformAvailable(entry.definition.name)),
    };
  }
  const loaded = { ...catalog, instanceId };
  state.catalogCache = state.audience === audience && state.runtimeConnection === connection && state.runtimeContextHost === host
    ? { audience, connection, host, catalog: loaded }
    : undefined;
  return loaded;
}

async function dispatchMcpToolResult(
  state: McpServerInternals,
  name: string,
  arguments_: Record<string, unknown>,
  callContext: McpToolCallContext,
): Promise<string | McpToolResult> {
  mcpRequestSignal(state.transportLifetime.signal).throwIfAborted();
  if (state.ensureResident) assertMcpStartInput(state.audience, name, arguments_);
  const need = changesRuntimeConnection(name) ? "change" : isRuntimeContextMcpTool(name) ? "none" : "restored";
  return state.onConnection(callContext, need, () => runMcpTool(state, name, arguments_, callContext));
}

async function runMcpTool(
  state: McpServerInternals,
  name: string,
  arguments_: Record<string, unknown>,
  callContext: McpToolCallContext,
): Promise<string | McpToolResult> {
  if (state.actionServiceUrl && isRuntimeContextMcpTool(name)) {
    assertMcpToolAllowed({ audience: state.audience, connectionState: state.connectionState, runtimeConnection: state.runtimeConnection, runtimeContextHost: state.runtimeContextHost }, name, callContext);
    const result = await state.forwardContext("tool", callContext, { name, arguments: arguments_ });
    if (result === null) throw new ActionError("actions.transport_invalid", "The resident connection tool returned no result", { text_key: "common.error.invalid" });
    return result;
  }
  const managementTool = !!state.ensureResident && state.audience === "management" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name);
  const cached = !managementTool && !isRuntimeContextMcpTool(name) && state.catalogCache
    && state.catalogCache.audience === state.audience
    && state.catalogCache.connection === state.runtimeConnection
    && state.catalogCache.host === state.runtimeContextHost
    ? state.catalogCache : undefined;
  const cachedEntry = cached ? findAssembledMcpTool(cached.catalog, name) : undefined;
  const catalog: LoadedMcpCatalog = managementTool || isRuntimeContextMcpTool(name)
    ? assembleMcpCatalog({ audience: state.audience, actions: [], actionToolName: molisWorkActionToolName })
    : cachedEntry ? cached!.catalog : await loadMcpCatalog(state, callContext);
  if (catalog.actionServiceError && !isRuntimeContextMcpTool(name) && !(state.audience === "management" && isPlatformMcpTool(name))) throw catalog.actionServiceError;
  const connection = state.runtimeConnection;
  const checkTool = async (current: LoadedMcpCatalog, pinned?: ActionReference) => {
    const auth = { audience: state.audience, connectionState: state.connectionState, runtimeConnection: state.runtimeConnection, runtimeContextHost: state.runtimeContextHost };
    if (connection && name.startsWith(MOLIS_WORK_ACTION_TOOL_PREFIX) && (pinned || !findAssembledMcpTool(current, name))) {
      const check = () => {
        if (state.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
        assertMcpProjectConnected(auth, callContext);
      };
      check();
      const actions = await buildAuthorizedActions(state, callContext, undefined, current.instanceId);
      if (actions.service instanceof LocalActionGatewayClient) await actions.service.refuseUnlistedTool(actions.context, name, pinned);
      else await refuseUnlistedMcpTool(state.localHost, actions.context, molisWorkHostProjectReference(connection), name, pinned, check);
      check();
    }
    assertMcpToolAllowed(auth, name, callContext, current);
  };
  await checkTool(catalog);
  if (!managementTool && state.actionServiceUrl && state.runtimeContextHost?.panelId && callContext.runtimeSessionId) await state.forwardContext("alias", callContext);
  else if (!managementTool) await state.linkPanelSession(state.runtimeContextHost, callContext.runtimeSessionId);
  const entry = cachedEntry ?? findAssembledMcpTool(catalog, name);
  if (!entry) throw mcpErrors.tool_unknown("Unknown MCP method", { key: "common.error.not-found" });
  if (entry.source === "action") {
    return invokeAssembledAction(state, name, arguments_, callContext, entry.action, connection, catalog.instanceId, checkTool);
  }
  const contextHandler = lookupContextTool(state.contextTools, name);
  if (contextHandler) {
    state.catalogCache = undefined;
    const previous = state.runtimeConnection;
    try { return await contextHandler(arguments_ ?? {}, callContext); }
    finally {
      const current = state.runtimeConnection;
      if (previous?.projectId !== current?.projectId || previous?.databasePath !== current?.databasePath) state.notifyToolsChanged();
    }
  }
  const resident = state.actionServiceUrl && state.audience === "management" ? await state.connectedResident(mcpRequestSignal(state.transportLifetime.signal)) : undefined;
  const residentHome = resident?.homeDirectory ?? state.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome();
  return callMcpV1Tool({
    localHost: state.localHost, audience: state.audience,
    runtimeConnection: state.audience === "runtime" ? state.runtimeConnection : null,
    ...(state.audience === "management" && (state.ownsLocalHost || state.actionServiceUrl) ? {
      resident: mcpResidentManagement(state.ensureResident, residentHome, state.actionServiceUrl ?? readProductEnv("WEB_URL") ?? homeHostUrl(residentHome), mcpRequestSignal(state.transportLifetime.signal), resident?.controlToken),
    } : {}),
  }, name, arguments_);
}

async function invokeAssembledAction(
  state: McpServerInternals,
  name: string,
  arguments_: Record<string, unknown>,
  callContext: McpToolCallContext,
  listed: AssembledMcpCatalog["entries"][number]["action"],
  connection: MolisWorkRuntimeConnection | null,
  instanceId: string | undefined,
  checkTool: (current: LoadedMcpCatalog, pinned?: ActionReference) => Promise<void>,
): Promise<string | McpToolResult> {
  if (state.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
  const runtimeCall = state.runtimeContextHost ? callContext : undefined;
  const actions = await buildAuthorizedActions(state, runtimeCall, wanted => wanted === name && listed
    ? { capability_id: listed.capability_id, provider_id: listed.provider.provider_id } : undefined, instanceId);
  try {
    return await actions.ports.callTool(name, arguments_, callContext);
  } catch (error) {
    if (error instanceof ActionError && (error.code === "actions.host_replaced" || error.code === "actions.provider_changed")) {
      state.catalogCache = undefined;
      throw error;
    }
    if (error instanceof ActionError && error.code === "actions.mcp_unavailable") {
      state.catalogCache = undefined;
      if (state.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
      const fresh = await loadMcpCatalog(state, callContext);
      if (fresh.actionServiceError) throw fresh.actionServiceError;
      await checkTool(fresh, listed && { capability_id: listed.capability_id, provider_id: listed.provider.provider_id });
      throw error;
    }
    throw error;
  }
}

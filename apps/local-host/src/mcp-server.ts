import { connectResidentAccount, modelAccountUncertain, type ResidentAccountConnection } from "./resident-account-connection.js";
import { homeHostUrl } from "./host-endpoint.js";
import { mcpErrors } from "./mcp-errors.js";
import { resolveConfiguredHome } from "./product-home.js";
import { ensureSystemAgentService } from "./system-agent-service.js";
import { workspaceRefFor } from "./agent-host-composition.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { projectActionAvailability } from "./project-action-availability.js";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import { bindActionClient, ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  MCP_SERVER_INFO as SERVER_INFO,
  createActionMcpPorts, isRuntimeContextMcpTool, MOLIS_WORK_ACTION_TOOL_PREFIX, molisWorkActionToolName,
  type McpToolResult, type McpToolCallContext, type McpRuntimeContextPorts } from "@molis-ai/molis-work-app-mcp";
import { createMolisWorkLocalHost, type MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { createRuntimePanelSessionLinker } from "./runtime-panel-session.js";
import { RuntimeProjectConnection } from "./runtime-project-connection.js";
import { runtimeContextHostFromEnvironment } from "./runtime-context.js";
import { assertMcpProjectConnected, assertMcpToolAllowed, requireMcpRuntimeContextHost } from "./mcp-authority.js";
import { isPlatformMcpTool } from "./mcp-platform-tools.js";
import { runtimeConnectionIdentity, runtimeSessionActor } from "./mcp-event-identity.js";
import { ProjectDeletionService } from "./project-deletion-service.js";
import { assembleMcpCatalog, findAssembledMcpTool, type AssembledMcpCatalog } from "./mcp-catalog.js";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { LocalActionGatewayClient } from "./action-gateway.js";
import { authorizeMcpActions, refuseUnlistedMcpTool } from "./mcp-action-client.js";
import { callMcpV1Tool } from "./mcp-v1-tool.js";
import { handleLocalMcpRequest, mcpFailureWords, mcpRequestSignal, ensureMcpRequestResident, mcpResidentManagement } from "./mcp-request-lifetime.js";
import { assertMcpStartInput, mcpResidentUnavailable } from "./mcp-start-preflight.js";
import type { EnsureMcpResidentHost } from "./mcp-resident-start.js";
import { localMcpContextTools, lookupContextTool } from "./mcp-context-tools.js";
import { frozenRuntimeHost, type ContextCacheUpdate } from "./mcp-context-envelope.js";
import { forwardMcpContext } from "./mcp-context-client.js";
import { localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { lastUsedLocale } from "./ui-locale-memory.js";

export type MolisWorkMcpAudience = "runtime" | "management";
export type MolisWorkMcpToolCallContext = McpToolCallContext;
const EMPTY_TOOL_CALL_CONTEXT: MolisWorkMcpToolCallContext = { runtimeSessionId: null, runtimeSessionIdSource: null };

/** Sole outbound MCP process. Host owns project lifetimes and protocol adapters own transport. */
export class LocalMcpServer {
  audience: MolisWorkMcpAudience;
  private readonly connectionState: RuntimeProjectConnection;
  private readonly toolsChangedListeners = new Set<() => void>();
  get runtimeConnection(): MolisWorkRuntimeConnection | null { return this.connectionState.connection; }
  set runtimeConnection(connection: MolisWorkRuntimeConnection | null) {
    const previous = this.connectionState.connection;
    this.catalogCache = undefined;
    this.connectionState.connection = connection;
    if (previous?.projectId !== connection?.projectId || previous?.databasePath !== connection?.databasePath) {
      this.notifyToolsChanged();
    }
  }
  onToolsChanged(listener: () => void): () => void {
    this.toolsChangedListeners.add(listener);
    return () => { this.toolsChangedListeners.delete(listener); };
  }
  private notifyToolsChanged(): void {
    for (const listener of this.toolsChangedListeners) listener();
  }
  private residentAccount?: {
    readonly home: string;
    readonly controller: AbortController;
    readonly promise: Promise<ResidentAccountConnection>;
    waiters: number;
    settled: boolean;
  };
  private catalogCache?: {
    readonly audience: MolisWorkMcpAudience;
    readonly connection: MolisWorkRuntimeConnection | null;
    readonly host: MolisWorkRuntimeContextHost | null;
    readonly catalog: AssembledMcpCatalog;
    readonly instanceId?: string;
  };
  private currentRuntimeHost: MolisWorkRuntimeContextHost | null = null;
  private transportLifetime = new AbortController();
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
  private readonly contextTools: ReturnType<typeof localMcpContextTools>;
  private readonly linkPanelSession: ReturnType<typeof createRuntimePanelSessionLinker>;
  private readonly localHost: MolisWorkLocalHost;
  private readonly ownsLocalHost: boolean;
  private readonly withCatalog: LocalWebCatalogRunner;

  constructor(
    withMolisWorkProjectCatalog: LocalWebCatalogRunner,
    audience?: MolisWorkMcpAudience | null,
    runtimeConnection?: MolisWorkRuntimeConnection | null,
    runtimeContextHost?: MolisWorkRuntimeContextHost | null,
    localHost?: MolisWorkLocalHost,
    private readonly actionServiceUrl?: string,
    private readonly ensureResident?: EnsureMcpResidentHost,
  ) {
    this.audience =
      audience ?? (readProductEnv("MCP_AUDIENCE") === "management" ? "management" : "runtime");
    this.withCatalog = withMolisWorkProjectCatalog;
    // Explicit constructor injection is reserved for tests and embedding. A
    // production Runtime never inherits a static project DB from environment.
    this.connectionState = new RuntimeProjectConnection(runtimeConnection ?? null);
    this.runtimeContextHost =
      runtimeContextHost ?? (this.runtimeConnection ? null : runtimeContextHostFromEnvironment());
    this.ownsLocalHost = !localHost;
    this.localHost = localHost ?? createMolisWorkLocalHost(this.actionServiceUrl ? {} : {
      homeDirectory: this.runtimeContextHost?.homeDirectory,
      sceneAvailability: this.runtimeContextHost?.homeDirectory
        ? projectActionAvailability((settings, operation) => this.withCatalog(settings, operation), this.runtimeContextHost.homeDirectory) : undefined,
      actionAvailability: this.runtimeContextHost?.homeDirectory
        ? projectActionAvailability((settings, operation) => this.withCatalog(settings, operation), this.runtimeContextHost.homeDirectory) : undefined,
      ...(this.runtimeContextHost?.homeDirectory ? this.directoryPorts(this.runtimeContextHost.homeDirectory) : {}),
    });
    if (!this.actionServiceUrl && this.runtimeContextHost?.homeDirectory) this.withCatalog = this.localHost.configurePersonalPlanning(this.runtimeContextHost.homeDirectory, this.withCatalog);
    if (!this.actionServiceUrl && this.runtimeContextHost?.homeDirectory) {
      ensureSystemAgentService(this.localHost, this.runtimeContextHost.homeDirectory, this.withCatalog);
    }
    this.contextTools = localMcpContextTools(this.localHost, {
      catalogs: { withCatalog: (homeDirectory, operation) => this.withCatalog({ homeDirectory }, operation) },
      connection: this.connectionState,
      requireHost: (context) => this.requireRuntimeContextHost(context),
      deleteProject: (request, host, context) => this.deleteProject(request, host, context),
      contextSignal: () => mcpRequestSignal(this.transportLifetime.signal),
      contextActions: context => this.contextActions(context),
    });
    this.linkPanelSession = createRuntimePanelSessionLinker({
      withCatalog: (homeDirectory, operation) => this.withCatalog({ homeDirectory }, (catalog) => operation({
        aliasTerminalSession: async (input) => { await catalog.commit(() => { catalog.terminalPanels.aliasSession(input); }); },
      })),
      isMissingPanel: (error) => error instanceof ActionError && error.code === "actions.missing",
    });
  }

  /**
   * The project's folders as this MCP server's own Host reads them from the catalog, as the web server's does: the folders and their roles,
   * the output (what names no folder uses, SSC-17), and the check before a folder is touched on disk (the §3 list of callers that touch the disk, specs/shared-sources-and-surfaces/spec.md).
   */
  private directoryPorts(homeDirectory: string) {
    const catalog = <T>(operation: (catalog: MolisWorkProjectCatalog) => T) => this.withCatalog({ homeDirectory }, operation);
    return {
      workspacesFor: (projectId: string) => catalog(item => item.listWorkspaceDirectory(projectId)),
      workspaceFor: (projectId: string) => catalog(item => workspaceRefFor(item, projectId)),
      directoriesFor: (projectId: string) => catalog(item => item.projectDirectories(projectId)),
      prepareDirectory: (projectId: string, workspaceId: string, mode: "read" | "write") => catalog(item => item.prepareWorkspaceDirectory(projectId, workspaceId, mode)),
    };
  }

  /**
   * Embedded MCP uses the same deletion service over its own resources. Forwarding MCP invokes the resident context
   * handlers instead; it never enters this local path or opens a catalog to prepare a request.
   */
  private async deleteProject(request: Parameters<McpRuntimeContextPorts["deleteProject"]>[0], host: MolisWorkRuntimeContextHost, callContext: McpToolCallContext) {
    const identity = runtimeConnectionIdentity(host, callContext);
    const home = host.homeDirectory;
    return new ProjectDeletionService(this.withCatalog, { isPanelAlive: () => false, releaseProject: async databasePath => { await this.localHost.closeProject(databasePath); } })
      // MCP has no dialog to ask: the files in the default location stay where they are, whatever the request carries (SSC-23).
      .deleteProject(home, { ...request, actor_id: identity.actor_id, output_files: "keep" });
  }

  private clearResidentAccount(reason?: unknown): void {
    const existing = this.residentAccount;
    this.residentAccount = undefined;
    if (existing && !existing.settled) existing.controller.abort(reason);
  }

  /**
   * The Runtime connection pins the installation-selected Home and credential once, until an explicit new context.
   * Concurrent callers coalesce onto a single in-flight attempt with an independent ref-counted `AbortController`
   * while each caller races its own `signal` (`S-inflight-dedupe` / `C-09`), so cancelling caller A never aborts caller B.
   */
  private async connectedResident(signal: AbortSignal): Promise<ResidentAccountConnection> {
    const home = this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome();
    await ensureMcpRequestResident(this.ensureResident, home, this.actionServiceUrl!, signal);
    signal.throwIfAborted();
    let attempt = this.residentAccount;
    if (attempt && attempt.home !== home) {
      this.clearResidentAccount(mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }));
      attempt = undefined;
    }
    if (!attempt) {
      const controller = new AbortController();
      const created: NonNullable<LocalMcpServer["residentAccount"]> = {
        home,
        controller,
        promise: connectResidentAccount(home, this.actionServiceUrl!, modelAccountUncertain, controller.signal),
        waiters: 0,
        settled: false,
      };
      void created.promise.then(
        () => { created.settled = true; },
        () => {
          created.settled = true;
          if (this.residentAccount === created) this.residentAccount = undefined;
        },
      );
      this.residentAccount = attempt = created;
    }
    attempt.waiters += 1;
    try {
      return await waitForAttemptSignal(attempt.promise, signal);
    } finally {
      attempt.waiters -= 1;
      if (attempt.waiters === 0 && !attempt.settled) {
        attempt.controller.abort(new ActionError("actions.cancelled", "Nobody is waiting for this MCP's resident connection any more", { text_key: "common.error.cancelled" }));
        if (this.residentAccount === attempt) this.residentAccount = undefined;
      }
    }
  }

  private currentActions() {
    const connection = this.runtimeConnection;
    const reference = connection ? molisWorkHostProjectReference(connection) : null;
    const clientId = this.runtimeContextHost ? `runtime:${this.runtimeContextHost.runtimeContext.runtime_id}` : "local-mcp";
    const context: ActionCallContext = { actor_id: clientId, project_id: reference?.project_id ?? null, audience: "mcp",
      principal: { kind: "mcp_client", client_id: clientId }, permissions: [] };
    const service = reference ? this.localHost.actionClient(reference) : this.localHost.homeActionClient();
    return { service, context };
  }

  private async contextActions(call: McpToolCallContext) {
    const actions = await this.authorizedActions(call);
    // The gateway pins discovery to the current Host instance; no local fallback.
    await actions.service.discover(actions.context);
    return bindActionClient(actions.service, () => actions.context);
  }

  /** `sessionCall` names the Runtime Session a call is made in; it becomes the call's audit actor. A Runtime without one is marked on
   * the context, and dispatch refuses the actions that declare `authorship: "session"` (see `authorizeMcpActions`). */
  private async authorizedActions(sessionCall?: McpToolCallContext, known?: (name: string) => ActionReference | undefined, instanceId?: string) {
    const connection = this.runtimeConnection;
    const current = this.currentActions();
    const sessionActor = (call: McpToolCallContext) => runtimeSessionActor(this.runtimeContextHost, call) ?? undefined;
    const auditActor = sessionCall ? sessionActor(sessionCall) : undefined;
    const runtimeSessionId = auditActor?.slice(current.context.actor_id.length + 1);
    if (auditActor) current.context = { ...current.context, audit_actor_id: auditActor, runtime_session_id: runtimeSessionId };
    const signal = mcpRequestSignal(this.connectionState.signal, this.transportLifetime.signal);
    const checkContext = () => { signal.throwIfAborted();
      if (this.runtimeConnection !== connection || this.currentActions().context.actor_id !== current.context.actor_id
        || (sessionCall && sessionActor(sessionCall) !== auditActor))
        throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
    };
    const home = this.runtimeContextHost?.homeDirectory;
    if (this.actionServiceUrl) {
      if (!home) throw new ActionError("actions.home_required", "A cross-process action needs an explicit Runtime Home", { text_key: "common.error.invalid" });
      const connected=await this.connectedResident(signal); checkContext();
      const service = new LocalActionGatewayClient({ url: this.actionServiceUrl, homeDirectory: connected.homeDirectory, controlToken:connected.controlToken,
        credentialHomeDirectory: home,
        clientId: current.context.actor_id, projectId: current.context.project_id, runtimeSessionId, ...(instanceId ? { instanceId } : {}) });
      const context: ActionCallContext = { ...current.context,
        signal,
        validate_authority: checkContext,
      };
      return { service, context,
        ports: createActionMcpPorts({ service, context: () => context, serverInfo: SERVER_INFO, toolName: molisWorkActionToolName, known }) };
    }
    const reference = this.runtimeConnection ? molisWorkHostProjectReference(this.runtimeConnection) : undefined;
    const { context } = await authorizeMcpActions(this.localHost, current.context, reference, checkContext, checkContext, () => { if (this.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "The original system service has closed", { text_key: "common.error.unavailable" }); });
    return { ...current, context,
      ports: createActionMcpPorts({ service: current.service, context: () => context, serverInfo: SERVER_INFO, toolName: molisWorkActionToolName, known }) };
  }

  private async ensureCatalog(callContext: McpToolCallContext = EMPTY_TOOL_CALL_CONTEXT): Promise<AssembledMcpCatalog & { actionServiceError?: ActionError }> {
    try { await this.restoreBoundSessionConnection(callContext); }
    catch (error) {
      if (!this.actionServiceUrl || !mcpResidentUnavailable(error)) throw error;
    }
    const audience = this.audience, connection = this.runtimeConnection, host = this.runtimeContextHost;
    let discovered;
    let localGrants: ActionCallContext["allowed_actions"];
    let actionServiceError: ActionError | undefined;
    let instanceId: string | undefined;
    try {
      const actions = await this.authorizedActions(callContext);
      discovered = await actions.service.discover(actions.context);
      instanceId = actions.service instanceof LocalActionGatewayClient ? actions.service.instanceId : undefined;
      localGrants = actions.context.allowed_actions;
    }
    catch (error) {
      // Management platform tools use their protected factory; granted action tools keep the same gateway and never run locally on its refusal.
      if (!(error instanceof ActionError)) throw error;
      const personal = connection?.projectId === PERSONAL_SPACE_PROJECT_ID
        && (error.code === "mcp.personal_confirmation_pending" || error.code === "mcp.action_revoked");
      const residentFallback = this.actionServiceUrl && (audience === "management" || mcpResidentUnavailable(error));
      if (!personal && !residentFallback) throw error;
      actionServiceError = error;
      discovered = [];
    }
    const catalog = assembleMcpCatalog({
      audience: this.audience,
      actions: discovered,
      actionToolName: molisWorkActionToolName,
      authorized_actions: this.actionServiceUrl ? discovered.map(view => ({ capability_id: view.capability_id,
        provider_id: view.provider.provider_id })) : localGrants,
    });
    if (actionServiceError) {
      this.catalogCache = undefined;
      const keepManagement = audience === "management" && actionServiceError.code !== "mcp.personal_confirmation_pending";
      const platformAvailable = (name: string) => isRuntimeContextMcpTool(name) || (keepManagement && isPlatformMcpTool(name));
      return { ...catalog, actionServiceError, tools: catalog.tools.filter(tool => platformAvailable(tool.name)),
        entries: catalog.entries.filter(entry => platformAvailable(entry.definition.name)) };
    }
    if (this.audience === audience && this.runtimeConnection === connection && this.runtimeContextHost === host) {
      this.catalogCache = { audience, connection, host, catalog, instanceId };
    } else {
      this.catalogCache = undefined;
    }
    return catalog;
  }

  /**
   * BLIND-14: implicitly connect a bound Runtime session or directory default (`workspace_default`) on first call or session/cwd change
   * without forcing a manual `molis_work_v1_context_resolve` round-trip. Unbound or suggested contexts stay unbound (never guessed), and
   * per-space `client:use` (C-09/C-11) still gates every discovered/called action.
   */
  private async restoreBoundSessionConnection(callContext: McpToolCallContext = EMPTY_TOOL_CALL_CONTEXT): Promise<void> {
    if (this.audience !== "runtime" || this.connectionState.explicit) return;
    if (!this.runtimeContextHost?.homeDirectory) return;
    const host = this.requireRuntimeContextHost(callContext);
    const observed = this.connectionState.observe(host.runtimeContext);
    if (this.runtimeConnection && observed === "current") return;
    if (this.actionServiceUrl) { await this.forwardContext("restore", callContext); return; }
    const resolution = await this.withCatalog({ homeDirectory: host.homeDirectory }, (catalog) =>
      catalog.resolveRuntimeContext(host.runtimeContext),
    );
    if (resolution.status !== "bound" || !resolution.connection) return;
    this.catalogCache = undefined;
    this.connectionState.accept({
      projectId: resolution.connection.project_id,
      databasePath: resolution.connection.database_path,
      webBaseUrl: host.webBaseUrl ?? homeHostUrl(host.homeDirectory),
    }, host.runtimeContext);
  }

  async callTool(
    name: string,
    arguments_: Record<string, unknown>,
    callContext: MolisWorkMcpToolCallContext = EMPTY_TOOL_CALL_CONTEXT,
  ): Promise<string> {
    const result = await this.callToolResult(name, arguments_, callContext);
    return typeof result === "string" ? result : JSON.stringify(result.structuredContent ?? result.content);
  }

  private async callToolResult(name: string, arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string | McpToolResult> {
    mcpRequestSignal(this.transportLifetime.signal).throwIfAborted();
    if (this.ensureResident) assertMcpStartInput(this.audience, name, arguments_);
    if (this.actionServiceUrl && isRuntimeContextMcpTool(name)) {
      assertMcpToolAllowed({ audience: this.audience, connectionState: this.connectionState,
        runtimeConnection: this.runtimeConnection, runtimeContextHost: this.runtimeContextHost }, name, callContext);
      const result = await this.forwardContext("tool", callContext, { name, arguments: arguments_ });
      if (result === null) throw new ActionError("actions.transport_invalid", "The resident connection tool returned no result", { text_key: "common.error.invalid" });
      return result;
    }
    const managementTool = !!this.ensureResident && this.audience === "management" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name);
    if (!managementTool && !isRuntimeContextMcpTool(name) && this.audience === "runtime") {
      try { await this.restoreBoundSessionConnection(callContext); }
      catch (error) {
        if (!this.actionServiceUrl || !mcpResidentUnavailable(error)) throw error;
      }
    }
    const cached = !managementTool && !isRuntimeContextMcpTool(name) && this.catalogCache
      && this.catalogCache.audience === this.audience
      && this.catalogCache.connection === this.runtimeConnection
      && this.catalogCache.host === this.runtimeContextHost
      ? this.catalogCache : undefined;
    const cachedEntry = cached ? findAssembledMcpTool(cached.catalog, name) : undefined;
    const fromCache = Boolean(cachedEntry);
    const catalog: AssembledMcpCatalog & { actionServiceError?: ActionError } = managementTool || isRuntimeContextMcpTool(name)
      ? assembleMcpCatalog({ audience: this.audience, actions: [], actionToolName: molisWorkActionToolName })
      : fromCache ? cached!.catalog : await this.ensureCatalog(callContext);
    if (catalog.actionServiceError && !isRuntimeContextMcpTool(name) && !(this.audience === "management" && isPlatformMcpTool(name))) throw catalog.actionServiceError;
    const connection = this.runtimeConnection;
    const checkTool = async (current: AssembledMcpCatalog, pinned?: ActionReference) => {
      const state = { audience: this.audience, connectionState: this.connectionState, runtimeConnection: this.runtimeConnection, runtimeContextHost: this.runtimeContextHost };
      if (connection && name.startsWith(MOLIS_WORK_ACTION_TOOL_PREFIX) && (pinned || !findAssembledMcpTool(current, name))) {
        const check = () => {
          if (this.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
          assertMcpProjectConnected(state, callContext);
        };
        check();
        const actions = await this.authorizedActions(callContext, undefined, fromCache ? cached!.instanceId : this.catalogCache?.instanceId);
        if (actions.service instanceof LocalActionGatewayClient) await actions.service.refuseUnlistedTool(actions.context, name, pinned);
        else await refuseUnlistedMcpTool(this.localHost, actions.context, molisWorkHostProjectReference(connection), name, pinned, check);
        check();
      }
      assertMcpToolAllowed(state, name, callContext, current);
    };
    await checkTool(catalog);
    if (!managementTool && this.actionServiceUrl && this.runtimeContextHost?.panelId && callContext.runtimeSessionId) await this.forwardContext("alias", callContext);
    else if (!managementTool) await this.linkPanelSession(this.runtimeContextHost, callContext.runtimeSessionId);
    const entry = cachedEntry ?? findAssembledMcpTool(catalog, name);
    if (!entry) {
      throw mcpErrors.tool_unknown("Unknown MCP method", { key: "common.error.not-found" });
    }
    if (entry.source === "action") {
      if (this.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
      // Every Runtime call carries its Session when there is one (a receipt query finds the write it made); an action whose
      // records are authored by a Session is refused at dispatch for a call without one, wrapped or not.
      // A Home action called from a bound project still runs in that project's context (e.g. a judgment records where it was asked).
      const runtimeCall = this.runtimeContextHost ? callContext : undefined;
      // The catalog already pins which action this tool name maps to; look up that one live instead of re-listing the directory.
      const listed = entry.action;
      const instanceId = fromCache ? cached!.instanceId : this.catalogCache?.instanceId;
      const actions = await this.authorizedActions(runtimeCall, wanted => wanted === name && listed
        ? { capability_id: listed.capability_id, provider_id: listed.provider.provider_id } : undefined, instanceId);
      try {
        return await actions.ports.callTool(name, arguments_, callContext);
      } catch (error) {
        if (error instanceof ActionError && (error.code === "actions.host_replaced" || error.code === "actions.provider_changed")) {
          this.catalogCache = undefined;
          throw error;
        }
        if (error instanceof ActionError && error.code === "actions.mcp_unavailable") {
          this.catalogCache = undefined;
          if (this.runtimeConnection !== connection) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" });
          const fresh = await this.ensureCatalog(callContext);
          if (fresh.actionServiceError) throw fresh.actionServiceError;
          await checkTool(fresh, listed && { capability_id: listed.capability_id, provider_id: listed.provider.provider_id });
          throw error;
        }
        throw error;
      }
    }
    const contextHandler = lookupContextTool(this.contextTools, name);
    if (contextHandler) {
      this.catalogCache = undefined;
      const previous = this.runtimeConnection;
      try {
        return await contextHandler(arguments_ ?? {}, callContext);
      } finally {
        const current = this.runtimeConnection;
        if (previous?.projectId !== current?.projectId || previous?.databasePath !== current?.databasePath) {
          this.notifyToolsChanged();
        }
      }
    }
    const resident=this.actionServiceUrl&&this.audience==="management"?await this.connectedResident(mcpRequestSignal(this.transportLifetime.signal)):undefined;
    return callMcpV1Tool({ localHost: this.localHost, audience: this.audience,
      runtimeConnection: this.audience === "runtime" ? this.runtimeConnection : null,
      ...(this.audience === "management" && (this.ownsLocalHost || this.actionServiceUrl) ? { resident: mcpResidentManagement(this.ensureResident,
        resident?.homeDirectory ?? this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome(), this.actionServiceUrl ?? readProductEnv("WEB_URL")
          ?? homeHostUrl(resident?.homeDirectory ?? this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome()),
        mcpRequestSignal(this.transportLifetime.signal),resident?.controlToken) } : {}) }, name, arguments_);
  }

  private requireRuntimeContextHost(context: MolisWorkMcpToolCallContext = EMPTY_TOOL_CALL_CONTEXT): MolisWorkRuntimeContextHost {
    return requireMcpRuntimeContextHost(this, context);
  }

  private async forwardContext(operation: "tool" | "restore" | "alias", context: McpToolCallContext,
    tool?: { name: string; arguments: Record<string, unknown> }): Promise<string | null> {
    const host = this.runtimeContextHost;
    if (!host) throw mcpErrors.context_host_missing("Missing MCP runtime context host (MOLIS_WORK_RUNTIME_ID is not set; connect this tool from Settings -> External AI Tools)", { key: "workbench.mcp-access.error.context-host-missing" });
    const signal = mcpRequestSignal(this.transportLifetime.signal, this.connectionState.signal);
    if (!host.homeDirectory) throw new ActionError("actions.home_required", "MCP auto-start needs an explicit Runtime Home", { text_key: "common.error.invalid" });
    const connected=await this.connectedResident(signal);signal.throwIfAborted();
    const cacheContext = requireMcpRuntimeContextHost({ runtimeContextHost: host }, context).runtimeContext;
    const previous = this.runtimeConnection;
    try {
      return await forwardMcpContext({ url: this.actionServiceUrl!, host:{...host,homeDirectory:connected.homeDirectory}, controlToken:connected.controlToken, context, operation, tool, signal,
        checkCurrent: () => { signal.throwIfAborted(); if (this.runtimeContextHost !== host) throw mcpErrors.context_changed("MCP caller or project connection changed", { key: "workbench.mcp-access.error.rediscover" }); },
        updateCache: (update: ContextCacheUpdate) => {
          this.catalogCache = undefined;
          if (update.kind === "clear") this.connectionState.clear(update.clearRefresh);
          else if (update.kind === "accept") this.connectionState.accept(update.connection, cacheContext);
        },
      });
    } finally {
      const current = this.runtimeConnection;
      if (previous?.projectId !== current?.projectId || previous?.databasePath !== current?.databasePath) {
        this.notifyToolsChanged();
      }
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
        const { tools, actionServiceError } = await this.ensureCatalog(context);
        return actionServiceError?.code === "mcp.personal_confirmation_pending"
          ? { tools, _meta: { "molis-work/personal-access": { code: actionServiceError.code, message: localizeWebErrorMessage(actionServiceError, "common.error.forbidden", lastUsedLocale(this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome())) } } }
          : { tools };
      },
      callTool: (name, input, context) => this.callToolResult(name, input, context),
      words: error => mcpFailureWords(error, lastUsedLocale(this.runtimeContextHost?.homeDirectory ?? resolveConfiguredHome())),
    });
  }
}

async function waitForAttemptSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const value = await Promise.race([promise, cancelled]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

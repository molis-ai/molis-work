import path from "node:path";
import {
  ActionError, isSearchEntriesSource, LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext, type ActionDefinition, type ActionReference, type ActionSubject, type ActionView, type BoundActionClient, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectClient, LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { hostErrors, hostLog, programsEndWithHost } from "@molis-ai/molis-work-host-base";
import { programWarden } from "@molis-ai/molis-work-service-agent-host";
import type { ActionSelection } from "@molis-ai/molis-work-kernel";
import type { DeclaredUseRule } from "@molis-ai/molis-work-module-judgment-rules";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import { ActionCallLog } from "./action-call-log.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { artifactDocumentAuthority } from "./artifact-actions.js";
import { closeAssistantService } from "./assistant/assistant-http.js";
import { assistantStoreFor, type SharedAssistantStore } from "./assistant/assistant-host-store.js";
import { shellSubjectReader } from "./attention-http.js";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { assertAutomationProject, automationCandidates, automationProjectSnapshot, projectDocumentTakers } from "./automation-adoption.js";
import { automationRecommendationProvider, type AutomationOfferHooks, type RecommendationEntry } from "./automation-recommendations.js";
import { AutomationRecommender } from "./automation-recommender/index.js";
import { openConfiguredModels } from "@molis-ai/molis-work-service-models";
import {
  closeConnectorResources, type ConnectorMcpDirectory, createConnectorMcpDirectory, type ProjectMcpManagementPort, resolveActionAccount,
} from "@molis-ai/molis-work-service-connectors";
import { DraftReferences } from "./contextual/contextual-service.js";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { closeHomeEvaluation, evaluationEnabled, evaluationForHome } from "./evaluation/host.js";
import { closeHomeExtensionHost } from "./extension-host/extension-host.js";
import { backgroundWorkUnderWay, hostOverviewSource } from "./home-overview.js";
import { bindHomeSide, bindPluginCatalog, releaseHomeSide } from "./home-side.js";
import { closeHomeStorageLifetime, ensureHomeStorageOwner, releaseHomeStorageOwner, retainInitializationCleanup } from "./home-storage-lifetime.js";
import { currentInstalledPluginHost, installedPluginsStarting } from "./installed-plugin-host.js";
import { installedPluginEntries } from "./installed-stage-identity.js";
import { admitProviderRules, SystemFunctionsActions } from "./judgment-rules-actions.js";
import { completeUseRuleTargets, registeredSubjectOffers, resolveJoinedRule, seedUseRules, type SubjectOfferSource } from "./judgment-rules-host.js";
import type { HostActionClient } from "./local-host-project-line.js";
import type { ProjectJudgments } from "./judgment-uses.js";
import type { ActionLocaleReaders } from "./action-words.js";
import { LocalHost, type HostCapabilityHandler } from "./local-host.js";
import { LOCAL_OWNER_PERMISSIONS, localOwnerContext, localWebActionContext } from "./local-web-actions.js";
import { mainlinePresentations } from "./mainline-actions.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import { createHostObservation, hostObservationPorts, type HostObservation } from "./observation-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { actionPermission, servicePermission, type EnabledPlugins, type HostPermissions } from "./permission-host.js";
import type { PlacementHost } from "./placement-actions.js";
import { platformActions, platformJudgmentUses } from "./platform-identities.js";
import { onPlatformChange } from "./platform-sync-catalog.js";
import { homePluginActions } from "./plugin-actions-client.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { retainHostPluginPages } from "./plugin-page-authority.js";
import { releasePluginStudioPageActivation } from "./plugin-page-http.js";
import { closePluginStudioQaBrowser } from "./plugin-studio/qa-browser.js";
import { closePluginStudioSandbox } from "./plugin-studio/sandbox.js";
import { closeHomeAppearance, resolveConfiguredHome } from "./product-home.js";
import { readDerivedDirectories } from "./plugin-vcs-files.js";
import { registerProjectCapabilities, type WorkspacePathCheck } from "./project-capabilities.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { registerProjectRuntimeOwner } from "./project-deleted-hooks.js";
import { HostActionAccess } from "./project-host-actions.js";
import { HostAuthorization } from "./project-host-authorization.js";
import { HostHomeCatalog } from "./project-host-catalog.js";
import { homePlacementHost, homeSearchHost, startPartitionServices } from "./project-host-home.js";
import { projectSyncAccess, type MolisWorkLocalHostOptions, type MolisWorkProjectRuntime } from "./project-host-options.js";
import { buildHostPlatformProviders, callerOwnClient, hostCallReports, registerHostPlatformProviders } from "./project-host-platform.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { projectRuntimeFactory } from "./project-host-runtimes.js";
import { projectActionInstallationsIn, withPreparedProject, type ProjectPluginHost, homeActionInstallationsIn } from "./project-plugin-ports.js";
import { currentProjectPluginState, currentProjectPluginPlatforms, projectPluginJudge, projectPluginsActiveWorkCount, projectPluginsHaveWork } from "./project-plugin-state.js";
import { projectSavedFiles } from "./saved-files.js";
import type { SearchHost } from "./search-actions.js";
import { noteDeletion } from "./recent-deletions.js";
import { createHostSessions, type HostSessions } from "./sessions-actions.js";
import { createHostSessionAsksPort } from "./session-asks.js";
import { createHostSessionBoardPort } from "./sessions-board-port.js";
import { ShelfPart } from "./shelf-part.js";
import type { SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { projectSurfaceHome } from "./surface-home-http.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { projectSurfaceContext, projectSurfaceNames, projectSurfacePosition, projectSurfaceSearch } from "./surface-project-read.js";
import { projectSurfaceSources } from "./surface-sources.js";
import { ensureSystemAgentService, releaseSystemAgentService } from "./system-agent-service.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { createWebCatalogAccess } from "./web-routing.js";

export { projectSyncAccess, type MolisWorkLocalHostOptions, type MolisWorkProjectRuntime };

/** The project composition owner: one database and application per Host runtime. */
export class MolisWorkLocalHost implements HostActionClients, HostActionDirectory, HostProjects, HostAuthorizationAccess, HostPluginReach, HostHomeParts {
  readonly assistantStore?: SharedAssistantStore;
  private readonly host: LocalHost<MolisWorkProjectRuntime>;
  private readonly draftReferences = new DraftReferences();
  readonly synchronization: ReturnType<typeof projectSyncAccess>;
  readonly surfaceHome: ReturnType<typeof projectSurfaceHome>;
  readonly surfacePosition: ReturnType<typeof projectSurfacePosition>;
  readonly surfaceSearch: ReturnType<typeof projectSurfaceSearch>;
  readonly surfaceNames: ReturnType<typeof projectSurfaceNames>;
  readonly surfaceSources: ReturnType<typeof projectSurfaceSources>;
  readonly surfaceOperation: ReturnType<typeof projectSurfaceContext>;
  readonly projectCatalogActions: ReturnType<typeof registerHostPlatformProviders>;
  private stopShellEvents?: () => void;
  /** Tools of remote MCP connections in 服务连接, as Home actions; absent without a Home. */
  readonly connectorMcp?: ConnectorMcpDirectory;
  readonly projectMcp: ProjectMcpManagementPort = {
    library: async () => this.agents?.service.mcpLibrary(),
    refresh: async owner => { if (!this.agents) throw new Error("Project MCP runtime is not configured"); await this.agents.service.refreshExternalMcp(owner); },
  };
  /** The Home's project catalog as this Host holds it (`project-host-catalog.ts`). */
  private readonly catalog!: HostHomeCatalog;
  private evaluationMounted = false;
  private readonly systemFunctions?: SystemFunctionsActions;
  private readonly recommendations?: AutomationRecommender;
  private agents?: { home: string; service: AgentHostComposition };
  private readonly closing: { started?: boolean; completed: Set<string>; attempt?: Promise<void>; work?: Promise<void> } = { completed: new Set() };
  readonly callLog?: ActionCallLog;
  readonly observation?: HostObservation;
  readonly sessions?: HostSessions;
  private readonly plugins: ProjectPluginHost;
  readonly search?: SearchHost;
  readonly placement?: PlacementHost;
  readonly shelf?: ShelfPart;
  /** The Host's permission service, its enabled plugins and workspace roots (`project-host-authorization.ts`). */
  private readonly authorization = new HostAuthorization({ projects: () => this.host, shelf: () => this.shelf, homeDirectory: () => this.options.homeDirectory, assertRunning: () => this.assertRunning() });
  get permissions(): HostPermissions | undefined { return this.authorization.permissions; }
  private readonly checkWorkspacePath: WorkspacePathCheck = request => this.authorization.checkWorkspacePath(request);
  private readonly callReports = hostCallReports(this, () => this.catalog.home);
  /** The declared rules of subject-offers uses, by function key, and the offers they were last completed against (BL-531). */
  private readonly subjectOfferRules = new Map<string, DeclaredUseRule>();
  private subjectOffersCompleted = "";
  private readonly stopJoinedRuleRefresh?: () => void;
  private readonly dueWokenPartitions = new Set<string>();
  /** The clients callers act through and what every call is prepared with (`project-host-actions.ts`). */
  private readonly actions = new HostActionAccess<MolisWorkProjectRuntime>({
    host: () => this.host, reports: this.callReports, plugins: () => this.plugins, wake: projectId => { this.dueWokenPartitions.delete(projectId); },
    assertRunning: () => this.assertRunning(), shelf: () => this.shelf, systemFunctions: () => this.systemFunctions,
  });

  readonly holdMcpTool: HostHomeParts["holdMcpTool"] = async view => view.provider.kind === "mcp" ? this.agents?.service.holdExternalMcpTool(view) : this.connectorMcp?.holdTool(view);
  readonly ensureHomePermissions: (homeDirectory: string, owner: StorageOwner) => HostPermissions = (homeDirectory, owner) => this.authorization.ensureHomePermissions(homeDirectory, owner);
  readonly ensureWebCatalog: (home: string, open: Parameters<typeof createWebCatalogAccess>[1]) => ReturnType<typeof createWebCatalogAccess> = (home, open) => this.catalog.ensureWebCatalog(home, open);
  readonly registerAction: <Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<MolisWorkProjectRuntime, Input, Output>) => () => void = (definition, handler) => this.actions.registerAction(definition, handler);
  readonly client: (reference: LocalHostProjectReference) => LocalHostProjectClient = reference => this.actions.client(reference);
  actionClient(reference: LocalHostProjectReference, preparePlugins = true): HostActionClient { return this.actions.actionClient(reference, preparePlugins); }
  readonly syncActionClient: LocalHost<MolisWorkProjectRuntime>["syncActionClient"] = reference => this.actions.syncActionClient(reference);
  homeActionClient(): HostActionClient { return this.actions.homeActionClient(); }
  judgments(reference?: LocalHostProjectReference, projectReaders?: ActionLocaleReaders): ProjectJudgments { return this.actions.judgments(reference, projectReaders); }
  judgmentRules(): ReturnType<HostActionAccess<MolisWorkProjectRuntime>["judgmentRules"]> { return this.actions.judgmentRules(); }
  readonly localPersonContext: (reference?: LocalHostProjectReference, signal?: AbortSignal) => Promise<ActionCallContext> = (reference, signal) => localWebActionContext(this, reference, LOCAL_OWNER_PERMISSIONS, signal);
  readonly inspectActionMetadata: (caller: ActionCallContext, reference?: LocalHostProjectReference, select?: ActionSelection) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectActionMetadata"]> = (caller, reference, select) => this.actions.inspectActionMetadata(caller, reference, select);
  readonly inspectOneActionMetadata: (caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectOneActionMetadata"]> = (caller, action, reference) => this.actions.inspectOneActionMetadata(caller, action, reference);
  readonly prepareActionReview: (caller: ActionCallContext, view: ActionView, input: unknown, project?: LocalHostProjectReference, related?: ExactActionReference) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["prepareActionReview"]> = (caller, view, input, project, related) => this.actions.prepareActionReview(caller, view, input, project, related);
  readonly judgmentUses: (reference?: LocalHostProjectReference) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["judgmentUses"]> = reference => this.actions.judgmentUses(reference);
  inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference): ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectPreparedActionMetadata"]> { return this.actions.inspectPreparedActionMetadata(caller, reference); }
  readonly refuseUnlistedAction: (caller: ActionCallContext, project: LocalHostProjectReference | undefined, match: ActionSelection) => Promise<void> = (caller, project, match) => this.actions.refuseUnlistedAction(caller, project, match);
  readonly inspectPreparedOneActionMetadata: (caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectPreparedOneActionMetadata"]> = (caller, action, reference) => this.actions.inspectPreparedOneActionMetadata(caller, action, reference);
  inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference): ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectActions"]> { return this.actions.inspectActions(caller, reference); }
  readonly inspectRegisteredActions: (caller: ActionCallContext, reference?: LocalHostProjectReference) => ReturnType<HostActionAccess<MolisWorkProjectRuntime>["inspectRegisteredActions"]> = (caller, reference) => this.actions.inspectRegisteredActions(caller, reference);
  readonly mainlinePresentations: (project: string, client: BoundActionClient, subjects: ActionSubject[], signal: AbortSignal) => ReturnType<typeof mainlinePresentations> = (project, client, subjects, signal) => mainlinePresentations(this.plugins, project, client, subjects, signal);
  readonly projectActionInstallations: (project: LocalHostProjectReference) => Promise<ReturnType<typeof projectActionInstallationsIn> | null> = project => this.host.withExistingRuntime(project, runtime => projectActionInstallationsIn(runtime, this));
  readonly homeActionInstallations: ReturnType<typeof homeActionInstallationsIn> = homeActionInstallationsIn(this);
  readonly holdAuthorizationProject: (reference: LocalHostProjectReference) => () => void = reference => this.catalog.holdAuthorizationProject(reference);
  readonly assistantFolders: HostHomeCatalog["assistantFolders"] = (projectId, selected) => this.catalog.assistantFolders(projectId, selected);
  readonly assistantFileAccess: HostHomeCatalog["assistantFileAccess"] = projectId => this.catalog.assistantFileAccess(projectId);
  readonly assistantDefaultFolder: HostHomeCatalog["assistantDefaultFolder"] = projectId => this.catalog.assistantDefaultFolder(projectId);
  readonly projectFolderAt: HostHomeCatalog["projectFolderAt"] = (projectId, canonicalPath) => this.catalog.projectFolderAt(projectId, canonicalPath);
  readonly assistantFolderReplaced: HostHomeCatalog["assistantFolderReplaced"] = (projectId, folder) => this.catalog.assistantFolderReplaced(projectId, folder);
  readonly readAuthorizationFolder: HostHomeCatalog["readAuthorizationFolder"] = (projectId, workspaceId) => this.catalog.readAuthorizationFolder(projectId, workspaceId);
  readonly recordPersonEnabledConsent: (projectId: string, enabled: readonly string[]) => Promise<void> = (projectId, enabled) => this.authorization.recordPersonEnabledConsent(projectId, enabled);
  readonly recordEnabledConsent: (caller: PermissionCaller, enabled: readonly string[]) => void = (caller, enabled) => this.authorization.recordEnabledConsent(caller, enabled);
  readonly runsPluginsBeside: (projectId: string, plugins: EnabledPlugins) => () => void = (projectId, plugins) => this.authorization.runsPluginsBeside(projectId, plugins);
  readonly actionRegistry: (reference?: LocalHostProjectReference) => SurfaceInstallRegistry = reference => this.actions.actionRegistry(reference);
  readonly currentProjectPluginReach: HostHomeCatalog["currentProjectPluginReach"] = partitionId => this.catalog.currentProjectPluginReach(partitionId);
  readonly partitionSyncMember: HostHomeCatalog["partitionSyncMember"] = (partitionId, pluginId) => this.catalog.partitionSyncMember(partitionId, pluginId);
  readonly overviewReadable: HostHomeCatalog["overviewReadable"] = (caller, candidates) => this.catalog.overviewReadable(caller, candidates);
  readonly overviewHome: () => string | undefined = () => this.catalog.overviewHome();
  readonly partitions: () => Promise<Array<{ project_id: string; display_name: string }>> = () => this.catalog.partitions();
  readonly closedProjects: () => Promise<LocalHostProjectReference[]> = () => this.catalog.closedProjects();
  readonly quietly: <T>(work: () => T) => T = work => this.host.quietly(work);
  readonly projectRest: LocalHost<MolisWorkProjectRuntime>["projectRest"] = storageKey => this.host.projectRest(storageKey);
  readonly observeProjectActivity: (reference: LocalHostProjectReference, lifetime: AbortSignal) => AbortSignal = (reference, lifetime) => this.host.observeProjectActivity(reference, lifetime);
  readonly projectUnused: (reference: LocalHostProjectReference) => Promise<void> = reference => this.host.projectUnused(reference.storage_key);
  readonly lifecycle: () => LocalHostStatus["state"] = () => this.closing.started && this.host.lifecycle() === "running" ? "closing" : this.host.lifecycle();
  readonly projects: () => LocalHostStatus["projects"] = () => this.host.projects();
  readonly projectPluginReach: (projectId: string) => Promise<(pluginId: string) => boolean | undefined> = projectId => this.catalog.projectPluginReach(projectId);
  readonly status: () => LocalHostStatus = () => this.host.status();

  constructor(private readonly options: MolisWorkLocalHostOptions = {}) {
    if (options.homeDirectory !== undefined) { options = { ...options, homeDirectory: resolveConfiguredHome(options.homeDirectory) }; this.options = options; }
    programsEndWithHost(programWarden);
    const homeStorage = prepareHostMemoryHome(this, options.homeDirectory);
    const readCatalog: SurfaceHomeCatalogReader = operation => this.catalog.read(operation);
    this.catalog = new HostHomeCatalog({
      host: { assertProjectOpenForCatalog: reference => this.host.assertProjectOpenForCatalog(reference), projectClosingSignal: reference => this.host.projectClosingSignal(reference), projects: () => this.host.projects() },
      assertRunning: () => this.assertRunning(), storageOwner: home => ensureHomeStorageOwner(this, home, preflightMemoryHome),
      checkWorkspacePath: this.checkWorkspacePath, overviewProjectAccess: (caller, projectId) => this.options.overviewProjectAccess?.(caller, projectId),
    }, options.homeDirectory);
    try {
      const home = options.homeDirectory;
      const catalogOwner = () => this.catalog.owner();
      if (home) { this.callLog = new ActionCallLog(home); this.recommendations = new AutomationRecommender(home); }
      const documentAuthority = artifactDocumentAuthority(projectId => this.host.openRuntimes().find(runtime => runtime.project_id === projectId));
      const markAttentionSearchChanged = (project: string) => {
        if (!this.search) return;
        const runtime = this.host.openRuntimes().find(item => item.project_id === project && item.store.db.open);
        if (!runtime) return;
        const readers = new Set(installedPluginEntries(runtime.store.db)
          .filter(({ record, manifest }) => record.state === "running" && manifest?.permissions.some(p => p.permission === "attention:read") && !manifest.attention?.subjects.length)
          .map(({ record }) => record.plugin_id));
        if (!readers.size) return;
        for (const descriptor of this.host.capabilities.descriptors()) {
          const provider = descriptor.action_provider;
          if (provider && provider.project_id === project && provider.plugin_id && readers.has(provider.plugin_id) && descriptor.action && isSearchEntriesSource(descriptor.action)) {
            this.search.changed(provider.provider_id, project);
          }
        }
      };
      this.host = new LocalHost({
        instanceId: options.instanceId, reservedSystemActions: platformActions(), reservedJudgmentUses: platformJudgmentUses(),
        assertProjectAvailable: projectId => { if (home) assertPassiveProjectAvailable(home, projectId); },
        actionSettled: this.callReports.settled,
        actionObserved: (caller, action, observation) => {
          this.callReports.observed(caller, action, observation);
          if (home) try { noteDeletion(home, () => this.host.capabilities.descriptors(), caller, action, observation); } catch (error) { hostLog.warn("recent-deletions", "not_kept", error, { capability: action.capability_id }); }
          if (!observation.outcome.ok || action.operation !== "command" || !action.plugin?.partition) return;
          const descriptor = this.host.capabilities.descriptors().find(entry => entry.capability_id === action.capability_id
            && entry.action_provider?.provider_id === action.provider_id && entry.action_provider?.project_id === action.plugin!.partition);
          if (descriptor?.action?.permissions.includes("attention:write")) markAttentionSearchChanged(action.plugin.partition);
        },
        admitActionProvider: (provider, uses) => admitProviderRules(home, provider, uses),
        ...(options.recordedAnswer ? { recordedAnswer: options.recordedAnswer } : {}),
        pluginPermits: actionPermission(() => this.permissions?.service),
        inputAuthority: (caller, definition, provider, input) => {
          const document = documentAuthority(caller, definition, provider, input);
          const reading = this.search?.aiReading(caller, definition, input);
          if (!definition.action.account) {
            return document && reading ? { ...reading, assertCurrent() { document.assertCurrent(); reading.assertCurrent(); } } : document ?? reading;
          }
          if (!home || document) throw new ActionError("actions.forbidden", "Invalid service action context", { text_key: "common.error.forbidden" });
          const account = resolveActionAccount(home, caller, definition, provider, input, this.permissions?.service,
            projectSavedFiles(home, projectId => this.host.openRuntimes().find(runtime => runtime.project_id === projectId), () => this.permissions?.service));
          if (!reading) return account;
          return {
            ...account,
            ...(reading.kept ? { kept: reading.kept } : {}),
            ...(reading.deliver ? { deliver: result => reading.deliver!(account.deliver ? account.deliver(result) : result) } : {}),
            assertCurrent() { account.assertCurrent(); reading.assertCurrent(); },
          };
        },
        actionProvidersChanged: (provider, uses, offersChanged) => {
          this.search?.providerChanged(provider);
          if (!home || (!uses?.length && !offersChanged)) return;
          const offers = registeredSubjectOffers(this.host.capabilities.descriptors(), home);
          if (uses?.length) {
            try { for (const rule of seedUseRules(home, provider, uses, options.functions, offers)) this.subjectOfferRules.set(rule.rule.function_key, rule); }
            catch (error) { hostLog.warn("functions", "declared_rule_seed_failed", error); }
          }
          this.completeSubjectOfferTargets(home, offers);
        },
        actionAvailability: options.actionAvailability,
        runtimeFactory: projectRuntimeFactory({
          options, homeStorage, readCatalog, catalogOwner, host: () => this.host, local: this,
          webCatalog: () => this.catalog.webAccess, agents: () => this.agents, systemFunctions: () => this.systemFunctions,
          draftReferences: this.draftReferences, checkWorkspacePath: this.checkWorkspacePath,
        }),
      });
      if (home) {
        this.observation = createHostObservation(home, hostObservationPorts(home, this, this.host, () => this.catalog.runner, () => this.permissions?.service));
        this.sessions = createHostSessions(home, () => this.catalog.runner, () => this.search?.clearProvider(SESSIONS_PROVIDER_ID, null), { clock: options.clock, ...options.sessions,
          ports: { board: createHostSessionBoardPort(this, home, () => this.agents?.service, () => this.catalog.runner), asks: createHostSessionAsksPort(() => this.agents?.service), ...options.sessions?.ports } });
      }
      this.synchronization = projectSyncAccess(this.host);
      this.surfaceHome = projectSurfaceHome(this.host, this, home, readCatalog);
      const position = projectSurfaceContext(this.host, this, home, readCatalog);
      this.surfaceOperation = position; this.surfacePosition = projectSurfacePosition(position); this.surfaceSearch = projectSurfaceSearch(position); this.surfaceNames = projectSurfaceNames(position); this.surfaceSources = projectSurfaceSources(position);
      if (home) {
        const { pages, release } = retainHostPluginPages(home);
        const unbind = pages.events.bindSubjectReader(shellSubjectReader(this, home));
        const attention = onAttentionChangeOf(project => {
          pages.events.attention(project);
          if (project !== null) markAttentionSearchChanged(project);
        });
        const platformChanges = onPlatformChange(home, (topic, project) => pages.events.platform(topic, project));
        this.stopShellEvents = () => { attention(); platformChanges(); unbind(); release(); };
        this.assistantStore = assistantStoreFor(home);
        this.shelf = new ShelfPart({
          home, actorId: LOCAL_PERSON_ACTOR_ID, ownerClosing: () => !!this.closing.started,
          servicePermits: servicePermission(() => this.permissions?.service, null),
          recordEnabledConsent: async manifest => this.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: null }, [manifest.plugin_uuid]),
          registry: this.host.actionRegistry(), client: homePluginActions(this.host),
          projectArtifacts: projectId => { const open = this.host.openRuntimes().find(runtime => runtime.project_id === projectId); return open ? { api: open.artifacts, process: open.processItems } : undefined; },
        });
      }
      if (homeStorage) this.ensureHomePermissions(homeStorage.home, homeStorage.owner);
      else this.authorization.startWithoutHome();
      if (home) {
        this.systemFunctions = new SystemFunctionsActions(this.host.actionRegistry(), home, options.functions ?? {}, caller => {
          const project = caller.project_id ? this.host.projects().find(row => row.project_id === caller.project_id) : undefined;
          if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Judgment directory requires a project runtime", { text_key: "common.error.forbidden" });
          return { actions: project ? this.actionClient(project) : this.homeActionClient(), uses: this.host.judgmentUses(project), projectId: project?.project_id };
        }, this.permissions?.service);
        this.stopJoinedRuleRefresh = onPluginChanged(changedHome => {
          if (changedHome !== home || !this.subjectOfferRules.size) return;
          try {
            for (const [key, rule] of this.subjectOfferRules) if (rule.joined) this.subjectOfferRules.set(key, resolveJoinedRule(home, rule));
            this.completeSubjectOfferTargets(home, registeredSubjectOffers(this.host.capabilities.descriptors(), home), true);
          } catch (error) { hostLog.warn("functions", "declared_rule_targets_failed", error); }
        });
      }
      this.plugins = { host: this.host, localHost: this, options: this.options, ownerClosing: () => !!this.closing.started, agents: () => this.agents?.service, shelf: () => this.shelf, catalog: () => this.catalog.runner, servicePermits: projectId => servicePermission(() => this.permissions?.service, projectId) };
      const platform = buildHostPlatformProviders({ localHost: this, host: this.host, options, plugins: this.plugins, catalogRunner: () => this.catalog.runner, agents: () => this.agents?.service, recommendations: this.recommendations, assistantStore: this.assistantStore, projectMcp: this.projectMcp, connectorMcp: () => this.connectorMcp });
      const workspaceProviders = registerProjectCapabilities(this.host, { workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor, prepareDirectory: options.prepareDirectory, checkWorkspacePath: this.checkWorkspacePath,
        worktreesOf: (projectId, folder) => readDerivedDirectories(folder.canonical_path, this.projectPluginInstalls(projectId)) }, home);
      this.projectCatalogActions = registerHostPlatformProviders(this.host, platform, catalogOwner, () => this.actions.prepareHomeActions(), this.callReports, [...workspaceProviders, ...(this.recommendations ? [automationRecommendationProvider()] : [])], (caller, enabled) => this.recordEnabledConsent(caller, enabled));
      if (evaluationEnabled(options)) this.mountEvaluation();
      if (home) {
        this.connectorMcp = createConnectorMcpDirectory({ localHost: this, homeDirectory: home, permissions: this.permissions?.service });
        try { this.connectorMcp.sync(); } catch (error) { hostLog.warn("connections", "mcp_sync_failed", error); }
        const ownerContext = (ref: LocalHostProjectReference) => localOwnerContext(this, ref);
        ensureSystemAgentService(this, home, undefined, { workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor, directoriesFor: options.directoriesFor, prepareDirectory: options.prepareDirectory });
        bindHomeSide(this, home, options, () => ensureSystemAgentService(this, home));
        const services = { home, host: () => this.host, local: this, catalog: this.catalog, agents: () => this.agents, plugins: () => this.plugins, woken: this.dueWokenPartitions, ownerContext };
        this.search = homeSearchHost(services);
        this.placement = homePlacementHost(services);
        this.placement.settlePublishing();
        startPartitionServices(services);
      }
    } catch (error) { throw retainInitializationCleanup(error, () => this.close(), "initialization_cleanup_failed"); }
  }

  get instanceId(): string { return this.host.instanceId; }
  private assertRunning(): void { if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" }); }

  configurePersonalPlanning(home: string, withCatalog: LocalWebCatalogRunner): LocalWebCatalogRunner {
    const { home: canonicalHome, run } = this.catalog.configure(home, withCatalog);
    bindPluginCatalog(this, canonicalHome, run);
    void existingPartitionPluginHost(canonicalHome)?.refreshOpen().catch(error => hostLog.warn("plugins", "partition_refresh_after_catalog_failed", error));
    return run;
  }

  ensureAgentService(homeDirectory: string, create: (owner: StorageOwner) => AgentHostComposition, beforeAcquire?: (home: string) => void): AgentHostComposition {
    this.assertRunning();
    const home = resolveConfiguredHome(homeDirectory);
    return (this.agents ??= { home, service: create(ensureHomeStorageOwner(this, home, beforeAcquire)) }).service;
  }

  async automationRecommendationEntry(reference: LocalHostProjectReference, scan: boolean, assistant?: AutomationOfferHooks): Promise<RecommendationEntry> {
    const catalog = this.catalog.webAccess, service = this.recommendations;
    if (!catalog || !service) throw new ActionError("actions.service_unavailable", "Project catalog service is not ready", { text_key: "common.error.unavailable" });
    const snapshot = (current: MolisWorkProjectCatalog) => automationProjectSnapshot(catalog.home, current, reference, scan);
    const { seen, allows } = await catalog.access.withCatalog({ homeDirectory: catalog.home }, current => ({ seen: snapshot(current), allows: scan ? projectPluginJudge(current, reference.project_id) : () => undefined }));
    const runtime = this.host.projectClosingSignal(reference);
    const assertCurrent = () => { this.host.assertProjectOpenForCatalog(reference); runtime?.throwIfAborted(); assertAutomationProject(seen, catalog.access.read(snapshot)); };
    return { service, host: this, project: reference, incarnation: seen.incarnation, home: catalog.home, ...(assistant ? { assistant } : {}), source: { directories: seen.folders, assertCurrent }, files: this.projectCatalogActions.passiveClient(reference), candidates: caller => automationCandidates(catalog.home, this.plugins, reference, caller, allows), documentTakers: () => catalog.access.withCatalog({ homeDirectory: catalog.home }, current => projectDocumentTakers(current, reference.project_id)) };
  }

  private completeSubjectOfferTargets(homeDirectory: string, offers: readonly SubjectOfferSource[], manifestsChanged = false): void {
    if (!this.subjectOfferRules.size) return;
    const seen = JSON.stringify([[...this.subjectOfferRules.values()].map(({ rule }) => [rule.function_key, rule.subject_kinds, rule.options]), offers.map(offer => [offer.project_id, offer.provider_id, offer.capability_id, offer.action.subject_kinds, offer.action.subject_offer_choices])]);
    if (seen === this.subjectOffersCompleted && !manifestsChanged) return;
    const previous = this.subjectOffersCompleted;
    try {
      if (seen !== this.subjectOffersCompleted) completeUseRuleTargets(homeDirectory, [...this.subjectOfferRules.values()], offers);
      this.subjectOffersCompleted = seen;
      this.systemFunctions?.refresh(offers);
    } catch (error) { this.subjectOffersCompleted = previous; hostLog.warn("functions", "declared_rule_targets_failed", error); }
  }

  withProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>, options?: { activatePlugins?: boolean }): Promise<Result> {
    if (options?.activatePlugins) this.dueWokenPartitions.delete(reference.project_id.trim());
    return withPreparedProject(this.plugins, reference, operation, options?.activatePlugins);
  }

  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean> {
    const projectId = (typeof referenceOrStorageKey === "string" ? this.host.projects().find(project => project.storage_key === referenceOrStorageKey)?.project_id : referenceOrStorageKey.project_id)?.trim();
    if (projectId) { this.dueWokenPartitions.delete(projectId); this.search?.projectClosed(projectId); }
    return this.host.closeProject(referenceOrStorageKey);
  }

  /** Whether the project is open with its plugins started. Answers at once: it starts nothing and does not wait for a start under way. */
  async projectPluginsUp(reference: LocalHostProjectReference): Promise<boolean> {
    return await this.host.withExistingRuntime(reference, runtime => currentProjectPluginState(runtime.store, runtime.project_id) !== null) ?? false;
  }

  async sleepIfIdle(reference: LocalHostProjectReference, idleMs: number): Promise<boolean> {
    const projectId = reference.project_id.trim(), slept = await this.host.sleepIfIdle(reference.storage_key, idleMs, async () => {
      const running = await this.host.withExistingRuntime(reference, runtime => projectPluginsHaveWork(runtime.store, runtime.project_id) || installedPluginsStarting(runtime.store, runtime.project_id));
      if (running !== false || existingPartitionPluginHost(this.catalog.home)?.inUse(projectId)) return true;
      if (this.catalog.read(catalog => catalog.terminalPanels.hasLiveProcess(catalog.homeDirectory, projectId))) return true;
      const source = hostOverviewSource(this);
      return source ? backgroundWorkUnderWay(source, { project_id: reference.project_id, display_name: reference.project_id }) : false;
    });
    if (slept) { this.dueWokenPartitions.delete(projectId); this.search?.projectClosed(projectId); }
    return slept;
  }

  close(): Promise<void> {
    return closeHomeStorageLifetime(this, this.closing, [
      ["joined-rules", () => this.stopJoinedRuleRefresh?.()], ["shell-events", () => this.stopShellEvents?.()], ["page-drafts", () => this.draftReferences.close()], ["evaluation", () => closeHomeEvaluation(this.catalog.home)], ["search", () => this.search?.close()], ["placement", () => this.placement?.close()],
      ["projects", async () => { if (this.host) await this.host.close(); }], ["partition-plugins", () => existingPartitionPluginHost(this.options.homeDirectory)?.close()], ["functions", () => this.systemFunctions?.dispose()], ["agents", () => this.agents?.service.dispose()], ["shelf", () => this.shelf?.close()], ["studio-page", () => releasePluginStudioPageActivation(this)], ["studio-sandbox", async () => { if (this.options.homeDirectory) { await closePluginStudioQaBrowser(this.options.homeDirectory); await closePluginStudioSandbox(this.options.homeDirectory); } }], ["extension-host", async () => { if (this.options.homeDirectory) await closeHomeExtensionHost(this.options.homeDirectory); }], ["permissions", () => this.permissions?.close()], ["observation", () => this.observation?.close()], ["sessions", () => this.sessions?.close()], ["appearance", () => closeHomeAppearance(this.catalog.home)], ["assistant", () => this.assistantStore?.close()],
    ], () => this.catalog.close(), [
      // A page that looks at a sandbox holds its connection for as long as the sandbox stands, and the steps above wait for every connection to end.
      ["studio-sandbox-pages", async () => { if (this.options.homeDirectory) await closePluginStudioSandbox(this.options.homeDirectory); }],
      ["connectors", () => closeConnectorResources(this.options.homeDirectory, this.connectorMcp)],
      ["home-side", () => { closeAssistantService(this); releaseSystemAgentService(this); releaseHomeSide(this); }],
    ]);
  }

  mountEvaluation(): void {
    const home = this.options.homeDirectory;
    if (!home || this.evaluationMounted) return;
    this.evaluationMounted = true;
    const owner = evaluationForHome(home, {
      clientFor: caller => callerOwnClient(this, caller), person: signal => this.localPersonContext(undefined, signal), completion: this.options.completeText,
      withModels: async read => {
        if (this.catalog.runner) return this.catalog.runner({ homeDirectory: home }, catalog => read(catalog.models));
        const opened = openConfiguredModels(home);
        try { return read(opened?.store); } finally { opened?.storage.close(); }
      },
    });
    this.host.actionRegistry().registerProvider(owner.provider());
  }

  activeWorkCount(): number {
    let count = this.sessions?.service.control.running ?? 0;
    for (const runtime of this.host.openRuntimes()) count += projectPluginsActiveWorkCount(runtime.store, runtime.project_id);
    return count;
  }

  projectPluginInstalls(projectId: string): readonly PluginInstanceRecord[] {
    return runningProjectPluginInstalls(this.host.openRuntimes(), this.catalog.home, projectId);
  }
}

function runningProjectPluginInstalls(runtimes: readonly MolisWorkProjectRuntime[], home: string | undefined, projectId: string): readonly PluginInstanceRecord[] {
  const runtime = runtimes.find(item => item.project_id === projectId);
  if (!runtime || !runtime.store.db.open) return [];
  const records = pluginInstallRecords(runtime.store.db).list();
  if (!home) return records;
  const platforms = [...currentProjectPluginPlatforms(runtime.store, projectId), currentInstalledPluginHost(runtime.store, projectId)?.platform];
  const running = new Set(platforms.flatMap(platform => platform?.supervisor.states().flatMap(state => state.status === "running" && state.install_id ? [state.install_id] : []) ?? []));
  return records.filter(record => running.has(record.install_id));
}

/** This synchronous preflight closes its own ledger before throwing; no Host business resource exists yet. */
function prepareHostMemoryHome(host: MolisWorkLocalHost, home: string | undefined) {
  if (!home) return;
  const owner = ensureHomeStorageOwner(host, home, preflightMemoryHome);
  try { prepareMemoryHome(path.resolve(home), owner); return { home: resolveConfiguredHome(home), owner }; }
  catch (error) { releaseHomeStorageOwner(host); throw error; }
}

export function createMolisWorkLocalHost(options: MolisWorkLocalHostOptions = {}): MolisWorkLocalHost {
  const resolved = options.homeDirectory === undefined ? options : { ...options, homeDirectory: resolveConfiguredHome(options.homeDirectory) };
  const host = new MolisWorkLocalHost(resolved);
  if (resolved.homeDirectory) registerProjectRuntimeOwner(host, path.resolve(resolved.homeDirectory));
  return host;
}

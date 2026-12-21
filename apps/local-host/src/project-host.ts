import path from "node:path";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, actionErrorFromAvailability, type ActionCallContext, type ActionDefinition, type ActionReference, type ActionSubject, type ActionView, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectClient, LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, isDirectHuman, permissionSubjectOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { refuseCall, type ActionSelection } from "@molis-ai/molis-work-kernel";
import type { DeclaredSceneRule } from "@molis-ai/molis-work-module-judgment-rules";
import { assertStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { ActionCallLog } from "./action-call-log.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { agentRuntimeDirectory } from "./host-log.js";
import { assistantStoreFor, type SharedAssistantStore } from "./assistant/assistant-store.js";
import type { AutomationOfferHooks } from "./automation-recommendations.js";
import { automationRecommendationProvider, type RecommendationEntry } from "./automation-recommendations.js";
import { AutomationRecommender } from "./automation-recommender/index.js";
import type { ConnectorMcpDirectory, ProjectMcpManagementPort } from "./connectors/outbound-mcp.js";
import { DraftReferences } from "./contextual/contextual-service.js";
import { evaluationEnabled } from "./evaluation/host.js";
import { bindPluginCatalog, type PluginFixture } from "./home-side.js";
import { catalogCallGate, ensureHomeStorageOwner, releaseHomeStorageOwner, retainInitializationCleanup } from "./home-storage-lifetime.js";
import type { HostCompleteText } from "./host-complete-text.js";
import { hostErrors } from "./host-log.js";
import { hostLog, repeatingFailure } from "./host-log.js";
import { releaseInstalledPlugins } from "./installed-plugin-host.js";
import type { SystemFunctionsActions } from "./judgment-rules-actions.js";
import type { FunctionsHostOptions, SubjectOfferSource } from "./judgment-rules-host.js";
import type { HostActionClient, HostSceneClient } from "./local-host-project-line.js";
import { LocalHost, type HostCapabilityHandler, type LocalHostOptions } from "./local-host.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext, registerPreparedHostClient } from "./local-web-actions.js";
import { mainlinePresentations } from "./mainline-actions.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import { createHostObservation, hostObservationPorts, type HostObservation } from "./observation-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { catalogWorkspaceRoots, createHostPermissions, hostEnabledPlugins, recordEnabledPluginConsent, servicePermission, type EnabledPlugins, type HostPermissions } from "./permission-host.js";
import type { PlacementHost } from "./placement-actions.js";
import { platformActions, platformScenes } from "./platform-identities.js";
import { withPreparedActions } from "./plugin-actions-client.js";
import { resolveConfiguredHome } from "./product-home.js";
import { registerProjectCapabilities, type PrepareProjectDirectory, type WorkspacePathCheck } from "./project-capabilities.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { registerProjectRuntimeOwner } from "./project-deleted-hooks.js";
import {
  buildAutomationRecommendationEntry, buildPlatformProviders, closeLocalHostResources, completeHostSubjectOfferTargets,
  countHostActiveWork, createHostRuntimeOptions, createHostSceneClient, filterHostOverviewReadable, holdHostAuthorizationProject,
  hostCallReports, initializeHomeCoreServices, listHostClosedProjects, listHostPartitions, listHostProjectPluginInstalls,
  mountHostEvaluation, readHostAssistantFolders, readHostAuthorizationFolder, readHostProjectPluginReach, registerHostBesidePlugins,
  registerHostPlatformProviders, resolveHostProjectPluginReach, sleepHostProjectIfIdle, startHomeBackgroundServices,
  type HostWebCatalogBinding, type LocalHostAssemblyContext,
} from "./project-host-providers.js";
import { prepareProjectActionDirectory, projectActionInstallationsIn, withPreparedProject, type ProjectPluginHost } from "./project-plugin-ports.js";
import { releaseProjectPlugins } from "./project-plugins.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import type { SearchHost } from "./search-actions.js";
import { createHostSessions, type HostSessions } from "./sessions-actions.js";
import type { HostSessionsOptions } from "./sessions-ports.js";
import type { ShelfPart } from "./shelf-part.js";
import type { SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { projectSurfaceHome } from "./surface-home-http.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { projectSurfaceContext, projectSurfacePosition, projectSurfaceSearch } from "./surface-project-read.js";
import { inLanguagePreview } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { createWebCatalogAccess } from "./web-routing.js";

/** One open project: its library, and the library's one 成果库 and process items (D3). */
export interface MolisWorkProjectRuntime extends ProjectVersionStores {
  store: LocalProjectDatabase;
  /** Which project this runtime serves. Capabilities scope their answers to it. */
  project_id: string;
}

/** Synchronization observes only already-open project instances and never starts or activates a stopped one. */
export function projectSyncAccess(host: LocalHost<MolisWorkProjectRuntime>) {
  return Object.freeze({
    directoryGeneration: () => host.capabilities.generation(),
    withExistingProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>): Promise<Result | null> {
      return host.withExistingRuntime(reference, operation);
    },
    isProjectBusy(storageKey: string): boolean { return host.isProjectBusy(storageKey); },
  });
}

export interface MolisWorkLocalHostOptions {
  clock?: () => Date;
  /** Authenticated space policy. An embedding with narrower project or AI access supplies its live judgment here. */
  overviewProjectAccess?(caller: ActionCallContext, partitionId: string): boolean;
  instanceId?: string;
  homeDirectory?: string;
  functions?: FunctionsHostOptions;
  sessions?: HostSessionsOptions;
  /** Shared text provider injection; null explicitly disables model completion. */
  completeText?: HostCompleteText | null;
  /**
   * Plugins that exist only for a test or a probe: the Host runs them in process, beside the shipped ones, in every project's
   * partition's group instance (batch 109-3). Never `host` trust (they register under their installation id), and never sandboxed; one may be given a
   * library in the Home, as a start-list entry gives one to a shipped plugin. Production composition passes none. They are registered per
   * Home and read when a project's platform starts (`home-side.ts`). `installed`: definitions the test installs into the Host's
   * Runtimes itself (`runtime.install`, `platform.start`) rather than starting from a list; a set it fills before it does, so the
   * Runtime admits exactly those objects to the process (S-75 ⑥). No production code passes `pluginFixtures` (RAC-995).
   */
  pluginFixtures?: { project?: readonly PluginFixture[]; installed?: ReadonlySet<PluginDefinition> };
  /**
   * The folder of the packages the release ships uninstalled. Left out, the release's own (`bundledPackagesDirectory`, beside the Host's
   * code); only a test gives another, and no production code passes one (S-bundled-packages).
   */
  bundledPluginsDirectory?: string;
  /** Tests only: the folder of Skill packs that come with the system, in place of the build output's. */
  systemSkillsDirectory?: string;
  /**
   * Whether the Home mounts the evaluation (`system.evaluation`, the `evaluation.*` actions; BLIND-26): it is for development and CI, so a
   * person's Home leaves it out and makes nothing for it at startup. Left out, `MOLIS_WORK_ENABLE_EVALUATION=1` turns it on; the evaluation
   * scripts pass `true`. Without it a deleted project's evaluation rows still go with the Home's observation block.
   */
  evaluation?: boolean;
  /** An evaluation room's alone: the platform actions whose answers a question holds (`LocalHostOptions.recordedAnswer`). */
  recordedAnswer?: LocalHostOptions<MolisWorkProjectRuntime>["recordedAnswer"];
  /**
   * While this Host never binds a catalog, every plugin the app ships counts as a member of its partitions. Only for a Host whose Home
   * never has a catalog, so nothing there was ever switched off and C-09 is not at stake: a test's, the one that seeds a demo project in a
   * fresh temporary Home, and the plugin-development door's on its own development Home. Left out, a partition whose membership cannot
   * be read (no catalog bound yet, the Home side already released while closing, or a bound catalog that does not list the project)
   * starts no plugin the app ships or installed package and stops none (C-09); a bound catalog always wins over it. In production only `demo-seed.ts` and `local-plugin-development.ts` pass it; no Host that serves
   * a person's Home (web, MCP, CLI, desktop) does (RAC-995, `tests/plugin-in-process-call-sites.test.ts`).
   */
  membersWithoutCatalog?: "every shipped plugin";
  sceneAvailability?: LocalHostOptions<MolisWorkProjectRuntime>["sceneAvailability"];
  actionAvailability?: LocalHostOptions<MolisWorkProjectRuntime>["actionAvailability"];
  onRuntimeOpen?: (reference: LocalHostProjectReference) => void;
  onRuntimeClose?: (reference: LocalHostProjectReference) => void;
  /** Web composition supplies an empty prefix for its explicit standalone project; catalog projects use /projects/<id>. */
  projectRoutePrefix?(projectId: string): string;
  /**
   * Resolves the workspace a project is bound to. The catalog lives at the Home
   * level, above a single project's database, so the composition supplies it.
   *
   * Left out, the workspace Capability is **not registered at all**: a Plugin
   * then sees it as unavailable, which is true, instead of an answer of "no
   * workspace", which would not be.
   */
  workspacesFor?: (projectId: string) => readonly ProjectWorkspaceRef[] | Promise<readonly ProjectWorkspaceRef[]>;
  /** The project's output directory: where what names no folder reads, writes and runs (SSC-17). */
  workspaceFor?: (projectId: string) => ProjectWorkspaceRef | null | Promise<ProjectWorkspaceRef | null>;
  /** The project's folders with their roles (`projects.directories.get@1`): only the output is written or run in (SSC-15, user 2026-11-08). */
  directoriesFor?: (projectId: string) => ProjectDirectories | Promise<ProjectDirectories>;
  /**
   * Before a folder of the project is touched on disk (specs/shared-sources-and-surfaces §3 「碰磁盘的调用方」): `write` for what writes or
   * starts a process there, `read` for what only reads. It checks a default location and, for `write`, makes it.
   */
  prepareDirectory?: PrepareProjectDirectory;
  /** The native terminal a Character launch starts in; the web entry owns it and supplies it once it is up. */
  characterSpawn?: (request: PtySpawnRequest) => PtySpawnResult;
}

/** The project composition owner: one database and application per Host runtime. */
export class MolisWorkLocalHost {
  private readonly shelfStart = repeatingFailure("shelf", "start_failed");
  readonly assistantStore?: SharedAssistantStore;
  private readonly host: LocalHost<MolisWorkProjectRuntime>;
  private readonly draftReferences = new DraftReferences();
  private readonly besidePartitions = new Map<string, Set<EnabledPlugins>>();
  readonly synchronization: ReturnType<typeof projectSyncAccess>;
  readonly surfaceHome: ReturnType<typeof projectSurfaceHome>;
  readonly surfacePosition: ReturnType<typeof projectSurfacePosition>;
  readonly surfaceSearch: ReturnType<typeof projectSurfaceSearch>;
  readonly surfaceOperation: ReturnType<typeof projectSurfaceContext>;
  readonly projectCatalogActions: ReturnType<typeof registerHostPlatformProviders>;
  private stopShellEvents?: () => void;
  private personalPlanningHome?: string;
  readonly connectorMcp?: ConnectorMcpDirectory;
  readonly projectMcp: ProjectMcpManagementPort = {
    library: async () => this.agents?.service.mcpLibrary(),
    refresh: async owner => { if (!this.agents) throw new Error("Project MCP runtime is not configured"); await this.agents.service.refreshExternalMcp(owner); },
  };
  private catalogRunner?: LocalWebCatalogRunner;
  private readonly catalogCalls = catalogCallGate();
  private webCatalog?: HostWebCatalogBinding;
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
  private permissionHome?: { home: string; permissions: HostPermissions };
  private homelessPermissions?: HostPermissions;
  private activeWorkspaceRoots?: { readonly partitionId: string; readonly workspaceId: string; readonly roots: readonly string[] };
  private readonly callReports = hostCallReports(this, () => this.personalPlanningHome);
  private readonly subjectOfferRules = new Map<string, DeclaredSceneRule>();
  private subjectOffersCompleted = "";
  private readonly stopJoinedRuleRefresh?: () => void;
  private readonly dueWokenPartitions = new Set<string>();

  readonly registerAction: <Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<MolisWorkProjectRuntime, Input, Output>) => () => void = (definition, handler) => this.host.registerAction(definition, handler);
  readonly client: (reference: LocalHostProjectReference) => LocalHostProjectClient = reference => this.host.client(reference);
  readonly syncActionClient: LocalHost<MolisWorkProjectRuntime>["syncActionClient"] = reference => this.host.syncActionClient(reference);
  readonly localPersonContext: (reference?: LocalHostProjectReference, signal?: AbortSignal) => Promise<ActionCallContext> = (reference, signal) => localWebActionContext(this, reference, LOCAL_OWNER_PERMISSIONS, signal);
  readonly inspectActionMetadata: LocalHost<MolisWorkProjectRuntime>["inspectActionMetadata"] = (caller, reference, select) => this.host.inspectActionMetadata(caller, reference, select);
  readonly inspectOneActionMetadata: LocalHost<MolisWorkProjectRuntime>["inspectOneActionMetadata"] = (caller, action, reference) => this.host.inspectOneActionMetadata(caller, action, reference);
  readonly inspectSceneMetadata: LocalHost<MolisWorkProjectRuntime>["inspectSceneMetadata"] = (caller, reference) => this.host.inspectSceneMetadata(caller, reference);
  readonly holdRequiredScene: LocalHost<MolisWorkProjectRuntime>["holdRequiredScene"] = (caller, scene, providerId, reference) => this.host.holdRequiredScene(caller, scene, providerId, reference);
  readonly prepareActionReview: LocalHost<MolisWorkProjectRuntime>["prepareActionReview"] = (caller, view, input, project, related) => this.host.prepareActionReview(caller, view, input, project, related);
  readonly inspectRegisteredActions: LocalHost<MolisWorkProjectRuntime>["inspectActions"] = (caller, reference) => this.host.inspectActions(caller, reference);
  readonly mainlinePresentations: (project: string, client: BoundActionClient, subjects: ActionSubject[], signal: AbortSignal) => ReturnType<typeof mainlinePresentations> = (project, client, subjects, signal) => mainlinePresentations(this.plugins, project, client, subjects, signal);
  readonly projectActionInstallations: (project: LocalHostProjectReference) => Promise<ReturnType<typeof projectActionInstallationsIn> | null> = project => this.host.withExistingRuntime(project, runtime => projectActionInstallationsIn(runtime, this));
  readonly automationRecommendationEntry: (reference: LocalHostProjectReference, scan: boolean, assistant?: AutomationOfferHooks) => Promise<RecommendationEntry> = (reference, scan, assistant) => buildAutomationRecommendationEntry(this, this.host, this.plugins, this.webCatalog, this.recommendations, reference, scan, assistant);
  readonly holdAuthorizationProject: (reference: LocalHostProjectReference) => () => void = reference => holdHostAuthorizationProject(this.host, this.webCatalog, reference);
  readonly assistantFolders: (projectId: string, selected?: string) => ReturnType<typeof readHostAssistantFolders> = (projectId, selected) => readHostAssistantFolders(this.webCatalog, this.checkWorkspacePath, projectId, selected);
  readonly readAuthorizationFolder: (projectId: string, workspaceId: string) => ReturnType<typeof readHostAuthorizationFolder> = (projectId, workspaceId) => readHostAuthorizationFolder(this.host, this.webCatalog, projectId, workspaceId);
  readonly recordPersonEnabledConsent: (projectId: string, enabled: readonly string[]) => Promise<void> = async (projectId, enabled) => { this.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, enabled); };
  readonly runsPluginsBeside: (projectId: string, plugins: EnabledPlugins) => () => void = (projectId, plugins) => registerHostBesidePlugins(this.besidePartitions, projectId, plugins);
  readonly actionRegistry: (reference?: LocalHostProjectReference) => SurfaceInstallRegistry = reference => this.host.actionRegistry(reference);
  readonly currentProjectPluginReach: (partitionId: string) => ((pluginId: string) => boolean | undefined) | undefined = partitionId => readHostProjectPluginReach(this.webCatalog, partitionId);
  readonly partitionSyncMember: (partitionId: string, pluginId: string) => boolean = (partitionId, pluginId) => this.currentProjectPluginReach(partitionId)?.(pluginId) === true;
  readonly overviewReadable: (caller: ActionCallContext, candidates: readonly string[]) => readonly string[] = (caller, candidates) => filterHostOverviewReadable(this.webCatalog, this.options, caller, candidates);
  readonly overviewHome: () => string | undefined = () => this.catalogRunner ? this.personalPlanningHome : undefined;
  readonly partitions: () => Promise<Array<{ project_id: string; display_name: string }>> = () => listHostPartitions(this.personalPlanningHome, this.catalogRunner);
  readonly closedProjects: () => Promise<LocalHostProjectReference[]> = () => listHostClosedProjects(this.host, this.personalPlanningHome, this.catalogRunner);
  readonly quietly: <T>(work: () => T) => T = work => this.host.quietly(work);
  readonly projectRest: LocalHost<MolisWorkProjectRuntime>["projectRest"] = storageKey => this.host.projectRest(storageKey);
  readonly observeProjectActivity: (reference: LocalHostProjectReference, lifetime: AbortSignal) => AbortSignal = (reference, lifetime) => this.host.observeProjectActivity(reference, lifetime);
  readonly projectUnused: (reference: LocalHostProjectReference) => Promise<void> = reference => this.host.projectUnused(reference.storage_key);
  readonly lifecycle: () => LocalHostStatus["state"] = () => this.closing.started && this.host.lifecycle() === "running" ? "closing" : this.host.lifecycle();
  readonly projects: () => LocalHostStatus["projects"] = () => this.host.projects();
  readonly activeWorkCount: () => number = () => countHostActiveWork(this.host);
  readonly projectPluginInstalls: (projectId: string) => readonly PluginInstanceRecord[] = projectId => listHostProjectPluginInstalls(this.host, this.personalPlanningHome, projectId);
  readonly projectPluginReach: (projectId: string) => Promise<(pluginId: string) => boolean | undefined> = projectId => resolveHostProjectPluginReach(this.personalPlanningHome, this.catalogRunner, projectId);
  readonly status: () => LocalHostStatus = () => this.host.status();

  private readonly checkWorkspacePath: WorkspacePathCheck = ({ projectId, workspaceId, folders, caller, resourcePath }) => {
    const service = this.permissions?.service;
    if (!service) return undefined;
    const roots = folders.filter(item => item.workspace_id === workspaceId && item.realpath_verified).map(item => item.canonical_path);
    const previous = this.activeWorkspaceRoots;
    this.activeWorkspaceRoots = { partitionId: projectId, workspaceId, roots };
    try { return service.check({ scope: { kind: "partition", partitionId: projectId }, subject: permissionSubjectOf(caller.principal), caller, capability: capability.dirRead(workspaceId), effect: "read", resourcePath }); }
    finally { this.activeWorkspaceRoots = previous; }
  };

  constructor(private readonly options: MolisWorkLocalHostOptions = {}) {
    if (options.homeDirectory !== undefined) { options = { ...options, homeDirectory: resolveConfiguredHome(options.homeDirectory) }; this.options = options; }
    const homeStorage = prepareHostMemoryHome(this, options.homeDirectory);
    const readCatalog: SurfaceHomeCatalogReader = operation => this.webCatalog?.access.read(operation);
    try {
      const home = options.homeDirectory;
      this.personalPlanningHome = home ? resolveConfiguredHome(home) : undefined;
      const catalogOwner = () => this.personalPlanningHome && this.catalogRunner ? { home: this.personalPlanningHome, run: this.catalogRunner } : undefined;
      if (home) { this.callLog = new ActionCallLog(home); this.recommendations = new AutomationRecommender(home); }
      const assembly: LocalHostAssemblyContext = {
        localHost: this, host: () => this.host, options, homeStorage, readCatalog, catalogOwner, checkWorkspacePath: this.checkWorkspacePath,
        draftReferences: this.draftReferences, callReports: this.callReports, subjectOfferRules: this.subjectOfferRules, ownerClosing: () => !!this.closing.started,
        webCatalog: () => this.webCatalog, catalogRunner: () => this.catalogRunner, agents: () => this.agents?.service, systemFunctions: () => this.systemFunctions,
        completeTargets: (offers: readonly SubjectOfferSource[], manifestsChanged = false) => {
          if (home) this.subjectOffersCompleted = completeHostSubjectOfferTargets(home, this.subjectOfferRules, offers, this.subjectOffersCompleted, this.systemFunctions, manifestsChanged);
        },
        closeRuntime: (runtime, reference) => { this.systemFunctions?.closeProject(reference.project_id); return closeProjectRuntime(runtime, () => options.onRuntimeClose?.(reference)); },
      };
      this.host = new LocalHost({ instanceId: options.instanceId, reservedSystemActions: platformActions(), reservedSystemScenes: platformScenes(), ...createHostRuntimeOptions(assembly) });
      if (home) {
        this.observation = createHostObservation(home, hostObservationPorts(home, this, this.host, () => this.catalogRunner));
        this.sessions = createHostSessions(home, () => this.catalogRunner, () => this.search?.clearProvider(SESSIONS_PROVIDER_ID, null), { clock: options.clock, ...options.sessions });
      }
      this.synchronization = projectSyncAccess(this.host);
      this.surfaceHome = projectSurfaceHome(this.host, this, home, readCatalog);
      const position = projectSurfaceContext(this.host, this, home, readCatalog);
      this.surfaceOperation = position; this.surfacePosition = projectSurfacePosition(position); this.surfaceSearch = projectSurfaceSearch(position);
      let createSystemFunctions: (() => SystemFunctionsActions) | undefined;
      if (home) {
        this.assistantStore = assistantStoreFor(home);
        const core = initializeHomeCoreServices(home, assembly);
        this.stopShellEvents = core.stopShellEvents; this.shelf = core.shelf; this.stopJoinedRuleRefresh = core.stopJoinedRuleRefresh; createSystemFunctions = core.createSystemFunctions;
      }
      if (homeStorage) this.ensureHomePermissions(homeStorage.home, homeStorage.owner);
      else this.homelessPermissions = createHostPermissions(undefined, enabledPluginsFor(this.host, () => this.shelf, this.besidePartitions), { workspaceRoots: this.workspaceRootsFor(undefined) });
      if (createSystemFunctions) this.systemFunctions = createSystemFunctions();
      this.plugins = { host: this.host, localHost: this, options: this.options, ownerClosing: () => !!this.closing.started, agents: () => this.agents?.service, shelf: () => this.shelf, catalog: () => this.catalogRunner, servicePermits: projectId => servicePermission(() => this.permissions?.service, projectId) };
      const platform = buildPlatformProviders(assembly, this.plugins, this.recommendations, this.assistantStore, this.projectMcp, () => this.connectorMcp);
      const workspaceProviders = registerProjectCapabilities(this.host, { workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor, prepareDirectory: options.prepareDirectory, checkWorkspacePath: this.checkWorkspacePath }, home);
      this.projectCatalogActions = registerHostPlatformProviders(this.host, platform, catalogOwner, () => this.prepareHomeActions(), this.callReports, [...workspaceProviders, ...(this.recommendations ? [automationRecommendationProvider()] : [])], (caller, enabled) => this.recordEnabledConsent(caller, enabled));
      if (evaluationEnabled(options)) this.mountEvaluation();
      if (home) {
        const bg = startHomeBackgroundServices(home, assembly, this.plugins, this.dueWokenPartitions);
        this.connectorMcp = bg.connectorMcp; this.search = bg.search; this.placement = bg.placement;
      }
      registerPreparedHostClient(this, reference => withPreparedActions(
        reference ? this.host.actionClient(reference) : this.host.homeActionClient(),
        async () => { if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" }); },
        (caller, action, error) => refuseCall(this.callReports, caller, action, error),
      ));
    } catch (error) { throw retainInitializationCleanup(error, () => this.close(), "initialization_cleanup_failed"); }
  }

  get permissions(): HostPermissions | undefined { return this.permissionHome?.permissions ?? this.homelessPermissions; }
  get instanceId(): string { return this.host.instanceId; }

  private workspaceRootsFor(home: string | undefined): (partitionId: string, workspaceId?: string) => readonly string[] {
    const catalogRoots = home ? catalogWorkspaceRoots(home) : undefined;
    return (partitionId, workspaceId) => {
      const active = this.activeWorkspaceRoots;
      if (active && active.partitionId === partitionId && (workspaceId === undefined || active.workspaceId === workspaceId)) return active.roots;
      return catalogRoots ? catalogRoots(partitionId, workspaceId) : [];
    };
  }

  async holdMcpTool(view: ActionView) { return view.provider.kind === "mcp" ? this.agents?.service.holdExternalMcpTool(view) : this.connectorMcp?.holdTool(view); }

  ensureHomePermissions(homeDirectory: string, owner: StorageOwner): HostPermissions {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const home = resolveConfiguredHome(homeDirectory);
    if (this.permissionHome) {
      if (this.permissionHome.home !== home) throw new ActionError("actions.home_mismatch", "Permission service belongs to another home", { text_key: "common.error.forbidden" });
      return this.permissionHome.permissions;
    }
    assertStorageOwner(agentRuntimeDirectory(home), owner);
    const permissions = createHostPermissions(home, enabledPluginsFor(this.host, () => this.shelf, this.besidePartitions), { workspaceRoots: this.workspaceRootsFor(home) });
    this.permissionHome = { home, permissions };
    const homeless = this.homelessPermissions; this.homelessPermissions = undefined; homeless?.close();
    return permissions;
  }

  ensureWebCatalog(home: string, open: Parameters<typeof createWebCatalogAccess>[1]) {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const { canonicalHome, storageOwner } = hostCatalogOwner(this, home);
    if (!this.webCatalog) prepareMemoryHome(canonicalHome, storageOwner);
    return (this.webCatalog ??= { home: canonicalHome, access: createWebCatalogAccess(canonicalHome, opts => open({ ...opts, storageOwner })) }).access;
  }

  configurePersonalPlanning(home: string, withCatalog: LocalWebCatalogRunner): LocalWebCatalogRunner {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const canonicalHome = resolveConfiguredHome(home);
    if (this.personalPlanningHome && this.personalPlanningHome !== canonicalHome) throw new ActionError("actions.scope_mismatch", "Personal planning cannot bind to another home", { text_key: "common.error.forbidden" });
    const { storageOwner } = hostCatalogOwner(this, canonicalHome);
    this.personalPlanningHome = canonicalHome;
    this.catalogRunner = (opts, operation) => this.catalogCalls.run(() => withCatalog({ ...opts, storageOwner }, operation));
    bindPluginCatalog(this, canonicalHome, this.catalogRunner);
    void existingPartitionPluginHost(canonicalHome)?.refreshOpen().catch(error => hostLog.warn("plugins", "partition_refresh_after_catalog_failed", error));
    return this.catalogRunner;
  }

  ensureAgentService(homeDirectory: string, create: (owner: StorageOwner) => AgentHostComposition, beforeAcquire?: (home: string) => void): AgentHostComposition {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const home = resolveConfiguredHome(homeDirectory), owner = ensureHomeStorageOwner(this, home, beforeAcquire);
    return (this.agents ??= { home, service: create(owner) }).service;
  }

  actionClient(reference: LocalHostProjectReference, preparePlugins = true): HostActionClient {
    return withPreparedActions(this.host.actionClient(reference), async caller => {
      if (preparePlugins) await this.prepareProjectPlugins(reference, caller);
      caller.signal?.throwIfAborted();
      await this.prepareHomeActions();
    }, (caller, action, error) => refuseCall(this.callReports, caller, action, error));
  }

  homeActionClient(): HostActionClient {
    return withPreparedActions(this.host.homeActionClient(), () => this.prepareHomeActions(), (caller, action, error) => refuseCall(this.callReports, caller, action, error));
  }

  sceneClient(reference?: LocalHostProjectReference): HostSceneClient { return createHostSceneClient(this.host.sceneClient(reference), () => this.prepareHomeActions()); }
  async inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) { await this.prepareInspection(caller, reference); return this.host.inspectActionMetadata(caller, reference); }

  async refuseUnlistedAction(caller: ActionCallContext, project: LocalHostProjectReference | undefined, match: ActionSelection): Promise<void> {
    await this.prepareInspection(caller, project);
    const rows = this.host.refusedActionViews(caller, project, match), target = rows.length === 1 ? rows[0] : undefined;
    if (target) await refuseCall(this.callReports, caller, { capability_id: target.capability_id, provider_id: target.provider.provider_id }, actionErrorFromAvailability(target.availability));
  }

  async inspectPreparedOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) { await this.prepareInspection(caller, reference); return this.host.inspectOneActionMetadata(caller, action, reference); }
  async inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference) { await this.prepareInspection(caller, reference); return this.host.inspectActions(caller, reference); }

  private async prepareInspection(caller: ActionCallContext, reference?: LocalHostProjectReference): Promise<void> {
    caller.signal?.throwIfAborted(); await this.prepareHomeActions(); caller.signal?.throwIfAborted();
    if (reference) await this.prepareProjectPlugins(reference, caller); caller.signal?.throwIfAborted();
  }

  private async prepareProjectPlugins(reference: LocalHostProjectReference, caller: ActionCallContext): Promise<void> {
    caller.signal?.throwIfAborted();
    if (caller.project_id !== reference.project_id.trim()) throw new ActionError("actions.scope_mismatch", "Call context does not match the project", { text_key: "common.error.forbidden" });
    this.dueWokenPartitions.delete(reference.project_id.trim());
    return prepareProjectActionDirectory(this.plugins, reference, caller.signal);
  }

  private async prepareHomeActions(): Promise<void> {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    if (inLanguagePreview()) return;
    await this.shelf?.ready().then(() => this.shelfStart.worked("shelf"), error => this.shelfStart.failed("shelf", error));
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    this.systemFunctions?.refresh();
  }

  recordEnabledConsent(caller: PermissionCaller, enabled: readonly string[]): void {
    const service = this.permissions?.service;
    if (service && isDirectHuman(caller)) recordEnabledPluginConsent(service, this.permissionHome?.home ?? this.options.homeDirectory, caller, enabled);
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

  sleepIfIdle(reference: LocalHostProjectReference, idleMs: number): Promise<boolean> { return sleepHostProjectIfIdle(this, this.host, this.dueWokenPartitions, reference, idleMs); }

  mountEvaluation(): void {
    const home = this.options.homeDirectory;
    if (!home || this.evaluationMounted) return;
    this.evaluationMounted = true;
    mountHostEvaluation(this, this.host, home, this.options, () => this.catalogRunner);
  }

  close(): Promise<void> {
    return closeLocalHostResources(this, this.closing, {
      host: this.host, options: this.options, personalPlanningHome: this.personalPlanningHome,
      stopJoinedRuleRefresh: this.stopJoinedRuleRefresh, stopShellEvents: this.stopShellEvents,
      draftReferences: this.draftReferences, systemFunctions: this.systemFunctions, agents: this.agents,
      catalogCalls: this.catalogCalls, webCatalog: this.webCatalog,
    });
  }
}

function enabledPluginsFor(host: LocalHost<MolisWorkProjectRuntime>, shelf: () => ShelfPart | undefined, besidePartitions: Map<string, Set<EnabledPlugins>>) {
  return hostEnabledPlugins({ projects: host, shelf, beside: partitionId => [...besidePartitions.get(partitionId) ?? []] });
}

function hostCatalogOwner(host: MolisWorkLocalHost, home: string) {
  const canonicalHome = resolveConfiguredHome(home);
  return { canonicalHome, storageOwner: ensureHomeStorageOwner(host, canonicalHome, preflightMemoryHome) };
}

/**
 * Releases a project's owners (authoring and preview, installed plugins, the project's other plugins) and closes its
 * database. Every step runs even when an earlier one fails: the Host forgets the project afterwards, so a skipped step
 * would leave its instances and the SQLite handle alive for good. The failures are reported once everything ran. The Home
 * instances' jobs kept in the project stop with it (PG-038); the project's own instances stop with their whole activation.
 */
async function closeProjectRuntime(runtime: MolisWorkProjectRuntime, closed: () => void): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => unknown) => { try { await step(); } catch (error) { failures.push(error); } };
  for (const release of [releaseInstalledPlugins, releaseProjectPlugins]) await attempt(() => release(runtime.store, runtime.project_id));
  await attempt(() => runtime.store.close());
  await attempt(closed);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Multiple project shutdown steps failed");
}

/** This synchronous preflight closes its own ledger before throwing; no Host business resource exists yet. */
function prepareHostMemoryHome(host: MolisWorkLocalHost, home: string | undefined) {
  if (!home) return;
  const owner = ensureHomeStorageOwner(host, home, preflightMemoryHome);
  try { prepareMemoryHome(path.resolve(home), owner); return { home: resolveConfiguredHome(home), owner }; }
  catch (error) { releaseHomeStorageOwner(host); throw error; }
}

export function createMolisWorkLocalHost(options: MolisWorkLocalHostOptions = {}): MolisWorkLocalHost {
  // Where the Host starts: its Home is the real path from here on, the one every service it hands the Home to compares with.
  const resolved = options.homeDirectory === undefined ? options : { ...options, homeDirectory: resolveConfiguredHome(options.homeDirectory) };
  const host = new MolisWorkLocalHost(resolved);
  if (resolved.homeDirectory) registerProjectRuntimeOwner(host, path.resolve(resolved.homeDirectory));
  return host;
}

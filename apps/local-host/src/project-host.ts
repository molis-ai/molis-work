import { resolveActionAccount } from "./connectors/action-account.js";
import { artifactDocumentAuthority } from "./artifact-document-authority.js";
import { mainlinePresentations } from "./mainline-presentations.js";
import { platformActions, platformScenes } from "./platform-identities.js";
import { overviewReadProvider } from "./overview-actions.js";
import { inLanguagePreview } from "./web-locale.js";
import { DraftReferences } from "./contextual/draft-references.js";
import { skillCatalogProviderFor } from "./agent-definitions/skill-catalog-host.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { kitProviders } from "./kit-actions.js";
import { mainlineHost, mainlineProvider } from "./mainline-actions.js";
import { mainlineHeldReviews } from "./mainline-held-reviews.js";
import { computerHolderFor } from "./computer/computer-surfaces.js";
import { acceptanceProvider } from "./acceptance-actions.js";
import { resolveHostProjectReference } from "./acceptance-http.js";
import { withConnectorsKitReport } from "./kit-mcp-reports.js";
import { accountActionProvider } from "@molis-ai/molis-work-service-account";
import { pluginStudioActionProvider } from "@molis-ai/molis-work-plugin-studio";
import { ownerFilesRoot } from "./plugin-sandbox-owner-files.js";
import { pluginStudioAgentFor } from "./plugin-studio-agent.js";
import { closePluginStudioSandbox, pluginStudioSandboxFor } from "./plugin-studio-sandbox.js";
import { releasePluginStudioPageActivation } from "./plugin-studio-surface-page.js";
import { actionErrorFromAvailability, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { accountSessionForHost } from "./account-host.js";
import { projectSyncAccess } from './project-sync-access.js';
import { assertPassiveProjectAvailable } from './passive-sync-execution.js';
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindProjectNotifications } from "./plugin-notification-delivery.js";
import { hostErrors } from "./host-errors.js";
import { closeAssistantService } from "./assistant/assistant-http.js";
import { ensureSystemAgentService, releaseSystemAgentService } from "./system-agent-service.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { bindHomeSide, bindPluginCatalog, releaseHomeSide, type PluginFixture } from "./home-side.js";
import { homeActionProvider } from "./home-actions.js";
import { surfaceActionProvider } from "./surface-actions.js";
import type { SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { projectSurfaceHome } from "./surface-home-http.js";
import { projectSurfaceContext, projectSurfacePosition, projectSurfaceSearch } from "./surface-project-read.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { precompileActionSchemas, refuseCall, type ActionSelection, type CallReports } from "@molis-ai/molis-work-kernel";
import { createConnectorMcpDirectory, type ConnectorMcpDirectory, type ProjectMcpManagementPort } from "./connectors/outbound-mcp.js";
import { projectPluginMembershipActionProvider, openProjectWorkspaceProvider, type ProjectCatalogOwner } from "./project-workspace-actions.js";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { artifactActionProvider } from "./artifact-actions.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { createWebCatalogAccess } from "./web-catalog-access.js";
import { projectPluginJudge } from "./project-action-availability.js";
import { charactersActionProvider } from "./characters-host.js";
import { actionUsagesProvider } from "./action-usage-actions.js";
import { contextOnboardingProvider } from "./context-onboarding-actions.js";
import { agentReviewProvider } from "./agent-review-http.js";
import { assistantPanelProvider } from "./assistant/assistant-http.js";
import { assistantSettingsProvider } from "./assistant/assistant-settings-actions.js";
import { assistantStoreFor, type SharedAssistantStore } from "./assistant/assistant-store.js";
import { assistantDelegationProvider } from "./assistant/assistant-delegation-actions.js";
import { authorizationManagementProvider } from "./authorization-management.js";
import { AutomationRecommender } from "./automation-recommender/index.js";
import { automationRecommendationProvider, type RecommendationEntry } from "./automation-recommendations.js";
import { automationAdoptionProvider } from "./automation-adoption.js";
import type { AutomationOfferHooks } from "./automation-proactive.js";
import { assertAutomationProject, automationProjectSnapshot, projectDocumentTakers } from "./automation-project.js";
import { pluginContextProvider } from "./plugin-context-provider.js";
import { projectGuidanceActionProvider } from "./project-guidance-actions.js";
import { automationCandidates } from "./automation-candidates.js";
import { ActionCallLog } from "./action-call-log.js";
import { createHostObservation, hostObservationPorts, type HostObservation } from "./observation-host.js";
import { createHostSessions, type HostSessions } from "./sessions-actions.js";
import type { HostSessionsOptions } from "./sessions-ports.js";
import { SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { connectorAccountActionProvider } from "./connectors/actions.js";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { pluginConsentProvider } from "./installed-plugin-consent-actions.js";
import { pluginInstallProviderFor } from "./plugin-install-composition.js";
import { appearanceForHome, closeHomeAppearance } from "./ui-locale-memory.js";
import { closeHomeExtensionHost } from "./extension-host/home-extension-host.js";
import { closeHomeEvaluation, evaluationEnabled, evaluationForHome } from "./evaluation/host.js";
import { openConfiguredModels } from "./configured-models.js";
import type { HostCompleteText } from "./host-complete-text.js";
import { SystemFunctionsActions } from "./judgment-rules-actions.js";
import type { DeclaredSceneRule } from "@molis-ai/molis-work-module-judgment-rules";
import { completeSceneRuleTargets, registeredSubjectOffers, resolveJoinedRule, seedSceneRules, type FunctionsHostOptions, type SubjectOfferSource } from "./judgment-rules-host.js";
import { onPluginChanged } from "./plugin-manifest-changes.js";
import { admitProviderRules } from "./scene-rule-admission.js";
import { backgroundWorkUnderWay, hostOverviewSource } from "./home-overview.js";
import { currentInstalledPluginHost, installedPluginsStarting, releaseInstalledPlugins } from "./installed-plugin-host.js";
import { prepareProjectActionDirectory, projectActionInstallationsIn, readyAgentHost, withPartitionPluginPorts, withPreparedProject } from "./project-plugin-ports.js";
import fs from "node:fs";
import path from "node:path";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-initialization.js";
import { closeConnectorResources } from "./connectors/store.js";
import { randomUUID } from "node:crypto";
import { assertStorageOwner, LocalSqliteJournal, type StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { resolveConfiguredHome } from "./product-home.js";
import { LocalHost, type HostCapabilityHandler, type LocalHostOptions } from "./local-host.js";
import { ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { openProjectVersionStores, type ProjectVersionStores } from "./project-version-stores.js";
import { LocalProjectDatabase } from "./project-database.js";
import { hostBlueprints } from "./blueprint-host.js";
import { projectRuntimeSettingProvider } from "./project-runtime-setting-actions.js";
import { pluginDataActionProvider } from "./plugin-data-export.js";
import { stateMachineRegistryProvider } from "./state-machine-registry.js";
import { registerProjectCapabilities, type PrepareProjectDirectory, type WorkspacePathCheck } from "./project-capabilities.js";
import { actionPermission, catalogWorkspaceRoots, createHostPermissions, hostEnabledPlugins, recordEnabledPluginConsent, servicePermission, type EnabledPlugins, type HostPermissions } from "./permission-host.js";
import { declarePartitionPlugins, refreshRunningProjectPlugins, releaseProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
import { currentProjectPluginPlatforms, projectPluginsActiveWorkCount, projectPluginsHaveWork } from "./project-plugin-state.js";
import { projectMaterialsProvider } from "./system-materials-actions.js";
import type { LocalHostProjectClient, LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionExecutionContext, type ActionSubject, type BoundActionClient, type ActionClient, type ActionDefinition, type ActionProviderRegistration, type ActionReference, type ActionRegistryPort, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, isDirectHuman, permissionSubjectOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { HostActionClient, HostSceneClient } from "./local-host-types.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { createSearchHost, type SearchHost } from "./search-actions.js";
import { partitionPluginHostFor } from "./partition-plugin-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { createPlacementHost, type PlacementHost, type PlacementProjectRecord } from "./placement-actions.js";
import { isPersonalSpace, personalSpaceTitle } from "./personal-space.js";
import { registerProjectRuntimeOwner } from "./project-deleted-runtime.js";
import { projectDeletedHooksFor } from "./project-deleted-owners.js";
import { installedPluginManifest, installedPluginManifestFor } from "./plugin-installation-directory.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localWebActionContext } from "./local-web-actions.js";
import { ShelfPart } from "./shelf-part.js";
import { pluginPagesFor, retainHostPluginPages } from "./plugin-page-authority.js";
import { shellSubjectReader } from "./attention-http.js";
import { onAttentionChangeOf } from "./attention-changes.js";
import { onPlatformChange } from "./platform-changes.js";
import { settledPluginRefresh } from "./plugin-refresh.js";
import { homePluginActions, withPreparedActions } from "./plugin-actions-client.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { hostLog, logSearchIndexFailure, repeatingFailure } from "./host-log.js";
import { projectApprovalsProvider } from "./project-review-entry.js";
import { commandTierProvider } from "./command-tier-entry.js";
import { catalogCallGate, closeHomeStorageLifetime, ensureHomeStorageOwner, releaseHomeStorageOwner, retainInitializationCleanup } from "./home-storage-lifetime.js";

/** One open project: its library, and the library's one 成果库 and process items (D3). */
export interface MolisWorkProjectRuntime extends ProjectVersionStores {
  store: LocalProjectDatabase;
  /** Which project this runtime serves. Capabilities scope their answers to it. */
  project_id: string;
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

/**
 * The project composition owner: one database and application per Host runtime.
 */
export class MolisWorkLocalHost {
  /** Shelf's start, as each action call sees it: written when it starts failing and again once it has worked since. */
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
  /** Tools of remote MCP connections in 服务连接, as Home actions; absent without a Home. */
  readonly connectorMcp?: ConnectorMcpDirectory;
  readonly projectMcp: ProjectMcpManagementPort = {
    library: async () => this.agents?.service.mcpLibrary(),
    refresh: async owner => {
      if (!this.agents) throw new Error("Project MCP runtime is not configured");
      await this.agents.service.refreshExternalMcp(owner);
    },
  };

  async holdMcpTool(view: import("@molis-ai/molis-work-contracts/platform/actions").ActionView) {
    return view.provider.kind === "mcp" ? this.agents?.service.holdExternalMcpTool(view) : this.connectorMcp?.holdTool(view);
  }
  private catalogRunner?: LocalWebCatalogRunner;
  /** Calls under way through any runner `configurePersonalPlanning` handed out; the Home is released only after they end. */
  private readonly catalogCalls = catalogCallGate();
  private webCatalog?: { home: string; access: ReturnType<typeof createWebCatalogAccess> };
  private evaluationMounted = false;
  private readonly systemFunctions?: SystemFunctionsActions;
  private readonly recommendations?: AutomationRecommender;
  private agents?: { home: string; service: AgentHostComposition };
  private readonly closing: { started?: boolean; completed: Set<string>; attempt?: Promise<void>; work?: Promise<void> } = { completed: new Set() };
  /** Commands that ran in this Home, for the 调用记录 page; absent without a Home directory. */
  readonly callLog?: ActionCallLog;
  readonly observation?: HostObservation; readonly sessions?: HostSessions; // Home work records & external AI sessions; absent without a Home directory.
  private readonly plugins: ProjectPluginHost; // What the plugin-reading services share: the Host, its options, the Agent Host and the Home plugins.
  /** System search over this Home's plugins; absent without a Home directory. */
  readonly search?: SearchHost;
  readonly placement?: PlacementHost;
  /** Shelf, the platform part the Host mounts in its Home (`ShelfPart`, 113-4); none without a Home. */
  readonly shelf?: ShelfPart;
  private permissionHome?: { home: string; permissions: HostPermissions };
  /** The Home's one permission service, available once a Home is bound to the Host. */
  /** A Host with no Home answers from a permission service held in memory until a Home is bound (batch 113 P3: no plugin call goes unasked). */
  private homelessPermissions?: HostPermissions;
  /** Live workspace roots scoped strictly to one synchronous Host UPS path check (`C-03`), never cached across awaits (`C-09`). */
  private activeWorkspaceRoots?: { readonly partitionId: string; readonly workspaceId: string; readonly roots: readonly string[] };
  get permissions(): HostPermissions | undefined { return this.permissionHome?.permissions ?? this.homelessPermissions; }
  private readonly callReports = hostCallReports(this, () => this.personalPlanningHome);
  /** The declared rules of subject-offers scenes, by function key, and the offers they were last completed against (BL-531). */
  private readonly subjectOfferRules = new Map<string, DeclaredSceneRule>();
  private subjectOffersCompleted = "";
  private readonly stopJoinedRuleRefresh?: () => void;
  /** Partitions opened solely by a single-plugin due wakeup without starting their project platform (S-partition-wake-scope). */
  private readonly dueWokenPartitions = new Set<string>();

  constructor(private readonly options: MolisWorkLocalHostOptions = {}) {
    if (options.homeDirectory !== undefined) {
      options = { ...options, homeDirectory: resolveConfiguredHome(options.homeDirectory) };
      this.options = options;
    }
    const homeStorage = prepareHostMemoryHome(this, options.homeDirectory);
    const readCatalog: SurfaceHomeCatalogReader = operation => this.webCatalog?.access.read(operation);
    try {
    this.personalPlanningHome = options.homeDirectory ? resolveConfiguredHome(options.homeDirectory) : undefined;
    const catalogOwner = () => this.personalPlanningHome && this.catalogRunner ? { home: this.personalPlanningHome, run: this.catalogRunner } : undefined;
    if (options.homeDirectory) {
      this.callLog = new ActionCallLog(options.homeDirectory);
      this.recommendations = new AutomationRecommender(options.homeDirectory);
    }
    const documentAuthority = artifactDocumentAuthority(projectId => this.host.openRuntimes().find(runtime => runtime.project_id === projectId));
    this.host = new LocalHost({
      instanceId: options.instanceId,
      reservedSystemActions: platformActions(), reservedSystemScenes: platformScenes(),
      assertProjectAvailable: projectId => { if (options.homeDirectory) assertPassiveProjectAvailable(options.homeDirectory, projectId); },
      actionSettled: this.callReports.settled, actionObserved: this.callReports.observed,
      admitActionProvider: (provider, scenes) => admitProviderRules(options.homeDirectory, provider, scenes),
      ...(options.recordedAnswer ? { recordedAnswer: options.recordedAnswer } : {}),
      pluginPermits: actionPermission(() => this.permissions?.service),
      inputAuthority: (caller, definition, provider, input) => {
        const document = documentAuthority(caller, definition, provider, input);
        if (!definition.action.account) return document;
        if (!options.homeDirectory || document) throw new ActionError("actions.forbidden", "Invalid service action context", { text_key: "common.error.forbidden" });
        return resolveActionAccount(options.homeDirectory, caller, definition, provider, input, this.permissions?.service,
          () => this.host.openRuntimes().find(runtime => runtime.project_id === caller.project_id));
      },
      actionProvidersChanged: (provider, scenes, offersChanged) => {
        this.search?.providerChanged(provider);
        if (!options.homeDirectory || (!scenes?.length && !offersChanged)) return;
        // A scene's own rule is written when the scene is registered, so an installed plugin's rule is there the same way a shipped one is.
        // A rule whose targets are other plugins' offers takes them from what is registered now, and gains the ones registered later (BL-531).
        const offers = registeredSubjectOffers(this.host.capabilities.descriptors(), options.homeDirectory);
        if (scenes?.length) {
          try {
            for (const rule of seedSceneRules(options.homeDirectory, provider, scenes, options.functions, offers)) this.subjectOfferRules.set(rule.rule.function_key, rule);
          } catch (error) { hostLog.warn("functions", "scene_rule_seed_failed", error); }
        }
        this.completeSubjectOfferTargets(options.homeDirectory, offers);
      },
      actionAvailability: options.actionAvailability,
      sceneAvailability: options.sceneAvailability,
      runtimeFactory: {
        open: async (reference) => {
          if (options.homeDirectory) assertPassiveProjectAvailable(options.homeDirectory, reference.project_id);
          if (this.webCatalog) await this.webCatalog.access.withCatalog({homeDirectory:options.homeDirectory}, catalog => { if (catalog.recycle.isRecycled(reference.project_id)) throw hostErrors.project_closing("Cannot open a recycled project", { key: "workbench.project.error.recycled" }); });
          options.onRuntimeOpen?.(reference); await this.observation?.projectOpened(reference.project_id);
          const store = new LocalProjectDatabase(reference.storage_key, { homeStorage });
          const clock = options.clock ?? (() => new Date());
          const versions = openProjectVersionStores(store, clock, projectId => this.search?.changed(ARTIFACTS_PROVIDER_ID, projectId), options.homeDirectory);
          const runtime: MolisWorkProjectRuntime = { store, ...versions, project_id: reference.project_id };
          try {
            // The per-partition plugins' installation records are the Home install table's, for every reader of this partition (batch 107).
            if (options.homeDirectory) partitionPluginHostFor(options.homeDirectory, startPartitionPluginInstance).noteStore(store, reference.project_id);
            const providers: ActionProviderRegistration[] = [], add = (provider: ActionProviderRegistration) => { providers.push(provider); };
            add(surfaceActionProvider({ store, reference, homeDirectory: options.homeDirectory, readCatalog,
              client: this.host.actionClient(reference),
              placement: () => this.placement, now: clock }));
            add(projectRuntimeSettingProvider(reference.project_id, store.db,
              () => this.agents?.service.agentHost.descriptors() ?? [], () => this.agents?.service.ready));
            add(openProjectWorkspaceProvider(runtime, catalogOwner, this.actionClient(reference), clock, options.directoriesFor, this.checkWorkspacePath));
            add(artifactActionProvider(runtime, { ...options, checkWorkspacePath: this.checkWorkspacePath }, this.actionClient(reference)));
            add(projectMaterialsProvider(runtime, this.actionClient(reference), { ...options, checkWorkspacePath: this.checkWorkspacePath }));
            add(projectGuidanceActionProvider(reference.project_id, store.db, clock));
            if (options.homeDirectory) add(charactersActionProvider(runtime, { ...options, homeDirectory: options.homeDirectory }, () => this.agents?.service.charactersCatalog(runtime), () => this.shelf?.records() ?? [], this.permissions?.service));
            if (options.homeDirectory) add(homeActionProvider(options.homeDirectory, reference.project_id,
              { actions: this.actionClient(reference), scenes: this.sceneClient(reference), functions: options.functions, readFunctions: this.systemFunctions?.read, pageDrafts: this.draftReferences,
                projectPlugins: projectId => this.projectPluginReach(projectId) }, (judgment, caller) => {
                new LocalSqliteJournal(store.db).appendEvent({ eventId: `event-${randomUUID()}`, projectId: reference.project_id, actorId: caller.actor_id,
                  objectType: "judgment", objectId: judgment.judgment_id, type: "judgment_completed", reason: judgment.outcome,
                  payload: { judgment_id: judgment.judgment_id }, at: judgment.created_at });
              }));
            await registerProviders(this.host.actionRegistry(reference), providers);
            bindProjectNotifications(store.db, reference.project_id, this.actionClient(reference), options.homeDirectory);
            this.systemFunctions?.openProject(reference.project_id, this.host.actionRegistry(reference));
            return runtime;
          } catch (error) {
            this.systemFunctions?.closeProject(reference.project_id);
            store.close();
            throw error;
          }
        },
        close: (runtime, reference) => {
          this.systemFunctions?.closeProject(reference.project_id);
          return closeProjectRuntime(runtime, () => options.onRuntimeClose?.(reference));
        },
      },
    });
    if (options.homeDirectory) { this.observation = createHostObservation(options.homeDirectory, hostObservationPorts(options.homeDirectory, this, this.host, () => this.catalogRunner)); this.sessions = createHostSessions(options.homeDirectory, () => this.catalogRunner, () => this.search?.clearProvider(SESSIONS_PROVIDER_ID, null), { clock: options.clock, ...options.sessions }); }
    this.synchronization = projectSyncAccess(this.host);
    this.surfaceHome = projectSurfaceHome(this.host, this, options.homeDirectory, readCatalog);
    const position = projectSurfaceContext(this.host, this, options.homeDirectory, readCatalog);
    this.surfaceOperation = position;
    this.surfacePosition = projectSurfacePosition(position);
    this.surfaceSearch = projectSurfaceSearch(position);
    const home = options.homeDirectory;
    if (home) {
      const { pages, release } = retainHostPluginPages(home);
      const unbind = pages.events.bindSubjectReader(shellSubjectReader(this));
      const attention = onAttentionChangeOf(project => pages.events.attention(project));
      const platformChanges = onPlatformChange(home, topic => pages.events.platform(topic));
      this.stopShellEvents = () => { attention(); platformChanges(); unbind(); release(); };
    }
    if (home) this.assistantStore = assistantStoreFor(home);
    if (home) this.shelf = new ShelfPart({ home, actorId: LOCAL_PERSON_ACTOR_ID, ownerClosing: () => !!this.closing.started,
      servicePermits: servicePermission(() => this.permissions?.service, null),
      recordEnabledConsent: async manifest => this.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: null }, [manifest.plugin_uuid]),
      registry: this.host.actionRegistry(), client: homePluginActions(this.host),
      projectArtifacts: projectId => { const open = this.host.openRuntimes().find(runtime => runtime.project_id === projectId);
        return open ? { api: open.artifacts, process: open.processItems } : undefined; } });
    if (homeStorage) this.ensureHomePermissions(homeStorage.home, homeStorage.owner);
    else this.homelessPermissions = createHostPermissions(undefined, this.enabledPlugins(), { workspaceRoots: this.workspaceRootsFor(undefined) });
    if (options.homeDirectory) this.systemFunctions = new SystemFunctionsActions(this.host.actionRegistry(), options.homeDirectory, options.functions ?? {}, caller => {
      const project = caller.project_id ? this.host.projects().find(row => row.project_id === caller.project_id) : undefined;
      if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Judgment directory requires a project runtime", { text_key: "common.error.forbidden" });
      return { actions: project ? this.actionClient(project) : this.homeActionClient(), scenes: this.sceneClient(project), projectId: project?.project_id };
    }, this.permissions?.service);
    if (home) this.stopJoinedRuleRefresh = onPluginChanged(changedHome => {
      if (changedHome !== home || !this.subjectOfferRules.size) return;
      try {
        for (const [key, rule] of this.subjectOfferRules) {
          if (rule.joined) this.subjectOfferRules.set(key, resolveJoinedRule(home, rule));
        }
        this.completeSubjectOfferTargets(home, registeredSubjectOffers(this.host.capabilities.descriptors(), home), true);
      } catch (error) { hostLog.warn("functions", "scene_rule_targets_failed", error); }
    });
    // What the Host offers for as long as it runs, registered here and nowhere else: all `system`, none a plugin's (a plugin registers its own through the Plugin Runtime).
    this.plugins = { host: this.host, localHost: this, options: this.options, ownerClosing: () => !!this.closing.started, agents: () => this.agents?.service, shelf: () => this.shelf, catalog: () => this.catalogRunner,
      servicePermits: projectId => servicePermission(() => this.permissions?.service, projectId) };
    const callerClient = (caller: ActionCallContext) => callerOwnClient(this, caller);
    const taskReviews = mainlineHeldReviews(async () => (await readyAgentHost(this.plugins))?.reviews, () => computerHolderFor(this)?.() ?? null);
    const platform: ActionProviderRegistration[] = [
      accountActionProvider(() => accountSessionForHost(this)), ...(this.observation ? [this.observation.provider] : []), ...(this.sessions ? [this.sessions.provider] : []),
      actionUsagesProvider(callerClient, options.homeDirectory ? () => this.permissions?.service : undefined), contextOnboardingProvider(), ...(options.homeDirectory && this.recommendations ? [adoptionProvider(this, options.homeDirectory, callerClient)] : []), agentReviewProvider(), assistantPanelProvider(), authorizationManagementProvider(), projectApprovalsProvider(), pluginContextProvider(), commandTierProvider(), // the pages' writes, behind their doors (B9)
      mainlineProvider(callerClient, options.homeDirectory ? mainlineHost(options.homeDirectory, this.plugins) : undefined, taskReviews), ...kitProviders({ clientFor: callerClient, library: async () => this.agents?.service.mcpLibrary(), plugins: this.plugins, home: options.homeDirectory, permissions: () => this.permissions?.service }),
      overviewReadProvider({ source: () => hostOverviewSource(this), partitions: () => this.partitions() }),
      ...(this.assistantStore ? [assistantSettingsProvider(this.assistantStore), assistantDelegationProvider({ host: this, works: this.assistantStore,
        permissions: async () => (await readyAgentHost(this.plugins))?.workDelegations("prologue") })] : []),
      stateMachineRegistryProvider(options.homeDirectory ? { homeDirectory: options.homeDirectory, resolveProject: projectId => resolveHostProjectReference(this.host.projects(), options.homeDirectory!, this.catalogRunner, molisWorkHostProjectReference, projectId) } : undefined),
      ...(options.homeDirectory ? [acceptanceProvider(callerClient, this, projectId => resolveHostProjectReference(this.host.projects(), options.homeDirectory!, this.catalogRunner, molisWorkHostProjectReference, projectId)), pluginDataActionProvider({ homeDirectory: options.homeDirectory, resolveProject: projectId => resolveHostProjectReference(this.host.projects(), options.homeDirectory!, this.catalogRunner, molisWorkHostProjectReference, projectId) }), appearanceForHome(options.homeDirectory).provider(), pluginStudioActionProvider(options.homeDirectory, () => ownerFilesRoot(options.homeDirectory!, PERSONAL_SPACE_PROJECT_ID), { agent: () => pluginStudioAgentFor(this), sandbox: () => pluginStudioSandboxFor(options.homeDirectory!) }), skillCatalogProviderFor(options.homeDirectory, this.plugins, options.systemSkillsDirectory, options.completeText), pluginConsentProvider(new HomeConsentLedger(options.homeDirectory), options.homeDirectory), pluginInstallProviderFor(options.homeDirectory, this.plugins, options.completeText, options.systemSkillsDirectory, this.permissions!.service), withConnectorsKitReport(connectorAccountActionProvider(options.homeDirectory, (...args) => this.connectorMcp!.remember(...args), this.projectMcp, caller => this.inspectActions(caller, this.host.projects().find(project => project.project_id === caller.project_id)), caller => caller.project_id ? this.actionClient(this.host.projects().find(project => project.project_id === caller.project_id)!) : this.homeActionClient(), { manifest: (installId, pluginId, projectId) => installedPluginManifestFor(installId, pluginId, this.shelf, reference => this.withProject(reference, runtime => installedPluginManifest(runtime.store.db, installId)), (projectId == null ? undefined : this.host.projects().find(project => project.project_id === projectId) ?? null)), projectNames: async () => new Map(this.catalogRunner ? await this.catalogRunner({ homeDirectory: options.homeDirectory }, catalog => catalog.listPartitions().map(project => [project.project_id, project.display_name] as const)) : []) }, this.permissions?.service), options.homeDirectory, this.plugins)] : []),
    ];
    if (home) platform.push(hostBlueprints(home, this, () => this.catalogRunner, callerClient,
      async () => (await readyAgentHost(this.plugins))?.descriptors() ?? []));
    const workspaceProviders = registerProjectCapabilities(this.host,
      { workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor, prepareDirectory: options.prepareDirectory, checkWorkspacePath: this.checkWorkspacePath }, options.homeDirectory);
    this.projectCatalogActions = registerHostPlatformProviders(this.host, platform, catalogOwner, () => this.prepareHomeActions(), this.callReports,
      [...workspaceProviders, ...(this.recommendations ? [automationRecommendationProvider()] : [])],
      (caller, enabled) => this.recordEnabledConsent(caller, enabled));
    if (evaluationEnabled(options)) this.mountEvaluation();
    if (options.homeDirectory) {
      // Remote MCP servers connected in 服务连接: what each last offered is back in the directory at start.
      this.connectorMcp = createConnectorMcpDirectory({ localHost: this, homeDirectory: options.homeDirectory, permissions: this.permissions?.service });
      try { this.connectorMcp.sync(); } catch (error) { hostLog.warn("connections", "mcp_sync_failed", error); } // The connections page lists them again.
    }
    if (home) {
      const ownerContext = (ref: LocalHostProjectReference) => localWebActionContext(this, ref, LOCAL_OWNER_PERMISSIONS);
      ensureSystemAgentService(this, home, undefined, { workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor,
        directoriesFor: options.directoriesFor, prepareDirectory: options.prepareDirectory });
      bindHomeSide(this, home, options, () => ensureSystemAgentService(this, home));
      this.search = createSearchHost({ homeDirectory: home, registry: this.host.actionRegistry(),
        refusedActions: (caller, project, select) => this.host.refusedActionViews(caller, project, select),
        sessionLifecycle: runtimeId => this.agents?.service.agentHost.adapter(runtimeId).sessionLifecycle,
        project: projectId => this.host.projects().find(row => row.project_id === projectId && row.state !== "closing"),
        backgroundProject: projectId => this.dueWokenPartitions.has(projectId)
          ? undefined
          : this.host.projects().find(row => row.project_id === projectId && row.state !== "closing"),
        projectClient: reference => this.actionClient(reference), homeClient: () => this.homeActionClient(),
        ownerContext,
        // A project is gone only when the catalog no longer has it and no runtime of it is open (deletion closes it first).
        knownProjects: async () => this.catalogRunner
          ? [...await this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => project.project_id)),
            ...this.host.projects().map(project => project.project_id)] : null,
        catalogProjects: async () => this.catalogRunner
          ? this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => ({ project_id: project.project_id, title: project.display_name }))) : [],
        openPersonalSpace: async () => {
          const space = this.catalogRunner ? await this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => isPersonalSpace(project))) : undefined;
          if (!space) return undefined;
          const value = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
          await this.withProject(value, () => undefined);
          return value;
        },
        onError: logSearchIndexFailure });
      const reference = (project: PlacementProjectRecord) => molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      this.placement = createPlacementHost({ homeDirectory: home, registry: this.host.actionRegistry(),
        projects: async () => this.catalogRunner ? this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions()) : null,
        open: async project => { const value = reference(project); await this.withProject(value, () => undefined); return value; },
        projectClient: value => this.actionClient(value),
        ownerContext, permissions: () => this.permissions?.service });
      // A publishing or withdrawal the last process did not finish.
      this.placement.settlePublishing();
      // The per-partition assembly runs while the Host does (batch 107): its due timer and idle sweep start now; a partition a due entry wakes
      // is opened from the catalog, without starting the project's platform.
      declarePartitionPlugins(home, this.host.actionRegistry());
      // Preinstallation may change the set of cleanup owners. Resolve it now, before a read-only deletion preflight.
      projectDeletedHooksFor(home).owners();
      partitionPluginHostFor(home, startPartitionPluginInstance).startServices(async (partitionId, work) => {
        const record = this.catalogRunner ? await this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => project.project_id === partitionId)) : undefined;
        if (!record) throw new ActionError("actions.plugin_unavailable", "Plugin partition no longer exists", { text_key: "workbench.index.project-not-found" });
        const key = partitionId.trim();
        const alreadyOpen = this.host.projects().some(row => row.project_id === key && row.state !== "closing");
        if (!alreadyOpen) this.dueWokenPartitions.add(key);
        try {
          return await withPartitionPluginPorts(this.plugins, reference(record), work);
        } catch (error) {
          if (!alreadyOpen && !this.host.projects().some(row => row.project_id === key && row.state !== "closing")) {
            this.dueWokenPartitions.delete(key);
          }
          throw error;
        }
      });
    }
    } catch (error) {
      // The failed object is never published. Close everything already constructed before relinquishing its lock.
      throw retainInitializationCleanup(error, () => this.close(), "initialization_cleanup_failed");
    }
  }

  private enabledPlugins() {
    return hostEnabledPlugins({ projects: this.host, shelf: () => this.shelf, beside: partitionId => [...this.besidePartitions.get(partitionId) ?? []] });
  }

  private workspaceRootsFor(home: string | undefined): (partitionId: string, workspaceId?: string) => readonly string[] {
    const catalogRoots = home ? catalogWorkspaceRoots(home) : undefined;
    return (partitionId, workspaceId) => {
      const active = this.activeWorkspaceRoots;
      if (active && active.partitionId === partitionId && (workspaceId === undefined || active.workspaceId === workspaceId)) {
        return active.roots;
      }
      return catalogRoots ? catalogRoots(partitionId, workspaceId) : [];
    };
  }

  private readonly checkWorkspacePath: WorkspacePathCheck = ({ projectId, workspaceId, folders, caller, resourcePath }) => {
    const service = this.permissions?.service;
    if (!service) return undefined;
    const roots = folders
      .filter(item => item.workspace_id === workspaceId && item.realpath_verified)
      .map(item => item.canonical_path);
    const previous = this.activeWorkspaceRoots;
    this.activeWorkspaceRoots = { partitionId: projectId, workspaceId, roots };
    try {
      return service.check({
        scope: { kind: "partition", partitionId: projectId },
        subject: permissionSubjectOf(caller.principal),
        caller,
        capability: capability.dirRead(workspaceId),
        effect: "read",
        resourcePath,
      });
    } finally {
      this.activeWorkspaceRoots = previous;
    }
  };

  /** A service can bind its owned Home after construction. Its actions share the Host's grant index and revocations. */
  ensureHomePermissions(homeDirectory: string, owner: StorageOwner): HostPermissions {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const home = resolveConfiguredHome(homeDirectory);
    if (this.permissionHome) {
      if (this.permissionHome.home !== home) throw new ActionError("actions.home_mismatch", "Permission service belongs to another home", { text_key: "common.error.forbidden" });
      return this.permissionHome.permissions;
    }
    assertStorageOwner(agentRuntimeDirectory(home), owner);
    const permissions = createHostPermissions(home, this.enabledPlugins(), { workspaceRoots: this.workspaceRootsFor(home) });
    this.permissionHome = { home, permissions };
    // The Home bound now answers from here on; what the Host held in memory before it is let go.
    const homeless = this.homelessPermissions;
    this.homelessPermissions = undefined;
    homeless?.close();
    return permissions;
  }

  /** A borrowed Web transport keeps the shared connection alive until its external Host closes. */
  ensureWebCatalog(home: string, open: Parameters<typeof createWebCatalogAccess>[1]) {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const {canonicalHome,storageOwner} = hostCatalogOwner(this, home);
    if (!this.webCatalog) prepareMemoryHome(canonicalHome, storageOwner);
    return (this.webCatalog ??= { home: canonicalHome, access: createWebCatalogAccess(canonicalHome, options => open({ ...options, storageOwner })) }).access;
  }

  /** Platform startup injects the existing Catalog owner before accepting requests. */
  configurePersonalPlanning(home: string, withCatalog: LocalWebCatalogRunner): LocalWebCatalogRunner {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const canonicalHome = resolveConfiguredHome(home);
    if (this.personalPlanningHome && this.personalPlanningHome !== canonicalHome) throw new ActionError("actions.scope_mismatch", "Personal planning cannot bind to another home", { text_key: "common.error.forbidden" });
    const {storageOwner} = hostCatalogOwner(this, canonicalHome);
    this.personalPlanningHome = canonicalHome;
    this.catalogRunner = (options, operation) => this.catalogCalls.run(() => withCatalog({ ...options, storageOwner }, operation));
    bindPluginCatalog(this, canonicalHome, this.catalogRunner);
    // Membership read without a catalog was unknown and started nothing of the build; a partition already open reads it now.
    void existingPartitionPluginHost(canonicalHome)?.refreshOpen().catch(error => hostLog.warn("plugins", "partition_refresh_after_catalog_failed", error));
    return this.catalogRunner;
  }

  /** A transport borrows this service; only the Host owns its lifetime. */
  ensureAgentService(homeDirectory: string, create: (owner: import("@molis-ai/molis-work-storage").StorageOwner) => AgentHostComposition,
    beforeAcquire?: (home: string) => void): AgentHostComposition {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    const home = resolveConfiguredHome(homeDirectory);
    const owner = ensureHomeStorageOwner(this, home, beforeAcquire);
    return (this.agents ??= { home, service: create(owner) }).service;
  }

  /**
   * The seam a composition root wires in services this package must not depend on (the Agent Host above all, which drags a
   * vendored SDK behind it); a service nobody wired is simply not registered, which is what a Plugin then sees. A Host
   * capability is always an action (PG-035).
   */
  registerAction<Input, Output>(definition: ActionDefinition<Input, Output>, handler: HostCapabilityHandler<MolisWorkProjectRuntime, Input, Output>): () => void {
    return this.host.registerAction(definition, handler);
  }

  client(reference: LocalHostProjectReference): LocalHostProjectClient {
    return this.host.client(reference);
  }

  /** `preparePlugins: false` skips project Runtime preparation and external MCP restoration; project Runtime actions may not be registered. Home actions are still prepared. */
  actionClient(reference: LocalHostProjectReference, preparePlugins = true): HostActionClient {
    return withPreparedActions(this.host.actionClient(reference), async caller => {
      if (preparePlugins) await this.prepareProjectPlugins(reference, caller);
      caller.signal?.throwIfAborted();
      await this.prepareHomeActions();
    }, (caller, action, error) => refuseCall(this.callReports, caller, action, error));
  }

  syncActionClient(reference: LocalHostProjectReference) { return this.host.syncActionClient(reference); }

  homeActionClient(): HostActionClient {
    return withPreparedActions(this.host.homeActionClient(), () => this.prepareHomeActions(),
      (caller, action, error) => refuseCall(this.callReports, caller, action, error));
  }

  /**
   * The person at this computer's call context for one request, as a page makes it: what the Host registers itself by the person's
   * own permissions, a Runtime plugin's actions by its running installation's grants. Make a new one per request.
   */
  localPersonContext(reference?: LocalHostProjectReference, signal?: AbortSignal): Promise<ActionCallContext> {
    return localWebActionContext(this, reference, LOCAL_OWNER_PERMISSIONS, signal);
  }

  /** Registered declarations only: no Runtime preparation, availability policy or execution authority. */
  inspectActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference, select?: ActionSelection) {
    return this.host.inspectActionMetadata(caller, reference, select);
  }

  inspectOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    return this.host.inspectOneActionMetadata(caller, action, reference);
  }

  prepareActionReview(caller: ActionCallContext, view: ActionView, input: unknown, project?: LocalHostProjectReference, related?: ExactActionReference) { return this.host.prepareActionReview(caller, view, input, project, related); }

  /** A directory has already prepared these providers. Observe the same installation owner without reactivating plugins. */
  mainlinePresentations(project: string, client: BoundActionClient, subjects: ActionSubject[], signal: AbortSignal) {
    return mainlinePresentations(this.plugins, project, client, subjects, signal);
  }

  projectActionInstallations(project: LocalHostProjectReference) {
    return this.host.withExistingRuntime(
      project,
      runtime => projectActionInstallationsIn(runtime, this),
    );
  }

  async automationRecommendationEntry(reference: LocalHostProjectReference, scan: boolean, assistant?: AutomationOfferHooks): Promise<RecommendationEntry> {
    const catalog = this.webCatalog, service = this.recommendations;
    if (!catalog || !service) throw new ActionError("actions.service_unavailable", "Project catalog service is not ready", { text_key: "common.error.unavailable" });
    const snapshot = (current: MolisWorkProjectCatalog) =>
      automationProjectSnapshot(catalog.home, current, reference, scan);
    const { seen, allows } = await catalog.access.withCatalog({ homeDirectory: catalog.home }, current => ({
      seen: snapshot(current), allows: scan ? projectPluginJudge(current, reference.project_id) : () => undefined,
    }));
    const runtime = this.host.projectClosingSignal(reference);
    const assertCurrent = () => {
      this.host.assertProjectOpenForCatalog(reference);
      runtime?.throwIfAborted();
      assertAutomationProject(seen, catalog.access.read(snapshot));
    };
    return { service, host: this, project: reference, incarnation: seen.incarnation, home: catalog.home, ...(assistant ? { assistant } : {}),
      source: { directories: seen.folders, assertCurrent }, files: this.projectCatalogActions.passiveClient(reference),
      candidates: caller => automationCandidates(catalog.home, this.plugins, reference, caller, allows),
      documentTakers: () => catalog.access.withCatalog({ homeDirectory: catalog.home }, current => projectDocumentTakers(current, reference.project_id)) };
  }

  /** Keeps an original project incarnation and any current Runtime lease across a management write. */
  holdAuthorizationProject(reference: LocalHostProjectReference): () => void {
    const catalog = this.webCatalog;
    const project = (current: MolisWorkProjectCatalog) => {
      const record = current.getProject(reference.project_id);
      if (path.resolve(record.database_path) !== reference.storage_key || current.recycle.isRecycled(reference.project_id)) {
        throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
      }
      return record.created_at;
    };
    const created = catalog?.access.read(project);
    const closing = this.host.projectClosingSignal(reference);
    return () => {
      this.host.assertProjectOpenForCatalog(reference);
      closing?.throwIfAborted();
      if (catalog && catalog.access.read(project) !== created) throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
    };
  }

  /** The person can see their folder names. Only the selected project's live, UPS-readable roots are usable. */
  assistantFolders(projectId: string, selected?: string) {
    const catalog = this.webCatalog;
    if (!catalog) throw new ActionError("actions.forbidden", "Project catalog unavailable", { text_key: "common.error.forbidden" });
    return catalog.access.read(current => {
      assertPassiveProjectAvailable(catalog.home, projectId);
      const { directories: folders, revision } = current.projectDirectories(projectId);
      const base = folders.find(folder => folder.default);
      const available = folders.filter(folder => !selected || folder.workspace_id === selected).map(folder => {
        const allowed = folder.state === "ok" && folder.realpath_verified && this.checkWorkspacePath({
          projectId, workspaceId: folder.workspace_id, folders, resourcePath: folder.canonical_path,
          caller: { project_id: projectId, principal: { kind: "assistant" } },
        })?.verdict === "allow";
        return { workspace_id: folder.workspace_id, name: folder.display_name, access: allowed ? folder.access : null,
          ...(selected && allowed && base ? { canonical_path: folder.canonical_path, directories: {
            revision, default: { workspace_id: base.workspace_id, canonical_path: base.canonical_path },
            folders: folders.map(({ workspace_id, canonical_path, access }) => ({ workspace_id, canonical_path, access })),
            instructions_trusted: false, review_each_change: true as const,
          } } : {}) };
      });
      if (!selected) {
        const known = new Set(available.map(row => row.workspace_id));
        for (const folder of current.listWorkspaceMemberships()) {
          if (known.has(folder.workspace_id) || folder.default) continue;
          known.add(folder.workspace_id);
          available.push({ workspace_id: folder.workspace_id, name: folder.workspace_name, access: null });
        }
      }
      return available;
    });
  }

  /** One read-write folder of the project as the catalog has it now (undefined when it is not one, or is read-only), for holding a command's folder. */
  readAuthorizationFolder(projectId: string, workspaceId: string) {
    const catalog = this.webCatalog;
    return catalog?.access.read(current => {
      assertPassiveProjectAvailable(catalog.home, projectId);
      const project = current.getProject(projectId);
      if (current.recycle.isRecycled(projectId)) throw new ActionError("actions.conflict", "Project was recycled", { text_key: "workbench.project.error.recycled" });
      const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
      this.host.assertProjectOpenForCatalog(reference);
      const folder = current.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId && item.access === "read_write");
      return { reference, created: project.created_at, folder };
    });
  }

  inspectSceneMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) { return this.host.inspectSceneMetadata(caller, reference); }

  holdRequiredScene(caller: ActionCallContext, scene: { scene_id: string; version: number }, providerId: string, reference?: LocalHostProjectReference) {
    return this.host.holdRequiredScene(caller, scene, providerId, reference);
  }

  /** Local caller construction needs the prepared providers' declarations, not an availability result it would discard. */
  async inspectPreparedActionMetadata(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.host.inspectActionMetadata(caller, reference);
  }

  /** Settle a named call to a withdrawn offer after the transport has matched its name and checked its caller. */
  async refuseUnlistedAction(caller: ActionCallContext, project: LocalHostProjectReference | undefined,
    match: ActionSelection): Promise<void> {
    await this.prepareInspection(caller, project);
    const rows = this.host.refusedActionViews(caller, project, match);
    const target = rows.length === 1 ? rows[0] : undefined;
    if (target) {
      const reference = { capability_id: target.capability_id, provider_id: target.provider.provider_id };
      await refuseCall(this.callReports, caller, reference, actionErrorFromAvailability(target.availability));
    }
  }

  /** O(1) metadata lookup for one action after preparing providers, without evaluating availability. */
  async inspectPreparedOneActionMetadata(caller: ActionCallContext, action: ActionReference, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.host.inspectOneActionMetadata(caller, action, reference);
  }

  async inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    await this.prepareInspection(caller, reference);
    return this.host.inspectActions(caller, reference);
  }

  /**
   * The directory as the project's providers are registered now, none prepared first: for the ports a project's own start runs on (its installed
   * packages' catalog), where preparing the providers would wait on that same start (RAC-2621.1).
   */
  inspectRegisteredActions(caller: ActionCallContext, reference?: LocalHostProjectReference) {
    return this.host.inspectActions(caller, reference);
  }

  private async prepareInspection(caller: ActionCallContext, reference?: LocalHostProjectReference): Promise<void> {
    caller.signal?.throwIfAborted();
    await this.prepareHomeActions();
    caller.signal?.throwIfAborted();
    if (reference) await this.prepareProjectPlugins(reference, caller);
    caller.signal?.throwIfAborted();
  }

  private async prepareProjectPlugins(reference: LocalHostProjectReference, caller: ActionCallContext): Promise<void> {
    caller.signal?.throwIfAborted();
    if (caller.project_id !== reference.project_id.trim()) throw new ActionError("actions.scope_mismatch", "Call context does not match the project", { text_key: "common.error.forbidden" });
    this.dueWokenPartitions.delete(reference.project_id.trim());
    return prepareProjectActionDirectory(this.plugins, reference, caller.signal);
  }

  /**
   * The person's own press that turned plugins on in a project, at an entry only they reach: making or rebuilding the sample project at their
   * settings entry (`/api/settings/demo`, user 12-05 popup 「算作允许」), and adopting an onboarding round at their onboarding page (user 12-05
   * popup 「两条路都算」). The press is their agreement to the plugins it turned on (行为即授权), recorded as if they had enabled each one
   * themselves; lasting and revocable like any other (C-09).
   */
  async recordPersonEnabledConsent(projectId: string, enabled: readonly string[]): Promise<void> {
    this.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, enabled);
  }

  /** Membership and installation switches share the original caller and its project (Q3, C-05). */
  recordEnabledConsent(caller: PermissionCaller, enabled: readonly string[]): void {
    const service = this.permissions?.service;
    if (service && isDirectHuman(caller)) recordEnabledPluginConsent(service, this.permissionHome?.home ?? this.options.homeDirectory, caller, enabled);
  }

  /** Fills in the targets subject-offers rules still lack, once per change in the registered offers or the rules; the changed rules re-register. */
  private completeSubjectOfferTargets(homeDirectory: string, offers: readonly SubjectOfferSource[], manifestsChanged = false): void {
    if (!this.subjectOfferRules.size) return;
    const seen = JSON.stringify([
      [...this.subjectOfferRules.values()].map(({ rule }) => [rule.function_key, rule.subject_kinds, rule.options]),
      offers.map(offer => [offer.project_id, offer.provider_id, offer.capability_id, offer.action.subject_kinds, offer.action.subject_offer_choices]),
    ]);
    if (seen === this.subjectOffersCompleted && !manifestsChanged) return;
    const previous = this.subjectOffersCompleted;
    try {
      if (seen !== this.subjectOffersCompleted) completeSceneRuleTargets(homeDirectory, [...this.subjectOfferRules.values()], offers);
      // Marked before the refresh: a registration it makes reaches this pass again, which must return at once.
      this.subjectOffersCompleted = seen;
      this.systemFunctions?.refresh(offers);
    } catch (error) {
      // A pass that failed runs again on the next change or call.
      this.subjectOffersCompleted = previous;
      hostLog.warn("functions", "scene_rule_targets_failed", error);
    }
  }

  private async prepareHomeActions(): Promise<void> {
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    if (inLanguagePreview()) return;
    // An action of another owner still runs when Shelf failed to start; the failure is written once (and again after a
    // start that worked), so a call refused as 「能力未注册」 has its cause in the Host log, not only on Shelf's page.
    await this.shelf?.ready().then(() => this.shelfStart.worked("shelf"), error => this.shelfStart.failed("shelf", error));
    if (this.closing.started || this.host.lifecycle() !== "running") throw hostErrors.closed("Local host is closed", { key: "common.error.invalid" });
    this.systemFunctions?.refresh();
  }

  sceneClient(reference?: LocalHostProjectReference): HostSceneClient {
    const client = this.host.sceneClient(reference);
    const refresh = () => this.prepareHomeActions();
    return {
      discoverScenes: async (caller, judgment, sceneRef) => { await refresh(); return client.discoverScenes(caller, judgment, sceneRef); },
      discoverScenesFor: async (caller, judgments, selection) => { await refresh(); return client.discoverScenesFor(caller, judgments, selection); },
      usages: async (caller, judgment) => { await refresh(); return client.usages(caller, judgment); },
      targets: async (caller, judgment, selection) => { await refresh(); return client.targets(caller, judgment, selection); },
      bind: async (caller, binding, options) => { await refresh(); return client.bind(caller, binding, options); },
      runScene: async (caller, scene, id, event) => { await refresh(); return client.runScene(caller, scene, id, event); },
    };
  }

  /**
   * Plugins run in a partition beside its supervisors (the developer entry's trial run), which the permission service counts as enabled
   * there (C-09) exactly as it counts a supervisor's, and under every other rule the same. Returns the release; once released, or once the
   * set no longer lists a plugin, it is not enabled there any more.
   * Only the developer entry calls it (`local-plugin-development.ts`, `bindInstallation`): its trial run is not assembled through the
   * supervisors. Once that entry is assembled through them, this method and `HostPluginSources.beside` are deleted.
   */
  runsPluginsBeside(projectId: string, plugins: EnabledPlugins): () => void {
    const partitionId = projectId;
    const sets = this.besidePartitions.get(partitionId) ?? new Set();
    sets.add(plugins);
    this.besidePartitions.set(partitionId, sets);
    return () => { sets.delete(plugins); if (!sets.size && this.besidePartitions.get(partitionId) === sets) this.besidePartitions.delete(partitionId); };
  }

  actionRegistry(reference?: LocalHostProjectReference): SurfaceInstallRegistry {
    return this.host.actionRegistry(reference);
  }

  withProject<Result>(
    reference: LocalHostProjectReference,
    operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>, options?: { activatePlugins?: boolean },
  ): Promise<Result> {
    if (options?.activatePlugins) this.dueWokenPartitions.delete(reference.project_id.trim());
    return withPreparedProject(this.plugins, reference, operation, options?.activatePlugins);
  }

  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean> {
    const projectId = (typeof referenceOrStorageKey === "string"
      ? this.host.projects().find(project => project.storage_key === referenceOrStorageKey)?.project_id
      : referenceOrStorageKey.project_id)?.trim();
    if (projectId) {
      this.dueWokenPartitions.delete(projectId);
      this.search?.projectClosed(projectId);
    }
    return this.host.closeProject(referenceOrStorageKey);
  }

  /** Read one membership snapshot through the held catalog immediately before delivering an overview. */
  currentProjectPluginReach(partitionId: string): ((pluginId: string) => boolean | undefined) | undefined {
    if (!this.webCatalog) return undefined;
    return this.webCatalog.access.ready
      ? this.webCatalog.access.read(catalog => projectPluginJudge(catalog, partitionId)) : () => false;
  }

  /** A retained passive binding must pass the catalog's current membership even after discovery. */
  partitionSyncMember(partitionId: string, pluginId: string): boolean {
    return this.currentProjectPluginReach(partitionId)?.(pluginId) === true;
  }

  /** Recheck the current catalog and this caller's project access immediately before data or model history is delivered. */
  overviewReadable(caller: ActionCallContext, candidates: readonly string[]): readonly string[] {
    if (this.webCatalog && !this.webCatalog.access.ready) return [];
    const live = this.webCatalog?.access.ready
      ? this.webCatalog.access.read(catalog => new Set(catalog.listPartitions().map(row => row.project_id))) : undefined;
    return candidates.filter(id => (!live || live.has(id)) && (this.options.overviewProjectAccess?.(caller, id) ?? true));
  }

  /** The Home this Host serves the partitions of, once its catalog is bound; the Home's lists read its overview index. */
  overviewHome(): string | undefined { return this.catalogRunner ? this.personalPlanningHome : undefined; }

  /** Every partition of this Home, the personal space first, as the Home names them; none without a Home catalog. */
  async partitions(): Promise<Array<{ project_id: string; display_name: string }>> {
    const home = this.personalPlanningHome;
    if (!home || !this.catalogRunner) return [];
    const rows = await this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions());
    return rows.map(row => ({ project_id: row.project_id, display_name: isPersonalSpace(row) ? personalSpaceTitle() : row.display_name }));
  }

  /** The catalog's projects that are not open now, the ones whose library is there; none without a catalog. */
  async closedProjects(): Promise<LocalHostProjectReference[]> {
    const home = this.personalPlanningHome;
    if (!home || !this.catalogRunner) return [];
    const open = new Set(this.host.projects().filter(project => project.state !== "closing").map(project => project.storage_key));
    const rows = await this.catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions());
    return rows.map(row => molisWorkHostProjectReference({ databasePath: row.database_path, projectId: row.project_id }))
      .filter(reference => !open.has(reference.storage_key) && fs.existsSync(reference.storage_key));
  }

  /** Runs `work` without it counting as use of the projects it reads (`ProjectLine.quietly`). */
  quietly<T>(work: () => T): T { return this.host.quietly(work); }

  /** Whether the project is open, asleep, closed on purpose or not opened yet, and when it was last used (`ProjectLine.rest`). */
  projectRest(storageKey: string) { return this.host.projectRest(storageKey); }

  /** A foreground stream keeps its open project awake and ends with the original project or page. */
  observeProjectActivity(reference: LocalHostProjectReference, lifetime: AbortSignal): AbortSignal {
    return this.host.observeProjectActivity(reference, lifetime);
  }

  /** Settled once no call is under way in the project or waiting for it, the first thing `sleepIfIdle` asks; nothing is opened. */
  projectUnused(reference: LocalHostProjectReference): Promise<void> {
    return this.host.projectUnused(reference.storage_key);
  }

  /**
   * Puts an open project to sleep when nobody has used it for `idleMs` and nothing of it is running: no call in its
   * line, and no plugin execution, job or terminal of the project or of a Home plugin in it that closing would end. A call that comes
   * later opens it again. Whether it was closed.
   */
  async sleepIfIdle(reference: LocalHostProjectReference, idleMs: number): Promise<boolean> {
    const slept = await this.host.sleepIfIdle(reference.storage_key, idleMs, async () => {
      const running = await this.host.withExistingRuntime(reference, runtime =>
        projectPluginsHaveWork(runtime.store, runtime.project_id) || installedPluginsStarting(runtime.store, runtime.project_id));
      if (running !== false) return true;
      // What the partition's plugins wrote into the overview as under way (a session waiting on a command, a generation), read without opening anything.
      const source = hostOverviewSource(this);
      return source ? backgroundWorkUnderWay(source, { project_id: reference.project_id, display_name: reference.project_id }) : false;
    });
    if (slept) {
      const projectId = reference.project_id.trim();
      this.dueWokenPartitions.delete(projectId);
      this.search?.projectClosed(projectId);
    }
    return slept;
  }

  close(): Promise<void> {
    return closeHomeStorageLifetime(this, this.closing, [
        ["joined-scene-rules", () => this.stopJoinedRuleRefresh?.()],
        ["shell-events", () => this.stopShellEvents?.()], ["page-drafts", () => this.draftReferences.close()], ["evaluation", () => closeHomeEvaluation(this.personalPlanningHome)], ["search", () => this.search?.close()], ["placement", () => this.placement?.close()],
        ["projects", async () => {
          if (!this.host) return;
          await this.host.close();
        }], ["partition-plugins", () => existingPartitionPluginHost(this.options.homeDirectory)?.close()], ["functions", () => this.systemFunctions?.dispose()],
        ["agents", () => this.agents?.service.dispose()], ["shelf", () => this.shelf?.close()], ["studio-page", () => releasePluginStudioPageActivation(this)], ["studio-sandbox", async () => { if (this.options.homeDirectory) await closePluginStudioSandbox(this.options.homeDirectory); }], ["extension-host", async () => { if (this.options.homeDirectory) await closeHomeExtensionHost(this.options.homeDirectory); }], ["permissions", () => this.permissions?.close()], ["observation", () => this.observation?.close()], ["sessions", () => this.sessions?.close()], ["appearance", () => closeHomeAppearance(this.personalPlanningHome)], ["assistant", () => this.assistantStore?.close()],
    ], async () => { await Promise.all([this.catalogCalls.close(), this.webCatalog?.access.close()]); }, [["connectors", () => closeConnectorResources(this.options.homeDirectory, this.connectorMcp)],
      ["home-side", () => {
        // Inference is withdrawn at once; the Home's storage owner stays held until teardown finishes.
        closeAssistantService(this);
        releaseSystemAgentService(this);
        releaseHomeSide(this);
      }]]);
  }

  get instanceId(): string {
    return this.host.instanceId;
  }

  lifecycle(): LocalHostStatus["state"] {
    return this.closing.started && this.host.lifecycle() === "running" ? "closing" : this.host.lifecycle();
  }

  projects(): LocalHostStatus["projects"] {
    return this.host.projects();
  }

  /**
   * Mounts the evaluation, once: at the start for a Host made with it, otherwise when the person first opens its page (BLIND-26). Until then the
   * Home's directory has no `evaluation.*` action and nothing of it runs.
   */
  mountEvaluation(): void {
    const home = this.options.homeDirectory;
    if (!home || this.evaluationMounted) return;
    this.evaluationMounted = true;
    const owner = evaluationForHome(home, { clientFor: caller => callerOwnClient(this, caller), person: signal => this.localPersonContext(undefined, signal), completion: this.options.completeText,
      withModels: async read => {
        if (this.catalogRunner) return this.catalogRunner({ homeDirectory: home }, catalog => read(catalog.models));
        const opened = openConfiguredModels(home);
        try { return read(opened?.store); } finally { opened?.storage.close(); }
      } });
    this.host.actionRegistry().registerProvider(owner.provider());
  }

  /** Synchronous count of active plugin background executions and command-kept jobs across open projects. */
  activeWorkCount(): number {
    let count = 0;
    for (const runtime of this.host.openRuntimes()) {
      // The installed plugins run on the project's platform, so their work is counted here once (47-1 B).
      count += projectPluginsActiveWorkCount(runtime.store, runtime.project_id);
    }
    return count;
  }

  /**
   * The plugin installations that run in an open project now; none for a project that is not open (its derived directories are no place
   * to run). The Home's one install table lists every partition's installations and keeps a plugin taken out of this one as it was, so
   * only what this project's platforms run counts (batch 109-3: Git removed here leaves its worktrees, none of them a place to run).
   */
  projectPluginInstalls(projectId: string): readonly PluginInstanceRecord[] {
    const runtime = this.host.openRuntimes().find(item => item.project_id === projectId);
    if (!runtime || !runtime.store.db.open) return [];
    const records = pluginInstallRecords(runtime.store.db).list();
    // Without a Home the install table is this library's own (`homelessInstallDatabase`), so its states are this project's.
    if (!this.personalPlanningHome) return records;
    const platforms = [...currentProjectPluginPlatforms(runtime.store, projectId), currentInstalledPluginHost(runtime.store, projectId)?.platform];
    const running = new Set(platforms.flatMap(platform => platform?.supervisor.states()
      .flatMap(state => state.status === "running" && state.install_id ? [state.install_id] : []) ?? []));
    return records.filter(record => running.has(record.install_id));
  }

  /** Does this project reach the plugin behind a provider? The one judgement actions use (`projectPluginJudge`), by the injected catalog. */
  async projectPluginReach(projectId: string): Promise<(pluginId: string) => boolean | undefined> {
    const home = this.personalPlanningHome;
    if (!this.catalogRunner || !home) throw hostErrors.catalog_unavailable("Project catalog is not ready", { key: "workbench.project.error.catalog-pending" });
    return this.catalogRunner({ homeDirectory: home }, catalog => projectPluginJudge(catalog, projectId));
  }

  status(): LocalHostStatus {
    return this.host.status();
  }
}

/** Keep the action log and view invalidation coupled to the same settled outcome. */
function hostCatalogOwner(host: MolisWorkLocalHost, home: string) {
  const canonicalHome = resolveConfiguredHome(home);
  return {canonicalHome, storageOwner: ensureHomeStorageOwner(host, canonicalHome, preflightMemoryHome)};
}

function hostCallReports(host: Pick<MolisWorkLocalHost, "callLog" | "observation">, home: () => string | undefined): Required<CallReports> {
  return { observed: (caller, action, observation) => {
    try { host.observation?.observed(caller, action, observation); }
    finally {
      const directory = home();
      if (directory && action.plugin && observation.outcome.ok && !observation.aborted)
        settledPluginRefresh(pluginPagesFor(directory), caller, action, observation);
    }
  }, settled: (caller, action, outcome) => {
    host.callLog?.record(caller, action, outcome);
  } };
}

/** The Host's own providers are `system` and belong to no plugin; this is not a way to hand-register a plugin's actions. */
function registerHostPlatformProviders(host: LocalHost<MolisWorkProjectRuntime>, providers: readonly ActionProviderRegistration[], catalogOwner: ProjectCatalogOwner,
  prepareHome: () => Promise<void>, reports: CallReports, catalogProviders: readonly ActionProviderRegistration[],
  recordConsent: (caller: ActionExecutionContext, enabled: readonly string[]) => void) {
  const systemRegistry = host.actionRegistry(), catalogRegistry = host.actionRegistry(undefined, "project-catalog");
  const membership = projectPluginMembershipActionProvider(catalogOwner, async projectId => {
    const reference = host.projects().find(project => project.project_id === projectId);
    return reference ? host.withExistingRuntime(reference, current => refreshRunningProjectPlugins(current.store, projectId)) : null;
  }, async projectId => {
    const reference = host.projects().find(project => project.project_id === projectId);
    if (reference) await host.withExistingRuntime(reference, current => currentInstalledPluginHost(current.store, projectId)?.refreshPublicActions());
  }, recordConsent);
  for (const [registry, registrations] of [[systemRegistry, providers], [catalogRegistry, [...catalogProviders, membership]]] as const) {
    for (const registration of registrations) {
    if (registration.provider.kind !== "system" || registration.provider.plugin_id) throw new Error("Platform actions require a system provider: " + registration.provider.provider_id);
      registry.registerProvider(registration);
    }
  }
  const passiveClient = (reference: LocalHostProjectReference): HostActionClient => host.actionClient(reference, false, "project-catalog");
  return {
    descriptor: (reference: ActionReference) => host.projectCatalogActionDescriptor(reference),
    passiveClient,
    client: (reference: LocalHostProjectReference): ActionClient => {
      const client = passiveClient(reference);
      const { invoke } = withPreparedActions(client, prepareHome, (caller, action, error) => refuseCall(reports, caller, action, error));
      return { discover: client.discover, discoverOne: client.discoverOne, invoke };
    },
  };
}

/**
 * Registers a project's providers in the order they were built. Their contracts are compiled first, a little at a time,
 * so that opening a project never holds the Host for the whole of it.
 */
async function registerProviders(registry: ActionRegistryPort, providers: readonly ActionProviderRegistration[]): Promise<void> {
  await precompileActionSchemas(providers.flatMap(provider => provider.definitions));
  for (const provider of providers) registry.registerProvider(provider);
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

/** A query that calls others as its caller (where actions are used, the AI kit): the caller's own client, in the caller's own scope. */
function callerOwnClient(host: MolisWorkLocalHost, caller: ActionCallContext): HostActionClient {
  const project = caller.project_id ? host.projects().find(row => row.project_id === caller.project_id) : undefined;
  if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
  return project ? host.actionClient(project) : host.homeActionClient();
}

/** Turning on the Assistant's automation card (specs/automation-recommender §7), keyed by the project's incarnation as the recommender sees it. */
function adoptionProvider(local: MolisWorkLocalHost, home: string, clientFor: (caller: ActionCallContext) => ActionClient): ActionProviderRegistration {
  return automationAdoptionProvider({ home, clientFor, incarnation: async caller => {
    const reference = local.projects().find(row => row.project_id === caller.project_id);
    if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
    return (await local.automationRecommendationEntry(reference, false)).incarnation;
  } });
}

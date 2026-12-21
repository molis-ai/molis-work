import type { ActionCallContext, ActionSubject, ActionView, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import type { LocalHost } from "./local-host.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import type { HostActionAccess } from "./project-host-actions.js";
import type { HostAuthorization } from "./project-host-authorization.js";
import type { HostHomeCatalog } from "./project-host-catalog.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { registerHostPlatformProviders } from "./project-host-platform.js";
import type { mainlinePresentations } from "./mainline-presentations.js";
import type { projectActionInstallationsIn } from "./project-plugin-ports.js";
import type { SharedAssistantStore } from "./assistant/assistant-store.js";
import type { RecommendationEntry } from "./automation-recommendations.js";
import type { AutomationOfferHooks } from "./automation-proactive.js";
import type { ActionCallLog } from "./action-call-log.js";
import type { HostObservation } from "./observation-host.js";
import type { HostSessions } from "./sessions-actions.js";
import type { SearchHost } from "./search-actions.js";
import type { PlacementHost } from "./placement-actions.js";
import type { ShelfPart } from "./shelf-part.js";
import type { ConnectorMcpDirectory, ProjectMcpManagementPort } from "./connectors/outbound-mcp.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import type { projectSyncAccess } from "./project-sync-access.js";
import type { projectSurfaceHome } from "./surface-home-http.js";
import type { projectSurfaceContext, projectSurfacePosition, projectSurfaceSearch } from "./surface-project-read.js";

/*
 * The narrow faces of the local Host (`MolisWorkLocalHost`, which implements all of them). A part of the Host that calls the Host takes
 * the faces it uses, not the whole Host; only what makes a Host or hands the whole of it on (the web entry's options and routes, the servers,
 * the Home services that compose the Agent Host and the Assistant) holds it whole (docs/platform/LOCAL-HOST.md).
 */

type Actions = HostActionAccess<MolisWorkProjectRuntime>;

/** The clients a caller acts through. */
export interface HostActionClients {
  client: Actions["client"];
  actionClient: Actions["actionClient"];
  homeActionClient: Actions["homeActionClient"];
  syncActionClient: Actions["syncActionClient"];
  sceneClient: Actions["sceneClient"];
  /**
   * The person at this computer's call context for one request, as a page makes it: what the Host registers itself by the person's
   * own permissions, a Runtime plugin's actions by its running installation's grants. Make a new one per request.
   */
  localPersonContext(reference?: LocalHostProjectReference, signal?: AbortSignal): Promise<ActionCallContext>;
}

/** What is registered in the Host's action directory, and the holds a call takes on it. */
export interface HostActionDirectory {
  registerAction: Actions["registerAction"];
  actionRegistry: Actions["actionRegistry"];
  inspectActionMetadata: Actions["inspectActionMetadata"];
  inspectOneActionMetadata: Actions["inspectOneActionMetadata"];
  inspectPreparedActionMetadata: Actions["inspectPreparedActionMetadata"];
  inspectPreparedOneActionMetadata: Actions["inspectPreparedOneActionMetadata"];
  inspectActions: Actions["inspectActions"];
  inspectRegisteredActions: Actions["inspectRegisteredActions"];
  inspectSceneMetadata: Actions["inspectSceneMetadata"];
  holdRequiredScene: Actions["holdRequiredScene"];
  prepareActionReview: Actions["prepareActionReview"];
  refuseUnlistedAction: Actions["refuseUnlistedAction"];
  /** The installations a project's actions run as, observed without reactivating plugins; `null` when the project is not open. */
  projectActionInstallations(project: LocalHostProjectReference): Promise<ReturnType<typeof projectActionInstallationsIn> | null>;
  /** A directory has already prepared these providers. Observe the same installation owner without reactivating plugins. */
  mainlinePresentations(project: string, client: BoundActionClient, subjects: ActionSubject[], signal: AbortSignal): ReturnType<typeof mainlinePresentations>;
}

/** The Host's projects and its own lifetime. */
export interface HostProjects {
  readonly instanceId: string;
  lifecycle(): LocalHostStatus["state"];
  status(): LocalHostStatus;
  projects(): LocalHostStatus["projects"];
  withProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>,
    options?: { activatePlugins?: boolean }): Promise<Result>;
  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean>;
  closedProjects: HostHomeCatalog["closedProjects"];
  partitions: HostHomeCatalog["partitions"];
  /** Runs `work` without it counting as use of the projects it reads (`ProjectLine.quietly`). */
  quietly<T>(work: () => T): T;
  /** Whether the project is open, asleep, closed on purpose or not opened yet, and when it was last used (`ProjectLine.rest`). */
  projectRest(storageKey: string): ReturnType<LocalHost<MolisWorkProjectRuntime>["projectRest"]>;
  /** A foreground stream keeps its open project awake and ends with the original project or page. */
  observeProjectActivity(reference: LocalHostProjectReference, lifetime: AbortSignal): AbortSignal;
  /** Settled once no call is under way in the project or waiting for it; nothing is opened. */
  projectUnused(reference: LocalHostProjectReference): Promise<void>;
  /** Puts an open project to sleep when nobody has used it for `idleMs` and nothing of it is running; whether it was closed. */
  sleepIfIdle(reference: LocalHostProjectReference, idleMs: number): Promise<boolean>;
  /** Synchronous count of active plugin background executions and command-kept jobs across open projects. */
  activeWorkCount(): number;
  close(): Promise<void>;
}

/** The Host's permission service, and the catalog reads a permission decision holds on to. */
export interface HostAuthorizationAccess {
  readonly permissions?: HostAuthorization["permissions"];
  ensureHomePermissions(homeDirectory: string, owner: StorageOwner): NonNullable<HostAuthorization["permissions"]>;
  recordEnabledConsent: HostAuthorization["recordEnabledConsent"];
  recordPersonEnabledConsent: HostAuthorization["recordPersonEnabledConsent"];
  runsPluginsBeside: HostAuthorization["runsPluginsBeside"];
  holdAuthorizationProject: HostHomeCatalog["holdAuthorizationProject"];
  assistantFolders: HostHomeCatalog["assistantFolders"];
  readAuthorizationFolder: HostHomeCatalog["readAuthorizationFolder"];
  overviewReadable: HostHomeCatalog["overviewReadable"];
  overviewHome: HostHomeCatalog["overviewHome"];
}

/** Which plugins a project reaches and runs. */
export interface HostPluginReach {
  projectPluginReach: HostHomeCatalog["projectPluginReach"];
  currentProjectPluginReach: HostHomeCatalog["currentProjectPluginReach"];
  partitionSyncMember: HostHomeCatalog["partitionSyncMember"];
  /** The plugin installations that run in an open project now; none for a project that is not open. */
  projectPluginInstalls(projectId: string): readonly PluginInstanceRecord[];
}

/** The Home's parts the Host holds, and the Home bindings a transport or the platform's startup makes. */
export interface HostHomeParts {
  readonly assistantStore?: SharedAssistantStore;
  readonly shelf?: ShelfPart;
  readonly search?: SearchHost;
  readonly placement?: PlacementHost;
  readonly observation?: HostObservation;
  readonly sessions?: HostSessions;
  readonly callLog?: ActionCallLog;
  readonly connectorMcp?: ConnectorMcpDirectory;
  readonly projectMcp: ProjectMcpManagementPort;
  readonly synchronization: ReturnType<typeof projectSyncAccess>;
  readonly surfaceHome: ReturnType<typeof projectSurfaceHome>;
  readonly surfacePosition: ReturnType<typeof projectSurfacePosition>;
  readonly surfaceSearch: ReturnType<typeof projectSurfaceSearch>;
  readonly surfaceOperation: ReturnType<typeof projectSurfaceContext>;
  readonly projectCatalogActions: ReturnType<typeof registerHostPlatformProviders>;
  holdMcpTool(view: ActionView): Promise<Awaited<ReturnType<AgentHostComposition["holdExternalMcpTool"]>> | Awaited<ReturnType<ConnectorMcpDirectory["holdTool"]>> | undefined>;
  ensureWebCatalog: HostHomeCatalog["ensureWebCatalog"];
  /** Platform startup injects the existing Catalog owner before accepting requests. */
  configurePersonalPlanning(home: string, withCatalog: LocalWebCatalogRunner): LocalWebCatalogRunner;
  /** A transport borrows this service; only the Host owns its lifetime. */
  ensureAgentService(homeDirectory: string, create: (owner: StorageOwner) => AgentHostComposition, beforeAcquire?: (home: string) => void): AgentHostComposition;
  /** Mounts the evaluation, once: at the start for a Host made with it, otherwise when the person first opens its page (BLIND-26). */
  mountEvaluation(): void;
  automationRecommendationEntry(reference: LocalHostProjectReference, scan: boolean, assistant?: AutomationOfferHooks): Promise<RecommendationEntry>;
}

/**
 * What an entry acting for the person reads of the Host (a page's web route, the MCP and CLI doors, the Assistant's rounds): its clients and
 * directory, its projects, its permission service and the Home parts — everything but which plugins a project reaches.
 */
export type HostPersonEntry = HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects;

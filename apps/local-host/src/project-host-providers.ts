import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration, type ActionReference, type ActionRegistryPort } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { precompileActionSchemas, refuseCall, type CallReports } from "@molis-ai/molis-work-kernel";
import { ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import type { DeclaredSceneRule } from "@molis-ai/molis-work-module-judgment-rules";
import { pluginStudioActionProvider } from "@molis-ai/molis-work-plugin-studio";
import { accountActionProvider } from "@molis-ai/molis-work-service-account";
import { LocalSqliteJournal, type StorageOwner } from "@molis-ai/molis-work-storage";
import { acceptanceProvider } from "./acceptance-review.js";
import { resolveHostProjectReference } from "./acceptance-http.js";
import { accountSessionForHost } from "./account-host.js";
import { actionUsagesProvider } from "./action-words.js";
import { skillCatalogProviderFor } from "./agent-definitions/skill-catalog-host.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { agentReviewProvider } from "./agent-review-http.js";
import { artifactActionProvider, artifactDocumentAuthority } from "./artifact-actions.js";
import { assistantDelegationProvider } from "./assistant/assistant-delegation-actions.js";
import { assistantPanelProvider, closeAssistantService } from "./assistant/assistant-http.js";
import { assistantSettingsProvider } from "./assistant/assistant-setting-records.js";
import type { SharedAssistantStore } from "./assistant/assistant-store.js";
import { onAttentionChangeOf } from "./attention-reader.js";
import { shellSubjectReader } from "./attention-http.js";
import { authorizationManagementProvider } from "./authorization-management.js";
import { automationAdoptionProvider } from "./automation-adoption.js";
import { automationCandidates } from "./automation-adoption.js";
import type { AutomationOfferHooks } from "./automation-recommendations.js";
import { assertAutomationProject, automationProjectSnapshot, projectDocumentTakers } from "./automation-adoption.js";
import type { RecommendationEntry } from "./automation-recommendations.js";
import type { AutomationRecommender } from "./automation-recommender/index.js";
import { hostBlueprints } from "./blueprint-http.js";
import { charactersActionProvider } from "./characters-host.js";
import { commandTierProvider } from "./board-permission.js";
import { computerHolderFor } from "./computer/computer-http.js";
import { openConfiguredModels } from "./configured-models.js";
import { resolveActionAccount } from "./connectors/action-account.js";
import { connectorAccountActionProvider } from "./connectors/actions.js";
import { createConnectorMcpDirectory, type ConnectorMcpDirectory, type ProjectMcpManagementPort } from "./connectors/outbound-mcp.js";
import { closeConnectorResources } from "./connectors/store.js";
import { contextOnboardingProvider } from "./context-onboarding-service.js";
import type { DraftReferences } from "./contextual/contextual-service.js";
import { closeHomeEvaluation, evaluationForHome } from "./evaluation/host.js";
import { closeHomeExtensionHost } from "./extension-host/extension-host.js";
import { homeActionProvider } from "./home-actions.js";
import { backgroundWorkUnderWay, hostOverviewSource } from "./home-overview.js";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { bindHomeSide, releaseHomeSide } from "./home-side.js";
import { closeHomeStorageLifetime } from "./home-storage-lifetime.js";
import { hostErrors } from "./host-log.js";
import { hostLog, logSearchIndexFailure } from "./host-log.js";
import { molisWorkHostProjectReference } from "./host-log.js";
import { pluginConsentProvider } from "./installed-plugin-consent-actions.js";
import { currentInstalledPluginHost, installedPluginsStarting } from "./installed-plugin-host.js";
import { installedPluginManifest, installedPluginManifestFor } from "./installed-stage-identity.js";
import { SystemFunctionsActions } from "./judgment-rules-actions.js";
import { completeSceneRuleTargets, registeredSubjectOffers, resolveJoinedRule, seedSceneRules, type SubjectOfferSource } from "./judgment-rules-host.js";
import { kitProviders } from "./kit-actions.js";
import { withConnectorsKitReport } from "./kit-actions.js";
import type { LocalHost, LocalHostOptions } from "./local-host.js";
import type { HostActionClient, HostSceneClient } from "./local-host-project-line.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { mainlineHost, mainlineProvider } from "./mainline-actions.js";
import { mainlineHeldReviews } from "./mainline-actions.js";
import { overviewReadProvider } from "./scope-installations.js";
import { partitionPluginHostFor } from "./partition-plugin-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { actionPermission, servicePermission, type EnabledPlugins } from "./permission-host.js";
import { isPersonalSpace, personalSpaceTitle } from "./personal-space.js";
import { createPlacementHost, type PlacementHost, type PlacementProjectRecord } from "./placement-actions.js";
import { onPlatformChange } from "./platform-sync-catalog.js";
import { homePluginActions, withPreparedActions } from "./plugin-actions-client.js";
import { pluginDataActionProvider } from "./plugin-data-export.js";
import { pluginInstallProviderFor } from "./plugin-install-composition.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { bindProjectNotifications } from "./plugin-notification-service.js";
import { ownerFilesRoot } from "./plugin-owner-files.js";
import { pluginPagesFor, retainHostPluginPages } from "./plugin-page-authority.js";
import { releasePluginStudioPageActivation } from "./plugin-page-http.js";
import { settledPluginRefresh } from "./plugin-route-operations.js";
import { closePluginStudioSandbox, pluginStudioAgentFor, pluginStudioSandboxFor } from "./plugin-studio-sandbox.js";
import type { WorkspacePathCheck } from "./project-capabilities.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { projectDeletedHooksFor } from "./project-deletion-service.js";
import { projectGuidanceActionProvider, projectRuntimeSettingProvider } from "./project-guidance-actions.js";
import type { MolisWorkLocalHost, MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host.js";
import { readyAgentHost, withPartitionPluginPorts, type ProjectPluginHost } from "./project-plugin-ports.js";
import { currentProjectPluginPlatforms, projectPluginJudge, projectPluginsActiveWorkCount, projectPluginsHaveWork } from "./project-plugin-state.js";
import { declarePartitionPlugins, refreshRunningProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
import { projectApprovalsProvider } from "./project-review-entry.js";
import { openProjectVersionStores } from "./project-version-stores.js";
import { openProjectWorkspaceProvider, projectPluginMembershipActionProvider, type ProjectCatalogOwner } from "./project-workspace-actions.js";
import { admitProviderRules } from "./judgment-rules-actions.js";
import { createSearchHost, type SearchHost } from "./search-actions.js";
import { ShelfPart } from "./shelf-part.js";
import { stateMachineRegistryProvider } from "./effective-plugin-manifests.js";
import { surfaceActionProvider } from "./surface-actions.js";
import type { SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { ensureSystemAgentService, releaseSystemAgentService } from "./system-agent-service.js";
import { projectMaterialsProvider } from "./system-materials-actions.js";
import { appearanceForHome, closeHomeAppearance } from "./product-home.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { createWebCatalogAccess } from "./web-routing.js";

export interface HostWebCatalogBinding {
  readonly home: string;
  readonly access: ReturnType<typeof createWebCatalogAccess>;
}

/** Live internal references shared between `MolisWorkLocalHost` and its assembly helpers. */
export interface LocalHostAssemblyContext {
  readonly localHost: MolisWorkLocalHost;
  readonly host: () => LocalHost<MolisWorkProjectRuntime>;
  readonly options: MolisWorkLocalHostOptions;
  readonly homeStorage: { readonly home: string; readonly owner: StorageOwner } | undefined;
  readonly readCatalog: SurfaceHomeCatalogReader;
  readonly catalogOwner: ProjectCatalogOwner;
  readonly checkWorkspacePath: WorkspacePathCheck;
  readonly draftReferences: DraftReferences;
  readonly callReports: Required<CallReports>;
  readonly subjectOfferRules: Map<string, DeclaredSceneRule>;
  readonly completeTargets: (offers: readonly SubjectOfferSource[], manifestsChanged?: boolean) => void;
  readonly ownerClosing: () => boolean;
  readonly webCatalog: () => HostWebCatalogBinding | undefined;
  readonly catalogRunner: () => LocalWebCatalogRunner | undefined;
  readonly agents: () => AgentHostComposition | undefined;
  readonly systemFunctions: () => SystemFunctionsActions | undefined;
  readonly closeRuntime: (runtime: MolisWorkProjectRuntime, reference: LocalHostProjectReference) => Promise<void>;
}

/** Keep the action log and view invalidation coupled to the same settled outcome. */
export function hostCallReports(host: Pick<MolisWorkLocalHost, "callLog" | "observation">, home: () => string | undefined): Required<CallReports> {
  return {
    observed: (caller, action, observation) => {
      try { host.observation?.observed(caller, action, observation); }
      finally {
        const directory = home();
        if (directory && action.plugin && observation.outcome.ok && !observation.aborted) {
          settledPluginRefresh(pluginPagesFor(directory), caller, action, observation);
        }
      }
    },
    settled: (caller, action, outcome) => { host.callLog?.record(caller, action, outcome); },
  };
}

/** A query that calls others as its caller (where actions are used, the AI kit): the caller's own client, in the caller's own scope. */
export function callerOwnClient(host: MolisWorkLocalHost, caller: ActionCallContext): HostActionClient {
  const project = caller.project_id ? host.projects().find(row => row.project_id === caller.project_id) : undefined;
  if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
  return project ? host.actionClient(project) : host.homeActionClient();
}

/** Turning on the Assistant's automation card (specs/automation-recommender §7), keyed by the project's incarnation as the recommender sees it. */
function adoptionProvider(local: MolisWorkLocalHost, home: string, clientFor: (caller: ActionCallContext) => ActionClient): ActionProviderRegistration {
  return automationAdoptionProvider({
    home, clientFor,
    incarnation: async caller => {
      const reference = local.projects().find(row => row.project_id === caller.project_id);
      if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
      return (await local.automationRecommendationEntry(reference, false)).incarnation;
    },
  });
}

/** Registers a project's providers in the order they were built; schemas compile incrementally first. */
async function registerProviders(registry: ActionRegistryPort, providers: readonly ActionProviderRegistration[]): Promise<void> {
  await precompileActionSchemas(providers.flatMap(provider => provider.definitions));
  for (const provider of providers) registry.registerProvider(provider);
}

/** Builds the `LocalHost` options (excluding reserved system actions/scenes, which stay inline in `project-host.ts`). */
export function createHostRuntimeOptions(context: LocalHostAssemblyContext): Omit<LocalHostOptions<MolisWorkProjectRuntime>, "instanceId" | "reservedSystemActions" | "reservedSystemScenes"> {
  const { localHost, options, callReports, subjectOfferRules } = context;
  const home = options.homeDirectory;
  const documentAuthority = artifactDocumentAuthority(projectId => context.host().openRuntimes().find(runtime => runtime.project_id === projectId));
  return {
    assertProjectAvailable: projectId => { if (home) assertPassiveProjectAvailable(home, projectId); },
    actionSettled: callReports.settled, actionObserved: callReports.observed,
    admitActionProvider: (provider, scenes) => admitProviderRules(home, provider, scenes),
    ...(options.recordedAnswer ? { recordedAnswer: options.recordedAnswer } : {}),
    pluginPermits: actionPermission(() => localHost.permissions?.service),
    inputAuthority: (caller, definition, provider, input) => {
      const document = documentAuthority(caller, definition, provider, input);
      if (!definition.action.account) return document;
      if (!home || document) throw new ActionError("actions.forbidden", "Invalid service action context", { text_key: "common.error.forbidden" });
      return resolveActionAccount(home, caller, definition, provider, input, localHost.permissions?.service,
        () => context.host().openRuntimes().find(runtime => runtime.project_id === caller.project_id));
    },
    actionProvidersChanged: (provider, scenes, offersChanged) => {
      localHost.search?.providerChanged(provider);
      if (!home || (!scenes?.length && !offersChanged)) return;
      const offers = registeredSubjectOffers(context.host().capabilities.descriptors(), home);
      if (scenes?.length) {
        try { for (const rule of seedSceneRules(home, provider, scenes, options.functions, offers)) subjectOfferRules.set(rule.rule.function_key, rule); }
        catch (error) { hostLog.warn("functions", "scene_rule_seed_failed", error); }
      }
      context.completeTargets(offers);
    },
    actionAvailability: options.actionAvailability, sceneAvailability: options.sceneAvailability,
    runtimeFactory: {
      open: reference => openHostProjectRuntime(reference, context),
      close: (runtime, reference) => context.closeRuntime(runtime, reference),
    },
  };
}

/** The Host's own providers are `system` and belong to no plugin; this is not a way to hand-register a plugin's actions. */
export function registerHostPlatformProviders(
  host: LocalHost<MolisWorkProjectRuntime>,
  providers: readonly ActionProviderRegistration[],
  catalogOwner: ProjectCatalogOwner,
  prepareHome: () => Promise<void>,
  reports: CallReports,
  catalogProviders: readonly ActionProviderRegistration[],
  recordConsent: (caller: ActionExecutionContext, enabled: readonly string[]) => void,
) {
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

/** Opens one project runtime, its stores, and its per-project system action providers. */
async function openHostProjectRuntime(reference: LocalHostProjectReference, context: LocalHostAssemblyContext): Promise<MolisWorkProjectRuntime> {
  const { localHost, options, homeStorage, readCatalog, catalogOwner, checkWorkspacePath, draftReferences } = context;
  const host = context.host();
  if (options.homeDirectory) assertPassiveProjectAvailable(options.homeDirectory, reference.project_id);
  const webCatalog = context.webCatalog();
  if (webCatalog) {
    await webCatalog.access.withCatalog({ homeDirectory: options.homeDirectory }, catalog => {
      if (catalog.recycle.isRecycled(reference.project_id)) throw hostErrors.project_closing("Cannot open a recycled project", { key: "workbench.project.error.recycled" });
    });
  }
  options.onRuntimeOpen?.(reference);
  await localHost.observation?.projectOpened(reference.project_id);
  const store = new LocalProjectDatabase(reference.storage_key, { homeStorage });
  const clock = options.clock ?? (() => new Date());
  const versions = openProjectVersionStores(store, clock, projectId => localHost.search?.changed(ARTIFACTS_PROVIDER_ID, projectId), options.homeDirectory);
  const runtime: MolisWorkProjectRuntime = { store, ...versions, project_id: reference.project_id };
  try {
    // The per-partition plugins' installation records are the Home install table's, for every reader of this partition (batch 107).
    if (options.homeDirectory) partitionPluginHostFor(options.homeDirectory, startPartitionPluginInstance).noteStore(store, reference.project_id);
    const providers: ActionProviderRegistration[] = [
      surfaceActionProvider({ store, reference, homeDirectory: options.homeDirectory, readCatalog, client: host.actionClient(reference), placement: () => localHost.placement, now: clock }),
      projectRuntimeSettingProvider(reference.project_id, store.db, () => context.agents()?.agentHost.descriptors() ?? [], () => context.agents()?.ready),
      openProjectWorkspaceProvider(runtime, catalogOwner, localHost.actionClient(reference), clock, options.directoriesFor, checkWorkspacePath),
      artifactActionProvider(runtime, { ...options, checkWorkspacePath }, localHost.actionClient(reference)),
      projectMaterialsProvider(runtime, localHost.actionClient(reference), { ...options, checkWorkspacePath }),
      projectGuidanceActionProvider(reference.project_id, store.db, clock),
    ];
    if (options.homeDirectory) {
      providers.push(
        charactersActionProvider(runtime, { ...options, homeDirectory: options.homeDirectory }, () => context.agents()?.charactersCatalog(runtime), () => localHost.shelf?.records() ?? [], localHost.permissions?.service),
        homeActionProvider(options.homeDirectory, reference.project_id, {
          actions: localHost.actionClient(reference), scenes: localHost.sceneClient(reference),
          functions: options.functions, readFunctions: context.systemFunctions()?.read, pageDrafts: draftReferences,
          projectPlugins: projectId => localHost.projectPluginReach(projectId),
        }, (judgment, caller) => {
          new LocalSqliteJournal(store.db).appendEvent({
            eventId: `event-${randomUUID()}`, projectId: reference.project_id, actorId: caller.actor_id,
            objectType: "judgment", objectId: judgment.judgment_id, type: "judgment_completed", reason: judgment.outcome,
            payload: { judgment_id: judgment.judgment_id }, at: judgment.created_at,
          });
        }),
      );
    }
    await registerProviders(host.actionRegistry(reference), providers);
    bindProjectNotifications(store.db, reference.project_id, localHost.actionClient(reference), options.homeDirectory);
    context.systemFunctions()?.openProject(reference.project_id, host.actionRegistry(reference));
    return runtime;
  } catch (error) {
    context.systemFunctions()?.closeProject(reference.project_id);
    store.close();
    throw error;
  }
}

/** Builds the Host's long-lived system action providers (`system`, none belonging to a plugin). */
export function buildPlatformProviders(
  context: LocalHostAssemblyContext,
  plugins: ProjectPluginHost,
  recommendations: AutomationRecommender | undefined,
  assistantStore: SharedAssistantStore | undefined,
  projectMcp: ProjectMcpManagementPort,
  connectorMcp: () => ConnectorMcpDirectory | undefined,
): ActionProviderRegistration[] {
  const { localHost, options } = context;
  const host = context.host(), home = options.homeDirectory;
  const callerClient = (caller: ActionCallContext) => callerOwnClient(localHost, caller);
  const taskReviews = mainlineHeldReviews(async () => (await readyAgentHost(plugins))?.reviews, () => computerHolderFor(localHost)?.() ?? null);
  const resolveProject = (projectId: string) => resolveHostProjectReference(host.projects(), home!, context.catalogRunner(), molisWorkHostProjectReference, projectId);
  const platform: ActionProviderRegistration[] = [
    accountActionProvider(() => accountSessionForHost(localHost)),
    ...(localHost.observation ? [localHost.observation.provider] : []),
    ...(localHost.sessions ? [localHost.sessions.provider] : []),
    actionUsagesProvider(callerClient, home ? () => localHost.permissions?.service : undefined),
    contextOnboardingProvider(),
    ...(home && recommendations ? [adoptionProvider(localHost, home, callerClient)] : []),
    agentReviewProvider(), assistantPanelProvider(), authorizationManagementProvider(), projectApprovalsProvider(), commandTierProvider(),
    mainlineProvider(callerClient, home ? mainlineHost(home, plugins) : undefined, taskReviews),
    ...kitProviders({ clientFor: callerClient, library: async () => context.agents()?.mcpLibrary(), plugins, home, permissions: () => localHost.permissions?.service }),
    overviewReadProvider({ source: () => hostOverviewSource(localHost), partitions: () => localHost.partitions() }),
    ...(assistantStore ? [
      assistantSettingsProvider(assistantStore),
      assistantDelegationProvider({ host: localHost, works: assistantStore, permissions: async () => (await readyAgentHost(plugins))?.workDelegations("prologue") }),
    ] : []),
    stateMachineRegistryProvider(home ? { homeDirectory: home, resolveProject } : undefined),
  ];
  if (home) {
    platform.push(
      acceptanceProvider(callerClient, localHost, resolveProject),
      pluginDataActionProvider({ homeDirectory: home, resolveProject }),
      appearanceForHome(home).provider(),
      pluginStudioActionProvider(home, () => ownerFilesRoot(home, PERSONAL_SPACE_PROJECT_ID), { agent: () => pluginStudioAgentFor(localHost), sandbox: () => pluginStudioSandboxFor(home) }),
      skillCatalogProviderFor(home, plugins, options.systemSkillsDirectory, options.completeText),
      pluginConsentProvider(new HomeConsentLedger(home), home),
      pluginInstallProviderFor(home, plugins, options.completeText, options.systemSkillsDirectory, localHost.permissions!.service),
      withConnectorsKitReport(connectorAccountActionProvider(home, (...args) => connectorMcp()!.remember(...args), projectMcp,
        caller => localHost.inspectActions(caller, host.projects().find(project => project.project_id === caller.project_id)),
        caller => caller.project_id ? localHost.actionClient(host.projects().find(project => project.project_id === caller.project_id)!) : localHost.homeActionClient(), {
          manifest: (installId, pluginId, projectId) => installedPluginManifestFor(installId, pluginId, localHost.shelf,
            reference => localHost.withProject(reference, runtime => installedPluginManifest(runtime.store.db, installId)),
            projectId == null ? undefined : host.projects().find(project => project.project_id === projectId) ?? null),
          projectNames: async () => new Map(context.catalogRunner()
            ? await context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => [project.project_id, project.display_name] as const))
            : []),
        }, localHost.permissions?.service), home, plugins),
      hostBlueprints(home, localHost, context.catalogRunner, callerClient, async () => (await readyAgentHost(plugins))?.descriptors() ?? []),
    );
  }
  return platform;
}

/** Initializes the Home's shell events, Shelf part, SystemFunctionsActions, and joined-rule watcher. */
export function initializeHomeCoreServices(home: string, context: LocalHostAssemblyContext) {
  const { localHost, options } = context, host = context.host();
  const { pages, release } = retainHostPluginPages(home);
  const unbind = pages.events.bindSubjectReader(shellSubjectReader(localHost));
  const attention = onAttentionChangeOf(project => pages.events.attention(project));
  const platformChanges = onPlatformChange(home, topic => pages.events.platform(topic));
  const stopShellEvents = () => { attention(); platformChanges(); unbind(); release(); };
  const shelf = new ShelfPart({
    home, actorId: LOCAL_PERSON_ACTOR_ID, ownerClosing: context.ownerClosing,
    servicePermits: servicePermission(() => localHost.permissions?.service, null),
    recordEnabledConsent: async manifest => localHost.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: null }, [manifest.plugin_uuid]),
    registry: host.actionRegistry(), client: homePluginActions(host),
    projectArtifacts: projectId => {
      const open = host.openRuntimes().find(runtime => runtime.project_id === projectId);
      return open ? { api: open.artifacts, process: open.processItems } : undefined;
    },
  });
  const createSystemFunctions = () => new SystemFunctionsActions(host.actionRegistry(), home, options.functions ?? {}, caller => {
    const project = caller.project_id ? host.projects().find(row => row.project_id === caller.project_id) : undefined;
    if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Judgment directory requires a project runtime", { text_key: "common.error.forbidden" });
    return { actions: project ? localHost.actionClient(project) : localHost.homeActionClient(), scenes: localHost.sceneClient(project), projectId: project?.project_id };
  }, localHost.permissions?.service);
  const stopJoinedRuleRefresh = onPluginChanged(changedHome => {
    if (changedHome !== home || !context.subjectOfferRules.size) return;
    try {
      for (const [key, rule] of context.subjectOfferRules) if (rule.joined) context.subjectOfferRules.set(key, resolveJoinedRule(home, rule));
      context.completeTargets(registeredSubjectOffers(host.capabilities.descriptors(), home), true);
    } catch (error) { hostLog.warn("functions", "scene_rule_targets_failed", error); }
  });
  return { stopShellEvents, shelf, createSystemFunctions, stopJoinedRuleRefresh };
}

/** Starts connector MCP sync, system agent binding, search, placement, and per-partition plugin services for a Home. */
export function startHomeBackgroundServices(
  home: string,
  context: LocalHostAssemblyContext,
  plugins: ProjectPluginHost,
  dueWokenPartitions: Set<string>,
): { readonly connectorMcp: ConnectorMcpDirectory; readonly search: SearchHost; readonly placement: PlacementHost } {
  const { localHost, options } = context, host = context.host();
  const connectorMcp = createConnectorMcpDirectory({ localHost, homeDirectory: home, permissions: localHost.permissions?.service });
  try { connectorMcp.sync(); } catch (error) { hostLog.warn("connections", "mcp_sync_failed", error); }
  const ownerContext = (ref: LocalHostProjectReference) => localWebActionContext(localHost, ref, LOCAL_OWNER_PERMISSIONS);
  ensureSystemAgentService(localHost, home, undefined, {
    workspaceFor: options.workspaceFor, workspacesFor: options.workspacesFor,
    directoriesFor: options.directoriesFor, prepareDirectory: options.prepareDirectory,
  });
  bindHomeSide(localHost, home, options, () => ensureSystemAgentService(localHost, home));
  const search = createSearchHost({
    homeDirectory: home, registry: host.actionRegistry(),
    refusedActions: (caller, project, select) => host.refusedActionViews(caller, project, select),
    sessionLifecycle: runtimeId => context.agents()?.agentHost.adapter(runtimeId).sessionLifecycle,
    project: projectId => host.projects().find(row => row.project_id === projectId && row.state !== "closing"),
    backgroundProject: projectId => dueWokenPartitions.has(projectId) ? undefined : host.projects().find(row => row.project_id === projectId && row.state !== "closing"),
    projectClient: reference => localHost.actionClient(reference), homeClient: () => localHost.homeActionClient(), ownerContext,
    knownProjects: async () => context.catalogRunner()
      ? [...await context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => project.project_id)), ...host.projects().map(project => project.project_id)] : null,
    catalogProjects: async () => context.catalogRunner()
      ? context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => ({ project_id: project.project_id, title: project.display_name }))) : [],
    openPersonalSpace: async () => {
      const space = context.catalogRunner() ? await context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => isPersonalSpace(project))) : undefined;
      if (!space) return undefined;
      const value = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
      await localHost.withProject(value, () => undefined);
      return value;
    },
    onError: logSearchIndexFailure,
  });
  const reference = (project: PlacementProjectRecord) => molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const placement = createPlacementHost({
    homeDirectory: home, registry: host.actionRegistry(),
    projects: async () => context.catalogRunner() ? context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions()) : null,
    open: async project => { const value = reference(project); await localHost.withProject(value, () => undefined); return value; },
    projectClient: value => localHost.actionClient(value), ownerContext, permissions: () => localHost.permissions?.service,
  });
  placement.settlePublishing();
  declarePartitionPlugins(home, host.actionRegistry());
  projectDeletedHooksFor(home).owners();
  partitionPluginHostFor(home, startPartitionPluginInstance).startServices(async (partitionId, work) => {
    const record = context.catalogRunner() ? await context.catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => project.project_id === partitionId)) : undefined;
    if (!record) throw new ActionError("actions.plugin_unavailable", "Plugin partition no longer exists", { text_key: "workbench.index.project-not-found" });
    const key = partitionId.trim(), alreadyOpen = host.projects().some(row => row.project_id === key && row.state !== "closing");
    if (!alreadyOpen) dueWokenPartitions.add(key);
    try { return await withPartitionPluginPorts(plugins, reference(record), work); }
    catch (error) {
      if (!alreadyOpen && !host.projects().some(row => row.project_id === key && row.state !== "closing")) dueWokenPartitions.delete(key);
      throw error;
    }
  });
  return { connectorMcp, search, placement };
}

/** Fills in the targets subject-offers rules still lack, once per change in the registered offers or the rules; the changed rules re-register. */
export function completeHostSubjectOfferTargets(
  homeDirectory: string, rules: ReadonlyMap<string, DeclaredSceneRule>, offers: readonly SubjectOfferSource[],
  previousCompleted: string, systemFunctions: SystemFunctionsActions | undefined, manifestsChanged = false,
): string {
  if (!rules.size) return previousCompleted;
  const seen = JSON.stringify([
    [...rules.values()].map(({ rule }) => [rule.function_key, rule.subject_kinds, rule.options]),
    offers.map(offer => [offer.project_id, offer.provider_id, offer.capability_id, offer.action.subject_kinds, offer.action.subject_offer_choices]),
  ]);
  if (seen === previousCompleted && !manifestsChanged) return previousCompleted;
  try {
    if (seen !== previousCompleted) completeSceneRuleTargets(homeDirectory, [...rules.values()], offers);
    systemFunctions?.refresh(offers);
    return seen;
  } catch (error) { hostLog.warn("functions", "scene_rule_targets_failed", error); return previousCompleted; }
}

export async function buildAutomationRecommendationEntry(
  localHost: MolisWorkLocalHost, host: LocalHost<MolisWorkProjectRuntime>, plugins: ProjectPluginHost,
  catalog: HostWebCatalogBinding | undefined, service: AutomationRecommender | undefined,
  reference: LocalHostProjectReference, scan: boolean, assistant?: AutomationOfferHooks,
): Promise<RecommendationEntry> {
  if (!catalog || !service) throw new ActionError("actions.service_unavailable", "Project catalog service is not ready", { text_key: "common.error.unavailable" });
  const snapshot = (current: MolisWorkProjectCatalog) => automationProjectSnapshot(catalog.home, current, reference, scan);
  const { seen, allows } = await catalog.access.withCatalog({ homeDirectory: catalog.home }, current => ({
    seen: snapshot(current), allows: scan ? projectPluginJudge(current, reference.project_id) : () => undefined,
  }));
  const runtime = host.projectClosingSignal(reference);
  const assertCurrent = () => {
    host.assertProjectOpenForCatalog(reference); runtime?.throwIfAborted();
    assertAutomationProject(seen, catalog.access.read(snapshot));
  };
  return {
    service, host: localHost, project: reference, incarnation: seen.incarnation, home: catalog.home, ...(assistant ? { assistant } : {}),
    source: { directories: seen.folders, assertCurrent }, files: localHost.projectCatalogActions.passiveClient(reference),
    candidates: caller => automationCandidates(catalog.home, plugins, reference, caller, allows),
    documentTakers: () => catalog.access.withCatalog({ homeDirectory: catalog.home }, current => projectDocumentTakers(current, reference.project_id)),
  };
}

/** Keeps an original project incarnation and any current Runtime lease across a management write. */
export function holdHostAuthorizationProject(host: LocalHost<MolisWorkProjectRuntime>, catalog: HostWebCatalogBinding | undefined, reference: LocalHostProjectReference): () => void {
  const project = (current: MolisWorkProjectCatalog) => {
    const record = current.getProject(reference.project_id);
    if (path.resolve(record.database_path) !== reference.storage_key || current.recycle.isRecycled(reference.project_id)) {
      throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
    }
    return record.created_at;
  };
  const created = catalog?.access.read(project), closing = host.projectClosingSignal(reference);
  return () => {
    host.assertProjectOpenForCatalog(reference); closing?.throwIfAborted();
    if (catalog && catalog.access.read(project) !== created) throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
  };
}

/** The person can see their folder names. Only the selected project's live, UPS-readable roots are usable. */
export function readHostAssistantFolders(catalog: HostWebCatalogBinding | undefined, checkWorkspacePath: WorkspacePathCheck, projectId: string, selected?: string) {
  if (!catalog) throw new ActionError("actions.forbidden", "Project catalog unavailable", { text_key: "common.error.forbidden" });
  return catalog.access.read(current => {
    assertPassiveProjectAvailable(catalog.home, projectId);
    const { directories: folders, revision } = current.projectDirectories(projectId), base = folders.find(folder => folder.default);
    const available = folders.filter(folder => !selected || folder.workspace_id === selected).map(folder => {
      const allowed = folder.state === "ok" && folder.realpath_verified && checkWorkspacePath({
        projectId, workspaceId: folder.workspace_id, folders, resourcePath: folder.canonical_path, caller: { project_id: projectId, principal: { kind: "assistant" } },
      })?.verdict === "allow";
      return {
        workspace_id: folder.workspace_id, name: folder.display_name, access: allowed ? folder.access : null,
        ...(selected && allowed && base ? {
          canonical_path: folder.canonical_path,
          directories: {
            revision, default: { workspace_id: base.workspace_id, canonical_path: base.canonical_path },
            folders: folders.map(({ workspace_id, canonical_path, access }) => ({ workspace_id, canonical_path, access })),
            instructions_trusted: false, review_each_change: true as const,
          },
        } : {}),
      };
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
export function readHostAuthorizationFolder(host: LocalHost<MolisWorkProjectRuntime>, catalog: HostWebCatalogBinding | undefined, projectId: string, workspaceId: string) {
  return catalog?.access.read(current => {
    assertPassiveProjectAvailable(catalog.home, projectId);
    const project = current.getProject(projectId);
    if (current.recycle.isRecycled(projectId)) throw new ActionError("actions.conflict", "Project was recycled", { text_key: "workbench.project.error.recycled" });
    const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
    host.assertProjectOpenForCatalog(reference);
    const folder = current.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId && item.access === "read_write");
    return { reference, created: project.created_at, folder };
  });
}

export function createHostSceneClient(client: HostSceneClient, refresh: () => Promise<void>): HostSceneClient {
  return {
    discoverScenes: async (caller, judgment, sceneRef) => { await refresh(); return client.discoverScenes(caller, judgment, sceneRef); },
    discoverScenesFor: async (caller, judgments, selection) => { await refresh(); return client.discoverScenesFor(caller, judgments, selection); },
    usages: async (caller, judgment) => { await refresh(); return client.usages(caller, judgment); },
    targets: async (caller, judgment, selection) => { await refresh(); return client.targets(caller, judgment, selection); },
    bind: async (caller, binding, options) => { await refresh(); return client.bind(caller, binding, options); },
    runScene: async (caller, scene, id, event) => { await refresh(); return client.runScene(caller, scene, id, event); },
  };
}

export function registerHostBesidePlugins(besidePartitions: Map<string, Set<EnabledPlugins>>, projectId: string, plugins: EnabledPlugins): () => void {
  const sets = besidePartitions.get(projectId) ?? new Set();
  sets.add(plugins);
  besidePartitions.set(projectId, sets);
  return () => { sets.delete(plugins); if (!sets.size && besidePartitions.get(projectId) === sets) besidePartitions.delete(projectId); };
}

export function readHostProjectPluginReach(webCatalog: HostWebCatalogBinding | undefined, partitionId: string): ((pluginId: string) => boolean | undefined) | undefined {
  if (!webCatalog) return undefined;
  return webCatalog.access.ready ? webCatalog.access.read(catalog => projectPluginJudge(catalog, partitionId)) : () => false;
}

export function filterHostOverviewReadable(webCatalog: HostWebCatalogBinding | undefined, options: MolisWorkLocalHostOptions, caller: ActionCallContext, candidates: readonly string[]): readonly string[] {
  if (webCatalog && !webCatalog.access.ready) return [];
  const live = webCatalog?.access.ready ? webCatalog.access.read(catalog => new Set(catalog.listPartitions().map(row => row.project_id))) : undefined;
  return candidates.filter(id => (!live || live.has(id)) && (options.overviewProjectAccess?.(caller, id) ?? true));
}

export async function listHostPartitions(home: string | undefined, catalogRunner: LocalWebCatalogRunner | undefined): Promise<Array<{ project_id: string; display_name: string }>> {
  if (!home || !catalogRunner) return [];
  const rows = await catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions());
  return rows.map(row => ({ project_id: row.project_id, display_name: isPersonalSpace(row) ? personalSpaceTitle() : row.display_name }));
}

export async function listHostClosedProjects(host: LocalHost<MolisWorkProjectRuntime>, home: string | undefined, catalogRunner: LocalWebCatalogRunner | undefined): Promise<LocalHostProjectReference[]> {
  if (!home || !catalogRunner) return [];
  const open = new Set(host.projects().filter(project => project.state !== "closing").map(project => project.storage_key));
  const rows = await catalogRunner({ homeDirectory: home }, catalog => catalog.listPartitions());
  return rows.map(row => molisWorkHostProjectReference({ databasePath: row.database_path, projectId: row.project_id }))
    .filter(reference => !open.has(reference.storage_key) && fs.existsSync(reference.storage_key));
}

export async function resolveHostProjectPluginReach(home: string | undefined, catalogRunner: LocalWebCatalogRunner | undefined, projectId: string): Promise<(pluginId: string) => boolean | undefined> {
  if (!catalogRunner || !home) throw hostErrors.catalog_unavailable("Project catalog is not ready", { key: "workbench.project.error.catalog-pending" });
  return catalogRunner({ homeDirectory: home }, catalog => projectPluginJudge(catalog, projectId));
}

export async function sleepHostProjectIfIdle(
  localHost: MolisWorkLocalHost, host: LocalHost<MolisWorkProjectRuntime>, dueWokenPartitions: Set<string>, reference: LocalHostProjectReference, idleMs: number,
): Promise<boolean> {
  const slept = await host.sleepIfIdle(reference.storage_key, idleMs, async () => {
    const running = await host.withExistingRuntime(reference, runtime =>
      projectPluginsHaveWork(runtime.store, runtime.project_id) || installedPluginsStarting(runtime.store, runtime.project_id));
    if (running !== false) return true;
    const source = hostOverviewSource(localHost);
    return source ? backgroundWorkUnderWay(source, { project_id: reference.project_id, display_name: reference.project_id }) : false;
  });
  if (slept) {
    const projectId = reference.project_id.trim();
    dueWokenPartitions.delete(projectId);
    localHost.search?.projectClosed(projectId);
  }
  return slept;
}

export function closeLocalHostResources(
  localHost: MolisWorkLocalHost,
  closing: { started?: boolean; completed: Set<string>; attempt?: Promise<void>; work?: Promise<void> },
  deps: {
    readonly host: LocalHost<MolisWorkProjectRuntime> | undefined; readonly options: MolisWorkLocalHostOptions;
    readonly personalPlanningHome: string | undefined; readonly stopJoinedRuleRefresh?: () => void;
    readonly stopShellEvents?: () => void; readonly draftReferences: DraftReferences;
    readonly systemFunctions?: SystemFunctionsActions; readonly agents?: { readonly service: AgentHostComposition };
    readonly catalogCalls: { close(): Promise<void> }; readonly webCatalog?: HostWebCatalogBinding;
  },
): Promise<void> {
  return closeHomeStorageLifetime(localHost, closing, [
    ["joined-scene-rules", () => deps.stopJoinedRuleRefresh?.()], ["shell-events", () => deps.stopShellEvents?.()],
    ["page-drafts", () => deps.draftReferences.close()], ["evaluation", () => closeHomeEvaluation(deps.personalPlanningHome)],
    ["search", () => localHost.search?.close()], ["placement", () => localHost.placement?.close()],
    ["projects", async () => { if (deps.host) await deps.host.close(); }],
    ["partition-plugins", () => existingPartitionPluginHost(deps.options.homeDirectory)?.close()],
    ["functions", () => deps.systemFunctions?.dispose()], ["agents", () => deps.agents?.service.dispose()],
    ["shelf", () => localHost.shelf?.close()], ["studio-page", () => releasePluginStudioPageActivation(localHost)],
    ["studio-sandbox", async () => { if (deps.options.homeDirectory) await closePluginStudioSandbox(deps.options.homeDirectory); }],
    ["extension-host", async () => { if (deps.options.homeDirectory) await closeHomeExtensionHost(deps.options.homeDirectory); }],
    ["permissions", () => localHost.permissions?.close()], ["observation", () => localHost.observation?.close()],
    ["sessions", () => localHost.sessions?.close()], ["appearance", () => closeHomeAppearance(deps.personalPlanningHome)],
    ["assistant", () => localHost.assistantStore?.close()],
  ], async () => { await Promise.all([deps.catalogCalls.close(), deps.webCatalog?.access.close()]); }, [
    ["connectors", () => closeConnectorResources(deps.options.homeDirectory, localHost.connectorMcp)],
    ["home-side", () => { closeAssistantService(localHost); releaseSystemAgentService(localHost); releaseHomeSide(localHost); }],
  ]);
}

export function mountHostEvaluation(
  localHost: MolisWorkLocalHost, host: LocalHost<MolisWorkProjectRuntime>, home: string,
  options: MolisWorkLocalHostOptions, catalogRunner: () => LocalWebCatalogRunner | undefined,
): void {
  const owner = evaluationForHome(home, {
    clientFor: caller => callerOwnClient(localHost, caller),
    person: signal => localHost.localPersonContext(undefined, signal),
    completion: options.completeText,
    withModels: async read => {
      const runner = catalogRunner();
      if (runner) return runner({ homeDirectory: home }, catalog => read(catalog.models));
      const opened = openConfiguredModels(home);
      try { return read(opened?.store); } finally { opened?.storage.close(); }
    },
  });
  host.actionRegistry().registerProvider(owner.provider());
}

export function listHostProjectPluginInstalls(host: LocalHost<MolisWorkProjectRuntime>, personalPlanningHome: string | undefined, projectId: string): readonly PluginInstanceRecord[] {
  const runtime = host.openRuntimes().find(item => item.project_id === projectId);
  if (!runtime || !runtime.store.db.open) return [];
  const records = pluginInstallRecords(runtime.store.db).list();
  if (!personalPlanningHome) return records;
  const platforms = [...currentProjectPluginPlatforms(runtime.store, projectId), currentInstalledPluginHost(runtime.store, projectId)?.platform];
  const running = new Set(platforms.flatMap(platform => platform?.supervisor.states().flatMap(state => state.status === "running" && state.install_id ? [state.install_id] : []) ?? []));
  return records.filter(record => running.has(record.install_id));
}

export function countHostActiveWork(host: LocalHost<MolisWorkProjectRuntime>): number {
  let count = 0;
  for (const runtime of host.openRuntimes()) count += projectPluginsActiveWorkCount(runtime.store, runtime.project_id);
  return count;
}

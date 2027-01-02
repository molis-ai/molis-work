import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { SESSIONS_HISTORY_PERMISSION, SESSIONS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";
import { spaceName } from "./personal-space.js";
import { bindLocalWebProjectAiActions, LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { projectGuidanceEntries } from "./project-guidance-actions.js";
import { projectLinesFor } from "./project-lines.js";
import { hostArrangement } from "./arrangement-host.js";
import { assistantPersonActions } from "./assistant/assistant-action-policy.js";
import {
  ActionError, PERSONAL_SPACE_PROJECT_ID,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration, type ActionReference,
  LOCAL_PERSON_ACTOR_ID, requireSynchronous,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { refuseCall, type CallReports } from "@molis-ai/molis-work-kernel";
import { pluginInteraction } from "./plugin-agent-service.js";
import { pluginStudioActionProvider } from "@molis-ai/molis-work-plugin-studio";
import { accountActionProvider } from "@molis-ai/molis-work-service-account";
import { resolveHostProjectReference } from "./acceptance-http.js";
import { acceptanceProvider } from "./acceptance-review.js";
import { lettersProvider } from "./page-letters.js";
import { accountSessionForHost } from "./account-host.js";
import type { ActionCallLog } from "./action-call-log.js";
import { actionUsagesProvider, type UsageHome } from "./action-usages.js";
import { characterOriginalsProvider } from "./characters-host.js";
import { skillCatalogProviderFor } from "./agent-definitions/skill-catalog-host.js";
import { promptsActionProvider } from "./agent-definitions/skill-settings-http.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { agentReviewProvider } from "./agent-review-http.js";
import { assistantPanelProvider } from "./assistant/assistant-http.js";
import { assistantRefused, assistantSettingsProvider } from "@molis-ai/molis-work-service-assistant";
import { modelSettingsProvider } from "@molis-ai/molis-work-service-models";
import type { SharedAssistantStore } from "./assistant/assistant-host-store.js";
import { authorizationManagementProvider } from "./authorization-management.js";
import { automationAdoptionProvider } from "./automation-adoption.js";
import type { RecommendationEntry } from "./automation-recommendations.js";
import type { AutomationRecommender } from "./automation-recommender/index.js";
import { hostBlueprints, scenePacks } from "./blueprint-http.js";
import { commandTierProvider } from "./board-permission.js";
import { agentChecksProvider } from "./agent-checks.js";
import { agentNetworkProvider } from "./agent-network.js";
import { agentSurfaceProvider } from "./agent-surface.js";
import { installedPagesPort, notificationsProvider } from "./notifications/http.js";
import { browserSettingsProvider } from "./browser/browser-http.js";
import { computerHolderFor, computerSettingsProvider } from "./computer/computer-http.js";
import { type ConnectorMcpDirectory, type ProjectMcpManagementPort } from "@molis-ai/molis-work-service-connectors";
import { connectionsActionProvider } from "./connector-actions.js";
import { contextOnboardingProvider } from "./context-onboarding-service.js";
import { stateMachineRegistryProvider } from "./effective-plugin-manifests.js";
import { hostOverviewSource } from "./home-overview.js";
import { homeConsentLedger } from "./home-plugin-store.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { pluginConsentProvider } from "./installed-plugin-consent-actions.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { installedPluginManifest, installedPluginManifestFor } from "./installed-stage-identity.js";
import { kitProviders, withConnectorsKitReport } from "./kit-actions.js";
import type { LocalHost } from "./local-host.js";
import type { HostActionClient } from "./local-host-project-line.js";
import { mainlineHeldReviews, mainlineHost, mainlineProvider } from "./mainline-actions.js";
import type { HostObservation } from "./observation-host.js";
import type { HostPermissions } from "./permission-host.js";
import { withPreparedActions } from "./plugin-actions-client.js";
import { pluginContextProvider } from "./plugin-context-provider.js";
import { pluginContextSettingsProvider } from "./plugin-context-settings-http.js";
import { personalAccessSettingsProvider } from "./personal-access-http.js";
import { voiceInputProvider, voiceSettingsProvider } from "./voice/voice-http.js";
import { pluginDataActionProvider } from "./plugin-data-export.js";
import { pluginInstallProviderFor, pluginTrialRenewalOf } from "./plugin-install-composition.js";
import { pluginStudioTrials } from "./plugin-studio/trials.js";
import { ownerFilesRoot } from "./plugin-owner-files.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { settledPluginRefresh } from "./plugin-route-operations.js";
import { pluginStudioAttachments } from "./plugin-studio/attachments.js";
import { pluginStudioCatalog } from "./plugin-studio/catalog.js";
import { pluginStudioQaBrowserFor } from "./plugin-studio/qa-browser.js";
import { pluginStudioRoundsFor } from "./plugin-studio/rounds.js";
import { pluginStudioSandboxFor, studioSandboxPreviewHandle } from "./plugin-studio/sandbox.js";
import { appearanceForHome } from "./product-home.js";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";
import { readyAgentHost, type ProjectPluginHost } from "./project-plugin-ports.js";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { conversationNames } from "./conversation-names.js";
import { conversationsProvider } from "./conversations.js";
import { effectivePluginManifests, knownPluginManifests } from "./effective-plugin-manifests.js";
import { memoryHostFor } from "./memory/memory-host.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";
import { refreshRunningProjectPlugins } from "./project-plugins.js";
import { projectApprovalsProvider } from "./project-review-entry.js";
import { projectPluginMembershipActionProvider, type ProjectCatalogOwner } from "./project-workspace-actions.js";
import { overviewReadProvider } from "./scope-installations.js";
import type { HostSessions } from "./sessions-actions.js";
import type { ShelfPart } from "./shelf-part.js";
import { syncStatusActionsProvider } from "./space-sync-http.js";
import { connectorWebDoorProvider } from "./web-connector-connections.js";
import { modelWebSettingsProvider } from "./web-model-settings.js";
import { projectSettingsProvider, type LocalWebCatalogRunner } from "./web-project-settings.js";

/** The Host's own providers are `system` and belong to no plugin; this is not a way to hand-register a plugin's actions. */
export function registerHostPlatformProviders(host: LocalHost<MolisWorkProjectRuntime>, providers: readonly ActionProviderRegistration[], catalogOwner: ProjectCatalogOwner,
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

/** Keep the action log and view invalidation coupled to the same settled outcome. */
export function hostCallReports(host: { readonly callLog?: ActionCallLog; readonly observation?: HostObservation }, home: () => string | undefined): Required<CallReports> {
  return {
    observed: (caller, action, observation) => {
      try { host.observation?.observed(caller, action, observation); }
      finally {
        const directory = home();
        if (directory && action.plugin && observation.outcome.ok) {
          settledPluginRefresh(directory, pluginPagesFor(directory), caller, action, observation);
        }
      }
    },
    settled: (caller, action, outcome) => { host.callLog?.record(caller, action, outcome); },
  };
}

/** A query that calls others as its caller (where actions are used, the AI kit): the caller's own client, in the caller's own scope. */
export function callerOwnClient(
  host: { projects(): readonly LocalHostProjectReference[]; actionClient(reference: LocalHostProjectReference): HostActionClient; homeActionClient(): HostActionClient },
  caller: ActionCallContext,
): HostActionClient {
  const project = caller.project_id ? host.projects().find(row => row.project_id === caller.project_id) : undefined;
  if (caller.project_id && !project) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
  return project ? host.actionClient(project) : host.homeActionClient();
}

/** Turning on the Assistant's automation card (specs/automation-recommender §7), keyed by the project's incarnation as the recommender sees it. */
function adoptionProvider(
  local: { projects(): readonly LocalHostProjectReference[]; automationRecommendationEntry(reference: LocalHostProjectReference, scan: boolean): Promise<RecommendationEntry> },
  home: string,
  clientFor: (caller: ActionCallContext) => ActionClient,
): ActionProviderRegistration {
  return automationAdoptionProvider({
    home, clientFor,
    incarnation: async caller => {
      const reference = local.projects().find(row => row.project_id === caller.project_id);
      if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
      return (await local.automationRecommendationEntry(reference, false)).incarnation;
    },
  });
}

/** What the Host offers for as long as it runs, registered here and nowhere else: all `system`, none a plugin's. */
export function buildHostPlatformProviders(parts: {
  readonly localHost: Parameters<typeof acceptanceProvider>[1]
    & Parameters<typeof hostBlueprints>[1]
    & Parameters<typeof hostOverviewSource>[0]
    & Parameters<typeof memoryHostFor>[0]
    & UsageHome["host"]
    & {
      readonly observation?: HostObservation;
      readonly sessions?: HostSessions;
      readonly shelf?: ShelfPart;
      readonly permissions?: HostPermissions;
      actionClient(reference: LocalHostProjectReference): HostActionClient;
      homeActionClient(): HostActionClient;
      inspectActions(caller: ActionCallContext, reference?: LocalHostProjectReference): ReturnType<LocalHost<MolisWorkProjectRuntime>["inspectActions"]>;
      withProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>): Promise<Result>;
      automationRecommendationEntry(reference: LocalHostProjectReference, scan: boolean): Promise<RecommendationEntry>;
    };
  readonly host: LocalHost<MolisWorkProjectRuntime>;
  readonly options: MolisWorkLocalHostOptions;
  readonly plugins: ProjectPluginHost;
  readonly catalogRunner: () => LocalWebCatalogRunner | undefined;
  readonly agents: () => AgentHostComposition | undefined;
  readonly recommendations?: AutomationRecommender;
  readonly assistantStore?: SharedAssistantStore;
  readonly projectMcp: ProjectMcpManagementPort;
  readonly connectorMcp: () => ConnectorMcpDirectory | undefined;
}): ActionProviderRegistration[] {
  const { localHost, host, options, plugins, catalogRunner, agents, recommendations, assistantStore, projectMcp, connectorMcp } = parts;
  const home = options.homeDirectory;
  const callerClient = (caller: ActionCallContext) => callerOwnClient(localHost, caller);
  const taskReviews = mainlineHeldReviews(async () => (await readyAgentHost(plugins))?.reviews, () => computerHolderFor(localHost)?.() ?? null);
  const resolveProject = (projectId: string) => resolveHostProjectReference(host.projects(), home!, catalogRunner(), molisWorkHostProjectReference, projectId);
  const platform: ActionProviderRegistration[] = [
    accountActionProvider(() => accountSessionForHost(localHost)),
    ...(localHost.observation ? [localHost.observation.provider] : []),
    ...(localHost.sessions ? [localHost.sessions.provider] : []),
    actionUsagesProvider(callerClient, home ? { directory: home, host: localHost } : undefined, home ? () => localHost.permissions?.service : undefined),
    contextOnboardingProvider(),
    ...(home && recommendations ? [adoptionProvider(localHost, home, callerClient)] : []),
    ...(home ? [notificationsProvider(home, async () => { const catalog = catalogRunner(); return catalog ? await installedPagesPort(catalog, home)() : []; })] : []),
    agentReviewProvider(), assistantPanelProvider(), authorizationManagementProvider(), projectApprovalsProvider(), pluginContextProvider(), commandTierProvider(), agentNetworkProvider(), agentSurfaceProvider(), agentChecksProvider(), voiceInputProvider(localHost),
    browserSettingsProvider(), computerSettingsProvider(), voiceSettingsProvider(), promptsActionProvider(), connectorWebDoorProvider(), modelWebSettingsProvider(),
    pluginContextSettingsProvider(), personalAccessSettingsProvider(), projectSettingsProvider(home),
    mainlineProvider(callerClient, home ? mainlineHost(home, plugins, { ...(localHost.observation ? { observation: localHost.observation } : {}), ...(assistantStore ? { works: assistantStore } : {}), agents: () => readyAgentHost(plugins),
      keptFromAi: (projectId, subject) => localHost.search?.keptFromAi(projectId, subject) ?? false,
      refusedAssistant: (caller, view) => assistantRefused(localHost.permissions?.service, view, caller) }, {
      home, permissions: () => localHost.permissions?.service, partitions: () => localHost.partitions(), lines: () => projectLinesFor(localHost, home), host: () => localHost,
      keptFromAi: (projectId, subject) => localHost.search?.keptFromAi(projectId, subject) ?? false,
      ...(assistantStore ? { conversationNames: conversationNames({ works: assistantStore, memory: () => memoryHostFor(localHost)?.service, agents: () => readyAgentHost(plugins), manifests: () => knownPluginManifests(home), clientFor: callerClient }) } : {}),
    }) : undefined, taskReviews),
    ...(home && assistantStore ? [conversationsProvider({ works: assistantStore, agents: () => readyAgentHost(plugins), memory: () => memoryHostFor(localHost)?.service, clientFor: callerClient,
      permissions: () => localHost.permissions?.service, partitions: () => localHost.partitions(), manifests: projectId => effectivePluginManifests(projectId, home, manifest => !!manifest.agent),
      nameOf: manifest => pluginNameWords(manifest, manifestWordResolver(pluginPackageText(manifest))).name })] : []),
    ...kitProviders({ clientFor: callerClient, library: async () => agents()?.mcpLibrary(), plugins, home, permissions: () => localHost.permissions?.service }),
    overviewReadProvider({ source: () => hostOverviewSource(localHost), partitions: () => localHost.partitions() }),
    ...(assistantStore ? [assistantSettingsProvider(assistantStore)] : []),
    stateMachineRegistryProvider(home ? { homeDirectory: home, resolveProject } : undefined),
  ];
  if (home) {
    const studioTrials = pluginStudioTrials(home, () => pluginTrialRenewalOf(localHost), () => studioSandboxPreviewHandle(home)), studioAttachments = pluginStudioAttachments(home), studioCatalog = pluginStudioCatalog({ home, host: localHost, person: (space, signal) => localHost.localPersonContext(space, signal), permissions: () => localHost.permissions?.service, personalSpace: () => resolveProject(PERSONAL_SPACE_PROJECT_ID) });
    platform.push(
      acceptanceProvider(callerClient, localHost, resolveProject),
      characterOriginalsProvider(home),
      lettersProvider(home, localHost, callerClient, resolveProject),
      pluginDataActionProvider({ homeDirectory: home, resolveProject }),
      appearanceForHome(home).provider(),
      modelSettingsProvider(home),
      syncStatusActionsProvider(home),
      pluginStudioActionProvider(home, () => ownerFilesRoot(home, PERSONAL_SPACE_PROJECT_ID), { agent: () => pluginStudioRoundsFor(localHost), browser: () => pluginStudioQaBrowserFor(home), sandbox: () => pluginStudioSandboxFor(home),
        catalog: () => studioCatalog, attachments: () => studioAttachments, questions: () => pluginInteraction, trials: () => studioTrials,
        // As the person, in their own space, for what only the person asks of the Studio (`plugin_builder.tables.move`).
        installed: () => ({ call: async (caller, plugin, capability_id, input) => {
          const reference = await resolveProject(PERSONAL_SPACE_PROJECT_ID);
          if (!reference) throw new ActionError("actions.scope_mismatch", "The personal space is not open", { text_key: "common.error.unavailable" });
          const own = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS, caller.signal, { assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.()); } });
          return localHost.actionClient(reference).invoke(own, { capability_id, provider_id: plugin }, input);
        }, join: async (caller, plugin, space) => {
          const reference = await resolveProject(space);
          if (!reference) throw new ActionError("actions.missing", "The person has no such space", { text_key: "common.error.not-found" });
          const own = await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS, caller.signal, { assertCurrent: () => { requireSynchronous(caller.assert_authority_current?.()); } });
          await localHost.actionClient(reference).invoke(own, { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, { changes: [{ plugin_id: plugin, enabled: true }] });
        } }) }),
      skillCatalogProviderFor(home, plugins, options.systemSkillsDirectory, options.completeText),
      pluginConsentProvider(homeConsentLedger(home), home),
      pluginInstallProviderFor(home, plugins, options.completeText, options.systemSkillsDirectory, localHost.permissions!.service),
      withConnectorsKitReport(connectionsActionProvider(home, (...args) => connectorMcp()!.remember(...args), projectMcp,
        caller => localHost.inspectActions(caller, host.projects().find(project => project.project_id === caller.project_id)),
        caller => caller.project_id ? localHost.actionClient(host.projects().find(project => project.project_id === caller.project_id)!) : localHost.homeActionClient(), {
          manifest: (installId, pluginId, projectId) => installedPluginManifestFor(installId, pluginId, localHost.shelf,
            reference => localHost.withProject(reference, runtime => installedPluginManifest(runtime.store.db, installId)),
            projectId == null ? undefined : host.projects().find(project => project.project_id === projectId) ?? null),
          projectNames: async () => new Map(catalogRunner()
            ? await catalogRunner()!({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => [project.project_id, spaceName(project)] as const))
            : []),
        }, localHost.permissions?.service), home, plugins),
      hostArrangement(home, {
        arrangementOf: workId => assistantStore?.().get(LOCAL_PERSON_ACTOR_ID, workId).arrangement?.id,
        person: assistantPersonActions(localHost, (reference, decision, signal) =>
          localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS, decision?.signal ?? signal, decision)).personClient,
        project: async projectId => {
          const project = (await localHost.partitions()).find(row => row.project_id === projectId);
          const reference = project && await resolveProject(projectId);
          if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime", { text_key: "common.error.forbidden" });
          return { reference, title: project.display_name };
        },
        guidance: reference => projectGuidanceEntries(localHost, reference), packs: locale => scenePacks(home, locale),
        sessions: reference => bindLocalWebProjectAiActions(localHost, reference, [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]),
      }),
      hostBlueprints(home, localHost, catalogRunner, callerClient, async () => (await readyAgentHost(plugins))?.descriptors() ?? []),
    );
  }
  return platform;
}

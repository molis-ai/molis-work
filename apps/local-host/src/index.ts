export { markTeamRevoked, resumeTeamEvictions } from "./team-spaces.js";
export { accountSessionForHost } from "./account-host.js";
export {syncDocumentFiles} from './sync-owner-connections.js';
export { onboardingTakers, type OnboardingTaker } from "./onboarding.js";
export { openRuntimeProjectCopyDirectory, type RuntimeProjectCopyDirectory, type RuntimeProjectCopyInput } from "./runtime-sync-discovery.js";
export { installMolisWorkHome, prepareDesktopHome } from "./installer/home.js";
export {openProjectCopyJournal} from './personal-project-copy.js';
export {
  listCopyableLocalProjects,
  previewLocalProjectsCopy,
  executeLocalProjectsCopy,
  type CopyableLocalProject,
  type LocalProjectsCopyContext,
  type LocalProjectsCopyPreviewResult,
  type LocalProjectsCopyExecuteResult,
} from './personal-project-copy.js';

export type { MolisWorkHomeInstallOptions, MolisWorkHomeInstallResult, MolisWorkHomeInstallStatus, MolisWorkHomeInstallStep } from "./installer/home-contract.js";
export { computeBuildSourceDigest, writeMolisWorkBuildManifest, digestPaths } from "./installer/home-source.js";
export type { MolisWorkBuildManifest } from "./installer/home-source.js";
export { RuntimeIntegrationService } from "./installer/runtime-integration.js";
export { readRuntimeConfigBackup, sealRuntimeConfigBackup, RUNTIME_CONFIG_BACKUP_OWNER, type RuntimeConfigBackupReference } from "./installer/runtime-integration-contract.js";
export { SUPPORTED_RUNTIME_IDS, isSupportedRuntimeId } from "./installer/runtime-integration-contract.js";
export type { SupportedRuntimeId, RuntimeIntegrationAction, RuntimeConnectionState, RuntimeIntegrationDetection, RuntimeIntegrationChange, RuntimeIntegrationPlan, RuntimeIntegrationConfirmation, RuntimeIntegrationResultStatus, RuntimeIntegrationResult, RuntimeIntegrationValidationContext, RuntimeIntegrationServiceOptions } from "./installer/runtime-integration-contract.js";
export { RuntimeProjectConnection } from "./runtime-context.js";
export { createRuntimePanelSessionLinker } from "./runtime-context.js";
export { runtimeContextHostFromEnvironment, runtimeSessionHostSignalsFromEnvironment } from "./runtime-context.js";
export type { MolisWorkRuntimeContextHost } from "./runtime-context.js";
export { prepareLocalProjectStorage } from "./catalog-lookup.js";
export { PluginHostExecutor } from "./plugin-executor.js";
export { hostDependencyCheck, type PluginDependencyCheck } from "./plugin-actions-client.js";
export { ShelfPart, SHELF_INSTALLATION_GENERATION } from "./shelf-part.js";
export { handleCharactersHttp, type CharactersInvoke } from "./characters-host.js";
export { charactersProvider, type CharactersProject } from "./characters-host.js";
export { closePartitionLibraries, closePluginLibraries, openPartitionPluginDatabase } from "./plugin-home-database-client.js";
export { type ProjectLibrary } from "./plugin-executor.js";
export { pluginImageGenerationFor } from "./plugin-image-generation-service.js";
export { pluginModelFor } from "./plugin-model-service.js";
export { forgetPluginImageBindings, pluginImageNamespace } from "./plugin-image-generation-service.js";
// Only for tests (the installation-bindings invariants); goes with installed-* in wave 3.
export { forgetHomeChoicesOf } from "./plugin-executor.js";
export { createPluginPlatform } from "./plugin-platform.js";
export { bindDeclaredDefaults } from "./plugin-platform.js";
export { HOME_DATABASE_TABLES, homeStores } from "./home-stores.js";
export { pluginReachesPersonalSpace } from "./personal-space.js";
export { actionPermission, createHostPermissions, declaredPluginCapabilities, hasInheritablePredecessorGrants, hostEnabledPlugins, hostPermissionAnswers, inheritPredecessorGrants, recordInstallConsent, recordProjectEnabledConsentAtHome, servicePermission, type HostEnabledPlugins, type HostPermissions, type HostPluginSources } from "./permission-host.js";
export { pluginPredecessorFor, type PluginPredecessorHandle, type PluginPredecessorOptions } from "./plugin-predecessor.js";
export { hostBoardPermission } from "./board-permission.js";
export { hostJudgmentRuleEditPermission } from "./judgment-rules-actions.js";
export { BrowserSiteDecisions } from "./browser/browser-http.js";
export { configuredModelChoices } from "./configured-models.js";
export { describePluginTablesRefusal, describeUnavailable, diagnosticId, storeRefusal, type UnavailableBlock, type UnavailableOwner, type UnavailableReason } from "./home-stores.js";
export { projectDatabases } from "./project-database-schema.js";
export { acquireHomeOwner } from "./home-storage-lifetime.js";
export { bindStandaloneReviewActions, catalogManagementProject, reviewOnly } from "./management-action-client.js";
export { requestResidentHomeSnapshot } from "./home-backup.js";
export { createHomeSnapshot, createOnlineHomeSnapshot, restoreHomeSnapshot, listRestoredOriginals, removeRestoredOriginals, type HomeRestoreOriginals, type HomeSnapshotOptions, type HomeSnapshotResult,
  type HomeRestoreOptions, type HomeRestoreResult, type HomeSnapshotEntry, type HomeSnapshotManifest } from "./home-backup.js";
export { readMaterialLocalPage } from "./material-source-providers.js";
export { readMaterialOrigins, MATERIAL_ORIGINS_DEADLINE_MS, type MaterialOriginPorts, type ProjectFolders } from "./material-origins.js";
export { partitionMembersMoved, projectWorkspaceActionProvider, type ProjectMaterialPorts } from "./project-workspace-actions.js";
export { directoryPage } from "./project-workspace-actions.js";
export { checkWorkspaceFile, readWorkspaceFile, type WorkspaceFileCheck } from "./workspace-files.js";
export { isHostEndpointPort, trackHostChildEndpoint, trackHostPort } from "./host-endpoint.js";
export { ORIGINAL_FILE_MAX_BYTES, ORIGINAL_RANGE_MAX_BYTES, readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "./material-origins.js";
export type { PluginPlatform, PluginPlatformDatabase, PluginPlatformEntry, PluginPlatformOptions } from "./plugin-platform.js";
export type { PluginHostExecutorOptions } from "./plugin-executor.js";
export { runPluginDevelopment } from "./plugin-executor.js";
export type { LocalProjectStoragePreparation } from "./catalog-lookup.js";

export {
  LocalHost,
  type ActionAvailabilityPolicy, type HostCapabilityHandler, type LocalHostOptions, type LocalHostRuntimeFactory,
} from "./local-host.js";
export { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
export type { HomeInitializationFailure } from "./home-storage-lifetime.js";
export { MolisWorkWebServiceManager } from "./installer/web-service.js";
export { type MolisWorkWebServiceAction, type MolisWorkWebServiceState, type MolisWorkWebServiceDetection, type MolisWorkWebServicePlan, type MolisWorkWebServiceResult, type MolisWorkWebServiceManagerOptions } from "./installer/web-service-platform.js";
export { MolisWorkUninstallService } from "./installer/uninstall.js";
export { type MolisWorkUninstallPlan, type MolisWorkUninstallResult, type MolisWorkUninstallServiceOptions, type MolisWorkUninstallChange, type UninstallProjectAccess } from "./installer/uninstall-files.js";
export { resolveWebControlToken, sendWebHealth, WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "./web-sessions.js";
export { resolveConfiguredHome } from "./product-home.js";
export { createMcpResidentStarter, type EnsureMcpResidentHost } from "./mcp-resident-start.js";
export { finishMcpWebStartup, reportMcpWebStartupFailure, watchMcpWebStartup } from "./mcp-resident-start.js";
export { createMolisWorkRuntimePayload, type MolisWorkRuntimePayloadOptions } from "./installer/runtime-payload.js";
export { connectorApplicationReferences, defaultProjectPluginUuids, releaseApplication, releaseMacOS, releaseProfile, releaseRuntime } from "./release-profile.js";
export { configureLocalAccount } from "./active-release-profile.js";
export { createMolisWorkNpmPackageDirectory } from "./installer/runtime-payload.js";

export { LocalProjectDatabase } from "./project-database-schema.js";
export { createProjectEvidenceContent } from './project-replication-content.js';
export { LocalPersonalSync } from './personal-sync.js';
export { syncOwnerConnection, withSyncOwnerConnections } from './sync-owner-connections.js';
export { pagedPartitionedReplica, withConflictPartition } from './sync-owner-connections.js';
export { serveSpaceSync } from './space-sync-http.js';
export { createPersonalSync } from './personal-sync.js';
export {personalDocumentRegistrations} from './personal-config-sync.js';
export {createPersonalCatalogRegistration} from './personal-catalog-sync.js';
export {createPersonalEnablementRegistration} from './personal-catalog-sync.js';
export { discoverRuntimeSyncCollections } from './runtime-sync-discovery.js';
export { createProjectApprovalSyncRegistration } from './personal-config-sync.js';
export { projectApprovalSyncSelection, projectCatalogSyncSelection } from './platform-sync-catalog.js';
export { personalConfigRegistrations, personSettingsObserved } from './personal-config-sync.js';
export { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";

export { openProjectVersionStores, restoreArtifactVersions, assertRestorableArtifactVersions, WORK_ASSET_RESTORE_ACTOR_ID, type RestoredArtifactVersion, type ProjectVersionStores } from "./project-version-stores.js";

export {
  runWithLocale, runBackgroundWork, runDevelopmentText, runWithPluginText, runWithRegisteredText, activeLocale, textScope,
  DEFAULT_WEB_LOCALE, LOCALE_COOKIE, WEB_LOCALES, LOCALE_SWITCH_STYLES, WORKBENCH_LANGUAGES, webLanguage,
  inLanguagePreview, languagePreviewUnavailable, pageLocale, appearanceLocale, isWebLocale, currentLocale, htmlLang,
  dateTimeLocale, resolveWebLocale, resolveWebLocaleChoice, safeNextPath, localePreference, localeSetCookie,
  localeSwitchHref, renderLocaleSwitch, readText,
  type WebLocale, type WebLocalePreference,
} from "./web-locale.js";

export { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

export { CATALOG_SCHEMA_VERSION, CATALOG_OWNER, isOwnedCatalogOwner } from "./catalog-lookup.js";
export { initializeProjectDatabase, validateManagedProject } from "./managed-project-deletion.js";
// A model choice a plugin declares (a sandbox package's, or a test probe's), and the Prologue inference binding behind it.
export { bindPrologueInference } from "./prologue-inference-host.js";

export { ManagedProjectFiles } from "./managed-project-deletion.js";
export { ManagedProjectDeletion, type ProjectDeletionCleanupPorts } from "./managed-project-deletion.js";
export { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";
export { ProjectDeletedHooks, WORK_RECORDS_PRIORITY, type ProjectDeletedOwner, type ProjectDeletedPort } from "./project-deleted-hooks.js";
export { projectDeletedHooksFor } from "./project-deletion-service.js";
export { homeProjectOwners } from "./project-deletion-service.js";
export { closeHomeEvaluation, evaluationForHome } from "./evaluation/host.js";
export { answerInRoom, type RoomModel } from "./evaluation/room.js";
export { evaluationBench } from "./evaluation/host.js";
export { evaluationJudge } from "./evaluation/host.js";
export { ownerLabel } from "./web-project-settings.js";
export {
  BUILTIN_PLUGIN_IDS, BUILTIN_PLUGIN_REGISTRY,
  catalogProblems, projectRuntimeDeclarations, requiredCompanions, type ProjectRuntimeDeclaration,
} from "./plugin-registry.js";
export { isPreinstalledDefinition, isPreinstalledRecord, PREINSTALLED_LIST, PREINSTALLED_PACKAGES, preinstalledIcons } from "./preinstalled-packages.js";
export { ensurePreinstalled, preinstallPlan } from "./preinstall-reconcile.js";
export { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
export { exists } from "./directory-access.js";
export type { CreateMolisWorkProjectInput } from "./catalog-lookup.js";

export { CATALOG_BASELINE, initializeCatalog, assertOwnedCatalog, assertCurrentCatalog } from "./catalog-schema.js";

export {
  projectPluginEpoch, PersonalProjectProvisioner, MolisWorkProjectCatalog, normalizeRuntimeWorkContext,
  type MolisWorkProjectRecord, type MolisWorkProjectCatalogOptions, type RuntimeWorkContext, type NormalizedRuntimeWorkContext,
  type RuntimeWorkspaceContext, type NormalizedRuntimeWorkspaceContext, type MolisWorkProjectBindingScope,
  type MolisWorkWorkspaceMembership, type MolisWorkWorkspaceDirectoryRecord, type AddWorkspaceProjectInput,
  type ChangeDirectoriesInput, type MolisWorkProjectSelection, type MolisWorkProjectSuggestion,
  type MolisWorkRuntimeContextBinding, type MolisWorkRuntimeContextBindingEvent, type MolisWorkProjectConnection,
  type MolisWorkRuntimeContextResolution, type BindRuntimeWorkContextInput, type UnbindRuntimeWorkContextInput,
  type MolisWorkRuntimeContextUnbindResult, type RejectRuntimeContextSuggestionInput,
  type MolisWorkRuntimeContextSuggestionRejectionResult, type DeleteMolisWorkProjectInput,
  type MolisWorkProjectDeletionRecord, type MolisWorkProjectDeletionResult, type CreateAndBindRuntimeContextInput,
} from "./project-catalog.js";
export { seedDemoBoard, DEMO_PROJECT_ID } from "./onboarding.js";
export { readProjectReview, decideProjectReview } from "./project-review-commands.js";
export { projectReviewPerson } from "./project-review-entry.js";

export { createNotificationDelivery, declaredNotificationReceivers } from "./plugin-notification-service.js";
export { HOST_ARTIFACT_PRODUCERS, artifactLinkKindKey, artifactTypeDeclarationKey, artifactTypeDeclarations, copyOutTypes, declaredArtifactTypes, artifactContinuers, artifactReferrerActions, artifactLinkSubjectActions, continuerReadsFile, artifactProducerSources, artifactLinkKinds, type ArtifactProducerSource, type CopyOutTypes } from "./artifact-type-registry.js";
export { bindProjectArtifacts, projectArtifactDeclaration } from "./version-bodies.js";
export { readArtifactDisplayFor } from "./artifact-type-registry.js";
export { heldInstalls, pluginHeldElsewhereExcluding, readHolders, type HeldInstall, type InstallHolders, type InstallRef, type InstallScope } from "./plugin-callers.js";
export { liveHostJudgmentRuleAuthoringCatalog } from "./recommendation-catalog.js";
export { seedSceneRules, withFunctionsService } from "./judgment-rules-host.js";



export { withConnectorConnections } from "./connectors/store.js";
export { connectLocalMcp } from "./connectors/mcp-transport.js";
export { callMcpConnectionTool, mcpSessionOwner } from "./connectors/mcp-transport.js";
export type { McpSessionOwner } from "./connectors/mcp-transport.js";
export { connectionEffectGuard, connectorManagementActions, CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, requireConnectionForCaller } from "./connectors/actions.js";
export { checkConnectorConnection } from "./connectors/access.js";
export { connectorUsagesAction } from "./connectors/actions.js";
export { connectorPluginSlotActions, connectorPluginSlotSwitch, connectorPluginSlotUsages } from "./connectors/actions.js";
export { connectorUsagesSwitchAction } from "./connectors/actions.js";
export { modelProviderSwitch } from "./model-provider-setup.js";
export { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions, pluginConsentProvider } from "./installed-plugin-consent-actions.js";
export { PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, pluginInstallActions } from "./plugin-install-actions.js";
export { pluginPackageExport } from "./plugin-install-composition.js";
export { pluginAgentRegistration } from "./plugin-instructions.js";
export { agentMcpKitEntries } from "./kit-actions.js";
export { promptOverrideActions } from "./agent-definitions/kit-report.js";
export { PluginInstallService, type BundledPluginList } from "./plugin-install-service.js";
export { bundledPackagesDirectory } from "./bundled-packages.js";
export { installedPluginViews } from "./installed-stage-identity.js";
export { runLocalPluginInstall, type LocalPluginInstallInput } from "./plugin-install-actions.js";
export { pluginInstallProvider } from "./plugin-install-composition.js";
export { SkillImportDirectories } from "./skill-authoring.js";
export { SkillImportService, localSkillScan, suggestedAppliesTo, type SkillImportPorts } from "./skill-authoring.js";
export { SkillAuthoringService, type SkillAuthoringPorts } from "./skill-authoring.js";
export { readKeptPackage } from "./plugin-package.js";

export { PluginPackageStore } from "./plugin-package-store.js";
export { HomeConsentLedger } from "./home-plugin-store.js";
export { createPluginConnectionsPort, mayUseInstallationSlot, pluginSlotScope, sourceAccountRequests, type SourceAccountCall } from "./connectors/access.js";
export { sourceAccountClientFor } from "./connectors/access.js";
export { createConnectorSourcePort } from "./plugin-source-pull-service.js";
export { activateConnectorConnection } from "./connectors/oauth.js";
export { LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS, localOwnerPermissionsOver } from "./local-web-actions.js";
export { artifactActionProvider, artifactLinkSubjectsPort } from "./artifact-actions.js";
export { artifactPluginInputs, bindArtifactPluginInput } from "./artifact-actions.js";
export { HOST_PLUGIN_IDS } from "./host-plugin-ids.js";
export { HOST_CODE_OWNERS } from "./host-code-owners.js";
export { connectorRecordActions, CONNECTOR_RECORDS_READ } from "./connectors/actions.js";
export { webSearchActions } from "./web-search-actions.js";
export { connectorSetupAction } from "./connectors/actions.js";
export { connectorSetupExecuteAction } from "./connectors/actions.js";
export { connectorAuthorizationStatus } from "./connectors/oauth.js";
export { startApiOAuth, completeApiOAuth, resolveApiOAuthToken, type OAuthOwners } from "./connectors/oauth.js";
export { resolveApiConnection } from "./connectors/access.js";
export { handleConnectorApiMethodsHttp } from "./web-connector-connections.js";
export { handleLocalConnectorsSettingsHttp } from "./web-connector-connections.js";
export { startSharedRefresh } from "./connectors/oauth.js";
export { publicOAuthFetch } from "./connectors/oauth.js";
export { sendPublicHttps, sendPublicHttpsResponse, type PublicHttpsFailure, type PublicLookup } from "./public-https.js";
export { connectorAccountActionProvider, readConnectorAccount } from "./connectors/actions.js";
export { connectorProtocolSecrets, withConnectorProtocols, type ConnectorProtocolConfiguration } from "./connectors/store.js";
export {
  ConnectorConnectionStore, CONNECTOR_CONNECTIONS_SCHEMA, ConnectorProtocolStore, CONNECTOR_PROTOCOLS_SCHEMA, CONNECTOR_AUTH_TTL_MS,
  ConnectorObservationStore, CONNECTOR_OBSERVATIONS_SCHEMA, forgetPluginBindings, hasPluginBindings, normalizeConnectorTokenInput,
  parsePluginBindingScope, pluginBindingErrors, pluginBindingScope,
  type ConnectorBindingKey, type ConnectorConnectionSecrets, type ConnectorTokenInput, type PluginBindingTarget,
} from "./connectors/store.js";
export { oauthAccount, oauthAccountRequest, oauthAuthorizationContext, oauthAuthorizationUrl, oauthClientAuth, oauthContextValue, oauthDeviceRequest, oauthEndpoint, oauthEndpointFingerprint, oauthExpiry, oauthKept, oauthMethodOption, oauthPinnedTenant, oauthScope, oauthSecretRequired, oauthTenantOrigin, oauthTokenRequest, resolveOAuthSettings } from "./connectors/oauth.js";
export { listConnectorConnectionViews } from "./connectors/access.js";
export { startDeviceOAuth, pollDeviceOAuth, registerConnectorDevicePolling } from "./connectors/oauth.js";
export { createPeriodicTasks } from "./periodic-tasks.js";


export { stdioMcpLaunch } from "./directory-picker.js";
export { McpProcessGroupTransport } from "./connectors/mcp-transport.js";
export { endLeftoverMcpProcessGroups } from "./connectors/mcp-process-groups.js";
export { IntegrationRegistry, type OAuthServiceOwner } from "./integration-registry.js";
export { homeIntegrationRegistry, declaredRequestService } from "./integration-registry.js";
export { connectorDirectory, connectorLoginReady, homeConnectorDirectory } from "./connectors/directory.js";

export { handleHomeDockJudgmentHttp, type HomeDockHttpOptions } from "./home-actions.js";
export { handleFunctionsHttp } from "./judgment-rules-http.js";

export { createLocalArtifactHttp, renderProjectArtifactContext } from "./artifact-library-http.js";

export {
  readMolisWorkOnboardingState, readInstalledMolisWorkVersion, assertOnboardingWritable, writeMolisWorkOnboardingState,
  molisWorkOnboardingStatus, completeMolisWorkOnboarding, dismissMolisWorkOnboarding,
  ONBOARDING_STATE_RELATIVE_PATH, ONBOARDING_FILE,
  type FirstRunJourneyState, type MolisWorkOnboardingState, type MolisWorkOnboardingStatus, type OnboardingMaterialKind,
} from "./onboarding.js";


export { attachMolisWorkPtySocket } from "./pty-socket.js";
// The control-token binding the three page channels share; the socket regression test drives it directly.
export { bindSocketAuthority, bindWebSocketAuthority, type AuthoritySocket, type SocketAuthority } from "./pty-socket.js";
export { characterNativeExecution } from "./character-native-execution.js";

export { buildMolisWorkWebView, cachedMolisWorkWebView, type MolisWorkWebViewCache, type WebViewOptions } from "./web-routing.js";
export { declaredStageRequests } from "./project-plugin-stages.js";
export { developerMode } from "./navigation-pins-store.js";
export { hostCompleteText, hostTextGeneration, textModelAvailability, type HostCompleteText, type HostTextGeneration, type HostTextOptions, type HostTextReceipt, type HostTextRequestOptions } from "./host-complete-text.js";
export { hostJudgment } from "./model-draft.js";
// Context-driven interaction: the judgment service and the readers of what a page claims, for the tests that drive them (new tests import the entry).
export { createContextualJudgmentService, type ContextualJudgmentPorts, type ContextualJudgmentService } from "./contextual/judgment-service.js";
export { readJudgeRequest, readLanding } from "./contextual/contextual-service.js";
export { handleContextualHttp } from "./contextual/contextual-http.js";
export { draftRequest } from "./contextual/contextual-http.js";
export { createChosen, undoCreated, type ContextualCreated, type UndoOwner } from "./contextual/contextual-http.js";
export { intakeKey } from "./contextual/contextual-service.js";
export { draftIntake, type DraftInput, type DraftModel, type DraftPorts } from "./drafting/draft-service.js";
export type { DraftTarget } from "./drafting/draft-service.js";
/** For the Host's own call reports and its tests only: how a scheduled wakeup defers telling its pages until its receipt is checked. */

export { sendLocalWebJson, sendUnhandledWebError, readLocalWebBody, authorizeLocalWebRequest, markMutationResponseFailed, finalizeLocalMutation, type LocalMutationState } from "./web-http.js";
export { createLocalWebAssets } from "./web-assets.js";
export { tightenServedCss } from "./served-page-text.js";

export { handleLocalRuntimeSettingsHttp, serviceProcessId } from "./web-runtime-settings.js";
export { assembleMcpCatalog, findAssembledMcpTool } from "./mcp-authority.js";
export { MCP_TOOLS, isPlatformMcpTool as isListedPlatformMcpTool } from "./mcp-authority.js";
export { mcpErrors, mcpErrorKind, type McpErrorReason } from "./mcp-authority.js";
export { createPresentationError } from "./mcp-request-lifetime.js";
export { assertMcpStartInput } from "./mcp-authority.js";
export { assertMcpToolAllowed, requireMcpRuntimeContextHost } from "./mcp-authority.js";
export { runtimeConnectionIdentity } from "./mcp-authority.js";
export {
  projectPluginMembershipForPage, ownerUnavailableCard, withOwnerUnavailablePage, refusedOwner, sendOwnerUnavailablePage,
  projectDeletionLabels, createProjectDeletionHttp, createLocalProjectSettingsHttp, PROJECT_SETTINGS_SECTIONS,
  type SetProjectPluginFromWeb,
} from "./web-project-settings.js";
export {
  dispatchWebRoutes, projectNavigation, settingsProject, installationDiagnostics, optionalPluginQuery,
  fixtureWebBoardOptions, isCatalogIndexPath, resolveWebRequest, lookingForArea,
  type MolisWorkWebView, type ResolvedWebBoardOptions, type ResolvedWebRequest, type WebRoute, type WebRequestContext,
} from "./web-routing.js";
export {
  projectSyncAccess, createMolisWorkLocalHost, MolisWorkLocalHost,
  type MolisWorkProjectRuntime, type MolisWorkLocalHostOptions,
} from "./project-host.js";
export { molisWorkHostProjectReference } from "./host-log.js";
export { projectActionAvailability } from "./project-plugin-state.js";
export { AccountRefreshPages } from "./account-host.js";
export { runLocalPluginDevelopment, developInPrivateHost, createPrivateDevelopmentHost } from "./local-plugin-development.js";
export { createLocalOnboardingHttp } from "./web-project-pages.js";
export { handleLocalProjectReferenceHttp } from "./web-project-platform-routes.js";
export { readProjectReference } from "./artifact-document-import.js";
export { createLocalProjectPagesHttp } from "./web-project-pages.js";
export { createLocalWebCoreFactory, createLocalWebServerFactory } from "./web-server.js";
export type { WebServerOptions } from "./web-routing.js";
export type { LocalWebPlatform } from "./web-composition.js";
export { createLocalUninstallService } from "./web-runtime-settings.js";
export { LocalMcpServer } from "./mcp-server.js";
export type { MolisWorkMcpAudience, MolisWorkMcpToolCallContext } from "./mcp-server.js";
export type { V1CliOptions } from "./cli-host.js";
export { runLocalCli, runLocalHomeCli, runV1Cli, workAssetsForCli } from "./cli-host.js";
export { startOfToday } from "./assistant/assistant-usage-ledger.js";
export { PROJECT_REPLICATION_SCHEMA_SQL } from "./project-database-schema.js";
export type { LocalCliOptions } from "./cli-host.js";
export { ModelProviderStore, createModelProviderTables, type ModelProviderSqlite, type ModelProviderStoreOptions, type ModelSecretPort } from "./model-provider-store.js";
export { MINIMAX_ANTHROPIC_BASE_URL, MODEL_PROVIDER_TEMPLATES, modelProviderTemplate } from "./model-provider-store.js";
export {
  codeIntelligenceConfig,
  composeAgentHost,
  workspaceRefFor,
  type WorkspaceLookupPorts,
  type AgentHostComposition,
  type AgentHostCompositionOptions,
} from "./agent-host-composition.js";
export { QUESTION_CARD_TYPES, hostReferenceKinds, pluginReferenceKinds, projectReferenceKinds } from "./agent-question-surfaces.js";
export { referenceKindsPort } from "./agent-question-surfaces.js";
export { agentReviewActions, agentReviewProvider, handleAgentReviewHttp, handleUnscopedAgentReviews, type AgentReviewHttpPorts } from "./agent-review-http.js";
export { commandTierActions, type CommandTierState } from "./board-permission.js";
export { captureRuntimeStageOwner, readRuntimeStageData, renderPartitionPluginStages } from "./project-plugin-stages.js";
export { rereadSurfaceFallback } from "./surface-home-display.js";
export { handleProjectPluginHttp, type ProjectPluginHttpPorts } from "./project-plugin-http.js";
export { handlePluginTrustHttp } from "./plugin-page-install-http.js";
export { collectRetained } from "./code-package.js";
export { ensureProjectPlugins, refreshRunningProjectPlugins, releaseProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
export { currentProjectPluginState, projectPluginPlatform, projectPluginPlatforms, projectPluginProblem, runningPluginPlatform, runningProjectPluginPlatforms, runningProjectPluginState } from "./project-plugin-state.js";
export { partitionChanged, PartitionPeers, type PartitionPeer, type PartitionPluginInstance } from "./partition-plugin-host.js";
export { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
export { homelessInstallDatabase, installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
export { PARTITION_PLUGIN_IDLE_MS, PartitionPluginAssembly, type PartitionPluginAssemblyOptions, type PartitionPluginHandle, type PartitionPluginLease, type PartitionPluginLifecycleEvent, type PartitionStopReason, type PartitionWakeReason } from "./partition-plugin-assembly.js";
export { partitionPluginScope, standalonePartitionPluginScope, type PartitionPluginScope } from "./partition-plugin-scope.js";
export { PartitionPrivateStorage, readPartitionPrivateValues, type PartitionPrivateStorageOptions } from "./partition-private-storage.js";
export { forgetAttentionHandlingEverywhere, forgetInstallationPlatformRecords, forgetPartitionPlatformRecords, overviewWriteJoiner, PartitionPlatformServices, partitionOverviewLibraries, runningPartitionPlatformServices, personSettingsInstallations, type OverviewInstallation, type PartitionPlatformServicesOptions } from "./partition-platform-services.js";
export { onPartitionReminder, REMINDER_LATE_MS, tellPartitionReminder, type PartitionReminder } from "./partition-plugin-scope.js";
export { openHomePluginStore } from "./home-plugin-store.js";
export { readHomePluginInstallations } from "./effective-plugin-manifests.js";
export { announceConnectionChanged } from "./periodic-tasks.js";
export { mergePluginDirectories, pagePluginDirectory, runningPluginDirectory, type DirectorySource } from "./plugin-directory.js";
export { runningPluginText, type RunningPluginText, type RunningRelease } from "./running-plugin-text.js";
export { observeReviewSettlements, reviewSettlementForwarder, type AgentWritePlaces, type ObserveReviewSettlements, type ReviewSettlement } from "./periodic-tasks.js";
export { agentContinuationStarts, continuationForwarder, type AgentContinuationStarts, type ContinuationStartHost, type ObserveContinuations } from "./agent-continuation-starts.js";
export { pluginReviewsFor, pluginSourceRunResolver, type PluginReviewVcsExecution, type PluginReviewsHostPorts, type PluginReviewsServiceOptions } from "./plugin-reviews-service.js";
export { folderBusyNotice, holdFolders, FOLDER_BUSY_TEXT } from "./directory-access.js";
export { draftText } from "./model-draft.js";

export { ensureSystemAgentService } from "./system-agent-service.js";
export { ACTION_GATEWAY_PATH, LocalActionGatewayClient } from "./action-gateway.js";
export { changeMcpClientCredential, createMcpClientProof, hasMcpClientCredential, mcpClientCredentialRef } from "./mcp-client-credentials.js";

export { createAnySearchTransport } from "./anysearch-transport.js";
// Home stores' one current schema each (repository-anti-corruption §4.1); compared with the stores' fixtures by tests/home-store-baselines.test.ts.
export { CONNECTORS_BASELINE } from "./connectors/store.js";
export { CONTEXT_ONBOARDING_HOME_TABLES, withContextJourneys } from "./context-onboarding-store.js";
// An onboarding round run with the caller's own ports (a stub model), for checking the page while it organizes.
export { adoptContextJourney, readContextJourney, selectContextSources, startContextJourney, updateContextDraft, waitContextJourney } from "./context-onboarding-service.js";
// Test fixtures for SRB-09 and the Sessions permission boundary.
export { readOnboardingSessions, sessionKeyOf } from "./context-onboarding-sources.js";
export { bindLocalWebActions, bindLocalWebProjectAiActions } from "./local-web-actions.js";
// Test fixtures for A2 and the prompt command permissions.
export { personalPromptCommands, projectPromptCommands } from "./configured-text-port.js";
export { registerProjectCapabilities } from "./project-capabilities.js";
export { issuePluginCaller } from "./plugin-callers.js";
export { classifyContextModelFailure } from "./context-onboarding-documents.js";
export { AGENT_DEFINITIONS_BASELINE } from "./agent-definitions/agent-definitions.js";
export { homeAgentDefinitions } from "./agent-definitions/instructions.js";
export { homePrompts, platformPrompt, preparePrompt, promptEditor } from "./agent-definitions/instructions.js";
export { PLACEMENT_BASELINE } from "./placement-actions.js";
export { placementCallPorts } from "./placement-actions.js";
export { ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME, AssistantStore } from "./assistant/assistant-store.js";
export { raiseConnectionNotice } from "./assistant/assistant-connection-notices.js";
export { assistantConnectionCard } from "./assistant/assistant-work-connections.js";
export { AssistantService } from "./assistant/assistant-service.js";
export { hostWorkTitler, renameWork, titleWork, type AssistantWorkTitler, type DraftedWorkTitle } from "./assistant/assistant-service.js";
export { stopOriginalRun, stopOriginalRunWithSettlement } from "./assistant/assistant-work-permissions.js";
export { AssistantReportRounds, AssistantTaskReports, REPORT_SURFACE, reportOnlyAuthority, type TaskReport } from "./assistant/assistant-task-reports.js";
export { reportTurn } from "./assistant/assistant-dispatch.js";
export { ASSISTANT_AGENT, ASSISTANT_REPORT_ROLE_ID } from "./assistant/assistant-agent.js";
export { roundGetsSidePanel, roundStartInput } from "./assistant/assistant-service-shared.js";
// The Home's one Assistant as the Host composes it, its person clients included: what a check of who it calls as runs against.
export { assistantPanelActions, assistantPanelProvider, assistantServiceFor, closeAssistantService, type AssistantHttpPorts } from "./assistant/assistant-http.js";
export { assistantSurroundings } from "./assistant/assistant-work-connections.js";
export { AssistantFollowUps, AssistantFollowUpRecords, FOLLOW_UP_KIND, type AssistantFollowUpPorts } from "./assistant/assistant-followups.js";
export { agentQuestionHtml, questionErrors } from "./agent-question-card.js";
export { CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps, NEXT_STEP, type NextStepCard, type NextStepReview, type OutcomeCard } from "./agent-question-card.js";
export { withPluginInteraction } from "./plugin-callers.js";
export { pluginInteraction } from "./plugin-agent-service.js";
export { assistantCardHtml } from "./assistant/assistant-view-html.js";
export { assistantStepRow, drawAssistantReply } from "./assistant/assistant-view-html.js";
export { assistantOutcomeSteps } from "./assistant/assistant-view-html.js";
export { deliveryNote, deliveryNoteHtml, deliverySteps, isOpenable, type DeliveryNote } from "./assistant/assistant-view-html.js";
export { assistantRoundActions } from "./assistant/assistant-round-actions.js";
// Test fixtures exercising the real attachment owner without an HTTP server.
export { assistantAttachments, assistantAttachmentImage } from "./assistant/assistant-attachments.js";
export { openAssetBlob, type AssetReaderPorts } from "./version-bodies.js";
export { libraryBodyJsonNow, openLibraryOriginal, openVersionBody, versionBodyContent, versionBodyJson, type LibraryOriginalRecord, type VersionBodyRecord } from "./version-bodies.js";
export { attachConversationFile, readConversationAttachment, holdsConversationAttachment, forgetInstallationAttachments } from "./material-attachments.js";
export { purgeAssistantProject } from "./assistant/assistant-action-policy.js";
export { logMemoryLearning, prologueMemoryBackend } from "./memory/memory-host.js";
export { memoryRuntimePolicy, type MemoryForgettingPhase, type MemoryRuntimePolicyOwner } from "./memory/memory-runtime-policy.js";
export { memorySceneChoices, memorySceneTaxonomy, pluginMemoryScene, skillConsumerOf } from "./memory/memory-plugin-scene.js";
export { memorySources, type MemorySourceOwner } from "./memory/memory-runtime-policy.js";
export { memoryCaller } from "./memory/memory-effect.js";
export { memoryInputSnapshots } from "./memory/memory-plugin-scene.js";
export { memoryExtractor } from "./memory/memory-upkeep.js";
export { registerMemoryProjectDeletion } from "./memory/memory-effect.js";
export { registerAgentSessionsProjectDeletion } from "./system-agent-service.js";
export { COMPUTER_RECORD_FILE, ComputerRecords } from "./computer/computer-records.js";
export { handleComputerHttp, type ComputerShelf } from "./computer/computer-http.js";
export { assistantRelatedAction, assistantRelatedRegistration, type RelatedWorksSource } from "./assistant/assistant-line-actions.js";
export { ASSISTANT_LINE_ACTIONS, ASSISTANT_TASK_TABLE_ACTION, ASSISTANT_WORK_KIND, assistantBackgroundTasks, assistantLineRegistration, type AssistantLineSource } from "./assistant/assistant-line-actions.js";
export { assistantThreadActions } from "./assistant/assistant-line-actions.js";
export { ComputerDesk } from "./computer/computer-desk.js";
export { ComputerSettings } from "./computer/computer-settings.js";
export { listVerifiableComputerApps, type DiscoveredComputerApp } from "./computer/computer-settings.js";
export { ComputerDriver, type DeskContext } from "./computer/computer-driver.js";
export {
  createDesktopActionRiskAssessor,
  preAssessDesktopAction,
  type DesktopActionRiskAssessor,
  type DesktopActionRiskInput,
  type DesktopActionRiskResult,
} from "./computer/computer-action-risk.js";
export { HelperConnection } from "./computer/helper-connection.js";
export { BrowserHost } from "./browser/browser-host.js";
export { createBrowserSurfaceDriver } from "./browser/surface-driver.js";
export { helperFailure, isRefused } from "./computer/computer-policy.js";
export {
  COMPUTER_RECORD_SOURCE_ID,
  computerRecordFileSource,
  handleUnscopedComputerFiles,
  recordsOwnedBy,
} from "./computer/computer-records.js";
export {
  refuseCapture,
  refuseDespiteWindowText,
  refuseLanding,
  refuseSelfApproval,
  reviewProjectFor,
  type ComputerRoundHolder,
} from "./computer/computer-policy.js";
export { ASSISTANT_RULES_PROVIDER } from "./assistant/assistant-line-actions.js";

export {fileAccountSecrets,PersonalAuth,personalCloudConfig} from './personal-auth.js';
export {personalReturnPath} from './personal-http.js';
export {PersonalWebSessions} from './personal-auth.js';
export {createPersonalNativeSession,NATIVE_SESSION_FILE,NATIVE_SESSION_HEADER} from './personal-auth.js';
export {artifactSyncSelection,createPersonalArtifactRegistration} from './personal-config-sync.js';
export { projectOrNull } from "./catalog-lookup.js";
export { createProjectArrivalHttp } from "./project-arrival.js";
export { markProjectOpened, PROJECT_ARRIVAL_FILE, readProjectArrival, setProjectDescription } from "./project-arrival.js";
export { lastUsedLocale, readUiLocale, rememberUiLocale, UI_LOCALE_RELATIVE_PATH } from "./product-home.js";
export { replyLanguage } from "./product-home.js";
export { hostTextProblems, installHostUiText } from "./ui-text-provider.js";
export { handleAttentionHttp, serveShellEvents, type AttentionSources } from "./attention-http.js";
export { attentionChanged, onAttentionChange, onAttentionChangeOf } from "./attention-reader.js";
export { onPlatformChange, platformChanged } from "./platform-sync-catalog.js";
export { handleBrowserHttp } from "./browser/browser-http.js";
export { attachMolisWorkBrowserSocket } from "./browser/browser-http.js";
export { attentionOwnersOf, attentionReader, attentionSurfaceEntries, type AttentionOwnerSource, type AttentionReader } from "./attention-reader.js";
export { backgroundWorkUnderWay, homeBackgroundTaskOf, homeBackgroundTasks, homeOverviewRows, overviewRowsFor, homeScheduledRuns, hostBackgroundTasks, scheduledRunsOf, type HomeScheduledRuns, hostOverviewSource, REPORTED_ENDED_SHOWN_MS, type HomeOverviewPartition, type HomeOverviewSource, type HomeRun, type HomeRunsOwner } from "./home-overview.js";
export type { HomeBackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
export { startWebProjectSchedulers } from "./web-composition.js";
export { reportSqliteVersion, sqliteVersionNotice } from "./navigation-pins-store.js";
export { hostLog, captureHostLog, eachListener, logPreviewFailure, logSearchIndexFailure, repeatingFailure, type HostLogEntry, type HostLogField, type HostLogLevel } from "./host-log.js";
export { PLUGIN_STOP_HOOK_MS } from "./installed-code-definition.js";


export { assistantConnectionCheckers } from "./assistant/assistant-action-policy.js";
export { connectorLocalActions } from "./connectors/cli.js";
export { connectorCliActions } from "./connectors/cli.js";
export { handleProjectRecycleHttp } from "./web-project-settings.js";
export { bindSavedHistory } from "./configured-text-port.js";

export { directoryForHome, type DirectoryGrantService } from "./plugin-directory-service.js";
export { DIRECTORY_READ_PERMISSION } from "./plugin-callers.js";
export {
  createVcsInstall, createVcsReadClient, createVcsWriteClient, pluginVcsFor, pluginVcsInstall, spawnVcsProcess, vcsEnvironment,
  VCS_GIT_MINIMUM, VCS_OUTPUT_LIMIT,
  type VcsDirectoryPort, type VcsInstall, type VcsInstallOptions, type VcsProcessPort, type VcsProcessRequest, type VcsProcessResult, type VcsReadCall,
  type VcsReviewBinding, type VcsSourceRunCaller, type VcsSourceRunPort, type VcsWriteClientInput,
} from "./plugin-vcs-service.js";
export { checkIndexInfo, gitSegmentRefused, planVcsRun } from "./plugin-vcs-arguments.js";
export { derivedNamespace as vcsDerivedNamespace } from "./plugin-vcs-files.js";
export { TERMINAL_RUNTIMES, isTerminalRuntime, terminalRuntimeRecipe, type TerminalRuntime } from "./plugin-terminal-service.js";

export { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
export { readProjectGuidance, projectGuidanceActionProvider } from "./project-guidance-actions.js";
export { entryUserAction } from "./entry-user-action.js";


export { personalRuntimeSyncAuthority } from "./personal-sync.js";
export { bindPersonalSpaceAuthority, assertPersonalSpaceAuthority } from "./personal-space.js";
export { pluginSyncAuthority, withPluginSyncAuthority } from "./plugin-sync-database.js";
export { createProjectChunkedContent } from "./project-replication-content.js";

// Trusted embedders compile declared baselines and bind their existing account/copy lease.
export { bindPluginSyncProject, pluginSyncDatabaseDeclaration, pluginSyncNamespace, pluginSyncTriggers } from "./plugin-sync-database.js";
export { declaredActivationSync, declaredSyncBinding } from "./declared-plugin-sync.js";

export type { LocalWebCatalogRunner } from "./web-project-settings.js";

export { runtimeSyncRegistration } from "./runtime-sync-discovery.js";

export { createWebCatalogAccess } from "./web-routing.js";

/** Space-isolated HTTP dispatcher for embedders that supply their own Host surface lifecycle. */
export { createSpaceWebServer, type SpaceWebSurface } from "./space-web-server.js";


export {cliAccountUncertain,connectResidentAccount,type ResidentAccountConnection} from "./management-action-client.js";

export { WebSessions, webPageToken, withWebSessionRequest } from "./web-sessions.js";
export { handlePageLocales } from "./web-appearance.js";
export { pluginPackageText } from "./ui-text-provider.js";

export { currentNamedSkills, roundSkillCatalog, type RoundSkillReaders } from "./agent-continuation-starts.js";
export { SkillCatalog, type CatalogSkill, type SkillCatalogPorts } from "./agent-definitions/skill-catalog.js";

export { restoreWorkAssets, readRestoredAssets, type WorkAssetRestoreWarning } from "./work-assets.js";
export { exportPluginData, pluginDataActionProvider, type PluginDataExportPorts } from "./plugin-data-export.js";
export { runtimeOverview, decideRuntimeRun, runtimeExpiredSeenRequest, runtimeRunDecisionRequest, type RuntimeOverview, type RuntimeOverviewPorts, type RunsClient } from "./runtime-overview.js";
export { expiredOwnerKey, expiredSeen, markExpiredSeen, type ExpiredSeen } from "./navigation-pins-store.js";
export { HostPresence, currentHostPresence, PRESENCE_HEARTBEAT_MS, PRESENCE_SLEEP_AFTER_MS, type RuntimeGap } from "./host-endpoint.js";
export { attachHostPresence, homeHostUrl, HOST_CANDIDATE_PORTS, HOST_PORT_SPAN, isLoopbackPortAvailable, readHostEndpoint, removeHostEndpoint, selectAvailableHostPort, SPARE_HOST_PORT_MAX, SPARE_HOST_PORT_MIN, writeHostEndpoint } from "./host-endpoint.js";
export { residentHostAddress } from "./resident-host-request.js";
export { webEntryDoor, webEntryProvider, type WebEntryDoor, type WebEntryCall } from "./web-entry-actions.js";
export { createHostObservation, observationPluginDataCleared, runtimeObservationCoverage, type HostObservation } from "./observation-host.js";
export { dueWakeupRecord, partitionLifecycleRecords, pluginStartNotices } from "./partition-plugin-assembly.js";
export { registerEvaluationReplayScenario, type HostEvaluationOwner } from "./evaluation/host.js";
export type { GrantChangedBy } from "./observation-host.js";
export { observationShellDoor } from "./observation-http.js";
export { contextOnboardingActions, contextOnboardingProvider } from "./context-onboarding-service.js";
export { assertReadOnlyToolArgv, createHostSessionsPorts, type HostSessionsOptions } from "./sessions-ports.js";

export { createSourcePullPort, type SourcePullPortOptions } from "./plugin-source-pull-service.js";
export { offerProjectAutomation } from "./automation-recommendations.js";
// A project's installed packages as pages and calls (47-1: the platform's).
export { codeClientKey, codeClientRequest, codeStyleKey, codeStyleRequest, handleInstalledPluginHttp, installedCodeClient, installedCodeStyle, type InstalledPluginHttpOptions } from "./project-plugin-http.js";
export { overviewReadProvider, type OverviewReadPorts } from "./scope-installations.js";
export { ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary } from "./partition-platform-services.js";
export { assistantSettingActions, assistantSettingOwner } from "./assistant/assistant-setting-records.js";
export { HOME_PLATFORM_SURFACE_ROUTES } from "./platform-surface-routes.js";
export { pluginDatabaseClient } from "./plugin-database-client.js";
export { isRoutedControl, projectRouteControl } from "./plugin-actions-client.js";
export { servicesUntilStopped } from "./plugin-database-client.js";
export { joinPluginTransaction } from "./plugin-database-client.js";
export { EXTENSION_HOST_SILENCE_MS, ExtensionHost, type ExtensionHostOptions } from "./extension-host/extension-host.js";
export { homeExtensionHost, closeHomeExtensionHost } from "./extension-host/extension-host.js";
export { pluginStudioAgentPort, type PluginStudioAgentPorts } from "./plugin-studio-sandbox.js";
export { closePluginStudioSandbox, pluginStudioSandboxFor, stageStudioBuild, STUDIO_SANDBOX_PARTITION, studioSandboxClientKey, studioSandboxLibraryScope, studioSandboxPreviewHandle, studioSandboxPreviewKey, type StudioSandboxOptions, type StudioSandboxPreviewHandle, type StudioSandboxPreviewMeta } from "./plugin-studio-sandbox.js";
export { handlePluginStudioSandboxPreviewHttp } from "./plugin-studio-sandbox-http.js";
export { STUDIO_SANDBOX_DIRECTORY } from "./plugin-studio-sandbox.js";
export { EXTENSION_HOST_LOG_LINE_CHARS, extensionHostStderrLines } from "./extension-host/marshal.js";
export { readCodePackage, type CodePackage } from "./code-package.js";
export { codePackageDefinition, type CodeDefinitionPorts } from "./installed-code-definition.js";
export { assertCodeRoots, PREINSTALLED_PLUGINS_DIRECTORY, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch, linuxIsolatedLaunch, protectedLocalRoots, seatbeltProfile, type ExtensionHostLaunch, type ExtensionHostLaunchOptions, type LinuxNetworkSandbox, type LocalAccessPolicy } from "./extension-host/launch.js";
export { runRefreshAction } from "./shell-events.js";
export { mcpToolEffect } from "./connectors/outbound-mcp.js";
export {
  assertPersonSettingsCaller, openPersonSettings, personSettingsConfigReplica, PERSON_SETTINGS_BASELINE,
  PERSON_SETTINGS_JOURNAL, PERSON_SETTINGS_STORE, PersonSettingsStore,
  type PersonSettingRecord, type PersonSettingsCaller, type PersonSettingsInstallation, type PersonSettingsOwner,
} from "./person-settings/index.js";
export {
  AUTOMATION_OFFERS_FILE, AUTOMATION_OFFERS_PATH, AUTOMATION_PREFERENCES_FILE, AUTOMATION_PREFERENCES_PATH,
  AutomationRecommender, changeOfferRecord, forgetAutomationOffers, forgetAutomationPreferences, hideAutomationSuggestions,
  offersQuiet, readOfferRecord, setOffersQuiet,
  type AdoptedSkill, type Adoption, type AutomationCandidate, type AutomationFitPort, type AutomationScanPorts, type OfferRecord, type OfferedItem, type ScanServiceHints,
} from "./automation-recommender/index.js";

export { installedPluginDeclarations, effectivePluginManifests, onPluginChanged, watchPluginManifests, type PluginManifestView } from "./effective-plugin-manifests.js";
export {
  NAVIGATION_PINS_HOME_TABLES, defaultNavigationPinSeed, isValidNavigationPinId, normalizeNavigationPins,
  pinNavigationPlugin, readNavigationPins, readStoredNavigationPins, reorderNavigationPins,
  seedNavigationPinsIfAbsent, unpinNavigationPlugin, writeNavigationPins,
} from "./navigation-pins-store.js";
export { HOST_METHOD_OWNERS } from "./agent-definitions/host-methods.js";
export { gatherKit, KIT_SYSTEM_REPORTERS, type KitClient, type KitSystemReporter } from "./kit-catalog.js";
export {
  ATTENTION_DISPOSITIONS_SQL,
  ATTENTION_SCHEMA_SQL,
  AttentionDispositions,
  assertAttentionEntryShape,
  attentionContentDigest,
  attentionContentReplicationDefinition,
  effectiveAttention,
  ownedAttentionRows,
  type AttentionDisposition,
  type AttentionOwnerRows,
  type AttentionSqliteDatabase,
} from "./attention-dispositions.js";
export {
  cliFlagValue,
  cliText,
  dispatchCli,
  dispatchCliProjectCommand,
  printCliJson,
  printCliLine,
  printV1Help,
  readCliJsonPayload,
  resolveEnvCliLocale,
  withCliText,
  type CliCommandPorts,
  type CliManagementActions,
  type CliTextFn,
} from "./cli-protocol.js";

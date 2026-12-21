export { markTeamRevoked, resumeTeamEvictions } from "./team-revocation.js";
export { accountSessionForHost } from "./account-host.js";
export {syncDocumentFiles} from './sync-document-files.js';
export { onboardingTakers, type OnboardingTaker } from "./onboarding-takers.js";
export { openRuntimeProjectCopyDirectory, type RuntimeProjectCopyDirectory, type RuntimeProjectCopyInput } from "./runtime-project-copy.js";
export { installMolisWorkHome, prepareDesktopHome } from "./installer/home.js";
export {openProjectCopyJournal} from './project-copy-journal.js';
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
export { computeBuildSourceDigest, writeMolisWorkBuildManifest, digestPaths } from "./installer/fingerprint.js";
export type { MolisWorkBuildManifest } from "./installer/fingerprint.js";
export { RuntimeIntegrationService } from "./installer/runtime-integration.js";
export { readRuntimeConfigBackup, sealRuntimeConfigBackup, RUNTIME_CONFIG_BACKUP_OWNER, type RuntimeConfigBackupReference } from "./installer/runtime-config-backups.js";
export { SUPPORTED_RUNTIME_IDS, isSupportedRuntimeId } from "./installer/runtime-integration-contract.js";
export type { SupportedRuntimeId, RuntimeIntegrationAction, RuntimeConnectionState, RuntimeIntegrationDetection, RuntimeIntegrationChange, RuntimeIntegrationPlan, RuntimeIntegrationConfirmation, RuntimeIntegrationResultStatus, RuntimeIntegrationResult, RuntimeIntegrationValidationContext, RuntimeIntegrationServiceOptions } from "./installer/runtime-integration-contract.js";
export { RuntimeProjectConnection } from "./runtime-project-connection.js";
export { createRuntimePanelSessionLinker } from "./runtime-panel-session.js";
export { runtimeContextHostFromEnvironment, runtimeSessionHostSignalsFromEnvironment } from "./runtime-context.js";
export type { MolisWorkRuntimeContextHost } from "./runtime-context.js";
export { prepareLocalProjectStorage } from "./project-storage.js";
export { PluginHostExecutor } from "./plugin-executor.js";
export { hostDependencyCheck, type PluginDependencyCheck } from "./plugin-actions-client.js";
export { ShelfPart, SHELF_INSTALLATION_GENERATION } from "./shelf-part.js";
export { handleCharactersHttp, type CharactersInvoke } from "./characters-http.js";
export { charactersProvider, type CharactersProject } from "./characters-host.js";
export { closePartitionLibraries, closePluginLibraries, openPartitionPluginDatabase } from "./plugin-home-database-client.js";
export { type ProjectLibrary } from "./plugin-executor.js";
export { pluginImageGenerationFor } from "./plugin-image-generation-service.js";
export { pluginModelFor } from "./plugin-model-service.js";
export { forgetPluginImageBindings, pluginImageNamespace } from "./plugin-image-generation-service.js";
// Only for tests (the installation-bindings invariants); goes with installed-* in wave 3.
export { forgetHomeChoicesOf } from "./plugin-installation-cleanup.js";
export { createPluginPlatform } from "./plugin-platform.js";
export { bindDeclaredDefaults } from "./plugin-default-bindings.js";
export { HOME_DATABASE_TABLES, homeStores } from "./home-stores.js";
export { pluginReachesPersonalSpace } from "./personal-space.js";
export { actionPermission, createHostPermissions, declaredPluginCapabilities, hasInheritablePredecessorGrants, hostEnabledPlugins, hostPermissionAnswers, inheritPredecessorGrants, recordInstallConsent, recordProjectEnabledConsentAtHome, servicePermission, type HostEnabledPlugins, type HostPermissions, type HostPluginSources } from "./permission-host.js";
export { pluginPredecessorFor, type PluginPredecessorHandle, type PluginPredecessorOptions } from "./plugin-predecessor.js";
export { hostBoardPermission } from "./board-permission.js";
export { hostJudgmentRuleEditPermission } from "./judgment-rules-actions.js";
export { BrowserSiteDecisions } from "./browser/browser-surfaces.js";
export { configuredModelChoices } from "./configured-models.js";
export { describePluginTablesRefusal, describeUnavailable, diagnosticId, storeRefusal, type UnavailableBlock, type UnavailableOwner, type UnavailableReason } from "./home-unavailable-owners.js";
export { projectDatabases } from "./project-database-paths.js";
export { acquireHomeOwner } from "./home-storage-lifetime.js";
export { bindStandaloneReviewActions, catalogManagementProject, reviewOnly } from "./management-action-client.js";
export { requestResidentHomeSnapshot } from "./home-maintenance-gateway.js";
export { createHomeSnapshot, createOnlineHomeSnapshot, restoreHomeSnapshot, listRestoredOriginals, removeRestoredOriginals, type HomeRestoreOriginals, type HomeSnapshotOptions, type HomeSnapshotResult,
  type HomeRestoreOptions, type HomeRestoreResult, type HomeSnapshotEntry, type HomeSnapshotManifest } from "./home-backup.js";
export { readMaterialLocalPage } from "./material-local-page.js";
export { readMaterialOrigins, MATERIAL_ORIGINS_DEADLINE_MS, type MaterialOriginPorts, type ProjectFolders } from "./material-origins.js";
export { partitionMembersMoved, projectWorkspaceActionProvider, type ProjectMaterialPorts } from "./project-workspace-actions.js";
export { directoryPage } from "./project-workspace-http.js";
export { checkWorkspaceFile, readWorkspaceFile, type WorkspaceFileCheck } from "./workspace-files.js";
export { isHostEndpointPort, trackHostChildEndpoint, trackHostPort } from "./host-endpoints.js";
export { ORIGINAL_FILE_MAX_BYTES, ORIGINAL_RANGE_MAX_BYTES, readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "./material-original-files.js";
export type { PluginPlatform, PluginPlatformDatabase, PluginPlatformEntry, PluginPlatformOptions } from "./plugin-platform.js";
export type { PluginHostExecutorOptions } from "./plugin-executor.js";
export { runPluginDevelopment } from "./plugin-development.js";
export type { LocalProjectStoragePreparation } from "./project-storage.js";

export * from "./local-host.js";
export { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
export type { HomeInitializationFailure } from "./home-storage-lifetime.js";
export { MolisWorkWebServiceManager } from "./installer/web-service.js";
export { type MolisWorkWebServiceAction, type MolisWorkWebServiceState, type MolisWorkWebServiceDetection, type MolisWorkWebServicePlan, type MolisWorkWebServiceResult, type MolisWorkWebServiceManagerOptions } from "./installer/web-service-contract.js";
export { MolisWorkUninstallService } from "./installer/uninstall.js";
export { type MolisWorkUninstallPlan, type MolisWorkUninstallResult, type MolisWorkUninstallServiceOptions, type MolisWorkUninstallChange, type UninstallProjectAccess } from "./installer/uninstall-contract.js";
export { resolveWebControlToken, sendWebHealth, WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "./web-control-token.js";
export { resolveConfiguredHome } from "./product-home.js";
export { createMcpResidentStarter, type EnsureMcpResidentHost } from "./mcp-resident-start.js";
export { finishMcpWebStartup, reportMcpWebStartupFailure, watchMcpWebStartup } from "./mcp-web-startup.js";
export { createMolisWorkRuntimePayload, type MolisWorkRuntimePayloadOptions } from "./installer/runtime-payload.js";
export { connectorApplicationReferences, defaultProjectPluginUuids, releaseApplication, releaseMacOS, releaseProfile, releaseRuntime } from "./release-profile.js";
export { configureLocalAccount } from "./active-release-profile.js";
export { createMolisWorkNpmPackageDirectory } from "./installer/npm-package.js";

export { LocalProjectDatabase } from "./project-database.js";
export { createProjectEvidenceContent } from './project-replication-content.js';
export { LocalPersonalSync } from './personal-sync-settings-status.js';
export { syncOwnerConnection, withSyncOwnerConnections } from './sync-owner-connections.js';
export { pagedPartitionedReplica, withConflictPartition } from './sync-partition-pages.js';
export { serveSpaceSync } from './space-sync-http.js';
export { createPersonalSync } from './personal-sync.js';
export {personalDocumentRegistrations} from './personal-plugin-sync.js';
export {createPersonalCatalogRegistration} from './personal-catalog-sync.js';
export {createPersonalEnablementRegistration} from './personal-enablement-sync.js';
export { discoverRuntimeSyncCollections } from './runtime-sync-discovery.js';
export { createProjectApprovalSyncRegistration } from './personal-project-approval-sync.js';
export { projectApprovalSyncSelection, projectCatalogSyncSelection } from './platform-sync-catalog.js';
export { personalConfigRegistrations, personSettingsObserved } from './personal-config-sync.js';
export { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";

export { openProjectVersionStores, restoreArtifactVersions, assertRestorableArtifactVersions, WORK_ASSET_RESTORE_ACTOR_ID, type RestoredArtifactVersion, type ProjectVersionStores } from "./project-version-stores.js";

export * from "./web-locale.js";

export { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

export { CATALOG_SCHEMA_VERSION, CATALOG_OWNER, isOwnedCatalogOwner } from "./project-catalog-contract.js";
export { initializeProjectDatabase, validateManagedProject } from "./managed-project-database.js";
// A model choice a plugin declares (a sandbox package's, or a test probe's), and the Prologue inference binding behind it.
export { bindPrologueInference } from "./prologue-inference-host.js";

export { ManagedProjectFiles } from "./managed-project-files.js";
export { ManagedProjectDeletion, type ProjectDeletionCleanupPorts } from "./managed-project-deletion.js";
export { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";
export { ProjectDeletedHooks, WORK_RECORDS_PRIORITY, type ProjectDeletedOwner, type ProjectDeletedPort } from "./project-deleted-hooks.js";
export { projectDeletedHooksFor } from "./project-deleted-owners.js";
export { homeProjectOwners } from "./project-deleted-owners.js";
export { closeHomeEvaluation, evaluationForHome } from "./evaluation/host.js";
export { answerInRoom, type RoomModel } from "./evaluation/room.js";
export { evaluationBench } from "./evaluation/bench.js";
export { evaluationJudge } from "./evaluation/judge.js";
export { ownerLabel } from "./web-project-deletion.js";
export {
  BUILTIN_PLUGIN_IDS, BUILTIN_PLUGIN_REGISTRY,
  catalogProblems, projectRuntimeDeclarations, requiredCompanions, type ProjectRuntimeDeclaration,
} from "./plugin-registry.js";
export { isPreinstalledDefinition, isPreinstalledRecord, PREINSTALLED_LIST, PREINSTALLED_PACKAGES, preinstalledIcons } from "./preinstalled-packages.js";
export { ensurePreinstalled, preinstallPlan } from "./preinstall-reconcile.js";
export { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
export { exists } from "./file-reads.js";
export type { CreateMolisWorkProjectInput } from "./project-catalog-contract.js";

export { CATALOG_BASELINE, initializeCatalog, assertOwnedCatalog, assertCurrentCatalog } from "./catalog-schema.js";

export * from "./project-catalog.js";
export { seedDemoBoard, DEMO_PROJECT_ID } from "./demo-seed.js";
export { readProjectReview, decideProjectReview } from "./project-review-commands.js";
export { projectReviewPerson } from "./project-review-entry.js";

export { createNotificationDelivery, declaredNotificationReceivers } from "./plugin-notification-delivery.js";
export { HOST_ARTIFACT_PRODUCERS, artifactLinkKindKey, artifactTypeDeclarationKey, artifactTypeDeclarations, copyOutTypes, declaredArtifactTypes, artifactContinuers, artifactReferrerActions, artifactLinkSubjectActions, continuerReadsFile, artifactProducerSources, artifactLinkKinds, type ArtifactProducerSource, type CopyOutTypes } from "./artifact-type-registry.js";
export { bindProjectArtifacts, projectArtifactDeclaration } from "./declared-types.js";
export { readArtifactDisplayFor } from "./artifact-display-words.js";
export { heldInstalls, pluginHeldElsewhereExcluding, readHolders, type HeldInstall, type InstallHolders, type InstallRef, type InstallScope } from "./plugin-holders.js";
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
export { modelProviderSwitch } from "./model-provider-switch.js";
export { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions, pluginConsentProvider } from "./installed-plugin-consent-actions.js";
export { PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, pluginInstallActions } from "./plugin-install-actions.js";
export { pluginPackageExport } from "./plugin-package-export.js";
export { pluginAgentRegistration } from "./plugin-instructions.js";
export { agentMcpKitEntries } from "./kit-mcp-reports.js";
export { promptOverrideActions } from "./agent-definitions/prompt-overrides.js";
export { PluginInstallService, type BundledPluginList } from "./plugin-install-service.js";
export { bundledPackagesDirectory } from "./bundled-packages.js";
export { installedPluginViews } from "./plugin-installed-view.js";
export { runLocalPluginInstall, type LocalPluginInstallInput } from "./plugin-install-client.js";
export { pluginInstallProvider } from "./plugin-install-composition.js";
export { SkillImportDirectories } from "./skill-import-directory.js";
export { SkillImportService, localSkillScan, suggestedAppliesTo, type SkillImportPorts } from "./skill-import.js";
export { SkillAuthoringService, type SkillAuthoringPorts } from "./skill-authoring.js";
export { readKeptPackage } from "./plugin-package.js";

export { PluginPackageStore } from "./plugin-package-store.js";
export { HomeConsentLedger } from "./home-plugin-store.js";
export { createPluginConnectionsPort, mayUseInstallationSlot, pluginSlotScope, sourceAccountRequests, type SourceAccountCall } from "./connectors/access.js";
export { sourceAccountClientFor } from "./connectors/access.js";
export { createConnectorSourcePort } from "./plugin-source-pull-service.js";
export { activateConnectorConnection } from "./connectors/oauth.js";
export { LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS, localOwnerPermissionsOver } from "./local-owner-permissions.js";
export { artifactActionProvider, artifactLinkSubjectsPort } from "./artifact-actions.js";
export { artifactPluginInputs, bindArtifactPluginInput } from "./artifact-plugin-inputs.js";
export { HOST_PLUGIN_IDS } from "./host-plugin-ids.js";
export { HOST_CODE_OWNERS } from "./host-code-owners.js";
export { connectorRecordActions, CONNECTOR_RECORDS_READ } from "./connectors/actions.js";
export { webSearchActions } from "./web-search-actions.js";
export { connectorSetupAction } from "./connectors/actions.js";
export { connectorSetupExecuteAction } from "./connectors/actions.js";
export { connectorAuthorizationStatus } from "./connectors/oauth.js";
export { startApiOAuth, completeApiOAuth, resolveApiOAuthToken, type OAuthOwners } from "./connectors/oauth.js";
export { resolveApiConnection } from "./connectors/access.js";
export { handleConnectorApiMethodsHttp } from "./web-connector-api-methods.js";
export { handleLocalConnectorsSettingsHttp } from "./web-connectors-settings.js";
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
} from "./connectors/index.js";
export { oauthAccount, oauthAccountRequest, oauthAuthorizationContext, oauthAuthorizationUrl, oauthClientAuth, oauthContextValue, oauthDeviceRequest, oauthEndpoint, oauthEndpointFingerprint, oauthExpiry, oauthKept, oauthMethodOption, oauthPinnedTenant, oauthScope, oauthSecretRequired, oauthTenantOrigin, oauthTokenRequest, resolveOAuthSettings } from "./connectors/oauth.js";
export { listConnectorConnectionViews } from "./connectors/access.js";
export { startDeviceOAuth, pollDeviceOAuth, registerConnectorDevicePolling } from "./connectors/oauth.js";
export { createPeriodicTasks } from "./periodic-tasks.js";


export { stdioMcpLaunch } from "./stdio-mcp-launch.js";
export { McpProcessGroupTransport } from "./connectors/mcp-transport.js";
export { endLeftoverMcpProcessGroups } from "./connectors/mcp-process-groups.js";
export { IntegrationRegistry, type OAuthServiceOwner } from "./integration-registry.js";
export { homeIntegrationRegistry, declaredRequestService } from "./integration-registry.js";
export { connectorDirectory, connectorLoginReady, homeConnectorDirectory } from "./connectors/directory.js";

export { handleHomeDockJudgmentHttp, type HomeDockHttpOptions } from "./home-dock-http.js";
export { handleFunctionsHttp } from "./judgment-rules-http.js";

export { createLocalArtifactHttp, renderProjectArtifactContext } from "./artifact-library-http.js";

export * from "./onboarding.js";


export { attachMolisWorkPtySocket } from "./pty-socket.js";
// The control-token binding the three page channels share; the socket regression test drives it directly.
export { bindSocketAuthority, bindWebSocketAuthority, type AuthoritySocket, type SocketAuthority } from "./socket-authority.js";
export { characterNativeExecution } from "./character-native-execution.js";

export { buildMolisWorkWebView, cachedMolisWorkWebView, type MolisWorkWebViewCache, type WebViewOptions } from "./web-view.js";
export { declaredStageRequests } from "./project-stage-data.js";
export { developerMode } from "./developer-mode.js";
export { hostCompleteText, hostTextGeneration, textModelAvailability, type HostCompleteText, type HostTextGeneration, type HostTextOptions, type HostTextReceipt, type HostTextRequestOptions } from "./host-complete-text.js";
export { hostJudgment } from "./host-judgment.js";
// Context-driven interaction: the judgment service and the readers of what a page claims, for the tests that drive them (new tests import the entry).
export { createContextualJudgmentService, type ContextualJudgmentPorts, type ContextualJudgmentService } from "./contextual/judgment-service.js";
export { readJudgeRequest, readLanding } from "./contextual/contextual-request.js";
export { handleContextualHttp } from "./contextual/contextual-http.js";
export { draftRequest } from "./contextual/contextual-draft.js";
export { createChosen, undoCreated, type ContextualCreated, type UndoOwner } from "./contextual/contextual-create.js";
export { intakeKey } from "./contextual/contextual-choice.js";
export { draftIntake, type DraftInput, type DraftModel, type DraftPorts } from "./drafting/draft-service.js";
export type { DraftTarget } from "./drafting/draft-data.js";
/** For the Host's own call reports and its tests only: how a scheduled wakeup defers telling its pages until its receipt is checked. */

export { sendLocalWebJson, sendUnhandledWebError, readLocalWebBody, authorizeLocalWebRequest, markMutationResponseFailed, finalizeLocalMutation, type LocalMutationState } from "./web-http.js";
export { createLocalWebAssets } from "./web-assets.js";
export { tightenServedCss } from "./served-page-text.js";

export { handleLocalRuntimeSettingsHttp, serviceProcessId } from "./web-runtime-settings.js";
export { assembleMcpCatalog, findAssembledMcpTool } from "./mcp-catalog.js";
export { MCP_TOOLS, isPlatformMcpTool as isListedPlatformMcpTool } from "./mcp-platform-tools.js";
export { mcpErrors, mcpErrorKind, type McpErrorReason } from "./mcp-errors.js";
export { createPresentationError } from "./mcp-v1-tool.js";
export { assertMcpStartInput } from "./mcp-start-preflight.js";
export { assertMcpToolAllowed, requireMcpRuntimeContextHost } from "./mcp-authority.js";
export { runtimeConnectionIdentity } from "./mcp-event-identity.js";
export * from "./web-project-settings.js";
export * from "./web-project-presentation.js";
export * from "./project-host.js";
export { molisWorkHostProjectReference } from "./host-project-reference.js";
export { projectActionAvailability } from "./project-action-availability.js";
export { AccountRefreshPages } from "./account-refresh-pages.js";
export { runLocalPluginDevelopment, developInPrivateHost, createPrivateDevelopmentHost } from "./local-plugin-development.js";
export { createLocalOnboardingHttp } from "./web-onboarding.js";
export { handleLocalProjectReferenceHttp } from "./web-project-reference.js";
export { readProjectReference } from "./project-file-reference.js";
export { createLocalProjectPagesHttp } from "./web-project-pages.js";
export { createLocalWebCoreFactory, createLocalWebServerFactory } from "./web-server.js";
export type { WebCoreAttachments, WebServerOptions } from "./web-types.js";
export type { LocalWebPlatform } from "./web-composition.js";
export { createLocalUninstallService } from "./local-uninstall.js";
export { LocalMcpServer } from "./mcp-server.js";
export type { MolisWorkMcpAudience, MolisWorkMcpToolCallContext } from "./mcp-server.js";
export type { V1CliOptions } from "./cli-project.js";
export { runLocalCli, runLocalHomeCli, runV1Cli, workAssetsForCli } from "./cli-host.js";
export { startOfToday } from "./assistant/assistant-usage-ledger.js";
export { PROJECT_REPLICATION_SCHEMA_SQL } from "./project-replication-schema.js";
export type { LocalCliOptions } from "./cli-host.js";
export { ModelProviderStore, createModelProviderTables, type ModelProviderSqlite, type ModelProviderStoreOptions, type ModelSecretPort } from "./model-provider-store.js";
export { MINIMAX_ANTHROPIC_BASE_URL, MODEL_PROVIDER_TEMPLATES, modelProviderTemplate } from "./model-provider-templates.js";
export {
  codeIntelligenceConfig,
  composeAgentHost,
  workspaceRefFor,
  type WorkspaceLookupPorts,
  type AgentHostComposition,
  type AgentHostCompositionOptions,
} from "./agent-host-composition.js";
export { QUESTION_CARD_TYPES, hostReferenceKinds, pluginReferenceKinds, projectReferenceKinds } from "./agent-question-surfaces.js";
export { referenceKindsPort } from "./agent-reference-kinds.js";
export { agentReviewActions, agentReviewProvider, handleAgentReviewHttp, handleUnscopedAgentReviews, type AgentReviewHttpPorts } from "./agent-review-http.js";
export { commandTierActions, type CommandTierState } from "./command-tier-entry.js";
export { captureRuntimeStageOwner, readRuntimeStageData, renderPartitionPluginStages } from "./project-plugin-stages.js";
export { rereadSurfaceFallback } from "./surface-home-open.js";
export { handleProjectPluginHttp, type ProjectPluginHttpPorts } from "./project-plugin-http.js";
export { handlePluginTrustHttp } from "./plugin-trust-http.js";
export { collectRetained } from "./uninstall-retained.js";
export { ensureProjectPlugins, refreshRunningProjectPlugins, releaseProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
export { currentProjectPluginState, projectPluginPlatform, projectPluginPlatforms, projectPluginProblem, runningPluginPlatform, runningProjectPluginPlatforms, runningProjectPluginState } from "./project-plugin-state.js";
export { partitionChanged, PartitionPeers, type PartitionPeer, type PartitionPluginInstance } from "./partition-plugin-host.js";
export { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
export { homelessInstallDatabase, installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
export { PARTITION_PLUGIN_IDLE_MS, PartitionPluginAssembly, type PartitionPluginAssemblyOptions, type PartitionPluginHandle, type PartitionPluginLease, type PartitionPluginLifecycleEvent, type PartitionStopReason, type PartitionWakeReason } from "./partition-plugin-assembly.js";
export { partitionPluginScope, standalonePartitionPluginScope, type PartitionPluginScope } from "./partition-plugin-scope.js";
export { PartitionPrivateStorage, readPartitionPrivateValues, type PartitionPrivateStorageOptions } from "./partition-private-storage.js";
export { forgetAttentionHandlingEverywhere, forgetInstallationPlatformRecords, forgetPartitionPlatformRecords, overviewWriteJoiner, PartitionPlatformServices, partitionOverviewLibraries, runningPartitionPlatformServices, personSettingsInstallations, type OverviewInstallation, type PartitionPlatformServicesOptions } from "./partition-platform-services.js";
export { onPartitionReminder, REMINDER_LATE_MS, tellPartitionReminder, type PartitionReminder } from "./partition-reminders.js";
export { openHomePluginStore } from "./home-plugin-store.js";
export { readHomePluginInstallations } from "./effective-plugin-manifests.js";
export { announceConnectionChanged } from "./connection-change-events.js";
export { mergePluginDirectories, pagePluginDirectory, runningPluginDirectory, type DirectorySource } from "./plugin-directory.js";
export { runningPluginText, type RunningPluginText, type RunningRelease } from "./running-plugin-text.js";
export { observeReviewSettlements, reviewSettlementForwarder, type AgentWritePlaces, type ObserveReviewSettlements, type ReviewSettlement } from "./review-settlement-events.js";
export { agentContinuationStarts, continuationForwarder, type AgentContinuationStarts, type ContinuationStartHost, type ObserveContinuations } from "./agent-continuation-starts.js";
export { pluginReviewsFor, pluginSourceRunResolver, type PluginReviewVcsExecution, type PluginReviewsHostPorts, type PluginReviewsServiceOptions } from "./plugin-reviews-service.js";
export { folderBusyNotice, holdFolders, FOLDER_BUSY_TEXT } from "./folder-busy.js";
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
export { readOnboardingSessions, sessionKeyOf } from "./context-onboarding-sessions.js";
export { bindLocalWebActions, bindLocalWebProjectAiActions } from "./local-web-actions.js";
// Test fixtures for A2 and the prompt command permissions.
export { personalPromptCommands, projectPromptCommands } from "./prompt-commands.js";
export { registerProjectCapabilities } from "./project-capabilities.js";
export { issuePluginCaller } from "./plugin-callers.js";
export { classifyContextModelFailure } from "./context-onboarding-delta.js";
export { AGENT_DEFINITIONS_BASELINE } from "./agent-definitions/agent-definitions.js";
export { homeAgentDefinitions } from "./agent-definitions/builtin-registrations.js";
export { homePrompts, platformPrompt, preparePrompt, promptEditor } from "./agent-definitions/instructions.js";
export { PLACEMENT_BASELINE } from "./placement-actions.js";
export { placementCallPorts } from "./placement-call.js";
export { ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME, AssistantStore } from "./assistant/assistant-store.js";
export { raiseConnectionNotice } from "./assistant/assistant-connection-notices.js";
export { assistantConnectionCard } from "./assistant/assistant-connection-card.js";
export { AssistantService } from "./assistant/assistant-service.js";
export { hostWorkTitler, renameWork, titleWork, type AssistantWorkTitler, type DraftedWorkTitle } from "./assistant/assistant-work-title.js";
export { stopOriginalRun, stopOriginalRunWithSettlement } from "./assistant/assistant-work-permissions.js";
export { AssistantReportRounds, AssistantTaskReports, REPORT_SURFACE, reportOnlyAuthority, type TaskReport } from "./assistant/assistant-task-reports.js";
export { reportTurn } from "./assistant/assistant-dispatch.js";
export { ASSISTANT_AGENT, ASSISTANT_REPORT_ROLE_ID } from "./assistant/assistant-agent.js";
export { roundGetsSidePanel, roundStartInput } from "./assistant/assistant-round-start.js";
// The Home's one Assistant as the Host composes it, its person clients included: what a check of who it calls as runs against.
export { assistantPanelActions, assistantPanelProvider, assistantServiceFor, closeAssistantService, type AssistantHttpPorts } from "./assistant/assistant-http.js";
export { assistantSurroundings } from "./assistant/assistant-surroundings.js";
export { AssistantFollowUps, AssistantFollowUpRecords, FOLLOW_UP_KIND, type AssistantFollowUpPorts } from "./assistant/assistant-followups.js";
export { agentQuestionHtml, questionErrors } from "./agent-question-card.js";
export { CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps, NEXT_STEP, type NextStepCard, type NextStepReview, type OutcomeCard } from "./agent-next-steps.js";
export { withPluginInteraction } from "./plugin-interaction-answer.js";
export { pluginInteraction } from "./plugin-interaction.js";
export { assistantCardHtml } from "./assistant/assistant-card-view.js";
export { assistantStepRow, drawAssistantReply } from "./assistant/assistant-view-html.js";
export { assistantOutcomeSteps } from "./assistant/assistant-outcome.js";
export { deliveryNote, deliveryNoteHtml, deliverySteps, isOpenable, type DeliveryNote } from "./assistant/assistant-delivery.js";
export { assistantRoundActions } from "./assistant/assistant-round-actions.js";
// Test fixtures exercising the real attachment owner without an HTTP server.
export { assistantAttachments, assistantAttachmentImage } from "./assistant/assistant-attachments.js";
export { openAssetBlob, type AssetReaderPorts } from "./asset-reader.js";
export { libraryBodyJsonNow, openLibraryOriginal, openVersionBody, versionBodyContent, versionBodyJson, type LibraryOriginalRecord, type VersionBodyRecord } from "./version-bodies.js";
export { attachConversationFile, readConversationAttachment, holdsConversationAttachment, forgetInstallationAttachments } from "./material-attachments.js";
export { purgeAssistantProject } from "./assistant/assistant-project-purge.js";
export { logMemoryLearning, prologueMemoryBackend } from "./memory/memory-host.js";
export { memoryRuntimePolicy, type MemoryForgettingPhase, type MemoryRuntimePolicyOwner } from "./memory/memory-runtime-policy.js";
export { memorySceneChoices, memorySceneTaxonomy, pluginMemoryScene, skillConsumerOf } from "./memory/memory-plugin-scene.js";
export { memorySources, type MemorySourceOwner } from "./memory/memory-sources.js";
export { memoryCaller } from "./memory/memory-effect.js";
export { memoryInputSnapshots } from "./memory/memory-source-identity.js";
export { memoryExtractor } from "./memory/memory-extractor.js";
export { registerMemoryProjectDeletion } from "./memory/memory-project-deletion.js";
export { registerAgentSessionsProjectDeletion } from "./agent-sessions-project-deletion.js";
export { COMPUTER_RECORD_FILE, ComputerRecords } from "./computer/computer-records.js";
export { handleComputerHttp, type ComputerShelf } from "./computer/computer-http.js";
export { assistantRelatedAction, assistantRelatedRegistration, type RelatedWorksSource } from "./assistant/assistant-related-action.js";
export { ASSISTANT_LINE_ACTIONS, ASSISTANT_TASK_TABLE_ACTION, ASSISTANT_WORK_KIND, assistantBackgroundTasks, assistantLineRegistration, type AssistantLineSource } from "./assistant/assistant-line-actions.js";
export { assistantThreadActions } from "./assistant/assistant-thread-actions.js";
export { ComputerDesk } from "./computer/computer-desk.js";
export { ComputerSettings } from "./computer/computer-settings.js";
export { listVerifiableComputerApps, type DiscoveredComputerApp } from "./computer/computer-apps.js";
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
export { helperFailure, isRefused } from "./computer/computer-errors.js";
export {
  COMPUTER_RECORD_SOURCE_ID,
  computerRecordFileSource,
  handleUnscopedComputerFiles,
  recordsOwnedBy,
} from "./computer/computer-record-source.js";
export {
  refuseCapture,
  refuseDespiteWindowText,
  refuseLanding,
  refuseSelfApproval,
  reviewProjectFor,
  type ComputerRoundHolder,
} from "./computer/computer-policy.js";
export { ASSISTANT_RULES_PROVIDER } from "./assistant/assistant-rule-actions.js";

export {fileAccountSecrets,PersonalAuth,personalCloudConfig} from './personal-auth.js';
export {personalReturnPath} from './personal-http.js';
export {PersonalWebSessions} from './personal-web-sessions.js';
export {createPersonalNativeSession,NATIVE_SESSION_FILE,NATIVE_SESSION_HEADER} from './personal-native-session.js';
export {artifactSyncSelection,createPersonalArtifactRegistration} from './personal-artifact-sync.js';
export { projectOrNull } from "./catalog-lookup.js";
export { createProjectArrivalHttp } from "./project-arrival-http.js";
export { markProjectOpened, PROJECT_ARRIVAL_FILE, readProjectArrival, setProjectDescription } from "./project-arrival.js";
export { lastUsedLocale, readUiLocale, rememberUiLocale, UI_LOCALE_RELATIVE_PATH } from "./ui-locale-memory.js";
export { replyLanguage } from "./reply-language.js";
export { hostTextProblems, installHostUiText } from "./ui-text-provider.js";
export { handleAttentionHttp, serveShellEvents, type AttentionSources } from "./attention-http.js";
export { attentionChanged, onAttentionChange, onAttentionChangeOf } from "./attention-changes.js";
export { onPlatformChange, platformChanged } from "./platform-changes.js";
export { handleBrowserHttp } from "./browser/browser-http.js";
export { attachMolisWorkBrowserSocket } from "./browser/browser-socket.js";
export { attentionOwnersOf, attentionReader, attentionSurfaceEntries, type AttentionOwnerSource, type AttentionReader } from "./attention-reader.js";
export { backgroundWorkUnderWay, homeBackgroundTaskOf, homeBackgroundTasks, homeOverviewRows, overviewRowsFor, homeScheduledRuns, hostBackgroundTasks, scheduledRunsOf, type HomeScheduledRuns, hostOverviewSource, REPORTED_ENDED_SHOWN_MS, type HomeOverviewPartition, type HomeOverviewSource, type HomeRun, type HomeRunsOwner } from "./home-overview.js";
export type { HomeBackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
export { startWebProjectSchedulers } from "./web-project-schedulers.js";
export { reportSqliteVersion, sqliteVersionNotice } from "./sqlite-version-notice.js";
export { hostLog, captureHostLog, eachListener, logPreviewFailure, logSearchIndexFailure, repeatingFailure, type HostLogEntry, type HostLogField, type HostLogLevel } from "./host-log.js";
export { PLUGIN_STOP_HOOK_MS } from "./plugin-stop-hook.js";


export { assistantConnectionCheckers } from "./assistant/assistant-connection-authority.js";
export { connectorLocalActions } from "./connectors/cli.js";
export { connectorCliActions } from "./connectors/cli.js";
export { handleProjectRecycleHttp } from "./web-project-recycle.js";
export { bindSavedHistory } from "./saved-history-host.js";

export { directoryForHome, type DirectoryGrantService } from "./plugin-directory-service.js";
export { DIRECTORY_READ_PERMISSION } from "./plugin-service-permissions.js";
export {
  createVcsInstall, createVcsReadClient, createVcsWriteClient, pluginVcsFor, pluginVcsInstall, spawnVcsProcess, vcsEnvironment,
  VCS_GIT_MINIMUM, VCS_OUTPUT_LIMIT,
  type VcsDirectoryPort, type VcsInstall, type VcsInstallOptions, type VcsProcessPort, type VcsProcessRequest, type VcsProcessResult, type VcsReadCall,
  type VcsReviewBinding, type VcsSourceRunCaller, type VcsSourceRunPort, type VcsWriteClientInput,
} from "./plugin-vcs-service.js";
export { checkIndexInfo, gitSegmentRefused, planVcsRun } from "./plugin-vcs-arguments.js";
export { derivedNamespace as vcsDerivedNamespace } from "./plugin-vcs-files.js";
export { TERMINAL_RUNTIMES, isTerminalRuntime, terminalRuntimeRecipe, type TerminalRuntime } from "./plugin-terminal-runtimes.js";

export { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
export { readProjectGuidance, projectGuidanceActionProvider } from "./project-guidance-actions.js";
export { entryUserAction } from "./entry-user-action.js";


export { personalRuntimeSyncAuthority } from "./personal-runtime-sync-authority.js";
export { bindPersonalSpaceAuthority, assertPersonalSpaceAuthority } from "./personal-space-authority.js";
export { pluginSyncAuthority, withPluginSyncAuthority } from "./plugin-sync-authority.js";
export { createProjectChunkedContent } from "./project-chunked-content.js";

// Trusted embedders compile declared baselines and bind their existing account/copy lease.
export { bindPluginSyncProject, pluginSyncDatabaseDeclaration, pluginSyncNamespace, pluginSyncTriggers } from "./plugin-sync-database.js";
export { declaredActivationSync, declaredSyncBinding } from "./declared-plugin-sync.js";

export type { LocalWebCatalogRunner } from "./web-project-settings.js";

export { runtimeSyncRegistration } from "./runtime-sync-registration.js";

export { createWebCatalogAccess } from "./web-catalog-access.js";

/** Space-isolated HTTP dispatcher for embedders that supply their own Host surface lifecycle. */
export { createSpaceWebServer, type SpaceWebSurface } from "./space-web-server.js";
export { singleHomeWebServer } from "./single-home-web-server.js";


export {cliAccountUncertain,connectResidentAccount,type ResidentAccountConnection} from "./resident-account-connection.js";

export { WebSessions, webPageToken, withWebSessionRequest } from "./web-sessions.js";
export { handlePageLocales } from "./web-ui-locales.js";
export { pluginPackageText } from "./ui-text-provider.js";

export { currentNamedSkills, roundSkillCatalog, type RoundSkillReaders } from "./agent-round-skills.js";
export { SkillCatalog, type CatalogSkill, type SkillCatalogPorts } from "./agent-definitions/skill-catalog.js";

export { restoreWorkAssets, readRestoredAssets, type WorkAssetRestoreWarning } from "./work-assets.js";
export { exportPluginData, pluginDataActionProvider, type PluginDataExportPorts } from "./plugin-data-export.js";
export { runtimeOverview, decideRuntimeRun, runtimeExpiredSeenRequest, runtimeRunDecisionRequest, type RuntimeOverview, type RuntimeOverviewPorts, type RunsClient } from "./runtime-overview.js";
export { expiredOwnerKey, expiredSeen, markExpiredSeen, type ExpiredSeen } from "./runs-expired-seen.js";
export { HostPresence, currentHostPresence, PRESENCE_HEARTBEAT_MS, PRESENCE_SLEEP_AFTER_MS, type RuntimeGap } from "./host-presence.js";
export { attachHostPresence, homeHostUrl, HOST_CANDIDATE_PORTS, HOST_PORT_SPAN, isLoopbackPortAvailable, readHostEndpoint, removeHostEndpoint, selectAvailableHostPort, SPARE_HOST_PORT_MAX, SPARE_HOST_PORT_MIN, writeHostEndpoint } from "./host-endpoint.js";
export { residentHostAddress } from "./resident-host-request.js";
export { webEntryDoor, webEntryProvider, type WebEntryDoor, type WebEntryCall } from "./web-entry-actions.js";
export { createHostObservation, observationPluginDataCleared, runtimeObservationCoverage, type HostObservation } from "./observation-host.js";
export { dueWakeupRecord, partitionLifecycleRecords, pluginStartNotices } from "./partition-observation.js";
export { registerEvaluationReplayScenario, type HostEvaluationOwner } from "./evaluation/host.js";
export type { GrantChangedBy } from "./observation-grants.js";
export { observationShellDoor } from "./observation-shell-entry.js";
export { contextOnboardingActions, contextOnboardingProvider } from "./context-onboarding-actions.js";
export { assertReadOnlyToolArgv, createHostSessionsPorts, type HostSessionsOptions } from "./sessions-ports.js";

export { createSourcePullPort, type SourcePullPortOptions } from "./plugin-source-pull-service.js";
export { offerProjectAutomation } from "./automation-proactive.js";
// A project's installed packages as pages and calls (47-1: the platform's).
export { codeClientKey, codeClientRequest, codeStyleKey, codeStyleRequest, handleInstalledPluginHttp, installedCodeClient, installedCodeStyle, type InstalledPluginHttpOptions } from "./project-plugin-http.js";
export { overviewReadProvider, type OverviewReadPorts } from "./overview-actions.js";
export { ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary } from "./partition-platform-services.js";
export { assistantSettingActions, assistantSettingOwner } from "./assistant/assistant-settings-actions.js";
export { HOME_PLATFORM_SURFACE_ROUTES } from "./platform-surface-routes.js";
export { pluginDatabaseClient } from "./plugin-database-client.js";
export { isRoutedControl, projectRouteControl } from "./plugin-actions-client.js";
export { servicesUntilStopped } from "./plugin-stopped-services.js";
export { joinPluginTransaction } from "./plugin-transaction.js";
export { EXTENSION_HOST_SILENCE_MS, ExtensionHost, type ExtensionHostOptions } from "./extension-host/extension-host.js";
export { homeExtensionHost, closeHomeExtensionHost } from "./extension-host/home-extension-host.js";
export { pluginStudioAgentPort, type PluginStudioAgentPorts } from "./plugin-studio-agent.js";
export { closePluginStudioSandbox, pluginStudioSandboxFor, stageStudioBuild, STUDIO_SANDBOX_PARTITION, studioSandboxClientKey, studioSandboxLibraryScope, studioSandboxPreviewHandle, studioSandboxPreviewKey, type StudioSandboxOptions, type StudioSandboxPreviewHandle, type StudioSandboxPreviewMeta } from "./plugin-studio-sandbox.js";
export { handlePluginStudioSandboxPreviewHttp } from "./plugin-studio-sandbox-http.js";
export { STUDIO_SANDBOX_DIRECTORY } from "./plugin-studio-sandbox-folder.js";
export { EXTENSION_HOST_LOG_LINE_CHARS, extensionHostStderrLines } from "./extension-host/stderr-lines.js";
export { readCodePackage, type CodePackage } from "./code-package.js";
export { codePackageDefinition, type CodeDefinitionPorts } from "./installed-code-definition.js";
export { assertCodeRoots, PREINSTALLED_PLUGINS_DIRECTORY, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch, linuxIsolatedLaunch, protectedLocalRoots, seatbeltProfile, type ExtensionHostLaunch, type ExtensionHostLaunchOptions, type LinuxNetworkSandbox, type LocalAccessPolicy } from "./extension-host/launch.js";
export { runRefreshAction } from "./refresh-action.js";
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

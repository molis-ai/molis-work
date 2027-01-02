/** Tests, benches and evaluations take the Host's parts one by one through this entry; no product code imports it. It stands on the whole Host, assembled as the product assembles it. */
import "./index.js";
export { markTeamRevoked, resumeTeamEvictions } from "./team-spaces.js";
export { accountSessionForHost, AccountRefreshPages } from "./account-host.js";
export {
  syncDocumentFiles, syncOwnerConnection, withSyncOwnerConnections, pagedPartitionedReplica, withConflictPartition,
} from "./sync-owner-connections.js";
export {
  onboardingTakers, type OnboardingTaker, seedDemoBoard, DEMO_PROJECT_ID, readMolisWorkOnboardingState, molisWorkOnboardingStatus,
  dismissMolisWorkOnboarding, ONBOARDING_FILE,
} from "./onboarding.js";
export { openRuntimeProjectCopyDirectory, discoverRuntimeSyncCollections, runtimeSyncRegistration } from "./runtime-sync-discovery.js";
export {
  openProjectCopyJournal, listCopyableLocalProjects, previewLocalProjectsCopy, executeLocalProjectsCopy, type LocalProjectsCopyContext,
} from "./personal-project-copy.js";
export { RuntimeProjectConnection } from "./runtime-context.js";
export { prepareLocalProjectStorage, CATALOG_SCHEMA_VERSION, projectOrNull } from "./catalog-lookup.js";
export { PluginHostExecutor, runPluginDevelopment } from "./plugin-executor.js";
export { studioHandbookChapters } from "./plugin-studio/rounds.js";
export { hostDependencyCheck, isRoutedControl, projectRouteControl } from "./plugin-actions-client.js";
export { ShelfPart, SHELF_INSTALLATION_GENERATION } from "./shelf-part.js";
export { handleCharactersHttp, type CharactersInvoke, charactersProvider } from "./characters-host.js";
export { closePartitionLibraries, closePluginLibraries, openPartitionPluginDatabase } from "./plugin-home-database-client.js";
export { pluginImageGenerationFor } from "./plugin-image-generation-service.js";
// Only for tests (the installation-bindings invariants); goes with installed-* in wave 3.
export { createPluginPlatform, bindDeclaredDefaults, type PluginPlatform } from "./plugin-platform.js";
export { HOME_DATABASE_TABLES, homeStores, describePluginTablesRefusal, describeUnavailable, diagnosticId, storeRefusal } from "./home-stores.js";
export { pluginReachesPersonalSpace, bindPersonalSpaceAuthority } from "./personal-space.js";
export {
  actionPermission, createHostPermissions, hasInheritablePredecessorGrants, hostEnabledPlugins, hostPermissionAnswers, inheritPredecessorGrants,
  recordInstallConsent, recordProjectEnabledConsentAtHome, servicePermission, type HostEnabledPlugins,
} from "./permission-host.js";
export { pluginPredecessorFor } from "./plugin-predecessor.js";
export { hostBoardPermission, commandTierActions, type CommandTierState } from "./board-permission.js";
export { hostJudgmentRuleEditPermission } from "./judgment-rules-actions.js";
export { BrowserSiteDecisions, handleBrowserHttp, attachMolisWorkBrowserSocket } from "./browser/browser-http.js";
export { projectDatabases, LocalProjectDatabase, PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";
export { acquireHomeOwner, type HomeInitializationFailure } from "./home-storage-lifetime.js";
export { bindStandaloneReviewActions, residentManagementActions, cliAccountUncertain, connectResidentAccount } from "./management-action-client.js";
export {
  requestResidentHomeSnapshot, createHomeSnapshot, restoreHomeSnapshot, listRestoredOriginals, removeRestoredOriginals, type HomeSnapshotManifest,
} from "./home-backup.js";
export { partitionMembersMoved, projectWorkspaceActionProvider, directoryPage } from "./project-workspace-actions.js";
export { checkWorkspaceFile, readWorkspaceFile } from "./workspace-files.js";
export { LocalHost, type LocalHostOptions } from "./local-host.js";
export { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
export { sendWebHealth } from "./web-control-token.js";
export { runningHost } from "./host-installer.js";
export {
  HOME_CREDENTIAL_PATHS, installationCredentialFolders, readUiLocale, rememberUiLocale, UI_LOCALE_RELATIVE_PATH, replyLanguage,
} from "./product-home.js";
export { defaultProjectPluginUuids } from "./release-profile.js";
export { configureLocalAccount } from "./active-release-profile.js";
export { createProjectEvidenceContent, createProjectChunkedContent } from "./project-replication-content.js";
export { LocalPersonalSync, createPersonalSync, personalRuntimeSyncAuthority } from "./personal-sync.js";
export { serveSpaceSync } from "./space-sync-http.js";
export {
  personalDocumentRegistrations, createProjectApprovalSyncRegistration, personalConfigRegistrations, artifactSyncSelection,
  createPersonalArtifactRegistration, createPersonalFixedVersionBindings,
} from "./personal-config-sync.js";
export { createPersonalCatalogRegistration, createPersonalEnablementRegistration } from "./personal-catalog-sync.js";
export { homeLayoutsSyncSelection, homePiecesSyncSelection, projectApprovalSyncSelection, projectCatalogSyncSelection, onPlatformChange } from "./platform-sync-catalog.js";
export {
  openProjectVersionStores, restoreArtifactVersions, type RestoredArtifactVersion, type ProjectVersionStores,
} from "./project-version-stores.js";
export { LOCALE_COOKIE, currentLocale, htmlLang, safeNextPath, localeSetCookie, type WebLocale } from "./web-locale.js";
export { initializeProjectDatabase, validateManagedProject } from "./managed-project-deletion.js";
export { ProjectDeletionService, type ProjectDeletionPorts, projectDeletedHooksFor, homeProjectOwners } from "./project-deletion-service.js";
export { ProjectDeletedHooks, WORK_RECORDS_PRIORITY, type ProjectDeletedOwner } from "./project-deleted-hooks.js";
export { connectionBreaks } from "./evaluation/studio.js";
export { closeHomeEvaluation, evaluationForHome, evaluationBench, evaluationJudge, registerEvaluationReplayScenario } from "./evaluation/host.js";
export { answerInRoom, type RoomModel } from "./evaluation/room.js";
export { ownerLabel, handleProjectRecycleHttp, type LocalWebCatalogRunner } from "./web-project-settings.js";
export { BUILTIN_PLUGIN_REGISTRY, catalogProblems, requiredCompanions, type ProjectRuntimeDeclaration } from "./plugin-registry.js";
export { isPreinstalledDefinition, PREINSTALLED_LIST, PREINSTALLED_PACKAGES, preinstalledIcons } from "./preinstalled-packages.js";
export { ensurePreinstalled, preinstallPlan } from "./preinstall-reconcile.js";
export { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
export { initializeCatalog, assertCurrentCatalog } from "./catalog-schema.js";
export type { RuntimeWorkContext } from "./project-catalog.js";
export { readProjectReview, decideProjectReview } from "./project-review-commands.js";
export { projectReviewPerson } from "./project-review-entry.js";
export {
  HOST_ARTIFACT_PRODUCERS, artifactLinkKindKey, artifactTypeDeclarationKey, artifactTypeDeclarations, copyOutTypes, declaredArtifactTypes,
  artifactContinuers, artifactLinkSubjectActions, continuerReadsFile, artifactProducerSources, artifactLinkKinds, type ArtifactProducerSource,
  readArtifactDisplayFor,
} from "./artifact-type-registry.js";
export {
  bindProjectArtifacts, projectArtifactDeclaration, openAssetBlob, openLibraryOriginal, openVersionBody, versionBodyContent, versionBodyJson,
  type VersionBodyRecord,
} from "./version-bodies.js";
export { heldInstalls, pluginHeldElsewhereExcluding, readHolders, issuePluginCaller, withPluginInteraction } from "./plugin-callers.js";
export { liveHostJudgmentRuleAuthoringCatalog } from "./recommendation-catalog.js";
export { seedUseRules, withFunctionsService } from "./judgment-rules-host.js";
export { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions, pluginConsentProvider } from "./installed-plugin-consent-actions.js";
export { PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, pluginInstallActions } from "./plugin-install-actions.js";
export { pluginStudioAttachments } from "./plugin-studio/attachments.js";
export { pluginPackageExport, pluginInstallProvider, pluginRoomInstallOf, pluginTrialRenewalOf } from "./plugin-install-composition.js";
export { pluginAgentRegistration } from "./plugin-instructions.js";
export { agentMcpKitEntries } from "./kit-actions.js";
export { promptOverrideActions } from "./agent-definitions/kit-report.js";
export { PluginInstallService, type BundledPluginList } from "./plugin-install-service.js";
export { bundledPackagesDirectory } from "./bundled-packages.js";
export { installedPluginViews } from "./installed-stage-identity.js";
export {
  SkillImportDirectories, SkillImportService, localSkillScan, suggestedAppliesTo, type SkillImportPorts, SkillAuthoringService,
  type SkillAuthoringPorts,
} from "./skill-authoring.js";
export { readKeptPackage } from "./plugin-package.js";
export { PluginPackageStore } from "./plugin-package-store.js";
export { homeConsentLedger, openHomePluginStore, ASSISTANT_STORE_BASELINE } from "./home-plugin-store.js";
export { createConnectorSourcePort, createSourcePullPort, type SourcePullPortOptions } from "./plugin-source-pull-service.js";
export { receiveOwnerFile } from "./plugin-owner-files.js";
export {
  LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS, localOwnerPermissionsOver, bindLocalWebActions, bindLocalWebProjectAiActions,
} from "./local-web-actions.js";
export { artifactActionProvider, artifactLinkSubjectsPort, artifactPluginInputs, bindArtifactPluginInput } from "./artifact-actions.js";
export { HOST_PLUGIN_IDS } from "./host-plugin-ids.js";
export { HOST_CODE_OWNERS } from "./host-code-owners.js";
export { webSearchActions } from "./web-search-actions.js";
export { handleConnectorApiMethodsHttp, handleLocalConnectorsSettingsHttp } from "./web-connector-connections.js";
export {
  createPeriodicTasks, announceConnectionChanged, observeReviewSettlements, reviewSettlementForwarder, type AgentWritePlaces, type ReviewSettlement,
} from "./periodic-tasks.js";
export { IntegrationRegistry, homeIntegrationRegistry } from "./integration-registry.js";
export { handleHomeDockJudgmentHttp } from "./home-actions.js";
export { handleFunctionsHttp } from "./judgment-rules-http.js";
export { createLocalArtifactHttp } from "./artifact-library-http.js";
export { attachMolisWorkPtySocket } from "./pty-socket.js";
export { characterRuns } from "./character-runs.js";
export {
  buildMolisWorkWebView, cachedMolisWorkWebView, type MolisWorkWebViewCache, type WebViewOptions, type WebCoreAttachments, createWebCatalogAccess,
} from "./web-routing.js";
export { declaredStageRequests, captureRuntimeStageOwner, readRuntimeStageData, renderPartitionPluginStages } from "./project-plugin-stages.js";
export {
  developerMode, sqliteVersionNotice, defaultNavigationPinSeed, pinNavigationPlugin, readNavigationPins, readStoredNavigationPins,
  reorderNavigationPins, seedNavigationPinsIfAbsent, unpinNavigationPlugin, writeNavigationPins,
} from "./navigation-pins-store.js";
export { hostJudgment } from "./model-draft.js";
// Context-driven interaction: the judgment service and the readers of what a page claims, for the tests that drive them (new tests import the entry).
export { createContextualJudgmentService } from "./contextual/judgment-service.js";
export { readJudgeRequest, readLanding, intakeKey } from "./contextual/contextual-service.js";
export {
  handleContextualHttp, draftRequest, createChosen, dropDestinations, findTargets, makeConfirmed, putInto, undoCreated, type UndoOwner,
} from "./contextual/contextual-http.js";
export { draftIntake, draftSeveral, type DraftModel, type DraftPorts, type DraftTarget } from "./drafting/draft-service.js";
/** For the Host's own call reports and its tests only: how a scheduled wakeup defers telling its pages until its receipt is checked. */
export {
  sendLocalWebJson, sendUnhandledWebError, readLocalWebBody, authorizeLocalWebRequest, markMutationResponseFailed, finalizeLocalMutation,
  type LocalMutationState,
} from "./web-http.js";
export { createLocalWebAssets } from "./web-assets.js";
export { handleLocalRuntimeSettingsHttp } from "./web-runtime-settings.js";
export {
  assembleMcpCatalog, isPlatformMcpTool as isListedPlatformMcpTool, mcpErrors, mcpErrorKind, type McpErrorReason, assertMcpStartInput,
  assertMcpToolAllowed, requireMcpRuntimeContextHost, runtimeConnectionIdentity,
} from "./mcp-authority.js";
export { createPresentationError } from "./mcp-request-lifetime.js";
export { createMolisWorkLocalHost, type MolisWorkProjectRuntime, type MolisWorkLocalHostOptions } from "./project-host.js";
export { molisWorkHostProjectReference } from "./host-project-reference.js";
export {
  projectActionAvailability, projectPluginPlatform, projectPluginPlatforms, projectPluginProblem, runningPluginPlatform,
  runningProjectPluginPlatforms, runningProjectPluginState,
} from "./project-plugin-state.js";
export { developInPrivateHost, createPrivateDevelopmentHost } from "./local-plugin-development.js";
export { createLocalOnboardingHttp } from "./web-project-pages.js";
export { handleLocalProjectReferenceHttp } from "./web-project-platform-routes.js";
export { readProjectReference } from "./artifact-document-import.js";
export { runV1Cli } from "./cli-host.js";
export { startOfToday } from "@molis-ai/molis-work-service-assistant";
export { codeIntelligenceConfig, composeAgentHost, workspaceRefFor, type AgentHostComposition } from "./agent-host-composition.js";
export { QUESTION_CARD_TYPES, hostReferenceKinds, referenceKindsPort } from "./agent-question-surfaces.js";
export { projectReferenceKinds } from "@molis-ai/molis-work-service-agent-host";
export {
  agentReviewActions, agentReviewProvider, handleAgentReviewHttp, handleUnscopedAgentReviews, type AgentReviewHttpPorts,
} from "./agent-review-http.js";
export { checksFolder } from "./agent-checks.js";
export { folderState } from "./folder-state.js";
export { agentNetworkActions } from "./agent-network.js";
export { agentSurfaceActions } from "./agent-surface.js";
export { rereadSurfaceFallback } from "./surface-home-display.js";
// A project's installed packages as pages and calls (47-1: the platform's).
export {
  handleProjectPluginHttp, type ProjectPluginHttpPorts, codeClientKey, codeClientRequest, codeStyleKey, installedCodeClient,
} from "./project-plugin-http.js";
export { handlePluginTrustHttp } from "./plugin-page-install-http.js";
export { collectRetained, readCodePackage } from "./code-package.js";
export { ensureProjectPlugins, refreshRunningProjectPlugins, releaseProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
export { partitionChanged, PartitionPeers, type PartitionPluginInstance } from "./partition-plugin-host.js";
export { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
export { homelessInstallDatabase, installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
export { PARTITION_PLUGIN_IDLE_MS, PartitionPluginAssembly } from "./partition-plugin-assembly.js";
export {
  partitionPluginScope, standalonePartitionPluginScope, type PartitionPluginScope, onPartitionReminder, tellPartitionReminder,
  type PartitionReminder,
} from "./partition-plugin-scope.js";
export { readPartitionPrivateValues } from "./partition-private-storage.js";
export {
  forgetAttentionHandlingEverywhere, forgetInstallationPlatformRecords, forgetPartitionPlatformRecords, overviewWriteJoiner,
  PartitionPlatformServices, partitionOverviewLibraries, platformDueEntries, runningPartitionPlatformServices, personSettingsInstallations, ATTENTION_OVERVIEW_SOURCE,
  attentionOverviewLibrary,
} from "./partition-platform-services.js";
export {
  readHomePluginInstallations, installedPluginDeclarations, effectivePluginManifests, onPluginChanged, watchPluginManifests,
} from "./effective-plugin-manifests.js";
export { mergePluginDirectories, pagePluginDirectory, runningPluginDirectory, type DirectorySource } from "./plugin-directory.js";
export { runningPluginText, type RunningRelease } from "./running-plugin-text.js";
export { agentContinuationStarts, type ContinuationStartHost, roundSkillCatalog } from "./agent-continuation-starts.js";
export type { PluginReviewsHostPorts } from "./plugin-reviews-service.js";
export { ensureSystemAgentService, registerAgentSessionsProjectDeletion } from "./system-agent-service.js";
export { ACTION_GATEWAY_PATH } from "./action-gateway.js";
export { changeMcpClientCredential, createMcpClientProof, hasMcpClientCredential, mcpClientCredentialRef } from "./mcp-client-credentials.js";
export { createAnySearchTransport } from "./anysearch-transport.js";
// Home stores' one current schema each (repository-anti-corruption §4.1); compared with the stores' fixtures by tests/home-store-baselines.test.ts.
export { CONTEXT_ONBOARDING_HOME_TABLES, withContextJourneys } from "./context-onboarding-store.js";
// An onboarding round run with the caller's own ports (a stub model), for checking the page while it organizes.
export {
  adoptContextJourney, type ContextOnboardingPorts, readContextJourney, selectContextSources, startContextJourney, updateContextDraft,
  waitContextJourney, contextOnboardingProvider,
} from "./context-onboarding-service.js";
// Test fixtures for SRB-09 and the Sessions permission boundary.
export { readOnboardingSessions, sessionKeyOf } from "./context-onboarding-sources.js";
// Test fixtures for A2 and the prompt command permissions.
export { personalPromptCommands, projectPromptCommands, registerProjectCapabilities } from "./project-capabilities.js";
export { classifyContextModelFailure } from "./context-onboarding-documents.js";
export { homeAgentDefinitions, homePrompts, preparePrompt, promptEditor } from "./agent-definitions/instructions.js";
export { placementCallPorts } from "./placement-actions.js";
export { ASSISTANT_STORE_NAME } from "@molis-ai/molis-work-service-assistant";
export { HostAssistantStore as AssistantStore } from "./assistant/assistant-host-store.js";
export { assistantAcquaintance } from "./assistant/assistant-acquaintance.js";
export { assistantIdentity, assistantIdentityChanged, assistantPicture } from "./assistant/assistant-identity.js";
export { ASSISTANT_NAME_ACTIONS, assistantIdentityReplica, assistantNamesRegistration } from "@molis-ai/molis-work-service-assistant";
export { introductionNotes } from "./assistant/assistant-introduction.js";
export { ProactiveGate, forgetProactiveProject, type ProactiveAsk } from "@molis-ai/molis-work-service-assistant";
export { raiseConnectionNotice } from "./notifications/platform-notices.js";
export { assistantSurroundings } from "@molis-ai/molis-work-service-assistant";
export { assistantConnectionCard } from "./assistant/assistant-connection-card.js";
export { HostAssistantService as AssistantService } from "./assistant/assistant-host-service.js";
export { renameWork, titleWork, type DraftedWorkTitle } from "@molis-ai/molis-work-service-assistant";
export { hostWorkTitler } from "./work-titles.js";
export { stopOriginalRun, stopOriginalRunWithSettlement } from "@molis-ai/molis-work-service-assistant";
export { AssistantReportRounds, AssistantTaskReports, REPORT_SURFACE, reportOnlyAuthority, type TaskReport } from "@molis-ai/molis-work-service-assistant";
export { reportTurn } from "@molis-ai/molis-work-service-assistant";
export { ASSISTANT_AGENT, ASSISTANT_REPORT_ROLE_ID } from "@molis-ai/molis-work-service-assistant";
export { ASSISTANT_WORK_KIND, roundGetsSidePanel } from "@molis-ai/molis-work-service-assistant";
// The Home's one Assistant as the Host composes it, its person clients included: what a check of who it calls as runs against.
export { assistantPanelProvider, assistantServiceFor, closeAssistantService, type AssistantHttpPorts } from "./assistant/assistant-http.js";
export { AssistantFollowUps, createFollowUpRecords, type AssistantFollowUpPorts, type FollowUpRecords } from "@molis-ai/molis-work-service-assistant";
export {
  agentQuestionHtml, questionErrors, CARD_RESULT_OPEN, cardOutcomeSteps, interactionNextSteps, NEXT_STEP, type NextStepCard,
} from "./agent-question-card.js";
export { pluginInteraction, pluginInteractionFor } from "./plugin-agent-service.js";
export {
  assistantCardHtml, assistantStepRow, drawAssistantReply, assistantOutcomeSteps, deliveryNote, deliveryNoteHtml, deliverySteps, isOpenable,
} from "./assistant/assistant-view-html.js";
export { assistantRoundActions } from "@molis-ai/molis-work-service-assistant";
// Test fixtures exercising the real attachment owner without an HTTP server.
export { assistantAttachments, assistantAttachmentImage } from "@molis-ai/molis-work-service-assistant";
export { purgeAssistantProject, assistantConnectionCheckers } from "./assistant/assistant-action-policy.js";
export { assistantMemorySourcePort } from "@molis-ai/molis-work-service-assistant";
export { logMemoryLearning, prologueMemoryBackend } from "./memory/memory-host.js";
export {
  memoryRuntimePolicy, type MemoryForgettingPhase, type MemoryRuntimePolicyOwner, memorySources, type MemorySourceOwner,
} from "./memory/memory-runtime-policy.js";
export { memorySceneTaxonomy, pluginMemoryScene } from "./memory/memory-plugin-scene.js";
export { memoryInputSnapshots } from "@molis-ai/molis-work-service-memory";
export { memoryCaller, registerMemoryProjectDeletion } from "./memory/memory-effect.js";
export { memoryExtractor } from "./memory/memory-upkeep.js";
export { computerRoundStop, handleComputerHttp, type ComputerShelf } from "./computer/computer-http.js";
export { assistantRelatedAction, assistantRelatedRegistration, type RelatedWorksSource, ASSISTANT_LINE_ACTIONS, ASSISTANT_TASK_TABLE_ACTION, assistantBackgroundTasks, assistantLineRegistration, type AssistantLineSource, assistantThreadActions, ASSISTANT_RULES_PROVIDER } from "@molis-ai/molis-work-service-assistant";
export { ComputerSettings } from "./computer/computer-settings.js";
export { createDesktopActionRiskAssessor } from "./computer/computer-action-risk.js";
export { COMPUTER_RECORD_SOURCE_ID, computerRecordFileSource, handleUnscopedComputerFiles } from "./computer/computer-record-source.js";
export {
  fileAccountSecrets, PersonalAuth, personalCloudConfig, PersonalWebSessions, createPersonalNativeSession, NATIVE_SESSION_FILE,
  NATIVE_SESSION_HEADER,
} from "./personal-auth.js";
export { personalReturnPath } from "./personal-http.js";
export { createProjectLines, handleProjectLinesHttp } from "./project-lines.js";
export { keepProjectLine, markProjectOpened, PROJECT_ARRIVAL_FILE, readProjectArrival, setProjectDescription } from "./project-arrival.js";
export { hostTextProblems, pluginPackageText } from "./ui-text-provider.js";
export { handleAttentionHttp, serveShellEvents, type AttentionSources } from "./attention-http.js";
export { attentionIn } from "./attention-owners.js";
export { homeBackgroundTaskOf, overviewRowsFor, REPORTED_ENDED_SHOWN_MS } from "./home-overview.js";
export { startWebProjectSchedulers } from "./web-composition.js";
export { PLUGIN_STOP_HOOK_MS, codePackageDefinition } from "./installed-code-definition.js";
export { directoryForHome } from "./plugin-directory-service.js";
export {
  createVcsInstall, createVcsReadClient, createVcsWriteClient, pluginVcsFor, spawnVcsProcess, type VcsDirectoryPort, type VcsProcessPort,
  type VcsProcessRequest, type VcsReadCall, type VcsReviewBinding,
} from "./plugin-vcs-service.js";
export { planVcsRun } from "./plugin-vcs-arguments.js";
export { derivedNamespace as vcsDerivedNamespace } from "./plugin-vcs-files.js";
export { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
export { readProjectGuidance, projectGuidanceActionProvider } from "./project-guidance-actions.js";
// Declared baselines, compiled and bound to an account or copy lease the way the Host does it.
export {
  pluginSyncAuthority, sweepDeletedOriginals, withPluginSyncAuthority, bindPluginSyncProject, pluginSyncDatabaseDeclaration, pluginSyncNamespace,
  pluginSyncTriggers,
} from "./plugin-sync-database.js";
export { declaredActivationSync, declaredSyncBinding } from "./declared-plugin-sync.js";
/** The dispatcher in front of every space, for a test that supplies its own surfaces. */
export { createSpaceWebServer } from "./space-web-server.js";
export { SkillCatalog, type CatalogSkill } from "./agent-definitions/skill-catalog.js";
export { pluginDataActionProvider, PluginDataFiles } from "./plugin-data-export.js";
export { HostSleepWatch, SLEEP_AFTER_MS, attachHostPresence, readHostEndpoint, removeHostEndpoint, writeHostEndpoint } from "./host-endpoint.js";
export { residentHostAddress } from "./resident-host-request.js";
export { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
export { createHostObservation, observationPluginDataCleared, runtimeObservationCoverage, type HostObservation } from "./observation-host.js";
export { observationShellDoor } from "./observation-http.js";
export { assertReadOnlyToolArgv, createHostSessionsPorts } from "./sessions-ports.js";
export { offerProjectAutomation } from "./automation-recommendations.js";
export { pluginDatabaseClient, servicesUntilStopped, joinPluginTransaction } from "./plugin-database-client.js";
export { ExtensionHost, type ExtensionHostOptions, homeExtensionHost, closeHomeExtensionHost } from "./extension-host/extension-host.js";
export { StudioQaBrowser } from "./plugin-studio/qa-browser.js";
export { PluginStudioRounds, type PluginStudioAgentPorts } from "./plugin-studio/rounds.js";
export {
  closePluginStudioSandbox, pluginStudioSandboxFor, stageStudioBuild, STUDIO_SANDBOX_DIRECTORY,
} from "./plugin-studio/sandbox.js";
export { studioSandboxLibraryScope } from "./plugin-studio/sandbox-space.js";
export { handlePluginStudioSandboxPreviewHttp } from "./plugin-studio/preview.js";
export { handlePluginStudioQaViewHttp } from "./plugin-studio/qa-view.js";
export { EXTENSION_HOST_LOG_LINE_CHARS, extensionHostStderrLines } from "./extension-host/marshal.js";
export {
  assertCodeRoots, PREINSTALLED_PLUGINS_DIRECTORY, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch,
  linuxIsolatedLaunch, protectedLocalRoots, seatbeltProfile, type ExtensionHostLaunch, type LinuxNetworkSandbox, type LocalAccessPolicy,
} from "./extension-host/launch.js";
export { runRefreshAction } from "./shell-events.js";
export { assertPersonSettingsCaller, openPersonSettings, personSettingsConfigReplica, PERSON_SETTINGS_BASELINE } from "./person-settings/index.js";
export {
  AUTOMATION_OFFERS_FILE, AutomationRecommender, hideAutomationSuggestions, type AutomationCandidate, type AutomationFitPort,
} from "./automation-recommender/index.js";
export { HOST_METHOD_OWNERS } from "./agent-definitions/host-methods.js";
export { gatherKit, KIT_SYSTEM_REPORTERS } from "./kit-catalog.js";
export {
  cliFlagValue, dispatchCli, dispatchCliProjectCommand, printCliLine, readCliJsonPayload, withCliText, type CliCommandPorts, type CliTextFn,
} from "./cli-protocol.js";
export { homePicture, keepHomePicture, releaseHomePictures } from "./surface-home-pictures.js";

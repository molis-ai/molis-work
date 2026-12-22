/** Public entry exports; Runtime lifecycle implementation remains in index.ts. */
export { SqlitePluginPrivateStorage, PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL } from "./private-storage.js";
export type { PluginPrivateStorageDatabase } from "./private-storage.js";
export { SqlitePluginRuntimeRepository, readInstalledManifest, readPluginRuntimeRecord, readPluginRuntimeRecords, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL } from "./repository.js";
export {
  MemoryPluginConsentLedger, PermissionConsentLedger, PLUGIN_CONSENT_CAPABILITY_PREFIX, pluginConsentCapability, pluginConsentsFromGrant,
} from "./consent-ledger.js";
export type { PermissionConsentBackend, PluginConsentEntry, PluginConsentLedger } from "./consent-ledger.js";
export { assertConsentsDeclared, consentStands, consentSubject, declarationsNeedingConsent, preinstallConsents } from "./consent-ledger.js";
export type { PluginRuntimeDatabase } from "./repository.js";
export { PLUGIN_STATEMENT_SQLITE_VERSION, assertPluginHomeSchema, inspectPluginHomeSchema, pluginProjectDatabaseErrors, type PluginProjectDatabaseRecord, type PluginProjectSchemaInspector, type PluginSchemaObject, type PluginSchemaShape } from "./repository.js";

export { assertPluginActionCurrent, assertPluginReadCurrent, awaitPluginEffect, currentTurn, advanceReadCheckGeneration, currentReadCheckGeneration, assertCapturedPluginActionCurrent, inPluginInstance, markPluginActionChecked, pluginActionBeforeEffect, reservePluginInvocationPlace, pluginSceneEffectPassed, currentPluginAction, currentPluginInvocation, insideOpenPluginCall, lastBegunPluginInvocation, pluginInvocationOpen, pluginInvocationReadOnly, outsidePluginAction, runInPluginAction, withPluginPermissionChecks, assertPluginRoutePermissions, isActivePluginRouteControl } from "./action-scope.js";
export { abortPluginActivationCalls, currentPluginTextCall, onPluginActivationRevoked, pluginActivationOpen, pluginCallSignal } from "./action-scope.js";
export { enclosingPluginsOf } from "./install-rules.js";
export type { PluginInstance } from "./action-scope.js";
export { inertAfterStop, StoppedServiceCalls, type StoppedServiceCall } from "./services.js";
export { authorizedBlob, createPluginOwnerFilesClient } from "./private-storage.js";
export type { PluginOwnerFilesGate } from "./private-storage.js";
export { createPluginBackgroundClient } from "./activation-jobs.js";
export { createPluginModelClient, pluginModelErrors } from "./model-service.js";
export { createPluginImageGenerationClient } from "./image-generation.js";
export type { PluginImageGenerationPort, PluginImageGenerationGate, PluginImageGenerationDispatch } from "./image-generation.js";
export { createPluginLocalToolsClient } from "./action-provider.js";
export type { PluginLocalToolsPort, PluginLocalToolsGate } from "./action-provider.js";
export { createPluginProjectsClient } from "./action-scope.js";
export type { PluginProjectsPort, PluginProjectsGate } from "./action-scope.js";
export type { PluginModelDispatch, PluginModelGate, PluginModelPort } from "./model-service.js";
export { MemoryPluginRuntimeRepository } from "./repository.js";
export { NativePluginExecutor } from "./services.js";
export { pluginPackageDigest, pluginManifestDigest } from "./lifecycle.js";
export { assertIdUnowned, assertOwnedNames, isListedDefinition, resolveActionProviderId, type InProcessAdmission, type PluginOwners, type PreinstalledPackages, type ReleasePackages } from "./install-rules.js";
export { loadDevelopmentLocalePacks, loadDevelopmentPlugin, readDevelopmentManifest } from "./install-rules.js";
export { assertPluginLocales, inspectPluginLocales, refuseLocaleProblems, pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleManifest, type PluginLocaleRead, type PluginLocaleReader } from "./install-rules.js";
export { assertContributionMatchesManifest, offeredManifest, viewContributionId, type PluginStartNotice } from "./contribution.js";
/** What a platform part with a fixed identity (Shelf, `ShelfPart` in local-host) starts from without a Runtime: its activation and its action provider. */
export { createActivationContext } from "./activation-jobs.js";
export { pluginActionProvider } from "./action-provider.js";
export { offeredCapabilities, requiredCapabilities, resolvePluginActivation } from "./resolution.js";
export { PluginEventBus } from "./events.js";
export { PluginHostEvents } from "./host-events.js";
export type { HostEventInput, HostEventRecipient, PluginHostEventsLifecycle } from "./host-events.js";
export type { PluginActiveInstance, PluginHostLifecycle } from "./lifecycle.js";
export { buildEventContract } from "./events.js";
export type { PluginEventContract, PluginEventSubscription } from "./events.js";
export { MemoryPluginEventsRepository, SqlitePluginEventsRepository, PLUGIN_EVENTS_SCHEMA_SQL } from "./event-repository.js";
export type { PluginEventsDatabase } from "./event-repository.js";
export { PluginNotificationQueue, PLUGIN_NOTIFICATIONS_SCHEMA_SQL, pluginNotificationId } from "./event-repository.js";
export type { PluginNotificationRow, PluginNotificationsDatabase } from "./event-repository.js";
export { PLUGIN_ROUTE_PREFIX, PluginRouteRouter, pluginRouteMatcher, routeRefusal } from "./routes.js";
export type { PluginRouteDispatchInput, PluginRouteMatch } from "./routes.js";
export { createPluginInputsClient, createPluginOutputsClient, portArtifactId } from "./services.js";
export type { PluginWiringServicesInput } from "./services.js";
export { PluginInputGraph } from "./wiring.js";
export type { PluginArtifactReaderPort, PluginInputFailure, PluginWiringPeers } from "./wiring.js";
export { MemoryPluginWiringRepository, SqlitePluginWiringRepository, PLUGIN_WIRING_SCHEMA_SQL } from "./wiring-repository.js";
export type { PluginWiringDatabase } from "./wiring-repository.js";
export { PluginSupervisor } from "./supervisor.js";
export type {
  PluginSupervisorEntry,
  PluginUpgradeCandidate,
  PluginSupervisorReport,
  PluginSupervisorState,
  PluginSupervisorStatus,
} from "./supervisor.js";
export type {
  PluginCapabilityOffered,
  PluginResolution,
  PluginResolutionDiagnostic,
  PluginResolutionDiagnosticCode,
  PluginResolutionInput,
} from "./resolution.js";
export { assertPluginPackagePath, parsePluginPackage } from "./install-rules.js";
export { PLUGIN_LIFECYCLE_MACHINE, assertLifecycleStep, lifecycleGuarded, type LifecycleGuardedRepository } from "./lifecycle.js";
export { projectStateMachines, stateMachineActionProvider, type StateMachinePluginSource, type StateMachineSourceFilter } from "./contribution.js";

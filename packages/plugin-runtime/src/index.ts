import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginContribution,
  PluginDefinition,
  PluginExecutor,
  PluginInstanceRecord,
  PluginLifecycleReceipt,
  PluginRuntimeApi,
  PluginRuntimeRepository,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { missingGrant } from "./activation-jobs.js";
import { recordInstallConsents } from "./consent-ledger.js";
import { createOfferedContributions } from "./contribution.js";
import { assertInstallIdentity, assertOwnedNames, type UninstallOptions } from "./install-rules.js";
import {
  definitionOrigin,
  lifecycleGuarded,
  platformDefinition,
  type PluginContributionSource,
} from "./lifecycle.js";
import { MemoryPluginRuntimeRepository } from "./repository.js";
import {
  abandonPluginInstall,
  definitionKey,
  installPluginRecord,
  installPreinstalledRecord,
  joinOrStartPlugin,
  recoverPluginOnce,
  redeemContribution,
  reportPluginCrashOnce,
  requireDefinition,
  requireInstall,
  revokeRuntimeContext,
  runtimeNow,
  runtimePermits,
  stopPluginOnce,
  uninstallPluginOnce,
  endPluginTrial,
  forgetEarlierPlugin,
  upgradePluginRecord,
  validateManifest,
  type RuntimeOptions,
  type RuntimeState,
} from "./runtime-rules.js";
import { NativePluginExecutor } from "./services.js";

export { registerPluginOffHere, type PluginHostAnswers } from "./action-provider.js";
export type { PluginServicePermits, PluginServiceUse } from "./activation-jobs.js";
export { pluginHoldsNow, requirePluginReadGrant } from "./activation-jobs.js";
export { holdsInstalledEdition, installedRecord, UNINSTALL_PENDING, type UninstallOptions } from "./install-rules.js";
export {
  copyPluginRefusalOrigin,
  definitionOrigin,
  freezeCatalogManifest,
  inPluginWords,
  isFrozenRegisteredManifest,
  isOwnedRefusal,
  isPluginRaised,
  platformClient,
  platformDefinition,
  platformRefusal,
  pluginRaised,
  pluginRefusalDoor,
  refusalFromAvailability,
  refusingActivation,
} from "./lifecycle.js";
export { privateValuesIn, SqlitePluginPrivateStorage, PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL } from "./private-storage.js";
export type { PluginPrivateStorageDatabase } from "./private-storage.js";
export { SqlitePluginRuntimeRepository, readInstalledManifest, readPluginRuntimeRecord, readPluginRuntimeRecords, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL } from "./repository.js";
export {
  PermissionConsentLedger, PLUGIN_CONSENT_CAPABILITY_PREFIX, pluginConsentCapability, pluginConsentsFromGrant,
} from "./consent-ledger.js";
export type { PermissionConsentBackend, PluginConsentEntry, PluginConsentLedger } from "./consent-ledger.js";
export { assertConsentsDeclared, consentStands, consentSubject, declarationsNeedingConsent, preinstallConsents } from "./consent-ledger.js";
export type { PluginRuntimeDatabase } from "./repository.js";
export { PLUGIN_STATEMENT_SQLITE_VERSION, assertPluginHomeSchema, inspectPluginHomeSchema, pluginProjectDatabaseErrors, type PluginProjectDatabaseRecord, type PluginProjectSchemaInspector, type PluginSchemaObject, type PluginSchemaShape } from "./repository.js";

export { assertPluginActionCurrent, assertPluginReadCurrent, awaitPluginEffect, currentTurn, advanceReadCheckGeneration, currentReadCheckGeneration, assertCapturedPluginActionCurrent, inPluginInstance, markPluginActionChecked, pluginActionBeforeEffect, reservePluginInvocationPlace, currentPluginAction, currentPluginInvocation, insideOpenPluginCall, lastBegunPluginInvocation, pluginInvocationOpen, pluginInvocationReadOnly, ledBy, outsidePluginAction, runInPluginAction, withPluginPermissionChecks, assertPluginRoutePermissions, isActivePluginRouteControl } from "./action-scope.js";
export { abortPluginActivationCalls, currentPluginTextCall, onPluginActivationRevoked, pluginActivationOpen, pluginCallSignal } from "./action-scope.js";
export { workBehind } from "./action-scope.js";
export { enclosingPluginsOf, forModelOf } from "./install-rules.js";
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
export { assertContributionMatchesManifest, offeredManifest, validAvailabilityAsks, viewContributionId, type PluginStartNotice } from "./contribution.js";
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
export { SqlitePluginEventsRepository, PLUGIN_EVENTS_SCHEMA_SQL } from "./event-repository.js";
export type { PluginEventsDatabase } from "./event-repository.js";
export { PLUGIN_ROUTE_PREFIX, PluginRouteRouter, pluginRouteMatcher, routeRefusal } from "./routes.js";
export type { PluginRouteDispatchInput, PluginRouteMatch } from "./routes.js";
export { createPluginInputsClient, createPluginOutputsClient, portArtifactId } from "./services.js";
export type { PluginWiringServicesInput } from "./services.js";
export { PluginInputGraph } from "./wiring.js";
export type { PluginArtifactReaderPort, PluginInputFailure, PluginWiringPeers } from "./wiring.js";
export { SqlitePluginWiringRepository, PLUGIN_WIRING_SCHEMA_SQL } from "./wiring-repository.js";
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
/** A plugin's installation id in a Home, derived from its Manifest: the per-partition assembly gives each instance this id's files. */
export { installIdentity } from "./runtime-rules.js";
export { createPluginMaterialsClient, type PluginMaterialsPort, type PluginMaterialsDispatch, type PluginMaterialsGate, type PluginOriginalFileKey, type PluginAttachmentOwner } from "./materials-service.js";
export { assertSourceAccountMethod, createPluginConnectionsClient, createSourceAccountClient, type SourceAccountPort, type PluginConnectionsPort, type PluginConnectionDispatch, type PluginConnectionTarget, type PluginConnectionsGate } from "./connections-service.js";
export { createPluginSourcePullClient, createPluginConnectorSourceClient, type AttachmentReceiver, type PluginConnectorPort, type PluginSourcePullPort, type PluginSourcePullRun, type PluginSourcePullGate } from "./source-pull-connector.js";

/** Without explicit grants, an install holds all declared permissions. A replay of the same content keeps the current grants. */
export interface PluginInstallInput extends Omit<Parameters<PluginRuntimeApi["install"]>[0], "trial"> {
  /** The person's consents to the declarations of the Manifest that ask for them (a default wiring, a default input group). */
  consents?: readonly PluginConsentGrant[];
}

export class PluginRuntime implements PluginRuntimeApi {
  private readonly executor: PluginExecutor;
  private readonly state: RuntimeState;

  constructor(
    repository: PluginRuntimeRepository = new MemoryPluginRuntimeRepository(),
    executor: PluginExecutor = new NativePluginExecutor(),
    options: RuntimeOptions,
  ) {
    if (!options?.owners) throw pluginErrors.state_invalid("Missing ownership information for bundled plugins", { key: "common.error.invalid" });
    this.executor = executor;
    const contexts: RuntimeState["contexts"] = new Map();
    this.state = {
      repository: lifecycleGuarded(repository, options.installationChanged),
      executor: this.executor,
      options,
      definitions: new Map(),
      contributions: createOfferedContributions(installId => contexts.get(installId)?.context),
      contexts,
      locks: createKeyedQueue(),
      starting: new Map(),
      actionDisposers: new Map(),
      startedAt: options.hostStartedAt ?? (options.now?.() ?? new Date()).toISOString(),
      register: given => this.register(given),
      capturePermission: (installId, permission) => this.capturePermission(installId, permission),
      redeem: (definition, record, contribution, executorActorId, onCleanup) => this.redeem(definition, record, contribution, executorActorId, onCleanup),
    };
  }

  private redeem(definition: PluginDefinition, record: PluginInstanceRecord, contribution: PluginContribution, executorActorId?: string, onCleanup?: () => void): Promise<void> {
    return redeemContribution(this.state, definition, record, contribution, executorActorId, onCleanup);
  }

  /** Capture the original activation, grants and optional upper bound; used by owners and route admission. */
  capturePermission(installId: string, permission: string): () => void {
    const s = this.state, record = s.repository.get(installId);
    if (!record || !runtimePermits(s, record, permission) || !["installed", "starting", "running"].includes(record.state)) throw missingGrant(permission);
    requireDefinition(s.definitions, record);
    const activation = s.contexts.get(installId), check = activation?.capturePermission(permission);
    const current = () => {
      const now = s.repository.get(installId);
      if (!now || now.installation_generation !== record.installation_generation || now.plugin_id !== record.plugin_id || now.package_digest !== record.package_digest
        || !runtimePermits(s, now, permission) || !["installed", "starting", "running"].includes(now.state)
        || activation && s.contexts.get(installId) !== activation) throw missingGrant(permission);
      check?.();
    };
    check?.(); return current;
  }

  register(given: PluginDefinition): void {
    const definition = platformDefinition(given); validateManifest(definition.manifest);
    const key = definitionKey(definition), current = this.state.definitions.get(key);
    if (current && definitionOrigin(current) !== definitionOrigin(definition)) throw pluginErrors.definition_conflict("The same plugin content cannot register two implementations", { key: "common.error.invalid" });
    this.state.definitions.set(key, definition);
  }

  install(given: PluginInstallInput): PluginLifecycleReceipt {
    const s = this.state, input = { ...given, definition: platformDefinition(given.definition) };
    const existing = s.repository.get(input.definition.manifest.plugin_uuid);
    assertInstallIdentity(input, s.options.owners, s.options.inProcess, s.options.releaseIds, existing?.package_digest);
    assertOwnedNames(input.definition.manifest, s.options.owners);
    const receipt = installPluginRecord(s, input, existing);
    recordInstallConsents(s.options.consents, receipt.install, "user", input.consents ?? [], runtimeNow(s));
    return receipt;
  }

  /**
   * Installs the package the release's list names for its UUID, or moves an installation of it onto that package (129-6 ②): refused for
   * any other definition (S-34, S-75). An uninstalled installation stays uninstalled, and a non-release installation is never replaced.
   */
  installPreinstalled(given: PluginDefinition): PluginLifecycleReceipt {
    return installPreinstalledRecord(this.state, given);
  }

  /** Explicit, user-confirmed content replacement for the same plugin UUID (Decision 70 / SLIM-14). */
  upgrade(given: Parameters<PluginRuntimeApi["upgrade"]>[0]): Promise<PluginLifecycleReceipt> {
    return upgradePluginRecord(this.state, given);
  }

  endTrial(...[installId, expected, assertCurrent]: Parameters<PluginRuntimeApi["endTrial"]>): Promise<PluginInstanceRecord> {
    return endPluginTrial(this.state, installId, expected, assertCurrent);
  }

  forgetEarlier(...[installId, expected, what, assertCurrent]: Parameters<PluginRuntimeApi["forgetEarlier"]>): Promise<PluginInstanceRecord> {
    return forgetEarlierPlugin(this.state, installId, expected, what, assertCurrent);
  }

  holds(installId: string, permission: string): boolean {
    const record = this.state.repository.get(installId);
    return record !== null && ["installed", "starting", "running"].includes(record.state) && runtimePermits(this.state, record, permission);
  }

  start(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
    control?.assertCurrent?.();
    if (control?.beforeEffect) {
      return Promise.resolve(control.beforeEffect()).then(() => {
        control.assertCurrent?.();
        return joinOrStartPlugin(this.state, installId, control);
      });
    }
    return joinOrStartPlugin(this.state, installId, control);
  }

  /** A user stop disables; Host shutdown retains an enabled install in the startable installed state. */
  stop(installId: string, options: { preserve_enabled?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    revokeRuntimeContext(this.state, installId, true); // Withdraw authority now; retain the context for the queued cleanup hook.
    return this.state.locks.run(installId, () => stopPluginOnce(this.state, installId, options.preserve_enabled === true));
  }

  reportCrash(installId: string, errorCode = "plugin.process_crashed"): Promise<PluginLifecycleReceipt> {
    const activation = this.state.contexts.get(installId);
    return this.state.locks.run(installId, () => {
      // A failure queued behind a replacement belongs to the instance that reported it.
      if (activation && this.state.contexts.get(installId) !== activation) throw pluginErrors.state_invalid("Plugin activation changed", { key: "workbench.plugin-runtime.error.installation-changed" });
      return reportPluginCrashOnce(this.state, installId, errorCode);
    });
  }

  recover(installId: string, options: { release_quarantine?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    return this.state.locks.run(installId, () => recoverPluginOnce(this.state, installId, options.release_quarantine === true));
  }

  /** See `UninstallOptions` (BL-915). */
  uninstall(installId: string, options: UninstallOptions = {}): Promise<PluginLifecycleReceipt> {
    return this.state.locks.run(installId, () => uninstallPluginOnce(this.state, installId, options));
  }

  /** Take back an install that did not finish (`installed`): restores `earlier` whole or marks uninstalled with nothing kept. See `abandonRefusal`. */
  abandonInstall(installed: PluginInstanceRecord, earlier?: PluginInstanceRecord): Promise<PluginLifecycleReceipt> {
    return abandonPluginInstall(this.state, installed, earlier);
  }

  get(installId: string): PluginInstanceRecord { return requireInstall(this.state.repository, installId); }
  list(): PluginInstanceRecord[] { return this.state.repository.list(); }
  contribution(installId: string, source?: (source: PluginContributionSource) => void): PluginContribution | null {
    return this.state.contributions.get(installId, source) ?? null;
  }
}

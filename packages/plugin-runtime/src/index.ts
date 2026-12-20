import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
export { definitionOrigin, isFrozenRegisteredManifest, platformDefinition, freezeCatalogManifest } from "./platform-definitions.js";
import { lifecycleGuarded, type LifecycleGuardedRepository } from "./lifecycle-machine.js";
import { assertContributionMatchesManifest, offeredManifest, undeliveredStateMachines, type PluginStartNotice } from "./contribution.js";
import { definitionOrigin, platformDefinition } from "./platform-definitions.js";
import { pluginManifestDigest } from "./identity.js";
import { UNINSTALL_PENDING, pendingOwnerFiles, uninstallRefusal, type UninstallOptions, abandonRefusal, assertPresentationAdmitted, installationGrants, normalizeGrants, prepareInstallationData, preinstalledReplacement, assertStartable, replacementRecord, withPackageSource, withoutPendingConsents, holdsInstalledEdition, type PresentationAdmission } from "./install-rules.js";
import { resolveActionProviderId, assertInstallIdentity, assertOwnedNames, assertStartIdentity, isIdentityFailure, isListedDefinition, type InProcessAdmission, type PluginOwners, type ReleasePackages } from "./install-identity.js";
import { preinstallConsents } from "./consent-rules.js";
import { InstallLocks } from "./install-locks.js";
import { recordInstallConsents, type PluginConsentLedger } from "./consent-ledger.js";
import { pluginActionProvider, type PluginRuntimeActions } from "./action-provider.js";
export { registerPluginOffHere } from "./action-provider.js";
export { copyPluginRefusalOrigin, isOwnedRefusal, isPluginRaised, platformClient, platformRefusal, pluginRaised, pluginRefusalDoor, refusalFromAvailability, refusingActivation } from "./plugin-refusal-door.js";
import { outsidePluginAction } from "./action-scope.js";
import { OfferedContributions } from "./offered-contributions.js";
import { MemoryPluginRuntimeRepository } from "./memory-repository.js";
import { NativePluginExecutor } from "./native-executor.js";
import { assertRecoverableState, cloneRecord, definitionKey, installedContent, installIdentity, normalizeErrorCode, requireDefinition, requireInstall, runtimeFailureCodes, safeErrorCode, safeVersionDetails, sameStrings, selectedEntrypoint, startedInstall, startRefusal, validateManifest } from "./runtime-rules.js";
import { captureStartControl, createActivationContext, missingGrant, releaseUnrecorded, stopActivation, type PluginServicePermits } from "./activation-context.js";
export type { PluginServicePermits, PluginServiceUse } from "./activation-context.js";
export { pluginHoldsNow, requirePluginReadGrant } from "./activation-context.js";
import type { PluginContributionSource } from "./lifecycle.js";

export * from "./public-api.js";
/** A plugin's installation id in a Home, derived from its Manifest: the per-partition assembly gives each instance this id's files. */
export { installIdentity } from "./runtime-rules.js";
export { holdsInstalledEdition, UNINSTALL_PENDING, type UninstallOptions } from "./install-rules.js";

import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type {
  PluginContribution,
  PluginDefinition,
  PluginDeployment,
  PluginExecutor,
  PluginInstallationCleanup,
  PluginInstanceRecord,
  PluginLifecycleReceipt,
  PluginManifest,
  PluginRuntimeApi,
  PluginRuntimeRepository,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";

/** What an install is called with. */
export interface PluginInstallInput {
  definition: PluginDefinition;
  deployment: PluginDeployment;
  /** Install means grant: left out, the install holds every permission the Manifest declares (an existing install of the same content replays what it holds). */
  grants?: string[];
  retain_private_data?: boolean;
  /** The person's consents to the declarations of the Manifest that ask for them (a default wiring, a default input group). */
  consents?: readonly PluginConsentGrant[];
}

export class PluginRuntime implements PluginRuntimeApi {
  private readonly definitions = new Map<string, PluginDefinition>();
  private readonly contributions = new OfferedContributions(installId => this.contexts.get(installId)?.context);
  private readonly contexts = new Map<string, ReturnType<typeof createActivationContext>>();
  private readonly locks = new InstallLocks();
  /** Concurrent `start` calls share one attempt with caller-verified authority and ref-counted cancellation. */
  private readonly starting = new Map<string, {
    readonly promise: Promise<PluginLifecycleReceipt>;
    readonly waiters: Set<{ readonly control?: Parameters<PluginRuntimeApi["start"]>[1]; failed?: boolean; error?: unknown }>;
  }>();
  private readonly actionDisposers = new Map<string, () => void>(); private readonly startedAt: string;

  /** Guarded: every lifecycle state this Runtime writes is a declared step of `PLUGIN_LIFECYCLE_MACHINE`. */
  private readonly repository: LifecycleGuardedRepository;

  constructor(
    repository: PluginRuntimeRepository = new MemoryPluginRuntimeRepository(),
    private readonly executor: PluginExecutor = new NativePluginExecutor(),
    private readonly options: { now?: () => Date; hostStartedAt?: string; maxRecoveryAttempts?: number; assertPresentation?: PresentationAdmission; 
      /** Where consents are recorded (the Home's ledger). Without one a Runtime records none, so nothing it installs has any consent in effect. */
      consents?: PluginConsentLedger;
      /** What the Host's build owns (`PluginOwners`): the platform's ids and the release's list of preinstalled packages; required even for a Host shipping no plugins (S-75). `inProcess`: the definitions its own code lets run in the process, exactly these objects (BL-588, S-75 ⑥); none given, nothing is checked (a test's bare Runtime; a gate has every production construction name it). */
      owners: PluginOwners; inProcess?: InProcessAdmission;
      /** The packages the release carries in its bundled folder: their UUIDs install only as that folder's package (P-13). None given, none. */
      releaseIds?: ReleasePackages;
      /** Told what a start let through but the Host may want on record (D-07); it records and never throws, and nothing waits on it. */
      notice?: (notice: PluginStartNotice) => void;
      installationChanged?: () => void;
      /** The Host's permission service for the platform services a plugin uses (batch 113 P3). None given (a test's bare Runtime), the installation's grants answer. */
      servicePermits?: PluginServicePermits;
      /** Register the activation's services before publishing it. A refusal fails this start. */
      registerIntegrations?: (definition: PluginDefinition, activation: PluginStartContext) => void;
      actions?: PluginRuntimeActions },
  ) {
    if (!options?.owners) throw pluginErrors.state_invalid("Missing ownership information for bundled plugins", { key: "common.error.invalid" });
    this.repository = lifecycleGuarded(repository, options.installationChanged);
    this.startedAt = options.hostStartedAt ?? (options.now?.() ?? new Date()).toISOString();
  }

  /** Capture the original activation, grants and optional upper bound; used by owners and route admission. */
  capturePermission(installId: string, permission: string): () => void {
    const record = this.repository.get(installId);
    if (!record || !this.permits(record, permission) || !["installed", "starting", "running"].includes(record.state)) throw missingGrant(permission);
    requireDefinition(this.definitions, record);
    const activation = this.contexts.get(installId), check = activation?.capturePermission(permission);
    const current = () => {
      const now = this.repository.get(installId);
      if (!now || now.installation_generation !== record.installation_generation || now.plugin_id !== record.plugin_id || now.package_digest !== record.package_digest
        || !this.permits(now, permission) || !["installed", "starting", "running"].includes(now.state)
        || activation && this.contexts.get(installId) !== activation) throw missingGrant(permission);
      check?.();
    };
    check?.(); return current;
  }

  private permits(record: PluginInstanceRecord, permission: string): boolean {
    return this.options.servicePermits ? this.options.servicePermits(record, permission) : record.grants.includes(permission);
  }

  register(given: PluginDefinition): void {
    const definition = platformDefinition(given); validateManifest(definition.manifest);
    const key = definitionKey(definition);
    const current = this.definitions.get(key);
    if (current && definitionOrigin(current) !== definitionOrigin(definition)) throw pluginErrors.definition_conflict("The same plugin content cannot register two implementations", { key: "common.error.invalid" });
    this.definitions.set(key, definition);
  }

  /** Only an installation that claimed its UUID directory can discard it (S-64). */
  private installationCleanup(record: PluginInstanceRecord): PluginInstallationCleanup {
    return { owner_files: record.holds_owner_files === true };
  }

  /** `record` as the owner of the folder named for its UUID when `manifest` declares owner files. */
  private claimingOwnerFiles(record: PluginInstanceRecord, manifest: PluginManifest): PluginInstanceRecord {
    return manifest.owner_files !== undefined && record.holds_owner_files !== true ? { ...record, holds_owner_files: true } : record;
  }

  install(given: PluginInstallInput): PluginLifecycleReceipt {
    const input = { ...given, definition: platformDefinition(given.definition) };
    const existing = this.repository.get(input.definition.manifest.plugin_uuid);
    assertInstallIdentity(input, this.options.owners, this.options.inProcess, this.options.releaseIds, existing?.package_digest);
    assertOwnedNames(input.definition.manifest, this.options.owners);
    const receipt = this.installRecord(input, existing);
    recordInstallConsents(this.options.consents, receipt.install, "user", input.consents ?? [], this.now());
    return receipt;
  }

  /**
   * Installs the package the release's list names for its UUID, or moves an installation of it onto that package (129-6 ②): refused for
   * any other definition (S-34, S-75). A first install holds every permission its Manifest declares and the consents installing the
   * application gives (`preinstallConsents`, recorded as `host_build`; one revoked is never given again). A replacement is the same
   * installation (`preinstalledReplacement`): its id, generation, install time, state and kept-data choice stay, its grants become what
   * the new Manifest declares. An uninstalled installation stays uninstalled (only the person installs it again), and an installation no
   * release's list made (no `package_source: "release"`) is someone else's package, never replaced (S-75). Nothing starts.
   */
  installPreinstalled(given: PluginDefinition): PluginLifecycleReceipt {
    const definition = platformDefinition(given), manifest = definition.manifest;
    if (!isListedDefinition(this.options.owners, definition)) {
      throw pluginErrors.id_namespace_conflict(`Not the release's own package of plugin ${manifest.plugin_uuid}`, { key: "workbench.plugin-runtime.error.already-included" });
    }
    validateManifest(manifest);
    assertInstallIdentity({ definition }, this.options.owners, this.options.inProcess, this.options.releaseIds);
    assertOwnedNames(manifest, this.options.owners);
    const installId = installIdentity(manifest), current = this.repository.get(installId);
    if (current?.state === "uninstalled") throw pluginErrors.state_invalid("A preinstalled plugin the person uninstalled stays uninstalled", { key: "workbench.plugin-runtime.error.not-installed" });
    if (current && current.package_source !== "release") {
      throw pluginErrors.id_namespace_conflict(`Plugin ${manifest.plugin_uuid} is another package's installation; the release never replaces it`, { key: "workbench.plugin-runtime.error.already-included" });
    }
    if (current && current.execution !== "sandbox") throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
    const digest = pluginManifestDigest(manifest), now = this.now();
    const defaults = preinstallConsents(manifest, id => this.options.owners.preinstalled.has(id));
    if (current && current.package_digest === definition.package_digest && current.manifest_digest === digest) {
      this.register(definition);
      return this.receipt("install", this.finishPreinstall(current, defaults, now), true);
    }
    assertPresentationAdmitted(manifest, this.options.assertPresentation);
    this.register(definition);
    const record: PluginInstanceRecord = this.claimingOwnerFiles(current
      ? preinstalledReplacement(current, manifest, definition.package_digest!, selectedEntrypoint(manifest, current.deployment), now)
      : {
          install_id: installId, installation_generation: randomUUID(), plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher?.publisher_id ?? "",
          package_digest: definition.package_digest!, manifest_digest: digest, deployment: "local", selected_entrypoint: selectedEntrypoint(manifest, "local"),
          grants: installationGrants(manifest), execution: "sandbox", state: "installed", recovery_count: 0, last_error_code: null,
          installed_at: now, updated_at: now, uninstalled_at: null, retain_private_data: true, package_source: "release",
        }, manifest);
    if (this.options.consents && defaults.length) record.pending_preinstall_consents = defaults;
    this.repository.saveFrom(current, record, manifest);
    return this.receipt("install", this.finishPreinstall(record, defaults, now), false);
  }

  // A crash between the two stores leaves the outstanding declarations on this installation. Never infer consent from an empty ledger.
  private finishPreinstall(record: PluginInstanceRecord, defaults: readonly PluginConsentGrant[], now: string): PluginInstanceRecord {
    const pending = record.pending_preinstall_consents;
    if (!this.options.consents || !pending) return record;
    const grants = defaults.filter(grant => pending.some(item => item.kind === grant.kind && item.subject === grant.subject));
    recordInstallConsents(this.options.consents, record, "host_build", grants, now);
    const latest = this.repository.get(record.install_id);
    if (!latest || latest.package_source !== "release" || !holdsInstalledEdition(latest, record)) {
      throw pluginErrors.install_replaced("Preinstallation changed during consent recording", { key: "workbench.plugin-runtime.error.installation-changed" });
    }
    const settled = withoutPendingConsents(latest);
    this.repository.saveFrom(latest, settled);
    return settled;
  }

  private installRecord(input: PluginInstallInput, readCurrent?: PluginInstanceRecord | null): PluginLifecycleReceipt {
    const manifest = input.definition.manifest;
    validateManifest(manifest);
    const installId = installIdentity(manifest);
    const entrypoint = selectedEntrypoint(manifest, input.deployment);
    const current = readCurrent !== undefined && installId === manifest.plugin_uuid ? readCurrent : this.repository.get(installId);
    if (current?.state === "uninstalled" && (current.last_error_code === UNINSTALL_PENDING || pendingOwnerFiles(current))) {
      throw pluginErrors.uninstall_cleanup_pending("Previous uninstall cleanup is pending", { key: "workbench.plugin-runtime.error.uninstall-pending" });
    }
    if (current?.state === "uninstalled" && this.locks.busy(installId)) throw pluginErrors.state_invalid("Cannot install while uninstall is in progress", { key: "workbench.plugin-runtime.error.uninstall-busy" });

    // C-12/S-75 ⑥: the execution boundary of an installation never changes, whatever its content.
    if (current && current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
    const digest = pluginManifestDigest(manifest);
    assertPresentationAdmitted(manifest, this.options.assertPresentation, { retained: current });
    // Decision 70: one installation per UUID and no version numbers. The same content (the package's digest, or the Manifest's when there
    // is no package) is the same installation; other content is a replacement the person confirms (`upgrade`), never a silent install.
    if (current && current.state !== "uninstalled" && installedContent(current) !== (input.definition.package_digest ?? digest)) {
      throw pluginErrors.upgrade_required("Changed plugin content requires replacement approval", { key: "workbench.plugin-runtime.error.confirm-replacement" });
    }
    const grants = installationGrants(manifest, input.grants);
    prepareInstallationData(this.executor, current, record => this.installationCleanup(record));
    this.register(input.definition);
    if (current && current.state !== "uninstalled") {
      if (current.deployment === input.deployment && sameStrings(current.grants, grants)) {
        const claimed = this.claimingOwnerFiles(current, manifest);
        this.repository.saveFrom(current, claimed, manifest);
        return this.receipt("install", claimed, true);
      }
      throw pluginErrors.state_invalid("Reinstall cannot change deployment or grants", { key: "common.error.invalid" });
    }
    const now = this.now();
    const record: PluginInstanceRecord = {
      install_id: installId,
      installation_generation: randomUUID(),
      plugin_id: manifest.plugin_uuid,
      publisher_id: manifest.publisher?.publisher_id ?? "",
      ...(input.definition.package_digest ? { package_digest: input.definition.package_digest } : {}),
      manifest_digest: digest,
      deployment: input.deployment,
      selected_entrypoint: entrypoint,
      grants,
      execution: input.definition.execution ?? "host",
      state: "installed",
      recovery_count: 0,
      last_error_code: null,
      installed_at: now,
      updated_at: now,
      uninstalled_at: null,
      retain_private_data: input.retain_private_data ?? current?.retain_private_data ?? true,
      // The folder stays this installation's through a reinstall over the data it kept; one that follows an uninstall that kept nothing owns
      // it again only by declaring owner files.
      ...manifest.owner_files !== undefined || (current?.state === "uninstalled" && current.retain_private_data && current.holds_owner_files === true)
        ? { holds_owner_files: true } : {},
      ...isListedDefinition(this.options.owners, input.definition) ? { package_source: "release" as const } : {},
    };
    this.repository.saveFrom(current, record, manifest);
    return this.receipt("install", record, false);
  }

  /**
   * Explicit, user-confirmed content replacement for the same plugin UUID (Decision 70 / SLIM-14).
   * No version numbers, no automatic rollback engine, and no private-data snapshot/restore.
   */
  async upgrade(given: Parameters<PluginRuntimeApi["upgrade"]>[0]): Promise<PluginLifecycleReceipt> {
    const input = { ...given, definition: platformDefinition(given.definition) };
    return this.locks.run(input.install_id, async () => {
      input.assertCurrent?.();
      const target = input.definition.manifest;
      validateManifest(target);
      const current = requireInstall(this.repository, input.install_id);
      if (current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
      if (current.state === "uninstalled" || current.state === "quarantined") {
        throw pluginErrors.state_invalid(`Cannot upgrade a plugin in state ${current.state}`, current.state === "quarantined"
          ? { key: "workbench.plugin-runtime.error.upgrade-blocked" } : { key: "workbench.plugin-runtime.error.not-installed" });
      }
      if (current.plugin_id !== target.plugin_uuid) {
        throw pluginErrors.definition_conflict("Upgrade target UUID does not match the installed plugin", { key: "common.error.invalid" });
      }
      assertStartIdentity(input.definition, this.options.owners, this.options.inProcess, this.options.releaseIds, current.package_digest ? input.definition.package_digest : undefined);
      assertPresentationAdmitted(target, this.options.assertPresentation);
      const ceiling = input.definition.manifest, declaredPermissions = new Set(ceiling.permissions.map(permission => permission.permission));
      if (input.grants !== undefined && current.grants.some(permission => declaredPermissions.has(permission) && !input.grants!.includes(permission))) {
        throw pluginErrors.grant_denied("Upgrade would drop existing grants", { key: "workbench.plugin-runtime.error.upgrade-permissions" });
      }
      const targetGrants = normalizeGrants(ceiling, input.grants ?? [...declaredPermissions]);
      const deployment = input.deployment ?? current.deployment;
      const entrypoint = selectedEntrypoint(target, deployment);

      const stopped = current.state === "running"
        ? (await this.stopOnce(input.install_id), requireInstall(this.repository, input.install_id))
        : current;
      input.assertCurrent?.();
      const upgraded = this.claimingOwnerFiles(withPackageSource({
        ...replacementRecord(stopped, target, { deployment, entrypoint, grants: targetGrants, disabled: current.state === "disabled", at: this.now() }),
        package_digest: input.definition.package_digest,
      }, isListedDefinition(this.options.owners, input.definition)), target);
      this.register(input.definition);
      this.repository.saveFrom(stopped, upgraded, target);
      const receipt = current.state === "disabled" ? this.receipt("start", upgraded, false)
        : await this.startOnce(input.install_id, { assertCurrent: input.assertCurrent });
      return { ...receipt, operation: "upgrade", replayed: false };
    });
  }

  holds(installId: string, permission: string): boolean {
    const record = this.repository.get(installId);
    return record !== null && ["installed", "starting", "running"].includes(record.state) && this.permits(record, permission);
  }

  start(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
    control?.assertCurrent?.();
    if (control?.beforeEffect) {
      return Promise.resolve(control.beforeEffect()).then(() => {
        control.assertCurrent?.();
        return this.joinOrStart(installId, control);
      });
    }
    return this.joinOrStart(installId, control);
  }

  private joinOrStart(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
    const waiter: { readonly control?: Parameters<PluginRuntimeApi["start"]>[1]; failed?: boolean; error?: unknown } = { control };
    let shared = this.starting.get(installId);
    if (!shared) {
      const waiters = new Set<typeof waiter>([waiter]);
      let entry: {
        readonly promise: Promise<PluginLifecycleReceipt>;
        readonly waiters: Set<typeof waiter>;
      } | undefined;
      // Drop this shared attempt as soon as all waiters fail, cleanup starts, or it settles so
      // newly arriving authorized callers wait on the install lock for a fresh clean start.
      const detach = () => {
        if (entry && this.starting.get(installId) === entry) this.starting.delete(installId);
      };
      const sharedControl: NonNullable<Parameters<PluginRuntimeApi["start"]>[1]> = {
        // A person waiting for this same start must hear a failure now.
        get openingPartition() { return [...waiters].every(waiter => waiter.control?.openingPartition); },
        assertCurrent: () => {
          let lastError: unknown;
          let hadError = false;
          for (const current of [...waiters]) {
            try { current.control?.assertCurrent?.(); }
            catch (error) { current.failed = true; current.error = error; waiters.delete(current); lastError = error; hadError = true; }
          }
          if (waiters.size === 0 && hadError) {
            detach();
            throw lastError;
          }
        },
        beforeEffect: async () => {
          let lastError: unknown;
          let hadError = false;
          for (const current of [...waiters]) {
            try {
              if (current.control?.beforeEffect) await current.control.beforeEffect();
              current.control?.assertCurrent?.();
            } catch (error) {
              current.failed = true;
              current.error = error;
              waiters.delete(current);
              lastError = error;
              hadError = true;
            }
          }
          if (waiters.size === 0 && hadError) {
            detach();
            throw lastError;
          }
        },
      };
      const attempt = this.locks.run(installId, async () => {
        try {
          return await this.startOnce(installId, sharedControl, detach);
        } finally {
          detach();
        }
      });
      entry = shared = { promise: attempt, waiters };
      this.starting.set(installId, shared);
      // Drop the shared attempt before callers resume, so a start that follows
      // `await start()` is a new call and can report an honest replay.
      void attempt.then(detach, detach);
    } else {
      shared.waiters.add(waiter);
    }
    return shared.promise.then(
      receipt => {
        shared!.waiters.delete(waiter);
        if (waiter.failed) throw waiter.error;
        return receipt;
      },
      error => {
        shared!.waiters.delete(waiter);
        if (waiter.failed) throw waiter.error;
        throw error;
      },
    );
  }

  /** A user stop disables, also a crashed or never-started install, whose crash stays on the record; Host shutdown retains an enabled install in the startable installed state. */
  stop(installId: string, options: { preserve_enabled?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    this.revokeContext(installId, true); // Withdraw authority now; retain the context for the queued cleanup hook.
    return this.locks.run(installId, () => this.stopOnce(installId, options.preserve_enabled === true));
  }

  reportCrash(installId: string, errorCode = "plugin.process_crashed"): Promise<PluginLifecycleReceipt> {
    const activation = this.contexts.get(installId);
    return this.locks.run(installId, () => {
      // A failure queued behind a replacement belongs to the instance that reported it.
      if (activation && this.contexts.get(installId) !== activation) throw pluginErrors.state_invalid("Plugin activation changed", { key: "workbench.plugin-runtime.error.installation-changed" });
      return this.reportCrashOnce(installId, errorCode);
    });
  }

  recover(installId: string, options: { release_quarantine?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    return this.locks.run(installId, () => this.recoverOnce(installId, options.release_quarantine === true));
  }

  /** Recheck identity even for a live replay. Cold running rows activate again; crashed/quarantined rows require recover. */
  private async startOnce(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1], onCleanup?: () => void): Promise<PluginLifecycleReceipt> {
    const { assertCurrent, beforeEffect } = captureStartControl(control) ?? {};
    if (beforeEffect) await beforeEffect();
    assertCurrent?.();
    const current = requireInstall(this.repository, installId);
    if (current.state !== "installed" && current.state !== "disabled" && current.state !== "running") {
      const key = current.state === "crashed" ? "workbench.project-plugin-stages.start-failed"
        : current.state === "quarantined" ? "workbench.project-plugin-stages.quarantined"
        : current.state === "uninstalled" ? "workbench.plugin-runtime.error.not-installed" : "common.error.invalid";
      throw pluginErrors.state_invalid(`Cannot start a plugin in state ${current.state}`, { key });
    }
    const definition = requireDefinition(this.definitions, current);
    assertStartable(definition.manifest, current);
    assertPresentationAdmitted(definition.manifest, this.options.assertPresentation, { retained: current });
    let startedContext: PluginStartContext | null = null;
    try {
      assertStartIdentity(definition, this.options.owners, this.options.inProcess, this.options.releaseIds, current.package_digest);
      if (current.state === "running" && this.hasLiveInstance(installId)) return this.receipt("start", current, true);
      const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => this.executor.start(definition, this.activateContext(current, definition), control?.openingPartition));
      if (handle) {
        startedContext = this.liveContext(installId);
        if (this.contexts.get(installId)?.revoked() === true) {
          throw pluginErrors.state_invalid("Plugin disabled during startup", { key: "workbench.home-plugin-page.plugin-disabled" });
        }
        if (beforeEffect) await beforeEffect();
        assertCurrent?.();
        // Redemption owns cleanup if it rejects the contribution.
        startedContext = null;
        await this.redeem(definition, current, handle.contribution, handle.actor_id, onCleanup);
        startedContext = this.liveContext(installId);
        if (this.contexts.get(installId)?.revoked() === true) {
          throw pluginErrors.state_invalid("Plugin disabled during startup", { key: "workbench.home-plugin-page.plugin-disabled" });
        }
      }
      if (this.contexts.get(installId)?.revoked() === true) {
        throw pluginErrors.state_invalid("Plugin disabled during startup", { key: "workbench.home-plugin-page.plugin-disabled" });
      }
      if (beforeEffect) await beforeEffect();
      assertCurrent?.();
      const updated = startedInstall(current, this.now());
      this.publish(current, definition, updated, handle?.contribution);
      return this.receipt("start", updated, false);
    } catch (error) {
      // Detach before asynchronous cleanup so a caller arriving during stopActivation starts a fresh queued attempt.
      onCleanup?.();
      // A stop revokes the context first and waits for the lock: a start it interrupted is cancelled, not crashed.
      const cancelled = !isIdentityFailure(error) && this.contexts.get(installId)?.revoked() === true;
      this.revokeContext(installId);
      // Let the activation go before anything is written: a write that fails must not leave it running.
      await stopActivation(startedContext ? { context: startedContext, definition } : undefined, this.executor);
      if (cancelled) throw pluginErrors.state_invalid("Plugin disabled during startup", { key: "workbench.home-plugin-page.plugin-disabled" });
      if (beforeEffect) await beforeEffect();
      assertCurrent?.();
      const updated = {
        ...current,
        state: "crashed" as const,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.saveFrom(current, updated);
      throw startRefusal(error);
    }
  }

  private async stopOnce(installId: string, preserveEnabled = false): Promise<PluginLifecycleReceipt> {
    const current = this.repository.get(installId) ?? await releaseUnrecorded(this.contexts.get(installId), this.executor, () => this.revokeContext(installId));
    // A per-partition runtime shares Home's install record: if Home already disabled, uninstalled or replaced the installation (a
    // new generation reads as `installed` there) while this partition still holds a live instance, a shutdown stop must release the
    // live session without overwriting Home's durable state.
    const externallyClosed = preserveEnabled && (current.state === "disabled" || current.state === "uninstalled" || current.state === "installed") && this.hasLiveInstance(installId);
    if (current.state === "disabled" && !externallyClosed) return this.receipt("stop", current, true);
    // Nothing runs in a crashed or never-started install; the person's stop still switches it off. A shutdown stop (preserve_enabled)
    // of one is refused, since it would erase the crash or decide for the person, and so is any stop of a quarantine: only an explicit
    // release lifts that.
    const idle = current.state === "crashed" || current.state === "installed";
    if (current.state !== "running" && !(idle && !preserveEnabled) && !externallyClosed) {
      throw pluginErrors.state_invalid(`Cannot stop a plugin in state ${current.state}`, { key: "common.error.invalid" });
    }
    // Nothing in this process was activated. Do not grant a context just to stop it.
    if (!this.hasLiveInstance(installId)) {
      this.revokeContext(installId);
      const updated = {
        ...current,
        state: preserveEnabled ? "installed" as const : "disabled" as const,
        last_error_code: idle ? current.last_error_code : null,
        updated_at: this.now(),
      };
      this.repository.saveFrom(current, updated);
      return this.receipt("stop", updated, false);
    }
    // The instance stops with the definition it was started with: the record may already name another release another runtime moved to.
    const activation = this.contexts.get(installId);
    // Cleanup may await user code; withdraw the activation before yielding to it.
    this.revokeContext(installId);
    try {
      if (activation) await outsidePluginAction(() => this.executor.stop(activation.definition, activation.context));
    } catch (error) {
      this.contributions.delete(installId);
      if (externallyClosed) throw pluginErrors.executor_failed("Plugin stop failed", { key: "workbench.plugin-runtime.error.stop-failed" });
      const crashed = {
        ...current,
        state: "crashed" as const,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.saveFrom(current, crashed);
      throw pluginErrors.executor_failed("Plugin stop failed and was recorded as a crash", { key: "workbench.plugin-runtime.error.stop-failed" });
    }
    this.contributions.delete(installId);
    if (externallyClosed) return this.receipt("stop", current, false);
    const updated = {
      ...current,
      state: preserveEnabled ? "installed" as const : "disabled" as const,
      last_error_code: null,
      updated_at: this.now(),
    };
    this.repository.saveFrom(current, updated);
    return this.receipt("stop", updated, false);
  }

  private async reportCrashOnce(
    installId: string,
    errorCode: string,
  ): Promise<PluginLifecycleReceipt> {
    const current = requireInstall(this.repository, installId);
    if (current.state !== "running") {
      throw pluginErrors.state_invalid("Only a running plugin can report a crash", { key: "common.error.invalid" });
    }
    const activation = this.hasLiveInstance(installId) ? this.contexts.get(installId) : undefined;
    if (activation) {
      try {
        await outsidePluginAction(() => this.executor.stop(activation.definition, activation.context));
      } catch {
        // A crashed executor may already be unavailable; lifecycle state is still authoritative.
      }
    }
    this.revokeContext(installId);
    const updated = {
      ...current,
      state: "crashed" as const,
      last_error_code: normalizeErrorCode(errorCode),
      updated_at: this.now(),
    };
    this.repository.saveFrom(current, updated);
    return this.receipt("crash", updated, false);
  }

  private async recoverOnce(installId: string, releaseQuarantine = false): Promise<PluginLifecycleReceipt> {
    const current = requireInstall(this.repository, installId);
    assertRecoverableState(current, releaseQuarantine);
    const maxAttempts = this.options.maxRecoveryAttempts ?? 3;
    const definition = requireDefinition(this.definitions, current);
    assertPresentationAdmitted(definition.manifest, this.options.assertPresentation, { retained: current });
    assertStartable(definition.manifest, current);
    const recoveryCount = current.recovery_count + 1;
    let stage = current;
    let startedContext: PluginStartContext | null = null;
    try {
      assertStartIdentity(definition, this.options.owners, this.options.inProcess, this.options.releaseIds, current.package_digest);
      // Explicit release admits this attempt's start-time jobs; a failed start below restores quarantine.
      if (releaseQuarantine) {
        stage = { ...current, state: "crashed", updated_at: this.now() };
        this.repository.saveFrom(current, stage);
      }
      const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => this.executor.start(definition, this.activateContext(current, definition)));
      if (handle) {
        startedContext = this.liveContext(installId);
        if (this.contexts.get(installId)?.revoked() === true) {
          throw pluginErrors.state_invalid("Plugin disabled during recovery", { key: "workbench.home-plugin-page.plugin-disabled" });
        }
        await this.redeem(definition, current, handle.contribution, handle.actor_id);
        startedContext = this.liveContext(installId);
      }
      if (this.contexts.get(installId)?.revoked() === true) {
        throw pluginErrors.state_invalid("Plugin disabled during recovery", { key: "workbench.home-plugin-page.plugin-disabled" });
      }
      const updated = startedInstall(current, this.now(), 0);
      this.publish(stage, definition, updated, handle?.contribution);
      return this.receipt("recover", updated, false);
    } catch (error) {
      // Interrupted by a stop, the recovery is cancelled: no attempt is counted, and a release puts the quarantine back as it was.
      const cancelled = !isIdentityFailure(error) && this.contexts.get(installId)?.revoked() === true;
      this.revokeContext(installId);
      // Let the activation go before anything is written: a write that fails must not leave it running.
      await stopActivation(startedContext ? { context: startedContext, definition } : undefined, this.executor);
      if (cancelled && releaseQuarantine) this.repository.saveFrom(stage, { ...current, updated_at: this.now() });
      if (cancelled) throw pluginErrors.state_invalid("Plugin disabled during recovery", { key: "workbench.home-plugin-page.plugin-disabled" });
      const quarantined = !isIdentityFailure(error) && (releaseQuarantine || recoveryCount >= maxAttempts);
      const updated = {
        ...current,
        state: quarantined ? "quarantined" as const : "crashed" as const,
        recovery_count: isIdentityFailure(error) ? current.recovery_count : recoveryCount,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.saveFrom(stage, updated);
      if (isIdentityFailure(error)) throw error;
      const refusal = !quarantined && startedContext && error instanceof ActionError && Object.hasOwn(runtimeFailureCodes, error.code) ? error
        : quarantined ? pluginErrors.quarantined("Repeated recovery failures quarantined the plugin", { key: "workbench.project-plugin-stages.quarantined" }, safeVersionDetails(error))
        : pluginErrors.executor_failed("Plugin recovery failed", { key: "workbench.project-plugin-stages.start-failed" }, safeVersionDetails(error));
      throw refusal;
    }
  }

  /** See `UninstallOptions` (BL-915). */
  uninstall(installId: string, options: UninstallOptions = {}): Promise<PluginLifecycleReceipt> {
    return this.locks.run(installId, () => this.uninstallOnce(installId, options));
  }

  /** Take back an install that did not finish (`installed`): the row goes back to the uninstalled record it replaced (`earlier`), whole, or is marked uninstalled with nothing kept when there was none; its code stops. See `abandonRefusal`. */
  abandonInstall(installed: PluginInstanceRecord, earlier?: PluginInstanceRecord): Promise<PluginLifecycleReceipt> {
    return this.locks.run(installed.install_id, async () => {
      const refusal = abandonRefusal(requireInstall(this.repository, installed.install_id), installed, earlier);
      if (refusal) throw refusal;
      return this.uninstallOnce(installed.install_id, { retain_private_data: false }, earlier);
    });
  }

  private async uninstallOnce(installId: string, options: UninstallOptions, restore?: PluginInstanceRecord): Promise<PluginLifecycleReceipt> {
    const current = requireInstall(this.repository, installId), refusal = restore ? undefined : uninstallRefusal(current, options);
    if (refusal) throw refusal;
    options.assertCurrent?.();
    const host = !restore && options.cleanup !== undefined; // see `UninstallOptions`
    const pending = !restore && current.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING;
    const replayed = current.state === "uninstalled" && !pending && (!restore || restore.installation_generation === current.installation_generation);
    if (replayed && host && !pendingOwnerFiles(current)) return this.receipt("uninstall", current, true);
    if (current.state === "running" && this.hasLiveInstance(installId)) {
      const activation = this.contexts.get(installId);
      this.revokeContext(installId);
      try {
        if (activation) await outsidePluginAction(() => this.executor.stop(activation.definition, activation.context));
      } catch (error) {
        this.revokeContext(installId);
        this.repository.saveFrom(current, { ...current, state: "crashed", last_error_code: safeErrorCode(error), updated_at: this.now() });
        throw pluginErrors.executor_failed("Plugin stop failed during uninstall after permissions were revoked", { key: "workbench.plugin-runtime.error.uninstall-stop-failed" });
      }
    }
    this.revokeContext(installId);
    const at = this.now();
    // An install taken back hands the folder's ownership back with the row it replaced: the same installation may have written to it.
    const restored = restore && current.holds_owner_files === true ? { ...cloneRecord(restore), holds_owner_files: true } : restore && cloneRecord(restore);
    const updated = replayed || pending ? current : restored ? restored : {
      ...withoutPendingConsents(current),
      state: "uninstalled" as const,
      retain_private_data: options.retain_private_data ?? current.retain_private_data,
      last_error_code: host ? UNINSTALL_PENDING : null,
      updated_at: at,
      uninstalled_at: at,
    };
    if (!replayed && !pending) this.repository.saveFrom(current, updated);
    try {
      await this.executor.uninstalled?.(updated, this.installationCleanup(updated));
      if (!restore) { options.assertCurrent?.(); await options.cleanup?.(updated); }
    } finally {
      forgetUninstalledDefinitions(this.definitions, current);
    }
    // The folder is gone with the data the uninstall did not keep: the installation is no longer its owner (S-64).
    const released = !updated.retain_private_data && updated.holds_owner_files === true ? withoutOwnerFiles(updated) : updated;
    if (!host) {
      if (released !== updated) this.repository.saveFrom(updated, released);
      return this.receipt("uninstall", released, replayed);
    }
    const done = { ...released, last_error_code: null, updated_at: this.now() };
    this.repository.saveFrom(updated, done);
    return this.receipt("uninstall", done, false);
  }

  get(installId: string): PluginInstanceRecord {
    return requireInstall(this.repository, installId);
  }

  list(): PluginInstanceRecord[] {
    return this.repository.list();
  }

  contribution(installId: string, source?: (source: PluginContributionSource) => void): PluginContribution | null {
    return this.contributions.get(installId, source) ?? null;
  }

  /** A started Plugin must deliver exactly what its Manifest declared (a partial half: nothing beyond it), or it does not run. */
  private async redeem(
    definition: PluginDefinition,
    record: PluginInstanceRecord,
    contribution: PluginContribution,
    executorActorId?: string,
    onCleanup?: () => void,
  ): Promise<void> {
    try {
      assertContributionMatchesManifest(definition.manifest, contribution);
      const manifest = offeredManifest(definition.manifest, contribution);
      if ((manifest.actions?.length ?? 0) > 0 || (manifest.action_scenes?.length ?? 0) > 0) {
        const actions = this.options.actions, activation = this.liveContext(record.install_id);
        if (!actions || !activation) throw pluginErrors.contribution_unredeemed("Action registration requires a live activation and registry", { key: "common.error.invalid" });
        const ownerActorId = executorActorId ?? actions.actor_id ?? activation.actor_id;
        const registration = pluginActionProvider(manifest, contribution, activation,
          resolveActionProviderId(record), actions.project_id, { record: () => this.repository.get(record.install_id), live: () => this.contexts.has(record.install_id),
            checkGrant: permission => { this.capturePermission(record.install_id, permission); }, ownerActorId });
        this.actionDisposers.set(record.install_id, actions.registry.registerProvider(registration));
      }
      const machines = undeliveredStateMachines(definition.manifest, contribution);
      if (machines > 0) this.options.notice?.({ code: "plugin.state_machines_undelivered", plugin_id: record.plugin_id, install_id: record.install_id, machines });
    } catch (error) {
      onCleanup?.();
      const live = this.liveContext(record.install_id);
      try {
        if (live) await outsidePluginAction(() => this.executor.stop(definition, live));
      } catch {
        // The Plugin already failed its contract; lifecycle state stays authoritative.
      }
      if (error instanceof ActionError) {
        if (error.code === "plugin.contribution_unredeemed") throw error;
        throw pluginErrors.contribution_unredeemed(`Plugin registration failed (${error.code})`, { key: "common.error.invalid" });
      }
      throw error;
    }
  }

  /** No yield between admitting the services and making this start visible. */
  private publish(previous: PluginInstanceRecord | null, definition: PluginDefinition, record: PluginInstanceRecord, contribution?: PluginContribution): void {
    const activation = this.liveContext(record.install_id);
    if (activation) this.options.registerIntegrations?.(definition, activation);
    this.repository.saveFrom(previous, record, definition.manifest);
    if (contribution) this.contributions.set(record.install_id, contribution, definition.manifest);
  }

  private hasLiveInstance(installId: string): boolean {
    return this.contributions.has(installId) && this.contexts.has(installId);
  }

  private liveContext(installId: string): PluginStartContext | null {
    return this.contexts.get(installId)?.context ?? null;
  }

  private revokeContext(installId: string, retainForCleanup = false): void {
    this.actionDisposers.get(installId)?.();
    this.actionDisposers.delete(installId);
    this.contexts.get(installId)?.revoke();
    // Kept for a queued cleanup hook, the context and the contribution stay until it runs; otherwise both go now.
    if (!retainForCleanup) { this.contexts.delete(installId); this.contributions.delete(installId); }
  }

  private activateContext(record: PluginInstanceRecord, definition: PluginDefinition): PluginStartContext {
    this.revokeContext(record.install_id);
    const activation = createActivationContext(record, definition, resolveActionProviderId(record), this.startedAt, this.options.servicePermits);
    this.contexts.set(record.install_id, activation);
    return activation.context;
  }

  private receipt(
    operation: PluginLifecycleReceipt["operation"],
    install: PluginInstanceRecord,
    replayed: boolean,
  ): PluginLifecycleReceipt {
    return {
      receipt_id: `plugin-receipt-${randomUUID()}`,
      operation,
      install: cloneRecord(install),
      at: this.now(),
      replayed,
    };
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }
}

/** `record` after the folder named for its UUID went with an uninstall or discard that kept nothing: it is no longer the folder's owner. */
function withoutOwnerFiles(record: PluginInstanceRecord): PluginInstanceRecord {
  const { holds_owner_files: _released, ...rest } = record;
  return rest;
}

function forgetUninstalledDefinitions(definitions: Map<string, PluginDefinition>, current: PluginInstanceRecord): void {
  // No implementation survives its installation. A later explicit reinstall may supply a new in-memory object.
  for (const [key, definition] of definitions) {
    if (definition.manifest.plugin_uuid === current.plugin_id ) definitions.delete(key);
  }
}

export { createPluginMaterialsClient, type PluginMaterialsPort, type PluginMaterialsDispatch, type PluginMaterialsGate, type PluginOriginalFileKey, type PluginAttachmentOwner } from "./materials-service.js";
export { assertSourceAccountMethod, createPluginConnectionsClient, createSourceAccountClient, type SourceAccountPort, type PluginConnectionsPort, type PluginConnectionDispatch, type PluginConnectionTarget, type PluginConnectionsGate } from "./connections-service.js";
export { createPluginSourcePullClient, createPluginConnectorSourceClient, type PluginConnectorPort, type PluginSourcePullPort, type PluginSourcePullRun, type PluginSourcePullGate } from "./source-pull-service.js";


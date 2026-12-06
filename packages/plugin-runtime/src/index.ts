import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { randomUUID } from "node:crypto";
import { comparePluginVersions } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
export { definitionOrigin, isFrozenRegisteredManifest, platformDefinition } from "./platform-definitions.js";
import { lifecycleGuarded } from "./lifecycle-machine.js";
import { assertContributionMatchesManifest, offeredManifest, undeliveredStateMachines, type PluginStartNotice } from "./contribution.js";
import { definitionOrigin, platformDefinition } from "./platform-definitions.js";
import { pluginManifestDigest } from "./identity.js";
import { UNINSTALL_PENDING, assertConsentCovers, uninstallRefusal, type UninstallOptions, abandonRefusal, assertMutable, assertPresentationAdmitted, followHostBuild, installationGrants, normalizeGrants, prepareInstallationData, recordToFollow, saveInstalled, assertDeclarationsFree, assertStartable, holdsInstalledEdition, versionChangeRecord, type DeclarationOwners, type PresentationAdmission } from "./install-rules.js";
import { resolveActionProviderId, assertInstallIdentity, assertOwnedNames, assertStartIdentity, isIdentityFailure, ownsDefinition, type InProcessAdmission, type PluginOwners, type ReleasePackages } from "./install-identity.js";
import { InstallLocks } from "./install-locks.js";
import { recordInstallConsents, type PluginConsentLedger } from "./consent-ledger.js";
import { pluginActionProvider, type PluginRuntimeActions } from "./action-provider.js";
export { registerPluginOffHere } from "./action-provider.js";
export { platformRefusal, refusingActivation } from "./plugin-refusal-door.js";
import { advanceReadCheckGeneration, outsidePluginAction } from "./action-scope.js";
import { OfferedContributions } from "./offered-contributions.js";
import { MemoryPluginRuntimeRepository } from "./memory-repository.js";
import { NativePluginExecutor } from "./native-executor.js";
import { assertRecoverableState, cloneRecord, declaresOnly, definitionKey, installIdentity, normalizeErrorCode, requireDefinition, requireInstall, runtimeFailureCodes, safeErrorCode, safeErrorMessage, sameStrings, selectedEntrypoint, startedInstall, validateManifest } from "./runtime-rules.js";
import { captureStartControl, createActivationContext, releaseRejectedActivation, releaseUnrecorded, type PluginServicePermits } from "./activation-context.js";
export type { PluginServicePermits, PluginServiceUse } from "./activation-context.js";
export { requirePluginReadGrant } from "./activation-context.js";
import { assertPluginUpgradeSteps } from "./plugin-upgrade-steps.js";
import { commitInstalledVersion, installedDatabaseChange, validateUpgradeFor, recordUpgradeActivationFailure } from "./plugin-database-version.js";
import type { PluginContributionSource } from "./lifecycle.js";

export * from "./public-api.js";
/** A plugin's installation id in a Home, derived from its Manifest: the per-partition assembly gives each instance this id's files. */
export { installIdentity } from "./runtime-rules.js";
export { keptDataRefusal, holdsInstalledEdition, UNINSTALL_PENDING, type DeclarationOwner, type DeclarationOwners, type UninstallOptions } from "./install-rules.js";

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
  /** Install means grant: left out, the install holds every permission the Manifest declares (an existing install at a compatible version replays what it holds). */
  grants?: string[];
  retain_private_data?: boolean;
  /** Consents to the declarations of the Manifest that ask for them (a default wiring, a default input group). An install of code the Host's build owns is recorded as agreeing to all of them by the Host. */
  consents?: readonly PluginConsentGrant[];
  /** The person agreed to drop the private data an uninstall kept, which this version cannot read; the Host deletes it. */
  discard_kept_data?: boolean;
}

export class PluginRuntime implements PluginRuntimeApi {
  private readonly definitions = new Map<string, PluginDefinition>();
  private readonly contributions = new OfferedContributions(installId => this.contexts.get(installId)?.context);
  private readonly contexts = new Map<string, ReturnType<typeof createActivationContext>>();
  private readonly locks = new InstallLocks();
  /** Concurrent `start` calls share one attempt and therefore one registration. */
  private readonly starting = new Map<string, Promise<PluginLifecycleReceipt>>();
  private readonly actionDisposers = new Map<string, () => void>(); private readonly startedAt: string;

  /** Guarded: every lifecycle state this Runtime writes is a declared step of `PLUGIN_LIFECYCLE_MACHINE`. */
  private readonly repository: PluginRuntimeRepository;

  constructor(
    repository: PluginRuntimeRepository = new MemoryPluginRuntimeRepository(),
    private readonly executor: PluginExecutor = new NativePluginExecutor(),
    private readonly options: { now?: () => Date; hostStartedAt?: string; maxRecoveryAttempts?: number; declarationOwners?: DeclarationOwners; assertPresentation?: PresentationAdmission; 
      /** Where consents are recorded (the Home's ledger). Without one a Runtime records none, so nothing it installs has any consent in effect. */
      consents?: PluginConsentLedger;
      /** What the Host's build owns (`PluginOwners`); required even for a Host shipping no plugins (S-75). `inProcess`: the definitions its own code lets run in the process without owning a shipped id, exactly these objects (BL-588, S-75 ⑥); none given, nothing is checked (a test's bare Runtime; a gate has every production construction name it). */
      owners: PluginOwners; scope?: "home" | "project"; inProcess?: InProcessAdmission;
      /** The packages the release carries in its bundled folder: their UUIDs install only as that folder's package (P-13). None given, none. */
      releaseIds?: ReleasePackages;
      /** Told what a start let through but the Host may want on record (D-07); it records and never throws, and nothing waits on it. */
      notice?: (notice: PluginStartNotice) => void;
      /** The Host's permission service for the platform services a plugin uses (batch 113 P3). None given (a test's bare Runtime), the installation's grants answer. */
      servicePermits?: PluginServicePermits;
      actions?: PluginRuntimeActions },
  ) {
    if (!options?.owners) throw pluginErrors.state_invalid("Runtime 需要宿主明确给出随构建发布的插件及其主人");
    this.repository = lifecycleGuarded(repository);
    this.startedAt = options.hostStartedAt ?? (options.now?.() ?? new Date()).toISOString();
  }

  /** Capture the original activation, grants and optional upper bound; used by owners and route admission. */
  capturePermission(installId: string, permission: string): () => void {
    const record = this.repository.get(installId);
    if (!record || !this.permits(record, permission) || !["installed", "starting", "running"].includes(record.state)) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`);
    requireDefinition(this.definitions, record);
    const activation = this.contexts.get(installId), check = activation?.capturePermission(permission);
    const current = () => {
      const now = this.repository.get(installId);
      if (!now || now.installation_generation !== record.installation_generation || now.plugin_id !== record.plugin_id || now.publisher_id !== record.publisher_id || now.publisher_signature !== record.publisher_signature
        || !this.permits(now, permission) || !["installed", "starting", "running"].includes(now.state)
        || activation && this.contexts.get(installId) !== activation) throw pluginErrors.grant_denied(`Plugin 没有 ${permission} grant`);
      check?.();
    };
    check?.(); return current;
  }

  private permits(record: PluginInstanceRecord, permission: string): boolean {
    return this.options.servicePermits ? this.options.servicePermits(record, permission) : record.grants.includes(permission);
  }

  /** Whether the Host's build owns this definition (`PluginOwners.owns`): its start list follows the build and agrees to its declarations. */
  owns(definition: PluginDefinition): boolean {
    return ownsDefinition(this.options.owners, definition);
  }

  register(given: PluginDefinition): void {
    const definition = platformDefinition(given); validateManifest(definition.manifest);
    const key = definitionKey(definition.manifest);
    const current = this.definitions.get(key);
    if (current && definitionOrigin(current) !== definitionOrigin(definition)) throw pluginErrors.definition_conflict("同一 Plugin ID、Version 和签名不能注册两个实现");
    this.definitions.set(key, definition);
  }

  /**
   * The stores a plugin declares are named for its UUID alone (its libraries `libraries/<uuid>.db`, its files `plugin-files/<uuid>/`), so a
   * package or version that declares them is refused, before anything is written, while they may still be another publisher's (S-46, S-64,
   * S-75, S-91). The folder has one owner, recorded on the install row (`holds_owner_files`): a package that declares owner files is refused
   * while another publisher's installation holds it (installed, uninstalled with its data kept, or with its discard not finished), whatever
   * that one declares now; with no owner, or the owner its own installation, it goes ahead and becomes the owner. A package that declares a
   * library is refused while another publisher's package under the UUID is installed or kept its data. Two signatures that declare no store
   * still run side by side, as two installations.
   */
  private assertUuidStoresFree(manifest: PluginManifest): void {
    const others = this.repository.list().filter(record => record.plugin_id === manifest.plugin_uuid && record.publisher_signature !== manifest.publisher.signature);
    const files = manifest.owner_files === undefined ? undefined : others.find(record => record.holds_owner_files === true);
    const libraries = manifest.databases?.home !== undefined || manifest.databases?.partition !== undefined
      ? others.find(record => record.state !== "uninstalled" || record.retain_private_data) : undefined;
    const other = files ?? libraries;
    if (!other) return;
    if (other.state !== "uninstalled") throw pluginErrors.definition_conflict("这个插件 ID 已经由另一个发布者装上了，两边不能互相替换：先卸载，再装");
    if (other.retain_private_data) throw pluginErrors.definition_conflict("这个插件 ID 下还留着另一个发布者的插件卸载时保留的数据，不能交给这个插件：先装回原来的插件、卸载时不保留数据，再安装这一个");
    throw pluginErrors.definition_conflict("这个插件 ID 下另一个发布者的插件文件还没清理完，不能交给这个插件：先在设置里重试那一个的卸载，再安装这一个");
  }

  /**
   * What a cleanup of `record` may take of what is named for its UUID (S-64): the folder `plugin-files/<uuid>/` only when `record` is its
   * owner (`holds_owner_files`), and then whenever it keeps nothing, whoever else is installed under the UUID (none of them can declare files
   * while it holds the folder, `assertUuidStoresFree`). Another publisher's uninstall, discard or reinstall cleanup never touches it.
   */
  private installationCleanup(record: PluginInstanceRecord): PluginInstallationCleanup {
    return { owner_files: record.holds_owner_files === true };
  }

  /** `record` as the owner of the folder named for its UUID when `manifest` declares owner files (`assertUuidStoresFree` let it through). */
  private claimingOwnerFiles(record: PluginInstanceRecord, manifest: PluginManifest): PluginInstanceRecord {
    return manifest.owner_files !== undefined && record.holds_owner_files !== true ? { ...record, holds_owner_files: true } : record;
  }

  /** An already installed row that runs `manifest` as it is: it becomes the folder's owner when `manifest` declares owner files. */
  private claimedInPlace(record: PluginInstanceRecord, manifest: PluginManifest): PluginInstanceRecord {
    const claimed = this.claimingOwnerFiles(record, manifest);
    if (claimed !== record) this.repository.save(claimed);
    return claimed;
  }

  install(given: PluginInstallInput, stageDiscard?: (previous: PluginInstanceRecord, cleanup: PluginInstallationCleanup) => void): PluginLifecycleReceipt {
    const input = { ...given, definition: platformDefinition(given.definition) }, owner = assertInstallIdentity(input, this.options.owners, this.options.scope, this.options.inProcess, this.options.releaseIds);
    assertOwnedNames(input.definition.manifest, this.options.owners);
    const receipt = this.installRecord(input, owner, stageDiscard);
    recordInstallConsents(this.options.consents, receipt.install, owner, input.consents ?? [], this.now());
    return receipt;
  }

  private installRecord(input: PluginInstallInput, owner: boolean, stageDiscard?: (previous: PluginInstanceRecord, cleanup: PluginInstallationCleanup) => void): PluginLifecycleReceipt {
    const manifest = input.definition.manifest;
    validateManifest(manifest);
    const installId = installIdentity(manifest);
    assertDeclarationsFree(manifest, installId, this.options.declarationOwners);
    assertPluginUpgradeSteps(manifest);
    const entrypoint = selectedEntrypoint(manifest, input.deployment);
    const current = this.repository.get(installId);
    if (current?.state === "uninstalled" && this.locks.busy(installId)) throw pluginErrors.state_invalid("Plugin 卸载尚未完成，请等待卸载完成后再安装");
    if (current?.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING) throw pluginErrors.uninstall_cleanup_pending("上次卸载还没有清理完：请先在设置里重试卸载，再安装");
    this.assertUuidStoresFree(manifest);
    if (current && current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("不能改变已安装插件的执行信任边界");
    const digest = pluginManifestDigest(manifest);
    const follow = recordToFollow(current, manifest, digest, owner);
    assertPresentationAdmitted(manifest, this.options.assertPresentation, { retained: follow ? undefined : current });
    if (!follow && current && current.state !== "uninstalled" && manifest.settings_entries?.entries.length && current.manifest_digest !== digest) {
      throw pluginErrors.upgrade_required("设置声明必须属于已安装的发行版本，请先确认升级");
    }
    if (!follow && current && current.version === manifest.version && current.manifest_digest !== digest) {
      const compatibleSameVersion = current.state !== "uninstalled"
        && (manifest.upgrade_compatibility?.compatible_from_versions ?? []).includes(current.version);
      if (compatibleSameVersion) {
        if (current.deployment !== input.deployment) throw pluginErrors.state_invalid("已有安装不能通过启动改变部署环境");
        const ceiling = input.definition.manifest, grants = normalizeGrants(ceiling, input.grants ?? current.grants);
        if (!sameStrings(current.grants, grants)) {
          throw pluginErrors.state_invalid("兼容启动会保留现有 grant；权限变更必须通过单独授权操作");
        }
        assertConsentCovers(ceiling, current.grants);
        // The changed Manifest may supply the running code only when its exact
        // same-version compatibility declaration allows the existing install.
        // Keep the stored digest untouched; this is not a version upgrade.
        this.definitions.set(definitionKey(current), input.definition);
        return this.receipt("install", this.claimedInPlace(current, manifest), true);
      }
      throw pluginErrors.definition_conflict("同一 Plugin ID、Version 和签名不能对应不同 Manifest；请递增版本");
    }
    if (follow) {
      this.register(input.definition);
      const moved = this.claimingOwnerFiles(followHostBuild(follow, input.deployment, manifest, digest, entrypoint, this.now()), manifest);
      this.repository.save(moved);
      return this.receipt("install", moved, false);
    }
    const grants = installationGrants(current, owner ? manifest : input.definition.manifest, owner, input.grants);
    prepareInstallationData(this.executor, installId, current, manifest, owner, input.discard_kept_data === true, record => this.installationCleanup(record));
    this.register(input.definition);
    if (current && current.version !== manifest.version && current.state !== "uninstalled") {
      if (!(manifest.upgrade_compatibility?.compatible_from_versions ?? []).includes(current.version)) {
        throw pluginErrors.upgrade_required("有新版本可用；请在插件市场确认升级后再启用");
      }
      if (!sameStrings(current.grants, grants)) {
        throw pluginErrors.state_invalid("兼容启动会保留现有 grant；权限变更必须通过单独授权操作");
      }
      assertConsentCovers(input.definition.manifest, current.grants);
      // A process that still has the exact old definition can keep using it. A
      // fresh process can bind the newer implementation only because the target
      // Manifest explicitly promises compatibility with this installed version.
      const oldKey = definitionKey(current);
      if (!this.definitions.has(oldKey)) this.definitions.set(oldKey, input.definition);
      if (current.deployment !== input.deployment) {
        throw pluginErrors.state_invalid("已有安装不能通过启动改变部署环境");
      }
      return this.receipt("install", this.claimedInPlace(current, manifest), true);
    }
    if (current && current.state !== "uninstalled") {
      if (
        current.version === manifest.version
        && current.deployment === input.deployment
        && sameStrings(current.grants, grants)
      ) {
        return this.receipt("install", this.claimedInPlace(current, manifest), true);
      }
      throw pluginErrors.state_invalid("已有安装不能通过重复 install 静默改变部署环境或 grant");
    }
    const now = this.now();
    const record: PluginInstanceRecord = {
      install_id: installId,
      installation_generation: randomUUID(),
      plugin_id: manifest.plugin_uuid,
      version: manifest.version,
      publisher_id: manifest.publisher.publisher_id,
      publisher_signature: manifest.publisher.signature,
      manifest_digest: digest,
      deployment: input.deployment,
      selected_entrypoint: entrypoint,
      grants,
      execution: input.definition.execution ?? "host",
      // A contract field nothing reads any more (batch 113 X-1a); W1-f deletes it from the contract.
      publisher_trust: owner ? "host" : "unsigned",
      state: "installed",
      recovery_count: 0,
      last_error_code: null,
      installed_at: now,
      updated_at: now,
      uninstalled_at: null,
      retain_private_data: input.retain_private_data ?? current?.retain_private_data ?? true,
      // The folder stays this installation's through a reinstall over the data it kept; one that discards it, or follows an uninstall that kept
      // nothing, owns it again only by declaring owner files.
      ...manifest.owner_files !== undefined || (current?.state === "uninstalled" && current.retain_private_data && current.holds_owner_files === true
        && input.discard_kept_data !== true) ? { holds_owner_files: true } : {},
    };
    saveInstalled(this.repository, this.executor, record, current, input.discard_kept_data === true, kept => this.installationCleanup(kept), stageDiscard);
    return this.receipt("install", record, false);
  }

  async upgrade(input: {
    install_id: string;
    definition: PluginDefinition;
    deployment?: PluginDeployment;
    grants?: string[];
    assertCurrent?: () => void;
    assertCommitted?: () => void;
    previousManifest?: PluginManifest;
  }): Promise<PluginLifecycleReceipt> {
    return this.changeVersion(input, false);
  }
  async rollback(input: { install_id: string; definition: PluginDefinition }): Promise<PluginLifecycleReceipt> {
    return this.changeVersion(input, true);
  }

  private async changeVersion(given: Parameters<PluginRuntimeApi["upgrade"]>[0], rollbackCode: boolean): Promise<PluginLifecycleReceipt> {
    const input = { ...given, definition: platformDefinition(given.definition) }; return this.locks.run(input.install_id, async () => {
      input.assertCurrent?.();
      const target = input.definition.manifest;
      validateManifest(target);
      const current = requireInstall(this.repository, input.install_id);
      assertDeclarationsFree(target, current.install_id, this.options.declarationOwners);
      assertPluginUpgradeSteps(target);
      if (current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("不能在升级时改变执行信任边界");
      if (rollbackCode && current.execution !== "sandbox") throw pluginErrors.state_invalid("代码回滚只适用于隔离的生成插件");
      if (current.state === "uninstalled" || current.state === "quarantined") {
        throw pluginErrors.state_invalid(`Plugin 当前状态 ${current.state} 不允许升级`);
      }
      if (current.plugin_id !== target.plugin_uuid || current.publisher_signature !== target.publisher.signature) {
        throw pluginErrors.definition_conflict("升级目标必须属于同一插件和发布者签名");
      }
      // A version that starts declaring a store is held to the same rule as a package installed with one (S-64, S-91).
      this.assertUuidStoresFree(target);
      assertStartIdentity(input.definition, this.options.owners, this.options.scope, this.options.inProcess, this.options.releaseIds);
      const restoration = assertPresentationAdmitted(target, this.options.assertPresentation, { rollback: rollbackCode });
      if (current.version === target.version && current.manifest_digest !== pluginManifestDigest(target)) {
        throw pluginErrors.definition_conflict("同一版本的 Manifest 指纹不同，不能升级");
      }
      if (rollbackCode ? comparePluginVersions(target.version, current.version) >= 0 : comparePluginVersions(target.version, current.version) <= 0) {
        throw pluginErrors.upgrade_required("升级目标必须高于当前安装版本");
      }
      const compatibility = target.upgrade_compatibility;
      const compatible = (compatibility?.compatible_from_versions ?? []).includes(current.version);
      const migratable = (compatibility?.migratable_from_versions ?? []).includes(current.version);
      if (!rollbackCode && !compatible && !migratable) {
        throw pluginErrors.upgrade_required("目标 Manifest 未声明支持从当前安装版本升级");
      }
      const ceiling = input.definition.manifest, declaredPermissions = new Set(ceiling.permissions.map(permission => permission.permission));
      // Every grant the installation holds has to be kept by the target's Manifest.
      const before = this.definitions.get(definitionKey(current));
      if (input.grants === undefined && !rollbackCode && current.grants.some(permission => !declaredPermissions.has(permission))) {
        throw pluginErrors.grant_denied("升级会丢失已有授权，目标 Manifest 未保留全部 grant");
      }
      // Install means grant: the version the person confirmed holds every permission it declares.
      const targetGrants = normalizeGrants(ceiling, input.grants ?? [...declaredPermissions]);
      const deployment = input.deployment ?? current.deployment;
      const entrypoint = selectedEntrypoint(target, deployment);
      if (migratable && !input.definition.validateUpgrade) {
        throw pluginErrors.upgrade_validation_missing("此升级需要插件提供旧私有数据校验");
      }

      const originalManifest = input.previousManifest ?? before?.manifest;
      const databaseChange = installedDatabaseChange(current, target, originalManifest, rollbackCode, migratable);
      if (databaseChange && !this.executor.commitDatabaseUpgrade) throw pluginErrors.upgrade_required("此宿主未装配已安装插件库的升级过程");

      if (current.state === "running") await this.stopOnce(input.install_id, databaseChange !== undefined);
      restoration?.beforeCommit();
      const stopped = requireInstall(this.repository, input.install_id);
      const oldDefinition = this.definitions.get(definitionKey(stopped));
      let privateDataSnapshot: unknown;
      let hasPrivateDataSnapshot = false, recoverable = stopped;
      let committedDatabase: PluginInstanceRecord | undefined;
      try {
        input.assertCurrent?.();
        if (current.execution !== "sandbox" && this.executor.capturePrivateData && this.executor.restorePrivateData) {
          privateDataSnapshot = await this.executor.capturePrivateData(input.install_id);
          hasPrivateDataSnapshot = privateDataSnapshot !== undefined;
        }
        input.assertCurrent?.();
        await validateUpgradeFor(this.executor, input.definition, stopped, deployment, targetGrants, input.assertCurrent);

        restoration?.beforeCommit();
        input.assertCurrent?.();
        // Another publisher's package under the UUID may have been installed while this one stopped and checked its data: checked again with
        // no wait before the row is written, so the folder and the libraries never get two owners (S-64, S-91). A library switch, which writes
        // the row in its own commit, checks once more there.
        this.assertUuidStoresFree(target);
        const upgraded = this.claimingOwnerFiles(versionChangeRecord(stopped, target, { deployment, entrypoint, grants: targetGrants, disabled: current.state === "disabled", at: this.now() }), target);
        this.register(input.definition);
        if (databaseChange) {
          await commitInstalledVersion(this.executor, this.repository, input.definition, {
            previous: databaseChange, current: stopped, next: upgraded, assertCurrent: () => { input.assertCurrent?.(); this.assertUuidStoresFree(target); },
          }, stored => { committedDatabase = stored; });
        } else this.repository.save(upgraded);
        recoverable = upgraded;
        const receipt = current.state === "disabled" ? this.receipt("start", upgraded, false)
          : await this.startOnce(input.install_id, { assertCurrent: restoration?.assertRestored ?? (databaseChange && input.assertCommitted || input.assertCurrent) });
        return { ...receipt, operation: rollbackCode ? "rollback" : "upgrade", replayed: false };
      } catch (error) {
        const currentInstall = () => this.repository.get(input.install_id);
        if (committedDatabase) {
          (input.assertCommitted ?? input.assertCurrent)?.();
          const failure = pluginErrors.upgrade_activation_failed("插件库已升级，新版本暂时无法启动");
          recordUpgradeActivationFailure(this.repository, committedDatabase, this.now());
          throw failure;
        }
        if (restoration && error instanceof ActionError && error.code === "actions.provider_replaced") throw error;
        const failed = currentInstall();
        if (!holdsInstalledEdition(failed, databaseChange ? stopped : recoverable)) throw error;
        let dataRollbackError: unknown;
        if (hasPrivateDataSnapshot) {
          try { await this.executor.restorePrivateData!(input.install_id, privateDataSnapshot); }
          catch (restoreError) { dataRollbackError = restoreError; }
        }
        let interruption: { error: unknown } | undefined;
        try { input.assertCurrent?.(); } catch (error) { interruption = { error }; }
        const revoked = databaseChange && interruption?.error instanceof ActionError &&
          (interruption.error.code === "actions.provider_replaced" || interruption.error.code === "actions.host_closed");
        if (revoked) throw interruption?.error;
        // A partition library switch refused before its commit point changed no library: the executor tries every library on a copy and puts
        // back any it moved before refusing (ruling (a), batch 109-3). The earlier release runs on, as after any refused switch.
        const unchanged = databaseChange?.databases?.partition !== undefined && error instanceof ActionError && error.code === "plugin.upgrade_validation_failed";
        const reverted: PluginInstanceRecord = interruption && !dataRollbackError ? current : {
          ...stopped,
          state: dataRollbackError ? "disabled" : databaseChange && !unchanged && current.state !== "disabled" ? "crashed" : stopped.state,
          last_error_code: dataRollbackError ? "plugin.upgrade_rollback_failed" : safeErrorCode(error),
          updated_at: this.now(),
        };
        // A version that claimed the folder may have written to it before failing: the installation stays its owner.
        const rollback = recoverable.holds_owner_files === true && reverted.holds_owner_files !== true ? { ...reverted, holds_owner_files: true } : reverted;
        if (!holdsInstalledEdition(currentInstall(), databaseChange ? stopped : recoverable)) throw error;
        this.repository.save(rollback);
        if (oldDefinition && !dataRollbackError && (!databaseChange || interruption || unchanged) && current.state !== "disabled") {
          // Restore the pre-upgrade implementation after a failed candidate start (a switched-off install stays off).
          // Its stable install id keeps access to the same private data.
          try { await this.startOnce(input.install_id); } catch { /* the original upgrade error remains authoritative */ }
        }
        if (failed?.version === target.version && (!oldDefinition || definitionOrigin(oldDefinition) !== definitionOrigin(input.definition))) {
          this.definitions.delete(definitionKey(target));
        }
        if (dataRollbackError) {
          throw pluginErrors.upgrade_rollback_failed(`升级失败且私有数据回滚失败，旧插件已停止：${safeErrorMessage(dataRollbackError)}`);
        }
        throw error;
      }
    });
  }

  grant(installId: string, permissions: string[]): PluginLifecycleReceipt {
    const current = requireInstall(this.repository, installId);
    assertMutable(current);
    const definition = requireDefinition(this.definitions, current);
    const grants = normalizeGrants(definition.manifest, permissions);
    if (sameStrings(current.grants, grants)) return this.receipt("grant", current, true);
    if (current.state === "running") {
      throw pluginErrors.state_invalid("运行中的 Plugin 必须先停止，不能静默改变 grant");
    }
    const updated = { ...current, grants, updated_at: this.now() };
    this.repository.save(updated); advanceReadCheckGeneration();
    return this.receipt("grant", updated, false);
  }



  start(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
    control?.assertCurrent?.();
    const pending = this.starting.get(installId);
    if (pending && !control?.beforeEffect) return pending;
    const attempt = this.locks.run(installId, () => this.startOnce(installId, control));
    this.starting.set(installId, attempt);
    // Drop the shared attempt before callers resume, so a start that follows
    // `await start()` is a new call and can report an honest replay.
    const clear = () => {
      if (this.starting.get(installId) === attempt) this.starting.delete(installId);
    };
    void attempt.then(clear, clear);
    return attempt;
  }

  /** A user stop disables, also a crashed or never-started install, whose crash stays on the record; Host shutdown retains an enabled install in the startable installed state. */
  stop(installId: string, options: { preserve_enabled?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    this.revokeContext(installId, true); // Withdraw authority now; retain the context for the queued cleanup hook.
    return this.locks.run(installId, () => this.stopOnce(installId, options.preserve_enabled === true));
  }

  pauseAfterUpgrade(installId: string, manifestDigest: string, assertCurrent: () => void): Promise<void> {
    return this.locks.run(installId, async () => {
      assertCurrent();
      const original = this.repository.get(installId);
      if (original?.manifest_digest !== manifestDigest || original.state !== "running") return;
      try { await this.stopOnce(installId); }
      catch (error) { if (!(error instanceof ActionError) || error.code !== "plugin.executor_failed") throw error; }
      finally { assertCurrent(); recordUpgradeActivationFailure(this.repository, original, this.now()); }
    });
  }

  reportCrash(installId: string, errorCode = "plugin.process_crashed"): Promise<PluginLifecycleReceipt> {
    return this.locks.run(installId, () => this.reportCrashOnce(installId, errorCode));
  }

  recover(installId: string, options: { release_quarantine?: boolean } = {}): Promise<PluginLifecycleReceipt> {
    return this.locks.run(installId, () => this.recoverOnce(installId, options.release_quarantine === true));
  }

  /** Recheck identity even for a live replay. Cold running rows activate again; crashed/quarantined rows require recover. */
  private async startOnce(installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
    const { assertCurrent, beforeEffect } = captureStartControl(control) ?? {};
    if (beforeEffect) await beforeEffect();
    assertCurrent?.();
    const current = requireInstall(this.repository, installId);
    if (current.state !== "installed" && current.state !== "disabled" && current.state !== "running") {
      throw pluginErrors.state_invalid(`Plugin 当前状态 ${current.state} 不能直接启动`);
    }
    const definition = requireDefinition(this.definitions, current);
    assertStartable(definition.manifest, current, this.options.declarationOwners);
    assertPresentationAdmitted(definition.manifest, this.options.assertPresentation, { retained: current });
    let startedContext: PluginStartContext | null = null;
    try {
      assertStartIdentity(definition, this.options.owners, this.options.scope, this.options.inProcess, this.options.releaseIds);
      if (current.state === "running" && this.hasLiveInstance(installId)) return this.receipt("start", current, true);
      const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => this.executor.start(definition, this.activateContext(current, definition)));
      if (handle) {
        startedContext = this.liveContext(installId);
        if (beforeEffect) await beforeEffect();
        assertCurrent?.();
        // Redemption owns cleanup if it rejects the contribution.
        startedContext = null;
        await this.redeem(definition, current, handle.contribution);
        startedContext = this.liveContext(installId);
      }
      if (beforeEffect) await beforeEffect();
      assertCurrent?.();
      const updated = startedInstall(current, this.now());
      this.repository.save(updated);
      if (handle) this.contributions.set(installId, handle.contribution, definition.manifest);
      return this.receipt("start", updated, false);
    } catch (error) {
      // A stop revokes the context first and waits for the lock: a start it interrupted is cancelled, not crashed.
      const cancelled = !isIdentityFailure(error) && this.contexts.get(installId)?.revoked() === true;
      this.revokeContext(installId);
      try {
        if (beforeEffect) await beforeEffect();
        assertCurrent?.();
      } catch (interrupted) {
        return await releaseRejectedActivation(startedContext ? { context: startedContext, definition } : undefined, this.executor, interrupted);
      }
      if (cancelled) throw pluginErrors.state_invalid("启动被停用打断，没有记为崩溃");
      const updated = {
        ...current,
        state: "crashed" as const,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.save(updated);
      // A structured contract failure already says what the author must fix; only an
      // opaque entrypoint error is reduced to a safe generic message.
      if (error instanceof ActionError && Object.hasOwn(runtimeFailureCodes, error.code)) throw error;
      throw pluginErrors.executor_failed("Plugin entrypoint 启动失败，已记录为 crashed");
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
      throw pluginErrors.state_invalid(`Plugin 当前状态 ${current.state} 不能停止`);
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
      this.repository.save(updated);
      return this.receipt("stop", updated, false);
    }
    const definition = requireDefinition(this.definitions, current);
    const live = this.liveContext(installId);
    // Cleanup may await user code; withdraw the activation before yielding to it.
    this.revokeContext(installId);
    try {
      if (live) await outsidePluginAction(() => this.executor.stop(definition, live));
    } catch (error) {
      this.contributions.delete(installId);
      if (externallyClosed) throw pluginErrors.executor_failed("Plugin 停止失败");
      const crashed = {
        ...current,
        state: "crashed" as const,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.save(crashed);
      throw pluginErrors.executor_failed("Plugin 停止失败，已记录为 crashed");
    }
    this.contributions.delete(installId);
    if (externallyClosed) return this.receipt("stop", current, false);
    const updated = {
      ...current,
      state: preserveEnabled ? "installed" as const : "disabled" as const,
      last_error_code: null,
      updated_at: this.now(),
    };
    this.repository.save(updated);
    return this.receipt("stop", updated, false);
  }

  private async reportCrashOnce(
    installId: string,
    errorCode: string,
  ): Promise<PluginLifecycleReceipt> {
    const current = requireInstall(this.repository, installId);
    if (current.state !== "running") {
      throw pluginErrors.state_invalid("只有运行中的 Plugin 能报告 crash");
    }
    if (this.hasLiveInstance(installId)) {
      const definition = requireDefinition(this.definitions, current);
      const live = this.liveContext(installId);
      try {
        if (live) await outsidePluginAction(() => this.executor.stop(definition, live));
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
    this.repository.save(updated);
    return this.receipt("crash", updated, false);
  }

  private async recoverOnce(installId: string, releaseQuarantine = false): Promise<PluginLifecycleReceipt> {
    const current = requireInstall(this.repository, installId);
    assertRecoverableState(current, releaseQuarantine);
    const maxAttempts = this.options.maxRecoveryAttempts ?? 3;
    if (!releaseQuarantine && current.recovery_count >= maxAttempts) {
      const quarantined = {
        ...current,
        state: "quarantined" as const,
        updated_at: this.now(),
      };
      this.repository.save(quarantined);
      throw pluginErrors.quarantined("Plugin 多次恢复失败，已隔离");
    }
    const definition = requireDefinition(this.definitions, current);
    assertPresentationAdmitted(definition.manifest, this.options.assertPresentation, { retained: current });
    assertStartable(definition.manifest, current);
    const recoveryCount = current.recovery_count + 1;
    try {
      assertStartIdentity(definition, this.options.owners, this.options.scope, this.options.inProcess, this.options.releaseIds);
      // Explicit release admits this attempt's start-time jobs; a failed start below restores quarantine.
      if (releaseQuarantine) this.repository.save({ ...current, state: "crashed", updated_at: this.now() });
      const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => this.executor.start(definition, this.activateContext(current, definition)));
      if (handle) await this.redeem(definition, current, handle.contribution);
      const updated = startedInstall(current, this.now(), releaseQuarantine ? 0 : recoveryCount);
      this.repository.save(updated);
      if (handle) this.contributions.set(installId, handle.contribution, definition.manifest);
      return this.receipt("recover", updated, false);
    } catch (error) {
      // Interrupted by a stop, the recovery is cancelled: no attempt is counted, and a release puts the quarantine back as it was.
      const cancelled = !isIdentityFailure(error) && this.contexts.get(installId)?.revoked() === true;
      this.revokeContext(installId);
      if (cancelled && releaseQuarantine) this.repository.save({ ...current, updated_at: this.now() });
      if (cancelled) throw pluginErrors.state_invalid("恢复被停用打断，没有记为崩溃");
      const quarantined = !isIdentityFailure(error) && (releaseQuarantine || recoveryCount >= maxAttempts);
      const updated = {
        ...current,
        state: quarantined ? "quarantined" as const : "crashed" as const,
        recovery_count: isIdentityFailure(error) ? current.recovery_count : recoveryCount,
        last_error_code: safeErrorCode(error),
        updated_at: this.now(),
      };
      this.repository.save(updated);
      if (isIdentityFailure(error)) throw error;
      throw (quarantined ? pluginErrors.quarantined : pluginErrors.executor_failed)(quarantined ? "Plugin 多次恢复失败，已隔离" : "Plugin 恢复失败，可以在策略上限内重试");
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
    if (replayed && host) return this.receipt("uninstall", current, true);
    if (current.state === "running" && this.hasLiveInstance(installId)) {
      const definition = requireDefinition(this.definitions, current);
      const live = this.liveContext(installId);
      this.revokeContext(installId);
      try {
        if (live) await outsidePluginAction(() => this.executor.stop(definition, live));
      } catch (error) {
        this.revokeContext(installId);
        this.repository.save({ ...current, state: "crashed", last_error_code: safeErrorCode(error), updated_at: this.now() });
        throw pluginErrors.executor_failed("Plugin 停止失败，已撤销权限并记录为 crashed，可重试卸载");
      }
    }
    this.revokeContext(installId);
    const at = this.now();
    // An install taken back hands the folder's ownership back with the row it replaced: the same installation may have written to it.
    const restored = restore && current.holds_owner_files === true ? { ...cloneRecord(restore), holds_owner_files: true } : restore && cloneRecord(restore);
    const updated = replayed || pending ? current : restored ? restored : {
      ...current,
      state: "uninstalled" as const,
      retain_private_data: options.retain_private_data ?? current.retain_private_data,
      last_error_code: host ? UNINSTALL_PENDING : null,
      updated_at: at,
      uninstalled_at: at,
    };
    if (!replayed && !pending) this.repository.save(updated);
    try {
      await this.executor.uninstalled?.(updated, this.installationCleanup(updated));
      if (!restore) { options.assertCurrent?.(); await options.cleanup?.(updated); }
    } finally {
      forgetUninstalledDefinitions(this.definitions, current);
    }
    // The folder is gone with the data the uninstall did not keep: the installation is no longer its owner (S-64).
    const released = !updated.retain_private_data && updated.holds_owner_files === true ? withoutOwnerFiles(updated) : updated;
    if (!host) {
      if (released !== updated) this.repository.save(released);
      return this.receipt("uninstall", released, replayed);
    }
    const done = { ...released, last_error_code: null, updated_at: this.now() };
    this.repository.save(done);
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
  ): Promise<void> {
    try {
      assertContributionMatchesManifest(definition.manifest, contribution);
      const manifest = offeredManifest(definition.manifest, contribution);
      if ((manifest.actions?.length ?? 0) > 0 || (manifest.action_scenes?.length ?? 0) > 0) {
        const actions = this.options.actions, activation = this.liveContext(record.install_id);
        if (!actions || !activation) throw pluginErrors.contribution_unredeemed("当前插件激活或宿主动作注册服务不可用");
        const registration = pluginActionProvider(manifest, contribution, activation,
          resolveActionProviderId(record), actions.project_id, { record: () => this.repository.get(record.install_id), live: () => this.contexts.has(record.install_id),
            checkGrant: permission => { this.capturePermission(record.install_id, permission); } });
        this.actionDisposers.set(record.install_id, actions.registry.registerProvider(registration));
      }
      const machines = undeliveredStateMachines(definition.manifest, contribution);
      if (machines > 0) this.options.notice?.({ code: "plugin.state_machines_undelivered", plugin_id: record.plugin_id, install_id: record.install_id, machines });
    } catch (error) {
      const live = this.liveContext(record.install_id);
      try {
        if (live) await outsidePluginAction(() => this.executor.stop(definition, live));
      } catch {
        // The Plugin already failed its contract; lifecycle state stays authoritative.
      }
      if (error instanceof ActionError) {
        throw pluginErrors.contribution_unredeemed(error.message);
      }
      throw error;
    }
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
    if (definition.manifest.plugin_uuid === current.plugin_id && definition.manifest.publisher.signature === current.publisher_signature) definitions.delete(key);
  }
}

export { createPluginMaterialsClient, type PluginMaterialsPort, type PluginMaterialsDispatch, type PluginMaterialsGate, type PluginOriginalFileKey, type PluginAttachmentOwner } from "./materials-service.js";
export { assertSourceAccountMethod, createPluginConnectionsClient, createSourceAccountClient, type SourceAccountPort, type PluginConnectionsPort, type PluginConnectionDispatch, type PluginConnectionTarget, type PluginConnectionsGate } from "./connections-service.js";
export { createPluginSourcePullClient, createPluginConnectorSourceClient, type PluginConnectorPort, type PluginSourcePullPort, type PluginSourcePullRun, type PluginSourcePullGate } from "./source-pull-service.js";
export { createPluginSyncService, assertPluginSyncDeclarations, type PluginSyncServicePort } from './plugin-sync-service.js';
export { validateSyncSections } from "./sync-sections-validation.js";
export { inspectPluginProjectDatabaseSet } from "./project-snapshot.js";


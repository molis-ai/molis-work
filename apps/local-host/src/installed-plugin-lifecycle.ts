/**
 * What a person can do to a plugin installed from a signed package, in a project or in the Home: install, upgrade, switch off and on,
 * uninstall. A plugin the studio made is installed from its signed package like any other (PG-083). Plugin Runtime owns the installation facts; this adds what only the Host knows around them: the approval
 * the person gave, the secrets they typed in the consent dialog, the data an uninstall kept, the prompts and the actions
 * the plugin shows. An action that does not finish leaves none of that behind.
 */
import { withPendingPluginEnable } from './plugin-instructions.js';
import { ActionError, requireSynchronous } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginErrors, type PluginEffects, type PluginManifest, type PluginDefinition, type PluginInstanceRecord, type PluginPrivateStorage } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginRetainedItem, PluginUninstallTarget } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { stageOwnerFiles } from "@molis-ai/molis-work-storage";
import { ownerFilesRoot } from './plugin-sandbox-owner-files.js';
import { stagePluginImageBindings } from './plugin-image-generation-service.js';
import { currentDiscardCleanup, flushPreExposeDiscardCleanup, forgetRetainedInstallationRecords } from './plugin-installation-cleanup.js';
import { readHolders } from './plugin-holders.js';
import { collectRetained } from './uninstall-retained.js';
import { sameInstalledRelease, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import { assertUpgradeOf } from './package-upgrade.js';
import { installIdentity, UNINSTALL_PENDING } from '@molis-ai/molis-work-plugin-runtime';
import type { PluginPlatform } from './plugin-platform.js';
import { SqlitePluginPrivateStorage } from '@molis-ai/molis-work-plugin-runtime';
import { BUILDER_PLUGIN_ID, builderManifest } from '@molis-ai/molis-work-plugin-studio';

/** What the install lifecycle uses of a platform: a project's, or the Home's (BL-628). */
export type InstalledPluginPlatform = Pick<PluginPlatform, 'runtime' | 'supervisor' | 'start' | 'consents' | 'upgrade' | 'rollback'>;
/** `release` is one read from a signed package (`packaged`); the Runtime's row says what is installed. */
export type InstalledLifecycle = (action: 'install' | 'upgrade' | 'disable' | 'enable' | 'uninstall', release: InstalledRelease, grants?: unknown) => Promise<void>;
import type { PluginSecrets } from './installed-plugin-secrets.js';
import { changeInstalledVersion } from './installed-plugin-version.js';
import type { RecoveryErrors } from './installed-recovery-errors.js';

export const APPROVED_KEY = 'plugin-builder:agent-studio:approved:';

/** The private-storage install id a scope keeps its installations' approvals under. */
export const approvalStorageInstallation = (projectId: string) => 'agent-studio:' + projectId;

/** The private-storage namespace a scope keeps its installations' approvals in (`APPROVED_KEY` + plugin id). */
export function approvalStorage(db: ConstructorParameters<typeof SqlitePluginPrivateStorage>[0], projectId: string): PluginPrivateStorage {
  const context = { install_id: approvalStorageInstallation(projectId), installation_generation: 'studio', provider_id: BUILDER_PLUGIN_ID, plugin_id: BUILDER_PLUGIN_ID,
    version: builderManifest.version, deployment: 'local' as const, grants: ['storage:private'], project_id: projectId, requireGrant() {} };
  return new SqlitePluginPrivateStorage(db).forPlugin(context, builderManifest);
}

/** A signed sandbox tombstone whose uninstall has not finished its Host clean-up (BL-915): listed in the settings, and retried, until it has. */
export const isPendingUninstall = (item: PluginInstanceRecord): boolean =>
  item.execution === 'sandbox' && item.state === 'uninstalled' && item.last_error_code === UNINSTALL_PENDING;

/** The one item, or none when there are none or several: a retry never picks among rows it cannot tell apart. */
export const onlyOne = <Item>(items: readonly Item[]): Item | undefined => items.length === 1 ? items[0] : undefined;

export const covered = (next: PluginEffects, approved: PluginEffects) =>
  Object.entries(next).every(([key, values]) => (values as string[]).every(value => ((approved as Record<string, string[]>)[key] ?? []).includes(value)));

export interface InstalledLifecycleContext {
  platform: InstalledPluginPlatform;
  readonly home: string;
  readonly library: string | null;
  /** The place installations come off here: the project, or the Home (null); what an uninstall's owners note what they kept under (BL-915). */
  project_id: string | null;
  /** The project's own store, where approvals live. */
  storage: PluginPrivateStorage;
  privateStorage: SqlitePluginPrivateStorage;
  discardDatabase(previous: PluginInstanceRecord, next: PluginManifest): { restore(): void; close(): void } | undefined;
  /** An uninstall that does not keep the data: a sandboxed package's own library in every partition (`databases.partition`, batch 109-3). */
  discardPartitionLibraries?(record: PluginInstanceRecord): void;
  /** The platform a package runs on here, opened if it is its own (package, partition) instance (ruling (b)); without it, `platform`. */
  platformOf?(pluginId: string, installId: string, manifest: PluginManifest | undefined): Promise<InstalledPluginPlatform>;
  /**
   * Before the one installation changes for every partition it runs in (a version switch, ruling (a), or an uninstall, batch 109-3): its instances
   * in the other partitions stop, closing their libraries and withdrawing what they offered.
   */
  beforeInstallationChange?(pluginId: string): Promise<void>;
  /**
   * After that change, whether it went through or was refused: those instances follow the installation, starting again on whichever version is now
   * installed (off where the person switched it off there), or letting go of an installation that is no longer installed.
   */
  afterInstallationChange?(pluginId: string): Promise<void>;
  /** The verified Manifest an installation was made from, while its kept package is readable. */
  installedManifest?(record: PluginInstanceRecord): PluginManifest | undefined;
  secrets: PluginSecrets;
  recoveryErrors: RecoveryErrors;
  closed(): boolean;
  recordFor(pluginId: string, retryUninstall?: boolean): PluginInstanceRecord | undefined;
  releaseFor(pluginId: string): InstalledRelease | undefined;
  approvedFor(pluginId: string): PluginEffects | null;
  definition(release: InstalledRelease, approved: PluginEffects): PluginDefinition;
  expose(release: InstalledRelease, onFailure?: 'caller', control?: Pick<EnableControl, 'beforeEffect' | 'assertCurrent'>): Promise<void>;
  withdraw(pluginId: string): void;
  registerPrompts(release: InstalledRelease, state: 'enabled' | 'disabled'): void;
  /** Reminders and scheduled operations of one installation stop with it. */
  /** What the Host remembers of an uninstalled installation: its prompts and its code. */
  forget(pluginId: string, installId: string): void | Promise<void>;
}

type Secret = { name: string; header: string; value: string };
type EnableControl = NonNullable<Parameters<InstalledPluginPlatform['supervisor']['enable']>[1]>;
type Grants = InstalledPackageControl & { consent?: unknown; keepData?: unknown; discardKeptData?: unknown; secrets?: unknown; enable?: EnableControl };

/** Refresh before publishing the settled installation and completing the dependent owner's write. */
export async function finishInstalledPackage(control: InstalledPackageControl | undefined, assertCurrent: () => void, publish: () => void): Promise<void> {
  if (control?.refresh) await control.refresh();
  const commit = () => {
    assertCurrent();
    publish();
    requireSynchronous(control?.complete?.());
  };
  commit();
}

/** The secrets the consent dialog collected, each for a reference the release declared. */
function secretsOf(value: unknown, release: InstalledRelease): Secret[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('密钥的格式不对');
  return value.map((item): Secret => {
    const { name, header, value: secret } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || typeof header !== 'string' || typeof secret !== 'string') throw new Error('密钥的格式不对');
    if (!(release.permissions.secretRefs ?? []).includes(name)) throw new Error('这个插件没有声明要用密钥「' + name + '」');
    return { name, header, value: secret };
  });
}

/** Start the selected installation, then expose it while the original enable still holds. */
async function enableInstalled(c: InstalledLifecycleContext, release: InstalledRelease, record: PluginInstanceRecord, grants: Grants): Promise<void> {
  const { platform } = c, { pluginId } = release;
  const { enable } = grants;
  const check = () => {
    if (c.closed()) throw new ActionError('actions.host_closed', '安装运行入口已关闭');
    enable?.assertCurrent();
    grants.assertCurrent?.();
    const current = c.recordFor(pluginId);
    if (!current) throw new ActionError('actions.provider_replaced', '原插件安装已变化，请重新查看');
    return current;
  };
  check();
  if (enable && record.state !== 'disabled') throw pluginErrors.state_invalid('只能启用已停用的项目签名插件');
  const approved = c.approvedFor(pluginId);
  const installed: InstalledRelease = enable ? release : c.releaseFor(pluginId) ?? release;
  if (!approved) throw new Error('找不到此安装的批准记录，请先卸载并重新确认安装');
  // Restore the verified definition for a cold entry. An exact enable uses the existing record and its current grants.
  if ((!enable && record.state !== 'running') || !platform.supervisor.manifest(pluginId)) {
    const definition = c.definition(installed, approved); platform.runtime.register(definition);
    await platform.start([{ definition, grants: record.grants, enabled: false }], { assertCurrent: enable ? check : grants.assertCurrent });
  }
  grants.assertCurrent?.();
  // The Runtime registers a code package's actions as it starts it. An enable refused after that start committed (the caller's authority ended
  // while it ran) takes the start back as a refusal at the last checks below does (user decision 2026-11-28): the installation is off here
  // again and offers no action. A start a newer change already replaced or stopped is that change's, and is left as it is.
  const state = await withPendingPluginEnable(enable ? record.installation_generation : undefined,
    () => platform.supervisor.enable(pluginId, enable && { ...enable, assertCurrent: check })).catch(async (error: unknown) => {
    const started = enable && platform.runtime.get(record.install_id);
    if (started && started.state === 'running' && started.installation_generation === record.installation_generation
      && !(error instanceof ActionError && error.code === 'actions.provider_replaced')) {
      c.withdraw(pluginId); platform.supervisor.revoke(pluginId);
      await platform.runtime.stop(record.install_id).catch(() => { /* the refusal stays what the caller is told */ });
      c.registerPrompts(installed, 'disabled');
    }
    throw error;
  });
  if (state.status !== 'running') {
    // The Runtime exposes a code package's actions while it starts it: what refused them is this installation's error in the settings too.
    // A start the platform refused (a structured refusal, such as the registry refusing the actions) leaves the installation off again, not
    // crashed, so the person can switch it on once more; a start the plugin's own entrypoint failed stays crashed, and its recovery budget
    // and quarantine decide from there.
    if (state.message && !c.recoveryErrors.has(pluginId)) c.recoveryErrors.set(pluginId, state.message);
    const entrypointCrashed = platform.runtime.get(record.install_id)?.last_error_code === 'plugin.executor_failed';
    if (!entrypointCrashed && c.recordFor(pluginId)) {
      c.withdraw(pluginId); platform.supervisor.revoke(pluginId);
      await platform.runtime.stop(record.install_id).catch((error: unknown) => {
        if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
      });
    }
    throw new Error('启用没有完成：' + (c.recoveryErrors.get(pluginId) ?? ''));
  }
  const generation = enable && platform.supervisor.generation(pluginId);
  const assertRunning = enable && (() => {
    if (check().state !== 'running' || generation === undefined || generation !== platform.supervisor.generation(pluginId))
      throw new ActionError('actions.provider_replaced', '原插件已退出运行，请重新查看');
  });
  try {
    if (enable) await enable.beforeEffect();
    await c.expose(installed, undefined, enable && assertRunning && { beforeEffect: enable.beforeEffect, assertCurrent: assertRunning });
    if (enable) await enable.beforeEffect();
    assertRunning?.();
  } catch (error) {
    // An enable refused at its last checks takes back at once what it started and published here (user decision 2026-11-28): the actions it
    // offered to the catalog and to Agents go, and the installation is off in this partition again, exactly as before the enable. Only this
    // enable's own activation is taken back; one that has since been replaced belongs to whoever replaced it.
    if (enable && generation !== undefined && platform.supervisor.generation(pluginId) === generation) {
      c.withdraw(pluginId);
      platform.supervisor.revoke(pluginId);
      await platform.runtime.stop(record.install_id).catch(() => { /* the refusal stays what the caller is told */ });
      c.registerPrompts(installed, 'disabled');
    }
    throw error;
  }
  c.registerPrompts(installed, 'enabled'); c.recoveryErrors.delete(pluginId);
}

/**
 * The context with the platform this plugin runs on: a package that keeps a library in each partition runs as its own (package, partition)
 * instance (ruling (b), batch 109-3), opened here before anything acts on it; every other package on the partition's platform.
 */
export async function onPlatformOf(c: InstalledLifecycleContext, pluginId: string, installId: string, manifest: PluginManifest | undefined): Promise<InstalledLifecycleContext> {
  return c.platformOf ? { ...c, platform: await c.platformOf(pluginId, installId, manifest) } : c;
}

export function installedLifecycle(c: InstalledLifecycleContext): InstalledLifecycle {
  return async (action, release, input) => {
    const record = c.recordFor(release.pluginId, action === 'uninstall');
    const manifest = action === 'install' || !record ? release.packaged.manifest : c.installedManifest?.(record) ?? release.packaged.manifest;
    const installId = record?.install_id ?? (release.packaged ? installIdentity(release.packaged.manifest) : '');
    return lifecycleOn(await onPlatformOf(c, release.pluginId, installId, manifest))(action, release, input);
  };
}

function lifecycleOn(c: InstalledLifecycleContext): InstalledLifecycle {
  const { platform } = c;
  /**
   * `attempt`: this is the cleanup of an install that did not finish, not the person's uninstall; `earlier` is the
   * uninstalled record that install replaced, if there was one (a first-ever install has none). Plugin Runtime is asked
   * first. When it says the row is no longer that install's (another install has replaced it, or the person uninstalled
   * it meanwhile), the prompts, secrets, scheduled work and data under this plugin belong to that install or to that
   * choice and none of it is touched (false). A failed take-back still cleans up what the Host holds, then reports itself.
   */
  const uninstall = async (release: Pick<InstalledRelease, 'pluginId'>, record: PluginInstanceRecord, keepData: boolean | undefined, attempt?: { earlier?: PluginInstanceRecord }): Promise<boolean> => {
    let undone: unknown;
    if (attempt) {
      try { await platform.runtime.abandonInstall(record, attempt.earlier); } catch (failure) {
        if ((failure as { code?: unknown } | null)?.code === 'plugin.install_replaced') return false;
        undone = failure;
      }
    }
    c.withdraw(release.pluginId); platform.supervisor.revoke(release.pluginId);
    if (!attempt) {
      await removeEverywhere(c, release.pluginId, () => removeInstallation(c, release.pluginId, record, keepData));
      return true;
    }
    if (undone) throw undone;
    await cleanUpInstallation(c, release.pluginId, { ...record, retain_private_data: keepData === true });
    return true;
  };
  /**
   * A confirmed install is a fresh installation, even if the Supervisor still remembers the revocation of an earlier
   * one. The data an uninstall kept follows the rules of Plugin Runtime; only the person's word (`discardKeptData`)
   * drops it. An install that does not finish is taken back: the uninstalled record it replaced returns exactly as it
   * was (version, digest, installation generation, kept-data flag) and so does the data that record kept, so the next
   * install is asked the same question and nothing blocks a retry or an enable. What the cleanup itself cannot undo is
   * reported with the error that started it. An install that another one has replaced meanwhile, or that the person
   * uninstalled meanwhile, has nothing of its own left to undo: the cleanup stops at once and the newer install keeps its
   * data, secrets, approval and running code, and the person's choice about the data stands.
   */
  const install = async (release: InstalledRelease, grants: Grants) => {
    const pluginId = release.pluginId, secrets = secretsOf(grants.secrets, release), packaged = release.packaged;
    if (!packaged) throw pluginErrors.definition_conflict('只能安装签名的安装包');
    // Install means grant (user decision 2026-11-28): the person's one consent gives every permission its Manifest declares, named here so
    // the supervisor sees a consent and not a default.
    const definition = c.definition(release, release.permissions);
    const declared = definition.manifest.permissions.map(item => item.permission);
    const entry = { definition, grants: [...new Set(declared)] };
    const found = platform.runtime.list().find(item => item.plugin_id === pluginId && item.publisher_signature === entry.definition.manifest.publisher.signature);
    const earlier = found?.state === 'uninstalled' ? found : undefined, kept = earlier?.retain_private_data === true;
    if (grants.expectedKeptGeneration !== undefined && (!kept || earlier?.installation_generation !== grants.expectedKeptGeneration))
      throw pluginErrors.preview_unknown('卸载时保留的数据已经变化，请重新查看安装包');
    const discard = grants.expectedKeptGeneration !== undefined || grants.discardKeptData === true;
    const before = earlier && kept ? c.privateStorage.snapshotInstallationData(earlier.install_id) : undefined;
    const assertCurrent = () => {
      if (c.closed() || grants.scopeOpen?.() === false) throw new ActionError('actions.host_closed', '原插件安装范围已经关闭');
      grants.assertCurrent?.();
    };
    assertCurrent();
    const staged: { restore(): void; close?(): void }[] = [];
    let candidate: PluginInstanceRecord | undefined;
    const stageDiscard = (previous: PluginInstanceRecord) => {
      const database = c.discardDatabase(previous, packaged.manifest);
      if (database) staged.push(database);
      staged.push(stageOwnerFiles(ownerFilesRoot(c.home, c.project_id), previous.install_id));
      // The discarded installation is installed nowhere, so the image slots it kept in the Home (S-91, keyed by plugin UUID) go whichever scope installs again.
      staged.push(stagePluginImageBindings(c.home, previous.plugin_id));
      if (c.project_id !== null) staged.push(stageOwnerFiles(ownerFilesRoot(c.home, null), previous.install_id));
      c.privateStorage.deleteInstallationData(previous.install_id);
    };
    let startedGeneration: number | undefined;
    const activationChanged = () => platform.supervisor.generation(pluginId) !== startedGeneration;
    const discardCtx = kept && earlier && discard ? currentDiscardCleanup() : undefined;
    let standaloneCleanupError: unknown;
    try {
      const { install } = platform.runtime.install({ ...entry, deployment: 'local', ...(discard ? { discard_kept_data: true } : {}) }, stageDiscard);
      candidate = install;
      for (const secret of secrets) c.secrets.save(install.install_id, secret);
      c.storage.set(APPROVED_KEY + pluginId, JSON.stringify(release.permissions));
      await platform.start([entry], { assertCurrent });
      assertCurrent();
      const state = platform.supervisor.state(pluginId)?.code === 'plugin.revoked' ? await platform.supervisor.enable(pluginId) : platform.supervisor.state(pluginId);
      if (state?.status !== 'running') throw new ActionError('actions.execution_failed', '安装没有完成：' + (state?.message ?? '插件未能启动'), { details: { install_phase: 'start' } });
      assertCurrent();
      startedGeneration = platform.supervisor.generation(pluginId);
      const verifyCommit = () => {
        assertCurrent();
        const current = c.recordFor(pluginId);
        const changed = activationChanged();
        // Settings may stop the same installed release. A dependent owner's write still needs the original activation.
        const keptDisabled = changed && current?.state === 'disabled';
        if (!current || !sameInstalledRelease(install, current) || (current.state !== 'running' && !keptDisabled) || (changed && grants.complete)) {
          throw new ActionError('actions.provider_replaced', '原插件安装或启用状态已变化，请重新查看');
        }
      };
      const publish = () => {
        if (activationChanged()) return;
        c.registerPrompts(release, 'enabled');
        c.recoveryErrors.delete(pluginId);
      };
      if (kept && earlier && discard) {
        // Clear retained records after replacement startup succeeds and before exposure so no live caller can race under the same install_id.
        // One read of the Home's installations for this clean-up's decisions (B27-UN-02), made when it runs.
        const clearRecords = () => forgetRetainedInstallationRecords(c.home, c.project_id, earlier, readHolders(c.home, earlier.install_id), { excludeScopes: discardCtx?.excludeScopes });
        if (discardCtx) discardCtx.preExpose.push(clearRecords);
        if (discardCtx) await flushPreExposeDiscardCleanup();
        else { try { await clearRecords(); } catch (err) { standaloneCleanupError = err; } }
        await c.expose(release, 'caller');
        await finishInstalledPackage(grants, verifyCommit, publish);
      } else {
        // Exposure leaves cleanup to the install owner, as it does for a version switch.
        if (discardCtx) await flushPreExposeDiscardCleanup();
        await c.expose(release, 'caller');
        await finishInstalledPackage(grants, verifyCommit, publish);
      }
    } catch (error) {
      // A separate stop or enable can run during exposure. Leave that later activation choice standing.
      if (startedGeneration !== undefined && activationChanged()) {
        for (const part of staged) part.close?.();
        throw error;
      }
      const unfinished: unknown[] = [];
      let ours = true;
      if (candidate) {
        try { ours = await uninstall(release, candidate, kept, { earlier }); } catch (failure) { unfinished.push(failure); }
        // The take-back may have yielded while another install became current.
        ours = ours && (!earlier || sameInstalledRelease(earlier, platform.runtime.get(candidate.install_id)));
      }
      if (ours) {
        for (const part of staged.splice(0).reverse()) {
          try {
            part.restore();
            part.close?.();
          } catch (failure) { unfinished.push(failure); }
        }
        if (before && earlier && (candidate || discard)) {
          try { c.privateStorage.restoreInstallationData(earlier.install_id, before); } catch (failure) { unfinished.push(failure); }
        }
      }
      if (!ours) for (const part of staged) part.close?.();
      if (!unfinished.length) throw error;
      const said = (value: unknown) => value instanceof Error ? value.message : String(value);
      throw new AggregateError([error, ...unfinished], said(error) + '（撤销这次安装时也没有做完：' + unfinished.map(said).join('；') + '）', { cause: error });
    }
    if (kept && earlier && discard) {
      const clear = async () => {
        const results = await Promise.allSettled([
          ...(standaloneCleanupError !== undefined ? [async () => { throw standaloneCleanupError; }] : []),
          ...staged.map(part => () => part.close?.()),
        ].map(async remove => remove()));
        const failed = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (failed.length) throw new AggregateError(failed, '部分旧数据未能删除');
      };
      if (grants.afterInstall) grants.afterInstall(clear);
      else await clear();
    }
  };
  /**
   * A signed package is replaced by a newer package of the same plugin and publisher, and by nothing else (BL-623). The person's confirmation approves exactly
   * the permissions the new package asks for. A switched-off installation is not registered with the Supervisor after a restart; the version moves under the new
   * definition all the same and never starts it, as for any switched-off plugin.
   */
  const upgradePackage = async (release: InstalledRelease, record: PluginInstanceRecord, grants: Grants) => {
    const pluginId = release.pluginId;
    if (record.execution !== 'sandbox' || !release.packaged) throw pluginErrors.definition_conflict('已装的插件和这个包不是同一种来源，不能互相替换：先卸载，再装');
    if (record.state === 'quarantined') throw new Error('插件多次启动失败，已被隔离，不能升级：请先卸载并保留数据，再重新安装');
    const installed = c.releaseFor(pluginId), approved = c.approvedFor(pluginId);
    if (!installed?.packaged) throw new Error(c.recoveryErrors.get(pluginId) ?? '找不到已安装版本的包，不能升级');
    if (!approved) throw new Error('找不到此安装的批准记录，请先卸载并重新确认安装');
    const next = release.packaged.manifest;
    assertUpgradeOf(next, record.version);
    return changeInstalledVersion(c, release, record, release.permissions, secretsOf(grants.secrets, release), grants);
  };
  return async (action, release, input) => {
    if (c.closed()) throw new Error('安装运行入口已关闭');
    const grants = (input ?? {}) as Grants, pluginId = release.pluginId, consent = grants.consent === true, record = c.recordFor(pluginId, action === 'uninstall');
    if (grants.expectedKeptGeneration !== undefined && action !== 'install') throw pluginErrors.preview_unknown('安装已经变化，请重新查看安装包');
    if (action === 'install') {
      if (record) throw new Error('这个插件已经安装，可以直接打开或升级');
      if (!consent) throw new Error('安装前请确认插件要使用的权限');
      return install(release, grants);
    }
    if (!record) throw new Error('这个插件还没有安装');
    if (action === 'upgrade') return upgradePackage(release, record, grants);
    grants.assertCurrent?.();
    if (action === 'disable') {
      c.withdraw(pluginId); platform.supervisor.revoke(pluginId);
      // The Runtime records the switch-off of a crashed or never-started installation as disabled; it refuses a quarantined one, which stays quarantined and is off all the same.
      await platform.runtime.stop(record.install_id).catch((error: unknown) => {
        if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
      });
      c.registerPrompts(c.releaseFor(pluginId) ?? release, 'disabled'); return;
    }
    if (action === 'enable') return enableInstalled(c, release, record, grants);
    if (action === 'uninstall') {
      await uninstall(release, record, record.state === 'uninstalled' ? undefined : grants.keepData === true);
      return;
    }
    // An installation moves to a newer package and nowhere else: there is no way back to an earlier version, and nothing else to ask for.
    action satisfies never;
    throw pluginErrors.state_invalid('已装的插件不能回到旧版本：先卸载，再装要用的那个包');
  };
}

/**
 * What the Host holds of one installation besides Plugin Runtime's row, let go once the row is a tombstone (BL-915): its secrets, what the Host
 * remembers of it (prompts, code), its private data when the person chose not to keep it, and its approval. Run inside the Runtime's lock, after
 * the executor's own clean-up; every step can be run again.
 */
async function cleanUpInstallation(c: InstalledLifecycleContext, pluginId: string, record: PluginInstanceRecord): Promise<void> {
  c.secrets.remove(record.install_id);
  await c.forget(pluginId, record.install_id);
  if (!record.retain_private_data) {
    c.privateStorage.deleteInstallationData(record.install_id);
    c.discardPartitionLibraries?.(record);
  }
  c.storage.delete(APPROVED_KEY + pluginId);
  c.recoveryErrors.delete(pluginId);
}

/** Plugin Runtime writes the tombstone (`plugin.uninstall_cleanup_pending` until the clean-up is done) and runs the Host's clean-up under the installation's lock. */
async function removeInstallation(c: InstalledLifecycleContext, pluginId: string, record: PluginInstanceRecord, keepData: boolean | undefined,
  target?: PluginUninstallTarget, assertCurrent?: () => void): Promise<PluginRetainedItem[]> {
  return await collectRetained(c.project_id, record.install_id, async () => { await c.platform.runtime.uninstall(record.install_id, { ...keepData === undefined ? {} : { retain_private_data: keepData }, ...target ? { expected: target } : {},
    cleanup: updated => cleanUpInstallation(c, pluginId, updated), ...assertCurrent ? { assertCurrent } : {} }); });
}

/**
 * Takes off a signed sandbox installation from its trusted row alone (BL-915): its package is not read, imported or started, so one that is gone or
 * altered comes off like any other. The row is the one the person's request names (`target`), and still that row under the lock: an installation
 * that has been reinstalled or upgraded since is not touched (`plugin.install_replaced`). An uninstall whose clean-up did not finish is retried
 * with its first data choice (`keepData` undefined, or the same); a finished one answers as it is. A standing 常开 agreement refuses first.
 * Answers what its owners kept that they would otherwise have taken off, and why; nothing for a replay.
 */
export async function uninstallInstalledRecord(given: InstalledLifecycleContext, pluginId: string, input: { keepData?: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }): Promise<PluginRetainedItem[]> {
  if (given.closed()) throw new Error('安装运行入口已关闭');
  const found = given.recordFor(pluginId, true);
  // Its own instance is opened for the take-off as for any other action, from the trusted row; a package that cannot be read runs on the partition's platform.
  const c = found ? await onPlatformOf(given, pluginId, found.install_id, given.installedManifest?.(found)) : given;
  const { target } = input, live = c.recordFor(pluginId, true);
  // The same request again after it finished: the tombstone it named, answered as it is by the Runtime, nothing withdrawn or cleaned twice.
  const record = live ?? (target ? c.platform.runtime.list().find(item => item.install_id === target.install_id && item.plugin_id === pluginId && item.state === 'uninstalled') : undefined);
  if (!record || record.execution !== 'sandbox') throw pluginErrors.state_invalid('这里没有从签名的包装进来的这个插件');
  // Asked again under the Runtime's lock; asked here first so that nothing of a newer installation is withdrawn on an old request's account.
  if (target && (target.install_id !== record.install_id || target.installation_generation !== record.installation_generation || target.version !== record.version || target.manifest_digest !== record.manifest_digest)) {
    throw pluginErrors.install_replaced('要卸载的已不是这次安装：它已经被重装或升级，请刷新后再试');
  }
  if (!live) return await removeInstallation(c, pluginId, record, undefined, target, input.assertCurrent);
  input.assertCurrent?.();
  c.withdraw(pluginId); c.platform.supervisor.revoke(pluginId);
  const keepData = record.state === 'uninstalled' ? input.keepData : input.keepData === true;
  return await removeEverywhere(c, pluginId, () => removeInstallation(c, pluginId, record, keepData, target, input.assertCurrent));
}

/**
 * The person's uninstall takes off the Home's one installation, whichever partition it is asked from (batch 109-3): its instances in the other
 * partitions stop first and, once it is off, let it go there too, so no project keeps offering it. One that was refused starts there again.
 */
async function removeEverywhere<T>(c: InstalledLifecycleContext, pluginId: string, remove: () => Promise<T>): Promise<T> {
  await c.beforeInstallationChange?.(pluginId);
  try {
    return await remove();
  } finally {
    await c.afterInstallationChange?.(pluginId);
  }
}

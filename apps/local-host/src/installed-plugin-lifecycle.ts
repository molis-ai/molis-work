/**
 * What a person can do to a plugin installed from a package, in a project or in the Home: install, upgrade, switch off and on,
 * uninstall. A plugin the studio made is installed from its package like any other (PG-083). Plugin Runtime owns the installation facts, including
 * the permissions the person confirmed; this adds what only the Host knows around them: the data an uninstall kept, the prompts and the actions
 * the plugin shows. An action that does not finish leaves none of that behind.
 */
import { openAssetBlobStore } from '@molis-ai/molis-work-storage';
import { withPendingPluginEnable } from './plugin-instructions.js';
import { ActionError, requireSynchronous } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginErrors, type PluginManifest, type PluginDefinition, type PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginRetainedItem, PluginUninstallTarget } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { discardPartitionLibraries } from './partition-plugin-assembly.js';
import { collectRetained } from './uninstall-retained.js';
import { hasStoredPackage, sameInstalledRelease, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import { installIdentity, pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import type { PluginPlatform } from './plugin-platform.js';
import type { SqlitePluginPrivateStorage } from '@molis-ai/molis-work-plugin-runtime';
import { hostLog } from './host-log.js';
import { existingPartitionPluginHost, installationChanged, installationMarked } from './partition-plugin-host.js';

/** What the install lifecycle uses of a platform: a project's, or the Home's (BL-628). */
export type InstalledPluginPlatform = Pick<PluginPlatform, 'runtime' | 'supervisor' | 'start' | 'consents' | 'upgrade'>;
/** `release` is one read from a package (`packaged`); the Runtime's row says what is installed. */
export type InstalledLifecycle = (action: 'install' | 'upgrade' | 'disable' | 'enable' | 'uninstall', release: InstalledRelease, grants?: unknown) => Promise<void>;
import type { RecoveryErrors } from './installed-recovery-errors.js';

/** The one item, or none when there are none or several: a retry never picks among rows it cannot tell apart. */
export const onlyOne = <Item>(items: readonly Item[]): Item | undefined => items.length === 1 ? items[0] : undefined;

export interface InstalledLifecycleContext {
  platform: InstalledPluginPlatform;
  readonly home: string;
  readonly library: string | null;
  /** The place installations come off here: the project, or the Home (null); what an uninstall's owners note what they kept under (BL-915). */
  project_id: string | null;
  privateStorage: Pick<SqlitePluginPrivateStorage, 'deleteInstallationData'>;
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
  recoveryErrors: RecoveryErrors;
  closed(): boolean;
  recordFor(pluginId: string, retryUninstall?: boolean): PluginInstanceRecord | undefined;
  releaseFor(pluginId: string): InstalledRelease | undefined;
  definition(release: InstalledRelease): PluginDefinition;
  expose(release: InstalledRelease, onFailure?: 'caller', control?: Pick<EnableControl, 'beforeEffect' | 'assertCurrent'>): Promise<void>;
  withdraw(pluginId: string): void;
  registerPrompts(release: InstalledRelease, state: 'enabled' | 'disabled'): void;
  /** Reminders and scheduled operations of one installation stop with it. */
  /** What the Host remembers of an uninstallation: its prompts and its code. */
  forget(pluginId: string, installId: string): void | Promise<void>;
}

type EnableControl = NonNullable<Parameters<InstalledPluginPlatform['supervisor']['enable']>[1]>;
type Grants = InstalledPackageControl & { consent?: unknown; keepData?: unknown; enable?: EnableControl; onEnabled?: () => Promise<void> };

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
  if (enable && record.state !== 'disabled') throw pluginErrors.state_invalid('只能启用已停用的项目插件');
  const installed: InstalledRelease = enable ? release : c.releaseFor(pluginId) ?? release;
  // Restore the verified definition for a cold entry. An exact enable uses the existing record and its current grants.
  if ((!enable && record.state !== 'running') || !platform.supervisor.manifest(pluginId)) {
    const definition = c.definition(installed); platform.runtime.register(definition);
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
   * it meanwhile), the prompts, scheduled work and data under this plugin belong to that install or to that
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
   * one. The data an uninstall kept belongs to the plugin's UUID (decision 70): the install takes it over. An install that does not finish is
   * taken back: the uninstalled record it replaced returns exactly as it
   * was (digest, installation generation, kept-data flag) and so does the data that record kept, so the next
   * install is asked the same question and nothing blocks a retry or an enable. What the cleanup itself cannot undo is
   * reported with the error that started it. An install that another one has replaced meanwhile, or that the person
   * uninstalled meanwhile, has nothing of its own left to undo: the cleanup stops at once and the newer install keeps its
   * data and running code, and the person's choice about the data stands.
   */
  const install = async (release: InstalledRelease, grants: Grants) => {
    const pluginId = release.pluginId, packaged = release.packaged;
    if (!packaged) throw pluginErrors.definition_conflict('只能安装插件包');
    // Install means grant (user decision 2026-11-28): the person's one consent gives every permission its Manifest declares, named here so
    // the supervisor sees a consent and not a default.
    const definition = c.definition(release);
    const declared = definition.manifest.permissions.map(item => item.permission);
    const entry = { definition, grants: [...new Set(declared)] };
    const found = platform.runtime.list().find(item => item.plugin_id === pluginId);
    const earlier = found?.state === 'uninstalled' ? found : undefined, kept = earlier?.retain_private_data === true;
    const assertCurrent = () => {
      if (c.closed() || grants.scopeOpen?.() === false) throw new ActionError('actions.host_closed', '原插件安装范围已经关闭');
      grants.assertCurrent?.();
    };
    assertCurrent();
    let candidate: PluginInstanceRecord | undefined;
    let startedGeneration: number | undefined;
    const activationChanged = () => platform.supervisor.generation(pluginId) !== startedGeneration;
    try {
      const { install } = platform.runtime.install({ ...entry, deployment: 'local' });
      candidate = install;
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
      await c.expose(release, 'caller');
      await finishInstalledPackage(grants, verifyCommit, publish);
    } catch (error) {
      // A separate stop or enable can run during exposure. Leave that later activation choice standing.
      if (startedGeneration !== undefined && activationChanged()) throw error;
      const unfinished: unknown[] = [];
      if (candidate) {
        try { await uninstall(release, candidate, kept, { earlier }); } catch (failure) { unfinished.push(failure); }
      }
      if (!unfinished.length) throw error;
      const said = (value: unknown) => value instanceof Error ? value.message : String(value);
      throw new AggregateError([error, ...unfinished], said(error) + '（撤销这次安装时也没有做完：' + unfinished.map(said).join('；') + '）', { cause: error });
    }
  };
  /**
   * A person can confirm different package content for the same UUID (BL-623). Their confirmation approves exactly
   * the permissions the new package asks for. A switched-off installation is not registered with the Supervisor after a restart; the version moves under the new
   * definition all the same and never starts it, as for any switched-off plugin.
   */
  const upgradePackage = async (release: InstalledRelease, record: PluginInstanceRecord, grants: Grants) => {
    const pluginId = release.pluginId;
    if (!hasStoredPackage(record) || !release.packaged) throw pluginErrors.definition_conflict('已装的插件和这个包不是同一种来源，不能互相替换：先卸载，再装');
    if (record.state === 'quarantined') throw new Error('插件多次启动失败，已被隔离，不能升级：请先卸载并保留数据，再重新安装');
    if (release.digest === record.package_digest) throw pluginErrors.upgrade_required('这个包的内容与当前安装相同');
    if (grants.consent !== true) throw pluginErrors.upgrade_required('插件包内容已改变，请先确认替换');
    const installed = c.releaseFor(pluginId);
    if (!installed?.packaged) throw new Error(c.recoveryErrors.get(pluginId) ?? '找不到已安装版本的包，不能升级');
    return changeInstalledVersion(c, release, record, grants);
  };
  return async (action, release, input) => {
    if (c.closed()) throw new Error('安装运行入口已关闭');
    const grants = (input ?? {}) as Grants, pluginId = release.pluginId, consent = grants.consent === true, record = c.recordFor(pluginId, action === 'uninstall');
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
    if (action === 'enable') {
      const releaseHold = c.project_id ? existingPartitionPluginHost(c.home)?.holdInstall(pluginId, c.project_id) : undefined;
      try {
        await enableInstalled(c, release, record, grants);
        await grants.onEnabled?.();
      } finally { releaseHold?.(); }
      return;
    }
    if (action === 'uninstall') {
      await uninstall(release, record, record.state === 'uninstalled' ? undefined : grants.keepData === true);
      return;
    }
    // A person can confirm an earlier package through the install preview. Rollback is internal to a failed replacement.
    action satisfies never;
    throw pluginErrors.state_invalid('请选择要替换的插件包并确认安装');
  };
}

/**
 * What the Host holds of one installation besides Plugin Runtime's row, let go once the row is a tombstone (BL-915): what the Host
 * remembers of it (prompts, code) and its private data when the person chose not to keep it. Run inside the Runtime's lock, after
 * the executor's own clean-up; every step can be run again.
 */
async function cleanUpInstallation(c: InstalledLifecycleContext, pluginId: string, record: PluginInstanceRecord): Promise<void> {
  await c.forget(pluginId, record.install_id);
  if (!record.retain_private_data) {
    // Its library in every partition, named for its UUID alone: what the Manifest declares now does not decide it (S-91). Checked first, so a
    // refusal leaves this clean-up unfinished with its private data still there, for the retry.
    discardPartitionLibraries(c.home, record.plugin_id);
    // The fixed versions it kept were recorded in those libraries: their content goes with them.
    openAssetBlobStore(c.home).releaseOwner(record.plugin_id);
    c.privateStorage.deleteInstallationData(record.install_id);
  }
  c.recoveryErrors.delete(pluginId);
}

/** Plugin Runtime writes the tombstone (`plugin.uninstall_cleanup_pending` until the clean-up is done) and runs the Host's clean-up under the installation's lock. */
async function removeInstallation(c: InstalledLifecycleContext, pluginId: string, record: PluginInstanceRecord, keepData: boolean | undefined,
  target?: PluginUninstallTarget, assertCurrent?: () => void): Promise<PluginRetainedItem[]> {
  return await collectRetained(c.project_id, record.install_id, async () => { await c.platform.runtime.uninstall(record.install_id, { ...keepData === undefined ? {} : { retain_private_data: keepData }, ...target ? { expected: target } : {},
    cleanup: updated => cleanUpInstallation(c, pluginId, updated), ...assertCurrent ? { assertCurrent } : {} }); });
}

/**
 * Takes off an installed package's installation from its trusted row alone (BL-915): its package is not read, imported or started, so one that is gone or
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
  if (!record || !hasStoredPackage(record)) throw pluginErrors.state_invalid('这里没有从包装进来的这个插件');
  // Asked again under the Runtime's lock; asked here first so that nothing of a newer installation is withdrawn on an old request's account.
  if (target && !sameInstalledRelease(target, record)) {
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

/** Runtime owns the replacement, and the confirmed permissions with it; this Host operation owns its exposure of the new release. */
async function changeInstalledVersion(c: InstalledLifecycleContext, release: InstalledRelease,
  record: PluginInstanceRecord, control?: InstalledPackageControl): Promise<void> {
  const assertStanding = () => {
    if (c.closed() || control?.scopeOpen?.() === false) throw new ActionError('actions.host_closed', '原插件安装范围已经关闭');
  };
  const assertAuthority = () => { control?.assertCurrent?.(); assertStanding(); };
  assertAuthority();
  const pluginId = release.pluginId, verb = '升级', off = record.state === 'disabled';
  const earlier = c.releaseFor(pluginId), next = c.definition(release);
  let epoch = off ? undefined : c.platform.supervisor.generation(pluginId);
  const ownsScope = () => !c.closed() && control?.scopeOpen?.() !== false && (off || c.platform.supervisor.generation(pluginId) === epoch);
  const same = (expected: PluginInstanceRecord, requireState = true) => {
    const current = c.recordFor(pluginId);
    return ownsScope() && !!current && sameInstalledRelease(expected, current) && (!requireState || current.state === expected.state);
  };
  if (!same(record)) throw new Error('插件安装已变化，请重新核对当前版本');
  await c.beforeInstallationChange?.(pluginId);
  const markInstallation = (mark: (home: string, installId: string) => void) => {
    try { mark(c.home, record.install_id); } catch (failure) { hostLog.warn('overview', 'mark_failed', failure, { install_id: record.install_id }); }
  };
  markInstallation(installationMarked);
  try { await switchVersion(); }
  finally {
    markInstallation(installationChanged);
    await c.afterInstallationChange?.(pluginId);
  }

  async function switchVersion(): Promise<void> {
    if (!off && earlier && !c.platform.supervisor.manifest(pluginId)) {
      const priorDef = c.definition(earlier);
      c.platform.runtime.register(priorDef);
      await c.platform.start([{ definition: priorDef, grants: record.grants }], { assertCurrent: assertAuthority });
      epoch = c.platform.supervisor.generation(pluginId);
    }
    // Stage 1: package upgrade / start (SLIM-14 Decision 70: no automatic rollback when upgrade() fails or the replacement fails to start).
    const state = await c.platform.upgrade(pluginId, next, { assertCurrent: assertAuthority, grants: next.manifest.permissions.map(item => item.permission) });
    const current = c.recordFor(pluginId);
    const moved = ownsScope() && current?.installation_generation === record.installation_generation && current.install_id === record.install_id
      && current.package_digest === release.digest && current.manifest_digest === pluginManifestDigest(next.manifest)
      ? current : undefined;
    if (!moved || (off ? moved.state !== 'disabled' : state?.status !== 'running')) {
      throw new ActionError('actions.execution_failed', verb + '没有完成：' + (state?.message ?? '插件未能启动'), { details: { install_phase: 'start' } });
    }
    // Stage 2: post-start exposure & transactional commit (C-09 cancel-before-commit & QEA-118/QEA-119 rollback if commit fails after upgrade succeeded).
    try {
      if (c.closed()) throw new Error('安装运行入口已关闭，不能保存切换结果');
      assertAuthority();
      if (!off) await c.expose(release, 'caller');
      await finishInstalledPackage(control, () => {
        assertAuthority();
        if (!same(moved)) throw new ActionError('actions.provider_replaced', '插件安装已变化，不能继续采用旧切换结果');
      }, () => {
        c.registerPrompts(release, off ? 'disabled' : 'enabled');
        c.recoveryErrors.delete(pluginId);
      });
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'actions.provider_replaced') throw error;
      if (!same(moved)) throw error;
      const failures: unknown[] = [];
      if (earlier) {
        try {
          const original = c.definition(earlier);
          const restoredState = await c.platform.upgrade(pluginId, original, { grants: record.grants });
          const restored = c.recordFor(pluginId);
          if (!restored || !same(restored) || restored.install_id !== record.install_id || restored.installation_generation !== record.installation_generation
            || restored.package_digest !== record.package_digest || restored.manifest_digest !== record.manifest_digest
            || restored.state !== (off ? 'disabled' : 'running') || (!off && restoredState?.status !== 'running')) {
            throw new Error('原插件版本尚未恢复，请核对当前安装');
          }
          if (!off) await c.expose(earlier, 'caller');
          if (!same(restored)) throw new Error('原安装已变化，不能继续写入恢复结果');
          c.registerPrompts(earlier, off ? 'disabled' : 'enabled');
        } catch (failure) { failures.push(failure); }
      } else {
        failures.push(new Error('原发行物当前不可读，不能自动恢复原版本'));
      }
      if (!failures.length) throw error;
      throw new AggregateError([error, ...failures], '版本切换没有完成；原版本恢复仍需核对', { cause: error });
    }
  }
}

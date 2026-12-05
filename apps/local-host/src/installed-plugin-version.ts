import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { sameInstalledRelease, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import { pluginErrors, type PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import { finishInstalledPackage, type InstalledLifecycleContext } from './installed-plugin-lifecycle.js';
import { withSurfaceRestoration } from './surface-installation.js';
import { logInstalledUpgradeRefusal } from './home-unavailable-owners.js';
import { hostLog } from './host-log.js';
import { installationChanged, installationMarked } from './partition-plugin-host.js';

/** Runtime owns the version switch, and the confirmed permissions with it; this Host operation owns its exposure of the new release. */
export async function changeInstalledVersion(c: InstalledLifecycleContext, release: InstalledRelease,
  record: PluginInstanceRecord, control?: InstalledPackageControl): Promise<void> {
  const assertStanding = () => {
    if (c.closed() || control?.scopeOpen?.() === false) throw new ActionError('actions.host_closed', '原插件安装范围已经关闭');
  };
  const assertAuthority = () => { control?.assertCurrent?.(); assertStanding(); };
  assertAuthority();
  const pluginId = release.pluginId, verb = '升级', off = record.state === 'disabled';
  const earlier = c.releaseFor(pluginId), next = c.definition(release);
  const epoch = off ? undefined : c.platform.supervisor.generation(pluginId);
  const ownsScope = () => !c.closed() && control?.scopeOpen?.() !== false && (off || c.platform.supervisor.generation(pluginId) === epoch);
  const same = (expected: PluginInstanceRecord, requireState = true) => {
    const current = c.recordFor(pluginId);
    return ownsScope() && !!current && sameInstalledRelease(expected, current) && (!requireState || current.state === expected.state)
      && current.publisher_id === expected.publisher_id && current.publisher_signature === expected.publisher_signature;
  };
  if (!same(record)) throw new Error('插件安装已变化，请重新核对当前版本');
  const previousManifest = earlier?.packaged?.manifest;
  const libraryVersionChanged = (scope: 'project' | 'home' | 'partition') => {
    const previous = previousManifest?.databases?.[scope], nextDatabase = next.manifest.databases?.[scope];
    return !!previous && !!nextDatabase && previous.version !== nextDatabase.version;
  };
  const partitionLibrariesMove = libraryVersionChanged('partition');
  const databaseVersionChanged = partitionLibrariesMove || libraryVersionChanged('project') || libraryVersionChanged('home');
  const assertScope = () => {
    assertStanding();
    if (databaseVersionChanged && !ownsScope()) throw new ActionError('actions.provider_replaced', '原插件的启用状态已变更，请重新查看');
  };
  const assertCurrent = () => { control?.assertCurrent?.(); assertScope(); };
  // A partition library that changes version moves in every partition that has one at the Runtime's commit point (ruling (a): the executor's
  // `commitDatabaseUpgrade`), all or nothing. The package's instances in the other partitions hold their libraries open, so they stop first, and
  // start again afterwards: on the new version when the switch went through, on the earlier one when it was refused.
  // The switch is the Home's one installation's, whichever partition asks for it (batch 109-3): with or without a library to move, the package's
  // instances in the other partitions stop first and follow it afterwards, so none of them keeps offering the earlier version.
  await c.beforeInstallationChange?.(pluginId);
  // Gone through or refused, the package's libraries may hold what this switch wrote: the overview reads them again (113 item 20 S2). The
  // mark goes down before the switch, and only the mark, so it is still there at the Runtime's commit: a Host that stops between the commit
  // and the read after it reads them again when it next opens the partition.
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
  let moved: PluginInstanceRecord | undefined;
  try {
    const state = await c.platform.upgrade(pluginId, next, { assertCurrent, previousManifest,
      assertCommitted: databaseVersionChanged ? assertScope : undefined });
    const current = c.recordFor(pluginId);
    if (ownsScope() && current?.installation_generation === record.installation_generation && current.install_id === record.install_id
      && current.version === next.manifest.version && current.manifest_digest === pluginManifestDigest(next.manifest)) moved = current;
    if (!moved || (off ? moved.state !== 'disabled' : state?.status !== 'running')) {
      if (databaseVersionChanged && state?.status === 'failed' && state.code) throw new ActionError(state.code, state.message ?? verb + '没有完成', { details: { install_phase: state.code === 'plugin.upgrade_activation_failed' ? 'start' : 'install' } });
      throw new ActionError('actions.execution_failed', verb + '没有完成：' + (state?.message ?? '插件未能启动'), { details: { install_phase: 'start' } });
    }
    if (c.closed()) throw new Error('安装运行入口已关闭，不能保存切换结果');
    if (databaseVersionChanged) assertScope(); else assertCurrent();
    if (!off) await c.expose(release, 'caller');
    const candidate = moved;
    await finishInstalledPackage(control, () => {
      if (databaseVersionChanged) assertScope(); else assertCurrent();
      if (!same(candidate)) throw new ActionError('actions.provider_replaced', '插件安装已变化，不能继续采用旧切换结果');
    }, () => {
      c.registerPrompts(release, off ? 'disabled' : 'enabled');
      c.recoveryErrors.delete(pluginId);
    });
  } catch (error) {
    if ((error as { code?: unknown })?.code === 'actions.provider_replaced' && (!databaseVersionChanged || !ownsScope())) throw error;
    // The Supervisor can reject authority after the Runtime saved this candidate, before returning its receipt.
    const current = c.recordFor(pluginId);
    if (!moved && ownsScope() && current?.install_id === record.install_id
      && current.installation_generation === record.installation_generation && current.version === next.manifest.version
      && current.manifest_digest === pluginManifestDigest(next.manifest)) moved = current;
    if (!moved || !same(moved)) {
      if (databaseVersionChanged && current?.last_error_code && (current.state === 'disabled' || current.state === 'crashed') && current.manifest_digest === record.manifest_digest) {
        c.withdraw(pluginId);
        if (earlier) c.registerPrompts(earlier, 'disabled');
        c.recoveryErrors.set(pluginId, error);
        logInstalledUpgradeRefusal(c.home, pluginId, c.library, current.last_error_code);
      }
      throw error;
    }
    // SQL and the edition already share a commit. Do not return older code to this owner's new schema.
    if (databaseVersionChanged) {
      assertScope();
      c.withdraw(pluginId);
      const refusal = pluginErrors.upgrade_activation_failed('插件库已升级，新版本暂时无法使用', { install_phase: 'start' });
      if (moved.state === 'running') await c.platform.runtime.pauseAfterUpgrade(moved.install_id, moved.manifest_digest, assertScope);
      c.registerPrompts(release, 'disabled');
      c.recoveryErrors.set(pluginId, refusal);
      logInstalledUpgradeRefusal(c.home, pluginId, c.library, refusal.code);
      throw refusal;
    }
    const adopted = moved;
    const failures: unknown[] = [];
    if (earlier) {
      try {
        const original = c.definition(earlier);
        const state = await withSurfaceRestoration(original.manifest, record, c.project_id, c.platform.runtime, {
          ownsMoved: () => same(adopted, false),
          ownsRestored: () => same(record, false),
        }, () => c.platform.rollback(pluginId, original));
        const restored = c.recordFor(pluginId);
        if (!restored || !same(restored) || restored.install_id !== record.install_id || restored.installation_generation !== record.installation_generation
          || restored.version !== record.version || restored.manifest_digest !== record.manifest_digest || restored.state !== (off ? 'disabled' : 'running')
          || (!off && state?.status !== 'running')) throw new Error('原插件版本尚未恢复，请核对当前安装');
        if (!off) await c.expose(earlier, 'caller');
        if (!same(restored)) throw new Error('原安装已变化，不能继续写入恢复结果');
        c.registerPrompts(earlier, off ? 'disabled' : 'enabled');
      } catch (failure) { failures.push(failure); }
    } else failures.push(new Error('原发行物当前不可读，不能自动恢复原版本'));
    if (!failures.length) throw error;
    throw new AggregateError([error, ...failures], '版本切换没有完成；原版本恢复仍需核对', { cause: error });
  }
  // A committed database upgrade is already active. Check who can receive its result outside activation recovery.
  if (databaseVersionChanged) control?.assertCurrent?.();
  }
}

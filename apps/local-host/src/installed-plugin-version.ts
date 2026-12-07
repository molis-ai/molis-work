import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { sameInstalledRelease, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import type { PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import { finishInstalledPackage, type InstalledLifecycleContext } from './installed-plugin-lifecycle.js';
import { withSurfaceRestoration } from './surface-installation.js';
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
  let epoch = off ? undefined : c.platform.supervisor.generation(pluginId);
  const ownsScope = () => !c.closed() && control?.scopeOpen?.() !== false && (off || c.platform.supervisor.generation(pluginId) === epoch);
  const same = (expected: PluginInstanceRecord, requireState = true) => {
    const current = c.recordFor(pluginId);
    return ownsScope() && !!current && sameInstalledRelease(expected, current) && (!requireState || current.state === expected.state);
  };
  if (!same(record)) throw new Error('插件安装已变化，请重新核对当前版本');
  const previousManifest = earlier?.packaged?.manifest;
  // A plugin's libraries have one baseline (decision 70): the Runtime refuses new content whose libraries differ, so a replacement never moves one.
  // The replacement is the Home's one installation's, whichever partition asks for it (batch 109-3): the package's instances in the other
  // partitions stop first and follow it afterwards, so none of them keeps offering the earlier content.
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
    // A package installed in another partition (e.g. project-scoped in B) has no prior entry in this partition's fresh per-partition supervisor:
    // register the verified earlier release here before moving it so the supervisor owns the transition and rollback.
    if (!off && earlier && !c.platform.supervisor.manifest(pluginId)) {
      const priorDef = c.definition(earlier);
      c.platform.runtime.register(priorDef);
      await c.platform.start([{ definition: priorDef, grants: record.grants }], { assertCurrent: assertAuthority });
      epoch = c.platform.supervisor.generation(pluginId);
    }
    const state = await c.platform.upgrade(pluginId, next, { assertCurrent: assertAuthority, previousManifest, grants: next.manifest.permissions.map(item => item.permission) });
    const current = c.recordFor(pluginId);
    if (ownsScope() && current?.installation_generation === record.installation_generation && current.install_id === record.install_id
      && current.package_digest === release.digest && current.manifest_digest === pluginManifestDigest(next.manifest)) moved = current;
    if (!moved || (off ? moved.state !== 'disabled' : state?.status !== 'running')) {
      throw new ActionError('actions.execution_failed', verb + '没有完成：' + (state?.message ?? '插件未能启动'), { details: { install_phase: 'start' } });
    }
    if (c.closed()) throw new Error('安装运行入口已关闭，不能保存切换结果');
    assertAuthority();
    if (!off) await c.expose(release, 'caller');
    const candidate = moved;
    await finishInstalledPackage(control, () => {
      assertAuthority();
      if (!same(candidate)) throw new ActionError('actions.provider_replaced', '插件安装已变化，不能继续采用旧切换结果');
    }, () => {
      c.registerPrompts(release, off ? 'disabled' : 'enabled');
      c.recoveryErrors.delete(pluginId);
    });
  } catch (error) {
    if ((error as { code?: unknown })?.code === 'actions.provider_replaced') throw error;
    // The Supervisor can reject authority after the Runtime saved this candidate, before returning its receipt.
    const current = c.recordFor(pluginId);
    if (!moved && ownsScope() && current?.install_id === record.install_id
      && current.installation_generation === record.installation_generation && current.package_digest === release.digest
      && current.manifest_digest === pluginManifestDigest(next.manifest)) moved = current;
    if (!moved || !same(moved)) throw error;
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
          || !sameInstalledRelease(record, restored) || restored.state !== (off ? 'disabled' : 'running')
          || (!off && state?.status !== 'running')) throw new Error('原插件版本尚未恢复，请核对当前安装');
        if (!off) await c.expose(earlier, 'caller');
        if (!same(restored)) throw new Error('原安装已变化，不能继续写入恢复结果');
        c.registerPrompts(earlier, off ? 'disabled' : 'enabled');
      } catch (failure) { failures.push(failure); }
    } else failures.push(new Error('原发行物当前不可读，不能自动恢复原版本'));
    if (!failures.length) throw error;
    throw new AggregateError([error, ...failures], '版本切换没有完成；原版本恢复仍需核对', { cause: error });
  }
  }
}

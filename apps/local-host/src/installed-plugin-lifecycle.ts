/**
 * What a person can do to a plugin installed from a package, in a project or in the Home: install, upgrade, switch off and on,
 * uninstall. A plugin the studio made is installed from its package like any other (PG-083). Plugin Runtime owns the installation facts, including
 * the permissions the person confirmed; this adds what only the Host knows around them: the data an uninstall kept, the prompts and the actions
 * the plugin shows. An action that does not finish leaves none of that behind.
 */
import { openAssetBlobStore } from '@molis-ai/molis-work-storage';
import { withPendingPluginEnable } from './plugin-instructions.js';
import { ActionError, asActionError, requireSynchronous, errorCode } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginErrors, type PluginManifest, type PluginDefinition, type PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginRetainedItem, PluginUninstallTarget } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { discardPartitionLibraries } from './partition-plugin-assembly.js';
import { collectRetained } from './code-package.js';
import { hasPackage, sameInstalledRelease, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import { installIdentity, pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import type { PluginPlatform } from './plugin-platform.js';
import type { SqlitePluginPrivateStorage } from '@molis-ai/molis-work-plugin-runtime';
import { hostLog } from '@molis-ai/molis-work-host-base';
import { installationChanged, installationMarked } from './partition-plugin-host.js';
import { beginAttempt, settleAttempts } from './plugin-attempts.js';
import { earlierAfter } from './plugin-earlier.js';
import { existingPartitionPluginHost } from './partition-plugin-hosts.js';

/** What the install lifecycle uses of a platform: a project's, or the Home's (BL-628). */
export type InstalledPluginPlatform = Pick<PluginPlatform, 'runtime' | 'installRecords' | 'supervisor' | 'start' | 'consents' | 'upgrade'>;
/** `release` is one read from a package (`packaged`); the Runtime's row says what is installed. */
export type InstalledLifecycle = (action: 'install' | 'upgrade' | 'disable' | 'enable' | 'uninstall', release: InstalledRelease, grants?: unknown) => Promise<void>;
import type { RecoveryErrors } from './installed-stage-identity.js';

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
  registerPrompts(release: InstalledRelease, state: 'enabled' | 'disabled'): void;
  /** Reminders and scheduled operations of one installation stop with it. */
  /** What the Host remembers of an uninstallation: its prompts and its code. */
  forget(pluginId: string, installId: string): void | Promise<void>;
}

type EnableControl = NonNullable<Parameters<InstalledPluginPlatform['supervisor']['enable']>[1]>;
type Grants = InstalledPackageControl & { consent?: unknown; keepData?: unknown; enable?: EnableControl; onEnabled?: () => Promise<void>; beforeEffect?: () => Promise<void> };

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
    if (c.closed()) throw new ActionError('actions.host_closed', 'Installed plugin registry closed', { text_key: 'common.error.unavailable' });
    enable?.assertCurrent();
    grants.assertCurrent?.();
    const current = c.recordFor(pluginId);
    if (!current) throw new ActionError('actions.provider_replaced', 'Plugin installation changed', { text_key: 'workbench.installed.error.changed' });
    return current;
  };
  check();
  if (enable && record.state !== 'disabled') throw pluginErrors.state_invalid('Only disabled project plugins can be enabled', { key: 'workbench.installed.error.not-disabled' });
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
      platform.supervisor.revoke(pluginId);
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
    const failure = new ActionError(state.code ?? 'actions.plugin_unavailable', 'Plugin failed to start on enable',
      { text_key: state.status === 'blocked' && state.text_key ? state.text_key : 'workbench.installed.error.enable-failed' });
    c.recoveryErrors.set(pluginId, failure);
    const entrypointCrashed = platform.runtime.get(record.install_id)?.last_error_code === 'plugin.executor_failed';
    if (!entrypointCrashed && c.recordFor(pluginId)) {
      platform.supervisor.revoke(pluginId);
      await platform.runtime.stop(record.install_id).catch((error: unknown) => {
        if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
      });
    }
    throw failure;
  }
  const generation = enable && platform.supervisor.generation(pluginId);
  const assertRunning = enable && (() => {
    if (check().state !== 'running' || generation === undefined || generation !== platform.supervisor.generation(pluginId))
      throw new ActionError('actions.provider_replaced', 'Original plugin instance stopped', { text_key: 'workbench.installed.error.changed' });
  });
  try {
    if (enable) await enable.beforeEffect();
    assertRunning?.();
    await grants.onEnabled?.();
  } catch (error) {
    // An enable refused at its last checks takes back at once what it started and published here (user decision 2026-11-28): the actions it
    // offered to the catalog and to Agents go, and the installation is off in this partition again, exactly as before the enable. Only this
    // enable's own activation is taken back; one that has since been replaced belongs to whoever replaced it.
    if (enable && generation !== undefined && platform.supervisor.generation(pluginId) === generation) {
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
    platform.supervisor.revoke(release.pluginId);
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
    if (!packaged) throw pluginErrors.definition_conflict('Install requires a plugin package', { key: 'workbench.installed.error.package-required' });
    // Install means grant (user decision 2026-11-28): the person's one consent gives every permission its Manifest declares, named here so
    // the supervisor sees a consent and not a default.
    const definition = c.definition(release);
    const declared = definition.manifest.permissions.map(item => item.permission);
    const entry = { definition, grants: [...new Set(declared)] };
    const found = platform.installRecords.get(pluginId);
    const earlier = found?.plugin_id === pluginId && found.state === 'uninstalled' ? found : undefined, kept = earlier?.retain_private_data === true;
    const assertCurrent = () => {
      if (c.closed() || grants.scopeOpen?.() === false) throw new ActionError('actions.host_closed', 'Plugin installation scope closed', { text_key: 'common.error.unavailable' });
      grants.assertCurrent?.();
    };
    assertCurrent();
    const keeps = kept && earlier ? { plugin_uuid: pluginId, install_id: earlier.install_id } : undefined;
    if (keeps) beginAttempt(c.home, keeps, { digest: earlier!.package_digest, manifest: c.installedManifest?.(earlier!) }, { digest: release.digest, manifest: definition.manifest });
    let candidate: PluginInstanceRecord | undefined;
    let startedGeneration: number | undefined;
    const activationChanged = () => platform.supervisor.generation(pluginId) !== startedGeneration;
    try {
      const { install } = platform.runtime.install({ ...entry, deployment: 'local', ...grants.trial ? { trial: grants.trial } : {} });
      candidate = install;
      await platform.start([entry], { assertCurrent });
      assertCurrent();
      const state = platform.supervisor.state(pluginId)?.code === 'plugin.revoked' ? await platform.supervisor.enable(pluginId) : platform.supervisor.state(pluginId);
      if (state?.status !== 'running') throw new ActionError('actions.execution_failed', 'Plugin failed to start on install', { details: { install_phase: 'start' }, text_key: 'workbench.installed.error.install-failed' });
      assertCurrent();
      startedGeneration = platform.supervisor.generation(pluginId);
      const verifyCommit = () => {
        assertCurrent();
        const current = c.recordFor(pluginId);
        const changed = activationChanged();
        // Settings may stop the same installed release. A dependent owner's write still needs the original activation.
        const keptDisabled = changed && current?.state === 'disabled';
        if (!current || !sameInstalledRelease(install, current) || (current.state !== 'running' && !keptDisabled) || (changed && grants.complete)) {
          throw new ActionError('actions.provider_replaced', 'Plugin installation or activation changed', { text_key: 'workbench.installed.error.changed' });
        }
      };
      const publish = () => {
        if (activationChanged()) return;
        c.registerPrompts(release, 'enabled');
        c.recoveryErrors.delete(pluginId);
      };
      await finishInstalledPackage(grants, verifyCommit, publish);
    } catch (error) {
      // A separate stop or enable can run during commit. Leave that later activation choice standing.
      if (startedGeneration !== undefined && activationChanged()) throw error;
      const unfinished: unknown[] = [];
      if (candidate) {
        try {
          if (await uninstall(release, candidate, kept, { earlier }) && keeps) settleAttempts(c.home, keeps, earlier!.package_digest);
        } catch (failure) { unfinished.push(failure); }
      }
      if (!unfinished.length) throw error;
      throw asActionError(Object.assign(new AggregateError([error, ...unfinished], 'Plugin install and rollback failed', { cause: error }),
        { code: 'actions.execution_failed', text_key: 'workbench.installed.error.rollback-incomplete', recovery: 'check_result' as const }));
    }
  };
  /**
   * A person can confirm different package content for the same UUID (BL-623). Their confirmation approves exactly
   * the permissions the new package asks for. A switched-off installation is not registered with the Supervisor after a restart; the version moves under the new
   * definition all the same and never starts it, as for any switched-off plugin.
   */
  const upgradePackage = async (release: InstalledRelease, record: PluginInstanceRecord, grants: Grants) => {
    const pluginId = release.pluginId;
    if (!hasPackage(record) || !release.packaged) throw pluginErrors.definition_conflict('Package and installation sources differ', { key: 'workbench.installed.error.source-mismatch' });
    // The person goes back to the version before from one that fails again and again; no other version takes its place.
    if (record.state === 'quarantined' && release.digest !== record.previous?.package_digest) throw pluginErrors.quarantined('Cannot upgrade a quarantined plugin', { key: 'workbench.installed.error.quarantined' });
    if (release.digest === record.package_digest) throw pluginErrors.upgrade_required('Upgrade package matches installed digest', { key: 'workbench.installed.error.same-package' });
    if (grants.consent !== true) throw pluginErrors.upgrade_required('Package replacement needs consent', { key: 'workbench.installed.error.confirm-upgrade' });
    const installed = c.releaseFor(pluginId);
    if (!installed?.packaged) throw pluginErrors.package_missing('Installed package missing during upgrade', { key: 'workbench.installed.error.package-missing' });
    return changeInstalledVersion(c, release, record, grants);
  };
  return async (action, release, input) => {
    if (c.closed()) throw new ActionError('actions.host_closed', 'Installed plugin registry closed', { text_key: 'common.error.unavailable' });
    const grants = (input ?? {}) as Grants, pluginId = release.pluginId, consent = grants.consent === true, record = c.recordFor(pluginId, action === 'uninstall');
    if (action === 'install') {
      if (record) throw pluginErrors.state_invalid('Plugin already installed', { key: 'workbench.installed.error.already-installed' });
      if (!consent) throw pluginErrors.consent_required('Installation permissions not confirmed', { key: 'workbench.installed.error.consent-required' });
      return install(release, grants);
    }
    if (!record) throw new ActionError('actions.missing', 'Plugin not installed', { text_key: 'workbench.installed.error.not-installed' });
    if (action === 'upgrade') return upgradePackage(release, record, grants);
    grants.assertCurrent?.();
    if (action === 'disable') {
      await grants.beforeEffect?.();
      grants.assertCurrent?.();
      platform.supervisor.revoke(pluginId);
      // The Runtime records the switch-off of a crashed or never-started installation as disabled; it refuses a quarantined one, which stays quarantined and is off all the same.
      await platform.runtime.stop(record.install_id).catch((error: unknown) => {
        if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
      });
      await grants.beforeEffect?.();
      grants.assertCurrent?.();
      c.registerPrompts(c.releaseFor(pluginId) ?? release, 'disabled'); return;
    }
    if (action === 'enable') {
      const releaseHold = c.project_id ? existingPartitionPluginHost(c.home)?.holdInstall(pluginId, c.project_id) : undefined;
      try {
        await enableInstalled(c, release, record, grants);
      } finally { releaseHold?.(); }
      return;
    }
    if (action === 'uninstall') {
      await uninstall(release, record, record.state === 'uninstalled' ? undefined : grants.keepData === true);
      return;
    }
    // A person can confirm an earlier package through the install preview. Rollback is internal to a failed replacement.
    action satisfies never;
    throw pluginErrors.state_invalid('Expected a confirmed replacement package', { key: 'workbench.installed.error.confirm-package' });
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
 * Takes off an installation that runs a package from its trusted row alone (BL-915), preinstalled or installed by a person (129-6 ⑤a): its
 * package is not read, imported or started, so one that is gone, altered or withdrawn comes off like any other. The row is the one the person's
 * request names (`target`), and still that row under the lock: an installation that has been reinstalled or upgraded since is not touched
 * (`plugin.install_replaced`). An uninstall whose clean-up did not finish is retried with its first data choice (`keepData` undefined, or the
 * same); a finished one answers as it is. Answers what its owners kept that they would otherwise have taken off, and why; nothing for a replay.
 */
export async function uninstallInstalledRecord(given: InstalledLifecycleContext, pluginId: string, input: { keepData?: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void; beforeEffect?: () => Promise<void> }): Promise<PluginRetainedItem[]> {
  if (given.closed()) throw new ActionError('actions.host_closed', 'Installed plugin registry closed', { text_key: 'common.error.unavailable' });
  const found = given.recordFor(pluginId, true);
  // Its own instance is opened for the take-off as for any other action, from the trusted row; a package that cannot be read runs on the partition's platform.
  const c = found ? await onPlatformOf(given, pluginId, found.install_id, given.installedManifest?.(found)) : given;
  const { target } = input, live = c.recordFor(pluginId, true);
  // The same request again after it finished: the tombstone it named, answered as it is by the Runtime, nothing withdrawn or cleaned twice.
  const removed = !live && target ? c.platform.installRecords.get(target.install_id) : null;
  const record = live ?? (removed?.plugin_id === pluginId && removed.state === 'uninstalled' ? removed : undefined);
  if (!record || !hasPackage(record)) throw pluginErrors.state_invalid('No matching package installation', { key: 'workbench.installed.error.not-installed' });
  // Asked again under the Runtime's lock; asked here first so that nothing of a newer installation is withdrawn on an old request's account.
  if (target && !sameInstalledRelease(target, record)) {
    throw pluginErrors.install_replaced('Uninstall target replaced', { key: 'workbench.installed.error.uninstall-changed' });
  }
  await input.beforeEffect?.();
  if (!live) return await removeInstallation(c, pluginId, record, undefined, target, input.assertCurrent);
  input.assertCurrent?.();
  const keepData = record.state === 'uninstalled' ? input.keepData : input.keepData === true;
  return await removeEverywhere(c, pluginId, async () => {
    await input.beforeEffect?.();
    input.assertCurrent?.();
    c.platform.supervisor.revoke(pluginId);
    return await removeInstallation(c, pluginId, record, keepData, target, input.assertCurrent);
  });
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
    if (c.closed() || control?.scopeOpen?.() === false) throw new ActionError('actions.host_closed', 'Plugin installation scope closed', { text_key: 'common.error.unavailable' });
  };
  const assertAuthority = () => { control?.assertCurrent?.(); assertStanding(); };
  assertAuthority();
  const pluginId = release.pluginId, off = record.state === 'disabled';
  const earlier = c.releaseFor(pluginId), next = c.definition(release);
  let epoch = off ? undefined : c.platform.supervisor.generation(pluginId);
  const ownsScope = () => !c.closed() && control?.scopeOpen?.() !== false && (off || c.platform.supervisor.generation(pluginId) === epoch);
  const same = (expected: PluginInstanceRecord, requireState = true) => {
    const current = c.recordFor(pluginId);
    return ownsScope() && !!current && sameInstalledRelease(expected, current) && (!requireState || current.state === expected.state);
  };
  if (!same(record)) throw pluginErrors.install_replaced('Plugin installation changed', { key: 'workbench.installed.error.changed' });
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
    const plugin = { plugin_uuid: pluginId, install_id: record.install_id };
    /** What the version that is taken back copied goes with it. Where that is not possible now, it is done before the next one goes in. */
    const takenBack = (standing: string | undefined) => {
      for (const { partition_id, error } of settleAttempts(c.home, plugin, standing)) hostLog.warn('plugins', 'attempt_not_settled', error, { plugin_id: pluginId, partition_id });
    };
    if (!control?.undoes) beginAttempt(c.home, plugin, { digest: record.package_digest, manifest: earlier?.packaged.manifest }, { digest: release.digest, manifest: next.manifest });
    // Stage 1: package upgrade / start (SLIM-14 Decision 70: no automatic rollback when upgrade() fails or the replacement fails to start).
    const earlierThen = control?.undoes ?? earlierAfter(record, earlier?.packaged.manifest, { digest: release.digest, manifest: next.manifest }, new Date().toISOString());
    const state = await c.platform.upgrade(pluginId, next, { assertCurrent: assertAuthority, grants: next.manifest.permissions.map(item => item.permission), ...control?.trial === null ? { trial: null } : {}, earlier: earlierThen });
    const current = c.recordFor(pluginId);
    const moved = ownsScope() && current?.installation_generation === record.installation_generation && current.install_id === record.install_id
      && current.package_digest === release.digest && current.manifest_digest === pluginManifestDigest(next.manifest)
      ? current : undefined;
    if (!moved || (off ? moved.state !== 'disabled' : state?.status !== 'running')) {
      throw new ActionError('actions.execution_failed', 'Plugin failed to start after upgrade', { details: { install_phase: 'start' }, text_key: 'workbench.installed.error.upgrade-failed' });
    }
    // Stage 2: transactional commit (C-09 cancel-before-commit & QEA-118/QEA-119 rollback if commit fails after upgrade succeeded).
    try {
      if (c.closed()) throw new ActionError('actions.host_closed', 'Registry closed before upgrade commit', { text_key: 'common.error.unavailable' });
      assertAuthority();
      await finishInstalledPackage(control, () => {
        assertAuthority();
        if (!same(moved)) throw new ActionError('actions.provider_replaced', 'Installation changed before upgrade commit', { text_key: 'workbench.installed.error.changed' });
      }, () => {
        c.registerPrompts(release, off ? 'disabled' : 'enabled');
        c.recoveryErrors.delete(pluginId);
      });
    } catch (error) {
      if (errorCode(error) === 'actions.provider_replaced') throw error;
      if (!same(moved)) throw error;
      const failures: unknown[] = [];
      if (earlier) {
        try {
          const original = c.definition(earlier);
          const restoredState = await c.platform.upgrade(pluginId, original, { grants: record.grants, trial: record.trial ?? null, earlier: record });
          const restored = c.recordFor(pluginId);
          if (!restored || !same(restored) || restored.install_id !== record.install_id || restored.installation_generation !== record.installation_generation
            || restored.package_digest !== record.package_digest || restored.manifest_digest !== record.manifest_digest
            || restored.state !== (off ? 'disabled' : 'running') || (!off && restoredState?.status !== 'running')) {
            throw new Error('Previous plugin release not restored');
          }
          if (!same(restored)) throw new Error('Installation changed during rollback');
          c.registerPrompts(earlier, off ? 'disabled' : 'enabled');
        } catch (failure) { failures.push(failure); }
      } else {
        failures.push(new Error('Previous package unreadable during rollback'));
      }
      if (!failures.length) { takenBack(record.package_digest); throw error; }
      throw asActionError(Object.assign(new AggregateError([error, ...failures], 'Plugin upgrade and rollback failed', { cause: error }),
        { code: 'actions.execution_failed', text_key: 'workbench.installed.error.upgrade-incomplete', recovery: 'check_result' as const }));
    }
    if (control?.undoes) takenBack(release.digest);
  }
}

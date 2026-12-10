import { AsyncLocalStorage } from "node:async_hooks";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { reconcileSkillSettings } from "./agent-definitions/skill-settings-lifecycle.js";
import { forgetInstalledMemoryScene, forgetProjectInstalledMemoryScenes, rememberInstalledMemoryScene } from "./memory/memory-plugin-scene.js";
import { declaredOnlyHolds, registerPluginAgentDefinitions, updatePluginAgentDefinitions, forgetPluginAgentDefinitions } from "./plugin-instructions.js";
import { pluginHomeFor } from "./home-side.js";
import { installedDefinitions } from './installed-code-definition.js';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pluginErrors, type PluginContribution, type PluginDefinition, type PluginInstanceRecord, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { homeIntegrationRegistry } from './integration-registry.js';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { openProjectVersionStores } from './project-version-stores.js';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import { PartitionPrivateStorage } from './partition-private-storage.js';
import { UiHost } from '@molis-ai/molis-work-ui-host';
import type { LocalProjectDatabase } from './project-database.js';
import type { PartitionMembershipRead } from './project-plugin-enablement.js';
import { createPluginPlatform, type PluginPlatform, type PluginPlatformOptions } from './plugin-platform.js';
import { ensureProjectPlugins, projectPlatformActions } from './project-plugins.js';
import { existingPartitionPluginHost } from './partition-plugin-host.js';
import { hasStoredPackage, isPendingUninstall, isPersonalScopePackage, sameInstalledRelease, type InstalledPackageControl, type InstalledPackageRepair, type InstalledRelease } from './installed-release.js';
import { PluginPackageStore } from './plugin-package-store.js';
import { installedLifecycle, onlyOne, uninstallInstalledRecord, type InstalledLifecycleContext, type InstalledPluginPlatform } from './installed-plugin-lifecycle.js';
import { isPackageReadFailure, RecoveryErrors } from './installed-recovery-errors.js';
import { hostLog } from './host-log.js';
import { homeExtensionHost } from './extension-host/home-extension-host.js';
import type { LocalAccessPolicy } from './extension-host/launch.js';
import { activePermissionService, hasHomePermissionStore, homePermissionServiceFor } from './permission-host.js';
import { capability, permissionScopeKey, subjectKeyOf } from '@molis-ai/molis-work-contracts/platform/permissions';
import type { LocalPermissionService } from '@molis-ai/molis-work-service-permissions';
import type { PluginUninstallTarget } from '@molis-ai/molis-work-contracts/platform/plugin-trust';

export interface InstalledPluginHostOptions {
  store: LocalProjectDatabase;
  projectId: string;
  homeDirectory: string;
  actorId?: string;
  routePrefix?: string;
  actions?: PluginPlatformOptions['actions'];
  dependencyCheck?: PluginPlatformOptions['dependencyCheck'];
  /** The Host's permission service for the platform services this partition's plugins use (batch 113 P3). */
  servicePermits?: PluginPlatformOptions['servicePermits'];
  /**
   * The plugins this partition enables (`partition_plugins`), read from the project catalog by the one read the built-in plugins take
   * (`readPartitionMembership`): a package is installed here when it is one of them (batch 109-3), whatever other partitions run it.
   * Without it (a library with no Home) every installation is here.
   */
  membership?: () => Promise<PartitionMembershipRead<PartitionMembers>>;
}

/**
 * A partition's members as the project catalog holds them: `plugins` it enables, and of those the ones the person switched off here
 * (`disabled`, 「停用」), which come back off after a Host restart until the person enables them again (user decision 2026-11-28).
 */
export interface PartitionMembers {
  plugins: readonly string[];
  disabled: readonly string[];
}

/** One execution owner per project database. Authoring and its Workflow are separate consumers. */
type InstalledPluginHost = Awaited<ReturnType<typeof openInstalledPlugins>>;
const hosts = new WeakMap<LocalProjectDatabase, Map<string, { home: string; actor: string; project: string; ready: Promise<InstalledPluginHost>; current?: InstalledPluginHost }>>();
/** In-flight partition package restores keyed by `[canonicalHome, projectId, pluginId]` so concurrent `ensureInstalledPlugins` calls never race `platform.start()`. */
const activeRestores = new Map<string, Promise<void>>();
/** The open installed-plugin hosts of this process, for a version switch in one partition to stop and restart the package in the others (ruling (a)). */
const live = new Set<{ home: string; projectId: string; suspend(pluginId: string): Promise<void>; reload(pluginId: string): Promise<void> }>();

/** Passive projection of the project's installed plugins once they are open; never opens them. They run on the project's own platform. */
export async function runningInstalledPlugins(store: LocalProjectDatabase, projectId: string): Promise<InstalledPluginHost | null> {
  const entry = hosts.get(store)?.get(projectId);
  return entry ? entry.ready : null;
}
/** A passive read never waits for a sandbox recovery or opens a plugin host. */
export const currentInstalledPluginHost = (store: LocalProjectDatabase, projectId: string) =>
  hosts.get(store)?.get(projectId)?.current;

/**
 * Whether the project's installed plugins are still starting. Their running work is the project platform's: it counts there
 * (`projectPluginsHaveWork`), once, with the built-in plugins'.
 */
export function installedPluginsStarting(store: LocalProjectDatabase, projectId: string): boolean {
  const entry = hosts.get(store)?.get(projectId);
  return !!entry && !entry.current;
}

function canonicalHomePath(home: string): string {
  const resolved = resolve(home);
  try { return realpathSync(resolved); } catch { return resolved; }
}

export function ensureInstalledPlugins(options: InstalledPluginHostOptions): Promise<InstalledPluginHost> {
  const boards = hosts.get(options.store) ?? new Map();
  const identity = { home: canonicalHomePath(options.homeDirectory), actor: options.actorId ?? 'web-user', project: options.actions?.project_id ?? options.projectId };
  const existing = boards.get(options.projectId);
  if (existing) {
    if (existing.home !== identity.home || existing.actor !== identity.actor || existing.project !== identity.project) throw new Error('安装运行入口的 Home、用户或项目身份不一致');
    return existing.ready;
  }
  if (inLanguagePreview()) throw languagePreviewUnavailable();
  hosts.set(options.store, boards);
  const ready = openInstalledPlugins(options);
  const entry: NonNullable<ReturnType<typeof boards.get>> = { ...identity,
    ready: ready.then(installed => { entry.current = installed; return installed; }) };
  boards.set(options.projectId, entry);
  entry.ready.catch(() => { if (boards.get(options.projectId) === entry) boards.delete(options.projectId); });
  return entry.ready;
}

export async function releaseInstalledPlugins(store: LocalProjectDatabase, projectId: string): Promise<void> {
  const boards = hosts.get(store), entry = boards?.get(projectId);
  if (!entry) return;
  // Keep the owner visible until its processes and registrations are gone.
  try { await (await entry.ready).close(); }
  finally { if (boards?.get(projectId) === entry) boards.delete(projectId); }
}

async function openInstalledPlugins(options: InstalledPluginHostOptions) {
  const { store, projectId, homeDirectory } = options;
  const given = options.actions ?? standaloneActions(projectId);
  const privateStorage = new PartitionPrivateStorage({ homeDirectory, partitionRoot: partitionRoot(realpathSync(homeDirectory), projectId) });
  const opened = await openInstalledRegistry(options, given, privateStorage), platform = opened.platform, actions = opened.actions;
  let closed = false;
  // Installed here: enabled in this partition (`partition_plugins`), or being installed into it now. The Home's one install table lists every
  // partition's packages; each partition lists, starts and controls only its own (batch 109-3).
  // While the membership is unknown (C-09) nothing new is here: what it lists from the last read stays, so nothing running stops and nothing the
  // person switched off starts. `undefined`: every installation is here (no membership to read, or a Host built with `membersWithoutCatalog`).
  let here: ReadonlySet<string> | undefined = options.membership ? new Set() : undefined;
  let membershipRead = !options.membership;
  // Switched off here by the person (「停用」, kept in `partition_plugins`): restored here off, never started, until they enable it again. A stop
  // the system made (a crash, idle) is only the instance's, in memory, and does not hold it off after a restart.
  let switchedOff: Set<string> = new Set();
  const installing = new Set<string>();
  const packages = new PluginPackageStore(homeDirectory);
  // A personal Skill pack is a member of every partition, later ones included (user decision 2026-11-28): installed here wherever it was installed from.
  // Whether a release is one is read from its package once: the same release (id, publisher, version, digest) always answers the same.
  const personalReleases = new Map<string, boolean>();
  const personalRow = (row: PluginInstanceRecord) => {
    const key = JSON.stringify([row.plugin_id, row.package_digest, row.manifest_digest]);
    let personal = personalReleases.get(key);
    if (personal === undefined) personalReleases.set(key, personal = isPersonalScopePackage(packages.installedManifest(row)));
    return personal;
  };
  const personalPack = (pluginId: string) => {
    const row = platform.runtime.list().find(item => item.plugin_id === pluginId && hasStoredPackage(item) && item.state !== 'uninstalled');
    return !!row && personalRow(row);
  };
  const listedHere = (pluginId: string) => !here || here.has(pluginId) || installing.has(pluginId);
  // A personal Skill pack is here once the membership was read: before that, a 「停用」 of it here is not known either.
  const isHere = (pluginId: string) => listedHere(pluginId) || membershipRead && personalPack(pluginId);
  const readHere = async () => {
    const read = await options.membership?.();
    if (!read || read.state === 'unknown') return;
    membershipRead = true;
    here = read.state === 'known' ? new Set(read.value.plugins) : undefined;
    switchedOff = new Set(read.state === 'known' ? read.value.disabled : []);
  };
  await readHere();
  // Every installed package runs as its own (package, partition) instance inside the unified `PartitionPluginHost.assembly` (P0-1 / host-01):
  // its running state is that instance's, read there while open; `platform` is the management-only handle over the Home's one install table.
  const partitionHost = () => existingPartitionPluginHost(homeDirectory);
  const platformNow = (pluginId: string): PluginPlatform => partitionHost()?.platform(pluginId, projectId) ?? platform;
  const platformOf = async (pluginId: string, installId: string): Promise<PluginPlatform> => {
    const host = partitionHost();
    if (!host) throw pluginErrors.capability_denied('这个插件按分区运行，需要分区插件宿主');
    return host.openPluginInstance(pluginId, projectId, installId);
  };
  // Only a stored package is this host's (`ours`, `isPendingUninstall`): the built-ins beside it in the same assembly are passed over before
  // their instance is looked up, so one listing reads each package's own instance once, not every built-in's whole list again.
  const listed = installedRecords(() => platform.runtime.list().filter(hasStoredPackage).map(row => {
    const own = partitionHost()?.platform(row.plugin_id, projectId);
    return own ? own.runtime.list().find(item => item.install_id === row.install_id) ?? row : row;
  }), record => hasStoredPackage(record) && (listedHere(record.plugin_id) || membershipRead && personalRow(record)));
  const { pendingUninstalls } = listed;
  // The plugins this host has listed as its own: the close stops those even when a record went missing since, and never the built-in ones beside them.
  const owned = new Set<string>();
  // Taken out of this partition by a membership change (not uninstalled, not switched off): the only revoked ones a rejoin starts again.
  const takenOut = new Set<string>();
  // An installation one refresh is starting here: another refresh that reaches it meanwhile (a membership `set`, beside a read that prepared
  // this partition first) waits for that start instead of passing it by, so no refresh returns while one it would have started is still coming
  // up (P1-10). `startingFrom` holds the starts the current call is itself inside: a refresh reached from within a start waits on none, its own
  // or another's, so two starts whose nested refreshes reach each other's start cannot wait on each other. Only the outermost refresh waits.
  const startingHere = new Map<string, Promise<void>>();
  const startingFrom = new AsyncLocalStorage<ReadonlySet<string>>();
  const own = <T extends { plugin_id: string } | null | undefined>(row: T): T => {
    if (row) owned.add(row.plugin_id);
    return row;
  };
  const records = () => listed.records().map(own);
  const recordFor: typeof listed.recordFor = (pluginId, retryUninstall) => own(listed.recordFor(pluginId, retryUninstall));
  const packagedFor = packagedReleases(packages);
  const releaseFor = (pluginId: string): InstalledRelease | undefined => {
    const record = recordFor(pluginId);
    if (!record) return undefined;
    try { return packagedFor(record); } catch (error) { recoveryErrors.set(pluginId, error); return undefined; }
  };
  const recoveryErrors = new RecoveryErrors();
  // An integration package offers sources, no actions: its instance here joins the installation's sources in the Home's registry while it runs.
  const integrations = integrationAttachments(homeDirectory, projectId, pluginId => platformNow(pluginId).supervisor.contribution(pluginId), recordFor, () => closed,
    options.servicePermits);
  const withdraw = (pluginId: string) => integrations.detach(pluginId);
  // A package's actions are registered by the Runtime when its instance starts, as any plugin's; an integration package's sources join the Home's registry here.
  const expose = async (release: InstalledRelease): Promise<void> => { if (release.packaged.manifest.kind === 'integration') await integrations.attach(release); };
  let watchedPermissionService: LocalPermissionService | undefined;
  let unwatchLocalAccess: (() => void) | undefined;
  const attachLocalAccessWatcher = (service: LocalPermissionService | undefined): void => {
    if (!service || watchedPermissionService === service || closed) return;
    unwatchLocalAccess?.();
    watchedPermissionService = service;
    unwatchLocalAccess = service.onRevoked(event => {
      if (closed) return;
      if (event.capability !== capability.localFiles && event.capability !== capability.localNetwork) return;
      if (!event.subjectKey.startsWith('plugin:')) return;
      const pluginId = event.subjectKey.slice('plugin:'.length);
      if (!owned.has(pluginId)) return;
      void reloading.reload(pluginId).catch(error => hostLog.warn("plugins", "local_access_revoke_reload_failed", error, { plugin_id: pluginId }));
    });
  };
  const resolveLocalAccess = async (manifest: PluginManifest): Promise<LocalAccessPolicy | undefined> => {
    const declared = manifest.local_access;
    if (!declared?.files && !declared?.network) return undefined;
    if (closed || switchedOff.has(manifest.plugin_uuid) || !isHere(manifest.plugin_uuid)) return undefined;
    const service = activePermissionService(homeDirectory) ?? (hasHomePermissionStore(homeDirectory) ? homePermissionServiceFor(homeDirectory) : undefined);
    if (!service) return undefined;
    attachLocalAccessWatcher(service);
    // `recordInstallConsent` stores `local:files` and `local:network` in Home scope; check both Home and this partition
    // scope via `listGrantsSync` so project-scoped packages honor their lasting grants while an explicit `deny` in either
    // scope always wins (C-09).
    const subjectKey = subjectKeyOf({ kind: "plugin", pluginUuid: manifest.plugin_uuid });
    const homeScopeKey = permissionScopeKey({ kind: "home" });
    const partitionScopeKey = permissionScopeKey({ kind: "partition", partitionId: projectId });
    const granted = (cap: string): boolean => {
      const rows = [
        ...service.listGrantsSync({ scopeKey: homeScopeKey, subjectKey, capabilityPrefix: cap }),
        ...service.listGrantsSync({ scopeKey: partitionScopeKey, subjectKey, capabilityPrefix: cap }),
      ].filter(row => row.capability === cap);
      return rows.some(row => row.effect === "allow") && !rows.some(row => row.effect === "deny");
    };
    const files = declared.files ? granted(capability.localFiles) : false;
    const network = declared.network ? granted(capability.localNetwork) : false;
    return files || network ? { ...(files ? { files: true } : {}), ...(network ? { network: true } : {}) } : undefined;
  };
  const { definition, forget: forgetDefinitions } = installedDefinitions({
    extensionHost: localAccess => homeExtensionHost(homeDirectory, localAccess),
    localAccess: resolveLocalAccess,
    holdAgentDefinitions: (definition, installId) => registerPluginAgentDefinitions(pluginHomeFor(homeDirectory), definition, installId, platformNow(definition.manifest.plugin_uuid).runtime.get(installId)) });
  const declared = declaredOnlyHolds(pluginHomeFor(homeDirectory));
  const registerPrompts = (release: InstalledRelease, state: 'enabled' | 'disabled') => {
    const record = recordFor(release.pluginId);
    if (!record || !release.packaged || record.package_digest !== release.digest) return;
    const value = definition(release);
    rememberInstalledMemoryScene(projectId, release.pluginId, state === 'enabled' ? value.manifest.memory_scene : undefined);
    declared.set(value, record.install_id, state); updatePluginAgentDefinitions(pluginHomeFor(homeDirectory), value, record.install_id, state, record.installation_generation);
    reconcileSkillSettings(homeDirectory, projectId, record.install_id, (value.manifest.methods ?? []).map(method => method.skill_id));
  };
  const lifecycleContext: InstalledLifecycleContext = { platform, platformOf, installedManifest: record => packages.installedManifest(record),
    beforeInstallationChange: async pluginId => {
      for (const other of [...live]) if (other.home === resolve(homeDirectory) && other.projectId !== projectId) await other.suspend(pluginId);
      // Also stop any dormant cold-woken assembly instance in closed partitions before the shared installation changes (`C-09`, `P0-1`).
      await partitionHost()?.stopPlugin(pluginId, undefined, projectId);
    },
    afterInstallationChange: async pluginId => {
      partitionHost()?.syncInstalledEntries(true);
      for (const other of [...live]) if (other.home === resolve(homeDirectory) && other.projectId !== projectId) await other.reload(pluginId);
    },
    home: homeDirectory, library: store.path, project_id: projectId, privateStorage, recoveryErrors, closed: () => closed, recordFor, releaseFor, definition, expose, withdraw, registerPrompts,
    async forget(pluginId, installId) {
      declared.release(pluginId);
      forgetInstalledMemoryScene(projectId, pluginId);
      forgetPluginAgentDefinitions(pluginHomeFor(homeDirectory), installId);
      forgetDefinitions(pluginId);
      // Original-file registrations and account bindings are lasting authorizations keyed by plugin UUID (Decision 70 / SLIM-03):
      // uninstall never clears them; they go only on explicit user revocation/unbind or project deletion.
    } };
  const lifecycle = installedLifecycle(lifecycleContext);
  const close = async () => {
    if (closed) return;
    closed = true; declared.releaseAll(); forgetProjectInstalledMemoryScenes(projectId);
    for (const id of owned) withdraw(id);
    const failures: unknown[] = [];
    try {
      records();
    } catch (error) {
      failures.push(error);
    }
    // Every installed package runs in its own (package, partition) instance; stop all of them in ascending order
    // and unwrap per-instance AggregateErrors so callers see each underlying failure directly.
    for (const pluginId of [...owned].sort()) {
      await partitionHost()?.stopPlugin(pluginId, projectId, undefined, 'partition').catch(error => {
        if (error instanceof AggregateError) failures.push(...error.errors);
        else failures.push(error);
      });
    }
    await platform.closeCoordination().catch(error => { failures.push(error); });
    unwatchLocalAccess?.();
    unwatchLocalAccess = undefined;
    watchedPermissionService = undefined;
    privateStorage.close();
    live.delete(reloading);
    if (failures.length) throw new AggregateError(failures, '安装插件停止失败');
  };
  /**
   * Another partition changes the Home's one installation of this package (a version switch, ruling (a), or an uninstall, batch 109-3): its
   * instance here stops first, so no process holds its library here and nothing here offers the release being replaced, and afterwards follows
   * the installation: it starts again on whichever release is then installed, under the permissions confirmed for it (install means grant), and off
   * where the person switched it off here; an installation that is no longer installed is let go here as where it was taken off.
   */
  const suspended = new Map<string, string>();
  const stopHere = async (pluginId: string) => {
    withdraw(pluginId);
    declared.release(pluginId);
    platformNow(pluginId).supervisor.revoke(pluginId);
    await partitionHost()?.stopPlugin(pluginId, projectId);
  };
  const reloading = { home: resolve(homeDirectory), projectId,
    async suspend(pluginId: string) {
      const record = recordFor(pluginId);
      if (closed || !owned.has(pluginId) || !record) return;
      suspended.set(pluginId, record.install_id);
      await stopHere(pluginId);
    },
    async reload(pluginId: string) {
      const stopped = suspended.get(pluginId);
      suspended.delete(pluginId);
      const record = recordFor(pluginId);
      if (closed || !owned.has(pluginId)) return;
      if (!record) {
        // The uninstall itself stands, asked from another partition: what this one could not let go of is noted in the Host log, not that uninstall's failure.
        if (stopped !== undefined) await letGo(pluginId, stopped).catch(error => hostLog.warn("plugins", "partition_let_go_failed", error, { plugin_id: pluginId, install_id: stopped }));
        return;
      }
      await stopHere(pluginId);
      try { await recovery.restoreOne(record); } catch (error) { recoveryErrors.set(pluginId, error); }
    } };
  attachLocalAccessWatcher(activePermissionService(homeDirectory) ?? (hasHomePermissionStore(homeDirectory) ? homePermissionServiceFor(homeDirectory) : undefined));
  /**
   * An installation taken off from another partition goes here too, by the Runtime's own uninstall of its tombstone: without the Host's clean-up
   * it writes nothing and runs this partition's executor clean-up (what the installation was granted and kept here), and the Runtime here lets
   * go of its implementation, so the same package can be installed again. Then what the Host holds for it here.
   */
  const letGo = async (pluginId: string, installId: string) => {
    owned.delete(pluginId);
    recoveryErrors.delete(pluginId);
    try {
      await platform.runtime.uninstall(installId);
    } finally {
      await lifecycleContext.forget(pluginId, installId);
    }
  };
  live.add(reloading);
  const recovery = installedPackageRecovery({ packages, scope: 'project', homeKey: canonicalHomePath(homeDirectory), projectId, recordFor, records, releaseFor, recoveryErrors, registerPrompts, platform, platformOf, platformNow, definition, expose,
    heldOffHere: record => switchedOff.has(record.plugin_id) });
  try {
    await recovery.open();
    const refreshPublicActions = async () => {
      await readHere();
      // Taken out of this partition since: it stops here, and its installation stays the Home's for the partitions that still run it.
      for (const pluginId of [...owned]) {
        if (isHere(pluginId)) continue;
        withdraw(pluginId);
        declared.release(pluginId);
        forgetInstalledMemoryScene(projectId, pluginId);
        const here = platformNow(pluginId);
        here.supervisor.revoke(pluginId);
        // Its record here stops as a 「停用」 stops it (this partition's lifecycle, the Home row untouched), so nothing reading this partition's
        // records (its roles, its Skills) still finds it running; one never started or already off here is off all the same.
        for (const row of here.runtime.list().filter(item => item.plugin_id === pluginId && hasStoredPackage(item) && item.state === 'running')) {
          await here.runtime.stop(row.install_id).catch((error: unknown) => {
            if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
          });
        }
        await partitionHost()?.stopPlugin(pluginId, projectId);
        owned.delete(pluginId);
        takenOut.add(pluginId);
      }
      await startNewlyHere();
    };
    /**
     * Installations enabled in this partition since it opened (with a package installed into it, `enable_with`, or by the person) start here.
     * The permissions are the installation's, confirmed when its package was installed (user decision 2026-11-28): enabling it here does not ask again.
     */
    async function startNewlyHere() {
      for (const record of records()) {
        const pluginId = record.plugin_id;
        if (installing.has(pluginId) || suspended.has(pluginId)) continue;
        const inFlight = startingHere.get(pluginId);
        if (inFlight) {
          if (!startingFrom.getStore()?.size) await inFlight;
          continue;
        }
        // The supervisor answers `null` for a plugin it never started here: only one it knows (running, stopped or failed) is already here. One
        // this partition revoked when it was taken out (`takenOut`, now a member again) is not: restoring it starts it again. One revoked by an
        // uninstall stays revoked. One stopped while another partition moves its libraries starts again only when that switch is over (`reload`).
        const known = platformNow(pluginId).supervisor.state(pluginId);
        const back = takenOut.has(pluginId) && (known == null || known.code === 'plugin.revoked') && record.state !== 'uninstalled';
        if (recoveryErrors.has(pluginId) || known != null && !back) continue;
        const release = releaseFor(pluginId);
        if (!release) continue;
        // Taken out of this partition and a member again: its record here was stopped as a 「停用」 stops one, so it comes back as 「启用」 brings
        // one back. A person's own 「停用」 here (`switchedOff`) stays off.
        takenOut.delete(pluginId);
        const rejoined = back && record.state === 'disabled' && !switchedOff.has(pluginId);
        const start = startingFrom.run(new Set([...startingFrom.getStore() ?? [], pluginId]), () => rejoined ? lifecycle('enable', release, {}) : recovery.restoreOne(record))
          .then(() => {}, (error: unknown) => { recoveryErrors.set(pluginId, error); })
          .finally(() => { if (startingHere.get(pluginId) === start) startingHere.delete(pluginId); });
        startingHere.set(pluginId, start);
        await start;
      }
    }
    return { platform, platformFor: platformNow, platformOf, actions, lifecycle, recovery, close, records, releaseFor, recoveryErrors,
      /** Installs a release read from a package; the person's confirmation of its permissions is `consent`. A package of a plugin already installed here is its upgrade (BL-623). */
      /**
       * A package installed into this partition is enabled here (`enableHere`, the project catalog's `partition_plugins`) once its installation
       * stands. One the Home already has from another partition is enabled here at the version it is, under the permissions its installation was confirmed with, or
       * upgraded first when the package is newer (its partition libraries then move in every partition, ruling (a)).
       */
      installPackage: async (release: InstalledRelease, input: { consent: true; enableHere?: (pluginId: string) => Promise<void>; onlyHere?: (pluginId: string) => Promise<void> } & InstalledPackageControl) => {
        const { enableHere, onlyHere, ...control } = input, pluginId = release.pluginId, next = release.packaged.manifest;
        const standing = platform.runtime.list().find(item => item.plugin_id === pluginId && hasStoredPackage(item) && item.state !== 'uninstalled');
        const wasPersonal = standing && isPersonalScopePackage(packages.installedManifest(standing));
        const elsewhere = !isHere(pluginId) ? standing : undefined;
        installing.add(pluginId);
        // The partition's membership rounds leave this instance to the install until it commits and is enabled here (`enableHere`).
        const releaseHold = partitionHost()?.holdInstall(pluginId, projectId);
        try {
          if (elsewhere && elsewhere.package_digest === release.digest) {
            control.assertCurrent?.();
            await recovery.restoreOne(recordFor(pluginId) ?? elsewhere, control.assertCurrent);
            await refreshPublicActions();
            control.complete?.();
          } else {
            await lifecycle(standing ? 'upgrade' : 'install', release, { ...control, refresh: refreshPublicActions });
          }
          if (wasPersonal && !isPersonalScopePackage(next)) await onlyHere?.(pluginId);
          await enableHere?.(pluginId);
          if (here) here = new Set([...here, pluginId]);
        } finally { installing.delete(pluginId); releaseHold?.(); }
        // What it enabled with it here (`dependencies[].enable_with`) starts too.
        await readHere();
        await startNewlyHere();
      },
      packageOf: (pluginId: string) => packages.packageForControl(recordFor(pluginId)),
      /** Takes a package's installation off from its trusted row, its package not read; and the tombstones whose clean-up did not finish, listed until it has (BL-915). */
      uninstall: async (pluginId: string, input: { keepData?: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }) => {
        const retained = await uninstallInstalledRecord(lifecycleContext, pluginId, input);
        await partitionHost()?.stopPlugin(pluginId, projectId).catch(() => {});
        partitionHost()?.syncInstalledEntries(true);
        return retained;
      },
      pendingUninstalls,
      refreshPublicActions,
      /** Restarts a running installed plugin in this partition (e.g. right after `supersedes` install consent is recorded so `services.predecessor` attaches). */
      reload: (pluginId: string) => reloading.reload(pluginId),
      /** The person's 「停用」 (`off`) or enable here was just recorded in the catalog: a restore here from now on reads it so. */
      noteSwitchedOff(pluginId: string, off: boolean) {
        if (off) switchedOff.add(pluginId);
        else switchedOff.delete(pluginId);
      },
      installations: () => records().map(item => ({ record: item, pluginId: item.plugin_id,
        state: recoveryErrors.has(item.plugin_id) ? 'failed' : item.state, ...(recoveryErrors.has(item.plugin_id) ? { error: recoveryErrors.get(item.plugin_id) } : {}) })) };
  } catch (error) { await close(); throw error; }
}

/**
 * An installed integration package's instance in this partition, as the Home's integration registry holds it (BL-530, batch 109-3). The sources
 * are the installation's, at the Home level (user decision 2026-11-28): the registry declares them once for the installation
 * and binds each partition's pulls to that partition's instance, which answers only while it runs here as the installation the Home recorded.
 */
function integrationAttachments(home: string, partitionId: string, contribution: (pluginId: string) => PluginContribution | null,
  recordFor: (pluginId: string) => PluginInstanceRecord | undefined, closed: () => boolean, permits?: PluginPlatformOptions['servicePermits']) {
  const attached = new Map<string, symbol>();
  return {
    async attach(release: InstalledRelease): Promise<void> {
      const pluginId = release.pluginId, record = recordFor(pluginId), manifest = release.packaged.manifest;
      const active = () => {
        const now = recordFor(pluginId);
        return !closed() && now?.state === 'running' && now.install_id === record?.install_id
          && now.installation_generation === record?.installation_generation;
      };
      if (!record || !active()) throw new Error('原插件安装或启用状态已变化，不能登记它的集成');
      const prior = attached.get(pluginId), token = Symbol();
      attached.set(pluginId, token);
      const live = () => attached.get(pluginId) === token && active();
      const forget = () => { if (attached.get(pluginId) === token) { if (prior) attached.set(pluginId, prior); else attached.delete(pluginId); } };
      try {
        const registry = await homeIntegrationRegistry(home);
        // What the installation holds is asked of the permission service on every use (perm-11b), so a permission the person switches off
        // stops the next request (C-09); a platform given no permission service answers from what it was installed with.
        const granted = (permission: string) => {
          const now = recordFor(pluginId);
          return live() && now !== undefined && (permits ? permits(now, permission) : now.grants.includes(permission));
        };
        if (!await registry.attach(manifest, record.install_id, () => contribution(pluginId), live, release.packaged.localePacks, partitionId, granted)) forget();
      } catch (error) {
        forget();
        throw error;
      }
    },
    detach(pluginId: string): void {
      if (!attached.delete(pluginId)) return;
      void homeIntegrationRegistry(home).then(registry => registry.detach(pluginId, partitionId)).catch(() => undefined);
    },
  };
}

/**
 * The project's one plugin platform, which the installed plugins start on beside the built-in ones (47-1 B): the project supervisor's,
 * opened here with the same identity when nothing has opened it yet. A project whose platform did not start runs no installed plugin either.
 */
/** A host opened without the project's action directory (a standalone test) gets one of its own. */
function standaloneActions(projectId: string): NonNullable<InstalledPluginHostOptions['actions']> {
  const service = new ActionService();
  return { registry: service, client: service, scenes: service, project_id: projectId };
}

async function openInstalledRegistry(options: InstalledPluginHostOptions, actions: PluginPlatformOptions['actions'], storage: PartitionPrivateStorage): Promise<{ platform: PluginPlatform; actions: PluginPlatformOptions['actions'] }> {
  const versions = openProjectVersionStores(options.store);
  const state = await ensureProjectPlugins({ store: options.store, ...versions, projectId: options.projectId, actorId: options.actorId ?? 'web-user',
    homeDirectory: options.homeDirectory, actions, ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}),
    ...(options.servicePermits ? { servicePermits: options.servicePermits } : {}), ...(options.routePrefix === undefined ? {} : { routePrefix: options.routePrefix }) });
  if (state.error) throw new Error(state.error);
  const resolvedActions = projectPlatformActions(options.store, options.projectId) ?? actions;
  const host = existingPartitionPluginHost(options.homeDirectory);
  if (!host) throw new Error('分区插件宿主没有启动，安装的插件无法运行');
  const platform = createPluginPlatform({
    project_id: options.projectId, actor_id: options.actorId ?? 'web-user', db: options.store.db, journal: options.store,
    artifacts: versions.artifacts, processItems: versions.processItems, ui: new UiHost(), actions: resolvedActions,
    privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
    deleteInstallationData: installId => storage.deleteInstallationData(installId),
    ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}),
    ...(options.servicePermits ? { servicePermits: options.servicePermits } : {}),
    home: pluginHomeFor(options.homeDirectory),
    installDatabase: host.installDb(),
    managementOnly: true,
    inProcess: { admit: new Set() },
  });
  return { platform, actions: resolvedActions };
}

/** The host's own rows of the Runtime (`ours`), never an uninstalled one; `retryUninstall` also finds the one tombstone whose clean-up did not finish (BL-915). */
function installedRecords(list: () => PluginInstanceRecord[], ours: (record: PluginInstanceRecord) => boolean) {
  const records = () => list().filter(item => ours(item) && item.state !== 'uninstalled');
  const pendingUninstalls = () => list().filter(isPendingUninstall);
  const recordFor = (pluginId: string, retryUninstall = false) => records().find(item => item.plugin_id === pluginId)
    ?? (retryUninstall ? onlyOne(pendingUninstalls().filter(item => item.plugin_id === pluginId)) : undefined);
  return { records, pendingUninstalls, recordFor };
}

/** A package's release, read back (and checked again) from the Home's package store the first time an installation asks for it. */
function packagedReleases(packages: PluginPackageStore) {
  const loaded = new Map<string, InstalledRelease>();
  return (record: PluginInstanceRecord): InstalledRelease => {
    const key = JSON.stringify([record.plugin_id, record.package_digest]);
    let release = loaded.get(key);
    if (!release) {
      release = packages.load(record.plugin_id, record.package_digest);
      loaded.set(key, release);
    }
    return release;
  };
}

/** Whether an installation comes back switched off: the person switched it off or it is quarantined. */
const heldOff = (record: PluginInstanceRecord) => record.state === 'disabled' || record.state === 'quarantined';

/** Brings each stored package installation back when the partition opens, and repairs damaged packages in place. */
function installedPackageRecovery(ctx: {
  packages: PluginPackageStore;
  scope: SurfaceInstallationRef['scope'];
  homeKey: string;
  projectId: string;
  recordFor(pluginId: string): PluginInstanceRecord | undefined;
  records(): PluginInstanceRecord[];
  releaseFor(pluginId: string): InstalledRelease | undefined;
  recoveryErrors: RecoveryErrors;
  registerPrompts(release: InstalledRelease, state: 'enabled' | 'disabled'): void;
  platform: InstalledPluginPlatform;
  platformOf?(pluginId: string, installId: string, manifest: PluginManifest | undefined): Promise<InstalledPluginPlatform>;
  platformNow?(pluginId: string): InstalledPluginPlatform;
  definition(release: InstalledRelease): PluginDefinition;
  expose(release: InstalledRelease): Promise<void>;
  heldOffHere?(record: PluginInstanceRecord): boolean;
}) {
  async function restore(record: PluginInstanceRecord, assertCurrent?: () => void): Promise<void> {
    const restoreKey = JSON.stringify([ctx.homeKey, ctx.projectId, record.plugin_id]);
    const run = async (): Promise<void> => {
      assertCurrent?.();
      const release = ctx.releaseFor(record.plugin_id);
      if (!release) {
        if (!ctx.recoveryErrors.has(record.plugin_id)) ctx.recoveryErrors.set(record.plugin_id, '找不到已安装插件的发布记录');
        return;
      }
      const switchedOffHere = !heldOff(record) && ctx.heldOffHere?.(record) === true;
      ctx.registerPrompts(release, heldOff(record) || switchedOffHere ? 'disabled' : 'enabled');
      const platform = ctx.platformOf ? await ctx.platformOf(record.plugin_id, record.install_id, release.packaged.manifest) : ctx.platform;
      if (heldOff(record) || switchedOffHere) {
        const restored = ctx.definition(release);
        platform.runtime.register(restored);
        await platform.start([{ definition: restored, grants: record.grants, enabled: false }], { assertCurrent });
        if (switchedOffHere) await platform.runtime.stop(record.install_id).catch((error: unknown) => {
          if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
        });
        return;
      }
      // Already started on the same release inside the unified `PartitionPluginAssembly` (e.g. by `openPartition` / `reconcile` or a concurrent caller).
      const liveState = platform.supervisor.state(record.plugin_id);
      const liveRow = platform.runtime.list().find(item => item.install_id === record.install_id);
      if (liveState?.status === 'running' && liveRow?.package_digest === record.package_digest) {
        assertCurrent?.();
        await ctx.expose(release);
        return;
      }
      // Its start in this instance already failed and the Runtime recorded it (the partition's own round starts members first): a crashed or
      // quarantined installation comes back only through an explicit restart or release (`C-09`), and the reason kept is that first failure's.
      if (liveRow && liveRow.package_digest === record.package_digest && (liveRow.state === 'crashed' || liveRow.state === 'quarantined') && liveState?.status === 'failed') {
        ctx.registerPrompts(release, 'disabled');
        throw new ActionError('actions.plugin_unavailable', liveState.message ?? '安装插件未能恢复');
      }
      const definition = ctx.definition(release);
      const report = await platform.start([{ definition, grants: record.grants }], { assertCurrent });
      assertCurrent?.();
      const revoked = !report.running.includes(record.plugin_id) && platform.supervisor.state(record.plugin_id)?.code === 'plugin.revoked';
      if (revoked) platform.runtime.register(definition);
      const running = report.running.includes(record.plugin_id) || (revoked && (await platform.supervisor.enable(record.plugin_id)).status === 'running');
      assertCurrent?.();
      if (running) await ctx.expose(release);
      else {
        ctx.registerPrompts(release, 'disabled');
        throw new ActionError('actions.plugin_unavailable', platform.supervisor.state(record.plugin_id)?.message ?? '安装插件未能恢复');
      }
    };
    if (!assertCurrent) {
      // One chain per (home, partition, plugin): every caller runs after the previous one settles, so none overwrites another's start.
      const tracked = (activeRestores.get(restoreKey) ?? Promise.resolve()).catch(() => {}).then(run);
      activeRestores.set(restoreKey, tracked);
      try { await tracked; } finally { if (activeRestores.get(restoreKey) === tracked) activeRestores.delete(restoreKey); }
      return;
    }
    await run();
  }

  return {
    restoreOne: (record: PluginInstanceRecord, assertCurrent?: () => void) => restore(record, assertCurrent),
    async open() {
      for (const record of ctx.records()) {
        try { await restore(record); }
        catch (error) { ctx.recoveryErrors.set(record.plugin_id, error); }
      }
    },
    damaged(record: PluginInstanceRecord) {
      if (!isPackageReadFailure(ctx.recoveryErrors.code(record.plugin_id))) return;
      if ((ctx.platformNow?.(record.plugin_id) ?? ctx.platform).supervisor.state(record.plugin_id)?.status === 'running') return;
      return { record, manifest: ctx.packages.installedManifest(record) };
    },
    async repair({ plugin_id, expected_installation, bundle }: InstalledPackageRepair, assertAuthority: () => void) {
      const check = () => {
        assertAuthority();
        const current = ctx.recordFor(plugin_id);
        if (expected_installation.scope !== ctx.scope || !current || !sameInstalledRelease(expected_installation, current))
          throw pluginErrors.install_replaced('原安装已变化，请重新打开插件');
        return current;
      };
      const record = check();
      if (!isPackageReadFailure(ctx.recoveryErrors.code(plugin_id)))
        throw pluginErrors.state_invalid('这个安装当前无需装回');
      ctx.packages.repair(record, bundle);
      try {
        await restore(record, check);
        check();
        if (!ctx.releaseFor(plugin_id)) throw pluginErrors.package_invalid('装回的插件包读不出来');
        ctx.recoveryErrors.delete(plugin_id);
        return { plugin_id };
      } catch (error) {
        check();
        ctx.recoveryErrors.set(plugin_id, error);
        throw error;
      }
    },
  };
}

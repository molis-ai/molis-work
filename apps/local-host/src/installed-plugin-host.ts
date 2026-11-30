import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { reconcileSkillSettings } from "./agent-definitions/skill-settings-lifecycle.js";
import { forgetInstalledMemoryScene, forgetProjectInstalledMemoryScenes, rememberInstalledMemoryScene } from "./memory/memory-plugin-scene.js";
import { declaredOnlyHolds, pluginAgentRegistration, registerPluginAgentDefinitions, updatePluginAgentDefinitions, forgetPluginAgentDefinitions } from "./plugin-instructions.js";
import { pluginHomeFor } from "./home-side.js";
import { installedPluginExposure } from './installed-plugin-exposure.js';
import { installedDefinitions } from './installed-plugin-definition.js';
import { resolve } from 'node:path';
import type { SandboxEffects, SandboxIdentity } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import type { HostPluginCaller } from '@molis-ai/molis-work-contracts/platform/app-host';
import { pluginErrors, type PluginContribution, type PluginInstanceRecord, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { homeIntegrationRegistry } from './builtin-integrations.js';
import { createCallConnectionsPort } from './connector-plugin-requests.js';
import { sandboxedIntegrationDefinition } from './sandbox-integration.js';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { openProjectVersionStores } from './project-version-stores.js';
import type { AgentRelease, PluginPrompt } from '@molis-ai/molis-work-plugin-studio';
// The Host's coupling to the plugin builder stays in this file: the lifecycle module takes these types from here.
export type { AgentBuilderPorts, AgentRelease, AgentBuild } from '@molis-ai/molis-work-plugin-studio';
import { projectPluginPlatformExtension, projectPluginSchemaInspector } from "./project-plugin-databases.js";
import { stageProjectDatabaseDiscard, SqlitePluginPrivateStorage } from '@molis-ai/molis-work-plugin-runtime';
import { SandboxError, type SandboxServices } from '@molis-ai/molis-work-plugin-sandbox';
import type { LocalProjectDatabase } from './project-database.js';
import type { PluginPlatform, PluginPlatformOptions } from './plugin-platform.js';
import { ensureProjectPlugins, projectPlatformActions } from './project-plugins.js';
import { existingPartitionPluginHost } from './partition-plugin-host.js';
import { closePlugin, supervisedInstall } from './plugin-platform-close.js';
import { configuredModelChoices } from './configured-models.js';
import { studioStorage } from './plugin-builder/storage.js';
import { installedVersion, type InstalledPackageControl, type InstalledRelease } from './installed-release.js';
import { SandboxPackageStore } from './sandbox-package-store.js';
import { isSkillPackReplacement } from './package-upgrade.js';
import { HomeConsentLedger } from './home-plugin-store.js';
import { publisherStanding, publisherStops } from './installed-publisher-standing.js';
import type { CapabilityImplementations } from './installed-plugin-capabilities.js';
import { capabilityCatalog, catalogCapabilities, registerPlatformCapabilities, type ProjectActions } from './installed-plugin-catalog.js';
import { hostNetwork } from './installed-plugin-network.js';
import { pluginSecrets } from './installed-plugin-secrets.js';
import { discardSandboxPartitionLibraries } from './plugin-sandbox-partition-library.js';
import { createPluginModelGeneration } from './installed-plugin-model.js';
import { APPROVED_KEY, installedLifecycle, uninstallInstalledRecord, type InstalledLifecycleContext } from './installed-plugin-lifecycle.js';
import { installedApprovals, installedCatalog, installedOffers, installedRecords, isInstalledPackage, isPersonalSkillPack, packagedReleases, installedPackageRecovery } from './installed-plugin-common.js';
import { forgetInstallationConnections } from './plugin-installation-cleanup.js';
import { forgetTaskGrantSubjects } from './task-grant-subjects.js';
import { RecoveryErrors } from './installed-recovery-errors.js';
import { hostLog } from './host-log.js';
import type { PluginUninstallTarget } from '@molis-ai/molis-work-contracts/platform/plugin-trust';

export const INSTALLED_MODEL_KEY = 'plugin-builder:agent-studio:model';

export interface InstalledPluginHostOptions {
  store: LocalProjectDatabase;
  projectId: string;
  homeDirectory: string;
  actorId?: string;
  routePrefix?: string;
  actions?: PluginPlatformOptions['actions'] & Pick<ProjectActions, 'inspect'>;
  dependencyCheck?: PluginPlatformOptions['dependencyCheck'];
  /** Explicit fixture/embed replacement only; production uses the shared Home inference owner. */
  generate?: CapabilityImplementations['generate'];
  /**
   * The plugins this partition enables (`partition_plugins`), read from the project catalog: a signed package is installed here when it is one
   * of them (batch 109-3), whatever other partitions run it. Without it (a standalone test library) every installation is here.
   */
  membership?: () => Promise<PartitionMembers | null>;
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
/** The open installed-plugin hosts of this process, for a version switch in one partition to stop and restart the package in the others (ruling (a)). */
const live = new Set<{ home: string; projectId: string; suspend(pluginId: string): Promise<void>; reload(pluginId: string): Promise<void> }>();

/** Passive projection of the project's installed plugins once they are open; never opens them. They run on the project's own platform. */
export async function runningInstalledPlugins(store: LocalProjectDatabase, projectId: string): Promise<InstalledPluginHost | null> {
  const entry = hosts.get(store)?.get(projectId);
  return entry ? entry.ready : null;
}
/** The refusal a sandbox's Host call gets once the installation it belongs to is no longer the running one (a project's or the Home's). */
export const staleInstallation = (message = '插件的安装执行身份已失效'): SandboxError => new SandboxError('plugin.capability_denied', message);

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

export function ensureInstalledPlugins(options: InstalledPluginHostOptions): Promise<InstalledPluginHost> {
  const boards = hosts.get(options.store) ?? new Map();
  const identity = { home: resolve(options.homeDirectory), actor: options.actorId ?? 'web-user', project: options.actions?.project_id ?? options.projectId };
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
  const { store, projectId, homeDirectory } = options, storage = studioStorage(store.db, projectId);
  let trials: SandboxTrials | undefined;
  const given = options.actions ?? standaloneActions(projectId);
  const opened = await projectPlatform(options, given), platform = opened.platform;
  // The platform's own action handle, so what the Runtime registered for a package is the registration this host follows (one per registry).
  const actions: typeof given = { ...opened.actions, ...('inspect' in given && given.inspect ? { inspect: given.inspect } : {}) };
  const offers = installedOffers(), { exposed } = offers;
  let closed = false;
  const catalog = installedCatalog(homeDirectory, offers, () => capabilityCatalog(actions, options.actorId ?? 'web-user'), () => closed);
  const privateStorage = new SqlitePluginPrivateStorage(store.db);
  const ledger = new HomeConsentLedger(homeDirectory), standing = publisherStanding(ledger);
  // What is installed here came from a signed package a pinned publisher made, the studio's own included (PG-083). A row the studio's earlier unsigned
  // channel left is not one: it is not listed, started or read (user decision 2026-11-21, nothing is migrated).
  // Installed here: enabled in this partition (`partition_plugins`), or being installed into it now. The Home's one install table lists every
  // partition's packages; each partition lists, starts and controls only its own (batch 109-3).
  let here: ReadonlySet<string> | undefined;
  // Switched off here by the person (「停用」, kept in `partition_plugins`): restored here off, never started, until they enable it again. A stop
  // the system made (a crash, idle) is only the instance's, in memory, and does not hold it off after a restart.
  let switchedOff: Set<string> = new Set();
  const installing = new Set<string>();
  const packages = new SandboxPackageStore(homeDirectory);
  // A personal Skill pack is a member of every partition, later ones included (user decision 2026-11-28): installed here wherever it was installed from.
  // Whether a release is one is read from its package once: the same release (id, publisher, version, digest) always answers the same.
  const personalReleases = new Map<string, boolean>();
  const personalRow = (row: PluginInstanceRecord) => {
    const key = JSON.stringify([row.plugin_id, row.publisher_signature, row.version, row.manifest_digest]);
    let personal = personalReleases.get(key);
    if (personal === undefined) personalReleases.set(key, personal = isPersonalSkillPack(packages.installedManifest(row)));
    return personal;
  };
  const personalPack = (pluginId: string) => {
    const row = platform.runtime.list().find(item => item.plugin_id === pluginId && isInstalledPackage(item) && item.state !== 'uninstalled');
    return !!row && personalRow(row);
  };
  const listedHere = (pluginId: string) => !here || here.has(pluginId) || installing.has(pluginId);
  const isHere = (pluginId: string) => listedHere(pluginId) || personalPack(pluginId);
  const readHere = async () => {
    const listed = await options.membership?.();
    here = listed ? new Set(listed.plugins) : undefined;
    switchedOff = new Set(listed?.disabled ?? []);
  };
  await readHere();
  // A package with a library in each partition runs as its own (package, partition) instance (ruling (b), batch 109-3): its running state is that
  // instance's, so its row is read there while it is open; every other row from the partition's platform. Both read the Home's one install table.
  const partitionHost = () => existingPartitionPluginHost(homeDirectory);
  const platformNow = (pluginId: string): PluginPlatform => partitionHost()?.signedPlatform(pluginId, projectId) ?? platform;
  const platformOf = async (pluginId: string, installId: string, manifest: PluginManifest | undefined): Promise<PluginPlatform> => {
    if (!manifest?.databases?.partition) return platform;
    const host = partitionHost();
    if (!host) throw new SandboxError('plugin.capability_denied', '这个插件按分区运行，需要分区插件宿主');
    return host.signedInstance(pluginId, projectId, installId);
  };
  const listed = installedRecords(() => platform.runtime.list().map(row => {
    const own = partitionHost()?.signedPlatform(row.plugin_id, projectId);
    return own ? own.runtime.list().find(item => item.install_id === row.install_id) ?? row : row;
  }), record => isInstalledPackage(record) && (listedHere(record.plugin_id) || personalRow(record)));
  const { pendingUninstalls } = listed;
  // The plugins this host has listed as its own: the close stops those even when a record went missing since, and never the built-in ones beside them.
  const owned = new Set<string>();
  // Taken out of this partition by a membership change (not uninstalled, not switched off): the only revoked ones a rejoin starts again.
  const takenOut = new Set<string>();
  const own = <T extends { plugin_id: string } | null | undefined>(row: T): T => {
    if (row) owned.add(row.plugin_id);
    return row;
  };
  const records = () => listed.records().map(own);
  const recordFor: typeof listed.recordFor = (pluginId, retryUninstall) => own(listed.recordFor(pluginId, retryUninstall));
  const packagedFor = packagedReleases(packages, standing);
  const releaseFor = (pluginId: string): InstalledRelease | undefined => {
    const record = recordFor(pluginId);
    if (!record) return undefined;
    try { return packagedFor(record); } catch (error) { recoveryErrors.set(pluginId, error); return undefined; }
  };
  // A personal Skill pack's approval is its installation's (install means grant): a partition it joins by itself has given it none of its own.
  const approvalHere = installedApprovals(storage);
  const approvedFor = (pluginId: string) => approvalHere(pluginId) ?? (personalPack(pluginId) ? releaseFor(pluginId)?.permissions ?? null : null);
  const titleOf = (pluginId: string) => releaseFor(pluginId)?.design.title ?? trials?.title(pluginId);
  const assertInstalled = (identity: Readonly<SandboxIdentity>) => {
    const record = recordFor(identity.pluginId);
    if (closed || identity.namespace !== 'installed' || identity.projectId !== projectId || !record || record.install_id !== identity.installationId || record.state !== 'running' || !standing.trusted(record)) {
      throw staleInstallation();
    }
  };
  const grantedCapabilities = (identity: Readonly<SandboxIdentity>) => sandboxGrants(identity, trials, { recordFor, releaseFor, approvedFor });
  const capabilityFor = (live: (identity: Readonly<SandboxIdentity>) => boolean): NonNullable<SandboxServices['capability']> => catalogCapabilities({ actions, catalog, live, author: titleOf,
    declaration: identity => sandboxDeclaration(identity, trials, release => manifestOf(release), { recordFor, releaseFor }),
    granted: grantedCapabilities });
  // One set per installation at the Home level, whichever partition runs it (spec 4.2 第 6 条, batch 109-3): never this project's.
  const secrets = pluginSecrets(homeDirectory);
  const network = hostNetwork({ reach: identity => identity.namespace === 'installed' ? 'all' : 'read', secret: (installId, name) => secrets.resolve(installId, name) });
  const generate = options.generate ?? createPluginModelGeneration({ homeDirectory,
    declaredPrompts: async (pluginId, caller) => {
      if (closed || caller?.project_id !== actions.project_id || !caller.plugin_install_id) throw new SandboxError('plugin.capability_denied', '模型调用缺少当前项目的执行身份');
      const trial = await trials?.prompts(caller.plugin_install_id, pluginId);
      if (trial) return { kind: 'preview', prompts: trial };
      const record = recordFor(pluginId), installed = releaseFor(pluginId);
      if (!record || record.install_id !== caller.plugin_install_id || record.state !== 'running' || !installed?.packaged) throw new SandboxError('plugin.capability_denied', '模型调用的安装执行身份已失效');
      return { kind: 'installed', registration: pluginAgentRegistration(definition(installed, approvedFor(pluginId) ?? installed.permissions))! };
    },
    selection: () => { const raw = storage.get(INSTALLED_MODEL_KEY); return raw ? JSON.parse(raw) : configuredModelChoices(homeDirectory)[0] ?? null; } });
  const disposePlatform = registerPlatformCapabilities(actions, { generate });
  const recoveryErrors = new RecoveryErrors();
  // An integration package offers sources, no actions: its instance here joins the installation's sources in the Home's registry while it runs.
  const integrations = integrationAttachments(homeDirectory, projectId, pluginId => platformNow(pluginId).supervisor.contribution(pluginId), recordFor, () => closed);
  const withdraw = (pluginId: string) => {
    offers.withdraw(pluginId);
    integrations.detach(pluginId);
  };
  const exposeActions = installedPluginExposure({ actions, platformFor: platformNow, exposed, recoveryErrors, recordFor, closed: () => closed, withdraw, changed: offers.changed, catalog });
  const expose: typeof exposeActions = (release, onFailure) => release.packaged?.manifest.kind === 'integration' ? integrations.attach(release) : exposeActions(release, onFailure);
  const connections = createCallConnectionsPort(homeDirectory);
  const { definition, manifestOf, forget: forgetDefinitions } = installedDefinitions({ home: homeDirectory, catalog, capabilityFor, network, assertInstalled, grantedCapabilities,
    integration: (release, approved, assertLive) => sandboxedIntegrationDefinition(release, approved, { home: homeDirectory, connections, assertLive }),
    holdAgentDefinitions: (definition, installId) => registerPluginAgentDefinitions(pluginHomeFor(homeDirectory), definition, installId, platform.runtime.get(installId)) });
  const declared = declaredOnlyHolds(pluginHomeFor(homeDirectory));
  const registerPrompts = (release: InstalledRelease, state: 'enabled' | 'disabled') => {
    const record = recordFor(release.pluginId);
    if (!record || !release.packaged || record.version !== installedVersion(release)) return;
    const value = definition(release, approvedFor(release.pluginId) ?? release.permissions);
    rememberInstalledMemoryScene(projectId, release.pluginId, state === 'enabled' ? value.manifest.memory_scene : undefined);
    declared.set(value, record.install_id, state); updatePluginAgentDefinitions(pluginHomeFor(homeDirectory), value, record.install_id, state, record.installation_generation);
    reconcileSkillSettings(homeDirectory, projectId, record.install_id, (value.manifest.methods ?? []).map(method => method.skill_id));
  };
  const stops = publisherStops({
    standing, platformFor: platformNow, recoveryErrors,
    withdraw: id => {
      withdraw(id);
      declared.release(id);
      forgetInstalledMemoryScene(projectId, id);
    },
    records,
  });
  const lifecycleContext: InstalledLifecycleContext = { platform, platformOf, installedManifest: record => packages.installedManifest(record),
    beforeInstallationChange: async pluginId => {
      for (const other of [...live]) if (other.home === resolve(homeDirectory) && other.projectId !== projectId) await other.suspend(pluginId);
    },
    afterInstallationChange: async pluginId => {
      for (const other of [...live]) if (other.home === resolve(homeDirectory) && other.projectId !== projectId) await other.reload(pluginId);
    },
    home: homeDirectory, library: store.path, project_id: projectId, storage, privateStorage, secrets, recoveryErrors, closed: () => closed, trusted: standing.trusted, recordFor, releaseFor, approvedFor, definition, expose, withdraw, registerPrompts,
    discardDatabase(previous, next) {
      const schema = (manifest?: PluginManifest) => manifest?.databases?.project && { declaration: manifest.databases.project, ...projectPluginPlatformExtension(manifest) };
      return stageProjectDatabaseDiscard(store.db, previous, schema(packages.installedManifest(previous)), schema(next), projectPluginSchemaInspector, store.path);
    },
    discardPartitionLibraries(record) {
      // The store name comes from the verified Manifest the installation was made from; with its kept package gone, nothing is removed.
      const declaration = packages.installedManifest(record)?.databases?.partition;
      if (declaration) discardSandboxPartitionLibraries(homeDirectory, declaration.store_name);
    },
    async forget(pluginId, installId) {
      declared.release(pluginId);
      forgetInstalledMemoryScene(projectId, pluginId);
      forgetPluginAgentDefinitions(pluginHomeFor(homeDirectory), installId);
      forgetDefinitions(pluginId);
      // The account it used for each of its records here goes with it; its installation slot's account is every project's, and goes with the last one (BL-596).
      forgetInstallationConnections(homeDirectory, installId, { kind: "project", project_id: projectId });
      // What the person let its tasks here read goes with it too (task grant subjects of this installation in this project).
      await forgetTaskGrantSubjects(homeDirectory, subject => subject.plugin_install_id === installId && subject.project_id === projectId, "uninstalled");
    } };
  const lifecycle = installedLifecycle(lifecycleContext);
  const close = async () => {
    if (closed) return;
    closed = true; disposePlatform(); declared.releaseAll(); forgetProjectInstalledMemoryScenes(projectId);
    for (const id of [...exposed.keys()]) withdraw(id);
    const failures: unknown[] = [];
    // The platform is the project's: closing the installed plugins stops and revokes theirs, never the built-in ones beside them, and
    // the project's own release closes the rest (its jobs, its coordination). Closing is not switching a plugin off: see closePlugin.
    try {
      records();
    } catch (error) {
      failures.push(error);
    }
    for (const pluginId of platform.supervisor.enabledPluginIds()) {
      if (owned.has(pluginId)) await closePlugin(platform, pluginId, supervisedInstall(platform, pluginId), failures);
    }
    // Its own instances stop with it (ruling (b)); the partition's release stops any it did not list.
    for (const pluginId of owned) await partitionHost()?.stopSigned(pluginId, projectId).catch(error => { failures.push(error); });
    live.delete(reloading);
    if (failures.length) throw new AggregateError(failures, '安装插件停止失败');
  };
  /**
   * Another partition changes the Home's one installation of this package (a version switch, ruling (a), or an uninstall, batch 109-3): its
   * instance here stops first, so no process holds its library here and nothing here offers the release being replaced, and afterwards follows
   * the installation: it starts again on whichever release is then installed, under that release's approval (install means grant), and off
   * where the person switched it off here; an installation that is no longer installed is let go here as where it was taken off.
   */
  const suspended = new Map<string, string>();
  const stopHere = async (pluginId: string, installId: string) => {
    withdraw(pluginId);
    declared.release(pluginId);
    const running = platformNow(pluginId);
    running.supervisor.revoke(pluginId);
    // On the partition's platform the instance lives in its Runtime: it stops before the installation changes under it, as a close stops it, not as
    // a switch-off (the person's 停用 here stays what `partition_plugins` says).
    if (running === platform) await closePlugin(platform, pluginId, supervisedInstall(platform, pluginId) ?? installId, []);
    await partitionHost()?.stopSigned(pluginId, projectId);
  };
  const reloading = { home: resolve(homeDirectory), projectId,
    async suspend(pluginId: string) {
      const record = recordFor(pluginId);
      if (closed || !owned.has(pluginId) || !record) return;
      suspended.set(pluginId, record.install_id);
      await stopHere(pluginId, record.install_id);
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
      await stopHere(pluginId, record.install_id);
      const release = releaseFor(pluginId);
      if (release) storage.set(APPROVED_KEY + pluginId, JSON.stringify(release.permissions));
      try { await recovery.restoreOne(record); } catch (error) { recoveryErrors.set(pluginId, error); }
    } };
  /**
   * An installation taken off from another partition goes here too, by the Runtime's own uninstall of its tombstone: without the Host's clean-up
   * it writes nothing and runs this partition's executor clean-up (what the installation was granted and kept here), and the Runtime here lets
   * go of its implementation, so the same package can be installed again. Then what the Host holds for it here, and its approval here.
   */
  const letGo = async (pluginId: string, installId: string) => {
    owned.delete(pluginId);
    recoveryErrors.delete(pluginId);
    try {
      await platform.runtime.uninstall(installId);
    } finally {
      storage.delete(APPROVED_KEY + pluginId);
      await lifecycleContext.forget(pluginId, installId);
    }
  };
  live.add(reloading);
  const recovery = installedPackageRecovery({ packages, scope: 'project', recordFor, records, standing, stops, releaseFor, approvedFor, recoveryErrors, registerPrompts, platform, platformOf, platformNow, definition, expose,
    heldOffHere: record => switchedOff.has(record.plugin_id),
    unapproved: '找不到此安装的批准记录，请在创作台卸载并保留数据，再重新确认安装' });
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
        for (const row of here.runtime.list().filter(item => item.plugin_id === pluginId && isInstalledPackage(item) && item.state === 'running')) {
          await here.runtime.stop(row.install_id).catch((error: unknown) => {
            if (!(error instanceof ActionError && error.code === 'plugin.state_invalid')) throw error;
          });
        }
        await partitionHost()?.stopSigned(pluginId, projectId);
        owned.delete(pluginId);
        takenOut.add(pluginId);
      }
      await startNewlyHere();
      await stops.reconcile();
      if (exposed.size) await catalog();
    };
    /**
     * Installations enabled in this partition since it opened (with a package installed into it, `enable_with`, or by the person) start here.
     * The approval is the installation's: one this partition has not recorded is the one its package was installed with.
     */
    async function startNewlyHere() {
      for (const record of records()) {
        const pluginId = record.plugin_id;
        // The supervisor answers `null` for a plugin it never started here: only one it knows (running, stopped or failed) is already here. One
        // this partition revoked when it was taken out (`takenOut`, now a member again) is not: restoring it starts it again. One revoked by an
        // uninstall stays revoked. One stopped while another partition moves its libraries starts again only when that switch is over (`reload`).
        const known = platformNow(pluginId).supervisor.state(pluginId);
        const back = takenOut.has(pluginId) && known?.code === 'plugin.revoked' && record.state !== 'uninstalled';
        if (installing.has(pluginId) || suspended.has(pluginId) || recoveryErrors.has(pluginId) || known != null && !back) continue;
        const release = releaseFor(pluginId);
        if (!release) continue;
        // The installation's approval goes with it (user decision 2026-11-28): enabling it in another partition does not ask again.
        if (!approvedFor(pluginId)) storage.set(APPROVED_KEY + pluginId, JSON.stringify(release.permissions));
        // Taken out of this partition and a member again: its record here was stopped as a 「停用」 stops one, so it comes back as 「启用」 brings
        // one back. A person's own 「停用」 here (`switchedOff`) stays off.
        takenOut.delete(pluginId);
        const rejoined = back && record.state === 'disabled' && !switchedOff.has(pluginId);
        try { await (rejoined ? lifecycle('enable', release, {}) : recovery.restoreOne(record)); } catch (error) { recoveryErrors.set(pluginId, error); }
      }
    }
    return { platform, platformFor: platformNow, storage, actions, catalog, capabilityFor, network, secrets, lifecycle, recovery, close, records, releaseFor, recoveryErrors,
      /** Installs a release read from a signed package, under the trust it carries; the person's approval of its permissions is `consent`. A package of a plugin already installed here is its upgrade (BL-623). */
      /**
       * A package installed into this partition is enabled here (`enableHere`, the project catalog's `partition_plugins`) once its installation
       * stands. One the Home already has from another partition is enabled here at the version it is, under the approval given now, or
       * upgraded first when the package is newer (its partition libraries then move in every partition, ruling (a)).
       */
      installPackage: async (release: InstalledRelease, input: { consent: true; enableHere?: (pluginId: string) => Promise<void>; onlyHere?: (pluginId: string) => Promise<void> } & InstalledPackageControl) => {
        const { enableHere, onlyHere, replaceSkillPack, ...control } = input, pluginId = release.pluginId, next = release.packaged?.manifest;
        const standing = platform.runtime.list().find(item => item.plugin_id === pluginId && isInstalledPackage(item) && item.state !== 'uninstalled');
        // A Skill pack has no versions (user decision 2026-11-28): one that changes scope, is not a higher version, or is other content under a
        // version already kept replaces the installed pack.
        const standingScope = standing && packages.installedManifest(standing)?.runtime?.scope === 'home' ? 'home' : 'project';
        const replacing = next && standing && ((replaceSkillPack && next.kind === 'content')
          || isSkillPackReplacement(next, { version: standing.version, scope: standingScope, here: isHere(pluginId) })) ? standing : undefined;
        const elsewhere = !replacing && !isHere(pluginId) ? standing : undefined;
        installing.add(pluginId);
        try {
          if (replacing && next) {
            if (replacing.publisher_signature !== next.publisher.signature) throw pluginErrors.definition_conflict('这个插件已经由另一个发布者装了，两边不能互相替换：先卸载，再装');
            // The installed pack comes off as an uninstall does, in every partition (BL-b47), its Skill settings with it; the new one is installed
            // in its own scope. The person's own pack that becomes a project's is in this partition alone: the partitions it was a member of leave it.
            await uninstallInstalledRecord(lifecycleContext, pluginId, { keepData: false, ...control.assertCurrent ? { assertCurrent: control.assertCurrent } : {} });
            // Only the latest stays: the replaced pack's kept package goes from the store, or is written over when it is kept under the same version.
            // An upgrade keeps its earlier packages, which the person's own and imported Skills count their identities and versions from.
            if (replacing.version !== next.version) packages.discardReplacedSkillPack(pluginId, replacing.publisher_signature, replacing.version);
            replaceSkillPack?.();
            await lifecycle('install', release, { ...control, refresh: refreshPublicActions });
            if (standingScope === 'home' && !isPersonalSkillPack(next)) await onlyHere?.(pluginId);
          } else if (elsewhere && elsewhere.version === installedVersion(release)) {
            if (elsewhere.publisher_signature !== release.packaged?.manifest.publisher.signature) throw pluginErrors.definition_conflict('这个插件已经由另一个发布者装进别的空间');
            control.assertCurrent?.();
            storage.set(APPROVED_KEY + pluginId, JSON.stringify(release.permissions));
            await recovery.restoreOne(recordFor(pluginId) ?? elsewhere, control.assertCurrent);
            await refreshPublicActions();
            control.complete?.();
          } else {
            replaceSkillPack?.();
            await lifecycle(recordFor(pluginId) ? 'upgrade' : 'install', release, { ...control, refresh: refreshPublicActions });
          }
          await enableHere?.(pluginId);
          if (here) here = new Set([...here, pluginId]);
        } finally { installing.delete(pluginId); }
        // What it enabled with it here (`dependencies[].enable_with`) starts too.
        await readHere();
        await startNewlyHere();
      },
      packageOf: (pluginId: string) => packages.packageForControl(recordFor(pluginId)),
      /** Takes a signed package's installation off from its trusted row, its package not read; and the tombstones whose clean-up did not finish, listed until it has (BL-915). */
      uninstall: (pluginId: string, input: { keepData?: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }) => uninstallInstalledRecord(lifecycleContext, pluginId, input),
      pendingUninstalls,
      /** The studio answers for its trials while it is open; the returned function takes the answer back. Without it a trial reaches nothing. */
      useTrials(source: SandboxTrials) {
        trials = source;
        return () => { if (trials === source) trials = undefined; };
      },
      refreshPublicActions, reconcilePublishers: stops.reconcile,
      /** The person's 「停用」 (`off`) or enable here was just recorded in the catalog: a restore here from now on reads it so. */
      noteSwitchedOff(pluginId: string, off: boolean) {
        if (off) switchedOff.add(pluginId);
        else switchedOff.delete(pluginId);
      },
      installations: () => records().map(item => ({ record: item, pluginId: item.plugin_id, publisher: item.publisher_signature, version: Number(item.version.split('.')[0]),
        state: recoveryErrors.has(item.plugin_id) ? 'failed' : item.state, effects: approvedFor(item.plugin_id) ?? {}, ...(recoveryErrors.has(item.plugin_id) ? { error: recoveryErrors.get(item.plugin_id) } : {}) })) };
  } catch (error) { await close(); throw error; }
}

/**
 * A signed integration package's instance in this partition, as the Home's integration registry holds it (BL-530, batch 109-3). The sources
 * are the installation's, at the Home level like its secrets (user decision 2026-11-28): the registry declares them once for the installation
 * and binds each partition's pulls to that partition's instance, which answers only while it runs here as the installation the Home recorded.
 */
function integrationAttachments(home: string, partitionId: string, contribution: (pluginId: string) => PluginContribution | null,
  recordFor: (pluginId: string) => PluginInstanceRecord | undefined, closed: () => boolean) {
  const attached = new Map<string, symbol>();
  return {
    async attach(release: InstalledRelease): Promise<void> {
      const pluginId = release.pluginId, record = recordFor(pluginId), manifest = release.packaged!.manifest;
      const active = () => {
        const now = recordFor(pluginId);
        return !closed() && now?.state === 'running' && now.install_id === record?.install_id
          && now.installation_generation === record?.installation_generation && now.version === manifest.version && now.publisher_signature === manifest.publisher.signature;
      };
      if (!record || !active()) throw new Error('原插件安装或启用状态已变化，不能登记它的集成');
      const prior = attached.get(pluginId), token = Symbol();
      attached.set(pluginId, token);
      const live = () => attached.get(pluginId) === token && active();
      const forget = () => { if (attached.get(pluginId) === token) { if (prior) attached.set(pluginId, prior); else attached.delete(pluginId); } };
      try {
        const registry = await homeIntegrationRegistry(home);
        if (!await registry.attach(manifest, record.install_id, () => contribution(pluginId), live, release.packaged!.localePacks, partitionId)) forget();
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

async function projectPlatform(options: InstalledPluginHostOptions, actions: PluginPlatformOptions['actions']): Promise<{ platform: PluginPlatform; actions: PluginPlatformOptions['actions'] }> {
  const state = await ensureProjectPlugins({ store: options.store, ...openProjectVersionStores(options.store), projectId: options.projectId, actorId: options.actorId ?? 'web-user',
    homeDirectory: options.homeDirectory, actions, ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}), ...(options.routePrefix === undefined ? {} : { routePrefix: options.routePrefix }) });
  if (!state.platform) throw new Error(state.error ?? '项目插件平台没有启动，安装的插件也无法运行');
  return { platform: state.platform, actions: projectPlatformActions(options.store, options.projectId) ?? actions };
}

/**
 * What a trial of an unpublished build may reach, answered by the studio for the builds it holds (47-1: this host reads no build). Each
 * answer is nothing for an identity that is not one of its live trials.
 */
export interface SandboxTrials {
  /** The Manifest the trial's build would install with, for the caller its capability calls run under (S-15). */
  declaration(identity: Readonly<SandboxIdentity>): HostPluginCaller['declaration'] | undefined;
  /** The capabilities its design declares (its writes stay stand-ins). */
  grants(identity: Readonly<SandboxIdentity>): readonly string[];
  /** The prompts a trial's model call may name, read from its build's sources; throws when the trial's build is gone. */
  prompts(installId: string, pluginId: string): Promise<readonly PluginPrompt[] | undefined>;
  /** A build's title, naming the author of a capability call. */
  title(pluginId: string): string | undefined;
}

/**
 * What a sandboxed plugin declared to the Host, for the caller its capability calls run under (S-15): the Manifest its running
 * installation was started with, or for a trial, the one its build would install with. Anything else has declared nothing.
 */
export function sandboxDeclaration(identity: Readonly<SandboxIdentity>, trials: SandboxTrials | undefined, started: (release: AgentRelease) => PluginManifest | undefined,
  installed: { recordFor(pluginId: string): { install_id: string; state: string } | undefined; releaseFor(pluginId: string): AgentRelease | undefined }): HostPluginCaller['declaration'] | undefined {
  if (identity.namespace === 'installed') {
    const record = installed.recordFor(identity.pluginId);
    const release = record?.install_id === identity.installationId && record.state === 'running' ? installed.releaseFor(identity.pluginId) : undefined;
    const manifest = release && started(release);
    return manifest ? { manifest } : undefined;
  }
  return trials?.declaration(identity);
}

/**
 * The capabilities a sandbox identity may reach: for an installed plugin, those its running release declares and the person
 * approved; for a trial, what the studio answers for it.
 */
export function sandboxGrants(identity: Readonly<SandboxIdentity>, trials: SandboxTrials | undefined, installed: { recordFor(pluginId: string): { install_id: string; state: string } | undefined;
  releaseFor(pluginId: string): AgentRelease | undefined; approvedFor(pluginId: string): SandboxEffects | null }): readonly string[] {
  if (identity.namespace === 'installed') {
    const record = installed.recordFor(identity.pluginId), approved = installed.approvedFor(identity.pluginId)?.capabilities ?? [];
    const release = record?.install_id === identity.installationId && record.state === 'running' ? installed.releaseFor(identity.pluginId) : undefined;
    return (release?.permissions.capabilities ?? []).filter(id => approved.includes(id));
  }
  return trials?.grants(identity) ?? [];
}

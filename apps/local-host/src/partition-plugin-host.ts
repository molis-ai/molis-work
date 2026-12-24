import type { PluginIntegrationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { existsSync, mkdirSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { servesSyncCollection } from "./declared-plugin-sync.js";
import { pluginReachDirectory } from "./effective-plugin-manifests.js";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { installedLocalePacks } from "./installed-code-definition.js";
import {
  forgetInstallationPlatformRecords, markPartitionChanged, type PartitionPlatformServices,
  partitionIdsOnDisk, partitionOverviewLibraries, registerPartitionDue,
} from "./partition-platform-services.js";
import {
  PartitionPluginAssembly, type PartitionStopReason, partitionInstallationIds, partitionLifecycleRecords,
} from "./partition-plugin-assembly.js";
import {
  dropPartitionPluginHost, existingPartitionPluginHost, keepPartitionPluginHost, partitionHostHome,
} from "./partition-plugin-hosts.js";
import {
  closePartitionHost, entryOf, fixtureManifestOf, holdPartitionInstall, installDatabaseOf, manifestOf,
  notePartitionStore, openPluginInstance, type PartitionHostState, type PartitionOpener, type PartitionPeer,
  PartitionPeers, type PartitionPluginInstance, partitionMembersOf, partitionPluginFailure, reconcile,
  releasePartition, runningPlatform, runningPlatforms, type StartInstance, startPartitionPlugin,
  startPartitionServices, stopPartitionPlugin, syncInstalledEntries,
} from "./partition-plugin-runtime.js";
import { inPluginChangeRound } from "./partition-plugin-scope.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { PartitionPluginEntry, PluginPlatform } from "./plugin-platform.js";
import { ensurePreinstalled } from "./preinstall-reconcile.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { type ProjectPluginRefreshResult, withPartitionMembershipCatalog } from "./project-plugin-state.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

/**
 * The Host's per-partition assembly (specs/unified-partition-plugins §4.2 第 2 条, batch 107): one for each Home, holding the assembly that runs
 * a plugin with a library in each partition as one instance per (plugin, partition), and the partition platform services (the due timer, the
 * overview) once the Host starts them.
 *
 * - **Who runs**: the plugins a partition enables (`partition_plugins`, read as the project's plugin list); an instance is started when its
 *   partition is opened (an `open` lease held while it stays open), when a due entry fires, or when a push or a synchronized write arrives.
 * - **Idle**: an instance with no lease stops after `PARTITION_PLUGIN_IDLE_MS`; a sweep runs while the Host does.
 * - **Membership**: a plugin taken out of a partition stops there, and its due entries and overview rows there go (`pluginDisabled`). While
 *   the partition is open, the project omits disabled plugins from discovery and refuses calls to their actions by reference (BL-088, `registerPluginOffHere`).
 * - **What an instance reaches**: its own partition's library and files (S-partition-isolation), and installation records from the Home's one
 *   install table, with its lifecycle kept by that instance alone, in memory per (install, partition). A person's 「停用」 in a partition is
 *   the exception: it is kept in the partition's member row (`partition_plugins.disabled_at`), so the installation is restored off there after
 *   a restart until they enable it again (user decision 2026-11-28); a stop the system makes (an error, idle) stays in memory.
 */
export { PartitionPeers, type PartitionOpener, type PartitionPeer, type PartitionPluginInstance };

/** The host whose instances run on a project's store, so closing that store stops them. */
const storeHosts = new WeakMap<LocalProjectDatabase, PartitionPluginHost>();

/** This Home's partition plugin host, made on first use. */
export function partitionPluginHostFor(home: string, startInstance: StartInstance): PartitionPluginHost {
  const running = existingPartitionPluginHost(home);
  if (running) return running;
  const host = new PartitionPluginHost(partitionHostHome(home), startInstance);
  keepPartitionPluginHost(host);
  return host;
}

/** Stops the instances that run on this store, before it closes; none when nothing of the partition assembly used it. */
export async function releasePartitionPlugins(store: LocalProjectDatabase, partitionId: string): Promise<void> {
  await storeHosts.get(store)?.releasePartition(partitionId);
}

/**
 * A synchronized write or a restore reached a partition: its overview is read again on the next open and nothing is started (§6.1). Through the
 * running services when the Host has them, else straight to the overview index (a restore runs without a Host).
 */
export function partitionChanged(home: string, partitionId: string, installId?: string): void {
  const services = existingPartitionPluginHost(home)?.services;
  if (services) void services.partitionChanged(partitionId, installId);
  else markPartitionChanged(home, partitionId, installId);
}

/**
 * Reconcile one changed member with its retained library. Enabling reads only its projection to arm reminders, even in a closed partition.
 * Disabling clears its due entries and cached rows, including the projection owned in the shared project database.
 */
export function partitionPluginMembershipChanged(home: string, pluginId: string, partitionId: string, enabled: boolean): void {
  const host = existingPartitionPluginHost(home);
  const entry = pluginReachDirectory(home).get(pluginId);
  const manifest = entry?.manifest ?? host?.fixtureManifest(pluginId);
  if (!manifest) return;
  const installId = entry?.record?.install_id ?? installIdentity(manifest);
  if (enabled) {
    if (manifest.overview_projection?.kinds.length) partitionChanged(home, partitionId, installId);
    if (manifest.overview_projection?.rolling_window) {
      const [library] = partitionOverviewLibraries(home, [{ partition_id: partitionId, plugins: [{ install_id: installId, manifest }] }]);
      if (library && existsSync(library.path)) {
        registerPartitionDue(home, { partition_id: partitionId, plugin_id: pluginId, install_id: installId },
          { entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date().toISOString() });
      }
    }
    return;
  }
  if (host?.services) host.services.pluginDisabled(installId, partitionId);
  else forgetInstallationPlatformRecords(home, installId, partitionId, { dataGoes: false, installedElsewhere: true });
  if (host && !host.isPartitionOpen(partitionId)) {
    void host.stopPlugin(pluginId, partitionId).catch(error => {
      hostLog.warn("plugins", "partition_plugin_stop_failed", error, { plugin_id: pluginId, partition_id: partitionId });
    });
  }
}

/**
 * The plugins whose installation is this Home's and whose lifecycle each partition keeps: not Home plugins, though in the same install
 * table. Read from the install table's rows alone, building no entry, when no host runs the Home's partitions.
 */
export function perPartitionPlugins(home: string): ReadonlySet<string> {
  const host = existingPartitionPluginHost(home);
  return host ? new Set(host.plugins()) : partitionInstallationIds(partitionHostHome(home));
}

/** A restore replaced the Home's files: every partition's libraries are read into the overview again on its next open, and nothing starts. */
export function homeRestored(home: string): void {
  for (const partitionId of partitionIdsOnDisk(home)) partitionChanged(home, partitionId);
}

/**
 * An installation's package was switched (113 item 20 S2): the install id stays, the code and whatever its upgrade wrote do not, so its
 * libraries are read into the overview again in every partition, as after a synchronized write. Nothing starts.
 */
export function installationChanged(home: string, installId: string): void {
  for (const partitionId of partitionIdsOnDisk(home)) partitionChanged(home, partitionId, installId);
}

/**
 * The same installation is about to be switched: its overview is marked in every partition and nothing is read, so the mark is still on
 * disk when the Runtime commits. Every failure is thrown together as one AggregateError once every partition was tried.
 */
export function installationMarked(home: string, installId: string): void {
  const services = existingPartitionPluginHost(home)?.services;
  const failures: unknown[] = [];
  for (const partitionId of partitionIdsOnDisk(home)) {
    try {
      if (services) services.overview.markDirty(partitionId, installId);
      else markPartitionChanged(home, partitionId, installId);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "plugin installation could not be marked in every partition");
}

export class PartitionPluginHost {
  readonly assembly: PartitionPluginAssembly<PartitionPluginInstance>;
  services: PartitionPlatformServices | undefined;
  closed = false;
  private readonly state: PartitionHostState;

  constructor(readonly home: string, startInstance: StartInstance) {
    this.assembly = new PartitionPluginAssembly<PartitionPluginInstance>({
      home,
      partitioned: pluginId => entryOf(this.state, pluginId) !== undefined,
      members: async partitionId => (await partitionMembersOf(this.state, partitionId)).members,
      installation: pluginId => {
        const manifest = manifestOf(this.state, pluginId);
        return manifest ? { install_id: installIdentity(manifest) } : null;
      },
      start: (scope, reason) => startPartitionPlugin(this.state, scope, reason),
      lifecycle: partitionLifecycleRecords(home),
    });
    this.state = {
      host: this, startInstance, entries: new Map(), fixtureIds: new Set(), installedStamp: undefined,
      open: new Map(), failures: new Map(), incompleteStarts: new Map(), installs: undefined,
      opener: undefined, sweep: undefined, originalsSweptAt: 0, stopAttentionMarks: undefined, rounds: new Map(),
      releasing: new Map(), peers: new Map(), installing: new Map(),
      bindStoreHost: store => { storeHosts.set(store, this); },
      closeHost: () => this.close(),
    };
  }

  /** Installs the release's preinstalled packages into this Home's install table, once while this host is open (`ensurePreinstalled`). */
  preinstall(registry?: SurfaceInstallRegistry): void {
    if (this.closed) return;
    ensurePreinstalled(
      { key: this.home, db: installDatabaseOf(this.state), home: this.home, consents: new HomeConsentLedger(this.home), ...(registry ? { registry } : {}) },
      { marked: installId => installationMarked(this.home, installId), changed: installId => installationChanged(this.home, installId) },
    );
  }

  /** The Host's test fixtures this host runs per partition, as the project's start reads them (scope and admission already applied). */
  declareFixtures(fixtures: readonly PartitionPluginEntry[]): void {
    for (const entry of fixtures) {
      const id = entry.definition.manifest.plugin_uuid;
      this.state.fixtureIds.add(id);
      this.state.entries.set(id, entry);
    }
  }

  /** Synchronizes every available installation of the Home into the single `entries` table (`P0-1 / host-01`). */
  syncInstalledEntries(force = false): void { syncInstalledEntries(this.state, force); }

  syncOwner(pluginId: string) {
    const entry = entryOf(this.state, pluginId);
    if (!entry) return null;
    const definition = entry.definition;
    if (!definition.manifest.sync?.collections.some(collection => servesSyncCollection(collection, "passive"))) return null;
    const installId = installIdentity(definition.manifest);
    return {
      definition, installId, preparePartitionSync: entry.preparePartitionSync,
      readLocalePacks: () => entry.localePacks?.(definition) ?? installedLocalePacks(definition) ?? pluginPackageText(definition.manifest, this.home),
      record: () => this.closed ? null : pluginInstallRecords(installDatabaseOf(this.state)).get(installId),
    };
  }

  /** The plugins run as their own (plugin, partition) instance (every available installation and the fixtures, in one table). */
  plugins(): readonly string[] {
    syncInstalledEntries(this.state);
    return [...this.state.entries.keys()];
  }

  /** The plugins whose Manifests declare such an integration. The integration registry knows one only while its plugin runs somewhere. */
  declaring(declares: (integration: PluginIntegrationDeclaration) => boolean): readonly string[] {
    return this.plugins().filter(id => this.state.entries.get(id)?.definition.manifest.integrations?.some(declares));
  }

  /** Whether this partition is currently held open by the Host. */
  isPartitionOpen(partitionId: string): boolean { return this.state.open.has(partitionId); }

  /** The Home's one install database (`plugin-runtime.db`), opened once and shared across this Home's partition instances. */
  installDb() { return installDatabaseOf(this.state); }

  /** R8, C-10: fixtures explicitly admitted by this Host have no Home installation before first start. */
  fixtureManifest(pluginId: string): PluginManifest | undefined { return fixtureManifestOf(this.state, pluginId); }

  /** Reads the original publisher's declared name without opening a partition or starting a plugin. */
  installationName(pluginId: string, installId: string): string | undefined {
    const entry = entryOf(this.state, pluginId);
    if (!entry || installIdentity(entry.definition.manifest) !== installId) return undefined;
    const { manifest } = entry.definition;
    const reader = entry.localePacks?.(entry.definition) ?? installedLocalePacks(entry.definition);
    return resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, manifestWordResolver(reader));
  }

  /** A partition's database is open: its per-partition plugins' installation records are read from the Home install table from now on. */
  noteStore(partition: LocalProjectDatabase, partitionId: string): void { notePartitionStore(this.state, partition, partitionId); }

  /** The Host starts the services (due timer, overview) and the idle sweep, and says how a partition that is not open is opened and whether it still owns the Home's storage (C-12). */
  startServices(opener: PartitionOpener, assertOwner: () => void): void { startPartitionServices(this.state, opener, assertOwner); }

  /** The instance this plugin runs on in this partition, if it is running; never starts one. */
  platform(pluginId: string, partitionId: string): PluginPlatform | undefined { return runningPlatform(this.state, pluginId, partitionId); }

  /** Opens or reuses a `(plugin, partition)` instance inside the single `this.assembly` while its partition is open (`P0-1 / host-01`). */
  openPluginInstance(pluginId: string, partitionId: string, installId: string): Promise<PluginPlatform> {
    return openPluginInstance(this.state, pluginId, partitionId, installId);
  }

  /** Holds a package install in flight so membership rounds leave its instance to that install until it commits (`P0-1 / host-01`). */
  holdInstall(pluginId: string, partitionId: string): () => void { return holdPartitionInstall(this.state, pluginId, partitionId); }

  /** Stops a plugin's unified `assembly` instances, in one partition or across all partitions (optionally skipping `except`) (`C-09`). */
  stopPlugin(pluginId: string | undefined, partitionId?: string, except?: string, reason: PartitionStopReason = "plugin"): Promise<void> {
    return stopPartitionPlugin(this.state, pluginId, partitionId, except, reason);
  }

  /** Every `(plugin, partition)` instance running in this partition (built-ins, fixtures, and installed packages from one `assembly`). */
  platforms(partitionId: string): PluginPlatform[] { return runningPlatforms(this.state, partitionId); }

  /** Sum of domain journal cursors across every running plugin instance in this partition (`databases.partition`). */
  partitionJournalCursor(partitionId: string): number {
    let total = 0;
    for (const platform of this.platforms(partitionId)) total += platform.journalCursor();
    return total;
  }

  /** Hands every running instance of this partition the observers its entry points brought. */
  updateObservers(partitionId: string): void {
    for (const item of this.assembly.instances()) {
      if (item.partition_id === partitionId) this.assembly.started(item.plugin_id, partitionId)?.updateObservers();
    }
  }

  /** Why the plugin is not running in this partition, when it was asked to and failed. */
  failure(pluginId: string, partitionId: string) { return partitionPluginFailure(this.state, pluginId, partitionId); }

  /** The partition is open: its enabled plugins start and stay up while it does. */
  async openPartition(ports: ProjectPluginPorts): Promise<void> {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
    const partitionId = ports.projectId;
    if (ports.membersWithoutCatalog === "every shipped plugin" || everyShippedPluginWithoutCatalog(this.home)) {
      mkdirSync(partitionRoot(this.home, partitionId), { recursive: true, mode: 0o700 });
    }
    notePartitionStore(this.state, ports.store, ports.projectId);
    storeHosts.set(ports.store, this);
    const opened = this.state.open.get(partitionId);
    if (opened) opened.ports = ports;
    else this.state.open.set(partitionId, { ports, leases: new Map(), off: new Map() });
    await this.refresh(partitionId, "open");
  }

  /** Reads every open partition's membership again: the catalog was just bound, so a partition opened before it starts what it enables. */
  refreshOpen(): Promise<ProjectPluginRefreshResult[]> {
    return Promise.all([...this.state.open.keys()].map(partitionId => this.refresh(partitionId)));
  }

  /** Starts what the partition now enables and stops what it no longer does, with its due entries and overview rows there (`pluginDisabled`). */
  refresh(partitionId: string, reason: "open" | "refresh" = "refresh"): Promise<ProjectPluginRefreshResult> {
    // One round at a time per partition, so an earlier start cannot outlive a later stop.
    const next = (this.state.rounds.get(partitionId) ?? Promise.resolve())
      .then(() => inPluginChangeRound(this.home, () =>
        withPartitionMembershipCatalog(this.home, () => reconcile(this.state, partitionId, reason))));
    const tail = next.then(() => undefined, () => undefined);
    this.state.rounds.set(partitionId, tail);
    void tail.then(() => { if (this.state.rounds.get(partitionId) === tail) this.state.rounds.delete(partitionId); });
    return next;
  }

  /** The partition closes (its runtime, or the project is deleted): its leases go and every instance in it stops. */
  releasePartition(partitionId: string): Promise<void> { return releasePartition(this.state, partitionId); }

  close(): Promise<void> { return closePartitionHost(this.state, () => dropPartitionPluginHost(this)); }
}

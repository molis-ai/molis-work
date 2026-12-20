import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { servesSyncCollection } from "./declared-plugin-sync.js";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { readPartitionReachSync } from "./partition-plugin-reach.js";
import { resolveActionErrorText } from "./ui-error-words.js";
import { storedPluginFailureText } from "./installed-recovery-errors.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentCallId, newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { installIdentity, registerPluginOffHere, resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { installedLocalePacks } from "./installed-code-definition.js";
import { sweepHomeExtensionHosts } from "./extension-host/home-extension-host.js";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import { manifestWordResolver, pluginDisplayName, pluginPackageText } from "./ui-text-provider.js";
import type { PluginDueReminder, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OverviewLibrary } from "@molis-ai/molis-work-service-search";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { isHomePluginStoreRefusal, openHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";
import { inPluginChangeRound } from "./plugin-manifest-changes.js";
import { partitionReachesPlugin, pluginReachDirectory } from "./effective-plugin-manifests.js";
import { forgetInstalledPackageEntry, partitionInstallationIds, readInstalledPackageEntries } from "./partition-installed-entries.js";
import { isPreinstalledRecord } from "./preinstalled-packages.js";
import { pluginStopReason } from "./plugin-stop-words.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { closePartitionLibraries } from "./plugin-home-database-client.js";
import { PARTITION_PLUGIN_IDLE_MS, PartitionPluginAssembly, type PartitionPluginLease, type PartitionStopReason, type PartitionWakeReason } from "./partition-plugin-assembly.js";
import { notePartitionInstalls, pluginInstallRecords } from "./plugin-install-records.js";
import {
  ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary, forgetInstallationPlatformRecords,
  markPartitionChanged, partitionIdsOnDisk, partitionOverviewLibraries, PartitionPlatformServices, registerPartitionDue, type OverviewInstallation,
} from "./partition-platform-services.js";
import { onAttentionChangeOf } from "./attention-changes.js";
import type { PartitionPluginEntry, PluginPlatform, PluginPlatformEntry } from "./plugin-platform.js";
import { bindDeclaredDefaults } from "./plugin-default-bindings.js";
import { installationSwitchedOff, partitionPluginMembers, withPartitionMembershipCatalog, type PartitionPluginMembers, type ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import type { LocalProjectDatabase } from "./project-database.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import { REMINDER_LATE_MS, tellPartitionReminder } from "./partition-reminders.js";
import { dueWakeupRecord, partitionLifecycleRecords } from "./partition-observation.js";
import type { DueEntryRecord } from "@molis-ai/molis-work-service-scheduler";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { ensurePreinstalled, forgetPreinstalled } from "./preinstall-reconcile.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";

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

/** A started instance: its own platform, which serves its actions, routes and pages; nothing else runs on it. */
export interface PartitionPluginInstance {
  readonly platform: PluginPlatform;
  /** The partition's entry points arrived after it opened: hand the instance their observers too. */
  updateObservers(): void;
  stop(): Promise<void>;
}

/** What one running instance brings to the other instances of its partition. */
export interface PartitionPeer {
  readonly events: PluginPlatform["events"];
  readonly wiring: PluginPlatform["wiring"];
  readonly supervisor: Pick<PluginPlatform["supervisor"], "manifest" | "enabledPluginIds" | "observeActivation">;
  /** Reads its input ports again (a peer's output changed, or a peer left), once the partition's library is out of any transaction. */
  inputsChanged(): void;
  /** Binds its input ports' declared defaults again: a plugin of a peer, which may be one of their sources, started. */
  defaultsChanged(): void;
}

/**
 * A partition's running instances (one per plugin): one partition's plugins work together
 * across them as within one platform. Events: they share the partition's one event log (its main library), and an event one instance accepts is
 * offered to the others, whose own subscribers hear it from their own cursors. Ports: the partition's main library keeps every binding and output
 * row, so a plugin's output in one instance is a source for an input in another (`PluginInputGraph.joinPeers`), a published value has the others
 * read their inputs again, and a plugin that starts in one instance (its supervisor's activation, after its installation is resolved) has the
 * others bind their declared defaults again. The partition's assembly keeps one for
 * each partition it runs and hands it to every instance it starts there, so nothing crosses to another partition (C-11); an instance joins while
 * it runs.
 */
export class PartitionPeers {
  readonly #peers = new Set<PartitionPeer>();

  /** This instance joins the partition's others; the answer leaves them (the instance stops). */
  join(peer: PartitionPeer): () => void {
    const others = () => [...this.#peers].filter(other => other !== peer);
    this.#peers.add(peer);
    const stopObserving = peer.events.observeAccepted(record => {
      for (const other of others()) {
        // One instance's trouble is not the publisher's: its event stays in the log for that instance's own resume.
        try { other.events.offer(record); } catch { /* left for that instance's resume */ }
      }
    });
    const leaveWiring = peer.wiring.joinPeers({
      manifest: pluginId => others().find(other => other.supervisor.enabledPluginIds().includes(pluginId))?.supervisor.manifest(pluginId),
      enabledPluginIds: () => others().flatMap(other => other.supervisor.enabledPluginIds()),
    });
    const stopOutputs = peer.wiring.observeOutputs(() => { for (const other of others()) other.inputsChanged(); });
    // Told once the plugin is a source there (enabled, its installation resolved), not when the instance joins before it starts.
    const stopActivation = peer.supervisor.observeActivation(pluginId => {
      if (!peer.supervisor.manifest(pluginId)?.ports?.outputs.length) return;
      for (const other of others()) other.defaultsChanged();
    });
    return () => {
      stopObserving(); stopOutputs(); stopActivation(); leaveWiring();
      this.#peers.delete(peer);
      for (const other of this.#peers) other.inputsChanged();
    };
  }

  get empty(): boolean { return this.#peers.size === 0; }
}

/** Runs `work` with an opened partition's ports, opening its runtime if needed; the Host gives this, a bare platform has none. */
export type PartitionOpener = <Result>(partitionId: string, work: (ports: ProjectPluginPorts) => Promise<Result>) => Promise<Result>;

/** Starts the instance for one plugin in this partition. */
type StartInstance = (ports: ProjectPluginPorts, scope: import("./partition-plugin-assembly.js").PartitionPluginScope, entries: readonly PluginPlatformEntry[],
  installDatabase: ReturnType<typeof openHomePluginStore>["db"], peers: PartitionPeers, options: { keepFailedInstallation: boolean; openingPartition?: boolean }) => Promise<PartitionPluginInstance>;

/** How often the Host sweeps idle instances. */
const SWEEP_MS = 60_000;

const hosts = new Map<string, PartitionPluginHost>();
/** The host whose instances run on a project's store, so closing that store stops them. */
const storeHosts = new WeakMap<LocalProjectDatabase, PartitionPluginHost>();

/**
 * A Home's hosts are keyed by its real path. Every lookup of a running host asks (each action's availability does), so a path's real path is
 * read once; one that cannot be read yet (the Home is not made) is asked again next time. This rests on a Home's folder not being pointed
 * elsewhere while its host runs: the app opens one Home for its life and never moves the link to it, and a closed host forgets its path, so
 * a Home opened again (a test's, a restore's) is resolved afresh.
 */
const realHomes = new Map<string, string>();
const canonical = (home: string) => {
  const known = realHomes.get(home);
  if (known !== undefined) return known;
  try {
    const real = realpathSync(home);
    realHomes.set(home, real);
    return real;
  } catch { return home; }
};

/** This Home's partition plugin host, made on first use. */
export function partitionPluginHostFor(home: string, startInstance: StartInstance): PartitionPluginHost {
  const key = canonical(home);
  let host = hosts.get(key);
  if (!host || host.closed) {
    host = new PartitionPluginHost(key, startInstance);
    hosts.set(key, host);
  }
  return host;
}

/** This Home's partition plugin host when one exists; never makes one. */
export const existingPartitionPluginHost = (home: string | undefined): PartitionPluginHost | undefined => {
  if (home === undefined) return undefined;
  const host = hosts.get(canonical(home));
  return host && !host.closed ? host : undefined;
};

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
  return host ? host.partitionPlugins() : partitionInstallationIds(canonical(home));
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
 * disk when the Runtime commits. Read now, it would be cleared from the libraries as they were before the switch, and a Host that stops
 * between the commit and {@link installationChanged} would never read what the switch wrote. A partition whose mark fails does not keep
 * the ones after it unmarked; every failure is thrown together, as one AggregateError, once every partition was tried.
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

/** The provider its instance in a partition registers, by the one rule every installation's provider follows (`resolveActionProviderId`). */
const providerOf = (entry: PluginPlatformEntry) => resolveActionProviderId({ plugin_id: entry.definition.manifest.plugin_uuid });

export class PartitionPluginHost {
  readonly assembly: PartitionPluginAssembly<PartitionPluginInstance>;
  services: PartitionPlatformServices | undefined;
  closed = false;
  /**
   * The one per-partition declaration table (`P0-1 / host-01`, 129-6 ②): every available installation of the Home, preinstalled or installed
   * by a person, read from its row and its package, and the Host's own test fixtures.
   */
  private readonly entries = new Map<string, PartitionPluginEntry>();
  /** The Host's fixtures (`declareFixtures`): an installation sync never overwrites or evicts them, and they run without a partition membership. */
  private readonly fixtureIds = new Set<string>();
  /** Live SQLite stamp of Home's `plugin_runtime_installs` at the last `syncInstalledEntries()` pass. */
  private installedStamp: string | null | undefined = undefined;
  /** Ports of the partitions opened now, with the `open` lease each enabled plugin holds there. */
  private readonly open = new Map<string, { ports: ProjectPluginPorts; leases: Map<string, PartitionPluginLease>; off: Map<string, () => void> }>();
  /** Why a plugin did not start in a partition the last time it was asked to; cleared when it starts. */
  private readonly failures = new Map<string, Pick<ActionError, "text_key" | "text_args"> & { code: string | null; details?: Readonly<Record<string, number>> }>();
  /** The failed startup generation and the call that last attempted it. Route discovery and rendering can share a page request. */
  private readonly incompleteStarts = new Map<string, { generation: string; call: string | undefined }>();
  private installs: ReturnType<typeof openHomePluginStore> | undefined;
  private opener: PartitionOpener | undefined;
  private sweep: NodeJS.Timeout | undefined;
  private stopAttentionMarks: (() => void) | undefined;
  private readonly rounds = new Map<string, Promise<void>>();
  private readonly releasing = new Map<string, number>();
  /** Each running partition's event buses, given to every instance started there. */
  private readonly peers = new Map<string, PartitionPeers>();
  /**
   * Package installs in flight, keyed by `[pluginId, partitionId]` (count of holders). The install owns that instance until it commits and
   * makes the package a member (`enableHere`), so a membership round meanwhile does not take it for one that left the partition.
   */
  private readonly installing = new Map<string, number>();

  constructor(readonly home: string, private readonly startInstance: StartInstance) {
    this.assembly = new PartitionPluginAssembly<PartitionPluginInstance>({
      home,
      partitioned: pluginId => this.entryOf(pluginId) !== undefined,
      members: async partitionId => (await this.members(partitionId)).members,
      installation: pluginId => {
        const manifest = this.manifestOf(pluginId);
        return manifest ? { install_id: installIdentity(manifest) } : null;
      },
      start: (scope, reason) => this.start(scope, reason),
      lifecycle: partitionLifecycleRecords(home),
    });
  }

  /**
   * Installs the release's preinstalled packages into this Home's install table, once while this host is open (`ensurePreinstalled`):
   * before any partition opens, so every partition starts each plugin from its installation row.
   */
  preinstall(registry?: SurfaceInstallRegistry): void {
    if (this.closed) return;
    ensurePreinstalled({ key: this.home, db: this.installDatabase(), home: this.home, consents: new HomeConsentLedger(this.home), ...(registry ? { registry } : {}) },
      { marked: installId => installationMarked(this.home, installId), changed: installId => installationChanged(this.home, installId) });
  }

  /** The Host's test fixtures this host runs per partition, as the project's start reads them (scope and admission already applied). */
  declareFixtures(fixtures: readonly PartitionPluginEntry[]): void {
    for (const entry of fixtures) {
      const id = entry.definition.manifest.plugin_uuid;
      this.fixtureIds.add(id);
      this.entries.set(id, entry);
    }
  }

  /**
   * Synchronizes every available installation of the Home into the single `this.entries` table (`P0-1 / host-01`).
   * Called whenever the entries are asked for (a partition's membership, `plugins()`, an entry): it rebuilds them only when `plugin_runtime_installs`
   * changed on disk (O(1) stamp check when unchanged).
   */
  syncInstalledEntries(force = false): void {
    if (this.closed) return;
    const synced = readInstalledPackageEntries(this.home, force ? undefined : this.installedStamp);
    if (synced.unchanged) return;
    this.installedStamp = synced.stamp;
    for (const id of [...this.entries.keys()]) {
      if (this.fixtureIds.has(id) || this.entries.get(id) === synced.entries.get(id)) continue;
      for (const opened of this.open.values()) {
        opened.off.get(id)?.();
        opened.off.delete(id);
      }
      if (!synced.entries.has(id)) {
        this.entries.delete(id);
        forgetInstalledPackageEntry(this.home, id);
      }
    }
    for (const [id, entry] of synced.entries) {
      if (!this.fixtureIds.has(id)) this.entries.set(id, entry);
    }
  }

  /** Resolves any per-partition plugin entry (an installation or a fixture) from the unified `this.entries` table. */
  private entryOf(pluginId: string): PartitionPluginEntry | undefined {
    // A package refresh can never replace a fixture declared by this Host.
    if (!this.fixtureIds.has(pluginId)) this.syncInstalledEntries();
    return this.entries.get(pluginId);
  }

  syncOwner(pluginId: string) {
    const entry = this.entryOf(pluginId);
    if (!entry) return null;
    const definition = entry.definition;
    if (!definition.manifest.sync?.collections.some(collection => servesSyncCollection(collection, "passive"))) return null;
    const installId = installIdentity(definition.manifest);
    return { definition, installId, preparePartitionSync: entry.preparePartitionSync,
      readLocalePacks: () => entry.localePacks?.(definition) ?? installedLocalePacks(definition) ?? pluginPackageText(definition.manifest, this.home),
      record: () => this.closed ? null : pluginInstallRecords(this.installDatabase()).get(installId) };
  }

  /** The plugins run as their own (plugin, partition) instance (every available installation and the fixtures, in one table). */
  plugins(): readonly string[] {
    this.syncInstalledEntries();
    return [...this.entries.keys()];
  }

  /** Whether this partition is currently held open by the Host. */
  isPartitionOpen(partitionId: string): boolean {
    return this.open.has(partitionId);
  }

  /** The Home's one install database (`plugin-runtime.db`), opened once and shared across this Home's partition instances. */
  installDb() { return this.installDatabase(); }

  /** The Manifest of a plugin this Host runs per partition, as its installation declares it. */
  manifestOf(pluginId: string): PluginPlatformEntry["definition"]["manifest"] | undefined {
    const declaration = pluginReachDirectory(this.home).get(pluginId);
    if (declaration?.manifest || hasPackage(declaration?.record)) return declaration?.manifest;
    // A fixture's first partition can write an installation row without a packaged Manifest.
    return this.fixtureManifest(pluginId);
  }

  /** R8, C-10: fixtures explicitly admitted by this Host have no Home installation before first start. */
  fixtureManifest(pluginId: string): PluginManifest | undefined {
    return this.fixtureIds.has(pluginId) ? this.entries.get(pluginId)?.definition.manifest : undefined;
  }

  /** Reads the original publisher's declared name without opening a partition or starting a plugin. */
  installationName(pluginId: string, installId: string): string | undefined {
    const entry = this.entryOf(pluginId);
    if (!entry || installIdentity(entry.definition.manifest) !== installId) return undefined;
    const { manifest } = entry.definition;
    const reader = entry.localePacks?.(entry.definition) ?? installedLocalePacks(entry.definition);
    return resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, manifestWordResolver(reader));
  }

  /**
   * Every plugin whose installation is this Home's and whose lifecycle is each partition's: every available installation with code, and
   * the declared fixtures. Known before any of them started, so a partition's records read the same either way.
   */
  partitionPlugins(): ReadonlySet<string> {
    this.syncInstalledEntries();
    return new Set(this.entries.keys());
  }

  /** A partition's database is open: its per-partition plugins' installation records are read from the Home install table from now on. */
  noteStore(partition: LocalProjectDatabase, partitionId: string): void {
    notePartitionInstalls(partition.db, () => this.installDatabase(), pluginId => this.platform(pluginId, partitionId)?.installRecords);
  }

  /** The Host starts the services (due timer, overview) and the idle sweep, and says how a partition that is not open is opened. */
  startServices(opener: PartitionOpener): void {
    if (this.closed) throw new Error("Partition plugin host closed");
    this.opener = opener;
    // A fired entry wakes only its (plugin, partition) instance and is handed to its `onDue` (batch 108); a reminder it raises goes to the
    // person. The entry is taken off only once this succeeded (`DueTimer`): a failure is tried again.
    this.services ??= new PartitionPlatformServices({ home: this.home, assembly: this.assembly,
      libraries: (partitionId, installId) => this.overviewLibrariesFor(partitionId, installId),
      deliverDue: (_lease, entry) => withCallId(newCallId(), async () => {
        const startedAt = new Date(), told = await this.deliverDue(entry);
        dueWakeupRecord(this.home, entry, startedAt, { outcome: told ? "succeeded" : "no_action" });
      }),
      // Every wake that failed, the instance not started included; the entry stays and is tried again.
      failed: (entry, error) => {
        dueWakeupRecord(this.home, entry, new Date(), { outcome: "failed", error });
        hostLog.warn("plugins", "partition_due_wake_failed", error, { plugin_id: entry.plugin_id, partition_id: entry.partition_id, entry_key: entry.entry_key });
      } });
    // Something waiting on the person may have changed in a partition: its "waiting on you" rows are read again on the next overview read
    // (R13), read-only; nothing is read now and nothing wakes.
    this.stopAttentionMarks ??= onAttentionChangeOf(partitionId => {
      if (partitionId !== null) try { this.services?.overview.markDirty(partitionId, ATTENTION_OVERVIEW_SOURCE); } catch { /* the next sync or restore marks it again */ }
    });
    this.sweep ??= setInterval(() => {
      void this.assembly.sweep().catch(() => {});
      void sweepHomeExtensionHosts(this.home, Date.now() - PARTITION_PLUGIN_IDLE_MS).catch(() => {});
    }, SWEEP_MS);
    this.sweep.unref?.();
  }

  /** Hands one fallen-due entry to the running instance and tells the person the reminder it raises, if any; answers whether it told one. */
  private async deliverDue(entry: DueEntryRecord): Promise<boolean> {
    const platform = this.platform(entry.plugin_id, entry.partition_id), manifest = this.manifestOf(entry.plugin_id);
    if (!platform || !manifest) throw new ActionError("actions.plugin_unavailable", "Plugin not running in this partition", { text_key: "common.error.plugin-unavailable" });
    const nowMs = Date.now();
    const late = nowMs - Date.parse(entry.due_at) > REMINDER_LATE_MS;
    const outcome = await platform.deliverDue(entry.plugin_id, {
      entry_key: entry.entry_key,
      due_at: entry.due_at,
      source: entry.source,
      late,
      delivered_at: new Date(nowMs).toISOString(),
    });
    if (entry.source === "plugin" && entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) return false;
    // An overview reminder the plugin does not speak for shows its overview row; `null` says it no longer stands.
    const reminder = outcome?.reminder !== undefined ? outcome.reminder : entry.source === "overview" ? await this.overviewReminder(entry, manifest) : null;
    if (!reminder) return false;
    await tellPartitionReminder(this.home, { partition_id: entry.partition_id, plugin_id: entry.plugin_id, install_id: entry.install_id, entry_key: entry.entry_key,
      due_at: entry.due_at, late, source_title: pluginDisplayName(manifest, null), title: reminder.title, open: reminder.open ?? null,
      ...(reminder.interrupted ? { interrupted: true } : {}) });
    return true;
  }

  /** The overview row behind a reminder time (`<kind>:<row_id>`), as the overview index read it from the plugin's table. */
  private async overviewReminder(entry: DueEntryRecord, manifest: PluginPlatformEntry["definition"]["manifest"]): Promise<PluginDueReminder | null> {
    const at = entry.entry_key.indexOf(":");
    if (at < 1 || !this.services) return null;
    const [library] = partitionOverviewLibraries(this.home, [{ partition_id: entry.partition_id, plugins: [{ install_id: entry.install_id, manifest }] }]);
    if (!library) throw new ActionError("actions.plugin_unavailable", "Reminder read unavailable", { text_key: "workbench.partition.error.reminders-unavailable" });
    const row = await this.services.overviewRow(library, entry.entry_key.slice(0, at), entry.entry_key.slice(at + 1));
    return typeof row?.fields.title === "string" && typeof row.fields.remind_at === "string" && Date.parse(row.fields.remind_at) === Date.parse(entry.due_at)
      ? { title: row.fields.title } : null;
  }

  /**
   * The overview libraries that stand in a partition now (one installation's, when given), resolved read-only without waking any plugin or
   * creating any database (V11). Empty when the catalog says the partition is not there. Throws when that cannot be told: the catalog cannot be
   * read, or the Home's install list cannot be read and the installation asked about is not one the Host knows without it.
   */
  private overviewLibrariesFor(partitionId: string, installId?: string): OverviewLibrary[] {
    const partitionReach = readPartitionReachSync(this.home, partitionId);
    if (partitionReach === null) return [];
    const libraries: OverviewLibrary[] = [];
    if (installId === undefined || installId === ATTENTION_OVERVIEW_SOURCE) {
      try { libraries.push(attentionOverviewLibrary(this.home, partitionId)); }
      catch (error) { if (!(error instanceof ActionError && error.code === "actions.forbidden")) throw error; }
      if (installId === ATTENTION_OVERVIEW_SOURCE) return libraries;
    }
    const candidates = new Map<string, OverviewInstallation>();
    const offer = (entryInstallId: string, manifest: PluginManifest) => {
      if (candidates.has(manifest.plugin_uuid) || !manifest.overview_projection?.kinds.length) return;
      if (installId !== undefined && entryInstallId !== installId) return;
      if (partitionReach && !partitionReachesPlugin(manifest.plugin_uuid, manifest,
        partitionReach.reachable, partitionReach.disabled, this.fixtureIds.has(manifest.plugin_uuid))) return;
      candidates.set(manifest.plugin_uuid, { install_id: entryInstallId, manifest });
    };
    let directory;
    try { directory = pluginReachDirectory(this.home); }
    catch (error) {
      if (!isHomePluginStoreRefusal(error)) throw error;
      directory = pluginReachDirectory();
      if (installId !== undefined && !directory.has(installId) && !this.fixtureIds.has(installId)) throw error;
    }
    for (const { manifest, record } of directory.values()) {
      if (manifest && (!record || isAvailableInstallState(record))) {
        offer(record?.install_id ?? installIdentity(manifest), manifest);
      }
    }
    for (const id of this.fixtureIds) {
      if (directory.has(id)) continue;
      const manifest = this.entries.get(id)?.definition.manifest;
      if (manifest) offer(installIdentity(manifest), manifest);
    }
    if (candidates.size > 0) {
      libraries.push(...partitionOverviewLibraries(this.home, [{ partition_id: partitionId, plugins: [...candidates.values()] }]));
    }
    return libraries;
  }

  /** Resolve enabled plugins (installations and fixtures) through one unified membership read (`P0-1 / host-01`). */
  private async members(partitionId: string): Promise<PartitionPluginMembers> {
    this.syncInstalledEntries();
    return partitionPluginMembers(
      this.home,
      partitionId,
      this.entries,
      this.fixtureIds,
      this.open.get(partitionId)?.ports.membersWithoutCatalog === "every shipped plugin",
      pluginId => {
        const platform = this.assembly.started(pluginId, partitionId)?.platform;
        return platform?.supervisor.state(pluginId)?.code === "plugin.revoked" && platform.installRecords.get(pluginId)?.state === "disabled";
      },
    );
  }

  private installDatabase() {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
    return (this.installs ??= openHomePluginStore(this.home)).db;
  }

  private partitionPeers(partitionId: string): PartitionPeers {
    let peers = this.peers.get(partitionId);
    if (!peers) this.peers.set(partitionId, peers = new PartitionPeers());
    return peers;
  }

  private async start(scope: import("./partition-plugin-assembly.js").PartitionPluginScope, reason: PartitionWakeReason): Promise<PartitionPluginInstance> {
    if (this.closed || this.releasing.has(scope.partition_id)) throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
    const entry = this.entryOf(scope.plugin_id);
    if (!entry) throw new ActionError("actions.plugin_unavailable", "Plugin does not run per partition", { text_key: "common.error.unavailable" });
    const entries = [entry];
    const needsOpenPartition = reason === "open" || reason === "refresh";
    const run = async (ports: ProjectPluginPorts) => {
      if (this.closed || this.releasing.has(scope.partition_id)) throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
      this.noteStore(ports.store, ports.projectId);
      // A failed start of an installed plugin stays as its instance, to be recovered there (`startPartitionPluginInstance`).
      const instance = await this.startInstance(ports, scope, entries, this.installDatabase(), this.partitionPeers(scope.partition_id), {
        keepFailedInstallation: true,
        openingPartition: reason !== "refresh",
      });
      if (this.closed || this.releasing.has(scope.partition_id)) {
        await instance.stop().catch(() => {});
        throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
      }
      storeHosts.set(ports.store, this);
      return instance;
    };
    const opened = this.open.get(scope.partition_id);
    if (opened) {
      const instance = await run(opened.ports);
      if (needsOpenPartition && (this.open.get(scope.partition_id) !== opened || this.releasing.has(scope.partition_id))) {
        await instance.stop().catch(() => {});
        throw new ActionError("actions.plugin_unavailable", "Partition closed", { text_key: "workbench.partition.error.closed" });
      }
      return instance;
    }
    if (needsOpenPartition || !this.opener) throw new ActionError("actions.plugin_unavailable", "Partition not open", { text_key: "workbench.partition.error.closed" });
    return this.opener(scope.partition_id, run);
  }

  /** The instance this plugin runs on in this partition, if it is running; never starts one. */
  platform(pluginId: string, partitionId: string): PluginPlatform | undefined {
    const instance = this.assembly.started(pluginId, partitionId);
    if (instance) return instance.platform;
    // Hand-installed test plugins can share a platform. A shared Home row alone does not own an activation.
    const matches = this.platforms(partitionId).filter(platform => platform.supervisor.state(pluginId) !== null || platform.hasInstanceRecord(pluginId));
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Opens or reuses a `(plugin, partition)` instance inside the single `this.assembly` while its partition is open (`P0-1 / host-01`):
   * seamlessly reuses an already-running (including cold-woken) instance with the same `installId`, or starts a bare instance for package
   * lifecycle management (`install`, `disabled`-overlay restore, `upgrade`, `uninstall`) with an open lease tracked on the partition.
   */
  async openPluginInstance(pluginId: string, partitionId: string, installId: string): Promise<PluginPlatform> {
    if (this.closed || this.releasing.has(partitionId)) throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
    const opened = this.open.get(partitionId);
    if (!opened) throw new ActionError("actions.plugin_unavailable", "Partition not open", { text_key: "workbench.partition.error.closed" });
    const { handle, lease } = await this.assembly.attach(pluginId, partitionId, installId, async scope => {
      if (this.closed || this.releasing.has(partitionId) || this.open.get(partitionId) !== opened) {
        throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
      }
      const instance = await this.startInstance(opened.ports, scope, [], this.installDatabase(), this.partitionPeers(partitionId), { keepFailedInstallation: true });
      if (this.closed || this.releasing.has(partitionId) || this.open.get(partitionId) !== opened) {
        await instance.stop().catch(() => {});
        throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
      }
      storeHosts.set(opened.ports.store, this);
      return instance;
    });
    if (this.closed || this.releasing.has(partitionId) || this.open.get(partitionId) !== opened) {
      lease.release();
      if (!this.open.has(partitionId)) await this.assembly.stopPlugin(pluginId, partitionId).catch(() => {});
      throw new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });
    }
    if (opened.leases.has(pluginId)) lease.release();
    else opened.leases.set(pluginId, lease);
    return handle.platform;
  }

  /**
   * A package is being installed (or upgraded, or enabled from another partition) into this partition: until the answer is called, the
   * partition's membership rounds leave its instance to that install, which becomes a member only once it commits (`P0-1 / host-01`). A
   * finished install is a member then; one that did not finish took its own start back and is stopped by the next round.
   */
  holdInstall(pluginId: string, partitionId: string): () => void {
    const key = JSON.stringify([pluginId, partitionId]);
    this.installing.set(key, (this.installing.get(key) ?? 0) + 1);
    const opened = this.open.get(partitionId);
    opened?.off.get(pluginId)?.();
    opened?.off.delete(pluginId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.installing.get(key) ?? 1) - 1;
      if (remaining <= 0) this.installing.delete(key);
      else this.installing.set(key, remaining);
    };
  }

  /** Stops a plugin's unified `assembly` instances, in one partition or across all partitions (optionally skipping `except`), and refreshes cached package entries (`C-09`). */
  async stopPlugin(pluginId: string | undefined, partitionId?: string, except?: string, reason: PartitionStopReason = "plugin"): Promise<void> {
    forgetInstalledPackageEntry(this.home, pluginId);
    this.installedStamp = undefined;
    const releaseOpenLease = (plugin: string, part: string) => {
      const opened = this.open.get(part);
      opened?.leases.get(plugin)?.release();
      opened?.leases.delete(plugin);
    };
    if (pluginId !== undefined && partitionId !== undefined) {
      if (partitionId === except) return;
      releaseOpenLease(pluginId, partitionId);
      await this.assembly.stopPlugin(pluginId, partitionId, reason);
      return;
    }
    if (pluginId !== undefined) {
      for (const part of this.open.keys()) if (part !== except) releaseOpenLease(pluginId, part);
      await this.assembly.stopPlugin(pluginId, undefined, reason, except);
      return;
    }
    const failures: unknown[] = [];
    for (const { plugin_id: plugin, partition_id: part } of this.assembly.instances()) {
      if ((partitionId !== undefined && part !== partitionId) || part === except) continue;
      releaseOpenLease(plugin, part);
      try { await this.assembly.stopPlugin(plugin, part, reason); } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Failed to stop plugin instances");
  }

  /** Every `(plugin, partition)` instance running in this partition (built-ins, fixtures, and installed packages from one `assembly`). */
  platforms(partitionId: string): PluginPlatform[] {
    return this.assembly.instances()
      .filter(item => item.partition_id === partitionId)
      .flatMap(item => this.assembly.started(item.plugin_id, partitionId)?.platform ?? []);
  }

  /** Sum of domain journal cursors across every running plugin instance in this partition (`databases.partition`). */
  partitionJournalCursor(partitionId: string): number {
    let total = 0;
    for (const platform of this.platforms(partitionId)) total += platform.journalCursor();
    return total;
  }

  /** Every platform running in this partition. */
  private allPlatforms(partitionId: string): PluginPlatform[] {
    return this.platforms(partitionId);
  }

  /** Hands every running instance of this partition the observers its entry points brought. */
  updateObservers(partitionId: string): void {
    for (const item of this.assembly.instances()) {
      if (item.partition_id === partitionId) this.assembly.started(item.plugin_id, partitionId)?.updateObservers();
    }
  }

  /** Why the plugin is not running in this partition, when it was asked to and failed. */
  failure(pluginId: string, partitionId: string): { reason: string; code: string | null; details?: Readonly<Record<string, number>> } | undefined {
    const recorded = this.failures.get(JSON.stringify([pluginId, partitionId]));
    // A plugin's own instance that did not start is said in the platform's words, read in the current language; the code says why.
    if (recorded) return { reason: resolveActionErrorText(recorded) ?? uiText.text("workbench.project-plugin-stages.start-failed"), code: recorded.code, ...(recorded.details ? { details: recorded.details } : {}) };
    // An instance kept in its failed state (`startPartitionPluginInstance`): its supervisor says why, with the Runtime's code for it.
    const platform = this.assembly.started(pluginId, partitionId)?.platform, state = platform?.supervisor.state(pluginId);
    if (!platform || !state || (state.status !== "failed" && state.status !== "blocked")) return undefined;
    let code = state.code;
    try { if (state.install_id) code = platform.runtime.get(state.install_id).last_error_code ?? code; } catch { /* the supervisor's code stands */ }
    // The platform's words for it (`pluginStopReason`), not the message the start threw.
    return { reason: pluginStopReason(platform, pluginId) ?? uiText.text("workbench.project-plugin-stages.plugin-not-running"), code, ...(state.details ? { details: state.details } : {}) };
  }

  /** The partition is open: its enabled plugins start and stay up while it does. */
  async openPartition(ports: ProjectPluginPorts): Promise<void> {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
    const partitionId = ports.projectId;
    if (ports.membersWithoutCatalog === "every shipped plugin" || everyShippedPluginWithoutCatalog(this.home)) {
      mkdirSync(partitionRoot(this.home, partitionId), { recursive: true, mode: 0o700 });
    }
    this.noteStore(ports.store, ports.projectId);
    storeHosts.set(ports.store, this);
    const opened = this.open.get(partitionId);
    if (opened) { opened.ports = ports; } else this.open.set(partitionId, { ports, leases: new Map(), off: new Map() });
    await this.refresh(partitionId, "open");
  }

  /** Reads every open partition's membership again: the catalog was just bound, so a partition opened before it starts what it enables. */
  refreshOpen(): Promise<ProjectPluginRefreshResult[]> {
    return Promise.all([...this.open.keys()].map(partitionId => this.refresh(partitionId)));
  }

  /**
   * Starts what the partition now enables and stops what it no longer does, with its due entries and overview rows there (`pluginDisabled`).
   * Answers the switches it could not finish, as the project's refresh does.
   */
  refresh(partitionId: string, reason: "open" | "refresh" = "refresh"): Promise<ProjectPluginRefreshResult> {
    // One round at a time per partition, so an earlier start cannot outlive a later stop.
    const next = (this.rounds.get(partitionId) ?? Promise.resolve())
      .then(() => inPluginChangeRound(this.home, () =>
        withPartitionMembershipCatalog(this.home, () => this.reconcile(partitionId, reason))));
    const tail = next.then(() => undefined, () => undefined);
    this.rounds.set(partitionId, tail);
    void tail.then(() => { if (this.rounds.get(partitionId) === tail) this.rounds.delete(partitionId); });
    return next;
  }

  private async reconcile(partitionId: string, reason: "open" | "refresh"): Promise<ProjectPluginRefreshResult> {
    const opened = this.open.get(partitionId);
    if (!opened || this.closed || this.releasing.has(partitionId)) return [];
    // Unknown membership (no catalog bound) starts no plugin of the build and stops or disables nothing: a stop here would also drop the
    // plugin's due entries and overview rows in this partition, a write no one asked for.
    let read = await this.members(partitionId), members = new Set(read.members);
    if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
    const unfinished: { plugin_id: string; desired_enabled: boolean; reason: string }[] = [];
    let waited = false;
    const order = [...this.entries.keys()].sort();
    // On a cold start the oldest installation gets first claim. Live membership changes keep their switch order.
    if (!opened.leases.size && members.size > 1) {
      const installRecords = pluginInstallRecords(opened.ports.store.db);
      const installs = installRecords.list().filter(isAvailableInstallState);
      const installed = new Map(installs.map(row => [row.plugin_id, Date.parse(row.installed_at)]));
      order.sort((a, b) => (installed.get(a) ?? Infinity) - (installed.get(b) ?? Infinity));
      // Record the opening members together. Each instance still checks its current installation and consent when it starts.
      if (reason === "open" && opened.ports.recordBuildMemberPermissions) {
        const starting = order.filter(id => members.has(id) && !this.assembly.hasActiveOrStarting(id, partitionId)
          && isPreinstalledRecord(installRecords.get(id)) && !installationSwitchedOff({ installRecords }, id));
        if (starting.length) {
          await opened.ports.recordBuildMemberPermissions(starting);
          waited = true;
        }
      }
    }
    for (const pluginId of order) {
      if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
      if (waited) {
        read = await this.members(partitionId);
        members = new Set(read.members);
        waited = false;
        if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
      }
      const key = JSON.stringify([pluginId, partitionId]);
      const held = opened.leases.get(pluginId);
      if (members.has(pluginId)) {
        // Opening a page while switched off can leave a disabled overlay in the assembly. Re-enabling in the
        // catalog must retire that overlay before acquiring a runnable instance. Never enable a disabled Home row.
        const overlay = opened.off.has(pluginId) && !this.installing.has(key) ? this.assembly.started(pluginId, partitionId)?.platform : undefined;
        const installed = overlay && pluginInstallRecords(this.installDatabase()).get(pluginId);
        const replaceOverlay = overlay?.supervisor.state(pluginId)?.code === "plugin.revoked"
          && overlay.installRecords.get(pluginId)?.state === "disabled" && installed && isAvailableInstallState(installed);
        // Its own instance answers from now on.
        opened.off.get(pluginId)?.();
        opened.off.delete(pluginId);
        const existing = held && !replaceOverlay && !this.assembly.hasUnfinishedStop(pluginId, partitionId) ? this.assembly.started(pluginId, partitionId) : undefined;
        if (existing) {
          const state = existing.platform.supervisor.state(pluginId);
          const pending = this.incompleteStarts.get(key);
          if (state?.status === "failed" && pending) {
            const record = state.install_id && existing.platform.installRecords.get(state.install_id);
            if (!record || record.state !== "crashed" || record.installation_generation !== pending.generation) {
              this.incompleteStarts.delete(key);
              continue;
            }
            const call = currentCallId();
            if (reason !== "open" || (call !== undefined && call === pending.call)) {
              unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
              continue;
            }
            waited = true;
            pending.call = call;
            const retried = await existing.platform.supervisor.restart(pluginId);
            if (retried.status === "running") {
              this.incompleteStarts.delete(key);
              this.failures.delete(key);
              bindDeclaredDefaults(existing.platform, partitionId, opened.ports.actorId);
            } else {
              unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
            }
          }
          continue;
        }
        held?.release();
        opened.leases.delete(pluginId);
        try {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          waited = true;
          if (replaceOverlay) await this.assembly.stopPlugin(pluginId, partitionId);
          const lease = await this.assembly.acquire(pluginId, partitionId, reason);
          // Closed while it started: the lease goes with the partition.
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) {
            lease.release();
            if (!this.open.has(partitionId)) await this.assembly.stopPlugin(pluginId, partitionId).catch(() => {});
            return [];
          }
          if (opened.leases.has(pluginId)) lease.release();
          else opened.leases.set(pluginId, lease);
          this.failures.delete(key);
          const startedPlatform = this.assembly.started(pluginId, partitionId)?.platform;
          const startedState = startedPlatform?.supervisor.state(pluginId);
          // An uninstalled plugin (`plugin.revoked`) or a pre-existing crashed/quarantined install (`plugin.state_invalid`) is
          // intentionally held back rather than an incomplete enable: recovery requires an explicit POST restart/release, never a GET refresh.
          if (startedPlatform && startedState?.status === "failed" && startedState.code !== "plugin.revoked" && startedState.code !== "plugin.state_invalid") {
            const record = startedState.install_id && startedPlatform.installRecords.get(startedState.install_id);
            if (record && record.state === "crashed") this.incompleteStarts.set(key, { generation: record.installation_generation, call: currentCallId() });
            unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
          } else {
            this.incompleteStarts.delete(key);
          }
        } catch (error) {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          // Which plugin in which partition, and the platform's code for why: never the plugin's own words.
          const causeCode = error instanceof ActionError ? (error.details as { code?: unknown } | undefined)?.code ?? error.code : undefined;
          const code = typeof causeCode === "string" ? causeCode : null;
          const version = error instanceof ActionError && error.details && typeof (error.details as { version?: unknown }).version === "object" && (error.details as { version?: unknown }).version !== null
            ? (error.details as { version: Readonly<Record<string, number>> }).version : undefined;
          hostLog.warn("plugins", "partition_plugin_start_failed", error, { plugin_id: pluginId, partition_id: partitionId, code });
          this.failures.set(key, { code, ...(version ? { details: version } : {}), ...storedPluginFailureText(error) });
          unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
        }
        continue;
      }
      // Not a member yet because its install has not committed: that install owns the instance (`holdInstall`).
      if (!read.known || this.installing.has(key)) continue;
      this.failures.delete(key);
      this.incompleteStarts.delete(key);
      const existing = this.assembly.started(pluginId, partitionId);
      const stoppedDisabledOverlay = existing !== undefined
        && !this.assembly.hasUnfinishedStop(pluginId, partitionId)
        && existing.platform.supervisor.state(pluginId)?.status !== "running"
        && existing.platform.installRecords.get(pluginId)?.state === "disabled";
      const running = !stoppedDisabledOverlay && (held !== undefined || this.assembly.hasActiveOrStarting(pluginId, partitionId));
      if (!stoppedDisabledOverlay) {
        held?.release();
        opened.leases.delete(pluginId);
      }
      if (running) {
        try {
          waited = true;
          await this.assembly.stopPlugin(pluginId, partitionId);
        } catch (error) {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          unfinished.push({ plugin_id: pluginId, desired_enabled: false, reason: resolveActionErrorText(error) ?? uiText.text("workbench.installed.error.stop-failed") });
          continue;
        }
      }
      const alreadyOff = opened.off.has(pluginId);
      if (running || (!alreadyOff && read.off.has(pluginId))) this.pluginDisabled(pluginId, partitionId);
      const entry = this.entries.get(pluginId);
      if (!read.off.has(pluginId)) {
        opened.off.get(pluginId)?.();
        opened.off.delete(pluginId);
      } else if (entry && !alreadyOff && this.open.get(partitionId) === opened && !this.releasing.has(partitionId) && !this.installing.has(key)) {
        opened.off.set(pluginId, registerPluginOffHere(opened.ports.actions.registry, entry.definition.manifest,
          { provider_id: providerOf(entry), plugin_install_id: installIdentity(entry.definition.manifest), project_id: partitionId }));
      }
    }
    return unfinished;
  }

  /** The plugin was taken out of a partition: its due entries and overview rows there go now (built-ins and external packages alike). */
  private pluginDisabled(pluginId: string, partitionId: string): void {
    const manifest = this.manifestOf(pluginId);
    if (!manifest) return;
    const installId = installIdentity(manifest);
    if (this.services) this.services.pluginDisabled(installId, partitionId);
    else forgetInstallationPlatformRecords(this.home, installId, partitionId, { dataGoes: false, installedElsewhere: true });
  }

  /** The partition closes (its runtime, or the project is deleted): its leases go and every instance in it stops. */
  async releasePartition(partitionId: string): Promise<void> {
    this.releasing.set(partitionId, (this.releasing.get(partitionId) ?? 0) + 1);
    try {
      const opened = this.open.get(partitionId);
      this.open.delete(partitionId);
      for (const lease of opened?.leases.values() ?? []) lease.release();
      for (const withdraw of opened?.off.values() ?? []) withdraw();
      let waited: Promise<void> | undefined;
      for (let pending = this.rounds.get(partitionId); pending && pending !== waited && !this.open.has(partitionId); pending = this.rounds.get(partitionId)) {
        waited = pending;
        await pending.catch(() => {});
      }
      for (const key of [...this.failures.keys()]) if ((JSON.parse(key) as string[])[1] === partitionId) this.failures.delete(key);
      for (const key of [...this.incompleteStarts.keys()]) if ((JSON.parse(key) as string[])[1] === partitionId) this.incompleteStarts.delete(key);
      await this.assembly.stopPartition(partitionId);
      closePartitionLibraries(this.home, partitionRoot(this.home, partitionId), { force: false });
      if (this.peers.get(partitionId)?.empty) this.peers.delete(partitionId);
      // Made by a bare project platform (no Host started the services): nothing keeps it once its last partition closed.
      if (!this.services && this.open.size === 0 && this.assembly.instances().length === 0) await this.close();
    } finally {
      const remaining = (this.releasing.get(partitionId) ?? 1) - 1;
      if (remaining <= 0) this.releasing.delete(partitionId);
      else this.releasing.set(partitionId, remaining);
    }
  }

  /** Whether an instance in this partition has background work that closing it would end. */
  hasWork(partitionId: string): boolean {
    return this.allPlatforms(partitionId).some(platform => platform.hasProjectWork(partitionId));
  }

  activeWorkCount(partitionId: string): number {
    return this.allPlatforms(partitionId).reduce((sum, platform) => sum + platform.activeWorkCount(), 0);
  }

  async close(): Promise<void> {
    this.stopAttentionMarks?.();
    this.stopAttentionMarks = undefined;
    if (this.closed) return;
    this.closed = true;
    if (this.sweep) clearInterval(this.sweep);
    for (const opened of this.open.values()) for (const withdraw of opened.off.values()) withdraw();
    this.open.clear();
    const failures: unknown[] = [];
    void this.services?.timer.close();
    await this.assembly.close().catch(error => { failures.push(error); });
    await this.services?.timer.drain().catch(error => { failures.push(error); });
    try { this.services?.close(); } catch (error) { failures.push(error); }
    try { this.installs?.db.close(); } catch (error) { failures.push(error); }
    this.services = undefined;
    this.installs = undefined;
    this.peers.clear();
    forgetInstalledPackageEntry(this.home);
    forgetPreinstalled(this.home);
    if (hosts.get(this.home) === this) hosts.delete(this.home);
    for (const [given, real] of realHomes) if (real === this.home) realHomes.delete(given);
    if (failures.length) throw new AggregateError(failures, "Partition plugin host close failed");
  }
}

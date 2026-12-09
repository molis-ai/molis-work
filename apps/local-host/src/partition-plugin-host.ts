import { OVERVIEW_REFRESH_ENTRY_KEY, type PartitionSyncContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionSyncBindings, declaresAttentionSync } from "./attention-sync.js";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installIdentity, registerPluginOffHere, resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { installedLocalePacks } from "./installed-plugin-definition.js";
import { manifestWordResolver } from "./ui-text-provider.js";
import type { PluginDueReminder, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import type { OverviewLibrary } from "@molis-ai/molis-work-service-search";
import { isHomePluginStoreRefusal, openHomePluginStore, withReadOnlyHomePluginStore, readHomePluginInstallations } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";
import { pluginStopReason } from "./plugin-stop-words.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assembledPerPartition, PARTITION_MAIN_GROUP, PartitionPluginAssembly, partitionPluginScope, type PartitionPluginLease, type PartitionWakeReason } from "./partition-plugin-assembly.js";
import { notePartitionInstalls, pluginInstallRecords } from "./plugin-install-records.js";
import { BUILTIN_PLUGIN_REGISTRY, builtinPluginByManifestId, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import {
  ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary, forgetInstallationPlatformRecords, forgetPartitionMainOverviewRows,
  markPartitionChanged, partitionIdsOnDisk, partitionOverviewLibraries, PartitionPlatformServices, registerPartitionDue, type OverviewInstallation,
} from "./partition-platform-services.js";
import { onAttentionChangeOf } from "./attention-changes.js";
import type { PluginPlatform, PluginPlatformEntry } from "./plugin-platform.js";
import { pluginReachable, projectReachablePlugins } from "./project-action-availability.js";
import { partitionPluginMembers, type PartitionPluginMembers, type ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import type { LocalProjectDatabase } from "./project-database.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import { REMINDER_LATE_MS, tellPartitionReminder } from "./partition-reminders.js";
import { dueWakeupRecord, partitionLifecycleRecords } from "./partition-observation.js";
import type { DueEntryRecord } from "@molis-ai/molis-work-service-scheduler";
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
 *   the partition is open, the actions of a plugin it does not enable are still listed there and answer that it is off here (BL-088, `registerPluginOffHere`).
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
  /**
   * The main-library group instance only: switches its members on and off as `partition_plugins` says now (the group is not restarted for it),
   * answering what it could not finish; null when it has no catalog to read.
   */
  refresh?(): Promise<ProjectPluginRefreshResult | null>;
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
 * A partition's running instances (the main-library group, each plugin with a library in each partition): one partition's plugins work together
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
    const stopActivation = peer.supervisor.observeActivation(() => { for (const other of others()) other.defaultsChanged(); });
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

/** Starts one instance: a (plugin, partition) instance is given its one entry, the main-library group instance every member it may run. */
type StartInstance = (ports: ProjectPluginPorts, scope: import("./partition-plugin-assembly.js").PartitionPluginScope, entries: readonly PluginPlatformEntry[],
  installDatabase: ReturnType<typeof openHomePluginStore>["db"], peers: PartitionPeers, options: { keepFailedInstallation: boolean }) => Promise<PartitionPluginInstance>;

/** How often the Host sweeps idle instances. */
const SWEEP_MS = 60_000;

const hosts = new Map<string, PartitionPluginHost>();
const PARTITION_BUILT_INS: readonly string[] = PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.project_runtime && assembledPerPartition(entry.manifest)).map(entry => entry.manifest.plugin_uuid);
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
  if (services) services.partitionChanged(partitionId, installId);
  else markPartitionChanged(home, partitionId, installId);
}

/**
 * Reconcile one changed member with its retained library. Enabling reads only its projection to arm reminders, even in a closed partition.
 * Disabling clears its due entries and cached rows, including the projection owned in the shared project database.
 */
export function partitionPluginMembershipChanged(home: string, pluginId: string, partitionId: string, enabled: boolean): void {
  const host = existingPartitionPluginHost(home);
  if (!enabled) host?.stopSyncTransport(pluginId, partitionId);
  const declared = host?.manifestOf(pluginId);
  const builtin = builtinPluginByManifestId(pluginId)?.manifest;
  let installed: { readonly install_id: string; readonly manifest: PluginManifest } | undefined;
  if (!declared && !builtin) {
    try {
      const found = readHomePluginInstallations(home, id => builtinPluginByManifestId(id)?.manifest, { pluginId })[0];
      if (found) installed = { install_id: found.install_id, manifest: found.manifest };
    } catch (error) {
      if (!isHomePluginStoreRefusal(error)) throw error;
    }
  }
  const manifest = declared ?? builtin ?? installed?.manifest;
  if (!manifest || (!assembledPerPartition(manifest) && !manifest.overview_projection?.kinds.length)) return;
  const installId = installed?.install_id ?? installIdentity(manifest);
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
  if (manifest.databases?.project && !manifest.databases.partition && manifest.overview_projection?.kinds.length) {
    forgetPartitionMainOverviewRows(home, partitionId, installId);
  }
}

/**
 * Reads `partitionId`'s enabled built-in plugin keys read-only without creating `catalog.db` or waking any plugin: `undefined` when no catalog
 * exists, `null` when the catalog says the partition is not there. A catalog that cannot be read throws: that tells nothing of the partition.
 */
export function readPartitionReachSync(home: string, partitionId: string, scope: "active"|"copy-source"|"copy-target"="active"): ReadonlySet<string> | null | undefined {
  const catalogPath = path.join(home, "projects", "catalog.db");
  if (!existsSync(catalogPath)) return undefined;
  const storage = new LocalSqliteStorage(catalogPath, { readonly: true });
  try {
    const projects = new ProjectsModule({
      db: storage.db,
      projects_directory: path.join(home, "projects"),
      outputs_directory: path.join(home, "outputs"),
      plugins: BUILTIN_PLUGIN_REGISTRY,
    });
    if(projects.recycle.isRecycled(partitionId)){
      return scope==='copy-target'&&projects.recycle.isStagedCopy(partitionId)
        ?new Set(projects.lifecycle.stagedCopyPlugins(partitionId)):null;
    }
    if(scope!=='active'){
      const disabled=new Set(projects.query.disabledPartitionPlugins(partitionId));
      return new Set(projects.query.projectPluginMembership(partitionId).plugins.filter(id=>!disabled.has(id)));
    }
    return projectReachablePlugins({ projectPluginMembership: id => projects.query.projectPluginMembership(id) }, partitionId);
  } finally {
    storage.close();
  }
}

/** The plugins whose installation is this Home's and whose lifecycle each partition keeps: not Home plugins, though in the same install table. */
export function perPartitionPlugins(home: string): ReadonlySet<string> {
  return existingPartitionPluginHost(home)?.partitionPlugins() ?? new Set(PARTITION_BUILT_INS);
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
  private readonly entries = new Map<string, PluginPlatformEntry>();
  /** The members the main-library group instance of every partition may run, by plugin id: every plugin of the build without a partition library. */
  private readonly groupEntries = new Map<string, PluginPlatformEntry>();
  /** Ports of the partitions opened now, with the `open` lease each enabled plugin holds there. */
  private readonly open = new Map<string, { ports: ProjectPluginPorts; leases: Map<string, PartitionPluginLease>; off: Map<string, () => void> }>();
  /** Why a plugin did not start in a partition the last time it was asked to; cleared when it starts. */
  private readonly failures = new Map<string, { reason: string; code: string | null }>();
  /** Signed packages' own (package, partition) instances (ruling (b)), keyed as the assembly keys its own. */
  private readonly signed = new Map<string, { install_id: string; ready: Promise<PartitionPluginInstance>; current?: PartitionPluginInstance }>();
  private installs: ReturnType<typeof openHomePluginStore> | undefined;
  private opener: PartitionOpener | undefined;
  private sweep: NodeJS.Timeout | undefined;
  private stopAttentionMarks: (() => void) | undefined;
  private readonly rounds = new Map<string, Promise<void>>();
  private readonly releasing = new Map<string, number>();
  /** Each running partition's event buses, given to every instance started there. */
  private readonly peers = new Map<string, PartitionPeers>();
  private readonly syncTransports = new Map<string, AbortController>();

  constructor(readonly home: string, private readonly startInstance: StartInstance) {
    this.assembly = new PartitionPluginAssembly<PartitionPluginInstance>({
      home,
      partitioned: pluginId => this.entries.get(pluginId)?.definition.manifest.databases?.partition !== undefined,
      members: async partitionId => (await this.members(partitionId)).members,
      installation: pluginId => {
        const entry = this.entries.get(pluginId);
        return entry ? { install_id: installIdentity(entry.definition.manifest) } : null;
      },
      start: (scope, reason) => this.start(scope, reason),
      group: true,
      lifecycle: partitionLifecycleRecords(home),
    });
  }

  syncTransportSignal(pluginId: string, partitionId: string): AbortSignal {
    const key = JSON.stringify([pluginId, partitionId]);
    let controller = this.syncTransports.get(key);
    if (!controller) {
      controller = new AbortController();
      if (this.closed) controller.abort();
      else this.syncTransports.set(key, controller);
    }
    return controller.signal;
  }

  stopSyncTransport(pluginId: string, partitionId: string): void {
    const key = JSON.stringify([pluginId, partitionId]);
    const controller = this.syncTransports.get(key);
    this.syncTransports.delete(key);
    controller?.abort();
  }

  /** The plugins this Host runs per partition, as the project's start reads them (scope and trust already applied). */
  declare(entries: readonly PluginPlatformEntry[]): void {
    for (const entry of entries) this.entries.set(entry.definition.manifest.plugin_uuid, entry);
  }

  /** The members a partition's main-library group instance may run (built-in main-library and library-less plugins, the Host's fixtures). */
  declareGroup(entries: readonly PluginPlatformEntry[]): void {
    for (const entry of entries) {
      if (assembledPerPartition(entry.definition.manifest)) throw new Error("分区独立库插件不进分区主库组");
      this.groupEntries.set(entry.definition.manifest.plugin_uuid, entry);
    }
  }

  syncOwner(pluginId: string) {
    const definition = this.entries.get(pluginId)?.definition;
    // The owner's own collections, and the platform's for its attention entries when it lists that collection (batch 113 item 20).
    if (!definition || (!definition.partitionSync && !declaresAttentionSync(definition.manifest)) || definition.execution === "sandbox") return null;
    const installId = installIdentity(definition.manifest);
    const bindings = (context: PartitionSyncContext) => [...(definition.partitionSync?.(context) ?? []), ...attentionSyncBindings(definition.manifest, context)];
    return { definition, bindings, installId,
      record: () => this.closed ? null : pluginInstallRecords(this.installDatabase()).get(installId) };
  }

  copyOwner(pluginId:string) {
    const definition=(this.entries.get(pluginId)??this.groupEntries.get(pluginId))?.definition;
    if(!definition?.partitionSync||definition.execution==='sandbox')return null;
    const installId=installIdentity(definition.manifest);
    return {definition,installId,bindings:definition.partitionSync,record:()=>{
      if(this.closed)return null;
      return withReadOnlyHomePluginStore(this.home,db=>pluginInstallRecords(db).get(installId))??null;
    }};
  }

  copyPlugins():readonly string[]{return [...new Set([...this.entries.keys(),...this.groupEntries.keys()])];}

  /** The plugins run as their own (plugin, partition) instance. */
  plugins(): readonly string[] { return [...this.entries.keys()]; }

  /** Whether this plugin is a member the main-library group instance may run. */
  inGroup(pluginId: string): boolean { return this.groupEntries.has(pluginId); }

  /** The Manifest of a plugin this Host runs per partition, when it was declared here. */
  manifestOf(pluginId: string): PluginPlatformEntry["definition"]["manifest"] | undefined { return this.entries.get(pluginId)?.definition.manifest; }

  /** Reads the original publisher's declared name without opening a partition or starting a plugin. */
  installationName(pluginId: string, installId: string): string | undefined {
    const entry = this.entries.get(pluginId);
    if (!entry || installIdentity(entry.definition.manifest) !== installId) return undefined;
    const { manifest } = entry.definition;
    const reader = entry.localePacks?.(entry.definition) ?? installedLocalePacks(entry.definition);
    return resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, manifestWordResolver(reader));
  }

  /**
   * Every plugin whose installation is this Home's and whose lifecycle is each partition's: the built-in ones that keep a library in each
   * partition, and any other declared here. Known before any of them started, so a partition's records read the same either way.
   */
  partitionPlugins(): ReadonlySet<string> {
    return new Set([...PARTITION_BUILT_INS, ...this.entries.keys()]);
  }

  /** A partition's database is open: its per-partition plugins' installation records are read from the Home install table from now on. */
  noteStore(partition: LocalProjectDatabase, partitionId: string): void {
    notePartitionInstalls(partition.db, () => this.installDatabase(), pluginId => this.platform(pluginId, partitionId)?.installRecords);
  }

  /** The Host starts the services (due timer, overview) and the idle sweep, and says how a partition that is not open is opened. */
  startServices(opener: PartitionOpener): void {
    if (this.closed) throw new Error("分区插件宿主已关闭");
    this.opener = opener;
    // A fired entry wakes only its (plugin, partition) instance and is handed to its `onDue` (batch 108); a reminder it raises goes to the
    // person. The entry is taken off only once this succeeded (`DueTimer`): a failure is tried again.
    this.services ??= new PartitionPlatformServices({ home: this.home, assembly: this.assembly,
      libraries: (partitionId, installId) => this.overviewLibrariesFor(partitionId, installId),
      deliverDue: async (_lease, entry) => {
        const startedAt = new Date(), told = await this.deliverDue(entry);
        dueWakeupRecord(this.home, entry, startedAt, { outcome: told ? "succeeded" : "no_action" });
      },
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
    this.sweep ??= setInterval(() => { void this.assembly.sweep().catch(() => {}); }, SWEEP_MS);
    this.sweep.unref?.();
  }

  /** Hands one fallen-due entry to the running instance and tells the person the reminder it raises, if any; answers whether it told one. */
  private async deliverDue(entry: DueEntryRecord): Promise<boolean> {
    const platform = this.platform(entry.plugin_id, entry.partition_id), manifest = this.manifestOf(entry.plugin_id);
    if (!platform || !manifest) throw new ActionError("actions.plugin_unavailable", "这个插件在这里没有运行");
    const late = Date.now() - Date.parse(entry.due_at) > REMINDER_LATE_MS;
    const outcome = await platform.deliverDue(entry.plugin_id, { entry_key: entry.entry_key, due_at: entry.due_at, source: entry.source, late });
    if (entry.source === "plugin" && entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) return false;
    // An overview reminder the plugin does not speak for shows its overview row; `null` says it no longer stands.
    const reminder = outcome?.reminder !== undefined ? outcome.reminder : entry.source === "overview" ? this.overviewReminder(entry, manifest) : null;
    if (!reminder) return false;
    await tellPartitionReminder(this.home, { partition_id: entry.partition_id, plugin_id: entry.plugin_id, install_id: entry.install_id, entry_key: entry.entry_key,
      due_at: entry.due_at, late, source_title: manifest.name, title: reminder.title, open: reminder.open ?? null,
      ...(reminder.interrupted ? { interrupted: true } : {}) });
    return true;
  }

  /** The overview row behind a reminder time (`<kind>:<row_id>`), as the overview index read it from the plugin's table. */
  private overviewReminder(entry: DueEntryRecord, manifest: PluginPlatformEntry["definition"]["manifest"]): PluginDueReminder | null {
    const at = entry.entry_key.indexOf(":");
    if (at < 1 || !this.services) return null;
    const [library] = partitionOverviewLibraries(this.home, [{ partition_id: entry.partition_id, plugins: [{ install_id: entry.install_id, manifest }] }]);
    if (!library) throw new ActionError("actions.plugin_unavailable", "暂时无法读取提醒");
    const row = this.services.overviewRow(library, entry.entry_key.slice(0, at), entry.entry_key.slice(at + 1));
    return typeof row?.fields.title === "string" && typeof row.fields.remind_at === "string" && Date.parse(row.fields.remind_at) === Date.parse(entry.due_at)
      ? { title: row.fields.title } : null;
  }

  /**
   * The overview libraries that stand in a partition now (one installation's, when given), resolved read-only without waking any plugin or
   * creating any database (V11). Empty when the catalog says the partition is not there. Throws when that cannot be told: the catalog cannot be
   * read, or the Home's install list cannot be read and the installation asked about is not one the Host knows without it.
   */
  private overviewLibrariesFor(partitionId: string, installId?: string): OverviewLibrary[] {
    const reachable = readPartitionReachSync(this.home, partitionId);
    if (reachable === null) return [];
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
      if (reachable !== undefined) {
        const builtin = builtinPluginByManifestId(manifest.plugin_uuid);
        if (builtin && !pluginReachable(builtin, reachable)) return;
      }
      candidates.set(manifest.plugin_uuid, { install_id: entryInstallId, manifest });
    };
    for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) offer(installIdentity(entry.manifest), entry.manifest);
    for (const entry of this.entries.values()) offer(installIdentity(entry.definition.manifest), entry.definition.manifest);
    try {
      for (const installed of readHomePluginInstallations(this.home, id => builtinPluginByManifestId(id)?.manifest, { availableOnly: true, installId })) {
        offer(installed.install_id, installed.manifest);
      }
    } catch (error) {
      // The Home's install list cannot be read: what the Host knows without it still stands; the installation asked about is not known.
      if (!isHomePluginStoreRefusal(error) || (installId !== undefined && ![...candidates.values()].some(entry => entry.install_id === installId))) throw error;
    }
    if (candidates.size > 0) {
      libraries.push(...partitionOverviewLibraries(this.home, [{ partition_id: partitionId, plugins: [...candidates.values()] }]));
    }
    return libraries;
  }

  /** Resolve the enabled plugins through the membership policy for this partition. */
  private async members(partitionId: string): Promise<PartitionPluginMembers> {
    return partitionPluginMembers(this.home, partitionId, this.plugins(), this.open.get(partitionId)?.ports.membersWithoutCatalog === "every shipped plugin");
  }

  private installDatabase() {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "分区插件宿主已关闭");
    return (this.installs ??= openHomePluginStore(this.home)).db;
  }

  private partitionPeers(partitionId: string): PartitionPeers {
    let peers = this.peers.get(partitionId);
    if (!peers) this.peers.set(partitionId, peers = new PartitionPeers());
    return peers;
  }

  private async start(scope: import("./partition-plugin-assembly.js").PartitionPluginScope, reason: PartitionWakeReason): Promise<PartitionPluginInstance> {
    if (this.closed || this.releasing.has(scope.partition_id)) throw new ActionError("actions.plugin_unavailable", "分区正在关闭");
    const entry = this.entries.get(scope.plugin_id);
    const entries = scope.plugin_id === PARTITION_MAIN_GROUP ? [...this.groupEntries.values()] : entry ? [entry] : undefined;
    if (!entries) throw new ActionError("actions.plugin_unavailable", "这个插件还不按分区运行");
    const run = async (ports: ProjectPluginPorts) => {
      if (this.closed || this.releasing.has(scope.partition_id)) throw new ActionError("actions.plugin_unavailable", "分区正在关闭");
      this.noteStore(ports.store, ports.projectId);
      // A failed start of an installed plugin stays as its instance, to be recovered there (`startPartitionPluginInstance`).
      const instance = await this.startInstance(ports, scope, entries, this.installDatabase(), this.partitionPeers(scope.partition_id), { keepFailedInstallation: true });
      if (this.closed || this.releasing.has(scope.partition_id)) {
        await instance.stop().catch(() => {});
        throw new ActionError("actions.plugin_unavailable", "分区正在关闭");
      }
      storeHosts.set(ports.store, this);
      return instance;
    };
    const opened = this.open.get(scope.partition_id);
    if (opened) {
      const instance = await run(opened.ports);
      if (reason === "open" && (this.open.get(scope.partition_id) !== opened || this.releasing.has(scope.partition_id))) {
        await instance.stop().catch(() => {});
        throw new ActionError("actions.plugin_unavailable", "这个分区已关闭");
      }
      return instance;
    }
    if (reason === "open" || !this.opener) throw new ActionError("actions.plugin_unavailable", "这个分区现在没有打开");
    return this.opener(scope.partition_id, run);
  }

  /** The instance this plugin runs on in this partition, if it is running: its own, or the main-library group's; never starts one. */
  platform(pluginId: string, partitionId: string): PluginPlatform | undefined {
    if (this.entries.has(pluginId)) return this.assembly.started(pluginId, partitionId)?.platform;
    return this.signedPlatform(pluginId, partitionId) ?? this.groupPlatform(partitionId);
  }

  /**
   * A signed package's own (package, partition) instance when it keeps a library in each partition (ruling (b), batch 109-3): opened bare while
   * its partition is open, for the partition's installed-plugin host to install, restore and upgrade the package on; never in the main-library
   * group. It stops with its partition, when the package comes off there, and when the Host closes.
   */
  async signedInstance(pluginId: string, partitionId: string, installId: string): Promise<PluginPlatform> {
    const key = JSON.stringify([pluginId, partitionId]);
    const existing = this.signed.get(key);
    if (existing) {
      const instance = await existing.ready;
      if (existing.install_id === installId) return instance.platform;
      // The package was installed again under a new installation: its old instance goes first.
      await this.stopSigned(pluginId, partitionId);
      return this.signedInstance(pluginId, partitionId, installId);
    }
    if (this.closed || this.releasing.has(partitionId)) throw new ActionError("actions.plugin_unavailable", "分区正在关闭");
    const opened = this.open.get(partitionId);
    if (!opened) throw new ActionError("actions.plugin_unavailable", "这个分区现在没有打开");
    const scope = partitionPluginScope(this.home, partitionId, pluginId, installId);
    const entry: { install_id: string; ready: Promise<PartitionPluginInstance>; current?: PartitionPluginInstance } = { install_id: installId,
      ready: this.startInstance(opened.ports, scope, [], this.installDatabase(), this.partitionPeers(partitionId), { keepFailedInstallation: true }) };
    this.signed.set(key, entry);
    try {
      entry.current = await entry.ready;
    } catch (error) {
      if (this.signed.get(key) === entry) this.signed.delete(key);
      throw error;
    }
    if (this.closed || this.releasing.has(partitionId) || this.signed.get(key) !== entry) {
      await entry.current.stop().catch(() => {});
      throw new ActionError("actions.plugin_unavailable", "分区正在关闭");
    }
    return entry.current.platform;
  }

  /** The signed package's own instance in this partition while it runs; never starts one. */
  signedPlatform(pluginId: string, partitionId: string): PluginPlatform | undefined {
    return this.signed.get(JSON.stringify([pluginId, partitionId]))?.current?.platform;
  }

  /** Stops a signed package's own instances, in one partition or in all of them (but `except`). */
  async stopSigned(pluginId: string | undefined, partitionId?: string, except?: string): Promise<void> {
    const failures: unknown[] = [];
    for (const [key, entry] of [...this.signed]) {
      const [plugin, partition] = JSON.parse(key) as [string, string];
      if ((pluginId !== undefined && plugin !== pluginId) || (partitionId !== undefined && partition !== partitionId) || partition === except) continue;
      this.signed.delete(key);
      let instance: PartitionPluginInstance;
      try { instance = await entry.ready; } catch { continue; }
      try { await instance.stop(); } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "签名插件实例停止失败");
  }

  /** The partition's main-library group instance's platform while it runs; never starts it. */
  groupPlatform(partitionId: string): PluginPlatform | undefined {
    return this.assembly.started(PARTITION_MAIN_GROUP, partitionId)?.platform;
  }

  /** Every (plugin, partition) instance running in this partition, signed packages' own among them; the main-library group's is `groupPlatform`. */
  platforms(partitionId: string): PluginPlatform[] {
    return [...this.plugins().flatMap(pluginId => this.assembly.started(pluginId, partitionId)?.platform ?? []),
      ...[...this.signed].flatMap(([key, entry]) => (JSON.parse(key) as string[])[1] === partitionId && entry.current ? [entry.current.platform] : [])];
  }

  /** Every platform running in this partition, the group's first. */
  private allPlatforms(partitionId: string): PluginPlatform[] {
    const group = this.groupPlatform(partitionId);
    return [...group ? [group] : [], ...this.platforms(partitionId)];
  }

  /** Hands every running instance of this partition the observers its entry points brought. */
  updateObservers(partitionId: string): void {
    this.assembly.started(PARTITION_MAIN_GROUP, partitionId)?.updateObservers();
    for (const pluginId of this.plugins()) this.assembly.started(pluginId, partitionId)?.updateObservers();
    for (const [key, entry] of this.signed) if ((JSON.parse(key) as string[])[1] === partitionId) entry.current?.updateObservers();
  }

  /** Why the plugin is not running in this partition, when it was asked to and failed. */
  failure(pluginId: string, partitionId: string): { reason: string; code: string | null } | undefined {
    const recorded = this.failures.get(JSON.stringify([this.entries.has(pluginId) ? pluginId : PARTITION_MAIN_GROUP, partitionId]));
    if (!this.entries.has(pluginId)) return recorded;
    // A plugin's own instance that did not start is said in the platform's words, read in the current language; the code says why.
    if (recorded) return { reason: uiText.text("workbench.project-plugin-stages.start-failed"), code: recorded.code };
    // An instance kept in its failed state (`startPartitionPluginInstance`): its supervisor says why, with the Runtime's code for it.
    const platform = this.assembly.started(pluginId, partitionId)?.platform, state = platform?.supervisor.state(pluginId);
    if (!platform || !state || (state.status !== "failed" && state.status !== "blocked")) return undefined;
    let code = state.code;
    try { if (state.install_id) code = platform.runtime.get(state.install_id).last_error_code ?? code; } catch { /* the supervisor's code stands */ }
    // The platform's words for it (`pluginStopReason`), not the message the start threw.
    return { reason: pluginStopReason(platform, pluginId) ?? uiText.text("workbench.project-plugin-stages.plugin-not-running"), code };
  }

  /** The partition is open: its enabled plugins start and stay up while it does. */
  async openPartition(ports: ProjectPluginPorts): Promise<void> {
    if (this.closed) throw new ActionError("actions.plugin_unavailable", "分区插件宿主已关闭");
    const partitionId = ports.projectId;
    this.noteStore(ports.store, ports.projectId);
    storeHosts.set(ports.store, this);
    const opened = this.open.get(partitionId);
    if (opened) { opened.ports = ports; } else this.open.set(partitionId, { ports, leases: new Map(), off: new Map() });
    await this.refresh(partitionId);
  }

  /** Reads every open partition's membership again: the catalog was just bound, so a partition opened before it starts what it enables. */
  refreshOpen(): Promise<ProjectPluginRefreshResult[]> {
    return Promise.all([...this.open.keys()].map(partitionId => this.refresh(partitionId)));
  }

  /**
   * Starts what the partition now enables and stops what it no longer does, with its due entries and overview rows there (`pluginDisabled`).
   * Answers the switches it could not finish, as the project's refresh does.
   */
  refresh(partitionId: string): Promise<ProjectPluginRefreshResult> {
    // One round at a time per partition, so an earlier start cannot outlive a later stop.
    const next = (this.rounds.get(partitionId) ?? Promise.resolve()).then(() => this.reconcile(partitionId));
    const tail = next.then(() => undefined, () => undefined);
    this.rounds.set(partitionId, tail);
    void tail.then(() => { if (this.rounds.get(partitionId) === tail) this.rounds.delete(partitionId); });
    return next;
  }

  private async reconcile(partitionId: string): Promise<ProjectPluginRefreshResult> {
    const opened = this.open.get(partitionId);
    if (!opened || this.closed || this.releasing.has(partitionId)) return [];
    // Unknown membership (no catalog bound) starts no plugin of the build and stops or disables nothing: a stop here would also drop the
    // plugin's due entries and overview rows in this partition, a write no one asked for.
    const read = await this.members(partitionId), members = new Set(read.members);
    if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
    const unfinished: { plugin_id: string; desired_enabled: boolean; reason: string }[] = [];
    // The main-library group first: it is up while the partition is open, whatever it enables, and switches its own members.
    const groupKey = JSON.stringify([PARTITION_MAIN_GROUP, partitionId]);
    const groupHeld = opened.leases.get(PARTITION_MAIN_GROUP);
    if (!groupHeld || !this.assembly.started(PARTITION_MAIN_GROUP, partitionId)) {
      groupHeld?.release();
      opened.leases.delete(PARTITION_MAIN_GROUP);
      try {
        const lease = await this.assembly.acquire(PARTITION_MAIN_GROUP, partitionId, "open");
        if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) {
          lease.release();
          if (!this.open.has(partitionId)) await this.assembly.stopPartition(partitionId).catch(() => {});
          return [];
        }
        opened.leases.set(PARTITION_MAIN_GROUP, lease);
        this.failures.delete(groupKey);
      } catch (error) {
        if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
        const reason = error instanceof Error ? error.message : String(error);
        const code = error instanceof ActionError ? error.code : null;
        hostLog.warn("plugins", "partition_group_start_failed", error, { partition_id: partitionId, code });
        this.failures.set(groupKey, { reason, code });
      }
    } else {
      const switched = await this.assembly.started(PARTITION_MAIN_GROUP, partitionId)?.refresh?.();
      if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
      if (switched) unfinished.push(...switched);
    }
    for (const pluginId of this.plugins()) {
      if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
      const key = JSON.stringify([pluginId, partitionId]);
      const held = opened.leases.get(pluginId);
      if (members.has(pluginId)) {
        // Its own instance answers from now on.
        opened.off.get(pluginId)?.();
        opened.off.delete(pluginId);
        if (held && this.assembly.started(pluginId, partitionId)) continue;
        held?.release();
        opened.leases.delete(pluginId);
        try {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          const lease = await this.assembly.acquire(pluginId, partitionId, "open");
          // Closed while it started: the lease goes with the partition.
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) {
            lease.release();
            if (!this.open.has(partitionId)) await this.assembly.stopPlugin(pluginId, partitionId).catch(() => {});
            return [];
          }
          opened.leases.set(pluginId, lease);
          this.failures.delete(key);
        } catch (error) {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          const reason = error instanceof Error ? error.message : String(error);
          // Which plugin in which partition, and the platform's code for why: never the plugin's own words.
          const causeCode = error instanceof ActionError ? (error.details as { code?: unknown } | undefined)?.code ?? error.code : undefined;
          const code = typeof causeCode === "string" ? causeCode : null;
          hostLog.warn("plugins", "partition_plugin_start_failed", error, { plugin_id: pluginId, partition_id: partitionId, code });
          this.failures.set(key, { reason, code });
          unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
        }
        continue;
      }
      if (!read.known) continue;
      this.failures.delete(key);
      const running = held !== undefined || this.assembly.hasActiveOrStarting(pluginId, partitionId);
      held?.release();
      opened.leases.delete(pluginId);
      if (running) {
        try {
          await this.assembly.stopPlugin(pluginId, partitionId);
        } catch (error) {
          if (this.open.get(partitionId) !== opened || this.closed || this.releasing.has(partitionId)) return [];
          unfinished.push({ plugin_id: pluginId, desired_enabled: false, reason: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      const alreadyOff = opened.off.has(pluginId);
      if (running || !alreadyOff) this.pluginDisabled(pluginId, partitionId);
      const entry = this.entries.get(pluginId);
      if (entry && !alreadyOff && this.open.get(partitionId) === opened && !this.releasing.has(partitionId)) {
        opened.off.set(pluginId, registerPluginOffHere(opened.ports.actions.registry, entry.definition.manifest,
          { provider_id: providerOf(entry), plugin_install_id: installIdentity(entry.definition.manifest), project_id: partitionId }));
      }
    }
    return unfinished;
  }

  /** The plugin was taken out of a partition: its due entries and overview rows there go now. */
  private pluginDisabled(pluginId: string, partitionId: string): void {
    this.stopSyncTransport(pluginId, partitionId);
    const entry = this.entries.get(pluginId);
    if (!entry) return;
    const installId = installIdentity(entry.definition.manifest);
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
      const signedStop = this.stopSigned(undefined, partitionId);
      await this.assembly.stopPartition(partitionId);
      await signedStop;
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
    for (const controller of this.syncTransports.values()) controller.abort();
    this.syncTransports.clear();
    if (this.sweep) clearInterval(this.sweep);
    for (const opened of this.open.values()) for (const withdraw of opened.off.values()) withdraw();
    this.open.clear();
    const failures: unknown[] = [];
    void this.services?.timer.close();
    await this.stopSigned(undefined).catch(error => { failures.push(error); });
    await this.assembly.close().catch(error => { failures.push(error); });
    await this.services?.timer.drain().catch(error => { failures.push(error); });
    try { this.services?.close(); } catch (error) { failures.push(error); }
    try { this.installs?.db.close(); } catch (error) { failures.push(error); }
    this.services = undefined;
    this.installs = undefined;
    this.peers.clear();
    if (hosts.get(this.home) === this) hosts.delete(this.home);
    for (const [given, real] of realHomes) if (real === this.home) realHomes.delete(given);
    if (failures.length) throw new AggregateError(failures, "分区插件宿主关闭失败");
  }
}

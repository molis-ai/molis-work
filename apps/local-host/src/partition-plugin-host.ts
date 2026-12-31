import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginIntegrationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { existsSync, mkdirSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginManifest, type UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mayGoOnAlone } from "@molis-ai/molis-work-service-agent-host";
import { scheduledWorksOf } from "@molis-ai/molis-work-service-assistant";
import type { PermissionChange } from "@molis-ai/molis-work-service-permissions";
import { servesSyncCollection } from "./declared-plugin-sync.js";
import { pluginReachDirectory } from "./effective-plugin-manifests.js";
import { homeConsentLedger } from "./home-plugin-store.js";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { installedLocalePacks } from "./installed-code-definition.js";
import {
  forgetInstallationPlatformRecords, markPartitionChanged, type PartitionPlatformServices,
  partitionIdsOnDisk, partitionOverviewLibraries, registerPartitionDue,
} from "./partition-platform-services.js";
import {
  PartitionPluginAssembly, type PartitionPluginLease, type PartitionStopReason, partitionInstallationIds, partitionLifecycleRecords,
} from "./partition-plugin-assembly.js";
import {
  dropPartitionPluginHost, existingPartitionPluginHost, keepPartitionPluginHost, partitionHostHome,
} from "./partition-plugin-hosts.js";
import {
  closePartitionHost, entryOf, fixtureManifestOf, holdPartitionInstall, installDatabaseOf, manifestOf, partitionEnabling,
  notePartitionStore, openPluginInstance, type PartitionHostState, type PartitionOpener, type PartitionPeer,
  PartitionPeers, type PartitionPluginInstance, partitionMembersOf, partitionPluginFailure, reconcile,
  releasePartition, runningPlatform, runningPlatforms, type StartInstance, startPartitionPlugin,
  startPartitionServices, stopPartitionPlugin, syncInstalledEntries, switchedOnIn,
} from "./partition-plugin-runtime.js";
import { inPluginChangeRound } from "./partition-plugin-scope.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { PartitionPluginEntry, PluginPlatform } from "./plugin-platform.js";
import { ensurePreinstalled } from "./preinstall-reconcile.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { type ProjectPluginRefreshResult, withPartitionMembershipCatalog } from "./project-plugin-state.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";
import { failedStart } from "./agent-continuation-starts.js";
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
  // Also in a partition that is not open, where nothing of the plugin's is stopped: what is written for it there is not taken any more.
  scheduledWorksOf.get(home)?.turnedOff(pluginId, partitionId);
  if (host?.services) host.services.pluginDisabled(installId, partitionId);
  else forgetInstallationPlatformRecords(home, installId, partitionId, { dataGoes: false, installedElsewhere: true });
  if (host && !host.isPartitionOpen(partitionId)) {
    void host.stopPlugin(pluginId, partitionId).catch(error => {
      hostLog.warn("plugins", "partition_plugin_stop_failed", error, { plugin_id: pluginId, partition_id: partitionId });
    });
  }
}

/**
 * The person took back in Settings what they had let work of a plugin do with nobody there. Its plugin is woken as after a long time off, and looks at what
 * that work had going, what it is to start and what it said to them. What a plugin gives back itself it knows.
 */
export function workTakenBack(home: string, changes: readonly PermissionChange[]): void {
  for (const { change, by, record: { capability: what, scope, coverage } } of changes) {
    if (change !== "revoked" || by !== "person" || what !== capability.runsByItself || scope.kind !== "partition") continue;
    const plugin_id = (coverage as UnattendedCoverage | undefined)?.plugin_uuid, entry = plugin_id && pluginReachDirectory(home).get(plugin_id) || undefined;
    const install_id = entry?.record?.install_id ?? (entry?.manifest && installIdentity(entry.manifest));
    if (plugin_id && install_id) registerPartitionDue(home, { partition_id: scope.partitionId, plugin_id, install_id }, { entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date().toISOString() });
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

/** What a plugin's `onContinue` may answer. An installed package's code answers here: anything else started nothing the platform can hold it to. */
function isContinuationAnswer(answer: unknown): answer is AgentContinuationStartAnswer {
  if (typeof answer !== "object" || answer === null) return false;
  const { run, refused, later } = answer as { run?: { run_id?: unknown }; refused?: { code?: unknown }; later?: { code?: unknown } };
  return typeof run?.run_id === "string" || typeof refused?.code === "string" || typeof later?.code === "string";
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
      opener: undefined, sweep: undefined, originalsSweptAt: 0, stopAttentionMarks: undefined, stopZoneWatch: undefined, rounds: createKeyedQueue(),
      releasing: new Map(), peers: new Map(), installing: new Map(),
      bindStoreHost: store => { storeHosts.set(store, this); },
      closeHost: () => this.close(),
    };
  }

  /** Installs the release's preinstalled packages into this Home's install table, once while this host is open (`ensurePreinstalled`). */
  preinstall(registry?: SurfaceInstallRegistry): void {
    if (this.closed) return;
    ensurePreinstalled(
      { key: this.home, db: installDatabaseOf(this.state), home: this.home, consents: homeConsentLedger(this.home), ...(registry ? { registry } : {}) },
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
  /** Whether this plugin is on in that partition, whether or not it runs: installed, a member of it, and not switched off. One being installed there is not told of as off. */
  isOn(pluginId: string, partitionId: string): boolean {
    return this.state.installing.has(JSON.stringify([pluginId, partitionId])) || this.plugins().includes(pluginId) && switchedOnIn(this.state, pluginId, partitionId);
  }

  /** Whether its Manifest, as it is installed now, asks for that permission. Undefined in the moment it is in no installation, as while it is updated. */
  asksFor(pluginId: string, permission: string): boolean | undefined {
    return entryOf(this.state, pluginId)?.definition.manifest.permissions.some(asked => asked.permission === permission);
  }

  plugins(): readonly string[] {
    syncInstalledEntries(this.state);
    return [...this.state.entries.keys()];
  }

  /** The plugins whose Manifests declare such an integration. The integration registry knows one only while its plugin runs somewhere. */
  declaring(declares: (integration: PluginIntegrationDeclaration) => boolean): readonly string[] {
    return this.plugins().filter(id => this.state.entries.get(id)?.definition.manifest.integrations?.some(declares));
  }

  /** What each plugin enabled in a partition declares, whether it runs or not; none is started for it. */
  async enabledManifests(partitionId: string): Promise<readonly PluginManifest[]> {
    const enabled = this.plugins(), { members } = await partitionMembersOf(this.state, partitionId);
    return enabled.filter(id => members.includes(id)).flatMap(id => this.state.entries.get(id)?.definition.manifest ?? []);
  }

  /** Over once what a partition enables is up, when it is just being opened or changed; at once otherwise. */
  async settled(partitionId: string): Promise<void> { await this.state.rounds.settled(partitionId); }

  /** Whether anybody has a plugin of this partition up besides the open partition itself: a round of its AI, a call, what fell due. Closing it would cut that off. */
  inUse(partitionId: string): boolean {
    const own = this.state.open.get(partitionId)?.leases;
    return this.assembly.held(partitionId).some(({ plugin_id, leases }) => leases > (own?.has(plugin_id) ? 1 : 0));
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

  /** What a plugin does by itself as it starts waits for this while the install or enable that starts it has not committed; none when it is on here. */
  enabling(pluginId: string, partitionId: string): Promise<void> | undefined { return partitionEnabling(this.state, pluginId, partitionId); }

  /**
   * Has a session's next round started for the plugin that owns it, by that plugin where it queued the round (`onContinue`), its instance started for it when it does not run there. A plugin
   * that is off, gone or stopping, or whose grant ended, starts nothing now and leaves no record: the session stays ready and is asked
   * about again once the plugin runs (C-09). Any other failure is a refusal the person sees.
   */
  async continueRound({ owner, project_id, rounds_alone, queued, stopped, ...session }: AgentContinuationStartRequest, agents?: Pick<AgentHost, "dispatches">): Promise<AgentContinuationStartAnswer> {
    // Turned on just now, it runs before the partition's record says so: asked again once that is saved, and then only if it was.
    if (this.state.installing.has(JSON.stringify([owner.plugin_id, project_id]))) return { later: { code: "actions.plugin_unavailable", again: true } };
    let lease: PartitionPluginLease | undefined;
    try {
      lease = await this.assembly.acquire(owner.plugin_id, project_id, "call");
      const platform = this.platform(owner.plugin_id, project_id);
      if (!platform) throw new ActionError("actions.plugin_unavailable", "Plugin is not running in this partition", { text_key: "common.error.plugin-unavailable" });
      const agent = platform.supervisor.manifest(owner.plugin_id)?.agent;
      const refused = mayGoOnAlone({ rounds_alone, queued, stopped }, agent);
      if (refused) return refused;
      // What the plugin's Agent handed to a role is a conversation the platform carries on; the plugin is only woken for its grant.
      const answered = await agents?.dispatches({ project_id, ...owner })?.goOn(session);
      if (answered) return answered;
      const answer = await platform.continueRound(owner, { runtime_id: session.runtime_id, session_id: session.session_id, request_key: session.request_key, wait_id: session.wait_id }, queued);
      if (!isContinuationAnswer(answer)) throw new TypeError("The plugin's onContinue did not say what came of the start");
      return answer;
    } catch (error) { return failedStart(error, { owner, project_id, session_id: session.session_id }); }
    finally { lease?.release(); }
  }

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
    return this.state.rounds.run(partitionId, () => inPluginChangeRound(this.home, () =>
      withPartitionMembershipCatalog(this.home, () => reconcile(this.state, partitionId, reason))));
  }

  /** The partition closes (its runtime, or the project is deleted): its leases go and every instance in it stops. */
  releasePartition(partitionId: string): Promise<void> { return releasePartition(this.state, partitionId); }

  close(): Promise<void> { return closePartitionHost(this.state, () => dropPartitionPluginHost(this)); }
}

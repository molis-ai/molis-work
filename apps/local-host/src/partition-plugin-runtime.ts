import { type KeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { setImmediate } from "node:timers/promises";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueReminder, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentCallId, newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { installIdentity, registerPluginOffHere, resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { ownedTextRef, pluginTextOwner, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DueEntryRecord } from "@molis-ai/molis-work-service-scheduler";
import type { OverviewLibrary } from "@molis-ai/molis-work-service-search";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { partitionReachesPlugin, pluginReachDirectory } from "./effective-plugin-manifests.js";
import { sweepHomeExtensionHosts } from "./extension-host/extension-host.js";
import { onHostWake } from "./host-endpoint.js";
import { isHomePluginStoreRefusal, openHomePluginStore } from "./home-plugin-store.js";
import { hostLog, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import { storedPluginFailureText } from "./installed-stage-identity.js";
import { declaredChannel } from "@molis-ai/molis-work-service-notifications";
import { scheduledWorksOf } from "@molis-ai/molis-work-service-assistant";
import {
  ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary, forgetInstallationPlatformRecords,
  type OverviewInstallation, partitionIdsOnDisk, PartitionPlatformServices, partitionOverviewLibraries,
} from "./partition-platform-services.js";
import {
  dueWakeupRecord, forgetInstalledPackageEntry, PARTITION_PLUGIN_IDLE_MS, type PartitionPluginAssembly,
  type PartitionPluginLease, type PartitionStopReason, type PartitionWakeReason, readInstalledPackageEntries,
} from "./partition-plugin-assembly.js";
import {
  type PartitionPluginScope, pluginStopReason, REMINDER_LATE_MS, readPartitionReachSync, tellPartitionReminder,
} from "./partition-plugin-scope.js";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { assertPersonalSpaceAuthority } from "./personal-space.js";
import { closePartitionLibraries } from "./plugin-home-database-client.js";
import { notePartitionInstalls, pluginInstallRecords, pluginOffHere } from "./plugin-install-records.js";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { ACTIONS_DELEGATE_PERMISSION } from "./plugin-callers.js";
import { SERVICE_WATCH } from "./service-kinds.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { bindDeclaredDefaults, type PartitionPluginEntry, type PluginPlatform, type PluginPlatformEntry } from "./plugin-platform.js";
import { sweepDeletedOriginals } from "./plugin-sync-database.js";
import { forgetPreinstalled } from "./preinstall-reconcile.js";
import { isPreinstalledRecord } from "./preinstalled-packages.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import {
  installationSwitchedOff, type PartitionPluginMembers, type ProjectPluginRefreshResult, partitionPluginMembers,
} from "./project-plugin-state.js";
import type { ProjectPluginPorts } from "./project-plugins.js";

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
 * A partition's running instances (one per plugin): one partition's plugins work together across them as within one platform.
 * The partition's assembly keeps one for each partition it runs and hands it to every instance it starts there, so nothing crosses
 * to another partition (C-11); an instance joins while it runs.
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
export type StartInstance = (
  ports: ProjectPluginPorts,
  scope: PartitionPluginScope,
  entries: readonly PluginPlatformEntry[],
  installDatabase: ReturnType<typeof openHomePluginStore>["db"],
  peers: PartitionPeers,
  options: { keepFailedInstallation: boolean; openingPartition?: boolean },
) => Promise<PartitionPluginInstance>;

export interface OpenPartitionEntry {
  ports: ProjectPluginPorts;
  leases: Map<string, PartitionPluginLease>;
  off: Map<string, () => void>;
}

export type PartitionStartFailure = Pick<ActionError, "text_key" | "text_args"> & {
  code: string | null;
  details?: Readonly<Record<string, number>>;
};

export interface PartitionHostShell {
  readonly home: string;
  readonly assembly: PartitionPluginAssembly<PartitionPluginInstance>;
  services: PartitionPlatformServices | undefined;
  closed: boolean;
}

export interface PartitionHostState {
  readonly host: PartitionHostShell;
  readonly startInstance: StartInstance;
  readonly entries: Map<string, PartitionPluginEntry>;
  readonly fixtureIds: Set<string>;
  installedStamp: string | null | undefined;
  readonly open: Map<string, OpenPartitionEntry>;
  readonly failures: Map<string, PartitionStartFailure>;
  readonly incompleteStarts: Map<string, { generation: string; call: string | undefined }>;
  installs: ReturnType<typeof openHomePluginStore> | undefined;
  opener: PartitionOpener | undefined;
  sweep: NodeJS.Timeout | undefined;
  originalsSweptAt: number;
  stopAttentionMarks: (() => void) | undefined;
  stopZoneWatch: (() => void) | undefined;
  readonly rounds: KeyedQueue;
  readonly releasing: Map<string, number>;
  readonly peers: Map<string, PartitionPeers>;
  /** Installs and enables under way: how many hold the instance, and who is told when the last lets go. */
  readonly installing: Map<string, { holds: number; readonly released: (() => void)[] }>;
  readonly bindStoreHost: (store: LocalProjectDatabase) => void;
  readonly closeHost: () => Promise<void>;
}

/** How often the Host sweeps idle instances. */
const SWEEP_MS = 60_000;

/** The provider its instance in a partition registers, by the one rule every installation's provider follows (`resolveActionProviderId`). */
const providerOf = (entry: PluginPlatformEntry) => resolveActionProviderId({ plugin_id: entry.definition.manifest.plugin_uuid });

const partitionClosingError = () => new ActionError("actions.plugin_unavailable", "Partition closing", { text_key: "workbench.partition.error.closing" });

export function installDatabaseOf(state: PartitionHostState) {
  if (state.host.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
  return (state.installs ??= openHomePluginStore(state.host.home)).db;
}

export function syncInstalledEntries(state: PartitionHostState, force = false): void {
  if (state.host.closed) return;
  const synced = readInstalledPackageEntries(state.host.home, force ? undefined : state.installedStamp);
  if (synced.unchanged) return;
  state.installedStamp = synced.stamp;
  for (const id of [...state.entries.keys()]) {
    if (state.fixtureIds.has(id) || state.entries.get(id) === synced.entries.get(id)) continue;
    for (const opened of state.open.values()) {
      opened.off.get(id)?.();
      opened.off.delete(id);
    }
    if (!synced.entries.has(id)) {
      state.entries.delete(id);
      forgetInstalledPackageEntry(state.host.home, id);
    }
  }
  for (const [id, entry] of synced.entries) {
    if (!state.fixtureIds.has(id)) state.entries.set(id, entry);
  }
}

export function entryOf(state: PartitionHostState, pluginId: string): PartitionPluginEntry | undefined {
  // A package refresh can never replace a fixture declared by this Host.
  if (!state.fixtureIds.has(pluginId)) syncInstalledEntries(state);
  return state.entries.get(pluginId);
}

export function fixtureManifestOf(state: PartitionHostState, pluginId: string): PluginManifest | undefined {
  return state.fixtureIds.has(pluginId) ? state.entries.get(pluginId)?.definition.manifest : undefined;
}

export function manifestOf(state: PartitionHostState, pluginId: string): PluginManifest | undefined {
  const declaration = pluginReachDirectory(state.host.home).get(pluginId);
  if (declaration?.manifest || hasPackage(declaration?.record)) return declaration?.manifest;
  // A fixture's first partition can write an installation row without a packaged Manifest.
  return fixtureManifestOf(state, pluginId);
}

function partitionPeersOf(state: PartitionHostState, partitionId: string): PartitionPeers {
  let peers = state.peers.get(partitionId);
  if (!peers) {
    peers = new PartitionPeers();
    state.peers.set(partitionId, peers);
  }
  return peers;
}

export function runningPlatforms(state: PartitionHostState, partitionId: string): PluginPlatform[] {
  return state.host.assembly.instances()
    .filter(item => item.partition_id === partitionId)
    .flatMap(item => state.host.assembly.started(item.plugin_id, partitionId)?.platform ?? []);
}

export function runningPlatform(state: PartitionHostState, pluginId: string, partitionId: string): PluginPlatform | undefined {
  const instance = state.host.assembly.started(pluginId, partitionId);
  if (instance) return instance.platform;
  // Hand-installed test plugins can share a platform. A shared Home row alone does not own an activation.
  const matches = runningPlatforms(state, partitionId).filter(platform => platform.supervisor.state(pluginId) !== null || platform.hasInstanceRecord(pluginId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function notePartitionStore(state: PartitionHostState, partition: LocalProjectDatabase, partitionId: string): void {
  notePartitionInstalls(partition.db, () => installDatabaseOf(state), pluginId => runningPlatform(state, pluginId, partitionId)?.installRecords);
}

export async function partitionMembersOf(state: PartitionHostState, partitionId: string): Promise<PartitionPluginMembers> {
  syncInstalledEntries(state);
  return partitionPluginMembers(
    state.host.home,
    partitionId,
    state.entries,
    state.fixtureIds,
    state.open.get(partitionId)?.ports.membersWithoutCatalog === "every shipped plugin",
    pluginId => {
      const platform = state.host.assembly.started(pluginId, partitionId)?.platform;
      return platform?.supervisor.state(pluginId)?.code === "plugin.revoked" && platform.installRecords.get(pluginId)?.state === "disabled";
    },
  );
}

async function overviewReminder(state: PartitionHostState, entry: DueEntryRecord, manifest: PluginManifest): Promise<PluginDueReminder | null> {
  const at = entry.entry_key.indexOf(":");
  if (at < 1 || !state.host.services) return null;
  const [library] = partitionOverviewLibraries(state.host.home, [{ partition_id: entry.partition_id, plugins: [{ install_id: entry.install_id, manifest }] }]);
  if (!library) throw new ActionError("actions.plugin_unavailable", "Reminder read unavailable", { text_key: "workbench.partition.error.reminders-unavailable" });
  const row = await state.host.services.overviewRow(library, entry.entry_key.slice(0, at), entry.entry_key.slice(at + 1));
  return typeof row?.fields.title === "string" && typeof row.fields.remind_at === "string" && Date.parse(row.fields.remind_at) === Date.parse(entry.due_at)
    ? { title: row.fields.title } : null;
}

async function deliverDue(state: PartitionHostState, entry: DueEntryRecord): Promise<boolean> {
  const platform = runningPlatform(state, entry.plugin_id, entry.partition_id);
  const manifest = manifestOf(state, entry.plugin_id);
  if (!platform || !manifest) throw new ActionError("actions.plugin_unavailable", "Plugin not running in this partition", { text_key: "common.error.plugin-unavailable" });
  const nowMs = Date.now();
  const late = nowMs - Date.parse(entry.due_at) > REMINDER_LATE_MS;
  const outcome = await platform.deliverDue(entry.plugin_id, {
    entry_key: entry.entry_key, due_at: entry.due_at, source: entry.source, late, delivered_at: new Date(nowMs).toISOString(),
    ...(entry.change ? { change: { works: entry.change.works, led: entry.change.led, others: entry.change.others, ...(entry.change.gone ? { gone: true } : {}) } } : {}),
    // What happens to another plugin's object is told only while what it is watched under stands: of a thing in an outside service that is the use of the account as well (S-97).
  }, { ...(entry.change && entry.change.of !== entry.plugin_id ? { needs: [ACTIONS_DELEGATE_PERMISSION, ...(entry.change.of_id?.startsWith(SERVICE_WATCH) ? [PLUGIN_CONNECTIONS_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION] : [])] } : {}), behind: entry.change?.behind ?? [] });
  if (entry.source === "plugin" && entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) return false;
  // An overview reminder the plugin does not speak for shows its overview row; `null` says it no longer stands.
  const reminder = outcome?.reminder !== undefined ? outcome.reminder : entry.source === "overview" ? await overviewReminder(state, entry, manifest) : null;
  if (!reminder) return false;
  await tellPartitionReminder(state.host.home, {
    partition_id: entry.partition_id, plugin_id: entry.plugin_id, install_id: entry.install_id, entry_key: entry.entry_key,
    due_at: entry.due_at, late, source: entry.source, title: reminder.title, open: reminder.open ?? null,
    ...(entry.source === "overview" && reminder.channel_id === undefined ? {} : { channel: declaredChannel(manifest, reminder.channel_id) }),
    ...(reminder.body === undefined ? {} : { body: ownedTextRef(reminder.body, pluginTextOwner(manifest)) }),
    ...(reminder.interrupted ? { interrupted: true } : {}),
  });
  return true;
}

function overviewLibrariesFor(state: PartitionHostState, partitionId: string, installId?: string): OverviewLibrary[] {
  const partitionReach = readPartitionReachSync(state.host.home, partitionId);
  if (partitionReach === null) return [];
  const libraries: OverviewLibrary[] = [];
  if (installId === undefined || installId === ATTENTION_OVERVIEW_SOURCE) {
    try { libraries.push(attentionOverviewLibrary(state.host.home, partitionId)); }
    catch (error) { if (!(error instanceof ActionError && error.code === "actions.forbidden")) throw error; }
    if (installId === ATTENTION_OVERVIEW_SOURCE) return libraries;
  }
  const candidates = new Map<string, OverviewInstallation>();
  const offer = (entryInstallId: string, manifest: PluginManifest) => {
    if (candidates.has(manifest.plugin_uuid) || !manifest.overview_projection?.kinds.length) return;
    if (installId !== undefined && entryInstallId !== installId) return;
    if (partitionReach && !partitionReachesPlugin(manifest.plugin_uuid, manifest, partitionReach.reachable, partitionReach.disabled, state.fixtureIds.has(manifest.plugin_uuid))) return;
    candidates.set(manifest.plugin_uuid, { install_id: entryInstallId, manifest });
  };
  let directory: ReturnType<typeof pluginReachDirectory>;
  try { directory = pluginReachDirectory(state.host.home); }
  catch (error) {
    if (!isHomePluginStoreRefusal(error)) throw error;
    directory = pluginReachDirectory();
    if (installId !== undefined && !directory.has(installId) && !state.fixtureIds.has(installId)) throw error;
  }
  for (const { manifest, record } of directory.values()) {
    if (manifest && (!record || isAvailableInstallState(record))) offer(record?.install_id ?? installIdentity(manifest), manifest);
  }
  for (const id of state.fixtureIds) {
    if (directory.has(id)) continue;
    const manifest = state.entries.get(id)?.definition.manifest;
    if (manifest) offer(installIdentity(manifest), manifest);
  }
  if (candidates.size > 0) libraries.push(...partitionOverviewLibraries(state.host.home, [{ partition_id: partitionId, plugins: [...candidates.values()] }]));
  return libraries;
}

/** How often the sweep also looks for deleted originals kept for 30 days. */
const DELETED_ORIGINALS_MS = 60 * 60_000;

/** One partition at a time, letting the Host work in between; it stops when the account changes, or the Host closes or no longer owns the Home. */
async function sweepKeptOriginals(state: PartitionHostState, assertOwner: () => void): Promise<void> {
  const { home } = state.host, space = readStorageSpace(home);
  if (space?.kind !== "personal") return;
  const current = () => { if (state.host.closed) throw partitionClosingError(); assertOwner(); };
  // Signed out, or not the owner yet: the next sweep looks again.
  try { current(); assertPersonalSpaceAuthority(home, space.spaceId); } catch { return; }
  state.originalsSweptAt = Date.now();
  for (const partitionId of partitionIdsOnDisk(home)) {
    if (!state.releasing.has(partitionId)) sweepDeletedOriginals(home, partitionId, current);
    await setImmediate();
  }
}

export function startPartitionServices(state: PartitionHostState, opener: PartitionOpener, assertOwner: () => void): void {
  if (state.host.closed) throw new Error("Partition plugin host closed");
  state.opener = opener;
  // A fired entry wakes only its (plugin, partition) instance and is handed to its `onDue` (batch 108); a reminder it raises goes to the
  // person. The entry is taken off only once this succeeded (`DueTimer`): a failure is tried again.
  state.host.services ??= new PartitionPlatformServices({
    home: state.host.home, assembly: state.host.assembly,
    libraries: (partitionId, installId) => overviewLibrariesFor(state, partitionId, installId),
    deliverDue: (_lease, entry) => withCallId(newCallId(), async () => {
      const startedAt = new Date(), told = await deliverDue(state, entry);
      dueWakeupRecord(state.host.home, entry, startedAt, { outcome: told ? "succeeded" : "no_action" });
    }),
    // Every wake that failed, the instance not started included; the entry stays and is tried again.
    failed: (entry, error) => {
      if (!entry) { hostLog.warn("plugins", "due_registry_unreadable", error); return; }
      dueWakeupRecord(state.host.home, entry, new Date(), { outcome: "failed", error });
      hostLog.warn("plugins", "partition_due_wake_failed", error, { plugin_id: entry.plugin_id, partition_id: entry.partition_id, entry_key: entry.entry_key });
    },
  });
  // Something waiting on the person may have changed in a partition: its "waiting on you" rows are read again on the next overview read (R13).
  state.stopAttentionMarks ??= onAttentionChangeOf(partitionId => {
    if (partitionId !== null) try { state.host.services?.overview.markDirty(partitionId, ATTENTION_OVERVIEW_SOURCE); } catch { /* the next sync or restore marks it again */ }
  });
  const sweepWorkers = () => {
    void sweepHomeExtensionHosts(state.host.home, Date.now() - PARTITION_PLUGIN_IDLE_MS)
      // What the plugins say of "today" and "next" was told in the old zone: the pages showing it read again.
      .then(moved => { if (moved) platformChanged(state.host.home, "overview"); }).catch(() => {});
  };
  state.stopZoneWatch ??= onHostWake(sweepWorkers);
  state.sweep ??= setInterval(() => {
    void state.host.assembly.sweep().catch(() => {});
    sweepWorkers();
    if (Date.now() - state.originalsSweptAt >= DELETED_ORIGINALS_MS) void sweepKeptOriginals(state, assertOwner).catch(() => {});
  }, SWEEP_MS);
  state.sweep.unref?.();
}

export async function startPartitionPlugin(state: PartitionHostState, scope: PartitionPluginScope, reason: PartitionWakeReason): Promise<PartitionPluginInstance> {
  if (state.host.closed || state.releasing.has(scope.partition_id)) throw partitionClosingError();
  const entry = entryOf(state, scope.plugin_id);
  if (!entry) throw new ActionError("actions.plugin_unavailable", "Plugin does not run per partition", { text_key: "common.error.unavailable" });
  const entries = [entry];
  const needsOpenPartition = reason === "open" || reason === "refresh";
  const run = async (ports: ProjectPluginPorts) => {
    if (state.host.closed || state.releasing.has(scope.partition_id)) throw partitionClosingError();
    notePartitionStore(state, ports.store, ports.projectId);
    // A failed start of an installed plugin stays as its instance, to be recovered there (`startPartitionPluginInstance`).
    const instance = await state.startInstance(ports, scope, entries, installDatabaseOf(state), partitionPeersOf(state, scope.partition_id), {
      keepFailedInstallation: true, openingPartition: reason !== "refresh",
    });
    if (state.host.closed || state.releasing.has(scope.partition_id)) {
      await instance.stop().catch(() => {});
      throw partitionClosingError();
    }
    state.bindStoreHost(ports.store);
    return instance;
  };
  const opened = state.open.get(scope.partition_id);
  if (opened) {
    const instance = await run(opened.ports);
    if (needsOpenPartition && (state.open.get(scope.partition_id) !== opened || state.releasing.has(scope.partition_id))) {
      await instance.stop().catch(() => {});
      throw new ActionError("actions.plugin_unavailable", "Partition closed", { text_key: "workbench.partition.error.closed" });
    }
    return instance;
  }
  if (needsOpenPartition || !state.opener) throw new ActionError("actions.plugin_unavailable", "Partition not open", { text_key: "workbench.partition.error.closed" });
  return state.opener(scope.partition_id, run);
}

export async function openPluginInstance(state: PartitionHostState, pluginId: string, partitionId: string, installId: string): Promise<PluginPlatform> {
  if (state.host.closed || state.releasing.has(partitionId)) throw partitionClosingError();
  const opened = state.open.get(partitionId);
  if (!opened) throw new ActionError("actions.plugin_unavailable", "Partition not open", { text_key: "workbench.partition.error.closed" });
  const isStale = () => state.host.closed || state.releasing.has(partitionId) || state.open.get(partitionId) !== opened;
  const { handle, lease } = await state.host.assembly.attach(pluginId, partitionId, installId, async scope => {
    if (isStale()) throw partitionClosingError();
    const instance = await state.startInstance(opened.ports, scope, [], installDatabaseOf(state), partitionPeersOf(state, partitionId), { keepFailedInstallation: true });
    if (isStale()) {
      await instance.stop().catch(() => {});
      throw partitionClosingError();
    }
    state.bindStoreHost(opened.ports.store);
    return instance;
  });
  if (isStale()) {
    lease.release();
    if (!state.open.has(partitionId)) await state.host.assembly.stopPlugin(pluginId, partitionId).catch(() => {});
    throw partitionClosingError();
  }
  if (opened.leases.has(pluginId)) lease.release();
  else opened.leases.set(pluginId, lease);
  return handle.platform;
}

export function holdPartitionInstall(state: PartitionHostState, pluginId: string, partitionId: string): () => void {
  const key = JSON.stringify([pluginId, partitionId]);
  const install = state.installing.get(key) ?? { holds: 0, released: [] };
  install.holds += 1;
  state.installing.set(key, install);
  const opened = state.open.get(partitionId);
  opened?.off.get(pluginId)?.();
  opened?.off.delete(pluginId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    install.holds -= 1;
    if (install.holds > 0) return;
    state.installing.delete(key);
    for (const tell of install.released) tell();
  };
}

/** The switch as the catalog holds it now; a Host without a catalog, or a partition the catalog does not list, switches nothing off. */
export function switchedOnIn(state: PartitionHostState, pluginId: string, partitionId: string): boolean {
  const reach = readPartitionReachSync(state.host.home, partitionId);
  return !reach || partitionReachesPlugin(pluginId, manifestOf(state, pluginId), reach.reachable, reach.disabled, state.fixtureIds.has(pluginId));
}

/**
 * An install or enable starts the plugin first and writes the partition's switch once the start stands. Until then the plugin's own actions are
 * refused there, so what it does by itself as it starts waits for that install to let go, and is not done when the switch did not come on.
 */
export function partitionEnabling(state: PartitionHostState, pluginId: string, partitionId: string): Promise<void> | undefined {
  const install = state.installing.get(JSON.stringify([pluginId, partitionId]));
  if (!install || switchedOnIn(state, pluginId, partitionId)) return undefined;
  return new Promise<void>(resolve => { install.released.push(resolve); }).then(() => {
    if (!switchedOnIn(state, pluginId, partitionId)) throw new ActionError("actions.plugin_unavailable", "Plugin was not switched on in this partition", { text_key: "common.error.plugin-unavailable" });
  });
}

export async function stopPartitionPlugin(
  state: PartitionHostState, pluginId: string | undefined, partitionId?: string, except?: string, reason: PartitionStopReason = "plugin",
): Promise<void> {
  forgetInstalledPackageEntry(state.host.home, pluginId);
  state.installedStamp = undefined;
  const releaseOpenLease = (plugin: string, part: string) => {
    const opened = state.open.get(part);
    opened?.leases.get(plugin)?.release();
    opened?.leases.delete(plugin);
  };
  if (pluginId !== undefined && partitionId !== undefined) {
    if (partitionId === except) return;
    releaseOpenLease(pluginId, partitionId);
    await state.host.assembly.stopPlugin(pluginId, partitionId, reason);
    return;
  }
  if (pluginId !== undefined) {
    for (const part of state.open.keys()) if (part !== except) releaseOpenLease(pluginId, part);
    await state.host.assembly.stopPlugin(pluginId, undefined, reason, except);
    return;
  }
  const failures: unknown[] = [];
  for (const { plugin_id: plugin, partition_id: part } of state.host.assembly.instances()) {
    if ((partitionId !== undefined && part !== partitionId) || part === except) continue;
    releaseOpenLease(plugin, part);
    try { await state.host.assembly.stopPlugin(plugin, part, reason); } catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Failed to stop plugin instances");
}

export function partitionPluginFailure(
  state: PartitionHostState, pluginId: string, partitionId: string,
): { reason: string; code: string | null; details?: Readonly<Record<string, number>> } | undefined {
  const platform = state.host.assembly.started(pluginId, partitionId)?.platform;
  const current = platform?.supervisor.state(pluginId);
  // An earlier start that failed is over once the plugin runs, whoever started it.
  if (current?.status === "running") return undefined;
  const recorded = state.failures.get(JSON.stringify([pluginId, partitionId]));
  if (recorded) return { reason: resolveActionErrorText(recorded) ?? uiText.text("workbench.project-plugin-stages.start-failed"), code: recorded.code, ...(recorded.details ? { details: recorded.details } : {}) };
  if (!platform || !current || (current.status !== "failed" && current.status !== "blocked")) return undefined;
  let code = current.code;
  try { if (current.install_id) code = platform.runtime.get(current.install_id).last_error_code ?? code; } catch { /* the supervisor's code stands */ }
  return { reason: pluginStopReason(platform, pluginId) ?? uiText.text("workbench.project-plugin-stages.plugin-not-running"), code, ...(current.details ? { details: current.details } : {}) };
}

function pluginDisabled(state: PartitionHostState, pluginId: string, partitionId: string): void {
  const manifest = manifestOf(state, pluginId);
  if (!manifest) return;
  const installId = installIdentity(manifest);
  scheduledWorksOf.get(state.host.home)?.turnedOff(pluginId, partitionId);
  if (state.host.services) state.host.services.pluginDisabled(installId, partitionId);
  else forgetInstallationPlatformRecords(state.host.home, installId, partitionId, { dataGoes: false, installedElsewhere: true });
}

type UnfinishedSwitch = { plugin_id: string; desired_enabled: boolean; reason: string };

async function orderReconcilePlugins(
  state: PartitionHostState, partitionId: string, opened: OpenPartitionEntry, members: ReadonlySet<string>, reason: "open" | "refresh",
): Promise<{ order: string[]; waited: boolean }> {
  const order = [...state.entries.keys()].sort();
  let waited = false;
  // On a cold start the oldest installation gets first claim. Live membership changes keep their switch order.
  if (!opened.leases.size && members.size > 1) {
    const installRecords = pluginInstallRecords(opened.ports.store.db);
    const installed = new Map(installRecords.list().filter(isAvailableInstallState).map(row => [row.plugin_id, Date.parse(row.installed_at)]));
    order.sort((a, b) => (installed.get(a) ?? Infinity) - (installed.get(b) ?? Infinity));
    // Record the opening members together. Each instance still checks its current installation and consent when it starts.
    if (reason === "open" && opened.ports.recordBuildMemberPermissions) {
      const starting = order.filter(id => members.has(id) && !state.host.assembly.hasActiveOrStarting(id, partitionId)
        && isPreinstalledRecord(installRecords.get(id)) && !installationSwitchedOff({ installRecords }, id));
      if (starting.length) {
        await opened.ports.recordBuildMemberPermissions(starting);
        waited = true;
      }
    }
  }
  return { order, waited };
}

async function retryIncompleteStart(
  state: PartitionHostState, partitionId: string, opened: OpenPartitionEntry, existing: PartitionPluginInstance,
  pluginId: string, key: string, reason: "open" | "refresh", unfinished: UnfinishedSwitch[],
): Promise<boolean> {
  const current = existing.platform.supervisor.state(pluginId);
  const pending = state.incompleteStarts.get(key);
  if (current?.status !== "failed" || !pending) return false;
  const record = current.install_id && existing.platform.installRecords.get(current.install_id);
  if (!record || record.state !== "crashed" || record.installation_generation !== pending.generation) {
    state.incompleteStarts.delete(key);
    return false;
  }
  const call = currentCallId();
  if (reason !== "open" || (call !== undefined && call === pending.call)) {
    unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
    return false;
  }
  pending.call = call;
  const retried = await existing.platform.supervisor.restart(pluginId);
  if (retried.status === "running") {
    state.incompleteStarts.delete(key);
    state.failures.delete(key);
    bindDeclaredDefaults(existing.platform, partitionId, opened.ports.actorId);
  } else {
    unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
  }
  return true;
}

async function reconcileEnabledPlugin(
  state: PartitionHostState, partitionId: string, opened: OpenPartitionEntry, pluginId: string, reason: "open" | "refresh", unfinished: UnfinishedSwitch[],
): Promise<{ aborted: boolean; waited: boolean }> {
  const isStale = () => state.open.get(partitionId) !== opened || state.host.closed || state.releasing.has(partitionId);
  const key = JSON.stringify([pluginId, partitionId]);
  const held = opened.leases.get(pluginId);
  // Opening a page while switched off can leave a disabled overlay in the assembly. Re-enabling must retire that overlay first.
  const overlay = opened.off.has(pluginId) && !state.installing.has(key) ? state.host.assembly.started(pluginId, partitionId)?.platform : undefined;
  const installed = overlay && pluginInstallRecords(installDatabaseOf(state)).get(pluginId);
  const replaceOverlay = overlay?.supervisor.state(pluginId)?.code === "plugin.revoked"
    && overlay.installRecords.get(pluginId)?.state === "disabled" && installed && isAvailableInstallState(installed);
  opened.off.get(pluginId)?.();
  opened.off.delete(pluginId);
  const existing = held && !replaceOverlay && !state.host.assembly.hasUnfinishedStop(pluginId, partitionId)
    ? state.host.assembly.started(pluginId, partitionId) : undefined;
  if (existing) {
    return { aborted: false, waited: await retryIncompleteStart(state, partitionId, opened, existing, pluginId, key, reason, unfinished) };
  }
  held?.release();
  opened.leases.delete(pluginId);
  let waited = false;
  try {
    if (isStale()) return { aborted: true, waited };
    waited = true;
    if (replaceOverlay) await state.host.assembly.stopPlugin(pluginId, partitionId);
    const lease = await state.host.assembly.acquire(pluginId, partitionId, reason);
    if (isStale()) {
      lease.release();
      if (!state.open.has(partitionId)) await state.host.assembly.stopPlugin(pluginId, partitionId).catch(() => {});
      return { aborted: true, waited };
    }
    if (opened.leases.has(pluginId)) lease.release();
    else opened.leases.set(pluginId, lease);
    state.failures.delete(key);
    const startedPlatform = state.host.assembly.started(pluginId, partitionId)?.platform;
    const startedState = startedPlatform?.supervisor.state(pluginId);
    // An uninstalled plugin (`plugin.revoked`) or a pre-existing crashed/quarantined install (`plugin.state_invalid`) is intentionally held back.
    if (startedPlatform && startedState?.status === "failed" && startedState.code !== "plugin.revoked" && startedState.code !== "plugin.state_invalid") {
      const record = startedState.install_id && startedPlatform.installRecords.get(startedState.install_id);
      if (record && record.state === "crashed") state.incompleteStarts.set(key, { generation: record.installation_generation, call: currentCallId() });
      unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
    } else {
      state.incompleteStarts.delete(key);
    }
  } catch (error) {
    if (isStale()) return { aborted: true, waited };
    const causeCode = error instanceof ActionError ? (error.details as { code?: unknown } | undefined)?.code ?? error.code : undefined;
    const code = typeof causeCode === "string" ? causeCode : null;
    const version = error instanceof ActionError && error.details && typeof (error.details as { version?: unknown }).version === "object"
      && (error.details as { version?: unknown }).version !== null ? (error.details as { version: Readonly<Record<string, number>> }).version : undefined;
    hostLog.warn("plugins", "partition_plugin_start_failed", error, { plugin_id: pluginId, partition_id: partitionId, code });
    state.failures.set(key, { code, ...(version ? { details: version } : {}), ...storedPluginFailureText(error) });
    unfinished.push({ plugin_id: pluginId, desired_enabled: true, reason: uiText.text("workbench.project-plugin-stages.start-failed") });
  }
  return { aborted: false, waited };
}

async function reconcileDisabledPlugin(
  state: PartitionHostState, partitionId: string, opened: OpenPartitionEntry, pluginId: string, read: PartitionPluginMembers, unfinished: UnfinishedSwitch[],
): Promise<{ aborted: boolean; waited: boolean }> {
  const key = JSON.stringify([pluginId, partitionId]);
  // Not a member yet because its install has not committed: that install owns the instance (`holdInstall`).
  if (!read.known || state.installing.has(key)) return { aborted: false, waited: false };
  state.failures.delete(key);
  state.incompleteStarts.delete(key);
  const held = opened.leases.get(pluginId);
  const existing = state.host.assembly.started(pluginId, partitionId);
  const stoppedDisabledOverlay = existing !== undefined && !state.host.assembly.hasUnfinishedStop(pluginId, partitionId)
    && existing.platform.supervisor.state(pluginId)?.status !== "running" && existing.platform.installRecords.get(pluginId)?.state === "disabled";
  const running = !stoppedDisabledOverlay && (held !== undefined || state.host.assembly.hasActiveOrStarting(pluginId, partitionId));
  if (!stoppedDisabledOverlay) {
    held?.release();
    opened.leases.delete(pluginId);
  }
  let waited = false;
  if (running) {
    try {
      waited = true;
      await state.host.assembly.stopPlugin(pluginId, partitionId);
    } catch (error) {
      if (state.open.get(partitionId) !== opened || state.host.closed || state.releasing.has(partitionId)) return { aborted: true, waited };
      unfinished.push({ plugin_id: pluginId, desired_enabled: false, reason: resolveActionErrorText(error) ?? uiText.text("workbench.installed.error.stop-failed") });
      return { aborted: false, waited };
    }
  }
  const alreadyOff = opened.off.has(pluginId);
  if (running || (!alreadyOff && read.off.has(pluginId))) pluginDisabled(state, pluginId, partitionId);
  const entry = state.entries.get(pluginId);
  if (!read.off.has(pluginId)) {
    opened.off.get(pluginId)?.();
    opened.off.delete(pluginId);
  } else if (entry && !alreadyOff && state.open.get(partitionId) === opened && !state.releasing.has(partitionId) && !state.installing.has(key)) {
    opened.off.set(pluginId, registerPluginOffHere(opened.ports.actions.registry, entry.definition.manifest,
      { provider_id: providerOf(entry), plugin_install_id: installIdentity(entry.definition.manifest), project_id: partitionId }, pluginOffHere(state.host.home, partitionId, pluginId)));
  }
  return { aborted: false, waited };
}

export async function reconcile(state: PartitionHostState, partitionId: string, reason: "open" | "refresh"): Promise<ProjectPluginRefreshResult> {
  const opened = state.open.get(partitionId);
  if (!opened || state.host.closed || state.releasing.has(partitionId)) return [];
  const isStale = () => state.open.get(partitionId) !== opened || state.host.closed || state.releasing.has(partitionId);
  // Unknown membership (no catalog bound) starts no plugin of the build and stops or disables nothing.
  let read = await partitionMembersOf(state, partitionId), members = new Set(read.members);
  if (isStale()) return [];
  const unfinished: UnfinishedSwitch[] = [];
  const initial = await orderReconcilePlugins(state, partitionId, opened, members, reason);
  let waited = initial.waited;
  for (const pluginId of initial.order) {
    if (isStale()) return [];
    if (waited) {
      read = await partitionMembersOf(state, partitionId);
      members = new Set(read.members);
      waited = false;
      if (isStale()) return [];
    }
    const step = members.has(pluginId)
      ? await reconcileEnabledPlugin(state, partitionId, opened, pluginId, reason, unfinished)
      : await reconcileDisabledPlugin(state, partitionId, opened, pluginId, read, unfinished);
    if (step.aborted) return [];
    if (step.waited) waited = true;
  }
  return unfinished;
}

export async function releasePartition(state: PartitionHostState, partitionId: string): Promise<void> {
  state.releasing.set(partitionId, (state.releasing.get(partitionId) ?? 0) + 1);
  try {
    const opened = state.open.get(partitionId);
    state.open.delete(partitionId);
    for (const lease of opened?.leases.values() ?? []) lease.release();
    for (const withdraw of opened?.off.values() ?? []) withdraw();
    while (state.rounds.busy(partitionId) && !state.open.has(partitionId)) await state.rounds.settled(partitionId);
    for (const key of [...state.failures.keys()]) if ((JSON.parse(key) as string[])[1] === partitionId) state.failures.delete(key);
    for (const key of [...state.incompleteStarts.keys()]) if ((JSON.parse(key) as string[])[1] === partitionId) state.incompleteStarts.delete(key);
    await state.host.assembly.stopPartition(partitionId);
    closePartitionLibraries(state.host.home, partitionRoot(state.host.home, partitionId), { force: false });
    if (state.peers.get(partitionId)?.empty) state.peers.delete(partitionId);
    // Made by a bare project platform (no Host started the services): nothing keeps it once its last partition closed.
    if (!state.host.services && state.open.size === 0 && state.host.assembly.instances().length === 0) await state.closeHost();
  } finally {
    const remaining = (state.releasing.get(partitionId) ?? 1) - 1;
    if (remaining <= 0) state.releasing.delete(partitionId);
    else state.releasing.set(partitionId, remaining);
  }
}

export async function closePartitionHost(state: PartitionHostState, onDrop: () => void): Promise<void> {
  state.stopAttentionMarks?.();
  state.stopAttentionMarks = undefined;
  state.stopZoneWatch?.();
  state.stopZoneWatch = undefined;
  if (state.host.closed) return;
  state.host.closed = true;
  if (state.sweep) clearInterval(state.sweep);
  for (const opened of state.open.values()) for (const withdraw of opened.off.values()) withdraw();
  state.open.clear();
  const failures: unknown[] = [];
  void state.host.services?.timer.close();
  await state.host.assembly.close().catch(error => { failures.push(error); });
  await state.host.services?.closeAsync().catch(error => { failures.push(error); });
  try { state.installs?.db.close(); } catch (error) { failures.push(error); }
  state.host.services = undefined;
  state.installs = undefined;
  state.peers.clear();
  forgetInstalledPackageEntry(state.host.home);
  forgetPreinstalled(state.host.home);
  onDrop();
  if (failures.length) throw new AggregateError(failures, "Partition plugin host close failed");
}

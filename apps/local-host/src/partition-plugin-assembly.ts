import { lstatSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, pluginErrors, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { forgetPluginSyncProgress } from "@molis-ai/molis-work-module-sync-replication";
import { type PluginRuntimeDatabase, type PluginStartNotice, readInstalledManifest } from "@molis-ai/molis-work-plugin-runtime";
import type { DueEntryRecord } from "@molis-ai/molis-work-service-scheduler";
import { pluginLibraryFile } from "@molis-ai/molis-work-storage";
import { homeExtensionHost, standaloneExtensionHost } from "./extension-host/extension-host.js";
import { isHomePluginStoreRefusal, withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { type CodeDefinitionPorts, codePackageDefinition, installedLocalAccess } from "./installed-code-definition.js";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import { CLOCK_ENTRY } from "./observation-host.js";
import { liveObservation } from "./observation-live.js";
import { partitionPluginScope, type PartitionPluginScope } from "./partition-plugin-scope.js";
import { closePluginLibraries } from "./plugin-home-database-client.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { installedPackage } from "./plugin-package-store.js";
import type { PartitionPluginEntry } from "./plugin-platform.js";
import { isWithdrawnRecord } from "./preinstalled-packages.js";

/**
 * An installation every partition runs an entry for, the one rule for every plugin (129-6 ⑤a): one with a package whose Home row is
 * available. One off, quarantined or uninstalled has none: the installed-package host brings it back off, where it is enabled, restarted
 * or released again (R8, C-09).
 */
const isPartitionInstallation = (record: PluginInstanceRecord): record is PluginInstanceRecord & { readonly package_digest: string } =>
  hasPackage(record) && isAvailableInstallState(record);

/**
 * The plugins of `home` whose lifecycle each partition keeps, read from its install rows alone, without building an entry: every installation
 * a partition runs an entry for whose Manifest (as its row keeps it) declares code, unless the release that installed it no longer ships it.
 */
export function partitionInstallationIds(home: string): ReadonlySet<string> {
  try {
    return withReadOnlyHomePluginStore(home, db => new Set(pluginInstallRecords(db).list()
      .filter(record => isPartitionInstallation(record) && !isWithdrawnRecord(record))
      .filter(record => { const manifest = readInstalledManifest(db, record); return manifest !== null && !declaresOnly(manifest); })
      .map(record => record.plugin_id))) ?? new Set();
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return new Set();
    throw error;
  }
}

/**
 * The entry a partition runs an installation from, the one way for every plugin (129-6 ②): its package as the installation names it
 * (`installedPackage`), its code run in the extension process, and the grants and deployment its row holds, so a start replays the
 * row and never installs one. None for a content package (nothing runs per partition) or a row whose package cannot be read (that
 * plugin alone does not run; the failure is logged).
 */
export function installedPartitionEntry(record: PluginInstanceRecord & { readonly package_digest: string }, options: { readonly home?: string } & Pick<CodeDefinitionPorts, "host" | "localAccess">): PartitionPluginEntry | undefined {
  try {
    const release = installedPackage(record, options.home === undefined ? {} : { home: options.home });
    if (!release.packaged.code) return undefined;
    const definition = codePackageDefinition(release, { host: options.host, ...(options.localAccess ? { localAccess: options.localAccess } : {}) });
    return { definition, preparePartitionSync: definition.preparePartitionSync, deployment: record.deployment, grants: record.grants,
      localePacks: () => release.packaged.localePacks ?? null };
  } catch (error) {
    hostLog.warn("plugins", "installation_manifest_unavailable", error, { install_id: record.install_id, plugin_id: record.plugin_id });
    return undefined;
  }
}

/**
 * The entries a library without a Home runs (PG094-CLI-02/03): every installation of its own install table that is not uninstalled, read from
 * the application's folder (it keeps no packages), run in the library's confined standalone ExtensionHost. Kept as before 129-6 ⑤a: such a
 * library has no installed-package host, so a row off or quarantined in its table keeps its entry. The overlay keeps stops in memory; a stored
 * `disabled` would start again, and `quarantined` stays down until it is released (R8, C-09).
 */
export function standaloneInstalledEntries(installDb: PluginRuntimeDatabase, scopeKey: string): PartitionPluginEntry[] {
  return pluginInstallRecords(installDb).list().filter(record => record.install_id === record.plugin_id)
    .filter((record): record is PluginInstanceRecord & { readonly package_digest: string } => hasPackage(record) && record.state !== "uninstalled")
    .flatMap(record => installedPartitionEntry(record, { host: () => standaloneExtensionHost(scopeKey) }) ?? []);
}

const entryCache = new Map<string, { readonly stamp: string; readonly entry: PartitionPluginEntry }>();

/** Drops cached `PartitionPluginEntry` definitions for `home` (or one `pluginId` in `home`). */
export function forgetInstalledPackageEntry(home: string, pluginId?: string): void {
  if (pluginId) { entryCache.delete(`${home}\0${pluginId}`); return; }
  const prefix = `${home}\0`;
  for (const key of [...entryCache.keys()]) if (key.startsWith(prefix)) entryCache.delete(key);
}

/** Reads available package rows and the live install-store stamp without loading package bytes; fails closed on store refusal. */
function readAvailablePackageSnapshot(home: string, previousStamp: string | null | undefined): {
  readonly stamp: string | null;
  readonly records: Array<PluginInstanceRecord & { readonly package_digest: string }>;
} {
  try {
    const result = withReadOnlyHomePluginStore(home, (db, stamp) => ({
      stamp,
      records: stamp === previousStamp ? [] : pluginInstallRecords(db).list().filter(isPartitionInstallation),
    }));
    return result ?? { stamp: null, records: [] };
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return { stamp: null, records: [] };
    throw error;
  }
}

function buildInstalledEntry(home: string, record: PluginInstanceRecord & { readonly package_digest: string }): PartitionPluginEntry | undefined {
  const key = `${home}\0${record.plugin_id}`;
  const stamp = JSON.stringify([record.package_digest, record.deployment, record.grants]);
  const cached = entryCache.get(key);
  if (cached?.stamp === stamp) return cached.entry;
  const entry = installedPartitionEntry(record, { home, host: localAccess => homeExtensionHost(home, localAccess),
    localAccess: (manifest, projectId, revoke) => installedLocalAccess(home, projectId, manifest, revoke) });
  if (entry) entryCache.set(key, { stamp, entry });
  return entry;
}

/**
 * Reads the live install-store stamp and derives the entries of every available installation of `home`, the release's preinstalled packages
 * and the packages its people installed alike, skipping package loads
 * completely when `previousStamp` already matches the live SQLite stamp (`P0-1 / host-01`).
 */
export function readInstalledPackageEntries(
  home: string,
  previousStamp: string | null | undefined,
): { readonly unchanged: true; readonly stamp: string | null } | { readonly unchanged: false; readonly stamp: string | null; readonly entries: ReadonlyMap<string, PartitionPluginEntry> } {
  const snapshot = readAvailablePackageSnapshot(home, previousStamp);
  if (previousStamp !== undefined && snapshot.stamp === previousStamp) {
    return { unchanged: true, stamp: snapshot.stamp };
  }
  const entries = new Map<string, PartitionPluginEntry>();
  for (const record of snapshot.records) {
    if (entries.has(record.plugin_id)) continue;
    const entry = buildInstalledEntry(home, record);
    if (entry) entries.set(record.plugin_id, entry);
  }
  return { unchanged: false, stamp: snapshot.stamp, entries };
}

// The one assembly (specs/unified-partition-plugins §4.2 第 2 条, batch 106): an instance per (plugin, partition), started when its partition
// is opened, a due entry fires, a push or a synchronized write arrives, and stopped again when idle, so the number of running instances follows
// the partitions in use, not the number of projects. Each instance is handed its own partition's files and nothing else (S-partition-isolation):
// its library at `<partition root>/libraries/<plugin_uuid>.db`, its plugin files under `<partition root>/plugin-files/<plugin_uuid>/`. Which plugins a partition
// runs is `partition_plugins` (`partitions.plugins.set@1`); which are installed is the Home's one install table (`plugin-runtime.db`).
//
// Since batch 109 it is the only plugin assembly (`partition-plugin-host.ts` builds one for each Home). Its start/stop unit is one
// (plugin, partition) instance for every project plugin (built-in DB-owning, built-in DB-less like Git/Diff, fixtures, and installed packages).
// A partition's instances work together as one platform's plugins do (the `PartitionPeers` the partition plugin host keeps for each partition
// and gives every instance it starts there): they share the partition's one event log, and what one instance accepts the Host offers to the
// others; and the main library keeps every port binding and output row, so a plugin's output in one instance is a source, a default source too,
// for an input in another.

/** A membership refresh can start a plugin only in an already open partition (S-partition-wake-scope). */
export type PartitionWakeReason = "open" | "refresh" | "due" | "call" | "push" | "sync";

/** A started instance: the assembly stops it when idle, when the plugin is disabled or uninstalled there, or when the partition goes. */
export interface PartitionPluginHandle {
  stop(): Promise<void>;
}

export interface PartitionPluginAssemblyOptions<Handle extends PartitionPluginHandle = PartitionPluginHandle> {
  readonly home: string;
  /** Whether the plugin is declared to run per partition as its own `(plugin, partition)` instance. */
  partitioned(pluginId: string): boolean;
  /** The plugins enabled in this partition, as `partition_plugins` holds them now. */
  members(partitionId: string): Promise<readonly string[]> | readonly string[];
  /** The plugin's installation in the Home's one install table, or null when it is not installed. */
  installation(pluginId: string): { readonly install_id: string } | null;
  /** Starts the instance with its scope; production gives it a platform of its own over the partition's files. */
  start(scope: PartitionPluginScope, reason: PartitionWakeReason): Promise<Handle>;
  /** How long an instance with no lease stays up after its last use; the platform's policy, the same for every plugin. */
  readonly idleMs?: number;
  /** Told of every start and stop, after it settled (the Host's work records); never awaited, and what it throws is not the caller's. */
  readonly lifecycle?: (event: PartitionPluginLifecycleEvent) => void;
  readonly now?: () => number;
}

/** Why an instance stopped: idle, switched off or uninstalled there (`plugin`), its partition going, or the Host closing. */
export type PartitionStopReason = "idle" | "plugin" | "partition" | "close";

/** One start or stop of a (plugin, partition) instance, as the assembly saw it settle. */
export interface PartitionPluginLifecycleEvent {
  readonly scope: PartitionPluginScope;
  readonly stage: "start" | "stop";
  readonly reason: PartitionWakeReason | PartitionStopReason;
  readonly outcome: "succeeded" | "failed";
  readonly started_at: string;
  readonly duration_ms: number;
  /** The error's code, when it has one; never its message. */
  readonly code?: string;
}

/** One use of an instance; the instance may stop once every lease is released and the idle time has passed. */
export interface PartitionPluginLease {
  readonly scope: PartitionPluginScope;
  release(): void;
}

/** Ten minutes: an instance in a partition nobody looked at for that long is stopped; the next use starts it again. */
export const PARTITION_PLUGIN_IDLE_MS = 10 * 60_000;

interface Running<Handle> {
  readonly key: string;
  readonly scope: PartitionPluginScope;
  readonly ready: Promise<Handle>;
  /** The started instance, once `ready` settled with it. */
  handle?: Handle;
  /** Retained solely so the next stop can finish. This activation cannot be leased again. */
  stopFailed?: true;
  leases: number;
  /** Callers currently awaiting `ready`: `sweep()` never treats an instance with pending waiters as idle. */
  pending: number;
  lastUsed: number;
}

/** How often `acquire` reads the membership again when instances were stopped while it read; past that it gives up instead of racing on. */
const MEMBERSHIP_READS = 4;

const keyOf = (pluginId: string, partitionId: string) => JSON.stringify([pluginId, partitionId]);

export class PartitionPluginAssembly<Handle extends PartitionPluginHandle = PartitionPluginHandle> {
  private readonly running = new Map<string, Running<Handle>>();
  /** Instances whose stop has begun and not finished: a new instance of the same pair starts only after it (two never overlap). */
  private readonly stopping = new Map<string, { scope: PartitionPluginScope; done: Promise<void>; restoreOnFailure: boolean }>();
  /** Only a stop of the same plugin or partition can invalidate a pending membership read. */
  private readonly reads = new Set<{ plugin_id: string; partition_id: string; stale: boolean }>();
  private closed = false;
  private readonly idleMs: number;
  private readonly now: () => number;

  constructor(private readonly options: PartitionPluginAssemblyOptions<Handle>) {
    this.idleMs = options.idleMs ?? PARTITION_PLUGIN_IDLE_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * The instance of this plugin in this partition, started if it is not running. Refused when the plugin is not assembled per partition, is not
   * installed, or is not enabled in this partition: a partition never runs a plugin it did not choose.
   */
  async acquire(pluginId: string, partitionId: string, reason: PartitionWakeReason): Promise<PartitionPluginLease> {
    if (!this.options.partitioned(pluginId)) throw new ActionError("actions.plugin_unavailable", "Plugin does not run per partition", { text_key: "common.error.unavailable" });
    const key = keyOf(pluginId, partitionId);
    const read = { plugin_id: pluginId, partition_id: partitionId, stale: false };
    this.reads.add(read);
    try {
      for (let attempt = 0; attempt < MEMBERSHIP_READS; attempt++) {
        if (this.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
        read.stale = false;
        const record = this.options.installation(pluginId);
        if (!record) throw new ActionError("actions.plugin_unavailable", "Plugin not installed", { text_key: "workbench.installed.error.not-installed" });
        const members = await this.options.members(partitionId);
        if (!members.includes(pluginId)) throw new ActionError("actions.plugin_unavailable", "Plugin not enabled in partition", { text_key: "workbench.partition.error.not-enabled" });
        const stopping = this.stopping.get(key);
        if (stopping) await stopping.done.catch(() => {});
        if (read.stale || this.closed) continue;
        if (this.hasUnfinishedStop(pluginId, partitionId)) {
          await this.stopPlugin(pluginId, partitionId);
          // The stop awaited plugin code. Re-read the installation and membership before starting its replacement.
          continue;
        }
        return this.lease(key, () => partitionPluginScope(this.options.home, partitionId, pluginId, record.install_id), reason);
      }
      throw new ActionError("actions.plugin_unavailable", "Partition plugin instance stopped", { text_key: "common.error.plugin-unavailable" });
    } finally {
      this.reads.delete(read);
    }
  }

  /**
   * Attaches a managed `(plugin, partition)` instance directly inside this same assembly (e.g. an open partition's package lifecycle
   * handle for install, disabled-overlay restore, upgrade or uninstall, or an in-memory test plugin). Reuses an already-running instance
   * with the same `installId` (seamlessly upgrading a cold-woken due/sync instance without killing it), replaces one with a different
   * `installId`, and waits for any in-flight stop so two instances of one pair never overlap (`C-09`, `P0-1 / host-01`).
   */
  async attach(
    pluginId: string,
    partitionId: string,
    installId: string,
    start: (scope: PartitionPluginScope) => Promise<Handle>,
  ): Promise<{ readonly handle: Handle; readonly lease: PartitionPluginLease }> {
    const key = keyOf(pluginId, partitionId);
    for (let attempt = 0; ; attempt += 1) {
      if (this.closed) throw new ActionError("actions.plugin_unavailable", "Partition plugin host closed", { text_key: "common.error.unavailable" });
      const stopping = this.stopping.get(key);
      if (stopping) {
        await stopping.done.catch(() => {});
        continue;
      }
      const existing = this.running.get(key);
      if (existing) {
        if (existing.stopFailed || existing.scope.install_id !== installId) {
          await this.stopPlugin(pluginId, partitionId);
          if (attempt + 1 >= MEMBERSHIP_READS) throw new ActionError("actions.plugin_unavailable", "Partition plugin instance stopped", { text_key: "common.error.plugin-unavailable" });
          continue;
        }
        existing.pending += 1;
        let handle: Handle;
        try {
          handle = await existing.ready;
        } finally {
          existing.pending -= 1;
        }
        if (this.running.get(key) !== existing) {
          if (attempt + 1 >= MEMBERSHIP_READS) throw new ActionError("actions.plugin_unavailable", "Partition plugin instance stopped", { text_key: "common.error.plugin-unavailable" });
          continue;
        }
        existing.handle ??= handle;
        existing.leases += 1;
        existing.lastUsed = this.now();
        let released = false;
        const held = existing;
        return {
          handle,
          lease: {
            scope: held.scope,
            release: () => {
              if (released) return;
              released = true;
              held.leases -= 1;
              held.lastUsed = this.now();
            },
          },
        };
      }
      const scope = partitionPluginScope(this.options.home, partitionId, pluginId, installId);
      const began = this.now();
      const ready = start(scope);
      const created: Running<Handle> = { key, scope, ready, leases: 0, pending: 0, lastUsed: began };
      this.running.set(key, created);
      ready.then(handle => {
        created.handle = handle;
        this.tell(scope, "start", "open", began);
      }, error => {
        if (this.running.get(key) === created) this.running.delete(key);
        this.tell(scope, "start", "open", began, error);
      });
      created.pending += 1;
      let handle: Handle;
      try {
        handle = await created.ready;
      } finally {
        created.pending -= 1;
      }
      if (this.running.get(key) !== created) throw new ActionError("actions.plugin_unavailable", "Partition plugin instance stopped", { text_key: "common.error.plugin-unavailable" });
      created.handle ??= handle;
      created.leases += 1;
      created.lastUsed = this.now();
      let released = false;
      return {
        handle,
        lease: {
          scope: created.scope,
          release: () => {
            if (released) return;
            released = true;
            created.leases -= 1;
            created.lastUsed = this.now();
          },
        },
      };
    }
  }

  /** A lease on the instance that runs, or is starting, now; none when there is none. It reads no membership and starts nothing. */
  async hold(pluginId: string, partitionId: string): Promise<PartitionPluginLease | undefined> {
    const key = keyOf(pluginId, partitionId), entry = this.running.get(key);
    return entry && !entry.stopFailed ? this.lease(key, () => entry.scope, "call") : undefined;
  }

  private async lease(key: string, scopeOf: () => PartitionPluginScope, reason: PartitionWakeReason): Promise<PartitionPluginLease> {
    let entry = this.running.get(key);
    if (!entry) {
      const scope = scopeOf();
      const began = this.now();
      const ready = this.options.start(scope, reason);
      const created: Running<Handle> = { key, scope, ready, leases: 0, pending: 0, lastUsed: began };
      entry = created;
      this.running.set(key, created);
      ready.then(handle => {
        created.handle = handle;
        this.tell(scope, "start", reason, began);
      }, error => {
        if (this.running.get(key) === created) this.running.delete(key);
        this.tell(scope, "start", reason, began, error);
      });
    }
    entry.pending += 1;
    try {
      await entry.ready;
    } finally {
      entry.pending -= 1;
    }
    // Stopped while it was starting (disabled, uninstalled, its partition gone): no lease on an instance that is no longer running.
    if (this.running.get(key) !== entry) throw new ActionError("actions.plugin_unavailable", "Partition plugin instance stopped", { text_key: "common.error.plugin-unavailable" });
    entry.handle ??= await entry.ready;
    entry.leases += 1;
    entry.lastUsed = this.now();
    let released = false;
    const held = entry;
    return { scope: held.scope, release: () => {
      if (released) return;
      released = true;
      held.leases -= 1;
      held.lastUsed = this.now();
    } };
  }

  /** The started instance of this plugin in this partition, or none while it is not running (or still starting); never starts one. */
  started(pluginId: string, partitionId: string): Handle | undefined {
    return this.running.get(keyOf(pluginId, partitionId))?.handle;
  }

  hasUnfinishedStop(pluginId: string, partitionId: string): boolean {
    return this.running.get(keyOf(pluginId, partitionId))?.stopFailed === true;
  }

  /** Whether an instance of this plugin in this partition is running or currently starting; never starts one. */
  hasActiveOrStarting(pluginId: string, partitionId: string): boolean {
    return this.running.has(keyOf(pluginId, partitionId));
  }

  /** The instances running now, as (plugin, partition) pairs. */
  instances(): readonly { plugin_id: string; partition_id: string }[] {
    return [...this.running.values()].map(entry => ({ plugin_id: entry.scope.plugin_id, partition_id: entry.scope.partition_id }));
  }

  /** Each plugin of this partition that is held up now, by how many. */
  held(partitionId: string): readonly { readonly plugin_id: string; readonly leases: number }[] {
    return [...this.running.values()].flatMap(({ scope, leases, pending }) => scope.partition_id === partitionId && leases + pending ? [{ plugin_id: scope.plugin_id, leases: leases + pending }] : []);
  }

  /** Stops every instance with no lease or pending waiter whose last use is older than the idle time; returns how many stopped. */
  async sweep(): Promise<number> {
    const due = [...this.running.values()].filter(entry => entry.leases === 0 && entry.pending === 0 && this.now() - entry.lastUsed >= this.idleMs);
    return this.stopEntries(due, "idle");
  }

  /** Stop one partition or all matching partitions, leaving the one making an installation change running. */
  async stopPlugin(pluginId: string, partitionId?: string, reason: PartitionStopReason = "plugin", except?: string): Promise<void> {
    await this.stopMatching(scope => scope.plugin_id === pluginId && scope.partition_id !== except
      && (partitionId === undefined || scope.partition_id === partitionId), reason, except === undefined ? undefined : "Failed to stop plugin instances");
  }

  /** Stops every instance in a partition, before the partition is deleted or recycled. */
  async stopPartition(partitionId: string): Promise<void> {
    await this.stopMatching(scope => scope.partition_id === partitionId, "partition");
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stopMatching(() => true, "close");
  }

  private async stopMatching(matches: (scope: Pick<PartitionPluginScope, "plugin_id" | "partition_id">) => boolean, reason: PartitionStopReason, failureMessage?: string) {
    for (const read of this.reads) if (matches(read)) read.stale = true;
    const pending: Promise<void>[] = [];
    for (const stop of this.stopping.values()) {
      if (!matches(stop.scope)) continue;
      // A concurrent disable must not restore an instance whose partition is releasing its store.
      if (reason === "partition" || reason === "close") stop.restoreOnFailure = false;
      // A failed disable can put the old instance back, so an installation change must see that failure too.
      pending.push(stop.done.catch(error => { if (stop.restoreOnFailure) throw error; }));
    }
    await this.stopEntries([...this.running.values()].filter(entry => matches(entry.scope)), reason, pending, failureMessage);
  }

  private async stopEntries(entries: readonly Running<Handle>[], reason: PartitionStopReason, stops: Promise<void>[] = [], failureMessage = "Failed to stop partition plugin instances"): Promise<number> {
    let stopped = 0;
    for (const entry of entries) {
      if (this.running.get(entry.key) !== entry) continue;
      this.running.delete(entry.key);
      // Registered before anything is awaited, so an `acquire` of the same pair waits for this stop to finish.
      const stop = (async () => {
        let handle: Handle;
        try {
          handle = await entry.ready;
        } catch {
          // Start failed before producing an instance: nothing to stop here; callers awaiting `acquire()` still receive the start error.
          return;
        }
        stopped += 1;
        const began = this.now();
        try {
          await handle.stop();
        } catch (error) {
          this.tell(entry.scope, "stop", reason, began, error);
          throw error;
        }
        this.tell(entry.scope, "stop", reason, began);
      })();
      const tracked = {
        scope: entry.scope,
        restoreOnFailure: reason === "plugin",
        done: stop.then(
          () => { if (this.stopping.get(entry.key) === tracked) this.stopping.delete(entry.key); },
          error => {
            if (this.stopping.get(entry.key) === tracked) this.stopping.delete(entry.key);
            // A failed disable still owns resources until the next reconcile or partition release.
            if (tracked.restoreOnFailure && !this.closed && !this.running.has(entry.key)) {
              entry.stopFailed = true;
              this.running.set(entry.key, entry);
            }
            throw error;
          },
        ),
      };
      this.stopping.set(entry.key, tracked);
      stops.push(tracked.done);
    }
    const failures: unknown[] = [];
    for (const result of await Promise.allSettled(stops)) if (result.status === "rejected") failures.push(result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, failureMessage);
    return stopped;
  }

  private tell(scope: PartitionPluginScope, stage: "start" | "stop", reason: PartitionWakeReason | PartitionStopReason, began: number, error?: unknown): void {
    const code = error instanceof ActionError ? error.code : undefined;
    try {
      this.options.lifecycle?.({ scope, stage, reason, outcome: error === undefined ? "succeeded" : "failed", started_at: new Date(began).toISOString(),
        duration_ms: Math.max(0, this.now() - began), ...(code ? { code } : {}) });
    } catch { /* A record that could not be made does not change the instance. */ }
  }
}

/** A library's files: its SQLite sidecars first, the database last, so a partial removal never leaves a journal or WAL beside a fresh database. */
const LIBRARY_FILES = ["-journal", "-wal", "-shm", ""] as const;

const libraryRefused = () => pluginErrors.declaration_invalid("Unsafe plugin data directory", { key: "workbench.partition.error.unsafe-folder" });

/**
 * Every partition root on disk (`partitionRootsOnDisk`) where a plugin's library may sit, each checked before any is touched (S-partition-isolation,
 * C-03). A root that is a link is skipped: it is not one of the Home's own. A root whose `libraries/` is a link or resolves anywhere else, or whose
 * `<plugin_uuid>.db` (or a sidecar) is anything but a plain file, refuses the whole clean-up, whether or not other roots are fine: nothing is moved
 * or removed before the refusal, which is the installation's to fix and retry.
 */
function checkedPartitionLibraryRoots(home: string, pluginUuid: string): string[] {
  // Only an installed package's library is cleaned up this way, and a package installs under a UUID only.
  if (!isPluginUuid(pluginUuid)) throw pluginErrors.declaration_invalid("Expected a plugin UUID for partition database removal", { key: "common.error.invalid" });
  const roots = partitionRootsOnDisk(realpathSync(home)).filter(root => lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() === false);
  for (const root of roots) {
    const libraries = path.join(root, PLUGIN_LIBRARIES_DIRECTORY);
    const folder = lstatSync(libraries, { throwIfNoEntry: false });
    if (!folder) continue;
    if (folder.isSymbolicLink() || realpathSync(libraries) !== libraries) throw libraryRefused();
    const file = pluginLibraryFile(root, pluginUuid);
    for (const suffix of LIBRARY_FILES) {
      const found = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (found && !found.isFile()) throw libraryRefused();
    }
  }
  return roots;
}

/**
 * A plugin's library in every partition (`<partition root>/libraries/<plugin_uuid>.db` and its SQLite sidecars), when its installation is
 * uninstalled or discarded keeping no data. Named for the UUID alone, so what the Manifest declares now does not decide it: a version that stopped
 * declaring `databases.partition` leaves no library behind. Every root is checked first (`checkedPartitionLibraryRoots`) and a refusal removes
 * nothing; then every root is tried, and the first failure is thrown once all are tried, so the uninstall stays unfinished
 * (`plugin.uninstall_cleanup_pending`) and a retry finishes it. How far its collections were synced goes last: it describes the libraries that are gone.
 */
export function discardPartitionLibraries(home: string, pluginUuid: string): void {
  const roots = checkedPartitionLibraryRoots(home, pluginUuid);
  closePluginLibraries(home, pluginUuid);
  const failures: unknown[] = [];
  for (const root of roots) {
    const file = pluginLibraryFile(root, pluginUuid);
    try {
      for (const suffix of LIBRARY_FILES) rmSync(file + suffix, { force: true });
    } catch (error) { failures.push(error); }
  }
  if (failures.length > 0) throw failures[0];
  forgetPluginSyncProgress(home, pluginUuid);
}

/**
 * The work records of per-partition plugins (docs/horizontal/observation.md「平台服务的 sink」, batch 108): each start and stop of a
 * (plugin, partition) instance, and each fallen-due entry handed to one. Only who, where, when, how it ended and the error's code: never the
 * plugin's data or an error's message. Without a running observation layer (a command-line tool) nothing is recorded.
 */
export function partitionLifecycleRecords(home: string): (event: PartitionPluginLifecycleEvent) => void {
  return event => {
    const { scope } = event;
    liveObservation(home)?.sink("home").bind({ kind: "background", entry: "host", actor_id: `plugin:${scope.plugin_id}`, project_id: scope.partition_id,
      install_id: scope.install_id }).record({ fact: "home.partition_plugin_lifecycle", outcome: event.outcome, stage: event.stage, occurred_at: event.started_at,
      subjects: [{ kind: "plugin", id: scope.plugin_id }],
      detail: { reason: event.reason, duration_ms: event.duration_ms, ...(event.code ? { code: event.code } : {}) } });
  };
}

/**
 * What a plugin's start let through but the Host keeps on record (D-07): today, a Manifest that declares state machines its code never
 * returned. The start goes on; the record holds only the code and how many, never the machines or the plugin's data.
 */
export function pluginStartNotices(home: string, projectId: string | null): (notice: PluginStartNotice) => void {
  return notice => liveObservation(home)?.sink("home").bind({ kind: "background", entry: "host", actor_id: `plugin:${notice.plugin_id}`,
    project_id: projectId, install_id: notice.install_id }).record({ fact: "home.plugin_start_notice", outcome: "succeeded", stage: notice.code,
    occurred_at: new Date().toISOString(), subjects: [{ kind: "plugin", id: notice.plugin_id }], detail: { code: notice.code, machines: notice.machines } });
}

/** What became of one fallen-due entry: handed over and a reminder told (`succeeded`), handed over with nothing to tell (`no_action`), or not. */
export type DueWakeupOutcome = { readonly outcome: "succeeded" | "no_action" } | { readonly outcome: "failed"; readonly error: unknown };

/** One fallen-due entry's wakeup of its (plugin, partition) instance; a failure stays in the registry and is tried again (`DueTimer`). */
export function dueWakeupRecord(home: string, entry: DueEntryRecord, startedAt: Date, ended: DueWakeupOutcome): void {
  const code = ended.outcome === "failed" && ended.error instanceof ActionError ? ended.error.code : undefined;
  const call_id = currentCallId();
  liveObservation(home)?.sink("scheduler").bind({ kind: "background", entry: CLOCK_ENTRY, actor_id: `plugin:${entry.plugin_id}`, project_id: entry.partition_id,
    install_id: entry.install_id, ...(call_id ? { call_id } : {}) }).record({ fact: "scheduler.due_wakeup", outcome: ended.outcome, stage: entry.source, occurred_at: startedAt.toISOString(),
    subjects: [{ kind: "due_entry", id: entry.entry_key }],
    detail: { due_at: entry.due_at, late_ms: Math.max(0, startedAt.getTime() - Date.parse(entry.due_at)), ...(code ? { code } : {}) } });
}

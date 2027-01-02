import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { type ActionCallContext, type ActionSubject, ActionError, LOCAL_PERSON_ACTOR_ID, type PieceOfWork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OverviewReadRequest, OverviewReadResult, PluginDueClient, PluginDueEntry, PluginManifest, PluginPersonSettingsClient, PluginPersonSettingsDeclaration, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { DueRepeat } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OverviewIndexStage } from "@molis-ai/molis-work-contracts/services/search";
import { AttentionDispositions, attentionOverviewNotificationRows } from "@molis-ai/molis-work-service-attention";
import { partitionDatabasePath, partitionRoot, partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { assertPluginActionCurrent, assertPluginReadCurrent, currentPluginInvocation, inPluginInstance, platformClient } from "@molis-ai/molis-work-plugin-runtime";
import { pageCaller, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";
import { DUE_REGISTRY_STORE, type DueEntryOwner, type DueEntryRecord, type DueExpiredRecord, type DueRegistry, DueTimer, isPlatformPart, isSubject, openDueRegistry, type ReportedChange } from "@molis-ai/molis-work-service-scheduler";
import { openOverviewIndex, type OverviewGrant, type OverviewLibrary, overviewReach, OverviewService } from "@molis-ai/molis-work-service-search";
import { createEvidenceContentStore, createLazyFileSecretStore, derivedIndex, type DerivedIndex, homeSqlitePath, type LibraryTransactionHooks, openEvidenceLedger, openHomeSqliteFile, openSqliteConnection, runWithMolisWorkHome, SQLITE_BUSY_TIMEOUT_MS, TEXT_SEARCH_STORE } from "@molis-ai/molis-work-storage";
import type { ObjectChange, DueSubscription, DueWatch } from "@molis-ai/molis-work-contracts/services/scheduler";
import { attentionIn } from "./attention-owners.js";
import { dropHomeTable, homeBinding, homeListeners, homeSlot, homeTable, homeTablesKey, hostLog } from "@molis-ai/molis-work-host-base";
import { outlivesCall } from "./extension-host/marshal.js";
import { onHostWake } from "./host-endpoint.js";
import { overviewRemindersRead, ownReminderMoved } from "./notifications/person-notices.js";
import { namedThingGone, namedThingSynced } from "./memory/named-things.js";
import { liveObservation } from "./observation-live.js";
import type { PartitionPluginLease } from "./partition-plugin-assembly.js";
import { assertOwnPartitionFile, partitionPluginScope, type PartitionPluginScope } from "./partition-plugin-scope.js";
import { openPersonSettings, PERSON_SETTINGS_STORE, type PersonSettingsCaller, type PersonSettingsInstallation } from "./person-settings/index.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { ACTIONS_DELEGATE_PERMISSION } from "./plugin-callers.js";
import { askingForPlugins, SERVICE_WATCH, serviceKinds, serviceWatchSubject } from "./service-kinds.js";
import type { SyncedChange } from "./synced-subjects.js";

/**
 * The platform services the unified partitions add in the Home (specs/unified-partition-plugins §4.1, §5, §6.1, batch 106), put together
 * once for the Host: the due registry and its one timer (`horizontal/scheduler`), the overview index (`horizontal/search`), and the
 * lifecycle every one of them follows: a plugin disabled in a partition, an installation removed, a partition deleted. Batch 106 only adds
 * them (V1); the plugins that use them move in 107–109.
 *
 * Nothing here wakes more than it must (S-partition-wake-scope): a due entry acquires only that plugin's instance in that partition, and the
 * overview reads only dirty libraries on a read-only connection, starting nothing.
 */

/** One installed plugin as the overview sees it: its installation, and the Manifest it declares its overview kinds and library in. */
export interface OverviewInstallation {
  readonly install_id: string;
  readonly manifest: Pick<PluginManifest, "plugin_uuid" | "overview_projection" | "databases">;
}

/**
 * The libraries the overview reads: for each partition, each enabled plugin that declares `overview_projection` and keeps a library in every
 * partition. The path is the partition layout's (`partitionPluginScope`), never the plugin's word, and one that a link leads into another
 * partition is left out; the stamp is the platform's.
 */
export function partitionOverviewLibraries(home: string, partitions: readonly { readonly partition_id: string; readonly plugins: readonly OverviewInstallation[] }[]): OverviewLibrary[] {
  return partitions.flatMap(partition => partition.plugins.flatMap(({ install_id, manifest }) => {
    const declaration = manifest.databases?.partition, kinds = manifest.overview_projection?.kinds;
    if (!kinds?.length || !declaration) return [];
    const scope = partitionPluginScope(home, partition.partition_id, manifest.plugin_uuid, install_id);
    let libraryFile: string;
    try {
      // Through the scope's link check, as the instance itself opens it: a library that resolves into another partition is not this one's to stamp.
      libraryFile = assertOwnPartitionFile(home, partition.partition_id, scope.assertOwnPath(scope.libraryPath()));
    } catch (error) {
      if (error instanceof ActionError && error.code === "actions.forbidden") return [];
      throw error;
    }
    return [{ partition_id: partition.partition_id, install_id, plugin_id: manifest.plugin_uuid, path: libraryFile, kinds }];
  }));
}

/**
 * The stamp of the platform's own "waiting on you" rows in the overview (R13, batch 108): not a plugin, so no installation; one library per
 * partition, read through the one merged Attention reader (`attentionOverviewNotificationRows`): each owner's entries with the person's handling.
 */
export const ATTENTION_OVERVIEW_SOURCE = "system.attention";

/** The partition's "waiting on you" entries as an overview library: `notification` rows, read-only, waking nothing. */
export function attentionOverviewLibrary(home: string, partitionId: string): OverviewLibrary {
  const realHome = homeTablesKey(home);
  const file = assertOwnPartitionFile(realHome, partitionId, partitionDatabasePath(realHome, partitionId));
  return { partition_id: partitionId, install_id: ATTENTION_OVERVIEW_SOURCE, plugin_id: ATTENTION_OVERVIEW_SOURCE,
    path: file, kinds: ["notification"], table: "attention" };
}

/**
 * Reads one partition's "waiting on you" rows: its main database (the person's handling, the installations, the shared-library owners' entries)
 * on a read-only connection, and each owner's own library through the reader. A main database not written yet holds nothing; a symlink,
 * an unreadable library or an owner that could not be read stays dirty.
 */
function readAttentionLibrary(home: string, library: OverviewLibrary, request: { cursor?: string | null }) {
  try {
    assertOwnPartitionFile(home, library.partition_id, library.path);
  } catch {
    return null;
  }
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(library.path);
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? { items: [], next_cursor: null } : null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  // A connection that knows its file: the reader finds the partition's Home, and the Home's installations, from it.
  let db: ReturnType<typeof openSqliteConnection>;
  try { db = openSqliteConnection(library.path, { readonly: true }); } catch { return null; }
  try { return attentionOverviewNotificationRows(attentionIn(db, home, library.partition_id), request); } catch { return null; } finally { db.close(); }
}

/** Runs `work` on a partition's main database when it is there and a plain file; a cleanup never creates it nor follows a link. Best effort. */
function onPartitionMainDatabase(home: string, partitionId: string, work: (db: ReturnType<typeof openHomeSqliteFile>) => void): void {
  let file: string;
  try {
    const realHome = homeTablesKey(home);
    file = assertOwnPartitionFile(realHome, partitionId, partitionDatabasePath(realHome, partitionId));
  } catch {
    return;
  }
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return;
  let db: ReturnType<typeof openHomeSqliteFile>;
  try { db = openHomeSqliteFile(file); } catch { return; }
  try {
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    work(db);
  } catch {
    // Best-effort cleanup when the database is unavailable or mid-deletion.
  } finally {
    db.close();
  }
}

/** The partitions whose roots are on disk, by id: the same partitions a discarded library is removed from (`discardPartitionLibraries`). */
export function partitionIdsOnDisk(home: string): string[] {
  return partitionRootsOnDisk(home).flatMap(root => {
    const name = path.basename(root);
    if (name.startsWith(".")) return [];
    return [name];
  });
}

/** The person's handling of an owner's entries in one partition goes when the owner's data goes there (batch 113 item 20). */
export function forgetPartitionAttentionHandling(home: string, partitionId: string, ownerPluginUuid: string): void {
  onPartitionMainDatabase(home, partitionId, db => {
    if (sqliteTableExists(db, "attention_dispositions")) new AttentionDispositions(db).forgetOwner(ownerPluginUuid);
  });
}

/**
 * A Home-level plugin's data goes from every partition its library was in, and the person's handling of its entries goes with it in each:
 * the same partitions on disk its libraries are removed from, so no partition keeps handling for entries that are gone.
 */
export function forgetAttentionHandlingEverywhere(home: string, ownerPluginUuid: string): void {
  let partitions: string[];
  try { partitions = partitionIdsOnDisk(homeTablesKey(home)); } catch { return; }
  for (const partitionId of partitions) forgetPartitionAttentionHandling(home, partitionId, ownerPluginUuid);
}

export interface PartitionPlatformServicesOptions {
  readonly home: string;
  /** The per-partition assembly: a due entry wakes only that (plugin, partition) instance. */
  readonly assembly: { acquire(pluginId: string, partitionId: string, reason: "due"): Promise<PartitionPluginLease> };
  /** Hands the due entry to the woken instance; batch 108 gives the plugins their handler. Without it, waking the instance is the whole of it. */
  readonly deliverDue?: (lease: PartitionPluginLease, entry: DueEntryRecord) => Promise<void>;
  /**
   * The overview libraries that stand now in a partition (one installation's, when given), read-only, waking nothing: a changed partition's
   * are read at once so synced reminder times arm the due timer (V11). Throws when that cannot be told now (the catalog cannot be read): the
   * partition then stays marked, and what the index holds of it stays. Without it, a change only marks.
   */
  readonly libraries?: (partitionId: string, installId?: string) => readonly OverviewLibrary[];
  readonly expired?: (entries: readonly DueExpiredRecord[]) => void;
  readonly failed?: (entry: DueEntryRecord | null, error: unknown) => void;
  readonly now?: () => Date;
}

// Its partition host closes it first; one left running when the Home is let go is closed here, not lost.
/** What comes in within this long of the first is noted in one write. */
const SYNCED_TOGETHER_MS = 500;
const running = homeBinding<PartitionPlatformServices>("partition-platform-services", { release: services => services.close() });

/** The services the Host runs for this Home now, if it runs them: a plugin's own due entry then arms the timer at once. */
export function runningPartitionPlatformServices(home: string): PartitionPlatformServices | undefined {
  return running.get(home);
}

/** Persist a wake before or after the timer starts. A running timer immediately observes the committed entry. */
export function registerPartitionDue(home: string, owner: DueEntryOwner, entry: PluginDueEntry): DueEntryRecord {
  const services = runningPartitionPlatformServices(home);
  if (services) return services.registerDue(owner, entry);
  const due = openDueRegistry(home);
  try { return due.register(owner, entry); } finally { due.close(); }
}

/**
 * Objects of a plugin, or of a part of the platform (`ownerId`), changed in a partition. This is the one way a change gets into the register (120-4):
 * whatever waits for one of them falls due a while later. The caller's own account of which piece of work it is on goes with it. Nothing changes
 * where the Host's services do not run.
 */
export function partitionObjectsChanged(home: string, partitionId: string, ownerId: string, subjects: readonly ActionSubject[], caller?: Pick<ActionCallContext, "pieces_of_work">, what: Omit<ReportedChange, "subject"> = {}): void {
  runningPartitionPlatformServices(home)?.objectsChanged(partitionId, ownerId, subjects, caller?.pieces_of_work ?? [], what);
  if (what?.gone) for (const { kind, id } of subjects) namedThingGone(home, { by: ownerId, project_id: partitionId, kind, id });
}

/** As `partitionObjectsChanged`, for what another device did, as it came in: only the platform's own subscriptions hear of it. Nobody here did it, and nothing else follows from it. */
export function partitionObjectsSynced(home: string, partitionId: string, ownerId: string, changes: readonly SyncedChange[]): void {
  runningPartitionPlatformServices(home)?.objectsSynced(partitionId, ownerId, changes);
  for (const { kind, id, gone } of changes) (gone ? namedThingGone : namedThingSynced)(home, { by: ownerId, project_id: partitionId, kind, id });
}

/** As `registerPartitionDue`, for an entry that waits for an object to change. */
function watchPartitionDue(home: string, owner: DueEntryOwner, entryKey: string, watch: DueWatch): void {
  const services = runningPartitionPlatformServices(home);
  if (services) { services.due.watch(owner, entryKey, watch); return; }
  const due = openDueRegistry(home);
  try { due.watch(owner, entryKey, watch); } finally { due.close(); }
}

/** As `registerPartitionDue`, for an entry that repeats; null when its rule has no time left. */
function repeatPartitionDue(home: string, owner: DueEntryOwner, entryKey: string, timing: DueRepeat): DueEntryRecord | null {
  const services = runningPartitionPlatformServices(home);
  if (services) return services.repeatDue(owner, entryKey, timing);
  const due = openDueRegistry(home);
  try { return due.repeat(owner, entryKey, timing); } finally { due.close(); }
}

/** Whether turning a plugin off in this partition takes away a reminder or work that it has set a time for there. */
export function partitionTimesSet(home: string, installId: string, partitionId: string): boolean {
  const services = runningPartitionPlatformServices(home);
  if (services) return services.due.hasTimes(installId, partitionId);
  const due = openDueRegistry(home);
  try { return due.hasTimes(installId, partitionId); } finally { due.close(); }
}

/** Until when what a partition does by itself is held back, or null. */
export function partitionHeldUntil(home: string, partitionId: string): string | null {
  const services = runningPartitionPlatformServices(home);
  if (services) return services.due.heldUntil(partitionId);
  const due = openDueRegistry(home);
  try { return due.heldUntil(partitionId); } finally { due.close(); }
}
/** Holds it back until then, or lets it go on (`null`): the person's word for the whole partition, whoever's work it is. */
export function holdPartition(home: string, partitionId: string, until: string | null): string | null {
  const services = runningPartitionPlatformServices(home);
  if (services) return services.hold(partitionId, until);
  const due = openDueRegistry(home);
  try { due.hold(partitionId, until); return due.heldUntil(partitionId); } finally { due.close(); }
}

/**
 * A part of the platform that keeps times of its own, such as the Assistant's timed rounds (batch 125): its entries sit in the one registry
 * under its own name (`system.*`) and its handler is called in this process, where a plugin's would wake its instance.
 */
export interface PlatformDueOwner {
  due(entry: DueEntryRecord): Promise<void>;
  /** Times passed while nothing ran; none is run now. */
  missed(entries: readonly DueExpiredRecord[]): void;
}
const platformDueOwners = homeSlot("platform-due-owners", () => new Map<string, PlatformDueOwner>(), { lifetime: "process" });

/** Takes this owner's entries from now on, and tells the timer there is someone to hand them to. */
export function attachPlatformDue(home: string, ownerId: string, owner: PlatformDueOwner): () => void {
  const owners = homeTable(home, platformDueOwners);
  owners.set(ownerId, owner);
  runningPartitionPlatformServices(home)?.timer.arm();
  return () => { if (owners.get(ownerId) === owner) owners.delete(ownerId); };
}

/** One platform owner's own entries. A partition's deletion takes its entries with it, as a plugin's. */
export function platformDueEntries(home: string, ownerId: string) {
  const owner = (partitionId: string): DueEntryOwner => ({ install_id: ownerId, plugin_id: ownerId, partition_id: partitionId });
  const read = <T>(run: (registry: DueRegistry) => T): T => {
    const services = runningPartitionPlatformServices(home);
    if (services) return run(services.due);
    const due = openDueRegistry(home);
    try { return run(due); } finally { due.close(); }
  };
  return {
    /** Whether that time of an entry was missed, and not only moved on by a hold. */
    missedAt: (partitionId: string, entryKey: string, dueAt: string): boolean => read(due => due.missedAt(owner(partitionId), entryKey, dueAt)),
    /** When an entry comes next, as the registry has it. */
    next: (partitionId: string, entryKey: string): string | null => read(due => due.readyAt(owner(partitionId), entryKey)),
    register: (partitionId: string, entry: PluginDueEntry): string => registerPartitionDue(home, owner(partitionId), entry).due_at,
    repeat: (partitionId: string, entryKey: string, timing: DueRepeat): string | null => repeatPartitionDue(home, owner(partitionId), entryKey, timing)?.due_at ?? null,
    /**
     * Falls due once what it subscribes to changed, also from a while before (`DueRegistry.subscribe`); `entry.change` says what. Only the platform has
     * this: a plugin waits for one object by its name (`services.due.watch`).
     */
    subscribe(partitionId: string, entryKey: string, subscription: DueSubscription): void {
      const services = runningPartitionPlatformServices(home);
      if (services) { services.subscribeDue(owner(partitionId), entryKey, subscription); return; }
      read(due => { due.subscribe(owner(partitionId), entryKey, subscription); });
    },
    /** Tells how a thing stands that nobody else reports: what this part of the platform looked at itself. That it is not there now takes nothing of it along: its owner never said so. */
    report: (partitionId: string, { subject, ...what }: ReportedChange): void => { runningPartitionPlatformServices(home)?.objectsChanged(partitionId, subject.plugin_uuid, [{ kind: subject.kind, id: subject.id }], [], what); },
    /** What was told last of one object there, whoever did that (`DueRegistry.lastOf`); `work`: a piece of this owner's own. */
    last: (partitionId: string, subject: ObjectChange["subject"], work: string) => read(due => due.lastOf(partitionId, subject, { plugin_uuid: ownerId, work })),
    /** What changed there since, without what this owner did itself, and of what `counts` only (`DueRegistry.changesSince`). */
    since: (partitionId: string, at: string, counts?: (subject: ObjectChange["subject"]) => boolean) => read(due => due.changesSince(partitionId, at, ownerId, counts)),
    /** What changed there since by this owner alone (`DueRegistry.ownSince`). */
    ownSince: (partitionId: string, at: string) => read(due => due.ownSince(partitionId, at, ownerId)),
    cancel(partitionId: string, entryKey: string): void {
      const services = runningPartitionPlatformServices(home);
      if (services) { services.cancelDue(owner(partitionId), entryKey); return; }
      const due = openDueRegistry(home);
      try { due.cancel(owner(partitionId), entryKey); } finally { due.close(); }
    },
  };
}

const overviewKey = (library: OverviewLibrary) => JSON.stringify([library.partition_id, library.install_id]);

export class PartitionPlatformServices {
  readonly due: DueRegistry;
  readonly timer: DueTimer;
  readonly overview: OverviewService;
  /** The overview index's one scheduler: marks before a plugin's commit, reads after it, and on a read rebuilds what is stale. */
  private readonly overviewIndex: DerivedIndex<OverviewLibrary>;
  private readonly resolveLibraries?: PartitionPlatformServicesOptions["libraries"];
  private readonly home: string;
  private unwatchWake?: () => void;
  /** What came in by sync and is not in the register yet, by partition. `again`: it could not be noted once. */
  private readonly synced = new Map<string, { changes: readonly ReportedChange[]; again?: true }>();
  private syncedTimer?: ReturnType<typeof setTimeout>;

  constructor(options: PartitionPlatformServicesOptions) {
    this.home = homeTablesKey(options.home);
    const now = options.now ?? (() => new Date());
    this.resolveLibraries = options.libraries;
    this.due = openDueRegistry(options.home, { now });
    this.timer = new DueTimer(this.due, {
      now,
      wake: async entry => {
        if (isPlatformPart(entry.plugin_id)) {
          const owner = homeTable(this.home, platformDueOwners).get(entry.plugin_id);
          // Not started yet: the entry stays and is tried again within the grace.
          if (!owner) throw new ActionError("actions.unavailable", "The platform part that keeps this time has not started", { text_key: "common.error.unavailable" });
          return owner.due(entry);
        }
        const lease = await options.assembly.acquire(entry.plugin_id, entry.partition_id, "due");
        try {
          await options.deliverDue?.(lease, entry);
        } finally {
          lease.release();
        }
      },
      expired: entries => {
        for (const [id, owner] of homeTable(this.home, platformDueOwners)) {
          const own = entries.filter(entry => entry.plugin_id === id);
          if (own.length) owner.missed(own);
        }
        options.expired?.(entries);
      },
      ...(options.failed ? { failed: options.failed } : {}),
    });
    this.overview = new OverviewService(openOverviewIndex({ homeDirectory: options.home, partitionRoot }), {
      // A reminder time read from a plugin's overview table becomes a due entry of that plugin in that partition, so one synced in rings too.
      reminders: (library, stage) => this.refreshReminders(library, stage),
      invalidated: (partition, install) => this.overviewIndex.retry(lib => lib.partition_id === partition && (install === undefined || lib.install_id === install)),
      readAttention: (library, request) => readAttentionLibrary(this.home, library, request),
    });
    // A library handed to the scheduler stands: its plugin is writing it, or the caller just resolved it. One known to have left (disabled,
    // uninstalled, its partition deleted) is cleared and dropped by `forget`; one that cannot be told now is neither read nor cleared.
    const overview = this.overview;
    this.overviewIndex = derivedIndex<OverviewLibrary>({
      key: overviewKey,
      stale: library => this.overview.stale(library),
      mark: library => this.overview.markDirty(library.partition_id, library.install_id),
      derive: function* (library) { return (yield* overview.refresh(library)) !== null; },
    }, {
      drained: (refreshed, failed) => {
        liveObservation(this.home)?.sink("home").bind({ kind: "background", entry: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null })
          .record({ fact: "home.overview_rebuild", outcome: failed ? "failed" : "succeeded", stage: "rebuild", detail: { refreshed, failed } });
        if (refreshed || failed) platformChanged(this.home, "overview");
      },
    });
    this.followClock();
    this.unwatchWake = onHostWake(() => { this.followClock(); });
    running.bind(this.home, this);
  }

  /** The libraries that lost a reminder time already reached, until what it told is taken down. */
  private readonly toldOver = new Set<string>();
  private *refreshReminders(library: OverviewLibrary, stage: Pick<OverviewIndexStage, "reminders" | "reminder">) {
    const key = JSON.stringify([library.plugin_id, library.partition_id]);
    yield* this.due.reconcileOverview(library, stage, () => { this.toldOver.add(key); });
    if (this.toldOver.has(key) && overviewRemindersRead(this.home, library, entry => stage.reminder(entry))) this.toldOver.delete(key);
    this.timer.arm();
  }

  private followClock(): void {
    this.due.followClock();
    this.timer.arm();
  }

  hold(partitionId: string, until: string | null): string | null {
    this.due.hold(partitionId, until);
    this.timer.arm();
    return this.due.heldUntil(partitionId);
  }

  repeatDue(owner: DueEntryOwner, entryKey: string, timing: DueRepeat): DueEntryRecord | null {
    const record = this.due.repeat(owner, entryKey, timing);
    this.timer.arm();
    return record;
  }

  /** Registers one of the plugin's own due entries; the owner is the Host's stamp from the trusted context. */
  registerDue(owner: DueEntryOwner, entry: PluginDueEntry): DueEntryRecord {
    const record = this.due.register(owner, entry);
    this.timer.arm();
    return record;
  }

  objectsChanged(partitionId: string, ownerId: string, subjects: readonly ActionSubject[], pieces: readonly PieceOfWork[], what: Omit<ReportedChange, "subject">): void {
    // One that names no object is left out, and the others are still told.
    const changes = subjects.map(({ kind, id }) => ({ ...what, subject: { plugin_uuid: ownerId, kind, id } })).filter(({ subject }) => isSubject(subject));
    if (!changes.length) return;
    // What came in before it is noted before it.
    this.noteSynced();
    // A change that cannot be noted is no reason to fail what made it.
    try { if (this.due.report(partitionId, changes, pieces)) this.timer.arm(); }
    catch (error) { hostLog.warn("due", "change_not_noted", error, { partition_id: partitionId, plugin_id: ownerId }); }
  }

  /** Records come in one by one, and by the thousand as a device is first synced: they are noted together, a moment later. */
  objectsSynced(partitionId: string, ownerId: string, changes: readonly SyncedChange[]): void {
    const told = changes.map(({ kind, id, ...what }) => ({ ...what, subject: { plugin_uuid: ownerId, kind, id } })).filter(({ subject }) => isSubject(subject));
    if (!told.length) return;
    const before = this.synced.get(partitionId);
    this.synced.set(partitionId, { ...before, changes: [...before?.changes ?? [], ...told] });
    this.noteSyncedSoon();
  }
  private noteSyncedSoon(): void {
    this.syncedTimer ??= setTimeout(() => this.noteSynced(), SYNCED_TOGETHER_MS);
    this.syncedTimer.unref();
  }
  private noteSynced(): void {
    clearTimeout(this.syncedTimer);
    this.syncedTimer = undefined;
    const all = [...this.synced];
    this.synced.clear();
    for (const [partitionId, { changes, again }] of all) {
      try { if (this.due.report(partitionId, changes, [], { synced: true })) this.timer.arm(); }
      catch (error) {
        hostLog.warn("due", "change_not_noted", error, { partition_id: partitionId });
        // The register may have been busy: once more, and what comes in meanwhile with it.
        if (!again) { this.synced.set(partitionId, { changes, again: true }); this.noteSyncedSoon(); }
      }
    }
  }

  /** One of the platform's own subscriptions; what it is to hear of already falls due at once. */
  subscribeDue(owner: DueEntryOwner, entryKey: string, subscription: DueSubscription): void {
    this.noteSynced();
    this.due.subscribe(owner, entryKey, subscription);
    this.timer.arm();
  }

  /** What a service is being asked for a plugin that does not wait for it any more is broken off (C-09). */
  private leftWaiting(): void { for (const check of [...askingForPlugins(this.home)]) check(); }

  cancelDue(owner: DueEntryOwner, entryKey: string): boolean {
    const removed = this.due.cancel(owner, entryKey);
    this.timer.arm();
    this.leftWaiting();
    return removed;
  }

  /**
   * A plugin's write transaction on a library with overview rows (its partition library, or its rows in the partition's main database): the
   * library is marked before the write commits and read again right after, read-only and waking nothing, so a reminder time it just wrote
   * arms the timer. Host-only: the hooks are the transaction's, never on the plugin's handle. Nothing here fails the plugin's write.
   */
  joinOverview(hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">, library: OverviewLibrary): void {
    this.overviewIndex.join(hooks, library);
  }

  /**
   * A synchronized write or a restore reached a partition: mark its overview dirty, and read the libraries that stand there now at once,
   * read-only and waking nothing, so synced reminders update the due registry and arm the timer right away (V11). When the libraries cannot
   * be told now, they stay marked and are read on the next open.
   */
  async partitionChanged(partitionId: string, installId?: string): Promise<void> {
    this.overview.markDirty(partitionId, installId);
    const matches = (library: OverviewLibrary) => library.partition_id === partitionId && (installId === undefined || library.install_id === installId);
    let source: readonly OverviewLibrary[];
    try { source = this.resolveLibraries?.(partitionId, installId) ?? []; } catch { return; }
    const jobs = source.filter(matches);
    for (const library of jobs) this.overviewIndex.derive(library);
    await Promise.all(jobs.map(library => this.overviewIndex.settled(library)));
  }

  /**
   * The overview for `caller`: checks what the caller may read now, reads only the stale libraries among those allowed partitions (read-only,
   * starting nothing: one now, more one per turn, while the answer says `refreshing`), then answers what the caller may see. `now` is asked
   * before the read and again before the rows are handed over (`overview-readers`).
   */
  readOverview(caller: ActionCallContext, libraries: readonly OverviewLibrary[], now: () => { readonly readable: readonly string[]; readonly grants: readonly OverviewGrant[] },
    query: OverviewReadRequest = {}): OverviewReadResult & { refreshing?: string[]; unavailable?: string[] } {
    const initial = overviewReach(caller, now());
    const allowed = new Set(initial.map(entry => entry.partition_id));
    const { pending, unavailable } = this.overviewIndex.refresh(libraries.filter(library => allowed.has(library.partition_id)));
    let reach = initial;
    const page = this.overview.read(() => {
      reach = overviewReach(caller, now());
      return reach;
    }, query, pageCaller(caller));
    const visible = new Set(reach.map(entry => entry.partition_id));
    const missing = [...new Set(unavailable.map(library => library.partition_id).filter(id => visible.has(id)))];
    const refreshing = [...new Set(pending.map(library => library.partition_id).filter(id => visible.has(id)))];
    return { ...page, ...(refreshing.length && { updating: true, refreshing }), ...(missing.length && { unavailable: missing }) };
  }

  /** The overview row behind a reminder: the library is read first when it is stale; one that cannot be read now is tried again later. */
  async overviewRow(library: OverviewLibrary, kind: string, rowId: string) {
    if (this.overview.stale(library)) {
      this.overviewIndex.derive(library);
      if (await this.overviewIndex.settled(library) === "failed") throw new ActionError("actions.plugin_unavailable", "Reminder read unavailable", { text_key: "workbench.partition.error.reminders-unavailable" });
    }
    return this.overview.row(library, kind, rowId);
  }

  /** The plugin was disabled in this partition: its due entries and overview rows there go now. */
  pluginDisabled(installId: string, partitionId: string): void {
    this.forget({ installId, partitionId });
  }

  /**
   * An installation left one partition or every one (`partitionId` undefined), or a partition was deleted (`installId` undefined): its due
   * entries and overview rows go now, and the scheduler forgets it, queued reads included, so nothing reads it back in.
   */
  forget(left: { readonly installId?: string; readonly partitionId?: string }): void {
    const { installId, partitionId } = left;
    this.overviewIndex.drop(library => (installId === undefined || library.install_id === installId)
      && (partitionId === undefined || library.partition_id === partitionId));
    if (installId === undefined) {
      this.due.clearPartition(partitionId!);
      this.overview.removePartition(partitionId!);
    } else {
      this.due.clearInstall(installId, partitionId);
      this.overview.removeInstall(installId, partitionId);
    }
    this.timer.arm();
    this.leftWaiting();
  }

  close(): void {
    this.noteSynced();
    clearTimeout(this.syncedTimer);
    this.unwatchWake?.();
    this.unwatchWake = undefined;
    running.drop(this.home, this);
    void this.timer.close();
    this.due.close();
    this.overviewIndex.close();
    this.overview.close();
  }

  async closeAsync(): Promise<void> {
    this.noteSynced();
    clearTimeout(this.syncedTimer);
    this.unwatchWake?.();
    this.unwatchWake = undefined;
    running.drop(this.home, this);
    await this.timer.close();
    this.due.close();
    this.overviewIndex.close();
    this.overview.close();
  }
}

/** Runs `work` on a Home store only when its file is there: a cleanup never creates a library nobody wrote. */
function ifStore(home: string, store: string, work: () => void): void {
  if (existsSync(homeSqlitePath(home, store))) work();
}

/**
 * An installation was removed from one partition (`partitionId`), or from the Home altogether (`null`/`undefined`, clearing every
 * partition): its due entries and overview rows go, always (they are the platform's, like an authorization). Its evidence holds go with
 * its data (`dataGoes`). Its person settings and the local directories the person let it read go when its data goes and no other place
 * still has it installed (`installedElsewhere` false): they follow the person, not one partition.
 */
export function forgetInstallationPlatformRecords(home: string, installId: string, partitionId: string | null | undefined, options: { readonly dataGoes: boolean; readonly installedElsewhere: boolean }): void {
  const partition = partitionId ?? undefined;
  const services = runningPartitionPlatformServices(home);
  if (services) services.forget({ installId, ...partition === undefined ? {} : { partitionId: partition } });
  else {
    ifStore(home, DUE_REGISTRY_STORE, () => {
      const due = openDueRegistry(home);
      try { due.clearInstall(installId, partition); } finally { due.close(); }
    });
    ifStore(home, TEXT_SEARCH_STORE, () => {
      const index = new OverviewService(openOverviewIndex({ homeDirectory: home, partitionRoot }));
      try { index.removeInstall(installId, partition); } finally { index.close(); }
    });
  }
  if (options.dataGoes) forgetRetainedPlatformRecords(home, installId, partition, options.installedElsewhere);
}

/** The Home's evidence bodies, which the ledger deletes when nobody holds them any more; opened in this Home whichever Home the process is in. */
const evidenceContent = (home: string) => runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }));

export function forgetRetainedPlatformRecords(home: string, installId: string, partition: string | undefined, installedElsewhere: boolean): void {
  ifStore(home, "home", () => {
    const ledger = openEvidenceLedger(home);
    try { ledger.forgetAndCollect(evidenceContent(home), { install_id: installId, ...partition === undefined ? {} : { partition_id: partition } }); } finally { ledger.close(); }
  });
  if (installedElsewhere) return;
  ifStore(home, PERSON_SETTINGS_STORE, () => {
    const settings = openPersonSettings(home);
    try { settings.clearInstall(installId); } finally { settings.close(); }
  });
  // Local directory grants live in UPS keyed by `plugin_uuid` and survive uninstall/reinstall (Decision 70).
}

/** What was reported of a plugin's objects goes with its data, in one partition or in every one. */
export function forgetObjectChanges(home: string, pluginUuid: string, partition: string | undefined): void {
  const services = runningPartitionPlatformServices(home);
  if (services) { services.due.forgetObjects(pluginUuid, partition); return; }
  ifStore(home, DUE_REGISTRY_STORE, () => {
    const due = openDueRegistry(home);
    try { due.forgetObjects(pluginUuid, partition); } finally { due.close(); }
  });
}

/**
 * The overview side of one plugin library's writes (113 item 20), made once per connection and told of every statement that changed rows:
 * with the Host's services running and the library known, it joins the overview index (marked before the commit, read after). Otherwise the
 * installation is still marked in the partition before the commit, and read on the next open: a write never commits unmarked because the
 * library or the services could not be told. Nothing here fails the plugin's write; a mark that cannot go in either is the known double-fault
 * limit (`packages/storage` README).
 */
export function overviewWriteJoiner(home: string, partitionId: string, installId: string, library: () => OverviewLibrary | undefined):
  (hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">) => void {
  let known: OverviewLibrary | undefined;
  const markInstallation = () => {
    try {
      const services = runningPartitionPlatformServices(home);
      if (services) services.overview.markDirty(partitionId, installId);
      else markPartitionChanged(home, partitionId, installId);
    } catch (error) { hostLog.warn("overview", "mark_failed", error, { partition_id: partitionId, install_id: installId }); }
  };
  return hooks => {
    const services = runningPartitionPlatformServices(home);
    if (services) {
      try { known ??= library(); } catch { /* not told now: marked below */ }
      if (known) return services.joinOverview(hooks, known);
    }
    hooks.beforeCommit(markInstallation, true);
  };
}

/** A synchronized write or a restore reached a partition while no services run: mark its libraries dirty in the overview index, if there is one. */
export function markPartitionChanged(home: string, partitionId: string, installId?: string): void {
  ifStore(home, TEXT_SEARCH_STORE, () => {
    const index = new OverviewService(openOverviewIndex({ homeDirectory: home, partitionRoot }));
    try { index.markDirty(partitionId, installId); } finally { index.close(); }
  });
}

/**
 * A partition was deleted: every due entry, overview row and evidence hold it had goes with it. When the Host's services run, they clear it
 * and their scheduler forgets it, so a queued read does not write its rows back.
 */
export function forgetPartitionPlatformRecords(home: string, partitionId: string): void {
  const services = runningPartitionPlatformServices(home);
  if (services) services.forget({ partitionId });
  else {
    ifStore(home, DUE_REGISTRY_STORE, () => {
      const due = openDueRegistry(home);
      try { due.clearPartition(partitionId); } finally { due.close(); }
    });
    ifStore(home, TEXT_SEARCH_STORE, () => {
      const index = new OverviewService(openOverviewIndex({ homeDirectory: home, partitionRoot }));
      try { index.removePartition(partitionId); } finally { index.close(); }
    });
  }
  ifStore(home, "home", () => {
    const ledger = openEvidenceLedger(home);
    try { ledger.forgetAndCollect(evidenceContent(home), { partition_id: partitionId }); } finally { ledger.close(); }
  });
}

/**
 * The active installation of a plugin in the Home's install table, with the person settings its Manifest declares, for sync
 * (`personSettingsConfigReplica`). Uninstalled rows are ignored; if more than one active installation shares a plugin id, returns null
 * rather than guessing which installation owns synced preferences.
 */
export function personSettingsInstallations(installations: () => readonly { readonly install_id: string; readonly state?: string; readonly manifest: Pick<PluginManifest, "plugin_uuid" | "person_settings"> }[]): PersonSettingsInstallation {
  return pluginId => {
    const active = installations().filter(entry => entry.state !== "uninstalled" && entry.manifest.plugin_uuid === pluginId);
    if (active.length !== 1) return null;
    const found = active[0]!;
    return { install_id: found.install_id, declarations: found.manifest.person_settings as PluginPersonSettingsDeclaration | undefined };
  };
}

/**
 * The two services a plugin reaches through the unified partitions (specs/unified-partition-plugins §4.1, §4.2 第 4 条, batch 108): the person
 * settings its Manifest declares, and a per-partition instance's own due entries. Both stamp the owner from the Host's trusted context (the
 * installation, the plugin, the partition the assembly started it for); the plugin names only its keys.
 */

type Instance = Pick<PluginStartContext, "install_id" | "installation_generation">;

/**
 * Who is asking, as the person settings store checks it (S-person-settings-private): inside one of this instance's own calls, that call's
 * caller; outside every call (`start`, a timer, a due delivery), this plugin's own background. Inside another instance's call, nobody.
 */
function settingsCaller(instance: Instance, pluginUuid: string): PersonSettingsCaller {
  const scope = currentPluginInvocation();
  // The plugin's own background is the plugin's call (113 W1-e), never the Host's.
  if (scope === undefined) return { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: pluginUuid }, plugin_install_id: instance.install_id };
  if (!inPluginInstance(scope, instance)) throw new ActionError("actions.forbidden", "Another plugin instance cannot access personal settings", { text_key: "common.error.forbidden" });
  return scope.caller;
}

// Each installation's subscribers leave with them, never with a Host; a notice waiting for them is the Host's.
const settingsListeners = homeListeners<{ readonly installId: string; readonly notify: () => void | Promise<void> }>("person-settings-listeners");
const pendingSettings = homeSlot("person-settings-pending", () => new Set<string>());

/** Read after the owner's transaction has returned, including the sync receiver's surrounding transaction. */
export function personSettingsChanged(home: string, installId: string): void {
  if (!settingsListeners.of(home).some(listener => listener.installId === installId)) return;
  const pending = homeTable(home, pendingSettings);
  if (pending.has(installId)) return;
  pending.add(installId);
  queueMicrotask(() => {
    pending.delete(installId);
    if (!pending.size) dropHomeTable(home, pendingSettings, pending);
    for (const { notify: listener } of settingsListeners.of(home).filter(listener => listener.installId === installId)) {
      try { void Promise.resolve(listener()).catch(() => {}); } catch { /* A subscriber cannot prevent another instance from refreshing. */ }
    }
  });
}

/** `services.personSettings`: given when the Manifest declares `person_settings` and the platform has a Home; each call opens the Home store once. */
export function pluginPersonSettingsFor(home: string | undefined, manifest: PluginManifest, instance: Instance, assertActive: () => void, lifetime: AbortSignal): PluginPersonSettingsClient | undefined {
  const declarations = manifest.person_settings;
  if (!declarations || home === undefined) return undefined;
  const owner = { install_id: instance.install_id, plugin_id: manifest.plugin_uuid };
  const useRead = <T>(run: (store: ReturnType<typeof openPersonSettings>, caller: PersonSettingsCaller) => T): T => {
    assertActive();
    assertPluginReadCurrent(instance);
    const caller = settingsCaller(instance, manifest.plugin_uuid);
    const store = openPersonSettings(home);
    try { return run(store, caller); } finally { store.close(); }
  };
  const useWrite = <T>(run: (store: ReturnType<typeof openPersonSettings>, caller: PersonSettingsCaller) => T): T => {
    assertActive();
    assertPluginActionCurrent(instance);
    const caller = settingsCaller(instance, manifest.plugin_uuid);
    const store = openPersonSettings(home);
    try { return run(store, caller); } finally { store.close(); }
  };
  const lifetimeEnded = new Promise<void>(resolve => {
    if (lifetime.aborted) resolve();
    else lifetime.addEventListener("abort", () => resolve(), { once: true });
  });
  return Object.freeze<PluginPersonSettingsClient>({
    get: key => useRead((store, caller) => store.get(caller, owner.install_id, declarations, key)),
    list: () => useRead((store, caller) => store.list(caller, owner.install_id)),
    onChange(listener) {
      assertActive();
      if (currentPluginInvocation()) throw new ActionError("actions.forbidden", "Personal settings subscriptions must be registered at startup", { text_key: "common.error.forbidden" });
      // A remote apply can roll back after writing its business row. Compare committed records once its transaction ends.
      const stamp = () => useRead((store, caller) => JSON.stringify(store.list(caller, owner.install_id)));
      let previous = stamp();
      const notify = AsyncLocalStorage.bind(() => {
        const current = stamp();
        if (current === previous) return;
        previous = current;
        return listener();
      });
      const leave = settingsListeners.add(home, { installId: owner.install_id, notify });
      const stop = () => {
        lifetime.removeEventListener("abort", stop);
        leave();
      };
      lifetime.addEventListener("abort", stop, { once: true });
      return stop;
    },
    snapshot: () => useRead((store, caller) => {
      const read = (source: typeof store, who: PersonSettingsCaller) => source.list(who, owner.install_id);
      const records = read(store, caller);
      const version = (rows: typeof records) => JSON.stringify(rows.map(row => [row.key, row.revision, row.updated_at, row.value]));
      const stamp = version(records);
      const ownBackground: PersonSettingsCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: manifest.plugin_uuid }, plugin_install_id: instance.install_id };
      // `useRead` enforces the live invocation's cancellation/revocation; the boolean stamp check itself reads as this instance's own background so cached-snapshot callers (e.g. an Agent generation) never reuse a stale `assert_authority_current` handle.
      return outlivesCall(platformClient({ records, current: () => useRead(source => version(read(source, ownBackground)) === stamp) }), lifetimeEnded);
    }),
    setMany: changes => useWrite((store, caller) => {
      const records = store.setMany(caller, owner, declarations, changes);
      if (records.length) personSettingsChanged(home, owner.install_id);
      return records;
    }),
    set: (key, value) => useWrite((store, caller) => {
      const record = store.set(caller, owner, declarations, key, value);
      personSettingsChanged(home, owner.install_id);
      return record;
    }),
    remove: key => useWrite((store, caller) => {
      const removed = store.remove(caller, owner.install_id, declarations, key);
      if (removed) personSettingsChanged(home, owner.install_id);
      return removed;
    }),
  });
}

/**
 * `services.due`: only a per-partition instance has it, for the entries it registers itself (its overview table's reminder times are the
 * platform's, never registered here). Through the Host's running services when there are some, so the timer is armed at once; else straight
 * to the registry, armed when the Host next starts.
 */
const WATCH_QUIET_MS = 2 * 60_000, WATCH_MOST_MS = 30 * 60_000;
export function pluginDueFor(home: string | undefined, scope: PartitionPluginScope | undefined, manifest: PluginManifest, instance: Instance & Pick<PluginStartContext, "requireGrant">, assertActive: () => void): PluginDueClient | undefined {
  if (!scope || home === undefined) return undefined;
  const matchesScope = scope.plugin_id === manifest.plugin_uuid && scope.install_id === instance.install_id;
  if (!matchesScope) {
    if (!manifest.databases?.partition) return undefined;
    throw new ActionError("actions.forbidden", "Due registration requires the owning plugin instance", { text_key: "common.error.forbidden" });
  }
  const owner: DueEntryOwner = { install_id: scope.install_id, plugin_id: scope.plugin_id, partition_id: scope.partition_id };
  const withRegistry = <T>(run: (registry: ReturnType<typeof openDueRegistry>) => T): T => {
    const registry = openDueRegistry(home);
    try { return run(registry); } finally { registry.close(); }
  };
  const entry = (record: Pick<DueEntryRecord, "entry_key" | "due_at" | "held_until">): PluginDueEntry => ({ entry_key: record.entry_key, due_at: record.due_at, ...(record.held_until ? { held_until: record.held_until } : {}) });
  const read = (page: (registry: DueRegistry, reader: string) => Page<DueEntryRecord>): Page<PluginDueEntry> => {
    assertActive();
    assertPluginReadCurrent(instance);
    return withRegistry(registry => {
      const invocation = currentPluginInvocation();
      const found = page(registry, invocation ? pageCaller(invocation.caller) : instance.install_id);
      return { ...found, items: found.items.map(entry) };
    });
  };
  return Object.freeze<PluginDueClient>({
    register(input) {
      assertActive();
      assertPluginActionCurrent(instance);
      const record = entry(registerPartitionDue(home, owner, input));
      ownReminderMoved(home, owner, record.entry_key, record.due_at);
      return record;
    },
    repeat(entryKey, timing) {
      assertActive();
      assertPluginActionCurrent(instance);
      const record = repeatPartitionDue(home, owner, entryKey, timing);
      return record && entry(record);
    },
    watch(entryKey, watch) {
      assertActive();
      assertPluginActionCurrent(instance);
      const { quiet_ms = WATCH_QUIET_MS, most_ms = Math.max(WATCH_MOST_MS, quiet_ms) } = watch;
      if ("thing" in watch) for (const permission of [PLUGIN_CONNECTIONS_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION]) instance.requireGrant(permission);
      const { subject, under_way } = "thing" in watch ? { subject: serviceWatchSubject(home, manifest, watch.thing), under_way: undefined } : watch;
      // What a service tells of is heard only as a `thing`, with an account of the plugin's own: by another name it would be somebody else's.
      if (!("thing" in watch) && subject.plugin_uuid !== manifest.plugin_uuid && (subject.id.startsWith(SERVICE_WATCH) || serviceKinds(home).some(one => one.plugin_uuid === subject.plugin_uuid && one.kind === subject.kind))) throw new ActionError("actions.input_invalid", "A thing of an outside service is watched as a thing", { text_key: "common.error.invalid" });
      // Asked again before what changed is handed over (`deliverDue`).
      if (subject.plugin_uuid !== manifest.plugin_uuid) instance.requireGrant(ACTIONS_DELEGATE_PERMISSION);
      watchPartitionDue(home, owner, entryKey, { subject: { plugin_uuid: subject.plugin_uuid, kind: subject.kind, id: subject.id }, quiet_ms, most_ms, ...(under_way === true ? { under_way } : {}), ...("thing" in watch ? { asked: true as const } : {}) });
    },
    cancel(entryKey) {
      assertActive();
      assertPluginActionCurrent(instance);
      const services = runningPartitionPlatformServices(home);
      const removed = services ? services.cancelDue(owner, entryKey) : withRegistry(registry => registry.cancel(owner, entryKey));
      ownReminderMoved(home, owner, entryKey);
      return removed;
    },
    list(request) {
      return read((registry, reader) => registry.entries({ ...request, partition_id: owner.partition_id, install_id: owner.install_id, source: "plugin" }, reader));
    },
    missed(request) {
      return read((registry, reader) => registry.expired({ ...request, partition_id: owner.partition_id, install_id: owner.install_id, source: "plugin" }, reader));
    },
  });
}

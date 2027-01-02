import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  applySqliteBaseline, bindDatabaseSpace, createLibraryPool, ensureStorageSpace, isPathInsideRoot,
  LocalSqliteJournal, namesTable, nativeSqliteOwnerBoundary, onHeldHomeSqliteReleased, openPartitionLibrary,
  sqliteBaselineTriggers,
  type FixedVersionsDatabase, type LibraryLease, type LibraryPool, type LibraryTransactionHooks,
  type PartitionLibrary, type SqliteDatabase,
} from "@molis-ai/molis-work-storage";
import { isPlatformTable, pluginSyncLibraryManifest, pluginSyncBusinessRecord, platformTriggersOf, pluginSyncDatabaseDeclaration, pluginSyncTriggers, bindPluginSyncProject } from './plugin-sync-database.js';
import { pluginSyncForVerifiedLibrary } from './plugin-fixed-versions.js';
import type { ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import type {
  PluginDatabase, PluginDatabaseDeclaration, PluginManifest, RowMove,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { decisionOwnerMatches, projectApprovalRules, projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { assertPluginReadCurrent, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { pluginDatabaseClient } from "./plugin-database-client.js";
import { projectJournalBinding } from "./plugin-database-client.js";
import { pluginRequests } from "./plugin-requests.js";
import { readPluginApprovalOutcomeRecord } from "./project-replication-content.js";
import { recordConsumedDecision } from "@molis-ai/molis-work-service-permissions";
import { persistProjectReview, prepareProjectReview } from "./project-review-commands.js";
import type { PartitionPluginScope } from "./partition-plugin-scope.js";
import { overviewWriteJoiner, partitionOverviewLibraries } from "./partition-platform-services.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { dropHomeTablesWhere, existingHomeTable, homeSlot, homeTable, homeTablesKey } from "@molis-ai/molis-work-host-base";
import { movedKeys, movedOperation, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";

/** How long a pooled partition library with no active lease stays open before closing; `releaseHeldHomeSqlite` closes it immediately. */
const PARTITION_LIBRARY_IDLE_MS = 30_000;

interface PoolEntryMeta {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  space: string;
  dataVersion: number;
  schemaVersion: number;
  activeLeases: number;
  closeOnZero: boolean;
  readonly schemas: Set<string>;
}

/** A Home's pooled partition libraries, the files they hold and what was seen of each, gone with the Home's held stores. */
interface PartitionPools {
  readonly pool: LibraryPool<string, PartitionLibrary>;
  readonly files: Set<string>;
  readonly metas: Map<string, PoolEntryMeta>;
}
const partitionPools = homeSlot<PartitionPools>("partition-library-pools", home => ({
  pool: createLibraryPool<string, PartitionLibrary>({ homeDirectory: homeTablesKey(home), idleMs: PARTITION_LIBRARY_IDLE_MS }),
  files: new Set(), metas: new Map(),
}), { release: ({ pool }) => pool.dispose() });
const poolEntryMeta = new WeakMap<PartitionLibrary, PoolEntryMeta>();

function spaceFileStamp(home: string): string {
  const stat = statSync(join(home, "storage-space.json"), { throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "absent";
}

function sqliteVersions(db: PartitionLibrary["writer"]): { dataVersion: number; schemaVersion: number } {
  return {
    dataVersion: Number((db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version),
    schemaVersion: Number((db.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version),
  };
}

function captureEntryMeta(home: string, file: string, library: PartitionLibrary, schema: string): PoolEntryMeta {
  const stat = statSync(file);
  return {
    dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    space: spaceFileStamp(home),
    ...sqliteVersions(library.writer),
    activeLeases: 0,
    closeOnZero: false,
    schemas: new Set([schema]),
  };
}

function refreshEntryMeta(home: string, file: string, library: PartitionLibrary, meta: PoolEntryMeta): void {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat || stat.dev !== meta.dev || stat.ino !== meta.ino) return;
  meta.size = stat.size;
  meta.mtimeMs = stat.mtimeMs;
  meta.ctimeMs = stat.ctimeMs;
  meta.space = spaceFileStamp(home);
  const versions = sqliteVersions(library.writer);
  meta.dataVersion = versions.dataVersion;
  meta.schemaVersion = versions.schemaVersion;
}

function isIdleEntryFresh(home: string, file: string, library: PartitionLibrary, meta: PoolEntryMeta): boolean {
  if (!library.writer.isOpen || !library.reader.isOpen) return false;
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat || stat.dev !== meta.dev || stat.ino !== meta.ino
    || stat.size !== meta.size || stat.mtimeMs !== meta.mtimeMs || stat.ctimeMs !== meta.ctimeMs) return false;
  if (spaceFileStamp(home) !== meta.space) return false;
  try {
    const versions = sqliteVersions(library.writer);
    return versions.dataVersion === meta.dataVersion && versions.schemaVersion === meta.schemaVersion;
  } catch {
    return false;
  }
}

onHeldHomeSqliteReleased(covers => dropHomeTablesWhere(partitionPools, covers));

function canonicalDirectory(directory: string): string {
  const resolved = resolve(directory);
  try { return realpathSync(resolved); }
  catch {
    const parent = dirname(resolved);
    return parent === resolved ? resolved : join(canonicalDirectory(parent), basename(resolved));
  }
}

/**
 * Evict pooled partition plugin libraries under `partitionDirectory` for `home`, without disturbing
 * other partitions in the same Home.
 * - `force: true` (default, used before staging/deleting a project directory): closes immediately.
 * - `force: false` (used on `releasePartition`): closes idle entries immediately and marks active
 *   leases (e.g. concurrent `passivePartitionSync`) to close as soon as their lease count hits 0.
 */
export function closePartitionLibraries(home: string, partitionDirectory: string, options?: { readonly force?: boolean }): void {
  const pools = existingHomeTable(home, partitionPools);
  if (!pools || pools.files.size === 0) return;
  const { pool, files, metas } = pools;
  const force = options?.force !== false;
  const realTarget = canonicalDirectory(partitionDirectory);
  for (const file of [...files]) {
    if (!isPathInsideRoot(realTarget, file) && !isPathInsideRoot(partitionDirectory, file)) continue;
    const meta = metas.get(file);
    if (!force && meta && meta.activeLeases > 0) {
      meta.closeOnZero = true;
      continue;
    }
    files.delete(file);
    metas.delete(file);
    pool.close(file);
  }
}

/** Close every pooled library for `pluginUuid` across all partitions of `home` before unlinking its files. */
export function closePluginLibraries(home: string, pluginUuid: string): void {
  const pools = existingHomeTable(home, partitionPools);
  if (!pools || pools.files.size === 0) return;
  const { pool, files, metas } = pools;
  const targetName = `${pluginUuid}.db`;
  for (const file of [...files]) {
    if (basename(file) !== targetName) continue;
    files.delete(file);
    metas.delete(file);
    pool.close(file);
  }
}

function assertOwnPartitionTarget(scope: PartitionPluginScope, realHome: string | null, file: string): void {
  scope.assertOwnPath(dirname(file));
  scope.assertOwnPath(file);
  if (realHome !== null && !isPathInsideRoot(realHome, scope.root)) {
    throw new ActionError("actions.forbidden", "Plugin database is outside its directory", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      throw new ActionError("actions.forbidden", "Plugin database file is a symbolic link", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
  }
}

function openScopedPartitionLibrary(realHome: string | null, scope: PartitionPluginScope, file: string, declaration: PluginDatabaseDeclaration): PartitionLibrary {
  assertOwnPartitionTarget(scope, realHome, file);
  // C-09: always verify the partition directory exists on disk even when an active lease is still held in the pool.
  if (!statSync(scope.root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "Cannot open a database for a missing partition", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const openDirect = () => openPartitionLibrary({
    homeDirectory: realHome,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, file, declaration),
  });
  if (realHome === null) return openDirect();
  const { pool, files: trackedFiles, metas } = homeTable(realHome, partitionPools), trackedMetas = metas;
  const acquire = (): { lease: LibraryLease<PartitionLibrary>; fresh: boolean } => {
    let fresh = false;
    const lease = pool.acquire(file, () => {
      fresh = true;
      const library = openDirect();
      try {
        const captured = captureEntryMeta(realHome, file, library, declaration.schema);
        poolEntryMeta.set(library, captured);
        metas.set(file, captured);
        return library;
      } catch (error) {
        try { library.close(); } catch { /* already closed */ }
        throw error;
      }
    });
    trackedFiles.add(file);
    return { lease, fresh };
  };
  let { lease, fresh } = acquire();
  let meta = poolEntryMeta.get(lease.connection);
  if (!fresh) {
    const dead = !lease.connection.writer.isOpen || !lease.connection.reader.isOpen || meta === undefined;
    const fileStat = statSync(file, { throwIfNoEntry: false });
    const replaced = meta !== undefined && (!fileStat || fileStat.dev !== meta.dev || fileStat.ino !== meta.ino);
    const staleWhileIdle = !dead && meta !== undefined && meta.activeLeases === 0 && !isIdleEntryFresh(realHome, file, lease.connection, meta);
    if (dead || staleWhileIdle) {
      lease.release();
      trackedMetas.delete(file);
      pool.close(file);
      ({ lease } = acquire());
      meta = poolEntryMeta.get(lease.connection)!;
    } else if (replaced) {
      // C-09 / C-11: file on disk was unlinked or swapped while an earlier lease was still active;
      // do not hand out the stale inode and do not kill the earlier active lease—open directly with full verification.
      lease.release();
      return openDirect();
    } else if (meta !== undefined) {
      try {
        if (spaceFileStamp(realHome) !== meta.space || sqliteVersions(lease.connection.writer).dataVersion !== meta.dataVersion) {
          bindDatabaseSpace(lease.connection.writer, ensureStorageSpace(realHome));
        }
        if (!meta.schemas.has(declaration.schema)) {
          applySqliteBaseline(lease.connection.writer, file, declaration);
          meta.schemas.add(declaration.schema);
        }
        if (meta.activeLeases === 0) refreshEntryMeta(realHome, file, lease.connection, meta);
      } catch (error) {
        lease.release();
        throw error;
      }
    }
  }
  const heldMeta = meta!;
  heldMeta.activeLeases += 1;
  heldMeta.closeOnZero = false;
  const heldLease = lease;
  let released = false;
  return {
    writer: heldLease.connection.writer,
    reader: heldLease.connection.reader,
    close() {
      if (released) return;
      released = true;
      heldMeta.activeLeases -= 1;
      if (heldMeta.activeLeases === 0 && heldLease.connection.writer.isOpen) {
        try { refreshEntryMeta(realHome, file, heldLease.connection, heldMeta); } catch { /* Closed or unlinked. */ }
      }
      heldLease.release();
      if (heldMeta.activeLeases === 0 && heldMeta.closeOnZero) {
        const current = existingHomeTable(realHome, partitionPools);
        if (current?.metas.get(file) === heldMeta) {
          current.metas.delete(file);
          current.files.delete(file);
          current.pool.close(file);
        }
      }
    },
  };
}

/** A plugin library the Host opened, with the services it gives: the client every call goes through, its sync and its pins, if any. */
export interface OpenedPluginDatabase {
  client: PluginDatabase;
  sync?: ReturnType<typeof pluginSyncForVerifiedLibrary>;
  contextLedger?: { readonly reader: ContextLedgerDatabase; readonly writer: ContextLedgerDatabase };
  /** The connections `services.fixedVersions` keeps its record through, for a partition library of a plugin that produces 成果 (batch 111). */
  fixedVersions?: import("./plugin-fixed-versions.js").FixedVersionsConnections;
  /** Highest journal sequence written in this partition library's `events` table, or `0` when absent or closed. */
  journalCursor?(): number;
  close(): void;
}

/**
 * `services.database` of a plugin that declares a library in each partition (`databases.partition`, U2): its own partition's library,
 * `<partition root>/libraries/<plugin_uuid>.db`, and nothing else (S-partition-isolation). The partition comes from the scope the Host derived from
 * the call's trusted project, never from the plugin; its sync collections are bound to that partition. Its pins go through
 * `services.artifacts`, not through this library. `leftBy`: the version the person went back from, which ran on it before (`goneBackFrom`).
 */
export function openPartitionPluginDatabase(scope: PartitionPluginScope, home: string | null, manifest: PluginManifest, authorize: (permission: string) => void,
  instance: PluginInstance, borrow?: (path: string, open: () => PartitionLibrary) =>
    { db: PartitionLibrary; release(): void }, actorId = "", projectDb?: SqliteDatabase, leftBy?: PluginManifest): OpenedPluginDatabase {
  const business = manifest.databases?.partition;
  if (!business) throw new Error(`Plugin ${manifest.plugin_uuid} has no partition database declaration`);
  authorize("storage:private");
  const realHome = home === null ? null : homeTablesKey(home);
  const declaration = pluginSyncDatabaseDeclaration(manifest, business);
  const path = scope.libraryPath();
  scope.assertOwnPath(path);
  const open = () => openScopedPartitionLibrary(realHome, scope, path, declaration);
  const lease = borrow?.(path, open);
  const connections = lease ? { ...lease.db, close: lease.release } : open();
  // A write of a plugin with an overview table, whatever made it (a command, a due handler, its own background work), joins the overview
  // index: the library is marked before the write commits and read again right after, read-only and waking nothing, so a reminder time it
  // just wrote arms the timer. Its writes through the project's journal (`events`, `idempotency_records`) touch no overview row and do not.
  const overviewChanged = realHome !== null && manifest.overview_projection?.kinds.length ? overviewWriteJoiner(realHome, scope.partition_id, scope.install_id,
    () => partitionOverviewLibraries(realHome, [{ partition_id: scope.partition_id, plugins: [{ install_id: scope.install_id, manifest }] }])[0]) : undefined;
  const changed = overviewChanged ? (hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">) => {
    overviewChanged(hooks);
  } : undefined;
  return libraryServices({ home: realHome, declaration, business, writer: connections.writer, reader: connections.reader,
    partitionId: scope.partition_id, actorId, projectDb, manifest, leftBy, authorize, instance, close: connections.close,
    ...(changed ? { changed } : {}), committed: () => attentionChanged(scope.partition_id) });
}

function ledgerDatabaseAdapter(db: PartitionLibrary["reader"]): ContextLedgerDatabase {
  return {
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql) as ReturnType<ContextLedgerDatabase["prepare"]>,
    transaction: <T>(operation: () => T) => {
      const run = () => operation();
      return Object.assign(run, { immediate: run });
    },
  };
}

/**
 * The tables that a version's declared steps copy from (`databases.partition.moved`) are the version's before: once their rows are copied this one has no use for
 * them, and the person may have them emptied for good (S-plugin-earlier-version). So none of its statements gets to one but those of the copying itself
 * (`moveRows`): the one that asks which rows there are, and what runs in a transaction that has asked which of them a step copied already. A statement gets to a
 * table only by its name. One that does not name it is no use of it: SQLite itself looks there for what refers to a row that goes, or for the row a new one refers to.
 */
function earlierTables(steps: readonly RowMove[]) {
  const tables = new Set(steps.map(({ from }) => from.toLowerCase())), keys = new Set(steps.map(step => movedKeys(step).toLowerCase())), operations = new Set(steps.map(movedOperation));
  let copying = false;
  return {
    closed: !tables.size ? undefined : (table: string, sql: string) => !tables.has(table) || copying || keys.has(sql.toLowerCase()) || !namesTable(sql, table) ? undefined
      : new ActionError("actions.forbidden", `Table ${table} belongs to the version before: databases.partition.moved copies from it, and only moveRows reads it`, { text_key: "common.error.forbidden" }),
    asked: (operation: string) => { copying ||= operations.has(operation); },
    ended: () => { copying = false; },
  };
}

/** The tables that other versions of this plugin left beside those of the one that runs: whatever is neither its own nor the platform's. */
const leftTables = (db: PartitionLibrary["writer"], own: readonly string[]): string[] => {
  const names = new Set(own.map(name => name.toLowerCase()));
  return (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map(({ name }) => name).filter(name => !names.has(name.toLowerCase()) && !isPlatformTable(name));
};

function libraryServices(options: {
  home: string | null; declaration: PluginDatabaseDeclaration; business: PluginDatabaseDeclaration | undefined;
  writer: PartitionLibrary["writer"]; reader: PartitionLibrary["reader"];
  partitionId?: string; actorId?: string; projectDb?: SqliteDatabase; manifest: PluginManifest | undefined; leftBy?: PluginManifest | undefined;
  authorize: (permission: string) => void; instance: PluginInstance; close(): void;
  /** Told of every statement that changed rows, inside the transaction, with its hooks; never fails the write. */
  changed?(hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">): void;
  /** Told after a transaction that changed rows committed (WLN-27); never fails the write. */
  committed?(): void;
}): OpenedPluginDatabase {
  const { home, declaration, business, writer, reader, manifest, authorize, instance } = options;
  let closed = false;
  try {
    const triggers = manifest && business ? pluginSyncTriggers(writer as ReplicaDatabase, declaration, manifest, business.schema) : new Map<string, string>();
    if (manifest && business) bindPluginSyncProject(writer as ReplicaDatabase, pluginSyncLibraryManifest(manifest, business), options.partitionId);
    const record = manifest && business ? pluginSyncBusinessRecord(manifest, business) : undefined;
    const businessTriggers = business ? sqliteBaselineTriggers(business.schema) : new Map<string,string>();
    const earlier = earlierTables(manifest?.databases?.partition?.moved ?? []);
    const left = { tables: leftTables(writer, record?.objects ?? []), triggers: options.leftBy ? platformTriggersOf(options.leftBy) : new Map<string, string>() };
    const reads = record ? nativeSqliteOwnerBoundary(reader, new Set(record.objects), triggers, businessTriggers, earlier.closed, left) : undefined;
    const writes = record ? nativeSqliteOwnerBoundary(writer, new Set(record.objects), triggers, businessTriggers, earlier.closed, left) : undefined;
    const journal = manifest && options.partitionId !== undefined
      ? projectJournalBinding({ project_id: options.partitionId, actor_id: options.actorId ?? "", writer: new LocalSqliteJournal(writer), reader: new LocalSqliteJournal(reader) }, authorize, instance, manifest.plugin_uuid)
      : undefined;
    const contextLedger = manifest && options.partitionId !== undefined ? { reader: ledgerDatabaseAdapter(reader), writer: ledgerDatabaseAdapter(writer) } : undefined;
    const projectDb = options.projectDb;
    const partitionId = options.partitionId;
    const hasApprovalTables = Boolean(manifest && partitionId && projectDb && sqliteTableExists(projectDb, "project_approval_rules"));
    const rules = hasApprovalTables ? projectApprovalRules(projectDb!, partitionId!) : undefined;
    const decisions = hasApprovalTables ? projectReviewDecisions(projectDb!, partitionId!) : undefined;
    const ruleOwner = manifest ? ({ kind: "plugin", plugin_id: manifest.plugin_uuid } as const) : undefined;
    const checkRead = () => {
      if (closed) throw new ActionError("actions.plugin_unavailable", "Plugin database is closed", { text_key: "common.error.unavailable" });
      authorize("storage:private"); authorize(declaration.read_permission); assertPluginReadCurrent(instance);
    };
    const approvalRules = rules && ruleOwner ? Object.freeze({
      read(history = false) { checkRead(); return rules.read(history, ruleOwner); },
    }) : undefined;
    const approvalHistory = decisions && ruleOwner ? Object.freeze({
      read(id: string) {
        checkRead();
        if (pendingDecisionRecord && pendingDecisionRecord.decision_id === id && decisionOwnerMatches(pendingDecisionRecord, ruleOwner)) {
          return structuredClone(pendingDecisionRecord);
        }
        const entry = decisions.read(id, ruleOwner);
        return entry && decisionOwnerMatches(entry, ruleOwner) ? entry : null;
      },
    }) : undefined;
    const supportsDecisions = Boolean(hasApprovalTables && manifest && (
      (manifest.actions ?? []).some(entry => entry.action.requires_trusted_decision === true)
      || (manifest.sync?.collections ?? []).some(collection => Boolean(collection.approval_outcomes?.length))
    ));
    let pendingDecisionRecord: ProjectTrustedDecision | undefined;
    const client = pluginDatabaseClient({ reader, writer, inTransaction: () => writer.isTransaction, ...(partitionId ? { projectId: partitionId } : {}),
      ...(options.changed ? { changed: options.changed } : {}),
      ...(options.committed ? { committed: options.committed } : {}),
      ...(approvalRules ? { approvalRules } : {}),
      ...(approvalHistory ? { approvalHistory } : {}),
      ...(supportsDecisions && projectDb && manifest ? {
        joinProjectDecision: (decision, check) => {
          const prepared = prepareProjectReview(projectDb, decision, check);
          recordConsumedDecision(writer, prepared);
          pendingDecisionRecord = prepared;
          return prepared;
        },
        freezeProjectOutcome: outcome => {
          const finalized = readPluginApprovalOutcomeRecord(writer as unknown as { prepare(sql: string): { all(...params: string[]): unknown[] } }, manifest, outcome);
          pendingDecisionRecord = finalized;
          return finalized;
        },
        commitProjectOutcome: outcome => {
          persistProjectReview(projectDb, outcome);
        },
      } : {}),
      transactionEnded: () => { pendingDecisionRecord = undefined; earlier.ended(); },
      ...(reads && writes ? {perform: <T>(connection: typeof writer, sql: string, parameters: readonly import("@molis-ai/molis-work-contracts/platform/plugin").PluginSqlValue[], mode: 'read' | 'write', run: () => T) => (connection === reader ? reads : writes)(sql, parameters, mode, run)} : {}),
    }, declaration, authorize, instance, () => closed,
      pluginRequests({ project_id: options.partitionId ?? "", owner: manifest?.plugin_uuid ?? "", writer: new LocalSqliteJournal(writer), reader: new LocalSqliteJournal(reader), asked: earlier.asked }), journal);
    const assertActive = () => { if (closed) throw new Error('PLUGIN_LIBRARY_CLOSED'); authorize('storage:private'); };
    const sync = home !== null && manifest && business && writes ? pluginSyncForVerifiedLibrary({home, manifest, declaration: business, db: writer, client, databasePath: writer.location() ?? undefined,
      ...(options.partitionId === undefined ? {} : { projectId: options.partitionId }),
      ...(projectDb ? { approvalDb: projectDb as unknown as ReplicaDatabase } : {}),
      inTransaction: () => writer.isTransaction, assertActive, authorize, guard: () => {}, perform: writes}) : undefined;
    const journalCursor = journal && options.partitionId !== undefined
      ? () => {
        if (closed) return 0;
        try { return new LocalSqliteJournal(reader).eventCursor(options.partitionId!); } catch { return 0; }
      }
      : undefined;
    const fixedVersions = manifest && options.partitionId !== undefined && (manifest.artifacts?.produces?.length ?? 0) > 0
      ? { reader: reader as unknown as FixedVersionsDatabase, writer: writer as unknown as FixedVersionsDatabase } : undefined;
    return { client, ...(sync ? {sync} : {}), ...(contextLedger ? { contextLedger } : {}), ...(fixedVersions ? { fixedVersions } : {}),
      ...(journalCursor ? { journalCursor } : {}),
      close() { if (!closed) { closed = true; options.close(); } },
    };
  } catch (error) { options.close(); throw error; }
}

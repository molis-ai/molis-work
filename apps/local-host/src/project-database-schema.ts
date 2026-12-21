import fs, { existsSync, lstatSync, realpathSync } from "node:fs";
import pathUtil, { dirname, join, relative } from "node:path";
import { ACCEPTANCE_SCHEMA_SQL } from "@molis-ai/molis-work-module-acceptance";
import { artifactReplicationJournalSql, ARTIFACTS_SCHEMA_SQL, processItemReplicationJournalSql } from "@molis-ai/molis-work-module-artifacts";
import { attentionContentReplicationDefinition, ATTENTION_SCHEMA_SQL } from "@molis-ai/molis-work-module-attention-resumption";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import {
  listProjectDatabasePaths, partitionDatabasePath, partitionOfDatabasePath,
  PROJECT_GUIDANCE_SCHEMA_SQL, PROJECT_ROOT_SCHEMA_SQL, SINGLE_PROJECT_ROOT_SQL,
} from "@molis-ai/molis-work-module-projects";
import { shareReplicaTriggerDefinitions } from "@molis-ai/molis-work-module-sync-replication";
import {
  PLUGIN_EVENTS_SCHEMA_SQL, PLUGIN_NOTIFICATIONS_SCHEMA_SQL,
  PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_WIRING_SCHEMA_SQL,
} from "@molis-ai/molis-work-plugin-runtime";
import type { SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import { PROJECT_APPROVALS_SCHEMA_SQL } from "@molis-ai/molis-work-service-permissions";
import {
  HOME_LAYOUT_JOURNAL, homeLayoutJournal, HOME_LAYOUTS_SCHEMA_SQL,
  SURFACE_CONFIG_JOURNAL, surfaceConfigJournal, SURFACE_CORRECTIONS_SCHEMA_SQL,
} from "@molis-ai/molis-work-service-surfaces";
import {
  applySqliteBaseline, assertSqliteBaselineTriggers, bindDatabaseSpace, catalogOwner, catalogSchemaVersion,
  ensureStorageSpace, entryAt, LOCAL_JOURNAL_SCHEMA_SQL, LocalSqliteStorage, readDatabaseSpace, readSqliteStore,
  snapshotFileStat, sqliteBaselineTriggers, STORAGE_SPACE_SCHEMA_SQL, storageErrors,
  type SqliteBaseline, type SqliteDatabase, type StorageOwner, type StorageSpace,
} from "@molis-ai/molis-work-storage";
import {
  personalConfigJournal, replicaMarkSql, replicaSchemaSql,
  type ReplicaDatabase, type ReplicaInputValue, type ReplicaOutputValue,
} from "@molis-ai/molis-work-sync-journal";
import { catalogErrors } from "./catalog-lookup.js";
import { assertCatalogOwner, CATALOG_BASELINE } from "./catalog-schema.js";
import { MATERIAL_RECENT_USES_SCHEMA_SQL } from "./material-origins.js";
import type { PluginDatabaseConnection } from "./plugin-database-client.js";
import { publishingLibrarySql } from "./publishing-replica.js";

const RUNTIME_SELECTION_COLUMNS = "project_id TEXT PRIMARY KEY, runtime_id TEXT";
const REVISION_COLUMN = "revision INTEGER NOT NULL DEFAULT 0";
export const RUNTIME_RECEIPTS_SCHEMA_SQL = `
  CREATE TABLE project_runtime_setting_receipts (
    project_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
    request_json TEXT NOT NULL, result_json TEXT NOT NULL,
    PRIMARY KEY (project_id, actor_id, request_id)
  );
`;

/** A project with no explicit pick inherits the Home runtime. Reading never creates a selection row. */
export const PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL = `
  CREATE TABLE project_runtime_settings (${RUNTIME_SELECTION_COLUMNS}, ${REVISION_COLUMN});
  ${RUNTIME_RECEIPTS_SCHEMA_SQL}
`;

export class ProjectRuntimeSettings {
  constructor(private readonly db: SqliteDatabase) {}

  selection(projectId: string) {
    return this.db.prepare<[string], { runtime_id: string | null; revision: number }>(
      "SELECT runtime_id, revision FROM project_runtime_settings WHERE project_id = ?",
    ).get(projectId);
  }

  read(projectId: string): string | null {
    return this.selection(projectId)?.runtime_id ?? null;
  }

  receipt(projectId: string, actor: string, requestId: string): SettingsWriteReceipt | undefined {
    const found = this.db.prepare<[string, string, string], { request_json: string; result_json: string }>(
      "SELECT request_json, result_json FROM project_runtime_setting_receipts WHERE project_id = ? AND actor_id = ? AND request_id = ?",
    ).get(projectId, actor, requestId);
    return found && { request: JSON.parse(found.request_json), result: JSON.parse(found.result_json) };
  }

  saveReceipt(projectId: string, actor: string, requestId: string, receipt: SettingsWriteReceipt): void {
    this.db.prepare("INSERT INTO project_runtime_setting_receipts (project_id, actor_id, request_id, request_json, result_json) VALUES (?, ?, ?, ?, ?)")
      .run(projectId, actor, requestId, JSON.stringify(receipt.request), JSON.stringify(receipt.result));
  }

  select(projectId: string, runtimeId: string | null): string | null {
    this.db.prepare(`INSERT INTO project_runtime_settings (project_id, runtime_id, revision) VALUES (?, ?, 1)
      ON CONFLICT (project_id) DO UPDATE SET runtime_id = excluded.runtime_id, revision = revision + 1`).run(projectId, runtimeId);
    return runtimeId;
  }
}

const replicationJournal = (namespace: string) => replicaSchemaSql(namespace)
  + `\nINSERT OR IGNORE INTO ${namespace}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));`;
const replicationMark = (namespace: string) => (key: string) => replicaMarkSql(key).replace(/\breplica_/gu, namespace + "_replica_");

const PROCESS_ITEMS_TRIGGERS_SQL = processItemReplicationJournalSql(replicationMark("process_items"));

/** Platform owners form the current project baseline, before any mutation. */
export const PROJECT_REPLICATION_SCHEMA_SQL = [
  replicationJournal("artifacts"), replicationJournal("process_items"),
  artifactReplicationJournalSql(replicationMark("artifacts")),
  PROCESS_ITEMS_TRIGGERS_SQL,
].join("\n");

/**
 * A project's database (`projects/<id>/molis-work.db`) as one current schema (repository-anti-corruption §4.1): every
 * platform and Module owner that keeps tables there hands over its creation statements, and the host creates them all at
 * once with the version. The Host upgrade process runs the declared steps before the normal owner opens the database. Owners that also create
 * their tables when they open use `IF NOT EXISTS`, a no-op here; the context ledger only checks that its table is there. Changing any of
 * them means a new version.
 *
 * No plugin's table is here (113-4): every stateful plugin owns its own isolated WAL library under `<partition>/libraries/<plugin_uuid>.db`
 * (`databases.partition`). The project's root row comes first; every platform project table points its foreign key at it.
 * Platform project approvals (`horizontal/permissions`), project guidance (`modules/projects`), acceptance (`modules/acceptance`),
 * artifacts (`modules/artifacts`), and attention handling (`attention_dispositions`) live in this baseline.
 */
const surfaceTracking = surfaceConfigJournal(SINGLE_PROJECT_ROOT_SQL);
const SURFACE_CONFIG_TRACKING = personalConfigJournal(SURFACE_CONFIG_JOURNAL, surfaceTracking.table, surfaceTracking.key, surfaceTracking.eligible);
/** The person's home layout goes on the same personal-configuration channel, only between the person's own devices. */
const homeLayoutTracking = homeLayoutJournal(SINGLE_PROJECT_ROOT_SQL);
const HOME_LAYOUT_TRACKING = personalConfigJournal(HOME_LAYOUT_JOURNAL, homeLayoutTracking.table, homeLayoutTracking.key, homeLayoutTracking.eligible);

/**
 * The journal of the person's waiting list ("等你", `system.attention`, 44B): one key per project, `[project, 'project_attention', project]`,
 * marked by every change to the attention tables. It is the platform's, so it is here whichever plugin shows the list; until 44B it was
 * the Inbox plugin's sync section and went with Inbox.
 */
export const ATTENTION_SYNC_JOURNAL = "attention";
const attentionKey = (row: string) => `json_array(${row}.project_id,'project_attention',${row}.project_id)`;
const attentionTables = attentionContentReplicationDefinition().tables.map(table => table.name);
const ATTENTION_SYNC_TRACKING_SQL = replicaSchemaSql(ATTENTION_SYNC_JOURNAL)
  + `\nINSERT OR IGNORE INTO ${ATTENTION_SYNC_JOURNAL}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));\n`
  + attentionTables.flatMap(table => (["INSERT", "UPDATE", "DELETE"] as const).map(change =>
    `CREATE TRIGGER IF NOT EXISTS ${ATTENTION_SYNC_JOURNAL}_${table}_${change.toLowerCase()} AFTER ${change} ON ${table} BEGIN ${replicaMarkSql(attentionKey(change === "DELETE" ? "OLD" : "NEW"), undefined, ATTENTION_SYNC_JOURNAL)} END;`)).join("\n");

const PROJECT_DATABASE_SCHEMA = [
  STORAGE_SPACE_SCHEMA_SQL,
  PROJECT_ROOT_SCHEMA_SQL,
  ARTIFACTS_SCHEMA_SQL,
  LOCAL_JOURNAL_SCHEMA_SQL,
  CONTEXT_LEDGER_SCHEMA,
  ATTENTION_SCHEMA_SQL,
  ATTENTION_SYNC_TRACKING_SQL,
  PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL,
  PLUGIN_EVENTS_SCHEMA_SQL,
  PLUGIN_NOTIFICATIONS_SCHEMA_SQL,
  PLUGIN_WIRING_SCHEMA_SQL,
  MATERIAL_RECENT_USES_SCHEMA_SQL,
  PROJECT_REPLICATION_SCHEMA_SQL,
  SURFACE_CORRECTIONS_SCHEMA_SQL,
  SURFACE_CONFIG_TRACKING.schema,
  HOME_LAYOUTS_SCHEMA_SQL,
  HOME_LAYOUT_TRACKING.schema,
  PROJECT_APPROVALS_SCHEMA_SQL,
  PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL,
  PROJECT_GUIDANCE_SCHEMA_SQL,
  ACCEPTANCE_SCHEMA_SQL,
  publishingLibrarySql(SINGLE_PROJECT_ROOT_SQL.id),
].join("\n");

export const PROJECT_DATABASE_BASELINE: SqliteBaseline = {
  version: 1,
  schema: PROJECT_DATABASE_SCHEMA,
};

let expectedTriggers: ReadonlyMap<string, string> | undefined;
/** Current platform triggers are checked read-only. Missing or changed triggers never cause an in-place schema repair. */
export function projectReplicationTriggers(db: PluginDatabaseConnection): ReadonlyMap<string, string> {
  expectedTriggers ??= sqliteBaselineTriggers(PROJECT_DATABASE_BASELINE.schema);
  assertSqliteBaselineTriggers(db, expectedTriggers);
  return expectedTriggers;
}

/**
 * One local connection at the project database baseline, running in WAL + synchronous=NORMAL.
 * Recovery (`existingOnly`) opens an existing library without rewriting baseline tables.
 */
export class LocalProjectDatabase extends LocalSqliteStorage {
  readonly replicationDatabase: ReplicaDatabase;

  constructor(path: string, options: { existingOnly?: boolean; homeStorage?: { home: string; owner: StorageOwner } } = {}) {
    const home = managedProjectHome(path);
    const partition = home ? partitionOfDatabasePath(path) : undefined;
    const candidateHome = home && partition ? fs.realpathSync(home) : undefined;
    if (candidateHome && partition) path = partitionDatabasePath(candidateHome, partition.partitionId);
    super(inspectDatabase(path, options.existingOnly ?? false, home), { fileMustExist: options.existingOnly });
    this.replicationDatabase = { exec: sql => this.db.exec(sql), prepare: sql => this.db.prepare<ReplicaInputValue[], Record<string, ReplicaOutputValue>>(sql) };
    shareReplicaTriggerDefinitions(this.db, this.replicationDatabase);
    try {
      if (!options.existingOnly) applySqliteBaseline(this.db, path, PROJECT_DATABASE_BASELINE);
      projectReplicationTriggers(this.db);
      if (home) bindDatabaseSpace(this.db, ensureStorageSpace(home));
    } catch (error) { this.close(); throw error; }
  }
}

function managedProjectHome(path: string): string | undefined {
  const partition = partitionOfDatabasePath(pathUtil.resolve(path));
  // Standalone libraries never borrow the process default Home.
  return partition && fs.existsSync(pathUtil.join(partition.homeDirectory, "storage-space.json")) ? partition.homeDirectory : undefined;
}

/** Reject foreign space binding or incompatible existing schema before a writable connection opens the database. */
function inspectDatabase(path: string, existingOnly: boolean, home?: string): string {
  if (!existingOnly && !existsSync(path)) return path;
  const inspection = new LocalSqliteStorage(path, { readonly: true });
  try {
    // Reject an existing foreign binding before the writable connection can touch WAL or schema.
    if (home && readDatabaseSpace(inspection.db)) bindDatabaseSpace(inspection.db, ensureStorageSpace(home));
    const { user_version: version } = inspection.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (existingOnly && version !== PROJECT_DATABASE_BASELINE.version) throw catalogErrors.project_recovery_unsupported_schema("Unsupported project recovery schema", { key: "common.error.invalid" });
    if (version === PROJECT_DATABASE_BASELINE.version) projectReplicationTriggers(inspection.db);
    return path;
  } catch (error) {
    // A hot rollback journal left by an interrupted crash cannot be replayed on a read-only handle (`SQLITE_READONLY_RECOVERY`, 776);
    // allow the writable connection to replay the journal, after which `bindDatabaseSpace` enforces `C-11` space ownership.
    if (!existingOnly && (error as { errcode?: unknown }).errcode === 776 && existsSync(`${path}-journal`)) return path;
    throw error;
  } finally { inspection.close(); }
}

const CATALOG_RELATIVE_PATH = join("projects", "catalog.db");

function assertPlainDatabaseFiles(file: string): void {
  const dir = dirname(file);
  const dirStat = lstatSync(dir, { throwIfNoEntry: false });
  if (!dirStat) return;
  if (!dirStat.isDirectory() || realpathSync(dir) !== dir) {
    throw storageErrors.space_ownership_mismatch("Database directory points outside storage", { key: "common.error.forbidden" }, { path: dir });
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const candidate = file + suffix;
    if (lstatSync(candidate, { throwIfNoEntry: false })) snapshotFileStat(candidate);
  }
}

/**
 * Every project's library, recycled ones too, since they can come back: `listProjects` leaves those out. Read only, and without leaving side
 * files on a closed catalog, because this also runs before anything opens the catalog to write. Nothing here reads a path from the catalog:
 * each is worked out from the project's id.
 */
export function projectDatabases(home: string, space?: StorageSpace): readonly string[] {
  const file = join(home, CATALOG_RELATIVE_PATH);
  if (!entryAt(file)) return [];
  assertPlainDatabaseFiles(file);
  const paths = readSqliteStore(file, db => {
    const found = catalogSchemaVersion(db);
    if (found !== CATALOG_BASELINE.version) {
      throw storageErrors.schema_version_mismatch(
        "Catalog schema version mismatch", { key: "common.error.invalid" }, { path: CATALOG_RELATIVE_PATH, found: found ?? 0, expected: CATALOG_BASELINE.version },
      );
    }
    assertCatalogOwner(catalogOwner(db), file);
    if (space && JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(space)) {
      throw storageErrors.space_ownership_mismatch("Catalog belongs to another space", { key: "common.error.forbidden" }, { path: CATALOG_RELATIVE_PATH });
    }
    return listProjectDatabasePaths(db, join(home, "projects"));
  });
  for (const target of paths) assertPlainDatabaseFiles(target);
  return paths.map(target => relative(home, target));
}

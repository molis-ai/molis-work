import { basename, dirname, join } from "node:path";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import type { SyncLocalProtection } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { createProjectsSchema, createRuntimeContextBindingTables, createRuntimeContextSetupRequestTable, createRuntimeContextSuggestionRejectionTable, createTeamProjectTitleDraftSchema, installPartitionEnablementJournal, installProjectReplicationJournal, partitionEnablementOwner, projectPluginRequirements, projectReplicationOwner } from "@molis-ai/molis-work-module-projects";
import { borrowedReplicaDatabase } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictState } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace, inspectCatalogFile, LocalCatalogMetadata, LocalSqliteStorage, readDatabaseSpace, sqliteVersionRefusal, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { createSqliteReplica, hasReplicaBodies, initializeReplica, namespacedReplicaDatabase, replicaMarkSql, replicaSchemaSql, type ReplicaInputValue, type SqliteReplica } from "@molis-ai/molis-work-sync-journal";
import { CATALOG_OWNER, CATALOG_SCHEMA_VERSION, catalogErrors, isOwnedCatalogOwner } from "./catalog-lookup.js";
import { createModelProviderTables } from "@molis-ai/molis-work-service-models";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { createTerminalPanelTables } from "./terminal-launch.js";
import { syncOwnerConnection } from "./sync-owner-connections.js";

const catalogReplicaDatabase = (db: SqliteDatabase) => borrowedReplicaDatabase({
  get inTransaction() { return db.inTransaction; },
  get open() { return db.open; },
  exec: sql => db.exec(sql),
  prepare: sql => db.prepare<ReplicaInputValue[]>(sql),
});

export const partitionEnablementJournal = (db: SqliteDatabase) =>
  namespacedReplicaDatabase(catalogReplicaDatabase(db), "partition_enablement");

export const projectCatalogJournal = (db: SqliteDatabase) =>
  namespacedReplicaDatabase(catalogReplicaDatabase(db), "project_catalog");

/** Fresh catalog baseline only. Normal opens never create tables or restore missing journal state. */
export function createProjectCatalogReplicationSchema(db: SqliteDatabase, kind: StorageSpace["kind"]) {
  db.exec(replicaSchemaSql("project_catalog"));
  initializeReplica(projectCatalogJournal(db));
  if (kind === "team") {
    createTeamProjectTitleDraftSchema(db);
    db.exec("CREATE TABLE team_project_epochs (project TEXT PRIMARY KEY, epoch TEXT NOT NULL)");
  }
  installProjectReplicationJournal(db, (key, condition) => replicaMarkSql(key, kind !== "local" ? `(${condition}) AND ${key}<>'${PERSONAL_SPACE_PROJECT_ID.replaceAll("'", "''")}'` : "0=1", "project_catalog"), kind === "team");
  // The person's enablement list (V4) is its own kind: personal space included, since it never creates or admits a partition.
  db.exec(replicaSchemaSql("partition_enablement"));
  initializeReplica(partitionEnablementJournal(db));
  installPartitionEnablementJournal(db, key => replicaMarkSql(key, kind === "personal" ? "1=1" : "0=1", "partition_enablement"));
}

/** A new catalog: every owner's current tables on one local connection, at the catalog's version. */
export function initializeCatalog(storage: LocalSqliteStorage, kind: StorageSpace["kind"] = readDatabaseSpace(storage.db)?.kind ?? "local"): void {
  const db = storage.db;
  const metadata = new LocalCatalogMetadata(db);
  metadata.create();
  createContextLedgerSchema(db);
  createProjectsSchema(db);
  createProjectCatalogReplicationSchema(db, kind);
  createRuntimeContextBindingTables(db);
  createRuntimeContextSetupRequestTable(db);
  createRuntimeContextSuggestionRejectionTable(db);
  createTerminalPanelTables(db);
  createModelProviderTables(db);
  metadata.initialize(CATALOG_OWNER, CATALOG_SCHEMA_VERSION);
}

const catalogStatements = new Map<StorageSpace["kind"], string>();
let cachedRequiredTables: ReadonlySet<string> | undefined;

function catalogTables(db: SqliteDatabase): Set<string> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").all() as { name: string }[];
  return new Set(tables.map(({ name }) => name));
}

function requiredCatalogTables(): ReadonlySet<string> {
  if (cachedRequiredTables) return cachedRequiredTables;
  const reference = new LocalSqliteStorage(":memory:");
  try {
    initializeCatalog(reference, "local");
    cachedRequiredTables = catalogTables(reference.db);
    return cachedRequiredTables;
  } finally {
    reference.close();
  }
}

export function assertCatalogRequiredTables(storage: LocalSqliteStorage, databasePath: string): void {
  const actual = catalogTables(storage.db);
  const missing = [...requiredCatalogTables()].filter(name => !actual.has(name)).sort();
  if (missing.length === 0) return;
  const path = basename(dirname(databasePath)) === "projects" ? join("projects", basename(databasePath)) : basename(databasePath);
  throw catalogErrors.database_invalid(
    "Project catalog is missing required tables",
    { key: "common.error.invalid" }, { path, missing_tables: missing },
  );
}

/**
 * The catalog is built in code. The upgrade process also needs the schema as text. The
 * Cloud catalogs journal their projects. Only a personal catalog journals the person's partition enablement.
 */
function catalogSchemaStatements(kind: StorageSpace["kind"]): string {
  const known = catalogStatements.get(kind);
  if (known !== undefined) return known;
  const reference = new LocalSqliteStorage(":memory:");
  try {
    initializeCatalog(reference, kind);
    const objects = reference.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as Array<{ sql: string }>;
    const statements = objects.map(({ sql }) => `${sql};`).join("\n");
    catalogStatements.set(kind, statements);
    return statements;
  } finally { reference.close(); }
}

/** The catalog's one current schema. Its version is in `catalog_meta` (`catalogSchemaVersion`). */
export const CATALOG_BASELINE = { version: CATALOG_SCHEMA_VERSION, get schema() { return catalogSchemaStatements("local"); } };

export function assertOwnedCatalog(storage: LocalSqliteStorage, databasePath: string): void {
  assertCatalogOwner(new LocalCatalogMetadata(storage.db).owner(), databasePath);
}

export function assertCatalogOwner(owner: string | null, _databasePath: string): void {
  if (!isOwnedCatalogOwner(owner)) {
    throw catalogErrors.unknown_database("Unrecognized project catalog", { key: "common.error.invalid" });
  }
}

/** The catalog has one current schema: at another version it is refused, and nothing changes it (zero migration). */
export function assertCurrentCatalog(storage: LocalSqliteStorage, databasePath: string): void {
  assertCatalogVersion(new LocalCatalogMetadata(storage.db).version(), databasePath);
  assertCatalogRequiredTables(storage, databasePath);
}

function assertCatalogVersion(version: number, databasePath: string): void {
  const expected = CATALOG_BASELINE.version;
  if (version === expected) return;
  // A catalog of a Home is named by its place in it; any other file by its own name.
  const home = basename(dirname(databasePath)) === "projects" ? dirname(dirname(databasePath)) : undefined;
  throw sqliteVersionRefusal(databasePath, Number.isSafeInteger(version) && version > 0 ? version : 0, expected, home);
}

export function assertCatalogMetadata(metadata: { owner: string | null; version: number }, databasePath: string): void {
  assertCatalogOwner(metadata.owner, databasePath);
  assertCatalogVersion(metadata.version, databasePath);
}

/** Refuse old/foreign stores read-only before a writer can change journal_mode or create sidecars. */
export function preflightProjectCatalog(databasePath: string) {
  assertCatalogMetadata(inspectCatalogFile(databasePath), databasePath);
}

function openCatalogReplication(home: string, authorize: () => void) {
  authorize();
  const path = join(home, "projects", "catalog.db");
  preflightProjectCatalog(path);
  authorize();
  const store = new LocalSqliteStorage(path, { fileMustExist: true });
  try {
    const space = ensureStorageSpace(home), bound = readDatabaseSpace(store.db);
    if (space.kind === "local" || bound?.spaceId !== space.spaceId || bound.kind !== space.kind || bound.ownerUserId !== space.ownerUserId
      || bound.teamId !== space.teamId || bound.issuer !== space.issuer || bound.applicationId !== space.applicationId) {
      throw new Error("SPACE_OWNERSHIP_MISMATCH");
    }
    assertOwnedCatalog(store, path);
    assertCurrentCatalog(store, path);
    initializeReplica(projectCatalogJournal(store.db), false);
    if (space.kind === "personal") initializeReplica(partitionEnablementJournal(store.db), false);
    return { store, space, close: () => store.close() };
  } catch (error) { store.close(); throw error; }
}

const borrowCatalog = syncOwnerConnection<ReturnType<typeof openCatalogReplication>>();
type CatalogChanged = (id: string, before: readonly string[], after: readonly string[]) => void;

export function withProjectCatalogReplica<T>(
  home: string,
  authorize: () => void,
  protection: SyncLocalProtection,
  run: (replica: SqliteReplica) => T,
  authorizeLifecycle?: (key: string, recycled: boolean) => void,
  catalogChanged?: CatalogChanged,
): T {
  authorize();
  const { db: { store, space }, release } = borrowCatalog(home, () => openCatalogReplication(home, authorize), join(home, "projects", "catalog.db"));
  try {
    const owner = projectReplicationOwner(store.db, { spaceId: space.spaceId, authorize, authorizeLifecycle, excludedProjectIds: [PERSONAL_SPACE_PROJECT_ID], team: space.kind === "team", extrasDb: projectCatalogJournal(store.db) });
    const before = new Map<string, { value: string; members: readonly string[] }>();
    const apply = (key: string, value: unknown) => {
      if (space.kind === "team" && catalogChanged && !before.has(key)) {
        before.set(key, { value: JSON.stringify(owner.read(key)), members: owner.readTeamMembership(key) });
      }
      owner.apply(key, value);
    };
    const result = run(createSqliteReplica(projectCatalogJournal(store.db), { ...owner, apply, protection, conflictState: createSyncConflictState }));
    for (const [key, prior] of before) {
      if (prior.value !== JSON.stringify(owner.read(key))) catalogChanged?.(key, prior.members, owner.readTeamMembership(key));
    }
    return result;
  } finally { release(); }
}

function catalogJournalHasProtectedData(home: string, journalOf: (db: SqliteDatabase) => ReturnType<typeof projectCatalogJournal>): boolean {
  const path = join(home, "projects", "catalog.db");
  preflightProjectCatalog(path);
  const store = new LocalSqliteStorage(path, { readonly: true });
  try { return hasReplicaBodies(journalOf(store.db)); }
  finally { store.close(); }
}

export const projectCatalogHasProtectedData = (home: string): boolean => catalogJournalHasProtectedData(home, projectCatalogJournal);

/** The person's partition enablement list (V4) on the same catalog connection; the owner aligns `partition_plugins` in the same transaction. */
export function withPartitionEnablementReplica<T>(home: string, authorize: () => void, protection: SyncLocalProtection, actorId: string, run: (replica: SqliteReplica) => T): T {
  authorize();
  const { db: { store, space }, release } = borrowCatalog(home, () => openCatalogReplication(home, authorize), join(home, "projects", "catalog.db"));
  try {
    if (space.kind !== "personal" || space.ownerUserId !== actorId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    return run(createSqliteReplica(partitionEnablementJournal(store.db), { ...partitionEnablementOwner(store.db, { spaceId: space.spaceId, authorize, actorId, extrasDb: partitionEnablementJournal(store.db) }), protection, conflictState: createSyncConflictState }));
  } finally { release(); }
}

export const partitionEnablementHasProtectedData = (home: string): boolean => catalogJournalHasProtectedData(home, partitionEnablementJournal);

export { projectPluginRequirements };

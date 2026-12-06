import { basename, dirname, join } from "node:path";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { LocalCatalogMetadata, LocalSqliteStorage, sqliteVersionRefusal, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { createProjectsSchema } from "@molis-ai/molis-work-module-projects";
import { createRuntimeContextBindingTables, createRuntimeContextSetupRequestTable, createRuntimeContextSuggestionRejectionTable } from "@molis-ai/molis-work-module-private-work-context";
import { createModelProviderTables } from "./model-provider-store.js";
import { createPluginTerminalPanelTables } from "./plugin-terminal-panels.js";
import { CATALOG_OWNER, CATALOG_SCHEMA_VERSION, catalogErrors, isOwnedCatalogOwner } from "./project-catalog-contract.js";
import {createProjectCatalogReplicationSchema} from './project-catalog-replication-schema.js';
import {readDatabaseSpace} from '@molis-ai/molis-work-storage';

/** A new catalog: every owner's current tables on one local connection, at the catalog's version. */
export function initializeCatalog(storage: LocalSqliteStorage, personal = readDatabaseSpace(storage.db)?.kind === "personal"): void {
  const db = storage.db;
  const metadata = new LocalCatalogMetadata(db);
  metadata.create();
  createProjectsSchema(db);
  createProjectCatalogReplicationSchema(db, personal);
  createRuntimeContextBindingTables(db);
  createRuntimeContextSetupRequestTable(db);
  createRuntimeContextSuggestionRejectionTable(db);
  createPluginTerminalPanelTables(db);
  createModelProviderTables(db);
  metadata.initialize(CATALOG_OWNER, CATALOG_SCHEMA_VERSION);
}

const catalogStatements = new Map<boolean, string>();
let cachedRequiredTables: ReadonlySet<string> | undefined;

function catalogTables(db: SqliteDatabase): Set<string> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").all() as { name: string }[];
  return new Set(tables.map(({ name }) => name));
}

function requiredCatalogTables(): ReadonlySet<string> {
  if (cachedRequiredTables) return cachedRequiredTables;
  const reference = new LocalSqliteStorage(":memory:");
  try {
    createContextLedger(reference.db, { initializeSchema: true, authorize: () => false });
    initializeCatalog(reference, false);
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
    `项目目录数据库（${path}）缺少必需数据表：${missing.join(", ")}。已停止打开。请先备份原目录，再使用独立数据目录重新初始化。`,
    { path, missing_tables: missing },
  );
}
/**
 * The catalog is built in code. The upgrade process also needs the schema as text. The
 * personal space's catalog journals its projects
 * for sync, so its triggers differ from every other catalog's: each kind has its own text.
 */
function catalogSchemaStatements(personal: boolean): string {
  const known = catalogStatements.get(personal);
  if (known !== undefined) return known;
  const reference = new LocalSqliteStorage(":memory:");
  try {
    createContextLedger(reference.db, { initializeSchema: true, authorize: () => false });
    initializeCatalog(reference, personal);
    const objects = reference.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as Array<{ sql: string }>;
    const statements = objects.map(({ sql }) => `${sql};`).join("\n");
    catalogStatements.set(personal, statements);
    return statements;
  } finally { reference.close(); }
}

/** The catalog's one current schema. Its version is in `catalog_meta` (`catalogSchemaVersion`). */
export const CATALOG_BASELINE = { version: CATALOG_SCHEMA_VERSION, get schema() { return catalogSchemaStatements(false); } };

export function assertOwnedCatalog(storage: LocalSqliteStorage, databasePath: string): void {
  assertCatalogOwner(new LocalCatalogMetadata(storage.db).owner(),databasePath);
}
export function assertCatalogOwner(owner:string|null,databasePath:string):void {
  if (!isOwnedCatalogOwner(owner)) {
    throw catalogErrors.unknown_database(`不会复用未知项目目录数据库: ${databasePath}`);
  }
}

/** The catalog has one current schema: at another version it is refused, and nothing changes it (zero migration). */
export function assertCurrentCatalog(storage: LocalSqliteStorage, databasePath: string): void {
  assertCatalogVersion(new LocalCatalogMetadata(storage.db).version(),databasePath);
  assertCatalogRequiredTables(storage, databasePath);
}
function assertCatalogVersion(version:number,databasePath:string):void {
  const expected = CATALOG_BASELINE.version;
  if (version === expected) return;
  // A catalog of a Home is named by its place in it; any other file by its own name.
  const home = basename(dirname(databasePath)) === "projects" ? dirname(dirname(databasePath)) : undefined;
  throw sqliteVersionRefusal(databasePath, Number.isInteger(version) ? version : 0, expected, home);
}
export function assertCatalogMetadata(metadata:{owner:string|null;version:number},databasePath:string):void {
  assertCatalogOwner(metadata.owner,databasePath);assertCatalogVersion(metadata.version,databasePath);
}


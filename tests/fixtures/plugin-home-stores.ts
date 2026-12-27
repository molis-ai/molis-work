import { requestsOver } from "./plugin-requests.js";
import { mkdirSync } from "node:fs";
import { partitionPluginScope, PREINSTALLED_LIST, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host/testing";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { applySqliteBaseline, openPartitionLibrary, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { COGNIA_PLUGIN_ID, CogniaStore } from "@molis-ai/molis-work-plugin-cognia";
import { DATASET_PLUGIN_ID, DatasetStore } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_PLUGIN_ID, FormStore } from "@molis-ai/molis-work-plugin-form";
import { IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { JELLY_PLUGIN_ID, JellyStore } from "@molis-ai/molis-work-plugin-jelly";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LINGGUANG_PLUGIN_ID, LingguangStore } from "@molis-ai/molis-work-plugin-lingguang";
import { PAGES_PLUGIN_ID, PagesStore, type PagesSql } from "@molis-ai/molis-work-plugin-pages";
import { PPT_PLUGIN_ID, PptStore } from "@molis-ai/molis-work-plugin-ppt";
import { RISK_PLUGIN_ID } from "@molis-ai/molis-work-plugin-risk";
import { TODO_PLUGIN_ID, TodoStore } from "@molis-ai/molis-work-plugin-todo";
import { WORKFLOWS_PLUGIN_ID, WorkflowsStore } from "@molis-ai/molis-work-plugin-workflows";

// A plugin's library over a file of a Home, for tests that look at a store directly. The plugins do not open their own files (PG-023):
// a running plugin is given its library by the Runtime (`services.database`); only this fixture, outside every plugin package, goes
// through the storage package, with the plugin's own declared baseline.

const sqlOf = (db: DatabaseSync, partition: string, pluginUuid: string) => ({
  requests: requestsOver(db, partition, pluginUuid),
  get: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).get(...parameters),
  all: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).all(...parameters),
  run: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).run(...parameters),
});
const atomically = (db: DatabaseSync) => <T>(run: () => T): T => {
  if (db.isTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try { const result = run(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
};
/**
 * A plugin's library in one partition (U2): `<partition root>/libraries/<plugin_uuid>.db`, opened the way the Host opens it for that partition's
 * instance — the partition root checked, the complete baseline (with the platform's sync tables) applied, the Home's storage space bound.
 */
function openPartition(home: string, partition: string, pluginUuid: string): { db: DatabaseSync; file: string } {
  const manifest = PREINSTALLED_LIST.find(row => row.manifest.plugin_uuid === pluginUuid)?.manifest;
  if (!manifest?.databases?.partition) throw new Error("没有申报这个分区库的内置插件");
  const scope = partitionPluginScope(home, partition, manifest.plugin_uuid, `${manifest.plugin_uuid}-test`);
  mkdirSync(scope.root, { recursive: true });
  const declaration = pluginSyncDatabaseDeclaration(manifest, manifest.databases.partition);
  const library = openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: sqlite => applySqliteBaseline(sqlite, scope.libraryPath(), declaration),
  });
  // Opened with its baseline and space by the Host's own path, then handed to the store as a plain connection to the same file.
  library.close();
  const db = new DatabaseSync(scope.libraryPath());
  // The journal mode stays the Host's: a partition library joins the project database in one rollback-journal commit (pin and promote).
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  return { db, file: scope.libraryPath() };
}

/** Todo's library in one partition (batch 108): the personal space unless a test names a project. */
export function openTodoStore(home: string, now?: () => Date, partition = "personal"): TodoStore {
  const { db } = openPartition(home, partition, TODO_PLUGIN_ID);
  return new TodoStore(sqlOf(db, partition, TODO_PLUGIN_ID), atomically(db), () => db.close(), now);
}
export function openFormStore(home: string, partition: string): FormStore {
  const { db } = openPartition(home, partition, FORM_PLUGIN_ID);
  return new FormStore(sqlOf(db, partition, FORM_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openLingguangStore(home: string, partition: string): LingguangStore {
  const { db } = openPartition(home, partition, LINGGUANG_PLUGIN_ID);
  return new LingguangStore(sqlOf(db, partition, LINGGUANG_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openDatasetStore(home: string, partition: string): DatasetStore {
  const { db } = openPartition(home, partition, DATASET_PLUGIN_ID);
  return new DatasetStore(sqlOf(db, partition, DATASET_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openPptStore(home: string, partition: string): PptStore {
  const { db } = openPartition(home, partition, PPT_PLUGIN_ID);
  return new PptStore(sqlOf(db, partition, PPT_PLUGIN_ID), partition, atomically(db), () => db.close());
}
/** Images' library in one partition (batch 108), opened by the Host's own path; the test writes its rows directly. */
export function openImagesDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, IMAGES_PLUGIN_ID).db;
}
/** Where a plugin's library in one partition lives (`<partition root>/libraries/<plugin_uuid>.db`), for tests that look at the file itself. */
export const partitionLibraryFile = (home: string, partition: string, pluginUuid: string) =>
  partitionPluginScope(home, partition, pluginUuid, `${pluginUuid}-test`).libraryPath();
/** Risk's library in one project's partition (batch 113), opened by the Host's path with its baseline; rows go in as plain SQL. */
export function openRiskDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, RISK_PLUGIN_ID).db;
}
/** A test's own connection to the library a plugin keeps in one partition (U2); the plugin must have made it already. */
export const openPartitionLibraryDatabase = (home: string, partition: string, pluginUuid: string) =>
  openSqliteConnection(partitionLibraryFile(home, partition, pluginUuid), { fileMustExist: true });

/** Jelly's rows in one partition (batch 108), the Runtime's shape without a caller: `write` runs in one transaction. The personal space unless a test names a project. */
export interface JellyTestStore { read<T>(run: (store: JellyStore) => T): T; write<T>(run: (store: JellyStore) => T): T; close(): void }
export function openJellyStore(home: string, partition = "personal"): JellyTestStore {
  const { db } = openPartition(home, partition, JELLY_PLUGIN_ID);
  const run = atomically(db);
  const transaction: PluginDatabaseTransaction = {
    get: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).get(...parameters) ?? null,
    all: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).all(...parameters),
    run: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).run(...parameters),
    savepoint: () => { throw new Error("Jelly 不用保存点"); },
    requests: requestsOver(db, partition, JELLY_PLUGIN_ID),
  };
  return { read: work => work(new JellyStore(transaction)), write: work => run(() => work(new JellyStore(transaction))), close: () => db.close() };
}
/** Cognia's library in one partition (batch 108); the personal space's unless a test names another. */
export function openCogniaStore(home: string, partition = "personal"): CogniaStore {
  const { db } = openPartition(home, partition, COGNIA_PLUGIN_ID);
  return new CogniaStore(sqlOf(db, partition, COGNIA_PLUGIN_ID), atomically(db), () => db.close());
}
export function openWorkflowsStore(home: string, partition: string): WorkflowsStore {
  const { db } = openPartition(home, partition, WORKFLOWS_PLUGIN_ID);
  return new WorkflowsStore(sqlOf(db, partition, WORKFLOWS_PLUGIN_ID), () => db.close());
}

/**
 * Generation attempts a test process started, per library file: true while in progress, false once the call ended without being allowed
 * to write. In a running plugin that memory is one per instance (plugin.ts); the stores a test opens on one file share this one.
 */
const pagesAttempts = new Map<string, Map<string, boolean>>();
export function openPagesStore(home: string, partition: string): PagesStore {
  const { db, file } = openPartition(home, partition, PAGES_PLUGIN_ID);
  let attempts = pagesAttempts.get(file);
  if (!attempts) pagesAttempts.set(file, attempts = new Map());
  const sql: PagesSql = {
    requests: requestsOver(db, partition, PAGES_PLUGIN_ID),
    get: (text, parameters = []) => db.prepare(text).get(...parameters),
    all: (text, parameters = []) => db.prepare(text).all(...parameters),
    run: (text, parameters = []) => db.prepare(text).run(...parameters),
  };
  const immediate = <T>(run: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const result = run(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; } };
  return new PagesStore(sql, partition, attempts, immediate, () => db.close());
}

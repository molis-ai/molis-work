import { openPartitionPluginLibrary, partitionPluginScope, PLATFORM_PLUGIN_REGISTRATIONS, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { COGNIA_DATABASE, CogniaStore } from "@molis-ai/molis-work-plugin-cognia";
import { DATASET_DATABASE, DatasetStore } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_DATABASE, FormStore } from "@molis-ai/molis-work-plugin-form";
import { IMAGES_DATABASE } from "@molis-ai/molis-work-plugin-images";
import { JELLY_DATABASE, JellyStore } from "@molis-ai/molis-work-plugin-jelly";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LINGGUANG_DATABASE, LingguangStore } from "@molis-ai/molis-work-plugin-lingguang";
import { PAGES_DATABASE, PagesStore, type PagesSql } from "@molis-ai/molis-work-plugin-pages";
import { PPT_DATABASE, PptStore } from "@molis-ai/molis-work-plugin-ppt";
import { RISK_PLUGIN_ID } from "@molis-ai/molis-work-plugin-risk";
import { TODO_DATABASE, TodoStore } from "@molis-ai/molis-work-plugin-todo";
import { WORKFLOWS_DATABASE, WorkflowsStore } from "@molis-ai/molis-work-plugin-workflows";

// A plugin's library over a file of a Home, for tests that look at a store directly. The plugins do not open their own files (PG-023):
// a running plugin is given its library by the Runtime (`services.database`); only this fixture, outside every plugin package, goes
// through the storage package, with the plugin's own declared baseline.

const sqlOf = (db: DatabaseSync) => ({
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
 * `declaration` is the plugin's own exported declaration (the shipped Manifest that declares it is found by it).
 */
/** The partition library a shipped plugin's Manifest declares, found by its UUID. */
function declaredPartitionLibrary(pluginUuid: string): object {
  const declaration = PLATFORM_PLUGIN_REGISTRATIONS.find(row => row.manifest.plugin_uuid === pluginUuid)?.manifest.databases?.partition;
  if (!declaration) throw new Error("这个内置插件没有申报分区库");
  return declaration;
}
function openPartition(home: string, partition: string, declaration: object): { db: DatabaseSync; file: string } {
  const manifest = PLATFORM_PLUGIN_REGISTRATIONS.map(row => row.manifest).find(row => row.databases?.partition === declaration);
  if (!manifest?.databases?.partition) throw new Error("没有申报这个分区库的内置插件");
  const scope = partitionPluginScope(home, partition, manifest.plugin_uuid, `${manifest.plugin_uuid}-test`);
  const library = openPartitionPluginLibrary(scope, home, pluginSyncDatabaseDeclaration(manifest, manifest.databases.partition));
  // Opened with its baseline and space by the Host's own path, then handed to the store as a plain connection to the same file.
  library.close();
  const db = new DatabaseSync(scope.libraryPath());
  // The journal mode stays the Host's: a partition library joins the project database in one rollback-journal commit (pin and promote).
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  return { db, file: scope.libraryPath() };
}

/** Todo's library in one partition (batch 108): the personal space unless a test names a project. */
export function openTodoStore(home: string, now?: () => Date, partition = "personal"): TodoStore {
  const { db } = openPartition(home, partition, TODO_DATABASE);
  return new TodoStore(sqlOf(db), atomically(db), () => db.close(), now);
}
export function openFormStore(home: string, partition: string): FormStore {
  const { db } = openPartition(home, partition, FORM_DATABASE);
  return new FormStore(sqlOf(db), partition, atomically(db), () => db.close());
}
export function openLingguangStore(home: string, partition: string): LingguangStore {
  const { db } = openPartition(home, partition, LINGGUANG_DATABASE);
  return new LingguangStore(sqlOf(db), partition, atomically(db), () => db.close());
}
export function openDatasetStore(home: string, partition: string): DatasetStore {
  const { db } = openPartition(home, partition, DATASET_DATABASE);
  return new DatasetStore(sqlOf(db), partition, atomically(db), () => db.close());
}
export function openPptStore(home: string, partition: string): PptStore {
  const { db } = openPartition(home, partition, PPT_DATABASE);
  return new PptStore(sqlOf(db), partition, atomically(db), () => db.close());
}
/** Images' library in one partition (batch 108), opened by the Host's own path; the test writes its rows directly. */
export function openImagesDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, IMAGES_DATABASE).db;
}
/** Where a plugin's library in one partition lives (`<partition root>/libraries/<plugin_uuid>.db`), for tests that look at the file itself. */
export const partitionLibraryFile = (home: string, partition: string, pluginUuid: string) =>
  partitionPluginScope(home, partition, pluginUuid, `${pluginUuid}-test`).libraryPath();
/** Risk's library in one project's partition (batch 113), opened by the Host's path with its baseline; rows go in as plain SQL. */
export function openRiskDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, declaredPartitionLibrary(RISK_PLUGIN_ID)).db;
}
/** A test's own connection to the library a plugin keeps in one partition (U2); the plugin must have made it already. */
export const openPartitionLibraryDatabase = (home: string, partition: string, pluginUuid: string) =>
  openSqliteConnection(partitionLibraryFile(home, partition, pluginUuid), { fileMustExist: true });

/** Jelly's rows in one partition (batch 108), the Runtime's shape without a caller: `write` runs in one transaction. The personal space unless a test names a project. */
export interface JellyTestStore { read<T>(run: (store: JellyStore) => T): T; write<T>(run: (store: JellyStore) => T): T; close(): void }
export function openJellyStore(home: string, partition = "personal"): JellyTestStore {
  const { db } = openPartition(home, partition, JELLY_DATABASE);
  const run = atomically(db);
  const transaction: PluginDatabaseTransaction = {
    get: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).get(...parameters) ?? null,
    all: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).all(...parameters),
    run: (query: string, parameters: readonly SQLInputValue[] = []) => db.prepare(query).run(...parameters),
    savepoint: () => { throw new Error("Jelly 不用保存点"); },
  };
  return { read: work => work(new JellyStore(transaction)), write: work => run(() => work(new JellyStore(transaction))), close: () => db.close() };
}
/** Cognia's library in one partition (batch 108); the personal space's unless a test names another. */
export function openCogniaStore(home: string, partition = "personal"): CogniaStore {
  const { db } = openPartition(home, partition, COGNIA_DATABASE);
  return new CogniaStore(sqlOf(db), atomically(db), () => db.close());
}
export function openWorkflowsStore(home: string, partition: string): WorkflowsStore {
  const { db } = openPartition(home, partition, WORKFLOWS_DATABASE);
  return new WorkflowsStore(sqlOf(db), partition, () => db.close());
}

/**
 * Generation attempts a test process started, per library file: true while in progress, false once the call ended without being allowed
 * to write. In a running plugin that memory is one per instance (plugin.ts); the stores a test opens on one file share this one.
 */
const pagesAttempts = new Map<string, Map<string, boolean>>();
export function openPagesStore(home: string, partition: string): PagesStore {
  const { db, file } = openPartition(home, partition, PAGES_DATABASE);
  let attempts = pagesAttempts.get(file);
  if (!attempts) pagesAttempts.set(file, attempts = new Map());
  const sql: PagesSql = {
    get: (text, parameters = []) => db.prepare(text).get(...parameters),
    all: (text, parameters = []) => db.prepare(text).all(...parameters),
    run: (text, parameters = []) => db.prepare(text).run(...parameters),
  };
  const immediate = <T>(run: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const result = run(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; } };
  return new PagesStore(sql, partition, attempts, immediate, () => db.close());
}

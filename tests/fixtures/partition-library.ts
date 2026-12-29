import { requestsOver } from "./plugin-requests.js";
import { mkdirSync } from "node:fs";
import { partitionPluginScope, PREINSTALLED_LIST, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host/testing";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { applySqliteBaseline, openPartitionLibrary, openSqliteConnection } from "@molis-ai/molis-work-storage";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";

// A plugin's library over a file of a Home, for tests that look at a store directly. The plugins do not open their own files (PG-023):
// a running plugin is given its library by the Runtime (`services.database`); only this fixture, outside every plugin package, goes
// through the storage package, with the plugin's own declared baseline.

export const sqlOf = (db: DatabaseSync, partition: string, pluginUuid: string) => ({
  requests: requestsOver(db, partition, pluginUuid),
  get: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).get(...parameters),
  all: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).all(...parameters),
  run: (text: string, parameters: readonly SQLInputValue[] = []) => db.prepare(text).run(...parameters),
});
export const atomically = (db: DatabaseSync) => <T>(run: () => T): T => {
  if (db.isTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try { const result = run(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
};
/**
 * A plugin's library in one partition (U2): `<partition root>/libraries/<plugin_uuid>.db`, opened the way the Host opens it for that partition's
 * instance — the partition root checked, the complete baseline (with the platform's sync tables) applied, the Home's storage space bound.
 */
export function openPartition(home: string, partition: string, pluginUuid: string): { db: DatabaseSync; file: string } {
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

/** Where a plugin's library in one partition lives (`<partition root>/libraries/<plugin_uuid>.db`), for tests that look at the file itself. */
export const partitionLibraryFile = (home: string, partition: string, pluginUuid: string) =>
  partitionPluginScope(home, partition, pluginUuid, `${pluginUuid}-test`).libraryPath();
/** A test's own connection to the library a plugin keeps in one partition (U2); the plugin must have made it already. */
export const openPartitionLibraryDatabase = (home: string, partition: string, pluginUuid: string) =>
  openSqliteConnection(partitionLibraryFile(home, partition, pluginUuid), { fileMustExist: true });

/** Keep the caller's store on the same module instance as its handlers. A write runs in one transaction. */
export function transactionalStore<S>(id: string, create: (transaction: PluginDatabaseTransaction) => S) {
  return (home: string, partition = "personal") => {
    const { db } = openPartition(home, partition, id);
    const run = atomically(db);
    const sql = sqlOf(db, partition, id);
    const transaction: PluginDatabaseTransaction = {
      ...sql,
      get: (query, parameters) => sql.get(query, parameters) ?? null,
      savepoint: () => { throw new Error("This fixture does not provide savepoints"); },
    };
    return {
      read: <T>(work: (store: S) => T) => work(create(transaction)),
      write: <T>(work: (store: S) => T) => run(() => work(create(transaction))),
      close: () => db.close(),
    };
  };
}

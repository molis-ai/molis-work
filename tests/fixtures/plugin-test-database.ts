import { PROJECT_DATABASE_BASELINE } from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

function openWithBaseline(path: string, baseline: SqliteBaseline) {
  const db = openTestSqlite(path);
  try {
    applySqliteBaseline(db, path, baseline);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Initialize the project's tables before composing plugin repositories by hand. */
export function openPluginTestDatabase(path: string) {
  return openWithBaseline(path, PROJECT_DATABASE_BASELINE);
}

/**
 * The Home's one install store (`home/home.db`, `SLIM-05`): installation records with inline `manifest_json` and private storage.
 * A project library has no install table.
 */
export function openInstallTestDatabase(path: string) {
  return openWithBaseline(path, { version: 1, schema: `${PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL}\n${PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL}` });
}

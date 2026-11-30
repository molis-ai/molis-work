import { PROJECT_DATABASE_BASELINE, homeStores } from "@molis-ai/molis-work-app-local-host";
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
 * The Home's one install store (`plugin-runtime.db`, batch 109-3): installation records, stored releases, private storage and trust,
 * made from the store's own registered baseline. A project library has no install table.
 */
export function openInstallTestDatabase(path: string) {
  const baseline = homeStores().get("plugin-runtime")?.library?.baseline;
  if (!baseline) throw new Error("the Home registers no plugin-runtime store");
  return openWithBaseline(path, baseline);
}

import { pluginSyncDatabaseDeclaration, pluginSyncTriggers, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { governanceSqlite, withLibraryPartition } from "./governance-sqlite.js";
import type { GovernanceSqliteDatabase } from "./goals-modules.js";
import { partitionGoalsStoreFor } from "./goal-application.js";
import { GOALS_DATABASE, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import {
  describeSqliteBaseline,
  nativeSqliteOwnerBoundary,
  PLUGIN_JOURNAL_SCHEMA_SQL,
  sqliteBaselineTriggers,
  type LocalSqliteStorage
} from "@molis-ai/molis-work-storage";
import {
  replicaTriggerDefinitions
} from "@molis-ai/molis-work-module-sync-replication";

/** The platform handle Goals and Governance run over once they are a plugin; tests reach it here so no test file names the package for it. */
export { PluginSqlite } from "@molis-ai/molis-work-plugin-goals";

/**
 * The library handle for the SQL reached by Goals' and Governance's test cases: `all/get/run` pass SQLite's native owner
 * authorizer (`nativeSqliteOwnerBoundary`, the exact production boundary for `databases.partition`), before running on the
 * Goals partition connection. `exec` is refused outright: the preview's undo uses Governance's savepoint handle.
 */
export interface PluginLegalSql {
  readonly db: LocalProjectDatabase["db"];
  readonly governance: GovernanceSqliteDatabase;
  readonly stats: { checked: number; savepoints: number };
}

const writes = (sql: string): boolean => /^\s*(insert|update|delete|replace)\b/i.test(sql);

export function pluginLegalSql(store: LocalProjectDatabase, goalsStore: LocalSqliteStorage = partitionGoalsStoreFor(store) ?? store): PluginLegalSql {
  const targetDb = goalsStore.db;
  if (!targetDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='boards'").get()) {
    targetDb.exec(GOALS_DATABASE.schema.replace(/CREATE (TABLE|INDEX) (?!IF NOT EXISTS)/g, "CREATE $1 IF NOT EXISTS "));
    if (goalsStore !== store) targetDb.exec(PLUGIN_JOURNAL_SCHEMA_SQL);
  }
  if (!targetDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_edges'").get()) {
    targetDb.exec(CONTEXT_LEDGER_SCHEMA.replace(/CREATE (TABLE|INDEX) /g, "CREATE $1 IF NOT EXISTS "));
  }
  const partition = goalsManifest.databases!.partition!;
  const tables = new Set(Object.keys(describeSqliteBaseline(partition).tables));
  const hasSyncTriggers = Boolean(targetDb.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_%'").get());
  const expectedTriggers = new Map([
    ...replicaTriggerDefinitions(targetDb),
    ...(hasSyncTriggers ? pluginSyncTriggers(targetDb, pluginSyncDatabaseDeclaration(goalsManifest, partition), goalsManifest, partition.schema) : []),
  ]);
  const businessTriggers = sqliteBaselineTriggers(partition.schema);
  const boundary = nativeSqliteOwnerBoundary(targetDb, tables, expectedTriggers, businessTriggers);
  const stats: PluginLegalSql["stats"] = { checked: 0, savepoints: 0 };
  const statement = (sql: string) => new Proxy(targetDb.prepare(sql), {
    get(target, property) {
      if (property !== "all" && property !== "get" && property !== "run") {
        throw new Error(`unsupported plugin statement member: ${String(property)}`);
      }
      return (...parameters: unknown[]) => {
        stats.checked += 1;
        return boundary(sql, parameters as never[], property === "run" || writes(sql) ? "write" : "read", () =>
          (target[property] as (...rest: unknown[]) => unknown)(...parameters));
      };
    },
  });
  const db = new Proxy(targetDb, {
    get(target, property) {
      if (property === "prepare") return statement;
      if (property === "exec") return (sql: string) => { throw new Error(`exec is not a plugin statement: ${sql.slice(0, 80)}`); };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const governance = governanceSqlite({
    prepare: statement,
    transaction: operation => targetDb.transaction(operation),
    exec(sql) {
      if (/^SAVEPOINT governance_savepoint_\d+$/u.test(sql)) stats.savepoints += 1;
      else if (!/^(?:ROLLBACK TO|RELEASE) governance_savepoint_\d+$/u.test(sql)) throw new Error(`exec is not a savepoint: ${sql.slice(0, 80)}`);
      return targetDb.exec(sql);
    },
  });
  return { db: withLibraryPartition(db, store.db), governance: withLibraryPartition(governance, store.db), stats };
}

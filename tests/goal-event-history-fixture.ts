import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { bindPluginSyncProject, openPartitionPluginLibrary, partitionPluginScope, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host";
import { GOALS_DATABASE, GOALS_PLUGIN_ID, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { describeSqliteBaseline, ensureStorageSpace } from "@molis-ai/molis-work-storage";

export const goalEventHistoryKinds = ["imported", "mixed", "approved", "approved-completed"] as const;
export type GoalEventHistoryKind = (typeof goalEventHistoryKinds)[number];

/**
 * A project whose Goals carry history from before the event workflow — criteria and policies it imported as event
 * requirements, approvals and completions — as a project database at the current baseline plus Goals' own partition library.
 * Callers open the file with LocalProjectDatabase or MolisWorkLocalHost.
 *
 * Every journal row in the dumps is Goals' (events, receipts), written before Goals was a plugin, so it carries the names the modules use
 * and not the plugin's namespace that the platform gives a plugin's journal rows. Loading puts the namespace on, the way the maintenance
 * for a real Home does (PG-094 S9-2): the plugin reads its own rows by that prefix and sees no others.
 */
export function materializeGoalEventHistory(kind: GoalEventHistoryKind, directory = mkdtempSync(join(tmpdir(), `molis-work-goal-event-history-${kind}-`))): { directory: string; path: string } {
  const path = join(directory, "molis-work.db");
  const raw = new DatabaseSync(path);
  const namespace = `${GOALS_PLUGIN_ID}:`;
  try {
    raw.exec(readFileSync(new URL(`./fixtures/goal-event-history/${kind}.sql`, import.meta.url), "utf8"));
    raw.prepare("UPDATE events SET type = ? || type, object_type = ? || object_type").run(namespace, namespace);
    raw.prepare("UPDATE idempotency_records SET operation = ? || operation").run(namespace);
    const root = raw.prepare("SELECT project_id FROM project_root LIMIT 1").get() as { project_id: string } | undefined;
    if (root) {
      ensureStorageSpace(directory);
      const scope = partitionPluginScope(directory, root.project_id, GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}-history`);
      const lib = openPartitionPluginLibrary(scope, directory, pluginSyncDatabaseDeclaration(goalsManifest, GOALS_DATABASE));
      try {
        bindPluginSyncProject(lib.writer, goalsManifest, root.project_id);
        lib.writer.exec("PRAGMA foreign_keys = OFF;");
        const copyTable = (table: string) => {
          const exists = raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
          if (!exists) return;
          const rows = raw.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, SQLInputValue>>;
          if (!rows.length) return;
          const cols = Object.keys(rows[0]!);
          const insert = lib.writer.prepare(`INSERT OR REPLACE INTO "${table}" (${cols.map(c => `"${c}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
          for (const row of rows) insert.run(...cols.map(c => row[c] ?? null));
        };
        for (const table of Object.keys(describeSqliteBaseline(GOALS_DATABASE).tables)) copyTable(table);
        for (const table of ["events", "idempotency_records", "context_edges"]) copyTable(table);
        lib.writer.exec("PRAGMA foreign_keys = ON;");
      } finally { lib.close(); }
    }
  } finally { raw.close(); }
  return { directory, path };
}

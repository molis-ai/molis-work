import type { PluginRequestWriter, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LocalSqliteJournal, PLUGIN_JOURNAL_SCHEMA_SQL } from "@molis-ai/molis-work-storage";
import { pluginRequests, type PluginRequests } from "../../apps/local-host/dist/plugin-requests.js";

/** Node's own connection, or the storage package's over it. */
type Connection = { exec(sql: string): unknown };
type Statements = { prepare(sql: string): { get(...values: unknown[]): unknown; run(...values: unknown[]): { changes: number | bigint } } };

/** The platform's record of the requests that were done, as the Host gives it to a plugin's database. It makes the platform's table where the test did not. */
export function requestRecords(writer: Connection, reader = writer, project_id = "project", owner = "fixture"): PluginRequests {
  writer.exec(PLUGIN_JOURNAL_SCHEMA_SQL);
  return pluginRequests({ project_id, owner, writer: new LocalSqliteJournal(writer as never), reader: new LocalSqliteJournal(reader as never) });
}

/** The same for a store that a test opens over a connection of its own: nobody is asked before a call. */
export const requestsOver = (db: Connection, project_id?: string, owner?: string): PluginRequestWriter => requestRecords(db, db, project_id, owner).writer(() => {}, body => {
  db.exec("SAVEPOINT request");
  try {
    const { value } = body();
    db.exec("RELEASE request");
    return value;
  } catch (error) {
    db.exec("ROLLBACK TO request; RELEASE request");
    throw error;
  }
}, { get: (sql, values = []) => ((db as unknown as Statements).prepare(sql).get(...values) as PluginSqlRow | undefined) ?? null, run: (sql, values = []) => (db as unknown as Statements).prepare(sql).run(...values) });

import { setImmediate as othersFirst } from "node:timers/promises";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDatabaseTransaction, PluginSqlRow, PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "./actions.js";
import { sqlPlaceholders } from "./partition-stores.js";

/** From which table of the plugin's to which other one its rows go, and the column of each that holds a row's id. An id is unique, never null, and the same in both. */
export interface RowMove {
  readonly from: string;
  readonly key: string;
  readonly to: string;
  readonly to_key: string;
}

export interface MovedRows {
  /** How many rows this run copied. */
  readonly moved: number;
  /** The rows that are not in the new table and why, by id: they are still in the old one, and the next run tries them again. */
  readonly failed: readonly { readonly key: string; readonly error: unknown }[];
}

/** Rows to a transaction. It holds the Host's main thread, for an installed plugin through several round trips to its worker a row, and all others wait. */
const BATCH = 50;

function identifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/iu.test(name)) throw new TypeError(`Invalid SQL identifier: ${name}`);
  return `"${name}"`;
}

/**
 * Copies each row of `from` into `to` once, for a table that a later version of a plugin declares in another shape beside the old one. `copy` inserts
 * the one row it is given. That it was copied is recorded in the same savepoint (`PluginRequestWriter.once`), so a row the person deletes from the new
 * table does not come back at the next start. A row whose copy throws, or is not in `to` afterwards, is undone alone and stays unrecorded. What fails
 * only at the commit (a deferred foreign key) or ends the transaction (`ON CONFLICT ROLLBACK`) takes its batch with it and is thrown.
 *
 * The record is a format others read: the operation names both tables, since one table may go to two; the key is the old row's id; and it holds nothing
 * of the row, which an earlier version may have changed since.
 */
export async function moveRows(database: Pick<PluginDatabase, "all" | "requests" | "transaction">, move: RowMove,
  copy: (row: PluginSqlRow, transaction: PluginDatabaseTransaction) => void): Promise<MovedRows> {
  const [from, key, to, toKey] = [move.from, move.key, move.to, move.to_key].map(identifier) as [string, string, string, string];
  // SQLite takes `Entries` and `entries` for one table.
  const hop = `${move.from}:${move.to}`.toLowerCase(), operation = `moved:${hop}`;
  const once = (transaction: PluginDatabaseTransaction, named: string, id: string, make: () => void) =>
    transaction.requests.once({ operation: named, key: id, input: null }, () => { make(); return null; });

  // Beside the rows, what was gone through whole: a start with the same old rows as then asks once and not for each. `first` is there after the first run.
  const all = database.all(`SELECT ${key} AS id FROM ${from} ORDER BY ${key}`).map(row => row.id!);
  const runs = `moved-all:${hop}`, these = sha256Json(all.map(String));
  if (database.requests.done(runs, these)) return { moved: 0, failed: [] };
  // Until then, what is in the new table without a record was put there by a version that kept none.
  const first = !database.requests.done(runs, "first");

  // A row may refer to another of its table that comes later, so what failed is tried again for as long as something else got through.
  let waiting: PluginSqlValue[] = all.filter(id => !database.requests.done(operation, String(id)));
  let moved = 0, failed: { readonly id: PluginSqlValue; readonly key: string; readonly error: unknown }[] = [];
  for (let before = Infinity; waiting.length > 0 && waiting.length < before;) {
    before = waiting.length;
    failed = [];
    for (let at = 0; at < waiting.length; at += BATCH) {
      const ids = waiting.slice(at, at + BATCH);
      const batch = await database.transaction(transaction => {
        const there = new Set(first ? transaction.all(`SELECT ${toKey} AS id FROM ${to} WHERE ${toKey} IN (${sqlPlaceholders(ids.length)})`, ids).map(row => String(row.id)) : []);
        const refused: typeof failed = [];
        let copied = 0;
        for (const id of ids) {
          try {
            once(transaction, operation, String(id), () => {
              if (there.has(String(id))) return;
              const row = transaction.get(`SELECT * FROM ${from} WHERE ${key} = ?`, [id]);
              if (!row) throw new Error(`A row of ${move.from} has no id in ${move.key}`);
              requireSynchronous(copy(row, transaction), "A row is copied in the synchronous transaction it was read in");
              // A number put into a text column is found again by it, as another id.
              if (typeof transaction.get(`SELECT ${toKey} AS id FROM ${to} WHERE ${toKey} = ?`, [id])?.id !== typeof id) {
                throw new Error(`Row ${String(id)} of ${move.from} is not in ${move.to} after it was copied: insert it there under its own id, in a column of the same type`);
              }
            });
            if (!there.has(String(id))) copied += 1;
          } catch (error) { refused.push({ id, key: String(id), error }); }
        }
        return { copied, refused };
      });
      moved += batch.copied;
      failed.push(...batch.refused);
      await othersFirst();
    }
    waiting = failed.map(row => row.id);
  }
  await database.transaction(transaction => {
    once(transaction, runs, "first", () => {});
    if (failed.length === 0) once(transaction, runs, these, () => {});
  });
  return { moved, failed: failed.map(({ key: id, error }) => ({ key: id, error })) };
}

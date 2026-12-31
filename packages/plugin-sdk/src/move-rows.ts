import { setImmediate as othersFirst } from "node:timers/promises";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDatabaseTransaction, PluginSqlRow, PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";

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

/** Rows to a transaction: a plugin's statements run on the Host's main thread, and the others wait for each transaction. */
const BATCH = 200;

function identifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/iu.test(name)) throw new TypeError(`Invalid SQL identifier: ${name}`);
  return `"${name}"`;
}

/**
 * Copies each row of `from` into `to` once, for a table that a later version of a plugin declares in another shape beside the old one. `copy` inserts
 * the one row it is given. That it was copied is recorded in the same savepoint (`PluginRequestWriter.once`), so a row the person deletes from the new
 * table does not come back at the next start. A row whose copy throws, or is not in `to` afterwards, is undone alone and stays unrecorded.
 *
 * The record is a format others read: the operation names both tables, since one table may go to two; the key is the old row's id; and it holds nothing
 * of the row, which an earlier version may have changed since.
 */
export async function moveRows(database: Pick<PluginDatabase, "all" | "requests" | "transaction">, move: RowMove,
  copy: (row: PluginSqlRow, transaction: PluginDatabaseTransaction) => void): Promise<MovedRows> {
  const [from, key, to, toKey] = [move.from, move.key, move.to, move.to_key].map(identifier) as [string, string, string, string];
  const operation = `moved:${move.from}:${move.to}`;
  const once = (transaction: PluginDatabaseTransaction, id: PluginSqlValue, make: () => void) =>
    transaction.requests.once({ operation, key: String(id), input: null }, () => { make(); return null; });

  let waiting: PluginSqlValue[] = [], rows = 0;
  for (let page: PluginSqlRow[] = [], last: PluginSqlValue | undefined; last === undefined || page.length === BATCH;) {
    page = database.all(`SELECT ${key} AS id FROM ${from}${last === undefined ? "" : ` WHERE ${key} > ?`} ORDER BY ${key} LIMIT ${BATCH}`, last === undefined ? [] : [last]);
    if (page.length === 0) break;
    last = page.at(-1)!.id!;
    rows += page.length;
    waiting.push(...page.map(row => row.id!).filter(id => !database.requests.done(operation, String(id))));
  }

  // Nothing is recorded yet: what is in the new table already was put there by a version that kept no record. In one transaction, because
  // after half of it the next start would no longer know this for the first run.
  if (waiting.length > 0 && waiting.length === rows) {
    const there = new Set(await database.transaction(transaction => {
      const ids = transaction.all(`SELECT ${key} AS id FROM ${from} WHERE ${key} IN (SELECT ${toKey} FROM ${to})`).map(row => row.id!);
      for (const id of ids) once(transaction, id, () => {});
      return ids.map(String);
    }));
    waiting = waiting.filter(id => !there.has(String(id)));
  }

  // A row may refer to another of its table that comes later, so what failed is tried again for as long as something else got through.
  let moved = 0, failed: { readonly id: PluginSqlValue; readonly key: string; readonly error: unknown }[] = [];
  for (let before = Infinity; waiting.length > 0 && waiting.length < before;) {
    before = waiting.length;
    failed = [];
    for (let at = 0; at < waiting.length; at += BATCH) {
      const ids = waiting.slice(at, at + BATCH);
      const refused = await database.transaction(transaction => {
        const errors: typeof failed = [];
        for (const id of ids) {
          try {
            once(transaction, id, () => {
              requireSynchronous(copy(transaction.get(`SELECT * FROM ${from} WHERE ${key} = ?`, [id])!, transaction), "A row is copied in the synchronous transaction it was read in");
              if (!transaction.get(`SELECT 1 FROM ${to} WHERE ${toKey} = ?`, [id])) throw new Error(`Row ${String(id)} of ${move.from} is not in ${move.to} after it was copied: insert it there under its own id`);
            });
          } catch (error) { errors.push({ id, key: String(id), error }); }
        }
        return errors;
      });
      moved += ids.length - refused.length;
      failed.push(...refused);
      await othersFirst();
    }
    waiting = failed.map(row => row.id);
  }
  return { moved, failed: failed.map(({ key: id, error }) => ({ key: id, error })) };
}

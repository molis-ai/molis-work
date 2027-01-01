import { setImmediate as othersFirst } from "node:timers/promises";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabase, PluginDatabaseTransaction, PluginSqlRow, PluginSqlStatement, PluginSqlValue, PluginStatementRequest, RowMove,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "./actions.js";
import { sqlPlaceholders } from "./partition-stores.js";

export interface MovedRows {
  /** How many rows this run copied. */
  readonly moved: number;
  /** The rows that are not in the new table and why, by id: they are still in the old one, and the next run tries them again. */
  readonly failed: readonly { readonly key: string; readonly error: unknown }[];
}

/** Rows to a transaction. It holds the Host's main thread, and all others wait for it. */
const BATCH = 50;

function* batches<T>(all: readonly T[]): Generator<readonly T[]> {
  for (let at = 0; at < all.length; at += BATCH) yield all.slice(at, at + BATCH);
}

function identifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/iu.test(name)) throw new TypeError(`Invalid SQL identifier: ${name}`);
  return `"${name}"`;
}

/**
 * The name each copied row is recorded under (`PluginRequestWriter.once`), with the old row's id as the key and nothing of the row. It names both
 * tables, since one table may go to two, and SQLite takes `Entries` and `entries` for one table. The platform reads these records too.
 */
export const movedOperation = ({ from, to }: Pick<RowMove, "from" | "to">): string => `moved:${from}:${to}`.toLowerCase();

/** The one statement that asks an old table which rows there are to copy. The platform knows it by its text, and no other gets there outside a copying. */
export const movedKeys = ({ from, key }: Pick<RowMove, "from" | "key">): string => `SELECT ${identifier(key)} AS id FROM ${identifier(from)} ORDER BY ${identifier(key)}`;

/** The key under which a step's first run is recorded. */
export const FIRST_RUN = "first";
/** The name under which it is recorded that a step has run (`FIRST_RUN`), and that it went through whole. */
export const movedRuns = (step: Pick<RowMove, "from" | "to">): string => movedOperation(step).replace("moved:", "moved-all:");

type Copy = (row: PluginSqlRow, transaction: PluginDatabaseTransaction) => void;

/** `copy` asked for what only the transaction itself can say. */
const NEEDS_TRANSACTION = Symbol("needs the transaction");

/**
 * What `copy` runs for one row, written down instead of run, so that a whole batch goes to the Host at once. That is as good as running it for as long
 * as the copy wants nothing back: before its first write it may read (`reads`); how many rows a write changed, a read after one, a savepoint and the
 * rest have no answer here, and then what it wrote down does not count, whatever it made of being refused.
 */
function writtenDown(copy: Copy, row: PluginSqlRow, reads: Pick<PluginDatabaseTransaction, "get" | "all">): readonly PluginSqlStatement[] | typeof NEEDS_TRANSACTION {
  const statements: PluginSqlStatement[] = [];
  let over = false, needed = false;
  const live = () => { if (over) throw new ActionError("actions.forbidden", "Plugin transaction has ended", { text_key: "common.error.forbidden" }); };
  const needs = (): never => { live(); needed = true; throw new Error("This copy is run again in the transaction itself"); };
  const first = <T>(read: () => T): T => { live(); return statements.length ? needs() : read(); };
  const transaction: PluginDatabaseTransaction = {
    get: (sql, parameters) => first(() => reads.get(sql, parameters)),
    all: (sql, parameters) => first(() => reads.all(sql, parameters)),
    // A value may be written over by the copy once it was handed in.
    run(sql, parameters = []) { live(); statements.push({ sql, parameters: parameters.map(value => value instanceof Uint8Array ? value.slice() : value) }); return { get changes() { return needs(); } }; },
    savepoint: needs,
    requests: { done: needs, doneOf: needs, once: needs, onceEach: needs },
    get journal() { return needs(); },
    get decision() { return needs(); },
  };
  try { copied(copy(row, transaction)); } catch (error) { if (!needed) throw error; } finally { over = true; }
  return needed ? NEEDS_TRANSACTION : statements;
}

const copied = (answer: unknown) => { requireSynchronous(answer, "A row is copied in the synchronous transaction it was read in"); };

/**
 * Copies each row of `from` into `to` once, for a table that a later version of a plugin declares in another shape beside the old one (`moved` in its
 * Manifest, one call for each). `copy` inserts the one row it is given; it is called again for a row that did not get through, so it keeps nothing of
 * its own from call to call. That a row was copied is recorded in the same savepoint (`PluginRequestWriter.once`), so a row the person deletes from
 * the new table does not come back at the next start. A row whose copy throws, or is not in `to` afterwards, is undone alone and stays unrecorded.
 * What fails only at the commit (a deferred foreign key) or ends the transaction (`ON CONFLICT ROLLBACK`) takes its batch with it and is thrown.
 */
export async function moveRows(database: Pick<PluginDatabase, "all" | "requests" | "transaction">, move: RowMove, copy: Copy): Promise<MovedRows> {
  const [from, key, to, toKey] = [move.from, move.key, move.to, move.to_key].map(identifier) as [string, string, string, string];
  const operation = movedOperation(move);

  // Beside the rows, what was gone through whole: a start with the same old rows as then asks once and not for each. `first` is there after the first run.
  const all = database.all(movedKeys(move)).map(row => row.id!);
  // A row without an id is left out by itself, however many there are.
  const named = all.filter(id => id !== null);
  if (new Set(named.map(String)).size < named.length) throw new TypeError(`Two rows of ${move.from} have the same ${move.key}: name a column that tells its rows apart`);
  const runs = movedRuns(move), these = sha256Json(all.map(String));
  if (database.requests.done(runs, these)) return { moved: 0, failed: [] };
  // Until then, what is in the new table without a record was put there by a version that kept none.
  const first = !database.requests.done(runs, FIRST_RUN);

  let waiting: PluginSqlValue[] = [];
  for (const ids of batches(all)) {
    const done = new Set(database.requests.doneOf(operation, ids.map(String)));
    waiting.push(...ids.filter(id => !done.has(String(id))));
    await othersFirst();
  }

  let moved = 0, failed: { readonly id: PluginSqlValue; readonly key: string; readonly error: unknown }[] = [];
  // Copies are written down first and go to the Host a batch at a time. Once that gets nothing more through, what is left runs in the transaction
  // itself, where a copy sees each error as it comes. A row may refer to another of its table that comes later, so what failed is tried again for as
  // long as something else got through.
  let direct = false;
  for (let settled = false; waiting.length > 0 && !settled;) {
    const began = direct;
    failed = [];
    for (const ids of batches(waiting)) {
      const batch = await database.transaction(transaction => {
        // Asking this is what lets a transaction to the old tables: the platform keeps all else of the plugin's from them (S-plugin-earlier-version).
        transaction.requests.doneOf(operation, ids.map(String));
        const among = sqlPlaceholders(ids.length), rows = new Map(transaction.all(`SELECT * FROM ${from} WHERE ${key} IN (${among})`, ids).map(row => [String(idIn(row, move.key)), row]));
        const there = new Set(first ? transaction.all(`SELECT ${toKey} AS id FROM ${to} WHERE ${toKey} IN (${among})`, ids).map(row => String(row.id)) : []);
        // A row stays among these until it is known to be recorded.
        const left = new Map<string, { readonly id: PluginSqlValue; readonly key: string; readonly error: unknown }>(ids.map(id => [String(id), { id, key: String(id), error: undefined }]));
        let count = 0;
        const recorded = (id: string, again: boolean) => { left.delete(id); if (!again && !there.has(id)) count += 1; };
        const refused = (id: string, error: unknown) => { left.set(id, { ...left.get(id)!, error }); };
        const written: PluginStatementRequest[] = [];
        const hand = () => {
          const sent = written.splice(0);
          if (sent.length) for (const [at, outcome] of transaction.requests.onceEach(sent).entries()) {
            if ("error" in outcome) refused(sent[at]!.key, outcome.error); else recorded(sent[at]!.key, outcome.again);
          }
        };
        // What an earlier row of this batch put there is there for the next one that looks.
        const reads: Pick<PluginDatabaseTransaction, "get" | "all"> = { get(sql, parameters) { hand(); return transaction.get(sql, parameters); }, all(sql, parameters) { hand(); return transaction.all(sql, parameters); } };
        for (const [id, { id: value }] of [...left]) {
          const request = { operation, key: id, input: null }, arrived = arrivedIn(to, toKey, value);
          try {
            if (there.has(id)) { written.push({ ...request, statements: [] }); continue; }
            const row = rows.get(id);
            if (!row) throw new Error(`A row of ${move.from} has no id in ${move.key}`);
            const statements = direct ? NEEDS_TRANSACTION : writtenDown(copy, { ...row }, reads);
            if (statements !== NEEDS_TRANSACTION) { written.push({ ...request, statements, finds: arrived }); continue; }
            // The ones after it will ask for the same.
            direct = true;
            hand();
            recorded(id, transaction.requests.once(request, () => {
              copied(copy(row, transaction));
              if (!transaction.get(arrived.sql, arrived.parameters)) {
                throw new Error(`Row ${id} of ${move.from} is not in ${move.to} after it was copied: insert it there under its own id, in a column of the same type`);
              }
              return null;
            }).again);
          } catch (error) { refused(id, error); }
        }
        hand();
        return { count, left: [...left.values()] };
      });
      moved += batch.count;
      failed.push(...batch.left);
      await othersFirst();
    }
    const stuck = failed.length === waiting.length;
    settled = began && stuck;
    direct ||= stuck;
    waiting = failed.map(row => row.id);
  }
  await database.transaction(transaction => {
    for (const named of failed.length === 0 ? [FIRST_RUN, these] : [FIRST_RUN]) transaction.requests.once({ operation: runs, key: named, input: null }, () => null);
  });
  return { moved, failed: failed.map(({ key: id, error }) => ({ key: id, error })) };
}

/** Under the column's own spelling, which need not be the one it was asked for by. */
function idIn(row: PluginSqlRow, key: string): PluginSqlValue | undefined {
  return row[key] ?? Object.entries(row).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
}

/** Finds the row under its own id. A number put into a text column is found again by it, as another id. */
function arrivedIn(table: string, key: string, id: PluginSqlValue): PluginSqlStatement {
  const stored = typeof id === "string" ? "'text'" : typeof id === "object" ? "'blob'" : "'integer', 'real'";
  return { sql: `SELECT 1 FROM ${table} WHERE ${key} = ? AND typeof(${key}) IN (${stored})`, parameters: [id] };
}

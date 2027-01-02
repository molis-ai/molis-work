import { existsSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import { movedOperation, movedRuns } from "@molis-ai/molis-work-plugin-sdk";
import { describeSqliteBaseline, LocalSqliteJournal, type SqliteDatabase, sqliteErrorName } from "@molis-ai/molis-work-storage";
import { NOBODY, requestName } from "./plugin-requests.js";
import { fold, hasTable, type InstalledPlugin, type Library, libraryOf, NotItsLibrary, onLibrary, quoted, recorded, spacesKept, stepsOf } from "./plugin-rows.js";

// A version that the platform puts in and takes back by itself has copied rows by then. They are taken out again with the record that they were copied, or
// the next version would take them for what is there and leave out what changed since (batch 114-4, S-plugin-earlier-version). So each library is marked
// before a version goes in: what was copied after the mark is that version's, and the mark says which one it is.

interface Attempt {
  /** The package that goes in. Once it is the installed one, what it copied stays. */
  readonly next: string;
  /** What it copies and the version it replaces does not. A step that one knows as well it does itself, and goes on by. */
  readonly steps: readonly RowMove[];
  /** By step: the rows of the new table that were there without a record, which are not this version's. */
  readonly had: Readonly<Record<string, readonly string[]>>;
  /** The tables of the version it replaces: what is in them is never taken out with a copied row. */
  readonly own: readonly string[];
}

/** In the records of the plugin's library, by a name that none of the plugin's own can have: those begin with its UUID. */
const MARK = { operation: "platform:attempt", key: "attempt" };

const all = (db: SqliteDatabase, sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
const idsIn = (db: SqliteDatabase, table: string, key: string) => hasTable(db, table) ? all(db, `SELECT ${quoted(key)} AS id FROM ${quoted(table)}`).map(({ id }) => id) : [];
const readable = (db: SqliteDatabase) => db as unknown as Parameters<typeof recorded>[0];

/** A library that no version can use either: nothing was copied there, and nothing will be. */
const unusable = (error: unknown) => error instanceof NotItsLibrary || error instanceof ActionError && error.code === "actions.forbidden" || ["SQLITE_CORRUPT", "SQLITE_NOTADB"].includes(sqliteErrorName(error) ?? "");

interface Unsettled { readonly partition_id: string; readonly error: unknown }

function inEach(home: string, plugin: InstalledPlugin, work: (db: SqliteDatabase, library: Library) => void): Unsettled[] {
  return spacesKept(home, plugin).flatMap(({ partition_id }) => {
    try {
      const library = libraryOf(home, partition_id, plugin);
      if (existsSync(library.file)) onLibrary(home, library, db => work(db, library), true);
      return [];
    } catch (error) { return [{ partition_id, error }]; }
  });
}

/**
 * Settles what the last version that was put in copied, in every space: it stays where that is the one installed now (`standing`, its digest), and is taken
 * out where it is not. Answers the spaces in which that could not be done; they are as they were, and are asked again the next time.
 */
export function settleAttempts(home: string, plugin: InstalledPlugin, standing: string | undefined): Unsettled[] {
  return inEach(home, plugin, (db, library) => {
    const journal = new LocalSqliteJournal(db);
    if (!hasTable(db, "idempotency_records") || !journal.getIdempotency(library.partition_id, NOBODY, MARK.operation, MARK.key)) return;
    // What refers to a copied row is taken out below, in whatever order.
    db.exec("PRAGMA foreign_keys = OFF");
    journal.immediate(() => {
      const attempt = journal.getIdempotency(library.partition_id, NOBODY, MARK.operation, MARK.key)?.outcome as Attempt | undefined;
      if (!attempt) return;
      // Without an installation nobody can say that it was taken back.
      if (standing !== undefined && attempt.next !== standing) takeOut(db, journal, library, attempt);
      journal.forgetIdempotency(library.partition_id, NOBODY, MARK.operation, MARK.key);
    });
  });
}

function takeOut(db: SqliteDatabase, journal: LocalSqliteJournal, { partition_id, plugin_uuid }: Library, { steps, had, own }: Attempt): void {
  const from = new Set<string>();
  for (const step of steps) {
    const kept = new Set(had[movedOperation(step)]), copied = new Set(journal.keysSince(partition_id, NOBODY, requestName(plugin_uuid, movedOperation(step)), MARK).filter(key => !kept.has(key)));
    if (!copied.size) continue;
    const remove = db.prepare(`DELETE FROM ${quoted(step.to)} WHERE ${quoted(step.to_key)} = ?`);
    for (const id of idsIn(db, step.to, step.to_key)) if (copied.has(String(id))) remove.run(id as string);
    from.add(fold(step.to));
  }
  journal.forgetSince(partition_id, NOBODY, steps.flatMap(step => [movedOperation(step), movedRuns(step)]).map(name => requestName(plugin_uuid, name)), MARK);
  // What a copy put beside its row refers to it, and so on: none of it was there before the row was.
  const tables = from.size ? all(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => String(name)).filter(name => !own.includes(fold(name))) : [];
  for (let more = true; more;) {
    more = false;
    for (const table of tables) for (const { parent, columns } of references(db, table)) {
      if (!from.has(fold(parent)) || !hasTable(db, parent)) continue;
      const { changes } = db.prepare(`DELETE FROM ${quoted(table)} AS child WHERE ${columns.map(([name]) => `child.${quoted(name)} IS NOT NULL`).join(" AND ")}
        AND NOT EXISTS (SELECT 1 FROM ${quoted(parent)} AS parent WHERE ${columns.map(([name, to]) => `parent.${quoted(to)} = child.${quoted(name)}`).join(" AND ")})`).run();
      if (changes) { from.add(fold(table)); more = true; }
    }
  }
}

/** What a table's foreign keys refer to, each column with the one it names there. */
function references(db: SqliteDatabase, table: string): { readonly parent: string; readonly columns: readonly (readonly [string, string])[] }[] {
  const rows = all(db, `PRAGMA foreign_key_list(${quoted(table)})`);
  return [...new Set(rows.map(({ id }) => id))].map(key => rows.filter(({ id }) => id === key)).map(columns => {
    const parent = String(columns[0]!.table), primary = all(db, `PRAGMA table_info(${quoted(parent)})`).filter(({ pk }) => pk).sort((a, b) => Number(a.pk) - Number(b.pk)).map(({ name }) => String(name));
    return { parent, columns: columns.sort((a, b) => Number(a.seq) - Number(b.seq)).map(({ from, to }, at) => [String(from), String(to ?? primary[at])] as const) };
  });
}

/**
 * Marks each library before `next` takes the place of what stands, once what an earlier one left is settled. Refused where a space does not let that be done
 * now: with it left there, what the next version finds would not be what the person has.
 */
export function beginAttempt(home: string, plugin: InstalledPlugin, standing: { readonly digest: string | undefined; readonly manifest: PluginManifest | undefined }, next: { readonly digest: string; readonly manifest: PluginManifest }): void {
  const held = (failed: readonly Unsettled[]) => {
    const one = failed.find(({ error }) => !unusable(error));
    if (one) throw new ActionError("actions.service_unavailable", "A library of the plugin cannot be made ready for another version now", { text_key: "common.error.unavailable", cause: one.error });
  };
  held(settleAttempts(home, plugin, standing.digest));
  const known = new Set(stepsOf(standing.manifest).map(movedOperation)), steps = stepsOf(next.manifest).filter(step => !known.has(movedOperation(step))), declared = standing.manifest?.databases?.partition;
  if (!steps.length) return;
  const own = declared ? Object.keys(describeSqliteBaseline(declared).tables).map(fold) : [];
  held(inEach(home, plugin, (db, library) => {
    if (!steps.some(({ from }) => hasTable(db, from))) return;
    const journal = new LocalSqliteJournal(db);
    journal.immediate(() => {
      const had = Object.fromEntries(steps.map(step => {
        const ids = idsIn(db, step.to, step.to_key).map(String), done = recorded(readable(db), library, step, ids);
        return [movedOperation(step), ids.filter(id => !done.has(id))];
      }));
      journal.putIdempotency({ projectId: library.partition_id, actorId: NOBODY, ...MARK, requestHash: next.digest, outcome: { next: next.digest, steps, had, own } satisfies Attempt, at: new Date().toISOString() });
    });
  }));
}

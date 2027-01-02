import { existsSync, lstatSync } from "node:fs";
import { declaresOnly, type PluginEarlierVersion, type PluginInstanceRecord, type PluginManifest, type RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginEarlierKept, PluginEarlierRows, PluginEarlierSpace } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { FIRST_RUN, movedOperation, movedRuns } from "@molis-ai/molis-work-plugin-sdk";
import { describeSqliteBaseline, describeSqliteSchema, openSqliteConnection, readDatabaseSpace, readSqliteStore, readStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { spaceName } from "./personal-space.js";
import { requestKeys } from "./plugin-requests.js";
import { mayKnow } from "./team-project-scope.js";
import { fold, hasTable, type InstalledPlugin, type Library, libraryOf, quoted, rowsLeft, spacesKept, stepsOf } from "./plugin-rows.js";

// What an installed plugin's version before leaves behind (batch 114-4, S-plugin-earlier-version): its package, and in every space the tables from which the
// one that took its place copied. Whether all of it came along is counted each time it is asked; nothing of the answer is kept.

type ReadOnly = Parameters<Parameters<typeof readSqliteStore>[1]>[0];
type Standing = Pick<PluginInstanceRecord, "package_digest" | "manifest_digest" | "previous" | "went_back">;

/**
 * What the installation's record says of the version before once `next` takes the place of what stands. The person goes back where the package is
 * the one that was kept, and where it no longer knows a step the standing one does, whoever hands it in.
 */
export function earlierAfter(standing: Standing, installed: PluginManifest | undefined, next: { readonly digest: string; readonly manifest: PluginManifest }, at: string): PluginEarlierVersion {
  const { package_digest, manifest_digest, went_back } = standing;
  if (!package_digest || package_digest === next.digest) return standing;
  // One that only declares leaves no data and is not kept (S-content-package); one that cannot be read is no version to go back to.
  if (!installed || declaresOnly(installed)) return went_back ? { went_back: "was" } : {};
  const known = new Set(stepsOf(next.manifest).map(movedOperation));
  const back = standing.previous?.package_digest === next.digest && went_back !== "is" || stepsOf(installed).some(step => !known.has(movedOperation(step)));
  return { previous: { package_digest, manifest_digest, replaced_at: at }, ...(back ? { went_back: "is" } : went_back ? { went_back: "was" } : {}) };
}

/** Runs on a plugin's library in one space, once it is known to be a file of this Home's own. The plugin goes on beside it. */
function onLibrary<T>(home: string, { file }: Library, work: (db: ReadOnly) => T): T;
function onLibrary<T>(home: string, { file }: Library, work: (db: SqliteDatabase) => T, writes: true): T;
function onLibrary<T>(home: string, { file }: Library, work: (db: never) => T, writes?: true): T {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink > 1) throw new Error("The plugin's library is no plain file");
  const own = <Db extends Parameters<typeof readDatabaseSpace>[0]>(db: Db): T => {
    if (JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(readStorageSpace(home))) throw new Error("The plugin's library belongs to another Home");
    return work(db as never);
  };
  if (!writes) return readSqliteStore(file, own);
  const db = openSqliteConnection(file, { fileMustExist: true });
  try { return own(db); } finally { db.close(); }
}

const journal = (db: ReadOnly) => db as unknown as Parameters<typeof requestKeys>[0];
const countOf = (db: ReadOnly, table: string): number => (db.prepare(`SELECT count(*) AS count FROM ${quoted(table)}`).get() as { count: number }).count;

/** What came along in one library by these steps, those of which the old table is there and has anything in it. */
function movedIn(db: ReadOnly, library: Library, steps: readonly RowMove[]): Pick<PluginEarlierSpace, "state" | "tables"> {
  let begun = true;
  const tables = steps.flatMap(step => {
    if (!hasTable(db, step.from)) return [];
    const rows = countOf(db, step.from);
    if (!rows) return [];
    const { places } = rowsLeft(db, library, step);
    if (places.length === rows && !requestKeys(journal(db), library.partition_id, library.plugin_uuid, movedRuns(step), [FIRST_RUN]).size) begun = false;
    return [{ table: step.from, to: step.to, rows, left: places.length, ...(places.length ? { at: places.slice(0, 20).map(index => index + 1) } : {}) }];
  });
  return { state: tables.every(({ left }) => !left) ? "moved" : begun ? "left" : "waiting", tables };
}

/** Why the old tables of one library are not to be emptied; nothing where they may be. */
function heldBy(db: ReadOnly, steps: readonly RowMove[], wentBack: boolean): Pick<PluginEarlierKept["held"][number], "reason" | "table"> | undefined {
  const { tables } = describeSqliteSchema(db), old = new Set(steps.map(({ from }) => fold(from)).filter(name => hasTable(db, name)));
  for (const [table, { columns, foreign_keys }] of Object.entries(tables)) {
    // Emptied, it would take along or leave hanging what refers to it.
    if (!old.has(fold(table)) && foreign_keys.some(({ table: to }) => old.has(fold(to)))) return { reason: "referred_to", table };
    const key = steps.find(({ from }) => fold(from) === fold(table))?.key;
    // SQLite gives the number of a row that is gone to the next one, so one number may be an entry of before and another one since.
    if (wentBack && key !== undefined && columns.some(({ name, type, pk }) => pk && fold(name) === fold(key) && /^integer$/iu.test(type))) return { reason: "numbered", table };
  }
  const trigger = (db.prepare("SELECT tbl_name AS name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).find(({ name }) => old.has(fold(name)));
  return trigger && { reason: "referred_to", table: trigger.name };
}

/** Of a space the person may not open now: whether anything of old tables is there, and whether it keeps them from being emptied. Nothing else is told of it. */
function unseen(home: string, library: Library, steps: readonly RowMove[], wentBack: boolean): "none" | "settled" | "holds" {
  try {
    if (!existsSync(library.file)) return "none";
    return onLibrary(home, library, db => { const { state, tables } = movedIn(db, library, steps); return !tables.length ? "none" : state === "moved" && !heldBy(db, steps, wentBack) ? "settled" : "holds"; });
  } catch { return "holds"; }
}

/** What there is of the version before, what of its data came along in each space, and what keeps the rest of it from being cleared. */
export function earlierKept(home: string, record: PluginInstanceRecord, manifest: PluginManifest): PluginEarlierKept {
  const plugin: InstalledPlugin = { plugin_uuid: record.plugin_id, install_id: record.install_id }, steps = stepsOf(manifest), held: PluginEarlierKept["held"][number][] = [], spaces: PluginEarlierSpace[] = [];
  let unopened = 0;
  if (record.went_back === "is") held.push({ reason: "went_back" });
  for (const { partition_id, name, recycled } of steps.length ? spacesKept(home, plugin) : []) {
    if (!mayKnow(home, partition_id)) {
      const found = unseen(home, libraryOf(home, partition_id, plugin), steps, record.went_back === "was");
      if (found === "none") continue;
      unopened += 1;
      if (found === "holds") held.push({ reason: "not_open" });
      continue;
    }
    const space = { project_id: partition_id, name: spaceName({ project_id: partition_id, display_name: name }), ...(recycled ? { recycled: true as const } : {}) };
    try {
      const library = libraryOf(home, partition_id, plugin);
      if (!existsSync(library.file)) continue;
      onLibrary(home, library, db => {
        const found = movedIn(db, library, steps);
        if (!found.tables.length) return;
        spaces.push({ ...space, ...found });
        if (found.state !== "moved") held.push({ reason: "not_all_moved", project_id: partition_id });
        const why = heldBy(db, steps, record.went_back === "was");
        if (why) held.push({ ...why, project_id: partition_id });
      });
    } catch {
      spaces.push({ ...space, state: "unreadable", tables: [] });
      held.push({ reason: "unreadable", project_id: partition_id });
    }
  }
  const { previous } = record;
  return { ...(unopened ? { unopened } : {}), ...(previous ? { previous: { replaced_at: previous.replaced_at } } : {}), ...(record.went_back === "is" ? { went_back: true as const } : {}), spaces, held, clears: !held.length && (previous !== undefined || spaces.length > 0 || unopened > 0) };
}

/** Whether an old table that this version's steps copy from goes by numbers SQLite counts: one given out again after going back is another entry by the same number. */
export function countsEntries(manifest: PluginManifest): boolean {
  const declared = manifest.databases?.partition, steps = declared?.moved ?? [];
  if (!declared || !steps.length) return false;
  const { tables } = describeSqliteBaseline(declared);
  return steps.some(({ from, key }) => Object.entries(tables).some(([name, { columns }]) => fold(name) === fold(from) && columns.some(column => column.pk && fold(column.name) === fold(key) && /^integer$/iu.test(column.type))));
}

/** What the rows say that did not come along in one space: the first of each old table, for the person to read. */
export function rowsBehind(home: string, record: PluginInstanceRecord, manifest: PluginManifest, partition_id: string): PluginEarlierRows {
  const library = libraryOf(home, partition_id, { plugin_uuid: record.plugin_id, install_id: record.install_id });
  if (!mayKnow(home, partition_id) || !existsSync(library.file)) return { tables: [] };
  return onLibrary(home, library, db => ({ tables: stepsOf(manifest).flatMap(step => {
    const { places, rows } = rowsLeft(db, library, step);
    return places.length ? [{ table: step.from, left: places.length, rows: rows.map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => !(value instanceof Uint8Array)).map(([name, value]) => [name, typeof value === "bigint" ? String(value) : value as string | number | null]))) }] : [];
  }) }));
}

/** Empties these old tables in one connection's library. What was in them is written over, not only let go. */
export function emptyTables(db: SqliteDatabase, steps: readonly RowMove[], mayGo: () => void = () => undefined): void {
  db.exec("PRAGMA secure_delete = ON");
  // Nothing that stays refers to them, and they may refer to each other in any order.
  db.exec("PRAGMA foreign_keys = OFF");
  db.transaction(() => {
    mayGo();
    for (const name of new Set(steps.map(({ from }) => fold(from)))) if (hasTable(db, name)) db.prepare(`DELETE FROM ${quoted(name)}`).run();
  }).immediate();
  // Until then the log beside the file still has the pages as they were.
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}

/** Empties what is left of the version before in every space, and answers in which it did not: each is looked at once more in the transaction that empties it. */
export function clearEarlier(home: string, record: PluginInstanceRecord, manifest: PluginManifest, assertCurrent: () => void): PluginEarlierKept["held"] {
  const plugin: InstalledPlugin = { plugin_uuid: record.plugin_id, install_id: record.install_id }, steps = stepsOf(manifest), held: PluginEarlierKept["held"][number][] = [];
  for (const { partition_id } of steps.length ? spacesKept(home, plugin) : []) {
    assertCurrent();
    try {
      const library = libraryOf(home, partition_id, plugin);
      if (!existsSync(library.file)) continue;
      onLibrary(home, library, db => {
        const there = db as unknown as ReadOnly;
        emptyTables(db, steps, () => {
          const why = movedIn(there, library, steps).state !== "moved" ? { reason: "not_all_moved" as const } : heldBy(there, steps, record.went_back === "was");
          if (why) { held.push(mayKnow(home, partition_id) ? { ...why, project_id: partition_id } : { reason: "not_open" }); throw new Held(); }
        });
      }, true);
    } catch (error) { if (!(error instanceof Held)) held.push(mayKnow(home, partition_id) ? { reason: "unreadable", project_id: partition_id } : { reason: "not_open" }); }
  }
  return held;
}
class Held extends Error {}

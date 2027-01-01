import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import type { ActionErrorKind, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDefinition, type PluginHostServices, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, movedOperation, type RowMove } from "@molis-ai/molis-work-plugin-sdk";
import { isDifference, type StudioRehearsalFinding, type StudioRehearsalTold, type StudioSandboxCall, type StudioSandboxTables } from "@molis-ai/molis-work-plugin-studio";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { describeSqliteBaseline, describeSqliteSchema, openSqliteConnection, readSqliteStore, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { DECLARED_SERVICES, hostServiceEffect } from "../plugin-callers.js";
import { openReads } from "../plugin-holdings.js";
import { requestKeys } from "../plugin-requests.js";
import { leavesRoom } from "../room-reach.js";
import { bareCopy, copyAgain, type PluginCopy } from "./sandbox-copy.js";
import { raced, type SandboxPlugin, SandboxSpace } from "./sandbox-space.js";

// A version tried in the installed one's place on a copy of what that one keeps in one space (S-studio-sandbox-contained). Both are asked the
// same, and what they answer is held against each other here, in memory. What leaves is of two kinds: findings, in which nothing is of the
// person's (`StudioRehearsalFinding`), and beside them what the entries say (`told`), for the person's own page.

/** How long one read may take: one that comes to no answer is no answer, and whoever waits for this hears so. */
const READ_MS = 30_000;
/** Between the two times the installed version is asked: what it tells to the second is then told apart by itself. */
const TOLD_BY_THE_SECOND_MS = 1_100;
/** So many of them are named by their place. */
const NAMED = 20;

export type RehearsedFinding = StudioRehearsalFinding & { readonly told?: readonly StudioRehearsalTold[] };
export interface RehearsedSpace { readonly findings: readonly RehearsedFinding[]; readonly started_ms?: number }

export interface RehearsalOptions {
  readonly installed: PluginDefinition;
  readonly next: PluginDefinition;
  readonly install_id: string;
  readonly buildUuid: string;
  readonly locale: string | null;
  /** A new empty folder for another copy. */
  folder(): string;
  /** Takes a folder away again, once nothing runs on it. */
  discard(folder: string): void;
  readonly tables?: StudioSandboxTables;
  readonly signal?: AbortSignal;
}

// ---- what a read answers ---------------------------------------------------------------------------------------------------------------

type Entry = Record<string, unknown>;
interface Answer {
  /** Its lists of records, by where they stand; a list that comes in pages is one. */
  readonly lists: ReadonlyMap<string, readonly Entry[]>;
  /** All it says outside them. */
  readonly rest: ReadonlyMap<string, unknown>;
  /** Not all of it was read. */
  readonly unfinished?: true;
}
type Answers = ReadonlyMap<string, Answer | { readonly refused: ActionErrorKind }>;
const answered = (answer: Answer | { readonly refused: ActionErrorKind } | undefined): answer is Answer => answer !== undefined && "lists" in answer;

const isRecords = (value: unknown): value is Entry[] => Array.isArray(value) && value.every(isRecord);

function answerOf(pages: readonly unknown[], unfinished: boolean): Answer {
  const lists = new Map<string, Entry[]>(), rest = new Map<string, unknown>();
  for (const [index, page] of pages.entries()) {
    const look = (value: unknown, at: string): void => {
      if (isRecords(value)) { const list = lists.get(at); if (list) for (const one of value) list.push(one); else lists.set(at, [...value]); }
      else if (isRecord(value)) for (const [key, one] of Object.entries(value)) look(one, at ? `${at}.${key}` : key);
      // Where the next page begins is told in the version's own way.
      else if (index === 0 && at !== "next_cursor") rest.set(at, value);
    };
    look(page, "");
  }
  return { lists, rest, ...(unfinished ? { unfinished: true } : {}) };
}

/** Whether all that was said is said still. What is said besides is no difference: a version may well tell more. */
function stillSays(now: unknown, before: unknown): boolean {
  if (before === null || before === undefined) return now === null || now === undefined;
  if (Array.isArray(before)) return Array.isArray(now) && now.length === before.length && before.every((one, index) => stillSays(now[index], one));
  if (isRecord(before)) return isRecord(now) && Object.entries(before).every(([key, one]) => stillSays(now[key], one));
  return Object.is(now, before);
}

/** The ids of the rows that were there: an entry that names one of them is that row's. */
type Ids = ReadonlySet<unknown>;
/**
 * What entries are known by in both: of the fields in which no two of either are the same, one that names the rows they are of, and else the one
 * by which most are found again.
 */
function knownBy(before: readonly Entry[], now: readonly Entry[], ids: Ids): string | undefined {
  const own = (entries: readonly Entry[], field: string): Set<unknown> | undefined => {
    const said = new Set(entries.map(entry => entry[field]));
    return said.size === entries.length && [...said].every(one => typeof one === "string" || typeof one === "number") ? said : undefined;
  };
  let best: { readonly field: string; readonly names: boolean; readonly found: number } | undefined;
  for (const field of Object.keys(before[0] ?? {})) {
    const had = own(before, field), has = had && own(now, field);
    if (!has) continue;
    const names = [...had].every(one => ids.has(one)), found = [...had].filter(one => has.has(one)).length;
    if (found && (!best || (names === best.names ? found > best.found : names))) best = { field, names, found };
  }
  return best?.field;
}

/** What the installed version says otherwise when it is asked twice, or after it was started again: of a list, by the field. Nothing of it is held against the next version. */
type Unsteady = ReadonlySet<string>;
const spot = (capability_id: string, at: string, field = "") => JSON.stringify([capability_id, at, field]);

/** Names the Manifest declares for what the action answers. Any other name in an answer may be content, a record kept by its title among them. */
function declaredFields(manifest: PluginManifest, capability_id: string): ReadonlySet<string> {
  const names = new Set<string>();
  const look = (schema: unknown): void => {
    if (!isRecord(schema)) return;
    if (isRecord(schema.properties)) for (const name of Object.keys(schema.properties)) names.add(name);
    for (const inner of Object.values(schema)) if (Array.isArray(inner)) inner.forEach(look); else look(inner);
  };
  look(manifest.actions?.find(action => action.capability_id === capability_id)?.action.output_schema);
  return names;
}

const places = (indexes: readonly number[]) => ({ count: indexes.length, at: indexes.slice(0, NAMED).map(index => index + 1) });

/** Lists whose entries nothing tells apart: each is met by one that says the same, and what is left on both sides changed, or came or went. */
function compareUnnamed(capability_id: string, before: readonly Entry[], now: readonly Entry[]): RehearsedFinding[] {
  const fields = [...new Set(before.flatMap(entry => Object.keys(entry)))], said = (entry: Entry) => JSON.stringify(fields.map(field => entry[field] ?? null));
  const there = new Map<string, Entry[]>(), gone: number[] = [];
  for (const entry of now) { const key = said(entry); there.set(key, [...there.get(key) ?? [], entry]); }
  for (const [index, entry] of before.entries()) if (!there.get(said(entry))?.pop()) gone.push(index);
  const more = [...there.values()].flat(), told = gone.slice(0, NAMED).map((index, at) => ({ before: before[index], ...(gone.length === more.length ? { after: more[at] } : {}) }));
  if (gone.length && gone.length === more.length) return [{ code: "entries-changed", capability_id, ...places(gone), told }];
  return [...(gone.length ? [{ code: "entries-gone", capability_id, ...places(gone), told } as const] : []), ...(more.length ? [{ code: "entries-added", capability_id, count: more.length, told: more.slice(0, NAMED).map(after => ({ after })) } as const] : [])];
}

function compareLists(capability_id: string, at: string, before: readonly Entry[], now: readonly Entry[], { unsteady, ids }: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const field = knownBy(before, now, ids);
  if (field === undefined && before.length && now.length) return compareUnnamed(capability_id, before, now);
  const found = new Map(now.map((entry, index) => [field === undefined ? index : entry[field], entry]));
  const gone: number[] = [], changed: number[] = [], fields = new Set<string>(), told: StudioRehearsalTold[] = [], met = new Set<Entry>();
  for (const [index, entry] of before.entries()) {
    const same = field === undefined ? undefined : found.get(entry[field]);
    if (!same) { gone.push(index); continue; }
    met.add(same);
    const other = Object.keys(entry).filter(name => !unsteady.has(spot(capability_id, at, name)) && !stillSays(same[name], entry[name]));
    if (!other.length) continue;
    changed.push(index);
    for (const name of other) if (declared.has(name)) fields.add(name);
    if (told.length < NAMED) told.push({ before: entry, after: same });
  }
  const more = now.filter(entry => !met.has(entry));
  return [
    ...(gone.length ? [{ code: "entries-gone", capability_id, ...places(gone), told: gone.slice(0, NAMED).map(index => ({ before: before[index] })) } as const] : []),
    ...(more.length ? [{ code: "entries-added", capability_id, count: more.length, told: more.slice(0, NAMED).map(after => ({ after })) } as const] : []),
    ...(changed.length ? [{ code: "entries-changed", capability_id, ...places(changed), ...(fields.size ? { fields: [...fields] } : {}), told } as const] : []),
  ];
}

/** What the installed version said, what it says otherwise from one time to the next, and the rows it said it of. */
interface Told { readonly answers: Answers; readonly unsteady: Unsteady; readonly ids: Ids; readonly reminders: readonly boolean[]; /** Lists that are longer or shorter once it is started again. */ readonly restless: ReadonlySet<string> }

function compareAnswers(capability_id: string, before: Answer, now: Answer, told: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const { unsteady } = told;
  const findings: RehearsedFinding[] = [];
  if ([...before.lists.keys()].some(at => unsteady.has(spot(capability_id, at)))) findings.push({ code: "read-not-compared", capability_id });
  for (const [at, entries] of before.lists) {
    if (unsteady.has(spot(capability_id, at))) continue;
    const own = told.restless.has(spot(capability_id, at)), again = now.lists.get(at) ?? [];
    // Where the installed one adds to a list at each start, only what was there before either of them started is held against the other.
    if (own) {
      const there = entries.filter(entry => Object.values(entry).some(value => told.ids.has(value)));
      if (entries.length && !there.length) findings.push({ code: "read-not-compared", capability_id });
      findings.push(...compareLists(capability_id, at, there, again, told, declared).filter(({ code }) => code !== "entries-added"));
    }
    else findings.push(...compareLists(capability_id, at, entries, again, told, declared));
  }
  const other = [...before.rest].filter(([at, value]) => !unsteady.has(spot(capability_id, at)) && !stillSays(now.rest.get(at) ?? now.lists.get(at), value));
  if (other.length) {
    const fields = [...new Set(other.flatMap(([at]) => at.split(".").slice(-1)))].filter(name => declared.has(name));
    findings.push({ code: "figures-changed", capability_id, count: other.length, ...(fields.length ? { fields } : {}), told: other.slice(0, NAMED).map(([at, value]) => ({ before: value, after: now.rest.get(at) })) });
  }
  if (before.unfinished || now.unfinished) findings.push({ code: "read-unfinished", capability_id });
  return findings;
}

/** What it said the first time and not the second. */
function unsteadyIn(first: Answers, second: Answers, ids: Ids): Unsteady {
  const unsteady = new Set<string>();
  for (const [id, before] of first) {
    const now = second.get(id);
    if (!answered(before) || !answered(now)) continue;
    for (const [at, value] of before.rest) if (!stillSays(now.rest.get(at), value)) unsteady.add(spot(id, at));
    for (const [at, entries] of before.lists) {
      const again = now.lists.get(at) ?? [];
      if (stillSays(again, entries)) continue;
      const field = knownBy(entries, again, ids), found = new Map(again.map(entry => [entry[field!], entry]));
      if (again.length !== entries.length || entries.length && (field === undefined || entries.some(entry => !found.has(entry[field])))) { unsteady.add(spot(id, at)); continue; }
      for (const entry of entries) for (const [name, value] of Object.entries(entry)) if (!stillSays(found.get(entry[field!])![name], value)) unsteady.add(spot(id, at, name));
    }
  }
  return unsteady;
}

// ---- what is in the library ------------------------------------------------------------------------------------------------------------

/** SQLite takes `Entries` and `entries` for one table, and folds only ASCII letters. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());
const hasTable = (db: { prepare(sql: string): { all(): unknown[] } }, name: string): boolean => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).some(table => fold(table.name) === fold(name));
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** The hops both versions declare. One the next version leaves out is still a hop: a space that never ran the installed version has all of it before it. */
const hopsOf = (...manifests: readonly PluginManifest[]): RowMove[] => [...new Map(manifests.flatMap(({ databases }) => databases?.partition?.moved ?? [])
  .map(hop => [movedOperation(hop), hop])).values()];

interface Library { readonly file: string; readonly partition_id: string; readonly plugin_uuid: string }
/** The ids a hop has a record of (`moveRows`). */
const recorded = (db: Parameters<Parameters<typeof readSqliteStore>[1]>[0], { partition_id, plugin_uuid }: Library, hop: RowMove, ids: readonly string[]) => requestKeys(db as unknown as Parameters<typeof requestKeys>[0], partition_id, plugin_uuid, movedOperation(hop), ids);

/** A name for the id beside all of a row's own columns. */
const ROW_ID = "molis_row_id";
/** The rows of an old table that are not in the one they go to: without a record, or with a new one and no row for it. */
function rowsLeft(library: Library, before: Library, hops: readonly RowMove[]): RehearsedFinding[] {
  if (!existsSync(library.file)) return [];
  return readSqliteStore(library.file, db => hops.flatMap((hop): RehearsedFinding[] => {
    if (!hasTable(db, hop.from)) return [];
    const ids = db.prepare(`SELECT ${quoted(hop.key)} AS id FROM ${quoted(hop.from)}`).all().map(row => String(row.id));
    const done = recorded(db, library, hop, ids), had = readSqliteStore(before.file, old => recorded(old, before, hop, ids)), met = new Set<string>();
    const there = hasTable(db, hop.to) ? new Set(db.prepare(`SELECT ${quoted(hop.to_key)} AS id FROM ${quoted(hop.to)}`).all().map(row => String(row.id))) : new Set<string>();
    const left: number[] = [], rows: Entry[] = [];
    let index = -1;
    for (const { [ROW_ID]: named, ...row } of db.prepare(`SELECT ${quoted(hop.key)} AS ${quoted(ROW_ID)}, * FROM ${quoted(hop.from)} ORDER BY ${quoted(hop.key)}`).iterate()) {
      const id = String(named), again = met.has(id);
      index += 1;
      met.add(id);
      // One record is one row's: of two by the same id, one came along.
      if (!again && done.has(id) && (had.has(id) || there.has(id))) continue;
      left.push(index);
      if (rows.length < NAMED) rows.push({ ...row });
    }
    const empty = Object.keys(rows[0] ?? {}).filter(column => rows.every(row => row[column] === null || row[column] === ""));
    return left.length ? [{ code: "rows-left", table: hop.from, to: hop.to, ...places(left), ...(empty.length ? { fields: empty } : {}), told: rows.map(row => ({ before: row })) }] : [];
  }));
}

/** Old tables in which the version wrote: the installed one, back in its place, would not find them as they were. */
function oldTablesWritten(library: Library, before: Library, hops: readonly RowMove[]): RehearsedFinding[] {
  const db = openSqliteConnection(library.file, { readonly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS before").run(before.file);
    const had = readSqliteStore(before.file, old => new Set(hops.flatMap(({ from }) => hasTable(old, from) ? [from] : [])));
    return [...had].flatMap((from): RehearsedFinding[] => {
      if (!hasTable(db, from)) return [];
      const table = quoted(from), { count } = db.prepare(`SELECT (SELECT count(*) FROM (SELECT * FROM before.${table} EXCEPT SELECT * FROM main.${table}))
        + (SELECT count(*) FROM (SELECT * FROM main.${table} EXCEPT SELECT * FROM before.${table})) AS count`).get() as { count: number };
      return count ? [{ code: "old-table-written", table: from, count }] : [];
    });
  } finally { db.close(); }
}

/**
 * Tables that were there and are not as this version declares them. Nobody changes a table that is there, the platform no more than the plugin:
 * a column it counts on is not there, or one it no longer fills must still be filled.
 */
function columnsUndone({ file }: Library, { databases }: PluginManifest): RehearsedFinding[] {
  const declared = databases?.partition;
  if (!declared || !existsSync(file)) return [];
  const has = Object.fromEntries(Object.entries(readSqliteStore(file, db => describeSqliteSchema(db).tables)).map(([name, shape]) => [fold(name), shape]));
  return Object.entries(describeSqliteBaseline(declared).tables).flatMap(([table, { columns }]): RehearsedFinding[] => {
    const here = has[fold(table)]?.columns ?? columns, named = new Set(here.map(({ name }) => fold(name))), wanted = new Set(columns.map(({ name }) => fold(name)));
    const fields = columns.flatMap(({ name }) => named.has(fold(name)) ? [] : [name]).concat(here.flatMap(({ name, notnull, default: fallback, pk }) => !wanted.has(fold(name)) && notnull && fallback === null && !pk ? [name] : []));
    return fields.length ? [{ code: "columns-undone", table, fields }] : [];
  });
}

/** Runs on the copy's library while no version does. */
function onLibrary<T>(file: string, work: (db: SqliteDatabase) => T): T {
  const db = openSqliteConnection(file, { fileMustExist: true });
  try { return work(db); } finally { db.close(); }
}

const onlyKey = (columns: readonly { readonly name: string; readonly pk: number }[]) => { const keys = columns.filter(({ pk }) => pk); return keys.length === 1 ? keys[0]!.name : undefined; };

/** The tables of a library, and the ids of their rows. */
function rowsOf({ file }: Library): { readonly tables: ReadonlySet<string>; readonly ids: Ids } {
  if (!existsSync(file)) return { tables: new Set(), ids: new Set() };
  return readSqliteStore(file, db => {
    const { tables } = describeSqliteSchema(db);
    return { tables: new Set(Object.keys(tables)), ids: new Set(Object.entries(tables).flatMap(([table, { columns }]) => { const key = onlyKey(columns); return key ? db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)}`).all().map(row => row.id) : []; })) };
  });
}

interface TakenOut { readonly table: string; readonly key: string; readonly id: string | number }

/** Takes a row out, and first all that refers to it, as the plugin itself would have to. Throws where it is refused all the same. */
function takeOut(db: SqliteDatabase, shapes: ReturnType<typeof describeSqliteSchema>["tables"], { table, key, id }: TakenOut, going = new Set<string>()): void {
  const mark = JSON.stringify([fold(table), id]);
  if (going.has(mark)) return;
  going.add(mark);
  for (const [child, { columns, foreign_keys }] of Object.entries(shapes)) for (const { table: to, from } of foreign_keys) {
    if (fold(to) !== fold(table)) continue;
    const own = onlyKey(columns);
    if (own) for (const row of db.prepare(`SELECT ${quoted(own)} AS id FROM ${quoted(child)} WHERE ${quoted(from)} = ?`).all(id) as { id: string | number }[]) takeOut(db, shapes, { table: child, key: own, id: row.id }, going);
    else db.prepare(`DELETE FROM ${quoted(child)} WHERE ${quoted(from)} = ?`).run(id);
  }
  db.prepare(`DELETE FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).run(id);
}

/**
 * Takes one entry out of each table the version made and filled from what was there before, as the person might. Told by the id, which is one of an
 * old row's, whether or not the version declares where its rows go, and is another one in each table: one table may be filled from the next, and gives
 * back only what it has still. A table that a declared step starts from is an old one, which nobody takes anything out of any more. `stuck`: the tables
 * that let none go, or have no other left.
 */
function takeOneOut(library: Library, before: Library, hops: readonly RowMove[], { databases }: PluginManifest): { readonly out: readonly TakenOut[]; readonly stuck: readonly string[] } {
  const had = rowsOf(before), old = new Set([...had.tables, ...hops.map(({ from }) => from)].map(fold)), declared = databases?.partition ? describeSqliteBaseline(databases.partition).tables : {}, stuck: string[] = [], used = new Set<string | number>();
  return { stuck, out: onLibrary(library.file, db => {
    // What refers to what is read from the library: a table that was there keeps the columns it had, whatever the version declares for it.
    const { tables: here } = describeSqliteSchema(db);
    const made = Object.entries(declared).flatMap(([table, { columns }]) => {
      const key = onlyKey(columns);
      if (!key || old.has(fold(table)) || !hasTable(db, table)) return [];
      const ids = db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)}`).all().map(row => (row as { id: string | number }).id).filter(one => had.ids.has(one));
      return ids.length ? [{ table, key, ids }] : [];
    });
    // The one with the fewest to choose from chooses first, and each takes one that nothing refers to where there is one.
    return made.sort((one, other) => one.ids.length - other.ids.length).flatMap(({ table, key, ids }) => {
      const held = new Set(Object.entries(here).flatMap(([child, { foreign_keys }]) => foreign_keys.filter(({ table: to }) => fold(to) === fold(table))
        .flatMap(({ from }) => db.prepare(`SELECT DISTINCT ${quoted(from)} AS id FROM ${quoted(child)}`).all().map(row => (row as { id: string | number }).id))));
      const free = ids.filter(one => !used.has(one)), id = free.find(one => !held.has(one)) ?? free[0];
      if (id === undefined) { stuck.push(table); return []; }
      used.add(id);
      try { db.transaction(() => takeOut(db, here, { table, key, id })).immediate(); return [{ table, key, id }]; } catch { stuck.push(table); return []; }
    });
  }) };
}

/** Entries that were in a list and are not, by the ids of what was taken out. */
const missing = (before: Answers, now: Answers, out: readonly TakenOut[]): readonly { readonly capability_id: string; readonly at: string; readonly id: string | number }[] => {
  const ids = new Set(out.map(({ id }) => id)), named = (entries: readonly Entry[]) => new Set(entries.flatMap(entry => Object.values(entry).filter(value => ids.has(value as string | number))));
  return [...before].flatMap(([capability_id, answer]) => { const again = now.get(capability_id); return !answered(answer) || !answered(again) ? []
    : [...answer.lists].flatMap(([at, entries]) => { const left = named(again.lists.get(at) ?? []); return [...named(entries)].filter(id => !left.has(id)).map(id => ({ capability_id, at, id: id as string | number })); }); });
};

const UNIQUE = new Set([1555, 2067, 2579]);
/** Whether a table refuses a copy of one of its rows under an id of its own, as a new entry would be. Refused for being like that one, it says nothing. */
function refusesOneMore(db: SqliteDatabase, table: string, key: string): boolean {
  const columns = (db.prepare(`PRAGMA table_xinfo(${quoted(table)})`).all() as { name: string; hidden: number }[]).filter(({ hidden }) => !hidden).map(({ name }) => name);
  const last = db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)} ORDER BY ${quoted(key)} DESC LIMIT 1`).get() as { id: unknown } | undefined;
  if (!last || !columns.includes(key)) return false;
  const id = typeof last.id === "string" ? randomUUID() : typeof last.id === "number" ? last.id + 1 : undefined;
  if (id === undefined) return false;
  db.exec("BEGIN");
  try {
    db.prepare(`INSERT INTO ${quoted(table)} (${columns.map(quoted).join(", ")}) SELECT ${columns.map(column => column === key ? "?" : quoted(column)).join(", ")} FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).run(id, last.id as string | number);
    return false;
  } catch (error) { return !UNIQUE.has((error as { errcode?: number }).errcode ?? 0); }
  // A constraint that ends the transaction itself leaves none to end.
  finally { if (db.inTransaction) db.exec("ROLLBACK"); }
}

// ---- the versions on a copy ------------------------------------------------------------------------------------------------------------

type Had = Awaited<ReturnType<StudioSandboxTables["had"]>>;
/** `short`: reads it may answer otherwise outside a copy. `had`: how far it is with each of the tables the person handed over. */
interface ToldOnCopy extends Told { readonly short: ReadonlySet<string>; readonly had: Had }
/** The platform's services that a copy has. Of all others, and of this computer, it has none (S-studio-sandbox-contained). */
const ON_A_COPY: ReadonlySet<string> = new Set(["storage:private", "notifications:write"]);
const missingOnCopy = (permission: string): boolean => !ON_A_COPY.has(permission) && (hostServiceEffect(permission) !== undefined || DECLARED_SERVICES.has(permission) || leavesRoom(permission));
/** Whether an action says itself that it wants what a copy has not: a service of the platform's, or another plugin, without which the platform does not run it. */
function wantsMore({ actions = [] }: PluginManifest, capability_id: string, asked: readonly string[] = []): boolean {
  const action = actions.find(one => one.capability_id === capability_id)?.action;
  if (!action) return asked.length > 0;
  return action.permissions.some(missingOnCopy) || !!action.required_roles?.length
    || !!action.required_actions?.some(one => !asked.includes(one.capability_id) && wantsMore({ actions } as PluginManifest, one.capability_id, [...asked, capability_id]));
}
/** Services that an action names when it uses them (`permissions`), or that only a change uses: that a plugin took one up as it started, and it was not there, says nothing of its reads. */
const NAMED_WHERE_USED: ReadonlySet<string> = new Set<keyof PluginHostServices>(["model", "materials", "connections", "agents", "vcs", "imageGeneration", "terminal", "background", "events", "sync", "notifications"]);
/** What the person can read without giving it anything and no copy can tell: it asks a model, or reaches beyond this computer. */
function neverAsked(manifest: PluginManifest): string[] {
  const asked = new Set(openReads(manifest));
  return (manifest.actions ?? []).filter(({ capability_id, operation, action }) => operation === "query" && action.effect === "read" && !asked.has(capability_id)
    && !(action.input_schema as { readonly required?: readonly unknown[] } | undefined)?.required?.length).map(({ capability_id }) => capability_id);
}
/** Its own code may read this computer's files or use its network, and a copy lets it do neither. Nothing says when it wanted to. */
export const reachesComputer = ({ local_access }: PluginManifest): boolean => !!(local_access?.files || local_access?.network);

/** A version running on a copy. */
class OnCopy {
  readonly #space: SandboxSpace;
  #plugin!: SandboxPlugin;
  /**
   * What it was asked for that wanted something a copy has not: the action says so, or it was looked for and not found. That it did not answer, or what
   * it answered without, is then the copy's doing.
   */
  readonly short = new Set<string>();
  /** What it looked for as it last started and did not find. */
  lacked: readonly string[] = [];
  /** It looked as it started, and may go by that in all it says. */
  #startedShort = false;
  constructor(private readonly copy: PluginCopy, private readonly options: RehearsalOptions) {
    this.#space = new SandboxSpace({ data: copy.home, buildUuid: options.buildUuid, copyOf: { partition_id: copy.space.partition_id, install_id: options.install_id }, changed: () => undefined });
  }

  async start(definition: PluginDefinition, meanwhile?: () => void): Promise<void> {
    this.options.signal?.throwIfAborted();
    try { this.#plugin = await raced(this.#plugin ? this.#space.replace(this.#plugin, definition, meanwhile) : this.#space.start(definition), this.options.signal); }
    finally { this.lacked = this.#space.lacked(); }
    this.#startedShort = this.lacked.some(name => !NAMED_WHERE_USED.has(name));
  }

  close(): Promise<void> { return this.#space.close(); }

  /** One call. What it is refused with is the plugin's own to word, so no more than its kind is told. */
  async #ask(capability_id: string, input: unknown): Promise<{ readonly output: unknown } | { readonly refused: ActionErrorKind }> {
    const { signal, locale } = this.options, limit = AbortSignal.timeout(READ_MS), either = signal ? AbortSignal.any([signal, limit]) : limit;
    const { manifest } = this.#plugin.definition;
    try { return { output: await raced(this.#space.call(manifest, { capability_id, input }, locale, either), either) }; }
    catch (error) {
      signal?.throwIfAborted();
      return { refused: limit.aborted ? "timeout" : actionErrorKind(error) };
    } finally { if (this.#space.lacked().length || this.#startedShort || wantsMore(manifest, capability_id)) this.short.add(capability_id); }
  }

  /** Every read that needs nothing to be told, to its last page. */
  async answers(only?: ReadonlySet<string>): Promise<Answers> {
    const { manifest } = this.#plugin.definition, all = new Map<string, Answer | { readonly refused: ActionErrorKind }>();
    for (const capability_id of openReads(manifest)) {
      if (only && !only.has(capability_id)) continue;
      const pages: unknown[] = [], seen = new Set<string>(), paged = Object.hasOwn((manifest.actions!.find(action => action.capability_id === capability_id)!.action.input_schema as ActionSchema & { properties?: object }).properties ?? {}, "cursor");
      let cursor: string | undefined, refused: ActionErrorKind | undefined, unfinished = false;
      do {
        const said = await this.#ask(capability_id, cursor === undefined ? {} : { cursor });
        if ("refused" in said) { refused = said.refused; break; }
        pages.push(said.output);
        const next = isRecord(said.output) ? said.output.next_cursor : undefined;
        cursor = typeof next === "string" ? next : undefined;
        if (cursor !== undefined && (!paged || seen.has(cursor))) { unfinished = true; break; }
        if (cursor !== undefined) seen.add(cursor);
      } while (cursor !== undefined);
      all.set(capability_id, refused && !pages.length ? { refused } : answerOf(pages, unfinished || refused !== undefined));
    }
    return all;
  }

  /** Which of the reminders that have not come yet it still speaks for. Its own work (`work`) and what waits for a change is not begun here. */
  async reminders(): Promise<readonly boolean[]> {
    const { copy: { home, space: { partition_id } }, options: { install_id } } = this, due = openDueRegistry(home), entries = [];
    try {
      for (let cursor: string | undefined; ;) {
        const page = due.entries({ partition_id, install_id, source: "plugin", ...(cursor ? { cursor } : {}) });
        entries.push(...page.items);
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
    } finally { due.close(); }
    const { contribution, definition: { manifest } } = this.#plugin, spoken: boolean[] = [];
    for (const { entry_key, due_at, work } of entries) {
      if (work || entry_key === OVERVIEW_REFRESH_ENTRY_KEY) continue;
      const { signal } = this.options, limit = AbortSignal.timeout(READ_MS), either = signal ? AbortSignal.any([signal, limit]) : limit;
      const told = await raced(Promise.resolve(outsidePluginAction(() => contribution.onDue?.({ entry_key, due_at, source: "plugin", late: false, delivered_at: new Date().toISOString() },
        { project_id: partition_id, plugin_id: manifest.plugin_uuid, install_id, signal: either, beforeEffect: () => either.throwIfAborted() }))), either).catch(() => { signal?.throwIfAborted(); return undefined; });
      spoken.push(Boolean(told?.reminder));
    }
    return spoken;
  }

  readonly #import = async (capability_id: string, input: unknown): Promise<StudioSandboxCall> => {
    const said = await this.#ask(capability_id, input);
    return "refused" in said ? { ok: false, invalidated: [], error: { code: said.refused, text: said.refused } } : { ok: true, output: said.output, invalidated: [] };
  };
  /** How far it is with each of the tables the person handed to this draft. */
  async had(): Promise<Had> { return await this.options.tables?.had(this.#import) ?? []; }
  /** Whether it knows all of them that the installed version `had`, and takes a row more of each. */
  async importsRefused(had: Had): Promise<readonly RehearsedFinding[]> { return await this.options.tables?.oneMore(this.#import, had) ?? []; }
}

const sizes = (answers: Answers) => new Map([...answers].flatMap(([id, answer]) => answered(answer) ? [...answer.lists].map(([at, entries]) => [spot(id, at), entries.length] as const) : []));
/** The lists that are longer or shorter than they were. */
const resized = (before: Answers, now: Answers): string[] => { const again = sizes(now); return [...sizes(before)].flatMap(([at, size]) => again.get(at) === size ? [] : [at]); };

/** What the installed version says of what is there, asked on a copy of its own; undefined where it does not start on it. */
async function saysNow(copy: PluginCopy, options: RehearsalOptions): Promise<ToldOnCopy | undefined> {
  const own = await copyAgain(copy, options.folder()), here = new OnCopy(own, options);
  try {
    try { await here.start(options.installed); } catch { options.signal?.throwIfAborted(); return undefined; }
    const answers = await here.answers(), { ids } = rowsOf({ file: copy.library, partition_id: copy.space.partition_id, plugin_uuid: options.installed.manifest.plugin_uuid });
    await pause(TOLD_BY_THE_SECOND_MS, undefined, options.signal ? { signal: options.signal } : {});
    const unsteady = unsteadyIn(answers, await here.answers(), ids);
    let restless: ReadonlySet<string> = new Set();
    try { await here.start(options.installed); restless = new Set(resized(answers, await here.answers())); } catch { options.signal?.throwIfAborted(); }
    return { answers, ids, unsteady, restless, reminders: await here.reminders(), short: here.short, had: await here.had() };
  } finally { await here.close(); options.discard(own.home); }
}

/** Whether SQLite itself finds the library whole. */
function readable(file: string): boolean {
  try { return !existsSync(file) || readSqliteStore(file, db => (db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: unknown } | undefined)?.quick_check === "ok"); } catch { return false; }
}

/** How a version started on a copy, and what it looked for meanwhile that no copy has. */
export interface StartOnCopy { readonly starts: boolean; readonly lacked: readonly string[] }
/** Starts a version on what is in `home`, a copy of one space. */
export async function startOn(home: string, definition: PluginDefinition, { partition_id, install_id, signal }: { readonly partition_id: string; readonly install_id: string; readonly signal?: AbortSignal | undefined }): Promise<StartOnCopy> {
  const space = new SandboxSpace({ data: home, buildUuid: definition.manifest.plugin_uuid, copyOf: { partition_id, install_id }, changed: () => undefined });
  try {
    const starts = await raced(space.start(definition), signal).then(() => true, () => { signal?.throwIfAborted(); return false; });
    return { starts, lacked: space.lacked() };
  } finally { await space.close(); }
}
/**
 * Whether that it did not start may be the copy's doing: it looked for something the person's own space has. What it takes up at every start,
 * as it did where it `started`, and names where it uses it is no reason.
 */
export const wantedMore = ({ lacked }: StartOnCopy, started: StartOnCopy): boolean => lacked.some(name => !NAMED_WHERE_USED.has(name) || !started.lacked.includes(name));

/** Whether the copy may be why the next version did not start on it, having looked for what it `lacked`: it may then start in the person's own space all the same. */
async function copyMayBeWhy(copy: PluginCopy, lacked: readonly string[], { next, install_id, folder, discard, signal }: RehearsalOptions): Promise<boolean> {
  if (copy.files_left_out || reachesComputer(next.manifest)) return true;
  if (!lacked.length) return false;
  const bare = bareCopy(copy, next.manifest.plugin_uuid, folder());
  try {
    const started = await startOn(bare, next, { partition_id: copy.space.partition_id, install_id, signal });
    return !started.starts || wantedMore({ starts: false, lacked }, started);
  } finally { discard(bare); }
}

/** Tries the next version in the installed one's place on copies of one space's, and that one back in its own. `copy` is left as it is. */
export async function rehearseOn(copy: PluginCopy, options: RehearsalOptions): Promise<RehearsedSpace> {
  const { installed, next, signal } = options, findings: RehearsedFinding[] = copy.files_left_out ? [{ code: "files-left-out" }] : [];
  const before = await saysNow(copy, options);
  if (!before) findings.push({ code: readable(copy.library) ? "installed-does-not-start" : "installed-unreadable" });
  const own = await copyAgain(copy, options.folder()), here = new OnCopy(own, options);
  const kept: Library = { file: copy.library, partition_id: copy.space.partition_id, plugin_uuid: next.manifest.plugin_uuid }, library: Library = { ...kept, file: own.library };
  const hops = hopsOf(installed.manifest, next.manifest), kepts = existsSync(kept.file);
  const ended = (more: readonly RehearsedFinding[] = [], started_ms?: number): RehearsedSpace => ({ findings: [...findings, ...more], ...(started_ms === undefined ? {} : { started_ms }) });
  const again = async (meanwhile?: () => void): Promise<boolean> => { try { await here.start(next, meanwhile); return true; } catch { signal?.throwIfAborted(); return false; } };
  try {
    const began = performance.now();
    try { await here.start(next); }
    catch (error) {
      signal?.throwIfAborted();
      const kind = actionErrorKind(error);
      // Where the installed one does not start either, that this one does not is no fault of its own that could be told. Held back there, neither was ever to start on it until now.
      return ended((before || copy.space.held_back) && !await copyMayBeWhy(copy, here.lacked, options) ? [{ code: "start-failed", kind }, ...(kepts ? rowsLeft(library, kept, hops) : [])] : [{ code: "start-untold", kind }]);
    }
    const started_ms = Math.round(performance.now() - began), now = await here.answers();
    if (before) {
      const told = [...before.answers].filter((one): one is [string, Answer] => answered(one[1])), offered = new Set(next.manifest.actions?.map(({ capability_id }) => capability_id));
      if (!told.length) findings.push({ code: "nothing-to-compare" });
      // What either was short of on a copy it has in the person's own space: what they say here does not tell what they say there.
      const short = (id: string) => before.short.has(id) || here.short.has(id), computer = [installed, next].some(({ manifest }) => reachesComputer(manifest));
      const untold = new Set([...[...before.answers.keys()].filter(id => computer || short(id)), ...neverAsked(installed.manifest).filter(id => offered.has(id))]);
      for (const [id, answer] of before.answers) if (!answered(answer) && !untold.has(id)) findings.push({ code: "read-unanswered", capability_id: id, kind: answer.refused });
      for (const [id, answer] of told) {
        const said = now.get(id);
        if (!said) findings.push({ code: offered.has(id) ? "read-not-compared" : "read-gone", capability_id: id });
        // A figure made without what it is made of is no figure of either: nobody could mend that it is another one.
        else if (answered(said)) findings.push(...compareAnswers(id, answer, said, before, declaredFields(next.manifest, id)).filter(({ code }) => code !== "figures-changed" || !short(id)));
        else if (!here.short.has(id) && !reachesComputer(next.manifest)) findings.push({ code: "read-failed", capability_id: id, kind: said.refused });
      }
      for (const id of untold) if (!findings.some(({ code, capability_id }) => code === "read-not-compared" && capability_id === id)) findings.push({ code: "read-not-compared", capability_id: id });
    }
    if (kepts) findings.push(...rowsLeft(library, kept, hops), ...oldTablesWritten(library, kept, hops), ...columnsUndone(library, next.manifest));

    // Started again, it has what it had. What the installed one does at each start as well is no news.
    if (!await again()) return ended([{ code: "restart-changed" }], started_ms);
    const second = await here.answers(), other = resized(now, second).filter(at => !before?.restless.has(at)).map(at => (JSON.parse(at) as [string])[0]);
    findings.push(...[...new Set(other)].map(capability_id => ({ code: "restart-changed", capability_id }) as const));
    // And the installed one back in its place.
    if (before) findings.push(...await wayBack(here, library, hops, before, options));

    // What the version does when something new comes and when something goes, last: both change what is there.
    if (!before?.reminders.length && !options.tables && !kepts) return ended([], started_ms);
    if (!await again()) return ended([{ code: "restart-changed" }], started_ms);
    const spoken = before?.reminders.length ? await here.reminders() : [], silent = before?.reminders.flatMap((one, index) => one && !spoken[index] ? [index] : []) ?? [];
    if (silent.length) findings.push({ code: "reminder-refused", ...places(silent) });
    findings.push(...await here.importsRefused(before?.had ?? []));
    if (kepts) findings.push(...await comesBack(here, library, kept, hops, next.manifest, again));
    return ended([], started_ms);
  } finally { await here.close(); options.discard(own.home); }
}

/**
 * What is taken out while the version runs is gone from its lists, and is to stay out once it is started again. By a declared step no row comes twice,
 * so one that does stops it. Of any other table it may as well be the version's own doing at each start, and is named where a list shows it.
 */
async function comesBack(here: OnCopy, library: Library, before: Library, hops: readonly RowMove[], next: PluginManifest, again: () => Promise<boolean>): Promise<RehearsedFinding[]> {
  const had = await here.answers(), { out, stuck } = takeOneOut(library, before, hops, next), findings: RehearsedFinding[] = stuck.map(table => ({ code: "deletion-untold", table }));
  if (!out.length) return findings;
  const without = missing(had, await here.answers(), out);
  // One that does not start without these rows may count on what only it could have kept in order: nothing is told by it.
  if (!await again()) return [...findings, { code: "deletion-untold" }];
  const still = missing(had, await here.answers(), out), steps = new Set(hops.map(({ to }) => fold(to)));
  const back = without.filter(one => !still.some(({ capability_id, at, id }) => capability_id === one.capability_id && at === one.at && id === one.id));
  const there = readSqliteStore(library.file, db => out.filter(({ table, key, id }) => db.prepare(`SELECT 1 FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).get(id)));
  return [...findings, ...there.flatMap(({ table, id }): RehearsedFinding[] => steps.has(fold(table)) ? [{ code: "row-came-back", table }] : back.some(one => one.id === id) ? [{ code: "entry-came-back", table }] : [])];
}

/** The new tables that do not take one entry more. None is left in them. */
const oneMoreRefused = (library: Library, hops: readonly RowMove[]): RehearsedFinding[] => !hops.length ? [] : onLibrary(library.file, db =>
  [...new Map(hops.map(({ to, to_key }) => [to, to_key]))].filter(([table, key]) => hasTable(db, table) && refusesOneMore(db, table, key)).map(([table]) => ({ code: "row-refused", table })));

async function wayBack(here: OnCopy, library: Library, hops: readonly RowMove[], before: Told, { installed, signal }: RehearsalOptions): Promise<RehearsedFinding[]> {
  const findings: RehearsedFinding[] = [];
  try { await here.start(installed, () => { findings.push(...oneMoreRefused(library, hops)); }); }
  catch { signal?.throwIfAborted(); return [...findings, { code: "no-way-back" }]; }
  const answers = await here.answers(new Set([...before.answers].flatMap(([id, answer]) => answered(answer) ? [id] : [])));
  for (const [id, answer] of before.answers) {
    const said = answers.get(id);
    if (answered(answer) && (!answered(said) || compareAnswers(id, answer, said, before, new Set()).some(isDifference))) findings.push({ code: "no-way-back", capability_id: id });
  }
  return findings;
}

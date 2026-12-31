import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import type { ActionErrorKind, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, type RowMove, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";
import { type StudioRehearsalFinding, type StudioRehearsalTold, type StudioSandboxCall, type StudioSandboxTables } from "@molis-ai/molis-work-plugin-studio";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { describeSqliteBaseline, describeSqliteSchema, openSqliteConnection, readSqliteStore, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { openReads } from "../plugin-holdings.js";
import { requestKeys } from "../plugin-requests.js";
import { copyAgain, type PluginCopy } from "./sandbox-copy.js";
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
      if (isRecords(value)) lists.set(at, [...lists.get(at) ?? [], ...value]);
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

/** What the installed version says otherwise when it is asked twice: of a list, by the field. Nothing of it is held against the next version. */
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

function compareLists(capability_id: string, at: string, before: readonly Entry[], now: readonly Entry[], { unsteady, ids }: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const field = knownBy(before, now, ids), found = new Map(now.map((entry, index) => [field === undefined ? index : entry[field], entry]));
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
interface Told { readonly answers: Answers; readonly unsteady: Unsteady; readonly ids: Ids; readonly reminders: readonly boolean[] }

function compareAnswers(capability_id: string, before: Answer, now: Answer, told: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const { unsteady } = told;
  const findings: RehearsedFinding[] = [];
  for (const [at, entries] of before.lists) if (!unsteady.has(spot(capability_id, at))) findings.push(...compareLists(capability_id, at, entries, now.lists.get(at) ?? [], told, declared));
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
      const again = now.lists.get(at) ?? [], field = knownBy(entries, again, ids), found = new Map(again.map(entry => [entry[field!], entry]));
      if (again.length !== entries.length || entries.length && (field === undefined || entries.some(entry => !found.has(entry[field])))) { unsteady.add(spot(id, at)); continue; }
      for (const entry of entries) for (const [name, value] of Object.entries(entry)) if (!stillSays(found.get(entry[field!])![name], value)) unsteady.add(spot(id, at, name));
    }
  }
  return unsteady;
}

// ---- what is in the library ------------------------------------------------------------------------------------------------------------

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** The hops both versions declare. One the next version leaves out is still a hop: a space that never ran the installed version has all of it before it. */
const hopsOf = (...manifests: readonly PluginManifest[]): RowMove[] => [...new Map(manifests.flatMap(({ databases }) => (databases?.partition as { readonly moved?: readonly RowMove[] } | undefined)?.moved ?? [])
  .map(hop => [`${hop.from}:${hop.to}`.toLowerCase(), hop])).values()];

interface Library { readonly file: string; readonly partition_id: string; readonly plugin_uuid: string }
/** The ids a hop has a record of (`moveRows`). */
const recorded = (db: Parameters<typeof requestKeys>[0], { partition_id, plugin_uuid }: Library, { from, to }: RowMove) => requestKeys(db, partition_id, plugin_uuid, `moved:${from}:${to}`.toLowerCase());

/** The rows of an old table that are not in the one they go to: without a record, or with a new one and no row for it. */
function rowsLeft(library: Library, before: Library, hops: readonly RowMove[]): RehearsedFinding[] {
  if (!existsSync(library.file)) return [];
  return readSqliteStore(library.file, db => hops.flatMap((hop): RehearsedFinding[] => {
    if (!sqliteTableExists(db, hop.from)) return [];
    const done = recorded(db, library, hop), had = readSqliteStore(before.file, old => recorded(old, before, hop));
    const there = sqliteTableExists(db, hop.to) ? new Set(db.prepare(`SELECT ${quoted(hop.to_key)} AS id FROM ${quoted(hop.to)}`).all().map(row => String(row.id))) : new Set<string>();
    const left: number[] = [], rows: Entry[] = [];
    let index = -1;
    for (const row of db.prepare(`SELECT * FROM ${quoted(hop.from)} ORDER BY ${quoted(hop.key)}`).iterate()) {
      const id = String(row[hop.key]);
      index += 1;
      if (done.has(id) && (had.has(id) || there.has(id))) continue;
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
    return [...new Set(hops.map(({ from }) => from))].flatMap((from): RehearsedFinding[] => {
      if (!sqliteTableExists(db, from)) return [];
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
  const has = readSqliteStore(file, db => describeSqliteSchema(db).tables);
  return Object.entries(describeSqliteBaseline(declared).tables).flatMap(([table, { columns }]): RehearsedFinding[] => {
    const here = has[table]?.columns ?? columns, named = new Set(here.map(({ name }) => name)), wanted = new Set(columns.map(({ name }) => name));
    const fields = [...wanted].filter(name => !named.has(name)).concat(here.flatMap(({ name, notnull, default: fallback, pk }) => !wanted.has(name) && notnull && fallback === null && !pk ? [name] : []));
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

/**
 * Takes one entry out of each table the version made and filled from what was there before, as the person might: started again, the version may
 * not bring it back. Told by the id, which is one of an old row's, whether or not the version declares where its rows go.
 */
function takeOneOut(library: Library, before: Library, { databases }: PluginManifest): readonly { readonly table: string; readonly key: string; readonly id: string | number }[] {
  const had = rowsOf(before), declared = databases?.partition ? describeSqliteBaseline(databases.partition).tables : {};
  return onLibrary(library.file, db => {
    db.exec("PRAGMA foreign_keys = OFF");
    return Object.entries(declared).flatMap(([table, { columns }]) => {
      const key = onlyKey(columns);
      if (!key || had.tables.has(table) || !sqliteTableExists(db, table)) return [];
      const id = db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)}`).all().map(row => (row as { id: string | number }).id).find(one => had.ids.has(one));
      if (id === undefined) return [];
      try { db.prepare(`DELETE FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).run(id); } catch { return []; }
      return [{ table, key, id }];
    });
  });
}

const UNIQUE = new Set([1555, 2067, 2579]);
/** Whether a table takes a copy of one of its rows under an id of its own, as a new entry would be. "unsure": it is refused for being like that one. */
function addOneMore(db: SqliteDatabase, table: string, key: string): "taken" | "refused" | "unsure" {
  const columns = (db.prepare(`PRAGMA table_xinfo(${quoted(table)})`).all() as { name: string; hidden: number }[]).filter(({ hidden }) => !hidden).map(({ name }) => name);
  const last = db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)} ORDER BY ${quoted(key)} DESC LIMIT 1`).get() as { id: unknown } | undefined;
  if (!last || !columns.includes(key)) return "unsure";
  const id = typeof last.id === "string" ? randomUUID() : typeof last.id === "number" ? last.id + 1 : undefined;
  if (id === undefined) return "unsure";
  db.exec("BEGIN");
  try {
    db.prepare(`INSERT INTO ${quoted(table)} (${columns.map(quoted).join(", ")}) SELECT ${columns.map(column => column === key ? "?" : quoted(column)).join(", ")} FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).run(id, last.id as string | number);
    return "taken";
  } catch (error) { return UNIQUE.has((error as { errcode?: number }).errcode ?? 0) ? "unsure" : "refused"; }
  // A constraint that ends the transaction itself leaves none to end.
  finally { if (db.inTransaction) db.exec("ROLLBACK"); }
}

// ---- the versions on a copy ------------------------------------------------------------------------------------------------------------

/** A version running on a copy. */
class OnCopy {
  readonly #space: SandboxSpace;
  #plugin!: SandboxPlugin;
  constructor(private readonly copy: PluginCopy, private readonly options: RehearsalOptions) {
    this.#space = new SandboxSpace({ data: copy.home, buildUuid: options.buildUuid, copyOf: { partition_id: copy.space.partition_id, install_id: options.install_id }, changed: () => undefined });
  }

  async start(definition: PluginDefinition, meanwhile?: () => void): Promise<void> {
    this.options.signal?.throwIfAborted();
    this.#plugin = await raced(this.#plugin ? this.#space.replace(this.#plugin, definition, meanwhile) : this.#space.start(definition), this.options.signal);
  }

  close(): Promise<void> { return this.#space.close(); }

  /** One call. What it is refused with is the plugin's own to word, so no more than its kind is told. */
  async #ask(capability_id: string, input: unknown): Promise<{ readonly output: unknown } | { readonly refused: ActionErrorKind }> {
    const { signal, locale } = this.options, limit = AbortSignal.timeout(READ_MS), either = signal ? AbortSignal.any([signal, limit]) : limit;
    try { return { output: await raced(this.#space.call(this.#plugin.definition.manifest, { capability_id, input }, locale, either), either) }; }
    catch (error) {
      signal?.throwIfAborted();
      return { refused: limit.aborted ? "timeout" : actionErrorKind(error) };
    }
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

  /** A row more of each table the person handed to this draft. */
  async importRefused(): Promise<string | null> {
    return await this.options.tables?.oneMore(async (capability_id, input): Promise<StudioSandboxCall> => {
      const said = await this.#ask(capability_id, input);
      return "refused" in said ? { ok: false, invalidated: [], error: { code: said.refused, text: `${capability_id} refused it (${said.refused})` } } : { ok: true, output: said.output, invalidated: [] };
    }, []) ?? null;
  }
}

const sizes = (answers: Answers) => new Map([...answers].flatMap(([id, answer]) => answered(answer) ? [...answer.lists].map(([at, entries]) => [spot(id, at), entries.length] as const) : []));

/** What the installed version says of what is there, asked on a copy of its own; undefined where it does not start on it. */
async function saysNow(copy: PluginCopy, options: RehearsalOptions): Promise<Told | undefined> {
  const own = await copyAgain(copy, options.folder()), here = new OnCopy(own, options);
  try {
    try { await here.start(options.installed); } catch { options.signal?.throwIfAborted(); return undefined; }
    const answers = await here.answers(), { ids } = rowsOf({ file: copy.library, partition_id: copy.space.partition_id, plugin_uuid: options.installed.manifest.plugin_uuid });
    await pause(TOLD_BY_THE_SECOND_MS, undefined, options.signal ? { signal: options.signal } : {});
    return { answers, ids, unsteady: unsteadyIn(answers, await here.answers(), ids), reminders: await here.reminders() };
  } finally { await here.close(); options.discard(own.home); }
}

/** Tries the next version in the installed one's place on copies of one space's, and that one back in its own. `copy` is left as it is. */
export async function rehearseOn(copy: PluginCopy, options: RehearsalOptions): Promise<RehearsedSpace> {
  const { installed, next, signal } = options, findings: RehearsedFinding[] = copy.files_left_out ? [{ code: "files-left-out" }] : [];
  const before = await saysNow(copy, options);
  if (!before) findings.push({ code: "installed-unreadable" });
  const own = await copyAgain(copy, options.folder()), here = new OnCopy(own, options);
  const kept: Library = { file: copy.library, partition_id: copy.space.partition_id, plugin_uuid: next.manifest.plugin_uuid }, library: Library = { ...kept, file: own.library };
  const hops = hopsOf(installed.manifest, next.manifest), kepts = existsSync(kept.file);
  const ended = (more: readonly RehearsedFinding[] = [], started_ms?: number): RehearsedSpace => ({ findings: [...findings, ...more], ...(started_ms === undefined ? {} : { started_ms }) });
  try {
    const began = performance.now();
    try { await here.start(next); }
    catch (error) {
      signal?.throwIfAborted();
      // One that is not told apart from the installed one, which does not start here either, is not to blame for it.
      return ended(before ? [{ code: "start-failed", kind: actionErrorKind(error) }, ...(kepts ? rowsLeft(library, kept, hops) : [])] : []);
    }
    const started_ms = Math.round(performance.now() - began), now = await here.answers();
    if (before) {
      const comparable = [...before.answers].filter(([id, answer]) => answered(answer) && now.has(id));
      if (!comparable.length) findings.push({ code: "nothing-to-compare" });
      for (const [id, answer] of comparable) {
        const said = now.get(id)!;
        if (answered(said)) findings.push(...compareAnswers(id, answer as Answer, said, before, declaredFields(next.manifest, id)));
        else findings.push({ code: "read-failed", capability_id: id, kind: said.refused });
      }
    }
    if (kepts) findings.push(...rowsLeft(library, kept, hops), ...oldTablesWritten(library, kept, hops), ...columnsUndone(library, next.manifest));

    // Started again, it has what it had, and what was taken out stays out.
    const had = sizes(now), restarted = async (meanwhile?: () => void): Promise<boolean> => { try { await here.start(next, meanwhile); return true; } catch { signal?.throwIfAborted(); return false; } };
    if (!await restarted()) return ended([{ code: "restart-changed" }], started_ms);
    const again = sizes(await here.answers()), other = [...had].filter(([at, size]) => again.get(at) !== size).map(([at]) => (JSON.parse(at) as [string])[0]);
    if (other.length) findings.push(...[...new Set(other)].map(capability_id => ({ code: "restart-changed", capability_id }) as const));
    let out: ReturnType<typeof takeOneOut> = [];
    if (kepts) {
      if (!await restarted(() => { out = takeOneOut(library, kept, next.manifest); })) return ended([{ code: "restart-changed" }], started_ms);
      const back = readSqliteStore(library.file, db => out.filter(({ table, key, id }) => db.prepare(`SELECT 1 FROM ${quoted(table)} WHERE ${quoted(key)} = ?`).get(id)));
      findings.push(...back.map(({ table }) => ({ code: "row-came-back", table }) as const));
    }
    // And the installed one back in its place.
    if (before) findings.push(...await wayBack(here, library, hops, before, options));

    // What the version does when something new comes, last: it changes what is there.
    if (before?.reminders.length || options.tables) {
      if (!await restarted()) return ended([{ code: "restart-changed" }], started_ms);
      const spoken = before?.reminders.length ? await here.reminders() : [], silent = before?.reminders.flatMap((one, index) => one && !spoken[index] ? [index] : []) ?? [];
      if (silent.length) findings.push({ code: "reminder-refused", ...places(silent) });
      const refused = await here.importRefused();
      if (refused) findings.push({ code: "import-refused", detail: refused });
    }
    return ended([], started_ms);
  } finally { await here.close(); options.discard(own.home); }
}

/** The tables of the hops that do not take one entry more: of the old ones, for the version that may be put back, and of the new. None is left in them. */
function oneMoreRefused(library: Library, hops: readonly RowMove[]): RehearsedFinding[] {
  const refused = (db: SqliteDatabase, tables: readonly (readonly [string, string])[]) => [...new Map(tables)].filter(([table, key]) => sqliteTableExists(db, table) && addOneMore(db, table, key) === "refused").map(([table]) => table);
  return !hops.length ? [] : onLibrary(library.file, db => [
    ...refused(db, hops.map(({ to, to_key }) => [to, to_key])).map(table => ({ code: "row-refused", table }) as const),
    ...refused(db, hops.map(({ from, key }) => [from, key])).map(table => ({ code: "no-way-back", table }) as const),
  ]);
}

async function wayBack(here: OnCopy, library: Library, hops: readonly RowMove[], before: Told, { installed, signal }: RehearsalOptions): Promise<RehearsedFinding[]> {
  const findings: RehearsedFinding[] = [];
  try { await here.start(installed, () => { findings.push(...oneMoreRefused(library, hops)); }); }
  catch { signal?.throwIfAborted(); return [...findings, { code: "no-way-back" }]; }
  const answers = await here.answers(new Set([...before.answers].flatMap(([id, answer]) => answered(answer) ? [id] : [])));
  for (const [id, answer] of before.answers) {
    const said = answers.get(id);
    if (answered(answer) && (!answered(said) || compareAnswers(id, answer, said, before, new Set()).length)) findings.push({ code: "no-way-back", capability_id: id });
  }
  return findings;
}

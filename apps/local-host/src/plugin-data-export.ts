import { randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { type FileHandle, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { type ActionCallContext, ActionError, type ActionExecutionContext, type ActionProviderRegistration, assertCallerCurrent, bindActionHandler, defineErrorCodes, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_DATA_EXPORT_FORMAT, PLUGIN_DATA_EXPORT_VERSION, PLUGIN_DATA_PROVIDER_ID, pluginDataActions, type PluginDataExported, type PluginDataPlace, type PluginDataPlaces, type PluginDataUnread, type PluginInstanceRecord, type PluginManifest, type RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { privateValuesIn } from "@molis-ai/molis-work-plugin-runtime";
import { checkedOwnerFilesBase, describeSqliteSchema, openHomeSqliteFile, readDatabaseSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { isPendingUninstall } from "./installed-release.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import { personSettingsToTake } from "./person-settings/index.js";
import { spaceName } from "./personal-space.js";
import { fold, type InstalledPlugin, isNumbered, type Library, libraryOf, quoted, rowsLeft, type SpaceKept, spacesKept, stepsOf } from "./plugin-rows.js";
import { isPlatformTable } from "./plugin-sync-database.js";
import { mayKnow } from "./team-project-scope.js";
import { ZipWriter } from "./zip-writer.js";

// What an installed plugin keeps, taken out to one file by the person (batch 114-4, S-plugin-data). It is read from the plugin's own library and folder,
// and none of its code runs: one that is off, uninstalled with its data kept, or does not open is taken out like any other. Everything is read row by
// row and written as it is read, so how much there is does not matter.

const exportErrors = defineErrorCodes("host", { plugin_data_not_found: "not_found", plugin_data_place_invalid: "invalid", plugin_data_no_room: "unavailable" });
const unsafe = (what: string) => new ActionError("actions.forbidden", what, { kind: "forbidden", text_key: "common.error.forbidden" });
const isRefusal = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden";

type Database = ReturnType<typeof openHomeSqliteFile>;
/** So many rows are read before anything else has its turn, and before it is asked again whether to go on. */
const TURN = 500;

export interface PluginDataExportPorts {
  readonly homeDirectory: string;
  /** The plugin's name in the person's language; undefined where nothing of it can be read. */
  nameOf(manifest: PluginManifest): string;
  unnamed(): string;
  /** Puts the file on the person's Shelf, as theirs alone to read, and answers the item. */
  shelve(caller: ActionExecutionContext, file: { readonly filename: string; readonly mime: string; readonly bytes_base64: string }): Promise<string>;
}

interface Kept extends InstalledPlugin { readonly record: PluginInstanceRecord; readonly manifest?: PluginManifest }

/** The one installation of this UUID that has anything of the person's, whatever state it is in. */
function keptBy(home: string, plugin_id: string): Kept {
  const entry = homeInstallationDirectory(home).get(plugin_id), record = entry?.record;
  // A platform part (Shelf) is no plugin of theirs, and what runs in the Host's own process is not kept apart from it.
  if (entry?.source === "platform" || record?.execution === "host") throw unsafe("Only an installed plugin's own data can be exported");
  if (!record || isPendingUninstall(record) || record.state === "uninstalled" && !record.retain_private_data) {
    throw exportErrors.plugin_data_not_found(`Plugin ${plugin_id} keeps nothing to export`, { key: "workbench.plugin-data.error.plugin-not-found" });
  }
  return { record, plugin_uuid: record.plugin_id, install_id: record.install_id, ...(entry.manifest ? { manifest: entry.manifest } : {}) };
}

/**
 * One of the spaces they named, as it is now. Asked for each before anything is written, as it is read and once it was: one that is gone, that they may no
 * longer open or in which the plugin keeps nothing (any more) is refused, and the whole with it, so that none is missing without a word.
 */
function spaceNow(home: string, kept: Kept, id: string): SpaceKept {
  const space = keptBy(home, kept.plugin_uuid).install_id === kept.install_id ? spacesKept(home, kept).find(({ partition_id }) => partition_id === id) : undefined;
  if (!space || !mayKnow(home, id)) throw exportErrors.plugin_data_place_invalid("The plugin keeps nothing in this space that the person can export", { key: "workbench.plugin-data.error.place" });
  return space;
}

/** The plugin's own library in one space, opened to read; undefined where it has none. One that is not this Home's own plain file is refused (C-03, C-11). */
function openLibrary(home: string, { file }: Library): Database | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink > 1) throw unsafe("Plugin library is no plain file");
  const db = openHomeSqliteFile(file, { readOnly: true, waitForLock: true }), own = JSON.stringify(readStorageSpace(home));
  try {
    // One moment for all that is read from here on, while the plugin goes on writing.
    db.exec("BEGIN");
    let of: string | undefined;
    // What does not say whose it is, is not known to be this Home's.
    try { of = JSON.stringify(readDatabaseSpace(db)); } catch (error) { if (isDamage(error)) throw error; }
    if (of !== own) throw unsafe("Plugin library belongs to another Home");
    return db;
  } catch (error) { db.close(); throw error; }
}
/** What SQLite says of a file it cannot make out, as against a refusal of ours. */
const isDamage = (error: unknown) => !(error instanceof ActionError) && /^ERR_SQLITE/u.test(String(errorCode(error) ?? ""));

/** The plugin's own tables. A view and an index keep nothing of their own; an index over text is one of SQLite's own tables behind a virtual one. */
const ownTables = (db: Database): string[] => (db.prepare("PRAGMA table_list").all() as { schema: string; name: string; type: string }[])
  .filter(({ schema, name, type }) => schema === "main" && (type === "table" || type === "virtual") && !/^sqlite_/iu.test(name) && !isPlatformTable(name)).map(({ name }) => name).sort();
const countOf = (db: Database, table: string): number => (db.prepare(`SELECT count(*) AS count FROM ${quoted(table)}`).get() as { count: number }).count;

/**
 * The tables an earlier version left in one library, all rows of which came along: what is used has them all. One of which a row is missing is no such
 * table, and neither is one of which that cannot be read: it is taken out like any other, as far as it goes. Nor is one that is not cleared either, as
 * the person went back since and one number may be two entries (S-plugin-earlier-version).
 */
function movedOut(db: Database, library: Library, { manifest, record }: Pick<Kept, "manifest" | "record">): ReadonlySet<string> {
  const mixed = ({ from, key }: RowMove) => record.went_back === "was" && Object.entries(describeSqliteSchema(db).tables).some(([table, { columns }]) => fold(table) === fold(from) && isNumbered(columns, key));
  const came = (step: RowMove) => { try { return !rowsLeft(db as never, library, step).places.length && !mixed(step); } catch (error) { if (!isDamage(error)) throw error; return false; } };
  return new Set(!manifest ? [] : stepsOf(manifest).filter(came).map(({ from }) => fold(from)));
}

interface OwnFile { readonly path: string; readonly size: number }
/** What the system says of a file or folder it does not read. */
const UNREADABLE: ReadonlySet<unknown> = new Set(["EACCES", "EPERM", "EIO"]);
/** Every file in the plugin's own folder. A link leads out of it: it is named, and not followed, as is a folder that does not open. */
function ownFiles(home: string, partition_id: string, { plugin_uuid, install_id }: InstalledPlugin): { base: string; files: OwnFile[]; closed: string[] } {
  const { root } = partitionPluginScope(home, partition_id, plugin_uuid, install_id), base = checkedOwnerFilesBase(root, plugin_uuid), files: OwnFile[] = [], closed: string[] = [];
  // What the plugin takes away meanwhile is no longer there to be named.
  const listed = (below: string) => { try { return readdirSync(join(base, below), { withFileTypes: true }); } catch (error) { if (errorCode(error) === "ENOENT") return []; if (!UNREADABLE.has(errorCode(error))) throw error; closed.push(below || "/"); return []; } };
  const walk = (below: string) => {
    for (const entry of listed(below).sort((one, other) => one.name < other.name ? -1 : 1)) {
      const path = below ? `${below}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { walk(path); continue; }
      const stat = lstatSync(join(base, path), { throwIfNoEntry: false });
      if (stat?.isFile() && stat.nlink === 1) files.push({ path, size: stat.size }); else if (stat) closed.push(path);
    }
  };
  walk("");
  return { base, files, closed };
}

const named = ({ partition_id, name }: SpaceKept) => spaceName({ project_id: partition_id, display_name: name });

/** What the plugin keeps in one space, counted; undefined where there is nothing. A library or folder that is not its own is refused there, and told. */
function placeOf(home: string, kept: Kept, space: SpaceKept): PluginDataPlace | undefined {
  const { partition_id, recycled } = space, about = { project_id: partition_id, name: named(space), ...(recycled ? { recycled: true as const } : {}) };
  let rows = 0, earlier = 0, unread = false, db: Database | undefined;
  const part = <T>(read: () => T, none: T): T => { try { return read(); } catch (error) { if (!isDamage(error)) throw error; unread = true; return none; } };
  try {
    const library = libraryOf(home, partition_id, kept), { files, closed } = ownFiles(home, partition_id, kept), open = db = part(() => openLibrary(home, library), undefined);
    if (open) {
      const moved = movedOut(open, library, kept);
      for (const table of part(() => ownTables(open), [])) { const count = part(() => countOf(open, table), 0); if (moved.has(fold(table))) earlier += count; else rows += count; }
      rows += part(() => privateValuesIn(open, kept.install_id).count, 0);
    }
    const bytes = files.reduce((sum, { size }) => sum + size, statSync(library.file, { throwIfNoEntry: false })?.size ?? 0);
    return rows || earlier || files.length || closed.length || unread ? { ...about, rows, files: files.length, bytes, ...(earlier ? { earlier } : {}), ...(unread || closed.length ? { unread: true } : {}) } : undefined;
  } catch (error) { if (!isRefusal(error)) throw error; return { ...about, rows: 0, files: 0, bytes: 0, refused: true }; } finally { db?.close(); }
}

/** Where the plugin keeps something of the person's, and how much. */
export function pluginDataPlaces(home: string, plugin_id: string): PluginDataPlaces {
  const kept = keptBy(home, plugin_id), spaces = spacesKept(home, kept), open = spaces.filter(({ partition_id }) => mayKnow(home, partition_id)), unopened = spaces.length - open.length;
  return { plugin_id, places: open.flatMap(space => placeOf(home, kept, space) ?? []), ...(unopened ? { unopened } : {}) };
}

/** As a file's name on any computer, and no name twice in one folder, whatever it is called by; `own` are ours there. */
function fileNames(...own: string[]): (name: string) => string {
  const taken = new Set(own);
  return name => {
    const plain = [...name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, "_").trim()].slice(0, 80).join("").replace(/^\.+|[. ]+$/gu, "") || "_";
    let given = plain;
    for (let again = 2; taken.has(given.toLowerCase()); again += 1) given = `${plain} (${again})`;
    taken.add(given.toLowerCase());
    return given;
  };
}

type Value = string | number | bigint | Uint8Array | null;
/** Every value as it is: what JSON has no number or text for is marked, and no text of the plugin's is ever taken for such a mark. */
const exact = (value: Value): unknown => value instanceof Uint8Array ? { base64: Buffer.from(value).toString("base64") }
  : typeof value === "bigint" ? Number.isSafeInteger(Number(value)) ? Number(value) : { integer: value.toString() }
  : typeof value === "number" && !Number.isFinite(value) ? { real: String(value) } : value;
/** For a spreadsheet: a text it would take for a formula begins with an apostrophe there, and nothing in it runs. */
function cell(value: Value): string {
  if (value === null) return "";
  if (value instanceof Uint8Array) return `[${value.byteLength} bytes]`;
  const text = typeof value === "string" && /^[=+\-@\t\r]/u.test(value) && !/^[+-]?\d+(?:\.\d+)?$/u.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

interface Going { readonly signal?: AbortSignal; assertCurrent(): void; /** So many more parts of the whole are done. */ did(parts: number): void }

/** The rows of a statement, in its order, with a pause for the rest of the Host; `broke` is told how far it came where SQLite can read no further. */
async function* rowsOf(db: Database, sql: string, parameters: readonly string[], going: Going, broke: (read: number) => void): AsyncGenerator<Value[]> {
  let read = 0;
  try {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    for (const row of statement.iterate(...parameters)) {
      yield row as unknown as Value[];
      if (++read % TURN) continue;
      going.did(TURN);
      await breathe();
      going.signal?.throwIfAborted();
      going.assertCurrent();
    }
  } catch (error) { if (!isDamage(error)) throw error; broke(read); }
  going.did(read % TURN);
}

/** Parts of text of a size worth handing on. */
async function* gathered(lines: AsyncIterable<string>): AsyncGenerator<string> {
  let text = "";
  for await (const line of lines) { text += line; if (text.length >= 65_536) { yield text; text = ""; } }
  if (text) yield text;
}

/** In the order SQLite keeps them, which is the one they were added in; a table without such an order goes by its key. */
function inOrder(db: Database, table: string): string {
  const from = `SELECT * FROM ${quoted(table)}`;
  try { db.prepare(`SELECT rowid FROM ${quoted(table)} LIMIT 0`).all(); return `${from} ORDER BY rowid`; }
  catch {
    const key = (db.prepare(`PRAGMA table_info(${quoted(table)})`).all() as { name: string; pk: number }[]).filter(({ pk }) => pk).sort((one, other) => one.pk - other.pk).map(({ name }) => quoted(name));
    return key.length ? `${from} ORDER BY ${key.join(", ")}` : from;
  }
}

/** Every row counts for two, as it is written once for a spreadsheet and once exactly; what is kept by key is only written exactly. */
const TWICE = 2;
interface Written { rows: number; files: number; left_out: number; readonly unread: PluginDataUnread[] }

/** One space into its own folder: a table for a spreadsheet and the same rows exactly, what it keeps by key, and its files. */
async function writePlace(home: string, kept: Kept, space: SpaceKept, folder: string, zip: ZipWriter, earlier: boolean, written: Written, going: Going) {
  const { partition_id } = space, place = named(space), library = libraryOf(home, partition_id, kept), unread = (kind: PluginDataUnread["kind"], more: Partial<PluginDataUnread> = {}) => { written.unread.push({ place, kind, ...more }); };
  const tables: object[] = [], left_out: { table: string; rows: number }[] = [];
  let values: object | undefined, db: Database | undefined;
  try {
    db = openLibrary(home, library);
    if (db) {
      const open = db, file = fileNames(), moved = earlier ? new Set<string>() : movedOut(open, library, kept);
      for (const table of ownTables(open)) {
        if (moved.has(fold(table))) {
          try { const rows = countOf(open, table); if (rows) left_out.push({ table, rows }); } catch (error) { if (!isDamage(error)) throw error; unread("table", { name: table, read: 0 }); }
          continue;
        }
        const name = file(table);
        let count = 0, short: number | undefined, sql: string, columns: string[];
        try { sql = inOrder(open, table); columns = open.prepare(sql).columns().map(column => column.name); } catch (error) { if (!isDamage(error)) throw error; unread("table", { name: table, read: 0 }); continue; }
        const broke = (read: number) => { short ??= read; };
        await zip.add(`${folder}/data/${name}.jsonl`, gathered((async function* () {
          for await (const row of rowsOf(open, sql, [], going, broke)) { count += 1; yield JSON.stringify(Object.fromEntries(row.map((value, index) => [columns[index], exact(value)]))) + "\n"; }
        })()));
        // The mark without which a spreadsheet reads the text in an encoding of its own.
        await zip.add(`${folder}/${name}.csv`, gathered((async function* () {
          yield "\ufeff" + columns.map(cell).join(",") + "\r\n";
          for await (const row of rowsOf(open, sql, [], going, broke)) yield row.map(cell).join(",") + "\r\n";
        })()));
        if (short !== undefined) unread("table", { name: table, read: short });
        written.rows += count;
        tables.push({ table, rows: count, columns, exact: `data/${name}.jsonl`, sheet: `${name}.csv`, ...(short === undefined ? {} : { broke_off: true }) });
      }
      let own: ReturnType<typeof privateValuesIn> | undefined;
      try { own = privateValuesIn(open, kept.install_id); } catch (error) { if (!isDamage(error)) throw error; unread("values", { read: 0 }); }
      if (own?.count) {
        const name = `data/${file("values")}.jsonl`;
        let count = 0;
        await zip.add(`${folder}/${name}`, gathered((async function* () {
          for await (const [key, value] of rowsOf(open, own.sql, own.parameters, { ...going, did: parts => going.did(TWICE * parts) }, read => unread("values", { read }))) { count += 1; yield JSON.stringify({ key, value }) + "\n"; }
        })()));
        written.rows += count;
        values = { count, exact: name };
      }
    }
  } catch (error) { if (!isDamage(error)) throw error; unread("library"); } finally { db?.close(); }
  const { base, files, closed } = ownFiles(home, partition_id, kept), taken: object[] = [];
  for (const path of closed) unread("file", { name: path });
  for (const { path } of files) {
    going.signal?.throwIfAborted();
    going.assertCurrent();
    let source: FileHandle | undefined;
    try {
      source = await open(join(base, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!(await source.stat()).isFile()) throw unsafe("Plugin file is no plain file");
      const size = await zip.add(`${folder}/files/${path}`, source.createReadStream({ autoClose: false, ...(going.signal ? { signal: going.signal } : {}) }));
      written.files += 1;
      taken.push({ path, size });
    } catch (error) {
      going.signal?.throwIfAborted();
      // The plugin took it away meanwhile, or the disk cannot read it: the rest is still worth having.
      if (!UNREADABLE.has(errorCode(error)) && !["ENOENT", "ELOOP"].includes(String(errorCode(error)))) throw error;
      unread("file", { name: path });
    } finally { await source?.close(); }
    going.did(1);
  }
  written.left_out += left_out.reduce((sum, { rows }) => sum + rows, 0);
  return { folder, project_id: partition_id, name: place, ...(space.recycled ? { recycled: true } : {}), tables, ...(values ? { values } : {}), files: taken, ...(left_out.length ? { left_out } : {}) };
}

/** Writes what the plugin keeps in these spaces to `to`, a file that is not there yet. */
async function writePluginData(home: string, kept: Kept, name: string, spaces: readonly string[], earlier: boolean, to: string, going: Omit<Going, "did"> & { progress?(done: number): void }): Promise<Pick<PluginDataExported, "size_bytes" | "places" | "rows" | "files" | "unread" | "left_out">> {
  const parts = spaces.map(id => placeOf(home, kept, spaceNow(home, kept, id))).map(place => !place ? 0 : TWICE * (place.rows + (earlier ? place.earlier ?? 0 : 0)) + place.files);
  const all = Math.max(1, parts.reduce((sum, part) => sum + part, 0)), written: Written = { rows: 0, files: 0, left_out: 0, unread: [] };
  let done = 0;
  const at: Going = { ...(going.signal ? { signal: going.signal } : {}), assertCurrent: going.assertCurrent, did: parts => { done += parts; if (parts) going.progress?.(Math.min(1, done / all)); } };
  const file = await open(to, "wx", 0o600);
  try {
    const zip = new ZipWriter(file), folder = fileNames("about.json", "settings.json"), places = [];
    for (const id of spaces) {
      const space = spaceNow(home, kept, id);
      places.push(await writePlace(home, kept, space, folder(named(space)), zip, earlier, written, at));
      spaceNow(home, kept, id);
    }
    const { settings, kept_back } = personSettingsToTake(home, kept.install_id), count = Object.keys(settings).length;
    if (count) await zip.add("settings.json", [JSON.stringify(settings, null, 2) + "\n"]);
    const { unread } = written;
    await zip.add("about.json", [JSON.stringify({ format: PLUGIN_DATA_EXPORT_FORMAT, version: PLUGIN_DATA_EXPORT_VERSION, plugin_id: kept.plugin_uuid, name, exported_at: new Date().toISOString(), spaces: places,
      ...(count ? { settings: { count, exact: "settings.json" } } : {}), ...(kept_back ? { settings_kept_back: kept_back } : {}), ...(unread.length ? { unread } : {}) }, null, 2) + "\n"]);
    const size_bytes = await zip.end();
    await file.sync();
    return { size_bytes, places: places.length, rows: written.rows, files: written.files, unread, left_out: written.left_out };
  } finally { await file.close(); }
}

/**
 * Where an export is written, in the Home, which no plugin reads (one that may read the person's files reads the system's temporary folder). One too large
 * for the Shelf waits here for the page that asked for it: fetched once, for half an hour, and no longer than the Host runs.
 */
const WAITS = 30 * 60_000;
interface WaitingFile { readonly file: string; readonly filename: string; readonly size: number }

export class PluginDataFiles {
  readonly #folder: string;
  readonly #waiting = new Map<string, WaitingFile & { readonly timer: NodeJS.Timeout }>();
  constructor(home: string) {
    this.#folder = join(realpathSync(home), "cache", "plugin-data-export");
    // What a crash left: nobody is writing one as the Host starts.
    rmSync(this.#folder, { recursive: true, force: true });
  }
  next(): string {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    return join(this.#folder, `${randomUUID()}.zip`);
  }
  wait(file: string, filename: string, size: number): string {
    const id = randomUUID();
    this.back(id, { file, filename, size });
    return id;
  }
  /** Nobody else gets it while this one is at it. */
  take(id: string): WaitingFile | undefined {
    const found = this.#waiting.get(id);
    if (found) { clearTimeout(found.timer); this.#waiting.delete(id); }
    return found;
  }
  /** It was not fetched whole, and waits as before. */
  back(id: string, { file, filename, size }: WaitingFile): void {
    const timer = setTimeout(() => { const found = this.take(id); if (found) void this.done(found); }, WAITS);
    timer.unref();
    this.#waiting.set(id, { file, filename, size, timer });
  }
  async done({ file }: WaitingFile): Promise<void> { await rm(file, { force: true }); }
  close(): void { for (const { timer } of this.#waiting.values()) clearTimeout(timer); this.#waiting.clear(); rmSync(this.#folder, { recursive: true, force: true }); }
}

const filesSlot = homeSlot("plugin-data-files", home => new PluginDataFiles(home), { release: files => files.close() });
/** The one place of this Home where such a file waits; asked for as the Host starts, which is when what a crash left there goes. */
export const pluginDataFilesFor = (home: string): PluginDataFiles => homeTable(home, filesSlot);

/** Only the person acting directly takes a plugin's data out: an Agent, a plugin and its pages, a workflow, an outside tool and a delegated call are refused. */
const asPerson = { available: false, code: "actions.forbidden", kind: "forbidden", reason: "Only the person can export plugin data", text_key: "workbench.plugin-data.error.person-required" } as const;
function assertPersonCaller(caller: ActionCallContext): void {
  if (!isDirectPerson(caller)) throw new ActionError("actions.forbidden", asPerson.reason, { text_key: asPerson.text_key });
}

const localDay = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export function pluginDataActionProvider(ports: PluginDataExportPorts, files: PluginDataFiles): ActionProviderRegistration {
  const home = ports.homeDirectory;
  return {
    provider: { provider_id: PLUGIN_DATA_PROVIDER_ID, title: "插件数据导出", title_text: { owner: "workbench", key: "workbench.provider.plugin-data" }, kind: "system" },
    definitions: [pluginDataActions.places, pluginDataActions.export],
    availability: caller => isDirectPerson(caller) ? { available: true } : asPerson,
    handlers: [
      bindActionHandler(pluginDataActions.places, ({ plugin_id }, caller) => {
        assertPersonCaller(caller);
        assertCallerCurrent(caller);
        return pluginDataPlaces(home, plugin_id);
      }),
      bindActionHandler(pluginDataActions.export, async ({ plugin_id, spaces, earlier = false }, caller) => {
        assertPersonCaller(caller);
        const assertCurrent = () => assertCallerCurrent(caller);
        assertCurrent();
        const kept = keptBy(home, plugin_id), chosen = [...new Set(spaces)];
        for (const id of chosen) spaceNow(home, kept, id);
        const name = kept.manifest ? ports.nameOf(kept.manifest) : ports.unnamed(), filename = `${fileNames()(name)} ${localDay(new Date())}.zip`, file = files.next();
        await caller.beforeEffect();
        try {
          const made = await writePluginData(home, kept, name, chosen, earlier, file, { ...(caller.signal ? { signal: caller.signal } : {}), assertCurrent, progress: progress => caller.on_progress?.({ stage: "rows", progress }) });
          caller.signal?.throwIfAborted();
          assertCurrent();
          if (made.size_bytes > MATERIAL_FILE_MAX_BYTES) return { ...made, filename, file_id: files.wait(file, filename, made.size_bytes) };
          // From here on it is put away, and nothing stops it half way.
          caller.on_progress?.({ stage: "shelf", progress: 1 });
          const handle = await open(file, "r");
          const bytes = await handle.readFile().finally(() => handle.close());
          const shelf_item_id = await ports.shelve(caller, { filename, mime: "application/zip", bytes_base64: bytes.toString("base64") });
          await rm(file, { force: true });
          return { ...made, filename, shelf_item_id };
        } catch (error) {
          await rm(file, { force: true });
          if (["ENOSPC", "EDQUOT"].includes(String(errorCode(error)))) throw exportErrors.plugin_data_no_room("No room to write the export", { key: "workbench.plugin-data.error.no-room" });
          throw error;
        }
      }),
    ],
  };
}

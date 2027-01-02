import { existsSync, lstatSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import { movedOperation } from "@molis-ai/molis-work-plugin-sdk";
import { describeSqliteSchema, openSqliteConnection, ownerFilesBase, pluginLibraryFile, readDatabaseSpace, readSqliteStore, readStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { partitionIdsOnDisk } from "./partition-platform-services.js";
import { partitionPluginScope, readPartitionsListed } from "./partition-plugin-scope.js";
import { requestKeys } from "./plugin-requests.js";

// What of a plugin's earlier tables has come along, read from its library: in a copy before a version is put in, and in the person's own afterwards.

/** SQLite takes `Entries` and `entries` for one table, and folds only ASCII letters. */
export const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());
export const hasTable = (db: { prepare(sql: string): { all(): unknown[] } }, name: string): boolean => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).some(table => fold(table.name) === fold(name));
export const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** Each step that any of these versions declares, once. One the next version leaves out is still a step: a space that never ran the installed version has all of it before it. */
export const stepsOf = (...manifests: readonly (PluginManifest | undefined)[]): RowMove[] => [...new Map(manifests.flatMap(manifest => manifest?.databases?.partition?.moved ?? [])
  .map(step => [movedOperation(step), step])).values()];

type Row = Record<string, unknown>;
type ReadOnly = Parameters<Parameters<typeof readSqliteStore>[1]>[0];
export interface Library { readonly file: string; readonly partition_id: string; readonly plugin_uuid: string }
/** Those of these ids that a step has a record of (`moveRows`). */
export const recorded = (db: ReadOnly, { partition_id, plugin_uuid }: Library, step: RowMove, ids: readonly string[]) => requestKeys(db as unknown as Parameters<typeof requestKeys>[0], partition_id, plugin_uuid, movedOperation(step), ids);

/** A name for the id beside all of a row's own columns. */
const ROW_ID = "molis_row_id";
/** So many rows are shown themselves. */
const SHOWN = 20;
export interface RowsLeft { /** Their places, from 0, in the order of the old table's ids. */ readonly places: readonly number[]; /** The first of them. */ readonly rows: readonly Row[] }
/**
 * The rows of a step's old table that did not come along: those without a record, and those of which `arrived` says that, though there is one, the row
 * is not where it was to go. None where the table is not there.
 */
export function rowsLeft(db: ReadOnly, library: Library, step: RowMove, arrived: (id: string) => boolean = () => true): RowsLeft {
  const places: number[] = [], rows: Row[] = [];
  if (!hasTable(db, step.from)) return { places, rows };
  const done = recorded(db, library, step, db.prepare(`SELECT ${quoted(step.key)} AS id FROM ${quoted(step.from)}`).all().map(row => String(row.id))), met = new Set<string>();
  let index = -1;
  for (const { [ROW_ID]: named, ...row } of db.prepare(`SELECT ${quoted(step.key)} AS ${quoted(ROW_ID)}, * FROM ${quoted(step.from)} ORDER BY ${quoted(step.key)}`).iterate()) {
    const id = String(named), again = met.has(id);
    index += 1;
    met.add(id);
    // One record is one row's: of two by the same id, one came along.
    if (!again && done.has(id) && arrived(id)) continue;
    places.push(index);
    if (rows.length < SHOWN) rows.push({ ...row });
  }
  return { places, rows };
}

/** SQLite gives these rows their numbers, and the number of one that is gone to the next: after a version went back and forth, one number may be two entries. */
export const isNumbered = (columns: readonly { readonly name: string; readonly type: string; readonly pk: number }[], key: string): boolean => columns.some(({ name, type, pk }) => pk && fold(name) === fold(key) && /^integer$/iu.test(type));

export const onlyKey = (columns: readonly { readonly name: string; readonly pk: number }[]) => { const keys = columns.filter(({ pk }) => pk); return keys.length === 1 ? keys[0]!.name : undefined; };

/** The tables of a library, and the ids of their rows. */
export function rowsOf({ file }: Pick<Library, "file">): { readonly tables: ReadonlySet<string>; readonly ids: ReadonlySet<unknown> } {
  if (!existsSync(file)) return { tables: new Set(), ids: new Set() };
  return readSqliteStore(file, db => {
    const { tables } = describeSqliteSchema(db);
    return { tables: new Set(Object.keys(tables)), ids: new Set(Object.entries(tables).flatMap(([table, { columns }]) => { const key = onlyKey(columns); return key ? db.prepare(`SELECT ${quoted(key)} AS id FROM ${quoted(table)}`).all().map(row => row.id) : []; })) };
  });
}

/** A plugin installed on this computer is the same in all of a Home's spaces, by its UUID. */
export interface InstalledPlugin { readonly plugin_uuid: string; readonly install_id: string }
export interface SpaceKept { readonly partition_id: string; readonly name: string; readonly recycled: boolean }
/** One that leads out of its place is there as well: whoever goes on to read it refuses it, and the other spaces are as they were. */
const present = (path: () => string) => { try { return lstatSync(path(), { throwIfNoEntry: false }) !== undefined; } catch (error) { if (error instanceof ActionError && error.code === "actions.forbidden") return true; throw error; } };

/** The person's spaces in which this plugin keeps a library or files, one in the recycle bin among them. */
export function spacesKept(home: string, { plugin_uuid, install_id }: InstalledPlugin): SpaceKept[] {
  const listed = readPartitionsListed(home);
  return partitionIdsOnDisk(home).flatMap(partition_id => {
    const space = listed ? listed.get(partition_id) : { name: "", recycled: false };
    if (!space) return [];
    const { root } = partitionPluginScope(home, partition_id, plugin_uuid, install_id);
    return present(() => pluginLibraryFile(root, plugin_uuid)) || present(() => ownerFilesBase(root, plugin_uuid)) ? [{ partition_id, ...space }] : [];
  });
}

/** Where a plugin keeps its library in a space. A file that is no plain file is not the plugin's. */
export function libraryOf(home: string, partition_id: string, { plugin_uuid, install_id }: InstalledPlugin): Library {
  const scope = partitionPluginScope(home, partition_id, plugin_uuid, install_id);
  return { file: scope.assertOwnPath(scope.libraryPath()), partition_id, plugin_uuid };
}

/** What is in the place of a plugin's library is not this Home's library of it. */
export class NotItsLibrary extends Error {}

/** Runs on a plugin's library in one space, once it is known to be a file of this Home's own. The plugin goes on beside it. */
export function onLibrary<T>(home: string, { file }: Library, work: (db: ReadOnly) => T): T;
export function onLibrary<T>(home: string, { file }: Library, work: (db: SqliteDatabase) => T, writes: true): T;
export function onLibrary<T>(home: string, { file }: Library, work: (db: never) => T, writes?: true): T {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink > 1) throw new NotItsLibrary("The plugin's library is no plain file");
  const own = <Db extends Parameters<typeof readDatabaseSpace>[0]>(db: Db): T => {
    if (JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(readStorageSpace(home))) throw new NotItsLibrary("The plugin's library belongs to another Home");
    return work(db as never);
  };
  if (!writes) return readSqliteStore(file, own);
  const db = openSqliteConnection(file, { fileMustExist: true });
  try { return own(db); } finally { db.close(); }
}

/** Other than it was once something was written to the library. */
export const libraryStamp = ({ file }: Pick<Library, "file">): string => ["", "-wal"].map(part => { const stat = lstatSync(file + part, { throwIfNoEntry: false }); return stat ? `${stat.size}:${stat.mtimeMs}` : ""; }).join(" ");

/** An earlier table in which a version that runs here left rows that its steps copy. */
export const tableLeft = (library: Library, manifest: PluginManifest): string | undefined => !existsSync(library.file) ? undefined
  : readSqliteStore(library.file, db => stepsOf(manifest).find(step => rowsLeft(db, library, step).places.length)?.from);

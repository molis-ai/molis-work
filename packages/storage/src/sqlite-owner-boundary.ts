import { chmodSync, closeSync, constants as fsConstants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { constants } from 'node:sqlite';
import type { PluginSqlValue } from '@molis-ai/molis-work-contracts/platform/plugin';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { isPathInsideRoot } from './path-containment.js';
import type { SqliteBaselineDatabase } from './sqlite-connection.js';

type Authorizer = (action: number, first: string | null, second: string | null, database: string | null, origin: string | null) => number;
type SchemaRow = {name: string; type: string; sql: string | null};
type AuthorizedConnection = SqliteBaselineDatabase & {setAuthorizer(callback: Authorizer | null): void};
export type PluginSqlExecution = <T>(sql: string, parameters: readonly PluginSqlValue[], mode: 'read' | 'write', execute: () => T) => T;
const forbidden = () => new ActionError('actions.forbidden', 'Statement exceeds plugin database permissions', { text_key: 'common.error.forbidden' });
// node:sqlite.setAuthorizer is the SQLite authorizer API (Node >=24.10). No unprotected fallback on earlier hosts.
const codes: Readonly<Record<string, number>> = Object.fromEntries(Object.entries(constants).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
const PLAIN = /^[a-z_][a-z0-9_$]*$/u;
const fold = (value: string) => value.replace(/[A-Z]/gu, letter => letter.toLowerCase());
const safeFunctions = new Set(('abs changes char coalesce concat concat_ws count date datetime format glob hex if ifnull iif instr julianday last_insert_rowid length like likelihood likely lower ltrim max min mod nullif octet_length printf quote random randomblob replace round rtrim sign soundex sqlite_version strftime substr substring sum time timediff total total_changes trim typeof unhex unicode unixepoch unlikely upper zeroblob group_concat string_agg avg ' +
  'json json_array json_array_length json_error_position json_extract json_insert json_object json_patch json_pretty json_quote json_remove json_replace json_set json_type json_valid json_group_array json_group_object jsonb jsonb_array jsonb_extract jsonb_insert jsonb_object jsonb_patch jsonb_remove jsonb_replace jsonb_set jsonb_group_array jsonb_group_object -> ->>').split(' '));

/** Whether a statement names this table, in whatever quotes. Only of use for a name that is a plain identifier. SQLite passes over a byte order mark as over a space. */
export const namesTable = (sql: string, table: string): boolean => new RegExp(`(?<![\\w$\\u{80}-\\u{fefe}\\u{ff00}-\\u{10ffff}])${table.replaceAll("$", "\\$")}(?![\\w$\\u{80}-\\u{fefe}\\u{ff00}-\\u{10ffff}])`, "iu").test(sql);

/** What other versions of the plugin left in the library: their tables, and the triggers the platform set up for the one that was gone back from. */
export interface LeftInLibrary { readonly tables: readonly string[]; readonly triggers: ReadonlyMap<string, string> }

/**
 * SQLite itself authorizes the actual prepare and step; a preflight-only parse cannot race a different executed statement. `closed`: why a statement does not get to
 * one of `tables` now, by its folded name, all the same. It is asked with the text that goes there: the statement, or the declared trigger it sets off.
 * `left`: no statement that names one of these tables gets there. What SQLite looks up or changes there by itself, for a row that refers to another, is let through, and so
 * is one of these triggers while it is in the library word for word (S-plugin-earlier-version).
 */
export function nativeSqliteOwnerBoundary(connection: SqliteBaselineDatabase, tables: ReadonlySet<string>, expectedTriggers: ReadonlyMap<string, string>, businessTriggers: ReadonlyMap<string, string> = new Map(), closed?: (table: string, sql: string) => Error | undefined, left?: LeftInLibrary): PluginSqlExecution {
  if (!('setAuthorizer' in connection) || typeof connection.setAuthorizer !== 'function' || codes.SQLITE_DENY === undefined) {
    throw new ActionError('actions.service_unavailable', 'SQLite statement authorization requires Node 24.10 or later', { text_key: 'common.error.unavailable' });
  }
  const db = connection as AuthorizedConnection, own = new Set([...tables].map(fold)), leftTables = new Set((left?.tables ?? []).map(fold).filter(name => PLAIN.test(name) && !own.has(name)));
  const reserved = [...expectedTriggers.keys(), ...left?.triggers.keys() ?? []].map(fold);
  let active = false;
  // What the main schema says, kept while its `schema_version` stays the same (B-03). SQLite moves that number on every change to the
  // schema, by any connection, and no plugin statement can set it (PRAGMA is refused below), so a changed trigger or a new view is seen
  // on the very next statement. A schema whose triggers do not match is never kept: every statement then refuses again.
  type MainSchema = {version: unknown; schema: readonly SchemaRow[]; schemaOrigins: ReadonlySet<string>; jsonTables: ReadonlySet<string>; trusted: ReadonlySet<string>};
  let known: MainSchema | undefined;
  const mainSchema = (): MainSchema => {
    const version = (db.prepare('PRAGMA main.schema_version').get() as {schema_version: unknown}).schema_version;
    if (known && known.version === version) return known;
    known = undefined;
    const schema = db.prepare('SELECT name, type, sql FROM main.sqlite_schema').all() as SchemaRow[];
    const triggers = new Map(schema.filter(row => row.type === 'trigger').map(row => [row.name, row.sql]));
    const trusted = new Set<string>();
    for (const [name, expected] of [...expectedTriggers, ...businessTriggers]) {
      if (triggers.get(name) !== expected) throw forbidden();
      if (expectedTriggers.has(name)) trusted.add(fold(name));
    }
    for (const [name, was] of left?.triggers ?? []) if (triggers.get(name) === was) trusted.add(fold(name));
    known = {
      version, schema, trusted,
      schemaOrigins: new Set(schema.filter(row => row.type === 'trigger' || row.type === 'view').map(row => fold(row.name))),
      jsonTables: new Set(['json_each','json_tree'].filter(name => !schema.some(row => fold(row.name) === name))),
    };
    return known;
  };
  return <T>(sql: string, _parameters: readonly PluginSqlValue[], mode: 'read' | 'write', execute: () => T): T => {
    if (active) throw forbidden();
    // SQLite reports CTE aliases in the same origin slot as triggers. Reserve every trusted trigger identifier in caller SQL,
    // so a CTE named after a trigger cannot borrow its technical-table privilege (quoted identifiers preserve this substring).
    const foldedSql = fold(sql);
    if (reserved.some(name => foldedSql.includes(name))) throw forbidden();
    const {schema, schemaOrigins, jsonTables, trusted} = mainSchema();
    // Attached and temporary schemas carry their own numbers and can come and go, so they are read for every statement.
    const unambiguous = unambiguousMainTables(db, schema);
    let refused: Error | undefined;
    const authorize: Authorizer = (action, first, second, database, origin) => {
      const denied = codes.SQLITE_DENY!, allowed = codes.SQLITE_OK!;
      // Only the exact baseline trigger checked above may reach the platform journal; package-created views/triggers do not inherit it.
      if (origin && schemaOrigins.has(fold(origin)) && !trusted.has(fold(origin)) && !businessTriggers.has(origin)) return denied;
      const technical = origin !== null && trusted.has(fold(origin));
      if (!technical && first && own.has(fold(first)) && (refused ??= closed?.(fold(first), origin && businessTriggers.get(origin) || sql))) return denied;
      const byItself = first !== null && leftTables.has(fold(first)) && !namesTable(origin && businessTriggers.get(origin) || sql, fold(first));
      if (action === codes.SQLITE_SELECT) return allowed;
      if (action === codes.SQLITE_FUNCTION) return second && safeFunctions.has(fold(second)) ? allowed : denied;
      if (action === codes.SQLITE_READ) {
        // SQLite leaves the schema null for an unqualified table reference that extracts no columns (count/exists/rowid).
        const main = database === 'main' || database === null && second === '' && first !== null && unambiguous.has(fold(first));
        return main && first && (own.has(fold(first)) || technical || byItself || jsonTables.has(fold(first))) ? allowed : denied;
      }
      if ([codes.SQLITE_INSERT, codes.SQLITE_UPDATE, codes.SQLITE_DELETE].includes(action)) {
        return mode === 'write' && database === 'main' && first && (own.has(fold(first)) || technical || byItself && action !== codes.SQLITE_INSERT) ? allowed : denied;
      }
      // PRAGMA, schema changes, ATTACH, transaction control, virtual-table creation and recursive queries are refused.
      return denied;
    };
    active = true;
    try { db.setAuthorizer(authorize); return execute(); }
    catch (error) { throw refused ?? error; }
    finally { try { db.setAuthorizer(null); } finally { active = false; } }
  };
}

/** A null-schema authorizer read is safe only when that name resolves uniquely to a real main table. */
function unambiguousMainTables(db: SqliteBaselineDatabase, schema: readonly SchemaRow[]): ReadonlySet<string> {
  const main = new Set(schema.filter(row => row.type === 'table').map(row => fold(row.name)));
  const schemas = db.prepare('PRAGMA database_list').all() as {name:string}[];
  for (const {name} of schemas) {
    if (name === 'main') continue;
    const quoted = '"' + name.replaceAll('"','""') + '"';
    for (const row of db.prepare(`SELECT name FROM ${quoted}.sqlite_schema WHERE type IN ('table','view')`).all() as {name:string}[]) main.delete(fold(row.name));
  }
  return main;
}

export const SQLITE_SIDECAR_SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;

const linkedFileError = () =>
  new ActionError("actions.forbidden", "Storage file is a link", {
    kind: "forbidden",
    text_key: "workbench.storage.error.linked-file",
  });

const escapedPathError = () =>
  new ActionError("actions.forbidden", "Storage path escapes its directory", {
    kind: "forbidden",
    text_key: "common.error.forbidden",
  });

const nonRegularFileError = () =>
  new ActionError("actions.forbidden", "Storage target is not a regular file", {
    kind: "forbidden",
    text_key: "common.error.forbidden",
  });

/** Rejects any path that escapes `root` after canonicalizing symlinks (`C-03`). */
export function assertPathInsideRoot(root: string, target: string): void {
  if (!isPathInsideRoot(root, target)) throw escapedPathError();
}

/** Rejects symlinks (including dangling links) without following them (`C-03`). */
export function assertNotSymbolicLink(file: string): void {
  let isLink: boolean;
  try {
    isLink = lstatSync(file).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return;
    throw error;
  }
  if (isLink) throw linkedFileError();
}

/**
 * Ensures a SQLite file, its parent directory, and its `-wal`/`-shm`/`-journal` sidecars stay inside `root`
 * and are not symlinks (`C-03`).
 */
export function assertSafeSqlitePath(
  root: string,
  file: string,
  options?: { createDirectory?: boolean },
): void {
  const directory = dirname(file);
  assertPathInsideRoot(root, directory);
  if (options?.createDirectory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPathInsideRoot(root, file);
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) assertNotSymbolicLink(file + suffix);
}

/**
 * Pre-creates or validates a SQLite file at `0600` using `O_NOFOLLOW` and `fchmodSync` BEFORE SQLite opens it,
 * so symlinks are never followed and closing this descriptor never drops SQLite's advisory locks on POSIX.
 */
export function prepareOwnerOnlySqliteFile(file: string): void {
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_CREAT | fsConstants.O_RDWR | fsConstants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ELOOP") throw linkedFileError();
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw nonRegularFileError();
    if ((stat.mode & 0o077) !== 0) {
      try {
        fchmodSync(fd, 0o600);
      } catch {
        // Mode is best-effort on this volume.
      }
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Narrows a SQLite file and its sidecars to `0600` without opening/closing a descriptor (preserving POSIX
 * `fcntl` advisory locks held by SQLite) and without following symlinks.
 */
export function narrowSqliteSidecarsOwnerOnly(file: string): void {
  for (const suffix of ["", "-wal", "-shm"] as const) {
    const target = file + suffix;
    let stat;
    try {
      stat = lstatSync(target);
    } catch {
      continue;
    }
    if (!stat.isFile() || (stat.mode & 0o077) === 0) continue;
    try {
      chmodSync(target, 0o600);
    } catch {
      // Mode is best-effort on this volume.
    }
  }
}

/**
 * Validates an existing SQLite store path without creating it: rejects symlinks (including dangling links)
 * on the file and its sidecars, verifies root containment, and returns `undefined` if absent or zero bytes.
 */
export function statExistingSafeSqliteFile(root: string, file: string) {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) assertNotSymbolicLink(file + suffix);
  assertPathInsideRoot(root, file);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw nonRegularFileError();
  if (stat.size === 0) return undefined;
  return stat;
}

/**
 * Reads a regular file without following symlinks (`O_NOFOLLOW | O_NONBLOCK`), optionally verifying containment
 * inside `rootDir`. Returns `null` only on `ENOENT`; refuses symlinks (`ELOOP`) and non-regular files.
 */
export function readRegularFileNoFollow(filePath: string, rootDir?: string): Buffer | null {
  if (rootDir !== undefined) assertPathInsideRoot(rootDir, filePath);
  let fd: number;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") throw linkedFileError();
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw nonRegularFileError();
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

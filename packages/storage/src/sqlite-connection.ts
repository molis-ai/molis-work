import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { lstatSync } from "node:fs";
import { basename, isAbsolute, relative } from "node:path";
import { backup as backupDatabase, DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isPromise } from "node:util/types";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor, rollbackPreservingError, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";

/** R8 / L5-13: default SQLite lock wait window. A caller may select an immediate or shorter wait. */
export const SQLITE_BUSY_TIMEOUT_MS = 5_000;

/** What a baseline or owner boundary needs from a connection: `node:sqlite` itself and the project connection both fit. */
export interface SqliteBaselineDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[]; run(...params: unknown[]): unknown };
}

/** Storage ownership and diagnostic error codes (`path` in `details` is relative to the Home, or just the file's name). */
export const storageErrors = defineErrorCodes("storage", {
  space_ownership_mismatch: "forbidden",
  schema_version_mismatch: "invalid",
});

/** What a refusal may show about where the store is: never the absolute path. */
export function sqliteStoreLabel(path: string, home?: string): string {
  if (home !== undefined) {
    const inside = relative(home, path);
    if (inside && !inside.startsWith("..") && !isAbsolute(inside)) return inside;
  }
  return basename(path);
}

/** Diagnostic refusal constructor for versioned files / catalog format checks. */
export function sqliteVersionRefusal(path: string, found: number, expected: number, home?: string) {
  const store = sqliteStoreLabel(path, home);
  return storageErrors.schema_version_mismatch(
    `Store schema version mismatch: found ${found}, expected ${expected}`,
    !Number.isSafeInteger(found) || found <= 0
      ? { key: "workbench.storage.error.format-unreadable", args: { store } }
      : { key: "workbench.storage.error.version-mismatch", args: { store, found, expected } },
    { path: store, found, expected });
}

/** Structural description of a SQLite database (tables, columns, CHECKs, foreign keys, indexes) used by DDL inspection & sync trigger compilers. */
export interface SqliteSchemaShape {
  tables: Record<string, {
    columns: Array<{ name: string; type: string; notnull: boolean; default: string | null; pk: number }>;
    checks: string[];
    foreign_keys: Array<{ table: string; from: string; to: string | null; on_delete: string; on_update: string }>;
    indexes: Array<{ name: string; unique: boolean; columns: string[]; where: string | null }>;
  }>;
}

const squash = (text: string) => text.replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim();

function checkClauses(sql: string): string[] {
  const clauses: string[] = [];
  const pattern = /\bCHECK\s*\(/giu;
  for (let match = pattern.exec(sql); match; match = pattern.exec(sql)) {
    let depth = 1, index = match.index + match[0].length;
    for (; index < sql.length && depth > 0; index += 1) {
      if (sql[index] === "(") depth += 1;
      else if (sql[index] === ")") depth -= 1;
    }
    clauses.push(squash(sql.slice(match.index + match[0].length, index - 1)));
  }
  return clauses.sort();
}

export function describeSqliteSchema(db: SqliteBaselineDatabase): SqliteSchemaShape {
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string; sql: string }>;
  const shape: SqliteSchemaShape = { tables: {} };
  for (const table of tables) {
    const quoted = `"${table.name.replace(/"/g, '""')}"`;
    const columns = (db.prepare(`PRAGMA table_info(${quoted})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>)
      .map(column => ({ name: column.name, type: column.type.toUpperCase(), notnull: Boolean(column.notnull), default: column.dflt_value, pk: column.pk }));
    const foreignKeys = (db.prepare(`PRAGMA foreign_key_list(${quoted})`).all() as Array<{ table: string; from: string; to: string | null; on_delete: string; on_update: string }>)
      .map(key => ({ table: key.table, from: key.from, to: key.to, on_delete: key.on_delete, on_update: key.on_update }))
      .sort((left, right) => compareCodeUnits(`${left.table}.${left.from}`, `${right.table}.${right.from}`));
    const indexes = (db.prepare(`PRAGMA index_list(${quoted})`).all() as Array<{ name: string; unique: number; origin: string }>)
      .map(index => {
        const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(index.name) as { sql: string | null } | undefined)?.sql ?? null;
        const where = sql && /\bWHERE\b/iu.test(sql) ? squash(sql.slice(sql.search(/\bWHERE\b/iu) + 5)) : null;
        const indexColumns = (db.prepare(`PRAGMA index_info("${index.name.replace(/"/g, '""')}")`).all() as Array<{ name: string | null }>).map(column => column.name ?? "<expr>");
        return { name: index.origin === "c" ? index.name : `auto:${index.origin}:${indexColumns.join(",")}`, unique: Boolean(index.unique), columns: indexColumns, where };
      })
      .sort((left, right) => compareCodeUnits(left.name, right.name));
    shape.tables[table.name] = { columns, checks: checkClauses(table.sql ?? ""), foreign_keys: foreignKeys, indexes };
  }
  return shape;
}

const WHITESPACE = new Set([" ", "\t", "\n", "\f", "\r"]);
const QUOTE_END: Readonly<Record<string, string>> = { "'": "'", '"': '"', "`": "`", "[": "]" };

/** What SQLite takes as part of a word (its `IdChar`), so the `$` in `a$b` is not read as a named parameter. */
const isWordCharacter = (character: string) => /[A-Za-z0-9_$]/.test(character) || character > "\x7f";
const isDigit = (character: string | undefined) => character !== undefined && character >= "0" && character <= "9";

/** Where the comment starting at `at` ends, or `at` when none starts there. As SQLite reads them, an unterminated one runs to the end. */
function afterComment(sql: string, at: number): number {
  if (sql[at] === "-" && sql[at + 1] === "-") {
    const end = sql.indexOf("\n", at + 2);
    return end < 0 ? sql.length : end + 1;
  }
  if (sql[at] === "/" && sql[at + 1] === "*") {
    const end = sql.indexOf("*/", at + 2);
    return end < 0 ? sql.length : end + 2;
  }
  return at;
}

/** Where the quoted text starting at `at` ends. A doubled closing quote stays inside it; `[…]` has no such escape. */
function afterQuoted(sql: string, at: number): number {
  const close = QUOTE_END[sql[at]!]!;
  for (let i = sql.indexOf(close, at + 1); i >= 0; i = sql.indexOf(close, i + 2)) {
    if (close === "]" || sql[i + 1] !== close) return i + 1;
  }
  return sql.length;
}

/**
 * Reads one statement the way SQLite's tokenizer does, without parsing it, for what `node:sqlite` will not refuse by itself: it compiles
 * only the first of several statements and quietly drops the rest, and it binds NULL to a parameter it is not given. So this throws on
 * anything after the first statement but white space and comments (a `CREATE TRIGGER`, whose body has semicolons, belongs in `exec`),
 * on no statement at all and on a named parameter, and returns how many positional values the statement takes.
 */
export function readSqlStatementShape(sql: string): { readonly parameters: number } {
  let parameters = 0, started = false, ended = false;
  for (let at = 0; at < sql.length;) {
    const character = sql[at]!;
    if (WHITESPACE.has(character)) { at += 1; continue; }
    const afterIt = afterComment(sql, at);
    if (afterIt !== at) { at = afterIt; continue; }
    if (character === ";") {
      if (!started) break;
      ended = true;
      at += 1;
      continue;
    }
    if (ended) throw new RangeError("The supplied SQL string contains more than one statement");
    started = true;
    if (character in QUOTE_END) { at = afterQuoted(sql, at); continue; }
    if (character === "?") {
      let end = at + 1;
      while (isDigit(sql[end])) end += 1;
      parameters = end === at + 1 ? parameters + 1 : Math.max(parameters, Number(sql.slice(at + 1, end)));
      at = end;
      continue;
    }
    if (character === ":" || character === "@" || (character === "$" && isWordCharacter(sql[at + 1] ?? " "))) {
      throw new TypeError("Named parameters are not supported; use positional ones");
    }
    if (isWordCharacter(character)) {
      let end = at + 1;
      while (end < sql.length && isWordCharacter(sql[end]!)) end += 1;
      at = end;
      continue;
    }
    at += 1;
  }
  if (!started) throw new RangeError("The supplied SQL string contains no statements");
  return { parameters };
}

/** The tokens of a statement as SQLite takes it apart, without its comments: words in capitals, quoted text whole, and each sign by itself. */
export function sqliteTokens(sql: string): string[] {
  const tokens: string[] = [];
  for (let at = 0; at < sql.length;) {
    const start = at, character = sql[at]!;
    at = WHITESPACE.has(character) ? at + 1 : afterComment(sql, at);
    if (at !== start) continue;
    if (character in QUOTE_END) { tokens.push(sql.slice(start, at = afterQuoted(sql, at))); continue; }
    do at += 1; while (isWordCharacter(character) && at < sql.length && isWordCharacter(sql[at]!));
    tokens.push(sql.slice(start, at).toUpperCase());
  }
  return tokens;
}

// Keep offsets into the original SQL. Only unquoted CREATE tokens can introduce a declaration.
export function sqliteCreations(schema: string) {
  const starts: number[] = [];
  let sql = "", copied = 0;
  for (let at = 0; at < schema.length;) {
    const end = afterComment(schema, at);
    if (end !== at) {
      sql += schema.slice(copied, at) + " ".repeat(end - at);
      at = copied = end;
    } else if (schema[at]! in QUOTE_END) {
      at = afterQuoted(schema, at);
    } else if (isWordCharacter(schema[at]!)) {
      const start = at++;
      while (at < schema.length && isWordCharacter(schema[at]!)) at++;
      if (at - start === 6 && schema.slice(start, at).toUpperCase() === "CREATE") starts.push(start);
    } else at++;
  }
  sql += schema.slice(copied);

  const header = /CREATE\s+(?:VIRTUAL\s+)?(TABLE|(?:UNIQUE\s+)?INDEX|TRIGGER|VIEW)(\s+IF\s+NOT\s+EXISTS\b)?\s+/iy;
  const identifier = /"((?:""|[^"])+)"|`((?:``|[^`])+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*)/y;
  const qualified = /\s*\.\s*/y;
  const objects = [];
  for (const index of starts) {
    header.lastIndex = index;
    const match = header.exec(sql);
    if (!match) continue;
    identifier.lastIndex = header.lastIndex;
    let id = identifier.exec(sql);
    if (!id) continue;
    qualified.lastIndex = identifier.lastIndex;
    if (qualified.test(sql)) {
      identifier.lastIndex = qualified.lastIndex;
      id = identifier.exec(sql);
      if (!id) continue;
    }
    const name = (id[1]?.replaceAll('""', '"') ?? id[2]?.replaceAll("``", "`") ?? id[3] ?? id[4]!).toLowerCase();
    objects.push({ index, name, kind: match[1]!.toUpperCase(), insertAt: match[2] ? undefined : header.lastIndex });
  }
  return { sql, objects };
}

const hasSidecar = (path: string) => ["-wal", "-shm", "-journal"].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }) !== undefined);

/** A connection that cannot write, and leaves no side files behind when the store is closed (a read-only open of a WAL store does otherwise). */
function readOnlyConnection(path: string): DatabaseSync {
  const location = pathToFileURL(path);
  if (!hasSidecar(path)) location.searchParams.set("immutable", "1");
  return new DatabaseSync(location.href, { readOnly: true });
}

/** Reads a store without writing it, and without leaving side files behind on a closed WAL store. */
export function readSqliteStore<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = readOnlyConnection(path);
  try { return read(db); }
  finally { db.close(); }
}

/** The SQL and ordered, non-null text columns come from the table owner. Together the columns uniquely identify a position. */
export function readSqliteKeysetPage(db: DatabaseSync, request: PageRequest, selectWhere: string,
  parameters: readonly SQLInputValue[], columns: readonly string[],
  reader: string, resource: readonly unknown[] = [selectWhere, parameters], key?: Uint8Array): Page<Record<string, SQLOutputValue>> {
  const size = pageSize(request.page_size, 200);
  const cursor = pageCursor(columns.map(() => "text" as const), reader, ["sqlite", columns, ...resource], key);
  const after = cursor.decode(request.cursor) ?? [];
  const order = columns.join(", ");
  const seek = after.length ? ` AND (${order}) > (${sqlPlaceholders(columns.length)})` : "";
  const items = db.prepare(`${selectWhere}${seek} ORDER BY ${order} LIMIT ?`).all(...parameters, ...after, BigInt(size) + 1n);
  if (items.length <= size) return { items, next_cursor: null };
  items.pop();
  const last = items[items.length - 1]!;
  return { items, next_cursor: cursor.encode(...columns.map(column => String(last[column]))) };
}

export type KeysetCursorField = "text" | "integer" | "number" | "nullableText" | "boolean";

export interface KeysetColumnSpec {
  /** SQL column or expression used in the WHERE tuple seek and ORDER BY clause (must be NOT NULL for multi-column tuples). */
  readonly name: string;
  /** Cursor field type validated by `pageCursor`. */
  readonly type: KeysetCursorField;
  /** Result row property name when aliased (e.g. `rowid AS row_position` -> `property: "row_position"`). Defaults to `name`. */
  readonly property?: string;
}

export interface ReadKeysetPageOptions<Row extends Record<string, unknown> = Record<string, SQLOutputValue>, Item = Row> {
  readonly request: PageRequest;
  readonly defaultSize?: number;
  /** `SELECT ... FROM ... [WHERE ...]` without trailing `ORDER BY` or `LIMIT`. */
  readonly selectWhere: string;
  /** Override `WHERE` detection when appending the keyset seek predicate. */
  readonly hasWhere?: boolean;
  readonly parameters?: readonly SQLInputValue[];
  readonly columns: readonly KeysetColumnSpec[];
  readonly direction?: "asc" | "desc";
  readonly reader: string;
  readonly resource?: readonly unknown[];
  readonly key?: Uint8Array;
  readonly mapRow?: (row: Row) => Item;
  /** Optional cursor tuple extractor when `selectWhere` does not directly project every keyset column. */
  readonly cursorValues?: (row: Row, item: Item) => readonly (string | number | boolean | null)[];
}

function readKeysetColumnValue(row: Record<string, unknown>, column: KeysetColumnSpec): string | number | boolean | null {
  const raw = row[column.property ?? column.name];
  if (column.type === "nullableText") return raw === null || raw === undefined ? null : String(raw);
  if (column.type === "text") return String(raw);
  if (column.type === "boolean") return Boolean(raw);
  return Number(raw);
}

/**
 * Generalized SQLite keyset pagination supporting `DatabaseSync` and `SqliteDatabase`, `ASC`/`DESC` ordering,
 * typed cursor columns, and optional row mapping while preserving `pageCursor` AAD binding.
 */
export function readKeysetPage<Row extends Record<string, unknown> = Record<string, SQLOutputValue>, Item = Row>(
  db: SqliteBaselineDatabase,
  options: ReadKeysetPageOptions<Row, Item>,
): Page<Item> {
  const { columns } = options;
  if (columns.length === 0) throw new RangeError("readKeysetPage requires at least one cursor column");
  const size = pageSize(options.request.page_size, options.defaultSize ?? 200);
  const direction = options.direction ?? "asc";
  const parameters = options.parameters ?? [];
  const columnNames = columns.map(column => column.name);
  const cursor = pageCursor(
    columns.map(column => column.type),
    options.reader,
    options.resource ?? ["sqlite", columnNames, direction, options.selectWhere, parameters],
    options.key,
  );
  const after = cursor.decode(options.request.cursor);
  const hasWhere = options.hasWhere ?? /\bWHERE\b/iu.test(options.selectWhere);
  const op = direction === "desc" ? "<" : ">";
  const dirSql = direction === "desc" ? "DESC" : "ASC";
  const seek = after
    ? `${hasWhere ? " AND " : " WHERE "}${columns.length === 1 ? `${columnNames[0]} ${op} ?` : `(${columnNames.join(", ")}) ${op} (${sqlPlaceholders(columns.length)})`}`
    : "";
  const orderBy = columnNames.map(name => `${name} ${dirSql}`).join(", ");
  const seekParams: SQLInputValue[] = after ? after.map(value => (typeof value === "boolean" ? (value ? 1 : 0) : value)) : [];
  const rows = db.prepare(`${options.selectWhere}${seek} ORDER BY ${orderBy} LIMIT ?`)
    .all(...parameters, ...seekParams, BigInt(size) + 1n) as Row[];
  const more = rows.length > size;
  const visible = more ? rows.slice(0, size) : rows;
  const items = options.mapRow ? visible.map(options.mapRow) : visible as unknown as Item[];
  if (!more) return { items, next_cursor: null };
  const lastRow = visible[visible.length - 1]!;
  const lastItem = items[items.length - 1]!;
  const values = options.cursorValues
    ? options.cursorValues(lastRow, lastItem)
    : columns.map(column => readKeysetColumnValue(lastRow, column));
  return { items, next_cursor: cursor.encode(...values) };
}

/** The synchronous project connection. Callers share the owner’s handle instead of opening the file with another SQLite engine. */
export interface SqliteDatabase {
  readonly name: string;
  readonly open: boolean;
  readonly inTransaction: boolean;
  readonly readonly: boolean;
  prepare<Params extends unknown[] = unknown[], Row = unknown>(sql: string): SqliteStatement<Params, Row>;
  exec(sql: string): this;
  pragma(sql: string, options?: { simple?: boolean }): unknown;
  transaction<Args extends unknown[], Result>(run: (...args: Args) => Result): {
    (...args: Args): Result;
    immediate(...args: Args): Result;
  };
  function<Args extends unknown[]>(name: string, invoke: (...args: Args) => unknown): this;
  /**
   * SQLite's own authorizer (`sqlite3_set_authorizer`): asked about every table, column, function and schema change a statement
   * would touch while it is prepared, so a refusal stops the statement before any of it runs. `null` takes it away.
   */
  setAuthorizer(callback: SqliteAuthorizer | null): void;
  /** `rate` is how many pages go in each step. `progress` is told after each one; throwing from it stops the backup with that error. */
  backup(destination: string, options?: { rate?: number; progress?(info: { totalPages: number; remainingPages: number }): void }): Promise<unknown>;
  close(): this;
}

/**
 * One question of SQLite's authorizer: what the statement would do (`action`, SQLite's numbers from `SQLITE_CREATE_INDEX` to
 * `SQLITE_RECURSIVE`), the two names it gives for that action, the database (`main`, `temp`, an attached one), and the trigger or view
 * the access comes from. It answers 0 (allowed), 1 (refused, the statement fails) or 2 (a column read as NULL).
 */
export type SqliteAuthorizer = (action: number, first: string | null, second: string | null, database: string | null, origin: string | null) => number;

export interface SqliteOpenOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
}

export interface SqliteStatement<Args extends unknown[], Row> {
  get(...args: Args): Row | undefined;
  all(...args: Args): Row[];
  iterate(...args: Args): IterableIterator<Row>;
  run(...args: Args): { changes: number; lastInsertRowid: number | bigint };
}

/** SQLite's primary result codes, by number (https://sqlite.org/rescode.html). An extended code keeps its primary one in the low byte. */
const SQLITE_PRIMARY_RESULTS: Readonly<Record<number, string>> = {
  1: "SQLITE_ERROR", 2: "SQLITE_INTERNAL", 3: "SQLITE_PERM", 4: "SQLITE_ABORT", 5: "SQLITE_BUSY", 6: "SQLITE_LOCKED", 7: "SQLITE_NOMEM",
  8: "SQLITE_READONLY", 9: "SQLITE_INTERRUPT", 10: "SQLITE_IOERR", 11: "SQLITE_CORRUPT", 12: "SQLITE_NOTFOUND", 13: "SQLITE_FULL",
  14: "SQLITE_CANTOPEN", 15: "SQLITE_PROTOCOL", 16: "SQLITE_EMPTY", 17: "SQLITE_SCHEMA", 18: "SQLITE_TOOBIG", 19: "SQLITE_CONSTRAINT",
  20: "SQLITE_MISMATCH", 21: "SQLITE_MISUSE", 22: "SQLITE_NOLFS", 23: "SQLITE_AUTH", 24: "SQLITE_FORMAT", 25: "SQLITE_RANGE",
  26: "SQLITE_NOTADB", 27: "SQLITE_NOTICE", 28: "SQLITE_WARNING",
};

/** Names a failure the way SQLite does (`SQLITE_BUSY` for a busy file): `node:sqlite` gives every one the code `ERR_SQLITE_ERROR` and SQLite's own number beside it. `undefined` for anything SQLite did not raise. */
export function sqliteErrorName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { errcode } = error as { errcode?: unknown };
  return typeof errcode === "number" ? SQLITE_PRIMARY_RESULTS[errcode & 0xff] : undefined;
}

/**
 * A project connection's busy timeout and page cache; `node:sqlite`'s own defaults are 0 and 2 MB. A Host keeps every open project's connection
 * for as long as the project stays open, so each one's cache counts: 4 MB holds a project library's working set.
 */
const CACHE_SIZE_KIB = 4000;
const KNOWN_OPTIONS = new Set(["readonly", "fileMustExist", "timeout"]);

/** A file is named by URL so `mode=rw` can refuse a missing file without a race, and so a path is never read as a URI of its own. */
function databaseLocation(path: string, mustExist: boolean): string | URL {
  if (path === ":memory:" || path === "") return path;
  const url = pathToFileURL(path);
  if (mustExist) url.searchParams.set("mode", "rw");
  return url;
}

/** `node:sqlite` would store a boolean or a `Date` as whatever it makes of them, so anything outside SQLite's own types is refused here. */
function boundValue(value: unknown): SQLInputValue {
  if (value === undefined) return null;
  if (value === null || typeof value === "number" || typeof value === "string" || typeof value === "bigint" || ArrayBuffer.isView(value)) return value as SQLInputValue;
  throw new TypeError("SQLite3 can only bind numbers, strings, bigints, buffers, and null");
}

function boundValues(values: readonly unknown[], expected: number): SQLInputValue[] {
  const bound: SQLInputValue[] = [];
  for (const value of values) {
    if (Array.isArray(value)) for (const item of value) bound.push(boundValue(item));
    else bound.push(boundValue(value));
  }
  // `node:sqlite` would bind NULL to every value left out, and write it.
  if (bound.length < expected) throw new RangeError("Too few parameter values were provided");
  if (bound.length > expected) throw new RangeError("Too many parameter values were provided");
  return bound;
}

/** A row as callers read it: an ordinary object, a BLOB as a `Buffer` over the same bytes. Spreading keeps a column named `__proto__` an own property. */
function plainRow(row: unknown): Record<string, unknown> {
  const plain: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const column in plain) {
    const value = plain[column];
    if (value instanceof Uint8Array) plain[column] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return plain;
}

class ProjectStatement<Args extends unknown[], Row> implements SqliteStatement<Args, Row> {
  private returnsData: boolean | undefined;

  constructor(private readonly statement: StatementSync, private readonly parameters: number) {}

  /** Without this, a write through `get`, `all` or `iterate` runs and answers as if it had read nothing. */
  private assertReturnsData(): void {
    this.returnsData ??= this.statement.columns().length > 0;
    if (!this.returnsData) throw new TypeError("This statement does not return data. Use run() instead");
  }

  get(...args: Args): Row | undefined {
    this.assertReturnsData();
    const row = this.statement.get(...boundValues(args, this.parameters));
    return row === undefined ? undefined : plainRow(row) as Row;
  }

  all(...args: Args): Row[] {
    this.assertReturnsData();
    return this.statement.all(...boundValues(args, this.parameters)).map(row => plainRow(row) as Row);
  }

  iterate(...args: Args): IterableIterator<Row> {
    this.assertReturnsData();
    const rows = this.statement.iterate(...boundValues(args, this.parameters));
    return {
      [Symbol.iterator]() { return this; },
      next() {
        const step = rows.next();
        return step.done ? { done: true, value: undefined } : { done: false, value: plainRow(step.value) as Row };
      },
      return() {
        rows.return?.();
        return { done: true, value: undefined };
      },
    };
  }

  run(...args: Args): { changes: number; lastInsertRowid: number | bigint } {
    const { changes, lastInsertRowid } = this.statement.run(...boundValues(args, this.parameters));
    return { changes: Number(changes), lastInsertRowid };
  }
}

/** Observe a real promise's late rejection without starting a lazy thenable after rollback. */
export function isAsyncDatabaseResult(result: unknown): boolean {
  if (!isPromise(result)) return isThenable(result);
  void Promise.prototype.then.call(result, undefined, () => undefined);
  return true;
}

function assertSynchronousTransactionResult(result: unknown): void {
  if (isAsyncDatabaseResult(result)) throw new TypeError("Transaction function cannot return a promise");
}

/**
 * `node:sqlite` behind the project connection's interface. Where it is quieter than callers may assume (it drops a second statement,
 * binds NULL to a missing value, runs a write through `get`), this refuses, so the difference cannot become silent damage to data
 * (specs/sqlite-driver-switch §3).
 */
class ProjectConnection implements SqliteDatabase {
  private cacheSized = false;
  private savepoints = 0;
  private afterCommitEffects: Array<() => void> = [];

  queueAfterCommit(effect: () => void): boolean {
    if (!this.inTransaction) return false;
    this.afterCommitEffects.push(effect);
    return true;
  }

  private flushAfterCommit(): void {
    if (this.afterCommitEffects.length === 0) return;
    const pending = this.afterCommitEffects;
    this.afterCommitEffects = [];
    for (const effect of pending) {
      try {
        effect();
      } catch {
        // Post-commit observers must never fail a committed write.
      }
    }
  }

  constructor(private readonly database: DatabaseSync, readonly name: string, readonly readonly: boolean) {
    // Not in the Node 22 types the repository compiles against. Node has it from v24.12.0 and turns it on by default from v24.14.0,
    // so on the locked Node this only says so; it keeps a connection from writing to the schema or corrupting the file by pragma.
    (database as DatabaseSync & { enableDefensive(active: boolean): void }).enableDefensive(true);
  }

  get open(): boolean { return this.database.isOpen; }
  get inTransaction(): boolean { return this.database.isOpen && this.database.isTransaction; }

  private assertOpen(): void {
    if (!this.database.isOpen) throw new TypeError("The database connection is not open");
  }

  /**
   * Before the connection's first prepared statement, not at open: this pragma reads the file, and an open must not (it would fail on a
   * file that is no database, and give a WAL library its `-shm`, before anyone has asked to read it). It cannot wait on a lock, so a
   * busy library costs the statement's own timeout and no more. Whatever SQLite raises here (busy, not a database, corrupt, a hot
   * journal on a read-only connection) costs only the larger cache: the statement that follows reads the same file and reports it,
   * and the next one tries again.
   */
  private sizeCache(): void {
    if (this.cacheSized) return;
    const { timeout } = this.database.prepare("PRAGMA busy_timeout").get() as { timeout: number };
    this.database.exec("PRAGMA busy_timeout = 0");
    try {
      this.database.exec(`PRAGMA cache_size = -${CACHE_SIZE_KIB}`);
      this.cacheSized = true;
    } catch (error) {
      if (sqliteErrorName(error) === undefined) throw error;
    } finally {
      this.database.exec(`PRAGMA busy_timeout = ${timeout}`);
    }
  }

  prepare<Params extends unknown[] = unknown[], Row = unknown>(sql: string): SqliteStatement<Params, Row> {
    this.assertOpen();
    const { parameters } = readSqlStatementShape(sql);
    this.sizeCache();
    return new ProjectStatement<Params, Row>(this.database.prepare(sql), parameters);
  }

  exec(sql: string): this {
    this.assertOpen();
    const wasInTransaction = this.inTransaction;
    this.database.exec(sql);
    if (wasInTransaction && !this.inTransaction) {
      const trimmed = sql.trim();
      if (/^(?:COMMIT|END)\b/iu.test(trimmed)) this.flushAfterCommit();
      else this.afterCommitEffects = [];
    }
    return this;
  }

  /** On a statement of its own: `PRAGMA x = y` has no columns, which `prepare` refuses for a read. */
  pragma(sql: string, options?: { simple?: boolean }): unknown {
    this.assertOpen();
    const rows = this.database.prepare(`PRAGMA ${sql}`).all().map(plainRow);
    return options?.simple ? Object.values(rows[0] ?? {})[0] : rows;
  }

  transaction<Args extends unknown[], Result>(run: (...args: Args) => Result) {
    const wrapped = (mode: string) => (...args: Args): Result => {
      const nested = this.inTransaction, name = `_tx_${this.savepoints + 1}`;
      const effectsMark = this.afterCommitEffects.length;
      this.exec(nested ? `SAVEPOINT ${name}` : `BEGIN ${mode}`);
      this.savepoints += 1;
      try {
        const result = run(...args);
        // A `transaction(async …)` would commit at its first `await` and write the rest outside the transaction.
        assertSynchronousTransactionResult(result);
        this.database.exec(nested ? `RELEASE ${name}` : "COMMIT");
        if (!nested && !this.inTransaction) this.flushAfterCommit();
        return result;
      } catch (error) {
        if (nested) this.afterCommitEffects.length = effectsMark;
        else this.afterCommitEffects = [];
        // SQLite may have rolled back by itself (disk full, ON CONFLICT ROLLBACK); a second ROLLBACK would replace the error that says why.
        rollbackPreservingError(error, () => { if (this.inTransaction) this.database.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK"); });
        throw error;
      } finally { this.savepoints -= 1; }
    };
    return Object.assign(wrapped(""), { immediate: wrapped("IMMEDIATE") });
  }

  setAuthorizer(callback: SqliteAuthorizer | null): void {
    this.assertOpen();
    // Not in the Node 22 types either; Node has it from v24.10.0, and the locked Node is newer.
    (this.database as DatabaseSync & { setAuthorizer(callback: SqliteAuthorizer | null): void }).setAuthorizer(callback);
  }

  function<Args extends unknown[]>(name: string, invoke: (...args: Args) => unknown): this {
    this.assertOpen();
    // The function itself, not a wrapper: its `length` is the arity SQLite is told.
    const body: unknown = invoke;
    this.database.function(name, body as (...args: SQLOutputValue[]) => SQLInputValue);
    return this;
  }

  async backup(destination: string, options?: { rate?: number; progress?(info: { totalPages: number; remainingPages: number }): void }): Promise<void> {
    this.assertOpen();
    await backupDatabase(this.database, destination, options ?? {});
  }

  close(): this {
    if (this.database.isOpen) this.database.close();
    return this;
  }
}

/** Defers `effect` until the active `ProjectConnection` transaction commits; returns `false` when not inside one. */
export function deferSqliteAfterCommit(db: unknown, effect: () => void): boolean {
  return db instanceof ProjectConnection ? db.queueAfterCommit(effect) : false;
}

/** Minimal synchronous SQLite handle accepted by `runImmediateTransaction`: `DatabaseSync`, `SqliteDatabase`, or a bare `SqliteBaselineDatabase`. */
export interface ImmediateTransactionDatabase {
  exec(sql: string): unknown;
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
  readonly isOpen?: boolean;
  readonly open?: boolean | (() => void);
  transaction?<T>(operation: () => T): (() => T) & { immediate(): T };
}

export interface ImmediateTransactionOptions {
  /** How to handle an already-open transaction: `"savepoint"` (default) nests via `SAVEPOINT`; `"reject"` throws. */
  readonly nested?: "savepoint" | "reject";
  /** Prefix for generated savepoint names (`[A-Za-z_][A-Za-z0-9_]*`). Defaults to `"_storage_tx"`. */
  readonly savepointPrefix?: string;
}

const SAVEPOINT_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const immediateSavepointDepth = new WeakMap<object, number>();

/**
 * Runs `work` inside one synchronous immediate SQLite transaction (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`), automatically
 * nesting via `SAVEPOINT` when `db` is already inside a transaction (or when a bare connection does not expose transaction state).
 * Delegates to `db.transaction(work).immediate()` when available so `ProjectConnection` preserves after-commit hooks.
 */
export function runImmediateTransaction<T>(
  db: ImmediateTransactionDatabase,
  work: () => T,
  options: ImmediateTransactionOptions = {},
): T {
  const nestedMode = options.nested ?? "savepoint";
  const inTx = db.isTransaction ?? db.inTransaction;
  if (nestedMode === "reject" && (inTx === true || (immediateSavepointDepth.get(db) ?? 0) > 0)) {
    throw new Error("Nested SQLite transaction is not allowed");
  }
  if (typeof db.transaction === "function") {
    return db.transaction(work).immediate();
  }
  const prefix = options.savepointPrefix ?? "_storage_tx";
  if (!SAVEPOINT_PREFIX.test(prefix)) {
    throw new TypeError(`Invalid SQLite savepoint prefix: ${JSON.stringify(prefix)}`);
  }
  // When a bare database handle does not report `isTransaction`/`inTransaction`, SAVEPOINT works both standalone and nested.
  const useSavepoint = inTx !== false;
  const depth = immediateSavepointDepth.get(db) ?? 0;
  const name = `${prefix}_${depth}`;
  db.exec(useSavepoint ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
  immediateSavepointDepth.set(db, depth + 1);
  try {
    const result = work();
    assertSynchronousTransactionResult(result);
    db.exec(useSavepoint ? `RELEASE ${name}` : "COMMIT");
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => {
      if (db.isOpen === false || db.open === false) return;
      if ((db.isTransaction ?? db.inTransaction) === false) return;
      db.exec(useSavepoint ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
    });
    throw error;
  } finally {
    if (depth === 0) immediateSavepointDepth.delete(db);
    else immediateSavepointDepth.set(db, depth);
  }
}

/** Opens only the connection. Schema setup, WAL and foreign-key policy belong to the store using it. */
export function openSqliteConnection(path: string, options: SqliteOpenOptions = {}): SqliteDatabase {
  // `node:sqlite` spells this one `readOnly` and ignores any other spelling, which leaves the connection writable.
  for (const option of Object.keys(options)) if (!KNOWN_OPTIONS.has(option)) throw new TypeError(`Unknown SQLite connection option: ${option}`);
  const readonly = options.readonly === true;
  const database = new DatabaseSync(databaseLocation(path, options.fileMustExist === true && !readonly), { readOnly: readonly, timeout: options.timeout ?? SQLITE_BUSY_TIMEOUT_MS });
  return new ProjectConnection(database, path, readonly);
}

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { describeSqliteSchema, openSqliteConnection, sqliteErrorName, sqliteVersionRefusal, type SqliteDatabase } from "./sqlite-connection.js";

const same = (a: Stats, b: Stats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mode === b.mode &&
  a.nlink === b.nlink &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
const invalid = (file: string) =>
  new ActionError("actions.input_invalid", `Snapshot source is linked or not a regular file: ${file}`, {
    kind: "invalid", text_key: "workbench.storage.error.snapshot-file", text_args: { file },
  });
const changed = (file: string) =>
  new ActionError("actions.conflict", `File changed during snapshot: ${file}`, {
    kind: "conflict", text_key: "workbench.storage.error.snapshot-changed", text_args: { file },
  });

/** Metadata only: callers must exclude ownership databases before opening any file descriptor. */
export function snapshotFileStat(file: string): Stats {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw invalid(file);
  return info;
}

function openFile(file: string) {
  const before = snapshotFileStat(file);
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!same(before, fstatSync(descriptor))) throw changed(file);
    return { descriptor, before };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function unchanged(file: string, descriptor: number, before: Stats) {
  if (
    !same(before, fstatSync(descriptor)) ||
    !same(before, lstatSync(file)) ||
    realpathSync(file) !== file
  )
    throw changed(file);
}

/** File-header classification, not a raw database copy. Never call this on an ownership lock. */
export function isSnapshotSqlite(file: string): boolean {
  const { descriptor, before } = openFile(file);
  try {
    const header = Buffer.alloc(16);
    const count = readSync(descriptor, header, 0, header.length, 0);
    unchanged(file, descriptor, before);
    return count === 16 && header.equals(Buffer.from("SQLite format 3\0"));
  } finally {
    closeSync(descriptor);
  }
}

/** Bounded owner metadata or key identity; the caller decides whether contents may enter a payload. */
export function readSnapshotFile(file: string, maximumBytes: number): Buffer {
  const { descriptor, before } = openFile(file);
  try {
    if (before.size > maximumBytes)
      throw new ActionError("actions.input_invalid", `Snapshot metadata exceeds size limit: ${file}`, {
        kind: "invalid", text_key: "workbench.storage.error.snapshot-too-large", text_args: { file },
      });
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (!read) throw changed(file);
      offset += read;
    }
    unchanged(file, descriptor, before);
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

/** Hash in bounded memory; private output and same-Home key references share this file safety check. */
export function snapshotFileDigest(file: string): { size: number; sha256: string } {
  const { descriptor, before } = openFile(file);
  try {
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(1024 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const read = readSync(
        descriptor,
        buffer,
        0,
        Math.min(buffer.length, before.size - offset),
        offset,
      );
      if (!read) throw changed(file);
      hash.update(buffer.subarray(0, read));
      offset += read;
    }
    unchanged(file, descriptor, before);
    return { size: offset, sha256: hash.digest("hex") };
  } finally {
    closeSync(descriptor);
  }
}

const invalidSnapshot = (message: string) =>
  new ActionError("actions.input_invalid", message, { kind: "invalid", text_key: "common.error.invalid" });
const changedDatabase = (file: string) =>
  new ActionError("actions.conflict", `Database changed during snapshot: ${file}`, {
    kind: "conflict", text_key: "workbench.storage.error.snapshot-changed", text_args: { file },
  });

export interface SqliteSnapshotOptions {
  readonly signal?: AbortSignal;
  /** Online backup inside the live resident Host that already holds `storage-owner`: tolerates concurrent WAL writes while verifying the copied standalone snapshot. */
  readonly online?: boolean;
}

export interface SqliteSnapshotInfo {
  readonly user_version: number;
  readonly schema_sha256: string;
  readonly integrity_check: "ok";
  readonly foreign_key_check: "ok";
}

function inspect(database: SqliteDatabase, file: string, options: SqliteSnapshotOptions, previous?: SqliteSnapshotInfo): SqliteSnapshotInfo {
  try {
    return inspectDatabase(database, file, previous);
  } catch (error) {
    if (error !== options.signal?.reason && sqliteErrorName(error) === "SQLITE_ERROR")
      throw invalidSnapshot(`Snapshot schema or integrity check failed: ${file}`);
    throw error;
  }
}

/** The copy keeps the source's version and structure and passes SQLite's own integrity and foreign-key checks. */
function inspectDatabase(database: SqliteDatabase, file: string, previous?: SqliteSnapshotInfo): SqliteSnapshotInfo {
  const userVersion = Number(database.pragma("user_version", { simple: true }));
  if (previous && userVersion !== previous.user_version) throw changedDatabase(file);
  const schemaHash = sha256Json(describeSqliteSchema(database));
  if (previous && schemaHash !== previous.schema_sha256) throw changedDatabase(file);
  const integrity = database.pragma("integrity_check") as Array<Record<string, unknown>>;
  if (!integrity.length || !integrity.every(row => Object.values(row).every(value => value === "ok")))
    throw invalidSnapshot(`Snapshot integrity check failed: ${file}`);
  if (database.prepare("PRAGMA foreign_key_check").all().length)
    throw invalidSnapshot(`Snapshot foreign key check failed: ${file}`);
  return { user_version: userVersion, schema_sha256: schemaHash, integrity_check: "ok", foreign_key_check: "ok" };
}

/**
 * A copy of a database that is in use, as it stands at one moment. It is made in one step, off the main thread: one made in parts begins again
 * at every write in between, and beside a busy writer it never ends. What is in it is not checked: it may be as broken as the source is.
 */
export async function copySqliteInUse(source: string, destination: string): Promise<void> {
  const database = openSqliteConnection(source, { readonly: true, fileMustExist: true, timeout: 5_000 });
  try { await database.backup(destination, { rate: 0x7fffffff }); } finally { database.close(); }
  chmodSync(destination, 0o600);
}

/** SQLite's backup API includes committed WAL pages. No live file/sidecar is copied or checkpointed. */
export async function backupSnapshotSqlite(
  source: string,
  destination: string,
  options: SqliteSnapshotOptions = {},
) {
  const before = snapshotFileStat(source);
  const online = options.online === true;
  let database: SqliteDatabase | undefined;
  try {
    database = openSqliteConnection(source, { readonly: true, fileMustExist: true, timeout: online ? 5_000 : 0 });
    options.signal?.throwIfAborted();
    const original = online ? undefined : inspect(database, source, options);
    await database.backup(destination, { rate: 128, progress: () => options.signal?.throwIfAborted() });
    options.signal?.throwIfAborted();
    const current = lstatSync(source);
    if (
      before.dev !== current.dev ||
      before.ino !== current.ino ||
      before.mode !== current.mode ||
      before.nlink !== current.nlink ||
      realpathSync(source) !== source ||
      (!online && (before.size !== current.size || before.mtimeMs !== current.mtimeMs || before.ctimeMs !== current.ctimeMs))
    )
      throw changedDatabase(source);
    chmodSync(destination, 0o600);
    const copied = openSqliteConnection(destination, { fileMustExist: true, timeout: 0 });
    let result: SqliteSnapshotInfo;
    try {
      // Only the private backup is normalized into a standalone file.
      copied.pragma("journal_mode = DELETE");
      result = inspect(copied, destination, options, original);
    } finally {
      copied.close();
    }
    const output = openSync(destination, "r");
    try {
      fsyncSync(output);
    } finally {
      closeSync(output);
    }
    return { ...snapshotFileDigest(destination), mode: before.mode & 0o777, sqlite: result };
  } catch (error) {
    if (
      error !== options.signal?.reason &&
      (sqliteErrorName(error) === "SQLITE_CORRUPT" || sqliteErrorName(error) === "SQLITE_NOTADB")
    )
      throw invalidSnapshot(`Invalid SQLite snapshot: ${source}`);
    throw error;
  } finally {
    database?.close();
  }
}

const MAXIMUM_BYTES = 64 * 1024 * 1024;

/**
 * A JSON file with a version, as its owner declares it. `parse` is the owner's own reading of the current format: it throws what it will not
 * accept. There is no upgrade (zero migration, decision 70): a file at another version is refused, never converted.
 */
export interface VersionedFile<T = unknown> {
  readonly version: number;
  readonly field: "version" | "schema_version";
  /** An owner with a larger bounded format keeps its own read ceiling. */
  readonly maximumBytes?: number;
  readonly parse: (value: unknown) => T;
}

export type VersionedFileRead<T> =
  | { readonly status: "absent" }
  | { readonly status: "current"; readonly value: T }
  /** At a version this build does not write: neither read nor overwritten. */
  | { readonly status: "other_version"; readonly found: number }
  /** It does not parse, has no version, or its owner refuses it. Not a reason to overwrite it. */
  | { readonly status: "unreadable" };

function versionIn(file: Pick<VersionedFile, "field">, value: unknown): number {
  const found = isRecord(value) ? value[file.field] : undefined;
  return Number.isSafeInteger(found) && (found as number) >= 1 ? found as number : 0;
}

// A replacement character inserted by a permissive decoder can make a damaged string look writable.
// Keep any byte order mark visible to JSON.parse, as before.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const readJson = (path: string, maximumBytes = MAXIMUM_BYTES): unknown => JSON.parse(utf8.decode(readSnapshotFile(path, maximumBytes)));

/**
 * What stands at a fixed path in a Home, without following a link. A file where one of its directories should be means nothing can stand
 * there, the same as nothing at all. Anything else in the way (no permission) is thrown for the caller to find out.
 */
export function entryAt(path: string): Stats | undefined {
  try { return lstatSync(path, { throwIfNoEntry: false }); }
  catch (error) { if (errorCode(error) === "ENOTDIR") return undefined; throw error; }
}

/** Anything else in the way counts as there, so the read finds out what it is. */
function fileThere(path: string): boolean {
  try { return entryAt(path) !== undefined; }
  catch { return true; }
}

/** What every reader of a versioned file goes through. It only reads: nothing here changes the file, and another version is not converted. */
export function readVersionedFile<T>(file: VersionedFile<T>, path: string): VersionedFileRead<T> {
  if (!fileThere(path)) return { status: "absent" };
  let value: unknown;
  try { value = readJson(path, file.maximumBytes); } catch { return { status: "unreadable" }; }
  const found = versionIn(file, value);
  if (found === 0) return { status: "unreadable" };
  if (found !== file.version) return { status: "other_version", found };
  try { return { status: "current", value: file.parse(value) }; } catch { return { status: "unreadable" }; }
}

/**
 * Before a write that would replace the file: what is at another version or cannot be read is not this program's to overwrite, whatever
 * the reader made of it in memory. Nothing is written by a refused call.
 */
export function assertVersionedFileWritable<T>(file: VersionedFile<T>, path: string, home?: string): void {
  const seen = readVersionedFile(file, path);
  if (seen.status === "absent" || seen.status === "current") return;
  throw sqliteVersionRefusal(path, seen.status === "unreadable" ? 0 : seen.found, file.version, home);
}

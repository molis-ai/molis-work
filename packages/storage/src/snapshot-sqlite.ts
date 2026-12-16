import { createHash } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, openSync, realpathSync } from "node:fs";
import { openSqliteConnection, sqliteErrorName } from "./sqlite-connection.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { describeSqliteSchema } from "./sqlite-baseline.js";
import type { SqliteDatabase } from "./sqlite.js";
import { snapshotFileDigest, snapshotFileStat } from "./snapshot-files.js";

const invalid = (message: string) =>
  new ActionError("actions.input_invalid", message, { kind: "invalid", text_key: "common.error.invalid" });
const changed = (file: string) =>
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
      throw invalid(`Snapshot schema or integrity check failed: ${file}`);
    throw error;
  }
}

/** The copy keeps the source's version and structure and passes SQLite's own integrity and foreign-key checks. */
function inspectDatabase(database: SqliteDatabase, file: string, previous?: SqliteSnapshotInfo): SqliteSnapshotInfo {
  const userVersion = Number(database.pragma("user_version", { simple: true }));
  if (previous && userVersion !== previous.user_version) throw changed(file);
  const schemaHash = createHash("sha256").update(JSON.stringify(describeSqliteSchema(database))).digest("hex");
  if (previous && schemaHash !== previous.schema_sha256) throw changed(file);
  const integrity = database.pragma("integrity_check") as Array<Record<string, unknown>>;
  if (!integrity.length || !integrity.every(row => Object.values(row).every(value => value === "ok")))
    throw invalid(`Snapshot integrity check failed: ${file}`);
  if (database.prepare("PRAGMA foreign_key_check").all().length)
    throw invalid(`Snapshot foreign key check failed: ${file}`);
  return { user_version: userVersion, schema_sha256: schemaHash, integrity_check: "ok", foreign_key_check: "ok" };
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
      throw changed(source);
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
      throw invalid(`Invalid SQLite snapshot: ${source}`);
    throw error;
  } finally {
    database?.close();
  }
}

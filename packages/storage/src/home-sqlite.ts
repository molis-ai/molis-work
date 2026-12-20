import { SQLITE_BUSY_TIMEOUT_MS } from "./sqlite-defaults.js";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertSafeSqlitePath, narrowSqliteSidecarsOwnerOnly, prepareOwnerOnlySqliteFile } from "./safe-sqlite.js";
import { ensureStorageSpace, bindDatabaseSpace, readDatabaseSpace } from './space.js';

/** The store's library file: `<home>/<store>/<store>.db`. */
export function homeSqlitePath(homeDirectory: string, storeName: string): string {
  return join(homeDirectory, storeName, `${storeName}.db`);
}

export interface HomeSqliteOpenOptions {
  /** Busy lock wait timeout in milliseconds; applied before any DDL, space binding, or journal mode change. Defaults to 5000. */
  readonly busyTimeoutMs?: number;
  /** Enforce foreign key constraints on this connection. Defaults to true. */
  readonly foreignKeys?: boolean;
  /**
   * Journal mode to apply after space ownership binding:
   * - `"preserve"` (default): do not mutate an existing database's journal mode;
   * - `"wal"`: enable WAL mode;
   * - `"delete"`: pin rollback journal mode (defaults `synchronous` to `"EXTRA"` unless overridden).
   */
  readonly journalMode?: "wal" | "delete" | "preserve";
  /** Synchronous durability mode. Defaults to `"EXTRA"` when `journalMode === "delete"`, else `"FULL"`. */
  readonly synchronous?: "OFF" | "NORMAL" | "FULL" | "EXTRA";
  /** Enable SQLite defensive mode when supported by the runtime. Defaults to true. */
  readonly defensive?: boolean;
}


export function openHomeSqliteDatabase(
  homeDirectory: string,
  storeName: string,
  initialize?: (db: DatabaseSync) => void,
  options: HomeSqliteOpenOptions = {},
): DatabaseSync {
  const dbPath = homeSqlitePath(homeDirectory, storeName);
  assertSafeSqlitePath(homeDirectory, dbPath, { createDirectory: true });
  prepareOwnerOnlySqliteFile(dbPath);
  const busyTimeoutMs = Math.max(0, Math.trunc(options.busyTimeoutMs ?? SQLITE_BUSY_TIMEOUT_MS));
  const db = new DatabaseSync(dbPath);
  try {
    if (options.defensive !== false) {
      (db as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    }
    const synchronous = options.synchronous ?? (options.journalMode === "delete" ? "EXTRA" : "FULL");
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    db.exec(`PRAGMA foreign_keys = ${options.foreignKeys === false ? "OFF" : "ON"};`);
    db.exec(`PRAGMA synchronous = ${synchronous};`);
    const space = ensureStorageSpace(homeDirectory);
    // C-11: refuse foreign-space databases BEFORE running initialize DDL so zero bytes are mutated.
    if (readDatabaseSpace(db) !== null) bindDatabaseSpace(db, space);
    initialize?.(db);
    bindDatabaseSpace(db, space);
    if (options.journalMode === "wal") {
      const currentMode = String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
      if (currentMode !== "wal") db.exec("PRAGMA journal_mode = WAL;");
    } else if (options.journalMode === "delete") {
      const currentMode = String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
      if (currentMode !== "delete") db.exec("PRAGMA journal_mode = DELETE;");
    }
  } catch (error) {
    db.close();
    throw error;
  } finally {
    narrowSqliteSidecarsOwnerOnly(dbPath);
  }
  return db;
}


/**
 * A connection to a library file by its path, opened as given: no directory is made, no baseline applied and no file mode set.
 * - `readOnly: true`: a missing file is an error and nothing is created.
 * - Otherwise the connection can write, and a missing file is created as an empty library (SQLite's default). A caller that must not
 *   create one checks first: the sandbox statement engine (PG-017 BL-490) opens its read-only connection before the writer, so a missing
 *   file fails there; a `file:` URL with `mode=rw` also refuses to create.
 * - `waitForLock`: waits as long as any other Home connection does when another connection is writing, instead of failing at once.
 */
export function openHomeSqliteFile(path: string, options: { readOnly?: boolean; waitForLock?: boolean } = {}): DatabaseSync {
  return new DatabaseSync(path, { readOnly: options.readOnly === true, ...(options.waitForLock ? { timeout: SQLITE_BUSY_TIMEOUT_MS } : {}) });
}

/** A second connection for query services. SQLite itself rejects writes and does not create missing files. */
export function openReadOnlyHomeSqlite(homeDirectory: string, storeName: string): DatabaseSync {
  const dbPath = homeSqlitePath(homeDirectory, storeName);
  assertSafeSqlitePath(homeDirectory, dbPath);
  let fd: number | undefined;
  try {
    fd = openSync(dbPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) {
      throw new ActionError("actions.forbidden", "Storage target is not a regular file", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ELOOP") {
      throw new ActionError("actions.forbidden", "Storage file is a link", { kind: "forbidden", text_key: "workbench.storage.error.linked-file" });
    }
    if (code !== "ENOENT") throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

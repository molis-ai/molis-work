import { SQLITE_BUSY_TIMEOUT_MS } from "./sqlite-defaults.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, pluginLibraryPath } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isPathInsideRoot } from "./path-containment.js";
import { bindDatabaseSpace, ensureStorageSpace } from "./space.js";


/**
 * `<root>/libraries/<plugin_uuid>.db`: the one place a plugin library's file is resolved, for a partition and for the Home alike. The name is
 * the plugin's UUID and nothing else, so a library is owned by its file name and no two plugins can share one; the path is built by contracts'
 * `pluginLibraryPath` and checked to stay inside `root` (C-03).
 */
export function pluginLibraryFile(root: string, pluginUuid: string): string {
  if (!isPluginUuid(pluginUuid)) {
    throw new ActionError("actions.input_invalid", "Plugin library name requires a plugin UUID", { kind: "invalid", text_key: "common.error.invalid" });
  }
  const file = join(root, pluginLibraryPath(pluginUuid));
  assertInsidePartition(root, file);
  return file;
}

export interface PartitionLibraryOpenInput {
  /** The Home directory whose storage space the library is bound to, or `null` for a Home-free standalone project. */
  readonly homeDirectory: string | null;
  readonly partitionRoot: string;
  /** The plugin whose library this is; its UUID is the file's name. */
  readonly pluginUuid: string;
  /** Idempotent schema setup, such as `CREATE TABLE IF NOT EXISTS`; there is no version, baseline or diff step. */
  readonly initialize?: (db: DatabaseSync) => void;
}

export interface PartitionLibrary {
  readonly writer: DatabaseSync;
  readonly reader: DatabaseSync;
  /** Closes the reader and the writer; closing again does nothing. */
  close(): void;
}

function assertInsidePartition(partitionRoot: string, target: string): void {
  if (!isPathInsideRoot(partitionRoot, target)) {
    throw new ActionError("actions.forbidden", "Plugin library path escapes its directory", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
}

/**
 * A library file and its `-wal` and `-shm` are never links: a dangling one would pass the containment check and still lead SQLite to create
 * or write a file elsewhere (C-03).
 */
function assertNotLink(file: string): void {
  let isLink: boolean;
  try {
    isLink = lstatSync(file).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (isLink) throw new ActionError("actions.forbidden", "Plugin library file is a link", { kind: "forbidden", text_key: "workbench.storage.error.linked-file" });
}

/**
 * Narrows a file to its owner without opening or closing a file descriptor: on POSIX, closing any descriptor for an
 * open SQLite `.db` or `-shm` inode drops every `fcntl` advisory lock held by this process on that inode (including
 * SQLite's WAL DMS and write locks). `lstatSync` refuses symlinks without following them.
 */
function ownerOnly(path: string): void {
  let stat;
  try { stat = lstatSync(path); }
  catch { return; /* Absent: nothing of the partition's to narrow. */ }
  if (!stat.isFile() || (stat.mode & 0o077) === 0) return;
  try { chmodSync(path, 0o600); }
  catch { /* Mode is best-effort on this volume. */ }
}

/** Pre-creates a missing library file at `0600` without following links, before SQLite opens it, so SQLite creates `-wal`/`-shm` at `0600` too. */
function precreateOwnerOnly(file: string): void {
  try {
    const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    closeSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return;
    throw error;
  }
}

/**
 * Opens one partition library: a WAL writer (`synchronous=NORMAL`, defensive when the runtime has it) and a read-only reader, bound to the
 * Home's storage space. The path is checked inside the partition root before the directory is made and again after, so a link swapped in
 * under the partition cannot lead the library elsewhere.
 */
export function openPartitionLibrary(input: PartitionLibraryOpenInput): PartitionLibrary {
  // The partition must already exist: a removed or revoked partition is never recreated by opening one of its libraries (C-09).
  if (!statSync(input.partitionRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "Plugin library partition missing", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  return openLibraryFile(input.homeDirectory, input.partitionRoot, pluginLibraryFile(input.partitionRoot, input.pluginUuid), input.initialize);
}

/**
 * Opens the library `file` under `root` (a partition, or the Home for its own `home.db`) the same way for every caller: the directory and the
 * file are checked inside `root` before and after the directory is made, and neither the file nor its `-wal`/`-shm` may be a link (C-03).
 */
export function openLibraryFile(homeDirectory: string | null, root: string, file: string, initialize?: (db: DatabaseSync) => void): PartitionLibrary {
  const directory = dirname(file);
  assertInsidePartition(root, directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertInsidePartition(root, file);
  for (const suffix of ["", "-wal", "-shm"]) assertNotLink(file + suffix);
  const space = homeDirectory !== null ? ensureStorageSpace(homeDirectory) : null;
  precreateOwnerOnly(file);
  const writer = new DatabaseSync(file);
  let reader: DatabaseSync | undefined;
  try {
    (writer as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    writer.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
    // Bound before anything else is written: a file from another Home's space is refused before WAL or the caller's tables touch it.
    if (space !== null) bindDatabaseSpace(writer, space);
    const currentMode = String((writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
    if (currentMode !== "wal") writer.exec("PRAGMA journal_mode = WAL;");
    writer.exec("PRAGMA synchronous = NORMAL;");
    initialize?.(writer);
    reader = new DatabaseSync(file, { readOnly: true });
    reader.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (error) {
    try { reader?.close(); } catch { /* Already failing. */ }
    writer.close();
    throw error;
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) ownerOnly(file + suffix);
  }
  const opened = reader;
  let closed = false;
  return {
    writer,
    reader: opened,
    close() {
      if (closed) return;
      closed = true;
      try { opened.close(); } finally { writer.close(); }
    },
  };
}

export interface LibraryLease<C> {
  readonly connection: C;
  /** Gives the lease back; giving it back again does nothing. */
  release(): void;
}

export interface LibraryPoolOptions<K extends string, C extends { close(): void }> {
  /**
   * The Home whose libraries the pool holds. `releaseHeldHomeSqlite(home)` closes the pool's connections along with the Home's held stores,
   * so a restore swap or a revocation (C-09) never leaves one of them open on the old file.
   */
  readonly homeDirectory: string;
  /** Opens one key's connection; called lazily, at most once while the connection stays open. Optional when callers pass `open` to `acquire`. */
  readonly open?: (key: K) => C;
  /** How long a connection with no lease stays open before it is closed. */
  readonly idleMs: number;
  /** Told when closing a connection fails; closing never throws out of a timer. */
  readonly onError?: (key: K, error: unknown) => void;
}

export interface LibraryPool<K extends string, C extends { close(): void }> {
  acquire(key: K, open?: (key: K) => C): LibraryLease<C>;
  with<T>(key: K, work: (connection: C) => T): T;
  /** How many connections are open right now. */
  openCount(): number;
  /** Closes one key's connection now, even with leases outstanding; a later acquire reopens it. */
  close(key: K): void;
  /** Closes every connection and clears every timer now; a later acquire reopens. */
  closeAll(): void;
  /**
   * Ends the pool: closes every connection and drops it from its Home's registry, so a pool made per partition or per activation does
   * not pile up. A later acquire throws instead of opening a connection `releaseHeldHomeSqlite` would no longer reach.
   */
  dispose(): void;
}

/** Every pool this process made and has not disposed, by the canonical path of its Home. */
const homePools = new Map<string, Set<{ closeAll(): void }>>();

/** The path through any existing ancestor link, so aliases of one Home and a Home not made yet name the same key. */
export function canonicalHome(target: string): string {
  const resolved = resolve(target);
  try { return realpathSync.native(resolved); }
  catch {
    const parent = dirname(resolved);
    return parent === resolved ? resolved : join(canonicalHome(parent), basename(resolved));
  }
}

/** Closes every pooled connection of the Home now; each pool reopens on its next acquire. Called by `releaseHeldHomeSqlite`. */
export function closeHomeLibraryPools(home: string): void {
  for (const key of new Set([resolve(home), canonicalHome(home)])) for (const pool of homePools.get(key) ?? []) pool.closeAll();
}

interface Entry<C> {
  readonly connection: C;
  leases: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * One shared connection per key, opened on first use and closed after `idleMs` with no lease. There is no cap on connections and no other
 * limit: the pool only keeps idle handles from piling up.
 */
export function createLibraryPool<K extends string, C extends { close(): void }>(options: LibraryPoolOptions<K, C>): LibraryPool<K, C> {
  const entries = new Map<K, Entry<C>>();
  const home = canonicalHome(options.homeDirectory);
  let disposed = false;
  // Node timers hold a signed 32-bit delay; a larger or non-finite value would fire at once, so it is clamped (a physical limit, not a policy).
  const idleMs = Number.isFinite(options.idleMs) ? Math.min(Math.max(0, options.idleMs), MAX_TIMER_MS) : MAX_TIMER_MS;

  const closeEntry = (key: K, entry: Entry<C>): void => {
    if (entries.get(key) === entry) entries.delete(key);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    try {
      entry.connection.close();
    } catch (error) {
      options.onError?.(key, error);
    }
  };

  const scheduleIdleClose = (key: K, entry: Entry<C>): void => {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.leases === 0 && entries.get(key) === entry) closeEntry(key, entry);
    }, idleMs);
    timer.unref();
    entry.timer = timer;
  };

  const acquire = (key: K, open?: (key: K) => C): LibraryLease<C> => {
    if (disposed) throw new Error("This library pool was disposed; make a new one.");
    let entry = entries.get(key);
    if (entry === undefined) {
      const opener = open ?? options.open;
      if (!opener) throw new Error("No open callback provided for library pool acquire.");
      entry = { connection: opener(key), leases: 0, timer: undefined };
      entries.set(key, entry);
    }
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    entry.leases += 1;
    const held = entry;
    let released = false;
    return {
      connection: held.connection,
      release() {
        if (released) return;
        released = true;
        held.leases -= 1;
        if (held.leases === 0 && entries.get(key) === held) scheduleIdleClose(key, held);
      },
    };
  };

  const pool: LibraryPool<K, C> = {
    acquire,
    with<T>(key: K, work: (connection: C) => T): T {
      const lease = acquire(key);
      let result: T;
      try {
        result = work(lease.connection);
      } catch (error) {
        lease.release();
        throw error;
      }
      if (typeof (result as { then?: unknown } | null)?.then === "function") {
        const settle = () => lease.release();
        (result as PromiseLike<unknown>).then(settle, settle);
      } else {
        lease.release();
      }
      return result;
    },
    openCount: () => entries.size,
    close(key: K) {
      const entry = entries.get(key);
      if (entry !== undefined) closeEntry(key, entry);
    },
    closeAll() {
      for (const [key, entry] of [...entries]) closeEntry(key, entry);
    },
    dispose() {
      disposed = true;
      pool.closeAll();
      const registered = homePools.get(home);
      registered?.delete(pool);
      if (registered?.size === 0) homePools.delete(home);
    },
  };
  homePools.set(home, (homePools.get(home) ?? new Set()).add(pool));
  return pool;
}

import { chmodSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPathInsideRoot } from "./path-containment.js";
import { bindDatabaseSpace, ensureStorageSpace } from "./space.js";

/** A library's name is one path segment: a lowercase UUID (the final `<plugin_uuid>.db`) or a lowercase slug. */
const LIBRARY_NAME = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9][a-z0-9-]*)$/u;
const BUSY_TIMEOUT_MS = 5000;

/** `<partitionRoot>/libraries/<libraryName>.db`: the one place a partition library's path is made. */
export function partitionLibraryFile(partitionRoot: string, libraryName: string): string {
  if (typeof libraryName !== "string" || !LIBRARY_NAME.test(libraryName)) {
    throw new ActionError("actions.input_invalid", "分区库名称必须是单个目录名（小写 UUID 或小写字母、数字与连字符）", { kind: "invalid" });
  }
  return join(partitionRoot, "libraries", `${libraryName}.db`);
}

export interface PartitionLibraryOpenInput {
  /** The Home directory whose storage space the library is bound to. */
  readonly homeDirectory: string;
  readonly partitionRoot: string;
  readonly libraryName: string;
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
    throw new ActionError("actions.forbidden", "分区库只能放在它所在分区的目录内", { kind: "forbidden" });
  }
}

/** A library file is never a link: a dangling one would pass the containment check and still lead the writer to create a file elsewhere. */
function assertNotLink(file: string): void {
  let isLink: boolean;
  try {
    isLink = lstatSync(file).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (isLink) throw new ActionError("actions.forbidden", "分区库文件不能是链接", { kind: "forbidden" });
}

/**
 * Opens one partition library: a WAL writer (`synchronous=NORMAL`, defensive when the runtime has it) and a read-only reader, bound to the
 * Home's storage space. The path is checked inside the partition root before the directory is made and again after, so a link swapped in
 * under the partition cannot lead the library elsewhere.
 */
export function openPartitionLibrary(input: PartitionLibraryOpenInput): PartitionLibrary {
  const file = partitionLibraryFile(input.partitionRoot, input.libraryName);
  const directory = join(input.partitionRoot, "libraries");
  // The partition must already exist: a removed or revoked partition is never recreated by opening one of its libraries (C-09).
  if (!statSync(input.partitionRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "分区不存在，不能打开它的库", { kind: "forbidden" });
  }
  assertInsidePartition(input.partitionRoot, directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertInsidePartition(input.partitionRoot, file);
  assertNotLink(file);
  const writer = new DatabaseSync(file);
  let reader: DatabaseSync | undefined;
  try {
    (writer as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    writer.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
    // Bound before anything else is written: a file from another Home's space is refused before WAL or the caller's tables touch it.
    bindDatabaseSpace(writer, ensureStorageSpace(input.homeDirectory));
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    input.initialize?.(writer);
    reader = new DatabaseSync(file, { readOnly: true });
    reader.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  } catch (error) {
    try { reader?.close(); } catch { /* Already failing. */ }
    writer.close();
    throw error;
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { chmodSync(file + suffix, 0o600); } catch { /* Absent, or mode is best-effort on this volume. */ }
    }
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
  /** Opens one key's connection; called lazily, at most once while the connection stays open. */
  readonly open: (key: K) => C;
  /** How long a connection with no lease stays open before it is closed. */
  readonly idleMs: number;
  /** Told when closing a connection fails; closing never throws out of a timer. */
  readonly onError?: (key: K, error: unknown) => void;
}

export interface LibraryPool<K extends string, C extends { close(): void }> {
  acquire(key: K): LibraryLease<C>;
  with<T>(key: K, work: (connection: C) => T): T;
  /** How many connections are open right now. */
  openCount(): number;
  /** Closes one key's connection now, even with leases outstanding; a later acquire reopens it. */
  close(key: K): void;
  /** Closes every connection and clears every timer now; a later acquire reopens. */
  closeAll(): void;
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
  // Node timers hold a signed 32-bit delay; a larger or non-finite value would fire at once, so it is clamped (a physical limit, not a policy).
  const idleMs = Number.isFinite(options.idleMs) ? Math.min(Math.max(0, options.idleMs), 2_147_483_647) : 2_147_483_647;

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

  const acquire = (key: K): LibraryLease<C> => {
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = { connection: options.open(key), leases: 0, timer: undefined };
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

  return {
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
  };
}

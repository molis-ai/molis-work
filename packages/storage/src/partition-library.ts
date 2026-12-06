import { readdirSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_LIBRARIES_DIRECTORY, isPluginUuid, pluginLibraryPath } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isPathInsideRoot } from "./path-containment.js";
import { readDatabaseSpace, bindDatabaseSpace, ensureStorageSpace } from "./space.js";

const BUSY_TIMEOUT_MS = 5000;

/**
 * `<root>/libraries/<plugin_uuid>.db`: the one place a plugin library's file is resolved, for a partition and for the Home alike. The name is
 * the plugin's UUID and nothing else, so a library is owned by its file name and no two plugins can share one; the path is built by contracts'
 * `pluginLibraryPath` and checked to stay inside `root` (C-03).
 */
export function pluginLibraryFile(root: string, pluginUuid: string): string {
  if (!isPluginUuid(pluginUuid)) {
    throw new ActionError("actions.input_invalid", "插件库只按插件的 UUID 命名", { kind: "invalid" });
  }
  const file = join(root, pluginLibraryPath(pluginUuid));
  assertInsidePartition(root, file);
  return file;
}

export interface PartitionLibraryOpenInput {
  /** The Home directory whose storage space the library is bound to. */
  readonly homeDirectory: string;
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
    throw new ActionError("actions.forbidden", "插件库只能放在它所在的目录内", { kind: "forbidden" });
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
  if (isLink) throw new ActionError("actions.forbidden", "插件库文件不能是链接", { kind: "forbidden" });
}

/** Narrows a file to its owner through a descriptor opened without following a link, so a link swapped in never changes another file. */
function ownerOnly(path: string): void {
  let descriptor: number;
  try { descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch { return; /* Absent, or a link: nothing of the partition's to narrow. */ }
  try { if (fstatSync(descriptor).isFile()) fchmodSync(descriptor, 0o600); }
  catch { /* Mode is best-effort on this volume. */ }
  finally { closeSync(descriptor); }
}

/**
 * Opens one partition library: a WAL writer (`synchronous=NORMAL`, defensive when the runtime has it) and a read-only reader, bound to the
 * Home's storage space. The path is checked inside the partition root before the directory is made and again after, so a link swapped in
 * under the partition cannot lead the library elsewhere.
 */
export function openPartitionLibrary(input: PartitionLibraryOpenInput): PartitionLibrary {
  // The partition must already exist: a removed or revoked partition is never recreated by opening one of its libraries (C-09).
  if (!statSync(input.partitionRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "分区不存在，不能打开它的库", { kind: "forbidden" });
  }
  return openLibraryFile(input.homeDirectory, input.partitionRoot, pluginLibraryFile(input.partitionRoot, input.pluginUuid), input.initialize);
}

/**
 * Opens the library `file` under `root` (a partition, or the Home for its own `home.db`) the same way for every caller: the directory and the
 * file are checked inside `root` before and after the directory is made, and neither the file nor its `-wal`/`-shm` may be a link (C-03).
 */
export function openLibraryFile(homeDirectory: string, root: string, file: string, initialize?: (db: DatabaseSync) => void): PartitionLibrary {
  const directory = dirname(file);
  assertInsidePartition(root, directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertInsidePartition(root, file);
  for (const suffix of ["", "-wal", "-shm"]) assertNotLink(file + suffix);
  const writer = new DatabaseSync(file);
  let reader: DatabaseSync | undefined;
  try {
    (writer as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    writer.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
    // Bound before anything else is written: a file from another Home's space is refused before WAL or the caller's tables touch it.
    bindDatabaseSpace(writer, ensureStorageSpace(homeDirectory));
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    initialize?.(writer);
    reader = new DatabaseSync(file, { readOnly: true });
    reader.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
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
    if (disposed) throw new Error("This library pool was disposed; make a new one.");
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

/** Deletion safety is independent of activation and upload selection. Read only the platform
 * journal flags, including a stopped/uninstalled plugin whose files are still in the partition. */
export function partitionHasPendingPluginSync(home:string, mainFile:string, spaceId:string):boolean {
  const root=dirname(mainFile);
  const invalid=()=>new ActionError('actions.forbidden','无法核对项目同步队列，已保留原件');
  if(!isPathInsideRoot(home,root)||realpathSync(root)!==root)throw invalid();
  const pending=(file:string)=>{
    for(const suffix of ['', '-wal','-shm','-journal'])assertNotLink(file+suffix);
    if(!lstatSync(file).isFile())throw invalid();
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      if(readDatabaseSpace(db)?.spaceId!==spaceId)throw invalid();
      for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'sync_*_replica_*'").all()){
        if(typeof name!=='string'||!/^sync_[a-f0-9]{28}_replica_(?:changes|outbox|conflicts)$/.test(name))continue;
        if(db.prepare('SELECT 1 FROM "'+name+'" LIMIT 1').get())return true;
      }
      return false;
    }finally{db.close();}
  };
  if(pending(mainFile))return true;
  const libraries=join(root,PLUGIN_LIBRARIES_DIRECTORY);
  const folder=lstatSync(libraries,{throwIfNoEntry:false});
  if(!folder)return false;
  if(!folder.isDirectory()||realpathSync(libraries)!==libraries)throw invalid();
  return readdirSync(libraries).some(name=>name.endsWith('.db')&&isPluginUuid(name.slice(0,-3))&&pending(pluginLibraryFile(root,name.slice(0,-3))));
}

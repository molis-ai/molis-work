import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner, acquireStorageOwnerForRecovery, assertStorageOwner, atomicWriteFileSync, backupSnapshotSqlite, HOME_RESTORE_JOURNAL,
  describeSqliteBaseline, describeSqliteSchema, HOME_BLOCKS, homeDatabaseMismatch, inspectEvidenceContentSnapshot, inspectSealedSecretsSnapshot, isSnapshotSqlite, readStorageSpace,
  readUpgradeStore, readUpgradeStoreVersion, releaseHeldHomeSqlite, snapshotFileDigest, STORAGE_SPACE_SCHEMA_SQL, type SqliteBaseline,
  type StorageOwner } from "@molis-ai/molis-work-storage";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { listCatalogPartitions, listProjectRoots, matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath, PERSONAL_SPACE_DIRECTORY, PROJECTS_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { verifyPrologueNodeStorageContents } from "@molis-ai/molis-work-service-agent-host";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { assertHomeLibrarySnapshotReady } from "./home-library-recovery.js";
import { assertCurrentHomeStorageOwner, retainHomeStorageResources } from "./home-storage-lifetime.js";
import { homeStores } from "./home-stores.js";
import { homeUpgradeUnfinished } from "./home-upgrade-ledger.js";
import { MCP_CLIENT_CREDENTIAL_DIRECTORY } from "./mcp-client-credentials.js";
import { homeRestored } from "./partition-plugin-host.js";
import { hostLog } from "./host-log.js";
import { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";
import { resolveConfiguredHome } from "./product-home.js";

/**
 * A Home snapshot is the whole Home, copied (D-57): every SQLite library through SQLite's online backup, every other file as an APFS clone
 * (a plain copy elsewhere), each hashed once. Restore puts it back in place of the Home's contents, offline, under the Home's storage owner:
 * the Home is exactly as it was at the snapshot, and nothing that changed after it (a grant, a revocation, a deletion) stays in force (user
 * decision 2026-12-01). Only credential material no snapshot may hold and what is rebuilt or belongs to this device and its installation stay
 * where they are (`PRESERVED`); technical files that belong to one running process are neither copied nor kept (`SKIPPED`).
 */
export const homeSnapshotErrors = defineErrorCodes("host.home_snapshot", {
  invalid: "invalid", maintenance_pending: "unavailable", changed: "conflict", destination_exists: "conflict", published_unconfirmed: "internal",
});
export const homeRestoreErrors = defineErrorCodes("host.home_restore", { invalid: "invalid", version_mismatch: "invalid" });

const MANIFEST = "manifest.json", DATA = "data", KIND = "molis-work-home-snapshot", PARTIAL = ".molis-home-snapshot-";
const STAGE = "restore-stage-", ORIGINALS = "restore-originals-";
/** Beside the storage owner, where every entry's startup check (`assertNoPendingHomeRestore`) looks for it. */
const JOURNAL = "agent-runtime/" + HOME_RESTORE_JOURNAL;

/** Stays where it is, never copied and never replaced; each group says why (listed with its reason in HOME-DATA §7). */
const PRESERVED_PATHS = new Set([
  // Credential material no snapshot may hold (`C-02`, S-07, S-12): keys, tokens, client credentials, sign-ins, a leftover server credential.
  "agent-runtime/storage.key", "security/secrets.key", MCP_CLIENT_CREDENTIAL_DIRECTORY, "config/native-session-token", "config/web-control-token",
  "config/casebook.json", "browser/profile",
  // Rebuilt, reinstalled or temporary: logs, the running Host's address, program files and their installation records.
  "logs", "agent-runtime/logs", "run", "bin", "releases", "upgrade", "backups", "runtime/connectors/runtimes", "browser/downloads", "browser/uploads",
  "config/installation.json", "config/web-service.json", "config/uninstall.json", "config/rollback-hold.json",
  // This device's current agreement with the service (sync queues, cursors, the space's sync policy and payload modes): realigning after a
  // rollback belongs to the service sync to come. The files in each project's output directory stay as they are and are not backed up
  // (SSC-23). Both user decisions 2026-12-01. An account's Home under `spaces/` follows the same rules (`within`): only its `sync/` stays.
  "sync", "outputs",
  // The restore itself: the Home's space (a restore requires the same one, `C-11`), the storage owner (`C-12`) and the restore's own journal.
  "storage-space.json", JOURNAL,
]);
/**
 * Where keys and credentials live, a snapshot carries only what is known to belong in one (`C-02`): anything else there (a renamed key,
 * a credential file of a newer build) refuses the snapshot, and a manifest naming it refuses the restore. Sealed secrets (`secrets.json`,
 * ciphertext only) do belong: a restore brings back the connections and grants of the snapshot, opened with this Home's own key.
 */
const CARRIED_ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
  "agent-runtime": new Set(["records", "records.sqlite", "checkpoints", "intake"]),
  security: new Set(["secrets.json", "evidence"]),
  config: new Set(["onboarding.json", "project-arrival.json", "automation-offers.json", "automation-recommendations.json", "ui-locale.json",
    "plugin-publisher.json", "desktop.json", "mcp-tools.json", "external-mcp-tools.json", "connector-mcp-tools.json", "external-mcp-actions.json", "connector-mcp-actions.json"]),
};
/** Under `agent-runtime/`, `security/` or `config/`, whether this path is one a snapshot may carry. */
const carried = (path: string) => {
  const inner = within(path);
  if (inner === null) return true;
  const [top, next] = inner.split("/");
  const known = top === undefined ? undefined : CARRIED_ONLY[top];
  return !known || next === undefined || known.has(next);
};
const PRESERVED_PATTERNS = [
  /^agent-runtime\/\.molis-runtime-owner\.db(?:-journal|-wal|-shm)?$/u,
  // A managed tool's private home holds its sign-in; its packages are reinstalled.
  /^runtime\/connectors\/installs\/[^/]+\/(?:\.home|node_modules|\.venv|release)$/u,
  new RegExp(`^(?:${escape(STAGE)}|${escape(ORIGINALS)})[0-9a-f-]+$`, "u"),
];
/** Belongs to one running process or is rebuilt on demand: not copied, and the Home's current copy goes with the replaced contents. */
const SKIPPED_PATTERNS = [
  /\.lock\.sqlite(?:-journal|-wal|-shm)?$/u,
  /^agent-runtime\/(?:leases|image-intake)$/u,
  /^agent-runtime\/records\/[^/]+\/[^/]+\.json(?:\.cas|\.[0-9a-f]{12}\.tmp)$/u,
  /^(?:cache|search|runtime\/connectors\/cache)$/u,
  /(?:^|\/)(?:node_modules|\.venv|\.cache)$/u,
];
function escape(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"); }

/**
 * The Home's volume (APFS by default) ignores case and Unicode normalization, so `Security/secrets.key` names the same file as
 * `security/secrets.key`: every rule below compares the folded form, never the spelling a manifest chose (`C-02`, `C-03`).
 */
const fold = (path: string) => path.normalize("NFC").toLowerCase();
/**
 * `spaces/<id>/` is a signed-in account's own Home (`space-web-server.ts`): every rule here applies to the path inside it as to the top-level
 * Home's, so its keys, sync state and storage owner stay in place and everything else in it is backed up. `null` is an account's Home itself.
 */
function within(path: string): string | null {
  const folded = fold(path), match = /^spaces\/[^/]+(?:\/(.*))?$/u.exec(folded);
  return match ? match[1] ?? null : folded;
}
const preserved = (path: string) => {
  const folded = within(path);
  return folded !== null && (PRESERVED_PATHS.has(folded) || PRESERVED_PATTERNS.some(pattern => pattern.test(folded)));
};
const skipped = (path: string) => {
  const folded = within(path);
  return folded !== null && SKIPPED_PATTERNS.some(pattern => pattern.test(folded));
};
/** Neither the path nor any directory above it is kept in place or left out. */
const kept = (path: string) => {
  const parts = path.split("/");
  return !parts.some((_, index) => {
    const prefix = parts.slice(0, index + 1).join("/");
    return preserved(prefix) || skipped(prefix);
  });
};
/** A directory with something preserved inside: swapped child by child, so the preserved item never moves. */
function holdsPreserved(path: string): boolean {
  const folded = within(path);
  if (folded === null || folded === "spaces") return true;
  const prefix = folded + "/";
  return [...PRESERVED_PATHS].some(item => item.startsWith(prefix)) || folded === "agent-runtime"
    || /^runtime(?:\/connectors(?:\/installs(?:\/[^/]+)?)?)?$/u.test(folded);
}
/** The person's own files (plugin files, attachments, original materials) are copied byte for byte even when they happen to be SQLite files. */
const PERSON_FILES = /^(?:plugin-files|plugin-originals\/|conversation-attachments\/|shelf\/files)/u;
const isLibrary = (path: string, source: string) => /\.(?:db|sqlite)$/u.test(path) && !PERSON_FILES.test(within(path) ?? "") && isSnapshotSqlite(source);
const INSTALLS = "runtime/connectors/installs";
/** The names in one of the Home's own directories (none when it is missing or a link). */
function namesIn(home: string, path: string): string[] {
  const info = lstatSync(join(home, path), { throwIfNoEntry: false });
  return info?.isDirectory() && !info.isSymbolicLink() ? readdirSync(join(home, path)).sort() : [];
}
/** The Homes in this one, by path prefix: itself (`""`) and each signed-in account's under `spaces/` (`"spaces/<id>/"`). */
function homeRoots(home: string): string[] {
  return ["", ...namesIn(home, "spaces").filter(name => {
    const info = lstatSync(join(home, "spaces", name));
    return info.isDirectory() && !info.isSymbolicLink();
  }).map(name => `spaces/${name}/`)];
}
/** The Homes a snapshot holds, by the same prefixes. */
const snapshotRoots = (entries: readonly HomeSnapshotEntry[]) =>
  ["", ...entries.filter(entry => entry.kind === "directory" && /^spaces\/[^/]+$/u.test(entry.path)).map(entry => entry.path + "/")];
/** Each MCP client credential kept in place, by its path in the Home (never its contents). */
const credentialPaths = (home: string) => homeRoots(home).flatMap(prefix =>
  namesIn(home, prefix + MCP_CLIENT_CREDENTIAL_DIRECTORY).map(name => `${prefix}${MCP_CLIENT_CREDENTIAL_DIRECTORY}/${name}`));
const CREDENTIAL_PATH = new RegExp(`^(?:spaces/[^/\\\\\\0]+/)?${escape(MCP_CLIENT_CREDENTIAL_DIRECTORY)}/[^/\\\\\\0]+$`, "u");
const credentialList = (paths: unknown): paths is string[] => Array.isArray(paths) && paths.every(item => typeof item === "string"
  && item.length <= 1024 && CREDENTIAL_PATH.test(item) && item.split("/").every(part => part !== "." && part !== ".."));

/**
 * Each account's Home under `spaces/` keeps its own storage owner: held as well while a snapshot or restore works offline, so no entry
 * writes there meanwhile (`C-12`).
 */
function holdSpaceOwners(home: string, acquire: typeof acquireStorageOwner): { assert(): void; release(): void } {
  const held: { root: string; owner: StorageOwner }[] = [];
  const release = () => { for (const { owner } of held.splice(0)) owner.release(); };
  try {
    for (const prefix of homeRoots(home).slice(1)) {
      const root = agentRuntimeDirectory(join(home, prefix));
      if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) held.push({ root, owner: acquire(root) });
    }
  } catch (error) {
    release();
    throw error;
  }
  return { assert: () => { for (const { root, owner } of held) assertStorageOwner(root, owner); }, release };
}

export interface HomeSnapshotEntry {
  readonly path: string; readonly kind: "file" | "directory"; readonly mode: number; readonly size?: number; readonly sha256?: string; readonly sqlite?: boolean;
  /** A library's storage version when it was copied: a restore refuses a snapshot whose libraries this build does not open (no upgrade). */
  readonly user_version?: number;
}
export interface HomeSnapshotManifest {
  readonly kind: typeof KIND; readonly home_directory: string; readonly space_id: string | null; readonly created_at: string; readonly entries: readonly HomeSnapshotEntry[];
  /** Where (never what) the MCP client credentials kept in place were when the snapshot was taken, by path in the Home: see `orphansOf`. */
  readonly client_credentials: readonly string[];
}
export interface HomeSnapshotResult {
  readonly status: "created"; readonly home_directory: string; readonly snapshot_directory: string; readonly files: number; readonly databases: number;
}
export type HomeRestoreResult =
  | { readonly status: "restored" | "finished"; readonly home_directory: string; readonly originals_directory: string; readonly originals_bytes: number }
  | { readonly status: "no_recovery"; readonly home_directory: string };
/** What one restore set aside: kept until the person removes it (`molis-work home originals --remove`). */
export interface HomeRestoreOriginals { readonly name: string; readonly path: string; readonly bytes: number }
export interface HomeSnapshotOptions { readonly homeDirectory?: string; readonly destination: string; readonly signal?: AbortSignal }
export interface HomeRestoreOptions {
  readonly homeDirectory?: string; readonly source: string; readonly signal?: AbortSignal;
  /** Test seam only: called after each replaced entry, so an interrupted swap can be exercised. */
  readonly afterSwap?: (path: string) => void;
}

function existingHome(requested?: string): string {
  const path = resolve(resolveConfiguredHome(requested)), info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) throw homeSnapshotErrors.invalid("需要已经存在的普通 Home 目录");
  return realpathSync(path);
}
/** Compared as the volume compares names (any case, any normalization), so another spelling of the Home is still the Home. */
const inside = (parent: string, child: string) => {
  const distance = relative(fold(parent), fold(child));
  return !distance || !distance.startsWith("..") && !isAbsolute(distance);
};
/** A Home not yet given its space has none; a snapshot of it restores only to a Home that still has none (`C-11`). */
const spaceId = (home: string): string | null => readStorageSpace(home)?.spaceId ?? null;
/** Flushes a file's bytes, or a directory's entries (the renames made in it), to the disk. */
function syncDirectory(path: string): void {
  const descriptor = openSync(path, "r");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
}
const syncFile = syncDirectory;
function isSidecar(home: string, path: string): boolean {
  const base = /^(.*)-(?:wal|shm|journal)$/u.exec(path)?.[1];
  if (!base) return false;
  const info = lstatSync(join(home, base), { throwIfNoEntry: false });
  return Boolean(info?.isFile()) && isSnapshotSqlite(join(home, base));
}

function snapshotDestination(home: string, requested: string): string {
  if (!isAbsolute(requested)) throw homeSnapshotErrors.invalid("快照目的地必须是绝对路径");
  const destination = resolve(requested), parent = lstatSync(dirname(destination), { throwIfNoEntry: false });
  if (!parent?.isDirectory() || parent.isSymbolicLink()) throw homeSnapshotErrors.invalid("快照目的地的上级目录必须是已存在的普通目录");
  const target = join(realpathSync(dirname(destination)), destination.slice(dirname(destination).length + 1));
  if (lstatSync(target, { throwIfNoEntry: false })) throw homeSnapshotErrors.destination_exists("快照目的地已存在，请换一个新目录");
  if (inside(home, target) || inside(target, home)) throw homeSnapshotErrors.invalid("快照目的地不能在 Home 里面，也不能包含 Home");
  return target;
}

/** A rollback journal that still starts with SQLite's header holds a write cut short; only the library's next opener may settle it. */
function hotJournal(file: string): boolean {
  let descriptor: number;
  try { descriptor = openSync(file + "-journal", "r"); } catch { return false; }
  try {
    const header = Buffer.alloc(8);
    return readSync(descriptor, header, 0, 8, 0) === 8 && header.equals(Buffer.from([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]));
  } finally { closeSync(descriptor); }
}

/** A file rewritten while it was being copied is copied again; one that keeps changing refuses the snapshot rather than keep a mix. */
function cloneUnchanged(source: string, target: string, item: string, first: Stats): void {
  const same = (a: Stats, b: Stats) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  let before = first;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    rmSync(target, { force: true });
    copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    chmodSync(target, 0o600);
    const after = lstatSync(source, { throwIfNoEntry: false });
    if (after?.isFile() && same(before, after)) {
      syncFile(target);
      return;
    }
    if (!after?.isFile()) break;
    before = after;
  }
  throw homeSnapshotErrors.changed(`快照期间这个文件一直在变，没有做快照：${item}`);
}

async function copyHome(home: string, data: string, online: boolean, signal: AbortSignal | undefined, assertCurrent: () => void): Promise<HomeSnapshotEntry[]> {
  const entries: HomeSnapshotEntry[] = [];
  const visit = async (path: string): Promise<void> => {
    for (const name of readdirSync(path ? join(home, path) : home).sort()) {
      signal?.throwIfAborted();
      assertCurrent();
      const item = path ? path + "/" + name : name;
      if (preserved(item) || skipped(item)) continue;
      const source = join(home, item), info = lstatSync(source), target = join(data, item);
      if (info.isSymbolicLink()) throw homeSnapshotErrors.invalid(`Home 里有链接，没有做快照：${item}`);
      // A hard link shares its bytes with a file elsewhere, possibly outside the Home: never copied as if it were the Home's own (S-11).
      if (info.isFile() && info.nlink !== 1) throw homeSnapshotErrors.invalid(`Home 里有硬链接，没有做快照：${item}`);
      if (!carried(item) && !(info.isFile() && isSidecar(home, item))) throw homeSnapshotErrors.invalid(`Home 里放密钥和凭据的目录下有不认识的条目，为了不把它带进快照，没有做快照：${item}`);
      if (info.isDirectory()) {
        mkdirSync(target, { mode: 0o700 });
        entries.push({ path: item, kind: "directory", mode: info.mode & 0o777 });
        await visit(item);
      } else if (info.isFile()) {
        if (isSidecar(home, item)) continue;
        if (isLibrary(item, source)) {
          if (!online && hotJournal(source)) throw homeSnapshotErrors.changed(`这个库还有没做完的写入，先启动一次 Molis Work 让它收尾，再来做快照：${item}`);
          const copied = await backupSnapshotSqlite(source, target, { online, ...(signal ? { signal } : {}) });
          entries.push({ path: item, kind: "file", mode: info.mode & 0o777, size: copied.size, sha256: copied.sha256, sqlite: true, user_version: copied.sqlite.user_version });
        } else {
          cloneUnchanged(source, target, item, info);
          entries.push({ path: item, kind: "file", mode: info.mode & 0o777, ...snapshotFileDigest(target) });
        }
      } else throw homeSnapshotErrors.invalid(`Home 里有不是普通文件或目录的条目，没有做快照：${item}`);
    }
  };
  await visit("");
  return entries;
}

/**
 * How many times a snapshot is taken before it gives up on a runtime store that is never at rest. Not a limit on the person: a copy whose
 * runtime records do not agree with each other (a write caught half way, its claim file still there) would restore a store the runtime
 * refuses to open (`C-12`), so it is taken again; a write that is still unfinished after these attempts is reported instead of copied.
 */
const RUNTIME_SNAPSHOT_ATTEMPTS = 3;
const RECORDS = "agent-runtime/records";
/** A runtime write in progress leaves its claim beside the record until it is done. */
const CLAIM = /\.json(?:\.cas|\.[0-9a-f]{12}\.tmp)$/u;

function runtimeWriteInProgress(home: string): boolean {
  return homeRoots(home).some(prefix => {
    const records = join(home, prefix, RECORDS);
    if (!lstatSync(records, { throwIfNoEntry: false })?.isDirectory()) return false;
    return readdirSync(records).some(kind => {
      const at = join(records, kind);
      return lstatSync(at).isDirectory() && readdirSync(at).some(name => CLAIM.test(name));
    });
  });
}

/**
 * One consistent point in time for the runtime's records: no write was in progress before or after the copy, and the copied store is one
 * the runtime itself accepts (every record authenticated under this Home's key, the indexed and the file records not overlapping).
 */
async function runtimeConsistent(home: string, data: string, options: HomeSnapshotOptions, assertOwner: () => void, before: boolean): Promise<boolean> {
  if (before || runtimeWriteInProgress(home)) return false;
  for (const prefix of homeRoots(home)) {
    if (!lstatSync(join(data, prefix, "agent-runtime"), { throwIfNoEntry: false })?.isDirectory()) continue;
    try {
      await verifyPrologueNodeStorageContents({ storageRoot: join(data, prefix, "agent-runtime"), keyRoot: agentRuntimeDirectory(join(home, prefix)),
        assertCurrent: assertOwner, ...(options.signal ? { signal: options.signal } : {}) });
    } catch (error) {
      if (error === options.signal?.reason) throw error;
      hostLog.warn("home", "snapshot_runtime_inconsistent", error);
      return false;
    }
  }
  return true;
}

async function snapshotUnderOwner(home: string, owner: StorageOwner, assertOwner: () => void, options: HomeSnapshotOptions, online: boolean): Promise<HomeSnapshotResult> {
  const destination = snapshotDestination(home, options.destination);
  assertHomeLibrarySnapshotReady(home, owner);
  if (homeUpgradeUnfinished(home)) throw homeSnapshotErrors.maintenance_pending("上一轮升级还没有做完，所以没有做快照。先启动一次 Molis Work 让它做完，再来做快照。");
  const space = spaceId(home), partial = join(dirname(destination), PARTIAL + randomUUID());
  try {
    const created_at = new Date().toISOString();
    let entries: HomeSnapshotEntry[] | undefined, client_credentials: string[] = [];
    for (let attempt = 0; attempt < RUNTIME_SNAPSHOT_ATTEMPTS && !entries; attempt += 1) {
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(join(partial, DATA), { recursive: true, mode: 0o700 });
      // Read before the records that point to them are copied: a connection made meanwhile then has no credential after a restore, never the reverse.
      client_credentials = credentialPaths(home);
      const busy = runtimeWriteInProgress(home), copied = await copyHome(home, join(partial, DATA), online, options.signal, assertOwner);
      if (await runtimeConsistent(home, join(partial, DATA), options, assertOwner, busy)) entries = copied;
    }
    if (!entries) throw homeSnapshotErrors.changed(online
      ? "助理的运行记录一直在写，几次都没能拍到它停下来的那一刻，所以没有做快照。等手头的任务停下来再试。"
      : "助理的运行记录里有一笔没写完的改动，所以没有做快照。先启动一次 Molis Work 让它收尾，再来做快照。");
    if (spaceId(home) !== space) throw homeSnapshotErrors.changed("快照期间 Home 的存储空间变了");
    // What a restore would refuse is not written as a snapshot either (S-12): another version's libraries, a partition out of place.
    assertPartitions(join(partial, DATA), entries, homeSnapshotErrors.invalid);
    assertLibraries(null, join(partial, DATA), entries, message => homeSnapshotErrors.invalid(message));
    const manifest: HomeSnapshotManifest = { kind: KIND, home_directory: home, space_id: space, created_at, entries, client_credentials };
    atomicWriteFileSync(join(partial, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", { durable: true });
    for (const entry of [...entries].reverse()) if (entry.kind === "directory") syncDirectory(join(partial, DATA, entry.path));
    syncDirectory(join(partial, DATA));
    syncDirectory(partial);
    assertOwner();
    options.signal?.throwIfAborted();
    // A directory someone made at the destination meanwhile is theirs: never renamed over, even when empty.
    if (lstatSync(destination, { throwIfNoEntry: false })) throw homeSnapshotErrors.destination_exists("快照目的地已存在，请换一个新目录");
    renameSync(partial, destination);
    try { syncDirectory(dirname(destination)); }
    catch { throw homeSnapshotErrors.published_unconfirmed(`快照已经写好，但没能确认它已存稳；它留在：${destination}`); }
    return { status: "created", home_directory: home, snapshot_directory: destination, files: entries.filter(entry => entry.kind === "file").length,
      databases: entries.filter(entry => entry.sqlite).length };
  } finally { rmSync(partial, { recursive: true, force: true }); }
}

/** Offline: takes the Home's storage owner, so it refuses while a resident Host runs (that one is asked through `createOnlineHomeSnapshot`). */
export async function createHomeSnapshot(options: HomeSnapshotOptions): Promise<HomeSnapshotResult> {
  const home = existingHome(options.homeDirectory);
  snapshotDestination(home, options.destination);
  options.signal?.throwIfAborted();
  const root = agentRuntimeDirectory(home), owner = acquireStorageOwner(root);
  try {
    const spaces = holdSpaceOwners(home, acquireStorageOwner);
    const control = () => {
      assertStorageOwner(root, owner);
      spaces.assert();
    };
    try { return await snapshotUnderOwner(home, owner, control, options, false); }
    finally { spaces.release(); }
  } finally { owner.release(); }
}

/** Online, inside the resident Host that holds the storage owner; the Host's close waits until the copy settles (S-07). */
export async function createOnlineHomeSnapshot(localHost: object, options: HomeSnapshotOptions): Promise<HomeSnapshotResult> {
  const home = existingHome(options.homeDirectory), owner = assertCurrentHomeStorageOwner(localHost, home);
  let settle!: () => void;
  const settled = new Promise<void>(done => { settle = done; });
  const release = retainHomeStorageResources(localHost, () => settled);
  try { return await snapshotUnderOwner(home, owner, () => { assertCurrentHomeStorageOwner(localHost, home); }, options, true); }
  finally {
    settle();
    release();
  }
}

/** Every path the snapshot names is one plain relative path the snapshot may carry (`C-03`), listed once, its parents listed before it. */
function readManifest(home: string, source: string): HomeSnapshotManifest {
  const info = lstatSync(source, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink() || realpathSync(source) !== source) throw homeRestoreErrors.invalid("快照必须是已存在的普通目录");
  if (inside(home, source) || inside(source, home)) throw homeRestoreErrors.invalid("快照不能在 Home 里面，也不能包含 Home");
  let manifest: HomeSnapshotManifest;
  try { manifest = JSON.parse(readFileSync(join(source, MANIFEST), "utf8")) as HomeSnapshotManifest; }
  catch { throw homeRestoreErrors.invalid("快照缺少可读的清单"); }
  if (manifest?.kind !== KIND || typeof manifest.created_at !== "string" || !Number.isFinite(Date.parse(manifest.created_at)) || !Array.isArray(manifest.entries)
    || !credentialList(manifest.client_credentials))
    throw homeRestoreErrors.invalid("快照清单不是 Molis Work 的 Home 快照");
  // The same Home only: another path or machine is an import (D-57, batch 113-6), not this restore.
  if (manifest.home_directory !== home) throw homeRestoreErrors.invalid("这份快照不是在这个 Home 做的，不能恢复到这里");
  if (manifest.space_id !== spaceId(home)) throw homeRestoreErrors.invalid("这份快照属于另一个账号的存储空间，不能恢复到这里");
  assertSnapshotEntries(manifest.entries);
  return manifest;
}

/** Shared by the manifest and the restore journal that carries it: plain relative paths, listed once, parents first, nothing kept in place. */
function assertSnapshotEntries(entries: readonly HomeSnapshotEntry[]): void {
  const seen = new Map<string, HomeSnapshotEntry["kind"]>();
  for (const entry of entries) {
    const path = entry?.path;
    if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes("\0")
      || path.split("/").some(part => !part || part === "." || part === "..") || seen.has(fold(path))
      || entry.kind !== "file" && entry.kind !== "directory" || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || entry.kind === "file" && (!Number.isSafeInteger(entry.size) || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(entry.sha256))
      || entry.user_version !== undefined && (!Number.isSafeInteger(entry.user_version) || entry.user_version < 0)
      || path.includes("/") && seen.get(fold(path.slice(0, path.lastIndexOf("/")))) !== "directory")
      throw homeRestoreErrors.invalid(`快照清单里有无效的路径：${String(path)}`);
    if (!kept(path) || !carried(path)) throw homeRestoreErrors.invalid(`快照清单里有不该带走的条目：${path}`);
    seen.set(fold(path), entry.kind);
  }
}

/** The libraries this build registers (`homeStores()`), by their path inside a Home, each with the one baseline it opens with. */
function registeredLibraries(): ReadonlyMap<string, SqliteBaseline> {
  return new Map(homeStores().stores.flatMap(store => store.library
    ? [[fold(`${store.path}/${store.library.file ?? `${store.path}.db`}`), store.library.baseline as SqliteBaseline] as const] : []));
}
/** A partition's main library (a project's, or the personal space's) and a partition's own plugin library, by path inside a Home. */
const partitionMain = (path: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/molis-work.db`, path);
const partitionLibrary = (path: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/libraries/*`, path) && path.endsWith(".db");
type Shape = { readonly version: number; readonly tables: ReadonlyMap<string, string> };
const shapeOf = (file: string): Shape => ({ version: readUpgradeStoreVersion(file).version,
  tables: new Map(Object.entries(readUpgradeStore(file, describeSqliteSchema).tables as Record<string, unknown>).map(([name, table]) => [name, JSON.stringify(table)])) });
const baselineShape = (baseline: SqliteBaseline, bound: boolean): Shape => ({ version: baseline.version,
  tables: new Map(Object.entries(describeSqliteBaseline(bound ? { ...baseline, schema: STORAGE_SPACE_SCHEMA_SQL + baseline.schema } : baseline).tables as Record<string, unknown>)
    .map(([name, table]) => [name, JSON.stringify(table)])) });

/**
 * Every library a snapshot holds opens with this build's storage, compared with what the build itself registers, not with what the Home has
 * now: a registered library is at its baseline's version with exactly its baseline's tables (and the space binding, when it has one); a
 * partition's main library has every table of the project baseline as it is (its plugins' tables come on top). Any other library (a
 * plugin's own, the catalog) is compared with the Home's own copy when there is one: same version, and every table both have the same.
 * There is no upgrade (pre-release: zero migration), so a snapshot an older or newer build made is refused whole, before anything moves.
 * `home` is null when a snapshot checks its own copy: that one has nothing else to compare with.
 */
function assertLibraries(home: string | null, data: string, entries: readonly HomeSnapshotEntry[], refuse: (message: string, path: string) => Error): void {
  const registered = registeredLibraries();
  for (const entry of entries) {
    if (!entry.sqlite) continue;
    const inner = within(entry.path) ?? "", mismatch = () => refuse("这份备份和现在这个版本的 Molis Work 存的格式不一样（多半是旧版本做的），现在的版本打不开它，"
      + `所以没有恢复，Home 里的内容一件没动。不一样的是：${entry.path}`, entry.path);
    let then: Shape;
    try { then = shapeOf(join(data, entry.path)); } catch { throw refuse(`快照里的库读不出来：${entry.path}`, entry.path); }
    if (entry.user_version !== undefined && entry.user_version !== then.version) throw mismatch();
    const baseline = registered.get(inner);
    if (baseline) {
      const expected = baselineShape(baseline, then.tables.has("molis_storage_space"));
      if (then.version !== expected.version || then.tables.size !== expected.tables.size
        || [...expected.tables].some(([name, table]) => then.tables.get(name) !== table)) throw mismatch();
      continue;
    }
    const block = HOME_BLOCKS.find(name => fold(inner) === fold(`${name}/${name}.db`));
    if (block !== undefined) {
      // A block (`home.db`, `observation.db`) has no version and is compared as an open compares it (`homeDatabaseMismatch`): every table
      // registered in it that it holds has its registered shape. A registered table it lacks yet is made on its next open; a table nobody
      // registers comes back as it is.
      let differs: ReturnType<typeof homeDatabaseMismatch>;
      try { differs = readUpgradeStore(join(data, entry.path), db => homeDatabaseMismatch(block, db)); } catch { throw refuse(`快照里的库读不出来：${entry.path}`, entry.path); }
      if (differs !== undefined) throw mismatch();
      continue;
    }
    if (partitionMain(inner)) {
      const expected = baselineShape(PROJECT_DATABASE_BASELINE, false);
      if (then.version !== expected.version || [...expected.tables].some(([name, table]) => then.tables.get(name) !== table)) throw mismatch();
      continue;
    }
    if (home === null) continue;
    const current = join(home, entry.path);
    if (!lstatSync(current, { throwIfNoEntry: false })?.isFile() || !isSnapshotSqlite(current)) continue;
    let now: Shape;
    try { now = shapeOf(current); } catch { continue; } // The Home's own copy is replaced whatever state it is in.
    if (then.version !== now.version || [...then.tables].some(([name, table]) => now.tables.has(name) && now.tables.get(name) !== table)) throw mismatch();
  }
}

/**
 * Each Home's partitions are where the catalog says (S-personal-partition-reserved): nothing under `projects/personal` (the personal space
 * lives only in `personal-space/`); every partition the catalog lists has its main library, whose one root is that partition; every main
 * library and every partition library belongs to a partition the catalog has.
 */
function assertPartitions(data: string, entries: readonly HomeSnapshotEntry[], refuse: (message: string) => Error): void {
  const reserved = `${PROJECTS_DIRECTORY}/${PERSONAL_SPACE_PROJECT_ID}`;
  for (const prefix of snapshotRoots(entries)) {
    const inside = entries.map(entry => entry.path).filter(path => path.startsWith(prefix) && path !== prefix.slice(0, -1)).map(path => path.slice(prefix.length));
    const forged = inside.find(path => fold(path) === reserved || fold(path).startsWith(reserved + "/"));
    if (forged !== undefined) throw refuse(`个人空间只能在 ${PERSONAL_SPACE_DIRECTORY}/ 里，这里出现了：${prefix}${forged}`);
    const byPartition = (test: (path: string) => boolean) => inside.filter(test).map(path => [fold(partitionOfRelativePath(path)!), path] as const);
    const mains = new Map(byPartition(partitionMain)), libraries = byPartition(partitionLibrary);
    if (!mains.size && !libraries.length) continue;
    const personal = fold(PERSONAL_SPACE_PROJECT_ID), hasCatalog = inside.some(path => fold(path) === `${PROJECTS_DIRECTORY}/catalog.db`);
    // The personal space is always a catalog row, so its libraries need the catalog. A project library no catalog lists is inert (the
    // Host never opens it) and goes back as it was; what the catalog says is live must be there.
    if (hasCatalog || mains.has(personal) || libraries.some(([id]) => id === personal)) {
      let listed: { all: Set<string>; live: Set<string> };
      try {
        if (!hasCatalog) throw new Error("no catalog");
        const rows = readUpgradeStore(join(data, prefix, PROJECTS_DIRECTORY, "catalog.db"), listCatalogPartitions);
        listed = { all: new Set(rows.map(row => fold(row.project_id))), live: new Set(rows.filter(row => !row.recycled).map(row => fold(row.project_id))) };
      } catch { throw refuse(`快照里有个人空间的库，却没有能读的项目目录库：${prefix}${PROJECTS_DIRECTORY}/catalog.db`); }
      for (const id of listed.live) if (!mains.has(id)) throw refuse(`项目目录里有的分区，快照里没有它的主库：${prefix}${id}`);
      if (mains.has(personal) && !listed.all.has(personal)) throw refuse(`快照里的个人空间不在项目目录里：${prefix}${mains.get(personal)}`);
    }
    for (const [id, path] of mains) {
      let roots: string[];
      try { roots = readUpgradeStore(join(data, prefix, path), db => listProjectRoots(db).map(row => fold(row.project_id))); }
      catch { throw refuse(`快照里的分区主库读不出来：${prefix}${path}`); }
      if (roots.length !== 1 || roots[0] !== id) throw refuse(`快照里的分区主库属于别的分区：${prefix}${path}`);
    }
    for (const [id, path] of libraries) if (!mains.has(id)) throw refuse(`快照里有不属于任何分区的库：${prefix}${path}`);
  }
}

/**
 * The snapshot's sealed contents open under this Home's own keys before anything moves (S-12): each Home's vault, its evidence and its
 * runtime records. A key is never taken from a snapshot or made up, so a snapshot sealed under another key is refused here, not after.
 */
async function assertSealedContent(home: string, source: string, entries: readonly HomeSnapshotEntry[], control: () => void, signal?: AbortSignal): Promise<void> {
  for (const prefix of snapshotRoots(entries)) {
    const data = join(source, DATA, prefix), target = join(home, prefix);
    const security = join(data, "security"), vaultFile = join(security, "secrets.json");
    const vault = lstatSync(vaultFile, { throwIfNoEntry: false })?.isFile() ? readFileSync(vaultFile, "utf8") : undefined;
    try {
      if (vault !== undefined) inspectSealedSecretsSnapshot(target, vault);
      if (lstatSync(security, { throwIfNoEntry: false })?.isDirectory()) inspectEvidenceContentSnapshot(target, security, vault);
    } catch {
      throw homeRestoreErrors.invalid(`快照里的加密内容用这个 Home 现在的密钥打不开（密钥从不随快照走，也不会另造），所以没有恢复，Home 里的内容一件没动：${prefix}security`);
    }
    if (!lstatSync(join(data, "agent-runtime"), { throwIfNoEntry: false })?.isDirectory()) continue;
    try {
      await verifyPrologueNodeStorageContents({ storageRoot: join(data, "agent-runtime"), keyRoot: agentRuntimeDirectory(target), assertCurrent: control,
        ...(signal ? { signal } : {}) });
    } catch (error) {
      if (error === signal?.reason) throw error;
      throw homeRestoreErrors.invalid(`快照里助理的运行记录用这个 Home 现在的密钥认证不过，所以没有恢复，Home 里的内容一件没动：${prefix}agent-runtime`);
    }
  }
}

function stageEntries(source: string, entries: readonly HomeSnapshotEntry[], stage: string, control: () => void): void {
  const data = join(source, DATA), root = lstatSync(data, { throwIfNoEntry: false });
  if (!root?.isDirectory() || root.isSymbolicLink()) throw homeRestoreErrors.invalid("快照缺少内容目录");
  for (const entry of entries) {
    control();
    const from = join(data, entry.path), to = join(stage, entry.path), info = lstatSync(from, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || (entry.kind === "directory" ? !info.isDirectory() : !info.isFile() || info.nlink !== 1))
      throw homeRestoreErrors.invalid(`快照内容和清单对不上：${entry.path}`);
    if (entry.kind === "directory") {
      mkdirSync(to, { mode: 0o700 });
      continue;
    }
    copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const digest = snapshotFileDigest(to);
    if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw homeRestoreErrors.invalid(`快照文件已损坏或被改过：${entry.path}`);
    // Like a directory, a file is never opened wider than its owner, whatever mode the manifest names.
    chmodSync(to, entry.mode & 0o700);
    syncFile(to);
  }
  // A directory is never opened wider than its owner: the Home's own directories hold keys (`C-02`).
  for (const entry of [...entries].reverse()) if (entry.kind === "directory") {
    chmodSync(join(stage, entry.path), entry.mode & 0o700);
    syncDirectory(join(stage, entry.path));
  }
}

/** Clones the snapshot into a private stage inside the Home (same volume, so the swap is renames) and checks every byte against the manifest. */
function stageSnapshot(source: string, manifest: HomeSnapshotManifest, stage: string, control: () => void): void {
  mkdirSync(stage, { mode: 0o700 });
  stageEntries(source, manifest.entries, stage, control);
  syncDirectory(stage);
}

interface RestoreJournal {
  readonly kind: typeof KIND; readonly operation_id: string; readonly stage: string; readonly originals: string;
  /** The snapshot it came from and what it holds, so an interrupted swap can prove each unit is staged or already in place. */
  readonly source: string; readonly entries: readonly HomeSnapshotEntry[]; readonly client_credentials: readonly string[];
  readonly units: readonly { readonly path: string; readonly incoming: boolean }[]; readonly modes: Readonly<Record<string, number>>;
}

/** The entries to replace: whole entries, except a directory holding something preserved, which is replaced child by child. */
function swapUnits(home: string, stage: string): RestoreJournal["units"] {
  const units: { path: string; incoming: boolean }[] = [];
  const visit = (path: string) => {
    // One unit per entry of the volume: a spelling that differs only in case or normalization is the same entry.
    const names = new Map<string, string>();
    for (const root of [stage, home]) {
      const at = path ? join(root, path) : root;
      if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(at)) if (!names.has(fold(name))) names.set(fold(name), name);
    }
    for (const name of [...names.values()].sort()) {
      const item = path ? path + "/" + name : name;
      if (preserved(item)) continue;
      if (swappedWhole(home, item)) units.push({ path: item, incoming: Boolean(lstatSync(join(stage, item), { throwIfNoEntry: false })) });
      else visit(item);
    }
  };
  visit("");
  return units;
}
/** A unit moves as a whole unless the Home has a directory there with something preserved inside, which is then swapped child by child. */
function swappedWhole(home: string, path: string): boolean {
  const current = lstatSync(join(home, path), { throwIfNoEntry: false });
  return !holdsPreserved(path) || !current?.isDirectory() || current.isSymbolicLink();
}

/**
 * Whether moving this unit would take something kept in place with it, as the Home stands now (a forged or stale journal, `C-02`). Items left
 * out of snapshots (caches, leases) do move: they go with the replaced contents.
 */
function takesKept(home: string, path: string): boolean {
  const parts = path.split("/");
  if (parts.some((_, index) => preserved(parts.slice(0, index + 1).join("/")))) return true;
  if (!holdsPreserved(path)) return false;
  const walk = (item: string): boolean => {
    const info = lstatSync(join(home, item), { throwIfNoEntry: false });
    if (!info?.isDirectory() || info.isSymbolicLink()) return false;
    return readdirSync(join(home, item)).some(name => preserved(item + "/" + name) || walk(item + "/" + name));
  };
  return walk(path);
}

/** The snapshot's entries at and below one path. */
const under = (entries: readonly HomeSnapshotEntry[], path: string) => {
  const folded = fold(path), prefix = folded + "/";
  return entries.filter(entry => fold(entry.path) === folded || fold(entry.path).startsWith(prefix));
};
/** Whether `root/path` holds exactly the snapshot's entries there: each one, byte for byte, and nothing else. */
function holdsSnapshot(root: string, path: string, entries: readonly HomeSnapshotEntry[]): boolean {
  const expected = new Map(under(entries, path).map(entry => [fold(entry.path), entry])), seen = new Set<string>();
  const visit = (item: string): boolean => {
    const at = join(root, item), info = lstatSync(at, { throwIfNoEntry: false }), want = expected.get(fold(item));
    if (!info || !want || info.isSymbolicLink()) return false;
    seen.add(fold(item));
    if (want.kind === "directory") return info.isDirectory() && readdirSync(at).every(name => visit(item + "/" + name));
    if (!info.isFile()) return false;
    const digest = snapshotFileDigest(at);
    return digest.size === want.size && digest.sha256 === want.sha256;
  };
  return visit(path) && seen.size === expected.size;
}

/**
 * Credentials and managed tools' sign-ins stay in place, while the records that point to them come back as the snapshot has them. One the
 * restored Home has no record for (an MCP client connected, or a managed tool installed, after the snapshot) is set aside with the replaced
 * contents, so it no longer answers for a connection the Home does not have (`C-02`, `C-09`). Kept for the person like the rest.
 */
function orphansOf(home: string, journal: RestoreJournal): string[] {
  const known = new Set(journal.client_credentials.map(fold));
  return homeRoots(home).flatMap(prefix => [
    ...namesIn(home, prefix + MCP_CLIENT_CREDENTIAL_DIRECTORY).map(name => `${prefix}${MCP_CLIENT_CREDENTIAL_DIRECTORY}/${name}`).filter(path => !known.has(fold(path))),
    ...namesIn(home, prefix + INSTALLS).map(name => `${prefix}${INSTALLS}/${name}`).filter(path => !under(journal.entries, path).length),
  ]);
}

function moveAside(home: string, originals: string, path: string): void {
  const from = join(home, path), to = join(originals, path), source = lstatSync(from, { throwIfNoEntry: false });
  if (!source) return;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  const target = lstatSync(to, { throwIfNoEntry: false });
  // An orphan whose record the swap already set aside joins it there, item by item (a tool installed after the snapshot).
  if (target?.isDirectory() && !target.isSymbolicLink() && source.isDirectory() && !source.isSymbolicLink()) {
    for (const name of readdirSync(from)) moveAside(home, originals, path + "/" + name);
    rmdirSync(from);
    return;
  }
  renameSync(from, to);
}

/** Idempotent: the journal is written before the first rename, and every unit can be finished again from any point (roll forward only). */
function finishSwap(home: string, journal: RestoreJournal, afterSwap?: (path: string) => void): void {
  const touched = new Set<string>([home, journal.originals]);
  // The parents of both ends, and the originals' new directories up to the Home.
  const touch = (path: string) => {
    for (let at = dirname(join(journal.originals, path)); at !== home && inside(home, at); at = dirname(at)) touched.add(at);
    touched.add(dirname(join(home, path)));
  };
  for (const { path, incoming } of journal.units) {
    // A unit never takes a kept item with it, whatever the journal says (`C-02`, `C-12`).
    if (takesKept(home, path)) throw homeRestoreErrors.invalid(`恢复记录要挪动不该挪动的条目，没有继续：${path}`);
    touch(path);
    const staged = join(journal.stage, path);
    if (!incoming) moveAside(home, journal.originals, path);
    // Still staged: whatever the Home has there is its own copy. Already moved in: nothing left to do for it.
    else if (lstatSync(staged, { throwIfNoEntry: false })) {
      moveAside(home, journal.originals, path);
      renameSync(staged, join(home, path));
    }
    afterSwap?.(path);
  }
  for (const path of orphansOf(home, journal)) {
    touch(path);
    moveAside(home, journal.originals, path);
  }
  for (const [path, mode] of Object.entries(journal.modes)) {
    const target = path ? join(home, path) : home;
    if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) chmodSync(target, mode & 0o700);
  }
  // Every rename is on the disk before the journal that could finish it again is removed.
  for (const directory of [...touched].sort().reverse()) if (lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) syncDirectory(directory);
}

/**
 * Before an interrupted swap is finished: every incoming unit is either in the stage as the snapshot has it, or already in the Home as the
 * snapshot has it. A stage that lost or damaged a unit is staged again from the snapshot when it is still there; otherwise nothing moves,
 * so the Home's replaced contents are never set aside (and later removed) for a restore that cannot be completed.
 */
function assertRecoverable(home: string, journal: RestoreJournal, control: () => void): void {
  const lost = journal.units.filter(({ path, incoming }) => {
    control();
    if (!incoming) return false;
    const staged = lstatSync(join(journal.stage, path), { throwIfNoEntry: false });
    return !(staged ? holdsSnapshot(journal.stage, path, journal.entries) : holdsSnapshot(home, path, journal.entries));
  });
  if (!lost.length) return;
  const refuse = (path: string) => homeRestoreErrors.invalid(`上次恢复中断后，暂存的快照内容不完整，原来的快照也读不到了，所以没有继续，这次没有再挪动 Home 里的任何内容没动：${path}。`
    + "请把那份快照放回原处后再运行 home restore --recover。");
  const data = lstatSync(join(journal.source, DATA), { throwIfNoEntry: false });
  if (!data?.isDirectory() || data.isSymbolicLink()) throw refuse(lost[0]!.path);
  for (const { path } of lost) {
    const staged = join(journal.stage, path);
    rmSync(staged, { recursive: true, force: true });
    try {
      mkdirSync(dirname(staged), { recursive: true, mode: 0o700 });
      stageEntries(journal.source, under(journal.entries, path), journal.stage, control);
    } catch {
      rmSync(staged, { recursive: true, force: true });
      throw refuse(path);
    }
  }
}

function completeRestore(home: string, journal: RestoreJournal): Extract<HomeRestoreResult, { readonly originals_directory: string }> {
  rmSync(journal.stage, { recursive: true, force: true });
  rmSync(join(home, JOURNAL), { force: true });
  syncDirectory(join(home, "agent-runtime"));
  syncDirectory(home);
  // The restored libraries are read into the overview on the next open; the restore is done whether or not this mark lands.
  try { homeRestored(home); } catch (error) { hostLog.warn("home", "restore_overview_mark_failed", error); }
  return { status: "restored", home_directory: home, originals_directory: journal.originals, originals_bytes: bytesIn(journal.originals) };
}

/** Only a journal this Home's restore could have written: its own stage and originals, plain relative units that never take a kept item. */
function readJournal(home: string): RestoreJournal | null {
  const file = join(home, JOURNAL);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  let journal: RestoreJournal;
  try { journal = JSON.parse(readFileSync(file, "utf8")) as RestoreJournal; } catch { throw homeRestoreErrors.invalid("恢复记录无法读取"); }
  const own = (path: unknown, prefix: string) => typeof path === "string" && path === join(home, prefix + journal.operation_id);
  const relativePath = (path: unknown) => typeof path === "string" && !!path && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((part: string) => !!part && part !== "." && part !== "..");
  if (journal?.kind !== KIND || typeof journal.operation_id !== "string" || !/^[0-9a-f-]{36}$/u.test(journal.operation_id) || !own(journal.stage, STAGE) || !own(journal.originals, ORIGINALS) || !Array.isArray(journal.units)
    || typeof journal.source !== "string" || !isAbsolute(journal.source) || inside(home, journal.source) || !Array.isArray(journal.entries)
    || !credentialList(journal.client_credentials)
    || !journal.modes || typeof journal.modes !== "object" || Object.entries(journal.modes).some(([path, mode]) => path !== "" && !relativePath(path)
      || !Number.isInteger(mode) || mode < 0 || mode > 0o777)
    || journal.units.some(unit => typeof unit?.incoming !== "boolean" || !relativePath(unit.path) || takesKept(home, unit.path)))
    throw homeRestoreErrors.invalid("恢复记录无效");
  assertSnapshotEntries(journal.entries);
  return journal;
}

/** Leftover stages of a restore that never reached its journal hold nothing anyone relies on. */
function clearAbandonedStages(home: string): void {
  for (const name of readdirSync(home)) if (name.startsWith(STAGE)) rmSync(join(home, name), { recursive: true, force: true });
}

/**
 * Offline only (`C-12`): the storage owner refuses while a resident Host or any other entry holds the Home. The whole snapshot is checked
 * (its storage, then every byte as it is staged) before anything in the Home moves. Afterwards the Home is as it was at the snapshot:
 * whatever was added, changed, deleted or revoked since is back as it was then. The Home's own contents are set aside in
 * `restore-originals-<id>/` and kept until the person removes them (user decision 2026-12-01).
 */
export async function restoreHomeSnapshot(options: HomeRestoreOptions): Promise<HomeRestoreResult> {
  const home = existingHome(options.homeDirectory), source = resolve(options.source), root = agentRuntimeDirectory(home);
  options.signal?.throwIfAborted();
  const owner = acquireStorageOwner(root);
  let spaces: ReturnType<typeof holdSpaceOwners> | undefined;
  try {
    spaces = holdSpaceOwners(home, acquireStorageOwner);
    releaseHeldHomeSqlite(home);
    assertHomeLibrarySnapshotReady(home, owner);
    if (homeUpgradeUnfinished(home)) throw homeSnapshotErrors.maintenance_pending("上一轮升级还没有做完，所以没有恢复。先启动一次 Molis Work 让它做完，再来恢复。");
    const real = realpathSync(source), manifest = readManifest(home, real), held = spaces;
    const control = () => {
      options.signal?.throwIfAborted();
      assertStorageOwner(root, owner);
      held.assert();
    };
    assertPartitions(join(real, DATA), manifest.entries, homeRestoreErrors.invalid);
    assertLibraries(home, join(real, DATA), manifest.entries, (message, path) => homeRestoreErrors.version_mismatch(message, { path }));
    await assertSealedContent(home, real, manifest.entries, control, options.signal);
    clearAbandonedStages(home);
    const operation = randomUUID(), stage = join(home, STAGE + operation), originals = join(home, ORIGINALS + operation);
    try { stageSnapshot(real, manifest, stage, control); }
    catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
    control();
    const modes: Record<string, number> = { "": lstatSync(home).mode & 0o700 };
    for (const entry of manifest.entries) if (entry.kind === "directory" && holdsPreserved(entry.path)) modes[entry.path] = entry.mode & 0o700;
    const journal: RestoreJournal = { kind: KIND, operation_id: operation, stage, originals, source: real, entries: manifest.entries,
      client_credentials: manifest.client_credentials, units: swapUnits(home, stage), modes };
    mkdirSync(originals, { mode: 0o700 });
    atomicWriteFileSync(join(home, JOURNAL), JSON.stringify(journal) + "\n", { durable: true });
    syncDirectory(join(home, "agent-runtime"));
    syncDirectory(home);
    finishSwap(home, journal, options.afterSwap);
    return completeRestore(home, journal);
  } finally {
    releaseHeldHomeSqlite(home);
    spaces?.release();
    owner.release();
  }
}

/** Finishes a restore that was cut short after its journal was written; nothing else is changed. */
export async function recoverHomeRestore(options: { readonly homeDirectory?: string; readonly signal?: AbortSignal }): Promise<HomeRestoreResult> {
  const home = existingHome(options.homeDirectory), root = agentRuntimeDirectory(home);
  options.signal?.throwIfAborted();
  const owner = acquireStorageOwnerForRecovery(root);
  let spaces: ReturnType<typeof holdSpaceOwners> | undefined;
  try {
    spaces = holdSpaceOwners(home, acquireStorageOwnerForRecovery);
    const journal = readJournal(home);
    if (!journal) {
      clearAbandonedStages(home);
      return { status: "no_recovery", home_directory: home };
    }
    // The same release a restore makes before and after its swap, so whoever keeps the Home's libraries open rereads them.
    releaseHeldHomeSqlite(home);
    const held = spaces;
    assertRecoverable(home, journal, () => {
      options.signal?.throwIfAborted();
      assertStorageOwner(root, owner);
      held.assert();
    });
    mkdirSync(journal.originals, { recursive: true, mode: 0o700 });
    finishSwap(home, journal);
    return { ...completeRestore(home, journal), status: "finished" };
  } finally {
    releaseHeldHomeSqlite(home);
    spaces?.release();
    owner.release();
  }
}

/** A restore's set-aside contents and stage at the Home's top level, by name (purged with the person's data). */
export function homeRestoreLeftovers(home: string): string[] {
  let names: string[];
  try { names = readdirSync(home); } catch { return []; }
  return names.filter(name => new RegExp(`^(?:${escape(STAGE)}|${escape(ORIGINALS)})[0-9a-f-]+$`, "u").test(name)).sort();
}

/** The bytes of the files under a directory (a clone counts as its own size). */
function bytesIn(path: string): number {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return 0;
  if (!info.isDirectory() || info.isSymbolicLink()) return info.size;
  return readdirSync(path).reduce((total, name) => total + bytesIn(join(path, name)), 0);
}

const ORIGINALS_NAME = new RegExp(`^${escape(ORIGINALS)}[0-9a-f-]{36}$`, "u");

/** Every restore's set-aside contents, each kept apart, with where it is and how much it holds. */
export function listRestoredOriginals(options: { readonly homeDirectory?: string } = {}): HomeRestoreOriginals[] {
  const home = existingHome(options.homeDirectory);
  return readdirSync(home).filter(name => ORIGINALS_NAME.test(name) && lstatSync(join(home, name)).isDirectory())
    .sort().map(name => ({ name, path: join(home, name), bytes: bytesIn(join(home, name)) }));
}

/**
 * Removes one restore's set-aside contents, named exactly, at the person's explicit command; nothing else. A restore still in progress
 * (its journal names these originals) is finished first with `--recover`.
 */
export async function removeRestoredOriginals(options: { readonly homeDirectory?: string; readonly name: string }): Promise<HomeRestoreOriginals> {
  const home = existingHome(options.homeDirectory);
  const found = listRestoredOriginals({ homeDirectory: home }).find(item => item.name === options.name);
  if (!found) throw homeRestoreErrors.invalid(`Home 里没有这份换下来的原内容：${options.name}`);
  if (lstatSync(join(home, JOURNAL), { throwIfNoEntry: false })) throw homeRestoreErrors.invalid("还有一次恢复没做完，先运行 home restore --recover，再来清理。");
  await rm(found.path, { recursive: true, force: true });
  return found;
}

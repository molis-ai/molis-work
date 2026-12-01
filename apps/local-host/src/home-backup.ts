import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner, acquireStorageOwnerForRecovery, assertStorageOwner, atomicWriteFileSync, backupSnapshotSqlite, HOME_RESTORE_JOURNAL,
  HOME_RETENTION_DIRECTORY, isSnapshotSqlite, markHomeRetentionReapply, pendingHomeRetentionReapply, readStorageSpace, releaseHeldHomeSqlite, snapshotFileDigest, type StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { assertHomeLibrarySnapshotReady } from "./home-library-recovery.js";
import { assertCurrentHomeStorageOwner, retainHomeStorageResources } from "./home-storage-lifetime.js";
import { homeUpgradeUnfinished } from "./home-upgrade-ledger.js";
import { MCP_CLIENT_CREDENTIAL_DIRECTORY } from "./mcp-client-credentials.js";
import { homeRestored } from "./partition-plugin-host.js";
import { hostLog } from "./host-log.js";
import { resolveConfiguredHome } from "./product-home.js";

/**
 * A Home snapshot is the whole Home, copied (D-57): every SQLite library through SQLite's online backup, every other file as an APFS clone
 * (a plain copy elsewhere), each hashed once. Restore puts it back in place of the Home's contents, offline, under the Home's storage owner.
 * What stays with this machine and this Home is never copied and never replaced (`PRESERVED`); technical files that belong to one running
 * process are neither copied nor kept (`SKIPPED`).
 */
export const homeSnapshotErrors = defineErrorCodes("host.home_snapshot", {
  invalid: "invalid", maintenance_pending: "unavailable", changed: "conflict", destination_exists: "conflict", published_unconfirmed: "internal",
});
export const homeRestoreErrors = defineErrorCodes("host.home_restore", { invalid: "invalid" });

const MANIFEST = "manifest.json", DATA = "data", KIND = "molis-work-home-snapshot", PARTIAL = ".molis-home-snapshot-";
const STAGE = "restore-stage-", ORIGINALS = "restore-originals-";
/** Beside the storage owner, where every entry's startup check (`assertNoPendingHomeRestore`) looks for it. */
const JOURNAL = "agent-runtime/" + HOME_RESTORE_JOURNAL;

/** Stays where it is: keys (`C-02`), the storage owner (`C-12`), this Home's identity and device state, and the deletion record (§5.9 #18). */
const PRESERVED_PATHS = new Set([
  "storage-space.json", "spaces", "logs", "outputs", "run", "upgrade", "backups", "bin", "releases", "plugin-packages", "sync",
  "config/native-session-token", "config/web-control-token", "config/installation.json", "config/web-service.json", "config/uninstall.json",
  MCP_CLIENT_CREDENTIAL_DIRECTORY, "agent-runtime/storage.key", "agent-runtime/logs", "security/secrets.key",
  "browser/profile", "browser/downloads", "browser/uploads", "runtime/connectors/runtimes", HOME_RETENTION_DIRECTORY, JOURNAL,
]);
const PRESERVED_PATTERNS = [
  /^agent-runtime\/\.molis-runtime-owner\.db(?:-journal|-wal|-shm)?$/u,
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
const preserved = (path: string) => {
  const folded = fold(path);
  return PRESERVED_PATHS.has(folded) || PRESERVED_PATTERNS.some(pattern => pattern.test(folded));
};
const skipped = (path: string) => {
  const folded = fold(path);
  return SKIPPED_PATTERNS.some(pattern => pattern.test(folded));
};
/** A directory with something preserved inside: swapped child by child, so the preserved item never moves. */
function holdsPreserved(path: string): boolean {
  const folded = fold(path), prefix = folded + "/";
  return [...PRESERVED_PATHS].some(item => item.startsWith(prefix)) || folded === "agent-runtime"
    || /^runtime(?:\/connectors(?:\/installs(?:\/[^/]+)?)?)?$/u.test(folded);
}
/** The person's own files (plugin files, attachments, original materials) are copied byte for byte even when they happen to be SQLite files. */
const PERSON_FILES = /^(?:plugin-files|plugin-originals\/|conversation-attachments\/|shelf\/files)/u;
const isLibrary = (path: string, source: string) => /\.(?:db|sqlite)$/u.test(path) && !PERSON_FILES.test(fold(path)) && isSnapshotSqlite(source);

export interface HomeSnapshotEntry { readonly path: string; readonly kind: "file" | "directory"; readonly mode: number; readonly size?: number; readonly sha256?: string; readonly sqlite?: boolean }
export interface HomeSnapshotManifest { readonly kind: typeof KIND; readonly home_directory: string; readonly space_id: string | null; readonly created_at: string; readonly entries: readonly HomeSnapshotEntry[] }
export interface HomeSnapshotResult {
  readonly status: "created"; readonly home_directory: string; readonly snapshot_directory: string; readonly files: number; readonly databases: number;
}
export type HomeRestoreResult =
  | { readonly status: "restored" | "finished"; readonly home_directory: string; readonly originals_directory: string }
  | { readonly status: "no_recovery"; readonly home_directory: string };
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
const inside = (parent: string, child: string) => {
  const distance = relative(parent, child);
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
      if (info.isDirectory()) {
        mkdirSync(target, { mode: 0o700 });
        entries.push({ path: item, kind: "directory", mode: info.mode & 0o777 });
        await visit(item);
      } else if (info.isFile()) {
        if (isSidecar(home, item)) continue;
        if (isLibrary(item, source)) {
          if (!online && hotJournal(source)) throw homeSnapshotErrors.changed(`这个库还有没做完的写入，先启动一次 Molis Work 让它收尾，再来做快照：${item}`);
          const copied = await backupSnapshotSqlite(source, target, { online, ...(signal ? { signal } : {}) });
          entries.push({ path: item, kind: "file", mode: info.mode & 0o777, size: copied.size, sha256: copied.sha256, sqlite: true });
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

async function snapshotUnderOwner(home: string, owner: StorageOwner, assertOwner: () => void, options: HomeSnapshotOptions, online: boolean): Promise<HomeSnapshotResult> {
  const destination = snapshotDestination(home, options.destination);
  assertHomeLibrarySnapshotReady(home, owner);
  if (homeUpgradeUnfinished(home)) throw homeSnapshotErrors.maintenance_pending("上一轮升级还没有做完，所以没有做快照。先启动一次 Molis Work 让它做完，再来做快照。");
  // Until the last restore's deletion record is re-applied, the Home still holds what was deleted after that snapshot (§5.9 #18).
  if (pendingHomeRetentionReapply(home)) throw homeSnapshotErrors.maintenance_pending("上次恢复后，之前删掉的记忆还没有重新处理完，所以没有做快照。先启动一次 Molis Work 让它做完，再来做快照。");
  const space = spaceId(home), partial = join(dirname(destination), PARTIAL + randomUUID());
  mkdirSync(join(partial, DATA), { recursive: true, mode: 0o700 });
  try {
    const created_at = new Date().toISOString();
    const entries = await copyHome(home, join(partial, DATA), online, options.signal, assertOwner);
    if (spaceId(home) !== space) throw homeSnapshotErrors.changed("快照期间 Home 的存储空间变了");
    const manifest: HomeSnapshotManifest = { kind: KIND, home_directory: home, space_id: space, created_at, entries };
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
  try { return await snapshotUnderOwner(home, owner, () => assertStorageOwner(root, owner), options, false); }
  finally { owner.release(); }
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
  if (manifest?.kind !== KIND || typeof manifest.created_at !== "string" || !Number.isFinite(Date.parse(manifest.created_at)) || !Array.isArray(manifest.entries))
    throw homeRestoreErrors.invalid("快照清单不是 Molis Work 的 Home 快照");
  // The same Home only: another path or machine is an import (D-57, batch 113-6), not this restore.
  if (manifest.home_directory !== home) throw homeRestoreErrors.invalid("这份快照不是在这个 Home 做的，不能恢复到这里");
  if (manifest.space_id !== spaceId(home)) throw homeRestoreErrors.invalid("这份快照属于另一个账号的存储空间，不能恢复到这里");
  const seen = new Map<string, HomeSnapshotEntry["kind"]>();
  for (const entry of manifest.entries) {
    const path = entry?.path;
    if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes("\0")
      || path.split("/").some(part => !part || part === "." || part === "..") || seen.has(fold(path))
      || entry.kind !== "file" && entry.kind !== "directory" || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || entry.kind === "file" && (!Number.isSafeInteger(entry.size) || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(entry.sha256))
      || path.includes("/") && seen.get(fold(path.slice(0, path.lastIndexOf("/")))) !== "directory")
      throw homeRestoreErrors.invalid(`快照清单里有无效的路径：${String(path)}`);
    const parts = path.split("/");
    if (parts.some((_, index) => {
      const prefix = parts.slice(0, index + 1).join("/");
      return preserved(prefix) || skipped(prefix);
    }))
      throw homeRestoreErrors.invalid(`快照清单里有不该带走的条目：${path}`);
    seen.set(fold(path), entry.kind);
  }
  return manifest;
}

/** Clones the snapshot into a private stage inside the Home (same volume, so the swap is renames) and checks every byte against the manifest. */
function stageSnapshot(source: string, manifest: HomeSnapshotManifest, stage: string, control: () => void): void {
  mkdirSync(stage, { mode: 0o700 });
  const data = join(source, DATA), root = lstatSync(data, { throwIfNoEntry: false });
  if (!root?.isDirectory() || root.isSymbolicLink()) throw homeRestoreErrors.invalid("快照缺少内容目录");
  for (const entry of manifest.entries) {
    control();
    const from = join(data, entry.path), to = join(stage, entry.path), info = lstatSync(from, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || (entry.kind === "directory" ? !info.isDirectory() : !info.isFile())) throw homeRestoreErrors.invalid(`快照内容和清单对不上：${entry.path}`);
    if (entry.kind === "directory") {
      mkdirSync(to, { mode: 0o700 });
      continue;
    }
    copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const digest = snapshotFileDigest(to);
    if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw homeRestoreErrors.invalid(`快照文件已损坏或被改过：${entry.path}`);
    chmodSync(to, entry.mode);
    syncFile(to);
  }
  for (const entry of [...manifest.entries].reverse()) if (entry.kind === "directory") {
    chmodSync(join(stage, entry.path), entry.mode);
    syncDirectory(join(stage, entry.path));
  }
  syncDirectory(stage);
}

interface RestoreJournal {
  readonly kind: typeof KIND; readonly operation_id: string; readonly stage: string; readonly originals: string; readonly snapshot_created_at: string;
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
      const current = lstatSync(join(home, item), { throwIfNoEntry: false });
      if (holdsPreserved(item) && current?.isDirectory() && !current.isSymbolicLink()) visit(item);
      else units.push({ path: item, incoming: Boolean(lstatSync(join(stage, item), { throwIfNoEntry: false })) });
    }
  };
  visit("");
  return units;
}

function moveAside(home: string, originals: string, path: string): void {
  if (!lstatSync(join(home, path), { throwIfNoEntry: false })) return;
  mkdirSync(dirname(join(originals, path)), { recursive: true, mode: 0o700 });
  renameSync(join(home, path), join(originals, path));
}

/** Idempotent: the journal is written before the first rename, and every unit can be finished again from any point (roll forward only). */
function finishSwap(home: string, journal: RestoreJournal, afterSwap?: (path: string) => void): void {
  const touched = new Set<string>([home, journal.originals]);
  for (const { path, incoming } of journal.units) {
    // The parents of both ends, and the originals' new directories up to the Home.
    for (let at = dirname(join(journal.originals, path)); at !== home && inside(home, at); at = dirname(at)) touched.add(at);
    touched.add(dirname(join(home, path)));
    const staged = join(journal.stage, path);
    if (!incoming) moveAside(home, journal.originals, path);
    // Still staged: whatever the Home has there is its own copy. Already moved in: nothing left to do for it.
    else if (lstatSync(staged, { throwIfNoEntry: false })) {
      moveAside(home, journal.originals, path);
      renameSync(staged, join(home, path));
    }
    afterSwap?.(path);
  }
  for (const [path, mode] of Object.entries(journal.modes)) {
    const target = path ? join(home, path) : home;
    if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) chmodSync(target, mode);
  }
  // Every rename is on the disk before the journal that could finish it again is removed.
  for (const directory of [...touched].sort().reverse()) if (lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) syncDirectory(directory);
}

function completeRestore(home: string, journal: RestoreJournal): Extract<HomeRestoreResult, { readonly originals_directory: string }> {
  markHomeRetentionReapply(home, journal.snapshot_created_at);
  rmSync(journal.stage, { recursive: true, force: true });
  rmSync(join(home, JOURNAL), { force: true });
  syncDirectory(join(home, "agent-runtime"));
  syncDirectory(home);
  // The restored libraries are read into the overview on the next open; the restore is done whether or not this mark lands.
  try { homeRestored(home); } catch (error) { hostLog.warn("home", "restore_overview_mark_failed", error); }
  return { status: "restored", home_directory: home, originals_directory: journal.originals };
}

function readJournal(home: string): RestoreJournal | null {
  const file = join(home, JOURNAL);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  let journal: RestoreJournal;
  try { journal = JSON.parse(readFileSync(file, "utf8")) as RestoreJournal; } catch { throw homeRestoreErrors.invalid("恢复记录无法读取"); }
  const own = (path: unknown, prefix: string) => typeof path === "string" && path === join(home, prefix + journal.operation_id);
  const relativePath = (path: unknown) => typeof path === "string" && !!path && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((part: string) => !!part && part !== "." && part !== "..");
  if (journal?.kind !== KIND || typeof journal.operation_id !== "string" || !/^[0-9a-f-]{36}$/u.test(journal.operation_id) || !own(journal.stage, STAGE) || !own(journal.originals, ORIGINALS) || !Array.isArray(journal.units)
    || typeof journal.snapshot_created_at !== "string" || !Number.isFinite(Date.parse(journal.snapshot_created_at))
    || !journal.modes || typeof journal.modes !== "object" || Object.entries(journal.modes).some(([path, mode]) => path !== "" && !relativePath(path)
      || !Number.isInteger(mode) || mode < 0 || mode > 0o777)
    || journal.units.some(unit => typeof unit?.incoming !== "boolean" || !relativePath(unit.path) || preserved(unit.path)))
    throw homeRestoreErrors.invalid("恢复记录无效");
  return journal;
}

/** Leftover stages of a restore that never reached its journal hold nothing anyone relies on. */
function clearAbandonedStages(home: string): void {
  for (const name of readdirSync(home)) if (name.startsWith(STAGE)) rmSync(join(home, name), { recursive: true, force: true });
}

/**
 * Offline only (`C-12`): the storage owner refuses while a resident Host or any other entry holds the Home. The whole snapshot is staged and
 * checked before anything in the Home moves; the Home's own contents are set aside in `restore-originals-<id>/` until the next start has
 * re-applied the deletion record (§5.9 #18), and then removed.
 */
export async function restoreHomeSnapshot(options: HomeRestoreOptions): Promise<HomeRestoreResult> {
  const home = existingHome(options.homeDirectory), source = resolve(options.source), root = agentRuntimeDirectory(home);
  options.signal?.throwIfAborted();
  const owner = acquireStorageOwner(root);
  try {
    releaseHeldHomeSqlite(home);
    assertHomeLibrarySnapshotReady(home, owner);
    if (homeUpgradeUnfinished(home)) throw homeSnapshotErrors.maintenance_pending("上一轮升级还没有做完，所以没有恢复。先启动一次 Molis Work 让它做完，再来恢复。");
    const manifest = readManifest(home, realpathSync(source));
    const control = () => {
      options.signal?.throwIfAborted();
      assertStorageOwner(root, owner);
    };
    clearAbandonedStages(home);
    const operation = randomUUID(), stage = join(home, STAGE + operation), originals = join(home, ORIGINALS + operation);
    try { stageSnapshot(realpathSync(source), manifest, stage, control); }
    catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
    control();
    const modes: Record<string, number> = { "": lstatSync(home).mode & 0o777 };
    for (const entry of manifest.entries) if (entry.kind === "directory" && holdsPreserved(entry.path)) modes[entry.path] = entry.mode;
    const journal: RestoreJournal = { kind: KIND, operation_id: operation, stage, originals, snapshot_created_at: manifest.created_at, units: swapUnits(home, stage), modes };
    mkdirSync(originals, { mode: 0o700 });
    atomicWriteFileSync(join(home, JOURNAL), JSON.stringify(journal) + "\n", { durable: true });
    syncDirectory(join(home, "agent-runtime"));
    syncDirectory(home);
    finishSwap(home, journal, options.afterSwap);
    return completeRestore(home, journal);
  } finally {
    releaseHeldHomeSqlite(home);
    owner.release();
  }
}

/** Finishes a restore that was cut short after its journal was written; nothing else is changed. */
export async function recoverHomeRestore(options: { readonly homeDirectory?: string; readonly signal?: AbortSignal }): Promise<HomeRestoreResult> {
  const home = existingHome(options.homeDirectory), root = agentRuntimeDirectory(home);
  options.signal?.throwIfAborted();
  const owner = acquireStorageOwnerForRecovery(root);
  try {
    const journal = readJournal(home);
    if (!journal) {
      clearAbandonedStages(home);
      return { status: "no_recovery", home_directory: home };
    }
    // The same release a restore makes before and after its swap, so whoever keeps the Home's libraries open rereads them.
    releaseHeldHomeSqlite(home);
    mkdirSync(journal.originals, { recursive: true, mode: 0o700 });
    finishSwap(home, journal);
    return { ...completeRestore(home, journal), status: "finished" };
  } finally {
    releaseHeldHomeSqlite(home);
    owner.release();
  }
}

/** A restore's set-aside contents and stage at the Home's top level, by name (purged with the person's data). */
export function homeRestoreLeftovers(home: string): string[] {
  let names: string[];
  try { names = readdirSync(home); } catch { return []; }
  return names.filter(name => new RegExp(`^(?:${escape(STAGE)}|${escape(ORIGINALS)})[0-9a-f-]+$`, "u").test(name)).sort();
}

/** Once the deletion record is re-applied the replaced contents are no longer needed; removed without holding up the Host. */
export async function removeRestoredOriginals(home: string): Promise<void> {
  for (const name of readdirSync(home)) if (name.startsWith(ORIGINALS)) await rm(join(home, name), { recursive: true, force: true });
}

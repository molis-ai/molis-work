import { randomUUID } from "node:crypto";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { chmodSync, closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { asActionError, defineErrorCodes, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ASSET_BLOBS_DIRECTORY, acquireStorageOwner, assertStorageOwner, atomicWriteFileSync, backupSnapshotSqlite, inspectEvidenceContentSnapshot,
  inspectSealedSecretsSnapshot, isSnapshotSqlite, readSqliteStore, readStorageSpace, releaseHeldHomeSqlite,
  snapshotFileDigest, type StorageOwner,
} from "@molis-ai/molis-work-storage";
import { listCatalogPartitions, listProjectRoots, matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath, PROJECTS_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { assertCurrentHomeStorageOwner, retainHomeStorageResources } from "./home-storage-lifetime.js";
import { homeRestored } from "./partition-plugin-host.js";
import { hostLog } from "./host-log.js";
import { resolveConfiguredHome } from "./product-home.js";
import { HOME_RESTORE_ORIGINALS_PREFIX as ORIGINALS, HOME_RESTORE_STAGE_PREFIX as STAGE, homeRestoreLeftovers } from "./home-table-schemas.js";
export { homeRestoreLeftovers };

/**
 * Lightweight Home hot-backup & offline restore (D-57 / SLIM-14):
 * - SQLite databases are copied via SQLite's online backup; other files are APFS-cloned (or copied) and SHA-256 hashed.
 * - Preserves C-02 (keys/credentials excluded, sealed content verified against this Home's keys; MCP client credentials are sealed entries of
 *   `security/secrets.json`, so a restore takes them back to the snapshot's moment with the rest of the vault),
 *   C-03 (no symlinks/hardlinks/path traversal), C-11 (same Home & space_id), and C-12 (exclusive Home storage owner lock).
 * - Replaced Home contents are set aside in `restore-originals-<id>/` until explicitly removed (`home originals --remove`).
 */
export const homeSnapshotErrors = defineErrorCodes("host.home_snapshot", {
  invalid: "invalid", changed: "conflict", destination_exists: "conflict", published_unconfirmed: "internal",
}, { published_unconfirmed: "check_result" });
export const homeRestoreErrors = defineErrorCodes("host.home_restore", { invalid: "invalid", rollback_incomplete: "internal" }, { rollback_incomplete: "check_result" });

const MANIFEST = "manifest.json", DATA = "data", KIND = "molis-work-home-snapshot", PARTIAL = ".molis-home-snapshot-";

const PRESERVED_PATHS = new Set([
  // C-02: keys, tokens, sign-ins (MCP client credentials are sealed in `security/secrets.json` and travel with it).
  "agent-runtime/storage.key", "security/secrets.key", "config/native-session-token", "config/web-control-token",
  "config/casebook.json", "browser/profile",
  // Rebuilt, reinstalled, or runtime-only.
  "logs", "agent-runtime/logs", "run", "bin", "releases", "backups", "browser/downloads", "browser/uploads",
  "config/installation.json", "config/web-service.json", "config/uninstall.json",
  // Device sync state & project outputs stay in place (user decision 2026-12-01, SSC-23).
  "sync", "outputs",
  // Home space binding (C-11).
  "storage-space.json",
]);
const CARRIED_ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
  "agent-runtime": new Set(["records.sqlite", "checkpoints", "intake"]),
  security: new Set(["secrets.json", "evidence"]),
  config: new Set(["onboarding.json", "project-arrival.json", "automation-offers.json", "automation-recommendations.json", "ui-locale.json",
    "desktop.json"]),
};
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const PRESERVED_PATTERNS = [
  /^agent-runtime\/\.molis-runtime-owner\.db(?:-journal|-wal|-shm)?$/u,
  new RegExp(`^(?:${escape(STAGE)}|${escape(ORIGINALS)})[0-9a-f-]+$`, "u"),
];
const SKIPPED_PATTERNS = [
  /\.lock\.sqlite(?:-journal|-wal|-shm)?$/u,
  /^agent-runtime\/leases$/u,
  /^agent-image-intake$/u,
  /^(?:cache|search)$/u,
  // Writes still being staged: each is put in place or removed while a running Home is copied.
  /^blobs\/\.staging$/u,
  /(?:^|\/)(?:node_modules|\.venv|\.cache)$/u,
];
const fold = (path: string) => path.normalize("NFC").toLowerCase();
const within = (path: string): string | null => {
  const folded = fold(path), match = /^spaces\/[^/]+(?:\/(.*))?$/u.exec(folded);
  return match ? match[1] ?? null : folded;
};
const carried = (path: string) => {
  const inner = within(path);
  if (inner === null) return true;
  const [top, next] = inner.split("/");
  const known = top === undefined ? undefined : CARRIED_ONLY[top];
  return !known || next === undefined || known.has(next);
};
const preserved = (path: string) => {
  const folded = within(path);
  return folded !== null && (PRESERVED_PATHS.has(folded) || PRESERVED_PATTERNS.some(pattern => pattern.test(folded)));
};
const skipped = (path: string) => {
  const folded = within(path);
  return folded !== null && SKIPPED_PATTERNS.some(pattern => pattern.test(folded));
};
const kept = (path: string) => !path.split("/").some((_, index, parts) => {
  const prefix = parts.slice(0, index + 1).join("/");
  return preserved(prefix) || skipped(prefix);
});
function holdsPreserved(path: string): boolean {
  const folded = within(path);
  if (folded === null || folded === "spaces") return true;
  const prefix = folded + "/";
  return [...PRESERVED_PATHS].some(item => item.startsWith(prefix)) || folded === "agent-runtime";
}
const PERSON_FILES = /^(?:plugin-files|plugin-originals\/|conversation-attachments\/)/u;
const isLibrary = (path: string, source: string) => /\.(?:db|sqlite)$/u.test(path) && !PERSON_FILES.test(within(path) ?? "") && isSnapshotSqlite(source);
const partitionMain = (path: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/molis-work.db`, path);
const partitionLibrary = (path: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/libraries/*`, path) && path.endsWith(".db");

function namesIn(home: string, path: string): string[] {
  const info = lstatSync(join(home, path), { throwIfNoEntry: false });
  return info?.isDirectory() && !info.isSymbolicLink() ? readdirSync(join(home, path)).sort() : [];
}
const homeRoots = (home: string) => ["", ...namesIn(home, "spaces").filter(name => {
  const info = lstatSync(join(home, "spaces", name));
  return info.isDirectory() && !info.isSymbolicLink();
}).map(name => `spaces/${name}/`)];
const snapshotRoots = (entries: readonly HomeSnapshotEntry[]) =>
  ["", ...entries.filter(entry => entry.kind === "directory" && /^spaces\/[^/]+$/u.test(entry.path)).map(entry => entry.path + "/")];

function holdSpaceOwners(home: string): { assert(): void; release(): void } {
  const held: { root: string; owner: StorageOwner }[] = [];
  const release = () => { for (const { owner } of held.splice(0)) owner.release(); };
  try {
    for (const prefix of homeRoots(home).slice(1)) {
      const root = agentRuntimeDirectory(join(home, prefix));
      if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) held.push({ root, owner: acquireStorageOwner(root) });
    }
  } catch (error) { release(); throw error; }
  return { assert: () => { for (const { root, owner } of held) assertStorageOwner(root, owner); }, release };
}

export interface HomeSnapshotEntry {
  readonly path: string; readonly kind: "file" | "directory"; readonly mode: number; readonly size?: number; readonly sha256?: string; readonly sqlite?: boolean;
}
export interface HomeSnapshotManifest {
  readonly kind: typeof KIND; readonly home_directory: string; readonly space_id: string | null; readonly created_at: string;
  readonly entries: readonly HomeSnapshotEntry[];
}
export interface HomeSnapshotResult {
  readonly status: "created"; readonly home_directory: string; readonly snapshot_directory: string; readonly files: number; readonly databases: number;
}
export interface HomeRestoreResult {
  readonly status: "restored"; readonly home_directory: string; readonly originals_directory: string; readonly originals_bytes: number;
}
export interface HomeRestoreOriginals { readonly name: string; readonly path: string; readonly bytes: number }
export interface HomeSnapshotOptions { readonly homeDirectory?: string; readonly destination: string; readonly signal?: AbortSignal }
export interface HomeRestoreOptions { readonly homeDirectory?: string; readonly source: string; readonly signal?: AbortSignal }

function existingHome(requested?: string): string {
  const path = resolve(resolveConfiguredHome(requested)), info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) throw homeSnapshotErrors.invalid("Snapshot source is not a regular directory", { key: "workbench.home-backup.error.data-directory" });
  return realpathSync(path);
}
const inside = (parent: string, child: string) => {
  const distance = relative(fold(parent), fold(child));
  return !distance || !distance.startsWith("..") && !isAbsolute(distance);
};
const spaceId = (home: string): string | null => readStorageSpace(home)?.spaceId ?? null;
function syncPath(path: string): void {
  const descriptor = openSync(path, "r");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
}
function isSidecar(home: string, path: string): boolean {
  const base = /^(.*)-(?:wal|shm|journal)$/u.exec(path)?.[1];
  if (!base) return false;
  const info = lstatSync(join(home, base), { throwIfNoEntry: false });
  return Boolean(info?.isFile()) && isSnapshotSqlite(join(home, base));
}
function snapshotDestination(home: string, requested: string): string {
  if (!isAbsolute(requested)) throw homeSnapshotErrors.invalid("Snapshot destination is not absolute", { key: "workbench.home-backup.error.absolute-path" });
  const destination = resolve(requested), parent = lstatSync(dirname(destination), { throwIfNoEntry: false });
  if (!parent?.isDirectory() || parent.isSymbolicLink()) throw homeSnapshotErrors.invalid("Snapshot destination parent is not a regular directory", { key: "workbench.home-backup.error.parent-directory" });
  const target = join(realpathSync(dirname(destination)), destination.slice(dirname(destination).length + 1));
  if (lstatSync(target, { throwIfNoEntry: false })) throw homeSnapshotErrors.destination_exists("Snapshot destination already exists", { key: "workbench.home-backup.error.destination-exists" });
  if (inside(home, target) || inside(target, home)) throw homeSnapshotErrors.invalid("Snapshot and Home directories overlap", { key: "workbench.home-backup.error.overlap" });
  return target;
}
function cloneUnchanged(source: string, target: string, item: string, first: Stats): void {
  const same = (a: Stats, b: Stats) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  let before = first;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    rmSync(target, { force: true });
    copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    chmodSync(target, 0o600);
    const after = lstatSync(source, { throwIfNoEntry: false });
    if (after?.isFile() && same(before, after)) { syncPath(target); return; }
    if (!after?.isFile()) break;
    before = after;
  }
  throw homeSnapshotErrors.changed("File kept changing during snapshot", { key: "workbench.home-backup.error.file-changing", args: { path: item } });
}

/**
 * A running Home is copied in the reverse of the order a fixed version is written in: its bytes and their row in `home/home.db` are kept before a
 * library records it, so the libraries are copied first, then `home/`, then `blobs/`. Whatever version a copied library names has its row and its
 * bytes in the copy; a row or a file no copied library names yet is only spare.
 */
const COPIED_LAST: readonly string[] = ["home", ASSET_BLOBS_DIRECTORY];
const copyOrder = (path: string) => (a: string, b: string) => {
  const rank = (name: string) => COPIED_LAST.indexOf(within(path ? `${path}/${name}` : name) ?? "");
  return rank(a) - rank(b) || (a < b ? -1 : Number(a > b));
};

async function copyHome(home: string, data: string, online: boolean, signal: AbortSignal | undefined, assertCurrent: () => void): Promise<HomeSnapshotEntry[]> {
  const entries: HomeSnapshotEntry[] = [];
  const visit = async (path: string): Promise<void> => {
    for (const name of readdirSync(path ? join(home, path) : home).sort(copyOrder(path))) {
      signal?.throwIfAborted();
      assertCurrent();
      const item = path ? path + "/" + name : name;
      if (preserved(item) || skipped(item)) continue;
      const source = join(home, item), info = lstatSync(source), target = join(data, item);
      if (info.isSymbolicLink()) throw homeSnapshotErrors.invalid("Snapshot source contains a symbolic link", { key: "workbench.home-backup.error.symlink", args: { path: item } });
      if (info.isFile() && info.nlink !== 1) throw homeSnapshotErrors.invalid("Snapshot source contains a hard link", { key: "workbench.home-backup.error.hard-link", args: { path: item } });
      if (!carried(item) && !(info.isFile() && isSidecar(home, item))) throw homeSnapshotErrors.invalid("Unexpected snapshot source entry", { key: "workbench.home-backup.error.unknown-entry", args: { path: item } });
      if (info.isDirectory()) {
        mkdirSync(target, { mode: 0o700 });
        entries.push({ path: item, kind: "directory", mode: info.mode & 0o777 });
        await visit(item);
      } else if (info.isFile()) {
        if (isSidecar(home, item)) continue;
        if (isLibrary(item, source)) {
          const copied = await backupSnapshotSqlite(source, target, { online, ...(signal ? { signal } : {}) });
          entries.push({ path: item, kind: "file", mode: info.mode & 0o777, size: copied.size, sha256: copied.sha256, sqlite: true });
        } else {
          cloneUnchanged(source, target, item, info);
          entries.push({ path: item, kind: "file", mode: info.mode & 0o777, ...snapshotFileDigest(target) });
        }
      } else throw homeSnapshotErrors.invalid("Unsupported snapshot entry type", { key: "workbench.home-backup.error.special-file", args: { path: item } });
    }
  };
  await visit("");
  return entries;
}

async function snapshotUnderOwner(home: string, assertOwner: () => void, options: HomeSnapshotOptions, online: boolean): Promise<HomeSnapshotResult> {
  const destination = snapshotDestination(home, options.destination);
  const space = spaceId(home), partial = join(dirname(destination), PARTIAL + randomUUID());
  try {
    const created_at = new Date().toISOString();
    mkdirSync(join(partial, DATA), { recursive: true, mode: 0o700 });
    const entries = await copyHome(home, join(partial, DATA), online, options.signal, assertOwner);
    if (spaceId(home) !== space) throw homeSnapshotErrors.changed("Home space changed during snapshot", { key: "workbench.home-backup.error.space-changed" });
    assertPartitions(join(partial, DATA), entries, homeSnapshotErrors.invalid);
    const manifest: HomeSnapshotManifest = { kind: KIND, home_directory: home, space_id: space, created_at, entries };
    atomicWriteFileSync(join(partial, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", { durable: true });
    for (const entry of [...entries].reverse()) if (entry.kind === "directory") syncPath(join(partial, DATA, entry.path));
    syncPath(join(partial, DATA));
    syncPath(partial);
    assertOwner();
    options.signal?.throwIfAborted();
    if (lstatSync(destination, { throwIfNoEntry: false })) throw homeSnapshotErrors.destination_exists("Snapshot destination already exists", { key: "workbench.home-backup.error.destination-exists" });
    renameSync(partial, destination);
    try { syncPath(dirname(destination)); }
    catch { throw homeSnapshotErrors.published_unconfirmed("Could not confirm snapshot durability after publication", { key: "workbench.home-backup.error.unconfirmed", args: { path: destination } }); }
    return { status: "created", home_directory: home, snapshot_directory: destination,
      files: entries.filter(entry => entry.kind === "file").length, databases: entries.filter(entry => entry.sqlite).length };
  } finally { rmSync(partial, { recursive: true, force: true }); }
}

/** Offline: acquires the Home's exclusive storage owner lock (`C-12`). */
export async function createHomeSnapshot(options: HomeSnapshotOptions): Promise<HomeSnapshotResult> {
  const home = existingHome(options.homeDirectory);
  snapshotDestination(home, options.destination);
  options.signal?.throwIfAborted();
  const root = agentRuntimeDirectory(home), owner = acquireStorageOwner(root);
  try {
    const spaces = holdSpaceOwners(home);
    try { return await snapshotUnderOwner(home, () => { assertStorageOwner(root, owner); spaces.assert(); }, options, false); }
    finally { spaces.release(); }
  } finally { owner.release(); }
}

/** Online: runs inside the resident Host holding the storage owner; Host close waits until copy settles (`S-07`). */
export async function createOnlineHomeSnapshot(localHost: object, options: HomeSnapshotOptions): Promise<HomeSnapshotResult> {
  const home = existingHome(options.homeDirectory);
  assertCurrentHomeStorageOwner(localHost, home);
  let settle!: () => void;
  const settled = new Promise<void>(done => { settle = done; });
  const release = retainHomeStorageResources(localHost, () => settled);
  try { return await snapshotUnderOwner(home, () => { assertCurrentHomeStorageOwner(localHost, home); }, options, true); }
  finally { settle(); release(); }
}

function readManifest(home: string, source: string): HomeSnapshotManifest {
  const info = lstatSync(source, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink() || realpathSync(source) !== source) throw homeRestoreErrors.invalid("Restore source is not a regular directory", { key: "workbench.home-backup.error.snapshot-directory" });
  if (inside(home, source) || inside(source, home)) throw homeRestoreErrors.invalid("Snapshot and Home directories overlap", { key: "workbench.home-backup.error.overlap" });
  let manifest: HomeSnapshotManifest;
  try { manifest = JSON.parse(readFileSync(join(source, MANIFEST), "utf8")) as HomeSnapshotManifest; }
  catch { throw homeRestoreErrors.invalid("Snapshot manifest unreadable", { key: "workbench.home-backup.error.unreadable" }); }
  if (manifest?.kind !== KIND || typeof manifest.created_at !== "string" || !Number.isFinite(Date.parse(manifest.created_at))
    || !Array.isArray(manifest.entries))
    throw homeRestoreErrors.invalid("Invalid Home snapshot manifest", { key: "workbench.home-backup.error.unreadable" });
  if (manifest.home_directory !== home) throw homeRestoreErrors.invalid("Snapshot belongs to a different Home", { key: "workbench.home-backup.error.wrong-folder" });
  if (manifest.space_id !== spaceId(home)) throw homeRestoreErrors.invalid("Snapshot belongs to another account space", { key: "workbench.home-backup.error.wrong-account" });
  const seen = new Map<string, HomeSnapshotEntry["kind"]>();
  for (const entry of manifest.entries) {
    const path = entry?.path;
    if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes("\0")
      || path.split("/").some(part => !part || part === "." || part === "..") || seen.has(fold(path))
      || (entry.kind !== "file" && entry.kind !== "directory") || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || (entry.kind === "file" && (!Number.isSafeInteger(entry.size) || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(entry.sha256)))
      || (path.includes("/") && seen.get(fold(path.slice(0, path.lastIndexOf("/")))) !== "directory"))
      throw homeRestoreErrors.invalid("Invalid snapshot entry path", { key: "workbench.home-backup.error.invalid-path", args: { path: String(path) } });
    if (!kept(path) || !carried(path)) throw homeRestoreErrors.invalid("Snapshot contains an excluded entry", { key: "workbench.home-backup.error.excluded-entry", args: { path } });
    seen.set(fold(path), entry.kind);
  }
  return manifest;
}

function assertPartitions(data: string, entries: readonly HomeSnapshotEntry[], refuse: typeof homeRestoreErrors.invalid): void {
  const retiredPersonal = "personal-space";
  for (const prefix of snapshotRoots(entries)) {
    const rels = entries.map(entry => entry.path).filter(path => path.startsWith(prefix) && path !== prefix.slice(0, -1)).map(path => path.slice(prefix.length));
    const forged = rels.find(path => fold(path) === retiredPersonal || fold(path).startsWith(retiredPersonal + "/"));
    if (forged !== undefined) throw refuse("Unexpected personal space directory", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + forged } });
    const byPartition = (test: (path: string) => boolean) => rels.filter(test).map(path => [fold(partitionOfRelativePath(path)!), path] as const);
    const mains = new Map(byPartition(partitionMain)), libraries = byPartition(partitionLibrary);
    if (!mains.size && !libraries.length) continue;
    const personal = fold(PERSONAL_SPACE_PROJECT_ID), hasCatalog = rels.some(path => fold(path) === `${PROJECTS_DIRECTORY}/catalog.db`);
    if (hasCatalog || mains.has(personal) || libraries.some(([id]) => id === personal)) {
      let listed: { all: Set<string>; live: Set<string> };
      try {
        if (!hasCatalog) throw new Error("no catalog");
        const rows = readSqliteStore(join(data, prefix, PROJECTS_DIRECTORY, "catalog.db"), listCatalogPartitions);
        listed = { all: new Set(rows.map(row => fold(row.project_id))), live: new Set(rows.filter(row => !row.recycled).map(row => fold(row.project_id))) };
      } catch { throw refuse("Snapshot project catalog unreadable", { key: "workbench.home-backup.error.inconsistent", args: { path: `${prefix}${PROJECTS_DIRECTORY}/catalog.db` } }); }
      for (const id of listed.live) if (!mains.has(id)) throw refuse("Catalog partition missing from snapshot", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + id } });
      if (mains.has(personal) && !listed.all.has(personal)) throw refuse("Personal space absent from snapshot catalog", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + mains.get(personal) } });
    }
    for (const [id, path] of mains) {
      let roots: string[];
      try { roots = readSqliteStore(join(data, prefix, path), db => listProjectRoots(db).map(row => fold(row.project_id))); }
      catch { throw refuse("Unreadable partition database", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + path } }); }
      if (roots.length !== 1 || roots[0] !== id) throw refuse("Partition database owner mismatch", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + path } });
    }
    for (const [id, path] of libraries) if (!mains.has(id)) throw refuse("Orphaned partition library", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + path } });
  }
}

function assertSealedContent(home: string, source: string, entries: readonly HomeSnapshotEntry[]): void {
  for (const prefix of snapshotRoots(entries)) {
    const data = join(source, DATA, prefix), target = join(home, prefix);
    const security = join(data, "security"), vaultFile = join(security, "secrets.json");
    const vault = lstatSync(vaultFile, { throwIfNoEntry: false })?.isFile() ? readFileSync(vaultFile, "utf8") : undefined;
    try {
      if (vault !== undefined) inspectSealedSecretsSnapshot(target, vault);
      if (lstatSync(security, { throwIfNoEntry: false })?.isDirectory()) inspectEvidenceContentSnapshot(target, security, vault);
    } catch {
      throw homeRestoreErrors.invalid("Current Home keys cannot open sealed snapshot data", { key: "workbench.home-backup.error.sealed", args: { path: `${prefix}security` } });
    }
  }
}

function stageSnapshot(source: string, manifest: HomeSnapshotManifest, stage: string, control: () => void): void {
  const data = join(source, DATA), root = lstatSync(data, { throwIfNoEntry: false });
  if (!root?.isDirectory() || root.isSymbolicLink()) throw homeRestoreErrors.invalid("Missing snapshot data directory", { key: "workbench.home-backup.error.unreadable" });
  mkdirSync(stage, { mode: 0o700 });
  for (const entry of manifest.entries) {
    control();
    const from = join(data, entry.path), to = join(stage, entry.path), info = lstatSync(from, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || (entry.kind === "directory" ? !info.isDirectory() : !info.isFile() || info.nlink !== 1))
      throw homeRestoreErrors.invalid("Snapshot entry does not match the manifest", { key: "workbench.home-backup.error.file-mismatch", args: { path: entry.path } });
    if (entry.kind === "directory") { mkdirSync(to, { mode: 0o700 }); continue; }
    copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const digest = snapshotFileDigest(to);
    if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw homeRestoreErrors.invalid("Snapshot file size or digest mismatch", { key: "workbench.home-backup.error.file-mismatch", args: { path: entry.path } });
    chmodSync(to, entry.mode & 0o700);
    syncPath(to);
  }
  for (const entry of [...manifest.entries].reverse()) if (entry.kind === "directory") {
    chmodSync(join(stage, entry.path), entry.mode & 0o700);
    syncPath(join(stage, entry.path));
  }
  syncPath(stage);
}

function moveAside(home: string, originals: string, path: string): void {
  const from = join(home, path), to = join(originals, path), source = lstatSync(from, { throwIfNoEntry: false });
  if (!source) return;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  const target = lstatSync(to, { throwIfNoEntry: false });
  if (target?.isDirectory() && !target.isSymbolicLink() && source.isDirectory() && !source.isSymbolicLink()) {
    for (const name of readdirSync(from)) moveAside(home, originals, path + "/" + name);
    rmdirSync(from);
    return;
  }
  renameSync(from, to);
}

function swapIntoHome(home: string, stage: string, originals: string, manifest: HomeSnapshotManifest): void {
  const units: { path: string; incoming: boolean }[] = [];
  const visit = (path: string) => {
    const names = new Map<string, string>();
    for (const root of [stage, home]) {
      const at = path ? join(root, path) : root;
      if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(at)) if (!names.has(fold(name))) names.set(fold(name), name);
    }
    for (const name of [...names.values()].sort()) {
      const item = path ? path + "/" + name : name;
      if (preserved(item)) continue;
      const current = lstatSync(join(home, item), { throwIfNoEntry: false });
      if (!holdsPreserved(item) || !current?.isDirectory() || current.isSymbolicLink()) {
        units.push({ path: item, incoming: Boolean(lstatSync(join(stage, item), { throwIfNoEntry: false })) });
      } else visit(item);
    }
  };
  visit("");
  mkdirSync(originals, { mode: 0o700 });
  const undo: Array<() => void> = [];
  try {
    for (const { path, incoming } of units) {
      const current = join(home, path), saved = join(originals, path), next = join(stage, path);
      if (lstatSync(current, { throwIfNoEntry: false })) {
        moveAside(home, originals, path);
        undo.push(() => renameSync(saved, current));
      }
      if (incoming) {
        renameSync(next, current);
        undo.push(() => renameSync(current, next));
      }
    }
    for (const entry of manifest.entries) {
      if (entry.kind !== "directory" || !holdsPreserved(entry.path)) continue;
      const path = join(home, entry.path), prior = lstatSync(path, { throwIfNoEntry: false });
      if (!prior?.isDirectory()) continue;
      chmodSync(path, entry.mode & 0o700);
      undo.push(() => chmodSync(path, prior.mode & 0o777));
    }
    syncPath(home);
  } catch (cause) {
    // Unwind in reverse so the previous contents always have their original slot back.
    const failures: unknown[] = [];
    for (const revert of undo.reverse()) {
      try { revert(); } catch (error) { failures.push(error); }
    }
    if (failures.length) {
      const message = "Snapshot restore rollback incomplete";
      const { name: _name, ...refusal } = homeRestoreErrors.rollback_incomplete(message,
        { key: "workbench.home-backup.error.rollback-incomplete", args: { path: originals } });
      throw asActionError(Object.assign(new AggregateError([cause, ...failures], message), refusal));
    }
    rmSync(originals, { recursive: true, force: true });
    syncPath(home);
    throw cause;
  }
}

/** Offline restore (`C-12`): verifies space (`C-11`), partition integrity, sealed secrets (`C-02`), and SHA-256 hashes before swapping. */
export async function restoreHomeSnapshot(options: HomeRestoreOptions): Promise<HomeRestoreResult> {
  const home = existingHome(options.homeDirectory), source = resolve(options.source), root = agentRuntimeDirectory(home);
  options.signal?.throwIfAborted();
  const owner = acquireStorageOwner(root);
  let spaces: ReturnType<typeof holdSpaceOwners> | undefined;
  try {
    spaces = holdSpaceOwners(home);
    releaseHeldHomeSqlite(home);
    const real = realpathSync(source), manifest = readManifest(home, real), held = spaces;
    const control = () => { options.signal?.throwIfAborted(); assertStorageOwner(root, owner); held.assert(); };
    assertPartitions(join(real, DATA), manifest.entries, homeRestoreErrors.invalid);
    assertSealedContent(home, real, manifest.entries);
    for (const name of readdirSync(home)) if (name.startsWith(STAGE)) rmSync(join(home, name), { recursive: true, force: true });
    const operation = randomUUID(), stage = join(home, STAGE + operation), originals = join(home, ORIGINALS + operation);
    try {
      stageSnapshot(real, manifest, stage, control);
      control();
      swapIntoHome(home, stage, originals, manifest);
    } finally { rmSync(stage, { recursive: true, force: true }); }
    try { homeRestored(home); } catch (error) { hostLog.warn("home", "restore_overview_mark_failed", error); }
    return { status: "restored", home_directory: home, originals_directory: originals, originals_bytes: bytesIn(originals) };
  } finally {
    releaseHeldHomeSqlite(home);
    spaces?.release();
    owner.release();
  }
}

function bytesIn(path: string): number {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return 0;
  if (!info.isDirectory() || info.isSymbolicLink()) return info.size;
  return readdirSync(path).reduce((total, name) => total + bytesIn(join(path, name)), 0);
}
export function listRestoredOriginals(options: { readonly homeDirectory?: string } = {}): HomeRestoreOriginals[] {
  const home = existingHome(options.homeDirectory);
  return readdirSync(home).filter(name => isPrefixedUuid(name, ORIGINALS) && lstatSync(join(home, name)).isDirectory())
    .sort().map(name => ({ name, path: join(home, name), bytes: bytesIn(join(home, name)) }));
}
export async function removeRestoredOriginals(options: { readonly homeDirectory?: string; readonly name: string }): Promise<HomeRestoreOriginals> {
  const home = existingHome(options.homeDirectory);
  const found = listRestoredOriginals({ homeDirectory: home }).find(item => item.name === options.name);
  if (!found) throw homeRestoreErrors.invalid("Restore originals not found", { key: "workbench.home-backup.error.originals-missing", args: { name: options.name } });
  await rm(found.path, { recursive: true, force: true });
  return found;
}

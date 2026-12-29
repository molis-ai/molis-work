import { randomUUID } from "node:crypto";
import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path, { dirname, isAbsolute, join, resolve } from "node:path";
import { cliText } from "./cli-protocol.js";
import { ActionError, asActionError, defineErrorCodes, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { listCatalogPartitions, listProjectRoots, matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath, PROJECTS_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { actionErrorFromResponse, actionErrorResponse, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import {
  ASSET_BLOBS_DIRECTORY, ATOMIC_WRITE_STAGING_NAME, acquireStorageOwner, assertStorageOwner, atomicWriteFileSync, backupSnapshotSqlite, inspectEvidenceContentSnapshot,
  inspectSealedSecretsSnapshot, isPathWithin, isSnapshotSqlite, readSqliteStore, readStorageSpace, releaseHeldHomeSqlite,
  snapshotFileDigest, syncPath, type StorageOwner,
} from "@molis-ai/molis-work-storage";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { HOME_RESTORE_ORIGINALS_PREFIX as ORIGINALS, HOME_RESTORE_STAGE_PREFIX as STAGE, homeRestoreLeftovers, isHomeRestoreName } from "./home-plugin-store.js";
import { assertCurrentHomeStorageOwner, retainHomeStorageResources } from "./home-storage-lifetime.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { bytesIn } from "./directory-access.js";
import { readHostEndpoint } from "./host-endpoint.js";
import { probeMcpResident, probeMcpResidentReport } from "./mcp-resident-start.js";
import { homeRestored } from "./partition-plugin-host.js";
import { ACCOUNT_SPACES_DIRECTORY, HOME_CREDENTIAL_PATHS, installationDataRoot, resolveConfiguredHome, TEAM_REPLICAS_DIRECTORY } from "./product-home.js";
import { RESIDENT_HOST_URL_ENV, postToResidentHost, residentHostOrigin } from "./resident-host-request.js";
import { requestAbortSignal, sendLocalGatewayJson, sendLocalWebRefusal } from "./web-http.js";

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
  ...HOME_CREDENTIAL_PATHS,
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
const OWNER_LOCK = /^agent-runtime\/\.molis-runtime-owner\.db(?:-journal|-wal|-shm)?$/u;
const SKIPPED_PATTERNS = [
  /\.lock\.sqlite(?:-journal|-wal|-shm)?$/u,
  /^agent-runtime\/leases$/u,
  /^agent-image-intake$/u,
  /^(?:cache|search)$/u,
  // What local MCP programs downloaded and wrote for themselves, links included.
  /^mcp-programs$/u,
  // Writes still being staged: each is put in place or removed while a running Home is copied.
  /^blobs\/\.staging$/u,
  /(?:^|\/)(?:node_modules|\.venv|\.cache)$/u,
];
const fold = (p: string) => p.normalize("NFC").toLowerCase();
// A member's team replica is a Home too. Apply the same rules below each root, including
// the device-only files, locks, sealed contents and partition checks.
const nestedHomes = new Map([[ACCOUNT_SPACES_DIRECTORY, 2], [TEAM_REPLICAS_DIRECTORY, 3]]);
const nestedDepth = (parts: string[]) => nestedHomes.get(fold(parts[0]!)) ?? 0;
const within = (p: string): string | null => {
  const parts = fold(p).split("/"), depth = nestedDepth(parts);
  return parts.length <= depth ? null : parts.slice(depth).join("/");
};
const carried = (p: string) => {
  const inner = within(p);
  if (inner === null) return true;
  const [top, next] = inner.split("/");
  const known = top !== undefined && Object.hasOwn(CARRIED_ONLY, top) ? CARRIED_ONLY[top] : undefined;
  return !known || next === undefined || known.has(next);
};
const preserved = (p: string) => {
  const folded = within(p);
  return folded !== null && (PRESERVED_PATHS.has(folded) || OWNER_LOCK.test(folded) || isHomeRestoreName(folded)
    || (folded.startsWith("agent-runtime/") && isPrefixedUuid(folded.slice("agent-runtime/".length), STAGE)));
};
const skipped = (p: string) => {
  const folded = within(p);
  // Writes still being staged, and one a process ended in the middle of: the file it was for is there as it was.
  return folded !== null && (SKIPPED_PATTERNS.some(pattern => pattern.test(folded)) || ATOMIC_WRITE_STAGING_NAME.test(path.posix.basename(folded)));
};
const kept = (p: string) => !p.split("/").some((_, index, parts) => {
  const prefix = parts.slice(0, index + 1).join("/");
  return preserved(prefix) || skipped(prefix);
});
function holdsPreserved(p: string): boolean {
  const folded = within(p);
  if (folded === null) return true;
  const prefix = folded + "/";
  return [...PRESERVED_PATHS].some(item => item.startsWith(prefix)) || folded === "agent-runtime";
}
const PERSON_FILES = /^(?:plugin-files|plugin-originals\/|conversation-attachments\/)/u;
const isLibrary = (p: string, source: string) => /\.(?:db|sqlite)$/u.test(p) && !PERSON_FILES.test(within(p) ?? "") && isSnapshotSqlite(source);
const partitionMain = (p: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/molis-work.db`, p);
const partitionLibrary = (p: string) => matchesPartitionPattern(`${PARTITION_PATTERN}/libraries/*`, p) && p.endsWith(".db");

function homeRoots(home: string): string[] {
  const roots = [""];
  for (const [group, depth] of nestedHomes) {
    let paths = [group];
    for (let level = 1; level < depth; level++) {
      paths = paths.flatMap(parent => {
        const dir = join(home, parent);
        if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
        return readdirSync(dir, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => parent + "/" + item.name);
      });
    }
    for (const folder of paths.sort()) roots.push(folder + "/");
  }
  return roots;
}
const snapshotRoots = (entries: readonly HomeSnapshotEntry[]) => ["", ...entries.flatMap(entry => {
  if (entry.kind !== "directory") return [];
  const parts = entry.path.split("/");
  return parts.length === nestedDepth(parts) ? [entry.path + "/"] : [];
})];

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
  const dir = resolve(resolveConfiguredHome(requested)), info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) throw homeSnapshotErrors.invalid("Snapshot source is not a regular directory", { key: "workbench.home-backup.error.data-directory" });
  return realpathSync(dir);
}
const inside = (parent: string, child: string) => isPathWithin(fold(parent), fold(child));
const spaceId = (home: string): string | null => readStorageSpace(home)?.spaceId ?? null;
function isSidecar(home: string, rel: string): boolean {
  const base = /^(.*)-(?:wal|shm|journal)$/u.exec(rel)?.[1];
  if (!base) return false;
  const info = lstatSync(join(home, base), { throwIfNoEntry: false });
  return Boolean(info?.isFile()) && isSnapshotSqlite(join(home, base));
}
function assertAbsoluteDestination(requested: string): void {
  if (!isAbsolute(requested)) throw homeSnapshotErrors.invalid("Snapshot destination is not absolute", { key: "workbench.home-backup.error.absolute-path" });
}
function snapshotDestination(home: string, requested: string): string {
  assertAbsoluteDestination(requested);
  const destination = resolve(requested), parent = lstatSync(dirname(destination), { throwIfNoEntry: false });
  if (!parent?.isDirectory() || parent.isSymbolicLink()) throw homeSnapshotErrors.invalid("Snapshot destination parent is not a regular directory", { key: "workbench.home-backup.error.parent-directory" });
  const target = join(realpathSync(dirname(destination)), path.basename(destination));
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
const copyOrder = (dirPath: string) => (a: string, b: string) => {
  const rank = (name: string) => COPIED_LAST.indexOf(within(dirPath ? `${dirPath}/${name}` : name) ?? "");
  return rank(a) - rank(b) || compareCodeUnits(a, b);
};

async function copyHome(home: string, data: string, online: boolean, signal: AbortSignal | undefined, assertCurrent: () => void): Promise<HomeSnapshotEntry[]> {
  const entries: HomeSnapshotEntry[] = [];
  const visit = async (dirPath: string): Promise<void> => {
    const names = new Set<string>();
    for (const name of readdirSync(dirPath ? join(home, dirPath) : home).sort(copyOrder(dirPath))) {
      signal?.throwIfAborted();
      assertCurrent();
      const item = dirPath ? dirPath + "/" + name : name;
      if (preserved(item) || skipped(item)) continue;
      // Restore requires a unique, portable path for each entry. A published snapshot must meet that same requirement.
      if (name.includes("\\") || names.has(fold(name))) {
        throw homeSnapshotErrors.invalid("Filename cannot be represented in the snapshot", { key: "workbench.home-backup.error.filename", args: { path: item } });
      }
      names.add(fold(name));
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
    return {
      status: "created", home_directory: home, snapshot_directory: destination,
      files: entries.filter(entry => entry.kind === "file").length, databases: entries.filter(entry => entry.sqlite).length,
    };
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
  const file = join(source, MANIFEST), entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry?.isFile() || entry.nlink !== 1) throw homeRestoreErrors.invalid("Snapshot manifest is not a regular file", { key: "workbench.home-backup.error.unreadable" });
  let manifest: HomeSnapshotManifest;
  try { manifest = JSON.parse(readFileSync(file, "utf8")) as HomeSnapshotManifest; }
  catch { throw homeRestoreErrors.invalid("Snapshot manifest unreadable", { key: "workbench.home-backup.error.unreadable" }); }
  if (manifest?.kind !== KIND || typeof manifest.created_at !== "string" || !Number.isFinite(Date.parse(manifest.created_at))
    || !Array.isArray(manifest.entries))
    throw homeRestoreErrors.invalid("Invalid Home snapshot manifest", { key: "workbench.home-backup.error.unreadable" });
  if (manifest.home_directory !== home) throw homeRestoreErrors.invalid("Snapshot belongs to a different Home", { key: "workbench.home-backup.error.wrong-folder" });
  if (manifest.space_id !== spaceId(home)) throw homeRestoreErrors.invalid("Snapshot belongs to another account space", { key: "workbench.home-backup.error.wrong-account" });
  const seen = new Map<string, HomeSnapshotEntry["kind"]>();
  for (const entry of manifest.entries) {
    const entryPath = entry?.path;
    if (typeof entryPath !== "string" || !entryPath || entryPath.startsWith("/") || entryPath.includes("\\") || entryPath.includes("\0")
      || entryPath.split("/").some(part => !part || part === "." || part === "..") || seen.has(fold(entryPath))
      || (entry.kind !== "file" && entry.kind !== "directory") || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || (entry.kind === "file" && (!Number.isSafeInteger(entry.size) || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(entry.sha256)))
      || (entryPath.includes("/") && seen.get(fold(entryPath.slice(0, entryPath.lastIndexOf("/")))) !== "directory"))
      throw homeRestoreErrors.invalid("Invalid snapshot entry path", { key: "workbench.home-backup.error.invalid-path", args: { path: String(entryPath) } });
    if (!kept(entryPath) || !carried(entryPath)) throw homeRestoreErrors.invalid("Snapshot contains an excluded entry", { key: "workbench.home-backup.error.excluded-entry", args: { path: entryPath } });
    seen.set(fold(entryPath), entry.kind);
  }
  return manifest;
}

function assertPartitions(data: string, entries: readonly HomeSnapshotEntry[], refuse: typeof homeRestoreErrors.invalid, requireCatalog = false): void {
  const retiredPersonal = "personal-space";
  for (const prefix of snapshotRoots(entries)) {
    const rels = entries.map(entry => entry.path).filter(p => p.startsWith(prefix) && p !== prefix.slice(0, -1)).map(p => p.slice(prefix.length));
    const forged = rels.find(p => fold(p) === retiredPersonal || fold(p).startsWith(retiredPersonal + "/"));
    if (forged !== undefined) throw refuse("Unexpected personal space directory", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + forged } });
    const byPartition = (test: (p: string) => boolean) => rels.filter(test).map(p => [fold(partitionOfRelativePath(p)!), p] as const);
    const mains = new Map(byPartition(partitionMain)), libraries = byPartition(partitionLibrary);
    const personal = fold(PERSONAL_SPACE_PROJECT_ID), hasCatalog = rels.some(p => fold(p) === `${PROJECTS_DIRECTORY}/catalog.db`);
    if (hasCatalog || mains.has(personal) || libraries.some(([id]) => id === personal) || (requireCatalog && (mains.size > 0 || libraries.length > 0))) {
      let listed: { all: Set<string>; live: Set<string> };
      try {
        if (!hasCatalog) throw new Error("no catalog");
        const rows = readSqliteStore(join(data, prefix, PROJECTS_DIRECTORY, "catalog.db"), listCatalogPartitions);
        listed = { all: new Set(rows.map(row => fold(row.project_id))), live: new Set(rows.filter(row => !row.recycled).map(row => fold(row.project_id))) };
      } catch { throw refuse("Snapshot project catalog unreadable", { key: "workbench.home-backup.error.inconsistent", args: { path: `${prefix}${PROJECTS_DIRECTORY}/catalog.db` } }); }
      for (const id of listed.live) if (!mains.has(id)) throw refuse("Catalog partition missing from snapshot", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + id } });
      if (mains.has(personal) && !listed.all.has(personal)) throw refuse("Personal space absent from snapshot catalog", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + mains.get(personal) } });
    }
    for (const [id, p] of mains) {
      let roots: string[];
      try { roots = readSqliteStore(join(data, prefix, p), db => listProjectRoots(db).map(row => fold(row.project_id))); }
      catch { throw refuse("Unreadable partition database", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + p } }); }
      if (roots.length !== 1 || roots[0] !== id) throw refuse("Partition database owner mismatch", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + p } });
    }
    for (const [id, p] of libraries) if (!mains.has(id)) throw refuse("Orphaned partition library", { key: "workbench.home-backup.error.inconsistent", args: { path: prefix + p } });
  }
}

function assertSealedContent(home: string, dataRoot: string, entries: readonly HomeSnapshotEntry[]): void {
  for (const prefix of snapshotRoots(entries)) {
    const data = join(dataRoot, prefix), target = join(home, prefix);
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

function moveAside(home: string, originals: string, itemPath: string): void {
  const from = join(home, itemPath), to = join(originals, itemPath), source = lstatSync(from, { throwIfNoEntry: false });
  if (!source) return;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  const target = lstatSync(to, { throwIfNoEntry: false });
  if (target?.isDirectory() && !target.isSymbolicLink() && source.isDirectory() && !source.isSymbolicLink()) {
    for (const name of readdirSync(from)) moveAside(home, originals, itemPath + "/" + name);
    rmdirSync(from);
    return;
  }
  renameSync(from, to);
}

function swapIntoHome(home: string, stage: string, originals: string, manifest: HomeSnapshotManifest): void {
  const units: { path: string; incoming: boolean }[] = [];
  const visit = (dirPath: string) => {
    const names = new Map<string, string>();
    for (const root of [stage, home]) {
      const at = dirPath ? join(root, dirPath) : root;
      if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(at)) if (!names.has(fold(name))) names.set(fold(name), name);
    }
    for (const name of [...names.values()].sort()) {
      const item = dirPath ? dirPath + "/" + name : name;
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
    for (const { path: unitPath, incoming } of units) {
      const current = join(home, unitPath), saved = join(originals, unitPath), next = join(stage, unitPath);
      if (lstatSync(current, { throwIfNoEntry: false })) {
        moveAside(home, originals, unitPath);
        undo.push(() => renameSync(saved, current));
      }
      if (incoming) {
        renameSync(next, current);
        undo.push(() => renameSync(current, next));
      }
    }
    for (const entry of manifest.entries) {
      if (entry.kind !== "directory" || !holdsPreserved(entry.path)) continue;
      const dir = join(home, entry.path), prior = lstatSync(dir, { throwIfNoEntry: false });
      if (!prior?.isDirectory()) continue;
      chmodSync(dir, entry.mode & 0o700);
      undo.push(() => chmodSync(dir, prior.mode & 0o777));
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
    if (!options.source.trim() || !lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) {
      throw homeRestoreErrors.invalid("Restore source is not a directory", { key: "workbench.home-backup.error.snapshot-directory" });
    }
    const real = realpathSync(source), manifest = readManifest(home, real), held = spaces;
    const control = () => { options.signal?.throwIfAborted(); assertStorageOwner(root, owner); held.assert(); };
    // Stage inside lock-owned `agent-runtime/` (0700, same filesystem) so a refused archive never mutates Home's root directory or mtime.
    for (const name of homeRestoreLeftovers(root)) if (isPrefixedUuid(name, STAGE)) rmSync(join(root, name), { recursive: true, force: true });
    const operation = randomUUID(), stage = join(root, STAGE + operation), originals = join(home, ORIGINALS + operation);
    try {
      stageSnapshot(real, manifest, stage, control);
      control();
      assertPartitions(stage, manifest.entries, homeRestoreErrors.invalid, true);
      assertSealedContent(home, stage, manifest.entries);
      control();
      for (const name of homeRestoreLeftovers(home)) if (isPrefixedUuid(name, STAGE)) rmSync(join(home, name), { recursive: true, force: true });
      swapIntoHome(home, stage, originals, manifest);
    } finally { rmSync(stage, { recursive: true, force: true }); }
    try { homeRestored(home); } catch (error) { hostLog.warn("home", "restore_overview_mark_failed", error); }
    return { status: "restored", home_directory: home, originals_directory: originals, originals_bytes: await bytesIn(originals) };
  } finally {
    releaseHeldHomeSqlite(home);
    spaces?.release();
    owner.release();
  }
}

export async function listRestoredOriginals(options: { readonly homeDirectory?: string } = {}): Promise<HomeRestoreOriginals[]> {
  const home = existingHome(options.homeDirectory);
  const names = readdirSync(home).filter(name => isPrefixedUuid(name, ORIGINALS) && lstatSync(join(home, name)).isDirectory()).sort();
  return Promise.all(names.map(async name => ({ name, path: join(home, name), bytes: await bytesIn(join(home, name)) })));
}

export async function removeRestoredOriginals(options: { readonly homeDirectory?: string; readonly name: string }): Promise<HomeRestoreOriginals> {
  const home = existingHome(options.homeDirectory);
  const found = (await listRestoredOriginals({ homeDirectory: home })).find(item => item.name === options.name);
  if (!found) throw homeRestoreErrors.invalid("Restore originals not found", { key: "workbench.home-backup.error.originals-missing", args: { name: options.name } });
  await rm(found.path, { recursive: true, force: true });
  return found;
}

const SNAPSHOT_ALLOWED_FIELDS = ["operation", "home_id", "destination"];

/**
 * S-07 online Home maintenance (an online SQLite backup while the resident Host holds `storage-owner`): the gateway's `home.snapshot`.
 * Reached only after the resident service's loopback/Origin/control-token/idempotency gate (S-02, S-03, S-21). The body is read
 * (`readBody`) only once the caller has passed this operation's own checks.
 */
export async function serveHomeSnapshot(
  request: IncomingMessage,
  response: ServerResponse,
  readBody: () => Promise<Record<string, unknown>>,
  home: string,
  host: object | null,
): Promise<void> {
  // S-07 defense-in-depth: maintenance gateway accepts only local CLI/Host control-token callers, never browser page sessions.
  if (
    request.headers["x-molis-work-page-session"] !== undefined
    || request.headers["sec-fetch-site"] !== undefined
    || typeof request.headers["x-molis-work-control-token"] !== "string"
    || !request.headers["x-molis-work-control-token"]
  ) {
    sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Maintenance requires local control authority", { text_key: "common.error.forbidden" }));
    return;
  }
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Maintenance connection closed", { text_key: "common.error.cancelled" }));
  try {
    const body = await readBody();
    if (
      Object.keys(body).some(key => !SNAPSHOT_ALLOWED_FIELDS.includes(key))
      || typeof body.home_id !== "string"
      || typeof body.destination !== "string"
      || !body.destination.trim()
      || !path.isAbsolute(body.destination)
    ) {
      throw new ActionError("actions.input_invalid", "Invalid Home maintenance request", { text_key: "common.error.invalid" });
    }
    if (body.home_id !== actionGatewayHomeId(home)) {
      throw new ActionError("actions.home_mismatch", "Maintenance request belongs to another Home", { text_key: "common.error.forbidden" });
    }
    const result = host
      ? await createOnlineHomeSnapshot(host, {
        homeDirectory: home,
        destination: body.destination,
        signal: disconnected.signal,
      })
      : await createHomeSnapshot({
        homeDirectory: home,
        destination: body.destination,
        signal: disconnected.signal,
      });
    if (!response.destroyed) sendLocalGatewayJson(response, 200, { result });
    else if (!response.writableEnded) {
      response.statusCode = 200;
      response.end();
    }
  } catch (error) {
    const refused = actionErrorResponse(error);
    if (!response.destroyed) sendLocalGatewayJson(response, refused.status, refused.body);
  } finally {
    disconnected.dispose();
  }
}

/**
 * Forwards `molis-work home snapshot` to the verified resident Host when this Home has an active HTTP listener.
 * Returns `null` ONLY when no resident HTTP listener answers for this Home (caller then runs offline under `storage-owner`).
 * Never falls back to direct offline disk access after a resident Host refuses or disconnects (`S-07`).
 */
export async function requestResidentHomeSnapshot(options: {
  readonly homeDirectory?: string;
  readonly destination: string;
  readonly signal?: AbortSignal;
}): Promise<HomeSnapshotResult | null> {
  assertAbsoluteDestination(options.destination);
  const home = resolveConfiguredHome(options.homeDirectory);
  const explicitUrl = process.env[RESIDENT_HOST_URL_ENV]?.trim();
  const ownEndpoint = explicitUrl ? null : readHostEndpoint(home);
  const root = installationDataRoot(home);
  const installationRoot = !explicitUrl && !ownEndpoint && root !== home ? root : null;
  const endpoint = ownEndpoint ?? (installationRoot ? readHostEndpoint(installationRoot) : null);
  const address = explicitUrl || (endpoint ? loopbackOrigin(endpoint.port) : null);
  if (!address) return null;
  const origin = residentHostOrigin(address);
  const probeSignal = options.signal ?? new AbortController().signal;
  let health: Awaited<ReturnType<typeof probeMcpResident>>;
  try {
    health = await probeMcpResident(home, origin, probeSignal);
  } catch (error) {
    // A personal space or team replica may be inactive while the genuine
    // installation Host answers on `<root>/run/endpoint.json` using `<root>`'s token. Only if `<root>`
    // itself passes HMAC verification as steady `ready` (no space transition/retirement in flight) may
    // we treat this space as unmounted and proceed offline under `storage-owner`.
    if (installationRoot && error instanceof ActionError && error.code === "actions.transport_invalid") {
      const rootHealth = await probeMcpResidentReport(installationRoot, origin, probeSignal).catch(() => null);
      if (rootHealth?.status === "ready") {
        if (rootHealth.spaceTransitioning) {
          throw new ActionError("actions.service_unavailable", "Account space is switching or not ready", { text_key: "common.error.account-not-ready" });
        }
        return null;
      }
      if (rootHealth?.status === "starting" || rootHealth?.status === "pending") {
        throw new ActionError("actions.service_unavailable", "Resident Home service not ready", { text_key: "common.error.unavailable" });
      }
    }
    throw error;
  }
  if (health === "absent") return null;
  if (health !== "ready") {
    throw new ActionError("actions.service_unavailable", "Resident Home service not ready", { text_key: "common.error.unavailable" });
  }
  const homeId = actionGatewayHomeId(home);
  const answer = await postToResidentHost({
    origin,
    homeDirectory: home,
    homeId,
    path: ACTION_GATEWAY_PATH,
    body: { operation: "home.snapshot", home_id: homeId, destination: path.resolve(options.destination) },
    uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.home-snapshot-interrupted" : "workbench.cli.home-snapshot-incomplete"),
    signal: options.signal,
  });
  if (!answer) {
    throw new ActionError("actions.service_unavailable", "Resident service unreachable before snapshot dispatch", { text_key: "workbench.home-backup.error.not-sent" });
  }
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  const result = answer.body.result as Partial<HomeSnapshotResult> | undefined;
  if (
    !result || result.status !== "created"
    || typeof result.home_directory !== "string"
    || typeof result.snapshot_directory !== "string"
    || typeof result.files !== "number"
    || typeof result.databases !== "number"
  ) {
    throw new ActionError("actions.delivery_unknown", "Incomplete online snapshot receipt", { text_key: "workbench.home-backup.error.check-destination" });
  }
  return result as HomeSnapshotResult;
}

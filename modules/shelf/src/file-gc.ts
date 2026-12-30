import { errorCode } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import path from "node:path";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import { pathsInUse, type CatalogFile } from "./catalog-shape.js";
import { removeShelfTree, safeShelfChild } from "./copy-tree.js";
import { shelfErrors } from "./errors.js";
import { readShelfPortableFiles } from "./sync-data.js";

const SHELF_GC_MAX_REMOVALS = 20;
const SHELF_GC_MAX_VISITED = 5000;
const SHELF_GC_MAX_DEPTH = 100;

const ITEM_DIR_RE = /^item_[a-z0-9]+_[a-f0-9]{8}$/;
const VERSION_DIGEST_RE = /^[a-f0-9]{64}$/;
const SYNC_STAGING_GRACE_MS = 86_400_000;

export interface ShelfGarbageCollectionResult {
  readonly removed: number;
  readonly visited: number;
  readonly done: boolean;
}

interface ShelfGcFrame { relative: string; after: string | null }
type ListingCursor<E extends { name: string }> = { entries: readonly E[]; index: number };

/** How long the version an AI's edit replaced stays for the person to put back. */
const PREVIOUS_KEPT_MS = 30 * 86_400_000;

/** What the shelf still reads: each row's current copy and the displaced ones it keeps, and what a run under way started from. */
function pathsToKeep(catalog: CatalogFile, root: string): string[] {
  const back = ({ previous }: CatalogFile["items"][number]) => previous && Date.now() - Date.parse(previous.at) < PREVIOUS_KEPT_MS ? [previous.relative_path] : [];
  return [...catalog.items.flatMap(item => [item.relative_path, ...(item.retained_paths ?? []), ...back(item)]), ...pathsInUse(root)].filter(Boolean);
}

function isUnsafeOwnerFileError(error: unknown): boolean {
  return errorCode(error) === "host.owner_file_unsafe";
}

/** Node's own file-system failure (`EPERM`, `EBUSY`), as opposed to a refusal of the Host's or of Shelf's. */
function isFileSystemError(error: unknown): boolean {
  return error instanceof Error && typeof (error as NodeJS.ErrnoException).syscall === "string";
}

function openListing<E extends { name: string }>(
  opened: Map<string, ListingCursor<E>>,
  frame: ShelfGcFrame,
  list: () => readonly E[] | null,
): ListingCursor<E> | null {
  const cached = opened.get(frame.relative);
  if (cached) return cached;
  const entries = list();
  if (!entries) return null;
  const start = entries.findIndex((entry) => frame.after === null || entry.name > frame.after);
  const listing = { entries, index: start < 0 ? entries.length : start };
  opened.set(frame.relative, listing);
  return listing;
}

/**
 * Until batch 119-3 each run left copies of its materials under `jobs/<job_id>/`. Nothing reads or deletes them with their material any
 * more, so a start empties that folder (user decision, 2026-12-21). What the disk will not give up (a link, a locked file) stays and is tried
 * again at the next start; the shelf opens all the same. Lost authority still stops it.
 */
export function clearFormerJobFolders(writer: PluginOwnerFilesWriter): void {
  const leaving = (run: () => void) => {
    try { run(); }
    catch (error) { if (!isUnsafeOwnerFileError(error) && !isFileSystemError(error)) throw error; }
  };
  leaving(() => { for (const { name } of writer.list("jobs")) leaving(() => { removeShelfTree(writer, `jobs/${name}`); }); });
}

/** Checked CAS must verify reused old staging files after taking the same mutex as collection. */
export function verifyShelfFileCommit(files: NonNullable<SyncDocumentStorage["files"]>, next: CatalogFile, previous: CatalogFile | null): void {
  const old = new Map(previous?.items.map((item) => [item.item_id, item]) ?? []);
  for (const item of next.items) {
    const before = old.get(item.item_id);
    if (!before || before.relative_path !== item.relative_path || before.copy_hash !== item.copy_hash) {
      readShelfPortableFiles(files, item.relative_path, item);
    }
  }
}

/**
 * Bounded local-mode collector executed inside an exclusive `PluginOwnerFilesWriter` lock.
 * Reclaims orphaned `files/<item_id>` directories and obsolete older versions inside retained items, without touching unknown folders,
 * symlinks or a copy a run is reading.
 */
export function createLocalShelfCollector(
  root: string,
): (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile) => ShelfGarbageCollectionResult {
  let frames: ShelfGcFrame[] = [];

  const allowUnsafe = <T>(run: () => T, fallback: T): T => {
    try { return run(); }
    catch (error) {
      if (isUnsafeOwnerFileError(error)) return fallback;
      throw error;
    }
  };

  return (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile): ShelfGarbageCollectionResult => {
    const catalog = read(writer), items = new Set(catalog.items.map(item => item.item_id));
    const keep = new Map<string, string[]>();
    for (const relative of pathsToKeep(catalog, root)) {
      const itemId = relative.split("/")[1]!, paths = keep.get(itemId);
      if (paths) paths.push(relative); else keep.set(itemId, [relative]);
    }
    if (!frames.length) frames = [{ relative: "", after: null }];

    let removed = 0, visited = 0;
    const opened = new Map<string, ListingCursor<{ name: string; kind: "file" | "directory" }>>();

    while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
      const frame = frames[frames.length - 1]!;
      const current = frame.relative ? `files/${frame.relative}` : "files";
      const stat = allowUnsafe(() => writer.stat(current), null);
      if (!stat || stat.kind !== "directory") { frames.pop(); continue; }
      const listing = openListing(opened, frame, () => allowUnsafe(() => writer.list(current), null));
      if (!listing || listing.index >= listing.entries.length) { frames.pop(); continue; }

      while (listing.index < listing.entries.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
        const entry = listing.entries[listing.index++]!;
        frame.after = entry.name;
        visited += 1;

        // `files/` top level: only Shelf-owned `item_*` entries are inspected or reclaimed.
        if (!frame.relative) {
          if (!ITEM_DIR_RE.test(entry.name)) continue;
          if (!items.has(entry.name)) {
            if (allowUnsafe(() => removeShelfTree(writer, safeShelfChild(entry.name)), false)) removed += 1;
            continue;
          }
          if (entry.kind === "directory" && frames.length < SHELF_GC_MAX_DEPTH) {
            frames.push({ relative: entry.name, after: null });
            break;
          }
          continue;
        }
        // Inside a retained `files/<item_id>/...` directory: keep the active path and displaced edits (and its ancestors/folder children).
        const itemId = frame.relative.split("/")[0]!, keepPaths = keep.get(itemId) ?? [];
        if (!items.has(itemId)) { frames.pop(); break; }
        const candidate = `${current}/${entry.name}`;
        if (keepPaths.some(keepPath => candidate === keepPath || candidate.startsWith(`${keepPath}/`))) continue;
        if (keepPaths.some(keepPath => keepPath.startsWith(`${candidate}/`))) {
          if (entry.kind === "directory" && frames.length < SHELF_GC_MAX_DEPTH) {
            frames.push({ relative: `${frame.relative}/${entry.name}`, after: null });
            break;
          }
          continue;
        }
        if (allowUnsafe(() => removeShelfTree(writer, candidate), false)) removed += 1;
      }
    }

    return { removed, visited, done: frames.length === 0 };
  };
}

/** Keep current owner paths under a shared file-CAS mutex. Never traverse links or sweep arbitrary Home directories. */
export function createShelfFileCollector(
  files: NonNullable<SyncDocumentStorage["files"]>,
  storage: SyncDocumentStorage,
  read: () => CatalogFile,
  authorize: () => void,
  root: string,
): () => number {
  // Ephemeral traversal position only. Restart safely scans again; no open directory handles or business changes.
  let frames: ShelfGcFrame[] = [];
  const tryRemoveOldFile = (filename: string): boolean => {
    try {
      const stat = files.stat(filename);
      if (!stat || stat.kind !== "file" || stat.modifiedAt > Date.now() - SYNC_STAGING_GRACE_MS) return false;
      authorize();
      files.removeFile(filename);
      return true;
    } catch {
      /* Failed candidates stay intact and are considered again after traversal wraps. */
      return false;
    }
  };
  return () => {
    if (!storage.withReadLock || !storage.compareAndSetChecked) return 0;
    try {
      return storage.withReadLock(() => {
        authorize();
        const keep = pathsToKeep(read(), root).map(name => path.normalize(name));
        let removed = 0, visited = 0;

        const safeDirectory = (relative: string) => {
          let current = "files";
          for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
            if (part) current = path.join(current, part);
            const stat = files.stat(current);
            if (!stat || stat.kind !== "directory") return false;
          }
          return true;
        };

        if (!frames.length) frames = [{ relative: "", after: null }];
        const opened = new Map<string, ListingCursor<{ name: string; kind: string }>>();

        while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
          authorize();
          const frame = frames[frames.length - 1]!;
          if (!safeDirectory(frame.relative)) { frames.pop(); continue; }
          const current = path.join("files", frame.relative);
          const listing = openListing(opened, frame, () => files.list(current));
          // The cursor advances for retained, unknown and linked entries too, so none can starve later candidates.
          if (!listing || listing.index >= listing.entries.length) { frames.pop(); continue; }

          while (listing.index < listing.entries.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
            const entry = listing.entries[listing.index++]!;
            authorize();
            frame.after = entry.name;
            visited += 1;
            const filename = path.join(current, entry.name);
            if (entry.kind === "unsafe") continue;

            if (keep.some((retained) => retained === filename || filename.startsWith(retained + path.sep))) continue;
            if (entry.kind === "directory") {
              if (frames.length < SHELF_GC_MAX_DEPTH) frames.push({ relative: path.relative("files", filename), after: null });
              break;
            }
            const relative = path.relative("files", filename).split(path.sep);
            if (!ITEM_DIR_RE.test(relative[0] ?? "") || (relative[1] === "versions" && !VERSION_DIGEST_RE.test(relative[2] ?? ""))) continue;
            if (tryRemoveOldFile(filename)) removed += 1;
          }
        }
        authorize();
        return removed;
      });
    } catch {
      frames = [];
      authorize();
      throw shelfErrors.sync_unavailable("Shelf staging cleanup unavailable", { key: "common.error.unavailable" });
    }
  };
}

import path from "node:path";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import { isStaleJob, type CatalogFile } from "./catalog-shape.js";
import { removeShelfTree, safeShelfChild } from "./copy-tree.js";
import { shelfErrors } from "./errors.js";
import { readShelfPortableFiles } from "./sync-data.js";

const SHELF_GC_MAX_REMOVALS = 20;
const SHELF_GC_MAX_VISITED = 5000;
const SHELF_GC_MAX_DEPTH = 100;

const ITEM_DIR_RE = /^item_[a-z0-9]+_[a-f0-9]{8}$/;
const JOB_DIR_RE = /^job_[a-z0-9]+_[a-f0-9]{8}$/;
const VERSION_DIGEST_RE = /^[a-f0-9]{64}$/;
const SYNC_STAGING_GRACE_MS = 86_400_000;

export interface ShelfGarbageCollectionResult {
  readonly removed: number;
  readonly visited: number;
  readonly done: boolean;
}

type ShelfGcDirectory = "files" | "jobs";
interface ShelfGcFrame { directory: ShelfGcDirectory; relative: string; after: string | null }
type ListingCursor<E extends { name: string }> = { entries: readonly E[]; index: number };

interface CatalogGcIndex {
  readonly itemsById: Map<string, CatalogFile["items"][number]>;
  readonly jobsById: Map<string, CatalogFile["jobs"][number]>;
  readonly jobIdsReferencedByItems: Set<string>;
}

function indexCatalogForGc(catalog: CatalogFile): CatalogGcIndex {
  const itemsById = new Map<string, CatalogFile["items"][number]>();
  const jobIdsReferencedByItems = new Set<string>();
  for (const item of catalog.items) {
    itemsById.set(item.item_id, item);
    if (item.job_id) jobIdsReferencedByItems.add(item.job_id);
  }
  const jobsById = new Map<string, CatalogFile["jobs"][number]>();
  for (const job of catalog.jobs) jobsById.set(job.job_id, job);
  return { itemsById, jobsById, jobIdsReferencedByItems };
}

/**
 * A `jobs/<job_id>` directory is reclaimable when the job is absent from the catalog, cancelled,
 * a stale in-process running row (crashed or withdrawn under C-09), or references any deleted material/result.
 */
function isOrphanShelfJob(index: CatalogGcIndex, jobId: string, root?: string): boolean {
  const job = index.jobsById.get(jobId);
  if (!job || job.status === "cancelled") return true;
  if (job.status === "running") return Boolean(root && isStaleJob(job, root));
  const sourceIds = job.item_ids.length ? job.item_ids : job.item_id ? [job.item_id] : [];
  return sourceIds.some((id) => !index.itemsById.has(id))
    || Boolean(job.result_item_id && !index.itemsById.has(job.result_item_id))
    || (job.status === "failed" && !index.jobIdsReferencedByItems.has(job.job_id));
}

function isUnsafeOwnerFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: unknown }).code === "host.owner_file_unsafe";
}

function initialFrames(directories: readonly ShelfGcDirectory[]): ShelfGcFrame[] {
  return [...directories].reverse().map((directory) => ({ directory, relative: "", after: null }));
}

function openListing<E extends { name: string }>(
  opened: Map<string, ListingCursor<E>>,
  frame: ShelfGcFrame,
  list: () => readonly E[] | null,
): ListingCursor<E> | null {
  const key = `${frame.directory}\0${frame.relative}`;
  const cached = opened.get(key);
  if (cached) return cached;
  const entries = list();
  if (!entries) return null;
  const start = entries.findIndex((entry) => frame.after === null || entry.name > frame.after);
  const listing = { entries, index: start < 0 ? entries.length : start };
  opened.set(key, listing);
  return listing;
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
 * Reclaims orphaned `files/<item_id>` directories, obsolete older versions inside retained items,
 * and orphaned/cancelled/stale `jobs/<job_id>` directories without touching unknown folders or symlinks.
 */
export function createLocalShelfCollector(
  root: string,
  options: { readonly directories?: readonly ShelfGcDirectory[] } = {},
): (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile) => ShelfGarbageCollectionResult {
  const directories: readonly ShelfGcDirectory[] = options.directories ?? ["files", "jobs"];
  let frames: ShelfGcFrame[] = [];

  const allowUnsafe = <T>(run: () => T, fallback: T): T => {
    try { return run(); }
    catch (error) {
      if (isUnsafeOwnerFileError(error)) return fallback;
      throw error;
    }
  };

  return (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile): ShelfGarbageCollectionResult => {
    if (!directories.length) return { removed: 0, visited: 0, done: true };
    const index = indexCatalogForGc(read(writer));
    if (!frames.length) frames = initialFrames(directories);

    let removed = 0, visited = 0;
    const opened = new Map<string, ListingCursor<{ name: string; kind: "file" | "directory" }>>();

    while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
      const frame = frames[frames.length - 1]!;
      const current = frame.relative ? `${frame.directory}/${frame.relative}` : frame.directory;
      const stat = allowUnsafe(() => writer.stat(current), null);
      if (!stat || stat.kind !== "directory") { frames.pop(); continue; }
      const listing = openListing(opened, frame, () => allowUnsafe(() => writer.list(current), null));
      if (!listing || listing.index >= listing.entries.length) { frames.pop(); continue; }

      while (listing.index < listing.entries.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
        const entry = listing.entries[listing.index++]!;
        frame.after = entry.name;
        visited += 1;

        if (frame.directory === "jobs") {
          if (entry.kind !== "directory" || (!JOB_DIR_RE.test(entry.name) && !index.jobsById.has(entry.name)) || !isOrphanShelfJob(index, entry.name, root)) continue;
          if (allowUnsafe(() => removeShelfTree(writer, safeShelfChild("jobs", entry.name)), false)) removed += 1;
          continue;
        }
        // `files/` top level: only Shelf-owned `item_*` entries are inspected or reclaimed.
        if (!frame.relative) {
          if (!ITEM_DIR_RE.test(entry.name)) continue;
          if (!index.itemsById.has(entry.name)) {
            if (allowUnsafe(() => removeShelfTree(writer, safeShelfChild("files", entry.name)), false)) removed += 1;
            continue;
          }
          if (entry.kind === "directory" && frames.length < SHELF_GC_MAX_DEPTH) {
            frames.push({ directory: "files", relative: entry.name, after: null });
            break;
          }
          continue;
        }
        // Inside a retained `files/<item_id>/...` directory: keep the active path and displaced edits (and its ancestors/folder children).
        const item = index.itemsById.get(frame.relative.split("/")[0]!);
        if (!item) { frames.pop(); break; }
        const keepPaths = [item.relative_path, ...(item.retained_paths ?? [])].filter(Boolean);
        const candidate = `${current}/${entry.name}`;
        if (keepPaths.length) {
          if (keepPaths.some(keepPath => candidate === keepPath || candidate.startsWith(`${keepPath}/`))) continue;
          if (keepPaths.some(keepPath => keepPath.startsWith(`${candidate}/`))) {
            if (entry.kind === "directory" && frames.length < SHELF_GC_MAX_DEPTH) {
              frames.push({ directory: "files", relative: `${frame.relative}/${entry.name}`, after: null });
              break;
            }
            continue;
          }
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
  root?: string,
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
        const catalog = read();
        const index = indexCatalogForGc(catalog);
        const keep = catalog.items.flatMap(item => [item.relative_path, ...(item.retained_paths ?? [])]).filter(Boolean).map(name => path.normalize(name));
        let removed = 0, visited = 0;

        const safeDirectory = (directory: ShelfGcDirectory, relative: string) => {
          let current: string = directory;
          for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
            if (part) current = path.join(current, part);
            const stat = files.stat(current);
            if (!stat || stat.kind !== "directory") return false;
          }
          return true;
        };

        if (!frames.length) frames = initialFrames(["files", "jobs"]);
        const opened = new Map<string, ListingCursor<{ name: string; kind: string }>>();

        while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
          authorize();
          const frame = frames[frames.length - 1]!;
          if (!safeDirectory(frame.directory, frame.relative)) { frames.pop(); continue; }
          const current = path.join(frame.directory, frame.relative);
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

            if (frame.directory === "files") {
              if (keep.some((retained) => retained === filename || filename.startsWith(retained + path.sep))) continue;
              if (entry.kind === "directory") {
                if (frames.length < SHELF_GC_MAX_DEPTH) frames.push({ directory: "files", relative: path.relative("files", filename), after: null });
                break;
              }
              const relative = path.relative("files", filename).split(path.sep);
              if (!ITEM_DIR_RE.test(relative[0] ?? "") || (relative[1] === "versions" && !VERSION_DIGEST_RE.test(relative[2] ?? ""))) continue;
              if (tryRemoveOldFile(filename)) removed += 1;
              continue;
            }
            // `jobs/`: only traverse Shelf-owned orphaned job directories; keep active/referenced jobs and unknown paths intact.
            const jobId = path.relative("jobs", filename).split(path.sep)[0] ?? "";
            if ((!JOB_DIR_RE.test(jobId) && !index.jobsById.has(jobId)) || !isOrphanShelfJob(index, jobId, root)) continue;
            if (entry.kind === "directory") {
              if (frames.length < SHELF_GC_MAX_DEPTH) frames.push({ directory: "jobs", relative: path.relative("jobs", filename), after: null });
              break;
            }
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

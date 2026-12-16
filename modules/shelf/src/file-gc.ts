import path from "node:path";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import type { CatalogFile } from "./catalog-shape.js";
import { removeShelfTree, safeShelfChild } from "./copy-tree.js";
import { shelfErrors } from "./errors.js";
import { isStaleJob } from "./job-registry.js";
import { readShelfPortableFiles } from "./sync-files.js";

export const SHELF_GC_MAX_REMOVALS = 20;
export const SHELF_GC_MAX_VISITED = 5000;
export const SHELF_GC_MAX_DEPTH = 100;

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

interface ShelfGcFrame {
  directory: ShelfGcDirectory;
  relative: string;
  after: string | null;
}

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
  if (!job) return true;
  if (job.status === "cancelled") return true;
  if (job.status === "running") return Boolean(root && isStaleJob(job, root));
  const sourceIds = job.item_ids.length ? job.item_ids : job.item_id ? [job.item_id] : [];
  if (sourceIds.some((id) => !index.itemsById.has(id))) return true;
  if (job.result_item_id && !index.itemsById.has(job.result_item_id)) return true;
  if (job.status === "failed" && !index.jobIdsReferencedByItems.has(job.job_id)) return true;
  return false;
}

function isUnsafeOwnerFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: unknown }).code === "host.owner_file_unsafe";
}

function initialFrames(directories: readonly ShelfGcDirectory[]): ShelfGcFrame[] {
  return [...directories].reverse().map((directory) => ({ directory, relative: "", after: null }));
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

  const safeStat = (writer: PluginOwnerFilesWriter, relative: string) => {
    try {
      return writer.stat(relative);
    } catch (error) {
      if (isUnsafeOwnerFileError(error)) return null;
      throw error;
    }
  };

  const safeList = (writer: PluginOwnerFilesWriter, relative: string) => {
    try {
      return writer.list(relative);
    } catch (error) {
      if (isUnsafeOwnerFileError(error)) return null;
      throw error;
    }
  };

  const tryRemoveTree = (writer: PluginOwnerFilesWriter, target: string): boolean => {
    try {
      return removeShelfTree(writer, target);
    } catch (error) {
      if (isUnsafeOwnerFileError(error)) return false;
      throw error;
    }
  };

  return (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile): ShelfGarbageCollectionResult => {
    if (!directories.length) return { removed: 0, visited: 0, done: true };
    const catalog = read(writer);
    const index = indexCatalogForGc(catalog);
    if (!frames.length) frames = initialFrames(directories);

    let removed = 0;
    let visited = 0;
    const opened = new Map<string, { entries: readonly { name: string; kind: "file" | "directory" }[]; index: number }>();

    while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
      const frame = frames[frames.length - 1]!;
      const current = frame.relative ? `${frame.directory}/${frame.relative}` : frame.directory;
      const stat = safeStat(writer, current);
      if (!stat || stat.kind !== "directory") {
        frames.pop();
        continue;
      }

      const key = `${frame.directory}\0${frame.relative}`;
      let listing = opened.get(key);
      if (!listing) {
        const entries = safeList(writer, current);
        if (!entries) {
          frames.pop();
          continue;
        }
        const start = entries.findIndex((entry) => frame.after === null || entry.name > frame.after);
        listing = { entries, index: start < 0 ? entries.length : start };
        opened.set(key, listing);
      }

      if (listing.index >= listing.entries.length) {
        frames.pop();
        continue;
      }

      while (listing.index < listing.entries.length) {
        if (removed >= SHELF_GC_MAX_REMOVALS || visited >= SHELF_GC_MAX_VISITED) break;
        const entry = listing.entries[listing.index++]!;
        frame.after = entry.name;
        visited += 1;

        if (frame.directory === "jobs") {
          if (entry.kind !== "directory") continue;
          if (!JOB_DIR_RE.test(entry.name) && !index.jobsById.has(entry.name)) continue;
          if (!isOrphanShelfJob(index, entry.name, root)) continue;
          if (tryRemoveTree(writer, safeShelfChild("jobs", entry.name))) removed += 1;
          continue;
        }

        // `files/` top level: only Shelf-owned `item_*` entries are inspected or reclaimed.
        if (!frame.relative) {
          if (!ITEM_DIR_RE.test(entry.name)) continue;
          const item = index.itemsById.get(entry.name);
          if (!item) {
            if (tryRemoveTree(writer, safeShelfChild("files", entry.name))) removed += 1;
            continue;
          }
          if (entry.kind === "directory" && frames.length < SHELF_GC_MAX_DEPTH) {
            frames.push({ directory: "files", relative: entry.name, after: null });
            break;
          }
          continue;
        }

        // Inside a retained `files/<item_id>/...` directory: keep the active path and displaced edits (and its ancestors/folder children).
        const itemId = frame.relative.split("/")[0]!;
        const item = index.itemsById.get(itemId);
        if (!item) {
          frames.pop();
          break;
        }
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
        if (tryRemoveTree(writer, candidate)) removed += 1;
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
  return () => {
    if (!storage.withReadLock || !storage.compareAndSetChecked) return 0;
    try {
      return storage.withReadLock(() => {
        authorize();
        const catalog = read();
        const index = indexCatalogForGc(catalog);
        const keep = catalog.items.flatMap(item => [item.relative_path, ...(item.retained_paths ?? [])]).filter(Boolean).map(name => path.normalize(name));
        let removed = 0;
        let visited = 0;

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
        const opened = new Map<string, { entries: readonly { name: string; kind: string }[]; index: number }>();

        while (frames.length && removed < SHELF_GC_MAX_REMOVALS && visited < SHELF_GC_MAX_VISITED) {
          authorize();
          const frame = frames[frames.length - 1]!;
          if (!safeDirectory(frame.directory, frame.relative)) {
            frames.pop();
            continue;
          }
          const current = path.join(frame.directory, frame.relative);
          const key = `${frame.directory}\0${frame.relative}`;
          let listing = opened.get(key);
          if (!listing) {
            const entries = files.list(current);
            listing = { entries, index: entries.findIndex((entry) => frame.after === null || entry.name > frame.after) };
            if (listing.index < 0) listing.index = entries.length;
            opened.set(key, listing);
          }
          // The cursor advances for retained, unknown and linked entries too, so none can starve later candidates.
          if (listing.index >= listing.entries.length) {
            frames.pop();
            continue;
          }
          while (listing.index < listing.entries.length) {
            if (removed >= SHELF_GC_MAX_REMOVALS || visited >= SHELF_GC_MAX_VISITED) break;
            const entry = listing.entries[listing.index++]!;
            authorize();
            frame.after = entry.name;
            visited += 1;
            const filename = path.join(current, entry.name);
            if (entry.kind === "unsafe") continue;

            if (frame.directory === "files") {
              if (keep.some((retained) => retained === filename || filename.startsWith(retained + path.sep))) continue;
              if (entry.kind === "directory") {
                if (frames.length < SHELF_GC_MAX_DEPTH) {
                  frames.push({ directory: "files", relative: path.relative("files", filename), after: null });
                }
                break;
              }
              const relative = path.relative("files", filename).split(path.sep);
              if (!ITEM_DIR_RE.test(relative[0] ?? "") || (relative[1] === "versions" && !VERSION_DIGEST_RE.test(relative[2] ?? ""))) continue;
              try {
                const stat = files.stat(filename);
                if (!stat || stat.kind !== "file" || stat.modifiedAt > Date.now() - SYNC_STAGING_GRACE_MS) continue;
                authorize();
                files.removeFile(filename);
                removed += 1;
              } catch {
                /* Failed candidates stay intact and are considered again after traversal wraps. */
              }
              continue;
            }

            // `jobs/`: only traverse Shelf-owned orphaned job directories; keep active/referenced jobs and unknown paths intact.
            const relative = path.relative("jobs", filename).split(path.sep);
            const jobId = relative[0] ?? "";
            if (!JOB_DIR_RE.test(jobId) && !index.jobsById.has(jobId)) continue;
            if (!isOrphanShelfJob(index, jobId, root)) continue;
            if (entry.kind === "directory") {
              if (frames.length < SHELF_GC_MAX_DEPTH) {
                frames.push({ directory: "jobs", relative: path.relative("jobs", filename), after: null });
              }
              break;
            }
            try {
              const stat = files.stat(filename);
              if (!stat || stat.kind !== "file" || stat.modifiedAt > Date.now() - SYNC_STAGING_GRACE_MS) continue;
              authorize();
              files.removeFile(filename);
              removed += 1;
            } catch {
              /* Failed candidates stay intact and are considered again after traversal wraps. */
            }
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

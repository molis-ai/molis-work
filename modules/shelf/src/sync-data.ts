import path from "node:path";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { createSyncJsonContent, isIsoTimestamp, isRecord, mergeOwnFields, mergeRowExtras, setOwnProperty, splitFields, type SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfArtifactSource, ShelfItemRecord, ShelfJobRecord } from "./contract.js";
import { sha256, shelfFolderDigest } from "./copy-tree.js";
import { SHELF_FOLDER_MAX_ENTRIES } from "./action-schema.js";
import { shelfErrors } from "./errors.js";
import { diskName, validFolderPaths } from "./item-names.js";
import { validMaterialUse, type StoredMaterialUse } from "./material-use.js";

export type ShelfPortableRecord = Omit<ShelfItemRecord, "relative_path" | "artifact_source" | "failure_reason" | "material_use"> & {
  material_use?: readonly StoredMaterialUse[];
  copy_hash: string;
  artifact_source?: Omit<ShelfArtifactSource, "project_path">;
};
export type ShelfPortableJob = Omit<ShelfJobRecord, "runtime" | "isolation" | "execution" | "error">;
export interface ShelfPortableFile { relative: string; digest: string; size: number; data: string | SyncBlobReference }
export interface ShelfPortableItem { record: ShelfPortableRecord; files: ShelfPortableFile[] }
interface ShelfPortableContent { format: 1; spaceId: string; items: ShelfPortableItem[]; jobs: ShelfPortableJob[] }

export const SHELF_PORTABLE_ITEM_FIELDS = [
  "item_id", "group", "kind", "name", "mime", "size_bytes", "origin_hash", "copy_hash", "hidden", "created_at",
  "source_item_id", "source_item_ids", "job_id", "preview_text", "status", "children",
] as const;
/** What a run left on its result; a material, and a result from before, has none. */
export const SHELF_PORTABLE_RUN_FIELDS = ["material_use", "output_truncated"] as const;
export const SHELF_PORTABLE_JOB_FIELDS = [
  "job_id", "recipe", "status", "item_id", "item_ids", "option_id", "result_item_id", "created_at", "finished_at",
] as const;

const CONTENT_FIELDS = ["format", "spaceId", "items", "jobs"] as const;
const ENTRY_FIELDS = ["record", "files"] as const;
const FILE_FIELDS = ["relative", "digest", "size", "data"] as const;
const SOURCE_FIELDS = ["project_id", "reference", "producer_plugin_id", "content_hash"] as const;
const REFERENCE_FIELDS = ["version_uuid"] as const;
export const SHELF_PORTABLE_CHILD_FIELDS = ["relative", "name", "kind", "size_bytes"] as const;

/** What this version keeps on its own device. A copy that carries one of these is refused, not kept as a field of a newer version. */
const LOCAL_CATALOG_FIELDS = ["version", "seeded_sample", "clipboard", "current_clip_id", "settings", "preferences", "replication"];
const LOCAL_ITEM_FIELDS = ["relative_path", "origin_realpath", "retained_paths", "previous", "sensitive", "reference_only", "failure_reason", "origin_project_deleted"];
const LOCAL_JOB_FIELDS = ["runtime", "isolation", "execution", "error"];

const kinds = ["pdf", "image", "text", "markdown", "url", "website", "file", "folder"];
const recipes = ["extract_text", "summarize", "extract_structure", "translate", "to_markdown", "redact", "combine", "shortcut"];
export const isShelfKind = (value: unknown) => typeof value === "string" && kinds.includes(value);
export const isShelfRecipe = (value: unknown) => typeof value === "string" && recipes.includes(value);
const invalid = (): never => { throw shelfErrors.invalid_file("Invalid Shelf sync data", { key: "common.error.invalid" }); };

/** Every field of `keys` must be there and none of `local`; any other field belongs to a newer version and stays where it is (`shelfExtras`). */
function shelfSyncObject(input: unknown, keys: readonly string[], local: readonly string[] = []): Record<string, unknown> {
  if (!isRecord(input) || keys.some(key => !Object.hasOwn(input, key)) || local.some(key => Object.hasOwn(input, key))) return invalid();
  return input;
}

const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const id = (value: unknown): value is string => text(value, 120) && /^[A-Za-z0-9_-]{1,120}$/.test(value);
const nullableId = (value: unknown): boolean => value === null || id(value);
const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 10000 && value.every(id) && new Set(value).size === value.length;
const size = (value: unknown, max = MATERIAL_FILE_MAX_BYTES): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max;
const stamp = (value: unknown): boolean => text(value, 100) && isIsoTimestamp(value);
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function shelfSyncKey(key: string): { kind: "item" | "job"; id: string } {
  let value: unknown;
  try { value = JSON.parse(key); } catch { return invalid(); }
  if (!Array.isArray(value) || value.length !== 2 || !["item", "job"].includes(value[0]) || !id(value[1]) || JSON.stringify(value) !== key) return invalid();
  return { kind: value[0] as "item" | "job", id: value[1] };
}

/** Validate the entire storage path. The 1,000-character limit is for a child's
 * relative path, before the store adds its own item, version and folder prefix. */
function shelfSyncRelative(value: unknown): value is string {
  return typeof value === "string" && !!value && !/[\\\0]/.test(value) && !/^[A-Za-z]:/.test(value)
    && value.split("/").every(part => !!part && part !== "." && part !== "..");
}

/** Only the children recorded at admission belong to the folder. The same check applies on disk and on sync. */
export function validShelfChildren(children: unknown, folder: boolean, bytes: number): boolean {
  if (!Array.isArray(children)) return false;
  if (!folder) return children.length === 0;
  if (!children.length || children.length > SHELF_FOLDER_MAX_ENTRIES) return false;
  let total = 0;
  for (const child of children) {
    if (!isRecord(child) || typeof child.relative !== "string" || child.name !== child.relative.split("/").at(-1)
      || !isShelfKind(child.kind) || child.kind === "folder" || !size(child.size_bytes)) return false;
    total += child.size_bytes;
  }
  return total === bytes && size(total) && validFolderPaths(children);
}

function validatePortableRecord(input: unknown): ShelfPortableRecord {
  const row = shelfSyncObject(input, SHELF_PORTABLE_ITEM_FIELDS, LOCAL_ITEM_FIELDS);
  if (!id(row.item_id) || (row.group !== "material" && row.group !== "result") || !isShelfKind(row.kind)
    || typeof row.name !== "string" || !row.name || !text(row.mime, 200) || !size(row.size_bytes) || typeof row.hidden !== "boolean"
    || !stamp(row.created_at) || !nullableId(row.source_item_id) || !ids(row.source_item_ids) || !nullableId(row.job_id)
    || !(row.preview_text === null || text(row.preview_text, MATERIAL_FILE_MAX_BYTES)) || (row.status !== "done" && row.status !== "failed")
    || !validMaterialUse(row.material_use) || !(row.output_truncated === undefined || row.output_truncated === true)
    || !validShelfChildren(row.children, row.kind === "folder", row.size_bytes)) return invalid();
  if (row.status === "failed") {
    if (row.size_bytes !== 0 || row.origin_hash !== "" || row.copy_hash !== "" || row.kind === "folder") return invalid();
  } else if (!isDigest(row.origin_hash) || !isDigest(row.copy_hash)) return invalid();
  if (row.artifact_source !== undefined) {
    const source = shelfSyncObject(row.artifact_source, SOURCE_FIELDS, ["project_path"]);
    const reference = shelfSyncObject(source.reference, REFERENCE_FIELDS);
    if (!id(source.project_id) || !text(source.producer_plugin_id, 500) || !source.producer_plugin_id || !isDigest(source.content_hash)
      || !isUuid(reference.version_uuid)) return invalid();
  }
  return row as ShelfPortableRecord;
}

function validateJob(input: unknown): ShelfPortableJob {
  const row = shelfSyncObject(input, SHELF_PORTABLE_JOB_FIELDS, LOCAL_JOB_FIELDS);
  if (!id(row.job_id) || !isShelfRecipe(row.recipe) || (row.status !== "succeeded" && row.status !== "failed" && row.status !== "cancelled")
    || !id(row.item_id) || !ids(row.item_ids) || !row.item_ids.includes(row.item_id)
    || !(row.option_id === null || text(row.option_id, 500)) || !nullableId(row.result_item_id)
    || !stamp(row.created_at) || !stamp(row.finished_at)) return invalid();
  return row as ShelfPortableJob;
}

/**
 * Bytes and reference manifests share one current format; no paths, runtime identity, settings or clipboard fields are accepted. The value
 * is returned as it came, with the fields a newer version added still in place.
 */
export function validateShelfPortable(input: unknown, spaceId: string, key: string, representation: "bytes" | "references" = "bytes"): ShelfPortableContent {
  const identity = shelfSyncKey(key);
  const value = shelfSyncObject(input, CONTENT_FIELDS, LOCAL_CATALOG_FIELDS);
  if (value.format !== 1 || value.spaceId !== spaceId || !Array.isArray(value.items) || !Array.isArray(value.jobs)
    || value.items.length !== (identity.kind === "item" ? 1 : 0) || value.jobs.length !== (identity.kind === "job" ? 1 : 0)) return invalid();
  const seen = new Set<string>(), jobs = new Set<string>();
  for (const entry of value.items) {
    const item = shelfSyncObject(entry, ENTRY_FIELDS), record = validatePortableRecord(item.record);
    if (record.item_id !== identity.id) return invalid();
    if (seen.has(record.item_id) || !Array.isArray(item.files) || item.files.length > SHELF_FOLDER_MAX_ENTRIES) return invalid();
    seen.add(record.item_id);
    const expected = record.kind === "folder" ? record.children.map(child => [child.relative, child.size_bytes] as const)
      : record.copy_hash === "" ? [] : [[record.name, record.size_bytes] as const];
    if (item.files.length !== expected.length) return invalid();
    for (const [index, rawFile] of item.files.entries()) {
      const file = shelfSyncObject(rawFile, FILE_FIELDS), [relative, length] = expected[index]!;
      if (file.relative !== relative || file.size !== length || !isDigest(file.digest) || !size(file.size, MATERIAL_FILE_MAX_BYTES)) return invalid();
      if (representation === "bytes") {
        if (typeof file.data !== "string" || file.data.length > 90 * 1024 * 1024 || Buffer.from(file.data, "base64").toString("base64") !== file.data
          || Buffer.from(file.data, "base64").byteLength !== file.size) return invalid();
      } else if (file.size === 0) {
        if (file.data !== "") return invalid();
      } else {
        const reference = shelfSyncObject(file.data, ["digest", "size"]);
        if (reference.digest !== file.digest || reference.size !== file.size || Object.keys(reference).length !== 2) return invalid();
      }
    }
  }
  for (const entry of value.jobs) {
    const job = validateJob(entry);
    if (job.job_id !== identity.id || jobs.has(job.job_id)) return invalid();
    jobs.add(job.job_id);
  }
  return value as unknown as ShelfPortableContent;
}

type Fields = Record<string, unknown>;
/** What one copy carried beyond this version's fields, by the part of the copy it was on; children and files by their `relative`. */
export interface ShelfExtras {
  content?: Fields; entry?: Fields; record?: Fields; source?: Fields; reference?: Fields; job?: Fields;
  children?: Record<string, Fields>; files?: Record<string, Fields>;
}

/** Decision of 2026-12-05: a device keeps the fields it does not know and sends them back unchanged. Takes a validated copy. */
export function shelfExtras(value: ShelfPortableContent): ShelfExtras | undefined {
  const rest = (row: unknown, known: readonly string[]) => splitFields(row, known, invalid).rest;
  const byRelative = (rows: readonly { relative: string }[], known: readonly string[]) => {
    const kept: Record<string, Fields> = {};
    for (const row of rows) { const extra = rest(row, known); if (Object.keys(extra).length) setOwnProperty(kept, row.relative, extra); }
    return kept;
  };
  const [item] = value.items, [job] = value.jobs, source = item?.record.artifact_source;
  const found: ShelfExtras = {
    content: rest(value, CONTENT_FIELDS),
    ...(item ? {
      entry: rest(item, ENTRY_FIELDS), record: rest(item.record, [...SHELF_PORTABLE_ITEM_FIELDS, ...SHELF_PORTABLE_RUN_FIELDS, "artifact_source"]),
      children: byRelative(item.record.children, SHELF_PORTABLE_CHILD_FIELDS), files: byRelative(item.files, FILE_FIELDS),
    } : {}),
    ...(source ? { source: rest(source, SOURCE_FIELDS), reference: rest(source.reference, REFERENCE_FIELDS) } : {}),
    ...(job ? { job: rest(job, SHELF_PORTABLE_JOB_FIELDS) } : {}),
  };
  const kept = Object.fromEntries(Object.entries(found).filter(([, fields]) => Object.keys(fields).length > 0));
  return Object.keys(kept).length ? kept : undefined;
}

/** This version's copy with what the last received one carried beyond it; this version's fields win. */
export function withShelfExtras(value: ShelfPortableContent, extras: ShelfExtras | undefined): Fields {
  if (!extras) return { ...value };
  return mergeOwnFields(extras.content, {
    ...value,
    items: value.items.map(({ record, files }) => {
      const source = record.artifact_source;
      return mergeOwnFields(extras.entry, {
        record: mergeOwnFields(extras.record, {
          ...record, children: mergeRowExtras(record.children.map(child => ({ ...child })), child => child.relative, extras.children),
          ...(source ? { artifact_source: mergeOwnFields(extras.source, { ...source, reference: mergeOwnFields(extras.reference, { ...source.reference }) }) } : {}),
        }),
        files: mergeRowExtras(files.map(file => ({ ...file })), file => file.relative, extras.files),
      });
    }),
    jobs: value.jobs.map(job => mergeOwnFields(extras.job, { ...job })),
  });
}

type Files = NonNullable<SyncDocumentStorage["files"]>;

function shelfPortableHash(record: Pick<ShelfPortableRecord, "kind">, files: readonly ShelfPortableFile[]): string {
  if (!files.length) return "";
  return record.kind !== "folder" ? files[0]!.digest : shelfFolderDigest(files);
}

function shelfPortableBytes(file: ShelfPortableFile): Buffer {
  if (typeof file.data !== "string") throw shelfErrors.invalid_file("Incomplete file restore", { key: "common.error.invalid" });
  const bytes = Buffer.from(file.data, "base64");
  if (bytes.byteLength !== file.size || sha256(bytes) !== file.digest) throw shelfErrors.hash_changed("Synced file size or digest mismatch", { key: "common.error.invalid" });
  return bytes;
}

export function readShelfPortableFiles(port: Files, relative: string, record: ShelfPortableRecord & { reference_only?: boolean }): ShelfPortableFile[] {
  if (!relative) {
    if (record.reference_only === true && record.copy_hash === "") return [];
    if (record.copy_hash !== "" || record.size_bytes !== 0) throw shelfErrors.invalid_file("Shelf item has no source path", { key: "common.error.invalid" });
    return [];
  }
  const entries = record.kind === "folder" ? record.children.map(child => ({ relative: child.relative, source: path.join(relative, child.relative), size: child.size_bytes }))
    : [{ relative: record.name, source: relative, size: record.size_bytes }];
  const files = entries.map(entry => {
    if (!shelfSyncRelative(entry.source)) throw shelfErrors.path_invalid("File path outside the current Shelf item", { key: "common.error.invalid" });
    let bytes: Buffer;
    try {
      const stat = port.stat(entry.source);
      if (!stat) throw shelfErrors.sync_unavailable("Shelf sync source is missing", { key: "shelf.error.sync-unavailable" });
      if (stat.kind !== "file" || stat.size !== entry.size || stat.size > MATERIAL_FILE_MAX_BYTES) {
        throw shelfErrors.hash_changed("Shelf sync source type or size changed", { key: "shelf.error.sync-changed" });
      }
      const data = port.read(entry.source);
      if (!data) throw shelfErrors.sync_unavailable("Shelf sync source could not be read", { key: "shelf.error.sync-unavailable" });
      bytes = Buffer.from(data);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && ["ENOENT", "EACCES", "EPERM"].includes(String(error.code))) {
        throw shelfErrors.sync_unavailable("Shelf sync source inaccessible", { key: "shelf.error.sync-unavailable" });
      }
      throw error;
    }
    return { relative: entry.relative, digest: sha256(bytes), size: bytes.byteLength, data: bytes.toString("base64") };
  });
  if (shelfPortableHash(record, files) !== record.copy_hash) throw shelfErrors.hash_changed("Shelf copy changed outside the catalog", { key: "shelf.error.sync-changed" });
  return files;
}

/** Stage complete bytes before the catalog can reference them; an existing version is verified, never overwritten. */
function writeImmutable(port: Files, relative: string, bytes: Buffer): void {
  if (!shelfSyncRelative(relative)) throw shelfErrors.path_invalid("File path outside the current Shelf item", { key: "common.error.invalid" });
  if (port.stat(relative)) {
    const existing = port.read(relative);
    if (!existing || sha256(existing) !== sha256(bytes)) throw shelfErrors.hash_changed("Saved Shelf version has different bytes", { key: "workbench.sync-error.copy-target-changed" });
    return;
  }
  port.create(relative, bytes);
}

export function stageShelfPortableFiles(port: Files, item: ShelfPortableItem, authorize: () => void): string {
  const { record, files } = item;
  if (shelfPortableHash(record, files) !== record.copy_hash) throw shelfErrors.hash_changed("Shelf file manifest digest mismatch", { key: "common.error.invalid" });
  // Verify every body before any destination path is created.
  const bodies = files.map(file => ({ file, bytes: shelfPortableBytes(file) }));
  authorize();
  if (!files.length) return "";
  const base = path.join("files", record.item_id, "versions", record.copy_hash, diskName(record.name));
  for (const { file, bytes } of bodies) {
    authorize();
    writeImmutable(port, record.kind === "folder" ? path.join(base, file.relative) : base, bytes);
  }
  authorize();
  return base;
}

/** Explicit owner fields only. The common transport never scans Shelf paths or guesses a base64 attachment. */
export function createShelfSyncContent(context: { spaceId: string; authorize(): void }) {
  return createSyncJsonContent({
    ...context,
    project(key, input, put) {
      const value = validateShelfPortable(input, context.spaceId, key);
      return {
        ...value,
        items: value.items.map(item => {
          if (shelfPortableHash(item.record, item.files) !== item.record.copy_hash) throw shelfErrors.hash_changed("Shelf file manifest digest mismatch", { key: "common.error.invalid" });
          return { ...item, files: item.files.map(file => { const bytes = shelfPortableBytes(file); return { ...file, data: bytes.byteLength ? put(bytes) : "" }; }) };
        }),
      };
    },
    async restore(key, input, read) {
      const value = validateShelfPortable(input, context.spaceId, key, "references"), items = [];
      for (const item of value.items) {
        const files = [];
        for (const file of item.files) {
          context.authorize();
          const bytes = file.size === 0 ? new Uint8Array() : await read(file.data as SyncBlobReference);
          context.authorize();
          files.push({ ...file, data: Buffer.from(bytes).toString("base64") });
        }
        items.push({ ...item, files });
      }
      const restored = validateShelfPortable({ ...value, items }, context.spaceId, key);
      for (const item of restored.items) if (shelfPortableHash(item.record, item.files) !== item.record.copy_hash) throw shelfErrors.hash_changed("Shelf file manifest digest mismatch", { key: "common.error.invalid" });
      return restored;
    },
  });
}

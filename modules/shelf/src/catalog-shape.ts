import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { isRecord, type SettingsWriteReceipt, type SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { readTextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { shelfPreferenceKey, type ShelfAiStatus, type ShelfClipboardRecord, type ShelfDeviceSettings, type ShelfItemRecord, type ShelfJobRecord, type ShelfPreferenceKey } from "./contract.js";
import { defaultShelfDeviceSettings, normalizeShelfSettings } from "./settings.js";
import { shelfErrors } from "./errors.js";
import { validMaterialUse, type StoredMaterialUse } from "./material-use.js";
import { isShelfKind, isShelfRecipe, validShelfChildren, type ShelfExtras } from "./sync-data.js";

export const CATALOG_VERSION = 1;

export const noAi: Extract<ShelfAiStatus, { available: false }> = {
  available: false, selected: null, choices: [],
  code: "actions.model_required", reason: "No usable text model for Shelf", text_key: "common.error.model-required",
};

export interface StoredItem extends Omit<ShelfItemRecord, "hidden" | "size_bytes" | "preview_text" | "relative_path" | "failure_reason" | "material_use"> {
  failure_reason: ShelfJobRecord["error"];
  material_use?: readonly StoredMaterialUse[];
  hidden: boolean;
  size_bytes: number;
  preview_text: string | null;
  relative_path: string;
  copy_hash: string;
  /** Local immutable copies displaced by a save from another baseline. */
  retained_paths?: string[];
  /** The version an AI's edit replaced, for the person to take that edit back; let go with the next edit, or after a month. */
  previous?: { relative_path: string; copy_hash: string; at: string };
  origin_realpath: string | null;
}

export interface CatalogFile {
  version: typeof CATALOG_VERSION;
  seeded_sample: boolean;
  items: StoredItem[];
  jobs: ShelfJobRecord[];
  /** What the last synced copy of an item or job carried that this version does not know, by its sync key: sent back unchanged, read by nothing else. */
  synced_extras: Record<string, ShelfExtras>;
  clipboard: ShelfClipboardRecord[];
  current_clip_id: string | null;
  settings: ShelfDeviceSettings;
  preferences: { layers: Partial<Record<ShelfPreferenceKey, { explicit: boolean; revision: number }>>; receipts: Record<string, SettingsWriteReceipt> };
}

export function emptyShelfCatalog(): CatalogFile {
  return { version: CATALOG_VERSION, seeded_sample: false, items: [], jobs: [], synced_extras: {}, clipboard: [], current_clip_id: null, settings: defaultShelfDeviceSettings(), preferences: { layers: {}, receipts: {} } };
}

function validReceipt(receipt: unknown): receipt is SettingsWriteReceipt {
  if (!isRecord(receipt) || !isRecord(receipt.request) || !isRecord(receipt.result)) return false;
  const { key, layer, request_id, expected_revision, change } = receipt.request;
  const values = receipt.result.values;
  if (typeof key !== "string" || !shelfPreferenceKey(key) || layer !== "personal" || typeof request_id !== "string" || !request_id
    || (expected_revision !== undefined && (typeof expected_revision !== "string" || !expected_revision))
    || !isRecord(change) || Object.keys(change).length !== 1
    || !(Object.hasOwn(change, "set") || change.inherit === true) || !Array.isArray(values) || values.length !== 1) return false;
  const saved = values[0];
  return isRecord(saved) && saved.key === key && saved.state === "ok" && typeof saved.revision === "string"
    && (saved.source === "personal" || saved.source === "provider_default") && Object.hasOwn(saved, "value");
}

function sanitizePreferences(value: unknown): CatalogFile["preferences"] {
  const layers: CatalogFile["preferences"]["layers"] = {};
  const receipts: CatalogFile["preferences"]["receipts"] = {};
  if (!isRecord(value)) return { layers, receipts };
  if (isRecord(value.layers)) {
    for (const [key, layer] of Object.entries(value.layers)) {
      if (shelfPreferenceKey(key) && isRecord(layer) && typeof layer.explicit === "boolean"
        && typeof layer.revision === "number" && Number.isSafeInteger(layer.revision) && layer.revision >= 0) {
        layers[key] = { explicit: layer.explicit, revision: layer.revision };
      }
    }
  }
  if (isRecord(value.receipts)) {
    for (const [key, receipt] of Object.entries(value.receipts)) {
      if (validReceipt(receipt)) receipts[key] = receipt;
    }
  }
  return { layers, receipts };
}

function validFailure(value: unknown): boolean {
  return value === null || (isRecord(value) && typeof value.code === "string"
    && (value.text_key === undefined || typeof value.text_key === "string")
    && (value.text_args === undefined || (isRecord(value.text_args)
      && Object.keys(readTextArgs(value.text_args) ?? {}).length === Object.keys(value.text_args).length)));
}

function validItem(value: unknown): value is StoredItem {
  if (!isRecord(value) || typeof value.item_id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/u.test(value.item_id)) return false;
  const item = value as Partial<StoredItem>;
  const ownPath = (p: unknown) => typeof p === "string" && p.startsWith("files/" + item.item_id + "/")
    && !/[\\\0]/u.test(p) && p.split("/").every(part => part && part !== "." && part !== "..");
  const noCopy = item.reference_only === true || item.status === "failed";
  return (item.group === "material" || item.group === "result") && isShelfKind(item.kind)
    && typeof item.name === "string" && !!item.name && typeof item.mime === "string" && typeof item.hidden === "boolean"
    && typeof item.size_bytes === "number" && Number.isSafeInteger(item.size_bytes) && item.size_bytes >= 0
    && validShelfChildren(item.children, item.kind === "folder" && !noCopy, item.size_bytes)
    && typeof item.created_at === "string" && (item.preview_text === null || typeof item.preview_text === "string")
    && Array.isArray(item.source_item_ids) && item.source_item_ids.every(id => typeof id === "string")
    && (item.source_item_id === null || typeof item.source_item_id === "string") && (item.job_id === null || typeof item.job_id === "string")
    && (item.status === "done" || item.status === "failed") && validFailure(item.failure_reason) && validMaterialUse(item.material_use)
    && (noCopy ? item.relative_path === "" && item.copy_hash === "" && item.origin_hash === ""
      : ownPath(item.relative_path) && typeof item.copy_hash === "string" && /^[a-f0-9]{64}$/u.test(item.copy_hash)
        && typeof item.origin_hash === "string" && /^[a-f0-9]{64}$/u.test(item.origin_hash))
    && (item.retained_paths === undefined || (Array.isArray(item.retained_paths) && item.retained_paths.every(ownPath)))
    && (item.previous === undefined || (isRecord(item.previous) && typeof item.previous.copy_hash === "string" && typeof item.previous.at === "string" && typeof item.previous.relative_path === "string"
      && item.previous.relative_path.startsWith("files/" + item.item_id + "/") && item.previous.relative_path.split("/").every(part => part && part !== "." && part !== "..")))
    && (item.origin_realpath === null || typeof item.origin_realpath === "string")
    && (item.sensitive === undefined || typeof item.sensitive === "boolean")
    && (item.artifact_source === undefined || isUuid(item.artifact_source?.reference?.version_uuid))
    && (item.reference_only === undefined || typeof item.reference_only === "boolean");
}

function validJob(value: unknown): value is ShelfJobRecord {
  if (!isRecord(value) || typeof value.job_id !== "string" || !value.job_id) return false;
  const job = value as Partial<ShelfJobRecord>;
  return validFailure(job.error) && Array.isArray(job.item_ids) && job.item_ids.every(id => typeof id === "string")
    && typeof job.item_id === "string" && job.item_ids.includes(job.item_id) && isShelfRecipe(job.recipe)
    && typeof job.status === "string" && ["pending", "running", "succeeded", "failed", "cancelled"].includes(job.status)
    && typeof job.created_at === "string" && (job.finished_at === null || typeof job.finished_at === "string")
    && (job.result_item_id === null || typeof job.result_item_id === "string") && typeof job.isolation === "string"
    && (job.option_id === null || typeof job.option_id === "string") && typeof job.runtime === "string";
}

function validClip(value: unknown): value is ShelfClipboardRecord {
  if (!isRecord(value)) return false;
  const clip = value as Partial<ShelfClipboardRecord>;
  return typeof clip.clip_id === "string" && (clip.kind === "url" || clip.kind === "text")
    && typeof clip.body === "string" && typeof clip.created_at === "string" && typeof clip.fingerprint === "string";
}

function isolateUnique<T>(raw: unknown, check: (entry: unknown) => entry is T, keyOf: (entry: T) => string): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const entry of raw) {
    if (!check(entry)) continue;
    const key = keyOf(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  return kept;
}

/** Kept only with the row they belong to: a copy deleted here takes them along. */
function extrasOf(raw: unknown, items: readonly StoredItem[], jobs: readonly ShelfJobRecord[]): CatalogFile["synced_extras"] {
  if (!isRecord(raw)) return {};
  const keys = [...items.map(item => ["item", item.item_id]), ...jobs.map(job => ["job", job.job_id])].map(key => JSON.stringify(key));
  return Object.fromEntries(keys.filter(key => Object.hasOwn(raw, key) && isRecord(raw[key])).map(key => [key, raw[key] as ShelfExtras]));
}

/**
 * Reads a current-version catalog leniently (D-59 / 3C #53): unknown top-level keys are ignored, missing top-level
 * fields fall back to defaults, and single corrupted or duplicate item/job/clipboard/preference entries are isolated
 * and skipped so one bad row cannot brick the whole Shelf. A non-object or foreign `version` is still refused so
 * writes never clobber a newer build's file (C-11).
 */
export function readCurrentCatalog(value: unknown): CatalogFile {
  if (!isRecord(value) || value.version !== CATALOG_VERSION) {
    throw shelfErrors.invalid_file(`Invalid Shelf catalog, expected version ${CATALOG_VERSION}`, { key: "common.error.invalid" });
  }
  const raw = value as Partial<CatalogFile>;
  const items = isolateUnique(raw.items, validItem, item => item.item_id), jobs = isolateUnique(raw.jobs, validJob, job => job.job_id);
  return {
    version: CATALOG_VERSION,
    seeded_sample: typeof raw.seeded_sample === "boolean" ? raw.seeded_sample : false,
    items,
    jobs,
    synced_extras: extrasOf(raw.synced_extras, items, jobs),
    clipboard: isolateUnique(raw.clipboard, validClip, clip => clip.clip_id),
    current_clip_id: typeof raw.current_clip_id === "string" ? raw.current_clip_id : null,
    settings: normalizeShelfSettings(raw.settings),
    preferences: sanitizePreferences(raw.preferences),
  };
}

/** Keep device settings at their existing top-level location. Only the logical document is presented to the shared SDK. */
export function shelfDocumentStorage(storage: SyncDocumentStorage, validate: (value: unknown) => CatalogFile, verify?: (next: CatalogFile, previous: CatalogFile | null) => void): SyncDocumentStorage {
  let observed: { physical: string | null; logical: string | null; data: CatalogFile | null } | undefined;
  return {
    read() {
      observed = undefined;
      const physical = storage.read();
      if (physical === null) { observed = { physical, logical: null, data: null }; return null; }
      let raw: unknown;
      try { raw = JSON.parse(physical); } catch { throw shelfErrors.invalid_file("Shelf catalog is not valid JSON", { key: "common.error.invalid" }); }
      if (!isRecord(raw) || !("replication" in raw)
        || !isRecord(raw.replication)
        || Object.hasOwn(raw.replication, "data")) throw shelfErrors.invalid_file("Invalid replication format for the Shelf catalog", { key: "common.error.invalid" });
      const { replication, ...data } = raw;
      const validated = validate(data);
      const logical = JSON.stringify({ ...replication, data: validated });
      observed = { physical, logical, data: validated };
      return logical;
    },
    compareAndSet(expected, next) {
      const prior = observed;
      observed = undefined;
      if (!prior || prior.logical !== expected) throw shelfErrors.conflict("Shelf catalog read precondition changed", { key: "shelf.error.catalog-changed" });
      const value: unknown = JSON.parse(next);
      if (!isRecord(value) || !("data" in value)) throw shelfErrors.invalid_file("Invalid Shelf conditional document", { key: "common.error.invalid" });
      const { data, ...replication } = value;
      const nextData = validate(data), encoded = JSON.stringify({ ...nextData, replication });
      return storage.compareAndSetChecked ? storage.compareAndSetChecked(prior.physical, encoded, () => verify?.(nextData, prior.data)) : storage.compareAndSet(prior.physical, encoded);
    },
  };
}

export interface ActiveShelfJob {
  readonly controller: AbortController;
  readonly item_ids: readonly string[];
  paths: readonly string[];
}

/**
 * The runs this process has under way, with the copies each is reading: every opening of one shelf (the panel, an Agent's action, the sync
 * replica) sees the same ones via `homeSlot` (keyed canonically by realpath/case), and a job the process never finished stops blocking
 * once it cannot still be alive or when its shelf Host closes.
 */
const activeJobTables = homeSlot(
  "shelf-active-jobs",
  () => new Map<string, ActiveShelfJob>(),
  {
    release: runs => {
      for (const run of runs.values()) run.controller.abort(shelfErrors.cancelled("Shelf job cancelled", { key: "shelf.error.job-cancelled" }));
      runs.clear();
    },
  },
);

export function registerActiveJob(root: string, jobId: string, run: ActiveShelfJob): void {
  homeTable(root, activeJobTables).set(jobId, run);
}

export function unregisterActiveJob(root: string, jobId: string, run: ActiveShelfJob): void {
  const runs = existingHomeTable(root, activeJobTables);
  if (!runs || runs.get(jobId) !== run) return;
  runs.delete(jobId);
  if (runs.size === 0) dropHomeTable(root, activeJobTables, runs);
}

export function activeJob(root: string, jobId: string): ActiveShelfJob | undefined {
  return existingHomeTable(root, activeJobTables)?.get(jobId);
}

export function releaseActiveJobs(root: string): void {
  dropHomeTable(root, activeJobTables);
}

const runsUnderWay = (root: string): ActiveShelfJob[] => [...(existingHomeTable(root, activeJobTables)?.values() ?? [])];

/** The copies the runs of this shelf are reading: an edit meanwhile leaves them in place until those runs end. */
export const pathsInUse = (root: string): string[] => runsUnderWay(root).flatMap(run => run.paths);

export function isStaleJob(job: ShelfJobRecord, root: string): boolean {
  return !existingHomeTable(root, activeJobTables)?.has(job.job_id);
}

/** Whether a run is reading this material, with a job row or as a trial only (`tryShelfRecipe`). */
export const itemInUse = (itemId: string, root: string): boolean => runsUnderWay(root).some(run => run.item_ids.includes(itemId));

/** R8 one-way deletion veto: a run still reads its materials. */
export function assertNotBusy(itemId: string, root: string): void {
  if (itemInUse(itemId, root)) throw shelfErrors.busy("Running job still uses this copy", { key: "shelf.error.copy-busy" });
}

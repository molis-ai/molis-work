import { isRecord, type SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { readTextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { shelfPreferenceKey, type ShelfPreferenceKey } from "./preference-keys.js";
import type { ShelfClipboardRecord, ShelfDeviceSettings, ShelfItemRecord, ShelfJobRecord } from './contract.js';
import { defaultShelfDeviceSettings, isCurrentShelfSettings } from './settings.js';
import { shelfErrors } from './errors.js';

export const CATALOG_VERSION = 1;

export interface StoredItem extends Omit<ShelfItemRecord, 'hidden' | 'size_bytes' | 'preview_text' | 'relative_path' | 'failure_reason'> {
  failure_reason: ShelfJobRecord["error"];
  hidden: boolean;
  size_bytes: number;
  preview_text: string | null;
  relative_path: string;
  copy_hash: string;
  /** Local immutable copies displaced by a save from another baseline. */
  retained_paths?: string[];
  origin_realpath: string | null;
}
export interface CatalogFile {
  version: typeof CATALOG_VERSION;
  seeded_sample: boolean;
  items: StoredItem[];
  jobs: ShelfJobRecord[];
  clipboard: ShelfClipboardRecord[];
  current_clip_id: string | null;
  settings: ShelfDeviceSettings;
  preferences: { layers: Partial<Record<ShelfPreferenceKey, { explicit: boolean; revision: number }>>; receipts: Record<string, SettingsWriteReceipt> };
}
export function emptyShelfCatalog(): CatalogFile {
  return { version: CATALOG_VERSION, seeded_sample: false, items: [], jobs: [], clipboard: [], current_clip_id: null, settings: defaultShelfDeviceSettings(), preferences: { layers: {}, receipts: {} } };
}
function validReceipt(receipt: unknown) {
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
function validPreferences(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 2 && isRecord(value.layers) && isRecord(value.receipts)
    && Object.entries(value.layers).every(([key, layer]) => shelfPreferenceKey(key) && isRecord(layer) && typeof layer.explicit === "boolean"
      && typeof layer.revision === "number" && Number.isSafeInteger(layer.revision) && layer.revision >= 0)
    && Object.values(value.receipts).every(validReceipt);
}
function validFailure(value: unknown): boolean {
  return value === null || (isRecord(value) && typeof value.code === "string"
    && (value.text_key === undefined || typeof value.text_key === "string")
    && (value.text_args === undefined || (isRecord(value.text_args)
      && Object.keys(readTextArgs(value.text_args) ?? {}).length === Object.keys(value.text_args).length)));
}
export function readCurrentCatalog(value: unknown): CatalogFile {
  const raw = value as Partial<CatalogFile> | null;
  const keys = Object.keys(emptyShelfCatalog());
  if (!raw || raw.version !== CATALOG_VERSION || Object.keys(raw).some(key=>!keys.includes(key)) || keys.some(key=>!Object.hasOwn(raw,key))
    || !validPreferences(raw.preferences) || typeof raw.seeded_sample !== 'boolean' || !Array.isArray(raw.items) || !Array.isArray(raw.jobs) || !Array.isArray(raw.clipboard)
    || !(raw.current_clip_id === null || typeof raw.current_clip_id === 'string') || !isCurrentShelfSettings(raw.settings)
    || raw.items.some(item => !item || !Array.isArray(item.source_item_ids) || !Array.isArray(item.children)
      || !['done', 'failed'].includes(item.status) || !validFailure(item.failure_reason)
      || typeof item.relative_path!=='string' || typeof item.copy_hash!=='string' || !/^(?:[a-f0-9]{64})?$/.test(item.copy_hash)
      || (item.retained_paths !== undefined && (!Array.isArray(item.retained_paths) || item.retained_paths.some((p: unknown) =>
        typeof p !== "string" || !p.startsWith("files/" + item.item_id + "/") || p.split("/").some(part => !part || part === "." || part === ".."))))
      || !(item.origin_realpath===null||typeof item.origin_realpath==='string')
      || !(item.sensitive === undefined || typeof item.sensitive === 'boolean')
      || (item.artifact_source !== undefined && !isUuid(item.artifact_source?.reference?.version_uuid))
      || !(item.reference_only === undefined || typeof item.reference_only === 'boolean'))
    || new Set(raw.items.map(item=>item.item_id)).size!==raw.items.length
    || raw.jobs.some(job => !job || !validFailure(job.error) || !Array.isArray(job.item_ids) || !(job.option_id === null || typeof job.option_id === 'string') || typeof job.runtime !== 'string')
    || new Set(raw.jobs.map(job=>job.job_id)).size!==raw.jobs.length
    || raw.clipboard.some(clip => !clip || typeof clip.clip_id !== 'string' || !['url', 'text'].includes(clip.kind)
      || typeof clip.body !== 'string' || typeof clip.created_at !== 'string' || typeof clip.fingerprint !== 'string')) {
    throw shelfErrors.invalid_file(`Invalid Shelf catalog, expected version ${CATALOG_VERSION}`, { key: "common.error.invalid" });
  }
  return raw as CatalogFile;
}

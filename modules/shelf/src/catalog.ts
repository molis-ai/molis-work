import path from "node:path";
import { actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginOwnerFilesClient, PluginOwnerFilesReader, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import {
  assertJson, canonicalJsonText, isRecord, parseSyncDocumentValue, SYNC_DOCUMENT_MAX_BYTES,
  type SettingSnapshot, type SettingsOwnerScope, type SettingsTransaction,
} from "@molis-ai/molis-work-plugin-sdk";
import { assertNotBusy, CATALOG_VERSION, emptyShelfCatalog, noAi, readCurrentCatalog, type CatalogFile, type StoredItem } from "./catalog-shape.js";
import { SHELF_PREFERENCE_FIELDS, shelfPreferenceKey, type ShelfAiPorts, type ShelfDeviceSettings, type ShelfItemRecord, type ShelfMaterialPorts, type ShelfPreferenceKey } from "./contract.js";
import { assertShelfTextBuffer, now, removeShelfTree, safeInside, safeShelfChild, sha256, within } from "./copy-tree.js";
import { jobFailureText, openShelfCopy, readShelfCopy, shelfErrors, shelfFileTooLarge } from "./errors.js";
import { createLocalShelfCollector, type ShelfGarbageCollectionResult } from "./file-gc.js";
import { diskName, isEditableShelfItem, mimeFor, previewFor } from "./item-names.js";
import { wordedUse } from "./material-use.js";
import { defaultShelfDeviceSettings, mergeShelfSettings, normalizeShelfSettings, parseSettingsWriteBody } from "./settings.js";
import { createShelfCatalog, type ShelfSyncOptions } from "./sync.js";

const CATALOG_FILE = "catalog.json";
const catalogWriters = new WeakMap<CatalogFile, (writer: PluginOwnerFilesWriter, catalog: CatalogFile) => void>();
const localCollectors = new WeakMap<
  PluginOwnerFilesClient,
  (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile) => ShelfGarbageCollectionResult
>();

/** A local catalog uses the same envelope on its first opening and every later read. */
export function readLocalShelfCatalog(reader: PluginOwnerFilesReader): CatalogFile {
  const bytes = reader.read(CATALOG_FILE);
  if (!bytes) return emptyShelfCatalog();
  return parseLocalShelfCatalog(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

function parseLocalShelfCatalog(value: unknown): CatalogFile {
  const raw = value as { replication?: unknown } | null;
  if (!raw || raw.replication !== null) throw shelfErrors.invalid_file("Invalid local Shelf catalog", { key: "common.error.invalid" });
  const { replication: _replication, ...data } = raw;
  return readCurrentCatalog(data);
}

/** The same path has either a local envelope or a personal-space replication envelope; normal opens still enforce their own space. */
function parseUpgradeCatalog(value: unknown): CatalogFile {
  if (!isRecord(value) || value.replication === null) return parseLocalShelfCatalog(value);
  const { replication, ...data } = value;
  if (!isRecord(replication) || typeof replication.spaceId !== "string" || !replication.spaceId || Object.hasOwn(replication, "data")) {
    throw shelfErrors.invalid_file("Invalid synced Shelf catalog", { key: "common.error.invalid" });
  }
  return parseSyncDocumentValue({ ...replication, data }, replication.spaceId, readCurrentCatalog).data;
}

export const SHELF_CATALOG_FILE = {
  version: CATALOG_VERSION,
  field: "version" as const,
  // The physical envelope adds the replication field around the SDK's size-bounded logical document.
  maximumBytes: SYNC_DOCUMENT_MAX_BYTES + 1024,
  parse: parseUpgradeCatalog,
};

/** File authority and the sync CAS protect the same catalog; the expected document is never refreshed for an old edit. */
function createShelfFilesCatalog(files: PluginOwnerFilesClient, root: string, sync?: ShelfSyncOptions, idle?: (catalog: CatalogFile, key: string) => void) {
  const document = sync ? createShelfCatalog(sync, root, idle) : undefined;
  const observed = new WeakMap<CatalogFile, string>();
  return {
    replica: document?.replica,
    collect: document?.collect,
    read(reader: PluginOwnerFilesReader = files): CatalogFile {
      if (document) reader.stat(CATALOG_FILE);
      const value = document ? document.read() : readLocalShelfCatalog(reader);
      observed.set(value, JSON.stringify(value));
      return value;
    },
    save(writer: PluginOwnerFilesWriter, value: CatalogFile) {
      writer.stat(CATALOG_FILE);
      readCurrentCatalog(value);
      const expected = observed.get(value);
      observed.delete(value);
      if (expected === undefined) throw shelfErrors.conflict("Missing Shelf catalog read precondition", { key: "common.error.conflict" });
      if (document) {
        document.update(current => {
          if (JSON.stringify(current) !== expected) throw shelfErrors.conflict("Shelf catalog changed before save", { key: "shelf.error.catalog-changed" });
          Object.assign(current, value);
        });
      } else {
        // D0338: the local owner applies the same observed-version precondition as the sync catalog.
        if (JSON.stringify(readLocalShelfCatalog(writer)) !== expected) throw shelfErrors.conflict("Shelf catalog changed before save", { key: "shelf.error.catalog-changed" });
        writer.replaceFileAtomic(CATALOG_FILE, Buffer.from(JSON.stringify({ ...value, replication: null })));
      }
    },
  };
}

export function saveCatalog(writer: PluginOwnerFilesWriter, catalog: CatalogFile): void {
  const save = catalogWriters.get(catalog);
  if (save) { save(writer, catalog); return; }
  writer.replaceFileAtomic(CATALOG_FILE, Buffer.from(`${JSON.stringify({ ...catalog, replication: null }, null, 2)}\n`));
}

export function publicItem(item: StoredItem): ShelfItemRecord {
  const { origin_realpath: _origin, copy_hash: _hash, retained_paths: _retained, previous: _previous, material_use, ...visible } = item;
  return { ...visible, ...(material_use ? { material_use: wordedUse(material_use) } : {}), failure_reason: item.failure_reason && jobFailureText(item.failure_reason) };
}

export function requireItem(catalog: CatalogFile, itemId: string): StoredItem {
  const item = catalog.items.find((entry) => entry.item_id === itemId);
  if (!item) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
  return item;
}

export interface CatalogAccess {
  readonly root: string;
  readonly files: PluginOwnerFilesClient;
  readonly isSynced: boolean;
  replica(): SyncReplicaAdapter | undefined;
  collect(): (() => number) | undefined;
  /** Runs one bounded GC pass inside an already-open write lock. A synced shelf is left to its own collector, which keeps the 24h staging intact. */
  collectLocal(writer: PluginOwnerFilesWriter): ShelfGarbageCollectionResult;
  from(reader: PluginOwnerFilesReader): CatalogFile;
  read(): CatalogFile;
  update(mutate: (catalog: CatalogFile) => void): Promise<void>;
}

/** The one reader and writer of the shelf's catalog. Data is read and written only through `files`. */
export function createCatalogAccess(
  root: string,
  files: PluginOwnerFilesClient,
  sync?: ShelfSyncOptions,
  idle?: (catalog: CatalogFile, key: string) => void,
): CatalogAccess {
  const isSynced = Boolean(sync);
  const document = createShelfFilesCatalog(files, root, sync, idle);
  const from = (reader: PluginOwnerFilesReader): CatalogFile => {
    const value = document.read(reader);
    catalogWriters.set(value, document.save);
    return value;
  };
  return {
    root,
    files,
    isSynced,
    replica: () => document.replica,
    collect: () => document.collect,
    collectLocal(writer) {
      if (isSynced) return { removed: 0, visited: 0, done: true };
      let entry = localCollectors.get(files);
      if (!entry) localCollectors.set(files, entry = createLocalShelfCollector(root));
      return entry(writer, from);
    },
    from,
    read: () => from(files),
    async update(mutate) {
      await files.write((writer) => {
        const catalog = from(writer);
        mutate(catalog);
        saveCatalog(writer, catalog);
      });
    },
  };
}

function requirePreferenceKey(key: string): ShelfPreferenceKey {
  if (!shelfPreferenceKey(key)) throw shelfErrors.invalid("Unknown Shelf preference", { key: "common.error.invalid" });
  return key;
}

function preferenceValueOf(settings: ShelfDeviceSettings, key: ShelfPreferenceKey): JsonValue {
  const fields = SHELF_PREFERENCE_FIELDS[key];
  const value: unknown = fields.length === 1 ? settings[fields[0]] ?? {} : Object.fromEntries(fields.map(field => [field, settings[field]]));
  assertJson(value, () => { throw shelfErrors.invalid_file("Stored Shelf preference is not JSON", { key: "common.error.invalid" }); });
  return value;
}

function preferenceValueProblem(settings: ShelfDeviceSettings, key: ShelfPreferenceKey, ai?: ShelfAiPorts) {
  if (key !== "shelf.model" || !settings.model_selection) return;
  const status = ai?.status(settings.model_selection) ?? noAi;
  if (!status.available) return status;
}

export function shelfPreferenceSnapshot(catalog: CatalogFile, key: ShelfPreferenceKey, ai?: ShelfAiPorts): SettingSnapshot {
  const layer = catalog.preferences.layers[key], settings = normalizeShelfSettings(catalog.settings);
  const fallback = preferenceValueOf(defaultShelfDeviceSettings(), key);
  const value = preferenceValueOf(settings, key), problem = preferenceValueProblem(settings, key, ai);
  return {
    key,
    state: "ok",
    revision: JSON.stringify([layer?.revision ?? 0, fallback, problem?.code ?? null]),
    layer_revisions: { personal: String(layer?.revision ?? 0) },
    ...(problem && { value_unavailable: problem.code }),
    layers: { provider_default: fallback, ...(layer?.explicit && { personal: value }) },
  };
}

export function createDevicePreferences(access: CatalogAccess, ai?: ShelfAiPorts) {
  return {
    read(keys: readonly string[]) {
      const catalog = access.read();
      return keys.map(key => shelfPreferenceSnapshot(catalog, requirePreferenceKey(key), ai));
    },
    withWriteTransaction<R>(scope: SettingsOwnerScope, run: (transaction: SettingsTransaction) => R): Promise<R> {
      return access.files.write(writer => {
        const catalog = access.from(writer);
        const receiptKey = (key: string, id: string) => JSON.stringify([scope.owner_id, scope.actor_id, key, "personal", id]);
        let dirty = false;
        const result = run({
          readCurrent: name => shelfPreferenceSnapshot(catalog, requirePreferenceKey(name), ai),
          readReceipt: ({ key, request_id }) => catalog.preferences.receipts[receiptKey(key, request_id)],
          writeChange: ({ key: name, change }, restoringOriginal) => {
            const key = requirePreferenceKey(name);
            const fields = SHELF_PREFERENCE_FIELDS[key];
            const value = "set" in change ? change.set : preferenceValueOf(defaultShelfDeviceSettings(), key);
            const emptyModel = key === "shelf.model" && value !== null && typeof value === "object" && !Object.keys(value).length;
            const patch = parseSettingsWriteBody(fields.length === 1 ? { [fields[0]]: emptyModel ? null : value } : value);
            if ("error" in patch) throw patch.error;
            if (Object.keys(patch.ok).some(field => !(fields as readonly string[]).includes(field))) throw shelfErrors.invalid("Patch includes fields outside this preference", { key: "common.error.invalid" });
            const next = normalizeShelfSettings(mergeShelfSettings(catalog.settings, patch.ok));
            if (canonicalJsonText(preferenceValueOf(next, key)) !== canonicalJsonText(value)) throw shelfErrors.invalid("Incomplete preference or unknown action", { key: "shelf.error.settings-incomplete" });
            const problem = preferenceValueProblem(next, key, ai);
            if (problem && !restoringOriginal) throw actionErrorFromAvailability(problem);
            catalog.settings = next;
            catalog.preferences.layers[key] = { revision: (catalog.preferences.layers[key]?.revision ?? 0) + 1, explicit: "set" in change };
          },
          saveReceipt: ({ key, request_id }, receipt) => { catalog.preferences.receipts[receiptKey(key, request_id)] = receipt; dirty = true; },
        });
        if (dirty) saveCatalog(writer, catalog);
        return result;
      });
    },
  };
}

/** Read one file inside a staged folder. */
export function readChildCopy(access: CatalogAccess, itemId: string, relative: string): { name: string; mime: string; bytes: Buffer } {
  const item = requireItem(access.read(), itemId);
  if (item.kind !== "folder") throw shelfErrors.item_not_found("Shelf item is not a folder", { key: "shelf.error.not-folder" });
  const child = item.children.find((entry) => entry.relative === relative);
  if (!child) throw shelfErrors.item_not_found("Folder member not found", { key: "shelf.error.child-missing" });
  return { name: child.name, mime: mimeFor(child.kind, child.name), bytes: readShelfCopy(access.files, within(item.relative_path, child.relative)) };
}

/** A row without a copy: only the place of the original was kept, or the job behind it wrote no file. */
const noCopy = (item: Pick<ShelfItemRecord, "reference_only">) => shelfErrors.missing_output("Shelf item has no copy",
  { key: item.reference_only ? "shelf.error.reference-only" : "shelf.error.no-output" });

export function openCopyFile(access: CatalogAccess, itemId: string) {
  const item = requireItem(access.read(), itemId);
  if (!item.relative_path) throw noCopy(item);
  return { item: publicItem(item), blob: openShelfCopy(access.files, item.relative_path) };
}

export function readCopyFile(access: CatalogAccess, itemId: string): { item: ShelfItemRecord; bytes: Buffer } {
  const item = requireItem(access.read(), itemId);
  if (!item.relative_path) throw noCopy(item);
  return { item: publicItem(item), bytes: readShelfCopy(access.files, item.relative_path) };
}

export function hideCopy(access: CatalogAccess, itemId: string): Promise<void> {
  return access.update((catalog) => { requireItem(catalog, itemId).hidden = true; });
}

const changedSince = () => shelfErrors.conflict("The Shelf item changed since", { key: "common.error.conflict" });

/** Shows a hidden item again, or with `editedTo` puts back the text an AI's edit replaced, while the copy is still what that edit left. */
export function restoreCopy(access: CatalogAccess, itemId: string, editedTo?: string): Promise<void> {
  return access.files.write((writer) => {
    const catalog = access.from(writer), item = requireItem(catalog, itemId);
    if (editedTo === undefined) {
      if (!item.hidden) throw changedSince();
      item.hidden = false;
    } else {
      const { previous } = item;
      if (item.hidden || item.copy_hash !== editedTo || !previous || !writer.stat(previous.relative_path)) throw changedSince();
      const bytes = readShelfCopy(writer, previous.relative_path);
      if (sha256(bytes) !== previous.copy_hash) throw changedSince();
      Object.assign(item, { relative_path: previous.relative_path, copy_hash: previous.copy_hash, size_bytes: bytes.byteLength, preview_text: item.sensitive ? null : previewFor(item.kind, bytes) });
      delete item.previous;
    }
    saveCatalog(writer, catalog);
  });
}

/** Registers the file the person handed in with this copy, so a job can compare it first. */
export async function claimCopyOriginal(access: CatalogAccess, materials: ShelfMaterialPorts, itemId: string): Promise<void> {
  const item = requireItem(access.read(), itemId);
  if (item.group !== "material" || item.kind === "folder") throw shelfErrors.invalid("Only a single admitted file can have an original", { key: "shelf.error.original-single-file" });
  if (!materials.claimOriginal) throw shelfErrors.invalid("Original file registration unavailable", { key: "shelf.error.original-unavailable" });
  await materials.claimOriginal(itemId);
}

/** `asMade`: only while the copy is still the one with this content, for taking back what was just put on the shelf. */
export async function deleteShelfCopy(access: CatalogAccess, materials: ShelfMaterialPorts, itemId: string, asMade?: string): Promise<void> {
  const check = (item: StoredItem) => {
    assertNotBusy(item.item_id, access.root);
    if (asMade !== undefined && (item.hidden || item.copy_hash !== asMade)) throw changedSince();
  };
  check(requireItem(access.read(), itemId));
  // The registration goes first: a copy whose deletion is then refused only loses its 原件已变 check, never keeps a dangling path.
  await materials.releaseOriginal?.(itemId);
  await access.files.write((writer) => {
    const catalog = access.from(writer);
    const item = requireItem(catalog, itemId);
    check(item);
    const itemDir = safeShelfChild(item.item_id);
    const copyDir = item.relative_path ? safeInside(path.posix.dirname(item.relative_path)) : null;
    catalog.items = catalog.items.filter((entry) => entry.item_id !== itemId);
    saveCatalog(writer, catalog);
    removeShelfTree(writer, itemDir);
    if (copyDir && copyDir !== itemDir && !copyDir.startsWith(`${itemDir}/`)) removeShelfTree(writer, copyDir);
    access.collectLocal(writer);
  });
}

export async function writeShelfCopy(access: CatalogAccess, itemId: string, text: string, expectedContentHash?: string, undoable = false): Promise<ShelfItemRecord> {
  // L5-16: Shelf text copy edit is held whole in memory and written atomically (2M Unicode chars / `MATERIAL_FILE_MAX_BYTES`).
  assertShelfTextBuffer(text);
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength > MATERIAL_FILE_MAX_BYTES) throw shelfFileTooLarge();
  return access.files.write((writer) => {
    const catalog = access.from(writer);
    const item = requireItem(catalog, itemId);
    if (item.hidden) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
    if (!isEditableShelfItem(item) || text.includes("\0")) throw shelfErrors.not_text("Shelf item is not editable text", { key: "shelf.error.not-editable" });
    if (!item.relative_path) throw noCopy(item);
    // Single-user local edit applies directly (LWW; previous immutable bytes remain on disk under `versions/<hash>`).
    // Storage/sync multi-device concurrency (`S-139` / `C-12`) stays guarded by atomic `compareAndSet` in `saveCatalog`.
    const currentHash = sha256(readShelfCopy(writer, item.relative_path));
    const digest = sha256(bytes);
    if (digest === currentHash && item.copy_hash === digest) return publicItem(item);
    const relative = `files/${item.item_id}/versions/${digest}/${diskName(item.name)}`;
    if (writer.stat(relative)) {
      if (sha256(readShelfCopy(writer, relative)) !== digest) throw shelfErrors.invalid_file("Existing copy has the wrong digest", { key: "common.error.invalid" });
    } else {
      writer.mkdir(path.posix.dirname(relative));
      writer.writeFile(relative, bytes, "create");
    }
    if (expectedContentHash && expectedContentHash !== item.copy_hash && digest !== item.copy_hash) {
      item.retained_paths = [...new Set([...(item.retained_paths ?? []), item.relative_path])];
    }
    if (undoable) item.previous = { relative_path: item.relative_path, copy_hash: item.copy_hash, at: now() };
    else delete item.previous;
    item.relative_path = relative;
    item.copy_hash = digest;
    item.size_bytes = bytes.byteLength;
    item.preview_text = item.sensitive ? null : previewFor(item.kind, bytes);
    saveCatalog(writer, catalog);
    return publicItem(item);
  });
}

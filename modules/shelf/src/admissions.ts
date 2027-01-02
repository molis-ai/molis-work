import path from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { clipLabel, isConcealedClipboard, isHttpUrl, type ShelfClipboardOptions } from "./action-schema.js";
import { publicItem, readLocalShelfCatalog, requireItem, saveCatalog, type CatalogAccess } from "./catalog.js";
import type { CatalogFile, StoredItem } from "./catalog-shape.js";
import type {
  ShelfAdmitFolderInput,
  ShelfAdmitInput,
  ShelfClipboardRecord,
  ShelfExecutionControl,
  ShelfFolderChild,
  ShelfItemRecord,
  ShelfMaterialPorts,
  ShelfWebsiteReceipt,
} from "./contract.js";
import {
  assertShelfTextBuffer,
  beforeShelfEffect,
  clipFingerprint,
  newId,
  now,
  sha256,
  shelfFolderDigest,
  within,
} from "./copy-tree.js";
import { readShelfCopy, shelfErrors, shelfFileTooLarge } from "./errors.js";
import { captureWebsite, createExtractablePdf, extractionText, SAMPLE_PDF_TEXT, WEBSITE_MIME, websiteFilename } from "./extract.js";
import { classify, copyKind, diskName, itemName, mimeFor, previewFor, safeRelative } from "./item-names.js";

/** R8: Shelf bounds the file entries materialized and copied in one folder admission. */
const SHELF_FOLDER_MAX_ENTRIES = 10_000;
/** R8 product preset (#2866, CQ §4.5): bounded clipboard history, newest first. */
export const CLIPBOARD_LIMIT = 10;
const sampleFilename = (): string => tryUiText("shelf.sample.filename") ?? "Sample.pdf";
const samplePreviewText = (): string => tryUiText("shelf.sample.pdf-text") ?? SAMPLE_PDF_TEXT;

/** Writes the copy (or stores a reference-only row for an oversized file or folder, D12) and puts its row first in the catalog. */
function shelveItem(writer: PluginOwnerFilesWriter, catalog: CatalogFile, input: ShelfAdmitInput, filename: string, bytes: Buffer, preparedPreview?: string | null, isSample = false): StoredItem {
  const referenceOnly = input.reference_only === true;
  const kind = !referenceOnly ? copyKind(filename, input.mime ?? "", bytes) : input.mime === "inode/directory" ? "folder" : classify(filename, input.mime ?? "");
  const itemId = newId("item");
  const sensitive = input.sensitive === true || isCredentialPath(filename);
  const source = input.artifact_source;
  const relative = referenceOnly ? "" : `files/${itemId}/${diskName(filename)}`;
  if (!referenceOnly) writer.writeFile(relative, bytes, "create");
  const digest = referenceOnly ? "" : sha256(bytes);
  const item: StoredItem = {
    item_id: itemId,
    ...(source ? { artifact_source: { ...source, reference: { version_uuid: source.reference.version_uuid } } } : {}),
    group: "material",
    kind,
    name: filename,
    relative_path: relative,
    mime: mimeFor(kind, filename, input.mime),
    size_bytes: referenceOnly ? (input.size_bytes ?? 0) : bytes.byteLength,
    origin_hash: digest,
    copy_hash: digest,
    origin_realpath: null,
    hidden: false,
    created_at: now(),
    source_item_id: null,
    source_item_ids: [],
    job_id: null,
    preview_text: referenceOnly || sensitive ? null : (preparedPreview ?? previewFor(kind, bytes)),
    status: "done",
    failure_reason: null,
    children: [],
    ...(referenceOnly ? { reference_only: true } : {}),
    ...(sensitive ? { sensitive: true } : {}),
    ...(isSample ? { is_sample: true } : {}),
  };
  catalog.items.unshift(item);
  catalog.seeded_sample = true;
  saveCatalog(writer, catalog);
  return item;
}

/** Creates the initial personal example before queries run, preserving every existing item. */
export function initializeShelfFiles(writer: PluginOwnerFilesWriter, catalog = readLocalShelfCatalog(writer)): void {
  if (catalog.seeded_sample || catalog.items.length) return;
  const filename = sampleFilename();
  const preview = samplePreviewText();
  const bytes = Buffer.from(createExtractablePdf(SAMPLE_PDF_TEXT));
  shelveItem(writer, catalog, { filename, bytes, mime: "application/pdf" }, filename, bytes, preview, true);
}

/** Parses only through the Host, then admits the authorized copy without an asynchronous commit gap. */
export async function admitFileCopy(access: CatalogAccess, materials: ShelfMaterialPorts, input: ShelfAdmitInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
  if (input.reference_only === true) {
    await beforeShelfEffect(control);
    return admitCopy(access, input, null);
  }
  const raw = input.bytes;
  if (!raw?.byteLength) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
  if (raw.byteLength > MATERIAL_FILE_MAX_BYTES) throw shelfFileTooLarge();
  await beforeShelfEffect(control);
  const sensitive = input.sensitive === true || isCredentialPath(input.filename);
  let preview: string | undefined;
  if (!sensitive && classify(input.filename, input.mime ?? "") === "pdf" && materials.extract) {
    try {
      const extracted = await materials.extract({ file_name: "preview.pdf", blob: blobFromBytes(raw) },
        { signal: control?.signal, pdfMode: "text", limits: { maxBytes: MATERIAL_FILE_MAX_BYTES, maxCharacters: 20_000 } });
      preview = extracted.text ? extractionText(extracted) : undefined;
    } catch { control?.signal?.throwIfAborted(); /* A preview failure does not reject the person's original copy. */ }
  }
  await beforeShelfEffect(control);
  return admitCopy(access, input, sensitive ? null : preview);
}

/**
 * Stores a copy whose derived preview has already been prepared. The check, the file and the catalog row land in one write.
 * `name` is the item's name in full: a file's own name by default, or the title the person typed for pasted text.
 */
export function admitCopy(access: CatalogAccess, input: ShelfAdmitInput, preparedPreview?: string | null, name = itemName(input.filename)): Promise<ShelfItemRecord> {
  return access.files.write((writer) => {
    const catalog = access.from(writer);
    // A retry returns the existing copy, preserving any user edits. Hidden copies can be received again; deleted copies are new admissions.
    if (input.artifact_source) {
      const source = input.artifact_source;
      if (!isUuid(source.reference?.version_uuid)) throw shelfErrors.invalid("Artifact source has no valid version UUID", { key: "common.error.invalid" });
      const originalIndex = catalog.items.findIndex(item => item.artifact_source?.project_id === source.project_id
        && item.artifact_source.reference.version_uuid === source.reference.version_uuid);
      const original = originalIndex >= 0 ? catalog.items[originalIndex] : undefined;
      if (original) {
        if (original.artifact_source!.content_hash !== source.content_hash) throw shelfErrors.source_conflict("Artifact content differs for the same version", { key: "shelf.error.artifact-conflict" });
        if (!writer.stat(original.relative_path)) throw shelfErrors.missing_output("Previously received copy is missing", { key: "shelf.error.received-copy-missing" });
        let updated = original, changed = false;
        if (original.hidden) { updated = { ...updated, hidden: false }; changed = true; }
        if (source.project_path && original.artifact_source!.project_path !== source.project_path) {
          updated = { ...updated, artifact_source: { ...original.artifact_source!, project_path: source.project_path } };
          changed = true;
        }
        if (changed) { catalog.items[originalIndex] = updated; saveCatalog(writer, catalog); }
        return publicItem({ ...updated, hidden: false });
      }
    }
    if (input.reference_only === true) return publicItem(shelveItem(writer, catalog, input, name, Buffer.alloc(0), null));
    if (!input.bytes) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
    const bytes = Buffer.from(input.bytes);
    if (!bytes.byteLength) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
    if (bytes.byteLength > MATERIAL_FILE_MAX_BYTES) throw shelfFileTooLarge();
    return publicItem(shelveItem(writer, catalog, input, name, bytes, preparedPreview));
  });
}

/** A folder comes in whole: every file keeps its place under one shelf item. */
export async function admitFolderCopy(access: CatalogAccess, input: ShelfAdmitFolderInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
  control?.signal?.throwIfAborted();
  control?.assertCurrent?.();
  if (input.entries.length > SHELF_FOLDER_MAX_ENTRIES) {
    throw shelfErrors.invalid("Folder exceeds the file count limit", { key: "shelf.error.folder-file-count", args: { limit: SHELF_FOLDER_MAX_ENTRIES } });
  }
  const folderName = itemName(input.name);
  for (const entry of input.entries) {
    const raw = entry.relative.replaceAll("\\", "/");
    if (!raw || raw.includes("\0") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || raw.split("/").includes("..")) {
      throw shelfErrors.invalid("Folder entry path escapes the folder", { key: "shelf.error.folder-conflict" });
    }
  }
  const entries = input.entries.map((entry) => ({ ...entry, relative: safeRelative(entry.relative) })).filter((entry) => entry.relative);
  if (!entries.length) throw shelfErrors.empty_file("Folder has no eligible files", { key: "shelf.error.folder-empty" });
  const seen = new Set<string>(), dirs = new Set<string>();
  for (const entry of entries) {
    const parts = entry.relative.split("/");
    if (entry.relative.length > 1000 || seen.has(entry.relative) || parts.some((part) => part.length > 255)) {
      throw shelfErrors.invalid("Folder path is too long or conflicts with another entry", { key: "shelf.error.folder-conflict" });
    }
    seen.add(entry.relative);
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join("/"));
  }
  for (const rel of seen) {
    if (dirs.has(rel)) throw shelfErrors.invalid("Folder path is too long or conflicts with another entry", { key: "shelf.error.folder-conflict" });
  }
  const total = entries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
  // A folder comes in whole, up to the same size as one file: its copies travel to Shelf in one request.
  if (total > MATERIAL_FILE_MAX_BYTES) throw shelfErrors.too_large("Folder exceeds the size limit", { key: "shelf.admit.this-folder-is-over-32" });
  const itemId = newId("item");
  const relative = `files/${itemId}/${diskName(folderName)}`;
  return access.files.write((writer) => {
    const children: ShelfFolderChild[] = [];
    const digests: { relative: string; digest: string }[] = [];
    for (const entry of entries) {
      const bytes = Buffer.from(entry.bytes);
      writer.replaceFileAtomic(within(relative, entry.relative), bytes);
      digests.push({ relative: entry.relative, digest: sha256(bytes) });
      children.push({ relative: entry.relative, name: path.basename(entry.relative), kind: copyKind(entry.relative, entry.mime ?? "", bytes), size_bytes: bytes.byteLength });
    }
    const folderHash = shelfFolderDigest(digests);
    const sensitive = input.sensitive === true || isCredentialPath(folderName) || entries.some((entry) =>
      isCredentialPath(entry.relative) || isCredentialPath(`${folderName}/${entry.relative}`));
    const item: StoredItem = {
      item_id: itemId, group: "material", kind: "folder", name: folderName, relative_path: relative, mime: "inode/directory",
      size_bytes: total, origin_hash: folderHash, copy_hash: folderHash, origin_realpath: null, hidden: false,
      created_at: now(), source_item_id: null, source_item_ids: [], job_id: null, preview_text: null, status: "done",
      failure_reason: null, children, ...(sensitive ? { sensitive: true } : {}),
    };
    const catalog = access.from(writer);
    catalog.items.unshift(item);
    catalog.seeded_sample = true;
    saveCatalog(writer, catalog);
    return publicItem(item);
  });
}

/** A link is captured as a page unless `capture` is false; everything else lands as text. */
export async function admitTextCopy(
  access: CatalogAccess,
  materials: ShelfMaterialPorts,
  body: string,
  title = tryUiText("shelf.items.default-paste-title") ?? "Pasted text",
  capture = true,
  control?: ShelfExecutionControl,
  assertCurrent?: () => void,
  options?: { sensitive?: boolean },
): Promise<ShelfItemRecord> {
  const text = body.trim();
  if (!text) throw shelfErrors.empty_file("Clipboard is empty", { key: "shelf.rows.clipboard-is-empty" });
  assertShelfTextBuffer(text);
  if (isHttpUrl(text) && capture) return (await captureUrlCopy(access, materials, text, control, assertCurrent)).item;
  await beforeShelfEffect(control);
  assertCurrent?.();
  const sensitive = options?.sensitive === true || isCredentialPath(title.trim());
  if (isHttpUrl(text) && !capture) {
    return admitCopy(access, { filename: `${clipLabel({ kind: "url", body: text })}.url`, bytes: Buffer.from(text, "utf8"), mime: "text/uri-list", ...(sensitive ? { sensitive: true } : {}) });
  }
  // The title is kept as given, whole: it becomes the item's name, and only the copy on disk takes a filesystem-safe name.
  const filename = `${title.trim() || "paste"}.md`;
  return admitCopy(access, { filename, bytes: Buffer.from(text, "utf8"), mime: "text/markdown", ...(sensitive ? { sensitive: true } : {}) }, undefined, filename);
}

/** A failed HTTP response shelves the link and carries the site's status back to the caller. */
export async function captureUrlCopy(
  access: CatalogAccess,
  materials: ShelfMaterialPorts,
  url: string,
  control?: ShelfExecutionControl,
  assertCurrent?: () => void,
): Promise<ShelfWebsiteReceipt> {
  await beforeShelfEffect(control);
  assertCurrent?.();
  const page = await captureWebsite(url, materials.readWebsite, { signal: control?.signal, beforeDispatch: async () => { await beforeShelfEffect(control); assertCurrent?.(); } });
  await beforeShelfEffect(control);
  assertCurrent?.();
  const item = await admitCopy(access, { filename: websiteFilename(page.title, page.url), bytes: Buffer.from(page.markdown, "utf8"), mime: WEBSITE_MIME });
  return page.status === undefined ? { item } : { item, status: page.status };
}

export function seedSampleCopy(access: CatalogAccess): Promise<ShelfItemRecord> {
  const filename = sampleFilename();
  const preview = samplePreviewText();
  const bytes = Buffer.from(createExtractablePdf(SAMPLE_PDF_TEXT));
  return access.files.write((writer) => {
    const catalog = access.from(writer);
    const existing = catalog.items.find((item) => item.is_sample === true && item.group === "material" && !item.hidden);
    if (existing) return publicItem(existing);
    return publicItem(shelveItem(writer, catalog, { filename, bytes, mime: "application/pdf" }, filename, bytes, preview, true));
  });
}

export function reuseResultAsMaterial(access: CatalogAccess, itemId: string): Promise<ShelfItemRecord> {
  const item = requireItem(access.read(), itemId);
  if (item.group !== "result") throw shelfErrors.not_result("Only results can be reused as materials", { key: "shelf.error.result-required" });
  if (!item.relative_path) throw shelfErrors.missing_output("Shelf item has no output file", { key: "shelf.error.no-output" });
  const bytes = readShelfCopy(access.files, item.relative_path);
  return admitCopy(access, { filename: item.name, bytes, mime: item.mime, ...(item.sensitive ? { sensitive: true } : {}) }, item.sensitive ? null : item.preview_text);
}

function isFileUrl(text: string): boolean {
  if (!/^file:\/\/\S+$/iu.test(text)) return false;
  try { return new URL(text).protocol === "file:"; }
  catch { return false; }
}

export async function addClipboardEntry(access: CatalogAccess, body: string, options: ShelfClipboardOptions = {}): Promise<ShelfClipboardRecord | null> {
  const text = body.trim();
  if (options.concealed || isConcealedClipboard(options.types ?? []) || !text || isFileUrl(text)) {
    await access.update((catalog) => { catalog.current_clip_id = null; });
    return null;
  }
  assertShelfTextBuffer(text);
  const kind = isHttpUrl(text) ? "url" : "text";
  const fingerprint = clipFingerprint(kind, text);
  let recorded!: ShelfClipboardRecord;
  await access.update((catalog) => {
    const existing = catalog.clipboard.find((entry) => entry.fingerprint === fingerprint);
    recorded = existing
      ? { ...existing, kind, body: text, created_at: now(), fingerprint }
      : { clip_id: newId("clip"), kind, body: text, created_at: now(), fingerprint };
    catalog.clipboard = existing
      ? [recorded, ...catalog.clipboard.filter((entry) => entry.clip_id !== existing.clip_id)]
      : [recorded, ...catalog.clipboard].slice(0, CLIPBOARD_LIMIT);
    catalog.current_clip_id = recorded.clip_id;
  });
  return recorded;
}

export function deleteClipboardEntry(access: CatalogAccess, clipId: string): Promise<void> {
  return access.update((catalog) => {
    if (!catalog.clipboard.some((entry) => entry.clip_id === clipId)) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "shelf.error.clip-missing" });
    catalog.clipboard = catalog.clipboard.filter((entry) => entry.clip_id !== clipId);
    if (catalog.current_clip_id === clipId) catalog.current_clip_id = null;
  });
}

export function clipboardEntryToMaterial(access: CatalogAccess, materials: ShelfMaterialPorts, clipId: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
  const clip = access.read().clipboard.find((entry) => entry.clip_id === clipId);
  if (!clip) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "shelf.error.clip-missing" });
  const assertCurrent = () => {
    const latest = access.read().clipboard.find(entry => entry.clip_id === clipId);
    if (!latest || latest.fingerprint !== clip.fingerprint) throw shelfErrors.item_not_found("Clipboard entry changed before admission", { key: "shelf.error.clip-changed" });
  };
  return admitTextCopy(access, materials, clip.body, undefined, true, control, assertCurrent);
}

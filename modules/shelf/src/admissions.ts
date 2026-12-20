import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { shelfFolderDigest } from "./file-hash.js";
import path from "node:path";
import type {
  ShelfWebsiteReceipt,
  ShelfAdmitFolderInput,
  ShelfAdmitInput,
  ShelfExecutionControl,
  ShelfFolderChild,
  ShelfItemRecord,
  ShelfMaterialPorts,
} from "./contract.js";
import { assertShelfTextBuffer, isHttpUrl } from "./clipboard.js";
import { clipLabel } from "./clip-label.js";
import { now, publicItem, requireItem, saveCatalog, sha256, type ShelfCatalogAccess, type StoredItem } from "./catalog.js";
import { newId } from "./ids.js";
import { within } from "./copy-tree.js";
import { beforeShelfEffect } from "./effect.js";
import { shelfErrors, readShelfCopy } from "./errors.js";
import { extractionText } from "./extract.js";
import { classify, diskName, itemName, safeRelative } from "./item-names.js";
import { SAMPLE_PDF_TEXT, createExtractablePdf } from "./pdf.js";
import { SAMPLE_NAME, shelveItem } from "./shelve.js";
import { captureWebsite, websiteFilename, WEBSITE_MIME } from "./website.js";

/** A folder comes in whole, up to the same 32 MB as one file: its copies travel to Shelf in one request. */
export const SHELF_FOLDER_MAX_BYTES = 32 * 1024 * 1024;
/** R8: Shelf bounds the file entries materialized and copied in one folder admission. */
export const SHELF_FOLDER_MAX_ENTRIES = 10_000;

/** Everything that puts a copy on the shelf: a file, a folder, pasted text, a link, the sample, a result used again as material. */
export class ShelfAdmissions {
  constructor(private readonly access: ShelfCatalogAccess, private readonly materials: ShelfMaterialPorts) {}

  private get files() { return this.access.files; }

  /** Parses only through the Host, then admits the authorized copy without an asynchronous commit gap. */
  async admitFile(input: ShelfAdmitInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
    if (input.reference_only === true) {
      await beforeShelfEffect(control);
      return this.admit(input, null);
    }
    const raw = input.bytes;
    if (!raw?.byteLength) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
    if (raw.byteLength > 32 * 1024 * 1024) throw shelfErrors.too_large("File exceeds the 32 MB limit", { key: "workbench.shelf.error.file-too-large", args: { limit: 32 } });
    await beforeShelfEffect(control);
    const sensitive = input.sensitive === true || isCredentialPath(input.filename);
    let preview: string | undefined;
    if (!sensitive && classify(input.filename, input.mime ?? "") === "pdf" && this.materials.extract) {
      try {
        const extracted = await this.materials.extract({ file_name: "preview.pdf", bytes: raw },
          { signal: control?.signal, pdfMode: "text", limits: { maxBytes: 32 * 1024 * 1024, maxCharacters: 20_000 } });
        preview = extracted.text ? extractionText(extracted) : undefined;
      } catch { control?.signal?.throwIfAborted(); /* A preview failure does not reject the person's original copy. */ }
    }
    await beforeShelfEffect(control);
    return this.admit(input, sensitive ? null : preview);
  }

  /**
   * Stores a copy whose derived preview has already been prepared. The check, the file and the catalog row land in one write.
   * `name` is the item's name in full: a file's own name by default, or the title the person typed for pasted text.
   */
  async admit(input: ShelfAdmitInput, preparedPreview?: string | null, name = itemName(input.filename)): Promise<ShelfItemRecord> {
    return this.files.write((writer) => {
      const catalog = this.access.from(writer);
      // A retry returns the existing copy, preserving any user edits. Hidden copies
      // can be explicitly received again; deleted copies are new admissions.
      if (input.artifact_source) {
        const source = input.artifact_source;
        if (!isUuid(source.reference?.version_uuid)) throw shelfErrors.invalid("Artifact source has no valid version UUID", { key: "common.error.invalid" });
        const originalIndex = catalog.items.findIndex(item => item.artifact_source?.project_id === source.project_id
          && item.artifact_source.reference.version_uuid === source.reference.version_uuid);
        const original = originalIndex >= 0 ? catalog.items[originalIndex] : undefined;
        if (original) {
          if (original.artifact_source!.content_hash !== source.content_hash) throw shelfErrors.source_conflict("Artifact content differs for the same version", { key: "workbench.shelf.error.artifact-conflict" });
          if (!writer.stat(original.relative_path)) throw shelfErrors.missing_output("Previously received copy is missing", { key: "workbench.shelf.error.received-copy-missing" });
          let updated = original;
          let changed = false;
          if (original.hidden) {
            updated = { ...updated, hidden: false };
            changed = true;
          }
          if (source.project_path && original.artifact_source!.project_path !== source.project_path) {
            updated = { ...updated, artifact_source: { ...original.artifact_source!, project_path: source.project_path } };
            changed = true;
          }
          if (changed) {
            catalog.items[originalIndex] = updated;
            saveCatalog(writer, catalog);
          }
          return publicItem({ ...updated, hidden: false });
        }
      }
      if (input.reference_only === true) {
        return publicItem(shelveItem(writer, catalog, input, name, Buffer.alloc(0), null));
      }
      if (!input.bytes) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
      const bytes = Buffer.from(input.bytes);
      if (!bytes.byteLength) throw shelfErrors.empty_file("File has no content", { key: "shelf.preview.empty-file" });
      if (bytes.byteLength > 32 * 1024 * 1024) throw shelfErrors.too_large("File exceeds the 32 MB limit", { key: "workbench.shelf.error.file-too-large", args: { limit: 32 } });
      return publicItem(shelveItem(writer, catalog, input, name, bytes, preparedPreview));
    });
  }

  /**
   * A folder comes in whole: every file keeps its place under one shelf item.
   * The directory shows the children inline, never a second file browser.
   */
  async admitFolder(input: ShelfAdmitFolderInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    if (input.entries.length > SHELF_FOLDER_MAX_ENTRIES) {
      throw shelfErrors.invalid("Folder exceeds the file count limit", { key: "workbench.shelf.error.folder-file-count", args: { limit: SHELF_FOLDER_MAX_ENTRIES } });
    }
    const folderName = itemName(input.name);
    for (const entry of input.entries) {
      const raw = entry.relative.replaceAll("\\", "/");
      if (!raw || raw.includes("\0") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || raw.split("/").includes("..")) {
        throw shelfErrors.invalid("Folder entry path escapes the folder", { key: "workbench.shelf.error.folder-conflict" });
      }
    }
    const entries = input.entries
      .map((entry) => ({ ...entry, relative: safeRelative(entry.relative) }))
      .filter((entry) => entry.relative);
    if (!entries.length) throw shelfErrors.empty_file("Folder has no eligible files", { key: "workbench.shelf.error.folder-empty" });
    const seen = new Set<string>();
    const dirs = new Set<string>();
    for (const entry of entries) {
      if (entry.relative.length > 1000 || seen.has(entry.relative)) {
        throw shelfErrors.invalid("Folder path is too long or conflicts with another entry", { key: "workbench.shelf.error.folder-conflict" });
      }
      seen.add(entry.relative);
      const parts = entry.relative.split("/");
      if (parts.some((part) => part.length > 255)) {
        throw shelfErrors.invalid("Folder path is too long or conflicts with another entry", { key: "workbench.shelf.error.folder-conflict" });
      }
      for (let i = 1; i < parts.length; i += 1) {
        dirs.add(parts.slice(0, i).join("/"));
      }
    }
    for (const rel of seen) {
      if (dirs.has(rel)) {
        throw shelfErrors.invalid("Folder path is too long or conflicts with another entry", { key: "workbench.shelf.error.folder-conflict" });
      }
    }
    const total = entries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
    if (total > SHELF_FOLDER_MAX_BYTES) throw shelfErrors.too_large("Folder exceeds the 32 MB limit", { key: "workbench.desktop-shelf.folder-too-large" });
    const itemId = newId("item");
    const relative = `files/${itemId}/${diskName(folderName)}`;
    return this.files.write((writer) => {
      const children: ShelfFolderChild[] = [];
      const digests: {relative:string;digest:string}[] = [];
      for (const entry of entries) {
        const bytes = Buffer.from(entry.bytes);
        writer.replaceFileAtomic(within(relative, entry.relative), bytes);
        digests.push({relative:entry.relative,digest:sha256(bytes)});
        children.push({
          relative: entry.relative,
          name: path.basename(entry.relative),
          kind: classify(entry.relative, entry.mime ?? ""),
          size_bytes: bytes.byteLength,
        });
      }
      const folderHash = shelfFolderDigest(digests);
      const sensitive = input.sensitive === true || isCredentialPath(folderName) || entries.some((entry) =>
        isCredentialPath(entry.relative) || isCredentialPath(`${folderName}/${entry.relative}`));
      const item: StoredItem = {
        item_id: itemId,
        group: "material",
        kind: "folder",
        name: folderName,
        relative_path: relative,
        mime: "inode/directory",
        size_bytes: total,
        origin_hash: folderHash,
        copy_hash: folderHash,
        origin_realpath: null,
        hidden: false,
        created_at: now(),
        source_item_id: null,
        source_item_ids: [],
        job_id: null,
        preview_text: null,
        status: "done",
        failure_reason: null,
        children,
        ...(sensitive ? { sensitive: true } : {}),
      };
      const catalog = this.access.from(writer);
      catalog.items.unshift(item);
      catalog.seeded_sample = true;
      saveCatalog(writer, catalog);
      return publicItem(item);
    });
  }

  /**
   * A link is captured as a page unless the caller asks for the link itself
   * (`capture: false`); everything else lands as text.
   */
  admitText(body: string, title?: string, capture = true, control?: ShelfExecutionControl, assertCurrent?: () => void, options?: { sensitive?: boolean }): Promise<ShelfItemRecord> {
    return this.admitCapturedText(body, title ?? (tryUiText("shelf.items.default-paste-title") ?? "Pasted text"), capture, control, assertCurrent, options);
  }

  private async admitCapturedText(body: string, title: string, capture: boolean, control?: ShelfExecutionControl, assertCurrent?: () => void, options?: { sensitive?: boolean }): Promise<ShelfItemRecord> {
    const text = body.trim();
    if (!text) throw shelfErrors.empty_file("Clipboard is empty", { key: "shelf.rows.clipboard-is-empty" });
    assertShelfTextBuffer(text);
    if (isHttpUrl(text) && capture) return (await this.captureUrl(text, control, assertCurrent)).item;
    await beforeShelfEffect(control);
    assertCurrent?.();
    const sensitive = options?.sensitive === true || isCredentialPath(title.trim());
    if (isHttpUrl(text) && !capture) {
      return this.admit({
        filename: `${clipLabel({ kind: "url", body: text })}.url`,
        bytes: Buffer.from(text, "utf8"),
        mime: "text/uri-list",
        ...(sensitive ? { sensitive: true } : {}),
      });
    }
    // The title is kept as given, whole: it becomes the item's name, and only the copy on disk takes a filesystem-safe name.
    const filename = `${title.trim() || "paste"}.md`;
    return this.admit({ filename, bytes: Buffer.from(text, "utf8"), mime: "text/markdown", ...(sensitive ? { sensitive: true } : {}) }, undefined, filename);
  }

  /** A failed HTTP response shelves the link and carries the site's status back to the caller. */
  async captureUrl(url: string, control?: ShelfExecutionControl, assertCurrent?: () => void): Promise<ShelfWebsiteReceipt> {
    await beforeShelfEffect(control);
    assertCurrent?.();
    const page = await captureWebsite(url, this.materials.readWebsite, { signal: control?.signal, beforeDispatch: async () => { await beforeShelfEffect(control); assertCurrent?.(); } });
    await beforeShelfEffect(control);
    assertCurrent?.();
    const item = await this.admit({
      filename: websiteFilename(page.title, page.url),
      bytes: Buffer.from(page.markdown, "utf8"),
      mime: WEBSITE_MIME,
    });
    return page.status === undefined ? { item } : { item, status: page.status };
  }

  async seedSample(): Promise<ShelfItemRecord> {
    const bytes = Buffer.from(createExtractablePdf(SAMPLE_PDF_TEXT));
    return this.files.write((writer) => {
      const catalog = this.access.from(writer);
      const existing = catalog.items.find((item) => item.name === SAMPLE_NAME && item.group === "material" && !item.hidden);
      if (existing) return publicItem(existing);
      return publicItem(shelveItem(writer, catalog, { filename: SAMPLE_NAME, bytes, mime: "application/pdf" }, SAMPLE_NAME, bytes, SAMPLE_PDF_TEXT));
    });
  }

  async useAsMaterial(itemId: string): Promise<ShelfItemRecord> {
    const item = requireItem(this.access.read(), itemId);
    if (item.group !== "result") throw shelfErrors.not_result("Only results can be reused as materials", { key: "workbench.shelf.error.result-required" });
    if (!item.relative_path) throw shelfErrors.missing_output("Shelf item has no output file", { key: "workbench.shelf.error.no-output" });
    const bytes = readShelfCopy(this.files, item.relative_path);
    return this.admit(
      { filename: item.name, bytes, mime: item.mime, ...(item.sensitive ? { sensitive: true } : {}) },
      item.sensitive ? null : item.preview_text,
    );
  }
}

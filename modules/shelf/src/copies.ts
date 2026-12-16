import path from "node:path";
import type { ShelfItemRecord, ShelfMaterialPorts } from "./contract.js";
import { publicItem, requireItem, saveCatalog, sha256, type ShelfCatalogAccess } from "./catalog.js";
import { SHELF_TEXT_MAX_CHARACTERS } from "./action-schema.js";
import { removeShelfTree, safeInside, safeShelfChild, within } from "./copy-tree.js";
import { readShelfCopy, shelfErrors } from "./errors.js";
import { diskName, isEditableShelfItem, mimeFor, previewFor } from "./item-names.js";
import { assertNotBusy } from "./job-registry.js";

/** What happens to a copy already on the shelf: read it, hide it, register its original, edit it, delete it. */
export class ShelfCopies {
  constructor(private readonly access: ShelfCatalogAccess, private readonly materials: ShelfMaterialPorts) {}

  private get files() { return this.access.files; }

  /** Read one file inside a staged folder. */
  readChild(itemId: string, relative: string): { name: string; mime: string; bytes: Buffer } {
    const item = requireItem(this.access.read(), itemId);
    if (item.kind !== "folder") throw shelfErrors.item_not_found("Shelf item is not a folder", { key: "workbench.shelf.error.not-folder" });
    const child = item.children.find((entry) => entry.relative === relative);
    if (!child) throw shelfErrors.item_not_found("Folder member not found", { key: "workbench.shelf.error.child-missing" });
    return { name: child.name, mime: mimeFor(child.kind, child.name), bytes: readShelfCopy(this.files, within(item.relative_path, child.relative)) };
  }

  readFile(itemId: string): { item: ShelfItemRecord; bytes: Buffer } {
    const item = requireItem(this.access.read(), itemId);
    if (!item.relative_path) throw shelfErrors.missing_output("Shelf item has no output file", { key: "workbench.shelf.error.no-output" });
    return { item: publicItem(item), bytes: readShelfCopy(this.files, item.relative_path) };
  }

  async hide(itemId: string): Promise<void> {
    await this.access.update((catalog) => {
      const item = requireItem(catalog, itemId);
      item.hidden = true;
    });
  }

  /**
   * Registers the file the person handed in with this copy, so a job can compare it first. Only the platform holds the path, offered
   * by the request that brought the copy; a folder or a result has no original to register.
   */
  async claimOriginal(itemId: string): Promise<void> {
    const item = requireItem(this.access.read(), itemId);
    if (item.group !== "material" || item.kind === "folder") throw shelfErrors.invalid("Only a single admitted file can have an original", { key: "workbench.shelf.error.original-single-file" });
    if (!this.materials.claimOriginal) throw shelfErrors.invalid("Original file registration unavailable", { key: "workbench.shelf.error.original-unavailable" });
    await this.materials.claimOriginal(itemId);
  }

  async deleteCopy(itemId: string): Promise<void> {
    const current = this.access.read();
    assertNotBusy(current, requireItem(current, itemId).item_id, this.access.root);
    // The registration goes first: a copy whose deletion is then refused only loses its 原件已变 check, never keeps a dangling path.
    await this.materials.releaseOriginal?.(itemId);
    await this.files.write((writer) => {
      const catalog = this.access.from(writer);
      const item = requireItem(catalog, itemId);
      assertNotBusy(catalog, item.item_id, this.access.root);
      const itemDir = safeShelfChild("files", item.item_id);
      const copyDir = item.relative_path ? safeInside("files", path.posix.dirname(item.relative_path)) : null;
      const relatedJobIds = new Set<string>();
      if (item.job_id) relatedJobIds.add(item.job_id);
      for (const job of catalog.jobs) {
        if (job.item_id === item.item_id || job.item_ids.includes(item.item_id) || job.result_item_id === item.item_id) {
          relatedJobIds.add(job.job_id);
        }
      }
      const jobDirs = [...relatedJobIds].map((jobId) => safeShelfChild("jobs", jobId));
      catalog.items = catalog.items.filter((entry) => entry.item_id !== itemId);
      saveCatalog(writer, catalog);
      removeShelfTree(writer, itemDir);
      if (copyDir && copyDir !== itemDir && !copyDir.startsWith(`${itemDir}/`)) {
        removeShelfTree(writer, copyDir);
      }
      for (const jobDir of jobDirs) {
        removeShelfTree(writer, jobDir);
      }
      this.access.collectLocal(writer);
    });
  }

  async writeCopy(itemId: string, text: string, expectedContentHash?: string): Promise<ShelfItemRecord> {
    // L5-16: Shelf text copy edit is held whole in memory and written atomically (2M chars / 32 MiB ceiling).
    if (text.length > SHELF_TEXT_MAX_CHARACTERS) throw shelfErrors.too_large("Edited copy exceeds the Shelf character limit", { key: "workbench.shelf.error.text-too-long", args: { limit: SHELF_TEXT_MAX_CHARACTERS } });
    const bytes = Buffer.from(text, "utf8");
    if (bytes.byteLength > 32 * 1024 * 1024) throw shelfErrors.too_large("File exceeds the 32 MB limit", { key: "workbench.shelf.error.file-too-large", args: { limit: 32 } });
    return this.files.write((writer) => {
      const catalog = this.access.from(writer);
      const item = requireItem(catalog, itemId);
      if (item.hidden) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      if (!isEditableShelfItem(item)) throw shelfErrors.not_text("Shelf item is not editable text", { key: "workbench.shelf.error.not-editable" });
      if (text.includes("\0")) throw shelfErrors.not_text("Shelf item is not editable text", { key: "workbench.shelf.error.not-editable" });
      if (!item.relative_path) throw shelfErrors.missing_output("Shelf item has no output file", { key: "workbench.shelf.error.no-output" });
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
      item.relative_path = relative;
      item.copy_hash = digest;
      item.size_bytes = bytes.byteLength;
      item.preview_text = item.sensitive ? null : previewFor(item.kind, bytes);
      saveCatalog(writer, catalog);
      return publicItem(item);
    });
  }
}

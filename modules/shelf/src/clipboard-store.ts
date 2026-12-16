import type { ShelfClipboardOptions } from "./action-schema.js";
import type { ShelfClipboardRecord, ShelfExecutionControl, ShelfItemRecord } from "./contract.js";
import type { ShelfAdmissions } from "./admissions.js";
import { now, type ShelfCatalogAccess } from "./catalog.js";
import { newId } from "./ids.js";
import { assertShelfTextBuffer, clipFingerprint, isConcealedClipboard, isHttpUrl } from "./clipboard.js";
import { shelfErrors } from "./errors.js";

// R8 product preset (#2866, CQ §4.5): bounded clipboard history, newest first.
export const CLIPBOARD_LIMIT = 10;

function isFileUrl(text: string): boolean {
  if (!/^file:\/\/\S+$/iu.test(text)) return false;
  try { return new URL(text).protocol === "file:"; }
  catch { return false; }
}

/** The clipboard history kept in the catalog, and the step that turns one entry into a material. */
export class ShelfClipboard {
  constructor(private readonly access: ShelfCatalogAccess, private readonly admissions: ShelfAdmissions) {}

  async add(
    body: string,
    options: ShelfClipboardOptions = {},
  ): Promise<ShelfClipboardRecord | null> {
    if (options.concealed || isConcealedClipboard(options.types ?? [])) {
      await this.access.update((catalog) => {
        catalog.current_clip_id = null;
      });
      return null;
    }
    const text = body.trim();
    if (!text || isFileUrl(text)) {
      await this.access.update((catalog) => {
        catalog.current_clip_id = null;
      });
      return null;
    }
    assertShelfTextBuffer(text);
    const kind = isHttpUrl(text) ? "url" : "text";
    const fingerprint = clipFingerprint(kind, text);
    let recorded: ShelfClipboardRecord | null = null;
    await this.access.update((catalog) => {
      const existing = catalog.clipboard.find((entry) => entry.fingerprint === fingerprint);
      if (existing) {
        const moved: ShelfClipboardRecord = {
          ...existing,
          kind,
          body: text,
          created_at: now(),
          fingerprint,
        };
        catalog.clipboard = [moved, ...catalog.clipboard.filter((entry) => entry.clip_id !== existing.clip_id)];
        catalog.current_clip_id = moved.clip_id;
        recorded = moved;
        return;
      }
      const clip: ShelfClipboardRecord = {
        clip_id: newId("clip"),
        kind,
        body: text,
        created_at: now(),
        fingerprint,
      };
      catalog.clipboard = [clip, ...catalog.clipboard].slice(0, CLIPBOARD_LIMIT);
      catalog.current_clip_id = clip.clip_id;
      recorded = clip;
    });
    if (!recorded) throw shelfErrors.empty_file("Clipboard is empty", { key: "shelf.rows.clipboard-is-empty" });
    return recorded;
  }

  async remove(clipId: string): Promise<void> {
    await this.access.update((catalog) => {
      const exists = catalog.clipboard.some((entry) => entry.clip_id === clipId);
      if (!exists) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "workbench.shelf.error.clip-missing" });
      catalog.clipboard = catalog.clipboard.filter((entry) => entry.clip_id !== clipId);
      if (catalog.current_clip_id === clipId) catalog.current_clip_id = null;
    });
  }

  async toMaterial(clipId: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> {
    const clip = this.access.read().clipboard.find((entry) => entry.clip_id === clipId);
    if (!clip) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "workbench.shelf.error.clip-missing" });
    const assertCurrent = () => {
      const latest = this.access.read().clipboard.find(entry => entry.clip_id === clipId);
      if (!latest || latest.fingerprint !== clip.fingerprint) throw shelfErrors.item_not_found("Clipboard entry changed before admission", { key: "workbench.shelf.error.clip-changed" });
    };
    return this.admissions.admitText(clip.body, undefined, true, control, assertCurrent);
  }
}

import { renderBar } from "./bar.js";
import { isEditable, itemById, stageBusy } from "./model.js";
import { readFullText, paintPreview } from "./preview.js";
import { post } from "./request.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SHELF_WRITE_BODY_BYTES } from "../../contract.js";
import type { ShelfPage, SnapshotAnswer } from "./types.js";

const uiText = globalThis.t;

function editBody(text: string, hash: string) {
  const body = { text, expected_content_hash: hash };
  if (new TextEncoder().encode(JSON.stringify(body)).length > SHELF_WRITE_BODY_BYTES) {
    throw new Error(uiText.text("shelf.edit.json-buffer-limit", { bytes: SHELF_WRITE_BODY_BYTES }));
  }
  return body;
}

/** Saves the copy being edited; saves go one after another, and a failure stays on the page with the typed text. */
export async function saveCopy(page: ShelfPage, id: string | undefined, text: string): Promise<void> {
  if (!id) return;
  const base = page.editBase;
  const next = page.editWrites.catch(() => undefined).then(async () => {
    if (base?.id === id && base.text === text) return;
    const payload = await post<SnapshotAnswer & { content_hash: string }>(page, "/items/" + encodeURIComponent(id) + "/edit", editBody(text, base?.id === id ? base.hash : ""));
    if (base?.id === id) { base.hash = payload.content_hash; base.text = text; }
    return payload;
  });
  page.editWrites = next;
  try {
    const payload = await next;
    if (!payload) return;
    page.snapshot = payload.snapshot;
    page.loadVersion++;
    page.textVersion++;
    page.textCache.clear();
    page.textCache.set(id, text);
    if (page.selected?.item_id !== id) return;
    page.selected = itemById(page, id) || payload.item || page.selected;
    const status = page.preview.querySelector<HTMLElement>("[data-shelf-edit-status]");
    if (status) status.hidden = true;
  } catch (error) {
    if (!page.lifetime.alive) return;
    const status = page.preview.querySelector<HTMLElement>("[data-shelf-edit-status]");
    if (page.selected?.item_id === id && status && !isAbort(error)) {
      status.hidden = false;
      status.dataset.mwState = "failed";
      const retry = () => { if (page.selected?.item_id === id) void flushEdit(page).catch(() => {}); };
      molisWorkRequest.show(status, error, uiText.text("shelf.request.shelf-request-failed"), { retry, retry_save: retry });
      status.prepend(uiText.text("shelf.edit.the-copy-was-not-saved"), " ");
    }
    throw error;
  }
}

export async function flushEdit(page: ShelfPage): Promise<void> {
  if (page.editTimer) {
    page.lifetime.clearTimeout(page.editTimer);
    page.editTimer = 0;
  }
  if (!page.editing || !page.selected) return;
  const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
  if (editor) await saveCopy(page, page.selected.item_id, editor.value);
}

export async function stopEdit(page: ShelfPage): Promise<void> {
  await flushEdit(page);
  page.editing = false;
  paintPreview(page);
}

export async function startEdit(page: ShelfPage): Promise<void> {
  const item = page.selected;
  if (!item || !isEditable(item) || stageBusy(page) || page.editLoading) return;
  page.editLoading = true;
  const button = page.bench.querySelector<HTMLButtonElement>("[data-shelf-edit]");
  if (button) button.disabled = true;
  try {
    const text = await readFullText(page, item, true);
    if (page.selected?.item_id !== item.item_id || page.selClip) return;
    editBody(text, page.editBase?.hash ?? "");
    page.editDraft = text;
    page.editing = true;
    paintPreview(page);
  } catch (error) {
    if (!page.lifetime.alive) return;
    if (!isAbort(error)) page.stickyHint = { error };
    renderBar(page, page.lastBarKind);
  } finally {
    page.editLoading = false;
    if (button) button.disabled = false;
  }
}

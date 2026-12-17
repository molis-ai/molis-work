import { renderBar } from "./bar.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { flushEdit } from "./edit.js";
import { batch, clipById, hasFile, itemById } from "./model.js";
import { download } from "./preview.js";
import { post } from "./request.js";
import { applySnapshot } from "./snapshot.js";
import type { Item, ShelfPage, SnapshotAnswer } from "./types.js";

const uiText = globalThis.t;

/** A line in the bar's hint; with `ms` it goes away by itself. */
export function say(page: ShelfPage, text: string, ms?: number): void {
  page.stickyHint = text;
  renderBar(page, page.lastBarKind);
  if (!ms) return;
  page.lifetime.timeout(() => {
    if (page.stickyHint !== text) return;
    page.stickyHint = "";
    renderBar(page, page.lastBarKind);
  }, ms);
}

function clipButton(page: ShelfPage, id: string): HTMLElement | null {
  return page.directory.querySelector(`[data-shelf-clip="${CSS.escape(id)}"] [data-shelf-row-action=copy]`);
}

function copyClip(button: HTMLElement, text: string): Promise<boolean> {
  return window.molisCopy!(button, text, { done: uiText.text("shelf.clips.copied"), failed: uiText.text("shelf.clips.could-not-copy") });
}

export async function makeClipCurrent(page: ShelfPage, clipId: string, button: HTMLElement): Promise<void> {
  const clip = clipById(page, clipId);
  if (!clip || !await copyClip(button, clip.body)) return;
  const payload = await post<SnapshotAnswer>(page, "/clipboard", { text: clip.body });
  page.selected = null;
  page.selection.clear();
  page.selClip = payload.clip || (payload.snapshot.clipboard || []).find((item) => item.clip_id === clipId) || clip;
  page.clipSelection = new Set([page.selClip.clip_id]);
  // Making a clip current reorders the list. Keep the live feedback on the same clip.
  const focused = document.activeElement === button;
  applySnapshot(page, payload.snapshot);
  clipButton(page, clipId)?.replaceWith(button);
  if (focused) button.focus({ preventScroll: true });
}

export async function copyFiles(page: ShelfPage, picked: readonly Item[]): Promise<void> {
  await flushEdit(page);
  const files = picked.map(item => itemById(page, item.item_id)).filter(hasFile);
  const native = page.host.nativeFiles?.copy(files.map((item) => item.relative_path));
  if (native) {
    await native;
    say(page, uiText.text("shelf.clips.copied"), 2500);
    return;
  }
  // A browser cannot place file URLs on the macOS pasteboard.
  for (const item of files) download(page, item);
  say(page, uiText.text("shelf.clips.copy-downloaded-the-desktop-app"));
}

export async function copyShelfItem(page: ShelfPage, id: string): Promise<void> {
  const item = itemById(page, id);
  if (item) await copyFiles(page, [item]);
}

/** Puts clips on the shelf as materials, one after another; a partial add says how many went in. */
export async function joinClips(page: ShelfPage, ids: readonly string[]): Promise<void> {
  let lastId = "";
  let done = 0;
  let next = page.snapshot;
  try {
    for (const id of ids) {
      const payload = await post<SnapshotAnswer>(page, "/clipboard/" + encodeURIComponent(id) + "/material");
      lastId = payload.item?.item_id || lastId;
      next = payload.snapshot;
      done += 1;
    }
  } catch (error) {
    if (done) (error as Error).message = uiText.text("shelf.clips.done-added-the-rest-could", { done, reason: messageOf(error) });
    throw error;
  } finally {
    if (done) {
      page.selClip = null;
      page.clipSelection = new Set();
      applySnapshot(page, next, lastId);
    }
  }
}

/** Takes the text on the clipboard onto the shelf, as a clip and as a material. */
export async function shelveClipboard(page: ShelfPage): Promise<void> {
  const pasted = (await (page.host.pickMaterialText ? page.host.pickMaterialText() : navigator.clipboard.readText().catch(() => "")))?.trim();
  if (!pasted || /^file:/i.test(pasted)) return;
  const recorded = await post<SnapshotAnswer>(page, "/clipboard", { text: pasted });
  page.snapshot = recorded.snapshot;
  const admitted = await post<SnapshotAnswer>(page, "/items", { text: pasted }, "text");
  applySnapshot(page, admitted.snapshot, admitted.item?.item_id);
}

export async function copySelection(page: ShelfPage): Promise<void> {
  if (page.selClip) {
    const button = clipButton(page, page.selClip.clip_id);
    if (button) await copyClip(button, page.selClip.body);
    return;
  }
  const picked = batch(page).filter(hasFile);
  if (picked.length) await copyFiles(page, picked);
}

import { SHELF_PLUGIN_ID } from "../../contract.js";
import { admitFiles, copySelection, shelveClipboard } from "./admit.js";
import { fillConfirm } from "./confirm.js";
import { selectClip, selectItem } from "./controls.js";
import { closest, post } from "./dom.js";
import { beginSelection, isChildPreview, isConcealed, matchesPanelKey, renderBar, showHintFailure, stageBusy, type ShelfPage, type Snapshot, type SnapshotAnswer } from "./model.js";
import { flushEdit, focusEditor, turnSlide } from "./preview.js";
import { applySnapshot, stopEdit, followElsewhere, load } from "./rows.js";

const uiText = globalThis.t;

const INPUTS = "input, textarea, [contenteditable=true]";

const isExternalFileDrag = (event: Event): boolean => Boolean((event as DragEvent).dataTransfer?.types.includes("Files"));
const shelfDropSelector = `[data-shelf], [data-plugin-section="${SHELF_PLUGIN_ID}"]`;
const insideShelfDrop = (event: Event): boolean => Boolean(closest(event, shelfDropSelector));

function dropFiles(page: ShelfPage, event: Event): Promise<void> {
  const transfer = (event as DragEvent).dataTransfer!;
  const entries = [...transfer.items].map(item => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => !!entry);
  return admitFiles(page, entries.some(entry => entry.isDirectory) ? entries : [...transfer.files]);
}

async function pasteIntoShelf(page: ShelfPage, event: Event): Promise<void> {
  const data = (event as ClipboardEvent).clipboardData;
  if (closest(event, INPUTS + ",dialog") || !data) return;
  const types = [...data.types];
  if (isConcealed(types)) return;
  event.preventDefault();
  try {
    if (data.files?.length) { await admitFiles(page, [...data.files]); return; }
    const text = (data.getData("text/plain") || data.getData("text/uri-list") || "").trim();
    if (!text) return;
    const recorded = await post<SnapshotAnswer>(page, "/clipboard", { text, types });
    if (!recorded.clip) { applySnapshot(page, recorded.snapshot); return; }
    page.snapshot = recorded.snapshot;
    const admitted = await post<SnapshotAnswer>(page, "/items", { text }, "text");
    applySnapshot(page, admitted.snapshot, admitted.item?.item_id);
  } catch (error) {
    showHintFailure(page, error);
  }
}

/** ↑↓ walk the group you are standing in; focus never jumps to another group. */
async function walkList(page: ShelfPage, event: KeyboardEvent): Promise<void> {
  const step = event.key === "ArrowUp" ? -1 : 1;
  const query = (page.search?.value || "").trim().toLowerCase();
  const visible = <T,>(entries: readonly T[], text: (entry: T) => string): T[] => entries.filter((entry) => !query || text(entry).toLowerCase().includes(query));
  if (page.selClip) {
    const clips = visible(page.snapshot.clipboard || [], (clip) => clip.body);
    const index = clips.findIndex((clip) => clip.clip_id === page.selClip?.clip_id);
    const next = clips[Math.min(Math.max(index + step, 0), clips.length - 1)];
    if (next) { event.preventDefault(); await selectClip(page, next.clip_id); }
    return;
  }
  const rows = visible(page.selected?.group === "result" ? (page.snapshot.results || []) : (page.snapshot.materials || []), (item) => String(item.name || ""));
  const index = rows.findIndex((item) => item.item_id === page.selected?.item_id);
  const next = rows[index < 0 ? 0 : Math.min(Math.max(index + step, 0), rows.length - 1)];
  if (next) { event.preventDefault(); await selectItem(page, next.item_id); }
}

async function deleteSelection(page: ShelfPage, editor?: HTMLTextAreaElement): Promise<void> {
  try {
    if (page.clipSelection.size) {
      const ids = [...page.clipSelection];
      if (!await page.host.confirm({ title: uiText.text("shelf.rows.delete-clips", { count: ids.length }), tone: "danger", confirmLabel: uiText.text("shelf.rows.delete-entry") })) return;
      page.stickyHint = "";
      let next: Snapshot | undefined;
      // The ones already gone leave the list, also when a later one could not be deleted.
      try { for (const id of ids) next = (await post<SnapshotAnswer>(page, "/clipboard/" + encodeURIComponent(id) + "/delete")).snapshot; }
      finally { if (next) applySnapshot(page, next); }
    } else if (page.selected) {
      page.stickyHint = "";
      const hidden = await post<SnapshotAnswer>(page, "/items/" + encodeURIComponent(page.selected.item_id) + "/hide");
      if (editor?.isConnected) page.editing = false;
      applySnapshot(page, hidden.snapshot);
    }
  } catch (error) {
    showHintFailure(page, error);
  }
}

async function keydown(page: ShelfPage, event: KeyboardEvent): Promise<void> {
  if (page.bench.hidden || event.defaultPrevented || event.isComposing || closest(event, "dialog")) return;
  if (page.bench.querySelector("[data-shelf-more-menu]:popover-open")) return;
  if (matchesPanelKey(page, event, "hide") && page.editing) {
    event.preventDefault();
    try { await stopEdit(page); } catch { focusEditor(page); }
    return;
  }
  if (closest(event, INPUTS + ",select,.mw-media-zoom")) return;
  if (page.editing) {
    if (!matchesPanelKey(page, event, "delete")) return;
    event.preventDefault();
    const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
    if (!editor || editor.readOnly) return;
    const id = page.selected?.item_id;
    // Save before hiding, but keep the editor until the hide itself succeeds.
    editor.readOnly = true;
    try {
      await flushEdit(page);
      if (id && page.selected?.item_id === id && page.lifetime.alive && editor.isConnected) await deleteSelection(page, editor);
    } catch { editor.focus(); }
    finally { editor.readOnly = false; }
    return;
  }
  if (stageBusy(page)) return;
  if (page.bench.dataset.expanded === "true" && event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    page.bench.querySelector<HTMLButtonElement>("[data-shelf-collapse]")!.click();
    return;
  }
  if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && page.bench.querySelector("[data-shelf-pager]:not([hidden])")) {
    event.preventDefault();
    turnSlide(page, event.key === "ArrowRight" ? 1 : -1);
    return;
  }
  if (page.bench.dataset.expanded === "true" && (event.key === "ArrowUp" || event.key === "ArrowDown")) { await walkList(page, event); return; }
  if (isChildPreview(page)) return;
  if (matchesPanelKey(page, event, "copy")) {
    event.preventDefault();
    try {
      await copySelection(page);
    } catch (error) {
      showHintFailure(page, error);
    }
    return;
  }
  if (matchesPanelKey(page, event, "paste")) {
    // ⌘V still arrives as a paste event; anything else has to read the clipboard itself.
    if (event.code === "KeyV" && event.metaKey) return;
    event.preventDefault();
    try { await shelveClipboard(page); }
    catch (error) { showHintFailure(page, error); }
    return;
  }
  if (!matchesPanelKey(page, event, "delete")) return;
  event.preventDefault();
  await deleteSelection(page);
}

/** A file drag over the shelf marks its drop zones. */
function markDrop(page: ShelfPage, on: boolean): void {
  page.bench.classList.toggle("is-drop", on);
  page.stage.classList.toggle("is-drop", on);
  page.directory.classList.toggle("is-drop", on);
  document.querySelectorAll("[data-shelf-drop]").forEach((node) => node.setAttribute("aria-hidden", on ? "false" : "true"));
}

/** The page-level events that put things on the shelf or move around it: dropped files, paste, and the panel's keys. */
export function installDocument(page: ShelfPage): void {
  const { lifetime, bench } = page;
  // The page's drop-zone program says when a file drag is over Shelf's directory or page and when it has really left.
  window.molisDropZone?.(shelfDropSelector, (on) => markDrop(page, on), (types) => !bench.hidden && types.includes("Files"));
  const accepts = (event: Event): boolean => !bench.hidden && isExternalFileDrag(event) && insideShelfDrop(event);
  lifetime.listen(document, "dragenter", (event) => { if (accepts(event)) event.preventDefault(); });
  lifetime.listen(document, "dragover", (event) => {
    const transfer = (event as DragEvent).dataTransfer;
    if (!accepts(event) || !transfer) return;
    event.preventDefault();
    transfer.dropEffect = "copy";
  });
  lifetime.listen(document, "drop", async (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    await dropFiles(page, event);
  });
  lifetime.listen(document, "paste", async (event) => {
    if (!bench.hidden) await pasteIntoShelf(page, event);
  });
  lifetime.listen(document, "keydown", (event) => keydown(page, event as KeyboardEvent));
}

/** Messages other pages leave for this one: open an item, a notice for the hint, a refresh. */
export function installPageEvents(page: ShelfPage): void {
  const { lifetime, bench } = page;
  lifetime.listen(bench, "molis-work:select-item", async (event) => {
    const { itemId: id, page: position } = (event as CustomEvent<{ itemId?: string; page?: number }>).detail ?? {};
    if (!id) return;
    event.preventDefault();
    const request = beginSelection(page);
    const same = page.bench.dataset.expanded === "true" && (page.selected?.item_id === id || page.selClip?.clip_id === id);
    if (same && (!position || page.editing || page.slideNumbers.get(id) === position)) return;
    try {
      if (page.editing) await stopEdit(page);
      if (request !== page.selectionRequest || !lifetime.alive || stageBusy(page)) return;
      if (position) page.slideNumbers.set(id, position);
      page.wantedId = id;
      await load(page);
      if (lifetime.alive && request === page.selectionRequest) renderBar(page, page.lastBarKind);
    } catch (error) {
      if (request === page.selectionRequest) showHintFailure(page, error);
    }
  });
  lifetime.listen(window, "molis:shelf-notice", (event) => {
    const detail = (event as CustomEvent<{ message?: string } | null>).detail;
    page.stickyHint = detail && detail.message ? String(detail.message) : "";
    renderBar(page, page.lastBarKind);
  });
  // Another page changed what is on the Shelf, or Settings › Shelf changed the bar.
  const follow = async () => {
    const before = page.snapshot.action_bar_revision;
    try { await followElsewhere(page); } catch { return; }
    if (lifetime.alive && page.snapshot.action_bar_revision !== before && page.pending && page.stage.classList.contains("is-confirm")) {
      renderBar(page, page.lastBarKind);
      fillConfirm(page);
    }
  };
  const release = page.host.onRefresh?.(follow);
  if (release) lifetime.signal.addEventListener("abort", release, { once: true });
  lifetime.listen(window, "molis:shelf-refresh", async (event) => {
    if (page.editing || page.editLoading || stageBusy(page)) return;
    const landed = (event as CustomEvent<{ item_ids?: string[] } | null>).detail?.item_ids?.at(-1);
    if (landed) { beginSelection(page); page.wantedId = landed; }
    try {
      await load(page);
    } catch (error) {
      showHintFailure(page, error);
    }
  });
}


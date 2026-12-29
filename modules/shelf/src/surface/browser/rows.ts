import { clipLabel, splitDisplayFilename } from "../../action-schema.js";
import { clockLabel, emptyMaterials, glyphForKind, SHELF_GLYPH, toneForKind } from "../glyphs.js";
import { escText, escapeAttr, read } from "./dom.js";
import { chordLabel } from "../../hotkeys.js";
import { useNote } from "./material-use.js";
import { batch, cap, clipById, hasFile, isFailed, itemById, items, renderBar, stageBusy, useOf, type Child, type Clip, type Item, type ShelfPage, type ShelfTab, type Snapshot } from "./model.js";
import { flushEdit, paintPreview, syncOpenRow, syncShelfStage } from "./preview.js";

const uiText = globalThis.t;
const CLIP_PREVIEW = 3;

const op = (action: string, label: string, glyph: keyof typeof SHELF_GLYPH, extra = "", danger = false): string =>
  '<button type="button" class="shelf-op' + (danger ? " is-danger" : "") + '" tabindex="-1" data-shelf-row-action="' + action + '" aria-label="' + escapeAttr(label) + '"' + (danger || action === "hide" ? ' title="' + escapeAttr(label) + '"' : "") + extra + ">" + SHELF_GLYPH[glyph] + "</button>";

function yieldName(name: string): string {
  const split = splitDisplayFilename(String(name));
  if (!split) return '<span class="shelf-name">' + escText(name) + "</span>";
  return '<span class="shelf-name"><span class="shelf-name__stem">' + escText(split[0]) + '</span><span class="shelf-name__ext">' + escText(split[1]) + "</span></span>";
}

/** The ways in, while nothing is here yet. The keys belong to the desktop app, which is the one that hears them. */
function waysIn(page: ShelfPage): string {
  const keys = page.host.nativeFiles ? page.snapshot.settings?.hotkeys : undefined;
  const ways: [string, string][] = [[uiText.text("shelf.rows.way-drag"), uiText.text("shelf.rows.way-drag-what")]];
  if (keys) {
    ways.push([uiText.text("shelf.rows.way-open"), chordLabel(keys.toggle)], [uiText.text("shelf.rows.way-page"), chordLabel(keys.capture)],
      [uiText.text("shelf.rows.way-files"), chordLabel(keys.files)]);
  }
  return '<li><dl class="shelf-ways">' + ways.map(([way, how]) => "<div><dt>" + escText(way) + "</dt><dd>" + escText(how) + "</dd></div>").join("") + "</dl></li>";
}

function fileTitle(item: Item | Child, note = ""): string {
  const extension = splitDisplayFilename(item.name)?.[1].slice(1).toUpperCase();
  const type = extension || cap(item.kind);
  const n = item.size_bytes;
  const size = !n ? "" : " · " + (n < 1024 ? n + " B" : n < 1024 * 1024 ? Math.ceil(n / 1024) + " KB" : +(n / 1024 / 1024).toFixed(1) + " MB");
  return '<span class="shelf-file" title="' + escapeAttr(item.name) + '">' + yieldName(item.name)
    + '<span class="shelf-meta">' + escText(type + size) + '</span>' + note + '</span>';
}

function itemHtml(page: ShelfPage, item: Item, on: boolean, locked: boolean): string {
  const lock = locked ? ' aria-disabled="true"' : "";
  const failed = isFailed(item);
  const line = item.group === "material" ? useOf(page, item) : undefined, note = item.output_truncated ? uiText.text("shelf.rows.incomplete") : line ? useNote(line) : "";
  const copyOp = !hasFile(item) ? "" : page.host.nativeFiles ? op("copy", uiText.text("shelf.preview.copy-file"), "copy")
    : item.kind === "folder" ? "" : op("copy", uiText.text("shelf.preview.download-file"), "download");
  return '<li class="shelf-row' + (on ? " is-on" : "") + (failed ? " is-failed" : "") + '" data-shelf-item="' + escapeAttr(item.item_id) + '" data-shelf-kind="' + escapeAttr(item.kind) + '" data-shelf-group="' + escapeAttr(item.group) + '" data-shelf-name="' + escapeAttr(item.name) + '" role="option" tabindex="-1" aria-label="' + escapeAttr(item.name) + '"' + (note ? ' aria-description="' + escapeAttr(note) + '"' : "") + ' aria-selected="' + String(on) + '" aria-keyshortcuts="m" data-shelf-entry>'
    + '<span class="shelf-glyph tone-' + toneForKind(item.kind, item.group) + '">' + glyphForKind(item.kind, item.name) + "</span>"
    + fileTitle(item, note ? '<span class="shelf-use-note" data-shelf-use-note title="' + escapeAttr(note) + '">' + escText(note) + "</span>" : "")
    + (!failed ? '<span class="shelf-when">' + escText(clockLabel(item.created_at)) + "</span>" : "")
    + (failed ? '<span class="shelf-status" role="img" data-mw-state="failed" title="' + uiText.text("shelf.rows.failed") + '" aria-label="' + uiText.text("shelf.rows.failed") + '"></span>' : "")
    + '<span class="shelf-ops">' + copyOp + op("hide", hasFile(item) ? uiText.text("shelf.rows.hide-from-list-keep-the") : uiText.text("shelf.rows.hide-record"), "hide", lock) + op("delete", hasFile(item) ? uiText.text("shelf.rows.delete-copy") : uiText.text("shelf.rows.delete-entry"), "trash", lock, true) + "</span></li>";
}

function childHtml(page: ShelfPage, folder: Item, child: Child): string {
  const on = page.selectedChild?.item_id === folder.item_id && page.selectedChild.relative === child.relative;
  return '<li class="shelf-row is-child' + (on ? " is-on" : "") + '" data-shelf-item="' + escapeAttr(folder.item_id) + '" data-shelf-child="' + escapeAttr(child.relative) + '" data-shelf-kind="' + escapeAttr(child.kind) + '" data-shelf-group="material" data-shelf-name="' + escapeAttr(child.name) + '" role="option" tabindex="-1" aria-label="' + escapeAttr(child.name) + '" aria-selected="' + String(on) + '">'
    + '<span class="shelf-glyph tone-' + toneForKind(child.kind, "material") + '">' + glyphForKind(child.kind, child.name) + "</span>" + fileTitle(child) + "</li>";
}

function clipHtml(page: ShelfPage, clip: Clip): string {
  const kind = clip.kind === "url" ? "url" : "text";
  const on = page.clipSelection.has(clip.clip_id);
  const current = page.snapshot.current_clip_id === clip.clip_id, label = clipLabel(clip);
  return '<li class="shelf-row' + (on ? " is-on" : "") + '" data-shelf-clip="' + escapeAttr(clip.clip_id) + '" data-shelf-kind="' + kind + '" data-shelf-group="clipboard" data-shelf-name="' + escapeAttr(label) + '" role="option" tabindex="-1" aria-label="' + escapeAttr(label) + '" aria-selected="' + String(on) + '">'
    + '<span class="shelf-glyph tone-' + toneForKind(kind, "clipboard") + '">' + glyphForKind(kind) + "</span>" + yieldName(label)
    + (current ? '<span class="shelf-now" data-shelf-current>' + escText(uiText.text("shelf.rows.current")) + "</span>" : "")
    + '<span class="shelf-ops">' + op("copy", uiText.text("shelf.rows.copy"), "copy") + op("join", uiText.text("shelf.bar.add-to-materials"), "download") + op("delete", uiText.text("shelf.rows.delete-entry"), "trash", "", true) + "</span></li>";
}

function withChildren(page: ShelfPage, visible: Item[]): { row: Item; child: Child | null }[] {
  const rows: { row: Item; child: Child | null }[] = [];
  for (const entry of visible) {
    rows.push({ row: entry, child: null });
    if (entry.kind === "folder" && page.openFolders.has(entry.item_id)) for (const child of entry.children || []) rows.push({ row: entry, child });
  }
  return rows;
}

function fill(page: ShelfPage, group: "materials" | "results" | "clipboard", entries: readonly (Item | Clip)[], total: number): void {
  const list = page.directory.querySelector('[data-shelf-list="' + group + '"]');
  if (!list) return;
  const query = (page.search?.value || "").trim().toLowerCase();
  const visible = entries.filter((entry) => !query || String("name" in entry ? entry.name : entry.body).toLowerCase().includes(query));
  if (!visible.length && group === "materials" && !query) {
    list.innerHTML = emptyMaterials(uiText("shelf.ui.drop-files-here-or-press")) + waysIn(page)
      + '<li><button type="button" class="shelf-act" data-shelf-sample>' + uiText("shelf.panes.try-the-sample-pdf") + '</button></li>';
  } else if (!visible.length) {
    const empty = query ? uiText.text("shelf.rows.no-match") : group === "clipboard" ? uiText.text("shelf.rows.clipboard-is-empty") : uiText.text("shelf.rows.no-results-yet");
    list.innerHTML = '<li class="shelf-empty-line" data-shelf-empty>' + escText(empty) + "</li>";
  } else {
    const busyId = page.selected && !page.selClip && stageBusy(page) ? page.selected.item_id : "";
    const html = group === "clipboard"
      ? (visible as Clip[]).map((clip) => clipHtml(page, clip))
      : withChildren(page, visible as Item[]).map(({ row, child }) => child ? childHtml(page, row, child) : itemHtml(page, row, page.selection.has(row.item_id) && !page.selectedChild, busyId === row.item_id));
    list.replaceChildren(...html.map((markup) => {
      const node = document.createElement("template");
      node.innerHTML = markup;
      return node.content.firstElementChild as Element;
    }));
  }
  const tab = page.directory.querySelector('[data-shelf-tab="' + group + '"]');
  if (tab) tab.setAttribute("aria-label", tab.textContent + " (" + (query ? visible.length : total) + ")");
}

function currentTab(page: ShelfPage): ShelfTab {
  return page.selClip ? "clipboard" : page.selected ? page.selected.group === "result" ? "results" : "materials" : page.tab;
}

function refreshTab(page: ShelfPage): void {
  const { directory } = page;
  for (const group of directory.querySelectorAll<HTMLElement>("[data-shelf-stage-group]")) group.hidden = group.dataset.shelfStageGroup !== page.tab;
  for (const tab of directory.querySelectorAll<HTMLElement>("[data-shelf-tab]")) tab.setAttribute("aria-pressed", String(tab.dataset.shelfTab === page.tab));
  syncOpenRow(page);
}

export function paintLists(page: ShelfPage): void {
  const { directory, snapshot } = page;
  const tab = currentTab(page);
  if (tab !== page.tab) {
    page.returnTo ??= page.tab;
    page.tab = tab;
  }
  if (page.selected?.group === "result") page.shownResult = page.selected.item_id;
  const clips = snapshot.clipboard || [];
  // A keyboard move, a retry or an outside refresh can put the open item outside the old list.
  const query = page.search?.value.trim().toLowerCase();
  const name = page.selected?.name ?? page.selClip?.body;
  if (query && name && !name.toLowerCase().includes(query)) page.search!.value = "";
  if (page.selClip && clips.findIndex(clip => clip.clip_id === page.selClip?.clip_id) >= CLIP_PREVIEW) page.clipExpanded = true;
  const shown = page.search?.value.trim() || page.clipExpanded || clips.length <= CLIP_PREVIEW ? clips : clips.slice(0, CLIP_PREVIEW);
  fill(page, "materials", snapshot.materials || [], (snapshot.materials || []).length);
  fill(page, "results", snapshot.results || [], (snapshot.results || []).length);
  fill(page, "clipboard", shown, clips.length);
  const more = directory.querySelector<HTMLElement>("[data-shelf-clip-more]");
  if (more) {
    more.hidden = !!page.search?.value.trim() || clips.length <= CLIP_PREVIEW;
    more.textContent = page.clipExpanded ? uiText.text("shelf.rows.show-last-3") : uiText.text("shelf.rows.show-all");
  }
  const hint = directory.querySelector<HTMLElement>("[data-shelf-clip-hint]");
  if (hint) hint.hidden = clips.length === 0;
  refreshTab(page);
  updateFoot(page);
}

export function updateFoot(page: ShelfPage): void {
  const foot = page.directory.querySelector<HTMLElement>(".shelf-side-foot")!;
  const clips = page.tab === "clipboard";
  const picked = batch(page);
  const count = clips ? page.clipSelection.size : picked.length;
  foot.hidden = !page.multiMode && count < 2;
  page.directory.classList.toggle("is-picking", !foot.hidden);
  foot.querySelector("[data-shelf-foot-left]")!.textContent = uiText.text("shelf.rows.count-selected", { count });
  for (const button of foot.querySelectorAll("button")) {
    button.hidden = button.hasAttribute("data-shelf-join-batch") !== clips || (button.dataset.shelfPut === "assistant" && count < 2);
    button.disabled = !count;
    if (button.hasAttribute("data-shelf-copy-batch")) {
      button.textContent = page.host.nativeFiles ? uiText.text("shelf.rows.copy") : uiText.text("shelf.rows.download");
      button.hidden ||= picked.some(item => !hasFile(item) || (!page.host.nativeFiles && item.kind === "folder"));
    }
  }
}

export function setMultiMode(page: ShelfPage, on: boolean): void {
  page.multiMode = on;
  const entry = page.directory.querySelector("[data-shelf-multi]");
  if (!entry) return;
  entry.textContent = on ? uiText.text("shelf.rows.finish-selecting") : uiText.text("shelf.rows.select-multiple-files");
  entry.setAttribute("aria-pressed", String(on));
  updateFoot(page);
}

function followSelection(page: ShelfPage, selectId: string): void {
  page.editing = false;
  page.bench.classList.remove("is-reading");
  page.selectedChild = null;
  if (page.multiMode) setMultiMode(page, false);
  page.selected = itemById(page, selectId) || null;
  page.selClip = page.selected ? null : clipById(page, selectId) || null;
  page.clipSelection = new Set(page.selClip ? [page.selClip.clip_id] : []);
  if (page.selClip) page.clipExpanded = true;
  page.selection = page.selected ? new Set([page.selected.item_id]) : new Set();
  if (selectId === page.wantedId) {
    page.wantedId = null;
    if (!page.selected && !page.selClip) page.stickyHint = uiText.text("shelf.snapshot.this-material-is-no-longer");
  }
  page.pending = null;
  page.compare = false;
  page.compareSourceId = null;
}

function keepSelection(page: ShelfPage): void {
  const now = items(page);
  if (page.selected) page.selected = itemById(page, page.selected.item_id) || null;
  // An editor goes with its item.
  if (!page.selected) page.editing = false;
  if (page.selectedChild && !page.selected?.children.some(child => child.relative === page.selectedChild?.relative)) {
    page.selectedChild = null;
    page.selected = null;
  }
  page.selection = new Set([...page.selection].filter((id) => now.some((item) => item.item_id === id)));
  if (page.selected && !page.selectedChild) page.selection.add(page.selected.item_id);
  if (page.selClip) page.selClip = clipById(page, page.selClip.clip_id) || null;
  page.clipSelection = new Set([...page.clipSelection].filter((id) => clipById(page, id)));
  if (page.selClip && !page.clipSelection.has(page.selClip.clip_id)) page.clipSelection.add(page.selClip.clip_id);
  if (!page.selected || page.selected.group !== "result") {
    page.compare = false;
    page.compareSourceId = null;
  }
}

/** A changed list takes precedence over an editor's earlier view of the same copy. */
export async function stopEdit(page: ShelfPage): Promise<void> {
  const base = page.editBase;
  await flushEdit(page);
  if (!page.editing || base !== page.editBase || !page.lifetime.alive) return;
  page.editing = false;
  if (page.selected && itemById(page, page.selected.item_id) !== page.selected) applySnapshot(page, page.snapshot);
  else paintPreview(page);
  // A different revision could have been read just before or just after our write. Only re-read.
  if (base?.checkList && page.selected) await load(page, undefined, page.lifetime.signal);
}

export function applySnapshot(page: ShelfPage, next: Snapshot, selectId?: string): void {
  if (!page.lifetime.alive) return;
  page.directory.querySelector<HTMLElement>("[data-shelf-read-error]")!.hidden = true;
  page.loadVersion++;
  page.textVersion++;
  page.textCache.clear();
  // A file or paste may arrive while this copy has an editor. Keep the editor and its pending save.
  if (page.editing) {
    page.snapshot = next;
    paintLists(page);
    return;
  }
  // A refresh of the same immutable document can reuse its current page. Changing owners releases the cover.
  if (selectId && selectId !== page.selected?.item_id) page.documents.clear();
  page.snapshot = next;
  if (selectId) followSelection(page, selectId);
  else keepSelection(page);
  if (page.multiMode && !items(page).length) setMultiMode(page, false);
  paintLists(page);
  paintPreview(page);
  if (selectId || page.bench.dataset.expanded === "true") syncShelfStage(page);
}

/** Everything the open part of the page is drawn from. */
const openPart = (page: ShelfPage): string => JSON.stringify([page.selected, page.selClip, page.compareSourceId && itemById(page, page.compareSourceId),
  !page.selected && !page.selClip && (page.snapshot.materials || []).length > 0]);

/**
 * Something changed the Shelf from outside this page: a drop on another page, the assistant, another window. The lists follow
 * at once. The open part is drawn again only when it is another one now, and never while the person edits, confirms or runs it.
 */
export async function followElsewhere(page: ShelfPage): Promise<void> {
  const { lifetime } = page;
  let version: number, next: Snapshot;
  do {
    version = page.loadVersion;
    next = await read<Snapshot>(page, "/", uiText.text("shelf.directory.could-not-read-the-shelf"), lifetime.signal);
    if (!lifetime.alive) return;
  } while (version !== page.loadVersion);
  const inHand = page.editing || page.editLoading || stageBusy(page);
  if (page.wantedId && !inHand) { applySnapshot(page, next, page.wantedId); return; }
  const before = openPart(page), row = document.activeElement?.closest<HTMLElement>("[data-shelf-item], [data-shelf-clip]");
  page.directory.querySelector<HTMLElement>("[data-shelf-read-error]")!.hidden = true;
  page.loadVersion++;
  page.snapshot = next;
  if (!inHand) keepSelection(page);
  paintLists(page);
  if (row && !row.isConnected) {
    const { shelfItem, shelfClip } = row.dataset;
    page.directory.querySelector<HTMLElement>(shelfItem ? `[data-shelf-item="${CSS.escape(shelfItem)}"]` : `[data-shelf-clip="${CSS.escape(shelfClip!)}"]`)?.focus({ preventScroll: true });
  }
  if (inHand) {
    if (page.editing && page.selected) page.textCache.delete(page.selected.item_id);
    return;
  }
  if (openPart(page) === before) { renderBar(page, page.lastBarKind); return; }
  if (page.bench.dataset.expanded === "true") syncShelfStage(page);
  page.textVersion++;
  page.textCache.clear();
  page.documents.clear();
  paintPreview(page);
}

export async function load(page: ShelfPage, selectId?: string, signal?: AbortSignal): Promise<void> {
  const version = ++page.loadVersion;
  const message = uiText.text("shelf.directory.could-not-read-the-shelf");
  try {
    const next = await read<Snapshot>(page, "/", message, signal);
    page.lifetime.assertCurrent(signal);
    if (version === page.loadVersion) applySnapshot(page, next, selectId || page.wantedId || undefined);
  } catch (error) {
    if (!signal) throw error;
    if (signal.aborted || version !== page.loadVersion || !page.lifetime.alive) return;
    const box = page.directory.querySelector<HTMLElement>("[data-shelf-read-error]")!;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
    retry.textContent = uiText.text("common.control.retry");
    retry.onclick = () => { retry.disabled = true; void load(page, selectId, signal); };
    box.replaceChildren(message, " ", retry);
    box.hidden = false;
  }
}

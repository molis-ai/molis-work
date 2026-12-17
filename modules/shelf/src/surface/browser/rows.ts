import { emptyMaterials } from "../empty-materials.js";
import { glyphForKind, SHELF_GLYPH, toneForKind } from "../glyphs.js";
import { clipLabel } from "../../clip-label.js";
import { escText, escapeAttr } from "./dom.js";
import { batch, clockLabel, hasFile, isFailed } from "./model.js";
import type { Child, Clip, Item, ShelfPage } from "./types.js";

const uiText = globalThis.t;

const CLIP_PREVIEW = 3;

const op = (action: string, label: string, glyph: keyof typeof SHELF_GLYPH, extra = "", danger = false): string =>
  '<button type="button" class="shelf-op' + (danger ? " is-danger" : "") + '" tabindex="-1" data-shelf-row-action="' + action + '" aria-label="' + escapeAttr(label) + '"' + (danger || action === "hide" ? ' title="' + escapeAttr(label) + '"' : "") + extra + ">" + SHELF_GLYPH[glyph] + "</button>";

/** A name with its extension set apart, unless it is a link or has no stem to speak of. */
export function yieldName(name: string): string {
  const match = String(name).includes("://") ? null : String(name).match(/^(.+?)(\.[A-Za-z0-9]{1,8})$/);
  if (!match || match[1].length < 2) return '<span class="shelf-name">' + escText(name) + "</span>";
  return '<span class="shelf-name"><span class="shelf-name__stem">' + escText(match[1]) + '</span><span class="shelf-name__ext">' + escText(match[2]) + "</span></span>";
}

function itemHtml(_page: ShelfPage, item: Item, on: boolean, locked: boolean): string {
  const lock = locked ? ' aria-disabled="true"' : "";
  const failed = isFailed(item);
  const copyOp = hasFile(item) ? op("copy", uiText.text("shelf.rows.copy"), "copy") : "";
  return '<li class="shelf-row' + (on ? " is-on" : "") + (failed ? " is-failed" : "") + '" data-shelf-item="' + escapeAttr(item.item_id) + '" data-shelf-kind="' + escapeAttr(item.kind) + '" data-shelf-group="' + escapeAttr(item.group) + '" data-shelf-name="' + escapeAttr(item.name) + '" role="option" tabindex="-1" aria-label="' + escapeAttr(item.name) + '" aria-selected="' + String(on) + '" draggable="' + String(hasFile(item)) + '">'
    + '<span class="shelf-glyph tone-' + toneForKind(item.kind, item.group) + '">' + glyphForKind(item.kind) + "</span>"
    + yieldName(item.name)
    + (item.group === "result" && !failed ? '<span class="shelf-when">' + escText(clockLabel(item.created_at)) + "</span>" : "")
    + (failed ? '<span class="shelf-status" role="img" data-mw-state="failed" title="' + uiText.text("shelf.rows.failed") + '" aria-label="' + uiText.text("shelf.rows.failed") + '"></span>' : "")
    + '<span class="shelf-ops">' + copyOp + op("hide", uiText.text("shelf.rows.hide-from-list-keep-the"), "hide", lock) + op("delete", uiText.text("shelf.rows.delete-copy"), "trash", lock, true) + "</span></li>";
}

function childHtml(page: ShelfPage, folder: Item, child: Child): string {
  const on = page.selectedChild?.item_id === folder.item_id && page.selectedChild.relative === child.relative;
  return '<li class="shelf-row is-child' + (on ? " is-on" : "") + '" data-shelf-item="' + escapeAttr(folder.item_id) + '" data-shelf-child="' + escapeAttr(child.relative) + '" data-shelf-kind="' + escapeAttr(child.kind) + '" data-shelf-group="material" data-shelf-name="' + escapeAttr(child.name) + '" role="option" tabindex="-1" aria-label="' + escapeAttr(child.name) + '" aria-selected="' + String(on) + '">'
    + '<span class="shelf-glyph tone-' + toneForKind(child.kind, "material") + '">' + glyphForKind(child.kind) + "</span>" + yieldName(child.name) + "</li>";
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

type Row = { row: Item; child: Child | null };

/** Fills one group's list from its entries; `total` is what the count shows when the list shows only some. */
function fill(page: ShelfPage, group: "materials" | "results" | "clipboard", entries: readonly (Item | Clip)[], total: number): void {
  const { directory } = page;
  const list = directory.querySelector('[data-shelf-list="' + group + '"]');
  if (!list) return;
  const query = (page.search?.value || "").trim().toLowerCase();
  const visible = entries.filter((entry) => !query || String("name" in entry ? entry.name : entry.body).toLowerCase().includes(query));
  if (!visible.length && group === "materials" && !query) {
    list.innerHTML = emptyMaterials(uiText("shelf.ui.drop-files-here-or-press"));
  } else if (!visible.length) {
    const empty = query ? uiText.text("shelf.rows.no-match") : group === "clipboard" ? uiText.text("shelf.rows.clipboard-is-empty") : uiText.text("shelf.rows.no-results-yet");
    list.innerHTML = '<li class="shelf-empty-line" data-shelf-empty>' + escText(empty) + "</li>";
  } else {
    const busyId = page.selected && !page.selClip && ["is-confirm", "is-run", "is-fail"].some((name) => page.stage.classList.contains(name)) ? page.selected.item_id : "";
    const html = group === "clipboard"
      ? (visible as Clip[]).map((clip) => clipHtml(page, clip))
      : withChildren(page, visible as Item[]).map(({ row, child }) => child
        ? childHtml(page, row, child)
        : itemHtml(page, row, page.selection.has(row.item_id) && !page.selectedChild, busyId === row.item_id));
    list.replaceChildren(...html.map((markup) => {
      const node = document.createElement("template");
      node.innerHTML = markup;
      return node.content.firstElementChild as Element;
    }));
  }
  const count = directory.querySelector('[data-shelf-count="' + group + '"]');
  if (count) count.textContent = String(query ? visible.length : total);
}

/** The rows in order, with an opened folder's files after it. */
function withChildren(page: ShelfPage, visible: Item[]): Row[] {
  const rows: Row[] = [];
  for (const entry of visible) {
    rows.push({ row: entry, child: null });
    if (entry.kind === "folder" && page.openFolders.has(entry.item_id)) for (const child of entry.children || []) rows.push({ row: entry, child });
  }
  return rows;
}

export function paintLists(page: ShelfPage): void {
  const { directory, snapshot } = page;
  const clips = snapshot.clipboard || [];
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
  updateFoot(page);
}

export function updateFoot(page: ShelfPage): void {
  const foot = page.directory.querySelector("[data-shelf-foot-left]");
  if (foot) {
    const picked = page.clipSelection.size || batch(page).length;
    foot.textContent = picked > 1 ? uiText.text("shelf.rows.count-selected", { count: picked }) : uiText.text("shelf.rows.working-copies");
  }
}

/** DropAgent's 多选材料: plain clicks extend the selection until the mode is turned off. */
export function setMultiMode(page: ShelfPage, on: boolean): void {
  page.multiMode = on;
  const entry = page.directory.querySelector("[data-shelf-multi]");
  if (!entry) return;
  entry.textContent = on ? uiText.text("shelf.rows.finish-selecting") : uiText.text("shelf.rows.select-multiple-files");
  entry.setAttribute("aria-pressed", String(on));
}

import { flushEdit } from "./edit.js";
import { clipById, itemById } from "./model.js";
import { paintPreview, syncShelfStage } from "./preview.js";
import { paintLists, setMultiMode, updateFoot } from "./rows.js";
import type { ShelfPage } from "./types.js";

function repaint(page: ShelfPage): void {
  paintLists(page);
  paintPreview(page);
  syncShelfStage(page);
  page.bench.querySelector<HTMLElement>("[data-shelf-collapse]")?.focus({ preventScroll: true });
}

export async function selectChild(page: ShelfPage, itemId: string, relative: string): Promise<void> {
  await flushEdit(page);
  page.editing = false;
  page.selClip = null;
  const folder = itemById(page, itemId);
  if (!folder) return;
  page.clipSelection.clear();
  page.selected = folder;
  page.selection = new Set([itemId]);
  page.selectedChild = { item_id: itemId, relative };
  page.pending = null;
  page.compare = false;
  repaint(page);
}

export async function selectItem(page: ShelfPage, id: string): Promise<void> {
  const item = itemById(page, id);
  if (!item) return;
  await flushEdit(page);
  if (!page.selection.has(id)) page.selection = new Set([id]);
  page.selected = item;
  page.selClip = null;
  page.clipSelection.clear();
  openSelection(page);
}

export async function selectClip(page: ShelfPage, id: string): Promise<void> {
  await flushEdit(page);
  if (!page.clipSelection.has(id)) page.clipSelection = new Set([id]);
  page.selClip = clipById(page, id) ?? null;
  page.selected = null;
  page.selection.clear();
  openSelection(page);
}

function openSelection(page: ShelfPage): void {
  page.composingAction = false;
  page.stickyHint = "";
  page.editing = false;
  page.selectedChild = null;
  page.pending = null;
  page.compare = false;
  page.compareSourceId = null;
  repaint(page);
}

const anchors = new WeakMap<Element, string>();
const idOf = (row: HTMLElement) => row.dataset.shelfItem ?? row.dataset.shelfClip!;
const options = (list: Element) => [...list.querySelectorAll<HTMLElement>('[role=option]:not([data-shelf-child])')];

/** A batch belongs to one group. Folder children preview a part of a copy and are never separate job inputs. */
export function pick(page: ShelfPage, row: HTMLElement, how: "toggle" | "range" | "all" | "clear", start = row): void {
  const list = row.parentElement!;
  const rows = options(list);
  const id = idOf(row);
  const clips = !!row.dataset.shelfClip;
  let chosen = clips ? page.clipSelection : page.selection;
  if (how === "range") {
    const anchor = rows.find(entry => idOf(entry) === anchors.get(list)) ?? start;
    anchors.set(list, idOf(anchor));
    const a = rows.indexOf(anchor), b = rows.indexOf(row);
    chosen = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(idOf));
  } else {
    anchors.set(list, id);
    if (how === "all") chosen = new Set(rows.map(idOf));
    else if (how === "clear") {
      chosen.clear();
      anchors.delete(list);
      setMultiMode(page, false);
    } else {
      if (!clips && page.selected?.group !== row.dataset.shelfGroup) chosen.clear();
      if (chosen.has(id)) chosen.delete(id);
      else chosen.add(id);
    }
  }
  const current = chosen.has(id) ? id : chosen.values().next().value;
  page.selectedChild = null;
  page.selection = clips ? new Set() : chosen;
  page.clipSelection = clips ? chosen : new Set();
  page.selected = !clips && current ? itemById(page, current) ?? null : null;
  page.selClip = clips && current ? clipById(page, current) ?? null : null;
  for (const entry of page.directory.querySelectorAll<HTMLElement>("[role=option]")) {
    const on = entry.parentElement === list && !entry.dataset.shelfChild && chosen.has(idOf(entry));
    entry.classList.toggle("is-on", on);
    entry.setAttribute("aria-selected", String(on));
  }
  updateFoot(page);
  row.focus({ preventScroll: true });
}

/** Plain navigation and the single tab stop belong to the shared roving focus program. */
export function listKey(page: ShelfPage, event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented || event.altKey || !(event.target instanceof HTMLElement)) return;
  const row = event.target.closest<HTMLElement>("[role=option]");
  if (!row) return;
  const key = event.key;
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const controls = [row, ...row.querySelectorAll<HTMLElement>('button:not([aria-disabled=true])')];
    const next = controls[controls.indexOf(event.target) + (key === "ArrowRight" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
    return;
  }
  if (event.target !== row) return;
  if (key === "Enter" || (row.dataset.shelfChild && key === " ")) {
    event.preventDefault();
    if (!event.repeat) { setMultiMode(page, false); row.click(); }
    return;
  }
  if (row.dataset.shelfChild) return;
  if (event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
    event.preventDefault();
    const rows = options(row.parentElement!);
    const next = rows[rows.indexOf(row) + (key === "ArrowDown" ? 1 : -1)];
    if (next) {
      pick(page, next, "range", row);
      next.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  const how = key === " " ? "toggle" : key === "Escape" ? "clear" : (event.ctrlKey || event.metaKey) && key.toLowerCase() === "a" ? "all" : null;
  if (!how) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) pick(page, row, how);
}

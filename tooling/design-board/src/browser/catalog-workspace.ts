/// <reference lib="dom" />
// What can be pressed in the 「工作台骨架」 chapter: the directory, the split, the blocks on the right, and the task board's
// lines, which open a record in a tab of their own conversation. Every panel is already on the page; this only shows and hides.
import { wireWeekly } from "./catalog-weekly.js";
const all = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string) => [...scope.querySelectorAll<T>(selector)];
const one = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string) => scope.querySelector<T>(selector);

function openRecord(talk: HTMLElement, id: string): void {
  const tabs = one(talk, "[data-ws-tabs]");
  if (!tabs) return;
  tabs.dataset.wsTabs = id;
  for (const tab of all(tabs, "[data-record-tab]")) {
    const here = tab.dataset.recordTab === id, wrap = tab.parentElement!;
    if (here) wrap.hidden = false;
    wrap.toggleAttribute("data-current", here);
    tab.setAttribute("aria-selected", String(here));
  }
  for (const panel of all(talk, "[data-ws-panel]")) panel.hidden = panel.dataset.wsPanel !== id;
  for (const row of all(talk, ".mw-task-line[data-ws-open]")) if (row.dataset.wsOpen === id && id) row.setAttribute("aria-current", "true"); else row.removeAttribute("aria-current");
}

function closeRecord(talk: HTMLElement, id: string): void {
  const tab = one(talk, `[data-record-tab="${CSS.escape(id)}"]`)?.parentElement;
  if (!tab) return;
  const left = all(tab.parentElement!, ".mw-record-tab").filter(other => other !== tab && !other.hidden);
  tab.hidden = true;
  if (tab.hasAttribute("data-current")) { const next = one(left.at(-1)!, "[data-record-tab]")!; openRecord(talk, next.dataset.recordTab!); next.focus(); }
}

function fitSide(bench: HTMLElement): void {
  const side = one(bench, ".mw-side-column")!;
  side.hidden = !all(side, "[data-side-block]").some(block => !block.hidden);
}
/** Blocks stand in the order they were opened; the one opened last goes under the others. */
function toggleBlock(bench: HTMLElement, id: string, show?: boolean): void {
  const side = one(bench, ".mw-side-column")!, block = one(side, `[data-side-block="${CSS.escape(id)}"]`);
  if (!block) return;
  block.hidden = !(show ?? block.hidden);
  if (!block.hidden) { fold(block, false); side.append(block); }
  one(bench, `[data-ws-tool="${CSS.escape(id)}"]`)?.setAttribute("aria-pressed", String(!block.hidden));
  fitSide(bench);
}
function fold(block: HTMLElement, folded: boolean): void {
  block.toggleAttribute("data-folded", folded);
  one(block, "[data-side-fold]")?.setAttribute("aria-expanded", String(!folded));
}
function showPage(bench: HTMLElement, id: string): void {
  const split = one(bench, "[data-ws-split]")?.getAttribute("aria-pressed") === "true";
  for (const way of all(bench, "[data-ws-page]")) {
    const here = way.dataset.wsPage === id;
    if (way.getAttribute("role") === "tab") way.setAttribute("aria-selected", String(here));
    else if (here) way.setAttribute("aria-current", "page"); else way.removeAttribute("aria-current");
  }
  for (const sheet of all(bench, "[data-ws-sheet]")) sheet.hidden = !split && sheet.dataset.wsSheet !== id;
  toggleBlock(bench, "tasks", split || id === "talk");
}

export function wireCatalogWorkspace(): void {
  for (const demo of all(document, "[data-weekly]")) wireWeekly(demo);
  for (const tabs of all(document, "[data-ws-tabs]")) for (const tab of all(tabs, "[data-record-tab]")) tab.parentElement!.hidden = Boolean(tab.dataset.recordTab) && tab.dataset.recordTab !== tabs.dataset.wsTabs;
  document.addEventListener("click", (event) => {
    const origin = event.target as Element, hit = (selector: string) => origin.closest<HTMLElement>(selector);
    const talk = hit("[data-ws-talk]"), bench = hit("[data-ws-bench]"), long = hit("[data-ws-unfold]");
    if (long) { const boards = all(long.closest(".mw-ws-pane")!, "[data-ws-long]"); for (const board of boards) board.hidden = !board.hidden; return; }
    const block = hit("[data-side-block]");
    if (block && hit("[data-side-fold]")) return fold(block, !block.hasAttribute("data-folded"));
    if (block && hit("[data-side-close]")) return bench ? toggleBlock(bench, block.dataset.sideBlock!, false) : fold(block, true);
    const close = hit("[data-ws-close]"), open = hit("[data-ws-open]");
    if (talk && close) return closeRecord(talk, close.dataset.wsClose!);
    if (talk && open) { if (bench && open.classList.contains("mw-task-line")) showPage(bench, "talk"); return openRecord(talk, open.dataset.wsOpen!); }
    if (!bench) return;
    const ask = hit("[data-ws-ask]"), tool = hit("[data-ws-tool]"), page = hit("[data-ws-page]"), directory = hit("[data-ws-directory]"), split = hit("[data-ws-split]");
    if (ask) { showPage(bench, "doc"); one(bench, "[data-ws-decision]")?.scrollIntoView({ block: "nearest" }); }
    if (tool) toggleBlock(bench, tool.dataset.wsTool!);
    if (page) showPage(bench, page.dataset.wsPage!);
    if (directory) { const list = one(bench, ".mw-ws-dir")!; list.hidden = !list.hidden; directory.setAttribute("aria-expanded", String(!list.hidden)); }
    if (split) { const on = split.getAttribute("aria-pressed") !== "true"; split.setAttribute("aria-pressed", String(on)); showPage(bench, one(bench, "[data-ws-page][aria-selected=true]")!.dataset.wsPage!); }
  });
}

import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { targetElement } from "./dom.js";
import type { TodoPage } from "./types.js";

const ROW = "[data-todo-row]";
const DONE = "[data-todo-done]";

/**
 * Picking todos in the list, which is a multi-select listbox (product-experience-polish §2.3, UXP-18). The shared roving focus
 * moves between rows with ↑ ↓ Home End and keeps one Tab stop; this adds what a multi-select list needs:
 * Space picks a row, Shift with ↑ ↓ or a click picks a run from the last row picked, ⌘/Ctrl with a click picks one more,
 * ⌘/Ctrl+A picks every row shown, Esc lets go of them all. Enter or a plain click opens the todo; → reaches the row's done
 * button and ← comes back, and ↑ ↓ from a done button go to the next row's, so several can be ticked in a row.
 * Esc lets go of the picked rows first; with nothing picked it is the workbench's (it closes a side view).
 * A middle click on a todo's name still opens it in a tab behind (the frame's navigation does that).
 */
export function installSelect(page: TodoPage): void {
  const { el, state, host } = page;
  const { signal } = host.scope;
  let anchor = "";
  const rows = () => [...el.rowsEl.querySelectorAll<HTMLElement>(ROW)];
  const idOf = (row: HTMLElement) => row.dataset.todoRow ?? "";

  page.paintPicks = () => {
    for (const row of rows()) {
      const on = state.picked.has(idOf(row));
      row.setAttribute("aria-selected", String(on));
      const box = row.querySelector<HTMLInputElement>("[data-todo-pick]");
      if (box) box.checked = on;
    }
    page.renderBatch();
  };
  const toggle = (row: HTMLElement) => {
    const id = idOf(row);
    if (state.picked.has(id)) state.picked.delete(id); else state.picked.add(id);
    anchor = id;
    page.paintPicks();
  };
  const run = (row: HTMLElement) => {
    const all = rows();
    const from = all.find(entry => idOf(entry) === anchor) ?? row;
    const a = all.indexOf(from), b = all.indexOf(row);
    state.picked = new Set(all.slice(Math.min(a, b), Math.max(a, b) + 1).map(idOf));
    anchor = idOf(from);
    page.paintPicks();
  };
  const clear = () => {
    state.picked.clear();
    anchor = "";
    page.paintPicks();
  };
  const open = async (row: HTMLElement) => {
    // Opening saves what is being typed first, as every other command does; a failed save has said so in the detail already.
    try { await page.flush(); } catch { page.closePop(); return; }
    try { await page.openDetail(idOf(row)); } catch (error) { if (!isAbort(error)) page.showFailure(error); }
  };

  el.rowsEl.addEventListener("click", (event) => {
    const target = targetElement(event);
    const row = target?.closest<HTMLElement>(ROW);
    if (!target || !row || target.closest(DONE)) return;
    const pickBox = target.closest("[data-todo-pick]");
    if (event.shiftKey) {
      // The box would flip on its own; a run is chosen instead. A cancelled click puts the box back after this handler, so
      // the boxes are painted again once the click is over.
      event.preventDefault();
      run(row);
      if (pickBox) setTimeout(() => page.paintPicks(), 0);
      return;
    }
    if (pickBox) return;
    if (event.metaKey || event.ctrlKey) { event.preventDefault(); toggle(row); return; }
    if (event.altKey || event.button !== 0) return;
    void open(row);
  }, { signal });
  // Pressing the box keeps the keyboard on its row: the box is only the row's pointer target (aria-hidden).
  el.rowsEl.addEventListener("mousedown", (event) => {
    const box = targetElement(event)?.closest<HTMLElement>("[data-todo-pick]");
    if (!box) return;
    event.preventDefault();
    box.closest<HTMLElement>(ROW)?.focus({ preventScroll: true });
  }, { signal });
  el.rowsEl.addEventListener("change", (event) => {
    const box = targetElement(event)?.closest<HTMLInputElement>("[data-todo-pick]");
    if (!box) return;
    const id = box.dataset.todoPick ?? "";
    if (box.checked) state.picked.add(id); else state.picked.delete(id);
    anchor = id;
    page.paintPicks();
  }, { signal });

  el.rowsEl.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const target = targetElement(event);
    const row = target?.closest<HTMLElement>(ROW);
    if (!target || !row) return;
    const key = event.key, mod = event.metaKey || event.ctrlKey;
    const all = rows(), at = all.indexOf(row);
    if (key === "Escape" && state.picked.size) { event.preventDefault(); clear(); if (target !== row) row.focus(); return; }
    if (target.matches(DONE)) {
      if (key === "ArrowLeft") { event.preventDefault(); row.focus(); return; }
      if (key === "ArrowUp" || key === "ArrowDown") {
        const next = all[at + (key === "ArrowUp" ? -1 : 1)];
        event.preventDefault();
        next?.querySelector<HTMLElement>(DONE)?.focus();
      }
      return;
    }
    if (target !== row) return;
    // With ⌘, Ctrl or Shift, Enter and Space are the workbench's shortcuts (⌘⇧↵ shows only this pane), not the row's.
    const plain = !mod && !event.shiftKey;
    if (key === "Enter" && plain) { event.preventDefault(); if (!event.repeat) void open(row); return; }
    if ((key === " " || event.code === "Space") && plain) { event.preventDefault(); if (!event.repeat) toggle(row); return; }
    if (key === "ArrowRight") { event.preventDefault(); row.querySelector<HTMLElement>(DONE)?.focus(); return; }
    if (event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
      const next = all[at + (key === "ArrowUp" ? -1 : 1)];
      event.preventDefault();
      if (!next) return;
      if (!anchor || !state.picked.has(anchor)) anchor = idOf(row);
      next.focus();
      run(next);
      return;
    }
    if (mod && key.toLowerCase() === "a") {
      event.preventDefault();
      state.picked = new Set(all.map(idOf));
      page.paintPicks();
      return;
    }
  }, { signal });
}

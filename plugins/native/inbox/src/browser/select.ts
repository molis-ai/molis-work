import { isActive, keyOf, type InboxPage } from "./page.js";

const uiText = globalThis.t;
const ROW = "[data-inbox-row]";
const DONE = "[data-inbox-done]";

const targetOf = (event: Event) => event.target instanceof Element ? event.target : null;

/**
 * The list is a multi-select listbox (product-experience-polish §2.3, UXP-18; the same keys as Todo's). The shared roving focus
 * moves between rows with ↑ ↓ Home End and keeps one Tab stop; this adds what a multi-select list needs: Space picks a row, Shift
 * with ↑ ↓ or a click picks a run from the last row picked, ⌘/Ctrl with a click picks one more, ⌘/Ctrl+A picks every row shown,
 * Esc lets go of them all. Enter or a plain click opens the entry; → reaches the row's mark and ← comes back, and ↑ ↓ from a mark
 * go to the next row's, so several can be handled in a row. There are no single-letter keys (they would fight an input method).
 * Esc lets go of the picked rows first; with nothing picked it is the workbench's.
 */
export function installSelect(page: InboxPage): void {
  const { state, host } = page;
  const { signal } = host.scope;
  const list = page.q("[data-inbox-rows]");
  if (!list) return;
  let anchor = "";

  page.paintPicks = () => {
    // What is picked stays picked only while it is shown: the bar never acts on rows out of sight.
    for (const key of [...state.picked]) if (!page.rowOf(key) || page.rowOf(key)!.hidden) state.picked.delete(key);
    for (const row of page.rows()) row.setAttribute("aria-selected", String(state.picked.has(keyOf(row))));
    const bar = page.q("[data-inbox-batch]");
    if (!bar) return;
    bar.hidden = state.picked.size === 0;
    if (bar.hidden) return;
    const picked = [...state.picked].map(key => page.rowOf(key)?.dataset.inboxStatus);
    const count = page.q("[data-inbox-batch-count]", bar);
    if (count) count.textContent = uiText.text("inbox.batch.count", { count: state.picked.size });
    // Handling applies to what still waits; opening again to what was handled or ignored.
    for (const button of page.all<HTMLButtonElement>("[data-inbox-batch-action]", bar)) {
      const action = button.dataset.inboxBatchAction;
      button.hidden = action === "open" ? !picked.some(status => !isActive(status)) : action === "clear" ? false : !picked.some(isActive);
    }
  };
  const toggle = (row: HTMLElement) => {
    const key = keyOf(row);
    if (state.picked.has(key)) state.picked.delete(key); else state.picked.add(key);
    anchor = key;
    page.paintPicks();
  };
  const run = (row: HTMLElement) => {
    const shown = page.shownRows();
    const from = shown.find(entry => keyOf(entry) === anchor) ?? row;
    const a = shown.indexOf(from), b = shown.indexOf(row);
    state.picked = new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map(keyOf));
    anchor = keyOf(from);
    page.paintPicks();
  };
  const clear = () => {
    state.picked.clear();
    anchor = "";
    page.paintPicks();
  };

  list.addEventListener("click", (raw) => {
    const event = raw as MouseEvent;
    const target = targetOf(event);
    const row = target?.closest<HTMLElement>(ROW);
    if (!target || !row) return;
    if (target.closest(DONE)) { void page.toggleRow(keyOf(row)); return; }
    if (event.shiftKey) { event.preventDefault(); run(row); return; }
    if (event.metaKey || event.ctrlKey) { event.preventDefault(); toggle(row); return; }
    if (event.altKey || event.button > 0) return;
    page.open(keyOf(row), true);
  }, { signal });

  list.addEventListener("keydown", (raw) => {
    const event = raw as KeyboardEvent;
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const target = targetOf(event);
    const row = target?.closest<HTMLElement>(ROW);
    if (!target || !row) return;
    const key = event.key, mod = event.metaKey || event.ctrlKey;
    const shown = page.shownRows(), at = shown.indexOf(row);
    if (key === "Escape" && state.picked.size) { event.preventDefault(); clear(); if (target !== row) row.focus(); return; }
    if (target.matches(DONE)) {
      if (key === "ArrowLeft") { event.preventDefault(); row.focus(); return; }
      if (key === "ArrowUp" || key === "ArrowDown") {
        event.preventDefault();
        shown[at + (key === "ArrowUp" ? -1 : 1)]?.querySelector<HTMLElement>(DONE)?.focus();
      }
      return;
    }
    if (target !== row) return;
    // With ⌘, Ctrl or Shift, Enter and Space are the workbench's shortcuts, not the row's.
    const plain = !mod && !event.shiftKey;
    if (key === "Enter" && plain) { event.preventDefault(); if (!event.repeat) page.open(keyOf(row), true); return; }
    if ((key === " " || event.code === "Space") && plain) { event.preventDefault(); if (!event.repeat) toggle(row); return; }
    if (key === "ArrowRight") { event.preventDefault(); row.querySelector<HTMLElement>(DONE)?.focus(); return; }
    if (event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
      const next = shown[at + (key === "ArrowUp" ? -1 : 1)];
      event.preventDefault();
      if (!next) return;
      if (!anchor || !state.picked.has(anchor)) anchor = keyOf(row);
      next.focus();
      run(next);
      return;
    }
    if (mod && key.toLowerCase() === "a") {
      event.preventDefault();
      state.picked = new Set(shown.map(keyOf));
      page.paintPicks();
    }
  }, { signal });

  // Esc on the bar lets go of the picks too, and the keyboard goes back to the list.
  page.q("[data-inbox-batch]")?.addEventListener("keydown", (raw) => {
    const event = raw as KeyboardEvent;
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !state.picked.size) return;
    event.preventDefault();
    const first = [...state.picked].map(key => page.rowOf(key)).find(row => row && !row.hidden);
    clear();
    (first ?? page.shownRows()[0])?.focus();
  }, { signal });
  page.q("[data-inbox-batch]")?.addEventListener("click", (event) => {
    const button = targetOf(event)?.closest<HTMLButtonElement>("[data-inbox-batch-action]");
    if (!button) return;
    if (button.dataset.inboxBatchAction === "clear") { clear(); page.shownRows()[0]?.focus(); return; }
    void page.batch(button.dataset.inboxBatchAction ?? "", button);
  }, { signal });

  installDragKeep(page, list);
}

/**
 * A row's drag slot shows while the row is pointed at or has the keyboard (the stylesheet). The frame draws the handle the person
 * drags over that slot, in the page around this one, so moving onto the handle leaves this document and the row would lose its
 * hover: the row that the pointer left from its slot keeps the slot shown until the pointer is back in this page.
 */
function installDragKeep(page: InboxPage, list: HTMLElement): void {
  const { signal } = page.host.scope;
  let kept: HTMLElement | null = null;
  const release = () => { kept?.classList.remove("is-handle"); kept = null; };
  list.addEventListener("pointerout", (raw) => {
    const event = raw as PointerEvent;
    // Leaving for another element of this document is an ordinary move; only leaving the document itself names no element.
    if (event.relatedTarget) return;
    release();
    for (const slot of page.all("[data-frame-drag-slot]", list)) {
      const box = slot.getBoundingClientRect();
      if (!box.width || event.clientX < box.left - 2 || event.clientX > box.right + 2 || event.clientY < box.top - 2 || event.clientY > box.bottom + 2) continue;
      kept = slot.closest<HTMLElement>("[data-inbox-row]");
      kept?.classList.add("is-handle");
      return;
    }
  }, { signal });
  page.root.addEventListener("pointerover", release, { signal });
}

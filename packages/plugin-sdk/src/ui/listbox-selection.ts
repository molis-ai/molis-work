/// <reference lib="dom" />
import { composing } from "../browser.js";

export interface ListboxSelectionOptions {
  /** Pass host.scope.signal for a plugin page. A standalone document can own its handlers until unload. */
  signal?: AbortSignal;
  /** Keep the same set across redraws. The page can clear it when switching views. */
  selected: Set<string>;
  keyOf(row: HTMLElement): string;
  /** Update the batch actions after the options and checkboxes reflect the selection. */
  onChange(rows: readonly HTMLElement[]): void;
  /** Plain click and Enter open the record. In a picker without an open action they toggle the row. */
  open?(key: string): void;
  /** Selector of the row's action button. Its click stays with the page. */
  action?: string;
  /** Selector of an optional checkbox that mirrors the row's selection. */
  checkbox?: string;
  /** Optional selection bar. Escape inside it clears the selection and returns focus to the list. */
  bar?: HTMLElement | null;
  /** Selector of the bar's clear button (defaults to `[data-selection-clear]`). Clicking it clears and returns focus. */
  clearSelector?: string;
}

/**
 * Bind once to a multi-select listbox. Call the returned function after replacing or filtering its options.
 * The frame already handles Tab, arrows, Home and End. Keep the range anchor by key, never by DOM node or position.
 */
export function bindListboxSelection(list: HTMLElement, options: ListboxSelectionOptions): () => void {
  const { signal, selected, keyOf, onChange, open, action, checkbox, bar, clearSelector = "[data-selection-clear]" } = options;
  let anchor: string | undefined;
  const belongs = (row: HTMLElement) => row.closest('[role="listbox"]') === list;
  const available = (row: HTMLElement) => !row.matches(":disabled, [aria-disabled=true]")
    && !list.contains(row.closest("[hidden], [inert]"));
  const rows = () => Array.from(list.querySelectorAll<HTMLElement>('[role="option"]')).filter(belongs);
  const shown = () => rows().filter(available);
  const optionOf = (target: EventTarget | null) => {
    const row = target instanceof Element && target.closest<HTMLElement>('[role="option"]');
    return row && belongs(row) ? row : null;
  };
  const refresh = () => {
    const stale = new Set(selected);
    const picked: HTMLElement[] = [];
    for (const row of rows()) {
      const key = keyOf(row);
      const on = selected.has(key) && available(row);
      if (on) { stale.delete(key); picked.push(row); }
      if (row.getAttribute("aria-selected") !== String(on)) row.setAttribute("aria-selected", String(on));
      const box = checkbox && row.querySelector<HTMLInputElement>(checkbox);
      if (box) box.checked = on;
    }
    for (const key of stale) selected.delete(key);
    if (anchor !== undefined && !selected.has(anchor)) anchor = undefined;
    onChange(picked);
  };
  const toggle = (row: HTMLElement) => {
    anchor = keyOf(row);
    if (selected.has(anchor)) selected.delete(anchor); else selected.add(anchor);
    refresh();
  };
  const range = (all: HTMLElement[], row: HTMLElement) => {
    const from = all.find(entry => keyOf(entry) === anchor) ?? row;
    anchor = keyOf(from);
    const a = all.indexOf(from), b = all.indexOf(row);
    selected.clear();
    for (const entry of all.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(keyOf(entry));
    refresh();
  };
  const activate = (row: HTMLElement) => open ? open(keyOf(row)) : toggle(row);

  // The checkbox is a pointer target. Keep the row as the keyboard stop and let the click paint the whole range.
  if (checkbox) list.addEventListener("mousedown", event => {
    if (!(event.target instanceof Element && event.target.matches(checkbox))) return;
    const row = optionOf(event.target);
    if (!row) return;
    event.preventDefault();
    if (available(row)) row.focus({ preventScroll: true });
  }, { signal });
  list.addEventListener("click", event => {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof Element)) return;
    const row = optionOf(target);
    if (!row || (action && target.closest(action))) return;
    const box = checkbox && target.matches(checkbox);
    // Cancel a checkbox click only when rejecting it. The browser restores its old value on cancellation.
    if (event.button !== 0 || event.altKey || !available(row)) {
      if (box) event.preventDefault();
      return;
    }
    if (!box && (event.shiftKey || event.ctrlKey || event.metaKey)) event.preventDefault();
    if (event.shiftKey) range(shown(), row);
    else if (box || event.ctrlKey || event.metaKey) toggle(row);
    else activate(row);
  }, { signal });

  list.addEventListener("keydown", event => {
    if (event.defaultPrevented || composing(event) || event.altKey) return;
    const { target, key } = event;
    const row = optionOf(target);
    if (!row || !available(row) || !(target instanceof Element)) return;
    const button = action && target.matches(action);
    if (target !== row && !button) return;
    const mod = event.metaKey || event.ctrlKey;
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    if (key === "Escape" && selected.size) {
      event.preventDefault();
      selected.clear();
      refresh();
      if (button) row.focus();
    } else if (button) {
      if (key === "ArrowLeft") { event.preventDefault(); row.focus(); }
      if (vertical) {
        event.preventDefault();
        const all = shown();
        all[all.indexOf(row) + (key === "ArrowUp" ? -1 : 1)]?.querySelector<HTMLElement>(action)?.focus();
      }
    } else if (key === "ArrowRight" && action) {
      event.preventDefault();
      row.querySelector<HTMLElement>(action)?.focus();
    } else if (vertical && event.shiftKey) {
      event.preventDefault();
      const all = shown(), next = all[all.indexOf(row) + (key === "ArrowUp" ? -1 : 1)];
      if (!next) return;
      if (anchor === undefined || !selected.has(anchor)) anchor = keyOf(row);
      next.focus();
      range(all, next);
    } else if (mod && key.toLowerCase() === "a") {
      event.preventDefault();
      selected.clear();
      for (const entry of shown()) selected.add(keyOf(entry));
      refresh();
    } else if (!mod && !event.shiftKey && (key === "Enter" || key === " " || event.code === "Space")) {
      event.preventDefault();
      if (!event.repeat) {
        if (key === "Enter") activate(row); else toggle(row);
      }
    }
  }, { signal });
  if (bar) {
    const clearFromBar = () => {
      const visible = shown();
      const first = visible.find(row => selected.has(keyOf(row))) ?? visible[0];
      const firstKey = first ? keyOf(first) : undefined;
      selected.clear();
      refresh();
      const next = first && first.isConnected && available(first)
        ? first
        : (firstKey !== undefined ? shown().find(row => keyOf(row) === firstKey) : undefined) ?? shown()[0];
      next?.focus();
    };
    bar.addEventListener("keydown", event => {
      if (event.defaultPrevented || composing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "Escape" || !selected.size) return;
      event.preventDefault();
      clearFromBar();
    }, { signal });
    if (clearSelector) {
      bar.addEventListener("click", event => {
        const target = event.target;
        if (event.defaultPrevented || event.button !== 0 || !(target instanceof Element)) return;
        const button = target.closest(clearSelector);
        if (!button || !bar.contains(button) || button.matches(":disabled, [aria-disabled=true]")) return;
        event.preventDefault();
        clearFromBar();
      }, { signal });
    }
  }
  return refresh;
}

import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { groupsFor } from "./list-rows.js";
import type { TodoPage } from "./page.js";
import { runCommand } from "./commands.js";

const uiText = globalThis.t;

/** Keep the just-finished item between its neighbours while the person reads or undoes it. */
export function readerOrder(rows: string[], id: string, previous: readonly string[]): string[] {
  const at = previous.indexOf(id);
  if (at < 0 || rows.includes(id)) return rows;
  const after = previous.slice(at + 1).find(key => rows.includes(key));
  const index = after ? rows.indexOf(after) : Math.min(at, rows.length);
  return [...rows.slice(0, index), id, ...rows.slice(index)];
}

export function installReader(page: TodoPage): void {
  const { el, state, host } = page;
  const up = page.$<HTMLButtonElement>('[data-todo-step="-1"]'), down = page.$<HTMLButtonElement>('[data-todo-step="1"]');
  const back = page.$("[data-todo-back]"), pager = page.$("[data-todo-pager]");
  const trail: string[] = [];
  let order: string[] = [], selected = "", label = "", busy = false;
  const updateBack = () => {
    back.setAttribute("aria-label", uiText.text(trail.length ? "todo.detail.return" : "todo.detail.back"));
    back.querySelector("span")!.textContent = uiText.text(trail.length ? "todo.detail.return" : "todo.list.label");
  };
  page.paintReader = (resetTrail = false) => {
    if (resetTrail) trail.length = 0;
    const item = state.selected;
    if (!item) {
      trail.length = 0;
      order = []; selected = label = "";
      return;
    }
    const fold = state.view === "all" && !state.query ? state.closed?.items : undefined;
    const inFold = fold?.some(row => row.id === item.id);
    const keys = inFold && fold ? fold.map(row => row.id) : groupsFor(page).flatMap(group => group.items.map(row => row.id));
    order = readerOrder(keys, item.id, selected === item.id ? order : []);
    const index = order.indexOf(item.id);
    const total = order.length + (inFold ? 0 : Math.max(0, state.listTotal - state.items.length));
    pager.hidden = index < 0 || total < 2;
    up.disabled = index < 1;
    down.disabled = index < 0 || index + 1 >= total;
    page.$("[data-todo-position]").textContent = `${index + 1} / ${total}`;
    updateBack();
    if (item.id !== selected || item.title !== label) {
      host.recordSelected?.(item.id, item.title.length <= UI_ITEM_TITLE_LIMIT ? item.title : uiText.text("todo.page.title"));
      selected = item.id; label = item.title;
    }
  };
  const go = async (id: string) => {
    await page.openDetail(id);
    return state.selected?.id === id;
  };
  page.step = async by => {
    const current = state.selected;
    if (busy || !current || pager.hidden) return;
    busy = true;
    try {
      if (by > 0 && current.id === order.at(-1) && state.listCursor) await page.loadList(undefined, true);
      if (state.selected?.id !== current.id) return;
      const id = order[order.indexOf(current.id) + by];
      if (id && await go(id)) { trail.length = 0; updateBack(); }
    } finally { busy = false; }
  };
  page.openLinked = async id => {
    const from = state.selected?.id;
    if (from && from !== id && await go(id)) { trail.push(from); updateBack(); }
  };
  page.back = async () => {
    const prior = trail.at(-1);
    if (prior) { if (await go(prior)) { trail.pop(); updateBack(); } return; }
    const id = state.selected?.id;
    if (!await page.closeDetail()) return;
    const row = id && el.rowsEl.querySelector<HTMLElement>('[data-todo-row="' + CSS.escape(id) + '"]');
    (row || el.bench.querySelector<HTMLElement>('.todo-views [aria-pressed="true"]'))?.focus({ preventScroll: true });
  };
  el.workspace.addEventListener("keydown", event => {
    if (event.defaultPrevented || composing(event) || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey
      || !(event.target instanceof Element) || event.target.closest("input, textarea, [contenteditable], [role=menu], .todo-pop, .todo-more")) return;
    const button = event.key === "ArrowUp" ? up : event.key === "ArrowDown" ? down : null;
    if (!button || button.disabled || pager.hidden) return;
    event.preventDefault();
    void runCommand(page, button);
  }, { signal: host.scope.signal });
}

import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoPage } from "./page.js";

export function installSelect(page: TodoPage): void {
  const { el, state } = page;
  const { signal } = page.host.scope;
  const cancel = () => { state.picking = false; state.picked.clear(); page.paintPicks(); };
  page.$("[data-todo-multi]").addEventListener("click", () => {
    if (state.picking || state.picked.size) cancel();
    else { state.picking = true; page.renderBatch(); }
  }, { signal });
  page.$("[data-todo-pick-page]").addEventListener("click", () => {
    for (const row of el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]")) state.picked.add(row.dataset.todoRow!);
    page.paintPicks();
  }, { signal });
  el.batchBar.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest('[data-todo-batch-action="clear"]')) {
      state.picking = false;
      if (!state.picked.size) cancel();
    }
  }, { signal });
  el.bench.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !state.picking || event.isComposing || event.defaultPrevented || !el.workspace.hidden) return;
    if (state.picked.size && (el.rowsEl.contains(event.target as Node) || el.batchBar.contains(event.target as Node))) state.picking = false;
    else cancel();
  }, { signal, capture: true });
  page.paintPicks = bindListboxSelection(page.el.rowsEl, {
    signal: page.host.scope.signal,
    selected: page.state.picked,
    keyOf: row => row.dataset.todoRow!,
    action: "[data-todo-done], [data-todo-repeat-open]",
    checkbox: "[data-todo-pick]",
    bar: page.el.batchBar,
    clearSelector: '[data-todo-batch-action="clear"]',
    onChange: page.renderBatch,
    async open(id) {
      if (state.picking) {
        if (!state.picked.delete(id)) state.picked.add(id);
        page.paintPicks();
        return;
      }
      // A failed save leaves the person in the detail they were editing, with the error already shown.
      try { await page.flush(); } catch { page.closePop(); return; }
      try { await page.openDetail(id); } catch (error) { if (!isAbort(error)) page.showFailure(error); }
    },
  });
}

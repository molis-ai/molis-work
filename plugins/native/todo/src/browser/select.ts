import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoPage } from "./page.js";

export function installSelect(page: TodoPage): void {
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
      // A failed save leaves the person in the detail they were editing, with the error already shown.
      try { await page.flush(); } catch { page.closePop(); return; }
      try { await page.openDetail(id); } catch (error) { if (!isAbort(error)) page.showFailure(error); }
    },
  });
}

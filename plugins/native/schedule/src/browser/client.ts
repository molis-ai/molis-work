import { onWorkbenchClick } from "./actions.js";
import { wireForm } from "./form.js";
import { wireMore } from "./more.js";
import { wireOperation } from "./operation.js";
import { createPage } from "./page.js";
import { detailOf } from "./dom.js";
import { openNow, refreshStage, select } from "./stage.js";
import type { ScheduleHost } from "./types.js";

const OPEN_KEY = "mw-schedule-open";

/**
 * The Schedule page: create, edit, pause or delete a conversation task, and review an alarm another plugin registered. The page
 * is drawn by the server; this opens its rows and reads it again after a change.
 */
export function scheduleClient(host: ScheduleHost): void {
  const page = createPage(host);
  if (!page) return;
  const { list, workbench } = page;
  wireOperation(page);
  wireForm(page);
  wireMore(page);
  // Keep a notice received during editing. Closing the editor or completing the write releases it. A notice while the page is
  // hidden is held by the host until it shows again.
  let pendingRefresh: AbortSignal | undefined, observer: MutationObserver | undefined;
  const blocked = () => openNow(page).kind === "form" || page.creating || page.operationBusy || page.changing > 0 || page.operationDialog.open;
  const watch = () => {
    if (observer) return;
    observer = new MutationObserver(retry);
    observer.observe(workbench, { subtree: true, attributes: true, attributeFilter: ["open", "hidden", "disabled", "aria-busy"] });
  };
  const apply = async () => {
    if (!pendingRefresh || pendingRefresh.aborted) return;
    const open = openNow(page);
    if (open.kind === "form" || blocked()) { watch(); return; }
    observer?.disconnect(); observer = undefined;
    const signal = pendingRefresh;
    pendingRefresh = undefined;
    const drawn = await refreshStage(page, open.id, open.kind === "none" ? "task" : open.kind, true, false, signal, blocked);
    if (!drawn && !signal.aborted && blocked()) {
      pendingRefresh ??= signal;
      watch();
    }
  };
  const retry = () => { void apply().catch(error => host.showToast(molisWorkRequest.text(error), true)); };
  const off = host.onRefresh?.(({ signal }) => { pendingRefresh = signal; return apply(); });
  host.scope.signal.addEventListener("abort", () => { observer?.disconnect(); off?.(); }, { once: true });
  list.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest("[data-schedule-new]")) return;
    const row = target.closest<HTMLElement>("[data-schedule-row]");
    if (!row) return;
    const kind = row.dataset.scheduleKind === "task" ? "task" : "job";
    select(page, kind === "task" ? row.dataset.scheduleTaskId : row.dataset.scheduleJobId, kind);
  });
  workbench.addEventListener("click", event => void onWorkbenchClick(page, event));
  // Another page opens one task by its id (a risk's review sends the person here): its detail opens; a task this
  // page does not hold (deleted, or another project's) is told to the workbench, which neither names it nor carries it.
  workbench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown; intent?: unknown } | undefined>).detail;
    const itemId = detail?.itemId;
    if (typeof itemId !== "string" || !itemId) return;
    event.preventDefault();
    if (detailOf(workbench, itemId)) select(page, itemId, "task", detail?.quiet !== true && detail?.intent !== "restore");
    else workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId } }));
  });
  const pending = sessionStorage.getItem(OPEN_KEY);
  if (pending) {
    sessionStorage.removeItem(OPEN_KEY);
    // Tab restore collapses the stage in the same initialization turn; a microtask lets a task just created or paused stay open on its conversation.
    queueMicrotask(() => select(page, pending, "task"));
  }
}

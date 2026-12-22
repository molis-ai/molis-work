import { createFailureToast, readStoredText, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { onWorkbenchClick, wireForm, wireOperation } from "./controllers.js";
import { wireClocks, wireReschedule } from "./pickers.js";
import { detailOf, required, type ScheduleHost, type SchedulePage } from "./shared.js";
import { openNow, refreshStage, select, wireMore } from "./stage.js";
import { mountScheduleWorkbench } from "./workbench.js";

const OPEN_KEY = "mw-schedule-open";

/** Claim the frame before drawing the initial list and connecting its controls. */
function createPage(host: ScheduleHost): SchedulePage | null {
  const workbench = host.root, scope = host.mountPluginClient(workbench);
  if (!scope) return null;
  mountScheduleWorkbench(host);
  const list = required<HTMLElement>(workbench, "[data-schedule-list]");
  return {
    host, scope, workbench, list, failure: createFailureToast(workbench, scope),
    pane: required(workbench, "[data-schedule-create-pane]"),
    form: required<HTMLFormElement>(workbench, "[data-schedule-create-form]"),
    errorEl: required(workbench, "[data-schedule-create-error]"),
    operationDialog: required<HTMLDialogElement>(workbench, "[data-schedule-operation-dialog]"),
    operationForm: required<HTMLFormElement>(workbench, "[data-schedule-operation-form]"),
    editingTaskId: "", creating: false, operationReview: null, operationBusy: false, changing: 0, hinting: 0, refreshing: 0, extended: false, latestRefresh: null,
  };
}

/**
 * The Schedule page: create, edit, pause or delete a conversation task, and review an alarm another plugin registered. The frame
 * opens the authorized first page and refreshes its rows after a change.
 */
export function scheduleClient(host: ScheduleHost): void {
  const page = createPage(host);
  if (!page) return;
  const { list, workbench } = page;
  wireOperation(page);
  wireForm(page);
  wireClocks(workbench, page.scope.signal);
  wireReschedule(workbench, page.scope.signal);
  let pendingTask: { id: string; quiet: boolean; markRead: boolean } | undefined;
  // The frame stops waiting for a quiet restore on user input. A late page may add rows but must not open one.
  const interruptRestore = (event: Event) => {
    if (event.isTrusted && pendingTask?.quiet) pendingTask = undefined;
  };
  for (const type of ["pointerdown", "keydown"]) {
    document.addEventListener(type, interruptRestore, { capture: true, signal: page.scope.signal });
  }
  const nextPage = wireMore(page, () => reveal());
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
  const retry = () => { void apply().catch(error => page.failure(error)); };
  const off = host.onRefresh?.(({ signal }) => { pendingRefresh = signal; return apply(); });
  page.scope.own(() => { observer?.disconnect(); off?.(); });
  list.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest("[data-schedule-new]")) return;
    const row = target.closest<HTMLElement>("[data-schedule-row]");
    if (!row) return;
    const kind = row.dataset.scheduleKind === "task" ? "task" : "job";
    select(page, kind === "task" ? row.dataset.scheduleTaskId : row.dataset.scheduleJobId, kind);
  }, { signal: page.scope.signal });
  workbench.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-schedule-list], [data-schedule-stage-workspace]")) pendingTask = undefined;
    void onWorkbenchClick(page, event);
  }, { signal: page.scope.signal });
  // The directory orders tasks by due time, the page by last change. Each appended page, including
  // a successful retry, advances only the latest choice. Returning to the list cancels it.
  const reveal = () => {
    if (!pendingTask || !page.scope.alive) return;
    const { id, markRead } = pendingTask;
    if (detailOf(workbench, id)) {
      pendingTask = undefined;
      select(page, id, "task", markRead);
      return;
    }
    // Pressing retry can itself cancel a quiet restore. The page is still wanted, just not the old selection.
    if (nextPage(() => pendingTask ? reveal() : nextPage())) return;
    pendingTask = undefined;
    workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
  };
  workbench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown; intent?: unknown } | undefined>).detail;
    const itemId = detail?.itemId;
    if (itemId === null && detail?.intent === "reset") pendingTask = undefined;
    if (typeof itemId !== "string" || !itemId) return;
    event.preventDefault();
    const quiet = detail?.quiet === true;
    pendingTask = { id: itemId, quiet, markRead: !quiet && detail?.intent !== "restore" };
    reveal();
  }, { signal: page.scope.signal });
  const pending = readStoredText(OPEN_KEY, "session");
  if (pending) {
    writeStoredText(OPEN_KEY, null, "session");
    // Tab restore collapses the stage in the same initialization turn; a microtask lets a task just created or paused stay open on its conversation.
    queueMicrotask(() => select(page, pending, "task"));
  }
}

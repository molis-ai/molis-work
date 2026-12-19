import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { detailOf, required, showFailure, showMessage } from "./dom.js";
import type { SchedulePage } from "./page.js";
import { post } from "./request.js";
import { refreshStage } from "./stage.js";

const uiText = globalThis.t;

const error = (page: SchedulePage) => required(page.operationForm, "[data-operation-review-error]");

const lock = (page: SchedulePage, busy: boolean) => {
  const { operationForm, operationReview } = page;
  page.operationBusy = busy;
  operationForm.setAttribute("aria-busy", String(busy));
  operationForm.querySelectorAll("button").forEach(button => { button.disabled = busy; });
  required<HTMLButtonElement>(operationForm, "[type=submit]").disabled = busy || !operationReview?.input;
};

/** What the decision would do, in words the person reads before confirming. */
function warning(_page: SchedulePage, decision: string): string {
  return decision === "retry" ? uiText.text("schedule.operation.warning-retry") : uiText.text("schedule.operation.warning-skip");
}

/** Fills the dialog from the operation's detail: what it is, what it was given, and what the decision does. */
function readOperation(page: SchedulePage, id: string, decision: string): void {
  const { workbench, operationForm } = page, detail = detailOf(workbench, "operation:" + id);
  const button = [...(detail?.querySelectorAll<HTMLElement>("[data-schedule-operation-decision]") ?? [])].find(item => item.dataset.scheduleOperationDecision === decision);
  const dueAt = button?.dataset.occurrenceDueAt;
  page.operationReview = { id, decision, input: button ? { decision, ...(dueAt === undefined ? {} : { occurrence_due_at: dueAt }) } : null };
  required(operationForm, "[data-operation-review-title]").textContent = detail?.querySelector("h1")?.textContent ?? "";
  required(operationForm, "[data-operation-review-target]").textContent = detail?.querySelector("[data-schedule-operation-target]")?.textContent ?? "";
  required(operationForm, "[data-operation-review-input]").textContent = detail?.querySelector("[data-schedule-operation-input]")?.textContent ?? "";
  required(operationForm, "[data-operation-review-warning]").textContent = button ? warning(page, decision) : uiText.text("schedule.operation.changed");
  lock(page, false);
}

/** Opens the review of one decision about an unknown outcome. */
export function openOperation(page: SchedulePage, id: string, decision: string): void {
  if (page.operationBusy) return;
  readOperation(page, id, decision);
  showMessage(error(page), "");
  required(page.operationForm, "[data-operation-review-refresh]").hidden = false;
  page.operationDialog.showModal();
}

export function wireOperation(page: SchedulePage): void {
  const { operationDialog, operationForm } = page, { signal } = page.scope;
  operationForm.querySelectorAll("[data-schedule-operation-close]").forEach(button => button.addEventListener("click", () => { if (!page.operationBusy) operationDialog.close(); }, { signal }));
  operationDialog.addEventListener("cancel", event => { if (page.operationBusy) event.preventDefault(); }, { signal });
  const refresh = required<HTMLButtonElement>(operationForm, "[data-operation-review-refresh]");
  const reread = async () => {
    if (page.operationBusy || !page.operationReview) return;
    const { id, decision } = page.operationReview;
    refresh.hidden = false;
    lock(page, true); showMessage(error(page), "");
    try { await refreshStage(page, "operation:" + id, "job", true); readOperation(page, id, decision); }
    catch (failure) {
      showFailure(error(page), failure, uiText.text("schedule.error.refresh"), { retry: reread });
      if (codeOf(failure) === UI_HOST_CLIENT_CODES.uncoded) error(page).prepend(uiText.text("schedule.error.refresh"), " ");
      refresh.hidden = stepOf(failure) === "retry";
    } finally { lock(page, false); }
  };
  refresh.addEventListener("click", reread, { signal });
  operationForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (page.operationBusy || !page.operationReview?.input) return;
    const { id, input } = page.operationReview;
    refresh.hidden = false;
    lock(page, true); showMessage(error(page), "");
    try {
      await post(page.host, "/operations/" + encodeURIComponent(id) + "/recover", input, uiText.text("schedule.error.restore-operation"), page.scope);
      page.operationReview.input = null;
      await refreshStage(page, "operation:" + id, "job", true);
      operationDialog.close();
    } catch (failure) {
      const written = !page.operationReview.input;
      const fallback = written ? uiText.text("schedule.error.refresh") : uiText.text("schedule.error.restore-operation");
      showFailure(error(page), failure, fallback, { check_result: reread, retry: written ? reread : undefined });
      refresh.hidden = stepOf(failure) === "check_result" || (written && stepOf(failure) === "retry");
    }
    finally { lock(page, false); }
  }, { signal });
}

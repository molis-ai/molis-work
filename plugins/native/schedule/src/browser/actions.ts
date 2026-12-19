import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { showActionStatus } from "./dom.js";
import { rescheduleAt } from "./reschedule.js";
import { openEdit } from "./form.js";
import { openOperation } from "./operation.js";
import type { SchedulePage } from "./page.js";
import { post } from "./request.js";
import { collapse, refreshStage } from "./stage.js";

const uiText = globalThis.t;

/** Asks the Host to change one thing, then reads the page again; a failure is said under the detail's buttons. */
async function change(page: SchedulePage, button: HTMLButtonElement, fallback: string, write: () => Promise<unknown>, then: () => Promise<unknown>): Promise<void> {
  button.disabled = true;
  page.changing += 1;
  try {
    await write();
    await then();
  } catch (error) {
    showActionStatus(button, fallback, error, { check_result: () => void then().catch(page.failure) });
    button.disabled = false;
  } finally {
    page.changing = Math.max(0, page.changing - 1);
  }
}

/** A refresh button on a detail that keeps its review (the reminder's or the operation's): a failure is said under its buttons. */
async function refreshDetail(page: SchedulePage, button: HTMLButtonElement, id: string): Promise<void> {
  button.hidden = false;
  button.disabled = true;
  page.changing += 1;
  try {
    await refreshStage(page, id, "job", true);
  } catch (error) {
    button.hidden = stepOf(error) === "retry";
    showActionStatus(button, uiText.text("schedule.error.refresh"), error, { retry: () => void refreshDetail(page, button, id) });
  } finally {
    page.changing = Math.max(0, page.changing - 1);
    button.disabled = false;
  }
}

/** Permanently deletes a task and its turns after danger confirmation (irreversible, C-08). */
async function deleteTask(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleTaskDelete ?? "";
  const ok = await host.confirm({
    title: uiText.text("schedule.delete.confirm-title"),
    body: uiText.text("schedule.delete.confirm-body"),
    confirmLabel: uiText.text("schedule.delete.confirm-action"),
    cancelLabel: uiText.text("schedule.action.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await change(page, button, uiText.text("schedule.error.delete"), async () => {
    await post(host, "/tasks/" + encodeURIComponent(id) + "/delete", {}, uiText.text("schedule.error.delete"), page.scope);
  }, () => refreshStage(page));
}

/** Pauses or resumes a conversation task. */
function toggleTask(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleTaskId ?? "", enabled = button.dataset.scheduleTaskEnabledAction === "true";
  return change(page, button, uiText.text("schedule.error.update"), () => post(host, "/tasks/" + encodeURIComponent(id) + "/enabled", { enabled }, uiText.text("schedule.error.update"), page.scope), () => refreshStage(page, id, "task"));
}

/** Pauses or resumes an alarm another plugin registered (or an operation on one). */
function toggleJob(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleJobId ?? "", enabled = button.dataset.scheduleEnabledAction === "true";
  return change(page, button, uiText.text("schedule.error.update"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/enabled", { enabled }, uiText.text("schedule.error.update"), page.scope), () => refreshStage(page, button.dataset.scheduleDetailId || id, "job"));
}

/** Gives a reminder skipped after a missed time the day and time picked above the button (read as local time, sent with its zone). */
function rescheduleReminder(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleReminderReschedule ?? "";
  const picked = rescheduleAt(button.closest("[data-schedule-detail]"));
  if ("missing" in picked) {
    showActionStatus(button, uiText.text(picked.missing === "day" ? "schedule.error.reschedule-time" : "schedule.error.time-of-day"));
    picked.box?.focus();
    return Promise.resolve();
  }
  const { at } = picked;
  if (Number.isNaN(at.getTime())) { showActionStatus(button, uiText.text("schedule.error.reschedule-time")); return Promise.resolve(); }
  // The same bounds Schedule checks, said here in the page's language before anything is sent.
  if (at.getTime() < Date.now() - 60_000) { showActionStatus(button, uiText.text("schedule.error.reschedule-past")); return Promise.resolve(); }
  if (at.getTime() > Date.now() + 366 * 24 * 60 * 60 * 1000) { showActionStatus(button, uiText.text("schedule.error.reschedule-far")); return Promise.resolve(); }
  return change(page, button, uiText.text("schedule.error.reschedule"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/reschedule-reminder", { at: at.toISOString() }, uiText.text("schedule.error.reschedule"), page.scope), () => refreshStage(page, id, "job"));
}

/** Deletes a skipped reminder; it will not ring again, so it is not asked twice. The list is read again without it. */
function deleteReminder(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleReminderDelete ?? "";
  return change(page, button, uiText.text("schedule.error.delete-reminder"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/delete-reminder", {}, uiText.text("schedule.error.delete-reminder"), page.scope), () => refreshStage(page));
}

/** What a click on the workbench asks for, by the first control it landed on. */
export async function onWorkbenchClick(page: SchedulePage, event: Event): Promise<void> {
  const target = event.target as Element, hit = <E extends HTMLElement>(selector: string) => target.closest<E>(selector);
  const decision = hit("[data-schedule-operation-decision]");
  if (decision) { openOperation(page, decision.dataset.operationId ?? "", decision.dataset.scheduleOperationDecision ?? ""); return; }
  const operationRefresh = hit<HTMLButtonElement>("[data-schedule-operation-refresh]");
  if (operationRefresh) { await refreshDetail(page, operationRefresh, "operation:" + (operationRefresh.dataset.scheduleOperationRefresh ?? "")); return; }
  const reschedule = hit<HTMLButtonElement>("[data-schedule-reminder-reschedule]");
  if (reschedule) { await rescheduleReminder(page, reschedule); return; }
  const remove = hit<HTMLButtonElement>("[data-schedule-reminder-delete]");
  if (remove) { await deleteReminder(page, remove); return; }
  if (hit("[data-schedule-collapse]")) { collapse(page); return; }
  const edit = hit("[data-schedule-task-edit]");
  if (edit) { openEdit(page, edit); return; }
  const deleting = hit<HTMLButtonElement>("[data-schedule-task-delete]");
  if (deleting) { await deleteTask(page, deleting); return; }
  const task = hit<HTMLButtonElement>("[data-schedule-task-enabled-action]");
  if (task) { await toggleTask(page, task); return; }
  const job = hit<HTMLButtonElement>("[data-schedule-enabled-action]");
  if (job) await toggleJob(page, job);
}

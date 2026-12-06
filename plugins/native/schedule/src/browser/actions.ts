import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { showActionStatus } from "./dom.js";
import { openEdit } from "./form.js";
import { openOperation } from "./operation.js";
import type { SchedulePage } from "./page.js";
import { openRecovery } from "./recovery.js";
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
    showActionStatus(button, messageOf(error) || fallback);
    button.disabled = false;
  } finally {
    page.changing = Math.max(0, page.changing - 1);
  }
}

/** A refresh button on a detail that keeps its review (the reminder's or the operation's): a failure is said under its buttons. */
async function refreshDetail(page: SchedulePage, button: HTMLButtonElement, id: string): Promise<void> {
  button.disabled = true;
  page.changing += 1;
  try {
    await refreshStage(page, id, "job", true);
  } catch (error) {
    showActionStatus(button, messageOf(error));
  } finally {
    page.changing = Math.max(0, page.changing - 1);
    button.disabled = false;
  }
}

/**
 * Archives a task at once: archiving keeps everything of it, so it is undone rather than confirmed first (decision 70). The toast's
 * 「撤销」 puts it back. Archived tasks are listed nowhere, so the toast is where it is put back from.
 */
async function archive(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleTaskArchive ?? "";
  await change(page, button, uiText.text("schedule.error.archive"), async () => {
    await post(host, "/tasks/" + encodeURIComponent(id) + "/archive", {}, uiText.text("schedule.error.archive"));
    host.showToast(uiText.text("schedule.archive.done"), { undo: () => { void restore(page, id); } });
  }, () => refreshStage(page));
}

/** Puts an archived task back as it was and opens it again; a failure is a toast, as the button it came from is gone. */
async function restore(page: SchedulePage, id: string): Promise<void> {
  const { host } = page;
  page.changing += 1;
  try {
    await post(host, "/tasks/" + encodeURIComponent(id) + "/restore", {}, uiText.text("schedule.error.restore"));
    await refreshStage(page, id, "task");
  } catch (error) {
    host.showToast(messageOf(error) || uiText.text("schedule.error.restore"), true);
  } finally {
    page.changing = Math.max(0, page.changing - 1);
  }
}

/** Pauses or resumes a conversation task. */
function toggleTask(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleTaskId ?? "", enabled = button.dataset.scheduleTaskEnabledAction === "true";
  return change(page, button, uiText.text("schedule.error.update"), () => post(host, "/tasks/" + encodeURIComponent(id) + "/enabled", { enabled }, uiText.text("schedule.error.update")), () => refreshStage(page, id, "task"));
}

/** Pauses or resumes an alarm another plugin registered (or an operation on one). */
function toggleJob(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleJobId ?? "", enabled = button.dataset.scheduleEnabledAction === "true";
  return change(page, button, uiText.text("schedule.error.update"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/enabled", { enabled }, uiText.text("schedule.error.update")), () => refreshStage(page, button.dataset.scheduleDetailId || id, "job"));
}

/** Gives a reminder skipped after a missed time the new time picked beside the button (read as local time, sent with its zone). */
function rescheduleReminder(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleReminderReschedule ?? "";
  const value = button.closest("[data-schedule-detail]")?.querySelector<HTMLInputElement>("[data-schedule-reschedule-at]")?.value ?? "";
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) { showActionStatus(button, uiText.text("schedule.error.reschedule-time")); return Promise.resolve(); }
  // The same bounds Schedule checks, said here in the page's language before anything is sent.
  if (at.getTime() < Date.now() - 60_000) { showActionStatus(button, uiText.text("schedule.error.reschedule-past")); return Promise.resolve(); }
  if (at.getTime() > Date.now() + 366 * 24 * 60 * 60 * 1000) { showActionStatus(button, uiText.text("schedule.error.reschedule-far")); return Promise.resolve(); }
  return change(page, button, uiText.text("schedule.error.reschedule"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/reschedule-reminder", { at: at.toISOString() }, uiText.text("schedule.error.reschedule")), () => refreshStage(page, id, "job"));
}

/** Deletes a skipped reminder; it will not ring again, so it is not asked twice. The list is read again without it. */
function deleteReminder(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host } = page, id = button.dataset.scheduleReminderDelete ?? "";
  return change(page, button, uiText.text("schedule.error.delete-reminder"), () => post(host, "/jobs/" + encodeURIComponent(id) + "/delete-reminder", {}, uiText.text("schedule.error.delete-reminder")), () => refreshStage(page));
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
  const recover = hit("[data-schedule-reminder-recover]");
  if (recover) { openRecovery(page, recover.dataset.scheduleJobId ?? ""); return; }
  const reminderRefresh = hit<HTMLButtonElement>("[data-schedule-reminder-refresh]");
  if (reminderRefresh) { await refreshDetail(page, reminderRefresh, reminderRefresh.dataset.scheduleReminderRefresh ?? ""); return; }
  if (hit("[data-schedule-collapse]")) { collapse(page); return; }
  const edit = hit("[data-schedule-task-edit]");
  if (edit) { openEdit(page, edit); return; }
  const archiving = hit<HTMLButtonElement>("[data-schedule-task-archive]");
  if (archiving) { await archive(page, archiving); return; }
  const task = hit<HTMLButtonElement>("[data-schedule-task-enabled-action]");
  if (task) { await toggleTask(page, task); return; }
  const job = hit<HTMLButtonElement>("[data-schedule-enabled-action]");
  if (job) await toggleJob(page, job);
}

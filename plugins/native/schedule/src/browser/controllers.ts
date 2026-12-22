import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, createImeGuard, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { clock, rescheduleAt, syncClock } from "./pickers.js";
import { detailOf, post, read, required, showActionStatus, showFailure, showMessage, type Readiness, type SchedulePage, type TaskAnswer } from "./shared.js";
import { closeForm, collapse, refreshStage, showForm } from "./stage.js";

const uiText = globalThis.t;

// ---- Operation recovery dialog ----

const operationError = (page: SchedulePage) => required(page.operationForm, "[data-operation-review-error]");

const lockOperation = (page: SchedulePage, busy: boolean) => {
  const { operationForm, operationReview } = page;
  page.operationBusy = busy;
  operationForm.setAttribute("aria-busy", String(busy));
  operationForm.querySelectorAll("button").forEach(button => { button.disabled = busy; });
  required<HTMLButtonElement>(operationForm, "[type=submit]").disabled = busy || !operationReview?.input;
};

/** What the decision would do, in words the person reads before confirming. */
function warning(decision: string): string {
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
  required(operationForm, "[data-operation-review-warning]").textContent = button ? warning(decision) : uiText.text("schedule.operation.changed");
  lockOperation(page, false);
}

/** Opens the review of one decision about an unknown outcome. */
function openOperation(page: SchedulePage, id: string, decision: string): void {
  if (page.operationBusy) return;
  readOperation(page, id, decision);
  showMessage(operationError(page), "");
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
    lockOperation(page, true); showMessage(operationError(page), "");
    try { await refreshStage(page, "operation:" + id, "job", true); readOperation(page, id, decision); }
    catch (failure) {
      showFailure(operationError(page), failure, uiText.text("schedule.error.refresh"), { retry: reread });
      if (codeOf(failure) === UI_HOST_CLIENT_CODES.uncoded) operationError(page).prepend(uiText.text("schedule.error.refresh"), " ");
      refresh.hidden = stepOf(failure) === "retry";
    } finally { lockOperation(page, false); }
  };
  refresh.addEventListener("click", reread, { signal });
  operationForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (page.operationBusy || !page.operationReview?.input) return;
    const { id, input } = page.operationReview;
    refresh.hidden = false;
    lockOperation(page, true); showMessage(operationError(page), "");
    try {
      await post(page.host, "/operations/" + encodeURIComponent(id) + "/recover", input, uiText.text("schedule.error.restore-operation"), page.scope);
      page.operationReview.input = null;
      await refreshStage(page, "operation:" + id, "job", true);
      operationDialog.close();
    } catch (failure) {
      const written = !page.operationReview.input;
      const fallback = written ? uiText.text("schedule.error.refresh") : uiText.text("schedule.error.restore-operation");
      showFailure(operationError(page), failure, fallback, { check_result: reread, retry: written ? reread : undefined });
      refresh.hidden = stepOf(failure) === "check_result" || (written && stepOf(failure) === "retry");
    }
    finally { lockOperation(page, false); }
  }, { signal });
}

// ---- Create / edit task form ----

const field = (form: HTMLFormElement, name: string) => required<HTMLInputElement | HTMLTextAreaElement>(form, `[name=${name}]`);

/** The form while a write is on its way: nothing in it can be changed, opened again or left. */
function setCreating(page: SchedulePage, busy: boolean): void {
  const { form, workbench } = page;
  page.creating = busy;
  form.setAttribute("aria-busy", String(busy));
  required(form, ".mw-form__body").inert = busy;
  workbench.querySelectorAll<HTMLButtonElement>("[data-schedule-new], [data-schedule-create-close]").forEach(button => { button.disabled = busy; });
  const submit = required<HTMLButtonElement>(form, "[type=submit]");
  submit.disabled = busy;
  submit.textContent = busy ? uiText.text("schedule.form.saving") : page.editingTaskId ? uiText.text("schedule.form.save") : uiText.text("schedule.action.create");
}

const showHints = (page: SchedulePage, ready?: Readiness) =>
  page.workbench.querySelectorAll<HTMLElement>("[data-schedule-hint]").forEach(node => { node.hidden = !ready || ready[node.dataset.scheduleHint as keyof Readiness] !== false; });

/** The hints belong to one opening of the form: opening it again hides them and numbers the opening. */
function hint(page: SchedulePage): number {
  showHints(page);
  return ++page.hinting;
}

/** Asks what is not set up yet and says it in the form, unless a later opening has taken its place. A failed read says nothing. */
function readHints(page: SchedulePage, opening: number): Promise<void> {
  return read<Readiness>(page.host, "/readiness", undefined, page.scope).then(ready => { if (opening === page.hinting) showHints(page, ready); }).catch(() => undefined);
}

/** The form for a new task or an edit. */
function openForm(page: SchedulePage, editing: string): void {
  const { workbench } = page;
  page.editingTaskId = editing;
  syncClock(field(page.form, "time") as HTMLInputElement);
  const heading = workbench.querySelector("[data-schedule-form-title]");
  if (heading) heading.textContent = editing ? uiText.text("schedule.form.edit-title") : uiText.text("schedule.action.new");
  setCreating(page, false);
  showMessage(page.errorEl, "");
  showForm(page);
}

/**
 * The daily-time field, shown for a daily task and a new one, left out (hidden and not sent) for a one-off task, whose day and
 * time (`when`, as its detail wrote it) are shown instead and cannot be changed here. `null`: not a one-off task.
 */
function setOnce(form: HTMLFormElement, when: string | null): void {
  const once = when !== null, input = field(form, "time") as HTMLInputElement;
  input.disabled = once;
  required(form, ".schedule-time-field").hidden = once;
  required(form, "[data-schedule-form-once]").hidden = !once;
  required(form, "[data-schedule-form-once-at]").textContent = when ?? "";
}

/** Opens the form, in the detail pane, to edit the task whose detail the button is in. */
function openEdit(page: SchedulePage, button: HTMLElement): void {
  const { form } = page, detail = button.closest<HTMLElement>("[data-schedule-detail]");
  if (!detail || page.creating) return;
  field(form, "title").value = detail.querySelector("h1")?.textContent ?? "";
  field(form, "instructions").value = required<HTMLTextAreaElement>(detail, "[data-schedule-task-instructions]").value;
  const time = required<HTMLInputElement>(detail, "[data-schedule-task-time]");
  field(form, "time").value = time.value;
  // A one-off task has no daily time to change (its time is set where it was scheduled, e.g. a risk's review): the field is
  // left out, so an edit cannot look like it moved the time and then keep the old one; the day and time it runs are said instead.
  setOnce(form, time.getAttribute("data-schedule-task-once"));
  required<HTMLInputElement>(form, "[name=notify_important]").checked = required<HTMLInputElement>(detail, "[data-schedule-task-notify]").value === "true";
  hint(page);
  openForm(page, button.dataset.scheduleTaskEdit ?? "");
  field(form, "title").focus();
}

function openNew(page: SchedulePage): void {
  if (page.creating) return;
  page.form.reset();
  setOnce(page.form, null);
  openForm(page, "");
  void readHints(page, hint(page));
  field(page.form, "title").focus();
}

/** The daily time as it is sent (`930` reads `09:30`); one that is not a time of day is said on the box, in the page's words. */
function settleTime(form: HTMLFormElement): void {
  const box = field(form, "time") as HTMLInputElement, time = clock(box.value);
  if (box.disabled) return;
  if (time) box.value = time;
  box.setCustomValidity(time ? "" : uiText.text("schedule.error.time-of-day"));
  syncClock(box);
}

async function submitForm(page: SchedulePage): Promise<void> {
  const { form, host } = page;
  if (page.creating) return;
  settleTime(form);
  if (!form.reportValidity()) return;
  const data = new FormData(form), editing = page.editingTaskId;
  setCreating(page, true);
  showMessage(page.errorEl, "");
  try {
    const result = await post<TaskAnswer>(host, editing ? "/tasks/" + encodeURIComponent(editing) + "/update" : "/tasks", {
      title: String(data.get("title") ?? ""),
      instructions: String(data.get("instructions") ?? ""),
      time: String(data.get("time") ?? ""),
      notify_important: data.get("notify_important") === "on",
    }, uiText.text("schedule.error.save"), page.scope);
    page.editingTaskId = result.task.task_id;
    if (await refreshStage(page, result.task.task_id, "task")) {
      form.reset();
      page.editingTaskId = "";
    }
  } catch (error) {
    const fallback = page.editingTaskId ? uiText.text("schedule.error.save") : uiText.text("schedule.error.create");
    showFailure(page.errorEl, error, fallback, { retry: () => void submitForm(page), retry_save: () => void submitForm(page), check_result: () => void refreshStage(page) });
  } finally {
    setCreating(page, false);
  }
}

/** Leaves the form for what was on show before it: the task being edited, or nothing. */
function leaveForm(page: SchedulePage): void {
  if (!page.creating) closeForm(page, page.editingTaskId || null);
}

export function wireForm(page: SchedulePage): void {
  const { form, pane, workbench } = page, { signal } = page.scope;
  // A model set up meanwhile (another pane or tab) takes its hint away from a new-task form that is open; the answer is numbered like an opening.
  document.addEventListener("molis-work:model-ready", () => { if (!pane.hidden && !page.editingTaskId) void readHints(page, ++page.hinting); }, { signal });
  workbench.querySelector("[data-schedule-new]")?.addEventListener("click", () => openNew(page), { signal });
  workbench.querySelectorAll("[data-schedule-create-close]").forEach(button => button.addEventListener("click", () => leaveForm(page), { signal }));
  const ime = createImeGuard();
  ime.bind(form, signal);
  form.addEventListener("keydown", event => { if (event.key === "Escape" && !ime.isActive(event)) { event.preventDefault(); leaveForm(page); } }, { signal });
  form.addEventListener("submit", event => { event.preventDefault(); void submitForm(page); }, { signal });
}

// ---- Workbench click / mutation actions ----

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

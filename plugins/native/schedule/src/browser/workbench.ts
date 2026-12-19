import { escapeHtml, icon, mountPluginStage, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleJobRecord } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ScheduleListPage } from "../actions.js";
import type { ScheduleConversationTaskView } from "../tasks.js";
import type { ScheduleJobView } from "../reminder-management.js";
import { scheduleWakeupNoteText } from "../wakeup-notes.js";
import { renderClock } from "./clock.js";
import { scheduleDate } from "./dom.js";
import { renderOperationRow, renderOperationDetail, renderOperationRecoveryDialog } from "./operation-ui.js";
import { renderReschedule } from "./reschedule.js";
import type { ScheduleHost } from "./types.js";

/** A missing or failed read must never replace a person's list with an empty state. */
function rows({ data }: UiPageData, pluginId: string) {
  const page = data as Partial<ScheduleListPage> | undefined;
  if (!Array.isArray(page?.tasks) || !Array.isArray(page.jobs) || !Array.isArray(page.operations)
    || typeof page.alarm_total !== "number" || !(page.next_cursor === null || typeof page.next_cursor === "string"))
    throw new Error(uiText.text("schedule.error.refresh"));
  const { tasks, jobs, operations, next_cursor, alarm_total } = page;
  const taskRows = tasks.map(renderTaskRow).join("");
  const jobRows = jobs.map(renderScheduleRow).join("") + operations.map(renderOperationRow).join("");
  // The fold holds this page's alarms and counts all of them; a later page adds its alarms to the fold already shown.
  const jobFold = jobs.length + operations.length === 0
    ? ""
    : `<details class="mw-collection-fold" open data-schedule-alarms><summary><span class="mw-collection-caret">${icon("chevron-right")}</span><strong>${uiText("schedule.list.other-alarms")}</strong><small>${alarm_total}</small></summary>${jobRows}</details>`;
  const more = next_cursor
    ? `<button class="mw-btn mw-btn--ghost schedule-more" type="button" data-schedule-more="${escapeHtml(next_cursor)}">${uiText("schedule.list.more")}</button>` : "";
  const empty = tasks.length === 0 && jobs.length === 0 && operations.length === 0 && !next_cursor;
  const listBody = empty
    ? `<div class="mw-empty" data-schedule-empty><span class="mw-empty__mark">${icon("timer")}</span><h1>${uiText("schedule.list.empty-title")}</h1><p>${uiText("schedule.list.empty-body")}</p></div>`
    : `${taskRows}${jobFold}${more}`;
  const details = tasks.map(renderTaskDetail).join("") + jobs.map(job => renderScheduleDetail(job, pluginId)).join("") + operations.map(renderOperationDetail).join("");
  return { listBody, details };
}

/** Only the changing rows and details. The live form, dialog and list chrome stay mounted. */
export function scheduleRows(answer: UiPageData, pluginId: string) {
  const { listBody, details } = rows(answer, pluginId);
  const list = document.createElement("div"), workspace = document.createElement("div");
  list.innerHTML = listBody;
  workspace.innerHTML = details;
  return { list, workspace };
}

export function mountScheduleWorkbench(host: ScheduleHost): void {
  const { root } = host, { listBody, details } = rows(host.view.initial, host.pluginId);
  root.dataset.scheduleWorkbench = "";
  mountPluginStage(root, { label: uiText.text("schedule.directory.name"), dataset: "schedule", body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-schedule-list>
      <header class="plugin-stage-chrome schedule-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-schedule-new>${icon("plus")}<span>${uiText("schedule.action.new")}</span></button>
      </header>
      ${listBody}
    </div>
    <div class="plugin-stage-workspace" data-schedule-stage-workspace hidden>
      ${renderTaskForm(host.route("/settings/workspaces"))}
      ${details}
      <div class="mw-detail-empty mw-empty" data-schedule-detail-empty>${icon("timer")}<h1>${uiText("schedule.detail.choose")}</h1></div>
    </div>
    ${renderOperationRecoveryDialog()}
  ` });
}

/** New and edit are written in the right-hand pane, where a task's detail goes (decided 2026-11-04: no dialog). */
function renderTaskForm(workspaces: string): string {
  return `<section class="mw-detail schedule-task-form" data-schedule-create-pane aria-labelledby="schedule-create-title" hidden>
    <header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-schedule-create-close aria-label="${uiText("schedule.action.back")}" title="${uiText("schedule.action.back")}">${icon("chevron-right")}</button></header>
    <form class="mw-form" data-schedule-create-form>
      <header class="mw-form__header"><div><h2 id="schedule-create-title" data-schedule-form-title>${uiText("schedule.action.new")}</h2><p>${uiText("schedule.form.help")}</p></div></header>
      <div class="mw-form__body">
        <label class="mw-field"><span class="mw-field__label">${uiText("schedule.form.title")}</span><input class="mw-input" name="title" required autocomplete="off" placeholder="${uiText("schedule.form.title-placeholder")}"></label>
        <label class="mw-field"><span class="mw-field__label">${uiText("schedule.form.instructions")}</span><textarea class="mw-textarea" name="instructions" rows="5" required placeholder="${uiText("schedule.form.instructions-placeholder")}"></textarea><small class="mw-field__hint">${uiText("schedule.form.instructions-hint")}</small></label>
        <div class="mw-field schedule-time-field"><label class="mw-field__label" for="schedule-daily-time">${uiText("schedule.form.daily")}</label>${renderClock('id="schedule-daily-time" name="time" required aria-describedby="schedule-daily-time-hint"', "09:00")}<small class="mw-field__hint" id="schedule-daily-time-hint">${uiText("schedule.form.time-hint")}</small></div>
        <div class="mw-field schedule-once-field" data-schedule-form-once hidden><span class="mw-field__label">${uiText("schedule.form.once")}</span><p class="schedule-once-at" data-schedule-form-once-at></p><small class="mw-field__hint">${uiText("schedule.form.once-hint")}</small></div>
        <label class="mw-check-row"><input class="mw-check" type="checkbox" name="notify_important" checked><span>${uiText("schedule.form.notify")}</span></label>
        <div class="mw-alert mw-alert--warning" data-schedule-hint="model" role="status" hidden>
          <span>${uiText("schedule.hint.model")}<span class="mw-failure-actions">${renderButton({ href: "/settings/models", label: uiText.text("schedule.hint.model-link") })}</span></span>
        </div>
        <div class="mw-alert mw-alert--warning" data-schedule-hint="workspace" role="status" hidden>
          <span>${uiText("schedule.hint.workspace")}<span class="mw-failure-actions">${renderButton({ href: workspaces, variant: "secondary", label: uiText.text("schedule.hint.workspace-link") })}</span></span>
        </div>
        <p class="form-error" data-schedule-create-error role="alert" hidden></p>
      </div>
      <footer class="mw-form__footer">
        <button class="mw-btn mw-btn--secondary" type="button" data-schedule-create-close>${uiText("schedule.action.cancel")}</button>
        <button class="mw-btn mw-btn--primary" type="submit">${uiText("schedule.action.create")}</button>
      </footer>
    </form>
  </section>`;
}

function renderTaskRow(task: ScheduleConversationTaskView): string {
  const status = task.unread ? uiText.text("schedule.status.updated") : task.enabled ? uiText.text("schedule.status.enabled") : uiText.text("schedule.status.paused");
  // A task that is off has no next round, whatever time its last wakeup was set for (a one-off task that ran, a paused one).
  const next = task.enabled && task.next_due_at ? `${uiText.text("schedule.label.next")} ${escapeHtml(scheduleDate(task.next_due_at))}` : uiText.text("schedule.label.not-scheduled");
  return `<article class="inbox-stage-item mw-stage-item" data-schedule-item-wrap="${escapeHtml(task.task_id)}">
    <button class="mw-stage-entry directory-list-row" type="button" role="option" aria-selected="false" tabindex="-1" data-schedule-row data-schedule-kind="task" data-schedule-task-id="${escapeHtml(task.task_id)}" data-schedule-enabled="${task.enabled ? "true" : "false"}"${task.enabled ? "" : " data-dimmed"}>
      <span class="mw-stage-leading"><strong title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</strong></span>
      <span class="mw-entry-source">${(task.repeat === "none" ? uiText("schedule.label.once") : uiText("schedule.label.daily-at", { time: task.clock_label }))} · ${next}</span>
      <span class="mw-status mw-status--quiet mw-status--plain mw-entry-status" data-mw-state="${task.unread ? "unread" : task.enabled ? "ready" : "paused"}" data-schedule-row-status>${escapeHtml(status)}</span>
    </button>
  </article>`;
}

/**
 * What a turn says. A system turn holds only why the round did not run, and the sentence around it is the page's, in the reader's
 * language; an assistant turn with no body is a round that wrote nothing (plugins-10).
 */
function turnText(turn: ScheduleConversationTaskView["turns"][number]): string {
  if (turn.kind === "awaiting-input" || turn.kind === "awaiting-review") return turn.text || scheduleWakeupNoteText(turn.kind);
  if (turn.kind === "system") return turn.text ? uiText.text("schedule.turn.round-failed", { reason: turn.text }) : uiText.text("schedule.turn.round-failed-no-reason");
  if (turn.kind === "assistant" && !turn.text) return uiText.text("schedule.turn.empty-reply");
  return turn.text;
}

function renderTaskDetail(task: ScheduleConversationTaskView): string {
  const enabled = task.enabled;
  const status = task.unread ? uiText.text("schedule.status.updated") : enabled ? uiText.text("schedule.status.enabled") : uiText.text("schedule.status.paused");
  const toggle = enabled
    ? `<button class="mw-btn mw-btn--ghost" type="button" data-schedule-task-enabled-action="false" data-schedule-task-id="${escapeHtml(task.task_id)}">${uiText("schedule.action.pause")}</button>`
    : `<button class="mw-btn mw-btn--secondary" type="button" data-schedule-task-enabled-action="true" data-schedule-task-id="${escapeHtml(task.task_id)}">${uiText("schedule.action.resume")}</button>`;
  // A task that is off has no next round, whatever time its last wakeup was set for (a one-off task that ran, a paused one).
  const next = enabled && task.next_due_at ? `${uiText.text("schedule.label.next")} ${escapeHtml(scheduleDate(task.next_due_at))}` : uiText.text("schedule.label.not-scheduled");
  const turns = task.turns.map((turn) => {
    const who = turn.kind === "user" ? uiText.text("schedule.turn.instructions") : turn.kind === "assistant" ? uiText.text("schedule.turn.assistant") : uiText.text("schedule.turn.system");
    const important = turn.important ? `<span class="mw-status mw-status--quiet mw-status--plain">${uiText("schedule.turn.important")}</span>` : "";
    return `<article class="schedule-turn schedule-turn--${escapeHtml(turn.kind)}"><header><small>${escapeHtml(who)}</small>${important}<time>${escapeHtml(scheduleDate(turn.created_at))}</time></header><p>${escapeHtml(turnText(turn))}</p></article>`;
  }).join("");
  return `<article class="mw-detail mw-reference-detail schedule-task-detail" data-schedule-detail="${escapeHtml(task.task_id)}" hidden>
    <header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-schedule-collapse aria-label="${uiText("schedule.action.back")}" title="${uiText("schedule.action.back")}">${icon("chevron-right")}</button><div class="mw-detail-kicker"><span class="mw-status mw-status--quiet">${(task.repeat === "none" ? uiText("schedule.label.once") : uiText("schedule.label.daily-at", { time: task.clock_label }))}</span><span class="mw-status mw-status--quiet" data-mw-state="${task.unread ? "unread" : enabled ? "ready" : "paused"}" data-schedule-detail-status>${escapeHtml(status)}</span></div><button class="mw-btn mw-btn--ghost" type="button" data-schedule-task-edit="${escapeHtml(task.task_id)}">${uiText("schedule.action.edit")}</button>${toggle}<button class="mw-btn mw-btn--ghost" type="button" data-schedule-task-delete="${escapeHtml(task.task_id)}" data-stage-danger>${uiText("schedule.action.delete")}</button></header>
    <textarea data-schedule-task-instructions hidden>${escapeHtml(task.instructions)}</textarea><input data-schedule-task-time type="hidden" value="${escapeHtml(task.clock_label)}"${task.repeat === "none" ? ` data-schedule-task-once="${escapeHtml(task.run_at ? scheduleDate(task.run_at) : "")}"` : ""}><input data-schedule-task-notify type="hidden" value="${task.notify_important ? "true" : "false"}">
    <header class="mw-detail-header"><h1>${escapeHtml(task.title)}</h1><p>${next}</p></header>
    <div class="schedule-thread" data-schedule-thread>${turns}</div>
    <p class="mw-action-status" data-schedule-action-status role="status" hidden></p>
  </article>`;
}

/**
 * One status for an alarm row and its detail: a reminder skipped after a missed time, a running alarm, or a paused one. Each is said
 * in quiet words; the ring tells them apart (amber is for what waits on the person, DESIGN.md「Palette」).
 */
function jobStatus(job: ScheduleJobView): { text: string; state: "stale" | "ready" | "paused" } {
  // The ring's word is 已过时 (stale), from the platform list: its time is over, and it reads apart from a reminder someone paused.
  if (job.reminder?.skipped) return { text: uiText.text("schedule.status.skipped"), state: "stale" };
  return job.enabled ? { text: uiText.text("schedule.status.enabled"), state: "ready" } : { text: uiText.text("schedule.status.paused"), state: "paused" };
}

function renderScheduleRow(job: ScheduleJobView): string {
  const { text: status, state } = jobStatus(job);
  const when = job.reminder?.skipped ? uiText("schedule.label.was-due") : uiText("schedule.label.next");
  return `<article class="inbox-stage-item mw-stage-item" data-schedule-item-wrap="${escapeHtml(job.job_id)}">
    <button class="mw-stage-entry directory-list-row" type="button" role="option" aria-selected="false" tabindex="-1" data-schedule-row data-schedule-kind="job" data-schedule-job-id="${escapeHtml(job.job_id)}" data-schedule-enabled="${job.enabled ? "true" : "false"}"${state === "paused" ? " data-dimmed" : ""}>
      <span class="mw-stage-leading"><strong title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</strong></span>
      <span class="mw-entry-source">${when} ${escapeHtml(scheduleDate(job.next_due_at))}</span>
      <span class="mw-status mw-status--quiet mw-status--plain mw-entry-status" data-mw-state="${state}" data-schedule-row-status>${escapeHtml(status)}</span>
    </button>
  </article>`;
}

function renderScheduleDetail(job: ScheduleJobView, pluginId: string): string {
  const enabled = job.enabled;
  const reminder = job.reminder;
  const { text: status, state } = jobStatus(job);
  const skipped = Boolean(reminder?.skipped);
  const recurrence = job.recurrence.kind === "interval"
    ? uiText.text("schedule.label.every-seconds", { seconds: Math.round(job.recurrence.interval_ms / 1000) })
    : uiText.text("schedule.label.once");
  const receipt = receiptLabel(job);
  const lastAt = job.last_wakeup ? scheduleDate(job.last_wakeup.finished_at) : uiText.text("schedule.job.never-woken");
  const remove = `<button class="mw-btn mw-btn--secondary" type="button" data-schedule-reminder-delete="${escapeHtml(job.job_id)}">${uiText("schedule.action.delete")}</button>`;
  // A skipped reminder's time has passed, so it gets a new time rather than a resume, or is deleted. The note says why, right above the
  // time it explains, and is read with that box.
  const noteId = `schedule-skipped-note-${escapeHtml(job.job_id)}`;
  const skippedNote = skipped ? `<p class="mw-field__hint schedule-reschedule-note" id="${noteId}" data-schedule-reminder-skipped>${uiText("schedule.job.skipped-note")}</p>` : "";
  const reschedule = skipped ? renderReschedule(noteId, escapeHtml(job.job_id)) : "";
  const rescheduleActions = skipped
    ? `<button class="mw-btn mw-btn--primary" type="button" data-schedule-reminder-reschedule="${escapeHtml(job.job_id)}">${uiText("schedule.action.reschedule")}</button>${remove}` : "";
  const toggle = skipped ? "" : enabled
    ? `<button class="mw-btn mw-btn--ghost" type="button" data-schedule-enabled-action="false" data-schedule-job-id="${escapeHtml(job.job_id)}">${uiText("schedule.action.pause")}</button>`
    : `<button class="mw-btn mw-btn--secondary" type="button" data-schedule-enabled-action="true" data-schedule-job-id="${escapeHtml(job.job_id)}">${uiText("schedule.action.resume")}</button>`;
  return `<article class="mw-detail mw-reference-detail" data-schedule-detail="${escapeHtml(job.job_id)}" hidden>
    <header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-schedule-collapse aria-label="${uiText("schedule.action.back")}" title="${uiText("schedule.action.back")}">${icon("chevron-right")}</button><div class="mw-detail-kicker"><span class="mw-status mw-status--quiet">${escapeHtml(reminder?.plugin_title ?? job.plugin_id)}</span><span class="mw-status mw-status--quiet" data-schedule-detail-status data-mw-state="${state}">${escapeHtml(status)}</span></div></header>
    <header class="mw-detail-header"><h1>${escapeHtml(job.title)}</h1></header>
    ${reminder ? `<div class="mw-reference-body"><p data-schedule-reminder-text>${escapeHtml(reminder.text)}</p></div>` : ""}
    <div class="mw-reference-footer">${skippedNote}${reschedule}<div class="mw-detail-actions">${rescheduleActions}${toggle}</div><p class="mw-action-status" data-schedule-action-status role="status" hidden></p></div>
    <div class="mw-reference-body"><section class="mw-detail-context" aria-label="${uiText("schedule.job.alarm")}"><dl>
      ${reminder ? "" : `<div><dt>${uiText("schedule.job.api")}</dt><dd>${escapeHtml(job.capability_id)}</dd></div>
      <div><dt>${uiText("schedule.job.object-key")}</dt><dd>${escapeHtml(job.object_ref)}</dd></div>`}
      <div><dt>${uiText("schedule.job.repeat")}</dt><dd>${escapeHtml(recurrence)}</dd></div>
      <div><dt>${reminder?.skipped ? uiText("schedule.label.was-due") : uiText("schedule.label.next")}</dt><dd data-schedule-detail-next>${escapeHtml(scheduleDate(job.next_due_at))}</dd></div>
      <div><dt>${uiText("schedule.label.last")}</dt><dd data-schedule-detail-last>${escapeHtml(lastAt)}</dd></div>
      <div><dt>${uiText("schedule.job.last-wake")}</dt><dd data-schedule-detail-receipt>${escapeHtml(receipt)}</dd></div>
      ${job.last_wakeup?.detail ? `<div><dt>${uiText("schedule.job.note")}</dt><dd>${escapeHtml(job.plugin_id === pluginId ? scheduleWakeupNoteText(job.last_wakeup.detail) : job.last_wakeup.detail)}</dd></div>` : ""}
    </dl></section></div>
  </article>`;
}

function receiptLabel(job: ScheduleJobRecord): string {
  const wakeup = job.last_wakeup;
  if (!wakeup) return uiText.text("schedule.job.never-woken");
  if (wakeup.status === "ok") return uiText.text("schedule.receipt.ok");
  if (wakeup.status === "plugin_unavailable") return uiText.text("schedule.receipt.unavailable");
  return uiText.text("schedule.receipt.failed");
}

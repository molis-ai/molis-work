import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduledOperationView } from './operation-management.js';
import type { ScheduledOperationNote, ScheduledOperationOccurrence } from './operations.js';
import type { ScheduleUiPrimitives } from './ui.js';

const ringStates = { enabled: 'ready', paused: 'paused', needs_review: 'verify', completed: 'done' };
const occurrenceStates = { pending: 'queued', running: 'running', succeeded: 'done', failed: 'failed', unknown: 'verify', skipped: 'cancelled' };
/** What a scheduled operation's state is called; each state's words are chosen here, never built from the state. */
const stateWords = (state: ScheduledOperationView["state"]): string => {
  switch (state) {
    case "enabled": return uiText.text("schedule.status.enabled");
    case "paused": return uiText.text("schedule.status.paused");
    case "needs_review": return uiText.text("schedule.status.needs-review");
    case "completed": return uiText.text("schedule.status.completed");
  }
};
const occurrenceWords = (state: ScheduledOperationOccurrence["state"]): string => {
  switch (state) {
    case "pending": return uiText.text("schedule.occurrence.pending");
    case "running": return uiText.text("schedule.occurrence.running");
    case "succeeded": return uiText.text("schedule.occurrence.succeeded");
    case "failed": return uiText.text("schedule.occurrence.failed");
    case "unknown": return uiText.text("schedule.occurrence.unknown");
    case "skipped": return uiText.text("schedule.occurrence.skipped");
  }
};
/** What a stored note says in the reader's language; each code's words are chosen here, and an operation's own answer is shown as it came. */
export const operationNoteText = (note: ScheduledOperationNote | null | undefined): string => {
  if (!note) return "";
  switch (note.code) {
    case "result": return note.result ?? "";
    case "interrupted": return uiText.text("schedule.operation.note.interrupted");
    case "result_unknown": return uiText.text("schedule.operation.note.result-unknown", { result: note.result ?? "" });
    case "unknown_remaining": return uiText.text("schedule.operation.note.unknown-remaining");
    case "skipped_done": return uiText.text("schedule.operation.note.skipped-done");
    case "missed_skipped": return uiText.text("schedule.operation.note.missed-skipped");
    case "retry_chosen": return uiText.text("schedule.operation.note.retry-chosen");
    case "skip_chosen": return uiText.text("schedule.operation.note.skip-chosen");
  }
};
export function renderOperationRow(run: ScheduledOperationView, p: ScheduleUiPrimitives): string {
  return `<article class="inbox-stage-item mw-stage-item"><button class="mw-stage-entry directory-list-row" type="button" role="option" aria-selected="false" tabindex="-1" data-schedule-row data-schedule-kind="job" data-schedule-job-id="operation:${p.escape(run.id)}">
    <span class="mw-stage-leading"><strong>${p.escape(run.pluginTitle)} · ${p.escape(run.operationTitle)}</strong></span>
    <span class="mw-entry-source">${run.job ? p.escape(p.formatDate(run.job.next_due_at)) : uiText('schedule.operation.alarm-missing')}</span>
    <span class="mw-status mw-status--${run.state.startsWith('needs_') ? 'attention' : 'quiet'} mw-status--plain mw-entry-status" data-mw-state="${ringStates[run.state]}">${stateWords(run.state)}</span>
  </button></article>`;
}
export function renderOperationDetail(run: ScheduledOperationView, p: ScheduleUiPrimitives): string {
  const target = run.installation, unknown = run.occurrences.find(item => item.state === 'unknown');
  const review = run.state === 'needs_review';
  const canRecover = run.job && target?.operations.some(item => item.id === run.operationId);
  const occurrence = unknown ? ` data-occurrence-due-at="${p.escape(unknown.dueAt)}"` : '';
  const recover = (decision: string, label: string) => `<button class="mw-btn mw-btn--secondary" type="button" data-schedule-operation-decision="${decision}" data-operation-id="${p.escape(run.id)}"${occurrence}>${label}</button>`;
  const controls = review ? (canRecover && unknown ? recover('skip', uiText.text('schedule.operation.skip')) + recover('retry', uiText.text('schedule.operation.retry')) : '')
    : run.job && run.state !== 'completed' ? `<button class="mw-btn mw-btn--secondary" type="button" data-schedule-enabled-action="${run.state !== 'enabled'}" data-schedule-job-id="${p.escape(run.jobId)}" data-schedule-detail-id="operation:${p.escape(run.id)}">${run.state === 'enabled' ? uiText('schedule.action.pause') : uiText('schedule.action.resume')}</button>` : '';
  return `<article class="mw-detail mw-reference-detail" data-schedule-detail="operation:${p.escape(run.id)}" hidden>
    <header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-schedule-collapse aria-label="${uiText('schedule.action.back')}">${p.icon('chevron-right')}</button><div class="mw-detail-kicker"><span class="mw-status mw-status--quiet">${p.escape(run.pluginTitle)}</span><span class="mw-status mw-status--${review ? 'attention' : 'quiet'}" data-mw-state="${ringStates[run.state]}">${stateWords(run.state)}</span></div></header>
    <header class="mw-detail-header"><h1>${p.escape(run.operationTitle)}</h1></header>
    <div class="mw-reference-body"><p>${p.escape(operationNoteText(run.detail))}</p><p data-schedule-operation-target>${target ? p.escape(`${target.title} · ${target.publisher}`) : uiText('schedule.job.install-first')}</p>
      ${target && !canRecover && review ? `<p>${uiText('schedule.operation.gone')}</p>` : ''}
      <dl class="mw-detail-context"><div><dt>${uiText('schedule.operation.function')}</dt><dd>${p.escape(run.operationId)}</dd></div><div><dt>${uiText('schedule.job.repeat')}</dt><dd>${run.repeat === 'none' ? uiText('schedule.label.once') : run.repeat === 'daily' ? uiText('schedule.operation.daily') : uiText('schedule.operation.weekly')}</dd></div></dl>
      <p>${uiText('schedule.operation.input')}</p><pre data-schedule-operation-input>${p.escape(JSON.stringify(run.input, null, 2))}</pre>
    </div>
    <div class="mw-reference-footer"><div class="mw-detail-actions">${controls}<button class="mw-btn mw-btn--ghost" type="button" data-schedule-operation-refresh="${p.escape(run.id)}">${uiText('schedule.operation.refresh')}</button></div><p class="mw-action-status" data-schedule-action-status role="status" hidden></p></div>
    <div class="schedule-thread">${run.occurrences.map(item => renderOccurrence(item, p)).join('') || `<p>${uiText('schedule.operation.not-run')}</p>`}</div>
  </article>`;
}
function renderOccurrence(item: ScheduledOperationOccurrence, p: ScheduleUiPrimitives): string {
  return `<article class="schedule-turn"><header><strong data-mw-state="${occurrenceStates[item.state]}">${occurrenceWords(item.state)}</strong><time>${p.escape(p.formatDate(item.dueAt))}</time></header><p>${p.escape(operationNoteText(item.detail))}</p>
    ${(item.decisions ?? []).map(decision => `<p>${p.escape(p.formatDate(decision.at))} · ${decision.decision === 'retry' ? uiText('schedule.operation.retry-confirmed') : uiText('schedule.operation.skip-confirmed')} · ${p.escape(operationNoteText(decision.previousDetail))}</p>`).join('')}</article>`;
}
export function renderOperationRecoveryDialog(p: ScheduleUiPrimitives): string {
  return `<dialog class="mw-dialog mw-dialog--form" data-schedule-operation-dialog aria-labelledby="schedule-operation-title"><form class="mw-form mw-dialog__shell" data-schedule-operation-form>
    <header class="mw-form__header"><h2 id="schedule-operation-title">${uiText('schedule.operation.review-title')}</h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-schedule-operation-close aria-label="${uiText('schedule.action.close')}">${p.icon('x')}</button></header>
    <div class="mw-form__body"><p data-operation-review-title></p><p data-operation-review-target></p><pre data-operation-review-input></pre><p data-operation-review-warning></p><p class="form-error" data-operation-review-error role="alert" hidden></p></div>
    <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-schedule-operation-close>${uiText('schedule.action.cancel')}</button><button class="mw-btn mw-btn--ghost" type="button" data-operation-review-refresh>${uiText('schedule.operation.refresh')}</button><button class="mw-btn mw-btn--primary" type="submit">${uiText('schedule.operation.confirm-decision')}</button></footer>
  </form></dialog>`;
}

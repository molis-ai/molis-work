import { bindDirectoryListHandler } from "@molis-ai/molis-work-plugin-sdk";
import { isScheduleConversationJob } from "./wakeup.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ActionError, assertRunsWindow, bindActionHandler, runIsMissed, withinRunsWindow,
  type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type RunDecided, type RunDecision, type RunsOverview, type RunsWindow, type ScheduledRun,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { ScheduleJobRecord, ScheduleRegisterInput, ScheduleWakeupInput, ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import { OVERVIEW_TABLE, type OverviewScheduledRunRow, type PluginDatabaseTransaction, type PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import { scheduleRunsActions, SCHEDULE_OPERATION_WAKEUP, SCHEDULE_REMINDER_WAKEUP, SCHEDULE_TASK_WAKEUP_CAPABILITY } from "./background-actions.js";
import { SCHEDULE_PLUGIN_ID } from "./manifest.js";
import { getScheduledOperation, listScheduledOperationOccurrences, saveScheduledOperation, saveScheduledOperationOccurrence, scheduledOperationForJob } from "./operations.js";
import { getScheduleReminder, markScheduleReminderSkipped } from "./reminders.js";
import { getScheduleConversationTask, setScheduleConversationTaskEnabled, type ScheduleTaskDatabase } from "./tasks.js";
import { nextDailyLocalDue } from "./calendar.js";
import type { OwnScheduleJobs } from "./own-scheduler.js";

/**
 * What Schedule missed while Molis Work was not running or the computer slept (User 12-06 §5.3: missed runs are never caught up):
 * a task, a plugin's scheduled operation or a reminder that came up more than the grace late is skipped immediately instead of running
 * or waiting in a 7-day catch-up window. Repeating jobs advance to their next future occurrence; a one-time task is stopped, a one-time
 * reminder stays on Schedule's list marked skipped (so the person can reschedule or delete it), and a one-time operation ends as skipped.
 */
type MissedKind = "task" | "operation" | "reminder";

/** Skipped rows are pruned after a month. */
const ENDED_KEPT_MS = 30 * 86_400_000;

export const missedRunId = (kind: MissedKind, ref: string, dueAt: string) => `${kind}:${ref}:${dueAt}`;
const KIND_BY_CAPABILITY: Readonly<Record<string, MissedKind>> = {
  [SCHEDULE_TASK_WAKEUP_CAPABILITY]: "task", [SCHEDULE_OPERATION_WAKEUP]: "operation", [SCHEDULE_REMINDER_WAKEUP]: "reminder",
};

/** What a job stands for, if it is still on. */
function target(db: ScheduleTaskDatabase, kind: MissedKind, jobId: string, objectRef: string): { ref: string; title: string; jobId: string } | null {
  if (kind === "task") {
    const task = getScheduleConversationTask(db, objectRef);
    return task?.enabled ? { ref: task.task_id, title: task.title, jobId: task.job_id ?? jobId } : null;
  }
  if (kind === "reminder") {
    const reminder = getScheduleReminder(db, objectRef);
    return reminder && reminder.jobId === jobId ? { ref: reminder.id, title: reminder.text, jobId: reminder.jobId } : null;
  }
  const run = scheduledOperationForJob(db, jobId);
  return run?.state === "enabled" ? { ref: run.id, title: `${run.pluginTitle}：${run.operationTitle}`, jobId: run.jobId } : null;
}

function operationOccurrenceAt(db: ScheduleTaskDatabase, operationId: string, dueAt: string) {
  const dueMs = Date.parse(dueAt);
  return listScheduledOperationOccurrences(db, operationId)
    .find(item => item.dueAt === dueAt || (Number.isFinite(dueMs) && Date.parse(item.dueAt) === dueMs));
}

/** Explicit human retry ("再跑一次") of an unknown outcome must run even past the missed grace window. */
function isRetryChosenOperation(db: ScheduleTaskDatabase, kind: MissedKind, ref: string, dueAt: string): boolean {
  if (kind !== "operation") return false;
  const occurrence = operationOccurrenceAt(db, ref, dueAt);
  return occurrence?.state === "pending" && occurrence.detail?.code === "retry_chosen";
}

/**
 * Settles a non-retry expired `pending` operation occurrence as `missed_skipped` so `reconcileScheduledOperations`
 * does not pull `next_due_at` back to the historical due time in a hot loop.
 */
function settleMissedOperationOccurrence(db: ScheduleTaskDatabase, kind: MissedKind, ref: string, dueAt: string, at: string): void {
  if (kind !== "operation") return;
  const occurrence = operationOccurrenceAt(db, ref, dueAt);
  if (occurrence?.state === "pending" && occurrence.detail?.code !== "retry_chosen") {
    saveScheduledOperationOccurrence(db, {
      ...occurrence,
      state: "skipped",
      detail: { code: "missed_skipped" },
      finishedAt: at,
    });
  }
}

/**
 * Before a wakeup runs: a due time more than the grace ago, for a job that is still on, is missed and skipped immediately (no catch-up,
 * User 12-06 §5.3). Explicit `retry_chosen` operation occurrences are exempt so a person's retry runs past the grace window. Otherwise
 * the occurrence is recorded once as skipped (and any non-retry pending operation occurrence is settled so reconciliation will not roll
 * `next_due_at` back), any one-time item behind it is ended immediately, and the wakeup answers without running so the Scheduler moves
 * a repeating job on to its next time.
 */
export async function noteMissedWakeup(db: ScheduleTaskDatabase, input: ScheduleWakeupInput, now: number,
  write: (operation: () => void) => Promise<void>): Promise<ScheduleWakeupReply | null> {
  const kind = KIND_BY_CAPABILITY[input.capability_id];
  if (!kind || !runIsMissed(input.due_at, now)) return null;
  const current = target(db, kind, input.job_id, input.object_ref);
  if (!current || isRetryChosenOperation(db, kind, current.ref, input.due_at)) return null;
  const runId = missedRunId(kind, current.ref, input.due_at);
  let exempted = false;
  await write(() => {
    if (isRetryChosenOperation(db, kind, current.ref, input.due_at)) { exempted = true; return; }
    const at = new Date(now).toISOString();
    const cutoff = new Date(now - ENDED_KEPT_MS).toISOString();
    db.prepare("DELETE FROM schedule_missed_runs WHERE decided_at < ?").run(cutoff);
    db.prepare(`INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at, decision, decided_at) VALUES (?, ?, ?, ?, ?, ?, 'skip', ?)
      ON CONFLICT(run_id) DO NOTHING`).run(runId, kind, current.ref, current.title, input.due_at, at, at);
    settleMissedOperationOccurrence(db, kind, current.ref, input.due_at, at);
    endOnce(db, kind, current.ref, input.due_at, now);
  });
  return exempted ? null : { detail: "missed" };
}

/**
 * A one-time task, reminder or operation left behind a missed run that is over (skipped, by the person or on its own), ended as 跳过 ends it.
 * Only while it is still set for the time that was missed: one the person has moved to another time is theirs to keep. A reminder is not
 * removed: it stays on Schedule's list marked skipped, and can be set for a new time there.
 */
/** Whether a task, reminder or operation was ended. */
function endOnce(db: ScheduleTaskDatabase, kind: MissedKind, ref: string, dueAt: string, nowMs = Date.now()): boolean {
  const due = Date.parse(dueAt);
  const still = (item: { repeat: string; at: string } | null | undefined) => item?.repeat === "none" && Date.parse(item.at) === due;
  if (kind === "task") {
    const task = getScheduleConversationTask(db, ref);
    if (task?.enabled && task.repeat === "none" && Date.parse(task.run_at ?? "") === due) {
      setScheduleConversationTaskEnabled(db, task.task_id, false, () => new Date(nowMs));
      return true;
    }
    return false;
  }
  if (kind === "reminder") {
    // Kept on the list, marked skipped, so the person can set it for a new time; marked once, so a later round changes nothing.
    const reminder = getScheduleReminder(db, ref);
    if (!reminder || !still(reminder) || reminder.skippedAt) return false;
    markScheduleReminderSkipped(db, reminder, new Date(nowMs).toISOString());
    return true;
  }
  if (kind === "operation") {
    const run = getScheduledOperation(db, ref);
    if (run && still(run) && run.state === "enabled") {
      saveScheduledOperation(db, { ...run, state: "completed", detail: { code: "missed_skipped" } });
      return true;
    }
  }
  return false;
}

/**
 * Settles enabled jobs in Schedule's own `schedule_jobs` whose due time is past the missed grace window (e.g., while
 * Molis Work was closed and the due registry expired their entry without waking — User 12-06 §5.3). Records each missed
 * occurrence as skipped, ends any one-time item behind it, and advances repeating jobs / disables one-shot jobs.
 */
export function settleMissedScheduleJobs(db: ScheduleTaskDatabase, schedule: Pick<OwnScheduleJobs, "list" | "isExecuting" | "advanceAfterWake">, nowMs: number): boolean {
  let changed = false;
  const at = new Date(nowMs);
  const atIso = at.toISOString();
  const cutoff = new Date(nowMs - ENDED_KEPT_MS).toISOString();
  for (const job of schedule.list()) {
    if (!job.enabled || job.plugin_id !== SCHEDULE_PLUGIN_ID || schedule.isExecuting(job.job_id)) continue;
    const kind = KIND_BY_CAPABILITY[job.capability_id];
    if (!kind || !runIsMissed(job.next_due_at, nowMs)) continue;
    const current = target(db, kind, job.job_id, job.object_ref);
    if (current) {
      if (isRetryChosenOperation(db, kind, current.ref, job.next_due_at)) continue;
      const runId = missedRunId(kind, current.ref, job.next_due_at);
      db.prepare("DELETE FROM schedule_missed_runs WHERE decided_at < ?").run(cutoff);
      db.prepare(`INSERT INTO schedule_missed_runs (run_id, kind, ref, title, due_at, missed_at, decision, decided_at) VALUES (?, ?, ?, ?, ?, ?, 'skip', ?)
        ON CONFLICT(run_id) DO NOTHING`).run(runId, kind, current.ref, current.title, job.next_due_at, atIso, atIso);
      settleMissedOperationOccurrence(db, kind, current.ref, job.next_due_at, atIso);
      endOnce(db, kind, current.ref, job.next_due_at, nowMs);
    }
    schedule.advanceAfterWake(job.job_id, job.next_due_at, at);
    changed = true;
  }
  return changed;
}

interface DecisionScheduler {
  get(jobId: string): ScheduleJobRecord | null;
  isExecuting(jobId: string): boolean;
  register(input: ScheduleRegisterInput): ScheduleJobRecord;
}

/** Missed runs are never caught up (User 12-06 §5.3): any decision on a missed run finds it gone. */
export function decideMissedRun(_db: ScheduleTaskDatabase, _schedule: DecisionScheduler, _input: RunDecision, _now: Date): RunDecided {
  return { state: "gone" };
}

/** What comes next (the jobs that are on, in the window) in this project; missed runs are never queued for catch-up (§5.3). */
export function scheduleRunsOverview(db: ScheduleTaskDatabase, jobs: readonly ScheduleJobRecord[], projectId: string, window: RunsWindow): RunsOverview {
  assertRunsWindow(window);
  const open = (id: string) => ({ surface: SCHEDULE_PLUGIN_ID, id });
  const upcoming: ScheduledRun[] = [];
  for (const job of [...jobs].sort((a, b) => Date.parse(a.next_due_at) - Date.parse(b.next_due_at))) {
    const kind = KIND_BY_CAPABILITY[job.capability_id];
    if (!kind || job.plugin_id !== SCHEDULE_PLUGIN_ID || !job.enabled || !withinRunsWindow(job.next_due_at, window)) continue;
    const current = target(db, kind, job.job_id, job.object_ref);
    if (!current) continue;
    upcoming.push({ run_id: missedRunId(kind, current.ref, job.next_due_at), title: current.title, due_at: job.next_due_at,
      project_id: projectId, open: open(current.ref), needs: kind === "task" ? ["model"] : [] });
  }
  // The host page shows this label; the plugin's own words follow the action caller's language, with the old Chinese as a fallback for
  // direct calls that install no text context.
  let title = "定时任务";
  try { const word = uiText.text("schedule.runs.source-title"); if (word !== "schedule.runs.source-title") title = word; } catch { /* direct call has no text context */ }
  return { source: { surface: SCHEDULE_PLUGIN_ID, title }, upcoming, missed: [], expired: 0 };
}

export function createScheduleRunsHandlers(projectId: string, ports: {
  db: ScheduleTaskDatabase; schedule: DecisionScheduler & { list(): readonly ScheduleJobRecord[] };
  write<T>(caller: ActionExecutionContext, operation: () => T): Promise<T>; now?(): Date;
}): ActionHandlerBinding[] {
  const here = (caller: ActionCallContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Scheduled run belongs to a different project", { text_key: "common.error.forbidden" });
  };
  return [
    bindDirectoryListHandler(scheduleRunsActions.directoryList, caller => {
      here(caller);
      // The scheduler already lists jobs by next due time. Only tasks open on this page by task id.
      const rows = ports.schedule.list().filter(job => job.enabled && isScheduleConversationJob(job)).flatMap(job => {
        const task = target(ports.db, "task", job.job_id, job.object_ref);
        return task ? [{ id: task.ref, title: task.title, ...(ports.schedule.isExecuting(job.job_id) ? { state: "running" as const } : {}) }] : [];
      });
      return [{ rows }];
    }),
    bindActionHandler(scheduleRunsActions.overview, (input, caller) => { here(caller); return scheduleRunsOverview(ports.db, ports.schedule.list(), projectId, input); }),
    bindActionHandler(scheduleRunsActions.decide, (input, caller) => {
      here(caller);
      return ports.write(caller, () => decideMissedRun(ports.db, ports.schedule, input, ports.now?.() ?? new Date()));
    }),
  ];
}

const OPEN_PART = /^[A-Za-z0-9._:-]+$/;
const overviewTitle = (title: string) => title.trim() || "-";
const SCHEDULE_RUN_PREFIXES = ["task:", "operation:", "reminder:"] as const;

interface StoredScheduledRunRow {
  readonly row_id: string;
  readonly title: string;
  readonly due_at: string | null;
  readonly missed_at: string | null;
  readonly needs_json: string | null;
  readonly open_surface: string | null;
  readonly open_id: string | null;
}

function scheduleRunRows(db: ScheduleTaskDatabase, jobs: readonly ScheduleJobRecord[], now: number): Map<string, OverviewScheduledRunRow> {
  const at = new Date(now).toISOString();
  const open = (ref: string) => OPEN_PART.test(ref) ? { open: { surface: SCHEDULE_PLUGIN_ID, id: ref } } : {};
  const desired = new Map<string, OverviewScheduledRunRow>();
  for (const job of [...jobs].sort((a, b) => Date.parse(a.next_due_at) - Date.parse(b.next_due_at))) {
    const kind = KIND_BY_CAPABILITY[job.capability_id];
    if (!kind || job.plugin_id !== SCHEDULE_PLUGIN_ID || !job.enabled) continue;
    const due = nextTime(job, now) ?? (kind === "task" ? dailyTaskNext(db, job.object_ref, now) : null);
    const current = due ? target(db, kind, job.job_id, job.object_ref) : null;
    if (!due || !current) continue;
    const row: OverviewScheduledRunRow = { row_id: missedRunId(kind, current.ref, due), title: overviewTitle(current.title), due_at: due, updated_at: at,
      ...(kind === "task" ? { needs: ["model"] } : {}), ...open(current.ref) };
    desired.set(row.row_id, row);
  }
  return desired;
}

/**
 * Schedule's rows in the overview (specs/unified-partition-plugins §6.1「主库摘要表」, V17, batch 108), written again at the end of every
 * Schedule write, in its transaction: each job that is on, at its next time after `now`. Every wakeup is a Schedule write after its time,
 * so a repeating job's next time is written as soon as this one comes; the Home's runs panel then reads the overview and opens no project.
 * Missed runs are skipped immediately and never queued into the overview (User 12-06 §5.3).
 */
export function writeScheduleRunRows(rows: PluginOverviewRows, db: ScheduleTaskDatabase, jobs: readonly ScheduleJobRecord[], now: number): void {
  for (const prefix of SCHEDULE_RUN_PREFIXES) rows.removePrefix("scheduled_run", prefix);
  for (const row of scheduleRunRows(db, jobs, now).values()) rows.upsert("scheduled_run", row);
}

/**
 * Diffs Schedule's desired `scheduled_run` overview rows against what `molis_overview_rows` already holds and writes only removals or
 * changed rows. An idle reconcile pass touches zero rows, so `plugin-database-client` emits neither an overview rebuild nor an
 * `attentionChanged` SSE sequence bump when nothing changed.
 */
export function syncScheduleRunRows(
  tx: Pick<PluginDatabaseTransaction, "all">,
  rows: PluginOverviewRows,
  db: ScheduleTaskDatabase,
  jobs: readonly ScheduleJobRecord[],
  now: number,
): void {
  const desired = scheduleRunRows(db, jobs, now);
  const existing = tx.all(
    `SELECT row_id, title, due_at, missed_at, needs_json, open_surface, open_id
       FROM ${OVERVIEW_TABLE}
      WHERE kind = 'scheduled_run'
        AND (instr(row_id, 'task:') = 1 OR instr(row_id, 'operation:') = 1 OR instr(row_id, 'reminder:') = 1)`,
  ) as unknown as StoredScheduledRunRow[];
  const existingById = new Map(existing.map(row => [row.row_id, row]));
  for (const row of existing) {
    if (!desired.has(row.row_id)) rows.remove("scheduled_run", row.row_id);
  }
  for (const row of desired.values()) {
    const prev = existingById.get(row.row_id);
    const needsJson = row.needs?.length ? JSON.stringify(row.needs) : null;
    if (
      prev
      && prev.title === row.title
      && prev.due_at === row.due_at
      && prev.missed_at === (row.missed_at ?? null)
      && prev.needs_json === needsJson
      && prev.open_surface === (row.open?.surface ?? null)
      && prev.open_id === (row.open?.id ?? null)
    ) continue;
    rows.upsert("scheduled_run", row);
  }
}

/**
 * A daily task's next time after `now` when its job is past: the task registers one occurrence at a time and registers the next once that
 * one has run, so a Home that was off past the time (missed runs are skipped, §5.3) still has a next run to show.
 */
function dailyTaskNext(db: ScheduleTaskDatabase, taskId: string, now: number): string | null {
  const task = getScheduleConversationTask(db, taskId);
  return task?.repeat === "daily" ? nextDailyLocalDue(task.hour, task.minute, new Date(now)).toISOString() : null;
}

/** A job's next time after `now`: its own when still to come, else the next of a repeating one; null for a one-time job that is due now. */
function nextTime(job: ScheduleJobRecord, now: number): string | null {
  const due = Date.parse(job.next_due_at);
  if (!Number.isFinite(due)) return null;
  if (due > now) return job.next_due_at;
  if (job.recurrence.kind !== "interval" || !(job.recurrence.interval_ms > 0)) return null;
  const interval = job.recurrence.interval_ms;
  return new Date(due + (Math.floor((now - due) / interval) + 1) * interval).toISOString();
}

import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { decodeTiming, scheduleErrors, type Row, type ScheduleHand, type ScheduleReader, type ScheduleTiming, type ScheduleWriter } from "./shared.js";

/** The object a task is about (a risk it reviews): named to find the task again, never a grant to read it. */
export interface ScheduleSubject { readonly kind: string; readonly id: string }
/** Something the person wants the Assistant to do at a time. */
export interface ScheduleTask extends ScheduleTiming {
  readonly task_id: string; readonly title: string; readonly instructions: string; readonly subject: ScheduleSubject | null;
  /** The plugin that set it for the person (a risk's review); null when the person or an AI did. */
  readonly set_by: string | null;
  readonly enabled: boolean; readonly needs_review: boolean; readonly created_at: string; readonly updated_at: string;
}
/** Why a time did not work out: Schedule's own words, or a refusal every plugin may name. Another owner's reason is not kept: its words are not Schedule's to say. */
export interface ScheduleProblem { readonly text_key: string; readonly text_args?: Readonly<Record<string, string | number>> }
/** What became of one time. `starting`: under way in this process, or cut off part way. `opened`: a conversation of the Assistant's holds it, and how it stands is asked there. */
export interface ScheduleRun {
  readonly timer_id: string; readonly due_at: string; readonly state: "starting" | "opened" | "failed";
  readonly work_id: string | null; readonly problem: ScheduleProblem | null; readonly started_at: string; readonly finished_at: string | null;
}

const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const taskOf = (row: Row): ScheduleTask => ({ task_id: String(row.task_id), title: String(row.title), instructions: String(row.instructions), ...decodeTiming(row),
  subject: row.subject_kind === null ? null : { kind: String(row.subject_kind), id: String(row.subject_id) }, set_by: text(row.set_by), enabled: row.enabled === 1, needs_review: row.needs_review === 1, created_at: String(row.created_at), updated_at: String(row.updated_at) });
const runOf = (row: Row): ScheduleRun => ({ timer_id: String(row.timer_id), due_at: String(row.due_at), state: row.state as ScheduleRun["state"], work_id: text(row.work_id),
  problem: row.problem === null ? null : JSON.parse(String(row.problem)) as ScheduleProblem, started_at: String(row.started_at), finished_at: text(row.finished_at) });
const timingColumns = (timing: ScheduleTiming): PluginSqlValue[] => [timing.run_at, timing.repeat ? JSON.stringify(timing.repeat) : null];

export const listTasks = (db: ScheduleReader, subject?: ScheduleSubject): ScheduleTask[] =>
  (subject ? db.all("SELECT * FROM schedule_tasks WHERE subject_kind = ? AND subject_id = ?", [subject.kind, subject.id]) : db.all("SELECT * FROM schedule_tasks")).map(taskOf);
export function getTask(db: ScheduleReader, id: string): ScheduleTask | null {
  const row = db.get("SELECT * FROM schedule_tasks WHERE task_id = ?", [id]);
  return row ? taskOf(row) : null;
}
export function mustTask(db: ScheduleReader, id: string): ScheduleTask {
  const task = getTask(db, id);
  if (!task) throw scheduleErrors.not_found("Scheduled task not found", { key: "schedule.error.task-missing" });
  return task;
}
export const insertTask = (db: ScheduleWriter, input: Pick<ScheduleTask, "title" | "instructions" | "run_at" | "repeat" | "subject" | "set_by" | "needs_review">, now: string): ScheduleTask =>
  writeTask(db, { ...input, task_id: `sct_${randomUUID()}`, enabled: !input.needs_review, created_at: now, updated_at: now });
function writeTask(db: ScheduleWriter, task: ScheduleTask): ScheduleTask {
  db.run("INSERT INTO schedule_tasks (task_id, title, instructions, run_at, repeat, subject_kind, subject_id, set_by, enabled, needs_review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [task.task_id, task.title.trim(), task.instructions.trim(), ...timingColumns(task), task.subject?.kind ?? null, task.subject?.id ?? null, task.set_by, task.enabled ? 1 : 0, task.needs_review ? 1 : 0, task.created_at, task.updated_at]);
  return mustTask(db, task.task_id);
}
// The time the person reviewed names one revision, even when two changes share a clock tick.
const nextRevision = (task: ScheduleTask, now: string) => now > task.updated_at ? now : new Date(Date.parse(task.updated_at) + 1).toISOString();
export function saveTask(db: ScheduleWriter, task: ScheduleTask, now: string): ScheduleTask {
  const revision = nextRevision(task, now);
  db.run("UPDATE schedule_tasks SET title = ?, instructions = ?, run_at = ?, repeat = ?, subject_kind = ?, subject_id = ?, enabled = ?, needs_review = ?, updated_at = ? WHERE task_id = ?",
    [task.title.trim(), task.instructions.trim(), ...timingColumns(task), task.subject?.kind ?? null, task.subject?.id ?? null, task.enabled ? 1 : 0, task.needs_review ? 1 : 0, revision, task.task_id]);
  return mustTask(db, task.task_id);
}

/** A sync or two saves in the same millisecond can produce different settings with the same updated_at. */
export const taskRevision = (task: ScheduleTask): string => sha256Json(task);

export function deleteTask(db: ScheduleWriter, id: string, expected?: string): void {
  const task = mustTask(db, id);
  if (expected !== undefined && taskRevision(task) !== expected)
    throw new ActionError("actions.conflict", "Scheduled task changed since confirmation", { text_key: "schedule.error.delete-changed" });
  db.run("DELETE FROM schedule_changes WHERE task_id = ? AND before_json IS NULL", [id]);
  db.run("DELETE FROM schedule_pending_notifications WHERE json_extract(payload_json, '$.open.id') = ?", [id]);
  db.run("DELETE FROM schedule_runs WHERE timer_id = ?", [id]);
  db.run("DELETE FROM schedule_tasks WHERE task_id = ?", [id]);
}

/** One change of a task, kept to be taken back: the task and whom the person had chosen for its changes, before it, and the task as it left it. */
export interface ScheduleChange { readonly task_id: string; readonly before: ScheduleTask | null; readonly after: ScheduleTask | null; readonly hand_to: ScheduleHand | null }
const CHANGE_RETENTION_DAYS = 30;
export function keepChange(db: ScheduleWriter, { task_id, before, after, hand_to }: ScheduleChange, now: string, createdBy: string | null = null): string {
  const change_id = randomUUID();
  // Creation can be undone until the task changes, runs or misses a time. Keep its revision only, not another copy of the instructions.
  db.run("DELETE FROM schedule_changes WHERE before_json IS NOT NULL AND created_at < ?", [new Date(Date.parse(now) - CHANGE_RETENTION_DAYS * 86_400_000).toISOString()]);
  db.run("INSERT INTO schedule_changes (change_id, task_id, before_json, after_json, hand_json, runs_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [change_id, task_id, before && JSON.stringify(before), after && JSON.stringify(before ? after : taskRevision(after)), hand_to && JSON.stringify(hand_to),
      JSON.stringify(after ? [] : db.all("SELECT * FROM schedule_runs WHERE timer_id = ?", [task_id])), now, createdBy]);
  return change_id;
}
/** Taking an edit back can make the previous edit undoable again. Creation always requires its original revision. */
const contentOf = (task: ScheduleTask | null): string => JSON.stringify(task && { ...task, updated_at: null });
/** The change, while the task is still as it left it. */
export function changeToRevert(db: ScheduleReader, changeId: string, person: string | null): ScheduleChange {
  const row = db.get("SELECT * FROM schedule_changes WHERE change_id = ?", [changeId]);
  if (row?.created_by && !person) throw new ActionError("actions.forbidden", "Only the person can undo a page creation", { text_key: "common.error.forbidden" });
  if (!row || (row.created_by && row.created_by !== person)) throw scheduleErrors.not_found("Change to take back is gone", { key: "schedule.error.change-gone" });
  const task_id = String(row.task_id), read = <T>(value: unknown): T | null => value === null ? null : JSON.parse(String(value)) as T;
  const before = read<ScheduleTask>(row.before_json), current = getTask(db, task_id);
  if (before ? contentOf(current) !== contentOf(read<ScheduleTask>(row.after_json))
    : !current || taskRevision(current) !== read<string>(row.after_json) || db.get("SELECT 1 FROM schedule_runs WHERE timer_id = ? LIMIT 1", [task_id])) {
    throw scheduleErrors.conflict("Scheduled task changed since", { key: "schedule.error.changed-since" });
  }
  return { task_id, before, after: current, hand_to: read<ScheduleHand>(row.hand_json) };
}
export function revertChange(db: ScheduleWriter, changeId: string, now: string, person: string | null): void {
  const { task_id, before, after } = changeToRevert(db, changeId, person);
  if (!before) deleteTask(db, task_id);
  else if (after) saveTask(db, { ...before, updated_at: after.updated_at }, now);
  else {
    writeTask(db, { ...before, updated_at: nextRevision(before, now) });
    for (const run of JSON.parse(String(db.get("SELECT runs_json FROM schedule_changes WHERE change_id = ?", [changeId])!.runs_json)) as Row[])
      db.run("INSERT INTO schedule_runs (timer_id, due_at, state, work_id, problem, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [run.timer_id, run.due_at, run.state, run.work_id, run.problem, run.started_at, run.finished_at] as PluginSqlValue[]);
  }
  db.run("DELETE FROM schedule_changes WHERE change_id = ?", [changeId]);
}

export function getRun(db: ScheduleReader, timerId: string, dueAt: string): ScheduleRun | null {
  const row = db.get("SELECT * FROM schedule_runs WHERE timer_id = ? AND due_at = ?", [timerId, dueAt]);
  return row ? runOf(row) : null;
}
/** The latest `limit` runs of each timer, newest first. */
export function latestRuns(db: ScheduleReader, timerIds: readonly string[], limit: number): Map<string, ScheduleRun[]> {
  const found = new Map<string, ScheduleRun[]>(timerIds.map(id => [id, []]));
  if (!timerIds.length) return found;
  // From the due time of each timer's last one wanted on; a plugin's own database offers no window functions.
  const rows = db.all(`SELECT * FROM schedule_runs AS run WHERE timer_id IN (${sqlPlaceholders(timerIds.length)})
    AND due_at >= ifnull((SELECT due_at FROM schedule_runs WHERE timer_id = run.timer_id ORDER BY due_at DESC LIMIT 1 OFFSET ?), '') ORDER BY due_at DESC`, [...timerIds, limit - 1]);
  for (const row of rows) found.get(String(row.timer_id))!.push(runOf(row));
  return found;
}
/** Runs that have not come to an end here: under way, or cut off part way. */
export const unfinishedRuns = (db: ScheduleReader): ScheduleRun[] => db.all("SELECT * FROM schedule_runs WHERE state = 'starting'").map(runOf);
/** False when this time already has its run: one time is carried out once. */
export function beginRun(db: ScheduleWriter, timerId: string, dueAt: string, now: string): boolean {
  return Number(db.run("INSERT OR IGNORE INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, ?, 'starting', ?)", [timerId, dueAt, now]).changes) > 0;
}
/** How a time under way went: its conversation was opened, or it was not and why. */
export type RunEnd = { state: "opened"; work_id: string } | { state: "failed"; problem?: ScheduleProblem };
export function endRun(db: ScheduleWriter, timerId: string, dueAt: string, end: RunEnd, now: string): boolean {
  const { work_id = null, problem } = end as { work_id?: string; problem?: ScheduleProblem };
  return Number(db.run("UPDATE schedule_runs SET state = ?, work_id = ?, problem = ?, finished_at = ? WHERE timer_id = ? AND due_at = ?",
    [end.state, work_id, problem ? JSON.stringify(problem) : null, end.state === "opened" ? null : now, timerId, dueAt]).changes) > 0;
}

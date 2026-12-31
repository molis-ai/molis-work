import { randomUUID } from "node:crypto";
import type { PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { decodeTiming, scheduleErrors, type Row, type ScheduleReader, type ScheduleTiming, type ScheduleWriter } from "./shared.js";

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
export function insertTask(db: ScheduleWriter, input: Pick<ScheduleTask, "title" | "instructions" | "run_at" | "repeat" | "subject" | "set_by" | "needs_review">, now: string): ScheduleTask {
  const id = `sct_${randomUUID()}`;
  db.run("INSERT INTO schedule_tasks (task_id, title, instructions, run_at, repeat, subject_kind, subject_id, set_by, enabled, needs_review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, input.title.trim(), input.instructions.trim(), ...timingColumns(input), input.subject?.kind ?? null, input.subject?.id ?? null, input.set_by, input.needs_review ? 0 : 1, input.needs_review ? 1 : 0, now, now]);
  return mustTask(db, id);
}
export function saveTask(db: ScheduleWriter, task: ScheduleTask, now: string): ScheduleTask {
  // The time the person reviewed names one revision, even when two changes share a clock tick.
  const revision = now > task.updated_at ? now : new Date(Date.parse(task.updated_at) + 1).toISOString();
  db.run("UPDATE schedule_tasks SET title = ?, instructions = ?, run_at = ?, repeat = ?, subject_kind = ?, subject_id = ?, enabled = ?, needs_review = ?, updated_at = ? WHERE task_id = ?",
    [task.title.trim(), task.instructions.trim(), ...timingColumns(task), task.subject?.kind ?? null, task.subject?.id ?? null, task.enabled ? 1 : 0, task.needs_review ? 1 : 0, revision, task.task_id]);
  return mustTask(db, task.task_id);
}
export function deleteTask(db: ScheduleWriter, id: string): void {
  db.run("DELETE FROM schedule_runs WHERE timer_id = ?", [id]);
  db.run("DELETE FROM schedule_tasks WHERE task_id = ?", [id]);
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
export function endRun(db: ScheduleWriter, timerId: string, dueAt: string, end: RunEnd, now: string): void {
  const { work_id = null, problem } = end as { work_id?: string; problem?: ScheduleProblem };
  db.run("UPDATE schedule_runs SET state = ?, work_id = ?, problem = ?, finished_at = ? WHERE timer_id = ? AND due_at = ?",
    [end.state, work_id, problem ? JSON.stringify(problem) : null, end.state === "opened" ? null : now, timerId, dueAt]);
}

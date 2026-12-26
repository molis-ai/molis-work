import { randomUUID } from "node:crypto";
import type { PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { decodeTiming, scheduleErrors, type Row, type ScheduleReader, type ScheduleTiming, type ScheduleWriter } from "./shared.js";

/** The object a task is about (a risk it reviews): named to find the task again, never a grant to read it. */
export interface ScheduleSubject { readonly kind: string; readonly id: string }
/** Something the person wants the Assistant to do at a time. */
export interface ScheduleTask extends ScheduleTiming {
  readonly task_id: string; readonly title: string; readonly instructions: string; readonly subject: ScheduleSubject | null;
  /** The plugin that set it for the person (a risk's review); null when the person or an AI did. */
  readonly set_by: string | null;
  readonly enabled: boolean; readonly created_at: string; readonly updated_at: string;
}
/** One of another plugin's own actions, set by that plugin to run at a time. */
export interface ScheduleOperation extends ScheduleTiming {
  readonly operation_id: string; readonly plugin_id: string; readonly installation_id: string; readonly plugin_title: string;
  /** The action's local name in its plugin, and what the plugin calls it. */
  readonly action: string; readonly title: string; readonly input: JsonValue; readonly notify_done: boolean;
  readonly enabled: boolean; readonly created_at: string; readonly updated_at: string;
}
/** Why a time did not work out: Schedule's own words, or a refusal every plugin may name. Another owner's reason is not kept: its words are not Schedule's to say. */
export interface ScheduleProblem { readonly text_key: string; readonly text_args?: Readonly<Record<string, string | number>> }
/**
 * What became of one time. `starting`: under way in this process. `retry`: the person had an unknown one tried again, and it waits for that. `opened`: a conversation of the Assistant's holds it, and how it stands is
 * asked there. `unknown`: an operation that may or may not have taken effect; the person decides.
 */
export interface ScheduleRun {
  readonly timer_id: string; readonly due_at: string; readonly state: "starting" | "retry" | "opened" | "succeeded" | "failed" | "unknown" | "skipped";
  readonly work_id: string | null; readonly result: string | null; readonly problem: ScheduleProblem | null; readonly started_at: string; readonly finished_at: string | null;
}

const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const taskOf = (row: Row): ScheduleTask => ({ task_id: String(row.task_id), title: String(row.title), instructions: String(row.instructions), ...decodeTiming(row),
  subject: row.subject_kind === null ? null : { kind: String(row.subject_kind), id: String(row.subject_id) }, set_by: text(row.set_by), enabled: row.enabled === 1, created_at: String(row.created_at), updated_at: String(row.updated_at) });
const operationOf = (row: Row): ScheduleOperation => ({ operation_id: String(row.operation_id), plugin_id: String(row.plugin_id), installation_id: String(row.installation_id), plugin_title: String(row.plugin_title),
  action: String(row.action), title: String(row.title), input: JSON.parse(String(row.input)) as JsonValue, notify_done: row.notify_done === 1, ...decodeTiming(row), enabled: row.enabled === 1,
  created_at: String(row.created_at), updated_at: String(row.updated_at) });
const runOf = (row: Row): ScheduleRun => ({ timer_id: String(row.timer_id), due_at: String(row.due_at), state: row.state as ScheduleRun["state"], work_id: text(row.work_id), result: text(row.result),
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
export function insertTask(db: ScheduleWriter, input: Pick<ScheduleTask, "title" | "instructions" | "run_at" | "repeat" | "subject" | "set_by">, now: string): ScheduleTask {
  const id = `sct_${randomUUID()}`;
  db.run("INSERT INTO schedule_tasks (task_id, title, instructions, run_at, repeat, subject_kind, subject_id, set_by, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    [id, input.title.trim(), input.instructions.trim(), ...timingColumns(input), input.subject?.kind ?? null, input.subject?.id ?? null, input.set_by, now, now]);
  return mustTask(db, id);
}
export function saveTask(db: ScheduleWriter, task: ScheduleTask, now: string): ScheduleTask {
  db.run("UPDATE schedule_tasks SET title = ?, instructions = ?, run_at = ?, repeat = ?, subject_kind = ?, subject_id = ?, enabled = ?, updated_at = ? WHERE task_id = ?",
    [task.title.trim(), task.instructions.trim(), ...timingColumns(task), task.subject?.kind ?? null, task.subject?.id ?? null, task.enabled ? 1 : 0, now, task.task_id]);
  return mustTask(db, task.task_id);
}
export function deleteTask(db: ScheduleWriter, id: string): void {
  db.run("DELETE FROM schedule_runs WHERE timer_id = ?", [id]);
  db.run("DELETE FROM schedule_tasks WHERE task_id = ?", [id]);
}

export const listOperations = (db: ScheduleReader): ScheduleOperation[] => db.all("SELECT * FROM schedule_operations").map(operationOf);
export function getOperation(db: ScheduleReader, id: string): ScheduleOperation | null {
  const row = db.get("SELECT * FROM schedule_operations WHERE operation_id = ?", [id]);
  return row ? operationOf(row) : null;
}
export function mustOperation(db: ScheduleReader, id: string): ScheduleOperation {
  const operation = getOperation(db, id);
  if (!operation) throw scheduleErrors.not_found("Scheduled operation not found", { key: "schedule.error.operation-missing" });
  return operation;
}
export function insertOperation(db: ScheduleWriter, input: Omit<ScheduleOperation, "operation_id" | "enabled" | "created_at" | "updated_at">, now: string): ScheduleOperation {
  const id = randomUUID();
  db.run("INSERT INTO schedule_operations (operation_id, plugin_id, installation_id, plugin_title, action, title, input, notify_done, run_at, repeat, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    [id, input.plugin_id, input.installation_id, input.plugin_title, input.action, input.title, JSON.stringify(input.input), input.notify_done ? 1 : 0, ...timingColumns(input), now, now]);
  return mustOperation(db, id);
}
export function setOperationEnabled(db: ScheduleWriter, id: string, enabled: boolean, now: string): void {
  db.run("UPDATE schedule_operations SET enabled = ?, updated_at = ? WHERE operation_id = ?", [enabled ? 1 : 0, now, id]);
}
export function deleteOperation(db: ScheduleWriter, id: string): void {
  db.run("DELETE FROM schedule_runs WHERE timer_id = ?", [id]);
  db.run("DELETE FROM schedule_operations WHERE operation_id = ?", [id]);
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
export const unknownRuns = (db: ScheduleReader): ScheduleRun[] => db.all("SELECT * FROM schedule_runs WHERE state = 'unknown' ORDER BY due_at").map(runOf);
/** Runs that have not come to an end here: under way, cut off part way, or waiting to be tried again. */
export const unfinishedRuns = (db: ScheduleReader): ScheduleRun[] => db.all("SELECT * FROM schedule_runs WHERE state IN ('starting', 'retry')").map(runOf);
/** Puts an unknown run up to be tried again, from now on. */
export function retryRun(db: ScheduleWriter, timerId: string, dueAt: string, now: string): void {
  db.run("UPDATE schedule_runs SET state = 'retry', result = NULL, problem = NULL, started_at = ?, finished_at = NULL WHERE timer_id = ? AND due_at = ? AND state = 'unknown'", [now, timerId, dueAt]);
}
/** What was to be tried again no longer is: its outcome is as unknown as before. */
export function dropRetries(db: ScheduleWriter, timerId: string): void {
  db.run("UPDATE schedule_runs SET state = 'unknown' WHERE timer_id = ? AND state = 'retry'", [timerId]);
}
/** False when this time already has its run: one time is carried out once. */
export function beginRun(db: ScheduleWriter, timerId: string, dueAt: string, now: string): boolean {
  return Number(db.run("INSERT OR IGNORE INTO schedule_runs (timer_id, due_at, state, started_at) VALUES (?, ?, 'starting', ?)", [timerId, dueAt, now]).changes) > 0;
}
export function endRun(db: ScheduleWriter, timerId: string, dueAt: string, end: { state: ScheduleRun["state"]; work_id?: string; result?: string; problem?: ScheduleProblem }, now: string): void {
  const under = end.state === "starting" || end.state === "retry" || end.state === "opened";
  db.run("UPDATE schedule_runs SET state = ?, work_id = ?, result = ?, problem = ?, finished_at = ? WHERE timer_id = ? AND due_at = ?",
    [end.state, end.work_id ?? null, end.result ?? null, end.problem ? JSON.stringify(end.problem) : null, under ? null : now, timerId, dueAt]);
}

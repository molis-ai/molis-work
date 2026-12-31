import { assertJsonMatches, definePluginSyncErrors, isTimeZone, mergeOwnFields, recurrenceProblem, recurrenceTimingSchema, splitRequiredFields, sqlPlaceholders, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";

const syncError = definePluginSyncErrors("schedule", {
  "schedule.error.sync_record_invalid": "schedule.error.sync-record-invalid",
  "schedule.error.sync_task_active": "schedule.error.sync-task-active",
} as const);

const TASK_COLUMNS = ["task_id", "title", "instructions", "run_at", "repeat", "subject_kind", "subject_id", "set_by", "enabled", "created_at", "updated_at"] as const;
type Row = Record<string, unknown>;

function invalid(): never {
  throw syncError("invalid", "schedule.error.sync_record_invalid");
}
function requiredSplit<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  return splitRequiredFields(value, fields, invalid);
}
type ScheduleExtras = {
  envelope?: Record<string, unknown>;
  project?: Record<string, unknown>;
  task?: Record<string, unknown>;
};
function withExtras(value: { format: number; spaceId: string; project: Record<string, unknown>; task: Record<string, unknown> }, extras: ScheduleExtras | undefined) {
  if (!extras) return value;
  return mergeOwnFields(extras.envelope, {
    format: value.format,
    spaceId: value.spaceId,
    project: mergeOwnFields(extras.project, value.project),
    task: mergeOwnFields(extras.task, value.task),
  });
}
function str(value: unknown, max: number, nullable = false): boolean {
  return nullable && value === null || typeof value === "string" && value.length > 0 && !exceedsCharacters(value, max);
}
/** The stored text of a repeat rule another device sent: one this device could wait for. */
function isTiming(value: unknown): boolean {
  if (typeof value !== "string") return false;
  let timing: unknown;
  try { timing = JSON.parse(value); } catch { return false; }
  assertJsonMatches(recurrenceTimingSchema as unknown as JsonSchema, timing, invalid);
  const { rule, start, time, time_zone } = timing as RecurrenceTiming;
  return recurrenceProblem(rule, start) === null && /^([01]\d|2[0-3]):[0-5]\d$/u.test(time) && (time_zone === null || isTimeZone(time_zone));
}
function validateTask(value: unknown, taskId: string): { task: Row; rest: Record<string, unknown> } {
  const { fields: row, rest } = requiredSplit(value, TASK_COLUMNS);
  if (row.task_id !== taskId || typeof row.title !== "string" || !row.title.trim()
    || typeof row.instructions !== "string" || !row.instructions.trim()
    || row.enabled !== 0 && row.enabled !== 1
    || (row.repeat === null ? row.run_at === null : row.run_at !== null || !isTiming(row.repeat))
    || !str(row.subject_kind, 100, true) || !str(row.subject_id, 400, true) || !str(row.set_by, 100, true)
    || (row.subject_kind === null) !== (row.subject_id === null)) invalid();
  const timestamp = { type: "string", format: "date-time" } as const;
  for (const value of [row.created_at, row.updated_at]) assertJsonMatches(timestamp, value, invalid);
  if (row.run_at !== null) {
    assertJsonMatches(timestamp, row.run_at, invalid);
    // The task and the due registry identify a run by the same UTC timestamp, whatever offset arrived.
    row.run_at = new Date(String(row.run_at)).toISOString();
  }
  return { task: row, rest };
}
function parseWire(value: unknown, taskId: string, spaceId: string, projectId: string) {
  const wireSplit = requiredSplit(value, ["format", "spaceId", "project", "task"]);
  const wire = wireSplit.fields;
  const projectSplit = requiredSplit(wire.project, ["id", "title"]);
  const project = projectSplit.fields;
  if (wire.format !== 1 || wire.spaceId !== spaceId || project.id !== projectId
    || typeof project.title !== "string" || !project.title.trim()) invalid();
  const { task, rest: taskRest } = validateTask(wire.task, taskId);
  const extras: ScheduleExtras = {};
  if (Object.keys(wireSplit.rest).length) extras.envelope = wireSplit.rest;
  if (Object.keys(projectSplit.rest).length) extras.project = projectSplit.rest;
  if (Object.keys(taskRest).length) extras.task = taskRest;
  return {
    project: { id: project.id, title: project.title },
    task,
    extras: Object.keys(extras).length ? extras : undefined,
  };
}
export function scheduleCollection(projectId: string): PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:scheduleTracking,create(db, context) {


  const keyId = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { invalid(); }
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== projectId
      || parts[1] !== "schedule_task" || !str(parts[2], 100)) invalid();
    return String(parts[2]);
  };
  return {
    authorizeKey(key){keyId(key);context.project(projectId);},
    canUpload(key){keyId(key);return context.canUploadProject(projectId);},
    belongsToProject(key, target) { keyId(key); return projectId === target; },
    read(key) {
      const id = keyId(key);
      const source = db.prepare("SELECT * FROM schedule_tasks WHERE task_id=?").get(id) as Row | undefined;
      if (!source) return null;
      const task = Object.fromEntries(TASK_COLUMNS.map(column => [column, source[column]]));
      validateTask(task, id);
      const value = { format: 1, spaceId: context.spaceId, project: { id: projectId, title: context.project(projectId).title }, task };
      return value;
    },
    readReceived(key, value) {
      const { project, task, extras } = parseWire(value, keyId(key), context.spaceId, projectId);
      return withExtras({ format: 1, spaceId: context.spaceId, project, task }, extras);
    },
    extractExtras(key, value) {
      return parseWire(value, keyId(key), context.spaceId, projectId).extras as Record<string, unknown> | undefined;
    },
    mergeExtras(_key, value, extras) {
      return withExtras(value as { format: number; spaceId: string; project: Record<string, unknown>; task: Record<string, unknown> }, extras as ScheduleExtras);
    },
    apply(key, value) {
      const id = keyId(key);
      // A task this device is waiting for is never changed under it: the person turns it off here first.
      if ((db.prepare("SELECT enabled FROM schedule_tasks WHERE task_id=?").get(id) as Row | undefined)?.enabled === 1) throw syncError("busy", "schedule.error.sync_task_active");
      if (value === null) {
        db.prepare("DELETE FROM schedule_changes WHERE task_id=? AND before_json IS NULL").run(id);
        db.prepare("DELETE FROM schedule_pending_notifications WHERE json_extract(payload_json, '$.open.id') = ?").run(id);
        db.prepare("DELETE FROM schedule_runs WHERE timer_id=?").run(id);
        db.prepare("DELETE FROM schedule_tasks WHERE task_id=?").run(id);
        return;
      }
      const { task } = parseWire(value, id, context.spaceId, projectId);
      db.prepare("DELETE FROM schedule_changes WHERE task_id=? AND before_json IS NULL").run(id);
      // It arrives turned off: which computer carries it out is the person's to say, and two would do it twice.
      db.prepare(`INSERT INTO schedule_tasks (${TASK_COLUMNS.join(",")}) VALUES (${sqlPlaceholders(TASK_COLUMNS.length)})
        ON CONFLICT(task_id) DO UPDATE SET ${TASK_COLUMNS.filter(column => column !== "task_id").map(column => `${column}=excluded.${column}`).join(",")}`)
        .run(...TASK_COLUMNS.map(column => column === "enabled" ? 0 : task[column] as string | null));
      context.authorize();
    },
  };
 }};
}

export const scheduleTracking: PluginSyncCollectionDefinition["tracking"] = [
   {table:"schedule_tasks",key:[{scope:'projectId'},{literal:"schedule_task"},{column:"task_id"}],updateAny:[{changed:[...TASK_COLUMNS]}]},
];

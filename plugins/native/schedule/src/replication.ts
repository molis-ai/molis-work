import { definePluginSyncErrors, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";

const syncError = definePluginSyncErrors("schedule", {
  "schedule.error.sync_record_invalid": "schedule.error.sync-record-invalid",
  "schedule.error.sync_task_active": "schedule.error.sync-task-active",
} as const);

const TASK_COLUMNS = [
  "task_id", "title", "instructions", "hour", "minute", "notify_important",
  "enabled", "unread", "last_run_at", "last_error", "created_at", "updated_at",
  "repeat", "run_at", "subject_kind", "subject_id",
] as const;
type Row = Record<string, unknown>;

function invalid(): never {
  throw syncError("invalid", "schedule.error.sync_record_invalid");
}
function requiredSplit<F extends string>(value: unknown, fields: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, fields, invalid);
  for (const field of fields) if (!Object.hasOwn(split.fields, field)) invalid();
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}
function mergeOwn(extras: Record<string, unknown> | undefined, known: Record<string, unknown>): Record<string, unknown> {
  if (!extras) return known;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extras)) put(out, key, value);
  for (const [key, value] of Object.entries(known)) put(out, key, value);
  return out;
}
type ScheduleExtras = {
  envelope?: Record<string, unknown>;
  project?: Record<string, unknown>;
  task?: Record<string, unknown>;
};
function withExtras(value: { format: number; spaceId: string; project: Record<string, unknown>; task: Record<string, unknown> }, extras: ScheduleExtras | undefined) {
  if (!extras) return value;
  return mergeOwn(extras.envelope, {
    format: value.format,
    spaceId: value.spaceId,
    project: mergeOwn(extras.project, value.project),
    task: mergeOwn(extras.task, value.task),
  });
}
function str(value: unknown, max: number, nullable = false): boolean {
  return nullable && value === null || typeof value === "string" && !exceedsCharacters(value, max);
}
function date(value: unknown, nullable = false): boolean {
  return nullable && value === null || typeof value === "string" && Number.isFinite(Date.parse(value));
}
function validateTask(value: unknown, taskId: string): { task: Row; rest: Record<string, unknown> } {
  const { fields: row, rest } = requiredSplit(value, TASK_COLUMNS);
  if (row.task_id !== taskId || typeof row.title !== "string" || !row.title.trim()
    || typeof row.instructions !== "string" || !row.instructions.trim()
    || !Number.isInteger(row.hour) || Number(row.hour) < 0 || Number(row.hour) > 23
    || !Number.isInteger(row.minute) || Number(row.minute) < 0 || Number(row.minute) > 59
    || !(["notify_important", "enabled", "unread"] as const).every(key => row[key] === 0 || row[key] === 1)
    || !date(row.last_run_at, true) || !str(row.last_error, 10_000, true)
    || !date(row.created_at) || !date(row.updated_at)
    || !(row.repeat === "daily" && row.run_at === null || row.repeat === "none" && date(row.run_at))
    || !str(row.subject_kind, 100, true) || !str(row.subject_id, 400, true)
    || (row.subject_kind === null) !== (row.subject_id === null)) invalid();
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
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== projectId
      || parts[1] !== "schedule_task" || !str(parts[2], 100) || !parts[2]) invalid();
    return String(parts[2]);
  };
  return {
    authorizeKey(key){keyId(key);context.project(projectId);},
    canUpload(key){keyId(key);return context.canUploadProject(projectId);},
    belongsToProject(key, target) { keyId(key); return projectId === target; },
    read(key) {
      const id = keyId(key);
      const source = db.prepare("SELECT * FROM schedule_conversation_tasks WHERE task_id=?").get(id) as Row | undefined;
      if (!source) return null;
      const task = Object.fromEntries(TASK_COLUMNS.map(column => [column, source[column]]));
      validateTask(task, id);
      // The run transcript (`schedule_conversation_turns`) stays on this device: decision 84 R-02/M-03 deletes it in 125-4.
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
      const current = db.prepare("SELECT enabled,job_id FROM schedule_conversation_tasks WHERE task_id=?").get(id) as Row | undefined;
      if (current?.enabled === 1 && current.job_id) {
        throw syncError("busy", "schedule.error.sync_task_active");
      }
      if (value === null) {
        if (typeof current?.job_id === "string" && current.job_id) db.prepare("DELETE FROM schedule_jobs WHERE job_id=?").run(current.job_id);
        db.prepare("DELETE FROM schedule_conversation_turns WHERE task_id=?").run(id);
        db.prepare("DELETE FROM schedule_conversation_tasks WHERE task_id=?").run(id);
        return;
      }
      const { task } = parseWire(value, id, context.spaceId, projectId);
      if (typeof current?.job_id === "string" && current.job_id) db.prepare("DELETE FROM schedule_jobs WHERE job_id=?").run(current.job_id);
      const columns = [...TASK_COLUMNS, "job_id"];
      const values = [...TASK_COLUMNS.map(column => column === "enabled" ? 0 : task[column] as string|number|null), null];
      db.prepare(`INSERT INTO schedule_conversation_tasks (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})
        ON CONFLICT(task_id) DO UPDATE SET ${columns.filter(column => column !== "task_id").map(column => `${column}=excluded.${column}`).join(",")}`)
        .run(...values);
      context.authorize();
    },
  };
 }};
}

export const scheduleTracking: PluginSyncCollectionDefinition["tracking"] = [
   {table:"schedule_conversation_tasks",key:[{scope:'projectId'},{literal:"schedule_task"},{column:"task_id"}],updateAny:[{changed:[...TASK_COLUMNS]}]},
];

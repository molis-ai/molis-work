import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from './sync-errors.js';
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";

const TASK_COLUMNS = [
  "task_id", "title", "instructions", "hour", "minute", "notify_important",
  "enabled", "unread", "last_run_at", "last_error", "created_at", "updated_at",
  "repeat", "run_at", "subject_kind", "subject_id",
] as const;
type Row = Record<string, unknown>;

function invalid(): never {
  throw syncError("invalid", "schedule.error.sync_record_invalid");
}
function record(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Row;
}
function exact(value: Row, fields: readonly string[]): void {
  if (Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) invalid();
}
function str(value: unknown, max: number, nullable = false): boolean {
  return nullable && value === null || typeof value === "string" && !exceedsCharacters(value, max);
}
function date(value: unknown, nullable = false): boolean {
  return nullable && value === null || typeof value === "string" && Number.isFinite(Date.parse(value));
}
function validateTask(value: unknown, taskId: string): Row {
  const row = record(value);
  exact(row, TASK_COLUMNS);
  if (row.task_id !== taskId || typeof row.title !== "string" || !row.title.trim()
    || typeof row.instructions !== "string" || !row.instructions.trim()
    || !Number.isInteger(row.hour) || Number(row.hour) < 0 || Number(row.hour) > 23
    || !Number.isInteger(row.minute) || Number(row.minute) < 0 || Number(row.minute) > 59
    || !["notify_important", "enabled", "unread"].every(key => row[key] === 0 || row[key] === 1)
    || !date(row.last_run_at, true) || !str(row.last_error, 10_000, true)
    || !date(row.created_at) || !date(row.updated_at)
    || !(row.repeat === "daily" && row.run_at === null || row.repeat === "none" && date(row.run_at))
    || !str(row.subject_kind, 100, true) || !str(row.subject_id, 400, true)
    || (row.subject_kind === null) !== (row.subject_id === null)) invalid();
  return row;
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
    apply(key, value) {
      const id = keyId(key);
      const current = db.prepare("SELECT enabled,job_id FROM schedule_conversation_tasks WHERE task_id=?").get(id) as Row | undefined;
      if (current?.enabled === 1 && current.job_id) {
        throw syncError("busy", "schedule.error.sync_task_active");
      }
      if (value === null) {
        db.prepare("DELETE FROM schedule_conversation_turns WHERE task_id=?").run(id);
        db.prepare("DELETE FROM schedule_conversation_tasks WHERE task_id=?").run(id);
        return;
      }
      const wire = record(value);
      exact(wire, ["format", "spaceId", "project", "task"]);
      const project = record(wire.project);
      exact(project, ["id", "title"]);
      if (wire.format !== 1 || wire.spaceId !== context.spaceId || project.id !== projectId
        || typeof project.title !== "string" || !project.title.trim()) invalid();
      const task = validateTask(wire.task, id);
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

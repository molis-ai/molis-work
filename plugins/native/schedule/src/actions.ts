import { deleteReminderInput, fields, id, pageFields, pageInput, recoverOperationInput, rescheduleReminderInput, subject, taskInput, text,
  type DeleteReminderInput, type RecoverScheduledOperationInput, type RescheduleScheduleReminderInput, type SchedulePageRequest, type ScheduleTaskInput } from "./action-schema.js";
import { objectSchema as object, createActionDefinition, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ScheduleJobRecord } from "@molis-ai/molis-work-contracts/services/scheduler";
import { parseClockTime } from "./calendar.js";
import { missingTimeZone, scheduleErrors, scheduleFailure } from "./error.js";
import type { ScheduleConversationTaskView, ScheduleTaskFields, ScheduleTaskSubject } from "./tasks.js";
import type { ScheduleJobView } from "./reminder-management.js";
import type { ScheduledOperationView } from "./operation-management.js";
import { SCHEDULED_OPERATION_NOTES } from "./operation-notes.js";
import { createScheduleSearchHandlers, scheduleSearchActions } from "./search.js";
import { compareKeys, cursorKey, finishPage, pageSize } from "./pagination.js";
import { taskPageKey } from "./tasks.js";

const nullableText = { type: ["string", "null"] };
const turn = object({ turn_id: id, task_id: id, kind: { enum: ["user", "assistant", "system", "awaiting-input", "awaiting-review"] }, text, important: { type: "boolean" }, why: text, created_at: text,
  session: object({ runtime_id: id, session_id: id }), run: object({ session_id: id, run_id: id }) }, ["turn_id", "task_id", "kind", "text", "important", "created_at"]);
const task = object({ task_id: id, title: text, instructions: text, hour: { type: "integer", minimum: 0, maximum: 23 }, minute: { type: "integer", minimum: 0, maximum: 59 },
  notify_important: { type: "boolean" }, enabled: { type: "boolean" }, unread: { type: "boolean" }, job_id: nullableText,
  last_run_at: nullableText, last_error: nullableText, created_at: text, updated_at: text, turns: { type: "array", items: turn }, clock_label: text, next_due_at: nullableText,
  repeat: { enum: ["daily", "none"] }, run_at: nullableText, subject: { anyOf: [{ type: "null" }, object({ kind: id, id })] } });
const reminder = object({ text, plugin_id: id, plugin_title: text, skipped: { type: "boolean" },
  installation: { anyOf: [{ type: "null" }, object({ installation_id: id, title: text, publisher: text })] } });
// Jobs belong to other plugins' wakeups; their recurrence and last result stay owned by the scheduler service.
const job = { type: "object", properties: { job_id: id, plugin_id: id, capability_id: id, object_ref: text, title: text, next_due_at: text, enabled: { type: "boolean" },
  created_at: text, updated_at: text, reminder }, required: ["job_id", "plugin_id", "capability_id", "object_ref", "title", "next_due_at", "enabled"] };
// One reminder as another plugin's background task may read it: what it says, whose it is and when; no installation or wakeup target.
const reminderItem = object({ job_id: id, text, plugin_id: id, plugin_title: text, next_due_at: text, enabled: { type: "boolean" },
  skipped: { type: "boolean" } });
// A note is a code the page puts into words, with the operation's own answer when it has one (operations.ts).
const note = { anyOf: [{ type: "null" }, object({ code: { enum: [...SCHEDULED_OPERATION_NOTES] }, result: text }, ["code"])] };
const occurrence = object({ projectId: id, operationId: id, dueAt: text, state: { enum: ["pending", "running", "succeeded", "failed", "unknown", "skipped"] },
  detail: note, startedAt: nullableText, finishedAt: nullableText,
  decisions: { type: "array", items: object({ decision: { enum: ["retry", "skip"] }, at: text, previousDetail: note }) } },
  ["projectId", "operationId", "dueAt", "state", "detail", "startedAt", "finishedAt"]);
const operationView = object({ id, projectId: id, pluginId: id, installationId: nullableText, pluginTitle: text,
  operationId: id, operationTitle: text, input: {}, inbox: { type: "boolean" }, link: text, jobId: id, jobOwner: id, repeat: { enum: ["none", "daily", "weekly"] }, at: text,
  state: { enum: ["enabled", "paused", "needs_review", "completed"] }, detail: note,
  job: { anyOf: [{ type: "null" }, job] }, installation: { anyOf: [{ type: "null" }, object({ installationId: id, title: text, publisher: text,
    operations: { type: "array", items: { type: "object", properties: { id, description: text }, required: ["id"] } } })] },
  occurrences: { type: "array", items: occurrence } });
// Blank or malformed values reach the task owner, whose validation explains what to fix.
const read = ["schedule:read"], write = ["schedule:write"];

// `schedule.register/list/...` are the platform wakeup capabilities other plugins consume; the plugin's own tasks live beside them.
// What a command changes besides this page: a task's search row (its revision follows `updated_at`) and the partition's upcoming runs.
const taskSubject = { result_subject: { id: "task.task_id", revision: "task.updated_at" } } as const;
const taskChanged = { invalidates: ["self", "search", "overview"], ...taskSubject } as const;
const jobChanged = { invalidates: ["self", "overview"] } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions: readonly string[], options: Pick<Partial<ActionDefinition["action"]>, "invalidates" | "result_subject"> & { plugin?: false } = {}) => {
  return createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description,
    audiences: ["user", "workflow", "agent", "mcp"],
    permissions, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });
};

/** A reminder of this project, without the operations other plugins scheduled or their input (`schedule.reminders.list`). */
export interface ScheduleReminderItem { job_id: string; text: string; plugin_id: string; plugin_title: string; next_due_at: string; enabled: boolean; skipped: boolean }
/** What a due task still needs from the Host: a configured text model, and a verified workspace bound to the project. */
export interface ScheduleTaskReadiness { model: boolean; workspace: boolean }
/**
 * One page of the stage's rows, in their order: conversation tasks, then other plugins' alarms, then their scheduled operations. Each
 * array holds this page's rows of its kind; `alarm_total` counts every alarm and operation, for the list's fold.
 */
export interface ScheduleListPage {
  jobs: ScheduleJobView[]; tasks: ScheduleConversationTaskView[]; operations: ScheduledOperationView[];
  next_cursor: string | null; alarm_total: number;
}
const nextCursor = { type: ["string", "null"] };
export const scheduleActions = {
  list: define<ScheduleListPage>()("tasks.list", "定时任务列表",
    "List this project’s conversation tasks, then reminders, then scheduled plugin operations. Pass next_cursor as cursor until it is null. With subject, return all matching conversation tasks only, without pagination.",
    "query", object({ subject, ...pageFields }, []),
    object({ jobs: { type: "array", items: job }, tasks: { type: "array", items: task }, operations: { type: "array", items: operationView },
      next_cursor: nextCursor, alarm_total: { type: "integer", minimum: 0 } }, ["jobs", "tasks", "operations", "next_cursor", "alarm_total"]), read),
  reminders: define<{ reminders: ScheduleReminderItem[]; next_cursor: string | null }>()("reminders.list", "提醒列表",
    "List only this project’s reminders. Include each message, source plugin, next time, enabled state and whether it was skipped. A skipped reminder can be rescheduled or deleted. Pass next_cursor as cursor until it is null.", "query", pageInput,
    object({ reminders: { type: "array", items: reminderItem }, next_cursor: nextCursor }), read),
  readiness: define<ScheduleTaskReadiness>()("tasks.readiness", "定时任务就绪情况",
    "Check for a configured text model and a workspace bound to the project. A missing prerequisite allows task creation but prevents execution when due.", "query", object({}),
    object({ model: { type: "boolean" }, workspace: { type: "boolean" } }), read),
  createTask: define<{ task: ScheduleConversationTaskView }>()("tasks.create", "新建定时任务",
    "Schedule a read-only conversation task in this project and register its next run. It runs daily by default. Set repeat to none and supply at for a single run.", "local_write",
    taskInput, object({ task }), write, taskChanged),
  updateTask: define<{ task: ScheduleConversationTaskView }>()("tasks.update", "修改定时任务",
    "Update the title, instructions and timing of a conversation task and keep its history. Reschedule active tasks. A new run time enables a one-time task.", "local_write",
    object({ task_id: id, ...fields }, ["task_id", "title", "instructions"]), object({ task }), write, taskChanged),
  deleteTask: define<{ deleted: true }>()("tasks.delete", "删除定时任务",
    "Permanently deletes a task and all of its conversation turns, and cancels upcoming runs. This can’t be undone.", "destructive",
    object({ task_id: { type: "string", minLength: 1 } }), object({ deleted: { const: true } }), write, { invalidates: taskChanged.invalidates }),
  setTaskEnabled: define<{ task: ScheduleConversationTaskView }>()("tasks.enabled", "暂停或恢复定时任务",
    "Pause future runs or resume at the next scheduled time. To run an expired one-time task again, set a new time with schedule.tasks.update.", "local_write", object({ task_id: id, enabled: { type: "boolean" } }), object({ task }), write, taskChanged),
  openTask: define<{ task: ScheduleConversationTaskView }>()("tasks.open", "标记定时任务已读",
    "Clears the unread marker when you open a task without changing its schedule.", "local_write", object({ task_id: id }), object({ task }), write, { invalidates: ["self", "search"], ...taskSubject }),
  setJobEnabled: define<{ job: ScheduleJobRecord }>()("jobs.enabled", "暂停或恢复提醒或定时操作",
    "Pause or resume a plugin reminder or scheduled operation. Use schedule.tasks.enabled for conversation tasks.", "local_write", object({ job_id: id, enabled: { type: "boolean" } }), object({ job }), write, jobChanged),
  rescheduleReminder: define<{ job: ScheduleJobView }>()("reminders.reschedule", "重新定时已跳过的提醒",
    "Reschedule a skipped one-time reminder. Give a timestamp with a time zone within the next year. A past time is accepted only within one minute.", "local_write",
    rescheduleReminderInput, object({ job }), write, jobChanged),
  deleteReminder: define<{ deleted: true }>()("reminders.delete", "删除已跳过的提醒",
    "Delete a skipped one-time reminder. Active reminders cannot be deleted here.", "destructive",
    deleteReminderInput, object({ deleted: { const: true } }), write, jobChanged),
  // C-08 / C-11: an unknown-outcome operation requires the person to decide retry or skip.
  recoverOperation: define<{ operation: ScheduledOperationView }>()("operations.recover", "核对并恢复定时操作",
    "Record the person’s choice to retry or skip the earliest run with an unknown outcome. Retrying can repeat side effects. Pass the reviewed occurrence_due_at to leave a different run untouched. Omitting it targets the current earliest unknown run. Keep the schedule and history. Assign subsequent runs to the installation running at confirmation time, which must still provide the original operation. Confirmation itself does not run plugin code.", "local_write",
    recoverOperationInput,
    object({ operation: operationView }), write, { plugin: false, ...jobChanged }),
  searchEntries: scheduleSearchActions.entries,
  subject: scheduleSearchActions.subject,
};
export const SCHEDULE_ACTIONS: readonly ActionDefinition[] = Object.values(scheduleActions);
export const SCHEDULE_ACTION_PERMISSIONS = [...new Set(SCHEDULE_ACTIONS.flatMap(definition => definition.action.permissions))];

/** The plugin's business service, bound by the Host to the project database that owns the tasks. */
export interface ScheduleActionPorts {
  listJobs(): readonly ScheduleJobView[];
  /** Up to `limit` tasks, in `taskPageKey` order after `after` (from the first when null). */
  pageTasks(after: readonly string[] | null, limit: number): readonly ScheduleConversationTaskView[];
  setEnabled(jobId: string, enabled: boolean): ScheduleJobRecord;
  rescheduleReminder?(input: RescheduleScheduleReminderInput): ScheduleJobView;
  deleteReminder?(input: DeleteReminderInput): { deleted: true };
  listOperations?(): ScheduledOperationView[];
  recoverOperation?(input: RecoverScheduledOperationInput): ScheduledOperationView;
  listTasks(subject?: ScheduleTaskSubject): readonly ScheduleConversationTaskView[];
  /** One task of this project by its id, or null when it is not here: a read of that one task, not of the list. */
  getTask(taskId: string): ScheduleConversationTaskView | null;
  /** Whether the Host can run a due task right now; a Host that cannot say leaves it out. */
  readiness?(): ScheduleTaskReadiness | Promise<ScheduleTaskReadiness>;
  createTask(input: ScheduleTaskFields): ScheduleConversationTaskView;
  updateTask(taskId: string, input: ScheduleTaskFields): ScheduleConversationTaskView;
  deleteTask(taskId: string): void;
  setTaskEnabled(taskId: string, enabled: boolean): ScheduleConversationTaskView;
  openTask(taskId: string): ScheduleConversationTaskView;
}

/** A one-off task's time, checked as a reminder's is: an instant with its time zone, not past, within a year. */
function oneOffAt(value: string | undefined, now: number): Date {
  const raw = value?.trim() ?? "";
  const at = Date.parse(raw);
  if (!raw || !Number.isFinite(at) || !/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) {
    throw missingTimeZone("task_invalid");
  }
  if (at <= now) throw scheduleErrors.task_invalid("One-time task is not in the future", { key: "schedule.error.reschedule-past" });
  if (at > now + 366 * 86_400_000) throw scheduleErrors.task_invalid("One-time task is more than a year away", { key: "schedule.error.reschedule-far" });
  return new Date(at);
}

/** Alarms in the scheduler's order (those on first, then by their next time), then by id. */
const jobKey = (job: Pick<ScheduleJobView, "enabled" | "next_due_at" | "job_id">) => [job.enabled ? "1" : "0", job.next_due_at, job.job_id];
const JOB_ORDER = [true, false, false];
const operationKey = (operation: Pick<ScheduledOperationView, "at" | "id">) => [operation.at, operation.id];
type StageRow = { readonly kind: "task"; readonly task: ScheduleConversationTaskView } | { readonly kind: "job"; readonly job: ScheduleJobView }
  | { readonly kind: "operation"; readonly operation: ScheduledOperationView };
const stageKey = (row: StageRow) => [row.kind, ...row.kind === "task" ? taskPageKey(row.task) : row.kind === "job" ? jobKey(row.job) : operationKey(row.operation)];

/** One page of the stage's rows (`ScheduleListPage`): its cursor names the kind and the sort key of the last row shown. */
function listPage(ports: ScheduleActionPorts, request: SchedulePageRequest): ScheduleListPage {
  const size = pageSize(request), cursor = cursorKey(request);
  const section = cursor ? ["task", "job", "operation"].indexOf(cursor[0]!) : 0, after = cursor?.slice(1) ?? null;
  if (section < 0 || (section === 0 && after && !/^[01]$/.test(after[0] ?? ""))) throw scheduleErrors.task_invalid("Invalid schedule list cursor", { key: "common.error.invalid" });
  // An operation's alarm is shown as the operation, not a second time as an alarm. Both are counted for the fold whatever the page.
  const operations = [...ports.listOperations?.() ?? []].sort((a, b) => compareKeys(operationKey(a), operationKey(b)));
  const operationJobs = new Set(operations.map(item => item.jobId));
  const jobs = ports.listJobs().filter(item => !operationJobs.has(item.job_id)).sort((a, b) => compareKeys(jobKey(a), jobKey(b), JOB_ORDER));
  const rows: StageRow[] = [], room = () => size + 1 - rows.length;
  if (section === 0) rows.push(...ports.pageTasks(after, room()).map(task => ({ kind: "task" as const, task })));
  if (section <= 1 && room() > 0) rows.push(...jobs.filter(item => section < 1 || compareKeys(jobKey(item), after!, JOB_ORDER) > 0)
    .slice(0, room()).map(item => ({ kind: "job" as const, job: item })));
  if (room() > 0) rows.push(...operations.filter(item => section < 2 || compareKeys(operationKey(item), after!) > 0)
    .slice(0, room()).map(item => ({ kind: "operation" as const, operation: item })));
  const page = finishPage(rows, size, stageKey);
  return { tasks: page.items.flatMap(row => row.kind === "task" ? [row.task] : []), jobs: page.items.flatMap(row => row.kind === "job" ? [row.job] : []),
    operations: page.items.flatMap(row => row.kind === "operation" ? [row.operation] : []), next_cursor: page.next_cursor, alarm_total: jobs.length + operations.length };
}

export type ScheduleActionWrite = <T>(caller: ActionExecutionContext, operation: () => T) => Promise<T>;
export function createScheduleActionHandlers(projectId: string, ports: ScheduleActionPorts, write?: ScheduleActionWrite): ActionHandlerBinding[] {
  const project = (caller: ActionCallContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Schedule request targets a different project", { text_key: "common.error.forbidden" });
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>) =>
    bindActionHandler(definition, async (input, caller) => {
      // The scheduler service's refusals leave Schedule as Schedule's own declared failures.
      try {
        project(caller);
        if (definition.operation !== "command") return await handle(input, caller);
        if (write) return await write(caller, () => handle(input, caller));
        await caller.beforeEffect();
        return await handle(input, caller);
      } catch (error) { throw scheduleFailure(error); }
    });
  // A change that leaves out how the task repeats keeps it as it is, like its subject: editing a one-off task's title on Schedule's
  // page (which sends only the title, instructions and time) does not turn it into a daily one.
  const editable = (input: ScheduleTaskInput, current?: ScheduleConversationTaskView): ScheduleTaskFields => {
    const common = { title: input.title, instructions: input.instructions, notify_important: input.notify_important !== false,
      ...(input.subject ? { subject: input.subject } : {}) };
    const repeat = input.repeat ?? (current?.repeat === "none" ? "none" : "daily");
    if (repeat === "daily") return { ...common, ...parseClockTime(input.time), repeat: "daily" };
    if (input.at === undefined && current?.repeat === "none" && current.run_at) {
      const kept = new Date(current.run_at);
      return { ...common, hour: kept.getHours(), minute: kept.getMinutes(), repeat: "none", run_at: current.run_at };
    }
    const at = oneOffAt(input.at, Date.now());
    return { ...common, hour: at.getHours(), minute: at.getMinutes(), repeat: "none", run_at: at.toISOString() };
  };
  return [
    // With a subject, the list is that object's tasks (a plugin showing its object's review); they are few, so they come whole.
    bind(scheduleActions.list, input => input.subject
      ? { jobs: [], tasks: [...ports.listTasks(input.subject)], operations: [], next_cursor: null, alarm_total: 0 }
      : listPage(ports, input)),
    bind(scheduleActions.reminders, input => {
      const size = pageSize(input), after = cursorKey(input);
      const reminders = ports.listJobs().filter(job => job.reminder).sort((a, b) => compareKeys(jobKey(a), jobKey(b), JOB_ORDER))
        .filter(job => !after || compareKeys(jobKey(job), after, JOB_ORDER) > 0).slice(0, size + 1);
      const page = finishPage(reminders, size, jobKey);
      return { reminders: page.items.map(job => ({ job_id: job.job_id, text: job.reminder!.text, plugin_id: job.reminder!.plugin_id, plugin_title: job.reminder!.plugin_title,
        next_due_at: job.next_due_at, enabled: job.enabled, skipped: job.reminder!.skipped })), next_cursor: page.next_cursor };
    }),
    bind(scheduleActions.readiness, () => {
      if (!ports.readiness) throw new ActionError("actions.unredeemed", "Schedule readiness check is unavailable", { text_key: "common.error.unavailable" });
      return ports.readiness();
    }),
    bind(scheduleActions.createTask, input => ({ task: ports.createTask(editable(input)) })),
    bind(scheduleActions.updateTask, input => {
      const current = ports.getTask(input.task_id);
      if (!current) throw scheduleErrors.task_not_found("Scheduled task not found", { key: "schedule.error.task-missing" });
      return { task: ports.updateTask(input.task_id, editable(input, current)) };
    }),
    bind(scheduleActions.deleteTask, input => { ports.deleteTask(input.task_id); return { deleted: true as const }; }),
    bind(scheduleActions.setTaskEnabled, input => ({ task: ports.setTaskEnabled(input.task_id, input.enabled) })),
    bind(scheduleActions.openTask, input => ({ task: ports.openTask(input.task_id) })),
    bind(scheduleActions.setJobEnabled, input => ({ job: ports.setEnabled(input.job_id, input.enabled) })),
    bind(scheduleActions.rescheduleReminder, input => {
      if (!ports.rescheduleReminder) throw new ActionError("actions.unredeemed", "Reminder rescheduling is unavailable", { text_key: "common.error.unavailable" });
      return { job: ports.rescheduleReminder(input) };
    }),
    bind(scheduleActions.deleteReminder, input => {
      if (!ports.deleteReminder) throw new ActionError("actions.unredeemed", "Reminder deletion is unavailable", { text_key: "common.error.unavailable" });
      return ports.deleteReminder(input);
    }),
    bind(scheduleActions.recoverOperation, input => {
      if (!ports.recoverOperation) throw new ActionError("actions.unredeemed", "Scheduled operation recovery is unavailable", { text_key: "common.error.unavailable" });
      return { operation: ports.recoverOperation(input) };
    }),
    ...createScheduleSearchHandlers(projectId, { tasks: () => ports.listTasks(), task: id => ports.getTask(id) }),
  ];
}

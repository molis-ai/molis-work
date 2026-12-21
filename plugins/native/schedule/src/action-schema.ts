import { createActionDefinition, objectSchema as object, OFFSET_TIMESTAMP_FORMAT, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { defineRunDecisionAction, defineRunsOverviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;

/** A page request as a read takes it. The stage passes its request parameters as text, so `page_size` may be a decimal string. */
export const pageFields = {
  cursor: { type: ["string", "null"] },
  page_size: { anyOf: [{ type: "integer", minimum: 1 }, { type: "string", pattern: "^[1-9][0-9]*$" }] },
} as const;
export const pageInput = object(pageFields, []);
export type SchedulePageRequest = InferActionInput<typeof pageInput>;

export const subject = object({ kind: { type: "string", minLength: 1, maxLength: 100 }, id: { type: "string", minLength: 1, maxLength: 400 } });
export const fields = { title: { type: "string", description: "Task title" }, instructions: { type: "string", description: "The person’s instructions for the agent to follow when the task runs." },
  time: { type: "string", maxLength: 16, description: "Local clock time in HH:MM. Required for daily tasks." },
  repeat: { enum: ["daily", "none"], description: "daily runs every day. none runs once at the specified timestamp and stops. Defaults to daily on creation. Omit it on update to keep the current recurrence. Omit at on an existing one-time task to keep its time." },
  at: { type: "string", maxLength: 64, description: `Use ${OFFSET_TIMESTAMP_FORMAT} with the offset for the target moment in the current time zone. Choose a future time within one year.` },
  subject: { ...subject, description: "An object to reference in the task, such as a risk. The reference does not grant read access." },
  notify_important: { type: "boolean", description: "Mark important results as unread. Defaults to true." } } as const;
export const taskInput = object(fields, ["title", "instructions"]);
export type ScheduleTaskInput = InferActionInput<typeof taskInput>;

export const reportSchema = { type: "object", properties: { important: { type: "boolean" }, why: { type: "string" } },
  required: ["important"], additionalProperties: false } as const;
export type ScheduleRoundReport = InferActionInput<typeof reportSchema>;

export const reminderInput = object({ at: { type: "string", format: "date-time" }, text: { type: "string", minLength: 1 }, repeat: { enum: ["none", "daily", "weekly"] } }, ["at", "text"]);
export type ReminderInput = InferActionInput<typeof reminderInput>;
export const cancelReminderInput = object({ reminderId: { type: "string", minLength: 1, maxLength: 100 } });
export type CancelReminderInput = InferActionInput<typeof cancelReminderInput>;
/** A new time for a skipped one-time reminder: an instant with its time zone, not past, within a year. */
export const rescheduleReminderInput = object({ job_id: id, at: { type: "string", maxLength: 64 } });
export type RescheduleScheduleReminderInput = InferActionInput<typeof rescheduleReminderInput>;
export const deleteReminderInput = object({ job_id: id });
export type DeleteReminderInput = InferActionInput<typeof deleteReminderInput>;

export const operationInput = object({ operation: { type: "string", minLength: 1, maxLength: 120 }, at: { type: "string", format: "date-time" },
  repeat: { type: "string", enum: ["none", "daily", "weekly"] }, input: { type: "object" }, inbox: { type: "boolean" } }, ["operation", "at"]);
export type ScheduledOperationInput = InferActionInput<typeof operationInput>;
export const cancelOperationInput = object({ scheduleId: { type: "string", minLength: 1, maxLength: 100 } });
export type CancelOperationInput = InferActionInput<typeof cancelOperationInput>;
export const recoverOperationInput = object({ operation_id: id, decision: { enum: ["retry", "skip"] },
  /** For retry and skip: the due time of the unknown run the person reviewed, when the caller saw one. It names what the decision is about, not a
   * version; left out, the decision is about the run waiting for review now. */
  occurrence_due_at: text }, ["operation_id", "decision"]);
export type RecoverScheduledOperationInput = InferActionInput<typeof recoverOperationInput>;

export const SCHEDULE_TASK_WAKEUP_CAPABILITY = "schedule.task.wakeup";
export const SCHEDULE_REMINDER_WAKEUP = "schedule.reminder.wakeup";
export const SCHEDULE_OPERATION_WAKEUP = "schedule.operation.wakeup";
export const SCHEDULE_RECONCILE_JOB = "schedule-reconcile";
export const scheduleRoundReport = createActionDefinition<InferActionInput<typeof reportSchema>, ScheduleRoundReport>("schedule.round.report", "local_write", {
  title: "报告本轮重要性", description: "Record whether this scheduled result needs attention and why.", audiences: ["agent"], plugin: false,
  permissions: ["storage:private"], subject_kinds: [], invalidates: [], input_schema: reportSchema, output_schema: reportSchema,
});
const wakeInput = { type: "object", properties: {
  job_id: id, plugin_id: id, capability_id: id, object_ref: id, due_at: id,
}, required: ["job_id", "plugin_id", "capability_id", "object_ref", "due_at"] } as const;
/** What a wakeup that succeeded changes: the Host tells these once the scheduler accepted its receipt (a failed one tells them itself, plugin.ts). */
const wake = (capability_id: string, title: string, description: string, permissions: readonly string[], invalidates: readonly InvalidateTopic[], execution?: { timeout_ms: number }) =>
  createActionDefinition<InferActionInput<typeof wakeInput>, ScheduleWakeupReply>(capability_id, "local_write", { title, description, audiences: ["plugin"],
    scheduling: "concurrent", invalidates, permissions: ["storage:private", "schedule:read", "schedule:write", ...permissions], subject_kinds: [],
    ...(execution ? { execution } : {}), input_schema: wakeInput,
    output_schema: { type: "object", properties: { status: { enum: ["ok", "failed", "plugin_unavailable"] }, detail: { type: "string" } } },
  });
export const scheduleWakeupActions = {
  // Decision 88 D8: scheduled task Agent wakeups have no fixed 660s wall-clock kill; live streams are guarded by `modelIdleMinutes` and caller/C-09 signals.
  task: wake(SCHEDULE_TASK_WAKEUP_CAPABILITY, "运行定时对话任务", "Run this project’s scheduled conversation task when due.", ["agent:run"], ["self", "search", "overview"]),
  reminder: wake(SCHEDULE_REMINDER_WAKEUP, "投递到期提醒", "Deliver a due reminder to Inbox.", ["plugins:read", "notifications:write"], ["self", "overview"], { timeout_ms: 660_000 }),
  operation: wake(SCHEDULE_OPERATION_WAKEUP, "执行到期插件操作", "Run a plugin’s scheduled operation when due.", ["plugins:read", "actions:invoke", "notifications:write"], ["self", "overview"], { timeout_ms: 660_000 }),
};
const decide = defineRunDecisionAction("schedule.runs.decide", "处理错过的定时任务", ["schedule:read", "schedule:write"], "project");

export const scheduleRunsActions = {
  directoryList: defineDirectoryListAction("schedule.directory.list", ["schedule:read"]),
  overview: defineRunsOverviewAction("schedule.runs.overview", "定时任务的运行概况", ["schedule:read"], "project"),
  // Running or skipping a missed run sets its task or alarm again, or ends a one-time one.
  decide: { ...decide, action: { ...decide.action, invalidates: ["self", "search", "overview"] as const } },
};

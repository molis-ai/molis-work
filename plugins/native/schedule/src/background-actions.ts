import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { defineRunDecisionAction, defineRunsOverviewAction, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ScheduleWakeupInput, ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";

export const SCHEDULE_TASK_WAKEUP_CAPABILITY = "schedule.task.wakeup";
export const SCHEDULE_REMINDER_WAKEUP = "schedule.reminder.wakeup";
export const SCHEDULE_OPERATION_WAKEUP = "schedule.operation.wakeup";
export const SCHEDULE_RECONCILE_JOB = "schedule-reconcile";
const text = { type: "string", minLength: 1 };
/** What a wakeup that succeeded changes: the Host tells these once the scheduler accepted its receipt (a failed one tells them itself, plugin.ts). */
const wake = (capability_id: string, version: number, title: string, permissions: readonly string[], invalidates: readonly InvalidateTopic[]): ActionDefinition<ScheduleWakeupInput, ScheduleWakeupReply> => createActionDefinition<ScheduleWakeupInput, ScheduleWakeupReply>(capability_id, "local_write", { title, description: title, audiences: ["plugin"],
    ...(capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY && { task_authority: { subject: "scheduled_task", mode: "run", id: "object_ref" } }),
    scheduling: "concurrent", invalidates, permissions: ["storage:private", "schedule:read", "schedule:write", ...permissions], subject_kinds: [],
    execution: { timeout_ms: 660_000 }, input_schema: { type: "object", properties: {
      job_id: text, plugin_id: text, capability_id: text, object_ref: text, due_at: text,
    }, required: ["job_id", "plugin_id", "capability_id", "object_ref", "due_at"] },
    output_schema: { type: "object", properties: { status: { enum: ["ok", "failed", "plugin_unavailable"] }, detail: { type: "string" } } },
  }, version);
export const scheduleWakeupActions = {
  task: wake(SCHEDULE_TASK_WAKEUP_CAPABILITY, 1, "运行每日对话任务", ["agent:run"], ["self", "search", "overview"]),
  reminder: wake(SCHEDULE_REMINDER_WAKEUP, 1, "投递到期提醒", ["plugins:read", "notifications:write"], ["self", "overview"]),
  operation: wake(SCHEDULE_OPERATION_WAKEUP, 1, "执行到期插件操作", ["plugins:read", "actions:invoke", "notifications:write"], ["self", "overview"]),
};
const decide = defineRunDecisionAction("schedule.runs.decide", 1, "处理错过的定时任务", ["schedule:read", "schedule:write"], "project");

export const scheduleRunsActions = {
  overview: defineRunsOverviewAction("schedule.runs.overview", 1, "定时任务的运行概况", ["schedule:read"], "project"),
  // Running or skipping a missed run sets its task or alarm again, or ends a one-time one.
  decide: { ...decide, action: { ...decide.action, invalidates: ["self", "search", "overview"] as const } },
};

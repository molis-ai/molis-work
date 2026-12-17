import { reportSchema, type ScheduleRoundReport } from "./action-schema.js";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { defineRunDecisionAction, defineRunsOverviewAction, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";

export const SCHEDULE_TASK_WAKEUP_CAPABILITY = "schedule.task.wakeup";
export const SCHEDULE_REMINDER_WAKEUP = "schedule.reminder.wakeup";
export const SCHEDULE_OPERATION_WAKEUP = "schedule.operation.wakeup";
export const SCHEDULE_RECONCILE_JOB = "schedule-reconcile";
export const scheduleRoundReport = createActionDefinition<InferActionInput<typeof reportSchema>, ScheduleRoundReport>("schedule.round.report", "local_write", {
  title: "报告本轮重要性", description: "Record whether this scheduled result needs attention and why.", audiences: ["agent"], plugin: false,
  permissions: ["storage:private"], subject_kinds: [], invalidates: [], input_schema: reportSchema, output_schema: reportSchema,
});
const text = { type: "string", minLength: 1 } as const;
const wakeInput = { type: "object", properties: {
  job_id: text, plugin_id: text, capability_id: text, object_ref: text, due_at: text,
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

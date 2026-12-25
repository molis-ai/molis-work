import { objectSchema as object, OFFSET_TIMESTAMP_FORMAT, recurrenceTimingSchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { defineRunDecisionAction, defineRunsOverviewAction } from "@molis-ai/molis-work-contracts/platform/actions";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const listInput = object({ subject: object({ kind: { type: "string", minLength: 1, maxLength: 100 }, id: { type: "string", minLength: 1, maxLength: 400 } }), ...pageFields }, []);
export type ScheduleListRequest = InferActionInput<typeof listInput>;

/** When something runs: once `at` a moment, or by the platform's repeat rule. */
export const timing = {
  at: { type: "string", format: "date-time", title: "When", title_text: { key: "schedule.detail.when" }, description: `Run once at this future time. Use ${OFFSET_TIMESTAMP_FORMAT} with the offset for that moment.` },
  repeat: { ...recurrenceTimingSchema, title: "Repeats", title_text: { key: "schedule.form.repeat" }, description: "Run repeatedly by this rule. time_zone null follows the clock of the computer it runs on." },
} as const;
const subject = { ...listInput.properties.subject, description: "An object the task is about, such as a risk. The reference does not grant read access." } as const;
export const taskFields = {
  title: { type: "string", minLength: 1, pattern: "\\S", description: "What the person calls it." },
  instructions: { type: "string", minLength: 1, pattern: "\\S", title: "What to do then", title_text: { key: "schedule.form.instructions" }, description: "What the person wants done, in their own words. The Assistant gets it unchanged." },
  ...timing, subject,
} as const;
export const createTaskInput = object(taskFields, ["title", "instructions"]);
export type CreateTaskInput = InferActionInput<typeof createTaskInput>;
export const updateTaskInput = object({ task_id: id, ...taskFields }, ["task_id"]);
export type UpdateTaskInput = InferActionInput<typeof updateTaskInput>;

export const operationInput = object({ operation: { type: "string", minLength: 1, maxLength: 120, description: "The calling plugin's own action, by its local name." }, ...timing,
  input: { type: "object", description: "The action's input, checked now and given again each time." }, notify_done: { type: "boolean", description: "Also notify the person of a successful result. They are always notified of a failed one." } }, ["operation"]);
export type ScheduledOperationInput = InferActionInput<typeof operationInput>;
export const cancelOperationInput = object({ scheduleId: { type: "string", minLength: 1, maxLength: 100 } });
export type CancelOperationInput = InferActionInput<typeof cancelOperationInput>;
export const recoverOperationInput = object({ operation_id: id, decision: { enum: ["retry", "skip"] },
  /** The due time of the unknown run the person reviewed: what the decision is about. Left out, it is about the one waiting now. */
  due_at: text }, ["operation_id", "decision"]);
export type RecoverScheduledOperationInput = InferActionInput<typeof recoverOperationInput>;

export const wakeInput = object({ entry_key: text, due_at: text });

/** Put right what a stop left behind, once each time the plugin starts. */
export const SCHEDULE_RECONCILE_JOB = "schedule-reconcile";

const decide = defineRunDecisionAction("schedule.runs.decide", "处理错过的定时任务", ["schedule:read", "schedule:write"], "project");
export const scheduleRunsActions = {
  directoryList: defineDirectoryListAction("schedule.directory.list", ["schedule:read"]),
  overview: defineRunsOverviewAction("schedule.runs.overview", "定时任务的运行概况", ["schedule:read"], "project"),
  decide: { ...decide, action: { ...decide.action, invalidates: [] as const } },
};

import { ActionError, defineErrorCodes, defineRunDecisionAction, defineRunsOverviewAction, RUN_MISSED_GRACE_MS, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { isTimeZone, nextRecurrenceTimes, objectSchema as object, OFFSET_TIMESTAMP_FORMAT, recurrenceProblem, recurrenceTimingSchema, type InferActionInput, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";

// The browser page and the manifest share this identity.
export const SCHEDULE_PLUGIN_ID = "4bf2ba62-9fbf-4992-afb8-a439d8224336";

/** Schedule's own error codes, every one `schedule.<reason>`; the kind is the sort of failure and the Host's edge turns it into the status. */
export const scheduleErrors = defineErrorCodes("schedule", {
  /** The title, the words, the time or the repeat rule cannot be used, or the request does not suit what it is about. */
  invalid: "invalid",
  not_found: "not_found",
  /** The plugin that owns a timed operation is not running, or no longer has it. */
  plugin_unavailable: "unavailable",
});

export type ScheduleReader = Pick<PluginDatabaseReader, "get" | "all">;
export type ScheduleWriter = Pick<PluginDatabaseTransaction, "get" | "all" | "run">;
export type Row = PluginSqlRow;

/** When a task or operation runs: exactly one of the two is set. */
export interface ScheduleTiming { readonly run_at: string | null; readonly repeat: RecurrenceTiming | null }

/** The timing a call names, checked. Null when it names none (a change that leaves the time as it is). */
export function timingOf(input: { readonly at?: string; readonly repeat?: RecurrenceTiming }, now: number): ScheduleTiming | null {
  if (input.at === undefined && input.repeat === undefined) return null;
  if (input.at !== undefined && input.repeat !== undefined) throw scheduleErrors.invalid("Give either at or repeat, not both", { key: "schedule.error.timing-both" });
  if (input.repeat !== undefined) {
    const { repeat } = input;
    if (recurrenceProblem(repeat.rule, repeat.start) || (repeat.time_zone !== null && !isTimeZone(repeat.time_zone))) throw scheduleErrors.invalid("Repeat rule cannot be used", { key: "schedule.error.repeat-invalid" });
    if (!nextRecurrenceTimes(repeat, now).length) throw scheduleErrors.invalid("Repeat rule has no time ahead", { key: "schedule.error.repeat-over" });
    return { run_at: null, repeat };
  }
  const at = Date.parse(input.at!);
  if (!Number.isFinite(at) || !/(?:Z|[+-]\d{2}:?\d{2})$/u.test(input.at!.trim())) throw scheduleErrors.invalid("Expected a timestamp with a time zone", { key: "schedule.error.time-zone", args: { example: OFFSET_TIMESTAMP_FORMAT } });
  if (at <= now) throw scheduleErrors.invalid("The time has passed", { key: "schedule.error.time-past" });
  return { run_at: new Date(at).toISOString(), repeat: null };
}

/** Its next time, or null when it has none: a single time that has passed, or a rule that ended. A time still within the grace is still to come. */
export function nextAt(timing: ScheduleTiming, now: number): string | null {
  if (timing.repeat) return nextRecurrenceTimes(timing.repeat, now)[0]?.at ?? null;
  return Date.parse(timing.run_at!) > now - RUN_MISSED_GRACE_MS ? timing.run_at : null;
}

export const decodeTiming = (row: Row): ScheduleTiming =>
  ({ run_at: row.run_at === null ? null : String(row.run_at), repeat: row.repeat === null ? null : JSON.parse(String(row.repeat)) as RecurrenceTiming });

export function assertProject(caller: Pick<ActionCallContext, "project_id">, projectId: string): void {
  if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Schedule request targets a different project", { text_key: "common.error.forbidden" });
}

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

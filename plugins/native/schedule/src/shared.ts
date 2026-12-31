import { ActionError, runIsMissed, defineErrorCodes, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { OFFSET_TIMESTAMP_FORMAT, isCalendarDate, isTimeZone, nextRecurrenceTimes, nullableSchema as nullable, objectSchema as object, recurrenceProblem, recurrenceTimingSchema, type InferActionInput, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";

// The browser page and the manifest share this identity.
export const SCHEDULE_PLUGIN_ID = "4bf2ba62-9fbf-4992-afb8-a439d8224336";

/** Schedule's own error codes, every one `schedule.<reason>`; the kind is the sort of failure and the Host's edge turns it into the status. */
export const scheduleErrors = defineErrorCodes("schedule", {
  /** The title, the words, the time or the repeat rule cannot be used, or the request does not suit what it is about. */
  invalid: "invalid",
  not_found: "not_found",
  /** The task changed since the change that is to be taken back. */
  conflict: "conflict",
});

export const reviewFirst = () => scheduleErrors.invalid("The person must review the unfinished task first", { key: "schedule.setup.review" });

export type ScheduleReader = Pick<PluginDatabaseReader, "get" | "all">;
export type ScheduleWriter = Pick<PluginDatabaseTransaction, "get" | "all" | "run">;
export type Row = PluginSqlRow;

/** When a task runs: exactly one of the two is set. */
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
  if (!isCalendarDate(input.at!.slice(0, 10))) throw scheduleErrors.invalid("Invalid calendar date", { key: "schedule.error.date-invalid" });
  if (at <= now) throw scheduleErrors.invalid("The time has passed", { key: "schedule.error.time-past" });
  return { run_at: new Date(at).toISOString(), repeat: null };
}

/** Its next time, or null when it has none: a single time that has passed, or a rule that ended. A time still within the grace is still to come. */
export function nextAt(timing: ScheduleTiming, now: number): string | null {
  if (timing.repeat) return nextRecurrenceTimes(timing.repeat, now)[0]?.at ?? null;
  return timing.run_at && !runIsMissed(timing.run_at, now) ? timing.run_at : null;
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
/** Who makes the changes a task needs. The Assistant keeps the choice (`assistant.scheduled.arrange`); nothing of it is stored here. */
export const handTo = object({ plugin_id: { ...id, description: "As schedule.takers.list gives it." }, folder: { ...id, description: "The workspace_id of one of its folders, needed when it has several." } }, ["plugin_id"]);
export type ScheduleHand = InferActionInput<typeof handTo>;
export const taskFields = {
  title: { type: "string", minLength: 1, pattern: "\\S", description: "What the person calls it." },
  instructions: { type: "string", minLength: 1, pattern: "\\S", title: "What to do then", title_text: { key: "schedule.form.instructions" }, description: "What the person wants done, in their own words. The Assistant gets it unchanged." },
  ...timing, subject,
  hand_to: { ...nullable(handTo), title: "Who makes the changes", title_text: { key: "schedule.form.hand-to" }, description: "The plugin that makes the changes, when the person wants something changed at that time and not only looked up. Without it, or with null, the time only reads. The first time, the person is asked whether the Assistant's work may go there for good; until they let it, the time only reads." },
} as const;
export const createTaskInput = object({
  ...taskFields, request_id: { ...id, description: "Reuse this ID only to retry the same task creation. Use a new ID for a separate task." },
}, ["title", "instructions"]);
export type CreateTaskInput = InferActionInput<typeof createTaskInput>;
/** The choice lives with the Assistant and can change without the task revision moving. */
export const reviewedTask = {
  reviewed_at: { ...id, description: "The updated_at the person reviewed." },
  reviewed_hand: { ...nullable(handTo), description: "The plugin and folder they reviewed, or null for read only." },
} as const;
const reviewed = object({ title: text, instructions: text, enabled: { type: "boolean" }, at: text, repeat: recurrenceTimingSchema }, []);
export const updateTaskInput = object({ task_id: id, ...taskFields, ...reviewedTask, reviewed }, ["task_id"]);
export type UpdateTaskInput = InferActionInput<typeof updateTaskInput>;

export const wakeInput = object({ entry_key: text, due_at: text });

/** Put right what a stop left behind, once each time the plugin starts. */
export const SCHEDULE_RECONCILE_JOB = "schedule-reconcile";

export const scheduleDirectoryAction = defineDirectoryListAction("schedule.directory.list", ["schedule:read"]);

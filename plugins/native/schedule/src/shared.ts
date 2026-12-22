import { ActionError, defineErrorCodes, RUN_MISSED_GRACE_MS, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTimeZone, nextRecurrenceTimes, OFFSET_TIMESTAMP_FORMAT, recurrenceProblem, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";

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

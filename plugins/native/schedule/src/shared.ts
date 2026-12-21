import { OFFSET_TIMESTAMP_FORMAT } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, defineErrorCodes, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishCursorPage } from "@molis-ai/molis-work-plugin-sdk";
import { schedulerErrors } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { SchedulePageRequest } from "./action-schema.js";

// The browser page and the manifest share this identity.
export const SCHEDULE_PLUGIN_ID = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
export const DAY_MS = 86_400_000;

/**
 * Schedule's own error codes, every one `schedule.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (plugin SDK `actionHttpStatus`), so Schedule keeps no status table of its own. Every status is the one Schedule's route answered for the
 * code's old name: a task or an alarm that is not there 404, a request that cannot be done 400.
 */
export const scheduleErrors = defineErrorCodes("schedule", {
  /** The conversation task's title, instructions or time cannot be used, or the request does not suit the task. */
  task_invalid: "invalid",
  task_not_found: "not_found",
  /** The request about an alarm, reminder or timed operation cannot be done as asked (a time that passed or an unavailable plugin). */
  job_invalid: "invalid",
  job_not_found: "not_found",
});

/**
 * The scheduler service's refusals reach a caller of Schedule's actions as Schedule's own declared failures, with the same message: the job it
 * has no record of is not found, every other refusal (an interval that is too short, a path it refuses, no handler) is a request that cannot be done.
 */
export function isScheduleJobNotFound(error: unknown): boolean {
  if (!(error instanceof ActionError)) return false;
  return error.code === "scheduler.job_not_found" || error.code === "schedule.job_not_found";
}

export function scheduleFailure(error: unknown): unknown {
  if (!(error instanceof ActionError) || !error.code.startsWith("scheduler.")
    || !Object.hasOwn(schedulerErrors, error.code.slice("scheduler.".length))) return error;
  return error.code === "scheduler.job_not_found"
    ? scheduleErrors.job_not_found(error.message, { key: "schedule.error.task-missing" })
    : scheduleErrors.job_invalid(error.message, { key: "common.error.invalid" });
}

export function missingTimeZone(kind: "task_invalid" | "job_invalid"): ActionError {
  const example = OFFSET_TIMESTAMP_FORMAT;
  return scheduleErrors[kind]("Expected a timestamp with a time zone", { key: "schedule.error.time-zone", args: { example } });
}

export function assertProjectScope(caller: ActionCallContext, projectId: string, message: string): void {
  if (caller.project_id !== projectId) {
    throw new ActionError("actions.scope_mismatch", message, { text_key: "common.error.forbidden" });
  }
}

export function cancelJobIgnoringMissing(
  schedule: { cancel(jobId: string, owner?: string): { cancelled: boolean } },
  jobId: string,
  owner?: string,
): void {
  try { schedule.cancel(jobId, owner); }
  catch (error) { if (!isScheduleJobNotFound(error)) throw error; }
}

/** Truncates text to at most `max` UTF-16 code units on whole Unicode code points, appending "…" when cut. */
export function truncateUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = "";
  for (const character of text) {
    if (cut.length + character.length > max - 1) break;
    cut += character;
  }
  return cut + "…";
}

/** Validates an ISO timestamp carrying an explicit time zone, within the allowed future window. */
export function parseDueAt(
  value: string | undefined,
  now: number,
  kind: "task_invalid" | "job_invalid",
  label: string,
  allowGraceMs = 60_000,
): Date {
  const raw = value?.trim() ?? "";
  const at = Date.parse(raw);
  if (!raw || !Number.isFinite(at) || !/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) {
    throw missingTimeZone(kind);
  }
  if (allowGraceMs === 0 ? at <= now : at < now - allowGraceMs) {
    throw scheduleErrors[kind](`${label} is past due`, { key: "schedule.error.reschedule-past" });
  }
  if (at > now + 366 * DAY_MS) {
    throw scheduleErrors[kind](`${label} is more than a year away`, { key: "schedule.error.reschedule-far" });
  }
  return new Date(at);
}

export function assertClockTime(hour: number, minute: number): void {
  assertClockField(hour, 0, 23, "hour");
  assertClockField(minute, 0, 59, "minute");
}

export function nextDailyLocalDue(hour: number, minute: number, from = new Date()): Date {
  assertClockTime(hour, minute);
  const next = new Date(from.getTime());
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setDate(from.getDate() + 1);
    // The clock may have skipped today's requested hour. Use the requested time again tomorrow.
    next.setHours(hour, minute, 0, 0);
  }
  return next;
}

export function parseClockTime(value: unknown): { hour: number; minute: number } {
  const raw = typeof value === "string" ? value.trim() : "";
  const matched = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(raw);
  if (!matched) throw scheduleErrors.task_invalid("Invalid daily clock time", { key: "schedule.error.daily-time" });
  return { hour: Number(matched[1]), minute: Number(matched[2]) };
}

export function formatClockTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function assertClockField(value: number, min: number, max: number, label: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw scheduleErrors.task_invalid(`Invalid daily task ${label}`, { key: "schedule.error.daily-time" });
  }
}

/** Fifty rows is Schedule's default page, not a limit on what a project may hold. */
export const SCHEDULE_PAGE_SIZE = 50;

const invalidPage = () => scheduleErrors.task_invalid("Invalid schedule page size or cursor", { key: "common.error.invalid" });

export function pageSize(request: SchedulePageRequest): number {
  const size = request.page_size === undefined ? SCHEDULE_PAGE_SIZE : Number(request.page_size);
  if (!Number.isSafeInteger(size) || size < 1) throw invalidPage();
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

/** The sort key of the last row a page showed, or null for the first page. */
export function cursorKey(request: SchedulePageRequest): string[] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length > 0 && key.every(part => typeof part === "string")) return key;
  } catch { /* A malformed cursor is the caller's to fix. */ }
  throw invalidPage();
}

/** `rows` holds up to one row past the page: it says whether another page follows. */
export function finishPage<T>(rows: readonly T[], size: number, key: (row: T) => readonly string[]): Page<T> {
  return finishCursorPage(rows, size, last => JSON.stringify(key(last)));
}

/** Compares two sort keys part by part; `descending` marks the parts sorted from high to low. */
export function compareKeys(a: readonly string[], b: readonly string[], descending: readonly boolean[] = []): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index] ?? "", right = b[index] ?? "";
    if (left !== right) return (left < right ? -1 : 1) * (descending[index] ? -1 : 1);
  }
  return 0;
}

/**
 * What a scheduled operation or one of its runs says about itself, as a code the page puts into words in the reader's language
 * (`schedule.operation.note.<code>`); `result` is the operation's own answer (another plugin's text, kept as it came), never Schedule's words.
 * `result` alone: the run's answer. A stored record carries no sentence of Schedule's own (plugins-10).
 */
export const SCHEDULED_OPERATION_NOTES = ["result", "interrupted", "result_unknown", "unknown_remaining", "skipped_done", "missed_skipped",
  "retry_chosen", "skip_chosen"] as const;
export type ScheduledOperationNoteCode = (typeof SCHEDULED_OPERATION_NOTES)[number];
export interface ScheduledOperationNote { code: ScheduledOperationNoteCode; result?: string }

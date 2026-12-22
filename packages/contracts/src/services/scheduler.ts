import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import type { RecurrenceTiming } from "../platform/recurrence.js";

/** Shortest interval the product clock accepts. Tests and owners share this floor. */
export const MIN_SCHEDULE_INTERVAL_MS = 5_000;

export const SCHEDULE_LEASE_MS = 30_000;

export type ScheduleRecurrence =
  | { kind: "once" }
  | { kind: "interval"; interval_ms: number };

export type ScheduleWakeupStatus = "ok" | "failed" | "plugin_unavailable";

export interface ScheduleWakeupRecord {
  wakeup_id: string;
  job_id: string;
  due_at: string;
  started_at: string;
  finished_at: string;
  status: ScheduleWakeupStatus;
  detail: string | null;
}

export interface ScheduleJobRecord {
  job_id: string;
  plugin_id: string;
  capability_id: string;
  object_ref: string;
  title: string;
  recurrence: ScheduleRecurrence;
  next_due_at: string;
  enabled: boolean;
  last_wakeup: ScheduleWakeupRecord | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleRegisterInput {
  plugin_id: string;
  capability_id: string;
  object_ref: string;
  title: string;
  due_at: string;
  recurrence?: ScheduleRecurrence;
}

export interface ScheduleTickResult {
  invoked: number;
  failed: number;
  skipped: number;
}

export interface ScheduleWakeupInput {
  job_id: string;
  plugin_id: string;
  capability_id: string;
  object_ref: string;
  due_at: string;
}

/** The owner can report a known failure without throwing away its committed domain receipt. */
export interface ScheduleWakeupReply {
  detail?: string;
  status?: ScheduleWakeupStatus;
  /** An empty wakeup changed no view; by default, a successful command asks the Host to refresh. */
  view_changed?: false;
}

/** Trusted execution controls supplied by Scheduler; never persisted as task input. */
export interface ScheduleWakeupControl {
  readonly signal: AbortSignal;
  beforeEffect(): void;
}

/** Scheduler's existing input refusals; Schedule translates them at its own action boundary. */
export const schedulerErrors = /* @__PURE__ */ defineErrorCodes("scheduler", {
  job_invalid: "invalid",
  job_not_found: "not_found",
});

/**
 * The due registry (`horizontal/scheduler`, specs/unified-partition-plugins §4.1, batch 106): whose entry it is, as the Host stamps it from
 * the trusted context. The plugin names only its entry's key and time.
 */
export interface DueEntryOwner {
  readonly install_id: string;
  readonly plugin_id: string;
  readonly partition_id: string;
}
/** `plugin`: the plugin registered it; `overview`: the overview index read it from the plugin's overview table (a reminder time). */
export type DueEntrySource = "plugin" | "overview";
export interface DueEntryRecord extends DueEntryOwner {
  readonly entry_key: string;
  /** For a repeating entry, its next time. */
  readonly due_at: string;
  readonly source: DueEntrySource;
  /** The rule of an entry that repeats. */
  readonly repeat?: RecurrenceTiming;
}
/** A time reached past the missed grace (`RUN_MISSED_GRACE_MS`): kept, never run. */
export interface DueExpiredRecord extends DueEntryRecord {
  readonly expired_at: string;
}

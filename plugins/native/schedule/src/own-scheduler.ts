import { randomUUID } from "node:crypto";
import type { PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  MIN_SCHEDULE_INTERVAL_MS,
  type ScheduleJobRecord,
  type ScheduleRecurrence,
  type ScheduleRegisterInput,
  type ScheduleWakeupReply,
} from "@molis-ai/molis-work-contracts/services/scheduler";
import { scheduleWakeupActions } from "./background-actions.js";
import { scheduleErrors } from "./error.js";
import { SCHEDULE_PLUGIN_ID } from "./manifest.js";
import type { ScheduleTaskDatabase } from "./tasks.js";
import type { ScheduleJobPort } from "./wakeup.js";

export type OwnScheduleJobRecord = ScheduleJobRecord;

export type ScheduleDueChange =
  | { readonly kind: "register"; readonly jobId: string; readonly dueAt: string }
  | { readonly kind: "cancel"; readonly jobId: string };

interface JobRow {
  job_id: string;
  plugin_id: string;
  capability_id: string;
  object_ref: string;
  title: string;
  recurrence_kind: "once" | "interval";
  interval_ms: number | null;
  last_wakeup_json: string | null;
  next_due_at: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

const DECLARED_WAKEUPS = new Set(Object.values(scheduleWakeupActions).map(item => item.capability_id));

function normalizeIdentity(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || !/^[a-z0-9][a-z0-9._-]*$/i.test(trimmed)) {
    throw scheduleErrors.job_invalid(`Invalid ${label}`, { key: "common.error.invalid" });
  }
  return trimmed;
}

function normalizeTitle(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw scheduleErrors.job_invalid("Missing job title", { key: "schedule.error.title-missing" });
  return trimmed;
}

function normalizeDueAt(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw scheduleErrors.job_invalid("Invalid job due time", { key: "schedule.error.time-invalid" });
  return new Date(time).toISOString();
}

function normalizeRecurrence(value: ScheduleRecurrence | undefined): ScheduleRecurrence {
  if (!value || value.kind === "once") return { kind: "once" };
  if (value.kind !== "interval" || !Number.isInteger(value.interval_ms)) {
    throw scheduleErrors.job_invalid("Invalid job recurrence", { key: "schedule.error.repeat-unknown" });
  }
  if (value.interval_ms < MIN_SCHEDULE_INTERVAL_MS) {
    throw scheduleErrors.job_invalid("Job interval is below the minimum", { key: "schedule.error.interval-too-short", args: { seconds: MIN_SCHEDULE_INTERVAL_MS / 1000 } });
  }
  return { kind: "interval", interval_ms: value.interval_ms };
}

function normalizeObjectRef(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || /[\0\n\r]/.test(trimmed)) {
    throw scheduleErrors.job_invalid("Invalid job object reference", { key: "common.error.invalid" });
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~") || trimmed.includes("..") || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw scheduleErrors.job_invalid("Job object reference cannot be a file path", { key: "common.error.invalid" });
  }
  return trimmed;
}

function toRecord(row: JobRow): OwnScheduleJobRecord {
  return {
    job_id: row.job_id,
    plugin_id: row.plugin_id,
    capability_id: row.capability_id,
    object_ref: row.object_ref,
    title: row.title,
    recurrence: row.recurrence_kind === "interval" && row.interval_ms !== null
      ? { kind: "interval", interval_ms: Number(row.interval_ms) }
      : { kind: "once" },
    next_due_at: row.next_due_at,
    enabled: Boolean(row.enabled),
    last_wakeup: row.last_wakeup_json ? JSON.parse(row.last_wakeup_json) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function nextDueAfter(row: JobRow, at: Date): string {
  if (row.recurrence_kind !== "interval" || !row.interval_ms) return row.next_due_at;
  const interval = Number(row.interval_ms);
  const base = Date.parse(row.next_due_at);
  const nowMs = at.getTime();
  if (!Number.isFinite(base)) return new Date(nowMs + interval).toISOString();
  const steps = base <= nowMs ? Math.floor((nowMs - base) / interval) + 1 : 1;
  return new Date(base + steps * interval).toISOString();
}

export interface OwnScheduleJobs extends ScheduleJobPort {
  list(): OwnScheduleJobRecord[];
  get(jobId: string): OwnScheduleJobRecord | null;
  isExecuting(jobId: string): boolean;
  setEnabled(jobId: string, enabled: boolean): OwnScheduleJobRecord;
  cancel(jobId: string): { cancelled: boolean };
  register(input: ScheduleRegisterInput, options?: { preserveRunning?: boolean }): OwnScheduleJobRecord;
  /** Advances a repeating job past `at` or disables a one-shot job when its due time matches `expectedDueAt`. */
  advanceAfterWake(jobId: string, expectedDueAt: string, at: Date, wake?: ScheduleWakeupReply & { started_at: string }): OwnScheduleJobRecord | null;
  /** Marks a job as actively running in memory so concurrent ticks or forged callers cannot interfere. */
  beginExecution(jobId: string, parentSignal?: AbortSignal): { readonly signal: AbortSignal; finish(): void } | null;
  /** Aborts every in-flight wakeup execution in this instance. */
  abortAll(reason?: unknown): void;
}

/**
 * Schedule's own job store inside its partition WAL DB (113-4, s-own-library-decisions-1206 #1).
 * Owns `schedule_jobs` metadata, recurrence, `next_due_at` and `enabled`, plus in-memory
 * execution tracking for active `onDue` runs. Mutations report due changes to the caller so `services.due`
 * is synchronized post-commit.
 */
export function createOwnScheduleJobs(
  db: ScheduleTaskDatabase,
  options: {
    now?: () => Date;
    onDueChange?: (change: ScheduleDueChange) => void;
    afterCommit?: (effect: () => void) => void;
    /** Custom wakeup capability check for isolated unit fixtures (defaults to Schedule's own declared wakeups). */
    hasCapability?: (capabilityId: string) => boolean;
  } = {},
): OwnScheduleJobs {
  const now = options.now ?? (() => new Date());
  const executing = new Map<string, AbortController>();
  const afterCommit = (effect: () => void) => (options.afterCommit ? options.afterCommit(effect) : effect());

  const readRow = (jobId: string): JobRow | undefined =>
    db.prepare("SELECT * FROM schedule_jobs WHERE job_id = ?").get(jobId) as JobRow | undefined;

  const mustRow = (jobId: string): JobRow => {
    const row = readRow(jobId);
    if (!row) throw scheduleErrors.job_not_found("Scheduled job not found", { key: "schedule.error.task-missing" });
    return row;
  };

  const abortRunning = (jobId: string, reason: string) => {
    const controller = executing.get(jobId);
    if (controller) afterCommit(() => controller.abort(scheduleErrors.job_invalid(reason, { key: "schedule.error.run-changed" })));
  };

  return {
    list() {
      const rows = db.prepare("SELECT * FROM schedule_jobs ORDER BY enabled DESC, next_due_at ASC, rowid ASC").all() as JobRow[];
      return rows.map(toRecord);
    },
    get(jobId) {
      const row = readRow(jobId);
      return row ? toRecord(row) : null;
    },
    isExecuting(jobId) {
      return executing.has(jobId);
    },
    register(input, registerOptions) {
      const pluginId = normalizeIdentity(input.plugin_id || SCHEDULE_PLUGIN_ID, "plugin ID");
      const capabilityId = normalizeIdentity(input.capability_id, "wakeup capability ID");
      if (!(options.hasCapability ? options.hasCapability(capabilityId) : DECLARED_WAKEUPS.has(capabilityId))) {
        throw scheduleErrors.job_invalid("Undeclared job wakeup capability", { key: "common.error.invalid" });
      }
      const objectRef = normalizeObjectRef(input.object_ref);
      const title = normalizeTitle(input.title);
      const dueAt = normalizeDueAt(input.due_at);
      const recurrence = normalizeRecurrence(input.recurrence);
      const clock = now().toISOString();
      const existing = db.prepare(
        "SELECT * FROM schedule_jobs WHERE plugin_id = ? AND capability_id = ? AND object_ref = ?",
      ).get(pluginId, capabilityId, objectRef) as JobRow | undefined;
      const jobId = existing?.job_id ?? `job_${randomUUID()}`;
      const createdAt = existing?.created_at ?? clock;
      db.prepare(`
        INSERT INTO schedule_jobs (
          job_id, plugin_id, capability_id, object_ref, title, recurrence_kind, interval_ms,
          next_due_at, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(plugin_id, capability_id, object_ref) DO UPDATE SET
          title = excluded.title,
          recurrence_kind = excluded.recurrence_kind,
          interval_ms = excluded.interval_ms,
          next_due_at = excluded.next_due_at,
          enabled = 1,
          updated_at = excluded.updated_at
      `).run(
        jobId, pluginId, capabilityId, objectRef, title,
        recurrence.kind, recurrence.kind === "interval" ? recurrence.interval_ms : null,
        dueAt, createdAt, clock,
      );
      if (!registerOptions?.preserveRunning) abortRunning(jobId, "Schedule replaced");
      options.onDueChange?.({ kind: "register", jobId, dueAt });
      return toRecord(mustRow(jobId));
    },
    setEnabled(jobId, enabled) {
      const row = mustRow(jobId);
      const clock = now().toISOString();
      db.prepare("UPDATE schedule_jobs SET enabled = ?, updated_at = ? WHERE job_id = ?")
        .run(enabled ? 1 : 0, clock, row.job_id);
      if (!enabled) {
        abortRunning(row.job_id, "Schedule paused");
        options.onDueChange?.({ kind: "cancel", jobId: row.job_id });
      } else {
        options.onDueChange?.({ kind: "register", jobId: row.job_id, dueAt: row.next_due_at });
      }
      return toRecord(mustRow(row.job_id));
    },
    cancel(jobId) {
      const row = mustRow(jobId);
      db.prepare("DELETE FROM schedule_jobs WHERE job_id = ?").run(row.job_id);
      abortRunning(row.job_id, "Schedule cancelled");
      options.onDueChange?.({ kind: "cancel", jobId: row.job_id });
      return { cancelled: true };
    },
    advanceAfterWake(jobId, expectedDueAt, at, wake) {
      const row = readRow(jobId);
      if (!row || !row.enabled) return null;
      if (Date.parse(row.next_due_at) !== Date.parse(expectedDueAt)) return null;
      const clock = at.toISOString();
      const receipt = wake ? JSON.stringify({
        wakeup_id: randomUUID(), job_id: jobId, due_at: expectedDueAt, started_at: wake.started_at,
        finished_at: clock, status: wake.status ?? "ok", detail: wake.detail ?? null,
      } satisfies NonNullable<ScheduleJobRecord["last_wakeup"]>) : row.last_wakeup_json;
      if (row.recurrence_kind === "interval" && row.interval_ms && row.interval_ms > 0) {
        const nextDue = nextDueAfter(row, at);
        db.prepare("UPDATE schedule_jobs SET next_due_at = ?, last_wakeup_json = ?, updated_at = ? WHERE job_id = ?")
          .run(nextDue, receipt, clock, row.job_id);
        options.onDueChange?.({ kind: "register", jobId: row.job_id, dueAt: nextDue });
      } else {
        db.prepare("UPDATE schedule_jobs SET enabled = 0, last_wakeup_json = ?, updated_at = ? WHERE job_id = ?")
          .run(receipt, clock, row.job_id);
        options.onDueChange?.({ kind: "cancel", jobId: row.job_id });
      }
      return toRecord(mustRow(row.job_id));
    },
    beginExecution(jobId, parentSignal) {
      if (executing.has(jobId)) return null;
      const controller = new AbortController();
      const onParentAbort = () => controller.abort(parentSignal?.reason ?? new DOMException("Aborted", "AbortError"));
      if (parentSignal) {
        if (parentSignal.aborted) onParentAbort();
        else parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
      executing.set(jobId, controller);
      return {
        signal: controller.signal,
        finish() {
          parentSignal?.removeEventListener("abort", onParentAbort);
          if (executing.get(jobId) === controller) executing.delete(jobId);
        },
      };
    },
    abortAll(reason) {
      for (const controller of executing.values()) {
        if (!controller.signal.aborted) controller.abort(reason ?? new DOMException("Schedule stopped", "AbortError"));
      }
      executing.clear();
    },
  };
}

/** Reconciles every row in `schedule_jobs` against `services.due` (startup, recovery, post-sync). */
export function syncAllScheduleDue(due: PluginDueClient | undefined, jobs: readonly OwnScheduleJobRecord[]): void {
  if (!due) return;
  for (const job of jobs) {
    if (job.enabled) {
      due.register({ entry_key: job.job_id, due_at: job.next_due_at });
    } else {
      due.cancel(job.job_id);
    }
  }
}

/** Applies incremental due changes collected during one committed Schedule transaction. */
export function applyScheduleDueChanges(due: PluginDueClient | undefined, changes: readonly ScheduleDueChange[]): void {
  if (!due || changes.length === 0) return;
  const final = new Map<string, ScheduleDueChange>();
  for (const change of changes) final.set(change.jobId, change);
  for (const change of final.values()) {
    if (change.kind === "register") due.register({ entry_key: change.jobId, due_at: change.dueAt });
    else due.cancel(change.jobId);
  }
}

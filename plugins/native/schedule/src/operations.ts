import type { CancelOperationInput, RecoverScheduledOperationInput, ScheduledOperationInput } from "./action-schema.js";
import { SCHEDULE_OPERATION_WAKEUP } from "./action-schema.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { type ScheduleJobRecord, type ScheduleRegisterInput, type ScheduleWakeupControl, type ScheduleWakeupInput, type ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { ScheduleTaskDatabase } from "./tasks.js";
import {
  cancelJobIgnoringMissing,
  DAY_MS,
  parseDueAt,
  SCHEDULE_PLUGIN_ID,
  SCHEDULED_OPERATION_NOTES,
  scheduleErrors,
  truncateUnits,
  type ScheduledOperationNote,
  type ScheduledOperationNoteCode,
} from "./shared.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
export { SCHEDULE_OPERATION_WAKEUP, SCHEDULED_OPERATION_NOTES, type ScheduledOperationNote, type ScheduledOperationNoteCode };

export const OPERATIONS_PER_INSTALLATION = 20;
export interface ScheduledOperationIdentity { projectId: string; pluginId: string; installationId: string }
export interface ScheduledOperationInstallation {
  installationId: string; title: string;
  operations: readonly { id: string; description?: string }[];
}
export interface ScheduledOperation {
  id: string; projectId: string; pluginId: string; installationId: string | null;
  pluginTitle: string; operationId: string; operationTitle: string; input: JsonValue; inbox: boolean; link: string;
  jobId: string; jobOwner: string; repeat: "none" | "daily" | "weekly"; at: string;
  state: "enabled" | "paused" | "needs_review" | "completed"; detail: ScheduledOperationNote | null;
}
export interface ScheduledOperationOccurrence {
  projectId: string; operationId: string; dueAt: string;
  state: "pending" | "running" | "succeeded" | "failed" | "unknown" | "skipped";
  detail: ScheduledOperationNote | null; startedAt: string | null; finishedAt: string | null;
  decisions?: Array<{ decision: "retry" | "skip"; at: string; previousDetail: ScheduledOperationNote | null }>;
}
export interface ScheduledOperationScheduler {
  register(input: ScheduleRegisterInput): ScheduleJobRecord;
  cancel(jobId: string, owner?: string): { cancelled: boolean };
  get(jobId: string): ScheduleJobRecord | null;
  isExecuting(jobId: string): boolean;
  setEnabled(jobId: string, enabled: boolean, owner?: string): ScheduleJobRecord;
}
export interface ScheduledOperationOutcome { state: "succeeded" | "failed" | "unknown"; value: unknown }
export interface ScheduledOperationExecutor {
  signal: AbortSignal;
  beforeEffect(): void;
  invoke(control: ScheduleWakeupControl): Promise<ScheduledOperationOutcome>;
}

const decode = <T>(row: unknown): T | null => row ? JSON.parse((row as { record_json: string }).record_json) as T : null;
export function getScheduledOperation(db: ScheduleTaskDatabase, id: string): ScheduledOperation | null {
  return decode(db.prepare("SELECT record_json FROM schedule_operations WHERE id = ?").get(id));
}
export function scheduledOperationForJob(db: ScheduleTaskDatabase, jobId: string): ScheduledOperation | null {
  return decode(db.prepare("SELECT record_json FROM schedule_operations WHERE job_id = ?").get(jobId));
}
export function listScheduledOperations(db: ScheduleTaskDatabase): ScheduledOperation[] {
  return db.prepare("SELECT record_json FROM schedule_operations").all().map(row => decode<ScheduledOperation>(row)!);
}
export function saveScheduledOperation(db: ScheduleTaskDatabase, operation: Omit<ScheduledOperation, "input"> & { input: JsonValue | NonNullable<ScheduledOperationInput["input"]> }): void {
  db.prepare("INSERT INTO schedule_operations (id, job_id, record_json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json")
    .run(operation.id, operation.jobId, JSON.stringify(operation));
}
export function listScheduledOperationOccurrences(db: ScheduleTaskDatabase, operationId?: string): ScheduledOperationOccurrence[] {
  return (operationId ? db.prepare("SELECT record_json FROM schedule_operation_occurrences WHERE operation_id = ? ORDER BY due_at").all(operationId)
    : db.prepare("SELECT record_json FROM schedule_operation_occurrences ORDER BY due_at").all()).map(row => decode<ScheduledOperationOccurrence>(row)!);
}
export function saveScheduledOperationOccurrence(db: ScheduleTaskDatabase, occurrence: ScheduledOperationOccurrence): void {
  db.prepare("INSERT INTO schedule_operation_occurrences (operation_id, due_at, record_json) VALUES (?, ?, ?) ON CONFLICT(operation_id, due_at) DO UPDATE SET record_json = excluded.record_json")
    .run(occurrence.operationId, occurrence.dueAt, JSON.stringify(occurrence));
}
const occurrenceAt = (db: ScheduleTaskDatabase, run: Pick<ScheduledOperation, "id">, dueAt: string): ScheduledOperationOccurrence | null =>
  decode(db.prepare("SELECT record_json FROM schedule_operation_occurrences WHERE operation_id = ? AND due_at = ?").get(run.id, dueAt));

/** Called by Scheduler's synchronous prepare, inside the lease claim transaction. */
export function prepareScheduledOperation(db: ScheduleTaskDatabase, input: ScheduleWakeupInput): void {
  const run = scheduledOperationForJob(db, input.job_id);
  if (!run || run.jobOwner !== input.plugin_id || run.state !== "enabled" || occurrenceAt(db, run, input.due_at)) return;
  saveScheduledOperationOccurrence(db, { projectId: run.projectId, operationId: run.id, dueAt: input.due_at,
    state: "pending", detail: null, startedAt: null, finishedAt: null });
}

function removeScheduledOperation(db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler, run: ScheduledOperation): void {
  cancelJobIgnoringMissing(schedule, run.jobId, run.jobOwner);
  db.prepare("DELETE FROM schedule_operation_occurrences WHERE operation_id = ?").run(run.id);
  db.prepare("DELETE FROM schedule_operations WHERE id = ?").run(run.id);
}

function cancelMatchingOperations(db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler, match: (run: ScheduledOperation) => boolean): number {
  return db.transaction(() => {
    const runs = listScheduledOperations(db).filter(match);
    runs.forEach(run => removeScheduledOperation(db, schedule, run));
    return runs.length;
  }).immediate();
}

export const cancelInstallationOperations = (db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler, pluginId: string, installationId: string): number =>
  cancelMatchingOperations(db, schedule, run => run.pluginId === pluginId && run.installationId === installationId);

export const cancelPluginOperations = (db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler, pluginId: string): number =>
  cancelMatchingOperations(db, schedule, run => run.pluginId === pluginId);

/** Creation/cancellation belongs to Schedule; only installation metadata comes from the Host. */
export function createScheduledOperations(options: {
  db: ScheduleTaskDatabase; projectId: string; schedule: ScheduledOperationScheduler;
  describe(identity: ScheduledOperationIdentity): ScheduledOperationInstallation | null;
  link(pluginId: string): string; now?(): number;
}) {
  const { db, schedule, projectId } = options;
  const describe = (identity: ScheduledOperationIdentity) => {
    if (identity.projectId !== options.projectId || !identity.installationId || !identity.pluginId) throw new ActionError("actions.forbidden", "Scheduled operation requires a plugin installation in this project", { text_key: "common.error.forbidden" });
    const current = options.describe(identity);
    if (!current || current.installationId !== identity.installationId) throw scheduleErrors.job_invalid("Scheduled operation requires a matching installation", { key: "schedule.error.operation-installed-only" });
    return current;
  };
  return {
    add(identity: ScheduledOperationIdentity, input: ScheduledOperationInput): { scheduleId: string } {
      const now = options.now?.() ?? Date.now(), repeat = input.repeat ?? "none";
      const due = parseDueAt(input.at, now, "job_invalid", "Scheduled operation").toISOString();
      return db.transaction(() => {
        const current = describe(identity), operation = current.operations.find(item => item.id === input.operation);
        if (!operation) throw scheduleErrors.job_invalid("Plugin does not provide the requested operation", { key: "schedule.error.operation-not-own", args: { operation: input.operation } });
        const count = listScheduledOperations(db).filter(run => run.pluginId === identity.pluginId && run.state !== "completed").length;
        if (count >= OPERATIONS_PER_INSTALLATION) throw scheduleErrors.job_invalid("Plugin reached its scheduled operation limit", { key: "schedule.error.operation-too-many" });
        const id = randomUUID(), title = operation.description || operation.id;
        const job = schedule.register({ plugin_id: SCHEDULE_PLUGIN_ID, capability_id: SCHEDULE_OPERATION_WAKEUP, object_ref: projectId + "|" + id,
          title: current.title + uiText.text("common.punctuation.label-separator") + title, due_at: due,
          recurrence: repeat === "none" ? { kind: "once" } : { kind: "interval", interval_ms: repeat === "daily" ? DAY_MS : 7 * DAY_MS } });
        saveScheduledOperation(db, { id, projectId, pluginId: identity.pluginId, installationId: identity.installationId,
          pluginTitle: current.title, operationId: operation.id, operationTitle: title, input: input.input === undefined ? {} : input.input, inbox: input.inbox === true,
          link: options.link(identity.pluginId), jobId: job.job_id, jobOwner: job.plugin_id, repeat, at: due, state: "enabled", detail: null });
        return { scheduleId: id };
      }).immediate();
    },
    cancel(identity: ScheduledOperationIdentity, input: CancelOperationInput): { cancelled: boolean } {
      return db.transaction(() => {
        describe(identity);
        const run = getScheduledOperation(db, input.scheduleId);
        if (!run || run.state === "completed" || run.pluginId !== identity.pluginId) return { cancelled: false };
        removeScheduledOperation(db, schedule, run); return { cancelled: true };
      }).immediate();
    },
    cancelInstallation: (pluginId: string, installationId: string) => cancelInstallationOperations(db, schedule, pluginId, installationId),
  };
}

/** Reconciliation reads the shared lease, never an old process's in-memory promise. Unknown work is never replayed. */
export function reconcileScheduledOperations(db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler): void {
  for (const item of listScheduledOperations(db)) db.transaction(() => {
    const run = getScheduledOperation(db, item.id), job = run && schedule.get(run.jobId);
    if (!run || !job || schedule.isExecuting(job.job_id)) return;
    const occurrences = listScheduledOperationOccurrences(db, run.id), interrupted = occurrences.filter(entry => entry.state === "running");
    if (interrupted.length) {
      const detail: ScheduledOperationNote = { code: "interrupted" };
      interrupted.forEach(entry => saveScheduledOperationOccurrence(db, { ...entry, state: "unknown", detail }));
      saveScheduledOperation(db, { ...run, state: "needs_review", detail });
      schedule.setEnabled(job.job_id, false, job.plugin_id); return;
    }
    if (run.state !== "enabled") { if (job.enabled) schedule.setEnabled(job.job_id, false, job.plugin_id); return; }
    const pending = occurrences.find(entry => entry.state === "pending");
    if (pending && (!job.enabled || job.next_due_at !== pending.dueAt)) {
      schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref,
        title: job.title, due_at: pending.dueAt, recurrence: job.recurrence });
    }
  }).immediate();
}

/** The public Schedule toggle changes product intent and the technical job together. */
export function setScheduledOperationEnabled(db: ScheduleTaskDatabase, schedule: Pick<ScheduledOperationScheduler, "get" | "setEnabled">,
  jobId: string, enabled: boolean): ScheduleJobRecord | null {
  return db.transaction(() => {
    const run = scheduledOperationForJob(db, jobId);
    if (!run) return null;
    if (enabled && (run.state === "needs_review" || run.state === "completed")) {
      if (run.state === "completed") throw scheduleErrors.job_invalid("One-time operation already completed", { key: "schedule.error.operation-completed" });
      throw scheduleErrors.job_invalid("Scheduled operation requires a recovery decision", { key: "schedule.error.operation-confirm-first" });
    }
    if (enabled && run.state === "paused" && listScheduledOperationOccurrences(db, run.id).some(item => item.state === "running" || item.state === "unknown")) {
      throw scheduleErrors.job_invalid("Previous scheduled run has an unconfirmed outcome", { key: "schedule.error.operation-unconfirmed" });
    }
    saveScheduledOperation(db, { ...run, state: enabled ? "enabled" : run.state === "needs_review" || run.state === "completed" ? run.state : "paused" });
    return schedule.setEnabled(jobId, enabled, run.jobOwner);
  }).immediate();
}

/** One prepared occurrence, using the current wakeup's lease and a fresh installed executor. */
export async function runScheduledOperation(db: ScheduleTaskDatabase, input: ScheduleWakeupInput, wakeup: ScheduleWakeupControl, ports: {
  currentInstallation(run: ScheduledOperation): boolean;
  executor(run: ScheduledOperation): ScheduledOperationExecutor | null;
  deliver(run: ScheduledOperation, dueAt: string, outcome: ScheduledOperationOutcome, text: string): void;
  write?(operation: () => void): Promise<void>;
  now?(): Date;
}): Promise<ScheduleWakeupReply> {
  const write = ports.write ?? (async (operation: () => void) => { db.transaction(operation).immediate(); });
  const run = scheduledOperationForJob(db, input.job_id);
  if (!run || run.jobOwner !== input.plugin_id) return { detail: "operation_cancelled" };
  if (run.state !== "enabled") return { status: "plugin_unavailable", detail: "operation_inactive" };
  const occurrence = occurrenceAt(db, run, input.due_at);
  if (!occurrence) throw new Error("Scheduled operation was not prepared before dispatch");
  if (occurrence.state === "succeeded" || occurrence.state === "failed") return { status: occurrence.state === "succeeded" ? "ok" : "failed", detail: "already_handled" };
  if (occurrence.state === "skipped") return { detail: "skipped" };
  if (occurrence.state !== "pending") throw scheduleErrors.job_invalid("Cannot replay a run with an unconfirmed outcome", { key: "schedule.error.operation-unconfirmed" });
  const original = JSON.stringify(run), now = ports.now ?? (() => new Date());
  const assertCurrent = () => {
    wakeup.beforeEffect();
    if (JSON.stringify(getScheduledOperation(db, run.id)) !== original) throw scheduleErrors.job_invalid("Scheduled operation changed during execution", { key: "schedule.error.run-changed" });
  };
  if (!ports.currentInstallation(run)) {
    return { status: "plugin_unavailable", detail: "plugin_not_running" };
  }
  const executor = ports.executor(run);
  if (!executor) return { status: "plugin_unavailable", detail: "executor_not_ready" };
  const signal = AbortSignal.any([wakeup.signal, executor.signal]);
  const control: ScheduleWakeupControl = { signal, beforeEffect() {
    signal.throwIfAborted(); assertCurrent(); executor.beforeEffect();
    if (!ports.currentInstallation(run)) throw new ActionError("actions.plugin_unavailable", "Scheduled operation provider is not running", { text_key: "schedule.error.plugin-not-running" });
  } };
  await write(() => {
    control.beforeEffect();
    const current = occurrenceAt(db, run, input.due_at);
    if (current?.state !== "pending") throw new Error("Scheduled occurrence is no longer pending at dispatch");
    saveScheduledOperationOccurrence(db, { ...occurrence, state: "running", startedAt: now().toISOString() });
  });
  let outcome: ScheduledOperationOutcome;
  try { outcome = await executor.invoke(control); }
  catch (error) { control.beforeEffect(); outcome = { state: "unknown", value: error instanceof Error ? error.message : String(error) }; }
  const text = operationResultText(outcome.value);
  await write(() => {
    control.beforeEffect();
    if (outcome.state !== "unknown" && (outcome.state === "failed" || run.inbox)) ports.deliver(run, input.due_at, outcome, notificationBody(text));
    control.beforeEffect();
    saveScheduledOperationOccurrence(db, { ...occurrence, startedAt: occurrenceAt(db, run, input.due_at)!.startedAt,
      state: outcome.state, detail: { code: "result", result: text }, finishedAt: outcome.state === "unknown" ? null : now().toISOString() });
    if (outcome.state === "unknown") saveScheduledOperation(db, { ...run, state: "needs_review", detail: { code: "result_unknown", result: text } });
    else if (run.repeat === "none" && !listScheduledOperationOccurrences(db, run.id).some(item => item.state === "pending")) {
      saveScheduledOperation(db, { ...run, state: "completed", detail: { code: "result", result: text } });
    }
  });
  return { status: outcome.state === "succeeded" ? "ok" : "failed", detail: outcome.state === "unknown" ? "result_unknown" : outcome.state === "failed" ? "run_failed" : run.inbox ? "ran_to_inbox" : "ran" };
}

function operationResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["text", "summary", "message"]) if (typeof record[key] === "string" && record[key]) return record[key] as string;
    const first = Object.values(record).find(item => typeof item === "string" && item);
    if (typeof first === "string") return first;
  }
  return JSON.stringify(value) ?? "";
}


/**
 * R8 notification payload budget of 100000 UTF-16 units (the stored occurrence result keeps the full text). A blank
 * one becomes empty (delivered as 「操作已结束」), and a longer one is cut at a whole character and ends with 「…」.
 */
function notificationBody(text: string): string {
  return text.trim() ? truncateUnits(text, 100_000) : "";
}

export interface OperationRecoveryInstallation extends ScheduledOperationInstallation { publisher: string }
export interface ScheduledOperationView extends ScheduledOperation {
  job: ScheduleJobRecord | null; installation: OperationRecoveryInstallation | null;
  occurrences: ScheduledOperationOccurrence[];
}
/** Resolve the original operation's current installation inside the transaction that records the decision. */
export function createScheduledOperationManagement(options: {
  db: ScheduleTaskDatabase; schedule: ScheduledOperationScheduler;
  currentInstallation(pluginId: string): OperationRecoveryInstallation | null; now?(): Date;
  listedOperations?: readonly ScheduledOperation[];
}) {
  const { db, schedule } = options, now = options.now ?? (() => new Date());
  const view = (run: ScheduledOperation): ScheduledOperationView => {
    const job = schedule.get(run.jobId), installation = options.currentInstallation(run.pluginId);
    const occurrences = listScheduledOperationOccurrences(db, run.id);
    return { ...run, job, installation, occurrences };
  };
  return {
    list: () => (options.listedOperations ?? listScheduledOperations(db)).map(view),
    recover(input: RecoverScheduledOperationInput): ScheduledOperationView {
      return db.transaction(() => {
        const run = getScheduledOperation(db, input.operation_id);
        if (!run) throw scheduleErrors.job_not_found("Scheduled operation not found", { key: "schedule.error.operation-missing" });
        const current = view(run), target = current.installation, job = current.job;
        if (!target) throw scheduleErrors.job_invalid("Scheduled operation has no active installation", { key: "schedule.error.plugin-install-first" });
        // Only an operation waiting for the person is recovered: a repeated or late confirmation leaves a later pause or resume as it is.
        if (run.state === "enabled" || run.state === "paused") return current;
        if (!job || job.plugin_id !== run.jobOwner) throw scheduleErrors.job_invalid("Original job is missing or belongs to another plugin", { key: "schedule.error.operation-job-missing" });
        if (schedule.isExecuting(job.job_id)) throw scheduleErrors.job_invalid("Scheduled operation is still running", { key: "schedule.error.operation-running" });
        if (!target.operations.some(item => item.id === run.operationId)) throw scheduleErrors.job_invalid("Current installation no longer provides the scheduled operation", { key: "schedule.error.operation-function-gone" });
        if (current.occurrences.some(item => item.state === "running")) throw scheduleErrors.job_invalid("Interrupted run is still being reconciled", { key: "schedule.error.operation-checking" });
        const unknown = current.occurrences.find(item => item.state === "unknown");
        // A late or repeated retry/skip names the run it was about; a later unknown run is a different one and is left for its own review.
        if (unknown && input.occurrence_due_at !== undefined && unknown.dueAt !== input.occurrence_due_at) return current;
        if (run.state === "completed") throw scheduleErrors.job_invalid("One-time operation already completed", { key: "schedule.error.operation-completed" });
        if (!unknown) throw scheduleErrors.job_invalid("No unknown outcome to review", { key: "schedule.error.operation-nothing-to-check" });
        const count = listScheduledOperations(db).filter(item => item.id !== run.id && item.pluginId === run.pluginId && item.state !== "completed").length;
        if (count >= OPERATIONS_PER_INSTALLATION) throw scheduleErrors.job_invalid("Plugin reached its scheduled operation limit", { key: "schedule.error.operation-too-many" });
        saveScheduledOperationOccurrence(db, { ...unknown, state: input.decision === "retry" ? "pending" : "skipped",
          detail: { code: input.decision === "retry" ? "retry_chosen" : "skip_chosen" },
          startedAt: input.decision === "retry" ? null : unknown.startedAt, finishedAt: input.decision === "retry" ? null : now().toISOString(),
          decisions: [...(unknown.decisions ?? []), { decision: input.decision, at: now().toISOString(), previousDetail: unknown.detail }] });
        const occurrences = listScheduledOperationOccurrences(db, run.id), pending = occurrences.find(item => item.state === "pending");
        const needsReview = occurrences.some(item => item.state === "unknown");
        const completed = run.repeat === "none" && occurrences.length > 0 && !pending && !needsReview;
        const next: ScheduledOperation = { ...run, installationId: target.installationId,
          state: needsReview ? "needs_review" : completed ? "completed" : "enabled", detail: needsReview ? { code: "unknown_remaining" } : completed ? { code: "skipped_done" } : null };
        saveScheduledOperation(db, next);
        if (needsReview || completed) schedule.setEnabled(job.job_id, false, job.plugin_id);
        else {
          let dueAt = pending?.dueAt ?? job.next_due_at;
          // Skipping must not dispatch the same due time again; keep the original interval anchor.
          if (!pending && input.decision === "skip" && job.recurrence.kind === "interval") {
            const due = Date.parse(dueAt), step = job.recurrence.interval_ms;
            dueAt = new Date(due + Math.max(0, Math.floor((now().getTime() - due) / step) + 1) * step).toISOString();
          }
          schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref, title: job.title, recurrence: job.recurrence, due_at: dueAt });
        }
        return view(next);
      }).immediate();
    },
  };
}
export type ScheduledOperationManagement = ReturnType<typeof createScheduledOperationManagement>;

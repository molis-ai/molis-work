import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { type ScheduleJobRecord, type ScheduleRegisterInput, type ScheduleWakeupControl, type ScheduleWakeupInput, type ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { ScheduleTaskDatabase } from "./tasks.js";
import { scheduleErrors } from "./error.js";
import { SCHEDULE_PLUGIN_ID } from "./manifest.js";
import { jobTitle } from "./job-title.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const SCHEDULE_OPERATION_WAKEUP = "schedule.operation.wakeup";
export const OPERATIONS_PER_INSTALLATION = 20;
const DAY = 86_400_000;
export interface ScheduledOperationIdentity { projectId: string; pluginId: string; installationId: string }
export interface ScheduledOperationInput {
  operation: string; at: string; repeat?: "none" | "daily" | "weekly"; input?: JsonValue; inbox?: boolean;
}
export interface ScheduledOperationInstallation {
  installationId: string; generation: string; title: string; version: string;
  operations: readonly { id: string; description?: string }[];
}
export interface ScheduledOperation {
  id: string; projectId: string; pluginId: string; installationId: string | null; installationGeneration: string | null;
  pluginTitle: string; operationId: string; operationTitle: string; input: JsonValue; inbox: boolean; link: string;
  jobId: string; jobOwner: string; repeat: "none" | "daily" | "weekly"; at: string;
  state: "enabled" | "paused" | "needs_confirmation" | "needs_review" | "completed"; detail: string | null;
}
export interface ScheduledOperationOccurrence {
  projectId: string; operationId: string; dueAt: string;
  state: "pending" | "running" | "succeeded" | "failed" | "unknown" | "skipped";
  detail: string | null; startedAt: string | null; finishedAt: string | null;
  decisions?: Array<{ decision: "retry" | "skip"; at: string; previousDetail: string | null }>;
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
export function saveScheduledOperation(db: ScheduleTaskDatabase, operation: ScheduledOperation): void {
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
    try { schedule.cancel(run.jobId, run.jobOwner); }
    catch (error) { if (!(error instanceof ActionError) || error.code !== "scheduler.job_not_found") throw error; }
    db.prepare("DELETE FROM schedule_operation_occurrences WHERE operation_id = ?").run(run.id);
    db.prepare("DELETE FROM schedule_operations WHERE id = ?").run(run.id);
}

export function cancelInstallationOperations(db: ScheduleTaskDatabase, schedule: ScheduledOperationScheduler, pluginId: string, installationId: string): number {
  return db.transaction(() => {
    const runs = listScheduledOperations(db).filter(run => run.pluginId === pluginId && run.installationId === installationId);
    runs.forEach(run => removeScheduledOperation(db, schedule, run)); return runs.length;
  }).immediate();
}

/** Creation/cancellation belongs to Schedule; only installation metadata comes from the Host. */
export function createScheduledOperations(options: {
  db: ScheduleTaskDatabase; projectId: string; schedule: ScheduledOperationScheduler;
  describe(identity: ScheduledOperationIdentity): ScheduledOperationInstallation | null;
  link(pluginId: string): string; now?(): number;
}) {
  const { db, schedule, projectId } = options;
  const describe = (identity: ScheduledOperationIdentity) => {
    if (identity.projectId !== options.projectId || !identity.installationId || !identity.pluginId) throw new ActionError("actions.forbidden", "定时操作缺少当前项目的插件安装身份");
    const current = options.describe(identity);
    if (!current || current.installationId !== identity.installationId || !current.generation) throw scheduleErrors.job_invalid("只有安装好的插件才能设定时执行", undefined, { key: "schedule.error.operation-installed-only" });
    return current;
  };
  return {
    add(identity: ScheduledOperationIdentity, input: ScheduledOperationInput): { scheduleId: string } {
      const now = options.now?.() ?? Date.now(), at = Date.parse(input.at), repeat = input.repeat ?? "none";
      if (!Number.isFinite(at) || !/(?:Z|[+-]\d{2}:?\d{2})$/.test(input.at.trim())) throw scheduleErrors.job_invalid("时间要写成带时区的时间", undefined, { key: "schedule.error.time-zone" });
      if (at < now - 60_000) throw scheduleErrors.job_invalid("时间已经过去了", undefined, { key: "schedule.error.reschedule-past" });
      if (at > now + 366 * DAY) throw scheduleErrors.job_invalid("时间最多设在一年以内", undefined, { key: "schedule.error.reschedule-far" });
      if (!["none", "daily", "weekly"].includes(repeat)) throw scheduleErrors.job_invalid("未知的定时重复方式", undefined, { key: "schedule.error.repeat-unknown" });
      return db.transaction(() => {
        const current = describe(identity), operation = current.operations.find(item => item.id === input.operation);
        if (!operation) throw scheduleErrors.job_invalid("只能定时运行这个插件自己的功能：没有 " + input.operation, undefined, { key: "schedule.error.operation-not-own", args: { operation: input.operation } });
        const count = listScheduledOperations(db).filter(run => run.pluginId === identity.pluginId && run.installationId === identity.installationId
          && run.installationGeneration === current.generation && run.state !== "completed").length;
        if (count >= OPERATIONS_PER_INSTALLATION) throw scheduleErrors.job_invalid("这个插件的定时执行已经太多了，先取消一些", undefined, { key: "schedule.error.operation-too-many" });
        const id = randomUUID(), title = operation.description || operation.id, due = new Date(at).toISOString();
        const job = schedule.register({ plugin_id: SCHEDULE_PLUGIN_ID, capability_id: SCHEDULE_OPERATION_WAKEUP, object_ref: projectId + "|" + id,
          title: jobTitle(current.title + uiText.text("common.punctuation.label-separator") + title), due_at: due,
          recurrence: repeat === "none" ? { kind: "once" } : { kind: "interval", interval_ms: repeat === "daily" ? DAY : 7 * DAY } });
        saveScheduledOperation(db, { id, projectId, pluginId: identity.pluginId, installationId: identity.installationId, installationGeneration: current.generation,
          pluginTitle: current.title, operationId: operation.id, operationTitle: title, input: input.input === undefined ? {} : input.input, inbox: input.inbox === true,
          link: options.link(identity.pluginId), jobId: job.job_id, jobOwner: job.plugin_id, repeat, at: due, state: "enabled", detail: null });
        return { scheduleId: id };
      }).immediate();
    },
    cancel(identity: ScheduledOperationIdentity, input: { scheduleId: string }): { cancelled: boolean } {
      return db.transaction(() => {
        const current = describe(identity), run = getScheduledOperation(db, input.scheduleId);
        if (!run || run.state === "completed" || run.pluginId !== identity.pluginId || run.installationId !== identity.installationId || run.installationGeneration !== current.generation) return { cancelled: false };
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
    if ("authorization" in job && job.authorization === "needs_confirmation") {
      if (run.state !== "completed" && run.state !== "needs_review") saveScheduledOperation(db, { ...run, state: "needs_confirmation", detail: "调度安装已变化，请确认后恢复" });
      return;
    }
    const occurrences = listScheduledOperationOccurrences(db, run.id), interrupted = occurrences.filter(entry => entry.state === "running");
    if (interrupted.length) {
      const detail = "上次调用已派出但结果未知，请先检查结果，再决定重试或跳过本次";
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
    if (enabled && (run.state === "needs_confirmation" || run.state === "needs_review" || run.state === "completed")) {
      if (run.state === "completed") throw scheduleErrors.job_invalid("这条一次性定时操作已经完成，请新建定时", undefined, { key: "schedule.error.operation-completed" });
      throw scheduleErrors.job_invalid(run.detail ?? "请先在定时操作详情确认恢复方式", undefined, { key: "schedule.error.operation-confirm-first" });
    }
    if (enabled && run.state === "paused" && listScheduledOperationOccurrences(db, run.id).some(item => item.state === "running" || item.state === "unknown")) {
      throw scheduleErrors.job_invalid("上次定时操作的结果尚未确认，不能直接重跑", undefined, { key: "schedule.error.operation-unconfirmed" });
    }
    saveScheduledOperation(db, { ...run, state: enabled ? "enabled" : run.state === "needs_confirmation" || run.state === "needs_review" || run.state === "completed" ? run.state : "paused" });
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
  if (!run || run.jobOwner !== input.plugin_id) return { detail: "定时执行已取消" };
  if (run.state !== "enabled") return { status: "plugin_unavailable", detail: run.detail ?? "定时执行已暂停或完成" };
  const occurrence = occurrenceAt(db, run, input.due_at);
  if (!occurrence) throw new Error("定时执行尚未登记本次持久记录");
  if (occurrence.state === "succeeded" || occurrence.state === "failed") return { status: occurrence.state === "succeeded" ? "ok" : "failed", detail: occurrence.detail ?? "本次已处理" };
  if (occurrence.state === "skipped") return { detail: "本次已明确跳过" };
  if (occurrence.state !== "pending") throw new Error("本次执行结果未知，不能自动重跑");
  const original = JSON.stringify(run), now = ports.now ?? (() => new Date());
  const assertCurrent = () => {
    wakeup.beforeEffect();
    if (JSON.stringify(getScheduledOperation(db, run.id)) !== original) throw new Error("定时操作已暂停、取消或改变");
  };
  if (!run.installationId || !run.installationGeneration || !ports.currentInstallation(run)) {
    const detail = "定时操作的原安装身份不可用，需要重新确认归属";
    await write(() => { assertCurrent(); saveScheduledOperation(db, { ...run, state: "needs_confirmation", detail }); });
    return { status: "plugin_unavailable", detail };
  }
  const executor = ports.executor(run);
  if (!executor) return { status: "plugin_unavailable", detail: "安装执行入口尚未就绪，本次仍在等待" };
  const signal = AbortSignal.any([wakeup.signal, executor.signal]);
  const control: ScheduleWakeupControl = { signal, beforeEffect() {
    signal.throwIfAborted(); assertCurrent(); executor.beforeEffect();
    if (!ports.currentInstallation(run)) throw new Error("定时操作的安装身份已改变");
  } };
  await write(() => {
    control.beforeEffect();
    const current = occurrenceAt(db, run, input.due_at);
    if (current?.state !== "pending") throw new Error("本次定时执行已被处理");
    saveScheduledOperationOccurrence(db, { ...occurrence, state: "running", startedAt: now().toISOString() });
  });
  let outcome: ScheduledOperationOutcome;
  try { outcome = await executor.invoke(control); }
  catch (error) { control.beforeEffect(); outcome = { state: "unknown", value: error instanceof Error ? error.message : String(error) }; }
  const text = notificationBody(operationResultText(outcome.value));
  await write(() => {
    control.beforeEffect();
    if (outcome.state !== "unknown" && (outcome.state === "failed" || run.inbox)) ports.deliver(run, input.due_at, outcome, text);
    control.beforeEffect();
    saveScheduledOperationOccurrence(db, { ...occurrence, startedAt: occurrenceAt(db, run, input.due_at)!.startedAt,
      state: outcome.state, detail: text, finishedAt: outcome.state === "unknown" ? null : now().toISOString() });
    if (outcome.state === "unknown") saveScheduledOperation(db, { ...run, state: "needs_review", detail: "本次调用的结果未知，请先检查结果再决定是否重试：" + text });
    else if (run.repeat === "none" && !listScheduledOperationOccurrences(db, run.id).some(item => item.state === "pending")) {
      saveScheduledOperation(db, { ...run, state: "completed", detail: text });
    }
  });
  return { status: outcome.state === "succeeded" ? "ok" : "failed", detail: outcome.state === "unknown" ? "本次结果未知，已停止后续排期" : outcome.state === "failed" ? "运行失败：" + text : run.inbox ? "已运行，结果放进收件箱" : "已运行" };
}

function operationResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["text", "summary", "message"]) if (typeof record[key] === "string" && record[key]) return record[key] as string;
    const first = Object.values(record).find(item => typeof item === "string" && item);
    if (typeof first === "string") return first;
  }
  return [...(JSON.stringify(value) ?? "")].slice(0, 2000).join("");
}


/**
 * The result text is also the notification's body, which the notification service takes only non-blank and at most 100000 UTF-16 units: a blank
 * one becomes empty (delivered as 「操作已结束」), and a longer one is cut at a whole character and ends with 「…」.
 */
function notificationBody(text: string): string {
  if (!text.trim()) return "";
  if (text.length <= 100_000) return text;
  let cut = "";
  for (const character of text) {
    if (cut.length + character.length > 99_999) break;
    cut += character;
  }
  return cut + "…";
}

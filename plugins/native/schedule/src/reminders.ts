import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { type ScheduleJobRecord, type ScheduleRegisterInput, type ScheduleWakeupControl, type ScheduleWakeupInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { ScheduleTaskDatabase } from "./tasks.js";
import { scheduleErrors } from "./error.js";
import { SCHEDULE_PLUGIN_ID } from "./manifest.js";
import { jobTitle } from "./job-title.js";

export const SCHEDULE_REMINDER_WAKEUP = "schedule.reminder.wakeup";
const DAY = 86_400_000;
export const REMINDERS_PER_INSTALLATION = 200;
export type ReminderRepeat = "none" | "daily" | "weekly";
export interface ReminderIdentity { projectId: string; pluginId: string; installationId: string }
export interface ReminderInput { at: string; text: string; repeat?: ReminderRepeat }
export interface ScheduleReminder {
  id: string; projectId: string; pluginId: string; installationId: string | null; installationGeneration?: string | null; pluginTitle: string;
  text: string; link: string; jobId: string; jobOwner: string; repeat: ReminderRepeat; at: string;
  /**
   * When a one-time reminder that was missed was skipped (by the person, or on its own seven days after its time): it stays on the
   * list, marked skipped, until it is set for a new time (`reschedule`) or cancelled.
   */
  skippedAt?: string;
}
export interface ReminderScheduler {
  register(input: ScheduleRegisterInput): ScheduleJobRecord;
  cancel(jobId: string, pluginId?: string): { cancelled: boolean };
}

export function getScheduleReminder(db: ScheduleTaskDatabase, id: string): ScheduleReminder | null {
  const row = db.prepare("SELECT record_json FROM schedule_plugin_reminders WHERE id = ?").get(id) as { record_json: string } | undefined;
  return row ? JSON.parse(row.record_json) as ScheduleReminder : null;
}
/** A one-time reminder whose missed time is over is kept, marked skipped; it is not removed (decision of 2026-12-04, option 甲). */
export function markScheduleReminderSkipped(db: ScheduleTaskDatabase, record: ScheduleReminder, at: string): void {
  db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record, skippedAt: at }), record.id);
}

/** A reminder's time as given: an instant with its time zone, not past, within a year. */
export function reminderDueAt(value: string, now: number): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at) || !/(?:Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) throw scheduleErrors.job_invalid("提醒时间要写成带时区的时间，例如 2026-09-27T08:00:00+08:00", undefined, { key: "schedule.error.time-zone" });
  if (at < now - 60_000) throw scheduleErrors.job_invalid("提醒时间已经过去了", undefined, { key: "schedule.error.reschedule-past" });
  if (at > now + 366 * DAY) throw scheduleErrors.job_invalid("提醒时间最多设在一年以内", undefined, { key: "schedule.error.reschedule-far" });
  return new Date(at).toISOString();
}

function saveNewScheduleReminder(db: ScheduleTaskDatabase, reminder: ScheduleReminder): void {
  db.prepare("INSERT INTO schedule_plugin_reminders (id, plugin_id, installation_id, record_json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(reminder.id, reminder.pluginId, reminder.installationId, JSON.stringify(reminder));
}

/** Ends a reminder: its alarm is cancelled and its record removed. The one way a reminder is deleted. */
export function cancelReminderRecord(db: ScheduleTaskDatabase, schedule: Pick<ReminderScheduler, "cancel">, record: ScheduleReminder): void {
    try { schedule.cancel(record.jobId, record.jobOwner); }
    catch (error) { if (!(error instanceof ActionError) || error.code !== "scheduler.job_not_found") throw error; }
    db.prepare("DELETE FROM schedule_plugin_reminders WHERE id = ?").run(record.id);
}

/**
 * Makes room for one more reminder of this installation. Skipped reminders count toward the limit; when it is reached the oldest
 * skipped one (by when it was skipped) is deleted first. Reminders still set to ring are never removed to make room.
 */
export function makeRoomForReminder(db: ScheduleTaskDatabase, schedule: Pick<ReminderScheduler, "cancel">, pluginId: string, installationId: string, generation: string, exceptId?: string): void {
  const mine = "FROM schedule_plugin_reminders WHERE plugin_id = ? AND installation_id = ? AND json_extract(record_json, '$.installationGeneration') = ?";
  // The reminder room is made for (one being handed over) is not counted against itself, nor deleted to make room for itself.
  const count = db.prepare(`SELECT COUNT(*) AS n ${mine} AND id IS NOT ?`).get(pluginId, installationId, generation, exceptId ?? null) as { n: number };
  if (count.n < REMINDERS_PER_INSTALLATION) return;
  // Ties on when they were skipped (one reconcile pass skips a batch at the same moment) go by the time each was due, then by id.
  const oldest = db.prepare(`SELECT record_json ${mine} AND json_extract(record_json, '$.skippedAt') IS NOT NULL AND id IS NOT ?
    ORDER BY json_extract(record_json, '$.skippedAt'), json_extract(record_json, '$.at'), id LIMIT 1`).get(pluginId, installationId, generation, exceptId ?? null) as { record_json: string } | undefined;
  if (!oldest) throw scheduleErrors.job_invalid("这个插件的提醒已经太多了，先取消一些", undefined, { key: "schedule.error.reminder-too-many" });
  cancelReminderRecord(db, schedule, JSON.parse(oldest.record_json) as ScheduleReminder);
}

export function cancelInstallationReminders(db: ScheduleTaskDatabase, schedule: ReminderScheduler, pluginId: string, installationId: string): number {
  return db.transaction(() => {
    const rows = db.prepare("SELECT record_json FROM schedule_plugin_reminders WHERE plugin_id = ? AND installation_id = ?")
      .all(pluginId, installationId) as Array<{ record_json: string }>;
    for (const row of rows) cancelReminderRecord(db, schedule, JSON.parse(row.record_json) as ScheduleReminder);
    return rows.length;
  }).immediate();
}

/** Product rules and persistence; the Host supplies installation metadata and same-database Scheduler. */
export function createScheduleReminders(options: {
  db: ScheduleTaskDatabase; projectId: string; schedule: ReminderScheduler;
  describe(identity: ReminderIdentity): { title: string; link: string; generation: string };
  now?(): number;
}) {
  const { db, schedule } = options;
  const authorize = (identity: ReminderIdentity) => {
    if (identity.projectId !== options.projectId || !identity.pluginId || !identity.installationId) throw new ActionError("actions.forbidden", "提醒缺少当前项目的插件安装身份");
    const descriptor = options.describe(identity);
    if (!descriptor.generation) throw scheduleErrors.job_invalid("提醒缺少当前安装世代");
    return descriptor;
  };
  return {
    add(identity: ReminderIdentity, input: ReminderInput): { reminderId: string } {
      const now = options.now?.() ?? Date.now(), repeat = input.repeat ?? "none", due = reminderDueAt(input.at, now);
      if (!["none", "daily", "weekly"].includes(repeat)) throw scheduleErrors.job_invalid("未知的提醒重复方式", undefined, { key: "schedule.error.repeat-unknown" });
      if (typeof input.text !== "string" || !input.text.trim() || [...input.text].length > 200) throw scheduleErrors.job_invalid("提醒文字需要 1 到 200 字", undefined, { key: "schedule.error.reminder-text-length" });
      return db.transaction(() => {
        const descriptor = authorize(identity);
        makeRoomForReminder(db, schedule, identity.pluginId, identity.installationId, descriptor.generation);
        const id = randomUUID();
        const job = schedule.register({ plugin_id: SCHEDULE_PLUGIN_ID, capability_id: SCHEDULE_REMINDER_WAKEUP, object_ref: id,
          title: jobTitle(input.text), due_at: due, recurrence: repeat === "none" ? { kind: "once" } : { kind: "interval", interval_ms: repeat === "daily" ? DAY : 7 * DAY } });
        saveNewScheduleReminder(db, { id, projectId: options.projectId, pluginId: identity.pluginId, installationId: identity.installationId,
          installationGeneration: descriptor.generation,
          pluginTitle: descriptor.title, link: descriptor.link, text: input.text, jobId: job.job_id, jobOwner: SCHEDULE_PLUGIN_ID, repeat, at: due });
        return { reminderId: id };
      }).immediate();
    },
    cancel(identity: ReminderIdentity, input: { reminderId: string }): { cancelled: boolean } {
      return db.transaction(() => {
        const descriptor = authorize(identity);
        const record = getScheduleReminder(db, input.reminderId);
        if (!record || record.projectId !== options.projectId || record.pluginId !== identity.pluginId || record.installationId !== identity.installationId
          || record.installationGeneration !== descriptor.generation) return { cancelled: false };
        cancelReminderRecord(db, schedule, record); return { cancelled: true };
      }).immediate();
    },
    /** A trusted uninstall path removes only this installation's reminders. */
    cancelInstallation: (pluginId: string, installationId: string) => cancelInstallationReminders(db, schedule, pluginId, installationId),
  };
}

/** Delivery is synchronous local persistence: Inbox and one-shot consumption commit together, under the current lease. */
export function deliverScheduleReminder(db: ScheduleTaskDatabase, input: ScheduleWakeupInput, control: ScheduleWakeupControl, ports: {
  currentInstallation(reminder: ScheduleReminder): boolean;
  deliver(reminder: ScheduleReminder, dueAt: string): void;
}): { detail: string } {
  return db.transaction(() => {
    control.beforeEffect();
    const record = getScheduleReminder(db, input.object_ref);
    if (!record || record.jobId !== input.job_id || record.jobOwner !== input.plugin_id) return { detail: "提醒已取消" };
    if (!record.installationId || !record.installationGeneration || !ports.currentInstallation(record)) throw new Error("提醒的原安装身份已不可用，记录已保留；需要重新确认归属后才能恢复");
    ports.deliver(record, input.due_at);
    control.beforeEffect();
    if (record.repeat === "none") db.prepare("DELETE FROM schedule_plugin_reminders WHERE id = ?").run(record.id);
    return { detail: "已放进收件箱" };
  }).immediate();
}

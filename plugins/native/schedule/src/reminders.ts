import type { CancelReminderInput, DeleteReminderInput, ReminderInput, RescheduleScheduleReminderInput } from "./action-schema.js";
import { SCHEDULE_REMINDER_WAKEUP } from "./action-schema.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { type ScheduleJobRecord, type ScheduleRegisterInput, type ScheduleWakeupControl, type ScheduleWakeupInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { ScheduleTaskDatabase } from "./tasks.js";
import { cancelJobIgnoringMissing, DAY_MS, parseDueAt, SCHEDULE_PLUGIN_ID, scheduleErrors } from "./shared.js";

export { SCHEDULE_REMINDER_WAKEUP };
export const REMINDERS_PER_INSTALLATION = 200;
export type ReminderRepeat = "none" | "daily" | "weekly";
export interface ReminderIdentity { projectId: string; pluginId: string; installationId: string }
export interface ScheduleReminder {
  id: string; projectId: string; pluginId: string; installationId: string | null; pluginTitle: string;
  text: string; link: string; jobId: string; jobOwner: string; repeat: ReminderRepeat; at: string;
  /**
   * When a one-time reminder that was missed was skipped (by the person, or on its own): it stays on the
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
  return parseDueAt(value, now, "job_invalid", "Reminder").toISOString();
}

function saveNewScheduleReminder(db: ScheduleTaskDatabase, reminder: ScheduleReminder): void {
  db.prepare("INSERT INTO schedule_plugin_reminders (id, plugin_id, installation_id, record_json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(reminder.id, reminder.pluginId, reminder.installationId, JSON.stringify(reminder));
}

/** Ends a reminder: its alarm is cancelled and its record removed. The one way a reminder is deleted. */
export function cancelReminderRecord(db: ScheduleTaskDatabase, schedule: Pick<ReminderScheduler, "cancel">, record: ScheduleReminder): void {
  cancelJobIgnoringMissing(schedule, record.jobId, record.jobOwner);
  db.prepare("DELETE FROM schedule_plugin_reminders WHERE id = ?").run(record.id);
}

/**
 * Makes room for one more reminder of this plugin (keyed by plugin UUID). Skipped reminders count toward the limit; when it is
 * reached the oldest skipped one (by when it was skipped) is deleted first. Reminders still set to ring are never removed to make room.
 */
export function makeRoomForReminder(db: ScheduleTaskDatabase, schedule: Pick<ReminderScheduler, "cancel">, pluginId: string, exceptId?: string): void {
  const mine = "FROM schedule_plugin_reminders WHERE plugin_id = ?";
  const count = db.prepare(`SELECT COUNT(*) AS n ${mine} AND id IS NOT ?`).get(pluginId, exceptId ?? null) as { n: number };
  if (count.n < REMINDERS_PER_INSTALLATION) return;
  // Ties on when they were skipped (one reconcile pass skips a batch at the same moment) go by the time each was due, then by id.
  const oldest = db.prepare(`SELECT record_json ${mine} AND json_extract(record_json, '$.skippedAt') IS NOT NULL AND id IS NOT ?
    ORDER BY json_extract(record_json, '$.skippedAt'), json_extract(record_json, '$.at'), id LIMIT 1`).get(pluginId, exceptId ?? null) as { record_json: string } | undefined;
  if (!oldest) throw scheduleErrors.job_invalid("Plugin reached its reminder limit", { key: "schedule.error.reminder-too-many" });
  cancelReminderRecord(db, schedule, JSON.parse(oldest.record_json) as ScheduleReminder);
}

function cancelMatchingReminders(db: ScheduleTaskDatabase, schedule: ReminderScheduler, sql: string, params: readonly unknown[]): number {
  return db.transaction(() => {
    const rows = db.prepare(sql).all(...params) as Array<{ record_json: string }>;
    for (const row of rows) cancelReminderRecord(db, schedule, JSON.parse(row.record_json) as ScheduleReminder);
    return rows.length;
  }).immediate();
}

export const cancelInstallationReminders = (db: ScheduleTaskDatabase, schedule: ReminderScheduler, pluginId: string, installationId: string): number =>
  cancelMatchingReminders(db, schedule, "SELECT record_json FROM schedule_plugin_reminders WHERE plugin_id = ? AND installation_id = ?", [pluginId, installationId]);

export const cancelPluginReminders = (db: ScheduleTaskDatabase, schedule: ReminderScheduler, pluginId: string): number =>
  cancelMatchingReminders(db, schedule, "SELECT record_json FROM schedule_plugin_reminders WHERE plugin_id = ?", [pluginId]);

/** Product rules and persistence; the Host supplies installation metadata and same-database Scheduler. */
export function createScheduleReminders(options: {
  db: ScheduleTaskDatabase; projectId: string; schedule: ReminderScheduler;
  describe(identity: ReminderIdentity): { title: string; link: string };
  now?(): number;
}) {
  const { db, schedule } = options;
  const authorize = (identity: ReminderIdentity) => {
    if (identity.projectId !== options.projectId || !identity.pluginId || !identity.installationId) throw new ActionError("actions.forbidden", "Reminder requires a plugin installation in this project", { text_key: "common.error.forbidden" });
    return options.describe(identity);
  };
  return {
    add(identity: ReminderIdentity, input: ReminderInput): { reminderId: string } {
      const now = options.now?.() ?? Date.now(), repeat = input.repeat ?? "none", due = reminderDueAt(input.at, now);
      if (!["none", "daily", "weekly"].includes(repeat)) throw scheduleErrors.job_invalid("Unsupported reminder recurrence", { key: "schedule.error.repeat-unknown" });
      if (!input.text.trim()) throw scheduleErrors.job_invalid("Missing reminder text", { key: "schedule.error.reminder-text-missing" });
      return db.transaction(() => {
        const descriptor = authorize(identity);
        makeRoomForReminder(db, schedule, identity.pluginId);
        const id = randomUUID();
        const job = schedule.register({ plugin_id: SCHEDULE_PLUGIN_ID, capability_id: SCHEDULE_REMINDER_WAKEUP, object_ref: id,
          title: input.text, due_at: due, recurrence: repeat === "none" ? { kind: "once" } : { kind: "interval", interval_ms: repeat === "daily" ? DAY_MS : 7 * DAY_MS } });
        saveNewScheduleReminder(db, { id, projectId: options.projectId, pluginId: identity.pluginId, installationId: identity.installationId,
          pluginTitle: descriptor.title, link: descriptor.link, text: input.text, jobId: job.job_id, jobOwner: SCHEDULE_PLUGIN_ID, repeat, at: due });
        return { reminderId: id };
      }).immediate();
    },
    cancel(identity: ReminderIdentity, input: CancelReminderInput): { cancelled: boolean } {
      return db.transaction(() => {
        authorize(identity);
        const record = getScheduleReminder(db, input.reminderId);
        if (!record || record.projectId !== options.projectId || record.pluginId !== identity.pluginId) return { cancelled: false };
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
}): { status?: "ok" | "plugin_unavailable"; detail: string } {
  return db.transaction(() => {
    control.beforeEffect();
    const record = getScheduleReminder(db, input.object_ref);
    if (!record || record.jobId !== input.job_id || record.jobOwner !== input.plugin_id) return { detail: "reminder_cancelled" };
    if (!ports.currentInstallation(record)) return { status: "plugin_unavailable" as const, detail: "plugin_not_running" };
    ports.deliver(record, input.due_at);
    control.beforeEffect();
    if (record.repeat === "none") db.prepare("DELETE FROM schedule_plugin_reminders WHERE id = ?").run(record.id);
    return { detail: "delivered_to_inbox" };
  }).immediate();
}

/** Resolved by the Host from Runtime, never from a request's claimed installation. */
export interface ReminderRecoveryInstallation {
  installation_id: string; title: string; publisher: string;
}
export interface ScheduleReminderView {
  text: string; plugin_id: string; plugin_title: string;
  /** A one-time reminder that was missed and skipped: it stays on the list and can be set for a new time. */
  skipped: boolean;
  installation: ReminderRecoveryInstallation | null;
}
export interface ScheduleJobView extends ScheduleJobRecord { reminder?: ScheduleReminderView }
/** Schedule owns reminder views, rescheduling and deletion; Runtime identity and the same-db wakeup port come from the Host. */
export function createScheduleReminderManagement(options: {
  db: ScheduleTaskDatabase; projectId: string;
  schedule: { get(jobId: string): ScheduleJobRecord | null; setEnabled(jobId: string, enabled: boolean, owner?: string): ScheduleJobRecord; register(input: ScheduleRegisterInput): ScheduleJobRecord;
    cancel(jobId: string, pluginId?: string): { cancelled: boolean } };
  currentInstallation(pluginId: string): ReminderRecoveryInstallation | null;
  now?(): number;
}) {
  const { db, schedule } = options;
  const recordFor = (job: ScheduleJobRecord): ScheduleReminder | null => {
    const row = db.prepare("SELECT id FROM schedule_plugin_reminders WHERE json_extract(record_json, '$.jobId') = ?")
      .get(job.job_id) as { id: string } | undefined;
    const record = row ? getScheduleReminder(db, row.id) : null;
    return record?.jobOwner === job.plugin_id ? record : null;
  };
  const mustSkipped = (jobId: string) => {
    const job = schedule.get(jobId), record = job && recordFor(job);
    if (!job || !record) throw scheduleErrors.job_not_found("Reminder not found", { key: "schedule.error.reminder-missing" });
    return { job, record };
  };
  const view = (job: ScheduleJobRecord): ScheduleJobView => {
    const record = recordFor(job);
    if (!record) return job;
    const installation = options.currentInstallation(record.pluginId);
    return { ...job, reminder: { text: record.text, plugin_id: record.pluginId, plugin_title: record.pluginTitle,
      skipped: Boolean(record.skippedAt), installation } };
  };
  return {
    view,
    assertCanEnable(job: ScheduleJobRecord): void {
      const record = recordFor(job);
      // Its time is over: turned back on it would sit on a past time and never ring. A new time comes only through `reschedule`.
      if (record?.skippedAt) throw scheduleErrors.job_invalid("Skipped reminder needs a new time", { key: "schedule.error.reminder-skipped" });
    },
    /** Sets a skipped one-time reminder for a new time: it is on again, and no longer marked skipped. */
    reschedule(input: RescheduleScheduleReminderInput): ScheduleJobView {
      return db.transaction(() => {
        const { job, record } = mustSkipped(input.job_id);
        if (!record.skippedAt) throw scheduleErrors.job_invalid("Only skipped reminders can be rescheduled", { key: "schedule.error.reminder-not-skipped" });
        const due = reminderDueAt(input.at, options.now?.() ?? Date.now());
        const { skippedAt: _skipped, ...kept } = record;
        db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...kept, at: due }), record.id);
        return view(schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref,
          title: job.title, due_at: due, recurrence: { kind: "once" } }));
      }).immediate();
    },
    /** Deletes a skipped reminder from Schedule's list, on the same path as its plugin's own cancel. Only a skipped one: it will not ring again. */
    remove(input: DeleteReminderInput): { deleted: true } {
      return db.transaction(() => {
        const { record } = mustSkipped(input.job_id);
        if (!record.skippedAt) throw scheduleErrors.job_invalid("Only skipped reminders can be deleted here", { key: "schedule.error.reminder-still-scheduled" });
        cancelReminderRecord(db, schedule, record);
        return { deleted: true as const };
      }).immediate();
    },
  };
}
export type ScheduleReminderManagement = ReturnType<typeof createScheduleReminderManagement>;

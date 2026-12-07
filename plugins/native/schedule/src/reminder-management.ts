import type { ScheduleJobRecord, ScheduleRegisterInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import { scheduleErrors } from "./error.js";
import { cancelReminderRecord, getScheduleReminder, reminderDueAt, type ScheduleReminder } from "./reminders.js";
import type { ScheduleTaskDatabase } from "./tasks.js";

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
/** A new time for a skipped one-time reminder: an instant with its time zone, not past, within a year. */
export interface RescheduleScheduleReminderInput { job_id: string; at: string }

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
      if (record?.skippedAt) throw scheduleErrors.job_invalid("这条提醒已跳过，请给它重新定时", undefined, { key: "schedule.error.reminder-skipped" });
    },
    /** Sets a skipped one-time reminder for a new time: it is on again, and no longer marked skipped. */
    reschedule(input: RescheduleScheduleReminderInput): ScheduleJobView {
      return db.transaction(() => {
        const job = schedule.get(input.job_id), record = job && recordFor(job);
        if (!job || !record) throw scheduleErrors.job_not_found("这条提醒已不存在，请刷新列表", undefined, { key: "schedule.error.reminder-missing" });
        if (!record.skippedAt) throw scheduleErrors.job_invalid("这条提醒没有跳过，不用重新定时", undefined, { key: "schedule.error.reminder-not-skipped" });
        const due = reminderDueAt(input.at, options.now?.() ?? Date.now());
        const { skippedAt: _skipped, ...kept } = record;
        db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...kept, at: due }), record.id);
        return view(schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref,
          title: job.title, due_at: due, recurrence: { kind: "once" } }));
      }).immediate();
    },
    /** Deletes a skipped reminder from Schedule's list, on the same path as its plugin's own cancel. Only a skipped one: it will not ring again. */
    remove(input: { job_id: string }): { deleted: true } {
      return db.transaction(() => {
        const job = schedule.get(input.job_id), record = job && recordFor(job);
        if (!job || !record) throw scheduleErrors.job_not_found("这条提醒已不存在，请刷新列表", undefined, { key: "schedule.error.reminder-missing" });
        if (!record.skippedAt) throw scheduleErrors.job_invalid("这条提醒还会按时提醒，不能在这里删除", undefined, { key: "schedule.error.reminder-still-scheduled" });
        cancelReminderRecord(db, schedule, record);
        return { deleted: true as const };
      }).immediate();
    },
  };
}
export type ScheduleReminderManagement = ReturnType<typeof createScheduleReminderManagement>;

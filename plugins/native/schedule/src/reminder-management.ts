import type { ScheduleJobRecord, ScheduleRegisterInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import { scheduleErrors } from "./error.js";
import { cancelReminderRecord, getScheduleReminder, makeRoomForReminder, reminderDueAt, type ScheduleReminder } from "./reminders.js";
import type { ScheduleTaskDatabase } from "./tasks.js";

/** Resolved by the Host from Runtime, never from a request's claimed installation. */
export interface ReminderRecoveryInstallation {
  installation_id: string; generation: string; title: string; version: string; publisher: string;
}
export interface ScheduleReminderView {
  text: string; plugin_id: string; plugin_title: string; needs_confirmation: boolean;
  /** A one-time reminder that was missed and skipped: it stays on the list and can be set for a new time. */
  skipped: boolean;
  installation: ReminderRecoveryInstallation | null;
}
export interface ScheduleJobView extends ScheduleJobRecord { reminder?: ScheduleReminderView }
export interface RecoverScheduleReminderInput {
  job_id: string; expected_installation_id: string; expected_generation: string;
}
/** A new time for a skipped one-time reminder: an instant with its time zone, not past, within a year. */
export interface RescheduleScheduleReminderInput { job_id: string; at: string }

/** Schedule owns recovery decisions; Runtime identity and the same-db wakeup port are supplied by the Host. */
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
  const matches = (record: ScheduleReminder, installation: ReminderRecoveryInstallation | null) =>
    !!installation && record.installationId === installation.installation_id && record.installationGeneration === installation.generation;
  /** The one test for "confirm the current plugin first": the view, `recover` and `reschedule` all read it. */
  const needsConfirmation = (job: ScheduleJobRecord, record: ScheduleReminder, installation: ReminderRecoveryInstallation | null) =>
    !matches(record, installation) || "authorization" in job && job.authorization === "needs_confirmation";
  const view = (job: ScheduleJobRecord): ScheduleJobView => {
    const record = recordFor(job);
    if (!record) return job;
    const installation = options.currentInstallation(record.pluginId);
    return { ...job, reminder: { text: record.text, plugin_id: record.pluginId, plugin_title: record.pluginTitle,
      needs_confirmation: needsConfirmation(job, record, installation),
      skipped: Boolean(record.skippedAt), installation } };
  };
  return {
    view,
    assertCanEnable(job: ScheduleJobRecord): void {
      const record = recordFor(job);
      // Its time is over: turned back on it would sit on a past time and never ring. A new time comes only through `reschedule`.
      if (record?.skippedAt) throw scheduleErrors.job_invalid("这条提醒已跳过，请给它重新定时", undefined, { key: "schedule.error.reminder-skipped" });
      if (record && !matches(record, options.currentInstallation(record.pluginId))) {
        throw scheduleErrors.job_invalid("请先在提醒详情确认当前插件，再恢复这条提醒", undefined, { key: "schedule.error.reminder-confirm-restore" });
      }
    },
    recover(input: RecoverScheduleReminderInput): ScheduleJobView {
      return db.transaction(() => {
        const job = schedule.get(input.job_id), record = job && recordFor(job);
        if (!job || !record) throw scheduleErrors.job_not_found("这条提醒已不存在，请刷新列表", undefined, { key: "schedule.error.reminder-missing" });
        const installation = options.currentInstallation(record.pluginId);
        if (!installation) throw scheduleErrors.job_invalid("请先安装并启用对应插件，再刷新查看当前安装", undefined, { key: "schedule.error.plugin-install-first" });
        if (installation.installation_id !== input.expected_installation_id || installation.generation !== input.expected_generation) {
          throw scheduleErrors.job_invalid("插件安装已变更，请刷新查看并重新确认", undefined, { key: "schedule.error.plugin-changed" });
        }
        // A repeated confirmation must not undo a later pause or rearm a consumed one-shot job.
        if (!needsConfirmation(job, record, installation)) return view(job);
        // The reminder being handed over may already count toward this installation: it makes room only for itself, never by deleting itself.
        makeRoomForReminder(db, schedule, record.pluginId, installation.installation_id, installation.generation, record.id);
        db.prepare("UPDATE schedule_plugin_reminders SET installation_id = ?, record_json = ? WHERE id = ?")
          .run(installation.installation_id, JSON.stringify({ ...record, installationId: installation.installation_id, installationGeneration: installation.generation }), record.id);
        const enabled = schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref,
          title: job.title, due_at: job.next_due_at, recurrence: job.recurrence });
        // A skipped reminder is handed over and stays skipped: its time is over, and it comes again only once it is set for a new one.
        return view(record.skippedAt ? schedule.setEnabled(enabled.job_id, false, job.plugin_id) : enabled);
      }).immediate();
    },
    /** Sets a skipped one-time reminder for a new time: it is on again, and no longer marked skipped. */
    reschedule(input: RescheduleScheduleReminderInput): ScheduleJobView {
      return db.transaction(() => {
        const job = schedule.get(input.job_id), record = job && recordFor(job);
        if (!job || !record) throw scheduleErrors.job_not_found("这条提醒已不存在，请刷新列表", undefined, { key: "schedule.error.reminder-missing" });
        if (!record.skippedAt) throw scheduleErrors.job_invalid("这条提醒没有跳过，不用重新定时", undefined, { key: "schedule.error.reminder-not-skipped" });
        // A new time is not a confirmation: a stale binding is handed over only through `recover`, which the person confirms.
        if (needsConfirmation(job, record, options.currentInstallation(record.pluginId))) throw scheduleErrors.job_invalid("请先在提醒详情确认当前插件，再重新定时", undefined, { key: "schedule.error.reminder-confirm-reschedule" });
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

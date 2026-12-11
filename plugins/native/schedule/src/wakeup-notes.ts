import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * What Schedule's own wakeups answer as their detail: a code, put into words only when shown, in the reader's language (plugins-10).
 * Another plugin's wakeup answers in its own words, which are shown as given.
 */
export function scheduleWakeupNoteText(detail: string): string {
  switch (detail) {
    case "ok": return uiText.text("schedule.wakeup.ok");
    case "awaiting-input": return uiText.text("schedule.wakeup.awaiting-input");
    case "awaiting-review": return uiText.text("schedule.wakeup.awaiting-review");
    case "important": return uiText.text("schedule.wakeup.important");
    case "missed": return uiText.text("schedule.wakeup.missed");
    case "task_stopped": return uiText.text("schedule.wakeup.task-stopped");
    case "reminder_cancelled": return uiText.text("schedule.wakeup.reminder-cancelled");
    case "delivered_to_inbox": return uiText.text("schedule.wakeup.delivered-to-inbox");
    case "plugin_not_running": return uiText.text("schedule.wakeup.plugin-not-running");
    case "operation_cancelled": return uiText.text("schedule.wakeup.operation-cancelled");
    case "operation_inactive": return uiText.text("schedule.wakeup.operation-inactive");
    case "already_handled": return uiText.text("schedule.wakeup.already-handled");
    case "skipped": return uiText.text("schedule.wakeup.skipped");
    case "executor_not_ready": return uiText.text("schedule.wakeup.executor-not-ready");
    case "result_unknown": return uiText.text("schedule.wakeup.result-unknown");
    case "run_failed": return uiText.text("schedule.wakeup.run-failed");
    case "ran_to_inbox": return uiText.text("schedule.wakeup.ran-to-inbox");
    case "ran": return uiText.text("schedule.wakeup.ran");
    default: return detail;
  }
}

import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantWords } from "../assistant/assistant-errors.js";
import type { PartitionReminder } from "../partition-plugin-scope.js";
import type { PersonNotices } from "./person-notices.js";

/**
 * A reminder a plugin raised when its due entry fell due in one partition (batch 108): told once for the entry and its time, whichever
 * device or wake raised it. False when it was told before.
 */
export function tellReminder(notices: PersonNotices, reminder: PartitionReminder, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): boolean {
  // The entry's name as the person wrote it, kept whole (decision 91); a page shortens a long one on screen only.
  const { title } = reminder;
  const key = reminder.interrupted
    ? (reminder.late ? "workbench.assistant-notice.reminder-interrupted-missed" : "workbench.assistant-notice.reminder-interrupted")
    : (reminder.late ? "workbench.assistant-notice.reminder-missed" : "workbench.assistant-notice.reminder");
  return notices.remind(reminder, { kind: "reminder", work_title: reminder.source_title,
    reminder_source: { plugin_id: reminder.plugin_id, install_id: reminder.install_id },
    text: assistantWords(key, { source: reminder.source_title, at: dateArg(reminder.due_at, "time", { time_zone: timeZone }), title }),
    ...(reminder.open ? { open: { surface: reminder.open.surface, id: reminder.open.id, title, project_id: reminder.partition_id } } : {}) },
  `${reminder.entry_key}@${reminder.due_at}`);
}

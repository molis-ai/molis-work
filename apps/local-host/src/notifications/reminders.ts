import { dateArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PartitionReminder } from "../partition-plugin-scope.js";
import type { PersonNotices } from "./person-notices.js";

/** What the line under a reminder says, by whether its time had passed and whether the computer was asleep or off meanwhile. */
const DETAIL = {
  due: "workbench.notification.reminder-due", missed: "workbench.notification.reminder-missed",
  interrupted: "workbench.notification.reminder-interrupted", "interrupted-missed": "workbench.notification.reminder-interrupted-missed",
} as const;

/**
 * A reminder a plugin raised when its due entry fell due in one partition (batch 108): told once for the entry and its time, whichever
 * device or wake raised it. False when it was told before.
 */
export function tellReminder(notices: PersonNotices, reminder: PartitionReminder, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): boolean {
  const key = reminder.interrupted ? (reminder.late ? "interrupted-missed" : "interrupted") : (reminder.late ? "missed" : "due");
  // The entry's name as the person wrote it, kept whole (decision 91); a page shortens a long one on screen only.
  return notices.remind(reminder, { text: { literal: reminder.title }, detail: { owner: "workbench", key: DETAIL[key], args: textArgs({ at: dateArg(reminder.due_at, "time", { time_zone: timeZone }) }) },
    ...(reminder.open ? { open: { surface: reminder.open.surface, id: reminder.open.id, title: reminder.title, project_id: reminder.partition_id } } : {}) },
  `reminder:${reminder.entry_key}@${reminder.due_at}`);
}

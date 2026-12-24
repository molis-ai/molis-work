import { REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { dateArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PartitionReminder } from "../partition-plugin-scope.js";
import { type NoticeSource, type PersonNotices, withPersonNotices } from "./person-notices.js";

/** What the line under a reminder says, by whether its time had passed and whether the computer was asleep or off meanwhile. */
const DETAIL = {
  due: "workbench.notification.reminder-due", missed: "workbench.notification.reminder-missed",
  interrupted: "workbench.notification.reminder-interrupted", "interrupted-missed": "workbench.notification.reminder-interrupted-missed",
} as const;
/** The kind of a reminder time in an overview, which a plugin that keeps one has by itself. */
const REMINDER = { channel_id: REMINDER_CHANNEL_ID, recommended: "strong" } as const;

/** The keys of what one due entry said, one for each of its times; the entry's own key is quoted, so none begins another. */
const keysOf = (source: PartitionReminder["source"], entryKey = "") => `reminder:${source}:${entryKey && `${JSON.stringify(entryKey)}@`}`;

/**
 * A reminder a plugin raised when its due entry fell due in one partition (batch 108): told once for the entry and its time, whichever
 * device or wake raised it. False when it was told before.
 */
export function tellReminder(notices: PersonNotices, reminder: PartitionReminder, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): boolean {
  const key = reminder.interrupted ? (reminder.late ? "interrupted-missed" : "interrupted") : (reminder.late ? "missed" : "due");
  // The entry's name as the person wrote it, kept whole (decision 91); a page shortens a long one on screen only.
  return notices.say(reminder, reminder.channel ?? REMINDER, { text: { literal: reminder.title },
    detail: reminder.body ?? { owner: "workbench", key: DETAIL[key], args: textArgs({ at: dateArg(reminder.due_at, "time", { time_zone: timeZone }) }) },
    // Without an object to open, the plugin's page is where it is.
    open: { surface: reminder.open?.surface ?? reminder.plugin_id, ...(reminder.open ? { id: reminder.open.id, title: reminder.title } : {}), project_id: reminder.partition_id } },
  keysOf(reminder.source, reminder.entry_key) + reminder.due_at).outcome !== "same";
}

type Owner = Pick<NoticeSource, "plugin_id" | "partition_id">;
const over = (home: string, run: (notices: PersonNotices) => void): boolean => {
  // Taking down what was told is a projection of the time that went: it cannot fail the write that moved it.
  try { withPersonNotices(home, false, run); return true; } catch (error) { hostLog.warn("notifications", "reminder_not_settled", error); return false; }
};

/** A plugin cancelled its own entry, or moved it to `dueAt`: what the entry said at another time is over. */
export function ownReminderMoved(home: string, { plugin_id, partition_id }: Owner, entryKey: string, dueAt?: string): void {
  const key_prefix = keysOf("plugin", entryKey);
  over(home, notices => { notices.all.close({ owner_id: plugin_id, partition_id, key_prefix, ...(dueAt === undefined ? {} : { keep_prefix: key_prefix + dueAt }) }, "over"); });
}

/** A plugin's overview was read again: what was told for a row that has lost its reminder time, or has another, is over. False when that could not be done now. */
export function overviewRemindersRead(home: string, { plugin_id, partition_id }: Owner, timeOf: (entryKey: string) => string | null): boolean {
  return over(home, ({ all }) => {
    const prefix = keysOf("overview");
    for (const told of all.standing(plugin_id, prefix)) {
      if (told.partition_id !== partition_id) continue;
      const at = told.key.lastIndexOf("@"), now = timeOf(JSON.parse(told.key.slice(prefix.length, at)) as string);
      if (now === null || Date.parse(now) !== Date.parse(told.key.slice(at + 1))) all.close({ notification_id: told.notification_id }, "over");
    }
  });
}

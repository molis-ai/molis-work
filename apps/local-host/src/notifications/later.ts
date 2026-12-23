import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTIFICATION_LATER_CHANGED, type NotificationLater } from "@molis-ai/molis-work-contracts/services/notifications";
import { attachPlatformDue, platformDueEntries } from "../partition-platform-services.js";
import { withPersonNotices } from "./person-notices.js";

/** What the person put off to a time is kept in the platform's one registry of times. */
const OWNER = "system.notifications";

/** Keeps the time something comes back at, or lets go of it: it comes back by itself only when it was put off to a time. */
export function keepLater(home: string, partitionId: string | null, notificationId: string, until: NotificationLater | null): void {
  const due = platformDueEntries(home, OWNER), partition = partitionId ?? PERSONAL_SPACE_PROJECT_ID;
  if (until === null || until === NOTIFICATION_LATER_CHANGED) due.cancel(partition, notificationId);
  else due.register(partition, { entry_key: notificationId, due_at: until });
}

/** Brings back what was put off when its time comes. A time that passed while nothing ran brings it back to the list, without a banner. */
export function bringBackWhenDue(home: string): () => void {
  const { cancel } = platformDueEntries(home, OWNER);
  return attachPlatformDue(home, OWNER, {
    async due(entry) { withPersonNotices(home, false, notices => notices.all.comeBack(entry.entry_key)); },
    missed(entries) {
      withPersonNotices(home, false, notices => {
        for (const entry of entries) { notices.all.comeBack(entry.entry_key, true); cancel(entry.partition_id, entry.entry_key); }
      });
    },
  });
}

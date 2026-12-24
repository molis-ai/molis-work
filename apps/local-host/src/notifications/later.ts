import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTIFICATION_LATER_CHANGED, type NotificationLater } from "@molis-ai/molis-work-contracts/services/notifications";
import { hostLog } from "@molis-ai/molis-work-host-base";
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

/**
 * Brings back what was put off when its time comes. The registry only says when to look: which times have come is read from what was put
 * off, so one put off again waits for its new time, and one whose time passed in a process that knew nothing of it is found at the start.
 */
export function bringBackWhenDue(home: string): () => void {
  const look = () => { withPersonNotices(home, false, notices => notices.all.comeBackDue()); };
  const detach = attachPlatformDue(home, OWNER, { async due() { look(); }, missed: look });
  try { look(); } catch (error) { hostLog.warn("notifications", "put_off_not_read", error); }
  return detach;
}

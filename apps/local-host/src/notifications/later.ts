import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTIFICATION_LATER_CHANGED, type NotificationLater, type NotificationPutOff } from "@molis-ai/molis-work-contracts/services/notifications";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { attachPlatformDue, platformDueEntries } from "../partition-platform-services.js";
import { PLATFORM } from "./kinds.js";
import { withPersonNotices } from "./person-notices.js";

/** What the person put off to a time is kept in the platform's one registry of times. */
const OWNER = "system.notifications";

/** Keeps the time something comes back at, or lets go of it: it comes back by itself only when it was put off to a time. */
export function keepLater(home: string, partitionId: string | null, notificationId: string, until: NotificationLater | null): void {
  const due = platformDueEntries(home, OWNER), partition = partitionId ?? PERSONAL_SPACE_PROJECT_ID;
  if (until === null || until === NOTIFICATION_LATER_CHANGED) due.cancel(partition, notificationId);
  else due.register(partition, { entry_key: notificationId, due_at: until });
}

/** Puts one thing that waits in this space off, with what was told about it: the page's own way, and the Assistant's once the person has confirmed it. */
export function putOffWaiting(home: string, partitionId: string | null, one: Omit<NotificationPutOff, "partition_id">, also: readonly string[]): void {
  withPersonNotices(home, true, ({ all }) => keepLater(home, partitionId, all.putOff({ owner_id: PLATFORM }, { ...one, partition_id: partitionId }, also), one.until));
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

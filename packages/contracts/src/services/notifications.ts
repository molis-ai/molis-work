import type { NotificationLevel } from "../platform/notifications.js";

/**
 * The person's notifications (`horizontal/notifications`, 125-3a): one record per occurrence, whoever it came from. The owner is the
 * Host's stamp from the trusted context: a plugin's UUID, or a part of the platform (`system.*`).
 */
export interface NotificationOccurrence<Content extends object> {
  readonly owner_id: string;
  /** The installation that said it, for a plugin: its notifications go when its data goes. */
  readonly install_id?: string;
  /** The space it happened in; null when it belongs to none, such as a connection. */
  readonly partition_id: string | null;
  readonly channel_id: string;
  /** The level its kind starts at, as the owner declares it; what the person chose for the kind comes before it. */
  readonly recommended: NotificationLevel;
  /** This one occurrence, unique for the owner in the space. */
  readonly key: string;
  readonly content: Content;
  /** The conversation it is about. */
  readonly work_id?: string;
  /** The object it opens. */
  readonly object_id?: string;
  /** The person is asked for something and it goes on waiting for them: it does not grow old, and ends only when it is over. */
  readonly waits?: boolean;
}

/** `new`: not seen yet; `seen`: opened, or looked at where it happened; `removed`: put away by the person; `over`: no longer stands. */
export type NotificationState = "new" | "seen" | "removed" | "over";

export interface NotificationRecord<Content extends object> extends Omit<NotificationOccurrence<Content>, "recommended"> {
  readonly notification_id: string;
  readonly state: NotificationState;
  /** How it is shown: the lower of the level it arrived at and the one the person has chosen since. */
  readonly level: NotificationLevel;
  /** When it last arrived: first said, or said again in other words. */
  readonly arrived_at: string;
}

/** `new`: first said; `changed`: said again in other words, so unseen again; `same`: said before, nothing changed. */
export interface NotificationReceipt {
  readonly notification_id: string;
  readonly outcome: "new" | "changed" | "same";
}

/** Which notifications an owner or the person means. A space left out means every space. */
export type NotificationTarget =
  | { readonly notification_id: string }
  | { readonly work_id: string; readonly channels?: readonly string[] }
  | { readonly owner_id: string; readonly partition_id?: string | null; readonly object_id: string }
  | { readonly owner_id: string; readonly partition_id?: string | null; readonly key_prefix: string; readonly keep_prefix?: string };

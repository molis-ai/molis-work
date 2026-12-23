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
  /** When it last arrived: first said, said again in other words, or back after the person put it off. */
  readonly arrived_at: string;
  /** It has just arrived at the strongest level and no window has shown its banner yet. */
  readonly banner_due: boolean;
}

/** One kind of notification, by who says it. */
export interface NotificationKindRef {
  readonly owner_id: string;
  readonly channel_id: string;
}

/** The level the person chose for a kind. */
export interface NotificationChoice extends NotificationKindRef { readonly level: NotificationLevel }

/**
 * One of the person's quiet times. It holds back the banner alone: the list, the count and the marks go on as before. The platform
 * applies it exactly as written; no model reads it.
 */
export interface NotificationQuietRule {
  readonly rule_id: string;
  /** `places`: while one of these pages is in front; `pause`: until a time; `hours`: between two times of every day. */
  readonly kind: "places" | "pause" | "hours";
  /** For `places`: page ids of the workbench rail; none means every page. */
  readonly surfaces?: readonly string[];
  /** When a `pause` ends; a `places` rule may have one. */
  readonly until?: string;
  /** For `hours`: `HH:MM` on this computer's clock. `to` may be the next morning. */
  readonly from?: string;
  readonly to?: string;
  /** Kinds that show their banner all the same. */
  readonly except: readonly NotificationKindRef[];
  /** How the person put it, when they did; shown back to them, never read. */
  readonly label?: string;
  readonly enabled: boolean;
  readonly created_at: string;
}

/** Until when something is put off: a time, or `changed`, when there is something new about it. */
export type NotificationLater = string;
export const NOTIFICATION_LATER_CHANGED = "changed";

/** Something waiting for the person that they put off from where it waits. It stays put off while `mark`, which says how it stands, is the same. */
export interface NotificationPutOff {
  readonly object_id: string;
  readonly mark: string;
  readonly until: NotificationLater;
}

/** A page of the person's earlier notifications. */
export interface NotificationPage<Content extends object> {
  readonly items: readonly NotificationRecord<Content>[];
  readonly next_cursor: string | null;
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

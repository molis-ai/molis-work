import type { NotificationLevel, PluginNotificationReceipt } from "../platform/notifications.js";
import type { OwnedTextRef } from "../platform/ui-surface-types.js";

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
  /** Its owner says all that stands each time: said again after it was over, it stands again. */
  readonly stands?: boolean;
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
  readonly partition_id: string | null;
  readonly object_id: string;
  readonly mark: string;
  readonly until: NotificationLater;
}

/** A page of the person's earlier notifications. */
export interface NotificationPage<Content extends object> {
  readonly items: readonly NotificationRecord<Content>[];
  readonly next_cursor: string | null;
}

/** The same answer a plugin gets. */
export type NotificationReceipt = PluginNotificationReceipt;

/** Which notifications an owner or the person means. A space left out means every space. */
export type NotificationTarget =
  | { readonly notification_id: string }
  | { readonly work_id: string; readonly channels?: readonly string[] }
  | { readonly owner_id: string; readonly partition_id?: string | null; readonly object_id: string; readonly key_prefix?: string; /** The ids of those that still stand. */ readonly keep?: readonly string[] }
  | { readonly owner_id: string; readonly partition_id?: string | null; readonly channel_id?: string; readonly key_prefix: string; readonly keep_prefix?: string };

/** A notification as the person's own page shows it. `off` is shown nowhere, `silent` only marks the place it opens. */
export interface PersonNotification extends NotificationKindRef {
  readonly notification_id: string;
  readonly partition_id: string | null;
  readonly level: Exclude<NotificationLevel, "off">;
  readonly unseen: boolean;
  /** The person is asked for something: it counts until that is done, seen or not. */
  readonly waits?: true;
  readonly arrived_at: string;
  /** Who says it and which kind it is, in the reader's language. */
  readonly from: string;
  readonly kind?: string;
  /** The project it was said in, by its name. None for the person's own space, which has no name of its own, and for what is about no space. */
  readonly space?: string;
  readonly text: OwnedTextRef;
  readonly detail?: OwnedTextRef;
  /** Where it goes: the conversation, the object on a plugin's page (that page alone without an `id`), or a settings address. */
  readonly work_id?: string;
  readonly open?: { readonly surface: string; readonly id?: string; readonly title?: string; readonly project_id: string | null };
  /** A same-origin path under `/settings/` or a project's settings, checked by the Host when it is written and by the page before it opens it. */
  readonly settings_path?: string;
  /** The approvals it is about that still wait, by their ids: the page finds the task that asks for them. */
  readonly asks?: readonly string[];
  /** This window may show its banner, once it has claimed it. */
  readonly banner: boolean;
  /** It would, but for a quiet time that holds it back on every page now. */
  readonly held?: true;
  /** Pages of the workbench rail on which a quiet time holds its banner back. The Host does not know which one is in front: the window sees to it. */
  readonly quiet_on?: readonly string[];
}

/** What the badge counts: what interrupts the person, until it is seen, or done when it waits for them. */
export const countsOnBadge = ({ level, unseen, waits }: Pick<PersonNotification, "level" | "unseen" | "waits">): boolean => level === "strong" && (unseen || waits === true);

/**
 * What the desktop shell shows through the system (125-3b): the same count and the same banners the pages have, in the reader's language. The
 * shell adds nothing of its own to it and claims a banner as a window does.
 */
export interface SystemNotifications {
  readonly badge: number;
  /** Those still to be looked at: what the system shows of any other is taken down. */
  readonly standing: readonly string[];
  /** Banners no window took in the time it had for it. */
  readonly banners: readonly { readonly notification_id: string; readonly partition_id: string | null; readonly title: string; readonly subtitle: string; readonly body: string }[];
  /** One has just arrived and a window may still take it: ask again after this long. */
  readonly again_ms?: number;
}

/** What the page's one read of what waits on the person carries of the notifications. */
export interface PersonNotifications {
  readonly items: readonly PersonNotification[];
  /** What is put off where it waits. */
  readonly put_off: readonly NotificationPutOff[];
  /** The pause that is on now. */
  readonly paused?: { readonly rule_id: string; readonly until: string };
}

/** The kinds one owner has, named in the reader's language. */
export interface NotificationKindGroup {
  readonly owner_id: string;
  readonly name: string;
  /** A plugin's kinds; the others are the platform's own. */
  readonly plugin?: "on" | "off";
  /** Installed by the person within the last day. */
  readonly added?: true;
  readonly kinds: readonly { readonly channel_id: string; readonly name: string; readonly description: string; readonly recommended: NotificationLevel }[];
}

/** Settings › Notifications. */
export interface NotificationSettings {
  readonly groups: readonly NotificationKindGroup[];
  readonly choices: readonly NotificationChoice[];
  readonly quiet: readonly NotificationQuietRule[];
  /** The pages a quiet time can name. */
  readonly pages: readonly { readonly page_id: string; readonly label: string }[];
}

/** A quiet time as the person asks for it. */
export type NotificationQuietInput = Partial<Pick<NotificationQuietRule, "surfaces" | "until" | "from" | "to" | "except" | "label" | "enabled">> & Pick<NotificationQuietRule, "kind">;

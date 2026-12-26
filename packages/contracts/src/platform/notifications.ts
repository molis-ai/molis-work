import type { TextRef } from "./ui-surface-types.js";

/**
 * Notifications as one capability of the platform (125-3a). A plugin declares the kinds it has (`notifications.channels` in its
 * Manifest) and says when something happened and when it is over. The person decides, kind by kind, how each one reaches them; the
 * level a plugin recommends holds only until they choose. The platform declares its own kinds in the same shape.
 */

/**
 * How a kind reaches the person, from most to least; each level also does what the ones after it do, except `off`. `strong` shows a
 * banner and counts on the badge, `gentle` goes to their list of notifications, `silent` marks the icon of the place it opens, `off`
 * shows nothing.
 */
export const NOTIFICATION_LEVELS = ["strong", "gentle", "silent", "off"] as const;
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];

/**
 * The kind a plugin has without declaring it once it keeps reminder times in its overview (`remind_at`): a reminder whose time has come. Its
 * words and level are the platform's, so a plugin that only keeps those declares nothing, and none may declare a kind of this name.
 */
export const REMINDER_CHANNEL_ID = "reminder";

/** One kind of notification, as its owner declares it. */
export interface NotificationChannelDeclaration {
  /** Stable within the owner: lower-case letters, digits and `-`, starting with a letter. The person's choice is kept under it. */
  readonly channel_id: string;
  /** The kind's name in the settings, one line. */
  readonly name: string;
  /** Localized name; falls back to `name`. */
  readonly name_text?: TextRef;
  /** One line saying when it is sent, so the person knows what they are choosing for. */
  readonly description: string;
  /** Localized description; falls back to `description`. */
  readonly description_text?: TextRef;
  /** The level it starts at. A notification never carries a level of its own. */
  readonly recommended: NotificationLevel;
}

/** `notifications` in a plugin's Manifest. */
export interface PluginNotificationsDeclaration {
  readonly channels: readonly NotificationChannelDeclaration[];
}

/** What a plugin says when something happened. Who says it, and that it is at the level the person chose, is the platform's word. */
export interface PluginNotificationPost {
  /** One of the kinds this plugin's Manifest declares. */
  readonly channel_id: string;
  /**
   * This one occurrence, unique for the plugin in its partition; the next occurrence has another key. The same key with the same words
   * changes nothing; with other words it is unseen again, without a second banner.
   */
  readonly key: string;
  /** The person's own words are given as they are; the plugin's sentence as a reference to its dictionary, so it follows the language. */
  readonly title: string | TextRef;
  readonly body?: string | TextRef;
  /** The object it opens: the page of a plugin enabled in this partition, the object's id there, and its name, which its tab carries. */
  readonly open?: { readonly surface: string; readonly id: string; readonly title: string };
  /**
   * The person is asked for something, and what it is about goes on only once they have done it. It counts until then, also when they have
   * seen it, and does not leave their list by itself: `settle` takes it down, so it needs `open`. News, however urgent, does not wait.
   */
  readonly waits?: true;
}

/** What is over: every notification of this plugin about one object, whichever kind it was, or only those said under certain keys. */
export interface PluginNotificationSettle {
  /** The object's id, as given in `open.id`. A notification sent without `open` is about no object and is not reached this way. */
  readonly id: string;
  /** Only those whose `key` begins so: one thing about the object is over, and what else was said about it stands. */
  readonly key_prefix?: string;
}

/** `new`: first said; `changed`: said again in other words, so unseen again; `same`: said before, nothing changed. */
export interface PluginNotificationReceipt {
  readonly notification_id: string;
  readonly outcome: "new" | "changed" | "same";
}

/**
 * `services.notifications`: what this plugin tells the person, straight into their notifications. `send` is called in one of the plugin's own
 * concurrent actions or jobs that declares `notifications:write`, after the business record is committed: a plugin that must not lose one
 * keeps what it still has to say with that record, and says it again after a stop (the same key says nothing twice).
 */
export interface PluginNotificationClient {
  send(input: PluginNotificationPost): Promise<PluginNotificationReceipt>;
  /**
   * Over: what this plugin said about the object, its reminders included, is taken down wherever it stands. Any call of the plugin's own that
   * may write can do it, so the action that deletes the object does, with no permission of its own. It counts from when it is called: a `send`
   * called before it is taken down too, though still on its way; something new said after it stands.
   */
  settle(target: PluginNotificationSettle): Promise<void>;
}

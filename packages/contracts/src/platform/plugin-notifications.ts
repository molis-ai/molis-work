import { objectSchema as closed } from "./object-schema.js";
import type { PluginDatabaseTransaction } from "./plugin-database.js";

export interface PluginNotificationInput {
  /** Stable within this installation. Repeating it refers to the same delivered item. */
  key: string;
  title: string;
  summary: string;
  body: string;
  /** Optional navigation to an installed plugin in this project; it never changes the notification's owner. */
  open_plugin_id?: string;
}

export interface PluginNotificationReceipt {
  /** The notification as the platform keeps it: stable for the same sender installation, generation and `key`. */
  readonly notification_id: string;
  readonly created: boolean;
  /** Await after commit, within the originating concurrent action or retained job: it hands the notification to the project's receiver, if there is one now. */
  settle(): Promise<void>;
}

/**
 * Notifications queued for the project's receiver (`notifications.receive`, D6-2).
 * - `send`: for partition-DB plugins (113-4) — the plugin records pending notification intent in its own WAL DB first, commits, then calls
 *   `send(input)` post-commit; the platform re-checks authority (`C-09`), enqueues into the project notification queue, and flushes.
 * - `deliver`: legacy same-transaction helper for shared project-database plugins (retired with `databases.project`).
 */
export interface PluginNotificationClient {
  deliver(transaction: PluginDatabaseTransaction, input: PluginNotificationInput): PluginNotificationReceipt;
  send(input: PluginNotificationInput): Promise<Omit<PluginNotificationReceipt, "settle">>;
}

/**
 * What the platform sends the receiver action (`notifications.receive` in its Manifest): the notification and the installation that wrote it,
 * as the platform recorded them. The receiver reads who is calling from the call (`PLUGIN_NOTIFICATION_DELIVERY_ACTOR`, never from this input).
 */
export interface PluginNotificationDelivery {
  notification_id: string;
  sender_plugin_id: string;
  /** The sender's name as its Manifest gives it, for the source the receiver shows its notifications under. */
  sender_name: string;
  sender_install_id: string;
  sender_generation: string;
  key: string;
  title: string;
  summary: string;
  body: string;
  /** The plugin the notification opens, already checked to be the sender or one installed in the project. */
  open_plugin_id: string;
  /** When the sender wrote it, not when it was handed over. */
  created_at: string;
}

/** What the receiver answers: the item it kept for the notification and whether this delivery created it. */
export interface PluginNotificationDeliveryReceipt {
  item_id: string;
  created: boolean;
  /** The receiver kept the item, and judging it afterwards failed: the failure's code only, never its message or the notification's text. */
  judgment_error_code?: string;
}

/**
 * The only caller that may call a receiver action: the platform's notification service, as a workflow-audience call with this actor id. A
 * receiver refuses any other actor, so a workflow or an Agent that reaches the action cannot post a notification as another plugin.
 */
export const PLUGIN_NOTIFICATION_DELIVERY_ACTOR = "platform-notifications";

const text = { type: "string" } as const;
/**
 * The receiver's input and output, exactly (contract-design §2.1): a plugin takes the platform's notifications by an intake that accepts
 * `[{ kind: "notification" }]` on a project command whose only audience is `workflow`, and the SDK refuses any other shape.
 */
export const PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA = closed({
  notification_id: text, sender_plugin_id: text, sender_name: text, sender_install_id: text, sender_generation: text,
  key: text, title: text, summary: text, body: text, open_plugin_id: text, created_at: text,
});
export const PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA = closed({ item_id: { type: "string" }, created: { type: "boolean" }, judgment_error_code: text }, ["item_id", "created"]);

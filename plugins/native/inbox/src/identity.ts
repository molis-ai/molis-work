export const INBOX_PLUGIN_ID = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1";
/** Feed's `plugin_uuid`, as its Manifest declares it: Inbox calls Feed's actions by name (a plugin never imports another plugin's code). */
export const FEED_PLUGIN_ID = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
/** The first segment of Inbox's keys, declared in its Manifest's `ui.locales.text_prefix`. */
export const INBOX_TEXT_PREFIX = "inbox";
export const GOALS_PLUGIN_ID = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
export const INBOX_ORIGIN_SLOT = "inbox.origin";

// Where Inbox uses a judgment, and what a rule may answer there (M9, specs/plugin-specials-demotion): they live with the plugin that
// declares the use, not in the shared Functions contract. The string values are what saved rules and judgment records hold.
export const INBOX_NEXT_USE_ID = "inbox.next";
export const INBOX_DONE_OPTION_ID = "inbox.done";
export const INBOX_DISMISS_OPTION_ID = "inbox.dismiss";
export const INBOX_COMPOSE_OPTION_ID = "inbox.compose";
export const INBOX_VERIFY_OPTION_ID = "inbox.verify";
export const SYSTEM_INBOX_NEXT_FUNCTION_KEY = "system_pick_inbox_next";

export function defaultInboxNextOptionIds(active: boolean): string[] {
  return active ? [INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID] : [];
}

import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM } from "./kinds.js";
import { withPersonNotices } from "./person-notices.js";

/** What there is to tell of a conversation, each with its kind and its words, the last for one that has no name yet. */
export const NEWS = { asks: ["confirm", "workbench.assistant-notice.waiting-input", "workbench.assistant-notice.unnamed-waiting-input"], held: ["confirm", "workbench.assistant-notice.held", "workbench.assistant-notice.unnamed-held"],
  unfinished: ["stuck", "workbench.assistant-notice.failed", "workbench.assistant-notice.unnamed-failed"], done: ["done", "workbench.assistant-notice.completed", "workbench.assistant-notice.unnamed-completed"] } as const;

/** A name is its plugin's to give, at any length: a notice says it in one line. */
const NAME_CHARS = 120, shortName = (title: string): string => cutHead(title.replace(/\s+/gu, " ").trim(), NAME_CHARS);

/** Under what keys that a conversation of a plugin's own is told of, with whose it is. */
const OWN = "own:", ownKeys = (plugin_id: string) => `${OWN}${plugin_id}:`;

/** How long something stays worth telling with nobody here to tell it as it happened: over a long weekend. */
const LATE_NEWS_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * Tells the person what a part of a plugin's conversation comes to (agent-host `dispatch/news.ts`), whether a role or another plugin does it: in the
 * name of the plugin whose conversation handed it out, and opened there; and what a conversation of a plugin the platform answers for comes to, which is
 * its own (`of` and `part` are the same). Opened by what that plugin's page knows it by (`item_id`) or, without one, its id. Each once; null: what was
 * told of it is over. Nothing else says whether a question still stands: it does until this takes it down.
 *
 * One that was handed over is both: a part of whoever handed it, and the plugin's own that has it. Each side tells its share under keys of its own,
 * so neither takes back what the other told.
 */
export function tellPart(home: string, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }, of: { readonly id?: string; readonly title: string; readonly item_id?: string }, part: { readonly id: string; readonly title: string }, news: WorkExecutorNews | null, since?: string): void {
  const prefix = `${of.id === part.id ? ownKeys(plugin_id) : "part:"}${part.id}:`, once = news && prefix + news.key, kind = news && NEWS[news.what][0], item = of.item_id ?? of.id, title = shortName(kind === "confirm" && of.title || part.title);
  withPersonNotices(home, news !== null, notices => {
    notices.over("confirm", prefix, kind === "confirm" ? once! : undefined);
    // What came to be so with nobody here to tell it, too long ago by now, is not told anew; what was told of it stands.
    if (since !== undefined && Date.now() - Date.parse(since) > LATE_NEWS_MS) return;
    // An end is told once. A question is the conversation's, which the person knows, by the part's name while that has none; an exchange of their own in a part is that part's.
    if (news && kind && (kind === "confirm" || !notices.told(project_id, once!))) notices.raise(kind, project_id, { by: plugin_id, open: { surface: plugin_id, project_id, ...(item === undefined ? {} : { id: item, ...(of.title ? { title: of.title } : {}) }) },
      text: { owner: "workbench", ...(title ? { key: NEWS[news.what][1], args: textArgs({ title }) } : { key: NEWS[news.what][2] }) }, ...(news.said?.trim() ? { detail: { literal: news.said } } : {}) }, once!);
  });
}

/** How the last round of a conversation of a plugin's own ended is told no longer: another began, or the person put it away. */
export function endPassed(home: string, { plugin_id }: { readonly plugin_id: string }, { id }: { readonly id: string }): void {
  withPersonNotices(home, false, notices => { for (const ended of [NEWS.done[0], NEWS.unfinished[0]]) notices.over(ended, `${ownKeys(plugin_id)}${id}:`); });
}

/** What conversations of a plugin's own asked is asked no more where it is off, also what the person put off for later. */
export function ownAsksOver(home: string, isOff: (plugin_id: string, project_id: string) => boolean): void {
  withPersonNotices(home, false, notices => {
    for (const { key, partition_id } of notices.all.standing(PLATFORM, OWN)) if (partition_id !== null && isOff(key.slice(OWN.length, key.indexOf(":", OWN.length)), partition_id)) notices.over("confirm", key);
  });
}

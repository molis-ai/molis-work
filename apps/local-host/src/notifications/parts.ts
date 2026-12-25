import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withPersonNotices } from "./person-notices.js";

/** What there is to tell of a conversation, each with its kind and its words. */
export const NEWS = { asks: ["confirm", "workbench.assistant-notice.waiting-input"], held: ["confirm", "workbench.assistant-notice.held"],
  unfinished: ["stuck", "workbench.assistant-notice.failed"], done: ["done", "workbench.assistant-notice.completed"] } as const;

/**
 * Tells the person what a part of a plugin's conversation comes to (agent-host `dispatch/news.ts`), whether a role or another plugin does it: in the
 * name of the plugin whose conversation handed it out, and opened there, by what that plugin's page knows it by (`item_id`) or, without one, its page.
 * Each once; null: what was told of it is over. Nothing else says whether a question still stands: it does until this takes it down.
 */
export function tellPart(home: string, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }, of: { readonly title: string; readonly item_id?: string }, part: { readonly id: string; readonly title: string }, news: WorkExecutorNews | null): void {
  const prefix = `part:${part.id}:`, once = news && prefix + news.key, kind = news && NEWS[news.what][0];
  withPersonNotices(home, news !== null, notices => {
    notices.over("confirm", prefix, kind === "confirm" ? once! : undefined);
    // An end is told once. A question is the conversation's, which the person knows, by the part's name while that has none; an exchange of their own in a part is that part's.
    if (news && kind && (kind === "confirm" || !notices.told(project_id, once!))) notices.raise(kind, project_id, { by: plugin_id, open: { surface: plugin_id, project_id, ...(of.item_id === undefined ? {} : { id: of.item_id, ...(of.title ? { title: of.title } : {}) }) },
      text: { owner: "workbench", key: NEWS[news.what][1], args: textArgs({ title: kind === "confirm" && of.title || part.title }) } }, once!);
  });
}

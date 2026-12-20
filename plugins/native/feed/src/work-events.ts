import { FEED_PLUGIN_ID } from "./identity.js";
import { feedDisplayTitle } from "./display-title.js";
import { DEFAULT_CONNECTION_SERVICE_CATEGORY } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { defineWorkEventsAction, withinWorkEventWindow, assertWorkEventWindow, type WorkEvent, bindActionHandler, type ActionCallContext, type ActionSubject, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { categoryForSource, type ServiceCategoryMap } from "./integration-key.js";
import type { FeedApplication } from "./application.js";
import { feedItemBody, type FeedHydrate } from "./item-hydration.js";
import { throwIfCallRefused } from "./out-rules.js";

export const feedWorkEventsAction = defineWorkEventsAction("feed.events", ["feed_item", "source"], "Feed 事件", ["feed:read", "inbox:read"], ["item-arrived"]);
export type SourceCategories = () => Promise<ServiceCategoryMap>;
export function createFeedHomeEventsHandler(feed: FeedApplication, board: string, hydrate: FeedHydrate,
  categories: SourceCategories, readSubject?: (subject: ActionSubject, caller: ActionCallContext) => Promise<ActionSubjectContext>) {
  return bindActionHandler(feedWorkEventsAction, async (window, caller) => {
    assertWorkEventWindow(window);
    const byService = await categories();
    const inbox = feed.listInboxEntries(board);
    const inboxed = new Set(inbox.filter(entry => entry.subject_type === "feed_item").map(entry => entry.subject_id));
    const faults = new Set(inbox.filter(entry => entry.subject_type === "source_fault").map(entry => entry.subject_id));
    const events: WorkEvent[] = [];
    const sourceCategories = new Map<string, WorkEvent["category"]>();
    for (const source of feed.sources.list(board)) {
      const category = categoryForSource(byService, source);
      sourceCategories.set(source.source_id, category);
      const needsAttention = source.status === "disconnected" || source.status === "error" || source.last_error_code === "feed.auth_required"
        || (source.last_outcome === "failed" && !!source.last_error_code);
      if (!needsAttention || faults.has(source.source_id)) continue;
      const disconnected = source.status === "disconnected" || source.last_error_code === "feed.auth_required";
      events.push({ event_id: "auth:" + source.source_id, subject: { kind: "source", id: source.source_id }, occurred_at: source.updated_at,
        placement: "today", category, title: uiText.text("feed.work-event.source-needs-attention", { source: source.name }),
        summary: uiText.text(disconnected ? "feed.work-event.disconnected-summary" : "feed.work-event.sync-failed-summary"),
        content: uiText.text(disconnected ? "feed.work-event.disconnected-content" : "feed.work-event.sync-failed-content"),
        facts: [[uiText.text("feed.work-event.fact-from"), source.name], [uiText.text("feed.work-event.fact-state"), uiText.text(disconnected ? "feed.ui.disconnected" : "feed.work-event.sync-failed")],
          [uiText.text("feed.work-event.fact-attached"), uiText.text("feed.work-event.feed-sources")]], needs_attention: true,
        open: { kind: "group", surface: FEED_PLUGIN_ID, id: source.source_id, title: source.name, label: uiText.text("feed.ui.view-source") } });
    }
    for (const original of feed.reads.items(board)) {
      caller.signal?.throwIfAborted();
      const occurred = original.source_created_at ?? original.source_updated_at ?? original.imported_at;
      if (inboxed.has(original.item_id) || !withinWorkEventWindow(occurred, window)) continue;
      const item = await hydrate(feed.getFeedItem(board, original.item_id));
      let goalLabel = item.linked_goal_id ? uiText.text("feed.work-event.goal-id", { id: item.linked_goal_id }) : "Feed";
      if (item.linked_goal_id && readSubject) {
        try { goalLabel = (await readSubject({ kind: "goal", id: item.linked_goal_id }, caller)).title; }
        catch (error) {
          caller.signal?.throwIfAborted();
          throwIfCallRefused(error);
          if (actionErrorKind(error) !== "not_found") throw error;
          /* Keep the owned association ID when Goal content is unavailable. */
        }
        if (feed.getFeedItem(board, item.item_id).revision !== item.revision) continue;
      }
      events.push({ event_kind: "item-arrived", event_id: "feed:" + item.item_id, subject: { kind: "feed_item", id: item.item_id }, occurred_at: occurred,
        placement: "occurred", category: (item.source_id && sourceCategories.get(item.source_id)) || DEFAULT_CONNECTION_SERVICE_CATEGORY, title: feedDisplayTitle(item),
        summary: item.summary || item.source_label || "Feed",
        content: feedItemBody(item) || item.title,
        facts: [[uiText.text("feed.work-event.fact-from"), item.source_label || item.source_kind], [uiText.text("feed.work-event.fact-state"), uiText.text("feed.work-event.recorded")],
          [uiText.text("feed.work-event.fact-attached"), goalLabel]], needs_attention: false,
        open: { kind: "item", surface: FEED_PLUGIN_ID, id: item.item_id, title: feedDisplayTitle(item), label: uiText.text("feed.work-event.open-item") } });
    }
    return { source: { surface: FEED_PLUGIN_ID, title: "Feed", icon: "rss" }, events };
  });
}

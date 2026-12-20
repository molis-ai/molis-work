import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { FEED_PLUGIN_ID } from "./identity.js";
import { feedDisplayTitle } from "./display-title.js";
import { bindDirectoryListHandler, bindSearchEntriesHandler, workflowStartPage, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { retainActionAuthority, ActionError, bindActionHandler, defineSubjectContextAction, defineSearchEntriesAction, searchRevisionOf, searchText, type SearchEntry, bindWorkflowContentHandlers, defineWorkflowContentActions, type WorkflowPayload, type ActionSubject, type ActionSubjectContext, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import { createFeedHomeEventsHandler, type SourceCategories } from "./work-events.js";
import { handInSourceFor, isHandInSource } from "./hand-in-sources.js";
import { feedItemBody, type FeedHydrate } from "./item-hydration.js";

export const feedContentActions = defineWorkflowContentActions({ id: "feed", title: "Feed", icon: "rss", subject_kind: "feed_item",
  read_permissions: ["feed:read"], write_permissions: ["feed:write"], receive_scheduling: "concurrent" });

export const feedDirectoryListAction = defineDirectoryListAction("feed.directory.list", ["feed:read"]);
export const feedSubjectAction = defineSubjectContextAction("feed.subject.read", "feed_item", "Feed item", ["feed:read"]);
export const feedSourceSubjectAction = defineSubjectContextAction("feed.source.subject.read", "source", "feed source", ["feed:read"]);
/**
 * System search: materials by title, summary, source and tags, and sources by name. Retained bodies are encrypted at rest
 * and only this owner decrypts them on request, so they never enter the plain-text index.
 */
export const feedSearchEntriesAction = defineSearchEntriesAction("feed.search.entries", 
  [{ kind: "feed_item", title: "Feed 材料", surface: FEED_PLUGIN_ID, glyph: "inbox" }, { kind: "source", title: "来源", surface: FEED_PLUGIN_ID, glyph: "inbox" }], "Feed items and sources", ["feed:read"]);

export function createFeedContentHandlers(feed: FeedApplication, board: string, hydrate: FeedHydrate, readSubject?: (subject: ActionSubject, caller: ActionCallContext) => Promise<ActionSubjectContext>, categories: SourceCategories = async () => new Map()) {
  return [createFeedHomeEventsHandler(feed, board, hydrate, categories, readSubject), ...bindWorkflowContentHandlers(feedContentActions, {
    // R8 default page size for paginated workflow start listing.
    list: (request, caller) => workflowStartPage([...feed.reads.items(board)]
      .map(item => ({ item_id: item.item_id, title: feedDisplayTitle(item), caption: item.source_label || item.source_kind || "Feed", at: item.imported_at })), request, 100, caller),
    read: async ({ item_id }): Promise<WorkflowPayload> => {
      const item = await hydrate(feed.getFeedItem(board, item_id));
      const body = feedItemBody(item);
      return { title: item.title, body, url: item.url ?? null, source: item.source_label || item.source_kind || "Feed", source_ref: { kind: "feed_item", id: item.item_id } };
    },
    // Not `async`: the source and the item are written before the first wait, and a failure there is thrown, so a Runtime commits both or neither.
    receive: (input, caller) => {
      const now = new Date().toISOString();
      const source = handInSourceFor(feed, board, caller.delegated_audience ?? caller.audience, now);
      // This action runs beside the project's queue while the model judges, so it judges what its own delivery queued and
      // nothing another producer queued meanwhile: that is judged by its owner, under its owner's authority.
      return feed.ingestItemJudged({ source, externalId: input.request_id, title: input.title,
        // R8 display snippet only; full `body: input.body` is stored verbatim.
        summary: cutHead(input.body.replace(/\s+/g, " ").trim(), 240), body: input.body, url: input.url ?? null,
        occurredAt: now, attention: false }, retainActionAuthority(caller, feedContentActions.receive))
        .then(({ item }) => ({ subject: { kind: "feed_item", id: item.item_id }, title: item.title }));
    },
  }), bindDirectoryListHandler(feedDirectoryListAction, () => feed.sources.stored(board).map(source => ({
    title: source.name,
    // Each source offers its five latest articles before the workbench applies its shared limit.
    rows: feed.reads.page(board, { source_id: source.source_id, status: "active", sort: "newest", offset: 0, limit: 5 })
      .map(item => ({ id: item.item_id, title: feedDisplayTitle(item) })),
  }))), bindSearchEntriesHandler(feedSearchEntriesAction, () => {
    const items = [...feed.reads.items(board)].filter(item => item.disposition !== "archived").map((item): SearchEntry => {
      // R8 search index preview excerpt bound; full item remains readable through subject actions.
      const summary = searchText([item.summary, item.source_label, item.author, ...(item.tags ?? [])].filter(Boolean).join(" · "), 1000);
      return { subject: { kind: "feed_item", id: item.item_id }, revision: searchRevisionOf([String(item.revision), item.updated_at, item.disposition, item.title, summary]), title: feedDisplayTitle(item),
        summary, updated_at: item.updated_at || item.imported_at, content: "summary", open: { surface: FEED_PLUGIN_ID, id: item.item_id } };
    });
    const sources = feed.sources.list(board).filter(source => !isHandInSource(source.source_id)).map((source): SearchEntry => ({
      subject: { kind: "source", id: source.source_id }, revision: searchRevisionOf([source.updated_at, source.name, source.description ?? "", source.status]), title: source.name,
      // R8 search index preview excerpt bound for source descriptions.
      summary: searchText(source.description, 600), updated_at: source.updated_at, content: "summary", open: { surface: FEED_PLUGIN_ID, id: source.source_id } }));
    return [...items, ...sources];
  }), bindActionHandler(feedSubjectAction, async (input, caller) => {
    const item = await hydrate(feed.getFeedItem(board, input.subject_id));
    if (item.disposition === "archived") throw new ActionError("actions.subject_unavailable", "Feed material is archived", { text_key: "feed.error.material-archived" });
    return subjectContextPage({ subject: { kind: "feed_item", id: item.item_id }, revision: String(item.revision), title: feedDisplayTitle(item),
      content: feedItemBody(item),
      ...(item.linked_goal_id ? { attached_to: [{ kind: "goal", id: item.linked_goal_id }] } : {}), open: { surface: FEED_PLUGIN_ID, id: item.item_id } }, input, caller);
  }), bindActionHandler(feedSourceSubjectAction, (input, caller) => {
    const source = feed.sources.list(board).find(source => source.source_id === input.subject_id);
    if (!source) throw new ActionError("actions.subject_unavailable", "Source not found", { text_key: "feed.error.source-not-found" });
    return subjectContextPage({ subject: { kind: "source", id: source.source_id }, revision: source.updated_at,
      title: source.name, content: [source.description, `Status: ${source.status}`, source.last_error_code].filter(Boolean).join("\n"),
      open: { surface: "source-workbench", id: source.source_id } }, input, caller);
  })];
}

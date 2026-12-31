import {
  ActionError, assertWorkEventWindow, bindActionHandler, bindArtifactPreview, bindWorkflowContentHandlers,
  defineArtifactPreviewAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkEventsAction,
  defineWorkflowContentActions, retainActionAuthority, searchRevisionOf, searchText, withinWorkEventWindow,
  type ActionAudience, type ActionCallContext, type InferActionInput, type ActionSubject, type ActionSubjectContext,
  type KeptVersionReader, type SearchEntry, type SelfRunning, type WorkEvent, type WorkflowPayload,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_CONNECTION_SERVICE_CATEGORY } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { actionErrorKind, bindDirectoryListHandler, bindSearchEntriesHandler, createActionDefinition, defineSelfRunningAction, objectSchema as closed, subjectContextPage, workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { safeExternalHref, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGE_REQUEST_PROPERTIES, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { feedDirectory } from "./directory.js";
import type { FeedApplication } from "./application.js";
import { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_PLUGIN_ID, HAND_IN_SOURCES, isHandInSource } from "./constants.js";
import { categoryForSource, feedDisplayTitle, feedItemBody, feedItemWhole, followedSourceLabels, withAddress, type FeedHydrate, type ServiceCategoryMap } from "./helpers.js";
import { throwIfCallRefused } from "./out-rules.js";
import { isAccountConnectorSyncKind, sourceDeletedAt, sourceStuck } from "./contract/sources.js";
import { FEED_SOURCES_PERMISSION, feedSourceActions } from "./source-actions.js";
import { nextPullAt } from "./source-plan.js";
import { keyedPage } from "./page-schema.js";
import type { FeedSourceRecord } from "./projection.js";
import { feedAttachmentNames, feedTextLeftOut } from "./projection.js";

/** A captured message as Markdown (specs/artifact-positioning A4): its title, summary, source and link as captured. */
export const feedArtifactPreview = defineArtifactPreviewAction("feed.artifacts.preview", "Captured message", ["feed:read"]);
export const feedArtifactPreviewHandler = (kept: KeptVersionReader) => bindArtifactPreview(feedArtifactPreview, FEED_CAPTURE_ARTIFACT_TYPE_ID, (artifact, content) => {
  const payload = (content ?? {}) as { title?: unknown; summary?: unknown; url?: unknown; source?: { source_label?: unknown } };
  const lines = [`# ${artifact.title}`];
  if (typeof payload.summary === "string" && payload.summary.trim()) lines.push("", payload.summary.trim());
  const source = typeof payload.source?.source_label === "string" ? payload.source.source_label : "";
  if (source) lines.push("", tryUiText("feed.preview.source", { source }) ?? `Source: ${source}`);
  const external = safeExternalHref(payload.url);
  if (external) {
    const safeHref = external.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("<", "%3C").replaceAll(">", "%3E");
    lines.push("", `[${tryUiText("feed.preview.open-original") ?? "Open original"}](${safeHref})`);
  }
  return { media_type: "text/markdown", text: `${lines.join("\n")}\n` };
}, kept);

export const feedWorkEventsAction = defineWorkEventsAction("feed.events", ["feed_item", "source"], "Feed 事件", ["feed:read", "inbox:read"], ["item-arrived"]);
type SourceCategories = () => Promise<ServiceCategoryMap>;

function createFeedHomeEventsHandler(
  feed: FeedApplication, board: string, hydrate: FeedHydrate,
  categories: SourceCategories, readSubject?: (subject: ActionSubject, caller: ActionCallContext) => Promise<ActionSubjectContext>,
) {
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
      if (!sourceStuck(source) || faults.has(source.source_id)) continue;
      const disconnected = source.status === "disconnected" || source.last_error_code === "feed.auth_required";
      events.push({
        event_id: `auth:${source.source_id}`, subject: { kind: "source", id: source.source_id }, occurred_at: source.updated_at,
        placement: "today", category, title: uiText.text("feed.work-event.source-needs-attention", { source: source.name }),
        summary: uiText.text(disconnected ? "feed.work-event.disconnected-summary" : "feed.work-event.sync-failed-summary"),
        content: uiText.text(disconnected ? "feed.work-event.disconnected-content" : "feed.work-event.sync-failed-content"),
        facts: [
          [uiText.text("feed.work-event.fact-from"), source.name],
          [uiText.text("feed.work-event.fact-state"), uiText.text(disconnected ? "feed.ui.disconnected" : "feed.work-event.sync-failed")],
          [uiText.text("feed.work-event.fact-attached"), uiText.text("feed.work-event.feed-sources")],
        ],
        state: disconnected ? "reauth" : "failed", needs_attention: true,
        open: { kind: "group", surface: FEED_PLUGIN_ID, id: source.source_id, title: source.name, label: uiText.text("feed.ui.view-source") },
      });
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
        }
        if (feed.getFeedItem(board, item.item_id).revision !== item.revision) continue;
      }
      events.push({
        event_kind: "item-arrived", event_id: `feed:${item.item_id}`, subject: { kind: "feed_item", id: item.item_id }, occurred_at: occurred,
        placement: "occurred", category: (item.source_id && sourceCategories.get(item.source_id)) || DEFAULT_CONNECTION_SERVICE_CATEGORY,
        title: feedDisplayTitle(item), summary: item.summary || item.source_label || "Feed", content: feedItemBody(item) || item.title,
        facts: [
          [uiText.text("feed.work-event.fact-from"), item.source_label || item.source_kind],
          [uiText.text("feed.work-event.fact-state"), uiText.text("feed.work-event.recorded")],
          [uiText.text("feed.work-event.fact-attached"), goalLabel],
        ],
        needs_attention: false,
        open: { kind: "item", surface: FEED_PLUGIN_ID, id: item.item_id, title: feedDisplayTitle(item), label: uiText.text("feed.work-event.open-item") },
      });
    }
    return { source: { surface: FEED_PLUGIN_ID, title: uiText.text("feed.directory.name"), icon: "rss" }, events };
  });
}

function handInSourceFor(feed: FeedApplication, projectId: string, audience: ActionAudience, now: string): FeedSourceRecord {
  const hand = audience === "workflow" ? HAND_IN_SOURCES.workflow : HAND_IN_SOURCES.other;
  return feed.sources.list(projectId).find(source => source.source_id === hand.id) ?? feed.sources.upsert({
    project_id: projectId, source_id: hand.id, kind: hand.kind, definition_id: null, sync_kind: "manual",
    name: tryUiText(hand.nameKey) ?? hand.name, description: tryUiText(hand.descriptionKey) ?? hand.description,
    status: "active", enabled: true, origin: "molis_work", config: {}, schedule: { mode: "manual" },
    credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null,
    imported_at: now, updated_at: now, item_count: 0, cursor: null,
  });
}

export const feedContentActions = defineWorkflowContentActions({
  id: "feed", title: "Feed", icon: "rss", subject_kind: "feed_item",
  read_permissions: ["feed:read"], write_permissions: ["feed:write"], receive_scheduling: "concurrent",
});
export const feedDirectoryListAction = defineDirectoryListAction("feed.directory.list", ["feed:read"]);
/** The sources fetched by themselves, for the one table of what runs by itself in the project. */
export const feedRunningAction = defineSelfRunningAction("feed.sources.running", "自动拉取的来源", [FEED_SOURCES_PERMISSION]);
export interface FeedSourceListRow {
  readonly source_id: string; readonly label: string; readonly name: string; readonly kind: string; readonly account: boolean; readonly state: string;
  readonly last_fetched_at: string | null; readonly last_outcome: string | null; readonly last_error: string | null;
  readonly every_minutes: number | null; readonly next_fetch_at: string | null;
}
const orNull = (type: string, description: string) => ({ type: [type, "null"], description });
const sourceListInput = closed(PAGE_REQUEST_PROPERTIES, []);
/** Every source followed here, whether or not it is fetched by itself. Which account one uses, its scope and its address are not told. */
export const feedSourceListAction = createActionDefinition<InferActionInput<typeof sourceListInput>, Page<FeedSourceListRow>>("feed.sources.list", "query", {
  title: "列出全部来源", description: "List every source followed in this space, including those fetched only on request, with when each was last fetched, how that went, and whether it is fetched automatically. Follow next_cursor until it is null. It does not fetch anything.",
  audiences: ["user", "agent"], permissions: ["feed:read"], subject_kinds: ["source"], input_schema: sourceListInput,
  output_schema: closed({
    items: { type: "array", items: closed({
      source_id: { type: "string" }, label: { type: "string", description: "What feed.sources.sync_many takes for this source." }, name: { type: "string" }, kind: { type: "string", description: "The service it comes from, such as rss, web_query or gmail." },
      account: { type: "boolean", description: "Whether it reads one of the person's accounts." },
      state: { type: "string", description: "active, paused, error, or disconnected when its account is gone." },
      last_fetched_at: orNull("string", "When a fetch last succeeded. Null: no such fetch is on record; it may still hold items."),
      last_outcome: orNull("string", "How the latest fetch that reached a result ended."), last_error: orNull("string", "What has gone wrong since the last success, as an error code. It stands whatever last_outcome says."),
      every_minutes: orNull("integer", "How often it is fetched automatically. Null: not automatically. A paused or disconnected source cannot be fetched on request either."), next_fetch_at: orNull("string", "When it is next fetched automatically."),
    }, ["source_id", "label", "name", "kind", "account", "state", "last_fetched_at", "last_outcome", "last_error", "every_minutes", "next_fetch_at"]) },
    next_cursor: { type: ["string", "null"] },
  }, ["items", "next_cursor"]),
});
export const feedSubjectAction = defineSubjectContextAction("feed.subject.read", "feed_item", "Feed item", ["feed:read"]);
export const feedSourceSubjectAction = defineSubjectContextAction("feed.source.subject.read", "source", "feed source", ["feed:read"]);
export const feedSearchEntriesAction = defineSearchEntriesAction("feed.search.entries",
  [{ kind: "feed_item", title: "Feed item", title_text: { key: "feed.search.item-kind" }, surface: FEED_PLUGIN_ID, glyph: "inbox", watchable: true }, { kind: "source", title: "Feed source", title_text: { key: "feed.source.artifact" }, surface: FEED_PLUGIN_ID, glyph: "inbox", watchable: true }],
  "Feed items and sources", ["feed:read"]);

export function createFeedContentHandlers(
  feed: FeedApplication, board: string, hydrate: FeedHydrate,
  readSubject?: (subject: ActionSubject, caller: ActionCallContext) => Promise<ActionSubjectContext>,
  categories: SourceCategories = async () => new Map(),
) {
  return [
    createFeedHomeEventsHandler(feed, board, hydrate, categories, readSubject),
    ...bindWorkflowContentHandlers(feedContentActions, {
      list: (request, caller) => {
        const page = workflowStartPage([...feed.reads.items(board)]
          .map(item => ({ item_id: item.item_id, title: feedDisplayTitle(item), caption: item.source_label || item.source_kind || "Feed", at: item.imported_at })), request, 100, caller);
        const dates = feed.reads.publishedDates(page.items.map(item => item.item_id));
        return { ...page, items: page.items.map(item => { const published_at = dates.get(item.item_id); return published_at ? { ...item, published_at } : item; }) };
      },
      read: async ({ item_id }): Promise<WorkflowPayload> => {
        const item = await hydrate(feed.getFeedItem(board, item_id));
        return { title: item.title, body: feedItemWhole(item), url: item.url ?? null, source: item.source_label || item.source_kind || "Feed", source_ref: { kind: "feed_item", id: item.item_id } };
      },
      receive: (input, caller) => {
        const now = new Date().toISOString();
        const source = handInSourceFor(feed, board, caller.delegated_audience ?? caller.audience, now);
        return feed.ingestItemJudged({
          source, externalId: input.request_id, title: input.title,
          summary: cutHead(input.body.replace(/\s+/g, " ").trim(), 240), body: input.body, url: input.url ?? null,
          occurredAt: now, attention: false,
        }, retainActionAuthority(caller, feedContentActions.receive)).then(({ item }) => ({ subject: { kind: "feed_item", id: item.item_id }, title: item.title }));
      },
    }),
    bindDirectoryListHandler(feedDirectoryListAction, (_caller, input) => feedDirectory(feed, board, input)),
    bindActionHandler(feedSourceListAction, input => {
      const page = keyedPage([...followedSourceLabels(feed.sources.stored(board))].map(([label, source]) => ({ label, source })), input, row => row.source.source_id), now = Date.now();
      return { ...page, items: page.items.map(({ label, source }): FeedSourceListRow => {
        const next_fetch_at = nextPullAt(source, now);
        return { source_id: source.source_id, label, name: source.name.trim() || source.source_id, kind: source.kind, account: isAccountConnectorSyncKind(source.sync_kind), state: source.status,
          last_fetched_at: source.last_sync_at, last_outcome: source.last_outcome, last_error: source.last_error_code,
          every_minutes: next_fetch_at && source.schedule.mode === "interval" ? source.schedule.interval_minutes : null, next_fetch_at };
      }) };
    }),
    bindActionHandler(feedRunningAction, () => ({ items: feed.sources.stored(board).flatMap((source): SelfRunning[] => {
      if (source.schedule.mode !== "interval" || !source.schedule.enabled || sourceDeletedAt(source)) return [];
      const title = source.name.trim() || source.source_id, next_at = nextPullAt(source, Date.now()), stuck = sourceStuck(source);
      return [{ id: source.source_id, title, when: { every_minutes: source.schedule.interval_minutes }, next_at, state: stuck ? "waiting" : next_at ? "on" : "off",
        ...(source.last_sync_at ? { last: { at: source.last_sync_at, state: source.last_outcome === "failed" ? "failed" : "done" } } : {}),
        open: { kind: "item", surface: FEED_PLUGIN_ID, id: source.source_id, title, label: uiText.text("feed.directory.name") },
        ...(next_at ? { stop: { action: { capability_id: feedSourceActions.stop.capability_id }, input: { source_id: source.source_id } } } : {}) }];
    }) })),
    bindSearchEntriesHandler(feedSearchEntriesAction, () => {
      const items = [...feed.reads.items(board)].filter(item => item.disposition !== "archived").map((item): SearchEntry => {
        const summary = searchText([item.summary, item.source_label, item.author, ...(item.tags ?? [])].filter(Boolean).join(" · "), 1000);
        return {
          subject: { kind: "feed_item", id: item.item_id }, revision: searchRevisionOf([String(item.revision), item.updated_at, item.disposition, item.title, summary]),
          title: feedDisplayTitle(item), summary, updated_at: item.updated_at || item.imported_at, content: "summary", open: { surface: FEED_PLUGIN_ID, id: item.item_id },
        };
      });
      const sources = feed.sources.list(board).filter(source => !isHandInSource(source.source_id)).map((source): SearchEntry => ({
        subject: { kind: "source", id: source.source_id }, revision: searchRevisionOf([source.updated_at, source.name, source.description ?? "", source.status]),
        title: source.name, summary: searchText(source.description, 600), updated_at: source.updated_at, content: "summary", open: { surface: FEED_PLUGIN_ID, id: source.source_id },
      }));
      return [...items, ...sources];
    }),
    bindActionHandler(feedSubjectAction, async (input, caller) => {
      const item = await hydrate(feed.getFeedItem(board, input.subject_id));
      if (item.disposition === "archived") throw new ActionError("actions.subject_unavailable", "Feed material is archived", { kind: "conflict", text_key: "feed.error.material-archived" });
      return subjectContextPage({
        subject: { kind: "feed_item", id: item.item_id }, revision: String(item.revision), title: feedDisplayTitle(item), content: withAddress(item, [feedItemBody(item), feedTextLeftOut(item), feedAttachmentNames(item)].filter(Boolean).join("\n\n")),
        ...(item.linked_goal_id ? { attached_to: [{ kind: "goal", id: item.linked_goal_id }] } : {}), open: { surface: FEED_PLUGIN_ID, id: item.item_id },
      }, input, caller);
    }),
    bindActionHandler(feedSourceSubjectAction, (input, caller) => {
      const source = feed.sources.list(board).find(source => source.source_id === input.subject_id);
      if (!source) throw new ActionError("actions.subject_unavailable", "Source not found", { text_key: "feed.error.source-not-found" });
      return subjectContextPage({
        subject: { kind: "source", id: source.source_id }, revision: source.updated_at, title: source.name,
        content: [source.description, `Status: ${source.status}`, source.last_error_code].filter(Boolean).join("\n"),
        open: { surface: "source-workbench", id: source.source_id },
      }, input, caller);
    }),
  ];
}

import {
  ActionError, assertWorkEventWindow, bindActionHandler, bindArtifactPreview, bindWorkflowContentHandlers,
  defineArtifactPreviewAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkEventsAction,
  defineWorkflowContentActions, retainActionAuthority, searchRevisionOf, searchText, tellsOf, withinWorkEventWindow,
  type ActionAudience, type ActionCallContext, type ActionSubject, type ActionSubjectContext,
  type KeptVersionReader, type SearchEntry, type SelfRunning, type WorkEvent, type WorkflowPayload,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_CONNECTION_SERVICE_CATEGORY } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { actionErrorKind, bindDirectoryListHandler, bindSearchEntriesHandler, defineSelfRunningAction, subjectContextPage, workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { safeExternalHref, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { feedDirectory } from "./directory.js";
import type { FeedApplication } from "./application.js";
import { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_PLUGIN_ID, HAND_IN_SOURCES, isHandInSource } from "./constants.js";
import { categoryForSource, feedDisplayTitle, feedItemBody, feedItemWhole, withAddress, type FeedHydrate, type ServiceCategoryMap } from "./helpers.js";
import { throwIfCallRefused } from "./out-rules.js";
import { sourceDeletedAt, sourceStuck } from "./contract/sources.js";
import { FEED_SOURCES_PERMISSION, feedSourceActions } from "./source-actions.js";
import { nextPullAt } from "./source-plan.js";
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
    const check = () => {
      caller.signal?.throwIfAborted();
      caller.assert_authority_current?.();
    };
    check();
    const byService = await categories();
    check();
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
    // A page of IDs can outlive the decision to ignore a message. Check the
    // stored version before reading any retained body and after the last await.
    const currentItem = (id: string, revision: number) => {
      try {
        const current = feed.getFeedItem(board, id);
        if (current.disposition !== "archived" && current.revision === revision) return current;
      } catch (error) {
        if (!(error instanceof ActionError) || error.code !== "feed.item_not_found") throw error;
      }
    };
    const pending: Array<{ revision: number; event: WorkEvent }> = [];
    for (const original of feed.reads.items(board)) {
      caller.signal?.throwIfAborted();
      const occurred = original.source_created_at ?? original.source_updated_at ?? original.imported_at;
      if (original.disposition === "archived" || inboxed.has(original.item_id) || !withinWorkEventWindow(occurred, window)) continue;
      const current = currentItem(original.item_id, original.revision);
      if (!current) continue;
      const item = await hydrate(current);
      check();
      let goalLabel: string | undefined;
      if (item.linked_goal_id && readSubject) {
        try { goalLabel = (await readSubject({ kind: "goal", id: item.linked_goal_id }, caller)).title; }
        catch (error) {
          caller.signal?.throwIfAborted();
          throwIfCallRefused(error);
          if (actionErrorKind(error) !== "not_found") throw error;
        }
        check();
      }
      const feedName = uiText.text("feed.directory.name");
      goalLabel ||= item.linked_goal_id ? uiText.text("feed.work-event.linked-goal") : feedName;
      pending.push({ revision: item.revision, event: {
        event_kind: "item-arrived", event_id: `feed:${item.item_id}`, subject: { kind: "feed_item", id: item.item_id }, occurred_at: occurred,
        placement: "occurred", category: (item.source_id && sourceCategories.get(item.source_id)) || DEFAULT_CONNECTION_SERVICE_CATEGORY,
        title: feedDisplayTitle(item), summary: item.summary || item.source_label || feedName, content: feedItemBody(item) || item.title,
        facts: [
          [uiText.text("feed.work-event.fact-from"), item.source_label || feedName],
          [uiText.text("feed.work-event.fact-state"), uiText.text("feed.work-event.recorded")],
          [uiText.text("feed.work-event.fact-attached"), goalLabel],
        ],
        needs_attention: false,
        open: { kind: "item", surface: FEED_PLUGIN_ID, id: item.item_id, title: feedDisplayTitle(item), label: uiText.text("feed.work-event.open-item") },
      } });
    }
    if (pending.length) {
      for (const entry of feed.listInboxEntries(board)) if (entry.subject_type === "feed_item") inboxed.add(entry.subject_id);
      for (const { revision, event } of pending) {
        if (!inboxed.has(event.subject.id) && currentItem(event.subject.id, revision)) events.push(event);
      }
    }
    check();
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
export const feedRunningAction = tellsOf(defineSelfRunningAction("feed.sources.running", "自动拉取的来源", [FEED_SOURCES_PERMISSION]), "feed:read");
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
          .map(item => ({ item_id: item.item_id, title: feedDisplayTitle(item), caption: item.source_label || uiText.text("feed.directory.name"), at: item.imported_at })), request, 100, caller);
        const dates = feed.reads.publishedDates(page.items.map(item => item.item_id));
        return { ...page, items: page.items.map(item => { const published_at = dates.get(item.item_id); return published_at ? { ...item, published_at } : item; }) };
      },
      read: async ({ item_id }): Promise<WorkflowPayload> => {
        const item = await hydrate(feed.getFeedItem(board, item_id));
        return { title: item.title, body: feedItemWhole(item), url: item.url ?? null, source: item.source_label || uiText.text("feed.directory.name"), source_ref: { kind: "feed_item", id: item.item_id } };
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
    bindActionHandler(feedRunningAction, () => ({ items: feed.sources.stored(board).flatMap((source): SelfRunning[] => {
      if (source.schedule.mode !== "interval" || !source.schedule.enabled || sourceDeletedAt(source)) return [];
      const title = source.name.trim() || uiText.text("feed.source.artifact"), next_at = nextPullAt(source, Date.now()), stuck = sourceStuck(source);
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
      const readable = () => {
        caller.signal?.throwIfAborted();
        const current = feed.getFeedItem(board, input.subject_id);
        if (current.disposition === "archived") throw new ActionError("actions.subject_unavailable", "Feed material is archived", { kind: "conflict", text_key: "feed.error.material-archived" });
        return current;
      };
      const item = await hydrate(readable());
      readable(); // The person may have ignored the message while a retained body was loading.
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

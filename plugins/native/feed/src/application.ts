import { FeedReads } from "./application-reads.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageOf, pageSize } from "./pagination.js";
import { FEED_PAGE_SIZE, FEED_SOURCE_RUN_PAGE_SIZE, type FeedItemPage } from "./contract/feed-page.js";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionEntryRecord, AttentionReason as ModuleAttentionReason, AttentionStatus as ModuleAttentionStatus, AttentionSubjectType as ModuleAttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { FeedItemDisposition, FeedItemRecord, FeedMaterialRecord, FeedSnapshot, FeedSourceRecord, FeedSourceRunRecord, InboxEntryReason, InboxEntryRecord, InboxEntryStatus, InboxEntrySubjectType } from "./projection.js";

import { callAttention } from "./application-errors.js";
import { feedErrors, type FeedAttentionReason } from "./contract/feed.js";
import { feedItemRecord, sourceRunRecord } from "./application-projection.js";
import type { FeedApplicationPorts } from "./application-ports.js";
import { FeedCapture } from "./application-capture.js";
import { FeedOutRules } from "./application-out-rules.js";
import { feedSourceUiKind } from "./source-presentation.js";
import { FeedSources } from "./application-sources.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { JudgmentQueue } from "./judgment-queue.js";
import { admitToInbox, isIgnored } from "./inbox-admission.js";
import { feedCaptureFailure, feedOutRuleMatches } from "./out-rules.js";

/**
 * Product operations over module facts; connection and lifecycle are supplied by the host. Items, their Inbox entries and ingest
 * (with the judgments it queues) are here; sources and their runs, the capture rules, and what capture did are collaborators.
 */
export class FeedApplication {
  readonly reads: FeedReads;
  readonly sources: FeedSources;
  readonly outRules: FeedOutRules;
  readonly capture: FeedCapture;
  private readonly judgments: JudgmentQueue;

  constructor(private readonly ports: FeedApplicationPorts) {
    this.reads = new FeedReads(ports);
    this.sources = new FeedSources(ports);
    this.outRules = new FeedOutRules(ports);
    this.capture = new FeedCapture(ports, {
      isArchived: (projectId, itemId) => this.isArchived(projectId, itemId),
      ensureInboxEntryForFeedItem: (projectId, itemId, reason, detail) => this.ensureInboxEntryForFeedItem(projectId, itemId, reason, detail),
      setInboxEntryStatus: (projectId, entryId, status) => this.setInboxEntryStatus(projectId, entryId, status),
    });
    this.judgments = new JudgmentQueue(ports, {
      feedItem: (projectId, itemId) => this.getFeedItem(projectId, itemId),
      inboxEntry: (projectId, entryId) => this.getInboxEntry(projectId, entryId),
      judgedRuleIds: item => this.outRules.list(item.project_id).filter(rule => rule.judgment && feedOutRuleMatches(rule, item)).map(rule => rule.rule_id),
    });
    ports.subscribeInboxCreated(entry => this.judgments.queueEntry(entry));
  }

  /** The first page of messages unless `page` says otherwise; the rest follow `next_cursor`. */
  snapshot(projectId: string, page: FeedItemPage = { limit: FEED_PAGE_SIZE, offset: 0 }): FeedSnapshot & { next_cursor: string | null } {
    const { items, ...directory } = this.directory(projectId, page);
    return { ...directory, feed_items: [...items], attention_entries: this.listInboxEntries(projectId) };
  }

  /** `earlierRuns` names one source whose runs continue from a cursor; every other source shows its latest runs. */
  directory(projectId: string, page: FeedItemPage, earlierRuns?: { source_id: string; cursor: string }) {
    const sources = this.ports.sources.query.list(projectId).map((source) => this.sources.record(source));
    const feedItems = this.reads.messagePage(projectId, page);
    // Each source's latest runs; its earlier runs are read from `run_cursors[source_id]` when the person asks for them.
    const runs: FeedSourceRunRecord[] = [], run_cursors: Record<string, string | null> = {};
    for (const source of sources) {
      const cursor = earlierRuns?.source_id === source.source_id ? earlierRuns.cursor : null;
      const latest = this.runPage(projectId, { cursor, page_size: FEED_SOURCE_RUN_PAGE_SIZE }, source.source_id);
      runs.push(...latest.items);
      run_cursors[source.source_id] = latest.next_cursor;
    }
    return { sources, ...feedItems, runs, run_cursors, out_rules: this.ports.outRules?.list(projectId) ?? [] };
  }

  runPage(projectId: string, request: PageRequest, sourceId?: string) {
    const size = pageSize(request);
    const rows = this.ports.listener.listRuns(projectId, { summaries: true, source_id: sourceId, cursor: request.cursor, limit: size + 1 });
    const page = pageOf(rows, size, run => JSON.stringify([run.started_at, run.run_id]));
    return { items: page.items.map(sourceRunRecord), next_cursor: page.next_cursor };
  }

  getItem(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.query.get(projectId, itemId));
  }

  getFeedItem(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.query.get(projectId, itemId));
  }

  findLinkedGoalItem(projectId: string, goalId: string, itemId?: string): FeedItemRecord | null {
    const item = this.ports.feed.query.findByLinkedGoal(projectId, goalId, itemId);
    return item ? feedItemRecord(item) : null;
  }

  listInboxEntries(projectId: string): InboxEntryRecord[] {
    return this.ports.attention.query.list(projectId).filter(isFeedEntry);
  }

  getInboxEntry(projectId: string, entryId: string): InboxEntryRecord {
    return requireFeedEntry(callAttention(
      () => this.ports.attention.query.get(projectId, entryId),
    ));
  }

  createInboxEntry(input: {
    projectId: string;
    subjectType: InboxEntrySubjectType;
    subjectId: string;
    reason: InboxEntryReason;
    detail?: Record<string, unknown>;
    entryId?: string;
    at?: string;
  }): { entry: InboxEntryRecord; created: boolean } {
    if (input.subjectType === "feed_item") this.assertNotIgnored(input.projectId, input.subjectId);
    const result = callAttention(() => this.ports.attention.commands.create({
      project_id: input.projectId,
      subject_type: input.subjectType as ModuleAttentionSubjectType,
      subject_id: input.subjectId,
      reason: input.reason as ModuleAttentionReason,
      detail: input.detail,
      entry_id: input.entryId,
      at: input.at,
    }));
    const entry = result.entry;
    return { entry, created: result.created };
  }

  ensureInboxEntryForFeedItem(
    projectId: string,
    itemId: string,
    reason: FeedAttentionReason,
    detail: Record<string, unknown> = {},
  ): { entry: InboxEntryRecord; created: boolean } {
    this.assertNotIgnored(projectId, itemId);
    const result = callAttention(
      () => this.ports.attention.commands.ensureFeedItem(projectId, itemId, reason, detail),
    );
    const entry = result.entry;
    return { entry, created: result.created };
  }

  addToInbox(projectId: string, itemId: string): FeedItemRecord {
    const item = this.getFeedItem(projectId, itemId);
    admitToInbox(this, projectId, itemId, "user");
    return item;
  }

  setInboxEntryStatus(
    projectId: string,
    entryId: string,
    status: InboxEntryStatus,
  ): InboxEntryRecord {
    const entry = this.getInboxEntry(projectId, entryId);
    if (status === "open" || status === "in_progress") {
      // Reopening is admission too: an ignored item's entries stay closed until the person restores the item.
      if (entry.subject_type === "feed_item") this.assertNotIgnored(projectId, entry.subject_id);
    }
    return callAttention(
      () => this.ports.attention.commands.setStatus(
        projectId,
        entryId,
        status as ModuleAttentionStatus,
      ),
    );
  }

  ingestItem(input: {
    source: FeedSourceRecord;
    externalId: string;
    signal?: { signal_id: string; revision: number };
    /** A source without Signals declares that this existing item's content changed. */
    refresh?: boolean;
    title: string;
    summary: string;
    body?: string | null;
    url?: string | null;
    kind?: string;
    priority?: string;
    tags?: string[];
    author?: string | null;
    occurredAt: string | null;
    sourceCreatedAt?: string | null;
    sourceUpdatedAt?: string | null;
    attention?: false | {
      reason: FeedAttentionReason;
      detail?: Record<string, unknown>;
    };
    material?: Omit<FeedMaterialRecord, "project_id" | "item_id" | "imported_at" | "updated_at">;
  }): { item: FeedItemRecord; created: boolean; updated: boolean } {
    const result = this.ports.feed.commands.ingest({
      project_id: input.source.project_id,
      source_id: input.source.source_id,
      source_kind: input.source.kind,
      source_label: input.source.name,
      provider: feedSourceUiKind(input.source),
      external_id: input.externalId,
      signal: input.signal,
      refresh: input.refresh,
      title: input.title,
      summary: input.summary,
      body: input.body,
      url: input.url,
      kind: input.kind,
      priority: input.priority,
      tags: input.tags,
      author: input.author,
      occurred_at: input.occurredAt,
      source_created_at: input.sourceCreatedAt,
      source_updated_at: input.sourceUpdatedAt,
      attention: input.attention,
      material: input.material ? {
        ...input.material,
      } : undefined,
    });
    const item = feedItemRecord(result.item);
    if (result.created || result.updated) {
      try {
        this.capture.afterIngest(item);
      } catch (error) {
        this.capture.recordFailure(item, [], [feedCaptureFailure(error)]);
      }
      this.judgments.queueItem(item);
    }
    return { item, created: result.created, updated: result.updated };
  }

  /**
   * Ingest an item for a caller that then waits on the judgments it owes (a concurrent action, which runs beside the
   * project's queue while the model answers). It judges the item it ingested and the Inbox entries that ingest created,
   * with the caller's authority, and leaves whatever other producers queued meanwhile to them.
   */
  ingestItemJudged(
    input: Parameters<FeedApplication["ingestItem"]>[0],
    caller?: ActionCallContext,
    afterWrite?: (result: { item: FeedItemRecord; created: boolean; updated: boolean }) => void,
  ): Promise<{ item: FeedItemRecord; created: boolean; updated: boolean }> {
    return this.judgments.judgeOwn(() => {
      const result = this.ingestItem(input);
      afterWrite?.(result);
      return result;
    }, caller);
  }

  // Not an `async` method, for the reason `JudgmentQueue.judgeOwn` is not: what the step throws reaches the caller as a throw, so a Runtime that
  // commits the step as one write rolls it back.
  evaluateItems(projectId: string, itemIds: readonly string[], caller?: ActionCallContext): Promise<{ evaluated: number }> {
    const items = [...new Set(itemIds)].map((id) => this.getFeedItem(projectId, id));
    // Concurrent evaluations own their input batch; they must not drain another call's queue.
    return this.judgments.judgeOwn(() => { for (const item of items) this.capture.afterIngest(item); }, caller, items).then(() => ({ evaluated: items.length }));
  }

  flushPendingJudgments(caller?: ActionCallContext): Promise<void> {
    return this.judgments.flush(caller);
  }

  flushPendingInboxJudgments(caller?: ActionCallContext, entryIds?: readonly string[]): Promise<void> {
    return this.judgments.flushEntries(caller, entryIds);
  }

  setDisposition(
    projectId: string,
    itemId: string,
    disposition: FeedItemDisposition,
  ): FeedItemRecord {
    const item = this.ports.feed.commands.setDisposition(projectId, itemId, disposition);
    return feedItemRecord(item);
  }

  restoreToFeed(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.restore(projectId, itemId));
  }

  undoIgnore(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.undoIgnore(projectId, itemId));
  }

  markRead(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.markRead(projectId, itemId));
  }

  linkGoal(
    projectId: string,
    itemId: string,
    goalId: string,
    disposition: "promoted",
  ): FeedItemRecord {
    const item = this.ports.feed.commands.linkGoal(projectId, itemId, goalId, disposition);
    return feedItemRecord(item);
  }

  /** The Goal of a promotion asked before the item was ignored meanwhile; the item stays ignored (`FeedCommands.attachGoal`). */
  attachGoal(projectId: string, itemId: string, goalId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.attachGoal(projectId, itemId, goalId));
  }

  private isArchived(projectId: string, itemId: string): boolean {
    return this.ports.feed.query.exists(itemId) && isIgnored(this.getFeedItem(projectId, itemId));
  }

  /** An ignored item comes back through restore, never by being admitted, reopened or reported on in the Inbox. */
  private assertNotIgnored(projectId: string, itemId: string): void {
    if (this.isArchived(projectId, itemId)) {
      throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
    }
  }

}

/** The entries Feed's application acts on are its own; another plugin's (a Goal's decision) are that plugin's, and Feed does not find them. */
function isFeedEntry(entry: AttentionEntryRecord): boolean {
  return entry.owner_plugin_uuid === FEED_PLUGIN_ID;
}

function requireFeedEntry(entry: AttentionEntryRecord): AttentionEntryRecord {
  if (!isFeedEntry(entry)) throw feedErrors.entry_not_found("Inbox entry not found", { key: "feed.error.entry-not-found" });
  return entry;
}

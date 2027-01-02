import type { SourceAttachment } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { AttentionEntryRecord, AttentionReason as ModuleAttentionReason, AttentionStatus as ModuleAttentionStatus, AttentionSubjectType as ModuleAttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PAGE_SIZE, FEED_PLUGIN_ID, FEED_SOURCE_RUN_PAGE_SIZE } from "./constants.js";
import { feedErrors, type FeedAttentionReason, type FeedItemPage, type FeedItemPlace } from "./contract/feed.js";
import { feedSourceMatches, feedSourceUiKind } from "./helpers.js";
import { pageOf, pageSize } from "./page-schema.js";
import { feedCaptureFailure, feedOutRuleMatches } from "./out-rules.js";
import type { FeedItemDisposition, FeedItemRecord, FeedMaterialRecord, FeedSnapshot, FeedSourceRecord, FeedSourceRunRecord, InboxEntryReason, InboxEntryRecord, InboxEntryStatus, InboxEntrySubjectType } from "./projection.js";
import { admitToInbox, callAttention, feedItemRecord, isIgnored, sourceRunRecord, type FeedApplicationPorts } from "./application-support.js";
import { createFeedCapture, createFeedOutRules, createFeedReads, createFeedSources } from "./application-collaborators.js";
import {
  deleteListenerSourceState,
  FeedModule,
  getListenerRunByOperationId,
  listListenerRuns,
  readListenerCheckpoint,
  countMissingDeliveries, countSetAsideDeliveries,
  recoverInterruptedListenerRuns,
  saveListenerRun,
  SignalsModule,
  SourcesModule,
  writeListenerCursor,
  type FeedAttentionPort,
  type FeedModuleOptions,
  type FeedSql,
} from "./store/index.js";
import { historyReads } from "./store/history-reads.js";
import { WaitingJudgments } from "./waiting-judgments.js";

/** Product operations over module facts; connection and lifecycle are supplied by the host. */
export class FeedApplication {
  readonly reads: ReturnType<typeof createFeedReads>;
  readonly sources: ReturnType<typeof createFeedSources>;
  readonly outRules: ReturnType<typeof createFeedOutRules>;
  readonly capture: ReturnType<typeof createFeedCapture>;
  private readonly judgments: WaitingJudgments;

  constructor(private readonly ports: FeedApplicationPorts) {
    this.reads = createFeedReads(ports);
    this.sources = createFeedSources(ports);
    this.outRules = createFeedOutRules(ports);
    this.capture = createFeedCapture(ports, {
      isArchived: (projectId, itemId) => this.isArchived(projectId, itemId),
      ensureInboxEntryForFeedItem: (projectId, itemId, reason, detail) => this.ensureInboxEntryForFeedItem(projectId, itemId, reason, detail),
      setInboxEntryStatus: (projectId, entryId, status) => this.setInboxEntryStatus(projectId, entryId, status),
    });
    this.judgments = new WaitingJudgments(ports.sql, ports, {
      item: itemId => feedItemRecord(ports.feed.query.get(ports.projectId, itemId)),
      entry: entryId => this.getInboxEntry(ports.projectId, entryId),
      judgedRuleIds: item => this.outRules.list(item.project_id).filter(rule => rule.judgment && feedOutRuleMatches(rule, item)).map(rule => rule.rule_id),
    });
    ports.subscribeInboxCreated(entry => this.judgments.queueEntry(entry));
  }

  snapshot(projectId: string, page: FeedItemPage = { limit: FEED_PAGE_SIZE, offset: 0 }): FeedSnapshot & { next_cursor: string | null } {
    const { items, ...directory } = this.directory(projectId, page);
    return { ...directory, feed_items: [...items], attention_entries: this.listInboxEntries(projectId) };
  }

  directory(projectId: string, page: FeedItemPage, earlierRuns?: { source_id: string; cursor: string }) {
    const stored = this.sources.stored(projectId);
    const sources = stored.map(source => this.sources.record(source));
    const matchingSourceIds = page.search
      ? stored.filter(source => feedSourceMatches(source.name || source.source_id, page.search)).map(source => source.source_id)
      : undefined;
    const feedItems = this.reads.messagePage(projectId, { ...page, matchingSourceIds });
    const runs: FeedSourceRunRecord[] = [], run_cursors: Record<string, string | null> = {};
    for (const source of sources) {
      const cursor = earlierRuns?.source_id === source.source_id ? earlierRuns.cursor : null;
      const latest = this.runPage(projectId, { cursor, page_size: FEED_SOURCE_RUN_PAGE_SIZE }, source.source_id);
      runs.push(...latest.items);
      run_cursors[source.source_id] = latest.next_cursor;
    }
    return { sources, ...feedItems, runs, run_cursors, set_aside: this.ports.listener.countSetAside(), missing: this.ports.listener.countMissing(),
      out_rules: this.ports.outRules?.list(projectId) ?? [] };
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
    return this.getItem(projectId, itemId);
  }

  findLinkedGoalItem(projectId: string, goalId: string, itemId?: string): FeedItemRecord | null {
    const item = this.ports.feed.query.findByLinkedGoal(projectId, goalId, itemId);
    return item ? feedItemRecord(item) : null;
  }

  listInboxEntries(projectId: string): InboxEntryRecord[] {
    return this.ports.attention.query.list(projectId).filter(isFeedEntry);
  }

  getInboxEntry(projectId: string, entryId: string): InboxEntryRecord {
    return requireFeedEntry(callAttention(() => this.ports.attention.query.get(projectId, entryId)));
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
    return { entry: result.entry, created: result.created };
  }

  ensureInboxEntryForFeedItem(
    projectId: string,
    itemId: string,
    reason: FeedAttentionReason,
    detail: Record<string, unknown> = {},
  ): { entry: InboxEntryRecord; created: boolean } {
    this.assertNotIgnored(projectId, itemId);
    const result = callAttention(() => this.ports.attention.commands.ensureFeedItem(projectId, itemId, reason, detail));
    return { entry: result.entry, created: result.created };
  }

  addToInbox(projectId: string, itemId: string): FeedItemRecord {
    const item = this.getFeedItem(projectId, itemId);
    admitToInbox(this, projectId, itemId, "user");
    return item;
  }

  setInboxEntryStatus(projectId: string, entryId: string, status: InboxEntryStatus): InboxEntryRecord {
    const entry = this.getInboxEntry(projectId, entryId);
    if ((status === "open" || status === "in_progress") && entry.subject_type === "feed_item") {
      this.assertNotIgnored(projectId, entry.subject_id);
    }
    return callAttention(() => this.ports.attention.commands.setStatus(projectId, entryId, status as ModuleAttentionStatus));
  }

  ingestItem(input: {
    source: FeedSourceRecord;
    externalId: string;
    signal?: { signal_id: string; revision: number };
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
    attention?: false | { reason: FeedAttentionReason; detail?: Record<string, unknown> };
    material?: Omit<FeedMaterialRecord, "project_id" | "item_id" | "imported_at" | "updated_at">;
    attachments?: readonly SourceAttachment[];
    bodyOmitted?: boolean;
  }): { item: FeedItemRecord; created: boolean; updated: boolean } {
    const result = this.ports.feed.commands.ingest({
      project_id: input.source.project_id, source_id: input.source.source_id, source_kind: input.source.kind,
      source_label: input.source.name, provider: feedSourceUiKind(input.source), external_id: input.externalId,
      signal: input.signal, refresh: input.refresh, title: input.title, summary: input.summary, body: input.body,
      url: input.url, kind: input.kind, priority: input.priority, tags: input.tags, author: input.author,
      occurred_at: input.occurredAt, source_created_at: input.sourceCreatedAt, source_updated_at: input.sourceUpdatedAt,
      attention: input.attention, attachments: input.attachments, body_omitted: input.bodyOmitted, material: input.material ? { ...input.material } : undefined,
    });
    const item = feedItemRecord(result.item);
    if (result.created || result.updated) {
      try { this.capture.afterIngest(item); }
      catch (error) { this.capture.recordFailure(item, [], [feedCaptureFailure(error)]); }
      this.judgments.queueItem(item);
    }
    return { item, created: result.created, updated: result.updated };
  }

  ingestItemJudged(
    input: Parameters<FeedApplication["ingestItem"]>[0],
    caller?: ActionCallContext,
  ): Promise<{ item: FeedItemRecord; created: boolean; updated: boolean }> {
    return this.judgments.own(() => this.ingestItem(input), caller);
  }

  evaluateItems(projectId: string, itemIds: readonly string[], caller?: ActionCallContext): Promise<{ evaluated: number }> {
    const items = [...new Set(itemIds)].map((id) => this.getFeedItem(projectId, id));
    return this.judgments.own(() => { for (const item of items) this.capture.afterIngest(item); }, caller, items).then(() => ({ evaluated: items.length }));
  }

  /** A pull judges everything waiting. A local retry judges only its recovered messages. */
  flushPendingJudgments(caller?: ActionCallContext, itemIds?: ReadonlySet<string>): Promise<void> {
    return this.judgments.all(caller, itemIds);
  }

  flushPendingInboxJudgments(entryIds: readonly string[], caller?: ActionCallContext): Promise<void> {
    return this.judgments.entries(entryIds, caller);
  }

  setDisposition(projectId: string, itemId: string, disposition: FeedItemDisposition): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.setDisposition(projectId, itemId, disposition));
  }

  restoreToFeed(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.restore(projectId, itemId));
  }

  undoIgnore(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.undoIgnore(projectId, itemId));
  }

  place(projectId: string, itemId: string): FeedItemPlace {
    return this.ports.feed.query.place(projectId, itemId);
  }

  putBack(projectId: string, itemId: string, revision: number, before: FeedItemPlace): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.putBack(projectId, itemId, revision, before));
  }

  /** The person's own add-to-Inbox entry of an item, as they see it now. */
  manualEntry(projectId: string, itemId: string): InboxEntryRecord | undefined {
    return this.ports.attention.query.seenForSubject(projectId, "feed_item", itemId).find(entry => entry.reason === "manual");
  }

  /** Undoes adding an item to the Inbox: its entry is closed as `status` says, only while it waits as adding left it. */
  leaveInbox(projectId: string, itemId: string, added: { entry_id: string; revision: number; status: "done" | "dismissed" }): FeedItemRecord {
    const entry = this.manualEntry(projectId, itemId);
    if (entry?.entry_id !== added.entry_id || entry.revision !== added.revision || entry.status !== "open") {
      throw feedErrors.revision_conflict("Inbox entry changed after the change being undone", { key: "feed.error.undo-changed" });
    }
    this.setInboxEntryStatus(projectId, added.entry_id, added.status);
    return this.getFeedItem(projectId, itemId);
  }

  markRead(projectId: string, itemId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.markRead(projectId, itemId));
  }

  linkGoal(projectId: string, itemId: string, goalId: string, disposition: "promoted"): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.linkGoal(projectId, itemId, goalId, disposition));
  }

  attachGoal(projectId: string, itemId: string, goalId: string): FeedItemRecord {
    return feedItemRecord(this.ports.feed.commands.attachGoal(projectId, itemId, goalId));
  }

  private isArchived(projectId: string, itemId: string): boolean {
    return this.ports.feed.query.exists(itemId) && isIgnored(this.getFeedItem(projectId, itemId));
  }

  private assertNotIgnored(projectId: string, itemId: string): void {
    if (this.isArchived(projectId, itemId)) {
      throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
    }
  }
}

function isFeedEntry(entry: AttentionEntryRecord): boolean {
  return entry.owner_plugin_uuid === FEED_PLUGIN_ID;
}

function requireFeedEntry(entry: AttentionEntryRecord): AttentionEntryRecord {
  if (!isFeedEntry(entry)) throw feedErrors.entry_not_found("Inbox entry not found", { key: "feed.error.entry-not-found" });
  return entry;
}

export interface FeedSubjects {
  feedItemExists(itemId: string): boolean;
  sourceExists(projectId: string, sourceId: string): boolean;
}

export interface FeedAssemblyPorts extends Pick<FeedApplicationPorts,
  "outRules" | "deferCapture" | "history" | "captureJudgment" | "homeJudgment" | "inboxJudgment" | "commitJudged" | "projectId" | "subscribeInboxCreated" | "appendEvent"> {
  readonly sql: FeedSql;
  readonly ledger: FeedModuleOptions["ledger"];
  attention(subjects: FeedSubjects): FeedAttentionPort;
}

export function assembleFeedApplication(ports: FeedAssemblyPorts): FeedApplication {
  const { sql, appendEvent } = ports;
  const sources = new SourcesModule(sql);
  let feed!: FeedModule;
  const attention = ports.attention({
    feedItemExists: (itemId) => feed.query.exists(itemId),
    sourceExists: (projectId, sourceId) => {
      try { sources.query.get(projectId, sourceId); return true; }
      catch (error) { if (error instanceof ActionError && error.code === "sources.not_found") return false; throw error; }
    },
  });
  feed = new FeedModule(sql, attention, {
    ledger: ports.ledger,
    eventSink: event => appendEvent(event.project_id, "feed_item", event.item_id, event.type, event.reason, event.payload, event.at),
  });
  return new FeedApplication({
    changed: sql.changed,
    historyReads: historyReads(sql),
    sources, feed, attention, appendEvent, signals: new SignalsModule(sql).commands,
    subscribeInboxCreated: ports.subscribeInboxCreated,
    outRules: ports.outRules,
    deferCapture: ports.deferCapture,
    history: ports.history,
    sql, projectId: ports.projectId, commitJudged: ports.commitJudged,
    captureJudgment: ports.captureJudgment,
    inboxJudgment: ports.inboxJudgment,
    homeJudgment: ports.homeJudgment,
    transaction: <T>(operation: () => T) => sql.transaction(operation),
    listener: {
      listRuns: (projectId, page) => listListenerRuns(sql, projectId, page),
      getRunByOperationId: (projectId, operationId) => getListenerRunByOperationId(sql, projectId, operationId),
      saveRun: run => saveListenerRun(sql, run),
      recoverInterruptedRuns: before => recoverInterruptedListenerRuns(sql, before),
      countSetAside: () => countSetAsideDeliveries(sql),
      countMissing: () => countMissingDeliveries(sql),
      checkpoint: (projectId, sourceId, at) => readListenerCheckpoint(sql, projectId, sourceId, at),
      writeCursor: (projectId, sourceId, cursor, at) => writeListenerCursor(sql, projectId, sourceId, cursor, at),
      deleteSourceState: (sourceId) => deleteListenerSourceState(sql, sourceId),
    },
  });
}

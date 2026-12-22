import { AsyncLocalStorage } from "node:async_hooks";
import type { AttentionEntryRecord, AttentionReason as ModuleAttentionReason, AttentionStatus as ModuleAttentionStatus, AttentionSubjectType as ModuleAttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError, platformErrorKind, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PAGE_SIZE, FEED_PLUGIN_ID, FEED_SOURCE_RUN_PAGE_SIZE } from "./constants.js";
import { feedErrors, type FeedAttentionReason, type FeedItemPage } from "./contract/feed.js";
import { feedSourceUiKind } from "./helpers.js";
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
  countSetAsideDeliveries,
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

interface QueuedEntry { project_id: string; owner_plugin_uuid: string; entry_id: string }
interface JudgmentReads {
  feedItem(projectId: string, itemId: string): FeedItemRecord;
  inboxEntry(projectId: string, entryId: string): InboxEntryRecord;
  judgedRuleIds(item: FeedItemRecord): string[];
}
interface JudgmentCommitWaiter {
  readonly promise: Promise<void>;
  commit(): void;
  rollback(): void;
}
const activeJudgmentCommit = new AsyncLocalStorage<JudgmentCommitWaiter>();

/**
 * Defers queued judgments scheduled inside `body` until the enclosing transaction commits.
 * If the transaction rolls back (or fails before commit), the gate rejects and queued judgments never run.
 */
export function runWithJudgmentCommitGate<T>(body: (gate: { commit(): void; rollback(): void }) => T): T {
  let settled = false;
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  promise.catch(() => {});
  const waiter: JudgmentCommitWaiter = {
    promise,
    commit: () => { if (!settled) { settled = true; resolve(); } },
    rollback: () => { if (!settled) { settled = true; reject(new ActionError("actions.cancelled", "Transaction rolled back", { text_key: "common.error.cancelled" })); } },
  };
  return activeJudgmentCommit.run(waiter, () => body(waiter));
}

const afterTheStep = (): Promise<void> => activeJudgmentCommit.getStore()?.promise ?? Promise.resolve();
const isCancelled = (error: unknown): boolean => error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "cancelled";

async function judgeEach<T>(subjects: readonly T[], judge: (subject: T) => unknown, untried?: (rest: T[]) => void): Promise<void> {
  let failed: { error: unknown } | undefined;
  for (const [index, subject] of subjects.entries()) {
    try { await judge(subject); }
    catch (error) {
      if (isCancelled(error)) { untried?.(subjects.slice(index + 1)); throw error; }
      failed ??= { error };
    }
  }
  if (failed) throw failed.error;
}

function createJudgmentQueue(ports: Pick<FeedApplicationPorts, "captureJudgment" | "homeJudgment" | "inboxJudgment">, reads: JudgmentReads) {
  const items: FeedItemRecord[] = [];
  const entries = new Map<string, QueuedEntry>();
  const queueEntry = (entry: QueuedEntry): void => { entries.set(JSON.stringify([entry.project_id, entry.entry_id]), entry); };
  const requeueEntries = (rest: readonly QueuedEntry[]): void => { for (const entry of rest) queueEntry(entry); };
  const takeEntries = (entryIds?: readonly string[]): QueuedEntry[] => {
    const selected = entryIds ? new Set(entryIds) : null;
    const taken = [...entries.values()].filter(entry => !selected || selected.has(entry.entry_id));
    for (const entry of taken) entries.delete(JSON.stringify([entry.project_id, entry.entry_id]));
    return taken;
  };
  const takeEntriesOfItems = (itemIds: ReadonlySet<string>, alreadyQueued: ReadonlySet<string>): QueuedEntry[] => {
    const own = [...entries].filter(([key]) => !alreadyQueued.has(key)).flatMap(([, queued]) => {
      try {
        const entry = reads.inboxEntry(queued.project_id, queued.entry_id);
        return entry.subject_type === "feed_item" && itemIds.has(entry.subject_id) ? [queued.entry_id] : [];
      } catch (error) { if (error instanceof ActionError && error.code === "feed.entry_not_found") return []; throw error; }
    });
    return takeEntries(own);
  };
  const judgeItems = (queued: readonly FeedItemRecord[], caller?: ActionCallContext, untried?: (rest: FeedItemRecord[]) => void): Promise<void> =>
    judgeEach(queued, async ({ project_id, item_id }) => {
      let item: FeedItemRecord;
      try { item = reads.feedItem(project_id, item_id); }
      catch (error) { if (error instanceof ActionError && error.code === "feed.item_not_found") return; throw error; }
      await judgeEach([
        () => ports.captureJudgment?.({ project_id: item.project_id, item_id: item.item_id, rule_ids: reads.judgedRuleIds(item) }, caller),
        () => ports.homeJudgment?.({ kind: "feed_item", id: item.item_id, project_id: item.project_id }, caller),
      ], run => run());
    }, untried);
  const judgeEntries = (queued: readonly QueuedEntry[], caller?: ActionCallContext, untried?: (rest: QueuedEntry[]) => void): Promise<void> =>
    judgeEach(queued, async event => {
      let entry: InboxEntryRecord;
      try { entry = reads.inboxEntry(event.project_id, event.entry_id); }
      catch (error) { if (error instanceof ActionError && error.code === "feed.entry_not_found") return; throw error; }
      if (entry.status !== "open" && entry.status !== "in_progress") return;
      await judgeEach([
        () => ports.inboxJudgment?.(entry, caller),
        () => ports.homeJudgment?.({ kind: "inbox_entry", id: attentionEntryKey(entry), project_id: entry.project_id }, caller),
      ], run => run());
    }, untried);
  return {
    queueItem: (item: FeedItemRecord): void => { if (ports.captureJudgment || ports.homeJudgment) items.push(item); },
    queueEntry,
    flush: async (caller?: ActionCallContext): Promise<void> => {
      const taken = items.splice(0);
      await afterTheStep();
      await judgeEach([() => judgeItems(taken, caller, rest => items.unshift(...rest)), () => judgeEntries(takeEntries(), caller, requeueEntries)], run => run());
    },
    flushEntries: async (caller?: ActionCallContext, entryIds?: readonly string[]): Promise<void> => {
      const taken = takeEntries(entryIds);
      await afterTheStep();
      await judgeEntries(taken, caller, requeueEntries);
    },
    judgeOwn: <T>(step: () => T, caller?: ActionCallContext, also: readonly FeedItemRecord[] = []): Promise<T> => {
      const queuedItems = items.length, alreadyQueued = new Set(entries.keys());
      let result: T;
      try { result = step(); }
      catch (error) {
        items.length = queuedItems;
        for (const key of [...entries.keys()]) if (!alreadyQueued.has(key)) entries.delete(key);
        throw error;
      }
      const ownItems = items.splice(queuedItems);
      const ownEntries = takeEntries([...entries].filter(([key]) => !alreadyQueued.has(key)).map(([, entry]) => entry.entry_id));
      const judged = new Set([...ownItems, ...also].map(item => item.item_id));
      return afterTheStep().then(() => judgeEach([
        () => judgeItems([...ownItems, ...also], caller),
        () => judgeEntries(ownEntries, caller),
        () => judgeEntries(takeEntriesOfItems(judged, alreadyQueued), caller),
      ], run => run())).then(() => result);
    },
  };
}

/** Product operations over module facts; connection and lifecycle are supplied by the host. */
export class FeedApplication {
  readonly reads: ReturnType<typeof createFeedReads>;
  readonly sources: ReturnType<typeof createFeedSources>;
  readonly outRules: ReturnType<typeof createFeedOutRules>;
  readonly capture: ReturnType<typeof createFeedCapture>;
  private readonly judgments: ReturnType<typeof createJudgmentQueue>;

  constructor(private readonly ports: FeedApplicationPorts) {
    this.reads = createFeedReads(ports);
    this.sources = createFeedSources(ports);
    this.outRules = createFeedOutRules(ports);
    this.capture = createFeedCapture(ports, {
      isArchived: (projectId, itemId) => this.isArchived(projectId, itemId),
      ensureInboxEntryForFeedItem: (projectId, itemId, reason, detail) => this.ensureInboxEntryForFeedItem(projectId, itemId, reason, detail),
      setInboxEntryStatus: (projectId, entryId, status) => this.setInboxEntryStatus(projectId, entryId, status),
    });
    this.judgments = createJudgmentQueue(ports, {
      feedItem: (projectId, itemId) => this.getFeedItem(projectId, itemId),
      inboxEntry: (projectId, entryId) => this.getInboxEntry(projectId, entryId),
      judgedRuleIds: item => this.outRules.list(item.project_id).filter(rule => rule.judgment && feedOutRuleMatches(rule, item)).map(rule => rule.rule_id),
    });
    ports.subscribeInboxCreated(entry => this.judgments.queueEntry(entry));
  }

  snapshot(projectId: string, page: FeedItemPage = { limit: FEED_PAGE_SIZE, offset: 0 }): FeedSnapshot & { next_cursor: string | null } {
    const { items, ...directory } = this.directory(projectId, page);
    return { ...directory, feed_items: [...items], attention_entries: this.listInboxEntries(projectId) };
  }

  directory(projectId: string, page: FeedItemPage, earlierRuns?: { source_id: string; cursor: string }) {
    const sources = this.ports.sources.query.list(projectId).map((source) => this.sources.record(source));
    const feedItems = this.reads.messagePage(projectId, page);
    const runs: FeedSourceRunRecord[] = [], run_cursors: Record<string, string | null> = {};
    for (const source of sources) {
      const cursor = earlierRuns?.source_id === source.source_id ? earlierRuns.cursor : null;
      const latest = this.runPage(projectId, { cursor, page_size: FEED_SOURCE_RUN_PAGE_SIZE }, source.source_id);
      runs.push(...latest.items);
      run_cursors[source.source_id] = latest.next_cursor;
    }
    return { sources, ...feedItems, runs, run_cursors, set_aside: this.ports.listener.countSetAside(), out_rules: this.ports.outRules?.list(projectId) ?? [] };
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
  }): { item: FeedItemRecord; created: boolean; updated: boolean } {
    const result = this.ports.feed.commands.ingest({
      project_id: input.source.project_id, source_id: input.source.source_id, source_kind: input.source.kind,
      source_label: input.source.name, provider: feedSourceUiKind(input.source), external_id: input.externalId,
      signal: input.signal, refresh: input.refresh, title: input.title, summary: input.summary, body: input.body,
      url: input.url, kind: input.kind, priority: input.priority, tags: input.tags, author: input.author,
      occurred_at: input.occurredAt, source_created_at: input.sourceCreatedAt, source_updated_at: input.sourceUpdatedAt,
      attention: input.attention, material: input.material ? { ...input.material } : undefined,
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
    afterWrite?: (result: { item: FeedItemRecord; created: boolean; updated: boolean }) => void,
  ): Promise<{ item: FeedItemRecord; created: boolean; updated: boolean }> {
    return this.judgments.judgeOwn(() => {
      const result = this.ingestItem(input);
      afterWrite?.(result);
      return result;
    }, caller);
  }

  evaluateItems(projectId: string, itemIds: readonly string[], caller?: ActionCallContext): Promise<{ evaluated: number }> {
    const items = [...new Set(itemIds)].map((id) => this.getFeedItem(projectId, id));
    return this.judgments.judgeOwn(() => { for (const item of items) this.capture.afterIngest(item); }, caller, items).then(() => ({ evaluated: items.length }));
  }

  flushPendingJudgments(caller?: ActionCallContext): Promise<void> {
    return this.judgments.flush(caller);
  }

  flushPendingInboxJudgments(caller?: ActionCallContext, entryIds?: readonly string[]): Promise<void> {
    return this.judgments.flushEntries(caller, entryIds);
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
  "outRules" | "deferCapture" | "history" | "captureJudgment" | "homeJudgment" | "inboxJudgment" | "subscribeInboxCreated" | "appendEvent"> {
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
      checkpoint: (projectId, sourceId, at) => readListenerCheckpoint(sql, projectId, sourceId, at),
      writeCursor: (projectId, sourceId, cursor, at) => writeListenerCursor(sql, projectId, sourceId, cursor, at),
      deleteSourceState: (sourceId) => deleteListenerSourceState(sql, sourceId),
    },
  });
}

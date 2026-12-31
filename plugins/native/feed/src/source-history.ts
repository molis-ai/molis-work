import { stringItems } from "@molis-ai/molis-work-contracts/platform/json";
import type { FeedApplication } from "./application.js";
import type { FeedApplicationPorts } from "./application-support.js";
import { FEED_CONTENT_LEDGER_BATCH, isFeedBodyRef, type FeedContentRelease } from "./constants.js";
import { feedErrors } from "./contract/feed.js";
import { sourceDeletedAt, type SourceRecord } from "./contract/sources.js";
import { journalReason } from "./helpers.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import type { FeedSourceService } from "./source-service.js";
import { FEED_UNASSIGNED_BODY_HOLDER } from "./store/history-reads.js";

export interface FeedSourceHistory {
  release(input: { project_id: string; source_id: string }): FeedSourceHistoryRelease;
}

export interface FeedHistoryReleasePorts {
  reclaim(contentRefs: string[]): Promise<FeedContentRelease>;
  release(contentRefs: string[]): Promise<FeedContentRelease>;
}

export interface FeedSourceHistoryHolding {
  content_refs: readonly string[];
}

export interface FeedSourceHistoryRelease {
  bodies_deleted: number;
  bodies_kept: number;
  complete: boolean;
}

/** The run receipt names the bodies a pull holds; Feed writes the list, the Home-wide count reads it. */
export const FEED_RECEIPT_CONTENT_REFS = "content_refs";

export function receiptContentRefs(receipt: unknown): string[] {
  const refs = receipt !== null && typeof receipt === "object" ? (receipt as Record<string, unknown>)[FEED_RECEIPT_CONTENT_REFS] : undefined;
  return stringItems(refs);
}

export function withReceiptContentRefs(receipt: Record<string, unknown> | null, refs: Iterable<string>): Record<string, unknown> {
  const merged = [...new Set([...receiptContentRefs(receipt), ...refs])].sort();
  return { ...receipt, ...(merged.length > 0 ? { [FEED_RECEIPT_CONTENT_REFS]: merged } : {}) };
}

export async function releaseHeldHistory(held: FeedSourceHistoryHolding, ports: FeedHistoryReleasePorts): Promise<FeedSourceHistoryRelease> {
  const bodies = held.content_refs.filter(isFeedBodyRef);
  let deleted = 0, kept = 0;
  for (let start = 0; ; start += FEED_CONTENT_LEDGER_BATCH) {
    const end = start + FEED_CONTENT_LEDGER_BATCH, batch = bodies.slice(start, end);
    const outcome = await (end >= bodies.length ? ports.release(batch) : ports.reclaim(batch));
    deleted += outcome.bodies_deleted;
    kept += outcome.bodies_kept;
    if (end >= bodies.length) break;
  }
  return { bodies_deleted: deleted, bodies_kept: kept, complete: true };
}

// R8 C-11: the evidence service admits holder keys of at most 200 characters per installation (S-98).
const LEDGER_HOLDER_MAX_LENGTH = 200;
export function feedBodyHolder(value: unknown): string {
  const source = typeof value === "string" ? value.trim() : "";
  return source && source.length <= LEDGER_HOLDER_MAX_LENGTH ? source : FEED_UNASSIGNED_BODY_HOLDER;
}

// R8 owner catalog: Feed's existing evidence ledger page size.
export const PROJECT_BODY_BATCH_SIZE = 200;

function* keptBodyPages(feed: FeedApplication, sourceId: string): Generator<string[]> {
  for (const page of feed.reads.history(sourceId)) {
    const refs = page.filter(isFeedBodyRef);
    if (refs.length) yield refs;
  }
}

export function* keptProjectBodyPages(feed: FeedApplication): Generator<{ source_id: string; refs: string[] }> {
  let currentSourceId: string | null = null;
  let batch: string[] = [];
  for (const page of feed.reads.projectBodyRefs()) {
    for (const row of page) {
      if (!isFeedBodyRef(row.ref)) continue;
      const sourceId = feedBodyHolder(row.source_id);
      if (currentSourceId !== null && (sourceId !== currentSourceId || batch.length >= PROJECT_BODY_BATCH_SIZE)) {
        yield { source_id: currentSourceId, refs: batch };
        batch = [];
      }
      currentSourceId = sourceId;
      batch.push(row.ref);
    }
  }
  if (currentSourceId !== null && batch.length > 0) yield { source_id: currentSourceId, refs: batch };
}

export function collectSourceHistoryHolding(feed: FeedApplication, sourceId: string): FeedSourceHistoryHolding {
  const content_refs: string[] = [];
  for (const batch of keptBodyPages(feed, sourceId)) content_refs.push(...batch);
  return { content_refs };
}

export async function releaseHistoryPages(feed: FeedApplication, sourceId: string, ports: FeedHistoryReleasePorts): Promise<FeedSourceHistoryRelease> {
  let deleted = 0, kept = 0;
  for (const batch of keptBodyPages(feed, sourceId)) {
    const outcome = await ports.reclaim(batch);
    deleted += outcome.bodies_deleted;
    kept += outcome.bodies_kept;
  }
  const last = await ports.release([]);
  return { bodies_deleted: deleted + last.bodies_deleted, bodies_kept: kept + last.bodies_kept, complete: true };
}

function releaseSourceHistory(ports: FeedApplicationPorts, projectId: string, sourceId: string): void {
  if (!ports.history) return;
  let outcome: FeedSourceHistoryRelease;
  try { outcome = ports.history.release({ project_id: projectId, source_id: sourceId }); }
  catch { outcome = { bodies_deleted: 0, bodies_kept: 0, complete: false }; }
  ports.appendEvent(projectId, "feed_source", sourceId, "feed_source.history_released",
    journalReason(outcome.complete ? "feed.journal.history-released" : "feed.journal.history-partly-released"),
    { ...outcome }, new Date().toISOString());
}

/** Retires a source in one transaction: with its local history, the Items, pulls and fault entries go; otherwise they stay. */
export function retireFeedSource(
  ports: FeedApplicationPorts,
  projectId: string,
  sourceId: string,
  historyDecision: SourceHistoryDecision,
  toRecord: (source: SourceRecord) => FeedSourceRecord,
): FeedSourceRecord {
  const retired = ports.transaction(() => {
    const now = new Date().toISOString();
    if (historyDecision === "delete_local_history") {
      ports.feed.commands.deleteBySource(projectId, sourceId);
      ports.signals.deleteBySource(sourceId);
      ports.attention.commands.deleteSubject(projectId, "source_fault", sourceId);
      ports.listener.deleteSourceState(sourceId);
    } else {
      for (const entry of ports.attention.query.findForSubject(projectId, "source_fault", sourceId)) {
        if (entry.status === "open" || entry.status === "in_progress") ports.attention.commands.setStatus(projectId, entry.entry_id, "dismissed");
      }
    }
    const record = toRecord(ports.sources.commands.retire(projectId, sourceId, historyDecision, now));
    ports.appendEvent(projectId, "feed_source", sourceId, "feed_source.deleted",
      journalReason(historyDecision === "delete_local_history" ? "feed.journal.deleted-with-history" : "feed.journal.deleted-history-kept"),
      { history_decision: historyDecision }, now);
    return record;
  });
  if (historyDecision === "delete_local_history") releaseSourceHistory(ports, projectId, sourceId);
  return retired;
}

/** Deleting a source whose history may leave the Home, holding the sync lease across collection and commit. */
export async function removeFeedSource(
  service: FeedSourceService,
  sourceId: string,
  historyDecision: SourceHistoryDecision,
  retire: (released: FeedSourceHistoryRelease | null, run: () => FeedSourceRecord) => FeedSourceRecord = (_released, run) => run(),
): Promise<FeedSourceRecord> {
  const { acquireSync, releaseHistory, commit } = service.ports;
  if (!releaseHistory || !commit) return service.delete(sourceId, historyDecision);
  const ensureActive = () => {
    if (sourceDeletedAt(service.feed.sources.get(service.projectId, sourceId))) {
      throw feedErrors.source_not_found("Source was deleted", { key: "feed.error.source-not-found" });
    }
  };
  if (historyDecision !== "delete_local_history") {
    ensureActive();
    return await commit(() => retire(null, () => service.delete(sourceId, historyDecision)));
  }
  const releaseLease = acquireSync?.(service.projectId, sourceId);
  try {
    ensureActive();
    const holding = collectSourceHistoryHolding(service.feed, sourceId);
    const deleted = await commit(() => retire(null, () => service.delete(sourceId, historyDecision)));
    let outcome: FeedSourceHistoryRelease;
    try { outcome = await releaseHistory({ project_id: service.projectId, source_id: sourceId, holding }); }
    catch { outcome = { bodies_deleted: 0, bodies_kept: holding.content_refs.length, complete: false }; }
    await commit(() => {
      service.ports.appendEvent(service.projectId, sourceId, "feed_source.history_released",
        journalReason(outcome.complete ? "feed.journal.history-released" : "feed.journal.history-partly-released"), { ...outcome });
    }).catch(() => undefined);
    return deleted;
  } finally {
    releaseLease?.();
  }
}

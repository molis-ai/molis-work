import type { SourceRecord } from "./contract/sources.js";
import type { FeedApplicationPorts } from "./application-ports.js";
import { FEED_CONTENT_LEDGER_BATCH, isFeedBodyRef, type FeedContentRelease } from "./content-ledger.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import { journalReason } from "./journal-reason.js";

export interface FeedSourceHistory {
  release(input: { project_id: string; source_id: string }): FeedSourceHistoryRelease;
}

export interface FeedHistoryReleasePorts {
  /** This source's hold on exactly these bodies goes, then each that nobody else holds (`services.evidence.reclaim`): every batch but the last. */
  reclaim(contentRefs: string[]): Promise<FeedContentRelease>;
  /** Every hold this source has left goes, then each of these bodies nobody else holds (`services.evidence.release`): the last batch. */
  release(contentRefs: string[]): Promise<FeedContentRelease>;
}

export async function releaseHeldHistory(held: FeedSourceHistoryHolding, ports: FeedHistoryReleasePorts): Promise<FeedSourceHistoryRelease> {
  const bodies = held.content_refs.filter(isFeedBodyRef);
  let deleted = 0, kept = 0;
  for (let start = 0; ; start += FEED_CONTENT_LEDGER_BATCH) {
    const end = start + FEED_CONTENT_LEDGER_BATCH, batch = bodies.slice(start, end);
    const outcome = await (end >= bodies.length ? ports.release(batch) : ports.reclaim(batch));
    deleted += outcome.bodies_deleted; kept += outcome.bodies_kept;
    if (end >= bodies.length) break;
  }
  return { bodies_deleted: deleted, bodies_kept: kept, complete: true };
}

/** What one source's history held on to, read before its rows are deleted. */
export interface FeedSourceHistoryHolding {
  /** Evidence bodies its materials and its pulls pointed at. */
  content_refs: readonly string[];
}

export interface FeedSourceHistoryRelease {
  bodies_deleted: number;
  /** Still referenced by something else, or not provably unreferenced. */
  bodies_kept: number;
  complete: boolean;
}

/** The run receipt names the bodies a pull holds; Feed writes the list, the Home-wide count reads it. */
export const FEED_RECEIPT_CONTENT_REFS = "content_refs";

export function receiptContentRefs(receipt: unknown): string[] {
  const refs = receipt !== null && typeof receipt === "object" ? (receipt as Record<string, unknown>)[FEED_RECEIPT_CONTENT_REFS] : undefined;
  return Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === "string") : [];
}

export function withReceiptContentRefs(receipt: Record<string, unknown> | null, refs: Iterable<string>): Record<string, unknown> {
  const merged = [...new Set([...receiptContentRefs(receipt), ...refs])].sort();
  return { ...receipt, ...(merged.length > 0 ? { [FEED_RECEIPT_CONTENT_REFS]: merged } : {}) };
}

function releaseSourceHistory(
  ports: FeedApplicationPorts,
  projectId: string,
  sourceId: string,
): void {
  if (!ports.history) return;
  let outcome: FeedSourceHistoryRelease;
  try {
    outcome = ports.history.release({ project_id: projectId, source_id: sourceId });
  } catch {
    outcome = { bodies_deleted: 0, bodies_kept: 0, complete: false };
  }
  ports.appendEvent(
    projectId,
    "feed_source",
    sourceId,
    "feed_source.history_released",
    journalReason(outcome.complete ? "feed.journal.history-released" : "feed.journal.history-partly-released"),
    { ...outcome },
    new Date().toISOString(),
  );
}

/**
 * Retires a source in one transaction: with its local history, the Items, pulls and fault entries go; otherwise they stay
 * as the record they were. Runtime releases external history in bounded pages before entering this transaction;
 * afterward the injected receipt is journaled without reading the deleted rows again.
 */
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
      // Only a successful sync resolves a fault, and a retired source can no longer sync. The entry stays as a
      // closed reference, like the retained items' own entries, instead of asking for a fix that cannot happen.
      for (const entry of ports.attention.query.findForSubject(projectId, "source_fault", sourceId)) {
        if (entry.status === "open" || entry.status === "in_progress") {
          ports.attention.commands.setStatus(projectId, entry.entry_id, "dismissed");
        }
      }
    }
    const record = toRecord(ports.sources.commands.retire(projectId, sourceId, historyDecision, now));
    ports.appendEvent(
      projectId,
      "feed_source",
      sourceId,
      "feed_source.deleted",
      journalReason(historyDecision === "delete_local_history" ? "feed.journal.deleted-with-history" : "feed.journal.deleted-history-kept"),
      { history_decision: historyDecision },
      now,
    );
    return record;
  });
  if (historyDecision === "delete_local_history") releaseSourceHistory(ports, projectId, sourceId);
  return retired;
}

import type { FeedApplication } from "./application.js";
import { ACTION_ERROR_CODE } from "@molis-ai/molis-work-contracts/platform/actions";
import { SOURCE_PULL_EVIDENCE_KEY_MISSING, type SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
export function cursorForMaterials(current: unknown, materials: SourcePullResult["materials"]): unknown {
  if (materials.length === 0) return current;
  const newest = [...materials].sort((left, right) => right.captured_at.localeCompare(left.captured_at))[0]!;
  return {
    ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
    lastCapturedAt: newest.captured_at,
    ...(newest.published_at ? { lastPublishedAt: newest.published_at } : {}),
    lastCandidateId: newest.candidate_id,
  };
}

export function terminalErrorCode(result: SourcePullResult): string | null {
  if (!["failed", "cancelled", "reconciliation_required"].includes(result.outcome)) return null;
  const receiptCode = result.receipts
    .map((receipt) => receipt && typeof receipt === "object" && "errorCode" in receipt ? receipt.errorCode : undefined)
    .find(isSafeCode);
  if (receiptCode) return receiptCode;
  const stopReason = result.budget && typeof result.budget === "object" && "stopReason" in result.budget ? result.budget.stopReason : undefined;
  if (isSafeCode(stopReason)) return stopReason;
  return "feed." + (result.outcome === "failed" ? "provider_failed" : result.outcome);
}

export function safeErrorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  return isSafeCode(code) ? code : "feed.provider_interrupted";
}

function isSafeCode(value: unknown): value is string {
  return typeof value === "string" && (ACTION_ERROR_CODE.test(value) || /^[a-z][a-z0-9_]{1,63}$/u.test(value));
}

export function interruptedText(code: string) {
  if (code === "feed_parse_failed") return { key: "feed.run.not-rss-atom" };
  if (code === "feed_unavailable") return { key: "feed.run.source-unavailable" };
  if (code === "budget_exhausted") return { key: "feed.error.search-limit" };
  if (code === SOURCE_PULL_EVIDENCE_KEY_MISSING) return { key: "feed.error.evidence-key-missing" };
  return { key: "feed.error.pull-interrupted" };
}

export function resolveSourceFaults(feed: FeedApplication, projectId: string, sourceId: string): void {
  for (const entry of feed.listInboxEntries(projectId)) {
    if (
      entry.subject_type === "source_fault"
      && entry.subject_id === sourceId
      && (entry.status === "open" || entry.status === "in_progress")
    ) {
      feed.setInboxEntryStatus(projectId, entry.entry_id, "done");
    }
  }
}

import { WEB_SEARCH_QUOTA_EXHAUSTED } from "@molis-ai/molis-work-contracts/services/web-search";
import type { FeedSourceRunRecord } from "./projection.js";
import type { FeedUiSourceRun } from "./ui.js";

export const FEED_PLUGIN_ID = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
// Initial size of the message and material reading panes.
export const FEED_PAGE_SIZE = 200;
// Feed's own choice for a source's pull history: the latest page of runs per source; earlier runs follow the page's cursor.
export const FEED_SOURCE_RUN_PAGE_SIZE = 20;
/** Plugins Feed calls by name: their `plugin_uuid`, as their Manifests declare it (a plugin never imports another plugin's code). */
export const INBOX_PLUGIN_ID = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1";
export const GOALS_PLUGIN_ID = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";

/** A capture rule writes the matched message as a pinned version of this type. */
export const FEED_CAPTURE_ARTIFACT_TYPE_ID = "io.molis.work.feed.capture";
export const FEED_CAPTURE_SCHEMA_VERSION = 1;

/**
 * The evidence bodies Feed's sources hold (specs/unified-partition-plugins §5, batch 109).
 * Only the bodies the evidence ledger counts: what the Home's evidence store names.
 */
const BODY_REF = /^molis-work-evidence\/sha256\/[0-9a-f]{64}$/u;
export const isFeedBodyRef = (contentRef: string): boolean => BODY_REF.test(contentRef);
/** Feed's own batch: the most references it names in one call, so each hold or release it makes is one bounded write. */
export const FEED_CONTENT_LEDGER_BATCH = 5_000;
export interface FeedContentRelease { bodies_deleted: number; bodies_kept: number; complete: boolean }

/**
 * Where Feed keeps what is handed to it: a workflow's handoffs, and everything else that is put in (a person through placement or a
 * floating bar, an assistant, MCP). The caller's audience decides which, never the input; neither is a source someone follows, so
 * neither is offered to system search.
 */
export const HAND_IN_SOURCES = {
  workflow: { id: "workflow-handoffs", kind: "workflow", nameKey: "feed.hand-in.workflow.name", name: "Workflows", descriptionKey: "feed.hand-in.workflow.description", description: "Items handed to Feed or Inbox by workflows" },
  other: { id: "hand-ins", kind: "hand_in", nameKey: "feed.hand-in.other.name", name: "Added items", descriptionKey: "feed.hand-in.other.description", description: "Items added to Feed or Inbox through placement, the floating bar, the assistant, or MCP" },
} as const;

export function isHandInSource(sourceId: string): boolean {
  return sourceId === HAND_IN_SOURCES.workflow.id || sourceId === HAND_IN_SOURCES.other.id;
}

/**
 * Why a pull did not bring anything new, as a person reads it; each caller says it from its own key table.
 * Keep this module SDK-free so browser bundles never pull extra runtime text helpers.
 */
export type FeedRunFailure = "kept" | "refused" | "not_feed" | "unusable" | "unavailable" | "search_quota";

export function feedRunHttpStatus(receipt: FeedSourceRunRecord["receipt"]): number | undefined {
  if (typeof receipt?.http_status === "number") return receipt.http_status;
}

export function feedRunFailure(run: Pick<FeedUiSourceRun, "phase" | "outcome" | "error_code" | "http_status">): FeedRunFailure | null {
  if (run.phase === "running") return null;
  if (run.phase === "interrupted") return "kept";
  if (!run.error_code && run.outcome !== "failed" && run.outcome !== "cancelled" && run.outcome !== "reconciliation_required") return null;
  if (run.error_code === WEB_SEARCH_QUOTA_EXHAUSTED) return "search_quota";
  if (run.http_status === 401 || run.http_status === 403) return "refused";
  if (run.error_code === "protocol_invalid" || run.error_code === "provider_protocol_invalid" || run.error_code === "feed_parse_failed") {
    return run.http_status !== undefined && run.http_status >= 200 && run.http_status < 300 ? "not_feed" : "unusable";
  }
  if (run.error_code === "provider_unavailable" || run.error_code === "feed_unavailable") return "unavailable";
  return "kept";
}

// Where Feed uses a judgment, and what a rule may answer there (M9, specs/plugin-specials-demotion).
export const FEED_CAPTURE_USE_ID = "feed.capture";
/** Feed's 「进入 Inbox」 option; the value is the one rules recorded when the option was first offered. */
export const INBOX_ADMIT_OPTION_ID = "inbox.admit";
export const FEED_REAUTH_OPTION_ID = "feed.reauth";
export const FEED_OPEN_OPTION_ID = "feed.open";
export const FEED_SAVE_OPTION_ID = "feed.save";
export const FEED_PROMOTE_OPTION_ID = "feed.promote";
export const FEED_ARCHIVE_OPTION_ID = "feed.archive";
export const SYSTEM_INBOX_ADMIT_FUNCTION_KEY = "system_admit_inbox";

export const FEED_CAPTURE_DISPOSITION_IDS: readonly string[] = [
  INBOX_ADMIT_OPTION_ID,
  FEED_SAVE_OPTION_ID,
  FEED_PROMOTE_OPTION_ID,
  FEED_ARCHIVE_OPTION_ID,
];

export function defaultFeedCaptureOptionIds(canAdmit: boolean): string[] {
  return canAdmit ? [...FEED_CAPTURE_DISPOSITION_IDS, FEED_OPEN_OPTION_ID] : [];
}

/** Footer dispositions on a Feed item. `feed.open` maps to "stay in Feed" and is not a footer button. */
export function visibleFeedDispositionIds(
  suggested: readonly string[] | null | undefined,
  canAdmit: boolean,
): string[] {
  if (!canAdmit) return [];
  const offered = [...FEED_CAPTURE_DISPOSITION_IDS];
  const suggestedIds = suggested ?? [];
  const picked = offered.filter((id) => suggestedIds.includes(id));
  if (picked.length > 0) return picked;
  if (suggestedIds.includes(FEED_OPEN_OPTION_ID)) {
    return offered.filter((id) => id !== INBOX_ADMIT_OPTION_ID);
  }
  return offered;
}

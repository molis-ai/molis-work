import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedOutRuleMatch } from "./page-schema.js";
import type { FeedUiPreset } from "./ui.js";
import type { FeedItemRecord as CanonicalFeedItem, FeedMaterialRecord as CanonicalFeedMaterial } from "./contract/feed.js";
import type { SourceRecord, SourceSchedule } from "./contract/sources.js";
import type { AttentionEntryRecord, AttentionReason, AttentionStatus, AttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ListenerRunRecord } from "./contract/signals.js";
export type { FeedItemDisposition } from "./contract/feed.js";
export type { SourceHistoryDecision } from "./contract/sources.js";

/** Existing local read projection. These are owner-derived views, never a second store. */
export type FeedItemType = FeedUiPreset;
export type FeedSourceSchedule = SourceSchedule;
export type InboxEntrySubjectType = AttentionSubjectType;
export type InboxEntryReason = AttentionReason;
export type InboxEntryStatus = AttentionStatus;
export interface FeedSourceRecord extends Omit<SourceRecord, "connection_ref"> {
  item_count: number;
  cursor: unknown;
  credential_ref: string | null;
}
export interface FeedSourceRunRecord extends Omit<ListenerRunRecord, "connector_receipt"> {
  receipt: Record<string, unknown> | null;
}
export interface InboxEntryRecord extends AttentionEntryRecord {
  next_judgment?: import("@molis-ai/molis-work-contracts/modules/functions").JudgmentRecord | null;
  suggested_behavior_ids?: readonly string[];
}
export interface FeedMaterialRecord extends CanonicalFeedMaterial {
  /** Decrypted only for local detail/TUI display; never stored in SQLite. */
  content?: string | null;
}
export interface FeedItemRecord extends Omit<CanonicalFeedItem, "signal_id" | "signal_revision" | "materials"> {
  item_type: FeedItemType;
  materials: FeedMaterialRecord[];
  suggested_behavior_ids?: readonly string[];
}

export interface FeedOutRuleRecord {
  project_id: string;
  rule_id: string;
  name: string;
  enabled: boolean;
  match: FeedOutRuleMatch;
  /** The judgment that decides what a matched item becomes; null keeps the rule a plain keyword or source filter. */
  judgment: import("@molis-ai/molis-work-contracts/platform/actions").ActionReference | null;
  revision: string;
  admission: "suggest" | "inbox";
  created_at: string;
  updated_at: string;
}

export interface FeedSnapshot {
  sources: FeedSourceRecord[];
  /** Canonical external facts. Every record is a FeedItem, including items with Inbox references. */
  feed_items: FeedItemRecord[];
  /** Canonical attention state; entries reference facts or internal objects and never copy message bodies. */
  attention_entries: InboxEntryRecord[];
  runs: FeedSourceRunRecord[];
  out_rules: FeedOutRuleRecord[];
}

/** The names of a message's files for a model; what is in them is not said here, and is read only when the person asks about one. */
export const feedAttachmentNames = (item: Pick<FeedItemRecord, "attachments">): string =>
  item.attachments.length ? `Attachments (names only): ${item.attachments.map(attachment => attachment.name).join(", ")}` : "";

/** Said to a model wherever it is given a message whose text was too large to read, so that the summary is not taken for all of it. */
export const feedTextLeftOut = (item: Pick<FeedItemRecord, "body_omitted">): string =>
  item.body_omitted ? "The text of this message was too large to read. What is given here is not all of it." : "";

/** The item as a Goal's context, every text whole (secrets redacted, C-02); the reader refuses at its own size limit, never a cut here. */
export function feedItemContext(item: FeedItemRecord): string {
  // Every material the item has: none is dropped for how many there are (spec slimming §5.4, "feed 5+ 资料丢弃").
  const materials = item.materials
    .map((material, index) => {
      const location = material.canonical_url ? `\n   URL: ${material.canonical_url}` : "";
      const preview = material.preview ? `\n   Summary: ${material.preview.trim()}` : "";
      const content = material.content ? `\n   Body: ${material.content.trim()}` : "";
      return `${index + 1}. ${material.title || material.source_name}${location}${preview}${content}`;
    })
    .join("\n");
  return redactSecrets([
    "Source type: Feed",
    `Source: ${item.source_label || item.source_kind}`,
    item.author ? `Author/sender: ${item.author}` : "",
    item.url ? `Original URL: ${item.url}` : "",
    `Title: ${item.title}`,
    item.summary ? `Summary: ${item.summary.trim()}` : "",
    item.body ? `Body:\n${item.body.trim()}` : "",
    feedTextLeftOut(item),
    materials ? `Referenced materials:\n${materials}` : "",
    feedAttachmentNames(item),
  ].filter(Boolean).join("\n\n"));
}

export interface FeedSourceCatalogView {
  id: string;
  name: string;
  setup?: import("@molis-ai/molis-work-contracts/platform/plugin-integrations").SourceSetup<string>;
  presentation?: string;
}

import type { SourceAttachment } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { AttentionApi, AttentionReason } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export type FeedItemDisposition = "inbox" | "saved" | "promoted" | "archived";
export const FEED_CONTENT_REPLICA_ID = "feed_content";

/** Owner-side selection. Every field is data, never SQL supplied by a caller. */
export interface FeedItemPage {
  limit: number;
  offset: number;
  /** Exclusive stable sort key of the previous page, independent of its row's continued existence. */
  cursor?: string | null;
  source_id?: string;
  item_id?: string;
  after_id?: string;
  search?: string;
  /** Current source names matching search, resolved by the owner before paging. */
  matchingSourceIds?: string[];
  status?: FeedItemDisposition | "active" | "all";
  unread?: boolean;
  since?: string;
  provider?: string;
  source_label?: string;
  sort?: "newest" | "oldest" | "title" | "source" | "id";
}

export interface FeedDirectoryPage extends FeedItemPage {
  /** Without a query only the first few articles of each source are offered. */
  countMatches: boolean;
  keepInUnread?: string;
}

export interface FeedMaterialRecord {
  project_id: string;
  material_id: string;
  item_id: string;
  canonical_url: string | null;
  title: string;
  source_name: string;
  published_at: string | null;
  preview: string;
  content_hash: string | null;
  content_ref: string | null;
  content_available: boolean;
  content_type: string | null;
  character_count: number | null;
  captured_at: string | null;
  provenance: Record<string, unknown>;
  imported_at: string;
  updated_at: string;
}

/** One file a message came with, as its source lists it (`SourceAttachment`). Whether it is on this computer is not known here. */
export interface FeedAttachmentRecord {
  attachment_id: string;
  name: string;
  media_type: string;
  byte_length: number | null;
}

export const FEED_ITEM_PROVIDERS = ["github", "gmail", "subscription", "connector", "other"] as const;
export type FeedItemProvider = typeof FEED_ITEM_PROVIDERS[number];

export interface FeedItemRecord {
  project_id: string;
  item_id: string;
  source_id: string | null;
  signal_id: string | null;
  signal_revision: number | null;
  kind: string;
  title: string;
  summary: string;
  body: string | null;
  source_kind: string;
  source_label: string;
  provider: FeedItemProvider;
  external_id: string | null;
  url: string | null;
  origin_status: string;
  priority: string;
  tags: string[];
  author: string | null;
  disposition: FeedItemDisposition;
  linked_goal_id: string | null;
  read_at: string | null;
  revision: number;
  source_created_at: string | null;
  source_updated_at: string | null;
  imported_at: string;
  updated_at: string;
  /** The source had a text too large for one read; `summary` is what there is. */
  body_omitted: boolean;
  /** Names and sizes only. A list of messages leaves it empty, as it does `materials`. */
  attachments: FeedAttachmentRecord[];
  materials: FeedMaterialRecord[];
}

/** The reasons Feed declares for an item it puts in the Inbox itself (`attention.subjects` in its Manifest). */
export type FeedAttentionReason = "manual" | "source_rule";

export interface FeedAttentionRequest {
  reason: FeedAttentionReason;
  detail?: Record<string, unknown>;
}

export interface IngestFeedItemInput {
  project_id: string;
  source_id: string;
  source_kind: string;
  source_label: string;
  provider?: FeedItemProvider;
  external_id: string;
  signal?: { signal_id: string; revision: number };
  /** A source without Signals declares that this existing item's content changed, so it updates with its material. */
  refresh?: boolean;
  title: string;
  summary: string;
  body?: string | null;
  url?: string | null;
  kind?: string;
  priority?: string;
  tags?: string[];
  author?: string | null;
  occurred_at: string | null;
  source_created_at?: string | null;
  source_updated_at?: string | null;
  attention?: false | FeedAttentionRequest;
  /** What the source lists now; left out by a source that lists none, and by one whose items carry no files. */
  attachments?: readonly SourceAttachment[];
  body_omitted?: boolean;
  material?: Omit<FeedMaterialRecord, "project_id" | "item_id" | "imported_at" | "updated_at">;
}

export interface FeedQuery {
  list(projectId: string, page: FeedItemPage): FeedItemRecord[];
  directory(page: FeedDirectoryPage): { items: { item_id: string; title: string; read_at: string | null }[]; total: number };
  get(projectId: string, itemId: string, materials?: { cursor?: string | null; limit: number }): FeedItemRecord;
  materials(projectId: string, itemId: string, cursor: string | null, limit: number): FeedMaterialRecord[];
  hasVersion(sourceId: string, externalId: string, hash: string): boolean;
  /** Messages per source and label, `ignored` of them ignored. */
  /** When each item's source says it was published, for those of the given items that keep such a date. */
  publishedDates(itemIds: readonly string[]): ReadonlyMap<string, string>;
  facets(): { source_id: string; label: string; count: number; ignored: number }[];
  exists(itemId: string): boolean;
  place(projectId: string, itemId: string): FeedItemPlace;
  countBySource(sourceId: string): number;
  findByLinkedGoal(projectId: string, goalId: string, itemId?: string): FeedItemRecord | null;
}

/** One Inbox entry that a change of its item closed. */
export interface FeedClosedAttention {
  entry_id: string;
  reason: AttentionReason;
  status: "open" | "in_progress";
  detail: Record<string, unknown>;
}

/** Where an item is: its destination, what ignoring it kept, and the Inbox entries waiting for it. */
export interface FeedItemPlace {
  disposition: FeedItemDisposition;
  ignored_from: Exclude<FeedItemDisposition, "archived"> | null;
  ignored: FeedClosedAttention[];
  waiting: FeedClosedAttention[];
}

export interface FeedCommands {
  ingest(input: IngestFeedItemInput): { item: FeedItemRecord; created: boolean; updated: boolean };
  upsertMaterial(material: FeedMaterialRecord): FeedMaterialRecord;
  setDisposition(
    projectId: string,
    itemId: string,
    disposition: FeedItemDisposition,
  ): FeedItemRecord;
  /** Back to Feed, whatever the item was before it was ignored. */
  restore(projectId: string, itemId: string): FeedItemRecord;
  /** Back to where the item was when it was ignored, with the Inbox entries the ignoring closed open again. */
  undoIgnore(projectId: string, itemId: string): FeedItemRecord;
  /** Undoes one move of the item: back to the place it was before, only while it is still at the revision that move made. */
  putBack(projectId: string, itemId: string, revision: number, before: FeedItemPlace): FeedItemRecord;
  markRead(projectId: string, itemId: string): FeedItemRecord;
  linkGoal(
    projectId: string,
    itemId: string,
    goalId: string,
    disposition: "promoted",
  ): FeedItemRecord;
  /** Link the Goal of a promotion asked before the item was ignored; the item stays ignored. Refuses an item that is not ignored. */
  attachGoal(projectId: string, itemId: string, goalId: string): FeedItemRecord;
  deleteBySource(projectId: string, sourceId: string): number;
}

export interface FeedEvent {
  event_id: string;
  project_id: string;
  item_id: string;
  type:
    | "feed_item.created"
    | "feed_item.updated"
    | "feed_item.read"
    | "feed_item.restored"
    | "feed_item.saved"
    | "feed_item.promoted"
    | "feed_item.archived"
    | "feed_item.inbox"
    | "feed_item.deleted";
  payload: Record<string, unknown>;
  at: string;
}

export interface FeedEvents {
  list(projectId: string, itemId?: string): FeedEvent[];
}

export interface FeedApi {
  readonly query: FeedQuery;
  readonly commands: FeedCommands;
  readonly events: FeedEvents;
}

export interface FeedModuleDependencies {
  attention: AttentionApi;
}

/**
 * Feed's own error codes, every one `feed.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (plugin SDK `actionHttpStatus`), so Feed keeps no status table of its own.
 */
export const feedErrors = defineErrorCodes("feed", {
  contract_source_history_decision_required: "internal",
  entry_not_found: "not_found",
  item_not_found: "not_found",
  source_not_found: "not_found",
  attachment_not_found: "not_found",
  /** The service no longer has the file; it cannot be fetched again. */
  attachment_gone: "not_found",
  attachment_no_space: "unavailable",
  attachment_account: "conflict",
  attachment_failed: "upstream",
  attachment_not_here: "conflict",
  attachment_not_shown: "invalid",
  attachment_no_text: "invalid",
  out_rule_not_found: "not_found",
  /** The item, source or rule changed since the caller read it. */
  revision_conflict: "conflict",
  source_paused: "conflict",
  source_use_catalog: "conflict",
  invalid_transition: "invalid",
  /** A route's own refusal of what the request says (a missing revision, a parameter that is no value of the route). */
  request_invalid: "invalid",
  out_rule_invalid: "invalid",
  source_connection_changed: "invalid",
  source_sync_interrupted: "invalid",
  source_idempotency_conflict: "invalid",
  source_not_syncable: "invalid",
  source_invalid_state: "invalid",
  source_query_invalid: "invalid",
  source_invalid_configuration: "invalid",
  source_definition_unavailable: "invalid",
  source_configuration_changed: "invalid",
  source_changed: "invalid",
  source_wrong_sync_kind: "invalid",
  connector_wrong_sync_kind: "invalid",
  connector_needs_auth: "invalid",
  /** The provider reported a failed pull. Its own code (what a run and a source fault store, e.g. `connector.rate_limited`) is `details.error_code`. */
  connector_failed: "invalid",
}, { connector_needs_auth: "reconnect" });

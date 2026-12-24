import type { FeedAttachmentView } from "./attachments.js";
import type {
  AttentionEntryRecord,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type {
  FeedItemProvider,
  FeedItemRecord,
  FeedMaterialRecord,
} from "./contract/feed.js";
import type { SourceRecord } from "./contract/sources.js";
import type { UiPageContribution, UiContributionDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const FEED_UI_CONTRIBUTION_ID = "io.molis.work.native.feed.ui.v1";

export type FeedUiPreset = "feed";
export type FeedUiProvider = FeedItemProvider;

export interface FeedUiMaterial extends FeedMaterialRecord {
  readonly content?: string | null;
}

export interface FeedUiItem extends Omit<FeedItemRecord, "materials"> {
  readonly item_type: FeedUiPreset;
  readonly materials: readonly FeedUiMaterial[];
  readonly suggested_behavior_ids?: readonly string[];
}

export interface FeedUiEntry {
  readonly entry_id: string;
  readonly item_id: string | null;
  readonly inbox_entry: AttentionEntryRecord | null;
  readonly item: FeedUiItem | null;
  readonly preset: FeedUiPreset;
  readonly provider: FeedUiProvider;
  readonly kind_label: string;
  readonly source_label: string;
  readonly disposition: string;
  readonly title: string;
  readonly summary: string;
  readonly updated_at: string;
  readonly read: boolean;
  readonly attention_rank: number;
  /** HTML owned by another contribution and mounted in the Feed detail slot. */
}

export interface FeedUiSource extends SourceRecord {
  /** Every message the source brought in, and how many of those the person ignored (the list leaves them out by default). */
  readonly item_count: number;
  readonly ignored_count: number;
  /** Messages that could not be read in and wait for a retry. */
  readonly set_aside: number;
  readonly ui_kind: FeedUiProvider;
  readonly type_label: string;
  readonly status_kind: "active" | "attention" | "syncing" | "paused";
  readonly status_label: string;
  readonly last_fetch_label: string;
  readonly next_fetch_label: string;
  readonly schedule_label: string;
  readonly scope_label: string;
  readonly scope_options: readonly { readonly value: string; readonly label: string }[];
  readonly configured_endpoint: string;
  readonly protocol_status: string | null;
  readonly home_url: string | null;
  /** The web search that last answered a web query source, whether or not its pages could be read; `null` when none of the runs shown has one. */
  readonly searched_with: string | null;
  readonly fields?: readonly { key: string; label: string; value: string; editable: boolean }[];
  readonly messages: readonly string[];
  readonly runs: readonly FeedUiSourceRun[];
  /** Where the source's earlier runs continue; `null` when every run is shown. */
  readonly runs_next_cursor: string | null;
}

export interface FeedUiSourceRun {
  readonly phase: "running" | "terminal" | "interrupted";
  readonly outcome: string | null;
  readonly error_code: string | null;
  readonly http_status?: number;
  readonly created_count: number;
  readonly deduped_count: number;
  readonly started_at: string;
  readonly completed_at: string | null;
}

export interface FeedUiConnectorStatus {
  readonly bound: boolean;
}

export interface FeedUiPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
  text(value: string, values?: Record<string, string | number>): string;
  formatDate(value: string): string;
  richText(value: string | null): string;
  plainText(value: string | null): string;
  safeExternalHref(value: string | null): string | null;
}

export interface FeedUiOutRule {
  readonly admission?: "suggest" | "inbox";
  readonly rule_id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly contains: string | null;
  readonly source_id: string | null;
  readonly source_kind: string | null;
  readonly judgment: import("@molis-ai/molis-work-contracts/platform/actions").ActionReference | null;
}

export interface FeedUiModel {
  readonly facets?: readonly { source_id: string; label: string; count: number; ignored: number }[];
  readonly page?: { next_cursor: string | null };
  readonly route_prefix: string;
  readonly preset: FeedUiPreset;
  readonly entries: readonly FeedUiEntry[];
  readonly sources: readonly FeedUiSource[];
  readonly out_rules: readonly FeedUiOutRule[];
  readonly source_catalog: readonly import("./projection.js").FeedSourceCatalogView[];
  readonly connector_auth: {
    readonly github: FeedUiConnectorStatus;
    readonly gmail: FeedUiConnectorStatus;
    /** Every other service an account source can be added for and the Home can pull (BL-917). */
    readonly others?: readonly { readonly service_id: string; readonly integration_id: string; readonly title: string; readonly bound?: boolean }[];
  };
  readonly primitives: FeedUiPrimitives;
  readonly active?: boolean;
  readonly error?: string | null;
  /** Whether rules that judge by a description are written here: only in the personal space. Absent means they are. */
  readonly rule_authoring_here?: boolean;
}

export interface PersistedFeedDetailModel {
  readonly material_next_cursor?: string | null;
  readonly route_prefix: string;
  readonly entry_id: string;
  readonly item: FeedUiItem;
  readonly inbox_entry: AttentionEntryRecord | null;
  readonly inbox_active: boolean;
  /** Whether the promotion can run for this caller now; absent means it can. Without it the reader has no 「升格为 Goal」 button. */
  readonly promote_available?: boolean;
  /** The message's files as this computer has them. */
  readonly attachments?: readonly FeedAttachmentView[];
  readonly primitives: FeedUiPrimitives;
}

export const feedUiContribution: UiPageContribution = definePrimaryPageContribution(FEED_UI_CONTRIBUTION_ID, "Feed", {
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "source-workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "persisted-detail", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "frame-block", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [
    { slot_id: "feed.detail.after-header", accepts: ["declarative-html"] },
    { slot_id: "feed.detail.after-content", accepts: ["declarative-html"] },
  ],
});

export const feedUiDescriptor: UiContributionDeclaration = feedUiContribution.descriptor;

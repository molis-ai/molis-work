import { nextPullAt } from "../source-plan.js";
import { escapeHtml, format, icon, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { WEB_SEARCH_BUILTIN_SOURCE } from "@molis-ai/molis-work-contracts/services/web-search";
import { renderRichText, richPlainText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { feedRunHttpStatus } from "../constants.js";
import { feedDisplayTitle, feedItemBody, feedSourceUiKind, pullFrequencyText } from "../helpers.js";
import type { FeedItemRecord, FeedItemType, FeedSourceRecord, FeedSourceRunRecord } from "../projection.js";
import type { FeedStageData, FeedReaderData } from "../query-actions.js";
import type { FeedUiEntry, FeedUiItem, FeedUiModel, FeedUiPrimitives, FeedUiSource, PersistedFeedDetailModel } from "../ui.js";

type FeedStageView = { route_prefix: string; data: FeedStageData };

/** The owner converts its stage read into the same source, message and reader UI models. */
export function buildFeedStageUiModel(model: UiPageData<FeedStageData>, routePrefix: string): FeedUiModel {
  if (!model.data) throw new Error(uiText.text("feed.stage-ui.stage-data-unavailable"));
  return buildFeedModel(primitives, { route_prefix: routePrefix, data: model.data }, "feed");
}
export function buildFeedReaderUiModel(model: UiPageData<Omit<FeedReaderData, "frame_reading">>, routePrefix: string): PersistedFeedDetailModel {
  if (!model.data || !model.object) throw new Error(uiText.text("feed.stage-ui.item-data-unavailable"));
  return { route_prefix: routePrefix, entry_id: model.object.id, item: itemModel({ ...model.data.item, materials: [...model.data.materials.items] }), inbox_entry: null,
    material_next_cursor: model.data.materials.next_cursor,
    inbox_active: model.data.inbox_active, promote_available: model.data.promote_available, attachments: model.data.attachments, primitives };
}
const primitives: FeedUiPrimitives = {
  escape: escapeHtml, icon, get text() { return uiText.text; }, formatDate: at => format.date(at, "datetime-numeric"),
  richText: renderRichText, plainText: richPlainText,
  safeExternalHref(value) {
    if (!value) return null;
    try { return ["http:", "https:"].includes(new URL(value).protocol) ? value : null; } catch { return null; }
  },
};

function buildFeedModel(
  ui: FeedUiPrimitives,
  view: FeedStageView,
  preset: FeedItemType,
): FeedUiModel {
  const sources = view.data.snapshot.sources.map((source) => sourceModel(source, view, ui));
  return {
    route_prefix: view.route_prefix,
    preset,
    rule_authoring_here: view.data.rule_authoring_here,
    facets: view.data.snapshot.facets,
    page: { next_cursor: view.data.snapshot.next_cursor },
    entries: feedEntries(view),
    sources,
    source_catalog: view.data.source_catalog ?? [],
    connector_auth: {
      github: view.data.connector_auth?.github ?? { bound: false },
      gmail: view.data.connector_auth?.gmail ?? { bound: false },
      others: view.data.connector_auth?.others?.map(({ service_id, integration_id, label_ref, bound }) => ({ service_id, integration_id, title: say.text(label_ref), bound }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    },
    out_rules: (view.data.snapshot.out_rules ?? []).map((rule) => ({
      admission: rule.admission,
      rule_id: rule.rule_id,
      name: rule.name,
      enabled: rule.enabled,
      contains: rule.match.contains ?? null,
      source_id: rule.match.source_id ?? null,
      source_kind: rule.match.source_kind ?? null,
      judgment: rule.judgment,
    })),
    primitives: ui,
    active: false,
  };
}

function feedEntries(view: FeedStageView): FeedUiEntry[] {
  return [
    ...view.data.snapshot.items.map((item): FeedUiEntry => ({
      entry_id: item.item_id,
      item_id: item.item_id,
      inbox_entry: null,
      item: itemModel({ ...item, item_type: "feed" }),
      preset: "feed",
      provider: item.provider,
      kind_label: uiText.text("feed.directory.name"),
      source_label: item.source_label || uiText.text("feed.directory.name"),
      disposition: item.disposition === "inbox" ? "feed" : item.disposition,
      title: feedDisplayTitle(item),
      summary: richPlainText(item.summary || item.body),
      updated_at: item.source_updated_at ?? item.source_created_at ?? item.imported_at,
      read: Boolean(item.read_at),
      attention_rank: 0,
    })),
  ];
}

function itemModel(item: FeedItemRecord): FeedUiItem {
  return {
    project_id: item.project_id,
    item_id: item.item_id,
    source_id: item.source_id,
    signal_id: null,
    signal_revision: null,
    item_type: "feed",
    kind: item.kind,
    title: item.title,
    summary: item.summary,
    // Keep an independent summary distinguishable from the body in file-only messages.
    body: item.materials.length ? feedItemBody(item) : item.body,
    source_kind: item.source_kind,
    source_label: item.source_label,
    provider: item.provider,
    external_id: item.external_id,
    url: item.url,
    origin_status: item.origin_status,
    priority: item.priority,
    tags: item.tags,
    author: item.author,
    disposition: item.disposition,
    linked_goal_id: item.linked_goal_id,
    read_at: item.read_at,
    revision: item.revision,
    source_created_at: item.source_created_at,
    source_updated_at: item.source_updated_at,
    imported_at: item.imported_at,
    updated_at: item.updated_at,
    body_omitted: item.body_omitted,
    attachments: item.attachments,
    materials: item.materials,
    suggested_behavior_ids: item.suggested_behavior_ids ?? [],
  };
}

const CONDITIONAL_REQUEST_KEYS = {
  etag: "feed.stage-ui.etag-conditional-requests-enabled",
  "last-modified": "feed.stage-ui.last-modified-conditional-requests-enabled",
  unvalidated: "feed.stage-ui.the-source-does-not-support-conditional-validation",
  "not-fetched": "feed.stage-ui.validate-the-feed-and-record-conditional-requests",
} as const;

/** The search as Settings names it: the built-in one has no service name of its own. Runs come newest first. */
function searchedWith(runs: readonly FeedSourceRunRecord[]): string | null {
  const search = runs.find(run => run.receipt?.search)?.receipt?.search as SourcePullResult["search"];
  return search ? search.source_id === WEB_SEARCH_BUILTIN_SOURCE ? uiText.text("feed.stage-ui.builtin-search") : search.title : null;
}

function sourceModel(source: FeedSourceRecord, view: FeedStageView, ui: FeedUiPrimitives): FeedUiSource {
  const runs = view.data.snapshot.runs.filter((run) => run.source_id === source.source_id);
  const uiKind = feedSourceUiKind(source);
  const presentation = view.data.source_presentations[source.source_id];
  const entry = view.data.source_catalog?.find(item => item.id === source.definition_id);
  const now = Date.now();
  const running = runs.some((run) => run.phase === "running"), nextPull = nextPullAt(source, now);
  const attention = source.status === "error" || source.status === "disconnected";
  const statusKind = running ? "syncing" : attention ? "attention" : source.status === "paused" ? "paused" : "active";
  const latest = runs.find(run => run.phase !== "running");
  const retryAfterAt = source.last_error_code === "connector.rate_limited" && latest?.error_code === source.last_error_code
    ? latest.receipt?.retry_after_at : undefined;
  const values = (source.config.preset_id ? source.config.values : source.config.input) as Record<string, string> | undefined;
  const configuredEndpoint = entry && !entry.setup ? entry.name
    : String(source.config.url ?? values?.[entry?.setup?.fields[0]?.key ?? ""] ?? source.config.query ?? source.account_label ?? source.kind);
  const scope = typeof source.config.scope === "string" && source.config.scope
    ? source.config.scope
    : source.kind === "web_query" ? uiText.text("feed.stage-ui.search-results")
    : uiKind === "github" ? uiText.text("feed.stage-ui.notifications-prs-review-requests") : uiKind === "gmail" ? uiText.text("feed.stage-ui.selected-labels-unread-mail") : uiKind === "connector" ? uiText.text("feed.stage-ui.account-inbound-updates") : uiText.text("feed.stage-ui.public-feed-updates");
  return {
    project_id: source.project_id,
    source_id: source.source_id,
    kind: source.kind,
    definition_id: source.definition_id,
    sync_kind: source.sync_kind,
    name: source.name,
    description: source.description,
    status: source.status,
    enabled: source.enabled,
    origin: source.origin,
    config: source.config,
    schedule: source.schedule,
    connection_ref: source.credential_ref,
    account_label: source.account_label,
    last_sync_at: source.last_sync_at,
    last_outcome: source.last_outcome,
    last_error_code: source.last_error_code,
    imported_at: source.imported_at,
    updated_at: source.updated_at,
    item_count: source.item_count,
    ignored_count: view.data.snapshot.facets.filter((row) => row.source_id === source.source_id).reduce((sum, row) => sum + row.ignored, 0),
    set_aside: view.data.snapshot.set_aside[source.source_id] ?? 0,
    missing: view.data.snapshot.missing[source.source_id] ?? 0,
    ui_kind: uiKind,
    type_label: source.kind === "web_query" ? uiText.text("feed.sources.web-search") : entry?.setup ? entry.name : (uiKind === "github" ? "GitHub" : uiKind === "gmail" ? "Gmail" : uiKind === "subscription" ? uiText.text("feed.source.artifact") : uiKind === "connector" ? source.name : uiText.text("feed.stage-ui.other-source")),
    status_kind: statusKind,
    status_label: running ? uiText.text("feed.stage-ui.pulling") : sourceStatusLabel(source.status),
    last_fetch_label: source.last_sync_at ? ui.formatDate(source.last_sync_at) : uiText.text("feed.stage-ui.not-pulled-yet"),
    next_fetch_label: source.status === "disconnected"
      ? uiText.text("feed.stage-ui.disconnected")
      : !source.enabled || source.status === "paused"
        ? uiText.text("feed.stage-ui.paused")
        : typeof retryAfterAt === "string" && Date.parse(retryAfterAt) > now
          ? uiText.text("feed.stage-ui.retry-after-rate-limit-time", { time: ui.formatDate(retryAfterAt) })
          : nextPull !== null
            ? ui.formatDate(nextPull)
            : uiText.text("feed.stage-ui.waiting-manual-pull"),
    schedule_label: source.schedule.mode === "manual"
      ? uiText.text("feed.stage-ui.manual-pulls-only")
      : source.schedule.enabled ? pullFrequencyText(source.schedule.interval_minutes) : uiText.text("feed.stage-ui.scheduled-pulls-off"),
    scope_label: scope,
    scope_options: (presentation?.scope_options ?? []).map((preset) => ({ value: preset.value, label: preset.label })),
    configured_endpoint: configuredEndpoint,
    protocol_status: presentation?.conditional_request
      ? ui.text(CONDITIONAL_REQUEST_KEYS[presentation.conditional_request])
      : null,
    home_url: presentation?.home_url ?? null,
    searched_with: source.kind === "web_query" ? searchedWith(runs) : null,
    fields: entry?.setup?.fields.map(field => ({ ...field, value: values?.[field.key] ?? "", editable: Boolean(field.editable && !source.config.preset_id) })),
    messages: [...(view.data.source_messages[source.source_id] ?? [])],
    runs_next_cursor: view.data.snapshot.run_cursors[source.source_id] ?? null,
    runs: runs.map((run) => ({
      phase: run.phase,
      outcome: run.outcome,
      error_code: run.error_code,
      http_status: feedRunHttpStatus(run.receipt),
      created_count: run.created_count,
      deduped_count: run.deduped_count,
      started_at: run.started_at,
      completed_at: run.completed_at,
    })),
  };
}

function sourceStatusLabel(status: FeedSourceRecord["status"]): string {
  return ({ active: uiText.text("feed.stage-ui.connected"), paused: uiText.text("feed.stage-ui.paused"), error: uiText.text("feed.stage-ui.needs-attention"), disconnected: uiText.text("feed.stage-ui.disconnected") } as const)[status];
}

import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { FeedAttachmentView } from "../attachments.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { objectLink, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText, renderDirectoryPage, renderSettingRow, renderSettingsSection, renderStateRing, renderStatusMark, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_ARCHIVE_OPTION_ID, FEED_CAPTURE_DISPOSITION_IDS, FEED_PLUGIN_ID, FEED_PROMOTE_OPTION_ID, FEED_SAVE_OPTION_ID, feedRunFailure, INBOX_ADMIT_OPTION_ID, visibleFeedDispositionIds, type FeedRunFailure } from "../constants.js";
import { feedDisplayTitle, feedSourceKindName, pullFrequencyChoices, pullFrequencyText } from "../helpers.js";
import type { FeedUiEntry, FeedUiItem, FeedUiModel, FeedUiPrimitives, FeedUiSource, FeedUiProvider, FeedUiConnectorStatus, PersistedFeedDetailModel } from "../ui.js";

function entrySourceId(entry: FeedUiEntry): string {
  return entry.item?.source_id || "";
}

export function renderFeedWorkbench(model: FeedUiModel): string {
  const p = model.primitives;
  return `<section class="desktop-work-surface feed-workbench plugin-stage-shell" data-work-surface="${FEED_PLUGIN_ID}" data-work-surface-label="Feed" data-feed-workbench data-feed-directory data-feed-preset="feed" data-feed-stage-shell data-feed-stage-directory="true" data-expanded="false" data-loaded="true" data-loaded-preset="feed"${model.active ? "" : " hidden"}>
    ${model.error ? `<div class="feed-error-state" role="alert"><strong>${uiText("feed.ui.feed-could-not-be-loaded")}</strong><p translate="no">${p.escape(model.error)}</p><button class="mw-btn mw-btn--secondary" type="button" data-retry-feed-detail>${uiText("feed.ui.retry")}</button></div>` : ""}
    ${renderFeedStageDirectory(model)}
    ${renderFeedSetupPanel(model)}
  </section>`;
}

function missingMessages(source: FeedUiSource | undefined, p: FeedUiPrimitives, rail = false): string {
  if (!source?.missing) return "";
  const disabled = !source.enabled || source.status === "paused" || source.status === "disconnected" || source.status_kind === "syncing";
  const name = uiText.text("feed.ui.missing-count", { count: source.missing }), hint = uiText.text("feed.ui.missing-hint");
  const control = `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-name="${p.escape(source.name)}" data-source-runtime-action="retry" data-source-id="${p.escape(source.source_id)}"${disabled ? " disabled" : ""}>${uiText("feed.ui.retry")}</button>`;
  return rail ? `<div class="feed-source-retry" role="group" aria-label="${p.escape(source.name)}"><strong>${p.escape(name)}</strong>${control}<span>${p.escape(hint)}</span></div>`
    : renderSettingRow({ name, hint, control });
}

function renderFeedSourceRail(model: FeedUiModel): string {
  const p = model.primitives;
  const groups = groupedFeedStageEntries(model);
  return `<aside class="feed-source-rail" data-feed-source-rail aria-label="${uiText("feed.ui.feed-sources")}">
    <header><span>${uiText("feed.ui.source")}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-feed-add-toggle>${p.icon("plus")}${uiText("feed.ui.add-source")}</button></header>
    <button class="feed-source-nav is-selected" type="button" data-feed-task="all" data-feed-task-toggle="all" aria-current="page"><span class="feed-source-nav-icon">${p.icon("rss")}</span><span><strong>${uiText("feed.ui.all-messages")}</strong><small>${uiText("feed.ui.latest-updates-all-sources")}</small></span><em>${model.facets?.reduce((sum, row) => sum + row.count, 0) ?? model.entries.length}</em></button>
    ${groups.length ? `<div class="feed-rail-label">${uiText("feed.ui.my-sources")}</div>` : ""}
    <nav>${groups.map(group => { const source = model.sources.find(s => s.source_id === group.sourceId); const mark = feedTaskStatusMark(group.statusKind); const missing = source?.set_aside ? uiText.text("feed.ui.not-read-in-count", { count: source.set_aside }) : ""; return `<button class="feed-source-nav" type="button" data-feed-task="${p.escape(group.sourceId)}" data-feed-task-toggle="${p.escape(group.sourceId)}" data-feed-source-name="${p.escape(group.label)}" title="${p.escape(source ? [source.account_label, source.status_label, source.last_fetch_label, missing].filter(Boolean).join(" · ") : '')}" data-feed-source-state="${p.escape(group.statusKind)}"${pullRebuilds(source) ? " data-feed-source-rebuild" : ""} data-feed-source-can-sync="${Boolean(source && source.enabled && source.status !== "disconnected")}"><span class="feed-source-nav-icon">${p.icon(sourceIconName(group.provider))}</span><span><strong>${p.escape(group.label)}</strong><small class="is-${mark.tone}">${renderStateRing({ state: source?.status === "disconnected" ? "disconnected" : mark.state })}${p.escape(source?.status_label || uiText.text("feed.ui.saved-messages"))}${source ? ` · ${p.escape(source.account_label || source.schedule_label)}` : ''}${missing ? ` · ${p.escape(missing)}` : ''}</small></span><em>${model.facets?.filter(row => group.sourceId === "other" ? !model.sources.some(source => source.source_id === row.source_id) : row.source_id === group.sourceId).reduce((sum, row) => sum + row.count, 0) ?? group.entries.length}</em></button>${missingMessages(source, p, true)}`; }).join('')}</nav>
  </aside>`;
}

/** Source selection and management live in the full page's toolbar. */
function renderFeedSourceControls(model: FeedUiModel): string {
  const p = model.primitives;
  return `<div class="feed-source-controls" data-feed-source-header>
    <details class="feed-source-menu" data-feed-source-menu data-closes-on-choice>
      <summary class="feed-scope" data-feed-rail-toggle aria-expanded="false" aria-label="${uiText("feed.ui.choose-source")}"><span class="feed-scope-icon" aria-hidden="true">${p.icon("rss")}</span><span class="feed-scope-copy"><strong data-feed-task-title>${uiText("feed.ui.all-messages")}</strong></span><span class="feed-scope-caret" aria-hidden="true">${p.icon("chevron-down")}</span></summary>
      ${renderFeedSourceRail(model)}
    </details>
    <div class="feed-source-actions" data-help-slot><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-feed-current-sync hidden aria-label="${uiText("feed.ui.pull-now")}" title="${uiText("feed.ui.pull-now")}">${p.icon("refresh")}</button><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-feed-add-toggle aria-label="${uiText("feed.ui.add-source")}" title="${uiText("feed.ui.add-source")}">${p.icon("plus")}</button></div>
    </div>`;
}

function renderFeedStageDirectory(model: FeedUiModel): string {
  const p = model.primitives;
  const entries = sortedFeedEntries(model);
  const total = entries.length;
  const rows = entries.map((entry) => renderFeedStageItem(entry, model)).join("");
  const details = entries.map((entry) => renderFeedStageDetailPane(entry, model)).join("");
  const quick = [["all", uiText.text("feed.ui.all")], ["unread", uiText.text("feed.ui.unread")], ["saved", uiText.text("feed.ui.saved")]] as const;
  const list = renderDirectoryPage({
    className: "feed-list", attrs: { "data-feed-list": true },
    head: {
      title: uiText.text("feed.directory.name"), count: uiText.text("feed.ui.count-count", { count: total }), countAttrs: { "data-feed-result-count": true },
      search: { label: uiText.text("feed.ui.search-titles-sources"), attrs: { "data-feed-search": true } },
      actions: renderFeedFilters(model) + renderFeedSourceControls(model),
    },
    views: {
      label: uiText.text("feed.ui.message-filter"),
      choices: quick.map(([value, label]) => ({ label, active: value === "all", attrs: { "data-feed-quick": value } })),
      actions: `<nav class="feed-source-tabs" aria-label="${uiText("feed.ui.source-workspace")}"><button type="button" data-feed-view="messages" aria-current="page">${uiText("feed.ui.messages")}</button><button type="button" data-feed-view="settings" hidden>${uiText("feed.ui.source-settings")}</button><button type="button" data-feed-view="rules" hidden>${uiText("feed.ui.capture-rules")}</button></nav>`,
    },
    body: `<p class="mw-action-status" data-feed-refresh-error role="alert" hidden><span data-feed-read-reason></span> <button class="mw-btn mw-btn--secondary" type="button" data-feed-retry-list>${uiText("feed.ui.retry")}</button></p>
      <div class="feed-stage-rows" role="list" aria-label="${uiText("feed.ui.messages")}" data-feed-rows>${rows}</div>
      <div class="feed-list-empty mw-empty" data-feed-empty${total ? " hidden" : ""}><span class="mw-empty__mark">${p.icon("rss")}</span><strong data-feed-empty-title>${uiText(model.sources.length ? "feed.ui.messages-will-appear-here-after-first-pull" : "feed.ui.no-sources-yet")}</strong><strong data-feed-no-results hidden>${uiText("feed.ui.no-matching-messages")}</strong><button class="mw-btn mw-btn--secondary" type="button" data-feed-clear-filters hidden>${uiText("feed.ui.show-all")}</button><button class="mw-btn mw-btn--secondary" type="button" data-feed-add-toggle>${p.icon("plus")}${uiText("feed.ui.add-source")}</button></div>
      ${model.page ? `<button class="mw-btn mw-btn--secondary" type="button" data-feed-page="${p.escape(model.page.next_cursor ?? "")}"${model.page.next_cursor == null ? " hidden" : ""}>${uiText("feed.ui.show-more")}</button>` : ""}`,
  });
  return `${list}
  <div class="plugin-stage-workspace feed-stage-workspace" data-feed-stage-workspace hidden>${details}<div class="feed-reader-empty mw-empty" data-feed-detail-empty hidden>${p.icon("rss")}<h1 data-feed-detail-empty-title>${uiText("feed.ui.loading-item")}</h1><p data-feed-detail-empty-copy hidden></p><button class="mw-btn mw-btn--secondary" type="button" data-retry-feed-detail hidden>${uiText("feed.ui.retry")}</button></div></div>`;
}

interface FeedStageGroup {
  readonly sourceId: string;
  readonly label: string;
  readonly provider: FeedUiProvider;
  readonly statusKind: FeedUiSource["status_kind"];
  readonly entries: readonly FeedUiEntry[];
}

function groupedFeedStageEntries(model: FeedUiModel): FeedStageGroup[] {
  const entries = sortedFeedEntries(model);
  const bySource = new Map<string, FeedUiEntry[]>();
  for (const entry of entries) {
    const sourceId = entrySourceId(entry);
    const list = bySource.get(sourceId);
    if (list) list.push(entry);
    else bySource.set(sourceId, [entry]);
  }
  const groups: FeedStageGroup[] = [];
  for (const source of model.sources) {
    groups.push({
      sourceId: source.source_id,
      label: source.name,
      provider: source.ui_kind,
      statusKind: source.status_kind,
      entries: bySource.get(source.source_id) ?? [],
    });
    bySource.delete(source.source_id);
  }
  const leftovers = [...bySource.values()].flat();
  if (leftovers.length || model.facets?.some(row => !model.sources.some(source => source.source_id === row.source_id))) {
    groups.push({
      sourceId: "other",
      label: uiText.text("feed.ui.other-sources"),
      provider: leftovers[0]?.provider || "other",
      statusKind: "active",
      entries: leftovers,
    });
  }
  return groups;
}

/** A source's mark in the menu. Only a source that needs the person (an error, a lost account) takes amber; pulling or paused is quiet. */
function feedTaskStatusMark(kind: FeedUiSource["status_kind"]): { state: StateRingState; tone: "ready" | "attention" | "quiet" } {
  return { state: kind === "active" ? "connected" : kind === "syncing" ? "syncing" : kind === "paused" ? "paused" : "verify", tone: kind === "active" ? "ready" : kind === "attention" ? "attention" : "quiet" };
}

function renderFeedFilters(model: FeedUiModel): string {
  const p = model.primitives;
  const sourceLabels = [...new Set((model.facets?.map(row => row.label) ?? model.entries.map((entry) => entry.source_label)).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
  const sourceOptions: readonly (readonly [string, string])[] = [["all", uiText.text("feed.ui.all-sources")], ...sourceLabels.map((label) => [label, label] as const)];
  const typeOptions = [["all", uiText.text("feed.ui.all-types")], ["github", "GitHub"], ["gmail", "Gmail"], ["connector", uiText.text("feed.add-source.other-account")], ["subscription", uiText.text("feed.source.artifact")], ["other", uiText.text("feed.ui.other-types")]] as const;
  const timeOptions = [["all", uiText.text("feed.ui.any-time")], ["day", uiText.text("feed.ui.last-24-hours")], ["week", uiText.text("feed.ui.last-7-days")], ["month", uiText.text("feed.ui.last-30-days")]] as const;
  const statusOptions = [["active", uiText.text("feed.ui.not-ignored")], ["all", uiText.text("feed.ui.all-states")], ["feed", uiText.text("feed.ui.feed-only")], ["saved", uiText.text("feed.ui.saved")], ["promoted", uiText.text("feed.ui.promoted")], ["archived", uiText.text("feed.ui.ignored")]] as const;
  const sortOptions = [["newest", uiText.text("feed.ui.newest-first")], ["oldest", uiText.text("feed.ui.oldest-first")], ["source", uiText.text("feed.ui.source-2")], ["title", uiText.text("feed.ui.title")]] as const;
  const filterOptions = (kind: string, options: readonly (readonly [string, string])[], selected: string) =>
    options.map(([value, label]) => `<button class="feed-filter-option" type="button" role="radio" aria-checked="${value === selected}" data-feed-filter-option="${kind}" data-feed-filter-value="${p.escape(value)}"><span>${p.escape(label)}</span>${p.icon("check")}</button>`).join("");
  const selectOptions = (options: readonly (readonly [string, string])[]) => options.map(([value, label]) => `<option value="${p.escape(value)}">${p.escape(label)}</option>`).join("");
  return `<div class="feed-directory-tools"><div class="feed-directory-toolbar"><div class="feed-filter-control"><button class="feed-filter-trigger" type="button" data-feed-filter-trigger aria-expanded="false" aria-haspopup="true" aria-controls="feed-filter-panel" aria-label="${uiText("feed.ui.filter-sort")}">${p.icon("filter")}<span data-feed-filter-badge hidden>0</span></button><section class="feed-filter-panel" id="feed-filter-panel" data-feed-filter-panel hidden aria-label="${uiText("feed.ui.filter-sort")}"><header><strong>${uiText("feed.ui.filter-sort")}</strong><button class="mw-btn mw-btn--link" type="button" data-feed-filter-reset>${uiText("feed.ui.clear-filters")}</button></header><div class="feed-filter-section"><span>${uiText("feed.ui.source")}</span><div class="feed-filter-options">${filterOptions("source", sourceOptions, "all")}</div></div><div class="feed-filter-section"><span>${uiText("feed.ui.kind")}</span><div class="feed-filter-options">${filterOptions("type", typeOptions, "all")}</div></div><div class="feed-filter-section"><span>${uiText("feed.ui.time")}</span><div class="feed-filter-options">${filterOptions("time", timeOptions, "all")}</div></div><div class="feed-filter-section"><span>${uiText("feed.ui.status")}</span><div class="feed-filter-options">${filterOptions("status", statusOptions, "active")}</div></div><div class="feed-filter-section"><span>${uiText("feed.ui.sort")}</span><div class="feed-filter-options">${filterOptions("sort", sortOptions, "newest")}</div></div></section></div></div><select data-feed-source-filter hidden tabindex="-1" aria-hidden="true">${selectOptions(sourceOptions)}</select><select data-feed-type-filter hidden tabindex="-1" aria-hidden="true">${selectOptions(typeOptions)}</select><select data-feed-time-filter hidden tabindex="-1" aria-hidden="true">${selectOptions(timeOptions)}</select><select data-feed-status-filter hidden tabindex="-1" aria-hidden="true">${selectOptions(statusOptions)}</select><select data-feed-sort hidden tabindex="-1" aria-hidden="true">${selectOptions(sortOptions)}</select></div>`;
}

function renderFeedStageItem(entry: FeedUiEntry, model: FeedUiModel): string {
  const p = model.primitives;
  const sourceId = entrySourceId(entry);
  const visible = entry.preset === model.preset;
  // A closed row says where it came from and what it is: the source line (with its read or handled state) and the title. The
  // summary is the article's to show. A message given a destination (kept, made a Goal, ignored) rests quieter (decision 63).
  return `<article class="mw-stage-item" role="listitem" data-feed-item-wrap="${p.escape(entry.entry_id)}"${visible ? "" : " hidden"}>
    <div class="feed-stage-item-line">
      <button class="mw-stage-entry directory-list-row" type="button"${entry.disposition === "feed" ? "" : " data-dimmed"} aria-expanded="false" aria-controls="feed-reading-${p.escape(entry.entry_id)}" tabindex="-1" data-frame-asset="feed" data-frame-subject-kind="feed_item" data-frame-asset-id="${p.escape(entry.entry_id)}" data-frame-asset-title="${p.escape(entry.title)}" data-frame-asset-caption="${p.escape(entry.summary)}" data-frame-reading-surface="${FEED_PLUGIN_ID}" data-frame-reading-object="${p.escape(entry.item_id || entry.entry_id)}" data-craft-land="feed:${p.escape(entry.entry_id)}" data-feed-entry-id="${p.escape(entry.entry_id)}"${entry.item_id ? ` data-feed-item-id="${p.escape(entry.item_id)}"` : ""}${entry.inbox_entry ? ` data-inbox-entry-key="${p.escape(attentionEntryKey(entry.inbox_entry))}" data-inbox-subject-type="${entry.inbox_entry.subject_type}" data-inbox-reason="${entry.inbox_entry.reason}"` : ""} data-feed-entry-type="${entry.preset}" data-feed-entry-provider="${entry.provider}" data-feed-entry-attention-rank="${entry.attention_rank}" data-feed-entry-persisted="${entry.item ? "true" : "false"}" data-feed-entry-read="${entry.read ? "read" : "unread"}" data-feed-entry-source="${p.escape(entry.source_label)}" data-feed-entry-source-id="${p.escape(sourceId)}" data-feed-entry-task="${p.escape(model.sources.some((source) => source.source_id === sourceId) ? sourceId : "other")}" data-feed-entry-status="${p.escape(entry.disposition)}" data-feed-entry-time="${p.escape(entry.updated_at)}" data-feed-entry-title="${p.escape(entry.title)}" data-feed-entry-search="${p.escape(`${entry.title} ${entry.summary} ${entry.source_label}`.toLocaleLowerCase())}"><span class="feed-entry-meta"><span data-frame-drag-slot aria-hidden="true" style="display:inline-block;width:24px;height:24px;flex:0 0 24px;vertical-align:middle"></span><span class="feed-entry-provider" aria-hidden="true">${p.icon(sourceIconName(entry.provider))}</span><span class="mw-entry-source">${p.escape(entry.source_label)}</span>${renderFeedEntryStatus(entry)}<time datetime="${p.escape(entry.updated_at)}">${p.formatDate(entry.updated_at)}</time></span><span class="mw-stage-leading"><span class="feed-entry-copy"><strong title="${p.escape(entry.title)}">${p.escape(entry.title)}</strong></span></span></button>
    </div>
  </article>`;
}

function renderFeedStageDetailPane(entry: FeedUiEntry, model: FeedUiModel): string {
  const p = model.primitives;
  return `<article class="feed-stage-detail" data-feed-entry-detail="${p.escape(entry.entry_id)}" hidden>
    <header class="plugin-stage-detail-bar feed-reader-bar" data-stage-back-only><button class="plugin-stage-back" type="button" data-feed-collapse aria-label="${uiText("feed.ui.back-feed-list")}" title="${uiText("feed.ui.back-feed-list")}">${p.icon("chevron-left")}</button><span class="feed-reader-source">${p.icon(sourceIconName(entry.provider))}${p.escape(entry.source_label)}</span></header>
    <div class="feed-stage-item-detail" id="feed-reading-${p.escape(entry.entry_id)}" data-feed-item-slot></div>
  </article>`;
}

function sortedFeedEntries(model: FeedUiModel): FeedUiEntry[] {
  if (model.page) return model.entries.filter(entry => entry.preset === model.preset);
  return [...model.entries]
    .filter((entry) => entry.preset === model.preset)
    .sort((left, right) => right.attention_rank - left.attention_rank || right.updated_at.localeCompare(left.updated_at));
}

/** A size the way people say it, in the page's own digits. */
function sizeText(bytes: number): string {
  const [value, key] = bytes < 1024 * 1024 ? [Math.max(1, Math.round(bytes / 1024)), "feed.attachment.size-kb"] as const
    : [bytes / (1024 * 1024) < 10 ? Math.round(bytes / (1024 * 1024) * 10) / 10 : Math.round(bytes / (1024 * 1024)), "feed.attachment.size-mb"] as const;
  return uiText.text(key, { size: value });
}

/** What is worth saying beside the size: why a file is not here, or that a kind is not opened. Nothing about one that is simply here. */
function attachmentNote(file: FeedAttachmentView): string {
  switch (file.state) {
    case "coming": return uiText.text("feed.attachment.coming");
    case "gone": return uiText.text("feed.attachment.gone");
    case "no_space": return uiText.text("feed.attachment.no-space");
    case "account": return uiText.text("feed.attachment.account");
    case "failed": return uiText.text("feed.attachment.failed");
    default: return file.opens !== null ? "" : uiText.text(file.asks ? "feed.attachment.ask-only" : "feed.attachment.kept-only");
  }
}

const ATTACHMENT_ICONS = { "image/": "image", "video/": "play", "audio/": "play" } as const;

function renderAttachments(itemId: string, files: readonly FeedAttachmentView[], p: FeedUiPrimitives): string {
  const rows = files.map(file => {
    const about = [file.byte_length === null ? "" : sizeText(file.byte_length), attachmentNote(file)].filter(Boolean).join(" · ");
    const icon = Object.entries(ATTACHMENT_ICONS).find(([kind]) => file.media_type.startsWith(kind))?.[1] ?? "note";
    const button = (action: "ask" | "open", label: string, said: string) =>
      `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-feed-attachment-action="${action}" aria-label="${p.escape(said)}">${label}</button>`;
    // Gone at the service, there is nothing to open or ask about; everything else can be tried again by the same press.
    const usable = file.state !== "gone";
    return `<li class="feed-attachment" data-feed-attachment="${p.escape(file.attachment_id)}" data-feed-item-id="${p.escape(itemId)}" data-feed-subject="${p.escape(file.subject_id)}" data-feed-name="${p.escape(file.name)}" data-feed-file="${p.escape(file.file)}" data-feed-opens="${file.opens ?? ""}" data-feed-state="${file.state}">
      ${p.icon(icon)}<div><strong>${p.escape(file.name)}</strong>${about ? `<small data-feed-attachment-note>${p.escape(about)}</small>` : ""}</div>
      <span class="feed-attachment-actions">${usable && file.asks ? button("ask", uiText("feed.attachment.ask"), uiText.text("feed.attachment.ask-about", { name: file.name })) : ""}${usable && file.opens ? button("open", uiText("feed.attachment.open"), uiText.text("feed.attachment.open-named", { name: file.name })) : ""}</span></li>`;
  }).join("");
  return `<section class="feed-attachments" aria-labelledby="feed-attachments-title"><h2 id="feed-attachments-title">${uiText("feed.attachment.title")}</h2><ul>${rows}</ul><p>${uiText("feed.attachment.about")}</p></section>`;
}

export function renderPersistedFeedItemDetail(model: PersistedFeedDetailModel, selected = true): string {
  const { item, primitives: p } = model;
  const itemUrl = p.safeExternalHref(item.url);
  const body = p.richText(item.body || item.summary) || `<p>${uiText("feed.ui.message-has-no-displayable-body")}</p>`;
  const title = feedDisplayTitle(item);
  // Some sources repeat the title as the summary or take it from the first words of the body.
  const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
  const summary = oneLine(item.body ?? "").startsWith(oneLine(item.summary)) ? "" : p.plainText(item.summary);
  const lead = oneLine(summary) === oneLine(title) ? "" : summary;
  const effectiveDisposition = item.disposition === "inbox" ? "feed" : item.disposition;
  const actions = renderItemActions(item, model.inbox_active, model.promote_available !== false, p);
  const destination = destinationCopy(model.inbox_active ? "inbox" : effectiveDisposition);
  const materials = item.materials.map((material) => {
    const href = p.safeExternalHref(material.canonical_url);
    return `<li><span>${p.icon("link")}</span><div><strong>${p.escape(material.title || material.source_name)}</strong><small>${p.escape([material.source_name, material.published_at ? p.formatDate(material.published_at) : ""].filter(Boolean).join(" · "))}</small>${material.preview ? `<p>${p.escape(material.preview)}</p>` : ""}${material.content ? `<details class="feed-material-content" data-feed-material-content="${p.escape(material.material_id)}"><summary>${uiText("feed.ui.view-retained-full-content")}</summary><div>${p.escape(material.content)}</div></details>` : material.content_ref && !material.content_available ? `<small class="feed-material-unavailable">${uiText("feed.ui.full-content-currently-unavailable")}</small>` : ""}</div>${href ? `<a href="${p.escape(href)}" target="_blank" rel="noopener noreferrer" aria-label="${uiText("feed.ui.open-source-material")}">${p.icon("arrow")}</a>` : ""}</li>`;
  }).join("");
  const sourceTime = item.source_updated_at ?? item.source_created_at;
  const sourceType = item.source_kind === "web_query" ? feedSourceKindName(item.source_kind) : "";
  // One page on the reading measure (`--measure-reading`), not a card on the page: the bar above already names the source and the
  // footer says where the message stands, so the head is the title, who and when, and the summary as its lead.
  return `<article class="feed-reader" data-feed-detail="${p.escape(model.entry_id)}" data-feed-detail-item-type="feed" data-feed-detail-read="${item.read_at ? "read" : "unread"}"${selected ? "" : " hidden"}>
    <header class="feed-reader-head"><h1>${p.escape(title)}</h1>${lead ? `<p>${p.escape(lead)}</p>` : ""}<div class="feed-detail-meta">${sourceType ? `<span>${p.escape(sourceType)}</span>` : ""}${item.author ? `<span>${p.icon("user")}${p.escape(item.author)}</span>` : ""}${sourceTime ? `<time datetime="${p.escape(sourceTime)}">${p.formatDate(sourceTime)}</time>` : ""}${item.source_id ? `<button class="mw-btn mw-btn--link" type="button" data-open-source-record="${p.escape(item.source_id)}">${p.icon("settings")}${uiText("feed.ui.view-source")}</button>` : ""}${itemUrl ? `<a href="${p.escape(itemUrl)}" target="_blank" rel="noopener noreferrer">${uiText("feed.ui.open-original")}${p.icon("arrow")}</a>` : ""}</div></header>
    <section class="feed-detail-body"><h2>${uiText("feed.ui.content")}</h2><div class="feed-rich-content">${body}</div>${item.body_omitted ? `<p class="feed-body-omitted">${uiText("feed.reader.body-omitted")}</p>` : ""}</section>
    ${model.attachments?.length ? renderAttachments(item.item_id, model.attachments, p) : ""}
    ${item.tags.length ? `<section class="feed-detail-tags" aria-label="${uiText("feed.ui.tags")}">${item.tags.map((tag) => `<span>${p.escape(tag)}</span>`).join("")}</section>` : ""}
    ${item.materials.length ? `<details class="feed-materials"><summary>${p.icon("link")}<span>${uiText("feed.ui.attachments")}</span><small>${uiText("feed.ui.count-count-2", { count: item.materials.length })}</small>${p.icon("chevron-down")}</summary><ul>${materials}</ul>${model.material_next_cursor != null ? `<button type="button" class="mw-btn mw-btn--secondary" data-feed-material-page="${p.escape(model.material_next_cursor)}">${uiText("feed.ui.show-more")}</button>` : ""}</details>` : ""}
    <footer class="feed-reader-footer"><section class="feed-destination-strip" data-destination-state="${p.escape(model.inbox_active ? "inbox" : effectiveDisposition)}"><span>${p.icon("rss")}${uiText("feed.ui.current-destination")}</span><strong>${p.escape(destination[0])}</strong><small>${p.escape(destination[1])}</small></section><div class="feed-reader-actions" data-feed-actions>${actions}</div><p class="feed-reader-status" data-feed-action-status role="status" hidden></p></footer>
  </article>`;
}

export function renderSourceWorkbench(model: FeedUiModel): string {
  const p = model.primitives;
  const panels = model.sources.map((source, index) => renderSourceDetail(source, index === 0, model)).join("");
  return `<section class="desktop-work-surface source-workbench" data-work-surface="sources" data-work-surface-label="${uiText("feed.ui.source")}" data-source-workbench hidden>${panels}<div class="source-detail-empty mw-empty" data-source-detail-empty${panels ? " hidden" : ""}>${p.icon("settings")}<h1>${panels ? uiText("feed.ui.select-source") : uiText("feed.ui.no-manageable-sources-yet")}</h1>${panels ? "" : `<button class="mw-btn mw-btn--primary" type="button" data-feed-sources-open>${p.icon("plus")}${uiText("feed.ui.add-source")}</button>`}</div></section>`;
}

/** The service no longer keeps the position the last pull asked from: only a pull that finds a new one gets further. */
const pullRebuilds = (source: FeedUiSource | undefined): boolean => source?.last_error_code === "connector.stale_history";

/** What each kind of failed pull says (run-failure.ts decides which). The table stays beside its translator call so the translation gate sees
 *  the keys; `Record<FeedRunFailure, …>` makes both copies cover every kind. */
const RUN_FAILURE: Readonly<Record<FeedRunFailure, string>> = Object.freeze({
  kept: "feed.run.existing-kept-retry-later",
  refused: "feed.run.source-refused-access",
  not_feed: "feed.run.not-rss-atom",
  unusable: "feed.run.unusable-response",
  unavailable: "feed.run.source-unavailable",
  search_quota: "feed.run.search-quota",
});

function renderSourceRuns(source: FeedUiSource, p: FeedUiModel["primitives"]): string {
  return source.runs.length ? `<ol class="source-run-ledger" data-feed-run-ledger="${p.escape(source.source_id)}">${source.runs.map((run) => {
    const kind = feedRunFailure(run), failure = kind ? uiText.text(RUN_FAILURE[kind]) : null;
    const state = run.phase === "running" ? "running" : failure ? "error" : "complete";
    const ringState = run.phase === "running" ? "syncing" : run.phase === "interrupted" ? "interrupted" : failure ? "failed" : "done";
    const title = run.phase === "running" ? uiText.text("feed.ui.pulling") : run.phase === "interrupted" ? uiText.text("feed.ui.pull-interrupted") : failure ? uiText.text("feed.ui.pull-failed") : uiText.text(run.outcome === "partial" ? "feed.ui.pull-partial" : "feed.ui.pull-completed");
    const summary = run.phase === "running" ? uiText.text("feed.ui.started-waiting-source-answer") : failure ?? uiText.text("feed.ui.created-new-deduped-deduplicated", { created: run.created_count, deduped: run.deduped_count });
    return `<li data-run-state="${state}"><span>${renderStateRing({ state: ringState })}</span><div><strong>${title}</strong><p>${p.escape(summary)}</p></div><time>${p.formatDate(run.completed_at || run.started_at)}</time></li>`;
  }).join("")}</ol>${source.runs_next_cursor === null ? "" : `<button class="mw-btn mw-btn--secondary" type="button" data-feed-run-page="${p.escape(source.runs_next_cursor)}" data-feed-run-source="${p.escape(source.source_id)}">${uiText("feed.ui.show-more")}</button>`}` : `<div class="source-panel-empty">${p.icon("waiting")}<strong>${uiText("feed.ui.no-run-history-yet")}</strong></div>`;
}

function connectorSettingsHref(model: FeedUiModel, connectorId?: string): string {
  const project = /^\/projects\/([^/]+)$/u.exec(model.route_prefix)?.[1];
  return connectionSettingsPath(connectorId, project ? decodeURIComponent(project) : undefined);
}

/** Which search a web query goes through: the person's one choice in Settings, never a setting of this source. */
function renderSourceSearch(model: FeedUiModel, source: FeedUiSource): string {
  if (source.kind !== "web_query") return "";
  const p = model.primitives;
  const latest = source.runs.find(run => run.phase !== "running");
  const words = latest && feedRunFailure(latest) === "search_quota" ? uiText.text("feed.run.search-quota") : source.searched_with ? uiText.text("feed.ui.web-search-last-used", { source: source.searched_with }) : uiText.text("feed.ui.web-search-follows-settings");
  return `<div class="feed-source-search" data-feed-source-search><span>${uiText("feed.add-source.web-search")}</span><p>${p.escape(words)}</p><a class="mw-btn mw-btn--link" href="${p.escape(connectorSettingsHref(model))}">${uiText("feed.ui.change-web-search")}</a></div>`;
}

function renderSourceConnection(model: FeedUiModel, source: FeedUiSource): string {
  if (!["gmail", "github", "connector"].includes(source.ui_kind)) return "";
  const p = model.primitives;
  const service = source.ui_kind === "connector" ? source.kind : source.ui_kind;
  // The account is the person's binding on the platform: the source is the record of the service's `per_record` slot (T-121). The page
  // names the plugin, the slot and the record; the Host finds the installation, and the account list is the person's own.
  const slot = JSON.stringify({ plugin_id: FEED_PLUGIN_ID, slot_id: service, service_id: service, record_key: source.source_id });
  return `<div data-feed-connection-service="${p.escape(service)}" data-plugin-record-slot="${p.escape(slot)}"${!source.enabled ? " data-feed-source-disabled" : ""}><label class="mw-field"><span>${uiText("feed.ui.account-connection")}</span><select class="mw-select" data-plugin-record-slot-account disabled><option value="" selected>${p.escape(source.account_label || uiText.text("feed.ui.loading-account-connections"))}</option></select></label><p data-feed-connection-status role="status">${uiText("feed.ui.connectors-manages-authorization-choose-connection-use-here")}</p><a class="mw-btn mw-btn--link" href="${p.escape(connectorSettingsHref(model, service))}">${uiText("feed.ui.manage-account-connectors")}</a></div>`;
}

function renderTaskConfigPanels(model: FeedUiModel): string {
  const p = model.primitives;
  return model.sources.map((source) => {
    const id = p.escape(source.source_id);
    return `<section data-feed-task-config="${id}" data-source-detail="${id}" hidden>
      <div data-feed-config-section="settings">${renderSourceFacts(source, p)}${renderSourceSettings(source, model)}</div>
      <div data-feed-config-section="rules" hidden>${renderOutRulesSection(model, source)}</div>
    </section>`;
  }).join("");
}

/** What the source has brought in: everything it pulled, and how many of those the person ignored (the list leaves those out by default). */
function renderSourceFacts(source: FeedUiSource, p: FeedUiPrimitives): string {
  const count = source.ignored_count
    ? uiText("feed.ui.received-count-ignored", { count: source.item_count, ignored: source.ignored_count })
    : uiText("feed.ui.received-count", { count: source.item_count });
  return `<p class="feed-source-facts" data-feed-source-facts><strong>${renderStateRing({ state: source.status === "disconnected" ? "disconnected" : feedTaskStatusMark(source.status_kind).state })}${p.escape(source.status_label)}</strong><span>${count}</span></p>`;
}

/**
 * A source's settings, the same in the Feed page's settings panel and on the source's own page (DESIGN「Settings」, settings rows of the
 * SDK): what the source is, when it is pulled, what runs now, and removing it, last. One 「保存来源设置」 saves the first two, and only
 * the part that changed; pulling now, pausing and removing happen at once. Every part sits on the form measure, under its title.
 */
function renderSourceSettings(source: FeedUiSource, model: FeedUiModel): string {
  const p = model.primitives, id = p.escape(source.source_id);
  const scope = typeof source.config.scope === "string" ? source.config.scope : source.scope_label;
  const scopeField = source.ui_kind === "gmail"
    ? `<label class="mw-field"><span>${uiText("feed.ui.pull-scope")}</span><select class="mw-select" data-source-config-field="scope">${source.scope_options.map((option) => `<option value="${p.escape(option.value)}"${scope === option.value ? " selected" : ""}>${p.escape(option.label)}</option>`).join("")}</select><small class="mw-field__hint">${uiText("feed.ui.initial-incremental-syncs-use-same-range-full-mailbox")}</small></label>`
    : `<label class="mw-field"><span>${uiText("feed.ui.pull-scope")}</span><input class="mw-input" readonly value="${p.escape(scope)}"></label>`;
  const details = renderSettingsSection({ title: uiText.text("feed.ui.source-profile"), body: `<div class="mw-settings-section__block feed-source-form">
    <label class="mw-field"><span>${uiText("feed.ui.source-name")}</span><textarea class="mw-textarea" data-source-config-field="name" rows="2" required>${p.escape(source.name)}</textarea></label>
    ${renderSourceConnection(model, source)}
    ${renderSourceSearch(model, source)}
    ${configurationFields(source, p)}
    <label class="mw-field"><span>${uiText("feed.ui.description")}</span><textarea class="mw-textarea" data-source-config-field="description" rows="2">${p.escape(source.description)}</textarea></label>
    ${scopeField}
  </div>` });
  // One choice, as adding a source asks it: manual, or how often. A timed schedule switched off pulls no more than a manual one does.
  const interval = source.schedule.mode === "interval" && source.schedule.enabled ? source.schedule.interval_minutes : null;
  const frequency = `<select class="mw-select" data-source-schedule-frequency aria-label="${uiText("feed.ui.pull-frequency")}"><option value="manual"${interval === null ? " selected" : ""}>${uiText("feed.ui.pull-manually")}</option>${pullFrequencyChoices(interval).map((minutes) => `<option value="${minutes}"${interval === minutes ? " selected" : ""}>${p.escape(pullFrequencyText(minutes))}</option>`).join("")}</select>`;
  const schedule = renderSettingsSection({ title: uiText.text("feed.ui.pull-schedule"), body: renderSettingRow({ name: uiText.text("feed.ui.pull-frequency"),
    hint: uiText.text("feed.ui.scheduled-pulls-need-molis-work-local-service-stay"), control: frequency }) });
  const save = `<div class="feed-source-save"><button class="mw-btn mw-btn--ghost" type="button" data-source-settings-reset disabled>${uiText("feed.ui.discard-changes")}</button><button class="mw-btn mw-btn--primary" type="button" data-source-config-save data-source-id="${id}" disabled>${uiText("feed.ui.save-source-settings")}</button></div><p class="feed-source-status" data-source-action-status role="status" hidden></p>`;
  const canSync = source.enabled && source.status !== "paused" && source.status !== "disconnected";
  const connector = source.sync_kind === "github" || source.sync_kind === "gmail" || source.sync_kind === "connector";
  const run = renderSettingsSection({ title: uiText.text("feed.ui.run-section"), body: renderSettingRow({ name: uiText.text("feed.ui.pull-now"),
    hint: uiText.text("feed.ui.last-next-pull", { last: source.last_fetch_label, next: source.next_fetch_label }),
    detail: (source.protocol_status ? `<span>${uiText("feed.ui.conditional-request-status", { status: source.protocol_status })}</span>` : "")
      + (canSync && pullRebuilds(source) ? `<span>${uiText("feed.error.pull-history-expired")}</span>` : ""),
    control: `<button class="mw-btn mw-btn--secondary" type="button" data-source-runtime-action="sync"${pullRebuilds(source) ? " data-source-rebuild" : ""} data-source-id="${id}"${canSync ? "" : " disabled"}>${uiText("feed.ui.pull-now")}</button>` })
    + renderSettingRow({ name: uiText.text(source.enabled ? "feed.ui.pause-source" : "feed.ui.resume-source"), hint: uiText.text(source.enabled ? "feed.ui.pause-source-hint" : "feed.ui.resume-source-hint"),
      control: `<button class="mw-btn mw-btn--secondary" type="button" data-source-runtime-action="${source.enabled ? "pause" : "resume"}" data-source-id="${id}">${uiText(source.enabled ? "feed.ui.pause-source" : "feed.ui.resume-source")}</button>` })
    + (connector ? renderSettingRow({ name: uiText.text("feed.ui.disconnect-account"), hint: uiText.text("feed.ui.disconnect-account-hint"),
      control: `<button class="mw-btn mw-btn--secondary" type="button" data-source-runtime-action="disconnect" data-source-id="${id}">${uiText("feed.ui.disconnect-account")}</button>` }) : "")
    + missingMessages(source, p)
    + (source.set_aside ? renderSettingRow({ name: uiText.text("feed.ui.not-read-in-count", { count: source.set_aside }), hint: uiText.text("feed.ui.not-read-in-hint"),
      control: `<button class="mw-btn mw-btn--secondary" type="button" data-source-name="${p.escape(source.name)}" data-source-runtime-action="sync" data-source-retry-set-aside data-source-id="${id}"${canSync ? "" : " disabled"}>${uiText("feed.ui.reimport")}</button>` }) : "")
    + `<p class="mw-settings-subhead">${uiText("feed.ui.last-pull")}</p><div class="mw-settings-section__block feed-source-runs">${renderSourceRuns(source, p)}</div>` });
  const remove = renderSettingsSection({ title: uiText.text("feed.ui.remove-source"), className: "feed-source-remove", body: renderSettingRow({ name: uiText.text("feed.ui.keep-local-history"),
    hint: uiText.text("feed.ui.pulling-stops-messages-already-collected-their-history-kept"),
    control: `<button class="mw-btn mw-btn--danger-outline" type="button" data-source-delete="retain_history" data-source-id="${id}">${uiText("feed.ui.delete-source-keep-history")}</button>` })
    + renderSettingRow({ name: uiText.text("feed.ui.drop-local-history"), hint: uiText.text("feed.ui.delete-local-history-hint"),
      control: `<button class="mw-btn mw-btn--danger" type="button" data-source-delete="delete_local_history" data-source-id="${id}">${uiText("feed.ui.delete-local-history-too")}</button>` }) });
  return `<div class="feed-source-settings" data-source-settings="${id}">${details}${schedule}${save}${run}${remove}</div>`;
}

function renderFeedSetupPanel(model: FeedUiModel): string {
  const p = model.primitives;
  // Preselect the first feed the catalog states no limitation for; a limited one stays in place for an explicit choice.
  const configured = model.source_catalog.flatMap(({ id, name, setup }) => {
    if (!setup) return [];
    const { fields, presets, target } = setup;
    const inputs = fields.map(field => `<label><span>${p.escape(field.label)}</span><input data-feed-field="${p.escape(field.key)}" type="${"url_field" in target && target.url_field === field.key ? "url" : "text"}" value="${p.escape(field.default ?? "")}" required></label>`).join("");
    const first = presets?.find(preset => !preset.limitations?.length);
    const options = presets?.map(item => `<option value="${p.escape(item.id)}"${item === first ? " selected" : ""}>${p.escape([item.group, item.label, ...item.limitations ?? []].filter(Boolean).join(" · "))}</option>`).join("");
    const directory = options ? `<label data-feed-setup-kind="preset:${p.escape(id)}" hidden><span>${uiText("feed.ui.choose-feed")}</span><select class="mw-select" data-feed-preset-id required>${first ? "" : `<option value="" disabled selected>${uiText("feed.ui.choose-feed")}</option>`}${options}</select></label>` : "";
    return { id, name: p.escape(name), hint: p.escape(fields.map(field => field.label).join(" · ")), directory,
      form: `<div data-feed-setup-kind="source:${p.escape(id)}" hidden>${inputs}</div>${directory}` };
  });
  const connectorLabel = (status: FeedUiConnectorStatus, kind: "github" | "gmail") => status.bound
    ? uiText.text(kind === "gmail" ? "feed.ui.credentials-saved" : "feed.ui.connected") : uiText.text("feed.ui.disconnected");
  const others = model.connector_auth.others ?? [];
  const names = new Map<string, number>();
  for (const row of others) names.set(row.title, (names.get(row.title) ?? 0) + 1);
  const otherOptions = others.map(row => `<option value="${p.escape(row.integration_id)}" data-service-id="${p.escape(row.service_id)}" data-feed-account-title="${p.escape(row.title)}">${p.escape(row.title)}${names.get(row.title) === 1 ? "" : " · " + p.escape(row.integration_id)}${row.bound === undefined ? "" : " · " + uiText(row.bound ? "feed.ui.connected" : "feed.ui.disconnected")}</option>`).join("");
  const otherCard = others.length ? `<article class="feed-connector-card" data-feed-setup-kind="account" hidden><div><strong>${uiText("feed.add-source.other-account")}</strong></div><p>${uiText("feed.ui.other-account-explain")}</p><form class="feed-account-source" data-feed-add-account=""><label><span>${uiText("feed.ui.account-service")}</span><select class="mw-select" data-feed-account-service required>${otherOptions}</select></label><label><span>${uiText("feed.ui.source-name")}</span><textarea data-feed-account-name rows="1" required>${p.escape(others[0]!.title)}</textarea></label><button class="mw-btn mw-btn--primary" type="submit">${uiText("feed.ui.create-source")}</button></form><a class="mw-btn mw-btn--link" href="${p.escape(connectorSettingsHref(model, others[0]!.service_id))}" data-feed-account-settings>${uiText("feed.ui.open-connectors")}</a></article>` : "";
  const choices = [
    ...configured.flatMap(item => [
      ["source:" + item.id, "link", item.name, item.hint],
      ...(item.directory ? [["preset:" + item.id, "list", item.name + " · " + uiText("feed.add-source.feed-directory"), uiText("feed.add-source.existing-feed")]] : []),
    ]),
    ["web_query", "search", uiText("feed.add-source.web-search"), uiText("feed.add-source.keywords")],
    ["github", "tree", uiText("feed.add-source.github"), uiText("feed.add-source.unread-notifications")],
    ["gmail", "message", uiText("feed.add-source.gmail"), uiText("feed.add-source.mail-scope")],
    ...(others.length ? [["account", "link", uiText("feed.add-source.other-account"), uiText("feed.add-source.other-account-hint")] as const] : []),
  ];
  const sourceChoiceRows = choices.map(([kind, icon, title, hint]) => `<button type="button" class="feed-source-choice" data-feed-choose-kind="${p.escape(kind)}"><span class="feed-source-choice__mark" aria-hidden="true">${p.icon(icon)}</span><strong>${title}</strong><small>${hint}</small></button>`).join("");
  const taskPanels = renderTaskConfigPanels(model);
  return `<section class="feed-setup-panel" data-feed-sources-dialog aria-labelledby="feed-source-dialog-title" hidden><div class="feed-task-dialog-shell mw-form">
    <header class="mw-form__header"><div><h2 id="feed-source-dialog-title">${uiText("feed.ui.add-source")}</h2><p data-feed-setup-description>${uiText("feed.ui.choose-source-2")}</p></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-feed-sources-close aria-label="${uiText("feed.ui.close")}">${p.icon("x")}</button></header>
    <div class="feed-task-dialog-body mw-form__body">
      <section data-feed-source-choices>${sourceChoiceRows}</section>
      <section data-feed-source-setup hidden><button class="mw-btn mw-btn--link feed-setup-back" type="button" data-feed-setup-back>${p.icon("back")}${uiText("feed.ui.choose-another-source")}</button>
        <form id="feed-add-task-form" data-feed-add-form hidden><label><span>${uiText("feed.ui.source-name")} <small>${uiText("feed.ui.optional")}</small></span><textarea data-feed-add-name rows="1" placeholder="${uiText("feed.ui.example-product-notes")}"></textarea></label>
          ${configured.map(item => item.form).join("")}
          <label data-feed-setup-kind="web_query" hidden><span>${uiText("feed.ui.search-term")}</span><textarea data-feed-source-value="web_query" rows="2" placeholder="${uiText("feed.ui.example-ai-product-design")}" required></textarea></label>
          <label><span>${uiText("feed.ui.pull-frequency")}</span><select class="mw-select" data-feed-create-frequency><option value="0">${uiText("feed.ui.pull-manually")}</option>${[60, 360, 1440].map((minutes) => `<option value="${minutes}">${p.escape(pullFrequencyText(minutes))}</option>`).join("")}</select><small>${uiText("feed.ui.scheduled-pulls-need-molis-work-local-service-stay")}</small></label>

          <p class="form-error" data-feed-add-error role="alert" hidden></p>
        </form>
        <article class="feed-connector-card" data-feed-setup-kind="github" hidden><div><strong>GitHub</strong><em>${connectorLabel(model.connector_auth.github, "github")}</em></div><p>${uiText("feed.ui.git-hub-accounts-managed-settings-connectors-feed-uses")}</p><form class="feed-account-source" data-feed-add-account="github"><label><span>${uiText("feed.ui.source-name")}</span><textarea data-feed-account-name rows="1" required>GitHub</textarea></label><button class="mw-btn mw-btn--primary" type="submit">${uiText("feed.ui.create-source")}</button></form><a class="mw-btn mw-btn--link" href="${p.escape(connectorSettingsHref(model, "github"))}">${uiText("feed.ui.open-connectors")}</a></article><article class="feed-connector-card" data-feed-setup-kind="gmail" hidden><div><strong>Gmail</strong><em>${connectorLabel(model.connector_auth.gmail, "gmail")}</em></div><p>${uiText("feed.ui.authorize-gmail-connectors-create-source-then-choose-its")}</p><form class="feed-account-source" data-feed-add-account="gmail"><label><span>${uiText("feed.ui.source-name")}</span><textarea data-feed-account-name rows="1" required>Gmail</textarea></label><button class="mw-btn mw-btn--primary" type="submit">${uiText("feed.ui.create-source")}</button></form><a class="mw-btn mw-btn--link" href="${p.escape(connectorSettingsHref(model, "gmail"))}">${uiText("feed.ui.open-connectors")}</a></article>${otherCard}
      </section>
      <section data-feed-task-configs hidden>${taskPanels}</section>
      <p class="form-error" data-feed-source-error role="alert" hidden></p><p class="feed-source-progress" data-feed-source-progress role="status" hidden></p>
    </div><footer class="mw-form__footer" data-feed-sources-footer><button class="mw-btn mw-btn--secondary" type="button" data-feed-sources-close>${uiText("feed.ui.cancel")}</button><button class="mw-btn mw-btn--primary" type="button" form="feed-add-task-form" data-feed-source-register="" hidden>${uiText("feed.ui.add-source")}</button><a class="mw-btn mw-btn--primary" href="${p.escape(connectorSettingsHref(model, "github"))}" data-feed-footer-kind="github" hidden>${uiText("feed.ui.open-connectors")}</a><a class="mw-btn mw-btn--primary" href="${p.escape(connectorSettingsHref(model, "gmail"))}" data-feed-footer-kind="gmail" hidden>${uiText("feed.ui.open-connectors")}</a></footer>
  </div></section>`;
}

function renderOutRulesSection(model: FeedUiModel, source: FeedUiSource): string {
  // A rule that judges by a description writes one of the person's own judgment rules, and those live in the personal space (统筹 12-05
  // ruling 2): elsewhere the page offers keyword rules and judgments already there, and says where the described ones are written.
  const describing = model.rule_authoring_here !== false;
  const p = model.primitives;
  const id = p.escape(source.source_id);
  const rules = model.out_rules.filter((rule) => rule.source_id === source.source_id);
  const rows = rules.length
    ? rules.map((rule) => {
      const parts = [
        rule.contains ? uiText.text("feed.ui.contains-contains", { contains: rule.contains }) : uiText.text("feed.ui.all-new-messages-source"),
        uiText.text(rule.admission === "inbox" ? "feed.ui.automatically-add-matches-inbox-review-cases-labeled" : "feed.ui.suggest-only"),
        rule.source_kind ? uiText.text("feed.ui.source-type-kind", { kind: feedSourceKindName(rule.source_kind) }) : "",
      ].filter(Boolean);
      const filterHtml = `${p.escape(parts[0]!)}${rule.judgment ? `<span data-feed-rule-judgment-part> · ${uiText("feed.ui.judgment-bound")}</span>` : ""}${parts.slice(1).map((part) => ` · ${p.escape(part)}`).join("")}`;
      return `<article class="feed-capture-rule" data-feed-out-rule-row="${p.escape(rule.rule_id)}"><div class="feed-capture-rule-copy"><strong>${p.escape(rule.name)}</strong><p>${filterHtml}</p><div class="feed-capture-rule-status" data-feed-rule-status-wrap><span class="feed-capture-rule-status-icon" data-feed-rule-attention-icon aria-hidden="true" hidden>${p.icon("alert")}</span><small data-feed-rule-binding-status>${rule.enabled ? uiText(rule.judgment ? "feed.ui.enabled-checking-judgment-capability" : "feed.ui.enabled") : uiText("feed.ui.disabled")}</small></div></div><div class="feed-capture-rule-actions">${rule.judgment ? `<button class="mw-btn mw-btn--secondary" type="button" data-feed-out-rule-rechoose="${p.escape(rule.rule_id)}" hidden>${uiText("feed.ui.rechoose-rule")}</button>` : ""}<button class="mw-btn mw-btn--ghost" type="button" data-feed-out-rule-toggle="${p.escape(rule.rule_id)}" data-enabled="${rule.enabled ? "true" : "false"}">${rule.enabled ? uiText("feed.ui.disable") : uiText("feed.ui.active")}</button><button class="mw-btn mw-btn--danger-outline" type="button" data-feed-out-rule-delete="${p.escape(rule.rule_id)}">${uiText("feed.ui.delete")}</button></div>${rule.judgment ? renderRuleRechoose(rule.rule_id, p) : ""}</article>`;
    }).join("")
    : `<p class="feed-source-empty">${uiText("feed.ui.no-capture-rules-yet-add-one-below-right")}</p>`;
  const form = `<section class="feed-rule-composer" data-feed-rule-composer>
    <h3>${uiText("feed.ui.new-capture-rule")}</h3><p>${uiText("feed.ui.describe-what-matters-then-preview-which-messages-match")}</p>
    <div class="feed-rule-modes" role="group" aria-label="${uiText("feed.ui.match")}"><button type="button" data-feed-rule-mode="keyword" aria-pressed="true">${uiText("feed.ui.keyword")}</button>${describing ? `<button type="button" data-feed-rule-mode="natural" aria-pressed="false">${uiText("feed.ui.describe-words")}</button>` : ""}<button type="button" data-feed-rule-mode="existing" aria-pressed="false">${uiText("feed.ui.reuse-rule")}</button></div>
    ${describing ? "" : `<p class="feed-rule-note" data-feed-rule-elsewhere>${uiText("feed.ui.described-rules-live-in-personal-space")} <a href="${objectLink(PERSONAL_SPACE_PROJECT_ID, { surface: FEED_PLUGIN_ID })}">${uiText("feed.ui.set-up-in-personal-space")}</a></p>`}
    <label><span>${uiText("feed.ui.rule-name")}</span><input data-feed-out-rule-name placeholder="${uiText("feed.ui.e-g-product-feedback-follow-up")}"></label>
    <label data-feed-rule-field="keyword"><span>${uiText("feed.ui.message-contains")}</span><input data-feed-out-rule-contains placeholder="${uiText("feed.ui.e-g-bug")}"><small>${uiText("feed.ui.match-phrase-title-summary-tags-body")}</small></label>
    ${describing ? `<label data-feed-rule-field="natural" hidden><span>${uiText("feed.ui.which-messages-deserve-attention")}</span><textarea data-feed-rule-instructions rows="4" placeholder="${uiText("feed.ui.e-g-reports-login-problems-failed-payments-lost")}"></textarea><small>${uiText("feed.ui.ai-judges-messages-description-trial-runs-use-model")} <a href="/settings/models">${uiText("feed.ui.open-model-settings")}</a></small></label>` : ""}
    <div data-feed-rule-field="existing" hidden>${renderCaptureJudgmentSelect(model, "data-feed-out-rule-function-key")}<p>${uiText("feed.ui.reuse-rule-preview-its-results-here")}</p></div>
    ${renderAdmissionSelect(model, "data-feed-out-rule-admission")}
    <div class="feed-rule-preview" data-feed-rule-preview hidden aria-live="polite"></div>
    <div class="feed-rule-actions"><button class="mw-btn mw-btn--secondary" type="button" data-feed-rule-preview-run>${p.icon("play")}${uiText("feed.ui.preview-recent-messages")}</button><button class="mw-btn mw-btn--primary" type="button" data-feed-out-rule-create>${uiText("feed.ui.save-enable")}</button></div>
    <p class="feed-rule-note">${uiText("feed.ui.preview-leaves-inbox-unchanged-enabled-rules-apply-new")}</p><p data-feed-rule-status role="status" hidden></p>
  </section>`;
  return `<section class="feed-rules-panel" data-feed-out-rules="${id}"><div class="feed-section-heading"><h3>${uiText("feed.ui.capture-rules-2")}</h3><span>${uiText("feed.ui.count-count-4", { count: rules.length })}</span></div><p>${uiText("feed.ui.matching-messages-saved-exact-versions-choose-whether-add")}</p><div class="feed-source-list">${rows}</div>${form}${rules.length ? `<details class="feed-task-extra mw-disclosure"><summary>${uiText("feed.ui.apply-existing-messages")}</summary><p id="feed-rule-scope-${id}">${uiText("feed.ui.apply-source-rules-scope")}</p><button class="mw-btn mw-btn--secondary" type="button" aria-describedby="feed-rule-scope-${id}" data-feed-out-rules-evaluate="${id}">${uiText("feed.ui.run-source-rules")}</button></details>` : ''}</section>`;
}

/** A rule whose judgment can no longer serve it (deleted, say) is pointed at another one here; the choices fill in once the catalog is read. */
function renderRuleRechoose(ruleId: string, p: FeedUiPrimitives): string {
  return `<div class="feed-capture-rule-rechoose" data-feed-out-rule-rechoose-form hidden><label><span>${uiText("feed.ui.rechoose-rule-label")}</span><select class="mw-select" data-feed-out-rule-rechoose-select><option value="">${uiText("feed.ui.choose-a-rule")}</option></select></label><p data-feed-out-rule-rechoose-empty hidden>${uiText("feed.ui.no-rule-to-rechoose")}</p><div class="feed-capture-rule-rechoose-actions"><button class="mw-btn mw-btn--ghost" type="button" data-feed-out-rule-rechoose-cancel>${uiText("feed.ui.cancel")}</button><button class="mw-btn mw-btn--secondary" type="button" data-feed-out-rule-rechoose-save="${p.escape(ruleId)}">${uiText("feed.ui.use-this-rule")}</button></div></div>`;
}

function renderAdmissionSelect(_model: FeedUiModel, attr: string): string {
  return `<label><span>${uiText("feed.ui.treatment")}</span><select class="mw-select" ${attr}><option value="suggest">${uiText("feed.ui.suggest-manual-review")}</option><option value="inbox">${uiText("feed.ui.automatically-add-matches-inbox")}</option></select></label>`;
}

function renderCaptureJudgmentSelect(_model: FeedUiModel, attr: string): string {
  return `<label><span>${uiText("feed.ui.judgment")}</span><select class="mw-select" ${attr}><option value="">${uiText("feed.ui.choose-a-rule")}</option></select></label>`;
}

/** A source's own page: who it is, then the same settings as the Feed page's panel, and what it brought in lately. */
function renderSourceDetail(source: FeedUiSource, selected: boolean, model: FeedUiModel): string {
  const p = model.primitives;
  const sourceId = p.escape(source.source_id);
  const messages = source.messages.length ? `<ul class="feed-source-messages">${source.messages.map((message) => `<li>${p.icon("rss")}<strong>${p.escape(message)}</strong></li>`).join("")}</ul>` : `<p class="mw-settings-section__note">${uiText("feed.ui.no-source-messages-yet")}</p>`;
  const latest = renderSettingsSection({ title: uiText.text("feed.ui.latest-source"), action: `<button class="mw-btn mw-btn--link" type="button" data-open-source-record="${sourceId}">${uiText("feed.ui.view-feed")}${p.icon("chevron-right")}</button>`,
    body: `<div class="mw-settings-section__block">${messages}</div>` });
  return `<article class="source-detail" data-source-detail="${sourceId}" data-real-source-id="${sourceId}"${selected ? "" : " hidden"}><header class="source-detail-header"><span class="source-detail-mark" aria-hidden="true">${p.icon(sourceIconName(source.ui_kind))}</span><div><small>${p.escape(source.type_label)}</small><h1>${p.escape(source.name)}</h1>${source.description ? `<p>${p.escape(source.description)}</p>` : ""}</div></header>${renderSourceFacts(source, p)}${renderSourceSettings(source, model)}${latest}</article>`;
}

function renderItemActions(item: FeedUiItem, inboxActive: boolean, promoteAvailable: boolean, p: FeedUiPrimitives): string {
  if (item.disposition === "archived") {
    return `<button class="mw-btn mw-btn--secondary" type="button" data-feed-action="restore" data-feed-restore-target="feed" data-feed-item-id="${p.escape(item.item_id)}" data-feed-revision="${item.revision}">${uiText("feed.ui.restore-feed")}</button>`;
  }
  const shown = (inboxActive
    ? [...FEED_CAPTURE_DISPOSITION_IDS]
    : visibleFeedDispositionIds(item.suggested_behavior_ids, true)).filter((id) => promoteAvailable || id !== FEED_PROMOTE_OPTION_ID);
  const manualAdmission = !inboxActive && !shown.includes(INBOX_ADMIT_OPTION_ID)
    ? `<button class="mw-btn mw-btn--secondary" type="button" data-feed-action="inbox" data-feed-item-id="${p.escape(item.item_id)}" data-feed-revision="${item.revision}">${uiText("feed.ui.add-inbox-manually")}</button>` : "";
  const convert = `<button class="mw-btn mw-btn--ghost" type="button" data-feed-convert="${p.escape(item.item_id)}">${uiText("feed.ui.convert-other")}</button>`;
  return shown.map((id, index) => dispositionButton(item, id, index === 0, inboxActive, p)).join("") + manualAdmission + convert;
}

function dispositionButton(
  item: FeedUiItem,
  optionId: string,
  primary: boolean,
  inboxActive: boolean,
  p: FeedUiPrimitives,
): string {
  const itemId = p.escape(item.item_id);
  const revision = item.revision;
  if (optionId === INBOX_ADMIT_OPTION_ID) {
    const cls = primary ? "mw-btn mw-btn--primary" : "mw-btn mw-btn--secondary";
    return `<button class="${cls}" type="button" data-feed-action="inbox" data-feed-item-id="${itemId}" data-feed-revision="${revision}"${inboxActive ? " disabled" : ""}>${p.icon("inbox")}${inboxActive ? uiText("feed.ui.added-inbox") : uiText("feed.ui.add-inbox")}</button>`;
  }
  if (optionId === FEED_SAVE_OPTION_ID) {
    const saved = item.disposition === "saved";
    const cls = primary ? "mw-btn mw-btn--primary" : "mw-btn mw-btn--secondary";
    return `<button class="${cls}" type="button" data-feed-action="save" data-feed-item-id="${itemId}" data-feed-revision="${revision}"${saved ? " disabled" : ""}>${saved ? uiText("feed.ui.saved-material") : uiText("feed.ui.save-material")}</button>`;
  }
  if (optionId === FEED_PROMOTE_OPTION_ID) {
    const cls = primary ? "mw-btn mw-btn--primary" : "mw-btn mw-btn--secondary";
    return `<button class="${cls}" type="button" data-feed-action="promote" data-feed-item-id="${itemId}" data-feed-revision="${revision}">${p.icon("target")}${item.linked_goal_id ? uiText("feed.ui.view-goal") : uiText("feed.ui.promote-goal")}</button>`;
  }
  if (optionId !== FEED_ARCHIVE_OPTION_ID) return "";
  const cls = primary ? "mw-btn mw-btn--primary" : "mw-btn mw-btn--ghost";
  return `<button class="${cls}" type="button" data-feed-action="archive" data-feed-item-id="${itemId}" data-feed-item-title="${p.escape(feedDisplayTitle(item))}" data-feed-revision="${revision}">${uiText("feed.ui.ignore")}</button>`;
}

function dispositionLabel(value: string): string {
  const labels: Record<string, string> = {
    feed: uiText.text("feed.ui.feed-only"),
    inbox: uiText.text("feed.ui.added-inbox"),
    saved: uiText.text("feed.ui.saved-material"),
    promoted: uiText.text("feed.ui.promoted-goal"),
    archived: uiText.text("feed.ui.ignored"),
  };
  return labels[value] ?? value;
}

/**
 * The row's state on its source line. A message still in Feed shows only its read ring (the words are for screen readers); opening
 * it turns the ring to read in place (`stage.ts`). One given a destination names it. None of these is the person's turn, so none
 * is amber: an item added to Inbox waits there, not here.
 */
function renderFeedEntryStatus(entry: FeedUiEntry): string {
  if (entry.disposition !== "feed") {
    const marks = {
      inbox: { icon: "inbox" },
      saved: { icon: "archive" },
      promoted: { icon: "target" },
      archived: { icon: "archive" },
    } as const;
    const mark = marks[entry.disposition as keyof typeof marks] ?? { icon: "dot" as const };
    return renderStatusMark({
      // The row's line is short: 「已保存」, as the list's own filter says it; the reader's footer names it in full.
      label: entry.disposition === "saved" ? uiText.text("feed.ui.saved") : dispositionLabel(entry.disposition),
      tone: "quiet",
      icon: mark.icon, state: entry.disposition === "saved" ? "material" : entry.disposition === "archived" ? "archived" : undefined,
      plain: true,
      className: "mw-entry-status",
    });
  }
  return renderStatusMark({
    label: uiText.text(entry.read ? "feed.ui.read" : "feed.ui.unread"),
    tone: "quiet",
    state: entry.read ? "read" : "unread",
    plain: true,
    className: "mw-entry-status feed-entry-read",
    labelAttrs: { "data-feed-read-state": true },
  });
}

function destinationCopy(value: string): readonly [string, string] {
  const copy: Record<string, readonly [string, string]> = {
    feed: [uiText.text("feed.ui.kept-feed-only"), uiText.text("feed.ui.does-not-occupy-inbox-original-message-source-remain")],
    inbox: [uiText.text("feed.ui.added-inbox"), uiText.text("feed.ui.inbox-stores-only-attention-reference-original-message-remains")],
    saved: [uiText.text("feed.ui.saved-material"), uiText.text("feed.ui.full-message-source-existing-materials-remain-linked")],
    promoted: [uiText.text("feed.ui.promoted-goal"), uiText.text("feed.ui.goal-uses-message-traceable-input")],
    archived: [uiText.text("feed.ui.ignored"), uiText.text("feed.ui.hidden-default-list-restore-status-filter")],
  };
  return copy[value] ?? [value, uiText.text("feed.ui.original-message-retained")];
}

function sourceIconName(kind: FeedUiSource["ui_kind"]) {
  return kind === "github" ? "tree" : kind === "gmail" ? "mail" : kind === "subscription" ? "rss" : "link";
}

function configurationFields(source: FeedUiSource, p: FeedUiPrimitives): string {
  if (source.kind === "web_query") return `<label class="mw-field"><span>${uiText("feed.ui.search-term")}</span><textarea class="mw-textarea" readonly rows="2">${p.escape(source.configured_endpoint)}</textarea></label>`;
  if (!source.fields) return `<label class="mw-field"><span>${uiText("feed.ui.source-address-account")}</span><input class="mw-input" readonly value="${p.escape(source.configured_endpoint || source.account_label || source.name)}"></label>`;
  return source.fields.map(field => `<label class="mw-field"><span>${p.escape(field.label)}</span><input class="mw-input" ${field.editable ? `data-source-config-field="${p.escape(field.key)}" data-source-value required` : "readonly"} value="${p.escape(field.value)}"></label>`).join("");
}

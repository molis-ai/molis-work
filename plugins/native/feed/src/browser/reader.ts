import { renderMenu, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FeedAttachmentView } from "../attachments.js";
import { FEED_ARCHIVE_OPTION_ID, FEED_CAPTURE_DISPOSITION_IDS, FEED_PROMOTE_OPTION_ID, FEED_SAVE_OPTION_ID, INBOX_ADMIT_OPTION_ID, visibleFeedDispositionIds } from "../constants.js";
import { feedDisplayTitle } from "../helpers.js";
import type { FeedUiPrimitives, FeedUiProvider, PersistedFeedDetailModel } from "../ui.js";

export function sourceIconName(kind: FeedUiProvider) {
  return kind === "github" ? "tree" : kind === "gmail" ? "mail" : kind === "subscription" ? "rss" : "link";
}

export function readerBar(p: FeedUiPrimitives, actions = ""): string {
  return `<div class="feed-reader-bar">
    <button class="plugin-stage-back mw-btn mw-btn--ghost feed-reader-back" type="button" data-feed-collapse aria-label="${uiText("feed.ui.back-feed-list")}" title="${uiText("feed.ui.back-feed-list")}">${p.icon("chevron-left")}<span class="feed-reader-back-label">${uiText("feed.reader.list")}</span></button>
    ${actions ? `<div class="feed-reader-actions" data-feed-actions>${actions}</div><p class="feed-reader-status" data-feed-action-status role="alert" hidden></p>` : ""}
  </div>`;
}

/** Keep only available commands. A prior result belongs with the message, not on a disabled button. */
function renderItemActions({ item, inbox_active, promote_available, primitives: p }: PersistedFeedDetailModel): string {
  const id = p.escape(item.item_id);
  const command = (action: string, label: string, icon: string, inMenu = false, attrs = "") =>
    `<button type="button" ${inMenu ? 'class="mw-menu__item" role="menuitem"' : 'class="mw-btn mw-btn--secondary"'} data-feed-action="${action}" data-feed-item-id="${id}" data-feed-revision="${item.revision}"${attrs}>${icon ? p.icon(icon) : ""}${label}</button>`;
  if (item.disposition === "archived") {
    return command("restore", uiText("feed.ui.restore-feed"), "", false, ' data-feed-restore-target="feed"');
  }
  const shown = inbox_active ? FEED_CAPTURE_DISPOSITION_IDS : visibleFeedDispositionIds(item.suggested_behavior_ids, true);
  const direct: string[] = [], more: string[] = [];
  const canSave = item.disposition !== "saved" && shown.includes(FEED_SAVE_OPTION_ID);
  if (!inbox_active) {
    if (shown.includes(INBOX_ADMIT_OPTION_ID)) {
      direct.push(command("inbox", uiText("feed.ui.add-inbox"), "inbox", false, canSave ? " data-feed-adapt-inbox" : ""));
    } else more.push(command("inbox", uiText("feed.ui.add-inbox-manually"), "", true));
  }
  if (canSave) {
    direct.push(command("save", uiText("feed.ui.save-material"), "bookmark"));
  }
  if (promote_available !== false && shown.includes(FEED_PROMOTE_OPTION_ID)) {
    more.push(command("promote", item.linked_goal_id ? uiText("feed.ui.view-goal") : uiText("feed.ui.promote-goal"), "target", true));
  }
  more.push(`<button type="button" class="mw-menu__item" role="menuitem" data-feed-convert="${id}">${p.icon("arrow")}${uiText("feed.ui.convert-other")}</button>`);
  if (shown.includes(FEED_ARCHIVE_OPTION_ID)) {
    more.push(command("archive", uiText("feed.ui.ignore"), "archive", true, ` data-feed-item-title="${p.escape(feedDisplayTitle(item))}"`));
  }
  const menu = renderMenu({ items: more.join(""), attrs: { "aria-label": uiText.text("feed.reader.more") } });
  return `${direct.join("")}<details class="feed-reader-more" data-feed-more data-closes-on-choice><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("feed.reader.more")}" aria-haspopup="menu" title="${uiText("feed.reader.more")}">${p.icon("more")}</summary>${menu}</details>`;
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

function renderAttachments(itemId: string, files: readonly FeedAttachmentView[], p: FeedUiPrimitives, primary: boolean): string {
  const rows = files.map(file => {
    const about = [file.byte_length === null ? "" : sizeText(file.byte_length), attachmentNote(file)].filter(Boolean).join(" · ");
    const usable = file.state !== "gone";
    const filename = `${p.icon("paperclip")}<strong>${p.escape(file.name)}</strong>`;
    const open = usable && file.opens
      ? `<button type="button" class="mw-btn mw-btn--link feed-attachment-name" data-feed-attachment-action="open" aria-label="${p.escape(uiText.text("feed.attachment.open-named", { name: file.name }))}" title="${uiText("feed.attachment.open")}">${filename}${primary ? `${uiText("feed.attachment.open")}${p.icon("arrow")}` : ""}</button>`
      : `<span class="feed-attachment-name">${filename}</span>`;
    const ask = usable && file.asks ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-feed-attachment-action="ask" aria-label="${p.escape(uiText.text("feed.attachment.ask-about", { name: file.name }))}" title="${uiText("feed.attachment.about")}">${uiText("feed.attachment.ask")}</button>` : "";
    const put = usable && file.opens === "beside" ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-feed-attachment-action="put" aria-label="${p.escape(uiText.text("feed.attachment.put-named", { name: file.name }))}">${uiText("feed.attachment.put")}</button>` : "";
    return `<li class="feed-attachment" data-feed-attachment="${p.escape(file.attachment_id)}" data-feed-item-id="${p.escape(itemId)}" data-feed-subject="${p.escape(file.subject_id)}" data-feed-name="${p.escape(file.name)}" data-feed-file="${p.escape(file.file)}" data-feed-opens="${file.opens ?? ""}" data-feed-state="${file.state}">
      ${open}<small data-feed-attachment-note aria-live="polite">${p.escape(about)}</small>${ask}${put}</li>`;
  }).join("");
  return `<section class="feed-attachments" aria-label="${uiText("feed.attachment.title")}"${primary ? " data-feed-main-files" : ""}><ul>${rows}</ul></section>`;
}

function renderReceipts({ item, inbox_active, primitives: p }: PersistedFeedDetailModel): string {
  const show = (state: string, title: string, note: string) =>
    `<details class="feed-receipt" data-feed-receipt="${state}"><summary>${p.icon(state === "archived" ? "archive" : "check")}${title}${p.icon("info")}</summary><p class="mw-popover">${note}</p></details>`;
  const inbox = inbox_active ? show("inbox", uiText("feed.ui.added-inbox"), uiText("feed.ui.inbox-stores-only-attention-reference-original-message-remains")) : "";
  switch (item.disposition) {
    case "saved": return inbox + show("saved", uiText("feed.ui.saved-material"), uiText("feed.ui.full-message-source-existing-materials-remain-linked"));
    case "promoted": return inbox + show("promoted", uiText("feed.ui.promoted-goal"), uiText("feed.ui.goal-uses-message-traceable-input"));
    case "archived": return show("archived", uiText("feed.ui.ignored"), uiText("feed.ui.hidden-default-list-restore-status-filter"));
    default: return inbox;
  }
}

function renderMeta(model: PersistedFeedDetailModel): string {
  const { item, primitives: p } = model;
  const itemUrl = p.safeExternalHref(item.url);
  const sourceTime = item.source_updated_at ?? item.source_created_at ?? item.imported_at;
  const source = p.escape(item.source_label) || (item.source_kind === "web_query" ? uiText("feed.sources.web-search") : "");
  const mark = p.icon(sourceIconName(item.provider));
  const state = item.disposition === "inbox" ? "feed" : item.disposition;
  return `<div class="feed-detail-meta" data-destination-state="${p.escape(model.inbox_active ? "inbox" : state)}">
    ${item.source_id ? `<button class="mw-btn mw-btn--link" type="button" data-open-source-record="${p.escape(item.source_id)}" title="${uiText("feed.ui.view-source")}">${mark}${source || uiText("feed.ui.view-source")}</button>` : source ? `<span>${mark}${source}</span>` : ""}
    ${item.author ? `<span>${p.escape(item.author)}</span>` : ""}
    <time datetime="${p.escape(sourceTime)}">${p.formatDate(sourceTime)}</time>
    ${itemUrl ? `<a href="${p.escape(itemUrl)}" target="_blank" rel="noopener noreferrer">${uiText("feed.ui.open-original")}${p.icon("arrow")}</a>` : ""}
    ${renderReceipts(model)}
  </div>`;
}

export function renderPersistedFeedItemDetail(model: PersistedFeedDetailModel, selected = true): string {
  const { item, primitives: p } = model;
  const title = feedDisplayTitle(item);
  const files = model.attachments ?? [];
  // A source can provide a caption without a body. Never infer a sender's intent from a phrase or length.
  const mainFiles = Boolean(files.length && !item.body?.trim() && !item.body_omitted);
  const text = mainFiles ? "" : item.body?.trim() ? item.body : item.summary;
  const body = text ? p.richText(text) : "";
  // Some sources repeat the title as the summary or take it from the first words of the body.
  const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
  const summary = oneLine(text).startsWith(oneLine(item.summary)) ? "" : p.plainText(item.summary);
  const lead = oneLine(summary) === oneLine(title) ? "" : summary;
  const materials = item.materials.length ? item.materials.map((material) => {
    const href = p.safeExternalHref(material.canonical_url);
    return `<li><span>${p.icon("link")}</span><div><strong>${p.escape(material.title || material.source_name)}</strong><small>${p.escape([material.source_name, material.published_at ? p.formatDate(material.published_at) : ""].filter(Boolean).join(" · "))}</small>${material.preview ? `<p>${p.escape(material.preview)}</p>` : ""}${material.content ? `<details class="feed-material-content" data-feed-material-content="${p.escape(material.material_id)}"><summary>${uiText("feed.ui.view-retained-full-content")}</summary><div>${p.escape(material.content)}</div></details>` : material.content_ref && !material.content_available ? `<small class="feed-material-unavailable">${uiText("feed.ui.full-content-currently-unavailable")}</small>` : ""}</div>${href ? `<a href="${p.escape(href)}" target="_blank" rel="noopener noreferrer" aria-label="${uiText("feed.ui.open-source-material")}">${p.icon("arrow")}</a>` : ""}</li>`;
  }).join("") : `<li class="feed-material-empty">${p.icon("archive")}<p>${uiText("feed.ui.item-has-no-attached-materials-its-body-source")}</p></li>`;
  return `<article class="feed-reader" data-feed-detail="${p.escape(model.entry_id)}" data-feed-detail-item-type="feed" data-feed-detail-read="${item.read_at ? "read" : "unread"}"${selected ? "" : " hidden"}>
    ${readerBar(p, renderItemActions(model))}
    <header class="feed-reader-head"><h1>${p.escape(title)}</h1>${renderMeta(model)}${lead ? `<p>${p.escape(lead)}</p>` : ""}</header>
    ${mainFiles ? "" : `<section class="feed-detail-body" aria-label="${uiText("feed.ui.content")}"><div class="feed-rich-content">${body || `<p>${uiText("feed.ui.message-has-no-displayable-body")}</p>`}</div>${item.body_omitted ? `<p class="feed-body-omitted">${uiText("feed.reader.body-omitted")}</p>` : ""}</section>`}
    ${files.length ? renderAttachments(item.item_id, files, p, mainFiles) : ""}
    ${item.tags.length ? `<section class="feed-detail-tags" aria-label="${uiText("feed.ui.tags")}">${item.tags.map((tag) => `<span>${p.escape(tag)}</span>`).join("")}</section>` : ""}
    ${item.materials.length ? `<details class="feed-materials"><summary>${p.icon("link")}<span>${uiText("feed.ui.attachments")}</span><small>${uiText("feed.ui.count-count-2", { count: item.materials.length })}</small>${p.icon("chevron-down")}</summary><ul>${materials}</ul>${model.material_next_cursor != null ? `<button type="button" class="mw-btn mw-btn--secondary" data-feed-material-page="${p.escape(model.material_next_cursor)}">${uiText("feed.ui.show-more")}</button>` : ""}</details>` : ""}
  </article>`;
}

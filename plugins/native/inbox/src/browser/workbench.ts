import { escapeHtml, format, formatDirectoryDate, icon, renderButton, renderMenu, renderMenuItem, renderDirectoryPage, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InboxJudgmentSummary, InboxStageData } from "../actions.js";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { INBOX_COMPOSE_OPTION_ID, INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_VERIFY_OPTION_ID } from "../identity.js";
import { INBOX_VIEWS, INBOX_VIEW_KEYS, type InboxView, inboxOrigin, inboxStageEntries, isActiveInboxStatus, type InboxUiEntry } from "../projection.js";

export interface InboxUiPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
  text(value: string, values?: Record<string, string | number>): string;
  formatDate(value: string): string;
}

export interface InboxUiModel {
  readonly partial?: boolean;
  readonly judgment?: InboxJudgmentSummary;
  readonly entries: readonly InboxUiEntry[];
  readonly primitives: InboxUiPrimitives;
  readonly locale?: string;
}

export { INBOX_VIEWS, INBOX_VIEW_KEYS, type InboxView } from "../projection.js";

export type InboxViewCounts = Record<InboxView, number>;

/** How many entries each view holds, from their statuses: the counts on the view buttons, which the rows shown always match. */
export function inboxViewCounts(statuses: readonly (string | undefined)[]): InboxViewCounts {
  const counts: InboxViewCounts = { open: 0, done: 0, dismissed: 0, all: statuses.length };
  for (const status of statuses) {
    if (isActiveInboxStatus(status as InboxUiEntry["status"])) counts.open++;
    else if (status === "done" || status === "dismissed") counts[status]++;
  }
  return counts;
}

export interface InboxEmptyState { readonly title: string; readonly text: string; readonly go?: { readonly view: InboxView; readonly words: string } }

/**
 * What a view with nothing in it says (UXP-21), as plain text: with a search, that it found nothing here and where it did find
 * some; without one, that nothing waits (and where the handled ones are), or that this view is still empty (and the way back).
 */
export function inboxEmptyState(view: InboxView, query: string, counts: InboxViewCounts, partial = false): InboxEmptyState | null {
  if (counts[view] > 0) return null;
  const name = (shown: InboxView) => uiText.text(INBOX_VIEW_KEYS[shown]);
  if (query) {
    const other = view === "all" ? undefined : (["open", "done", "dismissed"] as const).find((shown) => shown !== view && counts[shown] > 0);
    return {
      title: partial ? uiText.text("inbox.empty.partial") : uiText.text("inbox.empty.search-title", { view: name(view), query }),
      text: other ? uiText.text("inbox.empty.elsewhere", { view: name(other), count: counts[other] }) : "",
      ...(other ? { go: { view: other, words: uiText.text("inbox.empty.go-view", { view: name(other), count: counts[other] }) } } : {}),
    };
  }
  if (view === "open") {
    return { title: uiText.text(partial ? "inbox.empty.partial" : "inbox.ui.nothing-needs-attention-right-now"), text: "",
      ...(counts.done > 0 ? { go: { view: "done" as const, words: uiText.text("inbox.empty.go-view", { view: name("done"), count: counts.done }) } } : {}) };
  }
  return { title: partial ? uiText.text("inbox.empty.partial") : uiText.text("inbox.empty.view-title", { view: name(view) }), text: "",
    ...(counts.open > 0 ? { go: { view: "open" as const, words: uiText.text("inbox.empty.back-view", { view: name("open") }) } } : {}) };
}

/** A time as a list shows it: the hour today, the day otherwise. */
const compactDate = (at: string): string => formatDirectoryDate(at, uiText, { clockToday: true });

export const inboxPrimitives: InboxUiPrimitives = { escape: escapeHtml, icon, get text() { return uiText.text; }, formatDate: compactDate };

export function inboxStageData(page: UiPageData<unknown>): InboxStageData {
  const data = page.data as InboxStageData | undefined;
  if (!data) throw new Error(uiText.text("inbox.ui.stage-data-unavailable"));
  return data;
}

export function inboxStageBody(page: UiPageData<unknown>, routePrefix: string, locale: string): string {
  const data = inboxStageData(page);
  return renderInboxWorkbench({
    entries: inboxStageEntries(data, routePrefix, inboxPrimitives.text),
    partial: data.partial, judgment: data.judgment, primitives: inboxPrimitives, locale,
  });
}

/**
 * The page: one list of every entry, filtered on the page by status and by what the person searches for (client.ts), and the
 * reading page of the entry that is open. Every row and every detail is drawn here; the page only shows and hides them.
 */
export function renderInboxWorkbench(model: InboxUiModel): string {
  const { primitives: p } = model;
  // The page opens on 「待处理」 with no search: drawn here as the page will show it, so nothing moves when its script starts.
  const counts = inboxViewCounts(model.entries.map((entry) => entry.status));
  const empty = inboxEmptyState("open", "", counts, model.partial);
  const rows = model.entries.map((entry) => renderInboxStageRow(entry, p)).join("");
  const details = model.entries.map((entry) => renderInboxDetail(entry, p)).join("");
  return `
    ${renderDirectoryPage({
      className: "inbox-list", attrs: { "data-inbox-list": true },
      head: { title: uiText.text("inbox.directory.name"),
        search: { label: uiText.text("inbox.ui.search"), attrs: { "data-inbox-search": "" } },
        actions: renderButton({ label: uiText.text("inbox.batch.select"), variant: "ghost", attrs: { "data-inbox-multi": "", "aria-pressed": "false" } })
          + renderButton({ label: uiText.text("inbox.ui.new-from-sentence"), icon: "sparkles", iconOnly: true, variant: "ghost", attrs: { "data-context-new": "inbox", "data-craft-tip": "", "aria-haspopup": "dialog" } }),
        more: { id: "inbox-page-more", help: true, items: renderMenuItem({ label: uiText.text("inbox.ui.write-materials-pages"), iconName: "note", attrs: { "data-inbox-compose-open": "", "aria-haspopup": "dialog" } }) + renderJudgment(model, p) },
      },
      views: { label: uiText.text("inbox.ui.views-label"), countAttrs: { "data-inbox-view-count": true },
        choices: INBOX_VIEWS.map(view => ({ label: uiText.text(INBOX_VIEW_KEYS[view]), active: view === "open",
          attrs: { "data-inbox-view": view }, count: counts[view] })),
      },
      body: `
      ${model.partial ? `<p class="inbox-partial" role="status">${uiText("inbox.ui.partial-load")}</p>` : ""}
      <p class="mw-action-status inbox-action-status" data-inbox-refresh-error aria-live="polite" hidden></p>
      <div class="mw-empty inbox-empty" data-inbox-empty${empty ? "" : " hidden"}>
        <span class="mw-empty__mark">${p.icon("inbox")}</span>
        <strong data-inbox-empty-title>${empty ? p.escape(empty.title) : ""}</strong>
        <p data-inbox-empty-text hidden></p>
        <div class="mw-empty__actions inbox-empty-acts">
          <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-inbox-search-clear hidden>${uiText("inbox.ui.search-clear")}</button>
          <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-inbox-empty-go${empty?.go ? ` data-inbox-go-view="${empty.go.view}"` : " hidden"}>${empty?.go ? p.escape(empty.go.words) : ""}</button>
        </div>
      </div>
      <div class="inbox-rows" data-inbox-rows role="listbox" aria-multiselectable="true" aria-label="${uiText("inbox.directory.name")}">${rows}</div>
      <div class="inbox-dock">
        <div class="inbox-batch" data-inbox-batch role="toolbar" aria-label="${uiText("inbox.batch.label")}" hidden>
          <strong class="mw-num" data-inbox-batch-count aria-live="polite"></strong>
          <button class="mw-btn mw-btn--ghost" type="button" data-inbox-batch-action="all">${uiText("inbox.batch.all")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-inbox-batch-action="clear">${uiText("inbox.batch.clear")}</button>
          <button class="mw-btn mw-btn--secondary" type="button" data-inbox-batch-action="open">${uiText("inbox.ui.reopen")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-inbox-batch-action="dismissed">${uiText("inbox.ui.ignore")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-inbox-batch-action="done">${p.icon("check")}<span>${uiText("inbox.ui.mark-handled")}</span></button>
        </div>
      </div>`,
    })}
    <div class="plugin-stage-workspace inbox-detail" data-inbox-stage-workspace hidden>
      ${details}
    </div>
    <dialog class="mw-dialog mw-dialog--form inbox-compose-dialog" data-inbox-compose aria-labelledby="inbox-compose-title">
      <form class="mw-dialog__shell mw-form" data-inbox-compose-form>
        <div class="mw-form__body">
          <header><h2 id="inbox-compose-title">${uiText("inbox.ui.write-materials-pages")}</h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-inbox-compose-close aria-label="${uiText("inbox.ui.close")}">${p.icon("x")}</button></header>
          <p>${uiText("inbox.ui.select-original-materials-inbox-add-instructions-then-continue")}</p>
          <fieldset data-inbox-compose-materials><legend>${uiText("inbox.ui.selected-materials")}</legend></fieldset>
          <label>${uiText("inbox.ui.document-title")}<textarea class="mw-textarea" data-fit name="title" rows="1" placeholder="${uiText("inbox.client.research-draft")}" autocomplete="off"></textarea></label>
          <label>${uiText("inbox.ui.instructions")}<textarea class="mw-textarea" data-fit name="instructions" required rows="4" placeholder="${uiText("inbox.ui.example-write-ai-product-observation-separating-facts-inferences")}"></textarea></label>
          <p role="status" data-inbox-compose-status></p>
          <div data-inbox-drafts></div>
          <section data-inbox-compose-results aria-label="${uiText("inbox.ui.decision-history")}"></section>
        </div>
        <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-inbox-compose-close>${uiText("inbox.ui.continue-later")}</button><button class="mw-btn mw-btn--primary" type="submit" data-inbox-compose-submit>${uiText("inbox.ui.generate-document")}</button></footer>
      </form>
    </dialog>`;
}

/**
 * In the head's menu: the next-step rule, which is occasional, so it stays out of the page (product-experience-polish §3.2): which rule judges
 * (or that none does), where to set it, and asking it again for the first 20 entries still waiting.
 */
function renderJudgment(model: InboxUiModel, p: InboxUiPrimitives): string {
  const judgment = model.judgment;
  if (!judgment) return "";
  const rule = p.escape([judgment.name || uiText.text("inbox.ui.no-rule-selected"), judgment.name ? judgment.reason : null].filter(Boolean).join(" · "));
  return `<div class="inbox-more" role="group" aria-label="${uiText("inbox.ui.suggested-next-step")}">
    <button class="mw-menu__item mw-menu__item--described" type="button" role="menuitem" data-inbox-functions>${icon("zap")}<span data-slot="menu-item-label"><span>${uiText("inbox.ui.configure-judgment-rule")}</span></span><small class="mw-menu__desc" data-inbox-rule>${rule}</small></button>
    <button class="mw-menu__item" type="button" role="menuitem" data-rule-available="${judgment.available}" data-inbox-evaluate${judgment.available && model.entries.some((entry) => isActiveInboxStatus(entry.status)) ? "" : " disabled"}>${icon("refresh")}<span data-slot="menu-item-label"><span>${uiText("inbox.ui.update-suggestions-first-20-open-items")}</span></span></button>
  </div>`;
}

/** An id for a part of an entry's row or page: the key is the owner's, so it is encoded to stay one id token. */
const rowId = (part: string, entry: InboxUiEntry) => `inbox-${part}-${encodeURIComponent(entry.entry_key)}`;

function renderStatusTags(entry: InboxUiEntry, p: InboxUiPrimitives, closedClass = ""): string {
  const active = isActiveInboxStatus(entry.status);
  return [
    active && entry.subject_type === "goal_decision" ? `<span class="mw-status mw-status--attention">${uiText("inbox.work-event.waiting-decision")}</span>` : "",
    entry.status === "in_progress" ? `<span class="mw-status mw-status--progress" data-mw-state="running">${p.escape(entry.status_label)}</span>` : "",
    active ? "" : `<span class="mw-status mw-status--quiet${closedClass}">${p.escape(entry.status_label)}</span>`,
  ].join("");
}

/**
 * One entry as an option of the list (a multi-select listbox): its mark, which handles it (or opens it again), and what it is.
 * The row takes the keyboard (Enter opens, Space picks); the mark is reached with → (page.ts). A handled or ignored row steps
 * back (`data-dimmed`); only what waits on the person's own decision is amber (DESIGN.md「Palette」).
 */
export function renderInboxStageRow(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  const active = isActiveInboxStatus(entry.status);
  const key = p.escape(entry.entry_key);
  const decision = active && entry.subject_type === "goal_decision";
  const mark = active ? "circle" : entry.status === "done" ? "check" : "x";
  const label = uiText.text(active ? "inbox.row.mark-handled" : "inbox.row.reopen", { title: entry.title });
  return `<div class="mw-stage-item inbox-row" role="option" aria-selected="false" tabindex="-1"${active ? "" : " hidden"} aria-labelledby="${p.escape(`${rowId("title", entry)} ${rowId("meta", entry)} ${rowId("trail", entry)}`)}"${active ? "" : " data-dimmed"} data-inbox-row data-inbox-entry-key="${key}" data-inbox-status="${p.escape(entry.status)}" data-inbox-revision="${entry.revision}" data-inbox-subject-type="${p.escape(entry.subject_type)}" data-inbox-subject-id="${p.escape(entry.subject_id)}" data-inbox-reason="${p.escape(entry.reason)}" data-rank="${entry.attention_rank}" data-updated-at="${p.escape(entry.updated_at)}"${entry.open?.kind === "feed" && entry.available && active ? " data-inbox-material" : ""} data-frame-asset="inbox" data-frame-subject-kind="inbox_entry" data-frame-asset-id="${key}" data-frame-asset-title="${p.escape(entry.title)}" data-frame-asset-caption="${p.escape(entry.reason_label)}" data-frame-reading-reason="${p.escape(entry.reason_label)}" data-frame-reading-relation="${p.escape(entry.relation_label)}" data-frame-reading-next="${p.escape(entry.next_action)}" data-frame-reading-status="${p.escape(entry.status_label)}" data-craft-land="inbox:${key}">
    <span class="inbox-drag" data-frame-drag-slot aria-hidden="true"></span>
    <button class="inbox-done${entry.status === "done" ? " is-done" : ""}" type="button" tabindex="-1" data-inbox-done aria-label="${p.escape(label)}" title="${p.escape(label)}">${p.icon(mark)}</button>
    <input type="checkbox" data-inbox-pick tabindex="-1" aria-labelledby="${p.escape(rowId("title", entry))}" />
    <span class="mw-stage-entry directory-list-row inbox-entry">
      <strong class="inbox-title" id="${p.escape(rowId("title", entry))}" title="${p.escape(entry.title)}">${p.escape(entry.title)}</strong>
      <span class="inbox-meta" id="${p.escape(rowId("meta", entry))}">${sourceName(entry, p)}${decision ? "" : `<span>${p.escape(entry.reason_label)}</span>`}</span>
      <span class="inbox-trail" id="${p.escape(rowId("trail", entry))}">${renderStatusTags(entry, p, " inbox-closed-tag")}<time datetime="${p.escape(entry.updated_at)}">${p.escape(p.formatDate(entry.updated_at))}</time></span>
    </span>
  </div>`;
}

function sourceName(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  const symbol = entry.open?.kind === "feed" ? "rss" : entry.subject_type === "goal_decision" ? "target" : "inbox";
  return `<span class="inbox-source">${p.icon(symbol)}<span>${p.escape(entry.relation_label)}</span></span>`;
}

/** One reading column inside the pane the workbench leaves us, whatever the state of its directory. */
export function renderInboxDetail(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  const origin = inboxOrigin(entry);
  const key = p.escape(entry.entry_key);
  const active = isActiveInboxStatus(entry.status);
  const message = entry.open?.kind === "feed" && entry.available;
  const slot = `<div class="inbox-origin" data-inbox-origin-slot data-origin-kind="${p.escape(origin.kind)}" data-origin-id="${p.escape(origin.id)}"></div>`;
  return `<article class="inbox-reading" data-inbox-detail="${key}" data-inbox-subject-type="${p.escape(entry.subject_type)}" aria-labelledby="${p.escape(rowId("heading", entry))}" hidden>
    <div class="inbox-col">
      <header class="inbox-bar">
        <div class="inbox-nav">
          <button class="mw-btn mw-btn--link inbox-back" type="button" data-inbox-collapse aria-label="${uiText("inbox.ui.back-inbox-list")}" title="${uiText("inbox.ui.back-inbox-list")}">${p.icon("chevron-left")}<span>${uiText("inbox.ui.inbox-list")}</span></button>
          <div class="inbox-pager" data-inbox-pager role="group" hidden>
            <button class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" type="button" data-inbox-step="-1" aria-label="${uiText("inbox.pager.previous")}" title="${uiText("inbox.pager.previous")}">${p.icon("chevron-up")}</button>
            <span class="mw-num" data-inbox-position></span>
            <button class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" type="button" data-inbox-step="1" aria-label="${uiText("inbox.pager.next")}" title="${uiText("inbox.pager.next")}">${p.icon("chevron-down")}</button>
          </div>
        </div>
        <div class="inbox-actions" role="group" aria-label="${uiText("inbox.ui.handle")}">
          ${todoButton(entry, p)}
          ${message && active ? renderMaterialActions(entry, p) : ""}
          ${active
            ? `<button class="mw-btn mw-btn--primary" type="button" data-inbox-action="done" data-inbox-entry-key="${key}" data-inbox-revision="${entry.revision}">${p.icon("check")}<span>${uiText("inbox.ui.mark-handled")}</span></button>`
            : `<button class="mw-btn mw-btn--secondary" type="button" data-inbox-action="open" data-inbox-entry-key="${key}" data-inbox-revision="${entry.revision}">${uiText("inbox.ui.reopen")}</button>`}
          ${renderMoreActions(entry)}
        </div>
      </header>
      <p class="mw-action-status inbox-action-status" data-inbox-action-status role="status" hidden></p>
    </div>
    <div class="inbox-scroll">
      <div class="inbox-col">
        <h1 id="${p.escape(rowId("heading", entry))}" tabindex="-1">${p.escape(entry.title)}</h1>
        <p class="inbox-kicker">
          ${sourceName(entry, p)}
          <span>${p.escape(entry.reason_label)}</span>
          <time datetime="${p.escape(entry.updated_at)}">${p.escape(format.date(entry.updated_at, "month-day-time"))}</time>
          ${renderStatusTags(entry, p) || `<span class="inbox-pending">${p.icon("circle")}${p.escape(entry.status_label)}</span>`}
        </p>
        ${message ? `${entry.summary ? `<p class="inbox-summary" aria-label="${uiText("inbox.ui.message-summary")}">${p.escape(entry.summary)}</p>` : `<p class="inbox-no-preview">${uiText("inbox.ui.no-preview")}</p>`}
          <div class="inbox-source-line">
            <details class="inbox-source-tools">
              <summary>${p.icon("chevron-down")}<span>${uiText("inbox.ui.original-actions")}</span><span>${uiText("inbox.ui.collapse-original")}</span></summary>
              ${slot}
            </details>
            ${openButton(entry, p)}
          </div>`
          : `${openButton(entry, p)}${slot}`}
        ${!message || entry.reason === "artifact_out_failed" ? `<p class="inbox-guidance">${p.escape(entry.next_action)}</p>` : ""}
        ${renderNextSuggestion(entry, p)}
        <section class="inbox-results" data-inbox-entry-results="${key}" aria-label="${uiText("inbox.ui.processed-result")}"></section>
      </div>
    </div>
  </article>`;
}

/**
 * "转为待办": the entry put into the creation entry named `todo` (`data-context-intake`), which the workbench finds in what the
 * plugins declare. The entry is kept as the todo's source; handling this entry does not complete the todo, and converting does
 * not handle the entry.
 */
function todoButton(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  return `<button class="mw-btn mw-btn--secondary" type="button" data-context-intake="todo" data-context-id="${p.escape(entry.entry_key)}" data-context-title="${p.escape(entry.title)}">${p.icon("clipboard")}<span data-context-create>${uiText("inbox.ui.make-todo")}</span><span data-context-created hidden>${uiText("inbox.ui.open-todo")}</span></button>`;
}

function renderMaterialActions(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  const id = rowId("materials", entry);
  const choices = [["compose", uiText.text("inbox.ui.create-document"), "note"], ["verify", uiText.text("inbox.ui.verify-first"), "search"]] as const;
  const items = choices.map(([mode, label, iconName]) => renderMenuItem({
    label, iconName, attrs: { "data-inbox-compose-open": entry.entry_key, "data-inbox-compose-mode": mode, "aria-haspopup": "dialog" },
  })).join("");
  return `<button class="mw-btn mw-btn--secondary inbox-ai" id="${p.escape(id)}-button" type="button" data-anchored-menu popovertarget="${p.escape(id)}" aria-controls="${p.escape(id)}" aria-haspopup="menu" aria-expanded="false">${p.icon("sparkles")}<span>${uiText("inbox.ui.ai-actions")}</span>${p.icon("chevron-down")}</button>`
    + renderMenu({ items, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto", "data-inbox-material-actions": true } });
}

function renderMoreActions(entry: InboxUiEntry): string {
  const id = rowId("more", entry);
  const label = uiText.text("common.presentation.more");
  const original = entry.open?.kind === "feed" && entry.available ? renderMenuItem({
    label: uiText.text("inbox.ui.view-original-message"), iconName: "arrow", attrs: { "data-inbox-original-choice": entry.open.item_id },
  }) : "";
  const ignore = isActiveInboxStatus(entry.status) ? renderMenuItem({
    label: uiText.text("inbox.ui.ignore"), iconName: "x",
    attrs: { "data-inbox-action": "dismissed", "data-inbox-entry-key": entry.entry_key, "data-inbox-revision": entry.revision },
  }) : "";
  return renderButton({ label, variant: "ghost", icon: "more", iconOnly: true, attrs: {
    id: `${id}-button`, title: label, "data-inbox-more": true, "data-anchored-menu": true, popovertarget: id,
    "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false", hidden: !original && !ignore,
  } }) + renderMenu({ items: original + ignore, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto", "data-inbox-overflow": true } });
}

function suggestedActionLabel(id: string): string | null {
  switch (id) {
    case INBOX_COMPOSE_OPTION_ID: return uiText.text("inbox.ui.create-document");
    case INBOX_VERIFY_OPTION_ID: return uiText.text("inbox.ui.verify-first");
    case INBOX_DISMISS_OPTION_ID: return uiText.text("inbox.ui.ignore");
    case INBOX_DONE_OPTION_ID: return uiText.text("inbox.ui.mark-handled");
    default: return null;
  }
}

/** The rule's suggestion for this entry is said in the text, by name; the buttons keep their places and their weight. */
function renderNextSuggestion(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  const judgment = entry.next_judgment;
  if (!judgment || !isActiveInboxStatus(entry.status)) return "";
  const action = suggestedActionLabel(judgment.suggested_behavior_ids[0] ?? "");
  const label = judgment.outcome === "needs_review" ? uiText.text("inbox.ui.judgment-incomplete-review-manually-retry")
    : action ? uiText.text("inbox.ui.suggested-action-choose-whether-proceed", { action }) : uiText.text("inbox.ui.no-suggested-action");
  const earlier = judgment.based_on_earlier_version ? ` · ${uiText("inbox.ui.based-on-earlier-version")}` : "";
  return `<p class="inbox-next-suggestion"><span>${p.escape(label)}</span> <small>${p.escape(p.formatDate(judgment.created_at))}${earlier}</small><button class="mw-btn mw-btn--link" type="button" data-inbox-evaluate="${p.escape(entry.entry_key)}">${uiText("inbox.ui.evaluate-again")}</button></p>`;
}

function openButton(entry: InboxUiEntry, p: InboxUiPrimitives): string {
  if (!entry.open || !entry.available) {
    return `<button class="mw-btn mw-btn--secondary" type="button" disabled aria-disabled="true">${uiText("inbox.ui.original-object-unavailable")}</button>`;
  }
  if (entry.open.kind === "original") {
    return `<button class="mw-btn mw-btn--secondary" type="button" data-inbox-open-original="${p.escape(entry.open.surface)}" data-original-id="${p.escape(entry.open.id)}">${uiText("inbox.work-event.open-item")}</button>`;
  }
  if (entry.open.kind === "feed") {
    return `<button class="mw-btn mw-btn--link" type="button" data-inbox-open-feed="${p.escape(entry.open.item_id)}"><span data-inbox-open-label>${uiText("inbox.ui.view-original-message")}</span>${p.icon("arrow")}</button>`;
  }
  if (entry.open.kind === "source") {
    return `<button class="mw-btn mw-btn--secondary" type="button" data-feed-task-config-open="${p.escape(entry.open.source_id)}">${p.icon("settings")}<span>${uiText("inbox.ui.handling-task-configuration")}</span></button>`;
  }
  return `<a class="mw-btn mw-btn--secondary" href="${p.escape(entry.open.href)}">${p.icon("target")}<span>${uiText("inbox.ui.open-goal")}</span></a>`;
}

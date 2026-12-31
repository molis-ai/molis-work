import { calendarFirstDay, calendarWeekdays, escapeHtml, icon, mountPluginStage, renderPageHead, renderToggle } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installComplete } from "./complete.js";
import { installDetail } from "./detail.js";
import { listen } from "./events.js";
import { LIST_VIEWS, VIEW_KEYS } from "../contract.js";
import { installList, installReminders } from "./list-rows.js";
import { todoPage, type TodoClientHost, type TodoPage } from "./page.js";
import { installNudge } from "./nudge.js";
import { installQuick } from "./quick.js";
import { installRepeat } from "./repeat.js";
import { installReview } from "./review.js";
import { installSelect } from "./select.js";
import { installSide } from "./side.js";

const uiText = globalThis.t;

const STATUSES: Record<string, string> = { open: "todo.status.open", doing: "todo.status.doing", waiting: "todo.status.waiting", done: "todo.status.done", cancelled: "todo.status.cancelled" };
const STATUS_HINTS: Record<string, string> = { open: "todo.status.open-hint", doing: "todo.status.doing-hint", waiting: "todo.status.waiting-hint", done: "todo.status.done-hint", cancelled: "todo.status.cancelled-hint" };
const STATUS_RINGS: Record<string, string> = { open: "idle", doing: "running", waiting: "waiting", done: "done", cancelled: "cancelled" };
const RELATIONS: Record<string, string> = { blocked_by: "todo.relation.blocked-by", blocks: "todo.relation.blocks", related: "todo.relation.related" };

const statusItem = (value: string) =>
  `<button class="mw-menu__item mw-menu__item--described" type="button" role="menuitemradio" aria-checked="false" tabindex="${value === "open" ? 0 : -1}" data-todo-status="${value}"><span class="todo-menu-ring" data-mw-state="${STATUS_RINGS[value]}" aria-hidden="true"></span><span data-slot="menu-item-label"><span>${uiText(STATUSES[value]!)}</span></span><span class="todo-menu-tick" aria-hidden="true">${icon("check")}</span><small class="mw-menu__desc">${uiText(STATUS_HINTS[value]!)}</small></button>`;
const prop = (name: string, glyph: Parameters<typeof icon>[0], label: string) =>
  `<button class="todo-prop" type="button" data-todo-pop-open="${name}" aria-expanded="false">${icon(glyph)}<span class="todo-prop-name">${uiText(label)}</span><span class="todo-prop-value" data-todo-prop-value="${name}"></span>${icon("chevron-down")}</button>`;

const listPaneHtml = () => `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree todo-list" data-todo="directory">
      ${renderPageHead({ title: uiText.text("todo.directory.name"), countAttrs: { "data-todo-total": "" }, search: { label: uiText.text("todo.chrome.search"), attrs: { "data-todo-search": "" } }, more: { id: "todo-page-more", help: true },
        views: `<nav class="mw-toggle-group todo-views" data-view-switch data-slot="toggle-group" aria-label="${uiText("todo.chrome.views-label")}">
          ${LIST_VIEWS.map((view, index) => `<button class="mw-toggle${index === 0 ? " is-current" : ""}" type="button" data-todo-view="${view}" aria-pressed="${index === 0}" data-todo-view-label="${uiText(VIEW_KEYS[view]!)}">${uiText(VIEW_KEYS[view]!)}</button>`).join("")}
          <button class="mw-toggle todo-review-toggle" type="button" data-todo-view="review" data-todo-view-label="${escapeHtml(uiText.text("todo.view.review"))}" aria-pressed="false" hidden>${uiText("todo.view.review")}</button>
        </nav>` })}
      <form class="todo-quick" data-todo-quick autocomplete="off">
        <input class="mw-input todo-quick-input" data-todo-quick-input aria-label="${uiText("todo.quick.label")}" placeholder="${uiText("todo.quick.placeholder")}">
        <div class="todo-quick-meta">
          <div class="todo-quick-parts" data-todo-quick-parts aria-live="polite"></div>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-context-new="todo" data-todo-quick-draft data-craft-tip aria-haspopup="dialog" aria-label="${uiText("todo.quick.draft")}">${icon("sparkles")}</button>
          <button class="mw-btn mw-btn--primary" type="submit" data-todo-quick-submit disabled>${icon("plus")}<span>${uiText("todo.quick.add")}</span></button>
        </div>
      </form>
      <section class="todo-reminders" data-todo-reminders aria-label="${uiText("todo.reminder.due-title")}" hidden><h2 data-todo-reminders-title></h2><div data-todo-reminder-rows></div></section>
      ${renderToggle({ label: uiText.text("todo.archive.only"), className: "todo-archived-only", attrs: { "data-todo-archived-only": true, hidden: true } })}
      <p class="todo-summary" data-todo-summary aria-live="polite"></p>
      <div class="todo-loading" data-todo-loading><span class="mw-skeleton"></span><span class="mw-skeleton"></span><span class="mw-skeleton"></span></div>
      <div class="mw-empty todo-empty" data-todo-empty hidden>
        <span class="mw-empty__mark">${icon("list")}</span><strong data-todo-empty-title></strong><p data-todo-empty-text></p>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-todo-search-clear hidden>${uiText("todo.chrome.search-clear")}</button>
      </div>
      <div class="todo-rows" data-todo-rows role="listbox" aria-multiselectable="true" aria-label="${uiText("todo.list.label")}"></div>
      <button class="mw-btn mw-btn--ghost" type="button" data-todo-more hidden>${uiText("todo.action.load-more")}</button>
      <div class="todo-review" data-todo-review hidden></div>
      <div class="todo-dock">
        <p class="todo-note" data-todo-note role="status" aria-live="polite" hidden><span data-todo-note-text></span><button class="mw-btn mw-btn--link" type="button" data-todo-note-view hidden>${uiText("todo.note.view")}</button><button class="mw-btn mw-btn--link" type="button" data-todo-undo hidden>${uiText("todo.action.undo")}</button></p>
        <div class="todo-batch" data-todo-batch hidden role="toolbar" aria-label="${uiText("todo.batch.label")}">
          <strong data-todo-batch-count></strong>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="done">${icon("check")}<span>${uiText("todo.action.complete")}</span></button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="shift">${uiText("todo.batch.shift")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="today">${uiText("todo.batch.today")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="unplan">${uiText("todo.batch.unplan")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="archive" hidden>${uiText("todo.action.archive")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="restore" hidden>${uiText("todo.action.restore")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="clear">${uiText("todo.batch.clear")}</button>
        </div>
      </div>
    </div>`;

const detailPaneHtml = () => `
    <div class="plugin-stage-workspace todo-detail" data-todo-stage-workspace hidden>
      <div class="todo-bar">
        <button class="mw-btn mw-btn--ghost mw-btn--sm todo-back" type="button" data-todo-back title="${uiText("todo.detail.back")}">${icon("chevron-left")}<span>${uiText("todo.page.title")}</span></button>
        <h1 class="mw-sr-only" data-todo-editor-heading>${uiText("todo.page.title")}</h1>
        <span class="todo-save" data-todo-save-status role="status"></span>
      </div>
      <div class="todo-scroll" data-todo-scroll>
        <div class="todo-editor" data-todo-editor>
          <div class="mw-alert mw-alert--warning todo-alert" data-todo-detail-note role="status" aria-live="polite" hidden>
            <p data-todo-detail-note-text></p>
            <div class="mw-alert__actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-todo-reload-here hidden>${uiText("todo.action.reload")}</button></div>
          </div>
          <header class="todo-head">
            <div class="todo-titlebox">
              <textarea class="todo-name" data-fit data-todo-field="title" rows="1" spellcheck="false" aria-label="${uiText("todo.field.what")}" placeholder="${uiText("todo.field.what")}" aria-describedby="todo-title-error"></textarea>
              <p class="todo-title-error" id="todo-title-error" data-todo-title-error role="alert" hidden>${icon("circle-alert")}<span>${uiText("todo.error.title-empty")}</span></p>
              <div class="todo-other" data-todo-title-other></div>
            </div>
            <div class="todo-line">
              <button class="mw-status todo-state" type="button" data-todo-pop-open="status" aria-haspopup="menu" aria-expanded="false"><span data-todo-state-name></span>${icon("chevron-down")}</button>
              <span class="mw-status mw-status--idle todo-flag" data-todo-important-flag hidden>${icon("flag")}<span>${uiText("todo.field.important")}</span></span>
              <span class="todo-facts" data-todo-facts></span>
            </div>
            <div class="todo-acts">
              <button class="mw-btn mw-btn--secondary todo-delegate" type="button" data-todo-delegate>${icon("sparkles")}<span>${uiText("todo.detail.delegate")}</span></button>
              <button class="mw-btn mw-btn--primary" type="button" data-todo-complete data-todo-status="done">${icon("check")}<span>${uiText("todo.action.complete")}</span></button>
              <button class="mw-btn mw-btn--ghost" type="button" data-todo-reopen data-todo-status="open" hidden>${icon("undo")}<span>${uiText("todo.action.reopen")}</span></button>
              <button class="mw-btn mw-btn--secondary" type="button" data-todo-archive data-todo-archive-here hidden>${icon("archive")}<span data-todo-archive-here-label>${uiText("todo.action.archive")}</span></button>
              <details class="plugin-stage-more todo-more">
                <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("todo.detail.more-actions")}" title="${uiText("todo.detail.more-actions")}">${icon("more")}</summary>
                <div class="mw-menu todo-more-menu" role="menu" aria-label="${uiText("todo.detail.more-actions")}">
                  <div class="mw-menu__group">
                    <button class="mw-menu__item mw-menu__item--described" type="button" role="menuitem" tabindex="0" data-todo-archive data-todo-archive-menu>${icon("archive")}<span data-slot="menu-item-label"><span data-todo-archive-label>${uiText("todo.action.archive")}</span></span><small class="mw-menu__desc" data-todo-archive-hint></small></button>
                    <button class="mw-menu__item mw-menu__item--described" type="button" role="menuitem" tabindex="-1" data-todo-reload>${icon("refresh")}<span data-slot="menu-item-label"><span>${uiText("todo.action.reload")}</span></span><small class="mw-menu__desc">${uiText("todo.action.reload-hint")}</small></button>
                  </div>
                  <div class="mw-menu__group"><button class="mw-menu__item mw-menu__item--danger" type="button" role="menuitem" tabindex="-1" data-todo-delete>${icon("trash")}<span data-slot="menu-item-label">${uiText("todo.action.delete")}</span></button></div>
                </div>
              </details>
            </div>
          </header>
          <div class="todo-main">
            <section class="todo-now" data-kind="hold" data-todo-waiting aria-label="${uiText("todo.status.waiting")}" hidden>
              <div class="todo-now-head"><span class="mw-status mw-status--hold" data-mw-state="waiting"><span>${uiText("todo.wait.label")}</span></span><span class="todo-fact todo-fact--quiet">${uiText("todo.wait.hint")}</span></div>
              <div class="todo-wait">
                <textarea class="mw-textarea" data-fit rows="1" data-todo-field="waiting.who" aria-label="${uiText("todo.field.waiting-who")}" placeholder="${uiText("todo.wait.who-placeholder")}"></textarea>
                <textarea class="mw-textarea" data-fit rows="1" data-todo-field="waiting.what" aria-label="${uiText("todo.field.waiting-what")}" placeholder="${uiText("todo.wait.what-placeholder")}"></textarea>
                <input class="mw-input" type="email" data-todo-field="waiting.address" spellcheck="false" autocomplete="off" aria-label="${uiText("todo.field.address")}" placeholder="${uiText("todo.wait.address-placeholder")}">
                <span class="todo-wait-days"><button class="mw-btn mw-btn--ghost" type="button" data-todo-pop-open="since" aria-expanded="false">${icon("clock")}<span data-todo-since-label></span></button>
                <button class="mw-btn mw-btn--ghost" type="button" data-todo-pop-open="follow" aria-expanded="false">${icon("calendar")}<span data-todo-follow-label></span></button></span>
              </div>
            </section>
            <section class="todo-works" data-todo-works-section aria-label="${uiText("todo.link.work")}" hidden>
              <div class="mw-alert mw-alert--warning" data-todo-works-alert role="status" aria-live="polite" hidden>
                <p data-todo-works-alert-text></p>
                <div class="mw-alert__actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-todo-works-retry>${uiText("common.recovery.retry")}</button></div>
              </div>
              <div data-todo-works></div>
            </section>
            <textarea class="todo-notes" data-fit data-todo-field="notes" rows="2" aria-label="${uiText("todo.field.notes")}" placeholder="${uiText("todo.field.notes-placeholder")}"></textarea>
            <div class="todo-other todo-notes-marks" data-todo-notes-marks></div>
            <section class="todo-section"><h2>${uiText("todo.source.title")}<em data-todo-sources-count></em></h2><div class="todo-sources" data-todo-sources></div></section>
            <section class="todo-section"><h2>${uiText("todo.link.title")}<em data-todo-links-count></em><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-todo-pop-open="link" aria-expanded="false">${icon("plus")}<span>${uiText("todo.link.add")}</span></button></h2><div data-todo-links></div></section>
            <details class="todo-hist" data-todo-history-fold>
              <summary>${icon("chevron-right")}${uiText("todo.section.history")}<span data-todo-history-summary></span></summary>
              <ol class="todo-history" data-todo-history></ol>
              <button class="mw-btn mw-btn--ghost" type="button" data-todo-history-more hidden>${uiText("todo.action.load-more")}</button>
            </details>
          </div>
          <aside class="todo-rail" aria-label="${uiText("todo.rail.label")}">
            <div class="todo-rail-group">
              <div class="todo-rail-label">${uiText("todo.rail.dates")}</div>
              ${prop("due", "calendar", "todo.prop.due")}${prop("planned", "target", "todo.prop.planned")}${prop("remind", "bell", "todo.prop.remind")}
              <button class="todo-prop" type="button" data-todo-repeat-here>${icon("refresh")}<span class="todo-prop-name">${uiText("todo.field.repeat")}</span><span class="todo-prop-value" data-todo-repeat-value></span>${icon("chevron-right")}</button>
            </div>
            <div class="todo-rail-group">
              <div class="todo-rail-label">${uiText("todo.field.placement")}</div>
              <span class="todo-seen" data-placement-slot data-placement-saved="off"></span>
              <label class="todo-prop todo-prop--switch">${icon("flag")}<span class="todo-prop-name">${uiText("todo.field.important")}</span><span class="mw-switch" data-slot="switch"><input type="checkbox" role="switch" data-todo-field="important" aria-label="${uiText("todo.field.important")}"><span class="mw-switch__track" aria-hidden="true"></span></span></label>
            </div>
          </aside>
          ${["due_date", "due_time", "planned_date", "remind_at", "waiting.follow_up_on", "waiting.since"].map(name => `<input type="hidden" data-todo-field="${name}">`).join("")}
        </div>
      </div>
      <div class="todo-pop-scrim" data-todo-pop-scrim hidden></div>
      <div class="mw-menu todo-pop" data-todo-pop="status" role="menu" aria-label="${uiText("todo.field.status")}" hidden>
        <div class="mw-menu__group">${Object.keys(STATUSES).slice(0, 3).map(statusItem).join("")}</div>
        <div class="mw-menu__group">${Object.keys(STATUSES).slice(3).map(statusItem).join("")}</div>
      </div>
      <div class="mw-popover todo-pop todo-date" data-todo-pop="date" role="group" hidden>
        <div data-todo-date-quick></div><hr>
        <section class="mw-calendar" data-slot="calendar" data-todo-calendar data-first-day="${calendarFirstDay()}">
          <header class="mw-calendar__header"><span data-calendar-title></span><div class="mw-group">
            <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-calendar-step="-1" aria-label="${uiText("todo.date.prev-month")}">${icon("chevron-left")}</button>
            <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-calendar-step="1" aria-label="${uiText("todo.date.next-month")}">${icon("chevron-right")}</button>
          </div></header>
          <table class="mw-calendar__grid"><thead><tr>${calendarWeekdays().map(day => `<th>${escapeHtml(day)}</th>`).join("")}</tr></thead><tbody></tbody></table>
        </section>
        <div class="todo-time" data-todo-time hidden><hr>
          <label for="todo-time-input">${uiText("todo.date.time")}</label>
          <div class="todo-time-row"><input class="mw-input" id="todo-time-input" data-todo-time-input placeholder="--:--" inputmode="numeric" maxlength="5">${["09:00", "12:00", "18:00"].map(time => `<button class="mw-toggle" type="button" data-todo-time-choice="${time}" aria-pressed="false">${time}</button>`).join("")}</div>
          <small data-todo-time-help>${uiText("todo.field.due-time-help")}</small>
        </div>
        <p class="todo-pop-hint" data-todo-remind-hint hidden>${uiText("todo.field.remind-hint")}</p>
        <div class="todo-pop-foot"><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-todo-date-clear>${uiText("todo.date.clear")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-todo-pop-close>${uiText("todo.date.ok")}</button></div>
      </div>
      <div class="mw-popover todo-pop todo-link-pop" data-todo-pop="link" role="group" aria-label="${uiText("todo.link.add")}" hidden>
        <div class="mw-toggle-group" data-slot="toggle-group" role="radiogroup" aria-label="${uiText("todo.link.relation")}">${Object.keys(RELATIONS).map((value, index) => `<button class="mw-toggle${index ? "" : " is-current"}" type="button" role="radio" aria-checked="${!index}" data-todo-link-relation="${value}">${uiText(RELATIONS[value]!)}</button>`).join("")}</div>
        <label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-todo-link-search placeholder="${uiText("todo.link.search")}" aria-label="${uiText("todo.link.search")}"></label>
        <p class="todo-none" data-todo-link-error role="status" hidden></p>
        <div class="todo-link-list" data-todo-link-list role="listbox" aria-label="${uiText("todo.link.add")}"></div>
      </div>
      <div class="todo-toast" data-todo-toast hidden><div class="mw-toast" data-slot="toast" role="status"><span data-todo-toast-text></span><button class="mw-toast__action" type="button" data-todo-undo hidden>${uiText("todo.action.undo")}</button></div></div>
    </div>`;

const sidePaneHtml = () => `
    <aside class="todo-side" data-todo-side aria-labelledby="todo-side-title" hidden>
      <header class="todo-side-head"><h2 id="todo-side-title" data-todo-side-title></h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-todo-side-close aria-label="${uiText("common.control.close")}" title="${uiText("common.control.close")}">${icon("x")}</button></header>
      <div class="todo-side-body" data-todo-side-body></div>
    </aside>`;

function mountTodoWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("todo.directory.view-todo"),
    dataset: "todo",
    body: `${listPaneHtml()}${detailPaneHtml()}${sidePaneHtml()}
    <dialog class="mw-dialog creative-confirm" data-todo-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("todo.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" value="ok" data-confirm-ok>${uiText("todo.action.delete")}</button>
        </div>
      </form>
    </dialog>`,
  });
}

function installBatch(page: TodoPage): void {
  const { el, state } = page;
  page.renderBatch = () => {
    el.batchBar.hidden = state.picked.size === 0;
    page.$("[data-todo-batch-count]").textContent = uiText.text("todo.batch.selected", { count: state.picked.size });
    for (const button of actions) {
      const action = button.dataset.todoBatchAction;
      button.hidden = state.view === "archived" ? action !== "restore" : action === "restore" || (action === "archive" && state.view !== "closed");
    }
    el.bench.setAttribute("data-todo-picking", state.picked.size ? "true" : "false");
  };
  let submitting = false;
  const actions = el.batchBar.querySelectorAll<HTMLButtonElement>('[data-todo-batch-action]:not([data-todo-batch-action="clear"])');
  page.runBatch = async (change, doneText) => {
    if (submitting || !state.picked.size) return;
    // Capture the selection before flushing the detail. A second shift would add a second day.
    const ids = [...state.picked];
    submitting = true;
    for (const button of actions) button.disabled = true;
    let payload: { changed_count: number; batch_id: string | null };
    try {
      try { await page.flush(); } catch { page.closePop(); return; }
      payload = await page.request("POST", "/batch", { ids, change });
    } finally {
      submitting = false;
      for (const button of actions) button.disabled = false;
    }
    if (!page.host.scope.alive) return;
    for (const id of ids) state.picked.delete(id);
    page.paintPicks();
    // The write has finished. A later read must not take away Undo or suggest shifting the dates again.
    const undo = payload.batch_id ? { batch_id: payload.batch_id } : null;
    const result = undo ? doneText(payload.changed_count) : uiText.text("todo.note.batch-unchanged");
    page.showNote(result, { undo });
    try {
      await page.load();
      if (state.selected && ids.includes(state.selected.id)) await page.openDetail(state.selected.id, true);
    } catch (error) {
      if (undo && page.host.scope.alive && !isAbort(error) && state.undo === undo) {
        page.showNote(uiText.text("todo.note.batch-refresh-failed", { result }), { undo });
      }
    }
  };
}

/** The Todo page in the workbench: views, quick entry, inline completion, batch changes, the detail editor and undo. */
export function todoClient(host: TodoClientHost): void {
  mountTodoWorkbench(host.root);
  const page = todoPage(host, host.root);
  installSide(page);
  installRepeat(page);
  installNudge(page);
  installList(page);
  installBatch(page);
  installSelect(page);
  installComplete(page);
  installReminders(page);
  installReview(page);
  installDetail(page);
  installQuick(page);
  listen(page);
  page.publishContext();
  const load = () => void page.load().catch(error => {
    page.el.loading.hidden = true;
    page.showFailure(error, uiText.text("todo.error.not-open"), { retry: () => { page.showNote(""); load(); } });
  });
  load();
}

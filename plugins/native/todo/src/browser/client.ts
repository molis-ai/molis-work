import { calendarFirstDay, calendarWeekdays, escapeHtml, icon, mountPluginStage, renderButton, renderMenuItem, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installComplete } from "./complete.js";
import { installDetail } from "./detail.js";
import { STATUS_RINGS } from "./detail-panels.js";
import { listen } from "./events.js";
import { LIST_VIEWS, VIEW_KEYS } from "../contract.js";
import { installList, installReminders } from "./list-rows.js";
import { todoPage, type TodoClientHost, type TodoPage } from "./page.js";
import { installNudge } from "./nudge.js";
import { installQuick } from "./quick.js";
import { installRepeat } from "./repeat.js";
import { installReview } from "./review.js";
import { installReader } from "./reader.js";
import { installSelect } from "./select.js";
import { installSide } from "./side.js";

const uiText = globalThis.t;

const STATUSES: Record<string, string> = { open: "todo.status.open", doing: "todo.status.doing", waiting: "todo.status.waiting", done: "todo.status.done", cancelled: "todo.status.cancelled" };
const STATUS_HINTS: Record<string, string> = { open: "todo.status.open-hint", doing: "todo.status.doing-hint", waiting: "todo.status.waiting-hint", done: "todo.status.done-hint", cancelled: "todo.status.cancelled-hint" };
const RELATIONS: Record<string, string> = { blocked_by: "todo.relation.blocked-by", blocks: "todo.relation.blocks", related: "todo.relation.related" };

const statusItem = (value: string) =>
  `<button class="mw-menu__item mw-menu__item--described" type="button" role="menuitemradio" aria-checked="false" tabindex="${value === "open" ? 0 : -1}" data-todo-status="${value}"><span class="todo-menu-ring" data-mw-state="${STATUS_RINGS[value]}" aria-hidden="true"></span><span data-slot="menu-item-label"><span>${uiText(STATUSES[value]!)}</span></span><span class="todo-menu-tick" aria-hidden="true">${icon("check")}</span><small class="mw-menu__desc">${uiText(STATUS_HINTS[value]!)}</small></button>`;
const prop = (name: string, glyph: Parameters<typeof icon>[0], label: string) =>
  `<button class="todo-prop" type="button" data-todo-pop-open="${name}" aria-expanded="false">${icon(glyph)}<span class="todo-prop-name">${uiText(label)}</span><span class="todo-prop-value" data-todo-prop-value="${name}"></span>${icon("chevron-down")}</button>`;

const stepButton = (by: number, label: string) => renderButton({
  label, variant: "ghost", iconOnly: true, icon: by < 0 ? "chevron-up" : "chevron-down", attrs: { "data-todo-step": String(by), title: label },
});

const listPaneHtml = () => `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree todo-list" data-todo="directory">
      ${renderPageHead({ title: uiText.text("todo.directory.name"), search: { label: uiText.text("todo.chrome.search"), attrs: { "data-todo-search": "" } }, actions: renderButton({ label: uiText.text("todo.list.multi"), variant: "ghost", attrs: { "data-todo-multi": "", "aria-pressed": "false" } })
          + renderButton({ label: uiText.text("todo.list.new"), icon: "plus", iconOnly: true, variant: "ghost", attrs: { "data-todo-new": "", "aria-expanded": "false", "aria-controls": "todo-quick", title: uiText.text("todo.list.new") } }),
        more: { id: "todo-page-more", help: true, items: renderMenuItem({ label: uiText.text("todo.list.archived"), iconName: "archive", attrs: { "data-todo-view": "archived" } }) },
        views: `<nav class="mw-toggle-group todo-views" data-slot="toggle-group" aria-label="${uiText("todo.chrome.views-label")}">
          ${LIST_VIEWS.map((view, index) => `<button class="mw-toggle${index === 0 ? " is-current" : ""}" type="button" data-todo-view="${view}" aria-pressed="${index === 0}" data-todo-view-label="${uiText(VIEW_KEYS[view]!)}">${uiText(VIEW_KEYS[view]!)}</button>`).join("")}
          <button class="mw-toggle todo-archive-toggle" type="button" data-todo-view="archived" data-todo-view-label="${uiText("todo.list.archived")}" aria-pressed="false" hidden>${uiText("todo.list.archived")}</button>
          <button class="mw-toggle todo-review-toggle" type="button" data-todo-view="review" data-todo-view-label="${escapeHtml(uiText.text("todo.view.review"))}" aria-pressed="false" hidden>${uiText("todo.view.review")}</button>
        </nav>` })}
      <form id="todo-quick" class="todo-quick" data-todo-quick autocomplete="off" hidden>
        <input class="mw-input todo-quick-input" data-todo-quick-input aria-label="${uiText("todo.quick.label")}" placeholder="${uiText("todo.quick.placeholder")}">
        <div class="todo-quick-meta">
          <div class="todo-quick-parts" data-todo-quick-parts aria-live="polite"></div>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-context-new="todo" data-todo-quick-draft data-craft-tip aria-haspopup="dialog" aria-label="${uiText("todo.quick.draft")}">${icon("sparkles")}</button>
          <button class="mw-btn mw-btn--primary" type="submit" data-todo-quick-submit disabled>${icon("plus")}<span>${uiText("todo.quick.add")}</span></button>
        </div>
      </form>
      <section class="todo-reminders" data-todo-reminders aria-label="${uiText("todo.reminder.due-title")}" hidden><h2 data-todo-reminders-title></h2><div data-todo-reminder-rows></div></section>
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
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-pick-page>${uiText("todo.list.select-page")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="done">${icon("check")}<span>${uiText("todo.action.complete")}</span></button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="shift">${uiText("todo.batch.shift")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="today">${uiText("todo.batch.today")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="unplan">${uiText("todo.batch.unplan")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="archive" hidden>${uiText("todo.action.archive")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-todo-batch-action="clear">${uiText("todo.batch.clear")}</button>
        </div>
      </div>
    </div>`;

const detailPaneHtml = () => `
    <div class="plugin-stage-workspace todo-detail" data-todo-stage-workspace hidden>
      <div class="todo-bar todo-column">
        <div class="todo-nav">
          <button class="mw-btn mw-btn--ghost mw-btn--sm todo-back" type="button" data-todo-back aria-label="${uiText("todo.detail.back")}">${icon("chevron-left")}<span>${uiText("todo.list.label")}</span></button>
          <div class="todo-pager" data-todo-pager role="group" aria-label="${uiText("todo.detail.switch")}" hidden>
            ${stepButton(-1, uiText.text("todo.detail.previous"))}
            <span class="mw-num" data-todo-position></span>
            ${stepButton(1, uiText.text("todo.detail.next"))}
          </div>
        </div>
        <h1 class="mw-sr-only" tabindex="-1" data-todo-editor-heading>${uiText("todo.page.title")}</h1>
        <div class="todo-acts">
          <button class="mw-btn mw-btn--secondary todo-delegate" type="button" data-todo-delegate>${icon("sparkles")}<span>${uiText("todo.detail.delegate")}</span></button>
          <button class="mw-btn mw-btn--primary" type="button" data-todo-complete data-todo-status="done">${icon("check")}<span>${uiText("todo.action.complete")}</span></button>
          <button class="mw-btn mw-btn--secondary" type="button" data-todo-reopen data-todo-status="open" hidden>${icon("undo")}<span>${uiText("todo.action.reopen")}</span></button>
          <button class="mw-btn mw-btn--secondary" type="button" data-todo-archive data-todo-archive-here hidden>${icon("archive")}<span>${uiText("todo.action.archive")}</span></button>
          <details class="plugin-stage-more todo-more">
            <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("todo.detail.more-actions")}" title="${uiText("todo.detail.more-actions")}">${icon("more")}</summary>
            <div class="mw-menu todo-more-menu" role="menu" aria-label="${uiText("todo.detail.more-actions")}">
              <div class="mw-menu__group">
                ${renderMenuItem({ label: uiText.text("todo.detail.delegate"), iconName: "sparkles", attrs: { "data-todo-delegate": "" } })}
                ${renderMenuItem({ label: uiText.text("todo.rail.dates"), iconName: "calendar", attrs: { "data-todo-dates": "", "aria-expanded": "false", "aria-controls": "todo-dates" } })}
                <button type="button" role="menuitem" class="mw-menu__item" data-todo-flag>${icon("flag")}<span data-slot="menu-item-label"></span></button>
                ${renderMenuItem({ label: uiText.text("todo.section.history"), iconName: "clock", attrs: { "data-todo-show-history": "" } })}
              </div>
              <div class="mw-menu__group">
                <button class="mw-menu__item mw-menu__item--described" type="button" role="menuitem" tabindex="0" data-todo-archive data-todo-archive-menu>${icon("archive")}<span data-slot="menu-item-label">${uiText("todo.action.archive")}</span><small class="mw-menu__desc" data-todo-archive-hint></small></button>
                <button class="mw-menu__item mw-menu__item--described" type="button" role="menuitem" tabindex="-1" data-todo-reload>${icon("refresh")}<span data-slot="menu-item-label"><span>${uiText("todo.action.reload")}</span></span><small class="mw-menu__desc">${uiText("todo.action.reload-hint")}</small></button>
              </div>
              <div class="mw-menu__group"><button class="mw-menu__item mw-menu__item--danger" type="button" role="menuitem" tabindex="-1" data-todo-delete>${icon("trash")}<span data-slot="menu-item-label">${uiText("todo.action.delete")}</span></button></div>
            </div>
          </details>
        </div>
      </div>
      <div class="todo-scroll" data-todo-scroll>
        <div class="todo-editor todo-column" data-todo-editor>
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
              <span class="todo-facts" data-todo-facts></span>
              <div class="todo-timing">
                <button class="todo-prop" type="button" data-todo-pop-open="due" aria-expanded="false">${icon("calendar")}<span data-todo-due></span></button>
                <button class="todo-prop" type="button" data-todo-pop-open="remind" aria-expanded="false">${icon("bell")}<span data-todo-remind></span></button>
              </div>
              <button class="todo-prop" type="button" data-todo-repeat-label hidden>${icon("refresh")}<span></span></button>
              <button class="todo-prop" type="button" data-todo-important-flag aria-label="${uiText("todo.detail.unflag")}" hidden>${icon("flag")}${uiText("todo.field.important")}</button>
              <span class="todo-save" data-todo-save-status role="status"></span>
            </div>
            <section class="todo-dates" id="todo-dates" aria-label="${uiText("todo.rail.dates")}" hidden>
              ${prop("due", "calendar", "todo.prop.due")}${prop("planned", "target", "todo.prop.planned")}${prop("remind", "bell", "todo.prop.remind")}
              <button class="todo-prop" type="button" data-todo-repeat-here>${icon("refresh")}<span class="todo-prop-name">${uiText("todo.field.repeat")}</span><span class="todo-prop-value" data-todo-repeat-value></span>${icon("chevron-right")}</button>
              <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-todo-dates-close>${uiText("common.control.close")}</button>
            </section>
          </header>
          <div class="todo-main">
            <section class="todo-now" data-kind="hold" data-todo-waiting aria-label="${uiText("todo.status.waiting")}" hidden>
              <div class="todo-now-head">
                <div class="todo-wait-copy"><strong data-todo-wait-title></strong><div data-todo-wait-time></div></div>
                <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-todo-edit-wait aria-controls="todo-wait-edit" aria-expanded="false"></button>
                <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-todo-draft-wait>${icon("mail")}<span>${uiText("todo.wait.draft")}</span></button>
              </div>
              <div class="todo-wait" id="todo-wait-edit" hidden>
                <small>${uiText("todo.wait.hint")}</small>
                <input class="mw-input" data-todo-field="waiting.who" aria-label="${uiText("todo.field.waiting-who")}" placeholder="${uiText("todo.wait.who-placeholder")}">
                <input class="mw-input" data-todo-field="waiting.what" aria-label="${uiText("todo.field.waiting-what")}" placeholder="${uiText("todo.wait.what-placeholder")}">
                <input class="mw-input" type="email" data-todo-field="waiting.address" spellcheck="false" autocomplete="off" aria-label="${uiText("todo.field.address")}" placeholder="${uiText("todo.wait.address-placeholder")}">
                <span class="todo-wait-days"><button class="mw-btn mw-btn--ghost" type="button" data-todo-pop-open="since" aria-expanded="false">${icon("clock")}<span data-todo-since-label></span></button>
                <button class="mw-btn mw-btn--ghost" type="button" data-todo-pop-open="follow" aria-expanded="false">${icon("calendar")}<span data-todo-follow-label></span></button></span>
              </div>
            </section>
            <section class="todo-works" data-todo-works-section aria-label="${uiText("todo.link.work")}" hidden><div data-todo-works></div></section>
            <textarea class="todo-notes" data-fit data-todo-field="notes" rows="2" aria-label="${uiText("todo.field.notes")}" placeholder="${uiText("todo.field.notes-placeholder")}"></textarea>
            <div class="todo-other todo-notes-marks" data-todo-notes-marks></div>
            <section class="todo-section">
              <h2><span class="todo-related-title">${uiText("todo.link.title")}</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-todo-pop-open="link" aria-expanded="false">${icon("plus")}<span>${uiText("todo.link.add")}</span></button></h2>
              <div class="todo-sources" data-todo-sources></div><div data-todo-links></div>
            </section>
          </div>
          <details class="todo-hist" data-todo-history-fold>
            <summary>${icon("chevron-right")}${uiText("todo.section.history")}<span data-todo-history-count></span><span class="mw-sr-only" data-todo-history-summary></span></summary>
            <ol class="todo-history" data-todo-history></ol>
            <button class="mw-btn mw-btn--ghost" type="button" data-todo-history-more hidden>${uiText("todo.action.load-more")}</button>
          </details>
          <div class="todo-seen" aria-label="${uiText("todo.field.placement")}" data-placement-slot data-placement-saved="off"></div>
          <input type="checkbox" data-todo-field="important" hidden>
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
    const active = state.picking || state.picked.size > 0;
    const multi = page.$("[data-todo-multi]");
    multi.setAttribute("aria-pressed", String(active));
    multi.textContent = uiText.text(active ? "todo.list.cancel-multi" : "todo.list.multi");
    el.batchBar.hidden = !active;
    el.batchBar.querySelectorAll<HTMLButtonElement>("[data-todo-batch-action]").forEach(button => {
      button.disabled = !state.picked.size && button.dataset.todoBatchAction !== "clear";
    });
    page.$("[data-todo-batch-count]").textContent = uiText.text("todo.batch.selected", { count: state.picked.size });
    page.$('[data-todo-batch-action="archive"]').hidden = state.view !== "closed";
    el.bench.setAttribute("data-todo-picking", active ? "true" : "false");
  };
  page.runBatch = async (change, doneText) => {
    const ids = [...state.picked];
    const payload = await page.request<{ changed_count: number; batch_id: string | null }>("POST", "/batch", { ids, change });
    state.picking = false;
    state.picked.clear();
    await page.load();
    if (state.selected && ids.includes(state.selected.id)) await page.openDetail(state.selected.id, true);
    if (payload.batch_id) page.showNote(doneText(payload.changed_count), { undo: { batch_id: payload.batch_id } });
    else page.showNote(uiText.text("todo.note.batch-unchanged"));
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
  installReader(page);
  installQuick(page);
  listen(page);
  page.publishContext();
  const load = () => void page.load().catch(error => {
    page.el.loading.hidden = true;
    page.showFailure(error, uiText.text("todo.error.not-open"), { retry: () => { page.showNote(""); load(); } });
  });
  load();
}

import { documentExtensions } from "@molis-ai/molis-work-contracts/services/material-formats";
import { escapeHtml, icon, mountPluginStage, renderButton, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGES_COMMENT_ICON } from "../ui.js";
import { TEMPLATE_CARDS } from "../template-cards.js";

const uiText = globalThis.t;

export function renderPagesComments(): string {
  return `<section class="pages-comments" data-pages-comments aria-label="${uiText("pages.comments.label")}">
    <div class="pages-comment-context">
      <header>
        <div class="pages-comment-document">${icon("note")}<h2 data-comment-title>${uiText("pages.comments.pick-doc")}</h2></div>
        <div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("pages.directory.view-comments")}">
          <button type="button" data-comment-mode="comments" aria-pressed="true" aria-controls="pages-discussion">${uiText("pages.comments.comments")}</button>
          <button type="button" data-comment-mode="notes" aria-pressed="false" aria-controls="pages-notes">${uiText("pages.comments.notes")}</button>
        </div>
      </header>
      <div id="pages-discussion" data-comment-discussion>
        <div data-comment-start hidden>
          <div class="pages-comment-empty">
            ${icon(PAGES_COMMENT_ICON)}<strong>${uiText("pages.comments.empty")}</strong>
            <p>${uiText("pages.comments.hint")}</p>
          </div>
          <details data-comment-picker hidden>
            <summary>${uiText("pages.comments.threads")} <span class="mw-num" data-comment-count></span>${icon("chevron-down")}</summary>
            <nav data-comment-threads aria-label="${uiText("pages.comments.threads")}"></nav>
          </details>
          ${renderButton({ label: uiText.text("pages.comments.new-whole"), variant: "link", icon: "plus", attrs: { "data-comment-new": "" } })}
        </div>
        <figure data-comment-anchor hidden>
          <blockquote data-comment-quote></blockquote>
          <figcaption><span data-comment-detached hidden>${uiText("pages.comments.detached")}</span>
            ${renderButton({ label: uiText.text("pages.comments.locate"), variant: "link", icon: "target", attrs: { "data-comment-locate": "", hidden: true } })}
          </figcaption>
        </figure>
        <div class="pages-comment-messages" data-comment-messages aria-live="polite"></div>
        <p data-comment-run role="status"></p>
      </div>
      <div id="pages-notes" data-comment-notes hidden></div>
      <p data-comment-scope hidden>${uiText("pages.comments.scope-note")}</p>
      <label data-comment-unsaved hidden><input type="checkbox" form="pages-reply" data-comment-include-draft>${uiText("pages.comments.include-draft")}</label>
    </div>
    <div class="pages-comment-failure" hidden data-comment-failure>
      <div data-comment-error role="alert"></div>
      <button type="button" class="mw-btn mw-btn--link" data-comment-reload hidden>${uiText("pages.comments.reload")}</button>
    </div>
    <form id="pages-reply" data-comment-form hidden>
      <div class="pages-comment-composer">
        <div data-comment-replying hidden><strong>${uiText("pages.comments.reply")}</strong><span data-comment-preview></span>
          ${renderButton({ label: uiText.text("pages.comments.reply-cancel"), icon: "x", iconOnly: true, variant: "ghost",
            attrs: { "data-comment-reply": "", title: uiText.text("pages.comments.reply-cancel") } })}
        </div>
        <textarea data-plain-field data-fit data-comment-draft rows="2" aria-label="${uiText("pages.comments.write")}" placeholder="${uiText("pages.comments.write-placeholder")}"></textarea>
        <footer>
          <button class="mw-btn mw-btn--link" type="button" data-comment-ai aria-pressed="false">@${uiText("pages.comments.assistant")}</button>
          <span data-comment-shortcut>${uiText("pages.comments.send-hint")}</span>
          <button class="mw-btn mw-btn--primary mw-btn--icon-only" type="submit" data-comment-send disabled
            aria-keyshortcuts="Meta+Enter Control+Enter" aria-label="${uiText("pages.comments.send")}">${icon("send")}</button>
        </footer>
      </div>
    </form>
  </section>`;
}

function renderVersionDiffDialog(): string {
  return `<dialog class="mw-dialog mw-dialog--form pages-version-diff" data-pages-version-diff aria-labelledby="pages-version-diff-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2 id="pages-version-diff-title">${uiText("pages.version.compare")}</h2></header>
        <div class="mw-form__body">
          <div class="pages-version-pickers">
            <label>${uiText("pages.version.before")} <select class="mw-select" data-pages-version-before></select></label>
            <label>${uiText("pages.version.after")} <select class="mw-select" data-pages-version-after></select></label>
          </div>
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-version-more hidden>${uiText("pages.version.more")}</button>
          <p data-pages-version-status role="status"></p>
          <div data-pages-version-result></div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="submit">${uiText("pages.version.close")}</button>
        </footer>
      </form>
    </dialog>`;
}

export function mountPagesWorkbench(root: HTMLElement): void {
  const templates = Object.entries(TEMPLATE_CARDS).map(([id, item]) =>
    `<button class="mw-btn mw-btn--ghost pages-template-item" type="button" data-pages-template="${escapeHtml(id)}">
      <span class="pages-template-mark">${icon(item.icon)}</span>
      <span><strong>${globalThis.say(item.title)}</strong><em>${globalThis.say(item.summary)}</em></span>
    </button>`
  ).join("");
  mountPluginStage(root, {
    label: "Pages",
    dataset: "pages",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-pages="directory">
      <header class="plugin-stage-chrome pages-stage-chrome">
        <div class="pages-create">
          <button class="mw-btn mw-btn--ghost tree-create" type="button" data-pages-new data-craft-tip aria-label="${uiText("pages.action.new-doc")}">${icon("plus")}<span>${uiText("pages.action.new-doc")}</span></button>
          <button class="mw-btn mw-btn--ghost pages-create-more" type="button" data-pages-create-more data-craft-tip aria-expanded="false" aria-haspopup="true" aria-label="${uiText("pages.action.more-new")}">${icon("chevron-down")}</button>
          <div class="mw-menu pages-create-menu" data-pages-create-menu hidden>
            <button class="mw-menu__item" type="button" data-pages-templates>${icon("library")}${uiText("pages.action.from-template")}</button>
            <button class="mw-menu__item" type="button" data-pages-team-control data-pages-join hidden>${icon("link")}${uiText("pages.realtime.join")}</button>
            <button class="mw-menu__item" type="button" data-pages-new-folder>${icon("folder")}${uiText("pages.folder.new")}</button>
          </div>
        </div>
        <button class="mw-btn mw-btn--ghost pages-import-trigger" type="button" data-pages-import data-craft-tip aria-label="${uiText("pages.import.open")}">${icon("upload")}<span>${uiText("pages.import.open")}</span></button>
      </header>
      <label class="pages-search mw-input-group">
        ${icon("search")}
        <input class="mw-input" data-pages-search type="search" autocomplete="off" placeholder="${uiText("pages.list.search")}" aria-label="${uiText("pages.list.search")}">
      </label>
      <div class="mw-empty" data-pages-empty hidden>
        <span class="mw-empty__mark">${icon("note")}</span>
        <strong>${uiText("pages.list.empty")}</strong>
        <p>${uiText("pages.list.empty-hint")}</p>
        <p data-placement-target></p>
        <div class="mw-empty__actions">
          <button class="mw-btn mw-btn--secondary" type="button" data-pages-templates>${icon("library")}<span>${uiText("pages.action.from-template")}</span></button>
          <button class="mw-btn mw-btn--secondary" type="button" data-pages-import>${icon("upload")}<span>${uiText("pages.import.existing")}</span></button>
        </div>
      </div>
      <p class="pages-placement-line" data-placement-target></p>
      <p class="pages-search-empty" data-pages-search-empty hidden>${uiText("pages.list.no-match")}</p>
      <div data-pages-rows role="treegrid" aria-multiselectable="true" aria-label="${uiText("pages.doc.name")}"></div>
      <p class="pages-note is-error" data-pages-list-note role="alert" hidden></p>
      ${renderSelectionBar({ count: "", label: uiText.text("pages.list.picked-label"), clearLabel: uiText.text("pages.list.clear"), hidden: true, attrs: { "data-pages-selection": "" },
        actions: [
          renderButton({ label: uiText.text("pages.folder.move"), icon: "folder", variant: "ghost", size: "sm", attrs: { "data-pages-move-picked": "", "aria-haspopup": "true", "aria-expanded": "false" } }),
          renderButton({ label: uiText.text("pages.star.add"), icon: "star", variant: "ghost", size: "sm", attrs: { "data-pages-star-picked": "" } }),
          renderButton({ label: uiText.text("pages.action.delete"), icon: "trash", variant: "ghost", size: "sm", attrs: { "data-pages-delete-picked": "" } }),
        ].join("") })}
    </div>
    <div class="plugin-stage-workspace" data-pages-stage-workspace data-floating-stage hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-pages-back data-craft-tip aria-label="${uiText("pages.doc.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-pages-editor-title>${uiText("pages.doc.name")}</h1>
          <span data-pages-editor-status role="status" aria-live="polite"></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <div class="pages-editor-tools">
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-promote data-pages-artifact-bar data-craft-tip="${uiText("pages.version.save-hint")}">${uiText("pages.version.save")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-compare-versions hidden data-craft-tip aria-label="${uiText("pages.version.compare")}">${icon("git-compare")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-comments-open data-craft-tip aria-label="${uiText("pages.comments.label")}">${icon(PAGES_COMMENT_ICON)}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-star-editor data-craft-tip aria-label="${uiText("pages.star.add")}">${icon("star")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-more data-craft-tip aria-expanded="false" aria-haspopup="true" aria-label="${uiText("pages.action.more")}">${icon("more")}</button>
          <div class="mw-menu pages-more-menu" data-pages-more-menu hidden>
            <label class="pages-more-field" data-pages-team-control hidden>${uiText("pages.realtime.id")}
              <input class="mw-input" data-pages-share-id readonly>
            </label>
            <label class="pages-more-field">${uiText("pages.goal.attach")}
              <select class="mw-select pages-folder-select" data-pages-goal aria-label="${uiText("pages.goal.attach")}"></select>
            </label>
            <hr>
            <button class="mw-menu__item" type="button" data-pages-extract>${icon("sparkles")}${uiText("pages.action.extract")}</button>
            <button class="mw-menu__item" type="button" data-pages-promote>${icon("upload")}${uiText("pages.version.save")}</button>
            <hr>
            <button class="mw-menu__item" type="button" data-pages-export="md">${icon("download")}${uiText("pages.export.markdown")}</button>
            <button class="mw-menu__item" type="button" data-pages-export="html">${icon("download")}${uiText("pages.export.html")}</button>
            <button class="mw-menu__item" type="button" data-pages-print>${icon("download")}${uiText("pages.export.print")}</button>
            <hr>
            <button class="mw-menu__item mw-menu__item--danger" type="button" data-pages-delete data-stage-danger>${icon("trash")}${uiText("pages.action.delete")}</button>
          </div>
        </div>
      </div>
      <div class="pages-workspace" data-pages-pane="editor" data-draft-kept>
        <input class="pages-title" data-pages-title data-plain-field data-draft-kept autocomplete="off" placeholder="${uiText("pages.doc.untitled")}">
        <div class="pages-editor-host" data-pages-editor data-draft-kept></div>
      </div>
      <p class="pages-note" data-pages-note role="status" hidden></p>
    </div>
    ${renderVersionDiffDialog()}
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-confirm>
      <form class="mw-form" method="dialog">
        <div class="mw-form__body"><p data-confirm-text></p><div class="mw-field__error" role="alert" hidden></div></div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel" autofocus>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("pages.action.delete")}</button>
        </div>
      </form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-name aria-labelledby="pages-name-label">
      <form class="mw-form" method="dialog">
        <div class="mw-form__body">
          <p id="pages-name-label" data-name-label></p>
          <input class="mw-input" data-name-input autocomplete="off" aria-labelledby="pages-name-label">
          <div class="mw-field__error" data-name-error role="alert" hidden></div>
        </div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="button" data-name-cancel>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" value="ok" data-name-ok>${uiText("pages.action.ok")}</button>
        </div>
      </form>
    </dialog>
    <div class="mw-menu pages-move-menu" data-pages-move-menu hidden role="menu"></div>
    <dialog class="mw-dialog mw-dialog--form pages-import-dialog" data-pages-import-dialog aria-labelledby="pages-import-title">
      <div class="mw-form pages-import-content">
        <header class="mw-form__header"><div><h2 id="pages-import-title">${uiText("pages.import.title")}</h2><p>${uiText("pages.import.lead")}</p></div></header>
        <div class="mw-form__body pages-import-fields">
          <label class="pages-import-field">${uiText("pages.import.from")}
            <select class="mw-select" data-pages-import-source>
              <option value="notion">Notion</option>
              <option value="feishu">${uiText("pages.import.feishu")}</option>
              <option value="other">${uiText("pages.import.other")}</option>
            </select>
          </label>
          <p class="pages-import-help" data-pages-import-help></p>
          <label class="pages-import-drop" data-pages-import-drop>
            ${icon("upload")}<strong>${uiText("pages.import.choose")}</strong>
            <span>ZIP · DOCX · Markdown · HTML · TXT · CSV</span>
            <small>${uiText("pages.import.limits")}</small>
            <input type="file" data-pages-import-files multiple accept="${documentExtensions.join(",")}" aria-label="${uiText("pages.import.files-label")}">
          </label>
          <p class="pages-import-limit">${uiText("pages.import.not-imported")}</p>
          <p class="pages-import-status" data-pages-import-status role="status" aria-live="polite"></p>
          <div data-pages-import-preview hidden>
            <div class="pages-import-options">
              <label class="mw-check-row"><input type="checkbox" data-pages-import-all checked> ${uiText("pages.import.all")}</label>
              <label class="pages-import-field">${uiText("pages.import.to")}<select class="mw-select" data-pages-import-folder aria-label="${uiText("pages.import.to")}"></select></label>
            </div>
            <ul class="pages-import-warnings" data-pages-import-warnings></ul>
            <div class="pages-import-documents" data-pages-import-documents></div>
          </div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-import-close>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-import-submit disabled>${uiText("pages.import.submit")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-import-open hidden>${uiText("pages.import.open-doc")}</button>
        </footer>
      </div>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form pages-template-dialog" data-pages-template-dialog>
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2>${uiText("pages.action.from-template")}</h2></header>
        <div class="mw-form__body pages-template-list" data-pages-template-list>${templates}</div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("pages.action.cancel")}</button>
        </div>
      </form>
    </dialog>
  ` });
}

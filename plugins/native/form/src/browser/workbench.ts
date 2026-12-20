import { icon, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

export function mountFormWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: "Forms",
    dataset: "form",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-form="directory">
      <header class="plugin-stage-chrome form-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-form-new>${icon("plus")}<span>${uiText("form.action.new")}</span></button>
      </header>
      <div class="mw-empty" data-form-empty hidden>
        <span class="mw-empty__mark">${icon("clipboard")}</span>
        <strong>${uiText("form.empty.title")}</strong>
        <p>${uiText("form.empty.hint")}</p>
        <p data-placement-target></p>
        <button class="mw-btn mw-btn--primary" type="button" data-form-new>${icon("plus")}<span>${uiText("form.action.new")}</span></button>
      </div>
      <p class="form-placement-line" data-placement-target></p>
      <div data-form-rows></div>
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-form-more hidden>${uiText("form.list.more")}</button>
    </div>
    <div class="plugin-stage-workspace" data-form-stage-workspace hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-form-back aria-label="${uiText("form.editor.back")}" title="${uiText("form.editor.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-form-editor-title>${uiText("form.page.title")}</h1>
          <span class="form-collect-state" data-form-collect-state hidden></span>
          <span data-form-editor-status role="status" aria-live="polite"></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <div class="mw-toggle-group form-tabs mw-stage-tabs" data-slot="toggle-group" role="tablist" aria-label="${uiText("form.tab.label")}">
          <button class="mw-toggle is-current" type="button" role="tab" aria-selected="true" data-form-tab="editor">${uiText("form.tab.edit")}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-form-tab="preview" title="${uiText("form.try.hint")}">${uiText("form.try.label")}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-form-tab="results">${uiText("form.tab.result")}</button>
        </div>
        <button class="mw-btn mw-btn--primary" type="button" data-form-publish title="${uiText("form.collect.hint")}">${uiText("form.collect.start")}</button>
        <button class="mw-btn mw-btn--primary" type="button" data-form-fill hidden title="${uiText("form.fill.open-hint")}">${uiText("form.fill.open")}</button>
        <details class="plugin-stage-more">
          <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("form.more.aria")}" title="${uiText("form.more.aria")}">${icon("more")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-form-export-fill>${uiText("form.export.fill-file")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-form-artifact="" data-form-artifact-bar title="${uiText("form.fixed.hint")}">${uiText("form.fixed.save")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-form-reload>${uiText("form.action.reload")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-form-close hidden>${uiText("form.collect.stop")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-form-delete data-stage-danger>${uiText("form.action.delete")}</button>
          </div>
        </details>
      </div>
      <p class="form-status-note" data-form-note role="status" aria-live="polite" hidden></p>
      <div class="form-workspace" data-form-pane="editor" data-form-kept data-draft-kept>
        <div class="form-identity">
          <input class="mw-input form-title" data-form-title autocomplete="off" aria-label="${uiText("form.field.title")}" placeholder="${uiText("form.untitled")}">
          <textarea class="mw-textarea form-description" rows="1" data-fit data-form-description aria-label="${uiText("form.field.description")}" placeholder="${uiText("form.field.description-placeholder")}"></textarea>
        </div>
        <div data-form-questions></div>
        <div class="form-add-row" data-form-add-row role="group" aria-label="${uiText("form.question.add-type")}">
          <button class="mw-btn mw-btn--secondary" type="button" data-form-add-question>${icon("plus")}<span>${uiText("form.question.add")}</span></button>
          <select class="mw-select" data-form-question-type hidden aria-hidden="true" tabindex="-1">
            <option value="text">${uiText("form.type.text")}</option>
            <option value="singleChoice">${uiText("form.type.single")}</option>
            <option value="multiChoice">${uiText("form.type.multi")}</option>
            <option value="dropdown">${uiText("form.type.dropdown")}</option>
            <option value="rating">${uiText("form.type.rating")}</option>
            <option value="date">${uiText("form.type.date")}</option>
          </select>
          <button class="form-add-type" type="button" data-form-add-question="text">${uiText("form.type.text")}</button>
          <button class="form-add-type" type="button" data-form-add-question="singleChoice">${uiText("form.type.single")}</button>
          <button class="form-add-type" type="button" data-form-add-question="multiChoice">${uiText("form.type.multi")}</button>
          <button class="form-add-type" type="button" data-form-add-question="dropdown">${uiText("form.type.dropdown")}</button>
          <button class="form-add-type" type="button" data-form-add-question="rating">${uiText("form.type.rating")}</button>
          <button class="form-add-type" type="button" data-form-add-question="date">${uiText("form.type.date")}</button>
        </div>
        <section class="form-assist">
          <div class="form-prompt">
            <label class="form-field">${uiText("form.ai.prompt-label")}<textarea class="mw-textarea" rows="1" data-fit data-form-ai-prompt autocomplete="off" placeholder="${uiText("form.ai.prompt-placeholder")}"></textarea></label>
            <button class="mw-btn mw-btn--secondary" type="button" data-form-generate>${uiText("form.ai.add-this")}</button>
            <button class="mw-btn mw-btn--secondary" type="button" data-form-generate-ai disabled>${icon("sparkles")}<span>${uiText("form.ai.draft")}</span></button>
          </div>
          <div class="form-draft-ask" data-form-draft-ask hidden></div>
          <p class="form-assist-reason" data-form-ai-reason></p>
        </section>
      </div>
      <form class="form-workspace" data-form-pane="preview" hidden>
        <div data-form-preview></div>
        <div class="form-actions">
          <button class="mw-btn mw-btn--primary" type="submit" data-form-submit>${uiText("form.fill.submit")}</button>
        </div>
      </form>
      <div class="form-workspace" data-form-pane="results" hidden>
        <div class="form-results-head">
          <p data-form-result-summary></p>
          <div class="form-results-actions">
            <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-form-import>${uiText("form.import.action")}</button>
            <input type="file" data-form-import-files accept=".json,application/json" multiple hidden>
            <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-form-export-csv hidden>${uiText("form.export.csv-button")}</button>
            <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-form-to-dataset title="${uiText("form.dataset.hint")}" hidden>${uiText("form.dataset.save")}</button>
          </div>
        </div>
        <p class="form-results-empty" data-form-result-empty hidden>${uiText("form.result.empty-hint")}</p>
        <div class="form-result-stats" data-form-result-stats></div>
        <details class="form-result-details" data-form-result-each open hidden>
          <summary>${icon("chevron-down")}<span>${uiText("form.result.each")}</span></summary>
          <div data-form-result-list></div>
          <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-form-results-more hidden>${uiText("form.list.more")}</button>
        </details>
      </div>
    </div>
    <dialog class="mw-dialog creative-confirm" data-form-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("form.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("form.action.delete")}</button>
        </div>
      </form>
    </dialog>
  ` });
}

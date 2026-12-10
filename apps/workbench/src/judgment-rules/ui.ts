import { t as uiText, icon, renderAlert } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface FunctionsUiPrimitives {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
}

interface FunctionsUiModel {
  readonly functions?: readonly unknown[];
  readonly primitives: FunctionsUiPrimitives;
}

export function renderFunctionsWorkbench(_model: FunctionsUiModel): string {
  return `<section class="functions-system-editor plugin-stage-shell" data-functions="workbench" data-expanded="false">
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-functions="directory">
      <header class="plugin-stage-chrome functions-stage-chrome">
        <h1>${uiText("workbench.ui.judgment-rules")}</h1>
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-functions-new>${icon("plus")}<span>${uiText("workbench.ui.new-judgment")}</span></button>
      </header>
      <p class="functions-note" data-functions-list-note role="status" hidden></p>
      <div class="functions-undo" data-functions-undo role="status"></div>
      <div class="mw-empty" data-functions-empty>
        <span class="mw-empty__mark">${icon("zap")}</span>
        <strong>${uiText("workbench.ui.no-judgments-yet")}</strong>
        <p>${uiText("workbench.ui.turn-recurring-decisions-into-rules-test-them-then") }</p>
      </div>
      <div data-functions-rows></div>
    </div>
    <div class="plugin-stage-workspace" data-functions-stage-workspace hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-functions-back aria-label="${uiText("workbench.ui.back")}" title="${uiText("workbench.ui.back")}">${icon("chevron-right")}</button>
        <h1 data-functions-editor-title>${uiText("workbench.ui.evaluation")}</h1>
        <button class="mw-btn mw-btn--secondary" type="button" data-functions-copy hidden>${uiText("workbench.ui.save-own-copy")}</button>
        <button class="mw-btn mw-btn--ghost" type="button" data-functions-delete data-stage-danger hidden>${uiText("workbench.ui.delete-rule")}</button>
      </div>
      <form class="functions-editor" data-functions-editor>
        <nav class="functions-steps" aria-label="${uiText("workbench.ui.function-setup-steps")}">
          <button type="button" data-functions-step="look" aria-current="step"><span class="functions-step-number">1</span><span class="functions-step-label">${uiText("workbench.ui.choose-use")}</span></button>
          <button type="button" data-functions-step="fn"><span class="functions-step-number">2</span><span class="functions-step-label">${uiText("workbench.ui.judgment-rule")}</span></button>
          <button type="button" data-functions-step="use"><span class="functions-step-number">3</span><span class="functions-step-label">${uiText("workbench.ui.try-and-use")}</span></button>
        </nav>
        <div class="functions-columns" data-functions-columns>
          <section class="functions-col" data-functions-col="look" aria-label="${uiText("workbench.ui.choose-use")}">
            <header class="functions-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.what-should-ai-help-decide")}</h2><p data-functions-kind-description></p></header>
            <label class="functions-field functions-name">${uiText("workbench.ui.name")}<input class="mw-input" data-functions-name autocomplete="off" placeholder="${uiText("workbench.ui.example-find-messages-worth-following-up")}"></label>
            <fieldset class="functions-fieldset" data-functions-destinations>
              <legend>${uiText("workbench.ui.where-use-result")}</legend>
              <p class="functions-hint">${uiText("workbench.ui.choose-where-use-result-then-write-rules-can")}</p>
              <div class="functions-dest-list">
                <button class="functions-dest" type="button" data-functions-destination="" data-kind="none"><strong>${uiText("workbench.ui.standalone")}</strong><small>${uiText("workbench.ui.write-test-rules-without-connecting-page-yet")}</small></button>
              </div>
              <p class="functions-hint" data-functions-choice-only hidden>${uiText("workbench.ui.ratings-work-standalone-agents-page-actions-require-choice")}</p>
              <p class="functions-context-note" data-functions-destination-hint></p>
            </fieldset>
            <details class="functions-details" data-functions-subject-details><summary>${uiText("workbench.ui.limit-judgment-subjects-optional")}</summary>
              <fieldset class="functions-fieldset" data-functions-sources><legend>${uiText("workbench.ui.judgment-subjects")}</legend>
                <p class="functions-hint">${uiText("workbench.ui.leave-empty-show-all-actions-use-filters-suggestions")}</p>
                <div class="functions-chips" data-functions-subject-list></div>
              </fieldset>
            </details>
          </section>
          <section class="functions-col" data-functions-col="fn" aria-label="${uiText("workbench.ui.judgment-rule")}" hidden>
            <header class="functions-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.tell-ai-how-judge")}</h2><p>${uiText("workbench.ui.explain-how-judge-then-define-possible-results-saves")}</p></header>
            <label class="functions-field">${uiText("workbench.ui.judgment-instructions")}<textarea class="mw-input" data-functions-instructions rows="4" placeholder="${uiText("workbench.ui.example-follow-up-messages-related-project-that-need")}"></textarea></label>
            <section class="functions-criteria" data-functions-criteria-panel>
              <div class="functions-criteria-head" data-functions-criteria-head><strong data-functions-criteria-label>${uiText("workbench.ui.possible-results")}</strong><button class="mw-btn mw-btn--ghost" type="button" data-functions-add-criterion hidden>${uiText("workbench.ui.add")}</button></div>
              <p class="functions-hint" data-functions-criteria-hint></p>
              <div data-functions-criteria></div>
              <details class="functions-details" data-functions-palette-details><summary>${uiText("workbench.ui.add-results-plugin-capabilities")}</summary>
                <p class="functions-hint">${uiText("workbench.ui.choose-actions-judgment-may-return-nothing-runs-here")} ${uiText("workbench.ui.only-declared-plugin-tools-page-actions-listed") }</p>
                <label class="functions-field">${uiText("workbench.ui.search-capabilities")}<input class="mw-input" type="search" data-functions-palette-search placeholder="${uiText("workbench.ui.search-plugins-actions-uses")}"></label>
                <div class="functions-palette" data-functions-palette></div>
              </details>
            </section>
            <section class="functions-map" data-functions-map-panel>
              <div class="functions-criteria-head"><strong data-functions-map-title>${uiText("workbench.ui.map-results-page-actions")}</strong></div>
              <p class="functions-hint" data-functions-map-hint>${uiText("workbench.ui.map-every-result-action-before-activating-page")}</p>
              <div data-functions-map></div>
            </section>
            <details class="functions-details"><summary>${uiText("workbench.ui.advanced-invocation-key")}</summary><label class="functions-field">${uiText("workbench.ui.function-key")}<input class="mw-input" data-functions-key spellcheck="false" autocomplete="off"><small>${uiText("workbench.ui.function-key-hint")}</small></label></details>
          </section>
          <section class="functions-col" data-functions-col="use" aria-label="${uiText("workbench.ui.try-and-use")}" hidden>
            <header class="functions-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.try-judgment-on-example")}</h2><p>${uiText("workbench.ui.tests-return-judgment-without-executing-selected-action-type")}</p></header>
            <section class="functions-try">
              <label class="functions-field">${uiText("workbench.ui.test-input")}<textarea class="mw-input" data-functions-preview-input rows="5" placeholder="${uiText("workbench.ui.paste-message-material-real-scenario-check-judgment")}"></textarea></label>
              <div class="functions-actions"><button class="mw-btn mw-btn--secondary" type="button" data-functions-preview>${uiText("workbench.ui.preview")}</button><button class="mw-btn mw-btn--ghost" type="button" data-functions-save-sample>${uiText("workbench.ui.save-sample")}</button></div>
              <p class="functions-hint" data-functions-trial-hint hidden></p>
              <details class="functions-details"><summary>${uiText("workbench.ui.saved-samples")}</summary><div data-functions-samples></div></details>
              <div class="functions-preview" data-functions-last-preview hidden aria-live="polite"></div>
            </section>
            <section class="functions-release"><h3>${uiText("workbench.ui.where-used")}</h3><div data-functions-release-facts></div><div class="functions-usages" data-functions-usages></div></section>
          </section>
        </div>
        <footer class="functions-editor-footer">
          <div class="functions-feedback"><span class="functions-save-status" data-functions-save-status role="status"></span><p class="functions-note" data-functions-note role="status" hidden></p></div>
          <div class="functions-actions"><button class="mw-btn mw-btn--ghost" type="button" data-functions-prev>${uiText("workbench.ui.previous")}</button><button class="mw-btn mw-btn--primary" type="button" data-functions-next>${uiText("workbench.ui.next-judgment-rules")}</button></div>
        </footer>
      </form>
    </div>
    <template data-functions-undo-alert>${renderAlert({ role: null, rise: true, title: uiText.text("workbench.ui.rule-deleted"), body: " ", actions: [{ size: "sm", label: uiText.text("workbench.ui.undo"), attrs: { "data-functions-undo-act": "" } }] })}</template>
    <dialog class="mw-dialog mw-dialog--form" data-functions-create-dialog aria-labelledby="functions-create-title">
      <form class="mw-form mw-dialog__shell" data-functions-create-form>
        <header class="mw-form__header"><div><h2 id="functions-create-title">${uiText("workbench.ui.new-judgment")}</h2></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-functions-create-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header>
        <div class="mw-form__body functions-create-choices">
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="choice">${uiText("workbench.ui.choose-one-result")}<small>${uiText("workbench.ui.example-follow-up-save-ignore-choice")}</small></button>
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="noul">${uiText("workbench.ui.decide-yes-no")}<small>${uiText("workbench.ui.example-material-sufficient-noul")}</small></button>
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="score">${uiText("workbench.ui.rate-scale")}<small>${uiText("workbench.ui.example-rate-urgency-low-medium-high-score")}</small></button>
        </div>
        <p class="functions-note is-error" data-functions-create-note role="status"></p>
      </form>
    </dialog>
  </section>`;
}

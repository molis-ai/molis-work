import { t as uiText, icon, renderAlert } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { JudgmentRuleSettingsStatus } from "@molis-ai/molis-work-contracts/modules/functions";

export interface FunctionsUiPrimitives {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
}

interface FunctionsUiModel {
  readonly functions?: readonly unknown[];
  readonly primitives: FunctionsUiPrimitives;
}

export interface FunctionsSettingsUiModel {
  readonly settings: JudgmentRuleSettingsStatus;
  readonly primitives: FunctionsUiPrimitives;
  readonly connections?: readonly { connection_id: string; display_name: string; state: string }[];
  readonly selected_connection_id?: string;
  readonly embedded?: boolean;
}

export function renderFunctionsSettings(model: FunctionsSettingsUiModel): string {
  const { primitives: p, settings } = model;
  const configured = settings.has_credential;
  const status = settings.source === "env" ? uiText.text("workbench.settings-ui.typesafe-api-key")
    : configured ? uiText.text("workbench.settings-ui.judgment-service-configured") : uiText.text("workbench.settings-ui.no-account-connection-selected-yet");
  return `<section class="settings-document capabilities-settings-document" data-functions-settings data-settings-panel="functions" aria-labelledby="capabilities-settings-title">
    <header class="${model.embedded ? "capabilities-settings-heading" : "settings-heading"}">
      <div class="settings-heading-title">
        <${model.embedded ? "h3" : "h1"} id="capabilities-settings-title">${uiText("workbench.settings-ui.account-judgment-rules")}</${model.embedded ? "h3" : "h1"}>
      </div>
      <p>${uiText("workbench.settings-ui.preview-runs-type-safe-s-jev")}</p>
    </header>
    <form class="capabilities-settings-form" data-functions-settings-form>
      <label class="settings-field">${uiText("workbench.settings-ui.type-safe-account-connection")}
        <select class="mw-select" data-functions-connection><option value="">${uiText("workbench.settings-ui.choose-connection")}</option>
          ${(model.connections ?? []).filter((connection) => connection.state === "connected").map((connection) => `<option value="${p.escape(connection.connection_id)}"${connection.connection_id === model.selected_connection_id ? " selected" : ""}>${p.escape(connection.display_name)}</option>`).join("")}
        </select>
      </label>${model.embedded ? "" : `<a href="/settings/connections?connector=model-api">${uiText("workbench.settings-ui.manage-type-safe-connections")}</a>`}
      <p class="capabilities-settings-status" data-functions-settings-status data-source="${p.escape(settings.source)}">${status}</p>
      <div class="capabilities-settings-actions">
        <button class="mw-btn mw-btn--primary" type="submit" data-functions-key-save>${uiText("workbench.settings-ui.save-selection")}</button>
        <button class="mw-btn mw-btn--ghost" type="button" data-functions-key-clear ${!model.selected_connection_id ? "hidden" : ""}>${uiText("workbench.settings-ui.clear-selection")}</button>
      </div>
      <p class="capabilities-settings-hint">${uiText("workbench.settings-ui.choose-connected-account-test-run-judgment-rules")}</p>
    </form>
  </section>`;
}

export function renderFunctionsWorkbench(_model: FunctionsUiModel): string {
  return `<section class="capabilities-system-editor plugin-stage-shell" data-functions="workbench" data-expanded="false">
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-functions="directory">
      <header class="plugin-stage-chrome capabilities-stage-chrome">
        <h1>${uiText("workbench.ui.judgment-rules")}</h1>
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-functions-new>${icon("plus")}<span>${uiText("workbench.ui.new-judgment")}</span></button>
      </header>
      <p class="capabilities-note" data-functions-list-note role="status" hidden></p>
      <div class="capabilities-undo" data-functions-undo role="status"></div>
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
      <form class="capabilities-editor" data-functions-editor>
        <nav class="capabilities-steps" aria-label="${uiText("workbench.ui.function-setup-steps")}">
          <button type="button" data-functions-step="look" aria-current="step"><span class="capabilities-step-number">1</span><span class="capabilities-step-label">${uiText("workbench.ui.choose-use")}</span></button>
          <button type="button" data-functions-step="fn"><span class="capabilities-step-number">2</span><span class="capabilities-step-label">${uiText("workbench.ui.judgment-rule")}</span></button>
          <button type="button" data-functions-step="use"><span class="capabilities-step-number">3</span><span class="capabilities-step-label">${uiText("workbench.ui.try-and-use")}</span></button>
        </nav>
        <div class="capabilities-columns" data-functions-columns>
          <section class="capabilities-col" data-functions-col="look" aria-label="${uiText("workbench.ui.choose-use")}">
            <header class="capabilities-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.what-should-ai-help-decide")}</h2><p data-functions-kind-description></p></header>
            <label class="capabilities-field capabilities-name">${uiText("workbench.ui.name")}<input class="mw-input" data-functions-name autocomplete="off" placeholder="${uiText("workbench.ui.example-find-messages-worth-following-up")}"></label>
            <fieldset class="capabilities-fieldset" data-functions-destinations>
              <legend>${uiText("workbench.ui.where-use-result")}</legend>
              <p class="capabilities-hint">${uiText("workbench.ui.choose-where-use-result-then-write-rules-can")}</p>
              <div class="capabilities-dest-list">
                <button class="capabilities-dest" type="button" data-functions-destination="" data-kind="none"><strong>${uiText("workbench.ui.standalone")}</strong><small>${uiText("workbench.ui.write-test-rules-without-connecting-page-yet")}</small></button>
              </div>
              <p class="capabilities-hint" data-functions-choice-only hidden>${uiText("workbench.ui.ratings-work-standalone-agents-page-actions-require-choice")}</p>
              <p class="capabilities-context-note" data-functions-destination-hint></p>
            </fieldset>
            <details class="capabilities-details" data-functions-subject-details><summary>${uiText("workbench.ui.limit-judgment-subjects-optional")}</summary>
              <fieldset class="capabilities-fieldset" data-functions-sources><legend>${uiText("workbench.ui.judgment-subjects")}</legend>
                <p class="capabilities-hint">${uiText("workbench.ui.leave-empty-show-all-actions-use-filters-suggestions")}</p>
                <div class="capabilities-chips" data-functions-subject-list></div>
              </fieldset>
            </details>
          </section>
          <section class="capabilities-col" data-functions-col="fn" aria-label="${uiText("workbench.ui.judgment-rule")}" hidden>
            <header class="capabilities-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.tell-ai-how-judge")}</h2><p>${uiText("workbench.ui.explain-how-judge-then-define-possible-results-saves")}</p></header>
            <label class="capabilities-field">${uiText("workbench.ui.judgment-instructions")}<textarea class="mw-input" data-functions-instructions rows="4" placeholder="${uiText("workbench.ui.example-follow-up-messages-related-project-that-need")}"></textarea></label>
            <section class="capabilities-criteria" data-functions-criteria-panel>
              <div class="capabilities-criteria-head" data-functions-criteria-head><strong data-functions-criteria-label>${uiText("workbench.ui.possible-results")}</strong><button class="mw-btn mw-btn--ghost" type="button" data-functions-add-criterion hidden>${uiText("workbench.ui.add")}</button></div>
              <p class="capabilities-hint" data-functions-criteria-hint></p>
              <div class="capabilities-rows" data-functions-criteria></div>
              <details class="capabilities-details" data-functions-palette-details><summary>${uiText("workbench.ui.add-results-plugin-capabilities")}</summary>
                <p class="capabilities-hint">${uiText("workbench.ui.choose-actions-judgment-may-return-nothing-runs-here")} ${uiText("workbench.ui.only-declared-plugin-tools-page-actions-listed") }</p>
                <label class="capabilities-field">${uiText("workbench.ui.search-capabilities")}<input class="mw-input" type="search" data-functions-palette-search placeholder="${uiText("workbench.ui.search-plugins-actions-uses")}"></label>
                <div class="capabilities-palette" data-functions-palette></div>
              </details>
            </section>
            <section class="capabilities-map" data-functions-map-panel>
              <div class="capabilities-criteria-head"><strong data-functions-map-title>${uiText("workbench.ui.map-results-page-actions")}</strong></div>
              <p class="capabilities-hint" data-functions-map-hint>${uiText("workbench.ui.map-every-result-action-before-activating-page")}</p>
              <div class="capabilities-rows" data-functions-map></div>
            </section>
            <details class="capabilities-details"><summary>${uiText("workbench.ui.advanced-invocation-key")}</summary><label class="capabilities-field">${uiText("workbench.ui.function-key")}<input class="mw-input" data-functions-key spellcheck="false" autocomplete="off"><small>${uiText("workbench.ui.function-key-hint")}</small></label></details>
          </section>
          <section class="capabilities-col" data-functions-col="use" aria-label="${uiText("workbench.ui.try-and-use")}" hidden>
            <header class="capabilities-section-heading"><h2 tabindex="-1">${uiText("workbench.ui.try-judgment-on-example")}</h2><p>${uiText("workbench.ui.tests-return-judgment-without-executing-selected-action-type")}</p></header>
            <section class="capabilities-try">
              <label class="capabilities-field">${uiText("workbench.ui.test-input")}<textarea class="mw-input" data-functions-preview-input rows="5" placeholder="${uiText("workbench.ui.paste-message-material-real-scenario-check-judgment")}"></textarea></label>
              <div class="capabilities-actions"><button class="mw-btn mw-btn--secondary" type="button" data-functions-preview>${uiText("workbench.ui.preview")}</button><button class="mw-btn mw-btn--ghost" type="button" data-functions-save-sample>${uiText("workbench.ui.save-sample")}</button></div>
              <p class="capabilities-hint" data-functions-trial-hint hidden></p>
              <details class="capabilities-details"><summary>${uiText("workbench.ui.saved-samples")}</summary><div class="capabilities-rows" data-functions-samples></div></details>
              <div class="capabilities-preview" data-functions-last-preview hidden aria-live="polite"></div>
            </section>
            <section class="capabilities-release"><h3>${uiText("workbench.ui.where-used")}</h3><div data-functions-release-facts></div><div class="capabilities-usages" data-functions-usages></div></section>
          </section>
        </div>
        <footer class="capabilities-editor-footer">
          <div class="capabilities-feedback"><span class="capabilities-save-status" data-functions-save-status role="status"></span><p class="capabilities-note" data-functions-note role="status" hidden></p></div>
          <div class="capabilities-actions"><button class="mw-btn mw-btn--ghost" type="button" data-functions-prev>${uiText("workbench.ui.previous")}</button><button class="mw-btn mw-btn--primary" type="button" data-functions-next>${uiText("workbench.ui.next-judgment-rules")}</button></div>
        </footer>
      </form>
    </div>
    <template data-functions-undo-alert>${renderAlert({ role: null, rise: true, title: uiText.text("workbench.ui.rule-deleted"), body: " ", actions: [{ size: "sm", label: uiText.text("workbench.ui.undo"), attrs: { "data-functions-undo-act": "" } }] })}</template>
    <dialog class="mw-dialog mw-dialog--form" data-functions-create-dialog aria-labelledby="capabilities-create-title">
      <form class="mw-form mw-dialog__shell" data-functions-create-form>
        <header class="mw-form__header"><div><h2 id="capabilities-create-title">${uiText("workbench.ui.new-judgment")}</h2></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-functions-create-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header>
        <div class="mw-form__body capabilities-create-choices">
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="choice">${uiText("workbench.ui.choose-one-result")}<small>${uiText("workbench.ui.example-follow-up-save-ignore-choice")}</small></button>
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="noul">${uiText("workbench.ui.decide-yes-no")}<small>${uiText("workbench.ui.example-material-sufficient-noul")}</small></button>
          <button class="mw-btn mw-btn--secondary" type="submit" name="primitive" value="score">${uiText("workbench.ui.rate-scale")}<small>${uiText("workbench.ui.example-rate-urgency-low-medium-high-score")}</small></button>
        </div>
        <p class="capabilities-note is-error" data-functions-create-note role="status"></p>
      </form>
    </dialog>
  </section>`;
}

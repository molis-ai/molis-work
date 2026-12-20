import { icon, mountPluginStage, renderChoice, renderCollapsible, renderPreActionFacts } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

/** One optional parameter: the values the picked model takes as choices (drawn by connections.ts), or words of the person's own. */
const parameterField = (name: "size" | "ratio", labelKey: string, placeholderKey: string): string => `
              <div class="images-field" data-images-${name}-field hidden><span id="images-${name}-label">${uiText(labelKey)}</span>
                <div class="mw-choice-group images-choices" role="radiogroup" aria-labelledby="images-${name}-label" data-images-${name}-options hidden></div>
                <input class="mw-input" data-images-${name} autocomplete="off" aria-labelledby="images-${name}-label" placeholder="${uiText(placeholderKey)}"><small data-images-${name}-help>${uiText("images.compose.size-help")}</small></div>`;

export function mountImagesWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("images.page.title"), dataset: "images",
    body: `
      <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-images="directory">
        <header class="plugin-stage-chrome">
          <button class="mw-btn mw-btn--ghost tree-create" type="button" data-images-new>${icon("plus")}<span>${uiText("images.compose.new")}</span></button>
          <button class="mw-btn mw-btn--ghost" type="button" data-images-refresh>${icon("refresh")}<span>${uiText("images.history.refresh")}</span></button>
        </header>
        <div class="mw-empty" data-images-history-empty hidden><span class="mw-empty__mark">${icon("image")}</span><strong>${uiText("images.history.empty")}</strong><p>${uiText("images.history.empty-help")}</p><p data-placement-target></p></div>
        <div class="mw-empty" data-images-directory-connection-empty hidden><span class="mw-empty__mark">${icon("link")}</span><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><p data-placement-target></p><button class="mw-btn mw-btn--primary" type="button" data-images-connections>${uiText("images.service.connect")}</button></div>
        <div class="images-history-failed" role="alert" data-images-history-failed hidden><span class="mw-empty__mark">${icon("circle-alert")}</span><p class="images-note" data-images-list-note hidden></p></div>
        <div data-images-rows></div>
        <button type="button" class="mw-btn mw-btn--ghost" data-images-older hidden>${uiText("images.history.older")}</button>
      </div>
      <div class="plugin-stage-workspace" data-images-workspace hidden>
        <header class="plugin-stage-detail-bar">
          <button class="plugin-stage-back" type="button" data-images-back aria-label="${uiText("images.history.back")}" title="${uiText("images.history.back")}">${icon("chevron-right")}</button>
          <div class="plugin-stage-about">
            <h1 data-images-title>${uiText("images.compose.new")}</h1>
            <span data-placement-slot data-placement-saved="off"></span>
          </div>
          <button class="mw-btn mw-btn--secondary" type="button" data-images-connections>${uiText("images.service.manage")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-images-refresh aria-label="${uiText("images.history.refresh")}" title="${uiText("images.history.refresh")}">${icon("refresh")}</button>
        </header>
        <p class="images-note images-status-note" role="status" aria-live="polite" data-images-note hidden></p>
        <div class="images-workspace-body">
          <form class="images-compose" data-images-compose>
            <div class="images-connection-empty" data-images-connection-empty hidden><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><button class="mw-btn mw-btn--primary" type="button" data-images-connections>${uiText("images.service.connect")}</button></div>
            <p class="images-note is-error" data-images-service-unavailable role="status" hidden></p>
            <div data-images-connected hidden>
              <label class="images-field-label">${uiText("images.service.model")}</label>
              <details class="images-service-menu" data-images-service-menu>
                <summary class="mw-btn mw-btn--secondary"><span data-images-service-label></span>${icon("chevron-down")}</summary>
                <div class="images-service-options" role="group" aria-label="${uiText("images.service.model")}" data-images-service-options></div>
              </details>
            </div>
            <label class="images-field"><span>${uiText("images.compose.prompt")}</span><textarea class="mw-textarea images-prompt" data-images-prompt data-fit rows="7" required placeholder="${uiText("images.compose.example")}"></textarea></label>
            <div class="images-parameters">
              ${parameterField("size", "images.compose.size", "images.compose.size-placeholder")}
              ${parameterField("ratio", "images.compose.ratio", "images.compose.ratio-placeholder")}
            </div>
            ${renderPreActionFacts({
              heading: uiText.text("images.compose.before-action"),
              attrs: { "data-images-submit-facts": true, hidden: true },
              rows: [{ tone: "warn", icon: "sparkles", text: uiText.text("images.compose.cost") }],
            })}
            <div class="images-submit-row"><button class="mw-btn mw-btn--primary" type="submit" data-images-generate disabled>${uiText("images.compose.generate")}</button></div>
            <div class="images-connection-need" data-images-connection-need hidden></div>
            <p class="images-note" data-images-project-note hidden>${uiText("images.compose.project")}</p>
          </form>
          <section class="images-result" aria-label="${uiText("images.result.title")}" data-images-result hidden></section>
        </div>
      </div>
      <dialog class="mw-dialog images-connections-dialog" data-images-dialog aria-label="${uiText("images.service.title")}">
        <form data-images-connection-form>
          <header class="images-dialog-header"><h2>${uiText("images.service.title")}</h2><button class="mw-btn mw-btn--ghost" type="button" data-images-dialog-close>${uiText("images.service.close")}</button></header>
          <div class="images-dialog-body">
            <p class="images-help">${uiText("images.service.help")}</p>
            <div class="images-saved-connections" role="group" aria-label="${uiText("images.service.saved-list")}" data-images-saved-connections></div>
            <fieldset class="images-connection-fields" data-images-connection-fields>
              <legend data-images-connection-heading>${uiText("images.service.add")}</legend>
              <div class="images-field"><span id="images-preset-label">${uiText("images.service.pick")}</span>
                <div class="mw-choice-group" role="group" aria-labelledby="images-preset-label">${renderChoice({ label: uiText.text("images.service.custom"), attrs: { "data-images-preset": "custom" } })}</div>
                <small class="images-offer" data-images-offer></small></div>
              <div class="images-field"><span>${uiText("images.account.label")}</span><small data-images-key-help>${uiText("images.account.key-help")}</small></div><a href="/settings/connections?connector=model-api">${uiText("images.account.open-connectors")}</a>
              ${renderCollapsible({
                summary: uiText.text("images.service.advanced"), className: "images-advanced", attrs: { "data-images-advanced": true },
                body: `
                <label class="images-field"><span>${uiText("images.service.name")}</span><input class="mw-input" name="connection_name" data-images-connection-name required autocomplete="off"></label>
                <div class="images-field"><span>${uiText("images.service.format")}</span><div class="images-protocols" role="group" aria-label="${uiText("images.service.format")}"><button class="mw-btn mw-btn--secondary" type="button" data-images-format="openai-images" aria-pressed="true">${uiText("images.service.format-openai")}</button><button class="mw-btn mw-btn--secondary" type="button" data-images-format="gemini-images" aria-pressed="false">${uiText("images.service.format-gemini")}</button></div></div>
                <label class="images-field"><span>${uiText("images.service.url")}</span><input class="mw-input" name="base_url" data-images-connection-url type="url" required autocomplete="off"></label>
                <label class="images-field"><span>${uiText("images.service.model-name")}</span><input class="mw-input" name="model" data-images-connection-model required autocomplete="off"></label>
              ` })}
            </fieldset>
          </div>
          <footer class="images-dialog-footer"><p class="images-note" role="status" data-images-connection-note hidden></p><div class="images-actions"><button class="mw-btn mw-btn--ghost" type="button" data-images-add-connection>${uiText("images.service.add-another")}</button><button class="mw-btn mw-btn--primary" type="submit" data-images-save-connection>${uiText("images.service.save")}</button></div></footer>
        </form>
      </dialog>`,
  });
}

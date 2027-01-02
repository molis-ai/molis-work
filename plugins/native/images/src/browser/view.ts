import { icon, mountPluginStage, renderButton, renderMenuItem, renderPageHead, renderPageMore, renderPreActionFacts } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

/** One optional parameter: the values the picked model takes as choices (drawn by models.ts), or words of the person's own. */
const parameterField = (name: "size" | "ratio", labelKey: string, placeholderKey: string): string => `
              <div class="images-field" data-images-${name}-field hidden><span id="images-${name}-label">${uiText(labelKey)}</span>
                <div class="images-options"><div class="mw-choice-group images-choices" role="radiogroup" aria-labelledby="images-${name}-label" data-images-${name}-options hidden></div>
                <input class="mw-input" data-images-${name} autocomplete="off" aria-labelledby="images-${name}-label" placeholder="${uiText(placeholderKey)}"><small data-images-${name}-help>${uiText("images.compose.size-help")}</small></div></div>`;

const refresh = () => renderMenuItem({ label: uiText.text("images.history.refresh"), iconName: "refresh", attrs: { "data-images-refresh": true } });

function workspaceBar(): string {
  const items = [
    '<span data-placement-slot data-placement-saved="off"></span>',
    renderMenuItem({ label: uiText.text("images.compose.new"), iconName: "plus", attrs: { "data-images-create": true, "data-images-create-menu": true } }),
    refresh(),
    `<a href="/settings/models" role="menuitem" class="mw-menu__item" data-images-manage>${icon("settings")}<span data-slot="menu-item-label">${uiText("images.service.manage")}</span></a>`,
    renderMenuItem({ label: uiText.text("images.result.delete"), iconName: "trash", danger: true, attrs: { "data-images-delete-job": true, "data-stage-danger": true, hidden: true } }),
  ].join("");
  return `<header class="plugin-stage-detail-bar">
    <button class="plugin-stage-back" type="button" data-images-back aria-label="${uiText("images.history.back")}" title="${uiText("images.history.back")}">${icon("chevron-right")}<span data-images-back-label>${uiText("images.history.name")}</span></button>
    <div class="images-tools">
      <span data-images-submit-row hidden>${renderButton({ label: uiText.text("images.compose.generate"), type: "submit", icon: "sparkles", disabled: true, attrs: { form: "images-compose", "data-images-generate": true, "aria-describedby": "images-cost" } })}</span>
      <div data-images-actions></div>
      ${renderPageMore({ id: "images-workspace-more", items, help: true })}
    </div>
  </header>`;
}

export function mountImagesWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("images.page.title"), dataset: "images",
    body: `
      <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-images="directory">
        ${renderPageHead({ directory: true, title: uiText.text("images.directory.name"), countAttrs: { "data-images-count": true },
          actions: renderButton({ label: uiText.text("images.compose.new"), icon: "plus", variant: "primary", attrs: { "data-images-new": true } }),
          more: { id: "images-page-more", items: refresh(), help: true } })}
        <div class="mw-empty" data-images-history-empty hidden><span class="mw-empty__mark">${icon("image")}</span><strong>${uiText("images.history.empty")}</strong><p>${uiText("images.history.empty-help")}</p><p data-placement-target></p></div>
        <div class="mw-empty" data-images-directory-model-empty hidden><span class="mw-empty__mark">${icon("link")}</span><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p><p data-placement-target></p>${renderButton({ href: "/settings/models", label: uiText.text("images.service.connect") })}</div>
        <div class="images-history-failed" role="alert" data-images-history-failed hidden><span class="mw-empty__mark">${icon("circle-alert")}</span><p class="images-note" data-images-list-note hidden></p></div>
        <div data-images-rows></div>
        <button type="button" class="mw-btn mw-btn--ghost" data-images-older hidden>${uiText("images.history.older")}</button>
      </div>
      <div class="plugin-stage-workspace" data-images-workspace hidden>
        ${workspaceBar()}
        <p class="images-note images-status-note" role="status" aria-live="polite" data-images-note hidden></p>
        <div class="images-workspace-body" data-images-body>
          <form class="images-compose" id="images-compose" data-images-compose>
            <h1>${uiText("images.compose.new")}</h1>
            <label class="images-field images-description"><span>${uiText("images.compose.prompt")}</span><textarea class="mw-textarea images-prompt" data-images-prompt data-fit rows="4" required placeholder="${uiText("images.compose.example")}"></textarea></label>
            <div class="images-model-empty" data-images-model-empty hidden><strong>${uiText("images.service.connect-title")}</strong><p>${uiText("images.service.connect-help")}</p>${renderButton({ href: "/settings/models", label: uiText.text("images.service.connect") })}</div>
            <label class="images-field" data-images-model-field hidden><span>${uiText("images.service.model")}</span>
              <select class="mw-select" data-images-model></select>
              <small class="images-note is-error" role="status" data-images-model-unavailable hidden>${uiText("images.error.connection-unavailable")}</small></label>
            ${parameterField("size", "images.compose.size", "images.compose.size-placeholder")}
            ${parameterField("ratio", "images.compose.ratio", "images.compose.ratio-placeholder")}
            ${renderPreActionFacts({
              heading: uiText.text("images.compose.before-action"),
              attrs: { "data-images-submit-facts": true, hidden: true },
              rows: [{ icon: "info", attrs: { id: "images-cost" }, text: uiText.text("images.compose.cost") }],
            })}
            <p class="images-note" data-images-project-note hidden>${uiText("images.compose.project")}</p>
          </form>
          <section class="images-result" aria-labelledby="images-title" data-images-result hidden>
            <h1 id="images-title" class="mw-sr-only" data-images-title></h1>
            <div data-images-output></div>
          </section>
        </div>
      </div>`,
  });
}

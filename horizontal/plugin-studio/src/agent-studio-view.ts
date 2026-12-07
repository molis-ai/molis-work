import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The Plugin Studio workbench stage (spec §5.5, 3b package install + sandbox preview):
 * uses shared `mw-*` design-system primitives and semantic tokens only; interactive behavior
 * mounts via `AGENT_STUDIO_CLIENT_FACTORY_SCRIPT`.
 */
export function renderAgentStudio(text: (key: string, values?: Record<string, string | number>) => string = uiText): string {
  const w = (key: string) => escapeHtml(text(key));
  return `<section class="as-shell" data-agent-studio>`
    + `<aside class="as-rail" aria-label="${w("plugin-builder.studio.drafts-heading")}">`
    + `<div class="as-rail-head"><h2 class="as-rail-title">${w("plugin-builder.studio.drafts-heading")}</h2></div>`
    + `<form class="as-new-form" data-studio-create-form>`
    + `<input class="mw-input as-new-input" type="text" name="title" data-studio-new-title placeholder="${w("plugin-builder.studio.new-draft-placeholder")}" autocomplete="off">`
    + `<button type="submit" class="mw-btn mw-btn--sm" data-studio-create>${w("plugin-builder.studio.create-draft")}</button>`
    + `</form>`
    + `<div class="as-draft-list" data-studio-drafts role="list"></div>`
    + `</aside>`
    + `<main class="as-main">`
    + `<div class="as-empty" data-studio-empty role="status">${w("plugin-builder.studio.select-draft")}</div>`
    + `<div class="as-detail" data-studio-detail hidden>`
    + `<header class="as-detail-head">`
    + `<div class="as-detail-meta"><h1 class="as-detail-title" data-studio-title></h1><span class="as-detail-id mw-num" data-studio-uuid></span></div>`
    + `<div class="as-actions">`
    + `<button type="button" class="mw-btn mw-btn--sm" data-studio-build>${w("plugin-builder.studio.build")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm" data-studio-preview>${w("plugin-builder.studio.preview")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm" data-studio-sandbox-reset>${w("plugin-builder.studio.reset-sandbox")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm mw-btn--danger" data-studio-delete>${w("plugin-builder.studio.delete-draft")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm mw-btn--primary" data-studio-package-install>${w("plugin-builder.studio.install")}</button>`
    + `</div>`
    + `</header>`
    + `<div class="as-feedback" data-studio-feedback role="status" aria-live="polite" hidden></div>`
    + `<div class="as-install-slot" data-studio-install-slot></div>`
    + `<section class="as-preview-card" data-studio-preview-pane aria-label="${w("plugin-builder.studio.preview-heading")}">`
    + `<div class="as-preview-head"><h2 class="as-preview-title">${w("plugin-builder.studio.preview-heading")}</h2>`
    + `<a class="mw-btn mw-btn--sm" data-studio-open-preview target="_blank" rel="noopener" hidden>${w("plugin-builder.studio.preview")}</a></div>`
    + `<div class="as-preview-body" data-studio-preview-body>${w("plugin-builder.studio.preview-empty")}</div>`
    + `<div class="as-preview-actions" data-studio-preview-actions hidden></div>`
    + `<pre class="as-preview-output" data-studio-preview-output hidden></pre>`
    + `</section>`
    + `</div>`
    + `</main>`
    + `</section>`;
}

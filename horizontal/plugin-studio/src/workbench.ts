import { readFileSync } from "node:fs";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BUILDER_PLUGIN_ID, BUILDER_UI_ID } from "./manifest.js";

/**
 * Plugin Studio's page client factory `(host) => ...`, bundled from `src/browser/factory.ts` into
 * `dist/studio-client.js` when `@molis-ai/molis-work-plugin-studio` builds.
 */
export const AGENT_STUDIO_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("./studio-client.js", import.meta.url), "utf8").trim();

/**
 * Plugin Studio stage stylesheet (3b package install + sandbox preview).
 * Uses only semantic workbench CSS tokens, on-scale type sizes (12/13/15px), and container queries.
 */
export const AGENT_STUDIO_STYLES = String.raw`
.pb-surface:has(> .as-shell){padding:0!important;min-height:0;overflow:hidden}
.as-shell{display:grid;grid-template-columns:260px minmax(0,1fr);height:100%;min-height:0;background:var(--paper);color:var(--ink);font:13px/1.6 var(--font)}
.as-rail{display:flex;flex-direction:column;gap:10px;min-height:0;padding:14px;overflow:auto}
.as-rail-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.as-rail-title{margin:0;font-size:13px;font-weight:600;color:var(--ink)}
.as-new-form{display:flex;gap:6px;align-items:center}
.as-new-input{flex:1 1 auto;min-width:0}
.as-draft-list{display:flex;flex-direction:column;gap:4px;min-height:0}
.as-draft-row{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:8px 10px;border:1px solid transparent;border-radius:var(--r-card,8px);background:transparent;color:var(--ink);font:inherit;text-align:start;cursor:pointer}
.as-draft-row:hover{background:var(--nav-hover)}
.as-draft-row[aria-current="true"]{background:var(--nav-active)}
.as-draft-name{font-size:13px;font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.as-main{display:flex;flex-direction:column;min-width:0;min-height:0;padding:18px 20px;background:var(--page,var(--paper));overflow:auto}
.as-empty{max-width:520px;margin:10vh auto 0;padding:0 16px;text-align:center;color:var(--muted);font-size:13px}
.as-detail{display:flex;flex-direction:column;gap:14px;min-width:0}
.as-detail-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.as-detail-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.as-detail-title{margin:0;font-size:17px;font-weight:600;color:var(--ink)}
.as-detail-id{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.as-extra>summary{width:fit-content;cursor:pointer;color:var(--ink-soft);font-size:13px}
.as-extra .as-actions{margin-top:8px}
.as-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.as-feedback{padding:10px 12px;border:1px solid var(--line);border-radius:var(--r-card,8px);background:var(--paper);color:var(--ink);font-size:13px}
.as-feedback[data-tone="warn"]{border-color:var(--amber);background:var(--amber-soft)}
.as-install-slot{min-height:0;width:100%;max-width:720px}
.as-preview-card{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--line);border-radius:var(--r-card,8px);background:var(--paper)}
.as-preview-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.as-preview-title{margin:0;font-size:15px;font-weight:600;color:var(--ink)}
.as-preview-body{font-size:13px;color:var(--muted)}
.as-preview-actions{display:flex;flex-wrap:wrap;gap:6px}
.as-preview-output{margin:0;padding:10px;border:1px solid var(--line);border-radius:var(--r-tag,6px);background:var(--rail);color:var(--ink);font-size:12px;overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-word}
/* Batch 114 Slot #5: preserved Plugin Studio motion keyframes (113.md K-line forward slot #5). */
@keyframes as-shimmer{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes as-arrive{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
@keyframes as-wired{0%,70%{opacity:1}100%{opacity:0}}
@keyframes as-click{50%{transform:scale(.78)}}
@keyframes as-pop{from{transform:scale(0)}to{transform:none}}
@keyframes as-rise{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes as-wiring{50%{outline-color:transparent}}
@media (prefers-reduced-motion:reduce){.as-shell *{animation:none!important;transition:none!important}}
@container plugin-stage (max-width: 720px){.as-shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.as-rail{border-inline-end:none;border-bottom:1px solid var(--line);max-height:220px}}
`;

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
    + `<div class="as-detail-meta"><h1 class="as-detail-title" data-studio-title></h1></div>`
    + `<div class="as-actions">`
    + `<button type="button" class="mw-btn mw-btn--sm mw-btn--primary" data-studio-build>${w("plugin-builder.studio.build")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm" data-studio-preview>${w("plugin-builder.studio.preview")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm mw-btn--secondary" data-studio-package-install>${w("plugin-builder.studio.install")}</button>`
    + `</div></header><details class="as-extra"><summary>${w("plugin-builder.studio.options")}</summary><div class="as-actions"><span class="as-detail-id mw-num" data-studio-uuid></span>`
    + `<button type="button" class="mw-btn mw-btn--sm" data-studio-sandbox-reset>${w("plugin-builder.studio.reset-sandbox")}</button>`
    + `<button type="button" class="mw-btn mw-btn--sm mw-btn--danger" data-studio-delete>${w("plugin-builder.studio.delete-draft")}</button>`
    + `</div></details>`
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

/** The studio's stage in the workbench (specs/artifact-positioning S4); its client comes with the plugin's workbench pack. */
export function renderStudioStage(text?: Parameters<typeof renderAgentStudio>[0]): string {
  const words = text ?? uiText;
  // The workbench copies the label into the pane's aria-label while the studio is open, so it is in the interface language.
  return '<section class="desktop-work-surface pb-surface" data-work-surface="' + BUILDER_PLUGIN_ID + '" data-work-surface-label="' + words("plugin-builder.workbench.plugin-studio") + '" hidden>' + renderAgentStudio(words) + '</section>';
}

/** The composition may give the contribution a word reader. With no override, the SDK uses the active Studio context. */
export interface BuilderUiModel { readonly primitives?: { text(value: string, values?: Record<string, string | number>): string } }

/** The studio's place in the workbench: its own entry in the plugin list and its stage. */
export const builderUiContribution: UiContribution<BuilderUiModel | null> = {
  descriptor: { contribution_id: BUILDER_UI_ID, kind: 'primary-page', label: 'Plugin Studio',
    surfaces: [{ surface_id: 'workbench', target_slot_id: 'workbench.main', format: 'declarative-html' }], slots: [] },
  render: request => {
    const primitives = request.model?.primitives;
    return renderStudioStage(primitives && ((key, values) => primitives.text(key, values)));
  },
};

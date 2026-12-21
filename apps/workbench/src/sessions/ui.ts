import { readFileSync } from "node:fs";
import { icon, renderHelpButton, renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchSurfaceHelpDeclaration } from "../settings-help-topics.js";

/**
 * Browser program for external tool session history (`src/browser/sessions/`, bundled into `dist/sessions-client.js`).
 * Served at `/assets/platform/sessions.js` and mounted on demand by `HOST_SURFACE_CLIENTS` or `molisOpenSessionsScope`.
 */
let client: string | null = null;
export function renderMolisWorkSessionsClientScript(): string {
  return client ??= readFileSync(new URL("../sessions-client.js", import.meta.url), "utf8").trim();
}

export const SESSIONS_SURFACE_STYLES = [
  ".sessions-surface{position:relative;height:100%;min-width:0;overflow:hidden;background:var(--paper);color:var(--ink)}",
  ".sessions-layout{display:grid;grid-template-columns:minmax(280px,348px) minmax(0,1fr);height:100%;min-width:0}",
  ".sessions-list-pane,.sessions-detail-pane{display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--paper)}",
  ".sessions-list-pane{overflow:auto;overscroll-behavior:contain}",
  ".sessions-detail-head{max-height:65%;overflow:auto;flex:none}",
  ".sessions-filter-row>*{min-width:0;max-width:100%}",
  ".sessions-surface[data-session-item] .sessions-layout{grid-template-columns:minmax(0,1fr)}",
  ".sessions-surface[data-session-item] :is(.sessions-list-pane,.sessions-mobile-back){display:none}",
  ".sessions-head,.sessions-source-top,.sessions-row-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}",
  ".sessions-head{flex-wrap:wrap;padding:12px 14px 8px}",
  ".sessions-head h1,.sessions-source-code code,.sessions-row-title,.sessions-row-dir{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".sessions-head h1{margin:0;font-size:15px;font-weight:var(--weight-title);line-height:22px}",
  ".sessions-head-actions,.sessions-views,.sessions-source-actions,.sessions-row-meta,.sessions-unfiled-controls,.sessions-detail-actions,.sessions-detail-meta,.sessions-detail-search,.sessions-scope-tabs,.sessions-tool-side{display:flex;align-items:center}",
  ".sessions-head-actions{gap:4px;flex-wrap:wrap;min-width:0}",
  ".sessions-views{gap:4px;padding:0 14px 8px;flex-wrap:wrap}",
  ".sessions-filter-bar{display:grid;gap:6px;padding:0 14px 10px;border-bottom:1px solid var(--line);min-width:0}",
  ".sessions-filter-row{display:grid;grid-template-columns:minmax(0,118px) minmax(0,1fr);gap:6px;min-width:0}",
  ".sessions-droid-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:var(--r-control);background:var(--wash);font-size:12px;color:var(--ink-soft)}",
  ".sessions-sources .mw-dialog__shell{display:flex;flex-direction:column;max-height:80dvh}",
  ".sessions-sources .mw-form__body{overflow:auto;overscroll-behavior:contain;min-height:0}",
  ".sessions-source-item{display:grid;gap:6px;padding:12px 0;font-size:12px;min-width:0}",
  ".sessions-source-item+.sessions-source-item{border-top:1px solid var(--line)}",
  ".sessions-source-top strong{font-weight:var(--weight-control);color:var(--ink);min-width:0;overflow-wrap:anywhere}",
  ".sessions-source-note,.sessions-unfiled-suggest,.sessions-resume-cmd,.sessions-scope-hint{margin:0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}",
  ".sessions-source-note,.sessions-scope-hint{line-height:1.5}",
  ".sessions-source-code{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;border-radius:var(--r-tag);background:var(--wash);min-width:0}",
  ".sessions-source-code code,.sessions-tool-copy code{font:11px/16px var(--font-mono);color:var(--ink-soft)}",
  ".sessions-source-actions,.sessions-row-meta,.sessions-unfiled-controls,.sessions-detail-actions{gap:6px;flex-wrap:wrap}",
  ".sessions-body{flex:1 1 auto;min-height:96px;min-width:0;overflow-y:auto;padding:8px;display:grid;align-content:start;gap:4px}",
  ".sessions-row-list{display:grid;gap:4px;min-width:0}",
  ".sessions-row{display:grid;gap:3px;width:100%;padding:9px 10px;border:0;border-radius:var(--r-row);background:transparent;color:var(--ink);font:inherit;text-align:left;cursor:pointer;min-width:0;transition:background-color var(--dur-hover) var(--ease-quint)}",
  ".sessions-row:hover{background:var(--wash)}",
  ".sessions-row.is-selected{background:var(--nav-active)}",
  ".sessions-row-title{font-size:13px;font-weight:var(--weight-control)}",
  ".sessions-row-time{flex:none;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}",
  ".sessions-row-meta{font-size:11px;color:var(--muted);min-width:0}",
  ".sessions-row-dir{font-family:var(--font-mono)}",
  ".sessions-empty-card{display:grid;gap:8px;padding:18px 14px;margin:8px 6px;border-radius:var(--r-card);background:var(--wash);color:var(--ink-soft);font-size:13px;line-height:1.55}",
  ".sessions-empty-card strong{color:var(--ink);font-weight:var(--weight-title)}",
  ".sessions-unfiled-note{margin:4px 6px 8px;padding:10px 12px;border-radius:var(--r-card);background:var(--wash);color:var(--ink-soft);font-size:12px;line-height:1.55;display:grid;gap:6px}",
  ".sessions-unfiled-card{display:grid;gap:8px;padding:10px 12px;margin:2px 4px;border-radius:var(--r-card);box-shadow:inset 0 0 0 1px var(--line);background:var(--paper);min-width:0}",
  ".sessions-unfiled-controls{min-width:0}",
  ".sessions-unfiled-evidence{display:grid;gap:2px;font-size:12px;color:var(--muted);min-width:0}",
  ".sessions-unfiled-evidence ul{margin:0;padding-left:16px;display:grid;gap:1px;overflow-wrap:anywhere}",
  ".sessions-unfiled-alternatives{margin:0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}",
  ".sessions-attr-banner.is-later{background:var(--wash)}",
  ".sessions-unfiled-controls select{flex:1 1 150px;min-width:0}",
  ".sessions-mobile-back{display:none}",
  ".sessions-detail-empty{margin:auto;padding:24px;text-align:center;color:var(--muted);font-size:13px;max-width:36ch}",
  ".sessions-detail{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0}",
  ".sessions-detail-head{display:grid;gap:8px;padding:14px 20px 12px;border-bottom:1px solid var(--line);min-width:0}",
  ".sessions-detail-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;min-width:0}",
  ".sessions-detail-title{margin:0;font-size:15px;font-weight:var(--weight-title);line-height:1.4;min-width:0;overflow-wrap:anywhere}",
  ".sessions-detail-meta,.sessions-tool-side{gap:8px;flex-wrap:wrap;min-width:0}",
  ".sessions-detail-meta{font-size:12px;color:var(--muted)}",
  ".sessions-detail-meta code,.sessions-resume-cmd{font:12px/18px var(--font-mono)}",
  ".sessions-detail-meta code{color:var(--ink-soft);overflow-wrap:anywhere}",
  ".sessions-readonly-bar{display:grid;gap:4px;padding:8px 12px;border-radius:var(--r-control);background:var(--wash);font-size:12px;color:var(--ink-soft);min-width:0}",
  ".sessions-attr-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 12px;border-radius:var(--r-control);background:var(--amber-soft);color:var(--ink);font-size:12px;min-width:0}",
  ".sessions-detail-search{gap:8px;min-width:0}",
  ".sessions-detail-search>.mw-input-group{flex:1 1 auto;min-width:0}",
  ".sessions-detail-scroll{flex:1 1 auto;min-height:0;min-width:0;overflow-y:auto;padding:18px 20px 28px}",
  ".sessions-scope-sheet{width:min(620px,100vw);max-width:100vw}",
  ".sessions-scope-tabs{gap:6px;padding:0 0 12px;border-bottom:1px solid var(--line);flex-wrap:wrap}",
  ".sessions-scope-panel{display:grid;gap:16px;padding-top:12px;min-width:0}",
  ".sessions-scope-panel[hidden]{display:none}",
  ".sessions-scope-group{display:grid;gap:8px;min-width:0}",
  ".sessions-scope-group h3{margin:0;font-size:13px;font-weight:var(--weight-title);color:var(--ink)}",
  ".sessions-tool-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid var(--line);min-width:0}",
  ".sessions-tool-row:last-child{border-bottom:0}",
  ".sessions-tool-main{display:flex;align-items:flex-start;gap:10px;flex:1 1 200px;min-width:0}",
  ".sessions-tool-copy{display:grid;gap:2px;min-width:0}",
  ".sessions-tool-copy strong{font-size:13px;font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}",
  ".sessions-tool-copy small{font-size:12px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere}",
  ".sessions-tool-copy code{overflow-wrap:anywhere}",
  "@container plugin-stage (max-width:1080px){.sessions-layout{grid-template-columns:minmax(250px,300px) minmax(0,1fr)}}",
  "@container plugin-stage (max-width:760px){.sessions-layout{grid-template-columns:minmax(0,1fr)}.sessions-surface[data-expanded=\"true\"] .sessions-list-pane{display:none}.sessions-surface:not([data-expanded=\"true\"]) .sessions-detail-pane{display:none}.sessions-mobile-back{display:inline-flex;min-height:44px}.sessions-row{min-height:44px}.sessions-detail-head,.sessions-detail-scroll{padding-left:14px;padding-right:14px}}",
  "@media (pointer:coarse){.sessions-row{min-height:44px}}",
  "@media (prefers-reduced-motion:reduce){.sessions-row{transition:none}}",
].join("");

/**
 * Work-area surface for external AI tool sessions (`data-work-surface="sessions"`).
 * Deferred until opened; its Read Scope Sheet lives at the shell root (`renderSessionsOverlays`) so `open_project_ai_read`
 * can open it over any active conversation without switching pages (SRB-08, contract-design §7.4).
 */
export function renderSessionsStage(projectId?: string): string {
  return [
    `<section class="desktop-work-surface sessions-surface" data-work-surface="sessions" data-work-surface-label="${uiText("workbench.sessions.navigation-name")}" data-deferred-surface data-expanded="false" hidden><template data-deferred-content>`,
    `<div class="sessions-layout"><div class="sessions-list-pane">`,
    `<header class="sessions-head"><h1>${uiText("workbench.sessions.navigation-name")}</h1><div class="sessions-head-actions">`,
    `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-sessions-refresh title="${uiText("workbench.sessions.refresh")}" aria-label="${uiText("workbench.sessions.refresh")}">${icon("refresh")}</button>`,
    `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-sources-toggle aria-haspopup="dialog" hidden>${uiText("workbench.sessions.sources-status")}</button>`,
    `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-open-scope="tools">${icon("settings")}<span>${uiText("workbench.sessions.read-scope")}</span></button>`,
    projectId ? `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="/onboarding?project=${encodeURIComponent(projectId)}&amp;sessions=1">${uiText("workbench.context-onboarding.start-organizing")}</a>` : "",
    renderHelpButton({ topic: "workbench-sessions", label: uiText.text("common.help.title"), size: "sm" }),
    `</div></header>`,
    `<div class="sessions-views mw-toggle-group" role="tablist" aria-label="${uiText("workbench.sessions.view-group")}">`,
    `<button class="mw-toggle" id="sessions-tab-project" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="project">${uiText("workbench.sessions.view-project")}</button>`,
    `<button class="mw-toggle" id="sessions-tab-all" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="all">${uiText("workbench.sessions.view-all")}</button>`,
    `<button class="mw-toggle" id="sessions-tab-unfiled" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="unfiled"><span>${uiText("workbench.sessions.view-unfiled")}</span> <span class="mw-badge" data-sessions-unfiled-count hidden>0</span></button>`,
    `</div>`,
    `<div class="sessions-filter-bar"><div class="sessions-filter-row">`,
    `<select class="mw-select" data-sessions-tool-filter aria-label="${uiText("workbench.sessions.filter-tool")}"><option value="">${uiText("workbench.sessions.all-tools")}</option></select>`,
    `<label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-sessions-search placeholder="${uiText("workbench.sessions.search-list-placeholder")}" aria-label="${uiText("workbench.sessions.search-list-placeholder")}" autocomplete="off"></label>`,
    `</div><div class="sessions-droid-bar" data-sessions-droid-bar hidden>`,
    `<span data-sessions-droid-hint>${uiText("workbench.sessions.droid-search-hint")}</span>`,
    `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-droid-run>${icon("search")}<span>${uiText("workbench.sessions.droid-search-run")}</span></button>`,
    `</div></div>`,
    `<dialog class="mw-dialog sessions-sources" data-sessions-sources aria-label="${uiText("workbench.sessions.sources-status")}"><div class="mw-dialog__shell"><header class="mw-form__header sessions-source-top"><h2>${uiText("workbench.sessions.sources-status")}</h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-sources-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header><div class="mw-form__body" data-sources-list></div></div></dialog>`,
    `<div class="sessions-body" id="sessions-list-panel" data-sessions-body role="tabpanel"></div>`,
    `</div><div class="sessions-detail-pane">`,
    `<div class="sessions-detail-empty" data-sessions-detail-empty>${uiText("workbench.sessions.select-prompt")}</div>`,
    `<div class="sessions-detail" tabindex="-1" data-sessions-detail hidden></div>`,
    `</div></div>${renderHelpDeclarationScript(workbenchSurfaceHelpDeclaration("sessions"))}</template></section>`,
  ].join("");
}

export function renderSessionsOverlays(): string {
  return [
    `<dialog class="mw-sheet sessions-scope-sheet" data-sessions-scope-sheet aria-labelledby="sessions-scope-title"><div class="mw-sheet__shell">`,
    `<header class="mw-sheet__header"><div><h2 id="sessions-scope-title">${uiText("workbench.sessions.read-scope")}</h2><p class="sessions-scope-hint">${uiText("workbench.sessions.scope-subtitle")}</p></div>`,
    `<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-sessions-scope-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header>`,
    `<div class="mw-sheet__body">`,
    `<div class="sessions-scope-tabs mw-toggle-group" role="tablist" aria-label="${uiText("workbench.sessions.read-scope")}">`,
    `<button class="mw-toggle is-current" id="sessions-scope-tab-tools" type="button" role="tab" aria-selected="true" aria-controls="sessions-scope-panel-tools" tabindex="0" data-sessions-scope-tab="tools">${uiText("workbench.sessions.scope-tab-tools")}</button>`,
    `<button class="mw-toggle" id="sessions-scope-tab-ai" type="button" role="tab" aria-selected="false" aria-controls="sessions-scope-panel-ai" tabindex="-1" data-sessions-scope-tab="project_ai_read">${uiText("workbench.sessions.scope-tab-ai")}</button>`,
    `</div>`,
    `<div class="sessions-scope-panel" id="sessions-scope-panel-tools" role="tabpanel" aria-labelledby="sessions-scope-tab-tools" data-sessions-scope-panel="tools"></div>`,
    `<div class="sessions-scope-panel" id="sessions-scope-panel-ai" role="tabpanel" aria-labelledby="sessions-scope-tab-ai" data-sessions-scope-panel="project_ai_read" hidden></div>`,
    `<p class="sessions-scope-hint" data-sessions-scope-notice role="status" aria-live="polite"></p></div>`,
    `<footer class="mw-sheet__footer">`,
    `<button class="mw-btn mw-btn--secondary" type="button" data-sessions-scope-close>${uiText("common.control.close")}</button>`,
    `<button class="mw-btn mw-btn--secondary" type="button" data-sessions-scope-return hidden>${uiText("workbench.sessions.return-to-chat")}</button>`,
    `<button class="mw-btn mw-btn--primary" type="button" data-sessions-scope-save>${uiText("workbench.sessions.save-scope")}</button>`,
    `</footer></div></dialog>`,
  ].join("");
}

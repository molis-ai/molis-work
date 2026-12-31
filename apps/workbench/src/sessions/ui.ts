import { readFileSync } from "node:fs";
import { icon, renderHelpButton, renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchSurfaceHelpDeclaration } from "../settings-help-topics.js";
import { organizeStyles } from "./organize-styles.js";

/**
 * Browser program for external tool session history (`src/browser/sessions/`, bundled into `dist/sessions-client.js`).
 * Served at `/assets/platform/sessions.js` and mounted on demand by `HOST_SURFACE_CLIENTS` or `molisOpenSessionsScope`.
 */
let client: string | null = null;
export function renderMolisWorkSessionsClientScript(): string {
  return client ??= readFileSync(new URL("../sessions-client.js", import.meta.url), "utf8").trim();
}

const SESSIONS_BODY_STYLES = `
.sessions-surface{position:relative;height:100%;min-width:0;overflow:hidden;background:var(--paper);color:var(--ink)}
.sessions-layout,.sessions-list-pane,.sessions-detail{height:100%;min-width:0;min-height:0}
.sessions-surface[data-stale]:not([hidden]){display:flex;flex-direction:column}
.sessions-surface[data-stale]>.sessions-layout{flex:1;height:auto;min-height:0}
.sessions-stale:not(:empty){flex:none;padding:10px max(18px,(100% - 680px)/2) 0}
.sessions-surface:not([data-sessions-active="project"]) [data-sessions-notes]{display:none}
/* Positioned, so the words kept for a screen reader are clipped here too; past this pane they would let the whole surface scroll, the handoff with it. */
.sessions-list-pane,.sessions-detail{position:relative;overflow:auto;overscroll-behavior:contain}
.sessions-detail{outline:none;scroll-padding-top:64px}
.sessions-surface[data-expanded="true"] .sessions-list-pane,.sessions-surface [hidden]{display:none!important}
.sessions-axis{box-sizing:border-box;padding:38px max(18px,(100% - 680px)/2) 64px;font-size:15px;line-height:1.55}
.sessions-detail .sessions-axis{padding-block-start:10px}
.sessions-head,.sessions-source-top,.sessions-detail-top,.sessions-reader-footer,.sessions-first footer{display:flex;gap:10px;align-items:center;justify-content:space-between;min-width:0;flex-wrap:wrap}
.sessions-head h1,.sessions-detail-title{margin:0;font-size:24px;font-weight:var(--weight-title);line-height:1.35;overflow-wrap:anywhere}
.sessions-axis :where(button:not(.mw-btn,.mw-select-picker__trigger,.mw-select-picker__item,.agent-review *),summary:not(.agent-review *)){color:inherit;background:none;border:0;cursor:pointer;font:inherit;padding:0;min-width:0}
.sessions-axis button:disabled{cursor:default;opacity:.43}
.sessions-axis :is(.sessions-head-actions,.sessions-detail-top,.sessions-detail-meta,.sessions-reader-footer,.sessions-detail-search,.sessions-first :where(footer),.sessions-empty-card,[data-sessions-undo]) button:not(.mw-btn),
.sessions-axis .sessions-link,.sessions-menu>summary{display:inline-flex;align-items:center;gap:6px;min-height:32px;font-size:13px;color:var(--ink-soft);border-radius:var(--r-control);padding:4px 6px}
.sessions-head-actions{gap:8px;flex-wrap:wrap;margin-inline:-6px}
.sessions-axis :is(button:not(.mw-btn,.agent-review *,[data-view-switch] > *),.sessions-menu>summary):hover:not(:disabled){background:var(--wash);color:var(--ink)}
.sessions-axis :is(button:not(.mw-btn,.agent-review *),summary:not(.agent-review *),.sessions-filter-row) svg:not(.sessions-mark){width:16px;height:16px;flex:none}
.sessions-menu{position:relative;z-index:3}
.sessions-menu>summary{list-style:none;justify-content:center;min-width:30px}
.sessions-menu>summary::-webkit-details-marker{display:none}
.sessions-menu>div{position:absolute;right:0;top:100%;display:grid;padding:5px;min-width:160px;max-width:min(252px,78vw);border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-3);border:1px solid var(--line)}
.sessions-menu>div button{justify-content:flex-start;box-shadow:none;border-color:transparent;text-align:left}
.sessions-detail-top .sessions-menu>div{width:min(252px,78vw)}
.sessions-menu [data-session-board]>span{display:grid;min-width:0}
.sessions-menu [data-session-board] small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:12px;line-height:1.5;color:var(--muted)}
.sessions-menu [data-session-board] small:empty{display:none}
.sessions-views{gap:24px;flex-wrap:wrap;margin:25px 0 12px}
.sessions-views button[role="tab"]{font-size:13px;min-height:34px}
.sessions-views span{font-size:12px;margin-left:2px}
.sessions-filter-row,.sessions-droid-bar{display:flex;align-items:center;min-width:0;gap:10px;color:var(--muted);padding-inline:12px;min-height:40px;font-size:13px}
.sessions-filter-row{border-radius:var(--r-control);border:1px solid transparent;background:var(--control-fill)}
.sessions-filter-row:focus-within{border-color:var(--ink-soft);background:var(--paper)}
.sessions-filter-row :is(input,select){font:inherit;color:var(--ink);min-width:0;border:0;background:none;padding:0;height:36px}
.sessions-axis .sessions-filter-row input[type="search"]{flex:1;outline:none;border:0;box-shadow:none;appearance:none;border-radius:0}
.sessions-filter-row select{max-width:38%;font-size:12px;color:var(--ink-soft);padding-left:10px;cursor:pointer;border-radius:0;border-inline-start:1px solid var(--line);height:20px}
.sessions-filter-row .mw-select-picker{width:auto;max-width:38%;flex:none}
.sessions-filter-row .mw-select-picker__trigger.mw-select{min-height:24px;height:24px;border:0;border-left:1px solid var(--line);border-radius:0;box-shadow:none;padding-left:12px;background-color:transparent;color:var(--ink-soft);font-size:12px}
.sessions-filter-row [data-mw-select-label]{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.sessions-droid-bar{flex-wrap:wrap;padding-block:8px;justify-content:space-between}
.sessions-day{color:var(--muted);font-size:12px;font-weight:var(--weight-control);margin:24px 0 7px}
.sessions-axis .sessions-row{display:flex;align-items:center;text-align:left;gap:12px;width:calc(100% + 20px);margin-inline:-10px;padding:8px 10px;min-height:44px;border-radius:var(--r-row)}
.sessions-row-head{display:grid;flex:1;min-width:0;gap:2px}
.sessions-row-head strong,.sessions-row-head small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sessions-row-head strong{font-size:15px;font-weight:var(--weight-title)}
.sessions-row-head small,.sessions-row time,.sessions-stand,.sessions-unfiled-note{font-size:12px;color:var(--muted)}
.sessions-tool{display:grid;place-items:center;flex:none;width:20px;height:20px;color:var(--ink-soft)}
/* Followed: only what is new is in ink. */
.sessions-row[data-news="none"]:not(.is-selected) strong{color:var(--ink-soft);font-weight:var(--weight-body)}
.sessions-new{flex:none;font-size:12px;font-weight:var(--weight-title);color:var(--accent);font-variant-numeric:tabular-nums;white-space:nowrap}
.sessions-stand{flex:none;display:inline-flex;align-items:center;justify-content:flex-end;gap:7px;white-space:nowrap}
.sessions-mark{display:inline-block;width:16px;height:16px;flex:none;color:var(--ink)}
.sessions-mark[data-mark="burst"]{color:var(--hue-orange)}
.sessions-mark[data-mark="sparkle"]{color:var(--hue-blue)}
.sessions-mark[data-mark="magnifier"]{color:var(--hue-purple)}
.sessions-row :is(time,.sessions-stand){flex:none;min-width:64px;text-align:right}
.sessions-row time{font-variant-numeric:tabular-nums;white-space:nowrap}
.sessions-empty-card{display:grid;justify-items:start;margin-block:32px;gap:8px;font-size:13px;color:var(--muted)}
.sessions-empty-card strong{color:var(--ink);font-size:15px}
.sessions-follow-line{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:32px;margin-top:4px;font-size:13px;color:var(--muted)}
.sessions-axis .sessions-follow-line>button:not(.mw-btn){display:inline-flex;align-items:center;gap:8px;min-width:0;min-height:32px;margin-inline-start:-6px;padding:4px 6px;border-radius:var(--r-control);font-size:13px}
.sessions-follow-line strong{font-weight:var(--weight-control);color:var(--ink)}
.sessions-follow-line>button svg{transition:transform var(--dur-move) var(--ease-quint)}
.sessions-follow-line>[aria-expanded="true"] svg{transform:rotate(180deg)}
.sessions-follow-line time{flex:none;font-size:12px;font-variant-numeric:tabular-nums}
.sessions-follow-settings,.sessions-offer{border-radius:var(--r-card);background:var(--wash)}
.sessions-follow-settings{margin:6px 0 4px;padding:6px 20px 14px}
.sessions-follow-settings>p{margin:10px 0 0;font-size:12px;line-height:1.7;color:var(--muted)}
.sessions-axis .sessions-follow-settings>p button{font-size:12px;color:var(--ink-soft);text-decoration:underline;text-underline-offset:3px}
.sessions-offer{margin-top:18px;padding:22px 24px 20px}
.sessions-offer h2{margin:0 0 4px;font-size:17px;font-weight:var(--weight-title);line-height:1.5;text-wrap:balance}
.sessions-offer>p{margin:0;font-size:13px;line-height:1.7;color:var(--muted)}
.sessions-offer .sessions-knob{margin-top:14px;border-top:1px solid var(--line)}
.sessions-offer>div:last-child{margin-top:12px}
.sessions-knob{display:flex;align-items:center;gap:18px;padding:12px 0}
.sessions-knob+.sessions-knob{border-top:1px solid var(--line)}
.sessions-knob>div{display:grid;flex:1;min-width:0;gap:2px}
.sessions-knob strong{font-size:13px;font-weight:var(--weight-control)}
.sessions-knob small{font-size:12px;line-height:1.6;color:var(--muted);text-wrap:pretty}
.sessions-detail .mw-transcript__log>[data-left-off]{flex-wrap:wrap}
.sessions-left-off{display:flex;align-items:center;gap:12px;flex:0 0 100%;margin:0 0 20px;font-size:12px;color:var(--accent)}
.sessions-left-off::after{content:"";flex:1;height:1px;background:currentColor;opacity:.28}
.sessions-first p{margin:12px 0 0;color:var(--muted);line-height:1.65}
.sessions-first fieldset{border:none;margin:30px 0 0;padding:0;min-inline-size:0}
.sessions-first legend{padding:0;margin-bottom:6px;font-weight:var(--weight-title)}
.sessions-first-tool,.sessions-first-tool label,.sessions-first-modes,.sessions-first-modes label{display:flex;align-items:center;gap:12px;min-width:0;flex-wrap:wrap}
.sessions-first-tool{border-bottom:1px solid var(--line);min-height:52px;padding-block:6px}
.sessions-first-tool:last-child{border-bottom:0}
.sessions-more-tools>summary{font-size:13px;color:var(--muted);padding-block:10px}
.sessions-first-tool label{flex:1 1 245px;cursor:pointer}
.sessions-first-tool strong{font-weight:var(--weight-control);overflow-wrap:anywhere}
.sessions-first-tool small{font-size:13px;color:var(--muted);margin-inline:auto 4px}
.sessions-first-tool select{min-width:0;max-width:100%}
.sessions-first-tool .mw-check{margin:0}
.sessions-first-tool :is(.sessions-mark,svg){width:23px;height:23px;flex:none}
.sessions-first-modes{margin-top:6px;gap:8px 26px}
.sessions-first-modes label{font-size:13px;gap:8px;min-height:30px;flex-wrap:nowrap;cursor:pointer}
.sessions-first-modes input{width:16px;height:16px;accent-color:var(--ink);margin:0;flex:none}
.sessions-first footer{margin-top:26px}
.sessions-first .sessions-link{margin-inline-start:-6px;font-size:12px;color:var(--muted)}
.sessions-first [data-first-error]:not(:empty){color:var(--red);margin-top:14px}
.sessions-body>.sessions-head-actions{margin:16px 0;justify-content:space-between}
[data-sessions-attention]:not(:empty),[data-sessions-undo]:not(:empty){color:var(--ink-soft);border-bottom:1px solid var(--line);padding-block:6px;font-size:13px}
[data-sessions-undo] button{margin-inline-start:8px}
.sessions-unfiled-note{margin:18px 0;line-height:1.6}
.sessions-unfiled-card{padding-block:12px 17px;min-width:0;border-bottom:1px solid var(--line)}
.sessions-unfiled-card details{font-size:12px;color:var(--muted);margin:3px 0 10px}
.sessions-unfiled-card summary{padding-block:5px}
.sessions-unfiled-controls{justify-content:flex-end;gap:8px}
.sessions-unfiled-controls :is(select,.mw-select-picker){width:auto;max-width:220px}
.sessions-detail-top{justify-content:flex-end;gap:4px;margin-inline:-6px;color:var(--muted);font-size:12px}
.sessions-detail-top button[data-sessions-back]{margin-inline-end:auto}
.sessions-detail-top [data-detail-find]{margin-inline-start:8px}
.sessions-detail-top [data-detail-find]::before{content:"";height:14px;border-left:1px solid var(--line);margin-inline-end:4px}
.sessions-detail-title{margin:22px 0 8px}
.sessions-detail-meta{font-size:12px;gap:6px;color:var(--muted);flex-wrap:wrap;margin-inline:-4px}
.sessions-axis .sessions-detail-meta button:not(.mw-btn){font-size:12px;color:var(--muted);padding-inline:4px;overflow-wrap:anywhere}
.sessions-detail-meta span{display:inline-flex;align-items:center;gap:5px;padding-inline-start:4px}
.sessions-detail-meta span svg{width:13px;height:13px}
.sessions-origin{display:grid;gap:8px;justify-items:start;margin-top:10px;font-size:13px;padding:12px;overflow-wrap:anywhere;background:var(--wash);border-radius:var(--r-control)}
.sessions-detail-head{display:contents}
.sessions-detail-bar{position:sticky;z-index:3;top:0;background:var(--paper);padding-block:8px}
.sessions-detail-search{gap:4px;padding-block:6px;font-size:12px}
.sessions-detail-search input{flex:1;min-width:0}
.sessions-attr-banner{margin-top:12px}
.sessions-detail-scroll{margin-top:26px}
.sessions-detail .mw-transcript__log{display:grid;gap:22px;margin:0;padding:0}
.sessions-detail .mw-turn{display:flex;padding:0;background:none;min-width:0}
.sessions-detail .mw-turn__body{max-width:100%;min-width:0}
.sessions-detail .mw-turn__head{display:flex;align-items:center;gap:8px;margin:0 0 6px}
.sessions-detail .mw-turn__head b{font-size:15px;color:var(--ink)}
.sessions-detail .mw-turn__head time{color:var(--muted);font-size:11px}
.sessions-detail .mw-turn__text{font:inherit;font-size:15px;line-height:1.82;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink);margin:0}
.sessions-detail .mw-turn[data-who="you"]{justify-content:flex-end}
.sessions-detail .mw-turn[data-who="you"] .mw-turn__body{display:flex;flex-direction:column-reverse;align-items:flex-end;max-width:82%;gap:4px}
.sessions-detail .mw-turn[data-who="you"] .mw-turn__head{margin:0;justify-content:flex-end}
.sessions-detail .mw-turn[data-who="you"] .mw-turn__head b,.sessions-detail .mw-who{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.sessions-detail .mw-turn[data-who="you"] .mw-turn__text{background:var(--wash);padding:10px 16px;border-radius:17px 17px 4px 17px;max-width:100%}
.sessions-detail .mw-step{margin:0;padding:0;display:block;color:var(--muted);font-size:13px;min-width:0}
.sessions-detail .mw-step details{background:none;box-shadow:none;border:0}
.sessions-detail .mw-step summary{min-height:30px;line-height:30px;padding-inline:4px}
.sessions-detail .mw-step code{display:block;margin-top:8px;white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%;font-size:12px}
.sessions-detail .mw-transcript__hit[aria-current]{outline:2px solid var(--ink-soft);outline-offset:2px}
.sessions-reader-footer{justify-content:flex-end;margin:26px -6px 0}
.sessions-control{display:flex;align-items:center;gap:8px;margin-inline-start:8px;font-size:12px;min-height:32px}
.sessions-control:empty,.sessions-tail:empty{display:none}
.sessions-control>[role="status"]{display:inline-flex;align-items:center}
.sessions-tail{display:grid;gap:14px;margin-top:22px}
.sessions-asks .agent-review{margin-top:22px}
.sessions-receipt{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;margin:-8px 0 0;font-size:12px;color:var(--muted)}
.sessions-tail-note{margin:0;font-size:13px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.sessions-tail [data-tone="attention"]{color:var(--amber)}
.sessions-ask{display:grid;gap:12px;padding:18px 20px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-2)}
.sessions-ask h3{margin:0;font-size:15px;font-weight:var(--weight-title);color:var(--ink);overflow-wrap:anywhere}
.sessions-ask p{margin:0;font-size:12px;line-height:1.6;color:var(--muted)}
.sessions-ask>div{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.sessions-detail-empty{padding-block:22px;color:var(--muted)}
.sessions-head-actions,.sessions-views,.sessions-source-actions,.sessions-row-meta,.sessions-unfiled-controls,.sessions-detail-actions,.sessions-detail-meta,.sessions-detail-search,.sessions-scope-tabs,.sessions-tool-side{display:flex;align-items:center}
.sessions-droid-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:var(--r-control);background:var(--wash);font-size:12px;color:var(--ink-soft)}
.sessions-sources .mw-dialog__shell{display:flex;flex-direction:column;max-height:80dvh}
.sessions-sources .mw-form__body{overflow:auto;overscroll-behavior:contain;min-height:0}
.sessions-source-item{display:grid;gap:6px;padding:12px 0;font-size:12px;min-width:0}
.sessions-source-item+.sessions-source-item{border-top:1px solid var(--line)}
.sessions-source-top strong{font-weight:var(--weight-control);color:var(--ink);min-width:0;overflow-wrap:anywhere}
.sessions-source-note,.sessions-unfiled-suggest,.sessions-resume-cmd,.sessions-scope-hint{margin:0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.sessions-source-note,.sessions-scope-hint{line-height:1.5}
.sessions-source-code{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;border-radius:var(--r-tag);background:var(--wash);min-width:0}
.sessions-source-code code,.sessions-tool-copy code{font:11px/16px var(--font-mono);color:var(--ink-soft)}
.sessions-source-actions,.sessions-row-meta,.sessions-unfiled-controls,.sessions-detail-actions{gap:6px;flex-wrap:wrap}
.sessions-unfiled-controls{min-width:0}
.sessions-unfiled-evidence{display:grid;gap:2px;font-size:12px;color:var(--muted);min-width:0}
.sessions-unfiled-evidence ul{margin:0;padding-left:16px;display:grid;gap:1px;overflow-wrap:anywhere}
.sessions-unfiled-alternatives{margin:0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.sessions-attr-banner.is-later{background:var(--wash)}
.sessions-attr-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 12px;border-radius:var(--r-control);background:var(--amber-soft);color:var(--ink);font-size:12px;min-width:0}
.sessions-scope-sheet{width:min(620px,100vw);max-width:100vw}
.sessions-scope-sheet .mw-sheet__shell{display:flex;flex-direction:column}
.sessions-scope-sheet .mw-form__body{grid-template-columns:minmax(0,1fr);overscroll-behavior:contain}
.sessions-scope-sheet .mw-form__footer{flex-wrap:wrap}
.sessions-scope-tabs{justify-self:start;flex-wrap:wrap}
.sessions-scope-panel{display:grid;gap:16px;min-width:0}
.sessions-scope-panel[hidden]{display:none}
.sessions-scope-group{display:grid;gap:8px;min-width:0}
.sessions-scope-group h3{margin:0;font-size:13px;font-weight:var(--weight-title);color:var(--ink)}
.sessions-tool-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid var(--line);min-width:0}
.sessions-tool-row:last-child{border-bottom:0}
.sessions-tools-fold,.sessions-gap-row{border-bottom:1px solid var(--line);min-width:0}
.sessions-tools-fold:last-child,.sessions-gap-row:last-child{border-bottom:0}
.sessions-tools-fold>summary,.sessions-gap-row>summary{padding:10px 12px;font-size:13px;color:var(--muted);cursor:pointer}
.sessions-gap-row>summary>strong{font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}
.sessions-tools-fold[open]>summary{border-bottom:1px solid var(--line)}
.sessions-gap-row>p{margin:0;padding-inline:12px;font-size:13px;line-height:1.6;color:var(--ink-soft)}
.sessions-gap-row>p:last-child{padding-bottom:12px;color:var(--muted)}
.sessions-tool-export{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.sessions-tool-export code{font:12px/18px var(--font-mono);overflow-wrap:anywhere}
.sessions-tool-main{display:flex;align-items:flex-start;gap:10px;flex:1 1 200px;min-width:0}
@container plugin-stage (min-width:861px){
  .sessions-layout[data-handoff-open]{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,372px)}
}
.sessions-handoff{min-width:0;min-height:0;height:100%;box-sizing:border-box;padding:8px 14px 88px 0;font-size:13px;line-height:1.6;color:var(--ink)}
.sessions-handoff-card{display:flex;flex-direction:column;max-height:100%;box-sizing:border-box;background:var(--paper);border-radius:var(--r-card);box-shadow:var(--lift-2)}
.sessions-handoff header{display:flex;flex:none;align-items:center;justify-content:space-between;min-height:48px;padding-inline:20px 8px}
.sessions-handoff h2{margin:0;font-size:15px;font-weight:var(--weight-title);outline:none}
.sessions-handoff-body{flex:0 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px 20px 14px}
.sessions-handoff footer{display:grid;flex:none;gap:12px;padding:12px 20px 18px}
.sessions-handoff footer:empty{display:none}
.sessions-handoff h3{margin:18px 0 8px;font-size:12px;font-weight:var(--weight-control);color:var(--muted)}
.sessions-handoff-form h3:first-child{margin-top:4px}
.sessions-handoff-to{display:flex;flex-wrap:wrap;gap:6px}
.sessions-handoff-to .mw-btn{gap:6px}
.sessions-handoff-to .mw-btn svg{width:14px;height:14px}
.sessions-handoff-to .mw-btn[aria-pressed="true"]{background:var(--ink);color:var(--paper);border-color:transparent}
.sessions-handoff-to .mw-btn[aria-pressed="true"] .sessions-mark{color:inherit}
.sessions-handoff textarea{display:block;width:100%;box-sizing:border-box;min-height:62px;padding:8px 12px;resize:none;line-height:1.6}
.sessions-handoff-item{display:flex;align-items:flex-start;gap:8px;margin-inline:-6px}
.sessions-handoff-item button{display:flex;align-items:flex-start;gap:9px;min-width:0;padding:5px 6px;border:0;border-radius:var(--r-control);background:none;color:var(--ink);font:inherit;text-align:start;cursor:pointer}
.sessions-handoff-item button:hover{background:var(--wash)}
.sessions-handoff-item button:focus-visible{outline:2px solid var(--focus-stroke);outline-offset:1px}
.sessions-handoff-item [role="checkbox"]{flex:1;position:relative;padding-inline-start:30px;overflow-wrap:anywhere}
.sessions-handoff-item [role="checkbox"]::before{content:"";position:absolute;inset-inline-start:6px;top:8px;width:15px;height:15px;box-sizing:border-box;border:1px solid var(--line-strong,var(--line));border-radius:4px}
.sessions-handoff-item [aria-checked="true"]::before{background:var(--ink);border-color:var(--ink)}
.sessions-handoff-item [role="checkbox"]>svg{position:absolute;inset-inline-start:7px;top:9px;width:13px;height:13px;color:var(--paper)}
.sessions-handoff-item [aria-checked="false"]{color:var(--muted)}
.sessions-handoff-item [data-handoff^="source"]{flex:none;font-size:12px;color:var(--muted);line-height:21px}
.sessions-handoff-item [data-handoff^="source"][aria-pressed="true"]{color:var(--ink);background:var(--wash)}
.sessions-handoff-quote{display:none;margin:2px 0 8px 24px;padding:8px 12px;max-height:180px;overflow:auto;border-radius:var(--r-control);background:var(--wash);font-size:12px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.sessions-handoff-note{margin:8px 0 0;font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.sessions-handoff footer .sessions-handoff-note{margin:0}
.sessions-handoff-note[data-tone="attention"]{color:var(--amber)}
.sessions-handoff-task{margin:4px 0 0;font-weight:var(--weight-control);white-space:pre-wrap;overflow-wrap:anywhere}
.sessions-handoff-steps{display:grid;gap:8px;margin:0;padding:0;list-style:none}
.sessions-handoff-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.sessions-handoff-body>.sessions-handoff-actions{margin-top:12px}
.sessions-handoff-waiting{display:grid;gap:12px;margin:12px 0 8px}
.sessions-handoff-waiting i{height:10px;border-radius:5px;background:var(--wash)}
.sessions-handoff-waiting i:nth-child(1){width:86%}
.sessions-handoff-waiting i:nth-child(2){width:64%}
.sessions-handoff-waiting i:nth-child(3){width:75%}
.sessions-detail .mw-transcript__log>[data-shown][data-who="you"] .mw-turn__text{outline:2px solid var(--ink-soft);outline-offset:2px}
.sessions-detail .mw-transcript__log>[data-shown]:not([data-who="you"]){background:var(--wash);border-radius:var(--r-control);box-shadow:0 0 0 8px var(--wash)}
.sessions-tool-copy{display:grid;gap:2px;min-width:0}
.sessions-tool-copy strong{font-size:13px;font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}
.sessions-tool-copy small{font-size:12px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere}
.sessions-tool-copy code{overflow-wrap:anywhere}
@container plugin-stage (max-width:860px){
  .sessions-layout[data-handoff-open]{position:relative}
  .sessions-handoff{position:absolute;z-index:5;inset:0;padding:8px 10px 10px;display:flex;flex-direction:column;justify-content:flex-end;pointer-events:none}
  .sessions-handoff-card{pointer-events:auto}
  /* The conversation is behind the card here, so what it says is shown in place. */
  .sessions-handoff-quote{display:block}
}
@container plugin-stage (max-width:580px){
  /* Two rows, and only the second stays: what the session is doing and how to stop it. */
  .sessions-detail-bar{top:calc(-1 * var(--sessions-bar-row,32px) - 8px)}
  .sessions-detail-top{row-gap:8px}
  .sessions-detail-top::after{content:"";flex-basis:100%;order:1}
  .sessions-detail-top :is(.sessions-control,[data-detail-find],.sessions-menu){order:2}
  .sessions-detail-top .sessions-control{margin-inline:6px auto}
  .sessions-detail-top [data-detail-find]::before{display:none}
  .sessions-axis{padding-block-start:24px}
  .sessions-head h1,.sessions-detail-title{font-size:20px}
  .sessions-axis .sessions-row{gap:10px;min-height:48px}
  .sessions-row :is(time,.sessions-stand){min-width:0}
  .sessions-offer{padding:18px 18px 16px}
  .sessions-views{gap:18px;margin-top:18px}
  .sessions-filter-row{padding-inline:8px;gap:6px}
  .sessions-head-actions{gap:2px}
  .sessions-first-tool label{gap:7px}
  .sessions-first-tool small{font-size:11px}
  .sessions-detail .mw-turn[data-who="you"] .mw-turn__body{max-width:90%}
  .sessions-unfiled-controls :is(select,.mw-select-picker){max-width:100%}
  .sessions-detail-search button:not(.mw-btn){padding-inline:3px}
}
@media(pointer:coarse){
  .sessions-detail-bar{--sessions-bar-row:44px}
  .sessions-surface .sessions-axis :is(button,summary,.sessions-first-modes label,.sessions-first-tool label,.sessions-filter-row select){min-height:44px;min-width:44px}
  .sessions-axis .sessions-filter-row input[type="search"]{min-height:44px}
  .sessions-handoff button{min-height:44px;min-width:44px}
  .sessions-handoff-item [role="checkbox"]{padding-block:11px}
  .sessions-handoff-item [role="checkbox"]::before{top:14px}
  .sessions-handoff-item [role="checkbox"]>svg{top:15px}
  .sessions-handoff-item [data-handoff^="source"]{align-items:center}
  .sessions-scope-sheet .sessions-tool-main{min-height:44px;align-items:center}
  .sessions-scope-sheet summary.sessions-scope-hint{min-height:44px;padding-block:12px}
}
`;
export const SESSIONS_SURFACE_STYLES = /* @__PURE__ */ (() => organizeStyles + SESSIONS_BODY_STYLES)();

/**
 * Work-area surface for external AI tool sessions (`data-work-surface="sessions"`).
 * Deferred until opened; its Read Scope Sheet lives at the shell root (`renderSessionsOverlays`) so `open_project_ai_read`
 * can open it over any active conversation without switching pages (SRB-08, contract-design §7.4).
 */
export function renderSessionsStage(projectId?: string): string {
  return [
    `<section class="desktop-work-surface sessions-surface" data-work-surface="sessions" data-work-surface-label="${uiText("workbench.sessions.navigation-name")}" data-deferred-surface data-expanded="false" hidden><template data-deferred-content>`,
    `<div class="sessions-stale" data-sessions-stale role="status"></div><div class="sessions-layout"><div class="sessions-list-pane"><div class="sessions-axis">`,
    `<header class="sessions-head"><h1>${uiText("workbench.sessions.navigation-name")}</h1>`,
    `<div data-sessions-intro-help>${renderHelpButton({ topic: "workbench-sessions", label: uiText.text("common.help.title"), size: "sm" })}</div>`,
    `<div class="sessions-head-actions" data-sessions-index hidden>`,
    projectId ? `<button type="button" data-session-organize hidden>${icon("note")}${uiText("workbench.sessions.organize")}</button>` : "",
    `<button type="button" data-sessions-open-scope="tools">${icon("settings")}${uiText("workbench.sessions.read-scope")}</button>`,
    `<details class="sessions-menu"><summary aria-label="${uiText("workbench.sessions.more")}">${icon("more")}</summary><div>`,
    `<button type="button" data-sessions-refresh>${icon("refresh")}${uiText("workbench.sessions.refresh")}</button>`,
    `<button type="button" data-sources-toggle aria-haspopup="dialog" hidden>${uiText("workbench.sessions.sources-status")}</button>`,
    renderHelpButton({ topic: "workbench-sessions", label: uiText.text("common.help.title"), size: "sm" }),
    `</div></details></div></header>`,
    projectId ? `<div data-sessions-follow hidden></div>` : "",
    `<div data-sessions-index hidden><div class="sessions-views" data-view-switch role="tablist" aria-label="${uiText("workbench.sessions.view-group")}">`,
    projectId ? `<button id="sessions-tab-project" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="project">${uiText("workbench.sessions.view-project")}</button>` : "",
    `<button id="sessions-tab-all" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="all">${uiText("workbench.sessions.view-all")}</button>`,
    `<button id="sessions-tab-unfiled" type="button" role="tab" aria-controls="sessions-list-panel" data-sessions-view="unfiled">${uiText("workbench.sessions.view-unfiled")} <span data-sessions-unfiled-count hidden></span></button>`,
    `</div><div class="sessions-filter-row">${icon("search")}<input type="search" data-mw-plain-input data-sessions-search placeholder="${uiText("workbench.sessions.search-list-placeholder")}" aria-label="${uiText("workbench.sessions.search-list-placeholder")}" autocomplete="off">`,
    `<select data-sessions-tool-filter aria-label="${uiText("workbench.sessions.filter-tool")}"><option value="">${uiText("workbench.sessions.all-tools")}</option></select></div>`,
    `<div class="sessions-droid-bar" data-sessions-droid-bar hidden>`,
    `<span data-sessions-droid-hint>${uiText("workbench.sessions.droid-search-hint")}</span>`,
    `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-droid-run>${icon("search")}<span>${uiText("workbench.sessions.droid-search-run")}</span></button>`,
    `</div></div>`,
    `<dialog class="mw-dialog sessions-sources" data-sessions-sources aria-label="${uiText("workbench.sessions.sources-status")}"><div class="mw-dialog__shell"><header class="mw-form__header sessions-source-top"><h2>${uiText("workbench.sessions.sources-status")}</h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-sources-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header><div class="mw-form__body" data-sources-list></div></div></dialog>`,
    `<div data-sessions-notes hidden></div><div data-sessions-attention></div><div data-sessions-undo role="status"></div>`,
    `<div class="sessions-body" id="sessions-list-panel" data-sessions-body role="tabpanel"></div>`,
    `</div></div><div class="sessions-detail" tabindex="-1" data-sessions-detail hidden></div><aside class="sessions-handoff" data-sessions-handoff aria-labelledby="sessions-handoff-title" hidden></aside>`,
    `</div>${renderHelpDeclarationScript(workbenchSurfaceHelpDeclaration("sessions"))}</template></section>`,
  ].join("");
}

export function renderSessionsOverlays(): string {
  return [
    `<dialog class="mw-sheet sessions-scope-sheet" data-sessions-scope-sheet aria-labelledby="sessions-scope-title"><div class="mw-sheet__shell">`,
    `<header class="mw-form__header"><div><h2 id="sessions-scope-title">${uiText("workbench.sessions.read-scope")}</h2><p class="sessions-scope-hint">${uiText("workbench.sessions.scope-subtitle")}</p></div>`,
    `<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-sessions-scope-close aria-label="${uiText("common.control.close")}">${icon("x")}</button></header>`,
    `<div class="mw-form__body">`,
    `<div class="sessions-scope-tabs mw-toggle-group" data-view-switch role="tablist" aria-label="${uiText("workbench.sessions.read-scope")}">`,
    `<button class="mw-toggle is-current" id="sessions-scope-tab-tools" type="button" role="tab" aria-selected="true" aria-controls="sessions-scope-panel-tools" tabindex="0" data-sessions-scope-tab="tools">${uiText("workbench.sessions.scope-tab-tools")}</button>`,
    `<button class="mw-toggle" id="sessions-scope-tab-ai" type="button" role="tab" aria-selected="false" aria-controls="sessions-scope-panel-ai" tabindex="-1" data-sessions-scope-tab="project_ai_read">${uiText("workbench.sessions.scope-tab-ai")}</button>`,
    `</div>`,
    `<div class="sessions-scope-panel" id="sessions-scope-panel-tools" role="tabpanel" aria-labelledby="sessions-scope-tab-tools" data-sessions-scope-panel="tools"></div>`,
    `<div class="sessions-scope-panel" id="sessions-scope-panel-ai" role="tabpanel" aria-labelledby="sessions-scope-tab-ai" data-sessions-scope-panel="project_ai_read" hidden></div>`,
    `<p class="sessions-scope-hint" data-sessions-scope-notice role="status" aria-live="polite"></p></div>`,
    `<footer class="mw-form__footer">`,
    `<button class="mw-btn mw-btn--secondary" type="button" data-sessions-scope-close>${uiText("common.control.close")}</button>`,
    `<button class="mw-btn mw-btn--secondary" type="button" data-sessions-scope-return hidden>${uiText("workbench.sessions.return-to-chat")}</button>`,
    `<button class="mw-btn mw-btn--primary" type="button" data-sessions-scope-save>${uiText("workbench.sessions.save-scope")}</button>`,
    `</footer></div></dialog>`,
  ].join("");
}

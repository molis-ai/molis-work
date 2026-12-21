import { organizeStyles } from "./organize-styles.js";

export const SESSIONS_SURFACE_STYLES = organizeStyles + `
.sessions-surface{position:relative;height:100%;min-width:0;overflow:hidden;background:var(--paper);color:var(--ink)}
.sessions-layout,.sessions-list-pane,.sessions-detail{height:100%;min-width:0;min-height:0}
.sessions-surface:not([data-sessions-active="project"]) [data-sessions-notes]{display:none}
.sessions-list-pane,.sessions-detail{overflow:auto;overscroll-behavior:contain}
.sessions-detail{outline:none}
.sessions-surface[data-expanded="true"] .sessions-list-pane,.sessions-surface [hidden]{display:none!important}
.sessions-axis{box-sizing:border-box;padding:38px max(18px,(100% - 680px)/2) 64px;font-size:15px;line-height:1.55}
.sessions-detail .sessions-axis{padding-block-start:18px}
.sessions-head,.sessions-source-top,.sessions-detail-top,.sessions-reader-footer,.sessions-first footer{display:flex;gap:10px;align-items:center;justify-content:space-between;min-width:0;flex-wrap:wrap}
.sessions-head h1,.sessions-detail-title{margin:0;font-size:24px;font-weight:var(--weight-title);line-height:1.35;overflow-wrap:anywhere}
.sessions-axis :where(button:not(.mw-btn,.mw-select-picker__trigger,.mw-select-picker__item),summary){color:inherit;background:none;border:0;cursor:pointer;font:inherit;padding:0;min-width:0}
.sessions-axis button:disabled{cursor:default;opacity:.43}
.sessions-axis :is(.sessions-head-actions,.sessions-detail-top,.sessions-detail-meta,.sessions-reader-footer,.sessions-detail-search,.sessions-first :where(footer),.sessions-empty-card,[data-sessions-undo]) button:not(.mw-btn),
.sessions-axis .sessions-link,.sessions-menu>summary{display:inline-flex;align-items:center;gap:6px;min-height:32px;font-size:13px;color:var(--ink-soft);border-radius:var(--r-control);padding:4px 6px}
.sessions-head-actions{gap:8px;flex-wrap:wrap;margin-inline:-6px}
.sessions-axis :is(button:not(.mw-btn),.sessions-menu>summary):hover:not(:disabled){background:var(--wash);color:var(--ink)}
.sessions-axis :is(button:not(.mw-btn),summary,.sessions-filter-row) svg:not(.sessions-mark){width:16px;height:16px;flex:none}
.sessions-menu{position:relative;z-index:3}
.sessions-menu>summary{list-style:none;justify-content:center;min-width:30px}
.sessions-menu>summary::-webkit-details-marker{display:none}
.sessions-menu>div{position:absolute;right:0;top:100%;display:grid;padding:5px;min-width:160px;max-width:min(252px,78vw);border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-3);border:1px solid var(--line)}
.sessions-menu>div button{justify-content:flex-start;box-shadow:none;border-color:transparent;text-align:left}
.sessions-views{gap:24px;flex-wrap:wrap;margin:25px 0 12px}
.sessions-views button[role="tab"]{font-size:13px;min-height:34px;border-radius:0;border-bottom:2px solid transparent;color:var(--muted)}
.sessions-views button[role="tab"].is-current{color:var(--ink);border-color:currentColor;font-weight:var(--weight-title)}
.sessions-views span{font-size:12px;margin-left:2px}
.sessions-filter-row,.sessions-droid-bar{display:flex;align-items:center;min-width:0;gap:10px;color:var(--muted);padding-inline:12px;min-height:40px;font-size:13px}
.sessions-filter-row{border-radius:var(--r-control);border:1px solid var(--line);box-shadow:var(--lift-1)}
.sessions-filter-row:focus-within{border-color:var(--ink-soft)}
.sessions-filter-row :is(input,select){font:inherit;color:var(--ink);min-width:0;border:0;background:none;padding:0;height:36px}
.sessions-axis .sessions-filter-row input[type="search"]{flex:1;outline:none;border:0;box-shadow:none;appearance:none;border-radius:0}
.sessions-filter-row select{max-width:38%;font-size:12px;color:var(--ink-soft);padding-left:10px;cursor:pointer;border-radius:0;border-inline-start:1px solid var(--line);height:20px}
.sessions-filter-row .mw-select-picker{width:auto;max-width:38%;flex:none}
.sessions-filter-row .mw-select-picker__trigger.mw-select{min-height:24px;height:24px;border:0;border-left:1px solid var(--line);border-radius:0;box-shadow:none;padding-left:12px;background-color:transparent;color:var(--ink-soft);font-size:12px}
.sessions-filter-row [data-mw-select-label]{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.sessions-droid-bar{flex-wrap:wrap;padding-block:8px;justify-content:space-between}
.sessions-day{color:var(--muted);font-size:12px;font-weight:var(--weight-control);margin:24px 0 7px}
.sessions-axis .sessions-row{display:grid;align-items:center;grid-template-columns:minmax(0,1fr) 24% minmax(64px,max-content);text-align:left;gap:16px;width:calc(100% + 20px);margin-inline:-10px;padding:9px 10px;min-height:51px;border-radius:var(--r-row)}
.sessions-row-head{display:grid;min-width:0;gap:2px}
.sessions-row-head strong,.sessions-row-head small,.sessions-tool>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sessions-row-head strong{font-size:15px;font-weight:var(--weight-title)}
.sessions-tool,.sessions-row-head small,.sessions-row time,.sessions-unfiled-note{font-size:12px;color:var(--muted)}
.sessions-tool{display:inline-flex;align-items:center;gap:7px;min-width:0;color:var(--ink-soft);font-size:13px}
.sessions-mark{display:inline-block;width:16px;height:16px;flex:none;color:var(--ink)}
.sessions-mark[data-mark="burst"]{color:var(--orange,#d9633d)}
.sessions-mark[data-mark="sparkle"]{color:var(--blue,#526af0)}
.sessions-mark[data-mark="magnifier"]{color:var(--purple,#7756b5)}
.sessions-row time{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.sessions-empty-card{display:grid;justify-items:start;margin-block:32px;gap:8px;font-size:13px;color:var(--muted)}
.sessions-empty-card strong{color:var(--ink);font-size:15px}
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
.sessions-detail-meta span{display:inline-flex;align-items:center;gap:5px}
.sessions-detail-meta span svg{width:13px;height:13px}
.sessions-origin{display:grid;gap:8px;justify-items:start;margin-top:10px;font-size:13px;padding:12px;overflow-wrap:anywhere;background:var(--wash);border-radius:var(--r-control)}
.sessions-detail-head{display:contents}
.sessions-detail-search{position:sticky;z-index:2;top:0;background:var(--paper);gap:4px;padding-block:6px;font-size:12px}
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
.sessions-tool-main{display:flex;align-items:flex-start;gap:10px;flex:1 1 200px;min-width:0}
.sessions-tool-copy{display:grid;gap:2px;min-width:0}
.sessions-tool-copy strong{font-size:13px;font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}
.sessions-tool-copy small{font-size:12px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere}
.sessions-tool-copy code{overflow-wrap:anywhere}
@container plugin-stage (max-width:580px){
  .sessions-axis{padding-block-start:24px}
  .sessions-head h1,.sessions-detail-title{font-size:20px}
  .sessions-axis .sessions-row{grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;min-height:58px;padding-block:10px}
  .sessions-row-head{grid-column:1/-1}
  .sessions-tool{font-size:12px}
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
  .sessions-surface .sessions-axis :is(button,summary,.sessions-first-modes label,.sessions-first-tool label,.sessions-filter-row select){min-height:44px;min-width:44px}
  .sessions-axis .sessions-filter-row input[type="search"]{min-height:44px}
  .sessions-scope-sheet .sessions-tool-main{min-height:44px;align-items:center}
  .sessions-scope-sheet summary.sessions-scope-hint{min-height:44px;padding-block:12px}
}
`;

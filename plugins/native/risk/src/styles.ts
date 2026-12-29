/**
 * The risk page's style sheet; the client bundle carries it minified (tooling/minify-styles.mjs). Only the design system's semantic
 * variables. The page lays itself out by the width of its pane (`@container plugin-stage`, the frame's body), never the window's.
 */
export const RISK_STYLES = `
[data-risk=workbench] [hidden]{display:none!important}
.rk{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain;padding-block:32px 56px;padding-inline:var(--mw-page-insets,max(32px,calc((100% - var(--measure-stage,960px)) / 2)));background:var(--paper);color:var(--ink)}
[data-risk-side] .rk{padding:14px 16px 12px;overflow-wrap:anywhere;background:transparent}
[data-risk-side] .rk .mw-frame{min-height:100%;overflow:visible}
[data-risk-side] .mw-frame__action{display:flex;gap:2px}
[data-risk-side] .rk .mw-frame__footer{position:sticky;bottom:-12px;padding:10px 0 12px;border:0;background:var(--paper)}
[data-risk-side] .rk-note{align-items:center;border:1px solid var(--control-border);border-radius:var(--r-composer);padding:4px 5px 4px 10px}
[data-risk-side] .rk-note .mw-input{border:0;background:transparent;box-shadow:none;padding:0}
[data-risk-side] .rk-note:focus-within{border-color:var(--control-ring)}
[data-risk-side] .rk-note .mw-btn{border:0;border-radius:50%;background:var(--nav-hover);box-shadow:none}
[data-risk-side] .rk .mw-frame__panel .rk-prose{margin:0;font-size:14px;line-height:1.75;color:var(--ink)}
.rk-compact .rk-log{gap:0}
.rk-compact .rk-log>li{position:relative;grid-template-columns:minmax(0,auto) minmax(55%,1fr);padding:0 0 14px 18px;line-height:1.65}
.rk-compact .rk-log>li:not(:last-child)::after{content:"";position:absolute;left:5px;top:14px;bottom:-6px;border-left:1px solid var(--line)}
.rk-compact .rk-log>li::before{content:"";position:absolute;top:8px;left:2px;width:6px;height:6px;border-radius:50%;background:var(--muted)}
.rk-compact .rk-log>li:first-child::before{background:var(--green)}
.rk-compact time{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.rk-compact .rk-log>li>span{white-space:pre-wrap}
[data-risk-side] .rk .mw-frame__header .mw-frame__heading{flex:1;min-width:8ch}
[data-risk-side] .rk .mw-frame__heading h2{white-space:normal;line-height:1.45;font-size:1.35em;overflow-wrap:anywhere}
[data-risk-side] .rk>.mw-empty:only-child{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:safe center;text-align:center;gap:12px}
[data-risk-side] .rk>.mw-empty:only-child :is(h2,p){margin:0;line-height:1.6;text-wrap:pretty}
.rk-back{margin-bottom:4px}
.rk .mw-frame{height:auto;background:transparent}
.rk .mw-frame__header{padding:8px 0 16px;align-items:center}
.rk .mw-frame__panel{overflow:visible;padding:0}
[data-risk-side] .rk .mw-frame__header{padding:0 0 12px;gap:8px;flex-wrap:wrap}
.rk-muted{color:var(--muted);font-size:var(--type-body-size,13px);margin:4px 0}
.rk-loading{margin:8px 0}
.rk-label{display:block;color:var(--muted);font-size:var(--type-note-size,12px);font-weight:var(--weight-control);margin:0 0 4px}
.rk-h{display:flex;align-items:center;gap:8px;margin:0;font-size:var(--type-body-size,13px);font-weight:var(--weight-control)}
.rk-count{color:var(--muted);font-size:var(--type-note-size,12px);font-weight:var(--weight-body);font-variant-numeric:tabular-nums}
.rk-head{margin-bottom:16px}
.rk-filter{display:inline-flex;align-items:center;gap:6px;font-size:var(--type-note-size,12px);color:var(--muted);white-space:nowrap}
.rk-chip{display:inline-flex;align-items:center;gap:2px;max-width:240px;height:24px;padding:0 2px 0 8px;border-radius:var(--r-tag);background:var(--nav-hover);font-size:var(--type-note-size,12px);color:var(--ink)}
.rk-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rk-chip__clear{display:inline-grid;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:var(--r-tag);background:transparent;color:var(--muted);cursor:pointer}
.rk-chip__clear:hover,.rk-chip__clear:focus-visible{background:var(--nav-active);color:var(--ink)}
.rk-chip__clear svg{width:12px;height:12px}
.rk-group+.rk-group,.rk-closed{margin-top:20px}
.rk-group>.rk-h{padding:0 8px}
.rk-list{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column}
.rk-row{display:flex;align-items:center;gap:12px;min-height:44px;padding:6px 8px;border-radius:var(--r-row);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint)}
.rk-row:hover{background:var(--nav-hover)}
.rk-row:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.rk-mark{display:inline-grid;place-items:center;flex:none;width:24px}
.rk-row__text{flex:1;min-width:0}
.rk-row strong{display:block;font-weight:var(--weight-control);color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rk-row small{display:block;color:var(--muted);font-size:var(--type-note-size,12px)}
.rk-row__end{display:flex;align-items:center;gap:8px;max-width:35%;min-width:0}
.rk-owner{display:inline-flex;align-items:center;gap:4px;max-width:100%;color:var(--ink-soft);font-size:var(--type-note-size,12px);overflow-wrap:anywhere}
.rk-owner svg{width:14px;height:14px;flex:none}
.rk-more{display:flex;justify-content:center;margin-top:8px}
.rk-overview>.mw-empty{display:grid;justify-items:center;max-width:440px;margin:48px auto 0;text-align:center}
.rk-overview>.mw-empty>.mw-btn{margin-top:20px}
.rk-two{display:grid;grid-template-columns:minmax(0,1fr) 300px;grid-template-rows:auto 1fr;grid-template-areas:"main facts" "main side";gap:24px 32px;align-items:start}
.rk-main{grid-area:main}
.rk-facts{grid-area:facts}
.rk-side{grid-area:side}
.rk-col{display:flex;flex-direction:column;gap:24px;min-width:0}
.rk-compact{display:flex;flex-direction:column;gap:16px}
.rk-chead{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;color:var(--muted);font-size:var(--type-note-size,12px)}
[data-risk-side] .rk :is(.mw-btn,.mw-toggle){--control-h:var(--compact-h);min-height:var(--compact-h)}
[data-risk-side] .rk .mw-btn--icon-only,[data-risk-side] .rk .mw-toggle-group .mw-toggle{min-width:var(--compact-h)}
.rk-chead .mw-btn[data-rk-value=impact]{flex-direction:row-reverse;border:0;background:none;box-shadow:none;padding-inline:0;font-weight:var(--weight-body);color:var(--muted)}
.rk-chead .mw-btn[data-rk-value=impact]:hover{color:var(--ink)}
.rk-shortcuts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(114px,100%),1fr));gap:8px 10px;padding:14px 0;border-block:1px solid var(--line);align-items:center;position:relative}
.rk-shortcuts>.rk-sec{grid-column:1/-1}
.rk-shortcuts:empty,.rk-schedule:empty{display:none}
.rk-shortcuts>.rk-anchor,.rk-schedule .rk-anchor{position:static}
.rk-shortcuts>.rk-anchor>.rk-pop,.rk-schedule .rk-pop{left:0;top:100%;width:100%;min-width:0}
[data-risk-side] .rk .rk-shortcuts .mw-btn--ghost,[data-risk-side] .rk .mw-frame__action .mw-btn{background:transparent;border:0;box-shadow:none;color:var(--ink-soft)}
[data-risk-side] .rk .rk-shortcuts .mw-btn--ghost{justify-content:flex-start;padding-inline:3px;gap:7px;white-space:normal;text-align:start;overflow-wrap:anywhere;min-width:0}
[data-risk-side] .rk .rk-shortcuts .mw-btn--ghost:hover,[data-risk-side] .rk .mw-frame__action .mw-btn:hover{background:var(--nav-hover)}
[data-risk-side] .rk .rk-status-btn{background:var(--nav-hover);border:0;box-shadow:none}
.rk-sec{display:flex;flex-direction:column;gap:8px}
.rk-sec__head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}
.rk-prose{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7}
.rk-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.rk-actions--end{justify-content:flex-end}
.rk-anchor{position:relative;display:inline-flex}
.rk-pop{position:absolute;top:calc(100% + 4px);left:0;z-index:5;min-width:220px;scroll-margin:16px}
.rk-sec__head .rk-pop{left:auto;right:0}
.rk-pop--form{width:min(320px,80vw)}
.rk-pop--form form{display:flex;flex-direction:column;gap:6px}
.rk-status-btn{gap:4px}
.rk-status-btn svg{width:14px;height:14px}
.rk-dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px 12px;margin:0;align-items:center}
.rk-dl dt{color:var(--muted);font-size:var(--type-note-size,12px)}
.rk-dl dd{margin:0;min-width:0}
.rk-gridrow{display:flex;align-items:center;gap:10px}
.rk-badges{display:flex;flex-direction:column;align-items:flex-start;gap:4px}
.rk-note{display:flex;gap:6px}
.rk-note input{flex:1;min-width:0}
.rk-log{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:12px}
.rk-log>li{display:grid;grid-template-columns:16px minmax(0,1fr);gap:10px;align-items:start;font-size:var(--type-body-size,13px)}
.rk-log .mw-source__icon{display:flex;color:var(--muted);padding-top:2px}
.rk-log .mw-source__icon svg{width:14px;height:14px}
.rk-log .mw-source__meta{display:block;color:var(--muted);font-size:var(--type-note-size,12px)}
.rk-quote{display:block;margin-top:2px;padding-left:8px;border-left:2px solid var(--line);color:var(--ink-soft);white-space:pre-wrap;overflow-wrap:anywhere}
.rk-links{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rk-link{display:flex;align-items:center;gap:4px}
.rk-link__slot{flex:1;min-width:0;display:block;min-height:40px}
.rk-found{list-style:none;margin:4px 0 0;padding:0;max-height:240px;overflow:auto}
.rk-found:empty{display:none}
.rk-found__item{display:flex;align-items:center;min-height:44px;padding:4px 8px;border-radius:var(--r-row);cursor:pointer}
.rk-found__item:hover{background:var(--nav-hover)}
.rk-found__item:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}
.rk-found__item[aria-disabled=true]{cursor:default;background:transparent}
.rk-found__item strong{display:block;font-weight:var(--weight-control)}
.rk-found__item small{display:block;color:var(--muted);font-size:var(--type-note-size,12px)}
.rk-form{display:flex;flex-direction:column;gap:12px}
.rk-form__row{display:grid;grid-template-columns:auto auto minmax(160px,1fr);gap:12px;align-items:start}
[data-risk-side] .rk-form__row{grid-template-columns:minmax(0,1fr)}
.rk-review{display:flex;flex-direction:column;gap:8px}
.rk-review__line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rk-review-at{font-size:var(--type-body-size,13px);color:var(--ink-soft)}
.rk-review-focus{margin:0;font-size:var(--type-body-size,13px);white-space:pre-wrap;overflow-wrap:anywhere}
.rk-review-focus .rk-label{display:inline;margin-right:6px}
.rk:has(.rk-review-form){padding-block-end:72px}
.rk-anchor:has(.rk-review-form){flex-direction:column;align-items:flex-start;align-self:flex-start;max-width:100%;gap:4px}
.rk-pop:has(.rk-review-form){position:static;max-width:100%;scroll-margin-block-end:72px}
.rk-review-form .rk-calendar{width:100%}
.rk-review-form .rk-calendar .mw-calendar__day:disabled{color:var(--faint);background:transparent;cursor:default}
.rk-review-time{display:flex;align-items:center;gap:8px}
.rk-review-time .rk-label{margin:0}
.rk-review-time input{width:72px;font-variant-numeric:tabular-nums}
.rk-review-time .mw-btn--primary{margin-left:auto}
.rk-result{border-radius:var(--r-card);padding:10px 12px;background:var(--surface-soft)}
.rk-result__head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.rk-result__head .rk-label{margin:0}
@media (pointer:coarse){.rk-form .mw-toggle-group{height:auto;flex-wrap:wrap}
.rk-form .mw-toggle-group .mw-toggle{min-width:44px;min-height:44px}
.rk-chip__clear{width:44px;height:44px;margin:-10px -2px -10px 0}}
@container plugin-stage (max-width:959px){.rk-two{grid-template-columns:minmax(0,1fr);grid-template-rows:none;grid-template-areas:"facts" "main" "side"}}
@container plugin-stage (max-width:760px){.rk{padding-block:16px 48px;padding-inline:var(--mw-page-insets,16px)}}
@container plugin-stage (max-width:600px){.rk-form .mw-toggle-group{height:auto;flex-wrap:wrap}
.rk-form .mw-toggle-group .mw-toggle{min-width:var(--compact-h);min-height:var(--compact-h)}
.rk-form__row{grid-template-columns:minmax(0,1fr)}}
`;

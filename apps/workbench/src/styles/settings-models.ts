import { SERVICE_CONNECTION_PROGRESS_STYLES } from "../service-connection-parts.js";

/**
 * Layout only: controls, colours and focus treatments remain Design System owned. The first key's step progress is the
 * service-connection part's own (`SERVICE_CONNECTION_PROGRESS_STYLES`).
 */
export const MODEL_SETTINGS_STYLES = `
.model-settings-head,.model-settings-actions,.model-provider-detail-head,.model-list-actions,.model-row,.model-provider-row { display:flex; align-items:center; gap:8px; }
.model-settings-document { container:model-page / inline-size; min-width:0; }
.model-settings-document [hidden] { display:none; }
.model-settings-head,.model-settings-actions,.model-list-actions,.model-row { flex-wrap:wrap; }
.model-settings-head .settings-heading-title { flex:1; justify-content:flex-end; }
.model-settings-head .settings-heading-title h1 { flex:1; }
.model-settings-document .model-settings-head .mw-settings-help-btn { padding:0; width:32px; border-color:transparent; background:transparent; box-shadow:none; color:var(--muted); }
.model-settings-document .model-settings-head .mw-settings-help-btn:hover { color:var(--ink); background:var(--nav-hover); }
.model-settings-head .mw-settings-help-btn [data-slot=button-label],
.model-settings-head > span:not([hidden]) + .settings-heading-title h1 { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden; white-space:nowrap; }
.model-settings-document svg { width:16px; height:16px; flex-shrink:0; }
.model-settings-document .model-mark-sprite { position:absolute; width:0; height:0; overflow:hidden; }
.model-mark { width:24px; height:24px; display:grid; place-items:center; flex:none; color:var(--ink); }
.model-settings-document .model-mark svg { width:20px; height:20px; }
.model-settings-document .model-mark svg[data-brand] { width:100%; height:100%; stroke:none; fill:currentColor; }
:root[data-resolved-theme=dark] .model-mark :is([data-brand=deepseek],[data-brand=glm],[data-brand=qwen],[data-brand=lm-studio]) { filter:brightness(1.6) saturate(.75); }

.model-choices { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:26px 24px; }
.model-choices .model-templates,.model-settings-document .model-provider-list,.model-settings-document .model-form { margin:0; }
.model-templates { --inset:18px; --mark:24px; --gap:12px; }
.model-templates--cloud { grid-column:1/-1; --columns:3; }
.model-templates .mw-settings-section__rows { display:grid; grid-template-columns:repeat(var(--columns,1),minmax(0,1fr)); padding:0; }
.model-templates .mw-settings-section__head { flex-wrap:wrap; gap:2px 8px; min-height:24px; margin-bottom:10px; }
.model-templates .model-option { position:relative; display:flex; align-items:center; min-width:0; margin:0; }
.model-option::before { content:""; position:absolute; inset:0 var(--inset) auto; height:1px; background:var(--line); pointer-events:none; }
.model-option:first-child::before,.model-templates--cloud .model-option:nth-child(-n+3)::before { display:none; }
.model-option .model-mark,.model-option > svg,.model-option .mw-choice__check { position:absolute; pointer-events:none; z-index:1; }
.model-option .model-mark { left:var(--inset); width:var(--mark); height:var(--mark); }
.model-option > svg,.model-option .mw-choice__check { right:var(--inset); width:15px; color:var(--faint); }
.model-templates .model-option .mw-choice { width:100%; min-width:0; min-height:58px; height:auto; justify-content:flex-start; padding:10px calc(var(--inset) + 20px) 10px calc(var(--inset) + var(--mark) + var(--gap)); border-radius:0; gap:0; background:transparent; color:var(--ink); font-size:15px; font-weight:500; line-height:1.4; box-shadow:none; }
.model-option .mw-choice__label { white-space:normal; overflow-wrap:anywhere; min-width:0; }
.model-option .mw-choice:hover:not([aria-pressed=true]):not([aria-current=true]) { background:var(--nav-hover); box-shadow:none; }
.model-option .mw-choice:active { transform:none; background:var(--nav-active); }
.model-option .mw-choice[aria-pressed=true] { background:var(--nav-active); color:var(--ink); box-shadow:none; }
.model-option .mw-choice[aria-pressed=true] + svg { visibility:hidden; }
.model-option .mw-choice__check,.model-option:hover > svg { color:var(--ink); }
.model-settings-document .model-resume { margin-top:20px; }
.model-fallback-note { display:block; color:var(--muted); }
.model-fallback-facts { display:grid; gap:12px; margin:0; }
.model-fallback-fact { display:grid; grid-template-columns:minmax(88px,max-content) minmax(0,1fr); gap:16px; align-items:baseline; }
.model-fallback-fact dt { color:var(--muted); }
.model-fallback-fact dd { margin:0; color:var(--ink); overflow-wrap:anywhere; }
.model-provider-list .mw-settings-section__rows { padding:0; }
.model-provider-row { width:100%; gap:12px; padding:14px 18px; background:transparent; border:0; border-radius:0; color:var(--ink); text-align:left; cursor:pointer; }
.model-provider-row + .model-provider-row { border-top:1px solid var(--line); }
.model-provider-row:hover { background:var(--nav-hover); }
.model-provider-row:focus-visible { outline-offset:-3px; }
.model-provider-row > svg { color:var(--faint); }
.model-provider-name { flex:1; min-width:0; font-size:15px; font-weight:500; }
.model-provider-name,.model-provider-name small { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.model-provider-name small { margin-top:3px; font-size:12px; font-weight:400; color:var(--muted); }
.model-provider-row .mw-status { max-width:44%; white-space:normal; text-align:right; overflow-wrap:anywhere; }
.model-provider-detail { min-width:0; }
.model-provider-detail-head { flex-wrap:wrap; margin-bottom:16px; gap:12px; }
.model-provider-detail-head .mw-check-row { white-space:nowrap; }
.model-provider-detail-head h2 { margin:0; flex:1 1 auto; overflow-wrap:anywhere; font-size:20px; font-weight:var(--weight-title,600); }
[data-model-draft] .model-provider-detail-head { margin-bottom:6px; }
[data-model-draft] .model-mark { width:28px; height:28px; }
.model-provider-detail .model-instruction { margin:0 0 20px; font-size:13px; }
.model-form .mw-settings-section__rows { padding-inline:20px; }
.mw-card.model-facts { width:auto; margin:0 0 20px; box-shadow:none; }
.model-facts .mw-card__panel { padding-block:4px; container-type:inline-size; }
.model-facts .mw-setting-row { flex-wrap:nowrap; padding-block:10px; min-height:0; }
.model-facts .mw-setting-row:last-child { border-bottom:0; }
.model-facts .mw-setting-row__copy { flex:1 1 auto; }
.model-facts .mw-setting-row__control { flex:0 1 auto; max-width:60%; min-width:0; }
.model-facts .mw-setting-row__control > * { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
@container (max-width:480px) { .model-facts .mw-setting-row { flex-direction:column; align-items:flex-start; gap:4px; } .model-facts .mw-setting-row__copy { flex:none; } .model-facts .mw-setting-row__control { max-width:100%; justify-content:flex-start; } }
.model-form .model-advanced { margin:0; border-top:1px solid var(--line); padding:6px 0; }
.model-advanced > summary { font-size:13px; color:var(--ink-soft); }
.model-advanced > .mw-collapsible__body { gap:20px; padding-block:10px; }
.model-advanced-group { display:grid; gap:16px; min-width:0; }
.model-advanced-group + .model-advanced-group { padding-top:20px; border-top:1px solid var(--line); }
.model-advanced-group h3,.model-list h3 { font-size:13px; font-weight:var(--weight-title,600); margin:0; }
.model-advanced-group .model-field,.model-advanced > .mw-collapsible__body > .model-field { margin:0; }
.model-diagnostics { margin:0; padding:12px; border-radius:var(--r-tag); background:var(--surface-soft); color:var(--ink-soft); font:12px/1.6 var(--font-mono, ui-monospace, monospace); white-space:pre-wrap; overflow-wrap:anywhere; }
.model-field { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; margin:20px 0; }
.model-field .model-field-note { margin:0; overflow-wrap:anywhere; }
.model-field label,.model-field-label { color:var(--ink-soft); font-size:13px; }
.model-field > label[for],.model-list h3 { color:var(--ink); font-weight:500; }
.model-field .mw-input,.model-field .mw-select { width:100%; min-width:0; }
.model-list { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; margin:20px 0 14px; }
.model-field + .model-field,.model-field + [data-model-key-area]:not([hidden]),[data-model-key-area]:not([hidden]) + .model-list,.model-field + .model-list { border-top:1px solid var(--line); padding-top:20px; }
.model-advanced-group .model-field + .model-field { padding-top:0; border:0; }
@container model-page (min-width:571px) {
  .model-form .model-field:has(> label[for]),.model-list { grid-template-columns:minmax(112px,23%) minmax(0,1fr); column-gap:16px; }
  .model-field > label[for],.model-list h3 { align-self:start; line-height:20px; padding-block:6px; overflow-wrap:anywhere; }
  .model-field > label[for] ~ :not(label) { grid-column:2; justify-self:start; }
}
.model-field-note,.model-field-hint,[data-model-status] { font-size:12px; color:var(--muted); line-height:1.6; }
[data-model-status] { margin:0 0 16px; overflow-wrap:anywhere; }
[data-model-status]:empty { margin:0; }
.model-settings-document .settings-heading:has(.model-settings-head > span:not([hidden])) { margin-bottom:0; }
.model-settings-document .settings-heading:has(.model-settings-head > span:not([hidden])) + [data-model-status] { min-height:20px; margin:0 0 8px; }
[data-model-status][data-failed]{color:var(--red)}
[data-model-limited]:not([hidden]) { display:grid; justify-items:start; gap:4px; margin:16px 0; }
[data-model-limited] p { margin:0 0 8px; }
.model-save-bar { padding-top:16px; gap:12px; }
.model-save-bar .connection-progress { margin:0; }
.model-save-buttons { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-left:auto; }
.model-list-body { min-width:0; container:model-list / inline-size; }
[data-model-rows]:not(:empty) + .model-field-hint { display:none; }
.model-row { min-width:0; gap:8px; }
.model-row + .model-row { margin-top:10px; }
.model-row-id { flex:1 1 60px; min-width:0; }
.model-badge { font-size:12px; color:var(--muted); }
.model-list-actions { gap:4px 18px; margin-top:6px; }
.model-list-actions .mw-btn { padding-inline:0; font-weight:500; }
.model-row > .mw-btn { align-self:stretch; height:auto; min-width:32px; padding-inline:8px; border:0; background:transparent; box-shadow:none; color:var(--ink-soft); }
.model-row > .mw-btn:is(:hover,[aria-expanded=true]) { color:var(--ink); background:var(--nav-hover); }
.model-options { flex:1 0 100%; min-width:0; margin-block:4px; padding:16px; background:var(--surface-soft); border-radius:var(--r-row); }
.model-options [data-model-price] { margin:14px 0 0; border-top:1px solid var(--line); }
.model-parameters,.model-options [data-price-fields] { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; align-items:end; }
.model-row-flag { display:flex; flex-wrap:wrap; align-items:center; gap:6px; color:var(--ink-soft); font-size:12px; min-width:0; cursor:pointer; }
.model-row-flag .mw-input,.model-row-flag .mw-select { width:100%; min-width:0; }
.model-row-flag:has([data-model-compact]) { display:grid; grid-template-columns:minmax(0,1fr) auto; }
.model-row-flag [data-model-compact] { grid-column:1; }
.model-row-flag:has([data-model-vision]) { grid-column:span 2; }
.model-row-flag:has([data-model-effort]) { min-height:32px; }
.model-options .model-field-note { margin:14px 0 0; }
.model-row-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
@media (max-width:760px), (pointer:coarse) {
  /* The shared switch extends its touch target 4px past either side of the track. */
  .model-row .mw-switch { margin-inline-end:4px; }
  .model-row > .mw-btn,.model-row-id { min-height:44px; }
}
@container model-list (max-width:429px) {
  .model-row { gap:4px; }
  .model-row > .mw-btn { padding-inline:4px; gap:0; }
  .model-row > .mw-btn [data-slot=button-label] { position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden; }
  .model-options { padding:12px; }
  .model-parameters,.model-options [data-price-fields] { grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
  .model-row-flag:has([data-model-effort]) { grid-column:2; grid-row:2; }
}
.model-picker [role=listbox]:empty{display:none}
.model-picker-name{margin-left:8px;color:var(--muted);font-size:12px}
.model-picker [aria-selected=true]{color:var(--muted)}
.model-picker [aria-selected=true]::after{content:" ✓"}
[data-model-released] { padding:16px 0; color:var(--ink-soft); }
[data-model-released]:not([hidden]) { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
[data-model-released] p { flex-basis:100%; margin:0 0 4px; }
@container model-page (max-width:670px) {
  .model-templates { --inset:12px; --gap:8px; --mark:21px; }
  .model-choices { gap:20px 16px; }
  .model-templates .model-option .mw-choice { font-size:13px; }
  .model-option [data-short-label] .mw-choice__label { display:none; }
  .model-option [data-short-label]::before { content:attr(data-short-label); }
}
@container model-page (max-width:570px) {
  .model-choices { grid-template-columns:minmax(0,1fr); }
  .model-choices .model-templates { --columns:2; }
  .model-templates .model-option:nth-child(2)::before { display:none; }
  .model-templates--cloud .model-option:nth-child(3)::before { display:block; }
  .model-templates .model-option:last-child:nth-child(odd) { grid-column:1/-1; }
  .model-templates .model-option .mw-choice { min-height:54px; }
  .model-provider-detail-head h2 { flex-basis:calc(100% - 44px); }
  .model-provider-row { padding-inline:12px; gap:8px; }
  .model-form .mw-settings-section__rows { padding-inline:12px; }
  .model-save-bar [data-model-check-progress] { flex-basis:100%; }
}
@container model-page (max-width:405px) {
  .model-choices .model-templates--custom { --columns:1; }
  .model-templates--custom .model-option:nth-child(2)::before { display:block; }
  .model-templates { --inset:10px; --gap:7px; --mark:19px; }
  .model-settings-head .settings-heading-title { flex-basis:max-content; }
  .model-settings-head .model-settings-actions { margin-left:auto; }
  .model-save-buttons { gap:4px; }
}
@container model-page (max-width:312px) {
  .model-choices .model-templates { --columns:1; }
  .model-choices .model-templates .model-option:nth-child(2)::before { display:block; }
}
${SERVICE_CONNECTION_PROGRESS_STYLES}`;

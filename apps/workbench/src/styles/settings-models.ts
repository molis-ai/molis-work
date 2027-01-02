import { SERVICE_CONNECTION_PROGRESS_STYLES } from "../service-connection-parts.js";

/**
 * Layout only: controls, colours and focus treatments remain Design System owned. The first key's step progress is the
 * service-connection part's own (`SERVICE_CONNECTION_PROGRESS_STYLES`).
 */
const MODEL_SETTINGS_BODY = `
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
.model-templates { --inset:8px; --mark:24px; --gap:12px; }
.model-templates--cloud { grid-column:1/-1; --columns:3; }
.model-templates .mw-settings-section__rows { display:grid; grid-template-columns:repeat(var(--columns,1),minmax(0,1fr)); padding:0; }
.model-templates .mw-settings-section__head { flex-wrap:wrap; gap:2px 8px; min-height:24px; margin-bottom:10px; }
.model-templates .mw-settings-section__head h2 { font-size:12px; font-weight:500; color:var(--muted); letter-spacing:.01em; }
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
.model-uses { margin-top:10px; }
.model-judgment-key { display:flex; flex-wrap:wrap; gap:8px; max-width:420px; margin:0 0 12px; }
.model-judgment-key[hidden] { display:none; }
.model-judgment-key .mw-input { flex:1 1 160px; min-width:0; }
.model-fallback-facts { display:grid; gap:12px; margin:0; }
.model-fallback-fact { display:grid; grid-template-columns:minmax(88px,max-content) minmax(0,1fr); gap:16px; align-items:baseline; }
.model-fallback-fact dt { color:var(--muted); }
.model-fallback-fact dd { margin:0; color:var(--ink); overflow-wrap:anywhere; }
.model-provider-list .mw-settings-section__rows { padding:0; }
.model-provider-row { width:100%; gap:12px; padding:14px 8px; background:transparent; border:0; border-radius:0; color:var(--ink); text-align:left; cursor:pointer; }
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
.mw-card.model-facts { width:auto; margin:0 0 20px; box-shadow:none; }
.model-facts .mw-card__panel { padding-block:4px; container-type:inline-size; }
.model-facts .mw-setting-row { flex-wrap:nowrap; padding-block:10px; min-height:0; }
.model-facts .mw-setting-row:last-child { border-bottom:0; }
.model-facts .mw-setting-row__control { flex:0 1 auto; max-width:60%; min-width:0; }
.model-facts .mw-setting-row__control > * { min-width:0; white-space:normal; overflow-wrap:anywhere; }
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
/* Keep the ID level with its actions even where narrow settings pages make ordinary fields taller. */
.model-settings-document .model-row > .mw-input.model-row-id { flex:1 1 60px; min-width:0; min-height:var(--compact-h); }
.model-badge { font-size:12px; color:var(--muted); }
.model-list-actions { gap:4px 18px; margin-top:6px; }
.model-list-actions .mw-btn { padding-inline:0; font-weight:500; }
.model-row > .mw-btn { align-self:center; min-width:var(--compact-h); padding-inline:8px; border-color:transparent; background:transparent; box-shadow:none; color:var(--ink-soft); }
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
  .model-templates { --inset:8px; --gap:8px; --mark:21px; }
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
  .model-provider-row { gap:8px; }
  .model-save-bar [data-model-check-progress] { flex-basis:100%; }
}
@container model-page (max-width:405px) {
  .model-choices .model-templates--custom { --columns:1; }
  .model-templates--custom .model-option:nth-child(2)::before { display:block; }
  .model-templates { --inset:8px; --gap:7px; --mark:19px; }
  .model-settings-head .settings-heading-title { flex:1 1 auto; min-width:0; }
  .model-settings-head .model-settings-actions { margin-left:auto; }
  .model-save-buttons { gap:4px; }
  .model-fallback-fact { grid-template-columns:minmax(0,1fr); gap:2px; }
  .model-provider-detail-head .mw-check-row { white-space:normal; }
}
.model-settings-document .mw-settings-section.model-managed-track,
.model-settings-document .model-custom-track,
.model-settings-document .mw-settings-section.model-provider-list { padding:18px 20px; border:1px solid var(--line-strong); border-radius:var(--r-card,12px); background:color-mix(in srgb,var(--rail) 45%,var(--paper)); }
.model-tracks { display:grid; grid-template-columns:minmax(0,1fr); gap:20px; }
.model-settings-document .mw-settings-section.model-managed-track { margin:0; }
.model-settings-document .model-managed-track .mw-settings-section__rows::after,
.model-settings-document .model-custom-track .mw-settings-section__rows::after,
.model-settings-document .model-provider-list .mw-settings-section__rows::after { display:none; }
.model-settings-document .model-managed-track .mw-settings-section__rows { padding-bottom:0; }
.model-settings-document .model-managed-track .mw-setting-row:last-of-type { border-bottom:0; padding-bottom:4px; }
.model-settings-document .model-managed-track .mw-settings-section__head { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:6px 12px; margin-bottom:8px; }
.model-settings-document .model-managed-track .mw-settings-section__head > h2,
.model-settings-document .model-custom-head h2,
.model-settings-document .model-provider-list .mw-settings-section__head > h2 { margin:0; font-size:17px; font-weight:var(--weight-title,600); line-height:1.3; letter-spacing:-.01em; color:var(--ink); }
.model-settings-document .model-managed-track .mw-settings-section__head > h2 { grid-column:1; grid-row:1; }
.model-settings-document .model-managed-track .mw-settings-section__head > .model-managed-subscribe { grid-column:2; grid-row:1; margin-inline-start:0; white-space:nowrap; }
.model-settings-document .model-managed-track .mw-settings-section__head > .model-managed-space { grid-column:1/-1; grid-row:2; justify-self:start; }
.model-managed-space { display:inline-flex; align-items:center; padding:2px 8px; border-radius:var(--r-tag,6px); font-size:11px; font-weight:500; color:var(--ink-soft); background:var(--rail); border:1px solid var(--line); }
.model-managed-subscribe { margin-inline-start:auto; text-decoration:none; gap:4px; }
.model-managed-subscribe svg { width:14px; height:14px; color:var(--muted); transition:transform var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
.model-managed-subscribe:hover svg { transform:translateX(2px); color:var(--ink); }
.model-managed-subtitle { margin:0 0 12px; font-size:13px; color:var(--muted); line-height:1.5; }
.model-managed-row--dim { opacity:.55; }
.model-managed-warning { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px 14px; margin-top:12px; padding:10px 14px; border-radius:var(--r-row,10px); background:var(--amber-soft); border:1px solid var(--line); }
.model-managed-warning p { margin:0; font-size:13px; color:var(--ink); }
.model-managed-warning__actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.model-managed-warning__actions .model-managed-subscribe { margin-inline-start:0; }
.model-managed-note { margin:10px 0 0; font-size:12px; color:var(--muted); line-height:1.5; }
.model-custom-head { margin:0 0 18px; }
.model-custom-head__row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 12px; margin-bottom:6px; }
.model-custom-head .model-managed-subtitle { margin-bottom:0; }
@container model-page (max-width:480px) {
  .model-settings-document .model-managed-track .mw-settings-section__head { grid-template-columns:minmax(0,1fr); }
  .model-settings-document .model-managed-track .mw-settings-section__head > .model-managed-subscribe { grid-column:1; grid-row:3; justify-self:start; white-space:normal; }
}
@container model-page (max-width:312px) {
  .model-choices .model-templates { --columns:1; }
  .model-choices .model-templates .model-option:nth-child(2)::before { display:block; }
}
`;
export const MODEL_SETTINGS_STYLES = /* @__PURE__ */ (() => MODEL_SETTINGS_BODY + SERVICE_CONNECTION_PROGRESS_STYLES)();

/**
 * A service's own part on 设置 › 外部连接, in its dialog or under the box: the account's four rows in a card, the ways to connect and the
 * folded 高级. The page's lines are `connection-page.ts`; the step progress comes once, with the model settings' sheet that both settings
 * sheets carry.
 */
const CONNECTOR_EXPERIENCE_BODY_0 = /* @__PURE__ */ (() => `
  .mcp-permissions { display: grid; gap: 6px; overflow-wrap: anywhere; }
  .mcp-permissions h4 { margin: 12px 0 0; font: inherit; font-weight: var(--weight-control); }
  .mcp-permissions small { color: var(--muted); }
  .mcp-permissions [data-mcp-saved] > div { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .mcp-permissions .mw-well { padding: 12px; border-radius: var(--r-row); }
  [data-connectors-settings] [hidden] { display: none !important; }
  [data-connectors-settings] .mw-input { min-width: 0; width: 100%; min-height: 42px; }
  [data-connectors-settings] .mw-btn:not(.mw-settings-help-btn) { min-height: var(--compact-h); max-width: 100%; white-space: normal; }
  [data-connectors-settings] a { text-underline-offset: 3px; }
  [data-connectors-settings] :is(button, a, input, select, textarea, summary):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  [data-connectors-settings] .settings-state { line-height: 1.5; }
  .settings-connector-panel { display: grid; gap: 16px; min-width: 0; }
  .settings-connector-source { margin: 0; }
  .settings-connector-source small { color: var(--muted); font-size: 12px; }
  /* One account: its four rows in a card, its actions under them, what an action answered in its own box. */
  .settings-connection-account, .settings-connection-manage { display: grid; gap: 12px; min-width: 0; }
  .mw-card.connection-facts { width: auto; max-width: 100%; container: connection-facts / inline-size; }
  .connection-facts .mw-card__panel { padding: 0 16px; }
  /* Four setting rows (settings-rows.ts) whose control is a fact: each stays on one line, the fact cut short before its name is. */
  .connection-facts .mw-setting-row { flex-wrap: nowrap; padding: 10px 0; gap: 16px; }
  .connection-facts .mw-setting-row:last-child { border-bottom: 0; }
  .connection-facts .mw-setting-row__copy { flex: 1 1 auto; }
  .connection-facts .mw-setting-row__copy > strong { white-space: nowrap; }
  .connection-facts .mw-setting-row__copy > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .connection-facts .mw-setting-row__control { flex: 0 1 auto; min-width: 0; max-width: 60%; flex-wrap: nowrap; color: var(--ink); }
  .connection-facts .mw-setting-row__control > :is(strong, span) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .connection-facts .mw-setting-row__control > strong { font-weight: 500; }
  .connection-facts .mw-setting-row__control > [data-connection-state], .connection-facts [data-connection-retry-at] { display: flex; }
  .connection-facts .mw-setting-row__control .mw-status { max-width: 100%; min-width: 0; }
  .connection-facts .mw-status > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .connection-addresses .mw-setting-row { align-items: start; }
  .connection-addresses .mw-setting-row__copy > :is(strong, span) { white-space: normal; }
  .connection-addresses .mw-setting-row__control > div { min-width: 0; overflow-wrap: anywhere; text-align: start; }
  .connection-facts small { color: var(--muted); font-size: 12px; }
  [data-connectors-settings] :is(.settings-connection-account, .settings-connection-manage, .settings-connection-switch) .settings-connection-row__actions { grid-column: auto; border-top: 0; padding-top: 0; }
  .settings-connection-switch { display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line-strong); border-radius: 10px; min-width: 0; }
  .settings-connection-switch label { min-width: 0; overflow-wrap: anywhere; }
  /* Each choice's mark sits on the centre of its words' first line (visual-order mark-offset): a 20px line, the 16px mark 2px down. */
  .settings-connection-switch .mw-check-row { line-height: 20px; }
  .settings-connection-switch .mw-check-row > .mw-radio { margin-top: 2px; }
  .settings-connection-switch .mw-field__hint { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  /* 高级: each account's own settings in a box, then the other ways to connect. */
  .settings-connector-advanced { border-top: 1px solid var(--line); }
  .settings-connector-advanced > .mw-collapsible__body { gap: 16px; padding-top: 4px; }
  .settings-connection-manage { padding: 16px; border: 1px solid var(--line); border-radius: 10px; }
  .settings-connection-manage > h4 { margin: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  [data-connectors-settings] form.settings-connection-inline { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px 12px; margin: 0; color: inherit; font-size: 13px; }
  form.settings-connection-inline > .settings-connector-field { flex: 1 1 200px; }
  form.settings-connection-inline > .mw-btn { flex: none; }
  /* A key the check refused says so on its own line under the field and its button. */
  form.settings-connection-inline > .mw-field__error { flex: 1 0 100%; }
  .settings-connection-scopes { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
  .settings-connector-add.mw-collapsible { border-top: 1px solid var(--line); }
  .settings-connector-draft { display: grid; gap: 8px; }
  [data-connectors-settings] .settings-connector-method { padding: 0; border: 0; }
  .settings-connector-flow { display: grid; gap: 16px; min-width: 0; }
  [data-connectors-settings] .settings-connector-flow p, .settings-connector-help p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; max-width: 70ch; }
  .settings-connector-flow > .mw-btn, .settings-connector-auth > .mw-btn { justify-self: start; }
  [data-connectors-settings] .settings-connector-auth { gap: 16px; }
  [data-connectors-settings] .settings-connector-steps { display: grid; gap: 24px; padding: 0; margin: 0; list-style: none; counter-reset: connect-step; }
  [data-connectors-settings] .settings-connector-steps > li { display: grid; gap: 12px; padding-left: 32px; position: relative; counter-increment: connect-step; }
  [data-connectors-settings] .settings-connector-steps > li::before { content: counter(connect-step); position: absolute; top: 0; left: 0; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; line-height: 22px; }
  [data-connectors-settings] .settings-connector-steps > li:only-child { padding-left: 0; }
  [data-connectors-settings] .settings-connector-steps > li:only-child::before { content: none; }
  .settings-connector-steps > li > strong { font-size: 15px; font-weight: 500; line-height: 22px; }
  [data-connectors-settings] .settings-connector-field { font-size: 13px; gap: 8px; }
  .settings-connector-links { display: flex; flex-wrap: wrap; gap: 4px 16px; }
  [data-connectors-settings] .settings-connector-links a { min-height: 36px; width: auto; font-size: 13px; display: inline-flex; align-items: center; gap: 8px; color: var(--blue-dark); overflow-wrap: anywhere; }
  .settings-connector-links svg { width: 14px; height: 14px; flex: none; }
  .settings-connector-copy { display: flex; align-items: center; gap: 12px; padding: 12px 12px; border-radius: 8px; background: var(--rail); }
  .settings-connector-copy code { overflow-wrap: anywhere; font: 12px/1.6 var(--font-mono, monospace); min-width: 0; flex: 1; }
  .settings-connector-copy button { flex: none; }
  /* One command on one line (D5-04 缺模块): it scrolls sideways rather than breaking, so what is copied is what is read. */
  .settings-connector-copy--line { min-width: 0; }
  .settings-connector-copy--line code { white-space: nowrap; overflow-x: auto; overflow-wrap: normal; }
  /* The official client's state on this machine (settings-connector-guide renderCliState): every state is in the markup, one shows. */
  /* One column no wider than the card: a long command scrolls in its own box instead of widening the page. */
  .settings-connector-cli { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; justify-items: start; }
  .settings-connector-cli > * { margin: 0; }
  .settings-connector-cli > [data-cli-when], .settings-connector-cli > [data-cli-checking] { display: none; justify-self: stretch; }
  .settings-connector-cli > [data-cli-when] > p { margin: 0 0 8px; }
  .settings-connector-cli > [data-cli-when] > [data-cli-detect] { margin-top: 4px; }
  .settings-connector-cli[data-cli-state="unchecked"] > [data-cli-when="unchecked"], .settings-connector-cli[data-cli-state="missing_program"] > [data-cli-when="missing_program"],
  .settings-connector-cli[data-cli-state="missing_module"] > [data-cli-when="missing_module"], .settings-connector-cli[data-cli-state="check_failed"] > [data-cli-when="check_failed"],
  .settings-connector-cli[data-cli-state="ready"] > [data-cli-when="ready"] { display: block; }
  /* Only while the person's check runs (its button is off meanwhile). */
  .settings-connector-cli[data-cli-busy] > [data-cli-checking] { display: block; color: var(--muted); }
  .settings-connector-cli__version { color: var(--muted); font-variant-numeric: tabular-nums; }
  .settings-connector-cli__version::before { content: "·"; margin-inline: 8px; }
  .settings-connector-cli__version:empty { display: none; }
  .settings-connector-help { border-top: 1px solid var(--line); padding-top: 12px; }
  .settings-connector-request__footer { margin-top: 20px; border-top: 1px solid var(--line); padding-top: 16px; }
  [data-connectors-settings] summary { cursor: pointer; min-height: 40px; align-content: center; font-size: 13px; color: var(--ink-soft); }
  .settings-connector-help[open] > :not(summary) { margin-top: 12px; }
`)();
const CONNECTOR_EXPERIENCE_BODY_1 = /* @__PURE__ */ (() => `  .settings-connector-pending { display: grid; gap: 8px; }
  .settings-connector-alternative { border-top: 1px solid var(--line); padding: 8px 0; }
  .settings-connector-alternative > summary { font-weight: 500; }
  .settings-connector-alternative > summary small { margin-left: 12px; color: var(--muted); font-weight: 400; }
  .settings-connector-alternative[open] .settings-connector-method { padding: 12px 0 16px; }
  .settings-connector-next { display: grid; gap: 12px; border-top: 1px solid var(--line); padding-top: 16px; }
  /* With a way back open, 连好以后 gives way to the return bar: once connected the person goes back (specs/draft-and-return §4). */
  body[data-settings-has-return] [data-connector-next] { display: none; }
  .settings-connector-next h3 { font-size: 13px; font-weight: 600; margin: 0; }
  .settings-connector-next__step { display: grid; justify-items: start; gap: 8px; }
  .settings-connector-next p { color: var(--ink-soft); font-size: 13px; line-height: 1.65; margin: 0; max-width: 65ch; }
  /* What an action or a connection answered sits in a box of its own, so it reads apart from the controls around it. */
  .settings-connector-feedback, [data-protocol-result], [data-connectors-settings] .settings-connection-result { padding: 12px 16px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--rail); overflow-wrap: anywhere; min-width: 0; }
  .settings-connector-feedback:focus { outline: none; }
  [data-connectors-settings] [data-tone=error] { border-color: var(--red); }
  [data-connectors-settings] [data-tone=error] > p { color: var(--red); }
  [data-connectors-settings] :is([data-protocol-result], .settings-connector-feedback, .settings-connection-result) > p { font-size: 13px; line-height: 1.6; margin: 0 0 8px; }
  [data-connectors-settings] :is([data-protocol-result], .settings-connector-feedback, .settings-connection-result) > :last-child { margin-bottom: 0; }
  [data-connectors-settings] .settings-connection-result > ul { display: grid; gap: 8px; padding-left: 16px; font-size: 13px; }
  [data-connectors-settings] .settings-connection-result:focus { outline: none; }
  [data-connectors-settings] .settings-connection-row__actions { border-top: 0; padding-top: 4px; }
  @media (max-width: 760px) {
    [data-connectors-settings] summary { min-height: var(--compact-h); }
    .settings-connector-copy { align-items: start; flex-direction: column; }
    .settings-connector-copy--line { align-items: center; flex-direction: row; }
    .settings-connector-alternative > summary small { display: block; margin: 4px 0 8px 16px; }
    [data-connectors-settings] .settings-connector-steps > li { padding-left: 24px; }
    .connection-facts .mw-card__panel { padding: 0 12px; }
    .settings-connection-switch, .settings-connection-manage { padding: 12px; }
  }
  /* Narrow content (a phone, or a window whose content area is narrow beside the sidebar): each fact's value goes under its label,
     flush left with it, still one line each. The card's own width decides, not the window's. */
  @container connection-facts (max-width: 600px) {
    [data-connectors-settings] .connection-facts .mw-setting-row { flex-direction: column; align-items: stretch; gap: 4px; }
    .connection-facts .mw-setting-row__copy { flex: none; }
    .connection-facts .mw-setting-row__copy > :is(strong, span) { white-space: normal; overflow-wrap: anywhere; }
    .connection-facts .mw-setting-row__control { max-width: 100%; justify-content: flex-start; text-align: start; }
    .connection-facts .mw-setting-row__control > :is(strong, span),
    .connection-facts .mw-status > span:last-child { white-space: normal; overflow-wrap: anywhere; }
  }`)();
export const CONNECTOR_EXPERIENCE_STYLES = /* @__PURE__ */ (() => CONNECTOR_EXPERIENCE_BODY_0 + CONNECTOR_EXPERIENCE_BODY_1 + "\n")();

export const CAPABILITIES_STYLES = `
  /* The standalone section and the cover's current panel put scrolling inside the editor. */
  :is(.settings-page, .settings-stage) .settings-content:has(> .capabilities-system-editor[data-expanded="true"]:not([hidden])) {
    display: flex; flex-direction: column; min-height: 0; padding: 0; overflow: hidden;
  }
  :is(.settings-page, .settings-stage) .settings-content > .capabilities-system-editor[data-expanded="true"]:not([hidden]) {
    display: flex; flex-direction: column; flex: 1; width: 100%; max-width: none; min-height: 0; margin: 0; overflow: hidden;
  }
  .capabilities-system-editor { position: relative; background: var(--paper); }
  /* The settings document already owns the directory's insets and scrollport. */
  :is(.settings-page, .settings-stage) .settings-content > .capabilities-system-editor[data-expanded="false"] > .plugin-stage-list.mw-stage-tree {
    position: static; width: 100%; height: auto; padding: 0; overflow: visible; margin: 0;
  }
  @container mw-page-head (max-width: 520px) {
    .capabilities-system-editor .mw-page-head h1 { flex-basis: 96px; font-size: 20px; line-height: 1.3; white-space: normal; overflow-wrap: anywhere; }
    .capabilities-system-editor .mw-settings-help-btn { padding-inline: 0; width: 44px; }
    .capabilities-system-editor .mw-settings-help-btn [data-slot=button-label] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
  .capabilities-system-editor[data-expanded="true"] > .plugin-stage-list { display: none; }
  .capabilities-system-editor > .plugin-stage-workspace { position: absolute; inset: 0; overflow: hidden; }
  .capabilities-system-editor .plugin-stage-list .mw-stage-entry { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 56px; padding: 12px; color: var(--ink); background: transparent; border: 0; border-bottom: 1px solid var(--line); text-align: left; }
  .capabilities-system-editor .mw-stage-leading { flex: 1 0 min(240px, 40%); min-width: 0; }
  .capabilities-system-editor .plugin-stage-list .plugin-stage-kind { flex: none; }
  .capabilities-system-editor .plugin-stage-list .plugin-stage-fact { flex: 0 1 auto; max-width: 160px; }
  .capabilities-system-editor .mw-stage-entry:hover { background: var(--nav-hover); }
  .capabilities-system-editor .mw-stage-entry strong { font-size: 15px; font-weight: 500; }
  .capabilities-system-editor .mw-empty { padding: 32px; }
  .capability-filters { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; margin-top: 24px; }
  .capability-filters label { display: grid; gap: 8px; font-size: 12px; color: var(--muted); min-width: 0; }
  .capability-filters :is(input, select) { width: 100%; min-width: 0; max-width: 260px; min-height: 36px; padding: 8px 12px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--paper); color: var(--ink); }
  .capability-library .capability-row { text-decoration: none; }
  .capability-index > .capability-links { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,210px),1fr)); gap: 28px; }
  .capability-index .capability-row { display: grid; gap: 8px; min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
  .capability-index .capability-row small, .capability-count { font-size: 12px; color: var(--muted); }
  .capability-index .capability-row strong { font-size: 20px; font-weight: 460; }
  .capability-library.kit-reading > :is(.kit-toolbar,.kit-tools,.library-note), .capability-library .library-types[hidden] { display: none; }
  .capability-library .library-note { margin-block: 24px; }
  .capability-library .library-types:not([hidden]) { display: flex; min-width: 0; }
  .capability-library[data-kit-settings]:not(:has([role=alert],.mw-empty--error)) .capability-index > :is(.capability-count, .capability-links, .settings-empty) { display: none; }
  .capability-status { white-space: nowrap; font-size: 12px; color: var(--ink-soft); }
  .capability-status.is-unavailable { color: var(--muted); }
  .capability-detail { min-width: 0; overflow-wrap: anywhere; }
  .capability-detail header h2 { margin: 12px 0; font-size: 24px; letter-spacing: -.02em; }
  .capability-detail p { color: var(--muted); line-height: 1.65; max-width: 70ch; overflow-wrap: anywhere; }
  .capability-detail-meta { color: var(--muted); font-size: 13px; display: flex; flex-wrap: wrap; gap: 10px; }
  .capability-detail section { margin-top: 28px; }
  .capability-detail section h3 { margin: 18px 0 8px; font-size: 15px; font-weight: 500; }
  .capability-facts { display: grid; grid-template-columns: fit-content(30%) minmax(0,1fr); align-items: baseline; margin: 0; padding-block: 18px; gap: 14px 28px; line-height: 1.65; }
  .capability-facts dt { font-size: 13px; color: var(--muted); }
  .capability-facts dd { margin: 0; color: var(--ink); font-size: 15px; }
  .capability-fields { margin: 0; }
  .capability-fields > div { padding: 6px 0; }
  @container kit (max-width: 420px) {
    .capability-status { white-space: normal; overflow-wrap: anywhere; }
    .capability-facts { grid-template-columns: minmax(0,1fr); gap: 4px; }
    .capability-facts dd:not(:last-child) { margin-bottom: 12px; }
    .capability-detail section { margin-top: 20px; }
  }
  .capability-fields dt { display: flex; flex-wrap: wrap; gap: 12px; align-items: baseline; }
  .capability-fields :is(small, dd) { color: var(--muted); font-size: 12px; }
  .capability-fields dd { margin: 4px 0 0; }
  .capability-contract summary { cursor: pointer; padding: 10px 0; font-size: 13px; color: var(--ink-soft); }
  .capability-contract pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.6; padding: 12px; border-radius: var(--r-row); background: var(--paper); }
  .capability-detail code { overflow-wrap: anywhere; }
  .capability-uses { display: grid; gap: 14px; list-style: none; margin: 0; padding: 0; }
  .capability-uses li { display: grid; gap: 3px; }
  .capability-uses strong { font-weight: 400; }
  .capability-uses span { color: var(--muted); }
  .capability-empty { align-self: center; padding: 32px; text-align: center; color: var(--muted); }
  .capability-empty h2 { font-size: 15px; color: var(--ink); font-weight: 500; }
  .capability-back { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; margin-bottom: 12px; color: var(--ink-soft); text-decoration: none; }
  .capability-back:hover { color: var(--ink); }
  .capability-back svg { width: 16px; height: 16px; }
  .capability-unavailable { padding: 12px; background: var(--rail); border-radius: 6px; }
  [data-history-views][data-bound] [data-history-list] { margin-top: 8px; }
  [data-history-views][data-bound] [data-history-list] > header { display: none; }
  .capability-history article { padding: 16px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
  .mw-settings-section__rows > .capability-history > article:last-child { border-bottom: 0; }
  .capability-history article header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; }
  .capability-history :is(p, time) { color: var(--muted); font-size: 12px; }
  :is(.settings-page, .settings-stage) :is(a, input, select, summary, button):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mcp-access { margin-bottom: 32px; }
  .mcp-access-search { margin: 0; }
  .mcp-access [hidden] { display: none !important; }
  .mcp-access-row .mw-object-row__state { max-width: 45%; white-space: normal; overflow-wrap: anywhere; }
  .mcp-access-row .mw-object-row__action { display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; }
  .mcp-access-row .mw-object-row__action button { max-width: 100%; white-space: normal; }
  .mcp-access-feedback { color: var(--ink-soft); line-height: 1.6; overflow-wrap: anywhere; }
  .mcp-access-feedback[data-tone="error"] { color: var(--red); }
  @media (max-width: 760px) {
    :is(.settings-page, .settings-stage) .mcp-access input { min-height: 44px; }
    :is(.settings-page, .settings-stage) .mcp-access button { min-height: var(--compact-h); }
    .mcp-access-row :is(summary,button) { min-height: var(--compact-h); }
    .mcp-access-row .mw-object-row__action button { white-space: normal; max-width: 100%; }

    .capabilities-system-editor .mw-stage-entry :is(.plugin-stage-fact, .plugin-stage-meta) { display: none; }
    .capability-filters { gap: 12px; }
    .capability-filters label { flex: 1 1 40%; }
    .capability-filters :is(input, select) { min-height: 44px; max-width: none; }
    .capability-filters button { min-height: var(--compact-h); max-width: none; }
    .capability-status { white-space: normal; overflow-wrap: anywhere; }
    .capability-back { min-height: var(--compact-h); }
    .capability-contract summary { min-height: 44px; }
  }
`;

import { SERVICE_CONNECTION_PROGRESS_STYLES } from "../service-connection-parts.js";

/**
 * Layout only: controls, colours and focus treatments remain Design System owned. The first key's step progress is the
 * service-connection part's own (`SERVICE_CONNECTION_PROGRESS_STYLES`).
 */
export const MODEL_SETTINGS_STYLES = `
.model-settings-head,.model-settings-actions,.model-provider-detail-head,.model-list-head,.model-row,.model-provider-row { display:flex; align-items:center; gap:8px; }
.model-settings-head,.model-list-head { justify-content:space-between; }
.model-settings-actions,.model-row { flex-wrap:wrap; }
.model-settings-panes { display:grid; grid-template-columns:minmax(140px,200px) minmax(0,1fr); gap:32px; margin-top:24px; }
.model-provider-list { display:flex; flex-direction:column; gap:4px; }
.model-provider-group,.model-list h3 { font-size:12px; font-weight:400; color:var(--muted); }
.model-provider-row { width:100%; padding:8px; border:0; border-radius:6px; background:transparent; color:var(--ink); text-align:left; }
.model-provider-row:hover { background:var(--nav-hover); }
.model-provider-row.is-current { background:var(--nav-active); }
.model-provider-detail { min-width:0; }
.model-provider-detail.mw-empty,.mw-empty .mw-choice-group { justify-items:center; justify-content:center; text-align:center; }
.model-provider-detail-head { flex-wrap:wrap; margin-bottom:24px; }
.model-provider-detail-head .mw-check-row { white-space:nowrap; }
.model-provider-detail-head h2 { margin:0; flex:1; font-size:15px; font-weight: var(--weight-title, 600); }
.model-section { margin: 8px 0 4px; }
.model-section h3 { margin: 24px 0 0; font-size: 13px; font-weight: 500; }
.mw-card.model-facts { width:auto; margin:0 0 8px; }
.model-facts .mw-card__panel { padding-block:4px; container-type:inline-size; }
.model-facts .mw-setting-row { flex-wrap:nowrap; }
.model-facts .mw-setting-row:last-child { border-bottom:0; }
.model-facts .mw-setting-row__copy { flex:1 1 auto; }
.model-facts .mw-setting-row__control { flex:0 1 auto; max-width:60%; min-width:0; }
.model-facts .mw-setting-row__control > * { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
@container (max-width:480px) { .model-facts .mw-setting-row { flex-direction:column; align-items:flex-start; gap:4px; } .model-facts .mw-setting-row__copy { flex:none; } .model-facts .mw-setting-row__control { max-width:100%; justify-content:flex-start; } }
.model-advanced { margin: 24px 0 8px; }
.model-advanced>.mw-collapsible__body{gap:24px}.model-advanced .model-field{margin:0}
.model-diagnostics { margin:0; padding:12px; border-radius:var(--r-tag); background:var(--surface-soft); color:var(--ink-soft); font:12px/1.6 var(--font-mono, ui-monospace, monospace); white-space:pre-wrap; overflow-wrap:anywhere; }
.model-field { display:grid; gap:8px; margin:24px 0; }
.model-field label,.model-field-label { color:var(--ink-soft); font-size:12px; }
.model-field .mw-input,.model-field .mw-select { width:100%; min-width:0; }
.model-field-note,.model-field-hint,.model-save-note,[data-model-status] { font-size:12px; color:var(--muted); line-height:1.6; }
[data-model-status] { min-height:20px; }
[data-model-status][data-failed]{color:var(--red)}
[data-model-limited]:not([hidden]) { display:grid; justify-items:start; gap:4px; margin:16px 0; }
[data-model-limited] p { margin:0 0 8px; }
.model-save-bar { padding-top:16px; border-top:1px solid var(--line); }
.model-save-bar .connection-progress { flex-basis:100%; }
.model-save-note { flex:1 1 220px; min-width:0; }
.model-save-buttons { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-left:auto; }
.model-row { margin:12px 0; }
.model-row-id { flex:1 1 140px; min-width:0; }
.model-row-flag { display:inline-flex; align-items:center; gap:4px; color:var(--muted); font-size:12px; white-space:nowrap; cursor:pointer; }
.model-row-flag .model-row-number { width:72px; text-align:right; }
.model-list { margin:32px 0; container-type:inline-size; }
@container (max-width:640px){.model-row-spacer{flex-basis:100%;order:2}.model-row-flag,.model-row-break{order:3}.model-row-break{flex-basis:100%}}
.model-row>.mw-btn{align-self:stretch;height:auto}
.model-list-head h3{margin:0 auto 0 0}
.model-picker [role=listbox]:empty{display:none}
.model-picker-name{margin-left:8px;color:var(--muted);font-size:12px}
.model-picker [aria-selected=true]{color:var(--muted)}
.model-picker [aria-selected=true]::after{content:" ✓"}
.model-provider-name { flex:1; overflow:hidden; text-overflow:ellipsis; }
.model-settings-document svg { width:16px; height:16px; flex-shrink:0; }
[data-model-released] { padding:16px 0; color:var(--ink-soft); }
[data-model-released]:not([hidden]) { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
[data-model-released] p { flex-basis:100%; margin:0 0 4px; }
.model-managed-space { display:inline-flex; align-items:center; height:22px; padding:0 8px; border-radius:999px; border:1px solid var(--line); background:var(--surface-soft); color:var(--ink-soft); font-size:11.5px; font-weight:var(--weight-control, 500); white-space:nowrap; }
.model-managed-track { display:grid; gap:14px; margin:20px 0 28px; padding:16px; border-radius:12px; border:1px solid var(--line); background:var(--paper); }
.model-managed-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.model-managed-title h2,.model-track-head h2 { margin:0; font-size:14px; font-weight:var(--weight-title, 600); }
.model-managed-title p,.model-track-head p { margin:4px 0 0; font-size:12px; line-height:1.55; color:var(--muted); }
.model-managed-metrics { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; }
.model-managed-metric { display:grid; gap:3px; padding:10px 12px; border-radius:10px; border:1px solid var(--line); background:var(--surface-soft); min-width:0; }
.model-managed-metric span { font-size:11px; color:var(--muted); }
.model-managed-metric strong { font-size:14px; font-weight:var(--weight-title, 600); color:var(--ink); font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.model-managed-metric small { font-size:11px; color:var(--faint); font-variant-numeric:tabular-nums; }
.model-managed-controls { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.model-managed-select { display:inline-flex; align-items:center; gap:8px; font-size:12px; color:var(--ink-soft); }
.model-managed-select .mw-select { min-width:180px; }
.model-managed-warning { display:grid; gap:10px; padding:12px; border-radius:10px; border:1px solid color-mix(in srgb, var(--warning, #c98a1b) 45%, var(--line)); background:color-mix(in srgb, var(--warning, #c98a1b) 8%, var(--paper)); }
.model-managed-warning p { margin:0; font-size:12px; line-height:1.55; color:var(--ink-soft); }
.model-managed-warning__actions { display:flex; flex-wrap:wrap; gap:8px; }
.model-managed-note { margin:0; font-size:12px; line-height:1.55; color:var(--muted); }
.model-track-head { margin:28px 0 0; }
.model-provider-item { display:flex; align-items:center; gap:4px; min-width:0; }
.model-provider-item .model-provider-row { flex:1; min-width:0; }
.model-provider-track { font-size:10.5px; color:var(--muted); white-space:nowrap; }
[data-managed-track] .tabular-nums { font-variant-numeric:tabular-nums; }
@media(max-width:700px) {
  .model-settings-panes { grid-template-columns:1fr; gap:16px; }
  .model-managed-metrics { grid-template-columns:1fr; }
  .model-provider-list { flex-direction:row; flex-wrap:wrap; }
  .model-provider-row { width:auto; }
  .model-provider-group { width:100%; }
  .model-settings-head { align-items:flex-start; flex-direction:column; }
}
${SERVICE_CONNECTION_PROGRESS_STYLES}`;

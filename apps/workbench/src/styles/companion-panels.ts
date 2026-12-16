/** Layout shared by workspace companion panels; controls inherit the component board. */
export const COMPANION_PANEL_STYLES = `
[data-companion] { container: companion-panel / inline-size; }
.companion-surface { height:100%; min-height:0; }
.companion-layout { display:grid; grid-template-columns:240px minmax(0,1fr); height:100%; min-height:0; }
.companion-directory { min-height:0; min-width:0; overflow:hidden; padding:0; }
.companion-directory > .mw-field { display:grid; gap:8px; padding:8px; }
.companion-manage { display:flex; width:100%; justify-content:flex-start; margin-bottom:8px; }
.companion-manage > span { flex:1; text-align:left; }
.companion-manage > svg:last-child { color:var(--faint); }
.companion-result { min-width:0; min-height:0; overflow:auto; }
.companion-empty { height:100%; max-width:400px; margin:auto; padding:32px; align-content:center; justify-items:center; text-align:center; }
.companion-empty p { font-size:13px; line-height:1.7; }
.companion-result > .companion-empty:has(~ section:not([hidden])) { display:none; }
@container companion-panel (max-width:600px) {
  .companion-surface { height:100%; min-height:0; }
.companion-layout { grid-template-columns:minmax(0,1fr); }
  [data-companion]:not([data-companion-detail=true]) .companion-result { display:none; }
  [data-companion][data-companion-detail=true] .companion-directory { display:none; }
  .mw-layout-primitives .companion-directory { width:100%; }
  [data-companion] :is(.mw-btn,.mw-dir-row,.mw-select-picker__trigger) { min-height:44px; }
  [data-companion] .mw-dir-row--compact { height:44px; }
  [data-companion] :is(input,select,textarea) { font-size:16px; }
}
`;

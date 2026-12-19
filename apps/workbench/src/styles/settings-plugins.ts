/** 插件 in project settings (settings-plugins.ts): flat rows under folds, the install preview on one hairline ring. */
export const PLUGIN_TRUST_SETTINGS_STYLES = `
  .plugin-trust-settings :is(.plugin-trust-list, .plugin-trust-rows) { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-choice { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 0; }
  .plugin-trust-settings .plugin-trust-choice + .plugin-trust-choice { border-top: 1px solid var(--line); }
  .plugin-trust-settings .plugin-trust-choice > div { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-choice > button { flex: none; }
  .plugin-trust-settings .plugin-trust-service { display: flex; align-items: center; gap: 8px; }
  .plugin-trust-settings .plugin-trust-service .settings-connector-mark { width: 26px; height: 26px; padding: 4px; border-radius: 6px; }
  .plugin-trust-settings .plugin-trust-service :is(img, svg) { width: 18px; height: 18px; }
  .plugin-trust-settings .plugin-trust-count { color: var(--muted); font-size: 12px; font-weight: 400; }
  .plugin-trust-settings .plugin-trust-service > strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .plugin-trust-settings .plugin-trust-service > span { white-space: nowrap; }
  .plugin-trust-settings .plugin-trust-body { display: flex; flex-direction: column; gap: 16px; padding: 4px 0 16px; font-size: 13px; }
  .plugin-trust-settings .plugin-trust-group { display: flex; flex-direction: column; gap: 6px; }
  .plugin-trust-settings .plugin-trust-group > strong { font-size: 12px; font-weight: 500; color: var(--ink-soft); }
  .plugin-trust-settings .plugin-trust-rows > li { display: flex; flex-direction: column; gap: 2px; padding: 6px 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-rows > li > :first-child { font-weight: 500; }
  .plugin-trust-settings .plugin-trust-rows > li > :is(.mw-btn, .mw-switch) { align-self: flex-start; margin-top: 4px; }
  .plugin-trust-settings :is(.plugin-trust-services, .plugin-trust-origins) { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-services { gap: 8px; }
  .plugin-trust-settings .plugin-trust-services > li { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 10px 12px; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); }
  .plugin-trust-settings .plugin-trust-service-name { font-weight: 500; color: var(--ink); overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-origins { gap: 4px; }
  .plugin-trust-settings .plugin-trust-origins > li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; min-width: 0; }
  .plugin-trust-settings .plugin-trust-origins code { min-width: 0; font: 12px/18px var(--font-mono, monospace); color: var(--ink); overflow-wrap: anywhere; word-break: break-all; }
  .plugin-trust-settings .plugin-trust-origin-new { font-size: 12px; line-height: 18px; color: var(--muted); }
  .plugin-trust-settings .plugin-trust-bundled { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .plugin-trust-settings .plugin-trust-bundled > :is(h3, p) { flex: 0 0 100%; margin: 0; }
  .plugin-trust-settings .plugin-trust-bundled > h3 { color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
  .plugin-trust-settings .plugin-trust-preview { margin-top: 16px; padding: 16px; border-radius: 12px; box-shadow: 0 0 0 1px var(--line); }
  .plugin-trust-settings .plugin-trust-review { display: flex; flex-direction: column; gap: 16px; font-size: 13px; }
  .plugin-trust-settings .plugin-trust-review h3 { margin: 0; font-size: 15px; font-weight: 600; }
  .plugin-trust-settings .plugin-trust-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .plugin-trust-settings .plugin-trust-list > li.plugin-trust-result { padding: 8px 0 12px; }
  .plugin-trust-settings .plugin-trust-list > li.plugin-trust-result:is(:focus, :focus-visible) { outline: none; box-shadow: none; }
  .plugin-trust-settings .plugin-trust-kept { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; }
  .plugin-trust-settings .plugin-trust-kept > li { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 8px; row-gap: 2px; padding: 6px 0; overflow-wrap: anywhere; }
  .plugin-trust-settings .plugin-trust-kept > li + li { border-top: 1px solid var(--line); }
  .plugin-trust-settings .plugin-trust-kept > li > svg { grid-row: span 2; width: 16px; height: 16px; margin-top: 2px; color: var(--muted); }
  .plugin-trust-settings .plugin-trust-kept > li > strong { font-size: 13px; font-weight: 500; color: var(--ink); }
  .plugin-trust-settings .plugin-trust-kept > li > span { font-size: 12px; line-height: 18px; color: var(--muted); }
`;

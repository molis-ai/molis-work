/** Shared by the shell's trusted sheet and standalone Settings. */
export const INSTALL_DETAIL_STYLES = `
.install-facts { display: grid; gap: 4px; min-width: 0; line-height: 18px; font-size: 13px; color: var(--ink-soft); }
.install-fact { display: grid; grid-template-columns: auto minmax(0,1fr) auto; align-items: center; gap: 10px; min-height: 28px; }
.install-fact > span { min-width: 0; overflow-wrap: anywhere; }
.install-fact > :first-child, .install-fact > span:nth-child(3) { font-size: 12px; color: var(--muted); }
.install-fact[data-blocked] > :first-child, .install-fact[data-blocked] > span:nth-child(3) { color: var(--amber); }
.install-fact strong { color: var(--ink); font-weight: var(--weight-control, 550); }
.install-states { display: flex; align-items: center; gap: 4px 12px; flex-wrap: wrap; grid-column: 2 / -1; }
.install-states > span { display: inline-flex; gap: 4px; align-items: center; max-width: 100%; }
.install-states svg { flex: none; }
`;

/** Loaded with the plugin settings module. */
export const INSTALL_REVIEW_STYLES = `${INSTALL_DETAIL_STYLES}
  .plugin-trust-settings .plugin-trust-preview { margin-top: 12px; min-width: 0; container-type: inline-size; }
  .plugin-trust-settings .plugin-trust-review { display: flex; flex-direction: column; gap: 12px; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; max-height: min(660px, 82dvh); }
  .plugin-trust-settings .plugin-trust-review :is(h3, p) { margin: 0; }
  .plugin-trust-target, .plugin-trust-source { display: flex; gap: 4px 12px; align-items: baseline; flex-wrap: wrap; }
  .plugin-trust-target { align-items: center; justify-content: space-between; color: var(--ink-soft); font-weight: var(--weight-control, 550); }
  .plugin-trust-target select { min-width: 0; max-width: 75%; padding: 6px 10px; font: inherit; color: var(--ink); border: 1px solid var(--line); background: var(--paper); border-radius: 8px; }
  .plugin-trust-source h3 { margin-right: auto; font-size: 17px; font-weight: var(--weight-strong, 600); }
  .plugin-trust-facts { display: grid; grid-template-columns: minmax(0,1fr); align-content: start; gap: 10px; min-height: 0; overflow: auto; padding: 2px; }
  .plugin-trust-facts .plugin-trust-group, .plugin-trust-facts .plugin-trust-rows { gap: 2px; }
  .plugin-trust-facts .plugin-trust-rows > li { padding: 3px 0; }
  .plugin-trust-review .plugin-trust-actions { align-items: center; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 12px; }
  .plugin-trust-review .plugin-trust-actions > span { margin-right: auto; }
  .plugin-trust-review .mw-btn { max-width: 100%; white-space: normal; height: auto; min-height: 32px; }
  @container (min-width: 520px) {
    .plugin-trust-facts .plugin-trust-rows > li { display: grid; grid-template-columns: minmax(135px, 34%) minmax(0,1fr); column-gap: 12px; }
    .plugin-trust-facts .plugin-trust-rows > li > :not(:first-child) { grid-column: 2; }
  }
  @container (max-width: 420px) {
    .plugin-trust-review :is(.mw-btn, select) { min-height: 44px; }
    .plugin-trust-review .plugin-trust-actions > span { flex-basis: 100%; }
  }
`;

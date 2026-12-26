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

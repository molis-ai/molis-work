/** What is told where one version of a plugin takes another's place (replace-details.ts), wherever it is told. */
const REPLACE_LINE_STYLES = `.replace-lines { display: grid; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px; color: var(--ink); }
.replace-lines > li { display: grid; grid-template-columns: 16px minmax(0,1fr); gap: 8px; padding: 4px 0; overflow-wrap: anywhere; }
.replace-lines > li > svg { width: 14px; height: 14px; margin: 3px 0 0 1px; color: var(--muted); }
.replace-lines > li[data-warn] > svg { color: var(--amber); }
.replace-lines small { display: block; color: var(--muted); font-size: 12px; line-height: 18px; }
.replace-lines summary { cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.replace-lines details p { margin: 4px 0 0; color: var(--ink-soft); white-space: pre-wrap; }
`;

/** Taking a plugin's data out, in the place of the one press for it (browser/data-out.ts). */
const DATA_OUT_STYLES = `.data-out { display: grid; gap: 8px; text-align: start; font-size: 13px; line-height: 20px; color: var(--ink); }
.data-out p { margin: 0; overflow-wrap: anywhere; }.data-out p:focus { outline: none; }.data-out p[data-warn] { color: var(--amber); }
.data-out__ask { display: grid; gap: 8px; }
.data-out__place { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; }.data-out__place > .mw-check { flex: none; margin: 2px 0 0; }.data-out__place:has(:disabled) { cursor: default; color: var(--muted); }
.data-out__place small { display: block; color: var(--muted); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.data-out__busy { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
.data-out__actions { display: flex; flex-wrap: wrap; gap: 8px; }
@media (pointer: coarse) { .data-out__place { min-height: 44px; align-items: center; } }
`;

/** The question whether to go back to the version before (browser/go-back.ts). */
const GO_BACK_STYLES = `.go-back { display: grid; gap: 6px; text-align: start; font-size: 13px; line-height: 20px; }
.go-back > :is(p, strong) { margin: 0; }.go-back > strong:focus { outline: none; }
.go-back summary { width: fit-content; cursor: pointer; list-style: none; color: var(--ink-soft); }.go-back summary::-webkit-details-marker { display: none; }
.go-back summary::after { content: ""; display: inline-block; width: 5px; height: 5px; margin: 0 0 3px 8px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; rotate: 45deg; }.go-back [open] > summary::after { rotate: 225deg; margin-bottom: 0; }
.go-back summary:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
.go-back__permissions { display: grid; gap: 4px; margin: 4px 0 0; padding: 0; list-style: none; }
.go-back__permissions small { display: block; color: var(--muted); font-size: 12px; line-height: 18px; }
`;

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
${REPLACE_LINE_STYLES}`;

/** Loaded with the plugin settings module. */
export const INSTALL_REVIEW_STYLES = `${INSTALL_DETAIL_STYLES}${GO_BACK_STYLES}${DATA_OUT_STYLES}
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
  .plugin-trust-waits { display: flex; flex-wrap: wrap; gap: 6px 10px; padding: 12px; border-radius: 10px; background: color-mix(in srgb, var(--accent-soft) 60%, transparent); }
  .plugin-trust-waits > :is(strong, p) { flex-basis: 100%; margin: 0; }
  .plugin-trust-review .plugin-trust-actions > span { margin-right: auto; }
  .plugin-trust-review .mw-btn { max-width: 100%; white-space: normal; height: auto; min-height: var(--compact-h); }
  @container (min-width: 520px) {
    .plugin-trust-facts .plugin-trust-rows > li { display: grid; grid-template-columns: minmax(135px, 34%) minmax(0,1fr); column-gap: 12px; }
    .plugin-trust-facts .plugin-trust-rows > li > :not(:first-child) { grid-column: 2; }
  }
  @container (max-width: 420px) {
    .plugin-trust-review select { min-height: 44px; }
    .plugin-trust-review .plugin-trust-actions > span { flex-basis: 100%; }
  }
`;

/** What is said over a plugin's page, or in its place, of a version that took another's (browser/plugin-frame/version-entry.ts). */
export const VERSION_NOTICE_STYLES = `${REPLACE_LINE_STYLES}${DATA_OUT_STYLES}
${GO_BACK_STYLES}[data-version-notice] { display: grid; gap: 8px; }
[data-version-notice] .mw-alert { min-width: 0; }
.version-notice__rows { overflow: auto; max-height: 240px; }
.version-notice__rows table { border-collapse: collapse; font-size: 12px; line-height: 18px; }
.version-notice__rows caption { padding: 4px 0; text-align: start; color: var(--muted); }
.version-notice__rows :is(th, td) { max-width: 220px; padding: 4px 12px 4px 0; text-align: start; vertical-align: top; overflow-wrap: anywhere; border-top: 1px solid var(--line); }
.version-notice__rows th { color: var(--muted); font-weight: 400; white-space: nowrap; }
[data-go-back] { display: grid; justify-items: center; gap: 10px; width: min(440px, 100%); }
[data-go-back] > .go-back { width: 100%; }
[data-take-out] { width: min(440px, 100%); }[data-take-out] > .data-out { margin-top: 12px; }
`;

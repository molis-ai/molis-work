import { CONNECTOR_EXPERIENCE_STYLES } from "./settings-models.js";
export const APPEARANCE_NOTICE_STYLES = `
  .appearance-notice.mw-toast { position: fixed; inset-inline: 0; margin-inline: auto; bottom: 22px; z-index: 31; max-width: min(38em, calc(100vw - 24px)); }
  body.immersive-workbench > .appearance-notice { bottom: calc(var(--dock-h, 0px) + 14px); }
  .appearance-notice [data-appearance-dismiss] { padding-inline: 8px; }
  .appearance-notice [data-appearance-dismiss] svg { width: var(--icon-md, 16px); height: var(--icon-md, 16px); vertical-align: middle; }
  .mw-env-badge { position: fixed; right: max(12px, env(safe-area-inset-right)); bottom: max(12px, env(safe-area-inset-bottom)); z-index: 1000; margin: 0; padding: 3px 9px; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--ink); color: var(--paper); font: 500 11px/16px var(--font); letter-spacing: .02em; white-space: nowrap; pointer-events: none; user-select: none; }
  body.immersive-workbench > .mw-env-badge { bottom: calc(var(--dock-h, 0px) + 12px); }
`;
export const SETTINGS_STYLES = `
  html:has(> body.settings-page), body.settings-page { height: 100dvh; max-height: 100dvh; min-height: 0; overflow: hidden; overscroll-behavior: none; background: var(--page); }
  body.settings-page { display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .settings-shell { min-width: 0; min-height: 0; height: 100%; overflow: hidden; display: grid; grid-template-columns: 228px minmax(0, 1fr); }
  .settings-shell--standalone { grid-template-columns: minmax(0, 1fr); }
  .settings-shell--standalone .settings-document { margin-inline: auto; }
  .settings-navigation { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 16px 12px; background: var(--paper); display: flex; flex-direction: column; gap: 4px; }
  .settings-nav-group { min-width: 0; display: grid; gap: 4px; }
  .settings-nav-group + .settings-nav-group { margin-top: 24px; }
  .settings-nav-label { min-width: 0; padding: 0 12px 4px; display: grid; gap: 4px; color: var(--faint); }
  .settings-nav-label > span { font-size: 11px; font-weight: 400; letter-spacing: .07em; text-transform: uppercase; }
  .settings-nav-label > small { overflow: hidden; color: var(--muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .settings-navigation a { min-height: 32px; padding: 6px 10px; border-radius: var(--r-control, 8px); color: var(--ink-soft); display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; gap: 10px; text-decoration: none; }
  .settings-navigation a:hover { background: var(--nav-hover); }
  .settings-navigation a[aria-current=page] { color: var(--ink); background: var(--accent-soft); font-weight: var(--weight-control, 500); }
  .settings-navigation a > svg { width: 16px; height: 16px; }
  .settings-navigation a > span { min-width: 0; display: grid; }
  .settings-navigation strong { font-size: 13px; }
  .settings-navigation small { color: var(--muted); font-size: 11px; }
  .project-settings-back { min-height: 38px !important; margin-bottom: 12px; color: var(--muted) !important; }
  .project-settings-back svg { transform: rotate(180deg); }
  .project-settings-navigation .settings-nav-label { padding-top: 4px; }
  .settings-content { container: settings-content / inline-size; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; background: var(--paper); }
  .settings-content > .project-manager { flex: 1; min-width: 0; min-height: 0; overflow: hidden; display: grid; grid-template-columns: 264px minmax(0, 1fr); caret-color: var(--ink); }
  .settings-content > .project-manager ::selection { background: color-mix(in srgb, var(--blue) 28%, transparent); color: var(--ink); }
  .settings-content > :is(.settings-document, .guidance-document) { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
  .settings-document { width: min(100%, 960px); min-height: 0; margin-inline: auto; padding: 32px clamp(20px, 5cqi, 48px) 0; }
  .settings-heading, .guidance-page-header { flex: none; }
  .settings-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-bottom: 80px; }
  .settings-heading { max-width: 72ch; padding-bottom: 24px; border-bottom: 1px solid var(--line-strong); }
  .settings-heading h1 { margin: 0; font-family: var(--type-display-font); font-size: var(--type-display-size); line-height: var(--type-display-line-height); font-weight: var(--type-display-weight); letter-spacing: var(--tracking-display); }
  .settings-heading p { margin: 8px 0 0; color: var(--muted); }
  .settings-heading-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .settings-heading-title :is(h1, h2) { min-width: 0; }
  .settings-content > .appearance-document { container: appearance-document / inline-size; overflow: auto; overscroll-behavior: contain; padding-bottom: 40px; }
  .appearance-document .mw-settings-section__head { flex-wrap: wrap; gap: 4px 12px; }
  .appearance-document .mw-settings-section__head > p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .appearance-choices .mw-look-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; margin-bottom: 20px; }
  .appearance-choices .mw-look-card .mw-look-card__pick {
    grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 9px 0; padding: 0; border: 0; background: none; box-shadow: none;
  }
  .appearance-choices .mw-look-card__name { padding-inline: 2px; }
  .appearance-choices .mw-look-card__pick > svg { visibility: hidden; width: 16px; height: 16px; margin-inline-end: 8px; color: var(--accent); }
  .appearance-choices .mw-look-card__pick[aria-pressed="true"] > svg { visibility: visible; }
  .appearance-choices [aria-pressed="true"] .mw-look-card__name { color: var(--accent-strong); }
  /* Each miniature uses its own skin. The caption and check stay in the surrounding settings theme. */
  .appearance-swatch {
    grid-column: 1 / -1; display: flex; justify-content: center; height: 100px; padding-top: 19px; overflow: hidden;
    border-radius: var(--r-card); background: color-mix(in srgb, var(--rail), var(--action) 9%); color: var(--ink);
  }
  .appearance-swatch__window {
    display: grid; grid-template-columns: 25% 1fr; width: 80%; height: 86px; overflow: hidden;
    border-radius: calc(var(--r-card) * .75); background: var(--paper); box-shadow: var(--lift-2);
  }
  .appearance-swatch__nav, .appearance-swatch__page { display: flex; flex-direction: column; }
  .appearance-swatch__nav { gap: 5px; padding: 13px 16%; background: var(--surface-soft); }
  .appearance-swatch__page { gap: 6px; padding: 10px 12%; font: var(--weight-title) 20px/22px var(--font); }
  .appearance-swatch i { height: 3px; border-radius: 3px; background: color-mix(in srgb, var(--ink) 17%, transparent); }
  .appearance-swatch__nav i:first-child { width: 46%; margin-bottom: 4px; background: var(--accent); }
  .appearance-swatch__nav i:last-child { width: 65%; }
  .appearance-swatch__page i:first-child { width: 90%; }
  .appearance-swatch__page i:nth-child(2) { width: 63%; }
  .appearance-swatch__page i:last-child { width: 34%; height: 8px; margin-top: 2px; border-radius: var(--r-control); background: var(--action); }
  .mw-look-card__pick:hover .appearance-swatch { box-shadow: inset 0 0 0 1px var(--line-strong); }
  .mw-look-card__pick[aria-pressed="true"] .appearance-swatch { outline: 2px solid var(--accent); outline-offset: 2px; }
  .appearance-choices .mw-look-proof .mw-card__description { margin: 0; word-break: keep-all; }
  .appearance-choices .mw-look-proof > summary { gap: 8px; }
  .appearance-choices .mw-setting-row__copy { flex-basis: 140px; }
  .appearance-choices samp { font-family: var(--font-mono); }
  .appearance-document .settings-segmented { max-width: 100%; flex-wrap: wrap; }
  .appearance-document .settings-segmented > :is(button, a) { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  @container appearance-document (min-width: 620px) {
    .appearance-choices .mw-look-proof__sheet { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 24px; }
    .appearance-choices .mw-look-proof__rows { grid-area: 2 / 1 / 4 / 2; }
    .appearance-choices .mw-field { grid-area: 1 / 2 / 3 / 3; }
    .appearance-choices :is(.mw-look-proof__read, .mw-look-proof__code) { grid-column: 1 / -1; }
  }
  @container appearance-document (width < 620px) {
    .appearance-document .mw-setting-row:has(.settings-segmented) { gap: 8px; }
    .appearance-document .mw-setting-row:has(.settings-segmented) .mw-setting-row__control { width: 100%; }
    .appearance-document .settings-segmented { display: grid; width: 100%; grid-auto-columns: minmax(0, 1fr); grid-auto-flow: column; }
    .appearance-document .settings-segmented > :is(button, a) { padding-inline: 4px; }
    .appearance-choices .mw-look-proof__canvas { padding: 8px; }
  }
  @container appearance-document (width < 540px) {
    .appearance-choices .mw-look-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    .appearance-choices .mw-setting-fold__label { padding-inline: 6px; }
    .appearance-document .settings-segmented:has(> :nth-child(4)) { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-flow: row; }
  }
  @media (max-width: 760px), (pointer: coarse) {
    .appearance-document .settings-segmented > :is(button, a), .appearance-choices .mw-btn[data-appearance-restore] { min-height: 44px; }
  }
  .settings-record-title { min-width: 0; display: flex; align-items: flex-start; gap: 12px; }
  .settings-record-title h3 { margin: 0; font-size: 13px; font-weight: var(--weight-control, 500); }
  .settings-record-title p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  .settings-state { display: inline-flex; align-items: center; white-space: nowrap; font-size: 12px; font-weight: 400; }
  .settings-state--success { color: var(--green); }
  .settings-state--warning { color: var(--amber); }
  .settings-state--danger { color: var(--red); }
  .settings-state--neutral { color: var(--muted); }
  .settings-document[data-connectors-settings] { overflow: hidden; }
  .settings-connection-section { display: grid; gap: 16px; padding-bottom: 32px; border-bottom: 1px solid var(--line-strong); }
  [data-runtime-settings] > .settings-connection-section { padding-bottom: 0; border: 0; margin-bottom: 32px; }
  [data-runtime-settings] > .settings-connection-section > .mw-settings-section { margin-top: 0; }
  [data-runtime-settings] > .settings-connection-section > .mw-settings-section + .mw-settings-section { margin-top: 16px; }
  .settings-connection-section > header { display: flex; align-items: start; justify-content: space-between; gap: 24px; }
  .settings-connection-section h2 { margin: 0; font-size: 17px; letter-spacing: -.02em; }
  .settings-connection-section header p { margin: 4px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .settings-connection-list { display: grid; gap: 8px; }
  .settings-connection-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto auto; align-items: center; gap: 12px; padding: 12px 16px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  :root[data-resolved-theme="dark"] .settings-connection-row { box-shadow: inset 0 1px 0 var(--edge-highlight); }
  .settings-connection-row__identity { min-width: 0; display: grid; gap: 4px; }
  .settings-connection-row__identity strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; }
  .settings-connection-row__identity small { color: var(--muted); font-size: 11px; }
  .settings-connection-row__actions { grid-column: 2 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; border-top: 1px solid var(--line); padding-top: 12px; }
  .settings-connection-result, .settings-connection-tool { grid-column: 1 / -1; min-width: 0; }
  .settings-connection-output { max-height: 360px; max-width: 100%; overflow: auto; padding: 16px; border: 1px solid var(--line); border-radius: 8px; font: 12px/1.6 var(--font-mono, monospace); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--rail); }
  .settings-connection-tool > summary { cursor: pointer; font-size: 13px; }
  .settings-connector-subgroup h3 { margin: 0 0 12px; color: var(--muted); font-size: 12px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; }
  .settings-connector-mark {
    width: 40px;
    height: 40px;
    padding: 8px;
    box-sizing: border-box;
    border-radius: 10px;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: var(--brand-tile-light);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 10%, transparent);
    flex: 0 0 auto;
  }
  .settings-connector-mark[data-on="light"] { color: var(--brand-tile-dark); }
  .settings-connector-mark[data-on="dark"] { background: var(--brand-tile-dark); box-shadow: none; }
  .settings-connector-mark img, .settings-connector-mark svg { width: 20px; height: 20px; display: block; object-fit: contain; stroke-width: 1.6; }
  .settings-connector-mark--fallback { background: var(--rail); color: var(--ink-soft); font-size: 11px; font-weight: 600; letter-spacing: -.05em; }
  .settings-connector-capabilities {
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
    list-style: none;
  }
  .settings-connector-capabilities li {
    display: grid;
    grid-template-columns: 4.5em minmax(0, 1fr);
    gap: 12px;
    color: var(--ink-soft);
    font-size: 13px;
    line-height: 1.5;
  }
  .settings-connector-capabilities span {
    color: var(--muted);
    font-size: 11px;
  }
  .settings-connector-capabilities [data-fulfillment="live"] span { color: var(--green); }
  .settings-connector-detail { padding: 8px 0 80px; display: grid; gap: 16px; max-width: 44rem; }
  .settings-connector-detail[hidden], [data-connectors-list][hidden] { display: none !important; }
  .settings-connector-auth { display: grid; gap: 16px; }
  .settings-connector-method { min-width: 0; display: grid; gap: 4px; padding: 12px 0; border-top: 1px solid var(--line); }
  .settings-connector-auth code { padding: 1px 4px; border: 1px solid var(--line); border-radius: 3px; color: var(--ink-soft); background: var(--rail); font-family: var(--font-mono); }
  .settings-connector-field { display: grid; gap: 8px; color: var(--ink-soft); font-size: 12px; }
  .settings-connector-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .settings-connector-extra { display: grid; gap: 12px; padding-top: 8px; border-top: 1px solid var(--line); }
  .settings-connector-extra summary { color: var(--muted); font-size: 12px; cursor: pointer; }
  .settings-connector-whoami { margin: 0; font-size: 13px; }
  .diagnostics-summary dt, .runtime-plan-meta dt { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); }
  .diagnostics-summary dd, .runtime-plan-meta dd { min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--ink-soft); font-size: 12px; }
  .settings-footnote { max-width: 72ch; margin: 24px 0 0; color: var(--muted); font-size: 12px; }
  .settings-footnote code { padding: 1px 4px; border: 1px solid var(--line); border-radius: 3px; color: var(--ink-soft); background: var(--rail); font-family: var(--font-mono); }
  .settings-empty { padding: 32px 0 32px; color: var(--muted); }
  .settings-empty h2 { margin: 0; color: var(--ink); font-size: 15px; }
  .settings-empty p { margin: 4px 0 0; }
  .launcher-section h2, .diagnostics-summary h2 { margin: 0; font-size: 15px; }
  .inline-settings-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: end; }
  .inline-settings-form > label:first-child { min-width: 0; display: grid; gap: 4px; color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control, 500); }
  [data-wc="dialog"] .mw-form__footer { flex-wrap: wrap; }
  [data-wc="dialog"] [data-wc="error"] { box-sizing: border-box; flex: 0 0 100%; overflow-wrap: anywhere; }
  .inline-settings-form input[type=text] { width: 100%; min-height: var(--control-h); padding: 0 12px; border: 1px solid var(--control-input); border-radius: var(--radius-control); color: var(--ink); background: var(--paper); }
  .inline-settings-form .inline-confirm { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; cursor: pointer; }
  .inline-settings-form .settings-form-error { grid-column: 1 / -1; }
  .settings-form-error { margin: 0; color: var(--red); font-size: 12px; }
  .project-delete-section > button { justify-self: start; }
  /* The same in project settings on their own page and over the workbench (a settings cover). */
  :is(.settings-page, body.immersive-workbench) .project-delete-button:disabled { opacity: .5; cursor: not-allowed; }
  :is(.settings-page, body.immersive-workbench) .project-delete-dialog.runtime-plan-dialog { width: min(560px, calc(100vw - 28px)); height: fit-content; max-height: calc(100dvh - 28px); margin: auto; border-radius: var(--radius-surface); }
  .project-delete-dialog .runtime-plan-shell { height: auto; max-height: calc(100dvh - 28px); }
  .project-delete-dialog .runtime-plan-body > p:first-child { margin: 0; }
  .project-delete-dialog [data-project-delete-scope] { max-height: 9.5em; overflow-y: auto; overscroll-behavior: contain; }
  .project-delete-dialog .settings-form-error { margin-top: 12px; }
  .project-delete-dialog header p { overflow-wrap: anywhere; }
  /* The default location's question (A3): one column of the interaction option cards, then what both choices mean. */
  .project-delete-output { margin-top: 16px; display: grid; gap: 8px; }
  .project-delete-output__ask { margin: 0; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
  .project-delete-output .mw-ix-options { grid-template-columns: 1fr; }
  .project-delete-output__say { margin: 4px 0 0; color: var(--ink-soft); font-size: 13px; }
  .project-delete-dialog .project-delete-busy { margin-top: 12px; }
  /* Where a kept folder stays: its full path in a container, one copy button. */
  .project-delete-kept { display: grid; gap: 12px; }
  .project-delete-kept__box { display: grid; gap: 8px; min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--surface-soft); }
  .project-delete-kept__title { display: flex; align-items: center; gap: 8px; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
  .project-delete-kept__title svg { width: 16px; height: 16px; flex: none; color: var(--ink-soft); }
  .project-delete-kept__path { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; min-width: 0; }
  .project-delete-kept__path code { flex: 1 1 240px; min-width: 0; padding: 6px 8px; border-radius: var(--r-tag); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); font: 12px/1.5 var(--font-mono); color: var(--ink); overflow-wrap: anywhere; user-select: all; }
  .project-delete-kept > p { margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  :is(.settings-page, body.immersive-workbench) .project-delete-dialog [hidden] { display: none; }
  .connection-settings-section { margin-top: 32px; padding-top: 32px; border-top: 1px solid var(--line-strong); }
  .connection-settings-heading { max-width: 72ch; margin-bottom: 8px; }
  .connection-settings-heading h2 { margin: 0; font-size: 17px; letter-spacing: -.02em; }
  .connection-settings-heading p { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
  .connection-record-list { border-bottom: 1px solid var(--line-strong); }
  .connection-record-tools { margin: -8px 0 16px 48px; display: flex; align-items: flex-start; gap: 12px; }
  .connection-record-tools details { min-width: min(100%, 300px); }
  .connection-record-tools summary { min-height: 32px; padding: 0 8px; display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; font-weight: 400; cursor: pointer; list-style: none; }
  .connection-record-tools summary::-webkit-details-marker { display: none; }
  .connection-record-tools summary svg:last-child { font-size: 11px; }
  .connection-record-tools details[open] summary svg:last-child { transform: rotate(180deg); }
  .connection-action-form { width: min(100%, 460px); margin-top: 4px; padding: 12px; border: 1px solid var(--line); background: var(--rail); display: grid; gap: 12px; }
  .connection-action-form > label:not(.inline-confirm) { display: grid; gap: 4px; color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control, 500); }
  .connection-action-form select { width: 100%; min-height: var(--control-h); padding: 0 8px; border: 1px solid var(--control-input); border-radius: var(--radius-control); color: var(--ink); background: var(--paper); }
  .connection-action-form .inline-confirm { display: flex; align-items: flex-start; gap: 8px; color: var(--muted); font-size: 12px; cursor: pointer; }
  .connection-action-form .inline-confirm input { margin-top: 4px; }
  .connection-action-form > .mw-btn { justify-self: end; }
  .connection-action-form--danger > .mw-btn { color: var(--red); }
  .workspace-project-list { list-style: none; margin: -4px 0 12px 48px; padding: 0; width: min(100%, 620px); border-top: 1px solid var(--line); }
  .workspace-project-list li { min-height: 46px; padding: 8px 0; border-bottom: 1px solid var(--line); display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .workspace-project-list li > span { display: flex; align-items: center; gap: 8px; }
  .workspace-project-list form { display: flex; align-items: center; gap: 8px; }
  .workspace-project-list form .mw-btn { flex: none; }
  .workspace-project-list .settings-form-error { flex-basis: 100%; }
  .diagnostics-summary { padding: 24px 0; border-bottom: 1px solid var(--line-strong); }
  .diagnostics-summary > div:first-child { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; }
  .diagnostics-summary dl { margin: 16px 0 0; display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid var(--line); }
  .diagnostics-summary dl > div { min-width: 0; padding: 12px 0; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 12px; }
  .diagnostics-summary dl > div:nth-child(odd) { padding-right: 24px; }
  .launcher-section { padding: 24px 0 0; }
  .launcher-section ul { list-style: none; margin: 16px 0 0; padding: 0; border-top: 1px solid var(--line); }
  .launcher-section li { min-height: 60px; padding: 12px 0; border-bottom: 1px solid var(--line); display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .launcher-section li > span:first-child { min-width: 0; display: grid; grid-template-columns: 22px 50px minmax(0, 1fr); align-items: center; gap: 8px; }
  .launcher-section li small { min-width: 0; overflow-wrap: anywhere; color: var(--muted); }
  .service-action-row { margin-top: 16px; display: flex; flex-wrap: wrap; gap: 8px; }
  .runtime-plan-dialog { width: min(680px, calc(100vw - 28px)); max-height: min(760px, calc(100dvh - 28px)); padding: 0; border: 0; border-radius: var(--radius-surface); color: var(--ink); background: var(--paper); box-shadow: var(--lift-3); }
  .runtime-plan-dialog::backdrop { background: var(--scrim); }
  .runtime-plan-shell { max-height: min(760px, calc(100dvh - 28px)); display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
  .runtime-plan-shell > header { padding: 24px 24px 16px; border-bottom: 1px solid var(--line); display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
  .runtime-plan-shell h2 { margin: 0; font-size: 20px; letter-spacing: -.02em; }
  .runtime-plan-shell header p { margin: 4px 0 0; color: var(--muted); }
  .runtime-plan-body { min-height: 0; overflow: auto; padding: 24px 24px; }
  .runtime-change-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  .runtime-change-list li { padding: 12px 0; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 8px 12px; }
  .runtime-change-list li > strong { font-size: 12px; }
  .runtime-change-list li > div { min-width: 0; }
  .runtime-change-list li p { margin: 0; overflow-wrap: anywhere; }
  .runtime-change-list li small { display: block; margin-top: 4px; color: var(--muted); overflow-wrap: anywhere; }
  .runtime-plan-meta { margin: 16px 0 0; display: grid; gap: 8px; }
  .runtime-plan-meta > div { display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 12px; }
  .runtime-plan-confirm { margin-top: 16px; padding: 12px; border: 1px solid var(--line); background: var(--page); display: flex; align-items: flex-start; gap: 8px; cursor: pointer; }
  .runtime-plan-confirm input { width: 16px; height: 16px; margin: 4px 0 0; accent-color: var(--focus); }
  .runtime-plan-shell > footer { padding: 16px 24px; border-top: 1px solid var(--line); background: var(--rail); display: flex; justify-content: flex-end; gap: 8px; }
  .runtime-plan-shell > footer .runtime-plan-apply:disabled { opacity: .55; cursor: not-allowed; }
  @media (max-width: 760px) {
    .settings-connection-section > header { align-items: stretch; flex-direction: column; }
    .settings-connection-section > header .mw-btn { align-self: flex-start; }
    .settings-connection-row { grid-template-columns: 40px minmax(0, 1fr) auto; }
    .settings-connection-row > .mw-btn { grid-column: 2 / -1; justify-self: start; }
    .settings-connection-row__actions { grid-column: 1 / -1; }
    .settings-shell { min-height: 0; height: 100%; grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); }
    .settings-navigation { overflow-x: auto; overflow-y: hidden; padding: 8px 8px; flex-direction: row; }
    .settings-desktop-project,
    .settings-desktop-heading{ display: none !important; }
    .settings-nav-body { display: contents; }
    .settings-nav-group { display: contents; }
    .settings-nav-label { display: none; }
    .settings-navigation a { min-width: max-content; min-height: 40px; grid-template-columns: 18px auto; }
    .settings-navigation small { display: none; }
    .settings-document { padding: 24px 16px 0; }
    .inline-settings-form { grid-template-columns: 1fr; }
    .inline-settings-form .inline-confirm, .inline-settings-form .settings-form-error { grid-column: 1; }
    .connection-record-tools { margin-left: 0; flex-wrap: wrap; }
    .workspace-project-list { margin-left: 0; }
    .workspace-project-list li { align-items: flex-start; flex-direction: column; }
    .connection-record-tools details { min-width: 100%; }
    .connection-action-form { width: 100%; }
    .connection-action-form select { font-size: 16px; }
    .diagnostics-summary dl { grid-template-columns: 1fr; }
    .diagnostics-summary dl > div:nth-child(odd) { padding-right: 0; }
    .runtime-plan-dialog { width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; border-radius: 0; }
    .runtime-plan-shell { max-height: 100vh; height: 100%; }
    .runtime-change-list li { grid-template-columns: 1fr; gap: 4px; }
    .launcher-section li > span:first-child { grid-template-columns: 20px 42px minmax(0, 1fr); }
    .inline-settings-form input[type=text] { font-size: 16px; }
  }
  .project-manager-index {
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: var(--rail);
  }
  .project-manager-index-chrome { flex: none; padding: 24px 16px 12px; }
  .project-manager-index-chrome h1 { margin: 0; font-size: 13px; font-weight: var(--weight-title, 600); letter-spacing: -.015em; }
  .project-manager-index-chrome p { margin: 4px 0 0; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .project-manager-list { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 4px 8px 12px; }
  .project-manager-rows { min-width: 0; display: grid; gap: 4px; }
  .project-manager-row {
    position: relative;
    min-width: 0;
    min-height: 44px;
    padding: 8px 12px;
    border-radius: 6px;
    color: var(--ink-soft);
    display: grid;
    align-items: center;
    cursor: pointer;
  }
  .project-manager-row input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
  .project-manager-row > span { min-width: 0; display: grid; gap: 4px; }
  .project-manager-row strong { overflow: hidden; color: inherit; font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  .project-manager-row small { overflow: hidden; color: var(--muted); font-size: 11px; font-weight: 400; text-overflow: ellipsis; white-space: nowrap; }
  .project-manager-row:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 4%, var(--rail)); }
  .project-manager-row:has(input:checked) { color: var(--ink); background: var(--nav-active); }
  .project-manager-row:has(input:focus-visible) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .project-manager-create-input { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); border: 0; }
  .project-manager-empty { margin: 16px 12px; color: var(--muted); font-size: 12px; }
  .project-manager-index-actions { flex: none; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 8px 12px 16px; }
  .project-manager-index-actions > * {
    min-height: 34px;
    padding: 0 12px;
    border: 0;
    border-radius: 6px;
    color: var(--muted);
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font: inherit;
    font-size: 12px;
    font-weight: 400;
    cursor: pointer;
  }
  .project-manager-index-actions > *:hover { color: var(--ink); background: var(--nav-active); }
  .project-manager:has(#project-focus-create:checked) .project-manager-ghost { color: var(--ink); background: var(--nav-active); }
  .project-manager-index-actions svg { width: 14px; height: 14px; }
  .project-manager-stage { min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; background: var(--paper); }
  .project-manager-detail { width: 100%; max-width: none; min-width: 0; padding: 48px 48px 96px; box-sizing: border-box; }
  .project-manager-detail[hidden] { display: none; }
  /* In the workbench the picker sits above the selected project's settings in the same column. */
  .settings-stage .project-manager-index { background: none; overflow: visible; }
  .settings-stage .project-manager-index-chrome { padding: 0; margin-bottom: 24px; }
  .settings-stage .project-manager-index-chrome h1 { font-size: 24px; line-height: 1.3; }
  .settings-stage .project-manager-index-chrome p { font-size: 13px; line-height: 1.5; }
  .settings-stage .project-manager-list { flex: auto; max-height: 32vh; padding: 6px; border: 1px solid var(--line); border-radius: var(--r-card); }
  .settings-stage .project-manager-index-actions { display: flex; justify-content: flex-end; padding: 8px 0 0; }
  .settings-stage .project-manager-detail { padding: 32px 0 0; }
  .settings-stage .project-manager-hero h2 { font-size: 17px; }
  @media (max-width: 760px) {
    .settings-stage .project-manager-index-chrome h1 { font-size: 20px; }
  }
  .project-settings-document { width: 100%; max-width: 760px; min-width: 0; }
  .project-manager-hero { margin: 0 0 32px; display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; }
  .project-manager-hero h1, .project-manager-hero h2 { margin: 0; font-size: 24px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; line-height: 1.2; overflow-wrap: anywhere; }
  .project-manager-hero p { max-width: 52ch; margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.55; }
  .project-manager-open {
    flex: none;
    min-height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border-radius: var(--radius-control);
    color: var(--action-ink);
    background: var(--action);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 400;
    text-decoration: none;
  }
  .project-manager-open:hover { background: color-mix(in srgb, var(--action) 88%, var(--action-ink)); }
  .project-manager-open:focus-visible, .project-settings-fold > summary:focus-visible, .project-manager-index-actions > *:focus-visible, .project-manager-create-form button:focus-visible, .project-manager-danger-actions button:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .project-settings-identity { margin: 0; min-width: 0; }
  .project-settings-identity .inline-settings-form { margin: 0; width: 100%; min-width: 0; }
  .project-settings-identity .inline-settings-form input[type=text] { min-height: var(--control-h); border-radius: var(--radius-control); }
  .project-manager-storage { margin: 16px 0 0; display: grid; gap: 4px; }
  .project-manager-storage > div { min-width: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; align-items: baseline; }
  .project-manager-storage dt { color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .project-manager-storage dd { margin: 0; overflow-wrap: anywhere; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .project-settings-stack { margin: 32px 0 0; }
  .project-settings-fold { border: 0; }
  .project-settings-fold > summary {
    list-style: none;
    min-height: 40px;
    padding: 8px 0;
    color: var(--ink);
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 8px;
    cursor: pointer;
    user-select: none;
  }
  .project-settings-fold > summary::-webkit-details-marker, .project-settings-fold > summary::marker { display: none; content: ""; }
  .project-settings-fold > summary:hover { color: var(--ink); }
  .project-settings-fold > summary:hover .project-settings-fold-chevron { color: var(--ink-soft); }
  .project-settings-fold strong { flex: none; color: inherit; font-size: 15px; font-weight: var(--weight-control, 500); letter-spacing: -.015em; }
  .project-settings-fold-chevron { display: grid; place-items: center; color: var(--faint); transition: transform 130ms var(--ease-quint), color 130ms var(--ease-quint); }
  .project-settings-fold-chevron svg { width: 16px; height: 16px; }
  .project-settings-fold[open] > summary { padding-bottom: 4px; }
  .project-settings-fold[open] > summary .project-settings-fold-chevron { transform: rotate(90deg); color: var(--ink-soft); }
  .project-settings-fold-body { padding: 4px 0 32px; min-width: 0; }
  .project-settings-fold-body > .guidance-document,
  .project-settings-fold-body > .settings-document {
    width: 100%;
    max-width: none;
    min-height: 0;
    height: auto;
    padding: 0;
    overflow: visible;
    display: block;
  }
  .project-settings-fold-body .settings-body { height: auto; overflow: visible; padding-bottom: 0; }
  .project-settings-fold-body .guidance-page-header { padding: 0 0 16px; border: 0; justify-content: flex-start; }
  .project-settings-fold-body .guidance-page-header > div,
  .project-settings-fold-body .settings-heading { display: none; }
  .project-settings-fold-body .guidance-document:has(.guidance-empty) .guidance-page-header { display: none; }
  .project-settings-fold-body .guidance-layout { grid-template-columns: minmax(0, 1fr); gap: 32px; }
  .project-settings-fold-body .guidance-aside { padding-top: 0; position: static; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .project-settings-fold-body .guidance-aside section { padding: 0; border-top: 0; }
  .project-settings-fold-body .guidance-empty { padding: 8px 0 8px; border: 0; text-align: left; }
  .project-settings-fold-body .guidance-empty svg { display: none; }
  .project-settings-fold-body .guidance-empty h2 { margin: 0; font-size: 15px; }
  .project-settings-fold-body .guidance-empty p { margin: 8px 0 16px; max-width: none; }
  .project-settings-fold-body .guidance-document:has(.guidance-empty) .guidance-aside,
  .project-settings-fold-body .guidance-document:has(.guidance-empty) .guidance-history { display: none; }
  .project-settings-embed-pending { margin: 0; color: var(--muted); font-size: 13px; }
  .project-manager-section { padding: 16px 0 0; }
  .project-manager-section + .project-manager-section { margin-top: 4px; border-top: 0; }
  .project-manager-section h3 { margin: 0 0 12px; font-size: 13px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; }
  .project-manager-section > p { max-width: 58ch; margin: 0 0 12px; color: var(--muted); font-size: 12px; line-height: 1.55; }
  .project-manager-create-form { grid-template-columns: minmax(0, 1fr); max-width: 420px; }
  .project-manager .project-manager-create-form .mw-btn { justify-self: start; }
  .project-manager input[type=checkbox] { accent-color: var(--ink); }
  .project-manager-danger { margin: 56px 0 0; padding-top: 0; border-top: 0; }
  .project-manager-danger h3 { margin: 0 0 8px; font-size: 13px; font-weight: var(--weight-title, 600); }
  .project-manager-danger > p { max-width: 58ch; margin: 0 0 12px; color: var(--muted); font-size: 12px; line-height: 1.55; }
  .project-manager-danger-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .project-manager .settings-footnote { margin-top: 32px; }
  @media (max-width: 760px) {
    .settings-content > .project-manager { grid-template-columns: 1fr; grid-template-rows: minmax(168px, 38vh) minmax(0, 1fr); }
    .project-manager-index { border-bottom: 1px solid var(--line); }
    .project-manager-index-actions { padding: 4px 8px 12px; }
    .project-manager-index-actions > * { font-weight: 400; }
    .project-manager-detail { padding: 24px 16px 72px; }
    .project-manager-hero { flex-direction: column; align-items: stretch; gap: 16px; }
    .project-manager-hero h1, .project-manager-hero h2 { font-size: 24px; }
    .project-manager-open, .project-manager-index-actions > *, .project-manager-danger-actions button, .project-settings-fold > summary { min-height: 44px; }
    .project-manager-create-form input, .project-settings-identity input { font-size: 16px; }
    .project-settings-fold-body .guidance-aside { grid-template-columns: 1fr; gap: 16px; }
  }
`;

export const PROJECT_GUIDANCE_SETTINGS_STYLES = `
  .project-guidance-page .settings-content { max-width: none; }
  .guidance-document { width: min(100%, 1100px); margin: 0 auto; padding: 32px 48px 0; }
  .guidance-page-header { padding-bottom: 32px; border-bottom: 1px solid var(--line-strong); display: flex; align-items: flex-end; justify-content: space-between; gap: 32px; }
  .guidance-page-header h1 { margin: 0; color: var(--ink); font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.3; letter-spacing: -.02em; }
  .guidance-page-header p { max-width: 68ch; margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
  .guidance-layout { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 56px; align-items: start; }
  .guidance-editor { margin: 32px 0 4px; padding: 24px 24px; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-soft); animation: craft-rise var(--dur-move) var(--ease-quint); }
  .guidance-editor[hidden] { display: none; }
  .guidance-editor > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
  .guidance-editor h2 { margin: 0; font-size: 17px; letter-spacing: -.015em; }
  .guidance-editor header p { margin: 4px 0 0; color: var(--muted); font-size: 11px; line-height: 1.5; }
  .guidance-editor form { margin-top: 16px; display: grid; gap: 16px; }
  .guidance-editor-fields { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 16px; }
  .guidance-editor-fields[hidden] { display: none; }
  .guidance-editor label { min-width: 0; display: grid; gap: 8px; color: var(--ink-soft); font-size: 11px; font-weight: var(--weight-control, 500); }
  .guidance-editor select, .guidance-editor textarea { width: 100%; border: 1px solid var(--line-strong); border-radius: 8px; color: var(--ink); background: var(--paper); font: inherit; }
  .guidance-editor select { min-height: 39px; padding: 0 12px; }
  .guidance-editor textarea { min-height: 86px; padding: 12px 12px; resize: vertical; line-height: 1.6; }
  .guidance-editor textarea[name=reason] { min-height: 66px; }
  .guidance-editor select:focus, .guidance-editor textarea:focus { border-color: var(--ink); outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .guidance-editor-error { margin: 0; padding: 12px 12px; border-radius: 8px; color: var(--red); background: var(--red-soft); font-size: 11px; }
  .guidance-editor footer { display: flex; justify-content: flex-end; gap: 8px; }
  .guidance-content { min-width: 0; }
  .guidance-empty { padding: 72px 24px; border-bottom: 1px solid var(--line); text-align: center; }
  .guidance-empty svg { width: 28px; height: 28px; color: var(--muted); }
  .guidance-empty h2 { margin: 16px 0 0; font-size: 17px; }
  .guidance-empty p { max-width: 56ch; margin: 8px auto 16px; color: var(--muted); font-size: 12px; line-height: 1.65; }
  .guidance-section { padding: 32px 0 32px; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 142px minmax(0, 1fr); gap: 32px; }
  .guidance-section-heading { align-self: start; position: sticky; top: 18px; }
  .guidance-section-heading h2 { margin: 0; color: var(--ink); font-size: 13px; }
  .guidance-section-heading p { margin: 4px 0 0; color: var(--faint); font-size: 11px; line-height: 1.5; }
  .guidance-entry-list { min-width: 0; display: grid; }
  .guidance-entry { min-width: 0; padding: 0 0 24px; }
  .guidance-entry + .guidance-entry { padding-top: 24px; border-top: 1px solid var(--line); }
  .guidance-entry:last-child { padding-bottom: 0; }
  .guidance-entry p { max-width: 72ch; margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.78; white-space: pre-wrap; overflow-wrap: anywhere; }
  .guidance-entry footer { margin-top: 12px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .guidance-entry-meta { color: var(--faint); font-size: 11px; font-variant-numeric: tabular-nums; }
  .guidance-entry-actions { display: flex; gap: 12px; }
  .guidance-proposals { padding: 24px 0; border-bottom: 1px solid var(--line); display: grid; gap: 16px; }
  .guidance-proposals .guidance-section-heading { position: static; }
  .guidance-proposal-list { min-width: 0; display: grid; gap: 12px; }
  .guidance-proposal { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--radius-surface); }
  .guidance-proposal header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 12px; color: var(--faint); font-size: 11px; }
  .guidance-proposal header strong { color: var(--ink); font-size: 13px; }
  .guidance-proposal p { max-width: 72ch; margin: 8px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
  .guidance-proposal-before span, .guidance-proposal .guidance-proposal-reason { color: var(--faint); font-size: 12px; }
  .guidance-proposal footer { margin-top: 12px; display: flex; gap: 8px; }
  .guidance-aside { padding-top: 32px; position: sticky; top: 0; }
  .guidance-aside section { padding: 16px 0; border-top: 1px solid var(--line-strong); }
  .guidance-aside h2 { margin: 0; font-size: 12px; }
  .guidance-aside p { margin: 8px 0 0; color: var(--muted); font-size: 11px; line-height: 1.6; }
  .guidance-aside dl { margin: 12px 0 0; display: grid; gap: 8px; }
  .guidance-aside dl div { display: flex; justify-content: space-between; gap: 12px; }
  .guidance-aside dt, .guidance-aside dd { margin: 0; font-size: 11px; }
  .guidance-aside dt { color: var(--muted); }
  .guidance-aside dd { color: var(--ink); font-weight: 400; font-variant-numeric: tabular-nums; }
  .guidance-inactive-list { margin: 12px 0 0; padding: 0; list-style: none; display: grid; gap: 12px; }
  .guidance-inactive-list li { padding-top: 12px; border-top: 1px solid var(--line); }
  .guidance-inactive-list p { margin: 0; display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  .guidance-inactive-list .guidance-entry-actions { margin-top: 8px; align-items: center; }
  .guidance-history { margin-top: 48px; border-top: 1px solid var(--line-strong); }
  .guidance-history > summary { min-height: 56px; display: flex; align-items: center; justify-content: space-between; gap: 16px; color: var(--ink); font-size: 13px; font-weight: 400; cursor: pointer; list-style: none; }
  .guidance-history > summary::-webkit-details-marker { display: none; }
  .guidance-history > summary span { color: var(--muted); font-size: 11px; font-weight: 400; }
  .guidance-history-list { border-top: 1px solid var(--line); }
  .guidance-history-row { padding: 16px 0; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 88px minmax(0, 1fr) auto; gap: 16px; }
  .guidance-history-row strong { font-size: 11px; }
  .guidance-history-row p { margin: 4px 0 0; color: var(--ink-soft); font-size: 11px; line-height: 1.55; white-space: pre-wrap; }
  .guidance-history-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .guidance-history-row time { color: var(--faint); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .guidance-history-state { margin-top: 4px; color: var(--ink-soft); font-size: 11px; font-weight: 400; }
  .guidance-history-state--inactive { color: var(--muted); }
  .guidance-history-entry { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
  .guidance-history-entry > summary { min-height: 30px; color: var(--ink); display: inline-flex; align-items: center; font-size: 11px; font-weight: 400; text-underline-offset: 3px; cursor: pointer; }
  .guidance-history-entry > summary:hover { text-decoration: underline; }
  .guidance-history-entry[open] > summary { margin-bottom: 12px; }
  .guidance-history-full { display: grid; gap: 12px; }
  .guidance-history-full > div { display: grid; gap: 4px; }
  .guidance-history-full dt { color: var(--faint); font-size: 11px; font-weight: var(--weight-control, 500); }
  .guidance-history-full dd { margin: 0; color: var(--ink-soft); font-size: 11px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
  @media (max-width: 1180px) {
    .guidance-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .guidance-aside { position: static; padding-top: 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 32px; }
  }
  @media (max-width: 760px) {
    .guidance-document { padding: 24px 16px 0; }
    .guidance-page-header { align-items: stretch; flex-direction: column; gap: 16px; }
    .guidance-page-header h1 { font-size: 24px; }
    .guidance-page-header .mw-btn--primary { align-self: flex-start; }
    .guidance-editor { margin-top: 24px; padding: 16px; }
    .guidance-editor-fields { grid-template-columns: 1fr; }
    .guidance-editor select, .guidance-editor textarea { font-size: 16px; }
    .guidance-section { grid-template-columns: 1fr; gap: 16px; }
    .guidance-section-heading { position: static; }
    .guidance-aside { grid-template-columns: 1fr; gap: 0; }
    .guidance-entry-actions .mw-btn { min-height: 44px; padding: 0 8px; display: inline-flex; align-items: center; justify-content: center; }
    .guidance-entry-actions { gap: 4px; }
    .guidance-inactive-list .guidance-entry-actions { margin-top: 4px; }
    .guidance-history-entry > summary { min-height: 44px; }
    .guidance-history-row { grid-template-columns: 76px minmax(0, 1fr); }
    .guidance-history-row time { grid-column: 2; }
  }
`;

export const SETTINGS_IA_NAV_STYLES = /* @__PURE__ */ (() => `
  body.settings-page .settings-navigation.settings-navigation--codex {
    min-height: 0;
    padding: 16px 12px 24px;
    display: flex;
    flex-direction: column;
    gap: 0;
    overflow: hidden;
  }
  body.settings-page .settings-navigation--codex .settings-nav-back {
    min-height: 32px;
    margin: 0 0 12px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    color: var(--muted);
    text-decoration: none;
    font-size: 13px;
  }
  body.settings-page .settings-navigation--codex .settings-nav-back:hover { color: var(--ink); background: transparent; box-shadow: none; }
  body.settings-page .settings-navigation--codex .settings-nav-back svg { width: 14px; height: 14px; flex: none; transform: rotate(180deg); }
  .settings-scope-switch { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; margin: 0 0 8px; flex: none; }
  body.settings-page .settings-navigation--codex .settings-scope-switch > a.mw-toggle { display: inline-flex; justify-content: center; align-items: center; grid-template-columns: none; min-height: 26px; padding: 0 8px; gap: 0; font-size: 12px; }
  .settings-nav-filter { flex: none; padding: 0 2px 10px; }
  .settings-nav-filter > input.mw-input { width: 100%; min-height: 30px; height: 30px; padding: 0 10px; font-size: 12px; border-radius: var(--r-control, 8px); }
  .settings-nav-empty { margin: 10px 8px 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .settings-nav-empty[hidden] { display: none; }
  body.settings-page .settings-navigation--codex .settings-nav-body {
    min-height: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow: auto;
    overscroll-behavior: contain;
    grid-row: auto;
  }
  body.settings-page .settings-navigation--codex .settings-nav-group-label {
    padding: 16px 8px 4px;
    color: var(--muted);
    font-size: 11px;
    font-weight: var(--weight-control, 500);
    letter-spacing: 0;
  }
  body.settings-page .settings-navigation--codex .settings-nav-group-label[hidden],
  body.settings-page .settings-navigation--codex .settings-nav-body > a[hidden] { display: none; }
  body.settings-page .settings-navigation--codex .settings-nav-body > a {
    min-height: 32px;
    padding: 0 8px;
    border-radius: var(--r-control, 8px);
    color: var(--ink-soft);
    display: flex;
    align-items: center;
    grid-template-columns: none;
    font-size: 13px;
    font-weight: 400;
  }
  body.settings-page .settings-navigation--codex .settings-nav-body > a:hover { background: var(--nav-hover, color-mix(in srgb, var(--ink) 6%, transparent)); box-shadow: none; }
  body.settings-page .settings-navigation--codex .settings-nav-body > a[aria-current="page"] {
    color: var(--ink);
    background: var(--accent-soft);
    box-shadow: none;
    font-weight: var(--weight-control, 500);
  }
  body.settings-page .settings-navigation--codex .settings-nav-body > a[aria-current="page"] svg { color: var(--accent-strong); }
  @container settings-content (max-width: 620px) {
    .settings-document { padding-top: 24px; }
    .inline-settings-form { grid-template-columns: minmax(0, 1fr); }
    .inline-settings-form > button { justify-self: start; }
  }
  @media (max-width: 760px) {
    body.settings-page .settings-navigation.settings-navigation--codex { flex-direction: row; align-items: center; overflow-x: auto; overflow-y: hidden; }
    body.settings-page .settings-navigation--codex .settings-nav-filter,
    body.settings-page .settings-navigation--codex .settings-nav-empty { display: none; }
    body.settings-page .settings-navigation--codex .settings-nav-back { margin: 0 8px 0 0; }
    body.settings-page .settings-navigation--codex .settings-nav-body { flex-direction: row; align-items: center; overflow: visible; }
    body.settings-page .settings-navigation--codex .settings-nav-group-label { display: none; }
    body.settings-page .settings-navigation--codex .settings-nav-body > a { min-width: max-content; }
  }
${CONNECTOR_EXPERIENCE_STYLES}
`)();

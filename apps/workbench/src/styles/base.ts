import { PAGE_CONTROL_INSETS } from "./page-column.js";

const BASE_SHELL_STYLES = `
  * { box-sizing: border-box; }
  /* One row for the window buttons, 48px through 760px and 52px above it.
     Use the live viewport width because WebKit can keep the old media query
     value after the standalone settings window is narrowed. */
  :root { --window-titlebar-height: calc(48px + 4px * max(0, sign(100vw - 760px))); }
  html { width: 100%; height: 100%; height: 100dvh; overflow: hidden; overscroll-behavior: none; }
  body { width: 100%; height: 100dvh; min-height: 0; margin: 0; overflow: hidden; overscroll-behavior: none; }
  button, input, textarea, select { font: inherit; }
  button { color: inherit; }
  button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .workspace-tab-menu-colors .mw-color-dot::before { width: 18px; height: 18px; }
  svg { width: 1em; height: 1em; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  [hidden] { display: none !important; }
  .icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
  .tree-resizer { position: relative; z-index: 3; cursor: col-resize; background: color-mix(in srgb, var(--rail) 36%, var(--paper)); touch-action: none; }
  .tree-resizer::before { content: ""; position: absolute; inset: 0 -5px; }
  .tree-resizer::after { content: ""; position: absolute; inset: 0 auto 0 2px; width: 1px; background: var(--line-strong); }
  .tree-resizer:hover::after, .tree-resizer:focus-visible::after, .tree-resizer.is-dragging::after { width: 2px; background: var(--blue); }
`;

export const TREE_DOCUMENT_STYLES = `
  .tree-chrome { position: relative; z-index: 4; padding: 12px 12px 8px; background: var(--nav-bg); display: grid; gap: 8px; }
  .tree-tools { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; min-width: 0; width: 100%; }
  [data-tree-filter-trigger] { width: 28px; min-width: 28px; height: 28px; padding: 0; border: 1px solid var(--line); border-radius: var(--radius-control, 8px); background: var(--paper); color: var(--ink); display: inline-grid; place-items: center; flex: none; cursor: pointer; }
  [data-tree-filter-trigger] > span { display: none; }
  [data-tree-filter-trigger] svg { width: 14px; height: 14px; color: inherit; }
  [data-tree-filter-trigger]:is(:hover, .is-active, [aria-expanded="true"]) { background: var(--nav-hover); color: var(--ink); }
  .mw-collection-fold { margin: 0; border-top: 0; }
  .mw-collection-fold > summary { list-style: none; display: flex; align-items: center; gap: 8px; height: 28px; min-height: 28px; padding: 0 8px; border-radius: 5px; color: var(--muted); cursor: pointer; user-select: none; }
  .mw-collection-fold > summary::-webkit-details-marker, .mw-collection-fold > summary::marker { display: none; }
  .mw-collection-fold > summary:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-collection-fold > summary[aria-current="page"] { color: var(--ink); }
  .mw-collection-caret { display: grid; place-items: center; width: 16px; flex: none; }
  .mw-collection-caret svg { width: 12px; height: 12px; transform: rotate(-90deg); transition: transform 130ms var(--ease-quint); }
  .mw-collection-fold[open] > summary .mw-collection-caret svg { transform: rotate(0deg); }
  .mw-collection-mark { display: grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--tone-idle, var(--muted)); }
  .mw-collection-mark svg { width: 14px; height: 14px; }
  .mw-collection-fold > summary strong { flex: 1; min-width: 0; font-size: 11px; font-weight: var(--weight-control, 500); }
  .mw-collection-fold > summary small { font-variant-numeric: tabular-nums; font-size: 11px; color: var(--faint); }
  .mw-collection-fold:not([open]) > :not(summary) { display: none; }
  .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; color: var(--muted); font-size: 12px; }
  @media (prefers-reduced-motion: reduce) {
    .mw-collection-caret svg { transition: none; }
  }
  .tree-filter-control { position: static; display: flex; align-items: center; flex: none; }
  .tree-filter-options { display: grid; max-height: 280px; overflow: auto; }
  .tree-filter-summary { margin-bottom: 0 !important; padding-top: 8px; border-top: 1px solid var(--line); }
  .tree-scroll { min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 8px 12px 16px; }
  .tree-filter-empty { margin: 32px 4px; padding: 16px 12px; color: var(--muted); background: var(--page); font-size: 13px; line-height: 1.5; text-align: center; }
  .tree-filter-empty p { margin: 0 0 8px; }
  .tree-filter-empty .mw-btn { margin-top: 4px; }
  .mw-tree, .tree-children { list-style: none; padding: 0; margin: 0; }
  .tree-item { position: relative; }
  .tree-children { margin-left: 16px; padding-left: 8px; border-left: 1px solid var(--line); }
  .tree-item.is-collapsed > .tree-children { display: none; }
  .tree-item.is-collapsed > .tree-row .tree-toggle svg { transform: rotate(-90deg); }
  .tree-row { min-width: 0; min-height: 38px; display: flex; align-items: center; }
  .tree-toggle, .tree-guide { flex: 0 0 20px; width: 20px; height: 26px; border: 0; padding: 0; background: transparent; display: grid; place-items: center; color: var(--faint); }
  .tree-toggle { cursor: pointer; }
  .tree-toggle:hover { color: var(--ink); }
  .tree-node { min-width: 0; min-height: 34px; flex: 1; padding: 4px 8px; border: 0; border-radius: 4px; background: transparent; display: flex; align-items: center; cursor: pointer; text-align: left; }
  .tree-node:hover { background: var(--nav-hover); }
  .tree-node.is-selected { color: var(--ink); background: var(--nav-active); box-shadow: none; }
  .tree-copy { min-width: 0; flex: 1; display: grid; overflow: hidden; line-height: 1.2; }
  .tree-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-control, 500); }
  .tree-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--faint); font-size: 11px; letter-spacing: .02em; }
  .tree-node.is-selected .tree-copy small { color: var(--muted); }
  .tree-deps { display: grid; gap: 4px; margin: 0 0 8px 24px; }
  .tree-dep-mark { flex: 0 0 auto; margin-top: 4px; color: var(--faint); }
  .tree-dep-mark svg { width: 12px; height: 12px; }
  .mw-object-status { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-size: 12px; font-weight: 400; }
  .mw-object-status--in_progress { color: var(--tone-progress, var(--blue)); }
  .mw-object-status--waiting_user { color: var(--tone-attention, var(--amber)); }
  .mw-object-status--blocked { color: var(--tone-blocked, var(--red)); }
  .mw-object-status--waiting { color: var(--tone-hold, var(--ink-soft)); }
  .mw-object-status--completed { color: var(--tone-done, var(--green)); }
  .mw-object-status--archived { color: var(--tone-quiet, var(--muted)); }
  .tree-node.is-selected .mw-object-status { color: var(--mw-object-status-tone, inherit); }
  .document-pane { min-width: 0; overflow: auto; background: var(--paper); }
  .document-section { padding: 24px 0; border-bottom: 1px solid var(--line); scroll-margin-top: 58px; }
  .section-heading { margin: 0 0 12px; display: flex; align-items: flex-start; gap: 8px; }
  .section-heading > span { width: 22px; height: 22px; margin-top: 1px; display: grid; place-items: center; color: var(--ink-soft); }
  .section-heading h2 { margin: 0; font-size: 17px; letter-spacing: -.015em; }
  .section-heading p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  .document-subsection { margin: 16px 0 0 32px; padding-top: 16px; border-top: 1px solid var(--line); scroll-margin-top: 12px; }
  .document-subsection:first-of-type { margin-top: 8px; padding-top: 0; border-top: 0; }
  .contract-scope-status { margin: 12px 0 0; padding: 12px 12px; border-left: 2px solid var(--green); background: var(--green-soft); display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; }
  .contract-scope-status > svg { grid-row: 1 / 3; margin-top: 1px; color: var(--green); }
  .contract-scope-status strong { font-size: 12px; }
  .contract-scope-status span { color: var(--muted); font-size: 11px; }
  .contract-coverage-group { margin-top: 12px; }
  .contract-coverage-group > h4 { margin: 0 0 8px; font-size: 12px; }
  .contract-coverage-group > article { padding: 8px 12px; border: 1px solid var(--line); border-radius: 5px; background: var(--page); display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; }
  .contract-coverage-group > article + article { margin-top: 8px; }
  .contract-coverage-group article > small { color: var(--muted); }
  .contract-coverage-group article > p, .contract-coverage-group article > ul { grid-column: 1 / -1; }
  .contract-coverage-group article > p { margin: 0; color: var(--muted); font-size: 11px; }
  .contract-coverage-group article > ul { margin: 4px 0 0; padding-left: 16px; }
  .contract-coverage-group article button { padding: 0; border: 0; color: var(--ink); background: transparent; text-align: left; cursor: pointer; }
  .subsection-heading { margin: 0 0 12px; display: flex; align-items: flex-start; gap: 8px; }
  .subsection-heading > span { width: 20px; height: 20px; display: grid; place-items: center; color: var(--ink-soft); }
  .subsection-heading h3 { margin: 0; font-size: 15px; letter-spacing: -.01em; }
  .subsection-heading p { margin: 1px 0 0; color: var(--muted); font-size: 11px; }
  .business-copy { padding-left: 32px; color: var(--ink-soft); }
  .business-copy p { margin: 8px 0; }
  .business-copy .outcome { color: var(--ink); }
  .draft-gaps { margin: 4px 0 12px 32px; padding: 12px 12px; border: 1px solid var(--line-strong); border-radius: 5px; background: var(--amber-soft); display: flex; align-items: center; gap: 16px; }
  .draft-gaps > div { min-width: 0; flex: 1; }
  .draft-gaps strong { color: var(--amber); }
  .draft-gaps p { margin: 4px 0 0; color: var(--ink); }
  .draft-gaps a { flex: 0 0 auto; color: var(--blue-dark); font-size: 12px; font-weight: 400; text-decoration: none; white-space: nowrap; }
  .draft-gaps a:hover { text-decoration: underline; }
  .doc-list { margin: 8px 0 0; padding-left: 16px; }
  .doc-list li { margin: 4px 0; }
  .empty-row { margin: 8px 0; color: var(--muted); font-size: 13px; }
  .empty-row--warning { padding: 12px 12px; color: var(--amber); background: var(--amber-soft); border-radius: 4px; }
  .clear-row { margin: 8px 0; display: flex; align-items: center; gap: 12px; color: var(--green); }
  .blocker-list, .check-list { list-style: none; padding: 0; margin: 4px 0 0; }
  .blocker-list li, .check-list li { display: flex; align-items: flex-start; gap: 12px; padding: 8px 0; }
  .blocker-list svg { flex: 0 0 auto; margin-top: 4px; color: var(--red); }
  .blocker-list span, .check-list li > span:last-child { display: grid; }
  .blocker-list small, .check-list small { color: var(--muted); }
  .check-box { flex: 0 0 15px; width: 15px; height: 15px; margin-top: 4px; border: 1px solid var(--line-strong); display: grid; place-items: center; }
  .check-box.is-checked { color: var(--action-ink); border-color: var(--action); background: var(--action); }
  .check-box svg { font-size: 12px; stroke-width: 3; }
`;

export const STYLES = /* @__PURE__ */ (() => BASE_SHELL_STYLES + TREE_DOCUMENT_STYLES)();

export const MORE_STYLES = `
.closed-permissions{display:grid;gap:8px;font-size:13px}
.closed-permissions>p{margin:0}
.closed-permissions__list{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.closed-permissions__list>li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--line)}
.closed-permissions__copy{display:grid;gap:2px;min-width:0;overflow-wrap:anywhere}
.closed-permissions__copy>strong{font-weight:var(--weight-control,500)}
.closed-permissions__list>li>.mw-btn{flex:none}
/* The notice stands where 「重新加载」 would lie over it, and draws the page again itself. */
:has(> [data-closed-permission-notice]) > div:has(> [data-ui-client-retry]){display:none}
[data-closed-permission-notice]{position:absolute;z-index:30;top:12px;inset-inline:12px;max-width:480px;max-height:calc(100% - 24px);margin-inline:auto;overflow:auto;border-radius:var(--r-card,12px);background:var(--paper);box-shadow:var(--lift-2)}
/* What of the plugin's waits for the person, at the head of a page that keeps no place for it (plugin-frame/review-permission.ts). It has the height it needs, and the page gives way;
   where next to nothing would be left of that (data-whole), it has the whole place, and what is longer scrolls there, once. */
/* The fold button overhangs its column. Keep the card's gutter even on a phone. */
[data-host-review-head]{position:absolute;z-index:1;top:0;inset-inline:0;box-sizing:border-box;padding-block:12px;padding-inline:${PAGE_CONTROL_INSETS}}
[data-host-review-head]:has(> [hidden]){display:none}
:has(> [data-plugin-view-toolbar]) > [data-host-review-head]{top:var(--mw-plugin-toolbar-h,40px)}
[data-host-review-head][data-whole]{bottom:0;overflow:auto;overscroll-behavior:contain;background:var(--surface)}
[data-host-review-head] .agent-review{padding:0;border-top:0}
[data-host-review-head] .agent-review-deck{margin-bottom:0}
@media (max-width:720px){[data-host-review-head] :is(.agent-review-fields dd,.agent-review-text__body){max-height:none}}

  .inline-ref { width: fit-content; max-width: 100%; padding: 0; border: 0; background: transparent; color: var(--blue-dark); display: inline-flex; align-items: center; gap: 4px; cursor: pointer; text-decoration: none; }
  .inline-ref:hover span { text-decoration: underline; }
  .inline-ref svg { flex: 0 0 auto; font-size: 13px; }
  .inline-ref span { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .record-id { min-width: 0; padding: 0; border: 0; background: transparent; color: var(--blue-dark); font: inherit; font-size: 11px; cursor: pointer; overflow-wrap: anywhere; text-align: left; }
  .record-id:hover { text-decoration: underline; }
  [aria-invalid="true"] { border-color: var(--red) !important; outline: 1px solid var(--red); outline-offset: -1px; }
  .fact-row { display: flex; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .fact-row:last-child { border-bottom: 0; }
  .fact-icon { flex: 0 0 auto; margin-top: 4px; color: var(--accent-strong); }
  .fact-row > span:last-child { min-width: 0; display: grid; }
  .fact-row small { color: var(--muted); overflow-wrap: anywhere; }
  .history-list { list-style: none; margin: 0; padding: 0; }
  .history-list li { display: grid; grid-template-columns: 136px minmax(0, 1fr); gap: 16px; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .history-list time { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 12px; }
  .history-list span { min-width: 0; display: grid; }
  .history-list strong, .history-list small { overflow-wrap: anywhere; }
  .history-list small { color: var(--muted); }
  .decision-receipt { margin: 16px 0 4px; padding: 12px 16px; border: 1px solid color-mix(in srgb, var(--green), var(--line) 65%); background: var(--green-soft); display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px; }
  .decision-receipt strong, .decision-receipt span { display: block; }
  .decision-receipt span { color: var(--muted); font-size: 12px; }
  .decision-receipt a { color: var(--blue-dark); font-weight: 400; text-decoration: none; }
  .create-dialog { width: min(680px, calc(100vw - 32px)); max-height: calc(100vh - 40px); padding: 0; border: 1px solid var(--control-border); border-radius: var(--radius-surface); box-shadow: var(--control-shadow); }
  .create-dialog::backdrop { background: var(--scrim); backdrop-filter: blur(2px); }
  .dialog-shell { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; max-height: calc(100vh - 40px); }
  .create-dialog header { padding: 16px 24px; border-bottom: 1px solid var(--line); display: flex; align-items: flex-start; justify-content: space-between; }
  .create-dialog header > div { display: flex; gap: 12px; }
  .dialog-icon { width: 34px; height: 34px; border-radius: 6px; background: var(--nav-hover); color: var(--ink); display: grid; place-items: center; font-size: 17px; }
  .dialog-icon--danger { color: var(--red); background: var(--red-soft); }
  .create-dialog h2 { margin: 0; font-size: 20px; }
  .create-dialog header p { margin: 1px 0 0; color: var(--muted); font-size: 12px; }
  .dialog-body { padding: 16px 24px 24px; overflow: auto; display: grid; gap: 12px; }
  .dialog-body label { display: grid; gap: 4px; }
  .dialog-body label > span, .dialog-body legend { font-weight: 400; }
  .dialog-body small { color: var(--muted); font-weight: 400; }
  .dialog-body input:not([type=checkbox]), .dialog-body textarea, .dialog-body select { width: 100%; border: 1px solid var(--control-input); border-radius: var(--radius-control); padding: 8px 12px; background: var(--paper); resize: vertical; }
  .field-row { display: grid; gap: 12px; }
  .field-row--split { grid-template-columns: 1fr 120px; }
  .dialog-body fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
  .relation-field { min-width: 0; padding: 12px 0 4px; border-top: 1px solid var(--line); }
  .relation-field-heading, .relation-field > legend { width: 100%; margin: 0 0 8px; padding: 0; display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 12px; text-align: left; }
  .relation-field-heading > span, .relation-field > legend > span { width: fit-content; height: fit-content; padding: 4px 8px; border-radius: 3px; color: var(--muted); background: var(--rail); font-size: 11px; font-weight: 400; }
  .relation-field-heading h3 { margin: 0; font-size: 15px; }
  .relation-field-heading p, .relation-field > legend small { margin: 4px 0 0; color: var(--muted); font-size: 12px; font-weight: 400; }
  .relation-field > legend strong, .relation-field > legend small { display: block; }
  .relation-preview { margin: 8px 0 0; padding: 8px 8px; border-radius: 4px; color: var(--ink-soft); background: var(--nav-hover); font-size: 12px; overflow-wrap: anywhere; }
  .form-error { margin: 0; padding: 8px 12px; border-radius: 4px; color: var(--red); background: var(--red-soft); }
  .create-dialog footer { padding: 12px 24px; border-top: 1px solid var(--line); display: flex; justify-content: flex-end; gap: 8px; }
  /* Over the assistant's panel (50) too, as the shared one is (.mw-toast--host): what it says and offers must be reached. */
  .toast { position: fixed; inset-inline: 0; margin-inline: auto; bottom: 24px; z-index: 90; }
  .bound-list { display: grid; gap: 8px; }
  .bound-list article { min-width: 0; display: grid; }
  .bound-list small { color: var(--muted); overflow-wrap: anywhere; }
  @keyframes pulse { 50% { opacity: .35; } }
`;

export const RESPONSIVE_STYLES = `
  @media (max-width: 760px) {
    body { overflow: hidden; }
    .tree-resizer { display: none; }
    .history-list li { grid-template-columns: 1fr; gap: 4px; }
    .decision-receipt { grid-template-columns: 1fr; }
    .field-row--split { grid-template-columns: 1fr; }
    .relation-field-heading, .relation-field > legend { grid-template-columns: 1fr; gap: 8px; }
    .dialog-body input:not([type=checkbox]), .dialog-body textarea, .dialog-body select { font-size: 16px; }
    .create-dialog { width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; border-radius: 0; }
    .dialog-shell { max-height: 100vh; height: 100%; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; scroll-behavior: auto !important; }
  }
`;

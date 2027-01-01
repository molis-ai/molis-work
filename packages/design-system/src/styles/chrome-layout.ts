import { iconMask } from "../icons.js";

/** AP3 visual layer: navigation-ownership. */
export const NAVIGATION_OWNERSHIP_STYLES = `  /* Runtime pane: owner and tab bars, stage, parent guard, child choices, chrome buttons, menu; settings navigation. */
  .tree-resizer::after { inset-inline: 1px; background: transparent; }
  .settings-navigation { margin: 0; padding: 32px 12px; border: 0; border-radius: 0; background: var(--nav-bg); }
  .settings-navigation a { border-radius: 6px; }
  .settings-navigation a:hover { background: var(--nav-hover); }
  .settings-navigation a[aria-current="page"] { color: var(--ink); background: var(--nav-active); box-shadow: none; }
  @media (max-width: 760px) {
    .settings-navigation { margin: 0; padding: 8px 8px; }
    .settings-navigation a { min-height: 44px; }
  }

`;

/** Shared workspace layout, terminal pane, and dark-theme chrome rules. */
export const WORKSPACE_PANES_STYLES = `
  .tree-resizer { background: var(--page); }
  .tree-resizer::after { background: var(--line); }
  .document-pane { background: var(--paper); }
  .document-section { padding: 16px 0; border-bottom-color: var(--line); }
  .document-section h2, .document-subsection h3 { letter-spacing: -.015em; }

  html[data-resolved-theme="dark"] .document-pane,
  html[data-resolved-theme="dark"] .settings-document { background: var(--paper); color: var(--ink); }
  html[data-resolved-theme="dark"] .locale-switch { background: var(--paper); }
  html[data-resolved-theme="dark"] input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not(.mw-slider, .mw-input):not(.global-search-query):not([data-mw-plain-input]):not([data-inline-title]),
  html[data-resolved-theme="dark"] textarea:not(.mw-textarea),
  html[data-resolved-theme="dark"] select:not(.mw-select) {
    border-color: var(--line-strong);
    background: color-mix(in srgb, var(--paper) 86%, var(--rail));
    color: var(--ink);
  }
  html[data-resolved-theme="dark"] .runtime-plan-shell > footer .runtime-plan-apply {
    color: var(--action-ink) !important;
  }
  html[data-resolved-theme="dark"] .tree-node:hover{ background: color-mix(in srgb, var(--blue-soft) 64%, transparent); }

  @media (max-width: 760px) {
    .workbench-header { display: none; }
  }
`;

/** AP3 visual layer: desktop-titlebar. */
export const DESKTOP_TITLEBAR_STYLES = `  /* The Goal document pane. It comes before the desktop shell's rule for the pane below, which overrides it at the same
     specificity. */
  body[data-board-view] .document-pane,
  .document-pane { padding: var(--focus-canvas-inset); scroll-padding-top: var(--focus-canvas-inset); background: color-mix(in srgb, var(--page) 78%, var(--rail)); }
  @media (max-width: 760px) {
    body[data-board-view] .document-pane,
    .document-pane { --focus-canvas-inset: 8px; }
  }
  /* Desktop shell frame: safe-area variables, the app grid, project menu, drag regions and work surface. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] { --desktop-project-control-center-y: calc(var(--desktop-titlebar-height) / 2); --desktop-native-control-row-height: var(--desktop-titlebar-height); --desktop-project-safe-inline-start: var(--desktop-native-project-safe-inline-start, 2px); --desktop-settings-safe-inline-start: var(--desktop-native-settings-safe-inline-start, 2px); }
    html[data-native-desktop="true"] body[data-desktop-shell="true"] { --desktop-native-project-safe-inline-start: var(--desktop-window-safe-inline-start, 88px); --desktop-native-settings-safe-inline-start: var(--desktop-window-safe-inline-start, 88px); }
    body[data-desktop-shell="true"] .desktop-titlebar-drag { -webkit-app-region: drag; user-select: none; }
    body[data-desktop-shell="true"] .document-pane { --focus-canvas-inset: 0px; padding-inline: 4px 12px; padding-bottom: 12px; grid-column: 3; grid-row: 2; background: var(--page); }
  }

  /* One Codex-style desktop titlebar contract. The native controls and work
     tabs live on row one; project selection gets the full second row. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] {
      --desktop-project-header-height: calc(var(--desktop-titlebar-height) * 2);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    body[data-desktop-shell="true"] .tree-row { transition: none; transform: none; }
    .focus-section-card,
    .focus-section-card-caret,
    .focus-section-card-reveal,
    .focus-section-card-content { transition: none; }
  }

`;

/** AP3 visual layer: directory-ledger. */
export const DIRECTORY_LEDGER_STYLES = `  /* Tree rows: chrome spacing, node grid, title tracking, relations, footer, compact density. */
  .tree-chrome,
  body[data-desktop-shell="true"] .tree-chrome { gap: 8px; }
  .tree-node { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  .tree-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.35; letter-spacing: -.008em; }
  .tree-node.is-selected .tree-copy small { color: var(--muted); }
  .tree-relations > summary strong { font-size: 11px; }
  .tree-relations > summary em { min-height: 19px; padding: 1px 4px; border: 1px solid color-mix(in srgb, currentColor 24%, var(--line)); border-radius: 5px; background: color-mix(in srgb, currentColor 6%, var(--rail)); display: inline-flex; align-items: center; font-size: 11px; font-weight: 400; }
  @media (min-width: 761px) {
    html[data-density="compact"] body[data-board-view] .tree-chrome { padding-block: 4px 8px; }
    html[data-density="compact"] body[data-board-view] .tree-node { min-height: 32px; }
    html[data-density="compact"] body[data-board-view] .tree-node { padding-block: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-progress > span { display: none; }
    html[data-density="compact"] body[data-board-view] .tree-progress > i { width: 24px; display: block; }
  }
  @media (max-width: 760px) {
    .tree-chrome,
    body[data-desktop-shell="true"] .tree-chrome { align-content: start; }
  }
  /* Directory rail: the tree pane, its resizer and heading. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] .tree-resizer::after { width: 8px; }
    body[data-desktop-shell="true"] .desktop-directory-panel { grid-row: 2; overflow: hidden; }
    body[data-desktop-shell="true"] .tree-row { border-radius: 8px; }
    body[data-desktop-shell="true"] .tree-row:hover,
    body[data-desktop-shell="true"] .tree-row:has(.tree-node.is-selected) { background: var(--nav-active); }
  }

  /* Unified directory ledger: Goals establish the row grammar; Inbox, Feed,
     and Sources reuse the same interaction surface without sharing domain state. */
  body[data-desktop-shell="true"] .directory-list-row {
    min-width: 0;
    border: 0;
    border-radius: 8px;
    color: var(--ink-soft);
    background: transparent;
    transition: color 130ms var(--ease-quint), background 130ms var(--ease-quint), box-shadow 130ms var(--ease-quint);
  }
  body[data-desktop-shell="true"] .directory-row-state {
    min-width: 0;
    min-height: 20px;
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, currentColor 24%, var(--line));
    border-radius: 5px;
    color: var(--muted);
    background: color-mix(in srgb, currentColor 5%, var(--paper));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    font-size: 11px;
    font-style: normal;
    font-weight: 400;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

/** The round keys on the work line share a surface, glyph size and keyboard focus. */
export const BAR_CIRCLE = `
    position: relative; flex: none; display: grid; place-items: center; width: var(--bar-circle-size, 38px); height: var(--bar-circle-size, 38px); margin: 0; padding: 0; border: 0; border-radius: 50%; background: var(--paper); color: var(--ink-soft); box-shadow: var(--lift-1); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &:is(:hover, [aria-expanded="true"]):not(:disabled) { background: var(--rail); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
`;

/**
 * The parts of the workbench's frame (decision 101): the text directory, the right column, the circles, the input and the tools
 * at its foot. The page stands on the window's one ground (decision 110); only a block of the right column has a hairline and a shadow.
 */
export const WORKSPACE_FRAME_STYLES = `
  .mw-text-dir {
    display: flex; flex-direction: column; gap: 20px; min-width: 0; padding: 8px 12px 24px 26px; box-sizing: border-box; font-size: 13px;
    section { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
    button:where(:not(.mw-menu__item)) { position: relative; display: inline-flex; align-items: center; max-width: 100%; margin: 0; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--muted); font: inherit; text-align: start; cursor: pointer; transition: color var(--dur-hover) var(--ease-quint); }
    button > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    button:is(:hover, :focus-visible, [aria-current]), .mw-text-dir__group { color: var(--ink); }
    [aria-current] { font-weight: var(--weight-control, 500); }
    [aria-current]::before { content: ""; position: absolute; inset-inline-start: -12px; top: 50%; width: 5px; height: 5px; margin-top: -2.5px; border-radius: 50%; background: var(--accent); }
  }
  /* A group's items stand in under its name, past the glyph (14 + 7); those under a heading one step further. The dot of the current one keeps to its own row. */
  .mw-text-dir mark { background: var(--accent-soft); color: var(--accent-strong); border-radius: 2px; }
  .mw-text-dir__head, .mw-text-dir__tools, .mw-text-dir__query, .mw-text-dir__summary { min-width: 0; display: flex; align-items: center; }
  .mw-text-dir__head { width: 100%; justify-content: space-between; gap: 4px; }
  .mw-text-dir__head .mw-text-dir__group { min-width: 0; }
  .mw-text-dir__tools { flex: none; }
  .mw-text-dir .mw-text-dir__tool {
    flex: none; width: 28px; height: 28px; justify-content: center;
    svg { width: 15px; height: 15px; }
    &:is(:hover, :focus-visible, [aria-expanded=true]) { background: var(--nav-hover); color: var(--ink); }
    &[data-active] { color: var(--accent-strong); }
    &[data-active]::after { content: ""; position: absolute; width: 4px; height: 4px; top: 4px; right: 4px; border-radius: 50%; background: currentColor; }
  }
  .mw-text-dir .mw-text-dir__menu { width: min(230px, calc(100vw - 32px)); font-size: 13px; }
  .mw-text-dir__menu .mw-menu__item > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-text-dir__query, .mw-text-dir__summary { width: 100%; margin-block: 2px; gap: 4px; }
  .mw-text-dir__query input { min-width: 0; flex: 1; padding: 4px 0; font: inherit; border: 0; border-bottom: 1px solid var(--line); color: var(--ink); background: none; }
  .mw-text-dir__query input::-webkit-search-cancel-button { display: none; }
  .mw-text-dir__summary { font-size: 12px; color: var(--muted); }
  .mw-text-dir__summary button[data-dir-edit] { min-width: 0; flex: 1; color: var(--accent-strong); }
  .mw-text-dir__summary small { font-size: inherit; white-space: nowrap; }
  @media (pointer: coarse) {
    .mw-text-dir .mw-text-dir__tool { width: 44px; height: 44px; }
    .mw-text-dir__query input { min-height: 44px; font-size: 16px; }
    .mw-text-dir__summary button[data-dir-edit], .mw-text-dir__menu .mw-menu__item { min-height: 44px; }
  }
  .mw-text-dir section > :is(.mw-text-dir__group, .mw-text-dir__head) ~ * { --in: 21px; margin-inline-start: var(--in); max-width: calc(100% - var(--in)); }
  .mw-text-dir section > .mw-text-dir__heading ~ :is(.mw-text-dir__row, .mw-text-dir__line):not([data-whole]) { --in: 33px; }
  .mw-text-dir .mw-text-dir__row > svg { flex: none; width: 14px; height: 14px; margin-inline-end: 1px; color: var(--hue-gray); }
  .mw-text-dir .mw-text-dir__row { gap: 6px; min-height: 26px; &[data-live] { color: var(--ink-soft); } &:is(:hover, :focus-visible, [aria-current]) { color: var(--ink); } }
  .mw-text-dir .mw-text-dir__group { gap: 7px; min-height: 28px; font-weight: var(--weight-title, 600); svg { flex: none; width: 14px; height: 14px; color: var(--group); } }
  .mw-text-dir .mw-text-dir__row > small { flex: none; color: var(--muted); font-size: 12px; font-weight: 400; &[data-news] { color: var(--accent-strong); } }
  .mw-text-dir__line { display: flex; align-items: center; gap: 4px; width: 100%; min-width: 0; > .mw-text-dir__row { flex: 1 1 auto; min-width: 0; } }
  .mw-text-dir .mw-text-dir__key {
    flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
    svg { width: 13px; height: 13px; stroke-width: 2; }
    &:hover { background: var(--nav-hover); }
    &[aria-pressed="true"] { color: var(--accent-strong); }
  }
  .mw-text-dir__line:is(:hover, :focus-within, :has([aria-current], [aria-pressed="true"])) > .mw-text-dir__key { opacity: 1; }
  .mw-text-dir :is(.mw-text-dir__heading, .mw-text-dir__note) { max-width: 100%; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 24px; text-overflow: ellipsis; white-space: nowrap; }
  .mw-text-dir__heading { padding-top: 4px; color: var(--ink-soft) !important; font-weight: var(--weight-control, 500); }
  /* Amber: it waits for the person. A still arc: work is under way. */
  .mw-text-dir__state { flex: none; box-sizing: border-box; width: 9px; height: 9px; border-radius: 50%; }
  .mw-text-dir__state[data-state="waiting"] { width: 6px; height: 6px; background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
  .mw-text-dir__state[data-state="running"] { border: 1.5px solid color-mix(in srgb, var(--accent) 24%, transparent); border-top-color: var(--accent); border-right-color: var(--accent); }

  .mw-side-column { display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 0; }
  .mw-side-block {
    display: flex; flex-direction: column; flex: 0 1 auto; min-height: 46px; min-width: 0; overflow: hidden; border-radius: 16px; background: var(--paper); color: var(--ink); box-shadow: var(--sheet-shadow);
    &[data-fill]:not([data-folded]) { flex: 1 1 auto; }
    &[data-folded] { flex: none; > .mw-side-block__body.mw-side-block__body { display: none; } .mw-side-block__title { color: var(--muted); font-weight: var(--weight-control, 500); } }
    > header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 46px; padding: 0 8px 0 18px; }
    &[data-fill] > header { padding-inline-start: 26px; }
  }
  .mw-side-block__title { min-width: 0; min-height: 30px; margin: 0; padding: 0; overflow: hidden; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; font-size: 13px; font-weight: var(--weight-title, 600); text-align: start; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
  .mw-side-block__body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 4px 18px 20px; font-size: 13px; }
  .mw-side-block[data-fill] > .mw-side-block__body { padding-inline-start: 26px; }
  /* A body that brings its own edges and scrolling (a plugin's view, the browser) starts right under the name. */
  .mw-side-block[data-flush] { > header { padding-inline-start: 18px; } > .mw-side-block__body { display: flex; flex-direction: column; overflow: hidden; padding: 0; } }
  .mw-side-block__tools { display: flex; align-items: center; gap: 2px; margin-inline-start: auto; }

  .mw-bar-circles { display: flex; gap: 8px; }
  @media (max-width: 600px) { .mw-bar-circles { --bar-circle-size: 44px; } }
  .mw-bar-circle {
    ${BAR_CIRCLE}
    box-shadow: var(--bar-circle-shadow);
    &[data-dot]::after { content: ""; position: absolute; inset-inline-end: 1px; top: 1px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--page); }
    &[data-dot="wait"]::after { background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
    &[data-badge]::after { content: attr(data-badge); position: absolute; inset-inline-end: -3px; top: -3px; box-sizing: border-box; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--ink); color: var(--paper); box-shadow: 0 0 0 2px var(--page); font-size: 11px; font-weight: var(--weight-title, 600); font-variant-numeric: tabular-nums; line-height: 16px; text-align: center; }
    &[data-badge-tone="wait"]::after { background: var(--amber); color: var(--page); }
    &[hidden] { display: none; }
  }
  /* The tools are flat and the circles are raised: a tool is the circles' size, so it is as easy to land on, and never rises, pressed or not. */
  .mw-bar-tools { display: flex; gap: 4px; }
  .mw-bar-tool {
    position: relative; flex: none; display: grid; place-items: center; width: 38px; height: 38px; margin: 0; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &[data-dot]::after { content: ""; position: absolute; inset-inline-end: 6px; top: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--page); }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; }
    &[aria-pressed="true"] { background: var(--nav-active); color: var(--ink); }
    /* A tool with no room stands behind the last one (data-tucked); a tool not offered here, nowhere. */
    &:is([hidden], [data-tucked]) { display: none; }
  }

  @media (pointer: coarse) { .mw-side-block__title { min-width: 44px; min-height: 44px; } .mw-text-dir :is(.mw-text-dir__row, .mw-text-dir__group) { min-height: 44px; } .mw-text-dir .mw-text-dir__key { width: 44px; height: 44px; opacity: 1; } :is(.mw-bar-circle, .mw-bar-tool) { width: 44px; height: 44px; } }
  @media (prefers-reduced-motion: reduce) { :is(.mw-bar-circle, .mw-bar-tool), .mw-text-dir button { transition: none; } }
`;

/**
 * The workbench's one input (decisions 101 and 104; docs/design/whole-product): the platform's composer drawn as one capsule.
 * While the words fit one line (`data-rest`, kept by browser/composer-view.ts; a turn running with nothing written too, stop in send's place) it is one row — the state circle's place, who it
 * goes to when that is not plainly the Assistant, the words, what to bring, send; past one line the words take the rows above
 * and the rest stays where it was, so nothing under the hand moves. The parts are the composer's own elements; the foot lets
 * its two groups into the box's columns.
 *
 * `--capsule-state` and `--capsule-key` are the room the page's own circle and key take at the foot (the workbench's state
 * circle and the conversation's key; nothing where a page has none).
 */
const IN = ":is(.assistant-composer, .assistant-task-input .mw-subtask__composer) > .mw-composer";
const BOX = `${IN} > .mw-composer__box`;
/** The input's whole ground: the composer, and the rows the Assistant puts over the words. */
const DOCK = ".mw-capsule";
const ROWS = ":is(.assistant-context-strip, .assistant-next-row)";
/** The first line inside the box: the Assistant's own next steps, or what a page suggests saying. */
const NEXT = `:is(${DOCK} > .assistant-next-row, ${BOX} > .mw-composer__next)`;
const REST = `${IN}[data-rest]`;
const ASSISTANT = ".assistant-composer[data-composer-tools-in-add] > .mw-composer";
/** The bar with something standing above the editor: who it goes to, the matter it is about. A page's always has its own ground. */
const ABOVE = `${DOCK}:is([data-receiver="page"], :has(> .assistant-composer > .mw-composer > .mw-composer__context))`;
const PHONE = `${BOX}:not([data-receiver="page"] *):has(.mw-composer__to, .mw-btn-group:not([data-composer-tools-in-add] *))`;

export const CAPSULE_COMPOSER_STYLES = `
  :is(${DOCK}, .work-line-row) { --capsule-pad: 9px; --capsule-h: 38px; --capsule-gap: 8px; --bar-circle-size: var(--capsule-h); --capsule-radius: calc(var(--capsule-h) / 2); }
  ${DOCK} { --capsule-state: 0px; --capsule-key: 0px; position: relative; min-width: 0; --capsule-shadow: var(--bar-input-shadow); --capsule-corner: 22px; border-radius: var(--capsule-corner); background: var(--paper); box-shadow: var(--capsule-shadow); transition: box-shadow var(--dur-hover) var(--ease-quint); }
  ${DOCK}:not([data-child-record]):has(> .assistant-composer > .mw-composer[data-rest]):not(:has(> ${ROWS}:not([hidden]))) { --capsule-corner: calc(var(--capsule-radius) + var(--capsule-pad)); }
  ${DOCK}:has(${BOX}:focus-within) { --capsule-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent), 0 5px 24px -7px color-mix(in srgb, var(--accent) 18%, transparent); }
  /* 无痕: what is said here is not kept, and the bar looks it for as long as that is so. */
  ${DOCK}[data-incognito] { outline: 1.5px dashed var(--line-strong); outline-offset: -1.5px; }
  ${DOCK}:has(${BOX}[data-dropping]) { --capsule-shadow: 0 0 0 2px var(--accent), var(--lift-2); }
  ${DOCK}:has(${IN}[data-state="failed"]) { --capsule-shadow: 0 0 0 1.35px color-mix(in srgb, var(--red) 55%, transparent), var(--lift-2); }
  /* What stands above is outside the editor. Draw this capsule's paper and focus on the editor alone. */
  ${ABOVE} { background: none; box-shadow: none; --editor-corner: var(--capsule-corner); --editor-paper: var(--paper); --editor-shadow: var(--capsule-shadow); }
  ${IN} > .mw-composer__context {
    --context-h: 32px;
    display: flex; align-items: stretch; min-width: 0; gap: 8px;
    .mw-composer-requirement {
      flex: 1 1 auto; margin: 0; padding: 0 0 0 12px;
      border-radius: 99px; box-shadow: inset 0 0 0 1px var(--line), var(--lift-1);
      > [role=status] { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      @container mw-composer (max-width: 520px) { > .mw-btn > svg { display: none; } }
      /* Keep the whole height clickable. Only the dark fill is inset. */
      > .mw-btn {
        min-height: var(--context-h); padding: 0 11px; line-height: 1.3;
        border: 3px solid transparent; background-clip: padding-box; box-shadow: none; border-radius: 99px;
      }
    }
  }
  ${DOCK} ${IN} > .mw-composer__context > .mw-composer__to {
    width: fit-content; max-width: 100%; margin: 0; grid-area: auto;
    &:not(:only-child) { max-width: 36%; }
    .mw-tag { display: flex; align-self: stretch; align-items: stretch; position: relative; max-width: 100%; height: auto; min-height: var(--context-h); padding: 0; gap: 0; border: none; outline: 1px dashed var(--line-strong); outline-offset: -1px; border-radius: 99px; background: var(--paper); color: var(--muted); }
    .mw-tag:is(:hover,:focus-within,:has([aria-expanded=true])) { color: var(--ink); outline-color: var(--muted); }
    .mw-tag > svg { position: absolute; align-self: center; left: 11px; display: block; color: inherit; pointer-events: none; }
    [data-composer-receiver] { box-sizing: border-box; width: 100%; min-height: var(--context-h); padding: 0 var(--tag-end, 30px) 0 12px; background: none; font-size: 12px; font-weight: 500; }
    svg + [data-composer-receiver] { padding-left: 32px; }
    .mw-tag > span { align-self: center; padding: 0 var(--tag-end, 12px) 0 12px; font-size: 12px; font-weight: 500; }
    .mw-tag > svg + span { padding-left: 32px; }
    .mw-tag:has([data-tag-remove]) { --tag-end: 34px; }
    [data-tag-remove] { position: absolute; right: 4px; align-self: center; display: grid; place-items: center; width: 24px; height: 24px; margin: 0; padding: 0; border-radius: 50%; }
    .mw-tag:has([data-tag-remove])::after, .mw-tag:not(:has([data-composer-receiver]))::after { display: none; }
    .mw-tag::after { content: ""; position: absolute; align-self: center; right: 10px; width: 13px; height: 13px; background: currentColor; mask: ${iconMask("chevron-down")} center / contain no-repeat; pointer-events: none; }
  }
  /* What the next Send carries, and the next steps: rows over the words that give way as soon as there is none. */
  ${DOCK} > ${ROWS} { padding: 10px 12px 0; overflow: hidden; }
  ${DOCK} > ${ROWS}[hidden] { display: none; }
  ${DOCK} > ${ROWS}[data-leaving] { position: absolute; pointer-events: none; }
  /* Where only the place the words go to stands over the editor, the next steps share its line: they begin where its tag ends
     instead of taking a line of their own above it. A finger keeps its own taller line, and so does a page that cannot anchor. */
  @supports (top: anchor(--composer-to top)) {
    @media (width > 600px) and (pointer: fine) {
      ${DOCK} { anchor-scope: --composer-to; }
      ${DOCK} ${IN} > .mw-composer__context > .mw-composer__to:only-child { anchor-name: --composer-to; }
      ${DOCK}:has(> .assistant-composer > .mw-composer > .mw-composer__context > .mw-composer__to:only-child) > .assistant-next-row:not([hidden]) {
        position: absolute; z-index: 1; top: anchor(--composer-to top); right: 0; left: calc(anchor(--composer-to right) + 8px); height: anchor-size(--composer-to height);
        display: flex; align-items: center; padding: 0 12px 0 0;
      }
    }
  }
  ${NEXT} .mw-ix-steps { --mw-ix-step-h: 27px; gap: 7px; overflow-x: auto; }
  @media not (forced-colors:active) { ${NEXT} .mw-ix-steps { scrollbar-width: none; } }
  ${NEXT} .mw-ix-step { padding: 0 10px; border-radius: 99px; background: var(--control-fill-hover); box-shadow: none; color: var(--ink-soft); font-size: 12px; }
  ${NEXT} .mw-ix-step:hover { background: var(--nav-press); color: var(--ink); }
  .assistant-composer { position: relative; }
  ${IN} { --composer-row: 1; width: 100%; }
  /* A standing condition is a row of the capsule like the others: inside its round corners, its action a quiet word. */
  ${IN} > .mw-composer__notice { flex-wrap: nowrap; margin: 0; padding: 9px 16px 0; }
  ${IN} > .mw-composer__notice > .mw-composer__notice-text { flex: 1 1 0; }
  ${IN} > .mw-composer__notice > .mw-btn { min-width: 0; margin: 0; padding: 0 2px; background: none; box-shadow: none; color: var(--accent-strong); font-size: 12px; }
  ${BOX} {
    display: grid; grid-template-columns: var(--capsule-state) auto auto minmax(0, 1fr) auto var(--capsule-before-add, 0px) auto auto; align-items: center; align-content: end;
    box-sizing: border-box; min-height: calc(var(--capsule-h) + var(--capsule-pad) * 2); padding: var(--capsule-pad);
  }
  ${IN}:is(*, [data-notice][data-state]) > .mw-composer__box:is(*, :focus-within, [data-dropping]) {
    border-radius: var(--editor-corner, inherit); background: var(--editor-paper, none); box-shadow: var(--editor-shadow, none);
  }
  ${BOX} :is(.mw-composer__foot, .mw-composer__start) { display: contents; }
  /* Rows, top to bottom: what the page adds, the words, the one status line, the foot. */
  ${BOX} > * { grid-column: 1 / -1; }
  ${BOX} > .mw-cmdchip { grid-row: 1; margin: 2px 4px 6px; }
  ${BOX} > .mw-composer__next { grid-row: 2; min-width: 0; padding: 2px 4px 8px; }
  ${BOX} > .mw-cmdprompt { grid-row: 2; margin: 0 4px 6px; }
  ${BOX} > .mw-composer__files { grid-row: 3; padding: 0 0 8px; }
  ${BOX} > .mw-composer__restore { grid-row: 4; padding: 0 8px 6px; }
  ${BOX} > .mw-composer__text { grid-area: 5 / 1 / 6 / -1; padding: 4px 8px 9px; }
  ${BOX} > .mw-composer__status { grid-row: 6; padding: 0 8px 8px; }
  ${BOX} > .mw-composer__text > .mw-composer__input:not(#mw-composer) { box-sizing: border-box; height: auto; min-height: 24px; max-height: min(40dvh, 320px); padding: 0; font-size: 15px; line-height: 24px; }
  ${REST} > .mw-composer__box > .mw-composer__text { grid-area: 7 / 4 / 8 / 5; padding: 0 var(--capsule-gap); }
  ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 24px; max-height: 24px; overflow: hidden; resize: none; }
  ${IN} .mw-composer__input:placeholder-shown { text-overflow: ellipsis; }
  ${IN} .mw-composer__input::placeholder { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The foot: each part keeps its column in both. */
  ${IN} .mw-composer__to { grid-area: 7 / 2; min-width: 0; margin-inline: 6px 0; padding: 0; }
  ${IN} .mw-composer__to .mw-tag { max-width: 12em; cursor: pointer; }
  ${REST} .mw-composer__to .mw-tag { max-width: 9em; }
  /* The scene's own choices wait behind 更多, above the box. */
  ${IN} .mw-composer__more { display: block; grid-area: 7 / 5; margin: 0; }
  ${IN} .mw-composer__controls { position: absolute; z-index: 60; right: 0; bottom: calc(100% + 8px); display: none; flex-wrap: wrap; gap: 4px; max-width: 100%; margin: 0; padding: 6px; border-radius: 12px; background: var(--popover); box-shadow: var(--lift-3); animation: craft-rise-from-bar var(--dur-move) var(--ease-quint); }
  ${IN} .mw-composer__more:has(> [aria-expanded="true"]) + .mw-composer__controls { display: flex; }
  /* What a page sets for the next words stands beside who they go to: small keys on the line over the box. */
  ${IN} > .mw-composer__context > .mw-composer__controls {
    position: static; display: flex; flex: none; flex-wrap: nowrap; gap: 8px; margin: 0; padding: 0; background: none; box-shadow: none; animation: none;
    > .mw-btn { min-height: var(--context-h); height: var(--context-h); padding: 0 12px; border: 0; border-radius: 99px; background: var(--paper); box-shadow: inset 0 0 0 1px var(--line), var(--lift-1); color: var(--muted); font-size: 12px; }
    > .mw-btn > svg { width: 14px; height: 14px; }
    > .mw-btn:hover:not(:disabled, [aria-pressed="true"]) { color: var(--ink); }
    > .mw-btn[aria-pressed="true"] {
      background: var(--ink); box-shadow: var(--lift-1); color: var(--paper);
      &:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 85%, var(--paper)); }
    }
    > .mw-btn:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  ${IN} .mw-composer__start > .mw-compose__anchor { grid-area: 7 / 7; }
  /* The conversation key sits just before ＋, or before the actions when a child takes no attachments. */
  @supports (anchor-name: --x) {
    ${IN} .mw-composer__start > .mw-compose__anchor,
    ${BOX}:not(:has([data-composer-add])) .mw-composer__end { anchor-name: --composer-add; }
  }
  /* The trailing keys keep their full width. The receiver name can yield room, the hit targets cannot. */
  ${IN} .mw-composer__end { grid-area: 7 / 8; min-width: max-content; margin-inline: var(--capsule-gap) 0; gap: var(--capsule-gap); }
  ${BOX} :is(.mw-tag, .mw-tag button, .mw-upload .mw-btn, .mw-cmdchip .mw-btn) { border-radius: var(--capsule-radius); }
  /* Pages and the subtask composer use separate circles for each action. */
  ${IN} .mw-composer__end > .mw-btn-group { gap: var(--capsule-gap); }
  .mw-capsule__state, .work-line-slot .work-expand,
  ${BOX} :is([data-composer-more], [data-composer-add], [data-composer-voice], [data-composer-send], [data-compose-menu-toggle], [data-composer-stop]) {
    ${BAR_CIRCLE}
    --joined-radius: 50%; --r-control: 50%;
    min-width: var(--capsule-h); min-height: var(--capsule-h); font-size: 12px;
    &:disabled { background: var(--control-fill); color: var(--muted); box-shadow: none; cursor: not-allowed; }
    &[data-composer-stop]:not(:disabled) { color: var(--red); }
  }
  /* An explicit redirect or queue keeps its full name above the round key, even on a phone. */
  ${BOX}:has([data-composer-mode]) { align-items: end; }
  ${IN} .mw-composer__end:has([data-composer-mode]) { margin-top: calc(1lh + 4px); }
  ${IN} [data-composer-mode] > svg { display: block; }
  ${IN} [data-composer-mode] > [data-slot=button-label] { position: absolute; bottom: calc(100% + 4px); inset-inline-end: 0; white-space: nowrap; pointer-events: none; }
  /* Conversation titles stay in the header. Give the words a little more room beside the clock. */
  ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 12px; }
  .work-line-slot:has([data-composer-tools-in-add]) .work-expand,
  ${ASSISTANT} > .mw-composer__box :is([data-composer-add], [data-composer-voice]) {
    background: transparent; box-shadow: none;
    &:is(:hover, [aria-expanded="true"]):not(:disabled) { background: var(--control-fill-hover); color: var(--ink); box-shadow: none; }
  }
  ${ASSISTANT} > .mw-composer__box :is([data-composer-add], [data-composer-voice]) > svg { width: 20px; height: 20px; }
  /* It waits while the line above says how the last recording is doing. */
  ${IN}:has(.mw-voice--line) > .mw-composer__box [data-composer-voice] { display: none; }
  ${ASSISTANT} .mw-composer__start .mw-compose__menu:has([data-composer-control]) { right: 0; left: auto; }
  ${ASSISTANT} .mw-composer__start .mw-compose__menu:has([data-composer-control]) .mw-menu { transform-origin: bottom right; }
  ${BOX} > .mw-voice--line { padding: 2px 8px 4px; }
  ${BOX}[data-dictating] {
    > .mw-voice--row { grid-area: 7 / 2 / 8 / -1; min-height: var(--capsule-h); padding-inline: 12px 4px; }
    > .mw-composer__foot { display: none; }
  }
  .work-line-slot:has(.mw-composer__box[data-dictating]) .work-keys { display: none; }
  /* A single raised action with two hit targets. Keep the menu anchored to the composer. */
  ${ASSISTANT} .mw-composer__end {
    --send-width: 53px; --delivery-width: 34px; --send-inset: 16px;
    > .mw-btn-group { gap: 0; }
    :is([data-composer-send], [data-compose-menu-toggle]) {
      --joined-radius: 0; --r-control: var(--capsule-radius);
      display: inline-flex; justify-content: center; align-items: center; border-radius: var(--capsule-radius);
      box-shadow: none; font-size: 13px; font-weight: 550; line-height: 1; white-space: nowrap;
      &:not(:disabled) { background: var(--ink); color: var(--paper); }
      &:is(:hover, [aria-expanded="true"]):not(:disabled) { color: var(--paper); background: color-mix(in srgb, var(--ink) 85%, var(--paper)); box-shadow: none; }
    }
    [data-composer-send] {
      width: auto; min-width: var(--send-width); padding-inline: var(--send-inset);
      > [data-slot=button-label] { white-space: nowrap; }
      &.mw-btn--icon-only:not([data-loading]) > svg { display: none; }
      &.mw-btn--icon-only:not([data-loading]) > .mw-sr-only { position: static; width: auto; height: auto; margin: 0; clip: auto; }
    }
    .mw-btn-group > [data-composer-send] { min-width: var(--send-width); padding-inline-end: calc(var(--send-inset) - 5px); }
    [data-compose-menu-toggle] {
      width: var(--delivery-width); min-width: var(--delivery-width); padding-inline-end: 3px;
      > svg { width: 15px; height: 15px; }
      &::before { content: ""; position: absolute; inset-inline-start: 0; width: 1px; height: 15px; background: currentColor; opacity: .26; }
    }
  }
  @container mw-composer (min-width: 481px) {
    ${ASSISTANT} .mw-composer__end:has([data-composer-mode]) { margin-top: 0; }
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > svg { display: none; }
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > [data-slot=button-label] { position: static; }
  }
  @container mw-composer (max-width: 480px) {
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > [data-slot=button-label] { color: var(--ink); }
  }
  /* How things stand, at its start: amber while something waits for the person, the progress tone while work is under way. */
  .mw-capsule__state { position: absolute; z-index: 2; left: var(--capsule-pad); bottom: var(--capsule-pad); box-shadow: var(--bar-circle-shadow);
    &[data-state="wait"] { background: var(--amber-soft); color: var(--amber); } &[data-state="run"] { background: var(--hue-blue-soft); color: var(--tone-progress); }
  }
  ${DOCK}:has(> .mw-capsule__state:not([hidden])) { --capsule-state: var(--capsule-h); }
  /* A finger: 44px targets, in the same height. */
  @media (max-width: 600px), (pointer: coarse) {
    :is(${DOCK}, .work-line-row) { --capsule-pad: 6px; --capsule-h: 44px; }
    ${NEXT} .mw-ix-steps { --mw-ix-step-h: 44px; }
    ${BOX} > .mw-composer__text > .mw-composer__input:not(#mw-composer) { min-height: 44px; padding-block: 10px; font-size: 16px; }
    ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 44px; max-height: 44px; }
    ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 7px; }
    ${ASSISTANT} .mw-composer__end { --send-width: 48px; --delivery-width: 44px; --send-inset: 12px; }
    ${ASSISTANT} .mw-menu__item { min-height: 44px; }
    /* The receiver and its reset are two distinct touch targets. Neither may reach into the words. */
    ${IN} .mw-composer__to .mw-tag:has([data-composer-receiver]):has([data-tag-remove]) { min-width: calc(2 * var(--capsule-h)); }
    ${IN} > .mw-composer__context { --context-h: 44px; }
  }
  /* Leave the whole line for a draft. The receiver and More sit together above the bottom row,
     where the circle, conversation key, attachment and split send keep their own touch targets. */
  @media (max-width: 600px) {
    :is(${DOCK}, .work-line-row) { --capsule-gap: 4px; }
  }
  /* The side menus can leave less room on a tablet than on a phone. Fit the actual composer. */
  @container mw-composer (max-width: 480px) {
    /* The chooser has no conversation key. Leave its column free for the three send actions. */
    ${PHONE} { grid-template-columns: var(--capsule-h) var(--capsule-key) var(--capsule-h) minmax(0, 1fr) var(--capsule-h); column-gap: var(--capsule-gap); }
    ${PHONE} > .mw-composer__text { grid-area: 5 / 1 / 6 / -1; padding: 0 8px 4px; }
    ${PHONE} .mw-composer__to { grid-area: 7 / 1 / 8 / 5; margin: 0; }
    ${PHONE} .mw-composer__more { grid-area: 7 / 5; margin-block-end: var(--capsule-gap); }
    ${PHONE} .mw-composer__start > .mw-compose__anchor { grid-area: 8 / 3; }
    ${PHONE} .mw-composer__end { grid-area: 8 / 4 / 9 / -1; justify-content: flex-end; margin-inline: 0; }
  }
  @container mw-composer (max-width: 440px) {
    ${DOCK} ${IN} > .mw-composer__context > .mw-composer__to:not(:only-child) {
      flex: 1 1 44%; max-width: 44%;
      .mw-tag { width: 100%; }
    }
    /* What blocks the send comes before what it is set to; otherwise a place is told by its glyph. */
    ${IN} > .mw-composer__context:has(> .mw-composer-requirement) > .mw-composer__controls { display: none; }
    ${IN} > .mw-composer__context > .mw-composer__controls > .mw-btn:not([aria-pressed]):has(> svg) { padding: 0; width: var(--context-h); font-size: 0; }
    ${IN} > .mw-composer__context .mw-composer-requirement {
      flex: 1 1 56%; gap: 6px; padding-inline: 10px 0;
      > [role=status] { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
      > .mw-btn { min-width: 0; max-width: none; flex: 1; padding-inline: 8px; }
    }
  }
  /* On a 320px phone, and beside the way back from settings on a wider one, there is room for the words and Send, not for the microphone. */
  @container mw-composer (max-width: 298px) { ${BOX} .mw-composer__end > [data-composer-voice] { display: none; } }
  /* Stop, Send and its arrow fill the narrowest row while a turn runs; the microphone comes back when it ends. */
  @container mw-composer (max-width: 340px) { ${BOX} .mw-composer__end:has([data-composer-stop]) > [data-composer-voice] { display: none; } }
  /* A round that can also be paused has a fourth key there, so that row runs out sooner. */
  @container mw-composer (max-width: 460px) { [data-receiver="page"] ${BOX} .mw-composer__end:has([data-composer-stop]) > [data-composer-voice] { display: none; } }
  @container mw-composer (max-width: 370px) {
    ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 5px; }
  }
  /* The return shares the line. Only the text area shrinks when it appears, never the Send target. */
  @container work-input (max-width: 370px) {
    ${ASSISTANT} .mw-composer__end { --send-width: 44px; --send-inset: 8px; }
  }
  @media (max-width: 360px) {
    ${DOCK}[data-receiver="page"] { --capsule-gap: 2px; }
  }
`;

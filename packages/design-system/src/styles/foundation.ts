import { categoryPickerStyles } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CATEGORY_STYLES } from "./category-colors.js";
import { BASELINE_SKIN, baselineTerminal } from "../baseline.js";
import { compactTokenDeclarations, renderRootSkinScope, renderSkinScope } from "../appearance-tokens.js";

const LAYOUT_TOKENS = `
  --measure-reading: 700px;
  --measure-form: 760px;
  --measure-stage: 960px;
  --measure-wide: 1152px;
  --master-w: 240px;
  --master-w-wide: 280px;
  --text-start: 44px;
`;

const FOUNDATION_BASE_BODY = `
  ${CATEGORY_STYLES}
  :root {${compactTokenDeclarations(LAYOUT_TOKENS)}}

  body {
    background: var(--page);
    color: var(--ink);
    font: var(--type-body-size)/var(--type-body-line-height) var(--font);
    text-rendering: optimizeLegibility;
  }

  /* Dim handled, archived or disabled rows while keeping their actions readable. */
  [data-dimmed] { --ink: var(--muted); --ink-soft: var(--faint); color: var(--ink); }
  :where([data-dimmed]) :where(button, a, input, select, [role="button"]) { --ink: var(--text); --ink-soft: var(--muted); color: var(--text); }

  svg { stroke-width: 2; }
  :is(button, input, textarea, select, a, summary):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  /* A text field takes the shared stroke as a thin grey line on its own edge, where nothing around it can cut it off. */
  :is(input, textarea, select):not([type="checkbox"], [type="radio"], [type="range"]) { --focus-stroke: 1px solid var(--control-ring); --focus-stroke-inset: -1px; }
  input:not([type="checkbox"], [type="radio"], [type="range"], .mw-slider, .mw-input, .mw-textarea, .mw-select, .global-search-query, [data-mw-plain-input]),
  textarea:not(.mw-textarea),
  select:not(.mw-select) { border: 1px solid var(--line-strong); border-radius: 8px; background: var(--paper); color: var(--ink); box-shadow: none; }
  .dialog-shell { border: 0; border-radius: 10px; background: var(--popover); color: var(--ink); box-shadow: var(--shadow); }
`;

const TERMINAL_THEME_SCOPES = `
  html[data-resolved-terminal-theme="light"] {
    ${baselineTerminal("light")}
  }

  html[data-resolved-terminal-theme="dark"] {
    ${baselineTerminal("dark")}
  }
`;

const PLUGIN_TERMINAL_DARK_DIFF = Object.entries(BASELINE_SKIN.terminal.dark)
  .filter(([name, value]) => BASELINE_SKIN.terminal.unset[name] !== value)
  .map(([name, value]) => `--${name}:${value}`)
  .join(";");

const PLUGIN_TERMINAL_SCOPES = `
html[data-resolved-terminal-theme="light"]{${compactTokenDeclarations(baselineTerminal("light"))}}
html[data-resolved-terminal-theme="dark"]{${PLUGIN_TERMINAL_DARK_DIFF}}`;

/** Core tokens, terminal theme tokens, body typography, focus ring and baseline field border shared by plugin frames. */
export const PLUGIN_FOUNDATION_STYLES = `${renderRootSkinScope(BASELINE_SKIN)}${PLUGIN_TERMINAL_SCOPES}${FOUNDATION_BASE_BODY}`;

/** AP3 visual layer: foundation. */
export const FOUNDATION_STYLES = `${renderSkinScope(BASELINE_SKIN, true)}${FOUNDATION_BASE_BODY}${categoryPickerStyles()}
  button, input, textarea, select { font-family: var(--font); }${TERMINAL_THEME_SCOPES}

  body[data-navigation-pending="true"] { cursor: progress; }
  .mw-navigation-loading { position: fixed; z-index: 1000; top: 8px; right: 12px; display: inline-flex; padding: 4px; border-radius: 50%; background: var(--paper); color: var(--muted); pointer-events: none; }
  body[data-navigation-pending="true"] a[aria-busy="true"] { color: var(--blue-dark); }
  .locale-switch { margin-right: 8px; border-color: var(--line); border-radius: 9px; background: var(--paper); }
  .locale-switch a { border-radius: 7px; font-size: 11px; font-weight: 400; }
  body[data-desktop-shell="true"] .locale-switch a { min-height: 24px; }
  body[data-desktop-shell="true"] .desktop-pane-header--navigator { min-height: 34px; padding-inline: 12px; }
  body[data-desktop-shell="true"] .desktop-pane-header--navigator strong { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); letter-spacing: .02em; }
  body[data-desktop-shell="true"] .document-pane { position: relative; }
  body[data-desktop-shell="true"] .tree-chrome {
    padding: 12px 12px 8px;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 8px;
  }
  body[data-desktop-shell="true"] .tree-tools { grid-column: 2; grid-row: 2; justify-content: flex-end; }
  body[data-desktop-shell="true"] .tree-scroll { padding: 8px 12px 16px; }
  body[data-desktop-shell="true"] .mw-object-status { min-height: 19px; padding: 0 4px; font-size: 12px; }
  body[data-desktop-shell="true"] .tree-relations { margin-bottom: 4px; }
  body[data-desktop-shell="true"] .tree-relations > summary { min-height: 21px; padding-block: 1px; }
  .workbench-header {
    min-width: 0;
    border-bottom: 1px solid var(--line);
    background: var(--paper);
    display: none;
    align-items: center;
  }
  .tree-chrome{
    border-color: var(--line);
    background: var(--rail);
  }
  .tree-chrome { padding: 8px 12px 8px; gap: 4px; }
  .tree-scroll { padding: 8px 12px 16px; }
  .tree-children { margin-left: 16px; padding-left: 8px; border-left-color: color-mix(in srgb, var(--line-strong) 68%, transparent); }
  .tree-row { min-height: 38px; }
  .tree-toggle, .tree-guide { flex-basis: 18px; width: 18px; color: var(--faint); }
  .tree-toggle { border-radius: 6px; }
  .tree-toggle:hover { color: var(--ink-soft); background: color-mix(in srgb, var(--paper) 72%, transparent); }
  .tree-node {
    min-height: 36px;
    padding: 4px 8px;
    border-radius: 8px;
    color: var(--ink);
  }
  .tree-node:hover { background: color-mix(in srgb, var(--paper) 66%, transparent); }
  .tree-node.is-selected {
    color: var(--ink);
    background: var(--nav-active);
    box-shadow: none;
  }
  .tree-node.is-selected .tree-copy small { color: var(--muted); }
  .tree-node.is-selected .mw-object-status { color: inherit; }
  .tree-copy { grid-template-columns: minmax(0, 1fr) auto; column-gap: 8px; align-items: baseline; }
  .tree-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); }
  .tree-copy > small {
    display: block;
    min-width: max-content;
    max-width: none;
    overflow: visible;
    text-overflow: clip;
    white-space: nowrap;
    color: var(--muted);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
  }
  .tree-progress {
    grid-column: 1 / -1;
    width: fit-content;
    margin-top: 4px;
    color: var(--muted);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .tree-progress > i { width: 34px; height: 2px; overflow: hidden; background: var(--line-strong); }
  .tree-progress > i > b { display: block; width: var(--tree-progress); height: 100%; background: var(--green); }
  .tree-progress.is-blocked { color: var(--red); }
  .tree-progress.is-blocked > i > b { background: var(--red); }
  .tree-relations { margin: 0 0 4px 16px; color: var(--muted); }
  .tree-relations > summary {
    width: fit-content;
    max-width: calc(100% - 6px);
    min-height: 22px;
    padding: 1px 8px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    list-style: none;
    cursor: pointer;
  }
  .tree-relations > summary::-webkit-details-marker { display: none; }
  .tree-relations > summary:hover { color: var(--ink-soft); background: color-mix(in srgb, var(--paper) 62%, transparent); }
  .tree-relations > summary svg { width: 12px; height: 12px; }
  .tree-relations > summary > svg:last-child { color: var(--faint); transition: transform 130ms var(--ease-quint); }
  .tree-relations[open] > summary > svg:last-child { transform: rotate(180deg); }
  .tree-relations > summary strong { font-size: 11px; font-weight: var(--weight-control, 500); }
  .tree-relations > summary em { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-style: normal; }
  .tree-relations.is-ready > summary em { color: var(--green); }
  .tree-relations.is-waiting > summary em { color: var(--amber); }
  .tree-relations.is-blocked > summary em { color: var(--red); }
  .tree-deps { margin: 4px 8px 8px 0; padding: 4px 0 4px 4px; border-left: 1px solid var(--line); }
  .mw-object-status {
    min-height: 19px;
    padding: 1px 4px;
    gap: 4px;
    border-radius: 999px;
    background: color-mix(in srgb, currentColor 8%, transparent);
    font-size: 11px;
    font-weight: 400;
  }

  /* Form fields and floating surfaces: one border, corner and ground. */
  input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not(.mw-slider):not(.mw-input):not(.mw-textarea):not(.mw-select):not(.global-search-query):not([data-mw-plain-input]),
  textarea:not(.mw-textarea),
  select:not(.mw-select) { border: 1px solid var(--line-strong); border-radius: 8px; background: var(--paper); color: var(--ink); box-shadow: none; }
  .dialog-shell,
  .runtime-plan-dialog { border: 0; border-radius: 10px; background: var(--paper); box-shadow: var(--shadow); }
`;


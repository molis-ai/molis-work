import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const COGNIA_UI_CONTRIBUTION_ID = "io.molis.work.cognia.ui.v1";
export const cogniaUiContribution: UiPageContribution = definePrimaryPageContribution(COGNIA_UI_CONTRIBUTION_ID, "Cognia");

export const COGNIA_STYLES = `
/* The list: one line to search or ask with, the drafts waiting for the person, then the library. */
body.immersive-workbench .plugin-stage-shell[data-expanded=false] > .plugin-stage-list.cognia-list { display: flex; flex-direction: column; padding-block: 16px 60px; > * { flex: none; } }
.cognia-find { --control-h: var(--compact-h, 28px); margin: 0 0 4px; }
.cognia-query { display: flex; align-items: start; gap: 8px; margin-bottom: 8px; }
.cognia-search {
  position: relative; flex: 1; min-width: 0;
  > svg { position: absolute; left: 8px; top: calc((var(--control-h) - 14px)/2); width: 14px; height: 14px; color: var(--muted); pointer-events: none; }
  > textarea.mw-input { display: block; width: 100%; --fit-max: 132px; padding: calc((var(--control-h) - 20px)/2) 8px calc((var(--control-h) - 20px)/2) 29px; font-size: 13px; line-height: 18px; }
}
.cognia-filters {
  display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px;
  .mw-select-picker { width: auto; min-width: 0; }
  .mw-select-picker__trigger, > .mw-btn { min-height: var(--control-h); border-color: transparent; background: transparent; box-shadow: none; &:hover, &[aria-expanded="true"] { background: var(--nav-hover); color: var(--ink); } }
  .mw-select-picker__trigger { width: auto; max-width: min(11rem, 100%); padding-left: 0; color: var(--muted); }
  > .mw-btn { width: var(--compact-h); color: var(--muted); }
  [data-cognia-count] { margin-left: auto; white-space: nowrap; }
}
[data-cognia-scope] { margin: 6px 0; }
.cognia-group {
  display: flex; gap: 8px; margin: 24px 0 4px; padding: 0 12px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted);
  > span { font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums; }
}
[data-cognia-drafts][hidden] ~ .cognia-rows { margin-top: 16px; }

/* A conclusion to look at again: what it is and which source changed, what can be done, and the change itself under them. */
.cognia-recheck {
  display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; padding: 8px 12px; border-radius: 8px;
  > .cognia-changes { grid-column: 2 / -1; }
}
.cognia-recheck-about {
  display: grid; min-width: 0;
  > :is(strong, .cognia-link) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); text-decoration-color: transparent; }
  > small { font-size: 12px; line-height: 18px; color: var(--muted); }
}
.cognia-recheck-does { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
.cognia-recheck-usage { margin: 0; padding: 4px 12px; color: var(--muted); font-size: 12px; line-height: 18px; }
.cognia-changes {
  max-height: 320px; margin: 4px 0 8px; padding: 12px 16px; overflow: auto; overscroll-behavior: contain; border-radius: 10px; background: var(--surface-soft); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere;
  h3 { margin: 0 0 8px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); }
  section { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 12px; > * { grid-column: 1 / -1; } }
  section + section { margin-top: 16px; }
  .cognia-change, .cognia-change > p { display: grid; grid-template-columns: subgrid; }
  p { margin: 0; > b { font-weight: 400; color: var(--muted); } }
  .cognia-change > p { grid-column: 1 / -1; }
  del { color: var(--muted); text-decoration: none; }
  ins { color: var(--ink); text-decoration: none; }
  mark { border-radius: 4px; background: var(--amber-soft); color: inherit; }
}
.cognia-change + .cognia-change { margin-top: 12px; }
[data-cognia-recheck-here] { margin-bottom: 24px; border-radius: 10px; background: var(--surface-soft); .cognia-changes { background: var(--paper); } }
[data-cognia-recheck-citing] { margin-top: 40px; .cognia-group, .cognia-recheck, .cognia-recheck-usage { padding-inline: 0; } }

/* A row: what it is (a check when pointed at), its name, where it came from, its domain and when. A search adds the sentence it found. */
body.immersive-workbench .plugin-stage-shell[data-expanded=false] .plugin-stage-list.cognia-list .cognia-row {
  &:not(.cognia-running) { display: grid; grid-template-columns: 16px auto 1fr auto; }
  &.cognia-running { display: flex; flex-wrap: wrap; }
  gap: 4px 10px; align-items: center; height: auto; min-height: 44px; padding: 14px 0; border-radius: 0; border-top: 1px solid var(--line);
  > .cognia-lead, > .mw-state-ring { grid-area: 1 / 1; }
  .cognia-name { grid-area: 1 / 2 / auto / 4; strong { font-size: 15px; line-height: 22px; font-weight: 600; } }
  > .cognia-origin, > .cognia-filed { display: block; grid-row: 3; font-size: 12px; max-width: 30cqi; color: var(--muted); }
  > .cognia-origin { grid-column: 2; }
  > .cognia-filed { grid-column: 3 / -1; }
  &[aria-selected="true"] { background: var(--nav-active); }
  > time { grid-area: 1 / 4; justify-self: end; font-size: 12px; white-space: nowrap; }
}
.cognia-lead {
  display: grid; place-items: center; width: 16px; height: 20px;
  > * { grid-area: 1 / 1; }
  /* The glyph never takes the press meant for the check in its place. */
  > svg { width: 15px; height: 15px; color: var(--muted); pointer-events: none; }
  > .mw-check { margin: 0; opacity: 0; }
  :is(.cognia-row:is(:hover, :focus-visible), [data-picking]) & { > svg { opacity: 0; } > .mw-check { opacity: 1; } }
}
@media (pointer: coarse) { .cognia-lead { > svg { opacity: 0; } > .mw-check { opacity: 1; } } }
.cognia-name {
  display: flex; align-items: baseline; gap: 8px; min-width: 0;
  > strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
  > small { flex: none; font-size: 11px; color: var(--muted); }
}
.cognia-hit { grid-area: 2 / 2 / auto / -1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; margin: 0; overflow: hidden; white-space: normal; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }
.cognia-row mark { background: var(--amber-soft); color: var(--ink); }
.cognia-row[data-fresh] { animation: cognia-land 1.6s var(--ease-quint) both; }
@keyframes cognia-land { 0%, 40% { background: var(--nav-active); } }
body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-running {
  cursor: default; &:hover { background: transparent; }
  > .mw-state-ring { margin-inline: 1px; }
  > .cognia-name { flex: 0 1 auto; max-width: 50%; &:has(+ .mw-btn) { flex: 1; max-width: none; } }
  > .mw-btn { margin-block: -4px; }
}
.cognia-ask-say { flex: 1; min-width: 0; font-size: 12px; line-height: 18px; color: var(--muted); }
.cognia-ask-why { flex-basis: 100%; margin: 0; padding-left: 28px; font-size: 12px; line-height: 18px; color: var(--red); overflow-wrap: anywhere; }
.cognia-ask-reply { flex: 0 0 calc(100% - 28px); min-width: 0; max-height: 12rem; margin: 4px 0 4px 28px; padding: 12px; overflow: auto; border-radius: 8px; background: var(--surface-soft); color: var(--ink); font: 12px/1.7 var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.cognia-more { align-self: center; margin-top: 12px; }
.cognia-loading { padding: 24px 12px; font-size: 13px; color: var(--muted); }
body.immersive-workbench .cognia-list > [data-cognia-empty] > .mw-empty { margin-inline: auto; padding-top: 12vh; }
.cognia-nothing {
  padding: 48px 12px; text-align: center; color: var(--muted);
  > strong { font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
  > p { margin: 8px auto 0; max-width: 34em; font-size: 13px; line-height: 1.7; }
  > .mw-btn { margin-top: 16px; }
}
.cognia-list > .mw-selection-bar { margin: 16px 0 0; }
.mw-selection-bar__count small { margin-left: 12px; font-size: 12px; font-weight: 400; color: var(--muted); }
.cognia-synthesis {
  position: absolute; right: 0; bottom: calc(100% + 8px); z-index: 30; width: min(340px, 100%); padding: 16px; background: var(--popover, var(--paper)); white-space: normal;
  animation: craft-rise-from-bar var(--dur-move) var(--ease-quint) both;
  .plugin-stage-detail-bar > & { top: calc(100% + 4px); bottom: auto; right: 16px; max-width: calc(100% - 32px); }
  > label { display: block; margin-bottom: 8px; font-size: 13px; }
  > textarea { width: 100%; }
  > p { margin: 0; font-size: 13px; line-height: 1.7; }
  > div { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  small { flex: 1; font-size: 12px; line-height: 18px; color: var(--muted); }
}

/* A material on its sheet. The text keeps the list's and the input's edges; what it cites and mentions stands beside it, or under it where there is no room. */

.plugin-stage-shell[data-expanded="true"] .cognia-workspace { flex-direction: row; }
.cognia-pane {
  container: reader / inline-size; position: relative; display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0;
  --control-h: var(--compact-h, 28px); --col: min(700px, 100% - 92px);
}
/* The frame supplies the window axis. Keep room for the index and, when docked, the references. */
.cognia-pane :is(.cognia-reading, .plugin-stage-detail-bar) {
  --cognia-start: clamp(46px, var(--mw-page-center, 50%) - var(--col) / 2, 100% - var(--col) - var(--cognia-end, 46px));
}
.cognia-pane .plugin-stage-detail-bar {
  position: relative; z-index: 20; width: var(--col); margin: 0 auto 0 var(--cognia-start); padding: 0; min-height: 56px; gap: 6px;
  > .cognia-steps, > .plugin-stage-back:has(+ .cognia-steps[hidden]) { margin-inline-end: auto; }
  > .cognia-sources { margin-left: 0; }
  .mw-btn { font-size: 13px; padding: 0 9px; min-height: var(--control-h); gap: 5px; white-space: nowrap; }
  .mw-btn--icon-only { width: var(--control-h); padding: 0; }
  .mw-btn svg { width: 15px; height: 15px; }
  .mw-btn--ghost { color: var(--muted); }
  .mw-btn--ghost:not(.cognia-organize, :hover) { border-color: transparent; box-shadow: none; background: none; }
  .cognia-organize { color: var(--ink); border-color: var(--line); }
  .plugin-stage-more > summary { min-height: var(--control-h); }
  .plugin-stage-more-actions > .mw-btn { min-height: max(34px, var(--control-h)); text-align: left; white-space: normal; overflow-wrap: anywhere; }
  .plugin-stage-back { display: flex; gap: 2px; font-size: 13px; font-family: inherit; width: auto; height: var(--control-h); margin-left: 0; padding-inline: 4px; }
  .cognia-sources[aria-expanded=true] { color: var(--accent-strong); font-weight: 600; }
  .cognia-sources small { font-size: 12px; }
}
.cognia-steps {
  display: flex; align-items: center; font-variant-numeric: tabular-nums;
  &::before { content: ""; height: 14px; margin-right: 6px; border-left: 1px solid var(--line); }
  .plugin-stage-more > summary.mw-btn { padding-inline: 4px; }
  .plugin-stage-more-actions { right: auto; left: -45px; width: min(280px, 62cqi); }
  [aria-current=true] { font-weight: 600; color: var(--accent-strong); }
}
.cognia-bar-set { display: contents; &[hidden] { display: none; } }
.cognia-pane .cognia-condensed { display: none; }
.cognia-reading { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: grid;
  grid-template-columns: var(--cognia-start) var(--col) minmax(0, 1fr); align-content: start; padding-block: 14px 80px; overflow-wrap: anywhere; }
.cognia-page { grid-column: 2; min-width: 0; }
.cognia-pane .cognia-reading .cognia-title[data-cognia-heading]:focus { outline: none; }
.cognia-reading :is(h2,h3,h4,h5,h6)[tabindex="-1"]:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; border-radius: 3px; }
.cognia-title { margin: 0 0 7px; font-size: 28px; line-height: 1.42; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
.cognia-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; min-height: 28px; margin: 0 0 22px; font-size: 13px; color: var(--muted);
  > span, summary { display: inline-flex; align-items: center; gap: 5px; }
  svg { width: 15px; height: 15px; }
}
.cognia-meta .cognia-version > summary { min-height: var(--control-h); }
.cognia-version .plugin-stage-more-actions { right: auto; left: 0; }
.cognia-body {
  font-size: 17px; line-height: 1.8; color: var(--ink);
  > * { margin: 0 0 16px; }
  p { white-space: pre-wrap; text-wrap: pretty; br { display: none; } }
  :is(li, blockquote) > p { margin: 0 0 8px; &:last-child { margin-bottom: 0; } }
  table { display: block; overflow: auto; border-collapse: collapse; font-size: 15px; font-variant-numeric: tabular-nums; }
  :is(th, td) { padding: 7px 14px 7px 0; overflow-wrap: normal; text-align: start; vertical-align: top; }
  :is(th, td):last-child { width: 100%; padding-right: 0; }
  td:has(.cognia-cite) { text-wrap: balance; }
  tr + tr, tbody tr:first-child { border-top: 1px solid var(--line); }
  th { color: var(--muted); font-size: 13px; font-weight: 500; }
  :is(h3, h4, h5, h6) { margin: 32px 0 8px; font-size: 17px; line-height: 1.5; font-weight: var(--weight-title, 600); }
  h3 { font-size: 20px; }
  :is(h5, h6) { margin-top: 24px; font-size: 15px; }
  > :first-child { margin-top: 0; }
  :is(ul, ol) { padding-left: 1.4em; }
  li { margin: 4px 0; padding-left: 4px; &::marker { color: var(--muted); } }
  blockquote { padding: 12px 16px; border-radius: 10px; background: var(--surface-soft); color: var(--ink-soft); }
  pre { padding: 16px; border-radius: 10px; background: var(--surface-soft); white-space: pre-wrap; font: 13px/1.8 var(--font-mono, ui-monospace, monospace); color: var(--ink-soft); }
}
.cognia-link { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px; &:hover { color: var(--accent-strong); text-decoration-color: currentColor; } }
.cognia-lost { color: var(--muted); border-bottom: 1px dotted var(--line-strong); }
.cognia-cite, .cognia-beside > b {
  padding: 0 3px; border: 0; color: var(--accent-strong); background: none; font-weight: 600;
  &::before { content: "["; } &::after { content: "]"; }
}
.cognia-cite { font: 600 12px/18px var(--font-body, sans-serif); vertical-align: 3px; cursor: pointer; &:focus-visible { outline: var(--focus-stroke); } }
.cognia-cite:is(:hover,[data-lit],[aria-pressed=true]), [data-lit] > b { background: var(--amber-soft); border-radius: 4px; }
#cognia-proof {
  z-index: 22; display: flex; flex-direction: column; width: clamp(286px,32%,332px); min-height: 0; padding-inline: 18px; border-left: 1px solid var(--line); background: var(--paper); overflow-wrap: anywhere;
  > header { display: flex; align-items: center; justify-content: space-between; min-height: 55px; font-weight: 600; font-size: 15px; }
  > div { overflow: auto; overscroll-behavior: contain; min-height: 0; }
  section { border-top: 1px solid var(--line); }
  [data-cognia-action=cite] { display: flex; align-items: baseline; gap: 8px; border: 0; padding: 14px 0; width: 100%; background: none; text-align: left; cursor: pointer; color: var(--ink); font: inherit; font-size: 15px; }
  [aria-expanded=true] { font-weight: 600; }
  b, .cognia-link { color: var(--accent-strong); font-size: 13px; }
  svg { flex: none; margin-left: auto; width: 15px; height: 15px; }
  small { font-size: 12px; color: var(--muted); }
  blockquote { margin: 10px 0; max-height: 14em; overflow: auto; font-size: 15px; line-height: 1.8; white-space: pre-wrap; }
  .cognia-link { display: inline-flex; gap: 6px; align-items: center; padding: 6px 0; margin-bottom: 10px; text-decoration: none; }
}
@container plugin-stage (max-width: 739px) {
  .plugin-stage-shell[data-expanded="true"] .cognia-workspace { flex-direction: column; }
  #cognia-proof { width: auto; height: 50%; border: 0; border-top: 1px solid var(--line); box-shadow: var(--lift-2); }
}
.cognia-aside { grid-column: 2; display: grid; border-top: 1px solid var(--line); padding-top: 16px; align-content: start; gap: 24px; margin-top: 40px; h2 { margin: 0 0 4px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); } }
.cognia-beside {
  display: flex; align-items: flex-start; gap: 8px; padding: 6px 0; font-size: 13px; line-height: 20px;
  &:is(button) { width: calc(100% + 16px); margin-inline: -8px; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; &:is(:hover, [data-lit]) { background: var(--nav-hover); } &:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; } }
  > b { flex: none; margin-top: 1px; }
  > span { min-width: 0; flex: 1; display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  small { display: block; font-size: 12px; line-height: 18px; color: var(--muted); }
  .cognia-link { text-decoration-color: transparent; }
}
@container reader (min-width: 1160px) {
  /* At the docking threshold the links have (1160px - 700px) / 2 beside the article. */
  .cognia-pane:has(> .cognia-reading:not([hidden]) > .cognia-aside .cognia-link) :is(.cognia-reading, .plugin-stage-detail-bar) { --cognia-end: 230px; }
  .cognia-reading { container-type: size; }
  .cognia-aside:has(.cognia-link) { grid-area: 1 / 3; align-self: start; position: sticky; top: 0; max-width: 248px; max-height: max(44px, 100cqh - 68px); margin: 68px 0 0 40px; padding: 0 16px 0 8px; overflow: auto; }
  .mw-heading-index:not([hidden]) + .cognia-reading .cognia-aside { padding-right: 52px; }
}
.cognia-note {
  display: flex; align-items: center; gap: 8px; margin: 0 0 24px; padding: 8px 8px 8px 16px; border-radius: 10px; background: var(--surface-soft); font-size: 13px; line-height: 20px; color: var(--ink-soft);
  > svg { flex: none; width: 14px; height: 14px; }
  > span { flex: 1; }
  &[data-wait] { padding: 12px 16px; background: var(--amber-soft); color: var(--ink); > svg { color: var(--amber); } }
}
.cognia-file {
  display: flex; flex-wrap: wrap; align-items: center; gap: 16px; padding: 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft);
  > span { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: var(--paper); box-shadow: var(--lift-1); color: var(--ink-soft); > svg { width: 16px; height: 16px; } }
  > div { flex: 1 1 12rem; min-width: 0; display: grid; }
  strong { font-size: 13px; font-weight: var(--weight-control, 500); }
  small { font-size: 12px; line-height: 18px; color: var(--muted); }
}
.cognia-low { margin: 0 0 12px; font-size: 13px; line-height: 1.7; color: var(--muted); }

/* Written straight onto the sheet: the caret says where, no box is drawn round the words. */
.cognia-modes { display: flex; flex-wrap: wrap; gap: 0 16px; padding-bottom: 6px; border-bottom: 1px solid var(--line); margin-bottom: 10px;
  button { border: 0; padding: 0; background: none; color: var(--muted); font: inherit; font-size: 13px; min-height: var(--control-h); cursor: pointer; }
  [aria-pressed=true] { color: var(--accent-strong); font-weight: 600; }
}
.cognia-editor {
  textarea.mw-textarea { display: block; width: calc(100% + 24px); margin-inline: -12px; padding: 8px 12px; --fit-max: none; max-height: none; overflow: hidden; &:is(*, :focus, :focus-visible, :hover) { border-color: transparent; background: transparent; box-shadow: none; } }
  textarea.cognia-title { min-height: 0; margin-top: -9px; margin-bottom: 0; }
  textarea.cognia-text { min-height: 320px; font-size: 15px; line-height: 1.85; }
  .cognia-meta { margin-block: 4px 12px; > label { display: flex; align-items: center; gap: 4px; } }
  .mw-select-picker, .mw-select-picker__trigger { width: auto; }
  .mw-select-picker__trigger { min-height: 28px; padding-block: 2px; }
}

dialog.cognia-dialog { &:focus { outline: 0; } &.is-wide { width: min(640px, calc(100vw - 32px)); } .mw-form__header p { overflow-wrap: anywhere; white-space: pre-wrap; } }
.cognia-dialog-error { margin: 0; padding: 0 24px; font-size: 13px; line-height: 20px; color: var(--red); overflow-wrap: anywhere; }
.cognia-drop {
  display: grid; justify-items: center; gap: 4px; padding: 32px 16px 28px; border-radius: var(--r-card, 12px); background: var(--surface-soft); text-align: center;
  > svg { width: 24px; height: 24px; margin-bottom: 8px; color: var(--muted); }
  > strong { font-size: 15px; font-weight: var(--weight-control, 500); color: var(--ink); }
  > .mw-btn { margin: 12px 0; }
  > small { font-size: 12px; color: var(--muted); }
}
.cognia-into { max-width: 220px; }
.cognia-dialog .mw-collapsible p { margin: 0 0 8px; font-size: 12px; line-height: 1.7; color: var(--muted); }
.cognia-busy { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 160px; margin: 0; font-size: 13px; color: var(--ink-soft); }
.cognia-same { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 8px 8px 8px 16px; border-radius: 10px; background: var(--surface-soft); font-size: 13px; color: var(--ink-soft); }
.cognia-counts {
  display: flex; flex-wrap: wrap; gap: 4px; margin-inline: -8px;
  > button { display: flex; gap: 6px; padding: 4px 10px; font: inherit; font-size: 12px; line-height: 20px; cursor: pointer; }
  span { color: var(--muted); font-variant-numeric: tabular-nums; }
}
.cognia-files {
  max-height: 320px; margin: 0; padding: 0; overflow: auto; list-style: none; font-size: 13px;
  > li { display: flex; gap: 16px; padding: 7px 0; line-height: 20px; & + li { border-top: 1px solid var(--line); } }
  span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }
  em { flex: none; font-style: normal; font-size: 12px; color: var(--muted); }
  > [data-status="new"] em { color: var(--ink); }
  > :is([data-status="skipped"], [data-status="unchanged"]) span { color: var(--muted); }
}
.cognia-manage { min-width: 0; & + & { margin-top: 16px; } h3 { margin: 0 0 4px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); } }
.cognia-manage-row {
  position: relative; display: flex; align-items: center; gap: 8px; min-height: 40px;
  > .mw-input { flex: 1; min-width: 0; margin-left: -12px; padding-block: 6px; &:not(:focus, :hover) { border-color: transparent; background: transparent; box-shadow: none; } }
  > small { flex: 0 1 auto; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
  > .mw-btn { border-color: transparent; background: transparent; box-shadow: none; color: var(--muted); &:hover { color: var(--red); background: color-mix(in srgb, var(--red) 8%, transparent); } }
  &[data-new] { > svg { position: absolute; left: 0; width: 14px; height: 14px; color: var(--muted); } > .mw-input { padding-left: 34px; } }
}
.cognia-notice { position: absolute; inset: auto 16px 12px; z-index: 5; width: fit-content; max-width: min(680px, calc(100% - 32px)); margin: 0 auto; padding: 8px 16px; border-radius: 10px; background: var(--popover, var(--paper)); box-shadow: var(--lift-2); font-size: 13px; line-height: 20px; color: var(--red); overflow-wrap: anywhere; }
/* A folder held over the page: the whole page takes it. */
.plugin-stage-shell[data-dropping]::after { content: ""; position: absolute; inset: 8px; z-index: 40; border-radius: 14px; background: color-mix(in srgb, var(--accent) 8%, transparent); box-shadow: inset 0 0 0 2px var(--accent); pointer-events: none; }
.cognia-folder { position: absolute; inset: 0; z-index: 50; width: 100%; height: 100%; opacity: 0; }
.plugin-stage-shell[data-dropping] .cognia-drop { background: var(--accent-soft); }

@container reader (max-width: 640px) {
  .cognia-pane :is(.cognia-reading, .plugin-stage-detail-bar) { --col: calc(100% - 36px); --cognia-start: 18px; }
  .cognia-title { font-size: 24px; }
  .cognia-pane .cognia-organize { display: none; }
  .cognia-pane .cognia-condensed { display: flex; }
  .cognia-pane .plugin-stage-detail-bar { min-height: 50px; gap: 3px; }
  .cognia-pane .mw-heading-index[data-compact] { padding-inline: 10px; }
  .cognia-pane .mw-heading-index[data-compact] .mw-reading-index__toggle { min-height: var(--control-h); font-size: 13px; color: var(--muted); }
}
@container reader (max-width: 485px) {
  .cognia-pane .plugin-stage-back span, .cognia-sources :is(svg,small), .cognia-steps::before { display: none; }
  .cognia-pane .plugin-stage-back { min-width: var(--control-h); }
  .cognia-pane .plugin-stage-detail-bar .mw-btn { padding-inline: 5px; }
  .cognia-pane .plugin-stage-detail-bar .mw-btn--icon-only { padding: 0; }
  .cognia-meta { gap: 3px 12px; margin-bottom: 16px; }
}
@container reader (max-width: 370px) {
  .cognia-steps > button, .cognia-pane [data-cognia-action=edit-material] svg { display: none; }
}
@media (pointer: coarse) {
  .cognia-pane, .cognia-find { --control-h: 44px; }
  @container reader (max-width: 540px) { .cognia-steps > button { display: none; } }
}
/* A finger needs room: the number keeps its size in the line, only its hit area grows. */
@media (pointer: coarse) {
  .cognia-counts > button, button.cognia-beside { min-height: 44px; align-items: center; }
  .cognia-cite { min-width: 44px; height: 44px; margin: -13px; border: 13px solid transparent; background-clip: padding-box; border-radius: 19px; vertical-align: middle; }
}
/* Narrow: a row takes two lines, and the filters go under the search box. */
@container plugin-stage (max-width: 639px) {
  [data-cognia-count] { display: none; }
  .cognia-filters { .mw-select-picker__trigger.mw-select { font-size: 13px; } > .mw-btn { margin-left: auto; } }
  .cognia-recheck { grid-template-columns: 16px minmax(0, 1fr); > .cognia-recheck-does { grid-column: 2; justify-content: flex-start; } }
  .cognia-list .cognia-row > time { display: none; }
  body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-running > .cognia-name { flex: 1 1 60%; max-width: none; }
  .cognia-ask-say { flex: 1 1 40%; padding-left: 28px; }
  .cognia-list > .mw-selection-bar .mw-btn > svg:not(:only-child) { display: none; }
  .mw-selection-bar__count { white-space: normal; small { display: block; margin: 0; } }
  .cognia-editor .mw-select-picker__trigger.mw-select { font-size: 13px; }
  .cognia-workspace:has([data-cognia-bar="editor"]:not([hidden])) [data-placement-slot] { display: none; }
  .cognia-files > li { display: grid; gap: 0; }
}
`;

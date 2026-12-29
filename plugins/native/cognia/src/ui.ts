import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const COGNIA_UI_CONTRIBUTION_ID = "io.molis.work.cognia.ui.v1";
export const cogniaUiContribution: UiPageContribution = definePrimaryPageContribution(COGNIA_UI_CONTRIBUTION_ID, "Cognia");

export const COGNIA_STYLES = `
/* The list: one line to search or ask with, the drafts waiting for the person, then the library. */
.cognia-list { display: flex; flex-direction: column; > * { flex: none; } }
.cognia-find { display: flex; align-items: flex-start; gap: 8px; }
.cognia-search {
  position: relative; flex: 1; min-width: 0;
  > svg { position: absolute; left: 12px; top: 11px; width: 14px; height: 14px; color: var(--muted); pointer-events: none; }
  > textarea { display: block; width: 100%; min-height: 36px; --fit-max: 132px; padding: 8px 12px 8px 34px; line-height: 18px; }
}
.cognia-filters {
  display: flex; flex: none; align-items: center; gap: 4px;
  .mw-select-picker { width: auto; }
  .mw-select-picker__trigger, > .mw-btn { min-height: var(--compact-h); border-color: transparent; background-color: transparent; box-shadow: none; &:hover, &[aria-expanded="true"] { background-color: var(--nav-hover); color: var(--ink); } }
  .mw-select-picker__trigger { width: auto; max-width: 11rem; padding-left: 10px; color: var(--ink-soft); }
  > .mw-btn { width: var(--compact-h); color: var(--muted); }
}
.cognia-ask {
  display: flex; align-items: center; gap: 12px; width: 100%; min-height: 56px; margin-top: 8px; padding: 8px 12px;
  border: 0; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2); color: var(--ink); font: inherit; text-align: left; cursor: pointer;
  animation: craft-drop var(--dur-move) var(--ease-quint) both;
  &:hover { background: color-mix(in srgb, var(--ink) 2%, var(--paper)); }
  &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  > svg { flex: none; width: 16px; height: 16px; color: var(--ink-soft); }
  > span { display: grid; flex: 1; min-width: 0; }
  strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
  small { font-size: 12px; line-height: 18px; color: var(--muted); }
  > :is(kbd, em) { flex: none; }
  > em { font-size: 12px; font-style: normal; color: var(--accent-strong); }
}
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
body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-row {
  display: grid; grid: auto / 16px minmax(0, 1fr) minmax(0, 9.5rem) minmax(0, 6rem) 4.5rem; gap: 2px 12px; align-items: center; height: auto; min-height: 44px; padding: 8px 12px; border-radius: 8px;
  &[aria-selected="true"] { background: var(--nav-active); }
  > time { justify-self: end; font-size: 12px; white-space: nowrap; }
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
.cognia-hit { grid-column: 2 / -1; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 18px; color: var(--muted); }
.cognia-row mark { background: none; color: var(--ink); font-weight: 600; }
.cognia-row[data-fresh] { animation: cognia-land 1.6s var(--ease-quint) both; }
@keyframes cognia-land { 0%, 40% { background: var(--nav-active); } }
body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-running {
  display: flex; flex-wrap: wrap; cursor: default; &:hover { background: transparent; }
  > .mw-state-ring { margin-inline: 1px; }
  > .cognia-name { flex: 0 1 auto; max-width: 50%; &:has(+ .mw-btn) { flex: 1; max-width: none; } }
  > .mw-btn { margin-block: -4px; }
}
.cognia-ask-say { flex: 1; min-width: 0; font-size: 12px; line-height: 18px; color: var(--muted); }
.cognia-ask-why { flex-basis: 100%; margin: 0; padding-left: 28px; font-size: 12px; line-height: 18px; color: var(--red); overflow-wrap: anywhere; }
.cognia-ask-reply { flex-basis: 100%; max-height: 12rem; margin: 4px 0 4px 28px; padding: 12px; overflow: auto; border-radius: 8px; background: var(--surface-soft); color: var(--ink); font: 12px/1.7 var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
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
.cognia-workspace > .plugin-stage-detail-bar { position: relative; }
.cognia-bar-set { display: contents; &[hidden] { display: none; } }
.cognia-reading { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: grid; --aside: 24px;
  grid-template-columns: clamp(24px, var(--mw-page-center, 50%) - 340px, 100% - 680px - var(--aside)) minmax(0, 680px) minmax(var(--aside), 1fr); align-content: start; padding-block: 32px 72px; overflow-wrap: anywhere; }
.cognia-page { grid-column: 2; min-width: 0; }
.cognia-workspace > .mw-heading-index:not([hidden],[data-compact]) + .cognia-reading {
  --aside: 52px;
}
.cognia-reading :is(h2,h3,h4,h5,h6)[tabindex="-1"]:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; border-radius: 3px; }
.cognia-title { margin: 0 0 8px; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
.cognia-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; margin: 0 0 28px; font-size: 12px; line-height: 22px; color: var(--muted);
  > span + span::before { content: "·" / ""; margin-right: 6px; color: var(--faint); }
}
.cognia-body {
  font-size: 15px; line-height: 1.85; color: var(--ink);
  > * { margin: 0 0 16px; }
  p { white-space: pre-wrap; br { display: none; } }
  :is(li, blockquote) > p { margin: 0 0 8px; &:last-child { margin-bottom: 0; } }
  table { display: block; overflow: auto; border-collapse: collapse; font-size: 14px; }
  :is(th, td) { padding: 6px 12px; border: 1px solid var(--line); text-align: start; }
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
.cognia-cite, .cognia-beside > b { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 6px; background: var(--nav-active); color: var(--ink-soft); font-size: 11px; line-height: 1; font-weight: 400; font-variant-numeric: tabular-nums; }
.cognia-cite { margin: 0 1px 0 4px; border: 0; font-family: inherit; vertical-align: 2px; cursor: pointer; &:focus-visible { outline: var(--focus-stroke); } }
.cognia-cite:hover, [data-lit]:is(.cognia-cite), [data-lit] > b { background: var(--accent); color: var(--on-accent); }
.cognia-aside { grid-column: 2; display: grid; align-content: start; gap: 24px; margin-top: 40px; h2 { margin: 0 0 4px; font-size: 12px; line-height: 20px; font-weight: var(--weight-control, 500); color: var(--muted); } }
.cognia-beside {
  display: flex; align-items: flex-start; gap: 8px; padding: 6px 0; font-size: 13px; line-height: 20px;
  &:is(button) { width: calc(100% + 16px); margin-inline: -8px; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; &:is(:hover, [data-lit]) { background: var(--nav-hover); } &:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; } }
  > b { flex: none; margin-top: 1px; }
  > span { min-width: 0; }
  small { display: block; font-size: 12px; line-height: 18px; color: var(--muted); }
  .cognia-link { text-decoration-color: transparent; }
}
@container plugin-stage (min-width: 1160px) {
  .cognia-reading { container-type: size; }
  .cognia-workspace .cognia-reading:has(.cognia-aside:not([hidden])) { --aside: 240px; }
  .cognia-aside { grid-area: 1 / 3; align-self: start; position: sticky; top: 0; max-width: 248px; max-height: max(44px, 100cqh - 68px); margin: 68px 0 0 40px; padding: 0 16px 0 8px; overflow: auto; }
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
  > button { display: flex; gap: 6px; padding: 4px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; line-height: 20px; cursor: pointer; &:hover { background: var(--nav-hover); } &[aria-pressed="true"] { background: var(--nav-active); color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); } }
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

/* A finger needs room: the number keeps its size in the line, only its hit area grows. */
@media (pointer: coarse) {
  .cognia-counts > button, button.cognia-beside { min-height: 44px; align-items: center; }
  .cognia-cite { min-width: 44px; height: 44px; margin: -13px; border: 13px solid transparent; background-clip: padding-box; border-radius: 19px; vertical-align: middle; }
}
/* Narrow: a row takes two lines, and the filters go under the search box. */
@container plugin-stage (max-width: 639px) {
  .cognia-find { flex-wrap: wrap; }
  .cognia-search { flex-basis: 100%; > textarea { min-height: 44px; padding-block: 11px; line-height: 20px; } > svg { top: 14px; } }
  .cognia-filters { width: 100%; .mw-select-picker__trigger.mw-select { font-size: 13px; } > .mw-btn { margin-left: auto; } }
  .cognia-ask > kbd { display: none; }
  .cognia-recheck { grid-template-columns: 16px minmax(0, 1fr); > .cognia-recheck-does { grid-column: 2; justify-content: flex-start; } }
  body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-row {
    grid-template-columns: 16px minmax(0, 1fr) auto;
    > time { display: block; grid-area: 1 / 3; }
    > .cognia-origin { display: block; grid-area: 2 / 2 / auto / -1; }
    > .cognia-filed { display: none; }
  }
  body.immersive-workbench .plugin-stage-shell .cognia-list .cognia-running > .cognia-name { flex: 1 1 60%; max-width: none; }
  .cognia-ask-say { flex: 1 1 40%; padding-left: 28px; }
  .cognia-list > .mw-selection-bar .mw-btn > svg:not(:only-child) { display: none; }
  .mw-selection-bar__count { white-space: normal; small { display: block; margin: 0; } }
  .cognia-reading { grid-template-columns: 16px minmax(0, 1fr) 16px; padding-top: 16px; }
  .cognia-editor .mw-select-picker__trigger.mw-select { font-size: 13px; }
  .cognia-workspace:has([data-cognia-bar="editor"]:not([hidden])) [data-placement-slot] { display: none; }
  .cognia-files > li { display: grid; gap: 0; }
}
`;

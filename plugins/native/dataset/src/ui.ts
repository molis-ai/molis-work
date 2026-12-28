import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const DATASET_UI_CONTRIBUTION_ID = "io.molis.work.native.dataset.ui.v1";

export const datasetUiContribution: UiPageContribution = definePrimaryPageContribution(DATASET_UI_CONTRIBUTION_ID, "Dataset");

export const DATASET_STYLES = `
  [data-dataset=workbench] { --plugin-tint: var(--ink-soft); }
  .creative-artifact-row { display: flex; align-items: center; min-width: 0; }
  body.immersive-workbench .creative-artifact-row > .mw-stage-entry { flex: 1 1 auto; min-width: 0; width: auto; }
  /* The facts of a row stand under each other from table to table: what it is about, its size, when, the fixed version. */
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench [data-dataset-rows] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 7rem 4.5rem; }
    body.immersive-workbench [data-dataset-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 7rem 4.5rem 7rem; }
  }
  [data-dataset-rows]:not([data-has-fixed]) .mw-entry-status[aria-hidden] { display: none; }
  [data-dataset-rows] .mw-stage-entry .mw-entry-status { justify-self: start; }
  .dataset-placement-line { margin: 2px 0 10px; }
  [data-dataset-empty]:not([hidden]) ~ .dataset-placement-line { display: none; }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }

  [data-dataset-stage-workspace] > .plugin-stage-detail-bar {
    position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap;
    /* A failed save can take another line below the title and location, clear of the fixed-version button. */
    > .plugin-stage-about:has([data-mw-state="failed"]) { flex-wrap: wrap; }
  }
  .plugin-stage-detail-bar [data-dataset-editor-status] {
    flex: none;
    &[data-mw-state="failed"] { order: 1; max-width: 100%; flex-wrap: wrap; white-space: normal; line-height: 1.5; }
    .mw-btn--link {
      min-height: var(--control-h); margin-inline-start: 6px;
      @media (pointer: coarse) { min-width: 44px; min-height: 44px; }
    }
  }
  .dataset-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); &.is-error { color: var(--red); } }
  .dataset-status-note { flex: none; max-block-size: 40vh; margin-block: 4px 8px; margin-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2)); overflow: auto; }
  .dataset-ai-reply { display: block; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }

  /* One axis for the title, the table and what is done with it. The scroller keeps the full width. */
  .dataset-workspace {
    display: flex; flex-direction: column; gap: 16px; flex: 1; min-height: 0; overflow: auto;
    padding-block: 24px 48px; padding-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2)); container: dataset-sheet / size;
    > * { flex-shrink: 0; min-width: 0; }
  }
  /* Written straight onto the page: a field shows its ground under the pointer and its edge while it is being written in. */
  .dataset-identity { display: grid; gap: 4px; }
  :is(.dataset-identity, .dataset-table-wrap) :is(.mw-input, .mw-select, .mw-select-picker__trigger) {
    border-color: transparent; background-color: transparent; box-shadow: none;
    &:hover:not(:disabled, :focus) { background-color: var(--nav-hover); }
    &:focus-visible { border-color: var(--control-input); background-color: var(--paper); }
  }
  .dataset-identity > * { box-sizing: border-box; inline-size: calc(100% + 16px); max-height: none; margin-inline: -8px; padding-inline: 8px; overflow: hidden; }
  .dataset-identity .dataset-title { height: auto; min-height: 40px; padding-block: 4px; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
  .dataset-identity .dataset-description { height: auto; min-height: 32px; padding-block: 5px; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }
  @media (pointer: coarse) { .dataset-identity > .mw-input { min-height: 44px; } }
  .dataset-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .dataset-toolbar :is(.mw-btn, .mw-select, .mw-select-picker) { width: auto; flex: none; }
  .dataset-filter { flex: 0 1 16rem; min-width: 8rem; }
  .dataset-append { margin-inline-start: auto; }
  @container dataset-sheet (max-width: 480px) { .dataset-filter { order: 1; flex: 1 1 100%; } }

  /* The table is its own scroller, both ways: its head and its sums stay, and the seam under the head comes in as the rows go by. */
  .dataset-table-wrap {
    box-sizing: border-box; max-block-size: max(18rem, calc(100cqh - 260px)); overflow: auto; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper);
    scroll-timeline: --dataset-rows block; scroll-padding-block: 48px;
    &:has(> .dataset-starter:not([hidden])) { max-block-size: none; border: 0; }
  }
  .dataset-table-empty { margin: 0; padding: 16px; font-size: 13px; color: var(--muted); }
  .dataset-rows-empty { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 16px; font-size: 13px; color: var(--muted); > p { margin: 0; } > .mw-btn { width: auto; } }
  :is(.dataset-rows-empty, .dataset-pager, .dataset-groups)[hidden] { display: none; }
  .dataset-table-wrap .mw-table {
    width: 100%; border-collapse: separate; border-spacing: 0; font-variant-numeric: tabular-nums;
    :is(th, td) { box-sizing: border-box; padding: 4px 6px; vertical-align: top; border-inline-end: 1px solid var(--hairline, var(--line)); }
    /* What a column holds sets its room: words take what is left, a date keeps its format, numbers line up on the right. */
    [data-kind="text"] { min-width: 144px; }
    [data-kind="text"]:first-child { min-width: 184px; width: 40%; }
    [data-kind="date"] { width: 148px; min-width: 148px; }
    [data-kind="number"] { width: 104px; min-width: 104px; text-align: end; }
    [data-kind="number"] .mw-input { text-align: end; }
    :is(th, td):last-child { width: 44px; min-width: 44px; border-inline-end: 0; }
    thead th { position: sticky; top: 0; z-index: 2; background: var(--paper); box-shadow: inset 0 -1px 0 var(--line); }
    tbody tr:first-child td { box-shadow: none; }
    tbody tr:is(:hover, :focus-within) td { background: var(--nav-hover); }
    tfoot td { position: sticky; bottom: 0; z-index: 1; padding: 8px 14px; background: var(--paper); box-shadow: inset 0 1px 0 var(--line); font-size: 13px; color: var(--ink-soft); }
    tfoot td[data-kind="number"] { color: var(--ink); font-weight: var(--weight-control, 500); }
  }
  .dataset-table-wrap .dataset-groups {
    :is(th, td) { padding: 9px 14px; font-size: 13px; overflow-wrap: anywhere; }
    :is(th, td):first-child { width: auto; min-width: 144px; text-align: start; }
    :is(th, td):last-child { width: 104px; min-width: 104px; }
    th { font-weight: var(--weight-control, 500); color: var(--ink); }
  }
  @keyframes dataset-seam { to { box-shadow: inset 0 -1px 0 var(--line), 0 8px 12px -10px color-mix(in srgb, var(--ink) 36%, transparent); } }
  @supports (animation-timeline: scroll()) {
    .dataset-table-wrap .mw-table thead th { animation: dataset-seam linear both; animation-timeline: --dataset-rows; animation-range: 0 24px; }
  }
  /* A cell is as tall as what it says, up to four lines; never half a line. */
  .dataset-table-wrap textarea.mw-input {
    display: block; inline-size: 100%; height: auto; --cell-pad: calc((var(--control-h, 32px) - 22px) / 2); min-height: var(--control-h, 32px); max-height: calc(82px + 2 * var(--cell-pad)); padding: var(--cell-pad) 8px; line-height: 20px;
  }
  .dataset-table-wrap input.mw-input { inline-size: 100%; min-width: 0; padding-inline: 8px; }
  .dataset-table-wrap input.mw-input::placeholder { color: var(--muted); }
  .dataset-table-wrap .mw-input[type="number"] { appearance: textfield; &::-webkit-outer-spin-button, &::-webkit-inner-spin-button { appearance: none; margin: 0; } }
  /* A column's type and its removal come up under its name while the name is being worked on. */
  .dataset-col-head {
    position: relative;
    .mw-input { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); letter-spacing: 0; }
  }
  .dataset-col-tools {
    position: absolute; z-index: 3; inset-block-start: calc(100% + 4px); inset-inline-start: 0; display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: 10px; background: var(--paper); box-shadow: var(--lift-2, 0 6px 20px rgb(0 0 0 / .12)), 0 0 0 1px var(--line);
    visibility: hidden; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint);
  }
  .dataset-col-head:is(:focus-within, :has([aria-expanded="true"])) .dataset-col-tools { visibility: visible; opacity: 1; }
  .dataset-table-wrap .mw-table [data-kind="number"] .dataset-col-tools { inset-inline: auto 0; }
  .dataset-col-tools :is(.mw-select, .mw-select-picker) { width: auto; min-width: 72px; font-size: 12px; }
  /* Removing a row shows while that row is pointed at or worked in. */
  .dataset-table-wrap [data-row-remove] { opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); }
  .dataset-table-wrap tbody tr:is(:hover, :focus-within) [data-row-remove] { opacity: 1; }
  @media (hover: none) { .dataset-table-wrap [data-row-remove] { opacity: 1; } }
  .dataset-pager { display: flex; align-items: center; gap: 8px; margin-block-start: -4px; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; > span { margin-inline-end: auto; } > .mw-btn { width: auto; flex: none; } }

  /* The starter is the shape of a table: three ghost columns and rows, and the real ways to fill them. */
  .dataset-starter { display: grid; gap: 16px; }
  .dataset-ghost { display: grid; grid-template-rows: 36px repeat(3, 36px); gap: 1px; padding: 1px; border-radius: var(--r-card); background: var(--line); overflow: hidden; }
  .dataset-ghost > div { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; > span { background: var(--paper); } }
  .dataset-ghost > .dataset-ghost-head > span { background: var(--surface-soft); }
  .dataset-starter-actions, .dataset-tool-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; > .mw-btn { width: auto; flex: none; } }

  /* Below the table: adding a column in words, importing, and its versions, each under its own hairline. */
  .dataset-tools {
    display: grid;
    > * { padding: 8px 0; box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
    > details > summary {
      display: flex; align-items: center; gap: 4px; inline-size: fit-content; min-height: 32px; cursor: pointer; list-style: none; color: var(--ink-soft); font-size: 13px;
      @media (pointer: coarse) { min-height: 44px; }
      &::-webkit-details-marker { display: none; }
      &:hover { color: var(--ink); }
      svg { width: 14px; height: 14px; color: var(--muted); transition: transform var(--dur-move) var(--ease-quint); }
    }
    > details:not([open]) > summary svg { transform: rotate(-90deg); }
    > details[open] { padding-block-end: 16px; > :not(summary) { margin-block-start: 12px; } > :is(.dataset-field, .mw-textarea) { inline-size: min(100%, var(--measure-form)); } }
  }
  .dataset-field { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }
  .dataset-panel .mw-textarea { min-height: 96px; resize: vertical; }
  .dataset-versions { display: grid; gap: 8px; }
  .dataset-versions-head {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    strong { margin-inline-end: auto; font-size: 13px; font-weight: 400; color: var(--ink-soft); }
    .mw-input { flex: 0 1 18rem; min-width: 8rem; }
    .mw-btn { flex: none; width: auto; }
  }
  [data-dataset-versions]:empty { display: none; }
  .dataset-version {
    display: grid; grid-template-columns: minmax(0, 1fr) max-content max-content; align-items: center; gap: 16px; min-height: 40px; font-size: 13px;
    & + & { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  }
  .dataset-version-note { min-width: 0; overflow-wrap: anywhere; color: var(--ink); }
  .dataset-version-time { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
`;

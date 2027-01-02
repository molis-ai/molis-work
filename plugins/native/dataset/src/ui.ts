import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { RECORD_LIST_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const DATASET_UI_CONTRIBUTION_ID = "io.molis.work.native.dataset.ui.v1";

export const datasetUiContribution: UiPageContribution = definePrimaryPageContribution(DATASET_UI_CONTRIBUTION_ID, "Dataset");

export const DATASET_STYLES = `${RECORD_LIST_STYLES}
  [data-dataset=workbench] { --plugin-tint: var(--ink-soft); }
  /* The facts of a row stand under each other from table to table: what it is about, its size, when, the fixed version. */
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench [data-dataset-rows] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 7rem 4.5rem; }
    body.immersive-workbench [data-dataset-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 7rem 4.5rem 7rem; }
  }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }
  [data-dataset-stage-workspace] {
    /* The workbench supplies a start and an end, so this only fits an inline property, never a shorthand. */
    --sheet-edge: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2));
    @container plugin-stage (max-width: 760px) { --sheet-edge: 20px; }
    @container plugin-stage (max-width: 480px) { --sheet-edge: 14px; }
    --slot: 38px; --row: 39px; --pad: 10px;
    --rule: var(--hairline, var(--line));
    --head: color-mix(in srgb, var(--ink) 4%, var(--paper));
    @media (pointer: coarse) { --slot: 44px; --row: 45px; }
  }
  .dataset-head.plugin-stage-detail-bar {
    min-width: 0; flex-wrap: wrap; gap: 6px; padding-block: 10px; padding-inline: var(--sheet-edge); min-height: 54px;
    > :is([data-dataset-back], [data-panel-back]) { margin-inline-start: -8px; color: var(--ink-soft); gap: 4px; }
    .dataset-actions, .dataset-revisions { display: flex; align-items: center; gap: 4px; }
    .dataset-actions { margin-inline: auto -6px; }
    .dataset-revisions { color: var(--muted); gap: 0; }
    .dataset-revisions::before { content: ""; width: 1px; height: 14px; margin-inline-end: 8px; background: var(--line); }
    .mw-btn { flex: none; width: auto; }
    .mw-btn--icon-only { min-width: var(--compact-h); }
    > .plugin-stage-about { flex: 1 1 0; min-width: 0; justify-content: flex-end; container-type: normal; line-height: 1.5; }
    [data-placement-slot] { min-width: 0; max-width: 100%; padding: 4px 8px; font-size: 12px; overflow-wrap: anywhere; }
    :is([data-dataset-back], [data-panel-back], [data-open-history]).mw-btn--ghost { border-color: transparent; box-shadow: none; font-weight: var(--weight-control, 500); }
    > .plugin-stage-back[data-dataset-back] { display: inline-flex; width: auto; height: auto; padding: 0 var(--control-pad-x); border: 1px solid transparent; border-radius: var(--radius-control, 8px); svg { width: 14px; height: 14px; transform: none; } }
    > .plugin-stage-about:has([data-mw-state="failed"]) { order: 2; flex: 1 0 100%; justify-content: flex-start; flex-wrap: wrap; }
    [data-dataset-editor-status] { flex: none; white-space: nowrap; }
    [data-dataset-editor-status][data-mw-state="failed"] { display: flex; align-items: center; max-width: 100%; gap: 6px; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; color: var(--red); }
    @media (pointer: coarse) { [data-save-retry] { min-width: 44px; min-height: 44px; } }
    .mw-menu [data-sheet-undo], .mw-menu [data-sheet-redo] { display: none; }
    @container plugin-stage (max-width: 730px) {
      [data-open-history] [data-slot="button-label"] { display: none; }
      [data-open-history] { padding-inline: 6px; }
    }
    @container plugin-stage (max-width: 580px) {
      gap: 2px;
      .dataset-revisions { display: none; }
      .mw-menu :is([data-sheet-undo], [data-sheet-redo]):not(:disabled) { display: flex; }
      [data-dataset-back] [data-slot="button-label"] { display: none; }
      [data-dataset-back] { min-width: var(--compact-h); }
      .dataset-actions { gap: 1px; }
    }
    @container plugin-stage (max-width: 395px) {
      [data-dataset-artifact] > svg { display: none; }
    }
  }
  [data-stage-new] .dataset-head [data-dataset-artifact], [data-dataset-stage-workspace]:not([data-panel=grid]) .dataset-head > [data-stage-discard-new] { display: none; }
  .dataset-note { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; &.is-error, &[data-csv-problem] { color: var(--red); } }
  .dataset-status-note { flex: none; max-block-size: 36vh; margin-block: 4px 8px; margin-inline: var(--sheet-edge); overflow: auto; overflow-wrap: anywhere; }
  .dataset-ai-reply { display: block; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  .dataset-workspace {
    display: flex; flex-direction: column; gap: 24px; flex: 1; min-height: 0; overflow: auto;
    padding-block: 10px 40px; padding-inline: var(--sheet-edge); container: dataset-sheet / size;
    > * { flex-shrink: 0; min-width: 0; }
  }
  .dataset-identity { display: grid; margin-block-end: 18px; }
  .dataset-identity .mw-input {
    box-sizing: border-box; inline-size: calc(100% + 16px); max-height: none; margin-inline: -8px; padding: 3px 7px;
    height: auto; overflow: hidden; border-color: transparent; background: transparent; box-shadow: none; resize: none;
    &:hover:not(:focus) { background-color: var(--nav-hover); }
    &:focus-visible { border-color: var(--control-input); }
  }
  .dataset-identity .dataset-title, .dataset-panel-heading h1 { min-height: 41px; font-size: 24px; line-height: 1.38; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
  .dataset-identity .dataset-description, .dataset-panel-heading p { min-height: 30px; font-size: 14px; line-height: 1.55; color: var(--ink-soft); }
  @media (pointer: coarse) { .dataset-identity > .mw-input { min-height: 44px; } }
  .dataset-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-block-end: 10px; }
  .dataset-toolbar :is(.mw-btn, .mw-select, .mw-select-picker) { width: auto; flex: none; }
  .dataset-toolbar .mw-toggle-group { margin-inline-start: -10px; margin-inline-end: auto; flex: none; }
  .dataset-filter { --control-h: var(--compact-h); flex: 0 1 176px; min-width: 7rem; }
  .dataset-count { font-size: 12px; color: var(--muted); &:empty { display: none; } }
  [data-group-choice] { max-width: 60%; > * { max-width: 100%; } }
  @container dataset-sheet (min-width: 491px) { .dataset-toolbar [data-filter-toggle] { display: none; } }
  @container dataset-sheet (max-width: 490px) {
    .dataset-identity .dataset-title, .dataset-panel-heading h1 { font-size: 21px; }
    .dataset-toolbar { gap: 4px; }
    .dataset-filter { order: 1; flex: 1 1 100%; }
    .dataset-toolbar:has([data-filter-toggle][aria-expanded=false]) .dataset-filter:not(:has(input:not(:placeholder-shown))) { display: none; }
    .dataset-count { order: 2; }
    .dataset-preview .dataset-tool-actions p { flex-basis: 100%; }
    .dataset-import .dataset-tool-actions label { flex-basis: auto; }
    [data-group-choice] { max-width: 54%; }
  }
  .dataset-table-wrap {
    box-sizing: border-box; max-block-size: max(240px, calc(100cqh - 196px)); overflow: auto; scroll-padding-block: var(--row);
    &:has(> .dataset-starter:not([hidden])) { max-block-size: none; }
  }
  .dataset-table-empty, .dataset-rows-empty { padding-block: 24px; color: var(--muted); font-size: 14px; }
  .dataset-rows-empty { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; > p { margin: 0; } > .mw-btn { width: auto; } }
  .dataset-table-wrap .mw-table {
    width: 100%; border-collapse: separate; border-spacing: 0; font-variant-numeric: tabular-nums;
    tbody tr + tr td { box-shadow: none; }
    :is(th, td) { box-sizing: border-box; height: var(--row); padding: 6px var(--pad); border: 0; border-block-end: 1px solid var(--rule); vertical-align: middle;
      font-size: 14px; line-height: 1.45; text-align: start; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--paper); }
    [data-kind=number] { text-align: end; }
    thead th { position: sticky; top: 0; z-index: 3; height: 36px; background: var(--head); border-block-start: 1px solid var(--rule); font-size: 13px; color: var(--ink-soft); font-weight: var(--weight-control, 500); }
    tfoot td { position: sticky; bottom: 0; z-index: 2; background: var(--head); font-size: 13px; color: var(--ink-soft); }
    tfoot td[data-kind=number] { color: var(--ink); font-size: 14px; font-weight: var(--weight-title, 600); }
    tbody tr:is(:hover, :focus-within) td { background: color-mix(in srgb, var(--ink) 2%, var(--paper)); }
  }
  .dataset-table-wrap [data-dataset-table] {
    table-layout: fixed;
    .dataset-slot { width: var(--slot); }
    .dataset-first { width: 122px; }
    .dataset-quantity { width: 72px; }
    .dataset-amount { width: 109px; }
    .dataset-date { width: 114px; }
    .dataset-word { width: 84px; }
    :is(th, td):not(:last-child) { border-inline-end: 1px solid var(--rule); }
    :is(thead, tbody) :is(td, th) { padding: 0; }
    :is(th, td):is(:first-child, :nth-child(2)) { position: sticky; left: 0; z-index: 1; }
    :is(th, td):nth-child(2) { left: var(--slot); }
    thead th:nth-child(-n+2), tfoot td:nth-child(-n+2) { z-index: 4; }
    tr > :is(:first-child, :last-child) { text-align: center; }
    [data-row-actions] { color: var(--muted); width: 100%; padding: 0; font-size: 12px; font-weight: 400; }
    [data-current], tr:focus-within [data-row-actions] { color: var(--ink); font-weight: var(--weight-title, 600); }
    [data-column-name] {
      display: flex; align-items: center; gap: 6px; width: 100%; min-height: 35px; padding: 5px var(--pad);
      background: transparent; border: none; color: inherit; font: inherit; cursor: pointer; text-align: inherit; overflow-wrap: anywhere;
      &:hover, &[aria-expanded=true] { background: var(--nav-hover); color: var(--ink); }
      svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
    }
    [data-kind=number] [data-column-name] { justify-content: flex-end; }
    [data-kind=date] input:not(:focus)::-webkit-calendar-picker-indicator { opacity: 0; position: absolute; right: 4px; }
    [data-kind=date] input { letter-spacing: -.015em; }
    tbody td[data-kind]:not(:nth-child(2)) { position: relative; }
    tbody tr td [data-row-actions].mw-btn--ghost { border-color: transparent; box-shadow: none; border-radius: 0; }
    td:focus-within [data-row-actions] { color: var(--ink); }
    .mw-input {
      box-sizing: border-box; display: block; width: 100%; min-width: 0; min-height: calc(var(--row) - 1px); height: auto;
      padding: calc((var(--row) - 21px) / 2) var(--pad); color: var(--ink); background: transparent; border: 0; border-radius: 0;
      line-height: 20px; font-size: 14px; letter-spacing: 0; text-align: inherit; font-variant-numeric: tabular-nums;
      resize: none; max-height: calc(var(--row) + 59px); box-shadow: none;
      &:focus { box-shadow: inset 0 0 0 1px var(--muted); background: var(--paper); outline-offset: -2px; }
    }
    .mw-input[type=number] { appearance: textfield; &::-webkit-outer-spin-button, &::-webkit-inner-spin-button { appearance: none; margin: 0; } }
    .dataset-number { position: absolute; inset: 0 var(--pad); overflow: hidden; overflow-wrap: normal; white-space: nowrap; text-overflow: ellipsis; align-content: center; pointer-events: none; }
    td:not(:focus-within):has(.dataset-number:not(:empty)) > [data-cell] { color: transparent; }
    td:focus-within .dataset-number { display: none; }
    @media (pointer: coarse) { [data-column-name] { min-height: 44px; } .dataset-date { width: 134px; } }
  }
  .dataset-groups {
    :is(th, td) { min-width: 64px; }
    :is(th, td):first-child { width: 38%; min-width: 88px; }
  }
  @container dataset-sheet (max-width: 470px) {
    .dataset-table-wrap { --pad: 7px; }
    .dataset-table-wrap [data-dataset-table] {
      .dataset-first { width: clamp(110px, 100cqw - var(--slot) - 173px, 138px); }
      .dataset-quantity { width: 64px; }
    }
    .dataset-groups :is(th, td):first-child { width: auto; }
  }
  @container dataset-sheet (max-width: 309px) {
    .dataset-table-wrap [data-dataset-table] {
      --pad: 5px;
      .dataset-first { width: 94px; }
      .dataset-amount { width: 82px; }
      .dataset-quantity { width: 56px; }
      [data-column-name] svg { display: none; }
    }
  }
  .dataset-scroll { display: flex; align-items: center; gap: 8px; margin-block: 5px; > div { flex: 1; height: 3px; background: var(--rule); } i { display: block; height: 100%; background: var(--muted); border-radius: 4px; } }
  .dataset-pager { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-block-start: 10px; color: var(--muted); font-size: 13px; > span { margin-inline-end: auto; } }
  /* The starter is the shape of a table: three ghost columns and rows, and the real ways to fill them. */
  .dataset-starter { display: grid; gap: 16px; }
  .dataset-ghost { display: grid; grid-template-rows: 36px repeat(3, 36px); gap: 1px; padding: 1px; border-radius: var(--r-card); background: var(--line); overflow: hidden; }
  .dataset-ghost > div { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; > span { background: var(--paper); } }
  .dataset-ghost > .dataset-ghost-head > span { background: var(--surface-soft); }
  .dataset-starter-actions, .dataset-tool-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; > .mw-btn { width: auto; flex: none; } }
  .dataset-column-editor.mw-menu {
    width: min(19rem, calc(100vw - 24px)); padding: 14px; background: var(--paper); box-sizing: border-box;
    &:popover-open { display: grid; gap: 12px; }
    label { display: grid; gap: 5px; font-size: 13px; color: var(--ink-soft); }
    textarea { min-height: 32px; resize: none; }
    [data-column-remove] { color: var(--red); margin-inline-end: auto; }
  }
  .dataset-panel-heading :is(h1, p) { margin: 0; overflow-wrap: anywhere; }
  .dataset-field, .dataset-import, .dataset-assist, .dataset-preview, .dataset-versions { display: grid; gap: 14px; font-size: 14px; }
  .dataset-field { gap: 6px; }
  .dataset-import textarea { min-height: 100px; width: 100%; resize: vertical; font-size: 13px; line-height: 1.65; }
  .dataset-tool-actions { justify-content: flex-end; label, p { flex: 1 1 12rem; } }
  .dataset-preview-title, .dataset-versions-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .dataset-versions-head .mw-input { flex: 1 1 10rem; min-width: 0; }
  .dataset-preview-title strong { overflow-wrap: anywhere; }
  .dataset-preview-title span, .dataset-version-time { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .dataset-preview .mw-table :is(th,td) { min-width: 92px; max-width: 24rem; }
  .dataset-preview .mw-table :is(th, td):not(:last-child) { border-inline-end: 1px solid var(--rule); }
  .dataset-version { display: grid; align-items: center; grid-template-columns: minmax(0, 1fr) 11rem 9rem max-content; gap: 10px; font-size: 14px; padding-block: 10px; border-top: 1px solid var(--rule); }
  .dataset-version-note { overflow-wrap: anywhere; }
  @container dataset-sheet (max-width: 670px) {
    .dataset-version { grid-template-columns: minmax(0, 1fr) max-content; gap: 4px; }
    .dataset-version > :not(button) { grid-column: 1; }
    .dataset-version button { grid-area: 1 / 2 / 4; }
  }
  @media (forced-colors: active) {
    .dataset-table-wrap .mw-input:focus { outline: 2px solid Highlight; }
    .dataset-number { display: none; }
  }
`;

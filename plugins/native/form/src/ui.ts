import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { RECORD_LIST_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const FORM_UI_CONTRIBUTION_ID = "io.molis.work.native.form.ui.v1";

export const formUiContribution: UiPageContribution = definePrimaryPageContribution(FORM_UI_CONTRIBUTION_ID, "Forms");

export const FORM_STYLES = `${RECORD_LIST_STYLES}
  /* The facts of a row stand under each other from form to form: how many questions, when, how it stands, the fixed version. */
  body.immersive-workbench [data-form-rows] .mw-stage-entry > :is(.plugin-stage-fact, .plugin-stage-meta) { display: block; }
  @container plugin-stage (min-width: 561px) {
    body.immersive-workbench [data-form-rows] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) 5rem 5rem 7rem; }
    body.immersive-workbench [data-form-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) 5rem 5rem 7rem 7.5rem; }
  }

  [data-form-stage-workspace], .form-fill-sheet {
    --form-inset: var(--mw-form-insets, max(24px, (100% - var(--measure-form, 760px)) / 2));
    --form-number: 34px;
    --form-space: 20px;
    --form-rule: inset 0 -1px var(--hairline, var(--line));
  }
  [data-form-stage-workspace] {
    > .plugin-stage-detail-bar {
      position: relative; z-index: 3; min-width: 0; max-width: 100%; flex-wrap: wrap; gap: 4px 8px;
      padding-inline: var(--form-inset); padding-block: 12px;
      .plugin-stage-back { display: inline-flex; gap: 3px; width: auto; padding-inline: 3px 6px; font-size: 13px; }
      .form-tabs { flex: none; margin: 0; }
      .form-tabs > [role=tab]::after { content: attr(aria-label); display: block; visibility: hidden; height: 0; font-weight: var(--weight-title); }
      .form-tools { display: flex; margin-inline-start: auto; align-items: center; gap: 6px; }
      [data-placement-slot]:empty { display: none; }
      [data-form-fill] span:last-child { display: none; }
      [data-form-progress] { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
      .plugin-stage-more-actions { max-width: min(18rem, 84vw); width: max-content; }
      .plugin-stage-more-actions button { white-space: normal; overflow-wrap: anywhere; text-align: start; }
    }
    &[data-view=preview] :is([data-form-publish], [data-form-fill]) { visibility: hidden; }
    &:not([data-view=preview]) [data-form-progress],
    &:not([data-view=results]) :is([data-form-import], [data-form-export-csv]) { display: none; }
  }
  .form-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--form-inset); font-size: 13px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; }
  .form-status-note.is-error { color: var(--red); }
  .form-workspace {
    display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
    padding-block: 16px 48px; padding-inline: var(--form-inset);
    > * { flex-shrink: 0; min-width: 0; }
    > .form-status-note { margin-inline: 0; }
  }
  [data-form-pane]:not([hidden]) { animation: craft-rise var(--dur-move) var(--ease-quint); }

  .form-identity { display: grid; gap: 4px; padding-bottom: 16px; box-shadow: var(--form-rule); }
  .form-identity > * { min-width: 0; margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .form-identity .form-title, .form-identity .form-description, .form-fields [data-question-title], .form-option-row .mw-input {
    border-color: transparent; background: transparent; box-shadow: none;
    &:hover:not(:focus) { background: var(--nav-hover); }
  }
  .form-identity textarea, .form-fields [data-question-title] {
    box-sizing: border-box; inline-size: calc(100% + 16px); min-width: 0; margin-inline: -8px;
    min-height: var(--compact-h); max-height: none; padding: 2px 7px; resize: none; overflow: hidden;
  }
  .form-identity :is(h1, .form-title), .form-fill-sheet > h1 {
    font-size: 24px; line-height: 1.4; font-weight: var(--weight-title); color: var(--ink);
  }
  .form-identity .form-description { font-size: 15px; line-height: 1.65; color: var(--ink-soft); }
  .form-description:empty:not(textarea) { display: none; }
  .form-facts { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin-top: 6px; font-size: 13px; line-height: 1.6; color: var(--muted); }
  .form-facts [data-form-editor-status] { margin-inline-start: auto; }
  .form-facts [data-form-editor-status]:empty { display: none; }
  .form-facts [data-form-editor-status][data-mw-state="failed"] {
    flex: 0 1 auto; max-width: 100%; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; line-height: 1.5;
  }
  [data-form-editor-status] .mw-btn--link { margin-inline-start: 6px; }
  [data-form-question-count] { font-variant-numeric: tabular-nums; }
  [data-form-questions], [data-form-preview], .form-fill-fields, .form-result {
    display: grid; counter-reset: form-question;
  }
  .form-question, :is([data-form-preview], .form-fill-fields) .form-field, .form-result p, .form-stat {
    --indent: var(--form-number);
    min-width: 0; padding: var(--form-space) 0 var(--form-space) var(--indent);
    position: relative; counter-increment: form-question; box-shadow: var(--form-rule);
    &::before {
      content: counter(form-question, decimal-leading-zero); position: absolute; inset: var(--form-space) auto auto 0;
      color: var(--muted); font-size: 13px; line-height: 26px; font-variant-numeric: tabular-nums;
    }
  }
  .form-question {
    --kind: 64px; --checks: max-content;
    &:lang(en) { --kind: 136px; }
    &:lang(ja) { --kind: 112px; }
    &::before { line-height: var(--compact-h); }
    &[data-editing=true]::before { color: var(--accent-strong); font-weight: var(--weight-title); }
    &:not([data-editing=true]) .form-fields, &[data-editing=true] .form-brief { display: none; }
    &:first-child [data-question-move="-1"], &:last-child [data-question-move="1"] { display: none; }
    > .form-question-copy { margin-bottom: 6px; }
  }
  .form-brief, .form-fields {
    display: grid; grid-template-columns: minmax(0, 1fr) var(--checks) var(--kind) var(--compact-h);
    align-items: start; gap: 6px 12px; width: 100%; color: var(--muted); font-size: 13px; line-height: 1.5;
    > * { min-width: 0; }
  }
  .form-brief {
    padding: 0; border: 0; background: transparent; cursor: pointer; text-align: start; overflow-wrap: anywhere;
    &:hover .form-brief-title, &:hover .form-brief-edit { color: var(--accent-strong); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
  }
  .form-brief-title, .form-fields [data-question-title] {
    font-size: 16px; font-weight: var(--weight-title); color: var(--ink); line-height: 24px; white-space: pre-wrap;
    padding-block: max(1px, (var(--compact-h) - 26px) / 2);
  }
  .form-brief-title { padding-block: calc((var(--compact-h) - 24px) / 2); }
  .form-brief-edit, .form-brief-required, .form-brief-type, .form-fields .mw-check-row {
    min-height: var(--compact-h); display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px;
  }
  .form-brief-edit { justify-content: center; svg { width: 15px; height: 15px; } }
  .form-brief-type { padding-inline-start: 4px; }
  .form-brief-options { grid-column: 1 / -1; font-size: 14px; line-height: 1.65; white-space: pre-wrap; &:empty { display: none; } }
  .form-fields > :is(.mw-select, .mw-select-picker) { width: 100%; min-width: 0; }
  .form-fields :is(.mw-select-picker__trigger, select) {
    min-height: var(--compact-h); height: auto; padding: 0 4px; border: 0; gap: 3px; background: transparent; color: var(--muted); box-shadow: none; font-size: 13px;
  }
  .form-question .mw-check:where(:not(:checked)), .form-preview-option :is(.mw-check, .mw-radio):where(:not(:checked)) { border-color: var(--muted); background: var(--paper); }
  .form-question .mw-check, .form-preview-option :is(.mw-check, .mw-radio) { width: 16px; height: 16px; margin: 0; flex: none; }
  .form-question-options { grid-column: 1 / -1; display: grid; justify-items: start; gap: 4px; &:empty { display: none; } }
  .form-option-list { display: grid; gap: 2px; width: 100%; counter-reset: form-option; }
  .form-option-row {
    display: grid; grid-template-columns: 16px minmax(0, 1fr) var(--compact-h); gap: 8px; align-items: center; counter-increment: form-option;
    &::before { content: ""; box-sizing: border-box; width: 14px; height: 14px; border: 1px solid var(--muted); border-radius: 50%; }
    .mw-input { min-width: 0; min-height: max(32px, var(--compact-h)); width: calc(100% + 8px); margin-left: -8px; padding: 3px 7px; font-size: 15px; }
    > button { color: var(--muted); }
  }
  [data-question-options="multiChoice"] .form-option-row::before { border-radius: 4px; }
  [data-question-options="dropdown"] .form-option-row::before { content: counter(form-option) "."; width: auto; height: auto; border: 0; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .form-option-add { color: var(--muted); }
  :is(.form-add-row, .form-question-options, .form-stat, .form-fill-actions) .mw-btn--link { min-height: var(--compact-h); }
  .form-add-row {
    display: flex; gap: 4px 20px; align-items: center; flex-wrap: wrap; margin-block-start: 12px;
    summary { color: var(--accent-strong); }
    .plugin-stage-more-actions { right: auto; left: 0; top: auto; bottom: calc(100% + 4px); min-width: 10rem; }
    .form-add-type { min-height: var(--compact-h); justify-content: flex-start; }
  }
  .form-workspace:not(:has(.form-question)) .form-add-row .plugin-stage-more-actions { top: calc(100% + 4px); bottom: auto; }
  .form-prompt:has([data-form-ai-prompt]:placeholder-shown) [data-form-generate] { display: none; }
  .form-assist { display: grid; gap: 12px; margin-top: 12px; }
  .form-prompt { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; > .mw-btn { flex: none; } > .form-field { flex: 1 1 16rem; min-width: min(100%, 16rem); } }
  .form-assist-reason { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .form-field { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--muted); }
  :is([data-form-preview], .form-fill-fields) .form-field {
    > :first-child { color: var(--ink); font-size: 16px; line-height: 26px; font-weight: var(--weight-title); white-space: pre-wrap; overflow-wrap: anywhere; }
    > :is(.mw-input, .mw-select, .mw-select-picker) { width: 100%; font-size: 15px; }
    > .mw-date-wrap { align-self: start; inline-size: min(100%, 14rem); > .mw-input { inline-size: 100%; } }
    > textarea { resize: vertical; min-height: 64px; }
  }
  .form-requirement { margin-inline-start: 10px; color: var(--muted); font-size: 13px; font-weight: var(--weight-body); }
  .form-preview-options { display: grid; gap: 2px; }
  .form-preview-rating { display: flex; flex-wrap: wrap; gap: 4px; }
  .form-preview-option {
    display: flex; align-items: center; gap: 10px; min-height: max(34px, var(--compact-h)); margin-inline: -8px; padding: 4px 8px; border-radius: var(--r-control); cursor: pointer;
    color: var(--ink); font-size: 15px; line-height: 1.6; font-weight: var(--weight-body); white-space: pre-wrap; overflow-wrap: anywhere;
    &:hover, &:has(:focus-visible) { background: var(--nav-hover); }
    &:has(:checked) { color: var(--accent-strong); font-weight: var(--weight-control); }
  }
  .form-preview-rating .form-preview-option { margin-inline: 0 4px; }
  .form-preview-empty { font-size: 13px; color: var(--muted); }
  .form-actions { display: flex; justify-content: end; margin-top: 16px; &:has([data-form-submit][hidden]) { display: none; } }
  .form-results-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
  [data-form-result-summary] { font-size: 17px; font-weight: var(--weight-title); color: var(--ink); font-variant-numeric: tabular-nums; }
  [data-form-table-toggle] { margin-inline-start: auto; }
  [data-form-table-summary] { white-space: normal; gap: 4px 8px; font-size: 13px; color: var(--muted); }
  [data-form-table-summary] svg { width: 15px; height: 15px; }
  [data-form-pane]:has([data-form-table-toggle][aria-expanded=true]) [data-form-table-summary] { display: none; }
  [data-form-results-more] { margin-top: 16px; align-self: start; }
  .form-table { display: grid; gap: 8px; padding-block: 16px; box-shadow: inset 0 1px 0 var(--hairline, var(--line)), inset 0 -1px 0 var(--hairline, var(--line)); font-size: 13px; color: var(--ink-soft);
    margin-top: 10px;
    .form-table-row:has([data-form-table-state]:empty):has([data-form-table-fill][hidden]) { display: none; }
    p { margin: 0; line-height: 1.65; }
    .mw-btn { width: auto; flex: none; }
  }
  .form-table[hidden] { display: none; }
  .form-table-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-height: 24px;
    > label { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
    > label[hidden] { display: none; }
    :is(.mw-select, .mw-select-picker) { width: auto; min-width: 10rem; max-width: min(100%, 20rem); }
  }
  .form-results-empty { margin: 12px 0; max-inline-size: 40em; font-size: 14px; line-height: 1.75; color: var(--muted); }
  .form-stat { min-width: 0; > .mw-btn { justify-self: start; } }
  .form-stat::before { content: attr(data-number); }
  .form-stat > .mw-chart { inline-size: 100%; }
  .form-stat, .form-stat > .mw-chart {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; align-items: baseline;
    > :not(strong, figcaption, .mw-share__total) { grid-column: 1 / -1; }
  }
  .form-stat :is(strong, figcaption) { overflow-wrap: anywhere; font-size: 16px; line-height: 26px; font-weight: var(--weight-title); }
  .form-stat .mw-share__rows li > strong { color: var(--muted); font-size: 13px; font-weight: var(--weight-body); }
  .form-stat :is(.mw-share__rows, .form-bars__rows) li + li { box-shadow: none; }
  .form-stat .mw-share__seg--1 { background: var(--green); }
  .form-stat .mw-share__seg--2 { background: var(--amber); }
  .form-stat .mw-share__seg--3 { background: var(--blue); }
  .form-bars__rows {
    display: grid; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px;
    > li { display: grid; grid-template-columns: minmax(0, 12rem) minmax(0, 1fr) minmax(3.5rem, max-content) 44px; gap: 4px 12px; align-items: center; min-height: 36px; padding-block: 6px; }
    > li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
    .mw-num { color: var(--ink); font-weight: var(--weight-control, 500); text-align: end; white-space: nowrap; }
    strong.mw-num { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  }
  .form-bars__name { min-width: 0; overflow-wrap: anywhere; }
  .form-bars__track { height: 7px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 6%, var(--paper)); overflow: hidden; > i { display: block; height: 100%; border-radius: 4px; background: var(--green); } }
  .form-stat-texts {
    display: grid; margin: 8px 0 0; padding: 0; list-style: none; color: var(--ink); font-size: 14px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere;
    > li { padding: 4px 0; }
    &:not(.is-expanded) > li:nth-child(n+3) { display: none; }
  }
  .form-result-details { margin-top: 12px; }
  .form-pager {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-bottom: 10px; box-shadow: var(--form-rule);
    font-size: 14px; font-variant-numeric: tabular-nums;
    [data-form-submitted] { font-size: 13px; color: var(--muted); margin-inline-start: auto; overflow-wrap: anywhere; }
  }
  .form-result {
    p { display: grid; gap: 6px; margin: 0; font-size: 15px; line-height: 1.65; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
    p span:first-child { font-size: 16px; line-height: 26px; font-weight: var(--weight-title); }
  }

  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }

  .form-fill-page {
    box-sizing: border-box; inset: 0; inline-size: 100%; block-size: 100%; max-inline-size: none; max-block-size: none; margin: 0; border: 0; overflow: auto;
    padding: 0; background: var(--paper); color: var(--ink); container: form-fill / inline-size;
  }
  .form-fill-sheet { display: grid; gap: 0; box-sizing: border-box; padding-block: 14px 40px; padding-inline: var(--form-inset); margin: 0 auto; }
  .form-fill-sheet > h1 { margin: 64px 0 8px; }
  .form-fill-sheet > * { min-width: 0; }
  .form-fill-kicker, .form-fill-lede { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
  .form-fill-error { position: sticky; top: 0; z-index: 1; background: var(--paper); margin: 0; padding: 6px 0; color: var(--red); font-size: 13px; &:empty { display: none; } }
  .form-fill-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-block: 16px 0; &:first-child { margin-block: 0 20px; } > button { flex: none; } }
  @container plugin-stage (max-width: 679px) {
    [data-form-stage-workspace] > .plugin-stage-detail-bar {
      gap: 4px; .plugin-stage-back { min-width: var(--compact-h); padding: 0; span { display: none; } }
      .form-tabs .mw-toggle { padding-inline: 6px; }
    }
    .form-bars__rows > li { grid-template-columns: minmax(0, 1fr) max-content 44px; }
    .form-bars__track { grid-column: 1 / -1; grid-row: 2; }
  }
  @container plugin-stage (max-width: 560px) {
    .form-stat, .form-stat > .mw-chart { grid-template-columns: minmax(0, 1fr); row-gap: 4px; }
    .form-stat .mw-share__bar { margin-block: 8px; }
    body.immersive-workbench [data-form-rows] .mw-stage-entry {
      grid-template-columns: max-content minmax(0, 1fr) max-content; gap: 4px 12px;
      .mw-stage-leading { grid-column: 1 / 3; }
      .mw-entry-status { grid-area: 1 / 3; justify-self: end; }
      .mw-entry-status ~ .mw-entry-status { grid-area: 2 / 3; }
      .plugin-stage-fact, .plugin-stage-meta { grid-row: 2; justify-self: start; }
    }
    [data-form-stage-workspace] > .plugin-stage-detail-bar {
      [data-form-fill] span:first-of-type { display: none; }
      [data-form-fill] span:last-child { display: inline; }
      .form-tabs { gap: 0; }
      [data-form-progress] { order: 1; width: 100%; text-align: end; }
    }
    .form-workspace { padding-block: 10px 36px; }
    .form-brief, .form-fields { grid-template-columns: var(--kind) max-content minmax(0, 1fr); gap: 3px 8px; }
    .form-brief-title, .form-fields [data-question-title] { grid-column: 1 / -1; }
    .form-fields > :is(.mw-select, .mw-select-picker), .form-brief-type { grid-row: 2; grid-column: 1; margin-left: -4px; }
    .form-fields .plugin-stage-more, .form-brief-edit { justify-self: end; min-width: var(--compact-h); }
    .form-results-head { gap: 4px; }
    .form-results-head .mw-toggle { padding-inline: 6px; }
  }
  @container plugin-stage (max-width: 380px) {
    [data-form-stage-workspace] > .plugin-stage-detail-bar {
      gap: 0; .form-tools { gap: 0; }
      [data-form-fill]:lang(zh) svg, [data-form-fill]:not(:lang(zh)) span:last-child { display: none; }
    }
    .form-question:lang(en) { --kind: 116px; }
  }
  @container (max-width: 560px) {
    [data-form-stage-workspace], .form-fill-sheet { --form-inset: 16px; --form-number: 26px; --form-space: 16px; }
    .form-identity :is(h1, .form-title) { font-size: 21px; }
  }
  @media (pointer: coarse) {
    .form-preview-option, .form-fields > label, .form-assist-reason a { min-height: 44px; min-width: 44px; }
    .form-assist-reason a { display: inline-flex; align-items: center; }
    .form-identity textarea.form-description, .form-option-row .mw-input { font-size: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-form-pane]:not([hidden]) { animation: none; }
  }
`;

import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { RECORD_LIST_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const FORM_UI_CONTRIBUTION_ID = "io.molis.work.native.form.ui.v1";

export const formUiContribution: UiPageContribution = definePrimaryPageContribution(FORM_UI_CONTRIBUTION_ID, "Forms");

export const FORM_STYLES = `${RECORD_LIST_STYLES}
  /* The facts of a row stand under each other from form to form: how many questions, when, how it stands, the fixed version. */
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench [data-form-rows] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) 5rem 5rem 7rem; }
    body.immersive-workbench [data-form-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) 5rem 5rem 7rem 7.5rem; }
  }

  [data-form-stage-workspace] > .plugin-stage-detail-bar {
    position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap;
    > .plugin-stage-about { min-width: 0; }
    > .plugin-stage-about:has([data-mw-state="failed"]) { flex-wrap: wrap; }
  }
  .plugin-stage-detail-bar .form-collect-state, .plugin-stage-detail-bar [data-form-editor-status] { flex: none; white-space: nowrap; }
  .plugin-stage-detail-bar [data-form-editor-status]:empty { display: none; }
  .plugin-stage-detail-bar [data-form-editor-status][data-mw-state="failed"] { flex: 0 1 auto; max-width: 100%; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
  .plugin-stage-detail-bar [data-form-editor-status] .mw-btn--link { min-height: 0; margin-inline-start: 6px; padding: 0; }
  .form-tabs { flex: none; }
  /* Reserve each label's selected width even while a different tab is bold. */
  .form-tabs > [role=tab]::after {
    content: attr(aria-label); display: block; visibility: hidden; height: 0; font-weight: var(--weight-title);
  }
  .form-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--mw-form-insets, max(24px, (100% - var(--measure-form)) / 2)); font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; }
  .form-status-note.is-error { color: var(--red); }

  /* One column for writing, trying and reading: switching between them never moves its edge. The scroller keeps the full width. */
  .form-workspace {
    display: flex; flex-direction: column; gap: 24px; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
    padding-block: 24px 48px; padding-inline: var(--mw-form-insets, max(24px, (100% - var(--measure-form)) / 2));
    > * { flex-shrink: 0; min-width: 0; }
  }
  [data-form-pane]:not([hidden]) { animation: craft-rise var(--dur-move) var(--ease-quint); }

  /* Written straight onto the page: a field shows its ground under the pointer and its edge while it is being written in. */
  .form-identity { display: grid; gap: 4px; }
  .form-identity .form-title, .form-identity .form-description, .form-question [data-question-title], .form-option-row .mw-input {
    border-color: transparent; background: transparent; box-shadow: none;
    &:hover:not(:focus) { background: var(--nav-hover); }
  }
  .form-identity > * { box-sizing: border-box; inline-size: calc(100% + 16px); margin-inline: -8px; padding-inline: 8px; }
  .form-identity .form-title { height: auto; min-height: 40px; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
  .form-identity .form-title, .form-question [data-question-title] { min-width: 0; max-height: none; resize: none; }
  .form-identity .form-description { min-height: 32px; max-height: none; padding-block: 5px; resize: none; overflow: hidden; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }

  [data-form-questions] { display: flex; flex-direction: column; counter-reset: form-question; }
  [data-form-questions]:empty { display: none; }
  .form-question {
    /* Moving and removing sit between the question and its settings, so the settings keep one right edge while those tools are put away. */
    display: grid; grid-template-columns: 20px minmax(0, 1fr) auto 108px auto; gap: 4px 12px; align-items: center; padding: 16px 0;
    box-shadow: inset 0 1px 0 var(--hairline, var(--line)); counter-increment: form-question;
    &::before { content: counter(form-question); grid-row: 1; grid-column: 1; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
    > [data-question-title] { grid-column: 2; margin-inline-start: -8px; padding-inline: 8px; font-size: 15px; font-weight: var(--weight-control, 500); color: var(--ink); }
    > .mw-select, > .mw-select-picker { grid-column: 4; width: 100%; min-width: 0; }
    > label { grid-column: 5; display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); white-space: nowrap; }
    > :is([data-question-title], .mw-select, .mw-select-picker, label, .form-question-move) { grid-row: 1; }
    > .form-question-copy { grid-column: 2 / -1; justify-self: start; }
  }
  .form-question-move { grid-column: 3; display: flex; align-items: center; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); }
  .form-question:is(:hover, :focus-within) .form-question-move { opacity: 1; }
  @media (hover: none) { .form-question-move { opacity: 1; } }
  .form-question .mw-check:where(:not(:checked)), .form-preview-option :is(.mw-check, .mw-radio):where(:not(:checked)) { border-color: var(--muted); background: var(--paper); }
  .form-question .mw-check, .form-preview-option :is(.mw-check, .mw-radio) { width: 16px; height: 16px; margin: 0; }

  .form-question-options { grid-column: 2 / -1; display: grid; justify-items: start; gap: 2px; &:empty { display: none; } }
  .form-option-list { display: grid; gap: 2px; inline-size: min(100%, 30rem); counter-reset: form-option; }
  .form-option-row {
    display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 8px; align-items: center; counter-increment: form-option;
    /* What the person answering will see in front of it: a round mark for one, a square for several, a number in a menu. */
    &::before { content: ""; box-sizing: border-box; width: 14px; height: 14px; border: 1px solid var(--muted); border-radius: 50%; }
    .mw-input { min-width: 0; padding-inline: 8px; font-size: 13px; }
    > .mw-btn { opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); }
    &:is(:hover, :focus-within) > .mw-btn { opacity: 1; }
  }
  @media (hover: none) { .form-option-row > .mw-btn { opacity: 1; } }
  [data-question-options="multiChoice"] .form-option-row::before { border-radius: 4px; }
  [data-question-options="dropdown"] .form-option-row::before { content: counter(form-option) "."; width: auto; height: auto; border: 0; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .form-option-add {
    min-height: 28px; padding: 0 8px; border: 0; border-radius: var(--r-control); background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
  }
  .form-option-add { margin-inline-start: 24px; }
  .form-add-row {
    display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px;
    > strong { grid-column: 1 / -1; font-size: 13px; font-weight: 500; }
    > .form-add-type { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  }
  @container plugin-stage (max-width: 679px) {
    .form-add-row { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  .form-prompt:has([data-form-ai-prompt]:placeholder-shown) [data-form-generate] { display: none; }

  .form-assist { display: grid; gap: 12px; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft); }
  .form-prompt { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; > .mw-btn { flex: none; } > .form-field { flex: 1 1 16rem; min-width: min(100%, 16rem); } }
  .form-assist-reason { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .form-field { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--muted); }

  /* Trying it, here and on the fill page. */
  [data-form-preview], .form-fill-fields { display: grid; gap: 28px; }
  :is([data-form-preview], .form-fill-fields) .form-field {
    gap: 8px;
    > :first-child { color: var(--ink); font-size: 15px; line-height: 1.5; font-weight: var(--weight-control, 500); white-space: pre-wrap; overflow-wrap: anywhere; }
    > :is(.mw-input, .mw-select, .mw-select-picker) { inline-size: min(100%, 30rem); }
    > .mw-date-wrap { align-self: start; inline-size: min(100%, 14rem); > .mw-input { inline-size: 100%; } }
  }
  .form-preview-options { display: grid; gap: 2px; }
  .form-preview-rating { display: flex; flex-wrap: wrap; gap: 4px; }
  .form-preview-option {
    display: flex; align-items: center; gap: 8px; min-height: 32px; margin-inline: -8px; padding: 4px 8px; border-radius: var(--r-control); cursor: pointer;
    color: var(--ink); font-size: 13px; font-weight: 400; transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover, &:has(:focus-visible) { background: var(--nav-hover); }
  }
  .form-preview-rating { margin-inline-start: -8px; .form-preview-option { margin-inline: 0 4px; } }
  .form-preview-empty { margin: 0; font-size: 13px; color: var(--muted); }
  .form-actions { display: flex; gap: 8px; &:has([data-form-submit][hidden]) { display: none; } }

  .form-results-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
  [data-form-result-summary] { margin: 0; font-size: 20px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); font-variant-numeric: tabular-nums; }
  .form-results-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .form-table { display: grid; gap: 8px; padding-block: 16px; box-shadow: inset 0 1px 0 var(--hairline, var(--line)), inset 0 -1px 0 var(--hairline, var(--line)); font-size: 13px; color: var(--ink-soft);
    > h2 { margin: 0; font-size: 14px; font-weight: var(--weight-control, 500); color: var(--ink); }
    p { margin: 0; line-height: 1.65; }
    .mw-btn { width: auto; flex: none; }
  }
  .form-table[hidden] { display: none; }
  .form-table-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-height: 24px;
    > label { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
    > label[hidden] { display: none; }
    :is(.mw-select, .mw-select-picker) { width: auto; min-width: 10rem; max-width: min(100%, 20rem); }
  }
  .form-results-empty { margin: 0; max-inline-size: 40em; font-size: 13px; line-height: 1.75; color: var(--muted); }
  .form-result-stats { display: grid; gap: 32px; &:empty { display: none; } }
  .form-stats-origin { margin: -16px 0 -8px; color: var(--muted); font-size: 12px; }
  .form-stat { min-width: 0; > strong { display: block; } > .mw-share__total { margin-block-start: 4px; } }
  .form-stat > .mw-chart { inline-size: 100%; }
  .form-stat :is(strong, figcaption) { overflow-wrap: anywhere; font-size: 15px; line-height: 20px; font-weight: var(--weight-title, 600); }
  .form-stat .mw-share__rows li > strong { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  .form-bars__rows {
    display: grid; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px;
    > li { display: grid; grid-template-columns: minmax(0, 12rem) minmax(0, 1fr) minmax(3.5rem, max-content) 44px; gap: 4px 12px; align-items: center; min-height: 36px; padding-block: 6px; }
    > li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
    .mw-num { color: var(--ink); font-weight: var(--weight-control, 500); text-align: end; white-space: nowrap; }
    strong.mw-num { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  }
  .form-bars__name { min-width: 0; overflow-wrap: anywhere; }
  .form-bars__track { height: 8px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 6%, var(--paper)); overflow: hidden; > i { display: block; height: 100%; border-radius: 4px; background: var(--ink); } }
  .form-stat-texts {
    display: grid; margin: 8px 0 0; padding: 0; list-style: none; color: var(--ink); font-size: 13px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere;
    > li { padding: 8px 0; } > li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  }
  .form-result-details > summary {
    display: inline-flex; align-items: center; gap: 4px; min-height: 28px; cursor: pointer; list-style: none; color: var(--ink-soft); font-size: 13px;
    &::-webkit-details-marker { display: none; }
    svg { width: 14px; height: 14px; color: var(--muted); transition: transform var(--dur-move) var(--ease-quint); }
  }
  .form-result-details:not([open]) > summary svg { transform: rotate(-90deg); }
  [data-form-result-list] { display: grid; }
  .form-result {
    display: grid; gap: 8px; padding: 16px 0; box-shadow: inset 0 1px 0 var(--hairline, var(--line));
    strong { font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); }
    p { display: grid; grid-template-columns: minmax(0, 14rem) minmax(0, 1fr); gap: 2px 16px; margin: 0; font-size: 13px; line-height: 1.6; }
    p span { overflow-wrap: anywhere; min-width: 0; }
    p span:first-child { color: var(--muted); }
    p span:last-child { color: var(--ink); white-space: pre-wrap; }
  }

  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }

  .form-fill-page {
    box-sizing: border-box; inset: 0; inline-size: 100%; block-size: 100%; max-inline-size: none; max-block-size: none; margin: 0; border: 0; overflow: auto;
    padding: 48px 16px; background: var(--page, var(--canvas)); color: var(--ink);
  }
  .form-fill-sheet { display: grid; gap: 16px; box-sizing: border-box; max-width: 640px; margin: 0 auto; padding: 32px; border-radius: var(--r-sheet); background: var(--paper); box-shadow: var(--lift-2); }
  .form-fill-sheet h1 { margin: 0; font-size: 24px; line-height: 1.3; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
  .form-fill-kicker, .form-fill-lede { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .form-fill-lede { font-size: 13px; white-space: pre-wrap; }
  .form-fill-fields { padding-block: 8px; }
  /* A title, description or question of any length wraps inside the sheet instead of widening it. */
  .form-fill-sheet h1, .form-fill-lede, .form-fill-fields .form-field > :first-child { overflow-wrap: anywhere; min-width: 0; white-space: pre-wrap; }
  .form-fill-error { margin: 0; color: var(--red); font-size: 13px; &:empty { display: none; } }
  .form-fill-actions { display: flex; justify-content: space-between; gap: 8px; }

  /* By the pane's width, not the window's: a form beside another page is as narrow as one on a phone. */
  @container plugin-stage (max-width: 679px) {
    body.immersive-workbench [data-form-rows]:is(*, [data-has-fixed]) .mw-stage-entry { grid-template-columns: minmax(0, 1fr) max-content; }
    [data-form-rows] .mw-stage-entry > :is(.plugin-stage-fact, .plugin-stage-meta, .mw-entry-status ~ .mw-entry-status) { display: none; }
    /* What is open and its menu on the first line; the views and the one main action on the second. */
    [data-form-stage-workspace] > .plugin-stage-detail-bar {
      > .plugin-stage-about { flex-basis: calc(100% - 104px); }
      > .plugin-stage-more { order: 1; }
      > .form-tabs { order: 2; margin-left: 0; }
      > .mw-btn--primary { order: 3; margin-left: auto; }
    }
    .form-workspace { padding: 16px 16px 40px; }
    .form-status-note { inline-size: calc(100% - 32px); }
    .form-question { grid-template-columns: 20px minmax(0, 11rem) auto minmax(max-content, 1fr); }
    .form-question > [data-question-title] { grid-column: 2 / -1; }
    .form-question > :is(.mw-select, .mw-select-picker, label, .form-question-move) { grid-row: 2; }
    .form-question > :is(.mw-select, .mw-select-picker) { grid-column: 1 / 3; }
    .form-question > label { grid-column: 3; }
    .form-question-move { grid-column: 4; justify-self: end; }
    .form-bars__rows > li { grid-template-columns: minmax(0, 1fr) max-content 44px; }
    .form-bars__track { grid-column: 1 / -1; grid-row: 2; }
    .form-result p { grid-template-columns: minmax(0, 1fr); }
  }
  @media (pointer: coarse) {
    .form-option-add, .form-preview-option { min-height: 44px; min-width: 44px; }
    .form-identity :is(.form-title, .form-description), .form-question .mw-btn, .form-question > label { min-height: 44px; }
    .form-assist-reason a { display: inline-flex; align-items: center; min-height: 44px; }
    .form-question .mw-btn { min-width: 44px; }
    .form-identity .form-description, .form-question [data-question-title], .form-option-row .mw-input { font-size: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-form-pane]:not([hidden]) { animation: none; }
    .form-question-move, .form-option-row > .mw-btn, .form-option-add, .form-preview-option, .form-result-details > summary svg { transition: none; }
  }
`;

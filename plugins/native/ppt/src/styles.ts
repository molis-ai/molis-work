import { RECORD_LIST_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

import { SLIDE_STYLES } from "./slide-styles.js";

export const PPT_STYLES = `${RECORD_LIST_STYLES}
  ${SLIDE_STYLES}
  /* Use the workbench colours until the deck supplies its own palette. */
  [data-ppt=workbench] {
    --plugin-tint: var(--ink-soft);
    --ppt-bg: var(--paper); --ppt-ink: var(--ink); --ppt-accent: var(--accent);
  }
  /* The facts of a row stand under each other from deck to deck: what it is about, how many slides, when, the fixed version. */
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench [data-ppt-rows] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 4.5rem 4.5rem; }
    body.immersive-workbench [data-ppt-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 4.5rem 4.5rem 7rem; }
  }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }
  [data-ppt-stage-workspace] .plugin-stage-more-actions {
    width: max-content; max-width: min(20rem, calc(100cqi - 40px));
    > .mw-btn { white-space: normal; overflow-wrap: anywhere; text-align: start; }
  }

  [data-ppt-stage-workspace] > .plugin-stage-detail-bar {
    position: relative; z-index: 3; flex-wrap: wrap;
    > .plugin-stage-back { display: inline-flex; width: auto; gap: 4px; padding-inline: 6px; white-space: nowrap; font: inherit; font-size: 13px; }
    > .plugin-stage-back::after { content: ""; height: 14px; width: 1px; background: var(--line-strong); margin-inline-start: 6px; }
    > .plugin-stage-about { flex: 1 1 0; min-width: 0; }
    > .plugin-stage-about:has([data-mw-state="failed"]) { flex-wrap: wrap; }
    .ppt-name { display: grid; flex: 0 1 auto; min-width: min(6em, 100%); max-width: 100%; font-size: 14px; line-height: 1.5; padding: 3px; }
    .ppt-name > * { grid-area: 1 / 1; min-width: 0; padding: 3px 5px; border: 0; }
    .ppt-name span { visibility: hidden; }
    .ppt-name input {
      font: inherit; width: 100%; box-sizing: border-box; text-overflow: ellipsis; color: inherit; background: transparent; border-radius: var(--r-control);
      &:hover { background-color: var(--nav-hover); }
      &:focus-visible { outline: var(--focus-stroke); }
    }
    [data-ppt-editor-status] {
      flex: none; white-space: nowrap;
      &:empty { display: none; }
      &[data-mw-state="failed"] { flex: 0 1 auto; max-width: 100%; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
      .mw-btn--link { min-height: 0; margin-inline-start: 6px; padding: 0; }
    }
    @container plugin-stage (max-width: 540px) {
      gap: 3px;
      > .plugin-stage-back::after, .ppt-export-menu > summary span { display: none; }
      [data-ppt-editor-status]:not([data-mw-state="failed"]) { display: none; }
      .ppt-export-menu > summary { padding-inline: 6px; min-width: var(--compact-h); border-color: transparent; }
      > .plugin-stage-more { position: static; }
      .plugin-stage-more-actions { right: 12px; }
      [data-stage-new] & {
        > .plugin-stage-back span { display: none; }
        > .plugin-stage-about { order: 1; flex: 1 0 100%; }
        > .ppt-export-menu { margin-inline-start: auto; }
        > :is([data-ppt-present], [data-stage-discard-new]) { padding-inline: 5px; }
      }
    }
    @container plugin-stage (370px < width <= 540px) { > .plugin-stage-back span { display: none; } }
    @container plugin-stage (max-width: 370px) {
      > .plugin-stage-about { order: 1; flex: 1 0 100%; }
      .ppt-export-menu { margin-inline-start: auto; }
    }
  }
  [data-ppt-stage-workspace] summary { list-style: none; cursor: pointer; &::-webkit-details-marker { display: none; } }
  .ppt-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); &.is-error { color: var(--red); } }
  .ppt-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2)); overflow-wrap: anywhere; }
  .ppt-workspace {
    flex: 1; min-height: 0; overflow: auto; padding-block-end: 32px;
    padding-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2));
    --control-h: var(--compact-h);
  }
  .ppt-meta { display: flex; gap: 8px; align-items: start; padding-top: 4px; textarea { flex: 1; min-width: 0; } }
  .ppt-field { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }
  .ppt-tools, .ppt-slides-head { display: flex; align-items: center; min-height: 54px; gap: 4px; font-size: 13px; color: var(--muted); }
  .ppt-tools { position: relative; z-index: 2; flex-wrap: wrap; gap: 6px; }
  .ppt-tools > *, .ppt-tools summary { flex: none; }
  .ppt-tools [data-ppt-outline-open] { margin-inline-end: 8px; position: relative; }
  .ppt-tools [data-ppt-outline-open]::after { content: ""; position: absolute; right: -8px; height: 14px; width: 1px; background: var(--line-strong); }
  .ppt-slide-editor .ppt-page-menu { margin-inline-start: auto; }
  .ppt-colors {
    position: absolute; top: 100%; right: 0; box-sizing: border-box; max-width: 100%; width: 380px; padding: 16px;
    display: grid; gap: 16px; max-height: 55vh; overflow: auto; font-size: 12px; color: var(--muted);
    border: 1px solid var(--line); border-radius: var(--r-card); background: var(--popover); box-shadow: var(--shadow-float, 0 8px 24px color-mix(in srgb, var(--ink) 10%, transparent));
  }
  .ppt-themes {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; border-bottom: 1px solid var(--line); padding-bottom: 10px;
    .mw-btn { justify-content: start; }
    span { width: 16px; height: 16px; border-radius: 50%; background: var(--theme); border: 4px solid var(--ground); box-shadow: 0 0 0 1px var(--line); }
    svg { margin-inline-start: auto; }
    [aria-pressed=false] svg { visibility: hidden; }
  }
  .ppt-color-field { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .ppt-swatches { display: flex; flex-wrap: wrap; gap: 8px; }
  .ppt-swatch {
    display: grid; place-items: center; box-sizing: border-box; width: 32px; height: 32px; padding: 0; cursor: pointer;
    border: 1px solid color-mix(in srgb, var(--ink) 18%, transparent); border-radius: var(--r-control); background: var(--swatch);
    transition: box-shadow var(--dur-hover) var(--ease-quint);
    /* The tick is black or white, whichever the color under it lets through. */
    svg { width: 16px; height: 16px; color: oklch(from var(--swatch) clamp(0, calc((.65 - l) * 1000), 1) 0 0); opacity: 0; }
    &:hover { box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 12%, transparent); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[aria-checked="true"] { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--ink); svg { opacity: 1; } }
  }
  @container plugin-stage (max-width: 760px) { .ppt-swatch { width: 44px; height: 44px; } }
  @media (pointer: coarse) { .ppt-swatch { width: 44px; height: 44px; } }

  .ppt-split { display: grid; gap: 24px; grid-template-columns: clamp(132px, 18%, 188px) minmax(0, 1fr); align-items: start; > * { min-width: 0; } }
  .ppt-slides { position: sticky; top: 0; border-inline-end: 1px solid var(--line); padding-inline-end: 12px; }
  .ppt-slides-head { padding-inline-start: 4px; strong { font-weight: var(--weight-control, 500); } span { font-size: 12px; } button { margin-inline-start: auto; } }
  [data-ppt-slide-list] { display: grid; gap: 14px; padding: 4px 5px 16px 0; max-height: max(160px, calc(100vh - 138px)); overflow: auto; overscroll-behavior: contain; }
  .ppt-slide-row { position: relative; min-width: 0; }
  [data-slide-select] {
    position: relative; display: grid; grid-template-columns: 1.5em minmax(0, 1fr); align-items: start; gap: 6px; min-height: 32px; width: 100%;
    padding: 0; border: 0; border-radius: 3px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
    &:hover .ppt-thumb { outline: 1px solid var(--line-strong); outline-offset: 2px; }
    &[aria-current] { color: var(--accent); font-weight: var(--weight-title, 600); }
    &[aria-current] .ppt-thumb { outline: 2px solid var(--accent); outline-offset: 2px; }
  }
  .ppt-slide-row > [data-slide-remove] { position: absolute; top: 0; right: 0; background: var(--paper); opacity: 0; pointer-events: none; }
  .ppt-slide-row:is(:hover, :focus-within) > [data-slide-remove] { opacity: 1; pointer-events: auto; }
  @media (hover: none) { .ppt-slide-row > [data-slide-remove] { display: none; } }
  .ppt-slide-index { line-height: 1.45; font-variant-numeric: tabular-nums; }
  .ppt-slide-title { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .ppt-slide-copy, .ppt-slide-fresh { grid-column: 1 / -1; overflow-wrap: anywhere; font-size: 11px; }
  .ppt-slide-row.is-selected .ppt-slide-fresh { display: none; }
  .ppt-thumb { border-radius: 3px; box-shadow: 0 0 0 1px var(--line); font-weight: normal; }
  @container plugin-stage (max-width: 680px) {
    .ppt-split { grid-template-columns: minmax(0, 1fr); gap: 0; }
    .ppt-slides { position: static; display: flex; align-items: center; gap: 8px; border: 0; padding: 0; }
    .ppt-slides-head { order: 1; padding: 0; :is(strong, span) { display: none; } }
    [data-ppt-slide-list] { display: flex; gap: 12px; flex: 1; padding: 6px 5px 2px; max-height: none; }
    .ppt-slide-row { flex: 0 0 80px; }
    [data-slide-select] { grid-template-columns: minmax(0, 1fr); }
    .ppt-slide-index { grid-row: 2; font-size: 11px; }
    .ppt-tools { min-height: 46px; }
  }
  @container plugin-stage (max-width: 540px) {
    .ppt-tools { gap: 2px; }
    .ppt-tools [data-ppt-outline-open]::after { right: -6px; }
    .ppt-tools .mw-btn.ppt-media { min-width: max(36px, var(--compact-h)); padding-inline: 6px; border-color: transparent; span { display: none; } }
  }
  @container plugin-stage (max-width: 370px) {
    .ppt-tools [data-ppt-outline-open].mw-btn { min-width: max(36px, var(--compact-h)); border-color: transparent; span { display: none; } }
    .ppt-tools .mw-btn { padding-inline: 5px; }
  }
  .ppt-visuals { display: grid; gap: 12px; min-width: 0; }
  .ppt-visual { display: grid; gap: 4px; min-width: 0; padding-top: 12px; > .mw-btn { justify-self: start; } &:empty { display: none; } }
  .ppt-visual-row { display: flex; align-items: center; gap: 4px; min-width: 0; > .mw-input { flex: 1; min-width: 0; } > .mw-btn { flex: none; } }
  .ppt-visual-row > .ppt-picture { flex: none; box-sizing: border-box; width: 56px; height: 36px; margin-inline-end: 4px; object-fit: contain; border: 1px solid var(--line); border-radius: var(--r-control); background: var(--paper); }
  .ppt-chart-origin { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .ppt-chart-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 28px; font-size: 12px; line-height: 1.6; color: var(--muted); p { margin: 0; flex: 1 1 14em; min-width: 0; overflow-wrap: anywhere; }
    &[data-ppt-chart-state="changed"] { color: var(--ink); } }
  .ppt-preview {
    position: relative; container-type: inline-size; aspect-ratio: 16 / 9; border-radius: var(--r-control); background: var(--ppt-bg);
    box-shadow: 0 0 0 1px var(--line), 0 3px 12px color-mix(in srgb, var(--ink) 5%, transparent);
    [data-ppt-surface], .ppt-card { position: absolute; inset: 0; border-radius: inherit; }
    .is-placeholder { opacity: .55; }
    > :is(input, textarea) {
      position: absolute; left: 6.875%; width: 86.25%; padding: 0; margin: 0; box-sizing: border-box;
      border: 0; resize: none; opacity: 0; background: var(--ppt-bg); color: var(--ppt-ink); font-family: inherit;
      &:focus { opacity: 1; outline: var(--focus-stroke); outline-offset: 3px; border-radius: 3px; }
      &::placeholder { color: inherit; opacity: .55; }
    }
    > input { top: 8.3%; height: 11%; color: var(--ppt-accent); font-size: 4.65cqi; line-height: 1.28; letter-spacing: .012em; font-weight: 680; }
    > textarea { top: 26.667%; height: 63.333%; font-size: 2.34cqi; line-height: 1.95; padding-inline: .45cqi; }
    &.has-visual > textarea { width: 35.4%; }
    &.has-visual:not(.has-words) > textarea:not(:focus), &.has-visual:not(.has-words) .ppt-card > p.is-placeholder { top: 90%; height: 8%; }
  }
  .ppt-inspect-image { padding: 0; border: 0; background: transparent; cursor: pointer; img { display: block; width: 100%; height: 100%; } }
  .ppt-inspect-image:is(:hover, :focus-visible) { outline: var(--focus-stroke); outline-offset: 2px; }
  .ppt-overflow { margin-block-start: 8px; }
  .ppt-notes {
    margin-top: 16px;
    summary { display: flex; align-items: center; gap: 6px; min-height: 28px; width: fit-content; font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink-soft); }
    summary svg { width: 15px; height: 15px; }
    &:not([open]) summary svg:last-child { transform: rotate(-90deg); }
    [data-ppt-slide-notes] {
      margin: 2px -7px 0; padding: 5px 6px; font-size: 14px; line-height: 1.75; width: calc(100% + 14px);
      min-height: 60px; max-height: none; overflow: hidden; background: transparent; color: var(--ink-soft);
      &:not(:focus) { border-color: transparent; box-shadow: none; }
      &:hover:not(:focus) { background: var(--nav-hover); }
    }
  }
  .ppt-present {
    --ppt-overlay: light-dark(var(--ink), var(--popover));
    position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; outline: none; cursor: pointer;
  }
  .ppt-present-frame { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; width: 100%; height: 100%; overflow: hidden; }
  .ppt-present-slide { width: 960px; height: 540px; transform: scale(var(--present-scale, 1)); }
  .ppt-present-notes { position: fixed; right: 16px; bottom: 56px; width: min(420px, calc(100vw - 32px)); max-height: 40vh; overflow: auto; padding: 12px 14px;
    background: color-mix(in srgb, var(--ppt-overlay) 92%, transparent); color: light-dark(var(--page), var(--ink)); border-radius: 10px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; cursor: default; }
  .ppt-present-bar {
    position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); padding: 4px 6px; border-radius: var(--r-control);
    display: flex; gap: 6px; align-items: center; background: color-mix(in srgb, var(--ppt-overlay) 86%, transparent);
    color: light-dark(var(--page), var(--ink)); font-size: 12px; white-space: nowrap; cursor: default;
    .mw-btn { color: inherit; }
  }
  .ppt-draft {
    margin: 0; padding-inline-start: 24px; font-size: 14px; line-height: 1.65; overflow-wrap: anywhere;
    > li { padding: 12px 0 12px 4px; white-space: pre-wrap; }
    > li + li { border-top: 1px solid var(--line); }
    li::marker, small { color: var(--muted); }
    strong, small { display: block; }
    small { font-size: 12px; margin-top: 6px; }
    ul { padding-inline-start: 18px; margin: 4px 0 0; }
  }

  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }

  .ppt-outline-dialog .ppt-outline-text { min-height: 200px; font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; line-height: 1.6; }
  .ppt-outline-modes { margin: 12px 0 8px; }
  .ppt-outline-dialog [data-ppt-outline-ai-reason] { margin: 0 0 8px; }
  .ppt-outline-dialog .form-error { color: var(--red); font-size: 12px; margin: 8px 0 0; }
  .ppt-outline-reply { display: block; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }

  .ppt-outline-sources { margin: 0 0 12px; }

  :is(.ppt-picture-dialog, .ppt-chart-dialog, .ppt-final-dialog) { .form-error { color: var(--red); font-size: 12px; margin: 8px 0 0; } .ppt-note { margin: 8px 0; } }
  .ppt-picture-computer { justify-self: start; margin-block-end: 8px; }
  .ppt-picture-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; max-height: 280px; overflow: auto; padding: 4px; }
  .ppt-picture-choice {
    display: grid; place-items: center; box-sizing: border-box; aspect-ratio: 4 / 3; padding: 4px; border: 1px solid var(--line); border-radius: var(--r-control); background: var(--paper); cursor: pointer;
    img { max-width: 100%; max-height: 100%; min-width: 0; min-height: 0; object-fit: contain; }
    &:hover { border-color: var(--line-strong); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[aria-checked="true"] { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--ink); }
  }
  .ppt-chart-choice { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 16px 12px; }
  .ppt-chart-preview:not(:empty) { padding: 16px; border: 1px solid var(--line); border-radius: var(--r-card); }
  .ppt-final-charts { display: grid; gap: 12px; }
  .ppt-outline-dialog [data-ppt-outline-page-note] { margin: 4px 0 8px; }
`;

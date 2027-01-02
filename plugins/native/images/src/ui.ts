import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_UI_CONTRIBUTION_ID } from "./manifest.js";

export const imagesUiContribution: UiPageContribution = definePrimaryPageContribution(IMAGES_UI_CONTRIBUTION_ID, "图片");

export const IMAGES_STYLES = `
  [data-images=workbench] {
    --plugin-tint: var(--ink);
  }
  [data-images-workspace] { --images-inset: var(--mw-form-insets, max(24px, (100% - var(--measure-form, 760px)) / 2)); }
  [data-images-workspace] > .plugin-stage-detail-bar {
    position: relative; z-index: 2; min-width: 0; flex-wrap: wrap; padding-block: 12px; padding-inline: var(--images-inset); gap: 4px 8px;
    .plugin-stage-back { display: inline-flex; justify-content: center; gap: 3px; width: auto; min-width: var(--compact-h); padding-inline: 3px 6px; font: inherit; font-size: 13px; }
    .images-tools, [data-images-actions], .images-original-actions { display: flex; align-items: center; gap: 6px; }
    .images-tools { margin-inline-start: auto; }
    [data-images-actions]:empty, [data-placement-slot]:empty { display: none; }
    [data-images-shelf].mw-btn--ghost:disabled { color: var(--ink-soft); opacity: 1; }
  }
  .images-note { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  .images-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--images-inset); }
  .images-history-failed:not(.mw-empty) { padding-block: 8px; .mw-empty__mark { display: none; } }

  /* A thumbnail identifies a record that has a picture. Tasks without one keep their state in a full row. */
  [data-images-rows] {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 18px; align-items: start; min-width: 0;
    .images-day { grid-column: 1 / -1; margin: 8px 0 -5px; font-size: 13px; font-weight: var(--weight-title); color: var(--muted); }
    [data-images-job] {
      min-width: 0; padding: 0; font: inherit; border: 0; background: none; text-align: start; cursor: pointer; color: var(--ink); border-radius: var(--r-control);
      &:hover strong { text-decoration: underline; text-underline-offset: 3px; }
      &:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
    }
  }
  .images-history-photo {
    display: grid; grid-template: 1fr auto / minmax(0, 1fr); gap: 8px; align-self: stretch;
    /* The preview sets a minimum height. A longer error can expand the entire row. */
    &::before { content: ""; grid-area: 1 / 1; width: 100%; aspect-ratio: 16 / 10; }
    .images-history-thumb { grid-area: 1 / 1; }
  }
  .images-history-thumb {
    position: relative; display: grid; place-items: center; overflow: hidden; width: 100%; border-radius: var(--r-control);
    color: var(--muted); background: var(--surface-soft);
    img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    > svg { position: absolute; width: 18px; height: 18px; }
    &:has(> .images-thumb-error) {
      grid-template-rows: 1fr auto;
      > [aria-hidden=true] { display: none; }
      .images-batch { position: static; place-self: end; margin: 0 8px 8px; }
    }
  }
  .images-thumb-error { padding: 6px; font-size: 12px; line-height: 1.4; text-align: center; overflow-wrap: anywhere; }
  .images-batch {
    position: absolute; inset-inline-end: 8px; bottom: 8px; display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; font-size: 12px;
    background: var(--action); color: var(--action-ink); border-radius: var(--r-control); svg { width: 13px; height: 13px; }
  }
  .images-history-copy {
    display: grid; gap: 3px; min-width: 0;
    > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { font-size: 15px; line-height: 1.55; font-weight: var(--weight-title); }
    small { font-size: 12px; line-height: 1.5; color: var(--muted); }
  }
  .images-history-task {
    grid-column: 1 / -1; display: flex; gap: 12px; align-items: center; min-height: 48px;
    .images-history-thumb { width: 42px; height: 42px; flex: none; }
    .images-history-copy { flex: 1; }
    .images-history-status { max-width: 34%; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
    .images-history-status:is([data-mw-state=interrupted], [data-mw-state=failed]) { color: var(--red); }
  }
  [data-images-older] { margin-block: 20px; }

  .images-workspace-body {
    flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 4px 48px; padding-inline: var(--images-inset);
  }
  [data-images-workspace]:has(.images-compose:not([hidden]) > .images-model-empty:not([hidden])) [data-images-manage] { display: none; }
  .images-compose {
    display: grid; gap: 20px;
    > * { min-width: 0; }
    h1 { margin: 6px 0 2px; font-size: 24px; line-height: 1.36; font-weight: var(--weight-title); letter-spacing: -.02em; }
  }
  .images-field {
    display: grid; grid-template-columns: 9em minmax(0, 1fr); align-items: start; gap: 8px 14px; min-width: 0;
    font-size: 14px; color: var(--ink);
    > span:first-child { font-weight: var(--weight-title); line-height: 1.5; padding-block-start: 4px; }
    > small { grid-column: 2; }
    small { color: var(--muted); font-size: 12px; line-height: 1.5; }
    &.images-description { grid-template-columns: minmax(0, 1fr); > span { padding: 0; } }
    :is(.mw-input, .mw-select, .mw-select-picker) { min-width: 0; width: min(100%, 22rem); }
  }
  .images-prompt.mw-textarea { width: 100%; min-height: 136px; max-height: 360px; font-size: 15px; line-height: 1.8; }
  .images-options { display: grid; gap: 8px; min-width: 0; }
  .images-choices {
    gap: 6px;
    .mw-choice__check { display: none; }
    .mw-choice {
      min-width: var(--compact-h); min-height: var(--compact-h); padding-inline: 9px; font-size: 13px; font-variant-numeric: tabular-nums;
      color: var(--muted); background: none; box-shadow: inset 0 0 0 1px var(--line); border-radius: var(--r-control);
      &:hover { color: var(--ink); background: var(--nav-hover); }
      &[aria-checked=true] { color: var(--ink); font-weight: var(--weight-title); box-shadow: inset 0 0 0 1.5px currentColor; }
    }
    .mw-choice__label { gap: 5px; }
    .mw-choice[style*="--shape-w"] .mw-choice__label::before { content: ""; box-sizing: border-box; flex: none; inline-size: var(--shape-w); block-size: var(--shape-h); border: 1.5px solid currentColor; border-radius: 2px; }
  }
  .images-model-empty {
    display: grid; justify-items: start; gap: 6px;
    strong { font-size: 15px; font-weight: var(--weight-title); color: var(--ink); }
    p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
  }
  .images-compose .mw-facts:not(dl) {
    margin: 4px 0 0; padding: 16px 0 0; border: 0; border-block-start: 1px solid var(--line); background: none; border-radius: 0;
    .mw-facts__heading { display: none; }
    .mw-fact-row { align-items: start; color: var(--muted); gap: 7px; line-height: 1.6; }
    .mw-fact-row__icon { width: 16px; background: none; color: inherit; }
  }

  .images-result {
    h2, figure, p { margin: 0; }
    h2 { font-size: 16px; font-weight: var(--weight-title); line-height: 1.5; }
    figure { padding-bottom: 14px; border-bottom: 1px solid var(--line); }
    figcaption { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
    .images-description { display: grid; gap: 9px; padding-top: 16px; > * { min-width: 0; } }
    .images-prompt { min-height: 84px; }
  }
  .images-heading, .images-caption-footer { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .images-caption-footer button, .images-heading [data-images-reuse] { margin-inline-start: auto; }
  .images-result-prompt { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 15px; line-height: 1.85; color: var(--ink); }
  .images-meta {
    --meta-gap: 20px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px var(--meta-gap); font-size: 12px; line-height: 1.6;
    font-variant-numeric: tabular-nums; color: var(--muted); overflow-wrap: anywhere;
    /* The divider sits in the gap and is clipped when its value starts a new line. */
    overflow: hidden;
    span { position: relative; }
    span + span::before { content: "·"; position: absolute; inset-inline-end: 100%; width: var(--meta-gap); text-align: center; }
    &.images-file { margin-inline-start: auto; span { white-space: nowrap; } }
  }
  .images-preview { display: grid; place-items: center; min-width: 0; }
  .images-enlarge {
    display: grid; place-items: center; position: relative; width: 100%; padding: 0; border: 0; border-radius: var(--r-control);
    cursor: zoom-in; background: var(--surface-soft); overflow: hidden; min-height: 44px;
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    > svg { position: absolute; bottom: 10px; inset-inline-end: 10px; box-sizing: border-box; width: 28px; height: 28px; padding: 6px; border-radius: 6px; color: var(--action-ink); background: color-mix(in srgb, var(--action) 80%, transparent); }
  }
  .images-result-image { width: 100%; min-width: 0; max-height: min(480px, 62vh); object-fit: contain; display: block; }
  .images-frames {
    display: flex; gap: 8px; flex-wrap: wrap; align-items: center;
    button { display: grid; place-items: center; padding: 2px; min-width: var(--compact-h); min-height: var(--compact-h); border: 0; border-radius: var(--r-control); background: none; cursor: pointer; }
    button[aria-pressed=true] { box-shadow: 0 0 0 1.5px var(--ink); }
    button:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
    img { display: block; width: 60px; height: 38px; object-fit: cover; border-radius: 5px; }
  }
  .images-status-panel {
    display: grid; justify-items: start; gap: 12px; padding: 36px 0; border-bottom: 1px solid var(--line);
    h2 { display: flex; align-items: center; gap: 10px; font-size: 21px; }
    .mw-spinner { display: grid; place-items: center; }
    p { font-size: 14px; line-height: 1.7; color: var(--muted); overflow-wrap: anywhere; }
  }

  [data-images-reuse] .images-reuse-short { display: none; }
  @container plugin-stage (max-width: 610px) {
    [data-images-workspace] > .plugin-stage-detail-bar {
      gap: 4px; padding-block: 8px;
      .plugin-stage-back { padding: 0; width: var(--compact-h); span { display: none; } }
      .images-tools, [data-images-actions], .images-original-actions { gap: 4px; }
      .images-download { width: var(--compact-h); padding-inline: 0; span { display: none; } }
      [data-images-reuse] { span { display: none; } .images-reuse-short { display: inline; } }
    }
    .images-field { grid-template-columns: minmax(0, 1fr); > small { grid-column: auto; } > span:first-child { padding: 0; } }
    .images-history-copy strong { font-size: 14px; }
    [data-images-rows] { gap: 14px 12px; }
    .images-frames { gap: 6px; img { width: 48px; height: 34px; } }
    .images-status-panel { padding-block: 24px; }
    .images-bytes { display: none; }
  }
  @container plugin-stage (max-width: 560px) {
    [data-images-workspace] { --images-inset: 16px; }
    .images-compose { gap: 16px; h1 { font-size: 22px; } }
    .images-result .images-description { padding-top: 12px; gap: 7px; }
  }
  @container plugin-stage (max-width: 410px) {
    [data-images-workspace] > .plugin-stage-detail-bar {
      padding-inline: 6px;
      &, .images-tools, [data-images-actions], .images-original-actions { gap: 2px; }
      :is([data-images-shelf], [data-images-reuse]) { padding-inline: 7px; }
    }
    .images-frames { gap: 5px; img { width: 40px; height: 32px; } }
    .images-meta { --meta-gap: 14px; }
    .images-meta.images-file { gap: 2px 5px; span + span::before { content: none; } }
    .images-history-task { gap: 8px; .images-history-thumb { width: 34px; height: 34px; } }
    .images-result figcaption { gap: 7px; }
  }
  @container plugin-stage (max-width: 355px) {
    [data-images-workspace] { --images-inset: 12px; }
    [data-images-workspace] > .plugin-stage-detail-bar {
      [data-images-reuse] { width: var(--compact-h); padding-inline: 0; .images-reuse-short { display: none; } }
      [data-images-shelf] svg { display: none; }
    }
  }
  @media (pointer: coarse) {
    .images-field :is(.mw-input, .mw-select), .images-prompt.mw-textarea { font-size: 16px; }
    .images-choices .mw-choice { border-block: 8px solid transparent; border-radius: var(--r-control) / 16px; background-clip: padding-box; }
  }
  @media (forced-colors: active) {
    .images-frames button[aria-pressed=true], .images-choices .mw-choice[aria-checked=true] { outline: 2px solid Highlight; outline-offset: -2px; }
  }
`;

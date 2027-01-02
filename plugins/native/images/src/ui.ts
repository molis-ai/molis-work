import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_UI_CONTRIBUTION_ID } from "./manifest.js";

export const imagesUiContribution: UiPageContribution = definePrimaryPageContribution(IMAGES_UI_CONTRIBUTION_ID, "图片");

export const IMAGES_STYLES = `
  [data-images=workbench] { --plugin-tint: var(--ink); }
  [data-images-workspace] > .plugin-stage-detail-bar { position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap; }
  .images-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  .images-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--mw-form-insets, max(24px, (100% - var(--measure-form)) / 2)); }

  /* The history: a picture is known by looking at it, so it is large enough to look at. */
  body.immersive-workbench [data-images=workbench] .images-history-row.mw-stage-entry { display: flex; width: 100%; height: auto; gap: 12px; min-height: 64px; padding: 8px; align-items: center; text-align: start; }
  .images-history-thumb { flex: none; width: 48px; height: 48px; object-fit: cover; border-radius: var(--r-control); background: var(--surface-soft); }
  .images-history-thumb-placeholder { display: grid; place-items: center; color: var(--muted); svg { width: 16px; height: 16px; } }
  .images-history-copy {
    display: grid; gap: 4px; min-width: 0; flex: 1;
    > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { font-size: 13px; line-height: 18px; font-weight: var(--weight-control, 500); }
    small { font-size: 12px; line-height: 16px; color: var(--muted); }
  }
  .images-history-failed:not(.mw-empty) { padding: 8px; .mw-empty__mark { display: none; } }

  .images-workspace-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 24px 48px; padding-inline: var(--mw-form-insets, max(24px, (100% - var(--measure-form)) / 2)); }
  [data-images-workspace]:has(.images-compose:not([hidden]) > .images-model-empty:not([hidden])) [data-images-manage] { display: none; }
  .images-compose { display: grid; gap: 24px; > * { min-width: 0; } }
  .images-field { display: grid; gap: 8px; min-width: 0; font-size: 12px; color: var(--ink-soft); small { color: var(--muted); font-size: 12px; line-height: 1.5; } }
  .images-prompt.mw-textarea { width: 100%; min-height: 168px; max-height: 360px; font-size: 13px; line-height: 1.7; }
  .images-parameters:not(:has(> .images-field:not([hidden]))) { display: none; }
  .images-parameters .mw-input, .images-field > .mw-select { inline-size: min(100%, 22rem); }
  .images-choices {
    gap: 6px;
    .mw-choice__check { display: none; }
    .mw-choice { min-width: 0; min-height: 32px; font-size: 12px; font-variant-numeric: tabular-nums; }
    .mw-choice[style*="--shape-w"] .mw-choice__label::before { content: ""; box-sizing: border-box; flex: none; inline-size: var(--shape-w); block-size: var(--shape-h); border: 1.5px solid currentColor; border-radius: 2px; opacity: .7; }
  }
  .images-model-empty {
    display: grid; justify-items: start; gap: 4px; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft);
    strong { font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
    p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
    .mw-btn { margin-block-start: 8px; }
  }
  .images-compose .mw-facts { margin: 0; }
  .images-submit-row { display: flex; }

  .images-result { display: grid; gap: 16px; > * { min-width: 0; margin: 0; } }
  .images-result-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; h2 { margin: 0; margin-inline-end: auto; font-size: 20px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; } }
  .images-result-meta { font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; .images-result-heading + & { margin-block-start: -8px; } }
  .images-result-prompt { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.7; color: var(--ink); }
  .images-current-text { max-block-size: min(30vh, 12em); overflow: auto; }
  .images-result figure { display: grid; gap: 8px; }
  .images-enlarge { display: block; justify-self: start; max-inline-size: 100%; padding: 0; border: 0; border-radius: var(--r-card); background: transparent; cursor: zoom-in; &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
  .images-result-image { display: block; max-inline-size: 100%; max-block-size: 62vh; object-fit: contain; border-radius: inherit; background: var(--surface-soft); }
  .images-result figcaption { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); > span { margin-inline-end: auto; } }
  .images-result > .mw-btn { justify-self: start; }
  .images-status-panel {
    display: grid; justify-items: start; gap: 8px; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft);
    p { margin: 0; font-size: 13px; line-height: 1.7; color: var(--ink); overflow-wrap: anywhere; }
    small { color: var(--muted); font-size: 12px; line-height: 1.6; }
    .mw-btn { margin-block-start: 8px; }
    &[data-status=failed] > p { color: var(--red); }
    /* Where the picture will be, in the shape asked for. */
    &[data-status=running] { box-sizing: border-box; place-content: center; justify-items: center; text-align: center; inline-size: min(100%, calc(62vh * (var(--shape, 1 / 1)))); min-block-size: 220px; aspect-ratio: var(--shape, auto); }
  }

  @container plugin-stage (max-width: 480px) { .images-result-heading h2 { flex-basis: 100%; } }
  @container plugin-stage (max-width: 760px) {
    .images-choices .mw-choice { min-height: 40px; }
    .images-field :is(.mw-input, .mw-select), .images-prompt.mw-textarea { font-size: 16px; }
    .images-submit-row > .mw-btn { flex: 1; }
  }
`;

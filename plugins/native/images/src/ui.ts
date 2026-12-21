import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { IMAGES_UI_CONTRIBUTION_ID } from "./manifest.js";

export const imagesUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: IMAGES_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "图片",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};

export const IMAGES_STYLES = `
  [data-images=workbench] { --plugin-tint: var(--ink); }
  [data-images-workspace] > .plugin-stage-detail-bar { position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap; }
  .images-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  .images-status-note { flex: none; inline-size: min(100% - 48px, var(--measure-form)); margin: 4px auto 8px; }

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

  .images-workspace-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 24px max(24px, calc((100% - var(--measure-form)) / 2)) 48px; }
  .images-compose { display: grid; gap: 24px; > * { min-width: 0; } }
  .images-field { display: grid; gap: 8px; min-width: 0; font-size: 12px; color: var(--ink-soft); small { color: var(--muted); font-size: 12px; line-height: 1.5; } }
  .images-field-label { display: block; margin-block-end: 8px; color: var(--ink-soft); font-size: 12px; }
  .images-prompt.mw-textarea { width: 100%; min-height: 168px; max-height: 360px; font-size: 13px; line-height: 1.7; }
  .images-parameters:not(:has(> .images-field:not([hidden]))) { display: none; }
  .images-parameters .mw-input { inline-size: min(100%, 22rem); }
  .images-choices {
    gap: 6px;
    .mw-choice__check { display: none; }
    .mw-choice { min-width: 0; min-height: 32px; font-size: 12px; font-variant-numeric: tabular-nums; }
    .mw-choice[style*="--shape-w"] .mw-choice__label::before { content: ""; box-sizing: border-box; flex: none; inline-size: var(--shape-w); block-size: var(--shape-h); border: 1.5px solid currentColor; border-radius: 2px; opacity: .7; }
  }
  .images-connection-empty {
    display: grid; justify-items: start; gap: 4px; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft);
    strong { font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
    p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
    .mw-btn { margin-block-start: 8px; }
  }
  .images-compose .mw-facts { margin: 0; }
  .images-submit-row { display: flex; }

  .images-service-menu { position: relative; inline-size: min(100%, 22rem); }
  .images-service-menu summary {
    justify-content: space-between; width: 100%; gap: 12px; list-style: none; cursor: pointer;
    &::-webkit-details-marker { display: none; }
    > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    svg { width: 14px; height: 14px; flex: none; }
  }
  .images-service-options { position: absolute; z-index: 15; inset: calc(100% + 4px) 0 auto; max-height: 240px; overflow: auto; padding: 4px; border: 1px solid var(--line); border-radius: var(--r-row); background: var(--paper); box-shadow: var(--lift-2, var(--control-shadow)); }
  .images-service-option {
    display: grid; justify-items: start; gap: 2px; width: 100%; min-width: 0; padding: 8px; border: 0; border-radius: var(--r-control); background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    &:is(:hover, [aria-pressed=true]) { background: var(--nav-hover); }
    small { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  }

  .images-result { display: grid; gap: 16px; > * { min-width: 0; margin: 0; } }
  .images-result-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; h2 { margin: 0; margin-inline-end: auto; font-size: 20px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; } }
  .images-result-meta { font-size: 12px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; .images-result-heading + & { margin-block-start: -8px; } }
  .images-result-prompt { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.7; color: var(--ink); }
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

  .images-actions, .images-protocols, .images-saved-connections { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  /* The saved services as a list, each with its own way to go. */
  .images-saved-connections { display: grid; gap: 2px; &:empty { display: none; } }
  .images-saved-connection {
    display: flex; align-items: center; gap: 4px;
    .mw-btn { border-color: transparent; background-color: transparent; box-shadow: none; &:hover { background-color: var(--nav-hover); } }
    .mw-btn:first-child { flex: 1; min-width: 0; justify-content: flex-start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mw-btn:last-child { color: var(--muted); &:hover { color: var(--red); } }
  }
  .images-protocols .mw-btn[aria-pressed=true], .images-saved-connection .mw-btn[aria-pressed=true] { background-color: var(--nav-active); color: var(--ink); }
  dialog.mw-dialog.images-connections-dialog { width: min(560px, calc(100vw - 24px)); max-height: calc(100dvh - 32px); padding: 0; }
  .images-connections-dialog > form { display: flex; flex-direction: column; max-height: calc(100dvh - 32px); }
  .images-dialog-header { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--line); h2 { margin: 0; font-size: 15px; font-weight: var(--weight-title); } }
  .images-dialog-body { display: flex; flex-direction: column; gap: 16px; min-height: 0; overflow: auto; padding: 16px 24px; }
  .images-help { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.65; }
  .images-connection-fields { display: flex; flex-direction: column; gap: 16px; min-width: 0; margin: 0; padding: 0; border: 0; legend { margin-bottom: 12px; padding: 0; font-size: 13px; color: var(--ink-soft); } }
  .images-advanced .mw-collapsible__body { display: flex; flex-direction: column; gap: 16px; padding-top: 8px; }
  .images-dialog-footer { display: flex; flex-direction: column; gap: 12px; flex: none; padding: 12px 24px 16px; border-top: 1px solid var(--line); .images-actions { justify-content: flex-end; } }
  :is(.images-service-option, .images-service-menu summary):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  @container plugin-stage (max-width: 480px) { .images-result-heading h2 { flex-basis: 100%; } }
  @container plugin-stage (max-width: 760px) {
    .images-service-option { min-height: 44px; }
    .images-choices .mw-choice { min-height: 40px; }
    .images-field .mw-input, .images-prompt.mw-textarea { font-size: 16px; }
    .images-submit-row > .mw-btn { flex: 1; }
    .images-dialog-body, .images-dialog-header, .images-dialog-footer { padding-inline: 16px; }
  }
`;

import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { PLACEMENT_LINE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LINGGUANG_PLUGIN_ID } from "./contract.js";

export const LINGGUANG_UI_CONTRIBUTION_ID = "io.molis.work.lingguang.ui.v1";

export const lingguangUiContribution: UiPageContribution = definePrimaryPageContribution(LINGGUANG_UI_CONTRIBUTION_ID, "灵光", {
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    // The same stage as a side panel tab: jot an idea down beside whatever else is open (specs/archive/side-panel).
    { surface_id: "side", target_slot_id: "workbench.side", format: "declarative-html" },
  ],
});

export const LINGGUANG_STYLES = `${PLACEMENT_LINE_STYLES}
  [data-work-surface="${LINGGUANG_PLUGIN_ID}"] { --plugin-tint: var(--ink-soft); }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }

  /* Keep the workbench's column. In a row the time belongs to the title, the outcome to the preview. */
  body.immersive-workbench .plugin-stage-shell[data-expanded="false"] > [data-lingguang="directory"].plugin-stage-list {
    padding-block-start: 0;
    > .mw-page-head { min-height: 56px; margin-bottom: 8px; padding-block: 8px; h1 { font-size: 21px; } }
    [data-mw-open-directory] { width: 160px; justify-content: start; color: var(--muted); border: 1px solid var(--line); font-weight: var(--weight-body); }
    > .mw-selection-bar { max-inline-size: 36rem; margin: 16px auto 0; }
    [data-lingguang-rows] .mw-stage-entry {
      height: auto; grid: auto auto / minmax(0, 1fr) auto; gap: 6px 12px; padding: 16px 0;
      border-bottom: 1px solid var(--line); border-radius: 0;
      &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
      &[aria-selected="true"] { background: var(--nav-active); }
      .mw-stage-leading strong { line-height: 24px; font-size: 15px; font-weight: var(--weight-title); }
      .plugin-stage-meta { display: block; grid-area: 1 / 2; justify-self: end; font-size: 13px; }
      .plugin-stage-fact { display: block; grid-area: 2 / 1; font-size: 14px; line-height: 22px; color: var(--ink-soft); }
      .mw-entry-status { grid-area: 2 / 2; padding: 0; font-size: 12px; justify-self: end; }
      &:has([data-lingguang-fate][hidden]) .plugin-stage-fact { grid-column-end: -1; }
      &:has(.plugin-stage-fact:empty):has([data-lingguang-fate][hidden]) { row-gap: 0; }
    }
    @container plugin-stage (max-width: 520px) {
      [data-mw-open-directory] { width: var(--compact-h); padding: 0; border: 0; justify-content: center; span { display: none; } }
      .mw-page-head { gap: 4px; }
      .mw-stage-entry { padding-block: 12px; }
    }
  }

  /* A note that stays until it is answered has its own line at the foot of the page: it never lies over what is being written. */
  .lingguang-note { margin: 0; padding: 8px 24px 12px; font-size: 12px; line-height: 1.6; text-align: center; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  body.immersive-workbench .plugin-stage-shell:has(> .lingguang-note:not([hidden])) {
    display: flex; flex-direction: column;
    > :is(.plugin-stage-list, .plugin-stage-workspace):not([hidden]) { position: relative; inset: auto; flex: 1; min-height: 0; height: auto; }
    > .lingguang-note { flex: none; }
  }

  [data-lingguang-stage-workspace] {
    --lg-edge: var(--mw-document-insets, max(24px, 50% - 350px));
    --control-h: var(--compact-h);
    > .plugin-stage-detail-bar {
      z-index: 3; position: relative; min-height: 57px; padding-inline: var(--lg-edge); gap: 8px; flex-wrap: wrap;
      .mw-btn, summary { min-height: var(--compact-h); padding-block: 0; font-size: 13px; }
      .mw-btn--icon-only { width: var(--compact-h); padding: 0; }
      > [data-lingguang-ask-toggle] { margin-inline-start: auto; }
      > details:last-child { margin-inline-end: -6px; }
      svg { width: 14px; height: 14px; }
      > .plugin-stage-back { display: flex; align-items: center; width: auto; padding: 0 6px; gap: 2px; font-size: 13px; font-weight: var(--weight-control); }
      > .plugin-stage-more[open] > .mw-btn--primary { background: var(--action-hover); }
    }
    .lingguang-steps {
      [data-lingguang-position] { border-color: transparent; }
      display: flex; align-items: center;
      &::before { content: ""; width: 1px; height: 14px; margin-inline: 0 6px; background: var(--line); }
      .mw-btn { padding: 0 4px; color: var(--muted); font-variant-numeric: tabular-nums; }
    }
  }
  .lingguang-reader { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scroll-padding-top: 54px; }
  .lingguang-heading { flex: none; min-width: 0; margin-inline: var(--lg-edge); padding-block-start: 14px; }
  .lingguang-reader :is(.lingguang-title, .lingguang-body) {
    display: block; width: 100%; min-width: 0; min-height: 1lh; max-height: none; overflow: hidden; resize: none; padding: 0; margin: 0;
    color: var(--ink); background: transparent; box-shadow: none; border: none; border-radius: 0;
  }
  .lingguang-reader :is(.lingguang-title, .lingguang-body):focus {
    background: transparent; box-shadow: -7px 0 0 -4px var(--paper), -10px 0 0 -5px var(--line); caret-color: var(--accent-strong);
  }
  .lingguang-heading :is(.lingguang-title, h1) { margin: 0; font-size: 28px; line-height: 1.4; font-weight: var(--weight-title); letter-spacing: -.02em; overflow-wrap: anywhere; }
  .lingguang-heading .lingguang-title::placeholder { color: var(--muted); }
  .lingguang-reader:has(.lingguang-chat[hidden]) .lingguang-heading [data-lingguang-editor-title],
  .lingguang-reader:has(.lingguang-editor[hidden]) .lingguang-title,
  [data-several] .lingguang-meta { display: none; }
  .lingguang-meta {
    display: flex; gap: 2px 14px; flex-wrap: wrap; align-items: center; margin-top: 10px; min-height: var(--compact-h); font-size: 13px; color: var(--muted);
    .lingguang-place {
      display: flex; align-items: center; min-width: 0; max-width: 100%; gap: 6px;
      [data-placement-slot]:empty + svg { display: none; }
      svg { order: -1; width: 15px; height: 15px; flex: none; }
    }
    [data-placement-slot] { min-width: 0; max-width: 100%; &:empty { display: none; } }
    .placement-bar { min-height: var(--compact-h); border: 0; padding: 0; }
    .placement-bar > .placement-bar-where { max-width: none; padding: 0; color: var(--muted); }
    .placement-bar > :is(.placement-bar-access, .placement-bar-links) { display: none; }
    [data-lingguang-save-status], .lingguang-saved { margin-inline-start: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
    [data-lingguang-save-status][data-mw-state="failed"] { max-width: 100%; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
    .lingguang-saved svg { width: 12px; height: 12px; padding: 1px; border: 1px solid currentColor; border-radius: 50%; color: var(--tone-done); }
    [data-lingguang-save-status]:is(:empty, [data-mw-state=saved]), [data-lingguang-save-status][data-mw-state]:not([data-mw-state=saved]) + .lingguang-saved { display: none; }
    .mw-btn--link { padding: 0; }
  }
  .lingguang-reader > .lingguang-views[data-view-switch] {
    position: sticky; top: 0; z-index: 1; flex: none; align-self: stretch; margin: 17px 0 9px;
    padding: 6px 0; padding-inline: var(--lg-edge); justify-content: flex-start; gap: 0; background: var(--paper);
    .mw-toggle { min-height: var(--compact-h); font-size: 14px; padding-inline: 12px; gap: 6px; }
    .mw-toggle:first-child { margin-inline-start: -12px; }
    .mw-num { margin-left: 6px; font-size: 12px; &:empty { display: none; } }
  }
  .lingguang-editor { flex: none; padding-inline: var(--lg-edge); padding-block-end: 40px; }
  .lingguang-editor .lingguang-body { min-height: 2lh; font-size: 16.5px; line-height: 1.82; }
  .lingguang-links:not(:empty) { display: grid; margin-top: 28px; padding-top: 12px; border-top: 1px solid var(--line); }
  .lingguang-link {
    display: grid; grid-template-columns: 72px 16px minmax(0, 1fr) auto 14px;
    min-height: max(40px, var(--compact-h)); align-items: center; gap: 8px; border: 0; padding: 0; background: none;
    text-align: start; font-size: 13px; line-height: 1.6; color: var(--muted); overflow-wrap: anywhere;
    svg { display: block; width: 14px; height: 14px; }
    .lingguang-link-name { font-size: 14px; font-weight: var(--weight-control); color: var(--ink); }
    .lingguang-owner { max-width: 8em; }
    &[data-workbench-item-id] { cursor: pointer; &:hover .lingguang-link-name { color: var(--accent-strong); } }
  }

  .lingguang-hint { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .lingguang-ask {
    max-height: calc(100dvh - 32px); overflow: auto;
    h2 { margin: 0; font-size: 18px; line-height: 1.4; }
    label { display: grid; gap: 8px; font-size: 13px; font-weight: var(--weight-control); }
    .mw-textarea { width: 100%; font-weight: var(--weight-body); resize: none; }
    .lingguang-attachment { display: flex; gap: 6px; align-items: center; font-size: 14px; overflow-wrap: anywhere; svg { flex: none; width: 16px; height: 16px; } }
    .lingguang-hint { margin-top: -8px; font-size: 13px; }
    .creative-confirm-actions { flex-wrap: wrap; }
    .mw-btn { min-height: var(--compact-h); padding-inline: 9px; font-size: 13px; }
    .mw-btn--ghost { border-color: transparent; }
  }

  .lingguang-chat { display: flex; flex-direction: column; flex: 1; min-height: 96px; }
  .lingguang-talk { display: flex; flex-direction: column; gap: 20px; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 0 16px; padding-inline: var(--lg-edge); }
  .lingguang-context {
    display: grid; gap: 12px; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft);
    &:empty { display: none; }
    article { display: grid; gap: 4px; }
    strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); }
  }
  .lingguang-context p, .lingguang-message p { margin: 0; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
  .lingguang-context p { color: var(--ink-soft); &:empty { display: none; } }
  [data-lingguang-messages] { display: flex; flex-direction: column; gap: 24px; &:empty { display: none; } }
  /* Nothing said yet: a word on where to begin, right above the line to write on. */
  .lingguang-talk-start { margin-block-start: auto; [data-lingguang-messages]:not(:empty) + & { display: none; } }
  .lingguang-message {
    display: grid; justify-items: start; gap: 4px;
    > strong { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: var(--weight-control); color: var(--accent-strong); svg { width: 15px; height: 15px; } }
    > p { color: var(--ink); font-size: 15px; }
    /* What the person said stands at their side of the page. */
    &[data-role="user"] { justify-items: end; > strong { position: absolute; clip-path: inset(50%); } > p { max-inline-size: 85%; padding: 8px 12px; border-radius: var(--r-card); background: var(--surface-soft); } }
    &.is-draft > p { color: var(--ink-soft); }
  }
  .lingguang-message .lingguang-reply-note {
    display: flex; align-items: baseline; gap: 8px; color: var(--ink-soft); font-size: 12px;
    &::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  }
  .lingguang-chat-form {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; flex: none;
    margin-inline: var(--lg-edge); margin-block: 8px 18px; padding: 7px 8px 7px 12px;
    border-radius: var(--r-card); border: 1px solid var(--line); box-shadow: var(--lift-1);
    &:focus-within { border-color: var(--control-ring); box-shadow: none; }
    @media (forced-colors: active) { &:focus-within { outline: var(--focus-stroke); } }
    > .lingguang-hint { grid-column: 1 / -1; overflow-wrap: anywhere; }
    .mw-textarea { min-height: var(--compact-h); max-height: min(200px, 28dvh); padding: 4px 0; line-height: 20px; border: 0; background: none; box-shadow: none; }
    .mw-textarea:focus { background: transparent; box-shadow: none; }
    .mw-btn { min-height: var(--compact-h); padding-block: 0; }
  }

  dialog.mw-dialog.creative-confirm { width: min(400px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p:not(.lingguang-hint) { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .lingguang-reading { display: flex; align-items: center; gap: 8px; .mw-spinner { flex: none; } }
  .lingguang-link-field { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }

  @container plugin-stage (max-width: 640px) {
    [data-lingguang-stage-workspace] {
      > .plugin-stage-detail-bar { min-height: 53px; gap: 4px; }
      > .plugin-stage-detail-bar > [data-lingguang-ask-toggle] { padding: 0; width: var(--compact-h); span { display: none; } }
    }
    .lingguang-heading { padding-block-start: 9px; }
    .lingguang-heading :is(.lingguang-title, h1) { font-size: 25px; }
    .creative-confirm-form.lingguang-ask { padding: 16px; }
  }
  @container plugin-stage (max-width: 525px) {
    [data-lingguang-stage-workspace] {
      --lg-edge: 18px;
      .lingguang-steps::before, .plugin-stage-back span { display: none; }
      .plugin-stage-detail-bar > .plugin-stage-back { width: var(--compact-h); justify-content: center; margin-left: -6px; }
    }
    .lingguang-heading :is(.lingguang-title, h1) { font-size: 23px; }
    .lingguang-meta { font-size: 12px; gap: 2px 10px; }
    .lingguang-editor .lingguang-body { font-size: 16px; line-height: 1.78; }
    .lingguang-link { grid-template-columns: 52px 16px minmax(0, 1fr) auto 14px; }
    .lingguang-link .lingguang-owner { max-width: 5em; }
    .lingguang-note { padding-inline: 16px; }
    .lingguang-context { overflow-wrap: anywhere; }
    [data-lingguang-stage-workspace] > .plugin-stage-detail-bar > .plugin-stage-more {
      position: static;
      > .plugin-stage-more-actions {
        top: calc(100% + 4px); max-height: min(300px, 100dvh - 100% - 12px); right: 12px;
        width: min(212px, 100% - 24px); min-width: 0; grid-template-columns: minmax(0, 1fr);
        > .mw-btn { min-width: 0; height: auto; white-space: normal; overflow-wrap: anywhere; text-align: start; }
      }
    }
  }
  @container plugin-stage (max-width: 378px) {
    [data-lingguang-stage-workspace] { --lg-edge: 15px; }
    .lingguang-link { grid-template-columns: 52px 16px minmax(0, 1fr) 14px; .lingguang-owner { display: none; } }
    .lingguang-steps [data-lingguang-position] { display: none; }
  }
  @media (pointer: coarse) {
    .lingguang-chat-form .mw-textarea { padding-block: 12px; font-size: 16px; }
    @container plugin-stage (max-width: 420px) {
      .lingguang-steps [data-lingguang-position] { display: none; }
    }
  }

  /* The side page keeps the conversation switch and all actions below the writing. */
  [data-lingguang-side] .mw-page-head {
    padding: 4px 12px 8px; justify-content: flex-end;
    > h1 { position: absolute; inline-size: 1px; block-size: 1px; clip-path: inset(50%); }
    .mw-page-head__actions { flex: 1; }
    .mw-page-head__actions > .mw-btn--primary { margin-inline-start: auto; }
  }
  [data-lingguang-side] [data-lingguang-empty] [data-lingguang-capture] { display: none; }
  [data-lingguang-side] [data-lingguang-stage-workspace] {
    --lg-edge: 15px;
    .lingguang-heading { display: grid; grid-template-columns: 22px minmax(0,1fr) auto; gap: 3px 6px; align-items: start; padding-top: 12px; }
    .lingguang-heading :is(.lingguang-title, h1) { font-size: 19px; }
    [data-lingguang-other-pane] { width: var(--compact-h); min-height: var(--compact-h); margin-inline-end: -6px; color: var(--muted); }
    &[data-several] [data-lingguang-other-pane] { display: none; }
    .lingguang-meta { grid-column: 1/-1; margin: 2px 0 16px; time { display: none; } }
    .lingguang-editor { padding-bottom: 16px; }
    .lingguang-editor .lingguang-body { font-size: 15px; line-height: 1.83; }
    > .plugin-stage-detail-bar {
      order: 2; min-height: 0; padding: 10px 0; margin: 0 15px; border-top: 1px solid var(--line); gap: 4px; box-shadow: none;
      .mw-toggle, > [data-lingguang-ask-toggle], > details > summary {
        min-height: var(--compact-h); padding: 0 5px; box-shadow: none; background: none; color: var(--ink); border: 0;
      }
      .mw-toggle { gap: 5px; margin-inline-start: -5px; font-size: 13px; }
      .mw-toggle > svg { margin-inline-end: 5px; }
      .mw-toggle.is-current, .mw-num, > [data-lingguang-ask-toggle] > span { display: none; }
      > [data-lingguang-ask-toggle] { width: var(--compact-h); }
      > .plugin-stage-more { position: static; }
      > .plugin-stage-more > .plugin-stage-more-actions { top: auto; bottom: calc(100% + 4px); right: 0; max-height: max(52px,100dvh - 100% - 16px); }
      :is(.mw-toggle, .mw-btn, summary):hover { background: var(--nav-hover); }
      &:not(:has([data-lingguang-one]:not([hidden]))) { display: none; }
    }
  }
`;

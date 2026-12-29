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

  /* The list: what it is, how it begins, where it went and when, under each other from spark to spark. */
  [data-lingguang-rows] [role="option"] {
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, 1px); }
    &[aria-selected="true"] { background: var(--nav-active); }
  }
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench .plugin-stage-shell:not([data-expanded="true"]) [data-lingguang-rows] .mw-stage-entry { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 6.5rem 4rem; }
    [data-lingguang-rows] .mw-stage-entry { .mw-entry-status { grid-column: 3; grid-row: 1; justify-self: start; } .plugin-stage-meta { grid-column: 4; grid-row: 1; justify-self: end; } }
  }
  [data-lingguang="directory"] > .mw-selection-bar { max-inline-size: 36rem; margin-inline: auto; margin-block-start: 16px; }

  /* A note that stays until it is answered has its own line at the foot of the page: it never lies over what is being written. */
  .lingguang-note { margin: 0; padding: 8px 24px 12px; font-size: 12px; line-height: 1.6; text-align: center; color: var(--muted); overflow-wrap: anywhere; &.is-error { color: var(--red); } }
  body.immersive-workbench .plugin-stage-shell:has(> .lingguang-note:not([hidden])) {
    display: flex; flex-direction: column;
    > :is(.plugin-stage-list, .plugin-stage-workspace):not([hidden]) { position: relative; inset: auto; flex: 1; min-height: 0; height: auto; }
    > .lingguang-note { flex: none; }
  }

  [data-lingguang-stage-workspace] > .plugin-stage-detail-bar { position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap; }
  .plugin-stage-detail-bar [data-lingguang-save-status] { flex: none; white-space: nowrap; .mw-btn--link { min-height: 0; margin-inline-start: 6px; padding: 0; } }
  .lingguang-views { flex: none; }
  [data-lingguang-stage-workspace] .plugin-stage-more > summary > svg { width: 14px; height: 14px; }

  /* Writing, talking and handing over share one reading column: going from one to the other never moves its edge. */
  .lingguang-editor, .lingguang-talk, .lingguang-chat-form, .lingguang-ask { --lingguang-edge: var(--mw-document-insets, max(24px, (100% - 46rem) / 2)); }
  .lingguang-hint { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .lingguang-ask {
    display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: end; gap: 8px; flex: none; padding-block: 8px 12px; padding-inline: var(--lingguang-edge);
    .mw-textarea { min-height: 36px; --fit-max: 160px; padding-block: 7px; line-height: 20px; }
    > .lingguang-hint { grid-column: 1 / -1; }
  }

  .lingguang-editor { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; padding-block: 24px 48px; padding-inline: var(--lingguang-edge); overflow: auto; overscroll-behavior: contain; }
  .lingguang-editor .mw-textarea {
    flex: none; width: calc(100% + 24px); margin-inline: -12px;
    /* Written straight onto the page; the field's own edge shows while it is being written in. */
    &:not(:focus) { border-color: transparent; background-color: transparent; box-shadow: none; }
  }
  .lingguang-editor .lingguang-title:hover:not(:focus) { background-color: var(--nav-hover); }
  .lingguang-editor .lingguang-title { min-height: 46px; --fit-max: 200px; padding: 8px 12px; font-size: 24px; font-weight: var(--weight-title, 600); letter-spacing: -.025em; line-height: 1.35; }
  .lingguang-editor .lingguang-body { flex: 1 0 auto; min-height: 12rem; max-height: none; padding: 12px; overflow: hidden; font-size: 15px; line-height: 1.85; color: var(--ink); }

  .lingguang-chat { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  .lingguang-talk { display: flex; flex-direction: column; gap: 24px; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 24px; padding-inline: var(--lingguang-edge); }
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
    > strong { font-size: 12px; font-weight: 400; color: var(--muted); }
    > p { color: var(--ink); font-size: 15px; }
    /* What the person said stands at their side of the page. */
    &[data-role="user"] { justify-items: end; > p { max-inline-size: 85%; padding: 8px 12px; border-radius: var(--r-card); background: var(--surface-soft); } }
    &.is-draft > p { color: var(--ink-soft); }
  }
  .lingguang-message .lingguang-reply-note {
    display: flex; align-items: baseline; gap: 8px; color: var(--ink-soft); font-size: 12px;
    &::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  }
  .lingguang-chat-form {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; flex: none; padding-block: 8px 24px; padding-inline: var(--lingguang-edge);
    > .lingguang-hint { grid-column: 1 / -1; overflow-wrap: anywhere; }
    .mw-textarea { min-height: 36px; --fit-max: 200px; padding-block: 7px; line-height: 20px; }
    .mw-btn { min-height: 36px; }
  }

  dialog.mw-dialog.creative-confirm { width: min(400px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p:not(.lingguang-hint) { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .lingguang-reading { display: flex; align-items: center; gap: 8px; .mw-spinner { flex: none; } }
  .lingguang-link-field { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }

  /* What is open and its menu on the first line; the two views and what to do with it on the second. */
  @container plugin-stage (max-width: 679px) {
    [data-lingguang-stage-workspace] > .plugin-stage-detail-bar {
      > .plugin-stage-about { flex-basis: calc(100% - 104px); }
      /* Either trigger can start a new row. Keep its right-aligned menu inside the pane. */
      > .plugin-stage-more { margin-inline-start: auto; }
      > .plugin-stage-more:not([data-lingguang-keep-group]) { order: 1; }
      > .lingguang-views { order: 2; margin-left: 0; }
      > [data-lingguang-ask-toggle] { order: 3; margin-left: auto; }
      > [data-lingguang-keep-group] { order: 4; }
    }
  }
  [data-lingguang-side] .mw-page-head {
    padding: 4px 12px 8px; justify-content: flex-end;
    > h1 { position: absolute; inline-size: 1px; block-size: 1px; clip-path: inset(50%); }
    .mw-page-head__actions { flex: 1; flex-wrap: wrap; }
    .mw-page-head__actions > .mw-btn--primary { margin-inline-start: auto; }
  }
  [data-lingguang-side] [data-lingguang-empty] [data-lingguang-capture] { display: none; }
  @container plugin-stage (max-width: 420px) {
    [data-lingguang-rows] .mw-stage-entry { padding-block: 10px; row-gap: 4px; }
    [data-lingguang-rows] .plugin-stage-meta { font-size: 12px; line-height: 1.5; }
    .lingguang-note { padding-inline: 16px; }
    .lingguang-context { overflow-wrap: anywhere; }
    .plugin-stage-detail-bar > [data-lingguang-ask-toggle] > span, .plugin-stage-detail-bar > [data-lingguang-keep-group] > summary > svg { display: none; }
    /* Either trigger can wrap to the start of a line. Anchor the menu to the bar instead of that short line. */
    [data-lingguang-stage-workspace] > .plugin-stage-detail-bar > .plugin-stage-more {
      position: static;
      > .plugin-stage-more-actions {
        /* Leave 16px below the menu. Even with a third header line, keep one full action in its scroller. */
        top: min(100% + 6px, 100dvh - 80px); max-height: clamp(64px, 100dvh - 100% - 22px, min(300px, 60dvh));
        right: 8px; width: min(212px, 100% - 16px); min-width: 0; grid-template-columns: minmax(0, 1fr);
        > .mw-btn { min-width: 0; height: auto; white-space: normal; overflow-wrap: anywhere; text-align: start; }
      }
    }
  }
  [data-lingguang-side] [data-lingguang-stage-workspace] {
    :is(.mw-btn,.mw-toggle,.plugin-stage-back,summary) { --control-h:var(--compact-h); min-height:var(--compact-h); }
    .lingguang-heading { display:grid; grid-template-columns:auto minmax(0,1fr); gap:3px 6px; align-items:center; padding:6px 14px 0; }
    .lingguang-heading .plugin-stage-back { margin-left:-6px; width:var(--compact-h); height:var(--compact-h); }
    .lingguang-title { font-size:19px; font-weight:var(--weight-title); padding-inline:0; min-width:0; width:100%; }
    .lingguang-title:not(:focus) { border-color:transparent; background:transparent; box-shadow:none; }
    .lingguang-title::placeholder { font-size:15px; font-weight:var(--weight-body); color:var(--muted); }
    .plugin-stage-about { display:flex; grid-column:1/-1; gap:6px; min-width:0; flex-wrap:wrap; align-items:center; color:var(--muted); font-size:12px; }
    [data-placement-slot] { order:-1; min-width:0; max-width:100%; }
    .placement-bar { min-height:var(--compact-h); border:0; padding:0; }
    .placement-bar > .placement-bar-where { max-width:none; padding:0; color:var(--muted); }
    [data-lingguang-save-status]:empty, [data-lingguang-editor-title] { display:none; }
    &:has([data-lingguang-pane=chat]:not([hidden])) {
      .lingguang-title { display:none; }
      .plugin-stage-about { grid-column:2; }
      [data-lingguang-editor-title] { display:block; width:100%; margin:0; font-size:15px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
    }
    .lingguang-editor { padding-block:8px 16px; }
    .lingguang-editor .lingguang-body { padding-top:6px; font-size:15px; }
    > .plugin-stage-detail-bar {
      order:2; flex:none; padding:10px 0; margin:0 12px; border-top:1px solid var(--line); gap:4px; box-shadow:none;
      > .lingguang-views { padding:0; border:0; background:none; box-shadow:none; order:0; }
      .mw-toggle, > [data-lingguang-ask-toggle], > details > summary { min-height:var(--compact-h); padding:0 6px; box-shadow:none; background:none; border:0; }
      .mw-toggle svg { height:15px; width:15px; margin-right:4px; }
      .mw-toggle.is-current, > [data-lingguang-ask-toggle] > span { display:none; }
      > [data-lingguang-ask-toggle] { order:1; margin-left:auto; width:var(--compact-h); }
      > .plugin-stage-more { order:3; position:static; }
      > [data-lingguang-keep-group] { order:2; }
      > .plugin-stage-more > .plugin-stage-more-actions { top:auto; bottom:calc(100% + 4px); right:0; max-height:max(52px,100dvh - 100% - 16px); }
      :is(.mw-toggle, .mw-btn, summary):hover { background:var(--nav-hover); }
      &:not(:has([data-lingguang-one]:not([hidden]))) { display:none; }
    }
    .lingguang-ask { order:1; }
  }
  @container plugin-stage (max-width: 760px) {
    .lingguang-editor, .lingguang-talk, .lingguang-chat-form, .lingguang-ask { --lingguang-edge: 16px; }
    .lingguang-editor .lingguang-title { font-size: 20px; }
    .lingguang-editor .lingguang-body, .lingguang-chat-form .mw-textarea, .lingguang-ask .mw-textarea { font-size: 16px; }
    .lingguang-chat-form { .mw-textarea { min-height: 44px; padding-block: 11px; } }
    .lingguang-ask { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); > .mw-textarea { grid-column: 1 / -1; } }
  }
`;

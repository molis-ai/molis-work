import { PRESENTATION_FORM_STYLES } from "@molis-ai/molis-work-design-system";
import { FIRST_PAGE_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const PROJECT_HOME_STYLES = PRESENTATION_FORM_STYLES + FIRST_PAGE_STYLES + `
.surface-slot-body{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;background:var(--paper);color:var(--ink)}
.surface-slot-body>[data-framed-scroll]{overflow:auto;display:grid;align-content:start;gap:6px;padding-inline:4px}
.surface-slot-edge{display:flex;align-items:center;gap:6px;min-height:8px;padding-inline:4px}
.surface-slot-edge:not(:empty){padding-block:4px}
.assistant-attention-objects,.assistant-conversation-objects{display:grid;gap:6px;min-width:0}
.assistant-attention-objects:empty,.assistant-conversation-objects:empty{display:none}
  .immersive-plugin-stage > .immersive-home, .tab-pane-body > .immersive-home { padding: 0; min-block-size: 0; block-size: 100%; overflow: hidden; display: flex; flex-direction: column; position: relative; }
  /* The first page: one column to read and a margin of sources (the parts and their styles are the SDK's, FIRST_PAGE_STYLES). */
  .immersive-home .home-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 34px clamp(16px, 4vw, 40px) 48px; }
  /* Keep the reading column over the input even before sources arrive. Use the sheet's
     right edge so an open directory or side panel only moves it when it would be clipped. */
  :is(.tab-pane[data-at-start][data-at-end], .tab-workspace-panes[data-focused-only]) .immersive-home .home-scroll {
    --home-gutter: var(--frame-gap);
    --home-column: var(--work-line-width);
    padding-inline: clamp(var(--home-gutter), 100% + var(--stage-end) - (100vw + var(--home-column)) / 2, 100% - var(--home-column) - var(--home-gutter)) var(--home-gutter);
    /* The SDK puts sources in column 4 on wide pages and below the text in column 2 otherwise.
       Only create the gap and the margin when that fourth column is actually used. */
    & > .mw-first-page__grid { grid-template-columns: 0 minmax(0, var(--home-column)); grid-auto-columns: 56px 216px; }
    @media (max-width: 760px) {
      --home-column: 100%;
      padding-inline: max(0px, var(--phone-input-inset) - (100vw - 100%) / 2);
    }
  }
  /* The margin's holder is not a box of its own: what the view writes into it stands on the page's grid. */
  .immersive-home .home-margin { display: contents; }
  .home-read-state { margin: 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); min-block-size: 0; }
  .home-read-state:not(:empty) { margin-block-start: 12px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
  .home-read-state p { margin: 0; }
  .home-groups { min-inline-size: 0; }
  /* What was published to the project is something in it, though none of its own. */
  [data-has-references] .home-groups [data-home-group="start"] > .mw-first-page__facts { display: none; }
  .home-rows { display: grid; min-inline-size: 0; }
  .home-recent-row { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 12px; padding-block: 10px; }
  .home-recent-row time, .home-recent-row small { color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-recent-row small { display: block; margin-block-start: 3px; }
  .home-recent-row button { max-inline-size: 100%; text-align: start; overflow-wrap: anywhere; }
  @media (max-width: 480px) { .home-recent-row { grid-template-columns: 68px minmax(0, 1fr); gap: 8px; } }
  .home-row { min-inline-size: 0; }
  .home-row.mw-first-page__row > .mw-badge { margin-inline-start: 88px; }
  /* Why the page is arranged this way is one small line, its scope beside it, not a paragraph of its own. */
  .home-groups > .surface-correction-reason { margin-block-start: 10px; font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .home-groups > .surface-correction-reason > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: .1rem .7rem; min-inline-size: 0; }
  .home-rows:empty { display: none; }
  /* Arranging the page (batch 113 home cut 1): each block keeps its own content under one quiet line of controls. */
  .home-adjust-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-block: 14px 6px; }
  .home-block { margin-block-start: 14px; padding-block-start: 10px; border-block-start: 1px solid var(--line); min-inline-size: 0; }
  .home-block__head { display: flex; align-items: baseline; gap: 8px; }
  .home-block__head small { color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-block.is-hidden .home-block__head b { color: var(--muted); font-weight: 500; }
  .home-adjust { display: flex; flex-wrap: wrap; align-items: end; gap: 6px 10px; margin-block: 6px; }
  .home-adjust__field { display: grid; gap: 2px; color: var(--muted); font-size: var(--type-note-size, 12px); }
  .home-adjust__field .mw-input[type="number"] { inline-size: 6em; }
  .home-adjust__field--wide { flex-basis: 100%; }
  .home-text-block p { margin: 0 0 .5em; white-space: normal; overflow-wrap: anywhere; }
  .home-custom-block__slot { min-inline-size: 0; }
  .home-custom-block__frame { display: block; inline-size: 100%; min-block-size: 120px; border: 0; background: transparent; }
  [data-personal-tasks-body] > section > h3 { margin: .6rem 0 .2rem; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); font-weight: 600; }
  /* The first card: one question and its ways on. 「以后再说」 stands apart at the far end; narrow, the ways take a line each. */
  .home-first-run { margin-block-start: 22px; padding: 20px 22px 22px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); }
  .home-first-run h2 { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; text-wrap: balance; }
  .home-first-run > p { margin: 4px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .home-first-run__ways { display: flex; flex-wrap: wrap; gap: 8px; margin-block-start: 16px; }
  .home-first-run__ways > :last-child { margin-inline-start: auto; }
  .home-first-run > .home-first-run__error { margin-block-start: 10px; color: var(--red); }
  @container (max-width: 400px) {
    .home-first-run__ways { flex-direction: column; }
    .home-first-run__ways > :last-child { margin-inline-start: 0; }
  }
  /* 「记一句」: one raised field, its place and its files inside the same edge. The line grows with the words. */
  .jot { margin: 0; }
  .jot--line { margin-block: 18px 0; }
  .jot__row { display: flex; align-items: flex-end; gap: 4px; padding: 6px 8px 6px 16px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); transition: box-shadow var(--dur-hover) var(--ease-quint); }
  .jot__row:has(.jot__text:focus) { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent), var(--lift-2); }
  .jot .jot__text { display: block; box-sizing: border-box; flex: 1; inline-size: 100%; min-inline-size: 0; min-block-size: 38px; margin: 0; padding: 8px 0; border: 0; outline: 0; background: none; color: var(--ink); font: inherit; font-size: 15px; line-height: 22px; }
  /* The whole field says where the caret is. */
  body.immersive-workbench .jot .jot__text:focus-visible { outline: 0; }
  html[data-resolved-theme="dark"] .jot .jot__text { background: none; }
  .jot .jot__text::placeholder { color: var(--muted); }
  .jot[aria-busy="true"] .jot__text { color: var(--muted); }
  .jot .mw-select-picker { flex: none; inline-size: auto; max-inline-size: 45%; }
  .jot .mw-select-picker__trigger { min-block-size: 30px; margin-block: 4px; padding-inline: 8px 22px; border: 0; border-radius: var(--r-control); background-color: transparent; box-shadow: none; color: var(--ink-soft); font: inherit; font-size: 13px; font-weight: var(--weight-control, 500); white-space: nowrap; }
  .jot .mw-select-picker__trigger > span { overflow: hidden; text-overflow: ellipsis; }
  @media (hover: hover) and (pointer: fine) { .jot .mw-select-picker__trigger:hover { background-color: var(--nav-hover); color: var(--ink); } }
  .jot__row > .mw-btn { flex: none; margin-block: 4px; }
  @media (max-width: 760px), (pointer: coarse) {
    .jot .jot__text { min-block-size: 44px; padding-block: 11px; }
    .jot .mw-select-picker__trigger, .jot__row > .mw-btn { margin-block: 0; }
    .jot__row > .mw-btn { min-inline-size: 44px; min-block-size: 44px; }
  }
  .jot__note { margin: 6px 0 0; color: var(--muted); font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); overflow-wrap: anywhere; }
  /* The line under the home's field is kept open, so what is said there moves nothing below it. */
  .jot--line .jot__note { min-block-size: 1.6em; padding-inline: 16px; }
  .jot__note[data-tone="error"] { color: var(--red); }
  .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { cursor: pointer; }
  @media (max-width: 760px), (pointer: coarse) {
    [data-personal-tasks] > summary { min-block-size: 44px; align-content: center; }
    .home-row .mw-presentation__row-title:is([aria-haspopup], [role="button"]) { display: inline-flex; align-items: center; min-block-size: 44px; }
  }
  .home-row .mw-presentation__more { z-index: 1; }
  .home-row .mw-presentation__more[open] { z-index: 2; }
  .home-row:has(>.surface-correction-menu) { position: relative; }
  .surface-correction-menu { position: absolute; inset-block-start: .3rem; inset-inline-end: .35rem; }
  .home-row:has(>.surface-correction-menu) .mw-presentation__band,
  .home-row:has(>.surface-correction-menu) .mw-presentation--chip { padding-inline-end: 2.75rem; }
  .surface-correction-reason { display: flex; flex-wrap: wrap; gap: .35rem .65rem; align-items: center; justify-content: space-between; color: var(--muted); min-inline-size: 0; }
  /* The reason's words take the line's free space and wrap inside it, so the scope's menu stays on the line at the end:
     with its max-content width the reason pushed the menu to a second line at the left edge, where a right-aligned menu
     opened 120px off screen at 390px (overlay-placement VUX-29). */
  .surface-correction-reason > div:not(.surface-correction-recovery) { flex: 1 1 0; min-inline-size: 0; }
  .surface-correction-reason p { margin: 0; overflow-wrap: anywhere; }
  /* The scope is a note in the type scale, not the browser's small step (which lands on 10px). */
  .surface-correction-reason small { font-size: var(--type-note-size, 12px); line-height: var(--type-note-line-height, 1.6); }
  .surface-correction-recovery { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
  .discussion-display-defaults { display: flex; justify-content: flex-end; padding-inline: .5rem; }
  .home-peek { inline-size: min(100% - 2rem, 30rem); max-block-size: min(85dvh, 32rem); padding: 1rem; }
  .home-offers-controls { display: flex; flex-wrap: wrap; gap: .45em; }
  .home-offers-note { color: var(--muted); }
  .home-offers-result pre { overflow-wrap: anywhere; white-space: pre-wrap; }
  .home-peek__bar { display: flex; justify-content: end; margin-block-end: .4rem; }
  @media (max-width: 600px), (pointer: coarse) {
    .home-peek { inset: auto 0 0; margin: 0; inline-size: 100%; max-inline-size: none; max-block-size: 90dvh; border-radius: var(--r-sheet) var(--r-sheet) 0 0; }
  }
`;

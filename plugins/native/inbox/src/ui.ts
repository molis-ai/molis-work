import type { PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { UiContributionDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { INBOX_ORIGIN_SLOT } from "./identity.js";

export const INBOX_UI_CONTRIBUTION_ID = "io.molis.work.native.inbox.ui.v1";

export const inboxUiContribution = definePrimaryPageContribution(INBOX_UI_CONTRIBUTION_ID, "Inbox", {
  slots: [{ slot_id: INBOX_ORIGIN_SLOT, accepts: [], accepts_forms: ["card"], max: 1 }],
});

export const inboxUiDescriptor: UiContributionDeclaration = inboxUiContribution.descriptor;

export const inboxPresentation = {
  objects: [{
    kind: "inbox_entry",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" },
      { key: "origin", role: "origin" }, { key: "summary", role: "summary" }, { key: "judgment", role: "judgment" }],
    // Only open entries are shown (content-actions.ts); each state reads as on the Inbox page (待处理、处理中), not as the ring family's word.
    status: { field: "status", map: { open: { ring: "waiting", label: { key: "inbox.projection.open" } },
      in_progress: { ring: "running", label: { key: "inbox.projection.working" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at", "origin"] },
      card: { fields: ["title", "status", "updated_at", "origin", "summary", "judgment"] }, peek: { fields: ["title", "status", "updated_at", "origin", "summary", "judgment"] } },
    text: { lines: ["title", "status", "updated_at", "origin", "summary", "judgment"] },
  }],
  overview: { capability_id: "inbox.presentation.overview" },
} as const satisfies PresentationDeclaration;

/** Inbox-owned workbench styles served on demand at `/assets/molis-work-plugins/<plugin_uuid>.css` (PG-070, PEQ-08). */
export const INBOX_STYLES = `
  [data-inbox-workbench] { --plugin-tint: var(--ink-soft); }

  /* —— The list: the page's head over one multi-select listbox. —— */
  .inbox-partial { margin: 0; padding: 0 4px; font-size: 13px; color: var(--ink-soft); }
  .inbox-more .mw-menu__desc { overflow-wrap: anywhere; }

  .inbox-rows { display: flex; flex-direction: column; min-width: 0; }
  .inbox-row { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); align-items: center; column-gap: 2px; min-width: 0; border-radius: var(--r-row, 8px); cursor: pointer; }
  .inbox-row:hover { background: var(--nav-hover); }
  .inbox-row:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .inbox-row.is-current { background: var(--nav-active); }
  .inbox-row[aria-selected="true"] { background: var(--nav-active); box-shadow: inset 2px 0 0 var(--accent); }
  .inbox-done { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--faint); cursor: pointer; }
  .inbox-done:hover, .inbox-done:focus-visible { color: var(--ink); background: var(--nav-hover); }
  .inbox-done:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .inbox-done svg { width: 16px; height: 16px; }
  .inbox-done.is-done { color: var(--tone-done, var(--ink)); }
  /* The mark answers the press once; a redrawn row does not play it again. */
  .inbox-done.is-ticking > svg { animation: craft-done var(--dur-moment) var(--ease-spring); }
  .inbox-rows:not([data-selecting="true"]) [data-inbox-pick], .inbox-rows[data-selecting="true"] .inbox-done { display: none; }
  .inbox-row [data-inbox-pick] { justify-self: center; width: 16px; height: 16px; margin: 0; accent-color: var(--ink); cursor: pointer; }
  body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "meta trail" "title title"; align-items: center; gap: 3px 10px; width: auto; min-width: 0; height: auto; min-height: 44px; padding: 10px 8px; text-align: left; background: none; }
  .inbox-title { grid-area: title; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 15px; line-height: 1.55; font-weight: 500; color: var(--ink); }
  .inbox-row[data-dimmed] .inbox-title { color: var(--muted); font-weight: 400; }
  .inbox-meta { grid-area: meta; display: flex; align-items: center; gap: 2px 11px; min-width: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
  .inbox-source, .inbox-pending { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
  .inbox-source svg, .inbox-pending svg { flex: none; width: 13px; height: 13px; }
  .inbox-meta > span, .inbox-meta .inbox-source > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .inbox-trail { grid-area: trail; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px 8px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  /* The status is said by the view; only 「全部」 mixes them, so only there does a row say it was handled or ignored. */
  .inbox-closed-tag { display: none; }
  [data-inbox-showing="all"] .inbox-closed-tag { display: inline-flex; }
  /* The slot the frame draws its drag handle over (into a Goals work frame), in the gutter left of the row: shown while the row is
     pointed at or has the keyboard, and kept while the pointer is on the handle itself (page.ts). */
  .inbox-drag { position: absolute; top: 50%; left: -20px; width: 20px; height: 20px; transform: translateY(-50%); visibility: hidden; }
  .inbox-row:is(:hover, :focus-within, .is-handle) > .inbox-drag { visibility: visible; }

  /* The platform's centred empty state, in this page's column: it takes the room left under the views, not a whole page more. */
  body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] .inbox-list > .inbox-empty.mw-empty { flex: 1 0 auto; min-height: 0; padding: 64px 16px 32px; }
  .inbox-empty-acts { display: flex; flex-wrap: wrap; justify-content: center; }
  .inbox-empty-acts:not(:has(> :not([hidden]))) { display: none; }

  /* The foot of the list: the bar for the picked rows stays in view while the list scrolls and takes no room above the rows. */
  .inbox-dock { position: sticky; bottom: 8px; z-index: 5; display: flex; flex-direction: column; margin-top: auto; pointer-events: none; }
  .inbox-dock > * { pointer-events: auto; }
  .inbox-batch { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px 6px; padding: 8px 12px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-3); }
  .inbox-batch strong { font-weight: 500; font-size: 13px; margin-right: auto; }

  /* The workbench sets the pane width. The heading, actions and reading text share one measure within it. */
  .inbox-detail { container: inbox-detail / inline-size; }
  .inbox-reading { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
  .inbox-col { max-width: var(--measure-reading); margin-inline: clamp(20px, var(--mw-page-center, 50%) - var(--measure-reading)/2, 100% - var(--measure-reading) - 20px) 20px; overflow-wrap: anywhere; }
  .inbox-reading > .inbox-col { flex: none; padding: 15px 0 11px; }
  .inbox-bar, .inbox-actions, .inbox-nav, .inbox-pager { display: flex; align-items: center; }
  .inbox-bar { justify-content: space-between; flex-wrap: wrap; gap: 6px; min-height: var(--compact-h); color: var(--muted); }
  .inbox-bar .mw-btn { min-width: var(--compact-h); min-height: var(--compact-h); }
  .inbox-bar .mw-btn--icon-only { width: var(--compact-h); }
  .inbox-bar .inbox-back { margin-inline-start: -6px; padding-inline: 5px; gap: 4px; font-size: 13px; color: var(--muted); }
  .inbox-bar .mw-btn svg { flex: none; width: 16px; height: 16px; transform: none; }
  .inbox-pager { font-size: 12px; gap: 2px; }
  .inbox-pager::before { content: ""; width: 1px; height: 14px; margin-inline: 8px; background: var(--line-strong); }
  .inbox-pager .mw-btn:enabled { color: var(--muted); }
  .inbox-actions { flex-wrap: wrap; gap: 7px; margin-inline-start: auto; }
  .inbox-actions > .mw-btn { gap: 4px; font-size: 13px; }
  .inbox-actions > .mw-btn:not(.mw-btn--icon-only) { padding-inline: 9px; }
  .inbox-actions .inbox-ai > svg:last-child { width: 13px; height: 13px; }
  .inbox-action-status { margin: 10px 0 0; font-size: 13px; color: var(--ink-soft); }

  /* One scroll area keeps a long title with its message and leaves navigation and handling within reach. */
  .inbox-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .inbox-scroll > .inbox-col { padding: 18px 0 64px; }
  [data-inbox-workbench] .inbox-col > h1 { max-width: none; margin: 0; font-size: 24px; line-height: 1.42; font-weight: var(--weight-title, 600); color: var(--ink); overflow-wrap: anywhere; }
  .inbox-col > h1:focus { outline: none; }
  .inbox-col > h1:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: var(--r-control); }
  .inbox-kicker { display: flex; align-items: center; flex-wrap: wrap; gap: 1px 16px; min-width: 0; margin: 6px 0 20px; font-size: 13px; line-height: 1.5; color: var(--muted); font-variant-numeric: tabular-nums; }
  .inbox-kicker > :is(.inbox-source, time, .inbox-pending) { display: inline-flex; min-height: 30px; align-items: center; }
  .inbox-summary { margin: 0; white-space: pre-wrap; font-size: 16px; line-height: 1.76; color: var(--ink); }
  .inbox-no-preview { margin: 0; font-size: 14px; color: var(--muted); }
  .inbox-guidance { margin: 16px 0 0; font-size: 14px; line-height: 1.7; color: var(--ink-soft); }
  .inbox-source-line { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 20px; margin-top: 14px; font-size: 13px; color: var(--muted); }
  .inbox-source-line .mw-btn--link { gap: 4px; min-height: var(--compact-h); padding-inline: 0; font-size: inherit; color: var(--accent-strong); }
  .inbox-source-line svg { flex: none; width: 15px; height: 15px; }
  .inbox-source-line .mw-btn--link svg { transform: rotate(-45deg); }
  .inbox-source-tools { min-width: 0; }
  .inbox-source-tools > summary { display: flex; align-items: center; gap: 4px; width: fit-content; min-height: var(--compact-h); cursor: pointer; }
  .inbox-source-tools > summary::-webkit-details-marker { display: none; }
  .inbox-source-tools > summary:hover { color: var(--ink); }
  .inbox-source-tools:not([open]) > summary span:last-child, .inbox-source-tools[open] > summary span:first-of-type { display: none; }
  .inbox-source-tools[open] { flex-basis: 100%; }
  .inbox-source-tools[open] > summary svg { transform: rotate(180deg); }
  .inbox-origin { margin-top: 8px; }
  .inbox-next-suggestion { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 20px 0 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
  .inbox-next-suggestion small { color: var(--muted); }
  .inbox-next-suggestion .mw-btn--link { height: auto; padding: 0; }
  .inbox-results:empty { display: none; }
  .inbox-results { margin-top: 20px; }

  /* The frame's own width also covers a split pane with the directory open. */
  @container plugin-stage (max-width: 720px) {
    .inbox-row { grid-template-columns: 44px minmax(0, 1fr); }
    .inbox-done { width: 44px; height: 44px; }
    body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { padding-left: 2px; min-height: 44px; }
    .inbox-drag { display: none; }
    body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] .inbox-list > .inbox-empty.mw-empty { padding-top: 32px; }
  }
  @container inbox-detail (max-width: 680px) {
    .inbox-col { margin-inline: 16px; }
    .inbox-reading > .inbox-col { padding-block: 10px 8px; }
    .inbox-bar { gap: 3px; }
    .inbox-scroll > .inbox-col { padding-top: 13px; }
    .inbox-actions { gap: 4px; }
  }
  @container inbox-detail (max-width: 560px) {
    .inbox-back span, .inbox-pager::before { display: none; }
    .inbox-bar .inbox-back { width: var(--compact-h); padding: 0; }
    .inbox-pager > span { min-width: 36px; text-align: center; }
    .inbox-kicker { gap: 0 12px; font-size: 12px; margin: 5px 0 16px; }
    .inbox-kicker > :is(.inbox-source, time, .inbox-pending) { min-height: 25px; }
    [data-inbox-workbench] .inbox-col > h1 { font-size: 22px; }
    .inbox-source-line { gap: 2px 12px; }
    .inbox-actions > [data-inbox-more] { margin-inline-end: -6px; }
    .inbox-batch { gap: 3px; padding: 6px; }
    .inbox-batch .mw-btn { padding-inline: 7px; font-size: 13px; }
  }
  @container inbox-detail (max-width: 368px) {
    .inbox-actions > .mw-btn[data-inbox-action] > svg { display: none; }
    .inbox-actions > .mw-btn:not(.mw-btn--icon-only) { padding-inline: 5px; }
    .inbox-col { margin-inline: 12px; }
  }
  @media (max-height: 320px) {
    .inbox-reading { overflow: auto; }
    .inbox-scroll { flex: none; overflow: visible; }
    .inbox-reading > .inbox-col, .inbox-scroll > .inbox-col { padding-top: 4px; }
  }
  @media (pointer: coarse) {
    body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { min-height: 44px; }
    .inbox-reading .mw-btn, .inbox-source-tools > summary, .inbox-actions .mw-menu__item { min-width: 44px; min-height: 44px; }
    .inbox-row { grid-template-columns: 44px minmax(0, 1fr); }
    .inbox-done { width: 44px; height: 44px; }
    .inbox-drag { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .inbox-done.is-ticking > svg { animation: none; }
  }

  /* —— 「整理材料到「文档」」 —— */
  .inbox-compose-dialog header, .inbox-compose-dialog footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .inbox-compose-dialog h2, .inbox-compose-dialog p { margin: 0; }
  .inbox-compose-dialog h2 { font-size: 15px; font-weight: var(--weight-title, 600); }
  .inbox-compose-dialog .mw-form__body { grid-template-columns: minmax(0, 1fr); grid-auto-rows: max-content; gap: 8px; }
  .inbox-compose-dialog .mw-form__body > label { display: grid; gap: 8px; }
  .inbox-compose-dialog :is(.mw-input, .mw-textarea) { width: 100%; }
  .inbox-compose-dialog textarea.mw-textarea { max-height: max(8lh, 26dvh); }
  .inbox-compose-dialog textarea[name="title"] { min-height: var(--control-h, 32px); }
  .inbox-compose-dialog textarea[name="instructions"] { min-height: 5lh; }
  .inbox-compose-dialog fieldset { min-width: 0; overflow-wrap: anywhere; max-height: 230px; overflow: auto; border: 1px solid var(--line); border-radius: var(--r-row, 8px); padding: 4px 12px; }
  .inbox-compose-dialog fieldset label { display: flex; gap: 12px; padding: 4px 0; line-height: 1.5; }
  .inbox-compose-dialog fieldset input { flex: none; align-self: start; margin-top: 4px; }
  .inbox-compose-dialog [role=status] { color: var(--muted); font-size: 13px; }
  .inbox-compose-dialog :is([role=status], [data-inbox-drafts], [data-inbox-compose-results]):empty { display: none; }
  .inbox-compose-result { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; overflow-wrap: anywhere; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .inbox-compose-result > span { flex-basis: 100%; white-space: pre-wrap; }
  .inbox-compose-note { display: flex; align-items: baseline; gap: 8px; flex-basis: 100%; margin: 0; color: var(--ink-soft); font-size: 12px; }
  .inbox-compose-note::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  .inbox-compose-result button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
`;

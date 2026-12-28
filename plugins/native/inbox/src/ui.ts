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
  body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] > .inbox-list.plugin-stage-list { display: flex; flex-direction: column; gap: 10px; padding-bottom: 12px; }
  .inbox-list > .inbox-head { margin-block-end: 6px; }
  .inbox-views { display: flex; flex-wrap: nowrap; gap: 2px; max-width: 100%; overflow-x: auto; }
  .inbox-views .mw-toggle { flex: none; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  .inbox-views .mw-toggle small { font-size: 12px; color: var(--muted); }
  .inbox-views .mw-toggle.is-current small { color: var(--ink-soft); }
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
  body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title trail" "meta trail"; align-items: center; gap: 2px 10px; width: auto; min-width: 0; height: auto; min-height: 44px; padding: 7px 8px; text-align: left; background: none; }
  .inbox-title { grid-area: title; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 400; color: var(--ink); }
  .inbox-meta { grid-area: meta; display: flex; flex-wrap: wrap; gap: 2px 10px; min-width: 0; font-size: 12px; color: var(--muted); }
  .inbox-meta:empty { display: none; }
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
  .inbox-dock { position: sticky; bottom: 8px; z-index: 5; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: auto; pointer-events: none; }
  .inbox-dock > * { pointer-events: auto; }
  .inbox-batch { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 6px 8px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-3); }
  .inbox-batch strong { font-weight: 400; font-size: 13px; margin-right: 6px; }

  /* The workbench sets the pane width. The heading, actions and reading text share one measure within it. */
  .inbox-detail { container: inbox-detail / inline-size; }
  .inbox-reading { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; overscroll-behavior: contain; }
  .inbox-col { width: min(680px, 100% - 64px); margin-inline: auto; overflow-wrap: anywhere; }
  .inbox-reading > .inbox-col { flex: none; padding: 22px 0 12px; }
  .inbox-bar { display: flex; align-items: center; gap: 16px; min-height: 34px; color: var(--muted); }
  .inbox-bar .inbox-back, .inbox-actions .mw-btn--link, .inbox-source-line .mw-btn--link { gap: 4px; min-height: 34px; color: var(--muted); }
  .inbox-back, .inbox-pager { flex: none; }
  .inbox-kicker { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; margin: 0; font-size: 13px; line-height: 1.5; font-variant-numeric: tabular-nums; }
  .inbox-kicker strong { display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--ink-soft); font-weight: var(--weight-control); }
  .inbox-kicker strong::before { content: ""; width: 1px; height: 13px; margin-right: 8px; background: var(--line-strong); }
  .inbox-kicker svg { flex: none; width: 15px; height: 15px; }
  [data-inbox-provider]:empty { display: none; }
  [data-inbox-provider]::after { content: "/"; margin-left: 7px; color: var(--faint); }
  .inbox-pager { display: flex; align-items: center; gap: 2px; margin-left: auto; font-size: 12px; }
  .inbox-pager > span { padding-right: 6px; }
  [data-inbox-workbench] .inbox-col > h1 { max-width: none; margin: 13px 0 18px; font-size: clamp(22px, 4.6cqi, 28px); line-height: 1.42; font-weight: var(--weight-title, 600); color: var(--ink); overflow-wrap: anywhere; }
  .inbox-col > h1:focus { outline: none; }
  .inbox-col > h1:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: var(--r-control); }
  .inbox-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; }
  .inbox-actions > .mw-btn { min-height: 34px; gap: 6px; }
  .inbox-actions .mw-btn--link { padding-inline: 8px; }
  .inbox-ai > svg:first-child { color: var(--accent); }
  .inbox-ai > svg:last-child { width: 13px; height: 13px; }
  .inbox-action-status { margin: 10px 0 0; font-size: 13px; color: var(--ink-soft); }

  /* The message scrolls under the actions. Let a tall title or a short pane scroll as a whole. */
  .inbox-scroll { flex: 1 0 160px; overflow: auto; }
  .inbox-scroll > .inbox-col { padding: 20px 0 32px; }
  .inbox-source-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--muted); }
  .inbox-source-line .mw-btn--link svg { transform: rotate(-45deg); }
  .inbox-summary { margin: 12px 0 0; white-space: pre-wrap; font-size: 15px; line-height: 1.8; color: var(--ink); }
  .inbox-guidance { margin: 16px 0 0; font-size: 14px; line-height: 1.7; color: var(--ink-soft); }
  .inbox-source-tools { margin-top: 12px; }
  .inbox-source-tools > summary { display: flex; align-items: center; gap: 4px; width: fit-content; min-height: 32px; font-size: 13px; color: var(--muted); cursor: pointer; }
  .inbox-source-tools > summary::-webkit-details-marker { display: none; }
  .inbox-source-tools > summary:hover { color: var(--ink); }
  .inbox-source-tools[open] > summary svg { transform: rotate(90deg); }
  .inbox-origin { margin-top: 8px; }
  .inbox-next-suggestion { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 20px 0 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
  .inbox-next-suggestion small { color: var(--muted); }
  .inbox-next-suggestion .mw-btn--link { height: auto; padding: 0; }
  .inbox-results:empty { display: none; }
  .inbox-results { margin-top: 20px; }

  /* The frame's own width also covers a split pane with the directory open. */
  @container plugin-stage (max-width: 720px) {
    body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] > .inbox-list.plugin-stage-list { padding-inline: var(--mw-page-insets, 12px); }
    .inbox-row { grid-template-columns: 44px minmax(0, 1fr); }
    .inbox-done { width: 44px; height: 44px; }
    body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { padding-left: 2px; min-height: 44px; }
    .inbox-drag { display: none; }
    body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] .inbox-list > .inbox-empty.mw-empty { padding-top: 32px; }
  }
  @container inbox-detail (max-width: 680px) {
    .inbox-col { width: calc(100% - 32px); }
    .inbox-reading > .inbox-col { padding-top: 10px; }
    .inbox-bar { gap: 6px 12px; }
    .inbox-scroll > .inbox-col { padding-top: 12px; }
    .inbox-actions { gap: 6px; }
    .inbox-actions > .mw-btn, .inbox-pager > .mw-btn { min-width: 44px; min-height: 44px; }
    .inbox-actions > .mw-btn { gap: 4px; padding-inline: 8px; }
  }
  @container inbox-detail (max-width: 520px) {
    .inbox-bar { flex-wrap: wrap; }
    .inbox-kicker { order: 1; flex-basis: 100%; gap: 4px 7px; font-size: 12px; }
    .inbox-kicker strong::before { display: none; }
    [data-inbox-workbench] .inbox-col > h1 { margin: 10px 0 16px; }
    .inbox-actions { gap: 4px; }
    .inbox-actions > .mw-btn { font-size: 13px; padding-inline: 7px; }
  }
  @container inbox-detail (max-width: 368px) {
    .inbox-actions > .mw-btn:not(.inbox-ai) > svg { display: none; }
  }
  @container inbox-detail (max-width: 330px) {
    .inbox-actions > .mw-btn { padding-inline: 5px; }
    .inbox-ai > svg:first-child { display: none; }
  }
  @media (max-height: 320px) {
    .inbox-scroll { flex: none; overflow: visible; }
    .inbox-reading > .inbox-col { padding-top: 4px; }
    .inbox-scroll > .inbox-col { padding-top: 4px; }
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
  .inbox-compose-dialog textarea.mw-textarea { min-height: 5lh; max-height: max(8lh, 26dvh); }
  .inbox-compose-dialog fieldset { min-width: 0; overflow-wrap: anywhere; max-height: 230px; overflow: auto; border: 1px solid var(--line); border-radius: var(--r-row, 8px); padding: 4px 12px; }
  .inbox-compose-dialog fieldset label { display: flex; gap: 12px; padding: 4px 0; line-height: 1.5; }
  .inbox-compose-dialog fieldset input { flex: none; align-self: start; margin-top: 4px; }
  .inbox-compose-dialog [role=status] { color: var(--muted); font-size: 13px; }
  .inbox-compose-dialog :is([role=status], [data-inbox-drafts], [data-inbox-compose-results]):empty { display: none; }
  .inbox-compose-result { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; overflow-wrap: anywhere; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .inbox-compose-result > span { flex-basis: 100%; }
  .inbox-compose-note { display: flex; align-items: baseline; gap: 8px; flex-basis: 100%; margin: 0; color: var(--ink-soft); font-size: 12px; }
  .inbox-compose-note::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  .inbox-compose-result button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
`;

import type { PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { UiContributionDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { INBOX_ORIGIN_SLOT } from "./identity.js";

export const INBOX_UI_CONTRIBUTION_ID = "io.molis.work.native.inbox.ui.v1";

export const inboxUiDescriptor: UiContributionDeclaration = {
  contribution_id: INBOX_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Inbox",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [{ slot_id: INBOX_ORIGIN_SLOT, accepts: [], accepts_forms: ["card"], max: 1 }],
};

export const inboxUiContribution = { descriptor: inboxUiDescriptor };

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

  /* —— The list: the views and the search over one multi-select listbox. Its header is in the flow, so the room the shell keeps for
     its single-row chrome is not needed. —— */
  body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] > .inbox-list.plugin-stage-list { display: flex; flex-direction: column; gap: 10px; padding-top: 16px; padding-bottom: 12px; }
  .inbox-chrome { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; min-width: 0; }
  .inbox-views { display: flex; flex-wrap: nowrap; gap: 2px; max-width: 100%; overflow-x: auto; }
  .inbox-views .mw-toggle { flex: none; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  .inbox-views .mw-toggle small { font-size: 12px; color: var(--muted); }
  .inbox-views .mw-toggle.is-current small { color: var(--ink-soft); }
  .inbox-tools { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .inbox-search { width: 200px; max-width: 100%; }
  .inbox-partial { margin: 0; padding: 0 4px; font-size: 13px; color: var(--ink-soft); }
  .inbox-more { position: relative; flex: none; }
  .inbox-more > summary { list-style: none; cursor: pointer; }
  .inbox-more > summary::-webkit-details-marker { display: none; }
  .inbox-more[open] > summary { background: var(--nav-hover); }
  .inbox-more-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; min-width: 260px; max-width: min(340px, calc(100cqw - 24px)); transform-origin: 100% 0; animation: craft-drop var(--dur-move) var(--ease-quint) both; }
  .inbox-more-menu .mw-menu__desc { overflow-wrap: anywhere; }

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

  /* —— The reading page: one entry in a 680px column, its handling at the foot of the page. —— */
  .inbox-detail { container: inbox-detail / inline-size; }
  .inbox-bar { flex: none; display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 16px 0 12px; }
  .inbox-back { gap: 2px; padding-inline: 6px 10px; }
  .inbox-pager { display: flex; align-items: center; gap: 2px; margin-left: auto; font-size: 12px; color: var(--muted); }
  .inbox-pager > span { padding: 0 4px; }
  .inbox-reading { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .inbox-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .inbox-col { box-sizing: content-box; max-width: 680px; margin: 0 auto; padding: 12px 32px 32px; }
  .inbox-kicker { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 0 8px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  /* The title takes the column's whole width, whatever the shared heading measure says. */
  [data-inbox-workbench] .inbox-col > h1 { width: 100%; max-width: none; }
  .inbox-col > h1 { margin: 0; font-size: 20px; line-height: 1.4; font-weight: var(--weight-title, 600); color: var(--ink); overflow-wrap: anywhere; }
  .inbox-col > h1:focus { outline: none; }
  .inbox-col > h1:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: var(--r-control); }
  /* The original's card is drawn over this place by the workbench (it stays empty here and takes the card's height). */
  .inbox-origin { margin-top: 20px; }
  .inbox-facts { margin: 24px 0 0; }
  .inbox-facts > div { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .inbox-facts > div:last-child { border-bottom: 1px solid var(--line); }
  .inbox-facts dt { color: var(--muted); }
  .inbox-facts dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
  .inbox-next-suggestion { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 20px 0 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
  .inbox-next-suggestion small { color: var(--muted); }
  .inbox-next-suggestion .mw-btn--link { height: auto; padding: 0; }
  .inbox-results:empty { display: none; }
  .inbox-results { margin-top: 20px; }
  /* The foot: under the text and held at the bottom of the page; a line only once text runs under it. */
  .inbox-foot { flex: none; background: var(--paper); box-shadow: 0 -1px 0 var(--line); }
  .inbox-foot-in { box-sizing: content-box; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: 680px; margin: 0 auto; padding: 12px 32px; }
  .inbox-foot-gap { flex: 1; }
  .inbox-action-status { flex-basis: 100%; margin: 0; font-size: 13px; color: var(--ink-soft); }

  /* A narrow pane (the frame's own width): the search and tools take their own line, the row's mark grows to a finger's size,
     the reading column keeps 16px at its sides and handling spans the foot's first line. */
  @container plugin-stage (max-width: 720px) {
    body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] > .inbox-list.plugin-stage-list { padding-inline: var(--mw-page-insets, 12px); }
    .inbox-tools { flex: 1 1 100%; }
    .inbox-search { width: auto; flex: 1; }
    .inbox-compose-trigger { padding-inline: 8px; }
    .inbox-compose-trigger > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .inbox-row { grid-template-columns: 44px minmax(0, 1fr); }
    .inbox-done { width: 44px; height: 44px; }
    body.immersive-workbench .plugin-stage-list .inbox-row > .inbox-entry.mw-stage-entry { padding-left: 2px; }
    .inbox-drag { display: none; }
    body.immersive-workbench .plugin-stage-shell[data-inbox-workbench] .inbox-list > .inbox-empty.mw-empty { padding-top: 32px; }
  }
  @container inbox-detail (max-width: 680px) {
    .inbox-col { padding: 4px 16px 24px; }
    .inbox-col > h1 { font-size: 18px; }
    .inbox-facts > div { grid-template-columns: 88px minmax(0, 1fr); }
    .inbox-foot-in { padding: 10px 16px; }
    .inbox-foot-in .mw-btn--primary { order: -1; flex: 1 1 100%; justify-content: center; }
    .inbox-foot-gap { display: none; }
  }
  @media (pointer: coarse) {
    .inbox-row { grid-template-columns: 44px minmax(0, 1fr); }
    .inbox-done { width: 44px; height: 44px; }
    .inbox-drag { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .inbox-more-menu, .inbox-done.is-ticking > svg { animation: none; }
  }

  /* —— 「整理材料到 Pages」 —— */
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
  .inbox-compose-dialog :is([role=status], [data-inbox-compose-results]):empty { display: none; }
  .inbox-compose-result { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; overflow-wrap: anywhere; padding: 8px 0; border-top: 1px solid var(--line); font-size: 13px; }
  .inbox-compose-result > span { flex-basis: 100%; }
  .inbox-compose-note { display: flex; align-items: baseline; gap: 8px; flex-basis: 100%; margin: 0; color: var(--ink-soft); font-size: 12px; }
  .inbox-compose-note::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
  .inbox-compose-result button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
`;

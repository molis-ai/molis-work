/** A name a plugin gives arrives whole (决定 91): a row shows at most three lines of it; the tooltip or the opened item shows the rest. */
const CLAMP = "display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden;";

/** Placement slot and target label styles rendered inside framed plugin documents (102-1). */
export const PLACEMENT_SLOT_STYLES = `
  /* The bar gives way in a crowded header: the location ellipsizes rather than pushing the plugin's own buttons out. */
  [data-placement-slot], .plugin-stage-detail-bar > span[data-placement-slot] { display: inline-flex; flex: 0 1 auto; max-width: 100%; overflow: hidden; }
  :is([data-placement-slot], .placement-bar > span):empty { display: none; }
  .placement-bar, .placement-target { display: inline-flex; min-width: 0; max-width: 100%; font-size: 12px; color: var(--muted); }
  .placement-bar > .placement-bar-where, .placement-target b { overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
  .placement-bar {
    align-items: center; height: 26px; padding: 0 4px; font: inherit; font-size: 12px;
    background: transparent; border: 1px solid var(--line); border-radius: 13px; cursor: pointer;
    &:is(:hover, :focus-visible) { background: var(--nav-hover); border-color: var(--line-strong); color: var(--ink); }
    > span { display: inline-flex; align-items: center; padding: 0 6px; white-space: nowrap; & + span:not([hidden]) { border-left: 1px solid var(--line); } }
    @media (pointer: coarse) { min-width: 44px; min-height: 44px; border-radius: var(--r-control); }
    > .placement-bar-where { display: block; color: var(--ink); }
    @media (max-width: 760px) {
      > :is(.placement-bar-access, .placement-bar-links) { display: none; }
      > .placement-bar-where { max-width: 8em; }
    }
    /* Beside a title in a narrow share of an editor's bar, the place's name is what stays; who can see it is in the panel it opens. */
    @container stage-about (max-width: 420px) { > :is(.placement-bar-access, .placement-bar-links) { display: none; } }
  }
  .placement-bar-saved { gap: 4px; }
  .placement-mark {
    display: inline-flex; flex: none; align-items: center; gap: 5px; height: 26px; margin-inline-start: 4px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--ink-soft); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer;
    svg { width: 13px; height: 13px; }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; }
    &[aria-pressed="true"] { color: var(--accent); }
    /* Where a header is short of room the glyph stays; its name is still read out. */
    &:not(.placement-related-row > *) {
      @media (max-width: 760px) { order: -1; padding: 0 9px; > span { display: none; } }
      @container stage-about (max-width: 420px) { > span { display: none; } }
    }
  }
  /* On a phone the place's name gives way before what can be done with the object does. */
  @media (max-width: 760px) { [data-placement-slot]:has(> .placement-mark) { min-width: 36px; } [data-placement-slot]:has(> [data-placement-part="sent"]) { min-width: 72px; } }
  /* A long name ellipsizes; the tooltip shows it whole. */
  .placement-target {
    align-items: baseline; gap: 4px; white-space: nowrap;
    > span { flex: none; }
    b { color: var(--ink-soft); }
  }
`;

/** Linked materials / input-binding rows rendered inside container documents (`artifact-embed` feature). */
export const PLACEMENT_LINKED_STYLES = `
  .placement-linked-materials { margin-top: 18px; }
  .placement-linked-create { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0 10px; font-size: 12px; color: var(--muted); }
  .placement-linked-material { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
  .placement-linked-material :is(strong, small) { overflow-wrap: anywhere; ${CLAMP} }
  .placement-linked-material small { color: var(--muted); }
  .placement-linked-material.is-gone strong { color: var(--muted); }
  .placement-linked-material-actions { display: inline-flex; gap: 4px; }
  .placement-linked-hint { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
`;

/** Placement bar, panel, dialogs and completion cards (specs/archive/work-placement §4). Shared tokens only; no new visual system. */
export const PLACEMENT_STYLES = `${PLACEMENT_SLOT_STYLES}${PLACEMENT_LINKED_STYLES}
  .placement-panel { position: fixed; z-index: 60; width: min(380px, calc(100vw - 16px)); max-height: calc(100vh - 80px); overflow: auto; padding: 14px;
    background: var(--paper); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: var(--shadow); }
  .placement-panel-title { margin: 0 0 10px; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
  .placement-panel h3 { margin: 12px 0 6px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .placement-panel-facts { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 6px 10px; margin: 0; font-size: 12px; }
  .placement-panel-facts dt { color: var(--muted); }
  .placement-panel-facts dd { margin: 0; overflow-wrap: anywhere; ${CLAMP} }
  .placement-panel-warning { margin: 0 0 8px; padding: 8px 10px; border-radius: 8px; background: var(--amber-soft); color: var(--amber); font-size: 12px; }
  .placement-panel-links { display: grid; gap: 4px; }
  .placement-panel-link { display: flex; align-items: center; gap: 6px; padding: 4px 4px 4px 8px; border-radius: 8px; background: var(--nav-hover); font-size: 12px; }
  .placement-panel-link > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .placement-panel-empty { margin: 0; color: var(--muted); font-size: 12px; }
  .placement-panel-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 12px; }
  .placement-dialog { width: min(520px, calc(100vw - 32px)); padding: 0; }
  .placement-dialog-form { display: grid; gap: 12px; padding: 18px 20px 16px; }
  .placement-dialog-head { display: grid; gap: 4px; }
  .placement-dialog-head h2 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
  .placement-dialog-head p { margin: 0; color: var(--muted); font-size: 12px; }
  .placement-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; }
  .placement-dialog-body { display: grid; gap: 8px; max-height: min(52vh, 440px); overflow: auto; padding: 2px 0; }
  .placement-choice { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; cursor: pointer; }
  .placement-choice:has(input:checked) { border-color: var(--blue); background: var(--blue-soft); }
  .placement-choice strong { font-weight: 500; overflow-wrap: anywhere; ${CLAMP} }
  .placement-choice small { color: var(--muted); overflow-wrap: anywhere; ${CLAMP} }
  .placement-choice small:empty { display: none; }
  .placement-dialog-note { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  .placement-dialog-error { margin: 6px 0 0; color: var(--red); font-size: 12px; }
  .placement-dialog-error:empty { display: none; }
  .placement-toasts { position: fixed; inset-inline: 0; margin-inline: auto; bottom: 76px; z-index: 70; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: 8px; width: min(560px, calc(100vw - 24px)); pointer-events: none; }
  .placement-toasts.is-top { top: 56px; bottom: auto; }
  /* A completion card is the one toast (.mw-toast) with a title, a line and its follow-ups. Only its buttons take clicks; a
     click on its text reaches the stage underneath (composers live at the bottom). */
  .placement-toast { flex-wrap: nowrap; min-width: 0; max-width: 100%; pointer-events: none; }
  .placement-toast button { pointer-events: auto; }
  .placement-toast-text { flex: 1; min-width: 0; }
  .placement-toast-text strong { display: block; font-weight: 500; overflow-wrap: anywhere; }
  .placement-toast-text small { display: block; color: color-mix(in srgb, currentColor 70%, transparent); overflow-wrap: anywhere; }
  .placement-related { margin: 18px 0 0; }
  .placement-related h3 { margin: 0 0 6px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .placement-related-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 8px 6px; border-top: 1px solid var(--line); }
  .placement-related-row strong { font-weight: 500; overflow-wrap: anywhere; ${CLAMP} }
  .placement-related-row small { color: var(--muted); overflow-wrap: anywhere; ${CLAMP} }
  .home-published__name { min-width: 0; padding: 0; overflow: hidden; border: 0; border-radius: 5px; background: none; color: var(--ink); font: inherit; font-weight: 500; text-align: start; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; &:hover { text-decoration: underline; text-underline-offset: 3px; } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
  .placement-related-row.is-gone strong { color: var(--muted); }
  .placement-related-row .mw-status { white-space: nowrap; }
  .placement-related-actions { display: inline-flex; align-items: center; gap: 4px; }
  .placement-linked-mode { display: grid; gap: 4px; margin: 12px 0 0; padding: 0; border: 0; }
  .placement-linked-mode legend { margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
  @media (max-width: 760px) {
    .placement-toasts { bottom: 84px; }
    .placement-toast { flex-wrap: wrap; }
    .placement-panel-actions { grid-template-columns: 1fr; }
  }
`;

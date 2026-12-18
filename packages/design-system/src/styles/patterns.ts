// The composed patterns product pages serve: item rows (the workbench sheet, for the platform's reads area), the glyph mark, and the
// unified input's joined button group, tag and upload rows (`COMPOSER_STYLES`). The component board shows them with its own
// samples (`src/board/catalog-patterns.ts`).
const SURFACE = "border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper)";
const RADIUS = "var(--r-control)";
/**
 * A button in a group, directly or inside its menu anchor, optionally only at one end. The skin layer restates every button's
 * corner at (0,4,1); one id-weight `:not` lets a joined button keep its flat side.
 */
const joined = (end = "") => `:root body .mw-btn-group > .mw-btn${end}:not(#mw-joined), :root body .mw-btn-group > *${end} > .mw-btn:not(#mw-joined)`;

/**
 * Item rows (`mw-items`, `mw-item`): a list on its own surface, one row each, its end holding a state or a control. On the board,
 * and in the workbench sheet since the platform's reads area on a plugin page draws its categories with them.
 */
export const ITEM_ROW_STYLES = `
  .mw-items { display: grid; grid-template-columns: minmax(0, 1fr); width: min(480px, 100%); margin: 0; padding: 6px; list-style: none; ${SURFACE}; }
  .mw-item { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 6px 6px 10px; border-radius: var(--r-row); transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-item:is(:hover, :focus-within) { background: var(--nav-hover); }
  /* An item is one line: its name, then where it lives in muted words, cut first when room runs out. */
  .mw-item > span:nth-child(2) { display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; }
  .mw-item strong { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  .mw-item small { flex: 1 1 0; min-width: 0; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
  .mw-item__end { display: flex; align-items: center; gap: 8px; flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }`;

/** The glyph square at an item row's start (`mw-mark`): in the composer's patterns and, alone, in the design kit. */
export const MARK_STYLES = `
  .mw-mark { display: inline-grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: var(--r-control); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-soft); }
  .mw-mark svg { width: 16px; height: 16px; }`;

/**
 * The patterns the unified input's shell is built from (implementation-plan.md §3.6, K2): the button group's joined corners, the
 * tag, the mark and the upload rows. Served in the workbench sheet with the composer (`COMPOSER_STYLES`); the board reads them too.
 */
export const COMPOSER_PATTERN_STYLES = `${MARK_STYLES}
  .mw-btn-group { display: inline-flex; gap: 1px; }
  ${joined()} { border-radius: var(--joined-radius, 0); }
  ${joined(":first-child")} { border-start-start-radius: ${RADIUS}; border-end-start-radius: ${RADIUS}; }
  ${joined(":last-child")} { border-start-end-radius: ${RADIUS}; border-end-end-radius: ${RADIUS}; }
  .mw-btn-group > :focus-visible, .mw-btn-group > * > :focus-visible { position: relative; z-index: 1; }
  .mw-btn-group .mw-compose__menu { left: auto; right: 0; }
  .mw-tag { display: inline-flex; align-items: center; gap: 2px; height: 24px; padding: 0 3px 0 8px; border: 0; border-radius: var(--r-tag); background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); color: var(--ink); font: inherit; font-size: 12px; font-weight: var(--weight-control, 500); white-space: nowrap; }
  .mw-tag button { display: inline-grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--r-tag); background: none; color: var(--muted); cursor: pointer; }
  .mw-tag button:is(:hover, :focus-visible) { background: var(--nav-hover); color: var(--ink); }
  .mw-tag button:focus-visible { outline: var(--focus-stroke); outline-offset: 0; }
  .mw-tag svg { width: 12px; height: 12px; }
  .mw-uploads { display: grid; gap: 2px; width: min(440px, 100%); margin: 0; padding: 0; list-style: none; }
  .mw-upload { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 6px 4px 6px 8px; border-radius: var(--r-row); }
  .mw-upload > span:nth-child(2) { display: grid; gap: 6px; flex: 1; min-width: 0; font-size: 13px; color: var(--ink); }
  .mw-upload small { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .mw-upload small.is-failed { color: var(--red); }`;

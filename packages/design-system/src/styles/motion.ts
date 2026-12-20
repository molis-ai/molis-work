/**
 * The product's motion vocabulary (DESIGN「Motion」): one keyframe for each kind of entrance, the one wash for
 * something that has just landed, the turn of a page forward or back, the ring that says it is the person's turn and the
 * walk of one object to its new place, plus the menu lifecycle rules. Part of the final layer every product page loads, so a plugin animates with these
 * names and never writes its own.
 */
export const MOTION_STYLES = `
  /* Something arrives: a surface's first reveal, a reading, a result, a card or a step. 7px from 40%, so words never blink. */
  @keyframes craft-rise { from { opacity: .4; transform: translateY(7px); } to { opacity: 1; transform: none; } }
  /* Something shown again, or a layer that only appears: a cross-fade. */
  @keyframes craft-fade-in { from { opacity: var(--craft-fade-from, 0); } to { opacity: 1; } }
  /* A menu grows from its control: down from one above it, up from one below it (and from the bar); 4px and .97. */
  @keyframes craft-drop { from { opacity: 0; transform: translateY(-4px) scale(.97); } to { opacity: 1; transform: none; } }
  @keyframes craft-rise-from-bar { from { opacity: 0; transform: translateY(4px) scale(.97); } to { opacity: 1; transform: none; } }
  /* Something that just landed (a new Goal, message, Inbox entry, issue or record) says so once: one mist-blue wash that fades.
     Set data-craft-new on the row, or call molisCraft.land(row); the row keeps its own background and pseudo-elements' room. */
  [data-craft-new] { position: relative; }
  [data-craft-new]::after {
    content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
    background: var(--accent-soft); opacity: 0;
    animation: craft-landed var(--dur-moment, 640ms) var(--ease-quint);
  }
  @keyframes craft-landed { 0% { opacity: 0; } 12% { opacity: 1; } 100% { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { [data-craft-new]::after { animation: none; } }
  /* Going forward or back: what arrives comes from the side it was reached from, 16px (molisCraft.turn(node, back)). */
  [data-craft-turn] { animation: craft-turn var(--dur-arrive, 420ms) var(--ease-quint); }
  [data-craft-turn="back"] { --craft-turn-from: -16px; }
  @keyframes craft-turn { from { opacity: .4; transform: translateX(var(--craft-turn-from, 16px)); } to { opacity: 1; transform: none; } }
  /* It is the person's turn: one warm ring leaves the thing that waits on them, once (molisCraft.ask(node)). The state mark
     keeps saying it afterwards; the ring only says "now". */
  [data-craft-ask] { animation: craft-ask var(--dur-moment, 640ms) var(--ease-quint); }
  @keyframes craft-ask {
    from { outline: 2px solid color-mix(in srgb, var(--tone-attention, var(--amber)) 60%, transparent); outline-offset: 0; }
    to { outline: 2px solid transparent; outline-offset: 8px; }
  }
  /* The same object in a new place walks there (molisCraft.carry(from, change)): the browser moves the element that leaves
     into the one marked data-craft-carried, on the arrival clock; the rest of the page cross-fades on the move clock. */
  ::view-transition-group(craft-carried) { animation-duration: var(--dur-arrive, 420ms); animation-timing-function: var(--ease-quint); }
  ::view-transition-old(root), ::view-transition-new(root) { animation-duration: var(--dur-move, 250ms); }
  @media (prefers-reduced-motion: reduce) { [data-craft-turn], [data-craft-ask] { animation: none; } }
  /* Something went from one place to another (molisCraft.transfer, spatial transfer): a picture of it above the page lifts,
     arcs into a token and is taken in where it went. The script moves it (translate, scale, opacity, the paper's clip-path);
     these rules only draw it. Stacked sheets behind say several went together, the count says how many more. */
  /* The shell's one stage for flights (spatial-transfer.ts): above every page, hidden from assistive technology, taking no pointer. */
  /* Shown whether or not it is lifted into the top layer as a popover (only around a dialog, transfer.ts). */
  .mw-transfer-stage { display: block; position: fixed; inset: 0; z-index: 2147482000; pointer-events: none; overflow: hidden; width: auto; height: auto; margin: 0; padding: 0; border: 0; background: none; }
  .craft-transfer {
    position: fixed; z-index: 2147482000; left: 0; top: 0; pointer-events: none; contain: layout style;
    --transfer-shadow: drop-shadow(0 10px 18px color-mix(in srgb, var(--shadow-color) 16%, transparent)) drop-shadow(0 1px 2px color-mix(in srgb, var(--shadow-color) 12%, transparent));
    --transfer-sheet: color-mix(in srgb, var(--ink) 9%, var(--paper));
    filter: var(--transfer-shadow);
  }
  .craft-transfer[data-stack="2"] { filter: drop-shadow(3px 3px 0 var(--transfer-sheet)) var(--transfer-shadow); }
  .craft-transfer[data-stack="3"] { filter: drop-shadow(3px 3px 0 var(--transfer-sheet)) drop-shadow(3px 3px 0 var(--transfer-sheet)) var(--transfer-shadow); }
  .craft-transfer__lane { position: absolute; left: 0; top: 0; }
  .craft-transfer__paper { position: absolute; inset: 0; background: var(--paper); box-shadow: inset 0 1px 0 var(--edge-highlight); }
  .craft-transfer__card { position: absolute; inset: 0; display: flex; align-items: center; gap: 10px; padding: 0 14px; color: var(--ink); font-size: 13px; line-height: 1.4; }
  .craft-transfer[data-layout="card"] .craft-transfer__card { align-items: flex-start; padding: 14px; }
  .craft-transfer[data-layout="media"] .craft-transfer__card { flex-direction: column; align-items: stretch; gap: 0; padding: 0; }
  .craft-transfer__picture { display: block; width: 100%; min-height: 0; flex: 1; }
  .craft-transfer[data-layout="media"] .craft-transfer__words { padding: 9px 12px 10px; }
  .craft-transfer__mark { flex: none; width: 16px; height: 16px; color: var(--transfer-hue, var(--ink-soft)); }
  canvas.craft-transfer__mark { width: 24px; height: 24px; border-radius: var(--r-tag); }
  .craft-transfer[data-layout="card"] svg.craft-transfer__mark { margin-top: 1px; }
  .craft-transfer__words { display: grid; gap: 2px; min-width: 0; }
  .craft-transfer__words :is(b, small) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .craft-transfer__words b { font-weight: 600; }
  .craft-transfer[data-layout="card"] .craft-transfer__words b { display: -webkit-box; white-space: normal; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .craft-transfer__words small { color: var(--muted); font-size: 12px; }
  .craft-transfer__token { position: absolute; display: grid; place-items: center; color: var(--transfer-hue, var(--ink)); }
  .craft-transfer__token svg { width: 16px; height: 16px; }
  .craft-transfer__face { width: 100%; height: 100%; border-radius: 50%; }
  .craft-transfer__count {
    position: absolute; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; box-shadow: 0 0 0 2px var(--paper);
    background: var(--ink); color: var(--paper); font-size: 11px; font-style: normal; font-weight: 600; line-height: 18px; text-align: center;
  }
  .craft-transfer__count:empty { display: none; }
  /* A mark no larger than 32px catches it with one spring. */
  [data-craft-catch] { transform-origin: center; animation: craft-catch var(--dur-arrive, 420ms) var(--ease-spring); }
  @keyframes craft-catch { 40% { scale: var(--transfer-catch, 1.07); } }
  @media (prefers-reduced-motion: reduce) { [data-craft-catch] { animation: none; } .craft-transfer { display: none; } }
`;

/** Plugin-frame motion vocabulary: same keyframes and data-craft-* animations without shell-only view transitions. */
export const PLUGIN_MOTION_STYLES = `
  @keyframes craft-rise { from { opacity: .4; transform: translateY(7px); } to { opacity: 1; transform: none; } }
  @keyframes craft-fade-in { from { opacity: 0; } to { opacity: 1; } }
  @keyframes craft-drop { from { opacity: 0; transform: translateY(-4px) scale(.97); } to { opacity: 1; transform: none; } }
  @keyframes craft-rise-from-bar { from { opacity: 0; transform: translateY(4px) scale(.97); } to { opacity: 1; transform: none; } }
  [data-craft-new] {
    position: relative;
    &::after {
      content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
      background: var(--accent-soft); opacity: 0; animation: craft-landed var(--dur-moment) var(--ease-quint);
    }
  }
  @keyframes craft-landed { 0%, 100% { opacity: 0; } 12% { opacity: 1; } }
  [data-craft-turn] { animation: craft-turn var(--dur-arrive) var(--ease-quint); &[data-craft-turn="back"] { --craft-turn-from: -16px; } }
  @keyframes craft-turn { from { opacity: .4; transform: translateX(var(--craft-turn-from, 16px)); } to { opacity: 1; transform: none; } }
  [data-craft-ask] { animation: craft-ask var(--dur-moment) var(--ease-quint); }
  @keyframes craft-ask {
    from { outline: 2px solid color-mix(in srgb, var(--tone-attention) 60%, transparent); outline-offset: 0; }
    to { outline: 2px solid transparent; outline-offset: 8px; }
  }
  [data-craft-catch] { transform-origin: center; animation: craft-catch var(--dur-arrive, 420ms) var(--ease-spring); }
  @keyframes craft-catch { 40% { scale: var(--transfer-catch, 1.07); } }
  @media (prefers-reduced-motion: reduce) { [data-craft-catch] { animation: none; } }
`;

/** Popovers and menus that drop from the control that opened them. */
/** The menus whose closing plays back (the Assistant's composer, also in DROPDOWN, keeps its own motion). */
const MENU_EXIT = ".mw-menu, .plugin-market-project-popover, .tree-filter";
const DETAILS_MENU = `:is(${MENU_EXIT}):not([popover])`;
// `.tree-filter.tree-filter` matches what `.tree-filter` does; it keeps the list's weight at two classes, as it was while Feed's two-class filter row
// selector was in it, so the rules that use it still win where they did (BL-b44-feed-home-dir-and-styles).
export const DROPDOWN = ":is(.mw-menu, .plugin-market-project-popover, .tree-filter.tree-filter)";

/** Menu entry and exit share one motion owner; the final layer supplies its existing page scope and insertion point. */
export function renderMenuMotion(pages: string): string {
  return `${pages} ${DROPDOWN} { transform-origin: top left; }
  ${pages} ${DROPDOWN}:is(:popover-open, [open], .is-open, :not([hidden])):where(:not(details > ${DETAILS_MENU})) { animation: craft-drop var(--dur-move) var(--ease-quint); }
  /* Closing plays the opening backwards on the short clock and a closing menu keeps its box, takes no pointer. Only closing holds the content (held on opening, an opening menu was undrawn and unclickable). The hold is a custom property on the menu's details, read by the closed-details rule at zero specificity so a disclosure's own transition wins: a :has() on a ::details-content subject cost every node put in the page 30 ms of style (VUX-36). */
  ${pages} details:has(> :is(${MENU_EXIT})) { --exit-hold: var(--dur-hover); }
  :where(details:not([open]))::details-content { transition: content-visibility var(--exit-hold, 0s) allow-discrete; }
  ${pages} :is(${MENU_EXIT}) { transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-hover) var(--ease-quint), display var(--dur-hover) allow-discrete, overlay var(--dur-hover) allow-discrete; }
  ${pages} :is(details:not([open]) > :is(${MENU_EXIT}), :is(${MENU_EXIT})[hidden], :is(${MENU_EXIT})[popover]:not(:popover-open)) { opacity: 0; transform: translateY(-4px) scale(.97); pointer-events: none; }
  /* A details menu reverses its current transition; a still-running entry keyframe would otherwise finish over its exit. */
  ${pages} details > ${DETAILS_MENU} { animation: none; }
  ${pages} details[open] > ${DETAILS_MENU} { transition-duration: var(--dur-move); }
  ${pages} details:not([open]) > ${DETAILS_MENU} { transform: translateY(var(--menu-from-y, -4px)) scale(.97); }
  @starting-style { ${pages} details[open] > ${DETAILS_MENU} { opacity: 0; transform: translateY(var(--menu-from-y, -4px)) scale(.97); } }`;
}

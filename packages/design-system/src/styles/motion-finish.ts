import { processFold } from "@molis-ai/molis-work-plugin-sdk/ui";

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

/** Touch sizing of what the Assistant opens (DESIGN.md → Focus and accessibility). Appended after the rest of the Soft Workbench final layer.
 *
 * It goes by the input, not by the width: a phone, or any window whose pointer is coarse (a tablet, a phone held sideways), has 44px
 * targets; a fine-pointer window wider than 600px keeps the sizes the exception in DESIGN.md names. The bar's own parts size themselves
 * where they are drawn: the circles and tools in workspace-frame.ts, the one input in capsule-composer.ts.
 *
 * The opened Assistant panel's tab bar is a row of 44px targets on touch too: the work's tab with its close mark, "new work", "all
 * works", the details, expand and minimize. On narrow phones the work title and actions use separate rows to keep both reachable.
 *
 * So is the rest of the panel. One rule covers every button, summary, link and field inside it (the list of all works, the details
 * of a work, and what a conversation holds), so a control the island makes later needs no entry here; a select is drawn as a picker
 * whose button is the target, and a checkbox row is one target the height of a finger, its words included. Two things sit inside a sentence and cannot be boxes: a link is as wide as its words and its padding
 * (above and below, taking no line room) makes it 44px tall, and an object chip keeps its look while an invisible area around it
 * (44px tall, at least 44px wide) answers to a finger. tests/touch-targets.e2e.test.ts reads the kinds of control from the script
 * the page runs and measures each.
 *
 * The 诊断编号 button the shared request helper puts after an error message (in an error area, or in a toast) is such a link: padding above
 * and below (`--reach`, 16px here) make it 44px tall and an equal negative margin takes the room back, so the line and the toast keep their
 * height. In a toast the same padding gives a fine pointer a 33px target (primitives.ts, .mw-toast, 10px). tests/request-failure-call-id.e2e.test.ts
 * measures it, with a finger's reach, in a toast and in an error area. */
const ASSIST = "body.immersive-workbench";

export const TOUCH_TARGET_STYLES = `
  @media (max-width: 600px), (pointer: coarse) {
    ${ASSIST} .assistant-strip-chip { height: 44px; }
    ${ASSIST} :is(.assistant-popover, .assistant-next-row, .assistant-context-strip, .assistant-panel) :is(button:not(.assistant-inline-object), summary, a[href]:not(.assistant-link), input:not([type=checkbox], [type=radio]), select, textarea) { min-width: 44px; min-height: 44px; }
    ${ASSIST} :is(.assistant-popover, .assistant-next-row, .assistant-context-strip, .assistant-panel) .mw-check-row { min-height: 44px; }
    ${ASSIST} .assistant-head { height: 52px; }
    /* The 44px target grows 8px on either side of the 28px key. Take that space from its lower margin. */
    ${ASSIST} .assistant-jump { margin-bottom: 4px; }
    /* At 44px the key is no longer a small part: it comes back without overshooting (POLISH-35). */
    ${ASSIST} .assistant-head .dock-window-action { width: 44px; height: 44px; transition-timing-function: var(--ease-quint); }
    ${ASSIST} .info-tab { height: 44px; }
    ${ASSIST} :is(.assistant-works, .assistant-more) { top: 50px; }
    ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side { top: 52px; }
    ${ASSIST} .assistant-code-head { min-height: 44px; }
    ${ASSIST} .assistant-link { padding-block: 15px; }
    ${ASSIST} .assistant-inline-object { position: relative; min-width: 44px; justify-content: center; }
    ${ASSIST} .assistant-inline-object::after { content: ""; position: absolute; inset: -12px -2px; }
    [data-molis-call-id] {--reach:16px;padding-block:var(--reach);margin-block:calc(-1*var(--reach));}
  }
`;

/** 用量 (VUX-11): one part per measure, each row a label and its number at the end. A system view (a page the platform draws in
 * a tab, system-tabs.ts) fills its pane. */
export const ASSISTANT_STAGE_STYLES = `
.assistant-usage-part{display:grid;gap:2px;padding-top:8px}.assistant-usage-part>.assistant-progress{margin:2px 0 4px}.assistant-usage-row{display:flex;justify-content:space-between;gap:8px;margin:0;font-size:12px;line-height:1.5}.assistant-usage-row.is-muted{color:var(--muted)}

.system-work-surface{height:100%;min-height:0;min-width:0;overflow:hidden}
`;

/** The resident Assistant lives in the workbench bar (as in craft-finish.ts). */
const A = "body.immersive-workbench";

/**
 * What a round did between two messages (VUX-13, the page's `assistant-process.ts`): one quiet line per run of steps that
 * opens to each step; a step with something technical behind it (the capability it called, what came back) opens from its
 * own line, its chevron after the words and its detail under the words. The folds are the shared process grammar (`processFold`,
 * disclosure.ts), which the Coding timeline draws with too.
 */
export const ASSISTANT_PROCESS_STYLES = `
${processFold(A, { group: ".assistant-steps", groupBody: ".assistant-steps-body", step: ".assistant-activity-fold", stepBody: ".assistant-activity-detail" })}
${A} .assistant-steps[data-state]>.assistant-steps-summary{display:flex;flex-wrap:wrap;align-items:center;column-gap:6px;width:100%;min-height:24px}
${A} .assistant-steps[data-plain=true]>.assistant-steps-summary{pointer-events:none;cursor:default}
${A} .assistant-steps[data-plain=true]>.assistant-steps-summary::before{visibility:hidden}
/* Reserve half a line for the current step. Keep the counts together if
   they need the next line, independent of the length of the live phrase. */
${A} .assistant-step-slot{height:0;flex:1 1 50%;min-width:0;display:flex;align-items:center}
${A} .assistant-step-meta{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;column-gap:6px;margin-inline-start:auto;min-width:0;overflow-wrap:anywhere}
${A} .assistant-step-slot>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
${A} .assistant-steps-summary .assistant-state-ring{--ring-size:20px;align-items:center}
${A} .assistant-step-failed{color:var(--danger)}
${A} .assistant-step-unknown{color:var(--tone-attention)}
${A} .assistant-step-meta>span:empty{display:none}
${A} .assistant-step-time{font-variant-numeric:tabular-nums}
${A} .assistant-activity-fold:not(:where([data-mw-step] *))>summary:is(:hover,:focus-visible){background:var(--nav-hover)}
${A} .assistant-activity-fold[data-step-focus]>summary:not(:focus-visible){outline:none}
${A} .assistant-activity-detail>[data-check-step]{justify-self:start}
${A} .assistant-steps[data-answered][open]>.assistant-steps-summary{align-items:flex-start}
${A} .assistant-steps[data-answered][open] .assistant-step-slot{height:auto}
${A} .assistant-steps[data-answered][open] .assistant-step-slot>span,${A} .assistant-activity>span:last-child{white-space:pre-wrap;overflow-wrap:anywhere}
${A} .assistant-activity-detail{display:grid;gap:2px;margin:2px 0 4px 19px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
${A} .assistant-activity-detail>p{margin:0}
${A} .assistant-activity-label{margin-right:6px;color:var(--ink-soft)}
${A} .assistant-activity-raw>summary{width:fit-content;cursor:pointer;color:var(--ink-soft)}
${A} .assistant-activity-raw>p{margin:2px 0 0}
`;

/** D-reviewed B58 float body; its owner supplies width and height. Shared by hosted plugin pages and the workbench. */
export const SUBTASK_CONVERSATION_STYLES = `
  .mw-subtask { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; overflow: auto; color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: var(--r-card); box-shadow: var(--lift-2); }
  .mw-subtask[hidden] { display: none; }
  .mw-subtask__head { display: flex; align-items: center; gap: 6px; padding: 8px; border-bottom: 1px solid var(--line); flex: none; }
  .mw-subtask__head > strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-title); }
  .mw-subtask__head > .mw-btn { flex: none; }
  .mw-subtask__context { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 8px; border-bottom: 1px solid var(--line); background: var(--surface-soft); flex: none; }
  .mw-subtask__context:empty { display: none; }
  .mw-subtask__parent { flex: 1; min-width: 0; overflow: hidden; }
  .mw-subtask__parent > .mw-btn { max-width: 100%; color: var(--muted); }
  .mw-subtask__parent [data-slot="button-label"] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-subtask__controls { display: flex; gap: 6px; flex: none; }
  /* Keep a complete touch target reachable; very short floats scroll their outer content instead of clipping it. */
  .mw-subtask__thread { flex: 1; min-height: 96px; overflow: auto; overscroll-behavior: contain; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
  .mw-subtask__thread > * { flex: none; min-width: 0; }
  .mw-subtask__intro h3 { font-size: 15px; line-height: 1.6; margin: 0 0 4px; font-weight: var(--weight-title); }
  .mw-subtask__intro > p { font-size: 12px; line-height: 1.6; color: var(--muted); margin: 0 0 9px; }
  .mw-subtask__state { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
  .mw-subtask__state > .mw-state-ring { width: 14px; height: 14px; }
  .mw-subtask__messages { display: grid; gap: 14px; }
  .mw-subtask__message { min-width: 0; font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
  .mw-subtask__who { font-size: 11px; color: var(--muted); margin-bottom: 7px; }
  .mw-subtask__words > :first-child { margin-top: 0; }
  .mw-subtask__words > :last-child { margin-bottom: 0; }
  .mw-subtask__words :is(img, video, pre, table) { max-width: 100%; }
  .mw-subtask__words pre { overflow: auto; }
  .mw-subtask__message[data-role="user"] .mw-subtask__words { padding: 10px 12px; border-radius: var(--r-card); background: var(--wash); }
  .mw-subtask__message[data-role="notice"], .mw-subtask__receipt { font-size: 11px; line-height: 1.6; color: var(--muted); }
  .mw-subtask__receipt { margin: 6px 0 0; }
  .mw-subtask__detail { font-size: 12px; line-height: 1.6; color: var(--ink-soft); margin-bottom: 12px; }
  .mw-subtask__detail > summary { padding: 6px 0; cursor: pointer; color: var(--muted); }
  .mw-subtask__detail-body { overflow-wrap: anywhere; }
  .mw-subtask__answers { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .mw-subtask__children { display: grid; gap: 6px; }
  .mw-subtask__children:empty { display: none; }
  .mw-subtask__children > p { font-size: 12px; color: var(--muted); margin: 0; }
  .mw-subtask__child > .mw-btn { flex: 1; justify-content: flex-start; min-width: 0; }
  .mw-subtask__child { display: flex; align-items: center; min-width: 0; gap: 6px; }
  .mw-subtask__child > .mw-state-ring { width: 14px; height: 14px; flex: none; }
  .mw-subtask__children [data-slot="button-label"] { overflow: hidden; text-overflow: ellipsis; }
  .mw-subtask__feedback { flex: none; max-height: 30%; overflow: auto; padding: 10px 12px; font-size: 12px; color: var(--ink-soft); }
  .mw-subtask__feedback:empty { display: none; }
  .mw-subtask__latest { display: flex; justify-content: center; flex: none; }
  .mw-subtask__latest[hidden] { display: none; }
  .mw-subtask__composer { flex: none; min-width: 0; padding: 10px; border-top: 1px solid var(--line); background: var(--surface-soft); }
  .mw-subtask__composer .mw-composer { width: 100%; box-shadow: none; }
  .mw-subtask__plain { white-space: pre-wrap; }
  /* This float has one owner control in its context row; the shared composer handles messages only. */
  .mw-subtask__composer [data-composer-stop] { display: none; }
  .mw-subtask__composer textarea { min-height: 56px; max-height: 110px; }
  .mw-subtask :is(button, summary, [tabindex]):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (pointer: coarse), (max-width: 600px) {
    .mw-subtask .mw-btn, .mw-subtask__detail > summary { min-height: 44px; }
    .mw-subtask__head > .mw-btn { width: 44px; min-width: 44px; }
    .mw-subtask__context { flex-wrap: wrap; }
  }
`;

/**
 * The arrival components (`primitives/arrival.ts`): the wordmark and its caption, short-line progress, the bar's
 * context and status blocks, the goal track, the file list, the project brief, a button's Enter key and the mixed
 * checkbox. Tokens only; motion is opacity and transform, from the shared durations and curves.
 */
const ARRIVAL_COMPONENT_HEAD = `
  /* ───────── Wordmark and caption ───────── */
  .mw-wordmark { position: relative; display: inline-block; white-space: nowrap; font-size: 17px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; line-height: 1; color: var(--ink); }
  .mw-wordmark__caret { position: absolute; left: calc(100% + .08em); bottom: .04em; width: .36em; height: .07em; border-radius: 1px; background: var(--accent); opacity: 0; }
  .mw-wordmark[data-pace="ritual"][data-state="done"] .mw-wordmark__caret { opacity: 1; background: currentColor; }
  .mw-caption { display: inline-grid; grid-template-columns: repeat(2, max-content); column-gap: .27em; min-height: 24px; align-content: center; padding: 2px 6px; margin: -2px -6px; border: 0; border-radius: 6px; background: none; color: var(--muted); font: inherit; font-size: 13px; letter-spacing: -.005em; text-align: left; cursor: pointer; transition: opacity var(--dur-move, 250ms) var(--ease-quint), visibility 0s var(--dur-move, 250ms); }
  .mw-caption:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, 1px); }
  .mw-caption__row { white-space: nowrap; }
  .mw-caption__ini { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-caption[data-animated="true"] .mw-caption__l { opacity: 0; }
  .mw-caption .mw-caption__l.is-on { opacity: 1; }

  /* ───────── Short-line progress ───────── */
  .mw-steps { display: flex; align-items: center; gap: 4px; margin: 0 0 0 4px; padding: 0; list-style: none; }
  .mw-steps li { display: flex; align-items: center; padding: 12px 3px; }
  .mw-steps li > span { display: block; width: 15px; height: 3px; border-radius: 3px; background: var(--line-strong); transition: background-color var(--dur-arrive, 420ms) var(--ease-quint), transform var(--dur-arrive, 420ms) var(--ease-quint); }
  .mw-steps li.is-done > span { background: color-mix(in srgb, var(--accent) 45%, var(--desk)); }
  .mw-steps li[aria-current="step"] > span { background: var(--accent); transform: scaleX(1.6); }

  /* ───────── The bar's context and status blocks ───────── */
  .mw-bar-context { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .mw-bar-context__mark { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: 50%; color: var(--ink-soft); background: var(--rail); box-shadow: 0 0 0 1px var(--line); }
  .mw-bar-context__mark .project-monogram { width: 40px; height: 40px; border-radius: 50%; font-size: 15px; }
  .mw-bar-context__mark svg { width: 20px; height: 20px; stroke-width: 1.6; }
  .mw-bar-context__text { min-width: 0; display: grid; }
  .mw-bar-context__text strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-bar-context__text small { font-size: 12px; line-height: 16px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-bar-status { display: flex; align-items: center; gap: 12px; min-width: 0; height: var(--composer-h, 50px); padding: 0 4px; }
  .mw-bar-status__tile { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--rail); color: var(--ink-soft); }
  .mw-bar-status__tile svg { width: 16px; height: 16px; }
  .mw-bar-status__tile .mw-spinner { color: var(--ink); }
  .mw-bar-status__text { min-width: 0; display: grid; }
  .mw-bar-status__text strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-bar-status__text small { font-size: 12px; line-height: 16px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The Enter key a primary button names (“继续 ↵”). */
  .mw-btn__key { margin-left: 6px; font: inherit; font-size: 15px; line-height: 1; opacity: .62; }

  /* ───────── Goal track ───────── */
  .mw-progress-track { display: flex; gap: 4px; margin: 26px 0 0; padding: 0; list-style: none; }
  .mw-progress-track > li { flex: 1 1 0; min-width: 0; display: grid; gap: 8px; }
  .mw-progress-track__bar { display: block; height: 6px; border-radius: 3px; background: var(--line-strong); transform-origin: 0 50%; transition: background-color var(--dur-move, 250ms) var(--ease-quint); }
  .mw-progress-track > li[data-s="done"] .mw-progress-track__bar { background: var(--ink-soft); }
  .mw-progress-track > li[data-s="doing"] .mw-progress-track__bar { background: var(--accent); }
  .mw-progress-track__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--faint); font-size: 12px; line-height: 16px; }
  .mw-progress-track > li[data-s="done"] .mw-progress-track__name { color: var(--muted); }
  .mw-progress-track > li[data-s="doing"] .mw-progress-track__name { color: var(--ink); font-weight: var(--weight-control, 500); }
  /* A crowded track names nothing: the card above it already names the goal in play. */
  .mw-progress-track.is-dense .mw-progress-track__name { display: none; }

  /* ───────── File list ───────── */
`;

export const FILE_LIST_STYLES = `
  .mw-file-group + .mw-file-group { margin-top: 20px; }
  .mw-file-group__head { display: flex; align-items: center; gap: 12px; min-height: 40px; cursor: default; }
  label.mw-file-group__head { cursor: pointer; }
  .mw-file-group__head > .mw-check { margin: 0; }
  .mw-file-group__ic { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 8px; background: var(--rail); color: var(--ink-soft); }
  .mw-file-group__ic svg { width: 16px; height: 16px; }
  .mw-file-group__text { flex: 1; min-width: 0; display: grid; }
  .mw-file-group__text strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; }
  .mw-file-group__text small { font-size: 12px; line-height: 16px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-file-group__count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-file-group__x { opacity: 0; transition: opacity var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-file-group__head:hover .mw-file-group__x, .mw-file-group__head:focus-within .mw-file-group__x, .mw-file-group__x:focus-visible { opacity: 1; } @media (hover: none) { .mw-file-group__x { opacity: 1; } }
  .mw-file-group__note { margin: 0; padding: 4px 0 0 40px; color: var(--faint); font-size: 12px; }
  .mw-file-list { display: flex; flex-direction: column; gap: 1px; margin: 0; padding: 0 0 0 40px; list-style: none; }
  .mw-file-row { display: grid; grid-template-columns: minmax(6em, 1fr) auto auto; align-items: center; gap: 12px; min-height: 36px; padding: 2px 4px 2px 8px; margin-left: -8px; border-radius: var(--r-row, 10px); transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-file-row:hover { background: var(--nav-hover); }
  .mw-file-row__label { display: flex; align-items: center; gap: 10px; min-width: 0; cursor: inherit; }
  label.mw-file-row__label { cursor: pointer; }
  .mw-file-row__label > .mw-check { margin: 0; }
  .mw-file-row__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--ink); }
  .mw-file-row__name.is-off { color: var(--muted); }
  .mw-file-row__size, .mw-file-row__state { color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* A size is short; a receipt's detail (why a file was not read) may be long. It gives way with an ellipsis, and its title carries the whole of it. */
  .mw-file-row__size { max-width: 16em; overflow: hidden; text-overflow: ellipsis; }
  .mw-file-row__x { opacity: 0; transition: opacity var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-file-row:hover .mw-file-row__x, .mw-file-row:focus-within .mw-file-row__x, .mw-file-row__x:focus-visible { opacity: 1; } @media (hover: none) { .mw-file-row__x { opacity: 1; } }
  .mw-file-row.is-todo { grid-template-columns: minmax(0, 1fr) auto; }
  .mw-file-list.is-receipts { padding-left: 0; margin-top: 12px; }
  .mw-file-kind { display: inline-grid; place-items: center; flex: none; min-width: 34px; height: 18px; padding: 0 5px; border-radius: 6px; font-size: 11px; font-weight: var(--weight-title, 600); letter-spacing: .02em; background: color-mix(in srgb, var(--mark-slate, var(--ink-soft)) 12%, transparent); color: var(--mark-slate, var(--ink-soft)); }
  .mw-file-kind--pdf { background: color-mix(in srgb, var(--mark-clay, var(--red)) 12%, transparent); color: var(--mark-clay, var(--red)); }
  .mw-file-kind--doc, .mw-file-kind--docx { background: color-mix(in srgb, var(--mark-blue, var(--accent)) 12%, transparent); color: var(--mark-blue, var(--accent)); }
  .mw-file-group .mw-status { font-size: 12px; }
`;

const ARRIVAL_COMPONENT_TAIL = `

  /* The checkbox's mixed state: only some of a group's files are chosen. */
  .mw-check:indeterminate, .mw-check[data-mixed] { border-color: var(--action); background: var(--action); }
  .mw-check:indeterminate::after, .mw-check[data-mixed]::after { content: ""; width: 8px; height: 2px; border-radius: 1px; background: var(--action-ink); }

  /* ───────── Brief ───────── */
  .mw-brief { box-sizing: border-box; width: min(100%, 860px); margin: 0 auto; padding: clamp(32px, 8vh, 84px) clamp(24px, 4vw, 56px) 48px; display: flex; flex-direction: column; }
  .mw-brief__kicker { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin: 0; color: var(--muted); font-size: 12px; }
  .mw-brief__kicker > span:not(.mw-status) { position: relative; }
  .mw-brief__kicker > span:not(.mw-status):not(:first-child)::before, .mw-brief__kicker > .mw-status + span::before { content: ""; position: absolute; left: -8px; top: 50%; width: 2px; height: 2px; margin-top: -1px; border-radius: 50%; background: var(--faint); }
  .mw-brief__title { margin: 14px 0 0; font-size: 30px; font-weight: var(--weight-title, 600); line-height: 1.25; letter-spacing: -.03em; color: var(--ink); text-wrap: balance; overflow-wrap: anywhere; }
  .mw-brief__desc { margin: 14px 0 0; max-width: 38em; color: var(--ink-soft); font-size: 15px; line-height: 1.75; text-wrap: pretty; }
  .mw-brief__desc.is-missing { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: var(--muted); }
  .mw-brief__desc.is-missing svg { flex: none; width: 14px; height: 14px; margin-top: 4px; }
  .mw-brief__focus { position: relative; isolation: isolate; overflow: hidden; margin-top: 36px; padding: 22px 28px 28px; border-radius: var(--r-sheet, 14px); background: var(--surface-soft); }
  .mw-brief__focus::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none; background: radial-gradient(ellipse at 96% 4%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 75%); }
  .mw-brief__focus > header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 12px; }
  .mw-brief__focus-label { display: inline-flex; align-items: center; gap: 8px; color: var(--accent); font-weight: var(--weight-control, 500); }
  .mw-brief__focus-label::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .mw-brief__focus-count { color: var(--muted); font-variant-numeric: tabular-nums; }
  .mw-brief__focus-count b { color: var(--ink); font-weight: var(--weight-title, 600); font-size: 15px; margin-right: 1px; }
  .mw-brief__focus h2 { margin: 12px 0 0; font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.35; letter-spacing: -.025em; text-wrap: balance; }
  .mw-brief__focus > p { margin: 6px 0 0; max-width: 40em; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
  .mw-brief__focus.is-empty { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-block: 18px; }
  .mw-brief__focus.is-empty::before { display: none; }
  .mw-brief__focus.is-empty h2 { margin: 0; font-size: 15px; }
  /* The action may be longer than the card is wide (a longer language, a narrow phone): it gives way with an ellipsis instead of running past the card. */
  .mw-brief__focus.is-empty .mw-btn { min-width: 0; max-width: 100%; }
  .mw-brief__focus.is-empty .mw-btn [data-slot="button-label"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-brief__focus.is-empty p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.8; }
  .mw-brief__cols { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: clamp(24px, 4vw, 56px); margin-top: 44px; }
  .mw-brief__sec > h2 { margin: 0 0 10px; font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
  .mw-brief__list { display: flex; flex-direction: column; gap: 1px; margin: 0 -8px; }
  .mw-brief__list .mw-dir-row--meta { height: auto; min-height: 40px; padding-block: 7px; border-radius: var(--r-row, 10px); }
  .mw-brief__quiet { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.7; }
  .mw-brief__hint { margin: 0 0 6px; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .mw-brief__recent { margin: 0; padding: 0; list-style: none; }
  .mw-brief__recent li { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--line); font-size: 13px; line-height: 1.5; }
  .mw-brief__recent li:last-child { border-bottom: 0; }
  .mw-brief__recent time { color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; padding-top: 1px; }
  .mw-brief__facts { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 44px 0 0; padding-top: 16px; border-top: 1px solid var(--line); color: var(--faint); font-size: 12px; }
  .mw-brief__sec .mw-file-list { padding-left: 0; }
  .mw-brief__sec .mw-file-row { margin-left: -8px; padding-left: 8px; }
  .mw-brief__sec .mw-collapsible { margin-top: 8px; font-size: 13px; }
  /* Specimens on the component board. */
  .mw-arrival-demo { display: flex; align-items: center; gap: 24px; }
  .mw-arrival-demo .mw-wordmark { font-size: 30px; }
  .mw-arrival-bar-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 32px; padding: 12px 16px; border-radius: var(--r-sheet, 14px); background: var(--desk); }
  .mw-arrival-wide { width: min(100%, 720px); }
  .mw-arrival-brief { width: 100%; max-height: 560px; overflow: auto; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow); }
  .mw-arrival-brief .mw-brief { padding-block: 32px; }
  @media (max-width: 980px) { .mw-brief__cols { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 600px) { .mw-brief { padding-inline: 20px; } }
`;

export const ARRIVAL_COMPONENT_STYLES = ARRIVAL_COMPONENT_HEAD + FILE_LIST_STYLES + ARRIVAL_COMPONENT_TAIL;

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

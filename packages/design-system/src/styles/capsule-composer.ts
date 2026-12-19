import { iconMask } from "../icons.js";
import { BAR_CIRCLE } from "./workspace-frame.js";

/**
 * The workbench's one input (decisions 101 and 104; docs/design/whole-product): the platform's composer drawn as one capsule.
 * While the words fit one line (`data-rest`, kept by browser/composer-view.ts; a turn running with nothing written too, stop in send's place) it is one row — the state circle's place, who it
 * goes to when that is not plainly the Assistant, the words, what to bring, send; past one line the words take the rows above
 * and the rest stays where it was, so nothing under the hand moves. The parts are the composer's own elements; the foot lets
 * its two groups into the box's columns.
 *
 * `--capsule-state` and `--capsule-key` are the room the page's own circle and key take at the foot (the workbench's state
 * circle and the conversation's key; nothing where a page has none).
 */
const IN = ":is(.assistant-composer, .assistant-task-input .mw-subtask__composer) > .mw-composer";
const BOX = `${IN} > .mw-composer__box`;
/** The input's whole ground: the composer, and the rows the Assistant puts over the words. */
const DOCK = ".mw-capsule";
const ROWS = ":is(.assistant-context-strip, .assistant-next-row)";
const REST = `${IN}[data-rest]`;
const ASSISTANT = ".assistant-composer[data-composer-tools-in-add] > .mw-composer";
/** Three rows where narrow; a page in front names who the words go to at its own top, so its input stays one line (the person's choice, 91-4). */
const PHONE = `${BOX}:not([data-receiver="page"] *):has(.mw-composer__to, .mw-btn-group:not([data-composer-tools-in-add] *), .work-item-pill:not([hidden]))`;
/** A page in front is who the words go to, and its one choice is the only one: that needs no 更多 to hold it. */
const LONE = `[data-receiver="page"] ${IN}:has(.mw-composer__controls > .mw-select-picker:only-child)`;

export const CAPSULE_COMPOSER_STYLES = `
  :is(${DOCK}, .work-line-row) { --capsule-pad: 9px; --capsule-h: 38px; --capsule-gap: 8px; --bar-circle-size: var(--capsule-h); --capsule-radius: calc(var(--capsule-h) / 2); }
  ${DOCK} { --capsule-state: 0px; --capsule-key: 0px; position: relative; min-width: 0; border-radius: 22px; background: var(--paper); box-shadow: var(--lift-2); transition: box-shadow var(--dur-hover) var(--ease-quint); }
  ${DOCK}:not([data-child-record]):has(> .assistant-composer > .mw-composer[data-rest]):not(:has(> ${ROWS}:not([hidden]))) { border-radius: calc(var(--capsule-radius) + var(--capsule-pad)); }
  ${DOCK}:has(${BOX}:focus-within) { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent), 0 5px 24px -7px color-mix(in srgb, var(--accent) 18%, transparent); }
  ${DOCK}:has(${BOX}[data-dropping]) { box-shadow: 0 0 0 2px var(--accent), var(--lift-2); }
  ${DOCK}:has(${IN}[data-state="failed"]) { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--red) 55%, transparent), var(--lift-2); }
  /* What the next Send carries, and the next steps: rows over the words that give way as soon as there is none. */
  ${DOCK} > ${ROWS} { padding: 10px 12px 0; overflow: hidden; }
  ${DOCK} > ${ROWS}[hidden] { display: none; }
  ${DOCK} > ${ROWS}[data-leaving] { position: absolute; pointer-events: none; }
  ${DOCK} > .assistant-next-row .mw-ix-steps { --mw-ix-step-h: 27px; gap: 7px; overflow-x: auto; scrollbar-width: none; }
  ${DOCK} > .assistant-next-row .mw-ix-step { padding: 0 10px; border-radius: 99px; background: var(--control-fill-hover); box-shadow: none; color: var(--ink-soft); font-size: 12px; }
  ${DOCK} > .assistant-next-row .mw-ix-step:hover { background: var(--nav-press); color: var(--ink); }
  .assistant-composer { position: relative; }
  ${IN} { --composer-row: 1; width: 100%; }
  /* A standing condition is a row of the capsule like the others: inside its round corners, its action a quiet word. */
  ${IN} > .mw-composer__notice { flex-wrap: nowrap; margin: 0; padding: 9px 16px 0; }
  ${IN} > .mw-composer__notice > .mw-composer__notice-text { flex: 1 1 0; }
  ${IN} > .mw-composer__notice > .mw-btn { min-width: 0; margin: 0; padding: 0 2px; background: none; box-shadow: none; color: var(--accent); font-size: 12px; }
  ${BOX} {
    display: grid; grid-template-columns: var(--capsule-state) auto auto minmax(0, 1fr) auto var(--capsule-before-add, 0px) auto auto; align-items: center; align-content: end;
    box-sizing: border-box; min-height: calc(var(--capsule-h) + var(--capsule-pad) * 2); padding: var(--capsule-pad);
  }
  /* The outline is the capsule's, round its own corners: none of the box's, the read-only one included. */
  ${IN}:is(*, [data-notice][data-state]) > .mw-composer__box:is(*, :focus-within, [data-dropping]) { border-radius: inherit; background: none; box-shadow: none; }
  ${BOX} :is(.mw-composer__foot, .mw-composer__start) { display: contents; }
  /* Rows, top to bottom: what the page adds, the words, the one status line, the foot. */
  ${BOX} > * { grid-column: 1 / -1; }
  ${BOX} > .mw-cmdchip { grid-row: 1; margin: 2px 4px 6px; }
  ${BOX} > .mw-cmdprompt { grid-row: 2; margin: 0 4px 6px; }
  ${BOX} > .mw-composer__files { grid-row: 3; padding: 0 0 8px; }
  ${BOX} > .mw-composer__restore { grid-row: 4; padding: 0 8px 6px; }
  ${BOX} > .mw-composer__text { grid-area: 5 / 1 / 6 / -1; padding: 4px 8px 9px; }
  ${BOX} > .mw-composer__status { grid-row: 6; padding: 0 8px 8px; }
  ${BOX} > .mw-composer__text > .mw-composer__input:not(#mw-composer) { box-sizing: border-box; height: auto; min-height: 24px; max-height: min(40dvh, 320px); padding: 0; font-size: 15px; line-height: 24px; }
  ${REST} > .mw-composer__box > .mw-composer__text { grid-area: 7 / 4 / 8 / 5; padding: 0 var(--capsule-gap); }
  ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 24px; max-height: 24px; overflow: hidden; resize: none; }
  ${IN} .mw-composer__input:placeholder-shown { text-overflow: ellipsis; }
  ${IN} .mw-composer__input::placeholder { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The foot: each part keeps its column in both. */
  ${IN} .mw-composer__to { grid-area: 7 / 2; min-width: 0; margin-inline: 6px 0; padding: 0; }
  ${IN} .mw-composer__to .mw-tag { max-width: 12em; cursor: pointer; }
  ${REST} .mw-composer__to .mw-tag { max-width: 9em; }
  ${IN} .work-item-pill { grid-area: 7 / 3; margin-inline: 6px 0; }
  /* The scene's own choices wait behind 更多, above the box. */
  ${IN} .mw-composer__more { display: block; grid-area: 7 / 5; margin: 0; }
  ${IN} .mw-composer__controls { position: absolute; z-index: 60; right: 0; bottom: calc(100% + 8px); display: none; flex-wrap: wrap; gap: 4px; max-width: 100%; margin: 0; padding: 6px; border-radius: 12px; background: var(--popover); box-shadow: var(--lift-3); animation: craft-rise-from-bar var(--dur-move) var(--ease-quint); }
  ${IN} .mw-composer__more:has(> [aria-expanded="true"]) + .mw-composer__controls { display: flex; }
  /* One choice alone stands beside who the words go to, as quiet as a word; while the next send changes nothing it wears a lock
     (the sentence that says so is read with the box and stands in it until something is written, so it takes no row of its own). */
  ${LONE} .mw-composer__more { display: none; }
  ${LONE} .mw-composer__controls { position: static; display: flex; grid-area: 7 / 3; margin-inline: 4px 0; padding: 0; background: none; box-shadow: none; animation: none;
    > .mw-select-picker { min-width: 0; max-width: 12em; }
    .mw-select-picker__trigger { gap: 5px; height: 28px; min-height: 28px; padding: 0 22px 0 7px; border-color: transparent; border-radius: var(--r-tag, 6px); background-color: transparent; background-position: right 6px center; background-size: 12px; box-shadow: none; color: var(--ink-soft); font-size: 13px;
      > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      &:hover:not(:disabled) { border-color: transparent; background-color: var(--control-fill-hover); color: var(--ink); }
    }
  }
  ${LONE}[data-rest] > .mw-composer__box { grid-template-columns: var(--capsule-state) auto auto minmax(96px, 1fr) auto var(--capsule-before-add, 0px) auto auto; }
  ${LONE}[data-notice="readonly"] { > .mw-composer__notice:has(use[href="#icon-lock"]):not(:has(> .mw-btn)) { display: none; }
    .mw-select-picker__trigger::before { content: ""; flex: none; width: 13px; height: 13px; background: currentColor; --lock: ${iconMask("lock")} center / contain no-repeat; -webkit-mask: var(--lock); mask: var(--lock); }
  }
  ${IN} .mw-composer__start > .mw-compose__anchor { grid-area: 7 / 7; }
  /* The conversation key sits just before ＋, or before the actions when a child takes no attachments. */
  @supports (anchor-name: --x) {
    ${IN} .mw-composer__start > .mw-compose__anchor,
    ${BOX}:not(:has([data-composer-add])) .mw-composer__end { anchor-name: --composer-add; }
  }
  /* The trailing keys keep their full width. The receiver name can yield room, the hit targets cannot. */
  ${IN} .mw-composer__end { grid-area: 7 / 8; min-width: max-content; margin-inline: var(--capsule-gap) 0; gap: var(--capsule-gap); }
  ${BOX} :is(.mw-tag, .mw-tag button, .work-item-pill, .work-item-pill button, .mw-upload .mw-btn, .mw-cmdchip .mw-btn) { border-radius: var(--capsule-radius); }
  /* Pages and the subtask composer use separate circles for each action. */
  ${IN} .mw-composer__end > .mw-btn-group { gap: var(--capsule-gap); }
  .mw-capsule__state, .work-line-slot .work-expand,
  ${BOX} :is([data-composer-more], [data-composer-add], [data-composer-send], [data-compose-menu-toggle], [data-composer-stop]) {
    ${BAR_CIRCLE}
    --joined-radius: 50%; --r-control: 50%;
    min-width: var(--capsule-h); min-height: var(--capsule-h); font-size: 12px;
    &:disabled { background: var(--control-fill); color: var(--muted); box-shadow: none; cursor: not-allowed; }
    &[data-composer-stop]:not(:disabled) { color: var(--red); }
  }
  /* An explicit redirect or queue keeps its full name above the round key, even on a phone. */
  ${BOX}:has([data-composer-mode]) { align-items: end; }
  ${IN} .mw-composer__end:has([data-composer-mode]) { margin-top: calc(1lh + 4px); }
  ${IN} [data-composer-mode] > svg { display: block; }
  ${IN} [data-composer-mode] > [data-slot=button-label] { position: absolute; bottom: calc(100% + 4px); inset-inline-end: 0; white-space: nowrap; pointer-events: none; }
  /* Conversation titles stay in the header. Give the words a little more room beside the clock. */
  ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 12px; }
  .work-line-slot:has([data-composer-tools-in-add]) .work-expand,
  ${ASSISTANT} > .mw-composer__box [data-composer-add] {
    background: transparent; box-shadow: none;
    &:is(:hover, [aria-expanded="true"]):not(:disabled) { background: var(--control-fill-hover); color: var(--ink); box-shadow: none; }
  }
  ${ASSISTANT} > .mw-composer__box [data-composer-add] > svg { width: 20px; height: 20px; }
  ${ASSISTANT} .mw-composer__start .mw-compose__menu:has([data-composer-control]) { right: 0; left: auto; }
  /* A single raised action with two hit targets. Keep the menu anchored to the composer. */
  ${ASSISTANT} .mw-composer__end {
    --send-width: 53px; --delivery-width: 34px; --send-inset: 16px;
    > .mw-btn-group { gap: 0; }
    :is([data-composer-send], [data-compose-menu-toggle]) {
      --joined-radius: 0; --r-control: var(--capsule-radius);
      display: inline-flex; justify-content: center; align-items: center; border-radius: var(--capsule-radius);
      box-shadow: none; font-size: 13px; font-weight: 550; line-height: 1; white-space: nowrap;
      &:not(:disabled) { background: var(--ink); color: var(--paper); }
      &:is(:hover, [aria-expanded="true"]):not(:disabled) { color: var(--paper); background: color-mix(in srgb, var(--ink) 85%, var(--paper)); box-shadow: none; }
    }
    [data-composer-send] {
      width: auto; min-width: var(--send-width); padding-inline: var(--send-inset);
      > [data-slot=button-label] { white-space: nowrap; }
      &.mw-btn--icon-only:not([data-loading]) > svg { display: none; }
      &.mw-btn--icon-only:not([data-loading]) > .mw-sr-only { position: static; width: auto; height: auto; margin: 0; clip: auto; }
    }
    .mw-btn-group > [data-composer-send] { min-width: var(--send-width); padding-inline-end: calc(var(--send-inset) - 5px); }
    [data-compose-menu-toggle] {
      width: var(--delivery-width); min-width: var(--delivery-width); padding-inline-end: 3px;
      > svg { width: 15px; height: 15px; }
      &::before { content: ""; position: absolute; inset-inline-start: 0; width: 1px; height: 15px; background: currentColor; opacity: .26; }
    }
  }
  @container mw-composer (min-width: 481px) {
    ${ASSISTANT} .mw-composer__end:has([data-composer-mode]) { margin-top: 0; }
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > svg { display: none; }
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > [data-slot=button-label] { position: static; }
  }
  @container mw-composer (max-width: 480px) {
    ${ASSISTANT} .mw-composer__end [data-composer-mode] > [data-slot=button-label] { color: var(--ink); }
  }
  /* The receipt chip above the words (specs/ai-input-receipts §4.1): shown only while a question waits; its words are what the next Send does and one click switches it. */
  .assistant-composer > .assistant-answer {
    display: inline-flex; align-items: center; max-width: calc(100% - 24px); height: 27px; margin: 10px 12px 0; padding: 0 10px; border: 0; border-radius: 99px; background: var(--control-fill-hover); color: var(--ink-soft);
    font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    &[hidden] { display: none; } &:hover { background: var(--nav-active); color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  /* How things stand, at its start: amber while something waits for the person, the accent while work is under way. */
  .mw-capsule__state { position: absolute; z-index: 2; left: var(--capsule-pad); bottom: var(--capsule-pad);
    &[data-state="wait"] { background: color-mix(in srgb, var(--amber) 11%, var(--paper)); color: var(--amber); } &[data-state="run"] { background: var(--accent-soft); color: var(--accent); }
  }
  ${DOCK}:has(> .mw-capsule__state:not([hidden])) { --capsule-state: var(--capsule-h); }
  /* A finger: 44px targets, in the same height. */
  @media (max-width: 600px), (pointer: coarse) {
    :is(${DOCK}, .work-line-row) { --capsule-pad: 6px; --capsule-h: 44px; }
    ${DOCK} > .assistant-next-row .mw-ix-steps { --mw-ix-step-h: 44px; }
    ${BOX} > .mw-composer__text > .mw-composer__input:not(#mw-composer) { min-height: 44px; padding-block: 10px; font-size: 16px; }
    ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 44px; max-height: 44px; }
    ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 7px; }
    ${ASSISTANT} .mw-composer__end { --send-width: 48px; --delivery-width: 44px; --send-inset: 12px; }
    ${ASSISTANT} .mw-menu__item { min-height: 44px; }
    /* The receiver and its reset are two distinct touch targets. Neither may reach into the words. */
    ${IN} .mw-composer__to .mw-tag:has([data-composer-receiver]):has([data-tag-remove]) { min-width: calc(2 * var(--capsule-h)); }
    ${LONE} .mw-composer__controls .mw-select-picker__trigger { height: 44px; min-height: 44px; }
    .assistant-composer > .assistant-answer { height: 44px; border-radius: 22px; }
  }
  /* Leave the whole line for a draft. The receiver and More sit together above the bottom row,
     where the circle, conversation key, attachment and split send keep their own touch targets. */
  @media (max-width: 600px) {
    :is(${DOCK}, .work-line-row) { --capsule-gap: 4px; }
  }
  /* The side menus can leave less room on a tablet than on a phone. Fit the actual composer. */
  @container mw-composer (max-width: 480px) {
    /* The chooser has no conversation key. Leave its column free for the three send actions. */
    ${PHONE} { grid-template-columns: var(--capsule-h) var(--capsule-key) var(--capsule-h) minmax(0, 1fr) var(--capsule-h); column-gap: var(--capsule-gap); }
    ${PHONE} > .mw-composer__text { grid-area: 5 / 1 / 6 / -1; padding: 0 8px 4px; }
    ${PHONE} .mw-composer__to { grid-area: 7 / 1 / 8 / 5; margin: 0; }
    ${BOX}:has(.work-item-pill:not([hidden])) .mw-composer__to { grid-column-end: 4; }
    ${PHONE} .work-item-pill { grid-area: 7 / 4; min-width: 0; }
    ${PHONE} .mw-composer__more { grid-area: 7 / 5; margin-block-end: var(--capsule-gap); }
    ${PHONE} .mw-composer__start > .mw-compose__anchor { grid-area: 8 / 3; }
    ${PHONE} .mw-composer__end { grid-area: 8 / 4 / 9 / -1; justify-content: flex-end; margin-inline: 0; }
  }
  @container mw-composer (max-width: 370px) {
    ${ASSISTANT}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 5px; }
  }
  /* The return shares the line. Only the text area shrinks when it appears, never the Send target. */
  @container work-input (max-width: 370px) {
    ${ASSISTANT} .mw-composer__end { --send-width: 44px; --send-inset: 8px; }
  }
  /* While a turn runs the choice cannot change, and its stop and send need the room: what is left of it there is the lock. */
  @container mw-composer (max-width: 600px) {
    ${LONE}:has([data-composer-stop]):not([data-notice="readonly"]) .mw-composer__controls { display: none; }
    ${LONE}:has([data-composer-stop]) .mw-composer__controls .mw-select-picker__trigger { gap: 0; padding-inline-end: 7px; background-image: none; font-size: 0; }
  }
  /* A phone's one line keeps its words: the scene's choices come once the person is in it. */
  @media (max-width: 600px) { ${DOCK}[data-receiver="page"]:not(:focus-within) > ${REST} .mw-composer__more { display: none; } }
  /* The narrowest keeps a place to press for the words, and the choice's name rather than its arrow. */
  @media (max-width: 440px) {
    ${LONE}[data-rest] > .mw-composer__box { grid-template-columns: var(--capsule-state) auto auto minmax(52px, 1fr) auto var(--capsule-before-add, 0px) auto auto; }
    ${LONE}[data-rest] > .mw-composer__box > .mw-composer__text { padding-inline: 4px; }
  }
  @media (max-width: 360px) {
    /* The keys sit closer, so the choice and the words keep a place to press. */
    ${DOCK}[data-receiver="page"] { --capsule-gap: 2px; }
    ${LONE}[data-rest] .mw-composer__controls .mw-select-picker__trigger { gap: 4px; padding-inline: 5px 0; background-image: none; }
  }
`;

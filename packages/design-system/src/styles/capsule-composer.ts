/**
 * The workbench's one input (decisions 101 and 104; docs/design/whole-product): the platform's composer drawn as one capsule.
 * While the words fit one line (`data-rest`, kept by browser/composer-view.ts) it is one row — the state circle's place, who it
 * goes to when that is not plainly the Assistant, the words, what to bring, send; past one line the words take the rows above
 * and the rest stays where it was, so nothing under the hand moves. The parts are the composer's own elements; the foot lets
 * its two groups into the box's columns.
 *
 * `--capsule-state` and `--capsule-key` are the room the page's own circle and key take at the foot (the workbench's state
 * circle and the conversation's key; nothing where a page has none).
 */
const BOX = ".assistant-composer > .mw-composer > .mw-composer__box";
/** The input's whole ground: the composer, and the rows the Assistant puts over the words. */
const DOCK = ".mw-capsule";
const ROWS = ":is(.assistant-context-strip, .assistant-next-row)";
const IN = ".assistant-composer > .mw-composer";
const REST = ".assistant-composer > .mw-composer[data-rest]";
const PHONE = `${BOX}:has(.mw-composer__to, .mw-btn-group, .work-item-pill:not([hidden]))`;

export const CAPSULE_COMPOSER_STYLES = `
  :is(${DOCK}, .work-line-slot) { --capsule-pad: 9px; --capsule-h: 38px; }
  ${DOCK} { --capsule-state: 0px; --capsule-key: 0px; position: relative; min-width: 0; border-radius: 22px; background: var(--paper); box-shadow: var(--lift-2); transition: box-shadow var(--dur-hover) var(--ease-quint); }
  ${DOCK}:has(> .assistant-composer > .mw-composer[data-rest]):not(:has(> ${ROWS}:not([hidden]))) { border-radius: calc(var(--capsule-h) / 2 + var(--capsule-pad)); }
  ${DOCK}:has(> .assistant-composer .mw-composer__box:focus-within) { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent), 0 5px 24px -7px color-mix(in srgb, var(--accent) 18%, transparent); }
  ${DOCK}:has(> .assistant-composer .mw-composer__box[data-dropping]) { box-shadow: 0 0 0 2px var(--accent), var(--lift-2); }
  ${DOCK}:has(> .assistant-composer > .mw-composer[data-state="failed"]) { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--red) 55%, transparent), var(--lift-2); }
  /* What the next Send carries, and the next steps: rows over the words that give way as soon as there is none. */
  ${DOCK} > ${ROWS} { padding: 10px 12px 0; overflow: hidden; }
  ${DOCK} > ${ROWS}[hidden] { display: none; }
  ${DOCK} > ${ROWS}[data-leaving] { position: absolute; pointer-events: none; }
  ${DOCK} > .assistant-next-row .mw-ix-steps { --mw-ix-step-h: 27px; gap: 7px; overflow-x: auto; scrollbar-width: none; }
  ${DOCK} > .assistant-next-row .mw-ix-step { padding: 0 10px; border-radius: 99px; background: var(--control-fill-hover); box-shadow: none; color: var(--ink-soft); font-size: 12px; }
  ${DOCK} > .assistant-next-row .mw-ix-step:hover { background: var(--nav-press); color: var(--ink); }
  .assistant-composer { position: relative; }
  ${IN} { --composer-row: 1; width: 100%; }
  ${BOX} {
    display: grid; grid-template-columns: var(--capsule-state) auto auto minmax(0, 1fr) auto var(--capsule-key) auto auto; align-items: center; align-content: end;
    box-sizing: border-box; min-height: calc(var(--capsule-h) + var(--capsule-pad) * 2); padding: var(--capsule-pad);
  }
  ${BOX}:is(*, :focus-within, [data-dropping]) { border-radius: inherit; background: none; box-shadow: none; }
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
  ${REST} > .mw-composer__box > .mw-composer__text { grid-area: 7 / 4 / 8 / 5; padding: 0 8px; }
  ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 24px; max-height: 24px; overflow: hidden; resize: none; }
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
  ${IN} .mw-composer__start > .mw-compose__anchor { grid-area: 7 / 7; }
  /* What is placed beside ＋ (the workbench's key that opens the conversation) finds it by this name. */
  @supports (anchor-name: --x) { ${IN} .mw-composer__start > .mw-compose__anchor { anchor-name: --composer-add; } }
  /* The generic one-row composer has its own trailing inset. The capsule already has padding in both states. */
  ${IN} .mw-composer__end { grid-area: 7 / 8; gap: 1px; margin-inline: 0; }
  ${IN} .mw-composer__foot .mw-btn--icon-only { width: 32px; min-width: 32px; height: var(--capsule-h); min-height: var(--capsule-h); border-radius: 10px; color: var(--muted); }
  ${IN} .mw-composer__foot .mw-btn--icon-only:hover:not(:disabled) { color: var(--ink); }
  ${IN} .mw-composer__end [data-composer-send].mw-btn--icon-only { width: var(--capsule-h); min-width: var(--capsule-h); margin-inline-start: 4px; border-radius: 50%; background: var(--action); color: var(--action-ink); }
  ${IN} .mw-composer__end [data-composer-send].mw-btn--icon-only:hover:not(:disabled) { background: var(--action-hover); color: var(--action-ink); }
  ${IN} .mw-composer__end [data-composer-send].mw-btn--icon-only:disabled { background: var(--control-fill-hover); color: var(--muted); opacity: 1; }
  ${IN} .mw-composer__end > .mw-btn-group { margin-inline-start: 4px; }
  ${IN} .mw-composer__end > .mw-btn-group .mw-btn { height: var(--capsule-h); min-height: var(--capsule-h); color: var(--action-ink); }
  ${IN} .mw-composer__end > .mw-btn-group > .mw-btn { padding-inline: 16px 10px; border-start-start-radius: 19px; border-end-start-radius: 19px; }
  ${IN} .mw-composer__end > .mw-btn-group > .mw-compose__anchor .mw-btn { border-start-end-radius: 19px; border-end-end-radius: 19px; }
  /* The receipt chip above the words (specs/ai-input-receipts §4.1): shown only while a question waits; its words are what the next Send does and one click switches it. */
  .assistant-composer > .assistant-answer {
    display: inline-flex; align-items: center; max-width: calc(100% - 24px); height: 27px; margin: 10px 12px 0; padding: 0 10px; border: 0; border-radius: 99px; background: var(--control-fill-hover); color: var(--ink-soft);
    font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    &[hidden] { display: none; } &:hover { background: var(--nav-active); color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  /* How things stand, at its start: amber while something waits for the person, the accent while work is under way. */
  .mw-capsule__state { position: absolute; z-index: 2; left: var(--capsule-pad); bottom: var(--capsule-pad); display: grid; place-items: center; width: var(--capsule-h); height: var(--capsule-h); margin: 0; padding: 0; border: 0; border-radius: 50%; background: var(--control-fill); color: var(--muted); cursor: pointer;
    svg { width: 18px; height: 18px; } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[data-state="wait"] { background: color-mix(in srgb, var(--amber) 11%, var(--paper)); color: var(--amber); } &[data-state="run"] { background: var(--accent-soft); color: var(--accent); }
  }
  ${DOCK}:has(> .mw-capsule__state) { --capsule-state: var(--capsule-h); }
  /* A finger: 44px targets, in the same height. */
  @media (max-width: 600px), (pointer: coarse) {
    :is(${DOCK}, .work-line-slot) { --capsule-pad: 6px; --capsule-h: 44px; }
    ${DOCK} > .assistant-next-row .mw-ix-steps { --mw-ix-step-h: 44px; }
    ${BOX} > .mw-composer__text > .mw-composer__input:not(#mw-composer) { min-height: 44px; padding-block: 10px; font-size: 16px; }
    ${REST} > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 44px; max-height: 44px; }
    ${IN} .mw-composer__foot .mw-btn--icon-only { width: 44px; min-width: 44px; }
    /* The receiver and its reset are two distinct touch targets. Neither may reach into the words. */
    ${IN} .mw-composer__to .mw-tag:has([data-composer-receiver]):has([data-tag-remove]) { min-width: calc(2 * var(--capsule-h)); }
    .assistant-composer > .assistant-answer { height: 44px; border-radius: 22px; }
  }
  /* Leave the whole line for a draft. The receiver and More sit together above the bottom row,
     where the circle, conversation key, attachment and split send keep their own touch targets. */
  @media (max-width: 600px) {
    ${PHONE} { grid-template-columns: repeat(3, var(--capsule-h)) minmax(0, 1fr) var(--capsule-h); }
    ${PHONE} > .mw-composer__text { grid-area: 5 / 1 / 6 / -1; padding: 0 8px 4px; }
    ${PHONE} .mw-composer__to { grid-area: 7 / 1 / 8 / 4; margin: 0; }
    ${PHONE} .work-item-pill { grid-area: 7 / 4; min-width: 0; }
    ${PHONE} .mw-composer__more { grid-area: 7 / 5; }
    ${PHONE} .mw-composer__start > .mw-compose__anchor { grid-area: 8 / 3; }
    ${PHONE} .mw-composer__end { grid-area: 8 / 4 / 9 / -1; justify-content: flex-end; }
    ${PHONE} .mw-composer__end :is(.mw-btn--sm, .mw-btn-group > .mw-btn) { padding-inline: 4px; min-width: var(--capsule-h); }
  }
  /* A phone's one line keeps its words: the scene's choices come once the person is in it. */
  @media (max-width: 600px) { ${DOCK}:not(:focus-within) > ${REST} .mw-composer__more { display: none; } }
`;

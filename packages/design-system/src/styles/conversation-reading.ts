import { READING_INDEX_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A made row without room for one line: the name and its menu keep the first line at any width, what it came to and the buttons take the next. */
const STACKED = (row: string): string => `
    .mw-made__row${row} { flex-wrap: wrap; padding-block: 4px; reading-flow: flex-visual; }
    .mw-made__row${row}::after { content: ""; order: 3; flex: 0 0 100%; height: 0; margin-top: -4px; }
    :where(.mw-made__row${row}) > .mw-made__name { flex: 1 1 0; min-height: 32px; }
    .mw-made__row${row} > .mw-made__name > span { white-space: normal; overflow-wrap: anywhere; }
    .mw-made__row${row} > .mw-made__acts { display: contents; }
    .mw-made__row${row} .mw-btn--icon-only { order: 2; }
    .mw-made__row${row} > small, .mw-made__item[data-attention] .mw-made__row${row} > small { order: 4; flex: 1 1 40%; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
    .mw-made__row${row} > .mw-made__count { order: 4; }
    .mw-made__row${row} > small:empty { display: none; }
    .mw-made__row${row} .mw-btn:not(.mw-btn--icon-only) { order: 5; margin-left: auto; }
    .mw-made__row${row} > .mw-state-ring ~ small { padding-left: 26px; }`;

/**
 * Files or commands, one a row, with what each came to in a column of its own and what is behind it under it (`renderEndList`): under a turn's answer,
 * and in a step's record. Names carry the row; numbers and results stay quiet, and only what went wrong has a colour.
 */
export const DONE_LIST_STYLES = `
  .mw-did, .mw-did > li { margin: 0; padding: 0; list-style: none; }
  .mw-did { min-width: 0; color: var(--muted); font-size: 13px; line-height: 20px; }
  .mw-did__row { display: flex; align-items: baseline; gap: 0 24px; box-sizing: border-box; width: 100%; min-width: 0; min-height: 28px; margin: 0; padding: 4px 0; border: 0; border-radius: 4px; background: none; color: inherit; font: inherit; text-align: start; }
  .mw-did__what { min-width: 0; overflow-wrap: anywhere; }
  .mw-did__what > b { color: var(--ink); font-weight: 400; }
  .mw-did__what[data-code] > b { font: 12px/20px var(--font-mono, ui-monospace, monospace); }
  .mw-did__what > small { margin-inline-start: 10px; font-size: 12px; }
  .mw-did__value { flex: none; margin-inline-start: auto; font-size: 12px; text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .mw-did__value[data-failed] { color: var(--red); }
  button.mw-did__row { cursor: pointer; }
  button.mw-did__row:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  button.mw-did__row b { text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 4px; }
  button.mw-did__row:is(:hover, [aria-expanded="true"]) b { text-decoration-color: var(--line-strong); }
  .mw-did__behind { min-width: 0; padding: 2px 0 12px; }
  .mw-did__behind[hidden] { display: none; }
  .mw-did__behind > .mw-process__tail { margin: 0; padding: 2px 0 2px 16px; border-inline-start: 1px solid var(--line-strong); color: var(--ink-soft); font: 12px/1.7 var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; border-radius: 0; background: none; }
  @media (pointer: coarse) { button.mw-did__row { min-height: 44px; align-items: center; } button.mw-did__row b { text-decoration-color: var(--line-strong); } }
  @media (prefers-reduced-motion: no-preference) {
    .mw-did__behind:not([hidden]) { animation: mw-did-in var(--dur-move) var(--ease-quint); }
    button.mw-did__row b { transition: text-decoration-color var(--dur-hover) var(--ease-quint); }
  }
  @keyframes mw-did-in { from { opacity: 0; translate: 0 6px; } }
`;

/**
 * How one turn of a conversation reads (docs/design/conversation-reading/README.md, decision 120). The markup is `ui/reading.ts` in the
 * plugin SDK. The Assistant, Coding and the component board share both. Each part answers to its own width, not the window's: the same
 * turn is read in a floating panel, a whole page and a split pane.
 */
export const CONVERSATION_READING_STYLES = READING_INDEX_STYLES.base + READING_INDEX_STYLES.turns + DONE_LIST_STYLES + `
  /* How it went: one line that keeps its place from the first step to the end. */
  .mw-process { container-type: inline-size; min-width: 0; }
  .mw-process__line { display: flex; align-items: flex-start; gap: 0 6px; box-sizing: border-box; width: fit-content; max-width: calc(100% + 6px); min-height: 28px; margin-left: -6px; padding: 4px 8px 4px 6px; border-radius: 8px; color: var(--muted); font-size: 13px; line-height: 20px; list-style: none; }
  .mw-process__line::-webkit-details-marker { display: none; }
  summary.mw-process__line { cursor: pointer; }
  summary.mw-process__line:hover { background: var(--nav-hover); color: var(--ink-soft); }
  .mw-process__line:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-process__line > i { display: grid; place-items: center; flex: none; width: 18px; height: 20px; font-style: normal; }
  .mw-process__line > i > svg:not(.mw-state-ring) { width: 13px; height: 13px; }
  .mw-process details[open] > .mw-process__line > i > svg:not(.mw-state-ring) { transform: rotate(90deg); }
  /* What was refused is always read whole: it takes a line of its own as soon as the two do not fit beside each other. */
  .mw-process__words { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; min-width: 0; overflow-x: clip; }
  .mw-process__words:has(> .mw-process__declined) { column-gap: 11px; }
  /* The words change from step to step and may be long: they give way, and what already did not come out is never cut with them. */
  .mw-process[data-state="live"] .mw-process__words { flex-wrap: nowrap; }
  .mw-process__beside { flex: none; margin-inline-start: 10px; color: var(--muted); }
  .mw-process__amiss { flex: none; color: var(--red); }
  .mw-process__amiss::before { content: "· "; color: var(--faint); }
  .mw-process__text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Words that change in place keep to one line; what a turn came to is read whole. */
  .mw-process[data-state="ended"]:not([data-brief]) .mw-process__text { white-space: normal; overflow-wrap: anywhere; }
  .mw-process__declined { position: relative; min-width: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  /* The dot between the two hangs in the gap: on a line of its own the refusal has no gap before it, and the dot is clipped. */
  .mw-process__declined::before { content: "·"; position: absolute; left: -8px; color: var(--faint); }
  .mw-process__words > time { flex: none; color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-process[data-state="live"] .mw-process__text { color: var(--ink-soft); }
  .mw-process:is([data-state="waiting"], [data-state="paused"]) .mw-process__text { color: var(--ink); }
  .mw-process__steps { display: grid; gap: 2px; margin: 4px 0 4px 2px; padding: 0 0 0 16px; border-left: 1px solid var(--line); list-style: none; color: var(--ink-soft); font-size: 13px; line-height: 20px; }
  .mw-process__step { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 0 8px; padding: 3px 0; }
  .mw-process__step > i { display: grid; place-items: center; height: 20px; color: var(--muted); }
  .mw-process__step > i > svg:not(.mw-state-ring) { width: 13px; height: 13px; }
  .mw-process__step > span { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-process__step small { display: block; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-process__step:is([data-state="failed"], [data-state="verify"]) small { color: var(--ink); }
  .mw-process__detail { grid-column: 2; min-width: 0; margin: 4px 0 6px; }
  .mw-process__detail:empty { display: none; }
  .mw-process__tail { margin: 4px 0 0 24px; padding: 8px 12px; border-radius: 8px; background: var(--control-fill); color: var(--muted); font: 12px/18px var(--font-mono, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-process__detail > .mw-process__tail { margin: 0; }
  .mw-process:has(> details[open]) > .mw-process__tail { display: none; }
  @container (max-width: 520px) {
    .mw-process[data-state="live"] .mw-process__words { flex-wrap: wrap; }
    .mw-process:not([data-brief]) .mw-process__text { white-space: normal; overflow-wrap: anywhere; }
  }

  /* What it made or checked: one thing a row, under the answer. */
  .mw-made { display: grid; gap: 3px; margin: 2px 0 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px; }
  .mw-made__item { container-type: inline-size; min-width: 0; }
  .mw-made__row { display: flex; align-items: center; gap: 4px 10px; min-width: 0; min-height: 40px; padding: 3px 4px; border-radius: 10px; }
  .mw-made__row:has(> .mw-state-ring) { padding-inline-start: 10px; background: color-mix(in srgb, var(--ink) 3%, transparent); }
  .mw-made__row:has(> [data-mw-state="failed"]) { background: color-mix(in srgb, var(--red) 9%, transparent); }
  .mw-made__row > .mw-state-ring { flex: none; }
  .mw-made__verb { flex: none; color: var(--muted); font-size: 12px; }
  .mw-made__name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--ink); font: inherit; font-weight: var(--weight-control, 500); text-align: left; }
  .mw-made__name > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-made__name > svg { flex: none; box-sizing: border-box; width: 29px; height: 34px; padding: 7px 6px; border-radius: 5px; background: var(--control-fill); color: var(--muted); }
  .mw-made__name:has(svg) { gap: 9px; font-size: 15px; font-weight: 600; }
  button.mw-made__name { cursor: pointer; }
  button.mw-made__name:hover > span { text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
  button.mw-made__name:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-made__row > small { flex: 1 1 0; min-width: 4em; overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  .mw-made__item[data-attention] .mw-made__row > small { flex-basis: 40%; color: var(--ink); white-space: normal; overflow-wrap: anywhere; }
  .mw-made__item .mw-made__row > [data-mw-state="failed"] ~ small { color: var(--red); font-weight: 550; }
  .mw-made__count { display: inline-flex; flex: none; gap: 6px; white-space: nowrap; font: 12px/18px var(--font-mono, ui-monospace, monospace); }
  .mw-made__count b { font-weight: 400; }
  .mw-made__count [data-added] { color: var(--green); }
  .mw-made__count [data-removed] { color: var(--red); }
  .mw-made__acts { display: inline-flex; align-items: center; gap: 2px; margin-left: auto; }
  .mw-made__acts > .mw-btn { white-space: nowrap; }
  .mw-made__acts > .mw-btn--ghost { border-color: transparent; background: none; box-shadow: none; color: var(--ink-soft); }
  .mw-made__acts > .mw-btn--ghost:is(:hover, [aria-expanded="true"]) { background: var(--nav-hover); color: var(--ink); }
  .mw-made__changes { min-width: 0; margin: 2px 4px 6px; padding: 8px; border-radius: 8px; background: var(--paper); overflow: hidden; }
  .mw-made__changes[hidden] { display: none; }
  @container (max-width: 480px) {${STACKED("")}
  }
  /* A row with numbers of lines, which are never cut, runs out of room for its name sooner. */
  @container (max-width: 560px) {${STACKED(".mw-made__row--counted")}
  }

  /* How it came out (115-7): what is left in two lines each, then one quiet line of words. Weight, alignment and room set them apart; the one colour is the dot and the word of what went wrong. */
  .mw-turn-end { min-width: 0; color: var(--muted); font-size: 13px; line-height: 20px; }
  .mw-turn-end__left, .mw-turn-end__left > li { margin: 0; padding: 0; list-style: none; }
  .mw-turn-end__left { display: grid; gap: 12px; padding-top: 4px; }
  .mw-turn-end__left > .mw-turn-end__item { position: relative; min-width: 0; padding-inline-start: 20px; }
  .mw-turn-end__item::before { content: ""; position: absolute; inset-inline-start: 0; top: 7px; width: 7px; height: 7px; border-radius: 50%; background: var(--faint); }
  .mw-turn-end__item[data-failed]::before { background: var(--red); }
  .mw-turn-end__item[data-read]::before { background: none; box-shadow: inset 0 0 0 1.5px var(--muted); }
  :is(.mw-turn-end__name, .mw-turn-end__fact) { min-width: 0; margin: 0; padding: 0; border: 0; border-radius: 4px; background: none; color: inherit; font: inherit; text-align: start; overflow-wrap: anywhere; }
  button:is(.mw-turn-end__name, .mw-turn-end__fact) { cursor: pointer; }
  button:is(.mw-turn-end__name, .mw-turn-end__fact):focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  button:is(.mw-turn-end__name, .mw-turn-end__fact) > :first-child { text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 4px; }
  button:is(.mw-turn-end__name, .mw-turn-end__fact):is(:hover, [aria-expanded="true"]) > :first-child { text-decoration-color: var(--line-strong); }
  .mw-turn-end__name { display: grid; width: 100%; }
  .mw-turn-end__name > b { color: var(--ink); font-weight: 560; }
  .mw-turn-end__name > small { font-size: 12px; line-height: 18px; }
  .mw-turn-end__act, .mw-turn-end__acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
  .mw-turn-end__act { margin: 14px 0 6px 20px; }
  .mw-turn-end__act[data-alone] { margin: 4px 0; }
  .mw-turn-end__act > span { flex: 0 1 auto; min-width: 0; }
  .mw-turn-end__acts { margin-top: 8px; }
  .mw-turn-end__line { display: flex; flex-wrap: wrap; gap: 0 22px; }
  .mw-turn-end__left + .mw-turn-end__line { margin-top: 10px; }
  .mw-turn-end__line > .mw-turn-end__fact { display: inline-flex; flex-wrap: wrap; align-items: baseline; align-content: center; gap: 0 7px; box-sizing: border-box; min-height: 28px; padding-block: 4px; font-variant-numeric: tabular-nums; }
  button.mw-turn-end__fact:is(:hover, [aria-expanded="true"]) { color: var(--ink); }
  .mw-turn-end .mw-did__behind > p { margin: 0; max-width: 60ch; }
  .mw-look__proof p { max-width: 60ch; margin: 0 0 8px; line-height: 1.75; }
  .mw-look__proof > p:first-child { color: var(--ink); }
  .mw-look__low { color: var(--muted); }
  .mw-turn-end + .mw-look__low { max-width: 60ch; margin: 6px 0 0 20px; font-size: 13px; line-height: 20px; }
  .mw-look__proof > .mw-look__output { max-height: 280px; margin: 0 0 8px; overflow: auto; }
  .mw-look__code { max-width: 60ch; max-height: 280px; margin: 0 0 8px; padding: 8px 0; overflow: auto; border-radius: 10px; background: var(--surface-soft); font: 12px/1.7 var(--font-mono, ui-monospace, monospace); }
  .mw-look__code > span { display: block; padding: 0 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-look__code > [data-kind=added] { background: color-mix(in srgb, var(--green) 9%, transparent); }
  .mw-look__code > [data-kind=removed] { background: color-mix(in srgb, var(--red) 9%, transparent); }
  .mw-turn-end__foot > .mw-check-row { min-height: 28px; margin-inline: 8px; gap: 10px; color: var(--muted); font-size: 13px; }
  .mw-turn-end__foot { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 4px; margin-inline-start: -8px; }
  * + .mw-turn-end__foot { margin-top: 6px; }
  .mw-turn-end__foot > .mw-btn--ghost { border-color: transparent; background: none; box-shadow: none; color: var(--muted); font-weight: 400; }
  .mw-turn-end__foot > .mw-btn--ghost:hover { background: var(--nav-hover); color: var(--ink); }

  /* Not known yet: it stays in the open until it is. */
  .mw-unsettled { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; min-height: 44px; box-sizing: border-box; margin-top: 2px; padding: 4px 8px 4px 14px; border-radius: 12px; background: var(--amber-soft); color: var(--ink); font-size: 13px; line-height: 20px; }
  .mw-unsettled > .mw-state-ring { flex: none; }
  .mw-unsettled > span { flex: 1 1 12em; min-width: 0; overflow-wrap: anywhere; }
  .mw-unsettled > .mw-btn { margin-left: auto; }
  .mw-unsettled[data-state="settled"] { background: var(--control-fill); color: var(--ink-soft); }

  /* The conversation's materials, by how each is related to it. */
  .mw-materials { container: mw-materials / inline-size; min-width: 0; font-size: 13px; line-height: 20px; }
  .mw-materials__group > h4 { margin: 12px 8px 2px; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 18px; }
  .mw-materials__group:first-child > h4 { margin-top: 0; }
  .mw-materials__group > ul { display: grid; grid-template-columns: auto minmax(0, 1fr) fit-content(38%) auto; margin: 0; padding: 0; list-style: none; }
  .mw-materials__group li { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; align-items: center; min-width: 0; border-radius: 8px; }
  .mw-materials__group li:has(> button.mw-materials__main:hover) { background: var(--nav-hover); }
  .mw-materials__main { display: grid; grid-template-columns: subgrid; grid-column: 1 / -2; align-items: center; min-width: 0; min-height: 36px; box-sizing: border-box; padding: 3px 8px; border: 0; border-radius: 8px; background: none; color: var(--ink); font: inherit; text-align: left; }
  button.mw-materials__main { cursor: pointer; }
  .mw-materials__main > svg { margin-inline-end: 10px; color: var(--muted); }
  .mw-materials__main > span { display: grid; grid-template-columns: subgrid; grid-column: 2 / -1; align-items: baseline; min-width: 0; }
  .mw-materials__main b { min-width: 0; max-width: 100%; font-weight: var(--weight-control, 500); overflow-wrap: anywhere; }
  .mw-materials__main small { margin-inline-start: 8px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
  @container mw-materials (max-width: 460px) {
    .mw-materials__main > span { grid-template-columns: minmax(0, 1fr); }
    .mw-materials__main small { margin-inline-start: 0; }
  }
  .mw-materials__turn { justify-self: end; min-height: 28px; margin-right: 4px; padding: 0 8px; border: 0; border-radius: 7px; background: none; color: var(--muted); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
  .mw-materials__turn:hover { background: var(--nav-active); color: var(--ink); }
  .mw-materials button:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-materials__foot { margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--line); }
  .mw-materials__foot > .mw-btn--ghost { border-color: transparent; background: none; box-shadow: none; color: var(--ink-soft); }

  @media (pointer: coarse) {
    summary.mw-process__line { padding-block: 12px; }
    summary.mw-process__line, [data-reading-original] > summary, .mw-made__acts > .mw-btn, .mw-unsettled > .mw-btn, .mw-materials__main, .mw-materials__turn { min-height: 44px; }
    button.mw-made__name { min-height: 44px; }
    .mw-made__acts > .mw-btn--icon-only { min-width: 44px; }
    :is(button.mw-turn-end__name, .mw-turn-end__line > button.mw-turn-end__fact, .mw-turn-end .mw-btn) { min-height: 44px; }
    .mw-turn-end__foot > .mw-check-row { min-height: 44px; }
    button.mw-turn-end__name { align-content: center; }
    button:is(.mw-turn-end__name, .mw-turn-end__fact) > :first-child { text-decoration-color: var(--line-strong); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .mw-process__line > i > svg:not(.mw-state-ring) { transition: transform var(--dur-hover) var(--ease-quint); }
    button:is(.mw-turn-end__name, .mw-turn-end__fact) > :first-child { transition: text-decoration-color var(--dur-hover) var(--ease-quint); }
  }
`;

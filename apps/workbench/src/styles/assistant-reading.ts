import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";

const PANEL = "[data-assistant-island] .assistant-panel", ROUND = `${PANEL} .assistant-round`;

/**
 * One turn of the Assistant (decision 120, docs/design/conversation-reading). The parts are the design system's; here is only where they stand in
 * this conversation, and the list of what it has to do with, under the header or in the information column.
 */
export const ASSISTANT_READING_STYLES = `${CONVERSATION_READING_STYLES}
  ${PANEL} .assistant-head-title { font-size:15px; font-weight:620 }
  ${ROUND} {
    & > .assistant-msg--user {
      box-sizing:border-box; padding:10px 16px; border-radius:19px 19px 5px 19px;
      background:var(--control-fill); line-height:1.65;
    }
    & > .assistant-attachments { gap:7px; margin-block:-1px 4px }
    & .assistant-attachment { gap:6px; min-height:30px; padding-inline:9px; border:1px solid var(--line); border-radius:9px; background:var(--paper); font-size:12px }
    & .mw-made { font-size:inherit }
    & .mw-made__row > small { white-space:normal; overflow-wrap:anywhere; text-overflow:clip }
    & .mw-made__changes { border:1px solid var(--line); border-radius:12px }
    & .mw-made__verb { color:var(--muted) }
    & .mw-made__row:has(> .mw-made__verb) { padding-inline-start:0 }
    /* One thing a row, read in the order it happened: what was done, then its name in the words' own size, then what it is.
       Nothing here is set heavier than the answer above it, and what can be done with a thing shows when it is pointed at. */
    @media (width > 760px) and (pointer:fine) {
      @container (min-width:481px) {
        & .mw-made__row:has(> .mw-made__verb + [data-made-open] > svg) {
          /* The ground under a pointed-at row reaches 8px past the words on both sides as paint only, so the row keeps the
             answer's own left edge and nothing is laid out wider than the column. */
          min-height:36px; padding:0; border-radius:9px; transition:background-color var(--dur-hover) var(--ease-quint),box-shadow var(--dur-hover) var(--ease-quint);
          &:is(:hover,:focus-within) { background:var(--nav-hover); box-shadow:-8px 0 0 var(--nav-hover),8px 0 0 var(--nav-hover) }
          & > .mw-made__verb { min-width:3.5em }
          & > [data-made-open] { flex:0 1 auto; gap:7px; min-height:0; font-size:inherit; font-weight:560 }
          & > [data-made-open] > svg { width:16px; height:16px; padding:0; border-radius:0; background:none }
          & > .mw-made__acts { opacity:0; transition:opacity var(--dur-hover) var(--ease-quint) }
          &:is(:hover,:focus-within) > .mw-made__acts, & > .mw-made__acts:has([aria-expanded="true"]) { opacity:1 }
        }
      }
    }
    & :is(.assistant-card[data-review],.mw-ix-card.mw-ix-question) {
      min-width:0; gap:12px; padding:15px 16px; border-radius:16px; border:none; background:var(--paper);
      box-shadow:0 0 0 1px var(--line),var(--lift-1);
    }
    & .assistant-card[data-review] .assistant-card-title { font-size:15px; line-height:1.5 }
    & .assistant-card[data-review] .assistant-fields { font-size:13px; line-height:1.55; grid-template-columns:fit-content(34%) minmax(0,1fr); overflow-wrap:anywhere }
    & .assistant-card[data-review] .assistant-card-kicker,
    & .mw-ix-question .mw-ix-badge:not(:empty) { font-size:12px; color:var(--amber); background:none; padding:0 }
    & .assistant-card[data-review] .assistant-state-ring { border-radius:50%; background:var(--amber-soft); width:26px; height:26px }
    & .assistant-review-group { display:grid; gap:2px; margin:0; padding:0; list-style:none; font-size:13px; line-height:1.55 }
    & .assistant-review-group__item { display:flex; align-items:flex-start; gap:10px; min-height:30px; padding:4px 0; cursor:pointer }
    & .assistant-review-group__item > input { flex:none; margin-top:3px }
    & .assistant-review-group__name { min-width:0; overflow-wrap:anywhere }
    & .assistant-review-group__item:has(input:not(:checked)) .assistant-review-group__name { color:var(--muted); text-decoration:line-through }
    & .assistant-review-group details { padding-left:24px; color:var(--muted); font-size:12px }
    & .assistant-review-group summary { cursor:pointer }
    & .assistant-card-actions > .mw-btn, & .mw-ix-question .mw-btn--primary { min-height:var(--compact-h); padding-inline:10px }
    & .mw-ix-question .mw-ix-label { white-space:pre-line; line-height:1.6; color:var(--ink-soft) }
    & .mw-ix-question .mw-ix-options { grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr)); margin-block:4px }
    & .mw-ix-question .mw-ix-option { border-radius:11px }
    @media(max-width:760px),(pointer:coarse) {
      & :is(.assistant-attachment,button.mw-made__name) { min-height:44px }
    }
  }
  ${ROUND} > .assistant-reading { min-width:0 }
  ${ROUND} > .assistant-reading[hidden] { display:none }
  ${ROUND} > [data-entry="after"] { display:grid; gap:6px }
  ${ROUND} .assistant-change-name { margin:6px 0 4px; color:var(--muted); font-size:12px }
  ${ROUND} .mw-process__detail :is(.assistant-memory,.assistant-memory-omitted) { margin:0 0 4px; font-size:12px; white-space:pre-wrap; overflow-wrap:anywhere }
  /* A memory may be several paragraphs: here its first two lines say which one it is, and pressing it opens all of it. */
  ${ROUND} .mw-process__detail .assistant-memory { align-items:baseline }
  ${ROUND} .assistant-memory-open { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; white-space:normal }
  ${ROUND} .assistant-round-time { justify-content:center; margin:12px 0 4px }
  ${ROUND} .assistant-round-time::before,${ROUND} .assistant-round-time::after { content:none }
  /* Gone back to from the list: the words that were looked for are the ones seen. */
  ${ROUND}[data-found] > .assistant-msg--user { outline:2px solid var(--accent); outline-offset:3px; transition:outline-color var(--dur-hover) }
  ${ROUND} > .assistant-msg--assistant:has(> details[data-reading-original]:not([open])) + .assistant-reply-keys { display:none }
  ${ROUND} [data-copy-words] > details[data-reading-original] > summary { display:none }
  ${ROUND}:focus { outline:none }
  ${PANEL} .assistant-head-actions > button.assistant-library-key { display:inline-flex; flex-flow:row nowrap; align-items:center; gap:5px; width:auto; padding-inline:8px; font-size:13px; white-space:nowrap }
  ${PANEL} .assistant-head-actions > button.assistant-library-key[hidden] { display:none }
  /* The narrowest screens have no room for one more key beside the title: the same list is in the header's menu there. */
  @media(max-width:380px) { ${PANEL} .assistant-head-actions > button.assistant-library-key { display:none } }
  @media(min-width:380.02px) { ${PANEL} [data-assistant-library-item] { display:none } }
  ${PANEL} > .assistant-library { position:fixed; inset:auto; width:min(420px,calc(100vw - 16px)); margin:0; padding:10px; overflow:auto; overscroll-behavior:contain }
  ${PANEL} .assistant-library-card { padding:8px 4px 0 }
  /* The setup a conversation proposed for its project (118): one card at the end of what it said, with the parts as ticks.
     The conversation is a raised sheet already, so the card is only a quieter ground on it: no line around it, no lift of its own. */
  ${PANEL} .assistant-setup {
    display:grid; gap:10px; min-width:0; margin-block:6px 4px; padding:16px; border-radius:16px; background:var(--nav-hover);
    &[hidden] { display:none }
    & > .assistant-setup__title { margin:0; font-size:15px; font-weight:620; line-height:1.4; overflow-wrap:anywhere }
    & > .assistant-setup__why { margin:-4px 0 0; color:var(--muted); font-size:13px; line-height:1.6; overflow-wrap:anywhere }
    & > .assistant-setup__parts { display:grid; gap:2px; margin:0 -8px; padding:0; list-style:none }
    & .assistant-setup__part > label { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:10px; min-height:32px; padding-inline:8px; border-radius:var(--r-row); font-size:13px; cursor:pointer }
    & .assistant-setup__part:not([data-missing]) > label:hover { background:var(--nav-active) }
    & .assistant-setup__part b { min-width:0; font-weight:560; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    & .assistant-setup__part span { color:var(--muted); font-size:12px; white-space:nowrap }
    & .assistant-setup__part[data-missing] > label { color:var(--muted); cursor:default }
    & > :is(.assistant-setup__gaps,.assistant-setup__wait,.assistant-setup__done) { margin:0; color:var(--muted); font-size:13px; line-height:1.6; overflow-wrap:anywhere }
    & > .assistant-setup__problem { margin:0; color:var(--danger); font-size:13px; line-height:1.6 }
    & > .assistant-setup__acts { display:flex; flex-wrap:wrap; gap:8px; align-items:center }
    &:has(> .assistant-setup__done) { grid-template-columns:minmax(0,1fr) auto; align-items:center; padding-block:10px }
    @media(pointer:coarse) { & .assistant-setup__part > label { min-height:44px } }
  }
  ${PANEL} .assistant-library-card[hidden] { display:none }
  /* The column beside the floating sheet is a raised sheet too. With no list to switch to, its one tab is only the column's name,
     set quietly at its left edge; and how the conversation stands is words on that sheet, not another card drawn inside it. */
  :is(${PANEL}[data-personal-thread]:not([data-max]) .assistant-side .info-tabs, ${PANEL}:not([data-max]) .assistant-side .info-tabs:not(:has([data-info-tab]:not([data-info-tab="info"]):not([hidden])))) > .info-tab[data-info-tab="info"] { flex:none; justify-content:flex-start; padding-inline:8px; background:none; color:var(--muted); font-weight:600; cursor:default }
  ${PANEL}:not([data-max]) .assistant-side :is(.assistant-event-card,.work-place-card) .work-card-now { padding:2px 8px 6px; border-radius:0; background:none; box-shadow:none }
  ${PANEL} .assistant-library-head {
    display:flex; align-items:center; gap:6px; min-height:28px; margin:0 0 2px; padding:0 8px; border-radius:8px; color:var(--muted); font-size:12px; font-weight:600; line-height:16px; list-style:none; cursor:pointer;
    &::-webkit-details-marker { display:none }
    &:hover { background:var(--nav-hover); color:var(--ink) }
    &:focus-visible { outline:var(--focus-stroke); outline-offset:-1px }
    & > .mw-num { margin-left:auto; font-weight:500 }
    & > svg { flex:none; width:13px; height:13px; transition:rotate var(--dur-move) var(--ease-quint) }
  }
  ${PANEL} [data-info-library-fold][open] > .assistant-library-head > svg { rotate:180deg }
  @media(pointer:coarse) { ${PANEL} .assistant-library-head { min-height:44px } }
  ${PANEL} > .assistant-made-menu { position:fixed; inset:auto; margin:0; min-width:168px }
  @media(pointer:coarse) { ${PANEL} .assistant-library-key { min-height:44px } }
  @media(max-width:760px),(pointer:coarse) { ${PANEL} .assistant-review-group__item { display:flex; align-items:center; min-height:44px; min-width:44px } ${PANEL} .assistant-review-group__item > input { margin-top:0 } }
`;

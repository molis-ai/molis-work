import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";

const PANEL = "[data-assistant-island] .assistant-panel", ROUND = `${PANEL} .assistant-round`;

/**
 * One turn of the Assistant (decision 120, docs/design/conversation-reading). The parts are the design system's; here is only where they stand in
 * this conversation, and the list of what it has to do with, under the header or in the information column.
 */
export const ASSISTANT_READING_STYLES = `${CONVERSATION_READING_STYLES}
  ${ROUND} > .assistant-reading { min-width:0 }
  ${ROUND} > .assistant-reading[hidden] { display:none }
  ${ROUND} > [data-entry="after"] { display:grid; gap:6px }
  ${ROUND} .assistant-change-name { margin:6px 0 4px; color:var(--muted); font-size:12px }
  ${ROUND} .mw-process__detail :is(.assistant-memory,.assistant-memory-omitted) { margin:0 0 4px; font-size:12px; white-space:pre-wrap; overflow-wrap:anywhere }
  ${ROUND} .assistant-round-time { justify-content:center; margin:20px 0 4px }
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
  ${PANEL} .assistant-library-card[hidden] { display:none }
  ${PANEL} .assistant-library-card > h4 { margin:0 8px 6px; color:var(--muted); font-size:12px; font-weight:600; line-height:16px }
  ${PANEL} .assistant-library-settings { display:grid; gap:6px; padding:8px 8px 2px }
  ${PANEL} .assistant-library-settings .mw-radio-group { display:grid; gap:4px; margin:0; padding:0; border:0; font-size:13px }
  ${PANEL} .assistant-library-settings legend { padding:0 0 4px; color:var(--muted); font-size:12px }
  ${PANEL} .assistant-library-settings > small { color:var(--muted); font-size:12px; line-height:18px }
  ${PANEL} .assistant-library-settings > .mw-btn { justify-self:start }
  ${PANEL} > .assistant-made-menu { position:fixed; inset:auto; margin:0; min-width:168px }
  @media(pointer:coarse) { ${PANEL} .assistant-library-key { min-height:44px } ${PANEL} .assistant-library-settings label { min-height:44px } }
`;

// The board and its records use the SDK parts. Only their placement belongs
// here. The project work line takes over again on leaving the conversation.
const PANEL = "html body [data-assistant-island] .assistant-panel";
export const ASSISTANT_BOARD_STYLES = `
  ${PANEL}[data-personal-thread] :is(.work-lists,.work-place-card,.info-tabs [data-info-tab]:not([data-info-tab=info])) { display:none }
  ${PANEL}[data-personal-thread] .assistant-side:not([data-details], [data-task-list]) .info-pane { display:flex }
  ${PANEL}[data-personal-thread] .assistant-head { box-shadow:none }
  ${PANEL}[data-personal-thread][data-layout=drawer] .assistant-body { grid-template-columns:minmax(0,1fr) }
  ${PANEL}[data-personal-thread][data-layout=drawer] .assistant-side:not([data-details]) .info-context { display:flex }
  ${PANEL}[data-personal-thread][data-layout=drawer][data-side=closed] .assistant-side { display:none }
  ${PANEL}[data-with-board]:not([data-max]) {
    top:auto; min-height:0; height:var(--reading-height,min(62dvh,400px,var(--assistant-room-y))); max-height:var(--assistant-room-y);
  }
  [data-thread-scope] [data-work-state], [data-thread-scope] [data-work-pop] { display:none }
  ${PANEL}[data-with-board] :is(.info-tabs, .assistant-strip-state, .assistant-strip-now),
  ${PANEL}[data-with-board] .assistant-strip:not(:has(.assistant-strip-actions button:not([hidden]))),
  ${PANEL} .assistant-side[data-details] :is(.assistant-board-tabs,.assistant-board),
  ${PANEL} .assistant-side[data-task-list] .info-pane { display:none }
  .assistant-board { flex:1; min-height:0; padding:4px 8px 8px 14px; overflow:auto; overscroll-behavior:contain }
  .assistant-board-tabs,.assistant-record-path { flex:none; min-width:0 }
  .assistant-board-tabs { margin:-2px 4px 2px }
  .assistant-board-glance { min-width:0; max-width:100% }
  .assistant-board-glance .mw-task-glance { width:100% }
  /* Share a narrow line between the name and the exceptions. A long list
     may wrap, but must never squeeze the task name down to the dot. */
  .assistant-board-glance .mw-task-glance > span:has(+ small) { flex:none; max-width:50% }
  .assistant-board-glance .mw-task-glance > small { margin-inline-start:auto; flex-shrink:1; min-width:0; overflow-wrap:anywhere; text-align:end }
  .assistant-board .mw-task-line[data-alert=waiting] .mw-task-line__note { color:var(--amber) }
  .assistant-board .mw-task-line[data-alert=failed] .mw-task-line__note { color:var(--red) }
  .mw-capsule .assistant-board-ring[hidden] { display:none }
  .assistant-board-ring:hover { background:var(--nav-hover) }
  .assistant-board-ring .mw-task-mark[data-state=queued] { border:1px solid var(--line); border-radius:50% }
  /* The title gives its place to the local tabs. Keep the window controls in reach even at 320px. */
  ${PANEL} [data-record-tabs] :is(.assistant-head-title,.assistant-head-note,.assistant-head-mark),
  ${PANEL} :is(.assistant-records,.assistant-record-message,.assistant-record-path):empty { display:none }
  ${PANEL} [data-record-tabs] { padding-inline:8px; gap:4px }
  /* The strip lays out its tabs itself, so its own 2px of room counts at both ends of the scroll. Inside a list box of their own the
     last tab stopped flush with the edge, and a fractional tab width left the end of its close button outside the strip. */
  .assistant-records { display:flex; align-items:center; gap:2px; flex:1; min-width:0; overflow:auto hidden; padding:4px 2px; scroll-padding-inline:2px }
  @media not (forced-colors:active) { .assistant-records { scrollbar-width:none } }
  .assistant-records .mw-record-tabs { display:contents }
  .assistant-records .mw-record-tab { flex:none; max-width:min(160px,100%) }
  .assistant-records .mw-record-tab .mw-record-tab__close { margin-inline:0 }
  .assistant-records .mw-record-tab[data-current] button[role=tab]:not(:only-child) { padding-inline-end:0 }
  .assistant-record-path,.assistant-record-message { margin:0 20px }
  .assistant-record-message { font-size:13px; color:var(--muted); padding-block:12px }
  ${PANEL}:is([data-record=board],[data-record=child],[data-record=missing]) .assistant-thread,
  ${PANEL}[data-record]:not([data-record=""]) :is(.assistant-strip,.assistant-jump),
  ${PANEL} .assistant-thread[data-record-filter] > :not([data-record-item],.assistant-problem) { display:none }
  ${PANEL}[data-with-board] .assistant-strip .assistant-state,
  ${PANEL} .assistant-placed[hidden] { display:none }
  ${PANEL}[data-with-board] .assistant-strip { justify-content:flex-end }
  ${PANEL} .assistant-main > .assistant-placed { padding-inline:20px }
  ${PANEL} .assistant-thread[data-record-filter]::before { margin-top:0 }
  ${PANEL} .assistant-main > .assistant-board { padding:6px 20px 12px 24px }
  [data-assistant-island] .assistant-task-input,
  [data-assistant-island][data-child-record] :is(.assistant-composer,.assistant-next-row,.assistant-context-strip) { display:none }
  [data-assistant-island][data-child-record] .assistant-task-input { display:block; min-height:calc(var(--capsule-h) + 2 * var(--capsule-pad)) }
  .assistant-task-record { flex:1; min-height:0 }
  .assistant-task-record .mw-subtask { box-shadow:none; border:0; border-radius:0; background:none }
  .assistant-task-record :is(.mw-subtask__head,.mw-subtask__parent,.mw-subtask__intro > h3) { display:none }
  .assistant-task-record .mw-subtask__context { padding:0 18px; border:0; background:none; justify-content:flex-end }
  .assistant-task-record .mw-subtask__context:not(:has(button[data-subtask-action])) { display:none }
  .assistant-task-record .mw-subtask__thread { padding:8px 20px 16px }
  .assistant-task-input .mw-subtask__composer { padding:0; background:none; border:0 }
  @media(max-width:760px),(pointer:coarse) {
    .assistant-board .mw-task-line:is(button),.assistant-board-glance .mw-task-glance,.assistant-board-ring { min-height:44px }
    .assistant-records .mw-record-tab > button[role=tab] { min-height:44px; padding-inline:8px }
    .assistant-records .mw-record-tab > .mw-record-tab__close { width:44px; height:44px }
    .assistant-record-path,.assistant-record-message { margin-inline:12px }
  }
`;

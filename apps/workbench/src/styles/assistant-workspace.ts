/** Maximizing leaves the floating sheet and composer mounted. Only this state borrows the frame. */
export const ASSISTANT_WORKSPACE_STYLES = `
html body.immersive-workbench[data-assistant-max] {
  --conversation-top:var(--workbench-titlebar-bottom,var(--desktop-titlebar-height,var(--arrival-titlebar-h,48px)));
  --conversation-width:clamp(190px,20vw,260px);
  & [data-assistant-directory=open] { --conversation-start:var(--conversation-width) }
  & :is(.arrival-stage,[data-plugin-stage],.side-panel-divider,.tree-resizer,.titlebar-layout) { visibility:hidden }
  & .workbench-header.immersive-titlebar>.titlebar-layout { display:none }
  & .workbench-bar[data-work-bar] .work-line[data-dialog-open] :is(.mw-bar-circles,.mw-bar-tools) { opacity:1; visibility:visible }
  & :is(.workbench-header,.workbench-directory) { opacity:1; pointer-events:auto }
  & [data-assistant-chrome] { display:inline-flex; flex:none; align-items:center; justify-content:center; width:32px; height:32px; padding:0; color:var(--muted); border:0; background:none; border-radius:9px; cursor:pointer }
  & [data-assistant-chrome]:is(:hover,[aria-expanded=true]) { background:var(--nav-hover); color:var(--ink) }
  & :is([data-assistant-chrome],.assistant-directory) .assistant-glyph-icon { display:grid; place-items:center; flex:none }
  & :is([data-assistant-chrome],.assistant-directory) svg { width:15px; height:15px }
  & .immersive-titlebar [data-assistant-info-toggle] { margin-inline-start:auto }
  & .assistant-workspace-tab { width:auto; padding:0 9px; gap:8px; margin-inline:4px; font:inherit; font-size:13px; font-weight:600; color:var(--ink); background:var(--paper); box-shadow:var(--lift-1) }
  & .assistant-workspace-tab .assistant-glyph-icon:last-child svg { width:12px; height:12px; color:var(--muted) }
  & .workbench-header.immersive-titlebar>.tab-strip[data-titlebar-tabs] { flex:0 1 auto }
  & .workbench-header.immersive-titlebar:has(>.tab-strip)>.desktop-titlebar-drag { flex:1 1 0 }
  & .workbench-header.immersive-titlebar .tab-strip .tab-item[data-ear] { box-shadow:none; background:none; color:var(--muted) }
  & .workbench-directory { width:var(--conversation-width); margin-bottom:var(--dock-h); padding:0 }
  & .workbench-directory>:not(.assistant-directory) { display:none }
  & .arrival>.assistant-directory { position:fixed; z-index:5; left:0; top:var(--conversation-top); bottom:var(--dock-h); width:var(--conversation-width) }
  & [data-assistant-directory=closed] .assistant-directory { display:none }
  & .assistant-directory { display:flex; flex-direction:column; overflow:hidden; box-sizing:border-box; padding:4px 10px 12px 12px; font-size:13px; color:var(--ink-soft) }
  & .assistant-directory :is(a,button) { display:flex; align-items:center; gap:8px; padding:0 10px; border:0; border-radius:8px; background:none; color:inherit; font:inherit; text-align:left; text-decoration:none; cursor:pointer; min-height:32px }
  & .assistant-directory :is(button,a):hover, & .conversation-row:hover { background:var(--nav-hover); color:var(--ink) }
  & .assistant-directory :is(button,a):focus-visible { outline:var(--focus-stroke); outline-offset:-2px }
  & .assistant-directory [hidden] { display:none }
  & .conversation-tools { display:flex; align-items:center; gap:2px; flex:none; min-height:42px; margin-bottom:4px; color:var(--ink); font-weight:600 }
  & .conversation-tools>:first-child { flex:1 }
  & .conversation-tools>button:last-child { margin-left:auto; color:var(--muted) }
  & .conversation-tools input { flex:1; min-width:0; height:32px; font:inherit; font-weight:400 }
  & .conversation-list { overflow:auto; overscroll-behavior:contain; flex:1; padding-inline:2px; scrollbar-width:thin }
  & .conversation-list h3 { font-size:12px; color:var(--ink); margin:20px 10px 5px; line-height:22px; font-weight:600 }
  & .conversation-list h3:first-child { margin-top:10px }
  & .conversation-row { position:relative; display:flex; align-items:center; border-radius:8px; color:var(--muted) }
  & .conversation-row .conversation-link { display:block; flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; line-height:32px; padding-right:0 }
  & .conversation-row .conversation-link:hover { background:none }
  & .conversation-row [aria-current] { color:var(--ink); font-weight:600 }
  & .conversation-row :is([aria-current],[data-mark=waiting],[data-mark=running])::before { content:""; position:absolute; top:calc(50% - 2.5px); left:0; width:5px; height:5px; border-radius:50%; background:var(--accent) }
  & .conversation-row [data-mark=waiting]:not([aria-current])::before { background:var(--amber) }
  & [data-conversation-draft] { width:6px; height:6px; margin-inline:4px; border-radius:50%; background:var(--muted); flex:none }
  & .conversation-row button { padding:0 6px; color:var(--muted) }
  & .assistant-directory [data-archives] { color:var(--muted); font-weight:500 }
  & .assistant-directory [data-archives][aria-pressed=true] { background:var(--nav-active); color:var(--ink) }
  & .conversation-list>button { width:100% }
  & .conversation-list>button>span:last-child { text-overflow:ellipsis; overflow:hidden; white-space:nowrap }
  & .conversation-menu { position:fixed; inset:auto; margin:0; padding:5px; color:var(--ink); background:var(--popover); border:0; border-radius:12px; box-shadow:var(--lift-3) }
  & .conversation-menu button { width:100% }
  & .conversation-feedback, & .conversation-list p { padding:8px; color:var(--muted); font-size:12px }
  @media (hover:hover) {
    & .conversation-row:not(:hover,:focus-within) .conversation-link:not([aria-current]) ~ button { opacity:0 }
  }

  & [data-assistant-island] .assistant-panel[data-max] {
    position:fixed; inset:var(--conversation-top) var(--frame-gap,10px) var(--dock-h) var(--conversation-start,10px);
    width:auto; height:auto; min-height:0; max-height:none; animation:none;
    & .assistant-body { min-width:0; grid-template-rows:minmax(0,1fr) }
    & .assistant-main { border-radius:18px; background:var(--paper); box-shadow:var(--sheet-shadow) }
    & .assistant-head { height:56px; padding-inline:22px 14px }
    & .assistant-head-title { font-size:17px; line-height:24px }
    & .assistant-thread { padding:10px max(24px,calc((100% - 728px)/2)) 24px; gap:16px }
    & .assistant-thread::before { margin:0 0 -16px }
    & .assistant-head [data-assistant-retract] { display:inline-grid }
    & .assistant-head [data-assistant-side-toggle] { display:none }
    &[data-side=closed] .assistant-body { grid-template-columns:minmax(0,1fr) }
    &[data-side=closed] .assistant-side { display:none }
    & .assistant-side { gap:10px; padding:0; background:none; box-shadow:none; border-radius:0; overflow:visible }
    & .assistant-side[data-info=info]:not([data-details]) { overflow:auto; scrollbar-width:thin; overscroll-behavior:contain; padding:8px; margin:-8px }
    & .assistant-side[data-info=info]:not([data-details]) .info-pane { flex:none; padding:0; margin:0; gap:10px; overflow:visible }
    /* Keep decisions first. Completed work and place summaries follow the conversation's sources and context. */
    & .info-pane > :is(.work-place-card,.assistant-event-card:has([data-card-ask][data-tone=done])) { order:1 }
    & .assistant-side:is([data-details],:not([data-info=info])) { background:var(--paper); border-radius:16px; padding:12px; box-shadow:var(--sheet-shadow); overflow:hidden }
    & .assistant-side[data-info=info]:not([data-details])>.info-tabs { margin:0 2px }
    & .info-tabs:not(:has([data-info-tab]:not([data-info-tab=info]):not([hidden]))), &[data-personal-thread] .info-tabs { display:none }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) { flex:none; padding:8px 16px 14px; background:var(--paper); box-shadow:var(--sheet-shadow); border-radius:16px }
    & .assistant-side .assistant-board { max-height:min(52dvh,520px); overflow:auto; scrollbar-width:thin }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-head { box-shadow:none; padding:8px 0; min-height:36px; gap:8px; align-items:center; cursor:pointer }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-title { font-size:13px; font-weight:600 }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-chevron { margin-left:auto; order:1 }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-head .assistant-glyph-icon svg { height:15px; width:15px }
    & .info-context h4, & .assistant-side> .assistant-board>.assistant-block-head[aria-expanded=false]~*, & .info-context>.assistant-block-head[aria-expanded=false]~* { display:none }
    & .info-context { flex-direction:column; align-items:stretch }
    & .info-context dl { margin-block:4px 0 }
    & .info-context-row { min-height:28px }
    & [data-assistant-block=references] .assistant-tiles { grid-template-columns:minmax(0,1fr) }
    & [data-assistant-block=references] .assistant-block-body::before { display:none }
    & [data-assistant-block=references] .assistant-side-action { box-shadow:none; border:none; padding:0; justify-self:start; color:var(--muted) }
    & [data-assistant-block=references] .assistant-tile { display:grid; align-items:center; grid-template-columns:18px minmax(0,1fr); gap:0 8px; padding:5px 0; box-shadow:none }
    & [data-assistant-block=references] .assistant-glyph { grid-row:span 2 }
    & [data-assistant-block=references] .assistant-item-sub { grid-column:2 }
    & [data-assistant-block=references] .assistant-glyph { color:var(--accent); background:none; width:18px }
    & [data-assistant-block=references] .assistant-item-title { font-weight:500; font-size:13px }
    & [data-assistant-block=references] .assistant-item-sub { font-size:11px }
    &[data-layout=drawer][data-side=open] .assistant-side { position:absolute; inset:0 0 0 auto; width:min(330px,95%); margin:0; padding:10px; border-radius:16px; background:var(--paper); box-shadow:var(--lift-3) }
  }

  /* Returning to the cited sentence uses the same file reader as the ordinary conversation. */
  &[data-side-reading] .mw-side-column[data-side-panel] { visibility:visible; z-index:48 }
  @media (min-width:761px) {
    &[data-side-reading] [data-assistant-island] .assistant-panel[data-max] { right:calc(var(--side-panel-width,320px) + 20px) }
    &[data-side-reading] [data-assistant-island] .assistant-panel[data-max] .assistant-body { grid-template-columns:minmax(0,1fr) }
    &[data-side-reading] [data-assistant-island] .assistant-panel[data-max] .assistant-side { display:none }
  }
  @media (max-width:719px) {
    & .arrival-titlebar { gap:6px; padding-inline:8px }
    & .arrival-titlebar [data-assistant-chrome] { min-width:32px }
    & .conversation-row :is(a,button), & .conversation-tools button { min-height:42px }
    & .conversation-row .conversation-link { line-height:42px }
    & :is(.arrival-brand,.arrival-caption) { display:none }
    & .arrival-tools { min-width:0; overflow-x:auto; scrollbar-width:none }
    & [data-assistant-directory=over] :is(.workbench-directory,.arrival>.assistant-directory) { position:fixed; inset:var(--conversation-top) auto var(--dock-h) 8px; margin:0; z-index:52; width:min(280px,calc(100% - 24px)); background:var(--paper); box-shadow:var(--lift-3); border-radius:16px }
    & [data-assistant-directory=over] :is(.assistant-directory-dismiss,[data-directory-dismiss]) { display:block; position:fixed; inset:var(--conversation-top) 0 0; width:100%; border:none; background:color-mix(in srgb,var(--paper) 54%,transparent); backdrop-filter:blur(8px); z-index:51 }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-thread { padding:6px 16px 16px }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-head { padding-inline:14px 6px }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-head-title { font-size:15px }
  }
}
`.replace(/\n\s*/g, "");

// The board and its records use the SDK parts. Only their placement belongs
// here. The project work line takes over again on leaving the conversation.
export const ASSISTANT_BOARD_STYLES = /* @__PURE__ */ (() => {
  const PANEL = "html body [data-assistant-island] .assistant-panel";
  return `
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
})();

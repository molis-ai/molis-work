/** The conversation's editor where it stands in the reading column: ＋ at its start, and its keys on one line. */
const TALK_EDITOR = `  /* The same editor with ＋ at its start. The new conversation gives the words a line of their own. */
  & [data-assistant-island]:not([data-receiver=page]) {
    --capsule-key:0px; --capsule-before-add:0px; --capsule-state:var(--capsule-h);
    /* Outside a project the conversation's own mark stands there instead, unless the column beside it already says how the tasks stand. */
    &[data-side-shown] > .assistant-board-ring { display:none }
    &:not([data-work-line] *):is([data-side-shown],:not(:has(> .assistant-board-ring:not([hidden])))) { --capsule-state:0px }
    & .assistant-composer > .mw-composer > .mw-composer__box {
      grid-template-columns:var(--capsule-state) auto auto auto minmax(0,1fr) auto auto; column-gap:0;
      & .mw-composer__start > .mw-compose__anchor { grid-area:7/2; margin:0 }
      & .mw-composer__start .mw-compose__menu:has([data-composer-control]) { right:auto; left:0 }
    & .mw-composer__start .mw-compose__menu:has([data-composer-control]) .mw-menu { transform-origin:bottom left }
      & .mw-composer__to { grid-area:7/3 }
      & .mw-composer__more { grid-area:7/6 }
      & .mw-composer__end { grid-area:7/7/8/-1; margin-left:var(--capsule-gap) }
    }
    & .assistant-composer > .mw-composer[data-rest] > .mw-composer__box > .mw-composer__text { grid-area:7/5/8/6 }
  }
`;
/** Before anything is said the words have a line of their own over the keys. Written inside the island's own rule. */
const TALK_EDITOR_FIRST = `    --capsule-pad:11px; --capsule-corner:24px;
    /* Keep the editor and Send in reach. The files scroll in the space the other rows leave. */
    &:has(> .assistant-composer .mw-composer__files:not(:empty)) {
      display:flex; flex-direction:column; max-height:calc(100dvh - var(--talk-start) - var(--talk-bottom) - var(--talk-rise,0px));
      & > :is(.assistant-context-strip,.assistant-next-row) { flex-shrink:0 }
      & > .assistant-composer { display:grid; min-height:0 }
      & > .assistant-composer > .mw-composer { min-height:0 }
      & .mw-composer__files { align-self:stretch; overflow-y:auto }
      /* Share the row with Send so a file still has a full touch target. */
      @media (max-height:455px) {
        & > .assistant-composer .mw-composer__text { grid-area:7/5/8/6; padding:0 var(--capsule-gap) }
      }
    }
    & .assistant-composer > .mw-composer > .mw-composer__box > .mw-composer__text { grid-area:5/1/6/-1; padding:7px 8px 11px }
    & .assistant-composer > .mw-composer > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { max-height:min(154px,21dvh); font-size:16px; line-height:25px }
    & .assistant-composer > .mw-composer[data-rest] > .mw-composer__box > .mw-composer__text > .mw-composer__input:not(#mw-composer) { height:27px; max-height:27px }
`;

/** Maximizing leaves the floating sheet and composer mounted. Only this state borrows the frame. */
export const ASSISTANT_WORKSPACE_STYLES = `
html body.immersive-workbench[data-assistant-max] {
  --conversation-top:var(--workbench-titlebar-bottom,var(--desktop-titlebar-height,var(--arrival-titlebar-h,48px)));
  --conversation-width:clamp(190px,20vw,260px);
  /* The words and the input share one column, 704px at most. Use the margins before moving either one. */
  & [data-assistant-directory] {
    --talk-left:0px; --talk-right:var(--talk-side,0px); --talk-pad:clamp(22px,3.6vw,58px); --talk-rest:20px;
    --talk-room:calc(100vw - var(--talk-left) - var(--talk-right) - 2 * var(--talk-pad));
    --talk-spare:max(0px,var(--talk-room) - 704px);
    --talk-lean:clamp(-1 * var(--talk-spare),var(--talk-right) - var(--talk-left),var(--talk-spare));
    --talk-w:min(704px,var(--talk-room));
    --talk-l:calc(var(--talk-pad) + (var(--talk-room) - var(--talk-w) + var(--talk-lean)) / 2);
    --talk-r:calc(var(--talk-pad) + (var(--talk-room) - var(--talk-w) - var(--talk-lean)) / 2);
    --talk-bottom:calc(max(var(--talk-rest),env(safe-area-inset-bottom)) + var(--talk-note,0px));
    --talk-foot:calc(var(--talk-bottom) + var(--talk-h,56px) + var(--talk-rise,0px) + 10px);
  }
  & [data-assistant-directory=open] { --talk-left:var(--conversation-width) }
  &[data-assistant-start] [data-assistant-directory] {
    /* In the middle, unless a tall draft needs the height below it. */
    --talk-start:calc(var(--conversation-top) + 8px);
    --talk-top:max(var(--talk-start),min(var(--conversation-top) + (100dvh - var(--conversation-top) - clamp(20px,9dvh,132px)) / 2 - 2px,100dvh - var(--talk-h,0px) - var(--talk-rise,0px) - var(--talk-note,0px) - var(--talk-rest)));
    --talk-foot:calc(100dvh - var(--talk-top) + 10px);
  }
  & .workbench-bar :is(.work-line-slot,.bar-center:not(.work-line-slot *)) { position:fixed; left:calc(var(--talk-left) + var(--talk-l)); right:auto; top:auto; bottom:var(--talk-bottom); width:var(--talk-w); box-sizing:border-box }
  &[data-assistant-start] .workbench-bar :is(.work-line-slot,.bar-center:not(.work-line-slot *)) { top:var(--talk-top); bottom:auto }
  /* A container may also contain its fixed descendants (WebKit), and the conversation is one of them. */
  & .workbench-bar .work-line-slot { container-type:normal }
  & .arrival-bar > .mw-composer-requirement { position:fixed; left:calc(var(--talk-left) + var(--talk-l)); bottom:calc(var(--talk-bottom) + var(--talk-h,56px) + 9px); width:var(--talk-w); margin:0 }
  &[data-assistant-start] .arrival-bar > .mw-composer-requirement { bottom:calc(100dvh - var(--talk-top) + 9px) }
  /* The input has left its row; the row keeps its height, so the directory and the toasts keep their foot. */
  & .workbench-bar .work-line-row { box-sizing:border-box; min-height:calc(var(--capsule-h) + 2 * var(--capsule-pad) + 32px) }
  & .workbench-bar .mw-bar-circles { justify-self:start; margin-left:14px }
  & .workbench-bar .work-keys { display:none }
  &[data-assistant-start] .workbench-bar .work-line-input { --capsule-pad:11px }
  &[data-assistant-start] .workbench-bar .work-pop { max-height:min(560px,var(--talk-top) - var(--conversation-top) - 20px) }
  &[data-assistant-attention] [data-assistant-info-toggle][aria-expanded=false] { position:relative }
  &[data-assistant-attention] [data-assistant-info-toggle][aria-expanded=false]::after { content:""; position:absolute; top:4px; right:4px; width:6px; height:6px; border-radius:50%; background:var(--amber) }
  & :is(.arrival-stage,[data-plugin-stage],.side-panel-divider,.tree-resizer,.titlebar-layout) { visibility:hidden }
  & .workbench-header.immersive-titlebar>.titlebar-layout { display:none }
  & .workbench-bar[data-work-bar] .work-line[data-dialog-open] :is(.mw-bar-circles,.mw-bar-tools):not([data-talk-crowded]) { opacity:1; visibility:visible }
  & .workbench-bar :is(.mw-bar-circles,.mw-bar-tools,.bar-start,.bar-end)[data-talk-crowded] { opacity:0; visibility:hidden }
  & :is(.workbench-header,.workbench-directory) { opacity:1; pointer-events:auto }
  & [data-assistant-chrome] { display:inline-flex; flex:none; align-items:center; justify-content:center; width:32px; height:32px; padding:0; color:var(--muted); border:0; background:none; border-radius:9px; cursor:pointer }
  & [data-assistant-chrome]:is(:hover,[aria-expanded=true]) { background:var(--nav-hover); color:var(--ink) }
  & :is([data-assistant-chrome],.assistant-directory) .assistant-glyph-icon { display:grid; place-items:center; flex:none }
  & :is([data-assistant-chrome],.assistant-directory) svg { width:15px; height:15px }
  & .immersive-titlebar [data-assistant-info-toggle] { margin-inline-start:auto }
  & .assistant-workspace-tab { width:auto; padding:0 9px; gap:8px; margin-inline:4px; font:inherit; font-size:13px; font-weight:600; color:var(--ink); background:var(--nav-active) }
  & .assistant-workspace-tab .assistant-glyph-icon:last-child svg { width:12px; height:12px; color:var(--muted) }
  & .workbench-header.immersive-titlebar>.tab-strip[data-titlebar-tabs] { flex:0 1 auto }
  & .workbench-header.immersive-titlebar:has(>.tab-strip)>.desktop-titlebar-drag { flex:1 1 0 }
  & .workbench-header.immersive-titlebar .tab-strip .tab-item[data-ear] { box-shadow:none; background:none; color:var(--muted) }
  & .workbench-directory { width:var(--conversation-width); margin-bottom:var(--dock-h); padding:0 }
  & .workbench-directory>:not(.assistant-directory) { display:none }
  & .arrival>.assistant-directory { position:fixed; z-index:5; left:0; top:var(--conversation-top); bottom:var(--dock-h); width:var(--conversation-width) }
  & .arrival[data-assistant-directory=closed]>.assistant-directory { display:none }
  & .assistant-directory { display:flex; flex-direction:column; overflow:hidden; box-sizing:border-box; padding:4px 10px 12px 12px; font-size:13px; color:var(--ink-soft) }
  & .assistant-directory :is(a,button) { display:flex; align-items:center; gap:8px; padding:0 10px; border:0; border-radius:8px; background:none; color:inherit; font:inherit; text-align:left; text-decoration:none; cursor:pointer; min-height:32px }
  & .assistant-directory :is(button,a):hover, & .conversation-row:hover { background:var(--nav-hover); color:var(--ink) }
  & .assistant-directory :is(button,a):focus-visible { outline:var(--focus-stroke); outline-offset:-2px }
  & .assistant-directory [hidden] { display:none }
  & .conversation-tools { display:flex; align-items:center; gap:2px; flex:none; min-height:42px; margin-bottom:4px; color:var(--ink); font-weight:600 }
  & .conversation-tools>:first-child { flex:1 }
  & .conversation-tools>button:last-child { margin-left:auto; color:var(--muted) }
  & .conversation-tools input { flex:1; min-width:0; height:32px; font:inherit; font-weight:400 }
  & .conversation-list { overflow:auto; overscroll-behavior:contain; flex:1; padding-inline:2px }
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
    position:fixed; inset:var(--conversation-top) 0 var(--talk-foot) var(--talk-left);
    width:auto; height:auto; min-height:0; max-height:none; transition:none;
    & .assistant-body { min-width:0; grid-template:minmax(0,1fr) / minmax(0,1fr) var(--talk-right); gap:0 }
    & .assistant-main { border-radius:0; background:none; box-shadow:none; padding-inline:var(--talk-l) var(--talk-r) }
    & .assistant-head { height:55px; padding-inline:0 }
    & .assistant-head-mark { display:none }
    & .assistant-head-title { font-size:17px; line-height:24px }
    & .assistant-head-actions { margin-right:-7px }
    & .assistant-thread {
      margin-inline:calc(-1 * var(--talk-l)) calc(-1 * var(--talk-r)); padding:22px var(--talk-r) 26px max(var(--talk-l),var(--index-inset,0px)); gap:27px; font-size:15px; line-height:1.82;
      &[data-overflow-fade][data-more] { --mw-fd:to bottom }
    }
    & .assistant-thread::before { margin:0 0 -27px }
    & .assistant-round { gap:10px 8px }
    & .assistant-msg--user { max-width:86%; margin-bottom:4px; padding:11px 16px; line-height:1.68 }
    & .assistant-msg--assistant { position:relative; max-width:100% }
    & .assistant-rich p { margin-bottom:12px }
    /* The page's words are larger, and so is what stands over and beside them: a part begins a full line apart. */
    & .assistant-rich :is(h3,h4,h5) { margin:24px 0 8px }
    & .assistant-rich h3 { font-size:calc(1em + 4px) }
    & .assistant-rich h4 { font-size:calc(1em + 2px) }
    & .assistant-rich > :first-child { margin-top:0 }
    & .assistant-table table { font-size:13px }
    & .assistant-main > :is(.assistant-strip,.assistant-placed,.assistant-board) { margin-inline:0; border-radius:10px }
    & .assistant-head [data-assistant-retract] { display:inline-grid }
    & .assistant-head [data-assistant-side-toggle] { display:none }
    &[data-side=closed] .assistant-side, & .assistant-side[data-handoff] > :not(.assistant-handoff) { display:none }
    & .assistant-side [data-assistant-block=attention] .assistant-block-head { min-height:38px; padding:0 }
    & .assistant-side [data-assistant-block=attention] .assistant-block-title { font-size:13px }
    & .assistant-side { gap:22px; margin-bottom:calc(var(--dock-h) - var(--talk-foot)); padding:4px 24px 20px 18px; background:none; box-shadow:none; border-radius:0; animation:talk-side var(--dur-move) var(--ease-quint) }
    & .assistant-side[data-info=info]:not([data-details]) { overflow:auto; overscroll-behavior:contain }
    & .assistant-side[data-info=info]:not([data-details]) .info-pane { flex:none; padding:0; margin:0; gap:22px; overflow:visible }
    /* Keep decisions first. Completed work and place summaries follow the conversation's sources and context. */
    & .info-pane > :is(.work-place-card,.assistant-event-card:has([data-card-ask][data-tone=done])) { order:1 }
    & .assistant-side:is([data-details],:not([data-info=info])) { overflow:hidden }
    & .info-tabs:not(:has([data-info-tab]:not([data-info-tab=info]):not([hidden]))), &[data-personal-thread] .info-tabs { display:none }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) { flex:none; padding:0; background:none; box-shadow:none; border-radius:0 }
    & .assistant-side .assistant-board { max-height:min(52dvh,520px); margin-inline:-8px; padding-inline:8px; overflow:hidden auto }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-head { box-shadow:none; padding:0; min-height:38px; gap:8px; align-items:center; cursor:pointer }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-title { font-size:13px; font-weight:600 }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-chevron { margin-left:auto; order:1 }
    & .assistant-side :is(.assistant-board,[data-assistant-block=references],.info-context) .assistant-block-head .assistant-glyph-icon svg { height:15px; width:15px }
    & .info-context h4, & .assistant-side> .assistant-board>.assistant-block-head[aria-expanded=false]~*, & .info-context>.assistant-block-head[aria-expanded=false]~* { display:none }
    & .info-context { flex-direction:column; align-items:stretch }
    & .info-done-when { padding:0 }
    & .info-done-when > label { margin-bottom:8px; color:var(--ink); font-size:13px; line-height:20px }
    & .info-context dl { margin-block:4px 0 }
    & .info-context-row { min-height:28px }
    /* What this message carries is on the input already, and the title says how this conversation stands. */
    & .info-context-row[data-context-row=carry], & .assistant-body:has(> .assistant-main > .assistant-head:not([data-about^="event:"])) .assistant-event-card .work-card-now > :is(.work-card-part-head,.work-card-name,.work-card-facts) { display:none }
    & .assistant-event-card .work-card-part { padding:0; border:0; border-radius:0; background:none; box-shadow:none }
    & [data-assistant-block=references] .assistant-tiles { grid-template-columns:minmax(0,1fr) }
    & [data-assistant-block=references] .assistant-block-body::before { display:none }
    & [data-assistant-block=references] .assistant-side-action { box-shadow:none; border:none; padding:0; justify-self:start; color:var(--muted) }
    & [data-assistant-block=references] .assistant-tile { display:grid; align-items:center; grid-template-columns:18px minmax(0,1fr); gap:0 8px; padding:5px 0; box-shadow:none }
    & [data-assistant-block=references] .assistant-glyph { grid-row:span 2 }
    & [data-assistant-block=references] .assistant-item-sub { grid-column:2 }
    & [data-assistant-block=references] .assistant-glyph { color:var(--accent-strong); background:none; width:18px }
    & [data-assistant-block=references] .assistant-item-title { font-weight:500; font-size:13px }
    & [data-assistant-block=references] .assistant-item-sub { font-size:11px }
    &[data-layout=drawer][data-side=open] .assistant-side { position:absolute; inset:0 0 calc(-1 * var(--talk-foot)) auto; width:min(330px,94%); margin:0; padding:12px 21px 24px; border-radius:18px 0 0 18px; background:var(--paper); box-shadow:var(--lift-3) }
  }
  @media (max-width:1120px) {
    & [data-assistant-island] .assistant-panel[data-max] .assistant-thread { gap:21px; line-height:1.75 }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-thread::before { margin-bottom:-21px }
  }
  /* The plane beside an answer is the skin's accent through the folds' own strength. It gives way where the margin is narrow. */
  @media (min-width:1151px) {
    & [data-assistant-island] .assistant-panel[data-max] .assistant-round > :nth-child(1 of .assistant-msg--assistant)::before {
      content:""; position:absolute; top:3px; left:-34px; width:22px; height:22px; background:var(--accent);
      mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='83 6 88 72'%3E%3Cpath opacity='.5' d='M86 37 167 10 111 48Z'/%3E%3Cpath d='M111 48 167 10 114 71Z'/%3E%3Cpath opacity='.62' d='M114 71 123 52 167 10Z'/%3E%3Cpath opacity='.86' d='M119 51 167 10 145 67Z'/%3E%3C/svg%3E") center / contain no-repeat;
    }
  }

  /* Nothing said yet: a greeting over the input, a few ways to begin under it. While the first message is on its way its own words
     stand where they will stay; the input goes down once it is accepted. */
  &[data-assistant-start] [data-assistant-island] .assistant-panel[data-max]:not([data-posting]) .assistant-main > * { visibility:hidden }
  /* The sheet's ground on its way to being the page, or back (assistant/talk.ts): a stand-in under the words, never read. */
  & .talk-ground { position:fixed; z-index:49; pointer-events:none; background:var(--popover); box-shadow:var(--lift-3) }
  & .talk-hello { position:absolute; inset:auto 0 calc(100% + var(--talk-rise,0px) + 32px); display:grid; justify-items:center; gap:11px; text-align:center; pointer-events:none }
  & .talk-hello[data-tight] { visibility:hidden }
  & .talk-hello > svg { width:72px; height:auto }
  & .talk-greeting { margin:0; color:var(--ink); font-size:30px; font-weight:570; line-height:1.35; overflow-wrap:anywhere }
  & .talk-offers { position:absolute; inset:calc(100% + 18px) 0 auto; display:flex; justify-content:center; gap:clamp(4px,1.3vw,20px) }
  & .talk-offers > .mw-btn { flex:0 1 auto; min-width:0; gap:7px; border-color:transparent; background:none; box-shadow:none; color:var(--muted); font-size:13px; font-weight:400 }
  & .talk-offers > .mw-btn:hover { background:var(--nav-hover); color:var(--ink) }
  & .talk-offers .assistant-glyph-icon { display:grid; flex:none }
  & .talk-offers svg { width:15px; height:15px }
  & .talk-offers > .mw-btn > span:last-child { line-height:1.6; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  & .talk-offers > .mw-btn:has(small) { height:auto }
  & .talk-offers small { display:block; line-height:1.3; white-space:normal; overflow-wrap:anywhere }
  & :is(.talk-hello,.talk-offers,.talk-unsent)[hidden], & [data-assistant-island]:has(.mw-composer__files:not(:empty),.assistant-strip-chip:not(.is-optional),[data-dictating]) > .talk-offers, &[data-assistant-start] .assistant-panel[data-posting] ~ :is(.talk-hello,.talk-offers) { display:none }
  & .talk-unsent { position:absolute; inset:calc(100% + 8px) 0 auto; display:flex; justify-content:center; gap:0 4px; color:var(--ink-soft); font-size:13px; line-height:1.55 }
  &[data-assistant-start] .talk-unsent { top:calc(100% + 14px) }
  /* Sent again: the old reason goes with the words. */
  & .assistant-panel[data-posting] ~ .talk-unsent, & [data-assistant-island][data-receiver=page] > .talk-unsent { display:none }
  & .talk-unsent p { flex:0 1 auto; min-width:0; margin:0; padding-top:4px; text-align:center; overflow-wrap:anywhere }
  & .talk-unsent .mw-failure-actions { display:contents }
  & .talk-unsent .mw-btn { display:inline-flex; padding:0 5px; border-color:transparent; color:var(--accent-strong); background:none; box-shadow:none; font-size:13px; font-weight:500 }
  & .talk-unsent .mw-btn:hover { background:var(--nav-hover) }
  & .talk-unsent [data-molis-call-id] { display:flex; margin:4px auto 0; color:var(--muted); font-weight:400 }
  & .talk-unsent:not([data-diagnostics]) [data-molis-call-id] { display:none }
  & .talk-unsent__key { flex:none; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:8px; color:var(--red); background:none; cursor:pointer }
  & .talk-unsent__key:disabled { cursor:default }
  & .talk-unsent__key:not(:disabled):hover { background:var(--nav-hover) }
  & .talk-unsent__key:focus-visible { outline:var(--focus-stroke); outline-offset:-1px }
  & .talk-unsent__key svg { width:16px; height:16px }

${TALK_EDITOR}  &[data-assistant-start] [data-assistant-island]:not([data-receiver=page]) {
${TALK_EDITOR_FIRST}  }

  /* Returning to the cited sentence uses the same file reader as the ordinary conversation. */
  &[data-side-reading] .mw-side-column[data-side-panel] { visibility:visible; z-index:48 }
  @media (min-width:761px) {
    &[data-side-reading] [data-assistant-directory] { --talk-right:calc(var(--side-panel-width,320px) + 20px) }
    &[data-side-reading] [data-assistant-island] .assistant-panel[data-max] { right:var(--talk-right) }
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
    & [data-assistant-directory] { --talk-pad:18px; --talk-rest:16px }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-msg--user { max-width:92% }
    & [data-assistant-island] .assistant-panel[data-max] .assistant-head-title { font-size:15px }
    & .talk-hello { bottom:calc(100% + var(--talk-rise,0px) + 26px); gap:8px }
    & .talk-hello > svg { width:60px }
    & .talk-greeting { font-size:24px }
    & .talk-offers { flex-wrap:wrap; gap:0 6px; top:calc(100% + 10px) }
    & .talk-offers > .mw-btn { max-width:100%; padding-inline:7px; gap:5px; font-size:12px }
    & .talk-unsent { font-size:12px }
  }
  @media (max-width:374px) {
    & [data-assistant-directory] { --talk-pad:13px }
    & .talk-offers .assistant-glyph-icon { display:none }
  }
  @media (max-height:565px) {
    & .talk-hello { bottom:calc(100% + var(--talk-rise,0px) + 16px); gap:6px }
    & .talk-hello > svg { width:44px }
    & .talk-greeting { font-size:20px }
    & .talk-offers { top:calc(100% + 7px) }
  }
  @media (max-height:455px) { & .talk-hello > svg { display:none } }
  @media (max-height:359px) { & :is(.talk-hello,.talk-offers) { display:none } }
  @media (pointer:coarse) {
    & .arrival-titlebar [aria-controls=assistant-directory] { min-width:44px; min-height:44px }
    & .talk-offers > .mw-btn, & .talk-unsent .mw-btn { min-height:44px; margin-block:-6px }
    & .talk-unsent__key { width:44px; height:44px }
  }
  @media (prefers-reduced-motion:reduce) { & .assistant-side { animation:none } }
}
@keyframes talk-side { from { opacity:0; transform:translateX(10px) } }

/* An empty project (browser/assistant/home-start.ts): the same input stands in the middle of the page it will fill, the project's
   name over it and the page's ways to begin under it. The page is still there round it; only what the two would say twice steps back. */
html body.immersive-workbench[data-home-start]:not([data-assistant-max]) {
  --conversation-top:var(--workbench-titlebar-bottom,var(--desktop-titlebar-height,48px));
  & [data-workspace] {
    --talk-pad:clamp(22px,3.6vw,58px); --talk-rise:0px;
    --talk-room:calc(100vw - var(--stage-start,0px) - var(--stage-end,0px) - 2 * var(--talk-pad));
    --talk-w:min(704px,var(--talk-room));
    --talk-l:calc(var(--stage-start,0px) + var(--talk-pad) + (var(--talk-room) - var(--talk-w)) / 2);
    --talk-start:calc(var(--conversation-top) + 96px);
    --talk-bottom:calc(var(--bar-h,88px) + 56px);
    /* Half way down the page, unless a short window needs the room over it for the name. */
    --talk-top:max(var(--talk-start),calc(var(--conversation-top) + (100dvh - var(--conversation-top) - var(--bar-h,88px)) / 2));
  }
  & .workbench-bar :is(.work-line-slot,.bar-center:not(.work-line-slot *)) { position:fixed; left:var(--talk-l); right:auto; top:var(--talk-top); bottom:auto; width:var(--talk-w); box-sizing:border-box }
  /* A container may also contain its fixed descendants (WebKit). */
  & .workbench-bar .work-line-slot { container-type:normal }
  /* The input has left its row; the row keeps its height, so the page and the toasts keep their foot. */
  & .workbench-bar .work-line-row { box-sizing:border-box; min-height:calc(var(--capsule-h) + 2 * var(--capsule-pad) + 32px) }
  & .workbench-bar .mw-bar-circles { justify-self:start; margin-left:14px }
  & .workbench-bar .work-keys { display:none }
  & .workbench-bar .work-line-input { --capsule-pad:11px }
${TALK_EDITOR}  &[data-home-start] [data-assistant-island]:not([data-receiver=page]) {
${TALK_EDITOR_FIRST}  }
  & .home-hello { position:absolute; inset:auto 0 calc(100% + 22px); padding-inline:19px; pointer-events:none }
  & .home-hello > h2 { margin:0; color:var(--ink); font-size:30px; font-weight:600; line-height:1.3; letter-spacing:-.01em; overflow-wrap:anywhere; text-wrap:balance }
  & .home-offers { position:absolute; inset:calc(100% + 16px) 0 auto; display:flex; flex-wrap:wrap; align-items:center; gap:2px 6px; padding-inline:11px }
  & [data-assistant-island]:has([data-dictating]) > .home-offers { display:none }
  & .home-offer { appearance:none; display:inline-flex; align-items:center; gap:7px; min-height:30px; padding:0 8px; border:0; border-radius:8px; background:none; color:var(--ink-soft); font:inherit; font-weight:var(--weight-control,500); cursor:pointer; transition:color var(--dur-hover) var(--ease-quint),background-color var(--dur-hover) var(--ease-quint) }
  & .home-offer > svg { flex:none; width:15px; height:15px }
  & .home-offer:is(:hover,:focus-visible) { background:var(--nav-hover); color:var(--ink) }
  & .home-offer:focus-visible { outline:var(--focus-stroke); outline-offset:var(--focus-stroke-inset) }
  /* Under the row however many lines it takes: it is the row's last piece. */
  & .home-offer-why { flex:0 0 100%; box-sizing:border-box; min-height:20px; margin:8px 0 0; padding-inline:8px; color:var(--muted); font-size:13px; line-height:20px; overflow-wrap:anywhere }
  /* The name and the ways to begin are said once, by the input. */
  /* The page's own controls stay where they always are: making the page one's own is a way to begin too. There is nothing to read again yet. */
  & [data-work-surface=home] :is(.mw-first-page__meta > span:first-child, h1, [data-home-group=start], .home-page-actions [data-home-control=refresh], [data-home-margin]) { visibility:hidden }
  @media (prefers-reduced-motion:reduce) { & .home-offer { transition:none } }
}
`.replace(/\n\s*/g, "");

// The board and its records use the SDK parts. Only their placement belongs
// here. The project work line takes over again on leaving the conversation.
export const ASSISTANT_BOARD_STYLES = /* @__PURE__ */ (() => {
  const PANEL = "html body [data-assistant-island] .assistant-panel";
  return `
  ${PANEL}[data-personal-thread] :is(.work-lists,.work-place-card,.info-tabs [data-info-tab]:not([data-info-tab=info])) { display:none }
  ${PANEL}[data-personal-thread] .assistant-side:not([data-details], [data-task-list], [data-terminal-front]) .info-pane { display:flex }
  ${PANEL}[data-personal-thread] .assistant-head { box-shadow:none }
  ${PANEL}[data-personal-thread][data-layout=drawer] .assistant-body { grid-template-columns:minmax(0,1fr) }
  ${PANEL}[data-personal-thread][data-layout=drawer] .assistant-side:not([data-details]) .info-context { display:block }
  ${PANEL}[data-personal-thread][data-layout=drawer][data-side=closed] .assistant-side { display:none }
  ${PANEL}:is([data-with-board],[data-with-terminal]):not([data-max]) {
    top:auto; min-height:min(var(--assistant-card-room,0px),var(--assistant-room-y)); height:var(--reading-height,min(62dvh,400px,var(--assistant-room-y))); max-height:var(--assistant-room-y);
  }
  ${PANEL}[data-with-board] :is(.info-tabs, .assistant-strip-state, .assistant-strip-now), ${PANEL}[data-with-terminal] .info-tabs,
  ${PANEL}[data-with-board] .assistant-strip:not(:has(.assistant-strip-actions button:not([hidden]))),
  ${PANEL} .assistant-side[data-details] :is(.assistant-board-tabs,.assistant-board,.assistant-terminal),
  ${PANEL} .assistant-side[data-task-list] .info-pane { display:none }
  .assistant-board { flex:1; min-height:0; padding:4px 8px 8px 14px; overflow:auto; overscroll-behavior:contain }
  .assistant-board-tabs,.assistant-record-path,.assistant-step-work { flex:none; min-width:0 }
  .assistant-step-work { max-height:45vh; overflow:auto }
  .assistant-board-tabs { margin:-2px 4px 2px }
  .assistant-board-tabs:not([hidden]):has([data-terminal-split]) { display:flex; align-items:center; justify-content:space-between }
  /* The terminal is only itself: no ground, frame, caption or ring. It stands on the page it is in. */
  ${PANEL} .assistant-side[data-terminal-front]:not([data-details]) > :not(.assistant-board-tabs,.assistant-terminal),
  ${PANEL} .assistant-terminal[hidden], ${PANEL}[data-record=terminal] :is(.assistant-thread,.assistant-jump,.assistant-strip) { display:none }
  ${PANEL} .assistant-side[data-terminal-front] { overflow:hidden }
  .assistant-terminal { flex:1; min-height:0; min-width:0; display:flex; flex-direction:column; gap:8px; padding:4px 0 4px 10px; color:var(--ink) }
  ${PANEL} .assistant-main > .assistant-terminal { padding:8px 16px 12px 24px }
  .assistant-terminal-screen { flex:1; min-height:120px; min-width:0 }
  .assistant-terminal-view { height:100%; min-width:0; color:var(--ink) }
  .assistant-terminal-view :is(.xterm,.xterm-viewport,.xterm-screen,.xterm-scrollable-element) { background:none!important }
  .assistant-terminal-view .xterm { outline:none; box-shadow:none }
  .assistant-terminal-split { padding:16px 8px 16px 24px }
  @media (max-width:760px) { [data-assistant-terminal-split],[data-terminal-split] { display:none!important } }
  /* The narrowest head has room for its tabs or this key, not both: the terminal has a tab of its own there, and the conversation has the key. */
  @media (max-width:400px) { ${PANEL} .assistant-head[data-record-tabs] [data-assistant-terminal] { display:none } }
  .assistant-terminal-ask { flex:none; display:flex; align-items:center; justify-content:space-between; gap:12px; font-size:13px; line-height:1.5 }
  .assistant-terminal-ask[hidden] { display:none }
  .assistant-terminal-ask p { margin:0 }
  .assistant-terminal-notes { grid-column:1/-1; display:grid; gap:4px; min-width:0 }
  .assistant-terminal-notes[hidden] { display:none }
  .assistant-terminal-note { min-width:0; color:var(--muted); font-size:13px }
  .assistant-terminal-note:not(:has(.assistant-terminal-read)) { display:flex; align-items:center; gap:8px }
  .assistant-terminal-read { display:inline-flex; align-items:center; gap:6px; min-height:28px; padding:0; border:0; background:none; color:inherit; font:inherit; text-align:start; cursor:pointer }
  .assistant-terminal-read:hover { color:var(--ink) }
  .assistant-terminal-note svg { width:14px; height:14px }
  .assistant-terminal-read > :last-child { transition:transform var(--dur-hover) var(--ease-quint) }
  .assistant-terminal-read[aria-expanded=false] > :last-child { transform:rotate(-90deg) }
  .assistant-terminal-lines { margin:4px 0 0; max-height:280px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font-family:var(--font-mono); font-size:12px; line-height:1.7; color:var(--ink-soft) }
  .assistant-board-glance { min-width:0; max-width:100% }
  .assistant-board-glance .mw-task-glance { width:100% }
  /* Share a narrow line between the name and the exceptions. A long list
     may wrap, but must never squeeze the task name down to the dot. */
  .assistant-board-glance .mw-task-glance > span:has(+ small) { flex:none; max-width:50% }
  .assistant-board-glance .mw-task-glance > small { margin-inline-start:auto; flex-shrink:1; min-width:0; overflow-wrap:anywhere; text-align:end }
  .assistant-board .mw-task-line[data-alert=waiting] .mw-task-line__note { color:var(--amber) }
  .assistant-board .mw-task-line[data-alert=failed] .mw-task-line__note { color:var(--red) }
  .assistant-board-ring[hidden] { display:none }
  .mw-capsule__state.assistant-board-ring:hover { background:var(--nav-hover) }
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
  :is(.assistant-record-path,.assistant-record-message,.assistant-step-work) { margin:0 20px }
  .assistant-record-message { font-size:13px; color:var(--muted); padding-block:12px }
  ${PANEL}:is([data-record=board],[data-record=child],[data-record=missing]) .assistant-thread,
  ${PANEL}[data-record]:not([data-record=""]) :is(.assistant-strip,.assistant-jump),
  ${PANEL} .assistant-thread[data-record-filter] > :not([data-record-item],.assistant-problem) { display:none }
  ${PANEL} .assistant-thread[data-record-filter] ~ .mw-turn-index { display:none }
  ${PANEL}:not([data-max],[data-paired]) .mw-turn-index { --index-width:18px }
  ${PANEL}[data-max] .mw-turn-index { --index-left:clamp(0px, var(--talk-l) - 48px, 18px); --index-width:min(30px, var(--talk-l) - 4px) }
  @media (max-width:760px),(pointer:coarse) {
    ${PANEL} .assistant-thread:has(~ .mw-turn-index:not([hidden])) { --index-inset:48px; padding-left:max(var(--index-inset),var(--talk-l,0px)) }
    ${PANEL}[data-max] .mw-turn-index { --index-left:0px }
  }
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
  /* A bar of its own: what is read fades out before its line, never half cut right below a button. */
  .assistant-task-record .mw-subtask__context { margin-inline:20px; padding:6px 0; background:none }
  /* Where someone reads in the conversation holds the panel's upper edge, and a taller input takes from its height. A record is no place in it:
     it has the whole of the one height there is beside tasks, and what a waiting card is lent (assistant/card-room.ts). */
  ${PANEL}[data-record=child] { --reading-height:initial }
  .assistant-task-record .mw-subtask__context:not(:has(button[data-subtask-action])) { display:none }
  .assistant-task-record .mw-subtask__thread { gap:12px; padding:14px 20px 12px }
  .assistant-task-record .mw-subtask__detail:last-child { margin-bottom:0 }
  /* The one shared fade, only while something is above. With the keyboard on it the ring lies on the edge of the text, whole. */
  .assistant-task-record .mw-subtask__thread[data-more] { --mw-fd:to bottom }
  .assistant-task-record .mw-subtask__thread:focus-visible { outline-offset:-2px; mask-image:none }
  /* The list comes newest first; a conversation ends with the newest. The card that waits stands last, in view, and what was decided before is above it. */
  .assistant-task-record [data-subtask-detail=sdk-reviews] :is(.mw-subtask__detail-body > div:not([hidden]),.agent-review) { display:flex; flex-direction:column-reverse; reading-flow:flex-visual }
  .assistant-task-record [data-subtask-detail=sdk-reviews] [data-review-more] { align-self:flex-start }
  .assistant-task-input .mw-subtask__composer { padding:0; background:none; border:0 }
  @media(max-width:760px),(pointer:coarse) {
    .assistant-board .mw-task-line:is(button),.assistant-board-glance .mw-task-glance,.assistant-board-ring { min-height:44px }
    .assistant-records .mw-record-tab > button[role=tab] { min-height:44px; padding-inline:8px }
    .assistant-records .mw-record-tab > .mw-record-tab__close { width:44px; height:44px }
    :is(.assistant-record-path,.assistant-record-message,.assistant-step-work) { margin-inline:12px }
  }
  /* A narrow record is mostly its text. What stands over it is said once: the path where it leads further than the tab right above it does,
     and where the work was done by the press that opens it. */
  @media(max-width:760px) {
    .assistant-record-path:not(:has(li:nth-child(3))) { display:none }
    .assistant-main:has(.assistant-task-record [data-subtask-action=open-session]) .mw-step-work__there { display:none }
    .assistant-step-work { margin-top:4px }
    .assistant-step-work .mw-step-work { h2 { font-size:17px } > dl { gap:8px; margin-top:10px } }
    ${PANEL} .assistant-main > .assistant-placed { margin-top:4px; padding-inline:12px }
    .assistant-task-record .mw-subtask__context { margin-inline:12px; padding:2px 0 4px }
    .assistant-task-record .mw-subtask__thread { padding-inline:12px }
  }
`;
})();

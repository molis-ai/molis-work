/** Layout only; controls, colors, and focus behavior use the shared system. */

export const CODING_STYLES = `
.coding-material { min-width:0; padding:12px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
[data-coding-subagents] > details { padding:8px 0; border-top:1px solid var(--line); }
[data-coding-subagents] summary { cursor:pointer; color:var(--ink); }
[data-coding-subagents] .coding-turn { font-size:13px; margin-top:12px; color:var(--ink); }
/* Two columns when there is room for both; a narrow results panel stacks them instead of squeezing. */
.coding-compare { display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px; padding:12px 0; border-top:1px solid var(--line); }
.coding-compare-head { grid-column:1 / -1; display:flex; align-items:center; justify-content:space-between; gap:8px; }
.coding-compare-column { min-width:0; display:grid; grid-template-columns:minmax(0, 1fr); align-content:start; gap:4px; padding:8px; border:1px solid var(--line); border-radius:8px; overflow-wrap:anywhere; }
.coding-compare-column h4 { margin:0; font-size:13px; }
.coding-compare-column p { margin:0; color:var(--muted); font-size:12px; }
/* Auto margins would size the conclusion to its content (up to var(--coding-reading)) instead of the column it sits in. */
.coding-compare-column .coding-turn { min-width:0; max-width:none; margin:4px 0 0; }
.coding-compare-column pre { max-width:100%; overflow:auto; }
[data-coding-subagents] .mw-field { display:grid; gap:4px; margin:12px 0 8px; }
[data-coding-subagents] textarea { width:100%; resize:vertical; }
.coding-material pre { max-height:14rem; max-width:100%; overflow:auto; white-space:pre; font-size:12px; }
[data-coding-workbench] { container: molis-coding / inline-size; --coding-reading: var(--mw-page-width, var(--mw-bar-column, 680px)); }
.coding-layout { height:100%; min-height:0; }
/* One of the two is on show: the front page, or a conversation (browser/main/home.ts). */
[data-coding-detail=true] .coding-home, [data-coding-workbench]:not([data-coding-detail=true]) .coding-stage, .coding-home-back { display:none; }
.coding-home { position:relative; box-sizing:border-box; height:100%; padding-block:32px calc(24px + var(--mw-bar-over,0px)); padding-inline:var(--mw-page-insets,24px); overflow-y:auto; overscroll-behavior:contain; }
.coding-home__column { display:grid; grid-template-columns:minmax(0,1fr); gap:24px; width:min(100%,680px); margin:0 auto; }
.coding-home__column > [hidden], .coding-home__status:empty, [data-coding-home-next]:empty { display:none; }
.coding-home__status { margin:0; color:var(--muted); font-size:13px; line-height:1.6; }
.coding-home__none { margin:0; padding:12px 0; color:var(--muted); font-size:13px; line-height:1.6; }
/* What a list stands for goes on under it with no box of its own; the rings hang left of the text, as on every front page. */
.coding-home [data-coding-home-kept] { padding:0; background:none; }
.coding-home [data-coding-home-kept] [aria-expanded=true] svg { transform:rotate(90deg); }
.coding-layout .coding-stage { min-width:0; }
.coding-queued { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 0 8px; padding:8px 12px; border-radius:var(--radius-item, 8px); background:color-mix(in srgb, var(--amber) 12%, var(--paper)); }
.coding-queued p { margin:0; font-size:13px; color:var(--ink); }
.coding-queued-actions { display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
/* 115-5: what is asked, and what a branch says of itself, stand on a soft ground of their own in the reading column. */
.coding-overlap { display:grid; gap:6px; margin:0 16px 12px; padding:14px 16px; border-radius:14px; background:var(--rail); font-size:13px; line-height:1.6; animation:craft-rise var(--dur-panel,.28s) var(--ease-quint) both; }
.coding-overlap[hidden] { display:none; }
/* The platform's card is a sheet of its own: it is not laid on a second one. */
.coding-overlap[data-approving] { padding:0; background:none; }
.coding-overlap h3 { margin:0; font-size:14px; font-weight:var(--weight-title,600); line-height:1.5; overflow-wrap:anywhere; }
.coding-overlap ul { max-height:25vh; overflow:auto; margin:0; padding:0; list-style:none; color:var(--ink-soft); overflow-wrap:anywhere; }
.coding-overlap p { margin:0; color:var(--muted); }
.coding-overlap__actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:6px; }
.coding-overlap__actions button { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
.coding-overlap__actions[hidden] { display:none; }
/* The end of a round: what branched off it stays, the way to branch off another comes with the pointer or the keyboard. */
.coding-fork-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px; min-height:var(--compact-h); max-width:var(--coding-reading); margin:-20px auto 12px; }
/* An answer's list of sources leaves no room of its own under it: the line stands below it, never over it. */
.mw-cite-sources ~ .coding-reading--after[hidden] + .coding-fork-line { margin-top:4px; }
.coding-fork-line .mw-btn { max-width:min(100%,28ch); color:var(--muted); font-weight:var(--weight-body,400); }
.coding-fork-line .mw-btn > [data-slot=button-label] { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-fork-line .mw-btn:is(:hover,:focus-visible) { color:var(--ink); }
.coding-fork-line [data-coding-fork-round] { opacity:0; transition:opacity .16s; }
[data-run]:is(:hover,:focus-within) > .coding-fork-line [data-coding-fork-round] { opacity:1; }
@media not ((hover:hover) and (pointer:fine)) { .coding-fork-line [data-coding-fork-round] { opacity:1; } }
.coding-fork-origin { max-width:var(--coding-reading); margin:0 auto 24px; }
.coding-fork-origin__said { display:grid; grid-template-columns:18px minmax(0,1fr) auto; align-items:center; gap:2px 12px; padding:12px 12px 12px 16px; border-radius:14px; background:var(--rail); font-size:13px; line-height:1.6; }
.coding-fork-origin__mark { grid-row:1 / 3; align-self:start; margin-top:4px; color:var(--muted); }
.coding-fork-origin__mark svg { display:block; width:16px; height:16px; }
.coding-fork-origin__said > :is(strong,.coding-fork-origin__of) { grid-column:2; justify-self:start; max-width:100%; padding:0; border:0; border-radius:4px; background:none; color:var(--ink); font:inherit; font-size:14px; font-weight:var(--weight-control,500); text-align:start; overflow-wrap:anywhere; }
.coding-fork-origin__of { cursor:pointer; }
.coding-fork-origin__of:hover { text-decoration:underline; text-underline-offset:3px; }
.coding-fork-origin__of:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
.coding-fork-origin__said > p { grid-column:2; margin:0; color:var(--muted); }
.coding-fork-origin__said > .mw-btn { grid-column:3; grid-row:1 / 3; }
.coding-fork-origin > [data-coding-fork-review] { margin-top:8px; }
@container molis-coding (max-width:460px) { .coding-fork-origin__said { grid-template-columns:18px minmax(0,1fr); } .coding-fork-origin__said > .mw-btn { grid-column:2; grid-row:auto; justify-self:start; margin-top:8px; } }
/* The rounds a branch was given: the same words, a step back, and one line while they stand right beside it. */
[data-coding-fork-earlier] { max-width:var(--coding-reading); margin:0 auto; }
[data-coding-fork-earlier] > .coding-saved-round { opacity:.72; transition:opacity .2s; }
[data-coding-fork-earlier] > .coding-saved-round:is(:hover,:focus-within) { opacity:1; }
[data-coding-fork-earlier][data-folded] > :not([data-coding-fork-fold]) { display:none; }
[data-coding-fork-fold] { display:flex; align-items:center; gap:6px; min-height:max(32px,var(--compact-h)); margin:0 0 12px -8px; padding:0 10px 0 6px; border:0; border-radius:9px; background:none; color:var(--muted); font:inherit; font-size:13px; cursor:pointer; }
[data-coding-fork-fold]:hover { background:var(--nav-hover); color:var(--ink); }
[data-coding-fork-fold]:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; }
[data-coding-fork-fold] svg { width:13px; height:13px; transition:transform .2s var(--ease-quint); }
[data-coding-fork-fold][aria-expanded=true] svg { transform:rotate(90deg); }
/* What was brought from beside the conversation, over the box it goes with. */
.coding-brought { display:inline-flex; align-items:center; gap:6px; max-width:min(100%,44ch); height:28px; padding:0 4px 0 10px; border-radius:9px; background:var(--rail); color:var(--ink-soft); font-size:12px; }
.coding-brought > svg { flex:none; width:14px; height:14px; color:var(--muted); }
.coding-brought > span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-brought > button { flex:none; display:grid; place-items:center; width:22px; height:22px; padding:0; border:0; border-radius:6px; background:none; color:var(--muted); cursor:pointer; }
.coding-brought > button:hover { background:var(--nav-hover); color:var(--ink); }
.coding-brought > button:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; }
.coding-brought > button svg { width:12px; height:12px; }
/* A question beside a conversation has the page to itself. */
[data-coding-asking] :is(.coding-home,.coding-stage) { display:none !important; }
.coding-aside { display:flex; flex-direction:column; box-sizing:border-box; height:100%; min-height:0; padding-inline:var(--mw-page-insets,24px); }
.coding-aside[hidden] { display:none; }
.coding-aside > .coding-aside__head, .coding-aside__list > * { box-sizing:border-box; width:min(100%,var(--coding-reading)); margin-inline:auto; }
.coding-aside__head { display:flex; align-items:center; gap:8px; flex:none; padding-block:10px; }
.coding-aside__head > div { flex:1; min-width:0; }
.coding-aside__head h2 { margin:0; font-size:15px; font-weight:var(--weight-title,600); line-height:1.5; }
.coding-aside__head p { display:flex; min-width:0; margin:0; color:var(--muted); font-size:12px; line-height:20px; }
.coding-aside__head p > span { flex:none; }
.coding-aside__head p .mw-btn--link { display:block; min-width:0; height:20px; text-align:start; min-height:20px; padding:0; overflow:hidden; color:inherit; font-size:12px; text-overflow:ellipsis; white-space:nowrap; }
.coding-aside__list { flex:1; min-height:0; padding-block:12px calc(24px + var(--mw-bar-over,0px)); overflow-y:auto; overscroll-behavior:contain; }
.coding-aside__empty { display:grid; gap:4px; color:var(--muted); font-size:14px; line-height:1.65; }
.coding-aside__empty[hidden] { display:none; }
.coding-aside__empty strong { color:var(--ink); font-size:16px; font-weight:var(--weight-title,600); }
.coding-aside__pair { margin-bottom:28px; }
/* Outlined, not filled: what is asked here is not said in the conversation. */
.coding-aside__asked { width:fit-content; max-width:min(64ch,85%); margin:0 0 14px auto; padding:10px 15px; box-sizing:border-box; border:1px solid var(--line-strong,var(--line)); border-radius:19px 19px 5px 19px; font-size:13px; line-height:1.7; white-space:pre-wrap; overflow-wrap:anywhere; }
.coding-aside__state { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:0; color:var(--muted); font-size:13px; line-height:1.6; }
.coding-aside .coding-turn { margin-bottom:0; }
.coding-aside > [data-coding-input] { flex:none; }
.coding-export { width:min(300px,calc(100vw - 32px)); padding:10px; }
.coding-export > strong { display:block; padding:2px 8px 8px; font-size:13px; font-weight:var(--weight-title,600); }
.coding-export > p { margin:8px 8px 4px; color:var(--muted); font-size:12px; line-height:1.6; }
@media (prefers-reduced-motion:reduce) { .coding-overlap { animation:none; } .coding-fork-line [data-coding-fork-round],[data-coding-fork-fold] svg,[data-coding-fork-earlier] > .coding-saved-round { transition:none; } }
/* A record takes the place of the conversation: a subtask's own conversation, a round alone, or the plan or the task
   board where there is no room beside (records.ts). The tabs stand in the conversation's head, where its title was. */
.coding-records { flex:1 1 auto; min-width:0; }
[data-coding-workbench][data-coding-tabs] .coding-identity { flex:none; }
[data-coding-workbench][data-coding-tabs] .coding-identity-copy { display:none; }
.coding-record-path { flex:none; box-sizing:border-box; padding-block:8px 0; padding-inline:var(--mw-page-insets,max(24px,(100% - var(--coding-reading))/2)); }
/* What was done at a step leads its record. Over, it is the whole of it; under way, or with a conversation of its own, that goes on below. */
.coding-record-work { max-height:45vh; overflow:auto; padding-block:12px; }
[data-coding-workbench][data-coding-showing=step] .coding-record-work { flex:1 1 auto; max-height:none; min-height:0; padding-block:16px 40px; }
.coding-step-verdict { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; min-height:28px; }
.coding-step-verdict .mw-btn--ghost { border-color:transparent; background:none; box-shadow:none; color:var(--muted); font-weight:400; }
.coding-step-verdict .mw-btn--ghost:hover { color:var(--ink); }
.coding-step-verdict__notes { color:var(--ink); line-height:1.7; white-space:pre-wrap; overflow-wrap:anywhere; }
.coding-record { display:none; flex:1 1 auto; min-height:0; padding-block:16px 32px; padding-inline:var(--mw-page-insets,24px); outline:none; }
.coding-record > * { max-width:var(--coding-reading); margin-inline:auto; }
.coding-record-child { flex:1 1 auto; min-height:0; }
/* The tab names the subtask, the path leads back and the bar takes its words: the shared part says only what is its own. */
.coding-record-child .mw-subtask { border:0; border-radius:0; box-shadow:none; background:none; }
.coding-record-child :is(.mw-subtask__head,.mw-subtask__parent,.mw-subtask__intro > :is(h3,p)) { display:none; }
.coding-record-child .mw-subtask__feedback { box-sizing:border-box; padding-block:8px 0; padding-inline:var(--mw-page-insets,max(24px,(100% - var(--coding-reading))/2)); border:0; background:none; }
.coding-record-child .mw-subtask__context { box-sizing:border-box; margin-block:0; margin-inline:var(--mw-page-insets,max(24px,(100% - var(--coding-reading))/2)); padding:8px 0; background:none; }
.coding-record-child .mw-subtask__context:not(:has([data-subtask-action])) { display:none; }
.coding-record-child .mw-subtask__thread { padding-block:16px 32px; padding-inline:var(--mw-page-insets,max(24px,(100% - var(--coding-reading))/2)); }
[data-coding-workbench]:is([data-coding-showing=child],[data-coding-showing=plan],[data-coding-showing=board],[data-coding-showing=step]) :is([data-coding-turns],[data-coding-latest]) { display:none !important; }
[data-coding-workbench][data-coding-showing=plan] .coding-record-plan, [data-coding-workbench][data-coding-showing=board] .coding-record-tasks { display:block; }
[data-coding-workbench][data-coding-showing=child] [data-coding-composer] { display:none; }
[data-coding-workbench][data-coding-showing=round] [data-coding-turns] > :not([data-record-item]) { display:none; }
[data-coding-workbench][data-coding-showing=round] .mw-turn-index { display:none; }
/* What a round carries out and whom it handed work to, each one quiet line that leads to the record. */
.coding-round-line { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 12px; max-width:var(--coding-reading); margin:0 auto 16px; font-size:12px; line-height:20px; color:var(--muted); }
.coding-round-line .mw-btn--link { min-width:0; max-width:100%; height:auto; min-height:20px; padding:0; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-tasks-line { max-width:var(--coding-reading); margin:0 auto; }
[data-coding-showing=board] .coding-tasks-line { display:none; }
.coding-tasks { box-sizing:border-box; height:100%; overflow:auto; overscroll-behavior:contain; padding:4px 16px 24px; overflow-wrap:anywhere; }
.coding-tasks .mw-task-line {
  display:grid; grid-template-columns:18px minmax(0,1fr) auto; align-items:start; gap:4px 10px;
  min-height:var(--compact-h); padding-block:12px; padding-inline-start:min(calc(var(--depth,0) * 16px),20%); line-height:1.65;
}
.coding-tasks .mw-task-line + .mw-task-line:not([data-phase]) { border-top:1px solid var(--line); border-radius:0; }
.coding-tasks .mw-task-line__name { grid-column:2; grid-row:1; white-space:normal; font-weight:var(--weight-control); overflow-wrap:anywhere; }
.coding-tasks .mw-task-mark { margin-block-start:3px; }
.coding-tasks .mw-task-line__more { grid-area:1/3; padding:3px 0; opacity:1; }
.coding-tasks .mw-task-line[data-step] { padding-block:12px; }
.coding-tasks .mw-task-line__close { grid-area:1/3; }
.coding-tasks .mw-step-words { grid-column:2; grid-row:1; }
.coding-tasks :is(.mw-task-line__by,.mw-task-line__note) { grid-column:2/-1; max-width:none; margin:0; padding:0; white-space:normal; }
.coding-tasks .mw-task-line[data-phase] { grid-template-columns:minmax(0,1fr) auto; align-items:baseline; font-size:16px; }
.coding-tasks .mw-task-line[data-phase] .mw-task-line__name { grid-column:1; font-weight:var(--weight-title); }
.coding-tasks [data-phase] .mw-task-line__note { grid-row:1; }
.coding-tasks [data-phase] + .mw-task-line { border-top:0; }
.coding-tasks :is(button.mw-step-add,.mw-task-source,.mw-btn) { min-height:var(--compact-h); }
.coding-tasks button.mw-step-add { margin-top:10px; }
.coding-stage { height:100%; min-height:0; display:grid; grid-template-columns:minmax(0,1fr); }
[data-coding-results=true] .coding-stage { grid-template-columns:minmax(0,1fr) 320px; }
/* The bar's input grows over the page's foot while there is more than a line in it: the conversation and what asks stay above it. */
.coding-dialogue { position:relative; box-sizing:border-box; min-width:0; padding-bottom:var(--mw-bar-over,0px); }
.mw-layout-primitives .coding-dialogue-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.coding-identity { display:flex; flex:1 1 auto; align-items:center; gap:8px; min-width:0; }
/* The title, then the folder it works in, on one line; the folder goes under it where there is no room. */
.coding-identity-copy { display:flex; flex:1; flex-wrap:wrap; align-items:baseline; gap:0 14px; min-width:0; }
.coding-identity-copy h2 { min-width:0; max-width:100%; margin-inline-start:-6px; }
.coding-identity-copy p { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-identity-copy p { max-width:60ch; }
[data-coding-goal-dialog] [data-coding-goal-list] {
  display:flex; flex-direction:column; gap:1px; max-height:280px; overflow:auto; margin:0; padding:4px 0;
}
[data-coding-goal-dialog] [data-coding-goal-list]:not(:has(.mw-dir-row)) {
  font-size:12px; line-height:1.5; color:var(--muted);
}
[data-coding-goal-dialog] [data-coding-goal-list] .mw-dir-row.is-selected::before { content:none; }
.coding-workspace svg { width:12px; height:12px; margin-right:4px; }
/* Tab and return-to-opener must leave room for the floating jump button. */
/* What is placed inside it, such as words only a screen reader gets, scrolls with it instead of making the page longer. */
.coding-next-round { justify-content:flex-start; }
.coding-turns { position:relative; overflow-anchor:none; overscroll-behavior:contain; scroll-padding-block-end:64px; }
.mw-layout-primitives .coding-dialogue > [data-coding-turns]:has(+ .mw-turn-index:not([hidden])) {
  padding-left:max(calc(var(--index-width, 24px) + 6px), var(--coding-start, 0px));
}
@container molis-coding (max-width:760px) {
  .coding-dialogue { --index-width:44px }
  .coding-dialogue .mw-turn-index__marks button { height:44px; padding-inline:9px }
}
@media (pointer:coarse) { .coding-dialogue { --index-width:44px } }
/* A long session keeps dozens of rounds in the page. Rounds out of view skip layout and paint, so drawing earlier rounds while
   scrolling does not relayout every round already there. A round is skipped once it has ended and its height is known (round-heights.ts); its
   margins stay inside it either way, so that height is the same skipped or not, and so does the focus ring of a line that starts at its edge. */
.coding-turns > [data-run] { display:flow-root; margin-inline:-4px; padding-inline:4px; }
.coding-turns > [data-run][data-measured]:not([data-live]) { content-visibility:auto; contain-intrinsic-block-size:var(--run-h); }
/* Earlier rounds of a long session load as the reader scrolls up; the control is also a button for keyboard and screen readers. */
/* The slash menu opens above the composer; the palette is a centred list. Both keep the keyboard in the field. */
dialog.coding-palette { position:fixed; inset:12vh auto auto 50%; translate:-50% 0; margin:0; width:min(560px,calc(100vw - 32px)); padding:0; border:1px solid var(--line); border-radius:14px; background:var(--paper); box-shadow: var(--lift-3); }
dialog.coding-palette::backdrop { background:var(--scrim); }
.coding-palette-shell { display:grid; gap:0; }
.coding-palette-shell > .mw-input { border:0; border-bottom:1px solid var(--line); border-radius:14px 14px 0 0; padding:16px; font-size:15px; box-shadow:none; }
.coding-palette-list { max-height:min(52vh,420px); overflow:auto; margin:0; padding:8px; list-style:none; }
.coding-palette-item { display:grid; grid-template-columns:auto minmax(0,1fr) auto auto; align-items:center; gap:12px; padding:8px 12px; border-radius:8px; cursor:pointer; font-size:13px; }
.coding-palette-item[aria-selected=true] { background:color-mix(in srgb,var(--ink) 7%,transparent); }
.coding-palette-kind { color:var(--faint); font-size:11px; }
.coding-palette-label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-palette-detail { color:var(--muted); font-size:12px; }
.coding-palette-empty { padding:16px; color:var(--muted); font-size:13px; }
.coding-palette-foot { margin:0; padding:8px 16px; border-top:1px solid var(--line); color:var(--faint); font-size:11px; }
/* The session's messages with others of the project and its background commands, in the results panel. */
.coding-mail { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; min-width:0; }
.coding-mail h3 { margin:0; }
.coding-mail-head { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; }
.coding-mail-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; margin:0; min-width:0; overflow-wrap:anywhere; }
.coding-mail-line .mw-btn { padding:0 4px; max-width:100%; white-space:normal; text-align:left; overflow-wrap:anywhere; }
.coding-mail-note { margin:0; font-size:12px; color:var(--muted); }
.coding-mail-body > summary { cursor:pointer; font-size:12px; color:var(--muted); }
.coding-mail-body p { margin:8px 0 0; white-space:pre-wrap; }
.coding-mail-list { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
.coding-mail-list li { display:grid; gap:4px; min-width:0; padding:8px 0; border-top:1px solid var(--line); }
.coding-mail-list li:first-child { border-top:0; }
.coding-mail-list li[data-state="cancelled"], .coding-mail-list li[data-state="expired"] { opacity:.7; }
.coding-mail-list > li > .mw-btn { justify-self:start; }

.coding-background-command { font-family:var(--mw-font-mono, ui-monospace, monospace); font-size:12px; overflow-wrap:anywhere; min-width:0; }
.coding-earlier { display:block; margin:4px auto 24px; min-height:32px; padding:0 16px; border:1px solid var(--line); border-radius:var(--r-control); background:var(--paper); color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.coding-earlier:hover:not(:disabled) { color:var(--ink); border-color:color-mix(in srgb,var(--ink) 30%,var(--line)); }
.coding-earlier:disabled { cursor:progress; }
.coding-title-reply { margin:0 0 8px; font-size:12px; color:var(--muted); }
.coding-title-reply > summary { display:inline-flex; align-items:center; gap:8px; cursor:pointer; }
.coding-title-reply > summary svg { width:14px; height:14px; }
.coding-title-reply > pre { max-height:18rem; overflow:auto; margin:8px 0 0; padding:12px; border-radius:8px; background:color-mix(in srgb,var(--ink) 4%,var(--paper)); white-space:pre-wrap; font:12px/1.6 inherit; }
.coding-dialogue > [data-coding-report-reader]:not([hidden]) ~ :is(.coding-composer,.coding-status) { display:none; }
/* The report reads like a document in the same column as the conversation, with its actions kept in reach. */
[data-coding-report-reader] > header { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; align-items:center; gap:8px; max-width:var(--coding-reading); margin:0 auto; padding:12px 0; border-bottom:1px solid var(--line); background:color-mix(in srgb,var(--paper) 94%,transparent); backdrop-filter:blur(8px); }
[data-coding-report-reader] > header .mw-btn { height:28px; min-height:28px; padding-inline:12px; font-size:12px; }
[data-coding-report-reader] > header [data-coding-report-close] { margin-right:auto; gap:4px; }
[data-coding-report-reader] > header [data-coding-report-close] svg { width:14px; height:14px; }
/* The reader is its own scroll area; without it a long report runs past the frame and cannot be reached. */
[data-coding-report-reader] { flex:1 1 0; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:0 32px 32px; }
/* 12px text measured in its own ch would sit narrower than the 13px column above and below it. */
[data-coding-report-reader] > p { max-width:calc(var(--coding-reading) * 13 / 12); margin:8px auto 0; }
[data-coding-report-reader] > p:empty,[data-coding-report-reader] > p[hidden] { display:none; }
.coding-report { max-width:var(--coding-reading); margin:16px auto; overflow-wrap:anywhere; color:var(--ink); font-size:13px; line-height:1.7; }
.coding-report h1,.coding-report h2,.coding-report h3 { margin:1.4em 0 .5em; font-weight:600; line-height:1.4; }.coding-report > :first-child { margin-top:0; }
.coding-report h1 { font-size:20px; }.coding-report h2 { font-size:15px; }.coding-report h3 { font-size:15px; }.coding-report :not(pre) > code { padding:.12em .38em; border-radius:5px; background:color-mix(in srgb,var(--ink) 6%,transparent); font-size:.88em; }
.coding-report pre { position:relative; overflow:auto; padding:12px 16px; background:var(--rail); border:1px solid var(--line); border-radius:var(--radius-control); }
/* A single line of code must still have room for the copy target inside its scroll area. */
:is(.coding-report,.coding-turn) pre[data-enriched] {
  min-height:calc(var(--compact-h) + 2px);
  .coding-code-copy { position:absolute; right:6px; top:clamp(0px,(100% - var(--compact-h)) / 2,6px); padding:0 8px; font-size:12px; opacity:0; transition:opacity var(--dur-stagger) var(--ease-quint); }
  &:is(:hover,:focus-within) .coding-code-copy { opacity:1; }
  &:hover .coding-code-copy:not(:focus-visible) { transition:opacity var(--dur-hover) var(--ease-quint) 100ms; }
  @media (hover:none) { .coding-code-copy { opacity:1; } }
}
.coding-report-source,[data-coding-report-status] { font-size:12px; color:var(--muted); }
.coding-turn,[data-run] > .mw-tray { max-width:var(--coding-reading); margin:0 auto 24px; font-size:13px; }.coding-turn { line-height:1.7; overflow-wrap:anywhere; }
/* The person's own words sit as a bubble on the column's right edge; the Agent's reply reads as the page. */
.coding-turn[data-kind=user] { box-sizing:border-box; width:fit-content; max-width:min(64ch,85%); margin-left:auto; margin-right:max(0px,calc((100% - var(--coding-reading)) / 2)); padding:11px 16px; border-radius:19px 19px 5px 19px; background:var(--control-fill); }
.coding-turn:is([data-kind=user],[data-kind=assistant]) { font-size:15px; line-height:1.75; }
.coding-turn p { margin:0 0 .8em; }.coding-turn p:last-child { margin-bottom:0; }
.coding-turn[data-kind=user] > p { white-space:pre-wrap; }
.coding-turn ul,.coding-turn ol { margin:.2em 0 .9em; padding-left:1.4em; }.coding-turn li + li { margin-top:.25em; }.coding-turn li > ul,.coding-turn li > ol { margin:.25em 0; }
.coding-turn :not(pre) > code { padding:.12em .38em; border-radius:5px; background:color-mix(in srgb,var(--ink) 6%,transparent); font-size:.86em; }
.coding-turn-receipt { display:block; margin-top:8px; color:var(--muted); font-size:12px; }.coding-turn[data-kind=notice] { padding-left:12px; border-left:2px solid var(--line); color:var(--muted); }.coding-turn.is-sending,.coding-turn.is-dropped { opacity:.7; }
.coding-turn pre { position:relative; max-width:100%; margin:.4em 0 1em; overflow:auto; background:var(--rail); padding:12px 16px; border:1px solid var(--line); border-radius:10px; line-height:1.6; tab-size:var(--code-tab,4); }
.coding-turn pre code { font-size:12px; }.coding-turn table { display:block; overflow:auto; border-collapse:collapse; }.coding-turn td,.coding-turn th { padding:4px 8px; border:1px solid var(--line); font-weight:400; }
.coding-turn h1,.coding-turn h2,.coding-turn h3,.coding-turn h4 { margin:1.3em 0 .5em; font-weight:600; line-height:1.4; }.coding-turn > :first-child { margin-top:0; }.coding-turn h1 {font-size:17px}.coding-turn h2,.coding-turn h3,.coding-turn h4 {font-size:15px}
.coding-status { flex:none; min-height:18px; margin:0; padding:4px 16px; font-size:12px; color:var(--muted); }
.coding-status[data-error=true] { color:var(--tone-blocked,var(--ink)); }
/* A run's waiting question is the shared question card (A2); in the thread it keeps the reading width. */
[data-coding-question],.coding-cards { max-width:var(--coding-reading); margin:16px auto 24px; }.coding-cards { display:grid; gap:12px; }
.coding-composer { flex:none; display:flex; flex-direction:column; align-items:center; gap:8px; border:0; background:transparent; }
/* What sits over the bar's box keeps the box's own width (the turns alone read at 720): wider, its right end would run under the workbench's 帮助. */
.coding-composer > * { width:min(100%, var(--coding-reading)); }

/* A ring and a percentage under the composer; the panel opens above it. */
.coding-meter { position:relative; flex:none; }
.coding-meter-toggle { display:inline-flex; align-items:center; gap:4px; height:28px; min-height:28px; padding:0 8px; color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums; }
.coding-meter-ring { width:16px; height:16px; transform:rotate(-90deg); flex:none; }
.coding-meter-ring circle { fill:none; stroke-width:2.5; }
.coding-meter-ring circle:first-child { stroke:var(--line); }
.coding-meter-ring circle:last-child { stroke:var(--muted); stroke-linecap:round; stroke-dasharray:0 51; transition:stroke-dasharray 250ms var(--ease-quint); }
.coding-meter[data-tone=notice] .coding-meter-ring circle:last-child { stroke:var(--ink); }
.coding-meter[data-tone=attention] .coding-meter-toggle { color:var(--amber); }
.coding-meter[data-tone=attention] .coding-meter-ring circle:last-child { stroke:var(--amber); }
.coding-meter-panel { position:absolute; right:0; bottom:calc(100% + 8px); z-index:30; width:min(340px,calc(100vw - 32px)); max-height:min(70vh,520px); overflow:auto; display:grid; gap:16px; padding:16px; border:1px solid var(--line); border-radius:12px; background:var(--paper); box-shadow:var(--lift-1); font-size:13px; }
.coding-meter-panel section { display:grid; gap:8px; }
.coding-meter-panel h3 { margin:0; font-size:12px; font-weight:600; color:var(--muted); }
.coding-meter-panel p { margin:0; }
.coding-meter-figure { font-variant-numeric:tabular-nums; }
.coding-meter-note { font-size:12px; color:var(--muted); }
.coding-meter-bar { height:6px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--ink) 8%,transparent); overflow:hidden; }
.coding-meter-bar > span { display:block; height:100%; border-radius:inherit; background:var(--muted); }
.coding-meter-bar[data-tone=notice] > span { background:var(--ink); }
.coding-meter-bar[data-tone=attention] > span { background:var(--amber); }
.coding-meter-panel dl { display:grid; grid-template-columns:auto 1fr; gap:4px 12px; margin:0; font-variant-numeric:tabular-nums; }
.coding-meter-panel dt { color:var(--muted); }
.coding-meter-panel dd { margin:0; text-align:right; }
.coding-meter-panel .mw-btn { justify-self:start; }
.coding-meter-budget { display:flex; align-items:center; gap:8px; }
.coding-meter-budget .mw-input { width:7rem; }
@media (max-width:640px) { .coding-meter-panel { position:fixed; left:16px; right:16px; bottom:96px; width:auto; } }
.coding-model-note { margin-left:8px; color:var(--muted); overflow-wrap:anywhere; }

.coding-composer small { font-size:11px; color:var(--muted); overflow-wrap:anywhere; }
.coding-composer-footnote { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.coding-composer-footnote kbd { font-size:11px; flex:none; }
.coding-status { padding:4px 32px; min-height:0; }
.coding-status:empty { display:none; }
.coding-dialogue > .coding-status { width:min(100%, var(--coding-reading)); margin-inline:auto; padding-inline:0; }
.coding-tools { display:none; overflow-y:auto; overscroll-behavior:contain; min-width:0; min-height:0; border-left:1px solid var(--line); background:var(--paper); }
[data-coding-results=true] .coding-tools { display:block; }
.coding-tool-tabs { position:sticky; top:0; z-index:2; display:flex; align-items:center; gap:8px; min-height:56px; padding:12px 12px 12px 24px; border-bottom:1px solid var(--line); background:color-mix(in srgb,var(--paper) 94%,transparent); backdrop-filter:blur(8px); }
.coding-tools-title { flex:1 1 auto; margin:0; font-size:15px; font-weight:600; color:var(--ink); }
[data-companion-open=true] .coding-tools-title { visibility:hidden; }
.coding-tool-tabs .coding-results-close { flex:none; width:28px; height:28px; min-height:28px; padding:0; justify-content:center; order:9; }
/* The index under the panel's title: one chip per section on show. */
.coding-results-close svg { width:16px; height:16px; }
.coding-result { padding:12px 24px; font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
.coding-result h3 { margin:0 0 12px; font-size:13px; font-weight:500; color:var(--ink); }
.coding-result dt { margin-top:12px; }.coding-result dd { margin:4px 0; color:var(--ink); white-space:pre-wrap; }
.coding-command { border-radius:6px; }
.coding-command > summary { list-style:none; display:flex; align-items:center; gap:8px; min-height:30px; padding:4px 8px; margin:0 -8px; border-radius:6px; cursor:pointer; color:var(--ink); }
.coding-command > summary::-webkit-details-marker { display:none; }
.coding-command > summary:hover { background:var(--nav-hover); }
.coding-command > summary code { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:12px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-command-state { flex:none; font:11px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); color:var(--muted); }
.coding-command-state[data-tone=done] { color:var(--green); }.coding-command-state[data-tone=failed] { color:var(--red); }
.coding-command-round { flex:none; font-size:11px; color:var(--faint); }
.coding-command > div { padding:4px 0 12px; }
.coding-command > div p { margin:8px 0 4px; font-size:12px; color:var(--muted); }
.coding-command > div p.coding-command-recorded { margin-top:0; font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); overflow-wrap:anywhere; }
.coding-command pre { max-height:320px; margin:0; overflow:auto; white-space:pre-wrap; font-size:12px; background:var(--rail); padding:12px; border-radius:8px; }
/* Floats over the transcript's last lines, centred above the composer; its box nets to zero height in flow. */
.coding-dialogue .coding-jump { position:relative; z-index:3; align-self:center; flex:none; gap:8px; margin:-48px auto 12px; padding:0 12px; border:1px solid var(--line); border-radius:var(--r-control); background:var(--paper); color:var(--ink); font-size:12px; box-shadow: var(--lift-2); }
.coding-dialogue .coding-jump svg { width:14px; height:14px; }
@media (prefers-reduced-motion:no-preference) { .coding-dialogue .coding-jump:not([hidden]) { animation:craft-rise var(--dur-move) var(--ease-quint) both; } }
[data-companion-open=true] .coding-stage { grid-template-columns:minmax(0,1fr); }
[data-companion-open=true] .coding-stage > .coding-dialogue { display:none; }
/* Visibility flags avoid restyling the transcript as messages are appended. */
[data-companion-open=true] .coding-stage > [data-coding-tools],
.coding-stage > [data-coding-tools][data-coding-reading] { display:block; }
/* Changes open beside the conversation, so reading a diff never loses the thread that produced it. */
.coding-stage:has([data-coding-change-reader]:not([hidden])) { grid-template-columns:minmax(360px,.9fr) minmax(480px,1.1fr); }
.coding-stage > [data-coding-tools][data-coding-reading] > .coding-tool-tabs { display:none; }
@container molis-coding (max-width:1100px) {
  .coding-stage:has([data-coding-change-reader]:not([hidden])) { grid-template-columns:minmax(0,1fr); }
  .coding-stage > .coding-dialogue:has(~ [data-coding-reading]) { display:none; }
  [data-coding-results=true] .coding-stage { grid-template-columns:minmax(0,1fr); }
  [data-coding-results=true] .coding-dialogue { display:none; }
}
@container molis-coding (max-width:760px) {
  .coding-home { padding-block:16px calc(16px + var(--mw-bar-over,0px)); padding-inline:var(--mw-page-insets,16px); }
  .coding-home-back { display:inline-flex; }
  .mw-layout-primitives .coding-dialogue-head { padding:16px 16px 8px; }
  .mw-layout-primitives .coding-dialogue > .mw-frame__panel { padding:8px 16px 16px; }
  .mw-layout-primitives .coding-composer { padding:8px 16px 16px; }
  .coding-identity-copy p { max-width:38vw; }
  .coding-tools { border:0; }
  .coding-turns { flex:1 1 160px; min-height:80px; }
  .coding-dialogue { overflow-y:auto; }
  .coding-composer-footnote { display:none; }
  .coding-status, .coding-dialogue > .coding-status { padding-inline:16px; }
  /* The title keeps its line; the view switch and the header's buttons go under it rather than squeezing it to nothing. */
  .coding-dialogue-head { flex-wrap:wrap; row-gap:8px; }
  .coding-identity { flex:1 1 220px; }
  [data-coding-workbench] :is(.mw-btn,.mw-toggle,.coding-pull) { min-height:var(--compact-h); }
  [data-coding-workbench] :is(.mw-dir-row,.mw-select-picker__trigger) { min-height:44px; }
}
@media (prefers-reduced-motion:no-preference) {
  [data-coding-results=true] .coding-tools { animation:craft-rise var(--dur-move) var(--ease-quint) both; }
}

  .coding-method-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  [data-coding-method-list] { display:grid; gap:16px; }
  .coding-stage > [data-coding-tools][data-coding-reading] > :not([data-coding-change-reader]):not(.coding-tool-tabs) { display:none; }

/* How a round reads is the platform's (conversation-reading); here only where its parts sit in the column, and what Coding puts inside them. */
.coding-reading { box-sizing:border-box; width:min(100%,var(--coding-reading)); min-width:0; margin:0 auto 6px; }
.coding-reading[hidden] { display:none; }
.coding-kept { max-width:var(--coding-reading); margin:0 auto; }
.coding-looked { width:100%; }
/* What the round came to belongs to the answer right above it. */
.coding-reading--after { margin:-12px auto 24px; }
.coding-reading--after > :first-child { margin-top:0; }
.coding-reading--after > * + * { margin-top:8px; }
.coding-now { margin-bottom:24px; }
.coding-now-line { display:flex; align-items:center; gap:8px; min-width:0; margin:0; color:var(--muted); font-size:13px; line-height:20px; }
.coding-now-line[hidden] { display:none; }
.coding-now-line > [data-coding-now-words] { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-reading .coding-step-output { max-height:280px; overflow:auto; }
.coding-look { max-width:60ch; line-height:1.75; }
.coding-look p { margin:0 0 8px; }
.coding-look > .mw-did + .mw-look__low { margin-top:10px; }
.coding-look .mw-check-row { flex-direction:row-reverse; }
.coding-look:has(> .coding-deeper) { max-width:none; }
.coding-deeper__rows { display:grid; grid-template-columns:18px max-content minmax(0,1fr) auto; line-height:22px; }
.coding-deeper__row { grid-column:1 / -1; display:grid; grid-template-columns:subgrid; align-items:baseline; gap:0 14px; padding:5px 0; }
label.coding-deeper__row { cursor:pointer; }
.coding-deeper__row > :first-child { align-self:center; margin:0; }
.coding-deeper__row > span:nth-child(2) { color:var(--ink); }
.coding-deeper__row > :is(small, .coding-deeper__came) { color:var(--muted); font-size:13px; font-variant-numeric:tabular-nums; }
.coding-deeper__row[data-waits] { opacity:.5; }
.coding-deeper__act { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; margin-top:14px; color:var(--muted); }
.coding-deeper__act > span { flex:1 1 16em; min-width:0; }
.coding-deeper .mw-turn-end__foot { margin-top:10px; }
@container molis-coding (max-width:600px) {
  .coding-deeper__rows { grid-template-columns:18px minmax(0,1fr) auto; }
  .coding-deeper__row { min-height:44px; align-content:center; }
  .coding-deeper__row > small { grid-column:2 / -1; grid-row:2; }
  .coding-deeper__row > .coding-deeper__came { grid-column:3; grid-row:1; }
}
.coding-step-more > summary { width:fit-content; color:var(--muted); font-size:12px; }
.coding-prep-cards { display:grid; gap:8px; }
.coding-prep-cards > div { width:100%; margin:0; }
.coding-reading .mw-diff .mw-diff-rows { margin:0; padding:4px 0; border-radius:10px; font-size:12px; line-height:20px; }
.coding-round-commits { display:grid; gap:4px; margin:0; padding:0; list-style:none; }
.coding-round-commits > li { display:flex; align-items:baseline; gap:10px; min-width:0; }
.coding-round-commits code { flex:none; color:var(--muted); font-size:12px; }
.coding-round-commits span { min-width:0; overflow-wrap:anywhere; }
.coding-round-commits + p { margin:4px 0 0; color:var(--muted); font-size:12px; }
/* What came with the person's words, at the same edge as the words. */
.coding-given { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:6px; max-width:min(64ch,85%); margin:-16px max(0px,calc((100% - var(--coding-reading)) / 2)) 24px auto; padding:0; list-style:none; }
.coding-given > li { min-width:0; max-width:100%; }
.coding-given__item { display:inline-flex; align-items:center; gap:6px; box-sizing:border-box; max-width:100%; height:30px; padding:0 10px; border:1px solid var(--line); border-radius:9px; background:var(--paper); color:var(--ink-soft); font:inherit; font-size:12px; }
.coding-given__item > svg { flex:none; width:14px; height:14px; color:var(--muted); }
.coding-given__item > span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-given__use { flex:none; padding-left:6px; border-left:1px solid var(--line); color:var(--muted); font-size:12px; }
.coding-given__use[data-coding-use=unopened] { color:var(--ink-soft); font-weight:500; }
button.coding-given__item { cursor:pointer; }
button.coding-given__item:hover { background:var(--nav-hover); color:var(--ink); }
button.coding-given__item:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
.coding-saved-round { margin-bottom:32px; }
@media not ((hover:hover) and (pointer:fine)) { button.coding-given__item { height:44px; padding-inline:14px; } }
.coding-thinking-body { color:var(--muted); line-height:1.7; white-space:pre-wrap; overflow-wrap:anywhere; }
.coding-inline-review { max-width:var(--coding-reading); margin:0 auto 16px; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-inline-review .agent-review { padding:0; border:0; }
.coding-inline-review [data-agent-review-item]:not([data-agent-review-phase=pending]) { display:none; }
.coding-inline-review [data-agent-review-phase=pending] { border-radius:16px; border-color:color-mix(in srgb, var(--amber) 30%, var(--line)); box-shadow:var(--lift-1); }
.coding-inline-review .agent-review-actions .mw-btn--primary { min-width:96px; }
.coding-live-quiet { margin:6px 0 0 22px; color:var(--muted); font-size:12px; line-height:1.5; }
@media (prefers-reduced-motion: reduce) { .coding-inline-review { animation:none; } }

/* What there is to say before anything was begun: what it does without asking, and a few ways in. */
.coding-welcome { width:min(100%, var(--coding-reading)); margin:auto auto 0; padding:0 0 16px; text-align:left; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-home .coding-welcome { margin:0; }
.coding-home-back svg+svg,.coding-title>svg,.coding-welcome [data-coding-prompt] svg { display:none; }
.coding-home__column:has([data-coding-welcome]) { min-height:100%; grid-template-rows:auto 1fr; }
.coding-home__list:has(> [data-coding-welcome]) { display:flex; align-items:center; padding-block:16px clamp(20px,8vh,84px); }
.coding-start-heading { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; margin-bottom:8px; }
.coding-start-heading .coding-start-draft { min-width:0; }
.coding-start-heading .mw-btn { max-width:100%; white-space:normal; height:auto; color:var(--muted); }
.coding-welcome > [data-coding-workspace-open] { margin-top:14px; }
[data-coding-workbench]:not([data-coding-drafting]) .coding-welcome .coding-start-draft,
[data-coding-drafting] .coding-welcome .coding-start-empty { display:none; }
[data-coding-drafting] .coding-welcome h2 { font-size:18px; line-height:1.4; }
.coding-welcome :is(h2,p,button) { overflow-wrap:anywhere; }
.coding-welcome li { min-width:0; }
.coding-welcome li .mw-btn { max-width:100%; white-space:normal; height:auto; }
.coding-welcome h2 { margin:0; font-size:22px; line-height:30px; font-weight:var(--weight-title,600); color:var(--ink); }
.coding-welcome > p { max-width:100%; margin:0; color:var(--muted); font-size:14px; line-height:1.6; }
.coding-welcome ul { display:flex; flex-wrap:wrap; gap:8px; margin:16px 0 0; padding:0; list-style:none; }
.coding-dialogue > .coding-turns[data-coding-welcoming] { display:flex; flex-direction:column; }
.coding-turns[data-coding-welcoming] ~ .coding-composer { margin-bottom:clamp(24px, 18vh, 180px); }
.coding-turns[data-coding-welcoming] ~ :is(.coding-status:empty,.coding-jump) { display:none; }
@container molis-coding (max-width:640px) {
  /* Leave the fixed help key its 44px hit area and bottom inset, also when the resume prompt is present. */
  .coding-turns[data-coding-welcoming] ~ .coding-composer { margin-bottom:46px; }
  .coding-now-line { align-items:flex-start; }
  .coding-now-line > .mw-state-ring { margin-top:3px; flex:none; }
  .coding-now-line > [data-coding-now-words] { flex:1 1 0; white-space:normal; overflow-wrap:anywhere; }
}


/* The side block already names the conversation. Keep the list and rename actions in reach. */
[data-page-side] {
  .coding-dialogue { padding:0; }
  .coding-now-line { align-items:flex-start; }
  .coding-now-line > .mw-state-ring { margin-top:3px; flex:none; }
  .coding-now-line > [data-coding-now-words] { flex:1 1 0; white-space:normal; overflow-wrap:anywhere; }
  [data-coding-workbench] :is(.mw-btn,.mw-toggle,.coding-pull) { min-height:var(--compact-h); }
  .mw-layout-primitives .coding-dialogue-head { gap:4px; padding:6px 12px; }
  .coding-identity { flex:1 1 108px; gap:3px; }
  .coding-input .mw-composer__foot .mw-btn--icon-only { width:var(--compact-h); min-width:var(--compact-h); height:var(--compact-h); }
  .coding-identity-copy { flex-wrap:nowrap; align-items:center; gap:6px; }
  .coding-head-actions { gap:2px; }
  .coding-title,.coding-home-back,.coding-head-actions .mw-btn { display:inline-flex; align-items:center; justify-content:center; width:var(--compact-h); min-width:var(--compact-h); height:var(--compact-h); padding:0; color:var(--muted); border:0; box-shadow:none; cursor:pointer; }
  .coding-head-actions .coding-results-toggle { width:auto; gap:4px; padding:0 6px; }
  .coding-head-actions .coding-results-toggle:has(.coding-results-count[hidden]) { width:var(--compact-h); padding:0; }
  .coding-home-back svg:first-child,.coding-title>span { display:none; }
  .coding-home-back svg+svg,.coding-title>svg,.coding-welcome button svg { display:block; flex:none; width:14px; height:14px; }
  .coding-input .mw-composer__start:has([data-composer-control=look-only]:only-child) {
    .mw-composer__more { display:none; }
    .mw-composer__controls { display:contents; }
    [data-composer-control] { padding-inline:6px; min-width:0; overflow:hidden; border-color:transparent; box-shadow:none; }
  }
  .coding-title-field { width:100%; }
  .coding-identity:has(.coding-title-field) { flex-basis:100%; }
  .coding-workspace-chip { order:-1; }
  .coding-turns[data-coding-welcoming] {
    order:1;
    ~ .coding-composer { margin-bottom:0; }
    ~ .coding-composer .mw-composer__input:not(#mw-composer) { min-height:72px; font-size:14px; }
    .coding-prep-line { min-height:var(--compact-h); }
    .coding-prep:not([data-attention=true]) .coding-prep-line { padding:0; background:none; }
    .coding-welcome { order:1; margin:8px 0; }
    .coding-start-heading h2 { display:none; }
    .coding-start-heading:has(.coding-start-draft:empty) { display:none; }
    .coding-welcome>p { font-size:12px; }
    .coding-welcome ul { flex-direction:column; gap:8px; margin-top:12px; }
    .mw-btn[data-coding-prompt] { width:100%; justify-content:flex-start; min-height:var(--compact-h); height:auto; padding:4px 0; gap:8px; border:0; box-shadow:none; font-size:13px; font-weight:var(--weight-body); text-align:start; white-space:normal; }
    .coding-welcome [data-coding-prompt] svg:last-child { margin-left:auto; color:var(--muted); }
  }
}
.coding-title { max-width:100%; padding:2px 6px; overflow:hidden; border:0; border-radius:var(--r-control,8px); background:none; color:inherit; font:inherit; text-align:start; text-overflow:ellipsis; white-space:nowrap; cursor:text; }
.coding-title:hover { background:var(--nav-hover); }
.coding-title:focus-visible { outline:var(--focus-stroke); outline-offset:var(--focus-stroke-inset); }
.coding-title-field { width:min(100%,36ch); height:28px; min-height:28px; font:inherit; }
.coding-workspace-chip .mw-btn { min-width:0; overflow:hidden; font-size:12px; text-overflow:ellipsis; }
.coding-workspace-chip { display:inline-flex; align-items:center; gap:6px; max-width:100%; color:var(--muted); font-size:12px; }
.coding-pull { display:inline-flex; align-items:center; gap:8px; flex-wrap:wrap; max-width:100%; min-height:24px; margin:0; padding:0 8px; vertical-align:middle; text-align:start; border:0; border-radius:8px; background:none; color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.coding-pull[hidden] { display:none; }
.coding-pull:hover { background:var(--nav-hover); color:var(--ink-soft); }
.coding-pull:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; }
.coding-pull strong { font-weight:var(--weight-control,500); color:var(--ink-soft); }
.coding-pull i { flex:none; width:3px; height:3px; border-radius:50%; background:var(--faint); }
.coding-pull > svg { flex:none; }
.coding-pull > svg:last-child { width:12px; height:12px; }
.coding-workspace-chip svg { width:12px; height:12px; flex:none; opacity:.75; }
.coding-workspace-chip span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-workspace-chip > [data-coding-workspace-label] { display:inline-flex; align-items:center; gap:6px; min-width:0; }
.coding-head-actions { display:flex; align-items:center; gap:8px; flex:none; }

/* Results: its glyph and how many there are; its name is read out and shown on hover. */
.coding-head-actions .coding-results-toggle { height:var(--compact-h); min-height:var(--compact-h); padding:0 8px; gap:6px; font-size:12px; color:var(--ink-soft); }
.coding-head-actions .coding-results-toggle svg { width:16px; height:16px; flex:none; }

/* Change reader: a compact index of writes, folded hunks, and comments docked below. */
.coding-change { display:flex; flex-direction:column; min-height:100%; font-size:13px; color:var(--ink); }
.coding-change-head { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:16px 12px 12px 24px; border-bottom:1px solid var(--line); background:color-mix(in srgb,var(--paper) 94%,transparent); backdrop-filter:blur(8px); }
.coding-change-heading { min-width:0; }
.coding-change-heading h3 { margin:0; font-size:15px; font-weight:600; }
.coding-change-heading p { margin:4px 0 0; font-size:12px; color:var(--muted); }
.coding-change-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; flex:none; max-inline-size:100%; }
.coding-change-actions .mw-btn { height:28px; min-height:28px; padding-inline:12px; font-size:12px; }
.coding-change-actions .coding-change-close { width:28px; padding:0; justify-content:center; }
.coding-change-close svg { width:16px; height:16px; }
.coding-change-fixed { display:inline-flex; align-items:center; gap:4px; height:24px; padding:0 8px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--green) 12%,transparent); color:var(--green); font-size:12px; white-space:nowrap; }
.coding-change-fixed[hidden] { display:none; }
.coding-change-fixed svg { width:12px; height:12px; }
.coding-change-status { margin:12px 24px 0; font-size:12px; color:var(--muted); }
.coding-change-status:empty { display:none; }
.coding-change-files { display:grid; grid-template-columns:minmax(0,1fr); gap:2px; margin:8px 12px 0; padding:4px; max-height:24vh; overflow-y:auto; border-bottom:1px solid var(--line); }
.coding-change-files:empty { display:none; }
.coding-change-file { display:grid; grid-template-columns:minmax(0,1fr); gap:1px; }
.coding-change-write,.coding-change-file-head { box-sizing:border-box; display:flex; align-items:center; gap:8px; width:100%; min-height:32px; padding:4px 8px; border:0; border-radius:6px; background:transparent; color:var(--ink); font:inherit; font-size:13px; text-align:left; }
.coding-change-write { cursor:pointer; transition:background-color 130ms var(--ease-quint),color 130ms var(--ease-quint); }
.coding-change-write:hover { background:var(--nav-hover); }
.coding-change-write[aria-pressed=true] { background:var(--nav-active); }
.coding-change-write:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; }
.coding-change-write:not(.is-file) { padding-left:32px; color:var(--muted); font-size:12px; }
.coding-change-write:not(.is-file)[aria-pressed=true] { color:var(--ink); }
.coding-change-write.is-net { color:var(--ink); }
.coding-change-write.is-net .coding-change-step[data-net-range]::after { content:" · " attr(data-net-range); color:var(--faint); font-size:11px; }
.coding-change-icon { display:inline-flex; color:var(--muted); }
.coding-change-icon svg { width:14px; height:14px; }
.coding-change-path { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:12px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-change-dir { color:var(--muted); }
.coding-change-path b { font-weight:500; }
.coding-change-step { flex:1 1 auto; }
.coding-change-kind { flex:none; font-size:11px; color:var(--muted); }
.coding-change-counts { flex:none; display:inline-flex; gap:8px; font:11.5px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); font-variant-numeric:tabular-nums; }
.coding-change-counts ins { color:var(--green); text-decoration:none; }
.coding-change-counts del { color:var(--red); text-decoration:none; }
.coding-change-state { flex:none; display:inline-flex; align-items:center; gap:4px; min-width:5.5em; font-size:11px; color:var(--muted); }
.coding-change-state[data-tone=done] { color:var(--green); }
.coding-change-state[data-tone=failed] { color:var(--red); }
.coding-change-state[data-tone=attention] { color:var(--amber); }
.coding-change-body { padding:12px 12px 8px; flex:1; }
.coding-tools[data-coding-reading] { margin-bottom:var(--mw-bar-over,0px); scroll-padding-block:88px 136px; }
.coding-verdict:not([hidden]) { position:sticky; bottom:0; z-index:1; display:grid; gap:6px; padding:12px 20px; background:var(--paper); border-top:1px solid var(--line); }
.coding-verdict p { margin:0; font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
.coding-verdict-evidence { min-width:0; overflow-wrap:anywhere; font-size:12px; line-height:1.55; color:var(--muted); max-height:18vh; overflow-y:auto; }
.coding-verdict-evidence ul { list-style:none; padding:0; margin:0; }
.coding-verdict-evidence summary { cursor:pointer; }
.coding-verdict-evidence :is(code,pre) { white-space:pre-wrap; overflow-wrap:anywhere; }
.coding-verdict-evidence pre { margin:6px 0; padding:8px 10px; border-radius:var(--r-row); background:var(--nav-hover); }
.coding-verdict-actions { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:6px; }
.coding-verdict-actions [data-coding-env-action] { margin-right:auto; }
.coding-verdict-actions .mw-btn { height:auto; white-space:normal; overflow-wrap:anywhere; }
.coding-change-note { margin:0 24px 16px; font-size:12px; line-height:1.5; color:var(--faint); }
.coding-change-body:empty { display:none; }
[data-coding-change-reader] .mw-diff .mw-diff-notices { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 8px; }
[data-coding-change-reader] .mw-diff .mw-diff-notices li { padding:4px 8px; border-radius:var(--r-tag); background:var(--nav-hover); font-size:12px; line-height:1.6; }
[data-coding-change-reader] .mw-diff .mw-diff-rows { --diff-bg:var(--paper); margin:0; padding:4px 0; border-radius:10px; font-size:12px; line-height:20px; }
[data-coding-change-reader] .mw-diff .mw-diff-before,[data-coding-change-reader] .mw-diff .mw-diff-after { color:var(--faint); }
[data-coding-change-reader] .mw-diff [data-kind=insert] .mw-diff-sign { color:var(--green); }
[data-coding-change-reader] .mw-diff [data-kind=delete] .mw-diff-sign { color:var(--red); }
[data-coding-change-reader] [data-line] { all:unset; box-sizing:border-box; display:block; width:100%; padding-right:4px; border-radius:4px; text-align:right; cursor:pointer; }
[data-coding-change-reader] [data-line]:hover { background:color-mix(in srgb,var(--blue) 14%,transparent); color:var(--accent-strong); }
[data-coding-change-reader] [data-line]:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; color:var(--accent-strong); }
.coding-change-body { container-type:inline-size; }
.coding-change-body .mw-diff .mw-diff-rows > .coding-line-note { display:block; padding:6px 12px 10px; background:var(--diff-bg); }
.coding-line-note-box { position:sticky; left:12px; display:grid; grid-template-columns:minmax(0,1fr) auto auto; align-items:end; gap:6px; width:calc(100cqi - 50px); max-width:640px; padding:8px; border-radius:var(--r-card); background:var(--paper); box-shadow:var(--lift-2); font-family:var(--font); animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-line-note-box textarea { min-height:32px; max-height:160px; }
.coding-line-note-status { grid-column:1 / -1; margin:0; font-size:12px; line-height:1.5; color:var(--muted); }
.coding-line-note-status:empty { display:none; }
@container molis-coding (max-width:760px) {
  .coding-change-head { padding:10px 8px 10px 16px; gap:6px; }
  .coding-verdict:not([hidden]) { padding:8px 12px; }
  .coding-verdict-evidence { max-height:12vh; }
  .coding-change-actions .mw-btn,.coding-change-write { min-height:var(--compact-h); }
  .coding-change-actions .coding-change-close { width:var(--compact-h); }
  [data-coding-change-reader] [data-line] { min-height:32px; line-height:32px; }
  .coding-line-note-box .mw-btn { min-height:var(--compact-h); min-width:var(--compact-h); }
}
@container molis-coding (max-width:560px) {
  /* Keep the exit with the title. Give comparison and export a full row of their own. */
  .coding-change-actions { display:contents; }
  .coding-change-heading { flex:1 1 calc(100% - var(--compact-h) - 6px); order:-1; }
  .coding-change-actions .coding-change-close { flex:0 0 var(--compact-h); order:-1; }
  .coding-change-actions .mw-btn:not(.coding-change-close) { padding-inline:8px; }
  .coding-tools[data-coding-reading] { scroll-padding-block:126px 170px; }
  .coding-change-files { max-height:17vh; margin-inline:8px; }
  .coding-verdict-actions .mw-btn { font-size:12px; }
  .coding-verdict-actions .mw-btn:not(.mw-btn--link) { padding-inline:8px; }
}
@media (max-height:520px) {
  .coding-change-head, .coding-verdict:not([hidden]) { position:static; }
}
@media (prefers-reduced-motion:no-preference) {
  [data-coding-change-reader]:not([hidden]) { animation:craft-rise var(--dur-move) var(--ease-quint) both; }
}

/* Results panel: facts of the latest round, each round's outcomes, receipts, then checkpoints. */
.coding-tools > .coding-result { padding:16px 24px; border-bottom:1px solid var(--line); }
.coding-tools > .coding-result[hidden] { display:none; }
.coding-facts-head { display:flex; align-items:center; gap:8px; margin-bottom:12px; }
.coding-result .coding-facts-head h3 { margin:0; flex:1 1 auto; }
.coding-facts-phase { display:inline-flex; align-items:center; gap:4px; font-size:12px; color:var(--muted); }
.coding-facts-phase[data-tone=done] { color:var(--green); }.coding-facts-phase[data-tone=failed] { color:var(--red); }.coding-facts-phase[data-tone=live] { color:var(--accent-strong); }
.coding-facts-round { font-size:11px; color:var(--faint); }
.coding-facts dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:8px 16px; margin:0; font-size:13px; }
.coding-result.coding-facts dt { margin:0; color:var(--muted); }
[data-coding-subagents] .coding-sub-usage { white-space:pre-line; }
.coding-recovery-input { white-space:pre-wrap; }
.coding-result.coding-facts dd { margin:0; color:var(--ink); overflow-wrap:anywhere; }
.coding-facts dd.is-path { font:12px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-facts-unused { margin:12px 0 0; font-size:12px; color:var(--faint); }
.coding-outcomes [data-coding-outcome-list] { display:grid; gap:4px; }
.coding-outcome { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; min-height:34px; padding:4px 4px 4px 8px; margin:0 -8px; border-radius:6px; }
.coding-outcome:hover { background:var(--nav-hover); }
.coding-outcome-name { padding:0; border:0; border-radius:4px; background:none; color:var(--ink); font:inherit; font-size:13px; cursor:pointer; }
.coding-outcome-name:hover { text-decoration:underline; text-decoration-color:var(--line-strong); text-underline-offset:3px; }
.coding-outcome-name:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
.coding-outcome-given { flex:1 0 100%; min-width:0; overflow:hidden; color:var(--muted); font-size:12px; line-height:18px; text-overflow:ellipsis; white-space:nowrap; }
.coding-outcome-phase { flex:1 1 auto; display:inline-flex; align-items:center; gap:4px; font-size:12px; color:var(--muted); }
.coding-outcome-phase[data-tone=done] { color:var(--green); }.coding-outcome-phase[data-tone=failed] { color:var(--red); }
.coding-outcome .mw-btn { padding:0 8px; gap:4px; font-size:12px; color:var(--muted); }
.coding-outcome .mw-btn:hover { color:var(--ink); }
.coding-outcome .mw-btn svg { width:14px; height:14px; }
.coding-checkpoints > summary { cursor:pointer; color:var(--ink); font-size:13px; font-weight:500; }
.coding-checkpoints > p { margin:8px 0; }
@container molis-coding (max-width:760px) {
  .coding-tool-tabs .coding-results-close { width:var(--compact-h); height:var(--compact-h); }
  .coding-outcome-name,.coding-command > summary { min-height:var(--compact-h); }
}

/* Streaming caret: sits after the last line the model has written so far. */
.coding-turn.is-writing > :last-child::after,.coding-turn.is-writing:not(:has(> *))::after { content:""; display:inline-block; width:.45em; height:1.05em; margin-left:4px; vertical-align:-.15em; border-radius:1px; background:var(--ink); opacity:.55; }
@media (prefers-reduced-motion:no-preference) { .coding-turn.is-writing > :last-child::after,.coding-turn.is-writing:not(:has(> *))::after,.coding-turn.is-writing > :is(ul,ol):last-child > li:last-child::after { animation: none; } }
@keyframes coding-caret { to { visibility:hidden; } }
.coding-turn.is-writing > :is(ul,ol):last-child > li:last-child::after { content:""; display:inline-block; width:.45em; height:1.05em; margin-left:4px; vertical-align:-.15em; border-radius:1px; background:var(--ink); opacity:.55; }
.coding-turn.is-writing > :is(ul,ol,pre,table):last-child::after { content:none; }

/* Words an AI handed over read as a note at the start of the round, on the reading's own side. */
.coding-turn[data-kind=user][data-handed] { width:auto; max-width:var(--coding-reading); margin-inline:auto; padding:0 0 0 12px; border-left:2px solid var(--line); border-radius:0; background:none; color:var(--muted); }
/* A Host-composed continuation reads as a quiet marker in the conversation, not a wall of text from the person. */
.coding-turn.is-continuation[data-kind=user] { width:auto; max-width:var(--coding-reading); margin-inline:auto; padding:0; border-radius:0; background:none; }
.coding-turn.is-continuation details > summary { list-style:none; display:flex; align-items:center; gap:8px; width:fit-content; max-width:100%; padding:4px 12px; border:1px dashed var(--line); border-radius:var(--r-row); color:var(--muted); font-size:13px; cursor:pointer; }
.coding-turn.is-continuation details > summary::-webkit-details-marker { display:none; }
.coding-turn.is-continuation details > summary:hover { color:var(--ink); background:var(--nav-hover); }
.coding-turn.is-continuation summary svg { width:12px; height:12px; flex:none; }
.coding-continuation-facts { margin:8px 0 0; padding:12px 16px; border-left:2px solid var(--line); color:var(--muted); font-size:13px; line-height:1.7; }

/* The plan (plan-view.ts), beside the conversation or in a tab of it: one line a step, and what is the person's right under the step it decides. */
.coding-plan-side { box-sizing:border-box; height:100%; overflow:auto; overscroll-behavior:contain; padding:16px 26px 0; scroll-padding-block:16px 90px; }
.coding-record-plan { padding-block-end:0; }
.coding-plan-page { container:coding-plan / inline-size; display:flex; flex-direction:column; min-height:100%; overflow-wrap:anywhere; }
.coding-plan-page > header { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:0 16px; align-items:start; }
.coding-plan-page h2 { margin:0; font-size:22px; line-height:1.35; font-weight:var(--weight-title); text-wrap:balance; }
/* The keyboard comes to the heading only when what it was on is gone. */
.coding-plan-page > header > h2[tabindex]:focus-visible { outline:none; }
.coding-plan-docs { display:flex; gap:4px; }
.coding-plan-docs:empty { display:none; }
.coding-plan-summary { grid-column:1/-1; max-width:56ch; margin:8px 0 0; color:var(--muted); font-size:15px; line-height:1.7; }
.coding-plan-standing { grid-column:1/-1; margin:14px 0 0; font-size:14px; line-height:1.7; }
.coding-plan-steps { display:grid; gap:2px; margin:20px 0 0; padding:0; list-style:none; }
.coding-plan-step { scroll-margin:80px; }
.coding-plan-row { display:grid; grid-template-columns:20px 24px minmax(0,1fr) auto; align-items:start; }
.coding-plan-box, .coding-plan-number { display:grid; place-items:center; min-height:38px; }
.coding-plan-number { color:var(--muted); font-size:13px; font-variant-numeric:tabular-nums; }
.coding-plan-title { display:block; width:100%; min-width:0; padding:7px 0 7px 4px; border:0; background:none; color:inherit; font:inherit; text-align:left; cursor:pointer; }
.coding-plan-title b { display:block; font-size:15px; line-height:24px; font-weight:var(--weight-control); text-decoration:underline transparent; text-underline-offset:4px; transition:text-decoration-color var(--dur-hover); }
.coding-plan-title:is(:hover,[aria-expanded=true]) b { text-decoration-color:var(--line); }
.coding-plan-title small { display:block; color:var(--muted); font-size:13px; line-height:20px; }
.coding-plan-title:focus-visible, .coding-plan-quiet:focus-visible { outline:var(--focus-stroke); outline-offset:2px; border-radius:6px; }
.coding-plan-step[data-off] .coding-plan-title b { color:var(--muted); font-weight:400; text-decoration:line-through var(--line); }
.coding-plan-tag { padding-inline-start:16px; color:var(--muted); font-size:13px; line-height:38px; white-space:nowrap; }
.coding-plan-tag[data-new] { color:var(--accent-strong); }
.coding-plan-name { margin:3px 0; }
.coding-plan-under { padding-inline-start:48px; }
/* Opened: what each part is on the left, and the part itself. */
.coding-plan-inside { display:grid; grid-template-columns:64px minmax(0,1fr); gap:12px 16px; margin:4px 0 18px; font-size:14px; line-height:24px; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-plan-inside > dt { color:var(--muted); font-size:13px; }
.coding-plan-inside > dd { min-width:0; margin:0; }
.coding-plan-inside s { display:block; color:var(--muted); text-decoration-color:var(--line); }
.coding-plan-line { display:block; box-sizing:border-box; width:100%; min-height:24px; padding:0; border:0; border-radius:4px; background:none; color:inherit; font:inherit; resize:none; }
.coding-plan-line:hover { box-shadow:0 1px 0 var(--line); }
.coding-plan-line:focus { outline:none; box-shadow:0 1.5px 0 var(--ink); }
.coding-plan-note { width:100%; min-height:38px; resize:none; }
.coding-plan-code + .coding-plan-code { margin-top:10px; }
.coding-plan-code p, .coding-plan-low { margin:0; color:var(--muted); font-size:13px; }
.coding-plan-code pre { max-height:22rem; margin:4px 0 0; padding:10px 0; overflow:auto; border-radius:10px; background:var(--surface-soft); font:12.5px/1.65 var(--font-mono); }
.coding-plan-code pre:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
.coding-plan-code code { display:grid; width:max-content; min-width:100%; font:inherit; }
.coding-plan-code code > span { padding:0 14px; white-space:pre; }
.coding-plan-code code i { display:inline-block; width:2ch; color:var(--muted); font-style:normal; user-select:none; }
.coding-plan-code [data-kind=insert] { background:color-mix(in srgb,var(--green) 9%,transparent); }
.coding-plan-code [data-kind=delete] { background:color-mix(in srgb,var(--red) 9%,transparent); }
.coding-plan-quiets { display:flex; flex-wrap:wrap; align-items:center; gap:4px 18px; margin-top:6px; color:var(--muted); font-size:13px; }
.coding-plan-quiet { display:inline-flex; align-items:center; gap:8px; min-height:28px; padding:0; border:0; background:none; color:var(--muted); font:inherit; font-size:13px; cursor:pointer; }
.coding-plan-quiets .coding-plan-quiet { text-decoration:underline var(--line); text-underline-offset:4px; }
.coding-plan-quiet:hover:enabled { color:var(--ink); }
.coding-plan-quiet:disabled { opacity:.45; cursor:default; }
.coding-plan-quiet svg { width:13px; height:13px; }
/* What is the person's to settle is the one thing on the page with a ground of its own. */
.coding-plan-ask { margin:4px 0 14px; padding:14px 16px; border-radius:14px; background:var(--surface-soft); }
.coding-plan-ask h4 { margin:0; font-size:15px; line-height:24px; font-weight:var(--weight-title); }
.coding-plan-ask > p { margin:2px 0 0; color:var(--muted); font-size:13px; line-height:20px; }
.coding-plan-ask > .coding-plan-note { margin-top:6px; background:var(--paper); }
.coding-plan-options { display:grid; grid-template-columns:16px fit-content(42%) minmax(0,1fr); column-gap:12px; margin-top:4px; }
.coding-plan-options label { grid-column:1/-1; display:grid; grid-template-columns:subgrid; align-items:start; min-height:34px; box-sizing:border-box; padding:5px 0; font-size:14px; line-height:24px; cursor:pointer; }
.coding-plan-options b { font-weight:var(--weight-control); }
.coding-plan-options label > b:last-child { grid-column:2/-1; }
.coding-plan-options em { margin-inline-start:8px; color:var(--muted); font-size:12.5px; font-style:normal; font-weight:400; }
.coding-plan-options small { padding-inline-start:8px; color:var(--muted); font-size:13px; }
.coding-plan-acts { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
.coding-plan-said { max-width:60ch; margin:2px 0 8px; font-size:14px; line-height:22px; }
.coding-plan-said > span { margin-inline-end:8px; color:var(--muted); font-size:13px; }
.coding-plan-reply { margin-bottom:12px; }
.coding-plan-add { margin:6px 0 0 48px; }
.coding-plan-add .coding-plan-quiet { min-height:32px; }
/* The one thing to press stays in reach however long the plan is. */
.coding-plan-foot { position:sticky; z-index:2; bottom:0; display:flex; flex-wrap:wrap; align-items:center; gap:10px 12px; margin-top:auto; padding:16px 0; background:var(--paper); }
.coding-plan-foot::before { content:""; position:absolute; inset:auto 0 100%; height:16px; background:linear-gradient(transparent,var(--paper)); pointer-events:none; }
.coding-plan-foot p { margin:0; color:var(--muted); font-size:13px; line-height:20px; }
.coding-plan-way { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; max-width:var(--coding-reading); margin:0 auto 16px; color:var(--muted); font-size:13px; }
.coding-plan-way p { margin:0; }
.coding-plan-way ~ .coding-fork-line { margin-top:-8px; }
@container coding-plan (max-width:540px) {
  .coding-plan-options { grid-template-columns:16px minmax(0,1fr); }
  .coding-plan-options small { grid-column:2; padding:0; line-height:20px; }
  .coding-plan-inside { grid-template-columns:minmax(0,1fr); gap:2px; }
  .coding-plan-inside > dd { margin-bottom:10px; }
  .coding-plan-under { padding-inline-start:0; }
  .coding-plan-add { margin-inline-start:0; }
}
/* Beside the conversation it is a narrow page of a wide window: room for a finger goes by the finger, not by the width. */
@media (pointer:coarse) {
  .coding-plan-box, .coding-plan-number { min-height:44px; }
  .coding-plan-title { padding-block:10px; }
  .coding-plan-tag { line-height:44px; }
  .coding-plan-quiet, .coding-plan-options label, .coding-plan-foot .mw-btn { min-height:44px; }
}
@media (hover:none) { .coding-plan-title b { text-decoration-color:var(--line); } }
@media (prefers-reduced-motion:reduce) { .coding-plan-inside { animation:none; } }

/* Integration: each child file as a folded diff; a conflict opens a three-way merge a person finishes. */
/* Reading diffs and finishing a merge needs room: the integration dialog is wide, and nothing in it widens it further. */
dialog.mw-dialog--form[data-coding-integration-dialog] { width:min(1040px,calc(100vw - 48px)); max-height:min(calc(100dvh - 48px),960px); }
dialog.mw-dialog--form[data-coding-integration-dialog] > .mw-form { max-height:min(calc(100dvh - 48px),960px); }
@media (max-width:760px), (pointer:coarse) {
  dialog.mw-dialog--form[data-coding-integration-dialog] { width:calc(100vw - 24px); max-height:calc(100dvh - 32px); }
  dialog.mw-dialog--form[data-coding-integration-dialog] > .mw-form { max-height:calc(100dvh - 32px); }
}
dialog[data-coding-integration-dialog] .mw-form__body { grid-template-columns:minmax(0,1fr); }
/* Long repository paths and translated controls must fit the worktree dialog at phone widths. */
dialog[data-coding-worktrees-dialog] :is(.mw-dialog__shell,.mw-form__body) { min-width:0; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
dialog[data-coding-worktrees-dialog] .mw-form__body > * { min-width:0; }
dialog[data-coding-worktrees-dialog] .mw-form__footer { flex-wrap:wrap; }
[data-coding-integration-files] > .coding-material > * { min-width:0; max-width:100%; }
.coding-integration-diff { margin-top:8px; }
.coding-integration-diff > summary { cursor:pointer; font-size:12px; color:var(--muted); }
.coding-integration-diff .mw-diff .mw-diff-rows { margin:8px 0 0; max-height:360px; font-size:12px; line-height:20px; }
.coding-merge { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; margin-top:8px; padding:12px; border:1px solid color-mix(in srgb,var(--amber) 40%,var(--line)); border-radius:10px; background:color-mix(in srgb,var(--amber) 5%,var(--paper)); }
.coding-merge > p { margin:0; font-size:12px; color:var(--muted); }
.coding-merge-editor { box-sizing:border-box; width:100%; max-width:100%; min-height:12rem; font:12px/1.6 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); white-space:pre; overflow:auto; resize:vertical; }
.coding-merge p[data-tone=attention] { color:var(--amber); }
.coding-merge p[data-tone=done] { color:var(--green); }
.coding-merge > .mw-btn { width:fit-content; }
.coding-merge-picks { display:grid; gap:4px; }
.coding-merge-pick { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; min-width:0; }
.coding-merge-pick > span { flex:1 1 180px; min-width:0; font-size:12px; color:var(--ink); }
.coding-merge-pick > .mw-btn { min-height:28px; padding:0 12px; font-size:12px; }
@container molis-coding (max-width:760px) { .coding-merge-pick > span { flex-basis:100%; } }

/* The rules menu (batch12-design §3.7): two file groups, the second saying why nothing was read when nothing was. */
dialog.mw-dialog--form.coding-rules { width:min(560px,calc(100vw - 32px)); }
.coding-rules__body { display:grid; gap:12px; min-width:0; }
/* The model's rows are the SDK's settings section; in a settings page it stands 32px under the one before, here it is the first thing under the title. */
.coding-rules .mw-settings-section { margin-top:0; }
/* The as-of caption is a sentence: on a narrow screen it wraps instead of being cut. */
.coding-rules__group .mw-file-group__text small { white-space:normal; overflow:visible; text-overflow:clip; }
.coding-rules__body .mw-file-row__name { font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-rules__foot > p { margin:0; font-size:12px; line-height:1.5; color:var(--muted); }
.coding-rules__error, .coding-rules__note { margin:0; font-size:12px; line-height:1.5; color:var(--red,var(--danger)); }
.coding-rules__note { color:var(--muted); }
.coding-env-checklist, .coding-round-materials, .coding-material-recovery { box-sizing:border-box; min-width:0; width:min(100%,var(--coding-reading)); margin:0 auto 10px; overflow-wrap:anywhere; }

/* The platform's one-line card about the page or the computer, where the round stands. */
.coding-surface-place { box-sizing:border-box; width:min(100%,var(--coding-reading)); margin:0 auto 16px; }
.coding-surface-place[hidden] { display:none; }

/* The pictures a round took of pages, under its reply. What follows a reply moves up to it by a margin below zero: the room under each keeps it off them. */
[data-taken-views] { margin-bottom:24px; }
[data-taken-pictures] { box-sizing:border-box; width:min(100%,var(--coding-reading)); margin:0 auto 24px; }


/* 6.2, 6.3 What a round was prepared with: one line above the answer, the cards inside it. Amber only when it asks for something. */
.coding-prep { box-sizing:border-box; width:min(100%,var(--coding-reading)); min-width:0; margin:0 auto 12px; }
.coding-prep-line { list-style:none; display:flex; align-items:center; gap:8px; min-height:32px; padding:0 12px; border-radius:8px; background:var(--surface-soft,var(--rail)); color:var(--muted); font-size:12px; cursor:pointer; }
.coding-prep-line::-webkit-details-marker { display:none; }
.coding-prep-line:hover { color:var(--ink); }
/* Both folds are the shared disclosure (it opens to its natural height); their summaries carry a state ring, so they bring the same 12px chevron themselves. */
.coding-prep > summary > svg:last-child, .coding-run-details > summary > svg:last-child { flex:none; width:12px; height:12px; margin-left:auto; opacity:.72; transition:transform var(--dur-move) var(--ease-quint); }
.coding-prep:not([open]) > summary > svg:last-child, .coding-run-details:not([open]) > summary > svg:last-child { transform:rotate(-90deg); }
.coding-prep[open] > .coding-prep-line { margin-bottom:8px; }
.coding-prep-mark { --ring-size:13px; flex:none; display:inline-flex; align-items:center; }
.coding-prep-text { min-width:0; overflow-wrap:anywhere; }
.coding-prep[data-attention=true] > .coding-prep-line { background:color-mix(in srgb,var(--amber) 12%,transparent); color:var(--ink); }
.coding-prep > :not(summary) { width:100%; margin:0 0 8px; }
@media (prefers-reduced-motion:reduce) { .coding-prep > summary > svg:last-child,.coding-run-details > summary > svg:last-child { transition:none; } }


.coding-identity-copy h2 { font-size:17px; font-weight:600; line-height:24px; color:var(--ink); }
.coding-results-count { display:inline-flex; align-items:center; justify-content:center; min-width:16px; height:16px; padding:0 4px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--ink) 8%,transparent); color:var(--ink); font-size:11px; font-variant-numeric:tabular-nums; }
.coding-results-count[hidden] { display:none; }

/* 6.5 Results: what changed comes first; the sections are the design system's segments; the run's own details fold at the foot. */
.coding-results-index { display:flex; flex-wrap:nowrap; gap:2px; width:fit-content; max-width:calc(100% - 32px); margin:8px 12px 0 20px; padding:2px; overflow-x:auto; }
.coding-results-index[hidden] { display:none; }
.coding-results-index .mw-toggle { flex:none; min-height:24px; padding:0 8px; white-space:nowrap; }
.coding-changed-head { display:flex; align-items:baseline; gap:8px; margin-bottom:8px; }
.coding-result .coding-changed-head h3 { margin:0; }
.coding-changed-head span { color:var(--faint); font-size:11px; }
.coding-changed-list { display:grid; gap:1px; }
.coding-changed-file { display:flex; align-items:center; gap:8px; width:100%; min-height:28px; padding:0 8px; border:0; border-radius:6px; background:transparent; color:var(--ink); font:inherit; font-size:13px; text-align:left; cursor:pointer; }
.coding-changed-file:hover { background:var(--nav-hover); }
.coding-changed-file .coding-change-path { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-changed-file .coding-change-dir { color:var(--muted); }
.coding-changed-file b { font-weight:500; }
.coding-run-details > summary { list-style:none; margin-bottom:0; cursor:pointer; }
.coding-run-details > summary::-webkit-details-marker { display:none; }
.coding-run-details[open] > summary { margin-bottom:12px; }
.coding-result .coding-run-details > summary h3 { color:var(--muted); font-size:12px; }
@media not ((hover:hover) and (pointer:fine)) { .coding-prep-line { min-height:44px; } .coding-changed-file { min-height:44px; } }
/* 6.3 The reply reads across its column: prose to 76 characters (the frame's own panels stop at 52), code to the column's edge. */
.mw-layout-primitives .mw-frame__panel .coding-turn p { max-width:76ch; }
/* The title, conversation and status use the same column. Percentages resolve against .coding-dialogue without making it a new container,
   keeping long-turn streaming style invalidation O(1) (VUX-36). */
@container molis-coding (min-width:761px) {
  .coding-dialogue > * { --coding-start:var(--mw-page-start,clamp(12px, var(--mw-bar-left, calc((100% - var(--coding-reading)) / 2)), 100% - 12px - var(--coding-reading))); }
  .mw-layout-primitives .coding-dialogue > :is(.coding-dialogue-head,.coding-turns,.coding-composer,[data-coding-report-reader]) { padding-left:var(--coding-start); padding-right:max(12px, 100% - var(--coding-reading) - var(--coding-start)); }
  /* What sits over the bar's box is as wide as the box and starts at its left edge too. */
  .mw-layout-primitives .coding-dialogue > .coding-composer { align-items:flex-start; }
  .mw-layout-primitives .coding-dialogue > :is(.coding-status,.coding-queued,.coding-overlap) { box-sizing:border-box; width:min(100% - var(--coding-start) - 12px, var(--coding-reading)); margin-left:var(--coding-start); margin-right:auto; }
}

/* CUI-06 / D-41 historical long user message folding (>300px) with until-found tail. */
.coding-turn[data-kind=user][data-folded][data-overflow-fade][data-more] { --mw-fd:to bottom; max-height:300px; overflow:hidden; }
.coding-turn [data-fold-tail][hidden="until-found"] { display:block; }
.coding-msg-more { display:block; margin:-16px max(0px,calc((100% - var(--coding-reading)) / 2)) 24px auto; padding:0 4px; border:0; background:transparent; color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.coding-msg-more:hover { color:var(--ink); }
.coding-msg-more:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
`;

/** Layout only; controls, colors, and focus behavior use the shared system. */
import { processFold } from "@molis-ai/molis-work-plugin-sdk/ui";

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
.coding-plan-after { color:var(--muted); font-size:12px; }
.coding-material pre { max-height:14rem; max-width:100%; overflow:auto; white-space:pre; font-size:12px; }
[data-coding-workbench] { container: molis-coding / inline-size; --coding-bar: var(--mw-bar-column, 680px); --coding-reading: max(var(--coding-bar), 720px); } /* the reading column starts at the left edge of the bar's input (UIV-19; the bar says its width and where it stands) and is 720px wide where the dialogue has the room (POLISH-25), the bar's own width at least */
.coding-layout { display:grid; grid-template-columns:240px minmax(0,1fr); height:100%; min-height:0; }
.coding-layout .coding-stage { min-width:0; }
.coding-directory-back { display:none; }
.coding-directory { box-sizing:border-box; height:100%; min-height:0; padding-top:8px; }
.coding-directory .mw-dir__body { min-height:0; }
[data-coding-workbench]:not([data-coding-detail=true]) :is(.coding-dialogue,.coding-tools) { display:none; }
[data-coding-detail=true] .coding-start { display:none; }
/* Each face owns the directory column: the session list and its search only show on the sessions face. */
.coding-directory:not([data-coding-current-face=sessions]) :is(.coding-query,[data-coding-sessions],[data-coding-new],[data-coding-search-toggle]) { display:none; }
.coding-face-panel { display:flex; flex-direction:column; gap:8px; min-height:0; padding:0 4px; }
.coding-face-panel[hidden] { display:none; }
.coding-face-meta, .coding-face-note { margin:0; padding:0 4px; font-size:11px; line-height:16px; }
.coding-face-meta { color:var(--muted); font-variant-numeric:tabular-nums; }
.coding-face-note { color:var(--faint); }
.coding-face-panel > .mw-btn { align-self:flex-start; height:28px; min-height:28px; padding:0 8px; font-size:12px; }
.coding-face-panel > .mw-btn svg { width:14px; height:14px; }
.coding-files-where { display:flex; align-items:center; gap:8px; padding:0 4px; min-width:0; }
.coding-files-where .mw-select { flex:1; min-width:0; }
.coding-files-tree ul { list-style:none; margin:0; padding:0; display:grid; gap:2px; }
.coding-files-tree ul ul { padding-left:14px; }
.coding-files-tree .mw-dir-row[aria-expanded=true] .mw-dir-row__icon { color:var(--ink); }
.coding-outline { display:flex; flex-direction:column; gap:1px; min-height:0; overflow:auto; overscroll-behavior:contain; }
.coding-outline .mw-dir__heading { display:flex; align-items:baseline; gap:6px; }
.coding-outline .mw-dir__heading small { color:var(--faint); font-size:11px; font-weight:400; font-variant-numeric:tabular-nums; }
.coding-goal-face-current { display:grid; gap:4px; padding:8px; border:1px solid var(--line); border-radius:8px; background:var(--paper); font-size:12px; line-height:16px; }
.coding-goal-face-current strong { font-size:13px; line-height:18px; font-weight: var(--weight-control, 500); color:var(--ink); overflow-wrap:anywhere; }
.coding-goal-face-current span { color:var(--muted); overflow-wrap:anywhere; }
.coding-goal-face-actions { display:flex; flex-wrap:wrap; gap:4px; }
.coding-goal-face-actions .mw-btn { height:28px; min-height:28px; padding:0 8px; font-size:12px; }
.coding-goal-face-actions .mw-btn svg { width:14px; height:14px; }
[data-coding-artifact-directory] .coding-search { padding:0 4px; }
/* A plan's steps: the Goal list's row grammar — 28px rows, indented by depth, with state, prerequisites and who holds each. */
.coding-board-entry { display:grid; column-gap:12px; align-items:center; }
.coding-board-tree { margin:0; padding:0; list-style:none; }
.coding-board-entry { position:relative; height:28px; padding:0 8px; border-radius:6px; }
.coding-board-entry:hover, .coding-board-entry:focus-within { background:var(--nav-hover, color-mix(in srgb, var(--ink) 5%, transparent)); }
.coding-board-lead { display:flex; align-items:center; gap:4px; min-width:0; padding-left:calc(var(--board-depth, 0) * 16px); }
.coding-board-guide { flex:none; display:grid; place-items:center; width:16px; height:28px; padding:0; border:0; background:transparent; color:var(--muted); }
.coding-board-node { display:flex; align-items:center; gap:8px; flex:1; min-width:0; height:28px; padding:0; border:0; background:transparent; color:var(--ink); text-align:left; cursor:pointer; }
.coding-board-node strong { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight: var(--weight-control, 500); line-height:18px; }
.coding-board-node:focus-visible { outline:var(--focus-stroke, 2px solid var(--blue)); outline-offset:2px; border-radius:4px; }
.coding-board-key { flex:none; min-width:1.8em; color:var(--faint); font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11px; font-variant-numeric:tabular-nums; }
.coding-board-item[style*="--board-depth:0"] > .coding-board-entry .coding-board-node strong { font-weight:500; }
.coding-board-state { display:inline-flex; align-items:center; gap:4px; min-width:0; font-size:11px; color:var(--muted); white-space:nowrap; overflow:hidden; }
.coding-board-state > span:last-child { overflow:hidden; text-overflow:ellipsis; }
.coding-board-state svg { flex:none; width:12px; height:12px; }
.coding-board-state[data-tone="done"], .coding-board-state[data-tone="accepted"] { color:var(--green); }
.coding-board-state[data-tone="blocked"] { color:var(--red); }
.coding-board-state[data-tone="attention"] { color:var(--amber); }
.coding-board-state[data-tone="progress"] { color:var(--blue); }
.coding-board-state[data-tone="ready"] { color:var(--ink-soft, var(--ink)); }
.coding-board-state[data-tone="quiet"], .coding-board-state[data-tone="idle"] { color:var(--faint); }
.coding-board-deps { position:relative; min-width:0; font-size:11px; color:var(--muted); }
.coding-board-deps.is-empty { visibility:hidden; }
.coding-board-meta { display:inline-flex; align-items:center; justify-content:flex-end; gap:8px; min-width:0; }
.coding-board-time { min-width:5ch; color:var(--muted); font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11px; font-variant-numeric:tabular-nums; text-align:right; white-space:nowrap; }
.coding-board-time.is-empty { visibility:hidden; }
.coding-board-avatar { flex:none; display:grid; place-items:center; width:18px; height:18px; border-radius:50%; font-size:11px; line-height:1; color:var(--ink); background:var(--rail); }
.coding-board-avatar.is-unknown { background:color-mix(in srgb, var(--muted) 14%, var(--paper)); box-shadow:inset 0 0 0 1px var(--line); }
.coding-board-avatar svg { width:12px; height:12px; color:var(--muted); }
.coding-queued { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 0 8px; padding:8px 12px; border-radius:var(--radius-item, 8px); background:color-mix(in srgb, var(--amber) 12%, var(--paper)); }
.coding-queued p { margin:0; font-size:13px; color:var(--ink); }
.coding-queued-actions, .coding-overlap-actions { display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
.coding-overlap-body { display:grid; gap:12px; max-width:32rem; padding:24px; }
.coding-overlap-body h2 { margin:0; font-size:15px; }
.coding-overlap-body ul { margin:0; padding-left:16px; display:grid; gap:8px; font-size:13px; }
.coding-overlap-body p { margin:0; font-size:12px; color:var(--muted); }
.coding-board-tools { position:absolute; right:8px; top:2px; display:none; gap:4px; padding:0 4px; border-radius:6px; background:var(--paper); box-shadow:var(--lift-1); }
.coding-board-tools .mw-btn { width:24px; height:24px; min-height:24px; padding:0; }
.coding-board-tools svg { width:12px; height:12px; }
.coding-board-entry:hover .coding-board-tools, .coding-board-entry:focus-within .coding-board-tools { display:inline-flex; }
@container molis-coding (max-width:760px) {
  .coding-board-entry { grid-template-columns:minmax(0,1fr) auto auto; height:auto; min-height:32px; row-gap:0; }
  .coding-board-deps, .coding-board-time { display:none; }
}
/* A record takes the place of the conversation: a subtask's own conversation, a round alone, the plan a round carries out, or the task
   board where it has no room beside (records.ts). The tabs stand in the conversation's head, where its title was. */
.coding-records { flex:1 1 auto; min-width:0; }
[data-coding-workbench][data-coding-tabs] .coding-identity { flex:none; }
[data-coding-workbench][data-coding-tabs] .coding-identity-copy { display:none; }
.coding-record-path { flex:none; box-sizing:border-box; width:min(100%,calc(var(--coding-reading) + 48px)); margin:0 auto; padding:8px 24px 0; }
.coding-record { display:none; flex:1 1 auto; min-height:0; padding:16px 24px 32px; outline:none; }
.coding-record > * { max-width:var(--coding-reading); margin-inline:auto; }
.coding-record-child { flex:1 1 auto; min-height:0; }
/* The tab names the subtask, the path leads back and the bar takes its words: the shared part says only what is its own. */
.coding-record-child .mw-subtask { border:0; border-radius:0; box-shadow:none; background:none; }
.coding-record-child :is(.mw-subtask__head,.mw-subtask__parent,.mw-subtask__intro > :is(h3,p)) { display:none; }
.coding-record-child :is(.mw-subtask__context,.mw-subtask__feedback) { box-sizing:border-box; width:min(100%,calc(var(--coding-reading) + 48px)); margin:0 auto; padding:8px 24px 0; border:0; background:none; }
.coding-record-child .mw-subtask__thread { padding:16px max(24px,calc((100% - var(--coding-reading)) / 2)) 32px; }
[data-coding-workbench]:is([data-coding-showing=child],[data-coding-showing=plan],[data-coding-showing=board]) :is([data-coding-turns],[data-coding-latest]) { display:none !important; }
[data-coding-workbench][data-coding-showing=plan] .coding-record:not(.coding-record-tasks), [data-coding-workbench][data-coding-showing=board] .coding-record-tasks { display:block; }
[data-coding-workbench][data-coding-showing=child] [data-coding-composer] { display:none; }
[data-coding-workbench][data-coding-showing=round] [data-coding-turns] > :not([data-record-item]) { display:none; }
/* What a round carries out and whom it handed work to, each one quiet line that leads to the record. */
.coding-round-line { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 12px; max-width:var(--coding-reading); margin:0 auto 16px; font-size:12px; line-height:20px; color:var(--muted); }
.coding-round-line .mw-btn--link { min-width:0; max-width:100%; height:auto; min-height:20px; padding:0; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-tasks-line { max-width:var(--coding-reading); margin:0 auto; }
[data-coding-showing=board] .coding-tasks-line { display:none; }
.coding-tasks { box-sizing:border-box; height:100%; overflow:auto; overscroll-behavior:contain; padding:12px 16px 24px 24px; }
.coding-artifact-row { width:100%; cursor:pointer; }
[data-coding-artifact-list] .mw-empty { padding:16px 8px; }
.coding-faces { display:flex; gap:4px; padding:0 4px 8px; }
.coding-faces .coding-face { flex:1; background:transparent; border:0; border-radius:var(--radius-item); box-shadow:none; }
.coding-faces .coding-face[aria-pressed=true] { color:var(--plugin-tint,var(--ink)); background:var(--nav-active); }
.coding-face svg { width:16px; height:16px; }
.coding-query { padding:0 4px 8px; }
.coding-search { display:block; }.coding-search input { width:100%; }
.coding-filters { display:flex; margin-top:8px; }
.coding-filter { flex:1; min-width:0; }
/* The list scrolls inside the directory; left to overflow, older sessions painted over the new-session button. */
.coding-session-list { flex:1 1 auto; min-height:0; overflow-y:auto; overscroll-behavior:contain; }
.coding-session-row { margin-bottom:1px; }
.coding-session-time { font-variant-numeric:tabular-nums; }
.coding-stage { height:100%; min-height:0; display:grid; grid-template-columns:minmax(0,1fr); }
[data-coding-results=true] .coding-stage { grid-template-columns:minmax(0,1fr) 320px; }
/* The bar's input grows over the page's foot while there is more than a line in it: the conversation and what asks stay above it. */
.coding-dialogue { position:relative; box-sizing:border-box; min-width:0; padding-bottom:var(--mw-bar-over,0px); }
.mw-layout-primitives .coding-dialogue-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.coding-identity { display:flex; align-items:flex-start; gap:8px; min-width:0; }
.coding-identity-copy { flex:1; min-width:0; }
.coding-identity-copy h2,.coding-identity-copy p { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-identity-copy p { max-width:60ch; }
.coding-context { flex-wrap:wrap; gap:4px; margin:0; padding:0; }
[data-coding-goal-dialog] [data-coding-goal-list] {
  display:flex; flex-direction:column; gap:1px; max-height:280px; overflow:auto; margin:0; padding:4px 0;
}
[data-coding-goal-dialog] [data-coding-goal-list]:not(:has(.mw-dir-row)) {
  font-size:12px; line-height:1.5; color:var(--muted);
}
[data-coding-goal-dialog] [data-coding-goal-list] .mw-dir-row.is-selected::before { content:none; }
.coding-workspace svg { width:12px; height:12px; margin-right:4px; }
/* Tab and return-to-opener must leave room for the floating jump button. */
.coding-turns { overflow-anchor:none; overscroll-behavior:contain; scroll-padding-block-end:64px; }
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
/* Sessions working together: the receiving session's banner, and the asking session's cards in the results panel. */
.coding-delegation-banner { display:grid; gap:8px; margin:0 auto 4px; width:min(100%,var(--coding-reading)); padding:12px 16px; border:1px solid color-mix(in srgb,var(--accent,var(--ink)) 25%,var(--line)); border-radius:12px; background:color-mix(in srgb,var(--accent,var(--ink)) 4%,var(--paper)); font-size:13px; }
.coding-coop-head { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; }
.coding-delegation-banner.is-ended { padding:8px 12px; gap:4px; background:transparent; }
.coding-delegation-banner.is-ended .coding-coop-head { font-size:12px; }
.coding-coop-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px; margin:0; min-width:0; overflow-wrap:anywhere; }
.coding-coop-line .mw-btn { min-height:24px; height:auto; padding:4px; max-width:100%; white-space:normal; text-align:left; overflow-wrap:anywhere; }
.coding-coop-note { margin:0; font-size:12px; color:var(--muted); }
.coding-coop-rejected { margin:0; font-size:12px; color:var(--amber); }
.coding-coop-gone { color:var(--muted); font-style:italic; }
.coding-coop-task > summary, .coding-coop-receipts > summary { cursor:pointer; font-size:12px; color:var(--muted); }
.coding-coop-task p { margin:8px 0 0; white-space:pre-wrap; }
.coding-coop-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.coding-coop-reason { display:grid; gap:8px; width:100%; }
.coding-coop-deliver { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.coding-coop-deliver .mw-select { width:auto; }
.coding-coop-deliver .mw-input { flex:1 1 160px; min-width:0; }
.coding-coop-receipts ol { display:grid; gap:4px; margin:8px 0 0; padding:0 0 0 16px; font-size:12px; }
.coding-coop-receipts li { display:flex; flex-wrap:wrap; gap:4px 8px; }
.coding-coop-receipts time { color:var(--muted); font-variant-numeric:tabular-nums; }
.coding-coop-late { color:var(--amber); }
.coding-cooperation { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; min-width:0; }
.coding-cooperation h3, .coding-cooperation h4 { margin:0; }
.coding-coop-card { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; padding:12px; border:1px solid var(--line); border-radius:10px; min-width:0; overflow-wrap:anywhere; }
.coding-coop-card > .mw-btn { justify-self:start; }
.coding-coop-delivery { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:8px; padding:8px 12px; border-radius:8px; background:color-mix(in srgb,var(--ink) 4%,transparent); }
.coding-coop-delivery p { margin:0; font-size:12px; overflow-wrap:anywhere; }
.coding-coop-related { display:grid; gap:4px; margin:0; padding:0; list-style:none; }
.coding-coop-related li { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; min-width:0; }
.coding-coop-related .mw-btn { min-height:24px; height:auto; padding:4px; max-width:100%; white-space:normal; text-align:left; overflow-wrap:anywhere; }
.coding-coop-mail { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
.coding-coop-mail li { display:grid; gap:4px; min-width:0; padding:8px 0; border-top:1px solid var(--line); }
.coding-coop-mail li:first-child { border-top:0; }
.coding-coop-mail li[data-state="cancelled"], .coding-coop-mail li[data-state="expired"] { opacity:.7; }
.coding-coop-mail .coding-coop-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; }
.coding-coop-mail .coding-coop-line .mw-btn { min-height:24px; height:auto; padding:4px; max-width:100%; white-space:normal; text-align:left; overflow-wrap:anywhere; }
.coding-coop-mail > li > .mw-btn { justify-self:start; }

.coding-background-command { font-family:var(--mw-font-mono, ui-monospace, monospace); font-size:12px; overflow-wrap:anywhere; min-width:0; }
.coding-delegate-outputs { display:grid; gap:4px; border:0; padding:0; margin:0; }
.coding-earlier { display:block; margin:4px auto 24px; min-height:32px; padding:0 16px; border:1px solid var(--line); border-radius:var(--r-control); background:var(--paper); color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.coding-earlier:hover:not(:disabled) { color:var(--ink); border-color:color-mix(in srgb,var(--ink) 30%,var(--line)); }
.coding-earlier:disabled { cursor:progress; }
.coding-title-reply { margin:0 0 8px; font-size:12px; color:var(--muted); }
.coding-title-reply > summary { display:inline-flex; align-items:center; gap:8px; cursor:pointer; }
.coding-title-reply > summary svg { width:14px; height:14px; }
.coding-title-reply > pre { max-height:18rem; overflow:auto; margin:8px 0 0; padding:12px; border-radius:8px; background:color-mix(in srgb,var(--ink) 4%,var(--paper)); white-space:pre-wrap; font:12px/1.6 inherit; }
.coding-start .mw-empty { padding:24px 0; }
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
.coding-report .coding-code-copy { position:absolute; top:6px; right:6px; height:24px; min-height:24px; padding:0 8px; font-size:12px; opacity:0; transition:opacity var(--dur-stagger) var(--ease-quint); }.coding-report pre:hover .coding-code-copy,.coding-report pre:focus-within .coding-code-copy,.coding-report .coding-code-copy:focus-visible { opacity:1; }.coding-report pre:hover .coding-code-copy:not(:focus-visible) { transition:opacity var(--dur-hover) var(--ease-quint) 100ms; }@media (hover:none) { .coding-report .coding-code-copy { opacity:1; } }
.coding-report-source,[data-coding-report-status] { font-size:12px; color:var(--muted); }
.coding-turn,[data-run] > .mw-tray { max-width:var(--coding-reading); margin:0 auto 24px; font-size:13px; }.coding-turn { line-height:1.7; overflow-wrap:anywhere; }
/* The person's own words sit as a bubble on the column's right edge; the Agent's reply reads as the page. */
.coding-turn[data-kind=user] { width:fit-content; max-width:min(64ch,85%); margin-left:auto; margin-right:max(0px,calc((100% - var(--coding-reading)) / 2)); padding:12px 16px; border-radius:18px 18px 6px 18px; background:var(--rail); }
.coding-turn p { margin:0 0 .8em; }.coding-turn p:last-child { margin-bottom:0; }
.coding-turn ul,.coding-turn ol { margin:.2em 0 .9em; padding-left:1.4em; }.coding-turn li + li { margin-top:.25em; }.coding-turn li > ul,.coding-turn li > ol { margin:.25em 0; }
.coding-turn :not(pre) > code { padding:.12em .38em; border-radius:5px; background:color-mix(in srgb,var(--ink) 6%,transparent); font-size:.86em; }
.coding-turn-receipt { display:block; margin-top:8px; color:var(--muted); font-size:12px; }.coding-turn[data-kind=notice] { padding-left:12px; border-left:2px solid var(--line); color:var(--muted); }.coding-turn.is-sending,.coding-turn.is-dropped { opacity:.7; }
.coding-turn pre { position:relative; max-width:100%; margin:.4em 0 1em; overflow:auto; background:var(--rail); padding:12px 16px; border:1px solid var(--line); border-radius:10px; line-height:1.6; tab-size:var(--code-tab,4); }
.coding-turn pre code { font-size:12px; }.coding-turn table { display:block; overflow:auto; border-collapse:collapse; }.coding-turn td,.coding-turn th { padding:4px 8px; border:1px solid var(--line); font-weight:400; }
.coding-turn h1,.coding-turn h2,.coding-turn h3,.coding-turn h4 { margin:1.3em 0 .5em; font-weight:600; line-height:1.4; }.coding-turn > :first-child { margin-top:0; }.coding-turn h1 {font-size:17px}.coding-turn h2,.coding-turn h3,.coding-turn h4 {font-size:15px}
.coding-turn .coding-code-copy { position:absolute; right:6px; top:6px; height:24px; min-height:24px; padding:0 8px; font-size:12px; opacity:0; transition:opacity var(--dur-stagger) var(--ease-quint); }.coding-turn pre:hover .coding-code-copy,.coding-turn pre:focus-within .coding-code-copy,.coding-turn .coding-code-copy:focus-visible { opacity:1; }.coding-turn pre:hover .coding-code-copy:not(:focus-visible) { transition:opacity var(--dur-hover) var(--ease-quint) 100ms; }@media (hover:none) { .coding-turn .coding-code-copy { opacity:1; } }.coding-activity { max-width:var(--coding-reading); margin:0 auto 24px; color:var(--muted); font-size:12px; }.coding-activity pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:260px; overflow:auto; }.coding-activity summary { cursor:pointer; }
.coding-status { flex:none; min-height:18px; margin:0; padding:4px 16px; font-size:12px; color:var(--muted); }
.coding-status[data-error=true] { color:var(--tone-blocked,var(--ink)); }
/* A run's waiting question is the shared question card (A2); in the thread it keeps the reading width. */
[data-coding-question],.coding-cards { max-width:var(--coding-reading); margin:16px auto 24px; }.coding-cards { display:grid; gap:12px; }
.coding-composer { flex:none; display:flex; flex-direction:column; align-items:center; gap:8px; border:0; background:transparent; }
/* What sits over the bar's box keeps the box's own width (the turns alone read at 720): wider, its right end would run under the workbench's 帮助. */
.coding-composer > * { width:min(100%, var(--coding-bar)); }
.coding-composer > :is(.coding-context,.coding-next-round) { justify-content:flex-start; }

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
.coding-dialogue .coding-jump { position:relative; z-index:3; align-self:center; flex:none; gap:8px; height:30px; min-height:30px; margin:-48px auto 12px; padding:0 12px; border:1px solid var(--line); border-radius:var(--r-control); background:var(--paper); color:var(--ink); font-size:12px; box-shadow: var(--lift-2); }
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
  .coding-layout { grid-template-columns:minmax(0,1fr); }
  [data-coding-workbench]:not([data-coding-detail=true],[data-companion-open=true]) .coding-stage { display:none; }
  :is([data-coding-detail=true],[data-companion-open=true]) .coding-directory { display:none; }
  .coding-directory-back { display:inline-flex; }
  .mw-layout-primitives .coding-directory { width:100%; }
  .mw-layout-primitives .coding-dialogue-head { padding:16px 16px 8px; }
  .mw-layout-primitives .coding-dialogue > .mw-frame__panel { padding:8px 16px 16px; }
  .mw-layout-primitives .coding-composer { padding:8px 16px 16px; }
  .coding-identity-copy p { max-width:38vw; }
  .coding-welcome { padding:16px 0; }
  .coding-starters { display:grid; }
  .coding-tools { border:0; }
  .coding-turns { flex:1 1 160px; min-height:80px; }
  .coding-dialogue { overflow-y:auto; }
  .coding-composer-footnote { display:none; }
  .coding-status, .coding-dialogue > .coding-status { padding-inline:16px; }
  /* The title keeps its line; the view switch and the header's buttons go under it rather than squeezing it to nothing. */
  .coding-dialogue-head { flex-wrap:wrap; row-gap:8px; }
  .coding-identity { flex:1 1 220px; }
  [data-coding-workbench] :is(.mw-btn,.mw-toggle,.mw-dir-row,.mw-select-picker__trigger,.coding-pull) { min-height:44px; }
}
@media (prefers-reduced-motion:no-preference) {
  [data-coding-results=true] .coding-tools { animation:craft-rise var(--dur-move) var(--ease-quint) both; }
}

  .coding-method-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  [data-coding-method-list] { display:grid; gap:16px; }
  .coding-stage > [data-coding-tools][data-coding-reading] > :not([data-coding-change-reader]):not(.coding-tool-tabs) { display:none; }

/* Timeline: tool calls read as rows, a round closes with what happened. */
/* The group and step folds are the shared process grammar (processFold in timeline-styles.ts); here only where they sit and what a line holds. */
.coding-activity { max-width:var(--coding-reading); margin:-12px auto 24px; }
.coding-tool-list { min-width:0; }
/* One line for all of a reply's steps: the words may shorten, what went wrong, the count and the time never do. */
.coding-activity > summary { display:flex; align-items:center; min-width:0; }
.coding-process-line { display:flex; flex-wrap:wrap; align-items:center; column-gap:8px; min-width:0; flex:1 1 auto; }
.coding-process-mark { --ring-size:14px; flex:none; display:inline-flex; align-items:center; width:14px; height:14px; }
.coding-process-text { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-process-line > :not(.coding-process-text,.coding-process-mark) { flex:none; color:var(--faint); }
:is(.coding-process-line,.coding-live) > .coding-process-failed { color:var(--red); }
:is(.coding-process-line,.coding-live) > .coding-process-unknown { color:var(--amber); }
/* What the model thought, lighter than what it did. */
.coding-thinking { margin:0 auto 12px; }
/* The lines of a saved history start at its edge, not in a centred column. */
[data-coding-saved-history] .coding-thinking { margin-inline:0; }
.coding-thinking > summary { gap:8px; }
.coding-thinking-text { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-thinking-body { margin:8px 0 0; padding-left:12px; border-left:2px solid var(--line); line-height:1.7; white-space:pre-wrap; overflow-wrap:anywhere; }
.coding-tool svg, .coding-run-card svg, .coding-live svg { width:14px; height:14px; flex:none; }
.coding-tool-state[data-tone=waiting] { color:var(--amber); }
.coding-tool-state[data-tone=held] { color:var(--faint); }
.coding-tool-preview { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); }
.coding-tool > summary, .coding-tool-head { display:flex; align-items:center; gap:6px; min-width:0; }
.coding-tool code { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; color:var(--ink); background:none; padding:0; }
.coding-tool-tail { margin:2px 0 4px 20px; overflow:hidden; color:var(--muted); background:none; font-size:11px; line-height:1.5; white-space:pre; text-overflow:ellipsis; }
.coding-tool-tail[hidden] { display:none; }
.coding-tool-icon { display:inline-flex; color:var(--faint); }
.coding-tool-verb { flex:none; }
.coding-tool-state { display:inline-flex; align-items:center; gap:4px; flex:none; font-size:11px; font-variant-numeric:tabular-nums; }
.coding-tool-check { flex:none; font-size:11px; font-variant-numeric:tabular-nums; color:var(--faint); }
.coding-tool-state[data-tone=ok] { color:var(--green); }
.coding-tool-state[data-tone=failed] { color:var(--red); }
.coding-tool-state[data-tone=retry] { color:var(--muted); }
.coding-tool-state[data-tone=unknown] { color:var(--amber); }
.coding-inline-review { max-width:var(--coding-reading); margin:0 auto 16px; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-inline-review .agent-review { padding:0; border:0; }
.coding-inline-review [data-agent-review-item]:not([data-agent-review-phase=pending]) { display:none; }
.coding-inline-review [data-agent-review-phase=pending] { border-color:color-mix(in srgb, var(--amber) 45%, var(--line)); box-shadow:0 0 0 3px color-mix(in srgb, var(--amber) 10%, transparent), var(--lift-1); }
.coding-inline-review .agent-review-actions .mw-btn--primary { min-width:96px; }
.coding-run-footer { max-width:var(--coding-reading); margin:0 auto 32px; }
/* The words change from step to step: they take what room there is, so what stands after them keeps its place. */
.coding-live { display:flex; align-items:center; gap:8px; min-width:0; color:var(--muted); font-size:13px; }
.coding-live[hidden] { display:none; }
.coding-live-mark { --ring-size:14px; flex:none; display:inline-flex; width:14px; height:14px; }
.coding-live-text { flex:1 1 0; min-width:0; overflow:hidden; color:var(--ink); text-overflow:ellipsis; white-space:nowrap; }
.coding-live :is(.coding-process-failed,.coding-process-unknown) { flex:none; font-size:12px; }
/* Right under the steps' own line, what went wrong among them is already said. */
[data-coding-activity] + .coding-run-footer .coding-live :is(.coding-process-failed,.coding-process-unknown) { display:none; }
.coding-run-footer[data-state=waiting] .coding-live { color:var(--amber); }
.coding-live-time { flex:none; min-width:5ch; color:var(--faint); text-align:right; }
.coding-live-quiet { margin:8px 0 0 16px; color:var(--muted); font-size:12px; line-height:1.5; }
.coding-run-card { padding:12px 16px; border:1px solid var(--line); border-radius:12px; background:var(--paper); animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-run-card[data-settled] { animation:none; }
.coding-run-card header { display:flex; align-items:center; gap:8px; }
.coding-run-card header strong { font-weight:500; font-size:13px; color:var(--ink); }
.coding-run-mark { display:inline-grid; place-items:center; width:20px; height:20px; border-radius:50%; background:var(--green-soft); color:var(--green); }
.coding-run-card[data-tone=failed] .coding-run-mark { background:var(--red-soft); color:var(--red); }
.coding-run-card[data-tone=stopped] .coding-run-mark { background:var(--rail); color:var(--muted); }
.coding-run-card[data-tone=partial] .coding-run-mark { background:color-mix(in srgb,var(--amber) 14%,transparent); color:var(--amber); }
.coding-run-facts { margin:8px 0 0 32px; font-size:13px; color:var(--muted); }
.coding-run-reason { margin:8px 0 0 32px; font-size:13px; color:var(--ink); }
.coding-run-reason small { display:inline-block; margin-top:4px; color:var(--faint); font:11px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); overflow-wrap:anywhere; }
.coding-run-files { list-style:none; margin:8px 0 0 32px; padding:0; display:grid; gap:4px; font-size:12px; }
.coding-run-files li { display:flex; align-items:center; gap:8px; color:var(--muted); }
.coding-run-files code { color:var(--ink); background:none; padding:0; }
.coding-run-actions { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0 0 32px; }
.coding-run-actions .mw-btn { height:28px; min-height:28px; font-size:12px; gap:8px; }
@media (prefers-reduced-motion: reduce) { .coding-inline-review, .coding-run-card { animation:none; } }

/* A new session opens like a blank page: the question, the composer, and a few ways in. */
.coding-dialogue > .coding-turns[data-coding-welcoming] { display:flex; flex-direction:column; }
.coding-turns[data-coding-welcoming] ~ .coding-composer { margin-bottom:clamp(24px, 18vh, 180px); }
.coding-turns[data-coding-welcoming] ~ :is(.coding-status:empty,.coding-jump) { display:none; }
.coding-welcome { width:min(100%, var(--coding-reading)); margin:auto auto 0; padding:0 0 16px; text-align:left; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-welcome h2 { margin:8px 0; font-size:24px; font-weight:500; letter-spacing:-.01em; color:var(--ink); }
.coding-welcome > p { margin:0; color:var(--muted); font-size:13px; line-height:1.6; }
.coding-welcome-kicker { display:inline-flex; align-items:center; gap:8px; margin:0 !important; padding:4px 12px 4px 8px; border-radius:var(--r-tag); background:var(--rail); color:var(--muted) !important; font-size:12px !important; }
.coding-welcome-kicker svg { width:14px; height:14px; }
.coding-starters { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:8px; margin-top:16px; }
.coding-starter { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:12px; min-height:44px; padding:12px; border:1px solid var(--line); border-radius:10px; background:var(--paper); color:var(--ink); text-align:left; font:inherit; cursor:pointer; transition:border-color 130ms var(--ease-quint), background-color 130ms var(--ease-quint); }
.coding-starter:hover:not(:disabled) { border-color:var(--line-strong); background:var(--nav-hover); }
.coding-starter:disabled { opacity:.5; cursor:default; }
.coding-starter svg { width:16px; height:16px; color:var(--muted); }
.coding-starter strong { font-weight:500; font-size:13px; }
.coding-starter small { font-size:11px; color:var(--faint); }
@container molis-coding (max-width:640px) {
  .coding-turns .coding-welcome .coding-welcome-kicker { box-sizing:border-box; max-width:100%; }
  .coding-welcome-kicker svg { flex:none; }
  .coding-welcome-kicker span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .coding-starters { grid-template-columns:minmax(0,1fr); }
  .coding-starter { padding-block:8px; }
  /* Leave the fixed help key its 44px hit area and bottom inset, also when the resume prompt is present. */
  .coding-turns[data-coding-welcoming] ~ .coding-composer { margin-bottom:46px; }
}

.coding-start { display:grid; place-items:center; min-height:0; height:100%; padding:24px; }
.coding-start-hero { display:grid; justify-items:center; gap:12px; max-width:420px; text-align:center; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-start-hero h2 { margin:8px 0 0; font-size:24px; font-weight:500; color:var(--ink); }
.coding-start-hero p { margin:0 0 8px; color:var(--muted); font-size:13px; line-height:1.6; }
.coding-start-hero small { color:var(--faint); font-size:12px; }

.coding-identity { align-items:center; }
.coding-identity-copy h2 { font-size:15px; font-weight:500; line-height:1.35; color:var(--ink); }
.coding-workspace-chip { display:inline-flex; align-items:center; gap:4px; max-width:100%; margin-top:4px; color:var(--muted); font-size:12px; }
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
.coding-head-actions { display:flex; align-items:center; gap:8px; flex:none; }

/* The header's buttons stand as tall as the view switch beside them, in its type size. */
.coding-head-actions .coding-results-toggle { height:32px; min-height:32px; padding:0 12px; gap:8px; font-size:12px; color:var(--ink); }
.coding-head-actions .coding-results-toggle svg { width:16px; height:16px; }
.coding-phase { display:inline-flex; align-items:center; gap:8px; height:24px; padding:0 12px; border-radius:var(--r-tag); font-size:12px; background:color-mix(in srgb, var(--blue) 10%, transparent); color:var(--blue-dark, var(--blue)); }
.coding-phase[data-phase=awaiting-review], .coding-phase[data-phase=awaiting-input] { background:color-mix(in srgb, var(--amber) 14%, transparent); color:var(--amber); }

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
.coding-change-files { display:grid; grid-template-columns:minmax(0,1fr); gap:4px; margin:12px 12px 0; padding:4px; border:1px solid var(--line); border-radius:10px; }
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
.coding-change-body { padding:12px 12px 8px; }
.coding-change-note { margin:0 24px 16px; font-size:12px; line-height:1.5; color:var(--faint); }
.coding-change-body:empty { display:none; }
[data-coding-change-reader] .mw-diff .mw-diff-notices { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 8px; }
[data-coding-change-reader] .mw-diff .mw-diff-notices li { padding:4px 8px; border-radius:var(--r-tag); background:var(--nav-hover); font-size:12px; line-height:1.6; }
[data-coding-change-reader] .mw-diff .mw-diff-rows { --diff-bg:var(--paper); margin:0; padding:4px 0; border-radius:10px; font-size:12px; line-height:20px; }
[data-coding-change-reader] .mw-diff .mw-diff-before,[data-coding-change-reader] .mw-diff .mw-diff-after { color:var(--faint); }
[data-coding-change-reader] .mw-diff [data-kind=insert] .mw-diff-sign { color:var(--green); }
[data-coding-change-reader] .mw-diff [data-kind=delete] .mw-diff-sign { color:var(--red); }
[data-coding-change-reader] [data-line] { all:unset; box-sizing:border-box; display:block; width:100%; padding-right:4px; border-radius:4px; text-align:right; cursor:pointer; }
[data-coding-change-reader] [data-line]:hover { background:color-mix(in srgb,var(--blue) 14%,transparent); color:var(--blue); }
[data-coding-change-reader] [data-line]:focus-visible { outline:var(--focus-stroke); outline-offset:-2px; color:var(--blue); }
[data-coding-change-reader] li[data-coding-commented] { box-shadow:inset 3px 0 0 var(--blue); }
.coding-change-feedback { position:sticky; bottom:0; z-index:1; display:grid; gap:8px; margin-top:auto; padding:12px 12px 36px 24px; border-top:1px solid var(--line); background:var(--paper); }
.coding-change-feedback > header { display:flex; align-items:baseline; gap:8px; }
.coding-change-feedback h4 { margin:0; font-size:13px; font-weight:600; }
[data-coding-feedback-count] { font-size:11px; color:var(--muted); }
[data-coding-feedback-hint] { margin:0; font-size:12px; color:var(--muted); }
[data-coding-feedback-list] { display:grid; gap:8px; max-height:32vh; overflow:auto; }
[data-coding-feedback-list]:empty { display:none; }
.coding-feedback-item { display:grid; gap:4px; padding:8px; border:1px solid var(--line); border-radius:8px; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-feedback-where { display:flex; align-items:center; gap:8px; color:var(--muted); font:11.5px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-feedback-where span { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-feedback-item .coding-feedback-remove { width:24px; height:24px; min-height:24px; padding:0; justify-content:center; }
.coding-feedback-remove svg { width:12px; height:12px; }
.coding-feedback-item textarea { width:100%; min-height:52px; resize:vertical; }
.coding-change-feedback-foot { display:flex; align-items:center; justify-content:flex-end; gap:12px; }
.coding-change-feedback:has([data-coding-feedback-list]:empty) .coding-change-feedback-foot { display:none; }
.coding-change-feedback:has([data-coding-feedback-list]:empty) { gap:4px; padding-block:12px; }
.coding-change-feedback-foot .mw-btn { flex:none; }
@container molis-coding (max-width:760px) {
  .coding-change-head { padding:12px 8px 12px 16px; }
  .coding-change-actions .mw-btn,.coding-change-write { min-height:44px; }
  .coding-change-actions .coding-change-close { width:44px; }
  [data-coding-change-reader] [data-line] { min-height:32px; line-height:32px; }
  .coding-change-feedback-foot { flex-direction:column; align-items:stretch; }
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
.coding-facts-phase[data-tone=done] { color:var(--green); }.coding-facts-phase[data-tone=failed] { color:var(--red); }.coding-facts-phase[data-tone=live] { color:var(--blue); }
.coding-facts-round { font-size:11px; color:var(--faint); }
.coding-facts dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:8px 16px; margin:0; font-size:13px; }
.coding-result.coding-facts dt { margin:0; color:var(--muted); }
.coding-usage-why, [data-coding-subagents] .coding-sub-usage { white-space:pre-line; }
.coding-recovery-input { white-space:pre-wrap; }
.coding-result.coding-facts dd { margin:0; color:var(--ink); overflow-wrap:anywhere; }
.coding-facts dd.is-path { font:12px var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); }
.coding-facts-unused { margin:12px 0 0; font-size:12px; color:var(--faint); }
.coding-outcomes [data-coding-outcome-list] { display:grid; gap:4px; }
.coding-outcome { display:flex; align-items:center; gap:8px; min-height:34px; padding:4px 4px 4px 8px; margin:0 -8px; border-radius:6px; }
.coding-outcome:hover { background:var(--nav-hover); }
.coding-outcome-name { color:var(--ink); font-size:13px; }
.coding-outcome-phase { flex:1 1 auto; display:inline-flex; align-items:center; gap:4px; font-size:12px; color:var(--muted); }
.coding-outcome-phase[data-tone=done] { color:var(--green); }.coding-outcome-phase[data-tone=failed] { color:var(--red); }
.coding-outcome .mw-btn { height:26px; min-height:26px; padding:0 8px; gap:4px; font-size:12px; color:var(--muted); }
.coding-outcome .mw-btn:hover { color:var(--ink); }
.coding-outcome .mw-btn svg { width:14px; height:14px; }
.coding-checkpoints > summary { cursor:pointer; color:var(--ink); font-size:13px; font-weight:500; }
.coding-checkpoints > p { margin:8px 0; }
@container molis-coding (max-width:760px) {
  .coding-tool-tabs .coding-results-close { width:44px; height:44px; }
  .coding-outcome .mw-btn,.coding-command > summary { min-height:44px; }
}

/* Session rows use the shared state ring; labels retain the session's own state. One line per session: the title, its state
   as a chip tinted by its own colour, then the time — the state never drops to a line of its own. */
.coding-session-state { display:inline-flex; align-items:center; gap:4px; }
.mw-dir-row.coding-session-row { height:44px; min-height:44px; align-items:center; padding-block:0; }
@media (hover:hover) and (pointer:fine) { .mw-dir-row.coding-session-row { height:32px; min-height:32px; } }
.mw-dir-row.coding-session-row .mw-dir-row__icon { margin-top:0; }
.mw-dir-row.coding-session-row .mw-dir-row__copy { grid-template-columns:minmax(min(4em,40%),1fr) minmax(0,auto) auto; grid-template-rows:none; align-items:center; column-gap:8px; }
.mw-dir-row.coding-session-row .mw-dir-row__headline { display:contents; }
.mw-dir-row.coding-session-row .coding-session-state { order:1; display:block; min-width:0; height:20px; padding:0 7px 0 5px; overflow:hidden; border-radius:6px; background:color-mix(in srgb,currentColor 10%,transparent); color:var(--muted); font-size:11px; line-height:20px; text-overflow:ellipsis; white-space:nowrap; }
.mw-dir-row.coding-session-row .coding-session-time { order:2; }
.mw-dir-row.coding-session-row .coding-session-state[data-state=running] { color:var(--blue); }
.mw-dir-row.coding-session-row .coding-session-state:is([data-state=paused],[data-state=waiting-answer],[data-state=waiting-approval]) { color:var(--amber); }
.mw-dir-row.coding-session-row .coding-session-state:is([data-state=failed],[data-state=reconcile-required]) { color:var(--red); }
.mw-dir-row.coding-session-row .coding-session-state[data-state=done] { color:var(--green); }

/* Streaming caret: sits after the last line the model has written so far. */
.coding-turn.is-writing > :last-child::after,.coding-turn.is-writing:not(:has(> *))::after { content:""; display:inline-block; width:.45em; height:1.05em; margin-left:4px; vertical-align:-.15em; border-radius:1px; background:var(--ink); opacity:.55; }
@media (prefers-reduced-motion:no-preference) { .coding-turn.is-writing > :last-child::after,.coding-turn.is-writing:not(:has(> *))::after,.coding-turn.is-writing > :is(ul,ol):last-child > li:last-child::after { animation: none; } }
@keyframes coding-caret { to { visibility:hidden; } }
.coding-turn.is-writing > :is(ul,ol):last-child > li:last-child::after { content:""; display:inline-block; width:.45em; height:1.05em; margin-left:4px; vertical-align:-.15em; border-radius:1px; background:var(--ink); opacity:.55; }
.coding-turn.is-writing > :is(ul,ol,pre,table):last-child::after { content:none; }

/* A Host-composed continuation reads as a quiet marker in the conversation, not a wall of text from the person. */
.coding-turn.is-continuation[data-kind=user] { width:auto; max-width:var(--coding-reading); margin-inline:auto; padding:0; border-radius:0; background:none; }
.coding-turn.is-continuation details > summary { list-style:none; display:flex; align-items:center; gap:8px; width:fit-content; max-width:100%; padding:4px 12px; border:1px dashed var(--line); border-radius:var(--r-row); color:var(--muted); font-size:13px; cursor:pointer; }
.coding-turn.is-continuation details > summary::-webkit-details-marker { display:none; }
.coding-turn.is-continuation details > summary:hover { color:var(--ink); background:var(--nav-hover); }
.coding-turn.is-continuation summary svg { width:12px; height:12px; flex:none; }
.coding-continuation-facts { margin:8px 0 0; padding:12px 16px; border-left:2px solid var(--line); color:var(--muted); font-size:13px; line-height:1.7; }

.coding-filter-count { display:inline-flex; align-items:center; justify-content:center; min-width:16px; height:16px; margin-left:4px; padding:0 4px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--ink) 8%,transparent); font-size:11px; font-variant-numeric:tabular-nums; }
.coding-filter[data-coding-filter=needs-you] .coding-filter-count { background:color-mix(in srgb,var(--amber) 18%,transparent); color:var(--amber); }
.coding-filter-count[hidden] { display:none; }

/* Running plan: the round's own step graph under the task, with the person's controls while it runs. */
.coding-plan-progress { max-width:76ch; margin:0 auto 24px; padding:12px 16px; border:1px solid var(--line); border-radius:12px; background:var(--paper); font-size:13px; animation:craft-rise var(--dur-move) var(--ease-quint); }
.coding-plan-head { display:flex; align-items:center; gap:8px; margin-bottom:8px; color:var(--ink); }
.coding-plan-head svg { width:14px; height:14px; color:var(--muted); flex:none; }
.coding-plan-head strong { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
.coding-plan-count { flex:none; font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; }
.coding-plan-weighted { flex:none; font-size:11px; color:var(--ink-soft,var(--muted)); font-variant-numeric:tabular-nums; }
.coding-plan-revision { flex:none; font-size:11px; color:var(--faint); }
.coding-plan-points { display:inline-flex; align-items:center; margin-left:6px; padding:0 6px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--line) 45%,transparent); color:var(--muted); font-size:11px; font-variant-numeric:tabular-nums; white-space:nowrap; }
.coding-plan-points[data-pending=true] { background:transparent; border:1px dashed var(--line); color:var(--faint); }
/* The plan card in the conversation uses the TaskBoard's rows, without the progress column. */
.coding-plan-steps { margin:4px 0 0; }
.coding-board--compact .coding-board-entry { grid-template-columns:minmax(0,1fr) 7.5rem 7rem auto; padding:0 8px; }
.coding-plan-step[data-state=running] .coding-board-node strong { font-weight:500; }
.coding-plan-step:is([data-state=skipped],[data-state=cancelled]) .coding-board-node strong { color:var(--faint); text-decoration:line-through; }
.coding-plan-step[data-inserted=true] .coding-board-node strong::after { content:attr(data-inserted-label); margin-left:8px; padding:0 8px; border-radius:var(--r-tag); background:color-mix(in srgb,var(--blue) 12%,transparent); color:var(--blue); font-size:11px; text-decoration:none; }
.coding-plan-form { display:grid; gap:8px; margin:4px 0 8px 32px; padding:8px; border:1px solid var(--line); border-radius:8px; }
.coding-plan-form .mw-input { height:30px; font-size:13px; }
.coding-plan-form-actions { display:flex; justify-content:flex-end; gap:8px; }
.coding-plan-form-actions .mw-btn { height:26px; min-height:26px; font-size:12px; }
.coding-plan-foot { margin:8px 0 0; font-size:12px; color:var(--faint); }
@media (hover:none) { .coding-board-tools { display:inline-flex; } }
@container molis-coding (max-width:760px) { .coding-board--compact .coding-board-entry { grid-template-columns:minmax(0,1fr) auto; } .coding-board--compact :is(.coding-board-deps,.coding-board-meta) { display:none; } .coding-board-tools { display:inline-flex; position:static; box-shadow:none; } }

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
dialog[data-coding-writer-directories-dialog] :is(.mw-dialog__shell,.mw-form__body) { min-width:0; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
dialog[data-coding-writer-directories-dialog] .mw-form__body > * { min-width:0; }
dialog[data-coding-writer-directories-dialog] .mw-form__footer { flex-wrap:wrap; }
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

.coding-run-card > .mw-report-card { margin:4px 0 8px; }


${processFold("", { group: ".coding-activity", groupBody: ".coding-tool-list", step: ".coding-tool", stepBody: ".coding-tool-body" })}
.coding-tool-output { margin:4px 0 8px 19px; max-height:280px; overflow:auto; padding:8px 12px; border-radius:8px; background:var(--rail); color:var(--ink); font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
/* A round's pictures under the person's words (A3): thumbnails that open larger; a row that scrolls sideways when narrow. */
/* Its height stands before the pictures are read back, so the conversation below never moves when they come. */
.coding-turn__pictures { display:flex; gap:8px; min-height:82px; margin:8px 0 0; padding:0; list-style:none; overflow-x:auto; overscroll-behavior-x:contain; }
.coding-turn__picture { display:grid; place-items:center; width:120px; height:82px; padding:0; overflow:hidden; border:0; border-radius:var(--r-row); background:var(--wash); box-shadow:0 0 0 1px var(--line); color:var(--muted); font:inherit; font-size:12px; cursor:zoom-in; }
.coding-turn__picture img { width:100%; height:100%; object-fit:cover; }
.coding-turn__picture:hover { box-shadow:0 0 0 1px var(--line-strong); }
.coding-turn__picture:focus-visible { outline:var(--focus-stroke) solid var(--accent); outline-offset:2px; }
.coding-turn__picture:disabled { cursor:default; padding:6px; text-align:center; }
.coding-turn-changes { margin:4px 0; }
.coding-turn-changes > details > summary { display:flex; align-items:center; gap:8px; min-height:30px; cursor:pointer; list-style:none; color:var(--ink); font-size:13px; }
.coding-turn-changes > details > summary::-webkit-details-marker { display:none; }
.coding-turn-changes-files { margin:4px 0 0 32px; padding:0; list-style:none; display:grid; gap:4px; }
.coding-turn-changes-files li { display:flex; align-items:center; gap:8px; min-height:28px; }
.coding-turn-changes-files code { font-size:12px; overflow-wrap:anywhere; }
.coding-turn-changes-files small { color:var(--muted); font-size:12px; }
.coding-turn-changes-files .mw-btn { margin-left:auto; }
.coding-turn-changes-note { margin:4px 0 4px 32px; color:var(--muted); font-size:12px; }
.coding-tool-hint { margin:4px 0 0 19px; color:var(--ink); font-size:13px; line-height:1.6; }


/* 6.1 Directory column. The tab on show carries its name; the others are their icon, named on hover. */
.coding-faces .coding-face { flex:0 0 32px; display:inline-flex; align-items:center; justify-content:center; gap:6px; min-width:0; padding:0; }
.coding-faces .coding-face[aria-pressed=true] { flex:1 1 auto; justify-content:flex-start; padding:0 8px; }
.coding-face svg { flex:none; }
.coding-face-name { display:none; min-width:0; overflow:hidden; font-size:12px; text-overflow:ellipsis; white-space:nowrap; }
.coding-face[aria-pressed=true] .coding-face-name { display:block; }
.coding-directory .mw-dir__tools [data-coding-new] svg { width:16px; height:16px; }
.coding-directory:not([data-coding-current-face=sessions]) :is([data-coding-archived],[data-coding-archived-more]) { display:none; }
/* A session's row: the name takes the line. A state that asks nothing of the person is its ring alone; one that waits on
   them, or failed, says so in a word. The time shows when the row is pointed at, or under the name where there is no pointer. */
.mw-dir-row.coding-session-row .coding-session-state { display:inline-flex; align-items:center; gap:4px; max-width:9em; }
.mw-dir-row.coding-session-row .coding-session-state[data-quiet=true] { --ring-size:13px; gap:0; padding:0 3px; background:transparent; }
/* The word is drawn, not written: the chip's text stays the state's whole sentence. Its empty text alternative (the second
   declaration, where the engine knows it) keeps a screen reader from reading the word after the sentence. */
.coding-session-state[data-word]::after { content:attr(data-word); content:attr(data-word) / ""; }
.coding-session-state[data-word]::after, .coding-session-pre { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.coding-session-pre { color:var(--muted); }
@media (hover:hover) and (pointer:fine) {
  .mw-dir-row.coding-session-row .coding-session-time { display:none; }
  .mw-dir-row.coding-session-row:is(:hover,:focus-visible) .coding-session-time { display:block; }
}
@media not ((hover:hover) and (pointer:fine)) {
  .mw-dir-row.coding-session-row .mw-dir-row__copy { grid-template-columns:minmax(min(4em,40%),1fr) minmax(0,auto); grid-template-rows:auto auto; row-gap:0; }
  .mw-dir-row.coding-session-row .coding-session-title { grid-area:1 / 1; }
  .mw-dir-row.coding-session-row .coding-session-time { grid-area:2 / 1; justify-self:start; color:var(--faint); font-size:11px; line-height:14px; }
  .mw-dir-row.coding-session-row .coding-session-state { grid-area:1 / 2 / 3 / 3; align-self:center; }
}
/* 「已归档」 is a filter at the foot of the column. */
.coding-archived-row { flex:none; display:flex; align-items:center; gap:8px; width:100%; height:32px; margin-top:4px; padding:0 8px; border:0; border-radius:var(--radius-item); background:transparent; color:var(--muted); font:inherit; font-size:12px; text-align:left; cursor:pointer; }
.coding-archived-row:hover { background:var(--nav-hover); color:var(--ink); }
.coding-archived-row[aria-pressed=true] { background:var(--nav-active); color:var(--ink); }
.coding-archived-row svg { flex:none; width:14px; height:14px; }
.coding-archived-row svg:last-child { margin-left:auto; color:var(--faint); }
@media not ((hover:hover) and (pointer:fine)) { .coding-archived-row { height:44px; } }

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
@media (prefers-reduced-motion:reduce) { .coding-prep > summary > svg:last-child, .coding-run-details > summary > svg:last-child, .coding-run-more-toggle svg { transition:none; } }

/* 6.3 An ended round is one line: how it ended, what it changed, and the one thing to do next. */
.coding-run-card { padding:8px 12px; }
.coding-run-card header { flex-wrap:wrap; row-gap:8px; min-width:0; min-height:28px; }
.coding-run-card header strong { flex:none; }
.coding-run-card header .coding-run-facts { flex:1 1 24ch; min-width:0; margin:0; font-size:12px; overflow-wrap:anywhere; }
.coding-run-facts [data-tone=failed] { color:var(--red); }
.coding-run-facts [data-tone=unknown] { color:var(--amber); }
.coding-run-card header .coding-run-actions { flex:none; flex-wrap:nowrap; max-width:100%; margin:0 0 0 auto; }
@container molis-coding (max-width:360px) { .coding-run-card header .coding-run-actions { flex-wrap:wrap; justify-content:flex-end; } .coding-run-actions .mw-btn:not(.mw-btn--icon-only) > svg { display:none; } }
.coding-run-facts .coding-change-counts { gap:4px; margin-left:2px; vertical-align:baseline; }
.coding-run-card > .coding-run-reason { margin-left:28px; }
.coding-run-more { margin:8px 0 0 28px; }
.coding-run-more[hidden] { margin:0; }
.coding-run-actions .coding-run-more-toggle { width:28px; min-width:28px; padding:0; justify-content:center; color:var(--muted); }
.coding-run-more-toggle svg { transition:transform var(--dur-hover) var(--ease-quint); }
.coding-run-more-toggle[aria-expanded=true] svg { transform:rotate(180deg); }
.coding-run-more :is(.coding-run-files,.coding-run-reason) { margin-left:0; }
.coding-run-more-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
.coding-run-more-actions .mw-btn { height:28px; min-height:28px; font-size:12px; gap:8px; }

/* 6.4 Header: the title on one line, the place it works in under it, and one outlined key. */
.coding-identity-copy h2 { font-size:17px; font-weight:600; line-height:24px; }
.coding-workspace-chip { margin-top:0; }
.coding-head-more { position:relative; flex:none; }
.coding-head-more[hidden] { display:none; }
.coding-head-more > summary { list-style:none; width:32px; height:32px; min-height:32px; padding:0; justify-content:center; color:var(--muted); cursor:pointer; }
.coding-head-more > summary::-webkit-details-marker { display:none; }
.coding-head-more > summary svg { width:16px; height:16px; }
.coding-head-more > .mw-menu { position:absolute; top:calc(100% + 4px); right:0; z-index:30; min-width:11rem; }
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
@media not ((hover:hover) and (pointer:fine)) { .coding-run-actions .mw-btn, .coding-run-actions .coding-run-more-toggle, .coding-run-more-actions .mw-btn { min-width:44px; height:auto; min-height:44px; } .coding-prep-line, .coding-activity > summary, .coding-tool > summary { min-height:44px; } .coding-changed-file { min-height:44px; } .coding-head-more > summary { width:44px; height:44px; } }
/* 6.3 The reply reads across its column: prose to 76 characters (the frame's own panels stop at 52), code to the column's edge. */
.mw-layout-primitives .mw-frame__panel .coding-turn p { max-width:76ch; }
/* UIV-19: align Coding's conversation column with the window-centred bar input when the dialogue clears the directory. The left
   edge is the bar's wherever the bar's own width fits (--coding-bar); from there the column runs to 720px (--coding-reading,
   POLISH-25) or to 12px short of the dialogue's edge, whichever comes first.
   Percentages in padding resolve against .coding-dialogue's inline size without making it a container query root, keeping
   long-turn streaming style invalidation O(1) (VUX-36). */
@container molis-coding (min-width:761px) {
  .mw-layout-primitives .coding-dialogue > :is(.coding-turns,.coding-composer,[data-coding-report-reader]) { --coding-bar-x:var(--mw-bar-left, calc(240px + (100% - var(--coding-reading)) / 2)); --coding-pad-start:clamp(12px, var(--coding-bar-x) - 240px, max(12px, 100% - 12px - var(--coding-bar))); padding-left:var(--coding-pad-start); padding-right:max(12px, 100% - var(--coding-reading) - var(--coding-pad-start)); }
  /* What sits over the bar's box is as wide as the box and starts at its left edge too, not centred in the wider reading column. */
  .mw-layout-primitives .coding-dialogue > .coding-composer { align-items:flex-start; }
  .mw-layout-primitives .coding-dialogue > :is(.coding-delegation-banner,.coding-status,.coding-queued) { box-sizing:border-box; --coding-bar-x:var(--mw-bar-left, calc(240px + (100% - var(--coding-reading)) / 2)); --coding-pad-start:clamp(12px, var(--coding-bar-x) - 240px, max(12px, 100% - 12px - var(--coding-bar))); width:min(100% - var(--coding-pad-start) - 12px, var(--coding-reading)); margin-left:var(--coding-pad-start); margin-right:auto; }
}


/* CUI-04 nested step hover/focus isolation, matching Assistant process folds. */
.coding-tool:not(:where([data-mw-step] *)) > summary:is(:hover,:focus-visible) { background:var(--nav-hover); }
.coding-tool:where([data-mw-step] *) > summary:hover { background:transparent; }
.coding-tool[data-step-focus] > summary:not(:focus-visible) { outline:none; }
/* CUI-06 / D-41 historical long user message folding (>300px) with until-found tail. */
.coding-turn[data-kind=user][data-folded][data-overflow-fade][data-more] { --mw-fd:to bottom; max-height:300px; overflow:hidden; }
.coding-turn [data-fold-tail][hidden="until-found"] { display:block; }
.coding-msg-more { display:block; margin:-16px max(0px,calc((100% - var(--coding-reading)) / 2)) 24px auto; padding:0 4px; border:0; background:transparent; color:var(--muted); font:inherit; font-size:12px; cursor:pointer; }
.coding-msg-more:hover { color:var(--ink); }
.coding-msg-more:focus-visible { outline:var(--focus-stroke); outline-offset:2px; }
`;

import { DONE_LIST_STYLES } from "./conversation-reading.js";

/**
 * The list–detail stage and what goes with it: the container a plugin's list and its open item share, the bar that appears
 * while several rows are selected and the one-line bar at the head of an open item. The detail bar, dimmed rows and
 * inactive-window resting-state rules (decision 63 ①) are in every plugin frame's base sheet by default. The stage and the
 * selection bar come with the `list-stage` style feature, and standalone pages (such as the catalog) may also link
 * `resting-state` directly.
 */

/** The one-line bar at the head of an open item: the way back, the title, at most one primary and one secondary action, and "more". */
/**
 * The seam under a bar that stays while what is under it scrolls (decision 63 ②): a hairline that comes in over the first 24px of
 * scroll, driven by the scroll itself (no script, no listener). The scroller after the bar names the timeline; where the browser
 * has no scroll-driven animation, or the scroller is deeper, the seam stays at nothing.
 */
const SCROLL_SEAM_STYLES = `
  @property --mw-seam { syntax: "<number>"; inherits: false; initial-value: 0; }
  @keyframes mw-seam { to { --mw-seam: 1; } }
  :is(.plugin-stage-workspace, .mw-side-block) { timeline-scope: --mw-seam-scroll; }
  :is(.plugin-stage-detail-bar, .mw-side-block > header) ~ * { scroll-timeline-name: --mw-seam-scroll; scroll-timeline-axis: block; }
  :is(.plugin-stage-detail-bar, .mw-side-block > header) { box-shadow: 0 1px 0 color-mix(in srgb, var(--line) calc(var(--mw-seam) * 100%), transparent); }
  @supports (animation-timeline: scroll()) {
    :is(.plugin-stage-detail-bar, .mw-side-block > header) {
      animation-name: mw-seam; animation-duration: auto; animation-fill-mode: both;
      animation-timeline: --mw-seam-scroll; animation-range-start: 0; animation-range-end: 24px;
    }
  }
`;

export const STAGE_DETAIL_BAR_STYLES = `
  .plugin-stage-back {
    display: grid; place-items: center; width: var(--compact-h); height: var(--compact-h); padding: 0; flex: none; margin-left: -6px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer;
    &:hover { background: var(--nav-hover); color: var(--ink); }
    svg { width: 16px; height: 16px; transform: rotate(180deg); }
  }
  .plugin-stage-detail-bar {
    &, > .mw-detail-kicker, > .plugin-stage-about { display: flex; align-items: center; gap: 8px; }
    --control-h: var(--compact-h); flex: none; min-height: 48px; padding: 8px 16px 8px 24px;
    > .mw-detail-kicker { margin: 0; flex: 1; min-width: 0; flex-wrap: wrap; }
    /* What is open and how it stands (title, status, place). It takes the same share of the bar whatever is in it, so a status word
       changing or the place arriving late never moves or wraps the buttons after it. */
    > .plugin-stage-about { container: stage-about / inline-size; flex: 1 1 14rem; min-height: 26px; }
    h1 { margin: 0; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-title, 600); line-height: 1.3; }
    > .plugin-stage-about > h1 { min-width: 5em; }
    > span { flex: none; }
    > span, > .plugin-stage-about > span { color: var(--muted); font-size: 12px; }
    > .mw-stage-tabs, > :is(h1, span, .plugin-stage-about) + .mw-btn { margin-left: auto; }
    > .mw-btn { flex: none; }
    [data-stage-danger] {
      color: var(--red);
      &:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 8%, transparent); color: var(--red); }
    }
    &[data-stage-back-only] { position: absolute; inset: 0 0 auto; z-index: 4; min-height: 32px; height: 32px; pointer-events: none; background: transparent; .plugin-stage-back { pointer-events: auto; } }
    > [data-stage-discard-new] { display: none; }
    [data-stage-new] & > [data-stage-discard-new] { display: inline-flex; }
    @container plugin-stage (max-width: 560px) { padding: 8px 12px 8px 16px; gap: 6px; }
  }
  ${SCROLL_SEAM_STYLES}
`;

/** The bar that appears while several rows are selected; it comes with the stage, and on its own to a platform page. */
export const SELECTION_BAR_STYLES = `
  /* While rows are selected: how many, what can be done to them all, and the way out. It stays at the foot of its list. */
  .mw-selection-bar {
    position: sticky; inset-block-end: 8px; z-index: 2; display: flex; align-items: center; gap: 4px;
    margin: auto 8px 8px; min-height: 44px; padding: 4px 4px 4px 12px;
    border: 1px solid var(--line-strong); border-radius: var(--r-card, 12px);
    background: var(--popover, var(--paper)); box-shadow: var(--lift-2); color: var(--ink);
    font-size: 13px; line-height: 20px; white-space: nowrap;
    animation: craft-rise var(--dur-move) var(--ease-quint) both;
    &[hidden] { display: none; }
  }
  .mw-selection-bar__count { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: var(--weight-control, 500); font-variant-numeric: tabular-nums; }
  .mw-selection-bar__actions { display: flex; flex: none; align-items: center; gap: 4px; }
  .mw-selection-bar__clear { flex: none; margin-inline-start: 4px; padding-inline-start: 4px; border-inline-start: 1px solid var(--line); }
  @media (prefers-reduced-motion: reduce) { .mw-selection-bar { animation: none; } }
  [data-craft-still] .mw-selection-bar { animation: none; }
`;
export const LIST_STAGE_STYLES = `
  .mw-stage-list-detail {
    container: list-stage / inline-size; position: relative; display: flex; min-width: 0; min-height: 0; block-size: 100%;
    background: var(--paper); color: var(--ink);
    --stage-list-w: var(--master-w);
    &[data-list-width="wide"] { --stage-list-w: var(--master-w-wide); }
  }
  /* Areas part by space and depth, never by a line or a grey ground (decision 101 ⑥, DESIGN「Where an edge earns its place」):
     in light the list stands on the page's one ground (--page is --paper), in dark on the darker ground beside the sheet. */
  .mw-stage-list-detail__list {
    position: relative; flex: none; inline-size: var(--stage-list-w); min-width: 0; min-height: 0;
    display: flex; flex-direction: column; overflow: hidden auto;
    background: var(--page);
  }
  .mw-stage-list-detail__detail {
    flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden auto; background: var(--paper);
  }
  /* One thing a page: the list is the page until an item is opened, then the item is. A split stage keeps both. */
  .mw-stage-list-detail[data-detail-mode="focus"][data-stage-view="list"] > .mw-stage-list-detail__detail,
  .mw-stage-list-detail[data-detail-mode="focus"][data-stage-view="detail"]:not([data-list-open]) > .mw-stage-list-detail__list,
  .mw-stage-list-detail[data-detail-mode="split"][data-list-collapsed] > .mw-stage-list-detail__list { display: none; }
  .mw-stage-list-detail[data-detail-mode="focus"][data-stage-view="list"] > .mw-stage-list-detail__list {
    flex: 1; inline-size: auto; background: var(--paper);
    > * { inline-size: min(100%, var(--measure-stage)); margin-inline: auto; }
  }
  /* The way back is drawn only when the list is not beside the item. */
  .mw-stage-list-detail [data-stage-back] { display: none; }
  .mw-stage-list-detail[data-detail-mode="focus"]:not([data-list-open]) [data-stage-back],
  .mw-stage-list-detail[data-detail-mode="split"][data-list-collapsed] [data-stage-back] { display: grid; }
  @container list-stage (max-width: 959px) {
    .mw-stage-list-detail__list { inline-size: 220px; }
    .mw-stage-list-detail[data-detail-mode="focus"][data-stage-view="detail"] > .mw-stage-list-detail__list { display: none; }
    .mw-stage-list-detail[data-detail-mode="focus"] :is([data-stage-back]) { display: grid; }
    .mw-stage-list-detail[data-detail-mode="focus"] [data-stage-list-toggle] { display: none; }
  }
  @container list-stage (max-width: 679px) {
    .mw-stage-list-detail[data-stage-view="list"] > .mw-stage-list-detail__detail,
    .mw-stage-list-detail[data-stage-view="detail"] > .mw-stage-list-detail__list { display: none; }
    .mw-stage-list-detail[data-stage-view="list"] > .mw-stage-list-detail__list { flex: 1; inline-size: auto; background: var(--paper); }
    .mw-stage-list-detail [data-stage-back] { display: grid; }
    .mw-stage-list-detail [data-stage-list-toggle] { display: none; }
  }
  .mw-stage-list-detail [aria-multiselectable="true"] > [aria-selected="true"] { background: var(--nav-active); }

${SELECTION_BAR_STYLES}`;

/** A window that is not in front. */
export const RESTING_STATE_STYLES = `
  /* A window that is not in front steps back in two degrees: the accent first, then the primary action. Amber keeps its
     strength, so "your turn" is still seen from the corner of the eye. The values at rest are read one level up, since a
     token cannot be rewritten from itself. */
  [data-window-active="false"] { --rest-accent: var(--accent); --rest-action: var(--action); }
  [data-window-active="false"] > * {
    --accent: color-mix(in srgb, var(--rest-accent) 45%, var(--muted));
    --blue: var(--accent); --focus: var(--accent); --tone-progress: var(--accent);
    --action: color-mix(in srgb, var(--rest-action) 55%, var(--muted));
    --action-hover: var(--action); --content-accent: var(--action); --content-accent-press: var(--action);
  }
`;

/**
 * The task board, the record tabs and path, and a record's own steps and command (SDK `ui/task-board.ts`). Only words and one
 * column of marks: a finished line goes quiet, one under way is ink, what waits for the person has the one amber dot, and what
 * has not started is quiet with no mark. Nothing here has a frame or a ground of its own, the changes of a step that open under its line
 * included. `task-board` style feature.
 */
export const TASK_BOARD_STYLES = DONE_LIST_STYLES + `
  .mw-tasks {
    display: flex; flex-direction: column; min-width: 0;
    > div:last-child:not(.mw-task-line) { margin-top: 8px; }
    &[data-offline] .mw-task-mark[data-state="running"]::before { animation: none; border-top-color: color-mix(in srgb, var(--mark-tone) 22%, transparent); }
    &[data-offline] .mw-task-line[data-state="running"] { color: var(--muted); }
  }
  .mw-tasks__notice { margin: 0 0 8px; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .mw-task-line {
    position: relative; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 27px; box-sizing: border-box; margin: 0; padding: 0 0 0 calc(var(--depth, 0) * 24px);
    border: 0; border-radius: 5px; background: none; color: var(--muted); font: inherit; font-size: 13px; line-height: 20px; text-align: start; transition: color var(--dur-hover) var(--ease-quint);
    &:is(button) { cursor: pointer; }
    &:is([data-state="running"], [data-state="waiting"], [data-state="failed"], [data-state="checking"], [data-state="unknown"], [data-state="held"]) { color: var(--ink); }
    &:is(button):is(:hover, :focus-visible), &[aria-current] { color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
    /* The open record's line has the one small dot before it; the words do not change size or weight, so nothing shifts. */
    &[aria-current]::before { content: ""; position: absolute; inset-inline-start: -13px; top: 50%; width: 5px; height: 5px; margin-top: -2.5px; border-radius: 50%; background: var(--accent); }
    &[data-phase] { min-height: 30px; margin-top: 10px; font-weight: var(--weight-title, 600); }
    &[data-phase]:first-child { margin-top: 0; }
  }
  /* The stages after the open one stand clear of its tasks. */
  .mw-task-line:not([data-stage]) + .mw-task-line[data-stage] { margin-top: 10px; }
  .mw-task-line__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-task-line__note { flex: none; margin-inline-start: auto; padding-inline-start: 10px; color: var(--muted); font-size: 12px; font-weight: 400; }
  .mw-task-line__by { flex: 0 1 auto; max-width: 45%; margin-inline-start: auto; padding-inline-start: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 400; + .mw-task-line__note { margin-inline-start: 0; padding-inline-start: 8px; } }
  .mw-task-line[data-state="waiting"] > .mw-task-line__note { color: var(--amber); }
  .mw-task-line[data-state="failed"] > .mw-task-line__note { color: var(--red); }

  /* A step nobody has begun can be changed: its line says so when it is pointed at or reached, and always where nothing can hover. */
  .mw-task-line__more { flex: none; display: grid; place-items: center; margin-inline-start: auto; padding-inline-start: 10px; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); svg { width: 14px; height: 14px; } }
  .mw-task-line__more + :is(.mw-task-line__note, .mw-task-line__by) { margin-inline-start: 0; padding-inline-start: 0; }
  .mw-task-line:is(:hover, :focus-visible, [aria-expanded="true"]) > .mw-task-line__more { opacity: 1; }
  .mw-task-source {
    display: block; max-width: calc(100% - var(--depth, 0) * 24px - 24px); min-height: 24px; margin: 0 0 4px calc(var(--depth, 0) * 24px + 24px); padding: 2px 6px; border: 0; border-radius: var(--r-tag);
    background: none; color: var(--muted); font: inherit; font-size: 12px; line-height: 20px; text-align: start; overflow-wrap: anywhere; cursor: pointer;
    > span { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    &:hover { color: var(--ink); background: var(--wash); }
    &:focus-visible { outline: var(--focus-stroke); }
  }
  /* A step being changed is written in its own line: the field stands where the name stood, in the line's type and with no box. It is
     a plain writing surface (data-plain-field), so focus is answered the shared way, with the pen line under the words and a faint
     tone; at rest a fainter line says the words can be written. What sends them shows while they are written; the mark after them puts the
     changes away. Both are icon actions of the shared size (DESIGN.md, Compact actions): they stand on the line's centre and reach past
     its edges by their margins, so the line keeps the height it had. */
  .mw-task-line[data-step] {
    /* The first line of words stands where the closed line's did: 3.5px in for a mouse, and centred in the taller touch line. */
    align-items: flex-start; padding-block: calc((var(--compact-h, 28px) - 21px) / 2); color: var(--ink);
    > .mw-task-mark { margin-block: 2px; }
    > .mw-task-line__close { flex: none; margin-block: calc((20px - var(--compact-h, 28px)) / 2); color: var(--muted); }
    > .mw-task-line__close + :is(.mw-task-line__note, .mw-task-line__by) { margin-inline-start: 0; padding-inline-start: 0; }
  }
  .mw-step-words {
    flex: 1 1 auto; display: flex; align-items: flex-start; gap: 6px; min-width: 0; margin: 0;
    > textarea {
      flex: 1 1 auto; min-width: 0; min-height: 20px; margin: 0; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: inset 0 -1px 0 var(--control-input);
      color: var(--ink); font: inherit; font-size: 13px; line-height: 20px; transition: box-shadow var(--dur-hover) var(--ease-quint);
      &::placeholder { color: var(--muted); }
    }
  }
  .mw-step-words > .mw-step-words__send {
    flex: none; margin-block: calc((20px - var(--compact-h, 28px)) / 2); color: var(--muted); opacity: 0; pointer-events: none; transition: opacity var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    > kbd { margin: 0; font: inherit; font-size: 13px; line-height: 1; }
  }
  .mw-step-words:focus-within > .mw-step-words__send { opacity: 1; pointer-events: auto; }
  /* What else can change of the step, under its line: each choice is its own words, quiet until pointed at, with its menu under them. The
     block comes down from its line as it appears. No size is animated for it: the lines after it are carried to their new place by the
     board's own script (board-hand.ts), which moves them and never the layout. */
  .mw-step-change {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; min-width: 0; margin: 0 0 6px calc(var(--depth, 0) * 24px + 24px); font-size: 13px;
    transition: opacity var(--dur-move) var(--ease-quint), translate var(--dur-move) var(--ease-quint);
    @starting-style { opacity: 0; translate: 0 -4px; }
  }
  /* What comes first has a line to itself; who does it shares the next with taking the step off, at that line's far end. */
  .mw-step-pick {
    justify-self: start; display: inline-flex; align-items: center; gap: 3px; min-width: 0; max-width: calc(100% + 6px); height: 24px; margin: 2px 0 2px -6px; padding: 0 6px; border: 0; border-radius: var(--r-tag); background: none; color: var(--muted);
    font: inherit; font-size: 12px; cursor: pointer; transition: color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
    > .mw-step-pick__now { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > svg { flex: none; width: 12px; height: 12px; }
    &:is(:hover, [aria-expanded="true"]) { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  }
  .mw-step-pick--order { grid-column: 1 / -1; }
  /* Taking the step off stands away from the mark that opened the changes. */
  .mw-step-change .mw-step-change__remove { color: var(--muted); &:hover { background: color-mix(in srgb, var(--red) 12%, transparent); color: var(--red); } }
  .mw-step-change__note {
    grid-column: 1 / -1; width: 100%; min-width: 0; height: 26px; margin-block: 2px 8px; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: inset 0 -1px 0 var(--control-input); color: var(--ink); font: inherit; font-size: 13px;
    transition: box-shadow var(--dur-hover) var(--ease-quint);
    &::placeholder { color: var(--muted); }
  }
  .mw-step-change__acts { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; margin-block-end: 4px; }
  .mw-step-add {
    margin-top: 6px;
    /* A new step is written where the way to add one stood: the plus keeps its place and the words follow it. */
    &[data-step-writing] { display: flex; align-items: flex-start; gap: 8px; min-height: 27px; box-sizing: border-box; padding-block: 3.5px; color: var(--muted); font-size: 13px; line-height: 20px; &::before { content: "+"; flex: none; width: 16px; text-align: center; } }
    &:is(button) { align-self: flex-start; min-height: 27px; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--muted); font: inherit; font-size: 13px; text-align: start; cursor: pointer; &::before { content: "+"; display: inline-block; width: 16px; margin-inline-end: 8px; text-align: center; } &:hover { color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; } }
  }
  .mw-step-said { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 8px; color: var(--muted); font-size: 12px; line-height: 1.5; &[data-problem] > span { color: var(--red); } &[data-under] { margin: 0 0 8px calc(var(--depth, 0) * 24px + 24px); } }
  /* A step's record (115-7): its words lead, and what was done stands in one column under them. */
  .mw-step-work {
    min-width: 0; color: var(--muted); font-size: 13px; line-height: 20px;
    :is(h2, p, dl, dd) { margin: 0; }
    > header { display: flex; align-items: baseline; gap: 8px 20px; > span { flex: none; margin-inline-start: auto; font-size: 12px; } }
    h2 { min-width: 0; color: var(--ink); font-size: 20px; font-weight: 640; line-height: 1.35; letter-spacing: -.01em; text-wrap: balance; overflow-wrap: anywhere; }
    .mw-step-work__goal { margin-top: 6px; max-width: 60ch; line-height: 1.7; overflow-wrap: anywhere; }
    .mw-step-work__warn { position: relative; margin-top: 16px; padding-inline-start: 20px; color: var(--ink); line-height: 1.7; overflow-wrap: anywhere; &::before { content: ""; position: absolute; inset-inline-start: 0; top: .6em; width: 7px; height: 7px; border-radius: 50%; background: var(--red); } }
    > dl { display: grid; gap: 24px; margin-top: 28px; > div { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 0 16px; } }
    dt { padding-block: 4px; font-size: 12px; } dd { min-width: 0; > p { padding-block: 4px; } }
    .mw-step-work__said { max-width: 60ch; color: var(--ink); line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
    .mw-step-work__there { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
    @container (max-width: 520px) { > dl { gap: 16px; > div { grid-template-columns: minmax(0, 1fr); } } }
  }
  @media (hover: none) { .mw-task-line__more { opacity: 1; } }

  .mw-task-mark {
    --mark-tone: var(--ink);
    position: relative; flex: none; display: grid; place-items: center; width: 16px; height: 16px; color: var(--muted);
    &[data-tone="purple"] { --mark-tone: var(--hue-purple); }
    &[data-tone="mint"] { --mark-tone: var(--hue-mint); }
    &[data-tone="blue"] { --mark-tone: var(--hue-blue); }
    &[data-tone="pink"] { --mark-tone: var(--hue-pink); }
    &[data-tone="orange"] { --mark-tone: var(--hue-orange); }
    svg { width: 11px; height: 11px; }
    &:is([data-state="running"], [data-state="held"], [data-state="checking"], [data-state="unknown"])::before { content: ""; position: absolute; inset: 0; box-sizing: border-box; border-radius: 50%; border: 1.4px solid color-mix(in srgb, var(--mark-tone) 22%, transparent); }
    &[data-state="running"] { color: color-mix(in srgb, var(--mark-tone) 84%, var(--ink)); svg { width: 9px; height: 9px; } }
    &[data-state="running"]:not([data-still])::before {
      border-top-color: var(--mark-tone);
      /* A slow revolution on the running leaf. The mark stays legible without motion. */
      @media (prefers-reduced-motion: no-preference) {
        animation: mw-task-spin calc(3 * var(--dur-moment)) var(--ease-quint) infinite;
      }
    }
    &[data-state="running"]:empty::before, &[data-state="held"]:empty::before, &:is([data-state="checking"], [data-state="unknown"])::before { inset: 2px; }
    &[data-state="held"] { --mark-tone: var(--faint); svg { width: 9px; height: 9px; } }
    &:is([data-state="checking"], [data-state="unknown"])::before { border-style: dashed; border-color: var(--muted); }
    &[data-state="waiting"]::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
    &[data-state="failed"] { color: var(--red); }
    /* Nobody is at work on it: no ring, and nothing turns. */
    &[data-awaits] { color: var(--muted); &::before { content: none; } svg { width: 12px; height: 12px; } }
  }
  @keyframes mw-task-spin { to { transform: rotate(1turn); } }

  .mw-task-glance {
    display: inline-flex; align-items: center; gap: 8px; max-width: 100%; min-height: 32px; margin: 0; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; font-size: 13px; cursor: pointer;
    > span:not(.mw-task-mark) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > small { flex: none; color: var(--muted); font-size: 13px; }
    > svg { flex: none; width: 12px; height: 12px; color: var(--muted); transition: transform var(--dur-hover) var(--ease-quint); }
    &:hover > svg { transform: translateX(2px); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }

  .mw-record-tabs { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .mw-record-tab {
    display: inline-flex; align-items: center; min-width: 0; height: 30px; border-radius: var(--r-control); color: var(--muted); font-size: 13px;
    &:first-child { flex: none; }
    &:hover { color: var(--ink); }
    &[data-current] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); font-weight: var(--weight-control, 500); }
    > button { height: 100%; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
    > button[role="tab"] { min-width: 36px; padding: 0 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; border-radius: inherit; }
    &:not([data-current]) > .mw-record-tab__close { display: none; }
  }
  .mw-record-tab > .mw-record-tab__close { flex: none; display: grid; place-items: center; width: 18px; height: 18px; margin: 0 6px 0 -6px; padding: 0; border-radius: 5px; color: var(--muted); svg { width: 10px; height: 10px; } &:hover { background: var(--nav-hover); color: var(--ink); } }

  .mw-record-path {
    display: flex; align-items: center; gap: 10px; min-height: 34px; min-width: 0; color: var(--muted); font-size: 13px;
    > nav { flex: 1 1 auto; min-width: 0; }
    ol { display: flex; align-items: center; gap: 6px; min-width: 0; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 0 1 auto; }
    li:last-child { flex-shrink: .4; }
    li + li::before { content: "/"; flex: none; opacity: .5; }
    li > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button:not(.mw-btn) { margin: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; &:hover { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
    [aria-current] { color: var(--ink); }
    span[tabindex]:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
  }
  .mw-record-path__fact { flex: none; font-size: 13px; }

  .mw-record-steps { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; > li { display: flex; align-items: center; gap: 8px; min-height: 26px; color: var(--muted); font-size: 13px; } > li[data-state="running"] { color: var(--ink); } }
  .mw-command-record {
    min-width: 0;
    pre { margin: 0; overflow-x: auto; color: var(--ink-soft); font: 13px/1.85 var(--font-mono); }
    pre:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    b { display: inline-block; margin-bottom: 4px; color: var(--ink); font-weight: 600; &::before { content: "$ "; color: var(--muted); font-weight: 400; } }
    [data-tone="error"] { color: var(--red); }
    > p { display: flex; align-items: center; gap: 8px; margin: 12px 0 0; color: var(--muted); font-size: 13px; }
  }
  @media (pointer: coarse) { .mw-task-line, .mw-step-add:is(button), .mw-step-change :is(.mw-btn, .mw-step-pick), .mw-step-work :is(button, .mw-btn) { min-height: 44px; } .mw-record-tab, .mw-task-glance { min-height: 44px; } .mw-record-tab > .mw-record-tab__close { width: 44px; height: 44px; } .mw-record-path button:not(.mw-btn) { min-height: 44px; min-width: 44px; } }
  @media (prefers-reduced-motion: reduce) { .mw-task-line, .mw-task-glance > svg, .mw-step-change, .mw-step-words > textarea, .mw-step-words__send, .mw-step-pick, .mw-step-change__note { transition: none; } }
`;

// The rules of the skill packs' parts (docs/design/skill-packs/README.md, decided by the user 2026-11-04): the three-way choice under an
// item row's words, a fold inside an item row, the list-and-detail page, buttons inside an alert and a link beside a status mark.
// Settings › Skills serves them (`apps/workbench/src/styles/settings-skills.ts`); the component board draws its samples with them
// (`src/board/catalog-skill-packs.ts`). Every control is an existing one; these rules only place them. The status tones follow the
// README's table: auto and manual only are both settings in use (idle / ready), off is paused (quiet / paused), unavailable with
// something to do in place is hold / unavailable, and unavailable with only uninstall or reinstall left is blocked / blocked, told
// apart by its words as well.
export const SKILL_PACK_STYLES = `
  /* 1 · An item row whose words stack (name, what it is for, its marks) with the three-way choice under them, not at the row's end:
     the choice is the row's one control, and under the words it keeps the same place whatever the name's length. The name wraps
     instead of being cut: a finger has no hover to read a cut name by. */
  .mw-item.mw-item--stack { align-items: flex-start; flex-wrap: wrap; row-gap: 0; padding-block: 10px; }
  .mw-item--stack > .mw-mark { margin-top: 2px; }
  .mw-item.mw-item--stack > span:nth-child(2) { display: grid; gap: 4px; flex: 1 1 0; align-items: start; }
  .mw-item--stack > span:nth-child(2) > small { white-space: normal; text-wrap: pretty; }
  .mw-item.mw-item--stack > span:nth-child(2) > strong { overflow: visible; white-space: normal; text-overflow: clip; overflow-wrap: break-word; line-height: 1.45; }
  .mw-item--stack[data-off] strong { color: var(--muted); }
  /* The choice's own row in the item, indented to the words where there is room. */
  .mw-item > .mw-item__under { display: flex; flex: 1 0 100%; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; margin-top: 8px; padding-left: 44px; }
  .mw-item__under > .mw-alert { flex: 1 1 100%; }
  .mw-item__under .mw-toggle { white-space: nowrap; }

  /* 2 · A fold inside an item row: indented to the words (the 32px mark and the row's 12px gap), its summary a quiet 13px action
     instead of the standalone fold's 12px of room above and below. Its readable name carries the item's name. */
  .mw-item > .mw-item__more { flex: 1 0 100%; min-width: 0; padding: 0 0 0 44px; }
  .mw-item__more > summary { padding: 4px 0; color: var(--muted); font-size: 13px; }
  .mw-item__more > summary:hover { color: var(--ink-soft); }
  .mw-item__more > summary:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
  .mw-item__more .mw-collapsible__body { padding: 4px 0 6px; }
  dl.mw-facts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; margin: 0; max-width: 640px; font-size: 13px; line-height: 1.55; }
  dl.mw-facts dt { color: var(--muted); font-size: 12px; }
  dl.mw-facts dd { min-width: 0; margin: 0 0 8px; color: var(--ink); overflow-wrap: anywhere; }
  dl.mw-facts dd:last-child { margin-bottom: 0; }
  dl.mw-facts code { font-size: 12px; }
  dl.mw-facts ul { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
  dl.mw-facts li { display: flex; flex-wrap: wrap; gap: 2px 10px; }
  dl.mw-facts li > span { color: var(--muted); font-size: 12px; }
  dl.mw-facts blockquote { margin: 0; padding-left: 10px; border-left: 2px solid var(--line); color: var(--ink-soft); }

  /* 4 · Buttons inside an alert: under its words, so the next step reads as the answer to what the alert says. */
  .mw-alert__problems { display: grid; gap: 2px; margin: 4px 0 0; padding-left: 18px; color: var(--ink-soft); }
  .mw-alert__problems code { overflow-wrap: anywhere; }

  /* 5 · A link beside a status mark: one paragraph that starts with the mark, so the mark, its reason and the link share a line
     while they fit and wrap as words when they do not. The link's padding reaches a finger without taking line room. */
  .mw-status-line { margin: 0; min-width: 0; color: var(--ink-soft); font-size: 12px; line-height: 20px; text-wrap: pretty; }
  .mw-status-line > .mw-status { margin-right: 6px; vertical-align: middle; }
  .mw-status-line > .mw-btn--link { --reach: 6px; min-height: 0; margin-left: 6px; padding-block: var(--reach); margin-block: calc(-1 * var(--reach)); font-size: 13px; line-height: 20px; vertical-align: middle; }

  /* 3 · List and detail: the list on the left keeps each entry a list item (a screen reader says "3 of 5") and a real button fills
     it; the detail on the right is everything about one entry. Where the room is narrow it is one side at a time. */
  .mw-list-detail { container: mw-list-detail / inline-size; min-width: 0; }
  .mw-list-detail__body { display: grid; grid-template-columns: minmax(280px, 360px) minmax(0, 1fr); gap: 20px; align-items: start; min-width: 0; }
  .mw-list-detail__list { min-width: 0; }
  .mw-list-detail__list > .mw-items { width: 100%; }
  .mw-item.mw-item--pick { min-height: 0; padding: 0; }
  .mw-item--pick:is(:hover, :focus-within) { background: transparent; }
  .mw-item__pick { appearance: none; display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; min-height: 44px; margin: 0; padding: 6px 8px 6px 10px; border: 0; border-radius: var(--r-row, 10px); background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
  .mw-item__pick:hover { background: var(--nav-hover); }
  .mw-item__pick[aria-current="true"] { background: var(--nav-active); }
  .mw-item__pick:active:not(:disabled) { background: var(--nav-press); }
  .mw-item__pick:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .mw-item__pick > span:nth-child(2) { display: grid; gap: 1px; flex: 1 1 0; min-width: 0; }
  /* The name wraps as it is; the pack it lives in takes one line, cut where room runs out, its whole name on hover. */
  .mw-item__pick > span:nth-child(2) > strong { overflow: visible; white-space: normal; overflow-wrap: break-word; line-height: 1.4; }
  .mw-item__pick > span:nth-child(2) > small { flex: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .mw-item__pick > .mw-item__end { color: inherit; }
  .mw-list-detail__detail { display: grid; gap: 14px; align-content: start; min-width: 0; padding: 4px 4px 4px 24px; }
  .mw-list-detail__detail[hidden] { display: none; }
  /* Only when another entry is chosen; the first view and a reload show the detail at once. */
  .mw-list-detail__detail.is-entering { animation: craft-rise var(--dur-move) var(--ease-quint); }
  .mw-list-detail__detail > header { display: grid; gap: 6px; }
  .mw-list-detail__detail h3 { margin: 0; color: var(--ink); font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.4; overflow-wrap: anywhere; }
  .mw-list-detail__detail h3:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
  .mw-list-detail__detail[data-off] h3 { color: var(--muted); }
  .mw-list-detail__detail > header > p { margin: 0; max-width: 640px; color: var(--ink-soft); font-size: 13px; line-height: 1.55; }
  /* The radios fade by their own .42; their words go muted, as the title does, without a second opacity. */
  .mw-list-detail__detail .mw-radio-group:disabled .mw-check-row { color: var(--muted); }
  .mw-list-detail__used { margin: 0; color: var(--muted); font-size: 12px; }
  .mw-list-detail__detail > .mw-list-detail__back { display: none; justify-self: start; }
  @container mw-list-detail (max-width: 640px) {
    .mw-list-detail__body { grid-template-columns: minmax(0, 1fr); }
    .mw-list-detail__detail { padding: 0; }
    .mw-list-detail:not([data-detail]) .mw-list-detail__detail { display: none; }
    .mw-list-detail[data-detail] .mw-list-detail__list { display: none; }
    .mw-list-detail__detail > .mw-list-detail__back { display: inline-flex; }
  }
  /* A phone's list keeps its room for the names: the glyph, the same for every entry, gives way. */
  @container mw-list-detail (max-width: 480px) {
    .mw-item__pick > .mw-mark { display: none; }
    /* Only here may the status word be cut (its whole word on hover, and in the detail one tap away). */
    .mw-item__pick > .mw-item__end { min-width: 0; max-width: 45%; }
  }
  @media (prefers-reduced-motion: reduce) {
    .mw-list-detail__detail.is-entering { animation: none; }
    .mw-item__pick { transition: none; }
  }
  /* A narrow layout keeps the choice together. Touch targets also include the padded inline link. */
  @media (max-width: 600px), (pointer: coarse) {
    /* On a phone the choice takes the row from the glyph's edge and its three settings share it equally, so a longer word in
       another language narrows the others instead of running past the row. */
    .mw-item > .mw-item__under { padding-left: 0; }
    .mw-item__under > .mw-toggle-group { display: flex; flex: 1 1 100%; min-width: 0; }
    .mw-item__under .mw-toggle { flex: 1 1 0; min-width: 0; min-height: var(--compact-h); padding-inline: 6px; }
    .mw-item__more > summary { min-height: var(--compact-h); padding-block: 0; }
    .mw-status-line > .mw-btn--link { --reach: 12px; }
    .mw-alert__actions .mw-btn, .mw-list-detail__back { min-height: var(--compact-h); }
  }
`;

/** One line for each thing, and the bar that searches and filters them: on every plugin's page, for its lists are made of them. */
export const LIST_PART_STYLES = `
  /* The row is a grid of what it says, what can be done, and the chevron. The part that opens it (the summary) runs under
     all three and leaves the middle one empty: the action sits there, beside the summary and never inside it. The
     <details> itself draws no box, so its summary and what it opens are the row's own cells: an engine that will not lay a
     <details> out as a grid (the desktop shell's WebKit before 18.4) has nothing to refuse. Where what it opens is wrapped
     (::details-content), the wrapper takes the cell instead. */
  .mw-object-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; grid-template-rows: auto auto auto; min-width: 0; border-bottom: 1px solid var(--line); }
  .mw-object-row__fold { display: contents; }
  .mw-object-row__fold::details-content { grid-area: 3 / 1 / 4 / -1; }
  .mw-object-row__head { grid-area: 1 / 1 / 2 / 2; display: flex; align-items: center; min-width: 0; min-height: 60px; padding: 12px 0; box-sizing: border-box; list-style: none; }
  summary.mw-object-row__head { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; cursor: pointer; border-radius: 8px; transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  summary.mw-object-row__head:hover { background: var(--nav-hover); }
  summary.mw-object-row__head::-webkit-details-marker { display: none; }
  summary.mw-object-row__head:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-object-row__main { grid-column: 1; flex: 1; display: flex; align-items: center; gap: 12px; min-width: 0; }
  .mw-object-row__tile { flex: none; width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; overflow: hidden; background: var(--control-fill); color: var(--ink-soft); }
  .mw-object-row__tile :is(svg, img) { width: 16px; height: 16px; }
  .mw-object-row__copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .mw-object-row__copy > strong { overflow: hidden; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
  .mw-object-row__copy > span { overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
  .mw-object-row__state { flex: none; display: inline-flex; align-items: center; gap: 8px; color: var(--ink-soft); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-object-row__state > i { width: 6px; height: 6px; border-radius: 50%; background: var(--line-strong); }
  .mw-object-row__state > svg { flex: none; width: 14px; height: 14px; }
  .mw-object-row__state[data-mw-state] > :is(i, svg:not(.mw-state-ring)) { display: none; }
  .mw-object-row__state[data-tone="success"] > i { background: var(--green); }
  .mw-object-row__state[data-tone="warning"] { color: var(--tone-attention, var(--amber)); }
  .mw-object-row__state[data-tone="danger"] { color: var(--red); font-weight: var(--weight-control, 500); }
  .mw-object-row__action { grid-area: 1 / 2 / 2 / 3; display: flex; align-items: center; gap: 8px; min-height: 60px; margin-left: 12px; }
  .mw-object-row__chevron { grid-column: 3; display: grid; margin-left: 12px; color: var(--faint); transition: transform var(--dur-move) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
  .mw-object-row__chevron svg { width: 14px; height: 14px; }
  summary.mw-object-row__head:hover .mw-object-row__chevron { color: var(--ink-soft); }
  .mw-object-row__fold[open] > summary .mw-object-row__chevron { transform: rotate(90deg); color: var(--ink-soft); }
  .mw-object-row__body { grid-area: 3 / 1 / 4 / -1; min-width: 0; margin: 0 0 0 var(--text-start, 44px); padding: 0 0 12px; }
  .mw-object-row--plain .mw-object-row__body { margin-left: 0; }
  .mw-object-row--alert .mw-object-row__tile { color: var(--red); }

  .mw-kanban { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(200px, 1fr); gap: 12px; overflow-x: auto; padding: 2px 2px 12px; }
  .mw-kanban__column { min-width: 0; padding: 8px; border-radius: 12px; background: var(--surface-soft); transition: background-color var(--dur-hover) var(--ease-quint); }
  .mw-kanban__column[data-over] { background: var(--nav-active); }
  .mw-kanban__column > header { display: flex; align-items: baseline; gap: 8px; padding: 2px 6px 8px; font-size: 13px; }
  .mw-kanban__column > header > :is(span, small) { color: var(--muted); font-size: 12px; }
  .mw-kanban__column > header > small { margin-left: auto; }
  .mw-kanban__column > ul { display: grid; align-content: start; gap: 8px; min-height: 64px; margin: 0; padding: 0; list-style: none; }
  .mw-kanban__card { position: relative; display: grid; gap: 4px; min-width: 0; padding: 10px 12px; border-radius: 8px; background: var(--paper); box-shadow: var(--lift-1); font-size: 13px; overflow-wrap: anywhere; cursor: grab; }
  .mw-kanban__card > span:not(.mw-badge, .mw-status, [data-slot]) { color: var(--muted); font-size: 12px; }
  .mw-kanban__card > :is(.mw-badge, .mw-status) { justify-self: start; }
  .mw-kanban__card[data-held] { z-index: 2; box-shadow: var(--lift-2); cursor: grabbing; pointer-events: none; user-select: none; }

  .mw-list-toolbar { min-width: 0; margin: 0 0 8px; }
  .mw-list-toolbar__main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .mw-list-toolbar__search { flex: 1 1 200px; min-width: 0; display: flex; }
  .mw-list-toolbar__search > * { flex: 1; min-width: 0; }
  .mw-list-toolbar__main > .mw-select-picker { flex: 0 0 auto; width: auto; }
  .mw-list-toolbar__main > .mw-select-picker > .mw-select-picker__trigger { width: auto; min-width: 112px; }
  .mw-list-toolbar__more { position: relative; flex: none; }
  .mw-list-toolbar__more > summary { list-style: none; cursor: pointer; }
  .mw-list-toolbar__more > summary::-webkit-details-marker { display: none; }
  .mw-list-toolbar__more > summary > svg { width: 14px; height: 14px; transition: transform var(--dur-hover) var(--ease-quint); }
  .mw-list-toolbar__more[open] > summary { color: var(--ink); background: var(--nav-active); }
  .mw-list-toolbar__more[open] > summary > svg { transform: rotate(180deg); }
  .mw-list-toolbar__more-body { position: absolute; right: 0; top: calc(100% + 4px); z-index: 20; min-width: 220px; display: grid; gap: 8px; padding: 8px; border-radius: 12px; background: var(--popover, var(--paper)); box-shadow: var(--lift-3); }
  .mw-list-toolbar__end { flex: none; margin-left: auto; display: flex; align-items: center; gap: 8px; }
  @media (max-width: 600px) {
    /* No room beside the name: the state goes under it, and the action takes its own line between the head and what it opens. */
    .mw-object-row__main { flex-wrap: wrap; }
    .mw-object-row__copy { flex-basis: calc(100% - 44px); }
    .mw-object-row:not(.mw-object-row--plain) .mw-object-row__state { margin-left: 44px; }
    .mw-object-row__action { grid-area: 2 / 1 / 3 / -1; flex-wrap: wrap; min-height: 0; margin: -4px 0 12px 44px; }
    .mw-object-row--plain > .mw-object-row__action { margin-left: 0; }
    .mw-object-row__body { margin-left: 0; }
    .mw-list-toolbar__more-body { left: 0; right: auto; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-object-row__chevron, .mw-list-toolbar__more > summary > svg { transition: none; } }
  /* A title over a set of rows, on a settings page and on a plugin's. */
  .mw-settings-section { min-width: 0; margin: 32px 0 0; padding: 0; border: 0; background: none; }
  .mw-settings-section[hidden] { display: none; }
  .mw-settings-section__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; margin: 0 0 8px; }
  .mw-settings-section__head > .mw-btn { flex: none; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .mw-settings-section__head > h2 { min-width: 0; margin: 0; color: var(--ink); font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.01em; }
  /* A group is its rows: the title, the space and the hairlines between rows hold it (decision 110 ⑦). Nothing in it is cut, so a row's
     menu can stand past the group. The last hairline goes under a pixel of the ground instead. The last thing shown, that is: a
     message kept hidden at the end of the group (an error that has not happened) or a template is not it. The rule weighs what
     a plain last-child rule weighed, so a page's own margin on its last block still wins as it did. */
  .mw-settings-section__rows { display: flow-root; min-width: 0; }
  .mw-settings-section__rows::after { content: ""; display: block; position: relative; height: 1px; background: var(--page); }
  .mw-settings-section__rows > :not([hidden], template, :empty):where(:not(:has(~ :not([hidden], template, :empty)))) { margin-bottom: -1px; }
`;

/**
 * The rows of a settings document (the SDK's `renderSettingsSection`, `renderSettingRow`, `renderObjectRow`, `renderQuestionList`,
 * `renderListToolbar`; specs/screen-polish/p5-settings.md). Every settings page is the same thing: a title, then one card of rows, one
 * control to a row. Both rows that open are `<details>`: an object row folds on the shared clock (`DISCLOSURE_STYLES`), and what
 * a setting row opens onto rises in without a height animation (`craft-rise`), as the plan's motion table has it.
 * The component board's 设置的行 section is their specimen. They are the only setting rows there are: a page that needs a row of
 * another shape (a folder, a role, a project's permit) gives it its own class and borrows none of these.
 */
export const SETTINGS_DOCUMENT_STYLES = `${LIST_PART_STYLES}
  /* The host and plugin frames both load this sheet. A frame's viewport is just its column. */
  :is(.project-preferences-page, .settings-stage) :is(.settings-page-heading, .settings-heading, .guidance-page-header) { max-width: none; margin: 0 0 24px; padding: 0; border: 0; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-page-heading, .settings-heading, .guidance-page-header) h1 { margin: 0; font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.3; letter-spacing: -.02em; }
  :is(.project-preferences-page, .settings-stage) :is(.settings-page-heading, .settings-heading, .guidance-page-header) p { max-width: 72ch; margin: 4px 0 0; font-size: 13px; line-height: 1.5; color: var(--muted); }
  :is(.project-preferences-page, .settings-stage) .settings-heading-title { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 32px; }
  @container plugin-stage (max-width: 480px) {
    .project-preferences-page .settings-heading h1 { font-size: 20px; }
  }
  :is(.settings-page-heading, .settings-heading) + .mw-settings-section, .settings-heading + div > .mw-settings-section:first-child { margin-top: 0; }
  .mw-settings-section__note { margin: 0; padding: 16px 0; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 12px; line-height: 1.5; }
  /* What a card holds that is not a row (a form, a group under its own small heading): ruled off like a row, on the note's padding. */
  .mw-settings-section__block { min-width: 0; margin: 0; padding: 16px 0; border-bottom: 1px solid var(--line); color: var(--ink-soft); font-size: 13px; line-height: 1.5; }

  .mw-setting-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; min-width: 0; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); box-sizing: border-box; }
  label.mw-setting-row { cursor: pointer; }
  /* A path or an id in the sentence breaks where it has to, so it never runs past the card. */
  .mw-setting-row__copy { flex: 1 1 200px; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; overflow-wrap: anywhere; }
  .mw-setting-row__copy > strong { color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.4; }
  .mw-setting-row__copy > span:empty { display: none; }
  .mw-setting-row__copy > span { color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.5; }
  .mw-setting-row__control { flex: none; max-width: 100%; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; color: var(--ink-soft); font-size: 13px; font-variant-numeric: tabular-nums; }
  .mw-setting-row[aria-disabled="true"] .mw-setting-row__copy > strong { color: var(--muted); }
  /* A row that opens a choice in place: while open the row keeps no line, the opened part closes the pair. */
  .mw-setting-fold { min-width: 0; }
  .mw-setting-fold > summary { list-style: none; cursor: pointer; transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-setting-fold > summary:hover { background: var(--nav-hover); margin-inline: -4px; padding-inline: 4px; border-radius: 8px; border-bottom-color: transparent; }
  .mw-setting-fold > summary::-webkit-details-marker { display: none; }
  .mw-setting-fold > summary:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-setting-fold[open] > summary { border-bottom-color: transparent; }
  .mw-setting-fold__label > svg { width: 14px; height: 14px; transition: transform var(--dur-hover) var(--ease-quint); }
  .mw-setting-fold[open] > summary .mw-setting-fold__label > svg { transform: rotate(180deg); }
  .mw-setting-fold[open] > .mw-setting-open { animation: craft-rise var(--dur-move) var(--ease-quint); }
  /* A control keeps its own width, so several sit on one line instead of each taking the row. */
  .mw-setting-row__control > :is(input[type=text], input[type=search]) { width: 220px; }
  .mw-setting-row__control > input[type=number] { width: 120px; }
  /* Keep a short selector beside its label. When it wraps, its second line still reaches the value edge. */
  .mw-setting-row:has(> .mw-setting-row__control > :is(select, .mw-select-picker)) > .mw-setting-row__copy { flex-basis: 124px; }
  .mw-setting-row__control:has(> :is(select, .mw-select-picker)) { flex-grow: 1; }
  .mw-setting-row__control > :is(select, .mw-select-picker) { width: auto; max-width: 100%; flex: 0 0 auto; }
  .mw-setting-row__control > .mw-select-picker > .mw-select-picker__trigger { width: auto; min-width: 112px; }
  .mw-setting-row--sub { min-height: 36px; padding: 4px 0; border-bottom: 0; }
  .mw-setting-row--sub .mw-setting-row__copy > strong { color: var(--ink-soft); font-weight: 400; }
  .mw-setting-list { list-style: none; margin: 0; padding: 0; }
  .mw-setting-list > li { border-bottom: 1px solid var(--line); }
  .mw-setting-list > li > .mw-setting-row { border-bottom: 0; }
  .mw-setting-list > li > .mw-setting-row--sub { padding-bottom: 8px; }
  .mw-settings-subhead { margin: 0; padding: 16px 0 8px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  :is(.mw-settings-section__note, .mw-settings-section__block):empty { display: none; }
  .mw-setting-open { padding: 0 0 12px; border-bottom: 1px solid var(--line); }
  .mw-setting-open__actions { display: flex; justify-content: flex-end; padding-top: 8px; }
  .mw-setting-open > .mw-choice-group { padding-bottom: 8px; }
  .mw-setting-open .mw-choice-group { gap: 8px; }
  .mw-setting-open .mw-choice { min-width: 0; min-height: 32px; gap: 8px; font-size: 12px; background: var(--control-fill); box-shadow: none; }
  .mw-setting-open .mw-choice:hover:not([aria-pressed="true"]) { background: var(--nav-hover); box-shadow: none; }
  .mw-setting-open .mw-choice[aria-pressed="true"] { background: var(--action); color: var(--action-ink); }
  .mw-setting-open .mw-choice:not([aria-pressed="true"]) .mw-choice__check { display: none; }
  .mw-setting-open .mw-choice__check { order: -1; }


  .mw-question-list { margin: 0; display: grid; }
  .mw-question { display: grid; grid-template-columns: 96px minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 36px; }
  .mw-question > dt { color: var(--muted); font-size: 12px; }
  .mw-question > dd { min-width: 0; margin: 0; color: var(--ink); font-size: 13px; line-height: 1.5; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .mw-question > dd code { color: var(--ink-soft); font: 12px/1.5 var(--font-mono, ui-monospace, monospace); }
  .mw-question__action { display: flex; align-items: center; gap: 8px; }

  .mw-setting-open > .mw-list-toolbar { margin: 0 0 4px; }
  .mw-list-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 12px; min-width: 0; padding: 12px 0; border-bottom: 1px solid var(--line); }

  @media (max-width: 600px) {
    .mw-question { grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; padding: 8px 0; }
    .mw-question > dt { grid-column: 1 / -1; }
    .mw-list-row { grid-template-columns: minmax(0, 1fr); }
  }
  /* A choice is a finger's target on a phone (DESIGN.md: 44px). */
  @media (max-width: 760px), (pointer: coarse) {
    .mw-setting-open .mw-choice { min-height: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .mw-setting-fold__label > svg { transition: none; }
    .mw-setting-fold[open] > .mw-setting-open { animation: none; }
  }
`;

/**
 * The source ladder (docs/design/role-scope/README.md「组件板新增」, batch 36): `renderSourceLadder` of the SDK's /ui. It lays a
 * setting's layers out nearest first; the one in use is lifted, the ones not in use stay readable but quiet, empty layers are dashed
 * slots and a switched-off layer is struck through. Served in the Workbench and settings sheets; its specimen is on the board
 * (#source-ladder). The quiet note beside it (`renderNote`, `.mw-note`) is a primitive (styles/primitives.ts).
 */
export const SOURCE_LADDER_STYLES = `
  /* The ladder is its own container: it folds to two columns by the room it is given (a narrow pane or side), not by the window. */
  .mw-source-ladder { container: mw-source-ladder / inline-size; display: flex; flex-wrap: wrap; align-items: stretch; gap: 4px; min-width: 0; margin: 0; padding: 0; list-style: none; }
  .mw-source-ladder__layer { position: relative; display: grid; gap: 2px; min-width: 0; padding: 6px 10px; border: 1px solid transparent; border-radius: var(--r-control); font-size: 12px;
    transition: background var(--dur-moment) var(--ease-standard), box-shadow var(--dur-moment) var(--ease-standard), border-color var(--dur-moment) var(--ease-standard); }
  .mw-source-ladder__layer + .mw-source-ladder__layer { margin-left: 14px; }
  .mw-source-ladder__layer + .mw-source-ladder__layer::before { content: ""; position: absolute; left: -12px; top: 50%; width: 8px; height: 8px;
    border-top: 1.5px solid var(--line-strong); border-right: 1.5px solid var(--line-strong); transform: translateY(-50%) rotate(45deg); }
  .mw-source-ladder__name { min-width: 0; overflow: hidden; color: var(--muted); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; }
  .mw-source-ladder__value { min-width: 0; overflow: hidden; color: var(--ink-soft); font-weight: var(--weight-control); white-space: nowrap; text-overflow: ellipsis; }
  .mw-source-ladder__layer.is-on { background: var(--paper); border-color: var(--line); box-shadow: var(--lift-1); }
  .mw-source-ladder__layer.is-on .mw-source-ladder__name { color: var(--accent-strong); }
  .mw-source-ladder__layer.is-on .mw-source-ladder__value { color: var(--ink); }
  .mw-source-ladder__layer.is-under .mw-source-ladder__value { color: var(--muted); }
  .mw-source-ladder__layer.is-empty, .mw-source-ladder__layer.is-off { border: 1px dashed var(--line-strong); }
  .mw-source-ladder__layer.is-empty .mw-source-ladder__value { color: var(--faint); font-weight: inherit; }
  .mw-source-ladder__layer.is-off .mw-source-ladder__value { color: var(--faint); text-decoration: line-through; }
  @container mw-source-ladder (max-width: 479px) {
    .mw-source-ladder__layer { flex: 1 1 calc(50% - 2px); }
    .mw-source-ladder__layer + .mw-source-ladder__layer { margin-left: 0; }
    .mw-source-ladder__layer + .mw-source-ladder__layer::before { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-source-ladder__layer { transition: none; } }
  /* Forced colours drop the lift and the background: the layer in use keeps a heavier system-coloured edge instead. */
  @media (forced-colors: active) { .mw-source-ladder__layer.is-on { border: 2px solid Highlight; } }

`;

/**
 * Syntax highlighting token colours derived from the active theme's CSS tokens,
 * shared by both the workbench shell (Assistant code blocks) and framed plugins (plugin-base sheet).
 */
export const CODE_TOKEN_STYLES = `
.tok-comment { color:var(--faint); font-style:italic; }
.tok-string, .tok-inserted { color:var(--green); }
.tok-number, .tok-attribute { color:var(--amber); }
.tok-keyword, .tok-tag { color:var(--blue-dark,var(--blue)); }
.tok-keyword { font-weight:500; }
.tok-type { color:color-mix(in srgb,var(--green) 55%,var(--blue)); }
.tok-function { color:var(--accent-strong); }
.tok-property { color:color-mix(in srgb,var(--blue) 70%,var(--ink)); }
.tok-operator, .tok-meta { color:var(--muted); }
.tok-deleted { color:var(--red); }
`;

// The SDK's diff view (packages/plugin-sdk/src/diff-view.ts) is markup every page may place; its rules are the host page's,
// under the SDK's own `mw-` namespace, so a plugin that draws a comparison needs no sheet of its own (PG-070). One row
// geometry for every comparison (specs/visual-ui-experience §code-diff, VUX-33): the number columns are as wide as the longest
// number in the list (`--diff-digits`, written by the renderer), the rows are one grid as wide as the longest line so their
// tint reaches the end of a horizontal scroll, and the numbers stay put while the code scrolls under them. Side by side has a
// number and a code column per side and wraps instead of scrolling, so both halves stay level.
export const DIFF_VIEW_STYLES = `
/* What is compared is named once above its rows: the file, where its content is held, how much changed, and the page's own controls. */
.mw-diff {
  .mw-diff-rows, .mw-diff-files, .mw-diff-notices { list-style:none; }
  .mw-diff-source, .mw-diff-split code { overflow-wrap:anywhere; }
  .mw-diff-sign, .mw-diff-before, .mw-diff-after { user-select:none; }
  .mw-diff-sides, .mw-diff-tools, .mw-diff-files li, .mw-diff-files button, .mw-diff-fold button { display:flex; align-items:center; gap:8px; }
  /* Cut at the front: the file's own name is at the end. */
  .mw-diff-path { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; direction:rtl; text-align:left; font:12px/1.5 var(--font-mono); }
  .mw-diff-sides { flex-wrap:wrap; margin:0 0 12px; }
  .mw-diff-sides:has(.mw-diff-tools > .mw-toggle-group:not([hidden])) { position:sticky; top:0; z-index:2; background:var(--paper); }
  .mw-diff-about {
    flex:1 1 9rem; min-width:0;
    .mw-diff-path { margin:0; color:var(--ink); font-size:13px; font-weight:600; }
  }
  .mw-diff-source { margin:2px 0 0; color:var(--muted); font-size:12px; line-height:1.5; }
  .mw-diff-rows {
    --diff-num:calc(var(--diff-digits,3) * 1ch + 16px); --diff-bg:var(--surface-soft); display:grid; grid:auto/minmax(max-content,1fr); align-content:start; padding:8px 0; overflow:auto; border:1px solid var(--line); border-radius:var(--r-card); background:var(--diff-bg); font:12px/1.75 var(--font-mono); tab-size:var(--code-tab);
    li { --diff-tint:transparent; display:grid; grid:auto/var(--diff-num) var(--diff-num) minmax(max-content,1fr); background:var(--diff-tint); }
    &:not(.mw-diff-split) > li { contain-intrinsic-size:auto none auto 1lh; }
    &[data-diff-sized] { display:block; > li { min-width:var(--diff-width); &:not([data-diff-measure]) { content-visibility:auto; } } }
    code { padding:0 16px 0 8px; font:inherit; white-space:pre; }
    [data-kind=insert] { --diff-tint:color-mix(in srgb,var(--green) 9%,transparent); }
    [data-kind=delete] { --diff-tint:color-mix(in srgb,var(--red) 9%,transparent); }
    [data-kind=blank] { --diff-tint:color-mix(in srgb,var(--ink) 3%,transparent); }
    &:not(.mw-diff-split) .mw-diff-after { left:var(--diff-num); }
    li.mw-diff-fold { display:block; padding:0; }
  }
  [data-diff-measure] > code { justify-self:start; }
  .mw-diff-files {
    display:grid; gap:6px; margin:0 0 12px; padding:0;
    li {
      --diff-file:var(--accent); position:relative; min-width:0; padding:0 8px 0 14px; border-radius:var(--radius-item); background:var(--paper); box-shadow:var(--lift-1); transition:background-color var(--dur-hover) var(--ease-quint);
      &::before { content:""; position:absolute; inset:9px auto 9px 6px; width:3px; border-radius:2px; background:var(--diff-file); }
      &:hover { background:var(--surface-soft); }
      &:has(> [aria-current=true]) { background:var(--nav-active); box-shadow:none; }
    }
    [data-kind=added] { --diff-file:var(--green); }
    [data-kind=deleted] { --diff-file:var(--red); }
    button {
      flex:1; gap:6px; min-width:0; min-height:34px; padding:0; border:0; background:none; color:var(--ink); font:inherit; font-size:13px; text-align:left; cursor:pointer;
      &:focus-visible { outline:var(--focus-stroke); outline-offset:2px; border-radius:6px; }
    }
    .mw-diff-path { flex:1; min-width:0; }
  }
  .mw-diff-file-n { flex:none; color:var(--faint); }
  .mw-diff-counts {
    display:flex; flex:none; gap:4px; font:11px/18px var(--font-mono);
    span { padding:0 6px; border-radius:6px; }
    [data-sign=insert] { background:color-mix(in srgb,var(--green) 12%,transparent); color:var(--green); }
    [data-sign=delete] { background:color-mix(in srgb,var(--red) 10%,transparent); color:var(--red); }
  }
  .mw-diff-notices {
    display:flex; flex-wrap:wrap; gap:6px; margin:0 0 10px; padding:0; font-size:12px; line-height:1.65; color:var(--ink-soft);
    li { padding:1px 8px; border-radius:6px; background:color-mix(in srgb,var(--amber) 11%,transparent); }
  }
  .mw-diff-sign { display:inline-block; width:2ch; }
  .mw-diff-before,.mw-diff-after { position:sticky; left:0; z-index:1; padding:0 8px; background:linear-gradient(var(--diff-tint),var(--diff-tint)) var(--diff-bg); color:var(--muted); text-align:right; white-space:nowrap; }
  .mw-diff-split {
    grid:auto/minmax(0,1fr);
    li { grid:auto/var(--diff-num) minmax(0,1fr) var(--diff-num) minmax(0,1fr); }
    code { min-width:0; background:var(--diff-tint); white-space:pre-wrap; }
    .mw-diff-before,.mw-diff-after { position:static; }
    .mw-diff-after { border-left:1px solid var(--line); }
  }
  .mw-diff-fold {
    button {
      width:100%; min-height:26px; padding:4px 12px; border:0; background:var(--control-fill); color:var(--muted); font:inherit; font-size:12px; cursor:pointer;
      &:hover { background:var(--nav-hover); color:var(--ink); }
    }
    svg { width:12px; height:12px; }
  }
  .mw-diff-rows, .mw-diff-file-n, .mw-diff-counts { font-variant-numeric:tabular-nums; }
}
/* With room for it, the files of a change stand beside the one being read. */
@container plugin-stage (min-width:1000px) {
  .mw-diff:has(> .mw-diff-files) {
    display:grid; grid-template:auto auto 1fr / 260px minmax(0,1fr); column-gap:16px; align-items:start;
    > * { grid-column:2; }
    > .mw-diff-files { grid-column:1; grid-row:1 / span 3; }
  }
}
`;

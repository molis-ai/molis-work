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
    display: grid; place-items: center; width: 30px; height: 30px; padding: 0; flex: none; margin-left: -8px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer;
    &:hover { background: var(--nav-hover); color: var(--ink); }
    svg { width: 16px; height: 16px; transform: rotate(180deg); }
  }
  .plugin-stage-detail-bar {
    &, > .mw-detail-kicker, > .plugin-stage-about { display: flex; align-items: center; gap: 8px; }
    flex: none; min-height: 48px; padding: 8px 16px 8px 24px;
    > .mw-detail-kicker { margin: 0; flex: 1; min-width: 0; flex-wrap: wrap; }
    /* What is open and how it stands (title, status, place). It takes the same share of the bar whatever is in it, so a status word
       changing or the place arriving late never moves or wraps the buttons after it. */
    > .plugin-stage-about { container: stage-about / inline-size; flex: 1 1 14rem; min-height: 26px; }
    h1 { margin: 0; flex: 1; font-size: 13px; font-weight: var(--weight-title, 600); line-height: 1.3; }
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
  }
  .plugin-stage-detail-bar h1 { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @container plugin-stage (max-width: 560px) { .plugin-stage-detail-bar { padding: 8px 12px 8px 16px; gap: 6px; } }
  ${SCROLL_SEAM_STYLES}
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

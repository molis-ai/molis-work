/**
 * The task board, the record tabs and path, and a record's own steps and command (SDK `ui/task-board.ts`). Only words and one
 * column of marks: a finished line goes quiet, one under way is ink, what waits for the person has the one amber dot, and what
 * has not started is quiet with no mark. Nothing here has a frame or a ground of its own. `task-board` style feature.
 */
export const TASK_BOARD_STYLES = `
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
    &:is([data-state="running"], [data-state="waiting"], [data-state="failed"], [data-state="checking"], [data-state="held"]) { color: var(--ink); }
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
  .mw-task-line[data-state="waiting"] > .mw-task-line__note { color: var(--amber); }
  .mw-task-line[data-state="failed"] > .mw-task-line__note { color: var(--red); }

  .mw-task-mark {
    --mark-tone: var(--ink);
    position: relative; flex: none; display: grid; place-items: center; width: 16px; height: 16px; color: var(--muted);
    &[data-tone="purple"] { --mark-tone: var(--hue-purple); }
    &[data-tone="mint"] { --mark-tone: var(--hue-mint); }
    &[data-tone="blue"] { --mark-tone: var(--hue-blue); }
    &[data-tone="pink"] { --mark-tone: var(--hue-pink); }
    &[data-tone="orange"] { --mark-tone: var(--hue-orange); }
    svg { width: 11px; height: 11px; }
    &:is([data-state="running"], [data-state="held"], [data-state="checking"])::before { content: ""; position: absolute; inset: 0; box-sizing: border-box; border-radius: 50%; border: 1.4px solid color-mix(in srgb, var(--mark-tone) 22%, transparent); }
    &[data-state="running"] { color: color-mix(in srgb, var(--mark-tone) 84%, var(--ink)); svg { width: 9px; height: 9px; } }
    &[data-state="running"]:not([data-still])::before {
      border-top-color: var(--mark-tone);
      /* A slow revolution on the running leaf. The mark stays legible without motion. */
      @media (prefers-reduced-motion: no-preference) {
        animation: mw-task-spin calc(3 * var(--dur-moment)) var(--ease-quint) infinite;
      }
    }
    &[data-state="running"]:empty::before, &[data-state="held"]:empty::before, &[data-state="checking"]::before { inset: 2px; }
    &[data-state="held"] { --mark-tone: var(--faint); svg { width: 9px; height: 9px; } }
    &[data-state="checking"]::before { border-style: dashed; border-color: var(--muted); }
    &[data-state="waiting"]::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
    &[data-state="failed"] { color: var(--red); }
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
  @media (pointer: coarse) { .mw-task-line { min-height: 44px; } .mw-record-tab, .mw-task-glance { min-height: 44px; } .mw-record-tab > .mw-record-tab__close { width: 44px; height: 44px; } .mw-record-path button:not(.mw-btn) { min-height: 44px; min-width: 44px; } }
  @media (prefers-reduced-motion: reduce) { .mw-task-line, .mw-task-glance > svg { transition: none; } }
`;

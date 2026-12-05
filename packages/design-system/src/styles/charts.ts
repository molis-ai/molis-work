/** Data charts: a trend of one or two series with an optional reference, and a whole divided into shares. */
export const CHART_STYLES = `
  .mw-chart {
    display: grid; gap: 10px; margin: 0; inline-size: min(100%, 520px); padding: 16px;
    border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); color: var(--ink);
    > figcaption { font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); }
  }
  .mw-chart__legend {
    display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; padding: 0; list-style: none; color: var(--ink-soft); font-size: 12px; line-height: 18px;
    li { display: flex; align-items: center; gap: 6px; min-inline-size: 0; white-space: nowrap; }
    strong { color: var(--ink); font-weight: var(--weight-control, 500); font-variant-numeric: tabular-nums; }
  }
  .mw-chart__key { flex: none; inline-size: 18px; block-size: 2px; overflow: visible; line { stroke: inherit; stroke-dasharray: inherit; stroke-width: 2; } }
  .mw-chart__plot { position: relative; block-size: 120px; svg { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; overflow: visible; } }
  .mw-chart__line { fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .mw-chart__line--1 { stroke: var(--accent); }
  .mw-chart__line--2 { stroke: var(--muted); stroke-dasharray: 5 4; }
  .mw-chart__ref { stroke: var(--ink-soft); stroke-width: 1; stroke-dasharray: 2 3; vector-effect: non-scaling-stroke; }
  .mw-chart__over { position: absolute; inline-size: 7px; block-size: 7px; margin: -3.5px 0 0 -3.5px; border-radius: 50%; background: var(--red); box-shadow: 0 0 0 2px var(--paper); }
  .mw-chart__axis { display: flex; justify-content: space-between; gap: 12px; color: var(--muted); font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-share__total { margin: 0; color: var(--ink-soft); font-size: 12px; line-height: 18px; }
  .mw-share__bar { display: flex; gap: 2px; block-size: 12px; border-radius: 6px; overflow: hidden; }
  .mw-share__seg { flex: 0 0 0; min-inline-size: 3px; }
  .mw-share__seg--1 { background: var(--hue-blue-fill); }
  .mw-share__seg--2 { background: var(--hue-mint-fill); }
  .mw-share__seg--3 { background: var(--hue-yellow-fill); }
  .mw-share__seg--4 { background: var(--hue-purple-fill); }
  .mw-share__seg--5 { background: var(--hue-gray-fill); }
  .mw-share__rows {
    display: grid; gap: 0; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px;
    li { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto 56px; gap: 10px; align-items: center; padding: 6px 0; }
    li + li { border-block-start: 1px solid var(--line); }
    li > span:nth-child(2) { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li > .mw-num { color: var(--ink-soft); white-space: nowrap; }
    li > strong { color: var(--ink); font-weight: var(--weight-control, 500); text-align: end; white-space: nowrap; }
  }
  .mw-share__key { inline-size: 10px; block-size: 10px; border-radius: 3px; min-inline-size: 0; flex: none; }
`;

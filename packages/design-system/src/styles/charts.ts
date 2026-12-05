/**
 * Data charts (DESIGN「Data charts」): flat and in one ink. A chart has no frame; its caption is the conclusion. The one
 * figure a page leads with is the largest type the product has. No gradient, glow or coloured shadow anywhere.
 */
export const CHART_STYLES = `
  .mw-chart {
    display: grid; gap: 10px; margin: 0; inline-size: min(100%, 520px); color: var(--ink);
    > figcaption { font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); }
  }
  .mw-chart__legend {
    display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: 12px; line-height: 18px;
    li { display: flex; align-items: center; gap: 6px; min-inline-size: 0; white-space: nowrap; }
    strong { color: var(--ink); font-weight: var(--weight-control, 500); font-variant-numeric: tabular-nums; }
  }
  .mw-chart__key { flex: none; inline-size: 18px; block-size: 2px; overflow: visible; line { stroke: inherit; stroke-dasharray: inherit; stroke-width: 2; } }
  .mw-chart__plot { position: relative; block-size: 132px; box-shadow: inset 0 -1px 0 var(--line-strong); svg { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; overflow: visible; } }
  .mw-chart__line { fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .mw-chart__line--1 { stroke: var(--ink); }
  .mw-chart__line--2 { stroke: var(--muted); stroke-width: 1.25; stroke-dasharray: 4 4; }
  .mw-chart__ref { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 1 3; vector-effect: non-scaling-stroke; }
  .mw-chart__over { position: absolute; inline-size: 7px; block-size: 7px; margin: -3.5px 0 0 -3.5px; border-radius: 50%; background: var(--red); box-shadow: 0 0 0 2px var(--paper); }
  .mw-chart__axis { display: flex; justify-content: space-between; gap: 12px; color: var(--muted); font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .mw-figure {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; color: var(--ink); font-size: 13px; line-height: 20px;
    > strong { font-size: 56px; line-height: 56px; font-weight: var(--weight-title, 600); letter-spacing: -.045em; }
    > span { font-weight: var(--weight-control, 500); }
  }
  .mw-figure__change { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400) !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-figure__change i { margin-inline-end: 2px; font-style: normal; font-weight: var(--weight-title, 600); }
  .mw-figure__change[data-good="true"] i { color: var(--green); }
  .mw-figure__change[data-good="false"] i { color: var(--red); }

  .mw-columns__key { flex: none; inline-size: 8px; block-size: 10px; border-radius: 4px 4px 0 0; background: var(--ink); }
  .mw-columns__key--compare { inline-size: 14px; block-size: 2px; border-radius: 0; background: var(--muted); }
  .mw-columns__plot { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); margin: 20px 0 0; padding: 0; list-style: none; }
  .mw-columns__plot > li { display: grid; justify-items: center; gap: 6px; min-inline-size: 0; outline: none; }
  .mw-columns__track { position: relative; display: flex; align-items: flex-end; justify-content: center; inline-size: 100%; block-size: 168px; box-shadow: inset 0 -1px 0 var(--line-strong); }
  .mw-columns__bar {
    position: relative; inline-size: 20px; min-block-size: 2px; border-radius: 4px 4px 0 0;
    background: color-mix(in srgb, var(--ink) 13%, var(--paper)); transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .mw-columns__plot > li[data-current="true"] .mw-columns__bar { background: var(--ink); }
  .mw-columns__plot > li:is(:hover, :focus-visible) .mw-columns__bar { background: var(--accent); }
  .mw-columns__plot > li:focus-visible .mw-columns__track { outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: 2px; border-radius: 4px; }
  .mw-columns__compare { position: absolute; inset-inline: calc(50% - 15px); block-size: 2px; margin-block-end: -1px; border-radius: 1px; background: var(--muted); pointer-events: none; }
  .mw-columns__value {
    position: absolute; inset-block-end: calc(100% + 6px); inset-inline-start: 50%; translate: -50% 0; display: grid; justify-items: center;
    color: var(--ink); font-size: 12px; line-height: 16px; font-weight: var(--weight-title, 600); white-space: nowrap;
    opacity: 0; transition: opacity var(--dur-reveal, 90ms) var(--ease-reveal, ease-out);
    small { display: none; color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  }
  .mw-columns__plot > li:is([data-current="true"], [data-peak="true"], :hover, :focus-visible) .mw-columns__value { opacity: 1; }
  @media (hover: none) { .mw-columns__value { opacity: 1; } }
  .mw-columns__plot > li:is(:hover, :focus) .mw-columns__value { z-index: 1; padding: 2px 6px; border-radius: var(--r-tag, 6px); background: var(--paper); small { display: block; } }
  .mw-columns__label { color: var(--muted); font-size: 12px; line-height: 16px; white-space: nowrap; }
  .mw-columns__plot > li[data-current="true"] .mw-columns__label { color: var(--ink); font-weight: var(--weight-title, 600); }

  .mw-spark { inline-size: 80px; block-size: 24px; flex: none; overflow: visible; }
  .mw-spark polyline { fill: none; stroke: var(--ink); stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .mw-spark circle { fill: var(--ink); stroke: var(--paper); stroke-width: 1.5; }

  .mw-heat { inline-size: fit-content; max-inline-size: 100%; }
  .mw-heat__grid { display: grid; grid-template-columns: max-content repeat(var(--mw-heat-columns, 12), 16px); grid-auto-rows: 16px; gap: 3px; color: var(--muted); font-size: 12px; line-height: 16px; }
  .mw-heat__label { grid-column: 1; padding-inline-end: 5px; white-space: nowrap; }
  .mw-heat__grid i { border-radius: 4px; background: color-mix(in srgb, var(--ink) 6%, var(--paper)); }
  .mw-heat__grid i[data-level="1"] { background: color-mix(in srgb, var(--ink) 22%, var(--paper)); }
  .mw-heat__grid i[data-level="2"] { background: color-mix(in srgb, var(--ink) 42%, var(--paper)); }
  .mw-heat__grid i[data-level="3"] { background: color-mix(in srgb, var(--ink) 64%, var(--paper)); }
  .mw-heat__grid i[data-level="4"] { background: color-mix(in srgb, var(--ink) 88%, var(--paper)); }
  .mw-heat__grid i:hover { outline: 1.5px solid var(--accent); outline-offset: 1px; }

  .mw-share__total { margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-share__bar { display: flex; gap: 2px; block-size: 8px; }
  .mw-share__seg { flex: 0 0 0; min-inline-size: 3px; border-radius: 4px; }
  .mw-share__seg--1 { background: var(--ink); }
  .mw-share__seg--2 { background: color-mix(in srgb, var(--ink) 58%, var(--paper)); }
  .mw-share__seg--3 { background: color-mix(in srgb, var(--ink) 36%, var(--paper)); }
  .mw-share__seg--4 { background: color-mix(in srgb, var(--ink) 20%, var(--paper)); }
  .mw-share__seg--5 { background: color-mix(in srgb, var(--ink) 10%, var(--paper)); }
  .mw-share__rows {
    display: grid; gap: 0; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px;
    li { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto 44px; gap: 10px; align-items: center; min-block-size: 36px; }
    li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
    li > span:nth-child(2) { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li > .mw-num { color: var(--ink); font-weight: var(--weight-control, 500); white-space: nowrap; }
    li > strong { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); text-align: end; white-space: nowrap; }
  }
  .mw-share__key { inline-size: 8px; block-size: 8px; border-radius: 50%; min-inline-size: 0; flex: none; }
`;

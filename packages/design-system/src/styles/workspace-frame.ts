/** The round keys on the work line share a surface, glyph size and keyboard focus. */
export const BAR_CIRCLE = `
    position: relative; flex: none; display: grid; place-items: center; width: var(--bar-circle-size, 38px); height: var(--bar-circle-size, 38px); margin: 0; padding: 0; border: 0; border-radius: 50%; background: var(--paper); color: var(--ink-soft); box-shadow: var(--lift-1); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &:is(:hover, [aria-expanded="true"]):not(:disabled) { background: var(--rail); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
`;

/**
 * The parts of the workbench's frame (decision 101): the text directory, the right column, the circles, the input and the tools
 * at its foot. They are told apart by space and by the four heights a skin writes, never by a line or a grey ground.
 */
export const WORKSPACE_FRAME_STYLES = `
  .mw-text-dir {
    display: flex; flex-direction: column; gap: 20px; min-width: 0; padding: 8px 12px 24px 26px; box-sizing: border-box; font-size: 13px;
    section { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
    button { position: relative; display: inline-flex; align-items: center; max-width: 100%; margin: 0; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--muted); font: inherit; text-align: start; cursor: pointer; transition: color var(--dur-hover) var(--ease-quint); }
    button > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    button:is(:hover, :focus-visible, [aria-current]), .mw-text-dir__group { color: var(--ink); }
    [aria-current] { font-weight: var(--weight-control, 500); }
    [aria-current]::before { content: ""; position: absolute; inset-inline-start: -12px; top: 50%; width: 5px; height: 5px; margin-top: -2.5px; border-radius: 50%; background: var(--accent); }
  }
  /* A group's items stand in under its name, past the glyph (14 + 7); those under a heading one step further. The dot of the current one keeps to its own row. */
  .mw-text-dir section > .mw-text-dir__group ~ * { --in: 21px; margin-inline-start: var(--in); max-width: calc(100% - var(--in)); }
  .mw-text-dir section > .mw-text-dir__heading ~ :is(.mw-text-dir__row, .mw-text-dir__line):not([data-whole]) { --in: 33px; }
  .mw-text-dir .mw-text-dir__row > svg { flex: none; width: 14px; height: 14px; margin-inline-end: 1px; color: var(--hue-gray); }
  .mw-text-dir .mw-text-dir__row { gap: 6px; min-height: 26px; &[data-live] { color: var(--ink-soft); } &:is(:hover, :focus-visible, [aria-current]) { color: var(--ink); } }
  .mw-text-dir .mw-text-dir__group { gap: 7px; min-height: 28px; font-weight: var(--weight-title, 600); svg { flex: none; width: 14px; height: 14px; color: var(--group); } }
  .mw-text-dir .mw-text-dir__row > small { flex: none; color: var(--muted); font-size: 12px; font-weight: 400; &[data-news] { color: var(--accent); } }
  .mw-text-dir__line { display: flex; align-items: center; gap: 4px; width: 100%; min-width: 0; > .mw-text-dir__row { flex: 1 1 auto; min-width: 0; } }
  .mw-text-dir .mw-text-dir__key {
    flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
    svg { width: 13px; height: 13px; stroke-width: 2; }
    &:hover { background: var(--nav-hover); }
    &[aria-pressed="true"] { color: var(--accent); }
  }
  .mw-text-dir__line:is(:hover, :focus-within, :has([aria-current], [aria-pressed="true"])) > .mw-text-dir__key { opacity: 1; }
  .mw-text-dir :is(.mw-text-dir__heading, .mw-text-dir__note) { max-width: 100%; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 24px; text-overflow: ellipsis; white-space: nowrap; }
  .mw-text-dir__heading { padding-top: 4px; color: var(--ink-soft) !important; font-weight: var(--weight-control, 500); }
  /* Amber: it waits for the person. A still arc: work is under way. */
  .mw-text-dir__state { flex: none; box-sizing: border-box; width: 9px; height: 9px; border-radius: 50%; }
  .mw-text-dir__state[data-state="waiting"] { width: 6px; height: 6px; background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
  .mw-text-dir__state[data-state="running"] { border: 1.5px solid color-mix(in srgb, var(--accent) 24%, transparent); border-top-color: var(--accent); border-right-color: var(--accent); }

  .mw-side-column { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; }
  .mw-side-block {
    display: flex; flex-direction: column; flex: 0 1 auto; min-height: 46px; min-width: 0; overflow: hidden; border-radius: 16px; background: var(--paper); color: var(--ink); box-shadow: var(--sheet-shadow);
    &[data-fill]:not([data-folded]) { flex: 1 1 auto; }
    &[data-folded] { flex: none; > .mw-side-block__body.mw-side-block__body { display: none; } .mw-side-block__title { color: var(--muted); font-weight: var(--weight-control, 500); } }
    > header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 46px; padding: 0 8px 0 18px; }
    &[data-fill] > header { padding-inline-start: 26px; }
  }
  .mw-side-block__title { min-width: 0; min-height: 30px; margin: 0; padding: 0; overflow: hidden; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; font-size: 13px; font-weight: var(--weight-title, 600); text-align: start; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
  .mw-side-block__body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 4px 18px 20px; font-size: 13px; }
  .mw-side-block[data-fill] > .mw-side-block__body { padding-inline-start: 26px; }
  /* A body that brings its own edges and scrolling (a plugin's view, the browser) starts right under the name. */
  .mw-side-block[data-flush] { > header { padding-inline-start: 18px; } > .mw-side-block__body { display: flex; flex-direction: column; overflow: hidden; padding: 0; } }
  .mw-side-block__tools { display: flex; align-items: center; gap: 2px; margin-inline-start: auto; }

  .mw-bar-circles { display: flex; gap: 8px; }
  @media (max-width: 600px) { .mw-bar-circles { --bar-circle-size: 44px; } }
  .mw-bar-circle {
    ${BAR_CIRCLE}
    box-shadow: var(--bar-circle-shadow);
    &[data-dot]::after { content: ""; position: absolute; inset-inline-end: 1px; top: 1px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--page); }
    &[data-dot="wait"]::after { background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
    &[data-badge]::after { content: attr(data-badge); position: absolute; inset-inline-end: -3px; top: -3px; box-sizing: border-box; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--ink); color: var(--paper); box-shadow: 0 0 0 2px var(--page); font-size: 11px; font-weight: var(--weight-title, 600); font-variant-numeric: tabular-nums; line-height: 16px; text-align: center; }
    &[data-badge-tone="wait"]::after { background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); color: #1d1400; }
    &[hidden] { display: none; }
  }
  .mw-bar-tools { display: flex; gap: 1px; }
  .mw-bar-tool {
    flex: none; display: grid; place-items: center; width: 34px; height: 34px; margin: 0; padding: 0; border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; }
    &[aria-pressed="true"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
    /* A tool with no room stands behind the last one (data-tucked); a tool not offered here, nowhere. */
    &:is([hidden], [data-tucked]) { display: none; }
  }

  @media (pointer: coarse) { .mw-side-block__title { min-width: 44px; min-height: 44px; } .mw-text-dir :is(.mw-text-dir__row, .mw-text-dir__group) { min-height: 44px; } .mw-text-dir .mw-text-dir__key { width: 44px; height: 44px; opacity: 1; } :is(.mw-bar-circle, .mw-bar-tool) { width: 44px; height: 44px; } }
  @media (prefers-reduced-motion: reduce) { :is(.mw-bar-circle, .mw-bar-tool), .mw-text-dir button { transition: none; } }
`;

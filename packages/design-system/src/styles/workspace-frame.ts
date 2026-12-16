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
  .mw-text-dir .mw-text-dir__row { gap: 6px; min-height: 26px; &[data-live] { color: var(--ink-soft); } &:is(:hover, :focus-visible, [aria-current]) { color: var(--ink); } }
  .mw-text-dir .mw-text-dir__group { gap: 7px; min-height: 28px; font-weight: var(--weight-title, 600); svg { flex: none; width: 14px; height: 14px; color: var(--group); } }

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
  .mw-side-block__body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 4px 18px 20px; font-size: 13px; mask-image: linear-gradient(#000 calc(100% - 20px), transparent); }
  .mw-side-block[data-fill] > .mw-side-block__body { padding-inline-start: 26px; }
  /* A body that brings its own edges and scrolling (a plugin's view, the browser) starts right under the name. */
  .mw-side-block[data-flush] { > header { padding-inline-start: 18px; } > .mw-side-block__body { display: flex; flex-direction: column; overflow: hidden; padding: 0; mask-image: none; } }
  .mw-side-block__tools { display: flex; align-items: center; gap: 2px; margin-inline-start: auto; }

  .mw-bar-circles { display: flex; gap: 8px; }
  .mw-bar-circle {
    position: relative; flex: none; display: grid; place-items: center; width: 38px; height: 38px; margin: 0; padding: 0; border: 0; border-radius: 50%; background: var(--paper); color: var(--ink-soft); box-shadow: var(--lift-1); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &:is(:hover, [aria-expanded="true"]) { background: var(--rail); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[data-dot]::after { content: ""; position: absolute; inset-inline-end: 1px; top: 1px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--page); }
    &[data-dot="wait"]::after { background: color-mix(in srgb, var(--hue-orange-fill) 62%, var(--amber)); }
  }
  .mw-bar-tools { display: flex; gap: 1px; }
  .mw-bar-tool {
    flex: none; display: grid; place-items: center; width: 34px; height: 34px; margin: 0; padding: 0; border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
    svg { width: 17px; height: 17px; }
    &:hover { background: var(--nav-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: -1px; }
    &[aria-pressed="true"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
  }

  .mw-capsule {
    min-width: 0; padding: 9px; box-sizing: border-box; border-radius: 28px; background: var(--paper); color: var(--ink); box-shadow: var(--lift-2); transition: box-shadow var(--dur-hover) var(--ease-quint);
    &[data-tall] { border-radius: var(--r-composer); }
    &:focus-within { box-shadow: 0 0 0 1.35px color-mix(in srgb, var(--accent) 50%, transparent), var(--lift-2); }
  }
  .mw-capsule__next { display: flex; gap: 7px; min-width: 0; padding: 1px 3px 7px; overflow: hidden; > button { flex: none; height: 27px; margin: 0; padding: 0 10px; border: 0; border-radius: 99px; background: var(--control-fill-hover); color: var(--ink-soft); font: inherit; font-size: 12.5px; white-space: nowrap; cursor: pointer; &:hover { background: var(--nav-press); color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; } } }
  .mw-capsule__line { display: flex; align-items: center; gap: 4px; min-width: 0; > textarea { flex: 1; min-width: 0; height: 24px; margin: 0 4px; padding: 0; resize: none; border: 0; background: none; color: inherit; font: inherit; font-size: 15px; line-height: 24px; outline: none; &::placeholder { color: var(--muted); white-space: nowrap; } } }
  :is(.mw-capsule__state, .mw-capsule__send, .mw-capsule__role) { flex: none; display: grid; place-items: center; width: 38px; height: 38px; margin: 0; padding: 0; border: 0; border-radius: 50%; svg { width: 18px; height: 18px; } }
  :is(.mw-capsule__state, .mw-capsule__send):focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-capsule__state { background: var(--control-fill); color: var(--muted); cursor: pointer; &[data-state="wait"] { background: color-mix(in srgb, var(--amber) 11%, var(--paper)); color: var(--amber); } &[data-state="run"] { background: var(--accent-soft); color: var(--accent); } }
  .mw-capsule__role { width: 30px; height: 30px; background: color-mix(in srgb, var(--group) 10%, var(--paper)); color: var(--group); svg { width: 15px; height: 15px; } }
  .mw-capsule__send { background: var(--action); color: var(--action-ink); cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); &:hover:not(:disabled) { background: var(--action-hover); } &:disabled { background: var(--control-fill-hover); color: var(--muted); cursor: default; } }
  @media (pointer: coarse) { .mw-text-dir :is(.mw-text-dir__row, .mw-text-dir__group) { min-height: 44px; } :is(.mw-bar-circle, .mw-bar-tool, .mw-capsule__state, .mw-capsule__send) { width: 44px; height: 44px; } }
  @media (prefers-reduced-motion: reduce) { :is(.mw-bar-circle, .mw-bar-tool, .mw-capsule, .mw-capsule__send), .mw-text-dir button { transition: none; } }
`;

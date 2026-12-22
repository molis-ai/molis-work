/** The creation panel's look, taken up when its program loads (docs/design/whole-product `mkp`). */
export const MAKE_STYLES = `
  .mw-make { position: fixed; z-index: 60; box-sizing: border-box; display: flex; flex-direction: column; max-block-size: min(560px, calc(100dvh - 24px)); padding: 12px; border-radius: var(--r-sheet); background: var(--paper); box-shadow: var(--lift-3); color: var(--ink); font-size: 14px; animation: mw-make-in var(--dur-arrive) var(--ease-quint); }
  .mw-make:focus { outline: 0; }
  @keyframes mw-make-in { from { opacity: 0; transform: translateY(4px); } }
  .mw-make__where { display: flex; align-items: center; gap: 8px; margin-block-end: 10px; }
  .mw-make__where .mw-toggle-group { min-inline-size: 0; overflow: hidden; }
  .mw-make__where .mw-toggle { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-make__where .mw-select-picker, .mw-make__where .mw-select { flex: 1; min-inline-size: 72px; }
  .mw-make__body { display: grid; gap: 8px; min-block-size: 0; padding: 2px; margin: -2px; overflow: auto; overscroll-behavior: contain; }
  .mw-make__lead, .mw-make__say { inline-size: 100%; box-sizing: border-box; min-block-size: 40px; font-size: 15px; }
  .mw-make h3 { margin: 6px 2px 0; color: var(--muted); font-size: 12px; font-weight: 500; }
  .mw-make__need { display: grid; grid-template-columns: 16px minmax(72px, auto) minmax(0, 1fr); align-items: center; column-gap: 8px; min-block-size: 36px; padding-inline: 2px; }
  .mw-make__need > label { color: var(--ink-soft); }
  .mw-make__need[data-state="missing"] > label { color: var(--amber); }
  .mw-make__need > .mw-input, .mw-make__need > .mw-date-wrap { justify-self: end; inline-size: min(100%, 190px); }
  .mw-make__need > small { grid-column: 2 / -1; color: var(--muted); font-size: 12px; }
  .mw-make__items { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 8px; }
  .mw-make__item { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; row-gap: 6px; align-items: center; }
  .mw-make__item > input[type="checkbox"] { margin: 0; accent-color: var(--action); }
  .mw-make__item > .mw-input:not(:has(+ time)) { grid-column: 2 / -1; }
  .mw-make__item > .mw-make__need { padding-inline-end: 0; }
  .mw-make__item > time { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-make__item > :is(.mw-make__note, .mw-make__need) { grid-column: 2 / -1; }
  .mw-make__note { display: flex; align-items: center; gap: 8px; margin: 0; padding-inline: 2px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
  .mw-make__note > span:not([class]) { flex: 1; min-inline-size: 0; }
  .mw-make__note[data-tone="error"] { color: var(--ink); }
  .mw-make__note[data-tone="error"] strong { color: var(--red); font-weight: 600; }
  .mw-make__wait { display: grid; gap: 10px; padding-block: 12px; }
  .mw-make__wait > :last-child { inline-size: 62%; }
  .mw-make__off { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: var(--r-card); background: var(--surface-soft); }
  .mw-make__off > span { flex: 1; min-inline-size: 0; }
  .mw-make__targets { display: grid; min-block-size: 44px; }
  .mw-make__targets .mw-menu__item { display: flex; gap: 12px; inline-size: 100%; text-align: start; }
  .mw-make__targets .mw-menu__item > span { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-make__targets .mw-menu__item > small { flex: none; color: var(--muted); }
  .mw-make > footer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-block-start: 12px; }
  .mw-make > footer:empty { display: none; }
  @media (pointer: coarse), (max-width: 760px) { .mw-make .mw-btn, .mw-make .mw-input, .mw-make .mw-toggle { min-block-size: 44px; } .mw-make .mw-input, .mw-make__lead { font-size: 16px; } }
  @media (prefers-reduced-motion: reduce) { .mw-make { animation: none; } }
`;

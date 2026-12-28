/** 设置 › 外部连接 (settings-connection-lines.ts): lines of plain words on the page's own ground, no boxes and no table. */
export const CONNECTION_PAGE_STYLES = `
  .connection-page { max-width: 46rem; }
  .connection-lines { list-style: none; margin: 0; padding: 0; display: grid; }
  .connection-line { position: relative; display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; column-gap: 10px; align-items: start; margin-left: -28px; padding: 13px 0; }
  .connection-line + .connection-line::before { content: ""; position: absolute; inset: 0 0 auto 28px; height: 1px; background: color-mix(in srgb, var(--ink) 6%, transparent); }
  .connection-line__mark { display: grid; place-items: center; height: 22px; }
  .connection-line__copy { min-width: 0; }
  .connection-line__name { display: flex; align-items: baseline; gap: 8px; margin: 0; line-height: 22px; }
  .connection-line__name strong { flex: none; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 560; }
  .connection-line__name span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
  .connection-line__words { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.65; text-wrap: pretty; overflow-wrap: anywhere; }
  .connection-line.is-needed .connection-line__words { color: var(--ink); }
  .connection-line__side { display: flex; align-items: center; gap: 6px; height: 22px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* On a line a button is one of its words' height; the page's 40px floor is for the forms in the dialogs. */
  .connection-page .connection-line__side .mw-btn.mw-btn--sm, .connection-page .connection-line__side .connection-line__more.mw-btn { min-height: 30px; height: 30px; }
  .connection-line__more { opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); }
  .connection-line:hover .connection-line__more, .connection-line:focus-within .connection-line__more, .connection-line__more[aria-expanded="true"] { opacity: 1; }
  @media (hover: none), (max-width: 720px) { .connection-line__more { opacity: 1; } }
  .connection-line[aria-busy="true"] .connection-line__words { opacity: .6; }

  /* Placed under its button by the anchored menu program, which sets where it starts and how tall it may be. */
  .connection-more[popover] { position: fixed; inset: auto; margin: 0; overflow-y: auto; width: min(300px, calc(100vw - 32px)); white-space: normal; }
  .connection-more__facts { display: grid; gap: 6px; margin: 0 0 6px; padding: 8px 10px 10px; border-bottom: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); font-size: 13px; line-height: 1.55; }
  .connection-more__facts > div { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 10px; }
  .connection-more__facts dt { color: var(--muted); }
  .connection-more__facts dd { margin: 0; overflow-wrap: anywhere; }
  .connection-more__remove { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 10px; overflow-wrap: anywhere; }
  .connection-more__remove p { margin: 0 0 6px; color: var(--muted); font-size: 13px; line-height: 1.65; }
  .connection-more__answers { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
  .connection-more__answers > :first-child { margin-right: auto; }

  .connection-says, .connection-says > :is([data-web-search-settings], [data-judgment-settings]) { display: grid; gap: 8px; }
  .connection-says { margin: 26px 0; }
  .connection-say { margin: 0; font-size: 15px; line-height: 1.9; text-wrap: pretty; }
  .connection-say--quiet { color: var(--muted); font-size: 13px; }
  .connection-say.is-needed { display: flex; align-items: baseline; gap: 8px; }
  .connection-say.is-needed > span { min-width: 0; }
  .connection-say__answers { display: flex; flex: none; gap: 6px; margin-left: auto; }
  .connection-say__link { position: relative; min-height: 24px; margin: 0 0 0 10px; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; }
  .connection-say__link:hover { text-decoration: underline; }
  .connection-say__link:focus-visible { outline: 2px solid var(--focus, var(--accent)); outline-offset: 2px; border-radius: 4px; }
  .connection-say .mw-select-picker { display: inline-block; width: auto; margin: 0 2px; vertical-align: baseline; }
  .connection-page .connection-say .mw-select-picker .mw-select-picker__trigger { width: auto; min-height: 28px; height: 28px; padding-block: 0; padding-inline: 10px 26px; font-size: inherit; line-height: 1.5; }
  .connection-say select.mw-select:not([hidden]) { display: inline-block; width: auto; height: 28px; min-height: 28px; margin: 0 2px; padding-block: 0; font-size: inherit; }
  .connection-say__key { display: flex; gap: 6px; max-width: 360px; margin: 6px 0 4px; }
  .connection-say__key[hidden] { display: none; }
  .connection-say__key .mw-input { flex: 1; min-width: 0; }
  .connection-say__result { margin: 2px 0 6px; color: var(--muted); font-size: 13px; }

  .connection-box { max-width: 560px; }
  .connection-box__input.mw-input { width: 100%; height: 42px; }
  .connection-box__below { margin: 10px 0 0; color: var(--muted); font-size: 13px; line-height: 1.75; }
  .connection-box__below .connection-say__link:first-of-type { margin-left: 4px; }
  .connection-box__mcp { display: grid; margin-top: 10px; }
  .connection-box__mcp > [data-protocol] { display: grid; gap: 10px; }
  .connection-box__header { display: flex; gap: 6px; }
  .connection-box__header > :first-child { flex: 1; min-width: 0; }
  .connection-box__header > :last-child { flex: 1.4; min-width: 0; }
  .connection-box__go { display: flex; align-items: center; gap: 12px; min-height: 32px; }
  .connection-box__go [data-box-trying]:not([hidden]) { display: flex; align-items: center; gap: 8px; }
  .connection-flow { display: grid; gap: 8px; margin-top: 18px; }
  .connection-flow > h2 { margin: 0; font-size: 17px; font-weight: 600; }
  .connection-flow > h2:focus { outline: none; }
  .connection-flow > p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
  .connection-flow[hidden], .connection-box__header[hidden], .connection-box__mcp[hidden] { display: none; }
  .connection-detail { width: min(680px, calc(100vw - 32px)); }

  @media (max-width: 720px) {
    .connection-line { grid-template-columns: 8px minmax(0, 1fr) auto; margin-left: -14px; column-gap: 6px; }
    .connection-line + .connection-line::before { left: 14px; }
    /* The words take the whole width under the name and its button. */
    .connection-line__copy { display: contents; }
    .connection-line__name { grid-area: 1 / 2; min-width: 0; }
    .connection-line__side { grid-area: 1 / 3; }
    .connection-line__words { grid-area: 2 / 2 / auto / -1; margin-top: 6px; }
  }
  @media (pointer: coarse) {
    /* A finger gets the full height without the link pushing the lines of its sentence apart. */
    .connection-say__link::after { content: ""; position: absolute; inset: -10px -4px; }
    .connection-page .connection-line__side .mw-btn.mw-btn--sm, .connection-page .connection-line__side .connection-line__more.mw-btn { min-height: 44px; height: 44px; }
  }
  @media (pointer: coarse) and (max-width: 720px) { .connection-line.is-needed .connection-line__words { margin-top: 14px; } }
  @media (max-width: 480px) { .connection-box__header { flex-direction: column; } }
`;

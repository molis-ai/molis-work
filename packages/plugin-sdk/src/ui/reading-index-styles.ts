/** Put the index beside the scroller in a positioned column. For a heading index declare `heading-index` in the plugin’s `ui.style_features`. */
export const READING_INDEX_STYLES = {
  base: `
  .mw-reading-index {
    position: absolute; top: var(--index-center, 50%); transform: translateY(-50%);
    color: var(--ink); text-align: start; font-size: 13px;
  }
  .mw-reading-index button {
    display: flex; align-items: center; width: 100%; box-sizing: border-box;
    font: inherit; color: inherit; cursor: pointer; background: transparent;
    border: 0; border-radius: 6px; margin: 0; padding: 0; min-width: 0;
  }
  .mw-reading-index button:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-reading-index__marks > span, .mw-turn-index__marks button::before {
    height: 2px; border-radius: 2px; opacity: .32; background: currentColor;
  }
  @media (forced-colors: active) {
    .mw-reading-index__marks > span, .mw-turn-index__marks button::before { background: ButtonText; opacity: 1; }
  }
`,
  headings: `
  .mw-heading-index { right: 10px; width: 32px; z-index: 16; }
  .mw-reading-index__toggle { justify-content: center; min-height: 36px; }
  .mw-reading-index__toggle .mw-reading-index__marks {
    position: relative; display: grid; justify-items: end; gap: 7px; padding: 9px 0;
    max-height: min(240px, var(--index-room, 0px) * .6); overflow: hidden;
  }
  .mw-reading-index__marks > span { width: calc(13px - 4px * var(--depth, 0)); }
  .mw-reading-index__marks > span[data-current] { width: 19px; opacity: .92; }
  .mw-reading-index__toggle:is(:hover, :focus-visible) .mw-reading-index__marks > span:not([data-current]) { opacity: .53; }
  .mw-reading-index__chapter, .mw-reading-index__toggle > svg { display: none; }
  .mw-reading-index__list:not([hidden]) {
    position: absolute; top: 50%; right: 100%; transform: translateY(-50%); display: block;
    box-sizing: border-box; max-height: min(560px, var(--index-room, 0px)); overflow: auto; overscroll-behavior: contain;
    width: min(288px, var(--index-width-limit, 100%)); padding: 8px; border-radius: 13px; background: var(--popover); box-shadow: var(--lift-3);
  }
  .mw-reading-index__list button {
    position: relative; text-align: start; min-height: 31px; padding: 5px 10px 5px calc(19px + 16px * var(--depth, 0));
    color: var(--muted); overflow-wrap: anywhere; white-space: pre-wrap; line-height: 1.5;
  }
  .mw-reading-index__list button::before {
    content: ""; position: absolute; top: 0; bottom: 0; left: 7px; width: 1px; background: var(--line);
  }
  .mw-reading-index__list button[aria-current] { color: var(--ink); font-weight: 550; }
  .mw-reading-index__list button[aria-current]::before { background: currentColor; width: 2px; top: 23%; bottom: 23%; }
  .mw-reading-index__list button:hover, .mw-reading-index[data-compact] .mw-reading-index__toggle:hover { background: var(--nav-hover); color: var(--ink); }
  .mw-reading-index[data-compact]:not([hidden]) {
    position: relative; inset: auto; flex: none; transform: none; width: auto; min-width: 0; padding-inline: 12px;
  }
  .mw-reading-index[data-compact] .mw-reading-index__toggle { width: fit-content; max-width: 100%; padding-inline: 8px; gap: 6px; color: var(--ink-soft); }
  .mw-reading-index[data-compact] .mw-reading-index__marks { display: none; }
  .mw-reading-index[data-compact] .mw-reading-index__chapter { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-reading-index[data-compact] .mw-reading-index__toggle > svg { display: block; width: 14px; height: 14px; flex: none; }
  .mw-reading-index[data-compact] .mw-reading-index__list { top: 100%; left: 12px; right: auto; transform: none; width: min(300px, 100% - 24px); }
  @media (pointer: coarse) {
    .mw-heading-index:not([hidden]):not([data-compact]) { width: 44px; right: 3px; }
    .mw-heading-index button { min-height: 44px; min-width: 44px; }
  }
  @media (forced-colors: active) {
    .mw-reading-index__list button[aria-current]::before { background: ButtonText; }
    .mw-reading-index__list { border: 1px solid ButtonText; }
  }
`,
  turns: `
  .mw-turn-index {
    left: var(--index-left, 0px); width: var(--index-width, 24px); z-index: 2;
  }
  @media not (forced-colors: active) { .mw-turn-index__marks { scrollbar-width: none; } }
  .mw-turn-index__marks {
    position: relative; display: block; overflow-y: auto; overscroll-behavior: contain;
    max-height: clamp(44px, var(--index-room, 0px) * .6, 240px);
  }
  .mw-turn-index__marks button { height: 13px; min-height: 0; padding-inline: 3px; }
  .mw-turn-index__marks button::before { content: ""; width: max(5px, 100% - var(--distance, 5) * 4px); }
  .mw-turn-index__marks button[aria-current]::before { opacity: .92; }
  .mw-turn-index__marks button:is(:hover, :focus-visible)::before { opacity: 1; }
  .mw-reading-index__preview:not([hidden]) {
    position: absolute; left: calc(100% + 6px); top: 50%; transform: translateY(-50%); box-sizing: border-box;
    width: min(300px, var(--index-width-limit, 100%)); pointer-events: none; user-select: none; padding: 10px 12px;
    background: var(--popover); border-radius: 12px; box-shadow: var(--lift-3); line-height: 1.55;
  }
  .mw-reading-index__preview strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
  .mw-reading-index__preview span:not(:empty) {
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
    margin-top: 3px; color: var(--muted);
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-turn-index { width: 44px; }
    .mw-turn-index__marks button { height: 44px; padding-inline: 9px; }
  }
`,
};

import { RECORD_LIST_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

export const PPT_STYLES = `${RECORD_LIST_STYLES}
  [data-ppt=workbench] { --plugin-tint: var(--ink-soft); }
  /* The facts of a row stand under each other from deck to deck: what it is about, how many slides, when, the fixed version. */
  @container plugin-stage (min-width: 761px) {
    body.immersive-workbench [data-ppt-rows] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 4.5rem 4.5rem; }
    body.immersive-workbench [data-ppt-rows][data-has-fixed] .mw-stage-entry { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) 4.5rem 4.5rem 7rem; }
  }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }

  [data-ppt-stage-workspace] > .plugin-stage-detail-bar {
    position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap;
    > .plugin-stage-about { min-width: 0; }
    > .plugin-stage-about:has([data-mw-state="failed"]) { flex-wrap: wrap; }
  }
  .plugin-stage-detail-bar [data-ppt-editor-status] {
    flex: none; white-space: nowrap;
    &:empty { display: none; }
    &[data-mw-state="failed"] { flex: 0 1 auto; max-width: 100%; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
    .mw-btn--link { min-height: 0; margin-inline-start: 6px; padding: 0; }
  }
  .ppt-export-menu > summary { list-style: none; }
  @container plugin-stage (max-width: 600px) { .ppt-export-menu > .plugin-stage-more-actions { left: 0; right: auto; } }
  .ppt-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); &.is-error { color: var(--red); } }
  .ppt-status-note { flex: none; margin-block: 4px 8px; margin-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2)); overflow-wrap: anywhere; }

  /* One axis for the title, the colors and the slides. The scroller keeps the full width. */
  .ppt-workspace {
    display: flex; flex-direction: column; gap: 24px; flex: 1; min-height: 0; overflow: auto;
    padding-block: 24px 48px; padding-inline: var(--mw-wide-insets, max(24px, (100% - var(--measure-wide)) / 2));
    > * { flex-shrink: 0; min-width: 0; }
  }
  /* Written straight onto the page: a field shows its ground under the pointer and its edge while it is being written in. */
  .ppt-meta {
    display: grid; gap: 4px;
    > .mw-input {
      box-sizing: border-box; inline-size: calc(100% + 16px); height: auto; max-height: none; margin-inline: -8px; padding-inline: 8px; overflow: hidden;
      border-color: transparent; background-color: transparent; box-shadow: none;
      &:hover:not(:focus) { background-color: var(--nav-hover); }
    }
    > .ppt-title { min-height: 40px; font-size: 24px; line-height: 1.35; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
    > .ppt-description { min-height: 32px; padding-block: 5px; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }
    @media (pointer: coarse) { > .mw-input { min-height: 44px; } }
  }
  [data-ppt=workbench] textarea.mw-input { resize: none; line-height: 1.5; }
  .ppt-field { display: grid; gap: 8px; font-size: 12px; color: var(--muted); }

  .ppt-style > summary { width: fit-content; cursor: pointer; }
  .ppt-style[open] > summary svg { transform: rotate(180deg); }
  .ppt-colors { display: flex; flex-wrap: wrap; gap: 12px 24px; margin-block-start: 12px; font-size: 12px; color: var(--muted); }
  .ppt-color-field { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .ppt-swatches { display: flex; flex-wrap: wrap; gap: 8px; }
  .ppt-swatch {
    display: grid; place-items: center; box-sizing: border-box; width: 32px; height: 32px; padding: 0; cursor: pointer;
    border: 1px solid color-mix(in srgb, var(--ink) 18%, transparent); border-radius: var(--r-control); background: var(--swatch);
    transition: box-shadow var(--dur-hover) var(--ease-quint);
    /* The tick is black or white, whichever the color under it lets through. */
    svg { width: 16px; height: 16px; color: oklch(from var(--swatch) clamp(0, calc((.65 - l) * 1000), 1) 0 0); opacity: 0; }
    &:hover { box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 12%, transparent); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[aria-checked="true"] { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--ink); svg { opacity: 1; } }
  }
  @container plugin-stage (max-width: 760px) { .ppt-swatch { width: 44px; height: 44px; } }
  @media (pointer: coarse) { .ppt-swatch { width: 44px; height: 44px; } }

  /* The slides, the one being written and how the deck looks, beside each other when there is room. */
  .ppt-split { display: grid; gap: 24px; align-items: start; > * { min-width: 0; } }
  .ppt-slides { display: grid; gap: 8px; }
  .ppt-slides-head { display: flex; align-items: baseline; gap: 8px; min-height: 20px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); } }
  .ppt-slides-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-block-start: 4px; > .mw-btn { flex: none; width: auto; } }
  [data-ppt-slide-list] { display: grid; gap: 2px; }
  .ppt-slide-row {
    display: flex; align-items: center; min-width: 0; min-height: 36px; border-radius: var(--r-control); transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-hover); }
    &.is-selected { background: var(--nav-active); }
    > button:first-child {
      display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 36px; padding: 0 8px; border: 0; border-radius: inherit; background: transparent;
      color: inherit; font: inherit; font-size: 13px; text-align: start; cursor: pointer;
      &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    }
    /* Moving and removing show on the slide being written and on the one pointed at; put away, they leave the title its room. */
    > .mw-btn { flex: none; inline-size: 0; min-inline-size: 0; padding: 0; border-width: 0; overflow: hidden; opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); }
    &:is(:hover, :focus-within, .is-selected) > .mw-btn { inline-size: 28px; opacity: 1; }
  }
  @media (hover: none) { .ppt-slide-row > .mw-btn { inline-size: 44px; opacity: 1; } }
  @media (pointer: coarse) { .ppt-slide-row > button:first-child { min-height: 44px; } }
  .ppt-slide-index { flex: none; min-inline-size: 1.25em; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; text-align: end; }
  .ppt-slide-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ppt-slide-copy { flex: none; margin-inline-start: auto; }
  /* The slide being written says it in full under its chart, and its title needs the room. */
  .ppt-slide-row.is-selected .ppt-slide-fresh { display: none; }
  .ppt-slide-editor { display: grid; gap: 16px; }
  /* What is seen on the slide: one line for the picture, one block for the chart and whether its figures are still the table's. */
  .ppt-visuals { display: grid; gap: 12px; min-width: 0; }
  .ppt-visual { display: grid; gap: 4px; min-width: 0; > .mw-btn { justify-self: start; } }
  .ppt-visual-row { display: flex; align-items: center; gap: 4px; min-width: 0; > .mw-input { flex: 1; min-width: 0; } > .mw-btn { flex: none; } }
  .ppt-visual-row > .ppt-picture { flex: none; box-sizing: border-box; width: 56px; height: 36px; margin-inline-end: 4px; object-fit: contain; border: 1px solid var(--line); border-radius: var(--r-control); background: var(--paper); }
  .ppt-chart-origin { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .ppt-chart-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 28px; font-size: 12px; line-height: 1.6; color: var(--muted); p { margin: 0; flex: 1 1 14em; min-width: 0; overflow-wrap: anywhere; }
    &[data-ppt-chart-state="changed"] { color: var(--ink); } }
  .ppt-slide-editor [data-ppt-slide-bullets] { min-height: 144px; max-height: 320px; }
  .ppt-slide-editor [data-ppt-slide-notes] { min-height: 64px; max-height: 160px; }
  .ppt-preview { position: relative; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr)); gap: 16px; align-items: start; }
  .ppt-preview-item { display: grid; gap: 8px; min-width: 0; }
  .ppt-card-notes { margin: 0; padding: 0 4px; font-size: 12px; line-height: 1.6; color: var(--muted); white-space: pre-wrap; }
  .ppt-card {
    box-sizing: border-box; aspect-ratio: 16 / 9; min-height: 140px; max-width: 100%; padding: 16px 24px; border: 1px solid transparent; border-radius: var(--r-card);
    display: flex; flex-direction: column; justify-content: center; gap: 8px; transition: box-shadow var(--dur-hover) var(--ease-quint);
    &.is-current { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--ink); }
    h2 { margin: 0; font-size: 17px; font-weight: 500; }
    ul { margin: 0; padding-left: 16px; }
  }
  .ppt-card h2, .ppt-card li, .ppt-card-notes { overflow-wrap: anywhere; }
  /* A slide with something to see is laid out by place, the same places the PowerPoint file has. */
  .has-visuals { position: relative; }
  /* On a card it is the stage made small, its words too: a narrow card would otherwise put the title under the picture. */
  .ppt-card.has-visuals {
    container-type: inline-size; min-height: 0; padding: 0; overflow: hidden;
    > small { position: absolute; left: 6.9%; top: 4%; font-size: max(8px, 1.8cqi); line-height: 1; }
    > h2 { position: absolute; left: 6.9%; top: 9%; width: 86%; max-height: 16%; overflow: hidden; font-size: 3.2cqi; line-height: 1.2; }
    > :is(ul, p) { font-size: 2.1cqi; line-height: 1.6; }
    > ul { padding-inline-start: 2.6cqi; }
  }
  .ppt-placed { position: absolute; margin: 0; overflow: hidden; }
  .ppt-picture { object-fit: contain; }
  .ppt-chart svg { display: block; width: 100%; height: 100%; font-family: inherit; }
  .ppt-card-empty { margin: 0; font-size: 13px; font-weight: 400; opacity: .6; }
  @container plugin-stage (min-width: 761px) {
    .ppt-split { grid-template-columns: minmax(0, 15rem) minmax(0, 1fr); }
    .ppt-preview { grid-column: 1 / -1; }
  }
  /* With room for all three, a long deck scrolls inside its own two columns, so the slide being written never leaves. */
  @container plugin-stage (min-width: 1040px) {
    .ppt-split { grid-template-columns: minmax(0, 15rem) minmax(0, 1fr) minmax(0, 1.25fr); gap: 32px; }
    .ppt-slides, .ppt-slide-editor, .ppt-preview { position: sticky; inset-block-start: 0; }
    [data-ppt-slide-list] { max-block-size: calc(100vh - 180px); overflow: auto; }
    .ppt-preview { grid-column: auto; grid-template-columns: minmax(0, 1fr); box-sizing: border-box; max-block-size: calc(100vh - 80px); padding: 4px; overflow: auto; overscroll-behavior: contain; }
  }
  @media (prefers-reduced-motion: no-preference) { .ppt-preview { scroll-behavior: smooth; } }

  .ppt-present {
    --ppt-overlay: light-dark(var(--ink), var(--popover));
    position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; outline: none; cursor: pointer; }
  /* The track is the screen, not the slide, so a slide wider than the screen is still in its middle before it is scaled. */
  .ppt-present-frame { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; width: 100%; height: 100%; overflow: hidden; }
  /* A slide is drawn on a fixed 16:9 canvas with the type scale and scaled whole to the screen, like a picture. */
  .ppt-present-slide { box-sizing: border-box; flex: none; width: 960px; height: 540px; padding: 48px 64px; border-left: 10px solid var(--ppt-accent, var(--accent));
    transform: scale(var(--present-scale, 1)); font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif; overflow: hidden; }
  :lang(ja) .ppt-present-slide { font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif; }
  .ppt-present-slide h2 { margin: 0 0 24px; font-size: 30px; font-weight: 700; line-height: 1.2; }
  .ppt-present-slide ul { margin: 0; padding-left: 1.2em; font-size: 20px; line-height: 1.6; }
  .ppt-present-slide p { margin: 0; font-size: 20px; }
  .ppt-present-notes { position: fixed; right: 16px; bottom: 56px; width: min(420px, calc(100vw - 32px)); max-height: 40vh; overflow: auto; padding: 12px 14px;
    background: color-mix(in srgb, var(--ppt-overlay) 92%, transparent); color: light-dark(var(--page), var(--ink)); border-radius: 10px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; cursor: default; }
  .ppt-present-bar { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); padding: 6px 12px; border-radius: 10px; background: color-mix(in srgb, var(--ppt-overlay) 80%, transparent);
    color: light-dark(var(--line-strong), var(--ink-soft)); font-size: 12px; white-space: nowrap; pointer-events: none; }

  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  .creative-confirm-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }

  .ppt-outline-dialog .ppt-outline-text { min-height: 200px; font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; line-height: 1.6; }
  .ppt-outline-modes { margin: 12px 0 8px; }
  .ppt-outline-dialog [data-ppt-outline-ai-reason] { margin: 0 0 8px; }
  .ppt-outline-dialog .form-error { color: var(--red); font-size: 12px; margin: 8px 0 0; }
  .ppt-outline-reply { display: block; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }

  .ppt-outline-sources { margin: 0 0 12px; }

  :is(.ppt-picture-dialog, .ppt-chart-dialog, .ppt-final-dialog) { .form-error { color: var(--red); font-size: 12px; margin: 8px 0 0; } .ppt-note { margin: 8px 0; } }
  .ppt-picture-computer { justify-self: start; margin-block-end: 8px; }
  .ppt-picture-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; max-height: 280px; overflow: auto; padding: 4px; }
  .ppt-picture-choice {
    display: grid; place-items: center; box-sizing: border-box; aspect-ratio: 4 / 3; padding: 4px; border: 1px solid var(--line); border-radius: var(--r-control); background: var(--paper); cursor: pointer;
    img { max-width: 100%; max-height: 100%; min-width: 0; min-height: 0; object-fit: contain; }
    &:hover { border-color: var(--line-strong); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    &[aria-checked="true"] { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--ink); }
  }
  .ppt-chart-choice { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 16px 12px; }
  .ppt-chart-preview:not(:empty) { padding: 16px; border: 1px solid var(--line); border-radius: var(--r-card); }
  .ppt-final-charts { display: grid; gap: 12px; }
  .ppt-outline-dialog [data-ppt-outline-page-note] { margin: 4px 0 8px; }
`;

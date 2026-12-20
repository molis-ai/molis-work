export const PAGES_BAR_STYLES = `
  .pages-stage-chrome { gap: 8px; pointer-events: auto; }
  .pages-create {
    display: inline-flex; align-items: stretch; position: relative;
    border-radius: 8px;
  }
  .pages-create .tree-create { border-radius: 8px 0 0 8px; padding-right: 8px; }
  .pages-create-more {
    width: 26px; min-width: 26px; height: auto; padding: 0;
    border-radius: 0 8px 8px 0; color: var(--muted);
  }
  .pages-create-more svg { width: 14px; height: 14px; }
  .pages-create-more:hover, .pages-create-more[aria-expanded="true"] { color: var(--ink); background: var(--nav-hover); }
  .pages-create-menu {
    position: absolute; left: 0; top: calc(100% + 6px); z-index: 30;
    min-width: 196px; max-height: calc(100dvh - 80px); overflow-y: auto;
  }
  @container plugin-stage (max-width: 448px) {
    .pages-stage-chrome .pages-import-trigger { width: var(--control-h); padding: 0; > span { display: none; } }
  }
  @container plugin-stage (max-width: 360px) {
    .pages-stage-chrome [data-mw-help-auto] {
      width: var(--control-h); padding: 0;
      > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    }
  }
  @container plugin-stage (max-width: 340px) {
    .pages-stage-chrome .pages-create .tree-create { width: var(--control-h); padding: 0; > span { display: none; } }
  }
  /* The frame runs the shared tooltip client, but its base sheet omits the shell's tooltip presentation. */
  .craft-tip {
    position: fixed; z-index: 50; left: var(--tip-x, 0); top: var(--tip-y, 0); pointer-events: none;
    width: max-content; max-width: min(420px, calc(100vw - 12px)); overflow-wrap: anywhere;
    padding: 4px 8px; border-radius: 6px; background: var(--tip-bg); color: var(--tip-ink);
    font-size: 11px; line-height: 16px; font-weight: 500; box-shadow: var(--lift-1);
    &:not([data-shown]) { visibility: hidden; }
  }
  /* Use the input device for target size and the pane for how much fits beside the document. */
  @media (pointer: coarse) {
    .pages-stage-chrome { --control-h: 44px; }
    .pages-stage-chrome button,
    [data-pages-stage-workspace] .plugin-stage-detail-bar :is(button, select) {
      min-width: 44px; min-height: 44px;
    }
  }
  [data-pages-stage-workspace] .plugin-stage-detail-bar {
    --pages-tool: min(32px, var(--control-h));
    background: transparent; padding: 8px 16px; gap: 8px; flex-wrap: wrap;
    @media (pointer: coarse) {
      --pages-tool: 44px;
      :is(.placement-bar, .placement-mark) { justify-content: center; }
    }
    :is(.plugin-stage-back, .pages-editor-tools > .mw-btn--icon-only) {
      flex: none; width: var(--pages-tool); height: var(--pages-tool);
      min-width: var(--pages-tool); min-height: var(--pages-tool);
      svg { width: 16px; height: 16px; }
    }
    .plugin-stage-about { min-width: 0; flex: 1 1 0; }
    .plugin-stage-about > h1 { flex: 0 1 auto; min-width: 0; max-width: 42%; color: var(--muted); }
    [data-pages-editor-status] { flex: none; }
    [data-pages-editor-status]:empty { display: none; }
    [data-placement-slot] { align-items: center; }
    .placement-bar > .placement-bar-where { max-width: none; }
    @container stage-about (max-width: 440px) {
      .plugin-stage-about > h1 { display: none; }
    }
    /* Let the duplicate heading yield first when the access label and publishing actions return. */
    @container stage-about (min-width: 441px) {
      .plugin-stage-about > [data-placement-slot] { flex: none; max-width: 60%; }
    }
    @container plugin-stage (max-width: 420px) {
      padding-inline: 12px; gap: 4px;
      .plugin-stage-about { order: 1; flex-basis: 100%; flex-wrap: wrap; }
    }
    @container plugin-stage (max-width: 280px) {
      column-gap: 0;
      .pages-editor-tools { gap: 0; }
    }
    @container plugin-stage (max-width: 560px) {
      .plugin-stage-about:has([data-mw-state="failed"]) { order: 1; flex-basis: 100%; flex-wrap: wrap; }
      @media (pointer: coarse) {
        .plugin-stage-about { order: 1; flex-basis: 100%; flex-wrap: wrap; }
      }
    }
    /* The shell owns the location, including its error. Keep its controls together on their own line. */
    &:has(.placement-read-error) {
      .plugin-stage-about { display: contents; }
      .plugin-stage-about > h1 { display: none; }
      [data-placement-slot] { order: 2; flex: 0 0 100%; gap: 4px 8px; flex-wrap: wrap; overflow: visible; }
      .placement-bar { flex: none; }
      .placement-bar-retry { color: var(--accent); }
      .placement-read-error { flex: 1 1 16em; margin: 0; line-height: 1.45; color: var(--red); overflow-wrap: anywhere; }
      @container plugin-stage (max-width: 560px) {
        [data-pages-editor-status][data-mw-state="failed"] { order: 1; flex-basis: 100%; }
      }
      @media (pointer: coarse) {
        @container plugin-stage (max-width: 340px) { [data-pages-editor-status] { order: 1; flex-basis: 100%; } }
      }
    }
  }
  .pages-editor-tools {
    display: flex; align-items: center; gap: 4px; margin-left: auto; position: relative; flex: none;
  }
  .pages-more-menu {
    position: absolute; right: 0; top: calc(100% + 6px); z-index: 30;
    display: flex; flex-direction: column; gap: 4px;
    width: min(228px, calc(100vw - 32px)); padding: 8px;
    max-height: calc(100dvh - var(--pages-tool) - 32px); overflow-y: auto; overscroll-behavior: contain;
    > * { flex: none; }
  }
  .pages-more-field {
    display: flex; flex-direction: column; gap: 4px;
    padding: 8px 12px 12px; font-size: 11px; color: var(--muted);
  }
  .pages-more-menu .mw-select, .pages-more-menu .mw-select-picker, .pages-more-menu .pages-folder-select {
    width: 100%; max-width: none; min-width: 0; flex: none;
  }
`;

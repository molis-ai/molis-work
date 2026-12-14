export const PPT_STYLES = `
  .creative-artifact-row { display: flex; align-items: center; min-width: 0; }
  body.immersive-workbench .creative-artifact-row > .mw-stage-entry { flex: 1 1 auto; min-width: 0; width: auto; }
  .creative-artifact-act {
    display: inline-flex; align-items: center; flex: none; height: 28px; max-width: 28px;
    margin-right: 4px; padding: 0; overflow: hidden; border: 0; border-radius: 6px;
    background: transparent; color: var(--muted); cursor: pointer;
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .creative-artifact-act svg { width: 14px; height: 14px; flex: none; margin: 0 8px; }
  .creative-artifact-act span { overflow: hidden; white-space: nowrap; font-size: 12px; line-height: 28px; padding-right: 8px; }
  .creative-artifact-act:hover, .creative-artifact-act:focus-visible {
    max-width: 11rem; color: var(--ink); background: var(--nav-hover);
  }
  @media (prefers-reduced-motion: reduce) { .creative-artifact-act { transition: none; } }
  .ppt-stage-chrome { pointer-events: auto; }
  [data-ppt=workbench] { --plugin-tint: var(--ink-soft); }
  [data-ppt-stage-workspace] > .plugin-stage-detail-bar { min-width: 0; max-width: 100%; flex-wrap: wrap; justify-content: flex-end; }
  [data-ppt-stage-workspace] > .ppt-note { flex-shrink: 0; margin: 0 24px 16px; }
  .ppt-workspace > * { flex-shrink: 0; }
  .ppt-workspace {
    display: flex; flex-direction: column; gap: 16px;
    flex: 1; min-height: 0; max-width: 72rem; padding: 8px 24px 32px; overflow: auto;
  }
  .ppt-meta {
    display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) auto;
    gap: 12px 16px; align-items: end;
  }
  .ppt-field { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--muted); }
  .ppt-meta [data-ppt-title] { font-size: 15px; letter-spacing: -0.02em; color: var(--ink); }
  .ppt-slide-editor textarea.mw-textarea { min-height: 72px; max-height: 220px; resize: vertical; }
  .ppt-slide-editor textarea[data-ppt-slide-notes] { min-height: 48px; max-height: 120px; }
  .ppt-colors { display: flex; flex-wrap: wrap; gap: 12px 16px; padding-bottom: 4px; font-size: 12px; color: var(--muted); }
  .ppt-color-field { display: flex; flex-direction: column; gap: 8px; }
  .ppt-swatches { display: flex; flex-wrap: wrap; gap: 8px; }
  .ppt-swatch {
    width: 22px; height: 22px; padding: 0; border: 1px solid var(--line); border-radius: 6px;
    cursor: pointer; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--paper) 35%, transparent);
  }
  .ppt-swatch[aria-checked="true"] { box-shadow: 0 0 0 2px var(--action); }
  .ppt-split { display: grid; grid-template-columns: minmax(240px, 1fr) minmax(280px, 1.2fr); gap: 16px; min-height: 0; }
  .ppt-slides { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .ppt-slides-head { display: flex; align-items: center; gap: 8px; }
  .ppt-slides-head strong { font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); }
  .ppt-slides-head .mw-btn { flex: none; width: auto; }
  [data-ppt-slide-list] { display: flex; flex-direction: column; gap: 4px; }
  .ppt-slide-row { display: flex; align-items: center; gap: 4px; }
  .ppt-slide-row > button:first-child {
    display: flex; align-items: center; gap: 8px;
    flex: 1; min-width: 0; text-align: left; border: 0; background: transparent;
    color: inherit; font: inherit; padding: 8px 8px; border-radius: 6px; cursor: pointer;
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .ppt-slide-row > button:first-child:hover { background: var(--nav-hover); }
  .ppt-slide-row.is-selected > button:first-child {
    background: color-mix(in srgb, var(--ink-soft) 12%, transparent);
  }
  .ppt-slide-index {
    display: inline-grid; place-items: center; flex: none;
    width: 18px; height: 18px; border-radius: 4px;
    font-size: 11px; font-variant-numeric: tabular-nums;
    background: color-mix(in srgb, var(--ink-soft) 12%, transparent);
    color: var(--ink-soft);
  }
  .ppt-slide-row.is-selected .ppt-slide-index {
    background: color-mix(in srgb, var(--ink-soft) 22%, transparent);
    color: var(--ink);
  }
  .ppt-slide-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ppt-slide-copy { flex: none; margin-left: auto; }
  .ppt-slide-editor {
    display: flex; flex-direction: column; gap: 12px;
    padding: 12px; border-radius: 8px;
    background: color-mix(in srgb, var(--rail) 82%, var(--paper));
  }
  .ppt-preview { display: flex; flex-direction: column; gap: 16px; overflow: auto; padding: 4px; }
  .ppt-preview-item { display: flex; flex-direction: column; gap: 8px; }
  .ppt-card-notes { white-space: pre-wrap; margin: 0 0 4px; padding: 0 4px; font-size: 12px; color: var(--muted); }
  .ppt-card {
    aspect-ratio: 16 / 9; min-height: 140px; max-width: 100%; padding: 16px 24px; border-radius: 10px;
    border: 1px solid transparent; display: flex; flex-direction: column; justify-content: center; gap: 8px;
    transition: box-shadow var(--dur-hover, 130ms) var(--ease-quint);
  }
  .ppt-card.is-current {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink-soft) 72%, var(--focus));
  }
  .ppt-card h2, .ppt-card li, .ppt-card-notes { overflow-wrap: anywhere; }
  .ppt-placement-line { margin: 2px 0 10px; }
  [data-ppt-empty]:not([hidden]) ~ .ppt-placement-line { display: none; }
  .ppt-export-menu > summary { list-style: none; }
  @media (max-width: 600px) { .ppt-export-menu > .plugin-stage-more-actions { left: 0; right: auto; } }
  .ppt-present {
    --ppt-overlay: light-dark(var(--ink), var(--popover));
    position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; background: #000; outline: none; cursor: pointer; }
  .ppt-present-frame { display: grid; place-items: center; width: 100%; height: 100%; overflow: hidden; }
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
  .ppt-card h2 { margin: 0; font-size: 17px; font-weight: 500; }
  .ppt-card ul { margin: 0; padding-left: 16px; }
  .ppt-card-empty { margin: 0; font-size: 13px; font-weight: 400; color: var(--muted); }
  .ppt-note { margin: 0; font-size: 12px; color: var(--muted); }
  .ppt-note.is-error { color: var(--red); }
  .plugin-stage-detail-bar [data-ppt-editor-status].mw-status {
    flex: none; color: var(--status-tone, var(--muted)); font-size: 11px;
  }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }
  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
  @media (max-width: 900px) { .ppt-split { grid-template-columns: 1fr; } }
  @media (max-width: 720px) {
    .ppt-meta { grid-template-columns: 1fr; }
    .ppt-swatch { width: 44px; height: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .ppt-slide-row > button:first-child, .ppt-card, .ppt-swatch { transition: none; }
  }
  body.immersive-workbench .plugin-stage-workspace > .ppt-workspace { flex: 1; min-height: 0; }

  .ppt-outline-dialog .ppt-outline-text { min-height: 200px; font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; line-height: 1.6; }
  .ppt-outline-modes { margin: 12px 0 8px; }
  .ppt-outline-dialog [data-ppt-outline-ai-reason] { margin: 0 0 8px; }
  .ppt-outline-dialog .form-error { color: var(--red); font-size: 12px; margin: 8px 0 0; }
  .ppt-outline-reply { display: block; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }

  .ppt-outline-sources { margin: 0 0 12px; }
  .ppt-outline-dialog [data-ppt-outline-page-note] { margin: 4px 0 8px; }
`;

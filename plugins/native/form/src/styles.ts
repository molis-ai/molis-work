export const FORM_STYLES = `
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
  .form-stage-chrome { pointer-events: auto; }
  [data-form=workbench] { --plugin-tint: var(--ink-soft); }
  [data-form-stage-workspace] > .plugin-stage-detail-bar { position: relative; min-width: 0; max-width: 100%; flex-wrap: wrap; }
  .form-workspace > * { flex-shrink: 0; }
  [data-form-stage-workspace] > .form-status-note { flex-shrink: 0; }
  .form-tabs { display: flex; gap: 4px; margin-left: auto; }
  .form-tabs [data-form-tab=editor] { --tab-tone: var(--ink-soft); }
  .form-tabs [data-form-tab=preview] { --tab-tone: var(--tone-progress); }
  .form-tabs [data-form-tab=results] { --tab-tone: var(--tone-done); }
  .form-tabs .mw-btn { transition: background-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint); }
  .form-tabs .mw-btn.is-current {
    background: color-mix(in srgb, var(--tab-tone) 16%, var(--paper));
    color: var(--tab-tone);
  }
  .form-workspace {
    display: flex; flex-direction: column; gap: 16px;
    /* The editor reads as one centred column; the scroller stays full width so its bar sits at the edge. */
    flex: 1; min-height: 0; max-width: none; padding: 12px max(24px, calc((100% - 52rem) / 2)) 32px; overflow: auto; overscroll-behavior: contain;
  }
  .form-identity {
    display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 12px 16px;
  }
  .form-identity [data-form-title] { font-size: 15px; letter-spacing: -0.02em; color: var(--ink); }
  .form-field { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: var(--muted); }
  .form-toolbar, .form-prompt, .form-actions, .form-question-move {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  }
  .form-toolbar {
    padding: 8px 12px; border-radius: 10px;
    background: color-mix(in srgb, var(--plugin-tint, var(--ink)) 6%, var(--rail));
  }
  .form-toolbar strong { font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); }
  .form-toolbar .mw-select, .form-toolbar .mw-select-picker { width: 112px; flex: none; }
  .form-toolbar .mw-btn, .form-prompt .mw-btn, .form-actions .mw-btn { flex: none; width: auto; align-self: center; }
  .form-actions:has([data-form-submit][hidden]) { display: none; }
  .form-prompt { align-items: flex-end; max-width: 36rem; }
  .form-prompt .form-field { flex: 1 1 14rem; min-width: min(100%, 14rem); }
  [data-form-questions] { display: flex; flex-direction: column; gap: 12px; }
  .form-question .mw-select-picker { width: 100%; min-width: 0; }
  .form-question {
    display: grid; grid-template-columns: minmax(0, 1fr) 112px auto auto auto;
    gap: 8px; align-items: center; width: 100%;
    padding: 12px 12px 12px; border-radius: 8px;
    background: color-mix(in srgb, var(--rail) 82%, var(--paper));
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .form-question:hover { background: color-mix(in srgb, var(--plugin-tint, var(--ink)) 8%, var(--rail)); }
  .form-question > label { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 8px; white-space: nowrap; }
  .form-question-copy { grid-column: 1 / -1; justify-self: start; }
  .form-question-options { grid-column: 1 / -1; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
  .form-option-list { display: flex; flex-direction: column; gap: 8px; width: min(100%, 28rem); }
  .form-option-row { display: flex; align-items: center; gap: 8px; width: 100%; }
  .form-option-row .mw-input { flex: 1; min-width: 0; width: auto; }
  .form-question-options .mw-btn { flex: none; width: auto; }
  [data-form-pane=preview], [data-form-pane=results] { max-width: 40rem; }
  [data-form-pane]:not([hidden]) { animation: craft-rise var(--dur-move) var(--ease-quint); }
  [data-form-preview] {
    display: flex; flex-direction: column; gap: 24px;
    padding: 24px 24px; border-radius: 10px;
    background: color-mix(in srgb, var(--rail) 72%, var(--paper));
  }
  [data-form-pane=preview] .form-field { gap: 8px; }
  [data-form-pane=preview] .form-field > :first-child { color: var(--ink); font-size: 13px; }
  .form-preview-options { display: flex; flex-direction: column; gap: 4px; }
  .form-preview-rating { flex-direction: row; flex-wrap: wrap; gap: 8px 12px; }
  .form-preview-option {
    display: flex; align-items: center; gap: 8px;
    margin: 0 -8px; padding: 8px 8px; border-radius: 6px; cursor: pointer;
    color: var(--ink); font-size: 13px; font-weight: 400;
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .form-preview-option:hover, .form-preview-option:has(:focus-visible) {
    background: color-mix(in srgb, var(--ink-soft) 8%, transparent);
  }
  .form-question .mw-check-row { font-size: 12px; color: var(--muted); gap: 8px; align-items: center; }
  .form-preview-option .mw-check, .form-preview-option .mw-radio,
  .form-question .mw-check {
    width: 16px; height: 16px; margin: 0;
  }
  .form-preview-option .mw-check, .form-preview-option .mw-radio,
  .form-question .mw-check:where(:not(:checked)) {
    border-color: var(--muted);
    background: var(--paper);
  }
  .form-preview-empty, [data-form-result-summary] { margin: 0; font-size: 13px; color: var(--ink); }
  [data-form-result-list] { display: flex; flex-direction: column; gap: 12px; }
  .form-result {
    display: flex; flex-direction: column; gap: 8px;
    max-width: 36rem; padding: 12px 16px; border-radius: 8px;
    background: color-mix(in srgb, var(--rail) 82%, var(--paper));
  }
  .form-result strong { font-size: 12px; font-weight: 500; color: var(--muted); }
  .form-result p {
    display: grid; grid-template-columns: minmax(7rem, 12rem) minmax(0, 1fr);
    gap: 12px; margin: 0; font-size: 13px;
  }
  .form-result p span:first-child { color: var(--muted); }
  .form-result p span:last-child { color: var(--ink); overflow-wrap: anywhere; white-space: pre-wrap; }
  .form-export-panel { max-width: 36rem; }
  .form-export-panel summary { cursor: pointer; font-size: 12px; color: var(--muted); }
  .form-status-note { margin: 0 24px 16px; max-width: 40rem; font-size: 12px; color: var(--muted); }
  .form-status-note.is-error { color: var(--red); }
  .form-export { margin: 8px 0 0; padding: 12px; border-radius: 8px; background: var(--rail); white-space: pre-wrap; font-size: 12px; }
  .plugin-stage-detail-bar [data-form-editor-status].mw-status {
    flex: none; color: var(--status-tone, var(--muted)); font-size: 11px;
  }
  .plugin-stage-list .mw-empty { max-width: min(100%, 30em); padding: 8px 8px 16px; }
  @media (max-width: 720px) {
    .form-identity { grid-template-columns: 1fr; }
    .form-question { grid-template-columns: minmax(0, 1fr) auto auto; }
    .form-question > [data-question-title] { grid-column: 1 / -1; min-width: 0; }
    .form-question > .mw-select, .form-question > .mw-select-picker { grid-column: 1; }
    .form-question > .mw-check-row { grid-column: 2 / -1; min-height: 44px; }
    .form-question-move { grid-column: 1 / 3; }
    .form-question [data-question-move], .form-question [data-question-remove],
    .form-question [data-option-remove] { min-width: 44px; min-height: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-form-pane]:not([hidden]) { animation: none; }
    .form-question, .form-tabs .mw-btn, .form-preview-option { transition: none; }
  }
  dialog.mw-dialog.creative-confirm { width: min(360px, calc(100vw - 32px)); }
  .creative-confirm-form { display: flex; flex-direction: column; gap: 16px; padding: 16px 24px 16px; }
  .creative-confirm-form p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--ink); }
  .creative-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
  body.immersive-workbench .plugin-stage-workspace > .form-workspace { flex: 1; min-height: 0; }

  .form-placement-line { margin: 2px 0 10px; }
  [data-form-empty]:not([hidden]) ~ .form-placement-line { display: none; }
  /* The button may wrap to either side of the toolbar. Keep the panel inside the toolbar's width. */
  .form-share-menu { position: static; }
  .form-share-menu > .plugin-stage-more-actions {
    --form-export-width: 16rem;
    right: 12px; min-width: 0; width: min(var(--form-export-width), calc(100% - 24px));
  }
  .form-share-menu > .plugin-stage-more-actions > .mw-btn { white-space: normal; text-align: start; }
  @supports (right: anchor(--form-export right)) {
    .form-share-menu > summary { anchor-name: --form-export; }
    .form-share-menu > .plugin-stage-more-actions {
      top: calc(anchor(--form-export bottom, 100%) + 6px);
      right: clamp(12px, anchor(--form-export right, 12px), calc(100% - var(--form-export-width) - 12px));
    }
  }
  .form-collect-state { white-space: nowrap; }
  .form-collect-help { margin: 14px 0 0; }
  .form-results-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
  .form-results-head p { margin: 0; font-weight: 500; }
  .form-results-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .form-result-stats { display: grid; gap: 10px; margin-bottom: 14px; }
  .form-stats-origin { margin: 0; color: var(--muted); font-size: 12px; }
  .form-stat { display: grid; gap: 4px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; }
  .form-stat small { color: var(--muted); }
  .form-stat-bars { display: grid; gap: 4px; margin-top: 4px; }
  .form-stat-bars > div { display: grid; grid-template-columns: minmax(80px, 160px) 1fr 32px; align-items: center; gap: 8px; font-size: 12px; }
  .form-stat-track { height: 8px; border-radius: 4px; background: var(--nav-hover); overflow: hidden; }
  .form-stat-track i { display: block; height: 100%; background: var(--blue); border-radius: 4px; }
  .form-stat-count { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
  .form-stat-texts { margin: 4px 0 0; padding-left: 1.1em; color: var(--ink-soft, var(--ink)); white-space: pre-wrap; overflow-wrap: anywhere; }
  .form-result-details > summary { cursor: pointer; color: var(--muted); margin-bottom: 8px; }
  .form-fill-page { position: fixed; inset: 0; z-index: 90; overflow: auto; background: var(--page, var(--canvas)); padding: 40px 16px; }
  .form-fill-sheet { max-width: 640px; margin: 0 auto; padding: 28px; background: var(--paper); border: 1px solid var(--line); border-radius: 14px; display: grid; gap: 14px; }
  .form-fill-sheet h1 { margin: 0; font-size: 24px; font-weight: 600; }
  .form-fill-kicker { margin: 0; color: var(--muted); font-size: 12px; }
  .form-fill-lede { margin: 0; color: var(--muted); }
  /* A title, description or question of any length wraps inside the sheet instead of widening it. */
  .form-fill-sheet h1, .form-fill-lede, .form-fill-fields .form-field > :first-child { overflow-wrap: anywhere; min-width: 0; }
  .form-fill-fields { display: grid; gap: 16px; }
  .form-fill-error { margin: 0; color: var(--red); min-height: 1.2em; }
  .form-fill-actions { display: flex; justify-content: space-between; gap: 8px; }

  .form-add-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 8px 0 16px; }
  .form-add-row .form-add-types { flex-wrap: wrap; }
  .form-add-row .mw-toggle { height: 28px; min-height: 28px; padding: 0 10px; font-size: 12px; }
`;

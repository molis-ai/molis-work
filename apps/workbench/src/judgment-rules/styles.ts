export const FUNCTIONS_STYLES = `
  [data-functions=workbench] { --plugin-tint: var(--ink-soft); }
  .capabilities-stage-chrome { pointer-events: auto; }
  .capabilities-editor {
    display: flex; flex-direction: column;
    flex: 1; min-width: 0; min-height: 0;
    max-width: none; padding: 0; overflow: hidden;
  }
  .capabilities-steps { display: flex; flex: none; gap: 8px; padding: 16px 24px; border-bottom: 1px solid var(--line); }
  .capabilities-steps button { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font: inherit; cursor: pointer; }
  .capabilities-steps .capabilities-step-number { display: grid; place-items: center; flex: none; width: 22px; height: 22px; border: 1px solid var(--line-strong); border-radius: 50%; font-size: 12px; font-variant-numeric: tabular-nums; }
  .capabilities-steps button[aria-current] { background: var(--nav-active); color: var(--ink); }
  .capabilities-steps button[aria-current] .capabilities-step-number { background: var(--ink); color: var(--paper); border-color: var(--ink); }
  .capabilities-steps button:hover { color: var(--ink); background: var(--nav-hover); }
  .capabilities-columns { flex: 1; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .capabilities-col { max-width: 800px; margin: 0 auto; min-width: 0; display: flex; flex-direction: column; gap: 24px; padding: 32px 32px 32px; animation: craft-rise var(--dur-move) var(--ease-quint); }
  .capabilities-col[hidden] { display: none; }
  .capabilities-section-heading h2 { font-size: 24px; line-height: 1.35; font-weight: 500; letter-spacing: -.02em; color: var(--ink); margin: 0 0 8px; }
  .capabilities-section-heading p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .capabilities-editor-footer { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px; border-top: 1px solid var(--line); padding: 16px 24px; background: var(--paper); }
  .capabilities-feedback { min-width: 0; display: grid; gap: 4px; }
  .capabilities-save-status { justify-self: start; font-size: 12px; color: var(--muted); }
  .capabilities-save-status.mw-status { color: var(--status-tone); }
  /* A deleted rule's undo sits above the list; empty, the live region stays in the tree and takes no room. */
  .capabilities-undo:empty { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .capabilities-undo { margin: 0 0 12px; }
  .capabilities-editor-footer .capabilities-actions { flex: none; }
  .capabilities-details { border-top: 1px solid var(--line); padding-top: 16px; min-width: 0; }
  .capabilities-details > summary { cursor: pointer; color: var(--ink-soft); font-size: 13px; padding: 4px 0; }
  .capabilities-details[open] > summary { margin-bottom: 12px; }
  .capabilities-details > .capabilities-field, .capabilities-details > .capabilities-hint { margin-bottom: 12px; }
  .capabilities-context-note { font-size: 12px; line-height: 1.6; color: var(--ink-soft); margin: 8px 0 0; }
  .capabilities-release { border-top: 1px solid var(--line); padding-top: 24px; display: flex; flex-direction: column; gap: 12px; }
  .capabilities-release h3 { margin: 0; font-size: 15px; font-weight: 500; }
  .capabilities-release > button { align-self: flex-start; }
  .capabilities-option-key { min-width: 0; padding-top: 24px; }
  .capabilities-option-key summary { font-size: 12px; color: var(--muted); cursor: pointer; }
  .capabilities-option-key input { margin-top: 8px; width: 100%; min-width: 0; }
  .capabilities-criterion > button { margin-top: 16px; }
  [data-functions-criteria], [data-functions-map], [data-functions-samples] { display: grid; gap: 12px; }
  [data-functions=workbench] :is(button, input, textarea, select, summary):focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  @media (prefers-reduced-motion: reduce) { .capabilities-col { animation: none; } }
  .capabilities-name .mw-input { font-size: 16px; font-weight: 500; letter-spacing: -0.02em; }
  .capabilities-field { display: flex; flex-direction: column; gap: 8px; font-size: 13px; color: var(--ink-soft); }
  .capabilities-field small { color: var(--muted); font-size: 11px; }
  .capabilities-field textarea.mw-input { min-height: 88px; resize: vertical; white-space: pre-wrap; }
  .capabilities-fieldset {
    margin: 0; padding: 0; border: 0;
    display: flex; flex-direction: column; gap: 8px;
  }
  .capabilities-fieldset legend {
    padding: 0; margin: 0 0 4px;
    font-size: 13px; font-weight: 500; color: var(--ink);
  }
  .capabilities-hint { margin: 0; font-size: 12px; line-height: 1.45; color: var(--muted); }
  .capabilities-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .capabilities-chip {
    display: inline-flex; align-items: center; gap: 8px;
    margin: 0; padding: 8px 12px; border-radius: 8px;
    background: color-mix(in srgb, var(--rail) 82%, var(--paper));
    color: var(--ink); font-size: 12px; cursor: pointer;
  }
  .capabilities-chip:hover, .capabilities-chip:has(:focus-visible) {
    background: var(--nav-hover);
  }
  .capabilities-chip:has(:checked) {
    background: var(--surface-soft);
  }
  .capabilities-chip.is-related {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .capabilities-chip .mw-check { width: 14px; height: 14px; margin: 0; }
  .capabilities-dest-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .capabilities-dest {
    display: grid; gap: 4px; width: 100%;
    margin: 0; padding: 16px 16px; border: 1px solid transparent; border-radius: 8px;
    background: color-mix(in srgb, var(--rail) 82%, var(--paper));
    color: var(--ink); text-align: left; cursor: pointer;
  }
  .capabilities-dest:hover, .capabilities-dest:focus-visible {
    background: var(--nav-hover);
  }
  .capabilities-dest.is-related {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .capabilities-dest.is-current {
    border-color: var(--ink-soft);
    background: var(--surface-soft);
  }
  .capabilities-dest[disabled] { opacity: 0.48; cursor: not-allowed; }
  .capabilities-dest strong { font-size: 13px; font-weight: 500; }
  .capabilities-dest small { font-size: 12px; line-height: 1.4; color: var(--muted); }
  .capabilities-criteria, .capabilities-samples, .capabilities-try, .capabilities-map, .capabilities-palette {
    display: flex; flex-direction: column; gap: 12px;
  }
  .capabilities-try {
    margin-top: 0; padding: 0;
  }
  .capabilities-criteria-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .capabilities-criteria-head strong { font-size: 13px; font-weight: 500; color: var(--ink); }
  .capabilities-option-group { display: flex; flex-direction: column; gap: 8px; margin: 0 0 4px; }
  .capabilities-option-group > span {
    font-size: 11px; color: var(--muted); letter-spacing: 0.01em;
  }
  .capabilities-palette-row, .capabilities-map-row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center;
    margin: 0; padding: 8px 12px; border-radius: 8px;
    background: color-mix(in srgb, var(--paper) 70%, transparent);
  }
  .capabilities-palette-row { grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--line); border-radius: 0; padding: 12px 0; }
  .capabilities-palette-row > span:first-child { grid-column: 1; }
  .capabilities-palette-row .capabilities-effect { grid-column: 1; grid-row: 2; }
  .capabilities-palette-row > button { grid-column: 2; grid-row: 1 / 3; }
  .capabilities-palette-row strong, .capabilities-map-row strong {
    font-size: 13px; font-weight: 500; color: var(--ink);
  }
  .capabilities-palette-row small {
    display: block; font-size: 11px; color: var(--muted);
    white-space: normal; overflow-wrap: anywhere; line-height: 1.6;
  }
  .capabilities-map-row :is(.mw-select, .mw-select-picker) { min-width: 0; }
  .capabilities-effect {
    flex: none; font-size: 11px; color: var(--muted);
  }
  .capabilities-effect:not([data-effect="read"]) { color: var(--ink-soft); }
  .capabilities-noul-fields { display: flex; flex-direction: column; gap: 8px; }
  .capabilities-criterion {
    display: grid; grid-template-columns: minmax(0, 1fr) minmax(64px, .3fr) auto; gap: 8px; align-items: start;
  }
  .capabilities-criterion:has([data-score-level]) { grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; }
  .capabilities-criterion > [data-score-level] ~ .mw-btn { margin-top: 0; }
  .capabilities-criterion [data-score-index] { align-self: center; font-size: 11px; color: var(--muted); }
  .capabilities-sample { display: flex; align-items: center; gap: 8px; }
  .capabilities-sample [data-sample-load] { flex: none; }
  .capabilities-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .capabilities-note { margin: 0; font-size: 12px; color: var(--muted); }
  .capabilities-note.is-error { color: var(--red); }
  .capabilities-preview, .capabilities-usages {
    display: flex; flex-direction: column; gap: 8px;
    margin: 0; padding: 12px; border-radius: 8px;
    background: color-mix(in srgb, var(--paper) 78%, transparent);
    font-size: 12px; line-height: 1.45;
  }
  .capabilities-preview[hidden], .capabilities-usages:empty, .capabilities-map[hidden], .capabilities-palette:empty { display: none; }
  .capabilities-preview-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .capabilities-preview-head strong { font-weight: 500; }
  .capabilities-preview-head small { color: var(--muted); }
  .capabilities-usages strong { font-size: 12px; font-weight: 500; color: var(--ink); }
  .capabilities-usages p { margin: 0; color: var(--ink-soft); }
  .capabilities-usage-target { display: grid; gap: 8px; padding-top: 8px; overflow-wrap: anywhere; }
  .capabilities-usages .mw-btn { align-self: start; }
  .capabilities-meter { height: 6px; border-radius: 99px; background: var(--line); overflow: hidden; }
  .capabilities-meter > i { display: block; height: 100%; background: var(--ink); }
  .capabilities-probability { display: grid; grid-template-columns: minmax(0, 1fr) 1fr 48px; gap: 8px; align-items: center; }
  .capabilities-probability code, .capabilities-score-legend code { font-size: 12px; font-family: inherit; overflow-wrap: anywhere; }
  .capabilities-preview-head strong { overflow-wrap: anywhere; }
  .capabilities-preview-head small { flex: none; }
  .capabilities-score-legend { display: flex; flex-wrap: wrap; gap: 8px; }
  .capabilities-score-legend span { display: flex; gap: 8px; align-items: baseline; color: var(--muted); }
  .capabilities-score-legend span.is-chosen { color: var(--ink); }
  .capabilities-create-choices { display: grid; gap: 8px; }
  .capabilities-create-choices .mw-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; height: auto; padding: 12px 16px; }
  .capabilities-create-choices small { color: var(--muted); font-weight: 400; }
  body.immersive-workbench .plugin-stage-workspace > .capabilities-editor {
    flex: 1; min-height: 0;
  }
  @media (max-width: 760px) {
    .capabilities-steps { gap: 4px; padding: 12px 12px; }
    /* Narrow: the current step keeps its name on one line and takes the room; the others keep only their number, the name still read out. */
    .capabilities-steps button { flex: none; justify-content: center; gap: 6px; padding: 8px 12px; min-width: 44px; min-height: 44px; font-size: 12px; }
    .capabilities-steps button[aria-current] { flex: 1; min-width: 0; justify-content: flex-start; }
    .capabilities-steps .capabilities-step-number { width: 19px; height: 19px; }
    .capabilities-steps .capabilities-step-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .capabilities-steps button:not([aria-current]) .capabilities-step-label { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); border: 0; }
    .capabilities-col { padding: 24px 16px; gap: 24px; }
    .capabilities-section-heading h2 { font-size: 20px; }
    .capabilities-editor-footer { padding: 12px 16px; align-items: stretch; flex-direction: column; gap: 8px; }
    .capabilities-editor-footer .capabilities-actions { justify-content: flex-end; }
    .capabilities-editor .mw-btn, .capabilities-editor summary, .capabilities-chip { min-height: 44px; }
    .capabilities-dest-list { grid-template-columns: 1fr; }
    .capabilities-map-row { grid-template-columns: 1fr; }
    .capabilities-option-key { padding-top: 16px; }
    .capabilities-criterion { grid-template-columns: minmax(0, 1fr) 52px auto; gap: 8px; }
    .capabilities-option-key[open] { grid-column: 1 / -1; grid-row: 2; padding: 0; }
  }
`;

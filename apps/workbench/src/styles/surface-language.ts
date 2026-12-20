/** Linear × coss: continuous pages, quiet transient surfaces.
 * Page navigation stays in the workspace; dialog semantics keep draft focus protected.
 *
 * Two geometries share one set of form internals. Creating or picking an item is a centred modal
 * sized to its content; editing an existing Session's relations stays an edge-attached sheet.
 */
const EDITOR_DIALOG = 'body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker])';

export const SURFACE_LANGUAGE_STYLES = `
  .plugin-stage-detail-bar .plugin-stage-back { flex: none; margin-left: -8px; }

  /* Shared form internals for centred creation/picking dialogs. */
  ${EDITOR_DIALOG} { position: fixed; inset: var(--tab-strip-h, 32px) 0 0 auto; margin: 0; width: min(560px, 100vw); max-width: 100vw; height: calc(100dvh - var(--tab-strip-h, 32px)); max-height: calc(100dvh - var(--tab-strip-h, 32px)); padding: 0; border: 0; border-left: 1px solid var(--line); border-radius: 0; background: var(--paper); color: var(--ink); box-shadow: none; overflow: hidden; transform: none; animation: none; transition: opacity 130ms var(--ease-quint), overlay 130ms allow-discrete, display 130ms allow-discrete; }
  ${EDITOR_DIALOG}::backdrop { background: var(--scrim); backdrop-filter: none; }
  ${EDITOR_DIALOG} > form { height: 100%; max-height: 100%; min-height: 0; }
  ${EDITOR_DIALOG} > .dialog-shell { border: 0; border-radius: 0; box-shadow: none; }
  ${EDITOR_DIALOG} .dialog-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; align-content: start; gap: 12px; padding: 16px 24px; }
  ${EDITOR_DIALOG} > form > section { flex: 1; min-height: 0; overflow: auto; align-content: start; gap: 12px; padding: 16px 24px; }
  ${EDITOR_DIALOG} > form > header { border-bottom: 1px solid var(--line); }
  ${EDITOR_DIALOG} header p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  ${EDITOR_DIALOG} label { font-size: 13px; color: var(--ink-soft); align-content: start; gap: 4px; }
  ${EDITOR_DIALOG} :is(input:not([type=checkbox]), select, textarea) { font-size: 13px; }
  ${EDITOR_DIALOG} header button[data-dialog-close] { flex: none; width: 40px; height: 40px; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--muted); }
  ${EDITOR_DIALOG} header button[data-dialog-close]:hover { background: var(--nav-hover); color: var(--ink); }
  ${EDITOR_DIALOG} header button[data-dialog-close] svg { width: 16px; height: 16px; }
  ${EDITOR_DIALOG} .dialog-icon { display: none; }
  ${EDITOR_DIALOG} h2 { font-size: 17px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.015em; }
  ${EDITOR_DIALOG} :is(header, footer) { box-shadow: none; }
  ${EDITOR_DIALOG} > form > header { padding: 16px 24px 12px; }
  ${EDITOR_DIALOG} > form > footer { padding: 12px 24px; }
  ${EDITOR_DIALOG} .frame-picker-list { flex: 1; }
  ${EDITOR_DIALOG} .form-disclosure { margin-top: 4px; padding-top: 0; }
  ${EDITOR_DIALOG} .form-disclosure > summary { min-height: 44px; display: flex; align-items: center; padding-block: 8px; }
  /* Creation reads as writing, not as filling a form: two borderless lines and one quiet
   * disclosure. Labels become placeholders; the example disappears the moment you start. */
  ${EDITOR_DIALOG} .mw-form__header { padding-bottom: 0; align-items: center; }
  ${EDITOR_DIALOG} .create-compose { display: grid; gap: 4px; }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome) {
    width: 100%;
    padding: 8px 8px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink);
    font: inherit;
    resize: none;
    outline: none;
  }
  ${EDITOR_DIALOG} .create-compose .create-compose-title { font-size: 20px; line-height: 1.4; letter-spacing: -.02em; }
  ${EDITOR_DIALOG} .create-compose .create-compose-outcome { --fit-max: 260px; min-height: 62px; font-size: 13px; line-height: 1.65; color: var(--ink-soft); }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome)::placeholder { color: var(--faint); }
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome):focus,
  ${EDITOR_DIALOG} .create-compose :is(.create-compose-title, .create-compose-outcome):focus-visible {
    outline: none;
    background: var(--nav-hover);
    box-shadow: inset 0 0 0 1px var(--ink);
  }
  ${EDITOR_DIALOG} .create-compose-example {
    margin: 0 0 4px;
    padding: 0 8px;
    color: var(--faint);
    font-size: 11px;
    line-height: 1.6;
    transition: opacity var(--dur-hover) var(--ease-quint);
  }
  ${EDITOR_DIALOG} .create-compose-example[hidden] { display: block; opacity: 0; height: 0; margin: 0; overflow: hidden; }

  /* Everything beyond the two lines is one opt-in step, never three stacked walls. */
  ${EDITOR_DIALOG} .create-more { margin-top: 12px; padding: 0; border-top: 1px solid var(--line); }
  ${EDITOR_DIALOG} .create-more > summary {
    min-height: 34px;
    padding: 0 8px;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  ${EDITOR_DIALOG} .create-more > summary:hover { color: var(--ink); }
  ${EDITOR_DIALOG} .create-more[open] > summary { color: var(--ink); }
  ${EDITOR_DIALOG} .create-more > .mw-collapsible__body { gap: 0; padding: 0; }
  ${EDITOR_DIALOG} .create-more-group { display: grid; gap: 12px; padding: 12px 8px; margin: 0; border: 0; }
  ${EDITOR_DIALOG} .create-more-group + .create-more-group { border-top: 1px solid var(--line); }
  ${EDITOR_DIALOG} .create-more-group h3, ${EDITOR_DIALOG} .create-more-group legend {
    margin: 0; padding: 0; float: none; font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink);
  }
  ${EDITOR_DIALOG} .create-more-group > p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  ${EDITOR_DIALOG} .create-more-group .relation-preview { color: var(--faint); }

  /* The keyboard route to the primary action sits with it, quiet and left of Cancel. */
  ${EDITOR_DIALOG} .dialog-submit-hint {
    margin-right: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--faint);
    font: inherit;
    font-size: 11px;
    letter-spacing: .04em;
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }

  /* Creation and picking float in the middle: content height, rounded, scrim behind. */
  ${EDITOR_DIALOG} {
    /* inset:0 + margin:auto only centres a definite box; auto height needs the translate form. */
    position: fixed;
    inset: auto;
    top: 50%;
    left: 50%;
    translate: -50% -50%;
    margin: 0;
    width: min(560px, calc(100vw - 48px));
    max-width: calc(100vw - 48px);
    height: auto;
    max-height: min(calc(100dvh - 96px), 720px);
    border: 0;
    border-radius: var(--radius-surface, 12px);
    box-shadow: var(--lift-3, var(--control-shadow)), inset 0 1px 0 var(--edge-highlight, transparent);
    transition: opacity 130ms var(--ease-quint), overlay 130ms allow-discrete, display 130ms allow-discrete;
  }
  ${EDITOR_DIALOG}::backdrop { background: var(--scrim); }
  ${EDITOR_DIALOG} > form { height: auto; max-height: min(calc(100dvh - 96px), 720px); }
  ${EDITOR_DIALOG} > .dialog-shell { border: 0; border-radius: 0; box-shadow: none; }
  @starting-style { ${EDITOR_DIALOG}[open] { opacity: 0; transform: translateY(6px) scale(.985); } }
  @media (max-width: 760px) {
    ${EDITOR_DIALOG} { width: calc(100vw - 24px); max-width: calc(100vw - 24px); max-height: calc(100dvh - 32px); border-left: 0; }
    ${EDITOR_DIALOG} > form { max-height: calc(100dvh - 32px); }
    ${EDITOR_DIALOG} > form > header { padding: 16px; }
    ${EDITOR_DIALOG} > form > section, ${EDITOR_DIALOG} .dialog-body { padding: 16px; }
    ${EDITOR_DIALOG} :is(input:not([type=checkbox]), select, textarea) { font-size: 16px; }
    ${EDITOR_DIALOG} header button[data-dialog-close] { min-height: 44px; min-width: 44px; }
    ${EDITOR_DIALOG} > form > footer { padding: 12px 16px; }
    .plugin-stage-back { width: 44px; min-height: 44px; }
  }
  /* Search and irreversible confirmations stay floating on the standard lift-3 overlay layer. */
  body :is(.global-search-dialog, .runtime-plan-dialog) { border-radius: var(--radius-surface, 12px); box-shadow: var(--lift-3); }
  body :is(.global-search-dialog, .runtime-plan-dialog)::backdrop { background: var(--scrim); backdrop-filter: none; }
  @media (prefers-reduced-motion: reduce) { ${EDITOR_DIALOG}, ${EDITOR_DIALOG}::backdrop { animation: none; transition: none; } }
`;

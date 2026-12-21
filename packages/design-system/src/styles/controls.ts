/** Shared button presentation, used by the workbench and embedded conversations. */
export const CONTAINED_FOCUS = "outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: var(--focus-stroke-inset, 1px); box-shadow: none";
export const BUTTON_STYLES = `
  .mw-failure-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    margin-top: 10px;
    white-space: normal;
    > .mw-btn {
      max-width: 100%; white-space: normal; overflow-wrap: anywhere;
      @media (max-width: 600px), (pointer: coarse) { min-height: 44px; }
    }
    /* A diagnostic's inline hit area must not reach into a wrapped action. */
    > [data-molis-call-id] { --reach: 0px; min-height: 28px; }
  }
  .mw-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid transparent;
    border-radius: var(--radius-control, 8px);
    background: var(--control-fill);
    color: var(--ink);
    font: inherit;
    font-size: var(--type-control-size);
    font-weight: var(--weight-control);
    line-height: var(--type-control-line-height);
    letter-spacing: -.01em;
    box-shadow: none;
    cursor: pointer;
    text-decoration: none;
    white-space: nowrap;
    appearance: none;
    transition-property: background-color, color, border-color, box-shadow, opacity, transform;
    transition-duration: var(--dur-hover);
    transition-timing-function: var(--ease-quint);
    &:active:not(:disabled) { transform: scale(.985); }
    svg { width: 14px; height: 14px; flex: none; }
    /* Disabled reads as switched off, not as a faded live button: muted words, and the filled kinds give up their fill for a flat wash.
       A loading button keeps its own look. */
    &:disabled:not([data-loading]) { cursor: not-allowed; color: color-mix(in srgb, var(--ink) 35%, transparent); box-shadow: none; }
    /* With an icon the button keeps its words while it works: the spinner takes the icon's slot, so the width holds. */
    > .mw-spinner { display: inline-grid; place-items: center; width: 16px; height: 16px; }
    &[data-loading] {
      pointer-events: none;
      > :not(.mw-spinner) { visibility: hidden; animation: mw-loading-out var(--dur-move) var(--ease-quint) var(--dur-move) backwards; }
      > .mw-spinner { position: absolute; visibility: visible; animation: mw-loading-in var(--dur-move) var(--ease-quint) var(--dur-move) both; }
      > svg { display: none; }
      &:has(> svg) {
        > [data-slot="button-label"] { visibility: visible; animation: none; }
        > .mw-spinner { position: static; width: 14px; height: 14px; }
      }
    }
  }
  @media (prefers-reduced-motion: reduce) { .mw-btn:active:not(:disabled) { transform: none; } }
  .mw-btn:focus-visible { ${CONTAINED_FOCUS}; }
  .mw-btn:is(.mw-btn--primary, .mw-btn--secondary, .mw-btn--danger):disabled:not([data-loading]) {
    border-color: transparent; background: color-mix(in srgb, var(--ink) 5%, transparent);
  }
  body .mw-btn:active { filter: none; }
  .mw-btn--sm { min-height: 28px; }
  .mw-btn--md { min-height: 32px; }
  .mw-btn--lg { min-height: 36px; padding-inline: 16px; svg { width: 16px; height: 16px; } }
  .mw-btn--icon, .mw-btn--icon-only {
    width: var(--control-h);
    min-width: var(--control-h);
    padding: 0;
    &.mw-btn--sm { width: 28px; min-width: 28px; }
  }
  .mw-btn--primary {
    border-color: var(--action);
    background: var(--action);
    color: var(--action-ink);
    box-shadow: var(--lift-1), inset 0 1px 0 color-mix(in srgb, #fff 18%, transparent);
    &:is(:hover, [aria-pressed="true"]):not(:disabled) {
      background: var(--action-hover);
      border-color: var(--action-hover);
      box-shadow: var(--lift-1), inset 0 1px 0 color-mix(in srgb, #fff 20%, transparent);
    }
  }
  .mw-btn--primary:is(:active, [aria-expanded="true"]):not(:disabled) {
    background: var(--action-hover, var(--action)); border-color: var(--action-hover, var(--action));
  }
  /* Secondary is a crisp paper-bordered action that reads cleanly on both sunlit sheets and recessed wells. */
  .mw-btn--secondary {
    border-color: var(--control-border);
    background: var(--paper);
    color: var(--ink);
    box-shadow: 0 1px 1.5px color-mix(in srgb, var(--shadow-color) 4%, transparent), inset 0 1px 0 var(--edge-highlight);
    &:hover:not(:disabled) { border-color: var(--line-strong); background: var(--surface-soft); }
  }
  .mw-btn--ghost {
    border-color: transparent; background: transparent; color: var(--ink-soft);
    &:hover:not(:disabled) { background: var(--nav-hover); color: var(--ink); }
    /* A ghost with words keeps an outline, so a button never reads as plain text; one that is only an icon stays bare. */
    &:not(.mw-btn--icon, .mw-btn--icon-only) { border-color: var(--line-strong); }
  }
  /* Pressed/expanded state on ghost & secondary uses low-specificity :where() after base rules so it wins over
     .mw-btn--ghost without overriding higher-specificity page option pills (Batch 03 / VUX-55). */
  :where(.mw-btn--secondary, .mw-btn--ghost):where([aria-expanded="true"], [aria-pressed="true"]):not(:disabled) {
    background: var(--nav-active);
    color: var(--ink);
  }
  :is(.mw-btn--secondary, .mw-btn--ghost):active:not(:disabled) { background: var(--nav-press); }
  /* Danger is a red wash with red words: it warns without shouting louder than the primary beside it. */
  .mw-btn--danger {
    border-color: color-mix(in srgb, var(--red) 18%, transparent);
    background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red);
    &:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 16%, transparent); }
    &:active:not(:disabled) { background: color-mix(in srgb, var(--red) 22%, transparent); }
  }
  .mw-btn--danger-outline {
    border-color: color-mix(in srgb, var(--red) 30%, transparent);
    background: transparent;
    color: var(--red);
    &:hover:not(:disabled) {
      border-color: color-mix(in srgb, var(--red) 46%, var(--control-border));
      background: color-mix(in srgb, var(--red) 8%, var(--paper));
    }
    &:disabled { border-color: var(--line); }
  }
  .mw-btn--link {
    min-height: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    &:hover:not(:disabled) {
      color: var(--accent-strong);
      text-decoration: underline;
      text-underline-offset: 3px;
      background: transparent;
    }
    &:active:not(:disabled) { color: var(--accent-strong); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  @keyframes mw-loading-out { from { opacity: 1; visibility: visible; } to { opacity: 0; visibility: hidden; } }

`;

/** Core Coss control and dialog/popover motion rules shared by plugin frames (102-1). */
export const PLUGIN_COSS_CONTROL_STYLES = `
  html[data-density="compact"] body.immersive-workbench { --control-h: 28px; }

  body { caret-color: var(--ink); }
  ::selection { background: var(--blue-soft); color: var(--ink); }
  :where(button, a, summary, input, select, textarea) { -webkit-tap-highlight-color: transparent; }
  :where(button, a, summary) { transition-property: background-color, color, border-color, box-shadow; transition-duration: var(--dur-hover); transition-timing-function: var(--ease-quint); }
  :where(input, select, textarea) { accent-color: var(--action); }
  :where(button:disabled, [aria-disabled="true"]) { cursor: not-allowed; }

  .tree-create {
    height: var(--control-h);
    border: 1px solid transparent; border-radius: var(--radius-control);
    background: var(--control-fill); color: var(--ink); box-shadow: none; font-weight: var(--weight-control);
    &:hover { background: var(--nav-hover); color: var(--ink); }
  }
  :where(button:not(:disabled), summary):active { filter: brightness(.94); }
  :where(input, textarea, select) { transition: border-color 130ms var(--ease-quint), box-shadow 130ms var(--ease-quint); }
  :where(dialog) {
    transition-property: opacity, transform, overlay, display; transform: translateY(8px) scale(.98);
    &, &::backdrop { transition-duration: var(--dur-hover); transition-timing-function: var(--ease-quint); transition-behavior: allow-discrete; opacity: 0; }
    &[open] { transform: none; &, &::backdrop { opacity: 1; transition-duration: var(--dur-move); } }
    &::backdrop { background: var(--scrim); transition-property: opacity, overlay, display; }
  }
  @starting-style { :where(dialog[open]) { opacity: 0; transform: translateY(8px) scale(.98); &::backdrop { opacity: 0; } } }
  [popover]:popover-open { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  .form-actions { --control-h: 36px; > button { min-height: 36px; } }
  body.immersive-workbench :focus-visible:not([class^="mw-"]) {
    outline: var(--focus-stroke);
    outline-offset: var(--focus-stroke-inset);
  }
  @media (max-width: 760px) {
    :is(.mw-btn--primary, .mw-btn--secondary, .mw-btn--danger, .form-actions > button) { min-height: 44px; }
    .form-actions { --control-h: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }
    :where(dialog) { transform: none; }
  }
`;

/** Shared Coss surfaces and controls. Loaded last by each page renderer. */
export const COSS_CONTROL_STYLES = `
  html[data-density="compact"] :is(body.immersive-workbench, body.settings-page, body.project-preferences-page) { --control-h: 28px; }

  body { caret-color: var(--ink); }
  ::selection { background: var(--blue-soft); color: var(--ink); }
  :where(button, a, summary, input, select, textarea) { -webkit-tap-highlight-color: transparent; }
  :where(button, a, summary) { transition-property: background-color, color, border-color, box-shadow; transition-duration: var(--dur-hover); transition-timing-function: var(--ease-quint); }
  :where(input, select, textarea) { accent-color: var(--action); }
  :where(button:disabled, [aria-disabled="true"]) { cursor: not-allowed; }

  /* Create and filter in a plugin toolbar are soft buttons: a wash, no outline, the control height. */
  body.immersive-workbench .tree-create,
  body.immersive-workbench [data-tree-filter-trigger] {
    height: var(--control-h);
    min-height: var(--control-h);
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: var(--control-fill);
    color: var(--ink);
    box-shadow: none;
    font-weight: var(--weight-control, 500);
  }
  body.immersive-workbench .tree-create:hover,
  body.immersive-workbench [data-tree-filter-trigger]:is(:hover, .is-active, [aria-expanded="true"]) {
    background: var(--nav-hover);
    color: var(--ink);
  }
  body.immersive-workbench [data-tree-filter-trigger] {
    width: var(--control-h);
    min-width: var(--control-h);
    padding: 0;
    display: inline-grid;
    place-items: center;
    flex: none;
  }
  body.immersive-workbench [data-tree-filter-trigger] > span { display: none; }
  body.immersive-workbench [data-tree-filter-trigger] svg { width: 14px; height: 14px; color: inherit; }

  .frame-picker-tools input,
  .frame-picker-tools select,
  .inline-settings-form input[type=text],
  .project-settings-identity .inline-settings-form input[type=text],
  .connection-action-form input,
  .connection-action-form select,
  .dialog-body input:not([type=checkbox]):not([type=radio]),
  .dialog-body textarea,
  .dialog-body select,
  .runtime-plan-dialog input:not([type=checkbox]),
  .artifact-reference-label input {
    min-height: var(--control-h);
    height: var(--control-h);
    padding: 0 12px;
    border: 1px solid var(--control-input);
    border-radius: var(--radius-control);
    color: var(--ink);
    background: var(--paper);
    box-shadow: none;
  }
  .dialog-body textarea {
    height: auto;
    min-height: 72px;
    padding: 8px 12px;
    resize: vertical;
  }

  .create-dialog,
  .runtime-plan-dialog,
  .project-delete-dialog {
    border: 0;
    border-radius: var(--radius-surface);
    background: var(--paper);
    color: var(--ink);
    box-shadow: var(--lift-3);
  }
  .create-dialog::backdrop,
  .runtime-plan-dialog::backdrop,
  .project-delete-dialog::backdrop {
    background: var(--scrim);
  }
  kbd {
    display: inline-flex;
    align-items: center;
    min-height: 20px;
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--control-fill);
    color: var(--muted);
    font: 11px/20px ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  button:focus-visible:not([class^="mw-"]),
  input:focus-visible:not([class^="mw-"]),
  textarea:focus-visible:not([class^="mw-"]),
  select:focus-visible:not([class^="mw-"]),
  a:focus-visible:not([class^="mw-"]),
  summary:focus-visible:not([class^="mw-"]),
  body.immersive-workbench :focus-visible:not([class^="mw-"]),
  body.settings-page :focus-visible:not([class^="mw-"]) {
    outline: var(--focus-stroke);
    outline-offset: var(--focus-stroke-inset);
  }

  @media (max-width: 760px) {
    .mw-btn--primary,
    .mw-btn--secondary,
    .mw-btn--danger,
    .create-dialog footer button,
    .runtime-plan-shell > footer button {
      min-height: 44px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }
  }

  .form-disclosure summary { cursor: pointer; color: var(--ink-soft); font-size: 13px; font-weight: 400; padding: 8px 0; }
  .form-disclosure { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 12px; }
  .form-disclosure[open] > summary { margin-bottom: 12px; }
  .event-form-body > :is(label,fieldset) { margin: 0; }
  .event-form fieldset { border: 1px solid var(--line); border-radius: 8px; padding: 16px; }
  .event-form legend { color: var(--ink-soft); font-size: 13px; padding-inline: 4px; }
  .event-form :is(input,textarea,select):focus-visible:not([class^="mw-"]) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .event-form-status:not([hidden]), .event-field-error:not([hidden]) { padding: 12px 12px; border-left: 2px solid currentColor; margin-block: 12px; font-size: 13px; line-height: 1.6; }
  .event-form-bottom .event-form-status:not([hidden]) { margin: 0 0 12px; border: 0; border-radius: 8px; background: var(--red-soft); }
  body.immersive-workbench .mw-stage-leading strong { font-size: 13px; }

  /* Motion communicates focus and feedback; moving panes remain under the pointer. */
  :where(button:not(:disabled), summary):active { filter: brightness(.94); }
  :where(input, textarea, select) { transition: border-color 130ms var(--ease-quint), box-shadow 130ms var(--ease-quint); }
  /* The one dialog motion (user 2026-10-21): in over 250ms from 8px below at .98, out the same way over 130ms. */
  :where(dialog) { transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-hover) var(--ease-quint), overlay var(--dur-hover) allow-discrete, display var(--dur-hover) allow-discrete; opacity: 0; transform: translateY(8px) scale(.98); }
  :where(dialog[open]) { opacity: 1; transform: none; transition-duration: var(--dur-move); }
  :where(dialog)::backdrop { background: var(--scrim); transition: opacity var(--dur-hover) var(--ease-quint), overlay var(--dur-hover) allow-discrete, display var(--dur-hover) allow-discrete; opacity: 0; }
  :where(dialog[open])::backdrop { opacity: 1; transition-duration: var(--dur-move); }
  @starting-style { :where(dialog[open]) { opacity: 0; transform: translateY(8px) scale(.98); } :where(dialog[open])::backdrop { opacity: 0; } }
  [popover]:popover-open { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  .mw-modal-cover[popover] { width: auto; height: auto; margin: 0; padding: 0; border: 0; background: transparent; overflow: hidden; pointer-events: none; }
  .mw-modal-cover:popover-open { display: grid; }
  .mw-modal-cover > div { pointer-events: auto; background: var(--scrim); }
  :is(.form-error, .event-form-status, .event-field-error)[role=alert]:not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  .form-disclosure[open] { border-color: var(--line-strong); }
  .form-disclosure summary { transition: color var(--dur-hover) var(--ease-quint); }
  .form-disclosure summary:hover { color: var(--ink); }
  body.immersive-workbench .tab-item[aria-current] { box-shadow: inset 0 1px 0 color-mix(in srgb,var(--ink) 6%,transparent); }
  @media (prefers-reduced-motion: reduce) {
    :where(dialog), :where(dialog)::backdrop { transform: none; transition: none; animation: none; }
    [popover]:popover-open { animation: none; }
  }

  .project-preferences-page .settings-save-footer.form-actions { display: flex; flex-direction: row; align-items: center; justify-content: flex-end; gap: 8px; }
  .form-actions > button { min-height: 36px; }
  @media (max-width: 760px) { .form-actions > button { min-height: 44px; } }

  :is(.form-actions, .event-form-actions) { --control-h: 36px; }
  @media (max-width: 760px) { :is(.form-actions, .event-form-actions) { --control-h: 44px; } }
`;

// The composed patterns product pages serve: item rows (the workbench sheet, for the platform's reads area), the glyph mark, and the
// unified input's joined button group, tag and upload rows (`COMPOSER_STYLES`). The component board shows them with its own
// samples (`src/board/catalog-patterns.ts`).
const SURFACE = "border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper)";
const RADIUS = "var(--r-control)";
/**
 * A button in a group, directly or inside its menu anchor, optionally only at one end. The skin layer restates every button's
 * corner at (0,4,1); one id-weight `:not` lets a joined button keep its flat side.
 */
const joined = (end = "") => `:root body .mw-btn-group > .mw-btn${end}:not(#mw-joined), :root body .mw-btn-group > *${end} > .mw-btn:not(#mw-joined)`;

/**
 * Item rows (`mw-items`, `mw-item`): a list on its own surface, one row each, its end holding a state or a control. On the board,
 * and in the workbench sheet since the platform's reads area on a plugin page draws its categories with them.
 */
export const ITEM_ROW_STYLES = `
  .mw-items { display: grid; grid-template-columns: minmax(0, 1fr); width: min(480px, 100%); margin: 0; padding: 6px; list-style: none; ${SURFACE}; }
  .mw-item { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 6px 6px 10px; border-radius: var(--r-row); transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-item:is(:hover, :focus-within) { background: var(--nav-hover); }
  /* An item is one line: its name, then where it lives in muted words, cut first when room runs out. */
  .mw-item > span:nth-child(2) { display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; }
  .mw-item strong { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  .mw-item small { flex: 1 1 0; min-width: 0; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
  .mw-item__end { display: flex; align-items: center; gap: 8px; flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }`;

/** The glyph square at an item row's start (`mw-mark`): in the composer's patterns and, alone, in the design kit. */
export const MARK_STYLES = `
  .mw-mark { display: inline-grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: var(--r-control); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-soft); }
  .mw-mark svg { width: 16px; height: 16px; }`;

/**
 * The patterns the unified input's shell is built from (implementation-plan.md §3.6, K2): the button group's joined corners, the
 * tag, the mark and the upload rows. Served in the workbench sheet with the composer (`COMPOSER_STYLES`); the board reads them too.
 */
export const COMPOSER_CHIP_STYLES = `
  .mw-cmdchip { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; min-width: 0; padding-inline-start: 10px; border-radius: var(--r-tag); background: var(--accent-soft); animation: craft-rise var(--dur-move) var(--ease-quint) both; }
  .mw-cmdchip__name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--weight-control) 12px/1 var(--font-mono); color: var(--accent); }
  .mw-cmdchip__name svg { width: 12px; height: 12px; flex: none; }
  .mw-cmdchip__source { flex: none; font-size: 11px; color: var(--muted); }
  @media (prefers-reduced-motion: reduce) { .mw-cmdchip { animation: none; } }
`;

export const COMPOSER_PATTERN_STYLES = `${MARK_STYLES}
  .mw-btn-group { display: inline-flex; gap: 1px; }
  ${joined()} { border-radius: var(--joined-radius, 0); }
  ${joined(":first-child")} { border-start-start-radius: ${RADIUS}; border-end-start-radius: ${RADIUS}; }
  ${joined(":last-child")} { border-start-end-radius: ${RADIUS}; border-end-end-radius: ${RADIUS}; }
  .mw-btn-group > :focus-visible, .mw-btn-group > * > :focus-visible { position: relative; z-index: 1; }
  .mw-btn-group .mw-compose__menu { left: auto; right: 0; }
  .mw-tag { display: inline-flex; align-items: center; gap: 2px; height: 24px; padding: 0 3px 0 8px; border: 0; border-radius: var(--r-tag); background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); color: var(--ink); font: inherit; font-size: 12px; font-weight: var(--weight-control, 500); white-space: nowrap; }
  .mw-tag button { display: inline-grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--r-tag); background: none; color: var(--muted); cursor: pointer; }
  .mw-tag button:is(:hover, :focus-visible) { background: var(--nav-hover); color: var(--ink); }
  .mw-tag button:focus-visible { outline: var(--focus-stroke); outline-offset: 0; }
  .mw-tag svg { width: 12px; height: 12px; }
  .mw-uploads { display: grid; gap: 2px; width: min(440px, 100%); margin: 0; padding: 0; list-style: none; }
  .mw-upload { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 6px 4px 6px 8px; border-radius: var(--r-row); }
  .mw-upload > span:nth-child(2) { display: grid; gap: 6px; flex: 1; min-width: 0; font-size: 13px; color: var(--ink); }
  .mw-upload small { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .mw-upload small.is-failed { color: var(--red); }`;

/** Directory list primitives (.mw-dir, .mw-dir-row*) shared by plugin frames and workbench (102-1). */

const PRIMITIVE_PLUGIN_DIR_BASE = `
  .mw-dir { display: flex; flex-direction: column; min-width: 0; }
  .mw-dir__tools {
    display: flex; align-items: center; gap: 4px;
    min-height: 28px; padding: 0 4px 8px;
  }
  .mw-dir__label {
    flex: 1; min-width: 0; padding: 0 8px;
    overflow: hidden; color: var(--ink);
    font-size: 13px; font-weight: var(--weight-title, 600); line-height: 28px;
    text-overflow: ellipsis; white-space: nowrap;
  }
  .mw-dir__tools .mw-btn {
    width: 28px; min-width: 28px; min-height: 28px; padding: 0;
    border-color: transparent; background: transparent; color: var(--faint);
  }
  .mw-dir__tools .mw-btn:hover:not(:disabled) { color: var(--ink); background: var(--nav-hover); }
  .mw-dir__heading {
    margin: 0; padding: 12px 8px 4px; color: var(--muted);
    font-size: 11px; font-weight: var(--weight-control, 500); letter-spacing: .01em; line-height: 16px;
  }
  .mw-dir__heading:first-child { padding-top: 4px; }
  .mw-dir__list, .mw-dir__body { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .mw-dir .mw-empty { padding: 16px 12px; }
  .mw-dir-row-wrap {
    position: relative; min-width: 0;
    display: grid; grid-template-columns: minmax(0, 1fr);
    align-items: stretch; border-radius: var(--radius-item, 8px);
    transition: background-color var(--dur-move, 250ms) var(--ease-quint);
  }
  body[data-desktop-shell="true"] .mw-dir-row,
  .mw-dir-row {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: center;
    column-gap: 8px;
    width: 100%;
    min-width: 0;
    min-height: 32px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--radius-item, 8px);
    color: var(--ink-soft);
    background: transparent;
    box-shadow: none;
    font: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
    transition:
      background-color 130ms var(--ease-quint),
      color 130ms var(--ease-quint);
  }
  body[data-desktop-shell="true"] .mw-dir-row:has(.mw-dir-row__icon),
  .mw-dir-row:has(.mw-dir-row__icon) { grid-template-columns: 16px minmax(0, 1fr); }
  .mw-dir-row--compact { height: 28px; min-height: 28px; }
  /* A row with a second fact stays one line: the title, then the fact in muted words (cut first when room runs out), then the
     count or state. A row never stacks its facts. A plugin's record row (.pc-row) is content to read and keeps its own layout. */
  .mw-dir-row--meta { height: 36px; min-height: 36px; align-items: center; padding-block: 0; }
  .mw-dir-row:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-dir-row:active { background: var(--nav-press); }
  .mw-dir-row:focus-visible { ${CONTAINED_FOCUS}; }
  .mw-dir-row .mw-dir-row__status {
    justify-self: end; align-self: center; flex: none; gap: 4px;
    min-height: 0; padding: 0; border: 0; border-radius: 0;
    background: transparent; color: var(--status-tone, var(--faint));
    font-size: 12px; font-weight: 400; line-height: 16px;
  }
  .mw-dir-row .mw-dir-row__status svg:not(.mw-state-ring) { width: 12px; height: 12px; color: inherit; }
  .mw-dir-row.is-selected,
  .mw-dir-row[aria-current="page"] {
    color: var(--ink);
    background: var(--nav-active);
  }
  .mw-dir-row.is-selected .mw-dir-row__copy strong,
  .mw-dir-row[aria-current="page"] .mw-dir-row__copy strong { color: var(--ink); }
  .mw-dir-row.is-selected .mw-dir-row__icon,
  .mw-dir-row[aria-current="page"] .mw-dir-row__icon { color: var(--plugin-tint, var(--ink-soft)); }
  .mw-dir-row.is-selected .mw-dir-row__copy small,
  .mw-dir-row[aria-current="page"] .mw-dir-row__copy small { color: var(--muted); }
  .mw-dir-row.is-selected .mw-dir-row__status,
  .mw-dir-row[aria-current="page"] .mw-dir-row__status { color: var(--status-tone, var(--muted)); }
  .mw-dir-row__icon { width: 16px; height: 16px; color: var(--plugin-tint, var(--faint)); display: grid; place-items: center; svg { width: 16px; height: 16px; } }
  .mw-dir-row__copy { min-width: 0; overflow: hidden; display: grid; align-content: center; column-gap: 12px; }
  .mw-dir-row__copy strong { min-width: 0; overflow: hidden; color: inherit; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
  .mw-dir-row__copy strong:has(.mw-dir-row__stem) { display: flex; text-overflow: clip; }
  .mw-dir-row--compact .mw-dir-row__copy { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
  .mw-dir-row--compact .mw-dir-row__headline { display: contents; }
  .mw-dir-row--meta:not(.pc-row) {
    .mw-dir-row__copy { grid-template-columns: minmax(0, max-content) minmax(0, 1fr); grid-auto-columns: auto; grid-auto-flow: column; align-items: baseline; column-gap: 8px; }
    .mw-dir-row__headline { display: contents; > :not(strong) { order: 2; justify-self: end; } }
  }
  .mw-dir-row__headline { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 8px; align-items: center; }
  .mw-dir-row__stem { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-dir-row__ext { flex: none; }
  .mw-dir-row--meta .mw-dir-row__copy small { order: 1; min-width: 0; max-width: 100%; overflow: hidden; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 14px; text-overflow: ellipsis; white-space: nowrap; }
  .mw-dir-row__count { min-width: 0; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 18px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* Light rows darken when hovered, pressed or selected; these tones keep their hue but take 20% ink (or ink-soft) so the word stays at 4.5:1. */
  :root:not([data-resolved-theme="dark"]) .mw-dir-row .mw-dir-row__status:is(.mw-status--attention, .mw-status--progress, .mw-status--blocked, .mw-status--done, .mw-status--hold) { color: color-mix(in srgb, var(--status-tone) 80%, var(--ink)); }
  :root:not([data-resolved-theme="dark"]) .mw-dir-row .mw-dir-row__status:is(.mw-status--quiet, .mw-status--idle) { color: var(--ink-soft); }
  .mw-dir-row-wrap {
    &:hover { background: var(--nav-hover); }
    &:active { background: var(--nav-press); }
    &:is(:hover, :active) .mw-dir-row { color: var(--ink); background: transparent; }
    .mw-dir-row { width: 100%; min-width: 0; }
  }
  .mw-dir-row-wrap > :not(.mw-dir-row) { position: static; transform: none; align-self: center; justify-self: center; display: grid; place-items: center; }
  .mw-dir-row-wrap:has(.is-selected),
  .mw-dir-row-wrap:has([aria-current="page"]) { background: var(--nav-active); }
  .mw-dir-row-wrap:has(.is-selected) .mw-dir-row,
  .mw-dir-row-wrap:has([aria-current="page"]) .mw-dir-row{ background: transparent; }
  .mw-dir-row-wrap:has(.is-selected)::before,
  .mw-dir-row-wrap:has([aria-current="page"])::before {
    content: "";
    position: absolute; left: 0; top: 6px; bottom: 6px; width: 2px;
    border-radius: 1px; background: var(--ink); pointer-events: none;
  }
  .mw-dir-row-wrap:has(.is-selected) .mw-dir-row::before,
  .mw-dir-row-wrap:has([aria-current="page"]) .mw-dir-row::before { content: none; }
  .mw-dir-row-wrap:has(> :not(.mw-dir-row)):not(.is-yield) { grid-template-columns: minmax(0, 1fr) 28px; }
  .mw-dir .mw-empty {
    :is(h1, h2, strong) { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink-soft); }
    p { font-size: 12px; line-height: 1.55; color: var(--muted); }
  }

`;

/** Shell-only yield-action, nested-row and directory-add rules (kept in PRIMITIVE_STYLES, omitted from plugin frames). */
const PRIMITIVE_DIR_SHELL_EXTRAS = `
  .mw-dir-row-wrap:has(> .mw-dir-row--nested) { padding-left: 16px; }
  .mw-dir-row--nested:not(.mw-dir-row-wrap .mw-dir-row--nested) { padding-left: 24px; }
  .mw-dir-row-wrap.is-yield .mw-dir-row {
    /* The row yields room to its actions at once; only the tone eases. */
    transition: background-color 130ms var(--ease-quint), color 130ms var(--ease-quint);
  }
  .mw-dir-row-wrap.is-yield:is(:hover, :focus-within, :has(.is-selected), :has([aria-current="page"])) .mw-dir-row { padding-right: var(--dir-yield, 72px); }
  .mw-dir-row-wrap.is-yield .mw-dir-row__ops {
    position: absolute; right: 2px; top: 0; bottom: 0;
    display: flex; align-items: center; gap: 0;
    opacity: 0; pointer-events: none;
    background: var(--nav-hover);
    transition: opacity 130ms var(--ease-quint);
  }
  .mw-dir-row-wrap.is-yield:has(.is-selected) .mw-dir-row__ops,
  .mw-dir-row-wrap.is-yield:has([aria-current="page"]) .mw-dir-row__ops { background: var(--nav-active); }
  .mw-dir-row-wrap.is-yield:is(:hover, :focus-within, :has(.is-selected), :has([aria-current="page"])) .mw-dir-row__ops { opacity: 1; pointer-events: auto; }
  .mw-dir-row-wrap.is-yield .mw-dir-row__ops .mw-btn { width: 22px; min-width: 22px; min-height: 22px; }
  .mw-dir-row-wrap > :not(.mw-dir-row).mw-btn,
  .mw-dir-row-wrap > :not(.mw-dir-row) .mw-btn {
    width: 28px; min-width: 28px; min-height: 28px; padding: 0;
    border-color: transparent; background: transparent; color: var(--faint);
  }
  .mw-dir-row-wrap > :not(.mw-dir-row).mw-btn:hover,
  .mw-dir-row-wrap > :not(.mw-dir-row) .mw-btn:hover {
    color: var(--ink); background: var(--nav-hover);
  }
  .mw-dir__add {
    display: flex; align-items: center; gap: 8px;
    width: 100%; margin-top: 8px; min-height: 32px; padding: 0 8px;
    border: 1px dashed var(--line-strong); border-radius: var(--radius-item, 8px);
    color: var(--ink-soft); background: transparent;
    font: inherit; font-size: 13px; font-weight: var(--weight-control, 500); text-align: left; cursor: pointer;
  }
  .mw-dir > [data-slot="directory-add"]:first-child,
  .mw-dir__tools + [data-slot="directory-add"] { margin-top: 0; margin-bottom: 4px; }
  .mw-dir__add svg { width: 14px; height: 14px; flex: none; color: var(--muted); }
  .mw-dir__add:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-dir__footer { display: none; }
  @media (prefers-reduced-motion: reduce) {
    .mw-dir-row, .mw-dir-row-wrap, .mw-dir-row-wrap.is-yield .mw-dir-row, .mw-dir-row-wrap.is-yield .mw-dir-row__ops { transition: none; }
  }
`;

/** Clean structured directory list primitives for opaque plugin frames (zero shell prefixes, zero regex post-processing). */
export const PRIMITIVE_PLUGIN_DIR_COMPACT = `
  .mw-dir__label, .mw-dir-row__copy strong, .mw-dir-row--meta .mw-dir-row__copy small, .mw-dir-row__stem {
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .mw-dir {
    min-width: 0;
    .mw-empty {
      padding: 16px 12px;
      :is(h1, h2, strong) { font-size: 13px; color: var(--ink-soft); }
      p { font-size: 12px; line-height: 1.55; color: var(--muted); }
    }
  }
  .mw-dir__tools {
    display: flex; align-items: center; gap: 4px; min-height: 28px; padding: 0 4px 8px;
    .mw-btn {
      width: 28px; min-width: 28px; min-height: 28px; padding: 0;
      border-color: transparent; background: transparent; color: var(--faint);
      &:hover:not(:disabled) { color: var(--ink); background: var(--nav-hover); }
    }
  }
  .mw-dir__label { flex: 1; padding: 0 8px; color: var(--ink); font-size: 13px; font-weight: var(--weight-title); line-height: 28px; }
  .mw-dir__heading {
    margin: 0; padding: 12px 8px 4px; color: var(--muted);
    font-size: 11px; letter-spacing: .01em; line-height: 16px;
    &:first-child { padding-top: 4px; }
  }
  .mw-dir__list, .mw-dir__body { min-width: 0; gap: 1px; }
  .mw-dir-row, .mw-dir-row-wrap { position: relative; min-width: 0; display: grid; grid: auto / minmax(0, 1fr); border-radius: var(--radius-item); }
  .mw-dir-row {
    align-items: center; column-gap: 8px; width: 100%; min-height: 32px; padding: 0 8px;
    border: 0; color: var(--ink-soft); background: transparent; box-shadow: none;
    font: inherit; text-align: left; text-decoration: none; cursor: pointer; appearance: none;
    &:has(.mw-dir-row__icon) { grid: auto / 16px minmax(0, 1fr); }
    &:hover { color: var(--ink); background: var(--nav-hover); }
    &:active { background: var(--nav-press); }
    .mw-dir-row__status {
      place-self: center end; flex: none; gap: 4px; min-height: 0; padding: 0; border: 0; border-radius: 0;
      background: transparent; color: var(--status-tone, var(--faint)); font-size: 12px; font-weight: 400; line-height: 16px;
      svg:not(.mw-state-ring) { width: 12px; height: 12px; color: inherit; }
    }
    &:is(.is-selected, [aria-current="page"]) {
      color: var(--ink); background: var(--nav-active);
      .mw-dir-row__copy { strong { color: var(--ink); } small { color: var(--muted); } }
      .mw-dir-row__icon { color: var(--plugin-tint, var(--ink-soft)); }
      .mw-dir-row__status { color: var(--status-tone, var(--muted)); }
    }
  }
  .mw-dir-row--compact {
    height: 28px; min-height: 28px;
    .mw-dir-row__copy { grid: auto / minmax(0, 1fr) auto; align-items: center; }
    .mw-dir-row__headline { display: contents; }
  }
  .mw-dir-row--meta {
    height: 36px; min-height: 36px;
    &:not(.pc-row) {
      .mw-dir-row__copy { grid-template-columns: minmax(0, max-content) minmax(0, 1fr); grid-auto-columns: auto; grid-auto-flow: column; align-items: baseline; column-gap: 8px; }
      .mw-dir-row__headline { display: contents; > :not(strong) { order: 2; justify-self: end; } }
    }
    .mw-dir-row__copy small { order: 1; max-width: 100%; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 14px; }
  }
  .mw-dir-row__icon { color: var(--plugin-tint, var(--faint)); display: grid; place-items: center; &, svg { width: 16px; height: 16px; } }
  .mw-dir-row__copy {
    min-width: 0; overflow: hidden; display: grid; align-content: center; column-gap: 12px;
    strong { color: inherit; font-size: 13px; line-height: 18px; &:has(.mw-dir-row__stem) { display: flex; text-overflow: clip; } }
  }
  .mw-dir-row__headline { min-width: 0; display: grid; grid: auto / minmax(0, 1fr) auto auto; column-gap: 8px; align-items: center; }
  .mw-dir-row__ext { flex: none; }
  .mw-dir-row__count { min-width: 0; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 18px; white-space: nowrap; }
  :root:not([data-resolved-theme="dark"]) .mw-dir-row .mw-dir-row__status {
    &:is(.mw-status--attention, .mw-status--progress, .mw-status--blocked, .mw-status--done, .mw-status--hold) { color: color-mix(in srgb, var(--status-tone) 80%, var(--ink)); }
    &:is(.mw-status--quiet, .mw-status--idle) { color: var(--ink-soft); }
  }
  .mw-dir-row-wrap {
    align-items: stretch; transition: background-color var(--dur-move) var(--ease-quint);
    &:hover { background: var(--nav-hover); }
    &:active { background: var(--nav-press); }
    &:is(:hover, :active) .mw-dir-row { color: var(--ink); background: transparent; }
    > :not(.mw-dir-row) { position: static; transform: none; place-self: center; display: grid; place-items: center; }
    &:has(:is(.is-selected, [aria-current="page"])) {
      background: var(--nav-active);
      &::before { content: ""; position: absolute; inset: 6px auto 6px 0; width: 2px; border-radius: 1px; background: var(--ink); pointer-events: none; }
      .mw-dir-row { background: transparent; &::before { content: none; } }
    }
    &:has(> :not(.mw-dir-row)):not(.is-yield) { grid: auto / minmax(0, 1fr) 28px; }
  }
`;

export const PRIMITIVE_PLUGIN_DIR = PRIMITIVE_PLUGIN_DIR_BASE + PRIMITIVE_DIR_SHELL_EXTRAS;

/** Shared button presentation, used by the workbench and embedded conversations. */
/** The field being written in: one thin grey line on its own edge (DESIGN.md → Focus and accessibility). */
export const FIELD_FOCUS = "outline: none; border-color: var(--control-ring); box-shadow: none";
/** Forced-colors fallback for fields whose normal focus ring relies on border-color or box-shadow. */
export const FIELD_FOCUS_FORCED_COLORS = "outline: 2px solid Highlight; outline-offset: 1px";
export const CONTAINED_FOCUS = "outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: var(--focus-stroke-inset, 1px); box-shadow: none";
export const BUTTON_STYLES = /* @__PURE__ */ (() => `
  /* The row follows the hit target. The painted action stays compact on both inputs. */
  :root { --compact-h: 28px; }
  @media (pointer: coarse) { :root { --compact-h: 44px; } }
  .mw-failure-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    margin-top: 10px;
    white-space: normal;
    > .mw-btn {
      max-width: 100%; white-space: normal; overflow-wrap: anywhere;
    }
    /* A diagnostic's inline hit area must not reach into a wrapped action. */
    > [data-molis-call-id] { --reach: 0px; min-height: 28px; }
  }
  /* The SDK's medium size and unsized controls share the same pointer-dependent height. */
  .mw-btn--md, .mw-btn { --control-h: var(--compact-h); }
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
    transition: var(--dur-hover) var(--ease-quint);
    transition-property: background-color, color, border-color, box-shadow, opacity, transform;
    &:active:not(:disabled) { transform: scale(.985); }
    svg { width: 14px; height: 14px; flex: none; }
    /* Disabled reads as switched off, not as a faded live button: muted words, and the filled kinds give up their fill for a flat wash.
       A loading button keeps its own look. */
    &:disabled:not([data-loading]) { cursor: not-allowed; color: var(--muted); box-shadow: none; }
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
    color: color-mix(in srgb, var(--muted) 88%, var(--ink));
  }
  body .mw-btn:active { filter: none; }
  .mw-btn--sm { --control-pad-x: 9px; gap: 5px; }
  .mw-btn--lg { padding-inline: 16px; svg { width: 16px; height: 16px; } }
  .mw-btn--icon, .mw-btn--icon-only {
    width: var(--control-h);
    min-width: var(--control-h);
    padding: 0;
  }
  @media (max-width: 760px) {
    .mw-btn { --control-pad-x: 9px; gap: 5px; }
  }
  .mw-btn--primary {
    border-color: var(--action);
    background: var(--action);
    color: var(--action-ink);
    box-shadow: var(--lift-1), inset 0 1px 0 color-mix(in srgb, var(--action-ink) 18%, transparent);
    &:is(:hover, [aria-pressed="true"]):not(:disabled) {
      background: var(--action-hover);
      border-color: var(--action-hover);
      box-shadow: var(--lift-1), inset 0 1px 0 color-mix(in srgb, var(--action-ink) 20%, transparent);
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
    background: transparent; color: var(--ink-soft);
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
    &:is(:hover, :active):not(:disabled) {
      background: color-mix(in srgb, var(--red) 16%, transparent);
      color: color-mix(in srgb, var(--red) 84%, var(--ink));
    }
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
    color: var(--accent-strong);
    &:hover:not(:disabled) {
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    &:active:not(:disabled) { color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  /* Reserve 8px inside each end of the 44px target, without reaching into the next row.
     The transparent border image leaves the variant's actual border color available to
     the inner edge through every state. The composer foot owns its joined send control. */
  @media (pointer: coarse) {
    :root body .mw-btn:not(.mw-btn--link, .mw-composer__foot .mw-btn) {
      min-width: 44px; min-height: 44px; padding-block: 0;
      border-width: 8px 0; border-image: linear-gradient(transparent, transparent) 1;
      background-clip: padding-box; border-radius: 8px / 16px; box-shadow: none;
      &:is(.mw-btn--icon-only, .mw-btn--icon) { border-inline-width: 8px; border-radius: 16px; }
      &::before { content: ""; position: absolute; inset: 0; pointer-events: none; border-width: 1px; border-style: inherit; border-color: inherit; border-radius: 8px; }
      @media (forced-colors: active) {
        border-color: transparent;
        &::before { border-color: ButtonText; }
      }
    }
  }
  @keyframes mw-loading-out { from { opacity: 1; visibility: visible; } to { opacity: 0; visibility: hidden; } }

`)();

/** Core Coss control and dialog/popover motion rules shared by plugin frames (102-1). */
export const PLUGIN_COSS_CONTROL_STYLES = `
  html[data-density="compact"] body.immersive-workbench { --control-h: 28px; }

  body { caret-color: var(--ink); }
  ::selection { background: var(--blue-soft); color: var(--ink); }
  :where(button, a, summary, input, select, textarea) { -webkit-tap-highlight-color: transparent; }
  :where(button, a, summary) { transition: var(--dur-hover) var(--ease-quint); transition-property: background-color, color, border-color, box-shadow; }
  :where(input, select, textarea) { accent-color: var(--action); transition: 130ms var(--ease-quint); transition-property: border-color, box-shadow; }
  :where(button:disabled, [aria-disabled="true"]) { cursor: not-allowed; }

  :where(button:not(:disabled), summary):active { filter: brightness(.94); }
  :where(dialog) {
    transition-property: opacity, transform, overlay, display; transform: translateY(8px) scale(.98);
    &, &::backdrop { transition-duration: var(--dur-hover); transition-timing-function: var(--ease-quint); transition-behavior: allow-discrete; opacity: 0; }
    &[open] { transform: none; &, &::backdrop { opacity: 1; transition-duration: var(--dur-move); } }
    &::backdrop { background: var(--scrim); transition-property: opacity, overlay, display; }
  }
  @starting-style { :where(dialog[open]) { opacity: 0; transform: translateY(8px) scale(.98); &::backdrop { opacity: 0; } } }
  [popover]:popover-open { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  .form-actions > button { min-height: var(--compact-h); }
  body.immersive-workbench :focus-visible:not([class^="mw-"]) {
    outline: var(--focus-stroke);
    outline-offset: var(--focus-stroke-inset);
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

  /* The filter in a plugin's head is a soft button: a wash, no outline, the control height. */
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

  @media (max-width: 760px), (pointer: coarse) {
    .create-dialog footer button, .runtime-plan-shell > footer button { min-height: var(--compact-h); }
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
  :is(.form-actions, .event-form-actions) { --control-h: var(--compact-h); }
  .form-actions > button { min-height: var(--control-h); }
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
export const ITEM_ROW_STYLES = /* @__PURE__ */ (() => `
  .mw-items { display: grid; grid-template-columns: minmax(0, 1fr); width: min(480px, 100%); margin: 0; padding: 6px; list-style: none; ${SURFACE}; }
  .mw-item { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 6px 6px 10px; border-radius: var(--r-row); transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-item:is(:hover, :focus-within) { background: var(--nav-hover); }
  /* An item is one line: its name, then where it lives in muted words, cut first when room runs out. */
  .mw-item > span:nth-child(2) { display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; }
  .mw-item strong { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  .mw-item small { flex: 1 1 0; min-width: 0; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
  .mw-item__end { display: flex; align-items: center; gap: 8px; flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }`)();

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
  .mw-cmdchip__name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--weight-control) 12px/1 var(--font-mono); color: var(--accent-strong); }
  .mw-cmdchip__name svg { width: 12px; height: 12px; flex: none; }
  .mw-cmdchip__source { flex: none; font-size: 11px; color: var(--muted); }
  @media (prefers-reduced-motion: reduce) { .mw-cmdchip { animation: none; } }
`;

export const COMPOSER_PATTERN_STYLES = /* @__PURE__ */ (() => `${MARK_STYLES}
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
  .mw-upload small.is-failed { color: var(--red); }`)();

// The attachment strip's picture layout (Coding A3): one row of 40px previews that scrolls sideways rather than growing the box;
// each preview is the button that opens the picture (44px under a coarse pointer); a refusal wraps to a second line, never cut.
export const COMPOSER_PICTURES_STYLES = `
  .mw-composer__files.is-pictures { display: flex; gap: 8px; width: auto; overflow-x: auto; }
  .mw-composer__files.is-pictures > .mw-upload { flex: none; gap: 8px; max-width: 240px; min-height: 0; padding: 4px 0 4px 4px; background: var(--surface-soft); }
  .mw-composer__files.is-pictures .mw-mark { width: 40px; height: 40px; border-radius: calc(var(--r-row) - 2px); box-shadow: 0 0 0 1px var(--line); background: var(--wash); }
  .mw-composer__files.is-pictures .mw-upload > span:nth-child(2) { gap: 2px; font-size: 12px; }
  .mw-composer__files.is-pictures .mw-composer__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-soft); }
  .mw-composer__files.is-pictures small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 11px; line-height: 1.35; overflow-wrap: anywhere; }
  .mw-composer__files.is-pictures .is-failed .mw-mark { box-shadow: 0 0 0 1.5px var(--red); }
  button.mw-composer__name { all: unset; cursor: pointer; min-width: 0; max-width: 100%; justify-self: start; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-radius: var(--r-control); }
  button.mw-composer__name:is(:hover, [aria-expanded=true]) { color: var(--accent-strong); }
  button.mw-composer__name:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-composer__open { all: unset; place-self: stretch; border-radius: inherit; cursor: zoom-in; transition: box-shadow var(--dur-hover) var(--ease-quint); }
  .mw-composer__open:hover { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-1); }
  .mw-composer__open:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  @media (max-width: 600px), (pointer: coarse) { button.mw-composer__name { min-height: 44px; min-width: min(44px, 100%); } }
  @media (pointer: coarse) { .mw-composer__files.is-pictures .mw-mark { width: 44px; height: 44px; } }
`;

// Pictures in a conversation (plugin SDK, browser/round-pictures.ts): those a round was sent with and those it took. Each opens larger.
const PICTURE_ROW_STYLES = `
  .mw-pictures { display: flex; gap: 8px; min-height: 82px; margin: 8px 0 0; padding: 0; list-style: none; overflow-x: auto; overscroll-behavior-x: contain; }
  .mw-pictures[data-wrap] { flex-wrap: wrap; overflow: visible; }
  .mw-pictures__one { display: grid; place-items: center; width: 120px; height: 82px; padding: 0; overflow: hidden; border: 0; border-radius: var(--r-row); background: var(--wash); box-shadow: 0 0 0 1px var(--line); color: var(--muted); font: inherit; font-size: 12px; cursor: zoom-in; }
  .mw-pictures__one img { width: 100%; height: 100%; object-fit: cover; }
  .mw-pictures__one:hover { box-shadow: 0 0 0 1px var(--line-strong); }
  .mw-pictures__one:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-pictures > li > .mw-pictures__one:disabled { opacity: 1; cursor: default; padding: 6px; text-align: center; overflow-wrap: anywhere; }
  .mw-pictures__more { cursor: pointer; }
  .mw-pictures__more:hover { color: var(--ink); }
  .mw-views { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 16px; max-width: 616px; margin: 8px 0 0; }
  .mw-views__head { flex: 1 0 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: -8px; font-size: 13px; }
  .mw-views__one { flex: 1 1 260px; min-width: 0; max-width: 440px; display: grid; gap: 8px; margin: 0; }
  .mw-views__one[data-phone] { flex: 0 1 128px; min-width: 96px; }
  .mw-views[data-compare] > .mw-views__one[data-phone] { flex-basis: 196px; }
  .mw-views__open { display: grid; place-items: center; width: 100%; aspect-ratio: 16 / 10; padding: 0; overflow: hidden; border: 0; border-radius: var(--r-row); background: var(--wash); box-shadow: 0 0 0 1px var(--line); color: var(--muted); font: inherit; font-size: 12px; cursor: zoom-in; }
  .mw-views__one[data-phone] > .mw-views__open { aspect-ratio: 390 / 844; }
  .mw-views__open img { width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .mw-views__open:hover { box-shadow: 0 0 0 1px var(--line-strong); }
  .mw-views__open:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-views__open:disabled { cursor: default; padding: 8px; overflow-wrap: anywhere; }
  .mw-views figcaption { display: flex; flex-wrap: wrap; gap: 0 8px; padding: 0 2px; color: var(--muted); font-size: 12px; }
  .mw-views b { color: var(--ink); font-weight: 500; }
`;

/**
 * The composer at rest where height is scarce (user 2026-11-08): no more than a line written, nothing attached or said
 * (`data-rest`, kept by the client) and it is one row inside the box (`--composer-row` says the sheet lays it so): ＋, who it goes to, the input, the scene controls (or 更多), then the end of the bar
 * (the microphone, send). The parts keep their elements and only change place (the foot lets its two groups into the box's columns),
 * so the first word past the line grows it into the rows above with the caret where it was (browser/composer-view.ts eases it).
 * `scope` is the composer at rest: the page sheet gives it under the media query, the board under its own mark.
 */
export function composerRestRules(scope: string): string {
  return `
    ${scope} { --composer-row: 1; }
    ${scope} > .mw-composer__box { grid-template-columns: auto auto minmax(0, 1fr) auto auto; align-items: center; padding: 2px; }
    ${scope} :is(.mw-composer__foot, .mw-composer__start) { display: contents; }
    ${scope} .mw-compose__anchor { grid-area: 1 / 1; }
    ${scope} .mw-composer__to { grid-area: 1 / 2; padding-inline-start: 2px; }
    ${scope} .mw-composer__to .mw-tag { max-width: 160px; }
    ${scope} .mw-composer__text { grid-area: 1 / 3; padding: 0 6px 0 8px; }
    ${scope} :is(.mw-composer__more, .mw-composer__controls) { grid-area: 1 / 4; margin: 0; }
    ${scope} .mw-composer__end { grid-area: 1 / 5; margin-inline-end: 4px; }
    ${scope} .mw-composer__text > .mw-composer__input:not(#mw-composer) { box-sizing: border-box; height: 32px; min-height: 32px; max-height: 32px; padding-block: 6px; overflow: hidden; resize: none; }
    ${scope} .mw-composer__input::placeholder { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }`;
}

/** At rest under a finger (or on a phone): the input is the same 44px target as the buttons beside it. */
export function composerRestTouch(scope: string): string {
  return `
    ${scope} .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 44px; min-height: 44px; max-height: 44px; padding-block: 11px; font-size: 16px; line-height: 22px; }`;
}

/** The scene controls folded behind 更多, opened above the box (a narrow box). */
function composerFoldRules(scope: string): string {
  const at = scope ? scope + " " : "";
  return `
    ${at}.mw-composer__more { display: block; }
    ${at}.mw-composer__controls { position: absolute; bottom: calc(100% + 6px); left: 0; z-index: 5; display: none; flex-wrap: wrap; max-width: 100%; padding: 6px; border-radius: var(--r-card, 12px); background: var(--popover, var(--paper)); box-shadow: var(--lift-3); animation: craft-rise-from-bar var(--dur-move, 250ms) var(--ease-quint); }
    ${at}.mw-composer__more:has(> [aria-expanded="true"]) + .mw-composer__controls { display: flex; }`;
}

/**
 * Dictation (120-2, docs/design/whole-product `mic-first`…`voice-fail`). While the person speaks one row stands where their words are, with
 * the bar's end beside it; afterwards a line above the words; a small card over the microphone where something is said or chosen first.
 * The same parts in a strip of their own (`--strip`) serve a field that is not the shared input.
 */
const VOICE_STYLES = `
  .mw-voice { font-size: 13px; line-height: 20px; color: var(--ink); }
  .mw-voice--row, .mw-voice--strip[data-voice=row] { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .mw-voice--line, .mw-voice--strip[data-voice=line] { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
  .mw-voice--line { padding: 8px 10px 0 12px; animation: craft-rise var(--dur-move) var(--ease-quint); }
  .mw-voice__state { min-width: 0; overflow-wrap: anywhere; }
  .mw-voice__state[role=alert] { color: var(--ink); }
  .mw-voice__route { flex: none; font-size: 12px; font-weight: 650; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .mw-voice__bars { display: flex; align-items: center; gap: 3px; flex: none; height: 24px; }
  .mw-voice__bars > i { width: 3px; border-radius: 2px; background: var(--ink-soft); }
  .mw-voice__note { flex: 1; min-width: 0; color: var(--muted); font-size: 12px; text-align: end; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mw-voice__note[data-ending] { color: var(--tone-attention); }
  .mw-voice__acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .mw-voice--row > .mw-voice__acts, .mw-voice--strip[data-voice=row] > .mw-voice__acts { flex: none; flex-wrap: nowrap; gap: 6px; margin-inline-start: auto; }
  .mw-voice--card, .mw-voice--strip { border-radius: var(--r-card, 12px); background: var(--popover, var(--paper)); box-shadow: 0 0 0 1px var(--line), var(--lift-2); }
  .mw-voice--card { position: absolute; z-index: 6; right: 0; bottom: calc(100% + 6px); box-sizing: border-box; width: min(328px, 100%); padding: 12px; animation: craft-rise-from-bar var(--dur-move) var(--ease-quint); }
  .mw-voice--strip { position: fixed; inset: auto; margin: 0; box-sizing: border-box; width: min(420px, calc(100vw - 16px)); padding: 8px 10px; border: 0; }
  .mw-voice--strip[data-voice=card] { width: min(328px, calc(100vw - 16px)); padding: 12px; }
  .mw-voice__title { display: block; font-size: 13px; font-weight: 650; }
  .mw-voice p { margin: 4px 0 12px; color: var(--ink-soft); text-wrap: pretty; overflow-wrap: anywhere; }
  .mw-voice .mw-menu { width: 100%; min-width: 0; margin-block-start: 6px; padding: 0; border: 0; box-shadow: none; background: transparent; animation: none; }
  /* While the person speaks there is one row, with the two things they can do next. */
  .mw-composer__box[data-dictating] {
    align-items: center;
    > :not(.mw-voice--row) { display: none; }
    > .mw-voice--row { min-height: 44px; padding-inline: 14px 8px; }
  }
  /* The microphone waits while the line above says how the last recording is doing. */
  .mw-composer:has(.mw-voice--line) [data-composer-voice] { display: none; }
  @container mw-composer (max-width: 480px) {
    .mw-voice--row { gap: 8px; }
    .mw-voice--row .mw-voice__bars > i:nth-last-child(n + 7) { display: none; }
    .mw-voice--row .mw-voice__note:not([data-ending]) { visibility: hidden; }
  }
  @media (max-width: 480px) { .mw-voice--strip .mw-voice__bars > i:nth-last-child(n + 7) { display: none; } }
  @media (pointer: coarse) { .mw-voice .mw-btn { min-height: 44px; } }
  @media (prefers-reduced-motion: reduce) { .mw-voice--card, .mw-voice--line { animation: none; } }
`;

/**
 * The unified input's shell (specs/unified-input-voice/implementation-plan.md §3.6, K1's specimen rules), served in the workbench
 * sheet from K2 on with the patterns it is built from. The home bar's one-line capsule grown to rows (`--r-composer`, `--lift-1`,
 * `--line-strong` on focus). States are one attribute on `.mw-composer`, `data-state`: `sending`, `running`, `failed`, `unknown`
 * or `disabled`; focus is `:focus-within`, never an attribute.
 *
 * Its menus (＋ and the delivery ▾) hang from the whole composer, not from their button, so they are as wide as it allows and,
 * on a phone, open above the receiver row instead of over it (D-track desk). Scene controls sit beside ＋ and fold behind 更多 in
 * a narrow composer, a panel that rises from the bar like the menus.
 *
 * At rest on a phone or in a short window (≤ 600px wide, ≤ 560px tall; user 2026-11-08) it is one row, `composerRestRules()`.
 */
export const COMPOSER_STYLES = /* @__PURE__ */ (() => `${COMPOSER_PATTERN_STYLES}${COMPOSER_PICTURES_STYLES}${PICTURE_ROW_STYLES}${COMPOSER_CHIP_STYLES}${VOICE_STYLES}
  .mw-source-preview {
    position: fixed; z-index: 60; overflow: auto; overflow-wrap: anywhere; color: var(--ink);
    &:not([data-positioned]) { visibility: hidden; }
    > small { display: block; margin-block-start: 2px; color: var(--muted); font-size: 12px; }
    > p:not([data-problem]) { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
    &[role=dialog] > p[data-inline] { display: block; white-space: pre-wrap; }
    > p:empty { display: none; }
    > p[data-problem] { color: var(--tone-attention); }
    > button:first-child { float: inline-end; margin-block-start: -6px; }
    > button:last-child { margin-block-start: 10px; }
  }
  [data-mw-highlight] { background-color: var(--accent-soft); color: var(--ink); }
  /* The list at an answer's end (CUI-11): the sources it cites, then those only attached. */
  .mw-cite-sources {
    max-width: 100%; color: var(--muted); font-size: 12px;
    > summary { width: fit-content; padding-block: 3px; cursor: pointer; }
  }
  .mw-cite-sources__item {
    display: block; max-width: min(100%, 36ch); height: 24px; margin-block: 3px; padding: 0 8px; border: 0; border-radius: 7px;
    background: var(--wash); color: var(--ink-soft); font: inherit; font-size: 11px; text-align: start; cursor: pointer;
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis; transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-active); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); }
  }
  .mw-cite-sources__attached { margin-block-start: 6px; }
  .mw-citation {
    display: inline-flex; justify-content: center; align-items: center; padding: 0 4px; min-width: 18px; min-height: 18px;
    margin-inline: 2px; background: var(--rail); color: var(--ink-soft); border: 0; border-radius: 6px; cursor: pointer;
    font-size: 11px; vertical-align: text-top; font-variant-numeric: tabular-nums;
    &:is(:hover, [aria-expanded=true]) { background-color: var(--control-fill-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); }
  }
  /* Keep the inline number level with its claim. Only its hit area grows to 44px. */
  @media (pointer: coarse) {
    .mw-citation {
      min-width: 44px; min-height: 44px; vertical-align: middle;
      border: 12px solid transparent; background-clip: padding-box; border-radius: 18px;
    }
  }

  .mw-composer { position: relative; display: grid; gap: 6px; width: min(640px, 100%); min-width: 0; container: mw-composer / inline-size; }
  /* Who it goes to: a soft tag beside ＋ in the bottom bar (user 2026-11-10, one input), its glyph and name; "发给：" is spoken, not drawn. */
  .mw-composer__to { display: flex; align-items: center; flex: 0 1 auto; min-width: 0; }
  .mw-composer__to-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .mw-composer__to .mw-tag { gap: 6px; min-width: 0; max-width: min(100%, 220px); height: 30px; padding: 0 8px 0 7px; border-radius: 8px; background: var(--surface-soft, var(--wash)); box-shadow: none; font-size: 13px; }
  .mw-composer__to .mw-tag > svg { flex: none; width: 14px; height: 14px; color: var(--ink-soft); }
  .mw-composer__to [data-composer-receiver] { display: block; width: auto; height: auto; min-width: 28px; min-height: 28px; padding: 0; color: inherit; font: inherit; overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__to .mw-tag > span { overflow: hidden; text-overflow: ellipsis; }
  /* The receiver's reset (start a new one instead) is a real target, 28px, in the tag's own place: the margins take back what the row would grow by. */
  .mw-composer__to [data-tag-remove] { width: 28px; height: 28px; margin: -2px -5px -2px -3px; }
  /* The scene controls (and 更多 in a narrow box) stand at the end of the bar, beside send; ＋ and who it goes to lead. */
  .mw-composer__start > :is(.mw-composer__more, .mw-composer__controls) { margin-inline-start: auto; }
  .mw-composer__box { display: grid; min-width: 0; border-radius: var(--r-composer, 15px); background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); transition: box-shadow var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
  .mw-composer__box:focus-within { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-1); }
  .mw-composer__box[data-dropping] { box-shadow: 0 0 0 2px var(--accent), var(--lift-1); }
  /* While it eases between one row and rows, what is already laid out for the end stays inside it (the menus hang from the composer). */
  .mw-composer__box[data-settling] { overflow: clip; }
  .mw-composer__files { width: auto; padding: 6px 6px 0; }
  /* A read picture shows itself in its row's mark; a row being read is quieter until it is. */
  .mw-composer__files .mw-mark { overflow: hidden; }
  .mw-composer__thumb { width: 100%; height: 100%; object-fit: cover; }
  .mw-upload.is-reading .mw-mark { color: var(--muted); }
  .mw-composer__restore { margin: 0; padding: 8px 12px 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__restore .mw-btn--link { min-height: 0; padding: 0; vertical-align: baseline; }
  .mw-composer__text { display: flex; padding: 10px 12px 0; }
  /* The page sheets style every bare textarea (a border and a field's fill); the field here is the box itself, so one id-weight
     \`:not\` takes those off, as the button group's joined corners do. */
  .mw-composer__text > .mw-composer__input:not(#mw-composer) { flex: 1; min-width: 0; min-height: 2lh; padding: 0; border: 0; border-radius: 0; outline: 0; background: transparent; box-shadow: none; color: var(--ink); font: inherit; font-size: 13px; line-height: 20px; }
  .mw-composer__input::placeholder { color: var(--muted); }
  .mw-composer__status { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 8px 12px 0; color: var(--ink-soft); font-size: 12px; line-height: 18px; text-wrap: pretty; }
  .mw-composer__status > .mw-status { flex: none; }
  .mw-composer__status > span:not(.mw-status) { flex: 1; min-width: 0; }
  .mw-composer__status .mw-btn--link { flex: none; min-height: 0; padding: 0; }
  .mw-composer__status:has(> .mw-btn--primary) { align-items: center; column-gap: 12px; }
  .mw-composer__status > .mw-btn--primary { flex: none; max-width: 100%; white-space: normal; }
  /* The foot is no wider than its box: what does not fit is shortened inside it (the longest setting first), never pushed out. */
  .mw-composer__foot { display: flex; align-items: center; gap: 6px; min-width: 0; min-height: 44px; padding: 6px 8px 8px; }
  .mw-composer__start, .mw-composer__end, .mw-composer__controls { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .mw-composer__start { flex: 1; }
  /* A scene control is as wide as its choice and gives way when the bar is crowded, the longest first; a short one stays whole. */
  .mw-composer__controls .mw-select-picker { flex: 0 1 auto; width: auto; min-width: 4.5rem; max-width: 15rem; }
  .mw-composer__controls .mw-select-picker__trigger { width: 100%; min-width: 0; }
  /* The bar is one size: its own touch rule (600px and below, or a finger) sizes all of it, so a page's wider narrow rule (760px) does not enlarge its settings alone beside a desktop ＋ and send. */
  @media (min-width: 601px) and (pointer: fine) { .mw-composer__controls .mw-select { min-height: var(--control-h, 32px); font-size: 13px; } }
  .mw-composer__end { flex: none; max-width: 100%; }
  .mw-composer__end [data-composer-mode] > svg { display: none; }
  /* Send and Add share a stable hit area, including the longer English label. */
  .mw-composer__end .mw-btn-group > [data-composer-send] { min-width: 4.5em; }
  @container mw-composer (max-width: 480px) {
    .mw-composer__foot { flex-wrap: wrap; }
    /* Add, receiver, reset and More need four touch targets plus two gaps.
       If they do not fit, actions remain at the bottom edge, on their own line. */
    .mw-composer__start { flex-basis: calc(4 * 44px + 8px); }
    .mw-composer__start .mw-tag > svg { display: none; }
    .mw-composer__end { margin-inline-start: auto; }
    .mw-composer__end .mw-btn-group { min-width: 0; }
    .mw-composer__end [data-composer-send] [data-slot=button-label] { white-space: normal; overflow-wrap: anywhere; }
  }
  .mw-composer__more { display: none; }
  .mw-composer .mw-compose__anchor { position: static; }
  .mw-composer .mw-compose__menu { top: auto; right: 0; bottom: calc(100% + 6px + var(--mw-composer-menu-lift, 0px)); left: auto; width: min(340px, 100%); }
  .mw-composer__start .mw-compose__menu { right: auto; left: 0; }
  /* Over the input a menu grows up out of the key it belongs to, and goes back into it (its motion is with the menus', motion-finish.ts). */
  .mw-composer .mw-compose__menu .mw-menu { width: 100%; min-width: 0; max-height: min(440px, 60vh, var(--mw-composer-menu-room, 60vh)); overflow-y: auto; transform-origin: bottom right; }
  .mw-composer__start .mw-compose__menu .mw-menu { transform-origin: bottom left; }
  .mw-composer .mw-compose__menu[data-leaving] { pointer-events: none; }
  @keyframes mw-compose-leave { to { opacity: 0; transform: translateY(4px) scale(.97); } }
  /* Many rows, each with a sentence about itself: the sentence keeps to one line so the list can be looked down, and no line is drawn
     between its groups. What says why a row cannot be chosen is always whole. */
  .mw-composer .mw-compose__menu .mw-menu__item:not(:disabled) .mw-menu__desc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-wrap: nowrap; }
  .mw-composer .mw-compose__menu .mw-menu__group + .mw-menu__group::before { margin: 3px 0; border-top: 0; }
  /* A refusal still explains itself: only the disabled name and icon are faint, never the reason beneath. */
  .mw-composer .mw-menu__item:disabled:has(.mw-menu__desc) { opacity: 1; }
  .mw-composer__query { padding: 4px 4px 6px; }
  .mw-composer__query > .mw-input { width: 100%; }
  .mw-composer__line { margin: 0; padding: 6px 10px; color: var(--muted); font-size: 12px; line-height: 18px; }
  /* A short state beside the name (「读不了」): before the shortcut, in its own column when the item has a description. */
  .mw-menu__item > .mw-badge { flex: none; margin-left: 8px; }
  .mw-menu__item--described:has(> .mw-badge) { grid-template-columns: auto minmax(0, 1fr) auto auto; }
  .mw-menu__item--described > .mw-badge { grid-area: 1 / 3; align-self: center; margin-left: 0; }
  .mw-menu__item--described:has(> .mw-badge) .mw-menu__shortcut { grid-area: 1 / 4; }
  /* The / menu's closing line (Coding A2): a plain note under the groups, kept apart by a hairline. */
  .mw-composer__menu-note { margin: 4px 0 0; padding: 8px 10px 4px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; line-height: 18px; text-wrap: pretty; }
  /* The board's command chip (CODING_BASICS_STYLES) above the words, as wide as it says; its prompt folded under them, both on the box's gutter. */
  /* Keep permission and duration legible as the folder name gives way in the narrow composer. */
  .mw-composer__folder .mw-cmdchip__name { font-family: inherit; color: var(--ink); }
  .mw-composer__folder .mw-cmdchip__name span { overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__folder .mw-cmdchip__source { white-space: nowrap; }
  .mw-composer__folder .mw-btn { flex: none; }
  .mw-composer__box > .mw-cmdchip { justify-self: start; max-width: calc(100% - 24px); margin: 10px 12px 0; }
  .mw-composer__box > .mw-cmdprompt { margin: 0 12px; }
  /* The one action that can unblock a send sits above the whole input, outside its focus ring. */
  .mw-composer-requirement {
    box-sizing: border-box; display: flex; align-items: center; gap: 10px; min-width: 0; margin-bottom: 9px;
    padding: 6px 7px 6px 16px; border-radius: 25px; background: var(--paper); color: var(--ink);
    box-shadow: 0 0 0 1px var(--line), var(--lift-1); font-size: 13px; font-weight: 500; line-height: 1.45;
    pointer-events: auto; animation: craft-rise var(--dur-move) var(--ease-quint);
  }
  .mw-composer-requirement > svg { flex: none; width: 16px; height: 16px; color: var(--amber); }
  .mw-composer-requirement > span { min-width: 0; overflow-wrap: anywhere; }
  .mw-composer-requirement > .mw-btn {
    flex: none; flex-direction: row-reverse; gap: 6px; margin-inline-start: auto; max-width: 54%;
    padding: 0 13px; border-radius: 22px; font-size: 12px; white-space: normal; overflow-wrap: anywhere;
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-composer-requirement { padding: 5px 5px 5px 14px; border-radius: 28px; gap: 8px; }
    .mw-composer-requirement > .mw-btn { padding-inline: 12px; }
  }
  @container work-input (max-width: 340px) {
    .mw-composer-requirement { gap: 6px; font-size: 12px; }
    .mw-composer-requirement > .mw-btn > svg { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-composer-requirement { animation: none; } }
  /* The page's line above the box (\`notice\`): what holds for the next send. Read-only takes the box's outline too, focused or not; a failure's outline comes first. */
  .mw-composer__notice { display: flex; align-items: center; gap: 8px; margin: 0 2px 6px; color: var(--muted); font-size: 12px; line-height: 18px; animation: craft-rise var(--dur-move, 250ms) var(--ease-quint); }
  .mw-composer__notice > svg { flex: none; width: 14px; height: 14px; }
  .mw-composer__notice-text { flex: 1; min-width: 0; }
  .mw-composer__notice > .mw-btn { flex: none; }
  .mw-composer[data-notice="readonly"]:not([data-state="failed"]) .mw-composer__box, .mw-composer[data-notice="readonly"]:not([data-state="failed"]) .mw-composer__box:focus-within { box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 22%, var(--line)), var(--lift-1); }
  .mw-composer[data-state="failed"] .mw-composer__box { box-shadow: 0 0 0 1px color-mix(in srgb, var(--red) 45%, transparent), var(--lift-1); }
  .mw-composer[data-state="disabled"] .mw-composer__box { background: var(--wash); box-shadow: 0 0 0 1px var(--line); }
  .mw-composer[data-state="disabled"] .mw-composer__input:not(#mw-composer) { color: var(--muted); cursor: not-allowed; }
  /* In a narrow box the explanation is the part that must be read: it flows as one paragraph that starts beside the mark and
     wraps under it, with the action following its last words, instead of a thin column squeezed between the two. */
  @container mw-composer (max-width: 480px) {
    .mw-composer__status { display: block; }
    .mw-composer__status > .mw-status { margin-right: 8px; vertical-align: 1px; }
    .mw-composer__status .mw-btn--link { margin-left: 8px; vertical-align: baseline; }
    .mw-composer__status > .mw-btn--primary { display: flex; width: fit-content; margin-block-start: 10px; }
${composerFoldRules("")}
    .mw-composer__notice { flex-wrap: wrap; }
    .mw-composer__notice-text { flex-basis: calc(100% - 22px); }
    .mw-composer__notice > .mw-btn { margin-inline-start: 22px; }
    .mw-composer__notice > .mw-btn + .mw-btn { margin-inline-start: 0; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-composer__box { transition: none; } .mw-composer__controls, .mw-composer__notice { animation: none; } }
  @media (max-width: 600px), (pointer: coarse) {
    .mw-composer__text > .mw-composer__input:not(#mw-composer) { font-size: 16px; line-height: 22px; }
    .mw-composer__foot .mw-btn--sm, .mw-composer__foot .mw-btn--icon { min-height: 44px; }
    .mw-composer__foot .mw-btn--icon-only { width: 44px; min-width: 44px; }
    .mw-composer__status > .mw-btn--link, .mw-composer__restore .mw-btn--link, .mw-composer__notice > .mw-btn--link { min-height: 44px; min-width: 44px; }
    .mw-composer__to { gap: 12px; }
    .mw-composer__to .mw-tag:has([data-composer-receiver]) { height: 44px; padding: 0; gap: 0; }
    .mw-composer__to [data-composer-receiver] { min-height: 44px; min-width: 44px; padding-inline: 8px; }
    .mw-composer__to .mw-tag:has([data-composer-receiver]) [data-tag-remove] { flex: none; margin: 0; }
    .mw-composer__to [data-tag-remove] { width: 44px; height: 44px; margin: -10px -13px -10px -11px; }
  }
  @media (max-width: 600px), (max-height: 560px) {${composerRestRules(".mw-composer[data-rest]")}
  }
  @media (max-width: 600px), (max-height: 560px) and (pointer: coarse) {${composerRestTouch(".mw-composer[data-rest]")}
  }`)();

/** Directory list primitives (.mw-dir, .mw-dir-row*) shared by plugin frames and workbench (102-1). */

const PRIMITIVE_PLUGIN_DIR_BASE = /* @__PURE__ */ (() => `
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

`)();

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

export const PRIMITIVE_PLUGIN_DIR = /* @__PURE__ */ (() => PRIMITIVE_PLUGIN_DIR_BASE + PRIMITIVE_DIR_SHELL_EXTRAS)();

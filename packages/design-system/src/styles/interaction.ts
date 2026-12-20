/**
 * Styles for the AI interaction parts (`../interaction.ts`). Kept out of PRIMITIVE_STYLES on purpose: a byte there
 * is paid six times in the frozen page assets. The component board inlines this sheet; a product page takes it when
 * it adopts the parts, in the same change that deletes the rendering they replace (spec §17, P2).
 * Tokens only; the card lays itself out by its own width, so one markup fits the Assistant panel, Coding and a phone.
 * It comes in segments, so a page pays only for the parts it draws (a question without dates leaves the calendar out).
 */
/** Option cards (`renderInteractionOptions` with descriptions): a choice whose difference is said under its name. Part of the question
 * sheet; a page that draws only option cards, such as the settings page's delete confirmation, takes this segment alone. */
export const INTERACTION_OPTION_STYLES = `
/* Options with a reason: the product's choice, the difference under the name, a copper tag for the recommendation. */
.mw-ix-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; width: 100%; }
.mw-ix-option { display: grid; gap: 3px; min-height: 52px; padding: 8px 12px; border: 0; border-radius: var(--r-control, 8px); background: var(--paper); color: var(--ink); font: inherit; text-align: left; cursor: pointer; box-shadow: var(--lift-1), 0 0 0 1px var(--line);
  transition: background-color var(--dur-move) var(--ease-quint), color var(--dur-move) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
.mw-ix-option:hover:not([aria-pressed="true"], [aria-checked="true"]):not(:disabled) { background: color-mix(in srgb, var(--ink) 3%, var(--paper)); }
.mw-ix-option:active:not(:disabled) { transform: scale(.97); }
/* A single pick is a radio (aria-checked); the product's choice styles its selected state from aria-pressed, so mirror them. */
.mw-ix-option:is([aria-pressed="true"], [aria-checked="true"]), .mw-ix-choices .mw-choice[aria-checked="true"] { background: var(--action); color: var(--action-ink); box-shadow: var(--lift-1); }
.mw-ix-option:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
.mw-ix-option__top { display: flex; align-items: center; gap: 6px; }
.mw-ix-option__title { font-weight: var(--weight-control, 500); }
.mw-ix-option__desc { color: var(--muted); font-size: 12px; line-height: 1.4; }
.mw-ix-option:is([aria-pressed="true"], [aria-checked="true"]) .mw-ix-option__desc { color: color-mix(in srgb, var(--action-ink) 74%, transparent); }
.mw-ix-option__check { margin-left: auto; display: inline-grid; opacity: 0; transform: scale(.6); transition: opacity var(--dur-move) var(--ease-quint), transform var(--dur-move) var(--ease-spring); }
.mw-ix-option__check svg { width: 12px; height: 12px; }
.mw-ix-option:is([aria-pressed="true"], [aria-checked="true"]) .mw-ix-option__check, .mw-ix-choices .mw-choice[aria-checked="true"] .mw-choice__check { opacity: 1; transform: none; }
.mw-ix-tag { display: inline-flex; align-items: center; padding: 0 6px; border-radius: var(--r-tag, 6px); background: var(--accent-soft); color: var(--ink); font-size: 11px; font-weight: var(--weight-control, 500); line-height: 18px; }
.mw-ix-option:is([aria-pressed="true"], [aria-checked="true"]) .mw-ix-tag { background: color-mix(in srgb, var(--action-ink) 18%, transparent); color: var(--action-ink); }
.mw-ix-option:disabled { cursor: default; opacity: .6; }
@media (max-width: 760px), (pointer: coarse) { .mw-ix-option { min-height: 44px; } }
@media (prefers-reduced-motion: reduce) {
  :is(.mw-ix-option, .mw-ix-option__check) { animation: none; transition: none; }
}
`;

/** The card, its fields, option groups, banners, the footer and an answered summary: every page that shows a question or a card takes it. */
export const INTERACTION_QUESTION_STYLES = `
.mw-ix-card { container: mw-ix / inline-size; display: grid; gap: 12px; padding: 14px 16px 16px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: 0 0 0 1px var(--line); color: var(--ink); text-align: left; }
/* One column as wide as the card: a long word or a translated label wraps inside it instead of widening the card. */
.mw-ix-question, .mw-ix-operation { grid-template-columns: minmax(0, 1fr); }
.mw-ix-card [hidden] { display: none; }
.mw-ix-head { display: flex; align-items: flex-start; gap: 10px; }
/* The title leads its own line and the kind of card sits beside it as a tag, so the heading is one line, not a stack. */
.mw-ix-heading { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.mw-ix-kicker { order: 1; display: inline-flex; align-items: center; gap: 5px; padding: 0 7px 0 6px; border-radius: 6px; background: var(--rail); color: var(--muted); font-size: 11px; line-height: 20px; white-space: nowrap; }
.mw-ix-kicker > svg:not(.mw-state-ring) { width: 12px; height: 12px; }
.mw-ix-card h3 { margin: 0; color: var(--ink); font-size: 15px; font-weight: var(--weight-title, 600); }
.mw-ix-card h4 { margin: 0; color: var(--ink); font-size: 13px; font-weight: var(--weight-title, 600); }
.mw-ix-card p, .mw-ix-card dl { margin: 0; }
.mw-ix-head > .mw-btn { margin: -4px -6px 0 0; }
.mw-ix-badge { flex: none; display: inline-flex; align-items: center; gap: 6px; margin-top: 2px; padding: 1px 8px 1px 7px; border-radius: 999px; background: var(--rail); color: var(--ink-soft); font-size: 11px; line-height: 18px; white-space: nowrap; }
.mw-ix-badge:empty { display: none; }
.mw-ix-badge[data-tone="waiting"] { background: color-mix(in srgb, var(--amber) 13%, transparent); color: var(--ink); }
.mw-ix-badge[data-tone="done"] { background: color-mix(in srgb, var(--green) 12%, transparent); color: var(--ink); }
.mw-ix-badge[data-tone="failed"] { background: color-mix(in srgb, var(--red) 11%, transparent); color: var(--ink); }
/* Leave room for the title, a translated status and the collapse target before putting them side by side. */
@container mw-ix (max-width: 330px) {
  .mw-ix-question > .mw-ix-head:has(> .mw-ix-badge:not(:empty, [hidden])) { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 0; overflow-wrap: anywhere; }
  .mw-ix-question > .mw-ix-head > .mw-ix-badge { grid-column: 1 / -1; justify-self: start; margin-top: 0; }
  .mw-ix-question > .mw-ix-head > .mw-ix-badge:not(:empty, [hidden]) + .mw-btn { grid-area: 1 / 2; margin-inline-start: 10px; }
  .mw-ix-question > .mw-ix-target { flex-wrap: wrap; overflow-wrap: anywhere; }
}
.mw-ix-intro { color: var(--ink-soft); font-size: 12px; }
.mw-ix-about { order: 2; flex-basis: 100%; color: var(--muted); font-size: 12px; }
.mw-ix-other { display: grid; gap: 4px; width: 100%; margin-top: 2px; color: var(--ink-soft); font-size: 12px; }
.mw-ix-other .mw-input { width: 100%; max-width: none; }
.mw-ix-form { display: grid; gap: 14px; }
.mw-ix-fields { display: grid; gap: 16px; margin: 0; padding: 0; border: 0; min-width: 0; }
.mw-ix-fields:disabled { opacity: .72; }
/* A field: label beside the control when the card is wide enough, above it when not. */
.mw-ix-row { position: relative; isolation: isolate; display: grid; gap: 6px; min-width: 0; }
@container mw-ix (min-width: 520px) { .mw-ix-row { grid-template-columns: 84px minmax(0, 1fr); gap: 14px; } .mw-ix-label { padding-top: 6px; } }
.mw-ix-label { display: grid; align-content: start; gap: 2px; color: var(--ink); font-weight: var(--weight-control, 500); }
.mw-ix-optional { color: var(--muted); font-size: 11px; font-weight: var(--weight-body, 400); }
.mw-ix-row:not(:has([aria-checked="true"])) [data-ix-clear] { display: none; }
.mw-ix-control { display: grid; gap: 6px; min-width: 0; justify-items: start; }
.mw-ix-control > .mw-ix-text { width: 100%; max-width: none; }
.mw-ix-control > textarea.mw-ix-text { min-height: 60px; resize: vertical; }
.mw-ix-hint { color: var(--muted); font-size: 12px; }
.mw-ix-error { color: var(--red); font-size: 12px; }
[data-ix-focus], .mw-ix-preview, .mw-ix-result, .mw-ix-operation { scroll-margin-block: 24px; }
:is(.mw-ix-options, .mw-ix-choices, .mw-ix-refs)[aria-invalid="true"] { border-radius: var(--r-control, 8px); box-shadow: 0 0 0 1px var(--red); }
:is(.mw-ix-options, .mw-ix-choices):focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
${INTERACTION_OPTION_STYLES}.mw-ix-choices .mw-choice { min-width: 0; min-height: 34px; }
.mw-ix-banner { display: grid; gap: 8px; padding: 10px 12px; border-radius: var(--r-control, 8px); background: var(--rail); color: var(--ink); }
.mw-ix-banner[data-tone="waiting"] { background: color-mix(in srgb, var(--amber) 12%, var(--paper)); }
.mw-ix-banner[data-tone="failed"] { background: color-mix(in srgb, var(--red) 10%, var(--paper)); }
.mw-ix-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mw-ix-actions--end { justify-content: flex-end; }
.mw-ix-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding-top: 12px; box-shadow: inset 0 1px 0 var(--line); }
.mw-ix-note { color: var(--muted); font-size: 12px; }
.mw-ix-note[data-tone="error"] { color: var(--red); }
.mw-ix-keys { margin-left: auto; color: var(--faint); font: inherit; font-size: 11px; }
@media (hover: none) { .mw-ix-keys { display: none; } }
.mw-ix-answered dl { padding: 10px 12px; border-radius: var(--r-row, 10px); background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); }
.mw-ix-answered dl, .mw-ix-preview dl { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 6px 14px; width: 100%; font-size: 12px; }
.mw-ix-answered dt, .mw-ix-preview dt { color: var(--muted); }
.mw-ix-answered dd, .mw-ix-preview dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; white-space: pre-line; }
@media (max-width: 760px), (pointer: coarse) {
  :is(.mw-ix-option, .mw-ix-choices .mw-choice) { min-height: 44px; }
  .mw-ix-card .mw-btn { min-height: 44px; }
  .mw-ix-card .mw-btn--icon-only { width: 44px; min-width: 44px; }
}
@media (max-width: 600px) {
  .mw-ix-card { padding: 12px 12px 14px; }
  .mw-ix-foot .mw-ix-actions { width: 100%; }
  .mw-ix-foot [data-ix-action="submit"] { flex: 1; }
}
`;

/** Days and times typed into a field, with the weekday and the zone beside them. */
export const INTERACTION_DATE_STYLES = `
.mw-ix-date { position: relative; display: inline-flex; align-items: center; gap: 4px; }
.mw-ix-date__input { width: 9em; }
.mw-ix-time { width: 72px; }
.mw-ix-weekday { min-width: 2.5em; color: var(--muted); font-size: 12px; }
.mw-ix-when { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.mw-ix-clock { display: inline-flex; align-items: center; gap: 8px; }
.mw-ix-unit, .mw-ix-zone { color: var(--muted); font-size: 12px; white-space: nowrap; }
/* Give the date and its calendar the first row; the weekday can take the next line. */
@container mw-ix (max-width: 225px) {
  .mw-ix-question :is(.mw-ix-date, .mw-ix-when, .mw-ix-clock) { min-width: 0; max-width: 100%; }
  .mw-ix-question .mw-ix-date { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  .mw-ix-question .mw-ix-date__input { width: 100%; max-width: 9em; min-width: 0; }
  .mw-ix-question .mw-ix-date > .mw-btn { grid-area: 1 / 2; }
  .mw-ix-question .mw-ix-zone { white-space: normal; }
}
@media (max-width: 760px), (pointer: coarse) {
  :is(.mw-ix-date__input, .mw-ix-time, input.mw-ix-text, .mw-ix-number .mw-input) { font-size: 16px; min-height: 44px; }
}
`;

/** Steppers for numbers: as tall as a date field, red when refused, a 44px target on touch. */
export const INTERACTION_NUMBER_STYLES = `
.mw-ix-number-row { display: inline-flex; align-items: center; gap: 8px; }
.mw-ix-number { min-height: var(--control-h, 32px); }
.mw-ix-number:has([aria-invalid="true"]) { border-color: var(--red); }
.mw-ix-number .mw-input { width: 56px; min-width: 56px; }
@media (max-width: 760px), (pointer: coarse) {
  .mw-ix-number { min-height: 44px; }
  .mw-ix-number .mw-btn { align-self: stretch; height: auto; width: 44px; min-width: 44px; }
}
`;

/** The calendar popover (with INTERACTION_CLIENT_SCRIPT, not the typed-dates variant). */
export const INTERACTION_CALENDAR_STYLES = `
.mw-ix-row:has(.mw-ix-calendar:not([hidden])) { z-index: 5; }
/* Dates are typed or picked; the calendar is the design system's, never an OS picker. */
.mw-ix-calendar { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; padding: 12px; border-radius: var(--r-card, 12px); background: var(--popover); box-shadow: var(--lift-3); transform-origin: top left; animation: mw-ix-grow var(--dur-move) var(--ease-quint); }
.mw-ix-calendar[data-place="top"] { top: auto; bottom: calc(100% + 6px); transform-origin: bottom left; }
.mw-ix-calendar .mw-calendar__day[aria-pressed="true"] { background: var(--action); color: var(--action-ink); }
@keyframes mw-ix-grow { from { opacity: 0; transform: scale(.96); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .mw-ix-calendar { animation: none; transition: none; }
}
`;

/** Objects and materials: the picked ones as chips, then a search whose results (a menu-styled listbox) are real objects the person may use. */
export const INTERACTION_REFERENCE_STYLES = `
.mw-ix-refs { display: grid; gap: 6px; }
.mw-ix-picked { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; }
:is(.mw-ix-picked, .mw-ix-ref-results) { margin: 0; list-style: none; }
:is(.mw-ix-picked, .mw-ix-ref-status, .mw-ix-ref__meta):empty { display: none; }
.mw-ix-chip { display: inline-flex; align-items: center; max-width: 100%; padding: 3px 3px 3px 10px; border-radius: 99px; background: var(--nav-active); font-size: 13px; }
:is(.mw-ix-chip, .mw-ix-ref) span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mw-ix-chip button { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 99px; background: none; color: var(--muted); cursor: pointer; }
.mw-ix-chip button:hover, .mw-ix-ref[aria-selected=true] { background: var(--nav-hover); }
.mw-ix-chip button:focus-visible { outline: var(--focus-stroke); }
.mw-ix-chip svg { width: 14px; height: 14px; }
.mw-ix-ref-search:has([aria-invalid="true"]) { border-color: var(--red); }
.mw-ix-ref-results:not([hidden]) { display: grid; max-height: 240px; overflow: auto; }
:is(.mw-ix-ref__meta, .mw-ix-ref-status) { flex: none; margin: 0 0 0 auto; color: var(--faint); font-size: 12px; }
@media (max-width: 760px), (pointer: coarse) { .mw-ix-chip button { width: 44px; height: 44px; } }
`;

/** The operation card: what it acts on, exactly what would run, how it stands. Needs the question segment. */
export const INTERACTION_OPERATION_STYLES = `
/* The operation card: what it acts on and exactly what would run. */
/* What it acts on and what it will do sit on one row as two tags of their own colours: the target in the accent's wash, the
   effect in amber. */
.mw-ix-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.mw-ix-target, .mw-ix-impact { display: inline-flex; align-items: start; gap: 6px; max-width: 100%; min-height: 24px; padding: 2px 8px; border-radius: 8px; font-size: 12px; line-height: 18px; }
.mw-ix-target { justify-self: start; background: var(--accent-soft); color: var(--ink-soft); }
.mw-ix-target strong { color: var(--ink); font-weight: var(--weight-control, 500); }
.mw-ix-impact { background: color-mix(in srgb, var(--amber) 11%, transparent); color: var(--ink-soft); }
.mw-ix-target svg, .mw-ix-impact svg { width: 13px; height: 13px; margin-top: 3px; flex: none; }
.mw-ix-target svg { color: var(--accent); }
.mw-ix-impact svg { color: var(--amber); }
.mw-ix-preview { display: grid; gap: 10px; padding: 12px 14px; border-radius: var(--r-row, 10px); background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); outline: 0; }
.mw-ix-preview:not([hidden]) { animation: craft-rise var(--dur-move) var(--ease-quint); }
.mw-ix-status { display: flex; align-items: center; gap: 8px; color: var(--ink-soft); font-size: 12px; }
.mw-ix-status:empty { display: none; }
.mw-ix-status[data-tone="failed"] { color: var(--red); }
.mw-ix-status[data-tone="waiting"] { color: var(--ink); }
.mw-ix-status .mw-spinner { width: 20px; height: 20px; color: var(--accent); }
/* What the operation came to: drawn only by this card, so it travels with it. */
.mw-ix-result { display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 12px; padding: 12px 14px; border-radius: var(--r-row, 10px); background: color-mix(in srgb, var(--green) 7%, var(--paper)); outline: 0; }
.mw-ix-result:not([hidden]) { animation: craft-rise var(--dur-arrive) var(--ease-quint); }
.mw-ix-result__mark { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--green-soft); color: var(--green); }
.mw-ix-result__mark > svg { width: 16px; height: 16px; }
.mw-ix-result__body { display: grid; gap: 6px; }
.mw-ix-result__body > p { color: var(--muted); font-size: 12px; }
/* Same waiting dot as a step that waits: the note qualifies the result, it is not a failure. */
.mw-ix-result__body > .mw-ix-result__note { display: flex; align-items: baseline; gap: 8px; color: var(--ink-soft); }
.mw-ix-result__note::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); transform: translateY(-1px); }
.mw-ix-result__details { padding: 10px 12px; border-radius: var(--r-control, 8px); background: var(--paper); font-size: 12px; }
@media (prefers-reduced-motion: reduce) {
  :is(.mw-ix-preview, .mw-ix-result) { animation: none; transition: none; }
}
`;

/** Next steps and the mark inside a composer. */
export const INTERACTION_STEP_STYLES = `
/* Next steps beside a composer: views of the records above; the input gives them room and takes it back. */
.mw-ix-steps { --mw-ix-step-h: 50px; flex: none; display: flex; gap: 8px; }
.mw-ix-steps:not(:has(.mw-ix-step:not([hidden]))) { display: none; }
.mw-ix-step { display: inline-flex; align-items: center; gap: 8px; height: var(--mw-ix-step-h); padding: 0 14px 0 12px; border: 0; border-radius: var(--r-composer, 15px); background: var(--paper); color: var(--ink); font: inherit;
  font-weight: var(--weight-control, 500); white-space: nowrap; cursor: pointer; box-shadow: var(--lift-2);
  animation: mw-ix-step-in var(--dur-move) var(--ease-quint); transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
.mw-ix-step:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 3%, var(--paper)); }
.mw-ix-step:active:not(:disabled) { transform: scale(.97); }
.mw-ix-step:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
.mw-ix-step[data-secondary] { background: transparent; box-shadow: inset 0 0 0 1px var(--line-strong); color: var(--ink-soft); }
.mw-ix-step:disabled { opacity: .5; cursor: not-allowed; }
.mw-ix-step__glyph { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--action); color: var(--action-ink); }
.mw-ix-step__glyph svg { width: 12px; height: 12px; }
.mw-ix-step[data-secondary] .mw-ix-step__glyph, .mw-ix-step:not([data-busy]) .mw-ix-step__spin, .mw-ix-step[data-busy] .mw-ix-step__glyph { display: none; }
.mw-ix-step__spin { width: 14px; height: 14px; color: var(--accent); }
.mw-ix-step[data-waiting]::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); }
@keyframes mw-ix-step-in { from { opacity: 0; transform: translateX(6px) scale(.98); } to { opacity: 1; transform: none; } }
@media (max-width: 760px), (pointer: coarse) {
  .mw-ix-step { min-height: 44px; }
}
@media (max-width: 600px) {
  .mw-ix-steps { width: 100%; }
  .mw-ix-step:not([data-secondary]) { flex: 1; justify-content: center; }
}
@media (prefers-reduced-motion: reduce) {
  .mw-ix-step { animation: none; transition: none; }
}
`;
/**
 * What carries a card across time: where its facts came from, a field's raised question, a value that landed (the shared
 * data-craft-new wash) or was refreshed in the background, an answered summary, a version that moved, a result, the composer's mark. Needs the question segment.
 */
export const INTERACTION_TRACE_STYLES = `
.mw-ix-card h5 { margin: 0 0 4px; font-size: 12px; font-weight: var(--weight-title, 600); }
.mw-ix-evidence { color: var(--muted); font-size: 12px; }
.mw-ix-evidence > summary { width: fit-content; cursor: pointer; list-style: none; border-radius: var(--r-tag, 6px); }
.mw-ix-evidence > summary::-webkit-details-marker { display: none; }
.mw-ix-evidence > summary::before { content: "›"; display: inline-block; width: 12px; transition: transform var(--dur-move) var(--ease-quint); }
.mw-ix-evidence[open] > summary::before { transform: rotate(90deg); }
.mw-ix-evidence > summary:hover { color: var(--ink); }
.mw-ix-evidence > summary:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
.mw-ix-evidence dl { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 4px 12px; margin: 8px 0 0; font-family: var(--font-mono, monospace); font-size: 11px; }
.mw-ix-evidence dt { color: var(--faint); }
.mw-ix-evidence dd { margin: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
.mw-ix-refreshed { color: var(--accent); font-size: 11px; font-weight: var(--weight-body, 400); }
/* A question the field raises before it changes. */
.mw-ix-notice { display: grid; gap: 8px; width: 100%; padding: 10px 12px; border-radius: var(--r-control, 8px); background: var(--accent-soft); color: var(--ink); font-size: 12px; }
.mw-ix-notice:not([hidden]) { animation: craft-rise var(--dur-move) var(--ease-quint); }
.mw-ix-answered { display: grid; gap: 8px; justify-items: start; }
.mw-ix-version { display: inline-flex; padding: 0 6px; border-radius: var(--r-tag, 6px); background: var(--control-fill); color: var(--ink-soft); font-size: 11px; line-height: 18px; }
.mw-ix-target .mw-ix-version:not([data-changed]) { background: var(--paper); }
.mw-ix-version[data-changed] { background: color-mix(in srgb, var(--amber) 16%, transparent); color: var(--ink); }
.mw-ix-into { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px; border-radius: var(--r-tag, 6px); background: var(--accent-soft); color: var(--ink); font-size: 12px; white-space: nowrap; }
.mw-ix-into svg { width: 12px; height: 12px; }
@media (prefers-reduced-motion: reduce) {
  .mw-ix-notice { animation: none; transition: none; }
}
`;
/** Every segment: the component board, and a page that draws all of them. */
export const INTERACTION_STYLES = `${INTERACTION_QUESTION_STYLES}${INTERACTION_DATE_STYLES}${INTERACTION_NUMBER_STYLES}${INTERACTION_CALENDAR_STYLES}${INTERACTION_REFERENCE_STYLES}${INTERACTION_OPERATION_STYLES}${INTERACTION_STEP_STYLES}${INTERACTION_TRACE_STYLES}`;

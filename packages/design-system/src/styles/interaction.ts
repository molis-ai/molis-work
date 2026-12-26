import { renderPluginTintBindings } from "../palette.js";
import { naturalFold } from "../micro-rules.js";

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
.mw-ix-label { display: grid; align-content: start; gap: 2px; min-width: 0; color: var(--ink); font-weight: var(--weight-control, 500); overflow-wrap: anywhere; }
/* An Agent often writes a whole sentence as the label. Label column, gap and control fill the line exactly, so a label that asks for more
   than its 84px takes the line and the control wraps under it. Its words ask for 84px less than they need: a name of two short lines stays beside. */
@container mw-ix (min-width: 520px) {
  .mw-ix-row { display: flex; flex-wrap: wrap; gap: 6px 14px; }
  .mw-ix-label { flex: 1 0 auto; min-width: 84px; max-width: 100%; padding-top: 6px; }
  .mw-ix-label > :first-child { max-width: 100%; margin-inline-end: -84px; }
  .mw-ix-row > .mw-ix-control { flex: 999 1 calc(100% - 99px); }
}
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
/* An answers card: one line per question, its answer on the right; pressing it opens the control in place. */
.mw-ix-fields:has(> .mw-ix-ask) { gap: 0; }
.mw-ix-ask + .mw-ix-ask { border-top: 1px solid var(--line); }
.mw-ix-ask__line { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 46px; padding: 4px 0; border: 0; background: none; color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.mw-ix-ask__line:disabled { cursor: default; }
.mw-ix-ask__line:focus-visible { outline: 0; }
.mw-ix-ask__question { min-width: 0; color: var(--ink-soft); }
.mw-ix-ask__answer { flex: 0 1 auto; display: inline-flex; align-items: center; gap: 6px; max-width: 62%; min-height: 30px; padding: 3px 9px 3px 12px; border-radius: var(--r-control, 8px); box-shadow: 0 0 0 1px var(--line); font-weight: var(--weight-title, 600); overflow-wrap: anywhere; transition: background-color var(--dur-move) var(--ease-quint); }
.mw-ix-ask__answer > span { min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.mw-ix-ask__answer > span:empty::before { content: attr(data-blank); color: var(--muted); font-weight: var(--weight-body, 400); }
.mw-ix-ask__answer > svg { flex: none; width: 13px; height: 13px; color: var(--faint); transition: transform var(--dur-move) var(--ease-quint); }
.mw-ix-ask__line:hover:not(:disabled) .mw-ix-ask__answer { background: var(--rail); }
.mw-ix-ask__line:focus-visible .mw-ix-ask__answer { outline: var(--focus-stroke); outline-offset: 2px; }
.mw-ix-ask__line[aria-expanded="true"] .mw-ix-ask__answer > svg { transform: rotate(180deg); }
.mw-ix-ask:has([aria-invalid="true"]) .mw-ix-ask__answer { box-shadow: 0 0 0 1px var(--red); }
.mw-ix-ask[data-settled] .mw-ix-ask__answer { animation: mw-ix-settled var(--dur-moment) var(--ease-quint); }
@keyframes mw-ix-settled { from { background: var(--accent-soft); } }
${naturalFold(".mw-ix-ask__more", '.mw-ix-ask__line:not([aria-expanded="true"]) + .mw-ix-ask__more')}
.mw-ix-ask__more > div { min-height: 0; overflow: hidden; }
.mw-ix-ask__line[aria-expanded="true"] + .mw-ix-ask__more > div { overflow: visible; }
.mw-ix-ask .mw-ix-row { display: block; padding: 2px 1px 14px; }
.mw-ix-ask .mw-ix-label { position: absolute; width: 1px; min-width: 0; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
.mw-ix-ask .mw-ix-other > span { display: none; }
.mw-ix-ask .mw-ix-other { width: 160px; margin: 0; }
@container mw-ix (min-width: 380px) {
  .mw-ix-ask .mw-ix-control { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px; }
  .mw-ix-ask .mw-ix-control > :is(.mw-ix-options, .mw-ix-text, .mw-ix-refs, .mw-ix-hint, .mw-ix-error, .mw-ix-notice) { flex-basis: 100%; }
  .mw-ix-ask :is(.mw-ix-hint, .mw-ix-error) { text-align: right; }
}
@media (prefers-reduced-motion: reduce) {
  .mw-ix-ask[data-settled] .mw-ix-ask__answer { animation: none; }
  :is(.mw-ix-ask__answer, .mw-ix-ask__answer > svg) { transition: none; }
}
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
/* Takes the label's width without adding to it: a value refreshed in the background never moves the control under the label. */
.mw-ix-refreshed { width: 0; min-width: 100%; color: var(--accent); font-size: 11px; font-weight: var(--weight-body, 400); }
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

/**
 * The receipt under a supplement (`createInputReceipts`). Tokens only, so both themes come from the palette. Each kind of content
 * has its own container and colour: the fact is a solid chip in its state's colour, the run record a green ground, the model's
 * claim a dashed chip and a dashed accent ground with a 「AI 说」 tag, never a dot or a check, so a claim cannot read as a
 * fact. The fact and the claim share one line when they fit.
 */
export const INPUT_RECEIPTS_STYLES = `
.mw-receipt{display:block;margin:6px 0 0;max-width:100%;color:var(--muted);font-size:12px;line-height:1.5;text-align:left}
.mw-receipt>summary{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;list-style:none;cursor:pointer;border-radius:var(--r-tag)}
.mw-receipt>summary::-webkit-details-marker{display:none}
.mw-receipt>summary:focus-visible{outline:var(--focus-stroke);outline-offset:2px}
.mw-receipt__fact{display:inline-flex;align-items:center;gap:6px;min-height:22px;padding:0 8px;border-radius:999px;background:color-mix(in srgb,currentColor 10%,transparent)}
.mw-receipt__fact::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}
.mw-receipt__fact::after{content:"";flex:none;width:5px;height:5px;margin:-3px 0 0 2px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);opacity:.6;transition:transform var(--dur-hover,130ms) var(--ease-quint)}
.mw-receipt[open] .mw-receipt__fact::after{margin-top:3px;transform:rotate(-135deg)}
.mw-receipt[data-state=read] .mw-receipt__fact{color:var(--green)}
.mw-receipt:is([data-state=unread],[data-state=waiting]) .mw-receipt__fact,.mw-receipt__ask{color:var(--amber)}
.mw-receipt[data-state=withdrawn] .mw-receipt__fact::before{background:none;box-shadow:inset 0 0 0 1px currentColor}
.mw-receipt__ask,.mw-receipt__link{flex-basis:100%;padding-left:8px}
.mw-receipt__link{min-width:0;overflow-wrap:anywhere}
.mw-receipt__added{min-width:0;color:var(--ink-soft);overflow-wrap:anywhere}
.mw-receipt:not([open]) .mw-receipt__link{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-receipt__body{display:grid;gap:8px;margin-top:8px}
.mw-receipt__body :where(dl,dd,p,ul){margin:0}
.mw-receipt__body dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:2px 12px}
.mw-receipt__body dd{color:var(--ink-soft);overflow-wrap:anywhere}
.mw-receipt__facts{padding:8px 10px;border-radius:var(--r-row);background:var(--green-soft)}
.mw-receipt__who{margin-bottom:-4px;font-weight:var(--weight-control)}
.mw-receipt__note{color:var(--faint);font-size:11px}
.mw-receipt__body dt{color:var(--muted)}
.mw-receipt__acts{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.mw-tray__list{display:grid;gap:4px;padding:0;list-style:none}
.mw-receipt__problem{color:var(--danger)}
.mw-receipt--host{font-style:normal}
@media (prefers-reduced-motion:reduce){.mw-receipt__fact::after{transition:none}}
`;

/**
 * Keeping someone's edits when what they were editing changed elsewhere (docs/design/rule-stale-reload/README.md「组件板新增」, plan A
 * decided 2026-11-06): buttons inside an alert, the row that keeps what you wrote under its field, the dot on a step and a field's
 * arrival wash. The parts are `renderAlert`'s `actions`, `renderKept` and `renderStepDot` of the SDK's /ui; their specimens are on
 * the board (#alert-actions, #kept, #step-dot, #field-wash). Served in the Workbench and settings sheets, where the rule editor and
 * Feed's rule page draw them; every control is an existing one, these rules only place them.
 */
export const KEEP_EDITS_STYLES = `
  /* 1 · Buttons inside an alert: under its words, so the next step reads as the answer to what the alert says. One shape for
     every alert with a next step; a page never writes its own row. The column is the alert's own width, so a long button wraps
     instead of widening the alert and its words. */
  .mw-alert { min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .mw-alert > :is(strong, p) { min-width: 0; overflow-wrap: anywhere; }
  .mw-alert__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
  /* An action's words are never cut (DESIGN): only a label that cannot fit the row wraps, and only that button grows. */
  .mw-alert__actions > .mw-btn { max-width: 100%; height: auto; white-space: normal; text-align: start; padding-block: 4px; line-height: 1.35; }
  .mw-alert__title { display: flex; align-items: flex-start; gap: 6px; }
  .mw-alert__mark { display: inline-grid; place-items: center; flex: none; width: 20px; height: 20px; }
  .mw-alert[tabindex="-1"]:focus { outline: none; }
  /* What became of something cut off (renderOutcomes): what is not known stands on its own ground, what is known is a plain list under it. */
  .mw-outcomes { display: grid; gap: 8px; min-width: 0; color: var(--ink-soft); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
  .mw-outcomes :is(h4, p, ul) { margin: 0; }
  .mw-outcomes > h4 { color: var(--ink); font-size: 13px; font-weight: 600; }
  .mw-outcomes__group { display: grid; gap: 4px; min-width: 0; }
  .mw-outcomes__group > strong { color: var(--ink); font-size: 13px; font-weight: 500; }
  .mw-outcomes__group[data-known="false"] { padding: 10px 12px; border-radius: 12px; background: var(--amber-soft); }
  .mw-outcomes__group > ul { display: grid; gap: 4px; padding: 0; list-style: none; }
  .mw-outcomes li { display: grid; grid-template-columns: 14px minmax(0, 1fr); align-items: start; gap: 0 8px; color: var(--ink); }
  .mw-outcomes li > .mw-state-ring { margin-top: 3px; }
  .mw-outcomes li > small { grid-column: 2; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-outcomes__actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .mw-outcomes__actions > .mw-btn { max-width: 100%; height: auto; min-height: 28px; white-space: normal; text-align: start; }
  /* It rises in when it first appears; on success its mark settles (the one bounce here, kept for a finished moment); it hops once
     when a blocked press sends someone back to it. A repaint leaves these off, so nothing moves twice. */
  .mw-alert--rise { animation: craft-rise var(--dur-move) var(--ease-quint); }
  .mw-alert--success.mw-alert--rise .mw-alert__mark { animation: mw-alert-land var(--dur-move) var(--ease-spring); }
  .mw-alert.is-nudged { animation: mw-alert-nudge var(--dur-move) var(--ease-quint); }
  @keyframes mw-alert-land { from { transform: scale(.6); } to { transform: none; } }
  @keyframes mw-alert-nudge { 0% { transform: none; } 40% { transform: translateY(-3px); } 100% { transform: none; } }

  /* 2 · What you wrote, kept under the field it came from: the amber of "waits on the person" (DESIGN「Reading load」). Once put back
     the same slot holds the other version, neutral, with the way back. */
  .mw-kept { display: grid; gap: 4px; min-width: 0; padding: 8px 8px 8px 12px; border-radius: var(--r-control); background: var(--amber-soft); }
  .mw-kept.is-swapped { background: var(--surface-soft); }
  .mw-kept__head { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .mw-kept__who { flex: 1; min-width: 0; color: var(--ink); font-size: 12px; font-weight: var(--weight-control); overflow-wrap: anywhere; }
  /* The clamp gives the third line its ellipsis; the shared check reads the same cut. */
  .mw-kept__text { margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .mw-kept__text.is-open { display: block; -webkit-line-clamp: unset; }
  .mw-kept__text.is-blank { color: var(--muted); }
  /* The padding reaches a finger without taking line room, as the link beside a status mark does. */
  .mw-btn.mw-kept__more { --reach: 4px; justify-self: start; min-height: 0; padding: var(--reach) 0; margin-block: calc(-1 * var(--reach)); font-size: 13px; line-height: 20px; text-decoration: underline; text-underline-offset: 3px; }
  .mw-btn.mw-kept__more[hidden] { display: none; }
  /* A group arrives one after another, half a hover apart. */
  .mw-kept--rise { animation: craft-rise var(--dur-move) var(--ease-quint) backwards; animation-delay: calc(var(--i, 0) * var(--dur-hover) / 2); }
  @media (max-width: 760px), (pointer: coarse) { .mw-btn.mw-kept__more { --reach: 12px; } }
  /* Forced colours drop the wash: a border the system paints keeps the row's edge. */
  @media (forced-colors: active) { .mw-kept { border: 1px solid transparent; } }

  /* 3 · A dot on a step that holds something to look at: in the corner of the step's number. The number is a centred grid, so the
     dot's place starts from its middle. Amber like the row it points to; its ring keeps it apart from the number's edge. */
  .mw-step-dot { position: absolute; width: 8px; height: 8px; border-radius: 50%; background: var(--amber); box-shadow: 0 0 0 2px var(--paper); transform: translate(9px, -9px); }
  [aria-current] .mw-step-dot { display: none; }
  @media (forced-colors: active) { .mw-step-dot { forced-color-adjust: none; background: Highlight; } }

  /* 4 · A field whose content just changed: the same [data-craft-new] moment on the same clock (molisCraft.land(node, "field")), but
     the row's opaque wash would hide the words in a field. A tenth of the accent shows as much and leaves the words readable; it
     reaches a little past the field's edge. The attribute is named twice so the variant outweighs the one rule wherever the sheets
     put it. */
  [data-craft-new][data-craft-new="field"]::after { inset: -4px -8px; border-radius: var(--r-control); background: color-mix(in srgb, var(--accent) 10%, transparent); }

  @media (prefers-reduced-motion: reduce) { .mw-alert--rise, .mw-alert--success.mw-alert--rise .mw-alert__mark, .mw-alert.is-nudged, .mw-kept--rise { animation: none; } }
  html[data-craft-still] :is(.mw-alert--rise, .mw-alert--rise .mw-alert__mark, .mw-alert.is-nudged, .mw-kept--rise) { animation: none !important; }
`;

/** The bell, the list it opens and one notice in it. */
export const NOTICE_STYLES = `
  .mw-notice-bell { position: relative; display: inline-grid; }
  .mw-notice-bell__count, .mw-notice-bell__dot { position: absolute; pointer-events: none; box-shadow: 0 0 0 2px var(--paper); }
  .mw-notice-bell__count {
    inset-block-start: -2px; inset-inline-start: calc(100% - 14px); min-inline-size: 16px; block-size: 16px; padding: 0 4px;
    border-radius: 8px; background: var(--action); color: var(--action-ink);
    font-size: 11px; line-height: 16px; font-weight: var(--weight-title, 600); font-variant-numeric: tabular-nums; text-align: center; white-space: nowrap;
  }
  .mw-notice-bell__dot { inset-block-start: 4px; inset-inline-end: 4px; inline-size: 7px; block-size: 7px; border-radius: 50%; background: var(--accent); }
  .mw-notices {
    display: flex; flex-direction: column; inline-size: min(100%, 380px); max-block-size: 480px; overflow: hidden;
    border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--popover, var(--paper)); box-shadow: var(--lift-2); color: var(--ink);
  }
  .mw-notices > header { display: flex; align-items: center; gap: 4px; flex: none; min-block-size: 44px; padding: 6px 8px 6px 16px; border-block-end: 1px solid var(--line); }
  .mw-notices > header h3 { flex: 1; min-inline-size: 0; margin: 0; font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-notices > ul { display: grid; gap: 2px; margin: 0; padding: 4px; list-style: none; overflow: hidden auto; }
  .mw-notice {
    position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); column-gap: 10px; align-items: start;
    padding: 10px 12px 10px 18px; border-radius: var(--r-row, 10px);
    &:hover, &:focus-within { background: var(--nav-hover); }
    &[data-unread]::before { content: ""; position: absolute; inset-inline-start: 6px; inset-block-start: 21px; inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--accent); }
    &[data-unread] strong { font-weight: var(--weight-title, 600); }
  }
  .mw-notice__mark { display: grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 8px; background: var(--rail); color: var(--ink-soft); svg { inline-size: 16px; block-size: 16px; } }
  .mw-notice__copy {
    display: grid; gap: 2px; min-inline-size: 0;
    strong { color: var(--ink); font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; color: var(--ink-soft); font-size: 12px; line-height: 18px; }
    small { color: var(--muted); font-size: 11px; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .mw-notice:focus-within .mw-notice__copy > * { display: block; overflow: visible; white-space: normal; overflow-wrap: anywhere; -webkit-line-clamp: unset; line-clamp: unset; }
  .mw-notice__actions { grid-column: 2; display: flex; flex-wrap: nowrap; gap: 8px; margin-block-start: 8px; min-inline-size: 0; }
`;

/** No scrollbar is drawn anywhere: every region still scrolls by wheel, touch, keys and focus, and the shared
 * edge fade (`data-overflow-fade`) says where more is. Under forced colours the system's own scrollbars come back,
 * because there the fade is dropped and the bar is the only cue. This is the only place a page sets
 * `scrollbar-width` or styles `::-webkit-scrollbar`; `tests/scrollbars-hidden.test.ts` keeps it that way. */
export const HIDDEN_SCROLLBAR_STYLES = "@media not (forced-colors:active){*{scrollbar-width:none}*::-webkit-scrollbar{display:none;width:0;height:0}}";

/** Linear × Coss interaction texture. Loaded after every page stylesheet so it owns the
 * final colour ramp, elevation, motion and icon calibration without moving any layout.
 * Structure, density and component ownership stay with the existing layers. */

/** Menus, popovers and compact dialogs that share one raised-surface recipe. */
// `.tree-filter.tree-filter` matches what `.tree-filter` does; it keeps the list's weight at two classes, as it was while Feed's two-class filter row
// selector was in it, so the rules that use it still win where they did (BL-b44-feed-home-dir-and-styles).
const RAISED_SURFACE = ":is(.tree-filter.tree-filter, .global-search-dialog, .runtime-plan-dialog, dialog.mw-dialog--alert)";

/** Modals that dim the app behind them. */
const SCRIMMED = ":is(.global-search-dialog, .runtime-plan-dialog, dialog.mw-dialog--alert)";

export const INTERACTION_TEXTURE_STYLES = `
  /* Text texture: macOS-grade smoothing and fixed-width digits wherever counts are scanned. */
  body {
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  body :is(small, time, kbd, .mw-object-status, .tab-item, .tree-entry, .directory-row-state) {
    font-variant-numeric: tabular-nums;
  }
  ::selection { background: color-mix(in srgb, var(--focus) 26%, transparent); color: var(--ink); }
  body :is(h1, h2, h3) { text-wrap: balance; }
  body :is(p, blockquote, li, figcaption) { text-wrap: pretty; }
  body a:not([class]) { text-underline-offset: 2.5px; text-decoration-thickness: from-font; }

  /* One shared interaction curve. Rest → hover → press is a tone step, never a lift. */
  :where(button, a, summary, [role="button"], .tree-entry, .tab-item) {
    transition:
      background-color var(--dur-hover) var(--ease-quint),
      color var(--dur-hover) var(--ease-quint),
      border-color var(--dur-hover) var(--ease-quint),
      box-shadow var(--dur-hover) var(--ease-quint),
      opacity var(--dur-hover) var(--ease-quint);
  }
  body :is(button, [role="button"], summary):active:not(:disabled, [aria-disabled="true"], [aria-expanded], [aria-haspopup]) {
    filter: brightness(.96);
  }
  html[data-resolved-theme="dark"] body :is(button, [role="button"], summary):active:not(:disabled, [aria-disabled="true"], [aria-expanded], [aria-haspopup]) {
    filter: brightness(1.06);
  }
  body.immersive-workbench :is(.tab-item-close, .tab-add-button):active:not(:disabled) {
    background: var(--nav-press);
  }

  /* Icons sit one step quieter than their label and resolve on interaction.
   * Lucide draws on a 24 grid, so 2 keeps a 16px glyph at a Linear-weight 1.33px stroke. */
  body:is(.immersive-workbench, .settings-page, .project-preferences-page) svg { stroke-width: 2; }
  body.immersive-workbench .tab-item-close svg {
    transition: color var(--dur-hover) var(--ease-quint), opacity var(--dur-hover) var(--ease-quint);
  }
  body.immersive-workbench .tab-add-button svg {
    width: var(--icon-md); height: var(--icon-md);
  }
  ${renderPluginTintBindings()}

  /* Ownership wash follows the current plugin onto its list and empty mark, not onto the paper. */
  body.immersive-workbench .plugin-stage-list :is(.mw-dir-row.is-selected, .mw-dir-row[aria-current="page"], .directory-list-row.is-selected, .mw-stage-entry:is(.is-selected, .is-open, [aria-selected="true"])) {
    background: var(--nav-active);
  }
  body.immersive-workbench .plugin-stage-list .mw-dir-row-wrap:has(.is-selected),
  body.immersive-workbench .plugin-stage-list .mw-dir-row-wrap:has([aria-current="page"]){
    background: color-mix(in srgb, var(--plugin-tint, var(--ink)) 10%, transparent);
  }
  body.immersive-workbench .mw-empty > svg { color: var(--plugin-tint, var(--muted)); }
  body.immersive-workbench .plugin-stage-chrome .tree-create svg { color: var(--plugin-tint, var(--muted)); }

  /* Floating surfaces have no outline: the one floating lift separates them in Light, and in Dark that lift is a
   * light edge (see --shadow) with a top highlight, so they read as the third layer.
   * Repeated at workbench and Dark specificity because several surfaces pin their own shadow there. */
  body ${RAISED_SURFACE},
  body.immersive-workbench ${RAISED_SURFACE},
  html[data-resolved-theme="dark"] body.immersive-workbench ${RAISED_SURFACE} {
    border: 0;
    box-shadow: var(--lift-3, var(--control-shadow)), inset 0 1px 0 var(--edge-highlight);
  }
  /* One scrim for every transient surface, so Dark never washes the app with a light veil. */
  body ${SCRIMMED}::backdrop,
  body.immersive-workbench ${SCRIMMED}::backdrop,
  html[data-resolved-theme="dark"] body.immersive-workbench ${SCRIMMED}::backdrop,
  body.immersive-workbench dialog:is([data-create-dialog], [data-frame-picker])::backdrop {
    background: var(--scrim);
    backdrop-filter: none;
  }
  body.immersive-workbench .tab-item.is-active {
    box-shadow: var(--surface-shadow), inset 0 0 0 1px var(--hairline), inset 0 1px 0 var(--edge-highlight);
  }
  body.immersive-workbench .tab-item:active:not(.is-active) { background: var(--nav-press); }

  /* No scrollbar is drawn; the edge fade says where more is. */
  ${HIDDEN_SCROLLBAR_STYLES}

  /* Fields answer focus with the thin grey line on their own edge, never an outer halo. */
  body :is(input, select, textarea):not([type="checkbox"], [type="radio"], [type="range"], .mw-slider, .mw-input, .mw-textarea, .mw-select, [data-plain-field]):focus-visible {
    outline: var(--focus-stroke);
    outline-offset: var(--focus-stroke-inset);
    border-color: var(--control-ring);
    box-shadow: none;
  }
  body :is(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not(.mw-slider):not(.mw-input), select:not(.mw-select), textarea:not(.mw-textarea)) {
    transition: border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
  }
  body :is(input, textarea)::placeholder { color: var(--faint); }

  /* Status marks read as tone, not as a second bordered container.
   * Keep the default token on .mw-object-status only. Putting it on
   * body[data-desktop-shell=true] .mw-object-status would beat every
   * .mw-object-status--* family rule and collapse all statuses to idle. */
  .mw-object-status { --mw-object-status-tone: var(--tone-idle); }
  .mw-object-status,
  body[data-desktop-shell="true"] .mw-object-status {
    border-color: transparent;
    border-radius: 6px;
    background: color-mix(in srgb, var(--mw-object-status-tone, var(--muted)) 11%, transparent);
    color: var(--mw-object-status-tone);
    font-size: 12px;
    font-weight: 400;
    letter-spacing: 0;
  }
  .mw-object-status svg {  flex: none; }
  .mw-object-status--in_progress { --mw-object-status-tone: var(--tone-progress); }
  .mw-object-status--waiting_user { --mw-object-status-tone: var(--tone-attention); }
  .mw-object-status--waiting { --mw-object-status-tone: var(--tone-hold); }
  .mw-object-status--blocked { --mw-object-status-tone: var(--tone-blocked); }
  .mw-object-status--completed { --mw-object-status-tone: var(--tone-done); }
  .mw-object-status--archived { --mw-object-status-tone: var(--tone-quiet); }

  .mw-dir-row[data-settings-section="appearance"] { --plugin-tint: var(--tone-attention); }
  .mw-dir-row[data-settings-section="runtimes"] { --plugin-tint: var(--tone-progress); }
  .mw-dir-row[data-settings-section="planning"] { --plugin-tint: var(--tone-hold); }
  .mw-dir-row[data-settings-section="diagnostics"] { --plugin-tint: var(--tone-blocked); }
  .mw-dir-row[data-settings-section="general"] { --plugin-tint: var(--tone-idle); }
  .mw-dir-row[data-settings-section="guidance"] { --plugin-tint: var(--tone-progress); }
  .mw-dir-row[data-settings-section="rules"] { --plugin-tint: var(--tone-done); }

  /* Kickers are the same quiet tags, never stadium pills. */
  body[data-desktop-shell="true"] .mw-detail-kicker span,
  body[data-desktop-shell="true"] .mw-detail-kicker span:first-child,
  .mw-detail-kicker > :is(span, .mw-status) {
    padding: 4px 8px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 400;
    background: color-mix(in srgb, var(--status-tone, var(--ink)) 11%, transparent);
    color: var(--status-tone, var(--ink-soft));
  }

  /* One segmented control everywhere: a recessed track with a raised chip on the current choice. */
  body :is(.settings-segmented, .locale-switch, .mw-toggle-group) {
    display: inline-flex;
    gap: 4px;
    padding: 4px;
    border: 0;
    border-radius: 12px;
    background: var(--control-fill);
    box-shadow: none;
  }
  body :is(.settings-segmented, .locale-switch, .mw-toggle-group) > :is(button, a) {
    min-height: 26px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    font-weight: var(--weight-control, 500);
    box-shadow: none;
    transition: color var(--dur-move, 250ms) var(--ease-quint), background-color var(--dur-hover, 130ms) var(--ease-quint), box-shadow var(--dur-move, 250ms) var(--ease-quint);
  }
  body :is(.settings-segmented, .locale-switch, .mw-toggle-group) > :is(button, a):hover { color: var(--ink); background: transparent; }
  body :is(.settings-segmented, .locale-switch, .mw-toggle-group) > :is([aria-current="true"], [aria-current="page"], [aria-pressed="true"], .is-current, .is-active) {
    color: var(--ink);
    background: var(--paper);
    box-shadow: var(--shadow-soft), inset 0 1px 0 var(--edge-highlight);
  }

  @media (prefers-reduced-motion: reduce) {
    :where(button, a, summary, [role="button"], .tree-entry, .tab-item) { transition: none; }
    body :is(button, [role="button"], summary):active:not(:disabled, [aria-disabled="true"], [aria-expanded], [aria-haspopup]) { filter: none; }
    body :is(input, select, textarea) { transition: none; }
  }
`;

import { CAPABILITY_PACK_STYLES } from "@molis-ai/molis-work-design-system/capability-pack";
import { addReadingStyles } from "./reading.js";
import { mountKit } from "./page.js";
import type { RetainedSettingsPage } from "../settings/elements.js";

declare global {
  var molisWorkBindKit: (scope: ParentNode, page?: RetainedSettingsPage) => void;
}

// Directories share the settings column and the Skill editor. Only pages using this client load its styles.
// An icon and its words stay on one line; the words wrap under themselves (an upgrade's line in English).
const PAGE_STYLES = `
.kit-settings .mw-items { padding: 0; list-style: none; }
.kit-settings .mw-facts dd { white-space: pre-wrap; }
.kit-settings .mw-radio-group { display: grid; gap: 10px; border: 0; margin: 0; padding: 0; }
.kit-settings .mw-check-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 32px; }
.kit-settings .mw-check-row small { flex: 1 1 100%; padding-left: 24px; }
.skill-full-text { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.sk-ask-answer p { white-space: pre-wrap; overflow-wrap: anywhere; }
.kit-settings [data-kit-local-import] > select { margin-right: 8px; }
.skill-import-row { padding-block: 12px; border-bottom: 1px solid var(--line); }
.au-ask { display: grid; gap: 16px; min-width: 0; max-width: 680px; }
.au-ask > h3 { margin: 0; color: var(--ink); font-size: 16px; font-weight: var(--weight-title, 600); line-height: 1.4; overflow-wrap: anywhere; }
.au-ask > .kit-note { margin: -8px 0 0; }
.au-field { display: grid; gap: 6px; min-width: 0; }
.au-field :is(.mw-input, .mw-textarea) { width: 100%; box-sizing: border-box; }
.au-field .mw-toggle-group { justify-self: start; max-width: 100%; flex-wrap: wrap; }
.au-field .mw-toggle { white-space: nowrap; }
.au-body { min-height: 260px; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.7; resize: vertical; }
.au-more > summary { padding: 4px 0; color: var(--ink-soft); font-size: 13px; cursor: pointer; }
.au-more[open] > summary { margin-bottom: 10px; }
.au-actions, .au-own { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.au-drafting, .au-drafted { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0; color: var(--muted); font-size: 12px; }
.au-drafting { color: var(--ink-soft); font-size: 13px; }
.au-failure:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
.kit-settings :is(.kit-toolbar,.kit-tools) :is(.mw-select,.mw-select-picker,.mw-select-picker__trigger) { width: auto; flex: none; max-width: 100%; }
.kit-io button[popovertarget] { anchor-name: --kit-actions; }
.kit-import-menu { position: fixed; position-anchor: --kit-actions; inset: anchor(bottom) anchor(right) auto auto; margin: 6px 0 0; }
.kit-summary, .kit-scene-note { color: var(--muted); font-size: 13px; line-height: 1.6; margin: 16px 0; }
.kit-settings [data-kit-notice], .kit-settings [data-kit-local-import] { margin-block: 12px; }
.kit-settings [hidden], .kit-settings.kit-reading > :is(.kit-toolbar,.kit-tools), .kit-batching .kit-io, .kit-batching [data-kit-kind] { display: none; }
.kit-settings [data-kit-body] { position: relative; min-width: 0; }
.kit-related { display: grid; gap: 16px; min-width: 0; }
.kit-related:empty { display: none; }
.kit-detail > header p { margin: 0; color: var(--muted); line-height: 1.65; overflow-wrap: anywhere; }
.kit-associated { display: grid; gap: 12px; }
.kit-associated > span { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; }
.kit-associated strong { min-width: 0; max-width: 72%; text-align: end; font-weight: 400; color: var(--ink-soft); overflow-wrap: anywhere; }
.kit-detail .mw-state-rows, .kit-detail .mw-state-rows > li, .kit-detail .mw-now { background: none; padding-inline: 0; }
.kit-detail .mw-state-rows { gap: 8px; overflow: visible; }
.kit-detail .mw-now { padding-block: 2px; }
.kit-detail .kit-chips:has([data-kit-act="item"]) { gap: 8px; }
.kit-detail .kit-chips .mw-btn { max-width: 100%; height: auto; }
.kit-detail .kit-chips .mw-btn span { white-space: normal; text-align: start; overflow-wrap: anywhere; }
.kit-detail p { overflow-wrap: anywhere; }
/* Size both control groups from their contents. The document still uses the whole reading width. */
.kit-reader .kit-detail[data-kit-skill] { grid-template-columns: minmax(4em, 1fr) fit-content(72%); column-gap: 12px; }
.kit-detail[data-kit-skill] > *, .kit-skill-body > article { grid-column: 1 / -1; }
.kit-skill-use, .kit-skill-body { display: grid; grid-template-columns: subgrid; align-items: center; }
.kit-skill-use > span, .kit-skill-body > h4, .kit-associated > span { margin: 0; color: var(--ink); font-size: 14px; font-weight: var(--weight-control); line-height: 1.5; }
/* Use the segmented control with native radios so arrows, focus and the saved value stay together. */
.kit-skill-use .skill-segments { min-width: 0; margin: 0; flex-wrap: wrap; }
.skill-segments .mw-toggle { display: inline-flex; flex: auto; align-items: center; justify-content: center; cursor: pointer; font-weight: var(--weight-control); }
.skill-segments .mw-toggle:has(:checked) { color: var(--ink); background: var(--paper); box-shadow: var(--lift-1); }
.skill-segments input { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.skill-segments label:has(:focus-visible) { outline: var(--focus-stroke); outline-offset: 1px; }
.skill-segments:disabled label { opacity: .6; cursor: default; }
@media (forced-colors: active) { .skill-segments label:has(:checked) { text-decoration: underline; } }
.kit-skill-body { row-gap: 12px; padding-top: 20px; border-top: 1px solid var(--hairline); }
.kit-detail .kit-reading-controls { gap: 8px; justify-content: end; }
.kit-reading-controls > [data-sk-body] { flex: auto; }
.kit-reading-controls:empty { display: none; }
.kit-detail > .kit-sec { gap: 10px; margin-block-start: 8px; }
.kit-detail > .kit-sec > h4 { font-size: 13px; }
.kit-detail > .kit-sec .kit-note { font-size: 13px; line-height: 1.75; }
.kit-records.mw-section-well { min-width: 0; padding: 0 16px; }
.kit-records > * + * { border-top: 1px solid var(--hairline); }
.kit-records > .kit-sec { padding-block: 14px; }
.kit-records > details[open] { padding-bottom: 14px; }
.kit-records .mw-now { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.kit-detail summary { cursor: pointer; font-size: 13px; padding-block: 8px; color: var(--ink-soft); }
.kit-records > .mw-disclosure > summary { min-height: 46px; font-weight: var(--weight-control); color: var(--ink); }
.kit-records > .mw-disclosure > summary::before { order: 1; margin-inline-start: auto; }
.kit-detail summary:hover { color: var(--accent-strong); }
.kit-detail > .kit-server { gap: 10px; }
.kit-server .kit-source { gap: 10px; font-size: 13px; }
.kit-server .mw-status { font: inherit; color: var(--ink-soft); }
.kit-server-now { display: grid; gap: 16px; justify-items: start; min-width: 0; margin-block: 8px; }
.kit-server-now > .kit-line { font-size: 14px; line-height: 1.7; }
.kit-role-links summary span { color: var(--muted); font-variant-numeric: tabular-nums; }
.kit-role-links .kit-chips { display: grid; grid-template-columns: repeat(auto-fill,minmax(min(100%,170px),1fr)); margin: 10px 0; }
.kit-role-links .kit-chips .mw-btn { justify-content: start; text-align: start; height: auto; min-height: 32px; padding-block: 6px; }
.kit-role-links .kit-chips .mw-btn:not(:hover,:focus-visible) { color: var(--ink-soft); }
.kit-inventory { min-width: 0; max-width: 100%; }
.kit-inventory ul { list-style: none; margin: 8px 0; padding: 0 0 0 20px; display: grid; gap: 12px; }
.kit-inventory li { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 16px; overflow-wrap: anywhere; }
.kit-records :is(.kit-connection,.kit-supplement,.kit-outer) > div { display: grid; grid-template-columns: minmax(0,1fr); gap: 14px; }
.kit-records .kit-sec { grid-template-columns: minmax(80px, 22%) minmax(0, 1fr); align-items: baseline; overflow-wrap: anywhere; }
.kit-records .kit-sec > :not(h4) { grid-column: 2; color: var(--ink-soft); }
@container kit (min-width: 621px) {
  .kit-facts .mw-facts { grid-template-columns: minmax(80px, 22%) minmax(0, 1fr); gap: 6px 8px; align-items: baseline; }
}
@media (pointer: coarse) { .kit-detail summary, .kit-settings .skill-segments label { min-height: 44px; } }
.kit-row .kit-code { display: block; max-width: 100%; font-size: 11px; flex: 1 0 100%; }
.kit-loadout { gap: 16px; margin: 0 0 24px; }
.kit-loadout.kit-assignment { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 12px; padding: 16px; margin-bottom: 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
.kit-assignment .skill-strip { grid-column: 1 / -1; }
.kit-assignment .kit-chips { justify-content: flex-end; }
.kit-count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.kit-recipient { display: grid; gap: 4px; min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
.kit-recipient small { color: var(--muted); font-size: 12px; }
.kit-recipient strong { font-size: 16px; }
.kit-assignment [data-kit-act=inherit] { margin-inline-end: 8px; }
@container kit (max-width: 460px) {
  .kit-assignment:has([data-kit-act=inherit]) {
    grid-template-columns: minmax(0,1fr);
    & .kit-recipient { display: flex; align-items: baseline; gap: 4px 10px; flex-wrap: wrap; }
    & [data-kit-act=inherit] { margin-inline-end: auto; }
  }
}
@container kit (max-width: 620px) {
  .kit-detail .mw-list-detail__trail { max-width: 100%; }
  .kit-skill-use .mw-toggle { padding-inline: 9px; }
}
@media (pointer:coarse) { .kit-settings :is(.kit-toolbar,.kit-tools,.kit-pager,.kit-chips,.kit-loadout,.kit-detail) .mw-btn { min-height: 44px; min-width: 44px; } }
.kit-settings .mw-item__end :is(.mw-status, .mw-badge) { white-space: nowrap; }
.kit-inline-empty { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; padding: 10px 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); color: var(--muted); font-size: 12px; }
.kit-line > svg { width: 14px; height: 14px; flex: none; }
.kit-code { color: var(--muted); font-size: 12px; font-weight: 400; }
.kit-dot { color: var(--faint); }
.kit-sec { display: grid; gap: 8px; min-width: 0; }
.kit-sec > h4 { margin: 0; color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
.kit-note { margin: 0; max-width: 640px; color: var(--muted); font-size: 12px; line-height: 1.55; }
.kit-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
.kit-line > svg { color: var(--muted); }
.kit-line > span { flex: 1 1 0; min-width: 0; }
.kit-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.kit-places.mw-items { border: none; box-shadow: none; padding: 0; gap: 4px; background: transparent; }
.kit-places .mw-item { min-height: 36px; padding: 2px 10px 2px 2px; background: none; box-shadow: none; }
.kit-places .mw-mark { width: 28px; height: 28px; box-shadow: none; }
.kit-packhead { display: grid; gap: 6px; }
.kit-packhead p { margin: 0; }
.mw-now .mw-status-line { align-items: flex-start; }
.mw-now .mw-status-line > span:last-child { min-width: 0; line-height: 1.5; }
.kit-import { display: grid; gap: 18px; margin-top: 16px; padding: 18px 20px; border-radius: 14px; background: var(--paper); box-shadow: var(--lift-1); animation: craft-rise var(--dur-move) var(--ease-quint); }
.kit-import__head { display: grid; gap: 10px; }
.kit-import__head h2 { margin: 0; font-size: 16px; font-weight: var(--weight-title, 600); }
.kit-import__head h2:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
.kit-file { display: flex; align-items: center; gap: 10px; margin: 0; padding: 8px 10px; border-radius: 10px; background: var(--surface-soft); }
.kit-file > svg { width: 16px; height: 16px; flex: none; color: var(--ink-soft); }
.kit-file > span { display: grid; gap: 1px; min-width: 0; }
.kit-file strong { font-size: 13px; overflow-wrap: anywhere; }
.kit-file small { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.kit-import .mw-item__end { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px 8px; }
.kit-cards { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.kit-card { display: grid; gap: 8px; padding: 12px 0; }
.kit-card > :not(.kit-card__head) { margin-left: 42px; }
.kit-card .mw-badge { justify-self: start; height: auto; min-height: 20px; white-space: normal; }
.kit-card.is-muted strong { color: var(--muted); }
.kit-card__head { display: flex; align-items: center; gap: 10px; }
.kit-card__head > span:last-child { display: grid; gap: 1px; min-width: 0; }
.kit-card__head strong { font-size: 13px; font-weight: var(--weight-control, 500); }
.kit-card__head small { color: var(--muted); font-size: 12px; }
.kit-import__foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding-top: 14px; border-top: 1px solid var(--line); }
@media (prefers-reduced-motion: reduce) { .kit-import { animation: none; } }
/* A Skill being edited (docs/design/skill-improvement scheme B): the form on the left, trying and comparing on the right, the
   save bar pinned under both; below the workspace's own 860px the columns become tabs. */
.sk-work { container: sk-work / inline-size; display: grid; gap: 14px; min-width: 0; margin-top: 12px; animation: craft-rise var(--dur-move) var(--ease-quint); }
.sk-work__head { display: grid; gap: 6px; min-width: 0; }
.sk-work__head > .mw-btn { justify-self: start; }
.sk-work__title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.sk-work__title h3:focus { outline: none; }
.sk-work__title h3:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
.sk-work__title h3 { margin: 0; color: var(--ink); font-size: 16px; font-weight: var(--weight-title, 600); line-height: 1.4; overflow-wrap: anywhere; }
.sk-work__live, .sk-note { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 4px 6px; margin: 0; color: var(--ink-soft); font-size: 12px; line-height: 1.5; }
.sk-work__live > span, .sk-note > span { min-width: 0; }
:is(.sk-work__live, .sk-note, .sk-lead, .sk-case) > svg { width: 14px; height: 14px; flex: none; margin-top: 2px; color: var(--muted); }
.sk-work__cols { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 20px; align-items: start; min-width: 0; }
.sk-col { display: grid; gap: 14px; min-width: 0; align-content: start; }
.sk-col--side { position: sticky; top: 16px; max-height: calc(var(--settings-view-h, 100dvh) - 120px); overflow-y: auto; padding-left: 20px; border-left: 1px solid var(--line); }
.sk-editor { display: grid; gap: 16px; min-width: 0; }
.sk-narrow-tabs { display: none; }
.sk-panel, .sk-try, .sk-compare { display: grid; gap: 14px; min-width: 0; align-content: start; }
.sk-lead { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); color: var(--ink-soft); font-size: 12px; line-height: 1.5; }
.sk-cases { display: grid; gap: 6px; }
.kit-settings .sk-case { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 6px 10px; align-items: start; min-height: 0; padding: 10px 12px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); }
.sk-case__text { display: grid; gap: 2px; min-width: 0; }
.sk-case__text strong { font-size: 13px; font-weight: var(--weight-control, 500); overflow-wrap: anywhere; }
.sk-case__text small { color: var(--muted); font-size: 12px; }
.sk-case__text .sk-case__task { display: -webkit-box; overflow: hidden; color: var(--ink-soft); overflow-wrap: anywhere; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.sk-case > .mw-item__end { grid-column: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.sk-case-form { display: grid; gap: 12px; padding: 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
.sk-compare > .mw-toggle-group { justify-self: start; max-width: 100%; flex-wrap: wrap; }
.sk-compare .mw-toggle { white-space: nowrap; }
.sk-what { margin: 0; color: var(--muted); font-size: 12px; }
.sk-diff { max-height: 520px; overflow: auto; border-radius: var(--r-card, 12px); }
/* The settings content keeps 48px under its last line (styles/project-settings-page.ts); the bar sits over it, flush with the edge. */
.sk-work__bar { position: sticky; bottom: -48px; z-index: 2; display: grid; gap: 10px; padding-bottom: 12px; background: var(--paper); }
.kit-prompt-form { display: grid; gap: 10px; }
@container sk-work (max-width: 860px) {
  .sk-narrow-tabs { display: block; }
  .sk-side-tabs { display: none; }
  .sk-work__cols { grid-template-columns: minmax(0, 1fr); }
  .sk-col--side { position: static; max-height: none; overflow: visible; padding-left: 0; border-left: 0; }
  .sk-work[data-tab="edit"] .sk-col--side, .sk-work:not([data-tab="edit"]) .sk-col--edit { display: none; }
}@media (prefers-reduced-motion: reduce) { .sk-work { animation: none; } }
@media (max-width: 600px) { .kit-card > :not(.kit-card__head) { margin-left: 0; } .kit-import { padding: 14px; } }
`;

export function addKitStyles(): void {
  if (document.querySelector("style[data-kit-styles]")) return;
  const style = document.createElement("style");
  style.dataset.kitStyles = "";
  addReadingStyles();
  style.textContent = CAPABILITY_PACK_STYLES + PAGE_STYLES;
  document.head.append(style);
}

// The directory loader binds the page now and each one the settings cover
// places later (its root may be the page itself).
const mounted = new WeakSet<HTMLElement>();
const bind = (scope: ParentNode, page?: RetainedSettingsPage) => {
  const roots = scope instanceof HTMLElement && scope.matches("[data-kit-settings]") ? [scope] : [...scope.querySelectorAll<HTMLElement>("[data-kit-settings]")];
  for (const root of roots) {
    if (!mounted.has(root) && (page || !root.closest("[data-settings-panel]"))) { addKitStyles(); mounted.add(root); mountKit(root, page); }
  }
};
globalThis.molisWorkBindKit = bind;
bind(document);
document.addEventListener("molis-work:settings-embed", event => bind((event as CustomEvent<{ root?: ParentNode }>).detail?.root ?? document));

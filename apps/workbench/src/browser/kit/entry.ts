import { CAPABILITY_PACK_STYLES } from "@molis-ai/molis-work-design-system/capability-pack";
import { SKILL_CARD_STYLES } from "../../styles/skill-cards.js";
import { mountKit } from "./page.js";
import type { KitSettingsPage } from "./writing.js";

declare global {
  var molisWorkBindKit: (scope: ParentNode, page?: KitSettingsPage) => void;
}

// Directories share the settings column and the Skill editor. Only pages using this client load its styles.
// An icon and its words stay on one line; the words wrap under themselves (an upgrade's line in English).
const PAGE_STYLES = `
:is(body.project-preferences-page, .settings-stage) .settings-content > .settings-document.kit-settings, body.immersive-workbench .settings-stage .settings-document.kit-settings, .settings-document.kit-settings { width: 100%; max-width: 1100px; }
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
.au-readonly { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 10px 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
.au-readonly > span { flex: 1 1 200px; min-width: 0; }
.au-failure:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
.kit-toolbar, .kit-tools, .kit-io, .kit-toolbar > .settings-page-heading, .kit-text-heading, .kit-pager, .kit-pager > div, .kit-loadout { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; min-width: 0; }
.kit-toolbar { margin: 8px 0 20px; }
.kit-toolbar > .settings-page-heading { margin: 0 auto 0 0; padding: 0; }
.kit-toolbar > .settings-page-heading h1 { margin: 0; }
.kit-toolbar [data-kit-count] { color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
.kit-search { position: relative; display: inline-flex; align-items: center; flex: 1 1 190px; min-width: 0; max-width: 300px; }
.kit-search > svg { position: absolute; left: 10px; width: 16px; height: 16px; color: var(--muted); pointer-events: none; }
.kit-settings .kit-search input.mw-input { width: 100%; padding-left: 34px; }
.kit-settings :is(.kit-toolbar,.kit-tools) :is(.mw-select,.mw-select-picker,.mw-select-picker__trigger) { width: auto; flex: none; max-width: 100%; }
.kit-io button[popovertarget] { anchor-name: --kit-actions; }
.kit-import-menu { position: fixed; position-anchor: --kit-actions; inset: anchor(bottom) anchor(right) auto auto; margin: 6px 0 0; }
.kit-tools { margin: 0 0 16px; gap: 4px; }
.kit-states { display: flex; flex-wrap: wrap; align-items: center; gap: 0 clamp(12px,2cqi,24px); min-width: 0; }
.kit-states > button { border: none; color: var(--muted); background: none; padding: 9px 0; cursor: pointer; font: inherit; font-size: 13px; }
.kit-states > button:hover { color: var(--ink); }
.kit-states > button[aria-pressed=true] { color: var(--ink); font-weight: var(--weight-title); box-shadow: inset 0 -2px var(--ink); }
.kit-states > button:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
.kit-toolbar .settings-page-heading .settings-heading-title { display: contents; }
.kit-toolbar [data-kit-count] { order: -1; }
.kit-toolbar .settings-page-heading h1 { order: -2; }
.kit-settings .kit-tools > .mw-btn, .kit-settings .kit-pager .mw-btn { box-shadow: none; border-color: transparent; }
.kit-settings .kit-tools > .mw-btn:not(:hover), .kit-settings .kit-pager .mw-btn:not(:hover) { background: transparent; }
.kit-spacer { flex: 1 1 auto; }
.kit-summary, .kit-scene-note { color: var(--muted); font-size: 13px; line-height: 1.6; margin: 16px 0; }
.kit-settings [data-kit-notice], .kit-settings [data-kit-local-import] { margin-block: 12px; }
.kit-settings { container: kit / inline-size; }
.kit-settings [hidden], .kit-settings.kit-reading > :is(.kit-toolbar,.kit-tools), .kit-batching .kit-io, .kit-batching [data-kit-kind] { display: none; }
.kit-settings [data-kit-body] { position: relative; min-width: 0; }
.kit-motion { position: absolute; inset: 0; pointer-events: none; z-index: 1; overflow: clip; }
.kit-motion > span { position: absolute; transform-origin: left top; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kit-related:empty { display: none; }
.kit-settings .kit-detail { display: grid; grid-template-columns: minmax(0,1fr); min-width: 0; gap: 18px; align-content: start; scroll-margin-block-start: 12px; }
.kit-detail > header h3 { font-size: 22px; overflow-wrap: anywhere; margin: 0; width: fit-content; max-width: 100%; }
.kit-detail > header h3:focus-visible { outline-offset: 2px; border-radius: var(--r-row); }
.kit-detail > header p { margin: 0; color: var(--muted); line-height: 1.65; overflow-wrap: anywhere; }
.kit-reader { overflow-x: clip; display: grid; grid-template-columns: clamp(174px,26%,252px) minmax(0,1fr); align-items: start; gap: clamp(24px,4cqi,60px); }
.kit-rail { display: grid; align-content: start; position: sticky; top: 6px; max-height: calc(var(--settings-view-h, 100dvh) - 200px); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; gap: 3px; padding: 4px; min-width: 0; }
.kit-rail > button { display: grid; grid-template-columns: minmax(0,1fr); gap: 4px; position: relative; min-width: 0; text-align: start; border: 0; border-radius: var(--r-row); padding: 13px 14px; background: transparent; color: var(--ink-soft); cursor: pointer; font: inherit; }
.kit-rail strong, .kit-rail small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 14px; font-weight: var(--weight-control); line-height: 1.5; }
.kit-rail small { color: var(--muted); font-size: 12px; font-weight: normal; }
.kit-rail > button:hover { background: var(--nav-hover); }
.kit-rail > button[aria-current] { background: var(--nav-active); color: var(--ink); }
.kit-rail > button[aria-current] strong { font-weight: var(--weight-title); }
.kit-rail > button[aria-current]::before { content: ""; position: absolute; top: 21px; left: 5px; width: 4px; height: 4px; background: var(--accent); border-radius: 50%; }
.kit-rail > button:focus-visible { outline: var(--focus-stroke); }
.kit-detail > .kit-associated { display: flex; flex-wrap: wrap; gap: 10px 22px; font-size: 12px; color: var(--muted); }
.kit-associated strong { font-weight: var(--weight-control); color: var(--ink); margin-left: 4px; overflow-wrap: anywhere; }
.kit-settings .kit-detail .au-readonly { padding: 0; background: none; box-shadow: none; color: var(--muted); font-size: 12px; }
.kit-detail .mw-list-detail__trail { position: sticky; top: 0; z-index: 1; margin: 0; padding: 4px 0; background: var(--paper); border: none; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up { box-shadow: none; border-color: transparent; }
.kit-detail .mw-list-detail__trail .mw-list-detail__up:not(:hover) { background: none; }
.kit-detail p { overflow-wrap: anywhere; }
.kit-settings .kit-detail .skill-segments { margin: 0; display: flex; flex-wrap: wrap; gap: 4px; width: fit-content; max-width: 100%; }
.kit-settings .kit-detail .skill-segments label { min-width: max-content; padding: 4px 12px; font-size: 12px; }
.kit-text-heading { justify-content: space-between; margin-top: 4px; padding-top: 16px; border-top: 1px solid var(--line); }
.kit-text-heading h4 { margin: 0; font-size: 14px; }
.kit-detail summary { cursor: pointer; font-size: 13px; padding-block: 8px; color: var(--ink-soft); }
.kit-detail .mw-facts { margin-top: 12px; }
.kit-pager, .kit-loadout { justify-content: space-between; }
.kit-pager { margin-top: 18px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.kit-pager > div { margin-inline-start: auto; }
.kit-pager button > svg { width: 15px; height: 15px; }
.kit-state::before { content: ""; display: inline-block; width: 5px; height: 5px; margin: 0 7px 2px 0; box-shadow: inset 0 0 0 1px var(--muted); border-radius: 50%; }
.kit-state[data-mode=auto]::before { background: var(--muted); }
.kit-state[data-mode=off] { color: var(--muted); }
.kit-row .kit-code { display: block; max-width: 100%; font-size: 11px; flex: 1 0 100%; }
.kit-row .skill-face__foot { flex-wrap: wrap; }
.kit-loadout { gap: 16px; margin: 0 0 24px; }
.kit-recipient { display: grid; gap: 7px; padding: 13px 18px; min-width: 106px; color: var(--paper); background: var(--ink); border-radius: 7px; clip-path: polygon(0 0,100% 0,100% calc(100% - 12px),calc(100% - 12px) 100%,0 100%); overflow-wrap: anywhere; }
.kit-recipient small { opacity: .8; font-size: 12px; }
.kit-recipient strong { font-size: 16px; }
@container kit (max-width: 620px) {
  .kit-reader { grid-template-columns: minmax(0,1fr); gap: 0; }
  .kit-rail { display: none; }
  .kit-toolbar { gap: 8px; }
  .kit-toolbar .kit-search { order: 4; max-width: none; flex-basis: 100%; }
  .kit-tools { flex-wrap: wrap; }
  .kit-states { flex-basis: 100%; }
  .kit-detail .mw-list-detail__trail { max-width: 100%; }
  .kit-pager .kit-shortcuts { display: none; }
  .kit-settings .kit-detail .skill-segments label { padding-inline: 5px; }
}
@media (pointer:coarse) { .kit-settings :is(.kit-toolbar,.kit-tools,.kit-pager,.kit-chips,.kit-loadout,.kit-detail) .mw-btn { min-height: 44px; min-width: 44px; } }
.kit-settings .mw-item__end :is(.mw-status, .mw-badge) { white-space: nowrap; }
.kit-inline-empty { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; padding: 10px 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); color: var(--muted); font-size: 12px; }
.kit-detail > header { display: grid; gap: 6px; }
.kit-kind { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
.kit-kind svg, .kit-source > svg, .kit-line > svg { width: 14px; height: 14px; flex: none; }
.kit-code { color: var(--muted); font-size: 12px; font-weight: 400; }
.kit-source { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; margin: 0; color: var(--muted); font-size: 12px; }
.kit-dot { color: var(--faint); }
.kit-sec, .kit-outer { display: grid; gap: 8px; min-width: 0; }
.kit-sec > h4, .kit-outer > h4 { margin: 0; color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
.kit-outer { padding-top: 14px; border-top: 1px solid var(--line); }
.kit-note { margin: 0; max-width: 640px; color: var(--muted); font-size: 12px; line-height: 1.55; }
.kit-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
.kit-line > svg { color: var(--muted); }
.kit-line > span { flex: 1 1 0; min-width: 0; }
.kit-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.kit-places.mw-items { box-shadow: none; padding: 0; gap: 4px; background: transparent; }
.kit-places .mw-item { min-height: 36px; padding: 2px 10px 2px 2px; background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); }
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
.kit-card { display: grid; gap: 8px; padding: 10px 12px; border-radius: 10px; background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); }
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
  style.textContent = CAPABILITY_PACK_STYLES + SKILL_CARD_STYLES + PAGE_STYLES;
  document.head.append(style);
}

// The directory loader binds the page now and each one the settings cover
// places later (its root may be the page itself).
const mounted = new WeakSet<HTMLElement>();
const bind = (scope: ParentNode, page?: KitSettingsPage) => {
  const roots = scope instanceof HTMLElement && scope.matches("[data-kit-settings]") ? [scope] : [...scope.querySelectorAll<HTMLElement>("[data-kit-settings]")];
  for (const root of roots) {
    if (!mounted.has(root) && (page || !root.closest("[data-settings-panel]"))) { addKitStyles(); mounted.add(root); mountKit(root, page); }
  }
};
globalThis.molisWorkBindKit = bind;
bind(document);
document.addEventListener("molis-work:settings-embed", event => bind((event as CustomEvent<{ root?: ParentNode }>).detail?.root ?? document));

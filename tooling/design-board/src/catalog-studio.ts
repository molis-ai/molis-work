import { BASELINE_SKIN, CATEGORY_LABEL_KEYS, renderMenu, renderMenuGroup, renderMenuItem, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { CATEGORY_COLOR_IDS, escapeHtml, icon, renderButton, renderCheckbox, renderComposer, renderInput, renderSwitch, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogHref } from "./catalog.js";
import { composerLabelsIn } from "./catalog-language.js";
import type { CatalogSay } from "./catalog-parts.js";

/** Layout of the development catalog only. The preview and the workbench supply the same semantic roles. */
export const STUDIO_STYLES = `
  body.mw-catalog-page {
    --board-gutter: max(32px, (100vw - 1270px) / 2);
    --board-rule: color-mix(in srgb, var(--ink) 9%, transparent);
    background: var(--paper);
  }
  .mw-catalog-page .mw-catalog-top {
    min-height: 64px; gap: 6px; padding: 0 var(--board-gutter);
    background: var(--paper); border-bottom: 1px solid var(--board-rule);
  }
  .mw-catalog-top h1 { font-size: 17px; letter-spacing: -.045em; font-weight: 650; }
  .mw-catalog-top h1 a { display: inline-flex; align-items: baseline; color: var(--ink); gap: 4px; text-decoration: none; }
  .mw-catalog-top h1 span { color: var(--muted); font-weight: 450; }
  .mw-catalog-top h1 b { font-size: 14px; letter-spacing: -.01em; font-weight: 500; }
  .mw-catalog-top h1 b::before { content: "/"; font-weight: 400; color: var(--line-strong); margin: 0 14px 0 10px; }
  .mw-catalog-top__tools { display: flex; align-items: center; gap: 4px; margin-inline-start: auto; }
  .mw-catalog-top :is([data-catalog-browse], .mw-catalog-top__tools > button) {
    display: inline-flex; justify-content: center; align-items: center; gap: 8px; min-height: 32px; min-width: 32px;
    background: none; border: 0; padding: 0 8px; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; border-radius: 8px;
  }
  .mw-catalog-top :is([data-catalog-browse], .mw-catalog-top__tools > button):hover { color: var(--ink); background: var(--nav-hover); }
  .mw-catalog-top button[data-catalog-browse], html:not([data-resolved-theme=dark]) [popovertarget=board-colors] svg:last-child,
  html[data-resolved-theme=dark] [popovertarget=board-colors] svg:first-child { display: none; }
  .mw-catalog-top button svg { width: 16px; height: 16px; }
  .mw-catalog-top [data-catalog-search] { margin-right: 12px; position: relative; }
  .mw-catalog-top [data-catalog-search]::after { content: ""; position: absolute; right: -8px; height: 15px; width: 1px; background: var(--line); }
  .mw-catalog-top kbd { border: 0; padding: 0; box-shadow: none; background: none; font: inherit; font-size: 12px; color: var(--faint); margin-left: 6px; }
  .mw-board-options:popover-open {
    inset: 55px var(--board-gutter) auto auto; margin: 0; padding: 10px; display: grid; gap: 10px;
    max-width: calc(100vw - 24px); border: 0; border-radius: 14px; box-shadow: var(--lift-2); background: var(--popover); color: var(--ink);
  }
  .mw-board-options > span { font-size: 12px; color: var(--muted); padding: 4px 4px 0; }
  .mw-board-options .mw-toggle-group button { flex: 1 0 auto; white-space: nowrap; }
  .mw-board-options .mw-toggle-group { width: 100%; justify-content: space-between; }
  #board-colors { --mini-light: ${BASELINE_SKIN.light.page}; --mini-dark: ${BASELINE_SKIN.dark.page}; }
  #board-colors:popover-open { padding: 16px; gap: 14px; width: min(310px,calc(100vw - 24px)); }
  #board-colors .mw-toggle-group:has([data-theme-option]) { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); padding: 0; gap: 9px; background: none; border: 0; box-shadow: none; }
  #board-colors [data-theme-option] { display: grid; grid-template-rows: 46px auto; gap: 7px; justify-items: center; height: auto; min-width: 0; padding: 3px; background: none; border: 0; box-shadow: none; color: var(--muted); font-size: 12px; }
  #board-colors [data-theme-option]::before {
    content: ""; display: block; width: 100%; height: 46px; border-radius: 8px; background-color: var(--paper);
    background-image: linear-gradient(to right, var(--mini-line),var(--mini-line)),linear-gradient(to right, var(--mini-line),var(--mini-line)),linear-gradient(90deg,var(--mini-rail) 26%,transparent 26%);
    background-repeat: no-repeat; background-position: 62% 35%, 52% 55%, center; background-size: 44% 4px, 34% 3px, 100% 100%;
    --mini-rail: color-mix(in srgb, var(--muted) 20%, transparent); --mini-line: color-mix(in srgb, var(--muted) 68%, transparent); box-shadow: inset 0 0 0 1px var(--board-rule);
  }
  #board-colors [data-theme-option=light]::before { background-color: var(--mini-light); }
  #board-colors [data-theme-option=dark]::before { background-color: var(--mini-dark); }
  #board-colors [data-theme-option=system]::before { background: linear-gradient(120deg,var(--mini-light) 50%,var(--mini-dark) 50%); }
  #board-colors [data-theme-option][aria-pressed=true] { color: var(--ink); }
  #board-colors [data-theme-option][aria-pressed=true]::before { box-shadow: inset 0 0 0 1px var(--board-rule),0 0 0 2px var(--paper),0 0 0 3px var(--ink); }
  .mw-catalog-top__tools [data-board-notes][aria-pressed=true] { color: var(--ink); background: var(--nav-active); }
  body.mw-catalog-page:not([data-show-notes]) .mw-catalog__use { display: none; }
  body.mw-catalog-page .mw-catalog__section > h2 { font-size: 19px; margin-bottom: 22px; line-height: 1.4; }
  body.mw-catalog-page .mw-catalog__section > .mw-catalog__specimens > .mw-catalog__specimen > figcaption { font-size: 13px; }
  .mw-catalog-page :is(#button, #button-group, #groups, #menu, #tabs) > .mw-catalog__specimens {
    grid-template-columns: repeat(auto-fit, minmax(min(100%,330px),1fr)); gap: 34px 48px; align-items: start;
  }

  /* The scrolling sheet contains the specimens' absolute labels, so hash navigation leaves the top bar in place. */
  body.mw-catalog-page .mw-catalog {
    position: relative; container-type: size; margin: 0; border-radius: 0; box-shadow: none;
    grid-template-columns: clamp(152px,16vw,204px) minmax(0,1fr); gap: 52px clamp(32px,5vw,72px);
    padding: 32px var(--board-gutter) 90px; align-content: start;
  }
  .mw-catalog-page .mw-catalog__index { top: 0; max-height: calc(100cqh + 80px); overflow-y: auto; padding: 0 2px 8px; }
  .mw-catalog-page .mw-catalog__index:popover-open { overscroll-behavior: contain; }
  .mw-catalog-page .mw-catalog__section :is(.mw-subtask__thread, .mw-platform-area__body, .mw-compose__nested, .mw-form__body) { overscroll-behavior-y: auto; }
  .mw-catalog__index .mw-catalog__index-find { display: none; }
  .mw-catalog-page .mw-catalog__index a, .mw-catalog__index summary {
    display: flex; gap: 8px; align-items: center; min-height: 33px; font-size: 13px; color: var(--ink-soft); cursor: pointer; padding: 0 9px;
  }
  .mw-catalog-page .mw-catalog__index a[hidden] { display: none; }
  .mw-catalog__index a[data-catalog-section] { color: var(--muted); font-size: 12px; min-height: 29px; }
  .mw-catalog-page .mw-catalog__index a[aria-current="page"] { color: var(--ink); background: none; font-weight: 600; }
  .mw-catalog-page .mw-catalog__index a[aria-current="page"]::after { content: ""; background: currentColor; width: 5px; height: 5px; border-radius: 50%; margin-inline-start: auto; }
  .mw-board-links > span, .mw-catalog__index summary { display: flex; align-items: center; margin: 21px 0 5px; padding-inline: 9px; font-size: 12px; line-height: 20px; color: var(--faint); }
  .mw-catalog__index summary:hover { color: var(--ink); }
  .mw-catalog__index summary::-webkit-details-marker { display: none; }
  .mw-catalog__index summary svg { height: 14px; width: 14px; }
  .mw-catalog__index details[open] summary svg { transform: rotate(180deg); }
  .mw-catalog-page .mw-catalog__index:popover-open {
    display: block; position: fixed; inset: 11vh auto auto 50%; translate: -50% 0; margin: 0; padding: 8px;
    width: min(480px, calc(100vw - 32px)); max-height: 72dvh; border: none; border-radius: 16px;
    box-shadow: var(--lift-2); background: var(--popover); color: var(--ink);
  }
  .mw-catalog-page .mw-catalog__index:popover-open::backdrop { backdrop-filter: blur(5px); background: color-mix(in srgb, var(--paper) 54%, transparent); }
  .mw-catalog__index:popover-open .mw-catalog__index-find { display: block; position: sticky; top: -8px; z-index: 1; background: var(--popover); padding: 6px 0; }
  .mw-catalog__index .mw-catalog__index-find input { width: 100%; font-size: 15px; }
  .mw-catalog-page .mw-catalog__index[data-searching] :is(.mw-board-links, summary, .mw-catalog__index-home, .mw-board-palette-link) { display: none; }
  .mw-catalog__index:popover-open a { white-space: normal; }
  .mw-catalog-page .mw-catalog__chapter h1, .mw-board-heading h2, .mw-catalog-page #palette > h2 {
    color: var(--ink); font-size: 25px; line-height: 1.36; font-weight: 600; letter-spacing: -.035em; margin: 0;
  }
  .mw-catalog-page .mw-catalog__chapter small { color: var(--muted); }

  .mw-board-heading { display: flex; align-items: center; gap: 6px; margin-bottom: 34px; }
  .mw-board-heading h2 { margin-inline-end: auto; }
  .mw-board-heading .mw-btn.mw-btn--ghost, .mw-board-samples [data-demo=more].mw-btn--ghost { border-color: transparent; box-shadow: none; padding-inline: 8px; }
  .mw-board-heading .mw-btn { color: var(--muted); }
  .mw-board-heading [aria-pressed=true] { background: var(--nav-active); color: var(--ink); }
  .mw-board-samples { display: grid; grid-template-columns: minmax(0,1.12fr) minmax(0,1fr); align-items: start; gap: 37px clamp(24px,5.4vw,84px); }
  .mw-board-part { min-width: 0; }
  .mw-board-part h3, .mw-board-strip, .mw-board-ramp h3, .mw-board-all-colors {
    margin: 0 0 13px; font-size: 13px; line-height: 20px; font-weight: 500; color: var(--muted); letter-spacing: 0;
  }
  .mw-board-strip, .mw-board-part h3 a { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); text-decoration: none; }
  .mw-board-strip:hover, .mw-board-part h3 a:hover { color: var(--ink); }
  :is(.mw-board-strip, .mw-board-part h3) svg { width: 13px; height: 13px; transform: rotate(-45deg); opacity: .65; }
  .mw-board-part output { display: none; margin-top: 12px; color: var(--muted); font: 12px/1.6 var(--font-mono,monospace); }
  [data-annotated] .mw-board-part output:not(:empty) { display: block; }
  .mw-board-part[data-part=buttons] .mw-btn { gap: 6px; border-radius: 10px; min-height: 34px; padding-inline: 13px; }
  .mw-board-part [data-demo=more] svg { order: 1; }
  .mw-board-part .mw-toggle-group { box-shadow: none; background: var(--nav-active); width: fit-content; max-width: 100%; }
  .mw-board-part .mw-toggle-group .mw-toggle { display: inline-flex; justify-content: center; align-items: center; gap: 6px; padding-inline: clamp(8px,1.35vw,18px); min-height: 29px; }
  .mw-board-part .mw-toggle svg { width: 15px; height: 15px; flex: none; }
  .mw-board-part .mw-composer__box { border-radius: 16px; }
  .mw-board-part .mw-composer__text { padding: 14px 16px 0; }
  .mw-board-part .mw-composer__input { min-height: 36px; font-size: 14px; }
  .mw-board-part .mw-composer__foot { padding: 6px 9px 9px; }
  .mw-board-part .mw-composer__start { justify-content: start; }
  .mw-board-part .mw-composer__start .mw-composer__controls { display: flex; position: static; margin: 0; padding: 0; background: none; box-shadow: none; animation: none; }
  .mw-board-part .mw-composer__more { display: none; }
  .mw-board-part .mw-composer__controls :is(select,button) { border: none; box-shadow: none; background-color: transparent; font-size: 13px; color: var(--muted); }
  .mw-board-part [data-composer-send].mw-btn { border-radius: 50%; }
  .mw-board-part [data-composer-send] svg { transform: rotate(-90deg); }
  .mw-board-part .mw-composer__box > .mw-tag { margin: 10px 12px 0; justify-self: start; }
  .mw-board-part[data-part=menu] { grid-row: span 2; }
  .mw-catalog-page #board-actions { position: static; display: grid; width: min(100%,242px); padding: 5px; background: var(--popover); border-radius: 14px; box-shadow: var(--shadow-raised); }
  .mw-board-part .mw-menu__item { min-height: 36px; gap: 10px; padding-inline: 10px; font-size: 14px; }
  .mw-board-part .mw-menu__shortcut { font-size: 12px; color: var(--muted); }
  .mw-board-part .mw-check-row { align-items: center; font-size: 14px; }
  .mw-board-part[data-part=choice] .mw-catalog__row { gap: 30px; min-height: 24px; }
  .mw-board-part[data-part=tasks] { grid-column: 1 / -1; }
  .mw-board-part[data-part=tasks] h3 { margin-bottom: 6px; }
  .mw-board-task { display: flex; gap: 9px; min-height: 45px; align-items: center; }
  .mw-board-task + .mw-board-task { border-top: 1px solid var(--board-rule); }
  .mw-board-task .mw-check-row { flex: 1; gap: 12px; min-width: 0; overflow-wrap: anywhere; }
  .mw-board-task .mw-check { border-radius: 50%; width: 17px; height: 17px; margin: 0; flex: none; }
  .mw-board-task :checked + span { color: var(--faint); text-decoration: line-through; }
  .mw-board-task small { font-size: 12px; color: var(--muted); }
  .mw-board-task button { min-height: 30px; display: inline-flex; align-items: center; justify-content: center; padding-inline: 6px; border: none; color: var(--muted); background: none; font: inherit; font-size: 12.5px; border-radius: 7px; cursor: pointer; }
  .mw-board-task button:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-board-task svg { width: 14px; height: 14px; }
  .mw-board-tasks:not(:empty) + .mw-board-empty { display: none; }
  .mw-board-empty { font-size: 14px; color: var(--muted); }
  .mw-board-dialog { padding: 24px; width: min(400px,calc(100vw - 32px)); border: 0; border-radius: 18px; color: var(--ink); background: var(--popover); box-shadow: var(--shadow); }
  .mw-board-dialog h3 { font-size: 17px; margin: 0 0 18px; }
  .mw-board-dialog p { overflow-wrap: anywhere; }
  .mw-board-dialog .mw-catalog__row:last-child { justify-content: flex-end; margin-top: 24px; }
  .mw-board-dialog [hidden] { display: none; }
  .mw-board-strip { display: flex; flex-wrap: wrap; width: fit-content; max-width: 100%; margin: 28px 0 0; gap: 12px 18px; }
  .mw-board-strip strong { display: inline-flex; align-items: center; gap: 6px; font-weight: 550; color: var(--ink); }
  .mw-board-strip span { display: grid; grid-template-columns: repeat(24, 16px); gap: 5px; }
  .mw-board-strip i { aspect-ratio: 1; border-radius: 50%; }
  @container (max-width: 708px) {
    .mw-board-strip span { grid-template-columns: repeat(8, 16px); }
  }
  .mw-catalog-page :is(.mw-board-part, .mw-board-strip, .mw-catalog-top, #palette) :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  @media (max-width: 960px) {
    body.mw-catalog-page { --board-gutter: 24px; }
    body.mw-catalog-page .mw-catalog { grid-template-columns: 138px minmax(0,1fr); column-gap: 26px; }
    .mw-board-samples { column-gap: 24px; }
    .mw-board-part .mw-toggle-group .mw-toggle { padding-inline: 8px; }
    .mw-board-part[data-part=buttons] .mw-btn { padding-inline: 9px; }
  }
  @media (max-width: 760px), (pointer: coarse) {
    body.mw-catalog-page { --board-gutter: 18px; }
    body.mw-catalog-page .mw-catalog { grid-template-columns: minmax(0,1fr); padding-block: 24px 64px; }
    .mw-catalog-top button[data-catalog-browse] { display: inline-flex; margin-left: -9px; }
    .mw-catalog-top .mw-catalog-top__tools { gap: 0; margin-right: -10px; }
    .mw-catalog-top .mw-catalog-top__tools [data-catalog-search] { margin: 0; }
    .mw-catalog-top [data-board-notes] span, .mw-catalog-top [data-catalog-search] :is(span,kbd), .mw-catalog-top [data-catalog-search]::after { display: none; }
    .mw-catalog-page .mw-catalog-top { min-height: 56px; }
    .mw-catalog-page .mw-catalog-top button, .mw-board-heading .mw-btn, .mw-catalog-page .mw-board-part :is(.mw-btn,.mw-check-row,.mw-toggle,.mw-menu__item,button),
    .mw-catalog-page .mw-catalog__index :is(a,summary), #palette .mw-toggle, .mw-board-dialog button { min-height: 44px; min-width: 44px; }
    .mw-board-part h3 a, .mw-board-strip { min-height: 44px; }
    .mw-board-part h3 { margin-bottom: 4px; }
    .mw-catalog-page #palette > h2 { line-height: 50px; font-size: 22px; }
  }
  @container (max-width: 526px) {
    .mw-board-samples { grid-template-columns: minmax(0,1fr); gap: 22px; }
    .mw-board-heading { margin-bottom: 16px; }
    .mw-board-heading h2 { font-size: 22px; }
    .mw-board-part[data-part=menu] { grid-row: auto; }
    .mw-board-part .mw-toggle-group { width: 100%; }
    .mw-board-part .mw-toggle { flex: 1; }
    #palette:has([value=CSS][aria-pressed=true]) .mw-board-ramp > div { grid-template-columns: repeat(auto-fit,minmax(98px,1fr)); }
  }
  @media (max-width: 359px) {
    .mw-catalog-page .mw-catalog-top { gap: 0; padding-inline: 10px; }
    .mw-board-heading .mw-btn [data-slot=button-label] { display: none; }
    .mw-board-heading h2 { font-size: 20px; }
    .mw-board-part .mw-toggle-group .mw-toggle { padding-inline: 5px; gap: 4px; }
    .mw-catalog-page #palette > h2 { font-size: 19px; }
  }
  @media (max-width: 495px) {
    .mw-catalog-top h1 b { display: none; }
    .mw-board-options .mw-toggle-group button { padding-inline: 8px; }
    .mw-board-options:popover-open { inset-inline-end: 10px; max-width: calc(100vw - 20px); }
    .mw-board-options .mw-toggle-group { flex-wrap: wrap; }
    .mw-catalog-top h1 { font-size: 16px; }
    .mw-catalog-top h1 a { align-items: center; min-height: 44px; }
  }

  /* Specimen layout rules moved out of production stylesheets (BLIND-27). */
  .mw-catalog .mw-motion-list.is-arriving > :nth-child(-n + 4) {
    animation: craft-rise var(--dur-arrive) var(--ease-quint) both;
    &:nth-child(2) { animation-delay: var(--dur-stagger); }
    &:nth-child(3) { animation-delay: calc(var(--dur-stagger) * 2); }
    &:nth-child(4) { animation-delay: calc(var(--dur-stagger) * 3); }
  }
  .mw-catalog .mw-craft-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .mw-catalog .mw-craft-lift, .mw-catalog .mw-craft-radius {
    display: grid; gap: 4px; align-content: end; width: 132px; height: 84px; padding: 12px 12px; background: var(--paper); border-radius: var(--r-card);
  }
  .mw-catalog .mw-craft-radius { width: 96px; height: 64px; box-shadow: var(--lift-1); }
  .mw-catalog :is(.mw-craft-lift, .mw-craft-radius) code { font-size: 11px; color: var(--ink-soft); }
  .mw-catalog :is(.mw-craft-lift, .mw-craft-radius) small { font-size: 11px; color: var(--muted); }
  .mw-catalog-bar-frame { display: block; width: min(100%, 1100px); height: 440px; border: 0; border-radius: 14px; background: var(--desk); box-shadow: inset 0 0 0 1px var(--hairline); }
  .mw-catalog .mw-craft-space { display: grid; grid-template-columns: 70px 1fr; grid-template-rows: 1fr 30px; column-gap: 0; width: min(100%, 440px); height: 200px; padding: 12px 12px 0; border-radius: 14px; background: var(--desk); box-shadow: inset 0 0 0 1px var(--hairline); overflow: hidden; }
  .mw-catalog .mw-craft-space__dir { grid-row: 1; margin: 16px 0 0; border-radius: 10px 0 0 10px; background: repeating-linear-gradient(180deg, color-mix(in srgb, var(--ink) 9%, transparent) 0 6px, transparent 6px 14px) 10px 12px / 44px 100% no-repeat, var(--surface-soft); }
  .mw-catalog .mw-craft-space__main { grid-row: 1; display: grid; grid-template-rows: 18px 1fr; }
  .mw-catalog .mw-craft-space__tabs { align-self: center; width: 64px; height: 10px; border-radius: 4px; background: var(--paper); box-shadow: var(--lift-1); }
  .mw-catalog .mw-craft-space__sheet { display: grid; align-content: start; gap: 8px; padding: 16px; border-radius: 0 10px 10px 0; background: var(--paper); box-shadow: var(--sheet-shadow); }
  .mw-catalog .mw-craft-space__sheet b { display: block; height: 6px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 10%, transparent); }
  .mw-catalog .mw-craft-space__sheet b:first-child { width: 40%; height: 9px; background: color-mix(in srgb, var(--ink) 20%, transparent); }
  .mw-catalog .mw-craft-space__sheet b:last-child { width: 70%; }
  .mw-catalog .mw-craft-space__bar { grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 0 4px; }
  .mw-catalog .mw-craft-space__bar i { width: 34px; height: 10px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 12%, transparent); }
  .mw-catalog .mw-craft-space__bar em { flex: 0 1 180px; height: 16px; border-radius: 6px; background: var(--paper); box-shadow: var(--lift-2); }
  .mw-catalog .mw-craft-motion td:first-child { white-space: nowrap; }
  .mw-catalog .mw-craft-stage { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 12px; width: min(100%, 460px); margin-top: 12px; padding: 12px 12px; border-radius: var(--r-row); background: var(--paper); box-shadow: var(--lift-1); }
  .mw-catalog .mw-craft-stage.is-rising { animation: craft-rise var(--dur-arrive) var(--ease-quint); }
  .mw-catalog .mw-craft-stage__title { font-size: 13px; color: var(--ink); }
  .mw-catalog .mw-craft-mono { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-soft); }
  .mw-catalog .mw-craft-strip { padding: 4px 8px; border-radius: 10px; background: var(--desk); }
  .mw-catalog .mw-craft-tab { display: inline-flex; align-items: center; gap: 8px; height: 26px; padding: 0 12px; border-radius: 7px; color: var(--muted); font-size: 12px; }
  .mw-catalog .mw-craft-tab svg { width: 14px; height: 14px; }
  .mw-catalog .mw-craft-tip { position: static; opacity: 1; transform: none; margin-left: 12px; }
  .mw-catalog .mw-icon-inventory { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(168px, 100%), 1fr)); gap: 4px 16px; margin: 0; padding: 0; list-style: none; width: min(880px, 100%); }
  .mw-catalog #icon-inventory .mw-catalog__specimens { grid-template-columns: minmax(0, 1fr); }
  .mw-catalog #icon-inventory .mw-catalog__specimens > * { margin-inline: 0; }
  .mw-catalog .mw-icon-inventory > li { display: flex; align-items: center; gap: 8px; min-height: 36px; color: var(--ink-soft); font-size: 13px; }
  .mw-catalog .mw-icon-inventory > li > svg { flex: none; width: 16px; height: 16px; }
  .mw-catalog .mw-icon-inventory > li > span:last-child, .mw-catalog .mw-icon-inventory > li strong + code { display: grid; }
  .mw-catalog .mw-icon-inventory strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); }
  .mw-catalog .mw-icon-inventory code, .mw-catalog .mw-icon-inventory small { font-size: 11px; color: var(--muted); }
  .mw-catalog .mw-icon-inventory--states > li { justify-content: space-between; }
  .mw-catalog .mw-icon-size { --s: 16px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--surface-soft); color: var(--ink-soft); }
  .mw-catalog .mw-icon-size svg { width: var(--s, 16px); height: var(--s, 16px); }
  .mw-catalog .mw-icon-inventory--sizes > li:last-child .mw-icon-size svg { stroke-width: 1.6; }
  .mw-catalog .mw-motion-grid { grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
  .mw-catalog .mw-motion-rows { display: grid; gap: 4px; }
  .mw-catalog .mw-motion-stack { display: grid; justify-items: start; gap: 12px; width: 100%; }
  .mw-catalog .mw-motion-row { min-height: 36px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: left; transition: background-color var(--dur-hover) var(--ease-quint); }
  .mw-catalog .mw-motion-row:hover { background: var(--nav-hover); }
  .mw-catalog .mw-motion-menu { position: relative; }
  .mw-catalog .mw-motion-menu > summary { list-style: none; }
  .mw-catalog .mw-motion-menu > .mw-menu { position: absolute; top: calc(100% + 4px); left: 0; z-index: 5; min-width: 160px; padding: 4px; background: var(--popover); }
  .mw-catalog .mw-motion-tabs { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--desk); }
  .mw-catalog .mw-motion-tabs .tab-item { min-height: 32px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font: inherit; font-size: 13px; }
  .mw-catalog .mw-motion-tabs .tab-item[aria-selected="true"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
  .mw-catalog .mw-motion-list { display: grid; gap: 4px; margin: 12px 0 0; padding: 0; list-style: none; }
  .mw-catalog .mw-motion-list > li { padding: 8px 12px; border-radius: 8px; background: var(--surface-soft); font-size: 13px; }
  .mw-catalog .mw-motion-row-detail > summary { cursor: pointer; font-size: 13px; }
  .mw-catalog .mw-motion-row-detail > p { margin: 8px 0 0; font-size: 13px; color: var(--muted); }
  .mw-catalog .mw-motion-pages > section { padding: 16px; border-radius: 12px; background: var(--surface-soft); font-size: 13px; }
  .mw-catalog .mw-motion-pages > section:not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint) both; }
  .mw-catalog #look-proof .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr)); align-items: start; }
  .mw-look-fade .mw-catalog__row { align-items: stretch; }
  .mw-catalog :is([data-primitive="item-choice"], [data-primitive="item-details"], [data-primitive="alert-actions"], [data-primitive="status-link"]) .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  .mw-catalog :is([data-primitive="item-choice"], [data-primitive="item-details"]) .mw-items { width: 100%; }
  .mw-catalog [data-primitive="list-detail"] .mw-catalog__specimens { grid-template-columns: minmax(0, 1fr); }
  .mw-catalog [data-primitive="list-detail"] .mw-catalog__row { display: block; }
  .mw-catalog [data-list-detail-narrow] { width: min(390px, 100%); padding: 12px; border-radius: var(--r-row, 10px); box-shadow: inset 0 0 0 1px var(--line); }
  .mw-catalog [data-primitive="status-link"] .mw-catalog__row { display: grid; gap: 10px; justify-items: start; }
`;

export function studioLinks(say: CatalogSay, href: CatalogHref): string {
  const group = (key: string) => `<span>${escapeHtml(say(key))}</span>`;
  const link = (key: string, url: string) => `<a href="${escapeHtml(url)}">${escapeHtml(say(key))}</a>`;
  return `<div class="mw-board-links">
    ${group("workbench.catalog-board.studio.basics")}
    ${link("workbench.catalog-board.studio.button-link", href("controls", "button"))}
    ${link("workbench.catalog-board.studio.input-link", href("controls", "field"))}
    ${link("workbench.catalog-board.studio.nav-link", href("controls", "tabs"))}
    ${link("workbench.catalog-board.studio.menu-link", href("feedback", "menu"))}
    ${link("workbench.catalog-board.studio.feedback-link", href("feedback", "feedback"))}
    ${group("workbench.catalog-board.studio.patterns")}
    ${link("workbench.catalog-board.studio.task-link", href("composition", "composition"))}
    <a href="${escapeHtml(href("patterns", "arrival"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-arrival"))}</a>
    ${link("workbench.catalog-board.studio.composer-link", href("controls", "composer"))}
    ${link("workbench.catalog-board.studio.review-link", href("patterns", "compare-adopt-bar"))}
    ${group("workbench.catalog-board.studio.styles")}
    ${link("workbench.catalog-board.studio.palette", href("language", "palette"))}
    ${link("workbench.catalog-board.studio.type-link", href("language", "typeface"))}
    <a href="${escapeHtml(href("composition", "composition-settings"))}">${escapeHtml(say("workbench.catalog-board.gallery.topic-composition-settings"))}</a>
  </div>`;
}

// The overview is an interactive composition of the same SDK controls as the chapters.
// Its edits, attachments and sends live only in this specimen.
export function studioOverview(say: CatalogSay, href: CatalogHref): string {
  const labels = {
    buttons: "workbench.catalog-board.studio.buttons",
    segment: "workbench.catalog-board.studio.segment",
    compose: "workbench.catalog-board.studio.compose",
    menu: "workbench.catalog-board.studio.menu",
    choice: "workbench.catalog-board.studio.choice",
    tasks: "workbench.catalog-board.studio.tasks",
    list: "workbench.catalog-board.studio.list",
    board: "workbench.catalog-board.studio.board",
    calendar: "workbench.catalog-board.studio.calendar",
    auto: "workbench.catalog-board.studio.auto",
    concise: "workbench.catalog-board.studio.concise",
    rename: "workbench.catalog-board.studio.rename",
    duplicate: "workbench.catalog-board.studio.duplicate",
    move: "workbench.catalog-board.studio.move",
    archive: "workbench.catalog-board.studio.archive",
    review: "workbench.catalog-board.studio.review",
    refund: "workbench.catalog-board.studio.refund",
    annotate: "workbench.catalog-board.studio.annotate",
    reset: "workbench.catalog-board.studio.reset",
  } as const;
  type LabelId = keyof typeof labels;
  const label = (id: LabelId) => escapeHtml(say(labels[id]));
  const sample = (key: LabelId, url: string, body: string, selector: string) => `<div class="mw-board-part" data-part="${key}">
    <h3><a href="${escapeHtml(url)}">${label(key)}${icon("arrow")}</a></h3>
    ${body}
    <output data-measure="${selector}"></output>
  </div>`;
  const buttons = renderButton({ label: say("workbench.catalog-board.studio.new"), variant: "primary", size: "md", icon: "plus", attrs: { "data-demo": "new" } })
    + renderButton({ label: say("workbench.catalog-board.studio.preview"), variant: "secondary", size: "md", icon: "eye", attrs: { "data-demo": "preview" } })
    + renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", size: "md", icon: "chevron-down", attrs: { "data-demo": "more", "aria-controls": "board-actions" } });
  const segment = renderToggleGroup({
    viewSwitch: true,
    label: say("workbench.catalog-board.studio.segment"),
    items: (["list", "board", "calendar"] as const).map(value => ({ value, current: value === "list", label: say(labels[value]) })),
  });
  const composer = renderComposer({
    kind: "ai", labels: composerLabelsIn(say, say("workbench.common.assistant"), say("common.conversation.input.next-boundary")),
    placeholder: say("workbench.catalog-composer.ask-the-assistant"), text: say("workbench.catalog-board.studio.draft"),
    controls: [{ kind: "select", id: "mode", label: say("workbench.catalog-board.studio.mode"), value: "auto", options: (["auto", "concise"] as const).map(value => ({ value, label: say(labels[value]) })) }],
  });
  const item = (key: LabelId, iconName: PluginIconName, shortcut: string) =>
    renderMenuItem({ label: say(labels[key]), iconName, shortcut, attrs: { "data-demo": key } });
  const menu = renderMenu({
    attrs: { id: "board-actions", "aria-label": say("workbench.catalog-board.studio.menu") },
    items: renderMenuGroup({ items: item("rename", "edit", "R") + item("duplicate", "copy", "⌘ D") + item("move", "folder", "›") })
      + renderMenuGroup({ items: item("archive", "archive", "E") }),
  });
  const choices = renderCheckbox({ name: "pin", checked: true, label: say("workbench.catalog-board.studio.pinned") }) + renderSwitch({ name: "reminder", checked: true, label: say("workbench.catalog-board.studio.remind") });
  const row = (key: LabelId, time: string) => `<div class="mw-board-task">
    ${renderCheckbox({ name: key, label: say(labels[key]) })}
    <button type="button" data-demo="date" data-day="${key === "refund" ? "tomorrow" : "today"}">${escapeHtml(time)}</button>
    <button type="button" data-demo="edit" aria-label="${label("rename")}">${icon("edit")}</button>
  </div>`;
  const todo = `<div class="mw-board-tasks">${row("review", "14:30")}${row("refund", say("workbench.catalog-board.studio.tomorrow"))}</div>
    <p class="mw-board-empty">${escapeHtml(say("workbench.catalog-board.studio.empty"))}</p>`;
  const action = (key: LabelId, name: PluginIconName, iconOnly = false) =>
    renderButton({ label: say(labels[key]), icon: name, iconOnly, variant: "ghost", attrs: { "data-demo": key, title: say(labels[key]), "aria-label": say(labels[key]), ...(iconOnly ? {} : { "aria-pressed": "false" }) } });
  return `<main class="mw-catalog__overview" data-catalog-overview>
    <div class="mw-board-heading"><h2>${escapeHtml(say("workbench.catalog-board.studio.title"))}</h2>${action("annotate", "tune")}${action("reset", "undo", true)}</div>
    <div class="mw-board-samples">
      ${sample("buttons", href("controls", "button"), `<div class="mw-catalog__row">${buttons}</div>`, ".mw-btn")}
      ${sample("segment", href("controls", "tabs"), segment, ".mw-toggle-group")}
      ${sample("compose", href("controls", "composer"), composer, ".mw-composer__box")}
      ${sample("menu", href("feedback", "menu"), menu, ".mw-menu")}
      ${sample("choice", href("controls", "groups"), `<div class="mw-catalog__row">${choices}</div>`, ".mw-check")}
      ${sample("tasks", href("lists", "rows"), todo, ".mw-board-task")}
    </div>
    <a class="mw-board-strip" href="${escapeHtml(href("language", "palette"))}">
      <strong>${escapeHtml(say("workbench.skin.garden-pottery"))} · ${escapeHtml(say("workbench.catalog-board.studio.palette"))}${icon("arrow")}</strong>
      <span aria-hidden="true">${CATEGORY_COLOR_IDS.map(id => `<i style="background:var(--garden-${id})"></i>`).join("")}</span>
    </a>
    <dialog class="mw-board-dialog" aria-labelledby="board-dialog-title">
      <form method="dialog"><h3 id="board-dialog-title"></h3>
        ${renderInput({ name: "task", placeholder: say("workbench.catalog-board.studio.task-title"), attrs: { "aria-label": say("workbench.catalog-board.studio.task-title") } })}
        <div data-task-preview></div>
        <div class="mw-catalog__row" data-projects>${[say("workbench.catalog-board.studio.project-a"), say("workbench.catalog-board.studio.project-b")].map(label => renderButton({ label, icon: "folder", variant: "secondary", attrs: { "data-demo": "project" } })).join("")}</div>
        <div class="mw-catalog__row">${renderButton({ label: say("common.control.cancel"), variant: "ghost", attrs: { "data-demo": "close" } })}${renderButton({ label: say("common.control.save"), type: "submit", size: "md" })}</div>
      </form>
    </dialog>
  </main>`;
}

const COLOR_LABELS = {
  surface: "workbench.catalog-board.studio.surface",
  soft: "workbench.catalog-board.studio.soft",
  line: "workbench.catalog-board.studio.line",
  muted: "workbench.catalog-board.studio.muted",
  ink: "workbench.catalog-board.studio.ink",
  selection: "workbench.catalog-board.studio.selection",
  accent: "workbench.catalog-board.studio.accent",
  progress: "workbench.catalog.language.state-in-progress",
  hold: "workbench.catalog.language.state-waiting-on-someone",
  done: "workbench.catalog-board.studio.done",
  attention: "workbench.catalog-board.studio.attention",
  blocked: "workbench.catalog-board.studio.blocked",
} as const;
const STUDIO_COLORS = [
  [["surface", "--page"], ["soft", "--popover"], ["line", "--line"], ["muted", "--muted"], ["ink", "--ink"]],
  [["selection", "--accent-soft"], ["accent", "--accent"], ["progress", "--tone-progress"], ["hold", "--tone-hold"], ["done", "--tone-done"], ["attention", "--tone-attention"], ["blocked", "--tone-blocked"]],
] as const;

/** Copying a color and trying one on a local control share the palette, but only the palette board writes to the clipboard. */
export function categorySwatches(say: CatalogSay, usage: "copy" | "preview"): string {
  return CATEGORY_COLOR_IDS.map(id => {
    const token = `--garden-${id}`;
    const label = escapeHtml(say(CATEGORY_LABEL_KEYS[id]));
    const attrs = usage === "copy" ? `data-color="${token}"` : `data-choice="${id}" title="${label}" aria-pressed="false"`;
    const button = `<button type="button" class="mw-color-dot" ${attrs} style="--category:var(${token})" aria-label="${label}"></button>`;
    return usage === "preview" ? button : `<div class="mw-swatch">${button}
      <strong>${label}</strong><code>${token}</code><code data-color-note></code>
    </div>`;
  }).join("");
}

export function paletteIntro(say: CatalogSay, statuses: string): string {
  const formats = renderToggleGroup({ label: say("workbench.catalog-board.studio.format"), items: ["HEX", "CSS"].map(value => ({ value, label: value, current: value === "HEX" })) });
  const rows = STUDIO_COLORS.map((colors, index) => `<div class="mw-board-ramp">
    <h3>${escapeHtml(say(index ? "workbench.catalog-board.studio.signal" : "workbench.catalog-board.studio.neutral"))}</h3>
    <div>${colors.map(([name, token]) => colorSample(token, say(COLOR_LABELS[name]))).join("")}</div>
  </div>`);
  return `<div class="mw-board-format"><h3>${escapeHtml(say("workbench.skin.garden-pottery"))}</h3>${formats}</div>
  <div class="mw-garden-grid">${categorySwatches(say, "copy")}</div>
  <div class="mw-ink-study" aria-live="polite">
    <div class="mw-color-paper">
      <div><span data-color-role></span><span data-color-reference></span></div>
      <button type="button" data-color-copy><span></span>${icon("copy")}</button>
    </div>
    <div class="mw-ink-example mw-category">
      <div><i></i><strong>${escapeHtml(say("workbench.catalog-board.gallery.memo"))}</strong><span>${escapeHtml(say("workbench.catalog.language.state-in-progress"))}</span><code></code></div>
      <div>${icon("check")}<s>${escapeHtml(say("workbench.catalog.language.finish-reading-page-prototype"))}</s><span>${escapeHtml(say("workbench.catalog.language.state-done"))}</span><code></code></div>
    </div>
  </div>
  <div class="mw-catalog__row mw-board-statuses">${statuses}</div>
  <div class="mw-board-format"><h3>${escapeHtml(say("workbench.catalog-board.gallery.featured"))}</h3></div>
  <div class="mw-board-ramps">${rows.join("")}</div>
  <div class="mw-board-families">${[say("workbench.catalog-board.gallery.by-role"), say("workbench.catalog-board.gallery.tones"), say("workbench.catalog-board.gallery.marks")].map((name, i) => `<button type="button" data-family="${i}" aria-pressed="${!i}">${escapeHtml(name)}</button>`).join("")}</div>`;
}

export function colorSample(token: string, name: string, role?: string, fill?: string): string {
  const chip = (color: string) => `<button type="button" data-color="${color}" aria-label="${escapeHtml(name)}" style="background:var(${color})">${icon("copy")}</button>`;
  return `<div class="mw-swatch">
    <div class="mw-board-paint">${chip(token)}${fill ? chip(fill) : ""}</div>
    <strong>${escapeHtml(name)}</strong>
    <code>${token}</code><code data-color-note></code>${role ? `<small>${escapeHtml(role)}</small>` : ""}
  </div>`;
}

import { CONTAINED_FOCUS } from "./controls.js";
import { layoutShellStyles } from "./primitives-plugin.js";
export { presentationOwnerHue } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Dev-only component board (`.mw-catalog*`, specimen compositions, typography/swatch/icon showcases) styles.
 * Kept out of `PRIMITIVE_STYLES` and `PRIMITIVE_PLUGIN_STYLES` so production workbench and plugin bundles
 * never ship design-board layout or specimen CSS; consumed exclusively by `@molis-ai/molis-work-design-board`.
 */
export const CATALOG_PRIMITIVE_STYLES = `
${layoutShellStyles(".mw-catalog")}
  .mw-catalog-shell {
    display: grid; grid-template-columns: 48px 240px minmax(0, 1fr);
    height: 440px; width: 100%; overflow: hidden;
    background: var(--page); border: 0; box-shadow: var(--surface-shadow);
    border-radius: 14px;
  }
  .mw-catalog-shell > [data-primitive] { display: contents; }
  .mw-catalog .mw-card { width: min(280px, 100%); }
  .mw-catalog .mw-table-wrap { position: relative; width: min(520px, 100%); }
  .mw-catalog-scroll {
    max-height: 140px; width: 240px; padding: 12px 12px;
    border: 1px solid var(--hairline, var(--line));
    border-radius: var(--radius-surface, 12px);
    background: var(--paper); color: var(--ink-soft); font-size: 13px; line-height: 1.6;
  }
  .mw-catalog-scroll p { margin: 0 0 12px; }
  .mw-catalog-scroll p:last-child { margin-bottom: 0; }

  .mw-catalog {
    display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 48px 48px; padding: 32px 48px 96px;
    scroll-behavior: smooth;
  }
  .mw-catalog > .mw-catalog__section { grid-column: 2; min-width: 0; max-width: 1040px; scroll-margin-top: 24px; }
  .mw-catalog__index {
    grid-column: 1; position: sticky; top: 0; align-self: start;
    display: grid; gap: 1px; padding-top: 4px;
  }
  .mw-catalog__index a {
    display: flex; align-items: center; min-height: 28px; padding: 0 12px; border-radius: var(--radius-item, 8px);
    color: var(--muted); font-size: 12px; text-decoration: none;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    transition: background-color 130ms var(--ease-quint), color 130ms var(--ease-quint);
  }
  .mw-catalog__index a:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-catalog__index a[aria-current="true"] { color: var(--ink); background: var(--nav-active); }
  .mw-catalog__index a:focus-visible { ${CONTAINED_FOCUS}; }
  @media (prefers-reduced-motion: reduce) {
    .mw-catalog { scroll-behavior: auto; }
    .mw-catalog__index a { transition: none; }
  }
  html[data-craft-still] .mw-catalog { scroll-behavior: auto; }
  .mw-catalog__section > h2 {
    margin: 0 0 16px; font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.015em;
    color: var(--ink);
  }
  .mw-catalog__section > .mw-catalog__hint { margin: 0 0 16px; }
  .mw-catalog__row, .mw-catalog__sizes { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .mw-catalog__specimens {
    display: grid; gap: 24px;
  }
  .mw-catalog__specimen { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-width: 0; margin: 0; }
  .mw-catalog__toasts { display: grid; justify-items: start; gap: 8px; }
  .mw-catalog__toasts > .mw-toast { max-width: 100%; }
  .mw-catalog__specimen figcaption,
  .mw-catalog__specimen > span {
    margin: 0; color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); letter-spacing: .01em;
  }
  .mw-catalog [data-primitive="menu"] .mw-menu,
  .mw-catalog [data-primitive="context-menu"] .mw-menu {
    position: static; display: grid;
  }
  .mw-catalog dialog.mw-command {
    position: static; display: grid; width: min(420px, 100%);
    max-height: none; margin: 0; opacity: 1; transform: none;
  }
  /* Only a preview specimen (no popover attribute) lies flat on the board; a real popover drawn there opens and closes as in the product.
     :where keeps the weight it always had, so a preview's own [hidden] still hides it. */
  .mw-catalog .mw-popover:not(:where([popover])) { position: static; display: grid; inset: auto; }
  .mw-catalog__section[data-primitive="field"] .mw-catalog__row,
  .mw-catalog__section[data-primitive="form"] .mw-catalog__row {
    display: grid; gap: 16px; max-width: 520px;
  }
  .mw-catalog-form { height: auto; border: 0; border-radius: 16px; overflow: hidden; background: var(--paper); box-shadow: var(--shadow-raised); }
  .mw-catalog-form .mw-form__body { max-height: 220px; }
  .mw-catalog__hint { width: 100%; margin: 0; color: var(--muted); font-size: 13px; }
  /* Catalog compositions: the primitives put together the way product pages put them together. */
  .mw-compose { width: min(100%, 780px); }
  .mw-compose--split { display: grid; grid-template-columns: 250px minmax(0, 1fr); height: 300px; overflow: hidden; border-radius: 14px; background: var(--paper); box-shadow: var(--surface-shadow); }
  .mw-compose--split .mw-compose__list { min-height: 0; overflow: auto; padding: 12px 8px; background: var(--page); }
  .mw-compose--split .mw-compose__detail { min-width: 0; min-height: 0; }
  .mw-compose--split .mw-frame { height: 100%; background: transparent; }
  .mw-compose--split .mw-frame.is-rising { animation: craft-rise var(--dur-arrive) var(--ease-quint); }
  .mw-compose--toolbar { padding: 12px 16px; border-radius: 14px; background: var(--paper); box-shadow: var(--surface-shadow); }
  .mw-compose--toolbar .mw-toolbar { flex-wrap: wrap; }
  .mw-compose__search { flex: 1 1 200px; max-width: 280px; }
  .mw-compose__spacer { flex: 1; }
  .mw-compose--long { width: min(100%, 540px); }
  .mw-compose__scroll { height: 260px; overflow: auto; padding: 16px 24px; border-radius: 14px; background: var(--paper); box-shadow: var(--surface-shadow); color: var(--ink-soft); font-size: 13px; line-height: 1.75; }
  .mw-compose__scroll h3 { margin: 0 0 8px; color: var(--ink); font-size: 15px; }
  .mw-compose__scroll p { margin: 0 0 12px; }
  .mw-compose__code { overflow-x: auto; margin: 0 0 12px; padding: 12px 12px; border-radius: 8px; background: var(--rail); color: var(--ink); font-size: 12px; white-space: pre; }
  .mw-compose__nested { max-height: 110px; overflow: auto; overscroll-behavior: contain; margin: 0 0 12px; padding: 8px 12px; border-radius: 10px; background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); }
  .mw-compose__nested p { margin: 4px 0; }
  .mw-compose--narrow { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .mw-compose__density { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 12px; font-weight: var(--weight-control, 500); }
  .mw-compose__resizable { container-type: inline-size; resize: horizontal; overflow: auto; width: 560px; min-width: 260px; max-width: 100%; padding: 12px; border-radius: 14px; background: var(--paper); box-shadow: var(--surface-shadow); }
  .mw-compose__resizable .mw-toolbar { margin-bottom: 8px; flex-wrap: nowrap; }
  @container (max-width: 420px) {
    .mw-compose__resizable .mw-toolbar .mw-btn:not(.mw-btn--primary) { width: var(--control-h, 32px); padding: 0; }
    .mw-compose__resizable .mw-toolbar .mw-btn:not(.mw-btn--primary) > [data-slot="button-label"] { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
  }
  .mw-type-sample__display { color: var(--ink); font-size: 30px; font-weight: var(--weight-title, 600); letter-spacing: -.035em; line-height: 1.3; }
  .mw-type-sample__title { color: var(--ink); font-size: 20px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; }
  .mw-type-sample__item { color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
  .mw-type-sample__body { color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
  .mw-type-sample__caption { color: var(--muted); font-size: 12px; }
  .mw-type-sample__mono code { padding: 4px 8px; border-radius: 6px; background: var(--rail); font-size: 12px; }
  .mw-swatch-row { display: flex; flex-wrap: wrap; gap: 12px 16px; }
  .mw-swatch {
    display: grid; grid-template-columns: 36px minmax(0, 1fr); grid-template-rows: auto auto;
    column-gap: 8px; align-items: center; min-width: 108px;
  }
  .mw-swatch__chip {
    grid-row: 1 / span 2; width: 36px; height: 36px; border-radius: 8px;
    box-shadow: inset 0 0 0 1px var(--hairline, var(--line));
  }
  .mw-swatch__fill {
    display: none;
  }
  .mw-swatch:has(.mw-swatch__fill) {
    grid-template-columns: 36px 10px minmax(0, 1fr);
  }
  .mw-swatch:has(.mw-swatch__fill) .mw-swatch__fill {
    display: block; grid-column: 2; grid-row: 1 / span 2; width: 8px; height: 36px;
    border-radius: 4px;
  }
  .mw-swatch > .mw-swatch__fill ~ span,
  .mw-swatch > .mw-swatch__fill ~ small { grid-column: 3; }
  .mw-swatch span {
    grid-column: 2; color: var(--ink); font-size: 12px; font-weight: var(--weight-control, 500); line-height: 16px;
  }
  .mw-swatch small {
    grid-column: 2; color: var(--muted); font-size: 11px; font-weight: 400; line-height: 14px;
  }
  .mw-icon-lib { display: grid; gap: 32px; }
  .mw-icon-lib__group h3 {
    margin: 0 0 8px; color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); letter-spacing: .01em;
  }
  .mw-icon-lib ul {
    display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 4px; margin: 0; padding: 0; list-style: none;
  }
  .mw-icon-lib li {
    display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 8px;
    border-radius: 8px; color: var(--ink-soft);
  }
  .mw-icon-lib li:hover { background: var(--nav-hover); color: var(--ink); }
  .mw-icon-lib svg { width: 16px; height: 16px; flex: none; color: var(--ink); }
  .mw-icon-lib span { font-size: 12px; font-weight: 400; }
  .mw-type-sample {
    display: grid; gap: 12px; width: min(560px, 100%);
    padding: 24px 24px; border-radius: 14px;
    background: var(--surface-soft); box-shadow: none;
  }
  .mw-type-sample p { margin: 0; }
  .mw-type-sample__latin {
    color: var(--ink); font-size: 20px; letter-spacing: -.02em; line-height: 1.3;
  }
  .mw-type-sample__zh {
    color: var(--ink-soft); font-size: 17px; letter-spacing: -.01em; line-height: 1.4;
  }
  .mw-type-sample__mix {
    color: var(--muted); font-size: 13px; line-height: 1.5;
  }
  html:has(> body.mw-catalog-page),
  body.mw-catalog-page.settings-page {
    height: 100dvh; max-height: 100dvh; overflow: hidden;
  }
  body.mw-catalog-page {
    margin: 0; background: var(--page); color: var(--ink);
    display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0;
  }
  body.mw-catalog-page .mw-catalog {
    min-height: 0; overflow: auto; overscroll-behavior: contain;
    margin: 0 12px 12px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow));
  }
  .mw-catalog-top {
    display: flex; justify-content: space-between; align-items: center; gap: 16px;
    padding: 16px 32px; border-bottom: 0; background: var(--page);
  }
  .mw-catalog-top h1 { margin: 0; font-size: 17px; font-weight: var(--weight-title, 600); }

  .mw-catalog-dir-stage {
    width: 240px; min-height: 280px; overflow: hidden;
    background: var(--surface-soft); border: 0; box-shadow: var(--surface-shadow);
    border-radius: var(--radius-surface, 14px);
  }
  .mw-catalog-dir-stage.is-yield { width: 213px; }
  .mw-catalog-dir {
    min-height: 280px; padding: 8px;
    border: 0; background: transparent;
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-catalog { grid-template-columns: minmax(0, 1fr); padding: 24px 16px 80px; gap: 48px; }
    .mw-catalog > .mw-catalog__section { grid-column: 1; }
    .mw-catalog__index { display: none; }
    .mw-catalog-top { padding: 12px 16px; }
    .mw-catalog-shell { grid-template-columns: 1fr; height: auto; min-height: 0; }
    .mw-catalog .mw-sidebar--rail {
      flex-direction: row; width: auto; height: 48px; padding: 0 8px;
    }
    .mw-catalog .mw-sidebar--rail .mw-sidebar__body { flex-direction: row; }
    .mw-catalog .mw-sidebar--directory {
      width: auto; height: 220px;
    }
    .mw-catalog .mw-frame { min-height: 220px; }
    .mw-catalog-dir-stage, .mw-catalog-dir { width: min(100%, 240px); max-width: 100%; }
  }
  /* The board's list-and-detail composition (catalog only): too narrow for a list beside its detail, the list goes above it
     instead of squeezing the detail to a sliver (VUX-30). */
  @media (max-width: 600px) {
    .mw-compose--split { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: 440px; }
    .mw-compose--split .mw-compose__list { max-height: 160px; }
  }
`;

// The rules of the look card and the specimen card (`look-parts.ts`): Settings › Interface and language serves them (`page-assets.ts`), and the component
// board adds its own look samples over them. Every colour, corner, shadow, duration and curve is a token of the page the part is on, or, inside a `[data-look]`
// element, of the look it draws.
export const APPEARANCE_PARTS_STYLES = `
  /* 1 · Look card. What a look is has to be seen before it is chosen: its colours, its corners and its recommended type, drawn by the look itself. The whole
     card is one button (aria-pressed); the state is said in words by a badge, and the more-actions button is the card's other, separate control. */
  .mw-look-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 196px), 1fr)); gap: 12px; width: 100%; min-width: 0; }
  .mw-look-grid--narrow { max-width: 196px; }
  /* Room under the card for its open menu, so it never lies over what comes next. At desktop size the menu ends about where the card does; the touch
     size below makes its three items 44px tall, and only there does it need the room. */
  .mw-look-grid--room { padding-bottom: 0; }
  .mw-look-card { position: relative; display: grid; min-width: 0; }
  .mw-look-card__pick {
    --pick-r: var(--r-card);
    display: grid; align-content: start; gap: 10px; width: 100%; min-width: 0; padding: 6px 6px 12px; text-align: start; cursor: pointer;
    border: 1px solid var(--line); border-radius: var(--pick-r); background: var(--paper); color: var(--ink); font: inherit;
    box-shadow: var(--lift-1);
    transition: border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint);
  }
  .mw-look-card__pick:hover { border-color: var(--line-strong); box-shadow: var(--lift-2); }
  .mw-look-card__pick:active { transform: scale(.985); }
  .mw-look-card__pick:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .mw-look-card__pick[aria-pressed="true"] { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent), var(--lift-1); }
  /* The picture is the look's own: ground, sheet, text in its type, a button and three of its tones. It takes the card's corner less the card's padding. */
  .mw-look-card__view { position: relative; display: block; height: 84px; overflow: hidden; border-radius: calc(var(--pick-r) - 6px); background: var(--desk); color: var(--ink); font-family: var(--font); box-shadow: inset 0 0 0 1px var(--line); }
  .mw-look-card__sheet { position: absolute; inset: 10px 24px -12px 10px; display: grid; align-content: start; gap: 6px; padding: 10px 12px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-1); }
  .mw-look-card__sample { overflow: hidden; font-size: 15px; line-height: 22px; font-weight: var(--weight-title); letter-spacing: var(--tracking-title); white-space: nowrap; }
  .mw-look-card__line { display: block; width: 72%; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--ink) 18%, transparent); }
  .mw-look-card__line + .mw-look-card__line { width: 46%; }
  .mw-look-card__marks { display: flex; align-items: center; gap: 6px; }
  .mw-look-card__button { width: 30px; height: 12px; margin-inline-end: 4px; border-radius: var(--r-control); background: var(--action); }
  .mw-look-card__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
  .mw-look-card__dot:nth-child(3) { background: var(--green); }
  .mw-look-card__dot:nth-child(4) { background: var(--amber); }
  .mw-look-card__text { display: grid; gap: 2px; min-width: 0; padding-inline: 6px; }
  .mw-look-card__name { min-width: 0; font-size: 13px; line-height: 20px; font-weight: var(--weight-control); overflow-wrap: anywhere; }
  .mw-look-card__meta { min-width: 0; color: var(--muted); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
  .mw-look-card__badges { display: flex; flex-wrap: wrap; gap: 4px; min-height: 20px; padding-inline: 6px; }
  .mw-look-card__current:not([hidden]) { display: contents; }
  /* The wrapper only holds the button and its menu together for the board's menu script; both are placed against the card, so the menu is as wide as the card. */
  .mw-look-card__more { display: contents; }
  .mw-look-card__more > .mw-btn { position: absolute; top: 12px; right: 12px; z-index: 1; background: color-mix(in srgb, var(--paper) 88%, transparent); }
  .mw-look-card__more .mw-compose__menu { top: 44px; right: 8px; left: 8px; }
  .mw-look-card__more .mw-menu { width: 100%; min-width: 0; }

  /* 2 · Specimen card. The card is the page's; its canvas is drawn in the look in use (its tokens are the look's, in a theme the canvas can keep whatever
     the page does), over everything a look has to carry. A click on a card puts a look to use at once, so the card offers nothing; its foot says how it
     works. The canvas is a picture: inert, with one name for it. */
  .mw-look-proof.mw-card { --proof-r: var(--r-sheet); width: min(380px, 100%); }
  .mw-look-proof .mw-card__header { align-items: center; }
  .mw-look-proof .mw-card__header > div { min-width: 0; }
  .mw-look-proof .mw-card__description { overflow-wrap: anywhere; }
  .mw-look-proof__canvas { display: grid; gap: 12px; min-width: 0; padding: 16px; border-radius: var(--proof-r, var(--r-sheet)); background: var(--desk); color: var(--ink); font: 13px/1.5 var(--font); letter-spacing: var(--tracking-body); transition: background-color var(--dur-move) var(--ease-quint); }
  .mw-look-proof__sheet { display: grid; gap: 10px; min-width: 0; padding: 14px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-1); }
  .mw-look-proof__sheet h4 { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0; font-size: 15px; line-height: 22px; font-weight: var(--weight-title); letter-spacing: var(--tracking-title); }
  .mw-look-proof__rows { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
  /* A row is 32px tall with its one line in the middle; when the words wrap, the mark stays on the first line. */
  .mw-look-proof__rows li { display: flex; align-items: flex-start; gap: 8px; padding: calc((32px - 1lh) / 2) 6px; border-radius: var(--r-row); font-size: 13px; }
  .mw-look-proof__rows .mw-state-ring { flex: none; margin-top: calc((1lh - 1em - 2px) / 2); }
  .mw-look-proof__rows li:first-child { background: var(--nav-active); }
  .mw-look-proof__rows li > span:nth-child(2) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .mw-look-proof__rows li > span:last-child { margin-inline-start: auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-look-proof__buttons { display: flex; flex-wrap: wrap; gap: 8px; }
  .mw-look-proof__read { margin: 0; color: var(--ink-soft); font-family: var(--type-reading-font, var(--font)); font-size: var(--type-reading-size, 15px); line-height: var(--type-reading-line-height, 1.65); text-wrap: pretty; }
  .mw-look-proof__code { margin: 0; padding: 8px 10px; border-radius: var(--r-control); background: var(--rail); color: var(--ink); font: 12px/1.6 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-look-proof .mw-card__footer { display: grid; justify-items: stretch; gap: 12px; }
  .mw-look-proof__status { margin: 0; min-width: 0; color: var(--muted); font-size: 12px; line-height: 18px; text-wrap: pretty; overflow-wrap: anywhere; }
  .mw-look-sides { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
  .mw-look-sides > figure { display: grid; gap: 6px; flex: 1 1 260px; min-width: 0; max-width: 340px; margin: 0; }
  .mw-look-sides figcaption { color: var(--muted); font-size: 12px; }
  .mw-look-narrow { width: min(280px, 100%); }
  .mw-look-narrow .mw-look-proof.mw-card { width: 100%; }

  /* 3 · The fade specimen. */
  .mw-look-fade { display: grid; gap: 12px; justify-items: start; min-width: 0; max-width: 520px; }
  .mw-look-fade__now { margin: 0; color: var(--ink); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
  .mw-look-fade__clock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-look-fade__clock code { padding: 1px 6px; border-radius: var(--r-tag); background: var(--control-fill); color: var(--ink-soft); font: 11px/18px var(--font-mono); }

  @media (prefers-reduced-motion: reduce) {
    .mw-look-card__pick, .mw-look-proof__canvas { transition: none; }
    .mw-look-card__pick:active { transform: none; }
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-look-card__more > .mw-btn { top: 8px; right: 8px; width: 44px; min-width: 44px; min-height: 44px; }
    .mw-look-card__more .mw-compose__menu { top: 56px; }
    .mw-look-grid--room { padding-bottom: calc(3 * 44px); }
  }
`;

export const PRESENTATION_FORM_STYLES = `
  .mw-presentation { min-inline-size: 0; color: var(--ink); }
  .mw-presentation__owner {
    display: inline-grid; place-items: center; flex: none; inline-size: 2em; block-size: 2em;
    border-radius: var(--sk-r-slot, var(--r-control)); background: var(--presentation-soft); color: var(--presentation-hue);
  }
  .mw-presentation__owner svg { inline-size: 1em; block-size: 1em; }
  .mw-presentation__tag { max-inline-size: 100%; gap: .5em; padding-inline: .25em .6em; }
  .mw-presentation__tag .mw-presentation__owner { inline-size: 1.5em; block-size: 1.5em; border-radius: var(--sk-r-slot, var(--r-tag)); }
  .mw-presentation__tag > strong { overflow: hidden; text-overflow: ellipsis; font-weight: var(--weight-control); }
  .mw-presentation__tag .mw-status { flex: none; }
  .mw-presentation__tag .mw-status > .mw-state-ring + span {
    position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%);
  }
  .mw-presentation--row { container-type: inline-size; }
  .mw-presentation--row .mw-item {
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "owner title end" ". fields end";
    align-items: start; gap: .25em .7em; border: 1px solid var(--line);
  }
  .mw-presentation--row .mw-item > :first-child { grid-area: owner; }
  .mw-presentation--row .mw-presentation__row-title { grid-area: title; }
  .mw-presentation--row .mw-item__end { grid-area: end; align-self: center; min-inline-size: 0; }
  .mw-presentation--row .mw-presentation__fields { grid-area: fields; }
  .mw-presentation__row-title:focus-visible, .mw-presentation__more summary:focus-visible { outline: var(--focus-stroke); }
  .mw-presentation__row-title > strong, .mw-presentation .mw-preview-card > strong {
    font-family: var(--type-title-font, inherit); font-size: var(--type-title-size, inherit);
    line-height: var(--type-title-line-height, inherit); letter-spacing: var(--tracking-title, inherit);
  }
  .mw-presentation__fields {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: .25em 1em; min-inline-size: 0; color: var(--muted);
    font-size: var(--type-note-size, inherit); line-height: var(--type-note-line-height, inherit);
  }
  .mw-presentation__field { min-inline-size: 0; overflow-wrap: anywhere; }
  .mw-presentation__field > small { margin-inline-end: .4em; }
  .mw-presentation__field ul { margin-block: 0; padding-inline-start: 1em; }
  .mw-presentation__field[data-presentation-role=progress] { flex: 1 1 100%; }
  .mw-presentation__field[data-presentation-role=excerpt] { flex: 1 1 100%; white-space: pre-wrap; }
  .mw-presentation--row .mw-presentation__field :is(time, span, small) { font-size: inherit; white-space: normal; }
  .mw-presentation:is(.mw-presentation--card, .mw-presentation--peek) {
    display: grid; gap: .6em; border: 1px solid var(--line); border-radius: var(--sk-r-card, var(--r-card)); background: var(--paper);
  }
  .mw-presentation__band {
    display: flex; align-items: center; flex-wrap: wrap; gap: .6em; min-inline-size: 0; overflow-wrap: anywhere; padding: .6em .8em;
    border-start-start-radius: inherit; border-start-end-radius: inherit;
  }
  .mw-presentation--card .mw-presentation__band { background: var(--presentation-soft); }
  .mw-presentation--peek .mw-presentation__band { border-block-end: 1px solid var(--line); }
  .mw-presentation__band .mw-presentation__field { color: var(--muted); }
  .mw-presentation__band .mw-status { margin-inline-start: auto; }
  .mw-presentation :is(.mw-preview-card, .mw-presentation__notice, .mw-presentation__stale, .mw-presentation__unavailable) { overflow-wrap: anywhere; }
  .mw-presentation .mw-preview-card { inline-size: auto; min-inline-size: 0; max-inline-size: none; padding: 0; border: 0; box-shadow: none; background: none; }
  .mw-presentation:is(.mw-presentation--card, .mw-presentation--peek) > :not(.mw-presentation__band) { margin-inline: .8em; }
  .mw-presentation:is(.mw-presentation--card, .mw-presentation--peek) > :last-child { margin-block-end: .8em; }
  .mw-presentation__fields:empty, .mw-presentation .mw-preview-card p:empty { display: none; }
  .mw-presentation__stale { display: block; color: var(--muted); margin-block: .35em; }
  .mw-presentation__unavailable { display: flex; align-items: center; flex-wrap: wrap; gap: .6em; padding-block: .45em; }
  .mw-presentation__controls { display: flex; flex-wrap: wrap; align-items: start; gap: .45em; }
  .mw-presentation__control { display: grid; justify-items: start; min-inline-size: 0; }
  .mw-presentation__control [data-slot=button-label] { white-space: normal; overflow-wrap: anywhere; }
  .mw-presentation .mw-presentation__consequence { color: var(--muted); white-space: normal; overflow: visible; }
  .mw-presentation__more { position: relative; }
  .mw-presentation__more summary { display: grid; place-items: center; list-style: none; }
  .mw-presentation__more > .mw-menu {
    position: absolute; z-index: 2; inset-inline-end: 0; inset-block-start: 100%; inline-size: max-content; max-inline-size: min(16em, 75vw);
  }
  .mw-presentation__more .mw-menu__desc { white-space: pre-line; }
  .mw-presentation__notice { display: grid; gap: .4em; padding: .55em 0; border-block-start: 1px solid var(--line); }
  .mw-presentation__notice p { margin: 0; color: var(--muted); }
  @container (max-width: 30rem) {
    .mw-presentation--row .mw-item { grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "owner title" ". fields" ". end"; }
    .mw-presentation--row .mw-item__end { flex-wrap: wrap; }
  }
  /* Shared list column names and narrow directory presentation (44-6 / design-language-44): any plugin list can share them. */
  .mw-list-columns {
    display: grid; grid-template-columns: var(--mw-list-columns, minmax(12rem, 1fr) auto); column-gap: 12px; align-items: center;
    height: 28px; margin-block-end: 2px; padding: 0 8px; border-block-end: 1px solid var(--line);
    color: var(--muted); font-size: 11px; white-space: nowrap; user-select: none;
  }
  .mw-list-columns > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 760px) { .mw-list-columns { display: none; } }
  .mw-presentation--narrow-dir .mw-presentation__tag { inline-size: 100%; gap: 8px; padding-inline: 0; background: none; box-shadow: none; font-size: 13px; }
  .mw-presentation--narrow-dir .mw-presentation__owner { display: none; }
  .mw-presentation--narrow-dir .mw-presentation__tag > strong { flex: 1 1 auto; min-inline-size: 0; }
  .mw-presentation--narrow-dir .mw-status { display: inline-flex; padding: 0; background: none; box-shadow: none; }
`;

/**
 * How parts are put together into a page (DESIGN「Composition」): one sheet with no boxes in it, one lead, rows on shared
 * rails, few words. Flat throughout: no gradient, no glow, no coloured shadow; structure comes from type, room and tone.
 * `.mw-rails` restyles the item row (`.mw-item`) it holds, so a row is the same part everywhere.
 */
export const COMPOSITION_STYLES = `
  .mw-page-head {
    display: flex; align-items: center; gap: 12px; min-inline-size: 0;
    h1 { flex: 1 1 auto; min-inline-size: 0; margin: 0; overflow: hidden; color: var(--ink); font-size: 30px; line-height: 40px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; text-overflow: ellipsis; white-space: nowrap; }
    h1 small { margin-inline-start: 10px; color: var(--muted); font-size: 13px; font-weight: var(--weight-body, 400); letter-spacing: 0; }
  }
  .mw-page-head__actions { display: flex; flex: none; align-items: center; gap: 4px; }
  .mw-page-head__actions > .mw-btn--primary { margin-inline-start: 4px; }

  .mw-agent-dot { display: inline-block; flex: none; inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--accent); }
  .mw-agent-dot[data-working="true"] { animation: mw-agent-working 1.6s ease-in-out infinite; }
  @keyframes mw-agent-working { 50% { opacity: .3; } }

  .mw-rails { --mw-rails-lead: 28px; container: mw-rails / inline-size; display: grid; grid-template-columns: minmax(0, 1fr); gap: 36px; min-inline-size: 0; }
  .mw-rails__group { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; min-inline-size: 0; }
  .mw-rails__group > ul { display: grid; grid-template-columns: minmax(0, 1fr); margin: 0 -12px; padding: 0; list-style: none; }
  .mw-rails__label { display: flex; align-items: center; gap: 6px; block-size: 28px; margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; font-weight: var(--weight-control, 500); }
  .mw-rails__label small { font-size: 12px; font-weight: var(--weight-body, 400); }
  .mw-rails__group[data-tone="waiting"] .mw-rails__label { color: var(--amber); }
  /* The text axis: a row's ring hangs to the left of it, so labels, names and the page's head start on one line. */
  .mw-rails .mw-item { position: relative; gap: 0; min-height: 44px; margin-inline-start: calc(var(--mw-rails-lead) * -1); padding: 0 12px; border-radius: var(--r-control, 8px); cursor: default; }
  .mw-rails .mw-item > .mw-state-ring { flex: none; inline-size: 15px; block-size: 15px; margin-inline-end: calc(var(--mw-rails-lead) - 15px); }
  .mw-rails .mw-item + .mw-item::before { content: ""; position: absolute; inset: 0 12px auto calc(12px + var(--mw-rails-lead)); border-block-start: 1px solid var(--hairline, var(--line)); }
  .mw-rails .mw-item:is(:hover, :focus-within, [aria-current="true"])::before, .mw-rails .mw-item:is(:hover, :focus-within, [aria-current="true"]) + .mw-item::before { opacity: 0; }
  .mw-rails .mw-item[aria-current="true"] { background: var(--nav-active); }
  .mw-rails .mw-item[data-state="done"] strong { color: var(--muted); font-weight: var(--weight-body, 400); }
  .mw-rails .mw-item__end { gap: 16px; margin-inline-start: 16px; }
  .mw-rails__fact { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); white-space: nowrap; }
  .mw-rails__fact[data-agent="working"] { color: var(--accent); }
  .mw-rails__meter { inline-size: 72px; block-size: 2px; margin-inline-start: 2px; border-radius: 1px; background: var(--hairline, var(--line)); }
  .mw-rails__meter i { display: block; inline-size: var(--at, 0%); block-size: 100%; border-radius: 1px; background: var(--accent); }
  .mw-rails__end { min-inline-size: 56px; color: var(--muted); text-align: end; white-space: nowrap; }
  .mw-rails__end[data-soon="true"] { color: var(--ink); }

  .mw-lead-row {
    display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: start; gap: 0 10px; margin-inline-start: calc(var(--mw-rails-lead) * -1 - 4px); margin-inline-end: -4px; padding: 16px;
    border-radius: var(--r-card, 12px); background: var(--amber-soft); color: var(--ink);
    /* The ring centres on the name's line, not on the block of name and note. */
    > .mw-state-ring { inline-size: 17px; block-size: 17px; margin-block-start: 2.5px; }
    strong { display: block; overflow: hidden; font-size: 15px; line-height: 22px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; text-overflow: ellipsis; white-space: nowrap; }
    small { display: block; margin-block-start: 2px; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
  }
  .mw-rails .mw-item:focus-within strong, .mw-lead-row:focus-within :is(strong, small) { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
  .mw-lead-row__action { display: flex; align-self: center; gap: 8px; }
  /* Narrow: a row keeps its one line by letting the fact fall back to its dot; the lead's button drops under its words. */
  @container mw-rails (max-width: 520px) { .mw-rails__meter { display: none; } }
  @container mw-rails (max-width: 420px) {
    .mw-rails__words { display: none; }
    .mw-rails__fact:not([data-agent]) { display: none; }
    .mw-rails .mw-item__end { gap: 8px; margin-inline-start: 8px; }
    .mw-lead-row { grid-template-columns: 18px minmax(0, 1fr); row-gap: 12px; }
    .mw-lead-row :is(strong, small) { white-space: normal; }
    .mw-lead-row__action { grid-column: 2; }
  }

  .mw-well { display: grid; padding: 0 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
  .mw-well__row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto 14px; align-items: center; gap: 8px; inline-size: 100%; min-block-size: 48px; padding: 0; border: 0; background: none;
    color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    strong { overflow: hidden; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
    span { color: var(--muted); white-space: nowrap; transition: color var(--dur-hover, 130ms) var(--ease-quint); }
    svg { inline-size: 14px; block-size: 14px; color: var(--muted); transition: transform var(--dur-hover, 130ms) var(--ease-quint); }
  }
  .mw-well__row + .mw-well__row { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-well__row:hover span { color: var(--ink); }
  .mw-well__row:hover svg { transform: translateX(2px); }
  .mw-well__row:focus-visible { outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: 2px; border-radius: 4px; }
  @media (prefers-reduced-motion: reduce) { .mw-agent-dot[data-working="true"] { animation: none; } }
`;

/**
 * Data charts (DESIGN「Data charts」): flat and in one ink. A chart has no frame; its caption is the conclusion. The one
 * figure a page leads with is the largest type the product has. No gradient, glow or coloured shadow anywhere.
 */
export const CHART_STYLES = `
  .mw-chart {
    display: grid; gap: 10px; margin: 0; inline-size: min(100%, 520px); color: var(--ink);
    > figcaption { font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); }
  }
  .mw-chart__legend {
    display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: 12px; line-height: 18px;
    li { display: flex; align-items: center; gap: 6px; min-inline-size: 0; white-space: nowrap; }
    strong { color: var(--ink); font-weight: var(--weight-control, 500); font-variant-numeric: tabular-nums; }
  }
  .mw-chart__key { flex: none; inline-size: 18px; block-size: 2px; overflow: visible; line { stroke: inherit; stroke-dasharray: inherit; stroke-width: 2; } }
  .mw-chart__plot { position: relative; block-size: 132px; box-shadow: inset 0 -1px 0 var(--line-strong); svg { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; overflow: visible; } }
  .mw-chart__line { fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .mw-chart__line--1 { stroke: var(--ink); }
  .mw-chart__line--2 { stroke: var(--muted); stroke-width: 1.25; stroke-dasharray: 4 4; }
  .mw-chart__ref { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 1 3; vector-effect: non-scaling-stroke; }
  .mw-chart__over { position: absolute; inline-size: 7px; block-size: 7px; margin: -3.5px 0 0 -3.5px; border-radius: 50%; background: var(--red); box-shadow: 0 0 0 2px var(--paper); }
  .mw-chart__axis { display: flex; justify-content: space-between; gap: 12px; color: var(--muted); font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .mw-figure {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; color: var(--ink); font-size: 13px; line-height: 20px;
    > strong { font-size: 56px; line-height: 56px; font-weight: var(--weight-title, 600); letter-spacing: -.045em; }
    > span { font-weight: var(--weight-control, 500); }
  }
  .mw-figure__change { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400) !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-figure__change i { margin-inline-end: 2px; font-style: normal; font-weight: var(--weight-title, 600); }
  .mw-figure__change[data-good="true"] i { color: var(--green); }
  .mw-figure__change[data-good="false"] i { color: var(--red); }

  .mw-columns__key { flex: none; inline-size: 8px; block-size: 10px; border-radius: 4px 4px 0 0; background: var(--ink); }
  .mw-columns__key--compare { inline-size: 14px; block-size: 2px; border-radius: 0; background: var(--muted); }
  .mw-columns__plot { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); margin: 20px 0 0; padding: 0; list-style: none; }
  .mw-columns__plot > li { display: grid; justify-items: center; gap: 6px; min-inline-size: 0; outline: none; }
  .mw-columns__track { position: relative; display: flex; align-items: flex-end; justify-content: center; inline-size: 100%; block-size: 168px; box-shadow: inset 0 -1px 0 var(--line-strong); }
  .mw-columns__bar {
    position: relative; inline-size: 20px; min-block-size: 2px; border-radius: 4px 4px 0 0;
    background: color-mix(in srgb, var(--ink) 13%, var(--paper)); transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .mw-columns__plot > li[data-current="true"] .mw-columns__bar { background: var(--ink); }
  .mw-columns__plot > li:is(:hover, :focus-visible) .mw-columns__bar { background: var(--accent); }
  .mw-columns__plot > li:focus-visible .mw-columns__track { outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: 2px; border-radius: 4px; }
  .mw-columns__compare { position: absolute; inset-inline: calc(50% - 15px); block-size: 2px; margin-block-end: -1px; border-radius: 1px; background: var(--muted); pointer-events: none; }
  .mw-columns__value {
    position: absolute; inset-block-end: calc(100% + 6px); inset-inline-start: 50%; translate: -50% 0; display: grid; justify-items: center;
    color: var(--ink); font-size: 12px; line-height: 16px; font-style: normal; font-weight: var(--weight-title, 600); white-space: nowrap;
    opacity: 0; transition: opacity var(--dur-reveal, 90ms) var(--ease-reveal, ease-out);
    small { display: none; color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); }
  }
  .mw-columns__plot > li:is([data-current="true"], [data-peak="true"], :hover, :focus-visible) .mw-columns__value { opacity: 1; }
  @media (hover: none) { .mw-columns__value { opacity: 1; } }
  .mw-columns__plot > li:is(:hover, :focus) .mw-columns__value { z-index: 1; padding: 2px 6px; border-radius: var(--r-tag, 6px); background: var(--paper); small { display: block; } }
  .mw-columns__label { color: var(--muted); font-size: 12px; line-height: 16px; white-space: nowrap; }
  .mw-columns__plot > li[data-current="true"] .mw-columns__label { color: var(--ink); font-weight: var(--weight-title, 600); }

  .mw-spark { inline-size: 80px; block-size: 24px; flex: none; overflow: visible; }
  .mw-spark polyline { fill: none; stroke: var(--ink); stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .mw-spark circle { fill: var(--ink); stroke: var(--paper); stroke-width: 1.5; }

  .mw-heat { inline-size: fit-content; max-inline-size: 100%; }
  .mw-heat__grid { display: grid; grid-template-columns: max-content repeat(var(--mw-heat-columns, 12), 16px); grid-auto-rows: 16px; gap: 3px; color: var(--muted); font-size: 12px; line-height: 16px; }
  .mw-heat__label { grid-column: 1; padding-inline-end: 5px; white-space: nowrap; }
  .mw-heat__grid i { border-radius: 4px; background: color-mix(in srgb, var(--ink) 6%, var(--paper)); }
  .mw-heat__grid i[data-level="1"] { background: color-mix(in srgb, var(--ink) 22%, var(--paper)); }
  .mw-heat__grid i[data-level="2"] { background: color-mix(in srgb, var(--ink) 42%, var(--paper)); }
  .mw-heat__grid i[data-level="3"] { background: color-mix(in srgb, var(--ink) 64%, var(--paper)); }
  .mw-heat__grid i[data-level="4"] { background: color-mix(in srgb, var(--ink) 88%, var(--paper)); }
  .mw-heat__grid i:hover { outline: 1.5px solid var(--accent); outline-offset: 1px; }

  .mw-share__total { margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-share__bar { display: flex; gap: 2px; block-size: 8px; }
  .mw-share__seg { flex: 0 0 0; min-inline-size: 3px; border-radius: 4px; }
  .mw-share__seg--1 { background: var(--ink); }
  .mw-share__seg--2 { background: color-mix(in srgb, var(--ink) 58%, var(--paper)); }
  .mw-share__seg--3 { background: color-mix(in srgb, var(--ink) 36%, var(--paper)); }
  .mw-share__seg--4 { background: color-mix(in srgb, var(--ink) 20%, var(--paper)); }
  .mw-share__seg--5 { background: color-mix(in srgb, var(--ink) 10%, var(--paper)); }
  .mw-share__rows {
    display: grid; gap: 0; margin: 0; padding: 0; list-style: none; font-size: 13px; line-height: 20px;
    li { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto 44px; gap: 10px; align-items: center; min-block-size: 36px; }
    li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
    li > span:nth-child(2) { min-inline-size: 0; overflow-wrap: anywhere; }
    li > .mw-num { color: var(--ink); font-weight: var(--weight-control, 500); white-space: nowrap; }
    li > strong { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); text-align: end; white-space: nowrap; }
  }
  .mw-share__key { inline-size: 8px; block-size: 8px; border-radius: 50%; min-inline-size: 0; flex: none; }
`;

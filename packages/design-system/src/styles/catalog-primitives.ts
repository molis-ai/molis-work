/**
 * Dev-only component board (`.mw-catalog*`, specimen compositions, typography/swatch/icon showcases) styles.
 * Kept out of `PRIMITIVE_STYLES` and `PRIMITIVE_PLUGIN_STYLES` so production workbench and plugin bundles
 * never ship design-board layout or specimen CSS; consumed exclusively by `@molis-ai/molis-work-design-board`.
 */
import { CONTAINED_FOCUS } from "./buttons.js";
import { layoutShellStyles } from "./primitives-plugin.js";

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
  .mw-compose--split .mw-compose__list { min-height: 0; overflow: auto; padding: 12px 8px; background: var(--surface-soft); border-right: 1px solid var(--line); }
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
      border-right: 0; border-bottom: 1px solid var(--line);
    }
    .mw-catalog .mw-sidebar--rail .mw-sidebar__body { flex-direction: row; }
    .mw-catalog .mw-sidebar--directory {
      width: auto; height: 220px; border-right: 0; border-bottom: 1px solid var(--line);
    }
    .mw-catalog .mw-frame { min-height: 220px; }
    .mw-catalog-dir-stage, .mw-catalog-dir { width: min(100%, 240px); max-width: 100%; }
  }
  /* The board's list-and-detail composition (catalog only): too narrow for a list beside its detail, the list goes above it
     instead of squeezing the detail to a sliver (VUX-30). */
  @media (max-width: 600px) {
    .mw-compose--split { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: 440px; }
    .mw-compose--split .mw-compose__list { max-height: 160px; border-right: 0; border-bottom: 1px solid var(--line); }
  }
`;

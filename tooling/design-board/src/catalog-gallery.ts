import { escapeHtml, icon, renderButton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CatalogChapterId } from "./catalog.js";
import type { CatalogSay } from "./catalog-parts.js";

/** Reading mode and sample stages on the development board. Expanded mode retains the reference layout. */
export const GALLERY_STYLES = `
  .mw-catalog-page .mw-catalog {
    --gallery-quiet: color-mix(in srgb, var(--ink) 3.2%, var(--paper));
    --gallery-lift: 0 1px 3px rgb(0 0 0 / 6%), 0 14px 36px -14px rgb(0 0 0 / 17%);
    --gallery-hairline: color-mix(in srgb, var(--ink) 13%, transparent);
  }
  html[data-resolved-theme=dark] .mw-catalog-page .mw-catalog { --gallery-lift: 0 1px 1px rgb(0 0 0 / 14%), 0 12px 30px -13px rgb(0 0 0 / 45%); }
  body.mw-catalog-page .mw-catalog[data-gallery] { row-gap: 32px; scroll-behavior: auto; }
  .mw-catalog[data-gallery] > section[hidden], .mw-catalog [hidden].mw-catalog__specimen { display: none; }
  .mw-catalog .mw-catalog__index :is([data-catalog-group],[data-catalog-home]) svg { width: 16px; height: 16px; color: currentColor; order: -1; }
  body.mw-catalog-page [data-gallery] .mw-catalog__index-group { min-height: 38px; gap: 12px; margin: 0; color: var(--ink-soft); font-weight: 450; }
  body.mw-catalog-page [data-gallery] [data-catalog-home] { gap: 12px; margin-bottom: 17px; }
  body.mw-catalog-page [data-gallery] .mw-catalog__index:not([data-searching]) :is([data-catalog-group=controls],[data-catalog-group=patterns]) { margin-top: 16px; }
  body.mw-catalog-page [data-gallery] .mw-catalog__index-group[aria-current=page] { color: var(--ink); font-weight: 600; background: var(--gallery-quiet); }
  .mw-catalog__index:not([data-searching]) .mw-catalog__index-group small,
  .mw-catalog[data-gallery=topic] .mw-catalog__index:not(:popover-open) a[data-catalog-section] { display: none; }
  .mw-catalog[data-gallery] > .mw-catalog__chapter {
    display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; width: 100%; gap: 16px; min-width: 0;
  }
  .mw-catalog[data-gallery] .mw-catalog__chapter h1 { font-size: 27px; }
  .mw-catalog[data-gallery] .mw-catalog__chapter :is(p,small) { grid-row: 2; }
  .mw-catalog[data-gallery] :is([data-expand-gallery],.mw-example-nav button,.mw-walkthrough nav button,.mw-tuning button),
  #palette :is([data-color-copy],[data-family]), .mw-icon-lib button {
    display: inline-flex; align-items: center; justify-content: center; font: inherit; font-size: 13px; font-weight: 450;
    color: var(--muted); cursor: pointer; background: none; padding: 0; border: 0; border-radius: 7px;
    transition: background .16s, color .16s, box-shadow .16s;
  }
  .mw-catalog[data-gallery] :is([data-expand-gallery],.mw-example-nav button,.mw-walkthrough nav button,.mw-tuning button):hover,
  #palette [data-family]:hover, .mw-icon-lib button:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-catalog[data-gallery] :is(button,a,select):focus-visible, .mw-example-nav label:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  .mw-catalog[data-gallery] [data-expand-gallery] { grid-column: 2; grid-row: 1; justify-self: end; gap: 7px; min-height: 32px; padding-inline: 8px; }
  .mw-catalog [data-expand-gallery] svg { width: 15px; height: 15px; }
  .mw-topics { display: flex; width: 100%; grid-column: 1 / -1; gap: clamp(18px,2.4vw,34px); overflow-x: auto; scrollbar-width: none; position: relative; box-shadow: inset 0 -1px var(--board-rule); }
  .mw-topics a { position: relative; flex: none; padding: 6px 1px 12px; color: var(--muted); text-decoration: none; font-size: 14px; line-height: 24px; white-space: nowrap; }
  .mw-topics a[aria-current], .mw-topics a:hover { color: var(--ink); }
  .mw-topics a[aria-current] { font-weight: 550; }
  .mw-topics a[aria-current]::after { content: ""; position: absolute; bottom: 0; inset-inline: 0; height: 2px; border-radius: 4px; background: currentColor; }
  .mw-catalog[data-gallery] .mw-topics a:focus-visible { outline-offset: -2px; }
  .mw-catalog-page:not([data-show-notes]) [data-gallery] :is(.mw-catalog__chapter > p,.mw-catalog__chapter > small),
  .mw-catalog-page:not([data-show-notes]) [data-gallery=topic] :is([data-lead] > h2,.mw-catalog__hint,.mw-catalog__note,.mw-wls-section__note,.mw-comp-reading,[data-example] > figcaption,[data-example] > figure > figcaption),
  [data-gallery=topic] :is([data-example]:not([data-current-example]),[data-dormant],:is(#composition-settings,#arrival) > .mw-catalog__specimens,.mw-walkthrough figcaption),
  [data-gallery=all] :is(.mw-example-nav,.mw-walkthrough,.mw-style-preview) { display: none; }
  .mw-catalog-page [data-gallery=topic] .mw-catalog__section > h2 { font-size: 16px; letter-spacing: -.015em; margin: 10px 0 19px; }
  .mw-catalog-page [data-gallery=topic] [data-examples] > .mw-catalog__specimens { grid-template-columns: minmax(0,1fr); }
  .mw-catalog-page [data-gallery=topic] > section:not([data-lead]) { margin-top: 12px; }
  .mw-example-nav { display: flex; gap: 4px; align-items: center; min-width: 0; margin: -6px 0 20px; color: var(--muted); }
  .mw-example-nav label { display: flex; align-items: center; min-width: 0; position: relative; height: 32px; border-radius: 6px; color: var(--ink-soft); }
  .mw-example-nav label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; font-size: 13px; }
  .mw-example-nav label:hover { color: var(--ink); }
  .mw-example-nav select { position: absolute; inset: 0; cursor: pointer; width: 100%; height: 100%; appearance: none; opacity: 0; }
  .mw-example-nav small { margin-inline: auto 6px; padding-inline-start: 8px; font-variant-numeric: tabular-nums; font-size: 12px; white-space: nowrap; }
  .mw-catalog[data-gallery] .mw-example-nav button { min-width: 30px; height: 30px; }
  .mw-example-nav label::after, .mw-example-nav button::before { content: ""; display: block; flex: none; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); margin: -3px 5px 0 10px; }
  .mw-example-nav button[data-move="1"]::before { margin: 0 2px 0 0; transform: rotate(-45deg); }
  .mw-example-nav button[data-move="-1"]::before { margin: 0 0 0 2px; transform: rotate(135deg); }

  /* Specimens on the component board. */
  .mw-arrival-demo { display: flex; align-items: center; gap: 24px; }
  .mw-arrival-demo .mw-wordmark { font-size: 30px; }
  .mw-arrival-bar-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 32px; padding: 12px 16px; border-radius: var(--r-sheet, 14px); background: var(--desk); }
  .mw-arrival-wide { width: min(100%, 720px); }
  .mw-arrival-brief { width: 100%; max-height: 560px; overflow: auto; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow); }
  .mw-arrival-brief .mw-brief { padding-block: 32px; }

  /* One continuous onboarding scene with actual project material. */
  .mw-walkthrough { display: flex; flex-direction: column; position: relative; padding: 22px clamp(16px,4vw,56px) 38px; border-radius: 22px; background: var(--gallery-quiet); }
  .mw-walkthrough nav, .mw-walkthrough__actions { display: flex; align-items: center; justify-content: center; gap: 6px; }
  .mw-catalog[data-gallery] .mw-walkthrough nav button { padding: 0 12px; min-height: 30px; font-size: 12px; }
  .mw-catalog[data-gallery] .mw-walkthrough nav button[aria-current] { color: var(--ink); background: var(--paper); box-shadow: 0 1px 3px var(--board-rule); }
  .mw-walkthrough__scene { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; min-height: clamp(300px,44vh,510px); padding: 32px 0; }
  .mw-walkthrough__scene .mw-catalog__row { justify-content: center; width: 100%; }
  .mw-walkthrough__scene h3, .mw-walkthrough__scene p { margin: 0; }
  .mw-walkthrough:not([data-step="0"]) .mw-walkthrough__scene > p,
  .mw-walkthrough:not([data-step="1"]) .mw-walkthrough__scene > h3, .mw-walkthrough__actions button[hidden] { display: none; }
  .mw-walkthrough__scene > p { order: 1; color: var(--muted); font-size: 15px; margin-top: 12px; }
  .mw-walkthrough .mw-arrival-demo .mw-wordmark { font-size: clamp(38px,5.8vw,76px); letter-spacing: -.064em; font-weight: 600; }
  .mw-walkthrough .mw-caption { font-size: 16px; }
  .mw-walkthrough .mw-arrival-demo button { position: absolute; right: 20px; top: 22px; color: var(--muted); background: transparent; border: 0; box-shadow: none; }
  .mw-walkthrough__actions .mw-btn--primary { flex-direction: row-reverse; gap: 12px; padding-inline: 25px; border-radius: 12px; min-height: 42px; }
  .mw-walkthrough .mw-arrival-bar-strip { background: transparent; padding: 0; }
  .mw-walkthrough .mw-arrival-wide, .mw-walkthrough .mw-arrival-brief { width: min(100%,640px); background: var(--paper); box-shadow: var(--gallery-lift); border-radius: 16px; }
  .mw-walkthrough .mw-arrival-wide { padding: 14px; }
  .mw-walkthrough .mw-arrival-brief { max-height: min(540px,52vh); }

  /* A live sample occupies the canvas. The adjacent choices draw their own effects. */
  .mw-style-preview { display: grid; grid-template-columns: minmax(0,1fr) minmax(224px,28%); gap: clamp(24px,3.6vw,58px); align-items: center; container-type: inline-size; }
  .mw-style-preview__canvas { --pigment: var(--ink); min-height: 340px; border-radius: 18px; display: grid; place-items: center; padding: 32px; background: var(--gallery-quiet); }
  .mw-style-preview .mw-style-preview__canvas .mw-btn--primary { background: color-mix(in srgb,var(--pigment) 78%, var(--ink)); color: var(--paper); border-color: transparent; box-shadow: inset 0 1px 0 color-mix(in srgb,var(--paper) 10%,transparent),0 1px 2px var(--gallery-hairline); }
  .mw-style-preview__canvas .mw-btn--primary:hover { filter: brightness(1.1); }
  .mw-style-preview .mw-style-preview__canvas .mw-btn[aria-pressed=true] { background: color-mix(in srgb, var(--pigment) 12%,var(--paper)); color: var(--ink); box-shadow: none; }
  [data-style-preview=document] .mw-style-preview__canvas { min-height: 420px; }
  .mw-paper-preview { background: var(--paper); border-radius: 16px; padding: var(--space,30px); max-width: 400px; box-shadow: var(--gallery-lift); }
  .mw-paper-preview > div { display: flex; align-items: center; gap: 12px; justify-content: space-between; color: var(--muted); font-size: 12px; }
  .mw-paper-preview > div span + span { padding: 4px 9px; border-radius: 20px; color: color-mix(in srgb,var(--pigment) 62%,var(--ink)); background: color-mix(in srgb,var(--pigment) 9%,var(--paper)); }
  .mw-paper-preview h3 { margin: var(--space,30px) 0 10px; color: var(--ink); font-size: clamp(21px,3.2cqw,30px); font-family: var(--family,inherit); letter-spacing: -.03em; }
  .mw-paper-preview p { margin: 0 0 var(--space,30px); font-size: 15px; color: var(--ink-soft); line-height: var(--leading,1.8); font-family: var(--family,inherit); }
  .mw-paper-preview footer .mw-btn { padding: 0 14px; min-height: 34px; border-radius: 9px; }
  [data-density=compact].mw-style-preview__canvas { --space: 18px; --leading: 1.55; }
  [data-density=roomy].mw-style-preview__canvas { --space: 38px; --leading: 2; }
  [data-type=serif].mw-style-preview__canvas, [data-choice=serif] b { --family: Georgia,"Songti SC","Yu Mincho",serif; }
  [data-type=mono].mw-style-preview__canvas, [data-choice=mono] b { --family: ui-monospace,"SFMono-Regular",monospace; }
  .mw-button-preview { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 12px; }
  .mw-style-preview .mw-button-preview .mw-btn { min-height: var(--height,38px); border-radius: var(--curve); padding-inline: var(--pad,16px); font-size: var(--font,14px); }
  .mw-button-preview .mw-btn--icon-only { padding: 0; width: var(--height,38px); }
  .mw-button-preview .mw-btn--secondary { background: var(--paper); color: var(--ink); border: 1px solid var(--gallery-hairline); box-shadow: 0 1px 2px var(--board-rule); }
  .mw-style-preview__canvas[data-size=small] { --height: 30px; --pad: 10px; --font: 12px; }
  .mw-style-preview__canvas[data-size=large] { --height: 46px; --pad: 20px; --font: 16px; }
  .mw-style-preview__tools { display: grid; gap: 27px; }
  .mw-tuning > span { display: block; color: var(--muted); font-size: 13px; margin-bottom: 10px; }
  .mw-tuning > div { display: flex; gap: 5px; }
  .mw-catalog[data-gallery] .mw-tuning button { flex: 1; gap: 5px; padding: 0 5px; min-height: 35px; color: var(--ink-soft); font-size: 13px; }
  .mw-catalog[data-gallery] .mw-tuning button[aria-pressed=true] { background: var(--gallery-quiet); color: var(--ink); font-weight: 550; box-shadow: 0 0 0 1px var(--gallery-hairline); }
  .mw-catalog[data-gallery] [data-tuning=type] button { flex-direction: column; min-height: 74px; border-radius: 10px; }
  .mw-tuning small { font-size: 11px; }
  .mw-tuning b { font-size: 25px; font-weight: 500; font-family: var(--family,inherit); }
  [data-tuning=corner] b { width: 13px; height: 13px; border: solid currentColor; border-width: 1.5px 0 0 1.5px; }
  .mw-catalog[data-gallery] [data-tuning=emphasis] button { min-width: 0; box-shadow: none; background: transparent; padding: 0; }
  .mw-tuning i { height: 23px; width: 23px; border-radius: 50%; background: var(--pigment); transition: box-shadow .15s; }
  .mw-tuning [aria-pressed=true] i, .mw-tuning button:hover i { box-shadow: 0 0 0 3px var(--paper),0 0 0 4px var(--pigment); }
  .mw-catalog-page:not([data-show-notes]) [data-gallery=topic] #button > .mw-catalog__specimens { margin-top: 34px; }

  /* Color is first seen at reading size. The strips retain real tokens and alpha values. */
  #palette .mw-ink-study { display: grid; grid-template-columns: 1.08fr 1fr; border-radius: 18px; overflow: hidden; }
  #palette .mw-color-paper, #palette .mw-ink-example { display: flex; flex-direction: column; justify-content: space-between; min-height: 206px; padding: clamp(18px,2.6vw,36px); gap: 25px; min-width: 0; }
  #palette .mw-color-paper { color: var(--on-swatch); background: var(--swatch); box-shadow: inset 0 0 0 1px var(--board-rule); border-radius: 18px 0 0 18px; }
  #palette .mw-color-paper > div { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 14px; }
  #palette [data-color-reference] { font: 12px ui-monospace, monospace; overflow-wrap: anywhere; }
  #palette [data-color-copy] { display: flex; justify-content: space-between; text-align: left; color: inherit; font-size: clamp(22px,3.5vw,52px); font-weight: 520; letter-spacing: -.045em; line-height: 1.1; overflow-wrap: anywhere; gap: 12px; }
  #palette [data-color-copy] svg { width: 18px; height: 18px; flex: none; opacity: .72; }
  #palette [data-color-copy]:hover svg { opacity: 1; }
  #palette:has([value=CSS][aria-pressed=true]) [data-color-copy] { font-size: clamp(16px,2.2vw,30px); }
  #palette .mw-ink-example { background: color-mix(in srgb,var(--swatch) 8%,var(--gallery-quiet)); }
  #palette .mw-ink-example > div { display: flex; gap: 8px; align-items: center; }
  #palette .mw-ink-example b { color: color-mix(in srgb,var(--swatch) 68%, var(--ink)); font-size: 56px; letter-spacing: -.05em; font-weight: 550; margin-inline-end: auto; line-height: 1; }
  #palette .mw-ink-example i { width: 30px; height: 30px; border-radius: 50%; background: var(--swatch); box-shadow: inset 0 0 0 1px var(--board-rule); }
  #palette .mw-ink-example i:first-of-type { opacity: .22; }
  #palette .mw-ink-example i:nth-of-type(2) { opacity: .55; }
  #palette .mw-ink-example strong { color: var(--ink); font-weight: 550; font-size: 17px; }
  #palette .mw-ink-example span { margin-left: auto; background: var(--swatch); color: var(--on-swatch); padding: 5px 10px; border-radius: 8px; font-size: 12px; }
  #palette .mw-board-format { display: flex; justify-content: space-between; gap: 10px; align-items: center; margin: 28px 0 16px; }
  #palette .mw-board-format h3 { margin: 0; color: var(--ink); font-size: 16px; font-weight: 580; }
  #palette .mw-board-ramps { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 24px; }
  #palette :is(.mw-board-ramp > div, .mw-swatch-row) { display: flex; flex-wrap: wrap; width: 100%; gap: 0; row-gap: 18px; }
  #palette .mw-swatch { flex: 1; grid-template-columns: minmax(0,1fr); grid-template-rows: none; align-content: start; gap: 4px; min-width: 0; }
  #palette .mw-board-paint { display: flex; height: 56px; margin-bottom: 6px; }
  #palette .mw-board-paint button { flex: 1; display: grid; place-content: center; min-width: 0; padding: 0; border: 0; border-radius: 0; box-shadow: inset 0 0 0 1px var(--board-rule); cursor: copy; }
  #palette .mw-board-paint svg { width: 24px; height: 24px; padding: 5px; border-radius: 50%; color: var(--ink); background: var(--paper); }
  #palette .mw-board-paint button:not(:hover,:focus-visible,[data-copy],[aria-pressed=true]) svg { opacity: 0; }
  #palette .mw-board-paint [aria-pressed=true]:not(:hover,:focus-visible,[data-copy]) svg { display: none; }
  #palette .mw-board-paint [aria-pressed=true]:not(:hover,:focus-visible,[data-copy])::after { content: ""; height: 13px; width: 13px; border: 3px solid var(--on-swatch); border-radius: 50%; }
  #palette .mw-swatch:first-child .mw-board-paint button:first-child { border-radius: 10px 0 0 10px; }
  #palette .mw-swatch:last-child .mw-board-paint button:last-child { border-radius: 0 10px 10px 0; }
  #palette .mw-swatch strong { font-size: 12px; font-weight: 480; color: var(--ink-soft); overflow-wrap: anywhere; }
  #palette .mw-swatch :is(code,small) { grid-column: 1; font-size: 11px; line-height: 1.4; color: var(--muted); overflow-wrap: anywhere; padding-right: 4px; }
  .mw-catalog-page:not([data-show-notes]) #palette .mw-swatch :is(code,small),
  .mw-catalog-page:not([data-show-notes]) #palette .mw-catalog__specimens .mw-swatch strong { display: none; }
  #palette .mw-board-families { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 34px 0 16px -8px; }
  #palette [data-family] { min-height: 32px; padding-inline: 10px; }
  #palette [data-family][aria-pressed=true] { color: var(--ink); font-weight: 550; background: var(--gallery-quiet); }
  [data-gallery=all] #palette .mw-board-families, [data-catalog-page=all] #palette .mw-board-families { display: none; }
  .mw-catalog:is([data-gallery=all],[data-catalog-page=all]) #palette figure[hidden] { display: grid; }
  #palette .mw-catalog__specimens { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px 24px; }
  #palette .mw-catalog__specimen { gap: 10px; }
  #palette .mw-swatch-row .mw-board-paint { height: 42px; }
  #palette .mw-catalog__specimen:has(.mw-board-paint button + button) { grid-column: 1 / -1; }
  #palette .mw-swatch-row:has(button + button) { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,96px),1fr)); gap: 14px; }
  #palette .mw-board-paint:has(button + button) button:first-child { border-radius: 9px 0 0 9px; }
  #palette .mw-board-paint button + button { flex: .65; border-radius: 0 9px 9px 0; }
  #palette .mw-swatch-row:has(button + button) .mw-swatch strong { display: block; }
  #palette :is([data-color], [data-color-copy]):focus-visible { position: relative; z-index: 1; outline-offset: -4px; outline: 2px solid var(--ink); }
  #palette [data-color-copy]:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
  .mw-catalog-page[data-show-notes] #palette .mw-swatch { min-width: 100px; }
  .mw-catalog-page[data-show-notes] #palette .mw-swatch-row { gap: 8px; }
  .mw-icon-lib__group h3 { margin-bottom: 18px; font-size: 14px; }
  .mw-icon-lib__group ul { display: grid; grid-template-columns: repeat(auto-fill,minmax(54px,1fr)); gap: 6px; }
  .mw-icon-lib__group li { padding: 0; min-width: 0; }
  .mw-icon-lib__group li button { width: 100%; min-height: 50px; gap: 7px; }
  .mw-icon-lib__group li button svg { width: 20px; height: 20px; }
  .mw-catalog-page:not([data-show-notes]) .mw-icon-lib__group li button span { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
  .mw-catalog-page[data-show-notes] .mw-icon-lib__group ul { grid-template-columns: repeat(auto-fill,minmax(145px,1fr)); }
  .mw-catalog-page[data-show-notes] .mw-icon-lib__group button { justify-content: flex-start; padding-left: 9px; }
  .mw-icon-lib__group button[data-copy] { background: var(--nav-active); }

  /* Only the elevated surface casts a shadow. Lists and nested regions share their parent's paper. */
  [data-gallery=topic] :is(.mw-btn--ghost,.mw-btn--link):not(:hover,:focus-visible,[aria-expanded=true],[aria-pressed=true]) { border-color: transparent; box-shadow: none; background: transparent; }
  [data-gallery=topic] :is(.mw-btn--secondary,.mw-btn--primary) { border-radius: 9px; }
  [data-gallery=topic] .mw-btn--secondary:not(:hover,:focus-visible,[aria-expanded=true],[aria-pressed=true]) { border-color: var(--gallery-hairline); box-shadow: 0 1px 2px color-mix(in srgb,var(--ink) 5%,transparent); }
  [data-gallery=topic] .mw-btn--primary { box-shadow: inset 0 1px 0 color-mix(in srgb,var(--paper) 9%,transparent), 0 1px 2px var(--gallery-hairline); }
  [data-gallery=topic] :is(.mw-input, .mw-select):not(:focus-visible,:focus-within,[aria-invalid=true],[aria-expanded=true],:disabled) { border-color: var(--gallery-hairline); box-shadow: none; }
  [data-gallery=topic] :is(.mw-item,.mw-setting-row,.mw-well__row,.mw-rec-row,.mw-list-row,.mw-rails__group) { border-block-color: transparent; box-shadow: none; }
  [data-gallery=topic] :is(.mw-items,.mw-rails,.mw-rec-list,.mw-settings-section__rows,.mw-well,.mw-dir,.mw-setting-list) { border: 0; border-radius: 0; box-shadow: none; background: transparent; }
  [data-gallery=topic] :is(.mw-item,.mw-setting-row,.mw-well__row,.mw-list-row,.mw-rec-row) { border-radius: 9px; padding-block: 12px; }
  [data-gallery=topic] :is(.mw-item,.mw-well__row,.mw-setting-row,.mw-rec-row):hover { background-color: var(--gallery-quiet); }
  [data-gallery=topic] :is(.mw-items,.mw-rails,.mw-rails__group,.mw-settings-section__rows) > * + * { border-top: 0; box-shadow: none; }
  [data-gallery=topic] .mw-mark { border: 0; background: var(--gallery-quiet); box-shadow: none; }
  [data-gallery=topic] :is(.mw-menu,.mw-compose__menu .mw-menu,.mw-popover) { border: none; box-shadow: var(--gallery-lift); border-radius: 13px; }
  [data-gallery=topic] .mw-comp-stage:not(.mw-comp-was) { padding: 8px 20px 30px 44px; max-width: 870px; border-radius: 0; box-shadow: none; }
  [data-gallery=topic] :is(.mw-comp-stage,.mw-settings-board) { margin-inline: auto; }
  [data-gallery=topic] .mw-comp-stage .mw-lead-row { background: color-mix(in srgb,var(--tone-attention) 7%,var(--paper)); border-radius: 12px; }
  [data-gallery=topic] .mw-comp-stage .mw-page-head .mw-btn--secondary { background: var(--gallery-quiet); border: 0; box-shadow: none; }
  [data-gallery=topic] .mw-comp-levels { gap: 36px; }
  [data-gallery=topic] .mw-comp-level { border: 0; box-shadow: none; }
  [data-gallery=topic] .mw-comp-budget tbody { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,212px),1fr)); gap: 36px; }
  [data-gallery=topic] .mw-comp-budget tr { display: grid; gap: 5px; align-content: start; box-shadow: none; }
  [data-gallery=topic] .mw-comp-budget :is(th,td) { padding: 0; }
  [data-gallery=topic] .mw-comp-budget td:nth-child(2) { font-size: 29px; font-weight: 550; line-height: 1.5; letter-spacing: -.04em; }
  [data-gallery=topic] .mw-comp-budget td:last-child { color: var(--muted); }
  [data-gallery=topic] .mw-comp-note { margin-top: 36px; }
  [data-gallery=topic] #compose .mw-compose { box-shadow: none; border: 0; width: 100%; max-width: none; }
  [data-gallery=topic] #compose .mw-compose--split { gap: clamp(14px,1.5vw,24px); background: var(--gallery-quiet); border-radius: 18px; padding: 14px; min-height: 382px; }
  [data-gallery=topic] #compose .mw-compose__list { background: transparent; border: 0; box-shadow: none; padding-block: 6px; }
  [data-gallery=topic] #compose .mw-compose__detail { background: var(--paper); border-radius: 14px; padding: clamp(15px,2vw,30px); box-shadow: var(--gallery-lift); }
  [data-gallery=topic] #compose .mw-dir__add { border: 0; box-shadow: none; color: var(--muted); }
  [data-gallery=topic] #compose .mw-frame__header { flex-wrap: wrap; gap: 14px; }
  [data-gallery=topic] #compose .mw-frame__body { max-width: 44ch; color: var(--ink-soft); line-height: 1.85; }
  [data-gallery=topic] .mw-rec-list :is(.mw-rec-list__head,.mw-rec-list__foot) { background: transparent; border: none; box-shadow: none; }
  [data-gallery=topic] :is(#groups,#advanced-field,#feedback,#field-wash,#usage-figure,#item-choice,#note,#step-dot) > .mw-catalog__specimens {
    grid-template-columns: repeat(auto-fit,minmax(min(100%,300px),1fr)); align-items: start; gap: 32px 42px;
  }
  [data-gallery=topic] #platform-feedback [data-current-example] > .mw-catalog__row,
  [data-gallery=topic] #composer [data-current-example] > .mw-catalog__row { min-height: 228px; justify-content: center; padding: 32px; background: var(--gallery-quiet); border-radius: 18px; }
  [data-gallery=topic] #platform-feedback .mw-catalog__row { justify-content: center; gap: 14px; }
  [data-gallery=topic] .mw-composer { max-width: 680px; }
  [data-gallery=topic] .mw-composer__box { background: var(--paper); border-radius: 18px; border-color: transparent; box-shadow: var(--gallery-lift); }
  [data-gallery=topic] .mw-composer__box:focus-within { box-shadow: var(--gallery-lift), 0 0 0 1.5px var(--accent); }
  [data-gallery=topic] .mw-settings-board .mw-setting-row { padding: 18px 12px; border: 0; }
  [data-gallery=topic] .mw-settings-board .mw-setting-row__copy { gap: 6px; }
  [data-gallery=topic] .mw-settings-board .mw-setting-row__control :is(.mw-select,.mw-btn--secondary) { border: none; background: var(--gallery-quiet); box-shadow: none; }
  [data-gallery=topic] .mw-settings-board .mw-settings-section__head { padding: 0 12px; margin-bottom: 12px; }
  [data-gallery=topic] .mw-settings-board .mw-settings-section__head h2 { font-size: 20px; }
  [data-gallery=topic] .mw-cond-params { gap: 18px 26px; margin-bottom: 24px; }
  [data-gallery=topic] :is(.mw-cond-frame,.mw-wls-frame,.mw-catalog-bar-frame,.mw-asst-frame) { display: block; margin-inline: auto; box-shadow: none; border: 0; border-radius: 15px; }
  [data-gallery=topic] .mw-cond-params .mw-toggle-group { box-shadow: none; border-color: transparent; background: var(--gallery-quiet); }
  [data-gallery=topic] #rows .mw-items, [data-gallery=topic] #reflow .mw-reflow-demo { width: 100%; max-width: 780px; }
  [data-gallery=topic] :is(#rows,#reflow) .mw-item { min-height: 58px; }
  [data-gallery=topic] #reflow .mw-reflow-demo > .mw-catalog__row { margin-bottom: 18px; }
  [data-gallery=topic] #reflow .mw-item .mw-btn--secondary:not(:hover,:focus-visible) { background: transparent; color: var(--muted); border-color: transparent; box-shadow: none; }
  [data-gallery=topic] #charts .mw-catalog__row { gap: 30px; }
  [data-gallery=topic] .mw-subtask-specimen { width: min(100%,560px); height: clamp(448px,58vh,625px); margin-inline: auto; }
  [data-gallery=topic] .mw-subtask { box-shadow: var(--gallery-lift); border-radius: 16px; border: 0; }
  [data-gallery=topic] .mw-subtask :is(.mw-subtask__context,.mw-subtask__head) { border: 0; box-shadow: none; }
  [data-gallery=topic] .mw-subtask-demo-tools { justify-content: center; }
  [data-gallery=topic] :is(.mw-cn-board__stage,.mw-is-board__stage,.mw-subtask-specimens) { background: var(--gallery-quiet); box-shadow: none; border: 0; padding: 28px 18px; border-radius: 18px; }
  [data-gallery=topic] :is(.mw-cn-board__stage,.mw-is-board__stage) > .mw-platform-area { margin-inline: auto; border: 0; box-shadow: var(--gallery-lift); }
  [data-gallery=topic] [data-other-width] { display: none; }
  [data-gallery=topic] .mw-example-width { display: flex; margin-left: auto; gap: 2px; background: var(--gallery-quiet); padding: 3px; border-radius: 9px; }
  .mw-catalog[data-gallery] .mw-example-width button { padding-inline: 10px; font-variant-numeric: tabular-nums; font-size: 12px; }
  .mw-catalog[data-gallery] .mw-example-width button::before { display: none; }
  .mw-catalog[data-gallery] .mw-example-width button[aria-pressed=true] { background: var(--paper); color: var(--ink); box-shadow: 0 1px 3px var(--board-rule); }
  [data-gallery=topic] :is(.install-sheet__band,.install-sheet__foot,.install-sheet__strip) { background: transparent; border-color: transparent; box-shadow: none; }
  [data-gallery=topic] .install-sheet__band { color: var(--muted); }
  [data-gallery=topic] .install-tile { background: var(--gallery-quiet); box-shadow: none; border: none; }
  [data-gallery=topic] .install-sheet__app { background: var(--gallery-quiet); box-shadow: none; color: var(--ink); }
  [data-gallery=topic] .install-sheet__chips .install-chip { border-color: transparent; }
  @media (min-width: 1080px) {
    [data-gallery=topic] #field > .mw-catalog__specimens { max-width: 660px; }
    [data-gallery=topic] #field :is(.mw-field,.mw-input) { width: 100%; }
    [data-gallery=topic] #field .mw-field { max-width: none; }
  }
  @media (max-width: 1060px) {
    .mw-style-preview { grid-template-columns: minmax(0,1fr); }
    .mw-style-preview__tools { grid-template-columns: repeat(auto-fit,minmax(min(100%,200px),1fr)); gap: 22px; }
    .mw-style-preview .mw-style-preview__canvas { min-height: 230px; padding: 22px; }
    #palette .mw-board-ramps { grid-template-columns: minmax(0,1fr); }
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-catalog[data-gallery] .mw-example-nav button, .mw-catalog[data-gallery] :is([data-expand-gallery],.mw-walkthrough nav button,.mw-tuning button), #palette :is([data-family],.mw-board-paint button) { min-width: 44px; min-height: 44px; }
    .mw-catalog[data-gallery] .mw-example-nav label { height: 44px; }
    .mw-catalog[data-gallery] > .mw-catalog__chapter { gap: 10px; }
    .mw-catalog[data-gallery] .mw-catalog__chapter h1 { font-size: 23px; }
    body.mw-catalog-page .mw-catalog[data-gallery] { row-gap: 22px; }
    .mw-catalog-page [data-gallery] .mw-catalog__index-group { min-height: 44px; }
    #palette .mw-swatch { min-width: 44px; }
    #palette .mw-catalog__specimens { grid-template-columns: minmax(0,1fr); }
    #palette .mw-swatch-row .mw-board-paint button + button { min-width: 44px; }
    .mw-walkthrough .mw-arrival-demo button { top: 76px; right: 15px; min-height: 44px; }
    .mw-walkthrough nav { gap: 0; flex-wrap: wrap; }
    .mw-walkthrough .mw-arrival-demo .mw-wordmark { font-size: clamp(32px,10vw,48px); }
    .mw-style-preview__tools { grid-template-columns: minmax(0,1fr); max-width: 440px; width: 100%; margin-inline: auto; }
    .mw-style-preview__canvas .mw-btn { min-height: max(44px,var(--height,0px)); }
    .mw-tuning[data-tuning=emphasis] > div { gap: 0; }
  }
  @media (max-width: 640px) {
    #palette .mw-ink-study { grid-template-columns: minmax(0,1fr); }
    #palette .mw-color-paper { border-radius: 18px 18px 0 0; min-height: 135px; }
    #palette .mw-ink-example { min-height: 98px; gap: 10px; }
    #palette .mw-ink-example b { font-size: 36px; }
    #palette .mw-ink-example i { height: 21px; width: 21px; }
    #palette .mw-ink-example strong { font-size: 14px; }
    .mw-example-nav { flex-wrap: wrap; }
    .mw-example-nav label { max-width: calc(100% - 155px); }
    .mw-example-width { flex-basis: 100%; justify-content: center; }
    [data-gallery=topic] :is(.mw-cn-board__stage,.mw-is-board__stage,.mw-subtask-specimens) { padding: 8px 0; }
    [data-gallery=topic] .mw-comp-stage:not(.mw-comp-was) { padding: 0 0 18px 30px; }
    [data-gallery=topic] #compose .mw-compose--split { grid-template-columns: minmax(0,1fr); gap: 14px; }
    [data-gallery=topic] :is(#platform-feedback,#composer) [data-current-example] > .mw-catalog__row { padding: 12px; }
    .mw-style-preview .mw-style-preview__canvas { padding: 14px; }
    .mw-paper-preview { padding: 20px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .mw-catalog[data-gallery] :is(button,i) { transition: none; }
  }

  /* Review and reference views. */
  [data-gallery=topic] .mw-rails .mw-item + .mw-item::before { content: none; }
  [data-gallery=topic] .mw-comp-levels { box-shadow: none; border: 0; padding-block: 18px; }
  [data-gallery=topic] #composition-budget .mw-catalog__row, [data-gallery=topic] #composition-budget table { display: block; width: 100%; max-width: none; }
  [data-gallery=topic] #composition-budget .mw-comp-note { max-width: 65ch; }
  [data-gallery=topic] .mw-check-summary__toggle:not(:hover,:focus-visible,[aria-expanded=true]) { border-color: transparent; box-shadow: none; background: transparent; }
  [data-gallery=topic] .mw-compare-adopt-bar__actions .mw-btn--ghost { background: none; box-shadow: none; }
  [data-gallery=topic] .mw-walkthrough .mw-walkthrough__actions .mw-btn--primary { border-radius: 12px; }
  .mw-catalog-page:not([data-show-notes]) [data-gallery=topic] :is(#rows,#composition-levels,#composition-budget,#reflow,#overlay) > .mw-catalog__specimens > figure > figcaption,
  .mw-catalog-page:not([data-show-notes]) [data-gallery=topic] [data-compare-frame] > p,
  [data-gallery=all] :is(.mw-versions,.mw-version-result), [data-gallery=topic] [data-decision] .mw-compare-adopt-bar,
  .mw-catalog [data-compare-frame]:not([data-decision]) .mw-version-result, .mw-catalog #arrival :is([data-removed],button[hidden]) { display: none; }
  [data-gallery=topic] [data-compare-frame] { position: relative; border: 0; background: var(--gallery-quiet); padding: 16px; border-radius: 16px; }
  .mw-versions { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,245px),1fr)); gap: 8px; }
  .mw-versions article { padding: clamp(16px,2.45vw,34px); }
  .mw-versions article + article { background: var(--paper); box-shadow: var(--gallery-lift); border-radius: 12px; }
  .mw-versions small { font-size: 13px; color: var(--muted); }
  .mw-versions h3 { margin: 16px 0 10px; font-size: 21px; font-weight: 580; line-height: 1.45; letter-spacing: -.035em; }
  .mw-versions p { margin: 0; line-height: 1.8; color: var(--ink-soft); font-size: 14px; }
  [data-gallery=topic] .mw-compare-adopt-bar, .mw-version-result { display: flex; align-items: center; flex-wrap: wrap; padding: 20px 0 0; gap: 10px; border: 0; box-shadow: none; background: transparent; }
  .mw-version-result { justify-content: space-between; font-size: 13px; }
  [data-decision=kept] .mw-versions article + article, [data-decision=used] .mw-versions article:first-child { display: none; }
  .mw-catalog[data-gallery=topic] #check-summary [data-example="0"] .mw-catalog__row { display: flex; align-items: center; gap: 12px; }
  [data-gallery=topic] #reflow .mw-items { width: 100%; max-width: none; }
  [data-gallery=topic] .mw-walkthrough[data-step="1"] :is(.mw-file-row__x,.mw-file-group__x):focus-visible { opacity: 1; }
  [data-gallery=topic] .mw-walkthrough .mw-file-row:hover, [data-gallery=topic] .mw-walkthrough .mw-file-group__head:hover { background: var(--gallery-quiet); }
  [data-gallery=topic] .mw-tuning[data-tuning=emphasis] button[aria-pressed=true] { background: none; box-shadow: none; }
  [data-gallery=topic] .mw-example-nav:has(.mw-example-width) small { margin-left: 14px; }
  [data-gallery=topic] :is(#environment,#service-connections,#field-wash,#charts) { min-width: 0; }
  [data-gallery=topic] #charts > .mw-catalog__specimens { padding-right: 5px; }
  [data-gallery=topic] .mw-cond-params + iframe { margin-block-start: 30px; }
  [data-gallery=topic] .mw-rec-list .mw-rec-row { gap: 14px; margin: 0; padding: 16px 8px; background: transparent; border: none; }
  [data-gallery=topic] .mw-rec-list .mw-rec-row:hover { background: var(--gallery-quiet); }
  [data-gallery=topic] .mw-rec-list .mw-rec-list__head { padding-inline: 8px; }
  [data-gallery=topic] .mw-rec-list .mw-rec-list__foot { padding-inline: 8px; color: var(--muted); }
  [data-gallery=topic] .mw-compose--split .mw-dir-row { min-height: 42px; border-radius: 9px; }
  [data-gallery=topic] .mw-compose--split .mw-dir-row.is-selected { background: var(--paper); box-shadow: 0 1px 3px rgb(0 0 0 / 7%); }
  [data-gallery=topic] .mw-arrival-demo [data-arrival-demo] { box-shadow: none; border-color: transparent; }
  @media (max-width: 760px) {
    body.mw-catalog-page .mw-catalog .mw-topics { flex-flow: row nowrap; gap: 20px; }
    .mw-catalog[data-gallery] .mw-topics a { min-height: 44px; }
    [data-gallery=topic] #compose .mw-compose--split { grid-template-columns: minmax(0,1fr); gap: 10px; height: auto; }
    [data-gallery=topic] #compose .mw-compose__detail { min-height: 244px; }
    [data-gallery=topic] #compose .mw-compose__detail .mw-frame { height: auto; }
    [data-gallery=topic] :is(#service-connections,#field-wash,#step-dot,#menu) { padding-right: 9px; }
    [data-gallery=topic] #environment :is(.mw-board-env,.mw-board-env__facts,.mw-board-env__field,.mw-board-env__lead) { min-width: 0; grid-template-columns: minmax(0,1fr); overflow-wrap: anywhere; }
    [data-gallery=topic] #composition .mw-comp-stage:not(.mw-comp-was) { padding-inline: 40px 16px; }
    [data-gallery=topic] #composition .mw-lead-row { margin-inline-start: -24px; }
    [data-gallery=topic] #composition .mw-rails { --mw-rails-lead: 22px; }
    [data-gallery=topic] .mw-example-nav:has(.mw-example-width) small { margin-left: auto; }
    [data-gallery=topic] :is(.mw-cn-board__stage,.mw-is-board__stage) > .mw-platform-area[style*="width:375px"] { max-width: 100%; height: auto !important; min-height: fit-content; }
    [data-gallery=topic] .mw-walkthrough { padding: 12px 10px 22px; border-radius: 15px; }
    [data-gallery=topic] .mw-walkthrough__scene { padding-block: 24px; }
    [data-gallery=topic] .mw-walkthrough .mw-arrival-wide { padding: 12px; }
    [data-gallery=topic] .mw-walkthrough .mw-arrival-demo button { top: 60px; right: 10px; }
    [data-gallery=topic] .mw-walkthrough .mw-file-row__x,[data-gallery=topic] .mw-walkthrough .mw-file-group__x { opacity: 1; }
    [data-gallery=topic] .mw-walkthrough .mw-file-group__count { display: block; }
    [data-gallery=topic] .mw-versions { grid-template-columns: minmax(0,1fr); }
    .mw-versions h3 { font-size: 18px; }
  }
`;

export const chapterIcons: Record<CatalogChapterId, PluginIconName> = {
  language: "text", composition: "columns", icons: "star", controls: "tune", feedback: "bell", lists: "rows",
  motion: "activity", display: "presentation", patterns: "board", platform: "message", workspace: "frame",
};

// A topic is a reading order for existing sections. The workbench and the standalone catalog supply different subsets.
const topics: Record<CatalogChapterId, string[]> = {
  patterns: ["arrival", "compose", "recovery-closures coding-basics", "compare-adopt-bar check-summary edit-conflict", "save-bar ask-row placeholder-list replay-grid", "skill-line skill-why"],
  language: ["palette", "typeface look-card look-proof look-fade", "craft zones", "language pairing", "conditions environment"],
  composition: ["composition", "composition-settings", "composition-levels", "composition-budget"],
  icons: ["icons mic", "status-ring badge severity-grid", "kind-mark icon-counts icon-inventory"],
  controls: ["button button-group", "groups choice tabs separator", "field advanced-field tag-input form", "composer commands", "calendar drop-zone"],
  feedback: ["platform-feedback feedback", "overlay menu menu-desc", "alert-actions notifications on-demand-help", "kept step-dot note source-ladder leave-bar"],
  lists: ["rows directory item-choice item-details", "list-stage list-detail selection-bar detail-bar dimmed-rows", "status-link now-block state-rows", "item-group cell-grid detail-trail sticky-detail category-bar", "data-table layout", "settings-rows plugin-rows"],
  motion: ["transfer", "reflow field-wash", "motion", "foundation"],
  display: ["charts stat usage-figure", "before-after text-count", "content-states overflow", "widths window-blur", "presentation-forms"],
  platform: ["subtask-conversation assistant", "interaction context-toolbar input-receipts", "service-connections connection-need send-card generated-connection", "install-sheet return-trips", "collab session-sources"],
  workspace: ["workspace-frame", "task-board record-tabs", "text-directory side-column", "resident-bar bar", "work-line"],
};

const TOPIC_LABELS: Record<string, string> = {
  arrival: "workbench.catalog-board.gallery.topic-arrival",
  compose: "workbench.catalog-board.gallery.topic-compose",
  "recovery-closures": "workbench.catalog-board.gallery.topic-recovery-closures",
  "compare-adopt-bar": "workbench.catalog-board.gallery.topic-compare-adopt-bar",
  "save-bar": "workbench.catalog-board.gallery.topic-save-bar",
  "skill-line": "workbench.catalog-board.gallery.topic-skill-line",
  palette: "workbench.catalog-board.gallery.topic-palette",
  typeface: "workbench.catalog-board.gallery.topic-typeface",
  craft: "workbench.catalog-board.gallery.topic-craft",
  language: "workbench.catalog-board.gallery.topic-language",
  conditions: "workbench.catalog-board.gallery.topic-conditions",
  composition: "workbench.catalog-board.gallery.topic-composition",
  "composition-settings": "workbench.catalog-board.gallery.topic-composition-settings",
  "composition-levels": "workbench.catalog-board.gallery.topic-composition-levels",
  "composition-budget": "workbench.catalog-board.gallery.topic-composition-budget",
  icons: "workbench.catalog-board.gallery.topic-icons",
  "status-ring": "workbench.catalog-board.gallery.topic-status-ring",
  "kind-mark": "workbench.catalog-board.gallery.topic-kind-mark",
  button: "workbench.catalog-board.gallery.topic-button",
  groups: "workbench.catalog-board.gallery.topic-groups",
  field: "workbench.catalog-board.gallery.topic-field",
  composer: "workbench.catalog-board.gallery.topic-composer",
  calendar: "workbench.catalog-board.gallery.topic-calendar",
  "platform-feedback": "workbench.catalog-board.gallery.topic-platform-feedback",
  overlay: "workbench.catalog-board.gallery.topic-overlay",
  "alert-actions": "workbench.catalog-board.gallery.topic-alert-actions",
  kept: "workbench.catalog-board.gallery.topic-kept",
  rows: "workbench.catalog-board.gallery.topic-rows",
  "list-stage": "workbench.catalog-board.gallery.topic-list-stage",
  "status-link": "workbench.catalog-board.gallery.topic-status-link",
  "item-group": "workbench.catalog-board.gallery.topic-item-group",
  "data-table": "workbench.catalog-board.gallery.topic-data-table",
  "settings-rows": "workbench.catalog-board.gallery.topic-settings-rows",
  reflow: "workbench.catalog-board.gallery.topic-reflow",
  motion: "workbench.catalog-board.gallery.topic-motion",
  transfer: "workbench.catalog-board.gallery.topic-transfer",
  foundation: "workbench.catalog-board.gallery.topic-foundation",
  charts: "workbench.catalog-board.gallery.topic-charts",
  "before-after": "workbench.catalog-board.gallery.topic-before-after",
  "content-states": "workbench.catalog-board.gallery.topic-content-states",
  widths: "workbench.catalog-board.gallery.topic-widths",
  "presentation-forms": "workbench.catalog-board.gallery.topic-presentation-forms",
  "subtask-conversation": "workbench.catalog-board.gallery.topic-subtask-conversation",
  interaction: "workbench.catalog-board.gallery.topic-interaction",
  "service-connections": "workbench.catalog-board.gallery.topic-service-connections",
  "install-sheet": "workbench.catalog-board.gallery.topic-install-sheet",
  collab: "workbench.catalog-board.gallery.topic-collab",
  "workspace-frame": "workbench.catalog-board.gallery.topic-workspace-frame",
  "task-board": "workbench.catalog-board.gallery.topic-task-board",
  "text-directory": "workbench.catalog-board.gallery.topic-text-directory",
  "resident-bar": "workbench.catalog-board.gallery.topic-resident-bar",
  "work-line": "workbench.catalog-board.gallery.topic-work-line",
};

export function topicNav(chapter: CatalogChapterId, title: string, entries: readonly { id: string; title: string }[], say: CatalogSay): string {
  const remaining = new Set(entries.map(entry => entry.id));
  const tab = (ids: string[], label: string) => `<a href="#${ids[0]}" data-topic="${ids.join(" ")}">${label}</a>`;
  const tabs = topics[chapter].map(group => {
    const ids = group.split(" ");
    const label = escapeHtml(say(TOPIC_LABELS[ids[0]!]!));
    const present = ids.filter(id => remaining.delete(id));
    return present.length ? tab(present, label) : "";
  });
  // Host extensions remain reachable even when no group has been curated yet.
  for (const entry of entries) if (remaining.has(entry.id)) tabs.push(tab([entry.id], entry.title));
  return `<button type="button" data-expand-gallery aria-pressed="false">${icon("rows")}<span>${escapeHtml(say("workbench.catalog-board.gallery.expand"))}</span></button>
    <nav class="mw-topics" aria-label="${escapeHtml(title)}">${tabs.join("")}</nav>`;
}

export function welcomeSteps(say: CatalogSay): string {
  const step = (key: string, i: number) => `<button type="button" data-welcome-step="${i}">${escapeHtml(key)}</button>`;
  return `<div class="mw-walkthrough" data-walkthrough>
    <nav aria-label="${escapeHtml(say("workbench.catalog-board.gallery.topic-arrival"))}">${[say("workbench.catalog-board.gallery.start"), say("workbench.catalog-board.gallery.materials"), say("workbench.catalog-board.gallery.brief")].map(step).join("")}</nav>
    <div class="mw-walkthrough__scene"><p>${escapeHtml(say("workbench.catalog-board.gallery.intro"))}</p><h3>${escapeHtml(say("workbench.catalog-board.gallery.files"))}</h3></div>
    <div class="mw-walkthrough__actions">
      ${renderButton({ label: say("workbench.catalog-board.gallery.back"), variant: "ghost", icon: "chevron-left", attrs: { "data-welcome-back": true } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.arrival-continue"), variant: "primary", icon: "arrow", size: "lg", attrs: { "data-welcome-next": true } })}
      ${renderButton({ label: say("workbench.catalog-board.gallery.reset"), variant: "secondary", icon: "refresh", attrs: { "data-welcome-reset": true } })}
    </div>
  </div>`;
}

// The inspector changes a local sample. Neither the skin nor the mounted workbench is written to.
export function stylePreview(say: CatalogSay, kind: "document" | "button"): string {
  const labels: Record<string, string> = {
    emphasis: "workbench.catalog-board.gallery.emphasis",
    ink: "workbench.catalog-board.gallery.ink",
    indigo: "workbench.catalog-board.gallery.indigo",
    blue: "workbench.catalog-board.gallery.blue",
    mint: "workbench.catalog-board.gallery.mint",
    purple: "workbench.catalog-board.gallery.purple",
    rose: "workbench.catalog-board.gallery.rose",
    type: "workbench.catalog-board.gallery.type",
    sans: "workbench.catalog-board.gallery.sans",
    serif: "workbench.catalog-board.gallery.serif",
    mono: "workbench.catalog-board.gallery.mono",
    density: "workbench.catalog-board.gallery.density",
    compact: "workbench.catalog-board.gallery.compact",
    regular: "workbench.catalog-board.gallery.regular",
    roomy: "workbench.catalog-board.gallery.roomy",
    size: "workbench.catalog-board.gallery.size",
    small: "workbench.catalog-board.gallery.small",
    medium: "workbench.catalog-board.gallery.medium",
    large: "workbench.catalog-board.gallery.large",
    corner: "workbench.catalog-board.gallery.corner",
  };
  const text = (id: string) => escapeHtml(say(labels[id]!));
  const group = (name: string, values: string[], selected: string, face = text) => `<div class="mw-tuning" role="group" aria-label="${text(name)}" data-tuning="${name}">
    <span>${text(name)}</span><div>${values.map(value => `<button type="button" data-choice="${value}" title="${name === "corner" ? value + " px" : text(value)}" aria-pressed="${value === selected}">${face(value)}</button>`).join("")}</div>
  </div>`;
  const tones = group("emphasis", ["ink", "indigo", "blue", "mint", "purple", "rose"], "ink",
    value => `<i style="--pigment:var(--${value === "ink" ? "ink" : "hue-" + (value === "rose" ? "pink" : value)})" aria-hidden="true"></i><span class="mw-sr-only">${text(value)}</span>`);
  const content = kind === "document"
    ? `<article class="mw-paper-preview"><div><span>${escapeHtml(say("workbench.catalog-board.gallery.design"))}</span><span>${escapeHtml(say("workbench.catalog-board.gallery.for-review"))}</span></div>
        <h3>${escapeHtml(say("workbench.catalog-board.gallery.memo"))}</h3><p>${escapeHtml(say("workbench.catalog-board.gallery.excerpt"))}</p>
        <footer>${renderButton({ label: say("workbench.catalog-board.gallery.mark"), icon: "bookmark", attrs: { "data-local-save": true, "aria-pressed": "false" } })}</footer>
      </article>`
    : `<div class="mw-button-preview">
        ${renderButton({ label: say("common.control.save"), icon: "check", attrs: { "data-local-save": true, "aria-pressed": "false" } })}
        ${renderButton({ label: say("workbench.catalog-board.gallery.mark"), variant: "secondary", icon: "bookmark", attrs: { "data-local-toggle": true, "aria-pressed": "false" } })}
        ${renderButton({ label: say("workbench.catalog-board.studio.reset"), variant: "ghost", icon: "refresh", iconOnly: true, attrs: { "data-local-reset": true } })}
      </div>`;
  const options = kind === "document"
    ? group("type", ["sans", "serif", "mono"], "sans", value => `<b aria-hidden="true">Aa</b><small>${text(value)}</small>`)
      + group("density", ["compact", "regular", "roomy"], "regular")
    : group("size", ["small", "medium", "large"], "medium")
      + group("corner", ["4", "8", "12", "24"], "8", value => `<b style="border-top-left-radius:${value}px"></b>${value}`);
  return `<div class="mw-style-preview" data-style-preview="${kind}">
    <div class="mw-style-preview__canvas">${content}</div>
    <div class="mw-style-preview__tools">${options}${tones}</div>
  </div>`;
}

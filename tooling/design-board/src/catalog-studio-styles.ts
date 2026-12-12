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
  #board-colors:popover-open { padding: 16px; gap: 14px; width: min(310px,calc(100vw - 24px)); }
  #board-colors .mw-toggle-group:has([data-theme-option]) { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); padding: 0; gap: 9px; background: none; border: 0; box-shadow: none; }
  #board-colors [data-theme-option] { display: grid; grid-template-rows: 46px auto; gap: 7px; justify-items: center; height: auto; min-width: 0; padding: 3px; background: none; border: 0; box-shadow: none; color: var(--muted); font-size: 12px; }
  #board-colors [data-theme-option]::before {
    content: ""; display: block; width: 100%; height: 46px; border-radius: 8px; background-color: var(--paper);
    background-image: linear-gradient(to right, var(--mini-line),var(--mini-line)),linear-gradient(to right, var(--mini-line),var(--mini-line)),linear-gradient(90deg,var(--mini-rail) 26%,transparent 26%);
    background-repeat: no-repeat; background-position: 62% 35%, 52% 55%, center; background-size: 44% 4px, 34% 3px, 100% 100%;
    --mini-rail: rgb(152 152 156 / 20%); --mini-line: rgb(142 142 148 / 68%); box-shadow: inset 0 0 0 1px var(--board-rule);
  }
  #board-colors [data-theme-option=light]::before { background-color: #fafafa; }
  #board-colors [data-theme-option=dark]::before { background-color: #262629; }
  #board-colors [data-theme-option=system]::before { background: linear-gradient(120deg,#fafafa 50%,#262629 50%); }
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
  .mw-board-strip { display: flex; width: fit-content; margin: 34px 0 0; }
  .mw-board-strip span { display: flex; gap: 4px; margin-left: 14px; }
  .mw-board-strip i { width: 23px; height: 23px; border-radius: 7px; box-shadow: inset 0 0 0 1px var(--board-rule); }
  .mw-board-strip i:nth-child(6) { margin-left: 8px; }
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
    .mw-board-strip i { width: clamp(12px,4vw,22px); height: 21px; border-radius: 5px; }
    .mw-board-strip span { margin-left: 6px; gap: 3px; }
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
`;

import { SKILL_CARD_STYLES } from "../styles/skill-cards.js";

/** The roster and editor share the same portrait. Only a new role starts with an empty silhouette. */
export const ROLE_CREATION_STYLES = SKILL_CARD_STYLES + `
  [data-character-skills-section] { container: kit / inline-size; }
  [data-character-skills-list] { grid-template-columns: repeat(auto-fit,minmax(min(160px,100%),1fr)); margin-top: 12px; gap: 10px; }
  [data-character-skills-list] .skill-tile input { position: absolute; inset: 0; margin: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  [data-character-skills-list] .skill-face { padding: 14px; min-height: 166px; gap: 6px; }
  [data-character-skills-list] .skill-face__top { margin: 0; }
  [data-character-skills-list] .skill-face > strong { font-size: 15px; }
  [data-character-skills-list] .skill-face > small { -webkit-line-clamp: 2; }
  [data-character-skill-chips]:not(:empty) { margin-bottom: 12px; }
  .roles-portrait { display: block; flex: none; width: 72px; height: auto; color: var(--ink); fill: none; }
  .roles-first { padding: clamp(20px,4vh,56px) 12px clamp(40px,7vh,80px); text-align: center; }
  .roles-first .roles-first-lines { display: block; width: min(218px,70%); height: auto; color: var(--ink); opacity: .75; margin: 0 auto 18px; }
  .roles-first h2 { margin: 0; font-size: clamp(20px,2vw,26px); font-weight: 400; letter-spacing: .06em; text-wrap: balance; }
  .roles-first p { margin: 14px auto 28px; font-size: 14px; line-height: 1.8; color: var(--ink-soft); text-wrap: pretty; }
  .roles-first .roles-inline { justify-content: center; }
  .roles-first .mw-btn { min-height: 36px; padding-inline: 16px; }
  .roles-row .settings-record-title { position: relative; }
  .roles-row .settings-record-title > div { min-width: 0; }
  .roles-name, .roles-library summary, .roles-choices button, .roles-detail-nav button.roles-link {
    appearance: none; background: transparent; border: none; font: inherit; color: inherit; cursor: pointer; padding: 0;
    display: inline-flex; align-items: center; gap: 8px; min-width: 0; text-align: start;
  }
  .roles-row .settings-record-title .roles-name { font-size: 15px; font-weight: var(--weight-control); overflow-wrap: anywhere; }
  .roles-name::after { content: ""; position: absolute; inset: 0; }
  .roles-name svg, .roles-library summary svg { flex: none; color: var(--muted); width: 14px; height: 14px; }
  .roles-name svg { opacity: 0; }
  .roles-name:is(:hover,:focus-visible) svg { opacity: 1; }
  .roles-name:focus-visible, .roles-choices button:focus-visible, .roles-library summary:focus-visible,
  .roles-detail-nav button:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; border-radius: 6px; }
  .roles-library summary { min-height: 36px; color: var(--muted); font-size: 13px; }
  .roles-library summary::-webkit-details-marker { display: none; }
  .roles-library summary:hover { color: var(--ink); }
  .roles-library[open] summary svg { transform: rotate(180deg); }
  .roles-roster { display: grid; grid-template-columns: minmax(0, 1fr); }
  .roles-index { min-width: 0; }
  .roles-study { display: none; }
  .roles-preference { padding-top: 8px; border-top: 1px solid var(--line); }
  .roles-preference .mw-select { max-width: min(42cqi, 244px); }
  .roles-page .roles-library summary { display: flex; width: 100%; padding-block: 12px; font-size: 14px; color: var(--ink-soft); justify-content: space-between; }
  .roles-page .roles-library summary:hover { color: var(--ink); }
  .roles-index .roles-row:last-child { border-bottom: none; }
  .roles-index .roles-row .settings-record-title { flex: 1 1 10rem; }
  .roles-index .settings-record-title .roles-name { letter-spacing: .035em; }
  @container plugin-stage (min-width: 540px) {
    .roles-roster {
      grid-template-columns: 44% minmax(0,1fr); gap: 6%; align-items: center;
      min-height: clamp(230px,34vh,310px); margin: 8px 0 24px;
    }
    .roles-study {
      display: grid; place-items: center; position: sticky; top: 12vh; align-self: start; margin-block: clamp(10px,17vh - 15cqi,46px) 0;
      overflow: clip; mask-image: linear-gradient(to right,transparent,black 14%);
      pointer-events: none; padding-block: 4px;
    }
    .roles-study .roles-portrait { width: 112%; margin-inline-start: 5%; overflow: visible; }
    .roles-index .settings-record-title .roles-portrait { display: none; }
    .roles-index .roles-row { padding: 15px 0; min-height: 78px; gap: 6px 10px; }
    .roles-index .roles-row .settings-record-title .roles-name { color: var(--ink-soft); font-size: clamp(17px,2.8cqi,21px); font-weight: 400; line-height: 1.5; }
    .roles-index .roles-row.is-previewed .settings-record-title .roles-name { color: var(--ink); font-weight: var(--weight-control); }
    .roles-index .roles-row .settings-record-title p { margin-top: 5px; color: var(--muted); }
    .roles-index .settings-record-title::before {
      content: ""; position: absolute; width: 22px; height: 1px; background: var(--ink);
      inset-inline-start: -34px; top: .95em; opacity: 0; transform: scaleX(.25); transform-origin: right;
    }
    .roles-index .is-previewed .settings-record-title::before { opacity: .8; transform: none; }
    .roles-index .roles-row__acts .mw-btn { color: var(--muted); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .roles-study svg { animation: roles-study var(--dur-arrive) var(--ease-quint); }
    .roles-index .settings-record-title::before { transition: transform var(--dur-move) var(--ease-quint), opacity var(--dur-move); }
    .roles-index .roles-name svg { transition: opacity var(--dur-hover); }
    @keyframes roles-study { from { opacity: .62; transform: translateX(-6px); } }
  }

  .roles-drawer .roles-dsec { flex: none; }
  .roles-detail[hidden], .roles-source, .roles-follow:empty, .roles-drawer .roles-title-field:read-only + .roles-pen svg { display: none; }
  .roles-drawer :is([data-character-skills-list],[data-character-actions-list]) .mw-check-row {
    align-items: start; padding: 12px 0; line-height: 1.5; font-size: 14px; overflow-wrap: anywhere;
  }
  .roles-drawer :is([data-character-skills-list],[data-character-actions-list]) .mw-check-row + .mw-check-row { border-top: 1px solid var(--line); }
  .roles-drawer .roles-description { display: block; margin-top: 4px; font-size: 12px; color: var(--muted); line-height: 1.7; }

  .roles-drawer[data-role-view=compose] .roles-source { display: contents; }
  .roles-follow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; min-height: 34px; font-size: 13px; color: var(--muted); }
  .roles-follow[data-character-tools-state] { margin-top: 24px; }
  .roles-drawer .roles-follow:not(:empty) + .roles-choices { margin-top: 6px; }
  .roles-follow .mw-btn { margin-left: auto; }
  .roles-drawer .roles-follow .settings-state { font-size: 12px; }
  .roles-receipt[hidden], .roles-credits :empty, .roles-receipt p:empty { display: none; }
  /* Keep the settings column and its insets. Only the middle of the editor scrolls. */
  .settings-content > .roles-page:has(> .roles-drawer:not([hidden])) { height: 100%; min-height: 220px; }
  .roles-page > .roles-list:has(+ .roles-drawer:not([hidden])) { display: none; }
  .roles-drawer { container: role-editor / size; height: 100%; min-width: 0; }
  .roles-picker-editor { height: min(680px, 100dvh - 96px); padding: 16px 20px; }
  .roles-drawer[data-role-view] .roles-drawer__head {
    justify-content: start; align-items: center; gap: 8px; padding: 0 0 12px;
  }
  .roles-drawer[data-role-view] .roles-drawer__foot {
    padding: 12px 0 0; min-height: 52px; align-items: center; justify-content: space-between; border: none;
  }
  .roles-opening { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; overflow-wrap: anywhere; }
  .roles-opening h2 { font-size: 24px; line-height: 1.3; font-weight: var(--weight-title); margin: 0; }
  .roles-opening span { font-size: 13px; color: var(--muted); }
  .roles-opening span:empty { display: none; }
  .roles-drawer[data-role-view] .roles-impact { flex: 1 1 10rem; flex-wrap: wrap; align-items: center; gap: 8px 16px; color: var(--muted); font-size: 13px; text-wrap: pretty; }
  .roles-drawer[data-role-view] .roles-drawer__foot > .mw-btn { min-height: 40px; padding-inline: 20px; margin-left: auto; }
  .roles-drawer[data-role-view] .roles-drawer__foot > .mw-btn:disabled { opacity: .55; }
  .roles-drawer[data-role-view] .roles-drawer__foot kbd { margin-inline-start: 8px; font: inherit; opacity: .78; padding: 0; background: none; color: inherit; border: none; box-shadow: none; }
  .roles-drawer[data-role-view] .roles-drawer__foot .roles-btns { width: auto; justify-content: flex-end; }
  .roles-drawer[data-role-view] .roles-ask { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .roles-drawer[data-role-view] .roles-ask__body { margin: 0; }
  .roles-drawer .roles-hint:empty { display: none; }
  .roles-drawer[data-role-view] .roles-drawer__body {
    padding: 16px 6px clamp(16px,5cqb,40px); gap: clamp(14px,3cqb,40px);
    align-items: center; overscroll-behavior: contain; overflow-x: hidden;
  }
  .roles-drawer[data-role-view] [data-character-portrait] {
    flex: none; width: min(90cqi,52cqb,478px); margin-top: auto; pointer-events: none;
  }
  [data-character-portrait] .roles-portrait { width: 100%; height: auto; overflow: visible; }
  [data-character-portrait].is-blank { opacity: .34; }
  .roles-drawer[data-role-view] .roles-script {
    display: flex; flex-direction: column; gap: 14px; flex: none; margin-bottom: auto; width: min(100%,600px);
  }
  .roles-drawer[data-role-view] .roles-dsec { gap: 12px; }
  .roles-drawer[data-role-view] .roles-compose {
    grid-template-columns: minmax(0,1fr); text-align: center; gap: 0;
  }
  .roles-drawer[data-role-view] .roles-dsec[aria-labelledby] > .roles-dsec__head, .roles-drawer[data-role-view] [data-character-title-field] .roles-field__k {
    position: absolute; width: 1px; height: 1px; min-height: 0; overflow: hidden; clip-path: inset(50%);
  }
  .roles-drawer[data-role-view] .roles-compose .roles-field { cursor: text; }
  .roles-drawer[data-role-view] .roles-compose textarea.mw-textarea {
    display: block; min-width: 0; min-height: 0; height: auto; padding: 0; margin: 0; border: none;
    background: transparent; color: var(--ink-soft); font: inherit; font-size: 17px; line-height: 1.9; text-align: inherit;
    border-radius: 0; box-shadow: none; outline: none; overflow-wrap: anywhere;
  }
  .roles-drawer[data-role-view] .roles-compose .mw-textarea::placeholder { color: var(--muted); opacity: .84; }
  .roles-drawer[data-role-view] .roles-compose [data-character-title-field] {
    display: flex; align-items: center; justify-content: center; margin-bottom: clamp(12px,2.2cqb,24px);
  }
  .roles-drawer[data-role-view] .roles-compose textarea.roles-title-field, .roles-receipt h3 {
    color: var(--ink); width: auto; min-width: 1.5em; max-width: calc(100% - 52px);
    font-size: clamp(28px,3cqi,42px); letter-spacing: .09em; font-weight: 400; line-height: 1.55;
  }
  .roles-drawer[data-role-view] .roles-compose .mw-textarea:focus { box-shadow: 0 1px var(--line); }
  .roles-drawer[data-role-view] .roles-compose textarea.roles-title-field:placeholder-shown { text-align: start; }
  .roles-drawer[data-role-view] .roles-compose textarea:not(:focus):hover { box-shadow: 0 1px var(--line); }
  .roles-drawer[data-role-view] [data-character-title-field]::before, .roles-pen { content: ""; width: 26px; flex: none; }
  .roles-pen { display: flex; justify-content: end; color: var(--muted); opacity: 0; }
  .roles-pen svg { width: 14px; height: 14px; }
  [data-character-title-field]:hover:not(:focus-within) .roles-pen { opacity: .85; }
  .roles-drawer[data-role-view].is-long .roles-compose textarea[data-character-instructions],
  .roles-compose .roles-follow:not(:empty) + .roles-brief textarea[data-character-instructions] { text-align: start; }
  .roles-choices { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: clamp(24px,5cqb,66px); }
  .roles-choices::before { content: ""; order: 1; width: 1px; height: 14px; background: var(--line); }
  .roles-choices button:last-child { order: 2; }
  .roles-drawer .roles-choices button { padding: 6px 12px; min-height: 36px; font-size: 13px; color: var(--muted); border-radius: var(--r-row); }
  .roles-choices button:hover { background: var(--surface-soft); color: var(--ink); }
  .roles-choices button span { overflow-wrap: anywhere; }
  .roles-choices button.is-set { color: var(--ink); }
  .roles-choices button.is-set[data-roles-drawer=skills] svg:last-child { display: none; }
  .roles-choices svg { flex: none; width: 16px; height: 16px; }
  .roles-choices button svg:last-child { width: 12px; height: 12px; }
  .roles-receipt { text-align: center; overflow-wrap: anywhere; }
  .roles-receipt :is(h3,p) { white-space: pre-wrap; }
  .roles-receipt h3 { margin: 0 auto; max-width: 100%; width: fit-content; }
  .roles-receipt p { margin: 16px 0 0; color: var(--ink-soft); font-size: 17px; line-height: 1.9; }
  .roles-drawer.is-long .roles-receipt p { text-align: start; }
  .roles-credits { display: flex; justify-content: center; align-items: baseline; flex-wrap: wrap; row-gap: 6px; font-size: 13px; color: var(--muted); white-space: normal; }
  .roles-credits span { margin-top: 24px; }
  .roles-credits span:not(:empty) + span:not(:empty)::before { content: "·"; margin-inline: 14px; }
  .roles-detail { flex: none; }
  .roles-mini { margin: 0 0 18px; font-size: 15px; color: var(--muted); letter-spacing: .04em; overflow-wrap: anywhere; }
  .roles-detail-nav { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 8px; }
  .roles-detail-nav h3 { margin: 0; font-size: 17px; font-weight: var(--weight-title); outline: none; }
  .roles-detail-nav button.roles-link { min-height: 36px; color: var(--ink); font-size: 14px; font-weight: var(--weight-control); }
  .roles-detail-nav button.roles-link:hover { text-decoration: underline; }
  .roles-drawer[data-role-view] [data-character-tools-section] > .mw-check-row { display: none; }
  .roles-drawer[data-role-view] .roles-scope { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 0; }
  .roles-drawer[data-role-view] .roles-scope h4 { font-size: 14px; margin: 0; font-weight: var(--weight-control); }
  .roles-scope .mw-toggle-group { display: inline-flex; max-width: 100%; }
  .roles-scope button.mw-toggle { min-height: 32px; white-space: normal; line-height: 1.4; }
  .roles-drawer[data-role-view] .roles-inline { padding-top: 12px; border-top: 1px solid var(--line); justify-content: space-between; }
  .roles-drawer[data-role-view] .roles-inline :is(button,a) { font-size: 12px; color: var(--muted); }
  .roles-drawer[data-role-view] .mw-field__hint { margin: 0; line-height: 1.65; text-wrap: pretty; }
  .roles-drawer[data-role-view] .mw-field__hint:empty { display: none; }
  @container role-editor (min-width: 660px) and (min-height: 521px) {
    .roles-drawer:is([data-role-view=compose],[data-role-view=skills],[data-role-view=tools]) .roles-drawer__body {
      flex-direction: row; justify-content: center; align-items: start; gap: min(2.5cqi,48px); padding-block: 24px;
    }
    .roles-drawer:is([data-role-view=compose],[data-role-view=skills],[data-role-view=tools]) [data-character-portrait] {
      --role-width: min(38cqi,76cqb);
      position: sticky; top: calc(50% - var(--role-width) * 225 / 720); width: var(--role-width); margin-block: auto;
    }
    .roles-drawer:is([data-role-view=compose],[data-role-view=skills],[data-role-view=tools]) .roles-script {
      width: 51cqi; margin: auto 0;
    }
    .roles-drawer[data-role-view=compose] .roles-compose { text-align: start; }
    .roles-drawer[data-role-view=compose] .roles-compose [data-character-title-field] { justify-content: start; }
    .roles-drawer[data-role-view=compose] [data-character-title-field]::before { display: none; }
    .roles-drawer[data-role-view=compose] .roles-brief { padding-bottom: 4px; }
    .roles-drawer[data-role-view=compose] .roles-choices { justify-content: start; margin-inline-start: -12px; }
    .roles-drawer[data-role-view=compose] .roles-compose textarea[data-character-instructions] { min-height: 3.8em; }
    .roles-drawer[data-role-view=skills] .roles-script { height: 100%; }
    .roles-drawer[data-role-view=skills] [data-character-skills-section] { display: flex; flex-direction: column; min-height: 240px; flex: 1; }
    .roles-drawer[data-role-view=skills] [data-character-skills-list] { overflow-y: auto; min-height: 8em; padding-inline: 3px; margin-inline: -3px; }
    .roles-drawer[data-role-view=skills] [data-character-skill-search] { flex: none; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .roles-drawer:not([hidden]) { animation: roles-open var(--dur-move) var(--ease-standard); }
    .roles-drawer[data-role-view] [data-character-portrait].is-blank svg { animation: roles-ink var(--dur-arrive) var(--ease-quint); }
    .roles-drawer:is([data-role-view=tools],[data-role-view=skills]) .roles-script > :not([hidden]),
    .roles-drawer[data-role-view=name] .roles-compose { animation: craft-rise var(--dur-arrive) var(--ease-quint); }
    .roles-drawer[data-role-view=compose] .roles-compose { animation: roles-write var(--dur-arrive) var(--ease-standard); }
    .roles-drawer[data-role-view=saved] .roles-receipt { animation: roles-reveal var(--dur-arrive) var(--ease-standard); }
    .roles-row.is-created .roles-portrait { animation: roles-settle var(--dur-arrive) var(--ease-quint); }
    [data-character-portrait] { transition: opacity var(--dur-arrive) var(--ease-standard); }
    .roles-drawer[data-role-view] [data-character-portrait].is-blank .roles-strands { animation: roles-trace var(--dur-moment) var(--ease-quint); }
    .roles-choices button, .roles-pen { transition: opacity var(--dur-hover), color var(--dur-hover), background var(--dur-hover); }
    @keyframes roles-ink { from { transform: translateX(-2%); } }
    @keyframes roles-open { from { opacity: 0; } }
    @keyframes roles-write { from { opacity: 0; transform: translateX(16px); } }
    @keyframes roles-reveal { from { opacity: 0; transform: translateY(12px); } }
    @keyframes roles-settle { from { opacity: 0; transform: translateX(10px) scale(1.45); } }
    @keyframes roles-trace { from { opacity: .2; transform: translateX(-32px); } }
  }
  @container role-editor (width < 660px) or (height < 521px) {
    .roles-drawer[data-role-view=compose] [data-character-portrait] { width: min(75cqi,38cqb,310px); }
    .roles-drawer[data-role-view]:is(.is-long,[data-role-view=skills],[data-role-view=tools]) [data-character-portrait] { width: min(60cqi,18cqb,170px); }
    .roles-drawer[data-role-view] .roles-mini { text-align: center; }
    .roles-drawer[data-role-view] .roles-compose textarea.mw-textarea[data-character-instructions] { font-size: 16px; }
  }
  @container role-editor (max-width: 620px) {
    .roles-drawer[data-role-view] .roles-drawer__foot:has(.roles-where) { flex-wrap: wrap; }
    .roles-drawer[data-role-view] .roles-impact:has(.roles-where) { flex: 1 1 100%; }
    .roles-where .mw-toggle { min-height: 32px; }
    .roles-where .mw-toggle-group { width: auto; max-width: 100%; }
  }
  @container role-editor (max-width: 520px) {
    .roles-opening h2 { font-size: 20px; }
    .roles-drawer[data-role-view] .roles-drawer__foot { flex-wrap: nowrap; gap: 12px; }
    .roles-drawer[data-role-view] .roles-impact { font-size: 12px; }
    .roles-drawer[data-role-view] .roles-drawer__foot kbd { display: none; }
    .roles-drawer[data-role-view] .roles-drawer__foot > .mw-btn { padding-inline: 12px; max-width: 52%; white-space: normal; line-height: 1.5; }
    .roles-drawer[data-role-view] .roles-compose textarea.roles-title-field, .roles-receipt h3 { font-size: 24px; }
    .roles-choices { gap: 6px; }
    .roles-drawer .roles-choices button { padding-inline: 6px; gap: 6px; }
    .roles-choices button svg:last-child { display: none; }
    .roles-scope .mw-toggle-group { width: 100%; }
    .roles-scope button.mw-toggle { flex: 1 1 auto; padding-inline: 8px; }
  }
  @container role-editor (max-width: 375px) {
    .roles-drawer[data-role-view] .roles-compose textarea.roles-title-field { font-size: 22px; letter-spacing: .04em; }
  }
  @container role-editor (max-height: 580px) {
    .roles-drawer[data-role-view] .roles-drawer__head, .roles-drawer[data-role-view] .roles-drawer__foot { min-height: 44px; padding-block: 2px; }
    .roles-drawer[data-role-view=name] [data-character-portrait], .roles-drawer[data-role-view=saved] [data-character-portrait] { width: min(70cqi,40cqb); }
    .roles-drawer[data-role-view] .roles-drawer__body { gap: 12px; padding-block: 8px; }
    .roles-choices { margin-top: 12px; }
  }
  @media (pointer: coarse) {
    .roles-drawer[data-role-view] [data-character-back] { min-height: 44px; min-width: 44px; }
    .roles-drawer[data-role-view] .roles-drawer__foot > .mw-btn { min-height: 44px; }
    .roles-choices button, .roles-scope button.mw-toggle, .roles-detail-nav button, .roles-first .mw-btn { min-height: 44px; }
    .roles-name svg { opacity: .7; }
  }
`;

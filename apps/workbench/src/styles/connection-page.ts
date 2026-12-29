/** 设置 › 外部连接 (settings-connection-lines.ts): lines of plain words on the page's own ground, no boxes and no table. */
export const CONNECTION_PAGE_STYLES = `
  .connection-page { max-width: 46rem; container: connections / inline-size; }
  .connection-page [data-network-doc] > span { display: inline-flex; align-items: center; gap: 4px; }
  .connection-page [data-network-doc] svg { width: 13px; height: 13px; }
  .connection-page [data-connectors-list] > .mw-settings-section { margin: 0 0 24px; }
  :is(.connection-says, .settings-plugin-slot) :is(.mw-setting-row__control, .mw-object-row__action) { max-width: min(300px, 50cqi); }
  :is(.connection-says, .settings-plugin-slot) .mw-select { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  :is(.settings-plugin-slot, .connection-choice) .mw-object-row__copy > :is(strong, span) { white-space: normal; overflow-wrap: anywhere; }
  .settings-plugin-slot .mw-object-row__action { flex-wrap: wrap; justify-content: flex-end; padding-block: 8px; }
  .settings-plugin-slot .mw-select-picker { width: auto; max-width: 100%; }
  .settings-plugin-slot [data-plugin-slot-result][data-tone="success"] { padding: 6px 0 8px 44px; border: 0; background: none; }
  .settings-plugin-slot [data-plugin-slot-result][data-tone="success"] > p { color: var(--muted); font-size: 12px; }
  .connection-unavailable, .connection-box [data-box-count] { font-size: 12px; color: var(--muted); }
  .connection-lines { list-style: none; margin: 0; padding: 0; display: grid; }
  .connection-line { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; column-gap: 12px; align-items: center; padding: 12px 0; }
  .connection-line + .connection-line { border-top: 1px solid var(--line); }
  .connection-line__mark { position: relative; display: grid; place-items: center; }
  .connection-line__mark .settings-connector-mark + * { position: absolute; right: -5px; bottom: -4px; background: var(--page); border-radius: 50%; }
  .connection-line__copy { min-width: 0; }
  .connection-line__name { display: flex; align-items: baseline; gap: 8px; margin: 0; line-height: 1.4; font-size: 13px; }
  .connection-line__name strong { flex: none; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-control); }
  .connection-line__name span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
  .connection-line__words { margin: 2px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; text-wrap: pretty; overflow-wrap: anywhere; }
  .connection-line.is-needed .connection-line__words { color: var(--ink); }
  .connection-line__side { display: flex; align-items: center; gap: 6px; height: 22px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  /* On a line a button is one of its words' height; the page's 40px floor is for the forms in the dialogs. */
  .connection-page .connection-line__side .mw-btn.mw-btn--sm, .connection-page .connection-line__side .connection-line__more.mw-btn { min-height: 30px; height: 30px; }
  .connection-line[aria-busy="true"] .connection-line__words { opacity: .6; }

  /* Placed under its button by the anchored menu program, which sets where it starts and how tall it may be. */
  .connection-more[popover] { position: fixed; inset: auto; margin: 0; overflow-y: auto; width: min(300px, calc(100vw - 32px)); white-space: normal; }
  .connection-more__facts { display: grid; gap: 6px; margin: 0 0 6px; padding: 8px 10px 10px; border-bottom: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); font-size: 13px; line-height: 1.55; }
  .connection-more__facts > div { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 10px; }
  .connection-more__facts dt { color: var(--muted); }
  .connection-more__facts dd { margin: 0; overflow-wrap: anywhere; }
  .connection-more__remove { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 10px; overflow-wrap: anywhere; }
  .connection-more__remove p { margin: 0 0 6px; color: var(--muted); font-size: 13px; line-height: 1.65; }
  .connection-more__answers { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
  .connection-more__answers > :first-child { margin-right: auto; }

  .connection-say { margin: 0; font-size: 15px; line-height: 1.9; text-wrap: pretty; }
  .connection-say--quiet { color: var(--muted); font-size: 13px; }
  .connection-say.is-needed { display: flex; align-items: baseline; gap: 8px; }
  .connection-say.is-needed > span { min-width: 0; }
  .connection-say .mw-select-picker { display: inline-block; width: auto; margin: 0 2px; vertical-align: baseline; }
  .connection-page .connection-say .mw-select-picker .mw-select-picker__trigger { width: auto; min-height: 28px; height: 28px; padding-block: 0; padding-inline: 10px 26px; font-size: inherit; line-height: 1.5; }
  .connection-say select.mw-select:not([hidden]) { display: inline-block; width: auto; height: 28px; min-height: 28px; margin: 0 2px; padding-block: 0; font-size: inherit; }
  .connection-say__key { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; max-width: 360px; margin: 6px 0 4px; }
  .connection-say__key[hidden] { display: none; }
  .connection-say__key p { grid-column: 1 / -1; margin: 0; overflow-wrap: anywhere; }
  .connection-say__key .mw-input { min-width: 0; }
  .connection-say__result { margin: 2px 0 6px; color: var(--muted); font-size: 13px; }

  .connection-box .mw-list-toolbar { position: sticky; top: 0; z-index: 1; margin: 0; padding: 6px 0; background: var(--page); }
  /* Sticky offsets in the settings scroll area start inside its top padding. */
  :is(.settings-stage, .project-preferences-page) .connection-box .mw-list-toolbar { top: -36px; }
  @media (max-width: 760px) {
    :is(.settings-stage, .project-preferences-page) .connection-box .mw-list-toolbar { top: -24px; }
  }
  .connection-box:has([data-box-filter][hidden]) .mw-list-toolbar { position: static; }
  .connection-box .mw-list-toolbar__search { flex: 1 1 0; }
  .connection-box [data-box-filter]:empty { display: none; }
  .connection-box [data-box-filter] .mw-select-picker { width: auto; max-width: 42cqi; }
  .connection-box [data-box-filter] .mw-select-picker__trigger { min-width: 112px; }
  .connection-box__search.mw-input-group { padding: 0 2px 0 12px; }
  .connection-box__search.mw-input-group > .mw-input { flex: 1; font-size: 13px; }
  .connection-box__search > .mw-input:placeholder-shown + [data-box-clear] { display: none; }
  .connection-box__search > [data-box-clear] { border: none; background: none; box-shadow: none; color: var(--muted); }
  @media (min-width: 721px) and (pointer: fine) {
    .connection-page .mw-btn.mw-btn--sm:is([data-box-add], [data-box-back], [data-box-reset]),
    .connection-page .settings-plugin-slot .mw-btn.mw-btn--sm, .connection-page .connection-box__search.mw-input-group,
    .connection-page .connection-box__search > :is(.mw-input, [data-box-clear]) { height: 32px; min-height: 32px; }
  }
  .connection-box__below { margin: 10px 0 0; color: var(--muted); font-size: 13px; line-height: 1.75; overflow-wrap: anywhere; }
  .connection-category h3 { margin: 20px 0 2px; color: var(--muted); font-size: 12px; line-height: 1.5; font-weight: var(--weight-control); }
  .connection-category:first-child h3 { margin-top: 12px; }
  .connection-choice { position: relative; scroll-margin-block-start: 60px; }
  .connection-choice:not(:has(~ .connection-choice:not([hidden]))) { border-bottom: none; }
  .connection-choice:is(:hover, :focus-within) { background: var(--nav-hover); border-radius: 8px; }
  .connection-choice .mw-object-row__action { grid-area: 1 / 2; min-height: 0; margin: 0 0 0 10px; }
  .connection-choice [data-box-pick].mw-btn { position: static; flex-direction: row-reverse; gap: 10px; padding: 0; border: none; background: none; box-shadow: none; color: var(--ink-soft); font-size: 12px; font-weight: 400; scroll-margin-block-start: 72px; }
  .connection-choice [data-box-pick] svg { color: var(--faint); width: 14px; height: 14px; }
  /* Both a press transform and dark-mode brightness create a containing block, shrinking the hit target to the label. */
  .connection-page .connection-choice .mw-btn[data-box-pick]:is(:hover, :active, :focus) { transform: none; filter: none; background: none; }
  .connection-choice:has([data-box-pick]:active) { background: var(--nav-press); }
  .connection-choice [data-box-pick]::after { content: ""; position: absolute; inset: 0; border-radius: 8px; }
  .connection-page .connection-choice [data-box-pick]:focus-visible { outline: none; }
  .connection-choice [data-box-pick]:focus-visible::after { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  :is(.connection-choice, .settings-plugin-slot, .connection-line__mark) .settings-connector-mark { width: 32px; height: 32px; border-radius: 8px; padding: 6px; }
  .connection-box__mcp { display: grid; margin-top: 10px; }
  .connection-box__mcp > [data-protocol] { display: grid; gap: 10px; }
  .connection-box__header { display: flex; gap: 6px; }
  .connection-box__header > :first-child { flex: 1; min-width: 0; }
  .connection-box__header > :last-child { flex: 1.4; min-width: 0; }
  .connection-box__go { display: flex; align-items: center; gap: 12px; min-height: 32px; }
  .connection-box__go [data-box-trying]:not([hidden]) { display: flex; align-items: center; gap: 8px; }
  .connection-flow { display: grid; gap: 8px; margin-top: 18px; scroll-margin-block-start: 124px; }
  .connection-flow > h2 { margin: 0; font-size: 17px; font-weight: 600; }
  .connection-flow > h2:focus { outline: none; }
  .connection-flow > p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
  .connection-flow[hidden], .connection-box__header[hidden], .connection-box__mcp[hidden] { display: none; }
  .connection-detail { width: min(680px, calc(100vw - 32px)); }

  @container connections (max-width: 570px) {
    .connection-line { column-gap: 8px; }
    .connection-line__mark { grid-area: 1 / 1 / 3 / 2; align-self: start; }
    .connection-choice .mw-object-row__main { gap: 8px; }
    .connection-choice [data-box-pick].mw-btn { gap: 4px; }
    .connection-box [data-box-filter] .mw-select-picker__trigger { min-width: 0; }
    /* The words take the whole width under the name and its button. */
    .connection-line__copy { display: contents; }
    .connection-line__name { grid-area: 1 / 2; min-width: 0; }
    .connection-line__side { grid-area: 1 / 3; }
    .connection-line__words { grid-area: 2 / 2 / auto / -1; margin-top: 6px; }
  }
  @container connections (max-width: 440px) {
    .connection-page [data-connectors-list] > .mw-settings-section { margin-bottom: 16px; }
    .connection-page .mw-settings-section__head { margin-bottom: 2px; }
    .connection-says .mw-setting-row__copy { flex-basis: 42%; }
    .connection-says .mw-setting-row { gap: 8px; padding-block: 5px; }
    .settings-plugin-slot .mw-object-row__action { grid-area: 1 / 2; margin: 0 0 0 8px; }
    .settings-plugin-slot [data-plugin-slot-result][data-tone="success"] { padding-left: 0; }
    .settings-plugin-slot .mw-object-row__action:has(select) { grid-area: 2 / 1 / 3 / -1; max-width: 100%; justify-content: flex-start; margin: 0; padding-block: 0 8px; }
  }
  @container connections (max-width: 310px) {
    .settings-plugin-slot .mw-object-row__action { grid-area: 2 / 1 / 3 / -1; max-width: 100%; justify-content: flex-start; margin: 0; padding-block: 0 8px; }
    .connection-box .mw-list-toolbar__search { flex-basis: 100%; }
  }
  @media (pointer: coarse) {
    .connection-page .connection-line__side .mw-btn.mw-btn--sm, .connection-page .connection-line__side .connection-line__more.mw-btn { min-height: 44px; height: 44px; }
  }
  @media (pointer: coarse) and (max-width: 720px) { .connection-line.is-needed .connection-line__words { margin-top: 14px; } }
  @media (max-width: 480px) { .connection-box__header { flex-direction: column; } }
`;

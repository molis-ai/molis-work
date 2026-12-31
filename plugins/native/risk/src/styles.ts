/** One reading column in the compact pane, a shared baseline for log and links on the stage. */
export const RISK_STYLES = `
.rk {
  position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere;
  padding-block: 0 44px; padding-inline: var(--mw-page-insets, max(clamp(16px, 4cqi, 36px), 50% - 427px));
  color: var(--ink); background: var(--paper); scroll-padding-block: 64px 24px;
}
.rk [hidden] { display: none !important; }
.rk-loading { margin-block: 24px; }
.rk :is(.rk-h, .rk-label, .rk-muted) { margin: 0; color: var(--muted); }
.rk .rk-muted { font-size: 13px; line-height: 1.7; white-space: pre-wrap; }
.rk .rk-label { font-size: 13px; }
.rk .rk-h { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: var(--weight-title); }
.rk-h small, .rk-log time { font-size: 12.5px; font-weight: var(--weight-body); font-variant-numeric: tabular-nums; color: var(--muted); }
.rk .mw-btn--ghost { color: var(--muted); }
.rk .mw-btn--ghost:not(.mw-btn--icon-only) { border-color: transparent; box-shadow: none; }
.rk .mw-btn--ghost:hover { color: var(--ink); }
.rk .mw-menu { max-width: min(360px, 100vw - 24px); }
.rk .mw-menu .mw-menu__item { overflow-wrap: anywhere; white-space: normal; }
.rk-overview { padding-block-start: 14px; }
.rk .rk-head {
  margin-bottom: 14px;
  h1 { font-size: 20px; }
  .mw-page-head__views { padding-block: 4px; }
  [data-rk-act="search"] { display: none; }
}
.rk-filters, .rk-combined {
  display: flex; align-items: center; margin-inline: auto -7px; gap: 2px; min-width: 0;
  > .mw-btn { flex-direction: row-reverse; padding-inline: 7px; gap: 4px; max-width: 120px; }
  .mw-btn [data-slot="button-label"] { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  .mw-btn svg { flex: none; width: 12px; height: 12px; }
  .mw-btn.rk-applied { color: var(--accent-strong); }
  .rk-label { font-size: 12px; padding: 8px 10px 2px; }
}
.rk-combined { display: none; }
.rk-group, .rk-closed { margin-block: 0 20px; }
.rk-group .rk-h { padding-block: 4px 10px; font-size: 13px; }
.rk-group .mw-status { font: inherit; color: inherit; }
.rk-list, .rk-log, .rk-links, .rk-found { margin: 0; padding: 0; list-style: none; }
.rk-row {
  display: grid; grid-template-columns: minmax(0, 1fr) 96px minmax(0, 12%);
  align-items: center; gap: 6px 14px; padding-block: 11px; min-height: 54px; border-top: 1px solid var(--line);
  cursor: pointer; font-size: 15px; line-height: 1.6; color: var(--ink-soft); scroll-margin: 10px;
  > strong { color: var(--ink); font-weight: var(--weight-title); }
  &:hover { background: var(--nav-hover); color: var(--ink); }
  &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  &[data-dimmed] > strong { color: var(--muted); }
}
.rk-row:lang(en) { grid-template-columns: minmax(0, 1fr) 118px minmax(0, 13%); }
.rk-more { padding-block: 12px; text-align: center; }
.rk-owner, .rk-score { display: inline-flex; align-items: center; gap: 8px; min-width: 0; color: var(--muted); font-size: 13px; }
.rk-owner { gap: 6px; }
.rk-owner svg { width: 14px; height: 14px; flex: none; }
.rk-score strong { font-weight: var(--weight-control); }
.rk .rk-bar, .rk-bar nav, .rk-tools, .rk-actions, .rk-sec__head, .rk-review__line, .rk-review-time, .rk-pop > header {
  display: flex; align-items: center; gap: 7px;
}
.rk .rk-bar {
  justify-content: space-between; min-height: 60px; position: sticky; inset-block-start: 0; z-index: 3; background: var(--paper);
  --control-h: var(--compact-h); margin-inline-start: -10px;
  nav { gap: 2px; }
  .mw-btn:not(.mw-btn--link) { min-height: var(--compact-h); }
  .rk-divider { margin-inline: 4px; height: 14px; border-inline-start: 1px solid var(--line); }
  #rk-jump-button { padding-inline: 5px; font-variant-numeric: tabular-nums; }
}
.rk-two {
  display: grid; padding-block-start: 16px; align-items: start;
  grid-template-columns: minmax(0, 1fr) clamp(202px, 31.5%, 245px); column-gap: clamp(34px, 6.25%, 56px);
  > * { min-width: 0; }
}
.rk-summary h1, .rk-form h1 { font-size: clamp(24px, 3.72cqi, 28px); margin: 0; font-weight: var(--weight-title); line-height: 1.45; text-wrap: pretty; }
.rk-summary header p { margin: 11px 0 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
.rk-prose { margin: 0; font-size: 16.5px; line-height: 1.82; white-space: pre-wrap; text-wrap: pretty; color: var(--ink); }
.rk-story {
  margin-top: 22px;
  h2 { margin: 24px 0 6px; font-weight: var(--weight-title); font-size: 15px; line-height: 1.6; }
  > .mw-btn { margin-block-start: 16px; margin-inline-start: -10px; }
}
.rk-follow { padding-block-start: 2px; }
.rk-facts {
  display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
  > div { display: grid; width: 100%; grid-template-columns: 58px minmax(0, 1fr); align-items: center; justify-items: start; min-height: var(--compact-h); }
  > div > span:first-child { color: var(--muted); font-size: 13px; }
  .mw-btn, .rk-owner, .mw-status { font-size: 14px; color: var(--ink); min-width: 0; }
  .mw-btn { justify-content: flex-start; text-align: start; white-space: normal; height: auto; padding-inline: 0; }
  .mw-btn svg { flex: none; }
  .mw-status--progress { color: var(--tone-progress); }
  > button { appearance: none; border: 0; background: transparent; padding: 0; text-align: start; cursor: pointer; border-radius: var(--r-row); }
  > button:hover { background: var(--nav-hover); }
  .rk-score { margin-block-start: 6px; gap: 16px; font-size: 14px; line-height: 1.7; }
  .rk-score > span:last-child { display: grid; }
  .rk-score small { color: var(--muted); font-size: 12.5px; }
}
.rk .rk-status-btn { gap: 5px; }
.rk-status-btn > svg { width: 12px; height: 12px; }
.rk :is(.rk-facts, output) .rk-score {
  strong { font-weight: var(--weight-title); }
  &[data-level="high"] strong { color: var(--tone-blocked); }
  &[data-level="medium"] strong { color: var(--tone-attention); }
}
.rk-related { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: inherit; }
.rk-two .rk-sec { min-width: 0; margin-block-start: 26px; padding-block-start: 15px; border-top: 1px solid var(--line); }
.rk-sec__head {
  justify-content: space-between; min-height: var(--compact-h); margin-block-end: 5px;
  > .mw-btn { padding-inline: 0; }
  > .mw-btn--icon-only { margin-inline-end: -6px; }
  > .mw-directory-views { margin-inline-start: -12px; }
}
.rk .mw-directory-views .mw-toggle { font-size: 14px; padding-inline: 12px; }
.rk-log > li {
  display: grid; grid-template-columns: 83px minmax(0, 1fr); gap: 12px; align-items: baseline; padding-block: 9px;
  white-space: pre-wrap; font-size: 14px; line-height: 1.75; color: var(--ink);
}
.rk-quote { display: block; padding-inline-start: 8px; border-inline-start: 2px solid var(--line); color: var(--muted); }
/* The host surface needs 280px. Below that plus one control the unlink button gets its own line. */
.rk-link { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: flex-end; column-gap: 4px; }
.rk-link__slot { flex: 1 0 min(280px, 100%); min-width: 0; min-height: 40px; }
.rk-link [data-rk-act="unlink"] { margin-block-start: 8px; color: var(--muted); }
.rk-review { display: grid; gap: 8px; padding-top: 7px; }
.rk-review__line { flex-wrap: wrap; color: var(--ink); }
.rk-review__line > svg { width: 15px; height: 15px; }
.rk-review-at { font-size: 14px; font-weight: var(--weight-title); }
.rk-result { min-width: 0; padding-block-start: 8px; }
.rk-result .rk-prose { font-size: 14px; }
.rk-result__head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.rk-form { max-width: 680px; margin-inline: auto; }
.rk-form h1 { margin-block: 10px 22px; font-size: 23px; }
.rk-fields { display: grid; gap: 18px; margin: 0; padding: 0; border: none; min-width: 0; }
.rk-form__row {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; gap: 12px; align-items: end;
  output { display: flex; align-items: center; min-height: 34px; }
  .mw-toggle-group { width: 100%; height: auto; }
  .mw-toggle { flex: 1; min-width: var(--compact-h); min-height: var(--compact-h); padding-inline: 4px; }
}
.rk :is(.rk-form, .rk-pop) {
  .mw-field { gap: 7px; }
  .mw-field:has(.mw-field__hint) {
    display: grid; grid-template-columns: auto 1fr; align-items: baseline;
    .mw-field__hint { grid-area: 1 / 2; }
    :is(.mw-input, .mw-textarea) { grid-column: 1 / -1; }
  }
  .mw-field__label { font-size: 13px; }
  .mw-input, .mw-textarea { width: 100%; font-size: 15px; line-height: 1.7; height: auto; padding: 7px 10px; }
  .mw-textarea { min-height: 82px; }
  [name="title"] { font-size: 17px; font-weight: var(--weight-title); }
}
.rk dialog.rk-pop {
  width: min(440px, 100% - 20px); max-height: calc(100dvh - 24px); padding: 20px 22px; overflow: auto; overscroll-behavior: contain;
  > header { justify-content: space-between; margin-bottom: 10px; }
  h2 { margin: 0; font-size: 18px; }
  form, .rk-fields { display: grid; gap: 15px; }
  .rk-review-form, .rk-review-form .rk-fields { gap: 10px; }
  [data-rk-problem] { margin-block: 10px 0; font-size: 14px; color: var(--tone-blocked); }
  .rk-actions { justify-content: flex-end; }
  .mw-directory-views { justify-content: space-between; width: 100%; gap: 4px; overflow: visible; flex-wrap: wrap; height: auto; }
  .mw-directory-views .mw-toggle { padding-inline: 1px; font-size: 13px; }
  .rk-calendar { width: 100%; }
  .rk-calendar .mw-calendar__day:disabled { color: var(--faint); background: transparent; cursor: default; }
  .rk-review-time { justify-content: space-between; }
  .rk-review-time input { width: 88px; font-variant-numeric: tabular-nums; text-align: center; }
}
.rk-found { margin-top: 10px; max-height: 300px; overflow: auto; }
.rk-found:empty { display: none; }
.rk-found__item { display: flex; align-items: center; min-height: 44px; padding: 4px 8px; border-radius: var(--r-row); cursor: pointer; }
.rk-found__item:hover { background: var(--nav-hover); }
.rk-found__item:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
.rk-found__item[aria-disabled=true] { cursor: default; background: transparent; }
.rk-found__item strong { display: block; font-weight: var(--weight-control); }
.rk-found__item small { display: block; color: var(--muted); font-size: var(--type-note-size); }

/* The side slot keeps its quick edits, sticky progress field and expand action. */
[data-risk-side] .rk{padding:14px 16px 12px;overflow-wrap:anywhere;background:transparent}
[data-risk-side] .rk .mw-frame{min-height:100%;overflow:visible}
[data-risk-side] .mw-frame__action{display:flex;gap:2px}
[data-risk-side] .rk .mw-frame__footer{position:sticky;bottom:-12px;padding:10px 0 12px;border:0;background:var(--paper)}
[data-risk-side] .rk-note{align-items:center;border:1px solid var(--control-border);border-radius:var(--r-composer);padding:4px 5px 4px 10px}
[data-risk-side] .rk-note .mw-textarea{border:0;background:transparent;box-shadow:none;padding:0}
[data-risk-side] .rk-note:focus-within{border-color:var(--control-ring)}
[data-risk-side] .rk .mw-frame__header .mw-frame__heading{flex:1;min-width:8ch}
[data-risk-side] .rk .mw-frame__heading h2{white-space:normal;line-height:1.45;font-size:1.35em;overflow-wrap:anywhere}
.rk .mw-frame{height:auto;background:transparent}
.rk .mw-frame__header{padding:8px 0 16px;align-items:center}
.rk .mw-frame__panel{overflow:visible;padding:0}
[data-risk-side] .rk .mw-frame__header{padding:0 0 12px;gap:8px;flex-wrap:wrap}

.rk-note { display: flex; gap: 8px; }
.rk-note textarea { flex: 1; min-width: 0; max-height: 130px; }
.rk-compact .rk-prose { font-size: 14px; }
.rk-compact .rk-log { margin-top: 4px; }
.rk-chead { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 12px 0; }
.rk-shortcuts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(114px, 100%), 1fr)); gap: 10px;
  padding-block: 14px; border-block: 1px solid var(--line); margin-bottom: 14px; align-items: center;
  > .rk-sec { grid-column: 1 / -1; }
  .mw-btn--ghost { justify-content: flex-start; padding-inline: 0; white-space: normal; text-align: start; overflow-wrap: anywhere; min-width: 0; }
}
.rk-schedule:empty { display: none; }
@container plugin-stage (max-width: 679px) {
  .rk-two { display: flex; flex-direction: column; align-items: stretch; padding-top: 9px; }
  .rk-summary, .rk-follow, .rk-related { display: contents; }
  .rk-summary header { order: -2; }
  .rk-summary header p:not([data-closed]) { display: none; }
  .rk-summary h1 { font-size: 23px; }
  .rk .rk-facts {
    order: -1; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 4px 18px; margin-top: 10px;
    > div { width: auto; max-width: 100%; display: flex; }
    > div > span:first-child { display: none; }
    .rk-score { margin: 0; gap: 8px; font-size: 13px; }
    .rk-score > span:last-child { display: flex; flex-wrap: wrap; gap: 0 7px; }
    .mw-severity-grid { --severity-cell: 5px; --severity-gap: 2px; --severity-corner: 1px; }
    > button { display: flex; align-items: center; min-height: var(--compact-h); }
  }
  .rk-story { margin-top: 17px; }
  .rk-log > li { grid-template-columns: 74px minmax(0, 1fr); gap: 8px; }
  .rk-two .rk-sec { margin-top: 21px; padding-top: 14px; }
  .rk .rk-bar { min-height: 56px; }
}
@container plugin-stage (max-width: 620px) {
  .rk .rk-bar :is([data-rk-act="back"], [data-rk-act="edit"]) {
    width: var(--compact-h); padding: 0;
    [data-slot="button-label"] { display: none; }
  }
  .rk .rk-bar { margin-inline-start: -6px; }
  .rk-bar nav, .rk-tools { gap: 1px; }
  .rk-divider { display: none; }
  .rk .rk-head .mw-page-head__actions { flex: none; }
  .rk .rk-head [data-rk-act="search"] { display: inline-flex; }
  .rk .rk-head .mw-page-head__search { display: none; }
  .rk-overview[data-search] .rk-head {
    .mw-page-head__actions { display: contents; }
    .mw-page-head__search { display: flex; flex-basis: 100%; order: 1; }
    .mw-page-head__views { order: 2; }
  }
  .rk-filters { display: none; }
  .rk-combined { display: flex; }
  .rk-form__row { grid-template-columns: minmax(0, 1fr) auto; }
  .rk-form__row > :first-child { grid-column: 1 / -1; }
}
@container plugin-stage (max-width: 539px) {
  .rk .rk-facts > :last-child { width: 100%; }
  .rk-list .rk-row { grid-template-columns: 96px minmax(0, 1fr); padding-block: 12px; }
  .rk-list .rk-row:lang(en) { grid-template-columns: 118px minmax(0, 1fr); }
  .rk-row > strong { grid-column: 1 / -1; }
  .rk .rk-head .mw-directory-views .mw-toggle { padding-inline: 8px; }
  .rk .rk-head .mw-page-head__views > .mw-directory-views { margin-inline-start: -8px; }
  .rk dialog.rk-pop { padding: 15px 16px; }
}
@container plugin-stage (max-width: 360px) {
  .rk .rk-bar { gap: 0; }
  .rk .rk-head { gap: 5px; }
  .rk .rk-head .mw-page-head__actions { gap: 0; }
  .rk-form__row { grid-template-columns: minmax(0, 1fr); }
  .rk .rk-head .mw-page-head__views { gap: 4px; }
  .rk .rk-head .mw-directory-views .mw-toggle { font-size: 13px; }
}
@media (pointer: coarse) {
  .rk .rk-bar nav > [data-rk-act="jump"] { min-width: 44px; }
  @container plugin-stage (max-width: 360px) {
    .rk .rk-bar nav > [data-rk-act="jump"] { display: none; }
  }
  .rk :is(.rk-bar, .rk-head, .rk-pop) .mw-btn--primary {
    /* Retain the 44px target, with a compact face. */
    box-shadow: none; border: 0; background: none; position: relative; isolation: isolate;
    &::before { content: ""; position: absolute; z-index: -1; inset: calc(50% - 14px) 0; background: var(--action); border-radius: var(--r-control); }
    &:is(:hover, :active):not(:disabled) { background: none; box-shadow: none; &::before { background: var(--action-hover); } }
  }
}
`;

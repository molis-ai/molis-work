/**
 * The stage switches between the full directory and the open article at every width.
 */
const F = "body.immersive-workbench .feed-workbench.plugin-stage-shell[data-feed-stage-shell]";

export const FEED_STYLES = `
${F} { container: feed-workbench / size; height: 100%; padding: 0; overflow: hidden; }
/* Focus ring */
.feed-workbench :is(button:not(.mw-select), summary, select:not(.mw-select), input:not(.mw-input), textarea:not(.mw-textarea)):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

${F} {
  & .feed-source-controls { display: flex; min-width: 0; align-items: center; gap: 4px; }
  & .feed-source-menu { position: static; min-width: 0; max-width: 14em; }
  & .feed-source-actions { display: flex; flex: none; align-items: center; gap: 4px; }
  & .feed-source-actions .mw-btn:not([data-mw-help-auto]) { width: var(--compact-h); height: var(--compact-h); min-height: var(--compact-h); color: var(--muted); }
  & .feed-source-actions .mw-btn:hover { color: var(--ink); }
  /* The platform's 「帮助」 button lands here (data-help-slot) and keeps its label: same height as the icon buttons, its own width. */
  & .feed-source-actions [data-mw-help-auto] { height: var(--compact-h); min-height: var(--compact-h); color: var(--muted); }
  & .feed-source-actions svg { width: 16px; height: 16px; }

  /* The source menu: one row that names what the list is showing. */
  & .feed-scope { display: grid; grid-template-columns: 18px minmax(0, 1fr) 16px; align-items: center; gap: 8px; min-height: 32px; padding: 4px 6px; border-radius: var(--r-control); background: none; list-style: none; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
  & .feed-scope::-webkit-details-marker { display: none; }
  & .feed-scope:hover, & .feed-source-menu[open] > .feed-scope { background: var(--nav-hover); }
  & .feed-scope-icon { display: grid; place-items: center; color: var(--accent-strong); }
  & .feed-scope-icon svg, & .feed-scope-caret svg { width: 16px; height: 16px; }
  & .feed-scope-caret { color: var(--muted); transition: transform var(--dur-move) var(--ease-quint); }
  & .feed-source-menu[open] .feed-scope-caret { transform: rotate(180deg); }
  & .feed-scope-copy { display: grid; min-width: 0; }
  & .feed-scope-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); line-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  & .feed-source-rail {
    position: absolute; right: 0; width: min(340px, 100%); top: calc(100% + 6px); z-index: 30; display: flex; flex-direction: column; gap: 4px;
    max-height: min(460px, 64cqb, 70dvh); overflow: auto; overscroll-behavior: contain; padding: 8px;
    border-radius: 12px; background: var(--popover, var(--paper)); box-shadow: var(--lift-3);
    animation: craft-drop var(--dur-move) var(--ease-quint) both;
  }
  & .feed-source-rail > header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 4px 8px 8px; }
  & .feed-source-rail > header > span { font-size: 12px; color: var(--muted); }
  & .feed-source-rail > header .mw-btn { min-height: 28px; font-size: 12px; }
  & .feed-source-rail > nav { display: flex; flex-direction: column; gap: 4px; }
  & .feed-rail-label { color: var(--muted); font-size: 12px; padding: 12px 8px 4px; }
  & .feed-source-nav { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 48px; padding: 8px; border: 0; border-radius: 8px; color: var(--ink-soft); background: none; text-align: left; cursor: pointer; width: 100%; font: inherit; }
  & .feed-source-nav:hover { background: var(--nav-hover); }
  & .feed-source-nav.is-selected { background: var(--nav-active); color: var(--ink); }
  & .feed-source-nav-icon { display: grid; place-items: center; color: var(--muted); }
  & .feed-source-nav-icon svg { width: 16px; height: 16px; }
  & .feed-source-nav strong { display: block; font-size: 13px; font-weight: var(--weight-control, 500); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & .feed-source-nav small { display: flex; align-items: center; gap: 4px; margin-top: 4px; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & .feed-source-nav small svg { flex: none; width: 12px; height: 12px; }
  & .feed-source-nav small.is-ready svg { color: var(--tone-done, var(--green)); }
  & .feed-source-nav small.is-attention { color: var(--tone-attention, var(--amber)); }
  & .feed-source-nav em { font-style: normal; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

  /* One source: its messages, settings and capture rules are three tabs under the menu. */
  & .feed-source-tabs { display: flex; gap: 16px; flex-wrap: wrap; }
  & .feed-source-tabs button { border: 0; border-bottom: 2px solid transparent; background: none; padding: 8px 0; margin-bottom: -1px; font: inherit; font-size: 12px; color: var(--muted); cursor: pointer; }
  & .feed-source-tabs button[aria-current] { color: var(--ink); border-bottom-color: var(--ink); }

  /* Two full-page views. The shared stage keeps the list in place while the article is open. */
  & .feed-list > [data-feed-page] { align-self: center; }
  & .feed-list .mw-page-head__actions { max-width: 100%; flex-wrap: wrap; }
  @container mw-page-head (min-width: 600px) {
    & .feed-list .mw-page-head__search { inline-size: 202px; }
  }
  & .feed-filter-panel { top: calc(100% + 6px); width: min(360px, 100%); }
  & :is(.feed-filter-control, .feed-directory-toolbar) { position: static; }
  & .feed-stage-rows { display: flex; flex-direction: column; gap: 0; }
  & .mw-stage-item { width: 100%; min-width: 0; border: 0; }
  & .feed-stage-item-line { display: block; }
  & .feed-list .mw-stage-entry {
    display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; gap: 3px; width: 100%; min-height: 58px; height: auto; padding: 9px 8px;
    border: 0; border-radius: var(--r-row); background: none; box-shadow: none; text-align: start; cursor: pointer;
  }
  & .feed-list .mw-stage-entry:hover { background: var(--nav-hover); }
  & .feed-list .mw-stage-entry:is(.is-selected, .is-open, [aria-expanded="true"]) { background: var(--nav-active); }
  & .feed-entry-meta { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 16px; }
  & .feed-entry-meta .feed-entry-provider { display: grid; place-items: center; width: 14px; height: 14px; flex: none; color: var(--muted); }
  & .feed-entry-meta .feed-entry-provider svg { width: 14px; height: 14px; }
  & .feed-list .mw-stage-entry .mw-entry-source { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12px; }
  & .feed-list .mw-stage-entry .feed-entry-meta time { display: block; flex: none; margin-inline-start: auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  & .feed-list .mw-stage-entry .mw-stage-leading { display: block; min-width: 0; padding-inline-start: 32px; overflow: visible; }
  & .feed-entry-copy { display: block; min-width: 0; }
  & .feed-list .mw-stage-entry .feed-entry-copy strong {
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: normal;
    font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.5; color: var(--ink); text-wrap: pretty; overflow-wrap: anywhere;
  }
  & .mw-stage-entry[data-feed-entry-read="read"] .feed-entry-copy strong { color: var(--ink-soft); font-weight: 400; }
  /* The state on the source line: what became of a handled message in words, a message still in Feed by its read ring alone
     (the words stay for screen readers). All quiet: nothing here is the person's turn. */
  & .feed-list .mw-stage-entry .mw-entry-status { display: inline-flex; flex: none; align-items: center; gap: 4px; min-height: 0; padding: 0; font-size: 12px; color: var(--muted); }
  & .feed-list .mw-stage-entry .feed-entry-read [data-feed-read-state] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  & .feed-list-empty.mw-empty { display: grid; justify-items: center; gap: 8px; margin: 32px auto 0; padding: 24px 16px; max-width: 30em; text-align: center; color: var(--muted); background: transparent; }
  & .feed-list-empty.mw-empty > svg { width: 20px; height: 20px; color: var(--faint, var(--muted)); stroke-width: 1.6; }
  & .feed-list-empty.mw-empty > strong { font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.5; letter-spacing: 0; color: var(--ink); }
  & .feed-list-empty.mw-empty > .mw-btn { margin: 4px 0 0; }
  /* The article occupies the same area as the list. */
  & .feed-stage-detail { position: relative; display: flex; flex-direction: column; min-height: 0; flex: 1; overflow: hidden; }
  & .plugin-stage-workspace .feed-stage-item-detail {
    flex: 1; min-height: 0; margin: 0; padding: 0 24px 56px; overflow: auto; overscroll-behavior: contain; scroll-padding-top: 72px;
    border-radius: 0; background: transparent; animation: none;
  }
  & .feed-reader-bar {
    --control-h: var(--compact-h); --control-pad-x: 9px;
    position: sticky; top: 0; z-index: 4; display: flex; align-items: center; gap: 8px; padding-block: 12px 10px;
    background: var(--paper); border-bottom: 1px solid transparent; transition: border-color var(--dur-move) var(--ease-quint);
  }
  & [data-scrolled] .feed-reader-bar { border-bottom-color: var(--line); }
  & .feed-stage-item-detail > .feed-reader-bar { max-width: var(--measure-reading); margin-inline: auto; }
  & .feed-reader-bar .feed-reader-back { display: inline-flex; width: auto; height: auto; min-width: 32px; margin-inline-start: -8px; padding-inline: 6px; gap: 4px; color: var(--muted); }
  & .feed-reader-actions { display: flex; flex: none; align-items: center; margin-inline-start: auto; gap: 6px; }
  & .feed-reader-bar :is(.mw-btn, .mw-reading-index__toggle) { min-height: var(--compact-h); }
  & .feed-reader-bar .mw-btn--icon-only { width: var(--compact-h); min-width: var(--compact-h); }
  & .feed-reader-actions > .mw-btn { gap: 4px; font-size: 13px; white-space: normal; }
  & .feed-reader-actions > .mw-btn svg, & .feed-reader-back svg { transform: none; width: 16px; height: 16px; flex: none; }
  & .feed-reader-more > summary, & .feed-receipt > summary { list-style: none; cursor: pointer; }
  & :is(.feed-reader-more,.feed-receipt) > summary::-webkit-details-marker { display: none; }
  & .feed-reader-more[open] > summary { background: var(--nav-active); }
  & .feed-reader-more .mw-menu {
    position: absolute; z-index: 2; inset: 100% 0 auto auto; min-width: min(190px, 100%); width: max-content; max-width: 100%; max-height: calc(100cqh - 80px);
    overflow: auto; overscroll-behavior: contain;
  }
  & .feed-reader-more .mw-menu__item { display: flex; align-items: center; gap: 9px; padding-block: 6px; white-space: normal; overflow-wrap: anywhere; }
  & .feed-reader-bar .feed-reader-status { position: absolute; top: 100%; right: 0; max-width: 100%; padding: 6px 10px; margin: 0; background: var(--paper); color: var(--danger); font-size: 13px; overflow-wrap: anywhere; }

  /* The shared chapter list opens immediately after Back. Keep its popup inside the reading column. */
  & .feed-reader-bar .mw-heading-index:not([hidden]) { position: static; transform: none; width: auto; flex: 0 1 auto; min-width: 32px; padding: 0; }
  & .feed-reader-bar .mw-reading-index__toggle { gap: 5px; max-width: 100%; width: fit-content; padding-inline: 6px; color: var(--muted); }
  & .feed-reader-bar .mw-reading-index__toggle:hover { background: var(--nav-hover); }
  & .feed-reader-bar .mw-reading-index__marks { display: none; }
  & .feed-stage-item-detail:not([data-scrolled]) .mw-reading-index__chapter { display: none; }
  & .feed-stage-item-detail:not([data-scrolled]) .mw-reading-index__toggle::before { content: attr(aria-label); }
  & .feed-reader-bar .mw-reading-index__chapter { display: block; min-width: 0; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
  & .feed-reader-bar .mw-reading-index__toggle > svg { display: block; flex: none; width: 15px; height: 15px; }
  & .feed-reader-bar .mw-reading-index__list:not([hidden]) { inset: 100% auto auto 0; transform: none; width: min(312px, 100%); max-height: min(460px, 100cqh - 80px); }
  /* The article sits on the page at the reading measure: no card, frame or shadow of its own (UXP-06). */
  & .feed-stage-item-detail .feed-reader { width: 100%; max-width: var(--measure-reading); margin: 0;
    margin-inline: auto clamp(0px, 100cqi - var(--mw-page-center, 50cqi) - var(--measure-reading)/2 - 24px, 100% - var(--measure-reading)); padding: 0; animation: craft-rise var(--dur-arrive) var(--ease-quint) both; }

  & .feed-stage-item-detail .feed-reader-head { width: 100%; padding: 19px 0 0; margin: 0; border: 0; overflow-wrap: anywhere; }
  & .feed-stage-item-detail .feed-reader-head h1 { margin: 0 0 6px; font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.42; letter-spacing: 0; text-wrap: pretty; color: var(--ink); }
  & .feed-stage-item-detail .feed-detail-meta { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; margin: 0 0 20px; font-size: 13px; color: var(--muted); }
  & .feed-detail-meta :is(a,.mw-btn--link,summary,span) { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; min-height: 30px; padding: 0; font: inherit; white-space: normal; text-align: start; overflow-wrap: anywhere; }
  & .feed-detail-meta :is(a,.mw-btn--link) { color: var(--accent-strong); text-decoration: none; }
  & .feed-detail-meta :is(a,.mw-btn--link,summary):hover { text-decoration: underline; text-underline-offset: 3px; }
  & .feed-detail-meta svg { width: 14px; height: 14px; flex: none; }
  & .feed-receipt summary { color: var(--tone-done, var(--green)); }
  & .feed-receipt summary svg:last-child, & .feed-receipt[data-feed-receipt="archived"] summary { color: var(--muted); }
  & .feed-receipt p { position: absolute; inset: 100% 0 auto auto; z-index: 1; width: min(320px, 100%); margin: 0; padding: 12px; line-height: 1.6; }
  & .feed-stage-item-detail .feed-reader-head > p { margin: 0 0 1em; font-size: 16px; line-height: 1.76; color: var(--ink); }

  /* Body: prose at reading size. */
  & .feed-stage-item-detail .feed-detail-body { margin: 0; padding: 0; border: 0; max-width: none; max-height: none; overflow: visible; }
  & .feed-stage-item-detail .feed-rich-content { font-size: 16px; line-height: 1.76; color: var(--ink); overflow-wrap: anywhere; text-wrap: pretty; }
  & .feed-stage-item-detail .feed-rich-content :is(p, ul, ol) { margin: 0 0 .85em; }
  & .feed-stage-item-detail .feed-rich-content > :first-child { margin-top: 0; }
  & .feed-stage-item-detail .feed-rich-content > :last-child { margin-bottom: 0; }
  & .feed-stage-item-detail .feed-rich-content :is(h1, h2, h3, h4) { margin: 1.45em 0 .48em; color: var(--ink); font-weight: var(--weight-title, 600); line-height: 1.5; letter-spacing: 0; }
  & .feed-stage-item-detail .feed-rich-content :is(h1, h2) { font-size: 1.16em; }
  & .feed-stage-item-detail .feed-rich-content :is(h3, h4) { font-size: 1.05em; }
  & .feed-stage-item-detail .feed-rich-content blockquote { margin: 1.5em 0; padding: 4px 0 4px 16px; border-left: 2px solid var(--accent); font-size: 13px; color: var(--ink); }
  & .feed-stage-item-detail .feed-rich-content a { color: var(--accent-strong); text-underline-offset: 3px; }
  & .feed-stage-item-detail .feed-rich-content :is(code, pre) { font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; border-radius: 6px; background: var(--surface-soft); }
  & .feed-stage-item-detail .feed-rich-content code { padding: 1px 4px; }
  & .feed-stage-item-detail .feed-rich-content pre { padding: 12px 16px; overflow: auto; line-height: 1.6; }
  & .feed-stage-item-detail .feed-rich-content pre code { padding: 0; background: none; }
  & .feed-stage-item-detail .feed-rich-content img { max-width: 100%; height: auto; border-radius: 8px; }
  & .feed-stage-item-detail .feed-detail-tags { display: flex; flex-wrap: wrap; gap: 6px 12px; margin: 18px 0 0; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  & .feed-stage-item-detail .feed-materials { margin: 24px 0 0; border-radius: var(--r-card); background: var(--surface-soft); }

  & .feed-stage-detail:has(> [data-feed-item-slot][hidden]) { flex: none; }
  & .feed-stage-workspace > .feed-reader-empty { flex: 1; display: grid; place-content: center; justify-items: center; gap: 12px; padding: 32px; text-align: center; }
}

/* Source setup, settings and rules take the whole page. */
${F} > .feed-setup-panel { position: absolute; inset: 0; width: 100%; height: 100%; min-height: 0; padding: 0; overflow: hidden; }
${F}:is([data-feed-view="settings"], [data-feed-view="rules"], [data-feed-view="add"]) > :is(.feed-list, .feed-stage-workspace) { display: none; }
.feed-setup-panel .feed-task-dialog-shell { width:100%; height:100%; display:flex; flex-direction:column; min-height:0; }
/* The title, the body and the footer share one axis, the form measure (spec §2.2 同轴): each is padded to the same centred column. */
.feed-setup-panel { --feed-form-inline: var(--mw-form-insets, max(24px, 50% - 380px)); }
.feed-setup-panel .mw-form__header { padding-block:24px 12px; padding-inline:var(--feed-form-inline); border:0; display:flex; justify-content:space-between; flex:none; }
.feed-setup-panel .mw-form__header h2 { margin:0; font-weight: var(--weight-title, 600); font-size:17px; }
.feed-setup-panel .mw-form__header p { margin:8px 0 0; font-size:12px; line-height:1.6; color:var(--muted); }
.feed-setup-panel .mw-form__body { display:block; padding-block:12px 48px; padding-inline:var(--feed-form-inline); flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; }
.feed-setup-panel .mw-form__footer { flex:none; display:flex; justify-content:flex-end; gap:8px; padding-block:12px 36px; padding-inline:var(--feed-form-inline); border:0; }
.feed-setup-panel label { display:flex; flex-direction:column; gap:8px; margin:16px 0; font-size:12px; color:var(--ink-soft); }
.feed-setup-panel :is(input:not([type=checkbox]),textarea) { box-sizing:border-box; width:100%; min-height:36px; padding:8px 12px; background:var(--paper); border:1px solid var(--line-strong); border-radius:6px; color:var(--ink); font:inherit; font-size:13px; }
.feed-setup-panel input[readonly] { background:var(--rail); color:var(--muted); }
/* Same box as the text fields beside it; only background-color, so the trigger keeps its chevron image. */
.feed-setup-panel .mw-select-picker__trigger { box-sizing:border-box; width:100%; min-height:36px; padding:8px 32px 8px 12px; background-color:var(--paper); background-position:right 10px center; border:1px solid var(--line-strong); border-radius:6px; color:var(--ink); font:inherit; font-size:13px; }
.feed-setup-panel textarea { resize:vertical; line-height:1.65; }
.feed-setup-panel :is(label small,p) { color:var(--muted); line-height:1.65; font-size:12px; }
.feed-setup-panel .feed-task-extra { padding:16px 0; border-top:1px solid var(--line); margin:16px 0 0; }
.feed-setup-panel .feed-task-extra summary { cursor:pointer; font-size:13px; color:var(--ink); padding:4px 0; }
.feed-setup-panel .feed-rule-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:16px; }
.feed-setup-panel .feed-source-choice { display:grid; grid-template-columns:28px 1fr auto; align-items:center; gap:12px; width:100%; padding:16px 8px; border:0; border-bottom:1px solid var(--line); border-radius:0; background:transparent; color:var(--ink); text-align:left; cursor:pointer; }
.feed-setup-panel .feed-source-choice:hover { background:var(--nav-hover); }
.feed-setup-panel .feed-source-choice strong { font-size:15px; font-weight: var(--weight-control, 500); }
.feed-setup-panel .feed-source-choice small { font-size:12px; color:var(--muted); }
.feed-setup-panel .feed-source-choice svg { width:20px; height:20px; color:var(--muted); stroke-width: 1.6; }
.feed-setup-panel .feed-section-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.feed-setup-panel h3 { margin:0; font-size:15px; font-weight: var(--weight-title, 600); color:var(--ink); }
.feed-section-heading > span { font-size:11px; color:var(--muted); }
body.immersive-workbench .feed-workbench .feed-setup-panel .feed-capture-rule { display:flex; gap:12px; align-items:center; padding:16px 0; border-bottom:1px solid var(--line); }
body.immersive-workbench .feed-workbench .feed-capture-rule-copy { display:block; width:auto; flex:1; min-width:0; }
.feed-setup-panel .feed-capture-rule-copy strong { font-size:13px; font-weight: var(--weight-control, 500); }
.feed-setup-panel .feed-capture-rule-copy :is(p,small) { margin:4px 0; font-size:12px; line-height:1.6; color:var(--muted); }
body.immersive-workbench .feed-workbench .feed-capture-rule-actions { display:flex; flex-wrap:wrap; width:auto; flex:none; gap:8px; }
body.immersive-workbench .feed-workbench .feed-capture-rule-actions .mw-btn { width:auto; min-width:0; }
body.immersive-workbench .feed-workbench .feed-capture-rule-copy :is(strong,p,small) { white-space:normal; overflow-wrap:anywhere; }
.feed-setup-panel .feed-capture-rule-status { display:flex; align-items:flex-start; gap:4px; margin-top:4px; }
.feed-setup-panel .feed-capture-rule-status.mw-status--attention { white-space:normal; font-size:12px; line-height:1.5; }
.feed-setup-panel .feed-capture-rule-status-icon { display:inline-flex; flex:none; margin-top:2px; padding-block:0; margin-block-end:0; overflow:visible; color:var(--tone-attention,var(--amber)); }
.feed-setup-panel .feed-capture-rule-status-icon svg { width:14px; height:14px; }
.feed-setup-panel .feed-capture-rule-status [data-feed-rule-binding-status] { margin:0; }
body.immersive-workbench .feed-workbench .feed-setup-panel .feed-capture-rule[data-attention=true] { flex-wrap:wrap; margin-block:8px; padding:16px; border-bottom-color:transparent; border-radius:var(--r-card); background:var(--amber-soft); }
.feed-setup-panel .feed-capture-rule[data-attention=true] [data-feed-rule-binding-status] { color:var(--tone-attention,var(--amber)); font-weight:var(--weight-control,500); }
.feed-setup-panel .feed-capture-rule-rechoose { display:grid; gap:8px; flex:1 0 100%; padding-top:12px; border-top:1px solid color-mix(in srgb,var(--tone-attention,var(--amber)) 20%,transparent); }
.feed-setup-panel .feed-capture-rule-rechoose label { margin:0; }
.feed-setup-panel .feed-capture-rule-rechoose p { margin:0; font-size:12px; color:var(--muted); }
.feed-setup-panel .feed-capture-rule-rechoose-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; }
.feed-rule-composer { border-top:1px solid var(--line); margin-top:24px; padding-top:24px; }
.feed-rule-modes { display:flex; flex-wrap:wrap; gap:4px; padding:4px; width:fit-content; background:var(--control-fill); border-radius:7px; margin:16px 0; }
.feed-rule-modes button { font:inherit; font-size:12px; color:var(--muted); background:transparent; border:0; border-radius:5px; min-height:30px; padding:4px 12px; cursor:pointer; }
.feed-rule-modes button[aria-pressed=true] { color:var(--ink); background:var(--nav-active); }
.feed-rule-preview { padding:16px 0; border-block:1px solid var(--line); margin-top:24px; }
.feed-rule-preview > strong { font-size:12px; font-weight: var(--weight-control, 500); }
.feed-rule-preview-row { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:16px; padding:12px 0; font-size:12px; line-height:1.6; }
.feed-rule-preview-outcome { color:var(--muted); }
.feed-rule-preview-outcome[data-match=true] { color:var(--tone-done,var(--green)); }
.feed-rule-note { font-size:11px !important; }
[data-feed-rule-status][data-error=true] { color:var(--danger); }
@media (pointer: coarse) {
  .feed-source-tabs button, .feed-rule-modes button { min-height:44px; }
}

@container feed-workbench (max-width: 820px) {
  .feed-setup-panel { --feed-form-inline: 16px; }
  .feed-setup-panel .mw-form__header { padding-block: 16px 8px; }
  .feed-setup-panel .mw-form__body { padding-block: 12px 32px; }
  .feed-setup-panel .feed-source-choice { grid-template-columns: 24px minmax(0,1fr); }
  .feed-setup-panel .feed-source-choice small { grid-column: 2; }
  body.immersive-workbench .feed-workbench .feed-setup-panel .feed-capture-rule { align-items: stretch; flex-direction: column; gap: 12px; }
  .feed-setup-panel .feed-capture-rule-rechoose { flex: none; width: 100%; }
  .feed-setup-panel :is(.feed-capture-rule-actions, .feed-capture-rule-rechoose-actions) .mw-btn { min-height: var(--compact-h); }
}
@container feed-workbench (max-width: 680px) {
  ${F} .plugin-stage-workspace .feed-stage-item-detail { padding-inline: 16px; }
  ${F} .feed-reader-bar { padding-block: 10px 7px; }
  ${F} .feed-reader-bar .feed-reader-back { margin-inline-start: -6px; border-color: transparent; box-shadow: none; }
  ${F} .feed-reader-actions { gap: 4px; }
  ${F} .feed-stage-item-detail .feed-reader-head { padding-top: 13px; }
}
@container feed-workbench (max-width: 575px) {
  ${F} .plugin-stage-workspace .feed-stage-item-detail { padding-bottom: 44px; }
  ${F} .feed-reader-bar { gap: 4px; }
  ${F} .feed-reader-bar:has(.mw-heading-index:not([hidden])) .feed-reader-back-label { display: none; }
  ${F} .feed-reader-more { margin-inline-end: -6px; }
  ${F} .feed-stage-item-detail .feed-reader-head h1 { font-size: 22px; }
  ${F} .feed-stage-item-detail .feed-detail-meta { gap: 2px 11px; font-size: 12px; }
  ${F} .feed-list .mw-stage-entry { padding-inline: 2px; }
  ${F} .feed-list .feed-entry-meta { flex-wrap: wrap; gap: 2px 6px; }
  ${F} .feed-list .mw-stage-entry .mw-entry-source { max-width: calc(100% - 80px); }
  ${F} .feed-list .mw-stage-entry .mw-stage-leading { padding-inline-start: 30px; }
}
@container feed-workbench (max-width: 410px) {
  ${F} .feed-reader-bar .feed-reader-back { width: var(--control-h); min-width: var(--control-h); padding: 0; }
  ${F} .feed-reader-bar .feed-reader-back-label, ${F} .feed-reader-actions > .mw-btn svg { display: none; }
  ${F} .feed-reader-actions > .mw-btn { padding-inline: 8px; max-width: calc(100cqi - 182px); }
  ${F} .feed-reader-bar .mw-reading-index__chapter, ${F} .feed-stage-item-detail:not([data-scrolled]) .mw-reading-index__toggle::before { display: none; }
  ${F} .feed-reader-bar .mw-reading-index__marks { display: grid; max-height: 25px; padding: 2px; gap: 4px; }
  ${F} .feed-reader-bar .mw-reading-index__toggle > svg { display: none; }
}
@container feed-workbench (max-width: 368px) {
  ${F} .plugin-stage-workspace .feed-stage-item-detail { padding-inline: 12px; }
}
@container feed-workbench (max-height: 560px) {
  ${F} .feed-reader-bar { padding-block: 5px; }
}

@media (pointer: coarse) {
  ${F} .feed-scope { min-height: 48px; }
  ${F} .feed-source-nav { min-height: 52px; }
  ${F} .mw-directory-views .mw-toggle { min-height: 44px; }
  ${F} .feed-reader-bar :is(.mw-btn,summary,.mw-menu__item), ${F} .feed-attachments button, ${F} .feed-detail-meta :is(button,a,summary) { min-height: 44px; min-width: 44px; }
}

/* Feed base, filter panel, materials, rich content, connector cards and Source workbench styles (PEQ-08). */
.feed-directory-tools { display: grid; gap: 8px; }
.feed-directory-toolbar { min-width: 0; position: relative; display: flex; align-items: center; gap: 4px; }
.feed-filter-control { position: relative; overflow: visible; }
.feed-filter-trigger { width: var(--compact-h); height: var(--compact-h); min-height: var(--compact-h); padding: 0; border: 0; border-radius: 6px; color: var(--muted); background: none; display: grid; place-items: center; position: relative; cursor: pointer; }
.feed-filter-trigger:is(:hover, [aria-expanded="true"], .is-active) { color: var(--ink); background: var(--nav-active); }
.feed-filter-trigger > svg { width: 16px; height: 16px; }
.feed-filter-trigger > span { min-width: 14px; height: 14px; padding: 0 4px; border-radius: 7px; color: var(--action-ink); background: var(--action); display: grid; place-items: center; position: absolute; top: -4px; right: -4px; font-size: 11px; font-variant-numeric: tabular-nums; line-height: 1; box-shadow: var(--lift-1); }
.feed-filter-trigger > span[hidden] { display: none; }
.feed-filter-panel { position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; width: min(360px, calc(100vw - 48px)); max-height: min(320px, calc(100dvh - var(--feed-filter-top, 120px) - 8px)); margin: 0; padding: 12px; border: 0; border-radius: 10px; background: var(--paper); color: var(--ink); box-shadow: var(--lift-3); overflow: auto; overscroll-behavior: contain; }
.feed-filter-panel[hidden] { display: none; }
.feed-filter-panel > header { min-height: 28px; display: flex; align-items: center; gap: 8px; }
.feed-filter-panel > header strong { font-size: 12px; font-weight: var(--weight-control, 500); }
.feed-filter-panel > header .mw-btn { margin-left: auto; }
.feed-filter-section { padding-top: 8px; border-top: 1px solid var(--line); display: grid; gap: 4px; }
.feed-filter-section + .feed-filter-section { margin-top: 8px; }
.feed-filter-section > span { color: var(--faint); font-size: 11px; }
.feed-filter-options { min-width: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
.feed-filter-option { min-width: 0; min-height: 30px; padding: 0 8px; border: 0; border-radius: 6px; color: var(--muted); background: none; display: grid; grid-template-columns: minmax(0, 1fr) 12px; align-items: center; gap: 4px; font: inherit; font-size: 11px; text-align: left; cursor: pointer; }
.feed-filter-option:hover { color: var(--ink); background: var(--nav-hover); }
.feed-filter-option[aria-checked="true"] { color: var(--accent-strong); background: var(--accent-soft); }
.feed-filter-option span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.feed-filter-option svg { width: 12px; height: 12px; opacity: 0; }
.feed-filter-option[aria-checked="true"] svg { opacity: 1; }
@media (pointer: coarse) {
  .feed-filter-panel :is([data-feed-filter-reset], .feed-filter-option) { min-width: 44px; min-height: 44px; }
}
.feed-workbench .feed-list-empty { margin: 8px 4px; padding: 24px 12px; border-radius: 12px; color: var(--muted); background: none; display: grid; justify-items: center; gap: 8px; text-align: center; }
.feed-workbench .feed-list-empty[hidden] { display: none; }
.feed-workbench .feed-list-empty strong { color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); }
.feed-workbench .feed-list-empty p { margin: 0; font-size: 11px; line-height: 1.5; }
/* Share file, size and optional action columns. An explanation belongs under its file. */
.feed-attachments { margin-top: 17px; }
.feed-attachments ul { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(25%) auto; column-gap: 8px; margin: 0; padding: 0; list-style: none; }
.feed-attachment { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; align-items: center; min-width: 0; color: var(--muted); }
.feed-attachment .feed-attachment-name { grid-column: 1; grid-row: 1; justify-self: start; display: inline-flex; align-items: center; justify-content: flex-start; text-align: start; gap: 6px; max-width: 100%; min-width: 0; min-height: 34px; padding: 0; color: var(--muted); }
.feed-attachment .feed-attachment-name svg { width: 15px; height: 15px; flex: none; }
.feed-attachment-name strong { min-width: 0; font-size: 13px; font-weight: var(--weight-body, 400); line-height: 1.5; overflow-wrap: anywhere; white-space: pre-wrap; }
.feed-attachment button strong { text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); text-underline-offset: 3px; }
.feed-attachment button:hover strong { text-decoration-color: currentColor; }
.feed-attachment small { font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; line-height: 1.6; }
.feed-attachment small:empty { display: none; }
.feed-attachment-size { grid-column: 2; grid-row: 1; text-align: end; }
.feed-attachment [data-feed-attachment-note] { grid-column: 1 / -1; padding: 0 0 6px 21px; }
.feed-attachment [data-feed-attachment-action="ask"] { grid-column: 3; grid-row: 1; font-size: 13px; min-width: 44px; padding-inline: 8px; color: var(--muted); }
.feed-attachments[data-feed-main-files] .feed-attachment { background: var(--surface-soft); border-radius: var(--r-row); padding: 12px 16px; margin-block: 8px; }
.feed-attachments[data-feed-main-files] .feed-attachment-name { color: var(--ink); }
.feed-attachments[data-feed-main-files] .feed-attachment-name strong { font-size: 16px; font-weight: var(--weight-control, 500); }
@container feed-workbench (max-width: 520px) {
  .feed-attachments[data-feed-main-files] ul { grid-template-columns: minmax(0, 1fr) auto; }
  .feed-attachments[data-feed-main-files] .feed-attachment-name { grid-column: 1 / -1; justify-self: stretch; }
  .feed-attachments[data-feed-main-files] .feed-attachment-name strong { flex: 1; }
  .feed-attachments[data-feed-main-files] .feed-attachment-size { grid-column: 1; grid-row: 2; text-align: start; padding-inline-start: 21px; }
  .feed-attachments[data-feed-main-files] [data-feed-attachment-action="ask"] { grid-column: 2; grid-row: 2; }
}
.feed-body-omitted { margin: 10px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.feed-materials { max-width: 76ch; margin-top: 24px; border: 1px solid var(--line); border-radius: var(--r-card); }
.feed-materials > summary { display: flex; align-items: center; gap: 8px; padding: 12px; list-style: none; font-size: 12px; cursor: pointer; }
.feed-materials > summary::-webkit-details-marker { display: none; }
.feed-materials > summary svg { width: 14px; height: 14px; color: var(--muted); }
.feed-materials > summary small { margin-left: auto; color: var(--muted); }
.feed-materials[open] > summary > svg:last-child { transform: rotate(180deg); }
.feed-materials ul { margin: 0; padding: 0 12px; list-style: none; }
.feed-materials li { padding: 12px 4px; border-top: 1px solid color-mix(in srgb, var(--line) 64%, transparent); display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: start; gap: 8px; }
.feed-materials li > span { width: 22px; height: 22px; border-radius: 7px; color: var(--muted); background: color-mix(in srgb, var(--rail) 62%, transparent); display: grid; place-items: center; }
.feed-materials li svg { width: 12px; height: 12px; }
.feed-materials li div { min-width: 0; display: grid; gap: 4px; }
.feed-materials li strong { color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control, 500); }
.feed-materials li small { color: var(--faint); font-size: 11px; }
.feed-materials li p { margin: 4px 0 0; overflow: hidden; color: var(--muted); font-size: 11px; line-height: 1.5; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
.feed-materials .feed-material-empty { grid-template-columns: 22px minmax(0, 1fr); }
.feed-material-content { margin-top: 8px; color: var(--muted); font-size: 11px; }
.feed-material-content summary { color: var(--blue-dark); cursor: pointer; }
.feed-material-content > div { max-height: 320px; margin-top: 8px; padding: 12px; overflow: auto; border-radius: 8px; color: var(--ink-soft); background: color-mix(in srgb, var(--rail) 54%, transparent); font-size: 11px; line-height: 1.7; white-space: pre-wrap; }
.feed-material-unavailable { color: var(--danger) !important; }
.feed-rich-content table { width: 100%; max-width: 100%; margin: 1em 0 1.2em; border-collapse: collapse; display: block; overflow-x: auto; overscroll-behavior-inline: contain; font-size: 14px; line-height: 1.55; }
.feed-rich-content :is(th, td) { min-width: 6em; padding: 8px 12px 8px 0; border-bottom: 1px solid var(--line); text-align: start; vertical-align: top; }
.feed-rich-content th { color: var(--muted); font-size: 13px; font-weight: var(--weight-control, 500); }
.feed-rich-content details { margin: 1.35em 0; padding-block: 12px; border-block: 1px solid color-mix(in srgb, var(--line) 78%, transparent); }
.feed-rich-content summary { color: var(--ink); cursor: pointer; }
.feed-rich-content hr { margin: 1.8em 0; border: 0; border-top: 1px solid var(--line); }
.feed-source-list { display: grid; gap: 4px; }
.feed-source-empty { margin: 0; padding: 16px; border-radius: 10px; color: var(--muted); background: color-mix(in srgb, var(--rail) 48%, transparent); font-size: 11px; }
.feed-connector-card { min-width: 0; padding: 12px; border-radius: 12px; background: color-mix(in srgb, var(--rail) 52%, var(--paper)); display: grid; align-content: start; gap: 8px; }
.feed-connector-card > div:first-child { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.feed-connector-card strong { font-size: 12px; }
.feed-connector-card em { color: var(--blue-dark); font-size: 11px; font-style: normal; }
.feed-connector-card :is(> p, details p) { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.5; }
.feed-connector-card details { padding-top: 8px; border-top: 1px solid color-mix(in srgb, var(--line) 64%, transparent); display: grid; gap: 8px; }
.feed-connector-card summary { color: var(--muted); font-size: 11px; cursor: pointer; }
.feed-source-progress { position: sticky; bottom: 36px; margin: 0; padding: 8px 12px; border-radius: 8px; font-size: 11px; color: var(--tone-progress); background: var(--hue-blue-soft); }
.source-workbench { width: 100%; height: 100%; overflow: auto; overscroll-behavior: contain; }
.source-workbench:not([hidden]) { display: block; }
/* A source's own page: one column on the form measure, the header and every settings section on the same axis. */
.source-detail { margin-inline: var(--mw-form-insets, max(24px, 50% - 380px)); padding: 32px 0 72px; }
.source-detail-header { display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: start; gap: 12px; margin: 0 0 12px; }
.source-detail-mark { width: 40px; height: 40px; border-radius: var(--r-control, 10px); color: var(--ink-soft); background: var(--control-fill); display: grid; place-items: center; }
.source-detail-mark svg { width: 20px; height: 20px; stroke-width: 1.6; }
.source-detail-header small { color: var(--muted); font-size: 12px; }
.source-detail-header h1 { margin: 2px 0 0; color: var(--ink); font-size: 22px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; line-height: 1.25; overflow-wrap: anywhere; }
.source-detail-header p { margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }

/* A source's settings (both surfaces): its state and what it brought in, then titled sections of setting rows. */
.feed-source-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.feed-source-facts > strong { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-soft); font-weight: var(--weight-control, 500); }
.feed-source-settings > .mw-settings-section:first-child { margin-top: 24px; }
.feed-source-form { display: grid; gap: 16px; }
.feed-setup-panel .feed-source-form label, .feed-source-form label { display: grid; gap: 6px; margin: 0; font-size: 12px; color: var(--ink-soft); }
.feed-source-form :is(input, textarea) { box-sizing: border-box; width: 100%; }
.feed-source-form input[readonly] { color: var(--muted); background: var(--control-fill); }
/* The account slot is the row's width: the connection card the workbench draws takes the place Feed leaves in it (its width is the card's). */
.feed-source-form [data-plugin-record-slot] { display: grid; gap: 8px; }
.feed-source-form [data-plugin-record-slot] > a { justify-self: start; }
.feed-source-form [data-feed-connection-status] { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.feed-source-search { display: grid; gap: 6px; color: var(--ink-soft); font-size: 12px; line-height: 1.6; }
.feed-source-search > p { margin: 0; color: var(--muted); }
.feed-source-search > a { justify-self: start; }
.feed-source-save { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin: 16px 0 0; }
.feed-source-status { margin: 8px 0 0; color: var(--ink-soft); font-size: 12px; line-height: 1.6; text-align: end; }
.feed-source-runs { padding-top: 4px; }
.feed-source-runs .source-run-ledger { margin: 0; }
.feed-source-runs .source-run-ledger li:first-child { border-top: 0; }
.feed-source-runs > .mw-btn { margin-top: 8px; }
.feed-source-messages { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.feed-source-messages li { min-width: 0; display: grid; grid-template-columns: 16px minmax(0, 1fr); align-items: start; gap: 8px; }
.feed-source-messages li > svg { width: 14px; height: 14px; margin-top: 3px; color: var(--muted); }
.feed-source-messages strong { min-width: 0; color: var(--ink-soft); font-size: 13px; font-weight: 400; line-height: 1.5; overflow-wrap: anywhere; }
.source-run-ledger { margin: 16px 0 0; padding: 0; list-style: none; }
.source-run-ledger li { min-width: 0; padding: 12px 4px; border-top: 1px solid color-mix(in srgb, var(--line) 68%, transparent); display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: start; gap: 8px; }
.source-run-ledger li > span { width: 24px; height: 24px; border-radius: 7px; color: var(--muted); background: color-mix(in srgb, var(--ink) 5%, transparent); display: grid; place-items: center; }
.source-run-ledger li svg { width: 12px; height: 12px; }
.source-run-ledger li div { min-width: 0; display: grid; gap: 4px; }
.source-run-ledger li strong { color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control, 500); }
.source-run-ledger li :is(p, time) { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.45; }
.source-run-ledger li[data-run-state="error"] > span { color: var(--red); background: var(--red-soft); }
.source-run-ledger li[data-run-state="running"] > span { color: var(--tone-progress); background: var(--hue-blue-soft); }
.source-panel-empty { padding: 16px 0; color: var(--muted); display: flex; align-items: center; gap: 8px; }
.source-panel-empty svg { width: 14px; height: 14px; }
.source-panel-empty strong { color: var(--muted); font-size: 12px; font-weight: 400; }
@container plugin-stage (max-width: 760px) {
  .source-detail { margin-inline: 16px; padding: 16px 0 56px; }
  .source-run-ledger li { grid-template-columns: 24px minmax(0, 1fr); }
  .source-run-ledger li time { grid-column: 2; }
  .feed-source-save > .mw-btn { flex: 1 1 auto; }

}

/* Feed-owned rules migrated out of shared workbench and design-system sheets (PEQ-08, PG-070). */

body.immersive-workbench .feed-source-tabs:not(:has(button:not([hidden]) ~ button:not([hidden]))) { display: none; }
body.immersive-workbench .feed-source-tabs button { transition: color var(--dur-hover) var(--ease-quint), border-color var(--dur-move) var(--ease-quint); }
body.immersive-workbench .feed-source-tabs button:hover:not([aria-current]) { color: var(--ink-soft); border-bottom-color: var(--line-strong); }
.feed-task-dialog-shell { display: flex; flex-direction: column; max-height: calc(100dvh - 50px); }
[data-feed-source-choices] { display: flex; flex-direction: column; gap: 1px; margin: 0; padding: 0; border: 0; }
.feed-source-choice__mark { display: grid; place-items: center; width: 16px; height: 16px; color: var(--muted); }
.feed-source-choice__mark svg { width: 14px; height: 14px; }
.feed-source-choice strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-control, 500); }
.feed-source-choice small { color: var(--faint); font-size: 12px; line-height: 1; white-space: nowrap; }
.feed-task-extra { border-top: 1px solid var(--line); margin-top: 24px; padding-top: 16px; }
.feed-task-extra summary { cursor: pointer; color: var(--ink-soft); font-size: 13px; font-weight: 400; padding: 8px 0; transition: color var(--dur-hover) var(--ease-quint); }
.feed-task-extra summary:hover { color: var(--ink); }
.feed-task-extra summary small { margin-left: 8px; color: var(--muted); font-weight: 400; }
@media (pointer: coarse) {
  .feed-source-save > .mw-btn { min-height: 44px; }

  /* 16px keeps a phone from zooming into the field. */
  ${F} .mw-page-head__search input { font-size: 16px; }
}
@container plugin-stage (max-width: 640px) {
  .feed-task-dialog-shell { max-height: calc(100dvh - 18px); }
}
/* Feed's own rules that the shared sheets used to hold (BL-b44-feed-home-dir-and-styles): the same selectors and values, now
   in Feed's sheet. Its filter panel and source rail float like the platform's menus, so they take the menu surface, motion and
   Dark layer here rather than by being named in the platform's lists. */
.frame-reading .feed-rich-content { font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.frame-reading .feed-rich-content p { margin: 0 0 .7em; }
.frame-reading .feed-rich-content p:last-child { margin-bottom: 0; }
.plugin-stage-workspace > .feed-stage-detail { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.feed-stage-detail { position: relative; }
[data-feed-task] { position: relative; }
body .feed-filter-panel,
body.immersive-workbench .feed-filter-panel,
html[data-resolved-theme="dark"] body.immersive-workbench .feed-filter-panel { border: 0; box-shadow: var(--lift-3, var(--control-shadow)), inset 0 1px 0 var(--edge-highlight); }
html[data-resolved-theme="dark"] body:is(.immersive-workbench, .settings-page, .project-preferences-page) :is(.feed-filter-panel, .feed-source-rail) { background-color: var(--popover); }
body:is(.immersive-workbench, .settings-page, .project-preferences-page) .feed-filter-panel { transform-origin: top left; transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-hover) var(--ease-quint), display var(--dur-hover) allow-discrete, overlay var(--dur-hover) allow-discrete; }
body:is(.immersive-workbench, .settings-page, .project-preferences-page) .feed-filter-panel:is(:popover-open, [open], .is-open, :not([hidden])) { animation: craft-drop var(--dur-move) var(--ease-quint); }
body:is(.immersive-workbench, .settings-page, .project-preferences-page) .feed-filter-panel[hidden] { opacity: 0; transform: translateY(-4px) scale(.97); pointer-events: none; }
html[data-craft-still] .feed-filter-panel { animation: none !important; }
`;

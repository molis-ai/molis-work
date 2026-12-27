/**
 * Feed in the Soft Workbench language: an article column (search, 全部 / 未读 / 已保存, one timeline) beside a reading page.
 * Sources live in one menu at the top of the column; adding, settings and rules open in the reading side.
 * Shared shell, form and theme tokens stay authoritative.
 */
const F = "body.immersive-workbench .feed-workbench.plugin-stage-shell[data-feed-stage-shell]";
// The shared directory can be the left column. A narrow pane uses the same single-page layout.
const singlePage = (root: string) => `
${root} > :is(.feed-column, .feed-stage-workspace, .feed-setup-panel) { grid-column: 1 / -1; }
${root} > .feed-column { margin-inline: max(0px, var(--mw-page-start, 16px) - 16px) max(0px, var(--mw-page-end, 16px) - 16px); }
${root} > .feed-reader-idle,
${root}[data-expanded="true"] > .feed-column,
${root}:is([data-feed-view="settings"], [data-feed-view="rules"], [data-feed-view="add"]) > .feed-column { display: none; }
${root} .feed-reader-bar .plugin-stage-back > .feed-back-narrow { display: grid; }
${root} .feed-reader-bar .plugin-stage-back > .feed-back-wide { display: none; }
`;
export const FEED_STYLES = `
${F} {
  display: grid; grid-template-columns: clamp(300px, 30%, 360px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
  container: feed-workbench / size; height: 100%; padding: 0; gap: 0; overflow: hidden;
}
.feed-workbench [hidden] { display: none !important; }
/* Focus ring */
.feed-workbench :is(button:not(.mw-select), summary, select:not(.mw-select), input:not(.mw-input), textarea:not(.mw-textarea)):focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

/* Let the sheet show through to the directory in both themes. */
${F} > .feed-column { grid-column: 1; grid-row: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
${F} .feed-column-head { flex: none; padding: 16px 16px 0; border: 0; }
/* The tab names the page, so the column opens on the source menu with this page's own tools beside it. The menu's list drops
   under the whole row. */
${F} .feed-column-title { position: relative; display: flex; align-items: center; gap: 4px; }
${F} .feed-column-title > .feed-source-menu { position: static; flex: 1; min-width: 0; }
${F} .feed-column-actions { display: flex; flex: none; align-items: center; gap: 4px; }
${F} .feed-column-actions .mw-btn:not([data-mw-help-auto]) { width: 32px; height: 32px; min-height: 32px; color: var(--muted); }
${F} .feed-column-actions .mw-btn:hover { color: var(--ink); }
/* The platform's 「帮助」 button lands here (data-help-slot) and keeps its label: same height as the icon buttons, its own width. */
${F} .feed-column-actions [data-mw-help-auto] { height: 32px; min-height: 32px; color: var(--muted); }
${F} .feed-column-actions svg { width: 16px; height: 16px; }

/* The source menu: one row that names what the list is showing. */
${F} .feed-scope { display: grid; grid-template-columns: 18px minmax(0, 1fr) 16px; align-items: center; gap: 8px; min-height: 32px; padding: 4px 6px; border-radius: var(--r-control); background: none; list-style: none; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
${F} .feed-scope::-webkit-details-marker { display: none; }
${F} .feed-scope:hover, ${F} .feed-source-menu[open] > .feed-scope { background: var(--nav-hover); }
${F} .feed-scope-icon { display: grid; place-items: center; color: var(--accent); }
${F} .feed-scope-icon svg, ${F} .feed-scope-caret svg { width: 16px; height: 16px; }
${F} .feed-scope-caret { color: var(--muted); transition: transform var(--dur-move) var(--ease-quint); }
${F} .feed-source-menu[open] .feed-scope-caret { transform: rotate(180deg); }
${F} .feed-scope-copy { display: grid; min-width: 0; }
${F} .feed-scope-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); line-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${F} .feed-scope-copy small { font-size: 12px; color: var(--muted); line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${F} .feed-source-rail {
  position: absolute; left: 0; right: 0; top: calc(100% + 6px); z-index: 30; display: flex; flex-direction: column; gap: 4px;
  max-height: min(460px, 64cqb, 70dvh); overflow: auto; overscroll-behavior: contain; padding: 8px;
  border-radius: 12px; background: var(--popover, var(--paper)); box-shadow: var(--lift-3);
  animation: craft-drop var(--dur-move) var(--ease-quint) both;
}
${F} .feed-source-rail > header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 4px 8px 8px; }
${F} .feed-source-rail > header > span { font-size: 12px; color: var(--muted); }
${F} .feed-source-rail > header .mw-btn { min-height: 28px; font-size: 12px; }
${F} .feed-source-rail > nav { display: flex; flex-direction: column; gap: 4px; }
${F} .feed-rail-label { color: var(--muted); font-size: 12px; padding: 12px 8px 4px; }
${F} .feed-source-nav { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 48px; padding: 8px; border: 0; border-radius: 8px; color: var(--ink-soft); background: none; text-align: left; cursor: pointer; width: 100%; font: inherit; }
${F} .feed-source-nav:hover { background: var(--nav-hover); }
${F} .feed-source-nav.is-selected { background: var(--nav-active); color: var(--ink); }
${F} .feed-source-nav-icon { display: grid; place-items: center; color: var(--muted); }
${F} .feed-source-nav-icon svg { width: 16px; height: 16px; }
${F} .feed-source-nav strong { display: block; font-size: 13px; font-weight: var(--weight-control, 500); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${F} .feed-source-nav small { display: flex; align-items: center; gap: 4px; margin-top: 4px; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${F} .feed-source-nav small svg { flex: none; width: 12px; height: 12px; }
${F} .feed-source-nav small.is-ready svg { color: var(--tone-done, var(--green)); }
${F} .feed-source-nav small.is-attention { color: var(--tone-attention, var(--amber)); }
${F} .feed-source-nav em { font-style: normal; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

/* One source: its messages, settings and capture rules are three tabs under the menu. */
${F} .feed-source-tabs { display: flex; gap: 24px; margin: 12px 4px 0; border-bottom: 1px solid var(--line); }
${F} .feed-source-tabs button { border: 0; border-bottom: 2px solid transparent; background: none; padding: 8px 0; margin-bottom: -1px; font: inherit; font-size: 12px; color: var(--muted); cursor: pointer; }
${F} .feed-source-tabs button[aria-current] { color: var(--ink); border-bottom-color: var(--ink); }

/* Search with its filter menu, then the three-way switch. */
${F} > .feed-column > .feed-stage-toolbar { position: relative; inset: auto; z-index: 5; display: grid; gap: 6px; width: auto; max-width: none; height: auto; min-height: 0; flex: none; margin: 0; padding: 8px 16px; border: 0; background: transparent; box-shadow: none; }
${F} .feed-search-row { display: flex; align-items: center; gap: 4px; min-width: 0; height: 36px; padding: 0 4px 0 12px; border-radius: 8px; background: var(--control-fill); transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint); }
${F} .feed-search-row:hover { background: var(--control-fill-hover); }
${F} .feed-search-row:focus-within { background: var(--paper); box-shadow: inset 0 0 0 1px var(--control-ring); }
${F} .feed-search-row .feed-stage-search { display: flex; order: 0; align-items: center; gap: 8px; flex: 1; min-width: 0; width: auto; height: 34px; max-width: none; padding: 0; border: 0; background: transparent; box-shadow: none; color: var(--muted); }
${F} .feed-search-row .feed-stage-search svg { flex: none; width: 16px; height: 16px; }
${F} .feed-search-row .feed-stage-search input { flex: 1; min-width: 0; height: 32px; padding: 0; border: 0; appearance: none; -webkit-appearance: none; background: transparent; box-shadow: none; outline: 0; font: inherit; font-size: 13px; color: var(--ink); }
${F} .feed-search-row .feed-stage-search input::placeholder { color: var(--muted); }
${F} .feed-search-row .feed-directory-tools { order: 1; flex: none; }
${F} .feed-search-row .feed-filter-trigger { width: 30px; height: 30px; min-height: 30px; border-radius: 6px; }
${F} .feed-search-row .feed-filter-panel { left: auto; right: -3px; top: calc(100% + 8px); width: min(300px, calc(100cqi - 36px)); }
${F} .feed-quick-filter { display: flex; gap: 4px; padding: 0; border: 0; background: none; box-shadow: none; }
${F} .feed-quick-filter .mw-toggle { min-height: 30px; padding: 0 8px; font-size: 12px; color: var(--muted); background: none; box-shadow: none; }
${F} .feed-quick-filter .mw-toggle[aria-pressed="true"] { color: var(--accent); }
${F} .feed-quick-filter .mw-toggle:hover { background: var(--nav-hover); }

/* One timeline of messages, newest first. */
${F} > .feed-column > .mw-stage-list { position: relative; inset: auto; flex: 1; min-height: 0; width: auto; height: auto; max-width: none; margin: 0; padding: 0 12px 12px; overflow: auto; overscroll-behavior: contain; }
${F} .feed-stage-rows { display: flex; flex-direction: column; gap: 4px; }
${F} .mw-stage-item { width: 100%; min-width: 0; border: 0; }
${F} .feed-stage-item-line { display: block; }
/* A closed row: the source line (where it came from, its state, when) and the title. The summary is the reader's. */
${F} .feed-column .mw-stage-entry {
  display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: none; align-items: start; gap: 0;
  width: 100%; height: auto; min-height: 0; padding: 12px; border: 0; border-radius: var(--r-row);
  background: none; box-shadow: none; color: var(--ink); text-align: left; cursor: pointer;
  transition: background-color var(--dur-hover) var(--ease-quint);
}
${F} .feed-column .mw-stage-entry:hover { background: var(--nav-hover); }
/* The open row is the current one of a dense list: the list's own ground, no raised card (DESIGN「Current」). */
${F} .feed-column .mw-stage-entry:is(.is-selected, .is-open, [aria-expanded="true"]) { background: var(--nav-active); }
${F} .feed-entry-meta { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 16px; }
${F} .feed-entry-meta .feed-entry-provider { display: grid; place-items: center; width: 14px; height: 14px; flex: none; color: var(--muted); }
${F} .feed-entry-meta .feed-entry-provider svg { width: 14px; height: 14px; }
${F} .feed-column .mw-stage-entry .mw-entry-source { display: block; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12px; }
${F} .feed-column .mw-stage-entry .feed-entry-meta time { display: block; flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
${F} .feed-column .mw-stage-entry .mw-stage-leading { display: block; min-width: 0; margin-top: 4px; overflow: visible; }
${F} .feed-entry-copy { display: block; min-width: 0; }
${F} .feed-column .mw-stage-entry .feed-entry-copy strong {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: normal;
  font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.55; color: var(--ink); text-wrap: pretty;
}
${F} .mw-stage-entry[data-feed-entry-read="read"] .feed-entry-copy strong { color: var(--ink-soft); font-weight: 400; }
/* The state on the source line: what became of a handled message in words, a message still in Feed by its read ring alone
   (the words stay for screen readers). All quiet: nothing here is the person's turn. */
${F} .feed-column .mw-stage-entry .mw-entry-status { display: inline-flex; flex: none; align-items: center; gap: 4px; min-height: 0; padding: 0; font-size: 12px; color: var(--muted); }
${F} .feed-column .mw-stage-entry .feed-entry-read [data-feed-read-state] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
${F} .feed-list-empty.mw-empty { display: grid; justify-items: center; gap: 8px; margin: 32px auto 0; padding: 24px 16px; max-width: 30em; text-align: center; color: var(--muted); background: transparent; }
${F} .feed-list-empty.mw-empty > svg { width: 20px; height: 20px; color: var(--faint, var(--muted)); stroke-width: 1.6; }
${F} .feed-list-empty.mw-empty > strong { font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.5; letter-spacing: 0; color: var(--ink); }
${F} .feed-list-empty.mw-empty > .mw-btn { margin: 4px 0 0; }
${F} .feed-column-foot { flex: none; display: flex; align-items: center; gap: 8px; margin: 0 16px; padding: 12px 4px 16px; color: var(--muted); font-size: 12px; }
${F} .feed-column-foot svg { width: 12px; height: 12px; }

/* ─── The reading side ───────────────────────────────────────────────── */
${F} > .feed-reader-idle { grid-column: 2; grid-row: 1; display: grid; place-content: center; justify-items: center; gap: 12px; padding: 32px; text-align: center; color: var(--muted); }
${F} > .feed-reader-idle h2 { margin: 8px 0 0; font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
${F} > .feed-reader-idle p { margin: 0; max-width: 32em; font-size: 13px; line-height: 1.75; }
${F}[data-expanded="true"] > .feed-reader-idle,
${F}:is([data-feed-view="settings"], [data-feed-view="rules"], [data-feed-view="add"]) > .feed-reader-idle { display: none; }
${F} > .feed-stage-workspace { grid-column: 2; grid-row: 1; position: relative; inset: auto; width: auto; height: 100%; min-height: 0; border: 0; background: none; }
${F} .feed-stage-detail { position: relative; display: flex; flex-direction: column; min-height: 0; flex: 1; overflow: hidden; }
${F} .feed-stage-detail > .feed-reader-bar[data-stage-back-only] {
  position: relative; inset: auto; z-index: 4; flex: none; display: flex; align-items: center; gap: 12px;
  height: 56px; min-height: 56px; padding: 0 24px; pointer-events: auto; background: var(--paper); border-bottom: 1px solid transparent;
  transition: border-color var(--dur-move) var(--ease-quint);
}
${F} .feed-stage-detail:has(.feed-stage-item-detail[data-scrolled]) > .feed-reader-bar { border-bottom-color: var(--line); }
${F} .feed-reader-bar .plugin-stage-back { width: 32px; height: 32px; margin-left: -8px; border-radius: 8px; }
${F} .feed-reader-bar .plugin-stage-back > span { display: grid; place-items: center; }
${F} .feed-reader-bar .plugin-stage-back > .feed-back-narrow { display: none; }
${F} .feed-reader-bar .feed-back-wide svg { transform: none; }
${F} .feed-reader-source { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${F} .feed-reader-source svg { flex: none; width: 14px; height: 14px; }
${F} .plugin-stage-workspace .feed-stage-item-detail { flex: 1; min-height: 0; margin: 0; padding: 12px 24px 56px; overflow: auto; overscroll-behavior: contain; border-radius: 0; background: transparent; animation: none; }
/* The article sits on the page at the reading measure: no card, frame or shadow of its own (UXP-06). */
/* The feed list may take space on the left. Measure from the common right edge of the frame. */
${F} .feed-stage-item-detail .feed-reader { width: 100%; max-width: var(--measure-reading); margin: 0;
  margin-inline: auto clamp(0px, 100cqi - var(--mw-page-center, 50cqi) - var(--measure-reading)/2 - 24px, 100% - var(--measure-reading)); padding: 0; animation: craft-rise var(--dur-arrive) var(--ease-quint) both; }

/* Heading: the title, who and when, then the summary as the lead. The bar above names the source. */
${F} .feed-stage-item-detail .feed-reader-head { display: flex; flex-direction: column; width: 100%; padding: 16px 0 0; margin: 0; border: 0; }
${F} .feed-stage-item-detail .feed-reader-head h1 { order: 1; margin: 0 0 16px; font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.025em; text-wrap: balance; color: var(--ink); }
${F} .feed-stage-item-detail .feed-detail-meta { order: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 0 0 24px; font-size: 12px; color: var(--muted); }
${F} .feed-stage-item-detail .feed-detail-meta > span:has(svg) { display: inline-flex; align-items: center; gap: 8px; color: var(--ink-soft); }
${F} .feed-stage-item-detail .feed-detail-meta > span > svg { box-sizing: border-box; width: 20px; height: 20px; padding: 4px; border-radius: 50%; background: var(--surface-soft); color: var(--muted); stroke-width: 1.6; }
${F} .feed-stage-item-detail .feed-detail-meta :is(a, .mw-btn--link) { display: inline-flex; align-items: center; gap: 4px; min-height: 0; padding: 0; font-size: 12px; color: var(--accent); text-decoration: none; }
${F} .feed-stage-item-detail .feed-detail-meta :is(a, .mw-btn--link):hover { text-decoration: underline; text-underline-offset: 3px; }
${F} .feed-stage-item-detail .feed-detail-meta :is(a, .mw-btn--link) svg { width: 14px; height: 14px; }
${F} .feed-stage-item-detail .feed-reader-head > p { order: 3; margin: 0 0 32px; padding: 0 0 24px; border-bottom: 1px solid var(--line); font-size: 13px; line-height: 1.9; color: var(--ink); max-width: none; }

/* Body: prose at reading size. */
${F} .feed-stage-item-detail .feed-detail-body { margin: 0; padding: 0; border: 0; max-width: none; max-height: none; overflow: visible; }
${F} .feed-stage-item-detail .feed-detail-body > h2 { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
${F} .feed-stage-item-detail .feed-rich-content { font-size: 15px; line-height: 1.9; color: var(--ink-soft); overflow-wrap: anywhere; }
${F} .feed-stage-item-detail .feed-rich-content > :first-child { margin-top: 0; }
${F} .feed-stage-item-detail .feed-rich-content :is(p, ul, ol) { margin: 0 0 1.05em; }
${F} .feed-stage-item-detail .feed-rich-content :is(h1, h2, h3, h4) { margin: 1.7em 0 .6em; color: var(--ink); font-weight: var(--weight-title, 600); line-height: 1.5; letter-spacing: -.01em; }
${F} .feed-stage-item-detail .feed-rich-content :is(h1, h2) { font-size: 17px; }
${F} .feed-stage-item-detail .feed-rich-content :is(h3, h4) { font-size: 15px; }
${F} .feed-stage-item-detail .feed-rich-content blockquote { margin: 1.5em 0; padding: 4px 0 4px 16px; border-left: 2px solid var(--accent); font-size: 13px; color: var(--ink); }
${F} .feed-stage-item-detail .feed-rich-content a { color: var(--accent); text-underline-offset: 3px; }
${F} .feed-stage-item-detail .feed-rich-content :is(code, pre) { font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; border-radius: 6px; background: var(--surface-soft); }
${F} .feed-stage-item-detail .feed-rich-content code { padding: 1px 4px; }
${F} .feed-stage-item-detail .feed-rich-content pre { padding: 12px 16px; overflow: auto; line-height: 1.6; }
${F} .feed-stage-item-detail .feed-rich-content pre code { padding: 0; background: none; }
${F} .feed-stage-item-detail .feed-rich-content img { max-width: 100%; height: auto; border-radius: 8px; }
${F} .feed-stage-item-detail .feed-detail-tags { display: flex; flex-wrap: wrap; gap: 8px; margin: 24px 0 0; }
${F} .feed-stage-item-detail .feed-detail-tags span { padding: 4px 8px; border-radius: var(--r-tag); background: var(--surface-soft); font-size: 12px; color: var(--muted); }
${F} .feed-stage-item-detail .feed-materials { margin: 24px 0 0; border-radius: var(--r-card); background: var(--surface-soft); }

/* End of the page: where it stands now, and what to do with it. */
${F} .feed-stage-item-detail .feed-reader-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px 24px; margin: 32px 0 0; padding: 24px 0 0; border-top: 1px solid var(--line); background: transparent; }
${F} .feed-stage-item-detail .feed-destination-strip { display: grid; grid-template-columns: auto auto; justify-content: start; align-items: baseline; gap: 4px 12px; flex: 1 1 240px; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; }
${F} .feed-stage-item-detail .feed-destination-strip > span { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
${F} .feed-stage-item-detail .feed-destination-strip > span svg { width: 14px; height: 14px; }
${F} .feed-stage-item-detail .feed-destination-strip > strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); }
${F} .feed-stage-item-detail .feed-destination-strip > small { grid-column: 1 / -1; font-size: 12px; line-height: 1.6; color: var(--muted); }
${F} .feed-stage-item-detail .feed-reader-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin: 0; padding: 0; border: 0; }
${F} .feed-stage-item-detail .feed-reader-status { flex-basis: 100%; margin: 0; font-size: 12px; color: var(--muted); }
${F} .feed-stage-detail:has(> [data-feed-item-slot][hidden]) { flex: none; }
${F} .feed-stage-workspace > .feed-reader-empty { flex: 1; display: grid; place-content: center; justify-items: center; gap: 12px; padding: 32px; text-align: center; }

/* Adding a source, a source's settings and its capture rules take the reading side. */
${F} > .feed-setup-panel { grid-column: 2; grid-row: 1; position: relative; inset: auto; width: 100%; height: 100%; min-height: 0; padding: 0; overflow: hidden; }
${F}:is([data-feed-view="settings"], [data-feed-view="rules"], [data-feed-view="add"]) > .feed-stage-workspace { display: none; }
.feed-setup-panel .feed-task-dialog-shell { width:100%; height:100%; display:flex; flex-direction:column; min-height:0; }
/* The title, the body and the footer share one axis, the form measure (spec §2.2 同轴): each is padded to the same centred column. */
.feed-setup-panel {
  --feed-form-end: clamp(24px, 100cqi - var(--mw-page-center, 50cqi) - var(--measure-form)/2, 100% - var(--measure-form) - 24px);
  --feed-form-inline: max(24px, 100% - var(--measure-form) - var(--feed-form-end)) var(--feed-form-end);
}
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

${singlePage(`html[data-directory-beside] ${F}`)}
@container feed-workbench (max-width: 820px) {
  ${singlePage(F)}
  ${F} .feed-column-head { padding: 16px 16px 0; }
  ${F} > .feed-column > .feed-stage-toolbar { padding: 12px 16px 12px; }
  ${F} > .feed-column > .mw-stage-list { padding: 0 8px 12px; }
  ${F} .feed-column-foot { margin: 0 16px; }
  ${F} .feed-stage-detail > .feed-reader-bar[data-stage-back-only] { padding: 0 16px; }
  ${F} .plugin-stage-workspace .feed-stage-item-detail { padding: 8px 24px 48px; }
  ${F} .feed-stage-item-detail .feed-reader-head h1 { font-size: 20px; }
  ${F} .feed-stage-item-detail .feed-reader-actions { justify-content: flex-start; }
  .feed-setup-panel { --feed-form-inline: 16px; }
  .feed-setup-panel .mw-form__header { padding-block: 16px 8px; }
  .feed-setup-panel .mw-form__body { padding-block: 12px 32px; }
  .feed-setup-panel .feed-source-choice { grid-template-columns: 24px minmax(0,1fr); }
  .feed-setup-panel .feed-source-choice small { grid-column: 2; }
  body.immersive-workbench .feed-workbench .feed-setup-panel .feed-capture-rule { align-items: stretch; flex-direction: column; gap: 12px; }
  .feed-setup-panel .feed-capture-rule-rechoose { flex: none; width: 100%; }
  .feed-setup-panel :is(.feed-capture-rule-actions, .feed-capture-rule-rechoose-actions) .mw-btn { min-height: 44px; }
}
/* A short Feed (a split pane, a low window) gives its height to the list: a tighter heading and cards, with pagination kept reachable. */
@container feed-workbench (max-height: 560px) {
  ${F} .feed-column-head { padding-top: 12px; }
  ${F} .feed-scope { min-height: 38px; padding-block: 4px; }
  ${F} .feed-scope-copy small { display: none; }
  ${F} > .feed-column > .feed-stage-toolbar { gap: 8px; padding-block: 8px; }
  ${F} .feed-search-row { height: 32px; }
  ${F} .feed-quick-filter .mw-toggle { min-height: 26px; }
  ${F} .feed-column .mw-stage-entry { padding: 8px 12px; }
  ${F} .feed-column .mw-stage-entry .feed-entry-copy strong { -webkit-line-clamp: 1; }
  ${F} .feed-column-foot { padding-block: 6px; flex-wrap: wrap; }
  ${F} .feed-stage-detail > .feed-reader-bar[data-stage-back-only] { height: 44px; min-height: 44px; }
}
/* A very short pane (a split under a split) keeps every control, with tighter heading and toolbar, so a few items still show
   between the header and the pane's edge. */
@container feed-workbench (max-height: 420px) {
  ${F} .feed-column-head { padding-top: 8px; }
  ${F} .feed-scope { min-height: 32px; }
  ${F} > .feed-column > .feed-stage-toolbar { gap: 4px; padding-block: 4px; }
}

@media (pointer: coarse) {
  ${F} .feed-scope { min-height: 48px; }
  ${F} .feed-source-nav { min-height: 52px; }
  ${F} .feed-column-actions [data-mw-help-auto] { min-height: 44px; }
  ${F} .feed-column-actions .mw-btn:not([data-mw-help-auto]),
  ${F} .feed-search-row .feed-filter-trigger { width: 44px; height: 44px; min-height: 44px; }
  ${F} .feed-quick-filter .mw-toggle { min-height: 44px; }
  ${F} .feed-search-row, ${F} .feed-search-row .feed-stage-search { height: 44px; }
  ${F} .feed-column .mw-stage-entry .feed-entry-copy strong { font-size: 15px; }
  ${F} .feed-stage-item-detail .feed-reader-actions > .mw-btn { min-height: 44px; }
}

/* Feed base, filter panel, materials, rich content, connector cards and Source workbench styles (PEQ-08). */
.feed-directory-tools { display: grid; gap: 8px; }
.feed-directory-toolbar { min-width: 0; position: relative; display: flex; align-items: center; gap: 4px; }
.feed-filter-control { position: relative; overflow: visible; }
.feed-filter-trigger { width: 28px; height: 28px; min-height: 28px; padding: 0; border: 0; border-radius: 6px; color: var(--muted); background: none; display: grid; place-items: center; position: relative; cursor: pointer; }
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
.feed-filter-option[aria-checked="true"] { color: var(--blue-dark); background: color-mix(in srgb, var(--blue) 10%, transparent); }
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
.feed-attachments { max-width: 76ch; margin-top: 28px; }
.feed-attachments h2 { margin: 0 0 4px; font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
.feed-attachments ul { margin: 0; padding: 0; list-style: none; }
.feed-attachment { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.feed-attachment > svg { width: 16px; height: 16px; color: var(--muted); }
.feed-attachment strong { display: block; overflow: hidden; font-size: 14px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.feed-attachment small { display: block; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.feed-attachment-actions { display: flex; gap: 4px; }
.feed-attachments > p, .feed-body-omitted { margin: 10px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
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
.feed-rich-content table { width: 100%; max-width: 100%; margin: 1.3em 0; border-collapse: collapse; display: block; overflow-x: auto; overscroll-behavior-inline: contain; }
.feed-rich-content :is(th, td) { min-width: 110px; padding: 8px 12px; border-bottom: 1px solid var(--line); text-align: start; vertical-align: top; }
.feed-rich-content th { color: var(--ink); font-size: 12px; font-weight: var(--weight-control, 500); background: color-mix(in srgb, var(--ink) 4%, transparent); }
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
.feed-source-progress { position: sticky; bottom: 36px; margin: 0; padding: 8px 12px; border-radius: 8px; font-size: 11px; color: var(--blue-dark); background: color-mix(in srgb, var(--blue) 10%, var(--paper)); }
.source-workbench { width: 100%; height: 100%; overflow: auto; overscroll-behavior: contain; }
.source-workbench:not([hidden]) { display: block; }
/* A source's own page: one column on the form measure, the header and every settings section on the same axis. */
.source-detail { margin-inline: var(--feed-form-inline, var(--mw-form-insets, max(24px, 50% - 380px))); padding: 32px 0 72px; }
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
.source-run-ledger li[data-run-state="error"] > span { color: var(--red); background: color-mix(in srgb, var(--red) 9%, transparent); }
.source-run-ledger li[data-run-state="running"] > span { color: var(--blue-dark); background: color-mix(in srgb, var(--blue) 10%, transparent); }
.source-panel-empty { padding: 16px 0; color: var(--muted); display: flex; align-items: center; gap: 8px; }
.source-panel-empty svg { width: 14px; height: 14px; }
.source-panel-empty strong { color: var(--muted); font-size: 12px; font-weight: 400; }
@container plugin-stage (max-width: 760px) {
  .source-detail { margin-inline: 16px; padding: 16px 0 56px; }
  .source-run-ledger li { grid-template-columns: 24px minmax(0, 1fr); }
  .source-run-ledger li time { grid-column: 2; }
  .feed-source-save > .mw-btn { flex: 1 1 auto; }
  .feed-destination-strip { grid-template-columns: minmax(0, 1fr); }
  .feed-destination-strip small { grid-column: 1; }
}

/* Feed-owned rules migrated out of shared workbench and design-system sheets (PEQ-08, PG-070). */
body.immersive-workbench .feed-stage-toolbar .feed-directory-tools,
body.immersive-workbench .feed-stage-toolbar .feed-directory-toolbar,
body.immersive-workbench .feed-stage-toolbar .feed-filter-control { padding: 0; margin: 0; min-height: 26px; height: 26px; display: flex; align-items: center; gap: 0; }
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
  .feed-reader-footer { --control-h: 44px; }
  /* 16px keeps a phone from zooming into the field. */
  ${F} .feed-search-row .feed-stage-search input { font-size: 16px; }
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

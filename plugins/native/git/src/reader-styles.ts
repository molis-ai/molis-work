/** A PR takes the whole list pane, with one scroll owner for both views. */
export const READER_STYLES = `
body.immersive-workbench .plugin-stage-shell[data-expanded="false"] > .plugin-stage-list.git-list:has(.pr-open) {
  padding-inline: var(--mw-wide-insets, max(24px, 50% - 540px));
}
.git-list:has(.pr-open) > :not(.pr-group) { display: none; }
.pr-open { padding-bottom: 64px; min-width: 0; }
.pr-toolbar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 6px; min-height: 52px; margin-bottom: 16px; background: var(--paper); }
.pr-toolbar > * { flex: none; }
.pr-back, .pr-fold { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; padding: 0; font: 500 13px/20px var(--font); background: transparent; border: 0; color: var(--muted); cursor: pointer; }
:is(.pr-back, .pr-fold):hover { color: var(--ink); }
:is(.pr-back, .pr-fold):focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
:is(.pr-back, .pr-fold) > svg { width: 13px; height: 13px; }
.pr-back { min-width: 28px; }
.pr-back > span { border-right: 1px solid var(--line-strong); padding-right: 16px; line-height: 14px; }
.pr-fold[aria-expanded=false] > svg { transform: rotate(-90deg); }
.git-list :is(.pr-toolbar, .pr-file-tools, .pr-hang, .git-where) .mw-btn--ghost { color: var(--muted); border-color: transparent; background: transparent; box-shadow: none; }
.git-list :is(.pr-toolbar, .pr-file-tools, .pr-hang, .git-where) .mw-btn--ghost:hover:not(:disabled) { color: var(--ink); background: var(--nav-hover); }
.pr-views .mw-diff-counts { margin-left: 6px; }
.pr-file .mw-diff-rows { margin-block: 0; }

.pr-toolbar > .pr-comments { margin-left: auto; }
.pr-toolbar > .pr-status { min-width: 0; flex-shrink: 1; padding-inline: 6px 0; }
.pr-status > span, .pr-menu button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-status > svg:last-child { width: 11px; }
.pr-status[data-state=failed] > span { color: var(--red); }
.pr-status[data-state=merged] > span { color: var(--accent-strong); }
.pr-toolbar .pr-menu .plugin-stage-more-actions { right: min(0px, 24cqi - 120px); width: min(244px, 55cqi); min-width: 0; }
.pr-menu .plugin-stage-more-actions > * { min-width: 0; }
.pr-menu .plugin-stage-more-actions > strong { font-size: 12px; color: var(--muted); padding: 8px 12px 4px; }
.pr-file-tools .plugin-stage-more-actions { left: 0; right: auto; width: min(400px, 78cqi); }
.pr-menu button > span { text-align: left; }
.pr-grid { display: grid; grid-template-columns: minmax(0, 1fr) clamp(200px, 22%, 240px); column-gap: clamp(24px, 5%, 56px); }
.pr-read { grid-area: 1 / 1; min-width: 0; }
.pr-side { grid-area: 1 / 2; align-self: start; min-width: 0; position: sticky; top: 64px; color: var(--muted); overflow-wrap: anywhere; }
.pr-side h3, .pr-expanded h3 { margin: 4px 0 8px; font: var(--weight-title) 12px/20px var(--font); }
.pr-side section > h3 { margin-top: 24px; }
.pr-line { display: grid; grid-template-columns: 16px minmax(0, 1fr) 12px; align-items: center; column-gap: 8px; width: calc(100% + 16px); min-height: 32px; margin-inline: -8px; padding: 5px 8px; font-size: 13px; }
.pr-line > :first-child { grid-area: 1 / 1; }
.pr-line > svg { width: 15px; height: 15px; color: var(--muted); }
.pr-line > svg:last-child { grid-area: 1 / 3; justify-self: end; }
.pr-line > strong { grid-area: 1 / 2; font-weight: var(--weight-control); line-height: 20px; }
.pr-line > small { grid-area: 2 / 2 / auto / -1; font: 12px/18px var(--font); color: var(--muted); }
.pr-line > small:empty { display: none; }
.pr-side [data-value=talk] > svg:last-child { transform: rotate(-90deg); }
.pr-menu .plugin-stage-more-actions .mw-btn { min-width: 0; }
.pr-side .pr-line[data-value=checks] > strong { color: var(--red); }
.pr-reviewer, .pr-labels { display: flex; gap: 8px; font-size: 13px; line-height: 22px; align-items: center; color: var(--ink-soft); }
.pr-labels { flex-wrap: wrap; gap: 4px 16px; }
.pr-labels > span::before { display: inline-block; width: 6px; height: 6px; content: ""; margin-right: 6px; vertical-align: middle; border-radius: 50%; background: var(--accent-strong); }
.pr-labels > span:nth-child(even)::before { background: var(--amber); }
.git-file-title > h1, .pr-intro > h1 { font: var(--weight-title) 23px/1.45 var(--font); margin: 0; letter-spacing: -.02em; overflow-wrap: anywhere; color: var(--ink); }
.pr-intro h1 small { font-size: .8em; color: var(--muted); font-weight: 400; }
.git-by, .pr-by { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 10px 0 22px; font: 13px/20px var(--font); color: var(--muted); overflow-wrap: anywhere; }
.pr-by b { color: var(--ink-soft); font-weight: var(--weight-control); }
.pr-by b ~ span::before { content: "·"; margin-right: 8px; }
.pr-intro .pr-face { width: 22px; height: 22px; color: var(--accent-strong); background: var(--nav-active); }
.pr-read > .pr-body { margin: 12px 0 24px; font-size: 15px; line-height: 1.8; color: var(--ink-soft); }
.pr-body :is(h1,h2,h3,h4,h5,h6) { margin: 24px 0 8px; font-size: 17px; line-height: 1.55; color: var(--ink); }
.pr-body :is(h1,h2) { font-size: 18px; }
.pr-body > :first-child { margin-top: 0; }
.pr-body :not(pre) > code { color: var(--accent-strong); font-size: .9em; }
.pr-body :is(p, ul, ol) { margin-bottom: 10px; }
.pr-body li + li { margin-top: 4px; }
.pr-activity, .pr-expanded > h3 { display: flex; align-items: center; justify-content: space-between; color: var(--muted); }
.pr-expanded { margin-block: 12px 24px; }
.pr-activity { margin: 24px 0 8px; }
.pr-activity > .mw-toggle:not([aria-pressed=true]) { color: var(--muted); }
.pr-acts.pr-compose { margin: 0 0 16px; }
.pr-acts.pr-compose > button.mw-btn { justify-content: flex-start; width: 100%; min-width: 0; min-height: 40px; border: 1px solid var(--line-strong); padding-inline: 12px; font-weight: var(--weight-body); }
.pr-compose > button > span { overflow: hidden; text-overflow: ellipsis; }
.pr-events { margin-top: 16px; font-size: 13px; color: var(--muted); }
.pr-events > p { display: flex; align-items: center; gap: 8px; }
.pr-talk > header { flex-wrap: wrap; }
.pr-talk > header > strong { white-space: normal; overflow-wrap: anywhere; }
.pr-diff-id { margin: 0 0 8px; font-size: 13px; line-height: 20px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-file-tools, .git-file-tools { display: flex; align-items: center; justify-content: space-between; margin: 0 0 12px; }
.pr-file-tools > details { margin-left: -8px; }
.pr-file-tools[data-compact] > [data-view-switch] { display: none; }
@container plugin-stage (min-width: 531px) {
  .pr-menu [data-pull-do=refresh], .pr-file-tools[data-compact] > .mw-diff-counts { display: none; }
}
.pr-file-tools .mw-diff-counts, .pr-file .mw-diff-counts, .pr-views .mw-diff-counts, .git-file-title .mw-diff-counts { display: inline-flex; flex: none; gap: 6px; font: 12px/18px var(--font-mono, ui-monospace, monospace); }
:is(.pr-file, .pr-views, .git-file-title, .pr-file-tools) .mw-diff-counts [data-sign=insert] { color: var(--green); }
:is(.pr-file, .pr-views, .git-file-title, .pr-file-tools) .mw-diff-counts [data-sign=delete] { color: var(--red); }
.git-file-head { margin: 12px 0 0; }
.git-file-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.git-file-title > h1 > span { display: none; }
.git-item [data-stage-back] > span { display: none; }
@container plugin-stage (min-width: 531px) {
  .git-item[data-kind=diff] .plugin-stage-detail-bar > [data-stage-back] { display: inline-flex; gap: 4px; width: auto; padding-inline: 6px 10px; font-size: 13px; }
  .git-item[data-kind=diff] [data-stage-back] > span { display: inline; }
}
.git-by > svg { flex: none; width: 14px; height: 14px; }
.git-file-tools [data-git-sides] { margin-inline-start: -8px; }
body .git-file-tools [data-git-side]:disabled { color: var(--muted); background: none; opacity: 1; box-shadow: none; }
.git-item[data-kind=diff] .git-path { flex: 1 1 auto; }
.git-item[data-kind=diff] .git-pager { border-left: 1px solid var(--line); padding-left: 8px; }
@container plugin-stage (max-width: 699px) {
  body.immersive-workbench .plugin-stage-shell[data-expanded="false"] > .plugin-stage-list.git-list:has(.pr-open) { padding-inline: 18px; }
  .pr-grid { display: block; }
  .pr-side { position: static; margin: 0 0 20px; border-bottom: 1px solid var(--line); padding-bottom: 12px; }
  .pr-side:not([data-shown]) { display: none; }
  .pr-toolbar { gap: 2px; }
  .git-file-title > h1, .pr-intro > h1 { font-size: 21px; }
  .pr-file > button { gap: 8px; }
  .pr-views .mw-diff-counts { font-size: 11px; gap: 4px; }
}
@container plugin-stage (max-width: 530px) {
  .pr-toolbar :is(.pr-back > span, .pr-refresh, .pr-status > svg:last-child, .mw-diff-counts) { display: none; }
  .pr-toolbar :is(.mw-btn, .mw-toggle) { padding-inline: 5px; }
  .pr-toolbar .pr-back { justify-content: center; margin-left: -6px; }
  .pr-toolbar .pr-status { justify-content: flex-end; padding-inline: 2px; }
  .pr-toolbar .mw-toggle-group { gap: 0; }
  .pr-file-tools { margin-bottom: 4px; }
  .pr-file > button > small { min-width: 0; }
  .pr-by { font-size: 12px; }
  .pr-by b ~ span:last-child { flex-basis: 100%; padding-inline-start: 30px; }
  .pr-by b ~ span:last-child::before { content: none; }
  .git-item[data-kind=diff] .git-path { flex-basis: 0; }
  .git-item[data-kind=diff] .git-pager { border: 0; padding-left: 0; }
}
@container plugin-stage (max-width: 390px) {
  .pr-toolbar .pr-status > svg, .pr-file > button > b { display: none; }
  .pr-toolbar .pr-status { font-size: 12px; }
  .pr-toolbar, .pr-views { gap: 0; }
  .pr-toolbar .pr-comments { padding-inline: 2px; }
  .git-item[data-kind=diff] .plugin-stage-detail-bar { flex-wrap: wrap; row-gap: 4px; }
  .git-item[data-kind=diff] .git-path { min-width: max-content; }
}
@media (pointer: coarse) {
  .pr-back, .pr-fold, .pr-line, .pr-file > button, .pr-rest, .git-pager > button, .git-pager > .mw-btn--icon-only { min-height: 44px; min-width: 44px; }
  .pr-toolbar :is(.pr-views, .pr-comments, .pr-status) { gap: 2px; }
  .git-pager .mw-btn--icon-only { width: 44px; }
  .pr-acts.pr-compose > button.mw-btn { min-height: 44px; }
}
`;

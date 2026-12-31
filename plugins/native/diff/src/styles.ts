/** Only the standalone reader owns this header, file picker and wrapping policy. */
export const DIFF_STYLES = `
.plugin-stage-shell[data-companion] { container: plugin-stage / inline-size; }
.diff-reader {
  --reader-top: calc(var(--compact-h) + 18px);
  --reader-gap: 18px;
  --diff-digits: 2;
  color: var(--ink);
}
body.immersive-workbench .plugin-stage-shell[data-expanded=false] > .plugin-stage-list.diff-reader {
  padding-block-start: 0;
  > .diff-head { margin-block: 0 var(--reader-gap); }
}
.diff-reader .diff-head {
  position: sticky; top: 0; z-index: 5; background: var(--paper);
  min-height: var(--reader-top); padding-block: 9px;
  column-gap: 5px; row-gap: 4px;
  > h1 { flex: 0 1 auto; margin: 0; font-size: 14px; line-height: 20px; letter-spacing: normal; }
  .mw-page-head__actions { display: contents; }
  [data-mw-open-directory] { order: -1; margin-inline-start: -6px; }
  [data-diff-sources] { margin-inline-start: 7px; position: relative; padding-inline-start: 7px; }
  [data-diff-sources]::before { content: ""; position: absolute; inset: 24% auto 24% 0; border-inline-start: 1px solid var(--line); }
  [data-companion-refresh] { margin-inline-start: auto; }
}
.diff-reader [data-companion-status]:empty { display: none; }
.diff-reader [data-companion-content] { min-width: 0; }
.diff-reader [hidden], [data-companion]:not([data-diff-content=patch]) .diff-head [data-diff-copy],
[data-companion]:is([data-diff-content=read], [data-diff-content=patch]) .diff-head [data-companion-open],
[data-companion]:not(:is([data-diff-content=read], [data-diff-content=patch])) .diff-head [data-diff-materials] { display: none !important; }
.diff-reader .mw-btn--icon-only { color: var(--muted); }
.diff-reader .mw-btn--icon-only:not(:disabled):hover { background: var(--nav-hover); color: var(--ink); }
.diff-reader .diff-head [data-diff-refresh] { display: none; }
.diff-subject { display: flex; gap: 3px 12px; flex-wrap: wrap; align-items: baseline; }
.diff-reader .diff-subject h2 {
  margin: 0; font-size: 24px; line-height: 1.32; color: var(--ink);
  font-family: inherit; font-weight: var(--weight-title); overflow-wrap: anywhere; min-width: 0;
}
.diff-reader .mw-diff-counts { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.diff-reader [data-sign=insert] { color: var(--green); }
.diff-reader [data-sign=delete] { color: var(--red); }
.diff-meta, .diff-location, .diff-receipt, .diff-tools, .diff-picker, .diff-versions {
  display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 5px 8px; font-size: 13px; line-height: 20px;
  color: var(--muted); overflow-wrap: anywhere;
}
.diff-meta { justify-content: space-between; gap: 5px 16px; margin-block-start: 10px; }
.diff-receipt { gap: 6px; font-size: 12px; }
.diff-receipt[data-result=pending], .diff-receipt[data-result=unknown] { color: var(--amber); }
.diff-receipt[data-result=failed] { color: var(--red); }
.diff-receipt svg, .diff-location svg, .diff-versions > svg { flex: none; width: 14px; height: 14px; }
.diff-reader .diff-tools {
  position: sticky; top: var(--reader-top); z-index: 3; background: var(--paper);
  justify-content: space-between; padding-block: 10px; margin-top: 7px;
}
.diff-reader .diff-tools:has(> .diff-location) { margin-top: 0; }
.diff-reader [data-diff-layouts] { margin-inline-start: auto; }
.diff-reader .diff-picker { gap: 4px; }
.diff-reader .diff-picker > .mw-num { font-size: 12px; text-align: center; }
.diff-reader #diff-choose {
  margin-inline: -8px 7px; padding-inline: 8px; color: var(--muted); border-color: transparent; background: transparent; box-shadow: none;
}
.diff-reader #diff-choose:hover, .diff-reader #diff-choose[aria-expanded=true] { color: var(--accent-strong); }
.diff-reader #diff-choose > svg:last-child { width: 12px; height: 12px; }
.diff-reader #diff-choose + .diff-files + .mw-btn { position: relative; }
.diff-reader #diff-choose + .diff-files + .mw-btn::before { content: ""; position: absolute; inset: 24% auto 24% -6px; border-left: 1px solid var(--line); }
.diff-reader .diff-files { width: min(370px, calc(100vw - 32px)); }
.diff-files .diff-file {
  display: grid; width: 100%; grid-template-columns: 2ch minmax(0,1fr) auto; gap: 3px 9px; text-align: start; padding: 9px;
  white-space: normal; font-size: 13px; line-height: 1.4; overflow-wrap: anywhere;
  bdi { grid-column: 2; font-weight: var(--weight-title); }
  small { grid-column: 2; grid-row: 2; color: var(--muted); font-size: 12px; }
  .diff-ordinal { font-size: 12px; color: var(--muted); text-align: center; }
  .mw-diff-counts { grid-column: 3; grid-row: 1; font-size: 12px; justify-self: end; }
  .diff-receipt { grid-column: 3; grid-row: 2; justify-self: end; text-align: end; max-width: 14em; line-height: 1.45; }
  &[aria-current=true] :is(bdi, .diff-ordinal) { color: var(--accent-strong); font-weight: var(--weight-title); }
}
.diff-versions .mw-btn { margin-inline-start: 6px; }
.diff-columns { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); font-size: 12px; color: var(--muted); padding-block-end: 6px; }
.diff-columns span { padding-inline-start: 10px; }
.diff-reader .mw-diff-rows {
  --diff-num: calc(max(var(--diff-digits), 2) * 1ch + 13px);
  margin: 0; grid-template-columns: minmax(0,1fr); font-size: 13px; line-height: 23px;
  &:not(.mw-diff-split) > li[data-kind] { grid-template-columns: var(--diff-num) var(--diff-num) minmax(0,1fr); }
  .mw-diff-before, .mw-diff-after { padding-inline: 4px 6px; position: static; }
  code { display: block; padding-inline: 2.5ch 10px; text-indent: -2.25ch; white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
  .mw-diff-sign { text-indent: 0; }
  [data-kind=delete] .mw-diff-sign { color: var(--red); }
  [data-kind=insert] .mw-diff-sign { color: var(--green); }
  .mw-diff-fold button { min-height: var(--compact-h); font-family: var(--font); padding-inline: 14px; gap: 14px; }
  [data-token=comment] { color: var(--muted); }
  [data-token=keyword], [data-token=type] { color: var(--hue-purple); }
  [data-token=function], [data-token=tag] { color: var(--hue-blue); }
  [data-token=string], [data-token=number] { color: var(--hue-brown); }
  [data-token=insert] { background: color-mix(in srgb, var(--green) 17%, transparent); }
  [data-token=delete] { background: color-mix(in srgb, var(--red) 17%, transparent); }
  &.diff-prose { line-height: 28px; }
  &.diff-prose code { font-family: var(--font); font-size: 14px; }
  &.diff-prose .mw-diff-sign { font-family: var(--font-mono); }
}
@media (pointer: coarse) {
  .diff-reader { --reader-top: 62px; }
}
@container plugin-stage (max-width: 679px) {
  .diff-reader [data-diff-layouts] { display: none; }
  .diff-reader .diff-subject h2 { font-size: 22px; }
  .diff-reader .diff-tools:has(> [data-diff-layouts]:only-child) { position: static; padding: 0; margin-top: 12px; }
}
@container plugin-stage (max-width: 712px) {
  .diff-reader .diff-head:has([data-diff-sources]:not([hidden])) {
    h1 { display: none; }
    [data-diff-sources] { margin-inline-start: 0; padding-inline-start: 0; }
    [data-diff-sources]::before { display: none; }
  }
}
/* Leave room for three full source names and the touch targets on either side. */
@container plugin-stage (min-width: 581px) and (max-width: 655px) {
  .diff-reader .diff-head [data-diff-source] { font-size: 12px; padding-inline: 4px; }
}
@container plugin-stage (max-width: 580px) {
  .diff-reader { --reader-gap: 13px; }
  .diff-reader .diff-head [data-companion-refresh] { display: none; }
  .diff-reader .diff-head [data-diff-refresh] { display: flex; }
  .diff-reader .diff-head > h1 { margin-inline-end: auto; }
  .diff-reader .diff-head:has([data-diff-sources]:not([hidden])) {
    > h1 { display: block; }
    [data-diff-sources] { order: 1; flex: 1 0 100%; flex-wrap: wrap; margin-inline-start: -10px; }
  }
  .diff-reader .diff-tools { top: 0; padding-block: 6px 10px; }
  .diff-reader .diff-head { position: relative; }
  .diff-reader .diff-subject h2 { font-size: 20px; }
  .diff-reader .diff-meta { gap: 4px 10px; margin-top: 6px; }
  .diff-reader .diff-location, .diff-reader .diff-versions { font-size: 12px; gap: 4px 6px; }
  .diff-reader .diff-versions, .diff-reader .diff-picker { flex: 1; }
  .diff-reader #diff-choose { margin-inline-end: auto; }
  .diff-reader #diff-choose + .diff-files + .mw-btn::before { display: none; }
  .diff-reader .diff-versions .mw-btn { margin-inline-start: auto; }
  .diff-files .diff-file { grid-template-columns: 2ch minmax(0,1fr) auto; gap: 3px 6px; }
  .diff-files .diff-file .diff-receipt { max-width: 8em; }
  .diff-reader .mw-diff-rows {
    --diff-num: calc(max(var(--diff-digits), 2) * 1ch + 9px);
    font-size: 12px; line-height: 21px;
    .mw-diff-before, .mw-diff-after { font-size: 11px; padding-inline: 3px; }
    code { padding-inline: 2.3ch 7px; text-indent: -1.65ch; }
    .mw-diff-sign { width: 1.65ch; }
  }
}
@container plugin-stage (max-width: 380px) {
  .diff-reader .diff-head:has([data-diff-sources]:not([hidden])) [data-diff-sources] { margin-inline-start: -5px; gap: 1px; }
  .diff-reader .diff-head [data-diff-source] { font-size: 12px; padding-inline: 5px; }
}
`;

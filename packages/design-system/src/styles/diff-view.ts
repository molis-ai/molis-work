// The SDK's diff view (packages/plugin-sdk/src/diff-view.ts) is markup every page may place; its rules are the host page's,
// under the SDK's own `mw-` namespace, so a plugin that draws a comparison needs no sheet of its own (PG-070). One row
// geometry for every comparison (specs/visual-ui-experience §code-diff, VUX-33): the number columns are as wide as the longest
// number in the list (`--diff-digits`, written by the renderer), the rows are one grid as wide as the longest line so their
// tint reaches the end of a horizontal scroll, and the numbers stay put while the code scrolls under them. Side by side has a
// number and a code column per side and wraps instead of scrolling, so both halves stay level.
export const DIFF_VIEW_STYLES = `
/* What is compared is named once above its rows: the file, where its content is held, how much changed, and the page's own controls. */
.mw-diff {
  .mw-diff-rows, .mw-diff-files, .mw-diff-notices { list-style:none; }
  .mw-diff-source, .mw-diff-split code { overflow-wrap:anywhere; }
  .mw-diff-sign, .mw-diff-before, .mw-diff-after { user-select:none; }
  .mw-diff-files li, .mw-diff-files button, .mw-diff-fold button { display:flex; align-items:center; }
  .mw-diff-sides { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; margin:0 0 12px; }
  .mw-diff-about {
    flex:1 1 9rem; min-width:0;
    /* Cut at the front: the file's own name is at the end. */
    .mw-diff-path { margin:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; direction:rtl; text-align:left; color:var(--ink); font:600 13px/1.5 var(--font-mono); }
  }
  .mw-diff-tools { display:flex; align-items:center; gap:8px; }
  .mw-diff-source { margin:2px 0 0; color:var(--muted); font-size:12px; line-height:1.5; }
  .mw-diff-rows {
    --diff-num:calc(var(--diff-digits,3) * 1ch + 16px); --diff-bg:var(--surface-soft); display:grid; grid:auto/minmax(max-content,1fr); align-content:start; padding:8px 0; overflow:auto; border:1px solid var(--line); border-radius:var(--r-card); background:var(--diff-bg); font:12px/1.75 var(--font-mono); tab-size:var(--code-tab);
    li { --diff-tint:transparent; display:grid; grid:auto/var(--diff-num) var(--diff-num) minmax(max-content,1fr); background:var(--diff-tint); }
    &:not(.mw-diff-split) > li { contain-intrinsic-size:auto none auto 1lh; }
    &[data-diff-sized] { display:block; > li { min-width:var(--diff-width); &:not([data-diff-measure]) { content-visibility:auto; } } }
    code { padding:0 16px 0 8px; font:inherit; white-space:pre; }
    [data-kind=insert] { --diff-tint:color-mix(in srgb,var(--green) 9%,transparent); }
    [data-kind=delete] { --diff-tint:color-mix(in srgb,var(--red) 9%,transparent); }
    [data-kind=blank] { --diff-tint:color-mix(in srgb,var(--ink) 3%,transparent); }
    &:not(.mw-diff-split) .mw-diff-after { left:var(--diff-num); }
    li.mw-diff-fold { display:block; padding:0; }
  }
  [data-diff-measure] > code { justify-self:start; }
  .mw-diff-files {
    display:grid; gap:6px; margin:0 0 12px; padding:0;
    li {
      --diff-file:var(--accent); position:relative; gap:8px; min-width:0; padding:0 8px 0 14px; border-radius:var(--radius-item); background:var(--paper); box-shadow:0 0 0 1px var(--line),0 1px 3px color-mix(in srgb,var(--shadow-color) 7%,transparent); transition:background-color var(--dur-hover) var(--ease-quint);
      &::before { content:""; position:absolute; inset:9px auto 9px 6px; width:3px; border-radius:2px; background:var(--diff-file); }
      &:hover { background:var(--surface-soft); }
      &:has(> [aria-current=true]) { background:var(--nav-active); box-shadow:none; }
    }
    [data-kind=added] { --diff-file:var(--green); }
    [data-kind=deleted] { --diff-file:var(--red); }
    button {
      flex:1; gap:6px; min-width:0; min-height:34px; padding:0; border:0; background:none; color:var(--ink); font:inherit; font-size:13px; text-align:left; cursor:pointer;
      &:focus-visible { outline:var(--focus-stroke); outline-offset:2px; border-radius:6px; }
    }
    .mw-diff-path { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; direction:rtl; text-align:left; font-family:var(--font-mono); font-size:12px; }
  }
  .mw-diff-file-n { flex:none; color:var(--faint); }
  .mw-diff-counts {
    display:flex; flex:none; gap:4px; font:11px/18px var(--font-mono);
    span { padding:0 6px; border-radius:6px; }
    [data-sign=insert] { background:color-mix(in srgb,var(--green) 12%,transparent); color:var(--green); }
    [data-sign=delete] { background:color-mix(in srgb,var(--red) 10%,transparent); color:var(--red); }
  }
  .mw-diff-notices {
    display:flex; flex-wrap:wrap; gap:6px; margin:0 0 10px; padding:0; font-size:12px; line-height:1.65; color:var(--ink-soft);
    li { padding:1px 8px; border-radius:6px; background:color-mix(in srgb,var(--amber) 11%,transparent); }
  }
  .mw-diff-sign { display:inline-block; width:2ch; }
  .mw-diff-before,.mw-diff-after { position:sticky; left:0; z-index:1; padding:0 8px; background:linear-gradient(var(--diff-tint),var(--diff-tint)) var(--diff-bg); color:var(--muted); text-align:right; white-space:nowrap; }
  .mw-diff-split {
    grid:auto/minmax(0,1fr);
    li { grid:auto/var(--diff-num) minmax(0,1fr) var(--diff-num) minmax(0,1fr); }
    code { min-width:0; background:var(--diff-tint); white-space:pre-wrap; }
    .mw-diff-before,.mw-diff-after { position:static; }
    .mw-diff-after { border-left:1px solid var(--line); }
  }
  .mw-diff-fold {
    button {
      gap:8px; width:100%; min-height:26px; padding:4px 12px; border:0; background:var(--control-fill); color:var(--muted); font:inherit; font-size:12px; cursor:pointer;
      &:hover { background:var(--nav-hover); color:var(--ink); }
    }
    svg { width:12px; height:12px; }
  }
  .mw-diff-rows, .mw-diff-file-n, .mw-diff-counts { font-variant-numeric:tabular-nums; }
}
/* With room for it, the files of a change stand beside the one being read. */
@container plugin-stage (min-width:1000px) {
  .mw-diff:has(> .mw-diff-files) {
    display:grid; grid-template:auto auto 1fr / 260px minmax(0,1fr); column-gap:16px; align-items:start;
    > * { grid-column:2; }
    > .mw-diff-files { grid-column:1; grid-row:1 / span 3; }
  }
}
`;

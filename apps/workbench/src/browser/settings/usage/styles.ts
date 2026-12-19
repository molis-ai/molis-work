/** Lives in the usage module, never the shared settings stylesheet. */
const styles = `
.usage-page { min-width:0; container:usage / inline-size; font-variant-numeric:tabular-nums; }
.usage-page .settings-heading, .usage-line, .usage-plot figcaption, .usage-popular li {
  display:flex; align-items:center; justify-content:space-between; gap:10px 18px;
}
.usage-page .settings-heading { margin-bottom:22px; }
.usage-page .settings-heading p, .usage-page p, .usage-page h2 { margin:0; }
.usage-page .settings-heading p, .usage-page .usage-note, .usage-page small, .usage-page .usage-rate,
.usage-page .usage-plot, .usage-page dt { font-size:12px; color:var(--muted); line-height:1.65; font-weight:400; }
.usage-page small { display:block; }
.usage-page .usage-note { margin:6px 0; }
.usage-page > .usage-note { margin-top:14px; }
.usage-page h2 { font-size:16px; font-weight:var(--weight-title,600); }
.usage-page .settings-segmented, .usage-line { flex-wrap:wrap; max-width:100%; }
.usage-filter { margin-bottom:18px; }
.usage-filter .mw-select { max-width:min(100%, 20em); width:auto; }
.usage-metrics { display:flex; align-items:baseline; gap:16px 42px; flex-wrap:wrap; margin:0 0 10px; }
.usage-metrics dd { margin:3px 0 0; color:var(--ink); font-size:clamp(22px,4.2cqi,32px); font-weight:var(--weight-title,600); line-height:1.25; letter-spacing:-.02em; overflow-wrap:anywhere; }
.usage-page .usage-plot { margin:20px 0; }
.usage-plot figcaption { flex-wrap:wrap; min-height:22px; color:var(--ink-soft); }
.usage-plot output { color:var(--ink); }
.usage-scroll { max-width:100%; overflow-x:auto; overscroll-behavior-inline:contain; }
.usage-days { display:flex; gap:clamp(1px,.25cqi,4px); height:104px; padding:5px 2px; border-bottom:1px solid var(--line); }
.usage-days button { flex:1 1 auto; min-width:6px; padding:0; border:0; background:transparent; display:flex; align-items:end; justify-content:center; cursor:pointer; }
.usage-days i { width:100%; max-width:56px; background:var(--accent); border-radius:4px 4px 1px 1px; opacity:.68; }
.usage-days button:is(:hover,:focus-visible) i { opacity:1; }
.usage-days button:focus-visible { outline:2px solid var(--accent); outline-offset:-1px; }
.usage-page section { margin-top:24px; min-width:0; }
.usage-page table { margin-top:10px; border-collapse:collapse; width:100%; font-size:13px; }
.usage-page :is(th,td) { padding:12px 10px; border-bottom:1px solid var(--line); text-align:right; vertical-align:top; white-space:nowrap; }
.usage-page th { font-weight:500; }
.usage-page thead th { color:var(--muted); font-size:12px; }
.usage-page th:first-child { padding-left:0; text-align:left; overflow-wrap:anywhere; min-width:8em; max-width:18em; white-space:normal; }
.usage-page :is(th,td):last-child { padding-right:0; }
.usage-page td:last-child { min-width:8em; white-space:normal; overflow-wrap:anywhere; }
.usage-page aside { margin-top:16px; padding:12px 14px; background:var(--nav-bg); border-radius:10px; font-size:13px; }
.usage-popular ul { list-style:none; padding:0; margin:10px 0 0; }
.usage-popular li { padding:12px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.usage-popular li strong { font-weight:500; white-space:nowrap; }
.usage-editor.mw-dialog { width:min(380px,calc(100vw - 32px)); max-height:calc(100dvh - 36px); overflow-y:auto; padding:20px; }
.usage-editor form, .usage-editor [data-price-fields] { display:grid; gap:12px; }
.usage-editor .model-row-flag { display:flex; align-items:center; white-space:normal; gap:8px; justify-content:space-between; color:var(--ink); font-size:13px; }
.usage-editor .model-row-flag :is(input,select) { width:108px; flex-shrink:0; }
.usage-editor footer { display:flex; justify-content:flex-end; gap:8px; }
.usage-editor h2 { overflow-wrap:anywhere; }
.usage-editor [role=alert]:empty { display:none; }
.usage-page [role=alert] { color:var(--red); }
@container usage (max-width:520px) {
  .usage-metrics { gap:12px 22px; }
  .usage-page .settings-segmented > button { min-width:0; white-space:normal; overflow-wrap:anywhere; }
  .usage-line { align-items:flex-start; }
}
`;
export function addUsageStyles() {
  if (document.querySelector("style[data-usage-styles]")) return;
  const style = document.createElement("style");
  style.dataset.usageStyles = "";
  style.textContent = styles;
  document.head.append(style);
}

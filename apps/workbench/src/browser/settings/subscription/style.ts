export const style = `
[data-subscription-settings] { display:block; container-type:inline-size; }
.sub-body { color:var(--ink); font-size:14px; line-height:1.6; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.sub-body :is(p,span) { color:var(--muted); }
.sub-body .sub-head, .sub-body .sub-actions, .sub-body .sub-tabs { display:flex; flex-wrap:wrap; align-items:center; gap:12px; }
.sub-body .sub-head { justify-content:space-between; margin-bottom:18px; }
.sub-body .sub-head strong { font-size:23px; }
.sub-body h2 { color:inherit; font-size:22px; margin:0 0 8px; }
.sub-body .sub-hero { position:relative; isolation:isolate; overflow:hidden; padding:25px 28px; border:1px solid #405174; border-radius:16px; background:radial-gradient(ellipse at 82% 132%,#385487,transparent 58%),linear-gradient(115deg,#252e44,#19233b); color:#f3f6ff; }
.sub-body .sub-hero .art { stroke:none; position:absolute; height:100%; width:55%; right:0; top:0; z-index:-1; }
.sub-body .sub-hero small { vertical-align:middle; margin-inline-start:12px; color:#81e4bf; background:#64d8ad17; padding:4px 9px; font-size:12px; border-radius:24px; }
.sub-body .sub-hero p { color:#d4dbed; margin:7px 0; }
.sub-body .sub-hero .sub-actions { margin-top:18px; color:#d4dbed; }
.sub-body .sub-hero .mw-btn { background:#eff4ff; color:#19233b; border:1px solid transparent; }
.sub-body .sub-hero .mw-btn--secondary { color:#eff4ff; background:#19233b55; border-color:#ffffff47; }
.sub-body .sub-hero .mw-btn:hover { filter:brightness(.9); }
.sub-body .sub-metrics, .sub-body .sub-options { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:22px; margin:26px 0; }
.sub-body .sub-metrics>div { display:grid; gap:8px; align-content:start; }
.sub-body .sub-metrics>div+div { border-inline-start:1px solid var(--line); padding-inline-start:28px; }
.sub-body .sub-metrics strong { font-size:27px; color:var(--ink); }
.sub-body .sub-metrics :is(span,div>div) { color:var(--muted); font-size:13px; }
.sub-body .sub-metrics b { color:var(--ink); }
.sub-body progress { display:block; width:100%; height:5px; border:0; border-radius:10px; overflow:hidden; appearance:none; }
.sub-body progress::-webkit-progress-bar { background:var(--line); }
.sub-body [data-cloud] progress::-webkit-progress-value { background:#b7a0f9; }
.sub-body progress::-webkit-progress-value { background:#92adff; border-radius:10px; }
.sub-body .sub-tabs { border-bottom:1px solid var(--line); gap:20px; }
.sub-body .sub-tabs > button { appearance:none; font:inherit; border:none; background:transparent; color:var(--muted); cursor:pointer; padding:12px 0; }
.sub-body .sub-tabs button[aria-pressed=true] { box-shadow:inset 0 -2px var(--accent,currentColor); color:var(--ink); font-weight:600; }
.sub-body .sub-tabs > :is(.mw-select-picker,select) { width:auto; flex:0 0 auto; margin-inline-start:auto; }
.sub-body .sub-tabs .mw-select-picker__trigger { min-width:108px; }
.sub-body :is(summary,.sub-labels) { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) minmax(0,.72fr) 16px; gap:12px; align-items:center; padding:14px 4px; font-size:13px; }
.sub-body :is(summary,.sub-labels)>:nth-child(3) { text-align:end; }
.sub-body summary { cursor:pointer; }
.sub-body summary::after { content:"⌄"; text-align:center; color:var(--muted); }
.sub-body details[open] summary::after { transform:rotate(180deg); }
.sub-body details { border-bottom:1px solid var(--line); }
.sub-body details p { margin:0 4px 12px; font-size:13px; }
.sub-body article, .sub-body dialog { color:var(--ink); background:var(--surface,Canvas); padding:24px; border-radius:14px; border:1px solid var(--line); }
.sub-body [data-do="back"] { margin-bottom:15px; padding:0; color:var(--muted); }
.sub-cycle { display:flex; gap:4px; }
.sub-body .sub-options article { display:flex; flex-direction:column; align-items:stretch; gap:10px; }
.sub-options article strong { font-size:30px; }
.sub-options article ul { flex:1; list-style:none; padding:0; line-height:2.3; }
.sub-options li::before { content:"✓"; color:#91adf8; margin-inline-end:12px; }
.sub-body .sub-options article.sub-accent { color:#f3f6ff; background:linear-gradient(145deg,#252f46,#1c2332); border-color:#4e6188; }
.sub-options article.sub-accent button { background:#eff4ff; color:#19233b; }
.sub-body .sub-confirm { width:400px; max-width:min(420px,90vw); margin:auto; }
dialog.sub-confirm::backdrop { background:rgba(4,6,10,.64); }
.sub-body dialog .sub-actions { justify-content:flex-end; }
@container (max-width:620px) {
 .sub-body .sub-hero .art { stroke:none; opacity:.38; }
 .sub-body .sub-options { grid-template-columns:1fr; }
 .sub-body .sub-tabs { gap:10px; }
 .sub-body .sub-metrics>div+div { padding-inline-start:14px; }
 .sub-body .sub-metrics strong { font-size:21px; }
 .sub-body summary { grid-template-columns:1fr auto 14px; gap:6px; }
 .sub-body summary span { grid-area:2/1/3/4; }
 .sub-body .sub-labels { display:none; }
}

.sub-body .sub-cost { display:grid; grid-template-columns:minmax(0,2.9fr) repeat(3,minmax(0,1fr)) 14px; align-items:center; gap:8px; text-align:end; padding:14px 4px; font-size:13px; }
.sub-body .sub-cost>:first-child { text-align:start; }
.sub-body .sub-cost small { display:block; font-size:12px; color:var(--muted); }
.sub-body .sub-cost .sub-return { color:color-mix(in srgb, #16be92 65%, var(--ink)); }
.sub-body .sub-cost-labels { border-bottom:1px solid var(--line); font-size:12px; }
.sub-body .sub-call { background:color-mix(in srgb,var(--ink) 4%,transparent); margin-bottom:8px; }
.sub-body .sub-call>:first-child { padding-inline-start:12px; }
@container (max-width:620px) {
 .sub-body .sub-cost { grid-template-columns:repeat(3, minmax(0,1fr)) 14px; padding:10px 2px; }
 .sub-body .sub-cost>:first-child { grid-column:1/-1; }
 .sub-body .sub-cost-labels span { grid-area:auto; }
 .sub-body .sub-cost-labels span:first-child { display:none; }
 .sub-body .sub-cost>:nth-child(2) { text-align:start; }
}
`;

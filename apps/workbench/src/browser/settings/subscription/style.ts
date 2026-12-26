export const style = `
[data-subscription-settings] { display:block; container-type:inline-size; }
.sub-body { color:var(--ink); font-size:14px; line-height:1.55; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; padding-bottom:56px; }
.sub-body p { color:var(--muted); margin:0; }
.sub-body .sub-head, .sub-body .sub-actions, .sub-body .sub-tabs, .sub-body .sub-tab-group, .sub-body .sub-tools { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.sub-body .sub-head { justify-content:space-between; margin-bottom:16px; }
.sub-body .sub-head h1 { margin:0; font-size:22px; font-weight:var(--weight-title,600); letter-spacing:-.02em; color:var(--ink); line-height:1.3; }
.sub-body .sub-space { font-size:12px; color:var(--ink-soft,var(--muted)); padding:3px 10px; border-radius:999px; border:1px solid var(--line); background:var(--surface-soft,color-mix(in srgb,var(--ink) 4%,transparent)); }
.sub-body h2 { color:inherit; font-size:22px; font-weight:var(--weight-title,600); letter-spacing:-.015em; margin:0; line-height:1.25; }

/* Hero plan card */
.sub-body .sub-hero { position:relative; isolation:isolate; overflow:hidden; padding:24px 26px; border:1px solid #3f5278; border-radius:var(--r-card,16px); background:radial-gradient(ellipse at 82% 132%,#3b5991,transparent 58%),linear-gradient(120deg,#242f47,#172138); color:#f4f7ff; box-shadow:inset 0 1px 0 rgba(255,255,255,.08); }
.sub-body .sub-hero .art { stroke:none; position:absolute; height:100%; width:55%; right:0; top:0; z-index:-1; pointer-events:none; }
.sub-body .sub-hero-content { max-width:min(100%, 420px); }
.sub-body .sub-hero-title { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.sub-body .sub-badge { display:inline-flex; align-items:center; gap:6px; color:#8ef0c8; background:rgba(100,216,173,.13); border:1px solid rgba(129,228,191,.22); padding:3px 10px; font-size:12px; font-weight:500; border-radius:999px; line-height:1.35; }
.sub-body .sub-badge::before { content:""; width:6px; height:6px; border-radius:50%; background:#5ee6b5; box-shadow:0 0 0 2px rgba(94,230,181,.24); }
.sub-body .sub-hero-meta { display:flex; flex-wrap:wrap; align-items:center; gap:8px; color:rgba(220,230,250,.82); margin:10px 0 0; font-size:13.5px; }
.sub-body .sub-hero-price { color:#f5f8ff; font-weight:600; }
.sub-body .sub-dot { opacity:.55; }
.sub-body .sub-hero-next { color:rgba(212,224,248,.86); margin:6px 0 0; font-size:13px; }
.sub-body .sub-hero .sub-actions { margin-top:20px; gap:10px; }
.sub-body .sub-hero .sub-readonly { font-size:13px; color:rgba(214,224,248,.82); }
.sub-body .sub-hero .mw-btn { background:#f0f5ff; color:#162038; border:1px solid transparent; font-weight:500; padding-inline:16px; transition:filter var(--dur-hover,130ms) var(--ease-quint,ease), background-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-hero .mw-btn--secondary { color:#eff4ff; background:rgba(22,32,56,.48); border-color:rgba(255,255,255,.26); }
.sub-body .sub-hero .mw-btn:hover:not(:disabled) { filter:brightness(.94); }
.sub-body .sub-hero .mw-btn--secondary:hover:not(:disabled) { background:rgba(255,255,255,.12); filter:none; }
.sub-body .sub-hero .mw-btn:focus-visible { outline:2px solid #b6ceff; outline-offset:2px; }

/* Usage metrics */
.sub-body .sub-metrics, .sub-body .sub-options { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin:20px 0 24px; }
.sub-body .sub-metric { display:grid; gap:10px; align-content:start; padding:16px 18px; border-radius:var(--r-card,12px); background:var(--surface-soft,color-mix(in srgb,var(--ink) 3%,transparent)); border:1px solid var(--line); }
.sub-body .sub-metric-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.sub-body .sub-metric-head b { color:var(--ink-soft,var(--muted)); font-size:13px; font-weight:500; }
.sub-body .sub-pct { font-size:12px; font-weight:500; color:var(--muted); }
.sub-body .sub-metric-val { display:flex; align-items:baseline; flex-wrap:wrap; gap:6px; line-height:1.15; }
.sub-body .sub-metric-val strong { font-size:28px; font-weight:var(--weight-title,600); letter-spacing:-.025em; color:var(--ink); }
.sub-body .sub-unit { font-size:13px; color:var(--muted); }
.sub-body .sub-metric-meta { font-size:12.5px; color:var(--muted); min-height:19px; }
.sub-body .sub-exact { cursor:help; }
.sub-body .sub-exact:hover { text-decoration:underline dotted color-mix(in srgb,currentColor 45%,transparent); text-underline-offset:4px; }
.sub-body progress { display:block; width:100%; height:6px; border:0; border-radius:999px; overflow:hidden; appearance:none; background:color-mix(in srgb,var(--ink) 9%,transparent); }
.sub-body progress::-webkit-progress-bar { background:color-mix(in srgb,var(--ink) 9%,transparent); border-radius:999px; }
.sub-body progress::-webkit-progress-value { background:#7ea4ff; border-radius:999px; transition:width var(--dur-move,220ms) var(--ease-quint,ease); }
.sub-body [data-cloud] progress::-webkit-progress-value { background:#b49af9; }
.sub-body progress[data-low="true"]::-webkit-progress-value { background:var(--amber,#e69d38); }
.sub-body progress::-moz-progress-bar { background:#7ea4ff; border-radius:999px; }
.sub-body [data-cloud] progress::-moz-progress-bar { background:#b49af9; }
.sub-body progress[data-low="true"]::-moz-progress-bar { background:var(--amber,#e69d38); }

/* Notice & state */
.sub-body .sub-notice { margin:0 0 16px; padding:10px 14px; border-radius:var(--r-row,10px); background:var(--accent-soft,color-mix(in srgb,var(--accent,#6d94ff) 12%,transparent)); color:var(--ink); font-size:13px; }
.sub-body .sub-empty { padding:24px 8px; text-align:center; font-size:13px; color:var(--muted); }
.sub-body .sub-state-box { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:14px 16px; margin:12px 0; border-radius:var(--r-row,10px); border:1px solid var(--line); background:var(--surface-soft,transparent); }
.sub-body [role="alert"] { color:var(--red,#e05d5d); font-size:13px; }
.sub-body .sub-pager { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:14px 4px 0; }
.sub-body .sub-pager-info { font-size:12.5px; color:var(--muted); font-variant-numeric:tabular-nums; }
.sub-body .sub-pager-loading { margin:10px 4px 0; font-size:12.5px; color:var(--muted); text-align:end; }
.sub-body .sub-pager .mw-pagination__page { min-width:30px; height:30px; font-size:12.5px; cursor:pointer; }
.sub-body .sub-pager .mw-pagination__nav { padding:0 11px; }
.sub-body .sub-pager .mw-pagination__gap { display:inline-flex; align-items:center; justify-content:center; min-width:24px; height:30px; color:var(--muted); font-size:12.5px; user-select:none; }

/* Tabs & toolbar */
.sub-body .sub-tabs { justify-content:space-between; border-bottom:1px solid var(--line); gap:12px; padding-bottom:0; }
.sub-body .sub-tab-group { gap:20px; }
.sub-body .sub-tab-group > button { appearance:none; font:inherit; font-size:14px; border:none; background:transparent; color:var(--muted); cursor:pointer; padding:10px 2px 12px; position:relative; transition:color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-tab-group > button:hover { color:var(--ink); }
.sub-body .sub-tab-group > button[aria-pressed="true"] { color:var(--ink); font-weight:600; box-shadow:inset 0 -2px 0 var(--accent,currentColor); }
.sub-body .sub-tab-group > button:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:-2px; border-radius:4px; }
.sub-body .sub-tools { gap:8px; padding-bottom:6px; margin-inline-start:auto; }
.sub-body .sub-tools > :is(.mw-select-picker,select) { width:auto; flex:0 0 auto; }
.sub-body .sub-tools .mw-select-picker__trigger { min-width:108px; }
.sub-body .sub-refresh { display:inline-flex; align-items:center; gap:6px; color:var(--ink-soft,var(--muted)); }
.sub-body .sub-refresh:hover:not(:disabled) { color:var(--ink); }
.sub-body .sub-refresh.is-spinning svg { animation:sub-spin .75s linear infinite; }
@keyframes sub-spin { to { transform:rotate(360deg); } }

/* Ledger & Orders list */
.sub-body .sub-note { font-size:12px; color:var(--muted); margin:10px 0 4px; line-height:1.5; }
.sub-body .sub-cost { display:grid; grid-template-columns:minmax(0,3fr) repeat(3,minmax(68px,1fr)) 20px; align-items:center; gap:12px; text-align:end; padding:12px 10px; font-size:13px; }
.sub-body .sub-cost > :first-child { text-align:start; min-width:0; }
.sub-body .sub-cost-labels { border-bottom:1px solid var(--line); padding:10px 10px 8px; font-size:12px; font-weight:500; color:var(--muted); }
.sub-body .sub-labels, .sub-body .sub-order { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(0,1.2fr) minmax(72px,.7fr) 20px; gap:12px; align-items:center; padding:12px 10px; font-size:13px; }
.sub-body .sub-labels { border-bottom:1px solid var(--line); padding:10px 10px 8px; font-size:12px; font-weight:500; color:var(--muted); }
.sub-body :is(.sub-labels,.sub-order) > :nth-child(3) { text-align:end; }
.sub-body .sub-order-meta { display:flex; flex-wrap:wrap; align-items:center; gap:8px; color:var(--muted); font-size:12.5px; }

.sub-body .sub-item { border-bottom:1px solid var(--line); }
.sub-body .sub-item > summary { cursor:pointer; list-style:none; border-radius:var(--r-row,8px); transition:background-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-item > summary::-webkit-details-marker { display:none; }
.sub-body .sub-item > summary:hover { background:color-mix(in srgb,var(--ink) 4%,transparent); }
.sub-body .sub-item > summary:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:-2px; }
.sub-body .sub-item > summary::after { content:""; width:6px; height:6px; justify-self:center; border-right:1.5px solid var(--muted); border-bottom:1.5px solid var(--muted); transform:translateY(-2px) rotate(45deg); transition:transform var(--dur-hover,130ms) var(--ease-quint,ease), border-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-item > summary:hover::after { border-color:var(--ink); }
.sub-body .sub-item[open] > summary::after { transform:translateY(1px) rotate(-135deg); border-color:var(--ink-soft,var(--ink)); }

.sub-body .sub-task { display:grid; gap:3px; min-width:0; }
.sub-body .sub-task-head { display:flex; flex-wrap:wrap; align-items:center; gap:6px 8px; min-width:0; }
.sub-body .sub-task-head b { color:var(--ink); font-weight:600; font-size:13.5px; }
.sub-body .sub-call-purpose { color:var(--ink); font-weight:500; font-size:13px; }
.sub-body .sub-chip { display:inline-block; font-size:11.5px; line-height:1.35; color:var(--ink-soft,var(--muted)); background:color-mix(in srgb,var(--ink) 6%,transparent); padding:1px 7px; border-radius:var(--r-tag,6px); max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sub-body .sub-task-meta { display:block; font-size:12px; color:var(--muted); line-height:1.45; }
.sub-body .sub-status.is-ok { color:var(--green,#2eb886); }
.sub-body .sub-status.is-pending { color:var(--accent,#7ea4ff); }
.sub-body .sub-status.is-warn { color:var(--amber,#e69d38); }
.sub-body .sub-status.is-done, .sub-body .sub-status.is-muted { color:var(--muted); }

/* Numeric hierarchy in rows */
.sub-body .sub-num-muted { color:var(--muted); }
.sub-body .sub-return { color:color-mix(in srgb,var(--green,#23c48e) 82%,var(--ink)); }
.sub-body .sub-actual { color:var(--ink); font-weight:600; }
.sub-body .sub-actual.is-pending { color:var(--accent,#7ea4ff); font-weight:500; }
.sub-body .is-zero { color:var(--muted); font-weight:400; opacity:.72; }

/* Expanded detail container */
.sub-body .sub-detail { margin:2px 0 12px; padding:6px 0 10px; border-radius:var(--r-row,10px); background:var(--surface-soft,color-mix(in srgb,var(--ink) 3.5%,transparent)); border:1px solid color-mix(in srgb,var(--line) 85%,transparent); }
.sub-body .sub-detail > p { font-size:12px; color:var(--muted); margin:4px 10px 0; }
.sub-body .sub-detail > p:first-child { margin-top:4px; }
.sub-body .sub-call { padding:8px 10px; border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent); font-size:12.5px; }
.sub-body .sub-call:last-of-type { border-bottom:none; }
.sub-body .sub-detail-foot { padding:8px 10px 0; border-top:1px solid color-mix(in srgb,var(--line) 75%,transparent); margin-top:4px; }
.sub-body .sub-detail-foot > p { font-size:12px; color:var(--muted); margin:4px 0 0; }
.sub-body .sub-detail-foot > p:first-child { margin-top:0; }
.sub-body .sub-detail-ref code { font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); font-size:11.5px; color:var(--ink-soft,var(--muted)); }

/* Plan chooser & confirm dialog */
.sub-body article, .sub-body dialog { color:var(--ink); background:var(--surface,Canvas); padding:22px 24px; border-radius:var(--r-card,14px); border:1px solid var(--line); }
.sub-body .sub-back { margin-bottom:10px; padding:0; color:var(--muted); }
.sub-body .sub-cycle { display:inline-flex; gap:4px; padding:4px; border-radius:var(--r-control,10px); background:var(--surface-soft,color-mix(in srgb,var(--ink) 5%,transparent)); border:1px solid var(--line); }
.sub-body .sub-seg { appearance:none; border:0; background:transparent; color:var(--muted); font:inherit; font-size:13px; font-weight:500; padding:6px 14px; border-radius:calc(var(--r-control,10px) - 3px); cursor:pointer; transition:background-color var(--dur-hover,130ms) var(--ease-quint,ease), color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-seg:hover { color:var(--ink); }
.sub-body .sub-seg[aria-pressed="true"] { background:var(--paper,var(--surface,Canvas)); color:var(--ink); box-shadow:var(--lift-1,0 1px 2px rgba(0,0,0,.16)); }
.sub-body .sub-seg:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:1px; }
.sub-body .sub-options article { display:flex; flex-direction:column; align-items:stretch; gap:12px; }
.sub-body .sub-plan-price { display:flex; align-items:baseline; gap:6px; color:var(--muted); }
.sub-body .sub-plan-price strong { font-size:30px; font-weight:var(--weight-title,600); letter-spacing:-.025em; color:var(--ink); }
.sub-body .sub-options article ul { flex:1; list-style:none; padding:0; margin:4px 0 8px; line-height:2.15; color:var(--ink-soft,var(--muted)); }
.sub-body .sub-options li::before { content:"✓"; color:#7ea4ff; margin-inline-end:10px; font-weight:600; }
.sub-body .sub-options article.sub-accent { color:#f4f7ff; background:linear-gradient(145deg,#253048,#1a2235); border-color:#4b5f88; }
.sub-body .sub-options article.sub-accent :is(.sub-plan-price,.sub-plan-price strong,ul) { color:#e6eeff; }
.sub-body .sub-options article.sub-accent .sub-plan-price strong { color:#ffffff; }
.sub-body .sub-options article.sub-accent button { background:#eff4ff; color:#162038; border-color:transparent; }
.sub-body .sub-confirm { width:400px; max-width:min(420px,90vw); margin:auto; border:0; box-shadow:var(--lift-3,0 18px 48px rgba(0,0,0,.4)); }
.sub-body .sub-confirm h2 { margin-bottom:10px; font-size:18px; }
.sub-body .sub-confirm p { margin:6px 0; font-size:13.5px; }
.sub-body .sub-confirm .sub-confirm-plan { color:var(--ink); font-weight:500; }
dialog.sub-confirm::backdrop { background:rgba(4,6,10,.64); }
.sub-body dialog .sub-actions { justify-content:flex-end; margin-top:18px; }

@media (prefers-reduced-motion:reduce) {
  .sub-body .sub-refresh.is-spinning svg { animation:none; }
  .sub-body * { transition:none !important; }
}

@container (max-width:620px) {
  .sub-body .sub-hero { padding:20px; }
  .sub-body .sub-hero .art { stroke:none; opacity:.34; }
  .sub-body .sub-metrics, .sub-body .sub-options { grid-template-columns:1fr; gap:12px; }
  .sub-body .sub-metric-val strong { font-size:24px; }
  .sub-body .sub-tabs { gap:8px; }
  .sub-body .sub-tab-group { gap:14px; }
  .sub-body .sub-order { grid-template-columns:minmax(0,1fr) auto 18px; gap:6px 10px; }
  .sub-body .sub-order-meta { grid-area:2/1/3/4; }
  .sub-body .sub-labels { display:none; }
  .sub-body .sub-cost { grid-template-columns:repeat(3,minmax(0,1fr)) 18px; padding:10px 6px; gap:6px 8px; }
  .sub-body .sub-cost > :first-child { grid-column:1/-1; }
  .sub-body .sub-cost-labels span:first-child { display:none; }
  .sub-body .sub-cost > :nth-child(2) { text-align:start; }
  .sub-body .sub-pager { justify-content:center; }
}
`;

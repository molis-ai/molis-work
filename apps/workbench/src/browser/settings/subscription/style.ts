export const style = `
[data-subscription-settings] { display:block; container-type:inline-size; }
.sub-body { color:var(--ink); font-size:14px; line-height:1.5; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; padding-bottom:56px; }
.sub-body p { color:var(--muted); margin:0; }
.sub-body .sub-head, .sub-body .sub-actions, .sub-body .sub-bar, .sub-body .sub-tab-group, .sub-body .sub-tools { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.sub-body .sub-head { justify-content:space-between; margin-bottom:18px; }
.sub-body .sub-head h1 { margin:0; font-size:22px; font-weight:var(--weight-title,600); letter-spacing:-.02em; color:var(--ink); line-height:1.3; }
.sub-body .sub-space { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--ink-soft,var(--muted)); padding:4px 10px; border-radius:999px; border:1px solid var(--line); background:var(--paper,var(--surface-soft,transparent)); }
.sub-body .sub-space::before { content:""; width:6px; height:6px; border-radius:50%; background:var(--accent,#7ea4ff); }
.sub-body h2 { color:inherit; font-size:22px; font-weight:var(--weight-title,600); letter-spacing:-.015em; margin:0; line-height:1.25; }

/* Hero plan card */
.sub-body .sub-hero { position:relative; isolation:isolate; overflow:hidden; padding:24px 26px; border:1px solid #3c4f75; border-radius:var(--r-card,16px); background:radial-gradient(ellipse at 82% 132%,#3c5b94,transparent 58%),linear-gradient(120deg,#232e46,#162036); color:#f4f7ff; box-shadow:inset 0 1px 0 rgba(255,255,255,.08); }
.sub-body .sub-hero .art { stroke:none; position:absolute; height:100%; width:55%; right:0; top:0; z-index:-1; pointer-events:none; }
.sub-body .sub-hero-content { max-width:min(100%, 420px); }
.sub-body .sub-hero-title { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.sub-body .sub-badge { display:inline-flex; align-items:center; gap:6px; color:#8ef0c8; background:rgba(100,216,173,.14); border:1px solid rgba(129,228,191,.24); padding:3px 10px; font-size:12px; font-weight:500; border-radius:999px; line-height:1.35; }
.sub-body .sub-badge::before { content:""; width:6px; height:6px; border-radius:50%; background:#5ee6b5; box-shadow:0 0 0 2px rgba(94,230,181,.24); }
.sub-body .sub-hero-meta { display:flex; flex-wrap:wrap; align-items:center; gap:8px; color:rgba(220,230,250,.82); margin:10px 0 0; font-size:13.5px; }
.sub-body .sub-hero-price { color:#fff; font-weight:600; }
.sub-body .sub-dot { opacity:.55; }
.sub-body .sub-hero-next { color:rgba(212,224,248,.86); margin:6px 0 0; font-size:13px; }
.sub-body .sub-hero .sub-actions { margin-top:20px; gap:10px; }
.sub-body .sub-hero .sub-readonly { font-size:13px; color:rgba(214,224,248,.82); }
.sub-body .sub-hero .mw-btn { background:#f0f5ff; color:#162038; border:1px solid transparent; font-weight:500; padding-inline:16px; transition:filter var(--dur-hover,130ms) var(--ease-quint,ease), background-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-hero .mw-btn--secondary { color:#eff4ff; background:rgba(22,32,56,.48); border-color:rgba(255,255,255,.26); }
.sub-body .sub-hero .mw-btn:hover:not(:disabled) { filter:brightness(.94); }
.sub-body .sub-hero .mw-btn--secondary:hover:not(:disabled) { background:rgba(255,255,255,.12); filter:none; }
.sub-body .sub-hero .mw-btn:focus-visible { outline:2px solid #b6ceff; outline-offset:2px; }

/* Dual usage metrics */
.sub-body .sub-metrics, .sub-body .sub-options { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin:16px 0 22px; }
.sub-body .sub-metric { display:grid; gap:10px; align-content:start; padding:16px 18px; border-radius:var(--r-card,12px); background:color-mix(in srgb,var(--ink) 2.5%,var(--paper,var(--surface,Canvas))); border:1px solid var(--line-strong,var(--line)); box-shadow:var(--shadow-soft,0 1px 2px rgba(0,0,0,.04)); }
.sub-body .sub-metric-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.sub-body .sub-metric-head b { color:var(--ink-soft,var(--muted)); font-size:12.5px; font-weight:500; }
.sub-body .sub-pct { font-size:12px; font-weight:500; color:var(--muted); }
.sub-body .sub-metric-val { display:flex; align-items:baseline; flex-wrap:wrap; gap:6px; line-height:1.15; }
.sub-body .sub-metric-val strong { font-size:28px; font-weight:var(--weight-title,600); letter-spacing:-.025em; color:var(--ink); }
.sub-body .sub-unit { font-size:13px; color:var(--muted); }
.sub-body .sub-metric-meta { font-size:12.5px; color:var(--muted); min-height:19px; }
.sub-body .sub-exact { cursor:help; }
.sub-body .sub-exact:hover { text-decoration:underline dotted color-mix(in srgb,currentColor 48%,transparent); text-underline-offset:4px; }
.sub-body progress { display:block; width:100%; height:6px; border:0; border-radius:999px; overflow:hidden; appearance:none; background:var(--line); }
.sub-body progress::-webkit-progress-bar { background:var(--line); border-radius:999px; }
.sub-body progress::-webkit-progress-value { background:#7ea4ff; border-radius:999px; transition:width var(--dur-move,220ms) var(--ease-quint,ease); }
.sub-body [data-cloud] progress::-webkit-progress-value { background:#b49af9; }
.sub-body progress[data-low="true"]::-webkit-progress-value { background:var(--amber,#e69d38); }
.sub-body progress::-moz-progress-bar { background:#7ea4ff; border-radius:999px; }
.sub-body [data-cloud] progress::-moz-progress-bar { background:#b49af9; }
.sub-body progress[data-low="true"]::-moz-progress-bar { background:var(--amber,#e69d38); }

/* Notice & state */
.sub-body .sub-notice { margin:0 0 16px; padding:10px 14px; border-radius:var(--r-row,10px); background:var(--accent-soft,color-mix(in srgb,var(--accent,#6d94ff) 12%,transparent)); color:var(--ink); font-size:13px; }
.sub-body .sub-empty { padding:28px 16px; text-align:center; font-size:13px; color:var(--muted); }
.sub-body .sub-state-box { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:12px 16px; margin:12px 16px; border-radius:var(--r-row,10px); border:1px solid var(--line); background:var(--surface-soft,transparent); }
.sub-body [role="alert"] { color:var(--red,#e05d5d); font-size:13px; }

/* Unified Data Table Shell (.mw-table-wrap family) */
.sub-body .sub-shell { border:1px solid var(--line-strong,var(--line)); border-radius:var(--r-card,12px); background:color-mix(in srgb,var(--ink) 2%,var(--paper,var(--surface,Canvas))); box-shadow:var(--shadow-soft,0 1px 2px rgba(0,0,0,.04)); overflow:hidden; }
.sub-body .sub-bar { justify-content:space-between; gap:10px 16px; padding:0 16px; border-bottom:1px solid var(--line); background:var(--paper,var(--surface,Canvas)); }
.sub-body .sub-tab-group { gap:20px; }
.sub-body .sub-tab-group > button { appearance:none; font:inherit; font-size:13.5px; font-weight:500; border:none; background:transparent; color:var(--muted); cursor:pointer; padding:14px 2px; position:relative; transition:color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-tab-group > button:hover { color:var(--ink); }
.sub-body .sub-tab-group > button[aria-pressed="true"] { color:var(--ink); font-weight:600; }
.sub-body .sub-tab-group > button[aria-pressed="true"]::after { content:""; position:absolute; left:0; right:0; bottom:-1px; height:2px; border-radius:2px; background:var(--accent,currentColor); }
.sub-body .sub-tab-group > button:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:-2px; border-radius:4px; }
.sub-body .sub-tools { gap:8px; padding:8px 0; margin-inline-start:auto; }
.sub-body .sub-tools > :is(.mw-select-picker,select) { width:auto; flex:0 0 auto; }
.sub-body .sub-tools .mw-select-picker__trigger { min-width:108px; }
.sub-body .sub-refresh { display:inline-flex; align-items:center; gap:6px; color:var(--ink-soft,var(--muted)); }
.sub-body .sub-refresh:hover:not(:disabled) { color:var(--ink); }
.sub-body .sub-refresh.is-spinning svg { animation:sub-spin .75s linear infinite; }
@keyframes sub-spin { to { transform:rotate(360deg); } }

/* Subbar: type filters + inline note */
.sub-body .sub-subbar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 14px; padding:9px 16px; background:var(--surface-soft,color-mix(in srgb,var(--ink) 3%,transparent)); border-bottom:1px solid var(--line); font-size:12px; color:var(--muted); }
.sub-body .sub-type-filters { display:flex; flex-wrap:wrap; align-items:center; gap:4px; }
.sub-body .sub-type-pill { appearance:none; border:1px solid transparent; background:transparent; color:var(--muted); font:500 11.5px/1 inherit; padding:5px 9px; border-radius:6px; cursor:pointer; transition:background-color var(--dur-hover,130ms) var(--ease-quint,ease), color var(--dur-hover,130ms) var(--ease-quint,ease), border-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-type-pill:hover { color:var(--ink); background:var(--nav-hover,color-mix(in srgb,var(--ink) 5%,transparent)); }
.sub-body .sub-type-pill[aria-pressed="true"] { background:var(--rail,var(--paper,Canvas)); color:var(--ink); border-color:var(--line-strong,var(--line)); box-shadow:var(--lift-1,0 1px 2px rgba(0,0,0,.14)); }
.sub-body .sub-type-pill:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:1px; }
.sub-body .sub-note-inline { display:inline-flex; align-items:center; gap:6px; color:var(--muted); font-size:12px; }
.sub-body .sub-note-inline svg { flex:none; opacity:.78; }

/* 5-Column Ledger Table & 4-Column Orders Table */
.sub-body .sub-tbl-grid { display:grid; grid-template-columns:minmax(0,2.5fr) minmax(112px,1fr) minmax(58px,.62fr) minmax(58px,.62fr) minmax(72px,.72fr) 20px; align-items:center; gap:10px; padding:0 16px; }
.sub-body .sub-order-grid { display:grid; grid-template-columns:minmax(0,1.6fr) minmax(120px,1.05fr) minmax(82px,.7fr) minmax(76px,.65fr) 20px; align-items:center; gap:10px; padding:0 16px; }
.sub-body .sub-tbl-head { min-height:36px; background:var(--rail,color-mix(in srgb,var(--ink) 5%,var(--paper,Canvas))); border-bottom:1px solid var(--line-strong,var(--line)); font-size:11.5px; font-weight:600; color:var(--ink-soft,var(--muted)); letter-spacing:.01em; }
.sub-body .sub-tbl-head:not(.sub-order-head) > :nth-child(n+3):nth-child(-n+5) { text-align:end; }
.sub-body .sub-order-head > :nth-child(4) { text-align:end; }

.sub-body .sub-item { border-bottom:1px solid color-mix(in srgb,var(--line) 72%,transparent); }
.sub-body .sub-item:last-of-type { border-bottom:0; }
.sub-body .sub-item > summary { cursor:pointer; list-style:none; padding-top:11px; padding-bottom:11px; transition:background-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-item > summary::-webkit-details-marker { display:none; }
.sub-body .sub-item > summary:hover { background:var(--nav-hover,color-mix(in srgb,var(--ink) 3.5%,transparent)); }
.sub-body .sub-item[open] > summary { background:color-mix(in srgb,var(--accent,#7ea4ff) 6%,transparent); }
.sub-body .sub-item > summary:focus-visible { outline:var(--focus-stroke,2px solid var(--accent,currentColor)); outline-offset:-2px; }
.sub-body .sub-item > summary::after { content:""; width:6px; height:6px; justify-self:center; border-right:1.5px solid var(--muted); border-bottom:1.5px solid var(--muted); transform:translateY(-2px) rotate(45deg); transition:transform var(--dur-hover,130ms) var(--ease-quint,ease), border-color var(--dur-hover,130ms) var(--ease-quint,ease); }
.sub-body .sub-item > summary:hover::after { border-color:var(--ink); }
.sub-body .sub-item[open] > summary::after { transform:translateY(1px) rotate(-135deg); border-color:var(--accent,var(--ink)); }

/* Column 1: Task detail leads, semantic kind badge + model on line 2 */
.sub-body .sub-col-task { display:grid; gap:4px; min-width:0; }
.sub-body .sub-task-title { font-size:13.5px; font-weight:500; color:var(--ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.sub-body .sub-task-title.is-fallback { color:var(--ink-soft,var(--muted)); font-weight:400; }
.sub-body .sub-task-tags { display:flex; flex-wrap:wrap; align-items:center; gap:6px; font-size:11.5px; color:var(--muted); }
.sub-body .sub-kind { display:inline-flex; align-items:center; padding:1px 7px; border-radius:var(--r-tag,5px); font-size:11px; font-weight:500; line-height:1.5; }
.sub-body .sub-kind.t-chat { background:var(--accent-soft,rgba(126,164,255,.14)); color:var(--accent,#7ea4ff); }
.sub-body .sub-kind.t-task { background:color-mix(in srgb,#38bdf8 14%,transparent); color:color-mix(in srgb,#38bdf8 82%,var(--ink)); }
.sub-body .sub-kind.t-doc { background:color-mix(in srgb,#a78bfa 14%,transparent); color:color-mix(in srgb,#a78bfa 82%,var(--ink)); }
.sub-body .sub-kind.t-memory { background:color-mix(in srgb,var(--green,#23c48e) 14%,transparent); color:var(--green,#23c48e); }
.sub-body .sub-kind.t-review { background:color-mix(in srgb,var(--amber,#e69d38) 14%,transparent); color:var(--amber,#e69d38); }
.sub-body .sub-kind.t-other { background:color-mix(in srgb,var(--ink) 7%,transparent); color:var(--ink-soft,var(--muted)); }
.sub-body .sub-model-meta { color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

/* Column 2: Time & Status */
.sub-body .sub-col-time { display:grid; gap:3px; min-width:0; }
.sub-body .sub-time-main { font-size:12.5px; color:var(--ink-soft,var(--muted)); white-space:nowrap; }
.sub-body .sub-status-line { display:inline-flex; align-items:center; gap:5px; font-size:11.5px; color:var(--muted); }
.sub-body .sub-status-line::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--faint,var(--muted)); flex:none; }
.sub-body .sub-status-line.s-done::before { background:var(--green,#23c48e); }
.sub-body .sub-status-line.s-pending { color:var(--accent,#7ea4ff); }
.sub-body .sub-status-line.s-pending::before { background:var(--accent,#7ea4ff); }
.sub-body .sub-status-line.s-warn { color:var(--amber,#e69d38); }
.sub-body .sub-status-line.s-warn::before { background:var(--amber,#e69d38); }

/* Columns 3-5: Numeric hierarchy */
.sub-body .sub-col-num { text-align:end; font-size:13px; white-space:nowrap; }
.sub-body .sub-col-num.sub-status-line { justify-content:flex-end; width:100%; font-size:12.5px; }
.sub-body .sub-col-mixed { display:grid; justify-items:end; gap:2px; }
.sub-body .sub-num-muted { color:var(--muted); }
.sub-body .sub-return { color:color-mix(in srgb,var(--green,#23c48e) 86%,var(--ink)); }
.sub-body .sub-actual { color:var(--ink); font-weight:600; font-size:13.5px; }
.sub-body .is-zero { color:var(--faint,var(--muted)); font-weight:400; opacity:.75; }

/* Orders badges */
.sub-body .sub-order-badge { display:inline-flex; align-items:center; padding:2px 8px; border-radius:999px; font-size:11.5px; font-weight:500; }
.sub-body .sub-order-badge.is-paid { background:color-mix(in srgb,var(--green,#23c48e) 14%,transparent); color:var(--green,#23c48e); }
.sub-body .sub-order-badge.is-pending { background:color-mix(in srgb,var(--amber,#e69d38) 14%,transparent); color:var(--amber,#e69d38); }
.sub-body .sub-order-badge.is-expired { background:color-mix(in srgb,var(--ink) 7%,transparent); color:var(--muted); }

/* Expanded Settlement Drawer */
.sub-body .sub-drawer { background:var(--surface-soft,color-mix(in srgb,var(--ink) 2.5%,transparent)); border-top:1px solid color-mix(in srgb,var(--line) 70%,transparent); padding:12px 16px 14px; display:grid; gap:10px; }
.sub-body .sub-formula-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 16px; padding:8px 12px; border-radius:var(--r-control,8px); background:var(--paper,var(--surface,Canvas)); border:1px solid color-mix(in srgb,var(--line) 75%,transparent); font-size:12px; color:var(--muted); }
.sub-body .sub-formula-eq { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
.sub-body .sub-formula-eq b { color:var(--ink); font-weight:600; }
.sub-body .sub-eq-ret { color:color-mix(in srgb,var(--green,#23c48e) 86%,var(--ink)); font-weight:500; }
.sub-body .sub-ref-code { font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace); font-size:11px; color:var(--muted); padding:2px 7px; border-radius:5px; background:var(--surface-soft,color-mix(in srgb,var(--ink) 4%,transparent)); border:1px solid color-mix(in srgb,var(--line) 70%,transparent); }
.sub-body .sub-subcalls { border-radius:var(--r-control,8px); border:1px solid color-mix(in srgb,var(--line) 75%,transparent); background:var(--paper,var(--surface,Canvas)); overflow:hidden; }
.sub-body .sub-subcall-row { display:grid; grid-template-columns:minmax(0,2.5fr) minmax(112px,1fr) minmax(58px,.62fr) minmax(58px,.62fr) minmax(72px,.72fr) 20px; align-items:center; gap:10px; padding:9px 12px; font-size:12.5px; border-bottom:1px solid color-mix(in srgb,var(--line) 65%,transparent); }
.sub-body .sub-subcall-row:last-child { border-bottom:0; }
.sub-body .sub-subcall-title { display:flex; flex-wrap:wrap; align-items:center; gap:6px; color:var(--ink); font-weight:500; }
.sub-body .sub-subcall-meta { font-size:11.5px; color:var(--muted); margin-top:2px; }
.sub-body .sub-model-pill { display:inline-block; font-size:11px; padding:1px 6px; border-radius:4px; background:color-mix(in srgb,var(--ink) 7%,transparent); color:var(--ink-soft,var(--muted)); font-weight:400; }
.sub-body .sub-drawer-notes { display:grid; gap:4px; padding:0 4px; font-size:12px; color:var(--muted); }

/* Integrated Table Footer & Pagination */
.sub-body .sub-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:11px 16px; background:var(--rail,color-mix(in srgb,var(--ink) 4%,var(--paper,Canvas))); border-top:1px solid var(--line-strong,var(--line)); }
.sub-body .sub-foot-left { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.sub-body .sub-foot-left > :is(.mw-select-picker,select) { width:auto; flex:0 0 auto; }
.sub-body .sub-foot-left .mw-select-picker__trigger { min-width:92px; height:28px; font-size:12px; }
.sub-body .sub-size-select { height:28px; font-size:12px; padding-block:0; }
.sub-body .sub-pager-info { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; }
.sub-body .sub-pager-loading { margin:0; padding:8px 16px; font-size:12px; color:var(--muted); text-align:end; border-top:1px solid color-mix(in srgb,var(--line) 60%,transparent); }
.sub-body .sub-foot .mw-pagination__page { min-width:28px; height:28px; font-size:12.5px; cursor:pointer; }
.sub-body .sub-foot .mw-pagination__nav { padding:0 10px; }
.sub-body .sub-foot .mw-pagination__gap { display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:28px; color:var(--muted); font-size:12px; user-select:none; }

/* Plan chooser & confirm dialog */
.sub-body article, .sub-body dialog { color:var(--ink); background:var(--paper,var(--surface,Canvas)); padding:22px 24px; border-radius:var(--r-card,14px); border:1px solid var(--line); }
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
.sub-body .sub-note { font-size:12px; color:var(--muted); margin:10px 0 4px; line-height:1.5; }

@media (prefers-reduced-motion:reduce) {
  .sub-body .sub-refresh.is-spinning svg { animation:none; }
  .sub-body * { transition:none !important; }
}

@container (max-width:600px) {
  .sub-body .sub-hero { padding:20px; }
  .sub-body .sub-hero .art { stroke:none; opacity:.34; }
  .sub-body .sub-metrics, .sub-body .sub-options { grid-template-columns:1fr; gap:12px; }
  .sub-body .sub-metric-val strong { font-size:24px; }
}

@container (max-width:480px) {
  .sub-body .sub-bar { padding:0 12px; }
  .sub-body .sub-subbar { padding:8px 12px; }
  .sub-body .sub-tbl-head { display:none; }
  .sub-body .sub-tbl-grid, .sub-body .sub-subcall-row { grid-template-columns:repeat(3,minmax(0,1fr)) 20px; gap:6px 8px; padding-left:12px; padding-right:12px; }
  .sub-body .sub-col-task, .sub-body .sub-col-time { grid-column:1 / -1; }
  .sub-body .sub-col-time { display:flex; align-items:center; gap:10px; }
  .sub-body .sub-tbl-grid > .sub-col-num:nth-child(3), .sub-body .sub-subcall-row > .sub-col-num:nth-child(3) { text-align:start; }
  .sub-body .sub-order-grid { grid-template-columns:minmax(0,1fr) auto 20px; gap:6px 10px; padding-left:12px; padding-right:12px; }
  .sub-body .sub-drawer { padding:10px 12px 12px; }
  .sub-body .sub-foot { justify-content:center; padding:10px 12px; }
}
`;

import { mountEvaluation } from "./page.js";

/**
 * 设置 › 评测's own styles, added by its program when the page is shown (the shared stylesheet carries none of it, 63-2b). Tokens and sizes are the
 * design system's (docs/design/DESIGN.md, specs/screen-polish/p5-settings.md); the layout follows the approved sample (docs/design/whole-product/b-eval.js).
 */
const STYLES = `
  .ev-page { display: grid; gap: 16px; min-width: 0; }
  .ev-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-width: 0; max-width: 760px; }
  .ev-lead { margin: 0; font-size: 13px; line-height: 1.7; color: var(--ink-soft); }
  .ev-low { color: var(--muted); }
  .ev-ended { margin: 0 0 6px; color: var(--ink-soft); }
  .ev-small { font-size: 12px; line-height: 1.6; }
  .ev-xs { font-size: 11.5px; line-height: 1.5; }
  .ev-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .ev-wrap { flex-wrap: wrap; }
  .ev-gap { flex: 1 1 auto; }
  .ev-grow { flex: 1 1 200px; min-width: 0; }
  .ev-top { gap: 8px 24px; flex-wrap: wrap; align-items: baseline; }
  .ev-big { font-size: 32px; line-height: 40px; font-weight: var(--weight-title, 600); color: var(--ink); font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
  .ev-big small { font-size: .6em; font-weight: var(--weight-control, 500); color: var(--muted); }
  .ev-delta { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ev-delta--up { color: var(--green); }
  .ev-delta--down, .ev-bad { color: var(--red); }
  .ev-h2 { display: flex; align-items: center; gap: 8px; margin: 18px 0 2px; font-size: 13px; font-weight: var(--weight-title, 600); color: var(--ink); }
  .ev-h3 { display: block; margin: 14px 0 6px; font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); }
  .ev-say { margin: 2px 0 4px; font-size: 15px; line-height: 2; color: var(--ink); }
  .ev-token { display: inline-flex; align-items: center; gap: 4px; margin: 0 2px; padding: 0 8px; min-height: 28px; border: 0; border-radius: var(--r-control); background: var(--nav-hover);
    color: var(--ink); font: inherit; cursor: pointer; }
  .ev-token:hover:not(:disabled), .ev-token:focus-visible:not(:disabled), .ev-token[aria-expanded=true] { background: var(--nav-active, var(--nav-hover)); box-shadow: inset 0 0 0 1px var(--line); }
  .ev-token:disabled { background: transparent; color: var(--muted); cursor: default; padding-inline: 2px; }
  .ev-token svg { width: 14px; height: 14px; }
  .ev-go { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 8px; font-size: 12px; }
  .ev-box { padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper); }
  .ev-run { display: grid; gap: 10px; }
  .ev-bar { height: 4px; border-radius: 2px; background: var(--line); overflow: hidden; }
  .ev-bar > i { display: block; height: 100%; background: var(--accent); transition: width var(--dur-move, 220ms) var(--ease-quint); }
  .ev-spin { width: 12px; height: 12px; flex: none; border-radius: 50%; border: 2px solid var(--line); border-top-color: var(--accent); animation: ev-spin 1s linear infinite; }
  @keyframes ev-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .ev-spin { animation: none; } }
  .ev-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .ev-table th { padding: 6px 10px; text-align: left; font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); border-bottom: 1px solid var(--line); }
  .ev-table td { padding: 10px; vertical-align: top; border-bottom: 1px solid var(--line); }
  .ev-table tr:last-child td { border-bottom: 0; }
  @media (max-width: 600px) {
    .ev-sets th:last-child, .ev-sets td:last-child:not([colspan]) { display: none; }
    .ev-table th, .ev-table td { padding-inline: 6px; }
    .ev-table td:first-child { overflow-wrap: anywhere; }
  }
  .ev-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  td.ev-sub { padding: 0 10px 10px; }
  .ev-link { border: 0; padding: 0; background: none; color: var(--ink); font: inherit; font-weight: var(--weight-control, 500); cursor: pointer; text-align: left; }
  .ev-link:hover, .ev-link:focus-visible { text-decoration: underline; }
  .ev-q { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 6px 8px; border: 0; border-radius: var(--r-row); background: none; color: var(--ink); font: inherit;
    font-size: 13px; text-align: left; cursor: pointer; }
  .ev-q:hover, .ev-q:focus-visible { background: var(--nav-hover); }
  .ev-q--flat { cursor: default; }
  .ev-q--flat:hover { background: none; }
  .ev-q__title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ev-q__note { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--muted); }
  .ev-mark { display: inline-grid; place-items: center; width: 16px; flex: none; font-weight: 600; color: var(--muted); }
  .ev-mark svg { width: 14px; height: 14px; }
  .ev-mark--ok { color: var(--green); }
  .ev-mark--no { color: var(--red); }
  .ev-foot { margin-top: 12px; }
  .ev-apart__score { gap: 4px 14px; align-items: baseline; }
  .ev-run + .ev-apart__score { margin-top: 20px; }
  .ev-apart__score + .ev-small, .ev-items + .ev-small { margin: 0; }
  .ev-apart__score + .ev-small { margin-top: -8px; }
  .ev-apart__score strong { font-size: 20px; line-height: 28px; font-weight: var(--weight-title, 600); color: var(--ink); font-variant-numeric: tabular-nums; }
  .ev-items { display: grid; }
  .ev-item { display: flex; align-items: flex-start; gap: 10px; padding: 10px 0; font-size: 13px; line-height: 22px; color: var(--ink); }
  .ev-item > .ev-mark { height: 22px; }
  .ev-item__main { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .ev-item__why { font-size: 12px; line-height: 1.65; color: var(--ink-soft); }
  .ev-item__do { margin-top: 10px; }
  .ev-item__state { flex: none; font-size: 12px; }
  .ev-item__state:not(.ev-bad) { color: var(--muted); }
  .ev-points { margin: 4px 0 0; padding-inline-start: 18px; }
  .ev-turn { width: 8px; height: 8px; border-radius: 50%; background: var(--amber); }
  .mw-anchored-menu[popover] { position: fixed; inset: auto; margin: 0; overflow-y: auto; width: 320px; max-width: calc(100vw - 32px); }
  .ev-side { position: fixed; z-index: 50; top: calc(var(--desktop-titlebar-height, 56px) + var(--frame-gap, 16px)); right: 16px; bottom: calc(var(--dock-h, 0px) + 16px); width: min(380px, calc(100vw - 32px)); display: flex; flex-direction: column; border-radius: 16px;
    background: var(--popover); box-shadow: var(--sheet-shadow); }
  .ev-side__head { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 8px 0 18px; }
  .ev-side__head h2 { flex: 1 1 auto; margin: 0; font-size: 14px; font-weight: var(--weight-title, 600); color: var(--ink); }
  .ev-side__body { flex: 1 1 auto; overflow: auto; padding: 4px 18px 20px; font-size: 13px; }
  .ev-icon { display: inline-grid; place-items: center; width: 28px; height: 28px; flex: none; border: 0; border-radius: var(--r-control); background: none; color: var(--muted); cursor: pointer; }
  .ev-icon:hover, .ev-icon:focus-visible { background: var(--nav-hover); color: var(--ink); }
  .ev-icon svg { width: 14px; height: 14px; }
  .ev-q-title { margin: 0; font-size: 15.5px; font-weight: 600; line-height: 1.5; color: var(--ink); }
  .ev-seg { display: inline-flex; gap: 2px; margin: 12px 0 0; padding: 2px; border-radius: var(--r-control); background: var(--nav-hover); }
  .ev-seg button { min-height: 28px; padding: 0 12px; border: 0; border-radius: calc(var(--r-control) - 2px); background: none; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
  .ev-seg button[aria-pressed=true] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
  .ev-step { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; line-height: 1.5; }
  .ev-step .ev-mark { margin-top: 2px; }
  .ev-full { display: grid; gap: 4px; margin: 8px 0; }
  .ev-full h4 { margin: 6px 0 0; font-size: 12px; font-weight: var(--weight-control, 500); color: var(--muted); }
  .ev-full pre { margin: 0; padding: 8px 10px; max-height: 220px; overflow: auto; border-radius: var(--r-control); background: var(--nav-hover); font-size: 12px; line-height: 1.5;
    white-space: pre-wrap; overflow-wrap: anywhere; }
  .ev-why { width: 100%; margin-bottom: 8px; }
  .ev-chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 28px; padding: 0 4px 0 8px; border-radius: var(--r-control); background: var(--nav-hover); font-size: 12px; }
  .ev-chip > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ev-chip svg { width: 13px; height: 13px; flex: none; }
  .ev-paste { display: grid; gap: 6px; margin-top: 6px; }
  .ev-point { margin: 0 0 6px; }
  .ev-point .mw-input { flex: 1 1 auto; min-width: 0; }
  .ev-must { width: 64px; flex: none; min-height: 32px; border: 0; border-radius: var(--r-control); background: var(--nav-hover); color: var(--ink); font: inherit; font-size: 12px; cursor: pointer; }
  .ev-must.is-not { background: none; color: var(--red); box-shadow: inset 0 0 0 1px var(--line); }
  .ev-problem { margin: 8px 0 0; font-size: 12px; color: var(--red); }
  .ev-actions { margin-top: 16px; }
  #ev-request { width: 100%; }
  @media (max-width: 760px), (pointer: coarse) {
    .ev-token, .ev-q, .ev-seg button, .ev-must { min-height: var(--compact-h); }
    .ev-icon { min-width: var(--compact-h); min-height: var(--compact-h); }
  }
`;

function addEvaluationStyles(): void {
  if (document.querySelector("style[data-evaluation-styles]")) return;
  const style = document.createElement("style");
  style.dataset.evaluationStyles = "";
  style.textContent = STYLES;
  document.head.append(style);
}

const mounted = new WeakMap<HTMLElement, () => void>();
const bind = (scope: ParentNode) => {
  const roots = scope instanceof HTMLElement && scope.matches("[data-evaluation-settings]")
    ? [scope]
    : [...scope.querySelectorAll<HTMLElement>("[data-evaluation-settings]")];
  for (const root of roots) {
    const again = mounted.get(root);
    if (again) again();
    else {
      addEvaluationStyles();
      mounted.set(root, mountEvaluation(root));
    }
  }
};
bind(document);
document.addEventListener("molis-work:settings-embed", (event) => bind((event as CustomEvent<{ root?: ParentNode }>).detail?.root ?? document));

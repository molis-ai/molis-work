const BASE_SHELL_STYLES = `
  * { box-sizing: border-box; }
  html { width: 100%; height: 100%; height: 100dvh; overflow: hidden; overscroll-behavior: none; }
  body { width: 100%; height: 100dvh; min-height: 0; margin: 0; overflow: hidden; overscroll-behavior: none; }
  button, input, textarea, select { font: inherit; }
  button { color: inherit; }
  button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  svg { width: 1em; height: 1em; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  [hidden] { display: none !important; }
  .icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
  .app { min-width: 0; width: 100%; height: 100dvh; min-height: 0; overflow: hidden; display: grid; grid-template-rows: 58px minmax(0, 1fr); }
  .topbar { position: relative; min-width: 0; display: flex; align-items: center; border-bottom: 1px solid var(--line-strong); background: color-mix(in srgb, var(--rail) 82%, var(--paper)); box-shadow: var(--lift-1); z-index: 10; }
  .brand { min-width: 182px; height: 100%; padding: 0 32px; display: flex; align-items: center; gap: 12px; border-right: 1px solid var(--line); }
  .brand svg { color: var(--blue); font-size: 20px; stroke-width: 2.4; }
  .brand strong { font-size: 20px; letter-spacing: -.02em; }
  .project-context { min-width: 0; height: 100%; padding: 0 16px 0 24px; display: flex; align-items: center; gap: 8px; white-space: nowrap; color: var(--ink-soft); }
  .project-context small { color: var(--muted); }
  .project-context a { color: var(--blue-dark); font-size: 12px; font-weight: 400; text-decoration: none; }
  .project-context a:hover { text-decoration: underline; }
  .navigator-project { min-width: 0; padding: 12px 12px 8px; border-bottom: 1px solid var(--line-strong); background: color-mix(in srgb, var(--paper) 62%, var(--rail)); display: grid; gap: 8px; }
  .navigator-project-primary { min-width: 0; display: flex; align-items: center; gap: 8px; }
  .navigator-project-primary > strong { min-width: 0; flex: 1; overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
  .top-spacer { min-width: 0; flex: 1; }
  .top-action { height: 34px; margin-right: 12px; padding: 0 12px; border: 0; border-radius: 5px; background: transparent; color: var(--ink-soft); display: inline-flex; align-items: center; gap: 8px; font-weight: 400; cursor: pointer; white-space: nowrap; }
  a.top-action { color: var(--ink-soft); text-decoration: none; }
  .top-action:hover, a.top-action:hover { color: var(--ink); background: var(--nav-hover); }
  .top-action.is-current, a.top-action.is-current { color: var(--ink); background: var(--nav-active); }
  .top-action svg { font-size: 17px; }
  .workspace { position: relative; min-width: 0; min-height: 0; width: 100%; height: 100%; overflow: hidden; display: grid; grid-template-columns: var(--tree-width, clamp(280px, 22vw, 360px)) 5px minmax(0, 1fr); }
  .tree-pane { position: relative; min-width: 0; min-height: 0; overflow: hidden; display: grid; grid-template-rows: auto auto minmax(0, 1fr) 48px; background: color-mix(in srgb, var(--rail) 36%, var(--paper)); border-right: 1px solid var(--line-strong); container-type: inline-size; }
  .tree-resizer { position: relative; z-index: 3; cursor: col-resize; background: color-mix(in srgb, var(--rail) 36%, var(--paper)); touch-action: none; }
  .tree-resizer::before { content: ""; position: absolute; inset: 0 -5px; }
  .tree-resizer::after { content: ""; position: absolute; inset: 0 auto 0 2px; width: 1px; background: var(--line-strong); }
  .tree-resizer:hover::after, .tree-resizer:focus-visible::after, .tree-resizer.is-dragging::after { width: 2px; background: var(--blue); }
`;

export const TREE_DOCUMENT_STYLES = `
  .tree-chrome { position: relative; z-index: 4; padding: 12px 12px 8px; border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--rail) 55%, var(--paper)); display: grid; gap: 8px; }
  .tree-search { position: relative; display: flex; align-items: center; }
  .tree-search svg { position: absolute; left: 10px; color: var(--muted); pointer-events: none; }
  .tree-search input { width: 100%; height: 32px; padding: 0 48px 0 32px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); }
  .tree-search input:hover { border-color: color-mix(in srgb, var(--control-input) 72%, var(--ink)); }
  .tree-search input:focus { border-color: var(--ink); }
  .tree-search kbd { position: absolute; right: 8px; color: var(--faint); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; font: 12px/20px var(--font); background: var(--paper); }
  .tree-tools { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; min-width: 0; width: 100%; }
  .tree-create { flex: 1; min-width: 0; height: 28px; padding: 0 12px; border: 1px solid var(--line); border-radius: var(--radius-control, 8px); background: var(--paper); color: var(--ink); display: inline-flex; align-items: center; justify-content: center; gap: 8px; font: inherit; font-size: 12px; font-weight: 400; cursor: pointer; }
  .tree-create svg { width: 14px; height: 14px; flex: none; color: inherit; }
  .tree-create:hover { background: var(--nav-hover); }
  [data-tree-filter-trigger] { width: 28px; min-width: 28px; height: 28px; padding: 0; border: 1px solid var(--line); border-radius: var(--radius-control, 8px); background: var(--paper); color: var(--ink); display: inline-grid; place-items: center; flex: none; cursor: pointer; }
  [data-tree-filter-trigger] > span { display: none; }
  [data-tree-filter-trigger] svg { width: 14px; height: 14px; color: inherit; }
  [data-tree-filter-trigger]:is(:hover, .is-active, [aria-expanded="true"]) { background: var(--nav-hover); color: var(--ink); }
  .mw-collection-fold { margin: 0; border-top: 0; }
  .mw-collection-fold > summary { list-style: none; display: flex; align-items: center; gap: 8px; height: 28px; min-height: 28px; padding: 0 8px; border-radius: 5px; color: var(--muted); cursor: pointer; user-select: none; }
  .mw-collection-fold > summary::-webkit-details-marker, .mw-collection-fold > summary::marker { display: none; }
  .mw-collection-fold > summary:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-collection-fold > summary[aria-current="page"] { color: var(--ink); }
  .mw-collection-caret { display: grid; place-items: center; width: 16px; flex: none; }
  .mw-collection-caret svg { width: 12px; height: 12px; transform: rotate(-90deg); transition: transform 130ms var(--ease-quint); }
  .mw-collection-fold[open] > summary .mw-collection-caret svg { transform: rotate(0deg); }
  .mw-collection-mark { display: grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--tone-idle, var(--muted)); }
  .mw-collection-mark svg { width: 14px; height: 14px; }
  .mw-collection-fold > summary strong { flex: 1; min-width: 0; font-size: 11px; font-weight: var(--weight-control, 500); }
  .mw-collection-fold > summary small { font-variant-numeric: tabular-nums; font-size: 11px; color: var(--faint); }
  .mw-collection-fold:not([open]) > :not(summary) { display: none; }
  .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; color: var(--muted); font-size: 12px; }
  @media (prefers-reduced-motion: reduce) {
    .mw-collection-caret svg { transition: none; }
  }
  .tree-tool { height: 28px; padding: 0 8px; border: 0; border-radius: 4px; background: transparent; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: 12px; font-weight: 400; cursor: pointer; white-space: nowrap; text-decoration: none; }
  a.tree-tool { color: var(--muted); text-decoration: none; }
  .tree-tool:hover, a.tree-tool:hover { color: var(--ink); background: var(--nav-hover); }
  .tree-tool.is-current, .tree-tool.is-active, a.tree-tool.is-current { color: var(--ink); background: var(--nav-active); }
  .tree-tool svg { font-size: 13px; }
  .tree-tool small { color: var(--muted); font-variant-numeric: tabular-nums; font-weight: 400; }
  .tree-tool.is-current small { color: var(--ink); }
  @container (max-width: 300px) {
    .tree-tool span, .tree-tool small { display: none; }
    .tree-tool { width: 28px; padding: 0; justify-content: center; }
  }
  .tree-filter-control { position: static; display: flex; align-items: center; flex: none; }
  .tree-filter { position: absolute; z-index: 12; top: calc(100% + 4px); left: 10px; right: 10px; width: auto; max-height: min(430px, calc(100dvh - 68px)); overflow: auto; padding: 12px 16px 12px; color: var(--ink); background: var(--paper); box-shadow: var(--lift-3); }
  .tree-filter[hidden] { display: none; }
  .tree-filter > header { display: flex; align-items: baseline; gap: 12px; }
  .tree-filter > header strong { font-size: 13px; }
  .tree-filter > header .mw-btn { margin-left: auto; }
  .tree-filter > p { margin: 4px 0 12px; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .tree-filter-options { display: grid; max-height: 280px; overflow: auto; }
  .tree-filter-option { min-width: 0; min-height: 34px; padding: 4px 4px; border-top: 1px solid var(--line); display: grid; grid-template-columns: 17px minmax(0, 1fr) auto; align-items: center; gap: 8px; cursor: pointer; }
  .tree-filter-option:first-child { border-top: 0; }
  .tree-filter-option input { width: 15px; height: 15px; margin: 0; accent-color: var(--blue); }
  .tree-filter-option .mw-object-status { min-width: 0; white-space: normal; font-size: 12px; }
  .tree-filter-option small { color: var(--muted); font-size: 11px; }
  .tree-filter-summary { margin-bottom: 0 !important; padding-top: 8px; border-top: 1px solid var(--line); }
  .tree-scroll { min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 8px 12px 16px; }
  .tree-filter-empty { margin: 32px 4px; padding: 16px 12px; color: var(--muted); background: var(--page); font-size: 13px; line-height: 1.5; text-align: center; }
  .tree-filter-empty p { margin: 0 0 8px; }
  .tree-filter-empty .mw-btn { margin-top: 4px; }
  .mw-tree, .tree-children { list-style: none; padding: 0; margin: 0; }
  .tree-item { position: relative; }
  .tree-children { margin-left: 16px; padding-left: 8px; border-left: 1px solid var(--line); }
  .tree-item.is-collapsed > .tree-children { display: none; }
  .tree-item.is-collapsed > .tree-row .tree-toggle svg { transform: rotate(-90deg); }
  .tree-row { min-width: 0; min-height: 38px; display: flex; align-items: center; }
  .tree-toggle, .tree-guide { flex: 0 0 20px; width: 20px; height: 26px; border: 0; padding: 0; background: transparent; display: grid; place-items: center; color: var(--faint); }
  .tree-toggle { cursor: pointer; }
  .tree-toggle:hover { color: var(--ink); }
  .tree-node { min-width: 0; min-height: 34px; flex: 1; padding: 4px 8px; border: 0; border-radius: 4px; background: transparent; display: flex; align-items: center; cursor: pointer; text-align: left; }
  .tree-node:hover { background: var(--nav-hover); }
  .tree-node.is-selected { color: var(--ink); background: var(--nav-active); box-shadow: none; }
  .tree-copy { min-width: 0; flex: 1; display: grid; overflow: hidden; line-height: 1.2; }
  .tree-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: var(--weight-control, 500); }
  .tree-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--faint); font-size: 11px; letter-spacing: .02em; }
  .tree-node.is-selected .tree-copy small { color: var(--muted); }
  .tree-deps { display: grid; gap: 4px; margin: 0 0 8px 24px; }
  .tree-dep { width: 100%; min-width: 0; padding: 4px 8px 4px; border: 0; border-radius: 4px; background: transparent; color: inherit; display: flex; align-items: flex-start; gap: 8px; cursor: pointer; text-align: left; }
  .tree-dep:hover { background: var(--nav-hover); }
  .tree-dep-mark { flex: 0 0 auto; margin-top: 4px; color: var(--faint); }
  .tree-dep-mark svg { width: 12px; height: 12px; }
  .tree-dep-copy { min-width: 0; display: grid; gap: 1px; }
  .tree-dep-copy strong { color: var(--ink-soft); font-size: 11px; font-weight: var(--weight-control, 500); overflow-wrap: anywhere; }
  .tree-dep-copy small { color: var(--muted); font-size: 11px; font-weight: 400; line-height: 1.35; overflow-wrap: anywhere; }
  .tree-dep-copy em { font-style: normal; font-size: 11px; font-weight: 400; color: var(--muted); }
  .tree-dep.is-waiting em { color: var(--amber); }
  .tree-dep.is-ready em { color: var(--green); }
  .tree-dep.is-blocked em { color: var(--red); }
  .mw-object-status { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-size: 12px; font-weight: 400; }
  .mw-object-status--in_progress { color: var(--tone-progress, var(--blue)); }
  .mw-object-status--waiting_user { color: var(--tone-attention, var(--amber)); }
  .mw-object-status--blocked { color: var(--tone-blocked, var(--red)); }
  .mw-object-status--waiting { color: var(--tone-hold, var(--ink-soft)); }
  .mw-object-status--completed { color: var(--tone-done, var(--green)); }
  .mw-object-status--archived { color: var(--tone-quiet, var(--muted)); }
  .tree-node.is-selected .mw-object-status { color: var(--mw-object-status-tone, inherit); }
  .tree-footer { padding: 0 24px; border-top: 1px solid var(--line); display: flex; align-items: center; color: var(--ink-soft); background: color-mix(in srgb, var(--rail) 55%, var(--paper)); }
  .tree-footer small { margin-left: auto; color: var(--muted); }
  .document-pane { min-width: 0; overflow: auto; background: var(--paper); }
  .document-section { padding: 24px 0; border-bottom: 1px solid var(--line); scroll-margin-top: 58px; }
  .section-heading { margin: 0 0 12px; display: flex; align-items: flex-start; gap: 8px; }
  .section-heading > span { width: 22px; height: 22px; margin-top: 1px; display: grid; place-items: center; color: var(--ink-soft); }
  .section-heading h2 { margin: 0; font-size: 17px; letter-spacing: -.015em; }
  .section-heading p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  .document-subsection { margin: 16px 0 0 32px; padding-top: 16px; border-top: 1px solid var(--line); scroll-margin-top: 12px; }
  .document-subsection:first-of-type { margin-top: 8px; padding-top: 0; border-top: 0; }
  .contract-scope-status { margin: 12px 0 0; padding: 12px 12px; border-left: 2px solid var(--green); background: var(--green-soft); display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; }
  .contract-scope-status > svg { grid-row: 1 / 3; margin-top: 1px; color: var(--green); }
  .contract-scope-status strong { font-size: 12px; }
  .contract-scope-status span { color: var(--muted); font-size: 11px; }
  .contract-coverage-group { margin-top: 12px; }
  .contract-coverage-group > h4 { margin: 0 0 8px; font-size: 12px; }
  .contract-coverage-group > article { padding: 8px 12px; border: 1px solid var(--line); border-radius: 5px; background: var(--page); display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; }
  .contract-coverage-group > article + article { margin-top: 8px; }
  .contract-coverage-group article > small { color: var(--muted); }
  .contract-coverage-group article > p, .contract-coverage-group article > ul { grid-column: 1 / -1; }
  .contract-coverage-group article > p { margin: 0; color: var(--muted); font-size: 11px; }
  .contract-coverage-group article > ul { margin: 4px 0 0; padding-left: 16px; }
  .contract-coverage-group article button { padding: 0; border: 0; color: var(--ink); background: transparent; text-align: left; cursor: pointer; }
  .subsection-heading { margin: 0 0 12px; display: flex; align-items: flex-start; gap: 8px; }
  .subsection-heading > span { width: 20px; height: 20px; display: grid; place-items: center; color: var(--ink-soft); }
  .subsection-heading h3 { margin: 0; font-size: 15px; letter-spacing: -.01em; }
  .subsection-heading p { margin: 1px 0 0; color: var(--muted); font-size: 11px; }
  .business-copy { padding-left: 32px; color: var(--ink-soft); }
  .business-copy p { margin: 8px 0; }
  .business-copy .outcome { color: var(--ink); }
  .trash-summary { margin-left: 32px; color: var(--ink-soft); }
  .trash-summary p { margin: 8px 0; }
  .trash-restore-row { margin-left: 32px; display: flex; align-items: center; justify-content: space-between; gap: 16px; color: var(--ink-soft); }
  .trash-restore-row p { max-width: 62ch; margin: 0; }
  .draft-gaps { margin: 4px 0 12px 32px; padding: 12px 12px; border: 1px solid var(--line-strong); border-radius: 5px; background: var(--amber-soft); display: flex; align-items: center; gap: 16px; }
  .draft-gaps > div { min-width: 0; flex: 1; }
  .draft-gaps strong { color: var(--amber); }
  .draft-gaps p { margin: 4px 0 0; color: var(--ink); }
  .draft-gaps a { flex: 0 0 auto; color: var(--blue-dark); font-size: 12px; font-weight: 400; text-decoration: none; white-space: nowrap; }
  .draft-gaps a:hover { text-decoration: underline; }
  .doc-list { margin: 8px 0 0; padding-left: 16px; }
  .doc-list li { margin: 4px 0; }
  .empty-row { margin: 8px 0; color: var(--muted); font-size: 13px; }
  .empty-row--warning { padding: 12px 12px; color: var(--amber); background: var(--amber-soft); border-radius: 4px; }
  .clear-row { margin: 8px 0; display: flex; align-items: center; gap: 12px; color: var(--green); }
  .blocker-list, .check-list { list-style: none; padding: 0; margin: 4px 0 0; }
  .blocker-list li, .check-list li { display: flex; align-items: flex-start; gap: 12px; padding: 8px 0; }
  .blocker-list svg { flex: 0 0 auto; margin-top: 4px; color: var(--red); }
  .blocker-list span, .check-list li > span:last-child { display: grid; }
  .blocker-list small, .check-list small { color: var(--muted); }
  .check-box { flex: 0 0 15px; width: 15px; height: 15px; margin-top: 4px; border: 1px solid var(--line-strong); display: grid; place-items: center; }
  .check-box.is-checked { color: var(--action-ink); border-color: var(--action); background: var(--action); }
  .check-box svg { font-size: 12px; stroke-width: 3; }
`;

export const STYLES = BASE_SHELL_STYLES + TREE_DOCUMENT_STYLES;



/** Goals canvas, list, kanban, and document workspace styles (owned by Goals, PEQ-08). */
export const GOAL_CANVAS_STYLES = `
  .goals-stage-root { position: relative; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; }
  .goals-stage-root > .goal-canvas-shell, .immersive-plugin-stage > .goal-canvas-shell, .tab-pane-body > .goal-canvas-shell { position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: hidden; overscroll-behavior: contain; background: var(--canvas); container: goal-board / inline-size; }
  /* The page's head: its name and tools, then the filter and the views, from 32px down. */
  .goal-canvas-shell { --goal-toolbar-h: calc(44px + 2 * var(--control-h, 32px)); }
  .goal-canvas-shell [hidden] { display: none !important; }
  .goal-canvas-shell .goal-canvas-map { position: absolute; inset: 0; width: 100%; height: 100%; display: block; padding: 0; margin: 0; overflow: hidden; background: transparent; }
  .goal-canvas-shell .goal-kanban { position: absolute; inset: 0; display: none; overflow-x: auto; overflow-y: hidden; overscroll-behavior: contain; background: var(--canvas); }
  /* Below the toolbar, not under it: no row scrolls through its buttons. */
  .goal-canvas-shell .goal-stage-list { display: none; position: absolute; inset: calc(var(--goal-toolbar-h) + 20px) 0 0; z-index: 0; overflow: auto; overscroll-behavior: contain; padding-block: 0 32px; padding-inline: var(--mw-document-insets, var(--goal-axis, 24px)); }
  .goal-canvas-shell[data-board-view="list"] .goal-stage-list { display: block; }
  .goal-canvas-shell[data-board-view="list"] { background: none; }
  .goal-canvas-shell[data-board-view="list"] > [data-goal-momentum] { display: none !important; }
  .goal-canvas-shell[data-board-view="kanban"] > [data-goal-kanban] { display: flex; position: absolute; inset: 0; width: 100%; height: 100%; }
  .goal-canvas-shell[data-board-view="kanban"] > [data-goal-momentum] { display: none !important; }
  body.immersive-workbench [data-goal-stage-list] .tree-created-meta { display: inline-flex !important; }
  body.immersive-workbench [data-goal-stage-list] .tree-created-meta .tree-avatar { display: grid !important; }
  body.immersive-workbench [data-goal-stage-list] .tree-created-meta .tree-created { display: block !important; }
  .goal-stage-list .mw-collection-fold { margin: 0 0 12px; border: 0; }
  .goal-stage-list .mw-collection-fold > summary { display: flex; align-items: center; gap: 8px; height: 32px; min-height: 32px; padding: 0 8px; border-radius: 6px; color: var(--muted); list-style: none; cursor: pointer; }
  .goal-stage-list .mw-collection-fold > summary::-webkit-details-marker, .goal-stage-list .mw-collection-fold > summary::marker { display: none; }
  .goal-stage-list .mw-collection-fold > summary:hover { color: var(--ink); background: var(--nav-hover); }
  .goal-stage-list .mw-collection-fold > summary strong { font-size: 12px; font-weight: var(--weight-control, 500); }
  .goal-stage-list .mw-collection-fold > summary small { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--faint); }
  .goal-stage-list .mw-collection-caret { display: grid; place-items: center; width: 16px; height: 16px; color: var(--muted); }
  .goal-stage-list .mw-collection-caret svg { width: 12px; height: 12px; transition: transform 130ms var(--ease-quint); }
  .goal-stage-list .mw-collection-mark { display: grid; place-items: center; width: 16px; height: 16px; color: var(--tone-idle, var(--muted)); }
  .goal-stage-list .mw-collection-mark svg { width: 14px; height: 14px; }
  .goal-stage-list [data-goal-collection-fold="archive"] .mw-collection-mark { color: var(--tone-quiet, var(--muted)); }
  .goal-stage-list [data-goal-collection-fold="trash"] .mw-collection-mark { color: var(--tone-blocked, var(--red)); }
  .goal-stage-list .mw-collection-fold:not([open]) > summary .mw-collection-caret svg { transform: rotate(-90deg); }
  .goal-stage-list .mw-collection-empty { margin: 0; padding: 8px 8px 12px 24px; font-size: 12px; color: var(--muted); }
  .goal-stage-list .goal-tree { margin: 0; padding: 0; list-style: none; }
  .goal-stage-list .tree-item { margin: 0; padding: 0; }
  body.immersive-workbench .goal-stage-list .tree-row { display: block; min-height: 28px; padding: 0; }
  body.immersive-workbench .goal-stage-list .tree-toggle,
  body.immersive-workbench .goal-stage-list .tree-guide { flex: none; width: 16px; height: 28px; min-height: 28px; padding: 0; display: grid; place-items: center; border: 0; background: transparent; color: var(--muted); }
  .goal-stage-list .tree-toggle svg { width: 12px; height: 12px; }
  body.immersive-workbench .goal-canvas-shell .goal-stage-list .tree-children,
  body.immersive-workbench .goal-collection-shell .goal-stage-list .tree-children {
    margin: 0;
    margin-inline: 0;
    padding: 0;
    padding-inline: 0;
    border: 0;
  }
  body.immersive-workbench .goal-stage-list .tree-entry {
    display: grid;
    grid-template-columns: minmax(12rem, 1fr) minmax(6.25rem, .3fr) 4.75rem 8.5rem auto;
    grid-template-rows: var(--goal-row-h, 70px);
    column-gap: 12px;
    align-items: center;
    min-width: 0;
    height: var(--goal-row-h, 70px);
    min-height: var(--goal-row-h, 70px);
    padding: 0;
    border-block-end: 1px solid var(--line);
    border-radius: 0;
    overflow: visible;
  }
  /* A phone has room for the title and its status: the progress, relations and creator columns step aside instead of running off the screen.
     The title comes first: a long status gives way at 45% and is read whole from its tooltip. */
  @container plugin-stage (max-width: 760px) {
    body.immersive-workbench .goal-stage-list .tree-entry { grid-template-columns: minmax(0, 1fr) min(7.4em, 38%); }
    body.immersive-workbench .goal-stage-list .tree-entry > :is(.tree-progress, .tree-relations, .tree-created-meta) { display: none !important; }
  }
  /* A narrow column on a wide window is the same: the right side kept open beside Goals (07-S1) or a split leaves the five
     columns their ~648px row plus the list's 48px padding short. Collapse below 720px so the row keeps the title and its status
     rather than sliding sideways; 640 left a gap where both the row and the names still overflowed. */
  @container goal-board (max-width: 720px) {
    body.immersive-workbench .goal-stage-list .tree-entry { grid-template-columns: minmax(0, 1fr) min(7.4em, 38%); }
    body.immersive-workbench .goal-stage-list .tree-entry > :is(.tree-progress, .tree-relations, .tree-created-meta) { display: none !important; }
  }
  /* The column names: the rows' own grid, drawn once above them. Two columns (a phone, a narrow column) need no names. */
  .goal-canvas-shell .tree-columns { display: none; }
  body.immersive-workbench .goal-stage-list .tree-columns {
    display: grid; grid-template-columns: minmax(12rem, 1fr) minmax(6.25rem, .3fr) 4.75rem 8.5rem auto; column-gap: 12px; align-items: center;
    height: 32px; margin-block-end: 0; padding: 0; border-block-end: 1px solid var(--line);
    color: var(--muted); font-size: 11px; white-space: nowrap; user-select: none;
  }
  body.immersive-workbench .goal-stage-list .tree-columns > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .goal-stage-list .tree-columns > :first-child { padding-left: var(--tree-name-inset, 36px); }
  body.immersive-workbench .goal-stage-list .tree-columns > :last-child,
  .goal-stage-list .tree-created-meta { width: 8.5rem; text-align: right; }
  /* The two-column rows have no names to show. These rules follow the base one above because a media or container query adds no
     specificity: placed before it, they lost the cascade and the names stayed, wider than the narrow list (VUX-40). The names'
     own grid needs ~660px of list content, so 720px of container leaves the list's 48px padding room before showing them. */
  @container plugin-stage (max-width: 760px) {
    body.immersive-workbench .goal-stage-list .tree-columns { display: none; }
  }
  @container goal-board (max-width: 720px) {
    body.immersive-workbench .goal-stage-list .tree-columns { display: none; }
  }
  /* One focus target covers both the visible title and the latest update. */
  .tree-presentation-name { position: relative; display: grid; align-items: center; flex: 1; min-inline-size: 0; grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .tree-presentation-name .mw-presentation { pointer-events: none; }
  .tree-presentation-name .tree-node { position: absolute; inset-inline: 0; align-self: center; }
  .goal-row-summary { color: var(--muted); font-size: 13px; line-height: 1.5; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  body.immersive-workbench .goal-stage-list .tree-entry.is-selected .mw-presentation__tag > strong { color: var(--accent-strong); }
  body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-presentation__tag { display: flex; align-items: center; inline-size: 100%; gap: 8px; padding-inline: 0; background: none; box-shadow: none; font-size: 15px; white-space: nowrap; }
  body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-presentation__owner { display: none; }
  body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-presentation__tag > strong { font-size: 15px; font-weight: var(--weight-title); flex: 0 1 auto; min-inline-size: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-status { display: none; padding: 0; background: none; box-shadow: none; }
  body.immersive-workbench .goal-stage-list:not(:has(.tree-toggle)) .tree-guide { display: none; }
  body.immersive-workbench .goal-stage-list:not(:has(.tree-toggle)) .tree-leading { padding-left: 0; }
  body.immersive-workbench .goal-stage-list:not(:has(.tree-toggle)) .tree-columns { --tree-name-inset: 0px; }
  .goal-stage-list .tree-entry:hover { background: var(--nav-hover); }
  .goal-stage-list .tree-entry.is-selected { background: transparent; }
  body.immersive-workbench .goal-stage-list .tree-leading {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    width: 100%;
    grid-column: 1;
    grid-row: 1;
    padding-left: calc((var(--tree-depth, 0) + 1) * 16px);
  }
  body.immersive-workbench .goal-stage-list .tree-copy { display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; min-width: 0; flex: 1; width: 100%; overflow: hidden; }
  .goal-stage-list .tree-created-meta {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    grid-column: 5;
    grid-row: 1;
    min-width: 0;
    height: 28px;
    cursor: pointer;
  }
  .goal-stage-list .tree-avatar {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    font-size: 11px;
    font-weight: 400;
    line-height: 1;
    letter-spacing: 0;
    color: var(--ink);
    background: var(--rail);
    flex: none;
  }
  .goal-stage-list .tree-avatar.is-unknown {
    background: color-mix(in srgb, var(--muted) 14%, var(--paper));
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .goal-stage-list .tree-created { min-width: 0; color: var(--muted); font-size: 12px; text-align: right; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .goal-stage-list .tree-created.is-empty { visibility: hidden; }
  body.immersive-workbench .goal-stage-list .tree-node {
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
    width: 100%;
    height: var(--goal-row-h, 70px);
    min-height: var(--goal-row-h, 70px);
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
  }
  html[data-density="compact"] .goal-stage-list { --goal-row-h: 56px; }
  .goal-stage-list .tree-title-line { grid-column: 1; min-width: 0; overflow: hidden; }
  .goal-stage-list .tree-title-line strong { display: block; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .goal-stage-list .directory-row-state {
    display: flex;
    align-items: center;
    /* Start of the column, so the rings stand one above another down the list. */
    justify-content: flex-start;
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    overflow: hidden;
    font-size: inherit;
    font-weight: inherit;
  }
  body.immersive-workbench .goal-stage-list .goal-status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    font-size: 12px;
    font-weight: 400;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .goal-stage-list .goal-status svg { display: block;  flex: none; }
  .goal-stage-list .tree-progress { display: inline-flex; align-items: center; gap: 8px; grid-column: 3; grid-row: 1; min-width: 0; width: auto; margin: 0; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; }
  .goal-stage-list .tree-progress.is-empty { visibility: hidden; }
  .goal-stage-list .tree-progress > i { width: 34px; height: 2px; overflow: hidden; background: var(--line-strong); flex: none; }
  .goal-stage-list .tree-progress > i > b { display: block; width: var(--tree-progress); height: 100%; background: var(--green); }
  .goal-stage-list .tree-relations { position: relative; display: flex; align-items: center; grid-column: 4; grid-row: 1; min-width: 0; min-height: 28px; margin: 0; }
  .goal-stage-list .tree-relations.is-empty { visibility: hidden; }
  .goal-stage-list .tree-relations > summary {
    display: flex;
    align-items: center;
    max-width: 100%;
    height: 28px;
    min-height: 28px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    list-style: none;
    overflow: hidden;
  }
  .goal-stage-list .tree-relations > summary::-webkit-details-marker,
  .goal-stage-list .tree-relations > summary::marker { display: none; }
  .goal-stage-list .tree-relations-copy { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-variant-numeric: tabular-nums; }
  /* A prerequisite still open is waiting, not the person's turn: neutral words. Amber stays for what waits on the person. */
  .goal-stage-list .tree-relations.is-waiting .tree-relations-copy { color: var(--ink-soft); }
  .goal-stage-list .tree-relations.is-blocked .tree-relations-copy { color: var(--red); }
  .goal-stage-list .tree-relations.is-ready .tree-relations-copy { color: var(--green); }
  .goal-stage-list .tree-relations > summary:hover .tree-relations-copy { color: var(--ink); }
  .goal-stage-list .tree-relations .tree-deps {
    position: absolute;
    right: 0;
    top: calc(100% + 2px);
    z-index: 4;
    width: min(280px, 72vw);
    margin: 0;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    box-shadow: var(--surface-shadow);
  }
  .goal-kanban-board { display: flex; align-items: stretch; gap: 18px; box-sizing: border-box; min-width: 0; flex: 1; min-height: 0; height: 100%; width: 100%; padding: calc(var(--goal-toolbar-h) + 20px) var(--goal-axis, 20px) 12px; }
  .goal-kanban-column { flex: 1 1 0; width: auto; min-width: 0; height: 100%; display: flex; flex-direction: column; min-height: 0; overflow: hidden; position: relative; background: transparent; border: 0; border-radius: 0; }
  .goal-kanban-board:has([data-kanban-card]:not([hidden])) .goal-kanban-column:not(:has([data-kanban-card]:not([hidden]))) { display: none; }
  .goal-kanban-column > details { display: block; height: 100%; min-height: 0; overflow: hidden; }
  .goal-kanban-column > details > summary { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; padding: 0 0 8px; border-bottom: 1px solid var(--line); font-size: 13px; font-weight: 400; letter-spacing: -.011em; color: var(--ink); list-style: none; cursor: default; pointer-events: none; user-select: none; }
  .goal-kanban-column > details > summary::-webkit-details-marker, .goal-kanban-column > details > summary::marker { display: none; }
  .goal-kanban-chevron { display: none; width: 16px; height: 16px; color: var(--muted); flex: none; place-items: center; }
  .goal-kanban-chevron svg { display: block; width: 12px; height: 12px; }
  .goal-kanban-status { width: 16px; height: 16px; display: grid; place-items: center; flex: none; color: var(--ink-soft); }
  .goal-kanban-status svg { display: block; overflow: visible; }
  .goal-kanban-column[data-kanban-column="continue"] .goal-kanban-status { color: var(--tone-idle, var(--ink-soft)); }
  .goal-kanban-column[data-kanban-column="in_progress"] .goal-kanban-status { color: var(--tone-progress, var(--blue)); }
  .goal-kanban-column[data-kanban-column="waiting_user"] .goal-kanban-status { color: var(--tone-attention, var(--amber)); }
  .goal-kanban-column[data-kanban-column="waiting"] .goal-kanban-status { color: var(--tone-hold, var(--faint)); }
  .goal-kanban-column[data-kanban-column="blocked"] .goal-kanban-status { color: var(--tone-blocked, var(--red)); }
  .goal-kanban-column[data-kanban-column="completed"] .goal-kanban-status { color: var(--tone-done, var(--green)); }
  .goal-kanban-card > .goal-kanban-status { display: none; }
  .goal-kanban-group-name { min-width: 0; white-space: nowrap; }
  .goal-kanban-count { color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; flex: none; }
  .goal-kanban-empty { margin: 0; padding: 8px 12px; border: 1px dashed var(--line); border-radius: 6px; color: var(--muted); font-size: 12px; }
  .goal-kanban-column [data-kanban-cards] { position: absolute; inset: 36px 0 0; flex: none; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 0; padding: 0 0 8px; }
  .goal-kanban-card { flex: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; padding: 14px 0; color: var(--ink); border-bottom: 1px solid var(--line); text-align: left; cursor: pointer; }
  .goal-kanban-card:hover { background: var(--nav-hover); }
  .goal-kanban-card.is-selected strong { color: var(--accent-strong); }
  .goal-kanban-card strong, .goal-kanban-card-outcome { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .goal-kanban-card strong { font-size: 15px; line-height: 1.45; font-weight: var(--weight-title); }
  .goal-kanban-card-outcome { color: var(--muted); font-size: 13px; line-height: 1.55; }
  @container goal-board (min-width: 840px) {
    .goal-kanban-card > strong, .goal-kanban-card-outcome { min-height: 2lh; }
    .goal-kanban-card > strong { text-wrap: balance; }
  }
  .goal-kanban-card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; min-width: 0; }
  .goal-met { font-size: 13px; color: var(--muted); white-space: nowrap; }
  .goal-kanban-card-meta .goal-met { margin-inline-start: auto; }
  .goal-canvas-node .goal-met { grid-row: 3; grid-column: 2; align-self: end; justify-self: end; }
  .goal-canvas-node:has(small) .goal-met { display: none; }
  .goal-kanban-card-meta small { min-width: 0; color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  body.immersive-workbench .goal-kanban-card .goal-status { display: inline-flex; align-items: center; gap: 4px; width: max-content; max-width: 100%; min-height: 0; padding: 0; border: 0; border-radius: 0; background: transparent; font-size: 12px; font-weight: 400; color: var(--mw-object-status-tone); }
  .goal-kanban-card:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  @container goal-board (max-width: 839px) {
    .goal-canvas-shell[data-board-view="kanban"] > [data-goal-kanban] { display: block; top: calc(var(--goal-toolbar-h) + 20px); height: auto; overflow-x: hidden; overflow-y: auto; background: var(--paper); min-width: 0; max-width: 100%; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-board { flex-direction: column; align-items: stretch; gap: 8px; box-sizing: border-box; min-width: 0; max-width: 100%; flex: none; width: 100%; height: auto; min-height: 100%; margin: 0; padding: 4px var(--goal-axis, 20px) 24px; background: transparent; border: 0; border-radius: 0; overflow-x: hidden; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column { flex: none; width: auto; min-width: 0; max-width: 100%; height: auto; overflow: visible; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card { max-width: 100%; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-board:has([data-kanban-card]:not([hidden])) .goal-kanban-column:not(:has([data-kanban-card]:not([hidden]))) { display: none; }
  .goal-kanban-column > details { display: block; height: auto; overflow: visible; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details[open] { padding-bottom: 4px; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-chevron { display: grid; transition: transform 130ms var(--ease-quint); transform-origin: 50% 50%; }
    @media (prefers-reduced-motion: reduce) { .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-chevron { transition: none; } }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details[open] > summary .goal-kanban-chevron { transform: rotate(90deg); }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details > summary { display: flex; width: 100%; max-width: none; height: 32px; min-height: 32px; margin: 0; padding: 0 12px 0 8px; gap: 8px; border: 0; border-radius: 6px; font-size: 13px; font-weight: 400; color: var(--ink-soft); background: transparent; cursor: pointer; pointer-events: auto; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details[open] > summary { background: color-mix(in srgb, var(--ink) 4.5%, transparent); }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details > summary:hover { background: color-mix(in srgb, var(--ink) 6.5%, transparent); }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details > summary:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-group-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--ink-soft); }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-count { color: var(--faint); font-size: 13px; font-weight: 400; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column [data-kanban-cards] { position: static; inset: auto; overflow: visible; gap: 0; padding: 4px 0 0; height: auto; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-empty { display: none; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card > .goal-kanban-status { display: grid; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card { display: grid; grid-template-columns: 16px minmax(0, 1fr); align-items: center; gap: 8px; height: 36px; min-height: 36px; padding: 0 12px 0 32px; background: transparent; border: 0; border-radius: 6px; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card:hover { background: color-mix(in srgb, var(--ink) 4.5%, transparent); border-color: transparent; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card.is-selected { background: var(--nav-active); border-color: transparent; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card-outcome,
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card-meta { display: none; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card strong { grid-column: 2; grid-row: 1; display: block; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 20px; letter-spacing: -.011em; color: var(--ink); white-space: nowrap; text-overflow: ellipsis; -webkit-line-clamp: unset; -webkit-box-orient: unset; overflow: hidden; }
    .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card:focus-visible { outline-offset: var(--focus-stroke-inset); }
  }
  @container plugin-stage (max-width: 760px) {
    @container goal-board (max-width: 839px) {
      .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-board { padding: 4px var(--goal-axis, 20px) 16px; }
      .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-column > details > summary, .goal-canvas-shell[data-board-view="kanban"] .goal-kanban-card { height: 44px; min-height: 44px; }
    }
  }
  .goal-canvas-viewport { position: absolute; inset: 0; overflow: clip; touch-action: none; cursor: grab; background-image: radial-gradient(circle, color-mix(in srgb, var(--muted) 36%, transparent) .9px, transparent 1px); background-size: 22px 22px; }
  .goal-canvas-viewport.is-panning { cursor: grabbing; user-select: none; }
  .goal-canvas-world { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; }
  .goal-canvas-edges { position: absolute; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
  .goal-canvas-edges g path { fill: none; stroke: color-mix(in srgb, var(--muted) 62%, var(--line)); stroke-width: 1.5; }
  .goal-canvas-edges marker path { fill: var(--muted); }
  .goal-canvas-edges .is-selected-path path { stroke: var(--blue); stroke-width: 2; }
  .goal-canvas-node { position: absolute; inset: 0 auto auto 0; width: 258px; height: 190px; padding: 16px 16px 16px; display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto minmax(0, 1fr) auto; align-items: start; gap: 8px 12px; background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: 12px; text-align: left; cursor: pointer; touch-action: none; }
  .goal-canvas-open, .goal-canvas-frame { position: absolute; top: 10px; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 5px; color: var(--muted); background: transparent; cursor: pointer; }
  .goal-canvas-open { right: 10px; }
  .goal-canvas-frame { right: 42px; }
  .goal-canvas-open svg, .goal-canvas-frame svg { width: 16px; height: 16px; }
  .goal-canvas-open:hover, .goal-canvas-frame:hover { color: var(--ink); background: var(--nav-hover); }
  @media (hover: hover) and (pointer: fine) {
    .goal-canvas-open, .goal-canvas-frame { opacity: 0; }
    .goal-canvas-node:hover .goal-canvas-open, .goal-canvas-node:hover .goal-canvas-frame, .goal-canvas-node:focus-within .goal-canvas-open, .goal-canvas-node:focus-within .goal-canvas-frame, .goal-canvas-node.is-selected .goal-canvas-open, .goal-canvas-node.is-selected .goal-canvas-frame { opacity: 1; }
  }
  .goal-canvas-node > .goal-status { display: inline-flex; align-items: center; gap: 4px; grid-row: 3; grid-column: 1; align-self: end; width: max-content; padding: 0; border: 0; background: transparent; max-width: none; font-size: 12px; font-weight: 400; color: var(--mw-object-status-tone); }
  .goal-canvas-node:focus-visible, .goal-canvas-open:focus-visible, .goal-canvas-frame:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .goal-canvas-viewport.is-reject { background-color: color-mix(in srgb, var(--red) 6%, var(--canvas)); }
  .goal-canvas-node:hover { border-color: color-mix(in srgb, var(--ink) 22%, var(--line)); }
  .goal-canvas-node.is-complete { background: var(--paper); }
  .goal-canvas-node.is-expanded-node { visibility: hidden; }
  .goal-canvas-node strong { grid-column: 1 / -1; grid-row: 1; padding-right: 56px; font-size: 15px; line-height: 1.35; font-weight: var(--weight-control, 500); letter-spacing: -.018em; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .goal-canvas-node-outcome { grid-column: 1 / -1; grid-row: 2; color: color-mix(in srgb, var(--ink) 78%, var(--muted)); font-size: 13px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .goal-canvas-node small { grid-row: 3; grid-column: 2; align-self: end; padding: 0; border: 0; max-width: 16ch; text-align: right; color: var(--muted); font-size: 11px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .goal-canvas-integrity { position: absolute; top: 56px; left: 20px; z-index: 1; pointer-events: none; max-width: calc(100% - 140px); margin: 0; font-size: 12px; color: var(--muted); }
  .goal-canvas-tools { position: absolute; inset: auto 22px 18px; display: flex; justify-content: flex-end; align-items: center; gap: 12px; pointer-events: none; }
  .goal-canvas-tools > div { pointer-events: auto; display: flex; align-items: center; gap: 4px; padding: 4px; background: var(--paper); border: 0; border-radius: 11px; box-shadow: var(--shadow-raised); }
  .goal-canvas-tools button { width: var(--compact-h); height: var(--compact-h); display: grid; place-items: center; border: 0; background: transparent; color: var(--ink); cursor: pointer; border-radius: 6px; font-size: 17px; }
  .goal-canvas-tools button:hover { background: var(--nav-hover); }
  .goal-canvas-tools output { min-width: 48px; text-align: center; font-size: 12px; font-variant-numeric: tabular-nums; }
  .goal-canvas-tools svg { width: 16px; height: 16px; }
  /* One axis per view (91B-2): in the list and on the canvas the toolbar and the list sit on the wide measure (1152px), centred,
     so switching between them moves neither. The canvas fills the pane beneath. */
  :is(.goal-canvas-shell, .goal-collection-shell) { --goal-axis: max(20px, calc((100cqi - var(--measure-wide, 1152px)) / 2)); }
  /* The board fills the pane (本人 12-18), so its toolbar does too: one start and end line for the toolbar and the columns, the
     axis's 20px floor, which is also where the list and canvas sit on a pane narrower than the wide measure. */
  .goal-canvas-shell[data-board-view="kanban"] { --goal-axis: 20px; }
  .mw-page-head[data-goal-stage-chrome] { position: absolute; top: 16px; inset-inline: var(--mw-document-insets, var(--goal-axis, 20px)); z-index: 20; pointer-events: none; }
  .goal-canvas-shell:not([data-board-view="list"]) .mw-page-head[data-goal-stage-chrome] { inset-inline: var(--goal-axis); }
  /* The heading and its rows span the canvas; only what can be pressed in them takes the pointer. */
  [data-goal-stage-chrome] :is(a, button, input, label, .mw-anchored-menu, .mw-popover, [popover]) { pointer-events: auto; }
  body.immersive-workbench [data-goal-stage-chrome] .tree-chrome,
  body.immersive-workbench [data-goal-stage-chrome] .tree-tools { width: max-content; min-width: 0; justify-content: flex-start; flex-wrap: nowrap; background: transparent; border: 0; padding: 0; }
  body.immersive-workbench [data-goal-stage-chrome] .goal-board-switch { flex: none; gap: 20px; margin: 0; }
  body.immersive-workbench [data-goal-stage-chrome] :is(.tree-chrome, .tree-tools) { flex: none; }
  [data-goal-stage-chrome] .mw-page-head__views { justify-content: space-between; }
  body.immersive-workbench .goal-board-switch > .mw-toggle { gap: 6px; width: auto; min-width: 0; padding-inline: 0; grid-auto-flow: column; }
  body.immersive-workbench .goal-board-switch-label { font-size: 14px; white-space: nowrap; }
  @container plugin-stage (max-width: 480px) {
    body.immersive-workbench [data-goal-stage-chrome] .goal-board-switch { gap: 14px; }
    body.immersive-workbench .goal-board-switch .mw-toggle svg { display: none; }
  }
  @container plugin-stage (min-width: 641px) {
    body.immersive-workbench [data-goal-stage-chrome] [data-tree-filter-trigger] { width: auto; padding: 0 10px 0 8px; gap: 6px; grid-auto-flow: column; }
    body.immersive-workbench [data-goal-stage-chrome] [data-tree-filter-trigger] > span { display: inline; font-size: 12px; }
  }
  @container plugin-stage (max-width: 520px) {
    .goal-canvas-shell { --goal-toolbar-h: calc(40px + 2 * var(--control-h, 32px)); }
    body.immersive-workbench [data-goal-stage-chrome] [data-tree-filter-trigger] { width: 38px; min-width: 38px; }
  }
  @container plugin-stage (max-width: 760px) {
    body.immersive-workbench .goal-stage-list { --goal-row-h: 72px; }
    body.immersive-workbench .goal-stage-list .tree-leading { padding-left: min(calc(var(--tree-depth, 0) * 10px), 20%); gap: 0; }
    body.immersive-workbench .goal-stage-list .tree-leading :is(.tree-toggle, .tree-guide) { width: 24px; height: 44px; }
    body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-presentation__tag { block-size: auto; padding-block: 0; }
    body.immersive-workbench .goal-stage-list .tree-presentation-name .mw-presentation__tag > strong,
    body.immersive-workbench .goal-stage-list .tree-title-line strong {
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
      white-space: normal; overflow-wrap: anywhere; line-height: 18px;
    }
  }
  @media (pointer: coarse) {
    /* The switch has 4px of padding above and below its 44px controls. */
    .goal-canvas-shell { --goal-toolbar-h: 148px; }
    body.immersive-workbench [data-goal-stage-chrome] .goal-board-switch { height: 52px; }
    body.immersive-workbench .goal-stage-list { --goal-row-h: 72px; }
    /* Keep compact rows, but do not let their mouse-sized flex basis shrink the disclosure target. */
    body.immersive-workbench .goal-stage-list .tree-leading :is(.tree-toggle, .tree-guide) { flex: none; width: 44px; height: 44px; }
    body.immersive-workbench .goal-stage-list .tree-relations :is(summary, .tree-dep),
    body.immersive-workbench [data-goal-stage-chrome] :is([data-clear-status-filter], .tree-filter-option) { min-height: 44px; min-width: 44px; }
    .goal-stage-list .mw-collection-fold > summary { min-height: 44px; }
    body.immersive-workbench [data-goal-stage-chrome] :is(.mw-page-head__actions > .mw-btn, [data-tree-filter-trigger], .mw-toggle) { min-width: 44px; min-height: 44px; }
  }
  [data-goal-stage-chrome] .tree-filter-control { position: relative; z-index: 1; }
  [data-goal-stage-chrome] [data-tree-filter-trigger] { position: relative; z-index: 1; pointer-events: auto; }
  [data-goal-stage-chrome] .tree-filter { left: auto; right: 0; width: min(22rem, calc(100cqi - 40px)); max-width: calc(100cqi - 40px); }
  .goal-canvas-shell[data-expanded="true"] [data-goal-stage-chrome] { visibility: hidden; }
  .goal-board-switch { position: static; }
  .goal-canvas-shell[data-expanded="true"] .goal-canvas-integrity, .goal-canvas-shell[data-expanded="true"] .goal-canvas-tools, .goal-canvas-shell[data-expanded="true"] .goal-board-switch { visibility: hidden; }
  /* The canvas toolbar hides because an opened Goal covers the canvas — so ask whether it actually
   * does. Returning to Goals from a Goal tab leaves data-expanded set while nothing is expanded,
   * and keying on the flag alone stranded New Goal, the filters, the zoom and the board switch. */
  .goal-canvas-shell[data-expanded="true"]:not(:has([data-goal-node-workspace]:not([hidden])))
    :is([data-goal-stage-chrome], .goal-canvas-integrity, .goal-canvas-tools, .goal-board-switch) { visibility: visible; }
  .goal-canvas-empty.mw-empty {
    position: absolute; inset: 0; z-index: 1; pointer-events: none;
    display: grid; place-content: center; justify-items: center; align-content: center;
    gap: 8px; padding-block: 72px 88px; padding-inline: var(--mw-empty-insets, 32px); text-align: center; background: transparent;
  }
  .goal-canvas-empty svg { stroke-width: 1.6; }
  .goal-canvas-empty.mw-empty strong { font-size: 15px; font-weight: var(--weight-control, 500); letter-spacing: -.018em; line-height: 1.35; color: var(--ink); }
  .goal-canvas-empty.mw-empty p { margin: 0; max-width: 28ch; font-size: 13px; line-height: 1.5; color: var(--muted); }
  .goal-canvas-map [data-retry-goal-momentum] { position: absolute; bottom: 25px; left: 26px; }
  .goal-canvas-map [data-goal-momentum-status] { position: absolute; bottom: 74px; left: 26px; right: 26px; padding: 12px; background: var(--paper); color: var(--ink); font-size: 13px; }
  .goal-canvas-shell[data-expanded="true"]::before { content: none; }
  .goal-canvas-shell :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .goal-canvas-shell ::selection { background: var(--blue-soft); color: var(--ink); }
  .goal-canvas-shell :is(input, textarea) { caret-color: var(--blue); }
  @container plugin-stage (max-width: 600px) {
    .goal-canvas-tools { justify-content: flex-end; }
    .goal-canvas-node { width: 240px; }
    .goal-canvas-shell .event-form :is(input, textarea, select) { font-size: 16px; }
  }
  .goal-frame-surface { position: absolute; inset: 0; overflow: hidden; background: var(--canvas); }
  .goal-frame-canvas { position: absolute; inset: 0; overflow: hidden; touch-action: none; cursor: grab; background-color: var(--canvas); background-image: radial-gradient(circle, color-mix(in srgb, var(--muted) 36%, transparent) .9px, transparent 1px); background-size: 22px 22px; }
  .goal-frame-canvas.is-panning { cursor: grabbing; user-select: none; }
  .goal-frame-canvas.is-drop { background-color: color-mix(in srgb, var(--blue-soft) 42%, var(--canvas)); }
  .goal-frame-canvas.is-reject { background-color: color-mix(in srgb, var(--red) 6%, var(--canvas)); }
  .goal-frame-world { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; }
  .goal-frame-surface .frame-block { position: absolute; width: 232px; min-height: 0; padding: 16px 16px 12px; display: flex; flex-direction: column; gap: 12px; background: var(--paper); border: 1px solid var(--line); border-radius: 12px; text-align: left; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
  .goal-frame-surface .frame-block:hover { border-color: color-mix(in srgb, var(--ink) 20%, var(--line)); }
  .goal-frame-surface .frame-block-handle { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; cursor: grab; }
  .goal-frame-surface .frame-block-kind { display: block; font-size: 11px; font-weight: 400; color: var(--muted); }
  .goal-frame-surface .frame-block-handle strong { display: block; font-size: 12px; font-weight: var(--weight-control, 500); letter-spacing: -.01em; color: color-mix(in srgb, var(--ink) 70%, var(--muted)); overflow-wrap: anywhere; }
  .goal-frame-surface .frame-block > p { margin: 0; font-size: 13px; color: var(--ink); line-height: 1.5; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
  .goal-frame-surface .frame-block-close { display: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; align-items: center; justify-content: center; }
  .goal-frame-surface .frame-block-close svg { width: 14px; height: 14px; }
  .goal-frame-surface .frame-block-body { display: none; }
  .goal-frame-surface .frame-block.is-expanded { width: min(380px, 78vw); height: auto; max-height: 420px; z-index: 3; cursor: default; padding-bottom: 16px; }
  .goal-frame-surface .frame-block.is-expanded .frame-block-close { display: inline-flex; }
  .goal-frame-surface .frame-block.is-expanded .frame-block-handle strong { font-size: 15px; font-weight: var(--weight-control, 500); color: var(--ink); letter-spacing: -.018em; }
  .goal-frame-surface .frame-block.is-expanded > p, .goal-frame-surface .frame-block.is-expanded .frame-block-kind { display: none; }
  .goal-frame-surface .frame-block.is-expanded .frame-block-body { display: block; flex: 1; min-height: 0; overflow: auto; margin: 0; touch-action: pan-y; color: var(--ink); font-size: 13px; line-height: 1.55; user-select: text; -webkit-user-select: text; cursor: auto; }
  .goal-frame-surface .frame-block .frame-reading > h2 { display: none; }
  .goal-frame-surface .frame-block-status, .goal-frame-surface .frame-block-note { margin: 0 0 12px; color: var(--muted); font-size: 12px; }
  .goal-frame-surface .frame-block-body button[data-frame-block-retry] { margin-top: 8px; }
  .goal-frame-tools { z-index: 6; }

  .goal-frame-surface { display:flex; flex-direction:column; }
  .goal-frame-surface .frame-goal-summary { position:relative; z-index:2; flex:none; padding:16px 24px 16px; background:var(--paper); border-bottom:1px solid var(--line); }
  .goal-frame-surface .frame-goal-heading { display:flex; align-items:baseline; gap:12px; }
  .goal-frame-surface .frame-goal-heading h1 { margin:0; font-size:20px; line-height:1.4; font-weight: var(--weight-title, 600); overflow-wrap:anywhere; }
  .goal-frame-surface .frame-goal-heading > span { flex:none; font-size:12px; color:var(--muted); }
  .goal-frame-surface .frame-goal-summary > p { max-width:76ch; margin:8px 0 12px; color:var(--ink-soft); font-size:13px; line-height:1.7; }
  .goal-frame-surface .frame-goal-actions { display:flex; flex-wrap:wrap; gap:8px; }
  body.immersive-workbench .goal-frame-surface .frame-goal-summary { padding: 8px 12px 8px; }
  body.immersive-workbench .goal-frame-surface .frame-goal-heading { gap: 8px; }
  body.immersive-workbench .goal-frame-surface .frame-goal-heading h1 { font-size: 15px; line-height: 1.3; font-weight: var(--weight-title, 600); }
  body.immersive-workbench .goal-frame-surface .frame-goal-summary > p { margin: 4px 0 8px; font-size: 12px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  body.immersive-workbench .goal-frame-surface .frame-goal-actions { gap: 8px; }
  .goal-frame-surface [data-frame-goal-status] { display:inline-flex; gap:4px; align-items:center; min-height: 18px; padding: 1px 8px; border: 0; border-radius: 6px; background: color-mix(in srgb, var(--mw-object-status-tone, var(--muted)) 11%, transparent); color: var(--mw-object-status-tone, var(--ink-soft)); font-size: 12px; font-weight: 400; }
  .goal-frame-surface .frame-goal-actions svg { width:14px; height:14px; }
  .goal-frame-surface > .goal-frame-canvas { position:relative; inset:auto; flex:1; min-height:0; }
  .goal-frame-surface .frame-empty { position:absolute; inset:0; display:flex; flex-direction:column; justify-content:center; align-items:center; gap:12px; padding:32px; text-align:center; pointer-events:none; }
  .goal-frame-surface .frame-empty .mw-btn { pointer-events:auto; }
  .goal-frame-surface .frame-block:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .goal-frame-surface .frame-picker { width:min(560px, calc(100vw - 32px)); max-height:calc(100dvh - 48px); padding:0; border:0; border-radius:12px; background:var(--paper); color:var(--ink); box-shadow:var(--lift-3); }
  .goal-frame-surface .frame-picker[open] { display:flex; flex-direction:column; }
  .goal-frame-surface .frame-picker::backdrop { background:var(--scrim); }
  .goal-frame-surface .frame-picker > header, .goal-frame-surface .frame-picker > footer { display:flex; align-items:center; justify-content:space-between; gap:16px; flex:none; padding:16px 24px; }
  .goal-frame-surface .frame-picker > header h2 { margin:0; font-size:15px; }
  .goal-frame-surface .frame-picker > header button { width:var(--compact-h); height:var(--compact-h); }
  .goal-frame-surface .frame-picker-tools { display:flex; gap:8px; padding:0 24px 16px; flex:none; border-bottom:1px solid var(--line); }
  .goal-frame-surface .frame-picker-tools :is(input,select) { font:inherit; font-size:13px; min-height:var(--control-h); height:var(--control-h); padding:0 12px; border:1px solid var(--control-input); border-radius:var(--radius-control); color:var(--ink); background:var(--paper); box-shadow:none; }
  .goal-frame-surface .frame-picker-tools input { min-width:0; flex:1; }
  .goal-frame-surface .frame-picker-tools select { max-width:130px; }
  .goal-frame-surface .frame-picker-list { min-height:0; overflow:auto; overscroll-behavior:contain; padding:8px; }
  .goal-frame-surface .frame-picker-list > button { width:100%; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 12px; padding:12px; border:0; border-radius:6px; background:transparent; color:var(--ink); text-align:left; cursor:pointer; }
  .goal-frame-surface .frame-picker-list > button:hover:not(:disabled) { background:var(--nav-hover); }
  .goal-frame-surface .frame-picker-list strong { font-size:13px; font-weight: var(--weight-control, 500); overflow-wrap:anywhere; }
  .goal-frame-surface .frame-picker-list small { grid-column:1; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .goal-frame-surface .frame-picker-list button > span { grid-column:2; grid-row:1 / 3; align-self:center; color:var(--muted); font-size:12px; }
  .goal-frame-surface .frame-picker > footer { border-top:1px solid var(--line); }
  .goal-frame-surface .frame-picker > footer > span { color:var(--muted); font-size:12px; line-height:1.5; }
  @container plugin-stage (max-width: 760px) { .goal-frame-surface .frame-picker > header button, .goal-frame-surface .frame-picker > footer button { min-width:var(--compact-h); min-height:var(--compact-h); } .goal-frame-surface .frame-picker-tools :is(input,select) { min-height:44px; font-size:16px; } }
  @container plugin-stage (max-width: 760px) {
    .goal-frame-surface :is(.frame-picker, .frame-goal-actions, .frame-empty) { --control-h: var(--compact-h); }
    .goal-frame-surface .frame-goal-actions button, .goal-frame-surface .frame-empty button, .goal-frame-surface .frame-picker > header button { min-height: var(--compact-h); }
    .goal-frame-surface .frame-picker > header button { min-width: var(--compact-h); }
    .goal-frame-surface .frame-picker-tools :is(input, select) { font-size: 16px; }
  } @media (pointer: coarse) {
    .goal-frame-surface :is(.frame-picker, .frame-goal-actions, .frame-empty) { --control-h: 44px; }
    .goal-frame-surface .frame-goal-actions button, .goal-frame-surface .frame-empty button, .goal-frame-surface .frame-picker > header button { min-height: 44px; }
    .goal-frame-surface .frame-picker > header button { min-width: 44px; }
    .goal-frame-surface .frame-picker-tools :is(input, select) { font-size: 16px; }
  }
  .goal-frame-surface .frame-empty strong { font-size:15px; font-weight: var(--weight-title, 600); color:var(--ink); }
  .goal-frame-surface .frame-empty p { max-width:36ch; margin:0; color:var(--ink-soft); font-size:13px; line-height:1.6; }
  @container plugin-stage (max-width: 760px) { .goal-frame-surface .frame-goal-summary { padding:24px 16px; } .goal-frame-surface .frame-goal-heading { align-items:flex-start; flex-direction:column; gap:4px; } .goal-frame-surface .frame-goal-heading h1 { font-size:20px; } .goal-frame-surface .frame-goal-actions button { min-height:var(--compact-h); } }

  html[data-craft-still] .goal-canvas-node *::after { animation: none !important; }
  @container plugin-stage (max-width: 760px) {
    body.immersive-workbench .goal-frame-surface .frame-goal-actions button { min-height: var(--compact-h); }
  } @media (pointer: coarse) {
    body.immersive-workbench .goal-frame-surface .frame-goal-actions button { min-height: 44px; }
  }

`;

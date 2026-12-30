

/**
 * One open Goal (91B-2): a page of its own over the list, canvas or board (and over the archive and trash lists), the same wherever
 * it is opened from. The top bar holds the way back, named, and the Goal's 「···」; below it the document reads down one reading column
 * with one left edge for every block, its sub-pages (目标与要求, 完成要求, the record forms) included. Drawn last, and scoped under
 * `body.immersive-workbench` like the older document rules it replaces, so it wins over them.
 */
export const GOALS_DETAIL_STYLES = `
  .goal-collection-shell { position: absolute; inset: 0; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; container: goal-board / inline-size; }
  .goal-collection-shell [hidden] { display: none !important; }
  .goal-collection-shell > .goal-stage-list { position: relative; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding-block: 16px 32px; padding-inline: var(--mw-wide-insets, var(--goal-axis)); }
  /* An empty archive or trash says so above its list, and how a Goal gets there. */
  .goal-collection-empty { flex: none; padding-block: 40px 8px; padding-inline: var(--mw-wide-insets, var(--goal-axis)); }
  .goal-collection-empty .archive-empty { display: grid; justify-items: start; place-content: start; gap: 6px; min-height: 0; max-width: 56ch; padding: 0; text-align: left; }
  .goal-collection-empty .archive-empty > svg { width: 20px; height: 20px; color: var(--muted); }
  .goal-collection-empty .archive-empty h1 { margin: 0; color: var(--ink); font-size: 15px; font-weight: var(--weight-title, 600); }
  .goal-collection-empty .archive-empty p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .goal-collection-shell :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

  /* An open Goal takes the page: what it opened from steps out of sight and out of the tab order, so the page needs no ground of its own. */
  body.immersive-workbench .goal-node-workspace { position: absolute; inset: 0; z-index: 3; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; container: goal-workspace / inline-size; }
  :is(.goal-canvas-shell, .goal-collection-shell):has(> .goal-node-workspace:not([hidden])) > :is(.goal-stage-list, .goal-canvas-map, .goal-kanban, .goal-collection-empty) { visibility: hidden; }
  body.immersive-workbench .goal-node-workspace > .goal-node-toolbar {
    flex: none; display: flex; align-items: center; gap: 8px; min-height: 54px; z-index: 4;
    padding-inline: var(--goal-reading-insets); border: 0;
  }
  .goal-node-toolbar .mw-btn:is(.goal-node-back, .timeline-compose > summary) { border-color: transparent; box-shadow: none; }
  .goal-node-toolbar > .goal-node-back { flex: none; gap: 2px; margin-inline-start: -6px; padding-inline: 2px 6px; }
  .goal-node-toolbar :is(.goal-node-back, .goal-pager) svg { width: 14px; height: 14px; }
  .goal-pager { display: inline-flex; align-items: center; color: var(--muted); font-size: 12px; white-space: nowrap; }
  .goal-pager::before { content: ""; width: 1px; height: 14px; margin-right: 6px; background: var(--line); }
  .goal-pager .mw-num { padding-inline: 4px; }
  .goal-node-end { display: flex; align-items: center; min-width: 0; margin-left: auto; margin-right: -6px; }
  .goal-node-workspace:has(.is-editing-goal) .goal-doc-acts > :not(.goal-more) { display: none; }
  .goal-node-end .goal-more { position: relative; }
  .goal-node-end .goal-more > summary { list-style: none; }
  .goal-node-end .goal-more > summary::-webkit-details-marker { display: none; }
  .goal-node-end .goal-more-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 8; min-width: 200px; transform-origin: 100% 0; animation: craft-drop var(--dur-move) var(--ease-quint) both; }
  .goal-node-end .goal-more:not([open]) > .goal-more-menu { display: none; }
  .goal-node-workbench { position: relative; flex: 1; min-width: 0; min-height: 0; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  body.immersive-workbench .goal-node-workspace .goal-details-aside { position: relative; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; border: 0; background: none; box-shadow: none; }
  body.immersive-workbench .goal-node-workspace .goal-details-aside > .document-pane { display: block; position: static; overflow: visible; padding: 0; margin: 0; border: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .document-pane > [data-goal-surface][data-goal-surface] { display: block; height: auto; max-height: none; min-height: 100%; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

  /* The document and its editing form share the same margins, including room for the tools. */
  body.immersive-workbench .goal-node-workspace { --goal-reading-insets: var(--mw-document-insets, max(18px, (100% - 704px) / 2)); }
  body.immersive-workbench .goal-node-workspace :is(.goal-event-document, .trash-goal-document) { display: block; box-sizing: border-box; width: 100%; height: auto; max-height: none; margin: 0; padding: 18px 0 72px; padding-inline: var(--goal-reading-insets); overflow: visible; background: transparent; container-type: normal; }
  body.immersive-workbench .goal-node-workspace .goal-workspace-hero { padding: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .goal-info-popover { background: transparent; box-shadow: none; }
  body.immersive-workbench .goal-node-workspace .goal-info-popover > summary { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-info-body { max-height: none; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-info-body svg { width: 14px; height: 14px; flex: none; }
  .goal-doc-crumb { display: flex; align-items: center; gap: 4px; min-width: 0; margin: 0 0 6px; color: var(--muted); font-size: 12px; }
  .goal-doc-crumb > a { min-width: 0; overflow: hidden; color: var(--ink-soft); text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
  .goal-doc-crumb > a:hover { color: var(--ink); text-decoration: underline; }
  body.immersive-workbench .goal-node-workspace .goal-doc-crumb svg { width: 12px; height: 12px; }
  .goal-doc-head { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-head h1 { margin: 0; color: var(--ink); font-size: clamp(22px, 4cqi, 28px); font-weight: var(--weight-title, 600); line-height: 1.42; letter-spacing: -.02em; overflow-wrap: anywhere; }
  .goal-doc-line, .goal-doc-facts { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 18px; margin: 0; color: var(--muted); font-size: 13px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-line .goal-status { display: inline-flex; align-items: center; gap: 5px; min-height: 0; padding: 0; background: transparent; box-shadow: none; font-size: 13px; }
  .goal-node-workspace .goal-doc-line .goal-status--waiting_user, .goal-stage-list .goal-status--waiting_user, .goal-kanban-card .goal-status--waiting_user { color: var(--tone-attention, var(--amber)); }
  .goal-doc-acts { display: flex; min-width: 0; align-items: center; gap: 6px; }
  .goal-doc-acts > .mw-btn { min-width: 0; }
  .goal-doc-acts > .mw-btn span { overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .goal-node-workspace .goal-info-outcome { max-width: none; margin: 17px 0 0; color: var(--ink); font-size: 16px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; text-wrap: pretty; }
  body.immersive-workbench .goal-node-workspace .goal-info-status { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; margin: 20px 0 0; padding: 0; border: 0; background: transparent; font-size: 14px; line-height: 1.7; color: var(--ink-soft); }
  body.immersive-workbench .goal-node-workspace .goal-info-status > p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .goal-node-workspace .goal-current-fact { color: var(--ink); font-weight: var(--weight-control); font-size: 15px; }
  .goal-node-workspace .goal-current-fact:has(+ .goal-options) { font-size: 17px; font-weight: var(--weight-title); }
  .goal-node-workspace .goal-progress-fact { flex-basis: 100%; }
  .goal-node-workspace .overview-timestamp { color: var(--muted); font-size: 12px; }
  .goal-doc-resume { margin-top: 16px; }
  .goal-doc-facts { margin-top: 9px; }
  body.immersive-workbench .goal-node-workspace :is(.goal-doc-line button, .goal-doc-created, .goal-doc-facts > .goal-info-requirements) {
    display: inline-flex; align-items: center; gap: 6px; min-width: 0; width: auto; min-height: 28px; margin: 0; padding: 0;
    border: 0; background: transparent; color: var(--muted); font-size: 13px; line-height: 1.45; text-align: left; cursor: pointer;
  }
  body.immersive-workbench .goal-node-workspace .goal-doc-created { cursor: default; }
  body.immersive-workbench .goal-node-workspace :is(.goal-doc-line button:hover, .goal-doc-facts button:hover) { color: var(--ink); }
  .goal-node-workspace .goal-options { width: 100%; min-width: 0; margin: 0; border: 0; padding: 0; }
  .goal-options > :is(div, label) { display: grid; align-items: baseline; grid-template-columns: minmax(108px, 32%) minmax(0, 1fr); gap: 16px; padding: 11px 0; border-bottom: 1px solid var(--line); }
  .goal-options > div { padding: 4px 0; color: var(--muted); font-size: 12px; }
  .goal-options label { cursor: pointer; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
  .goal-options label > span:first-child { min-width: 0; display: flex; align-items: baseline; gap: 9px; }
  .goal-options input { flex: none; align-self: flex-start; margin: 4px 0 0; }
  .goal-options strong { font-weight: var(--weight-title); color: var(--ink); }
  .goal-options label:is(:hover, :has(:checked)) strong { color: var(--accent-strong); }
  .goal-decision-scope > summary { cursor: pointer; color: var(--ink-soft); padding-block: 8px; font-size: 13px; }
  .goal-event-document .goal-sections { display: flex; width: 100%; min-width: 0; margin-top: 24px; gap: 6px 22px; flex-wrap: wrap; }
  .goal-event-document .goal-sections .mw-toggle { padding-inline: 0; font-size: 14px; gap: 5px; }
  .goal-event-document .goal-sections .mw-toggle span { font-variant-numeric: tabular-nums; color: inherit; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document[data-section] {
    .timeline-pane, .reader-header { display: none; }
    .detail-pane, .reader, .reader-content { display: block; overflow: visible; height: auto; min-height: 0; padding: 0; margin: 0; border: 0; background: none; box-shadow: none; }
    .reader-content { padding-block: 10px 20px; }
    .event-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  }
  .goal-doc-child.goal-link { margin: 0; padding-inline: 0; grid-template-columns: 16px minmax(0, 1fr) 5rem 7rem; min-height: 48px; border-bottom: 1px solid var(--line); border-radius: 0; }
  .goal-link > svg { width: 15px; height: 15px; color: var(--muted); }
  .goal-link > strong { font-size: 14px; font-weight: var(--weight-control); overflow-wrap: anywhere; }
  .goal-link > small { color: var(--muted); font-size: 12px; }
  .goal-link > .goal-status { justify-self: start; display: inline-flex; align-items: center; gap: 5px; }
  .goal-event-document [data-event-panel=relations] > .mw-btn { margin-top: 10px; padding-inline: 0; }
  .goal-event-document .goal-requirements-list { margin: 0; padding: 0; list-style: none; }
  .goal-requirements-list > li { display: grid; grid-template-columns: minmax(0, 1fr) min(8em, 33%); gap: 14px; align-items: baseline; padding-block: 12px; border-block-end: 1px solid var(--line); font-size: 15px; line-height: 1.65; overflow-wrap: anywhere; }
  .goal-requirements-list > li > .mw-btn { text-align: start; white-space: normal; justify-content: flex-start; height: auto; padding: 0; line-height: inherit; font-size: inherit; }
  .goal-requirements-list > li > small { color: var(--muted); font-size: 13px; text-align: end; }
  .goal-requirements-list > li[data-satisfied] > small { color: var(--tone-done, var(--green)); }
  .goal-requirements-list + .event-actions { display: flex; flex-wrap: wrap; margin-block-start: 18px; gap: 8px; }
  .goal-event-document [data-goal-materials-entry][data-empty] > span:first-child { display: none; }
  .goal-doc-section { margin-top: 32px; }
  .goal-doc-section > header { display: flex; align-items: baseline; gap: 8px; min-height: 28px; margin-bottom: 4px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-section > header h2 { margin: 0; color: var(--ink-soft); font-size: 13px; font-weight: var(--weight-control, 500); }
  .goal-doc-section > header small { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .goal-doc-children > ul { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
  .goal-doc-child { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 36px; margin: 0 -8px; padding: 0 8px; border-radius: var(--r-row, 8px); color: var(--ink); font-size: 13px; text-decoration: none; transition: background-color var(--dur-hover) var(--ease-quint); }
  .goal-doc-child:hover { background: var(--nav-hover); }
  /* A conversation is opened by a button; it reads as the goals beside it do. */
  button.goal-doc-child { width: calc(100% + 16px); border: 0; background: none; font: inherit; font-size: 13px; text-align: start; cursor: pointer; }
  .goal-doc-child > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  body.immersive-workbench .goal-node-workspace .goal-doc-child .goal-status { min-height: 0; padding: 0; border: 0; background: none; box-shadow: none; font-size: 12px; font-weight: 400; }
  body.immersive-workbench .goal-node-workspace .goal-pending-proposals { max-height: none; margin: 24px 0 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .business-copy { margin: 0; padding: 0; border: 0; background: none; }
  body.immersive-workbench .goal-node-workspace .business-copy p { margin: 0 0 8px; color: var(--ink-soft); font-size: 13px; line-height: 1.7; }
  body.immersive-workbench .goal-node-workspace .business-copy strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .goal-doc-note { margin: 24px 0 0; color: var(--muted); font-size: 12px; line-height: 1.6; }

  /* 记一笔: the head's one action; its choices open under it. */
  .goal-doc-acts > .timeline-compose { position: relative; }
  .goal-doc-acts > .timeline-compose > summary { list-style: none; }
  .goal-doc-acts > .timeline-compose > summary::-webkit-details-marker { display: none; }
  .goal-doc-acts > .timeline-compose > summary svg { width: 14px; height: 14px; }
  body.immersive-workbench .goal-node-workspace .timeline-compose-options { position: absolute; top: calc(100% + 4px); right: 0; z-index: 6; width: 260px; max-width: calc(100cqi - 32px); padding: 4px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-2); }
  body.immersive-workbench .goal-node-workspace .timeline-compose-options button { display: block; width: 100%; padding: 10px 12px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); text-align: left; cursor: pointer; }
  body.immersive-workbench .goal-node-workspace .timeline-compose-options button:hover { background: var(--nav-hover); }
  body.immersive-workbench .goal-node-workspace .timeline-compose-options strong { display: block; font-size: 13px; font-weight: var(--weight-control, 500); }
  body.immersive-workbench .goal-node-workspace .timeline-compose-options small { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; line-height: 1.5; }

  /* The timeline lies on the page: no card around it, its rows share the column's edge. */
  body.immersive-workbench .goal-node-workspace .goal-event-document .goal-layout { display: block; margin: 10px 0 0; border: 0; border-radius: 0; background: none; box-shadow: none; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-pane { display: block; min-height: 0; border: 0; border-radius: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .goal-event-document [data-event-count] { margin-left: 4px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  body.immersive-workbench .goal-node-workspace .goal-event-document [data-event-timeline] { margin: 0 -8px; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .day-label { margin: 8px 8px 4px; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry { grid-template-columns: 58px 18px minmax(0, 1fr); min-height: 44px; padding: 8px; border-radius: var(--r-row, 8px); }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry:hover { background: var(--nav-hover); }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry time { font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-copy strong { font-size: 14px; line-height: 1.58; -webkit-line-clamp: 3; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-copy small { display: inline; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; margin-top: 6px; padding: 0; border: 0; color: var(--muted); font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-footer .mw-btn--link { height: auto; padding: 0; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .event-sheet { margin: 0 8px 8px 84px; padding: 4px 0 12px; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .detail-pane { display: none; }

  /* A sub-page (目标与要求, 完成要求, 记录模板) or a record form takes the Goal's place, on the same column and the same edge. */
  body.immersive-workbench .goal-node-workspace .goal-details-aside:has(.is-editing-goal) { overflow: hidden; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal { position: absolute; inset: 0; display: flex; flex-direction: column; max-width: none; margin: 0; padding: 10px 0 0; padding-inline: var(--goal-reading-insets); }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal > :not(.goal-layout) { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal .goal-layout { display: flex; flex: 1; min-height: 0; margin: 0; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal .timeline-pane { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal .detail-pane { display: flex; flex: 1; flex-direction: column; min-height: 0; border: 0; border-radius: 0; background: transparent; overflow: hidden; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal .detail-pane > .event-sheet { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .detail-pane:has(> [data-event-reader-root]:not([hidden])) > .detail-toolbar { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .reader-header { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 0 0 12px; border-bottom: 1px solid var(--line); }
  body.immersive-workbench .goal-node-workspace .goal-event-document .reader-header > .mw-btn--link { height: auto; margin: 0; padding: 0; color: var(--muted); font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .reader-header > .mw-btn--link svg { width: 12px; height: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .reader-header h2 { margin: 0; font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.4; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .reader-content { padding: 16px 0 48px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .event-form { width: 100%; align-self: stretch; }
  body.immersive-workbench .goal-node-workspace .goal-event-document :is(.event-form-heading, .event-form-body) { padding-inline: 0; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .event-form-heading { padding-top: 0; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .event-form-bottom { padding-inline: 0; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .detail-toolbar { height: 32px; padding: 0; border-bottom: 1px solid var(--line); }

  @container goal-workspace (max-width: 680px) {
    .goal-node-workspace .goal-node-back span, .goal-pager::before, .goal-doc-acts .timeline-compose > summary > span { display: none; }
    .goal-doc-acts .timeline-compose > summary { padding-inline: 5px; }
    body.immersive-workbench .goal-node-workspace .timeline-compose-options { right: 18px; position: fixed; top: 48px; }
    .goal-node-workspace .goal-doc-acts { gap: 3px; }
    .goal-node-workspace .goal-sections { column-gap: 14px; margin-top: 18px; }
    .goal-node-workspace .goal-sections .mw-toggle { font-size: 13px; }
    body.immersive-workbench .goal-node-workspace .goal-event-document .event-sheet { margin-left: 8px; }
    .goal-doc-child.goal-link { grid-template-columns: 16px minmax(0, 1fr) auto; gap: 2px 8px; padding-block: 7px; }
    .goal-link > small { grid-column: 2; }
    .goal-link > .goal-status { grid-area: 1 / 3 / 3 / 4; justify-self: end; }
  }
  @container goal-workspace (max-width: 374px) {
    .goal-node-workspace .goal-pager .mw-num { display: none; }
  }
  @container goal-workspace (max-width: 480px) {
    .goal-node-workspace .goal-doc-acts > .mw-btn svg, .goal-sections .mw-toggle span { display: none; }
    body.immersive-workbench .goal-node-workspace > .goal-node-toolbar { gap: 2px; }
    .goal-options > :is(div, label) { gap: 8px; grid-template-columns: minmax(88px, 32%) minmax(0, 1fr); }
    .goal-options label { font-size: 13px; text-wrap: pretty; }
    .goal-options label > span:first-child { gap: 6px; }
    .goal-event-document .goal-sections { justify-content: space-between; column-gap: 8px; }
  }
  @media (pointer: coarse) {
    body.immersive-workbench .goal-node-workspace :is(.goal-doc-line button, .goal-doc-facts > .goal-info-requirements), .goal-doc-child { min-height: 44px; }
    @container goal-workspace (max-width: 384px) { .goal-node-toolbar .goal-pager { display: none; } }
  }
  @media (prefers-reduced-motion: no-preference) {
    .goal-node-workspace:not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  }
  @media (prefers-reduced-motion: reduce) {
    .goal-node-end .goal-more-menu { animation: none; }
  }
`;

/** The Goal document: header, status, hero and workspace panels, relations and factors in the detail decks, the tree's status chip. */
export const GOALS_DOCUMENT_STYLES = `
  .goal-status,
  body[data-desktop-shell="true"] .goal-status { min-height: 22px; max-width: 100%; padding: 1px 8px; border: 1px solid color-mix(in srgb, var(--mw-object-status-tone) 28%, var(--line)); line-height: 1.2; }
  .goal-status > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .tree-node.is-selected .goal-status { color: var(--mw-object-status-tone); }
  .goal-more > summary { border: 0; border-radius: 8px; background: transparent; }

  @container (max-width: 380px) {
    .tree-node .goal-status { max-width: 112px; }
    .tree-node .goal-status > span { white-space: nowrap; }
  }
  body[data-desktop-shell="true"] .goal-document,
  .goal-document { padding: 0; background: transparent; display: grid; align-content: start; }
  @container plugin-stage (min-width: 761px) {
    html[data-density="compact"] body[data-board-view] .goal-document { width: min(100%, 960px); }
  }
  [data-goal-view] .focus-panel,
  .goal-factors,
  .goal-technical { padding: 0 0 24px; }
  [data-goal-view] .focus-panel-heading,
  .goal-factors-heading,
  .goal-technical > header { margin: 0 0 16px; padding: 0; border: 0; display: grid; grid-template-columns: 22px minmax(0, 1fr); align-items: start; gap: 8px; }
  [data-goal-view] .focus-panel-heading > svg,
  .goal-factors-heading > span,
  .goal-technical > header > span:first-child { width: 18px; height: 18px; margin-top: 1px; color: var(--muted); }
  [data-goal-view] .focus-panel-heading h2,
  .goal-factors-heading h2,
  .goal-technical > header strong { margin: 0; color: var(--ink); font-size: 15px; line-height: 1.35; letter-spacing: -.015em; }
  [data-goal-view] .focus-panel-heading p,
  .goal-factors-heading p,
  .goal-technical > header small { max-width: 68ch; margin: 4px 0 0; color: var(--muted); font-size: 11px; line-height: 1.5; font-weight: 400; }
  [data-goal-view] .focus-section-deck,
  .focus-section-deck.goal-factor-nav,
  [data-goal-view] .focus-section-deck.progress-overview { width: 100%; min-width: 0; margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; display: block; overflow: visible; }
  [data-goal-view] .focus-section-card-trigger,
  .focus-section-deck.goal-factor-nav .focus-section-card-trigger { width: 100%; height: 100%; min-height: 84px; padding: 12px; border: 0; border-right: 0; background: transparent; color: var(--ink-soft); box-shadow: none; display: grid; grid-template-columns: 18px minmax(0, 1fr) auto auto; align-items: start; justify-content: stretch; text-align: left; }
  [data-goal-view] .focus-section-card-trigger:hover,
  .focus-section-deck.goal-factor-nav .focus-section-card-trigger:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 3.5%, transparent); }
  .focus-section-deck.goal-factor-nav .focus-section-card-trigger .focus-section-card-copy > small { min-width: 0; height: auto; padding: 0; border-radius: 0; background: transparent !important; color: var(--muted) !important; display: block; }
  .focus-section-deck.goal-factor-nav .focus-section-card-trigger .focus-section-card-count { min-width: 20px; height: 20px; padding: 0 8px; border-radius: 10px; background: color-mix(in srgb, var(--ink) 6%, transparent) !important; color: var(--muted) !important; }
  [data-goal-view] .focus-section-card-reveal .relation-layout { border-radius: 10px; background: var(--paper); }
  [data-goal-view] .focus-section-card-reveal .relation-group { border-color: var(--line); }
  [data-goal-view] .focus-section-card-reveal .relation-group > header { min-height: 48px; padding: 12px 16px; border-color: var(--line); background: color-mix(in srgb, var(--rail) 64%, var(--paper)); gap: 12px; }
  [data-goal-view] .focus-section-card-reveal .relation-group h3 { flex: 0 0 auto; color: var(--ink); font-size: 12px; line-height: 1.4; }
  [data-goal-view] .focus-section-card-reveal .relation-group h3 span { margin-left: 4px; font-variant-numeric: tabular-nums; }
  [data-goal-view] .focus-section-card-reveal .relation-group > header p { margin: 0; overflow-wrap: anywhere; }
  [data-goal-view] .focus-section-card-reveal .relation-group > div { padding: 0 12px; }
  [data-goal-view] .focus-section-card-reveal .relation-group .empty-row { margin: 0; padding: 12px 4px 16px; color: var(--faint); }
  [data-goal-view] .focus-section-card-reveal .relation-record { align-items: stretch; border-color: var(--line); }
  [data-goal-view] .focus-section-card-reveal .relation-row { padding: 16px 8px 16px 4px; display: grid; grid-template-columns: 54px minmax(0, 1fr) auto 16px; align-items: start; justify-content: stretch; gap: 12px; color: var(--ink-soft); }
  [data-goal-view] .focus-section-card-reveal .relation-row:hover { background: var(--nav-hover); }
  [data-goal-view] .focus-section-card-reveal .relation-kind { width: fit-content; max-width: 54px; margin-top: 1px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: color-mix(in srgb, var(--rail) 74%, var(--paper)); line-height: 1.35; white-space: normal; overflow-wrap: anywhere; }
  [data-goal-view] .focus-section-card-reveal .relation-copy { gap: 4px; }
  [data-goal-view] .focus-section-card-reveal .relation-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; }
  [data-goal-view] .focus-section-card-reveal .relation-heading strong { color: var(--ink); font-size: 12px; line-height: 1.45; }
  [data-goal-view] .focus-section-card-reveal .relation-copy :is(.relation-goal-id, .relation-path, .relation-reason) { min-width: 0; height: auto; padding: 0; border: 0; border-radius: 0; background: transparent !important; display: block; line-height: 1.45; }
  [data-goal-view] .focus-section-card-reveal .relation-copy .relation-goal-id { color: var(--faint); letter-spacing: .02em; }
  [data-goal-view] .focus-section-card-reveal .relation-copy .relation-path { color: var(--ink-soft); }
  [data-goal-view] .focus-section-card-reveal .relation-state { margin-top: 1px; padding: 4px 8px; border: 1px solid currentColor; border-radius: 8px; line-height: 1.35; white-space: nowrap; }
  [data-goal-view] .focus-section-card-reveal .relation-row > svg { margin-top: 4px; }
  [data-goal-view] .focus-section-card-reveal .relation-deactivate-open { align-self: stretch; min-width: 48px; margin: 0; padding: 0 8px; border: 0; border-left: 1px solid var(--line); }
  [data-goal-view] .focus-section-card-reveal .relation-deactivate-open:hover { border-color: var(--line); color: var(--red); background: var(--red-soft); }
  [data-goal-view] .focus-section-card-reveal .relation-deactivate-form { margin: 0 0 12px; border-radius: 8px; }
  .focus-section-card-reveal .goal-purpose,
  .focus-section-card-reveal .goal-edit-disclosure,
  [data-goal-view] .focus-section-card-reveal .child-progress,
  [data-goal-view] .focus-section-card-reveal .document-subsection,
  [data-goal-view] .focus-section-card-reveal .progress-overview,
  .focus-section-card-reveal .goal-technical-body { margin-left: 0; padding-left: 0; }
  [data-goal-view] .focus-section-card-reveal .document-subsection { margin-top: 16px; }
  [data-goal-view] .focus-section-card-reveal .document-subsection:first-child { margin-top: 0; }
  .goal-factor-panel .focus-section-card-content > header,
  .focus-section-card-content > .goal-factor-panel > header,
  .focus-section-card-reveal.goal-factor-panel .focus-section-card-content > header { margin: 0 0 16px; }
  .focus-section-card-reveal.goal-factor-panel .focus-section-card-content > header h3 { margin: 0; font-size: 15px; }
  .focus-section-card-reveal.goal-factor-panel .focus-section-card-content > header p { margin: 4px 0 0; color: var(--muted); font-size: 11px; }
  @container (max-width: 700px) {
    [data-goal-view] .focus-section-card-trigger,
    .focus-section-deck.goal-factor-nav .focus-section-card-trigger { min-height: 72px; }
    [data-goal-view] .focus-section-card-reveal .relation-row { gap: 8px; }
  }
  @container (max-width: 430px) {
    [data-goal-view] .focus-section-card-reveal .relation-record { grid-template-columns: minmax(0, 1fr); }
    [data-goal-view] .focus-section-card-reveal .relation-row { padding-right: 4px; grid-template-columns: 48px minmax(0, 1fr) auto; }
    [data-goal-view] .focus-section-card-reveal .relation-row > svg { display: none; }
    [data-goal-view] .focus-section-card-reveal .relation-deactivate-open { min-height: 34px; border-top: 1px solid var(--line); border-left: 0; justify-content: flex-end; }
  }
  @container plugin-stage (max-width: 760px) {
    body[data-desktop-shell="true"] .goal-document,
    .goal-document { gap: 12px; }
  }
`;

export const GOALS_EVENT_DOCUMENT_STYLES = `
  .document-pane:where(:has(.desktop-work-surface:not([hidden]) > .goal-event-document)) { min-height: 0; height: 100%; overflow: hidden; display: flex; flex-direction: column; }
  .desktop-work-surface:has(> .goal-event-document) { min-width: 0; min-height: 0; flex: 1 1 auto; height: 100%; max-height: 100%; overflow: hidden; display: flex; flex-direction: column; }
  .goal-event-document { min-width: 0; min-height: 0; flex: 1 1 auto; height: 100%; max-height: 100%; overflow: hidden; display: flex; flex-direction: column; container-type: inline-size; container-name: goal-event-read; color: var(--ink); }
  .goal-event-document .mw-btn--link { display: inline-flex; gap: 4px; align-items: center; padding: 4px 8px; color: var(--ink-soft); font-size: 11px; background: none; border: 0; cursor: pointer; }
  .goal-event-document .overview-timestamp { font-size: 11px; color: var(--muted); }
  .goal-event-document .goal-layout { display: grid; grid-template-columns: 302px minmax(0, 1fr); min-height: 0; flex: 1; margin: 0 16px 16px; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: var(--paper); }
  .goal-event-document .goal-pending-proposals { flex: none; margin: 0 16px 12px; max-height: min(48vh, 520px); overflow: auto; border: 1px solid var(--line); border-radius: 9px; background: var(--paper); }
  .goal-event-document .goal-pending-proposals > .decision-record { margin: 0; border: 0; border-radius: 0; }
  .goal-event-document .goal-pending-proposals > .decision-record + .decision-record { border-top: 1px solid var(--line); }
  .goal-event-document .timeline-pane { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: color-mix(in srgb, var(--rail) 70%, var(--paper)); border-right: 1px solid var(--line); }
  .goal-event-document .stream-toolbar, .goal-event-document .detail-toolbar { height: 43px; display: flex; justify-content: space-between; align-items: center; padding: 0 12px 0 16px; border-bottom: 1px solid var(--line); flex-shrink: 0; gap: 8px; font-size: 11px; color: var(--muted); }
  .goal-event-document .stream-toolbar h2 { font-size: 12px; margin: 0; }
  .goal-event-document [data-event-count] { font-size: 11px; color: var(--muted); font-weight: 400; }
  .goal-event-document .filters { display: flex; gap: 1px; }
  .goal-event-document .filters button { padding: 4px 8px; font-size: 11px; color: var(--muted); min-height: 27px; background: none; border: 0; border-radius: 6px; cursor: pointer; }
  .goal-event-document .filters button[aria-pressed="true"] { color: var(--ink); background: var(--nav-active); font-weight: 400; }
  .goal-event-document [data-event-timeline] { overflow: auto; min-height: 0; padding: 4px 8px 8px; overscroll-behavior: contain; flex: 1; }
  .goal-event-document .day-label { font-size: 11px; font-weight: var(--weight-control, 500); color: var(--muted); margin: 12px 8px 4px; }
  .goal-event-document .timeline-entry { display: grid; grid-template-columns: 32px 15px minmax(0, 1fr); gap: 8px; width: 100%; text-align: left; min-height: 54px; padding: 8px 8px; border-radius: 6px; align-items: start; border: 0; background: none; color: inherit; cursor: pointer; }
  .goal-event-document .timeline-entry time { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; line-height: 18px; }
  .goal-event-document .timeline-dot { display: flex; justify-content: center; position: relative; height: 100%; min-height: 33px; }
  .goal-event-document .timeline-dot:before { content: ""; position: absolute; top: 16px; bottom: -14px; left: 7px; width: 1px; background: var(--line); }
  .goal-event-document .timeline-dot i { width: 6px; height: 6px; border: 1px solid var(--muted); background: var(--paper); border-radius: 50%; margin-top: 8px; z-index: 1; }
  .goal-event-document .timeline-mark { z-index: 1; width: 8px; height: 8px; margin-top: 6px; border-radius: 50%; background: var(--paper); border: 1px solid currentColor; font-size: 0; color: var(--muted); }
  .goal-event-document .timeline-entry:is(:first-of-type, [aria-expanded="true"]) .timeline-mark { background: var(--accent-strong); border-color: var(--accent-strong); }
  .goal-event-document .timeline-entry.is-result .timeline-mark { color:var(--green); }
  .goal-event-document .timeline-entry.is-decision .timeline-mark { color:var(--accent-strong); }
  .goal-event-document .timeline-entry.is-problem .timeline-mark { color:var(--ink-soft); }
  .goal-event-document .timeline-type { font-weight: 400; }
  .goal-event-document .timeline-actor { margin-left:4px; }
  .goal-event-document .history-state { display: inline; margin-inline-start: 8px; font: inherit; font-size: 12px; color: var(--muted); }
  .goal-event-document .history-state[data-tone=positive] { color:var(--green); }
  .goal-event-document .event-relation header h2 { margin-top:12px; }
  .goal-event-document .history-relation-flow { display:grid; justify-items:stretch; gap:8px; margin:16px 0; }
  .goal-event-document .history-relation-flow button { width:100%; padding:12px; white-space:normal; overflow-wrap:anywhere; text-align:left; font:400 13px/1.6 var(--font); background:var(--control-fill); color:var(--ink); border:1px solid var(--line); border-radius:6px; cursor:pointer; }
  .goal-event-document .history-relation-flow button:hover { border-color:var(--line-strong); }
  .goal-event-document .history-relation-link { display:grid; gap:4px; padding-left:16px; font-size:12px; color:var(--muted); }
  .goal-event-document .timeline-entry.is-result .timeline-dot i { border-color: var(--green); background: var(--green); }
  .goal-event-document .timeline-entry.is-decision .timeline-dot i { border-color: var(--blue); background: var(--blue); }
  .goal-event-document .timeline-entry.is-problem .timeline-dot i { border-color: var(--ink-soft); background: var(--ink-soft); }
  .goal-event-document .timeline-entry[aria-current="true"] { background: var(--nav-active); }
  .goal-event-document .timeline-copy { min-width: 0; }
  .goal-event-document .timeline-copy strong { display: -webkit-box; font-size: 11px; font-weight: var(--weight-control, 500); line-height: 1.55; overflow: hidden; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .goal-event-document .timeline-copy small { display: block; font-size: 11px; line-height: 1.5; color: var(--muted); margin-top: 4px; }
  .goal-event-document .timeline-footer { flex-shrink: 0; display: flex; justify-content: space-between; padding: 8px 16px; font-size: 11px; color: var(--muted); border-top: 1px solid var(--line); }
  .goal-event-document .detail-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; background: var(--paper); }
  .goal-event-document .event-sheet, .goal-event-document .reader, .goal-event-document .event-form { flex: 1 1 0; min-height: 0; }
  .goal-event-document .event-sheet, .goal-event-document .reader-content, .goal-event-document .event-form { overflow: auto; padding: 24px 32px 32px; min-height: 0; overscroll-behavior: contain; }
  .goal-event-document .event-sheet:focus, .goal-event-document .event-sheet:focus-visible { outline: none; }
  .goal-event-document .timeline-entry:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  .goal-event-document .event { max-width: 76ch; }
  .goal-event-document .event h2 { font-size: 15px; font-weight: var(--weight-title, 600); line-height: 1.4; margin: 0 0 8px; }
  .goal-event-document .event-meta { display: flex; flex-wrap: wrap; gap: 8px; color: var(--muted); font-size: 11px; margin: 0 0 16px; }
  .goal-event-document .event p { font-size: 13px; line-height: 1.85; color: var(--ink-soft, var(--muted)); max-width: 76ch; }
  .goal-event-document .no-results { color: var(--muted); font-size: 12px; padding: 24px 16px; }
  .goal-event-document .reader, .goal-event-document .event-form { display: flex; flex-direction: column; }
  .goal-event-document .reader { overflow: hidden; }
  .goal-event-document .reader-content { flex: 1 1 0; }
  .goal-event-document .reader-header { padding: 12px 32px 12px; border-bottom: 1px solid var(--line); flex-shrink: 0; }
  .goal-event-document .reader-header h2 { font-size: 17px; margin: 0; }
  .goal-event-document .event-form { gap: 0; padding: 0; overflow: hidden; }
  .goal-event-document .event-form h2, .goal-event-document .event-form h3 { margin: 0; }
  .goal-event-document .event-form label, .goal-event-document .event-form fieldset { display: grid; gap: 4px; margin: 0; padding: 0; border: 0; min-width: 0; }
  .goal-event-document .event-form label > span, .goal-event-document .event-form legend { font-size: 12px; font-weight: 400; }
  /* The closure's deliverables, wherever the form opens (the Goal document or the workspace's side panel). */
  .goal-event-document .closure-deliverables [data-closure-deliverable-list] { display: grid; gap: 6px; max-height: 240px; overflow: auto; }
  .goal-event-document .closure-deliverables [data-closure-deliverable-list] label { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; font-weight: 400; }
  .goal-event-document .closure-deliverables [data-closure-deliverable-list] input[type="checkbox"] { width: auto; margin: 0; padding: 0; }
  .goal-event-document .closure-deliverables [data-closure-deliverable-list] small { color: var(--muted); white-space: nowrap; }
  .goal-event-document .event-form small, .goal-event-document .form-lead, .goal-event-document .form-note { color: var(--muted); font-size: 11px; }
  /* Choices are the platform's select (mw-select); only its width is the form's. */
  .goal-event-document .event-form .mw-select { width: 100%; min-width: 0; }
  .goal-event-document .event-form input:not([type=checkbox], [type=radio]), .goal-event-document .event-form textarea { width: 100%; min-width: 0; padding: 8px 8px; border: 1px solid var(--line-strong); border-radius: 5px; background: var(--paper); color: var(--ink); }
  .goal-event-document .event-form .check-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 8px; }
  .goal-event-document .check-row input { margin: 3px 0 0; inline-size: 15px; block-size: 15px; }
  .goal-event-document [data-event-form=decision] .check-row { cursor: pointer; padding-block: 8px; }
  .goal-event-document [data-event-form=decision] .check-row > span { overflow-wrap: anywhere; line-height: 1.6; }
  .goal-event-document [data-event-form=decision] .check-row strong { display: block; color: var(--ink); font-size: 15px; }
  .goal-event-document [data-event-form=decision] .check-row:has(:checked) strong { color: var(--accent-strong); }
  .goal-event-document [data-event-form=decision] .check-row small { display: block; font-size: 14px; }
  .goal-event-document .composer-bottom { display: flex; justify-content: space-between; gap: 12px; align-items: center; }
  .goal-event-document .type-field-row { display: grid; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  .goal-event-document .type-field-tools { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .goal-event-document .original-goal-criteria { margin-top: 16px; }
  .goal-event-document .original-goal-criteria > summary { cursor: pointer; font-size: 12px; font-weight: 400; }
  .goal-event-document .original-goal-criteria > p { color: var(--muted); font-size: 11px; margin: 8px 0 0; }
  .goal-event-document .original-goal-criteria ul { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 12px; }
  .goal-event-document .original-goal-criteria li { display: grid; gap: 4px; }
  .goal-event-document .original-goal-criteria small, .goal-event-document .original-goal-criteria li p { color: var(--muted); font-size: 12px; margin: 0; }
  .goal-event-document .event-form-status, .goal-event-document .event-field-error, .goal-event-document .event-conflict { color: var(--red); font-size: 12px; }
  .goal-event-document .event-conflict { padding: 12px 12px; background: var(--red-soft, color-mix(in srgb, var(--amber-soft) 70%, var(--paper))); border-radius: 8px; }
  .goal-event-document .planning-types, .goal-event-document .planning-requirements { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .goal-event-document .planning-types li { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  .goal-event-document .planning-types li > div { min-width: 0; }
  .goal-event-document .planning-types li > span { flex: none; display: flex; flex-wrap: wrap; gap: 8px; }
  .goal-event-document .mobile-back { display: none; }
  .goal-event-document .attachment { display: grid; gap: 4px; margin-top: 16px; padding: 12px 12px; border: 1px solid var(--line); border-radius: 8px; background: color-mix(in srgb, var(--rail) 55%, var(--paper)); }
  .goal-event-document .attachment small { color: var(--muted); font-size: 11px; }
  .goal-event-document .event-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
  .goal-event-document ::selection { background: var(--blue-soft); color: var(--ink); }
  @container goal-event-read (max-width: 1100px) {
    .goal-layout { grid-template-columns: 278px minmax(0, 1fr) !important; }
  }
  @container goal-event-read (min-width: 1400px) {
    .goal-layout { grid-template-columns: 326px minmax(0, 1fr) !important; }
  }
  @container goal-event-read (max-width: 680px) {
    .goal-layout { grid-template-columns: minmax(0, 1fr) !important; }
    .goal-event-document .timeline-pane { border-right: 0; }
    .goal-layout.is-showing-detail .timeline-pane, .goal-layout:not(.is-showing-detail) .detail-pane { display: none !important; }
    .goal-event-document .detail-toolbar .mobile-back { display: inline-flex !important; }
    .goal-event-document .event-form .button.primary { width: 100%; }
    .goal-event-document .check-row input { margin: 3px 0 0; inline-size: 15px; block-size: 15px; }
  .goal-event-document [data-event-form=decision] .check-row { cursor: pointer; padding-block: 8px; }
  .goal-event-document [data-event-form=decision] .check-row > span { overflow-wrap: anywhere; line-height: 1.6; }
  .goal-event-document [data-event-form=decision] .check-row strong { display: block; color: var(--ink); font-size: 15px; }
  .goal-event-document [data-event-form=decision] .check-row:has(:checked) strong { color: var(--accent-strong); }
  .goal-event-document [data-event-form=decision] .check-row small { display: block; font-size: 14px; }
  .goal-event-document .composer-bottom { flex-direction: column; align-items: stretch; }
    .goal-event-document .event-form input, .goal-event-document .event-form select, .goal-event-document .event-form textarea { font-size: 16px; }
    .goal-edit-disclosure { margin-left: 0; }
    .goal-event-document .timeline-entry { min-height: 56px; }
    .goal-event-document .event h2 { font-size: 17px; }
  }

  .goal-event-document .detail-pane:has(> .event-form:not([hidden])) > .detail-toolbar { display: none; }
  .goal-event-document .event-form-heading { flex: none; padding: 12px 24px 12px; max-height: 35%; overflow: auto; }
  .goal-event-document .event-form-heading :is(h2,h3) { margin: 0; font-size: 17px; line-height: 1.4; }
  .goal-event-document .event-form-heading .form-lead { margin: 8px 0 0; line-height: 1.6; }
  .goal-event-document .event-form-heading > button { margin-bottom: 8px; }
  .goal-event-document .event-form-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; display: flex; flex-direction: column; gap: 12px; padding: 4px 24px 16px; }
  .goal-event-document .event-form-body > * { flex-shrink: 0; }
  .goal-event-document .event-form-body textarea { max-height: 260px; resize: vertical; }
  .goal-event-document .event-form-bottom { flex: none; padding: 12px 24px; border-top: 1px solid var(--line); background: var(--paper); }
  .goal-event-document .event-form-bottom .event-form-status:not([hidden]) { margin: 0 0 12px; max-height: min(22dvh,120px); overflow: auto; }
  /* The bottom strip already spaces the actions; the shared form footer's own padding doubled it (70px for a 44px row). */
  .goal-event-document .event-form-bottom > .event-form-actions { padding: 0; }
  /* On a very short window the fields come first: the lead under the form title gives way (390×500 left 45px of fields). */
  @media (max-height: 560px) { .goal-event-document .event-form-heading .form-lead { display: none; } }
  @media (max-height: 360px) {
    .goal-event-document .event-form-heading { padding: 6px 16px; }
    .goal-event-document .event-form-heading :is(h2,h3) { font-size: 15px; }
    .goal-event-document .event-form-heading > button { margin-bottom: 4px; }
    .goal-event-document .event-form-bottom { padding: 6px 16px; }
  }
  .goal-event-document .event-form[aria-busy=true] .event-form-body { animation: mw-busy-dim var(--dur-move) var(--ease-quint) var(--dur-move) both; }
  @media (prefers-reduced-motion: reduce) { .goal-event-document .event-form[aria-busy=true] .event-form-body { animation-duration: 0s; } }
  .goal-event-document .event-conflict:not([hidden]) { flex: none; max-height: 25dvh; overflow: auto; }
  .goal-event-document .event-form-actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; margin: 0; }
  @container plugin-stage (max-width: 760px) {
    .goal-event-document .event-form-heading { padding: 16px 16px 12px; }
    .goal-event-document .event-form-body { padding: 4px 16px 16px; }
    .goal-event-document .event-form-bottom { padding: 12px 16px; }
  }
  .goal-event-document .event-form-help { color: var(--muted); font-size: 12px; line-height: 1.6; }
  .goal-event-document .event-form-actions .mw-btn { min-height: var(--compact-h); }
`;

/** Goals momentum, document layout, and compact board-view styles (moved from design-system/momentum.ts, PEQ-08). */
export const GOALS_MOMENTUM_STYLES = `
  .goal-momentum {
    min-width: 0;
    height: 100%;
    padding: clamp(14px, 1.6vw, 24px);
    overflow: auto;
    background: var(--page);
    display: grid;
    grid-template-rows: auto auto auto minmax(0, auto);
    gap: 16px;
    align-content: start;
  }
  .goal-momentum[hidden] { display: none; }
  .goal-momentum .graph-zoom {
    min-height: 28px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    display: inline-flex;
    align-items: center;
    overflow: hidden;
  }
  .goal-momentum .graph-zoom button { width: 27px; height: 27px; padding: 0; border: 0; border-left: 1px solid var(--line); background: transparent; color: var(--muted); display: grid; place-items: center; font: 650 11px/1 var(--font); cursor: pointer; }
  .goal-momentum .graph-zoom button:first-child { border-left: 0; }
  .goal-momentum .graph-zoom button:hover { color: var(--ink); background: var(--nav-hover); }
  .goal-momentum .graph-zoom button:disabled { opacity: .35; cursor: default; }
  .goal-momentum .graph-zoom button svg { width: 12px; height: 12px; }
  .goal-momentum .graph-zoom output { width: 39px; color: var(--muted); text-align: center; font-size: 11px; font-variant-numeric: tabular-nums; }
  .goal-momentum .graph-viewport { min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .goal-momentum #momentum-arrow path { fill: var(--line-strong); }
  .goal-momentum #momentum-arrow-selected path { fill: var(--blue); }

  .document-pane[aria-busy="true"] > [data-goal-view], .document-pane[aria-busy="true"] > [data-goal-surface] > [data-goal-view] {
    --busy-dim: 0; pointer-events: none; animation: mw-busy-dim var(--dur-move) var(--ease-quint) var(--dur-move) both;
  }
  .goal-document-loading {
    animation: mw-loading-in var(--dur-move) var(--ease-quint) var(--dur-move) both;
    position: sticky;
    z-index: 9;
    top: 12px;
    width: fit-content;
    min-height: 32px;
    margin: 12px auto -48px;
    padding: 0 12px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    background: var(--paper);
    color: var(--ink-soft);
    box-shadow: 0 8px 24px color-mix(in srgb, var(--page) 76%, transparent);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    font-weight: 400;
  }

  .goal-document { width: min(100%, 940px); padding: 24px 32px 56px; }
  .document-pane.is-syncing .goal-document { animation: none; }
  .goal-more > summary, .goal-more > div { border-color: var(--line); background: var(--paper); }
  .goal-focus-outcome {
    padding: 24px 0 24px;
    border-bottom: 1px solid var(--line);
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr);
    gap: 12px;
  }
  .goal-focus-outcome > span { color: var(--accent-strong); padding-top: 4px; }
  .goal-focus-outcome > span svg { width: 16px; height: 16px; }
  .goal-focus-outcome small { color: var(--muted); font-size: 11px; font-weight: 400; }
  .goal-focus-outcome p { max-width: 70ch; margin: 4px 0 0; color: var(--ink); font-size: 17px; line-height: 1.55; letter-spacing: -.015em; white-space: pre-wrap; }
  .goal-now {
    margin-top: 0;
    padding: 16px 0 16px;
    border: 0;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    background: transparent;
  }
  .goal-now-body {
    margin-top: 12px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px 16px;
  }
  .goal-now-body > div > strong { font-size: 15px; }
  .goal-now-body p { color: var(--ink-soft); }
  .goal-now-body small { display: block; margin-top: 4px; color: var(--muted); font-size: 11px; }
  .goal-now-body small b { margin-right: 4px; color: var(--ink-soft); }
  .goal-now-blockers { border-top-color: color-mix(in srgb, var(--blue), var(--line) 72%); }
  .goal-now-blockers--clear { color: var(--muted); grid-template-columns: 180px minmax(0, 1fr); }
  .goal-now-blockers--clear > strong { color: var(--green); display: inline-flex; align-items: center; gap: 8px; }
  .goal-now-blockers--clear > strong svg { width: 14px; height: 14px; }
  .goal-now-blockers--clear p { margin: 0; color: var(--muted); font-size: 12px; }
  .goal-focus-criteria { padding: 16px 0 24px; border-bottom: 1px solid var(--line); }
  .goal-focus-criteria > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; }
  .goal-focus-criteria h2 { margin: 0; font-size: 15px; letter-spacing: -.015em; }
  .goal-focus-criteria header p { margin: 4px 0 0; color: var(--muted); font-size: 11px; }
  .goal-focus-criteria header > strong { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .goal-focus-criteria ul { list-style: none; margin: 12px 0 0; padding: 0; }
  .goal-focus-criteria li { min-height: 38px; padding: 8px 0; border-top: 1px solid var(--line); display: flex; align-items: flex-start; gap: 12px; }
  .goal-focus-criteria li > span:last-child { min-width: 0; display: grid; gap: 1px; }
  .goal-focus-criteria li > span:last-child > strong { font-size: 12px; font-weight: var(--weight-control, 500); }
  .goal-focus-criteria li small { color: var(--muted); font-size: 11px; }
  .goal-focus-criteria > a { width: fit-content; margin-top: 12px; color: var(--blue-dark); display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 400; text-decoration: none; }
  .goal-focus-criteria > a svg { width: 12px; height: 12px; }
  .goal-focus-criteria > a:hover { text-decoration: underline; }
  .goal-focus-context { padding: 16px 0 24px; border-bottom: 1px solid var(--line); }
  .goal-focus-context > header { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; }
  .goal-focus-context h2 { margin: 0; font-size: 15px; letter-spacing: -.015em; }
  .goal-focus-context header p { margin: 0; color: var(--muted); font-size: 11px; }
  .goal-focus-context dl { margin: 12px 0 0; }
  .goal-focus-context dl > div { min-height: 37px; border-top: 1px solid var(--line); display: grid; grid-template-columns: minmax(92px, 31%) minmax(0, 1fr); align-items: center; gap: 16px; }
  .goal-focus-context dt { color: var(--muted); font-size: 11px; }
  .goal-focus-context dd { margin: 0; overflow-wrap: anywhere; color: var(--ink-soft); font-size: 11px; }
  .goal-document .companion-runtime { display: none; }
  .goal-purpose > section { padding: 12px 0; border-color: var(--line); }

  @container plugin-stage (min-width: 1181px) and (max-width: 1320px) {
    body[data-desktop-shell="true"] .goal-now-body { grid-template-columns: minmax(0, 1fr); align-items: start; }
  }

  @container (max-width: 580px) {
    .goal-now-body { grid-template-columns: minmax(0, 1fr); align-items: start; }
  }



  @media (prefers-reduced-motion: reduce) {
    .document-pane[aria-busy="true"] :is([data-goal-view], .goal-document-loading) { animation-duration: 0s; }
  }

  @container plugin-stage (min-width: 761px) {
    .workspace > .goal-momentum { grid-column: 3; grid-row: 2; min-width: 0; min-height: 0; }
    .workspace[data-workspace-mode="focus"] > .goal-momentum { display: none !important; }
    .workspace[data-workspace-mode="graph"] > .goal-momentum { display: grid; grid-row: 1 / -1; }
    body[data-desktop-shell="true"] .workspace[data-workspace-mode="graph"] .goal-momentum .graph-toolbar-copy { display: none; }
  }

  @container plugin-stage (max-width: 760px) {
    .workspace > .goal-momentum { grid-column: 1; grid-row: 1; }
    .goal-momentum { padding: 12px; gap: 12px; }
    .goal-momentum .graph-zoom button { width: var(--compact-h); height: var(--compact-h); }
    .goal-momentum .graph-zoom output { width: 44px; }
    body[data-desktop-shell="true"] .goal-document { padding: 16px 16px 32px; }
    body[data-desktop-shell="true"] .goal-focus-outcome { display: none; }
    body[data-desktop-shell="true"] .goal-now {
      margin: 0;
      padding: 16px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--rail);
    }
    body[data-desktop-shell="true"] .goal-now-body { margin-top: 12px; }
    body[data-desktop-shell="true"] .goal-now-body > div > strong { font-size: 15px; }
    body[data-desktop-shell="true"] .goal-now-body p { margin-top: 4px; }
    body[data-desktop-shell="true"] .goal-now-blockers { margin-top: 12px; padding-top: 12px; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime {
      margin-top: 16px;
      padding: 16px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--paper);
      display: grid;
      gap: 12px;
    }
    body[data-desktop-shell="true"] .goal-document .companion-runtime > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime header small { color: var(--muted); font-size: 11px; font-weight: 400; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime h2 { margin: 4px 0 0; font-size: 15px; letter-spacing: -.015em; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime-state { color: var(--muted); display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 400; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--faint); }
    body[data-desktop-shell="true"] .goal-document .companion-runtime-state.is-active { color: var(--green); }
    body[data-desktop-shell="true"] .goal-document .companion-runtime-state.is-active i { background: var(--green); }
    body[data-desktop-shell="true"] .goal-document .companion-runtime > p { margin: 0; color: var(--ink-soft); font-size: 11px; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime dl { margin: 0; padding-top: 8px; border-top: 1px solid var(--line); display: grid; grid-template-columns: 1fr 1fr; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime dl div { display: grid; gap: 4px; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime dt { color: var(--muted); font-size: 11px; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime dd { margin: 0; color: var(--ink); font-size: 11px; font-weight: 400; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime > button { width: fit-content; padding: 0; border: 0; background: transparent; color: var(--ink); display: inline-flex; align-items: center; gap: 4px; font: 400 10px/1.2 var(--font); cursor: pointer; }
    body[data-desktop-shell="true"] .goal-document .companion-runtime > button svg { width: 12px; height: 12px; }
    body[data-desktop-shell="true"] .goal-focus-criteria { margin-top: 4px; padding-top: 16px; }
    .goal-momentum .graph-toolbar { flex-wrap: wrap; }
    .goal-momentum .graph-toolbar-copy { flex-basis: 100%; }
    .goal-momentum .graph-stage { min-width: 820px; padding-inline: 32px; }
    .goal-momentum .graph-legend small { display: none; }
    .goal-document { padding: 16px 16px 48px; animation: none; }
    .goal-now { padding: 16px; }
  }

  @container plugin-stage (min-width: 761px) {
    html[data-density="compact"] body[data-board-view] .tree-chrome { padding: 4px 8px; gap: 4px 4px; }
    html[data-density="compact"] body[data-board-view] .tree-search input { height: 26px; border-radius: 5px; }
    html[data-density="compact"] body[data-board-view] .navigator-view-switch { padding: 1px; border-radius: 6px; }
    html[data-density="compact"] body[data-board-view] .navigator-view-switch button { min-height: 22px; border-radius: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-scroll { padding: 4px 8px 8px; }
    html[data-density="compact"] body[data-board-view] .tree-children:not(:empty) { margin-left: 8px; padding-left: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-row { min-height: 27px; }
    html[data-density="compact"] body[data-board-view] .tree-toggle,
    html[data-density="compact"] body[data-board-view] .tree-guide { width: 13px; height: 23px; flex-basis: 13px; }
    html[data-density="compact"] body[data-board-view] .tree-node { min-height: 25px; padding: 1px 4px; border-radius: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-copy strong { font-size: 12px; font-weight: var(--weight-control, 500); min-width: 0; flex: 1; }
    html[data-density="compact"] body[data-board-view] .tree-copy { display: flex; align-items: center; gap: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-progress { flex: 0 0 auto; margin-top: 0; }
    html[data-density="compact"] body[data-board-view] .tree-progress > i { display: none; }
    html[data-density="compact"] body[data-board-view] .tree-node .goal-status { min-height: 16px; padding-inline: 0; border-color: transparent; border-radius: 0; background: transparent; font-size: 12px; }
    html[data-density="compact"] body[data-board-view] .tree-relations { margin: 0 0 1px 12px; }
    html[data-density="compact"] body[data-board-view] .tree-relations > summary { min-height: 17px; padding-block: 0; }
    html[data-density="compact"] body[data-board-view] .tree-deps { margin: 0 0 4px 12px; padding-block: 1px; }
    html[data-density="compact"] body[data-board-view] .tree-dep { min-height: 21px; padding-block: 1px; }
    html[data-density="compact"] body[data-board-view] .tree-footer { min-height: 30px; padding-inline: 8px; font-size: 11px; }
    html[data-density="compact"] body[data-board-view] .goal-document { width: min(100%, 1120px); padding: 12px 16px 32px; font-size: 12px; line-height: 1.5; }
    html[data-density="compact"] body[data-board-view] .goal-focus-outcome { padding: 12px 0; gap: 8px; }
    html[data-density="compact"] body[data-board-view] .goal-focus-outcome p { margin-top: 4px; font-size: 13px; line-height: 1.42; }
    html[data-density="compact"] body[data-board-view] .goal-now { padding: 8px 0; }
    html[data-density="compact"] body[data-board-view] .goal-now-body { margin-top: 8px; gap: 8px 12px; }
    html[data-density="compact"] body[data-board-view] .goal-now-body > div > strong { font-size: 13px; }
    html[data-density="compact"] body[data-board-view] .goal-now-body small { margin-top: 4px; }
    html[data-density="compact"] body[data-board-view] .goal-now-blockers { margin-top: 8px; padding-top: 8px; }
    html[data-density="compact"] body[data-board-view] .goal-focus-criteria,
    html[data-density="compact"] body[data-board-view] .goal-focus-context { padding: 8px 0 12px; }
    html[data-density="compact"] body[data-board-view] .goal-focus-criteria ul,
    html[data-density="compact"] body[data-board-view] .goal-focus-context dl { margin-top: 4px; }
    html[data-density="compact"] body[data-board-view] .goal-focus-criteria li { min-height: 28px; padding: 4px 0; }
    html[data-density="compact"] body[data-board-view] .goal-focus-context dl > div { min-height: 27px; }
    html[data-density="compact"] body[data-board-view] .document-section { padding: 8px 0; }
    html[data-density="compact"] body[data-board-view] .goal-technical > header strong { font-size: 15px; }
    html[data-density="compact"] body[data-board-view] .goal-technical > header small { font-size: 11px; }
    html[data-density="compact"] body[data-board-view] .document-subsection { margin-top: 8px; padding-top: 8px; }
    html[data-density="compact"] body[data-board-view] .goal-purpose > section { padding: 8px 0; gap: 8px; }
    html[data-density="compact"] body[data-board-view] .goal-technical { padding-top: 12px; }
    html[data-density="compact"] body[data-board-view] .goal-technical > header { padding-bottom: 8px; }
    html[data-density="compact"] body[data-board-view] .goal-technical-body { padding-bottom: 12px; }
    html[data-density="compact"] body[data-board-view] .navigator-project { padding: 8px 12px 8px; gap: 4px; }
    html[data-density="compact"] body[data-board-view] .navigator-project-primary { gap: 8px; }
    html[data-density="compact"] body[data-board-view] .navigator-project-primary > strong { font-size: 13px; }
    html[data-density="compact"] body[data-desktop-shell="true"][data-board-view] .desktop-pane-header--navigator { min-height: 30px; padding-inline: 12px; }
    html[data-density="compact"] body[data-desktop-shell="true"][data-board-view] .goal-document { padding: 12px 16px 32px; }
  }
`;

/** Decision component CSS. Scoped under `.goal-tree-proposal-decision` so it travels in `/assets/molis-work-plugins/<plugin_uuid>.css` (PEQ-08). */
export const GOALS_DECISION_COMMON_STYLES = `  .goal-tree-proposal-decision.decision-record { min-width: 0; margin: 0; padding: 0; border: 1px solid var(--line-strong); border-radius: 5px; overflow: hidden; background: var(--paper); }
  .goal-tree-proposal-decision .decision-record-heading { min-height: 40px; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--page); display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .goal-tree-proposal-decision .decision-record-heading > small { min-width: 0; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; text-align: right; }
  .goal-tree-proposal-decision .decision-kind { display: inline-flex; align-items: center; gap: 8px; color: var(--ink-soft); font-size: 11px; font-weight: 400; letter-spacing: .04em; }
  .goal-tree-proposal-decision .decision-new { margin-left: 4px; padding: 4px 8px; border-radius: 9px; color: var(--ink); background: var(--nav-hover); font-size: 11px; font-weight: 400; letter-spacing: 0; }
  .goal-tree-proposal-decision .decision-record-body { padding: 12px 16px; }
  .goal-tree-proposal-decision .decision-record-body > h3 { margin: 0; font-size: 17px; line-height: 1.4; }
  .goal-tree-proposal-decision .decision-record-body p { margin: 4px 0; color: var(--muted); }
  .goal-tree-proposal-decision .decision-record-body small { color: var(--muted); overflow-wrap: anywhere; }
  .goal-tree-proposal-decision .decision-guidance { margin-top: 12px; border: 1px solid var(--line); background: var(--page); display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .goal-tree-proposal-decision .decision-guidance > section { min-width: 0; padding: 12px 12px; border-right: 1px solid var(--line); }
  .goal-tree-proposal-decision .decision-guidance > section:last-child { border-right: 0; }
  .goal-tree-proposal-decision .decision-guidance h4 { margin: 0 0 4px; color: var(--muted); font-size: 11px; }
  .goal-tree-proposal-decision .decision-guidance p { margin: 0; overflow-wrap: anywhere; }
  .goal-tree-proposal-decision .decision-recommendation strong { display: block; color: var(--muted); font-size: 13px; }
  .goal-tree-proposal-decision .decision-recommendation.has-recommendation { background: var(--green-soft); }
  .goal-tree-proposal-decision .decision-recommendation.has-recommendation strong { color: var(--green); }
  .goal-tree-proposal-decision .decision-recommendation p { margin-top: 4px; font-size: 11px; }
  .goal-tree-proposal-decision .decision-consequences dl { margin: 0; display: grid; gap: 8px; }
  .goal-tree-proposal-decision .decision-consequences dl div { display: grid; grid-template-columns: minmax(72px, auto) minmax(0, 1fr); gap: 8px; }
  .goal-tree-proposal-decision .decision-consequences dt { font-size: 11px; font-weight: var(--weight-control, 500); }
  .goal-tree-proposal-decision .decision-consequences dd { margin: 0; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
  .goal-tree-proposal-decision .decision-scenario { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line-strong); }
  .goal-tree-proposal-decision .decision-scenario h4 { margin: 0 0 8px; font-size: 12px; }
  .goal-tree-proposal-decision .decision-scenario dl { margin: 0; display: grid; gap: 8px; }
  .goal-tree-proposal-decision .decision-scenario dl > div { min-width: 0; display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 8px; align-items: start; }
  .goal-tree-proposal-decision .decision-scenario dt { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); }
  .goal-tree-proposal-decision .decision-scenario dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
  .goal-tree-proposal-decision .decision-record-tech { min-width: 0; color: var(--muted); font-size: 11px; text-align: right; }
  .goal-tree-proposal-decision .decision-record-tech summary { cursor: pointer; }
  .goal-tree-proposal-decision .decision-record-tech small { display: block; margin-top: 4px; overflow-wrap: anywhere; }
  .goal-tree-proposal-decision .decision-details { border-top: 1px solid var(--line); }
  .goal-tree-proposal-decision .decision-details > summary { min-height: 40px; padding: 8px 16px; color: var(--ink); background: var(--page); display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; font-weight: 400; cursor: pointer; }
  .goal-tree-proposal-decision .decision-details > summary svg { transition: transform 130ms var(--ease-quint); }
  .goal-tree-proposal-decision .decision-details[open] > summary svg { transform: rotate(180deg); }
  .goal-tree-proposal-decision .decision-reason { padding: 12px 16px; border-top: 1px solid var(--line); background: var(--page); display: grid; grid-template-columns: 170px minmax(0, 1fr); align-items: start; gap: 12px; }
  .goal-tree-proposal-decision .decision-reason > span { padding-top: 8px; font-weight: 400; }
  .goal-tree-proposal-decision .decision-reason textarea { width: 100%; min-width: 0; padding: 8px 12px; border: 1px solid var(--line-strong); border-radius: 4px; background: var(--paper); resize: vertical; }
  .goal-tree-proposal-decision.decision-record > .form-error { margin: 0 16px 12px; }
  .goal-tree-proposal-decision.decision-record > footer.decision-actions { padding: 12px 16px 12px; border-top: 1px solid var(--line); justify-content: flex-end; background: var(--page); }
  .goal-tree-proposal-decision .decision-actions { display: flex; gap: 8px; }
  .goal-tree-proposal-decision .decision-actions .mw-btn:disabled { cursor: not-allowed; }
  .goal-tree-proposal-decision .decision-reason textarea[aria-invalid="true"] { border-color: var(--red); outline: 1px solid var(--red); outline-offset: -1px; }`;

export const GOALS_PROPOSAL_STYLES = `  .goal-tree-proposal-summary { margin-top: 12px; padding: 12px 12px; border-left: 2px solid var(--blue); background: var(--nav-hover); display: grid; gap: 4px; }
  .goal-tree-proposal-summary > small { color: var(--ink-soft); font-size: 11px; font-weight: 400; }
  .goal-tree-proposal-summary > strong { font-size: 15px; }
  .goal-tree-proposal-summary > p { margin: 4px 0 0; color: var(--ink); overflow-wrap: anywhere; }
  .goal-tree-proposal-narrative { margin-top: 12px; padding: 12px; border: 1px solid var(--line); background: var(--surface); }
  .goal-tree-proposal-narrative > h4 { margin: 0 0 8px; font-size: 13px; }
  .goal-tree-proposal-narrative > p { margin: 0; color: var(--ink); }
  .goal-tree-proposal-narrative dl, .goal-tree-proposal-item-explanation { margin: 0; display: grid; gap: 8px; }
  .goal-tree-proposal-narrative dl > div, .goal-tree-proposal-item-explanation > div { display: grid; grid-template-columns: minmax(88px, .3fr) minmax(0, 1fr); gap: 8px; }
  .goal-tree-proposal-narrative dt, .goal-tree-proposal-item-explanation dt { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); }
  .goal-tree-proposal-narrative dd, .goal-tree-proposal-item-explanation dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
  .goal-tree-proposal-narrative ol, .goal-tree-proposal-narrative ul { margin: 0; padding-left: 16px; }
  .goal-tree-proposal-readiness { margin-top: 12px; padding: 12px 12px; border: 1px solid color-mix(in srgb, var(--red) 32%, var(--line)); background: var(--red-soft); display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 8px; }
  .goal-tree-proposal-readiness > div:first-child { color: var(--red); }
  .goal-tree-proposal-readiness h4 { margin: 0 0 4px; color: var(--red); font-size: 13px; }
  .goal-tree-proposal-readiness p { margin: 0 0 4px; color: var(--ink); }
  .goal-tree-proposal-readiness strong { font-size: 12px; }
  .goal-tree-proposal-changes { padding: 0; }
  .goal-tree-proposal-changes > summary > span { min-width: 0; display: grid; gap: 1px; }
  .goal-tree-proposal-changes > summary small { color: var(--muted); font-size: 11px; font-weight: 400; }
  .goal-tree-proposal-details h4 { margin: 0 0 8px; font-size: 12px; }
  .goal-tree-proposal-changes > ol { list-style: none; margin: 0; padding: 0 16px; border-top: 1px solid var(--line); }
  .goal-tree-proposal-changes > .goal-tree-proposal-conflict { margin: 12px 16px 12px; }
  .goal-tree-proposal-item { min-width: 0; padding: 8px 0; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 8px; }
  .goal-tree-proposal-item > span { color: var(--green); }
  .goal-tree-proposal-item.is-conflict > span, .goal-tree-proposal-item.is-invalid > span { color: var(--red); }
  .goal-tree-proposal-item > div { min-width: 0; display: grid; gap: 1px; }
  .goal-tree-proposal-item strong, .goal-tree-proposal-item small { overflow-wrap: anywhere; }
  .goal-tree-proposal-item small { color: var(--muted); }
  .goal-tree-proposal-item-explanation { margin-top: 8px; padding: 8px 8px; border-left: 2px solid var(--blue); background: var(--nav-hover); font-size: 11px; }
  .goal-tree-proposal-item-facts { margin: 8px 0 0; padding-left: 16px; color: var(--ink); font-size: 11px; }
  .goal-tree-proposal-item-facts li { margin: 4px 0; overflow-wrap: anywhere; }
  .goal-tree-proposal-item-error { margin-top: 8px; padding: 8px 8px; border: 1px solid color-mix(in srgb, var(--red) 32%, var(--line)); background: var(--red-soft); }
  .goal-tree-proposal-item-error > strong { color: var(--red); font-size: 11px; }
  .goal-tree-proposal-item-error > p { margin: 4px 0 0; color: var(--ink); font-size: 11px; }
  .goal-tree-proposal-conflict { margin: 12px 0 0; padding: 8px 12px; color: var(--red); background: var(--red-soft); }
  .goal-tree-proposal-details { padding: 0 16px 12px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; }
  .goal-tree-proposal-details > section { min-width: 0; padding-top: 12px; }
  .goal-tree-proposal-details .doc-list { margin: 0; }
  .goal-tree-proposal-acceptance { grid-column: 1 / -1; }
  .goal-tree-proposal-acceptance > ol { margin: 0; padding-left: 16px; }
  .goal-tree-proposal-acceptance li { margin: 4px 0; padding-left: 4px; }
  .goal-tree-proposal-acceptance li small { display: block; color: var(--muted); }`;

export const GOALS_DECISION_MOBILE_STYLES = `.goal-tree-proposal-decision .decision-record-heading { align-items: flex-start; }
.goal-tree-proposal-decision .decision-guidance { grid-template-columns: 1fr; }
.goal-tree-proposal-decision .decision-guidance > section { border-right: 0; border-bottom: 1px solid var(--line); }
.goal-tree-proposal-decision .decision-guidance > section:last-child { border-bottom: 0; }
.goal-tree-proposal-decision .decision-scenario dl > div { grid-template-columns: 1fr; gap: 4px; }
.goal-tree-proposal-decision .decision-reason { grid-template-columns: 1fr; gap: 4px; }
.goal-tree-proposal-decision .decision-reason > span { padding-top: 0; }
.goal-tree-proposal-decision .decision-actions { justify-content: flex-end; }`;

export const GOALS_PROPOSAL_MOBILE_STYLES = `.goal-tree-proposal-details { grid-template-columns: 1fr; }
.goal-tree-proposal-acceptance { grid-column: 1; }`;

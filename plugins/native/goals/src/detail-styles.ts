/**
 * One open Goal (91B-2): a page of its own over the list, canvas or board (and over the archive and trash lists), the same wherever
 * it is opened from. A 48px bar holds the way back, named, and the Goal's 「···」; below it the document reads down one 880px column
 * with one left edge for every block, its sub-pages (目标与要求, 完成要求, the record forms) included. Drawn last, and scoped under
 * `body.immersive-workbench` like the older document rules it replaces, so it wins over them.
 */
export const GOALS_DETAIL_STYLES = `
  .goal-collection-shell { position: absolute; inset: 0; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; background: var(--paper); container: goal-board / inline-size; }
  .goal-collection-shell [hidden] { display: none !important; }
  .goal-collection-shell > .goal-stage-list { position: relative; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 16px var(--goal-axis) 32px; }
  /* An empty archive or trash says so above its list, and how a Goal gets there. */
  .goal-collection-empty { flex: none; padding: 40px var(--goal-axis) 8px; }
  .goal-collection-empty .archive-empty { display: grid; justify-items: start; place-content: start; gap: 6px; min-height: 0; max-width: 56ch; padding: 0; text-align: left; }
  .goal-collection-empty .archive-empty > svg { width: 20px; height: 20px; color: var(--muted); }
  .goal-collection-empty .archive-empty h1 { margin: 0; color: var(--ink); font-size: 15px; font-weight: var(--weight-title, 600); }
  .goal-collection-empty .archive-empty p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .goal-collection-shell :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

  body.immersive-workbench .goal-node-workspace { position: absolute; inset: 0; z-index: 3; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; background: var(--paper); container: goal-workspace / inline-size; }
  body.immersive-workbench .goal-node-workspace > .goal-node-toolbar { flex: none; display: flex; align-items: center; gap: 8px; min-height: 48px; height: 48px; padding: 0 16px 0 12px; border: 0; }
  .goal-node-toolbar > .goal-node-back { flex: none; gap: 2px; padding-inline: 6px 10px; }
  .goal-node-toolbar > .goal-node-back svg { width: 14px; height: 14px; }
  .goal-node-end { display: flex; align-items: center; gap: 4px; margin-left: auto; }
  .goal-node-end .goal-more { position: relative; }
  .goal-node-end .goal-more > summary { list-style: none; }
  .goal-node-end .goal-more > summary::-webkit-details-marker { display: none; }
  .goal-node-end .goal-more-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 8; min-width: 200px; transform-origin: 100% 0; animation: craft-drop var(--dur-move) var(--ease-quint) both; }
  .goal-node-end .goal-more:not([open]) > .goal-more-menu { display: none; }
  .goal-node-workbench { position: relative; flex: 1; min-width: 0; min-height: 0; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  body.immersive-workbench .goal-node-workspace .goal-details-aside { position: relative; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; border: 0; background: var(--paper); box-shadow: none; }
  body.immersive-workbench .goal-node-workspace .goal-details-aside > .document-pane { display: block; position: static; overflow: visible; padding: 0; margin: 0; border: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .document-pane > [data-goal-surface][data-goal-surface] { display: block; height: auto; max-height: none; min-height: 100%; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace :focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }

  /* The document: one column, one left edge. */
  body.immersive-workbench .goal-node-workspace :is(.goal-event-document, .trash-goal-document) { display: block; box-sizing: content-box; max-width: 880px; height: auto; max-height: none; margin: 0 auto; padding: 8px 32px 72px; overflow: visible; background: transparent; container-type: normal; }
  body.immersive-workbench .goal-node-workspace .goal-workspace-hero { padding: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .goal-info-popover { background: transparent; box-shadow: none; }
  body.immersive-workbench .goal-node-workspace .goal-info-popover > summary { display: none; }
  body.immersive-workbench .goal-node-workspace .goal-info-body { max-height: none; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-info-body svg { width: 14px; height: 14px; flex: none; }
  .goal-doc-crumb { display: flex; align-items: center; gap: 4px; min-width: 0; margin: 0 0 6px; color: var(--muted); font-size: 12px; }
  .goal-doc-crumb > a { min-width: 0; overflow: hidden; color: var(--ink-soft); text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
  .goal-doc-crumb > a:hover { color: var(--ink); text-decoration: underline; }
  body.immersive-workbench .goal-node-workspace .goal-doc-crumb svg { width: 12px; height: 12px; }
  .goal-doc-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title acts" "line acts"; align-items: start; gap: 8px 24px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-head h1 { grid-area: title; margin: 0; color: var(--ink); font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.02em; overflow-wrap: anywhere; text-wrap: pretty; }
  .goal-doc-line { grid-area: line; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin: 0; color: var(--muted); font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-line .goal-status { display: inline-flex; align-items: center; gap: 4px; min-height: 0; padding: 0; border: 0; background: none; box-shadow: none; font-size: 12px; font-weight: 400; }
  .goal-doc-acts { grid-area: acts; display: flex; align-items: center; gap: 6px; }
  body.immersive-workbench .goal-node-workspace .goal-info-outcome { max-width: none; margin: 16px 0 0; color: var(--ink-soft); font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
  body.immersive-workbench .goal-node-workspace .goal-info-status { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 18px 0 0; padding: 0; border-radius: 0; background: none; color: var(--ink); font-size: 13px; line-height: 1.6; }
  body.immersive-workbench .goal-node-workspace .goal-info-status > p { margin: 0; }
  body.immersive-workbench .goal-node-workspace .goal-info-status > .goal-progress-fact { flex-basis: 100%; color: var(--ink-soft); }
  body.immersive-workbench .goal-node-workspace .goal-info-status .overview-timestamp { color: var(--muted); font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-info-status .mw-btn--link { height: auto; min-height: 0; margin: 0; padding: 0; color: var(--accent); font-size: 13px; }
  .goal-doc-resume { margin-top: 16px; }
  .goal-doc-facts { margin: 14px 0 0; padding: 0; }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements,
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > div { display: grid; grid-template-columns: 112px minmax(0, 1fr) 16px; align-items: center; gap: 12px; width: 100%; min-height: 40px; margin: 0; padding: 0; border: 0; border-top: 1px solid var(--line); background: none; color: var(--ink); font: inherit; font-size: 13px; text-align: left; }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > :last-child { border-bottom: 1px solid var(--line); }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements { cursor: pointer; }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements > span:nth-child(2) { margin: 0; color: var(--ink-soft); }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements > svg { color: var(--muted); }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements:hover > span:first-child { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
  /* What waits for the person is the one thing in amber here. */
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > [data-goal-attention-entry] > span:nth-child(2) { color: var(--tone-attention, var(--amber)); }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > div > dt { color: var(--ink); }
  body.immersive-workbench .goal-node-workspace .goal-doc-facts > div > dd { grid-column: 2 / -1; margin: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  .goal-doc-section { margin-top: 32px; }
  .goal-doc-section > header { display: flex; align-items: baseline; gap: 8px; min-height: 28px; margin-bottom: 4px; }
  body.immersive-workbench .goal-node-workspace .goal-doc-section > header h2 { margin: 0; color: var(--ink-soft); font-size: 13px; font-weight: var(--weight-control, 500); }
  .goal-doc-section > header small { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .goal-doc-children > ul { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
  .goal-doc-child { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 36px; margin: 0 -8px; padding: 0 8px; border-radius: var(--r-row, 8px); color: var(--ink); font-size: 13px; text-decoration: none; transition: background-color var(--dur-hover) var(--ease-quint); }
  .goal-doc-child:hover { background: var(--nav-hover); }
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
  body.immersive-workbench .goal-node-workspace .goal-event-document .goal-layout { display: block; margin: 32px 0 0; border: 0; border-radius: 0; background: none; box-shadow: none; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-pane { display: block; min-height: 0; border: 0; border-radius: 0; background: transparent; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .stream-toolbar { display: flex; align-items: baseline; gap: 8px; height: auto; min-height: 28px; margin-bottom: 4px; padding: 0; border: 0; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .stream-toolbar h2 { margin: 0; color: var(--ink-soft); font-size: 13px; font-weight: var(--weight-control, 500); }
  body.immersive-workbench .goal-node-workspace .goal-event-document [data-event-count] { margin-left: 4px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  body.immersive-workbench .goal-node-workspace .goal-event-document [data-event-timeline] { margin: 0 -8px; padding: 0; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .day-label { margin: 8px 8px 4px; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry { grid-template-columns: 44px 18px minmax(0, 1fr); min-height: 44px; padding: 8px; border-radius: var(--r-row, 8px); }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry:hover { background: var(--nav-hover); }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-entry time { font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-copy strong { font-size: 13px; -webkit-line-clamp: 3; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-copy small { font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; margin-top: 6px; padding: 0; border: 0; color: var(--muted); font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .timeline-footer .mw-btn--link { height: auto; padding: 0; font-size: 12px; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .event-sheet { margin: 0 8px 8px 70px; padding: 4px 0 12px; overflow: visible; }
  body.immersive-workbench .goal-node-workspace .goal-event-document .detail-pane { display: none; }

  /* A sub-page (目标与要求, 完成要求, 记录模板) or a record form takes the Goal's place, on the same column and the same edge. */
  body.immersive-workbench .goal-node-workspace .goal-details-aside:has(.is-editing-goal) { overflow: hidden; }
  body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal { position: absolute; inset: 0; display: flex; flex-direction: column; max-width: 880px; margin: 0 auto; padding: 8px 32px 0; }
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
    body.immersive-workbench .goal-node-workspace :is(.goal-event-document, .trash-goal-document) { padding: 4px 16px 56px; }
    body.immersive-workbench .goal-node-workspace .goal-event-document.is-editing-goal { padding: 4px 16px 0; }
    .goal-doc-head { grid-template-columns: minmax(0, 1fr); grid-template-areas: "title" "line" "acts"; }
    body.immersive-workbench .goal-node-workspace .timeline-compose-options { left: 0; right: auto; }
    body.immersive-workbench .goal-node-workspace .goal-doc-head h1 { font-size: 18px; }
    body.immersive-workbench .goal-node-workspace .goal-info-outcome { margin-top: 12px; font-size: 14px; }
    body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements,
    body.immersive-workbench .goal-node-workspace .goal-doc-facts > div { grid-template-columns: 88px minmax(0, 1fr) 16px; min-height: 44px; }
    body.immersive-workbench .goal-node-workspace .goal-event-document .event-sheet { margin-left: 8px; }
  }
  @media (pointer: coarse) {
    body.immersive-workbench .goal-node-workspace .goal-doc-facts > .goal-info-requirements, .goal-doc-child { min-height: 44px; }
    .goal-node-toolbar > .goal-node-back { min-height: 44px; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .goal-node-workspace:not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint); }
  }
  @media (prefers-reduced-motion: reduce) {
    .goal-node-end .goal-more-menu { animation: none; }
  }
`;

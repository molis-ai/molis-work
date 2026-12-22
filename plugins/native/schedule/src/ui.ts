/** The Schedule page: one table of what is set to run, and beside it the row that is open or the form (`docs/design/whole-product`, 125-1). */
export const SCHEDULE_STYLES = `
  .sch { container-type: inline-size; display: flex; height: 100%; min-height: 0; background: var(--paper); color: var(--ink); }
  .sch-main { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
  .sch-main > * { max-width: var(--measure-form, 874px); margin-inline: auto; }
  .sch-head { display: flex; align-items: center; gap: 8px; min-height: 40px; }
  .sch-title { display: flex; flex: 1; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; h1 { display: flex; align-items: baseline; gap: 10px; margin: 0; font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.3; span { color: var(--muted); font-size: 14px; font-weight: 400; font-variant-numeric: tabular-nums; } } }
  .sch-lede { margin-block: 4px 0; color: var(--muted); font-size: 13px; line-height: 1.6; text-wrap: pretty; }
  .sch-nomodel { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block: 16px 0; padding: 14px 18px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-rows { display: grid; margin-block: 16px 0; padding: 0; list-style: none; li + li { border-top: 1px solid var(--line); } }
  .sch-row {
    display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px; padding: 8px 12px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); font: inherit; text-align: start; cursor: pointer;
    &:hover { background: var(--nav-hover); } &[aria-pressed="true"] { background: var(--nav-active); } &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    &[data-dimmed] :is(b, .sch-lead) { color: var(--ink-soft); }
  }
  .sch-lead { display: grid; flex: none; place-items: center; width: 20px; color: var(--muted); svg { width: 16px; height: 16px; } }
  .sch-name { display: flex; flex: 1; align-items: baseline; gap: 2px 12px; min-width: 0; b { flex: none; max-width: 60%; overflow: hidden; font-size: 14px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; } small { min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; } }
  .sch-last { display: flex; flex: none; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; white-space: nowrap; > svg { width: 14px; height: 14px; } [data-warn] { color: var(--amber); } }
  .sch-next { flex: none; width: 116px; color: var(--ink-soft); font-size: 13px; font-variant-numeric: tabular-nums; text-align: end; white-space: nowrap; }
  .sch-more { margin-block: 12px; text-align: center; }

  .sch-side { display: none; flex: none; flex-direction: column; width: min(400px, 44cqi); min-height: 0; margin: 12px 12px 12px 0; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper); [data-open] > & { display: flex; } }
  .sch-side-head { display: flex; flex: none; align-items: center; gap: 8px; padding: 14px 12px 6px 20px; h2 { flex: 1; min-width: 0; margin: 0; overflow-wrap: anywhere; font-size: 17px; font-weight: var(--weight-title, 600); line-height: 1.4; } }
  .sch-side-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 20px; padding: 8px 20px 20px; > * { flex: none; } p { margin: 0; font-size: 13px; line-height: 1.7; } }
  .sch-part h3 { margin: 0 0 6px; color: var(--muted); font-size: 12px; font-weight: 500; }
  .sch-line { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; min-height: 32px; font-size: 14px; b { display: block; font-weight: 600; } small { color: var(--muted); font-size: 12px; } }
  .sch-said { margin: 0; padding: 12px 14px; border-radius: var(--r-control); background: var(--surface-soft); font-size: 14px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sch-part details { margin-top: 8px; color: var(--ink-soft); font-size: 12px; summary { cursor: pointer; } pre { max-height: 220px; margin: 8px 0 0; padding: 12px; overflow: auto; border-radius: var(--r-control); background: var(--surface-soft); font: 12px/1.6 var(--font-mono, monospace); overflow-wrap: anywhere; white-space: pre-wrap; } }
  .sch-muted { color: var(--muted); }
  .sch-runs { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; li { display: flex; align-items: center; gap: 10px; min-height: 36px; font-size: 13px; > svg { flex: none; width: 14px; height: 14px; color: var(--muted); } > span:not([data-slot]) { flex: 1; min-width: 0; color: var(--ink-soft); } } time { flex: none; font-variant-numeric: tabular-nums; } small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; } }
  .sch-side-foot { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 20px 16px; .mw-action-status { flex: 1 0 100%; margin: 0; } }
  .sch-grow { flex: 1; }
  .sch-field { display: grid; gap: 6px; justify-items: start; color: var(--ink-soft); font-size: 12px; :is(textarea, .mw-input) { width: 100%; } textarea { height: auto; padding-block: 10px; font-size: 14px; line-height: 1.6; resize: vertical; } small { color: var(--muted); line-height: 1.6; } }
  .sch-once { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

  /* By the pane's width: beside another page it is as narrow as on a phone, and one thing is shown at a time. */
  @container (max-width: 860px) {
    .sch-last { display: none; }
    .sch-name { flex-direction: column; gap: 2px; b, small { max-width: 100%; } }
  }
  @container (max-width: 680px) {
    .sch-main { padding: 16px; }
    [data-open] > .sch-main { display: none; }
    .sch-side { flex: 1; width: auto; margin: 0; border: 0; border-radius: 0; }
  }
`;

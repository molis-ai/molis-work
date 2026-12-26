/** The Schedule page: one table of what runs by itself, its owners' too, with the open row unfolded in it (`docs/design/redesign-1224`, 自动). */
export const SCHEDULE_STYLES = `
  .sch { --sch-when: 96px; container-type: inline-size; height: 100%; min-height: 0; background: var(--paper); color: var(--ink); }
  :root:not(:lang(zh)) .sch { --sch-when: 124px; }
  .sch-main { height: 100%; overflow: auto; padding: 32px 24px 40px; > * { max-width: var(--measure-reading, 700px); margin-inline: auto; } }
  .sch h2 { margin: 0 0 4px; color: var(--ink-soft); font-size: 12px; font-weight: 600; }
  .sch-group { margin-block-start: 24px; }
  .sch-rows { margin: 0 -10px; padding: 0; list-style: none; }
  .sch-row {
    display: grid; grid-template-columns: var(--sch-when) minmax(0, 1fr) auto 92px; align-items: center; gap: 4px; width: 100%; min-height: 42px; padding: 6px 10px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-hover); } &[aria-expanded="true"] { background: var(--nav-active); } &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .sch-when { color: var(--ink-soft); font-variant-numeric: tabular-nums; }
  .sch-title { font-size: 14px; font-weight: 500; }
  .sch-last { max-width: 200px; padding-inline: 12px; color: var(--muted); text-align: end; &[data-warn] { color: var(--amber); } }
  .sch-who { display: flex; align-items: center; justify-content: end; gap: 6px; color: var(--muted); svg { flex: none; width: 15px; height: 15px; } span { overflow: hidden; text-overflow: ellipsis; } }
  .sch-open { padding: 4px 10px 16px calc(var(--sch-when) + 14px); }
  .sch-more { margin-block: 16px; text-align: center; }

  .sch-panel {
    display: grid; gap: 10px; animation: sch-unfold var(--dur-move) var(--ease-quint); > * { min-width: 0; margin: 0; } p { font-size: 13px; line-height: 1.6; }
    &[inert] { opacity: .6; }
  }
  .sch-new:not(:empty) { margin-block-start: 16px; padding: 16px 18px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); }
  @keyframes sch-unfold { from { opacity: 0; transform: translateY(-4px); } }
  @media (prefers-reduced-motion: reduce) { .sch-panel { animation: none; } .sch-row { transition: none; } }
  .sch-panel .sch-new-title { color: var(--ink); font-size: 15px; }
  .sch-sentence { display: flex; align-items: center; gap: 8px; .mw-input-group { flex: 1; min-width: 0; } }
  .sch-read { display: grid; gap: 4px; padding: 14px 16px; border-radius: var(--r-control); background: var(--surface-soft); p { margin: 0; overflow-wrap: anywhere; } b { font-size: 14px; font-weight: 600; } .sch-acts { margin-block-start: 8px; } }
  .sch-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .sch-muted { color: var(--muted); font-size: 13px; }
  .sch-said { padding: 10px 14px; border-radius: var(--r-control); background: var(--surface-soft); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sch-panel details { color: var(--ink-soft); font-size: 12px; summary { cursor: pointer; } pre { max-height: 220px; margin: 8px 0 0; padding: 12px; overflow: auto; border-radius: var(--r-control); background: var(--surface-soft); font: 12px/1.6 var(--font-mono, monospace); overflow-wrap: anywhere; white-space: pre-wrap; } }
  .sch-runs { display: grid; gap: 2px; padding: 0; list-style: none; li { display: flex; align-items: baseline; gap: 10px; min-height: 28px; font-size: 13px; > svg { flex: none; align-self: start; width: 14px; height: 14px; margin-block-start: 3px; color: var(--muted); } > span { flex: 1; min-width: 0; } } time { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; } small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; } }
  .sch-form { display: grid; gap: 16px; }
  .sch-field { display: grid; gap: 6px; justify-items: start; color: var(--ink-soft); font-size: 12px; :is(textarea, .mw-input) { width: 100%; } textarea { height: auto; padding-block: 10px; font-size: 14px; line-height: 1.6; resize: vertical; } small { color: var(--muted); line-height: 1.6; } }
  .sch-once { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

  .sch-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block-start: 16px; padding: 14px 18px; border-radius: var(--r-card); background: var(--surface-soft); > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-unread { margin-block-start: 16px; }

  /* By the pane's width: beside another page it is as narrow as on a phone, and a row says its time and its last result under its name. */
  @container (max-width: 620px) {
    .sch-main { padding-block: 16px 32px; padding-inline: var(--mw-page-insets, 16px); }
    .sch-rows { margin-inline: 0; }
    .sch-row { padding-inline: 8px; grid-template: "title who" auto "when last" auto / minmax(0, 1fr) auto; gap: 2px 12px; min-height: 52px; }
    .sch-title { grid-area: title; } .sch-who { grid-area: who; } .sch-when { grid-area: when; color: var(--muted); } .sch-last { grid-area: last; padding: 0; }
    .sch-open { padding-inline: 8px; }
  }
`;

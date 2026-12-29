export const TODO_STYLES = `
  [data-todo=workbench] { --plugin-tint: var(--ink-soft); }
  [data-todo=workbench] .todo-list { display: flex; flex-direction: column; gap: 10px; padding-bottom: 12px; }
  /* The page: its name and how much is in it, the views under them, then the parts (docs/design/whole-product, 125-1 \`todos\`). */
  .todo-views { display: flex; flex-wrap: wrap; gap: 2px; max-width: 100%; }
  .todo-views .mw-toggle { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex: auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
  @container plugin-stage (max-width: 520px) {
    .todo-views { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
    .todo-views .mw-toggle { min-height: var(--compact-h); padding-inline: 4px; white-space: normal; overflow-wrap: anywhere; }
    .todo-review-toggle { grid-column: 1 / -1; }
  }
  @media (pointer: coarse) {
    .todo-views .mw-toggle { min-height: 44px; min-width: 44px; }
  }
  [data-todo=workbench] .todo-quick[hidden], [data-todo-scope-view="archived"] :is(.todo-quick, .todo-done, .todo-pick) { display: none; }
  .todo-views .mw-toggle[hidden] { display: none; }
  .todo-views small { font-size: 12px; font-weight: 400; }
  [data-todo=workbench] .todo-views { width: fit-content; }
  [data-todo=workbench] .todo-list > .mw-page-head { margin-bottom: 3px; }
  [data-todo=workbench] .todo-list > * { flex-shrink: 0; }
  body.immersive-workbench [data-todo=workbench] .todo-list > .todo-empty { min-height: auto; flex-grow: 1; padding-block: 28px; }
  .todo-empty p:empty, .todo-section:not(:has(.todo-link, .todo-source, .todo-manual, button:not([hidden]))) { display: none; }
  [data-todo-scope-view="archived"] .todo-row { grid-template-columns: minmax(0, 1fr); }
  @container plugin-stage (max-width: 640px) {
    [data-todo=workbench] .todo-views { width: 100%; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .todo-archive-toggle { grid-column: 1 / -1; }
  }

  /* Jotting is quiet, as on the project home: one soft well, its edge only while writing; what was read from the words lands beneath. */
  .todo-quick {
    display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 0 4px;
    padding: 4px; border-radius: var(--r-card, 12px); background: var(--control-fill);
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint);
    &:has(> .todo-quick-input:focus) { background: var(--paper); box-shadow: inset 0 0 0 1px var(--control-ring); }
    > .todo-quick-input { &, &:hover, &:focus { padding-inline: 12px 4px; border-color: transparent; background: none; box-shadow: none; } }
  }
  .todo-quick-meta { display: contents; > .mw-btn { grid-area: 1 / 3; } > [data-todo-quick-draft] { grid-column: 2; } }
  .todo-quick-parts { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; padding: 4px 8px 6px; &:empty { display: none; } }
  /* A long project name ellipsizes; the short choices keep their words. */
  .todo-chip { display: inline-flex; align-items: center; gap: 2px; height: 24px; padding: 0 2px 0 8px; border-radius: var(--r-tag); font-size: 12px; color: var(--ink-soft); background: var(--nav-hover); }
  .todo-chip--due_date { color: var(--ink); }
  .todo-chip-remove { display: inline-grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: var(--r-tag); background: transparent; color: var(--muted); cursor: pointer; }
  .todo-chip-remove:hover, .todo-chip-remove:focus-visible { background: var(--nav-active); color: var(--ink); }
  .todo-chip-remove svg { width: 12px; height: 12px; }
  .todo-quick-hint, .todo-hint, .todo-muted { font-size: 12px; color: var(--muted); margin: 0; }

  .todo-summary { white-space: pre-line; margin: 0; padding: 0 4px; font-size: 13px; color: var(--ink-soft); }
  .todo-reminders { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--r-card, 12px); box-shadow: var(--lift-1); }
  .todo-reminders[hidden] { display: none; }
  .todo-reminders h2 { margin: 0; font-size: 12px; font-weight: 400; color: var(--tone-attention, var(--ink-soft)); }
  .todo-reminder { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; min-height: 36px; }
  .todo-reminder-text { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
  .todo-reminder-text .mw-btn--link { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .todo-reminder-text small { flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .todo-reminder-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }
  .todo-reminder-later { position: relative; }
  .todo-reminder-later > summary { list-style: none; }
  .todo-reminder-later > summary::-webkit-details-marker { display: none; }
  .todo-reminder-later .mw-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 6; min-width: 140px; }
  /* The foot of the list: the note about what was just done and the bar for the picked rows stay in view while the list scrolls,
     and take no room above the rows, so a note never moves the next row from under the pointer. */
  .todo-dock { position: sticky; bottom: 8px; z-index: 5; display: flex; flex-direction: column; align-items: stretch; gap: 6px; margin-top: 8px; pointer-events: none; }
  .todo-dock > * { pointer-events: auto; }
  .todo-note { display: flex; align-items: center; gap: 8px; align-self: flex-start; max-width: 100%; margin: 0; padding: 6px 12px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-3); font-size: 13px; color: var(--ink-soft); }
  .todo-note[hidden] { display: none; }
  .todo-note.is-error { color: var(--red, var(--ink)); }
  .todo-loading { display: flex; flex-direction: column; gap: 8px; padding: 4px; }
  .todo-loading[hidden] { display: none; }
  .todo-loading .mw-skeleton { height: 36px; border-radius: var(--r-row, 8px); }

  /* The list is one multi-select listbox: a row is an option, focused as a whole; its done button is reached with →. */
  .todo-rows { display: flex; flex-direction: column; min-width: 0; }
  .todo-group { display: flex; flex-direction: column; min-width: 0; }
  .todo-group-head { display: flex; align-items: baseline; gap: 8px; min-height: 28px; margin-top: 10px; padding: 0 8px; color: var(--muted); font-size: 12px; }
  .todo-group-head > strong { font-weight: 500; color: var(--ink-soft); }
  .todo-group:first-child > .todo-group-head { margin-top: 0; }
  /* A person being waited on: who, from how many things and how long, and the one letter about all of them at the row's end. */
  .todo-group-head.todo-person { align-items: center; gap: 4px 10px; min-height: 40px; margin-top: 20px; padding: 0; font-size: 13px; }
  .todo-group:first-child > .todo-group-head.todo-person { margin-top: 4px; }
  .todo-person > :is(.mw-avatar, .mw-btn) { flex: none; }
  .todo-person-who { display: flex; flex: 1; flex-wrap: wrap; align-items: baseline; gap: 0 10px; min-width: 0; }
  .todo-person-who > strong { font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
  .todo-person-nudged { text-align: right; text-wrap: balance; }
  .todo-person-facts { display: flex; flex-wrap: wrap; min-width: 0; font-variant-numeric: tabular-nums; }
  .todo-person-facts > span { white-space: nowrap; }
  .todo-person-facts > span:not(:last-child)::after { content: "·"; margin: 0 5px; }
  .todo-days { grid-column: 4; min-width: 5em; color: var(--ink-soft); font-size: 13px; font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
  .todo-repeat { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; max-width: 24em; padding: 0 6px; border: 0; border-radius: var(--r-control); background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
  .todo-repeat > svg { width: 12px; height: 12px; flex: none; }
  .todo-repeat > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .todo-repeat:is(:hover, :focus-visible) { background: var(--nav-hover); color: var(--ink); }
  .todo-repeat:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }

  /* The column at the right: beside the list or the open todo, which make room for it; alone on a narrow page. */
  .todo-side { position: absolute; inset: 12px 12px auto auto; z-index: 4; box-sizing: border-box; display: flex; flex-direction: column; width: var(--todo-side-w); max-height: calc(100% - 24px); margin: 0; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-3); animation: craft-rise var(--dur-arrive) var(--ease-quint) both; }
  .todo-side[hidden] { display: none; }
  [data-todo=workbench] { --todo-side-w: min(360px, 44cqi); }
  /* Both absolute pages measure their insets against the first track. The panel stays at the frame's right edge. */
  @container plugin-stage (width > 860px) {
    body.immersive-workbench .plugin-stage-shell[data-todo=workbench][data-todo-side-open] {
      display: grid; grid-template-columns: minmax(0, 1fr) calc(var(--todo-side-w) + 16px);
      > :is(.plugin-stage-list, .plugin-stage-workspace) { grid-column: 1 / 2; }
    }
  }
  .todo-side-head { display: flex; flex: none; align-items: center; gap: 8px; padding: 14px 12px 6px 20px; }
  .todo-side-head > h2 { flex: 1; min-width: 0; margin: 0; font-size: 17px; font-weight: var(--weight-title, 600); line-height: 1.4; }
  .todo-side-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 12px; padding: 4px 20px 20px; }
  .todo-side-body > * { flex: none; }
  .todo-side-body > :is(p, [data-nudge-note]:empty) { margin: 0; }
  .todo-side-body > [data-nudge-note]:empty { display: none; }
  .todo-side-of { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
  .todo-side-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  /* What the letter asks about: a ticked thing is in it. */
  .todo-nudge-items { display: flex; flex-wrap: wrap; gap: 6px; }
  .todo-nudge-item { display: inline-flex; align-items: center; gap: 6px; min-height: 30px; max-width: 100%; padding: 0 11px 0 8px; border: 0; border-radius: 15px; background: transparent; box-shadow: inset 0 0 0 1px var(--line-strong); color: var(--ink); font: inherit; font-size: 13px; cursor: pointer; }
  .todo-nudge-item > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .todo-nudge-item > svg { width: 13px; height: 13px; flex: none; }
  .todo-nudge-item[aria-pressed="true"] { background: var(--nav-active); }
  .todo-nudge-item[aria-pressed="false"] { color: var(--muted); box-shadow: inset 0 0 0 1px var(--line); }
  .todo-nudge-item[aria-pressed="false"] > svg { visibility: hidden; }
  .todo-nudge-item:hover { background: var(--nav-hover); }
  .todo-nudge-item:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  /* The platform draws the letter over this place and sets its height (the page host's letter card). */
  .todo-nudge-letter { min-height: 1px; }
  .todo-nudge-after { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 12px; line-height: 1.65; color: var(--muted); }
  .todo-side .todo-nudge-after > :is(.mw-select, .mw-select-picker) { flex: none; width: auto; min-width: 0; max-width: 100%; }
  @container plugin-stage (max-width: 860px) {
    body.immersive-workbench .plugin-stage-shell[data-todo=workbench][data-todo-side-open] { > :is(.plugin-stage-list, .plugin-stage-workspace) { visibility: hidden; } > .todo-side { inset: 0; width: auto; max-height: none; border-radius: 0; box-shadow: none; } }
  }

  .todo-section-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; min-height: 28px; margin-top: 26px; color: var(--muted); font-size: 13px; }
  .todo-section-head:first-child { margin-top: 6px; }
  .todo-section-head > strong { font-weight: 400; color: var(--ink-soft); white-space: nowrap; }
  .todo-section-hint { margin-left: auto; font-size: 12px; }
  .todo-closed-fold { align-items: center; width: fit-content; min-height: 32px; padding: 0 8px 0 4px; border: 0; border-radius: var(--r-control); background: transparent; font: inherit; font-size: 13px; cursor: pointer; }
  .todo-closed-fold > svg { width: 12px; height: 12px; transition: transform var(--dur-move) var(--ease-quint); }
  .todo-closed-fold[aria-expanded="true"] > svg { transform: rotate(90deg); }
  .todo-closed-fold:hover { background: var(--nav-hover); }
  .todo-closed-fold:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .todo-closed-more { align-self: flex-start; margin: 4px 0; }
  .todo-row { display: grid; grid-template-columns: 28px minmax(0, 1fr); align-items: center; gap: 4px; position: relative; min-width: 0; padding: 0; border-radius: var(--r-row); cursor: pointer; }
  .todo-row .todo-pick { grid-area: 1 / 1; }
  .todo-row .todo-done { grid-area: 1 / 1; }
  [data-todo-picking=true] .todo-done, [data-todo-picking=false] .todo-pick { display: none; }
  [data-todo-picking=true] .todo-row[aria-selected=true] { background: var(--nav-active); }
  .todo-row:hover { background: var(--nav-hover); }
  .todo-row:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .todo-row.is-current { background: var(--nav-active); }
  .todo-pick { justify-self: center; }
  .todo-done { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--faint); cursor: pointer; }
  .todo-done:hover, .todo-done:focus-visible { color: var(--ink); background: var(--nav-hover); }
  .todo-done svg { width: 16px; height: 16px; }
  .todo-done.is-done { color: var(--tone-done, var(--ink)); }
  .todo-done:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  body.immersive-workbench .plugin-stage-list .todo-row > .todo-entry.mw-stage-entry { display: flex; flex-direction: column; justify-content: center; align-items: stretch; gap: 3px; width: auto; min-width: 0; height: auto; min-height: 64px; padding: 8px 4px; text-align: left; }
  .todo-title { font-size: 15px; font-weight: 500; line-height: 1.5; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); }
  .todo-row-info, .todo-trail, .todo-meta { display: flex; align-items: center; flex-wrap: wrap; min-width: 0; gap: 2px 10px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .todo-row-info > :empty { display: none; }
  .todo-meta-part { min-width: 0; overflow-wrap: anywhere; }
  .todo-row-info > .todo-meta-part--due { margin-left: auto; }
  .todo-row-info .mw-status { padding: 0; border: 0; font-size: inherit; background: transparent; }
  .todo-row-info .todo-days { min-width: auto; font-size: inherit; }
  .todo-row-state { order: -1; }
  .todo-row[data-todo-status="done"]:not(:hover, .is-current) { background: var(--green-soft); }
  .todo-row[data-todo-status="done"] .todo-title { text-decoration: line-through; text-decoration-color: var(--faint); }

  .todo-review { display: flex; flex-direction: column; gap: 14px; }
  .todo-review[hidden] { display: none; }
  .todo-batch-review { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: var(--r-card, 12px); box-shadow: var(--lift-1); }
  .todo-batch-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
  .todo-batch-head h2 { margin: 0; font-size: 15px; font-weight: 400; color: var(--ink); }
  .todo-batch-head small { font-size: 12px; color: var(--muted); }
  .todo-batch-materials > summary, .todo-batch-reference > summary, .todo-batch-raw > summary { cursor: pointer; font-size: 12px; color: var(--muted); }
  .todo-batch-raw pre { margin: 4px 0 0; padding: 6px 10px; border-left: 2px solid var(--line-strong); font: inherit; font-size: 12px; color: var(--ink-soft); white-space: pre-wrap; overflow-wrap: anywhere; }
  .todo-candidate { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: start; gap: 4px 10px; padding: 10px 0; border-top: 1px solid var(--line); }
  .todo-candidate > .mw-check { margin-top: 3px; justify-self: center; }
  .todo-candidate-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .todo-candidate-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
  .todo-candidate-head strong { font-weight: 400; color: var(--ink); overflow-wrap: anywhere; }
  .todo-candidate-kind { flex: none; padding: 0 6px; border-radius: var(--r-tag); font-size: 11px; line-height: 18px; color: var(--ink-soft); background: var(--nav-hover); }
  .todo-candidate-kind--suggestion, .todo-candidate-unverified { color: var(--muted); background: transparent; box-shadow: inset 0 0 0 1px var(--line); }
  .todo-candidate-unverified { flex: none; padding: 0 6px; border-radius: var(--r-tag); font-size: 11px; line-height: 18px; }
  .todo-candidate-why, .todo-candidate-existing, .todo-candidate-uncertain { margin: 0; font-size: 12px; color: var(--ink-soft); }
  .todo-candidate-existing--conflict, .todo-candidate-existing--maybe_done { color: var(--tone-attention, var(--ink)); }
  .todo-candidate-uncertain { color: var(--muted); }
  .todo-candidate-evidence { margin: 0; padding: 2px 10px; border-left: 2px solid var(--line-strong); font-size: 12px; color: var(--ink-soft); }
  .todo-candidate-evidence small { color: var(--faint); }
  .todo-candidate-protected { font-size: 12px; }
  .todo-candidate-suggest { padding: 0; height: auto; font-size: 12px; }
  .todo-candidate-editor { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 8px 12px; padding-top: 6px; }
  .todo-candidate-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px; }
  .todo-batch-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 10px; border-top: 1px solid var(--line); }
  .todo-review-toggle[hidden] { display: none; }
  /* A narrow pane (the frame's own width) or a touch screen: actions go under the candidate, the main one spans the row. */
  @container plugin-stage (max-width: 720px) {
    .todo-candidate { grid-template-columns: 32px minmax(0, 1fr); }
    .todo-candidate-actions { grid-column: 2; justify-content: flex-start; }
    .todo-batch-foot .mw-btn--primary { width: 100%; justify-content: center; }
  }
  @media (pointer: coarse) {
    .todo-candidate { grid-template-columns: 32px minmax(0, 1fr); }
    .todo-candidate-actions { grid-column: 2; justify-content: flex-start; }
  }
  .todo-batch { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 6px 8px; border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--lift-3); }
  .todo-batch[hidden] { display: none; }
  .todo-batch strong { font-weight: 400; font-size: 13px; margin-right: 6px; font-variant-numeric: tabular-nums; }

  /* Keep the same reading axis when moving between the list, inbox and an editable to-do. */
  .todo-detail { position: relative; overflow: hidden; container: todo-detail / inline-size; }
  .todo-detail .todo-column { max-width: var(--measure-reading); margin-inline: clamp(20px, var(--mw-page-center, 50%) - var(--measure-reading)/2, 100% - var(--measure-reading) - 20px) 20px; overflow-wrap: anywhere; }
  .todo-bar, .todo-nav, .todo-pager, .todo-acts { display: flex; align-items: center; }
  .todo-bar { --control-h: var(--compact-h); flex: none; justify-content: space-between; flex-wrap: wrap; gap: 6px; padding: 15px 0 11px; color: var(--muted); }
  .todo-bar > h1 { font-size: 13px; }
  .todo-bar .mw-btn { min-width: var(--compact-h); min-height: var(--compact-h); }
  .todo-bar .mw-btn--icon-only { width: var(--compact-h); }
  .todo-nav .todo-back { padding-inline: 5px; margin-inline-start: -6px; color: var(--muted); gap: 4px; font-size: 13px; }
  .todo-detail :is(.todo-back, .todo-section > h2 > .mw-btn, [data-todo-edit-wait]):not(:hover, :focus-visible) { border-color: transparent; box-shadow: none; }
  .todo-bar .mw-btn svg { flex: none; width: 16px; height: 16px; transform: none; }
  .todo-pager { gap: 2px; font-size: 12px; }
  .todo-pager::before { content: ""; width: 1px; height: 14px; margin-inline: 8px; background: var(--line-strong); }
  .todo-pager .mw-btn:enabled { color: var(--muted); }
  .todo-acts { gap: 7px; margin-inline-start: auto; flex-wrap: wrap; }
  .todo-acts > .mw-btn { font-size: 13px; gap: 4px; padding-inline: 9px; }
  .todo-acts > .mw-btn svg { width: 14px; height: 14px; }
  .todo-detail [hidden] { display: none; }
  .todo-save { display: inline-flex; align-items: center; margin-left: auto; color: var(--muted); font-size: 12px; white-space: nowrap; gap: 4px; }
  .todo-save[data-mw-state="unsaved"] { color: var(--ink); }
  .todo-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .todo-editor { padding: 18px 0 64px; }
  .todo-detail :is(.todo-prop, .todo-manual, .todo-title-error, .todo-work, .todo-hist > summary, .todo-link, .todo-source-head) > svg { width: 15px; height: 15px; flex: none; color: var(--muted); }
  .todo-alert { margin-bottom: 16px; }
  .todo-titlebox { display: grid; gap: 8px; min-width: 0; }
  /* The platform frames every bare textarea (textarea:not(.mw-textarea)); these two are the page's own text, so the frame is taken off here and only shows on hover and focus. They grow by the shared data-fit sizing, without its two-line floor and its cap. */
  .todo-detail .todo-editor textarea.todo-name, .todo-detail .todo-editor textarea.todo-notes { display: block; box-sizing: content-box; border: 0; resize: none; overflow: hidden; max-height: none; background: transparent; box-shadow: none; color: var(--ink); font: inherit; overflow-wrap: anywhere; cursor: text; }
  .todo-detail .todo-editor textarea.todo-name { width: 100%; min-height: 0; margin: -4px -8px; padding: 4px 8px; border-radius: var(--r-control); font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.42; letter-spacing: -.02em; }
  .todo-detail .todo-editor textarea.todo-name[data-closed] { color: var(--ink-soft); }
  .todo-detail .todo-editor textarea.todo-notes { width: 100%; min-height: 52px; margin: -8px -12px; padding: 8px 12px; border-radius: var(--r-row); font-size: 16px; line-height: 1.76; }
  /* What another writer changed that the person had not seen: kept beside the field, said in a quiet note per change. */
  .todo-other:empty { display: none; }
  .todo-other { display: grid; gap: 4px; margin-top: 8px; }
  .todo-other > .mw-note > span { white-space: pre-line; overflow-wrap: anywhere; }
  .todo-name::placeholder, .todo-notes::placeholder { color: var(--faint); font-weight: 400; }
  .todo-detail .todo-editor textarea.todo-name:enabled:not(:read-only):hover, .todo-detail .todo-editor textarea.todo-notes:enabled:not(:read-only):hover { background: var(--nav-hover); }
  .todo-detail .todo-editor textarea.todo-name:focus, .todo-detail .todo-editor textarea.todo-notes:focus { background: transparent; }
  .todo-detail .todo-editor textarea.todo-name[aria-invalid="true"] { box-shadow: inset 0 0 0 1px var(--red), 0 0 0 3px color-mix(in srgb, var(--red) 14%, transparent); }
  .todo-title-error { display: flex; align-items: center; gap: 4px; margin: 0; color: var(--red); font-size: 12px; }
  .todo-title-error[hidden] { display: none; }
  .todo-line { display: flex; flex-wrap: wrap; align-items: center; gap: 1px 7px; min-width: 0; margin: 6px 0 20px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .todo-facts:empty, .todo-timing:not(:has(> button:not([hidden]))) { display: none; }
  .todo-timing { display: flex; flex-wrap: wrap; align-items: center; gap: inherit; min-width: 0; }
  .todo-line .todo-state { margin-left: -6px; background: transparent; border: none; box-shadow: none; }
  .todo-state { height: 28px; min-height: 28px; padding: 0 6px 0 8px; gap: 6px; border-radius: var(--r-control); font-size: 13px; cursor: pointer; transition: background-color var(--dur-move) var(--ease-quint), color var(--dur-move) var(--ease-quint); }
  .todo-state:hover, .todo-state[aria-expanded="true"] { background: var(--status-bg, var(--rail)); box-shadow: inset 0 0 0 1px var(--status-tone); }
  .todo-state:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  .todo-state > svg:last-child { width: 12px; height: 12px; opacity: .7; }
  .todo-state > .mw-state-ring { margin: 0; }
  .todo-line .todo-prop { width: auto; min-height: 30px; gap: 5px; color: var(--muted); padding: 0 5px; font-size: inherit; }
  .todo-line .todo-prop.is-late { color: var(--red); }
  .todo-more-menu [data-todo-delegate] { display: none; }
  .todo-acts:has([data-restore]) [data-todo-archive-menu] { display: none; }
  @container todo-detail (width > 560px) {
    .todo-acts:has([data-todo-archive-here]:not([hidden])) [data-todo-archive-menu] { display: none; }
  }
  .todo-more > summary { padding: 0; justify-content: center; }
  .todo-more-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; min-width: 232px; max-width: min(320px, 90cqw); max-height: calc(100cqh - 80px); overflow: auto; transform-origin: 100% 0; }

  /* The writing column. */
  .todo-main { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
  .todo-works > div { display: grid; gap: 12px; }
  .todo-works[hidden] { display: none; }
  .todo-section { display: grid; grid-template-columns: 15px minmax(0, 1fr) fit-content(23%) fit-content(26%) auto; column-gap: 9px; min-width: 0; border-top: 1px solid var(--line); padding-top: 16px; margin-top: 4px; }
  .todo-section > h2 { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; margin: 0 0 5px; font-size: 13px; font-weight: 500; color: var(--muted); }
  .todo-section > h2 > .mw-btn { margin-inline: auto -7px; padding-inline: 6px; color: inherit; font-size: inherit; }
  .todo-section:not(:has(.todo-link, .todo-source, .todo-manual)) .todo-related-title { display: none; }
  .todo-none { margin: 0; color: var(--muted); font-size: 13px; }

  .todo-now { display: grid; gap: 10px; padding-inline-start: 13px; border-left: 2px solid var(--line-strong); }
  .todo-now[data-kind="hold"] { border-color: var(--hue-cyan); }
  .todo-now[data-kind="you"] { border-color: var(--amber); }
  .todo-wait-copy { flex: 1 1 180px; min-width: 0; }
  .todo-wait-copy strong { color: var(--ink); font-size: 14px; font-weight: 500; white-space: pre-wrap; }
  .todo-wait-copy div, .todo-wait > small { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .todo-now-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-height: 24px; }
  .todo-wait > small { grid-column: 1 / -1; }
  .todo-wait-days { grid-column: 1 / -1; }
  .todo-wait > input[type="email"] { grid-column: 1 / -1; }
  .todo-wait { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); gap: 8px; }
  .todo-wait-days { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
  .todo-wait > .mw-input { box-sizing: border-box; min-width: 0; background-color: var(--paper); border-color: var(--control-input); }
  .todo-wait-days > .mw-btn { white-space: nowrap; }
  .todo-work { display: flex; align-items: center; gap: 10px; min-width: 0; font-size: 13px; }
  .todo-work > strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: var(--ink); }
  .todo-work > .mw-btn { flex: none; }
  .todo-out { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 12px; border-radius: var(--r-row); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line), var(--lift-1); min-width: 0; font-size: 13px; }
  .todo-out > :is(.mw-btn--link, span:not(.todo-tag)) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; justify-content: flex-start; text-align: left; }
  .todo-muted { flex: none; }

  /* One set of columns for sources, links and read-only backlinks, even when an action is absent. */
  .todo-sources, [data-todo-links], .todo-linked, .todo-source, .todo-source-head, .todo-link { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; min-width: 0; }
  .todo-link, .todo-source-head { align-items: center; gap: 0 9px; min-height: 40px; padding: 4px 0; text-align: start; white-space: normal; }
  .todo-ref-name { grid-column: 2; grid-row: 1; min-width: 0; color: var(--ink-soft); font-size: 14px; font-weight: 500; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; text-wrap: balance; justify-content: flex-start; text-align: start; }
  .todo-tag, .todo-ref-value { color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.5; overflow-wrap: anywhere; }
  .todo-tag:empty { display: none; }
  .todo-section .todo-tag { grid-column: 3; grid-row: 1; }
  /* Dependency directions are full sentences. Keep them with their title, out of the comparison columns. */
  .todo-link > .todo-tag:is([data-kind=blocked_by], [data-kind=blocks]) { grid-column: 2 / -3; grid-row: 2; }
  .todo-ref-value { grid-column: 4; grid-row: 1; text-align: end; }
  .todo-source-head > svg:last-child, .todo-link > .todo-unlink { grid-column: -2; grid-row: 1; justify-self: center; }
  .todo-link > .todo-unlink { width: 28px; min-width: 28px; min-height: 28px; margin-inline: -6px; }
  .todo-evidence { grid-column: 2 / -1; margin: 0 0 10px; font-size: 13px; color: var(--muted); }
  .todo-evidence summary { display: flex; align-items: center; gap: 9px; margin-inline-start: -24px; min-height: 28px; list-style: none; cursor: pointer; width: fit-content; }
  .todo-evidence :is(p, blockquote) { margin: 6px 0; line-height: 1.7; white-space: pre-wrap; color: var(--ink-soft); }
  .todo-evidence blockquote { padding-left: 10px; border-left: 2px solid var(--line); }
  .todo-manual { grid-column: 1 / -1; display: flex; align-items: center; gap: 9px; min-height: 40px; margin: 0; font-size: 13px; color: var(--muted); }
  .todo-unlink { color: var(--muted); opacity: .75; transition: opacity var(--dur-hover) var(--ease-quint); }
  .todo-link:hover > .todo-unlink, .todo-link:focus-within > .todo-unlink { opacity: 1; }
  @media (hover: none) { .todo-unlink { opacity: 1; } }

  /* History: folded to one line that says the latest. */
  .todo-hist[hidden] { display: none; }
  .todo-hist > summary { display: flex; align-items: center; gap: 9px; min-height: 40px; margin: 0 -8px; padding: 0 8px; border-radius: var(--r-control); list-style: none; cursor: pointer; color: var(--muted); font-size: 12px; font-weight: 500; white-space: nowrap; }
  .todo-evidence summary::-webkit-details-marker, .todo-hist > summary::-webkit-details-marker { display: none; }
  .todo-hist > summary:hover { background: var(--nav-hover); color: var(--ink-soft); }
  :is(.todo-evidence, .todo-hist) > summary > svg { flex: none; width: 15px; height: 15px; transition: transform var(--dur-move) var(--ease-quint); }
  :is(.todo-evidence, .todo-hist)[open] > summary > svg { transform: rotate(90deg); }
  .todo-hist > summary > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 400; }
  .todo-history { display: grid; gap: 2px; margin: 4px 0 0; padding: 0 0 0 24px; list-style: none; }
  .todo-history li { display: grid; grid-template-columns: 132px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 30px; color: var(--ink-soft); font-size: 12px; }
  .todo-history time { color: var(--faint); font-variant-numeric: tabular-nums; }
  .todo-history li.is-reverted span { color: var(--muted); text-decoration: line-through; text-decoration-color: var(--faint); }

  .todo-dates { margin: -6px 0 22px; padding: 6px 0; border-block: 1px solid var(--line); }
  .todo-dates > .mw-btn { display: flex; margin-left: auto; }
  .todo-prop { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: 36px; padding: 0 6px 0 8px; border: 0; border-radius: var(--r-control); background: transparent; color: var(--ink-soft); font: inherit; font-size: 13px; text-align: left; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
  button.todo-prop:hover, .todo-prop[aria-expanded="true"] { background: var(--nav-hover); }
  button.todo-prop:active { background: var(--nav-press); }
  .todo-prop:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .todo-prop > svg:first-child { color: var(--muted); }
  .todo-prop > svg:last-child { width: 12px; height: 12px; color: var(--faint); }
  .todo-prop-name { flex: none; }
  .todo-prop-value { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; }
  .todo-prop-value.is-unset { color: var(--faint); font-weight: 400; }
  .todo-prop-value.is-late { color: var(--red); }
  .todo-seen { margin-top: 10px; font-size: 12px; color: var(--muted); }
  .todo-seen:empty { display: none; }

  /* Popovers grow from the control that opened them. */
  .todo-pop { position: absolute; z-index: 20; box-sizing: border-box; max-height: calc(100% - 16px); overflow: auto; transform-origin: var(--todo-pop-origin, 100%) 0; animation: craft-drop var(--dur-move) var(--ease-quint) both; }
  .todo-pop[hidden], .todo-pop [hidden], .todo-pop-scrim { display: none; }
  .todo-pop[data-up] { transform-origin: var(--todo-pop-origin, 100%) 100%; }
  .todo-pop.mw-menu { min-width: 232px; }
  .todo-menu-ring { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; }
  .mw-menu__item--described > .todo-menu-ring { grid-area: 1 / 1; align-self: center; }
  .todo-menu-tick { display: none; grid-area: 1 / 3; margin-left: auto; }
  .todo-menu-tick > svg { width: 14px; height: 14px; color: var(--ink); }
  [aria-checked="true"] > .todo-menu-tick { display: inline-grid; }
  .todo-date { width: 292px; padding: 8px; }
  .todo-pop .mw-menu__item > small:not(.mw-menu__desc) { flex: none; margin-left: auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .todo-date hr { margin: 6px 4px; border: 0; border-top: 1px solid var(--line); }
  .todo-date .mw-calendar { width: auto; padding: 2px 4px 4px; }
  .todo-date .mw-calendar__header .mw-btn { width: 24px; min-width: 24px; min-height: 24px; padding: 0; }
  .todo-time { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 4px 8px; padding: 0 8px 4px; font-size: 13px; }
  .todo-time > hr { grid-column: 1 / -1; width: 100%; margin-inline: -4px; }
  .todo-time > label { color: var(--ink-soft); }
  .todo-time-row { display: flex; align-items: center; gap: 4px; }
  .todo-time-row > .mw-input { box-sizing: border-box; width: 64px; min-height: 28px; margin-right: 4px; padding: 0 8px; text-align: center; font-variant-numeric: tabular-nums; }
  .todo-time-row > .mw-toggle { min-height: 26px; padding: 0 8px; font-size: 12px; font-variant-numeric: tabular-nums; }
  .todo-time > small, .todo-pop-hint { grid-column: 1 / -1; color: var(--muted); font-size: 12px; }
  .todo-pop-hint { margin: 0; padding: 8px 8px 6px; border-top: 1px solid var(--line); text-wrap: pretty; }
  .todo-pop-foot { display: flex; justify-content: space-between; padding: 4px 4px 0; }
  .todo-pop-foot > :last-child { margin-left: auto; }
  .todo-link-pop { display: grid; gap: 8px; width: 320px; padding: 8px; }
  .todo-link-pop > .mw-toggle-group { display: flex; }
  .todo-link-pop > .mw-toggle-group > .mw-toggle { flex: 1; padding: 0 6px; white-space: nowrap; }
  .todo-link-list { display: grid; grid-template-columns: minmax(0, 1fr); max-height: 204px; overflow: hidden auto; }
  /* A long name is cut, with the status still in view at the end of the row. */
  .todo-link-list > .mw-menu__item > [data-slot="menu-item-label"] { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .todo-link-list > .todo-none { padding: 8px 12px; }
  .todo-toast { position: absolute; left: 0; right: 0; bottom: 16px; z-index: 22; display: flex; justify-content: center; pointer-events: none; }
  .todo-toast[hidden], .todo-toast [hidden], .todo-toast > .is-error:has([data-todo-toast-text]:not(.is-visible)) { display: none; }
  .todo-toast > .mw-toast { pointer-events: auto; max-width: calc(100% - 32px); }

  @container todo-detail (max-width: 680px) {
    .todo-detail .todo-column { margin-inline: 16px; }
    .todo-bar { padding: 10px 0 8px; gap: 3px; }
    .todo-editor { padding-top: 13px; }
    .todo-acts { gap: 4px; }
    .todo-wait { grid-template-columns: minmax(0, 1fr); }
  }
  @container todo-detail (max-width: 560px) {
    .todo-nav .todo-back span, .todo-pager::before, .todo-acts > .todo-delegate, .todo-acts > [data-todo-archive-here]:not([data-restore]), .todo-save[data-mw-state="saved"] { display: none; }
    .todo-more-menu [data-todo-delegate]:not([hidden]) { display: flex; }
    .todo-pager { gap: 2px; }
    .todo-pager > span { min-width: 36px; text-align: center; }
    .todo-nav .todo-back { width: var(--control-h); margin-inline-start: -6px; padding: 0; }
    .todo-more { margin-inline-end: -6px; }
    .todo-detail .todo-editor textarea.todo-name { font-size: 22px; }
    .todo-line { font-size: 12px; margin: 6px 0 17px; gap: 0 12px; }
    .todo-line .todo-state, .todo-line .todo-prop { margin: 0; padding: 0; gap: 4px; min-height: var(--compact-h); font-size: inherit; }
    .todo-line .todo-prop > svg { width: 14px; height: 14px; }
    .todo-more-menu { min-width: 0; }
    .todo-pop { position: absolute; left: 8px !important; right: 8px; top: auto !important; bottom: 8px; z-index: 41; width: auto !important; min-width: 0; animation-name: mw-toast-in; }
    .todo-pop-scrim:not([hidden]) { display: block; position: absolute; inset: 0; z-index: 19; background: var(--scrim); animation: craft-fade-in var(--dur-move) var(--ease-quint) both; }
    .todo-wait-copy { flex-basis: 100%; }
    .todo-wait-days > .mw-btn { min-height: var(--compact-h); }
    .todo-history li { grid-template-columns: minmax(0, 1fr) auto; }
    .todo-history time { grid-column: 1 / -1; }
  }
  @container todo-detail (max-width: 368px) {
    .todo-section { grid-template-columns: 15px minmax(0, 1fr) fit-content(38%) auto; }
    .todo-link, .todo-source-head { padding-block: 6px; }
    .todo-ref-name { grid-column: 2 / -2; }
    .todo-section .todo-tag { grid-column: 2; grid-row: 2; }
    .todo-ref-value { grid-column: 3; grid-row: 2; }
    .todo-source-head > svg:last-child, .todo-link > .todo-unlink { grid-row: 1 / 3; }
    .todo-detail .todo-column { margin-inline: 12px; }
    .todo-acts > .mw-btn > svg { display: none; }
  }
  /* The fields of an organizing candidate being corrected (review). */
  .todo-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; margin: 0; padding: 0; border: 0; font-size: 12px; color: var(--muted); }

  @container plugin-stage (max-width: 600px) {
    .todo-row-info { gap: 2px 8px; }
    .todo-meta { gap: 2px 7px; }
    .todo-person-facts > span { white-space: normal; overflow-wrap: anywhere; }
    .todo-batch .mw-btn { font-size: 13px; padding-inline: 7px; }
  }
  /* Keep targets independent even when the visible toolbar actions are compact. */
  @media (pointer: coarse) {
    .todo-line :is(.todo-state, .todo-prop), .todo-section .mw-btn, .todo-evidence summary, .todo-hist > summary, .todo-wait-days > .mw-btn { min-width: 44px; min-height: 44px; }
    .todo-wait > .mw-input, .todo-pop .mw-menu__item, .todo-more-menu .mw-menu__item { min-height: 44px; }
    .todo-link > .todo-unlink { width: 44px; margin-inline: 0; }
    .todo-source-head > svg:last-child { margin-inline: 14px; }
    .todo-row { grid-template-columns: 44px minmax(0, 1fr); }
    .todo-pick { position: relative; }
    .todo-pick::before { content: ""; position: absolute; inset: -15px; }
    .todo-chip, .todo-nudge-item { height: auto; min-height: 44px; }
    .todo-repeat { min-height: 44px; }
    .todo-chip-remove { width: 44px; height: 44px; flex: none; }
    .todo-done { width: 44px; height: 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .todo-pick, .todo-name, .todo-notes, .todo-state, .todo-prop, .todo-unlink, :is(.todo-evidence, .todo-hist) > summary > svg { transition: none; }
    .todo-pop, .todo-more-menu, .todo-pop-scrim, .todo-more[open]::before, .todo-side { animation: none; }
  }
`;

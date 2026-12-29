/** Shelf reading surface. `--da-*` alias the shared Soft Workbench tokens: graphite for the primary action, copper for focus, links and on-state details. */
export const SHELF_STYLES = `
  [data-shelf-material-dialog] { width: min(720px, calc(100vw - 32px)); }
  .shelf-material-body { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 45vh; overflow: auto; color: var(--ink); }
  [data-shelf-material-status] { white-space: pre-wrap; overflow-wrap: anywhere; }
  [data-shelf] {
    --da-side: var(--content-side);
    --da-panel: var(--content-paper);
    --da-hover: var(--content-hover);
    --da-press: var(--content-press);
    --da-text: var(--content-ink);
    --da-muted: var(--content-muted);
    --da-faint: var(--content-muted);
    --da-line: var(--content-line);
    --da-accent: var(--accent);
    --da-accent-press: var(--accent-strong);
    --da-action: var(--content-accent);
    --da-action-press: var(--content-accent-press);
    --da-on-accent: var(--content-on-accent);
    --da-select: var(--content-select);
    --slate: var(--mark-slate);
    --blue: var(--mark-blue);
    --ochre: var(--mark-ochre);
    --plum: var(--mark-plum);
    --clay: var(--mark-clay);
    --da-font: var(--font);
    --da-ease: var(--ease-quint);
    --da-spring: var(--ease-quint);
    --da-t: var(--dur-hover);
    --da-danger: var(--content-danger);
    --da-field: var(--content-field);
    color: var(--da-text);
    font-family: var(--da-font);
    -webkit-font-smoothing: antialiased;
  }
  [data-shelf] :is(button, input:not(:where(.mw-check))) {
    appearance: none;
    -webkit-appearance: none;
  }
  /* Keep one scroller and one live preview. Rows after the open row flow beneath that preview, even when a refresh replaces the rows. */
  [data-shelf-stage-shell] {
    position: fixed; inset: 0; display: flex; flex-direction: column; overflow: hidden; container: shelf / inline-size;
    background: var(--paper); font-family: var(--da-font);
  }
  [data-shelf-admissions] { flex: none; max-height: 35%; overflow: auto; }
  [data-shelf-admissions] > div, [data-shelf-read-error] { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 4px 12px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  [data-shelf-stage-shell][hidden], [data-shelf-stage-shell][data-shelf] [hidden] { display: none; }
  [data-shelf-stage-shell] > [data-shelf="directory"] {
    position: relative; flex: 1; display: flex; flex-direction: column;
    min-height: 0; overflow: hidden; padding: 6px 8px 0; background: var(--paper); color: var(--da-text);
  }
  [data-shelf-stage-shell] .plugin-stage-workspace {
    position: relative; flex: none; display: flex; flex-direction: column; min-width: 0; min-height: 0;
    height: auto; overflow: visible;
    background: var(--paper); order: 1; margin: 0 8px 6px; padding-bottom: 4px; border-bottom: 1px solid var(--da-line);
  }
  [data-shelf-stage-shell] .plugin-stage-workspace > .shelf-stage { min-height: 0; border: 0; border-radius: 0; }
  [data-shelf] .shelf-side-scroll {
    flex: 1; min-height: 0; overflow: auto; scrollbar-width: thin; padding-block: 4px 10px;
    display: flex; flex-direction: column; overflow-anchor: none;
  }
  [data-shelf] :is([data-shelf-stage-group], .shelf-tree) { display: contents; }
  [data-shelf] .shelf-side-scroll > *, [data-shelf] .shelf-tree > * { flex: none; }
  [data-shelf-stage-shell][data-expanded=true] .shelf-row[aria-expanded=true] ~ .shelf-row, [data-shelf] .shelf-clip-more { order: 2; }
  [data-shelf] .shelf-side-head,
  [data-shelf] .shelf-stage-chrome {
    position: relative; display: flex; align-items: center; gap: 8px;
    flex: none; height: 30px; min-height: 30px; margin: 0 0 2px;
  }
  [data-shelf] .shelf-stage-chrome .shelf-search {
    margin: 0; height: 30px; min-height: 30px; box-sizing: border-box; flex: 1; min-width: 0;
  }
  [data-shelf] .shelf-stage-chrome .shelf-search input {
    height: 100%; min-height: 0; padding: 0; line-height: 1;
  }
  [data-shelf] .shelf-tabs {
    display: flex; align-items: stretch; gap: 0 16px; flex: none; flex-wrap: wrap;
    box-shadow: inset 0 -1px var(--da-line); margin-inline: -8px; padding-inline: 16px;
  }
  [data-shelf] .shelf-tabs button {
    background: transparent; border: none; color: var(--da-muted); font: inherit; font-size: 13px;
    min-height: 38px; cursor: pointer; padding: 0; white-space: nowrap; position: relative;
  }
  [data-shelf] .shelf-tabs button:is(:hover, [aria-pressed=true]) { color: var(--da-text); }
  [data-shelf] [data-shelf-tab][aria-pressed=true] { font-weight: var(--weight-title, 600); }
  [data-shelf] [data-shelf-tab][aria-pressed=true]::after {
    content: ""; position: absolute; bottom: 0; inset-inline: 0; height: 2px; border-radius: 2px; background: currentColor;
  }
  [data-shelf] .shelf-tabs [data-shelf-multi] { margin-left: auto; font-size: 12px; }
  [data-shelf] .shelf-side-op {
    position: relative; display: grid; place-items: center; width: 30px; height: 30px; flex: none;
    box-sizing: border-box; margin: 0;
    border: 0; border-radius: 8px; background: transparent;
    color: var(--da-muted); cursor: pointer; transition: background var(--da-t) var(--ease-quint);
  }
  [data-shelf] .shelf-side-op:hover { background: var(--da-hover); color: var(--da-text); }
  [data-shelf] .shelf-side-op:active { background: var(--da-press); }
  [data-shelf] .shelf-side-op svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2; }
  [data-shelf] .shelf-side-menu {
    position: absolute; top: 34px; right: 0; z-index: 30; min-width: 150px; padding: 4px;
    border: 0; border-radius: 10px; background: var(--da-panel);
    box-shadow: var(--lift-3);
  }
  [data-shelf] .shelf-side-menu[hidden] { display: none; }
  [data-shelf] .shelf-side-foot {
    display: flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end;
    flex: none; margin-top: auto; padding: 8px 0; border-top: 1px solid var(--da-line);
    font-size: 12px; color: var(--da-muted);
  }
  [data-shelf] [data-shelf-foot-left] { margin-right: auto; }
  [data-shelf] .shelf-side-foot .shelf-primary { padding-inline: 8px; }
  [data-shelf] .shelf-next { margin: 0 0 16px; }
  [data-shelf] .shelf-search {
    display: flex; align-items: center; gap: 8px; height: 30px; min-height: 30px;
    margin: 0; padding: 0 8px; border-radius: 8px; box-sizing: border-box;
    background: var(--da-hover); border: 0;
  }
  @container shelf (min-width: 761px) {
    [data-shelf-stage-shell][data-expanded="false"] > .plugin-stage-list > .shelf-stage-chrome > .shelf-search { min-width: min(360px, 40cqi); }
  }
  [data-shelf] .shelf-search svg { width: 14px; height: 14px; stroke: var(--da-faint); fill: none; stroke-width: 2; }
  [data-shelf] .shelf-search input {
    flex: 1; min-width: 0; border: 0; background: transparent;
    color: var(--da-text); font-size: 12px; box-shadow: none;
  }
  [data-shelf] .shelf-search input::placeholder { color: var(--da-faint); }
  [data-shelf="settings"] .settings-heading h1 { margin: 0; }
  [data-shelf="settings"] .shelf-hotkey-lead { margin: 0 0 12px; font-size: 11px; color: var(--da-faint); }
  [data-shelf="settings"] .shelf-hotkey-row {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    min-width: 0; margin: 0; padding: 12px 0;
    background: transparent; border-radius: 0;
    border-bottom: 1px solid var(--da-line);
  }
  [data-shelf="settings"] .shelf-hotkey-row:last-child { border-bottom: 0; }
  [data-shelf="settings"] .shelf-hotkey-row .setting-copy { min-width: 0; flex: 1; }
  [data-shelf="settings"] .shelf-hotkey-row .setting-copy strong { display: block; font-size: 13px; font-weight: 500; }
  [data-shelf="settings"] .shelf-hotkey-row .setting-copy span { display: block; margin-top: 4px; font-size: 12px; color: var(--da-faint); }
  [data-shelf="settings"] .shelf-hotkey-row .setting-copy span[data-occupied] { color: var(--da-muted); }
  [data-shelf="settings"] .shelf-hotkey-keys { display: flex; align-items: center; gap: 8px; flex: none; }
  [data-shelf="settings"] .shelf-hotkey-record {
    min-width: 72px; justify-content: center;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 600;
  }
  [data-shelf="settings"] .shelf-hotkey-row.is-recording .shelf-hotkey-record { color: var(--da-accent); }

  [data-shelf] .shelf-tree { margin: 0; padding: 0; list-style: none; }
  [data-shelf] .shelf-row {
    display: flex; align-items: center; gap: 10px; min-height: 55px; box-sizing: border-box;
    padding: 7px 8px; border-radius: 8px; cursor: pointer; position: relative;
    transition: background var(--da-t) var(--da-ease); color: var(--ink);
    /* Pressed anywhere, a row is picked up: its name is no text to select. */
    user-select: none; -webkit-user-select: none;
  }
  [data-shelf] .shelf-row:hover { background: var(--da-hover); }
  [data-shelf] .shelf-row.is-child { padding-left: 24px; }
  [data-shelf] .shelf-row:not([aria-expanded=true]):is(:hover, :focus-within):not(.is-child) { padding-right: 86px; }
  [data-shelf] .shelf-row.is-on {
    background: var(--da-select);
    color: var(--ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--da-accent) 38%, transparent);
  }
  [data-shelf] .shelf-row .shelf-glyph {
    width: 28px; height: 33px; flex: none; display: grid; place-items: center; border-radius: 5px;
    background: color-mix(in srgb, currentColor 9%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 28%, transparent);
  }
  [data-shelf] .shelf-glyph:has([href="#icon-presentation"]) { color: var(--mark-clay); }
  [data-shelf] .shelf-glyph:has([href="#icon-grid"]) { color: var(--mark-blue); }
  [data-shelf] .shelf-row .shelf-glyph svg { width: 17px; height: 17px; stroke: currentColor; fill: none; stroke-width: 1.7; }
  [data-shelf] .shelf-file { min-width: 0; flex: 1; }
  [data-shelf] .shelf-meta {
    display: block; font-size: 11.5px; margin-top: 2px; line-height: 17px; color: var(--da-muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums;
  }
  [data-shelf-stage-shell][data-expanded=true] .shelf-row[aria-expanded=true] {
    background: transparent; box-shadow: none; padding-right: 38px;
  }
  [data-shelf-stage-shell][data-expanded=true] .shelf-row[aria-expanded=true] .shelf-name {
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: normal;
    overflow-wrap: anywhere; text-wrap: balance; font-weight: var(--weight-title, 600);
  }
  [data-shelf] .shelf-row[aria-expanded=true] .shelf-name__stem { white-space: normal; }
  [data-shelf] .is-picking .shelf-row:not(.is-child) { padding-right: 8px; }
  [data-shelf] .is-picking .shelf-row .shelf-ops { visibility: hidden; }
  [data-shelf] .is-picking .shelf-row:not(.is-child)::after {
    content: ""; width: 16px; height: 16px; flex: none; border-radius: 50%; box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  [data-shelf] .is-picking .shelf-row.is-on::after { background: var(--da-action); box-shadow: inset 0 0 0 3px var(--da-panel), 0 0 0 1px var(--da-action); }
  [data-shelf] .shelf-row .shelf-name {
    min-width: 0; flex: 0 1 auto; overflow: hidden; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 20px; color: var(--ink); white-space: nowrap;
  }
  [data-shelf] .shelf-row .shelf-name:not(:has(.shelf-name__stem)) {
    display: block; text-overflow: ellipsis;
  }
  [data-shelf] .shelf-row .shelf-name:has(.shelf-name__stem) { display: flex; }
  [data-shelf] .shelf-row .shelf-name__stem {
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  [data-shelf] .shelf-row .shelf-name__ext { flex: none; }
  [data-shelf] .shelf-row.is-on .shelf-name { color: var(--ink); }
  /* DropAgent stamps a result H:mm and marks a failure; the row actions replace both on hover. */
  [data-shelf] .shelf-row .shelf-when {
    flex: none; max-width: 8rem; overflow: hidden; opacity: 1;
    font-size: 11px; color: var(--da-faint); font-variant-numeric: tabular-nums;
    transition: opacity var(--da-t) var(--da-ease);
  }
  /* Why the result last opened did without this material, or read only part of it. */
  [data-shelf] .shelf-row .shelf-use-note {
    display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--da-muted);
  }
  [data-shelf] .shelf-row .shelf-status {
    flex: none; margin-left: auto; display: grid; place-items: center; width: 16px; height: 16px; color: var(--mark-clay);
    max-width: 16px; overflow: hidden; opacity: 1;
    transition: opacity var(--da-t) var(--da-ease);
  }
  [data-shelf] .shelf-row:is(:hover, :focus-within, .is-on):not(.is-child) :is(.shelf-when, .shelf-status, .shelf-now),
  [data-shelf] .is-picking .shelf-when { display: none; }
  [data-shelf] .shelf-row .shelf-ops {
    position: absolute; right: 2px; top: 0; bottom: 0;
    display: flex; align-items: center; gap: 0;
    opacity: 0; pointer-events: none; background: var(--da-hover);
    transition: opacity var(--da-t) var(--da-ease);
  }
  [data-shelf] .shelf-row.is-on .shelf-ops { background: var(--da-select); }
  [data-shelf] .shelf-row:is(:hover:not([aria-expanded=true]), :focus-within):not(.is-child) .shelf-ops { opacity: 1; pointer-events: auto; }
  [data-shelf] .shelf-row .shelf-op {
    box-sizing: border-box;
    width: 27px; height: 30px; border: 0; border-radius: 5px; background: transparent;
    color: var(--da-muted); display: grid; place-items: center; cursor: pointer;
  }
  [data-shelf] .shelf-row .shelf-op:hover { color: var(--da-text); background: var(--da-hover); }
  [data-shelf] .shelf-row .shelf-op:active { background: var(--da-press); }
  [data-shelf] .shelf-row .shelf-op.is-danger { color: var(--da-danger); }
  [data-shelf] .shelf-row .shelf-op.is-danger:hover { color: var(--da-danger); background: var(--da-hover); }
  [data-shelf] .shelf-row .shelf-op[aria-disabled="true"] { opacity: 0.45; pointer-events: none; }
  [data-shelf] .shelf-row .shelf-ops svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; }
  [data-shelf] .shelf-empty-line { padding: 8px 8px 8px 24px; font-size: 11px; color: var(--da-faint); }
  [data-shelf] .shelf-ways { margin: 4px 8px 8px 24px; font-size: 11px; color: var(--da-muted); }
  [data-shelf] .shelf-ways > div { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; }
  [data-shelf] .shelf-ways dd { margin: 0; color: var(--da-faint); }
  [data-shelf] .shelf-use { margin: 0 0 16px; padding: 8px 12px; border-radius: 8px; background: var(--da-side); font-size: 12px; line-height: 1.6; color: var(--da-muted); }
  [data-shelf] .shelf-use :is(p, ul) { margin: 0; padding: 0; list-style: none; }
  [data-shelf] .shelf-use details > ul { max-height: 240px; overflow: auto; }
  [data-shelf] .shelf-use summary { cursor: pointer; }
  [data-shelf] .shelf-use b { font-weight: 500; color: var(--da-text); }
  [data-shelf] .shelf-now {
    flex: none; max-width: 8rem; overflow: hidden; opacity: 1;
    font-size: 11px; letter-spacing: .02em; color: var(--da-accent); padding: 1px 8px;
    border: 1px solid var(--da-line); border-radius: 999px;
    transition: opacity var(--da-t) var(--da-ease);
  }
  @media (prefers-reduced-motion: reduce) {
    [data-shelf] .shelf-row,
    [data-shelf] .shelf-row .shelf-ops,
    [data-shelf] .shelf-row :is(.shelf-when, .shelf-status, .shelf-now) { transition: none; }
  }
  [data-shelf] .shelf-clip-hint {
    margin: 0 12px 8px; font-size: 11px; line-height: 1.45; color: var(--da-muted);
  }
  [data-shelf] .shelf-clip-hint[hidden] { display: none; }
  [data-shelf] .shelf-clip-more {
    display: flex; align-items: center; height: 28px; margin: 0 12px 8px; padding: 0 8px;
    border: 0; border-radius: 8px; background: transparent; color: var(--da-accent); font-size: 11px; cursor: pointer;
  }
  [data-shelf] .shelf-clip-more[hidden] { display: none; }
  [data-shelf] .shelf-clip-more:hover { background: var(--da-hover); }
  [data-shelf] .shelf-clip-more:active { background: var(--da-press); }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-clip-foot { display: none; }
  [data-shelf] .shelf-clip-foot { margin: 0; padding: 8px 12px; font-size: 11px; color: var(--da-faint); }
  [data-shelf] .tone-slate { color: var(--mark-slate); }
  [data-shelf] .tone-blue { color: var(--mark-blue); }
  [data-shelf] .tone-ochre { color: var(--mark-ochre); }
  [data-shelf] .tone-plum { color: var(--mark-plum); }
  [data-shelf] .tone-clay { color: var(--mark-clay); }

  [data-shelf="workbench"] .shelf-stage {
    position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column;
    background: var(--paper); overflow: hidden;
  }
  [data-shelf] .shelf-tools {
    flex: none; display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap;
    min-width: 0; padding: 4px 0 0; gap: 2px;
  }
  [data-shelf] .shelf-pager { display: flex; gap: 1px; align-items: center; margin-right: auto; }
  [data-shelf] [data-shelf-page] { white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-pager button:disabled { opacity: .35; cursor: default; }
  [data-shelf] .shelf-stage:not(.is-result) [data-shelf-compare] { display: none; }
  [data-shelf] .plugin-stage-workspace > .shelf-chrome {
    display: flex; flex: none; align-items: center; gap: 8px;
    min-height: 38px; padding: 4px 12px 4px 8px;
    border-bottom: 1px solid var(--da-line);
    font-size: 12px; color: var(--da-text); background: var(--da-panel);
  }
  [data-shelf] .plugin-stage-workspace > .shelf-chrome[hidden] { display: none; }
  [data-shelf] .shelf-chrome-title {
    min-width: 0; flex: 1; overflow: hidden; overflow-wrap: anywhere; white-space: normal;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    font-size: 13px; font-weight: var(--weight-title, 600); line-height: 1.45;
  }
  @container shelf (max-width: 440px) { [data-shelf] .shelf-chrome > [data-shelf-chrome-tag] { display: none; } }
  [data-shelf] .shelf-chrome-tag {
    margin-left: auto; flex: none; font-size: 11px; color: var(--da-muted);
  }
  [data-shelf] [data-shelf-collapse] {
    display: grid; place-items: center; width: 30px; height: 30px; flex: none; cursor: pointer;
    background: transparent; color: var(--da-muted); padding: 0; border: 0; border-radius: 7px;
  }
  [data-shelf] [data-shelf-collapse]:hover { color: var(--da-text); background: var(--da-hover); }
  [data-shelf] [data-shelf-collapse] svg { transform: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; }
  [data-shelf] .is-detail > :is(.shelf-tabs, .shelf-side-head, .shelf-side-foot), [data-shelf] .is-detail [data-shelf-stage-group] { visibility: hidden; }
  [data-shelf] .is-detail .shelf-side-scroll { overflow: hidden; }
  [data-shelf] .is-detail .plugin-stage-workspace { position: absolute; inset: 0; margin: 0; z-index: 2; }
  [data-shelf] .is-detail .shelf-stage { flex: 1; }
  [data-shelf] .is-detail .shelf-tools { padding: 6px 8px; }
  [data-shelf] .is-detail .shelf-enlarge, [data-shelf] .shelf-stage:is(.is-run, .is-fail, .is-confirm) .shelf-tools { display: none; }
  [data-shelf] .shelf-stage:is(.is-run, .is-fail, .is-confirm) .shelf-preview { flex: 1 2 0; }
  [data-shelf] .is-detail [data-shelf-collapse] svg { transform: rotate(-90deg); }
  [data-shelf] .is-detail [data-shelf-edit][aria-pressed=true] { margin-right: auto; }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-chrome {
    position: absolute; right: -6px; bottom: 100%; height: 55px; padding: 0; border: none; background: transparent;
  }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-chrome :is(.shelf-chrome-title, .shelf-chrome-tag) { display: none; }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-preview {
    flex: none; overflow: auto; max-height: min(36vh, 330px); background: var(--da-hover); border-radius: 8px;
    scrollbar-width: thin; overflow-wrap: anywhere;
  }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-preview-inner { padding: 12px 14px; }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-preview-inner:has(.shelf-zoom, .shelf-pdf-frame, .shelf-slide) { padding: 0; }
  [data-shelf] .plugin-stage-list:not(.is-detail) :is(.shelf-zoom, .shelf-pdf-frame) { height: min(36vh, 330px); min-height: 0; }
  [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-preview-inner > .shelf-kicker:not(.tone-clay) { display: none; }
  [data-shelf] .shelf-preview-inner > :last-child, [data-shelf] .shelf-reading > :last-child { margin-bottom: 0; }
  [data-shelf] .shelf-reading:has(.shelf-slide) { cursor: zoom-in; }
  [data-shelf] .is-detail .shelf-reading:has(.shelf-slide) { cursor: auto; }
  [data-shelf] .shelf-slide {
    display: flex; flex-direction: column; justify-content: center; gap: 8px;
    min-height: min(35vh, 51cqi, 320px); box-sizing: border-box; padding: 14px 7%;
    background: color-mix(in srgb, var(--mark-ochre) 7%, var(--paper)); color: var(--da-text);
    white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.6; border-radius: 8px;
  }
  [data-shelf] .shelf-slide strong { font-size: clamp(15px, 5.5cqi, 24px); line-height: 1.4; font-weight: var(--weight-title, 600); }
  [data-shelf] .shelf-slide strong::before { content: ""; display: block; margin-bottom: 9px; width: 24px; height: 3px; background: var(--mark-clay); }
  [data-shelf] .shelf-cover { display: block; width: 100%; max-height: 35vh; object-fit: contain; border-radius: 8px; }
  [data-shelf] .shelf-cover + .shelf-slide { min-height: 0; background: transparent; }
  [data-shelf] .shelf-cover + .shelf-slide strong::before { display: none; }
  [data-shelf] .shelf-stage .shelf-enlarge {
    position: absolute; right: 5px; top: 5px; width: 28px; height: 28px; padding: 0; justify-content: center; color: var(--da-muted);
    background: var(--paper); box-shadow: var(--lift-1); opacity: 0;
  }
  [data-shelf] .shelf-stage:is(:hover, :focus-within) .shelf-enlarge { opacity: 1; }
  [data-shelf] .shelf-editor-wrap {
    height: 100%; min-height: 0; display: flex; flex-direction: column;
    padding: 12px 16px 8px;
  }
  [data-shelf] .shelf-edit-hint { margin: 0 0 8px; font-size: 11px; color: var(--da-faint); }
  [data-shelf] .shelf-editor {
    flex: 1; min-height: 0; width: 100%; resize: none; border: 0;
    background: transparent; color: var(--da-text); padding: 8px 4px;
    font: 13px/1.7 var(--da-font);
  }
  [data-shelf] .shelf-editor.is-code {
    font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  [data-shelf] .shelf-paper {
    box-sizing: border-box;
    height: 32px; padding: 0 12px; border-radius: 8px;
    border: 1px solid var(--da-line);
    background: var(--da-panel);
    color: var(--da-text);
    font: inherit; font-size: 12px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 8px;
    transition: background var(--da-t) var(--ease-quint), border-color var(--da-t) var(--ease-quint);
  }
  [data-shelf] .shelf-paper svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2; }
  [data-shelf] .shelf-paper:hover { background: var(--da-hover); }
  [data-shelf] .shelf-paper:active { background: var(--da-press); }
  [data-shelf] .shelf-paper.is-on,
  [data-shelf] .shelf-paper[aria-pressed="true"] {
    background: var(--da-press);
    border-color: color-mix(in srgb, var(--da-accent) 45%, transparent);
    color: var(--da-accent);
    font-weight: 400;
  }
  [data-shelf] .shelf-paper.quiet { border-color: transparent; background: transparent; }
  [data-shelf] .shelf-paper.quiet:hover { background: var(--da-hover); border-color: transparent; }
  [data-shelf] .shelf-primary {
    box-sizing: border-box;
    height: var(--control-h, 32px); padding: 0 16px; border: 0; border-radius: var(--radius-control, 8px);
    background: var(--da-action); color: var(--da-on-accent); font: inherit; font-size: 12px; font-weight: var(--weight-control, 500);
    cursor: pointer; display: inline-flex; align-items: center;
    box-shadow: var(--shadow-soft);
    transition: background var(--da-t) var(--ease-quint);
  }
  [data-shelf] .shelf-primary:hover { background: var(--da-action-press); }
  [data-shelf] .shelf-primary:active { background: var(--da-action-press); }
  [data-shelf] .shelf-primary:disabled, [data-shelf] .shelf-paper:disabled { opacity: .45; cursor: default; transform: none; box-shadow: none; }
  [data-shelf] .shelf-preview { flex: 1; min-height: 0; overflow: auto; background: var(--da-panel); }
  [data-shelf] .shelf-preview-inner { padding: 32px 48px 48px; max-width: 76ch; }
  [data-shelf] .shelf-stage.is-compare .shelf-preview-inner { padding: 24px 24px 48px; max-width: none; }
  [data-shelf] .shelf-kicker { font-size: 11px; color: var(--da-muted); margin: 0 0 12px; overflow-wrap: anywhere; }
  [data-shelf] .shelf-title { margin: 0 0 16px; font-size: 24px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; line-height: 1.3; }
  [data-shelf] .shelf-doc p { margin: 0 0 16px; font-size: 13px; line-height: 1.8; color: var(--da-text); }
  [data-shelf] .shelf-doc .muted { color: var(--da-muted); }
  [data-shelf] .shelf-compare { height: 100%; display: grid; grid-template-columns: 1fr 1px 1fr; min-height: 0; }
  [data-shelf] .shelf-compare > div { min-width: 0; overflow: auto; }
  [data-shelf] .shelf-rule { background: var(--da-line); }
  [data-shelf] .shelf-compare-nav { display: flex; gap: 8px; flex-wrap: wrap; padding: 12px 12px 0; }
  [data-shelf] .shelf-source {
    height: 26px; padding: 0 8px; border: 1px solid var(--da-line); border-radius: 8px;
    background: var(--da-panel); color: var(--da-text); font-size: 11px; cursor: pointer;
  }
  [data-shelf] .shelf-source:hover { background: var(--da-hover); }
  [data-shelf] .shelf-source:active { background: var(--da-press); }
  [data-shelf] .shelf-source.is-on { background: var(--da-select); }
  @container shelf (max-width: 640px) {
    [data-shelf] .shelf-compare { grid-template-columns: 1fr; grid-template-rows: 44% 1px 1fr; }
  }
  [data-shelf] .shelf-drawer {
    display: none; min-height: 0; overflow: auto; overflow-wrap: anywhere;
    padding: 12px 16px 8px; border-top: 1px solid var(--da-line); background: var(--da-panel);
  }
  [data-shelf] .shelf-stage.is-confirm .shelf-drawer,
  [data-shelf] .shelf-stage.is-run .shelf-drawer,
  [data-shelf] .shelf-stage.is-fail .shelf-drawer { display: block; }
  [data-shelf] .shelf-confirm-head { display: flex; align-items: baseline; gap: 8px; margin: 0 0 4px; }
  [data-shelf] .shelf-confirm-title {
    margin: 0 0 4px; font-size: 15px; font-weight: var(--weight-title, 600); color: var(--da-text);
  }
  [data-shelf] .shelf-confirm-count { margin-left: auto; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-confirm-out {
    margin: 0 0 12px; font-size: 12px; color: var(--da-muted);
  }
  [data-shelf] .shelf-choice { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 0 0 12px; }
  [data-shelf] .shelf-choice[hidden] { display: none; }
  [data-shelf] .shelf-choice-label { font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-choice-hint { font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-seg {
    position: relative; display: inline-flex; gap: 4px; padding: 4px;
    border: 1px solid var(--da-line); border-radius: 9px; background: var(--da-panel);
  }
  [data-shelf] .shelf-seg-plate {
    position: absolute; top: 2px; bottom: 2px; left: 0; width: 0;
    border-radius: 7px; background: var(--da-select); pointer-events: none;
    transition: transform 250ms var(--da-spring);
  }
  [data-shelf] .shelf-seg-item {
    position: relative; height: 26px; padding: 0 12px; border: 0; border-radius: 7px;
    background: transparent; font: inherit;
    display: inline-flex; align-items: center; font-size: 12px; color: var(--da-text);
    cursor: pointer; transition: background var(--da-t) var(--ease-quint);
  }
  [data-shelf] .shelf-seg-item:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  [data-shelf] .shelf-seg-item:hover[aria-checked="false"] { background: var(--da-hover); }
  [data-shelf] .shelf-seg-item:active { background: var(--da-press); }
  [data-shelf] .shelf-facts {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px;
    margin: 0; padding: 16px; border-radius: 12px; background: var(--da-side); font-size: 12px;
  }
  [data-shelf] .shelf-fact { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  [data-shelf] .shelf-facts dt { flex: none; min-width: 34px; color: var(--da-muted); }
  [data-shelf] .shelf-facts dd { margin: 0; color: var(--da-text); }
  [data-shelf] .shelf-actor { margin: 12px 0 0; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-row.is-child { padding-left: 24px; }
  [data-shelf] .shelf-stage.is-run [data-shelf-back] { display: none; }
  [data-shelf] .shelf-drawer-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  [data-shelf] .shelf-run-line { font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-stage.is-run [data-shelf-run],
  [data-shelf] .shelf-stage.is-fail:not(.can-retry) [data-shelf-run] { display: none; }
  [data-shelf] .shelf-kept { display: none; margin: 8px 0 0; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-stage.is-fail .shelf-kept { display: block; }
  [data-shelf] .shelf-bar-wrap { flex: none; }
  [data-shelf] .shelf-bar-hint {
    margin: 0; padding: 8px 16px 0; font-size: 12px; line-height: 1.45; color: var(--da-muted);
    overflow-wrap: anywhere; max-height: 30vh; overflow: auto;
  }
  [data-shelf] .shelf-bar-hint[hidden] { display: none; }
  [data-shelf] .shelf-bar { display: flex; gap: 2px; min-width: 0; align-items: center; }
  [data-shelf] .shelf-bar-scroll { display: flex; align-items: center; gap: 4px; min-width: 0; }
  [data-shelf] .shelf-bar.is-arranging { flex-basis: 100%; }
  [data-shelf] .is-arranging .shelf-bar-scroll { flex: 1; overflow-x: auto; }
  [data-shelf] .shelf-tools .shelf-act { padding: 0 6px; gap: 5px; }
  [data-shelf] .shelf-bar:not(.is-arranging) .shelf-act-wrap { min-width: 0; max-width: 100%; }
  [data-shelf] .shelf-act-wrap .shelf-act, [data-shelf] .shelf-act-wrap .shelf-act span { max-width: 100%; min-width: 0; box-sizing: border-box; }
  [data-shelf] .shelf-act span { overflow: hidden; text-overflow: ellipsis; }
  [data-shelf] [data-shelf-extra] :is(.shelf-act-wrap, .shelf-act) { width: 100%; }
  [data-shelf] [data-shelf-extra] .shelf-act { padding: 6px 12px; height: auto; min-height: 32px; white-space: normal; text-align: left; overflow-wrap: anywhere; }
  [data-shelf] .shelf-act-wrap {
    display: inline-flex; align-items: center; flex: none;
  }
  [data-shelf] .shelf-act-grip {
    width: 8px; height: 32px; margin-right: 4px;
    background:
      radial-gradient(circle, var(--da-faint) 1.1px, transparent 1.2px) 1px 6px / 3px 6px repeat;
    opacity: 0.7;
  }
  [data-shelf] .shelf-act-hide {
    width: 22px; height: 22px; margin-left: -4px; border-radius: 5px;
    color: var(--da-muted); display: grid; place-items: center; cursor: pointer;
  }
  [data-shelf] .shelf-act-hide:hover { color: var(--da-text); background: var(--da-hover); }
  [data-shelf] .shelf-act-hide svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; }
  [data-shelf] .shelf-act {
    position: relative;
    box-sizing: border-box;
    flex: none; height: 30px; padding: 0 8px; border: 0; border-radius: 8px;
    background: transparent; color: var(--da-text); font-size: 12px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 8px; white-space: nowrap;
    transition: background var(--da-t) var(--ease-quint);
  }
  [data-shelf] .shelf-act svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 2; flex: none; }
  [data-shelf] .shelf-act:hover:not([aria-disabled="true"]) { background: var(--da-hover); }
  [data-shelf] .shelf-act:active:not([aria-disabled="true"]) { background: var(--da-press); }
  [data-shelf] .shelf-act[aria-disabled="true"] { color: var(--da-faint); cursor: default; opacity: 0.45; }
  [data-shelf] .shelf-act.is-on { background: var(--da-press); }
  [data-shelf] .shelf-act-wrap[data-dragging="1"] { opacity: .5; }
  [data-shelf] .shelf-more-menu:popover-open {
    position: fixed; inset: auto 6px 6px auto; margin: 0; padding: 4px; box-sizing: border-box; background: var(--paper);
    min-width: 0; width: min(212px, 100% - 12px); max-height: calc(100% - 14px); overflow: auto;
  }
  [data-shelf] .shelf-more-menu .shelf-more-item {
    height: auto; min-height: 32px; padding-block: 6px; text-align: left; white-space: normal; overflow-wrap: anywhere;
  }
  [data-shelf] .shelf-more-item {
    width: 100%; background: transparent; border: 0;
    display: flex; align-items: center; height: 30px; padding: 0 12px; border-radius: 6px;
    font-size: 12px; color: var(--da-text); cursor: pointer;
  }
  [data-shelf] [data-shelf-file-action=delete] { color: var(--da-danger); }
  [data-shelf] .shelf-more-item:hover { background: var(--da-hover); }
  [data-shelf] .shelf-more-item:active { background: var(--da-press); }
  [data-shelf] .shelf-drop {
    position: absolute; inset: 0; display: none; place-items: center;
    z-index: 4; pointer-events: none;
  }
  [data-shelf].is-drop > .shelf-drop,
  [data-shelf] .is-drop > .shelf-drop { display: grid; }
  [data-shelf] .shelf-drop-veil {
    position: absolute; inset: 0;
    background: color-mix(in srgb, var(--da-panel) 42%, transparent);
    border-radius: 9px;
  }
  [data-shelf] .shelf-drop-frame {
    position: absolute; inset: 10px;
    border: 1.5px dashed color-mix(in srgb, var(--da-text) 38%, transparent);
    border-radius: 9px;
  }
  [data-shelf="directory"] .shelf-drop-veil,
  [data-shelf="directory"] .shelf-drop-frame { border-radius: 8px; }
  [data-shelf] .shelf-drop-card {
    position: relative; z-index: 1;
    display: flex; flex-direction: column; align-items: center; gap: 8px;
    color: var(--da-text);
  }
  [data-shelf] .shelf-drop-card svg {
    width: 20px; height: 20px; stroke: currentColor; fill: none; stroke-width: 1.6;
    stroke-linecap: round; stroke-linejoin: round;
  }
  [data-shelf] .shelf-drop-card b { font-size: 13px; font-weight: var(--weight-control, 500); }
  [data-shelf] .shelf-drop-card p { margin: 0; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-pdf-frame { width: 100%; min-height: min(62vh, 640px); border: 0; background: var(--da-panel); }
  [data-shelf] .shelf-zoom { height: min(62vh, 640px); }
  [data-shelf] .shelf-row:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  [data-shelf] .shelf-settings-body { display: flex; flex-direction: column; gap: 0; min-width: 0; }
  /* POLISH-29: the first section sits as close under the heading as on every other settings page. */
  [data-shelf] .shelf-settings-body > .mw-settings-section:first-child { margin-top: 0; }
  /* POLISH-30: a block is one stretch of a section's card, parted from the next by a line (the platform's mw-settings-section__block). */
  [data-shelf] .shelf-settings-block h3 { margin: 0 0 8px; font-size: 12px; font-weight: var(--weight-title, 600); color: var(--da-muted); }
  [data-shelf] .shelf-settings-line { margin: 0 0 8px; font-size: 13px; color: var(--da-text); line-height: 1.55; }
  [data-shelf="settings"] .settings-hint { margin: 8px 0 12px; font-size: 12px; color: var(--da-muted); line-height: 1.55; }
  /* What the Mac asks for and why: a sentence of the card at a setting row's height, with nothing to press. */
  [data-shelf="settings"] .shelf-settings-fact { display: flex; align-items: center; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--da-line); box-sizing: border-box; color: var(--da-text); font-size: 13px; line-height: 1.5; }
  [data-shelf] .shelf-action-list {
    margin: 8px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px;
  }
  [data-shelf] .shelf-action-row {
    display: flex; flex-wrap: wrap; align-items: center; gap: 0 12px; min-height: 31px; padding: 0 8px;
    border-radius: 8px; font-size: 12px;
  }
  [data-shelf] .shelf-action-row:hover { background: var(--da-hover); }
  [data-shelf] .shelf-action-name { color: var(--da-text); overflow-wrap: anywhere; }
  [data-shelf] .shelf-action-tag { color: var(--ochre); }
  [data-shelf] .shelf-action-ops { margin-left: auto; display: flex; gap: 4px; white-space: nowrap; }
  [data-shelf] .shelf-action-row[draggable="true"] .shelf-act-grip { cursor: grab; }
  [data-shelf] .shelf-action-row[data-dragging="1"] { background: var(--da-press); opacity: .5; }
  [data-shelf] .shelf-action-row[data-dragging="1"] .shelf-act-grip { cursor: grabbing; }
  [data-shelf] .shelf-action-row.is-on { background: var(--da-press); }
  [data-shelf] [data-shelf-recipe-add] { margin-top: 8px; }
  [data-shelf] .shelf-recipe-editor { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--da-line); max-width: 640px; }
  [data-shelf] .shelf-recipe-form, [data-shelf] .shelf-recipe-try { display: flex; flex-direction: column; gap: 12px; }
  [data-shelf] .shelf-recipe-try { margin-top: 24px; }
  [data-shelf] .shelf-recipe-editor :is(h3, .settings-hint) { margin: 0; }
  [data-shelf] .shelf-recipe-head { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  [data-shelf] .shelf-recipe-head h3 { font-size: 15px; color: var(--da-text); overflow-wrap: anywhere; }
  [data-shelf] .shelf-recipe-head [data-shelf-recipe-close] { margin-left: auto; }
  [data-shelf] .shelf-recipe-form textarea { font-size: 13px; line-height: 1.7; resize: vertical; field-sizing: content; min-height: 120px; max-height: 480px; }
  [data-shelf] .shelf-recipe-fact { margin: 0; font-size: 12px; color: var(--da-text); }
  [data-shelf] .shelf-recipe-fact span { margin-right: 8px; color: var(--da-muted); }
  [data-shelf] .shelf-recipe-said { align-self: center; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-recipe-said.is-error { color: var(--da-danger); }
  [data-shelf] .shelf-try-materials { display: flex; flex-direction: column; gap: 8px; max-height: 200px; overflow: auto; }
  [data-shelf] .shelf-try-materials span { overflow-wrap: anywhere; }
  [data-shelf] .shelf-try-result { display: flex; flex-direction: column; gap: 8px; }
  [data-shelf] .shelf-try-result[hidden] { display: none; }
  [data-shelf] .shelf-try-result .shelf-plain { max-height: 420px; overflow: auto; padding: 12px; border-radius: 8px; background: var(--da-field); font-size: 13px; }
  [data-shelf] .shelf-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-field input, [data-shelf] .shelf-field textarea, [data-shelf] .shelf-field select {
    border: 1px solid var(--da-line); border-radius: 8px; background: var(--da-field);
    color: var(--da-text); font: inherit; font-size: 12px; padding: 8px 12px;
  }
  [data-shelf] .shelf-field input:focus, [data-shelf] .shelf-field textarea:focus, [data-shelf] .shelf-field select:focus {
    border-color: var(--da-text);
  }
  [data-shelf] .shelf-kinds { display: flex; flex-wrap: wrap; gap: 8px 16px; border: 0; margin: 0; padding: 0; }
  [data-shelf] .shelf-kinds legend { padding: 0 0 8px; font-size: 12px; color: var(--da-muted); }
  [data-shelf] .shelf-form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  [data-shelf] .shelf-guide-list { margin: 0; display: grid; gap: 12px; }
  [data-shelf] .shelf-guide-row { display: flex; gap: 12px; font-size: 12px; }
  [data-shelf] .shelf-guide-row dt { flex: none; width: 88px; color: var(--da-muted); }
  [data-shelf] .shelf-guide-row dd { margin: 0; color: var(--da-text); line-height: 1.7; }
  [data-shelf] .shelf-reading { max-width: 72ch; margin-inline: auto; color: var(--da-text); font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
  [data-shelf] .shelf-reading :is(h1,h2,h3,h4,h5,h6) { color: var(--da-text); line-height: 1.35; margin: 1.4em 0 .6em; font-weight: 600; }
  [data-shelf] .shelf-reading > :first-child { margin-top: 0; }
  [data-shelf] .shelf-reading h1 { font-size: 24px; }
  [data-shelf] .shelf-reading h2 { font-size: 20px; }
  [data-shelf] .shelf-reading h3 { font-size: 15px; }
  [data-shelf] .shelf-reading :is(ul,ol) { padding-left: 24px; margin: 0 0 16px; }
  [data-shelf] .shelf-reading li { margin: 4px 0; }
  [data-shelf] .shelf-reading a { color: var(--da-accent); text-decoration: underline; text-underline-offset: 3px; }
  [data-shelf] .shelf-reading blockquote { margin: 16px 0; padding: 8px 16px; border-left: 1px solid var(--da-line); color: var(--da-muted); }
  [data-shelf] .shelf-reading hr { border: 0; border-top: 1px solid var(--da-line); margin: 24px 0; }
  [data-shelf] .shelf-code, [data-shelf] .shelf-reading code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; tab-size: 4; }
  [data-shelf] .shelf-code { white-space: pre; overflow: auto; padding: 16px 16px; border-radius: 6px; background: var(--da-field); line-height: 1.65; }
  [data-shelf] .shelf-plain { white-space: pre-wrap; font: inherit; line-height: 1.8; overflow-wrap: anywhere; }
  [data-shelf] .shelf-table-scroll { overflow-x: auto; margin: 16px 0; }
  [data-shelf] .shelf-reading table { width: 100%; border-collapse: collapse; font-size: 12px; }
  [data-shelf] .shelf-reading :is(th,td) { padding: 8px 12px; border-bottom: 1px solid var(--da-line); text-align: left; }
  [data-shelf] .shelf-reading th { font-weight: 600; background: var(--da-field); }
  [data-shelf] .shelf-read-error { color: var(--da-danger); }
  [data-shelf] .shelf-act-wrap[data-dragging="1"] { opacity: .35; }
  [data-shelf] .shelf-act-wrap { position: relative; }
  @media (prefers-reduced-motion: reduce) {
    [data-shelf] * { animation: none; transition: none; }
  }

  @container shelf (max-width: 440px) {
    [data-shelf] .shelf-preview-inner { padding: 12px 16px 20px; }
    [data-shelf] .shelf-facts { grid-template-columns: minmax(0,1fr); overflow-wrap: anywhere; }
  }
  @media (pointer: coarse) {
    [data-shelf] :is(button, .shelf-row, .shelf-stage-chrome, .shelf-stage-chrome .shelf-search, summary, select),
    [data-shelf] .shelf-more-menu .shelf-more-item, [data-shelf] .shelf-tools .shelf-act,
    [data-shelf] .shelf-tabs button, [data-shelf] [data-shelf-collapse] { min-height: 44px; min-width: 44px; }
    [data-shelf] .shelf-tabs { gap: 0 4px; }
    [data-shelf] .shelf-stage .shelf-enlarge { opacity: 1; }
    [data-shelf] .shelf-side-menu { top: 100%; }
    [data-shelf] .shelf-row:not([aria-expanded=true]):is(:hover, :focus-within):not(.is-child) { padding-right: 8px; }
    [data-shelf] .shelf-row .shelf-ops { visibility: hidden; }
    [data-shelf] .shelf-stage-chrome .shelf-search input { font-size: 16px; }
  }
  @container shelf (width < 320px) {
    [data-shelf] .shelf-row .shelf-when { display: none; }
    [data-shelf] .shelf-tabs { gap: 0 12px; }
    [data-shelf] .shelf-slide { padding-block: 10px; }
  }
  @container shelf (width < 300px) {
    [data-shelf] .shelf-tools .shelf-bar:not(.is-arranging) .shelf-act span { display: none; }
  }
  @media (max-height: 330px) and (pointer: fine) {
    [data-shelf] .shelf-tabs button { min-height: 30px; }
    [data-shelf] .plugin-stage-list:not(.is-detail) .shelf-preview { max-height: 30vh; }
    [data-shelf] .shelf-slide { min-height: 30vh; }
  }
  @container shelf (width < 265px) {
    [data-shelf] .shelf-row:not([aria-expanded=true]):hover:not(.is-child, :focus-within) { padding-right: 4px; }
    [data-shelf] .shelf-row:hover:not(:focus-within) .shelf-ops { visibility: hidden; }
    [data-shelf] .shelf-tools, [data-shelf] .shelf-bar, [data-shelf] .shelf-pager { gap: 0; }
    [data-shelf] .shelf-tools .shelf-act { padding-inline: 4px; }
    [data-shelf] .shelf-stage-chrome, [data-shelf] .shelf-stage-chrome .shelf-search { gap: 4px; }
    [data-shelf] .shelf-side-menu { top: 100%; min-width: min(150px, 100%); max-width: 100%; max-height: calc(100vh - 56px); overflow-y: auto; }
    [data-shelf] .shelf-more-item { height: auto; min-height: 30px; overflow-wrap: anywhere; }
    [data-shelf] .shelf-side-foot { gap: 2px; }
    [data-shelf] .shelf-tabs { padding-inline: 8px; gap: 0 3px; justify-content: space-between; }
    [data-shelf] .shelf-tabs button { font-size: 12px; }
    [data-shelf] .shelf-tabs [data-shelf-multi] { margin: 0; }
    [data-shelf] .shelf-row { padding-inline: 4px; gap: 7px; }
    [data-shelf-stage-shell] .plugin-stage-workspace { margin-inline: 4px; }
  }
  @container shelf (width < 200px) {
    [data-shelf-stage-shell] > [data-shelf="directory"] { padding: 4px; }
    [data-shelf] .shelf-side-head { gap: 2px; }
    [data-shelf] .shelf-stage-chrome .shelf-search { padding-inline: 4px; }
    [data-shelf] .shelf-search svg { display: none; }
    [data-shelf] .shelf-tabs { margin-inline: -4px; padding-inline: 4px; gap: 0; }
    [data-shelf] .shelf-row .shelf-glyph { width: 22px; height: 26px; }
  }
  @media (pointer: coarse) {
    @container shelf (width < 265px) {
      [data-shelf] .shelf-tabs { gap: 0; }
      [data-shelf] .shelf-pager { justify-content: center; width: 100%; }
      [data-shelf] .shelf-tools { justify-content: center; }
    }
    @container shelf (width < 158px) {
      [data-shelf-stage-shell] > [data-shelf="directory"] { padding-inline: 0; }
      [data-shelf] .shelf-stage-chrome { gap: 1px; }
      [data-shelf] .shelf-stage-chrome .shelf-search { padding-inline: 0; }
      [data-shelf] .shelf-tabs { padding-inline: 0; margin: 0; }
    }
  }
  [data-shelf] .shelf-drop-line {
    display: flex; align-items: center; gap: 8px; margin: 4px 8px 8px 24px; padding: 14px 12px; border: 1px dashed var(--line-strong); border-radius: 8px;
    font-size: 12px; color: var(--muted); cursor: pointer;
  }
  [data-shelf] .shelf-drop-line svg { width: 16px; height: 16px; flex: none; stroke: currentColor; fill: none; stroke-width: 1.6; }
  [data-shelf] .shelf-drop-line:hover, [data-shelf] .shelf-drop-line:focus-visible { background: var(--nav-hover); color: var(--ink); }
`;

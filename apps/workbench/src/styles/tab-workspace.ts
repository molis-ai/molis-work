import { TAB_SASH_GUTTER, TAB_SASH_HIT } from "../tab-split-drop.js";
import { TAB_SHARE_MAX } from "../tab-split-drop.js";

// At 760 and under only the focused pane shows, so a tile's 「在旁边打开」 (PFG-23) would have nothing to open beside; it is left
// out, and the tile's hover buttons stop at the pin and add or remove instead of covering the middle of a 268px row.
// `[data-split-narrow]` repeats the narrow layout for a stage too small for every pane's minimum (VUX-24); while a divider moves,
// `.is-resizing` holds its cursor over the panes and selects nothing under it.
const TAB_WORKSPACE_HEAD = /* @__PURE__ */ (() => `
  body.immersive-workbench .tab-workspace { --tab-sash-gutter: ${TAB_SASH_GUTTER}px; --tab-sash-hit: ${TAB_SASH_HIT}px; }
  body.immersive-workbench .immersive-plugin-stage > .tab-workspace { position: absolute; inset: 0; min-width: 0; min-height: 0; display: flex; overflow: hidden; background: var(--canvas); }
  body.immersive-workbench .tab-workspace-panes { flex: 1; min-width: 0; min-height: 0; display: grid; position: relative; gap: 0; background: var(--canvas); }
  body.immersive-workbench .tab-workspace-pool { display: none; }
  body.immersive-workbench .tab-workspace-exclusive { display: none; container: plugin-stage / inline-size; }
  body.immersive-workbench .tab-workspace[data-exclusive] .tab-workspace-panes { visibility: hidden; }
  body.immersive-workbench .tab-workspace[data-exclusive] .tab-workspace-exclusive { display: block; position: absolute; inset: 0; }
  body.immersive-workbench .tab-workspace-exclusive > * { position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: auto; }
  body.immersive-workbench .tab-workspace-exclusive > .settings-stage { overflow: hidden; display: flex; flex-direction: column; background: var(--page); }
  body.immersive-workbench .settings-stage { min-width: 0; min-height: 0; background: var(--page); }
  body.immersive-workbench .settings-stage > .settings-content { flex: 1; min-height: 0; }
  body.immersive-workbench .settings-stage :is(.settings-document, .guidance-document, .project-settings-page) { width: 100%; max-width: 760px; margin-inline: 0; padding: 0; }
  body.immersive-workbench .tab-pane { min-width: 0; min-height: 0; display: flex; flex-direction: column; position: relative; background: var(--paper); }
  body.immersive-workbench .tab-strip { flex: 1; min-width: 0; display: flex; align-items: center; height: 32px; min-height: 32px; padding: 4px; gap: 8px; overflow-x: auto; overflow-y: hidden; background: transparent; border: 0; scroll-padding-inline: 12px; }
  body.immersive-workbench .tab-pane > .tab-strip { flex: none; padding: 4px 32px 4px 8px; background: var(--surface-soft); border-bottom: 1px solid var(--line); }
  body.immersive-workbench .tab-group { flex: none; display: flex; align-items: center; gap: 4px; min-width: 0; }
  body.immersive-workbench .tab-group:not([data-tab-group="home"]) { padding-left: 8px; border-left: 1px solid var(--line); }
  body.immersive-workbench .tab-group-label { appearance: none; display: inline-flex; align-items: center; gap: 4px; height: 28px; margin: 0; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 11px; font-weight: var(--weight-control, 500); white-space: nowrap; cursor: pointer; }
  body.immersive-workbench .tab-group-label::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: currentColor; flex: none; }
  body.immersive-workbench .tab-group-label svg { width: 12px; height: 12px; transition: transform var(--dur-move) var(--ease-quint); }
  body.immersive-workbench .tab-group[data-collapsed="true"] .tab-group-label svg { transform: rotate(-90deg); }
  body.immersive-workbench .tab-group-label:hover { color: var(--ink); background: var(--nav-hover); }
  body.immersive-workbench .tab-group[data-active="true"] .tab-group-label { color: var(--ink); }
  body.immersive-workbench .tab-group[data-collapsed="true"] .tab-item { display: none; }
  body.immersive-workbench .tab-group[data-collapsed="true"][data-active="true"] .tab-group-label { background: var(--nav-active); }
  body.immersive-workbench .tab-group-pages { display: flex; align-items: center; gap: 4px; min-width: 0; }
  body.immersive-workbench .tab-item { appearance: none; position: relative; flex: none; max-width: 208px; min-width: 72px; height: 26px; margin: 0; display: inline-flex; align-items: center; gap: 8px; padding: 0 8px 0 12px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; font-weight: 400; cursor: pointer; user-select: none; transition: background-color var(--dur-hover), color var(--dur-hover), box-shadow var(--dur-hover); }
  body.immersive-workbench .tab-item:hover { color: var(--ink); background: var(--nav-hover); }
  body.immersive-workbench .tab-item.is-active { background: var(--nav-raised); color: var(--ink); font-weight: 400; border-color: var(--control-border); box-shadow: var(--surface-shadow); }
  body.immersive-workbench .tab-item:focus-visible, body.immersive-workbench .tab-group-label:focus-visible { outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench .tab-item-trigger { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; border-radius: 4px; color: inherit; background: transparent; font: inherit; cursor: pointer; text-align: left; }
  body.immersive-workbench .tab-item-trigger span { display: block; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  body.immersive-workbench .tab-item:has(.tab-item-trigger:focus-visible) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench .tab-item-trigger:focus-visible { outline: none; }
  body.immersive-workbench .tab-item-close { width: 22px; height: 22px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--muted); display: grid; place-items: center; flex: none; cursor: pointer; }
  body.immersive-workbench .tab-item-close:hover { background: var(--nav-active); color: var(--ink); }
  body.immersive-workbench .tab-item-close svg { width: 12px; height: 12px; }
  @media (hover: hover) and (pointer: fine) {
    body.immersive-workbench .tab-item:not(.is-active) .tab-item-close { opacity: 0; }
    body.immersive-workbench .tab-item:hover .tab-item-close, body.immersive-workbench .tab-item:focus-within .tab-item-close { opacity: 1; }
  }
  body.immersive-workbench .tab-pane-body { flex: 1; min-width: 0; min-height: 0; position: relative; overflow: hidden; container: plugin-stage / inline-size; background: var(--paper); }
  body.immersive-workbench .tab-pane-body > * { position: absolute; inset: 0; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  body.immersive-workbench .tab-pane-body > .desktop-work-surface:not(.immersive-home) { background: var(--paper); padding: 0; }
  body.immersive-workbench .tab-pane-body > .immersive-artifact-surface { padding: 8px 24px 32px; }
  @media (max-width: 760px) {
    body.immersive-workbench .tab-item { min-width: 0; max-width: 156px; padding: 0 4px 0 8px; }
  }

  body.immersive-workbench .tab-strip { align-items: center; gap: 8px; padding-block: 4px; overflow: hidden; }
  body.immersive-workbench .tab-scroll { display: flex; align-items: center; flex: 1 1 0%; min-width: 0; gap: 4px; overflow-x: auto; overflow-y: hidden; overflow-clip-margin: 0; position: relative; }
  body.immersive-workbench [data-tab-scroll-pad] { flex: none; width: 0; height: 1px; overflow: hidden; pointer-events: none; }
  body.immersive-workbench .tab-group { --group-color: var(--muted); position: relative; gap: 4px; height: 36px; border: 0; }
  body.immersive-workbench .tab-group[data-tab-group]::after { content: ""; position: absolute; left: 4px; right: 4px; bottom: 1px; height: 2px; border-radius: 1px; background: var(--group-color); pointer-events: none; }
  body.immersive-workbench .tab-group[data-pinned-group]::after { display: none; }
  body.immersive-workbench .tab-group:not([data-tab-group="home"]) { border-left: 0; padding-left: 0; }
  body.immersive-workbench .tab-group-label, body.immersive-workbench .tab-group[data-active="true"] .tab-group-label { color: var(--group-color); background: transparent; width: auto; min-width: 18px; height: 32px; padding: 0 8px; justify-content: center; margin: 0; }
  body.immersive-workbench .tab-group-label::before { display: block; width: 8px; height: 8px; background: var(--group-color); }
  body.immersive-workbench .tab-group-name { display: inline; max-width: 72px; overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .tab-group-name:empty { display: none; }
  body.immersive-workbench .tab-group[data-collapsed="true"] .tab-group-label { width: auto; padding-inline: 8px; gap: 8px; background: var(--nav-hover); }
  body.immersive-workbench .tab-group[data-pinned-group] { gap: 0; }
  body.immersive-workbench .tab-group-label:hover { background: var(--nav-hover); }
  body.immersive-workbench .tab-group-pages { gap: 4px; }
  body.immersive-workbench .tab-item { box-sizing: border-box; flex: 0 0 auto; width: var(--tab-share-width, max-content); min-width: 0; max-width: ${TAB_SHARE_MAX}px; height: 34px; border-radius: 6px; border: 0; gap: 0; padding: 0 8px 0 10px; background: color-mix(in srgb, var(--nav-hover) 55%, var(--nav-bg)); color: var(--ink-soft); }
  body.immersive-workbench .tab-item-trigger { display: flex; align-items: center; gap: 8px; }
  body.immersive-workbench .tab-item-trigger .tab-item-icon { width: 14px; height: 14px; flex: none; color: var(--plugin-color, var(--muted)); }
  body.immersive-workbench .tab-item-trigger .tab-item-name { flex: 1; }
  body.immersive-workbench .tab-item[data-pinned] { width: 36px; min-width: 36px; max-width: 36px; padding: 0; }
  body.immersive-workbench .tab-item[data-pinned] .tab-item-trigger { justify-content: center; }
  body.immersive-workbench .tab-pane-body > .plugin-stage-shell > .mw-empty:only-child {
    position: absolute; inset-block: 0; overflow: auto;
  }
  body.immersive-workbench :is(.tab-removed-stage, .tab-pane-body > .plugin-stage-shell > .mw-empty:only-child) {
    inset-inline: var(--mw-empty-insets, auto); margin: auto; max-width: 420px; padding: 24px;
    text-align: center; align-content: safe center; justify-items: center; overflow-wrap: anywhere;
    > .mw-empty__actions { justify-content: center; }
  }
  body.immersive-workbench .tab-item[data-pinned] .tab-item-name { display: none; }
  body.immersive-workbench .tab-item:active { background: var(--nav-active); }
  body.immersive-workbench .tab-item:hover { background: var(--nav-hover); color: var(--ink); }
  body.immersive-workbench .tab-item.is-active { background: var(--nav-raised); color: var(--ink); box-shadow: inset 0 0 0 1px var(--control-border); }
  body.immersive-workbench.is-tab-dragging :is(.tab-item, .tab-group).is-tab-drag-source {
    position: absolute; width: 0 !important; min-width: 0 !important; max-width: 0 !important; height: 0 !important;
    padding: 0 !important; margin: 0 !important; border: 0 !important; opacity: 0; overflow: hidden; pointer-events: none;
  }
  body.immersive-workbench [data-tab-reorder-slot] {
    flex: none; box-sizing: border-box; width: var(--tab-share-width, var(--tab-reorder-width, ${TAB_SHARE_MAX}px)); max-width: ${TAB_SHARE_MAX}px; height: 34px; border-radius: 6px; pointer-events: none;
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 18%, transparent);
  }
  body.immersive-workbench .tab-item-close { border-radius: 50%; }
  body.immersive-workbench .tab-add-button { flex: none; align-self: center; display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 6px; color: var(--muted); background: transparent; cursor: pointer; }
  body.immersive-workbench .tab-strip .tab-strip-spacer { flex: 0 1 0; min-width: 0; align-self: stretch; }
  body.immersive-workbench [data-titlebar-tabs] .tab-scroll { flex: 0 1 auto; width: max-content; min-width: 0; }
  body.immersive-workbench [data-titlebar-tabs] .tab-strip-spacer { flex: 1 1 0; min-width: 0; }
  /* A short title bar: a cover's name gives way, its close stays. */
  body.immersive-workbench [data-titlebar-tabs] .tab-view-chip { flex-shrink: 1; min-width: 0; }
  body.immersive-workbench .tab-view-chip > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  html[data-native-desktop="true"] body.immersive-workbench [data-titlebar-tabs] .tab-scroll { flex: 0 1 auto; width: max-content; min-width: 0; }
`)();
const TAB_WORKSPACE_TAIL = `  html[data-native-desktop="true"] body.immersive-workbench .tab-strip .tab-strip-spacer { flex: 1 1 48px; min-width: 48px; -webkit-app-region: drag; }
  body.immersive-workbench .tab-add-button:is(:hover, [aria-expanded=true]) { background: var(--nav-hover); color: var(--ink); }
  body.immersive-workbench .tab-add-button svg { width: 16px; height: 16px; }
  body.immersive-workbench .tab-sash:focus-visible { outline: none; }
  body.immersive-workbench .tab-workspace:is(.is-tab-pointer-down, .is-tab-dragging, .is-resizing) iframe { pointer-events: none; }
  body.immersive-workbench .tab-workspace.is-resizing .tab-pane-body { pointer-events: none; }
  /* The sheet is a sibling of the workspace. It never intercepts the next hit, even over a frame. */
  body.immersive-workbench.is-tab-dragging, body.immersive-workbench.is-tab-dragging * { user-select: none; -webkit-user-select: none; cursor: grabbing !important; }
  body.immersive-workbench.is-tab-dragging :is([data-directory-list],.tab-strip) button:focus { outline-color: var(--line-strong); }
  body.immersive-workbench .tab-workspace.is-tab-dragging :is(.tab-strip,.tab-scroll) { pointer-events: auto !important; }
  body.immersive-workbench .tab-workspace.is-tab-dragging .tab-pane-body > * { pointer-events: none !important; }
  body.immersive-workbench :is(.tab-drop-preview,.tab-drag-ghost) {
    position: fixed; pointer-events: none; box-sizing: border-box; display: flex; align-items: center; justify-content: center;
    z-index: 2147483646; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px;
  }
  body.immersive-workbench .tab-drop-preview[hidden] { display: none; }
  body.immersive-workbench .tab-drop-preview {
    border-radius: 16px; background: color-mix(in srgb, var(--ink) 6%, color-mix(in srgb, var(--paper) 68%, transparent));
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 24%, transparent), var(--lift-1);
    animation: craft-fade-in var(--dur-hover) var(--ease-quint);
  }
  body.immersive-workbench .tab-drop-hint {
    display: inline-flex; align-items: center; gap: 8px; padding: 8px 13px; border-radius: 12px;
    color: var(--paper); background: var(--ink); box-shadow: var(--lift-1);
  }
  body.immersive-workbench .tab-drop-hint::before {
    content: ""; width: 16px; height: 13px; border-radius: 4px; box-shadow: inset 0 0 0 1.2px currentColor;
    background: linear-gradient(currentColor,currentColor) center / 10px 7px no-repeat;
  }
  body.immersive-workbench [data-split-drop-preview="left"] .tab-drop-hint::before { background-position: left 3px center; background-size: 5px 7px; }
  body.immersive-workbench [data-split-drop-preview="right"] .tab-drop-hint::before { background-position: right 3px center; background-size: 5px 7px; }
  body.immersive-workbench [data-split-drop-preview="top"] .tab-drop-hint::before { background-position: center top 3px; background-size: 10px 3px; }
  body.immersive-workbench [data-split-drop-preview="bottom"] .tab-drop-hint::before { background-position: center bottom 3px; background-size: 10px 3px; }
  body.immersive-workbench .tab-drag-ghost {
    left: 0; top: 0; z-index: 2147483647; max-width: min(240px, 60vw); gap: 7px; padding: 6px 11px;
    background: var(--paper); border-radius: 10px; box-shadow: inset 0 0 0 1px var(--line), var(--lift-2); white-space: nowrap;
  }
  body.immersive-workbench .tab-drag-ghost > span { overflow: hidden; text-overflow: ellipsis; }
  body.immersive-workbench .tab-drag-ghost > small { color: var(--ink-soft); }
  body.immersive-workbench .tab-drag-ghost[data-copy] > small { display: none; }
  body.immersive-workbench .tab-drag-ghost[data-copy]::before { content: "+"; }
  body.immersive-workbench .tab-workspace.is-resizing { user-select: none; }
  body.immersive-workbench .tab-workspace.is-resizing[data-resizing=row] * { cursor: col-resize !important; }
  body.immersive-workbench .tab-workspace.is-resizing[data-resizing=column] * { cursor: row-resize !important; }
  @media (prefers-reduced-motion: reduce) { body.immersive-workbench :is(.tab-item, .tab-sash, .tab-sash-handle, .tab-group-label svg) { transition: none; } body.immersive-workbench .tab-drop-preview { animation: none; } }
  @media (max-width: 760px), (pointer: coarse) {
    body.immersive-workbench .tab-strip { padding-block: 0; align-items: center; }
    body.immersive-workbench .tab-item { padding-right: 0; }
    body.immersive-workbench .tab-group .tab-group-label { min-width: 44px; min-height: 44px; margin-block: 0; }
  }

  /* Single-document CSS Grid split: each pane is a Grid item; split dividers overlay the gutter between them without reparenting iframes. */
  /* Each pane is the stage its pages measure (B-16): a narrow split pane gets the narrow layout of its plugin-stage container queries. */
  body.immersive-workbench .tab-workspace-panes > .tab-pane { position: relative; min-width: 0; min-height: 0; overflow: hidden; container: plugin-stage / inline-size; }
  body.immersive-workbench .tab-workspace-panes > .tab-split { display: block; position: absolute; pointer-events: none; z-index: 4; }
  body.immersive-workbench .tab-sash { position: absolute; pointer-events: auto; background: transparent; touch-action: none; z-index: 5; }
  body.immersive-workbench .tab-split[data-direction="row"] > .tab-sash { width: var(--tab-sash-hit); height: 100%; cursor: col-resize; }
  body.immersive-workbench .tab-split[data-direction="column"] > .tab-sash { height: var(--tab-sash-hit); width: 100%; cursor: row-resize; }
  body.immersive-workbench .tab-sash::before {
    content: ""; position: absolute; background: var(--line); pointer-events: none;
  }
  body.immersive-workbench .tab-split[data-direction="row"] > .tab-sash::before {
    top: 0; bottom: 0; left: 50%; width: 1px; transform: translateX(-50%);
  }
  body.immersive-workbench .tab-split[data-direction="column"] > .tab-sash::before {
    left: 0; right: 0; top: 50%; height: 1px; transform: translateY(-50%);
  }
  body.immersive-workbench .tab-sash-handle {
    position: absolute; left: 50%; top: 50%; z-index: 1; transform: translate(-50%, -50%);
    display: grid; place-items: center; pointer-events: none;
    box-sizing: border-box; background: var(--paper); color: var(--ink-soft);
    box-shadow: var(--surface-shadow), inset 0 0 0 1px var(--control-border);
    opacity: 1; transition: opacity var(--dur-hover) var(--ease-quint);
  }
  body.immersive-workbench .tab-split[data-direction="row"] > .tab-sash > .tab-sash-handle {
    width: 22px; height: 40px; border-radius: 999px;
  }
  body.immersive-workbench .tab-split[data-direction="column"] > .tab-sash > .tab-sash-handle {
    width: 40px; height: 22px; border-radius: 999px;
  }
  body.immersive-workbench .tab-sash-handle svg { width: 14px; height: 14px; }
  body.immersive-workbench .tab-split[data-direction="column"] > .tab-sash > .tab-sash-handle svg { transform: rotate(90deg); }
  @media (hover: hover) and (pointer: fine) {
    body.immersive-workbench .tab-sash-handle { opacity: 0; }
    body.immersive-workbench .tab-sash:is(:hover, :focus-visible, .is-dragging) .tab-sash-handle { opacity: 1; }
  }
  body.immersive-workbench .tab-sash:is(:hover, :focus-visible, .is-dragging) { background: transparent; }
  body.immersive-workbench .tab-sash:focus-visible .tab-sash-handle { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); }
  body.immersive-workbench .tab-pane > .tab-strip { position: relative; z-index: 2; }
  /* 独看 (07-S2, 口径 2) & narrow stage (VUX-24): the focused pane takes the sole Grid cell; siblings stay attached, hidden. */
  body.immersive-workbench .tab-workspace:is([data-split-narrow], [data-solo]) .tab-workspace-panes {
    grid-template-columns: minmax(0, 1fr) !important; grid-template-rows: minmax(0, 1fr) !important;
  }
  body.immersive-workbench .tab-workspace:is([data-split-narrow], [data-solo]) .tab-workspace-panes > :is(.tab-pane:not(.is-focused), .tab-split) { display: none; }
  body.immersive-workbench .tab-workspace:is([data-split-narrow], [data-solo]) .tab-workspace-panes > .tab-pane.is-focused {
    grid-column: 1 / -1 !important; grid-row: 1 / -1 !important; margin: 0 !important;
  }
  @media (max-width: 760px) {
    body.immersive-workbench .tab-workspace-panes { grid-template-columns: minmax(0, 1fr) !important; grid-template-rows: minmax(0, 1fr) !important; }
    body.immersive-workbench .tab-workspace-panes > :is(.tab-pane:not(.is-focused), .tab-split) { display: none; }
    body.immersive-workbench .tab-workspace-panes > .tab-pane.is-focused { grid-column: 1 / -1 !important; grid-row: 1 / -1 !important; margin: 0 !important; }
  }

  .workspace-layout-menu { position:fixed; inset:auto; margin:0; width:260px; max-height:calc(100vh - 60px); overflow:auto; padding:8px; color:var(--ink); background:var(--paper); border:1px solid var(--line); border-radius:10px; box-shadow:var(--control-shadow); }
  .workspace-tab-menu > strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .workspace-tab-menu:popover-open { animation: craft-drop var(--dur-move) var(--ease-quint); }
  @media(prefers-reduced-motion:reduce) { .workspace-tab-menu:popover-open { animation: none; } }
  .workspace-layout-menu > strong { display:block; padding:12px 12px 8px; font-size:12px; font-weight: var(--weight-control, 500); color:var(--muted); }
  .workspace-tab-menu input { display:block; width:calc(100% - 20px); margin:4px 12px 8px; min-height:32px; padding:4px 8px; border:1px solid var(--line); border-radius:6px; background:var(--paper); color:var(--ink); font:inherit; font-size:13px; }
  .workspace-tab-menu-colors { --swatch: 32px; display:grid; grid-template-columns:repeat(4, var(--swatch)); padding:4px 5px 12px; }
  .workspace-tab-menu-colors button { position:relative; width:var(--swatch); height:var(--swatch); min-width:var(--swatch); min-height:var(--swatch); padding:0; border:0; border-radius:50%; background:transparent; }
  .workspace-tab-menu-colors button::before { content:""; position:absolute; inset:calc((var(--swatch) - 18px) / 2); border-radius:50%; background:var(--group-color); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--ink) 12%, transparent); }
  .workspace-tab-menu-colors button[aria-current]::before { box-shadow:inset 0 0 0 2px var(--ink); }
  @media(max-width:760px),(pointer:coarse) {
    .workspace-layout-menu .mw-menu__item, .workspace-tab-menu input { min-height:44px; }
    .workspace-tab-menu-colors { --swatch: 44px; }
  }
`;
export const TAB_WORKSPACE_STYLES = /* @__PURE__ */ (() => TAB_WORKSPACE_HEAD + TAB_WORKSPACE_TAIL)();

/**
 * Tab groups in the strip (specs/plugin-tab-groups). A plugin's own pages stand together without a mark: a tab's glyph and name
 * say enough (decision 101). A group a person made carries its name in the colour they chose, a folded one its count. Appended
 * after the Soft Workbench final layer, so it wins over the generic tab rules only inside groups.
 */
export const TAB_GROUP_STYLES = /* @__PURE__ */ (() => {
  const WORKBENCH = "body.immersive-workbench";
const GROUP_IN = ".tab-group:is([data-plugin-group], [data-tab-group])";
const GROUP = `${WORKBENCH} .tab-strip ${GROUP_IN}`;
  return `
  ${WORKBENCH} .tab-strip .tab-scroll { gap: 6px; }
  ${WORKBENCH} .tab-strip .tab-item[data-tab-kind="plugin"]:not([data-pinned]) { width: max-content; flex-shrink: 0; }
  ${GROUP} .tab-group-count {
    flex: none; display: inline-grid; place-items: center; min-width: 16px; height: 16px; margin-left: 6px; padding: 0 4px;
    border-radius: var(--r-tag, 6px); background: var(--group-color); color: var(--paper); font-size: 11px; font-weight: 600; line-height: 1; font-variant-numeric: tabular-nums;
  }
  ${GROUP}[data-collapsed="true"] .tab-item[data-tab-kind="plugin"] { display: inline-flex; }

  /* Where a dragged tab or group will land: inside a group the slot is a tab of that group; a whole group's slot is the group. */
  ${GROUP} [data-tab-reorder-slot] { height: 24px; border-radius: 8px; }
  ${WORKBENCH} .tab-strip [data-tab-reorder-slot].is-group {
    height: 28px; max-width: none; border-radius: 10px;
  }

  /* A person's group is named by a small solid label in its colour; unnamed, it is a dot. */
  ${GROUP} .tab-group-label, ${GROUP}[data-active="true"] .tab-group-label {
    height: 20px; min-width: 20px; margin: 0 2px; padding: 0 7px; gap: 0; border-radius: var(--r-tag, 6px);
    background: var(--group-color); color: var(--paper); font-size: 11px; font-weight: 600;
  }
  ${GROUP} .tab-group-label::before { display: none; }
  ${GROUP} .tab-group-label:has(.tab-group-name:empty) { min-width: 20px; padding: 0; background: transparent; }
  ${GROUP} .tab-group-label:has(.tab-group-name:empty)::before { display: block; width: 8px; height: 8px; margin: auto; border-radius: 50%; background: var(--group-color); }
  ${GROUP} .tab-group-label:has(.tab-group-name:empty):hover { background: color-mix(in srgb, var(--group-color) 14%, transparent); }
  ${GROUP} .tab-group-label:not(:has(.tab-group-name:empty)):hover { background: color-mix(in srgb, var(--group-color) 86%, var(--ink)); }

  /* The way back after closing a group, for a few seconds at the end of the strip. */
  ${WORKBENCH} .tab-undo-chip {
    flex: none; display: inline-flex; align-items: center; gap: 6px; height: 24px; margin: 0 4px; padding: 0 10px 0 8px;
    border: 0; border-radius: 8px; background: color-mix(in srgb, var(--group-color) 12%, var(--paper)); color: color-mix(in srgb, var(--group-color) 72%, var(--ink));
    font: inherit; font-size: 12px; font-weight: var(--weight-control, 500); white-space: nowrap; cursor: pointer; box-shadow: var(--lift-1);
    animation: tab-undo-arrive var(--dur-move) var(--ease-quint) both;
    transition: background-color var(--dur-hover) var(--ease-quint);
  }
  ${WORKBENCH} .tab-undo-chip svg { width: 13px; height: 13px; }
  ${WORKBENCH} .tab-undo-chip:hover { background: color-mix(in srgb, var(--group-color) 20%, var(--paper)); }
  ${WORKBENCH} .tab-undo-chip:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  @keyframes tab-undo-arrive { from { opacity: 0; transform: translateX(-6px); } }

  @media (max-width: 760px), (pointer: coarse) {
    ${GROUP} .tab-group-label { height: 44px; min-width: 44px; }
    ${WORKBENCH} .tab-undo-chip { height: 44px; }
    ${GROUP} [data-tab-reorder-slot], ${WORKBENCH} .tab-strip [data-tab-reorder-slot].is-group { height: 44px; border-radius: 12px; }
  }
  /* A phone's strip is too narrow to spend on words: the chip is its undo mark in the closed plugin's colour. */
  @media (max-width: 760px) {
    ${WORKBENCH} .tab-undo-chip { width: 44px; padding: 0; justify-content: center; border-radius: 12px; }
    ${WORKBENCH} .tab-undo-chip span { display: none; }
    ${WORKBENCH} .tab-undo-chip svg { width: 16px; height: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    ${GROUP}, ${WORKBENCH} .tab-undo-chip { transition: none; animation: none; }
  }
`;
})();

/**
 * The right side's glyph-only tabs (docs/design/workbench-navigation 12, 13): a row of 32px tabs against the titlebar's right
 * edge, each widening in place to say its name (`.is-grown`, set after a short rest or on keyboard focus), and the count of
 * unfinished work on a glyph. The row is drawn in two sheets: the project page (workbench.css) and the arrival page
 * (arrival.css), and only the first carries the generic `.tab-item` rules of tab-workspace.ts and linear-density.ts. So the
 * row brings its own tab: the same tokens and values those rules give a tab on the project page, at a specificity that wins
 * over them there (each state one class above the generic one), so the two pages draw the same tab. The trigger is a button,
 * so it is reset here too; a div's own defaults (margin, outline, font) are not restated.
 *
 * Written without spaces after `:` and `;`: the host only strips comments and indentation from a served sheet, and this
 * block ships twice.
 */
export const GLYPH_TAB_STYLES = /* @__PURE__ */ (() => {
  const T = ".tab-glyph-row>.tab-item[data-glyph-only]";
  return `
${T}{--glyph-tab:32px;box-sizing:border-box;position:relative;display:flex;align-items:center;flex:0 0 auto;width:var(--glyph-tab);min-width:var(--glyph-tab);max-width:var(--glyph-tab);height:26px;padding:0;border:0;border-radius:6px;background:color-mix(in srgb,var(--nav-hover) 55%,var(--nav-bg));color:var(--ink-soft);font-size:12px;font-weight:400;box-shadow:none;transition:background-color var(--dur-move) var(--ease-quint),box-shadow var(--dur-move) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
${T}:not([aria-current]):is(:hover,.is-grown){background:var(--nav-hover);color:var(--ink)}
${T}:active:not([aria-current]){background:var(--nav-press,var(--nav-active))}
${T}[aria-current]{background:var(--nav-raised);color:var(--ink);box-shadow:var(--surface-shadow),inset 0 0 0 1px var(--hairline),inset 0 1px 0 var(--edge-highlight)}
${T}:has(.tab-item-trigger:focus-visible){outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset)}
/* In a row against the right edge the name comes before the glyph, so the glyph stays where it was. */
${T} .tab-item-trigger{display:flex;flex:1;flex-direction:row-reverse;align-items:center;justify-content:center;gap:6px;min-width:0;height:100%;margin:0;padding:0;border:0;border-radius:4px;background:none;color:inherit;font:inherit;cursor:pointer;outline:none}
${T} .tab-item-icon{flex:none;width:14px;height:14px;color:var(--plugin-color,var(--muted))}
${T} .tab-item-name{display:none;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
/* The width steps at once; only the name fades in. The right padding is the 14px glyph's inset in the folded tab, (tab - 14) / 2,
   so the glyph does not move; the name gets a pixel more on its side. */
${T}.is-grown{width:max-content;max-width:208px;padding:0 calc(var(--glyph-tab) / 2 - 7px) 0 calc(var(--glyph-tab) / 2 - 6px)}
${T}.is-grown .tab-item-name{display:block;animation:craft-fade-in var(--dur-hover) var(--ease-quint) both}
/* The count of unfinished work on a glyph (background tasks). */
.tab-count-badge{position:absolute;top:-1px;right:-1px;min-width:15px;height:15px;padding:0 3px;border-radius:8px;background:var(--action);color:var(--action-ink);font-size:11px;font-weight:600;line-height:15px;text-align:center;font-variant-numeric:tabular-nums;pointer-events:none}
/* A touch target folds to 44 × 44, as the generic tab grows to 44px high there; the open padding follows from the same width.
   The corner stays: a pointer changes a target's size, not its shape. */
@media (max-width:760px),(pointer:coarse){${T}{--glyph-tab:44px;height:44px}}
@media (prefers-reduced-motion:reduce){${T},${T} .tab-item-name{transition:none;animation:none}}
`;
})();

import { ASSISTANT_STAGE_STYLES, DROPDOWN, MOTION_STYLES, TOUCH_TARGET_STYLES, renderMenuMotion } from "./motion-finish.js";
import { FIELD_FOCUS, FIELD_FOCUS_FORCED_COLORS } from "./controls.js";
import { BAR_ZONE_STYLES } from "./bar-zones.js";
import { TIP_STYLES } from "./micro-interactions.js";

/** Pure Studio finish: the last layer of every Molis Work page (module name kept from the craft pass).
 *
 * One spatial idea runs through it (decisions 101 and 110). In both themes the window is one ground
 * and the work stands on it without an edge: space and one short line part two pages. Only a block of
 * the right column floats, with a hairline and a faint drop. Global navigation and the unified
 * conversation live in the resident bar at the foot.
 *
 * There are four heights and a skin writes all of them: a card of the right column (--sheet-shadow), a small piece on it
 * such as the current tab (--lift-1), what is being written or decided (--lift-2), and what floats
 * (--lift-3). A raised thing never also draws an outline. Ink is the primary action and the selected
 * choice; the accent marks focus, links and progress; amber waits for the person.
 *
 * Movement answers the operation: a 130ms press that gives and springs back, 250ms state changes,
 * 420ms arrivals that rise a few pixels, menus that grow from their control, sheets from their edge.
 * `prefers-reduced-motion` and automation remove every movement here.
 *
 * Structure, density and domain ownership stay with the layers before this one; this layer owns
 * tone, depth, corners, the resident bar's geometry and motion.
 */

// The selector fragments the Pure Studio finish layer writes its rules against.

const WORKBENCH = "body.immersive-workbench";
/** The workbench shell. The component board's bar stage takes the same rules so its specimen is the real bar. */
const SHELL = "body.immersive-workbench";
/** The resident Assistant lives in the workbench bar; the chooser's bar is the same bar (body.immersive-workbench.arrival-page). */
const ASSIST = WORKBENCH;
const PAGES = "body:is(.immersive-workbench, .settings-page, .project-preferences-page)";
/** A plugin's list page (excluding surfaces that declare their own custom layout). */
const STAGE_SHELL = "body.immersive-workbench .plugin-stage-shell:not([data-stage-custom-layout], .mw-layout-primitives)";
const STAGE_LIST = `${STAGE_SHELL}[data-expanded="false"] > .plugin-stage-list`;
const STAGE_OPEN = `${STAGE_SHELL}[data-expanded="true"]`;

/** Dialogs that open in the middle of the viewport. Edge sheets travel in from their edge instead. */
const CENTRED_DIALOG = ":is(dialog.mw-dialog, dialog.global-search-dialog, dialog.runtime-plan-dialog):not(.mw-sheet)";

/** The finish layer, first part: tokens, the desk and sheet, titlebar tabs, the plugin rail and the bottom bar down to the switcher and the work tabs. */
const CRAFT_BAR_STYLES = `
  /* ─── Browser defaults: no system blue, purple or yellow anywhere (zero specificity, so any real rule wins) ─── */
  :where(${PAGES}) { accent-color: var(--action); caret-color: var(--ink); }
  :where(${PAGES}) ::selection { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; }
  :where(${PAGES}) mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 2px; }
  :where(${PAGES}) ::placeholder { color: var(--faint); opacity: 1; }
  :where(${PAGES}) :is(input, textarea):-webkit-autofill { -webkit-text-fill-color: var(--ink); box-shadow: inset 0 0 0 40px var(--paper); }

  /* The sheet is the card; the home page lays itself out inside it (project-home.ts). */
  ${WORKBENCH} .tab-pane-body > .immersive-home,
  ${WORKBENCH} .immersive-workspace .immersive-plugin-stage > .immersive-home { padding: 0; }

  /* ─── Titlebar tabs: quiet pills; the current one is a small piece of the sheet ── */
  ${SHELL} .immersive-titlebar .tab-strip--chrome { gap: 4px; }
  ${WORKBENCH} .tab-strip .tab-item {
    border-radius: 8px; background: transparent; box-shadow: none; color: var(--muted);
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), transform var(--dur-press) var(--ease-quint);
  }
  ${WORKBENCH} .tab-strip .tab-item:hover { background: var(--nav-hover); color: var(--ink-soft); }
  ${WORKBENCH} .tab-strip .tab-item[aria-current],
  ${WORKBENCH} .tab-strip .tab-item:has([aria-selected="true"]) {
    background: var(--paper); color: var(--ink); box-shadow: var(--lift-1);
  }
  ${WORKBENCH} .tab-strip .tab-item svg { color: var(--muted); transition: color var(--dur-hover) var(--ease-quint); }
  ${WORKBENCH} .tab-strip .tab-item:is(:hover, [aria-current]) svg { color: var(--ink-soft); }
  ${WORKBENCH} .tab-strip .tab-item:active:not(:has(.tab-item-close:active)) { transform: scale(.975); }
  ${WORKBENCH} .tab-strip .tab-item.is-dragging,
  ${WORKBENCH} .tab-strip .tab-item[data-dragging] { box-shadow: var(--lift-3); background: var(--paper); }
  ${WORKBENCH} .tab-strip .tab-item-close { border-radius: 5px; }
  ${WORKBENCH} .tab-strip .tab-item-close:hover { background: var(--nav-active); color: var(--ink); }
  ${WORKBENCH} .tab-add-button { border-radius: 7px; }
  ${WORKBENCH} .tab-add-button:active:not(:disabled) svg { transform: scale(.86); }
  ${WORKBENCH} .tab-add-button svg { transition: transform var(--dur-move) var(--ease-spring); }

  /* A cover (market, settings) names itself ahead of the tabs. */
  ${PAGES} .tab-view-chip {
    flex: none; display: inline-flex; align-items: center; gap: 8px; height: 26px; margin: 0 4px 0 0; padding: 0 12px 0 8px;
    border: 0; border-radius: 8px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), transform var(--dur-press) var(--ease-quint);
  }
  ${PAGES} .tab-view-chip svg { width: 14px; height: 14px; color: var(--ink-soft); }
  ${PAGES} .tab-view-chip:hover { background: var(--nav-hover); color: var(--ink-soft); }
  ${PAGES} .tab-view-chip[aria-current="page"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); cursor: default; }
  ${PAGES} .tab-view-chip.is-exclusive svg { color: var(--ink-soft); }
  /* Under a cover only the cover is current; the tabs beneath wait, one click away. */
  ${WORKBENCH} .tab-strip:has(.tab-view-chip.is-exclusive) .tab-item:is([aria-current], :has([aria-selected="true"])) { background: transparent; box-shadow: none; color: var(--muted); }
  ${WORKBENCH} .tab-strip:has(.tab-view-chip.is-exclusive) .tab-item:is([aria-current], :has([aria-selected="true"])):hover { background: var(--nav-hover); color: var(--ink-soft); }
  ${PAGES} .tab-view-chip:active:not([aria-current="page"]) { transform: scale(.97); }
  ${WORKBENCH} .tab-pane > .tab-strip .tab-view-chip { height: 24px; }
  @media (max-width: 760px), (pointer: coarse) { ${WORKBENCH} :is(.tab-strip, .tab-pane > .tab-strip) .tab-view-chip { height: 44px; } }

  /* ─── The foot: the resident input's own menus and the conversation over it (where the foot stands: the workbench's and the way in's own sheets) ─── */
  /* A page in front takes the input (one input, O2): the Assistant's own parts around the box are not about it. */
  ${SHELL} [data-assistant-island][data-receiver="page"] :is(.assistant-context-strip, .assistant-next-row) { display: none !important; }
  /* Its menus (＋, @, the delivery ▾) rise over the open Assistant panel above the bar (z 50), as the island's menus did (z 60). */
  ${SHELL} .assistant-composer :is(.mw-compose__menu, .mw-composer__controls) { z-index: 60; }
  /* 「发给」 (one input, O4): the platform's menu in the top layer, risen from the tag (the island places it), the receiver now on the nav's active wash. */
  ${SHELL} .assistant-send-to:popover-open { position: fixed; inset: auto; margin: 0; max-height: min(440px, 60vh); overflow-y: auto; animation-name: craft-rise-from-bar; }
  ${SHELL} .assistant-send-to .mw-menu__item[aria-checked="true"] { background: var(--nav-active); }
  ${SHELL} .assistant-send-to .mw-menu__shortcut { display: inline-grid; place-items: center; }
  ${SHELL} .assistant-send-to .mw-menu__shortcut svg { width: 14px; height: 14px; color: var(--ink-soft); }
  /* The conversation opens upward from the input (docs/design/whole-product): a sheet as wide as the input that names what is
     talked about and holds only what was said, and where there is room a second beside it — what is known about the thing in
     front, or one of the three lists. Its height follows what it holds, between a floor and the work surface's top; how wide
     each may be is measured (assistant/layout.ts). */
  ${ASSIST} .assistant-panel {
    --assistant-available: calc(100dvh - var(--desktop-titlebar-height, 0px));
    --assistant-room-y: calc(var(--assistant-available) - var(--dock-h, 76px) - 20px);
    --assistant-foot: calc(100% + 10px);
    --assistant-min-height: min(280px, var(--assistant-room-y), var(--reading-content, 100dvh));
    --reading-height: max(var(--assistant-min-height), var(--reading-extent) - var(--assistant-foot));
    position: absolute; z-index: 50; left: 0; bottom: var(--assistant-foot); height: var(--reading-height, auto); display: flex; flex-direction: column; width: var(--assistant-w, 100%);
    /* A retry or prompt may raise the dock. Give back the space below the reading position before moving the text.
       A pending card can reach the titlebar. Count from the input, not the whole dock: its tools may stand on a separate row.
       Allow for the bottom inset under the input (20px on desktop, or a larger safe area). */
    min-height: max(var(--assistant-min-height), min(var(--assistant-card-room, 0px), var(--assistant-available) - var(--assistant-foot) - max(20px, env(safe-area-inset-bottom))));
    max-height: min(62dvh, 560px, var(--assistant-room-y)); transform-origin: bottom center;
    /* It comes up out of the input and goes back into it the way it came, quicker (DESIGN.md Motion: one rule for what opens from the bar). */
    transition: opacity var(--dur-move) var(--ease-quint), transform var(--dur-move) var(--ease-quint), display var(--dur-hover) allow-discrete;
    @starting-style { opacity: 0; transform: translateY(5px); }
  }
  ${ASSIST} .assistant-panel[hidden] { display: none; opacity: 0; transform: translateY(5px); pointer-events: none; transition-duration: var(--dur-hover); }
  /* The side stands above it on a phone and is given what it leaves: a waiting card takes no more of it. */
  ${ASSIST}[data-side-lifted] .assistant-panel { --assistant-card-room: 0px !important; max-height: min(40dvh, var(--assistant-room-y)); }
  /* Maximised: up to the tab strip (the height is measured, assistant-stage.ts); the work surface and the side give way and come back as they were. */
  ${ASSIST} .assistant-panel[data-max] { height: var(--assistant-room-y); max-height: none; transition: none; }
  ${ASSIST}[data-assistant-max] :is([data-plugin-stage], [data-side-panel], .side-panel-divider) { visibility: hidden; }
  /* The conversation column's one line (helm.html .lv-t): the state mark, whose words these are, then what it is and where it is
     kept in a smaller hand; its three 28px keys stand at the top right, 8px in. */
  ${ASSIST} .assistant-head { position: relative; flex: none; display: flex; align-items: center; gap: 6px; height: 50px; min-width: 0; padding: 0 10px 0 22px; white-space: nowrap; }
  /* The head and activity rows share a leading column. Centre the glyph itself, including smaller status rings. */
  ${ASSIST} :is(.assistant-head-mark, .assistant-state-ring) { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; }
  ${ASSIST} .assistant-head-mark { color: var(--muted); }
  ${ASSIST} .assistant-head-mark:empty { display: none; }
  ${ASSIST} .assistant-head-mark svg { width: 14px; height: 14px; }
  ${ASSIST} .assistant-head-title { flex: 0 1 auto; min-width: 0; max-width: 62%; margin: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: 600; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-head-note { flex: 0 1000 auto; min-width: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-head-actions { flex: none; display: flex; align-items: center; gap: 2px; margin-left: auto; }
  ${ASSIST} .assistant-head .dock-window-action { position: relative; flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
  ${ASSIST} .assistant-head .dock-window-action[hidden] { display: none; }
  ${ASSIST} .assistant-head .dock-window-action:hover, ${ASSIST} .assistant-head .dock-window-action:is([aria-expanded="true"], [aria-pressed="true"]) { background: var(--control-fill, var(--nav-hover)); color: var(--ink); }
  ${ASSIST} .assistant-head .dock-window-action:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-head .dock-window-action svg { width: 14px; height: 14px; }
  /* The marks of a work in a list of works: waiting on you, running, news not yet seen, did not finish. */
  ${ASSIST} .assistant-tab-mark { flex: none; display: none; width: 20px; height: 20px; }
  ${ASSIST} [data-mark] .assistant-tab-mark { display: inline-block; }
  ${ASSIST} .assistant-more { position: absolute; z-index: 6; top: 40px; right: 8px; min-width: 168px; }
  ${ASSIST} .assistant-more[hidden] { display: none; }
  ${ASSIST} .assistant-side-dot { position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: var(--tone-attention); }
  ${ASSIST} .assistant-side-dot[hidden], ${ASSIST} .assistant-panel[data-side="open"] .assistant-side-dot { display: none; }
  /* The information column is always there on a window; a phone opens it over the conversation from this key, and has no maximise. */
  ${ASSIST} .assistant-panel[data-layout="split"] [data-assistant-side-toggle], ${ASSIST} .assistant-panel[data-layout="drawer"] :is([data-assistant-expand], [data-assistant-retract]) { display: none; }
  /* The input has its own key that folds the conversation, so the sheet over it does not repeat it. The sheet's key stands where
     the input's does not: maximized, on a page without the work line, and while a recording holds the input's keys. */
  ${ASSIST} .work-line-slot:has(.work-keys > .work-expand):not(:has(.mw-composer__box[data-dictating])) .assistant-panel:not([data-max]) [data-assistant-panel-close] { display: none; }
  /* A page that takes the words itself is not repeated here (helm.html .dd-own): one card at the conversation's foot says so,
     with the way to ask the Assistant instead. */
  ${ASSIST} .assistant-page-takes { flex: none; display: flex; align-items: flex-start; gap: 10px; min-width: 0; margin: auto 22px 18px; padding: 12px 14px; border-radius: 12px; background: var(--surface-soft); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-soft); font-size: 13px; }
  ${ASSIST} .assistant-page-takes[hidden] { display: none; }
  ${ASSIST} .assistant-page-takes > svg { flex: none; width: 14px; height: 14px; margin-top: 2px; color: var(--muted); }
  ${ASSIST} .assistant-page-takes > p { flex: 1 1 auto; min-width: 0; margin: 0; line-height: 1.5; }
  ${ASSIST} .assistant-page-takes > p > b { display: block; color: var(--ink); font-weight: 600; }
  ${ASSIST} .assistant-page-takes > .mw-btn { flex: none; align-self: center; }
  ${ASSIST} .assistant-main[data-page-takes] :is(.assistant-thread, .assistant-strip, .assistant-jump) { display: none; }
  /* All works: a dropdown under the head's 更多, grouped by what waits on you, what runs, and the rest. */
  ${ASSIST} .assistant-works { position: absolute; z-index: 6; top: 46px; right: 8px; display: flex; flex-direction: column; gap: 1px; width: min(340px, calc(100% - 16px)); max-height: min(440px, 70%); overflow: auto; padding: 6px; border-radius: 10px; background: var(--paper); box-shadow: var(--lift-3); }
  ${ASSIST} .assistant-works[hidden] { display: none; }
  ${ASSIST} .assistant-works-group { margin: 8px 12px 2px; font-size: 11px; color: var(--faint); }
  ${ASSIST} a:is(.assistant-works-item, .assistant-start) { text-decoration: none; }
  ${ASSIST} .assistant-works-item {
    display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; padding: 8px 12px; border: 0; border-radius: 7px;
    background: transparent; color: var(--ink-soft); font: inherit; text-align: left; cursor: pointer;
  }
  ${ASSIST} .assistant-works-item:hover { background: var(--nav-hover); color: var(--ink); }
  ${ASSIST} .assistant-works-item[aria-current] { background: var(--nav-active); color: var(--ink); }
  ${ASSIST} .assistant-works-item:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-works-head { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
  ${ASSIST} .assistant-works-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  ${ASSIST} .assistant-works-meta { font-size: 11px; color: var(--muted); }
  ${ASSIST} .assistant-works-new { flex-direction: row; font-size: 13px; color: var(--muted); }
  /* The body: the conversation, then the information. Where there is no room beside, the second lies over the first when asked for. */
  ${ASSIST} .assistant-body { position: relative; flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  ${ASSIST} .assistant-panel[data-layout="split"] .assistant-body { grid-template-columns: minmax(0, 1fr) var(--assistant-side-w, 304px); }
  ${ASSIST} :is(.assistant-main, .assistant-side) { min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; border-radius: var(--r-dialog); background: var(--popover); box-shadow: var(--lift-3); }
  ${ASSIST} .assistant-main { position: relative; }
  /* It never sets the conversation's height (POLISH-17: the height follows what was said): its own content scrolls inside it. */
  ${ASSIST} .assistant-side { --sidebg: var(--popover); container: info-col / size; gap: 8px; padding: 12px; color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side { position: absolute; z-index: 4; inset: 50px 0 0; display: none; box-shadow: inset 0 1px 0 var(--line); border-radius: 0 0 var(--r-dialog) var(--r-dialog); }
  ${ASSIST} .assistant-panel[data-layout="drawer"]:is([data-side="open"]) .assistant-side, ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side:not([data-info="info"]) { display: flex; }
  /* The column's tabs (.zt): 信息, then the three lists with their counts, words on the column's own ground; the chosen one is a
     white pill. ← → move between them. */
  ${ASSIST} .info-tabs { flex: none; display: flex; gap: 2px; margin: -2px 0 -2px; white-space: nowrap; }
  ${ASSIST} .info-tab { flex: 1 1 auto; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; padding: 0 6px; border: 0; border-radius: 8px; background: none; color: var(--muted); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .info-tab > em { font-style: normal; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--faint); }
  ${ASSIST} .info-tab[aria-selected="true"] > em { color: var(--muted); }
  ${ASSIST} .info-tab:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .info-tab[data-arrived] { animation: craft-done var(--dur-move) var(--ease-quint); }
  /* Too narrow for four names: only the chosen tab keeps its name; the others are their mark and count. */
  @container info-col (max-width: 300px) { ${ASSIST} .info-tab:not([aria-selected="true"]):not([data-info-tab="info"]) > span:not(.work-dg) { display: none; } }
  /* 信息: what is asked of you, how it stands, then what the words carry — in that order, always. */
  ${ASSIST} .info-pane { flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 8px; margin: 0 -12px -12px; padding: 1px 12px 12px; }
  ${ASSIST} .info-pane > * { flex: none; }
  ${ASSIST} .assistant-side:is(:not([data-info="info"]), [data-details]) .info-pane { display: none; }
  ${ASSIST} .assistant-event-card[hidden] { display: none; }
  /* 完成条件: what the person may write as done, on the column's ground like 上下文 under it. */
  ${ASSIST} .info-done-when { padding: 4px 12px 0; }
  ${ASSIST} .info-done-when[hidden] { display: none; }
  ${ASSIST} .info-done-when > label { display: block; margin: 0 0 5px; color: var(--muted); font-size: 12px; font-weight: 600; line-height: 16px; }
  ${ASSIST} .info-done-when > .mw-textarea { --fit-max: 200px; width: 100%; min-height: 0; padding: 8px 10px; font-size: 13px; line-height: 20px; resize: none; }
  /* The board's own first line while there are such words: them, how far it is, and what holds it up. It leads back to where they are written. */
  ${ASSIST} .assistant-board-done-when {
    display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; width: 100%; margin: 0 0 10px; padding: 0 0 12px; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--muted); font: inherit; font-size: 12px; line-height: 18px; text-align: start; cursor: pointer;
    > :is(.assistant-board-done-when__words, .assistant-board-done-when__note, .mw-progress) { grid-column: 1 / -1; }
    > .assistant-board-done-when__words { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--ink); font-size: 13px; line-height: 20px; white-space: pre-line; overflow-wrap: anywhere; }
    > .mw-progress { margin-top: 6px; }
    > .assistant-board-done-when__note { margin-top: 4px; }
    &[data-state="stalled"] > .assistant-board-done-when__note { color: var(--ink); }
    &:hover > .assistant-board-done-when__words { text-decoration: underline; text-decoration-color: var(--line-strong, var(--line)); text-underline-offset: 3px; }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; border-radius: var(--r-tag); }
  }
  /* 上下文 (.zc.ctx): four quiet rows on the column's ground — the name, then its value at the right. */
  ${ASSIST} .info-context { padding: 4px 12px 0; }
  ${ASSIST} .info-context > h4 { margin: 0 0 5px; color: var(--muted); font-size: 12px; font-weight: 600; line-height: 16px; }
  ${ASSIST} .info-context > dl { margin: 0; }
  ${ASSIST} .info-context-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 25px; font-size: 13px; }
  ${ASSIST} .info-context-row[hidden] { display: none; }
  ${ASSIST} .info-context-row > dt { flex: none; color: var(--muted); }
  ${ASSIST} .info-context-row > dd { min-width: 0; margin: 0; overflow: hidden; color: var(--ink); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .info-context-row[data-context-role] > dd { display: flex; align-items: center; gap: 8px; }
  ${ASSIST} [data-context-role] > dd > span { display: flex; flex: none; }
  ${ASSIST} [data-context-role] > dd > span:first-child { display: block; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  /* 「⋯ › 详情」: the rest of what is known about the work, in the column's place, with the way back. */
  ${ASSIST} .info-details { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; border-radius: 12px; background: var(--popover); box-shadow: 0 0 0 1px var(--line), var(--shadow-raised, var(--lift-1)); overflow: hidden; }
  ${ASSIST} .info-details[hidden] { display: none; }
  ${ASSIST} .info-details-head { flex: none; display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 8px 0 6px; border-bottom: 1px solid var(--line); }
  ${ASSIST} .info-details-head > strong { color: var(--ink); font-size: 13px; }
  ${ASSIST} .info-details-body { flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 12px; padding: 12px; }
  ${ASSIST} .info-details-body > * { flex: none; }
  ${ASSIST} .info-details-body > .assistant-summary { padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
  ${ASSIST} .info-details-body > .assistant-summary > .mw-btn { align-self: flex-start; }
  ${ASSIST} .assistant-side[data-details] > .work-lists { display: none; }
  /* On a phone the column lies over the conversation with what is asked and how it stands only. */
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side[data-info="info"] > .info-tabs, ${ASSIST} .assistant-panel[data-layout="drawer"] .info-pane > .info-context { display: none; }
  /* The conversation's top line, shown only while the side pane is out of sight and something needs a hand. */
  ${ASSIST} .assistant-strip { flex: none; display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 6px 10px 6px 12px; background: var(--paper); box-shadow: inset 0 -1px 0 var(--line); }
  ${ASSIST} .assistant-strip[hidden] { display: none; }
  ${ASSIST} .assistant-strip[data-tone="waiting"] { background: color-mix(in srgb, var(--tone-attention) 11%, var(--paper)); }
  ${ASSIST} .assistant-strip[data-tone="running"] { background: color-mix(in srgb, var(--tone-done) 8%, var(--paper)); }
  ${ASSIST} .assistant-strip .assistant-state { flex: none; }
  ${ASSIST} .assistant-strip-now { flex: 1; min-width: 0; overflow: hidden; color: var(--ink-soft); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-strip-actions { flex: none; display: flex; align-items: center; gap: 4px; }
`;

/** The finish layer, second part: the resident Assistant panel (overview, steps, materials, the conversation, its choosers) up to the phone bar. */
const CRAFT_ASSISTANT_STYLES = `  /* 概况: the state, what it is doing now, where it belongs, who carries it, and what can be done to it now. */
  ${ASSIST} {
    & .assistant-summary { display: flex; flex-direction: column; gap: 2px; }
    & .assistant-summary-state { margin: 0; }
    & .assistant-summary-state:has(.assistant-state:empty) { display: none; }
    & .assistant-summary-title { margin: 0; color: var(--ink); font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
    & .assistant-summary-now { margin: 2px 0 0; color: var(--ink-soft); overflow-wrap: anywhere; }
    & .assistant-summary-now[hidden] { display: none; }
    & .assistant-summary-meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: 6px 10px; margin: 10px 0 0; }
    & .assistant-summary-meta:empty { display: none; }
    & .assistant-summary-meta dt { color: var(--muted); }
    & .assistant-summary-meta dd { margin: 0; min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
    & .assistant-summary-top { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-height: 22px; margin-bottom: 2px; }
    & .assistant-summary-top:not(:has(.assistant-state:not(:empty), .assistant-control:not([hidden]))) { display: none; }
    & .assistant-summary-controls { display: flex; flex-wrap: wrap; gap: 2px; margin-left: auto; }
    & .assistant-control { height: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer;
      transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
    & .assistant-control[hidden] { display: none; }
    & .assistant-control:hover { background: var(--nav-hover); color: var(--ink); }
    & .assistant-control--stop:hover { color: var(--danger); }
    & .assistant-control[data-assistant-control="resume"] { background: var(--ink); color: var(--paper); }
    & .assistant-control:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
    /* The work's state retains its label beside the shared ring. */
    & :is(.assistant-summary, .assistant-strip) .assistant-state { display: inline-flex; align-items: center; gap: 6px; padding: 1px 8px 1px 7px; border-radius: 999px; background: var(--wash); color: var(--ink-soft); font-size: 11px; line-height: 18px; white-space: nowrap; }
    & :is(.assistant-summary, .assistant-strip) .assistant-state:is([data-state="waiting-input"], [data-state="waiting-review"], [data-state="needs-check"]) { background: color-mix(in srgb, var(--tone-attention) 13%, transparent); color: var(--ink); }
    /* One row of equal parts, however many choices: five Coding modes fit the side pane without wrapping. */
    & .assistant-segmented { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; padding: 2px; border-radius: 8px; background: var(--wash); }
    & .assistant-segment { min-width: 0; height: 28px; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
    & .assistant-segment:hover:not(:disabled) { color: var(--ink); }
    & .assistant-segment[aria-pressed="true"] { background: var(--paper); color: var(--ink); box-shadow: 0 0 0 1px var(--line); }
    & .assistant-segment:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
    & .assistant-summary-meta .mw-select-picker { width: 100%; min-width: 0; }
    & .assistant-summary-meta :is(select.mw-select, .mw-select-picker__trigger) { width: 100%; min-width: 0; height: 28px; min-height: 28px; font-size: 12px; }
    /* 路径 · 材料 · 成果: each a heading, small groups, and one line per thing with what can be done to it. */
    & .assistant-block[hidden] { display: none; }
    & .assistant-block-head { display: flex; align-items: center; gap: 6px; width: 100%; margin: 0; padding: 12px 0 4px; border: 0; border-radius: 0; background: transparent; box-shadow: inset 0 1px 0 var(--line); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
    & .assistant-block-head:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    & .assistant-block-chevron { flex: none; display: inline-grid; place-items: center; width: 12px; height: 12px; color: var(--muted); }
    & .assistant-block-chevron::before { content: "›"; font-size: 13px; line-height: 1; transform: rotate(90deg); transition: transform var(--dur-move) var(--ease-quint); }
    & .assistant-block-head[aria-expanded="false"] .assistant-block-chevron::before { transform: none; }
    & .assistant-block-head:hover .assistant-block-chevron { color: var(--ink); }
    & .assistant-block:not([hidden], .assistant-block--usage) { display: block; }
    & .assistant-block > .mw-collapsible { padding-top: 0; }
    & .assistant-block-head { list-style: none; }
    & .assistant-block-head::-webkit-details-marker { display: none; }
    & .assistant-block-title { color: var(--ink); font-size: 12px; font-weight: 600; }
    & .assistant-block-sub { margin: 8px 0 2px; color: var(--faint); font-size: 11px; }
    /* The name opens what it names, and its target is the whole row; the row's own actions sit above it. */
    & .assistant-side-action { flex: none; height: 28px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 5px; background: transparent; color: var(--accent-strong, var(--ink)); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
    & .assistant-side-action:hover:not(:disabled) { background: var(--nav-active); }
    & .assistant-side-action { transition: background-color var(--dur-hover) var(--ease-quint), opacity var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
    & .assistant-side-action[aria-busy="true"] { color: var(--muted); cursor: progress; }
    /* Stop, take back and cancel wait for the pointer or keyboard to reach the row; touch screens always show them. */
    & .assistant-side-action.is-quiet { opacity: 0; }
    & :is(.assistant-item, .assistant-subtask):is(:hover, :focus-within) .assistant-side-action.is-quiet { opacity: 1; }
    @media (hover: none) { & .assistant-side-action.is-quiet { opacity: 1; } }
    & .assistant-side-action:disabled { color: var(--muted); cursor: default; }
    & .assistant-side-action:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
    & .assistant-block--usage[hidden] { display: none; }
    & .assistant-usage > summary { display: flex; align-items: center; gap: 6px; padding-top: 12px; box-shadow: inset 0 1px 0 var(--line); color: var(--muted); list-style: none; cursor: pointer; }
    & .assistant-usage > summary::-webkit-details-marker { display: none; }
    & .assistant-usage > summary::before { content: "›"; display: inline-grid; place-items: center; width: 12px; font-size: 13px; line-height: 1; transition: transform var(--dur-move) var(--ease-quint); }
    & .assistant-usage[open] > summary::before { transform: rotate(90deg); }
    & .assistant-usage > summary:hover { color: var(--ink); }
    & .assistant-usage > summary:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    & .assistant-round-executor { margin: 0 0 4px; font-size: 11px; color: var(--muted); }

    /* The side pane speaks in shapes, not only lines: the overview is a card toned by the state; what waits on you are
       cards with their buttons; the path is a line with markers; materials drop into a zone and sit as tiles; results are
       cards you open or take back. Colour only says state: amber waits on you, green is done, copper is a suggestion. */
    & .assistant-summary { padding: 12px; border-radius: 12px; background: var(--wash); transition: background-color var(--dur-move) var(--ease-quint); }
    & .assistant-summary[data-tone="waiting"] { background: color-mix(in srgb, var(--tone-attention) 11%, var(--paper)); }
    & .assistant-summary[data-tone="running"] { background: color-mix(in srgb, var(--tone-done) 8%, var(--paper)); }
    & .assistant-summary[data-tone="failed"] { background: color-mix(in srgb, var(--tone-blocked) 8%, var(--paper)); }
    & :is(.assistant-summary, .assistant-strip) .assistant-state { background: var(--paper); }
    & .assistant-summary .assistant-summary-meta { margin-top: 12px; padding-top: 10px; box-shadow: inset 0 1px 0 color-mix(in srgb, var(--ink) 8%, transparent); }
    & .assistant-glyph-icon { display: inline-grid; place-items: center; flex: none; }
    & .assistant-glyph-icon svg { width: 15px; height: 15px; }
    & .assistant-glyph { flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--wash); color: var(--ink-soft); }
    & .assistant-glyph.is-attention { background: color-mix(in srgb, var(--tone-attention) 15%, transparent); color: var(--tone-attention); }
    & .assistant-glyph.is-done { background: color-mix(in srgb, var(--tone-done) 14%, transparent); color: var(--tone-done); }
    & .assistant-glyph.is-suggest { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
    & .assistant-glyph.is-blocked { background: color-mix(in srgb, var(--tone-blocked) 12%, transparent); color: var(--tone-blocked); }
    /* Block headings carry a glyph and a badge; the one that waits on you does not fold. */
    & .assistant-block-head .assistant-glyph-icon { color: var(--muted); }
    & .assistant-block-head.is-fixed { cursor: default; }
    & .assistant-block-head.is-fixed .assistant-glyph-icon { color: var(--tone-attention); }
    & .assistant-block-badge { margin-left: auto; padding: 0 8px; border-radius: 999px; background: var(--wash); color: var(--muted); font-size: 11px; font-weight: 400; line-height: 18px; white-space: nowrap; }
    & .assistant-block-badge.is-attention { background: color-mix(in srgb, var(--tone-attention) 15%, transparent); color: var(--tone-attention); }
    & .assistant-block--attention .assistant-block-head { box-shadow: none; padding-top: 2px; }
    /* The fold is a grid item and a grid: min-width 0 and a minmax(0, 1fr) column keep one long unwrapped card title from widening it past the side panel, where its actions slid under the thread. */
    & .assistant-block-body { min-height: 0; min-width: 0; grid-template-columns: minmax(0, 1fr); overflow: clip; overflow-clip-margin: 6px; } & .assistant-block-body::before { /* the space under the head is content, so the row clips it as it folds; nothing but the row moves */ content: ""; display: block; height: 6px; }
    & .assistant-group-list { display: flex; flex-direction: column; gap: 10px; }
    & .assistant-group > .assistant-block-sub { margin: 0 0 6px; }
    /* Cards: glyph, title and one line; the title opens it and the whole card is its target; actions sit above that. */
    & .assistant-stack { display: flex; flex-direction: column; gap: 6px; }
    & .assistant-item { position: relative; display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; background: var(--paper); box-shadow: 0 0 0 1px var(--line);
      transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint); }
    & .assistant-item.is-openable:hover { background: var(--nav-hover); box-shadow: 0 0 0 1px var(--line-strong); }
    & .assistant-item.is-openable:active { background: var(--nav-active); }
    & .assistant-item-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    & .assistant-item-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1.45; }
    & button.assistant-item-title { padding: 0; border: 0; background: transparent; font: inherit; font-size: 12px; font-weight: 500; text-align: left; cursor: pointer; }
    & button.assistant-item-title::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
    & button.assistant-item-title:focus-visible { outline: none; }
    & :is(.assistant-item, .assistant-tile):has(> button.assistant-item-title:focus-visible, .assistant-item-text > button.assistant-item-title:focus-visible) { outline: var(--focus-stroke); outline-offset: 1px; }
    /* A result that can be picked up (W3-A3b): the card picks it, only its title opens it; picked, it is in hand. */
    & .assistant-item[role="group"] { cursor: pointer; }
    & .assistant-item[role="group"] button.assistant-item-title::after { content: none; }
    & .assistant-item[role="group"] button.assistant-item-title:hover { text-decoration: underline; }
    & .assistant-item[role="group"]:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
    & .assistant-item[aria-current="true"] { background: var(--accent-soft); box-shadow: 0 0 0 1px var(--accent); }
    & .assistant-item-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 11px; }
    & .assistant-item-sub.is-attention { color: var(--tone-attention); }
    & .assistant-item-sub.is-blocked { color: var(--tone-blocked, var(--danger)); }
    & .assistant-item-actions { position: relative; z-index: 1; flex: none; display: flex; align-items: center; gap: 4px; }
    & .assistant-item.is-done .assistant-item-title { color: var(--muted); font-weight: 400; text-decoration: line-through; }
    & .assistant-item.is-done .assistant-glyph { opacity: .6; }
    /* A card that waits on you: its words wrap, its buttons sit under them, and its edge is amber. */
    & .assistant-item--ask { flex-wrap: wrap; align-items: flex-start; box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention) 38%, var(--line)); }
    & .assistant-item--ask:has(.assistant-glyph.is-suggest) { box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 32%, var(--line)); }
    & .assistant-item--ask :is(.assistant-item-title, .assistant-item-sub) { white-space: normal; overflow-wrap: anywhere; }
    & .assistant-item--ask .assistant-item-actions { flex-basis: 100%; padding-left: 38px; }
    /* Buttons on cards: primary is graphite, secondary a quiet outline, both with the shared press. */
    & .assistant-side-action { display: inline-flex; align-items: center; gap: 4px; }
    & .assistant-side-action .assistant-glyph-icon svg { width: 13px; height: 13px; }
    & .assistant-side-action:is(.is-primary, .is-secondary) { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 12px; }
    & .assistant-side-action.is-primary { background: var(--ink); color: var(--paper); }
    & .assistant-side-action.is-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 86%, var(--paper)); }
    & .assistant-side-action.is-secondary { background: var(--paper); color: var(--ink); box-shadow: 0 0 0 1px var(--line-strong); }
    & .assistant-side-action.is-secondary:hover:not(:disabled) { background: var(--nav-hover); }
    /* 路径: a vertical line; each step a marker on it — a glyph, or how many sub-tasks are done. */
    & .assistant-timeline { position: relative; display: flex; flex-direction: column; gap: 14px; margin: 0; padding: 0 0 0 28px; list-style: none; }
    & .assistant-timeline::before { content: ""; position: absolute; left: 10px; top: 12px; bottom: 12px; width: 1.5px; border-radius: 1px; background: var(--line-strong); }
    & .assistant-step { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
    & .assistant-step-marker { position: absolute; left: -28px; top: -1px; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--paper);
      box-shadow: 0 0 0 1.5px var(--line-strong); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    & .assistant-step-marker .assistant-glyph-icon svg { width: 12px; height: 12px; }
    & .assistant-step-marker.is-attention { box-shadow: 0 0 0 1.5px var(--tone-attention); color: var(--tone-attention); }
    & .assistant-step-marker.is-done { background: var(--tone-done); box-shadow: none; color: var(--paper); }
    & .assistant-step-marker.is-later { box-shadow: none; outline: 1.5px dashed var(--line-strong); outline-offset: -1.5px; }
    & .assistant-step-label { margin: 2px 0 0; color: var(--muted); font-size: 11px; line-height: 18px; }
    & .assistant-progress { display: block; height: 4px; border-radius: 2px; background: var(--wash); overflow: hidden; }
    & .assistant-progress > span { display: block; height: 100%; border-radius: inherit; background: var(--tone-done); }
    & .assistant-subtask { position: relative; display: flex; align-items: center; gap: 8px; min-height: 28px; margin: 0 -6px; padding: 2px 6px; border-radius: 8px; transition: background-color var(--dur-hover) var(--ease-quint); }
    & .assistant-subtask:hover { background: var(--nav-hover); }
    & .assistant-subtask.is-attention { background: color-mix(in srgb, var(--tone-attention) 9%, transparent); }
    & .assistant-subtask-mark { flex: none; display: inline-grid; place-items: center; width: 16px; color: var(--muted); }
    & .assistant-subtask-mark.is-done { color: var(--tone-done); }
    & .assistant-subtask-mark.is-attention { color: var(--tone-attention); }
    & .assistant-subtask-mark.is-blocked { color: var(--tone-blocked); }
    & .assistant-subtask-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
    & .assistant-subtask-name::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
    & .assistant-subtask-name:focus-visible { outline: none; }
    & .assistant-subtask:has(> .assistant-subtask-name:focus-visible) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
    & .assistant-subtask-state { flex: none; color: var(--muted); font-size: 11px; }
    & .assistant-subtask.is-attention .assistant-subtask-state { color: var(--tone-attention); }
    & .assistant-subtask .assistant-side-action { position: relative; z-index: 1; }
    /* 步骤: a checklist on the path; the step in hand reads stronger, one set aside is struck through. */
    & span.assistant-subtask-name { cursor: default; }
    /* The memories an answer was given, folded under it like its steps. */
    & .assistant-memory { display: flex; align-items: baseline; gap: 6px; }
    & .assistant-memory-scope { flex: none; padding: 0 5px; border-radius: 5px; box-shadow: 0 0 0 1px var(--line); color: var(--muted); font-size: 11px; line-height: 17px; }
    & .assistant-memory-open { min-width: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: start; overflow-wrap: anywhere; cursor: pointer; }
    & .assistant-memory-open:hover { text-decoration: underline; text-underline-offset: 3px; }
    & .assistant-memory-omitted { margin: 6px 0 0 12px; color: var(--faint); font-size: 11px; }
    & .assistant-subtask:is(:hover, :focus-within) .assistant-side-action.is-quiet { opacity: 1; }
    /* 材料: the next Send's things in a zone files can be dropped on; what was used, as tiles two to a row. */
    & .assistant-drop { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px dashed var(--line-strong); border-radius: 10px;
      transition: border-color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
    & .assistant-drop[data-dropping] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
    & .assistant-drop-label { margin: 0; color: var(--faint); font-size: 11px; }
    & .assistant-drop-hint { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; }
    & .assistant-drop-hint > span:not(.assistant-glyph-icon) { flex: 1; min-width: 0; }
    & .assistant-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
    & .assistant-tile { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; min-width: 0; padding: 8px; border-radius: 10px; box-shadow: 0 0 0 1px var(--line);
      transition: background-color var(--dur-hover) var(--ease-quint); }
    & .assistant-tile > :is(.assistant-item-title, .assistant-item-sub) { max-width: 100%; }
    & .assistant-tile.is-openable:hover { background: var(--nav-hover); }
    & .assistant-tile.is-attention { box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention) 38%, var(--line)); }
    /* The conversation reads like a document: headings, lists (nested, checklists), tables, quotes, rules and links from
       Markdown, code with its language, length, colours and a copy button. Nothing a model wrote becomes markup. */
    /* A heading is never smaller than the words under it: each level is set from the text's own size, so a wider reading
       column that sets larger words gets larger headings with them. The space above is what sets a part apart. */
    & .assistant-rich :is(h3, h4, h5) { margin: 18px 0 6px; color: var(--ink); line-height: 1.4; font-weight: 600; }
    & .assistant-rich > :first-child { margin-top: 0; }
    & .assistant-rich h3 { font-size: calc(1em + 3px); }
    & .assistant-rich h4 { font-size: calc(1em + 1px); }
    & .assistant-rich h5 { font-size: 1em; color: var(--ink-soft); }
    & .assistant-rich :is(strong, b) { font-weight: 600; }
    & .assistant-rich :is(ul, ol) :is(ul, ol) { margin: 2px 0 2px; }
    & .assistant-rich li + li { margin-top: 2px; }
    & .assistant-rich li::marker { color: var(--muted); }
    & .assistant-rich .assistant-task { position: relative; list-style: none; margin-left: -18px; padding-left: 20px; }
    & .assistant-task-box { position: absolute; left: 0; top: 0.36em; width: 12px; height: 12px; border-radius: 3px; box-shadow: inset 0 0 0 1.5px var(--line-strong); }
    & .assistant-task.is-done { color: var(--muted); }
    & .assistant-task.is-done .assistant-task-box { background: var(--tone-done); box-shadow: none; }
    & .assistant-task.is-done .assistant-task-box::after { content: ""; position: absolute; left: 4px; top: 1.5px; width: 3px; height: 6px; border: solid var(--paper); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
    & .assistant-task > ul, & .assistant-task > ol { color: var(--ink); }
    & .assistant-rich blockquote { margin: 0 0 8px; padding: 6px 12px; border-radius: 8px; background: var(--wash); color: var(--ink-soft); }
    & .assistant-rich blockquote > :last-child { margin-bottom: 0; }
    & .assistant-rich hr { height: 1px; margin: 12px 0; border: 0; background: var(--line); }
    & .assistant-rich s { color: var(--muted); }
    & .assistant-link { color: var(--accent-strong); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--accent) 40%, transparent); text-underline-offset: 2px; overflow-wrap: anywhere; }
    & .assistant-link:hover { text-decoration-color: currentColor; }
    & .assistant-inline-object { display: inline-flex; align-items: center; gap: 4px; margin: 0 1px; padding: 0 6px; border: 0; border-radius: 6px; background: var(--wash); color: var(--ink); font: inherit;
      line-height: 1.5; vertical-align: baseline; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
    & .assistant-inline-object:hover { background: var(--nav-active); }
    & .assistant-inline-object:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
    & .assistant-inline-object svg { width: 13px; height: 13px; color: var(--muted); }
    & .assistant-table { max-width: 100%; margin: 0 0 10px; overflow-x: auto; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); }
    & .assistant-table table { width: 100%; border-collapse: collapse; font-size: 12px; }
    & .assistant-table :is(th, td) { padding: 6px 10px; text-align: left; vertical-align: top; box-shadow: inset 0 -1px 0 var(--line); }
    & .assistant-table th { background: var(--wash); color: var(--ink); font-weight: 600; white-space: nowrap; }
    & .assistant-table tr:last-child td { box-shadow: none; }
    & .assistant-code { position: relative; margin: 0 0 10px; overflow: hidden; border-radius: 10px; box-shadow: 0 0 0 1px var(--line); background: var(--wash); }
    & .assistant-code-head { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 6px 0 12px; box-shadow: inset 0 -1px 0 var(--line); color: var(--muted); font-size: 11px; }
    & .assistant-code-lang { color: var(--ink-soft); font-weight: 500; }
    & .assistant-code-lines { margin-right: auto; }
    & .assistant-code-copy, & .assistant-code-more { position: relative; height: 22px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer;
      transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
    & :is(.assistant-code-copy, .assistant-code-more):hover { background: var(--nav-hover); color: var(--ink); }
    & .assistant-code-copy[data-copy=done] { color: var(--tone-done); }
    & .assistant-rich .assistant-code pre, & .assistant-code pre { margin: 0; padding: 10px 12px; border-radius: 0; background: transparent; overflow: auto; font-size: 12px; line-height: 1.55; tab-size: var(--code-tab, 4); }
    & .assistant-code[data-folded] pre { max-height: 300px; overflow: hidden; }
    & .assistant-code-more { display: block; width: 100%; height: 28px; border-radius: 0; box-shadow: inset 0 1px 0 var(--line); }
    /* Cards: one shape for every moment that asks something of you — a kicker saying what kind, a badge saying what act,
       the title, the body, the buttons, and a line on what happens when you press them. */
    & .assistant-card { gap: 10px; padding: 12px 14px; border-radius: 12px; background: var(--paper); }
    & .assistant-card-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
    & .assistant-card-kicker { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; font-weight: 500; }
    & .assistant-card-kicker .assistant-glyph-icon svg { width: 14px; height: 14px; }
    & .assistant-card-kicker.is-attention { color: var(--tone-attention); }
    & .assistant-card-kicker.is-blocked { color: var(--tone-blocked, var(--danger)); }
    & .assistant-card-badge { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; padding: 0 8px; border-radius: 999px; background: var(--wash); color: var(--ink-soft); font-size: 11px; line-height: 20px; white-space: nowrap; }
    & .assistant-card-badge .assistant-glyph-icon svg { width: 12px; height: 12px; }
    & .assistant-card .assistant-card-title { color: var(--ink); font-size: 13px; font-weight: 600; line-height: 1.45; }
    & .assistant-card-hint { margin: -2px 0 0; color: var(--faint); font-size: 11px; }
    & .assistant-card:has(.assistant-card-kicker.is-attention) { box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention) 40%, var(--line)); }
    & .assistant-field-label { margin: 0 0 4px; color: var(--muted); font-size: 11px; }
    & .assistant-field-code .assistant-code { margin: 0; }
    & .assistant-problem .assistant-card-kicker { margin-bottom: -2px; }
    /* What a message carried: chips with their kind; an object opens where it lives. */
    & .assistant-side[data-handoff] > :not(.assistant-handoff) { display: none; }
    & .assistant-handoff-end { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--muted); font-size: 12px; }
    & :is(.assistant-handoff, .assistant-handoff-carried, .assistant-handoff-checks) { width: 100%; min-width: 0; padding: 14px; border-radius: 12px; background: var(--wash); font-size: 13px; color: var(--ink); line-height: 1.55; }
    & .assistant-side > .assistant-handoff { display: flex; flex-direction: column; min-height: 0; gap: 8px; padding: 4px; background: transparent; }
    & .assistant-side .assistant-handoff-choices { overflow-y: auto; overscroll-behavior: contain; }
    & .assistant-side .assistant-handoff-fixed { margin-block: 8px; padding-bottom: 8px; }
    & .assistant-side .assistant-handoff-rows { margin: 0; }
    & .assistant-handoff-checks[data-pending] { background: color-mix(in srgb, var(--tone-attention) 10%, var(--paper)); }
    & .assistant-handoff-note { margin: 4px 0 0; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
    & .assistant-handoff-operation { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: 12px; margin-top: 10px; }
    & .assistant-handoff-operation small { grid-column: 1 / -1; }
    & .assistant-handoff-operation small:empty { display: none; }
    & .assistant-handoff-result { font-size: 12px; color: var(--muted); }
    & .assistant-panel[data-layout="drawer"] .assistant-handoff-operation button { min-height: var(--compact-h); }
    & .assistant-handoff-fixed { display: grid; gap: 6px; margin: 12px 0; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
    & .assistant-handoff-rows { margin: 12px 0; }
    & .assistant-handoff-rows label { display: flex; align-items: baseline; gap: 8px; min-height: 36px; padding-block: 6px; cursor: pointer; }
    & .assistant-handoff-rows label:has(:not(:checked).mw-check) { color: var(--muted); }
    & .assistant-handoff-text { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
    & .assistant-handoff-text small { color: var(--muted); margin-inline-end: 8px; font-size: 12px; }
    & .assistant-handoff-carried summary { cursor: pointer; font-weight: 600; }
    & .assistant-handoff-carried .assistant-handoff-text { margin-top: 6px; }
    & .assistant-panel[data-layout="drawer"] .assistant-handoff-rows label { min-height: 44px; }
    & .assistant-folder-form, & .assistant-folder-list { display: grid; gap: 8px; min-width: 0; }
    /* Show a few rows without pushing the question or its actions out of a phone-sized conversation. */
    & .assistant-folder-list { max-height: min(180px, 24dvh); overflow-y: auto; overscroll-behavior: contain; gap: 2px; }
    & .assistant-folder-list input { flex: none; }
    & .assistant-folder-form { align-self: stretch; }
    & .assistant-panel[data-layout="drawer"] .assistant-handoff-end:has(.assistant-handoff) { padding-bottom: 24px; }
    & .assistant-folder-list label { display: flex; min-height: 40px; gap: 8px; align-items: center; padding: 6px 8px; border-radius: 8px; cursor: pointer; }
    & .assistant-folder-list label:has(:checked) { background: var(--nav-active); }
    & .assistant-folder-list label:has(:disabled) { color: var(--muted); cursor: default; }
    & .assistant-folder-list span { flex: 1; overflow-wrap: anywhere; }
    & .assistant-folder-list small, & .assistant-folder-receipt { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
    & .assistant-put-in { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; padding: 6px 8px 6px 12px; border-radius: 12px; background: var(--surface-soft); }
    & .assistant-put-in > .mw-note { flex: 1 1 12em; min-width: 0; margin: 0; overflow-wrap: anywhere; } & .assistant-put-in > .mw-btn { margin-left: auto; }
    & .assistant-folder-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
    & .assistant-attachments { justify-self: end; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; max-width: 85%; margin-top: -4px; }
    & [data-copy-words] :is(.mw-citation, .assistant-code-head, .assistant-code-more) { display: none; }
    & .assistant-attachment { display: inline-flex; align-items: center; gap: 5px; max-width: 220px; height: 24px; padding: 0 8px; border: 0; border-radius: 7px; background: var(--wash); color: var(--ink-soft); font: inherit; font-size: 11px; }
    & button.assistant-attachment { cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
    & button.assistant-attachment:hover { background: var(--nav-active); color: var(--ink); }
    & .assistant-attachment .assistant-glyph-icon svg { width: 13px; height: 13px; }
    & .assistant-attachment-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* What became of it, after its name: the name gives way first. */
    & .assistant-attachment[data-use] { max-width: min(320px, 100%); }
    & .assistant-attachment-use { flex: none; padding-left: 6px; border-left: 1px solid var(--line); color: var(--muted); }
    & .assistant-attachment[data-use="unopened"] .assistant-attachment-use { color: var(--ink-soft); font-weight: 500; }
    & .assistant-attachment-pair { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; }
    & .assistant-attachment-pair > .assistant-attachment { flex: 0 1 auto; min-width: 0; }
    & .assistant-attachment-again { flex: none; min-height: 24px; padding: 0 4px; font-size: 11px; }
    & .assistant-attachment.is-draft { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone-attention) 40%, transparent); }
    & .assistant-attachment.is-expired { color: var(--muted); text-decoration: line-through; text-decoration-color: color-mix(in srgb, currentColor 50%, transparent); }
    /* Each step of the process with the glyph of what it did; one still running turns. */
    & .assistant-activity { display: flex; align-items: center; gap: 6px; }
    & .assistant-activity .assistant-glyph-icon svg { width: 13px; height: 13px; }
    /* Pressing gives a little everywhere in the panel, the same 130ms spring as the bar. */
    & :is(.assistant-side-action, .assistant-segment, .assistant-head .dock-window-action, .assistant-control, .assistant-start, .assistant-copy):active:not(:disabled) { transform: scale(.94); }
    & .assistant-head .dock-window-action { transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-spring); }
    & .info-tab:active { transform: scale(.98); }
    & .assistant-segment { transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  }
  /* Moving between works: the new work's content arrives; a drawer slides from its edge; the list grows from its button. */
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side { animation: assistant-drawer var(--dur-move) var(--ease-quint); }
  @keyframes assistant-drawer { from { opacity: .6; transform: translateX(16px); } to { opacity: 1; transform: none; } }
  ${ASSIST} .assistant-works:not([hidden]) { transform-origin: top right; animation: craft-drop var(--dur-move) var(--ease-quint); }
  ${ASSIST} :is(.assistant-thread > .assistant-card, .assistant-thread > .assistant-problem, .assistant-round > .assistant-msg, .assistant-round > .assistant-card) { animation: craft-rise var(--dur-move) var(--ease-quint); }
  /* “Go to it” marks what it took you to for a moment. */
  ${ASSIST} [data-flash] { outline: 2px solid transparent; outline-offset: 3px; animation: assistant-flash var(--dur-moment) var(--ease-quint); }
  @keyframes assistant-flash { 0%, 45% { outline-color: var(--accent); } 100% { outline-color: transparent; } }
  @keyframes assistant-bump { 0% { transform: scale(.82); } 60% { transform: scale(1.08); } 100% { transform: none; } }
  /* Keep the way back below the scrollport. A receipt at the bottom must remain clickable. */
  ${ASSIST} {
    & .assistant-jump { flex: none; align-self: center; margin-bottom: 12px; height: 28px; padding: 0 14px; border: 0; border-radius: 999px; background: var(--ink); color: var(--paper); box-shadow: var(--lift-2);
      font: inherit; font-size: 12px; cursor: pointer; animation: craft-rise-from-bar var(--dur-move) var(--ease-quint); transition: transform var(--dur-press) var(--ease-quint); }
    & .assistant-jump[hidden] { display: none; }
    & .assistant-jump:active { transform: scale(.95); }
    & .assistant-jump:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    /* A new work starts from this page's starting points or goes back to a recent work. */
    & .assistant-empty-list { display: flex; flex-direction: column; gap: 4px; max-width: 520px; margin-top: 14px; }
    & .assistant-empty-list:empty { display: none; }
    & .assistant-event-hint { margin: 0; color: var(--ink-soft); }
    & .assistant-event-hint[hidden] { display: none; }
    & .assistant-empty-title { margin: 10px 0 2px; color: var(--faint); font-size: 11px; }
    & .assistant-empty-title:first-child { margin-top: 0; }
    & .assistant-start { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 6px 12px; border: 0; border-radius: 10px; background: var(--wash); color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer;
      transition: background-color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
    & .assistant-start:hover { background: var(--nav-active); }
    & .assistant-start:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
    & .assistant-start-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    & .assistant-start-state { flex: none; color: var(--muted); font-size: 12px; }
    & .assistant-empty-list > :nth-child(-n + 4 of .assistant-start) {
      animation: craft-rise var(--dur-move) var(--ease-quint) both;
      &:nth-child(2 of .assistant-start) { animation-delay: var(--dur-stagger); }
      &:nth-child(3 of .assistant-start) { animation-delay: calc(var(--dur-stagger) * 2); }
      &:nth-child(4 of .assistant-start) { animation-delay: calc(var(--dur-stagger) * 3); }
    }
    & .assistant-empty-hint { margin: 12px 0 0; color: var(--faint); font-size: 12px; }
    /* The reply copy action: shown on hover or keyboard focus, always visible on touch. */
    & .assistant-copy { color: var(--muted);
      opacity: 0; transition: opacity var(--dur-stagger) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
    /* BL-127: the small copy keys keep their size; what can be pressed is 28px tall. */
    & :is(.assistant-code-copy, .assistant-code-more)::after { content: ""; position: absolute; inset: -3px 0; }
    & .assistant-round:hover .assistant-copy { opacity: 1; transition-duration: var(--dur-hover), var(--dur-hover), var(--dur-press); transition-delay: 100ms, 0ms, 0ms; }
    & .assistant-round :is(.assistant-copy:focus-visible, .assistant-copy[data-copy]) { opacity: 1; transition-delay: 0ms; }
    & .assistant-copy:hover { background: var(--nav-hover); color: var(--ink); }
    & .assistant-copy[data-copy=done] { color: var(--hue-green-fill); }
    & .assistant-reply-keys { display: flex; gap: 4px; }
    @media (hover: none) { & .assistant-copy { opacity: 1; } }
    /* With a pointer the keys of a reply take no place in the column: they come up over the end of the words they copy. */
    @media (hover: hover) {
      & .assistant-round > .assistant-reply-keys { grid-column: 1 / -1; position: relative; justify-self: end; align-self: start; height: 0; margin-top: -8px; pointer-events: none; }
      & .assistant-round > .assistant-reply-keys > .assistant-copy { position: absolute; right: 0; bottom: 0; pointer-events: auto; background: var(--popover); box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
      & .assistant-round > .assistant-reply-keys > .assistant-copy:hover { background: color-mix(in srgb, var(--ink) 6%, var(--popover)); }
      & .assistant-round > :has(+ .assistant-reply-keys) { grid-column: 1 / -1; }
    }
    /* A later round opens with when it began. */
    & .assistant-round-time { display: flex; align-items: center; gap: 10px; margin: 8px 0 2px; color: var(--faint); font-size: 11px; }
    & .assistant-round-time::before, & .assistant-round-time::after { content: ""; flex: 1; height: 1px; background: var(--line); }
    /* The conversation: the person's words on the right, the Host's in the middle, the answer as text, what it did as quiet lines. */
    & .assistant-thread { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 10px; padding: 4px 22px 20px; font-size: var(--type-body-size); line-height: 1.7; overscroll-behavior: contain; }
    /* A short conversation rests on the input. With a board, both columns start
       under their own heading (whole-product .cv.tbd). A paused reader's lead wins. */
    & .assistant-panel[data-with-board] { --reading-lead: 0px; }
    & .assistant-thread::before { content: ""; flex: none; margin-top: var(--reading-lead, auto); margin-bottom: -10px; }
    & .assistant-empty { max-width: 94%; margin: 0; color: var(--ink); }
    & .assistant-empty[hidden] { display: none; }
    /* Keep the reply actions (or the board's single copy key) beside the text. */
    & .assistant-round { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
    & .assistant-round > * { grid-column: 1 / -1; min-width: 0; }
    & .assistant-round > :is(.assistant-copy, .assistant-reply-keys) { grid-column: 2; align-self: end; }
    & .assistant-round > :has(+ :is(.assistant-copy, .assistant-reply-keys)) { grid-column: 1; align-self: center; max-width: 100%; }
    & .assistant-thread[data-posting] :is([data-assistant-empty], .assistant-starters) { display:none }
    & .assistant-round[data-pending] > .assistant-activity { display:flex; align-items:center; gap:6px; color:var(--muted) }
    & .assistant-round > .assistant-msg--user[data-fresh] { animation:none }
    & .assistant-msg { max-width: 100%; overflow-wrap: anywhere; }
    & .assistant-msg--user { justify-self: end; max-width: 84%; padding: 10px 16px; border-radius: 16px 16px 4px 16px; background: var(--control-fill); color: var(--ink); white-space: pre-wrap; }
    & .assistant-msg--assistant { max-width: 94%; color: var(--ink); }
    & .assistant-msg--note { font-size: 12px; color: var(--muted); }
    & .assistant-msg--host { justify-self: center; max-width: 85%; padding: 4px 12px; border: 1px dashed var(--line); border-radius: 999px; color: var(--muted); font-size: 12px; text-align: center; white-space: pre-wrap; }
    & .assistant-rich > :last-child { margin-bottom: 0; }
    & .assistant-rich p { margin: 0 0 8px; }
    & .assistant-rich :is(ul, ol) { margin: 0 0 8px; padding-left: 24px; list-style: revert; }
    & .assistant-rich .assistant-rich-heading { font-weight: 600; }
    & .assistant-rich pre { margin: 0 0 8px; padding: 8px 12px; border-radius: 8px; background: var(--wash); overflow: auto; font-size: 12px; }
    & .assistant-rich code { padding: 0 4px; border-radius: 4px; background: var(--wash); font-size: 12px; }
    & .assistant-rich pre code { padding: 0; background: none; }
    & :is(.assistant-activity, .assistant-round-status, .assistant-muted) { margin: 0; font-size: 12px; color: var(--muted); } & .assistant-round > .mw-receipt { justify-self: end; max-width: 88%; margin-top: -8px; }
    & .assistant-round-status[hidden] { display: none; } & .assistant-round-status [data-retry-until] { font-variant-numeric: tabular-nums; }
    & .assistant-round-status[data-phase="failed"] { color: var(--danger); }
    & .assistant-round-status > [data-assistant-hand-back] { margin-inline-start: 10px; }
    /* What needs the person: a question to answer, or an exact effect to allow. */
    & .assistant-card { display: flex; flex-direction: column; gap: 8px; padding: 12px 12px; border-radius: 10px; box-shadow: 0 0 0 1px var(--line-strong); }
    & .assistant-card-title { margin: 0; font-weight: 500; color: var(--ink); }
    & .assistant-card p { margin: 0; } & .assistant-card[data-tool-part] { box-shadow: 0 0 0 1px var(--line); }
    & .assistant-card-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    @media (hover: hover) { & .assistant-card-actions > [data-assistant-decision] { counter-increment: assistant-answer; &::before { content: counter(assistant-answer) / ""; font-variant-numeric: tabular-nums; opacity: .6; } } & .assistant-card-actions { counter-reset: assistant-answer; } }
    & .assistant-fields { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 12px; margin: 0; font-size: 12px; }
    & .assistant-fields dt { color: var(--muted); }
    & .assistant-fields dd { margin: 0; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
    /* What the conversation waits for, last in it: a line each on quiet ground, what it is at the left and the ways out at the right. */
    & .assistant-waits { display: grid; gap: 8px; min-width: 0; margin-block: 6px 2px; }
    & .assistant-wait {
      min-width: 0; padding: 8px 8px 8px 12px; border-radius: 12px; background: var(--surface-soft);
      &[aria-busy="true"] .assistant-wait-keys { opacity: .6; }
      & > .assistant-wait-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-height: 28px; > svg { flex: none; width: 14px; height: 14px; color: var(--muted); } }
      & .assistant-wait-said { display: flex; flex: 1 1 200px; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; min-width: 0; line-height: 1.55; overflow-wrap: anywhere; text-wrap: pretty; }
      & .assistant-wait-under { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--muted); font: inherit; font-size: 12px; text-align: start; }
      & button.assistant-wait-under { cursor: pointer; &:hover { color: var(--ink); } > svg { flex: none; width: 12px; height: 12px; transition: transform var(--dur-hover) var(--ease-quint); } &[aria-expanded="true"] > svg { transform: rotate(180deg); } }
      & .assistant-wait-keys { display: flex; flex: none; gap: 4px; margin-inline-start: auto; }
      /* The quieter way out is only words until it is pointed at: one key of a line is the one to press. */
      & .mw-btn--ghost:not(:hover, :focus-visible) { border-color: transparent; box-shadow: none; }
      &[data-needs] { & > .assistant-wait-line > svg { color: var(--amber); } & .assistant-wait-said > span:first-child { font-weight: 560; } }
      & > ul { display: grid; margin: 0; padding: 4px 0 4px 24px; list-style: none; &[hidden] { display: none; } }
      & li { display: flex; align-items: center; gap: 10px; min-height: 36px; &:not(:first-child) { border-top: 1px solid var(--line); } > svg { flex: none; width: 14px; height: 14px; color: var(--muted); } }
      & li > time { flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
      & .assistant-wait-name { flex: 1; min-width: 0; padding: 0; overflow: hidden; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; text-align: start; text-overflow: ellipsis; white-space: nowrap; }
      & button.assistant-wait-name { cursor: pointer; &:hover { text-decoration: underline; text-underline-offset: 3px; } }
      & .assistant-wait-unsure { flex: none; color: var(--muted); font-size: 12px; }
      & :is(.assistant-wait-under, .assistant-wait-name):focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
      @media (max-width: 560px), (pointer: coarse) {
        & .assistant-wait-keys { flex: 1 1 100%; margin-inline-start: 24px; }
        & > ul { padding-inline-start: 0; }
        & li { flex-wrap: wrap; gap: 4px 10px; min-height: 44px; padding-block: 4px; }
        & .assistant-wait-name { flex: 1 1 55%; }
      }
    }
    /* What arrived, over what was made of it: the words open the thing itself. */
    & .assistant-arrivals {
      display: grid; gap: 4px; min-width: 0;
      & > :is(button, p) { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 28px; margin: 0; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--muted); font: inherit; font-size: 12px; text-align: start; > svg { flex: none; width: 14px; height: 14px; } > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } &::after { content: ""; flex: 1 1 24px; height: 1px; background: var(--line); } }
      & > button { cursor: pointer; &:hover { color: var(--ink); } &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; } }
    }
    & .assistant-problem { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px 12px; border-radius: 10px; background: var(--wash); }
    & .assistant-problem p { margin: 0; }
    & .assistant-popover {
      position: absolute; z-index: 60; left: 0; bottom: calc(100% + 8px); display: flex; flex-direction: column; gap: 4px; width: min(420px, 100%);
      max-height: 50dvh; overflow: auto; padding: 8px; border-radius: 10px; background: var(--paper); box-shadow: var(--lift-3); font-size: 13px;
    }
    & .assistant-popover[hidden] { display: none; }
    /* News alone is a quiet bell; a number means something waits for the person. */
    /* The work's own menu: where it belongs, who carries it, handing over, usage. */
    /* Only history folds, at the measured CUI-03 height. */
    & .assistant-msg--user[data-folded][data-overflow-fade][data-more] { --mw-fd: to bottom; max-height: 300px; overflow: hidden; }
    & [data-fold-tail][hidden="until-found"] { display: block; }
    & .assistant-msg-more { justify-self: end; margin-top: -8px; padding: 0 4px; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
    & .assistant-msg-more:hover { color: var(--ink); }
    & .assistant-msg-more:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  /* A plugin's own floating bars and menus stay inside its stage, under the bottom bar and its menus. */
  ${SHELL} .immersive-plugin-stage { isolation: isolate; }
  /* What the next Send carries, then the next steps: rows of the input itself, over the words (capsule-composer.ts). A chip each; the object on show, not added, is dashed with + to add it. */
  ${ASSIST} .assistant-strip-row{display:flex;gap:6px;overflow-x:auto}
  @media not (forced-colors:active){${ASSIST} .assistant-strip-row{scrollbar-width:none}}
  ${ASSIST} .assistant-strip-chip{display:inline-flex;flex:none;align-items:center;gap:4px;max-width:240px;height:32px;padding:0 0 0 8px;border:0;border-radius:var(--capsule-radius);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line);color:var(--ink);font:inherit;font-size:12px}
  ${ASSIST} .assistant-strip-chip.is-optional{box-shadow:none;outline:1px dashed var(--line-strong);outline-offset:-1px;color:var(--muted)}
  ${ASSIST} .assistant-strip-chip.is-work{padding:0 8px;color:var(--muted);cursor:pointer}
  ${ASSIST} .assistant-strip-chip.is-landing{background:var(--accent-soft);box-shadow:none}
  ${ASSIST} .assistant-strip-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  ${ASSIST} button.assistant-strip-label { height: 100%; padding: 0; border: 0; border-radius: var(--capsule-radius); color: inherit; background: transparent; font: inherit; cursor: pointer; }
  ${ASSIST} button.assistant-strip-label:is(:hover,[aria-expanded=true]) { color: var(--accent-strong); }
  ${ASSIST} button.assistant-strip-label:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset,-1px); }
  ${ASSIST} .assistant-strip-note{color:var(--faint);white-space:nowrap}
  ${ASSIST} .assistant-strip-act{flex:none;width:var(--compact-h);height:var(--compact-h);padding:0;border:0;border-radius:var(--capsule-radius);background:transparent;color:var(--muted);font:inherit;cursor:pointer}
  ${ASSIST} :is(.assistant-strip-act,.is-work):hover{background:var(--nav-hover);color:var(--ink)}
  ${ASSIST} :is(.assistant-strip-act,.is-work):focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}
  ${ASSIST} .assistant-notices { left: auto; right: 0; gap: 8px; }
  ${ASSIST} .assistant-notices > [hidden] { display: none; }
  ${ASSIST} .assistant-popover-title { margin: 0 0 4px; padding: 0 8px; font-size: 11px; color: var(--faint); }
  ${ASSIST} .assistant-material-origin { font-size: 11px; color: var(--faint); white-space: nowrap; }
  ${ASSIST} .assistant-exact summary { cursor: pointer; font-size: 12px; color: var(--muted); }
  ${ASSIST} .assistant-exact pre { margin: 4px 0 0; max-height: 200px; overflow: auto; padding: 8px 12px; border-radius: 8px; background: var(--wash); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
  /* ⌘K search opens from the same place: one entry for finding and for asking. */
  @media (min-width: 601px) {
    ${SHELL} dialog.global-search-dialog[open] { position: fixed; inset: auto 0 calc(var(--dock-h) + 4px) 0; margin: 0 auto; width: min(640px, calc(100vw - 32px)); max-height: min(70dvh, 560px); }
  }
  ${SHELL} .dock-window-action {
    display: inline-flex; align-items: center; gap: 8px; width: auto; height: 28px; padding: 0 8px; border: 0; border-radius: 8px;
    background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; cursor: pointer;
  }
  ${SHELL} .dock-window-action:hover { background: var(--nav-hover); color: var(--ink); }
  ${SHELL} .dock-window-action svg { width: 14px; height: 14px; }

`;

/** The finish layer, third part: the phone bar, project menu, directories, controls, overlays, plugin pages and the reduced-motion rule. */
const CRAFT_PAGES_STYLES = `  /* 能力包 › 提示词: two groups of object rows (the system's, the plugins'); 编辑 opens one textarea in place under the row. */
  .prompt-settings-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
  .prompt-settings-search { flex: 1 1 220px; min-width: 0; }
  .prompt-role-focus { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 16px; padding: 12px 12px; border-radius: 8px; background: var(--nav-hover); font-size: 13px; }
  .prompt-role-focus p { margin: 4px 0 0; color: var(--muted); }
  .prompt-row-hint { display: flex; min-width: 0; }
  .prompt-row-where { flex-shrink: 100; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .prompt-row-state { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
  .prompt-editor { display: grid; gap: 8px; }
  .prompt-editor-text { width: 100%; line-height: 1.6; }
  .prompt-editor-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
  .prompt-editor-actions > [data-prompt-reset] { margin-right: auto; }
  .prompt-settings-foot { display: flex; align-items: flex-start; gap: 8px; margin: 24px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .prompt-settings-foot > svg { flex: none; width: 14px; height: 14px; margin-top: 2px; }
  /* The registers' developer account, on 诊断 (and the assistant's own diagnostics reuse it). */
  .prompt-diagnostics-list { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
  .prompt-diagnostics-owner { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
  .prompt-diagnostics-issues { margin: 4px 0 0; padding-left: 16px; font-size: 12px; }
  .prompt-diagnostics-issue--warning { color: var(--tone-attention, var(--amber)); }
  .prompt-diagnostics-issue--info { color: var(--muted); }
  .prompt-diagnostics-heading { margin: 16px 0 0; font-size: 13px; font-weight: 500; }

  /* The project is its own mark: a letter on the unified accent tone (Decision 102 / 3C #12). */
  .project-monogram {
    display: inline-grid; place-items: center; flex: none; width: 22px; height: 22px; border-radius: 6px;
    background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 600; line-height: 1; letter-spacing: 0;
  }

  ${TIP_STYLES}
  ${SHELL} .tree-resizer::after { transition: opacity var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
  ${SHELL} .tree-resizer:is(:hover, :focus-visible, .is-dragging, [data-dragging])::after { background: var(--focus); opacity: .7; }

  /* ─── Controls ─── */
  ${PAGES} {
    & .mw-btn {
      transition:
        background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint),
        border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint),
        transform var(--dur-move) var(--ease-quint), opacity var(--dur-hover) var(--ease-quint);
      will-change: auto;
    }
    & :is(.mw-btn, .mw-toggle, .plugin-market-project-trigger):active:not(:disabled, [aria-disabled="true"], [aria-expanded="true"], [aria-haspopup]) {
      transform: scale(.97); filter: none; transition-duration: var(--dur-press);
    }
    /* Buttons: graphite primary keeps a flat fill; secondary keeps its paper border and lift from BUTTON_STYLES. */
    & .mw-btn--primary { background-image: none; }
    & .mw-btn:disabled, & .mw-btn[aria-disabled="true"] { box-shadow: none; background-image: none; }

    /* Segmented controls: the thumb settles on a spring; slots brighten on hover. */
    & .mw-toggle-group[data-seg-thumb]::before { border-radius: 6px; background: var(--paper); box-shadow: var(--lift-1); transition-timing-function: var(--ease-quint); }
    & .mw-toggle-group:where(:not([data-view-switch])) > .mw-toggle:not(.is-current, [aria-pressed="true"], [aria-current]):hover { color: var(--ink); }
    & .mw-toggle svg { transition: transform var(--dur-move) var(--ease-spring); }

    /* Fields: the edge of the one you are writing in darkens to a thin grey line; a grouped field gets it on its group. */
    & :is(.mw-input, .mw-textarea, .mw-select, .mw-input-group) {
      transition: border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
    }
    & :is(.mw-input, .mw-textarea, .mw-select):not([data-plain-field], [aria-invalid="true"], .mw-input-group *, .mw-number *):focus-visible,
    & .mw-input-group:not(:has([aria-invalid="true"])):focus-within {
      ${FIELD_FOCUS};
    }
    @media (forced-colors: active) {
      & :is(.mw-input, .mw-textarea, .mw-select, .mw-select-picker__trigger, .mw-otp__cell):not([data-plain-field], .mw-input-group *, .mw-number *):focus-visible,
      & :is(.mw-input-group, .mw-number):not([data-plain-field]):focus-within {
        ${FIELD_FOCUS_FORCED_COLORS};
      }
    }

    /* Check and switch: the tick draws itself; the knob lands on a spring. */
    & .mw-check, & .mw-radio { transition: background-color var(--dur-hover) var(--ease-quint), border-color var(--dur-hover) var(--ease-quint), transform var(--dur-move) var(--ease-spring); }
    & .mw-check:active:not(:disabled), & .mw-radio:active:not(:disabled) { transform: scale(.86); }
    & .mw-check:checked::after { animation: craft-tick 250ms var(--ease-quint) both; transform-origin: 30% 70%; }
    & .mw-radio:checked::after { animation: craft-pop 250ms var(--ease-spring) both; }
  }
  @keyframes craft-tick { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes craft-pop { from { transform: scale(.2); opacity: 0; } to { transform: none; opacity: 1; } }
  ${PAGES} {
    & .mw-switch__track::after { transition: transform 250ms var(--ease-spring), background-color var(--dur-hover) var(--ease-quint); }
    & .mw-switch input:active:not(:disabled) + .mw-switch__track::after { width: 17px; }
    & .mw-switch input:checked:active:not(:disabled) + .mw-switch__track::after { transform: translateX(11px); }

    /* Disclosure chevrons turn on the same curve everywhere. */
    & :is(.mw-disclosure, details > summary) > svg:is(:first-child, :last-child) { transition: transform var(--dur-move) var(--ease-quint); }
  }

  /* ─── Overlays ─── */
  /* Creating a Goal is writing: two borderless lines; focus draws a pen line under the one you are on. */
  :root ${WORKBENCH} dialog[data-create-dialog] .create-compose :is(.create-compose-title, .create-compose-outcome) {
    border: 0; border-radius: 6px 6px 0 0; box-shadow: none; background: transparent;
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint);
  }
  :root ${WORKBENCH} dialog[data-create-dialog] .create-compose :is(.create-compose-title, .create-compose-outcome):is(:focus, :focus-visible) {
    background: color-mix(in srgb, var(--ink) 3%, transparent); box-shadow: inset 0 -1px 0 var(--control-ring); outline: none;
  }
  ${PAGES} dialog.mw-dialog:not(.mw-sheet) { border-radius: var(--r-dialog); box-shadow: var(--lift-3); }
  ${PAGES} dialog.mw-sheet[open] { animation: craft-sheet-in 420ms var(--ease-quint); }
  ${PAGES} dialog.mw-sheet[open]::backdrop { animation: craft-fade-in 250ms var(--ease-quint); }
  /* Leaving mirrors arriving: a closing sheet slides back instead of vanishing (centred dialogs: coss-controls). */
  ${PAGES} dialog.mw-sheet {
    transition: opacity var(--dur-move) var(--ease-quint), transform var(--dur-move) var(--ease-quint), overlay var(--dur-move) allow-discrete, display var(--dur-move) allow-discrete;
  }
  ${PAGES} dialog.mw-sheet:not([open]) { opacity: 0; transform: translateX(32px); }
  ${PAGES} dialog.mw-sheet::backdrop { transition: opacity var(--dur-move) var(--ease-quint), overlay var(--dur-move) allow-discrete, display var(--dur-move) allow-discrete; }
  ${PAGES} dialog.mw-sheet:not([open])::backdrop { opacity: 0; }
  /* A tab switch: the current tab's paper settles in. */
  ${WORKBENCH} .tab-item { transition: background-color var(--dur-move) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
  /* A disclosure the person opens (never one rendered open) lets its content settle in. */
  ${PAGES} details[data-just-opened] > :not(summary) { animation: craft-rise var(--dur-move) var(--ease-quint) both; }
  ${WORKBENCH} .immersive-home .home-erow__slot[data-just-opened] { animation: craft-rise var(--dur-move) var(--ease-quint) both; }
  @keyframes craft-sheet-in { from { opacity: 0; transform: translateX(48px); } to { opacity: 1; transform: none; } }
  ${renderMenuMotion(PAGES)}
  ${PAGES} :is(.mw-menu, .plugin-market-project-popover) { border: 0; border-radius: var(--r-card); box-shadow: var(--lift-3); }
  /* The Assistant's two floating surfaces each carry their own lift.
     Leave the gap between them and their rounded corners transparent. */
  ${PAGES} :is(.mw-menu, .mw-popover, .plugin-market-project-popover, ${CENTRED_DIALOG}, dialog.mw-sheet) { background-color: var(--popover); }
  html[data-resolved-theme="dark"] ${ASSIST} .assistant-panel :is(.assistant-msg--user, .mw-record-tab[data-current]) { background: var(--nav-active); }
  ${PAGES} .mw-menu :is([role="menuitem"], [role="option"], button) { transition: background-color 130ms var(--ease-quint), color 130ms var(--ease-quint); }

  /* The Workbench's toast element is the one toast (.mw-toast, primitives) kept on the page: shown by is-visible, it rises in
     on the move clock and leaves on the short one; a failure nudges once after it lands. */
  ${PAGES} .toast { animation: none; opacity: 0; transform: translateY(12px) scale(.97); pointer-events: none;
    transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-hover) var(--ease-quint); }
  ${SHELL} .toast { bottom: calc(var(--dock-h) + 14px); }
  ${PAGES} .toast:not(.is-visible) > .mw-state-ring { visibility: hidden; }
  ${PAGES} .toast.is-visible { opacity: 1; transform: none; transition-duration: var(--dur-move); }
  ${PAGES} .toast.is-visible.is-error { animation: mw-toast-nudge var(--dur-arrive) var(--ease-quint) var(--dur-hover); }

  /* ─── Plugin stage: an empty plugin is a calm centred invitation, not a note in the corner ── */
  ${WORKBENCH} .plugin-stage-list > .mw-empty,
  ${WORKBENCH} .plugin-stage-list > div:only-child > .mw-empty:only-child {
    display: grid; justify-items: center; align-content: center; gap: 0; box-sizing: border-box;
    width: 100%; max-width: 440px; min-height: calc(100% - 24px); margin: 0 auto; padding: 48px 24px 64px; text-align: center;
  }
  /* Empty states draw one picture everywhere: the plugin's glyph on a sheet of paper lying across another,
     the Home card's papers in miniature. No plugin draws its own illustration. */
  ${PAGES} .mw-empty__mark {
    position: relative; isolation: isolate; display: grid; place-items: center; box-sizing: border-box; flex: none;
    width: 56px; height: 56px; margin: 0 0 16px; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: var(--ink-soft);
  }
  ${PAGES} .mw-empty__mark::before,
  ${PAGES} .mw-empty__mark::after {
    content: ""; position: absolute; left: 9px; top: 4px; width: 36px; height: 46px; border-radius: 6px;
  }
  ${PAGES} .mw-empty__mark::after {
    z-index: 0; background: var(--surface-soft); box-shadow: 0 0 0 1px var(--line); transform: translate(8px, 2px) rotate(9deg);
  }
  ${PAGES} .mw-empty__mark::before {
    z-index: 1; transform: rotate(-4deg); box-shadow: 0 0 0 1px var(--line), var(--lift-1);
    background: linear-gradient(var(--line) 0 0) 8px 30px / 18px 2px no-repeat, linear-gradient(var(--line) 0 0) 8px 36px / 12px 2px no-repeat, var(--popover);
  }
  ${PAGES} .mw-empty__mark > svg {
    position: relative; z-index: 2; width: 20px; height: 20px; stroke-width: 1.6; transform: translate(-1px, -8px) rotate(-4deg); color: var(--ink-soft);
  }
  /* A list that could not be read uses the same picture, marked in the error colour, and always offers Retry. */
  ${PAGES} .mw-empty--error .mw-empty__mark > svg { color: var(--red); }
  ${PAGES} .mw-empty--error { padding: 32px 16px; gap: 0; justify-items: center; text-align: center; }
  ${PAGES} .mw-empty--error > strong { margin: 0 0 4px; font-size: 15px; font-weight: var(--weight-title, 600); color: var(--ink); }
  ${PAGES} .mw-empty--error > p { margin: 0 0 16px; max-width: 34em; color: var(--muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
  ${WORKBENCH} .plugin-stage-list > .mw-empty > :is(strong, h1, h2),
  ${WORKBENCH} .plugin-stage-list > div:only-child > .mw-empty:only-child > :is(strong, h1, h2) { margin: 0 0 8px; font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
  ${WORKBENCH} .plugin-stage-list > .mw-empty > p,
  ${WORKBENCH} .plugin-stage-list > div:only-child > .mw-empty:only-child > p { margin: 0; max-width: min(34em, 100%); color: var(--muted); font-size: 13px; line-height: 1.75; }
  ${WORKBENCH} .plugin-stage-list > .mw-empty > :is(.mw-btn, .mw-empty__actions),
  ${WORKBENCH} .plugin-stage-list > div:only-child > .mw-empty:only-child > :is(.mw-btn, .mw-empty__actions) { margin: 24px 0 0; justify-content: center; }
  ${WORKBENCH} .plugin-stage-list .mw-empty__actions { gap: 8px; }

  /* ─── Lists and rows ─── */
  ${WORKBENCH} :is(.tree-entry, .mw-stage-entry, .plugin-stage-list .mw-dir-row, .home-erow) {
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint);
  }
  ${WORKBENCH} .plugin-stage-list :is(.mw-dir-row, .tree-node):active:not(:disabled) { background: var(--nav-press); }
  /* A selected row is one wash on its entry, not a second fill on the button inside it. */
  ${WORKBENCH} .plugin-stage-list .tree-entry.is-selected :is(.tree-node, .tree-row) { background: transparent; }

  /* Progress bars fill instead of appearing full. */
  ${WORKBENCH} :is(.tree-progress, .mw-progress) > :is(i, span) { transition: transform 420ms var(--ease-quint); }

  /* ─── Graph nodes and edges ─── */
  ${WORKBENCH} [data-graph-node] {
    border-radius: var(--r-card); box-shadow: none; border-color: var(--line);
    transition: border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), opacity var(--dur-move) var(--ease-quint);
  }
  ${WORKBENCH} [data-graph-node]:hover { border-color: var(--line-strong); }
  /* Selection: a graphite ring, the same neutral selected state as a chosen option. */
  ${WORKBENCH} [data-graph-node].is-selected:not(.is-expanded-node) { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink), var(--lift-1); }
  ${WORKBENCH} [data-graph-node].is-dragging { box-shadow: var(--lift-3); cursor: grabbing; z-index: 5; }
  ${WORKBENCH} [data-graph-edge] path { transition: stroke var(--dur-move) var(--ease-quint), stroke-width var(--dur-move) var(--ease-quint), opacity var(--dur-move) var(--ease-quint); }
  ${WORKBENCH} [data-graph-edge].is-selected-path path { stroke-dasharray: 6 5; animation: none; }
  @keyframes craft-flow { to { stroke-dashoffset: -11; } }

  /* A short window leaves the timeline a sliver; the record menu then opens as a sheet above the bar instead of
     being cut off inside it. */
  @media (max-height: 560px) and (min-width: 601px) {
    ${WORKBENCH} .timeline-compose[open] > .timeline-compose-options {
      position: fixed; top: auto; left: auto; right: 16px; bottom: calc(var(--dock-h, 0px) + 8px); z-index: 60;
      max-height: calc(100dvh - var(--desktop-titlebar-height, 32px) - var(--dock-h, 0px) - 24px); overflow: auto;
    }
  }

  /* Writing gets the whole height of a short window: while a record form is open the bar steps aside, and it
     returns when the form closes. Phones held sideways or with the keyboard up are short windows too. */
  @media (max-height: 560px) {
    ${SHELL} .immersive-workspace:has(.is-editing-record) { --dock-h: 0px; }
    ${SHELL} .immersive-workspace:has(.is-editing-record) > .workbench-bar { display: none; }
  }

  /* ─── Board ─── */
  ${WORKBENCH} [data-kanban-card] {
    border-radius: 10px; box-shadow: none; border-color: var(--line);
    transition: border-color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
  }
  ${WORKBENCH} [data-kanban-card]:hover { border-color: var(--line-strong); }
  ${WORKBENCH} [data-kanban-card]:is(.is-selected, [aria-current="true"], [aria-selected="true"]) { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }

  /* ─── Arrival ─── */
  /* A surface rises a few pixels the first time it appears (is-arriving, once); shown again it only cross-fades. */
  ${WORKBENCH} .tab-pane-body > [data-work-surface]:not([hidden]), ${WORKBENCH} .tab-workspace-exclusive > :not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint) both; }
  ${WORKBENCH} .tab-pane-body > [data-work-surface].is-arriving:not([hidden]), ${WORKBENCH} .tab-workspace-exclusive > .is-arriving:not([hidden]) { animation: craft-rise var(--dur-arrive) var(--ease-quint) both; }

  /* Opening a project: the sheet and the bar settle in. Once per page. */
  ${SHELL}.is-craft-opening .immersive-plugin-stage { animation: craft-sheet-open 640ms var(--ease-quint) both 130ms; }
  ${SHELL}.is-craft-opening .immersive-titlebar .tab-strip--chrome { animation: craft-fade-in 420ms var(--ease-quint) both 130ms; }
  ${SHELL}.is-craft-opening .workbench-bar > * { animation: craft-bar-in 420ms var(--ease-quint) both; }
  @keyframes craft-bar-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  @keyframes craft-sheet-open { from { opacity: 0; transform: translateY(10px) scale(.994); } to { opacity: 1; transform: none; } }

  /* ─── Home ─── */
  /* The page owns its layout in project-home.ts; this layer adds only the arrival cascade and the press tone. */
  ${WORKBENCH} .immersive-home .home-erow:active { background: var(--nav-press); }
  /* Arrival plays once per surface (\`is-arriving\`, set on its first reveal); showing Home again does not replay it. */
  ${WORKBENCH} .immersive-home.is-arriving .home-focus { animation: craft-rise var(--dur-arrive) var(--ease-quint) both; }
  /* These lists cascade on first arrival (or a new timeline day). After four rows, the rest are already visible. */
  :is(
    ${WORKBENCH} .immersive-home .home-tl__rows[data-arrive],
    ${WORKBENCH} .is-arriving .plugin-market-group:first-child > .plugin-market-list,
    ${WORKBENCH} .plugin-stage-shell.is-arriving > .plugin-stage-list
  ) > :nth-child(-n + 4) {
    animation: craft-rise var(--dur-arrive) var(--ease-quint) both;
    &:nth-child(2) { animation-delay: var(--dur-stagger); }
    &:nth-child(3) { animation-delay: calc(var(--dur-stagger) * 2); }
    &:nth-child(4) { animation-delay: calc(var(--dur-stagger) * 3); }
  }

  /* ─── Feed: a lone source tab is not a choice (the column itself lives in the Feed plugin stylesheet) ─── */

  /* ─── Plugin list pages (Pure Studio): a page heading, one centred column, rows that breathe ───
     The heading is the page's own head (renderPageHead). */
  @media (min-width: 761px) {
    ${STAGE_LIST} {
      padding: 32px max(32px, calc((100% - 960px) / 2)) 56px;
    }
    ${STAGE_LIST} > .mw-page-head { flex: none; margin-block-end: 16px; }
    /* Rows: one comfortable line with a wash on hover; groups read as quiet section labels. */
    ${STAGE_LIST} .mw-stage-entry {
      height: auto; min-height: 44px; grid-template-rows: auto; padding: 8px 12px; border-radius: 8px;
    }
    ${STAGE_LIST} .mw-stage-item { min-height: 0; }
    ${STAGE_LIST} .mw-stage-entry .mw-stage-leading strong { font-size: 13px; line-height: 20px; }
    ${STAGE_LIST} :is(.mw-entry-source, .plugin-stage-fact, .plugin-stage-meta, .mw-stage-entry > time) { font-size: 12px; }
    ${STAGE_LIST} .mw-collection-fold { margin: 0 0 16px; }
    ${STAGE_LIST} .mw-collection-fold > summary { height: 34px; min-height: 34px; padding: 0 8px; color: var(--muted); }
    ${STAGE_LIST} .mw-collection-fold > summary strong { font-size: 12px; color: var(--ink-soft); }
    ${STAGE_LIST} .mw-collection-fold .mw-stage-entry { padding-left: 32px; }
    ${STAGE_LIST} > .mw-empty,
    ${STAGE_LIST} > div:only-child > .mw-empty:only-child { min-height: calc(100% - 84px); }
    /* A plugin that wraps its empty state in its own list still gets the calm centred invitation. */
    ${STAGE_LIST} > div:not(:only-child) > .mw-empty:only-child {
      display: grid; justify-items: center; align-content: center; gap: 0; box-sizing: border-box;
      max-width: 440px; margin: 0 auto; padding: 12vh 24px 64px; text-align: center;
    }
    ${STAGE_LIST} > div:not(:only-child) > .mw-empty:only-child > strong { margin: 0 0 8px; font-size: 15px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; color: var(--ink); }
    ${STAGE_LIST} > div:not(:only-child) > .mw-empty:only-child > p { margin: 0; max-width: 34em; color: var(--muted); font-size: 13px; line-height: 1.75; }
    /* The open item: the list becomes a soft side column, as in the Feed and Goals columns. */
    ${STAGE_OPEN} > .plugin-stage-list { background: var(--surface-soft); }
  }
  @media (max-width: 760px) {
    ${STAGE_LIST} { padding-top: 16px; }
    ${STAGE_LIST} > .mw-page-head { flex: none; margin-block-end: 16px; }
    ${STAGE_LIST} .mw-stage-entry { height: auto; min-height: 48px; grid-template-rows: auto; }
  }

  /* ─── Plugin market ─── */
  ${WORKBENCH} .plugin-market-body .mw-card {
    border-color: var(--line); box-shadow: none; border-radius: var(--r-card);
    transition: border-color var(--dur-hover) var(--ease-quint);
  }
  ${WORKBENCH} .plugin-market-body .mw-card:hover { border-color: var(--line-strong); }
  /* A card with a third action keeps its description readable and moves the actions to a row of their own. */
  ${WORKBENCH} .plugin-market-body .mw-card:has(> .mw-btn ~ .mw-btn ~ .mw-btn) { flex-wrap: wrap; justify-content: flex-end; row-gap: 8px; }
  ${WORKBENCH} .plugin-market-body .mw-card:has(> .mw-btn ~ .mw-btn ~ .mw-btn) > .plugin-market-copy { flex: 1 1 calc(100% - 64px); }
  ${WORKBENCH} .plugin-market-icon { border-radius: 8px; background: var(--nav-hover); color: var(--ink-soft); }
  ${WORKBENCH} .plugin-market-installed-row > * { transition: border-color var(--dur-hover) var(--ease-quint); }

  /* ─── Drag and drop ─── */
  ${PAGES} [draggable="true"] { -webkit-user-drag: element; }
  ${PAGES} [data-craft-drag-source] { opacity: .45; transition: opacity 130ms var(--ease-quint); }
  body[data-craft-dragging] :is([data-frame-canvas], .tab-strip, [data-drop-target]) {
    transition: box-shadow var(--dur-move) var(--ease-quint), background-color var(--dur-move) var(--ease-quint);
  }
  body[data-craft-dragging] [data-frame-canvas] { background-color: color-mix(in srgb, var(--focus) 4%, var(--paper)); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--ink) 18%, transparent); }
  body[data-craft-dragging] :is([data-drop-target], .tab-strip):hover { background-color: color-mix(in srgb, var(--focus) 6%, transparent); }

  /* ─── An object that just finished ─── */
  .craft-burst { position: fixed; z-index: 2147482000; left: 0; top: 0; width: 0; height: 0; pointer-events: none; }
  .craft-burst i {
    position: absolute; left: -3px; top: -3px; width: 6px; height: 6px; border-radius: 2px; background: var(--c, var(--celebrate-a));
    animation: craft-spark var(--d, 640ms) var(--ease-quint) forwards;
  }
  .craft-burst i:nth-child(3n) { border-radius: 50%; }
  .craft-burst i:nth-child(4n) { width: 3px; height: 9px; }
  .craft-burst b {
    position: absolute; left: -18px; top: -18px; width: 36px; height: 36px; border-radius: 50%;
    border: 2px solid var(--celebrate-a); animation: craft-ring 640ms var(--ease-quint) forwards;
  }
  @keyframes craft-spark {
    0% { transform: translate(0, 0) rotate(0) scale(1); opacity: 1; }
    100% { transform: translate(var(--x), var(--y)) rotate(var(--r)) scale(.4); opacity: 0; }
  }
  @keyframes craft-ring { from { transform: scale(.3); opacity: .9; } to { transform: scale(2.2); opacity: 0; } }
  /* The pill carries a word and is wider than 32px (POLISH-35): only its small mark springs. */
  ${PAGES} [data-craft-celebrate] .mw-object-status--completed { animation: craft-done 640ms var(--ease-quint); }
  ${PAGES} [data-craft-celebrate] .mw-object-status--completed svg { animation: craft-done-mark 640ms var(--ease-spring); }
  @keyframes craft-done { 0% { transform: scale(.8); } 45% { transform: scale(1.12); } 100% { transform: none; } }
  @keyframes craft-done-mark { 0% { transform: rotate(-30deg) scale(.4); } 60% { transform: rotate(8deg) scale(1.2); } 100% { transform: none; } }

  /* ─── Reduced motion: nothing here moves ─── */
  @media (prefers-reduced-motion: reduce) {
    /* State still changes and focus still moves; only the movement goes. Transitions stop too, not just animations:
       a 0s duration (not 1ms) so a new size or position is there the moment the state changes. */
    ${PAGES} *, ${PAGES} *::before, ${PAGES} *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; animation-delay: 0ms !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }
    ${PAGES} :is(.mw-btn, .mw-toggle, .tab-item, .tab-view-chip, .home-day, [data-kanban-card], .mw-check, .mw-radio):is(:active, :hover) { transform: none !important; }
    ${PAGES} :is(.mw-btn, .tab-item, [data-kanban-card], .plugin-market-body .mw-card, .plugin-market-installed-row > *):hover { transform: none !important; }
    ${PAGES} :is(.assistant-side-action, .assistant-segment, .assistant-head .dock-window-action, .info-tab, .assistant-control, .assistant-start, .assistant-copy, .assistant-jump):active { transform: none !important; }
    .craft-burst { transition: none; }
    .craft-burst { display: none; }
  }
`;

/** The finish layer's rules, in the order they cascade: the parts are cut between sections and joined as they were written. */
const CRAFT_BASE_STYLES = CRAFT_BAR_STYLES + BAR_ZONE_STYLES + CRAFT_ASSISTANT_STYLES + CRAFT_PAGES_STYLES;

/** Under automation (headless review, e2e) the layer holds still so geometry reads settle at once. */
const STILL_RESET = `
  html[data-craft-still] :is(.workbench-bar > *, .immersive-plugin-stage, .assistant-panel, .immersive-home :is(.home-focus, .home-erow__slot), .tab-pane-body > [data-work-surface], .tab-workspace-exclusive > *, .home-tl__rows > *, .plugin-market-list > *, dialog[open], ${DROPDOWN}, .toast, .mw-check, .mw-radio, [data-graph-edge] path, [data-craft-celebrate] .mw-object-status--completed, [data-craft-celebrate] .mw-object-status--completed svg, [data-craft-catch]) { animation: none !important; }
  html[data-craft-still] .craft-transfer { display: none; }
  html[data-craft-still] :is(dialog[open], .mw-check:checked, .mw-radio:checked, [data-craft-new])::after,
  html[data-craft-still] dialog[open]::backdrop,
  html[data-craft-still] :is([data-graph-node], [data-kanban-card]) *::after { animation: none !important; }
  html[data-craft-still] [data-assistant-island] :is(*, *::before, *::after) { animation: none !important; }
  html[data-craft-still] :is(dialog, dialog::backdrop, [data-just-opened], [data-just-opened] > *, .is-arriving, .is-arriving *) { transition: none !important; animation: none !important; }
  /* Under automation nothing eases either, so a reading taken right after a change sees the settled value. */
  html[data-craft-still] *, html[data-craft-still] *::before, html[data-craft-still] *::after { transition-duration: 0s !important; transition-delay: 0s !important; }
`;

export const CRAFT_FINISH_STYLES = MOTION_STYLES + CRAFT_BASE_STYLES + TOUCH_TARGET_STYLES + ASSISTANT_STAGE_STYLES + STILL_RESET;

import { TOUCH_TARGET_STYLES } from "./touch-targets.js";
import { ASSISTANT_STAGE_STYLES } from "./assistant-stage.js";
import { ASSISTANT_PROCESS_STYLES } from "./assistant-process.js";
import { DROPDOWN, MOTION_STYLES, renderMenuMotion } from "./motion.js";
import { BAR_ZONE_STYLES } from "./bar-zones.js";
import { composerFoldRules, composerRestRules, composerRestTouch } from "../composer-styles.js";

/** Soft Workbench finish: the last layer of every Molis Work page (module name kept from the craft pass).
 *
 * One spatial idea runs through it. The desk is pearl grey; the work is one continuous white surface
 * lying on it with soft 14px corners and a shadow you feel more than see. Plugin directories are
 * columns inside that surface, not a second chrome. Global navigation and the unified conversation
 * live in the resident bar under the surface; there is no global sidebar.
 *
 * Depth is tonal first. Ordinary content separates by spacing, weight and the occasional hairline;
 * only raised things — the composer, the current Dock item, menus, dialogs, sheets, toasts — cast a
 * diffuse shadow, and a floating layer never also draws a heavy outline. Graphite is the primary
 * action and the selected choice; copper marks focus, links and a selection's small detail.
 *
 * Movement answers the operation: a 130ms press that gives and springs back, 250ms state changes,
 * 420ms arrivals that rise a few pixels, menus that grow from their control, sheets from their edge.
 * `prefers-reduced-motion` and automation remove every movement here.
 *
 * Structure, density and domain ownership stay with the layers before this one; this layer owns
 * tone, depth, corners, the resident bar's geometry and motion.
 */

// The selector fragments the Soft Workbench finish layer writes its rules against.

const WORKBENCH = "body.immersive-workbench";
/** The shell outside a pane. The component board's bar stage takes the same rules so its specimen is the real bar. */
const SHELL = ":is(body.immersive-workbench:not([data-pane-embedded]), .mw-catalog-bar-stage)";
/** The resident Assistant lives in the workbench bar; the chooser's bar is the same bar (body.immersive-workbench.arrival-page). */
const ASSIST = "body.immersive-workbench:not([data-pane-embedded])";
const RAIL_LINK = ":is(.plugin-rail, .workspace-chrome) :is(.immersive-plugin-link, .navigator-project-search, .navigator-project-settings, .navigator-directory-toggle, .immersive-show-directory, .personal-account)";
const PAGES = "body:is(.immersive-workbench, .settings-page, .project-preferences-page)";
/** A plugin's list page (excluding surfaces that declare their own custom layout). */
const STAGE_SHELL = "body.immersive-workbench .plugin-stage-shell:not([data-stage-custom-layout], .mw-layout-primitives)";
const STAGE_LIST = `${STAGE_SHELL}[data-expanded="false"] > .plugin-stage-list`;
const STAGE_OPEN = `${STAGE_SHELL}[data-expanded="true"]`;

/** Dialogs that open in the middle of the viewport. Edge sheets travel in from their edge instead. */
const CENTRED_DIALOG = ":is(dialog.mw-dialog, dialog.global-search-dialog, dialog.runtime-plan-dialog):not(.mw-sheet)";

const RESTING_ASSISTANT = ".assistant-composer > .mw-composer[data-rest]";
const RESTING_ASSISTANT_WITH_ROLE = `${SHELL} ${RESTING_ASSISTANT}:has([data-composer-control="character"])`;

/** The finish layer, first part: tokens, the desk and sheet, titlebar tabs, the plugin rail and the bottom bar down to the switcher and the work tabs. */
const CRAFT_BAR_STYLES = `
  /* ─── Browser defaults: no system blue, purple or yellow anywhere (zero specificity, so any real rule wins) ─── */
  :where(${PAGES}) { accent-color: var(--action); caret-color: var(--ink); }
  :where(${PAGES}) ::selection { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; }
  :where(${PAGES}) mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 2px; }
  :where(${PAGES}) ::placeholder { color: var(--faint); opacity: 1; }
  :where(${PAGES}) :is(input, textarea):-webkit-autofill { -webkit-text-fill-color: var(--ink); box-shadow: inset 0 0 0 40px var(--paper); }

  /* ─── Desk and sheet ─── */
  ${WORKBENCH} .immersive-workspace { background: var(--desk); }
  ${SHELL} .immersive-titlebar { background: var(--desk); box-shadow: none; }
  ${SHELL} .plugin-stack { background: var(--desk); border-right: 0; }
  ${SHELL} .tree-pane { background: var(--desk); border-right: 0; box-shadow: none; }
  @media (min-width: 601px) {
    ${SHELL} .tab-workspace { padding: 0 var(--sheet-inset) 0 0; background: var(--desk); box-sizing: border-box; }
    ${SHELL} .tab-workspace-panes { background: transparent; }
    ${SHELL} .tab-workspace-panes > .tab-pane,
    ${SHELL} .tab-workspace-exclusive {
      border-radius: var(--r-sheet); overflow: clip; background: var(--paper); box-shadow: var(--sheet-shadow);
    }
    ${SHELL} .tab-workspace[data-exclusive] .tab-workspace-exclusive { inset: 0 var(--sheet-inset) 0 0; }
    ${SHELL} .tab-workspace-panes > .tab-pane.is-focused { box-shadow: var(--sheet-shadow); }
    /* Split panes: the focused one carries a copper hint so typing lands where you expect. */
    ${SHELL} .tab-workspace[data-split] .tab-workspace-panes > .tab-pane.is-focused {
      box-shadow: var(--sheet-shadow), 0 0 0 1px color-mix(in srgb, var(--accent) 38%, transparent);
    }
    /* The directory sits on the desk; one hair of desk separates it from the sheet. */
    ${SHELL} .tree-pane:not([hidden]) + .tree-resizer { background: transparent; }
  }
  /* Settings documents keep their grouped cards; the sheet under them is a half-step off paper. */
  ${WORKBENCH} .tab-workspace-exclusive > .settings-stage { background: var(--surface-soft); }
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
  ${WORKBENCH} :is(.tab-add-button, .workspace-history-button) { border-radius: 7px; }
  ${WORKBENCH} :is(.tab-add-button, .workspace-history-button):active:not(:disabled) svg { transform: scale(.86); }
  ${WORKBENCH} :is(.tab-add-button, .workspace-history-button) svg { transition: transform var(--dur-move) var(--ease-spring); }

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

  /* ─── Plugin rail: this project — where the work lives and its plugins; the account at the foot ── */
  :root ${ASSIST} :is(.workspace-chrome .navigator-project-primary, .plugin-rail-items, .plugin-rail .personal-sidebar-footer) {
    background: transparent; box-shadow: none; border: 0;
  }
  /* The zone hairline above the account sits in the 8px gap and takes no height. */
  @media (min-width: 601px) {
    ${SHELL} .plugin-rail { position: relative; overflow: visible; }
    ${SHELL} .plugin-rail > .personal-sidebar-footer { position: relative; }
    ${SHELL} .plugin-rail > .personal-sidebar-footer::before {
      content: ""; position: absolute; z-index: 1; top: -4.5px; left: 50%; width: 20px; height: 1px; margin-left: -12px;
      background: var(--line); pointer-events: none;
    }
    ${SHELL} .plugin-rail-items { overflow-x: hidden; }
  }
  /* Headings are hairlines in the icon rail and quiet words once names are shown. */
  ${SHELL} :is(.plugin-rail-group, .plugin-rail-subgroup) {
    flex: none; width: 16px; height: 1px; margin: 8px auto; padding: 0; overflow: hidden;
    background: var(--line); color: transparent; font-size: 0; line-height: 0; user-select: none;
  }
  /* Plugins: the ones used lately and the current one stay; the rest open in place under 全部插件. */
  ${SHELL} .plugin-rail-items:not(.is-tools-open) [data-rail-zone="more"],
  ${SHELL} .plugin-rail-items:not(.is-tools-open) [data-rail-zone="tool"]:not(.is-recent, [aria-current]) { display: none; }
  ${SHELL} .plugin-rail-toggle { color: var(--muted); }
  /* While the full list is open, 收起 stays at the bottom of the list instead of scrolling away. */
  ${SHELL} .plugin-rail-items.is-tools-open { scroll-padding-bottom: 44px; }
  ${SHELL} .plugin-rail-items.is-tools-open > .plugin-rail-toggle { position: sticky; bottom: 0; z-index: 2; background: var(--desk); box-shadow: 0 -4px 0 var(--desk), 0 -5px 0 var(--line); }
  ${SHELL} .plugin-rail-toggle > span { color: var(--muted); }
  ${SHELL} ${RAIL_LINK} {
    border-radius: 8px;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
  }
  /* Icons stay neutral: position and a name say which tool it is, not a colour. */
  ${SHELL} ${RAIL_LINK} svg { color: var(--muted); transition: color var(--dur-hover) var(--ease-quint); }
  ${SHELL} ${RAIL_LINK}:hover { background: var(--nav-hover); }
  ${SHELL} ${RAIL_LINK}:is(:hover, [aria-current], [aria-expanded="true"]) svg { color: var(--ink); }
  ${SHELL} .plugin-rail-items[data-seg-thumb]::before { border-radius: 8px; background: var(--nav-active); }
  ${SHELL} .plugin-rail a.plugin-rail-item { text-decoration: none; color: inherit; }
  ${SHELL} .plugin-rail-hint { display: none; }
  ${SHELL} .plugin-rail-items .immersive-plugin-link { position: relative; }
  /* The rail's own toggle lives with Back and Forward in the titlebar, where macOS keeps a sidebar button. */
  ${SHELL} .workspace-history .navigation-labels-toggle { flex: none; align-self: center; margin: 0; padding: 0; min-height: 0; }
  ${SHELL} .navigator-project-search :is(.navigator-project-search-label, kbd) { display: none; }
  /* Project settings live in the project's menu; the menu reads as a short list. */
  ${SHELL} .navigator-project-menu-popover :is(.navigator-project-settings, .navigator-project-manage) {
    display: flex; align-items: center; gap: 8px; width: auto; height: 32px; min-height: 32px; margin: 0; padding: 0 12px; border-radius: 8px;
    background: transparent; box-shadow: none; color: var(--ink-soft); font-size: 13px; text-decoration: none;
  }
  ${SHELL} .navigator-project-menu-popover .navigator-project-settings { margin-top: 4px; border-top: 0; }
  ${SHELL} .navigator-project-menu-popover > .navigator-project-manage + .navigator-project-settings { box-shadow: 0 -3px 0 -2px var(--line); }
  ${SHELL} .navigator-project-menu-popover :is(.navigator-project-settings, .navigator-project-manage):hover { background: var(--nav-hover); color: var(--ink); }
  ${SHELL} .navigator-project-menu-popover :is(.navigator-project-settings, .navigator-project-manage) svg { width: 16px; height: 16px; color: var(--muted); }
  ${SHELL} .navigator-project-menu-popover > nav + .navigator-project-settings { box-shadow: 0 -5px 0 -4px var(--line); }

  /* Names shown: a 208px sidebar — project, search, backbone, tools, then the person. */
  @media (min-width: 761px) {
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-primary {
      display: grid; grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto; align-items: center; gap: 8px; padding: 12px 16px 0;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-primary > * { grid-column: 1; }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-menu { grid-row: 1; width: auto; min-width: 0; }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-search { grid-row: 2; }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome :is(.desktop-titlebar-drag, .navigator-directory-toggle, .immersive-show-directory) { display: none; }
    ${SHELL}:not([data-navigation-labels="false"]) .immersive-workspace .navigator-project-selector {
      width: 100%; height: 34px; justify-content: flex-start; gap: 8px; padding: 0 8px 0 8px; border-radius: 8px;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .navigator-project-selector strong { font-size: 13px; font-weight: 500; color: var(--ink); }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-search {
      display: flex; align-items: center; width: 100%; height: 30px; min-height: 30px; justify-content: flex-start; gap: 8px; padding: 0 8px 0 12px; border-radius: 8px;
      background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); color: var(--faint); font-size: 12px;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .workspace-chrome .navigator-project-search:hover { box-shadow: inset 0 0 0 1px var(--line-strong); color: var(--muted); }
    ${SHELL}:not([data-navigation-labels="false"]) .navigator-project-search .navigator-project-search-label { display: inline; flex: 1; text-align: left; }
    ${SHELL}:not([data-navigation-labels="false"]) .navigator-project-search kbd {
      display: inline; padding: 0 4px; border-radius: 4px; background: transparent; box-shadow: inset 0 0 0 1px var(--line);
      color: var(--faint); font: inherit; font-size: 11px; line-height: 17px;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail-items { align-items: stretch; padding: 4px 16px 8px; gap: 1px; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .plugin-rail-item {
      width: 100%; height: 30px; min-height: 30px; justify-content: flex-start; gap: 12px; padding: 0 12px; border-radius: 8px;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .plugin-rail-item svg { width: 16px; height: 16px; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .plugin-rail-item > span { font-size: 13px; color: var(--ink-soft); }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail-item:is([aria-current], [aria-expanded="true"]) > span { color: var(--ink); }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail-toggle > span { color: var(--muted); }
    ${SHELL}:not([data-navigation-labels="false"]) :is(.plugin-rail-group, .plugin-rail-subgroup) {
      width: auto; height: auto; margin: 16px 0 4px; padding: 0 12px; background: none; overflow: visible;
      color: var(--faint); font-size: 11px; line-height: 18px; letter-spacing: .02em;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail-subgroup { margin-top: 8px; color: var(--faint); font-size: 11px; }
    /* The account is the first container of the bottom row: the same 36px paper chip and hairline as the Dock beside it. */
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail > .personal-sidebar-footer::before { content: none; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-sidebar-footer {
      flex-direction: row; align-items: center; gap: 0; width: auto; height: 36px; min-height: 36px; margin: 0 8px; padding: 0 4px 0 0;
      border-radius: 10px; background: var(--paper); box-shadow: 0 0 0 1px var(--line);
      transition: box-shadow var(--dur-hover) var(--ease-quint);
    }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-sidebar-footer:hover { box-shadow: 0 0 0 1px var(--line-strong); }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account {
      flex: 1; width: auto; min-width: 0; height: 36px; min-height: 36px; gap: 8px; padding: 0 8px 0 12px;
      border-radius: 10px 0 0 10px; background: transparent;
    }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account:hover { background: transparent; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account-avatar { width: 20px; height: 20px; border: 0; border-radius: 50%; background: var(--nav-active); color: var(--ink-soft); box-shadow: none; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account-avatar svg { width: 12px; height: 12px; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account-copy { display: flex; align-items: baseline; gap: 8px; min-width: 0; overflow: hidden; white-space: nowrap; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 18px; color: var(--ink-soft); }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .personal-account-copy small { font-size: 12px; line-height: 18px; color: var(--faint); overflow: hidden; text-overflow: ellipsis; }
    ${SHELL}:not([data-navigation-labels="false"]) .plugin-rail .account-global-trigger { width: 28px; height: 28px; border-radius: 7px; }
  }
  /* A phone has no personal row at the top: the Dock carries those entries at the foot of the page. */
  @media (max-width: 600px) {
    ${SHELL} { --assistant-island-row: 0px; }
    /* The drawer lets the account menu open beyond its edge instead of clipping it. */
    ${SHELL} .plugin-rail { overflow: visible; }
  }

  /* ─── Bottom bar: the Dock, the resident Assistant, the project ─── */
  /* No global sidebar: the work spans the window and the resident bar under it holds the way around.
     Controls sit straight on the desk; only the composer and the current Dock item are raised. */
  /* --dock-min is the bar at rest; the bar grows with the composer (its words, its strip), and the island writes the height it
     really has into --dock-h, the one value everything that sits above the bar reads (the panel, the side panel, popovers, toasts). */
  /* --bar-row is one height for the bar's three parts at rest (user 2026-11-10, one input): the Dock's tray (its buttons and
     padding), the person's own tray and the composer's one row share it and its top and bottom edges, and the project's avatar is
     centred on it; --bar-gap is what the bar leaves above and below. */
  ${SHELL} { --bar-row: calc(var(--dock-btn) + 12px); --dock-min: calc(var(--bar-row) + 12px); --dock-h: var(--dock-min); --dock-btn: 38px;
    --bar-gap: calc((var(--dock-min) - var(--bar-row)) / 2); }
  @media (max-height: 560px) and (min-width: 601px) { ${SHELL} { --bar-row: calc(var(--dock-btn) + 6px); --dock-min: 52px; --dock-btn: 34px; } }
  ${WORKBENCH}[data-pane-embedded] .workbench-bar { display: none; }
  @media (min-width: 601px) {
    ${SHELL}, ${SHELL}:not([data-navigation-labels="false"]) { --plugin-rail-width: var(--sheet-inset); }
    ${SHELL} .immersive-workspace,
    ${SHELL} .immersive-workspace.is-directory-collapsed,
    ${SHELL} .immersive-workspace.is-plugin-directory-empty { grid-template-rows: var(--desktop-titlebar-height) minmax(0, 1fr) minmax(var(--dock-min), auto); }
    ${SHELL} .immersive-workspace > .tree-pane { grid-row: 2; }
    ${SHELL} .immersive-plugin-stage { grid-row: 2; }
  }
  ${SHELL} .workbench-bar {
    grid-column: 1 / -1; grid-row: 3; position: relative; z-index: 30; min-width: 0;
    /* The end column is at least as wide as its fixed buttons (Shelf, 灵光, chat, project), so they are never squeezed;
       the Assistant keeps 200px down to the 601px desktop minimum. */
    display: grid; grid-template-columns: minmax(150px, 1fr) minmax(200px, 660px) minmax(max-content, 1fr); align-items: end; gap: 24px;
    padding: 0 var(--sheet-inset); background: var(--desk);
  }
  /* Each side stays inside its column: the Dock folds what does not fit instead of running under the Assistant. */
  /* The composer grows upward; the two sides stay in the rest band at the bottom, level with its foot. */
  ${SHELL} .bar-start { justify-self: start; position: relative; display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; min-height: var(--dock-min); }
  ${SHELL} .bar-center { position: relative; min-width: 0; container: assistant-bar / inline-size; }
  html ${SHELL} .workbench-bar .bar-end { justify-self: stretch; position: relative; display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; min-height: var(--dock-min); }
  /* Both trays at --bar-row with --bar-gap above and below, after the groups' own rules so this height is the one they take. */
  @media (min-width: 601px) { html ${SHELL} .workbench-bar :is(.bar-start, .bar-end) { box-sizing: border-box; min-height: var(--bar-row); margin-block: var(--bar-gap); } }

  /* One Dock button everywhere in the bar: 38px, soft corners, neutral glyph; hover washes and lifts a hair,
     the current one becomes a small raised piece of the work surface with a copper point under it. */
  ${SHELL} :is(.dock-pin, .bar-chat, .account-global-trigger) {
    position: relative; display: inline-grid; place-items: center; flex: none; width: var(--dock-btn); height: var(--dock-btn); padding: 0; border: 0; border-radius: 11px;
    background: transparent; box-shadow: none; color: var(--ink-soft); cursor: pointer; list-style: none;
    transition: transform var(--dur-move) var(--ease-quint), background-color var(--dur-move) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
  }
  ${SHELL} :is(.dock-pin, .bar-chat, .account-global-trigger) svg { width: 20px; height: 20px; stroke-width: 1.6; }
  ${SHELL} :is(.dock-pin, .bar-chat, .account-global-trigger):hover { background: var(--nav-hover); color: var(--ink); transform: translateY(-1px); }
  ${SHELL} :is(.dock-pin[aria-current], .bar-chat[aria-expanded="true"]):is(.dock-pin, .bar-chat) {
    background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); transform: none;
  }
  ${SHELL} :is(.dock-pin, .bar-chat, .account-global-trigger):focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  ${SHELL} .workbench-bar :is(.dock-pin, .bar-chat, .plugin-picker-trigger, .account-global-trigger, .navigator-project-selector):active { transform: scale(.94); transition-duration: var(--dur-press); }

  /* The side panel's button, beside the project at the right. */
  ${SHELL} .bar-side { display: flex; align-items: center; gap: 4px; min-width: 0; }

  /* The Dock menu: which plugins stay, what is yours everywhere, settings and the account. */
  ${SHELL} .bar-start .personal-sidebar-footer { display: contents; }
  ${SHELL} .account-global-trigger::-webkit-details-marker { display: none; }
  ${SHELL} .account-global-popover {
    position: absolute; z-index: 60; left: 0; bottom: calc(100% + 10px); display: grid; gap: 1px; width: 264px; max-height: min(70dvh, 620px); overflow: auto; padding: 8px;
    border-radius: 14px; background: var(--paper); box-shadow: var(--lift-3);
  }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item {
    position: relative; display: flex; align-items: center; justify-content: flex-start; gap: 12px; width: 100%; height: 34px; min-height: 34px;
    margin: 0; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; box-shadow: none;
    color: var(--ink); font: inherit; font-size: 13px; font-weight: 400; text-align: left; text-decoration: none; cursor: pointer;
  }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item > span { position: static; width: auto; height: auto; margin: 0; clip: auto; overflow: visible; }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item svg { flex: none; width: 16px; height: 16px; color: var(--ink-soft); }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item:hover { background: var(--nav-hover); color: var(--ink); }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item[aria-current] { background: var(--nav-active); color: var(--ink); }
  ${SHELL} :is(.account-global-popover, .navigator-personal) .account-global-item:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  ${SHELL} .account-global-popover .plugin-rail-update-count { position: static; margin-left: auto; }
  ${SHELL} .account-global-popover > .account-global-item:last-of-type { margin-bottom: 4px; }
  /* The person, under the project button: capabilities, settings, then who you are and where — nearest the button. */
  ${SHELL} .navigator-project-menu-popover .navigator-personal { display: grid; gap: 1px; margin-top: 4px; padding-top: 4px; box-shadow: inset 0 1px 0 var(--line); }
  ${SHELL} .navigator-personal .account-global-item { gap: 8px; }
  ${SHELL} .navigator-personal .account-global-item > svg { width: 16px; height: 16px; }
  ${SHELL} .navigator-personal .personal-account { height: 44px; margin-top: 4px; box-shadow: 0 -3px 0 -2px var(--line); }
  ${SHELL} .navigator-personal .personal-account-avatar { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: 50%; background: var(--nav-active); color: var(--ink-soft); }
  ${SHELL} .navigator-personal .personal-account-avatar svg { width: 14px; height: 14px; }
  ${SHELL} .navigator-personal .personal-account-copy { display: grid; gap: 0; min-width: 0; text-align: left; line-height: 16px; }
  ${SHELL} .navigator-personal .personal-account-copy strong { font-weight: 500; font-size: 13px; color: var(--ink); }
  ${SHELL} .navigator-personal .personal-account-copy small { font-size: 11px; color: var(--muted); }

  /* The Dock: 项目主页, the one fixed place. A short rule parts it from the menu. */
  ${SHELL} .dock-pins { position: relative; display: flex; flex: 0 1 auto; align-items: center; gap: 4px; min-width: 0; height: 44px; margin-left: 12px; padding: 0; border-radius: 0; background: transparent; box-shadow: none; }
  ${SHELL} .dock-pins::before { content: ""; position: absolute; left: -9px; top: 12px; width: 1px; height: 20px; background: var(--line-strong); pointer-events: none; }
  ${SHELL} .dock-pins:empty { display: none; }

  /* The resident Assistant: the platform composer (unified-input K3) as wide as its column allows; the bar keeps its rest
     height and grows with it. */
  ${SHELL} .bar-center > .assistant-composer { position: relative; padding-block: var(--bar-gap); }
  ${SHELL} .assistant-composer > .mw-composer { width: 100%; }
  /* The receipt chip above the input (specs/ai-input-receipts §4.1; 2026-11-09 audit fix): shown only while a question waits, its words
     are what the next Send does and one click switches it. 44px to a finger, as every target. */
  ${SHELL} .assistant-composer > .assistant-answer {
    display: inline-flex; align-items: center; max-width: calc(100% - 12px); height: 28px; margin: 0 0 4px 6px; padding: 0 8px;
    border: 0; border-radius: 7px; background: var(--nav-hover); color: var(--ink-soft);
    font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  ${SHELL} .assistant-composer > .assistant-answer[hidden] { display: none; }
  ${SHELL} .assistant-composer > .assistant-answer:hover { background: var(--nav-active); color: var(--ink); }
  /* A page in front takes the input (one input, O2): the Assistant's own parts around the box are not about it. */
  ${SHELL} [data-assistant-island][data-receiver="page"] :is(.assistant-context-strip, .assistant-next-row, .assistant-answer) { display: none !important; }
  ${SHELL} .assistant-composer > .assistant-answer:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  @media (max-width: 600px), (pointer: coarse) { ${SHELL} .assistant-composer > .assistant-answer { height: 44px; } }
  /* Its menus (＋, @, the delivery ▾) rise over the open Assistant panel above the bar (z 50), as the island's menus did (z 60). */
  ${SHELL} .assistant-composer :is(.mw-compose__menu, .mw-composer__controls) { z-index: 60; }
  /* At rest the bar's input is one row at every size (user 2026-11-10, one input): ＋, who it goes to, the hint, the scene
     controls, send; writing grows it. Only the bar has this class, so the short scope. */${composerRestRules(RESTING_ASSISTANT)}
  /* Where the one row cannot hold them and still leave the words their room, the scene controls wait behind 更多 (the bar has no
     side columns since its plugin icons moved up, so its box is wider than the narrow box's 480px, but not wide enough for them). */
  @container mw-composer (max-width: 600px) {${composerFoldRules(RESTING_ASSISTANT)} }
  /* The role choice sits with the receiver. Opening the details panel takes over the choice without shifting the input's right edge. */
  ${RESTING_ASSISTANT_WITH_ROLE} > .mw-composer__box { grid-template-columns: auto var(--bar-receiver-track, auto) auto minmax(var(--bar-input-minimum, 0px), 1fr) auto; }
  ${RESTING_ASSISTANT_WITH_ROLE} .mw-composer__text { grid-column: 4; }
  ${RESTING_ASSISTANT_WITH_ROLE} :is(.mw-composer__more, .mw-composer__controls) { grid-column: 3; }
  @media (min-width: 601px) { ${SHELL} .assistant-composer > .mw-composer[data-rest] > .mw-composer__box { box-sizing: border-box; min-height: var(--bar-row); } }
  /* A fine pointer keeps the bar's sizes from 601px (touch-targets.ts): at rest the box's buttons follow --bar-row rather than the
     narrow window's 44px controls, so in a short window the input is the Dock's height too and the work keeps those 8px. */
  @media (min-width: 601px) and (max-width: 760px) and (pointer: fine) {
    ${SHELL} .assistant-composer > .mw-composer[data-rest] > .mw-composer__box { --control-h: min(44px, calc(var(--bar-row) - 4px)); }
    ${SHELL} .assistant-composer > .mw-composer[data-rest] > .mw-composer__box .mw-btn--primary { min-height: var(--control-h); }
  }
  /* The receiver's name opens its conversation (the island's click). At rest, one row, a long name (a session titled by its task)
     gives way to the hint beside it: about nine characters, the rest under the pointer. */
  ${SHELL} .assistant-composer .mw-composer__to .mw-tag { cursor: pointer; }
  ${SHELL} .assistant-composer > .mw-composer[data-rest] .mw-composer__to .mw-tag { max-width: 9em; }
  @media (max-width: 600px), (pointer: coarse) {${composerRestTouch(RESTING_ASSISTANT)}
    /* Reserve the 44px input plus its inline padding; the receiver's name gives way when the More button needs a column. */
    ${SHELL} ${RESTING_ASSISTANT} > .mw-composer__box {
      --bar-receiver-track: minmax(0, max-content); --bar-input-minimum: 58px;
      grid-template-columns: auto var(--bar-receiver-track) minmax(var(--bar-input-minimum), 1fr) auto auto;
    }
    ${SHELL} .assistant-composer > .mw-composer[data-rest] .mw-composer__to .mw-tag { max-width: min(100%, 9em); }
  }
  /* 「发给」 (one input, O4): the platform's menu in the top layer, risen from the tag (the island places it), the receiver now on the nav's active wash. */
  ${SHELL} .assistant-send-to:popover-open { position: fixed; inset: auto; margin: 0; max-height: min(440px, 60vh); overflow-y: auto; animation-name: craft-rise-from-bar; }
  ${SHELL} .assistant-send-to .mw-menu__item[aria-checked="true"] { background: var(--nav-active); }
  ${SHELL} .assistant-send-to .mw-menu__shortcut { display: inline-grid; place-items: center; }
  ${SHELL} .assistant-send-to .mw-menu__shortcut svg { width: 14px; height: 14px; color: var(--ink-soft); }
  /* A short window gives its height to writing (DESIGN.md → Layout, ≤ 560px tall): at rest the composer is one row (its own
     rule, composer-styles.ts); once something is written it starts at one line and sits tighter, so the panel above keeps room;
     it still grows with what is written, and its targets keep their size: the text row's top padding moves into the input, so the
     input itself stays the target (30px with a mouse, 44px to a finger). */
  @media (max-height: 560px) {
    ${SHELL} .bar-center > .assistant-composer { padding-block: 4px var(--bar-gap); }
    ${SHELL} .bar-center > .assistant-composer:has(> .mw-composer[data-rest]) { padding-block: var(--bar-gap); }
    ${SHELL} .assistant-composer > .mw-composer:not([data-rest]) { gap: 2px; }
    ${SHELL} .assistant-composer > .mw-composer:not([data-rest]) .mw-composer__text { padding-top: 0; }
    ${SHELL} .assistant-composer > .mw-composer:not([data-rest]) .mw-composer__text > .mw-composer__input:not(#mw-composer) { box-sizing: border-box; min-height: 30px; padding-block: 6px 2px; }
    ${SHELL} .assistant-composer > .mw-composer:not([data-rest]) .mw-composer__foot { padding-block: 2px 4px; }
  }
  @media (max-height: 560px) and (pointer: coarse), (max-height: 560px) and (max-width: 600px) {
    ${SHELL} .assistant-composer > .mw-composer:not([data-rest]) .mw-composer__text > .mw-composer__input:not(#mw-composer) { min-height: 44px; }
  }
  ${SHELL} .plugin-picker { position: relative; flex: none; min-width: 0; max-width: 46%; padding-right: 8px; }
  ${SHELL} .plugin-picker::after { content: ""; position: absolute; right: 0; top: 50%; width: 1px; height: 18px; margin-top: -8px; background: var(--line); pointer-events: none; }
  ${SHELL} .plugin-picker-trigger {
    display: flex; align-items: center; gap: 8px; max-width: 100%; height: 34px; padding: 0 8px; border: 0; border-radius: 9px;
    background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-move) var(--ease-quint);
  }
  ${SHELL} .plugin-picker-trigger:hover, ${SHELL} .plugin-picker-trigger[aria-expanded="true"] { background: var(--rail); color: var(--ink); }
  ${SHELL} .plugin-picker-trigger > svg { flex: none; width: 12px; height: 12px; color: var(--muted); transition: transform var(--dur-move) var(--ease-quint); }
  ${SHELL} .plugin-picker-trigger[aria-expanded="true"] > svg:last-child { transform: rotate(180deg); }
  ${SHELL} .plugin-picker-current { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
  ${SHELL} .plugin-picker-chip { display: inline-flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; color: inherit; }
  ${SHELL} .plugin-picker-chip svg { flex: none; width: 16px; height: 16px; }
  /* Split work area: one chip per pane; the focused pane reads darker. */
  ${SHELL} .is-split .plugin-picker-chip { padding: 0 8px; border-radius: 6px; color: var(--muted); }
  ${SHELL} .is-split .plugin-picker-chip.is-focused { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
  ${SHELL} .plugin-picker-trigger:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  html ${SHELL} .workbench-header .plugin-picker-popover {
    position: fixed; z-index: 60; left: var(--sheet-inset); top: calc(var(--desktop-titlebar-height, 44px) + 4px); width: 560px; max-height: min(80dvh, 760px, calc(100dvh - var(--desktop-titlebar-height, 0px) - var(--dock-h, 76px) - 32px)); overflow: auto; padding: 8px;
    border-radius: 14px; background: var(--paper); box-shadow: var(--lift-3);
  }
  html ${SHELL} .workbench-header .plugin-picker-popover[hidden] { display: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail { position: static; display: block; width: auto; height: auto; overflow: visible; background: transparent; border: 0; padding: 0; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail::before { content: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items { display: flex; flex-direction: column; align-items: stretch; gap: 1px; padding: 0; overflow: visible; background: transparent; box-shadow: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items [data-rail-zone] { display: flex !important; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items p[data-rail-zone] { display: block !important; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-toggle { display: none !important; }
  /* A launcher: two columns of entries, each a name with one line saying what the person gets there. */
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 8px; }
  @media (min-width: 1100px) {
    html ${SHELL} .workbench-header .plugin-picker-popover { width: 880px; }
    html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  /* Each entry ends in a button, so a wide window gives the names and their one line more room. */
  @media (min-width: 1360px) {
    html ${SHELL} .workbench-header .plugin-picker-popover { width: 980px; }
  }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items p[data-rail-zone] { grid-column: 1 / -1; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-item[data-rail-zone] {
    display: grid !important; grid-template-columns: 16px minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 12px; row-gap: 0; align-items: center; align-content: center;
    width: 100%; height: auto; min-height: 44px; padding: 4px 12px; border-radius: 8px; text-align: left;
  }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-item > span { position: static; width: auto; height: auto; margin: 0; clip: auto; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 13px; line-height: 18px; color: var(--ink); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-item .plugin-rail-hint { display: block; grid-column: 2; grid-row: 2; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; line-height: 16px; color: var(--muted); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-item:not(:has(.plugin-rail-hint)) { grid-template-rows: auto; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-item svg { grid-row: 1; width: 16px; height: 16px; color: var(--ink-soft); }
  html ${SHELL} .workbench-header .plugin-picker-popover :is(.plugin-rail-group, .plugin-rail-subgroup) {
    width: auto; height: auto; margin: 8px 0 4px; padding: 0 12px; background: none; overflow: visible; color: var(--muted); font-size: 11px; font-weight: 500; line-height: 18px;
  }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items[data-seg-thumb]::before { display: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-item[aria-current] { background: var(--nav-active); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-item[aria-current] > span { color: var(--ink); font-weight: 500; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-item[aria-current] svg { color: var(--ink); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-item:not([aria-current]):hover { background: var(--nav-hover); }
  /* One tile per plugin: the entry, and at its end two small buttons (keep it in the Dock; add it to / remove it from the
     project) that are there only while the tile is looked at (the pointer on it, or keyboard focus within; a press leaves no trace). The row yields to them the way DropAgent's directory rows do:
     its text gives up the room at once, the buttons ease in, and nothing slides under the pointer. */
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile { position: relative; min-width: 0; border-radius: 8px; transition: background-color var(--dur-hover) var(--ease-quint); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile > .plugin-rail-item[data-rail-zone] { width: 100%; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile:has(> .plugin-rail-item[aria-current]) { background: var(--nav-active); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile:not(:has(> .plugin-rail-item[aria-current])):hover { background: var(--nav-hover); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile > .plugin-rail-item:is([aria-current], :hover) { background: transparent; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile:is(:hover, :has(:focus-visible), .is-confirming) > .plugin-rail-item[data-rail-zone] { padding-right: var(--tile-yield, 72px); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-ops { position: absolute; top: 0; right: 6px; bottom: 0; display: flex; align-items: center; gap: 4px; pointer-events: none; }
  /* The two buttons are the floor's size (--control-h: 32px, 28px compact; 44px on touch, in touch-targets.ts), and the row gives up their room. */
  .plugin-picker-popover { --ops-btn: var(--control-h, 32px); --tile-yield: calc(var(--ops-btn) * 2 + 16px); }
  /* A plugin that lets a person begin something carries that button first (project-start-entries.ts): the row gives up its room too. */
  .plugin-picker-popover .plugin-rail-tile:has(> .plugin-rail-ops > .rail-start) { --tile-yield: calc(var(--ops-btn) * (2 + var(--rail-starts, 1)) + 16px + 4px * var(--rail-starts, 1)); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-ops > .mw-btn {
    width: var(--ops-btn); min-width: var(--ops-btn); min-height: var(--ops-btn);
    opacity: 0; transform: translateX(8px) scale(.92);
    transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-move) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
  }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-ops > .mw-btn:disabled { --ops-opacity: .4; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:is(:hover, :has(:focus-visible), .is-confirming) > .plugin-rail-ops { pointer-events: auto; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:is(:hover, :has(:focus-visible), .is-confirming) > .plugin-rail-ops > .mw-btn { opacity: var(--ops-opacity, 1); transform: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:is(:hover, :has(:focus-visible), .is-confirming) > .plugin-rail-ops > .mw-btn + .mw-btn { transition-delay: 32ms, 32ms, 0s, 0s; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:is(:hover, :has(:focus-visible), .is-confirming) > .plugin-rail-ops > .mw-btn:active:not(:disabled) { transform: scale(.94); transition-duration: var(--dur-press); transition-delay: 0s; }
  /* The toggle holds both a plus and a trash can and shows the one that fits — the plus while the plugin is not in the project,
     a red trash can once it is — swapping in place (opacity and transform only). */
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-toggle svg { width: 14px; height: 14px; transition: transform var(--dur-move) var(--ease-spring); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-toggle { display: inline-grid; place-items: center; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-toggle > svg { grid-area: 1 / 1; transition: opacity var(--dur-hover) var(--ease-quint), transform var(--dur-move) var(--ease-spring); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available .plugin-toggle > .plugin-toggle-remove { opacity: 0; transform: scale(.5) rotate(-18deg); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:not(.is-available) .plugin-toggle > .plugin-toggle-add { opacity: 0; transform: scale(.5) rotate(45deg); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:not(.is-available) .plugin-toggle:not(:disabled) { color: var(--red); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile:not(.is-available, .is-confirming) .plugin-toggle:not(:disabled):hover { background: color-mix(in srgb, var(--red) 13%, var(--control-fill)); }
  /* Not in this project: the whole entry is grey and inert; it wakes (tone only) when the plugin comes in. */
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile .plugin-rail-item > span,
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile .plugin-rail-item > svg,
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile .plugin-rail-hint { transition: color var(--dur-move) var(--ease-quint); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available > .plugin-rail-item { cursor: default; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available .plugin-rail-item > span,
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available .plugin-rail-item > svg,
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available .plugin-rail-hint { color: var(--faint); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-available:hover { background: transparent; }
  /* Removing asks once, in the tile's own second line: the hint gives way to what will go, the trash can fills red. */
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-confirm { grid-row: 2; grid-column: 2; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; line-height: 16px; color: var(--tone-blocked); opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint); pointer-events: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile .plugin-rail-hint { transition: opacity var(--dur-hover) var(--ease-quint), color var(--dur-move) var(--ease-quint); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-confirming .plugin-rail-hint { opacity: 0; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-confirming .plugin-rail-confirm { opacity: 1; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-confirming .plugin-toggle:not(:disabled) { border-color: var(--danger-action); background: var(--danger-action); color: var(--danger-action-ink); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-retained > .plugin-rail-item { grid-template-columns: 16px minmax(0, 1fr) auto; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-retained .plugin-rail-item > span.plugin-rail-retained { grid-column: 3; grid-row: 1 / -1; align-self: center; overflow: visible; color: var(--muted); transition: opacity var(--dur-hover) var(--ease-quint); }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-retained:is(:hover, :has(:focus-visible)) .plugin-rail-retained { opacity: 0; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-busy > .plugin-rail-ops { pointer-events: none; }
  html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-tile.is-busy > .plugin-rail-ops > .mw-btn { --ops-opacity: .55; }
  /* Without a pointer to look with, the buttons stay and the row keeps their room. */
  @media (hover: none) {
    html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items .plugin-rail-tile > .plugin-rail-item[data-rail-zone] { padding-right: var(--tile-yield, 72px); }
    html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-ops { pointer-events: auto; }
    html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-ops > .mw-btn { opacity: var(--ops-opacity, 1); transform: none; }
  }
  /* The switcher at the bar's left: where you are, and every plugin; at its head, search and the market and the studio. */
  ${SHELL} .bar-start .plugin-picker { flex: none; max-width: 60%; }
  ${SHELL} .plugin-picker-all { display: none; }
  ${SHELL} .plugin-picker-all svg { width: 20px; height: 20px; stroke-width: 1.6; }
  ${SHELL} .bar-start .plugin-picker-trigger { height: var(--dock-btn, 38px); position: relative; }
  ${SHELL} .plugin-picker[data-market-updates] > .plugin-picker-trigger::after {
    content: ""; position: absolute; top: 7px; right: 5px; width: 6px; height: 6px; border-radius: 50%; background: var(--accent);
  }
  /* The head: search, and beside it the two ways to get more plugins — the market and the studio — as buttons, not rows among
     the places. Where the room runs out the buttons wrap under search; on a window it stays in view while a long list scrolls
     under it (and what is scrolled to keeps clear of it). */
  html ${SHELL} .workbench-header .plugin-picker-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: -8px -8px 0; padding: 8px 8px 6px; border-radius: 14px 14px 0 0; background: var(--paper); }
  @media (min-width: 761px) {
    html ${SHELL} .workbench-header .plugin-picker-popover { scroll-padding-top: 52px; }
    html ${SHELL} .workbench-header .plugin-picker-head { position: sticky; top: -8px; z-index: 3; }
  }
  html ${SHELL} .workbench-header .plugin-picker-head .plugin-picker-search { flex: 1 1 200px; width: auto; min-width: 0; margin: 0; }
  html ${SHELL} .workbench-header .plugin-picker-extend { flex: 0 1 auto; display: flex; gap: 8px; min-width: 0; }
  html ${SHELL} .workbench-header .plugin-picker-extend .plugin-picker-extend-btn { flex: 1 1 auto; justify-content: flex-start; gap: 8px; height: var(--menu-row, 34px); min-height: var(--menu-row, 34px); padding: 0 12px; border-radius: 8px; font-size: 13px; white-space: nowrap; }
  html ${SHELL} .workbench-header .plugin-picker-extend .plugin-picker-extend-btn svg { width: 15px; height: 15px; color: var(--ink-soft); }
  html ${SHELL} .workbench-header .plugin-picker-extend .plugin-picker-extend-btn[aria-current] { background: var(--nav-active); box-shadow: inset 0 0 0 1px var(--line-strong); }
  html ${SHELL} .workbench-header .plugin-picker-extend .plugin-picker-extend-btn[aria-current] svg { color: var(--ink); }
  html ${SHELL} .workbench-header .plugin-picker-extend .plugin-rail-update-count { position: static; margin-left: 2px; }
  /* Search heads the list: finding a place is part of going there (⌘K opens it from anywhere). */
  html ${SHELL} .workbench-header .plugin-picker-search { display: flex; align-items: center; gap: 8px; width: 100%; height: 34px; margin: 0 0 6px; padding: 0 10px; border: 0; border-radius: 8px;
    background: var(--wash); color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
  html ${SHELL} .workbench-header .plugin-picker-search:hover { background: var(--nav-hover); color: var(--ink); }
  html ${SHELL} .workbench-header .plugin-picker-search:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  html ${SHELL} .workbench-header .plugin-picker-search svg { flex: none; width: 15px; height: 15px; }
  html ${SHELL} .workbench-header .plugin-picker-search > span { flex: 1; text-align: left; }
  html ${SHELL} .workbench-header .plugin-picker-search kbd { padding: 0 4px; border-radius: 4px; box-shadow: inset 0 0 0 1px var(--line-strong); font: inherit; font-size: 11px; line-height: 16px; }
  @media (hover: none) { html ${SHELL} .workbench-header .plugin-picker-search kbd { display: none; } }
  /* The conversation opens upward from the input in two columns (DESIGN.md「The conversation」): the conversation column —
     one line that names what is talked about, then only what was said — and the information column to its right: what is
     known about the thing in front, or one of the three lists, chosen by the tabs at its top. There is no tab row. Its height
     follows what it holds, between a floor and the work surface's top. Where it stands against the input and the card stack
     is the work line's (apps/workbench styles/work-line.ts); here it is one sheet a little wider than the input. */
  ${ASSIST} .assistant-panel {
    --assistant-side-w: 272px;
    /* No higher than the title bar, or than a settings return bar's foot while one shows (--return-bar-bottom, settings-return.ts), so 回去 stays in reach. */
    --assistant-room-y: calc(100dvh - max(var(--desktop-titlebar-height, 0px), var(--return-bar-bottom, 0px)) - var(--dock-h, 76px) - 32px);
    position: absolute; z-index: 50; left: -40px; right: -40px; bottom: calc(100% + 8px + var(--next-row, 0px) + var(--context-row, 0px)); display: flex; flex-direction: column; overflow: hidden;
    min-height: min(480px, var(--assistant-room-y)); max-height: min(620px, var(--assistant-room-y));
    border-radius: 16px; background: var(--paper); box-shadow: var(--lift-3); transform-origin: bottom center; animation: craft-dock-rise var(--dur-move) var(--ease-quint) both;
  }
  ${ASSIST} .assistant-panel[hidden] { display: none; }
  /* Maximised: up to the tab strip (the height is measured, assistant-stage.ts); the work surface and the side give way and come back as they were. */
  ${ASSIST} .assistant-panel[data-max] { height: var(--assistant-max-h, 620px); max-height: none; animation: none; }
  ${ASSIST}[data-assistant-max] :is([data-plugin-stage], [data-side-panel], .side-panel-divider) { visibility: hidden; }
  /* The conversation column's one line (helm.html .lv-t): the state mark, whose words these are, then what it is and where it is
     kept in a smaller hand; its three 28px keys stand at the top right, 8px in. */
  ${ASSIST} .assistant-head { position: relative; flex: none; display: flex; align-items: center; gap: 7px; height: 44px; min-width: 0; padding: 0 8px 0 20px; box-shadow: inset 0 -1px 0 var(--line); white-space: nowrap; }
  ${ASSIST} .assistant-head-mark { flex: none; display: inline-grid; place-items: center; color: var(--muted); }
  ${ASSIST} .assistant-head-mark:empty { display: none; }
  ${ASSIST} .assistant-head-mark svg { width: 14px; height: 14px; }
  ${ASSIST} .assistant-head-title { flex: 0 1 auto; min-width: 0; max-width: 62%; margin: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: 600; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-head-note { flex: 0 1000 auto; min-width: 0; overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-head-actions { flex: none; display: flex; align-items: center; gap: 2px; margin-left: auto; }
  ${ASSIST} .assistant-head .dock-window-action { position: relative; flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
  ${ASSIST} .assistant-head .dock-window-action[hidden] { display: none; }
  ${ASSIST} .assistant-head .dock-window-action:hover, ${ASSIST} .assistant-head .dock-window-action[aria-expanded="true"] { background: var(--control-fill, var(--nav-hover)); color: var(--ink); }
  ${ASSIST} .assistant-head .dock-window-action:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-head .dock-window-action svg { width: 14px; height: 14px; }
  /* The marks of a work in a list of works: waiting on you, running, news not yet seen, did not finish. */
  ${ASSIST} .assistant-tab-mark { flex: none; display: none; width: 20px; height: 20px; }
  ${ASSIST} [data-mark] .assistant-tab-mark { display: inline-block; }
  ${ASSIST} .assistant-more { position: absolute; z-index: 6; top: 40px; right: 8px; min-width: 168px; }
  ${ASSIST} .assistant-more[hidden] { display: none; }
  ${ASSIST} .assistant-side-dot { position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: var(--tone-attention, var(--amber, #c27c0e)); }
  ${ASSIST} .assistant-side-dot[hidden], ${ASSIST} .assistant-panel[data-side="open"] .assistant-side-dot { display: none; }
  /* The information column is always there on a window; a phone opens it over the conversation from this key, and has no maximise. */
  ${ASSIST} .assistant-panel[data-layout="split"] [data-assistant-side-toggle], ${ASSIST} .assistant-panel[data-layout="drawer"] :is([data-assistant-expand], [data-assistant-retract]) { display: none; }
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
  /* The body: the conversation, then the information column. On a phone the column lies over the conversation when asked for. */
  ${ASSIST} .assistant-body { position: relative; flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) var(--assistant-side-w); }
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-body { grid-template-columns: minmax(0, 1fr); }
  ${ASSIST} .assistant-main { position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  /* The information column (helm.html .lz): a shade back from the conversation, its cards 8px apart. It never sets the
     conversation's height (POLISH-17: the height follows what was said): its own content scrolls inside it. */
  ${ASSIST} .assistant-side { --sidebg: color-mix(in srgb, var(--ink) 3.5%, var(--popover)); container: info-col / size; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--sidebg); box-shadow: inset 1px 0 0 var(--line); color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side { position: absolute; z-index: 4; inset: 44px 0 0; display: none; }
  ${ASSIST} .assistant-panel[data-layout="drawer"]:is([data-side="open"]) .assistant-side, ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side:not([data-info="info"]) { display: flex; }
  /* The column's tabs (.zt): 信息, then the three lists with their counts, words on the column's own ground; the chosen one is a
     white pill. ← → move between them. */
  ${ASSIST} .info-tabs { flex: none; display: flex; gap: 2px; margin: -2px 0 -2px; white-space: nowrap; }
  ${ASSIST} .info-tab { flex: 1 1 auto; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; padding: 0 6px; border: 0; border-radius: 8px; background: none; color: var(--muted); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .info-tab > em { font-style: normal; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--faint); }
  ${ASSIST} .info-tab:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--ink); }
  ${ASSIST} .info-tab[aria-selected="true"] { background: var(--popover); color: var(--ink); font-weight: 600; box-shadow: 0 0 0 1px var(--line), var(--lift-1); }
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
  /* 上下文 (.zc.ctx): four quiet rows on the column's ground — the name, then its value at the right. */
  ${ASSIST} .info-context { padding: 4px 12px 0; }
  ${ASSIST} .info-context > h4 { margin: 0 0 5px; color: var(--muted); font-size: 12px; font-weight: 600; line-height: 16px; }
  ${ASSIST} .info-context > dl { margin: 0; }
  ${ASSIST} .info-context-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 25px; font-size: 13px; }
  ${ASSIST} .info-context-row[hidden] { display: none; }
  ${ASSIST} .info-context-row > dt { flex: none; color: var(--muted); }
  ${ASSIST} .info-context-row > dd { min-width: 0; margin: 0; overflow: hidden; color: var(--ink); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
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
  ${ASSIST} .assistant-strip[data-tone="waiting"] { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 11%, var(--paper)); }
  ${ASSIST} .assistant-strip[data-tone="running"] { background: color-mix(in srgb, var(--tone-done) 8%, var(--paper)); }
  ${ASSIST} .assistant-strip .assistant-state { flex: none; }
  ${ASSIST} .assistant-strip-now { flex: 1; min-width: 0; overflow: hidden; color: var(--ink-soft); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-strip-actions { flex: none; display: flex; align-items: center; gap: 4px; }
`;

/** The finish layer, second part: the resident Assistant panel (overview, steps, materials, the conversation, its choosers) up to the phone bar. */
const CRAFT_ASSISTANT_STYLES = `  /* 概况: the state, what it is doing now, where it belongs, who carries it, and what can be done to it now. */
  ${ASSIST} .assistant-summary { display: flex; flex-direction: column; gap: 2px; }
  ${ASSIST} .assistant-summary-state { margin: 0; }
  ${ASSIST} .assistant-summary-state:has(.assistant-state:empty) { display: none; }
  ${ASSIST} .assistant-summary-title { margin: 0; color: var(--ink); font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  ${ASSIST} .assistant-summary-now { margin: 2px 0 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  ${ASSIST} .assistant-summary-now[hidden] { display: none; }
  ${ASSIST} .assistant-summary-meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: 6px 10px; margin: 10px 0 0; }
  ${ASSIST} .assistant-summary-meta:empty { display: none; }
  ${ASSIST} .assistant-summary-meta dt { color: var(--muted); }
  ${ASSIST} .assistant-summary-meta dd { margin: 0; min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
  ${ASSIST} .assistant-summary-top { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-height: 22px; margin-bottom: 2px; }
  ${ASSIST} .assistant-summary-top:not(:has(.assistant-state:not(:empty), .assistant-control:not([hidden]))) { display: none; }
  ${ASSIST} .assistant-summary-controls { display: flex; flex-wrap: wrap; gap: 2px; margin-left: auto; }
  ${ASSIST} .assistant-control { height: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  ${ASSIST} .assistant-control[hidden] { display: none; }
  ${ASSIST} .assistant-control:hover { background: var(--nav-hover); color: var(--ink); }
  ${ASSIST} .assistant-control--stop:hover { color: var(--danger); }
  ${ASSIST} .assistant-control[data-assistant-control="resume"] { background: var(--ink); color: var(--paper); }
  ${ASSIST} .assistant-control:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  /* The work's state retains its label beside the shared ring. */
  ${ASSIST} :is(.assistant-summary, .assistant-strip) .assistant-state { display: inline-flex; align-items: center; gap: 6px; padding: 1px 8px 1px 7px; border-radius: 999px; background: var(--wash); color: var(--ink-soft); font-size: 11px; line-height: 18px; white-space: nowrap; }
  ${ASSIST} :is(.assistant-summary, .assistant-strip) .assistant-state:is([data-state="waiting-input"], [data-state="waiting-review"], [data-state="needs-check"]) { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 13%, transparent); color: var(--ink); }
  /* One row of equal parts, however many choices: five Coding modes fit the side pane without wrapping. */
  ${ASSIST} .assistant-segmented { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; padding: 2px; border-radius: 8px; background: var(--wash); }
  ${ASSIST} .assistant-segment { min-width: 0; height: 28px; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
  ${ASSIST} .assistant-segment:hover:not(:disabled) { color: var(--ink); }
  ${ASSIST} .assistant-segment[aria-pressed="true"] { background: var(--paper); color: var(--ink); box-shadow: 0 0 0 1px var(--line); }
  ${ASSIST} .assistant-segment:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-summary-meta .mw-select-picker { width: 100%; min-width: 0; }
  ${ASSIST} .assistant-summary-meta :is(select.mw-select, .mw-select-picker__trigger) { width: 100%; min-width: 0; height: 28px; min-height: 28px; font-size: 12px; }
  /* 路径 · 材料 · 成果: each a heading, small groups, and one line per thing with what can be done to it. */
  ${ASSIST} .assistant-block[hidden] { display: none; }
  ${ASSIST} .assistant-block-head { display: flex; align-items: center; gap: 6px; width: 100%; margin: 0; padding: 12px 0 4px; border: 0; border-radius: 0; background: transparent; box-shadow: inset 0 1px 0 var(--line); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
  ${ASSIST} .assistant-block-head:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  ${ASSIST} .assistant-block-chevron { flex: none; display: inline-grid; place-items: center; width: 12px; height: 12px; color: var(--muted); }
  ${ASSIST} .assistant-block-chevron::before { content: "›"; font-size: 13px; line-height: 1; transform: rotate(90deg); transition: transform var(--dur-move) var(--ease-quint); }
  ${ASSIST} .assistant-block-head[aria-expanded="false"] .assistant-block-chevron::before { transform: none; }
  ${ASSIST} .assistant-block-head:hover .assistant-block-chevron { color: var(--ink); }
  ${ASSIST} .assistant-block:not([hidden], .assistant-block--usage) { display: block; }
  ${ASSIST} .assistant-block > .mw-collapsible { padding-top: 0; }
  ${ASSIST} .assistant-block-head { list-style: none; }
  ${ASSIST} .assistant-block-head::-webkit-details-marker { display: none; }
  ${ASSIST} .assistant-block-title { color: var(--ink); font-size: 12px; font-weight: 600; }
  ${ASSIST} .assistant-block-sub { margin: 8px 0 2px; color: var(--faint); font-size: 11px; }
  /* The name opens what it names, and its target is the whole row; the row's own actions sit above it. */
  ${ASSIST} .assistant-side-action { flex: none; height: 28px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 5px; background: transparent; color: var(--accent, var(--ink)); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
  ${ASSIST} .assistant-side-action:hover:not(:disabled) { background: var(--nav-active); }
  ${ASSIST} .assistant-side-action { transition: background-color var(--dur-hover) var(--ease-quint), opacity var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  ${ASSIST} .assistant-side-action[aria-busy="true"] { color: var(--muted); cursor: progress; }
  /* Stop, take back and cancel wait for the pointer or keyboard to reach the row; touch screens always show them. */
  ${ASSIST} .assistant-side-action.is-quiet { opacity: 0; }
  ${ASSIST} :is(.assistant-item, .assistant-subtask):is(:hover, :focus-within) .assistant-side-action.is-quiet { opacity: 1; }
  @media (hover: none) { ${ASSIST} .assistant-side-action.is-quiet { opacity: 1; } }
  ${ASSIST} .assistant-side-action:disabled { color: var(--muted); cursor: default; }
  ${ASSIST} .assistant-side-action:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-block--usage[hidden] { display: none; }
  ${ASSIST} .assistant-usage > summary { display: flex; align-items: center; gap: 6px; padding-top: 12px; box-shadow: inset 0 1px 0 var(--line); color: var(--muted); list-style: none; cursor: pointer; }
  ${ASSIST} .assistant-usage > summary::-webkit-details-marker { display: none; }
  ${ASSIST} .assistant-usage > summary::before { content: "›"; display: inline-grid; place-items: center; width: 12px; font-size: 13px; line-height: 1; transition: transform var(--dur-move) var(--ease-quint); }
  ${ASSIST} .assistant-usage[open] > summary::before { transform: rotate(90deg); }
  ${ASSIST} .assistant-usage > summary:hover { color: var(--ink); }
  ${ASSIST} .assistant-usage > summary:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  ${ASSIST} .assistant-usage-form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 0 2px; }
  ${ASSIST} .assistant-usage-input { width: 9em; min-width: 0; padding: 3px 6px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface, transparent); color: var(--ink); font: inherit; font-size: 12px; }
  ${ASSIST} .assistant-round-executor { margin: 0 0 4px; font-size: 11px; color: var(--muted); }

  /* The side pane speaks in shapes, not only lines: the overview is a card toned by the state; what waits on you are
     cards with their buttons; the path is a line with markers; materials drop into a zone and sit as tiles; results are
     cards you open or take back. Colour only says state: amber waits on you, green is done, copper is a suggestion. */
  ${ASSIST} .assistant-summary { padding: 12px; border-radius: 12px; background: var(--wash); transition: background-color var(--dur-move) var(--ease-quint); }
  ${ASSIST} .assistant-summary[data-tone="waiting"] { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 11%, var(--paper)); }
  ${ASSIST} .assistant-summary[data-tone="running"] { background: color-mix(in srgb, var(--tone-done) 8%, var(--paper)); }
  ${ASSIST} .assistant-summary[data-tone="failed"] { background: color-mix(in srgb, var(--tone-blocked, #c53030) 8%, var(--paper)); }
  ${ASSIST} :is(.assistant-summary, .assistant-strip) .assistant-state { background: var(--paper); }
  ${ASSIST} .assistant-summary .assistant-summary-meta { margin-top: 12px; padding-top: 10px; box-shadow: inset 0 1px 0 color-mix(in srgb, var(--ink) 8%, transparent); }
  ${ASSIST} .assistant-glyph-icon { display: inline-grid; place-items: center; flex: none; }
  ${ASSIST} .assistant-glyph-icon svg { width: 15px; height: 15px; }
  ${ASSIST} .assistant-glyph { flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--wash); color: var(--ink-soft); }
  ${ASSIST} .assistant-glyph.is-attention { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 15%, transparent); color: var(--tone-attention, #c27c0e); }
  ${ASSIST} .assistant-glyph.is-done { background: color-mix(in srgb, var(--tone-done) 14%, transparent); color: var(--tone-done); }
  ${ASSIST} .assistant-glyph.is-suggest { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
  ${ASSIST} .assistant-glyph.is-blocked { background: color-mix(in srgb, var(--tone-blocked, #c53030) 12%, transparent); color: var(--tone-blocked, #c53030); }
  ${ASSIST} .assistant-state-ring { display: inline-flex; width: 20px; height: 20px; flex: none; }
  /* Block headings carry a glyph and a badge; the one that waits on you does not fold. */
  ${ASSIST} .assistant-block-head .assistant-glyph-icon { color: var(--muted); }
  ${ASSIST} .assistant-block-head.is-fixed { cursor: default; }
  ${ASSIST} .assistant-block-head.is-fixed .assistant-glyph-icon { color: var(--tone-attention, #c27c0e); }
  ${ASSIST} .assistant-block-badge { margin-left: auto; padding: 0 8px; border-radius: 999px; background: var(--wash); color: var(--muted); font-size: 11px; font-weight: 400; line-height: 18px; white-space: nowrap; }
  ${ASSIST} .assistant-block-badge.is-attention { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 15%, transparent); color: var(--tone-attention, #c27c0e); }
  ${ASSIST} .assistant-block--attention .assistant-block-head { box-shadow: none; padding-top: 2px; }
  /* The fold is a grid item and a grid: min-width 0 and a minmax(0, 1fr) column keep one long unwrapped card title from widening it past the side panel, where its actions slid under the thread. */
  ${ASSIST} .assistant-block-body { min-height: 0; min-width: 0; grid-template-columns: minmax(0, 1fr); overflow: clip; overflow-clip-margin: 6px; } ${ASSIST} .assistant-block-body::before { /* the space under the head is content, so the row clips it as it folds; nothing but the row moves */ content: ""; display: block; height: 6px; }
  ${ASSIST} .assistant-group-list { display: flex; flex-direction: column; gap: 10px; }
  ${ASSIST} .assistant-group > .assistant-block-sub { margin: 0 0 6px; }
  /* Cards: glyph, title and one line; the title opens it and the whole card is its target; actions sit above that. */
  ${ASSIST} .assistant-stack { display: flex; flex-direction: column; gap: 6px; }
  ${ASSIST} .assistant-item { position: relative; display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; background: var(--paper); box-shadow: 0 0 0 1px var(--line);
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .assistant-item.is-openable:hover { background: var(--nav-hover); box-shadow: 0 0 0 1px var(--line-strong); }
  ${ASSIST} .assistant-item.is-openable:active { background: var(--nav-active); }
  ${ASSIST} .assistant-item-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  ${ASSIST} .assistant-item-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1.45; }
  ${ASSIST} button.assistant-item-title { padding: 0; border: 0; background: transparent; font: inherit; font-size: 12px; font-weight: 500; text-align: left; cursor: pointer; }
  ${ASSIST} button.assistant-item-title::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
  ${ASSIST} button.assistant-item-title:focus-visible { outline: none; }
  ${ASSIST} :is(.assistant-item, .assistant-tile):has(> button.assistant-item-title:focus-visible, .assistant-item-text > button.assistant-item-title:focus-visible) { outline: var(--focus-stroke); outline-offset: 1px; }
  /* A result that can be picked up (W3-A3b): the card picks it, only its title opens it; picked, it is in hand. */
  ${ASSIST} .assistant-item[role="group"] { cursor: pointer; }
  ${ASSIST} .assistant-item[role="group"] button.assistant-item-title::after { content: none; }
  ${ASSIST} .assistant-item[role="group"] button.assistant-item-title:hover { text-decoration: underline; }
  ${ASSIST} .assistant-item[role="group"]:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  ${ASSIST} .assistant-item[aria-current="true"] { background: var(--accent-soft); box-shadow: 0 0 0 1px var(--accent); }
  ${ASSIST} .assistant-item-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 11px; }
  ${ASSIST} .assistant-item-sub.is-attention { color: var(--tone-attention, #b7791f); }
  ${ASSIST} .assistant-item-sub.is-blocked { color: var(--tone-blocked, var(--danger)); }
  ${ASSIST} .assistant-item-actions { position: relative; z-index: 1; flex: none; display: flex; align-items: center; gap: 4px; }
  ${ASSIST} .assistant-item.is-done .assistant-item-title { color: var(--muted); font-weight: 400; text-decoration: line-through; }
  ${ASSIST} .assistant-item.is-done .assistant-glyph { opacity: .6; }
  /* A card that waits on you: its words wrap, its buttons sit under them, and its edge is amber. */
  ${ASSIST} .assistant-item--ask { flex-wrap: wrap; align-items: flex-start; box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention, #c27c0e) 38%, var(--line)); }
  ${ASSIST} .assistant-item--ask:has(.assistant-glyph.is-suggest) { box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 32%, var(--line)); }
  ${ASSIST} .assistant-item--ask :is(.assistant-item-title, .assistant-item-sub) { white-space: normal; overflow-wrap: anywhere; }
  ${ASSIST} .assistant-item--ask .assistant-item-actions { flex-basis: 100%; padding-left: 38px; }
  /* Buttons on cards: primary is graphite, secondary a quiet outline, both with the shared press. */
  ${ASSIST} .assistant-side-action { display: inline-flex; align-items: center; gap: 4px; }
  ${ASSIST} .assistant-side-action .assistant-glyph-icon svg { width: 13px; height: 13px; }
  ${ASSIST} .assistant-side-action:is(.is-primary, .is-secondary) { height: 28px; padding: 0 10px; border-radius: 8px; font-size: 12px; }
  ${ASSIST} .assistant-side-action.is-primary { background: var(--ink); color: var(--paper); }
  ${ASSIST} .assistant-side-action.is-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 86%, var(--paper)); }
  ${ASSIST} .assistant-side-action.is-secondary { background: var(--paper); color: var(--ink); box-shadow: 0 0 0 1px var(--line-strong); }
  ${ASSIST} .assistant-side-action.is-secondary:hover:not(:disabled) { background: var(--nav-hover); }
  /* 路径: a vertical line; each step a marker on it — a glyph, or how many sub-tasks are done. */
  ${ASSIST} .assistant-timeline { position: relative; display: flex; flex-direction: column; gap: 14px; margin: 0; padding: 0 0 0 28px; list-style: none; }
  ${ASSIST} .assistant-timeline::before { content: ""; position: absolute; left: 10px; top: 12px; bottom: 12px; width: 1.5px; border-radius: 1px; background: var(--line-strong); }
  ${ASSIST} .assistant-step { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  ${ASSIST} .assistant-step-marker { position: absolute; left: -28px; top: -1px; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--paper);
    box-shadow: 0 0 0 1.5px var(--line-strong); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  ${ASSIST} .assistant-step-marker .assistant-glyph-icon svg { width: 12px; height: 12px; }
  ${ASSIST} .assistant-step-marker.is-attention { box-shadow: 0 0 0 1.5px var(--tone-attention, #c27c0e); color: var(--tone-attention, #c27c0e); }
  ${ASSIST} .assistant-step-marker.is-done { background: var(--tone-done); box-shadow: none; color: var(--paper); }
  ${ASSIST} .assistant-step-marker.is-later { box-shadow: none; outline: 1.5px dashed var(--line-strong); outline-offset: -1.5px; }
  ${ASSIST} .assistant-step-label { margin: 2px 0 0; color: var(--muted); font-size: 11px; line-height: 18px; }
  ${ASSIST} .assistant-progress { display: block; height: 4px; border-radius: 2px; background: var(--wash); overflow: hidden; }
  ${ASSIST} .assistant-progress > span { display: block; height: 100%; border-radius: inherit; background: var(--tone-done); }
  ${ASSIST} .assistant-subtask { position: relative; display: flex; align-items: center; gap: 8px; min-height: 28px; margin: 0 -6px; padding: 2px 6px; border-radius: 8px; transition: background-color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .assistant-subtask:hover { background: var(--nav-hover); }
  ${ASSIST} .assistant-subtask.is-attention { background: color-mix(in srgb, var(--tone-attention, #c27c0e) 9%, transparent); }
  ${ASSIST} .assistant-subtask-mark { flex: none; display: inline-grid; place-items: center; width: 16px; color: var(--muted); }
  ${ASSIST} .assistant-subtask-mark.is-done { color: var(--tone-done); }
  ${ASSIST} .assistant-subtask-mark.is-attention { color: var(--tone-attention, #c27c0e); }
  ${ASSIST} .assistant-subtask-mark.is-blocked { color: var(--tone-blocked, #c53030); }
  ${ASSIST} .assistant-subtask-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
  ${ASSIST} .assistant-subtask-name::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
  ${ASSIST} .assistant-subtask-name:focus-visible { outline: none; }
  ${ASSIST} .assistant-subtask:has(> .assistant-subtask-name:focus-visible) { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-subtask-state { flex: none; color: var(--muted); font-size: 11px; }
  ${ASSIST} .assistant-subtask.is-attention .assistant-subtask-state { color: var(--tone-attention, #b7791f); }
  ${ASSIST} .assistant-subtask .assistant-side-action { position: relative; z-index: 1; }
  /* 步骤: a checklist on the path; the step in hand reads stronger, one set aside is struck through. */
  ${ASSIST} span.assistant-subtask-name { cursor: default; }
  ${ASSIST} .assistant-step-item:not(.is-attention):hover { background: transparent; }
  ${ASSIST} .assistant-step-item.is-current .assistant-subtask-name { font-weight: 500; }
  ${ASSIST} .assistant-step-item.is-abandoned .assistant-subtask-name { color: var(--muted); text-decoration: line-through; }
  ${ASSIST} .assistant-step-item .assistant-subtask-mark.is-done + .assistant-subtask-name { color: var(--ink-soft); }
  /* The memories an answer was given, folded under it like its steps. */
  ${ASSIST} .assistant-memory { display: flex; align-items: baseline; gap: 6px; }
  ${ASSIST} .assistant-memory-scope { flex: none; padding: 0 5px; border-radius: 5px; box-shadow: 0 0 0 1px var(--line); color: var(--muted); font-size: 11px; line-height: 17px; }
  ${ASSIST} .assistant-memory-omitted { margin: 6px 0 0 12px; color: var(--faint); font-size: 11px; }
  ${ASSIST} .assistant-subtask:is(:hover, :focus-within) .assistant-side-action.is-quiet { opacity: 1; }
  /* 材料: the next Send's things in a zone files can be dropped on; what was used, as tiles two to a row. */
  ${ASSIST} .assistant-drop { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px dashed var(--line-strong); border-radius: 10px;
    transition: border-color var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .assistant-drop[data-dropping] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
  ${ASSIST} .assistant-drop-label { margin: 0; color: var(--faint); font-size: 11px; }
  ${ASSIST} .assistant-drop-hint { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; }
  ${ASSIST} .assistant-drop-hint > span:not(.assistant-glyph-icon) { flex: 1; min-width: 0; }
  ${ASSIST} .assistant-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  ${ASSIST} .assistant-tile { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; min-width: 0; padding: 8px; border-radius: 10px; box-shadow: 0 0 0 1px var(--line);
    transition: background-color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .assistant-tile > :is(.assistant-item-title, .assistant-item-sub) { max-width: 100%; }
  ${ASSIST} .assistant-tile.is-openable:hover { background: var(--nav-hover); }
  ${ASSIST} .assistant-tile.is-attention { box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention, #c27c0e) 38%, var(--line)); }
  /* The conversation reads like a document: headings, lists (nested, checklists), tables, quotes, rules and links from
     Markdown, code with its language, length, colours and a copy button. Nothing a model wrote becomes markup. */
  ${ASSIST} .assistant-rich :is(h3, h4, h5) { margin: 14px 0 6px; color: var(--ink); line-height: 1.4; }
  ${ASSIST} .assistant-rich > :first-child { margin-top: 0; }
  ${ASSIST} .assistant-rich h3 { font-size: 15px; font-weight: 600; }
  ${ASSIST} .assistant-rich h4 { font-size: 13px; font-weight: 600; }
  ${ASSIST} .assistant-rich h5 { font-size: 13px; font-weight: 500; color: var(--ink-soft); }
  ${ASSIST} .assistant-rich :is(ul, ol) :is(ul, ol) { margin: 2px 0 2px; }
  ${ASSIST} .assistant-rich li + li { margin-top: 2px; }
  ${ASSIST} .assistant-rich li::marker { color: var(--muted); }
  ${ASSIST} .assistant-rich .assistant-task { position: relative; list-style: none; margin-left: -18px; padding-left: 20px; }
  ${ASSIST} .assistant-task-box { position: absolute; left: 0; top: 0.36em; width: 12px; height: 12px; border-radius: 3px; box-shadow: inset 0 0 0 1.5px var(--line-strong); }
  ${ASSIST} .assistant-task.is-done { color: var(--muted); }
  ${ASSIST} .assistant-task.is-done .assistant-task-box { background: var(--tone-done); box-shadow: none; }
  ${ASSIST} .assistant-task.is-done .assistant-task-box::after { content: ""; position: absolute; left: 4px; top: 1.5px; width: 3px; height: 6px; border: solid var(--paper); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
  ${ASSIST} .assistant-task > ul, ${ASSIST} .assistant-task > ol { color: var(--ink); }
  ${ASSIST} .assistant-rich blockquote { margin: 0 0 8px; padding: 6px 12px; border-radius: 8px; background: var(--wash); color: var(--ink-soft); }
  ${ASSIST} .assistant-rich blockquote > :last-child { margin-bottom: 0; }
  ${ASSIST} .assistant-rich hr { height: 1px; margin: 12px 0; border: 0; background: var(--line); }
  ${ASSIST} .assistant-rich s { color: var(--muted); }
  ${ASSIST} .assistant-link { color: var(--accent); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--accent) 40%, transparent); text-underline-offset: 2px; overflow-wrap: anywhere; }
  ${ASSIST} .assistant-link:hover { text-decoration-color: currentColor; }
  ${ASSIST} .assistant-inline-object { display: inline-flex; align-items: center; gap: 4px; margin: 0 1px; padding: 0 6px; border: 0; border-radius: 6px; background: var(--wash); color: var(--ink); font: inherit;
    line-height: 1.5; vertical-align: baseline; cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} .assistant-inline-object:hover { background: var(--nav-active); }
  ${ASSIST} .assistant-inline-object:focus-visible { outline: var(--focus-stroke); outline-offset: 1px; }
  ${ASSIST} .assistant-inline-object svg { width: 13px; height: 13px; color: var(--muted); }
  ${ASSIST} .assistant-table { max-width: 100%; margin: 0 0 10px; overflow-x: auto; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); }
  ${ASSIST} .assistant-table table { width: 100%; border-collapse: collapse; font-size: 12px; }
  ${ASSIST} .assistant-table :is(th, td) { padding: 6px 10px; text-align: left; vertical-align: top; box-shadow: inset 0 -1px 0 var(--line); }
  ${ASSIST} .assistant-table th { background: var(--wash); color: var(--ink); font-weight: 600; white-space: nowrap; }
  ${ASSIST} .assistant-table tr:last-child td { box-shadow: none; }
  ${ASSIST} .assistant-code { position: relative; margin: 0 0 10px; overflow: hidden; border-radius: 10px; box-shadow: 0 0 0 1px var(--line); background: var(--wash); }
  ${ASSIST} .assistant-code-head { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 6px 0 12px; box-shadow: inset 0 -1px 0 var(--line); color: var(--muted); font-size: 11px; }
  ${ASSIST} .assistant-code-lang { color: var(--ink-soft); font-weight: 500; }
  ${ASSIST} .assistant-code-lines { margin-right: auto; }
  ${ASSIST} .assistant-code-copy, ${ASSIST} .assistant-code-more { position: relative; height: 22px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  ${ASSIST} :is(.assistant-code-copy, .assistant-code-more):hover { background: var(--nav-hover); color: var(--ink); }
  ${ASSIST} .assistant-code-copy[data-copy=done] { color: var(--tone-done); }
  ${ASSIST} .assistant-rich .assistant-code pre, ${ASSIST} .assistant-code pre { margin: 0; padding: 10px 12px; border-radius: 0; background: transparent; overflow: auto; font-size: 12px; line-height: 1.55; tab-size: var(--code-tab, 4); }
  ${ASSIST} .assistant-code[data-folded] pre { max-height: 300px; overflow: hidden; }
  ${ASSIST} .assistant-code-more { display: block; width: 100%; height: 28px; border-radius: 0; box-shadow: inset 0 1px 0 var(--line); }
  /* Cards: one shape for every moment that asks something of you — a kicker saying what kind, a badge saying what act,
     the title, the body, the buttons, and a line on what happens when you press them. */
  ${ASSIST} .assistant-card { gap: 10px; padding: 12px 14px; border-radius: 12px; background: var(--paper); }
  ${ASSIST} .assistant-card-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
  ${ASSIST} .assistant-card-kicker { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; font-weight: 500; }
  ${ASSIST} .assistant-card-kicker .assistant-glyph-icon svg { width: 14px; height: 14px; }
  ${ASSIST} .assistant-card-kicker.is-attention { color: var(--tone-attention, #b7791f); }
  ${ASSIST} .assistant-card-kicker.is-blocked { color: var(--tone-blocked, var(--danger)); }
  ${ASSIST} .assistant-card-badge { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; padding: 0 8px; border-radius: 999px; background: var(--wash); color: var(--ink-soft); font-size: 11px; line-height: 20px; white-space: nowrap; }
  ${ASSIST} .assistant-card-badge .assistant-glyph-icon svg { width: 12px; height: 12px; }
  ${ASSIST} .assistant-card .assistant-card-title { color: var(--ink); font-size: 13px; font-weight: 600; line-height: 1.45; }
  ${ASSIST} .assistant-card-hint { margin: -2px 0 0; color: var(--faint); font-size: 11px; }
  ${ASSIST} .assistant-card:has(.assistant-card-kicker.is-attention) { box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone-attention, #c27c0e) 40%, var(--line)); }
  ${ASSIST} .assistant-field-label { margin: 0 0 4px; color: var(--muted); font-size: 11px; }
  ${ASSIST} .assistant-field-code .assistant-code { margin: 0; }
  ${ASSIST} .assistant-problem .assistant-card-kicker { margin-bottom: -2px; }
  /* What a message carried: chips with their kind; an object opens where it lives. */
  ${ASSIST} .assistant-attachments { align-self: flex-end; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; max-width: 85%; margin-top: -4px; }
  ${ASSIST} .assistant-attachment { display: inline-flex; align-items: center; gap: 5px; max-width: 220px; height: 24px; padding: 0 8px; border: 0; border-radius: 7px; background: var(--wash); color: var(--ink-soft); font: inherit; font-size: 11px; }
  ${ASSIST} button.assistant-attachment { cursor: pointer; transition: background-color var(--dur-hover) var(--ease-quint); }
  ${ASSIST} button.assistant-attachment:hover { background: var(--nav-active); color: var(--ink); }
  ${ASSIST} .assistant-attachment .assistant-glyph-icon svg { width: 13px; height: 13px; }
  ${ASSIST} .assistant-attachment-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-attachment.is-draft { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone-attention, #c27c0e) 40%, transparent); }
  ${ASSIST} .assistant-attachment.is-expired { color: var(--muted); text-decoration: line-through; text-decoration-color: color-mix(in srgb, currentColor 50%, transparent); }
  /* Each step of the process with the glyph of what it did; one still running turns. */
  ${ASSIST} .assistant-activity { display: flex; align-items: center; gap: 6px; }
  ${ASSIST} .assistant-activity .assistant-glyph-icon svg { width: 13px; height: 13px; }
  ${ASSIST} .assistant-activity .assistant-state-ring { width: 20px; height: 20px; }
  ${ASSIST} :is(.assistant-activity, .assistant-recovery > li)[data-state="unknown"] { color: var(--tone-attention, #b7791f); }
  /* Pressing gives a little everywhere in the panel, the same 130ms spring as the bar. */
  ${ASSIST} :is(.assistant-side-action, .assistant-segment, .assistant-head .dock-window-action, .assistant-control, .assistant-start, .assistant-copy):active:not(:disabled) { transform: scale(.94); }
  ${ASSIST} .assistant-head .dock-window-action { transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-spring); }
  ${ASSIST} .info-tab:active { transform: scale(.98); }
  ${ASSIST} .assistant-segment { transition: background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  /* Moving between works: the new work's content arrives; a drawer slides from its edge; the list grows from its button. */
  ${ASSIST} .assistant-panel[data-arrive] :is(.assistant-thread, .assistant-side) { animation: craft-rise var(--dur-move) var(--ease-quint); }
  ${ASSIST} .assistant-panel[data-layout="drawer"] .assistant-side { animation: assistant-drawer var(--dur-move) var(--ease-quint); }
  @keyframes assistant-drawer { from { opacity: .6; transform: translateX(16px); } to { opacity: 1; transform: none; } }
  ${ASSIST} .assistant-works:not([hidden]) { transform-origin: top right; animation: craft-drop var(--dur-move) var(--ease-quint); }
  ${ASSIST} :is(.assistant-thread > .assistant-card, .assistant-thread > .assistant-problem, .assistant-round > .assistant-msg, .assistant-round > .assistant-card) { animation: craft-rise var(--dur-move) var(--ease-quint); }
  /* “Go to it” marks what it took you to for a moment. */
  ${ASSIST} [data-flash] { outline: 2px solid transparent; outline-offset: 3px; animation: assistant-flash var(--dur-moment) var(--ease-quint); }
  @keyframes assistant-flash { 0%, 45% { outline-color: var(--accent); } 100% { outline-color: transparent; } }
  /* The key carries words, so it is wider than 32px: its bump is in the keyframes, on the curve that does not overshoot (POLISH-35). */
  ${ASSIST} .assistant-attention[data-bump] { animation: assistant-bump 420ms var(--ease-quint); }
  @keyframes assistant-bump { 0% { transform: scale(.82); } 60% { transform: scale(1.08); } 100% { transform: none; } }
  /* The pill at the foot of the conversation: what waits below, or news that arrived while reading above. */
  ${ASSIST} .assistant-main { position: relative; }
  ${ASSIST} .assistant-jump { position: absolute; z-index: 2; left: 50%; bottom: 12px; translate: -50% 0; height: 28px; padding: 0 14px; border: 0; border-radius: 999px; background: var(--ink); color: var(--paper); box-shadow: var(--lift-2);
    font: inherit; font-size: 12px; cursor: pointer; animation: craft-rise-from-bar var(--dur-move) var(--ease-quint); transition: transform var(--dur-press) var(--ease-quint); }
  ${ASSIST} .assistant-jump[hidden] { display: none; }
  ${ASSIST} .assistant-jump:active { transform: scale(.95); }
  ${ASSIST} .assistant-jump:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  /* A new work starts from this page's starting points or goes back to a recent work. */
  ${ASSIST} .assistant-empty-list { display: flex; flex-direction: column; gap: 4px; max-width: 520px; margin-top: 14px; }
  ${ASSIST} .assistant-empty-list:empty { display: none; }
  ${ASSIST} .assistant-event-hint { margin: 0; color: var(--ink-soft); }
  ${ASSIST} .assistant-event-hint[hidden] { display: none; }
  ${ASSIST} .assistant-empty-title { margin: 10px 0 2px; color: var(--faint); font-size: 11px; }
  ${ASSIST} .assistant-empty-title:first-child { margin-top: 0; }
  ${ASSIST} .assistant-start { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 6px 12px; border: 0; border-radius: 10px; background: var(--wash); color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  ${ASSIST} .assistant-start:hover { background: var(--nav-active); }
  ${ASSIST} .assistant-start:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-start-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  ${ASSIST} .assistant-start-state { flex: none; color: var(--muted); font-size: 12px; }
  ${ASSIST} .assistant-empty-list > :nth-child(-n + 4 of .assistant-start) {
    animation: craft-rise var(--dur-move) var(--ease-quint) both;
    &:nth-child(2 of .assistant-start) { animation-delay: var(--dur-stagger); }
    &:nth-child(3 of .assistant-start) { animation-delay: calc(var(--dur-stagger) * 2); }
    &:nth-child(4 of .assistant-start) { animation-delay: calc(var(--dur-stagger) * 3); }
  }
  ${ASSIST} .assistant-empty-hint { margin: 12px 0 0; color: var(--faint); font-size: 12px; }
  /* Copy an answer: it appears with the pointer over the round (always on touch) and says when it is done. */
  ${ASSIST} .assistant-copy { align-self: flex-start; position: relative; margin: -6px 0 0 -6px; height: 22px; padding: 0 6px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer;
    opacity: 0; transition: opacity var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint), transform var(--dur-press) var(--ease-quint); }
  /* BL-127: the small copy keys keep their size; what can be pressed is 28px tall. */
  ${ASSIST} :is(.assistant-copy, .assistant-code-copy, .assistant-code-more)::after { content: ""; position: absolute; inset: -3px 0; }
  ${ASSIST} :is(.assistant-round:hover .assistant-copy, .assistant-copy:focus-visible, .assistant-copy[data-copy]) { opacity: 1; }
  ${ASSIST} .assistant-copy:hover { background: var(--nav-hover); color: var(--ink); }
  ${ASSIST} .assistant-copy[data-copy=done] { color: var(--hue-green-fill); }
  @media (hover: none) { ${ASSIST} .assistant-copy { opacity: 1; } }
  /* A later round opens with when it began. */
  ${ASSIST} .assistant-round-time { display: flex; align-items: center; gap: 10px; margin: 8px 0 2px; color: var(--faint); font-size: 11px; }
  ${ASSIST} .assistant-round-time::before, ${ASSIST} .assistant-round-time::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  /* The conversation: the person's words on the right, the Host's in the middle, the answer as text, what it did as quiet lines. */
  ${ASSIST} .assistant-thread { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 10px; padding: 24px 22px 16px; font-size: 13px; line-height: 1.7; overscroll-behavior: contain; }
  /* What was said stands on the input (helm.html .pz .lv-b): a short conversation leaves its room above, not under. */
  ${ASSIST} .assistant-thread::before { content: ""; flex: none; margin-top: auto; margin-bottom: -10px; }
  ${ASSIST} .assistant-empty { max-width: 94%; margin: 0; color: var(--ink); }
  ${ASSIST} .assistant-empty[hidden] { display: none; }
  ${ASSIST} .assistant-round { display: flex; flex-direction: column; gap: 8px; }
  ${ASSIST} .assistant-msg { max-width: 100%; overflow-wrap: anywhere; }
  ${ASSIST} .assistant-msg--user { align-self: flex-end; max-width: 76%; padding: 7px 12px; border-radius: 12px; background: var(--control-fill, var(--nav-active)); color: var(--ink); white-space: pre-wrap; }
  ${ASSIST} .assistant-msg--assistant { max-width: 94%; color: var(--ink); }
  ${ASSIST} .assistant-msg--note { font-size: 12px; color: var(--muted); }
  ${ASSIST} .assistant-msg--host { align-self: center; max-width: 85%; padding: 4px 12px; border: 1px dashed var(--line); border-radius: 999px; color: var(--muted); font-size: 12px; text-align: center; white-space: pre-wrap; }
  ${ASSIST} .assistant-rich > :last-child { margin-bottom: 0; }
  ${ASSIST} .assistant-rich p { margin: 0 0 8px; }
  ${ASSIST} .assistant-rich :is(ul, ol) { margin: 0 0 8px; padding-left: 24px; list-style: revert; }
  ${ASSIST} .assistant-rich .assistant-rich-heading { font-weight: 600; }
  ${ASSIST} .assistant-rich pre { margin: 0 0 8px; padding: 8px 12px; border-radius: 8px; background: var(--wash); overflow: auto; font-size: 12px; }
  ${ASSIST} .assistant-rich code { padding: 0 4px; border-radius: 4px; background: var(--wash); font-size: 12px; }
  ${ASSIST} .assistant-rich pre code { padding: 0; background: none; }
  ${ASSIST} :is(.assistant-activity, .assistant-round-status, .assistant-muted) { margin: 0; font-size: 12px; color: var(--muted); } ${ASSIST} .assistant-round > .mw-receipt { align-self: flex-end; max-width: 88%; margin-top: -8px; }
  ${ASSIST} :is(.assistant-activity, .assistant-recovery > li)[data-state="failed"] { color: var(--danger); }
  ${ASSIST} .assistant-round-status[hidden] { display: none; } ${ASSIST} .assistant-round-status[data-retry-until] { font-variant-numeric: tabular-nums; }
  ${ASSIST} .assistant-round-status[data-phase="failed"] { color: var(--danger); }
  /* What needs the person: a question to answer, or an exact effect to allow. */
  ${ASSIST} .assistant-card { display: flex; flex-direction: column; gap: 8px; padding: 12px 12px; border-radius: 10px; box-shadow: 0 0 0 1px var(--line-strong); }
  ${ASSIST} .assistant-card-title { margin: 0; font-weight: 500; color: var(--ink); }
  ${ASSIST} .assistant-card p { margin: 0; }
  ${ASSIST} .assistant-card-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  ${ASSIST} .assistant-fields { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 12px; margin: 0; font-size: 12px; }
  ${ASSIST} .assistant-fields dt { color: var(--muted); }
  ${ASSIST} .assistant-fields dd { margin: 0; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  ${ASSIST} .assistant-problem { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px 12px; border-radius: 10px; background: var(--wash); }
  ${ASSIST} .assistant-problem p { margin: 0; }
  ${ASSIST} .assistant-recovery { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; margin: 0; padding-left: 16px; font-size: 12px; }
  ${ASSIST} .assistant-popover {
    position: absolute; z-index: 60; left: 0; bottom: calc(100% + 8px); display: flex; flex-direction: column; gap: 4px; width: min(420px, 100%);
    max-height: 50dvh; overflow: auto; padding: 8px; border-radius: 10px; background: var(--paper); box-shadow: var(--lift-3); font-size: 13px;
  }
  ${ASSIST} .assistant-popover[hidden] { display: none; }
  /* News alone is a quiet bell; a number means something waits for the person. */
  /* The work's own menu: where it belongs, who carries it, handing over, usage. */
  /* A long message of the person's folds after six lines. */
  ${ASSIST} .assistant-msg--user[data-folded] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6; overflow: hidden; }
  ${ASSIST} .assistant-msg-more { align-self: flex-end; margin-top: -8px; padding: 0 4px; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
  ${ASSIST} .assistant-msg-more:hover { color: var(--ink); }
  ${ASSIST} .assistant-msg-more:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  /* A plugin's own floating bars and menus stay inside its stage, under the bottom bar and its menus. */
  ${SHELL} .immersive-plugin-stage { isolation: isolate; }
  /* The next steps sit just above the input, as part of it: the open panel moves up to make room (48px leaves 8px above a touch row). */
  ${ASSIST} .assistant-next-row{position:absolute;z-index:55;inset:auto auto calc(100% + 6px) 0;max-width:100%}
  ${ASSIST} .assistant-next-row .mw-ix-steps{--mw-ix-step-h:32px;overflow-x:auto}
  ${ASSIST} .assistant-next-row .mw-ix-step:not(:hover){background:var(--paper)}
  ${ASSIST} .bar-center:has(>.assistant-next-row:not([hidden])){--next-row:48px}
  /* What the next Send carries, above the next steps: a chip each; the object on show, not added, is dashed with + to add it. */
  ${ASSIST} .assistant-context-strip{position:absolute;z-index:55;inset:auto auto calc(100% + 6px + var(--next-row,0px)) 0;max-width:100%}
  ${ASSIST} .assistant-strip-row{display:flex;gap:6px;overflow-x:auto}
  ${ASSIST} .bar-center:has(>.assistant-context-strip:not([hidden])){--context-row:38px}
  ${ASSIST} .assistant-strip-chip{display:inline-flex;flex:none;align-items:center;gap:4px;max-width:240px;height:32px;padding:0 0 0 8px;border:0;border-radius:8px;background:var(--paper);box-shadow:inset 0 0 0 1px var(--line);color:var(--ink);font:inherit;font-size:12px}
  ${ASSIST} .assistant-strip-chip.is-optional{box-shadow:none;outline:1px dashed var(--line-strong);outline-offset:-1px;color:var(--muted)}
  ${ASSIST} .assistant-strip-chip.is-work{padding:0 8px;color:var(--muted);cursor:pointer}
  ${ASSIST} .assistant-strip-chip.is-landing{background:var(--accent-soft);box-shadow:none}
  ${ASSIST} .assistant-strip-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  ${ASSIST} .assistant-strip-note{color:var(--faint);white-space:nowrap}
  ${ASSIST} .assistant-strip-act{flex:none;width:32px;height:32px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);font:inherit;cursor:pointer}
  ${ASSIST} :is(.assistant-strip-act,.is-work):hover{background:var(--nav-hover);color:var(--ink)}
  ${ASSIST} :is(.assistant-strip-act,.is-work):focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}
  ${ASSIST} .assistant-notice-actions{display:flex;gap:6px;justify-content:flex-end}
  /* Attention: a count only for what the person's rules let through here; the list says what waits and why. It sits at the
     right of the composer's receiver row, one line tall, so the row and the bar keep their height. */
  ${ASSIST} .assistant-attention {
    position: absolute; top: 8px; right: 4px; display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 7px; border: 0; border-radius: 6px;
    background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--ink); font: inherit; font-size: 12px; cursor: pointer;
  }
  /* The target reaches past the drawn line, to the bar's 28px floor (44px to a finger, in the touch rules). */
  ${ASSIST} .assistant-attention::after { content: ""; position: absolute; inset: -4px 0; }
  ${ASSIST} .assistant-attention[hidden] { display: none; }
  /* At rest (and when CSS Anchor Positioning is unavailable, while written in too) the count stands at the composer's left
     instead of over its text, counts or send button, and send keeps the bar's right end (VUX-16). */
  ${ASSIST} .assistant-composer:has(> .mw-composer ~ .assistant-attention:not([hidden])) { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-auto-flow: row dense; align-items: center; column-gap: 6px; }
  ${ASSIST} .assistant-composer > .mw-composer { grid-column: 2; }
  ${ASSIST} .assistant-composer > .mw-composer ~ .assistant-attention { position: relative; top: auto; right: auto; grid-column: 1; }
  ${ASSIST} .assistant-composer > .assistant-answer { grid-column: 1 / -1; }
  /* Written in, the receiver row is the composer's foot (the shared composer, batch 10): with Anchor Positioning the count
     stands just after the receiver there, not over the text at the top right. */
  @supports (anchor-name: --x) {
    ${ASSIST} .assistant-composer:has(> .mw-composer:not([data-rest]) ~ .assistant-attention:not([hidden])) { display: block; }
    ${ASSIST} .assistant-composer > .mw-composer:not([data-rest]) .mw-composer__to { anchor-name: --assistant-receiver; }
    ${ASSIST} .assistant-composer > .mw-composer:not([data-rest]) ~ .assistant-attention { position: absolute; position-anchor: --assistant-receiver; top: anchor(center); right: auto; left: calc(anchor(right) + 6px); translate: 0 -50%; }
  }
  ${ASSIST} .assistant-attention svg { width: 14px; height: 14px; }
  ${ASSIST} .assistant-attention:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -1px); }
  ${ASSIST} .assistant-notices { left: auto; right: 0; gap: 8px; }
  ${ASSIST} .assistant-notices > [hidden] { display: none; }
  ${ASSIST} .assistant-notice { display: flex; flex-direction: column; gap: 4px; padding: 8px; border-radius: 8px; background: var(--nav-hover); }
  ${ASSIST} .assistant-notice-text { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
  ${ASSIST} .assistant-notices-held > summary { cursor: pointer; color: var(--muted); font-size: 12px; padding: 7px 2px; }
  ${ASSIST} .assistant-notices-held > .assistant-notice { margin-top: 6px; }
  ${ASSIST} .assistant-popover-title { margin: 0 0 4px; padding: 0 8px; font-size: 11px; color: var(--faint); }
  ${ASSIST} .assistant-material-origin { font-size: 11px; color: var(--faint); white-space: nowrap; }
  ${ASSIST} .assistant-exact summary { cursor: pointer; font-size: 12px; color: var(--muted); }
  ${ASSIST} .assistant-exact pre { margin: 4px 0 0; max-height: 200px; overflow: auto; padding: 8px 12px; border-radius: 8px; background: var(--wash); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
  /* ⌘K search opens from the same place: one entry for finding and for asking. */
  @media (min-width: 601px) {
    ${SHELL} dialog.global-search-dialog[open] { position: fixed; inset: auto 0 calc(var(--dock-h) + 4px) 0; margin: 0 auto; width: min(640px, calc(100vw - 32px)); max-height: min(70dvh, 560px); }
  }
  @keyframes craft-dock-rise { from { opacity: 0; transform: translateY(12px) scale(.985); } to { opacity: 1; transform: none; } }
  /* Everything that opens from the bar rises from it (craft-rise-from-bar), anchored at the edge nearest its control. */
  html ${SHELL} .workbench-bar :is(.account-global-popover, .plugin-picker-popover:not([hidden])) { transform-origin: bottom left; animation: craft-rise-from-bar 250ms var(--ease-quint) both; }
  html ${SHELL} .workbench-bar details > .navigator-project-menu-popover { transform-origin: bottom right; --menu-from-y: 4px; }

  /* The project: a round mark at the far right; its menu switches project, opens settings and the person. */
  html ${SHELL} .workbench-header .titlebar-end .workspace-chrome { position: static; display: flex; width: auto; height: auto; min-height: 0; margin: 0 0 0 4px; padding: 0; border: 0; background: transparent; box-shadow: none; grid-area: auto; }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-primary { display: flex; flex-direction: row; align-items: center; width: auto; height: auto; min-height: 0; margin: 0; padding: 0; gap: 0; background: transparent; box-shadow: none; }
  html ${SHELL} .workbench-header .titlebar-end :is(.navigator-project-search, .desktop-titlebar-drag, .navigator-directory-toggle, .immersive-show-directory) { display: none !important; }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-menu { position: relative; width: auto; }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector {
    display: grid; grid-template-columns: 30px; place-items: center; justify-content: center; gap: 0; width: 30px; height: 30px; min-height: 30px;
    padding: 0; border-radius: 50%; background: transparent; overflow: visible; list-style: none; cursor: pointer;
  }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector::-webkit-details-marker { display: none; }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector > :is(strong, svg:last-child) { display: none; }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector .project-monogram {
    width: 26px; height: 26px; border-radius: 50%; font-size: 11px; font-weight: 600;
    box-shadow: 0 0 0 2px var(--paper), var(--lift-1); transition: box-shadow var(--dur-move) var(--ease-quint);
  }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector:hover .project-monogram,
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-menu[open] > .navigator-project-selector .project-monogram { box-shadow: 0 0 0 2px var(--paper), 0 0 0 3.5px var(--line-strong), var(--lift-1); }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-selector:focus-visible { outline: var(--focus-stroke); outline-offset: 3px; }
  @media (max-width: 1100px) {
    ${SHELL} .workbench-bar { grid-template-columns: minmax(120px, 1fr) minmax(200px, 560px) minmax(max-content, 1fr); gap: 12px; }
  }
  html ${SHELL} .workbench-header .titlebar-end .navigator-project-menu-popover {
    position: absolute; top: calc(100% + 8px); left: auto; right: 0; bottom: auto; width: 276px; min-width: 0; max-height: min(78dvh, 640px); overflow: auto;
  }
  /* The switch list keeps one layout at every width. */
  html ${SHELL} .workbench-header .navigator-project-menu-popover > span { display: block; padding: 8px 12px 4px; color: var(--muted); font-size: 11px; font-weight: 500; line-height: 18px; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover nav { display: grid; gap: 1px; }
  html ${SHELL} .workbench-header .navigator-project-option {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 34px; padding: 0 12px; border-radius: 8px;
    color: var(--ink); font-size: 13px; text-decoration: none;
  }
  html ${SHELL} .workbench-header .navigator-project-option > span { display: flex; align-items: center; gap: 8px; min-width: 0; }
  html ${SHELL} .workbench-header .navigator-project-option strong { overflow: hidden; font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  html ${SHELL} .workbench-header .navigator-project-option.is-current strong { font-weight: 500; }
  html ${SHELL} .workbench-header .navigator-project-option > svg { flex: none; width: 14px; height: 14px; color: var(--ink); }
  html ${SHELL} .workbench-header .navigator-project-option:hover { background: var(--nav-hover); }
  html ${SHELL} .workbench-header .navigator-project-option.is-current { background: var(--nav-active); }
  html ${SHELL} .workbench-header .navigator-project-option:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  /* One row system for the project menu: every row 34px, a 20px leading slot, one text column, and one kind of
     divider with even space on both sides. */
  html ${SHELL} .workbench-header .navigator-project-menu-popover { padding: 8px; border-radius: 14px; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover > span { padding: 4px 12px 4px; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-option, .navigator-project-manage, .navigator-project-settings, .navigator-personal > .account-global-item, .navigator-personal > .personal-account) {
    position: relative; display: flex; align-items: center; justify-content: flex-start; gap: 12px; width: 100%; height: var(--menu-row, 34px); min-height: var(--menu-row, 34px);
    margin: 0; padding: 0 12px; border: 0; border-radius: 8px; box-shadow: none; background: transparent;
    color: var(--ink); font: inherit; font-size: 13px; font-weight: 400; line-height: 1; text-align: left; text-decoration: none;
  }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-manage, .navigator-project-settings, .navigator-personal > .account-global-item) > svg:first-child {
    flex: none; width: 16px; height: 16px; margin: 0 4px; color: var(--ink-soft);
  }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-manage, .navigator-project-settings, .navigator-personal > .account-global-item) > span:not(.personal-account-avatar):not(.personal-account-copy) {
    position: static; width: auto; height: auto; margin: 0; clip: auto; overflow: visible; white-space: nowrap;
  }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-option, .navigator-project-manage, .navigator-project-settings, .navigator-personal > .account-global-item):hover { background: var(--nav-hover); color: var(--ink); }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-manage, .navigator-project-settings, .navigator-personal > .account-global-item):hover > svg:first-child { color: var(--ink); }
  html ${SHELL} .workbench-header .navigator-project-menu-popover :is(.navigator-project-option.is-current, .navigator-project-settings[aria-current], .navigator-personal > .account-global-item[aria-current]) { background: var(--nav-active); color: var(--ink); }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-project-option > span { gap: 12px; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-project-option .project-monogram { flex: none; width: 20px; height: 20px; border-radius: 6px; font-size: 11px; box-shadow: none; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-project-option > svg { margin-left: auto; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-avatar {
    display: grid; place-items: center; flex: none; width: 20px; height: 20px; border-radius: 50%; background: var(--nav-active); color: var(--ink-soft);
  }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-avatar svg { width: 12px; height: 12px; }
  @media (min-width: 761px) { html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-avatar { box-shadow: inset 0 0 0 1px var(--line-strong); } }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-copy { display: flex; align-items: baseline; gap: 8px; min-width: 0; line-height: 1; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-copy strong { font-size: 13px; font-weight: 500; color: var(--ink); }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .personal-account-copy small { font-size: 12px; color: var(--muted); }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-personal { position: relative; display: grid; gap: 0; margin: 12px 0 0; padding: 0; box-shadow: none; }
  /* Groups: switch projects · this project · you. The divider is drawn in the gap, so it never touches a row.
     Who you are is shown, not clicked: no hover, no pointer. */
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-personal > .personal-account { cursor: default; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-personal > .personal-account:hover { background: transparent; }
  html ${SHELL} .workbench-header .navigator-project-menu-popover .navigator-personal::before {
    content: ""; position: absolute; left: 5px; right: 5px; top: -6px; height: 1px; background: var(--line); pointer-events: none;
  }
  ${SHELL} .dock-window-action {
    display: inline-flex; align-items: center; gap: 8px; width: auto; height: 28px; padding: 0 8px; border: 0; border-radius: 8px;
    background: transparent; color: var(--ink-soft); font: inherit; font-size: 12px; cursor: pointer;
  }
  ${SHELL} .dock-window-action:hover { background: var(--nav-hover); color: var(--ink); }
  ${SHELL} .dock-window-action svg { width: 14px; height: 14px; }

`;

/** The finish layer, third part: the phone bar, project menu, directories, controls, overlays, plugin pages and the reduced-motion rule. */
const CRAFT_PAGES_STYLES = `  /* A phone: two rows at the foot, the Assistant line first, then the Dock and the project (a plugin's own list opens
     in a drawer from the button left of the project). */
  @media (max-width: 600px) {
    ${SHELL} { --plugin-rail-width: 0px; --workspace-chrome-height: 0px; --assistant-island-row: 0px; --dock-min: 116px; }
    ${SHELL} .immersive-workspace,
    ${SHELL} .immersive-workspace.is-directory-collapsed,
    ${SHELL} .immersive-workspace.is-plugin-directory-empty { grid-template-rows: auto 0 0 minmax(0, 1fr) auto; }
    ${SHELL} .workbench-bar {
      z-index: 45; grid-row: 5; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto 50px; gap: 0 4px;
      padding: 4px 8px max(8px, env(safe-area-inset-bottom));
    }
    ${SHELL} .bar-center { grid-column: 1 / -1; grid-row: 1; align-self: center; }
    ${SHELL} .bar-start { grid-column: 1; grid-row: 2; min-height: 0; }
    html ${SHELL} .workbench-bar .bar-end { grid-column: 2; grid-row: 2; justify-self: end; min-height: 0; }
    ${SHELL} .bar-center > .assistant-composer { padding-block: 4px; }
    /* At rest the composer is one row (composer-styles.ts): the Assistant line comes back to the bar's rest height. */
    ${SHELL} .bar-center > .assistant-composer:has(> .mw-composer[data-rest]) { padding-block: 2px; }
    ${SHELL} .dock-pins { gap: 0; margin-left: 0; }
    ${SHELL} .dock-pins::before { left: -1px; }
    html ${SHELL} .workbench-bar :is(.bar-start, .bar-end, .bar-side) { gap: 0; }
    ${SHELL} .plugin-picker-trigger { max-width: 132px; }
    html ${SHELL} .immersive-workspace > .tree-pane,
    html ${SHELL} .immersive-sidebar-scrim:not([hidden]) { bottom: var(--dock-h); }
    html ${SHELL} .immersive-workspace:not(.is-plugin-directory-empty) .workbench-bar .bar-end .immersive-show-directory,
    html ${SHELL} .is-directory-drawer-open .workbench-bar .bar-end .navigator-directory-toggle {
      display: inline-grid !important; place-items: center; order: -1; width: var(--dock-btn); min-width: var(--dock-btn); height: var(--dock-btn); min-height: var(--dock-btn); padding: 0; border: 0; border-radius: 11px;
      background: transparent; box-shadow: none; color: var(--ink-soft);
    }
    /* While the drawer is open only its close toggle shows (the same weight as the rule above, so it wins by order). */
    html ${SHELL} .immersive-workspace.is-directory-drawer-open .workbench-bar .bar-end .immersive-show-directory { display: none !important; }
    html ${SHELL} .workbench-bar .bar-end :is(.immersive-show-directory, .navigator-directory-toggle) svg { width: 20px; height: 20px; stroke-width: 1.6; }
    html ${SHELL} .workbench-bar .bar-end :is(.immersive-show-directory, .navigator-directory-toggle):hover { background: var(--nav-hover); color: var(--ink); }
    /* The start page drops from the strip's two rows and ends above the line. */
    html ${SHELL} .workbench-header .plugin-picker-popover { left: 10px; right: 10px; top: calc(var(--desktop-titlebar-height) + var(--tab-strip-h) + 12px); width: auto; max-height: calc(100dvh - var(--desktop-titlebar-height) - var(--tab-strip-h) - var(--dock-h, 116px) - 24px); }
    html ${SHELL} .workbench-header .plugin-picker-popover .plugin-rail-items { grid-template-columns: minmax(0, 1fr); }
    html ${SHELL} .workbench-header .plugin-picker-head .plugin-picker-search { flex-basis: 100%; height: 44px; }
    html ${SHELL} .workbench-header .plugin-picker-extend { flex: 1 1 100%; }
    html ${SHELL} .workbench-header .plugin-picker-extend .plugin-picker-extend-btn { flex: 1 1 0; justify-content: center; }
    ${SHELL} .assistant-panel { position: fixed; left: 10px; right: 10px; bottom: calc(var(--dock-h) + var(--line-rise, 0px) + 6px + var(--next-row, 0px) + var(--context-row, 0px)); width: auto; height: min(70dvh, 560px); }
    /* The next steps' band, from the panel's edge down to the bar, is the bar's own ground: the page does not show between the steps.
       It sits on the bar's top edge, above what of the line stacks over the input at this width (--center-rise, measured). */
    ${ASSIST} .bar-center > .assistant-next-row { inset: auto -8px calc(100% + var(--center-rise, 0px)); max-width: none; padding: 8px 8px 6px; background: var(--desk); }
    ${ASSIST} .bar-center > .assistant-context-strip { inset: auto -8px calc(100% + var(--center-rise, 0px) + var(--next-row, 0px)); max-width: none; padding: 6px 8px 0; background: var(--desk); }
    ${SHELL} .account-global-popover { position: fixed; left: 10px; bottom: calc(var(--dock-h) + 6px); width: min(300px, calc(100vw - 20px)); }
    html ${SHELL} .workbench-header .titlebar-end .navigator-project-menu-popover { position: fixed; right: 10px; left: auto; top: calc(var(--desktop-titlebar-height) + 6px); }
    ${SHELL} .bar-start .plugin-picker { max-width: none; padding-right: 0; }
    ${SHELL} .bar-start .plugin-picker-trigger { padding: 0 8px; }
    /* On a phone the Dock beside it already shows where you are: the switcher is the door to all plugins. */
    ${SHELL} .bar-start .plugin-picker-current, ${SHELL} .bar-start .plugin-picker-trigger > svg:last-child { display: none; }
    ${SHELL} .bar-start .plugin-picker-all { display: inline-grid; place-items: center; color: var(--ink-soft); }
  }

  /* 能力包 › 提示词: two groups of object rows (the system's, the plugins'); 编辑 opens one textarea in place under the row. */
  .prompt-settings-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; }
  .prompt-settings-search { flex: 1 1 220px; min-width: 0; }
  .prompt-role-focus { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 16px; padding: 12px 12px; border-radius: 8px; background: var(--nav-hover); font-size: 13px; }
  .prompt-role-focus p { margin: 4px 0 0; color: var(--muted); }
  .prompt-row-hint { display: flex; min-width: 0; }
  .prompt-row-where { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .prompt-row-state { flex: none; white-space: pre; }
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

  /* The project is its own mark: a letter on the copper of the brand (one hue for every project; the letter tells them apart). */
  .project-monogram {
    --mono: var(--accent);
    display: inline-grid; place-items: center; flex: none; width: 22px; height: 22px; border-radius: 6px;
    background: var(--mono); color: var(--on-accent); font-size: 12px; font-weight: 600; line-height: 1; letter-spacing: 0;
  }
  html[data-resolved-theme="dark"] .project-monogram { --mono: color-mix(in srgb, var(--accent) 62%, var(--desk)); }
  ${SHELL} .workspace-chrome .navigator-project-selector { place-items: center; justify-content: center; }
  ${SHELL} .workspace-chrome .navigator-project-selector > svg:first-child:not(:only-child) { display: none; }
  ${SHELL} .workspace-chrome .navigator-project-selector:hover { background: var(--nav-hover); }
  ${SHELL} .workspace-chrome .navigator-project-menu[open] .navigator-project-selector { background: var(--nav-active); }
  .navigator-project-option .project-monogram { width: 18px; height: 18px; border-radius: 5px; font-size: 11px; }

  /* Rail tooltip, drawn once in the page so scrolling columns cannot clip it. */
  .craft-tip {
    position: fixed; z-index: 2147483000; left: 0; top: 0; pointer-events: none;
    padding: 4px 8px; border-radius: 6px; background: var(--tip-bg); color: var(--tip-ink);
    font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; letter-spacing: 0;
    box-shadow: var(--lift-1);
    opacity: 0; transform: translate(var(--tip-x, 0), var(--tip-y, 0)) translateY(4px); transform-origin: bottom center;
    transition: opacity var(--dur-press) var(--ease-quint), transform var(--dur-press) var(--ease-quint);
  }
  .craft-tip[data-shown] { opacity: 1; transform: translate(var(--tip-x, 0), var(--tip-y, 0)); }
  .craft-tip[data-cut] { width: max-content; max-width: min(420px, calc(100vw - 12px)); white-space: normal; overflow-wrap: anywhere; }
  .craft-tip kbd { margin-left: 8px; padding: 0 4px; border-radius: 4px; background: color-mix(in srgb, var(--tip-ink) 16%, transparent); color: inherit; font: inherit; font-size: 11px; opacity: .8; }

  /* ─── Directory: rows on the desk; the selected one takes the neutral selection fill ── */
  ${SHELL} .tree-pane :is(.mw-dir-row, .directory-list-row, .tree-node) {
    border-radius: var(--r-row);
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), color var(--dur-hover) var(--ease-quint);
  }
  ${SHELL} .tree-pane :is(.mw-dir-row, .directory-list-row, .tree-node):active:not(:disabled) { background: var(--nav-press); }
  ${SHELL} .tree-pane :is(.mw-dir-row.is-selected, .mw-dir-row[aria-current="page"], .directory-list-row.is-selected) {
    background: var(--nav-active); box-shadow: none; color: var(--ink);
  }
  ${SHELL} .tree-pane .mw-dir-row-wrap:has(:is(.is-selected, [aria-current="page"])) { background: var(--nav-active); box-shadow: none; border-radius: var(--r-row); }
  ${SHELL} .tree-pane .mw-dir-row-wrap:has(:is(.is-selected, [aria-current="page"])) :is(.mw-dir-row, .directory-list-row) { background: transparent; box-shadow: none; }
  ${SHELL} .tree-pane .directory-list-row.is-selected :is(.tree-node, .tree-row) { background: transparent; }
  /* A row's leading glyph names what it is, so it stays neutral; status keeps its own mark. */
  ${SHELL} .tree-pane .mw-dir-row__icon { color: var(--muted); }
  ${SHELL} .tree-pane :is(.mw-dir-row.is-selected, .mw-dir-row[aria-current="page"]) .mw-dir-row__icon { color: var(--ink); }
  ${SHELL} .tree-resizer::after { transition: opacity var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
  ${SHELL} .tree-resizer:is(:hover, :focus-visible, .is-dragging, [data-dragging])::after { background: var(--focus); opacity: .7; }

  /* ─── Controls ─── */
  ${PAGES} .mw-btn {
    transition:
      background-color var(--dur-hover) var(--ease-quint), color var(--dur-hover) var(--ease-quint),
      border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint),
      transform var(--dur-move) var(--ease-quint), opacity var(--dur-hover) var(--ease-quint);
    will-change: auto;
  }
  ${PAGES} :is(.mw-btn, .mw-toggle, .tree-create, .plugin-market-project-trigger):active:not(:disabled, [aria-disabled="true"], [aria-expanded="true"], [aria-haspopup]) {
    transform: scale(.97); filter: none; transition-duration: var(--dur-press);
  }
  /* Buttons: graphite primary keeps a flat fill; secondary keeps its paper border and lift from BUTTON_STYLES. */
  ${PAGES} .mw-btn--primary { background-image: none; }
  ${WORKBENCH} .plugin-stage-chrome .tree-create {
    border-color: transparent; background: var(--control-fill); box-shadow: none;
  }
  ${WORKBENCH} .plugin-stage-chrome .tree-create:hover { border-color: transparent; background: var(--nav-hover); box-shadow: none; }
  /* The Goals directory's create action is that page's one graphite button, like every other list page's first create. */
  ${WORKBENCH} .tree-chrome .tree-create { border-color: transparent; box-shadow: none; background: var(--action); color: var(--action-ink); }
  ${WORKBENCH} .tree-chrome .tree-create svg { color: currentColor; }
  ${WORKBENCH} .tree-chrome .tree-create:hover { background: var(--action-hover, color-mix(in srgb, var(--action) 90%, var(--action-ink))); }
  ${PAGES} .mw-btn:disabled, ${PAGES} .mw-btn[aria-disabled="true"] { box-shadow: none; background-image: none; }

  /* Segmented controls: the thumb settles on a spring; slots brighten on hover. */
  ${PAGES} .mw-toggle-group[data-seg-thumb]::before { border-radius: 6px; background: var(--paper); box-shadow: var(--lift-1); transition-timing-function: var(--ease-quint); }
  ${PAGES} .mw-toggle-group > .mw-toggle:not(.is-current, [aria-pressed="true"], [aria-current]):hover { color: var(--ink); }
  ${PAGES} .mw-toggle svg { transition: transform var(--dur-move) var(--ease-spring); }

  /* Fields: the edge darkens and a soft copper halo sits around the one you are writing in. */
  ${PAGES} :is(.mw-input, .mw-textarea, .mw-select, .mw-input-group) {
    transition: border-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint);
  }
  ${PAGES} :is(.mw-input, .mw-textarea, .mw-select):not([data-plain-field], .mw-input-group *):focus-visible,
  ${PAGES} .mw-input-group:focus-within {
    /* The edge is full copper so the focused field reads at 3:1 or better against its surface; the halo only softens it; a grouped field gets it on its group. */
    outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);
  }
  ${PAGES} [data-plain-field]:focus-visible { box-shadow: inset 0 -2px 0 var(--focus); }

  /* Check and switch: the tick draws itself; the knob lands on a spring. */
  ${PAGES} .mw-check, ${PAGES} .mw-radio { transition: background-color var(--dur-hover) var(--ease-quint), border-color var(--dur-hover) var(--ease-quint), transform var(--dur-move) var(--ease-spring); }
  ${PAGES} .mw-check:active:not(:disabled), ${PAGES} .mw-radio:active:not(:disabled) { transform: scale(.86); }
  ${PAGES} .mw-check:checked::after { animation: craft-tick 250ms var(--ease-quint) both; transform-origin: 30% 70%; }
  ${PAGES} .mw-radio:checked::after { animation: craft-pop 250ms var(--ease-spring) both; }
  @keyframes craft-tick { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes craft-pop { from { transform: scale(.2); opacity: 0; } to { transform: none; opacity: 1; } }
  ${PAGES} .mw-switch__track::after { transition: transform 250ms var(--ease-spring), background-color var(--dur-hover) var(--ease-quint); }
  ${PAGES} .mw-switch input:active:not(:disabled) + .mw-switch__track::after { width: 17px; }
  ${PAGES} .mw-switch input:checked:active:not(:disabled) + .mw-switch__track::after { transform: translateX(11px); }

  /* Disclosure chevrons turn on the same curve everywhere. */
  ${PAGES} :is(.mw-disclosure, details > summary) > svg:is(:first-child, :last-child) { transition: transform var(--dur-move) var(--ease-quint); }

  /* ─── Overlays ─── */
  /* Creating a Goal is writing: two borderless lines; focus draws a pen line under the one you are on. */
  :root ${WORKBENCH} dialog[data-create-dialog] .create-compose :is(.create-compose-title, .create-compose-outcome) {
    border: 0; border-radius: 6px 6px 0 0; box-shadow: none; background: transparent;
    transition: background-color var(--dur-hover) var(--ease-quint), box-shadow var(--dur-move) var(--ease-quint);
  }
  :root ${WORKBENCH} dialog[data-create-dialog] .create-compose :is(.create-compose-title, .create-compose-outcome):is(:focus, :focus-visible) {
    background: color-mix(in srgb, var(--ink) 3%, transparent); box-shadow: inset 0 -2px 0 var(--focus); outline: none;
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
  ${PAGES} :is(.mw-menu, .navigator-project-menu-popover, .plugin-market-project-popover) { border: 0; border-radius: var(--r-sheet); box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 6%, transparent), var(--lift-3); }
  /* Dark reads as three layers: whatever floats (menus, popovers, dialogs, the Assistant panel) sits a step above the
     work surface on --popover, edged by the light ring in its lift rather than by a darker shadow. */
  html[data-resolved-theme="dark"] ${PAGES} :is(.mw-menu, .mw-popover, .navigator-project-menu-popover, .plugin-market-project-popover,
    .tree-filter, [data-plugin-picker-popover], .account-global-popover, ${CENTRED_DIALOG},
    dialog.mw-sheet, .assistant-panel) { background-color: var(--popover); }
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
    ${SHELL} .immersive-workspace:has(.is-editing-record) { --dock-h: 0px; --dock-min: 0px; }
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
  ${WORKBENCH}[data-pane-embedded] .tab-pane-body > [data-work-surface] { animation: none; }

  /* Opening a project: the sheet and the bar settle in. Once per page. */
  ${SHELL}.is-craft-opening .immersive-plugin-stage { animation: craft-sheet-open 640ms var(--ease-quint) both 130ms; }
  ${SHELL}.is-craft-opening .immersive-titlebar .tab-strip--chrome { animation: craft-fade-in 420ms var(--ease-quint) both 130ms; }
  ${SHELL}.is-craft-opening .workbench-bar > * { animation: craft-bar-in 420ms var(--ease-quint) both; }
  ${SHELL}.is-craft-opening .workbench-bar > .bar-center { animation-delay: 130ms; }
  ${SHELL}.is-craft-opening .workbench-bar > .bar-end { animation-delay: 130ms; }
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
    ${WORKBENCH} .is-arriving .plugin-market-list,
    ${WORKBENCH} .plugin-stage-shell.is-arriving > .plugin-stage-list,
    .mw-catalog .mw-motion-list.is-arriving
  ) > :nth-child(-n + 4) {
    animation: craft-rise var(--dur-arrive) var(--ease-quint) both;
    &:nth-child(2) { animation-delay: var(--dur-stagger); }
    &:nth-child(3) { animation-delay: calc(var(--dur-stagger) * 2); }
    &:nth-child(4) { animation-delay: calc(var(--dur-stagger) * 3); }
  }

  /* ─── Feed: a lone source tab is not a choice (the column itself lives in the Feed plugin stylesheet) ─── */

  /* ─── Plugin list pages (Soft Workbench): a page heading, one centred column, rows that breathe ───
     The heading is the surface's own label, set once as --stage-title on the shell, so a plugin that re-renders
     its list keeps it. It is drawn text only (the tab and the surface label already name the page for assistive tech). */
  @media (min-width: 761px) {
    ${STAGE_LIST} {
      padding: 32px max(32px, calc((100% - 960px) / 2)) 56px;
    }
    /* One header on every page: the title and one sentence on the left, the page's actions on the right, on the title's line. */
    ${STAGE_LIST} > .plugin-stage-chrome {
      position: relative; inset: auto; z-index: 5; display: grid; grid-auto-flow: column; grid-template-columns: minmax(0, 1fr);
      grid-auto-columns: auto; grid-template-rows: auto auto; align-items: center; column-gap: 8px; row-gap: 4px;
      width: auto; max-width: none; height: auto; min-height: 40px; flex: none; margin: 0 0 24px; padding: 0;
    }
    ${STAGE_LIST} > .plugin-stage-chrome > * { grid-row: 1; }
    ${STAGE_LIST} > .plugin-stage-chrome::before {
      content: var(--stage-title, "") / ""; grid-row: 1; grid-column: 1; min-width: 0;
      font-size: 24px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; line-height: 1.3; color: var(--ink);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    ${STAGE_LIST} > .plugin-stage-chrome::after {
      content: var(--stage-desc, "") / ""; grid-row: 2; grid-column: 1; min-width: 0;
      font-size: 13px; line-height: 1.5; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    ${STAGE_LIST} > .plugin-stage-chrome .tree-create { min-height: var(--control-h, 32px); padding: 0 12px; border-radius: 8px; font-size: 13px; }
    ${STAGE_LIST} > .plugin-stage-chrome .tree-create:first-of-type { background: var(--action); color: var(--action-ink); }
    ${STAGE_LIST} > .plugin-stage-chrome .tree-create:first-of-type svg { color: currentColor; }
    ${STAGE_LIST} > .plugin-stage-chrome .tree-create:first-of-type:hover { background: var(--action-hover, color-mix(in srgb, var(--action) 90%, var(--action-ink))); }
    /* That create is the page's one primary action; an empty state repeating it steps down to secondary. */
    ${STAGE_LIST}:has(> .plugin-stage-chrome .tree-create) .mw-empty .mw-btn--primary { border-color: transparent; background: var(--control-fill); color: var(--ink); }
    ${STAGE_LIST}:has(> .plugin-stage-chrome .tree-create) .mw-empty .mw-btn--primary:hover:not(:disabled) { background: var(--nav-hover); }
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
  /* Phones keep the stacked header: the title and its sentence above the actions. */
  @media (max-width: 760px) {
    ${STAGE_LIST} { padding-top: 16px; }
    ${STAGE_LIST} > .plugin-stage-chrome {
      position: relative; inset: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      width: auto; max-width: none; height: auto; min-height: 0; flex: none; margin: 0 0 16px; padding: 0;
    }
    ${STAGE_LIST} > .plugin-stage-chrome::before {
      content: var(--stage-title, "") / ""; order: -2; flex: 1 0 100%;
      font-size: 20px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; line-height: 1.3; color: var(--ink);
    }
    ${STAGE_LIST} > .plugin-stage-chrome::after {
      content: var(--stage-desc, "") / ""; order: -1; flex: 1 0 100%; margin: -4px 0 4px; font-size: 13px; line-height: 1.5; color: var(--muted);
    }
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

  /* ─── Catalog specimens for this layer ─── */
  .mw-catalog .mw-craft-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .mw-catalog .mw-craft-lift, .mw-catalog .mw-craft-radius {
    display: grid; gap: 4px; align-content: end; width: 132px; height: 84px; padding: 12px 12px; background: var(--paper); border-radius: var(--r-card);
  }
  .mw-catalog .mw-craft-radius { width: 96px; height: 64px; box-shadow: var(--lift-1); }
  .mw-catalog :is(.mw-craft-lift, .mw-craft-radius) code { font-size: 11px; color: var(--ink-soft); }
  .mw-catalog :is(.mw-craft-lift, .mw-craft-radius) small { font-size: 11px; color: var(--muted); }
  /* Component board: the real resident bar on a strip of desk, its overlays opening upward. */
  .mw-catalog-bar-frame { display: block; width: min(100%, 1100px); height: 440px; border: 0; border-radius: 14px; background: var(--desk); box-shadow: inset 0 0 0 1px var(--hairline); }
  body.mw-bar-specimen-page { background: var(--desk); }
  .mw-catalog-bar-stage { box-sizing: border-box; display: flex; flex-direction: column; justify-content: flex-end; height: 100dvh; padding: 0 16px; background: var(--desk); }
  .mw-catalog-bar-stage .workbench-bar { min-height: var(--dock-min); padding: 0; background: transparent; }
  .mw-catalog .mw-craft-space { display: grid; grid-template-columns: 70px 1fr; grid-template-rows: 1fr 30px; column-gap: 0; width: min(100%, 440px); height: 200px; padding: 12px 12px 0; border-radius: 14px; background: var(--desk); box-shadow: inset 0 0 0 1px var(--hairline); overflow: hidden; }
  .mw-catalog .mw-craft-space__dir { grid-row: 1; margin: 16px 0 0; border-radius: 10px 0 0 10px; background: repeating-linear-gradient(180deg, color-mix(in srgb, var(--ink) 9%, transparent) 0 6px, transparent 6px 14px) 10px 12px / 44px 100% no-repeat, var(--surface-soft); }
  .mw-catalog .mw-craft-space__main { grid-row: 1; display: grid; grid-template-rows: 18px 1fr; }
  .mw-catalog .mw-craft-space__tabs { align-self: center; width: 64px; height: 10px; border-radius: 4px; background: var(--paper); box-shadow: var(--lift-1); }
  .mw-catalog .mw-craft-space__sheet { display: grid; align-content: start; gap: 8px; padding: 16px; border-radius: 0 10px 10px 0; background: var(--paper); box-shadow: var(--sheet-shadow); }
  .mw-catalog .mw-craft-space__sheet b { display: block; height: 6px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 10%, transparent); }
  .mw-catalog .mw-craft-space__sheet b:first-child { width: 40%; height: 9px; background: color-mix(in srgb, var(--ink) 20%, transparent); }
  .mw-catalog .mw-craft-space__sheet b:last-child { width: 70%; }
  .mw-catalog .mw-craft-space__bar { grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 0 4px; }
  .mw-catalog .mw-craft-space__bar i { width: 34px; height: 10px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 12%, transparent); }
  .mw-catalog .mw-craft-space__bar em { flex: 0 1 180px; height: 16px; border-radius: 6px; background: var(--paper); box-shadow: var(--lift-2); }
  .mw-catalog .mw-craft-motion td:first-child { white-space: nowrap; }
  .mw-catalog .mw-craft-stage { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 12px; width: min(100%, 460px); margin-top: 12px; padding: 12px 12px; border-radius: var(--r-row); background: var(--paper); box-shadow: var(--lift-1); }
  .mw-catalog .mw-craft-stage.is-rising { animation: craft-rise var(--dur-arrive) var(--ease-quint); }
  .mw-catalog .mw-craft-stage__title { font-size: 13px; color: var(--ink); }
  .mw-catalog .mw-craft-mono { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-soft); }
  .mw-catalog .mw-craft-strip { padding: 4px 8px; border-radius: 10px; background: var(--desk); }
  .mw-catalog .mw-craft-tab { display: inline-flex; align-items: center; gap: 8px; height: 26px; padding: 0 12px; border-radius: 7px; color: var(--muted); font-size: 12px; }
  .mw-catalog .mw-craft-tab svg { width: 14px; height: 14px; }
  .mw-catalog .mw-craft-tip { position: static; opacity: 1; transform: none; margin-left: 12px; }
  /* Icon inventory and motion specimens. */
  .mw-catalog .mw-icon-inventory { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(168px, 100%), 1fr)); gap: 4px 16px; margin: 0; padding: 0; list-style: none; }
  .mw-catalog .mw-icon-inventory { width: min(880px, 100%); }
  .mw-catalog #icon-inventory .mw-catalog__specimens { grid-template-columns: minmax(0, 1fr); }
  .mw-catalog #icon-inventory .mw-catalog__specimens > * { margin-inline: 0; }
  .mw-catalog .mw-icon-inventory > li { display: flex; align-items: center; gap: 8px; min-height: 36px; color: var(--ink-soft); font-size: 13px; }
  .mw-catalog .mw-icon-inventory > li > svg { flex: none; width: 16px; height: 16px; }
  .mw-catalog .mw-icon-inventory > li > span:last-child, .mw-catalog .mw-icon-inventory > li strong + code { display: grid; }
  .mw-catalog .mw-icon-inventory strong { font-size: 13px; font-weight: var(--weight-control, 500); color: var(--ink); }
  .mw-catalog .mw-icon-inventory code, .mw-catalog .mw-icon-inventory small { font-size: 11px; color: var(--muted); }
  .mw-catalog .mw-icon-inventory--states > li { justify-content: space-between; }
  .mw-catalog .mw-icon-size { --s: 16px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--surface-soft); color: var(--ink-soft); }
  .mw-catalog .mw-icon-size svg { width: var(--s, 16px); height: var(--s, 16px); }
  .mw-catalog .mw-icon-inventory--sizes > li:last-child .mw-icon-size svg { stroke-width: 1.6; }
  .mw-catalog .mw-motion-grid { grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
  .mw-catalog .mw-motion-rows { display: grid; gap: 4px; }
  .mw-catalog .mw-motion-stack { display: grid; justify-items: start; gap: 12px; width: 100%; }
  .mw-catalog .mw-motion-row { min-height: 36px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: left; transition: background-color var(--dur-hover) var(--ease-quint); }
  .mw-catalog .mw-motion-row:hover { background: var(--nav-hover); }
  .mw-catalog .mw-motion-menu { position: relative; }
  .mw-catalog .mw-motion-menu > summary { list-style: none; }
  .mw-catalog .mw-motion-menu > .mw-menu { position: absolute; top: calc(100% + 4px); left: 0; z-index: 5; min-width: 160px; padding: 4px; background: var(--popover); }
  .mw-catalog .mw-motion-tabs { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--desk); }
  .mw-catalog .mw-motion-tabs .tab-item { min-height: 32px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font: inherit; font-size: 13px; }
  .mw-catalog .mw-motion-tabs .tab-item[aria-selected="true"] { background: var(--paper); color: var(--ink); box-shadow: var(--lift-1); }
  .mw-catalog .mw-motion-list { display: grid; gap: 4px; margin: 12px 0 0; padding: 0; list-style: none; }
  .mw-catalog .mw-motion-list > li { padding: 8px 12px; border-radius: 8px; background: var(--surface-soft); font-size: 13px; }
  .mw-catalog .mw-motion-row-detail > summary { cursor: pointer; font-size: 13px; }
  .mw-catalog .mw-motion-row-detail > p { margin: 8px 0 0; font-size: 13px; color: var(--muted); }
  .mw-catalog .mw-motion-pages > section { padding: 16px; border-radius: 12px; background: var(--surface-soft); font-size: 13px; }
  .mw-catalog .mw-motion-pages > section:not([hidden]) { animation: craft-fade-in var(--dur-hover) var(--ease-quint) both; }

  /* ─── Reduced motion: nothing here moves ─── */
  @media (prefers-reduced-motion: reduce) {
    /* State still changes and focus still moves; only the movement goes. Transitions stop too, not just animations:
       a 0s duration (not 1ms) so a new size or position is there the moment the state changes. */
    ${PAGES} *, ${PAGES} *::before, ${PAGES} *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; animation-delay: 0ms !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }
    ${PAGES} :is(.mw-btn, .mw-toggle, .tree-create, .tab-item, .tab-view-chip, .home-day, [data-kanban-card], .mw-check, .mw-radio, .dock-pin, .bar-chat, .account-global-trigger, .plugin-picker-trigger):is(:active, :hover) { transform: none !important; }
    ${PAGES} :is(.mw-btn, .tab-item, [data-kanban-card], .plugin-market-body .mw-card, .plugin-market-installed-row > *):hover { transform: none !important; }
    ${PAGES} :is(.assistant-side-action, .assistant-segment, .assistant-head .dock-window-action, .info-tab, .assistant-control, .assistant-start, .assistant-copy, .assistant-jump):active { transform: none !important; }
    .craft-burst, .craft-tip { transition: none; }
    .craft-burst { display: none; }
  }
`;

/** The finish layer's rules, in the order they cascade: the parts are cut between sections and joined as they were written. */
const CRAFT_BASE_STYLES = CRAFT_BAR_STYLES + BAR_ZONE_STYLES + CRAFT_ASSISTANT_STYLES + CRAFT_PAGES_STYLES;

/** Under automation (headless review, e2e) the layer holds still so geometry reads settle at once. */
const STILL_RESET = `
  html[data-craft-still] :is(.workbench-bar > *, .immersive-plugin-stage, .account-global-popover, .assistant-panel, .plugin-picker-popover, .immersive-home :is(.home-focus, .home-erow__slot), .tab-pane-body > [data-work-surface], .tab-workspace-exclusive > *, .home-tl__rows > *, .plugin-market-list > *,
    dialog[open], ${DROPDOWN}, details[open] > .navigator-project-menu-popover, .toast, .mw-check, .mw-radio, [data-graph-edge] path,
    [data-craft-celebrate] .mw-object-status--completed, [data-craft-celebrate] .mw-object-status--completed svg) { animation: none !important; }
  html[data-craft-still] :is(dialog[open], .mw-check:checked, .mw-radio:checked, .plugin-rail-items .immersive-plugin-link[aria-current], [data-craft-new])::after,
  html[data-craft-still] dialog[open]::backdrop,
  html[data-craft-still] :is([data-graph-node], [data-kanban-card]) *::after { animation: none !important; }
  html[data-craft-still] [data-assistant-island] :is(*, *::before, *::after) { animation: none !important; }
  html[data-craft-still] :is(dialog, dialog::backdrop, [data-just-opened], [data-just-opened] > *, .is-arriving, .is-arriving *) { transition: none !important; animation: none !important; }
  /* Under automation nothing eases either, so a reading taken right after a change sees the settled value. */
  html[data-craft-still] *, html[data-craft-still] *::before, html[data-craft-still] *::after { transition-duration: 0s !important; transition-delay: 0s !important; }
`;

export const CRAFT_FINISH_STYLES = MOTION_STYLES + CRAFT_BASE_STYLES + TOUCH_TARGET_STYLES + ASSISTANT_STAGE_STYLES + ASSISTANT_PROCESS_STYLES + STILL_RESET;

/** Behaviour for the craft layer. Everything here is presentation: it never writes Goal state,
 * never moves focus and never cancels another handler. Without it the pages look the same, only
 * without tooltips, landing washes and the completion moment. */
export const CRAFT_FINISH_CLIENT_SCRIPT = `
(function craftFinish() {
  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", craftFinish, { once: true }); return; }
  if (globalThis.__molisCraftFinish) return;
  globalThis.__molisCraftFinish = true;
  const root = document.documentElement;
  const body = document.body;
  if (!body) return;
  const still = navigator.webdriver === true;
  if (still) root.setAttribute("data-craft-still", "");
  const reduced = () => still || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const embedded = body.hasAttribute("data-pane-embedded");
  const workbench = body.classList.contains("immersive-workbench");

  /* Opening a project: the sheet and the bar settle in. Once per page. */
  if (workbench && !embedded && !reduced()) {
    body.classList.add("is-craft-opening");
    setTimeout(() => body.classList.remove("is-craft-opening"), 1400);
  }

  /* Arrival plays once per surface: the first time a work surface is revealed it carries \`is-arriving\` for one
   * arrival's length; showing it again later (a tab switch, a return) never replays the cascade. */
  const arrived = new WeakSet();
  const arrive = (surface) => {
    if (arrived.has(surface) || surface.hidden || reduced()) { arrived.add(surface); return; }
    arrived.add(surface);
    surface.classList.add("is-arriving");
    setTimeout(() => surface.classList.remove("is-arriving"), 900);
  };
  if (workbench) {
    document.querySelectorAll("[data-work-surface]").forEach((surface) => { if (!surface.hidden) arrive(surface); });
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target;
        if (node instanceof HTMLElement && node.hasAttribute("data-work-surface") && !node.hidden) arrive(node);
      }
    }).observe(body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  }

  /* A disclosure lets its content settle in only when a person opened it; rendering one already open stays still. */
  let userToggleAt = 0;
  const noteToggle = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("summary, [data-home-open-event]")) userToggleAt = Date.now();
  };
  document.addEventListener("click", noteToggle, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") noteToggle(event); }, true);
  const settleOpened = (node) => {
    if (reduced() || !node) return;
    node.setAttribute("data-just-opened", "");
    setTimeout(() => node.removeAttribute("data-just-opened"), 420);
  };
  document.addEventListener("toggle", (event) => {
    const details = event.target;
    if (details instanceof HTMLDetailsElement && details.open && Date.now() - userToggleAt < 400) settleOpened(details);
  }, true);
  document.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest("[data-home-open-event]") : null;
    if (row) requestAnimationFrame(() => settleOpened(document.querySelector(".immersive-home .home-erow-wrap.is-open .home-erow__slot")));
  });

  /* Tools zone: the three used last stay on the rail; 全部工具 opens the rest in place and closes
   * again once one is chosen. Presentation only — opening a tool is still the rail's own click. */
  const RECENT_KEY = "molis-work:rail-recent-tools";
  const railList = document.querySelector(".plugin-rail-items");
  if (railList) {
    const readRecent = () => {
      try { const value = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(value) ? value.filter((item) => typeof item === "string") : []; }
      catch { return []; }
    };
    const paintRecent = () => {
      const recent = new Set(readRecent().slice(0, 3));
      railList.querySelectorAll('[data-rail-zone="tool"][data-plugin-id]').forEach((node) => node.classList.toggle("is-recent", recent.has(node.dataset.pluginId)));
    };
    const remember = (id) => {
      const list = readRecent();
      if (list[0] === id) return;
      try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...list.filter((item) => item !== id)].slice(0, 8))); } catch { /* Ignore localStorage write failure for recent plugin list. */ }
      paintRecent();
    };
    const toggle = railList.querySelector("[data-rail-tools-toggle]");
    const toggleLabel = toggle && toggle.querySelector("span");
    const openText = toggleLabel ? toggleLabel.textContent : "";
    const closeText = (toggleLabel && toggleLabel.dataset.railToggleLabel) || openText;
    const setOpen = (open) => {
      railList.classList.toggle("is-tools-open", open);
      if (!toggle) return;
      const text = open ? closeText : openText;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", text);
      toggle.title = text;
      if (toggleLabel) toggleLabel.textContent = text;
    };
    if (toggle) toggle.addEventListener("click", () => setOpen(!railList.classList.contains("is-tools-open")));
    railList.addEventListener("click", (event) => {
      const chosen = event.target instanceof Element && event.target.closest('[data-rail-zone="tool"][data-plugin-id], [data-rail-zone="extend"]');
      if (!chosen) return;
      if (chosen.matches("[data-plugin-id]") && chosen.dataset.railZone === "tool") remember(chosen.dataset.pluginId);
      if (railList.classList.contains("is-tools-open")) requestAnimationFrame(() => setOpen(false));
    });
    // A tool opened any other way — search, a link, a restored tab — counts as used too.
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target;
        if (node instanceof Element && node.matches('[data-rail-zone="tool"][data-plugin-id][aria-current]')) remember(node.dataset.pluginId);
      }
    }).observe(railList, { subtree: true, attributes: true, attributeFilter: ["aria-current"] });
    paintRecent();
  }

  /* Presentation of drag: the source leaves a faded hole; drop areas become visible. */
  const endDrag = () => {
    document.querySelectorAll("[data-craft-drag-source]").forEach((node) => node.removeAttribute("data-craft-drag-source"));
    body.removeAttribute("data-craft-dragging");
  };
  document.addEventListener("dragstart", (event) => {
    const source = event.target instanceof Element ? event.target.closest("[draggable='true']") : null;
    if (!source) return;
    requestAnimationFrame(() => {
      if (!source.matches(".tab-item, .tab-item *")) source.setAttribute("data-craft-drag-source", "");
      body.setAttribute("data-craft-dragging", "");
    });
  }, true);
  document.addEventListener("dragend", endDrag, true);
  document.addEventListener("drop", () => setTimeout(endDrag, 0), true);

  /* The completion moment: a ring and a handful of sparks from the mark that just turned done. */
  const celebrate = (mark) => {
    const host = mark;
    host.setAttribute("data-craft-celebrate", "");
    setTimeout(() => host.removeAttribute("data-craft-celebrate"), 900);
    if (reduced()) return;
    const box = (mark.querySelector(".mw-object-status--completed svg") || mark).getBoundingClientRect();
    if (!box.width) return;
    const burst = document.createElement("div");
    burst.className = "craft-burst";
    burst.setAttribute("aria-hidden", "true");
    burst.style.left = Math.round(box.left + box.width / 2) + "px";
    burst.style.top = Math.round(box.top + box.height / 2) + "px";
    const colours = ["var(--celebrate-a)", "var(--celebrate-b)", "var(--celebrate-c)", "var(--celebrate-a)"];
    let html = "<b></b>";
    for (let index = 0; index < 18; index += 1) {
      const angle = (index / 18) * Math.PI * 2 + Math.random() * .35;
      const distance = 26 + Math.random() * 34;
      html += '<i style="--x:' + Math.round(Math.cos(angle) * distance) + "px;--y:" + Math.round(Math.sin(angle) * distance - 8) + "px;--r:" + Math.round(Math.random() * 320 - 160) + "deg;--c:" + colours[index % colours.length] + ";--d:" + Math.round(640 + Math.random() * 360) + 'ms"></i>';
    }
    burst.innerHTML = html;
    body.append(burst);
    setTimeout(() => burst.remove(), 1200);
  };
  /* Something that just arrived: one wash from its leading edge. A field whose content changed passes "field": the wash is
     translucent so its words stay readable, and it reaches a little past the field's edge. */
  const land = (node, variant) => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-new", variant === "field" ? "field" : "");
    setTimeout(() => node.removeAttribute("data-craft-new"), 1700);
  };
  /* A page reached by going forward or back arrives from that side. */
  const turn = (node, back) => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-turn", back ? "back" : "forward");
    setTimeout(() => node.removeAttribute("data-craft-turn"), 600);
  };
  /* It became the person's turn on this thing: one ring, once. */
  const ask = (node) => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-ask", "");
    setTimeout(() => node.removeAttribute("data-craft-ask"), 900);
  };
  /* The same object in a new place: "from" is the element that leaves, "change" redraws the page (it may return a promise),
     and the element the new page marks data-craft-carried is where the object went. Without the browser's view transitions,
     or with reduced motion, the change simply happens. */
  const carry = (from, change) => {
    if (!from || reduced() || typeof document.startViewTransition !== "function") return change();
    const name = (node, value) => { if (node) node.style.viewTransitionName = value; };
    const arrived = () => document.querySelector("[data-craft-carried]");
    const clear = () => { name(from, ""); name(arrived(), ""); };
    name(from, "craft-carried");
    document.startViewTransition(() => Promise.resolve(change()).then(() => { name(from, ""); name(arrived(), "craft-carried"); }))
      .finished.then(clear, clear);
  };
  /* Plugins may mark their own moments; all of them are presentation only. */
  globalThis.molisCraft = Object.freeze({ celebrate, land, turn, ask, carry });

  if (!workbench) return;

  /* Something new lands once: any row carrying data-craft-land="<key>" washes when it first appears after initial settle. */
  const known = new Set([...document.querySelectorAll("[data-craft-land]")].map((node) => node.dataset.craftLand).filter(Boolean));
  const settledAt = Date.now() + 2500;
  const landed = (id) => document.querySelectorAll('[data-craft-land="' + CSS.escape(id) + '"]').forEach((node) => land(node));

  /* An object that finishes gets its moment where you are looking at it: any status host carrying data-craft-focal="<key>". */
  const finished = new Map();
  const readFocal = () => {
    document.querySelectorAll("[data-craft-focal]").forEach((mark) => {
      const key = mark.dataset.craftFocal || "";
      if (!key) return;
      const done = mark.classList.contains("mw-object-status--completed") || !!mark.querySelector(".mw-object-status--completed");
      const before = finished.get(key);
      finished.set(key, done);
      if (done && before === false) celebrate(mark);
    });
  };

  let queued = 0;
  const settle = () => {
    queued = 0;
    readFocal();
    const fresh = [];
    document.querySelectorAll("[data-craft-land]").forEach((node) => {
      const id = node.dataset.craftLand;
      if (id && !known.has(id)) { known.add(id); fresh.push(id); }
    });
    if (Date.now() > settledAt && fresh.length && fresh.length <= 3) fresh.forEach(landed);
  };
  const QUIET = ".xterm, .terminal, .craft-burst, .craft-tip";
  new MutationObserver((records) => {
    if (queued) return;
    const relevant = records.some((record) => {
      const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      return node && !node.closest(QUIET);
    });
    if (relevant) queued = setTimeout(settle, 160);
  }).observe(body, { childList: true, subtree: true });
  readFocal();
})();
`;

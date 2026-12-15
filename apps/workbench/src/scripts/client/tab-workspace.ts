import { SYSTEM_TABS_FACTORY, SCROLL_MEMORY_FACTORY } from "./system-tabs.js";
import { SIDE_PANE_FACTORY } from "../../side-panel.js";
import { platformSearchRows } from "../../search-rows.js";
import { directorySurface, readClientPluginDirectory, readClientPluginTitles } from "../../plugin-directory.js";
import { dispatchFileHandler, matchFileHandlers, matchesMimePattern, normalizeFileExtension } from "../../file-handlers.js";
import { createTabWorkspaceOps, isLoosePluginTab, settlePluginTabs, withLayout, withPluginGroups, withSidePane } from "../../tab-workspace-ops.js";
import { PLUGIN_TAB_GROUPS_FACTORY } from "./plugin-tab-groups.js";
import { OPENED_PLUGIN_RECORD_SCRIPT } from "./plugin-open-record.js";
import { TAB_DRAG_SLOT_FACTORY } from "./tab-drag-slot.js";
import { TAB_SASH_FACTORY } from "./tab-sash.js";
import { TAB_REORDER_MS } from "../../tab-reorder.js";
import { TAB_SHARE_MAX, TAB_SHARE_MIN, TAB_SHARE_MIN_TOUCH } from "../../tab-strip-share.js";
import { TAB_SASH_HALF, TAB_SASH_INSET, TAB_SPLIT_EDGE_X, TAB_SPLIT_EDGE_Y, TAB_SPLIT_RATIO } from "../../tab-split-drop.js";
import { TAB_WORKSPACE_PANES_PART } from "./tab-workspace-panes.js";
import { TAB_WORKSPACE_STRIP_PART } from "./tab-workspace-strip.js";
import { TAB_WORKSPACE_PLACES_PART } from "./tab-workspace-places.js";
import { TAB_WORKSPACE_PLUGINS_PART } from "./tab-workspace-plugins.js";
import { TAB_WORKSPACE_MENUS_PART } from "./tab-workspace-menus.js";
import { TAB_WORKSPACE_DRAG_PART } from "./tab-workspace-drag.js";
import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import { RELOAD_IN_PLACE_KEY } from "../../reload-in-place.js";
import { KIT_SETTINGS_SECTIONS } from "../../platform-settings-registry.js";

export { placeLayoutMenu } from "./tab-workspace-menus.js";

/** Cross-plugin tabs and split panes. */
export const TAB_WORKSPACE_FACTORY_SCRIPT = `(host) => {
  const { showToast, translate: readText, getSurface, setWorkSurface, setDirectory, setWorkspaceMode, setMobileView, getProjectId } = host;
  const root = document.querySelector("[data-tab-workspace]");
  const panesEl = document.querySelector("[data-tab-panes]");
  const pool = document.querySelector("[data-surface-pool]");
  if (!root || !panesEl || !pool) return { pluginTitle: () => globalThis.t.text("workbench.immersive-shell.plugin"), homeNavigationFrom: () => () => false, apply() {}, openPlugin() {}, openPluginRecord() {}, openItem() {}, openBeside() {}, setExclusive() {}, restore() {}, isExclusive() { return false; },
    leavePlugin() { return false; }, closeCover() { return false; }, openCover() {}, registerCover() {}, noteCover() {}, coverPlace() { return ""; }, goHistory() { return false; }, shownPlugin() { return null; }, exclusive() { return null; } };
  const PLATFORM_SEARCH_ROWS = ${JSON.stringify(platformSearchRows())};
  // The Host's plugin directory on the page: each plugin's group colour (the hue its Manifest declares), what ＋ lists (口径 8),
  // declared search/record rows (113-B1) and where opening it lands in the side panel. A plugin added or taken out in place brings the next page, and its directory, with it.
  const readDirectory = ${readClientPluginDirectory.toString()};
  let directory = readDirectory(document);
  const resolveSurface = ${directorySurface.toString()};
  const placeOf = (plugin) => directory.find((entry) => entry.id === plugin);
  const recordRowOf = (plugin) => { const row = placeOf(plugin)?.record_row; return row ? [plugin, row.selector, row.id_dataset] : null; };
  const searchRowOf = (plugin) => { const row = placeOf(plugin)?.search_row; return row ? [plugin, row.selector, row.id_dataset] : PLATFORM_SEARCH_ROWS.find(([id]) => id === plugin) || null; };
  const safeQueryAll = (scope, selector) => { try { return [...scope.querySelectorAll(selector)]; } catch { return []; } };
  const safeClosest = (element, selector) => { try { return element?.closest(selector) || null; } catch { return null; } };
  const rowOf = (plugin) => recordRowOf(plugin) || searchRowOf(plugin);
  const iconOf = (plugin) => placeOf(plugin)?.icon ?? "package";
  const iconSvgOf = (plugin) => {
    const uri = placeOf(plugin)?.icon_svg_data_uri;
    return typeof uri === "string" && uri.startsWith("data:image/svg+xml;charset=utf-8,") ? uri : null;
  };
  // A plugin whose only place is a side view (the directory's \`side\`) opens there: the right side is a pane of this workspace, so
  // it is the side's own open (recall or open, never a second copy), not an event sent before the workspace knows.
  const openInSide = (plugin, item, title) => {
    const key = placeOf(plugin)?.side;
    if (key) sidePane?.open(key, item ? { item, title } : null);
    return Boolean(key);
  };
  // An open that names an item of a plugin with an item side view (\`opens_items\`) lands in that view first, unless it comes from
  // the plugin's own frames (its "open as a page" goes to the main area) (context-program §21.6).
  const openItemInSide = (plugin, item, title, origin) => {
    const key = item && origin !== plugin && placeOf(plugin)?.side_item;
    if (key) sidePane?.open(key, { item, title });
    return Boolean(key);
  };
  const readTitles = ${readClientPluginTitles.toString()};
  const PLUGIN_TAB_TITLES = Object.create(null);
  const refreshPluginTitles = () => {
    for (const id of Object.keys(PLUGIN_TAB_TITLES)) delete PLUGIN_TAB_TITLES[id];
    PLUGIN_TAB_TITLES.home = globalThis.t.text("workbench.immersive-navigation.project-home");
    PLUGIN_TAB_TITLES.market = globalThis.t.text("workbench.tab-workspace.plugin-market");
    document.querySelectorAll("[data-work-surface]").forEach((surface) => {
      const id = surface.dataset.workSurface;
      if (surface.dataset.workSurfaceLabel) PLUGIN_TAB_TITLES[id] = surface.dataset.workSurfaceLabel;
    });
    Object.assign(PLUGIN_TAB_TITLES, readTitles(document));
  };
  refreshPluginTitles();
  const GROUP_COLOR = { grey: "var(--hue-gray)", blue: "var(--hue-blue)", red: "var(--hue-red)", yellow: "var(--hue-yellow)", green: "var(--hue-green)", pink: "var(--hue-pink)", purple: "var(--hue-purple)", cyan: "var(--hue-cyan)" };
  const ops = (${withLayout.toString()})((${withSidePane.toString()})((${withPluginGroups.toString()})((${createTabWorkspaceOps.toString()})(PLUGIN_TAB_TITLES, surface => resolveSurface(directory, surface)), ${settlePluginTabs.toString()}, ${isLoosePluginTab.toString()})));
${TAB_WORKSPACE_PANES_PART}
${TAB_WORKSPACE_STRIP_PART}
${TAB_WORKSPACE_PLACES_PART}
${TAB_WORKSPACE_PLUGINS_PART}
${TAB_WORKSPACE_MENUS_PART}
${TAB_WORKSPACE_DRAG_PART}
  const TAB_SPLIT_EDGE_X = ${TAB_SPLIT_EDGE_X};
  const TAB_SPLIT_EDGE_Y = ${TAB_SPLIT_EDGE_Y};
  const TAB_SPLIT_RATIO = ${TAB_SPLIT_RATIO};
  const TAB_SASH_INSET = ${TAB_SASH_INSET};
  const TAB_SASH_HALF = ${TAB_SASH_HALF};
  const TAB_REORDER_MS = ${TAB_REORDER_MS};
  // The product's one curve for things that move, as the page's tokens have it (DESIGN.md Motion; POLISH-33).
  const TAB_REORDER_EASE = getComputedStyle(document.documentElement).getPropertyValue("--ease-quint").trim() || "ease-out";
  const TAB_SHARE_MAX = ${TAB_SHARE_MAX};
  const TAB_SHARE_MIN = ${TAB_SHARE_MIN};
  const TAB_SHARE_MIN_TOUCH = ${TAB_SHARE_MIN_TOUCH};
  const storageKey = "molis-work-tab-workspace:" + (getProjectId() || "board");
  const itemsStorageKey = storageKey + ":by-item";
  const activeItemStorageKey = storageKey + ":active-item";
  const windowStorageKey = storageKey + ":window";
  const readItemLayouts = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(itemsStorageKey) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  };
  const paneParams = new URLSearchParams(location.search), personal = getProjectId() === "personal";
  // A link that asked for a plugin page (onboarding sends the person to Todo) is honored over "entering starts at home".
  let pluginRequestedOnLoad = false;
  const embedded = window.parent !== window && paneParams.has("workbenchPane");
  // A nested workbench creates temporary tabs. Its owner passes the lasting place in the fragment, outside host.search.
  const embeddedPlace = embedded ? new URLSearchParams(location.hash.slice(1)).get("place") : null;
  if (embedded) document.body.dataset.paneEmbedded = "true";
  let openingSource = false, sourceReadPending = false;
  /** What this window last showed, read instead of the layout every window shares only after a language switch reloaded it. */
  const windowLayout = embedded ? null : (() => {
    try {
      if (!sessionStorage.getItem(${JSON.stringify(RELOAD_IN_PLACE_KEY)})) return null;
      sessionStorage.removeItem(${JSON.stringify(RELOAD_IN_PLACE_KEY)});
      const saved = JSON.parse(sessionStorage.getItem(windowStorageKey) || "null");
      return saved && typeof saved === "object" ? saved : null;
    } catch { return null; }
  })();
  let currentWorkItemId = embedded ? null : windowLayout ? (typeof windowLayout.item === "string" ? windowLayout.item : null) : (() => { try { return localStorage.getItem(activeItemStorageKey) || null; } catch { return null; } })();
  const panes = host.paneMessages;
  if (embedded) {
    document.addEventListener("pointerdown", () => notifyParent("workbench-pane-focus"), true);
    document.addEventListener("focusin", () => notifyParent("workbench-pane-focus"));
    document.addEventListener("click", (event) => {
      const link = event.target.closest("a[href]");
      if (!link) return;
      const path = new URL(link.href, location.origin).pathname;
      if (!path.includes("/settings")) return;
      event.preventDefault();
      notifyParent("workbench-open-settings", { href: link.href });
    });
  }
  const offeredPlugin = (plugin) => Boolean(document.querySelector('[data-global-menu] [data-plugin-id][data-work-surface-open="' + CSS.escape(plugin) + '"], [data-plugin-strip] [data-plugin-id][data-work-surface-open="' + CSS.escape(plugin) + '"]')); // a link opens only a plugin this project offers: its menu or strip lists the plugins it has on (RAC-400)
  // A plugin taken out of the project keeps its tabs where they were, greyed and marked, with nothing else moving; added back,
  // they work again (design README, shared part 7). A Host surface is never one: it has its own stage or settings page.
  const removedPlugin = (plugin) => Boolean(plugin) && plugin !== "home" && plugin !== "market" && !offeredPlugin(plugin)
    && !document.querySelector('[data-work-surface="' + CSS.escape(plugin) + '"], [data-settings-page="' + CSS.escape(plugin) + '"]');
  /** What a pane shows for a tab of a plugin no longer in the project: what happened, and that adding it back brings it back. */
  const showRemoved = (pane, plugin) => {
    const body = panesEl.querySelector('[data-tab-pane="' + pane.id + '"] [data-tab-pane-body]');
    let stage = body?.querySelector(":scope > [data-tab-removed-stage]");
    if (!plugin || !body) { stage?.remove(); return; }
    if (!stage) { stage = document.createElement("div"); stage.className = "mw-empty tab-removed-stage"; stage.setAttribute("role", "status"); body.append(stage); }
    if (stage.dataset.tabRemovedStage === plugin) return;
    stage.dataset.tabRemovedStage = plugin;
    const title = document.createElement("h2"), note = document.createElement("p");
    title.textContent = globalThis.t.text("workbench.tab-workspace.plugin-was-removed-project", { plugin: ops.pluginTitle(plugin) });
    note.textContent = globalThis.t.text("workbench.tab-workspace.its-tabs-content-still-here-add-back-project");
    stage.replaceChildren(title, note);
  };
  // A plugin that did not start draws its placeholder stage marked unavailable (owner-unavailable.ts, project-plugin-stages);
  // its tabs carry the amber point and stay (design README, shared part 7).
  const failedPlugin = (plugin) => Boolean(plugin) && Boolean(document.querySelector('[data-work-surface="' + CSS.escape(plugin) + '"]${UNAVAILABLE_STAGE}'));
  /* Records their plugin said are gone (molis-work:record-gone, sent by the page that tried to show one): their tabs are struck
     through and stay; shown, the pane says so and offers the way out. Kept for this page only: a reload asks the plugin again. */
  const goneRecords = new Set();
  const goneKey = (plugin, itemId) => plugin + "|" + itemId;
  const goneRecord = (tab) => tab.kind === "item" && goneRecords.has(goneKey(tab.plugin, tab.itemId));
  /** Marks the tab of one gone record, wherever this document owns it (a main tab, or a main tab moved to the right side). */
  const noteGone = (plugin, itemId) => {
    if (typeof plugin !== "string" || typeof itemId !== "string" || goneRecords.has(goneKey(plugin, itemId))) return;
    goneRecords.add(goneKey(plugin, itemId)); apply();
    // A main tab moved to the right side is drawn by the side's own strip: its draw runs off the side's state too, not off this
    // workspace's apply(), so mark that tab there as well (07-AUDIT: a pane page reports the record it shows is gone).
    sidePane?.restore();
  };
  document.addEventListener("molis-work:record-gone", (event) => {
    const { plugin, itemId } = event.detail || {};
    if (typeof plugin !== "string" || typeof itemId !== "string") return;
    // A split pane is another document (07-AUDIT): its tabs are drawn by the page around it, so the pane page hands the report
    // up too; the page marks the tab it belongs to (checked with 'paneMessages.recordGone' before it is taken, S-30). The
    // pane document marks its own view so the reason shows where the record was.
    if (embedded) notifyParent("workbench-pane-record-gone", { plugin, itemId });
    noteGone(plugin, itemId);
  });
  /** What a pane shows for a tab whose record is gone: what happened, closing the tab, and the plugin's own list. */
  const showGone = (pane, tab) => {
    const body = panesEl.querySelector('[data-tab-pane="' + pane.id + '"] [data-tab-pane-body]');
    let stage = body?.querySelector(":scope > [data-tab-gone-stage]");
    if (!tab || !body) { stage?.remove(); return; }
    if (!stage) { stage = document.createElement("div"); stage.className = "mw-empty tab-removed-stage"; stage.setAttribute("role", "status"); body.append(stage); }
    if (stage.dataset.tabGoneStage === tab.id) return;
    stage.dataset.tabGoneStage = tab.id;
    const title = document.createElement("h2"), note = document.createElement("p"), actions = document.createElement("div");
    title.textContent = globalThis.t.text("workbench.tab-workspace.one-no-longer-here");
    note.textContent = globalThis.t.text("workbench.tab-workspace.may-have-been-deleted-moved-another-project-tab");
    const button = (label, variant, run) => { const node = document.createElement("button"); node.type = "button"; node.className = "mw-btn mw-btn--" + variant; node.textContent = label; node.addEventListener("click", run); return node; };
    actions.className = "mw-empty__actions";
    actions.append(button(globalThis.t.text("workbench.tab-workspace.close-tab"), "secondary", () => { closeTabBack(pane.id, tab.id); focusActiveTab(); }),
      button(globalThis.t.text("workbench.tab-workspace.back-plugin-list", { plugin: ops.pluginTitle(tab.plugin) }), "ghost", () => openPlugin(tab.plugin)));
    stage.replaceChildren(title, note, actions);
  };
  let state = ops.create(), column = "main";
  let unsaved = false; // a layout this device would not keep is said once, and again only after it saved since
  const restore = (requested = null, resetLayout = false) => {
    if (embedded) {
      state = ops.create();
      const pane = ops.focused(state);
      const plugin = paneParams.get("panePlugin") || "home";
      if (paneParams.has("paneItem")) ops.openItem(state, plugin, paneParams.get("paneItem"), paneParams.get("paneTitle"));
      else ops.openPlugin(state, plugin);
      if (paneParams.has("paneView")) ops.writeView(state, pane.id, paneParams.get("paneView"));
      apply();
      return;
    }
    try {
      openingSource = Boolean(currentWorkItemId && readItemLayouts()[currentWorkItemId]?.openingSource);
      const stored = windowLayout?.state ?? (currentWorkItemId ? (readItemLayouts()[currentWorkItemId]?.state ?? null) : JSON.parse(localStorage.getItem(storageKey) || "null"));
      // Only a layout of another shape starts fresh (口径 4). One naming a plugin this project no longer offers, or one Home no
      // longer has at all, is read as it is: that plugin's tabs stay, marked removed (removedPlugin), until added back or closed.
      if (!resetLayout && isCurrent(stored)) {
        state = ops.normalizeLayout(stored);
      } else if (stored || resetLayout) {
        state = ops.create();
        tabHistory.clear(); sessionStorage.removeItem(HISTORY_KEY);
      }
    } catch { /* Ignore unavailable or corrupt persisted tab layout. */ }
    sidePane?.restore();
    // The right side kept alone (独看) has the focus it had.
    if (ops.soloSide(state)) column = "side";
    if (state.exclusive) coverPlace = historyCoverPlace(state.exclusive);
    const dropParams = (...names) => { const url = new URL(location.href); names.forEach(name => url.searchParams.delete(name)); history.replaceState(history.state, "", url); };
    let requestedPlugin = paneParams.get("openPlugin"), requestedItem = paneParams.get("openItem");
    // A link made where this project's keys are not known (a row read across projects) names the plugin by its UUID.
    if (requestedPlugin) requestedPlugin = resolveSurface(directory, requestedPlugin);
    // The shell's own materials surface is not a plugin: ?openPlugin=materials&openItem=<workspace:path> opens the main-area
    // reader as the side panel's 「在主区打开」 does (BL-materials-object-link), with the same object id.
    if (requestedPlugin === "materials" && requestedItem) {
      ops.setExclusive(state, null);
      const opened = ops.openItem(state, "materials", requestedItem, paneParams.get("openTitle") || undefined);
      if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView"));
      dropParams("openPlugin", "openItem", "openTitle", "openView");
      requestedPlugin = null;
    }
    // A side-panel plugin takes the link there (the directory's side place).
    if (requestedPlugin && (openInSide(requestedPlugin, requestedItem || paneParams.get("openRecord"), paneParams.get("openTitle"))
      || openItemInSide(requestedPlugin, requestedItem, paneParams.get("openTitle")))) { dropParams("openPlugin", "openItem", "openTitle", "openRecord"); requestedPlugin = null; }
    if (requestedPlugin && placeOf(requestedPlugin) && requestedItem && offeredPlugin(requestedPlugin)) {
      ops.setExclusive(state, null);
      const opened = !recall(requestedPlugin, requestedItem) && ops.openItem(state, requestedPlugin, requestedItem, paneParams.get("openTitle") || undefined);
      if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView"), opened.id);
      dropParams("openPlugin", "openItem", "openTitle", "openView");
    }
    // A record in a plugin whose objects open from its own list (Forms, Dataset, PPT…): jump to it once the list is up.
    const requestedRecord = paneParams.get("openRecord");
    // Only the plugin asked for: open its page, if this project offers it (its menu lists the plugins it has on).
    if (requestedPlugin && !requestedItem && !requestedRecord && placeOf(requestedPlugin)) {
      if (requestedPlugin === "home" || offeredPlugin(requestedPlugin)) {
        if (ops.soloSide(state)) ops.toggleSolo(state);
        column = "main";
        ops.setExclusive(state, null);
        const opened = !recall(requestedPlugin) && ops.openPlugin(state, requestedPlugin);
        if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView"), opened.id);
        pluginRequestedOnLoad = true;
      }
      dropParams("openPlugin", "openView");
    }
    if (requestedPlugin && requestedRecord) {
      dropParams("openPlugin", "openRecord");
      requestAnimationFrame(() => openPluginRecord(requestedPlugin, requestedRecord));
    }
    // Resolve an item the address asks for before applying saved tabs; applying the old
    // active item first can enqueue a stale document read over the requested one.
    if (requested && offeredPlugin(requested.plugin)) {
      ops.setExclusive(state, null);
      ops.openItem(state, requested.plugin, requested.itemId, titleForItem(requested.plugin, requested.itemId));
      setDirectory(requested.plugin, false, false);
    }
    removeSettingsPages();
    apply();
    persist();
  };
  const systemTabs = (${SYSTEM_TABS_FACTORY})({getState:()=>state,ops,apply:()=>apply(),persist,close:(pane,id)=>closeTabBack(pane,id),embedded});
  const collapsePluginStage = (plugin) => {
    const surface = topLevelSurface(plugin);
    if (!surface) return;
    surface.setAttribute("data-expanded", "false");
    const workspace = surface.querySelector(".plugin-stage-workspace, [data-artifact-stage-workspace]");
    if (workspace) workspace.hidden = true;
    surface.querySelectorAll(".is-selected").forEach((row) => {
      row.classList.remove("is-selected");
      if (row.hasAttribute("aria-selected")) row.setAttribute("aria-selected", "false");
    });
    // The open object left the screen without the plugin knowing: stop naming it to the Assistant and the placement bar.
    [surface, ...surface.querySelectorAll("[data-assistant-context]")].forEach((node) => {
      if (!node.hasAttribute("data-assistant-context")) return;
      try {
        const context = JSON.parse(node.getAttribute("data-assistant-context") || "{}");
        if (!context.object) return;
        delete context.object;
        delete context.unsaved;
        node.setAttribute("data-assistant-context", JSON.stringify(context));
      } catch { /* Ignore malformed assistant context metadata on surface. */ }
    });
  };
  // A page load or a burst of state changes renders several times in a row, each naming the same object: the plugin
  // hears it once. Only an identical, immediately repeated request is dropped; "no item" to a page showing one never is.
  const lastSelection = new WeakMap();
  // Collapses the shell makes itself (showing a page for the first time, returning from a tab, the plugin tab) are
  // not the person closing a record: the record watcher below lets them pass, and the callers keep history themselves.
  const shellCollapse = new Set();
  /* The record opened on a plugin's own page (a note, a document, a form) is remembered per plugin on this device,
     so a reload reopens it. Going back to the list forgets it. Feed keeps its own reading state. */
  const RECORDS_KEY = "molis-work-plugin-records:" + (getProjectId() || "board");
  let openRecords = {};
  if (!embedded) {
    try {
      const saved = JSON.parse(localStorage.getItem(RECORDS_KEY) || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) openRecords = Object.fromEntries(Object.entries(saved).filter(([, id]) => typeof id === "string" && id));
    } catch { /* Ignore unavailable or corrupt open-record storage. */ }
  }
  const saveRecords = () => { if (!embedded) try { localStorage.setItem(RECORDS_KEY, JSON.stringify(openRecords)); } catch { /* Ignore storage quota or private-mode write failure. */ } };
  /* What each plugin's surface last showed: its own page ("page") or one of its tabs ("tab:<id>"). Returning to the
     same thing keeps it as it was, down to where it was scrolled. */
  const surfaceShows = new Map();
  const {rememberScroll,restoreScroll} = (${SCROLL_MEMORY_FACTORY})();
  /* The entries that open a cover, wherever the bar keeps them. Pressed again while their cover is up, they close it. */
  const COVER_OPENERS = {
    settings: '[data-directory-open="settings"]',
    capabilities: '[data-capabilities-open]',
    "project-settings": '[data-directory-open="project-settings"]',
    market: ':is([data-dock], [data-global-menu]) [data-plugin-id="market"]',
  };
  const CAPABILITY_COVER_SECTIONS = new Set(${JSON.stringify(KIT_SETTINGS_SECTIONS)});
  const activeCoverOpener = () => state.exclusive === "settings" && CAPABILITY_COVER_SECTIONS.has(String(coverPlace || "").split(" ")[0]) ? "capabilities" : state.exclusive;
  const tabShareObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const node = entry.target;
      shareTabStrip(node.matches("[data-tab-scroll]") ? node : node.querySelector("[data-tab-scroll]"));
    }
  });
  // Dragging the side panel changes the space reserved in the bar without resizing the window. Watch both independent
  // boxes before paint, never the strip whose width sharing writes (--tabs-hug), which would feed back into this observer.
  const titlebarWatched = new WeakSet();
  const shareTitlebar = (bar) => { const scroll = bar.querySelector(":scope > [data-titlebar-tabs] [data-tab-scroll]"); if (scroll) shareTabStrip(scroll); };
  const watchTitlebar = (strip) => {
    const bar = strip.parentElement;
    if (!bar || titlebarWatched.has(bar)) return;
    titlebarWatched.add(bar);
    const sizes = new ResizeObserver(() => shareTitlebar(bar));
    sizes.observe(bar);
    const side = document.querySelector("[data-side-panel]");
    if (side) sizes.observe(side);
    new MutationObserver(() => shareTitlebar(bar)).observe(bar, { childList: true, subtree: true });
  };
  const titlebarStrip = document.querySelector("[data-titlebar-tabs]");
  if (titlebarStrip) new ResizeObserver(() => {
    requestAnimationFrame(() => {
      document.querySelectorAll('.tab-strip:not([hidden]) [data-tab-id][aria-current]').forEach((tab) => {
        if (tab.getClientRects().length) scrollTabIntoStrip(tab);
      });
    });
  }).observe(titlebarStrip);
  const exclusiveEl = document.querySelector("[data-tab-exclusive]");
  let applying = false;
  let applyQueued = false;
  let historyLock = false;
  /* Where each pane has been: plugin pages ("plugin:<id>"), tabs (their id) and the covers opened over it
     ("cover:<kind>"). Kept for this browser session, so a reload keeps the way back. */
  const HISTORY_KEY = "molis-work-tab-history:" + (getProjectId() || "board");
  const HISTORY_LIMIT = 60;
  const tabHistory = new Map();
  if (!embedded) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(HISTORY_KEY) || "null");
      if (saved && typeof saved === "object") for (const [paneId, entry] of Object.entries(saved)) {
        const stack = Array.isArray(entry?.stack) ? entry.stack.filter((id) => typeof id === "string").slice(-HISTORY_LIMIT) : [];
        if (stack.length) tabHistory.set(paneId, { stack, index: Math.max(-1, Math.min(Number(entry.index) || 0, stack.length - 1)) });
      }
    } catch { /* Ignore unavailable or corrupt session tab history. */ }
  }
  const persistHistory = () => { // A closed pane's way back goes with it (VUX-36): the map holds only the panes that are open.
    for (const paneId of tabHistory.keys()) if (paneId !== "side" && !state.panes.some((pane) => pane.id === paneId)) tabHistory.delete(paneId); if (embedded) return;
    try { sessionStorage.setItem(HISTORY_KEY, JSON.stringify(Object.fromEntries(tabHistory))); } catch { /* Ignore sessionStorage write failure. */ }
  };
  // Where inside a cover the person is (a settings category, the page it loaded), so Back walks those too.
  let coverPlace = "";
  /* Covers (settings, project settings, market, capabilities) are opened by their owners, who register how;
     history and the bar reopen them the same way. */
  const coverOpeners = new Map();
  // Search and record rows are read dynamically from the live plugin directory (113-B1).
  const DIRECTORY_HUES = Object.fromEntries(directory.filter((entry) => entry.hue).map((entry) => [entry.id, entry.hue]));
  const pluginGroups = (${PLUGIN_TAB_GROUPS_FACTORY})({ getState: () => state, ops, apply: () => apply(), persist, readText, rows: rowOf, embedded, notify: notifyParent, editable: (node) => editable(node), appendTab, removed: removedPlugin, hues: DIRECTORY_HUES });
  // The right side, drawn from state.side; a tab closed there joins the closed groups, so ⌘⇧T reopens whichever closed last.
  // A main tab moved there shows in the workbench's own pane page, as a split pane does (07-S2).
  const paneUrl = ({ id, plugin, item, title, view }) => {
    const url = new URL(location.href); url.hash = new URLSearchParams({ place: id }).toString(); url.search = "";
    url.pathname = location.pathname.startsWith("/projects/") ? "/projects/" + encodeURIComponent(getProjectId()) + "/" : "/";
    url.searchParams.set("workbenchPane", "side"); url.searchParams.set("panePlugin", plugin); url.searchParams.set("paneTitle", title || "");
    if (item) url.searchParams.set("paneItem", item);
    if (view !== undefined) url.searchParams.set("paneView", view);
    return url.href;
  };
  const sidePane = embedded ? null : (${SIDE_PANE_FACTORY})({ ops, getState: () => state, save: persist, remember: pluginGroups.keep, undoChip: pluginGroups.undoChip, menu: (tab, entries) => openSideTabMenu(tab, entries), removed: removedPlugin,
    gone: (tab) => tab?.kind === "pane" && typeof tab.item === "string" && goneRecords.has(goneKey(tab.plugin, tab.item)), readText,
    discussionObjects: host.discussionObjects,
    paneSrc: paneUrl, glyph: iconMarkup, toMain: (id) => moveToMain(id) });
  // A plugin taken out or added back in place: its tabs are drawn again, marked removed or working (removedPlugin).
  document.addEventListener("molis-work:plugins-changed", (event) => {
    if (event.detail?.next) {
      directory = readDirectory(event.detail.next);
      for (const key of Object.keys(DIRECTORY_HUES)) delete DIRECTORY_HUES[key];
      for (const entry of directory) if (entry.hue) DIRECTORY_HUES[entry.id] = entry.hue;
    }
    refreshPluginTitles();
    dropRemovedTemplates(event.detail?.gone);
    captureSurfaceTemplates();
    apply();
  });
  let cancelRecordJump = null;
  // Remember the record chosen on a plugin's own page (not inside one of its tabs).
  document.addEventListener("click", (event) => {
    if (embedded) return;
    const target = event.target?.nodeType === 1 ? event.target : null;
    const surface = target?.closest("[data-work-surface]");
    if (!surface) return;
    const plugin = ops.pluginOfSurface(surface.dataset.workSurface);
    const spec = searchRowOf(plugin);
    const row = spec ? safeClosest(target, spec[1]) : null;
    const itemId = row && surface.contains(row) ? row.dataset[spec[2]] : "";
    const pane = ops.focused(state);
    if (!itemId || !pane || state.exclusive || pane.activeTabId || pane.viewPlugin !== plugin || openRecords[plugin] === itemId) return;
    if (event.isTrusted) cancelRecordJump?.();
    openRecords[plugin] = itemId;
    saveRecords();
    notePlace();
  }, true);
  // A plugin closing its own detail (its back chevron) is back at the list: nothing to reopen.
  if (!embedded) new MutationObserver((records) => {
    for (const record of records) {
      const surface = record.target;
      if (surface?.nodeType !== 1 || !surface.matches("[data-work-surface]")) continue;
      const plugin = ops.pluginOfSurface(surface.dataset.workSurface);
      if (surface.getAttribute("data-expanded") === "true") {
        // A record opened without its row being clicked (a note just created): the row the plugin marks as chosen names it.
        const spec = searchRowOf(plugin);
        if (spec) setTimeout(() => {
          const pane = ops.focused(state);
          if (!pane || state.exclusive || pane.activeTabId || pane.viewPlugin !== plugin || historyLock) return;
          const itemId = (${OPENED_PLUGIN_RECORD_SCRIPT})(surface, spec[1], spec[2]);
          if (!itemId || openRecords[plugin] === itemId) return;
          openRecords[plugin] = itemId;
          saveRecords();
          notePlace();
        }, 0);
        continue;
      }
      if (surface.getAttribute("data-expanded") !== "false" || shellCollapse.has(plugin)) continue;
      if (forgetRecord(plugin)) notePlace();
    }
  }).observe(panesEl, { subtree: true, attributes: true, attributeFilter: ["data-expanded", "data-assistant-context"] });
  /* Whoever reads the page's situation (selection, context) learns when the place changes, in the same words history
     uses: "plugin:<id>", a tab id, or "cover:<kind>[|<page>]". */
  let announcedPlace = { paneId: "", place: "" };
  const tabMenu = document.createElement("div");
  tabMenu.className = "workspace-layout-menu workspace-tab-menu mw-menu mw-menu--context";
  // Contextmenu fires on mouse-down on macOS; auto popovers dismiss on its mouse-up.
  tabMenu.setAttribute("popover", "manual"); tabMenu.setAttribute("role", "menu");
  tabMenu.dataset.workspaceTabMenu = ""; document.body.append(tabMenu);
  document.addEventListener("pointerdown", event => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target)) tabMenu.hidePopover();
  });
  document.addEventListener("focusin", event => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target)) tabMenu.hidePopover();
  });
  let tabMenuAnchor = null;
  tabMenu.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); tabMenu.hidePopover();
      (tabMenuAnchor?.querySelector(".tab-item-trigger") || tabMenuAnchor)?.focus({preventScroll:true}); return;
    }
    // Arrows, Home and End move through its items by the shared roving focus (design-system browser/roving-focus.ts).
  });
  // The titlebar's layout button, drawn by the shell (immersive-shell.ts) after the right side's glyphs.
  document.addEventListener("click", (event) => { const button = !embedded && event.target?.closest?.("[data-layout-open]"); if (button) openLayoutMenu(button); });
  /* Which column the person is in, the focused main pane or the right side (§4.6 口径 1: one focus over both): the layout menu
     acts on it and the titlebar's arrows walk its way back. It follows where they press or move the focus, a frame included. */
  const columnOf = (node) => node?.closest?.("[data-side-panel], [data-side-tabs], [data-side-ear]") ? "side" : node?.closest?.("[data-tab-panes], [data-titlebar-tabs]") ? "main" : "";
  const focusPane = (paneId) => {
    if (!paneId || !paneById(paneId)) return;
    column = "main";
    if (state.focusedPaneId !== paneId) {
      state.focusedPaneId = paneId;
      apply();
      persist();
    }
  };
  const followColumn = (node) => {
    const next = columnOf(node);
    if (next && next !== column) {
      column = next;
      syncHistoryButtons();
      markFocus();
    }
    if (next === "main" && node && !node.closest?.("[data-tab-strip], [data-tab-pane-close], [data-tab-edge], [data-tab-close], [data-tab-add]")) {
      const paneId = node.closest?.("[data-tab-pane]")?.dataset.tabPane;
      if (paneId && paneId !== state.focusedPaneId && paneById(paneId)) {
        state.focusedPaneId = paneId;
        apply();
        persist();
      }
    }
  };
  if (!embedded) {
    document.addEventListener("pointerdown", (event) => followColumn(event.target), true);
    document.addEventListener("focusin", (event) => followColumn(event.target));
    window.addEventListener("blur", () => setTimeout(() => followColumn(document.activeElement)));
  }
  /* The right side's way back (07-S1, kept under "side" with the panes' history): the tabs it showed, in turn. A step back shows
     the one before; a collapse or 独看 ending redraws what depends on the side. */
  document.addEventListener("molis:side-shown", (event) => {
    if (embedded) return;
    if (state.solo) apply();
    if (!event.detail?.open) { if (column === "side") column = "main"; syncHistoryButtons(); markFocus(); return; }
    // On a phone only one column shows: the side opening (by an event, the Assistant or ⌘\\, the focus where it was) is the one shown,
    // so 主区 | 右侧 says 右侧.
    if (window.matchMedia("(max-width: 760px)").matches && column !== "side") { column = "side"; syncHistoryButtons(); markFocus(); }
    if (event.detail.tab) { rememberPlace("side", event.detail.tab, sideKept); persistHistory(); syncHistoryButtons(); }
  });
  // ⌘⇧↵ / Ctrl+Shift+Enter shows only the focused pane, and brings the rest back (口径 2); a pane page hands it up.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !event.shiftKey || event.altKey || !(MAC ? event.metaKey : event.ctrlKey) || editable(event.target)) return;
    event.preventDefault();
    if (embedded) { notifyParent("workbench-pane-solo"); return; }
    toggleSolo(); apply(); persist();
  });
  panesEl.addEventListener("click", (event) => {
    const pane = event.target.closest("[data-tab-pane]");
    if (!pane) return;
    const closePane = event.target.closest("[data-tab-pane-close]");
    if (closePane) {
      event.preventDefault();
      ops.closePane(state, pane.dataset.tabPane);
      apply();
      persist();
      return;
    }
    const edge = event.target.closest("[data-tab-edge]");
    if (edge) {
      if (narrow()) return;
      ops.splitPane(state, pane.dataset.tabPane, edge.dataset.tabEdge, "copy");
      apply();
      persist();
      return;
    }
    if (handleStripClick(pane.dataset.tabPane, event)) return;
    // Content clicks in the focused pane must not remount its document and lose focus.
    if (state.focusedPaneId !== pane.dataset.tabPane) activate(pane.dataset.tabPane, pane.querySelector("[data-tab-id][aria-current]")?.dataset.tabId);
  });
  if (titlebarStrip) {
    titlebarStrip.addEventListener("click", (event) => handleStripClick(titlebarStrip.dataset.chromePane, event));
    titlebarStrip.addEventListener("keydown", (event) => handleStripKey(titlebarStrip.dataset.chromePane, event));
  }
  document.querySelector(".workspace-history")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-workspace-history]");
    if (!button || button.disabled) return;
    if (button.dataset.workspaceHistory === "back") goHistory(-1);
    if (button.dataset.workspaceHistory === "forward") goHistory(1);
  });
  /* The way back from the keyboard and the mouse: ⌘[ / ⌘] (Alt+← / Alt+→ elsewhere) and the side buttons walk the
     same history as the titlebar arrows. A pane in a frame hands the step to the window. */
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  document.addEventListener("keydown", (event) => {
    const delta = historyStep(event);
    if (!delta || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    stepHistory(delta);
  });
  /* ⌘W / Ctrl+W closes the focused pane's current tab, as its × does; ⌘1…⌘8 / Ctrl+1…8 show the strip's Nth tab and ⌘9 / Ctrl+9
     its last, as in a browser (user 12-06, BLIND-23). Not under a cover, in the right side, in a terminal, or while a dialog such
     as the ⌘K palette (which picks its Nth result with these) is open. A key left unused goes on to the browser or the app. */
  document.addEventListener("keydown", (event) => {
    if (embedded || event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey) return;
    if (!(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    const close = event.key.toLowerCase() === "w", n = /^Digit[1-9]$/.test(event.code) ? Number(event.code.slice(5)) : 0;
    if (!close && !n) return;
    if (state.exclusive || column === "side" || document.querySelector("dialog[open]") || event.target?.closest?.(".xterm")) return;
    const strip = titlebarStrip && !titlebarStrip.hidden ? titlebarStrip : panesEl.querySelector('[data-tab-pane="' + state.focusedPaneId + '"] [data-tab-strip]');
    const paneId = strip && strip === titlebarStrip ? titlebarStrip.dataset.chromePane : state.focusedPaneId;
    const tabs = strip ? [...strip.querySelectorAll("[data-tab-id]")].filter((node) => node.getClientRects().length) : [];
    const tab = close ? tabs.find((node) => node.hasAttribute("aria-current")) : tabs[n === 9 ? tabs.length - 1 : n - 1];
    if (!paneId || !tab) return;
    event.preventDefault();
    if (close) closeTabBack(paneId, tab.dataset.tabId); else activate(paneId, tab.dataset.tabId);
    focusActiveTab();
  });
  window.addEventListener("mousedown", (event) => { if (sideButton(event)) event.preventDefault(); });
  window.addEventListener("mouseup", (event) => {
    if (!sideButton(event)) return;
    event.preventDefault();
    stepHistory(event.button === 3 ? -1 : 1);
  });
  /* Esc steps out of a cover, unless something smaller is open in it (a field being typed in, a menu, a dialog, a
     page's own editor marked data-cover-layer) or a save is under way: those take the Esc first. */
  let escapeHadLayer = false;
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") escapeHadLayer = openLayer(); }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || embedded || !state.exclusive || escapeHadLayer || event.defaultPrevented || editable(event.target)) return;
    event.preventDefault();
    closeCover();
  });
  /* The entry that opened a cover closes it when chosen again, and the menu it sits in closes with it. */
  window.addEventListener("click", (event) => {
    if (embedded || !state.exclusive || event.target?.nodeType !== 1) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    const kind = coverKindOf(event.target);
    if (!kind || kind !== activeCoverOpener()) return;
    event.preventDefault();
    event.stopPropagation();
    event.target.closest("details[open]")?.removeAttribute("open");
    closeCover();
  }, true);
  panesEl.addEventListener("keydown", (event) => { if (!event.target.closest("[data-tab-sash]")) handleStripKey(event.target.closest("[data-tab-pane]")?.dataset.tabPane, event); });
  (${TAB_SASH_FACTORY})({ panes: panesEl, root, find: (id) => findSplit(state.layout.tree, id), sync: layoutSplits, persist, range: splitRatioRange, snap: snapSplitRatio, defaultRatio: TAB_SPLIT_RATIO });
  let dragTab = null;
  const dragDepths = new Map();
  window.addEventListener("pointermove", () => { if (dragTab && !dragTab.node.isConnected) finishDrag(); }, true);
  let reorderKey = "";
  const dragSlot = (${TAB_DRAG_SLOT_FACTORY})({ ms: TAB_REORDER_MS, ease: TAB_REORDER_EASE });
  const paintResultPreview = (target, copy) => {
    if (!target?.paneId || !dragTab) { delete panesEl.dataset.splitDropPreview; return; }
    let box = null;
    try {
      box = focusedPaneBoxAfterDrop(state, ops, target, copy, dragTab.paneId, dragTab.tabId);
    } catch { /* Fall back to current pane box when split preview fails. */ }
    if (!box) box = layoutPaneBoxes(state.layout.tree).find((item) => item.paneId === target.paneId);
    if (!box) { delete panesEl.dataset.splitDropPreview; return; }
    const stage = panesEl.getBoundingClientRect();
    panesEl.style.setProperty("--split-preview-left", (stage.left + stage.width * box.x / 100 + 4) + "px");
    panesEl.style.setProperty("--split-preview-top", (stage.top + stage.height * box.y / 100 + 4) + "px");
    panesEl.style.setProperty("--split-preview-width", Math.max(0, stage.width * box.w / 100 - 8) + "px");
    panesEl.style.setProperty("--split-preview-height", Math.max(0, stage.height * box.h / 100 - 8) + "px");
    // Recreate ::after so inherited custom properties recompute; changing only the vars leaves the old used size.
    delete panesEl.dataset.splitDropPreview;
    void panesEl.offsetWidth;
    panesEl.dataset.splitDropPreview = "1";
  };
  [panesEl, titlebarStrip].filter(Boolean).forEach((surface) => {
    surface.addEventListener("dragenter", () => { if (dragTab) dragDepths.set(surface, (dragDepths.get(surface) || 0) + 1); });
    surface.addEventListener("contextmenu", (event) => {
      const paneId = event.target.closest("[data-tab-pane]")?.dataset.tabPane || surface.dataset.chromePane;
      const groupLabel = event.target.closest("[data-tab-group-toggle]");
      if (groupLabel) {
        event.preventDefault(); openGroupMenu(paneId, groupLabel.dataset.tabGroupToggle, groupLabel); return;
      }
      const tab = event.target.closest("[data-tab-id]"); if (!tab) return;
      event.preventDefault(); openTabMenu(paneId, tab, tab.dataset.tabId);
    });
    surface.addEventListener("dragstart", (event) => {
      const tab = event.target.closest("[data-tab-id]"); if (!tab) return;
      // A plugin's tab carries its whole group.
      const group = tab.dataset.tabKind === "plugin" ? tab.closest("[data-plugin-group]") : null, source = group || tab;
      const paneId = tab.closest("[data-tab-pane]")?.dataset.tabPane || surface.dataset.chromePane || state.focusedPaneId;
      const members = group ? [...group.querySelectorAll(".tab-item[data-tab-id]")].map((node) => node.dataset.tabId) : null;
      const pane = paneById(paneId), last = pane ? pane.tabs.findIndex((item) => item.id === (members?.at(-1) || tab.dataset.tabId)) : -1;
      const box = source.getBoundingClientRect();
      // The first preview is the place the drag started from, so nothing moves until the pointer does.
      dragTab = { node: source, paneId, tabId: tab.dataset.tabId, width: Math.round(box.width) || 172, members, hoverBeforeId: pane?.tabs[last + 1]?.id, homeBeforeId: pane?.tabs[last + 1]?.id };
      if (event.dataTransfer.effectAllowed !== "copy") event.dataTransfer.effectAllowed = "copyMove"; event.dataTransfer.setData("text/plain", tabLabel(tab));
      const ghost = document.createElement("nav");
      ghost.className = "tab-strip"; ghost.setAttribute("aria-hidden", "true");
      ghost.style.cssText = "position:absolute;top:-1000px;left:0;width:auto;height:auto;margin:0;padding:0;border:0;background:transparent;";
      const copyNode = source.cloneNode(true);
      copyNode.style.width = dragTab.width + "px"; copyNode.style.margin = "0";
      ghost.append(copyNode);
      document.body.append(ghost);
      try { event.dataTransfer.setDragImage(ghost, Math.max(0, Math.min(event.clientX - box.left, dragTab.width)), Math.max(0, Math.min(event.clientY - box.top, box.height))); } catch { /* Custom drag image is optional on browsers that disallow detached nodes. */ }
      requestAnimationFrame(() => ghost.remove());
      root.classList.add("is-tab-dragging"); dragDepths.clear();
      document.body.classList.add("is-tab-dragging");
      document.body.style.setProperty("--tab-reorder-width", dragTab.width + "px");
    });
    surface.addEventListener("dragend", finishDrag); surface.addEventListener("dragleave", () => { const depth = Math.max(0, (dragDepths.get(surface) || 0) - 1); dragDepths.set(surface, depth); if (dragTab && depth === 0) { root.querySelectorAll("[data-drop-preview]").forEach((node) => node.removeAttribute("data-drop-preview")); paintDropPreview({ paneId: dragTab.paneId, beforeId: dragTab.homeBeforeId }, false); } }); // off every tab surface a drop does nothing, so the preview is the tab back where it was
    surface.addEventListener("dragover", (event) => {
      if (!dragTab) {
        if (!embedded && !event.defaultPrevented && event.dataTransfer?.types && [...event.dataTransfer.types].includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
        return;
      }
      event.preventDefault();
      const copy = isCopyDrop(event);
      if (event.dataTransfer) event.dataTransfer.dropEffect = copy ? "copy" : "move";
      const target = dropTarget(event, surface);
      root.querySelectorAll("[data-drop-preview]").forEach((node) => node.removeAttribute("data-drop-preview"));
      if (target.section) target.section.dataset.dropPreview = target.edge || "center";
      paintDropPreview(target, copy);
    });
    surface.addEventListener("drop", (event) => {
      if (!dragTab) {
        if (!embedded && !event.defaultPrevented && event.dataTransfer?.files?.length) {
          event.preventDefault();
          void handleDroppedFiles([...event.dataTransfer.files]);
        }
        return;
      }
      event.preventDefault();
      const target = dropTarget(event, surface);
      const copy = isCopyDrop(event);
      if (target.paneId) {
        if (target.edge) ops.splitPane(state, target.paneId, target.edge, copy ? "copy" : "move", dragTab.paneId, dragTab.tabId);
        else {
          ops.moveTab(state, dragTab.paneId, dragTab.tabId, target.paneId, target.beforeId, copy);
          if (target.groupId && !dragTab.members) ops.addTabToGroup(state, target.paneId, ops.activeTab(state)?.id, target.groupId);
        }
      }
      finishDrag(); apply(); persist();
    });
  });
  window.addEventListener("message", (event) => {
    if (embedded) {
      if (!panes.fromParent(event)) return;
      // The parent's ask for one record of a plugin here (its jump to a record), after this page's own start; its shape is
      // checked with its source (S-30), and one that fails is dropped below.
      const ask = panes.recordAsk(event);
      if (ask) { document.querySelector('[data-work-surface="' + CSS.escape(ask.plugin) + '"]')?.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: ask.itemId, quiet: ask.quiet } })); return; }
      if (event.data.type !== "workbench-view") return;
      if (ops.writeView(state, state.panes[0]?.id, event.data.view)) apply();
      if (event.data.intent === "open" || event.data.intent === "select") { const tab = ops.activeTab(state); if (tab) projectOwnSurface(ops.focused(state), tab.plugin, { id: event.data.view, surface: event.data.surface, panel: event.data.panel, intent: event.data.intent }, tab); }
      return;
    }
    const frame = panes.from(event);
    // A pane page says the record it showed is gone (07-AUDIT): mark the tab it was opened for. The shape and the source are
    // checked in one place ('paneMessages.recordGone', S-30), like every other pane message here.
    const gone = panes.recordGone(event);
    if (gone) { noteGone(gone.plugin, gone.itemId); return; }
    if (frame && event.data.type === "workbench-open-settings") {
      // A return trip's source is the pane this frame is (specs/draft-and-return §2.3, returnRelay in return-trips.ts), never the one it names.
      const paneId = frame.dataset.paneOwner || "";
      const sideTab = paneId === "side" ? state.side.tabs.find((candidate) => candidate.kind === "pane" && frame.closest("[data-side-body]")?.dataset.sideBody === candidate.itemId) : null;
      const surface = sideTab?.plugin || "";
      document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: molisWorkSettingsReturn.relay(event.data, paneId, surface) }));
      return;
    }
    if (!["workbench-pane-focus", "workbench-pane-open", "workbench-pane-open-beside", "workbench-pane-view", "workbench-pane-history", "workbench-pane-solo", "workbench-pane-reopen"].includes(event.data?.type)) return;
    // A main tab moved to the right side (07-S2): its page keeps the tab's view, and what it opens opens in the main area.
    if (frame?.dataset.paneOwner === "side") {
      const tab = state.side.tabs.find((candidate) => candidate.kind === "pane" && frame.closest("[data-side-body]")?.dataset.sideBody === candidate.itemId);
      if (event.data.type === "workbench-pane-focus") { column = "side"; syncHistoryButtons(); markFocus(); }
      else if (event.data.type === "workbench-pane-view" && tab) {
        if (event.data.view === undefined) delete tab.view; else tab.view = event.data.view;
        persist();
      } else if (event.data.type === "workbench-pane-open" && event.data.background && event.data.itemId) {
        pluginGroups.openBehind(event.data.plugin, event.data.itemId, event.data.title);
      } else if (event.data.type === "workbench-pane-open" && event.data.recordId) {
        openPluginRecord(event.data.plugin, event.data.recordId);
      } else if (event.data.type === "workbench-pane-open" && event.data.itemId) {
        openItem(event.data.plugin, event.data.itemId, event.data.title, event.data.view, { from: event.data.from });
      } else if (event.data.type === "workbench-pane-open") {
        openPlugin(event.data.plugin, event.data.view, event.data.panel);
      } else if (event.data.type === "workbench-pane-open-beside" && typeof event.data.plugin === "string") {
        openBeside(event.data.plugin, event.data.itemId || undefined, event.data.title || undefined);
      } else if (event.data.type === "workbench-pane-history" && (event.data.delta === -1 || event.data.delta === 1)) {
        column = "side";
        goHistory(event.data.delta);
      } else if (event.data.type === "workbench-pane-reopen") {
        pluginGroups.reopen();
      } else if (event.data.type === "workbench-pane-solo") {
        // ⌘⇧↵ in the side's pane page: the side is the focused column, so it goes alone (or comes back).
        column = "side"; toggleSolo(); apply(); persist();
      }
      return;
    }
  });
  document.addEventListener("click", (event) => {
    const sourceItem = event.target.closest("[data-workbench-item-plugin][data-workbench-item-id]");
    if (sourceItem) {
      event.preventDefault();
      const plugin = sourceItem.dataset.workbenchItemPlugin, itemId = sourceItem.dataset.workbenchItemId;
      if (!placeOf(plugin) || !itemId) return;
      const title = sourceItem.dataset.workbenchItemTitle;
      if (embedded) notifyParent("workbench-pane-open", { plugin, itemId, title });
      else openItem(plugin, itemId, title);
      return;
    }
  });
  // Choosing another record inside an item tab (a directory or relation link) takes the tab with it, so its
  // label and restore target match what it shows; a record that already has its own tab is opened there instead.
  document.addEventListener("molis-work:record-selected", (event) => {
    const plugin = event.detail?.plugin, itemId = event.detail?.itemId;
    if (embedded || applying || !plugin || !itemId) return;
    const pane = event.detail?.paneId ? paneById(event.detail.paneId) : ops.focused(state);
    const tab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
    if (!pane || tab?.plugin !== plugin || tab.kind !== "item" || tab.itemId === itemId) return;
    if (event.detail?.paneTab && event.detail.paneTab !== tab.id) return;
    const existing = pane.tabs.find((item) => item.plugin === plugin && item.kind === "item" && item.itemId === itemId);
    if (existing) { if (tab.view === "work") existing.view = "work"; activate(pane.id, existing.id); return; }
    tab.itemId = itemId;
    if (event.detail.title) tab.title = event.detail.title;
    apply(); persist();
  });
  // Per-item PFG-22 workspace state layer (specs/work-mainline §4.3, MLN-05, MLN-06): switching work items saves
  // the current item's panes/tabs/side/scroll and restores the target item's (or opens its First Page + 「这件事的东西」).
  const openSource = (source, itemId, generation) => {
    openingSource = true; sourceReadPending = true;
    persist();
    void molisWorkRequest(host.route("/api/mainline/open"), { body: { subject: source } }).then(found => {
      if (currentWorkItemId !== itemId || generation !== itemSwitch || !found?.target) return;
      openingSource = false;
      const to = found.target;
      if (to.kind === "surface" || !to.id) openPlugin(to.surface);
      else openItem(to.surface, to.id, to.title);
      persist();
    }).catch(() => {}).finally(() => { if (generation === itemSwitch) sourceReadPending = false; });
  };
  let itemSwitch = 0;
  if (!embedded) document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = event.detail || {};
    const nextId = typeof detail.item_id === "string" && detail.item_id ? detail.item_id : null;
    if (nextId === currentWorkItemId) {
      if (openingSource && detail.source && !sourceReadPending) openSource(detail.source, nextId, itemSwitch);
      if (nextId && detail.item_name) {
        let renamed = false;
        for (const pane of state.panes) {
          for (const tab of pane.tabs) {
            if (tab.kind === "system" && tab.owner === "work-item" && tab.itemId === nextId && tab.title !== detail.item_name) {
              tab.title = detail.item_name; renamed = true;
            }
          }
        }
        if (renamed) { apply(); persist(); }
      }
      return;
    }
    for (const node of collectMounted()) if (!node.hidden) rememberScroll(node);
    persist();
    const switchNumber = ++itemSwitch;
    sourceReadPending = false;
    currentWorkItemId = nextId;
    try {
      if (nextId) localStorage.setItem(activeItemStorageKey, nextId);
      else localStorage.removeItem(activeItemStorageKey);
    } catch { /* ignore */ }
    const savedEntry = nextId ? readItemLayouts()[nextId] : null;
    openingSource = Boolean(savedEntry?.openingSource);
    const savedState = nextId ? savedEntry?.state : (() => { try { return JSON.parse(localStorage.getItem(storageKey) || "null"); } catch { return null; } })();
    tabHistory.clear();
    if (savedEntry?.history && typeof savedEntry.history === "object") {
      for (const [pid, h] of Object.entries(savedEntry.history)) {
        if (Array.isArray(h?.stack)) tabHistory.set(pid, { stack: h.stack.slice(-HISTORY_LIMIT), index: Math.max(-1, Math.min(Number(h.index) || 0, h.stack.length - 1)) });
      }
    }
    openRecords = savedEntry?.openRecords && typeof savedEntry.openRecords === "object" ? { ...savedEntry.openRecords } : {};
    if (isCurrent(savedState)) {
      state = ops.normalizeLayout(savedState);
      apply();
      sidePane?.restore(true);
      persist();
      if (openingSource && detail.source) openSource(detail.source, nextId, switchNumber);
      return;
    }
    state = ops.create();
    sidePane?.restore(true);
    apply();
    if (nextId) {
      const contentsBtn = document.querySelector('[data-side-tab="item-contents"]');
      if (contentsBtn) contentsBtn.hidden = false;
      sidePane?.open("item-contents");
      if (detail.source) {
        openSource(detail.source, nextId, switchNumber);
      } else {
        document.dispatchEvent(new CustomEvent("molis-work:system-view-open", {
          detail: { owner: "work-item", id: nextId, title: detail.item_name || nextId },
          cancelable: true,
        }));
      }
    } else {
      sidePane?.restore();
    }
    persist();
  });
  const normalizeFileExtension = ${normalizeFileExtension.toString()};
  const matchesMimePattern = ${matchesMimePattern.toString()};
  const matchFileHandlersRaw = ${matchFileHandlers.toString()};
  const dispatchFileHandler = ${dispatchFileHandler.toString()};
  const matchFileHandlers = (file, mode = "any") => matchFileHandlersRaw(directory, file || {}, mode)
    .map((entry) => ({ ...entry, plugin_name: entry.plugin_name || ops.pluginTitle(entry.surface_id) }));
  const encodeBase64Bytes = (bytes) => {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  };
  const openFileWithHandler = async (file, options = {}) => {
    const mode = options.mode || "any";
    const candidates = matchFileHandlers(file, mode);
    const chosen = options.surfaceId ? candidates.find(item => item.surface_id === options.surfaceId) : candidates[0];
    if (!chosen) return null;
    const ports = {
      openView: (surfaceId, viewId, openedFile) => {
        openPlugin(surfaceId, viewId, undefined, openedFile);
      },
      invokeAction: async (_pluginUuid, capabilityId, input) => {
        let surfaceEl = document.querySelector('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
        if (!surfaceEl?.dataset.pluginPage) {
          openPlugin(chosen.surface_id);
          surfaceEl = document.querySelector('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
          if (surfaceEl) await host.prepareSurface?.(surfaceEl, "open");
          surfaceEl = document.querySelector('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
        }
        const pageId = surfaceEl?.dataset.pluginPage;
        if (!pageId) return undefined;
        return molisWorkRequest(host.route("/api/host/plugin-page-actions"), {
          body: { reference: { capability_id: capabilityId }, input },
          headers: { "x-molis-plugin-page": pageId },
        });
      },
    };
    return dispatchFileHandler(chosen, file || {}, ports, mode === "any" ? undefined : mode);
  };
  const handleDroppedFiles = async (files) => {
    for (const droppedFile of files) {
      const target = {
        ...(droppedFile?.name ? { name: droppedFile.name } : {}),
        ...(droppedFile?.type ? { mime_type: droppedFile.type } : {}),
        ...(typeof droppedFile?.size === "number" ? { size_bytes: droppedFile.size } : {}),
      };
      const matches = matchFileHandlers(target, "any");
      if (!matches.length) continue;
      const first = matches[0];
      if (!first.handler.preview_view && typeof droppedFile?.arrayBuffer === "function") {
        try {
          const buffer = await droppedFile.arrayBuffer();
          target.content_base64 = encodeBase64Bytes(new Uint8Array(buffer));
        } catch { /* Proceed with file metadata if bytes cannot be read inline. */ }
      }
      document.dispatchEvent(new CustomEvent("molis-work:open-file", { detail: { file: target, mode: "any", surfaceId: first.surface_id } }));
    }
  };
  if (!embedded) {
    globalThis.molisFileHandlers = { match: matchFileHandlers, open: openFileWithHandler };
    document.addEventListener("molis-work:open-file", (event) => {
      const detail = event.detail;
      if (!detail?.file) return;
      void openFileWithHandler(detail.file, { mode: detail.mode, surfaceId: detail.surfaceId })
        .then(outcome => detail.onResult?.(outcome), error => {
          showToast?.(error instanceof Error ? error.message : String(error), true);
          detail.onError?.(error);
        });
    });
  }
  return { apply, readView, writeView, openView, focusPane, syncHomeClones, homeNavigationFrom, positionNavigationFrom, openPlugin, openPluginRecord, openItem, openBeside, openBehind: pluginGroups.openBehind, setItemView, closeItem, setExclusive, restore, landAtProjectRoot,
    matchFileHandlers, openFileWithHandler,
    pluginTitle: ops.pluginTitle, startPage, leavePlugin, closeCover, openCover, registerCover, noteCover, coverPlace: restoredCoverPlace, goHistory,
    shownPlugin: () => state.exclusive ? null : ops.shownPlugin(ops.focused(state)),
    // The plugin whose own page the focused pane shows: none while a tab or a cover is what shows.
    pagePlugin: () => state.exclusive || ops.focused(state)?.activeTabId ? null : ops.shownPlugin(ops.focused(state)),
    exclusive: () => state.exclusive, isExclusive: () => Boolean(state.exclusive), isEmbedded: () => embedded, state: () => state };
}`;

import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { toastFailure } from "../failure-toast.js";
import type { FileHandlerMode, FileHandlerTarget, MatchedFileHandler } from "../../file-handlers.js";
import type { DragTab, DropTarget, Tab, TabOps, WorkspaceState } from "./tabs.js";
import type { ClientDirectoryEntry } from "../../plugin-directory.js";
import type { TabHost } from "./ports.js";
import { platformSearchRows } from "../../search-rows.js";
import { directorySurface, readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { dispatchFileHandler, matchFileHandlers as matchFileHandlersRaw } from "../../file-handlers.js";
import {
  createTabWorkspaceOps,
  isLoosePluginTab,
  settlePluginTabs,
  withLayout,
  withPluginGroups,
  withSidePane,
} from "../../tab-workspace-ops.js";
import { TAB_REORDER_MS } from "../../tab-reorder.js";
import { focusedPaneBoxAfterDrop, layoutPaneBoxes, snapSplitRatio, splitRatioRange, TAB_SPLIT_RATIO } from "../../tab-split-drop.js";
import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import { RELOAD_IN_PLACE_KEY } from "../../reload-in-place.js";
import { KIT_SETTINGS_SECTIONS } from "../../platform-settings-registry.js";
import { createSidePane } from "./side-panel.js";
import { createSystemTabs, createScrollMemory } from "./system-tabs.js";
import { createDragSlot } from "./tab-drag-slot.js";
import { createPluginGroups } from "./plugin-tab-groups.js";
import { openedPluginRecord } from "./plugin-open-record.js";
import { bindSash } from "./tab-sash.js";
import { createPanes } from "./tab-workspace-panes.js";
import { createClones } from "./pane-clones.js";
import { createStrip } from "./tab-workspace-strip.js";
import { createPlaces } from "./tab-workspace-places.js";
import { createOpenings } from "./tab-workspace-plugins.js";
import { createMenus, placeLayoutMenu } from "./tab-workspace-menus.js";
import { createDrag } from "./tab-workspace-drag.js";

export { placeLayoutMenu };

/** Cross-plugin tabs and split panes. */

export interface Workspace {
  readonly panes: ReturnType<typeof createPanes>;
  readonly clones: ReturnType<typeof createClones>;
  readonly strip: ReturnType<typeof createStrip>;
  readonly places: ReturnType<typeof createPlaces>;
  readonly plugins: ReturnType<typeof createOpenings>;
  readonly menus: ReturnType<typeof createMenus>;
  readonly drag: ReturnType<typeof createDrag>;
  readonly root: HTMLElement;
  readonly state: WorkspaceState;
  readonly windowStorageKey: string;
  readonly currentWorkItemId: string | null;
  readonly readItemLayouts: () => Record<
    string,
    {
      state: WorkspaceState;
      openingSource?: boolean;
      openRecords: Record<string, string>;
      history: Record<string, { stack: string[]; index: number }>;
    }
  >;
  readonly openingSource: boolean;
  readonly openRecords: Record<string, string>;
  readonly tabHistory: Map<string, { stack: string[]; index: number }>;
  readonly itemsStorageKey: string;
  readonly storageKey: string;
  unsaved: boolean;
  readonly showToast: TabHost["showToast"];
  readonly ops: TabOps;
  readonly panesEl: HTMLElement;
  readonly host: TabHost;
  readonly removedPlugin: (plugin: string) => boolean;
  readonly pool: HTMLElement;
  readonly systemTabs: ReturnType<typeof createSystemTabs>;
  readonly exclusiveEl: HTMLElement | null;
  applying: boolean;
  applyQueued: boolean;
  readonly titlebarStrip: HTMLElement | null;
  readonly setWorkSurface: TabHost["setWorkSurface"];
  column: string;
  readonly sidePane: ReturnType<typeof createSidePane>;
  readonly getSurface: () => string;
  readonly setDirectory: TabHost["setDirectory"];
  readonly personal: boolean;
  readonly goneRecord: (tab: Tab) => boolean;
  readonly showRemoved: (body: HTMLElement, plugin: string | null) => void;
  readonly showGone: (body: HTMLElement, tab: Tab | null, close: () => void) => void;
  readonly surfaceShows: Map<string, string>;
  readonly restoreScroll: ReturnType<typeof createScrollMemory>["restoreScroll"];
  historyLock: boolean;
  readonly rememberScroll: ReturnType<typeof createScrollMemory>["rememberScroll"];
  readonly persistHistory: () => void;
  readonly pluginRequestedOnLoad: boolean;
  readonly iconOf: (plugin: string) => string;
  readonly pluginGroups: ReturnType<typeof createPluginGroups>;
  readonly placeOf: (plugin: string) => ClientDirectoryEntry | undefined;
  readonly failedPlugin: (plugin: string) => boolean;
  readonly iconSvgOf: (plugin: string) => string | null;
  readonly GROUP_COLOR: Record<string, string>;
  readonly watchTitlebar: (strip: HTMLElement) => void;
  readonly tabShareObserver: ResizeObserver;
  readonly COVER_OPENERS: Record<string, string>;
  readonly activeCoverOpener: () => string | null;
  coverPlace: string;
  readonly HISTORY_LIMIT: number;
  readonly coverOpeners: Map<string, (place: string) => void>;
  readonly saveRecords: () => void;
  announcedPlace: { paneId: string; place: string; cover?: string | null };
  readonly MAC: boolean;
  readonly safeQueryAll: (scope: ParentNode, selector: string) => HTMLElement[];
  readonly recordRowOf: (plugin: string) => string[] | null;
  readonly lastSelection: WeakMap<HTMLElement, { paneTab?: string; itemId?: string | null; view?: string; at: number }>;
  readonly shellCollapse: Set<string>;
  readonly collapsePluginStage: (plugin: string) => void;
  cancelRecordJump: (() => void) | null;
  readonly openInSide: (plugin: string, item?: string, title?: string) => boolean;
  readonly setMobileView: TabHost["setMobileView"];
  readonly searchRowOf: (plugin: string) => string[] | null;
  readonly openItemInSide: (plugin: string, item: string, title?: string, origin?: string) => boolean;
  readonly tabMenu: HTMLElement;
  tabMenuAnchor: HTMLElement | null;
  readonly readText: typeof globalThis.t.text;
  readonly directory: ClientDirectoryEntry[];
  reorderKey: string;
  readonly dragSlot: ReturnType<typeof createDragSlot>;
  dragTab: DragTab | null;
  readonly paintResultPreview: (target: DropTarget | null, copy: boolean) => void;
  readonly dragDepths: Map<HTMLElement, number>;
}

export function sideOpeners(placeOf: Workspace["placeOf"], pane: () => Workspace["sidePane"]) {
  // A plugin whose only place is a side view (the directory's `side`) opens there: the right side is a pane of this workspace, so
  // it is the side's own open (recall or open, never a second copy), not an event sent before the workspace knows.
  const openInSide = (plugin: string, item?: string, title?: string) => {
    const key = placeOf(plugin)?.side;
    if (key) pane()?.open(key, item ? { item, title } : null);
    return Boolean(key);
  };
  // An open that names an item of a plugin with an item side view (`opens_items`) lands in that view first, unless it comes from
  // the plugin's own frames (its "open as a page" goes to the main area) (context-program §21.6).
  const openItemInSide = (plugin: string, item: string, title?: string, origin?: string) => {
    const key = item && origin !== plugin && placeOf(plugin)?.side_item;
    if (key) pane()?.open(key, { item, title });
    return Boolean(key);
  };
  return { openInSide, openItemInSide };
}

export function createTabWorkspace(host: TabHost) {
  const { showToast, translate: readText, getSurface, setWorkSurface, setDirectory, setMobileView, getProjectId } = host;
  const root = document.querySelector<HTMLElement>("[data-tab-workspace]");
  const panesEl = document.querySelector<HTMLElement>("[data-tab-panes]");
  const pool = document.querySelector<HTMLElement>("[data-surface-pool]");
  if (!root || !panesEl || !pool)
    return {
      pluginTitle: () => globalThis.t.text("workbench.immersive-shell.plugin"),
      homeNavigationFrom: () => () => false,
      apply() {},
      openPlugin() {},
      openPluginRecord() {},
      openItem() {},
      openBeside() {},
      setExclusive() {},
      restore() {},
      isExclusive() {
        return false;
      },
      leavePlugin() {
        return false;
      },
      closeCover() {
        return false;
      },
      openCover() {},
      registerCover() {},
      noteCover() {},
      coverPlace() {
        return "";
      },
      goHistory() {
        return false;
      },
      shownPlugins: () => [],
      homeName: () => "",
      front: () => ({ plugin: null, item: null }),
      shownPlugin() {
        return null;
      },
      exclusive() {
        return null;
      },
    };
  const PLATFORM_SEARCH_ROWS = platformSearchRows();
  // The Host's plugin directory on the page: each plugin's group colour (the hue its Manifest declares), what ＋ lists (口径 8),
  // declared search/record rows (113-B1) and where opening it lands in the side panel. A plugin added or taken out in place brings the next page, and its directory, with it.
  const readDirectory = readClientPluginDirectory;
  let directory = readDirectory(document);
  const resolveSurface = directorySurface;
  const placeOf = (plugin: string) => directory.find((entry) => entry.id === plugin);
  const recordRowOf = (plugin: string) => {
    const row = placeOf(plugin)?.record_row;
    return row ? [plugin, row.selector, row.id_dataset] : null;
  };
  const searchRowOf = (plugin: string) => {
    const row = placeOf(plugin)?.search_row;
    return row ? [plugin, row.selector, row.id_dataset] : PLATFORM_SEARCH_ROWS.find(([id]) => id === plugin) || null;
  };
  const safeQueryAll = (scope: ParentNode, selector: string) => {
    try {
      return [...scope.querySelectorAll<HTMLElement>(selector)];
    } catch {
      return [];
    }
  };
  const safeClosest = (element: HTMLElement, selector: string) => {
    try {
      return element?.closest<HTMLElement>(selector) || null;
    } catch {
      return null;
    }
  };
  const rowOf = (plugin: string) => recordRowOf(plugin) || searchRowOf(plugin);
  const iconOf = (plugin: string) => placeOf(plugin)?.icon ?? "package";
  const iconSvgOf = (plugin: string) => {
    const uri = placeOf(plugin)?.icon_svg_data_uri;
    return typeof uri === "string" && uri.startsWith("data:image/svg+xml;charset=utf-8,") ? uri : null;
  };
  const { openInSide, openItemInSide } = sideOpeners(placeOf, () => sidePane);
  const readTitles = readClientPluginTitles;
  const PLUGIN_TAB_TITLES: Record<string, string> = Object.create(null);
  const refreshPluginTitles = () => {
    for (const id of Object.keys(PLUGIN_TAB_TITLES)) delete PLUGIN_TAB_TITLES[id];
    PLUGIN_TAB_TITLES.home = globalThis.t.text(
      getProjectId() === "personal" ? "workbench.placement.personal-home" : "workbench.immersive-navigation.project-home",
    );
    PLUGIN_TAB_TITLES.market = globalThis.t.text("workbench.tab-workspace.plugin-market");
    document.querySelectorAll<HTMLElement>("[data-work-surface]").forEach((surface) => {
      const id = surface.dataset.workSurface;
      if (surface.dataset.workSurfaceLabel) PLUGIN_TAB_TITLES[id!] = surface.dataset.workSurfaceLabel;
    });
    Object.assign(PLUGIN_TAB_TITLES, readTitles(document));
  };
  refreshPluginTitles();
  const GROUP_COLOR = {
    grey: "var(--hue-gray)",
    blue: "var(--hue-blue)",
    red: "var(--hue-red)",
    yellow: "var(--hue-yellow)",
    green: "var(--hue-green)",
    pink: "var(--hue-pink)",
    purple: "var(--hue-purple)",
    cyan: "var(--hue-cyan)",
  };
  const ops: TabOps = withLayout(
    withSidePane(
      withPluginGroups(
        createTabWorkspaceOps(PLUGIN_TAB_TITLES, (surface) => resolveSurface(directory, surface)),
        settlePluginTabs,
        isLoosePluginTab,
      ),
    ),
  );

  // Each controller reads a typed subset of this tab workspace. Live getters follow
  // restored state and the controllers that depend on each other during mounting.
  const workspace: Workspace = {
    root,
    showToast,
    ops,
    panesEl,
    host,
    pool,
    setWorkSurface,
    getSurface,
    setDirectory,
    iconOf,
    placeOf,
    iconSvgOf,
    GROUP_COLOR,
    safeQueryAll,
    recordRowOf,
    openInSide,
    setMobileView,
    searchRowOf,
    openItemInSide,
    readText,
    get panes() {
      return panes;
    },
    get clones() {
      return clones;
    },
    get strip() {
      return strip;
    },
    get places() {
      return places;
    },
    get plugins() {
      return plugins;
    },
    get menus() {
      return menus;
    },
    get drag() {
      return drag;
    },
    get state() {
      return state;
    },
    get windowStorageKey() {
      return windowStorageKey;
    },
    get currentWorkItemId() {
      return currentWorkItemId;
    },
    get readItemLayouts() {
      return readItemLayouts;
    },
    get openingSource() {
      return openingSource;
    },
    get openRecords() {
      return openRecords;
    },
    get tabHistory() {
      return tabHistory;
    },
    get itemsStorageKey() {
      return itemsStorageKey;
    },
    get storageKey() {
      return storageKey;
    },
    get unsaved() {
      return unsaved;
    },
    set unsaved(value) {
      unsaved = value;
    },
    get removedPlugin() {
      return removedPlugin;
    },
    get systemTabs() {
      return systemTabs;
    },
    get exclusiveEl() {
      return exclusiveEl;
    },
    get applying() {
      return applying;
    },
    set applying(value) {
      applying = value;
    },
    get applyQueued() {
      return applyQueued;
    },
    set applyQueued(value) {
      applyQueued = value;
    },
    get titlebarStrip() {
      return titlebarStrip;
    },
    get column() {
      return column;
    },
    set column(value) {
      column = value;
    },
    get sidePane() {
      return sidePane;
    },
    get personal() {
      return personal;
    },
    get goneRecord() {
      return goneRecord;
    },
    get showRemoved() {
      return showRemoved;
    },
    get showGone() {
      return showGone;
    },
    get surfaceShows() {
      return surfaceShows;
    },
    get restoreScroll() {
      return restoreScroll;
    },
    get historyLock() {
      return historyLock;
    },
    set historyLock(value) {
      historyLock = value;
    },
    get rememberScroll() {
      return rememberScroll;
    },
    get persistHistory() {
      return persistHistory;
    },
    get pluginRequestedOnLoad() {
      return pluginRequestedOnLoad;
    },
    get pluginGroups() {
      return pluginGroups;
    },
    get failedPlugin() {
      return failedPlugin;
    },
    get watchTitlebar() {
      return watchTitlebar;
    },
    get tabShareObserver() {
      return tabShareObserver;
    },
    get COVER_OPENERS() {
      return COVER_OPENERS;
    },
    get activeCoverOpener() {
      return activeCoverOpener;
    },
    get coverPlace() {
      return coverPlace;
    },
    set coverPlace(value) {
      coverPlace = value;
    },
    get HISTORY_LIMIT() {
      return HISTORY_LIMIT;
    },
    get coverOpeners() {
      return coverOpeners;
    },
    get saveRecords() {
      return saveRecords;
    },
    get announcedPlace() {
      return announcedPlace;
    },
    set announcedPlace(value) {
      announcedPlace = value;
    },
    get MAC() {
      return MAC;
    },
    get lastSelection() {
      return lastSelection;
    },
    get shellCollapse() {
      return shellCollapse;
    },
    get collapsePluginStage() {
      return collapsePluginStage;
    },
    get cancelRecordJump() {
      return cancelRecordJump;
    },
    set cancelRecordJump(value) {
      cancelRecordJump = value;
    },
    get tabMenu() {
      return tabMenu;
    },
    get tabMenuAnchor() {
      return tabMenuAnchor;
    },
    set tabMenuAnchor(value) {
      tabMenuAnchor = value;
    },
    get directory() {
      return directory;
    },
    get reorderKey() {
      return reorderKey;
    },
    set reorderKey(value) {
      reorderKey = value;
    },
    get dragSlot() {
      return dragSlot;
    },
    get dragTab() {
      return dragTab;
    },
    set dragTab(value) {
      dragTab = value;
    },
    get paintResultPreview() {
      return paintResultPreview;
    },
    get dragDepths() {
      return dragDepths;
    },
  };
  const panes = createPanes(workspace);
  const clones = createClones(workspace);
  const strip = createStrip(workspace);
  const places = createPlaces(workspace);
  const plugins = createOpenings(workspace);
  const menus = createMenus(workspace);
  const drag = createDrag(workspace);
  // The product's one curve for things that move, as the page's tokens have it (DESIGN.md Motion; POLISH-33).
  const TAB_REORDER_EASE = getComputedStyle(document.documentElement).getPropertyValue("--ease-quint").trim() || "ease-out";
  const storageKey = "molis-work-tab-workspace:" + (getProjectId() || "board");
  const itemsStorageKey = storageKey + ":by-item";
  const activeItemStorageKey = storageKey + ":active-item";
  const windowStorageKey = storageKey + ":window";
  const readItemLayouts = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(itemsStorageKey) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const paneParams = new URLSearchParams(location.search),
    personal = getProjectId() === "personal";
  // A link that asked for a plugin page (onboarding sends the person to Todo) is honored over "entering starts at home".
  let pluginRequestedOnLoad = false;
  let openingSource = false,
    sourceReadPending = false;
  /** What this window last showed, read instead of the layout every window shares only after a language switch reloaded it. */
  const windowLayout = (() => {
    try {
      if (!sessionStorage.getItem(RELOAD_IN_PLACE_KEY)) return null;
      sessionStorage.removeItem(RELOAD_IN_PLACE_KEY);
      const saved = JSON.parse(sessionStorage.getItem(windowStorageKey) || "null");
      return saved && typeof saved === "object" ? saved : null;
    } catch {
      return null;
    }
  })();
  let currentWorkItemId = windowLayout
    ? typeof windowLayout.item === "string"
      ? windowLayout.item
      : null
    : (() => {
        try {
          return localStorage.getItem(activeItemStorageKey) || null;
        } catch {
          return null;
        }
      })();
  const offeredPlugin = (plugin: string) =>
    Boolean(
      document.querySelector<HTMLElement>(
        '[data-global-menu] [data-plugin-id][data-work-surface-open="' +
          CSS.escape(plugin) +
          '"], [data-plugin-strip] [data-plugin-id][data-work-surface-open="' +
          CSS.escape(plugin) +
          '"]',
      ),
    ); // a link opens only a plugin this project offers: its menu or strip lists the plugins it has on (RAC-400)
  // A plugin taken out of the project keeps its tabs where they were, greyed and marked, with nothing else moving; added back,
  // they work again (design README, shared part 7). A Host surface is never one: it has its own stage or settings page.
  const removedPlugin = (plugin: string) =>
    Boolean(plugin) &&
    plugin !== "home" &&
    plugin !== "market" &&
    !offeredPlugin(plugin) &&
    !document.querySelector<HTMLElement>(
      '[data-work-surface="' + CSS.escape(plugin) + '"], [data-settings-page="' + CSS.escape(plugin) + '"]',
    );
  /** What a pane shows for a tab of a plugin no longer in the project: what happened, and that adding it back brings it back. */
  const showRemoved = (body: HTMLElement, plugin: string | null) => {
    let stage = body?.querySelector<HTMLElement>(":scope > [data-tab-removed-stage]");
    if (!plugin || !body) {
      stage?.remove();
      return;
    }
    if (!stage) {
      stage = document.createElement("div");
      stage.className = "mw-empty tab-removed-stage";
      stage.setAttribute("role", "status");
      body.append(stage);
    }
    if (stage.dataset.tabRemovedStage === plugin) return;
    stage.dataset.tabRemovedStage = plugin;
    const title = document.createElement("h2"),
      note = document.createElement("p");
    title.textContent = globalThis.t.text("workbench.tab-workspace.plugin-was-removed-project", { plugin: ops.pluginTitle(plugin) });
    note.textContent = globalThis.t.text("workbench.tab-workspace.its-tabs-content-still-here-add-back-project");
    stage.replaceChildren(title, note);
  };
  // A plugin that did not start draws its placeholder stage marked unavailable (owner-unavailable.ts, project-plugin-stages);
  // its tabs carry the amber point and stay (design README, shared part 7).
  const failedPlugin = (plugin: string) =>
    Boolean(plugin) && Boolean(document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(plugin) + '"]' + UNAVAILABLE_STAGE));
  /* Records their plugin said are gone (molis-work:record-gone, sent by the page that tried to show one): their tabs are struck
     through and stay; shown, the pane says so and offers the way out. Kept for this page only: a reload asks the plugin again. */
  const goneRecords = new Set<string>();
  const goneKey = (plugin: string, itemId?: string) => plugin + "|" + itemId;
  const goneRecord = (tab: Tab) => {
    const id = tab.kind === "pane" ? tab.item : tab.kind === "item" ? tab.itemId : null;
    return Boolean(id && goneRecords.has(goneKey(tab.plugin, id)));
  };
  /** Marks the tab of one gone record, wherever this document owns it (a main tab, or a main tab moved to the right side). */
  const noteGone = (plugin: string, itemId?: string) => {
    if (typeof plugin !== "string" || typeof itemId !== "string" || goneRecords.has(goneKey(plugin, itemId))) return;
    goneRecords.add(goneKey(plugin, itemId));
    panes.apply();
    // A main tab moved to the right side is drawn there: its draw runs off the side's state too, not off this
    // workspace's apply(), so mark that tab there as well.
    sidePane?.restore();
  };
  document.addEventListener("molis-work:record-gone", (event) => {
    const { plugin, itemId } = (event as CustomEvent).detail || {};
    if (typeof plugin !== "string" || typeof itemId !== "string") return;
    noteGone(plugin, itemId);
  });
  /** What a pane shows for a tab whose record is gone: what happened, closing the tab, and the plugin's own list. */
  const showGone = (body: HTMLElement, tab: Tab | null, close: () => void) => {
    let stage = body?.querySelector<HTMLElement>(":scope > [data-tab-gone-stage]");
    if (!tab || !body) {
      stage?.remove();
      return;
    }
    if (!stage) {
      stage = document.createElement("div");
      stage.className = "mw-empty tab-removed-stage";
      stage.setAttribute("role", "status");
      body.append(stage);
    }
    if (stage.dataset.tabGoneStage === tab.id) return;
    stage.dataset.tabGoneStage = tab.id;
    const title = document.createElement("h2"),
      note = document.createElement("p"),
      actions = document.createElement("div");
    title.textContent = globalThis.t.text("workbench.tab-workspace.one-no-longer-here");
    note.textContent = globalThis.t.text("workbench.tab-workspace.may-have-been-deleted-moved-another-project-tab");
    const button = (label: string, variant: string, run: () => void) => {
      const node = document.createElement("button");
      node.type = "button";
      node.className = "mw-btn mw-btn--" + variant;
      node.textContent = label;
      node.addEventListener("click", run);
      return node;
    };
    actions.className = "mw-empty__actions";
    actions.append(
      button(globalThis.t.text("workbench.tab-workspace.close-tab"), "secondary", close),
      button(globalThis.t.text("workbench.tab-workspace.back-plugin-list", { plugin: ops.pluginTitle(tab.plugin) }), "ghost", () =>
        plugins.openPlugin(tab.plugin),
      ),
    );
    stage.replaceChildren(title, note, actions);
  };
  let state = ops.create(),
    column = "main";
  let unsaved = false; // a layout this device would not keep is said once, and again only after it saved since
  const restore = (requested: { plugin: string; itemId: string } | null = null, resetLayout = false) => {
    try {
      openingSource = Boolean(currentWorkItemId && readItemLayouts()[currentWorkItemId]?.openingSource);
      const stored =
        windowLayout?.state ??
        (currentWorkItemId
          ? (readItemLayouts()[currentWorkItemId]?.state ?? null)
          : JSON.parse(localStorage.getItem(storageKey) || "null"));
      // Only a layout of another shape starts fresh (口径 4). One naming a plugin this project no longer offers, or one Home no
      // longer has at all, is read as it is: that plugin's tabs stay, marked removed (removedPlugin), until added back or closed.
      if (!resetLayout && panes.isCurrent(stored)) {
        state = ops.normalizeLayout(stored);
      } else if (stored || resetLayout) {
        state = ops.create();
        tabHistory.clear();
        sessionStorage.removeItem(HISTORY_KEY);
      }
    } catch {
      /* Ignore unavailable or corrupt persisted tab layout. */
    }
    sidePane?.restore();
    if (state.exclusive) coverPlace = places.historyCoverPlace(state.exclusive);
    const dropParams = (...names: string[]) => {
      const url = new URL(location.href);
      names.forEach((name) => url.searchParams.delete(name));
      history.replaceState(history.state, "", url);
    };
    let requestedPlugin = paneParams.get("openPlugin"),
      requestedItem = paneParams.get("openItem");
    // A link made where this project's keys are not known (a row read across projects) names the plugin by its UUID.
    if (requestedPlugin) requestedPlugin = resolveSurface(directory, requestedPlugin);
    // The shell's own materials surface is not a plugin: ?openPlugin=materials&openItem=<workspace:path> opens the main-area
    // reader as the side panel's 「在主区打开」 does (BL-materials-object-link), with the same object id.
    if (requestedPlugin === "materials" && requestedItem) {
      ops.setExclusive(state, null);
      const opened = ops.openItem(state, "materials", requestedItem, paneParams.get("openTitle") || undefined);
      if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView")!);
      dropParams("openPlugin", "openItem", "openTitle", "openView");
      requestedPlugin = null;
    }
    // A side-panel plugin takes the link there (the directory's side place).
    if (
      requestedPlugin &&
      (openInSide(requestedPlugin, (requestedItem || paneParams.get("openRecord"))!, paneParams.get("openTitle")!) ||
        openItemInSide(requestedPlugin, requestedItem!, paneParams.get("openTitle")!))
    ) {
      dropParams("openPlugin", "openItem", "openTitle", "openRecord");
      requestedPlugin = null;
    }
    if (requestedPlugin && placeOf(requestedPlugin) && requestedItem && offeredPlugin(requestedPlugin)) {
      ops.setExclusive(state, null);
      const opened =
        !plugins.recall(requestedPlugin, requestedItem) &&
        ops.openItem(state, requestedPlugin, requestedItem, paneParams.get("openTitle") || undefined);
      if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView")!, opened.id);
      dropParams("openPlugin", "openItem", "openTitle", "openView");
    }
    // A record in a plugin whose objects open from its own list (Forms, Dataset, PPT…): jump to it once the list is up.
    const requestedRecord = paneParams.get("openRecord");
    // Only the plugin asked for: open its page, if this project offers it (its menu lists the plugins it has on).
    if (requestedPlugin && !requestedItem && !requestedRecord && placeOf(requestedPlugin)) {
      if (requestedPlugin === "home" || offeredPlugin(requestedPlugin)) {
        column = "main";
        ops.setExclusive(state, null);
        const opened = !plugins.recall(requestedPlugin) && ops.openPlugin(state, requestedPlugin);
        if (opened && paneParams.has("openView")) ops.writeView(state, ops.focused(state).id, paneParams.get("openView")!, opened.id);
        pluginRequestedOnLoad = true;
      }
      dropParams("openPlugin", "openView");
    }
    if (requestedPlugin && requestedRecord) {
      dropParams("openPlugin", "openRecord");
      requestAnimationFrame(() => plugins.openPluginRecord(requestedPlugin, requestedRecord));
    }
    // Resolve an item the address asks for before applying saved tabs; applying the old
    // active item first can enqueue a stale document read over the requested one.
    if (requested && offeredPlugin(requested.plugin)) {
      ops.setExclusive(state, null);
      ops.openItem(state, requested.plugin, requested.itemId, plugins.titleForItem(requested.plugin, requested.itemId));
      setDirectory(requested.plugin, false, false);
    }
    plugins.removeSettingsPages();
    panes.apply();
    panes.persist();
  };
  const systemTabs = createSystemTabs({
    getState: () => state,
    ops,
    apply: () => panes.apply(),
    persist: panes.persist,
    close: (pane, id) => places.closeTabBack(pane, id),
  });
  const collapsePluginStage = (plugin: string) => {
    const surface = plugins.topLevelSurface(plugin);
    if (!surface) return;
    surface.setAttribute("data-expanded", "false");
    const workspace = surface.querySelector<HTMLElement>(".plugin-stage-workspace, [data-artifact-stage-workspace]");
    if (workspace) workspace.hidden = true;
    surface.querySelectorAll<HTMLElement>(".is-selected").forEach((row) => {
      row.classList.remove("is-selected");
      if (row.hasAttribute("aria-selected")) row.setAttribute("aria-selected", "false");
    });
    // The open object left the screen without the plugin knowing: stop naming it to the Assistant and the placement bar.
    [surface, ...surface.querySelectorAll<HTMLElement>("[data-assistant-context]")].forEach((node) => {
      if (!node.hasAttribute("data-assistant-context")) return;
      try {
        const context = JSON.parse(node.getAttribute("data-assistant-context") || "{}");
        if (!context.object) return;
        delete context.object;
        delete context.unsaved;
        node.setAttribute("data-assistant-context", JSON.stringify(context));
      } catch {
        /* Ignore malformed assistant context metadata on surface. */
      }
    });
  };
  // A page load or a burst of state changes renders several times in a row, each naming the same object: the plugin
  // hears it once. Only an identical, immediately repeated request is dropped; "no item" to a page showing one never is.
  const lastSelection: Workspace["lastSelection"] = new WeakMap();
  // Collapses the shell makes itself (showing a page for the first time, returning from a tab, the plugin tab) are
  // not the person closing a record: the record watcher below lets them pass, and the callers keep history themselves.
  const shellCollapse = new Set<string>();
  /* The record opened on a plugin's own page (a note, a document, a form) is remembered per plugin on this device,
     so a reload reopens it. Going back to the list forgets it. Feed keeps its own reading state. */
  const RECORDS_KEY = "molis-work-plugin-records:" + (getProjectId() || "board");
  let openRecords: Record<string, string> = {};
  try {
    const saved = JSON.parse(localStorage.getItem(RECORDS_KEY) || "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved))
      openRecords = Object.fromEntries(Object.entries(saved as Record<string, string>).filter(([, id]) => typeof id === "string" && id));
  } catch {
    /* Ignore unavailable or corrupt open-record storage. */
  }
  const saveRecords = () => {
    try {
      localStorage.setItem(RECORDS_KEY, JSON.stringify(openRecords));
    } catch {
      /* Ignore storage quota or private-mode write failure. */
    }
  };
  /* What each plugin's surface last showed: its own page ("page") or one of its tabs ("tab:<id>"). Returning to the
     same thing keeps it as it was, down to where it was scrolled. */
  const surfaceShows: Workspace["surfaceShows"] = new Map();
  const { rememberScroll, restoreScroll } = createScrollMemory();
  /* The entries that open a cover, wherever the bar keeps them. Pressed again while their cover is up, they close it. */
  const COVER_OPENERS = {
    settings: '[data-directory-open="settings"]',
    capabilities: "[data-capabilities-open]",
    "project-settings": '[data-directory-open="project-settings"]',
    market: '[data-global-menu] [data-plugin-id="market"]',
  };
  const CAPABILITY_COVER_SECTIONS = new Set(KIT_SETTINGS_SECTIONS);
  const activeCoverOpener = () =>
    state.exclusive === "settings" && CAPABILITY_COVER_SECTIONS.has(String(coverPlace || "").split(" ")[0])
      ? "capabilities"
      : state.exclusive;
  const tabShareObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      strip.shareTabStrip((node.matches("[data-tab-scroll]") ? node : node.querySelector<HTMLElement>("[data-tab-scroll]"))!);
    }
  });
  // Watch the bar's own box before paint, never the strip whose width is shared out, which would feed back into this observer.
  const titlebarWatched = new WeakSet<HTMLElement>();
  const shareTitlebar = (bar: HTMLElement) => {
    const scroll = bar.querySelector<HTMLElement>(":scope > [data-titlebar-tabs] [data-tab-scroll]");
    if (scroll) strip.shareTabStrip(scroll);
  };
  const watchTitlebar = (strip: HTMLElement) => {
    const bar = strip.parentElement;
    if (!bar || titlebarWatched.has(bar)) return;
    titlebarWatched.add(bar);
    const sizes = new ResizeObserver(() => shareTitlebar(bar));
    sizes.observe(bar);
    new MutationObserver(() => shareTitlebar(bar)).observe(bar, { childList: true, subtree: true });
  };
  const titlebarStrip = document.querySelector<HTMLElement>("[data-titlebar-tabs]");
  if (titlebarStrip)
    new ResizeObserver(() => {
      requestAnimationFrame(() => {
        document.querySelectorAll<HTMLElement>(".tab-strip:not([hidden]) [data-tab-id][aria-current]").forEach((tab) => {
          if (tab.getClientRects().length) strip.scrollTabIntoStrip(tab);
        });
      });
    }).observe(titlebarStrip);
  const exclusiveEl = document.querySelector<HTMLElement>("[data-tab-exclusive]");
  let applying = false;
  let applyQueued = false;
  let historyLock = false;
  /* Where each pane has been: plugin pages ("plugin:<id>"), tabs (their id) and the covers opened over it
     ("cover:<kind>"). Kept for this browser session, so a reload keeps the way back. */
  const HISTORY_KEY = "molis-work-tab-history:" + (getProjectId() || "board");
  const HISTORY_LIMIT = 60;
  const tabHistory: Workspace["tabHistory"] = new Map();
  try {
    const saved = JSON.parse(sessionStorage.getItem(HISTORY_KEY) || "null") as Record<string, { stack: string[]; index: number }>;
    if (saved && typeof saved === "object")
      for (const [paneId, entry] of Object.entries(saved)) {
        const stack = Array.isArray(entry?.stack) ? entry.stack.filter((id) => typeof id === "string").slice(-HISTORY_LIMIT) : [];
        if (stack.length) tabHistory.set(paneId, { stack, index: Math.max(-1, Math.min(Number(entry.index) || 0, stack.length - 1)) });
      }
  } catch {
    /* Ignore unavailable or corrupt session tab history. */
  }
  const persistHistory = () => {
    // A closed pane's way back goes with it (VUX-36): the map holds only the panes that are open.
    for (const paneId of tabHistory.keys())
      if (!state.panes.some((pane) => pane.id === paneId)) tabHistory.delete(paneId);
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(Object.fromEntries(tabHistory)));
    } catch {
      /* Ignore sessionStorage write failure. */
    }
  };
  // Where inside a cover the person is (a settings category, the page it loaded), so Back walks those too.
  let coverPlace = "";
  /* Covers (settings, project settings, market, capabilities) are opened by their owners, who register how;
     history and the bar reopen them the same way. */
  const coverOpeners: Workspace["coverOpeners"] = new Map();
  // Search and record rows are read dynamically from the live plugin directory (113-B1).
  const pluginGroups = createPluginGroups({
    getState: () => state,
    ops,
    apply: () => panes.apply(),
    persist: panes.persist,
    rows: rowOf,
    editable: (node) => places.editable(node),
    appendTab: strip.appendTab,
    removed: removedPlugin,
  });
  // A plugin taken out or added back in place: its tabs are drawn again, marked removed or working (removedPlugin).
  document.addEventListener("molis-work:plugins-changed", (event) => {
    if ((event as CustomEvent).detail?.next) {
      directory = readDirectory((event as CustomEvent).detail.next);
    }
    refreshPluginTitles();
    clones.dropRemovedTemplates((event as CustomEvent).detail?.gone);
    clones.captureSurfaceTemplates();
    panes.apply();
  });
  // The right column, drawn from state.side; a block closed there joins the closed groups, so ⌘⇧T reopens whichever closed last.
  const sidePane = createSidePane({
    ops,
    getState: () => state,
    // A block opened while one pane is shown alone ends that (settleSolo, in apply); otherwise only the layout is kept.
    save: () => (state.solo ? panes.apply() : undefined, panes.persist()),
    remember: pluginGroups.keep,
    removed: removedPlugin,
    gone: goneRecord,
    place: () => {
      const tab = ops.activeTab(state);
      return {
        url: (location.pathname + location.search).slice(0, 500),
        title: [tab?.title || ops.pluginTitle(ops.shownPlugin(ops.focused(state))), document.body.dataset.projectTitle].filter(Boolean).join(" · ").slice(0, 200) || null,
      };
    },
    discussionObjects: host.discussionObjects,
    showObject: plugins.showSideObject,
    disposeObject: clones.disposeClone,
    toMain: (id) => plugins.moveToMain(id),
  });
  let cancelRecordJump: Workspace["cancelRecordJump"] = null;
  // Remember the record chosen on a plugin's own page (not inside one of its tabs).
  document.addEventListener(
    "click",
    (event) => {
      const target = (event.target as HTMLElement)?.nodeType === 1 ? event.target : null;
      const surface = (target as HTMLElement)?.closest<HTMLElement>("[data-work-surface]");
      if (!surface || !panesEl.contains(surface)) return;
      const plugin = ops.pluginOfSurface(surface.dataset.workSurface!);
      const spec = searchRowOf(plugin);
      const row = spec ? safeClosest(target as HTMLElement, spec[1]) : null;
      const itemId = row && surface.contains(row) ? row.dataset[spec![2]] : "";
      const pane = ops.focused(state);
      if (!itemId || !pane || state.exclusive || pane.activeTabId || pane.viewPlugin !== plugin || openRecords[plugin] === itemId) return;
      if (event.isTrusted) cancelRecordJump?.();
      openRecords[plugin] = itemId;
      saveRecords();
      places.notePlace();
    },
    true,
  );
  // A plugin closing its own detail (its back chevron) is back at the list: nothing to reopen.
  new MutationObserver((records) => {
    for (const record of records) {
      const surface = record.target;
      if (surface?.nodeType !== 1 || !(surface as HTMLElement).matches("[data-work-surface]")) continue;
      const plugin = ops.pluginOfSurface((surface as HTMLElement).dataset.workSurface!);
      if ((surface as HTMLElement).getAttribute("data-expanded") === "true") {
        // A record opened without its row being clicked (a note just created): the row the plugin marks as chosen names it.
        const spec = searchRowOf(plugin);
        if (spec)
          setTimeout(() => {
            const pane = ops.focused(state);
            if (!pane || state.exclusive || pane.activeTabId || pane.viewPlugin !== plugin || historyLock) return;
            const itemId = openedPluginRecord(surface as HTMLElement, spec[1], spec[2]);
            if (!itemId || openRecords[plugin] === itemId) return;
            openRecords[plugin] = itemId;
            saveRecords();
            places.notePlace();
          }, 0);
        continue;
      }
      if ((surface as HTMLElement).getAttribute("data-expanded") !== "false" || shellCollapse.has(plugin)) continue;
      if (plugins.forgetRecord(plugin)) places.notePlace();
    }
  }).observe(panesEl, { subtree: true, attributes: true, attributeFilter: ["data-expanded", "data-assistant-context"] });
  /* Whoever reads the page's situation (selection, context) learns when the place changes, in the same words history
     uses: "plugin:<id>", a tab id, or "cover:<kind>[|<page>]". */
  let announcedPlace = { paneId: "", place: "" };
  const tabMenu = document.createElement("div");
  tabMenu.className = "workspace-layout-menu workspace-tab-menu mw-menu mw-menu--context";
  // Contextmenu fires on mouse-down on macOS; auto popovers dismiss on its mouse-up.
  tabMenu.setAttribute("popover", "manual");
  tabMenu.setAttribute("role", "menu");
  tabMenu.dataset.workspaceTabMenu = "";
  document.body.append(tabMenu);
  document.addEventListener("pointerdown", (event) => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target as HTMLElement)) tabMenu.hidePopover();
  });
  document.addEventListener("focusin", (event) => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target as HTMLElement)) tabMenu.hidePopover();
  });
  let tabMenuAnchor: HTMLElement | null = null;
  tabMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      tabMenu.hidePopover();
      (tabMenuAnchor?.querySelector<HTMLElement>(".tab-item-trigger") || tabMenuAnchor)?.focus({ preventScroll: true });
      return;
    }
    // Arrows, Home and End move through its items by the shared roving focus (design-system browser/roving-focus.ts).
  });
  // The top strip's split button, drawn by the shell (immersive-shell.ts).
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-layout-open]");
    if (button) menus.openLayoutMenu(button);
  });
  /* Which column the person is in, the focused main pane or the right side (§4.6 口径 1: one focus over both): what is
     said and asked is about it. It follows where they press or move the focus, a frame included. */
  const columnOf = (node: HTMLElement) =>
    node?.closest?.<HTMLElement>("[data-side-panel]")
      ? "side"
      : node?.closest?.<HTMLElement>("[data-tab-panes], [data-titlebar-tabs]")
        ? "main"
        : "";
  const focusPane = (paneId: string) => {
    if (!paneId || !panes.paneById(paneId)) return;
    column = "main";
    if (state.focusedPaneId !== paneId) {
      state.focusedPaneId = paneId;
      panes.apply();
      panes.persist();
    }
  };
  const followColumn = (node: HTMLElement) => {
    const next = columnOf(node);
    if (next && next !== column) {
      column = next;
      places.syncHistoryButtons();
      strip.markFocus();
    }
    if (
      next === "main" &&
      node &&
      !node.closest?.<HTMLElement>("[data-tab-strip], [data-tab-edge], [data-tab-close], [data-tab-add]")
    ) {
      const paneId = node.closest?.<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
      if (paneId && paneId !== state.focusedPaneId && panes.paneById(paneId)) {
        state.focusedPaneId = paneId;
        panes.apply();
        panes.persist();
      }
    }
  };
  document.addEventListener("pointerdown", (event) => followColumn(event.target as HTMLElement), true);
  document.addEventListener("focusin", (event) => followColumn(event.target as HTMLElement));
  window.addEventListener("blur", () => setTimeout(() => followColumn(document.activeElement! as HTMLElement)));
  /* A block came or went on the right: 独看 may have ended, and a column with nothing left in sight gives the focus back. */
  document.addEventListener("molis:side-shown", () => {
    if (state.solo) panes.apply();
    if (column === "side" && !sidePane?.isOpen()) {
      column = "main";
      places.syncHistoryButtons();
      strip.markFocus();
    }
  });
  // ⌘⇧↵ / Ctrl+Shift+Enter shows only the focused pane, and brings the rest back (口径 2).
  document.addEventListener("keydown", (event) => {
    if (
      event.isComposing ||
      event.key !== "Enter" ||
      !event.shiftKey ||
      event.altKey ||
      !(MAC ? event.metaKey : event.ctrlKey) ||
      places.editable(event.target as HTMLElement)
    )
      return;
    event.preventDefault();
    menus.toggleSolo();
    panes.apply();
    panes.persist();
  });
  panesEl.addEventListener("click", (event) => {
    const pane = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]");
    if (!pane) return;
    const edge = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-edge]");
    if (edge) {
      if (panes.narrow()) return;
      ops.splitPane(state, pane.dataset.tabPane!, edge.dataset.tabEdge!, "copy");
      panes.apply();
      panes.persist();
      return;
    }
    if (strip.handleStripClick(pane.dataset.tabPane!, event)) return;
    // Content clicks in the focused pane must not remount its document and lose focus.
    if (state.focusedPaneId !== pane.dataset.tabPane)
      strip.activate(pane.dataset.tabPane!, pane.querySelector<HTMLElement>("[data-tab-id][aria-current]")?.dataset.tabId);
  });
  if (titlebarStrip) {
    titlebarStrip.addEventListener("click", (event) => strip.handleStripClick(titlebarStrip.dataset.chromePane!, event));
    titlebarStrip.addEventListener("keydown", (event) => strip.handleStripKey(titlebarStrip.dataset.chromePane!, event));
  }
  document.addEventListener("molis:assistant-directory", places.syncHistoryButtons);
  document.querySelector<HTMLButtonElement>(".workspace-history")?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-workspace-history]");
    if (!button || button.disabled) return;
    if (button.dataset.workspaceHistory === "back") places.goHistory(-1);
    if (button.dataset.workspaceHistory === "forward") places.goHistory(1);
  });
  /* The way back from the keyboard and the mouse: ⌘[ / ⌘] (Alt+← / Alt+→ elsewhere) and the side buttons walk the
     same history as the titlebar arrows. */
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  document.addEventListener("keydown", (event) => {
    const delta = places.historyStep(event);
    if (!delta || document.querySelector<HTMLElement>("dialog[open]")) return;
    event.preventDefault();
    places.goHistory(delta);
  });
  /* ⌘W / Ctrl+W closes the focused pane's current tab, as its × does; ⌘1…⌘8 / Ctrl+1…8 show the strip's Nth tab and ⌘9 / Ctrl+9
     its last, as in a browser (user 12-06, BLIND-23). Not under a cover, in the right side, in a terminal, or while a dialog such
     as the ⌘K palette (which picks its Nth result with these) is open. A key left unused goes on to the browser or the app. */
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey) return;
    if (!(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    const close = event.key.toLowerCase() === "w",
      n = /^Digit[1-9]$/.test(event.code) ? Number(event.code.slice(5)) : 0;
    if (!close && !n) return;
    if (close && document.body.hasAttribute("data-assistant-max")) {
      event.preventDefault();
      if (!document.querySelector("dialog[open]")) document.querySelector<HTMLButtonElement>("[data-assistant-retract]")?.click();
      return;
    }
    if (
      state.exclusive ||
      column === "side" ||
      document.querySelector<HTMLElement>("dialog[open]") ||
      (event.target as HTMLElement)?.closest?.<HTMLElement>(".xterm")
    )
      return;
    const activeStrip =
      titlebarStrip && !titlebarStrip.hidden
        ? titlebarStrip
        : panesEl.querySelector<HTMLElement>('[data-tab-pane="' + state.focusedPaneId + '"] [data-tab-strip]');
    const paneId = activeStrip && activeStrip === titlebarStrip ? titlebarStrip.dataset.chromePane : state.focusedPaneId;
    const tabs = activeStrip
      ? [...activeStrip.querySelectorAll<HTMLElement>("[data-tab-id]")].filter((node) => node.getClientRects().length)
      : [];
    const tab = close ? tabs.find((node) => node.hasAttribute("aria-current")) : tabs[n === 9 ? tabs.length - 1 : n - 1];
    if (!paneId || !tab) return;
    event.preventDefault();
    if (close) places.closeTabBack(paneId, tab.dataset.tabId);
    else strip.activate(paneId, tab.dataset.tabId);
    strip.focusActiveTab();
  });
  window.addEventListener("mousedown", (event) => {
    if (places.sideButton(event)) event.preventDefault();
  });
  window.addEventListener("mouseup", (event) => {
    if (!places.sideButton(event)) return;
    event.preventDefault();
    places.goHistory(event.button === 3 ? -1 : 1);
  });
  /* Esc steps out of a cover, unless something smaller is open in it (a field being typed in, a menu, a dialog, a
     page's own editor marked data-cover-layer) or a save is under way: those take the Esc first. */
  let escapeHadLayer = false;
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") escapeHadLayer = places.openLayer();
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "Escape" ||
      !state.exclusive ||
      escapeHadLayer ||
      event.defaultPrevented ||
      places.editable(event.target as HTMLElement)
    )
      return;
    event.preventDefault();
    places.closeCover();
    strip.focusActiveTab();
  });
  /* The entry that opened a cover closes it when chosen again, and the menu it sits in closes with it. */
  window.addEventListener(
    "click",
    (event) => {
      if (!state.exclusive || (event.target as HTMLElement)?.nodeType !== 1) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const kind = places.coverKindOf(event.target as HTMLElement);
      if (!kind || kind !== activeCoverOpener()) return;
      event.preventDefault();
      event.stopPropagation();
      (event.target as HTMLElement).closest<HTMLDetailsElement>("details[open]")?.removeAttribute("open");
      places.closeCover();
    },
    true,
  );
  panesEl.addEventListener("keydown", (event) => {
    if (!(event.target as HTMLElement).closest<HTMLElement>("[data-tab-sash]"))
      strip.handleStripKey((event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!, event);
  });
  bindSash({
    panes: panesEl,
    root,
    find: (id) => panes.findSplit(state.layout.tree!, id),
    sync: panes.layoutSplits,
    persist: panes.persist,
    range: splitRatioRange,
    snap: snapSplitRatio,
    defaultRatio: TAB_SPLIT_RATIO,
  });
  let dragTab: DragTab | null = null;
  const dragDepths: Workspace["dragDepths"] = new Map();
  window.addEventListener(
    "pointermove",
    () => {
      if (dragTab && !dragTab.node.isConnected) drag.finishDrag();
    },
    true,
  );
  let reorderKey = "";
  const dragSlot = createDragSlot({ ms: TAB_REORDER_MS, ease: TAB_REORDER_EASE });
  const paintResultPreview = (target: DropTarget | null, copy: boolean) => {
    if (!target?.paneId || !dragTab) {
      delete panesEl.dataset.splitDropPreview;
      return;
    }
    let box = null;
    try {
      box = focusedPaneBoxAfterDrop(state, ops, target, copy, dragTab.paneId, dragTab.tabId);
    } catch {
      /* Fall back to current pane box when split preview fails. */
    }
    if (!box) box = layoutPaneBoxes(state.layout.tree).find((item) => item.paneId === target.paneId);
    if (!box) {
      delete panesEl.dataset.splitDropPreview;
      return;
    }
    const stage = panesEl.getBoundingClientRect();
    panesEl.style.setProperty("--split-preview-left", stage.left + (stage.width * box.x) / 100 + 4 + "px");
    panesEl.style.setProperty("--split-preview-top", stage.top + (stage.height * box.y) / 100 + 4 + "px");
    panesEl.style.setProperty("--split-preview-width", Math.max(0, (stage.width * box.w) / 100 - 8) + "px");
    panesEl.style.setProperty("--split-preview-height", Math.max(0, (stage.height * box.h) / 100 - 8) + "px");
    // Recreate ::after so inherited custom properties recompute; changing only the vars leaves the old used size.
    delete panesEl.dataset.splitDropPreview;
    void panesEl.offsetWidth;
    panesEl.dataset.splitDropPreview = "1";
  };
  [panesEl, titlebarStrip]
    .filter((node) => node != null)
    .forEach((surface) => {
      surface.addEventListener("dragenter", () => {
        if (dragTab) dragDepths.set(surface, (dragDepths.get(surface) || 0) + 1);
      });
      surface.addEventListener("contextmenu", (event) => {
        const paneId = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || surface.dataset.chromePane;
        const groupLabel = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-group-toggle]");
        if (groupLabel) {
          event.preventDefault();
          menus.openGroupMenu(paneId!, groupLabel.dataset.tabGroupToggle!, groupLabel);
          return;
        }
        const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]");
        if (!tab) return;
        event.preventDefault();
        menus.openTabMenu(paneId!, tab, tab.dataset.tabId);
      });
      surface.addEventListener("dragstart", (event) => {
        const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]");
        if (!tab) return;
        // A plugin's tab carries its whole group.
        const group = tab.dataset.tabKind === "plugin" ? tab.closest<HTMLElement>("[data-plugin-group]") : null,
          source = group || tab;
        const paneId = tab.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || surface.dataset.chromePane || state.focusedPaneId;
        const members = group
          ? [...group.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].map((node) => node.dataset.tabId!)
          : null;
        const pane = panes.paneById(paneId),
          last = pane ? pane.tabs.findIndex((item) => item.id === (members?.at(-1) || tab.dataset.tabId)) : -1;
        const box = source.getBoundingClientRect();
        // The first preview is the place the drag started from, so nothing moves until the pointer does.
        dragTab = {
          node: source,
          paneId,
          tabId: tab.dataset.tabId!,
          width: Math.round(box.width) || 172,
          members,
          hoverBeforeId: pane?.tabs[last + 1]?.id,
          homeBeforeId: pane?.tabs[last + 1]?.id,
        };
        if (event.dataTransfer!.effectAllowed !== "copy") event.dataTransfer!.effectAllowed = "copyMove";
        event.dataTransfer!.setData("text/plain", strip.tabLabel(tab));
        const ghost = document.createElement("nav");
        ghost.className = "tab-strip";
        ghost.setAttribute("aria-hidden", "true");
        ghost.style.cssText =
          "position:absolute;top:-1000px;left:0;width:auto;height:auto;margin:0;padding:0;border:0;background:transparent;";
        const copyNode = source.cloneNode(true);
        (copyNode as HTMLElement).style.width = dragTab.width + "px";
        (copyNode as HTMLElement).style.margin = "0";
        ghost.append(copyNode);
        document.body.append(ghost);
        try {
          event.dataTransfer!.setDragImage(
            ghost,
            Math.max(0, Math.min(event.clientX - box.left, dragTab.width)),
            Math.max(0, Math.min(event.clientY - box.top, box.height)),
          );
        } catch {
          /* Custom drag image is optional on browsers that disallow detached nodes. */
        }
        requestAnimationFrame(() => ghost.remove());
        root.classList.add("is-tab-dragging");
        dragDepths.clear();
        document.body.classList.add("is-tab-dragging");
        document.body.style.setProperty("--tab-reorder-width", dragTab.width + "px");
      });
      surface.addEventListener("dragend", drag.finishDrag);
      surface.addEventListener("dragleave", () => {
        const depth = Math.max(0, (dragDepths.get(surface) || 0) - 1);
        dragDepths.set(surface, depth);
        if (dragTab && depth === 0) {
          root.querySelectorAll<HTMLElement>("[data-drop-preview]").forEach((node) => node.removeAttribute("data-drop-preview"));
          drag.paintDropPreview({ paneId: dragTab.paneId, beforeId: dragTab.homeBeforeId }, false);
        }
      }); // off every tab surface a drop does nothing, so the preview is the tab back where it was
      surface.addEventListener("dragover", (event) => {
        if (!dragTab) {
          if (!event.defaultPrevented && event.dataTransfer?.types && [...event.dataTransfer.types].includes("Files")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
          return;
        }
        event.preventDefault();
        const copy = drag.isCopyDrop(event);
        if (event.dataTransfer) event.dataTransfer.dropEffect = copy ? "copy" : "move";
        const target = drag.dropTarget(event, surface);
        root.querySelectorAll<HTMLElement>("[data-drop-preview]").forEach((node) => node.removeAttribute("data-drop-preview"));
        if (target.section) target.section.dataset.dropPreview = target.edge || "center";
        drag.paintDropPreview(target as DropTarget, copy);
      });
      surface.addEventListener("drop", (event) => {
        if (!dragTab) {
          if (!event.defaultPrevented && event.dataTransfer?.files?.length) {
            event.preventDefault();
            void handleDroppedFiles([...event.dataTransfer.files], { clientX: event.clientX, clientY: event.clientY });
          }
          return;
        }
        event.preventDefault();
        const target = drag.dropTarget(event, surface);
        const copy = drag.isCopyDrop(event);
        if (target.paneId) {
          if (target.edge) ops.splitPane(state, target.paneId, target.edge, copy ? "copy" : "move", dragTab.paneId, dragTab.tabId);
          else {
            ops.moveTab(state, dragTab.paneId, dragTab.tabId, target.paneId, target.beforeId, copy);
            if (target.groupId && !dragTab.members) ops.addTabToGroup(state, target.paneId, ops.activeTab(state)?.id!, target.groupId);
          }
        }
        drag.finishDrag();
        panes.apply();
        panes.persist();
      });
    });
  document.addEventListener("click", (event) => {
    const sourceItem = (event.target as HTMLElement).closest<HTMLElement>("[data-workbench-item-plugin][data-workbench-item-id]");
    if (sourceItem) {
      event.preventDefault();
      const plugin = sourceItem.dataset.workbenchItemPlugin,
        itemId = sourceItem.dataset.workbenchItemId;
      if (!placeOf(plugin!) || !itemId) return;
      const title = sourceItem.dataset.workbenchItemTitle;
      plugins.openItem(plugin!, itemId, title!);
      return;
    }
  });
  // Choosing another record inside an item tab (a directory or relation link) takes the tab with it, so its
  // label and restore target match what it shows; a record that already has its own tab is opened there instead.
  document.addEventListener("molis-work:record-selected", (event) => {
    const { plugin, itemId, title, paneTab, paneId } = (event as CustomEvent).detail ?? {};
    if (applying || !plugin || !itemId) return;
    const side = state.side.blocks.find((block) => block.kind === "pane" && block.id === paneTab);
    if (side) {
      if (side.plugin === plugin && side.item === itemId && title && side.title !== title) {
        side.title = title;
        sidePane!.restore();
        panes.persist();
      }
      return;
    }
    const pane = paneId ? panes.paneById(paneId) : ops.focused(state);
    const tab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
    if (!pane || !tab || tab.plugin !== plugin || tab.kind !== "item" || (paneTab && paneTab !== tab.id)) return;
    if (tab.itemId === itemId) {
      // A refresh may publish a new title for the same record. Only its own mounted tab can rename it.
      if (paneTab !== tab.id || !title || title === tab.title) return;
    } else {
      const existing = pane.tabs.find((item) => item.plugin === plugin && item.kind === "item" && item.itemId === itemId);
      if (existing) {
        if (tab.view === "work") existing.view = "work";
        strip.activate(pane.id, existing.id);
        return;
      }
      tab.itemId = itemId;
    }
    if (title) tab.title = title;
    panes.apply();
    panes.persist();
  });
  // Per-item PFG-22 workspace state layer (specs/work-mainline §4.3, MLN-05, MLN-06): switching work items saves
  // the current item's panes/tabs/side/scroll and restores the target item's (or opens its First Page + 「这件事的东西」).
  const openSource = (source: unknown, itemId: string, generation: number) => {
    openingSource = true;
    sourceReadPending = true;
    panes.persist();
    void molisWorkRequest<{ target?: { kind: string; surface: string; id?: string; title: string } }>(host.route("/api/mainline/open"), {
      body: { subject: source },
    })
      .then((found) => {
        if (currentWorkItemId !== itemId || generation !== itemSwitch) return;
        openingSource = false;
        if (!found?.target) {
          panes.persist();
          return;
        }
        const to = found.target;
        if (to.kind === "surface" || !to.id) plugins.openPlugin(to.surface);
        else plugins.openItem(to.surface, to.id, to.title);
        panes.persist();
      })
      .catch((error) => {
        if (currentWorkItemId !== itemId || generation !== itemSwitch) return;
        openingSource = false;
        panes.persist();
        if ((error as { name?: string } | null)?.name === "AbortError") return;
        toastFailure(error, undefined, {
          retry: () => {
            if (currentWorkItemId === itemId && generation === itemSwitch) openSource(source, itemId, generation);
          },
        });
      })
      .finally(() => {
        if (generation === itemSwitch) sourceReadPending = false;
      });
  };
  let itemSwitch = 0;
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = (event as CustomEvent).detail || {};
    const nextId = typeof detail.item_id === "string" && detail.item_id ? detail.item_id : null;
    if (nextId === currentWorkItemId) {
      if (openingSource && detail.source && !sourceReadPending) openSource(detail.source, nextId, itemSwitch);
      if (nextId && detail.item_name) {
        let renamed = false;
        for (const pane of state.panes) {
          for (const tab of pane.tabs) {
            if (tab.kind === "system" && tab.owner === "work-item" && tab.itemId === nextId && tab.title !== detail.item_name) {
              tab.title = detail.item_name;
              renamed = true;
            }
          }
        }
        if (renamed) {
          panes.apply();
          panes.persist();
        }
      }
      return;
    }
    for (const node of panes.collectMounted()) if (!node.hidden) rememberScroll(node);
    panes.persist();
    const switchNumber = ++itemSwitch;
    sourceReadPending = false;
    currentWorkItemId = nextId;
    try {
      if (nextId) localStorage.setItem(activeItemStorageKey, nextId);
      else localStorage.removeItem(activeItemStorageKey);
    } catch {
      /* ignore */
    }
    const savedEntry = nextId ? readItemLayouts()[nextId] : null;
    openingSource = Boolean(savedEntry?.openingSource);
    const savedState = nextId
      ? savedEntry?.state
      : (() => {
          try {
            return JSON.parse(localStorage.getItem(storageKey) || "null");
          } catch {
            return null;
          }
        })();
    tabHistory.clear();
    if (savedEntry?.history && typeof savedEntry.history === "object") {
      for (const [pid, h] of Object.entries(savedEntry.history as Record<string, { stack: string[]; index: number }>)) {
        if (Array.isArray(h?.stack))
          tabHistory.set(pid, {
            stack: h.stack.slice(-HISTORY_LIMIT),
            index: Math.max(-1, Math.min(Number(h.index) || 0, h.stack.length - 1)),
          });
      }
    }
    openRecords = savedEntry?.openRecords && typeof savedEntry.openRecords === "object" ? { ...savedEntry.openRecords } : {};
    if (panes.isCurrent(savedState)) {
      state = ops.normalizeLayout(savedState);
      panes.apply();
      sidePane?.restore();
      panes.persist();
      if (openingSource && detail.source) openSource(detail.source, nextId, switchNumber);
      return;
    }
    state = ops.create();
    sidePane?.restore();
    panes.apply();
    if (nextId) {
      sidePane?.open("item-contents");
      if (detail.source) {
        openSource(detail.source, nextId, switchNumber);
      } else {
        document.dispatchEvent(
          new CustomEvent("molis-work:system-view-open", {
            detail: { owner: "work-item", id: nextId, title: detail.item_name || nextId },
            cancelable: true,
          }),
        );
      }
    } else {
      sidePane?.restore();
    }
    panes.persist();
  });

  const matchFileHandlers = (file: FileHandlerTarget, mode: FileHandlerMode = "any") =>
    matchFileHandlersRaw(directory, file || {}, mode).map((entry) => ({
      ...entry,
      plugin_name: entry.plugin_name || ops.pluginTitle(entry.surface_id),
    }));
  const encodeBase64Bytes = (bytes: Uint8Array) => {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  };
  const openFileWithHandler = async (file: FileHandlerTarget, options: { mode?: FileHandlerMode; surfaceId?: string } = {}) => {
    const mode = options.mode || "any";
    const candidates = matchFileHandlers(file, mode);
    const chosen = options.surfaceId ? candidates.find((item) => item.surface_id === options.surfaceId) : candidates[0];
    if (!chosen) return null;
    const ports = {
      openView: (surfaceId: string, viewId: string, openedFile: FileHandlerTarget) => {
        plugins.openPlugin(surfaceId, viewId, undefined, openedFile);
      },
      invokeAction: async (_pluginUuid: string, capabilityId: string, input: unknown) => {
        let surfaceEl = document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
        if (!surfaceEl?.dataset.pluginPage) {
          plugins.openPlugin(chosen.surface_id);
          surfaceEl = document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
          if (surfaceEl) await host.prepareSurface?.(surfaceEl, "open");
          surfaceEl = document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]');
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
  type DropChoice = { match: MatchedFileHandler; mode: "preview" | "import" | "export" };
  const handlerModeOf = (entry: MatchedFileHandler): DropChoice["mode"] =>
    entry.handler.preview_view ? "preview" : entry.handler.import_action ? "import" : "export";
  const handlerChoiceLabel = (entry: MatchedFileHandler, mode: DropChoice["mode"]) => {
    const plugin = entry.plugin_name || entry.surface_id;
    const key =
      mode === "import"
        ? "workbench.file-handlers.import-with-plugin"
        : mode === "export"
          ? "workbench.file-handlers.export-with-plugin"
          : "workbench.file-handlers.open-in-plugin";
    return readText(key, { plugin });
  };
  const dedupeDropChoices = (matches: readonly MatchedFileHandler[]): DropChoice[] => {
    const seen = new Set<string>();
    const choices: DropChoice[] = [];
    for (const match of matches) {
      const mode = handlerModeOf(match);
      const key = match.surface_id + "\u0000" + mode;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ match, mode });
    }
    return choices;
  };
  const pickFileHandler = (droppedFile: File, choices: readonly DropChoice[], point?: { clientX: number; clientY: number }) =>
    new Promise<DropChoice | null>((resolve) => {
      const fileName = droppedFile.name || readText("workbench.index.untitled");
      const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const menu = document.createElement("div");
      menu.className = "mw-menu";
      menu.setAttribute("popover", "auto");
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", readText("workbench.file-handlers.choose-handler", { name: fileName }));
      menu.style.position = "fixed";
      menu.style.inset = "auto";
      menu.style.margin = "0";
      const heading = document.createElement("div");
      heading.className = "mw-menu__label";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = readText("workbench.file-handlers.choose-handler", { name: fileName });
      menu.append(heading);
      let settled = false;
      const finish = (choice: DropChoice | null) => {
        if (settled) return;
        settled = true;
        try {
          if (menu.isConnected && typeof menu.hidePopover === "function" && (!menu.matches || menu.matches(":popover-open"))) menu.hidePopover();
        } catch {
          /* Popover may already be closed. */
        }
        menu.remove();
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        resolve(choice);
      };
      const items = choices.map((choice) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mw-menu__item";
        button.setAttribute("role", "menuitem");
        button.dataset.fileHandlerChoice = choice.match.surface_id;
        button.dataset.fileHandlerMode = choice.mode;
        button.textContent = handlerChoiceLabel(choice.match, choice.mode);
        button.addEventListener("click", () => finish(choice));
        menu.append(button);
        return button;
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          finish(null);
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      });
      menu.addEventListener("toggle", (event) => {
        if ((event as ToggleEvent).newState === "closed") finish(null);
      });
      document.body.append(menu);
      if (typeof menu.showPopover === "function") menu.showPopover();
      const x = point && Number.isFinite(point.clientX) && point.clientX > 0 ? point.clientX : Math.floor(innerWidth / 2);
      const y = point && Number.isFinite(point.clientY) && point.clientY > 0 ? point.clientY : Math.floor(innerHeight / 2);
      const placed = placeLayoutMenu(
        { top: y, bottom: y, right: x + (menu.offsetWidth || 220) },
        { width: menu.offsetWidth || 220, height: menu.offsetHeight || 120 },
        { width: innerWidth, height: innerHeight },
      );
      if (placed.maxHeight != null) menu.style.maxHeight = placed.maxHeight + "px";
      menu.style.top = placed.top + "px";
      menu.style.left = placed.left + "px";
      items[0]?.focus({ preventScroll: true });
    });
  const handleDroppedFiles = async (files: Iterable<File>, point?: { clientX: number; clientY: number }) => {
    for (const droppedFile of files) {
      const fileName = droppedFile?.name || readText("workbench.index.untitled");
      const target: FileHandlerTarget & { content_base64?: string } = {
        ...(droppedFile?.name ? { name: droppedFile.name } : {}),
        ...(droppedFile?.type ? { mime_type: droppedFile.type } : {}),
        ...(typeof droppedFile?.size === "number" ? { size_bytes: droppedFile.size } : {}),
      };
      const choices = dedupeDropChoices(matchFileHandlers(target, "any"));
      if (!choices.length) {
        showToast(readText("workbench.file-handlers.no-matching-handler", { name: fileName }), true);
        continue;
      }
      const picked = choices.length === 1 ? choices[0]! : await pickFileHandler(droppedFile, choices, point);
      if (!picked) continue;
      const mode: FileHandlerMode = choices.length === 1 ? "any" : picked.mode;
      // R8: L5 inline memory guard — reject oversized files before arrayBuffer() + Base64 encoding (matches ARTIFACT_ORIGINAL_INLINE_MAX_BYTES).
      if (picked.mode !== "preview" && !picked.match.handler.preview_view && typeof droppedFile?.arrayBuffer === "function") {
        const limitMb = ARTIFACT_ORIGINAL_INLINE_MAX_BYTES / 1_000_000;
        if (typeof droppedFile.size === "number" && droppedFile.size > ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
          showToast(readText("workbench.file-handlers.drop-too-large", { name: fileName, limit: limitMb }), true);
          continue;
        }
        try {
          const buffer = await droppedFile.arrayBuffer();
          if (buffer.byteLength > ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
            showToast(readText("workbench.file-handlers.drop-too-large", { name: fileName, limit: limitMb }), true);
            continue;
          }
          target.content_base64 = encodeBase64Bytes(new Uint8Array(buffer));
        } catch {
          /* Proceed with file metadata if bytes cannot be read inline. */
        }
      }
      document.dispatchEvent(
        new CustomEvent("molis-work:open-file", { detail: { file: target, mode, surfaceId: picked.match.surface_id } }),
      );
    }
  };
  globalThis.molisFileHandlers = { match: matchFileHandlers, open: openFileWithHandler };
  document.addEventListener("molis-work:open-file", (event) => {
    const detail = (event as CustomEvent).detail;
    if (!detail?.file) return;
    void openFileWithHandler(detail.file, { mode: detail.mode, surfaceId: detail.surfaceId }).then(
      (outcome) => detail.onResult?.(outcome),
      (error) => {
        toastFailure(error);
        detail.onError?.(error);
      },
    );
  });
  return {
    apply: panes.apply,
    returnToTab: places.returnToTab,
    recordRoot: plugins.recordRoot,
    readView: panes.readView,
    writeView: panes.writeView,
    openView: plugins.openView,
    focusPane,
    syncHomeClones: clones.syncHomeClones,
    homeNavigationFrom: plugins.homeNavigationFrom,
    positionNavigationFrom: plugins.positionNavigationFrom,
    openPlugin: plugins.openPlugin,
    openPluginRecord: plugins.openPluginRecord,
    openItem: plugins.openItem,
    openBeside: plugins.openBeside,
    openBehind: pluginGroups.openBehind,
    setItemView: plugins.setItemView,
    closeItem: plugins.closeItem,
    setExclusive: places.setExclusive,
    restore,
    landAtProjectRoot: panes.landAtProjectRoot,
    matchFileHandlers,
    openFileWithHandler,
    pluginTitle: ops.pluginTitle,
    leavePlugin: places.leavePlugin,
    closeCover: places.closeCover,
    openCover: places.openCover,
    registerCover: places.registerCover,
    noteCover: places.noteCover,
    coverPlace: places.restoredCoverPlace,
    goHistory: places.goHistory,
    shownPlugin: () => (state.exclusive ? null : ops.shownPlugin(ops.focused(state))),
    /** Every plugin a pane in sight shows, the left one first: what the directory lists. */
    shownPlugins: () => {
      const inSight = panes.narrow() || state.solo ? [ops.focused(state)] : [...state.panes].sort((a, b) => ops.paneNumber(state, a.id) - ops.paneNumber(state, b.id));
      return [...new Set(inSight.map((pane) => ops.shownPlugin(pane)))];
    },
    homeName: () => ops.pluginTitle("home")!,
    front: () => {
      const tab = ops.activeTab(state),
        plugin = state.exclusive ? null : ops.shownPlugin(ops.focused(state));
      return { plugin, item: (tab?.kind === "item" ? tab.itemId : plugin && openRecords[plugin]) || null };
    },
    exclusive: () => state.exclusive,
    isExclusive: () => Boolean(state.exclusive),
    state: () => state,
  };
}

import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { directorySurface, readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { KIT_SETTINGS_SECTION } from "../../platform-settings-registry.js";
import { platformSearchRows } from "../../client-directory.js";
import { snapSplitRatio, splitRatioRange, TAB_SPLIT_RATIO } from "../../tab-split-drop.js";
import {
  createTabWorkspaceOps,
  isLoosePluginTab,
  settlePluginTabs,
  withLayout,
  withPluginGroups,
  withSidePane,
} from "../../tab-workspace-ops.js";
import { workspaceFrom } from "../../tab-workspace-opening.js";
import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import { takeOpening } from "../first-task.js";
import { filesOf } from "../contextual/carry-source.js";
import { createClones, createPluginGroups } from "./pane-clones.js";
import { openedPluginRecord } from "./pane-messages.js";
import {
  collapseSurfaceStage,
  COVER_OPENERS,
  GROUP_COLOR,
  loadInitialTabWorkspaceStorage,
  safeClosest,
  safeQueryAll,
  showGoneStage,
  showRemovedStage,
  type Tab,
  type TabHost,
  type TabOps,
  type Workspace,
} from "./ports.js";
import { createSidePane } from "./side-panel.js";
import { beforeTabChange } from "./tab-draft-save.js";
import { bindWorkItemLayouts, createFileHandlers, createScrollMemory, createSystemTabs } from "./system-tabs.js";
import { bindSash, createDrag } from "./tab-workspace-drag.js";
import { createMenus, placeLayoutMenu } from "./tab-workspace-menus.js";
import { createPanes } from "./tab-workspace-panes.js";
import { bindPlaceShortcuts, createPlaces } from "./tab-workspace-places.js";
import { createOpenings, opensInPersonalSpace } from "./tab-workspace-plugins.js";
import { createStrip } from "./tab-workspace-strip.js";

export { placeLayoutMenu };

export function sideOpeners(placeOf: Workspace["placeOf"], pane: () => Workspace["sidePane"]) {
  // A plugin whose only place is a side view (the directory's `side`) opens there: the right side is a pane of this workspace.
  const openInSide = (plugin: string, item?: string, title?: string, page?: number) => {
    const key = placeOf(plugin)?.side;
    if (key) pane()?.open(key, item ? { item, title, ...(page && { page }) } : null);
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

function restoreWorkspaceLayout(
  workspace: Workspace,
  paneParams: URLSearchParams,
  layout: ReturnType<Workspace["readLayout"]>,
  historyKey: string,
  offeredPlugin: (plugin: string) => boolean,
  requested: { plugin: string; itemId: string } | null = null,
) {
  const { ops, panes, places, plugins, placeOf, setDirectory } = workspace;
  try {
    workspace.openingSource = Boolean(layout?.openingSource);
    const stored = layout?.state;
    const saved = panes.readSaved(stored);
    if (saved) {
      workspace.state = ops.normalizeLayout(saved);
    } else if (stored) {
      workspace.state = ops.create();
      workspace.tabHistory.clear();
      if (!workspace.currentWorkItemId) sessionStorage.removeItem(historyKey);
    }
    // A project just made from a saved setup stands as that one did, once; from then on it is the person's own layout (118-4).
    const opening = saved || workspace.currentWorkItemId ? null : takeOpening(workspace.host.getProjectId());
    const stands = opening && workspaceFrom(opening, offeredPlugin, (plugin) => ops.pluginTitle(plugin));
    if (stands) {
      workspace.state = ops.normalizeLayout({ ...ops.create(), ...stands });
      workspace.pluginRequestedOnLoad = true;
    }
  } catch {
    /* Ignore unavailable or corrupt persisted tab layout. */
  }
  workspace.sidePane?.restore();
  if (workspace.state.exclusive) workspace.coverPlace = places.historyCoverPlace(workspace.state.exclusive);
  const dropParams = (...names: string[]) => {
    const url = new URL(location.href);
    names.forEach((name) => url.searchParams.delete(name));
    history.replaceState(history.state, "", url);
  };
  let requestedPlugin = paneParams.get("openPlugin"),
    requestedItem = paneParams.get("openItem");
  if (requestedPlugin) requestedPlugin = directorySurface(workspace.directory, requestedPlugin);
  if (requestedPlugin === "materials" && requestedItem) {
    ops.setExclusive(workspace.state, null);
    const opened = ops.openItem(workspace.state, "materials", requestedItem, paneParams.get("openTitle") || undefined);
    if (opened && paneParams.has("openView"))
      ops.writeView(workspace.state, ops.focused(workspace.state).id, paneParams.get("openView")!);
    dropParams("openPlugin", "openItem", "openTitle", "openView");
    requestedPlugin = null;
  }
  if (
    requestedPlugin &&
    (workspace.openInSide(
      requestedPlugin,
      (requestedItem || paneParams.get("openRecord"))!,
      paneParams.get("openTitle")!,
    ) ||
      workspace.openItemInSide(requestedPlugin, requestedItem!, paneParams.get("openTitle")!))
  ) {
    dropParams("openPlugin", "openItem", "openTitle", "openRecord");
    requestedPlugin = null;
  }
  if (requestedPlugin && placeOf(requestedPlugin) && requestedItem && offeredPlugin(requestedPlugin)) {
    ops.setExclusive(workspace.state, null);
    if (paneParams.has("openAt")) workspace.askedAt.set(JSON.stringify([requestedPlugin, requestedItem]), paneParams.get("openAt")!);
    const view = paneParams.get("openView") ?? undefined, title = paneParams.get("openTitle") || undefined;
    if (!plugins.recall(requestedPlugin, requestedItem, view, title))
      ops.openItem(workspace.state, requestedPlugin, requestedItem, title, view);
    dropParams("openPlugin", "openItem", "openTitle", "openView", "openAt");
  }
  const requestedRecord = paneParams.get("openRecord");
  if (requestedPlugin && !requestedItem && !requestedRecord && opensInPersonalSpace(requestedPlugin, "address")) requestedPlugin = null;
  if (requestedPlugin && !requestedItem && !requestedRecord && placeOf(requestedPlugin)) {
    if (requestedPlugin === "home" || offeredPlugin(requestedPlugin)) {
      workspace.column = "main";
      ops.setExclusive(workspace.state, null);
      const opened = !plugins.recall(requestedPlugin) && ops.openPlugin(workspace.state, requestedPlugin);
      if (opened && paneParams.has("openView"))
        ops.writeView(workspace.state, ops.focused(workspace.state).id, paneParams.get("openView")!, opened.id);
      workspace.pluginRequestedOnLoad = true;
    }
    dropParams("openPlugin", "openView");
  }
  if (requestedPlugin && requestedRecord) {
    dropParams("openPlugin", "openRecord");
    requestAnimationFrame(() => plugins.openPluginRecord(requestedPlugin!, requestedRecord));
  }
  if (requested && offeredPlugin(requested.plugin)) {
    ops.setExclusive(workspace.state, null);
    ops.openItem(
      workspace.state,
      requested.plugin,
      requested.itemId,
      plugins.titleForItem(requested.plugin, requested.itemId),
    );
    setDirectory(requested.plugin, false, false);
  }
  plugins.removeSettingsPages();
  panes.apply();
  panes.persist();
}

function bindWorkspaceRecordAndSurfaceEvents(
  workspace: Workspace,
  drag: ReturnType<typeof createDrag>,
  handleDroppedFiles: (files: Iterable<File>, point?: { clientX: number; clientY: number }) => Promise<void>,
) {
  const { panesEl, titlebarStrip, ops, places, plugins, menus, tabMenu, searchRowOf, saveRecords } = workspace;
  document.addEventListener(
    "click",
    (event) => {
      const target = (event.target as HTMLElement)?.nodeType === 1 ? (event.target as HTMLElement) : null;
      const surface = target?.closest<HTMLElement>("[data-work-surface]");
      if (!surface || !panesEl.contains(surface)) return;
      const plugin = ops.pluginOfSurface(surface.dataset.workSurface!);
      const spec = searchRowOf(plugin);
      const row = spec ? safeClosest(target!, spec[1]) : null;
      const itemId = row && surface.contains(row) ? row.dataset[spec![2]] : "";
      const pane = ops.focused(workspace.state);
      if (
        !itemId ||
        !pane ||
        workspace.state.exclusive ||
        pane.activeTabId ||
        pane.viewPlugin !== plugin ||
        workspace.openRecords[plugin] === itemId
      )
        return;
      if (event.isTrusted) workspace.cancelRecordJump?.();
      workspace.openRecords[plugin] = itemId;
      saveRecords();
      places.notePlace();
    },
    true,
  );
  new MutationObserver((records) => {
    for (const record of records) {
      const surface = record.target;
      if (surface?.nodeType !== 1 || !(surface as HTMLElement).matches("[data-work-surface]")) continue;
      const plugin = ops.pluginOfSurface((surface as HTMLElement).dataset.workSurface!);
      if ((surface as HTMLElement).getAttribute("data-expanded") === "true") {
        const spec = searchRowOf(plugin);
        if (spec)
          setTimeout(() => {
            const pane = ops.focused(workspace.state);
            if (
              !pane ||
              workspace.state.exclusive ||
              pane.activeTabId ||
              pane.viewPlugin !== plugin ||
              workspace.historyLock
            )
              return;
            const itemId = openedPluginRecord(surface as HTMLElement, spec[1], spec[2]);
            if (!itemId || workspace.openRecords[plugin] === itemId) return;
            workspace.openRecords[plugin] = itemId;
            saveRecords();
            places.notePlace();
          }, 0);
        continue;
      }
      if ((surface as HTMLElement).getAttribute("data-expanded") !== "false" || workspace.shellCollapse.has(plugin))
        continue;
      if (plugins.forgetRecord(plugin)) places.notePlace();
    }
  }).observe(panesEl, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-expanded", "data-assistant-context"],
  });

  document.addEventListener("pointerdown", (event) => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target as HTMLElement)) tabMenu.hidePopover();
  });
  document.addEventListener("focusin", (event) => {
    if (tabMenu.matches(":popover-open") && !tabMenu.contains(event.target as HTMLElement)) tabMenu.hidePopover();
  });
  tabMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || composing(event)) return;
    event.preventDefault();
    event.stopPropagation();
    tabMenu.hidePopover();
    (workspace.tabMenuAnchor?.querySelector<HTMLElement>(".tab-item-trigger") || workspace.tabMenuAnchor)?.focus({
      preventScroll: true,
    });
  });
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-layout-open]");
    if (button) menus.openLayoutMenu(button);
  });
  [panesEl, titlebarStrip]
    .filter((node): node is HTMLElement => node != null)
    .forEach((surface) => {
      surface.addEventListener("pointerdown", drag.beginTab);
      surface.addEventListener("contextmenu", (event) => {
        const paneId =
          (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane ||
          surface.dataset.chromePane;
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
      surface.addEventListener("dragover", (event) => {
        if (!event.defaultPrevented && event.dataTransfer?.types?.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      });
      surface.addEventListener("drop", (event) => {
        if (!event.defaultPrevented && event.dataTransfer?.files?.length) {
          event.preventDefault();
          void handleDroppedFiles(filesOf(event.dataTransfer), { clientX: event.clientX, clientY: event.clientY });
        }
      });
    });
  document.addEventListener("click", (event) => {
    const sourceItem = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-workbench-item-plugin][data-workbench-item-id]",
    );
    if (!sourceItem) return;
    event.preventDefault();
    const plugin = sourceItem.dataset.workbenchItemPlugin,
      itemId = sourceItem.dataset.workbenchItemId;
    if (workspace.placeOf(plugin!) && itemId) plugins.openItem(plugin!, itemId, sourceItem.dataset.workbenchItemTitle!);
  });
}

function createWorkspacePersistenceAndWatchers(
  getWorkspace: () => Workspace,
  saved: ReturnType<typeof loadInitialTabWorkspaceStorage>,
) {
  const titlebarWatched = new WeakSet<HTMLElement>();
  const tabMenu = document.createElement("div");
  tabMenu.className = "workspace-layout-menu workspace-tab-menu mw-menu mw-menu--context";
  tabMenu.setAttribute("popover", "manual");
  tabMenu.setAttribute("role", "menu");
  tabMenu.dataset.workspaceTabMenu = "";
  document.body.append(tabMenu);
  return {
    tabMenu,
    saveRecords() {
      const ws = getWorkspace();
      if (ws.currentWorkItemId) return;
      try {
        localStorage.setItem(saved.recordsKey, JSON.stringify(ws.openRecords));
      } catch {
        /* Ignore storage quota or private-mode write failure. */
      }
    },
    persistHistory() {
      const ws = getWorkspace();
      for (const paneId of ws.tabHistory.keys())
        if (!ws.state.panes.some((pane) => pane.id === paneId)) ws.tabHistory.delete(paneId);
      if (ws.currentWorkItemId) return;
      try {
        sessionStorage.setItem(saved.historyKey, JSON.stringify(Object.fromEntries(ws.tabHistory)));
      } catch {
        /* Ignore sessionStorage write failure. */
      }
    },
    tabShareObserver: new ResizeObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        getWorkspace().strip.shareTabStrip(
          (node.matches("[data-tab-scroll]") ? node : node.querySelector<HTMLElement>("[data-tab-scroll]"))!,
        );
      }
    }),
    watchTitlebar(stripEl: HTMLElement) {
      const bar = stripEl.parentElement;
      if (!bar || titlebarWatched.has(bar)) return;
      titlebarWatched.add(bar);
      const share = () => {
        const scroll = bar.querySelector<HTMLElement>(":scope > [data-titlebar-tabs] [data-tab-scroll]");
        if (scroll) getWorkspace().strip.shareTabStrip(scroll);
      };
      new ResizeObserver(share).observe(bar);
      new MutationObserver(share).observe(bar, { childList: true, subtree: true });
    },
  };
}

function bindWorkspaceRuntimeEvents(
  workspace: Workspace,
  titlebarStrip: HTMLElement | null,
  goneRecords: Set<string>,
  refreshPluginTitles: () => void,
) {
  if (titlebarStrip)
    new ResizeObserver(() =>
      requestAnimationFrame(() =>
        document
          .querySelectorAll<HTMLElement>(".tab-strip:not([hidden]) [data-tab-id][aria-current]")
          .forEach((tab) => {
            if (tab.getClientRects().length) workspace.strip.scrollTabIntoStrip(tab);
          }),
      ),
    ).observe(titlebarStrip);
  document.addEventListener("molis-work:record-gone", (event) => {
    const { plugin, itemId } = (event as CustomEvent).detail || {};
    const key = plugin + "|" + itemId;
    if (typeof plugin !== "string" || typeof itemId !== "string" || goneRecords.has(key)) return;
    goneRecords.add(key);
    workspace.panes.apply();
    workspace.sidePane?.restore();
  });
  document.addEventListener("molis-work:plugins-changed", (event) => {
    if ((event as CustomEvent).detail?.next)
      workspace.directory = readClientPluginDirectory((event as CustomEvent).detail.next);
    refreshPluginTitles();
    workspace.clones.dropRemovedTemplates((event as CustomEvent).detail?.gone);
    for (const surface of (event as CustomEvent).detail?.replaced ?? []) workspace.clones.surfaceTemplates.delete(surface);
    workspace.clones.captureSurfaceTemplates();
    workspace.panes.apply();
  });
}

function buildTabWorkspaceCore(
  host: TabHost,
  root: HTMLElement,
  panesEl: HTMLElement,
  pool: HTMLElement,
  saved: ReturnType<typeof loadInitialTabWorkspaceStorage>,
  historyLimit: number,
  pluginTabTitles: Record<string, string>,
  goneRecords: Set<string>,
  removedPlugin: (plugin: string) => boolean,
) {
  const {
    showToast,
    translate: readText,
    getSurface,
    setWorkSurface,
    setDirectory,
    setMobileView,
    getProjectId,
  } = host;
  const platformRows = platformSearchRows();
  const titlebarStrip = document.querySelector<HTMLElement>("[data-titlebar-tabs]");
  const exclusiveEl = document.querySelector<HTMLElement>("[data-tab-exclusive]");
  const goneKey = (plugin: string, itemId?: string) => plugin + "|" + itemId;
  const failedPlugin = (plugin: string) =>
    Boolean(plugin) &&
    Boolean(
      document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(plugin) + '"]' + UNAVAILABLE_STAGE),
    );
  const watchers = createWorkspacePersistenceAndWatchers(() => workspace, saved);

  const ops: TabOps = withLayout(
    withSidePane(
      withPluginGroups(
        createTabWorkspaceOps(pluginTabTitles, (surface) => directorySurface(workspace.directory, surface)),
        settlePluginTabs,
        isLoosePluginTab,
      ),
    ),
  );
  const { rememberScroll, restoreScroll } = createScrollMemory();
  const placeOf = (plugin: string) => workspace.directory.find((entry) => entry.id === plugin);
  const recordRowOf = (plugin: string) => {
    const row = placeOf(plugin)?.record_row;
    return row ? [plugin, row.selector, row.id_dataset] : null;
  };
  const searchRowOf = (plugin: string) => {
    const row = placeOf(plugin)?.search_row;
    return row ? [plugin, row.selector, row.id_dataset] : platformRows.find(([id]) => id === plugin) || null;
  };
  const { openInSide, openItemInSide } = sideOpeners(placeOf, () => workspace.sidePane);

  const workspace: Workspace = {
    panes: undefined!,
    clones: undefined!,
    strip: undefined!,
    places: undefined!,
    plugins: undefined!,
    menus: undefined!,
    systemTabs: undefined!,
    pluginGroups: undefined!,
    sidePane: null,
    root,
    panesEl,
    pool,
    host,
    showToast,
    ops,
    setWorkSurface,
    getSurface,
    setDirectory,
    setMobileView,
    readText,
    directory: readClientPluginDirectory(document),
    state: ops.create(),
    column: "main",
    unsaved: false,
    applying: false,
    applyQueued: false,
    historyLock: false,
    openingSource: false,
    pluginRequestedOnLoad: false,
    personal: getProjectId() === "personal",
    currentWorkItemId: saved.currentWorkItemId,
    openRecords: saved.openRecords,
    tabHistory: saved.tabHistory,
    readItemLayouts: saved.readItemLayouts,
    readLayout: saved.readLayout,
    storageKey: saved.storageKey,
    itemsStorageKey: saved.itemsStorageKey,
    windowStorageKey: saved.windowStorageKey,
    titlebarStrip,
    exclusiveEl,
    GROUP_COLOR,
    COVER_OPENERS,
    HISTORY_LIMIT: historyLimit,
    MAC: /Mac|iPhone|iPad/.test(navigator.platform),
    safeQueryAll,
    placeOf,
    recordRowOf,
    searchRowOf,
    openInSide,
    openItemInSide,
    removedPlugin,
    failedPlugin,
    goneRecord: (tab: Tab) => {
      const id = tab.kind === "pane" ? tab.item : tab.kind === "item" ? tab.itemId : null;
      return Boolean(id && goneRecords.has(goneKey(tab.plugin, id)));
    },
    showRemoved: (body: HTMLElement, plugin: string | null) => showRemovedStage(ops, body, plugin),
    showGone: (body: HTMLElement, tab: Tab | null, close: () => void) =>
      showGoneStage(ops, (p) => workspace.plugins.openPlugin(p), body, tab, close),
    iconOf: (plugin: string) => placeOf(plugin)?.icon ?? "package",
    iconSvgOf: (plugin: string) => {
      const uri = placeOf(plugin)?.icon_svg_data_uri;
      return typeof uri === "string" && uri.startsWith("data:image/svg+xml;charset=utf-8,") ? uri : null;
    },
    surfaceShows: new Map<string, string>(),
    rememberScroll,
    restoreScroll,
    askedAt: new Map(),
    lastSelection: new WeakMap(),
    shellCollapse: new Set<string>(),
    collapsePluginStage: (plugin: string) => collapseSurfaceStage((p) => workspace.plugins.topLevelSurface(p), plugin),
    cancelRecordJump: null,
    coverPlace: "",
    coverOpeners: new Map(),
    announcedPlace: { paneId: "", place: "" },
    tabMenu: watchers.tabMenu,
    tabMenuAnchor: null,
    activeCoverOpener: () =>
      workspace.state.exclusive === "settings" &&
      workspace.coverPlace.split(" ", 1)[0] === KIT_SETTINGS_SECTION
        ? "capabilities"
        : workspace.state.exclusive,
    saveRecords: watchers.saveRecords,
    persistHistory: watchers.persistHistory,
    tabShareObserver: watchers.tabShareObserver,
    watchTitlebar: watchers.watchTitlebar,
  };
  return workspace;
}

function buildTabWorkspaceApi(
  workspace: Workspace,
  drag: ReturnType<typeof createDrag>,
  fileHandlers: ReturnType<typeof createFileHandlers>,
  paneParams: URLSearchParams,
  layout: ReturnType<Workspace["readLayout"]>,
  historyKey: string,
  offeredPlugin: (plugin: string) => boolean,
) {
  const { ops, panes, places, plugins } = workspace;
  return {
    apply: panes.apply,
    itemAtOpen: workspace.currentWorkItemId,
    saveBeforeItemSwitch: () => beforeTabChange(workspace, null),
    returnToTab: places.returnToTab,
    recordRoot: plugins.recordRoot,
    readView: panes.readView,
    writeView: panes.writeView,
    openView: plugins.openView,
    focusPane(paneId: string) {
      if (!paneId || !panes.paneById(paneId)) return;
      workspace.column = "main";
      if (workspace.state.focusedPaneId !== paneId) {
        workspace.state.focusedPaneId = paneId;
        panes.apply();
        panes.persist();
      }
    },
    syncHomeClones: workspace.clones.syncHomeClones,
    homeNavigationFrom: plugins.homeNavigationFrom,
    positionNavigationFrom: plugins.positionNavigationFrom,
    openPlugin: plugins.openPlugin,
    openPluginRecord: plugins.openPluginRecord,
    openItem: plugins.openItem,
    openBeside: plugins.openBeside,
    dragFromDirectory: drag.beginDirectory,
    openBehind: workspace.pluginGroups.openBehind,
    setItemView: plugins.setItemView,
    closeItem: plugins.closeItem,
    setExclusive: places.setExclusive,
    restore: (requested: { plugin: string; itemId: string } | null = null) =>
      restoreWorkspaceLayout(workspace, paneParams, layout, historyKey, offeredPlugin, requested),
    landAtProjectRoot: panes.landAtProjectRoot,
    matchFileHandlers: fileHandlers.matchFileHandlers,
    openFileWithHandler: fileHandlers.openFileWithHandler,
    pluginTitle: ops.pluginTitle,
    leavePlugin: places.leavePlugin,
    closeCover: places.closeCover,
    openCover: places.openCover,
    registerCover: places.registerCover,
    noteCover: places.noteCover,
    coverPlace: places.restoredCoverPlace,
    goHistory: places.goHistory,
    shownPlugin: () => (workspace.state.exclusive ? null : ops.shownPlugin(ops.focused(workspace.state))),
    shownPlugins: () => {
      const inSight =
        panes.narrow() || workspace.state.solo
          ? [ops.focused(workspace.state)]
          : [...workspace.state.panes].sort(
              (a, b) => ops.paneNumber(workspace.state, a.id) - ops.paneNumber(workspace.state, b.id),
            );
      return [...new Set(inSight.map((pane) => ops.shownPlugin(pane)))];
    },
    homeName: () => ops.pluginTitle("home")!,
    front: () => {
      const tab = ops.activeTab(workspace.state),
        plugin = workspace.state.exclusive ? null : ops.shownPlugin(ops.focused(workspace.state));
      return { plugin, item: (tab?.kind === "item" ? tab.itemId : plugin && workspace.openRecords[plugin]) || null,
        ...(tab?.kind === "item" && tab.view && { view: tab.view }) };
    },
    exclusive: () => workspace.state.exclusive,
    isExclusive: () => Boolean(workspace.state.exclusive),
    state: () => workspace.state,
  };
}

type FullTabWorkspace = ReturnType<typeof buildTabWorkspaceApi>;
type TabWorkspaceHandle = { [K in keyof FullTabWorkspace]?: FullTabWorkspace[K] } & Pick<
  FullTabWorkspace,
  | "pluginTitle"
  | "homeNavigationFrom"
  | "apply"
  | "openPlugin"
  | "openPluginRecord"
  | "openItem"
  | "openBeside"
  | "setExclusive"
  | "restore"
  | "isExclusive"
  | "leavePlugin"
  | "closeCover"
  | "openCover"
  | "registerCover"
  | "noteCover"
  | "coverPlace"
  | "goHistory"
  | "shownPlugins"
  | "homeName"
  | "front"
  | "shownPlugin"
  | "exclusive"
>;

function createEmptyTabWorkspace(): TabWorkspaceHandle {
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
    isExclusive: () => false,
    leavePlugin: () => false,
    closeCover: () => false,
    openCover() {},
    registerCover() {},
    noteCover() {},
    coverPlace: () => "",
    goHistory: () => false,
    shownPlugins: () => [],
    homeName: () => "",
    front: () => ({ plugin: null, item: null }),
    shownPlugin: () => null,
    exclusive: () => null,
  };
}

/** Cross-plugin tabs and split panes. */
export function createTabWorkspace(host: TabHost): TabWorkspaceHandle {
  const { getProjectId } = host;
  const root = document.querySelector<HTMLElement>("[data-tab-workspace]");
  const panesEl = document.querySelector<HTMLElement>("[data-tab-panes]");
  const pool = document.querySelector<HTMLElement>("[data-surface-pool]");
  if (!root || !panesEl || !pool) return createEmptyTabWorkspace();

  const pluginTabTitles: Record<string, string> = Object.create(null);
  const refreshPluginTitles = () => {
    for (const id of Object.keys(pluginTabTitles)) delete pluginTabTitles[id];
    pluginTabTitles.home = globalThis.t.text(
      getProjectId() === "personal"
        ? "workbench.placement.personal-home"
        : "workbench.immersive-navigation.project-home",
    );
    pluginTabTitles.market = globalThis.t.text("workbench.tab-workspace.plugin-market");
    document.querySelectorAll<HTMLElement>("[data-work-surface]").forEach((surface) => {
      if (surface.dataset.workSurfaceLabel)
        pluginTabTitles[surface.dataset.workSurface!] = surface.dataset.workSurfaceLabel;
    });
    Object.assign(pluginTabTitles, readClientPluginTitles(document));
  };
  refreshPluginTitles();

  const HISTORY_LIMIT = 60;
  const saved = loadInitialTabWorkspaceStorage(getProjectId(), HISTORY_LIMIT);
  const paneParams = new URLSearchParams(location.search);
  const goneRecords = new Set<string>();
  const offeredPlugin = (plugin: string): boolean =>
    workspace.placeOf(plugin)?.platform === true ||
    Boolean(
      document.querySelector<HTMLElement>(
        '[data-global-menu] [data-plugin-id][data-work-surface-open="' +
          CSS.escape(plugin) +
          '"], [data-plugin-strip] [data-plugin-id][data-work-surface-open="' +
          CSS.escape(plugin) +
          '"]',
      ),
    );
  const removedPlugin = (plugin: string) =>
    Boolean(plugin) &&
    plugin !== "home" &&
    plugin !== "market" &&
    !offeredPlugin(plugin) &&
    !document.querySelector<HTMLElement>(
      '[data-work-surface="' + CSS.escape(plugin) + '"], [data-settings-page="' + CSS.escape(plugin) + '"]',
    );

  const workspace = buildTabWorkspaceCore(
    host,
    root,
    panesEl,
    pool,
    saved,
    HISTORY_LIMIT,
    pluginTabTitles,
    goneRecords,
    removedPlugin,
  );
  const { ops, titlebarStrip, recordRowOf, searchRowOf } = workspace;

  workspace.panes = createPanes(workspace);
  workspace.clones = createClones(workspace);
  workspace.strip = createStrip(workspace);
  workspace.places = createPlaces(workspace);
  workspace.plugins = createOpenings(workspace);
  workspace.menus = createMenus(workspace);
  workspace.systemTabs = createSystemTabs({
    getState: () => workspace.state,
    ops,
    apply: () => workspace.panes.apply(),
    persist: workspace.panes.persist,
    close: (pane, id) => workspace.places.closeTabBack(pane, id),
  });
  workspace.pluginGroups = createPluginGroups({
    getState: () => workspace.state,
    ops,
    apply: () => workspace.panes.apply(),
    persist: workspace.panes.persist,
    rows: (plugin) => recordRowOf(plugin) || searchRowOf(plugin),
    editable: (node) => workspace.places.editable(node),
    appendTab: workspace.strip.appendTab,
    removed: removedPlugin,
  });
  workspace.sidePane = createSidePane({
    ops,
    showToast: workspace.showToast,
    getState: () => workspace.state,
    save: () => {
      if (workspace.state.solo) workspace.panes.apply();
      workspace.panes.persist();
    },
    remember: workspace.pluginGroups.keep,
    removed: removedPlugin,
    gone: workspace.goneRecord,
    place: () => {
      const tab = ops.activeTab(workspace.state);
      return {
        url: (location.pathname + location.search).slice(0, 500),
        title:
          [
            tab?.title || ops.pluginTitle(ops.shownPlugin(ops.focused(workspace.state))),
            document.body.dataset.projectTitle,
          ]
            .filter(Boolean)
            .join(" · ")
            .slice(0, 200) || null,
      };
    },
    discussionObjects: host.discussionObjects,
    showObject: workspace.plugins.showSideObject,
    disposeObject: workspace.clones.disposeClone,
    toMain: (id) => workspace.plugins.moveToMain(id),
    closing: (apply, close) => workspace.places.closing(apply, close),
  });

  bindWorkspaceRuntimeEvents(workspace, titlebarStrip, goneRecords, refreshPluginTitles);

  const drag = createDrag(workspace);
  const fileHandlers = createFileHandlers(workspace);
  bindPlaceShortcuts(workspace);
  bindSash({
    panes: panesEl,
    root,
    find: (id) => workspace.panes.findSplit(workspace.state.layout.tree!, id),
    sync: workspace.panes.layoutSplits,
    persist: workspace.panes.persist,
    range: splitRatioRange,
    snap: snapSplitRatio,
    defaultRatio: TAB_SPLIT_RATIO,
  });
  bindWorkspaceRecordAndSurfaceEvents(workspace, drag, fileHandlers.handleDroppedFiles);
  bindWorkItemLayouts(workspace, saved.activeItemStorageKey);
  return buildTabWorkspaceApi(
    workspace,
    drag,
    fileHandlers,
    paneParams,
    saved.windowLayout?.state ? { ...saved.layout, state: saved.windowLayout.state } : saved.layout,
    saved.historyKey,
    offeredPlugin,
  );
}

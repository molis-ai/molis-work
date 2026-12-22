import { splitDimensions, splitTreeFits, TAB_SASH_HALF, TAB_SASH_INSET } from "../../tab-split-drop.js";
import { isCurrentTabWorkspace } from "../../tab-workspace-ops.js";
import type { LayoutNode, Pane, Tab, Workspace } from "./ports.js";

interface SplitLeaf {
  paneId: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

type PanesWorkspace = Pick<
  Workspace,
  | "root"
  | "state"
  | "plugins"
  | "clones"
  | "windowStorageKey"
  | "currentWorkItemId"
  | "readItemLayouts"
  | "openingSource"
  | "openRecords"
  | "tabHistory"
  | "itemsStorageKey"
  | "storageKey"
  | "unsaved"
  | "showToast"
  | "ops"
  | "pool"
  | "panesEl"
  | "exclusiveEl"
  | "applying"
  | "applyQueued"
  | "places"
  | "titlebarStrip"
  | "strip"
  | "setWorkSurface"
  | "column"
  | "sidePane"
  | "menus"
  | "getSurface"
  | "setDirectory"
  | "personal"
  | "goneRecord"
  | "showRemoved"
  | "removedPlugin"
  | "showGone"
  | "surfaceShows"
  | "host"
  | "restoreScroll"
  | "historyLock"
  | "rememberScroll"
  | "systemTabs"
  | "persistHistory"
  | "pluginRequestedOnLoad"
>;

const findSplitNode = (node: LayoutNode, id: string): LayoutNode | null =>
  !node || node.paneId
    ? null
    : node.id === id
      ? node
      : findSplitNode(node.children![0], id) || findSplitNode(node.children![1], id);

function gridStops(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const unique: number[] = [];
  for (const value of sorted)
    if (!unique.length || Math.abs(value - unique[unique.length - 1]) > 0.001) unique.push(value);
  return unique;
}

function gridStopIndex(stops: number[], value: number) {
  let best = 0,
    delta = Infinity;
  for (let i = 0; i < stops.length; i += 1) {
    const diff = Math.abs(stops[i] - value);
    if (diff < delta) {
      delta = diff;
      best = i;
    }
  }
  return best;
}

// Single-document CSS Grid projection: map the binary split tree onto flat grid tracks without reparenting panes or Layer 2 iframes.
function collectSplitLeaves(
  panesEl: HTMLElement,
  node: LayoutNode,
  box: { x: number; y: number; w: number; h: number },
  leaves: SplitLeaf[],
  stage: DOMRect,
) {
  if (!node) return;
  if (node.paneId) {
    leaves.push({ paneId: node.paneId, x0: box.x, x1: box.x + box.w, y0: box.y, y1: box.y + box.h });
    return;
  }
  const { bounds, ratio } = splitDimensions(node, box, stage);
  const split = panesEl.querySelector<HTMLElement>('[data-split-id="' + node.id + '"]');
  if (split) {
    Object.assign(split.style, { left: box.x + "%", top: box.y + "%", width: box.w + "%", height: box.h + "%" });
    const sash = split.firstElementChild as HTMLElement;
    sash.style.left = node.direction === "row" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
    sash.style.top = node.direction === "column" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
    sash.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    sash.setAttribute("aria-valuemin", String(Math.round(bounds[0] * 100)));
    sash.setAttribute("aria-valuemax", String(Math.round(bounds[1] * 100)));
  }
  if (node.direction === "row") {
    collectSplitLeaves(panesEl, node.children![0], { ...box, w: box.w * ratio }, leaves, stage);
    collectSplitLeaves(
      panesEl,
      node.children![1],
      { ...box, x: box.x + box.w * ratio, w: box.w * (1 - ratio) },
      leaves,
      stage,
    );
  } else {
    collectSplitLeaves(panesEl, node.children![0], { ...box, h: box.h * ratio }, leaves, stage);
    collectSplitLeaves(
      panesEl,
      node.children![1],
      { ...box, y: box.y + box.h * ratio, h: box.h * (1 - ratio) },
      leaves,
      stage,
    );
  }
}

function renderSplitSashes(panesEl: HTMLElement, tree?: LayoutNode | null) {
  if (!tree || tree.paneId) return;
  const split = document.createElement("div");
  split.className = "tab-split";
  split.dataset.splitId = tree.id;
  split.dataset.direction = tree.direction;
  const sash = document.createElement("div");
  sash.className = "tab-sash";
  sash.dataset.tabSash = tree.id;
  sash.role = "separator";
  sash.tabIndex = 0;
  sash.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-panes.resize-split-panes"));
  sash.setAttribute("aria-orientation", tree.direction === "row" ? "vertical" : "horizontal");
  const handle = document.createElement("span");
  handle.className = "tab-sash-handle";
  handle.setAttribute("aria-hidden", "true");
  handle.innerHTML = '<svg aria-hidden="true"><use href="#icon-grip"></use></svg>';
  sash.append(handle);
  split.append(sash);
  panesEl.append(split);
  tree.children?.forEach((child) => renderSplitSashes(panesEl, child));
}

function syncFocusedSurfaceAndTitle(workspace: PanesWorkspace) {
  const focusedTab = workspace.ops.activeTab(workspace.state);
  // A pane with no tab chosen and no plugin page shows the project home (§4.6.1, 口径 3): it is a place, not a tab.
  const focusedView = workspace.ops.focused(workspace.state)?.viewPlugin || (focusedTab ? null : "home");
  const dir = document.querySelector<HTMLElement>("[data-directory-pane]")?.dataset.desktopDirectory!;
  if (focusedTab && focusedTab.kind !== "system") {
    const surface = focusedTab.plugin;
    if (workspace.getSurface() !== surface) workspace.setWorkSurface(surface, false, false, "restore");
    if (!["settings", "project-settings"].includes(dir))
      workspace.setDirectory(workspace.plugins.directoryOf(focusedTab.plugin), false, false);
    document.title = workspace.strip.tabLabel(focusedTab) + " · Molis Work";
  } else if (focusedView) {
    if (workspace.getSurface() !== focusedView) workspace.setWorkSurface(focusedView, false, false, "restore");
    if (!["settings", "project-settings"].includes(dir))
      workspace.setDirectory(workspace.plugins.directoryOf(focusedView), false, false);
    const place =
      focusedView === "home"
        ? globalThis.t.text(
            workspace.personal
              ? "workbench.tab-workspace-panes.personal-home"
              : "workbench.tab-workspace-panes.project-home",
          )
        : workspace.ops.pluginTitle(focusedView);
    document.title = [
      place,
      focusedView === "home" && !workspace.personal && document.body.dataset.projectTitle,
      "Molis Work",
    ]
      .filter(Boolean)
      .join(" · ");
  }
}

function detachRemovedSections(
  workspace: PanesWorkspace,
  removedSections: HTMLElement[],
  removedCanonicalIds: Set<string>,
) {
  removedSections.forEach((section) => {
    section
      .querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > [data-pane-clone]")
      .forEach((child) => workspace.clones.disposeClone(child));
    section
      .querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > :not([data-pane-clone])")
      .forEach((child) => {
        if (child.matches('[data-work-surface="home"]')) {
          child.hidden = true;
          delete child.dataset.paneTab;
          delete child.dataset.paneKey;
          workspace.pool.append(child);
          return;
        }
        if (
          !workspace.clones.mountedObjects.has(child) &&
          !child.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]")
        ) {
          child.hidden = true;
          delete child.dataset.paneTab;
          delete child.dataset.paneKey;
          workspace.pool.append(child);
        } else if (child.dataset.workSurface) {
          removedCanonicalIds.add(child.dataset.workSurface);
          workspace.clones.mountedObjects.get(child)?.dispose();
        }
      });
    section.remove();
  });
}

const paneByIdOf = (ws: PanesWorkspace, id: string) => ws.state.panes.find((pane) => pane.id === id);
const paneFrameKeyOf = (ws: PanesWorkspace, pane: Pane) => {
  const tab = ws.ops.viewTab(ws.state, pane.id, pane.activeTabId ?? undefined);
  return tab ? (tab.kind === "system" ? null : tab.id) : pane.id + ":view";
};
const readViewOf = (ws: PanesWorkspace, paneId: string, tabId?: string) => ws.ops.readView(ws.state, paneId, tabId);
const markSplitOf = (ws: PanesWorkspace) => {
  const split = ws.state.panes.length > 1;
  ws.root.toggleAttribute("data-split", split);
  ws.root.parentElement!.toggleAttribute("data-split", split && !ws.state.exclusive);
};
const narrowOf = (ws: PanesWorkspace) =>
  matchMedia("(max-width: 760px)").matches || ws.root.hasAttribute("data-split-narrow");
const collectMountedOf = (ws: PanesWorkspace) => [
  ...ws.pool.querySelectorAll<HTMLElement>(":scope > [data-work-surface], :scope > [data-surface-stage]"),
  ...ws.panesEl.querySelectorAll<HTMLElement>(
    "[data-tab-pane-body] > [data-work-surface], [data-tab-pane-body] > [data-surface-stage]",
  ),
  ...document.querySelectorAll<HTMLElement>("[data-system-tab]"),
  ...((ws.exclusiveEl ? [...ws.exclusiveEl.children] : []) as HTMLElement[]),
];
const createSectionOf = (ws: PanesWorkspace, paneId: string) => {
  const section = document.createElement("section");
  section.className = "tab-pane";
  section.dataset.tabPane = paneId;
  section.innerHTML = ws.strip.paneMarkup();
  ws.panesEl.append(section);
  return section;
};
const showCoverOf = (ws: PanesWorkspace, current?: HTMLElement) => {
  const host = ws.exclusiveEl;
  if (!host) return;
  host.hidden = !current;
  if (current && current.parentElement !== host) host.append(current);
  for (const child of host.children) child.toggleAttribute("hidden", child !== current);
};

function mountPaneNode(
  workspace: PanesWorkspace,
  pane: Pane,
  section: HTMLElement,
  chromeTabs: boolean,
  wasExclusive: boolean,
  opening: Pane | undefined,
  mountedNow: Set<Element>,
  setFocusedRoot: (node: HTMLElement | null) => void,
) {
  const { state, ops, titlebarStrip, strip, clones, plugins, pool, host } = workspace;
  section.classList.toggle("is-focused", pane.id === state.focusedPaneId);
  const inStrip = section.querySelector<HTMLElement>("[data-tab-strip]");
  const useTitlebar = chromeTabs && titlebarStrip && pane.id === state.focusedPaneId;
  if (useTitlebar) {
    titlebarStrip.dataset.chromePane = pane.id;
    strip.renderStrip(pane, titlebarStrip);
    if (inStrip) {
      inStrip.hidden = true;
      inStrip.replaceChildren();
    }
  } else if (inStrip) {
    inStrip.hidden = false;
    strip.renderStrip(pane, inStrip);
  }
  const tab = pane.tabs.find((item) => item.id === pane.activeTabId)!;
  const viewPlugin = tab ? null : pane.viewPlugin || "home";
  const frameKey = paneFrameKeyOf(workspace, pane);
  const paneKey = tab ? ops.tabKey(tab) : "plugin:" + viewPlugin;
  const body = section.querySelector<HTMLElement>("[data-tab-pane-body]")!;
  // A tab whose record is gone shows why and the way out instead of its plugin's page (design README, shared part 7).
  const gone = Boolean(tab) && workspace.goneRecord(tab);
  const node = gone ? null : clones.resolvePaneNode(pane, body, tab, viewPlugin, frameKey!, paneKey, mountedNow);
  if (pane.id === state.focusedPaneId) setFocusedRoot(node);
  const shownPlugin = tab ? (tab.kind === "system" ? "" : tab.plugin) : viewPlugin;
  workspace.showRemoved(
    body,
    !node && !gone && shownPlugin && workspace.removedPlugin(shownPlugin) ? shownPlugin : null,
  );
  workspace.showGone(body, gone ? tab : null, () => {
    workspace.places.closeTabBack(pane.id, tab.id);
    strip.focusActiveTab();
  });
  if (!node) return;
  const returning = node.parentElement === pool;
  const wasMountedHere = node.parentElement === body && !node.hidden;
  const prevPaneKey = node.dataset.paneKey || "",
    prevView = node.dataset.paneView || "",
    view = readViewOf(workspace, pane.id, tab?.id);
  const unchanged =
    !wasExclusive &&
    wasMountedHere &&
    (!frameKey || node.dataset.paneTab === frameKey) &&
    prevPaneKey === paneKey &&
    prevView === (view || "") &&
    !(tab?.kind === "item" && node.dataset.expanded === "false");
  const isClone = node.hasAttribute("data-pane-clone");
  const shown = workspace.surfaceShows.get(shownPlugin!);
  const defaults = !tab && !isClone && shown !== "page" && viewPlugin !== "home";
  const intent = pane === opening ? "open" : "restore";
  const itemId = tab?.kind === "item" ? tab.itemId : null;
  node.dataset.paneKey = paneKey;
  node.dataset.paneView = view || "";
  mountedNow.add(node);
  const plugin = shownPlugin && clones.ownerOf(node);
  if (plugin && !unchanged) {
    clones.mountObject(
      body,
      {
        plugin,
        surface: shownPlugin,
        itemId,
        view,
        placeKey: frameKey!,
        reason: intent === "restore" && !clones.mountedObjects.has(node) ? "initial" : intent,
      },
      node,
      defaults ? () => plugins.applyPluginDefault(viewPlugin!, node, intent) : plugins.selectItem,
    );
  } else if (!plugin) {
    if (node.parentElement !== body) body.append(node);
    if (frameKey) node.dataset.paneTab = frameKey;
    node.hidden = false;
    if (clones.isFramedSurface(shownPlugin!, node)) void host.prepareSurface?.(node, "restore");
  }
  if (node.matches('[data-work-surface="home"][data-pane-clone]') && !clones.mountedHomeClones.has(node)) {
    const handle = host.mountHomeClone?.(node);
    if (handle) clones.mountedHomeClones.set(node, handle);
  }
  if (node.matches('[data-work-surface="materials"][data-pane-clone]') && !clones.mountedMaterialsClones.has(node)) {
    const handle = host.mountMaterialsClone?.(node);
    if (handle) clones.mountedMaterialsClones.set(node, handle);
  }
  if (!plugin && tab?.kind !== "system") {
    if (isClone && shownPlugin === "artifacts") {
      if (!tab || !unchanged) void clones.loadArtifactClone(node, itemId!);
    } else if (!unchanged) {
      if (defaults) plugins.applyPluginDefault(viewPlugin!, node, intent);
      else plugins.selectItem(node, itemId!, view!, intent);
    }
  }
  if (tab) {
    if (returning && shown === "tab:" + tab.id) workspace.restoreScroll(node);
    if (pane.id === state.focusedPaneId) workspace.surfaceShows.set(tab.plugin, "tab:" + tab.id);
  } else if (viewPlugin === "home") {
    if (returning) workspace.restoreScroll(node);
    clones.mountedHomeClones.get(node)?.sync?.();
  } else if (!isClone || viewPlugin !== "artifacts") {
    if (pane.id === state.focusedPaneId) workspace.surfaceShows.set(viewPlugin!, "page");
    if (returning && shown === "page") workspace.restoreScroll(node);
    if (defaults && !unchanged) {
      if (shown === undefined) plugins.reopenRecord(viewPlugin!);
      else if (!workspace.historyLock) plugins.forgetRecord(viewPlugin!);
    }
  }
}

function parkUnmountedNodes(workspace: PanesWorkspace, mountedNow: Set<Element>) {
  collectMountedOf(workspace).forEach((node) => {
    if (mountedNow.has(node) || node.parentElement === workspace.pool || node.parentElement === workspace.exclusiveEl)
      return;
    workspace.rememberScroll(node);
    const object = workspace.clones.mountedObjects.get(node);
    if (object) {
      object.setVisible(false);
    } else if (node.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]")) {
      node.hidden = true;
    } else if (node.hasAttribute("data-pane-clone")) {
      const ownerPane = paneByIdOf(workspace, node.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!);
      if (
        workspace.state.panes.length < 2 ||
        !ownerPane ||
        node.dataset.paneTab === paneFrameKeyOf(workspace, ownerPane)
      )
        workspace.clones.disposeClone(node);
      else node.hidden = true;
    } else {
      node.hidden = true;
      delete node.dataset.paneTab;
      delete node.dataset.paneKey;
      workspace.pool.append(node);
    }
  });
}

function arrangePaneSections(workspace: PanesWorkspace, canMove: boolean) {
  const previous = [
    ...workspace.panesEl.querySelectorAll<HTMLElement>(":scope > [data-tab-pane], :scope > [data-parked-tab]"),
  ];
  const destinations = new Map<string, { pane: Pane; tab: Tab }>();
  for (const pane of workspace.state.panes) for (const tab of pane.tabs) destinations.set(tab.id, { pane, tab });
  const sections = new Map<string, HTMLElement>(),
    kept = new Set<HTMLElement>(),
    moves = new Map<HTMLElement, { pane: Pane; tab: Tab }>();
  for (const section of previous) {
    const live: Array<{ node: HTMLElement; key: string; destination: { pane: Pane; tab: Tab } }> = [];
    for (const node of section.querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > [data-pane-tab]")) {
      const key = node.dataset.paneTab!;
      const destination = destinations.get(key);
      if (
        !destination ||
        destination.tab.plugin !== node.dataset.workSurface ||
        !workspace.clones.mountedObjects.has(node)
      )
        continue;
      if (canMove) {
        if (section.dataset.tabPane !== destination.pane.id) moves.set(node, destination);
        continue;
      }
      live.push({ node, key, destination });
    }
    if (canMove || !live.length) continue;
    // WebKit without moveBefore reloads an iframe even on insertBefore. Keep a connected section per mounted tab there,
    // claiming a section once if any mounted child is active so inactive siblings in the same section never hide it.
    const active = live.filter(
      ({ key, destination: { pane } }) => paneFrameKeyOf(workspace, pane) === key && !sections.has(pane.id),
    );
    const chosen = active.find(({ node }) => !node.hidden) ?? active[0];
    kept.add(section);
    if (chosen) {
      const { pane } = chosen.destination;
      sections.set(pane.id, section);
      section.hidden = false;
      section.dataset.tabPane = pane.id;
      delete section.dataset.parkedTab;
    } else {
      section.hidden = true;
      section.dataset.parkedTab = live[0]!.key;
      delete section.dataset.tabPane;
      section.classList.remove("is-focused");
      section.querySelector("[data-tab-strip]")?.replaceChildren();
    }
  }
  for (const pane of workspace.state.panes) {
    if (sections.has(pane.id)) continue;
    const section =
      previous.find((el) => el.dataset.tabPane === pane.id && !kept.has(el)) ?? createSectionOf(workspace, pane.id);
    sections.set(pane.id, section);
    kept.add(section);
  }
  for (const [node, { pane, tab }] of moves) {
    const body = sections.get(pane.id)!.querySelector<HTMLElement>("[data-tab-pane-body]")!;
    workspace.clones.mountObject(
      body,
      {
        plugin: workspace.clones.ownerOf(node)!,
        surface: tab.plugin,
        itemId: tab.itemId,
        view: tab.view,
        placeKey: tab.id,
        reason: "restore",
      },
      node,
    );
  }
  return previous.filter((section) => !kept.has(section));
}

function layoutWorkspaceSplitGrid(workspace: PanesWorkspace) {
  const { stage, alone } = markVisiblePaneSections(workspace);
  const { panesEl, state } = workspace;
  const node = state.solo ? { paneId: state.solo.paneId } : state.layout.tree!;
  const leaves: SplitLeaf[] = [];
  collectSplitLeaves(panesEl, node, { x: 0, y: 0, w: 100, h: 100 }, leaves, stage);
  if (!leaves.length) return;
  const xs = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.x0, leaf.x1])]);
  const ys = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.y0, leaf.y1])]);
  panesEl.style.gridTemplateColumns = xs
    .slice(1)
    .map((v, i) => "minmax(0, " + Math.max(0.01, v - xs[i]).toFixed(4) + "fr)")
    .join(" ");
  panesEl.style.gridTemplateRows = ys
    .slice(1)
    .map((v, i) => "minmax(0, " + Math.max(0.01, v - ys[i]).toFixed(4) + "fr)")
    .join(" ");
  for (const leaf of leaves) {
    const pane = panesEl.querySelector<HTMLElement>('[data-tab-pane="' + leaf.paneId + '"]');
    if (!pane) continue;
    pane.style.gridColumn = gridStopIndex(xs, leaf.x0) + 1 + " / " + (gridStopIndex(xs, leaf.x1) + 1);
    pane.style.gridRow = gridStopIndex(ys, leaf.y0) + 1 + " / " + (gridStopIndex(ys, leaf.y1) + 1);
    pane.style.marginLeft = leaf.x0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
    pane.style.marginRight = leaf.x1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
    pane.style.marginTop = leaf.y0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
    pane.style.marginBottom = leaf.y1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
    pane.toggleAttribute("data-at-top", leaf.y0 <= 0.01);
    pane.toggleAttribute("data-at-start", leaf.x0 <= 0.01);
    pane.toggleAttribute("data-at-end", leaf.x1 >= 99.99);
    pane.toggleAttribute("data-at-foot", leaf.y1 >= 99.99 || (alone && !pane.hidden));
  }
}

function reconcilePanesPass(
  workspace: PanesWorkspace,
  canMove: boolean,
  setFocusedRoot: (node: HTMLElement | null) => void,
  opening?: Pane,
) {
  const { root, state, ops, titlebarStrip, strip, panesEl, places, clones } = workspace;
  if (state.exclusive) {
    root.dataset.exclusive = state.exclusive;
    document.title = places.coverLabel(state.exclusive) + " · Molis Work";
    if (titlebarStrip) {
      const coveredPane = ops.focused(state);
      titlebarStrip.hidden = false;
      titlebarStrip.dataset.chromePane = coveredPane.id;
      strip.renderStrip(coveredPane, titlebarStrip);
    }
    const node = [...document.querySelectorAll<HTMLElement>('[data-work-surface="' + state.exclusive + '"]')].find(
      (candidate) => !candidate.closest<HTMLElement>("[data-surface-host]"),
    );
    showCoverOf(workspace, node);
    ops.normalizeLayout(state);
    markSplitOf(workspace);
    state.panes.forEach((pane) => {
      if (!panesEl.querySelector<HTMLElement>('[data-tab-pane="' + pane.id + '"]')) createSectionOf(workspace, pane.id);
    });
    workspace.setWorkSurface(state.exclusive, false, false);
    return;
  }
  const wasExclusive = root.hasAttribute("data-exclusive");
  root.removeAttribute("data-exclusive");
  showCoverOf(workspace);
  places.leaveCoverDirectory();
  ops.normalizeLayout(state);
  if (state.solo) {
    ops.settleSolo(state);
    if (!state.solo) workspace.sidePane?.restore();
  }
  root.toggleAttribute("data-solo", Boolean(state.solo));
  markSplitOf(workspace);
  const chromeTabs = state.panes.length < 2;
  if (titlebarStrip) {
    titlebarStrip.hidden = !chromeTabs;
    if (!chromeTabs) {
      titlebarStrip.replaceChildren();
      delete titlebarStrip.dataset.chromePane;
    }
  }
  syncFocusedSurfaceAndTitle(workspace);
  const mountedNow = new Set<Element>(),
    removedCanonicalIds = new Set<string>();
  detachRemovedSections(workspace, arrangePaneSections(workspace, canMove), removedCanonicalIds);
  clones.prunePaneClones(removedCanonicalIds);
  clones.promoteSurvivingClones(removedCanonicalIds);
  const populatedPanes = new Set(
    [...panesEl.querySelectorAll<HTMLElement>("[data-tab-pane]")]
      .filter((el) => el.querySelector<HTMLElement>("[data-tab-pane-body] > *"))
      .map((el) => el.dataset.tabPane),
  );
  const orderedPanes = [...state.panes].sort((a, b) => {
    const aExists = populatedPanes.has(a.id),
      bExists = populatedPanes.has(b.id);
    return aExists !== bExists
      ? aExists
        ? -1
        : 1
      : a.id === state.focusedPaneId
        ? -1
        : b.id === state.focusedPaneId
          ? 1
          : 0;
  });
  markVisiblePaneSections(workspace);
  orderedPanes.forEach((pane) => {
    const section = panesEl.querySelector<HTMLElement>('[data-tab-pane="' + pane.id + '"]');
    if (section) mountPaneNode(workspace, pane, section, chromeTabs, wasExclusive, opening, mountedNow, setFocusedRoot);
  });
  parkUnmountedNodes(workspace, mountedNow);
  const treeSignature = JSON.stringify(state.layout.tree, (key, value) => (key === "ratio" ? undefined : value));
  if (panesEl.dataset.treeSignature !== treeSignature) {
    panesEl.querySelectorAll<HTMLElement>("[data-split-id]").forEach((node) => node.remove());
    renderSplitSashes(panesEl, state.layout.tree);
    panesEl.dataset.treeSignature = treeSignature;
  }
  layoutWorkspaceSplitGrid(workspace);
}

function persistWorkspaceState(workspace: PanesWorkspace) {
  try {
    sessionStorage.setItem(
      workspace.windowStorageKey,
      JSON.stringify({ item: workspace.currentWorkItemId, state: workspace.state }),
    );
  } catch {
    /* Ignore sessionStorage write failure. */
  }
  try {
    if (workspace.currentWorkItemId) {
      const all = workspace.readItemLayouts();
      all[workspace.currentWorkItemId] = {
        state: workspace.state,
        ...(workspace.openingSource && { openingSource: true }),
        openRecords: { ...workspace.openRecords },
        history: Object.fromEntries(workspace.tabHistory),
      };
      localStorage.setItem(workspace.itemsStorageKey, JSON.stringify(all));
    } else localStorage.setItem(workspace.storageKey, JSON.stringify(workspace.state));
    workspace.unsaved = false;
  } catch {
    if (!workspace.unsaved)
      workspace.showToast?.(
        globalThis.t.text("workbench.tab-workspace-panes.layout-could-not-be-saved-device-after-reload"),
        true,
      );
    workspace.unsaved = true;
  }
}

function markVisiblePaneSections(workspace: PanesWorkspace) {
  const stage = workspace.panesEl.getBoundingClientRect();
  if (stage.width && stage.height)
    workspace.root.toggleAttribute(
      "data-split-narrow",
      !workspace.state.solo && !splitTreeFits(workspace.state.layout.tree!, stage.width, stage.height),
    );
  const alone =
    document.body.classList.contains("immersive-workbench") &&
    (narrowOf(workspace) || workspace.root.hasAttribute("data-solo"));
  workspace.panesEl.toggleAttribute("data-focused-only", alone);
  workspace.panesEl.querySelectorAll<HTMLElement>(":scope > [data-tab-pane]").forEach((section) => {
    section.hidden = alone && section.dataset.tabPane !== workspace.state.focusedPaneId;
  });
  return { stage, alone };
}

/** Panes of the work area: reconciling the panes with the state, mounting a tab's content, single-document CSS Grid split geometry, and saving the state. */
export function createPanes(workspace: PanesWorkspace) {
  let focusedRoot: HTMLElement | null = null;
  const setFocusedRoot = (node: HTMLElement | null) => {
    focusedRoot = node;
  };
  const bindRecordRoot = (event: Event) => {
    const ask = (event as CustomEvent).detail;
    if (!ask || typeof ask.reply !== "function") return;
    if (ask.root === undefined) {
      const active = workspace.plugins.recordRoot();
      const current = active?.dataset.workSurface === ask.surface ? active : null;
      const preview = current?.querySelector<HTMLElement>(":scope > [data-own-surface-preview]:not([hidden])");
      ask.root = preview || current;
      if (preview) ask.surface = preview.dataset.workSurface;
    }
    const opening = workspace.clones.mountedObjects.get(ask.root);
    if (opening && ask.request && !ask.signal?.aborted) workspace.clones.targetedOpenings.add(opening);
  };
  document.addEventListener("molis-work:open-record", bindRecordRoot, true);
  document.addEventListener("molis-work:locate-text", bindRecordRoot, true);

  const persist = () => persistWorkspaceState(workspace);
  const layoutSplits = () => layoutWorkspaceSplitGrid(workspace);
  const phoneWidth = matchMedia("(max-width: 760px)");
  const onPhoneWidth = () => {
    if (!workspace.panesEl.isConnected) return phoneWidth.removeEventListener("change", onPhoneWidth);
    layoutSplits();
  };
  phoneWidth.addEventListener("change", onPhoneWidth);
  const canMove = "moveBefore" in workspace.panesEl && typeof workspace.panesEl.moveBefore === "function";
  const apply = (opening?: Pane) => {
    if (workspace.applying) {
      workspace.applyQueued = true;
      return;
    }
    workspace.applying = true;
    try {
      reconcilePanesPass(workspace, canMove, setFocusedRoot, opening);
    } finally {
      workspace.applying = false;
      workspace.places.rememberTab(workspace.ops.focused(workspace.state));
      workspace.places.announcePlace();
      workspace.systemTabs.sync();
      workspace.strip.markFocus();
      workspace.persistHistory();
      workspace.places.syncHistoryButtons();
      workspace.places.markCoverOpeners();
      if (workspace.applyQueued) {
        workspace.applyQueued = false;
        apply();
      }
    }
  };
  return {
    paneById: (id: string) => paneByIdOf(workspace, id),
    paneFrameKey: (pane: Pane) => paneFrameKeyOf(workspace, pane),
    canMove,
    apply,
    persist,
    readView: (paneId: string, tabId?: string) => readViewOf(workspace, paneId, tabId),
    get focusedRoot() {
      return focusedRoot;
    },
    narrow: () => narrowOf(workspace),
    writeView(paneId: string, view: string, tabId?: string) {
      if (!workspace.ops.writeView(workspace.state, paneId, view, tabId)) return false;
      apply();
      persist();
      return true;
    },
    isCurrent: isCurrentTabWorkspace,
    findSplit: findSplitNode,
    layoutSplits,
    collectMounted: () => collectMountedOf(workspace),
    landAtProjectRoot() {
      if (workspace.pluginRequestedOnLoad || workspace.currentWorkItemId) return;
      workspace.ops.landAtProjectRoot(workspace.state);
      apply();
      persist();
    },
  };
}

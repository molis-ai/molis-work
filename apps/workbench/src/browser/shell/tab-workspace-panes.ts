import type { LayoutNode, Pane, Tab } from "./tabs.js";
import { isCurrentTabWorkspace } from "../../tab-workspace-ops.js";
import { splitDimensions, splitTreeFits, TAB_SASH_HALF, TAB_SASH_INSET } from "../../tab-split-drop.js";
import type { Workspace } from "./tab-workspace.js";

interface SplitLeaf {
  paneId: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Panes of the work area: reconciling the panes with the state, mounting a tab's content, single-document CSS Grid split geometry, and saving the state. */

export function createPanes(
  workspace: Pick<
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
  >,
) {
  const isCurrent = isCurrentTabWorkspace;

  // The stage says so too: while panes stand side by side and no cover is up, its strips stand in the top strip (styles/workbench-frame.ts).
  const markSplit = () => {
    const split = workspace.state.panes.length > 1;
    workspace.root.toggleAttribute("data-split", split);
    workspace.root.parentElement!.toggleAttribute("data-split", split && !workspace.state.exclusive);
  };
  const narrow = () => matchMedia("(max-width: 760px)").matches || workspace.root.hasAttribute("data-split-narrow");
  const paneById = (id: string) => workspace.state.panes.find((pane) => pane.id === id);
  // Search and record jumps ask the workspace document. Bind the ask once, before either the
  // deferred loader or a live port claims it. A later focus change cannot redirect a waiting ask.
  let focusedRoot: HTMLElement | null = null;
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
  const persist = () => {
    // This window's own place, for a language switch's reload (RELOAD_IN_PLACE_KEY): another window of the project writing the
    // shared layout (a settings window, a fresh window starting at home) does not move this one (总规范第 93 条).
    try {
      sessionStorage.setItem(workspace.windowStorageKey, JSON.stringify({ item: workspace.currentWorkItemId, state: workspace.state }));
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
      } else {
        localStorage.setItem(workspace.storageKey, JSON.stringify(workspace.state));
      }
      workspace.unsaved = false;
    } catch {
      if (!workspace.unsaved)
        workspace.showToast?.(globalThis.t.text("workbench.tab-workspace-panes.layout-could-not-be-saved-device-after-reload"), true);
      workspace.unsaved = true;
    }
  };
  const readView = (paneId: string, tabId?: string) => workspace.ops.readView(workspace.state, paneId, tabId);
  const writeView = (paneId: string, view: string, tabId?: string) => {
    if (!workspace.ops.writeView(workspace.state, paneId, view, tabId)) return false;
    apply();
    persist();
    return true;
  };

  const collectMounted = () => [
    ...workspace.pool.querySelectorAll<HTMLElement>(":scope > [data-work-surface], :scope > [data-surface-stage]"),
    ...workspace.panesEl.querySelectorAll<HTMLElement>(
      "[data-tab-pane-body] > [data-work-surface], [data-tab-pane-body] > [data-surface-stage]",
    ),
    ...document.querySelectorAll<HTMLElement>("[data-system-tab]"),
    ...((workspace.exclusiveEl ? [...workspace.exclusiveEl.children] : []) as HTMLElement[]),
  ];
  const findSplit = (node: LayoutNode, id: string): LayoutNode | null =>
    !node || node.paneId ? null : node.id === id ? node : findSplit(node.children![0], id) || findSplit(node.children![1], id);
  const gridStops = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const unique = [];
    for (const value of sorted) {
      if (!unique.length || Math.abs(value - unique[unique.length - 1]) > 0.001) unique.push(value);
    }
    return unique;
  };
  const gridStopIndex = (stops: number[], value: number) => {
    let best = 0;
    let delta = Infinity;
    for (let i = 0; i < stops.length; i += 1) {
      const diff = Math.abs(stops[i] - value);
      if (diff < delta) {
        delta = diff;
        best = i;
      }
    }
    return best;
  };
  // Single-document CSS Grid projection: map the binary split tree onto flat grid tracks without reparenting panes or Layer 2 iframes.
  const collectSplitLeaves = (
    node: LayoutNode,
    box: { x: number; y: number; w: number; h: number },
    leaves: SplitLeaf[],
    stage: DOMRect,
  ) => {
    if (!node) return;
    if (node.paneId) {
      leaves.push({ paneId: node.paneId, x0: box.x, x1: box.x + box.w, y0: box.y, y1: box.y + box.h });
      return;
    }
    const { bounds, ratio } = splitDimensions(node, box, stage);
    const split = workspace.panesEl.querySelector<HTMLElement>('[data-split-id="' + node.id + '"]');
    if (split) {
      Object.assign(split.style, { left: box.x + "%", top: box.y + "%", width: box.w + "%", height: box.h + "%" });
      const sash = split.firstElementChild;
      (sash as HTMLElement).style.left = node.direction === "row" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
      (sash as HTMLElement).style.top = node.direction === "column" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
      sash!.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
      sash!.setAttribute("aria-valuemin", String(Math.round(bounds[0] * 100)));
      sash!.setAttribute("aria-valuemax", String(Math.round(bounds[1] * 100)));
    }
    if (node.direction === "row") {
      collectSplitLeaves(node.children![0], { ...box, w: box.w * ratio }, leaves, stage);
      collectSplitLeaves(node.children![1], { ...box, x: box.x + box.w * ratio, w: box.w * (1 - ratio) }, leaves, stage);
    } else {
      collectSplitLeaves(node.children![0], { ...box, h: box.h * ratio }, leaves, stage);
      collectSplitLeaves(node.children![1], { ...box, y: box.y + box.h * ratio, h: box.h * (1 - ratio) }, leaves, stage);
    }
  };
  const syncSplitSizes = (node: LayoutNode) => {
    const stage = workspace.panesEl.getBoundingClientRect();
    const leaves: SplitLeaf[] = [];
    collectSplitLeaves(node, { x: 0, y: 0, w: 100, h: 100 }, leaves, stage);
    if (!leaves.length) return;
    const xs = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.x0, leaf.x1])]);
    const ys = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.y0, leaf.y1])]);
    workspace.panesEl.style.gridTemplateColumns = xs
      .slice(1)
      .map((v, i) => "minmax(0, " + Math.max(0.01, v - xs[i]).toFixed(4) + "fr)")
      .join(" ");
    workspace.panesEl.style.gridTemplateRows = ys
      .slice(1)
      .map((v, i) => "minmax(0, " + Math.max(0.01, v - ys[i]).toFixed(4) + "fr)")
      .join(" ");
    for (const leaf of leaves) {
      const pane = workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + leaf.paneId + '"]');
      if (!pane) continue;
      pane.style.gridColumn = gridStopIndex(xs, leaf.x0) + 1 + " / " + (gridStopIndex(xs, leaf.x1) + 1);
      pane.style.gridRow = gridStopIndex(ys, leaf.y0) + 1 + " / " + (gridStopIndex(ys, leaf.y1) + 1);
      pane.style.marginLeft = leaf.x0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginRight = leaf.x1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginTop = leaf.y0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginBottom = leaf.y1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
      // Where the pane meets the window's own parts (styles/workbench-frame.ts): its strip stands in the top strip, clear of what
      // is at its two ends, and its sheet shares the bottom bar's edge.
      pane.toggleAttribute("data-at-top", leaf.y0 <= 0.01);
      pane.toggleAttribute("data-at-start", leaf.x0 <= 0.01);
      pane.toggleAttribute("data-at-end", leaf.x1 >= 99.99);
      pane.toggleAttribute("data-at-foot", leaf.y1 >= 99.99);
    }
  };
  // Splits that cannot all keep their panes' minimum size at this stage size take the narrow layout (VUX-24), not a squeeze.
  // 独看 (口径 2) lays the focused pane over the whole stage; the others keep their places, hidden (data-solo).
  const markNarrow = () => {
    const stage = workspace.panesEl.getBoundingClientRect();
    if (stage.width && stage.height)
      workspace.root.toggleAttribute(
        "data-split-narrow",
        !workspace.state.solo && !splitTreeFits(workspace.state.layout.tree!, stage.width, stage.height),
      );
  };
  // Only the panes that show load their pages (SLIM-06): while the stage shows the focused pane alone (独看, the narrow
  // layout, a phone-width window), the others are [hidden], which the deferred client reads, so their plugin pages are not
  // built until they show. The same three conditions hide them in the stylesheet (styles/tab-workspace.ts).
  const markHiddenPanes = () => {
    const alone = document.body.classList.contains("immersive-workbench") && (narrow() || workspace.root.hasAttribute("data-solo"));
    workspace.panesEl.toggleAttribute("data-focused-only", alone);
    workspace.panesEl.querySelectorAll<HTMLElement>(":scope > [data-tab-pane]").forEach((section) => {
      section.hidden = alone && section.dataset.tabPane !== workspace.state.focusedPaneId;
    });
  };
  // A phone-width window shows the focused pane alone too. The listener goes with the panes: the first change after they left the page removes it.
  const phoneWidth = matchMedia("(max-width: 760px)");
  const onPhoneWidth = () => {
    if (!workspace.panesEl.isConnected) {
      phoneWidth.removeEventListener("change", onPhoneWidth);
      return;
    }
    markHiddenPanes();
  };
  phoneWidth.addEventListener("change", onPhoneWidth);
  const layoutSplits = () => {
    syncSplitSizes(
      (workspace.state.solo
        ? { paneId: workspace.state.solo.paneId }
        : workspace.state.layout.tree)!,
    );
    markNarrow();
    markHiddenPanes();
  };
  const paneFrameKey = (pane: Pane) => {
    // A plugin's own page has a saved tab too, even though activeTabId is null.
    const tab = workspace.ops.viewTab(workspace.state, pane.id, pane.activeTabId ?? undefined);
    if (tab) return tab.kind === "system" ? null : tab.id;
    return pane.id + ":view";
  };
  const canMove = "moveBefore" in workspace.panesEl && typeof workspace.panesEl.moveBefore === "function";
  const createSection = (paneId: string) => {
    const section = document.createElement("section");
    section.className = "tab-pane";
    section.dataset.tabPane = paneId;
    section.innerHTML = workspace.strip.paneMarkup();
    workspace.panesEl.append(section);
    return section;
  };
  const returningBody = (paneId: string) => {
    // Without a state-preserving DOM move a section is tied to one live tab. A returning
    // side-panel tab must not share it with the page that will be parked on the next apply.
    const section = canMove
      ? workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + paneId + '"]')
      : createSection(paneId);
    return section?.querySelector<HTMLElement>("[data-tab-pane-body]");
  };
  // Reconcile live tabs before closing a pane or pruning its former tabs. A copy gets a new
  // place key, so only a move can take an existing plugin page and its unsaved edits.
  const arrangeSections = () => {
    const previous = [...workspace.panesEl.querySelectorAll<HTMLElement>(":scope > [data-tab-pane], :scope > [data-parked-tab]")];
    const destinations = new Map<string, { pane: Pane; tab: Tab }>();
    for (const pane of workspace.state.panes) {
      for (const tab of pane.tabs) destinations.set(tab.id, { pane, tab });
    }
    const sections = new Map<string, HTMLElement>();
    const kept = new Set<HTMLElement>();
    const moves = new Map<HTMLElement, { pane: Pane; tab: Tab }>();
    for (const section of previous) {
      for (const node of section.querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > [data-pane-tab]")) {
        const key = node.dataset.paneTab!;
        const destination = destinations.get(key);
        if (!destination || destination.tab.plugin !== node.dataset.workSurface || !workspace.clones.mountedObjects.has(node)) continue;
        const { pane } = destination;
        if (canMove) {
          if (section.dataset.tabPane !== pane.id) moves.set(node, destination);
          continue;
        }
        // WebKit without moveBefore reloads an iframe even on insertBefore. Keep a connected
        // section per mounted tab there, and assign its grid position when the tab is shown.
        kept.add(section);
        if (paneFrameKey(pane) === key) {
          sections.set(pane.id, section);
          section.dataset.tabPane = pane.id;
          delete section.dataset.parkedTab;
        } else {
          section.hidden = true;
          section.dataset.parkedTab = key;
          delete section.dataset.tabPane;
          section.classList.remove("is-focused");
          section.querySelector("[data-tab-strip]")?.replaceChildren();
        }
      }
    }
    for (const pane of workspace.state.panes) {
      if (sections.has(pane.id)) continue;
      const section = previous.find(el => el.dataset.tabPane === pane.id && !kept.has(el)) ?? createSection(pane.id);
      sections.set(pane.id, section);
      kept.add(section);
    }
    for (const [node, { pane, tab }] of moves) {
      const body = sections.get(pane.id)!.querySelector<HTMLElement>("[data-tab-pane-body]")!;
      workspace.clones.mountObject(body, {
        plugin: workspace.clones.ownerOf(node)!, surface: tab.plugin, itemId: tab.itemId, view: tab.view, placeKey: tab.id, reason: "restore",
      }, node);
    }
    return previous.filter(section => !kept.has(section));
  };
  // A cover stays attached after its first visit. Moving it would reload its frames and lose drafts.
  const showCover = (current?: HTMLElement) => {
    const host = workspace.exclusiveEl;
    if (!host) return;
    host.hidden = !current;
    if (current && current.parentElement !== host) host.append(current);
    for (const child of host.children) child.toggleAttribute("hidden", child !== current);
  };
  const apply = (opening?: Pane) => {
    if (workspace.applying) {
      workspace.applyQueued = true;
      return;
    }
    workspace.applying = true;
    try {
      if (workspace.state.exclusive) {
        workspace.root.dataset.exclusive = workspace.state.exclusive;
        document.title = workspace.places.coverLabel(workspace.state.exclusive) + " · Molis Work";
        if (workspace.titlebarStrip) {
          // Covers hide the pane strips. Their name and close button belong in the titlebar.
          const coveredPane = workspace.ops.focused(workspace.state);
          workspace.titlebarStrip.hidden = false;
          workspace.titlebarStrip.dataset.chromePane = coveredPane.id;
          workspace.strip.renderStrip(coveredPane, workspace.titlebarStrip);
        }
        const node = [...document.querySelectorAll<HTMLElement>('[data-work-surface="' + workspace.state.exclusive + '"]')].find(
          (candidate) => !candidate.closest<HTMLElement>("[data-surface-host]"),
        );
        showCover(node);
        workspace.ops.normalizeLayout(workspace.state);
        markSplit();
        workspace.state.panes.forEach((pane) => {
          if (workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + pane.id + '"]')) return;
          createSection(pane.id);
        });
        workspace.setWorkSurface(workspace.state.exclusive, false, false);
        return;
      }
      const wasExclusive = workspace.root.hasAttribute("data-exclusive");
      workspace.root.removeAttribute("data-exclusive");
      showCover();
      // However the cover went away (a tab, the bar, history), its category column goes with it.
      workspace.places.leaveCoverDirectory();
      workspace.ops.normalizeLayout(workspace.state);
      // 独看 ends once the focus goes to another pane or the right side opens; the side it collapsed comes back.
      if (workspace.state.solo) {
        workspace.ops.settleSolo(workspace.state);
        if (!workspace.state.solo) workspace.sidePane?.restore();
      }
      workspace.root.toggleAttribute("data-solo", Boolean(workspace.state.solo));
      markSplit();
      const chromeTabs = workspace.state.panes.length < 2;
      if (workspace.titlebarStrip) {
        workspace.titlebarStrip.hidden = !chromeTabs;
        if (!chromeTabs) {
          workspace.titlebarStrip.replaceChildren();
          delete workspace.titlebarStrip.dataset.chromePane;
        }
      }
      const focusedTab = workspace.ops.activeTab(workspace.state);
      // A pane with no tab chosen and no plugin page shows the project home (§4.6.1, 口径 3): it is a place, not a tab.
      const focusedView = workspace.ops.focused(workspace.state)?.viewPlugin || (focusedTab ? null : "home");
      if (focusedTab && focusedTab.kind !== "system") {
        const surface = focusedTab.plugin;
        if (workspace.getSurface() !== surface) workspace.setWorkSurface(surface, false, false, "restore");
        if (
          !["settings", "project-settings"].includes(
            document.querySelector<HTMLElement>("[data-directory-pane]")?.dataset.desktopDirectory!,
          )
        ) {
          workspace.setDirectory(workspace.plugins.directoryOf(focusedTab.plugin), false, false);
        }
        document.title = workspace.strip.tabLabel(focusedTab) + " · Molis Work";
      } else if (focusedView) {
        const surface = focusedView;
        if (workspace.getSurface() !== surface) workspace.setWorkSurface(surface, false, false, "restore");
        if (
          !["settings", "project-settings"].includes(
            document.querySelector<HTMLElement>("[data-directory-pane]")?.dataset.desktopDirectory!,
          )
        ) {
          workspace.setDirectory(workspace.plugins.directoryOf(focusedView), false, false);
        }
        const place =
          focusedView === "home"
            ? globalThis.t.text(
                workspace.personal ? "workbench.tab-workspace-panes.personal-home" : "workbench.tab-workspace-panes.project-home",
              )
            : workspace.ops.pluginTitle(focusedView);
        document.title = [place, focusedView === "home" && !workspace.personal && document.body.dataset.projectTitle, "Molis Work"]
          .filter(Boolean)
          .join(" · ");
      }
      // Surfaces stay where they are while they keep showing: moving a node out and back drops its scroll and focus.
      // Hidden isolated pages stay attached: reparenting an iframe reloads its browsing context.
      const mountedNow = new Set<Element>();

      const removedCanonicalIds = new Set<string>();
      arrangeSections().forEach((section) => {
        section
          .querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > [data-pane-clone]")
          .forEach((child) => workspace.clones.disposeClone(child));
        section.querySelectorAll<HTMLElement>(":scope > [data-tab-pane-body] > :not([data-pane-clone])").forEach((child) => {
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
      workspace.clones.prunePaneClones(removedCanonicalIds);
      workspace.clones.promoteSurvivingClones(removedCanonicalIds);
      // Mount already-populated panes first so splitting never steals a live surface.
      const populatedPanes = new Set(
        [...workspace.panesEl.querySelectorAll<HTMLElement>("[data-tab-pane]")]
          .filter((el) => el.querySelector<HTMLElement>("[data-tab-pane-body] > *"))
          .map((el) => el.dataset.tabPane),
      );
      const orderedPanes = [...workspace.state.panes].sort((a, b) => {
        const aExists = populatedPanes.has(a.id);
        const bExists = populatedPanes.has(b.id);
        if (aExists !== bExists) return aExists ? -1 : 1;
        return a.id === workspace.state.focusedPaneId ? -1 : b.id === workspace.state.focusedPaneId ? 1 : 0;
      });
      // Before anything mounts, so a pane that does not show builds nothing.
      markNarrow();
      markHiddenPanes();
      orderedPanes.forEach((pane) => {
        const section = workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + pane.id + '"]');
        if (!section) return;
        section.classList.toggle("is-focused", pane.id === workspace.state.focusedPaneId);

        const inStrip = section.querySelector<HTMLElement>("[data-tab-strip]");
        const useTitlebar = chromeTabs && workspace.titlebarStrip && pane.id === workspace.state.focusedPaneId;
        if (useTitlebar) {
          workspace.titlebarStrip.dataset.chromePane = pane.id;
          workspace.strip.renderStrip(pane, workspace.titlebarStrip);
          if (inStrip) {
            inStrip.hidden = true;
            inStrip.replaceChildren();
          }
        } else if (inStrip) {
          inStrip.hidden = false;
          workspace.strip.renderStrip(pane, inStrip);
        }
        const tab = pane.tabs.find((item) => item.id === pane.activeTabId)!;
        const viewPlugin = tab ? null : pane.viewPlugin || "home";
        const frameKey = paneFrameKey(pane);
        const paneKey = tab ? workspace.ops.tabKey(tab) : "plugin:" + viewPlugin;
        const body = section.querySelector<HTMLElement>("[data-tab-pane-body]")!;
        // A tab whose record is gone shows why and the way out instead of its plugin's page (design README, shared part 7).
        const gone = Boolean(tab) && workspace.goneRecord(tab);
        const node = gone ? null : workspace.clones.resolvePaneNode(pane, body, tab, viewPlugin, frameKey!, paneKey, mountedNow);
        if (pane.id === workspace.state.focusedPaneId) focusedRoot = node;
        const shownPlugin = tab ? (tab.kind === "system" ? "" : tab.plugin) : viewPlugin;
        workspace.showRemoved(body, !node && !gone && shownPlugin && workspace.removedPlugin(shownPlugin) ? shownPlugin : null);
        workspace.showGone(body, gone ? tab : null, () => {
          workspace.places.closeTabBack(pane.id, tab.id);
          workspace.strip.focusActiveTab();
        });
        if (node) {
          const returning = node.parentElement === workspace.pool;
          const wasMountedHere = node.parentElement === body && !node.hidden;
          const prevPaneKey = node.dataset.paneKey || "";
          const prevView = node.dataset.paneView || "";
          const view = readView(pane.id, tab?.id);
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
          const plugin = shownPlugin && workspace.clones.ownerOf(node);
          if (plugin && !unchanged) {
            workspace.clones.mountObject(
              body,
              {
                plugin,
                surface: shownPlugin,
                itemId,
                view,
                placeKey: frameKey!,
                reason: intent === "restore" && !workspace.clones.mountedObjects.has(node) ? "initial" : intent,
              },
              node,
              defaults ? () => workspace.plugins.applyPluginDefault(viewPlugin!, node, intent) : workspace.plugins.selectItem,
            );
          } else if (!plugin) {
            if (node.parentElement !== body) body.append(node);
            if (frameKey) node.dataset.paneTab = frameKey;
            node.hidden = false;
            if (workspace.clones.isFramedSurface(shownPlugin!, node)) workspace.host.prepareSurface?.(node, "restore");
          }
          if (node.matches('[data-work-surface="home"][data-pane-clone]') && !workspace.clones.mountedHomeClones.has(node)) {
            const handle = workspace.host.mountHomeClone?.(node);
            if (handle) workspace.clones.mountedHomeClones.set(node, handle);
          }
          if (node.matches('[data-work-surface="materials"][data-pane-clone]') && !workspace.clones.mountedMaterialsClones.has(node)) {
            const handle = workspace.host.mountMaterialsClone?.(node);
            if (handle) workspace.clones.mountedMaterialsClones.set(node, handle);
          }
          if (!plugin && tab?.kind !== "system") {
            if (isClone && shownPlugin === "artifacts") {
              if (!tab || !unchanged) void workspace.clones.loadArtifactClone(node, itemId!);
            } else if (!unchanged) {
              if (defaults) workspace.plugins.applyPluginDefault(viewPlugin!, node, intent);
              else workspace.plugins.selectItem(node, itemId!, view!, intent);
            }
          }
          if (tab) {
            if (returning && shown === "tab:" + tab.id) workspace.restoreScroll(node);
            if (pane.id === workspace.state.focusedPaneId) workspace.surfaceShows.set(tab.plugin, "tab:" + tab.id);
          } else if (viewPlugin === "home") {
            if (returning) workspace.restoreScroll(node);
            workspace.clones.mountedHomeClones.get(node)?.sync?.();
          } else if (!isClone || viewPlugin !== "artifacts") {
            if (pane.id === workspace.state.focusedPaneId) workspace.surfaceShows.set(viewPlugin!, "page");
            if (returning && shown === "page") workspace.restoreScroll(node);
            if (defaults && !unchanged) {
              // First showing reopens the saved record. A walk through history chooses its own record.
              if (shown === undefined) workspace.plugins.reopenRecord(viewPlugin!);
              else if (!workspace.historyLock) workspace.plugins.forgetRecord(viewPlugin!);
            }
          }
        }
      });
      collectMounted().forEach((node) => {
        if (mountedNow.has(node) || node.parentElement === workspace.pool || node.parentElement === workspace.exclusiveEl) return;
        workspace.rememberScroll(node);
        const object = workspace.clones.mountedObjects.get(node);
        if (object) {
          object.setVisible(false);
        } else if (node.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]")) {
          node.hidden = true;
        } else if (node.hasAttribute("data-pane-clone")) {
          const ownerPane = paneById(node.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!);
          if (workspace.state.panes.length < 2 || !ownerPane || node.dataset.paneTab === paneFrameKey(ownerPane)) {
            workspace.clones.disposeClone(node);
          } else {
            node.hidden = true;
          }
        } else {
          node.hidden = true;
          delete node.dataset.paneTab;
          delete node.dataset.paneKey;
          workspace.pool.append(node);
        }
      });
      const treeSignature = JSON.stringify(workspace.state.layout.tree, (key, value) => (key === "ratio" ? undefined : value));
      if (workspace.panesEl.dataset.treeSignature !== treeSignature) {
        workspace.panesEl.querySelectorAll<HTMLElement>("[data-split-id]").forEach((node) => node.remove());
        const renderSashes = (tree?: LayoutNode | null) => {
          if (tree!.paneId) return;
          const split = document.createElement("div");
          split.className = "tab-split";
          split.dataset.splitId = tree!.id;
          split.dataset.direction = tree!.direction;
          const sash = document.createElement("div");
          sash.className = "tab-sash";
          sash.dataset.tabSash = tree!.id;
          sash.role = "separator";
          sash.tabIndex = 0;
          sash.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-panes.resize-split-panes"));
          sash.setAttribute("aria-orientation", tree!.direction === "row" ? "vertical" : "horizontal");
          const handle = document.createElement("span");
          handle.className = "tab-sash-handle";
          handle.setAttribute("aria-hidden", "true");
          handle.innerHTML = '<svg aria-hidden="true"><use href="#icon-grip"></use></svg>';
          sash.append(handle);
          split.append(sash);
          workspace.panesEl.append(split);
          tree!.children!.forEach(renderSashes);
        };
        renderSashes(workspace.state.layout.tree);
        workspace.panesEl.dataset.treeSignature = treeSignature;
      }
      layoutSplits();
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
  const landAtProjectRoot = () => {
    if (workspace.pluginRequestedOnLoad || workspace.currentWorkItemId) return;
    workspace.ops.landAtProjectRoot(workspace.state);
    apply();
    persist();
  };
  return {
    paneById,
    paneFrameKey,
    returningBody,
    apply,
    persist,
    readView,
    get focusedRoot() {
      return focusedRoot;
    },
    narrow,
    writeView,
    isCurrent,
    findSplit,
    layoutSplits,
    collectMounted,
    landAtProjectRoot,
  };
}

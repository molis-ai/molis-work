import { isCurrentTabWorkspace } from "../../tab-workspace-ops.js";
import { clampSplitRatio, focusedPaneBoxAfterDrop, layoutPaneBoxes, snapSplitRatio, splitDropEdge, splitRatioRange, splitTreeFits } from "../../tab-split-drop.js";
import { TAB_WORKSPACE_CLONES_PART } from "./pane-clones.js";

/** Panes of the work area: reconciling the panes with the state, mounting a tab's content, single-document CSS Grid split geometry, and saving the state. A part of TAB_WORKSPACE_FACTORY_SCRIPT, joined in place. */
export const TAB_WORKSPACE_PANES_PART = `  const isCurrent = (${isCurrentTabWorkspace.toString()});
  const clampSplitRatio = ${clampSplitRatio.toString()};
  const splitDropEdge = ${splitDropEdge.toString()};
  const splitRatioRange = ${splitRatioRange.toString()}, splitTreeFits = ${splitTreeFits.toString()}, snapSplitRatio = ${snapSplitRatio.toString()};
  const layoutPaneBoxes = ${layoutPaneBoxes.toString()};
  const focusedPaneBoxAfterDrop = ${focusedPaneBoxAfterDrop.toString()};
  const notifyParent = (type, payload = {}) => { if (embedded) parent.postMessage({ type, paneId: paneParams.get("workbenchPane"), ...payload }, location.origin); };
  const narrow = () => matchMedia("(max-width: 760px)").matches || root.hasAttribute("data-split-narrow");
  const paneById = (id) => state.panes.find((pane) => pane.id === id);
  const persist = () => {
    if (embedded) return;
    // This window's own place, for a language switch's reload (RELOAD_IN_PLACE_KEY): another window of the project writing the
    // shared layout (a settings window, a fresh window starting at home) does not move this one (总规范第 93 条).
    try { sessionStorage.setItem(windowStorageKey, JSON.stringify({ item: currentWorkItemId, state })); } catch { /* Ignore sessionStorage write failure. */ }
    try {
      if (currentWorkItemId) {
        const all = readItemLayouts();
        all[currentWorkItemId] = { state, ...(openingSource && { openingSource: true }), openRecords: { ...openRecords }, history: Object.fromEntries(tabHistory) };
        localStorage.setItem(itemsStorageKey, JSON.stringify(all));
      } else {
        localStorage.setItem(storageKey, JSON.stringify(state));
      }
      unsaved = false;
    } catch {
      if (!unsaved) showToast?.(globalThis.t.text("workbench.tab-workspace-panes.layout-could-not-be-saved-device-after-reload"), true);
      unsaved = true;
    }
  };
  const readView = (paneId, tabId) => ops.readView(state, paneId, tabId);
  const writeView = (paneId, view, tabId) => {
    if (!ops.writeView(state, paneId, view, tabId)) return false;
    apply();
    persist();
    return true;
  };
${TAB_WORKSPACE_CLONES_PART}
  const applyTabContent = (pane, tab, node) => {
    if (!tab || tab.kind === "system" || !node) return;
    const isClone = node.hasAttribute("data-pane-clone");
    const isSplit = state.panes.length > 1;
    const isFocused = pane.id === state.focusedPaneId;
    const page = pageClient?.(tab.plugin);
    if (page?.showTab) {
      // A plugin that draws its own tabs shows this one on its page, or on this pane's copy of it (102-1).
      page.showTab(tab, false, { node, isClone, isSplit, isFocused, paneId: pane.id });
      return;
    }
    if (isFocused) declareTab?.(tab);
    if (isClone && tab.plugin === "artifacts") {
      void loadArtifactClone(node, tab.kind === "item" ? tab.itemId : null);
      return;
    }
    if (isFramedSurface(tab.plugin, node)) {
      node.dataset.paneSearch = buildPaneSearch(pane, tab, null, isClone);
      host.prepareSurface?.(node, "restore");
    }
    selectItem(node, tab.kind === "item" ? tab.itemId : null, readView(pane.id, tab.id));
  };
  const mount = (pane, node) => {
    const body = panesEl.querySelector('[data-tab-pane="' + pane.id + '"] [data-tab-pane-body]');
    if (!body || !node) return;
    if (node.parentElement !== body) body.append(node);
    node.hidden = false;
  };
  const collectMounted = () => [
    ...pool.querySelectorAll(":scope > [data-work-surface], :scope > [data-surface-stage]"),
    ...panesEl.querySelectorAll("[data-tab-pane-body] > [data-work-surface], [data-tab-pane-body] > [data-surface-stage]"),
    ...document.querySelectorAll("[data-system-tab]"),
    ...(exclusiveEl ? [...exclusiveEl.children] : []),
  ];
  const findSplit = (node, id) => !node || node.paneId ? null : node.id === id ? node : findSplit(node.children[0], id) || findSplit(node.children[1], id);
  const gridStops = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const unique = [];
    for (const value of sorted) {
      if (!unique.length || Math.abs(value - unique[unique.length - 1]) > 0.001) unique.push(value);
    }
    return unique;
  };
  const gridStopIndex = (stops, value) => {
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
  const collectSplitLeaves = (node, box, leaves, stage) => {
    if (!node) return;
    if (node.paneId) {
      leaves.push({ paneId: node.paneId, x0: box.x, x1: box.x + box.w, y0: box.y, y1: box.y + box.h });
      return;
    }
    const length = (node.direction === "row" ? stage.width * box.w : stage.height * box.h) / 100;
    const bounds = splitRatioRange(node, length) || [0.15, 0.85];
    const ratio = Math.min(bounds[1], Math.max(bounds[0], clampSplitRatio(node.ratio)));
    const split = panesEl.querySelector('[data-split-id="' + node.id + '"]');
    if (split) {
      Object.assign(split.style, { left: box.x + "%", top: box.y + "%", width: box.w + "%", height: box.h + "%" });
      const sash = split.firstElementChild;
      sash.style.left = node.direction === "row" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
      sash.style.top = node.direction === "column" ? "calc(" + ratio * 100 + "% - " + TAB_SASH_HALF + "px)" : "0";
      sash.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
      sash.setAttribute("aria-valuemin", String(Math.round(bounds[0] * 100)));
      sash.setAttribute("aria-valuemax", String(Math.round(bounds[1] * 100)));
    }
    if (node.direction === "row") {
      collectSplitLeaves(node.children[0], { ...box, w: box.w * ratio }, leaves, stage);
      collectSplitLeaves(node.children[1], { ...box, x: box.x + box.w * ratio, w: box.w * (1 - ratio) }, leaves, stage);
    } else {
      collectSplitLeaves(node.children[0], { ...box, h: box.h * ratio }, leaves, stage);
      collectSplitLeaves(node.children[1], { ...box, y: box.y + box.h * ratio, h: box.h * (1 - ratio) }, leaves, stage);
    }
  };
  const syncSplitSizes = (node) => {
    const stage = panesEl.getBoundingClientRect();
    const leaves = [];
    collectSplitLeaves(node, { x: 0, y: 0, w: 100, h: 100 }, leaves, stage);
    if (!leaves.length) return;
    const xs = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.x0, leaf.x1])]);
    const ys = gridStops([0, 100, ...leaves.flatMap((leaf) => [leaf.y0, leaf.y1])]);
    panesEl.style.gridTemplateColumns = xs.slice(1).map((v, i) => "minmax(0, " + Math.max(0.01, v - xs[i]).toFixed(4) + "fr)").join(" ");
    panesEl.style.gridTemplateRows = ys.slice(1).map((v, i) => "minmax(0, " + Math.max(0.01, v - ys[i]).toFixed(4) + "fr)").join(" ");
    for (const leaf of leaves) {
      const pane = panesEl.querySelector('[data-tab-pane="' + leaf.paneId + '"]');
      if (!pane) continue;
      pane.style.gridColumn = (gridStopIndex(xs, leaf.x0) + 1) + " / " + (gridStopIndex(xs, leaf.x1) + 1);
      pane.style.gridRow = (gridStopIndex(ys, leaf.y0) + 1) + " / " + (gridStopIndex(ys, leaf.y1) + 1);
      pane.style.marginLeft = leaf.x0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginRight = leaf.x1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginTop = leaf.y0 > 0.01 ? TAB_SASH_INSET + "px" : "0";
      pane.style.marginBottom = leaf.y1 < 99.99 ? TAB_SASH_INSET + "px" : "0";
    }
  };
  // Splits that cannot all keep their panes' minimum size at this stage size take the narrow layout (VUX-24), not a squeeze.
  // 独看 (口径 2) lays the focused pane over the whole stage; the others keep their places, hidden (data-solo).
  const markNarrow = () => {
    const stage = panesEl.getBoundingClientRect();
    if (stage.width && stage.height) root.toggleAttribute("data-split-narrow", !state.solo && !splitTreeFits(state.layout.tree, stage.width, stage.height));
  };
  // Only the panes that show load their pages (SLIM-06): while the stage shows the focused pane alone (独看, the narrow
  // layout, a phone-width window), the others are [hidden], which the deferred client reads, so their plugin pages are not
  // built until they show. The same three conditions hide them in the stylesheet (styles/tab-workspace.ts).
  const markHiddenPanes = () => {
    const alone = document.body.classList.contains("immersive-workbench") && (narrow() || root.hasAttribute("data-solo"));
    panesEl.querySelectorAll(":scope > [data-tab-pane]").forEach((section) => {
      section.hidden = alone && section.dataset.tabPane !== state.focusedPaneId;
    });
  };
  // A phone-width window shows the focused pane alone too. The listener goes with the panes: the first change after they left the page removes it.
  const phoneWidth = matchMedia("(max-width: 760px)");
  const onPhoneWidth = () => {
    if (!panesEl.isConnected) { phoneWidth.removeEventListener("change", onPhoneWidth); return; }
    markHiddenPanes();
  };
  phoneWidth.addEventListener("change", onPhoneWidth);
  const layoutSplits = () => {
    syncSplitSizes(state.solo && !ops.soloSide(state) ? { paneId: state.solo.paneId } : state.layout.tree);
    markNarrow();
    markHiddenPanes();
  };
  const paneFrameKey = (pane) => {
    const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
    if (tab) return tab.kind === "system" ? null : tab.id;
    return pane.id + ":view";
  };
  const apply = () => {
    if (applying) { applyQueued = true; return; }
    applying = true;
    try {
    if (state.exclusive) {
      root.dataset.exclusive = state.exclusive;
      if (!embedded) document.title = coverLabel(state.exclusive) + " · Molis Work";
      if (!embedded && titlebarStrip) {
        // Covers hide the pane strips. Their name and close button belong in the titlebar.
        const coveredPane = ops.focused(state);
        titlebarStrip.hidden = false;
        titlebarStrip.dataset.chromePane = coveredPane.id;
        renderStrip(coveredPane, titlebarStrip);
      }
      const node = [...document.querySelectorAll('[data-work-surface="' + state.exclusive + '"]')]
        .find((candidate) => !candidate.closest("[data-surface-host]"));
      if (exclusiveEl) {
        exclusiveEl.hidden = false;
        [...exclusiveEl.children].forEach((child) => { if (child !== node) pool.append(child); });
        if (node) {
          exclusiveEl.append(node);
          node.hidden = false;
        }
      }
      ops.normalizeLayout(state);
      root.toggleAttribute("data-split", state.panes.length > 1);
      state.panes.forEach((pane) => {
        if (panesEl.querySelector('[data-tab-pane="' + pane.id + '"]')) return;
        const section = document.createElement("section");
        section.className = "tab-pane";
        section.dataset.tabPane = pane.id;
        section.innerHTML = paneMarkup();
        panesEl.append(section);
      });
      setWorkSurface(state.exclusive, false, false);
      return;
    }
    const wasExclusive = root.hasAttribute("data-exclusive");
    root.removeAttribute("data-exclusive");
    if (exclusiveEl) {
      exclusiveEl.hidden = true;
      [...exclusiveEl.children].forEach((child) => pool.append(child));
    }
    // However the cover went away (a tab, the Dock, history), its category column goes with it.
    leaveCoverDirectory();
    ops.normalizeLayout(state);
    // 独看 ends once the focus goes to another column or the right side opens (or, alone itself, collapses); the side it
    // collapsed comes back. The right side alone covers the main stage from the body (the side panel is outside the stage).
    if (state.solo) { ops.settleSolo(state, column === "side"); if (!state.solo) sidePane?.restore(); }
    root.toggleAttribute("data-solo", Boolean(state.solo) && !ops.soloSide(state));
    if (!embedded) {
      document.body.toggleAttribute("data-side-solo", ops.soloSide(state));
      // The right side alone says so at the end of its own strip, with the way back (the main strips draw theirs in renderStrip).
      let chip = document.querySelector("[data-side-solo-chip]");
      if (!ops.soloSide(state)) chip?.remove();
      else if (!chip) { chip = stripButton("tab-solo-chip side-solo-chip", "maximize", globalThis.t.text("workbench.tab-workspace-panes.one-pane-show-all"), { sideSoloChip: "" }); chip.addEventListener("click", () => { toggleSolo(); apply(); persist(); }); document.querySelector("[data-side-tabs]")?.before(chip); }
    }
    root.toggleAttribute("data-split", state.panes.length > 1);
    const chromeTabs = !embedded && state.panes.length < 2;
    if (titlebarStrip) {
      titlebarStrip.hidden = !chromeTabs;
      if (!chromeTabs) {
        titlebarStrip.replaceChildren();
        delete titlebarStrip.dataset.chromePane;
      }
    }
    const focusedTab = ops.activeTab(state);
    // A pane with no tab chosen and no plugin page shows the project home (§4.6.1, 口径 3): it is a place, not a tab.
    const focusedView = ops.focused(state)?.viewPlugin || (focusedTab ? null : "home");
    if (focusedTab && focusedTab.kind !== "system") {
      const surface = focusedTab.plugin;
      if (getSurface() !== surface) setWorkSurface(surface, false, false, "restore");
      if (!["settings", "project-settings"].includes(document.querySelector("[data-directory-pane]")?.dataset.desktopDirectory)) {
        setDirectory(directoryOf(focusedTab.plugin), false, false);
      }
      if (focusedTab.kind === "item" && !embedded && state.panes.length > 1) pageClient?.(focusedTab.plugin)?.focusItem?.(focusedTab.itemId);
      document.title = tabLabel(focusedTab) + " · Molis Work";
    } else if (focusedView) {
      const surface = focusedView;
      if (getSurface() !== surface) setWorkSurface(surface, false, false, "restore");
      if (!["settings", "project-settings"].includes(document.querySelector("[data-directory-pane]")?.dataset.desktopDirectory)) {
        setDirectory(directoryOf(focusedView), false, false);
      }
      const place = focusedView === "home" ? globalThis.t.text(personal ? "workbench.tab-workspace-panes.personal-home" : "workbench.tab-workspace-panes.project-home") : ops.pluginTitle(focusedView);
      document.title = [place, focusedView === "home" && !personal && document.body.dataset.projectTitle, "Molis Work"].filter(Boolean).join(" · ");
    }
    // Surfaces stay where they are while they keep showing: moving a node out and back drops its scroll and focus.
    // Hidden isolated pages stay attached: reparenting an iframe reloads its browsing context.
    const mountedNow = new Set();

    const removedCanonicalIds = new Set();
    panesEl.querySelectorAll("[data-tab-pane]").forEach((section) => {
      if (state.panes.some((pane) => pane.id === section.dataset.tabPane)) return;
      section.querySelectorAll(":scope > [data-tab-pane-body] > [data-pane-clone]").forEach((child) => disposeClone(child));
      section.querySelectorAll(":scope > [data-tab-pane-body] > :not([data-pane-clone])").forEach((child) => {
        if (child.matches('[data-work-surface="home"]')) {
          child.hidden = true;
          delete child.dataset.paneTab;
          delete child.dataset.paneKey;
          pool.append(child);
          return;
        }
        if (!child.querySelector(":scope > iframe[data-plugin-frame]")) {
          child.hidden = true;
          delete child.dataset.paneTab;
          delete child.dataset.paneKey;
          pool.append(child);
        } else if (child.dataset.workSurface) {
          removedCanonicalIds.add(child.dataset.workSurface);
        }
      });
      section.remove();
    });
    promoteSurvivingClones(removedCanonicalIds);
    prunePaneClones();
    // Create missing pane sections in state.panes order so DOM/Tab order stays stable across reloads,
    // then mount surfaces for already-populated panes first so splitting never steals a live surface.
    const populatedPanes = new Set(
      [...panesEl.querySelectorAll("[data-tab-pane]")]
        .filter((el) => el.querySelector("[data-tab-pane-body] > *"))
        .map((el) => el.dataset.tabPane),
    );
    state.panes.forEach((pane) => {
      if (panesEl.querySelector('[data-tab-pane="' + pane.id + '"]')) return;
      const section = document.createElement("section");
      section.className = "tab-pane";
      section.dataset.tabPane = pane.id;
      section.innerHTML = paneMarkup();
      panesEl.append(section);
    });
    const orderedPanes = [...state.panes].sort((a, b) => {
      const aExists = populatedPanes.has(a.id);
      const bExists = populatedPanes.has(b.id);
      if (aExists !== bExists) return aExists ? -1 : 1;
      return a.id === state.focusedPaneId ? -1 : b.id === state.focusedPaneId ? 1 : 0;
    });
    // Before anything mounts, so a pane that does not show builds nothing.
    markNarrow();
    markHiddenPanes();
    orderedPanes.forEach((pane) => {
      const section = panesEl.querySelector('[data-tab-pane="' + pane.id + '"]');
      if (!section) return;
      section.classList.toggle("is-focused", pane.id === state.focusedPaneId);

      const closePane = section.querySelector("[data-tab-pane-close]");
      if (closePane) closePane.hidden = state.panes.length < 2;
      const inStrip = section.querySelector("[data-tab-strip]");
      const useTitlebar = chromeTabs && titlebarStrip && pane.id === state.focusedPaneId;
      if (useTitlebar) {
        titlebarStrip.dataset.chromePane = pane.id;
        renderStrip(pane, titlebarStrip);
        if (inStrip) {
          inStrip.hidden = true;
          inStrip.replaceChildren();
        }
      } else if (inStrip) {
        inStrip.hidden = false;
        renderStrip(pane, inStrip);
      }
      const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
      const viewPlugin = tab ? null : pane.viewPlugin || "home";
      const frameKey = paneFrameKey(pane);
      const paneKey = tab ? ops.tabKey(tab) : "plugin:" + viewPlugin;
      const body = section.querySelector("[data-tab-pane-body]");
      // A tab whose record is gone shows why and the way out instead of its plugin's page (design README, shared part 7).
      const gone = Boolean(tab) && goneRecord(tab);
      const node = gone ? null : resolvePaneNode(pane, body, tab, viewPlugin, frameKey, paneKey, mountedNow);
      const shownPlugin = tab ? (tab.kind === "system" ? "" : tab.plugin) : viewPlugin;
      showRemoved(pane, !node && !gone && shownPlugin && removedPlugin(shownPlugin) ? shownPlugin : null);
      showGone(pane, gone ? tab : null);
      if (node) {
        const returning = node.parentElement === pool;
        const wasMountedHere = node.parentElement === body && !node.hidden;
        const prevPaneKey = node.dataset.paneKey || "";
        const prevView = node.dataset.paneView || "";
        const nextView = readView(pane.id, tab?.id) || "";
        const unchanged = !wasExclusive && wasMountedHere && prevPaneKey === paneKey && prevView === nextView && !(tab?.kind === "item" && node.dataset.expanded === "false");
        mount(pane, node);
        if (frameKey) node.dataset.paneTab = frameKey;
        node.dataset.paneKey = paneKey;
        node.dataset.paneView = nextView;
        if (node.hasAttribute("data-pane-clone")) paneCloneRetention.show(node, shownPlugin, nextView);
        mountedNow.add(node);
        if (node.matches('[data-work-surface="home"][data-pane-clone]') && !mountedHomeClones.has(node)) {
          const handle = host.mountHomeClone?.(node);
          if (handle) mountedHomeClones.set(node, handle);
        }
        if (node.matches('[data-work-surface="materials"][data-pane-clone]') && !mountedMaterialsClones.has(node)) {
          const handle = host.mountMaterialsClone?.(node);
          if (handle) mountedMaterialsClones.set(node, handle);
        }
        if (tab) {
          if (!unchanged || pageClient?.(tab.plugin)?.showTab) applyTabContent(pane, tab, node);
          else if (pane.id === state.focusedPaneId) declareTab?.(tab);
          if (returning && surfaceShows.get(tab.plugin) === "tab:" + tab.id) restoreScroll(node);
          if (pane.id === state.focusedPaneId) surfaceShows.set(tab.plugin, "tab:" + tab.id);
        } else if (viewPlugin === "home") {
          if (pane.id === state.focusedPaneId) declareTab?.(null);
          if (returning) restoreScroll(node);
          mountedHomeClones.get(node)?.sync?.();
          if (!unchanged) selectItem(node, null, readView(pane.id));
        } else {
          const isClone = node.hasAttribute("data-pane-clone");
          if (isFramedSurface(viewPlugin, node)) {
            node.dataset.paneSearch = buildPaneSearch(pane, null, viewPlugin, isClone);
            host.prepareSurface?.(node, "restore");
          }
          const viewPage = pageClient?.(viewPlugin);
          if (isClone && viewPage?.showPaneView) {
            viewPage.showPaneView(node);
          } else if (isClone && viewPlugin === "artifacts") {
            void loadArtifactClone(node, null);
          } else {
            // A plugin page keeps what was open in it. It goes back to its list only after showing one of its tabs,
            // whose item is not the page's, or when asked to (the plugin tab, the plugin's own back).
            const shown = surfaceShows.get(viewPlugin);
            if (pane.id === state.focusedPaneId) surfaceShows.set(viewPlugin, "page");
            if (shown === "page") { if (returning) restoreScroll(node); }
            else if (!isClone && !unchanged) {
              applyPluginDefault(viewPlugin, node);
              // First showing since the page loaded: reopen what was open before the reload.
              // A walk through history decides the record itself; otherwise returning from a tab shows the list.
              if (shown === undefined) reopenRecord(viewPlugin); else if (!historyLock) forgetRecord(viewPlugin);
            }
            if (!unchanged) selectItem(node, null, readView(pane.id));
          }
        }
      }
    });
    collectMounted().forEach((node) => {
      if (mountedNow.has(node) || node.parentElement === pool) return;
      rememberScroll(node);
      if (node.querySelector("iframe[data-plugin-frame]")) {
        node.hidden = true;
      } else if (node.hasAttribute("data-pane-clone")) {
        const ownerPane = paneById(node.closest("[data-tab-pane]")?.dataset.tabPane);
        if (state.panes.length < 2 || !ownerPane || node.dataset.paneTab === paneFrameKey(ownerPane)) {
          disposeClone(node);
        } else {
          node.hidden = true;
        }
      } else {
        node.hidden = true;
        delete node.dataset.paneTab;
        delete node.dataset.paneKey;
        pool.append(node);
      }
    });
    const treeSignature = JSON.stringify(state.layout.tree, (key, value) => key === "ratio" ? undefined : value);
    if (panesEl.dataset.treeSignature !== treeSignature) {
      panesEl.querySelectorAll("[data-split-id]").forEach((node) => node.remove());
      const renderSashes = (tree) => {
        if (tree.paneId) return;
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
        tree.children.forEach(renderSashes);
      };
      renderSashes(state.layout.tree);
      panesEl.dataset.treeSignature = treeSignature;
    }
    layoutSplits();
    if (embedded) setMobileView("document");
    } finally {
      applying = false;
      rememberTab(ops.focused(state));
      announcePlace();
      systemTabs.sync();
      if (!embedded) markFocus();
      persistHistory();
      syncHistoryButtons();
      markCoverOpeners();
      if (applyQueued) {
        applyQueued = false;
        apply();
      }
    }
  };
  const landAtProjectRoot = () => {
    if (pluginRequestedOnLoad || currentWorkItemId) return;
    ops.landAtProjectRoot(state);
    apply();
    persist();
  };`;

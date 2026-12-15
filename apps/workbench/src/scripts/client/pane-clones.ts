/**
 * Single-document multi-pane surface cloning and template management (102-1).
 * Keeps live Layer 2 plugin iframes (`iframe[data-plugin-frame]`) attached to their owning `[data-tab-pane-body]`
 * without reparenting, while letting 2+ CSS Grid split panes host independent instances of framed plugins,
 * plugins that draw their own pages (their page client's paneRoot and paneTemplates), Home, and Artifacts in one top workbench document.
 * Joined inside TAB_WORKSPACE_FACTORY_SCRIPT.
 */
export const TAB_WORKSPACE_CLONES_PART = `  const surfaceTemplates = new Map();
  const mountedObjects = new WeakMap();
  const targetedOpenings = new WeakSet();
  // Startup may finish on either side of frame ready. Its empty restore belongs only to
  // this opening, and cannot clear a selection or record already requested for it.
  document.addEventListener("molis-work:select-item", event => {
    const opening = mountedObjects.get(event.target);
    if (!opening) return;
    const detail = event.detail;
    if (detail?.itemId || detail?.view || detail?.panel) targetedOpenings.add(opening);
    else if (detail?.intent === "restore" && targetedOpenings.has(opening)) event.stopImmediatePropagation();
  }, true);
  const mountedHomeClones = new WeakMap();
  const mountedMaterialsClones = new WeakMap();
  const artifactCloneRequests = new WeakMap();
  const RUNTIME_SURFACE_ATTRS = ["data-ui-client-state", "data-plugin-page", "data-expanded", "data-assistant-context", "data-preview-tab", "data-preview-view", "data-pane-tab", "data-pane-key", "data-pane-view", "data-pane-search", "data-pane-clone", "aria-busy"];
  const stripDuplicateIds = (rootNode) => {
    if (rootNode.id) rootNode.removeAttribute("id");
    rootNode.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  };
  const makeFramedTemplate = (surface) => {
    const clone = surface.cloneNode(false);
    stripDuplicateIds(clone);
    RUNTIME_SURFACE_ATTRS.forEach((attr) => clone.removeAttribute(attr));
    clone.hidden = true;
    clone.inert = false;
    clone.setAttribute("data-deferred-surface", "");
    surface.querySelectorAll(":scope > script[data-plugin-document], :scope > script[data-plugin-help], :scope > template[data-deferred-content]").forEach((child) => {
      clone.append(child.cloneNode(true));
    });
    return clone;
  };
  const makeStaticTemplate = (surface, id) => {
    const copy = surface.cloneNode(true);
    stripDuplicateIds(copy);
    RUNTIME_SURFACE_ATTRS.forEach((attr) => copy.removeAttribute(attr));
    if (id === "home") {
      copy.querySelectorAll("[data-home-groups], [data-home-status], [data-home-margin], [data-home-version]").forEach((el) => el.replaceChildren());
    } else if (id === "materials") {
      copy.querySelectorAll("[data-materials-stage-body], [data-materials-stage-title], [data-materials-stage-meta], [data-stage-materials-held], [data-stage-materials-problem]").forEach((el) => el.replaceChildren());
    } else if (id === "artifacts") {
      copy.querySelectorAll("[data-artifact-directory], [data-artifact-detail]").forEach((el) => {
        delete el.dataset.artifactFragmentPath;
        el.replaceChildren();
      });
    }
    copy.hidden = true;
    return copy;
  };
  const stopArtifactClone = node => {
    artifactCloneRequests.get(node)?.abort();
    artifactCloneRequests.delete(node);
  };
  const disposeClone = (node) => {
    if (!node) return;
    const object = mountedObjects.get(node);
    if (object) { object.dispose(); return; }
    mountedHomeClones.get(node)?.dispose?.();
    mountedHomeClones.delete(node);
    mountedMaterialsClones.get(node)?.dispose?.();
    mountedMaterialsClones.delete(node);
    stopArtifactClone(node);
    node.remove();
  };
  const syncHomeClones = () => {
    panesEl.querySelectorAll('[data-work-surface="home"][data-pane-clone]').forEach((node) => {
      mountedHomeClones.get(node)?.sync?.();
    });
  };
  const captureSurfaceTemplates = () => {
    document.querySelectorAll("[data-work-surface]:not([data-pane-clone])").forEach((surface) => {
      if (surface.closest("[data-surface-host]")) return;
      const id = surface.dataset.workSurface;
      if (!id) return;
      const framed = surface.hasAttribute("data-deferred-surface") || surface.dataset.pluginClient || surface.dataset.installedPlugin || surface.querySelector("iframe[data-plugin-frame]");
      if (framed) {
        if (surfaceTemplates.has(id)) return;
        surfaceTemplates.set(id, makeFramedTemplate(surface));
      } else if (!surfaceTemplates.has(id) && (id === "home" || id === "artifacts" || id === "materials")) {
        surfaceTemplates.set(id, makeStaticTemplate(surface, id));
      }
    });
  };
  captureSurfaceTemplates();
  // Only the grid supplies an existing root. Other placements get a fresh declaration, never a
  // live page, a source frame's grant or its port. The Host owns the root and the handle.
  const ownerOf = node => node.dataset.installedPlugin || node.dataset.pluginOwner || node.dataset.pluginClient;
  const mountObject = (container, { plugin, surface, itemId, view, placeKey, reason, record }, selected, select = selectItem) => {
    const node = selected || surfaceTemplates.get(surface)?.cloneNode(true);
    const artifact = !selected && surface === "artifacts" && container.dataset.pluginEmbedded === surface && node?.hasAttribute("data-artifact-stage-shell");
    if (!node || !container.isConnected || !plugin || !placeKey || node.dataset.workSurface !== surface
      || (artifact ? "system.artifacts" : ownerOf(node)) !== plugin) {
      throw new Error("Object view unavailable");
    }
    if (!selected) {
      node.dataset.surfaceHost = "";
      node.dataset.paneClone = "true";
    }
    if (node.parentElement !== container) container.append(node);
    node.dataset.paneTab = placeKey;
    node.hidden = false;
    const current = () => mountedObjects.get(node) === handle;
    const intent = reason === "open" ? "open" : "restore";
    let client, finish;
    const handle = {
      root: node,
      ready: new Promise(resolve => { finish = resolve; }),
      setVisible(shown) { if (current()) node.hidden = !shown; },
      dispose() {
        if (!current()) return;
        mountedObjects.delete(node);
        finish(false); // A closed view does not wait for a shared script still in flight.
        if (artifact) stopArtifactClone(node);
        client?.dispose();
        node.remove();
      },
    };
    mountedObjects.set(node, handle);
    if (artifact) {
      // A version embedded in a page uses the same project fragment and cancellation as a split pane.
      loadArtifactClone(node, "/artifacts/versions/" + encodeURIComponent(itemId)).then(shown => finish(Boolean(shown)));
      return handle;
    }
    host.prepareSurface(node, { intent, mountObject }).then(mounted => {
      if (mounted?.alive && current()) client = mounted;
      finish(Boolean(client));
    });
    select(node, itemId ?? null, view, intent);
    if (record && document.dispatchEvent(new CustomEvent("molis-work:open-record", {
      cancelable: true, detail: { ...record, surface, root: node }
    }))) record.reply(false);
    return handle;
  };
  const isFramedSurface = (plugin, canonical) => Boolean(
    plugin
    && plugin !== "home"
    && plugin !== "artifacts"
    && plugin !== "materials"
    && (canonical?.hasAttribute("data-deferred-surface")
      || canonical?.dataset.pluginClient
      || canonical?.dataset.installedPlugin
      || canonical?.querySelector("iframe[data-plugin-frame]")
      || surfaceTemplates.has(plugin)),
  );
  const buildPaneSearch = (pane, tab, viewPlugin, isClone = false) => {
    const params = new URLSearchParams(isClone ? "" : location.search);
    params.set("workbenchPane", pane.id);
    params.set("panePlugin", tab?.plugin || viewPlugin || "home");
    if (isClone || embedded) params.set("paneClone", "1");
    else params.delete("paneClone");
    if (tab?.kind === "item" && tab.itemId) params.set("paneItem", tab.itemId);
    else params.delete("paneItem");
    const view = readView(pane.id, tab?.id);
    if (view !== undefined) params.set("paneView", view);
    else params.delete("paneView");
    return "?" + params.toString();
  };
  const dropRemovedTemplates = (gone) => {
    if (!Array.isArray(gone) || !gone.length) return;
    const removed = new Set(gone);
    surfaceTemplates.forEach((tpl, id) => {
      if (removed.has(id) || removed.has(ownerOf(tpl))) {
        surfaceTemplates.delete(id);
      }
    });
    document.querySelectorAll("[data-work-surface][data-pane-clone]").forEach((el) => {
      const id = el.dataset.workSurface;
      if (removed.has(id) || removed.has(ownerOf(el))) {
        disposeClone(el);
      }
    });
  };
  const promoteSurvivingClones = (removedCanonicalIds) => {
    const livePlugins = new Set();
    document.querySelectorAll("[data-work-surface]:not([data-pane-clone])").forEach((el) => {
      if (!el.closest("[data-surface-host]") && el.dataset.workSurface) livePlugins.add(el.dataset.workSurface);
    });
    panesEl.querySelectorAll("[data-work-surface][data-pane-clone]:not([data-surface-host])").forEach((el) => {
      const id = el.dataset.workSurface;
      if (id && !livePlugins.has(id) && !removedPlugin(id)) {
        el.removeAttribute("data-pane-clone");
        livePlugins.add(id);
      }
    });
    if (removedCanonicalIds?.size) {
      removedCanonicalIds.forEach((id) => {
        if (id.startsWith("__") || livePlugins.has(id) || removedPlugin(id)) return;
        const tpl = surfaceTemplates.get(id);
        if (!tpl) return;
        const restored = tpl.cloneNode(true);
        restored.hidden = true;
        pool.append(restored);
        livePlugins.add(id);
      });
    }
  };
  // Decision 88 / D17: hidden open-tab clones are never evicted on a frame-count cap; only closed tabs are disposed.
  function prunePaneClones(removedCanonicalIds) {
    panesEl.querySelectorAll("[data-tab-pane]").forEach((section) => {
      const pane = paneById(section.dataset.tabPane);
      const activeKey = pane ? paneFrameKey(pane) : null;
      const activeTab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
      const activePaneKey = pane ? (activeTab ? ops.tabKey(activeTab) : "plugin:" + (pane.viewPlugin || "home")) : null;
      const body = section.querySelector("[data-tab-pane-body]");
      if (!pane || !body) return;
      [...body.children].forEach((node) => {
        const clone = node.hasAttribute("data-pane-clone");
        if (!clone && !mountedObjects.has(node)) return;
        const tabKey = node.dataset.paneTab;
        const isViewClone = tabKey === pane.id + ":view";
        const isActive = Boolean(tabKey && tabKey === activeKey && (!isViewClone || node.dataset.paneKey === activePaneKey));
        const kept = isActive || Boolean(tabKey && (pane.tabs.some((item) => item.id === tabKey) || isViewClone));
        if (!kept) {
          if (!clone) removedCanonicalIds.add(node.dataset.workSurface);
          disposeClone(node);
        }
      });
    });
  }
  document.addEventListener("molis-work:refresh-artifact-pane", event => {
    const detail = event.target, surface = detail.closest?.("[data-pane-clone]");
    const path = detail.dataset.artifactFragmentPath;
    if (surface && path && detail === surface.querySelector("[data-artifact-detail]")) void loadArtifactClone(surface, path, true);
  });
  const loadArtifactClone = async (surface, itemId, refresh = false) => {
    const routeFn = typeof host.route === "function" ? host.route : (p) => p;
    const base = routeFn("/artifacts");
    const raw = itemId || base;
    const path = !raw.startsWith(base) && raw.startsWith("/artifacts") ? routeFn(raw) : raw;
    const detail = surface.querySelector("[data-artifact-detail]");
    const directory = surface.querySelector("[data-artifact-directory]");
    if (!detail || !directory) return;
    if (!refresh && detail.dataset.artifactFragmentPath === path) return;
    delete detail.dataset.artifactFragmentPath;
    artifactCloneRequests.get(surface)?.abort();
    const controller = new AbortController();
    artifactCloneRequests.set(surface, controller);
    try {
      const html = await molisWorkRequest(path, {
        as: "text",
        accept: [404],
        headers: { "x-molis-work-fragment": "artifact-workbench" },
        signal: controller.signal,
      });
      if (artifactCloneRequests.get(surface) !== controller || !surface.isConnected) return;
      const tpl = document.createElement("template");
      tpl.innerHTML = html;
      const nextDir = tpl.content.querySelector("[data-artifact-directory]");
      const nextDetail = tpl.content.querySelector("[data-artifact-detail]");
      if (surface.parentElement?.hasAttribute("data-plugin-embedded")) {
        directory.hidden = true;
        nextDetail?.querySelector("[data-artifact-collapse]")?.remove();
      } else if (nextDir) { directory.replaceChildren(...nextDir.childNodes); stripDuplicateIds(directory); }
      if (nextDetail) { detail.replaceChildren(...nextDetail.childNodes); stripDuplicateIds(detail); }
      detail.dataset.artifactFragmentPath = path;
      const selected = Boolean(detail.querySelector("[data-artifact-id]"));
      const shellNode = surface.querySelector("[data-artifact-stage-shell]") || surface;
      shellNode.setAttribute("data-expanded", String(selected));
      if (detail.parentElement) detail.parentElement.hidden = !selected;
      return selected;
    } catch { /* Ignore aborted or unreachable artifact fragment load in secondary pane. */ }
  };
  const resolvePaneNode = (pane, body, tab, viewPlugin, frameKey, paneKey, claimed) => {
    if (tab?.kind === "system") return systemTabs.root(tab);
    const plugin = tab ? tab.plugin : viewPlugin;
    if (!plugin) return null;
    const canonical = findTopLevelSurface(plugin);
    if (isFramedSurface(plugin, canonical)) {
      const existing = body && (
        [...body.children].find((el) => el.dataset.workSurface === plugin && el.dataset.paneTab === frameKey && !claimed.has(el))
        || (state.panes.length < 2 ? [...body.children].find((el) => el.dataset.workSurface === plugin && !claimed.has(el)) : null)
      );
      if (existing) return existing;
      const canonicalHasLiveFrame = Boolean(canonical?.querySelector("iframe[data-plugin-frame]") || canonical?.dataset.uiClientState === "loading");
      const canonicalInOtherPane = Boolean(canonical && canonical.parentElement !== pool && canonical.parentElement !== body && canonical.closest("[data-tab-pane]"));
      const canonicalInThisPaneOtherTab = Boolean(canonical && canonical.parentElement === body && canonical.dataset.paneTab && canonical.dataset.paneTab !== frameKey
        && (pane.tabs.some((item) => item.id === canonical.dataset.paneTab) || canonical.dataset.paneTab === pane.id + ":view"));
      if (canonical && !claimed.has(canonical) && (!canonicalHasLiveFrame || canonical.parentElement === body) && !canonicalInOtherPane && !canonicalInThisPaneOtherTab) {
        return canonical;
      }
      const tpl = surfaceTemplates.get(plugin) || (canonical ? makeFramedTemplate(canonical) : null);
      if (!tpl) return canonical;
      const clone = tpl.cloneNode(true);
      clone.setAttribute("data-pane-clone", "true");
      clone.dataset.paneTab = frameKey || "";
      clone.dataset.paneKey = paneKey;
      return clone;
    }
    if (canonical && !claimed.has(canonical) && (canonical.parentElement === body || state.panes.length < 2)) {
      return canonical;
    }
    const existing = body && [...body.children].find((el) => el.dataset.workSurface === plugin && !claimed.has(el));
    if (existing) return existing;
    if (canonical && !claimed.has(canonical) && (canonical.parentElement === pool || !canonical.closest("[data-tab-pane]"))) {
      return canonical;
    }
    const tpl = surfaceTemplates.get(plugin);
    if (!tpl) return canonical;
    const clone = tpl.cloneNode(true);
    clone.setAttribute("data-pane-clone", "true");
    clone.dataset.paneTab = frameKey || "";
    clone.dataset.paneKey = paneKey;
    return clone;
  };`;

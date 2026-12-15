
/** Plugin pages and the records on them: which surface a plugin shows, opening a plugin, a record or an item (here or beside), and closing an item. A part of TAB_WORKSPACE_FACTORY_SCRIPT, joined in place. */
export const TAB_WORKSPACE_PLUGINS_PART = `  // A plugin whose page lives in settings (it marks the page it renders here) is not a place a pane can show.
  const settingsPageOf = (plugin) => plugin && !placeOf(plugin) && document.querySelector('[data-settings-page="' + CSS.escape(plugin) + '"]') ? plugin : "";
  const removeSettingsPages = () => {
    for (const pane of state.panes || []) {
      if (settingsPageOf(pane.viewPlugin)) pane.viewPlugin = null;
      pane.tabs = (pane.tabs || []).filter((tab) => !settingsPageOf(tab.plugin));
      if (pane.activeTabId && !pane.tabs.some((tab) => tab.id === pane.activeTabId)) pane.activeTabId = pane.tabs[0]?.id || null;
    }
    ops.normalizeLayout(state);
  };
  const directoryOf = (plugin) => {
      if (plugin === "home" || plugin === "market") return "root"; const directory = plugin;
      return document.querySelector('[data-directory-panel="' + directory + '"]') ? directory : "root";
    };
  const findTopLevelSurface = (plugin) => {
    // A surface held inside another plugin's stage, or a pane's copy, is not the plugin's own page.
    const candidates = [...document.querySelectorAll('[data-work-surface="' + plugin + '"]')].filter((node) => !node.closest("[data-surface-host]"));
    return candidates.find((node) => !node.hasAttribute("data-pane-clone")) || candidates[0] || null;
  };
  const paneSurface = (pane, plugin) => {
    if (!pane || !plugin) return findTopLevelSurface(plugin);
    const body = panesEl.querySelector('[data-tab-pane="' + pane.id + '"] [data-tab-pane-body]');
    if (!body) return findTopLevelSurface(plugin);
    const key = paneFrameKey(pane);
    const list = [...body.children].filter((node) => node.dataset.workSurface === plugin);
    return list.find((node) => !node.hidden) || (key && list.find((node) => node.dataset.paneTab === key)) || list[0] || findTopLevelSurface(plugin);
  };
  const topLevelSurface = plugin => { const surface = findTopLevelSurface(plugin); host.prepareSurface?.(surface, "restore"); return surface; };
  const titleForItem = (plugin, itemId, fallback) => {
    const row = ((spec) => spec && safeQueryAll(document, spec[1]).find((el) => el.dataset[spec[2]] === itemId))(recordRowOf(plugin));
    return row?.getAttribute("data-frame-asset-title") || row?.querySelector("strong")?.textContent?.trim() || fallback || itemId;
  };
  const selectItem = (surface, itemId, view, intent = "restore", panel) => {
    if (!surface) return;
    const last = lastSelection.get(surface), now = Date.now(), paneTab = surface.dataset.paneTab;
    if (last && last.paneTab === paneTab && last.itemId === itemId && last.view === view && intent === "restore" && now - last.at < 250 && (itemId || surface.getAttribute("data-expanded") !== "true")) return;
    const preview = surface.querySelector(':scope > [data-own-surface-preview]:not([hidden])');
    if (preview && intent === "restore" && surface.dataset.previewView === (view || "")) {
      const pane = paneById(surface.closest('[data-tab-pane]')?.dataset.tabPane);
      const tab = pane && (pane.tabs.find(tab => tab.id === pane.activeTabId) || pane.tabs.find(tab => tab.kind === "plugin" && tab.plugin === pane.viewPlugin));
      if (tab?.id === surface.dataset.previewTab) { preview.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { view, intent } })); return; }
    }
    if (preview) { preview.hidden = true; delete surface.dataset.previewTab; delete surface.dataset.previewView; const frame = surface.querySelector(':scope > iframe[data-plugin-frame]'); if (frame) frame.hidden = false; }
    lastSelection.set(surface, { paneTab, itemId, view, at: now });
    surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, view, intent, panel } }));
  };
  let openingPluginIntent = null;
  const applyPluginDefault = (plugin, targetSurface, intent = "restore") => {
    if (!plugin) return;
    shellCollapse.add(plugin);
    queueMicrotask(() => shellCollapse.delete(plugin));
    selectItem(targetSurface || topLevelSurface(plugin), null, readView(ops.focused(state).id), intent);
    collapsePluginStage(plugin);
  };
  const forgetRecord = (plugin) => {
    if (!plugin || !openRecords[plugin]) return false;
    delete openRecords[plugin];
    saveRecords();
    return true;
  };
  const resetPluginPage = (plugin) => {
    if (!plugin) return;
    // A reopen still waiting for the list must not undo the person's choice of the list.
    cancelRecordJump?.();
    const had = forgetRecord(plugin);
    applyPluginDefault(plugin, undefined, "reset");
    surfaceShows.set(plugin, "page");
    if (had) notePlace();
  };
  /* What is already open opens where it is (recall, PFG-24; §4.6.2 口径 8): every way of opening (the Dock, ＋, the switcher, a
     link) ends here. Another pane holding it takes the focus, or the right side shows it, and the person hears where it went.
     Answers true when the right side took it, so the caller opens nothing more. */
  const recall = (plugin, itemId) => {
    const at = ops.locate(state, plugin, itemId);
    if (!at || at.paneId === ops.focused(state).id) return false;
    showToast?.(globalThis.t.text(at.side ? "workbench.tab-workspace-plugins.already-open-right-went-there" : "workbench.tab-workspace-plugins.already-open-another-pane-went-there"));
    if (at.side) { column = "side"; sidePane?.open(at.side); return true; }
    state.focusedPaneId = at.paneId; column = "main";
    return false;
  };
  const sideRoot = id => document.querySelector('#side-panel [data-side-pane-tab="' + CSS.escape(id) + '"] > [data-work-surface]');
  const recordRoot = () => {
    if (state.exclusive) return null;
    const side = sideColumn() && ops.sideActive(state);
    return side?.kind === "pane" ? sideRoot(side.id) : focusedRoot;
  };
  // Move a live tab before apply() prunes the old pane. A background tab without a root
  // and a tab restored on reload both use the same declaration and selection as the grid.
  const showSideObject = (body, tab, shown) => {
    let node = body.querySelector(":scope > [data-work-surface]");
    const gone = goneRecord(tab), removed = removedPlugin(tab.plugin);
    showGone(body, gone ? tab : null, () => sidePane.close(tab.id));
    showRemoved(body, !gone && removed ? tab.plugin : null);
    if (gone || removed) { disposeClone(node); return; }
    if (node) {
      const object = mountedObjects.get(node);
      if (object) object.setVisible(shown); else node.hidden = !shown;
      return;
    }
    if (!shown) return;
    const surface = tab.plugin, template = surfaceTemplates.get(surface);
    if (!template) return;
    const plugin = ownerOf(template);
    if (plugin) {
      const selected = panesEl.querySelector('[data-tab-pane-body] > [data-pane-tab="' + CSS.escape(tab.id) + '"]');
      const object = mountObject(body, { plugin, surface, itemId: tab.item, view: tab.view, placeKey: tab.id, reason: "initial" }, selected);
      node = object.root;
      if (!node.hasAttribute("data-pane-clone")) {
        node.dataset.paneClone = "true";
        promoteSurvivingClones(new Set([surface]));
      }
    } else {
      // Host-drawn surfaces have no plugin grant. Use the grid's own clone clients.
      node = template.cloneNode(true);
      node.dataset.paneClone = "true";
      node.dataset.paneTab = tab.id;
      node.hidden = false;
      body.append(node);
      if (surface === "materials") mountedMaterialsClones.set(node, host.mountMaterialsClone(node));
      if (surface === "artifacts") void loadArtifactClone(node, tab.item);
      else {
        if (node.hasAttribute("data-deferred-surface")) host.prepareSurface(node, "restore");
        selectItem(node, tab.item ?? null, tab.view);
      }
    }
    node.dataset.paneKey = tab.item ? ops.tabKey({ kind: "item", plugin: surface, itemId: tab.item }) : "plugin:" + surface;
    node.dataset.paneView = tab.view || "";
  };
  const moveToSide = (paneId, tabId) => {
    const moved = ops.moveToSide(state, paneId, tabId);
    if (!moved) return;
    column = "side";
    sidePane.open(moved.itemId);
    apply(); persist();
    sideRoot(moved.id)?.dispatchEvent(new Event("molis-work:focus-object"));
  };
  const moveToMain = (tabId) => {
    const tab = ops.moveToMain(state, tabId);
    if (!tab) return;
    const node = tab.id === tabId && sideRoot(tabId);
    const body = panesEl.querySelector('[data-tab-pane="' + state.focusedPaneId + '"] [data-tab-pane-body]');
    if (node && body && mountedObjects.has(node)) {
      delete node.dataset.surfaceHost;
      mountObject(body, { plugin: ownerOf(node), surface: tab.plugin, itemId: tab.itemId, view: tab.view, placeKey: tab.id, reason: "restore" }, node);
    }
    column = "main"; sidePane.restore(); apply(); persist();
    if (node && focusedRoot === node) node.dispatchEvent(new Event("molis-work:focus-object"));
    else focusActiveTab();
  };
  const openSettingsPage = (plugin, scope = "global") => document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: plugin, scope } }));
  const openPlugin = (plugin, view, panel, file) => {
    if (openInSide(plugin)) return;
    if (settingsPageOf(plugin)) { openSettingsPage(plugin); return; }
    if (recall(plugin)) {
      const tab = ops.sideActive(state);
      if (typeof view === "string" && tab?.kind === "pane" && tab.plugin === plugin && sideRoot(tab.id)) {
        writeSideView(tab, view);
        selectItem(sideRoot(tab.id), null, view, "open", panel);
      }
      return;
    }
    // What opens in the main area takes the focus there (and ends the right side's 独看).
    state.focusedPaneId = ops.focused(state).id; column = "main";
    ops.openPlugin(state, plugin);
    const pane = ops.focused(state);
    openingPluginIntent = plugin;
    try { apply(); } finally { openingPluginIntent = null; }
    persist();
    host.prepareSurface?.(paneSurface(pane, plugin), "open");
    if (typeof view === "string") selectPluginView(pane, plugin, { id: view, panel, intent: "open", ...(file ? { file } : {}) });
    setMobileView("document");
  };
  const openPluginRecord = (plugin, itemId) => {
    // A plugin with no search rows is still opened, and asked for the record by id below (the side panel's files).
    const spec = searchRowOf(plugin) || [plugin, '[data-record-row-none]', 'none'];
    if (typeof itemId !== 'string' || !itemId) return;
    if (openInSide(plugin, itemId)) return;
    cancelRecordJump?.();
    if (settingsPageOf(plugin)) {
      // The record sits on the plugin's settings page: open it there once it is listed.
      const page = document.querySelector('[data-settings-page="' + CSS.escape(plugin) + '"]');
      openSettingsPage(plugin);
      let tries = 0;
      const pick = () => {
        const row = safeQueryAll(page, spec[1]).find((el) => el.dataset[spec[2]] === itemId);
        if (row) { row.click(); row.scrollIntoView({ block: 'nearest', behavior: 'instant' }); return; }
        if ((tries += 1) < 50 && state.exclusive === "settings") setTimeout(pick, 100);
      };
      setTimeout(pick, 0);
      return;
    }
    openPlugin(plugin);
    jumpToRecord(plugin, itemId, false);
  };
  // After a reload the plugin's page reopens the record that was open in it, quietly: a record that is gone is forgotten.
  const reopenRecord = (plugin) => {
    const itemId = openRecords[plugin];
    if (!itemId || state.panes.length > 1) return;
    const root = focusedRoot, opening = mountedObjects.get(root);
    if (!root || root.dataset.expanded === "true") return;
    setTimeout(() => {
      if (recordRoot() === root && mountedObjects.get(root) === opening && !targetedOpenings.has(opening)
        && openRecords[plugin] === itemId) jumpToRecord(plugin, itemId, true);
    }, 0);
  };
  // Tell the plugin's page which record to open (the shell's \`open-record\`): its frame claims the ask, hands it to the page once the
  // page is ready (a frame not mounted yet is mounted first) and answers whether the page showed it. A page the workbench draws itself
  // claims nothing and is given the record as its selection.
  const jumpToRecord = (plugin, itemId, quiet) => {
    if (!searchRowOf(plugin)) return;
    cancelRecordJump?.();
    const root = recordRoot();
    if (!root || root.dataset.workSurface !== plugin) return;
    const place = root.dataset.paneTab;
    const current = () => recordRoot() === root && root.dataset.paneTab === place;
    let done = false;
    // Withdraws the ask from the plugin's page as well: a quiet reopen still waiting there must not undo the person's choice.
    const asking = new AbortController();
    const finish = () => {
      done = true;
      if (cancelRecordJump === finish) cancelRecordJump = null;
      asking.abort();
    };
    cancelRecordJump = finish;
    const reply = (shown) => {
      if (done) return;
      const stillCurrent = current();
      finish();
      if (shown) return;
      if (quiet) { if (openRecords[plugin] === itemId) forgetRecord(plugin); } // quiet: no error, and only the record it looked for is forgotten
      else if (stillCurrent) showToast?.(globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"), true);
    };
    const request = { id: itemId, reason: quiet ? "restore" : "link" };
    if (!document.dispatchEvent(new CustomEvent("molis-work:open-record", { cancelable: true, detail: { surface: plugin, request, reply, signal: asking.signal } }))) return;
    finish();
    if (current()) root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, quiet } }));
  };
  // \`opened.from\`: the plugin whose own frame asked (plugin-frame/parent), never read from the page's own words.
  const openItem = (plugin, itemId, title, view, opened) => {
    const from = opened && typeof opened === "object" && typeof opened.from === "string" ? opened.from : undefined;
    if (openInSide(plugin, itemId, title) || openItemInSide(plugin, itemId, title, from) || recall(plugin, itemId)) return;
    column = "main";
    const tab = ops.openItem(state, plugin, itemId, titleForItem(plugin, itemId, title));
    if (view !== undefined) ops.writeView(state, ops.focused(state).id, view, tab.id);
    const current = paneSurface(ops.focused(state), plugin);
    if (current) delete current.dataset.paneKey;
    apply();
    persist();
    host.prepareSurface?.(paneSurface(ops.focused(state), plugin), "open");
    setMobileView("document");
  };
  // An item (or a plugin's own view) in the pane beside this one; a narrow window has no room, so it opens in place.
  const openBeside = (plugin, itemId, title) => {
    if (openInSide(plugin, itemId, title)) return;
    if (narrow()) { if (itemId) openItem(plugin, itemId, title); else openPlugin(plugin); return; }
    column = "main";
    ops.openBeside(state, plugin, itemId || null, itemId ? titleForItem(plugin, itemId, title) : undefined);
    apply();
    persist();
  };
  // An object that moved to another place no longer opens here: its tabs close (the move card offers the new place).
  const closeItem = (plugin, itemId) => {
    let closed = false;
    state.panes.forEach((pane) => pane.tabs.filter((tab) => tab.plugin === plugin && tab.kind === "item" && tab.itemId === itemId).map((tab) => tab.id)
      .forEach((id) => { ops.closeTab(state, pane.id, id); closed = true; }));
    const moved = state.side.tabs.find(tab => tab.kind === "pane" && tab.plugin === plugin && tab.item === itemId);
    if (moved) { ops.closeSideTab(state, moved.id); sidePane.restore(); closed = true; }
    // Nor does its plugin's page reopen it after a reload.
    if (openRecords[plugin] === itemId) forgetRecord(plugin);
    if (closed) { apply(); persist(); }
  };
  // The host supplies the containing pane or the moved tab itself. A late call from a
  // closed tab never falls through to the currently focused copy.
  const writeSideView = (tab, view) => {
    if (view === undefined) delete tab.view; else tab.view = view;
    sideRoot(tab.id).dataset.paneView = view || "";
    persist();
  };
  const setItemView = (plugin, view, paneId) => {
    const side = ops.sideActive(state);
    if (side?.kind === "pane" && paneId === side.id) {
      if (side.item && side.plugin === plugin && sidePane.isOpen()) writeSideView(side, view);
      return;
    }
    const pane = paneId ? paneById(paneId) : ops.focused(state);
    const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
    if (tab?.plugin !== plugin || tab.kind !== "item") return;
    writeView(pane.id, view, tab.id);
  };
  // The mount names its owner and surface. Layout remains the only owner of pane/tab selection.
  const ownSurfaces = (origin) => origin.dataset.pluginOwner && origin.dataset.pluginContribution
    ? [...document.querySelectorAll('[data-plugin-owner][data-plugin-contribution]')].filter(node => node.dataset.pluginOwner === origin.dataset.pluginOwner && node.dataset.pluginContribution === origin.dataset.pluginContribution) : [];
  const projectOwnSurface = (pane, plugin, selection, tab) => {
    const base = pane ? paneSurface(pane, plugin) || topLevelSurface(plugin) : sideRoot(tab.id);
    if (!base) return false;
    const candidates = ownSurfaces(base).filter(node => node.dataset.pluginSurface === (selection.surface || base.dataset.pluginSurface)
      && node.dataset.pluginSlot === "workbench.main" && (base.contains(node) || !node.closest("[data-surface-host], [data-tab-pane]")));
    const target = candidates.length === 1 ? candidates[0] : (selection.surface === base.dataset.pluginSurface || !selection.surface ? base : null);
    if (!target) return false;
    base.querySelectorAll(':scope > [data-own-surface-preview]').forEach(node => { node.hidden = node !== target; });
    const frame = base.querySelector(':scope > iframe[data-plugin-frame]');
    if (target !== base) {
      if (target.parentElement !== base) base.append(target);
      target.dataset.ownSurfacePreview = "true";
      target.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:1";
      target.hidden = false;
      base.dataset.previewTab = tab.id;
      base.dataset.previewView = selection.id || "";
      if (frame) frame.hidden = true;
      host.prepareSurface?.(target, selection.intent === "restore" ? "restore" : "open");
    } else {
      delete base.dataset.previewTab;
      delete base.dataset.previewView;
      if (frame) frame.hidden = false;
    }
    target.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { ...(target === base ? { itemId: tab.kind === "item" ? tab.itemId : null } : {}), view: selection.id, panel: selection.panel, intent: selection.intent || "open", ...(selection.file ? { file: selection.file } : {}) } }));
    return true;
  };
  const selectPluginView = (pane, plugin, selection) => {
    const tab = pane.tabs.find(tab => tab.id === pane.activeTabId) || pane.tabs.find(tab => tab.kind === "plugin" && tab.plugin === plugin);
    if (!tab || tab.plugin !== plugin) return false;
    // An in-place preview changes this tab's view, without reopening its directory or restoring its main page.
    if (selection.intent === "select") { if (!ops.writeView(state, pane.id, selection.id, tab.id)) return false; persist(); }
    else if (!writeView(pane.id, selection.id, tab.id)) return false;
    return projectOwnSurface(pane, plugin, selection, tab);
  };
  // An installed package's stage mounts its own opaque frame from its page source only once it is opened. The homepage's reply is bound to that
  // exact page (the installation it names), and a panel or record reaches the frame through the stage, as the carrier page gives it, once mounted.
  const signedHomeWaits = new WeakMap();
  const signedHomeStage = (mount, owner, href) => mount?.dataset.installedPlugin === owner && mount.dataset.pluginPageSource
    && new URL(href, location.origin).origin === location.origin && new URL(mount.dataset.pluginPageSource, location.origin).href === href ? mount : null;
  const signedHomeSelection = (stage, href, selection) => {
    signedHomeWaits.get(stage)?.();
    const detail = typeof selection.panel === "string" ? { panel: selection.panel } : typeof selection.itemId === "string" ? { itemId: selection.itemId } : null;
    if (!detail) return;
    const current = () => stage.isConnected && !stage.closest("[hidden]") && !!stage.dataset.pluginPageSource
      && new URL(stage.dataset.pluginPageSource, location.origin).href === href;
    // What opens takes the focus there. A frame mounted earlier is not focused by its mount, and focus reaches its isolated document
    // asynchronously, so the panel is asked for a frame after the focus moved; otherwise its dialog opens without holding the focus.
    const send = () => {
      if (!current()) return;
      [...stage.querySelectorAll("iframe[data-plugin-frame]")].find(frame => frame.dataset.pluginFrame === stage.dataset.workSurface)?.focus({ preventScroll: true });
      requestAnimationFrame(() => { if (current()) stage.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { ...detail, intent: "open" } })); });
    };
    if (stage.dataset.uiClientState === "ready") { send(); return; }
    const watch = new MutationObserver(() => {
      const mounted = stage.dataset.uiClientState;
      if (mounted === "ready") { stop(); send(); } else if (mounted === "failed" || !stage.isConnected) stop();
    });
    const stop = () => { watch.disconnect(); if (signedHomeWaits.get(stage) === stop) signedHomeWaits.delete(stage); };
    signedHomeWaits.set(stage, stop);
    watch.observe(stage, { attributes: true, attributeFilter: ["data-ui-client-state"] });
  };
  const selectSignedHomeTarget = (pane, plugin, owner, href, selection) => {
    const stage = signedHomeStage(paneSurface(pane, plugin), owner, href);
    if (stage) signedHomeSelection(stage, href, selection);
  };
  // The mounted main page of the exact release the homepage's reply names, or nothing.
  const nativeHomeMount = (mount, result) => {
    if (typeof result.producer !== "string") return null;
    const proof = JSON.parse(result.producer), installation = result.installation;
    if (!Array.isArray(proof) || [installation.scope, installation.install_id, installation.installation_generation,
      installation.manifest_digest].some((value, index) => value !== proof[index])) return null;
    return [mount, ...mount.querySelectorAll("[data-plugin-producer]")].find(node => node.dataset.pluginOwner === result.owner_plugin_id
      && node.dataset.pluginProducer === result.producer && node.dataset.pluginSlot === "workbench.main") || null;
  };
  // Only the shell calls this with the protected homepage's reply. It binds the reply back to this pane and its actual mount.
  const openHomeNavigation = (result, pane, home = true) => {
    if (!result || !pane || state.exclusive || pane !== ops.focused(state) || home && ops.shownPlugin(pane) !== "home") return false;
    if (home && result.kind === "settings" && result.section === "plugins") { openSettingsPage(result.section); return true; }
    if (home && result.kind === "work_event") {
      const target = result.target;
      if (!target || typeof target.id !== "string") return false;
      if (target.surface === "settings") { openSettingsPage(target.id); return true; }
      if (target.surface === "project-settings") { openSettingsPage(target.id, "project"); return true; }
      if (target.surface === "assistant") { openItem(target.surface, target.id, target.title); return true; }
      return false;
    }
    if (result.kind !== "stage" || !result.selection || !result.installation || typeof result.shell_key !== "string"
      || typeof result.owner_plugin_id !== "string") return false;
    const plugin = result.shell_key, mount = findTopLevelSurface(plugin), selection = result.selection;
    if (!mount || removedPlugin(plugin)) return false;
    state.focusedPaneId = pane.id;
    if (result.frame_path) {
      if (typeof result.frame_path !== "string") return false;
      const url = new URL(result.frame_path, location.origin);
      if (!signedHomeStage(mount, result.owner_plugin_id, url.href)) return false;
      openPlugin(plugin);
      if (selection.panel || result.item_id) selectSignedHomeTarget(ops.focused(state), plugin, result.owner_plugin_id, url.href,
        selection.panel ? { panel: selection.panel } : { itemId: result.item_id });
      return true;
    }
    const mounted = nativeHomeMount(mount, result);
    if (!mounted) return false;
    const subview = selection.surface !== mounted.dataset.pluginSurface;
    if (subview && !ownSurfaces(mounted).some(node => node.dataset.pluginSurface === selection.surface && node.dataset.pluginSlot === "workbench.main")) return false;
    if (result.item_id && !subview) { openItem(plugin, result.item_id, result.title); return true; }
    openPlugin(plugin);
    if (!selection.panel && !subview) return true;
    return selectPluginView(ops.focused(state), plugin, { ...selection, ...(subview ? { id: result.item_id } : {}) });
  };
  const homeNavigationFrom = (source) => {
    const pane = paneById(source.closest("[data-tab-pane]")?.dataset.tabPane);
    return result => source.isConnected && !source.closest("[hidden]") && source.closest("[data-tab-pane]")?.dataset.tabPane === pane?.id
      && openHomeNavigation(result, pane);
  };
  const positionNavigationFrom = (source) => {
    const holder = source.ownerDocument.defaultView?.frameElement, node = holder || source;
    const pane = paneById(node.closest("[data-tab-pane]")?.dataset.tabPane) || ops.focused(state), tab = pane?.activeTabId;
    return result => source.isConnected && node.isConnected && !source.closest("[hidden]") && !node.closest("[hidden]")
      && pane?.activeTabId === tab && openHomeNavigation(result, pane, false);
  };
  const openView = (origin, selection) => {
    if (!origin?.isConnected || origin.closest('[hidden]')) return false;
    const targets = ownSurfaces(origin).filter(node => node.dataset.pluginSurface === selection.surface && node.dataset.pluginSlot === "workbench.main");
    if (!targets.length) return false;
    const plugin = origin.dataset.pluginClient;
    const body = origin.closest("[data-side-pane-tab]");
    if (body) {
      const tab = ops.sideActive(state);
      if (tab?.id !== body.dataset.sidePaneTab || tab.plugin !== plugin || !sidePane.isOpen()) return false;
      if (selection.intent !== "select" && tab.item) { openPlugin(plugin, selection.id, selection.panel); return true; }
      if (!projectOwnSurface(null, plugin, selection, { id: tab.id, kind: tab.item ? "item" : "plugin", itemId: tab.item })) return false;
      writeSideView(tab, selection.id);
      return true;
    }
    const pane = paneById(origin.closest('[data-tab-pane]')?.dataset.tabPane) || ops.focused(state);
    if (!pane) return false;
    const active = pane.tabs.find(tab => tab.id === pane.activeTabId);
    if (selection.intent === "select" && ops.shownPlugin(pane) !== plugin) return false;
    const navigate = ops.shownPlugin(pane) !== plugin || selection.intent !== "select" && active?.kind === "item";
    // A selection already in this owner's page keeps its actual pane, even if focus moved meanwhile.
    if (navigate) { state.focusedPaneId = pane.id; ops.openPlugin(state, plugin); }
    // When a directory surface previews into the main pane (intent === "select"), hiding the base iframe while it still
    // holds host activeElement blurs the whole page and drops keyboard focus inside the directory frame. Hand host focus
    // to the originating directory iframe first so hiding the base frame never blurs the active directory control.
    if (selection.intent === "select") {
      const originFrame = origin.querySelector(':scope > iframe[data-plugin-frame]');
      const active = document.activeElement;
      if (originFrame && active && active !== originFrame && !origin.contains(active) && active.closest('[data-tab-pane]')) {
        originFrame.focus({ preventScroll: true });
      }
    }
    return selectPluginView(pane, plugin, selection);
  };`;

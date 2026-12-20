import type { Pane, Tab } from "./tabs.js";
import type { Workspace } from "./tab-workspace.js";
import { requestTransfer } from "./spatial-transfer.js";
import { accountTransition } from "../account-transition.js";

type Selection = { surface?: string; id?: string; panel?: string; intent?: "open" | "select" | "restore"; file?: unknown };
interface HomeDestination {
  kind: string;
  section?: string;
  title?: string;
  item_id?: string;
  shell_key?: string;
  frame_path?: string;
  owner_plugin_id?: string;
  target?: { surface: string; id: string; title?: string };
  selection?: Selection;
  installation?: { scope: string; install_id: string; installation_generation: number; manifest_digest: string };
  producer?: string;
}

/** Plugin pages and the records on them: which surface a plugin shows, opening a plugin, a record or an item (here or beside), and closing an item. */

export function createOpenings(
  workspace: Pick<
    Workspace,
    | "placeOf"
    | "state"
    | "ops"
    | "panesEl"
    | "panes"
    | "host"
    | "safeQueryAll"
    | "recordRowOf"
    | "lastSelection"
    | "shellCollapse"
    | "collapsePluginStage"
    | "openRecords"
    | "saveRecords"
    | "cancelRecordJump"
    | "surfaceShows"
    | "places"
    | "showToast"
    | "column"
    | "sidePane"
    | "goneRecord"
    | "removedPlugin"
    | "showGone"
    | "showRemoved"
    | "clones"
    | "strip"
    | "openInSide"
    | "setDirectory"
    | "setMobileView"
    | "searchRowOf"
    | "openItemInSide"
  >,
) {
  // A plugin whose page lives in settings (it marks the page it renders here) is not a place a pane can show.
  const settingsPageOf = (plugin: string) =>
    plugin && !workspace.placeOf(plugin) && document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(plugin) + '"]')
      ? plugin
      : "";
  const removeSettingsPages = () => {
    for (const pane of workspace.state.panes || []) {
      if (settingsPageOf(pane.viewPlugin!)) pane.viewPlugin = null;
      pane.tabs = (pane.tabs || []).filter((tab) => !settingsPageOf(tab.plugin));
      if (pane.activeTabId && !pane.tabs.some((tab) => tab.id === pane.activeTabId)) pane.activeTabId = pane.tabs[0]?.id || null;
    }
    workspace.ops.normalizeLayout(workspace.state);
  };
  const directoryOf = (plugin: string) => {
    if (plugin === "home" || plugin === "market") return "root";
    const pane = workspace.ops.focused(workspace.state);
    const base = paneSurface(pane, plugin) as HTMLElement | null;
    const preview = base?.dataset.previewTab === workspace.panes.paneFrameKey(pane) && base?.dataset.previewDirectory;
    const directory = preview || plugin;
    return document.querySelector<HTMLElement>('[data-directory-panel="' + directory + '"]') ? directory : "root";
  };
  const findTopLevelSurface = (plugin: string) => {
    // A surface held inside another plugin's stage, or a pane's copy, is not the plugin's own page.
    const candidates = [...document.querySelectorAll<HTMLElement>('[data-work-surface="' + plugin + '"]')].filter(
      (node) => !node.closest<HTMLElement>("[data-surface-host]"),
    );
    return candidates.find((node) => !node.hasAttribute("data-pane-clone")) || candidates[0] || null;
  };
  const paneSurface = (pane: Pane, plugin: string) => {
    if (!pane || !plugin) return findTopLevelSurface(plugin);
    const body = workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + pane.id + '"] [data-tab-pane-body]');
    if (!body) return findTopLevelSurface(plugin);
    const key = workspace.panes.paneFrameKey(pane);
    const list = [...body.children].filter((node) => (node as HTMLElement).dataset.workSurface === plugin);
    return (
      list.find((node) => !(node as HTMLElement).hidden) ||
      (key && list.find((node) => (node as HTMLElement).dataset.paneTab === key)) ||
      list[0] ||
      findTopLevelSurface(plugin)
    );
  };
  const topLevelSurface = (plugin: string) => {
    const surface = findTopLevelSurface(plugin);
    workspace.host.prepareSurface?.(surface, "restore");
    return surface;
  };
  const titleForItem = (plugin: string, itemId: string, fallback?: string) => {
    const row = ((spec) => spec && workspace.safeQueryAll(document, spec[1]).find((el) => el.dataset[spec[2]] === itemId))(
      workspace.recordRowOf(plugin),
    );
    return row?.getAttribute("data-frame-asset-title") || row?.querySelector("strong")?.textContent?.trim() || fallback || itemId;
  };
  const selectItem = (surface: HTMLElement, itemId: string | null, view: string | undefined, intent = "restore", panel?: string) => {
    if (!surface) return;
    const last = workspace.lastSelection.get(surface),
      now = Date.now(),
      paneTab = surface.dataset.paneTab;
    if (
      last &&
      last.paneTab === paneTab &&
      last.itemId === itemId &&
      last.view === view &&
      intent === "restore" &&
      now - last.at < 250 &&
      (itemId || surface.getAttribute("data-expanded") !== "true")
    )
      return;
    const preview = surface.querySelector<HTMLElement>(":scope > [data-own-surface-preview]:not([hidden])");
    if (preview && intent === "restore" && surface.dataset.previewView === (view || "")) {
      const pane = workspace.panes.paneById(surface.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!);
      const tab =
        pane &&
        (pane.tabs.find((tab) => tab.id === pane.activeTabId) ||
          pane.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === pane.viewPlugin));
      if (tab?.id === surface.dataset.previewTab) {
        preview.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { view, intent } }));
        return;
      }
    }
    if (preview) {
      preview.hidden = true;
      delete surface.dataset.previewDirectory;
      delete surface.dataset.previewTab;
      delete surface.dataset.previewView;
      const frame = surface.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]");
      if (frame) frame.hidden = false;
    }
    workspace.lastSelection.set(surface, { paneTab, itemId, view, at: now });
    surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, view, intent, panel } }));
  };
  const applyPluginDefault = (plugin: string, targetSurface?: HTMLElement, intent = "restore") => {
    if (!plugin) return;
    workspace.shellCollapse.add(plugin);
    queueMicrotask(() => workspace.shellCollapse.delete(plugin));
    selectItem(targetSurface || topLevelSurface(plugin), null, workspace.panes.readView(workspace.ops.focused(workspace.state).id), intent);
    workspace.collapsePluginStage(plugin);
  };
  const forgetRecord = (plugin: string) => {
    if (!plugin || !workspace.openRecords[plugin]) return false;
    delete workspace.openRecords[plugin];
    workspace.saveRecords();
    return true;
  };
  const resetPluginPage = (plugin: string) => {
    if (!plugin) return;
    // A reopen still waiting for the list must not undo the person's choice of the list.
    workspace.cancelRecordJump?.();
    const had = forgetRecord(plugin);
    applyPluginDefault(plugin, undefined, "reset");
    workspace.surfaceShows.set(plugin, "page");
    if (had) workspace.places.notePlace();
  };
  /* What is already open opens where it is (recall, PFG-24; §4.6.2 口径 8): every way of opening (the plugins' panel, ＋, the directory, a
     link) ends here. Another pane holding it takes the focus, or the right side shows it, and the person hears where it went.
     Answers true when the right side took it, so the caller opens nothing more. */
  const recall = (plugin: string, itemId?: string) => {
    const at = workspace.ops.locate(workspace.state, plugin, itemId);
    if (!at || at.paneId === workspace.ops.focused(workspace.state).id) return false;
    workspace.showToast?.(
      globalThis.t.text(
        at.side
          ? "workbench.tab-workspace-plugins.already-open-right-went-there"
          : "workbench.tab-workspace-plugins.already-open-another-pane-went-there",
      ),
    );
    if (at.side) {
      workspace.column = "side";
      workspace.sidePane?.open(at.side);
      return true;
    }
    workspace.state.focusedPaneId = at.paneId;
    workspace.column = "main";
    return false;
  };
  const sideRoot = (id: string) =>
    document.querySelector<HTMLElement>('#side-panel [data-side-pane-tab="' + CSS.escape(id) + '"] > [data-work-surface]');
  const recordRoot = () => {
    if (workspace.state.exclusive) return null;
    const side = workspace.places.sideColumn() && workspace.ops.sideFront(workspace.state);
    return side && side.kind === "pane" ? sideRoot(side.id) : workspace.panes.focusedRoot;
  };
  // Move a live tab before apply() prunes the old pane. A background tab without a root
  // and a tab restored on reload both use the same declaration and selection as the grid.
  const showSideObject = (body: HTMLElement, tab: Tab, shown: boolean) => {
    let node = body.querySelector<HTMLElement>(":scope > [data-work-surface]");
    const gone = workspace.goneRecord(tab),
      removed = workspace.removedPlugin(tab.plugin);
    workspace.showGone(body, (gone ? tab : null)!, () => workspace.sidePane!.close(tab.itemId!));
    workspace.showRemoved(body, (!gone && removed ? tab.plugin : null)!);
    if (gone || removed) {
      workspace.clones.disposeClone(node!);
      return;
    }
    if (node) {
      const object = workspace.clones.mountedObjects.get(node);
      if (object) object.setVisible(shown);
      else node.hidden = !shown;
      return;
    }
    if (!shown) return;
    const surface = tab.plugin,
      template = workspace.clones.surfaceTemplates.get(surface);
    if (!template) return;
    const plugin = workspace.clones.ownerOf(template);
    if (plugin) {
      // An ordinary DOM move reloads the iframe and invalidates its document grant. In that
      // case open the same place as on restore, and let the old container dispose its page.
      const selected = workspace.panes.canMove
        ? workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane-body] > [data-pane-tab="' + CSS.escape(tab.id) + '"]') ?? undefined
        : undefined;
      const object = workspace.clones.mountObject(
        body,
        { plugin, surface, itemId: tab.item, view: tab.view, placeKey: tab.id, reason: "initial" },
        selected,
      );
      node = object.root;
      if (!node.hasAttribute("data-pane-clone")) {
        node.dataset.paneClone = "true";
        workspace.clones.promoteSurvivingClones(new Set([surface]));
      }
    } else {
      // Host-drawn surfaces have no plugin grant. Use the grid's own clone clients.
      node = template.cloneNode(true) as HTMLElement;
      node.dataset.paneClone = "true";
      node.dataset.paneTab = tab.id;
      node.hidden = false;
      body.append(node);
      if (surface === "materials") workspace.clones.mountedMaterialsClones.set(node, workspace.host.mountMaterialsClone(node));
      if (surface === "artifacts") void workspace.clones.loadArtifactClone(node, tab.item!);
      else {
        if (node.hasAttribute("data-deferred-surface")) workspace.host.prepareSurface(node, "restore");
        selectItem(node, (tab.item ?? null)!, tab.view!);
      }
    }
    node.dataset.paneKey = tab.item ? workspace.ops.tabKey({ kind: "item", plugin: surface, itemId: tab.item }) : "plugin:" + surface;
    node.dataset.paneView = tab.view || "";
  };
  const pendingMoves = new WeakSet<HTMLElement>();
  const canReopen = async (node: HTMLElement) => {
    if (pendingMoves.has(node)) return false;
    pendingMoves.add(node);
    const { state } = workspace;
    const pane = workspace.ops.focused(state);
    const { activeTabId, viewPlugin } = pane;
    const key = node.dataset.paneTab;
    const parent = node.parentElement;
    try {
      const saved = await accountTransition().saveBeforeMove(node).catch(() => false);
      if (!node.isConnected || node.parentElement !== parent || node.dataset.paneTab !== key || workspace.state !== state ||
          state.exclusive || workspace.ops.focused(state) !== pane || pane.activeTabId !== activeTabId || pane.viewPlugin !== viewPlugin) return false;
      if (!saved) workspace.showToast?.(globalThis.t.text("common.parent.draft-could-not-be-saved-return-page-try"), true);
      return saved;
    } finally {
      pendingMoves.delete(node);
    }
  };
  const moveToSide = async (paneId: string, tabId?: string) => {
    const tab = workspace.ops.movable(workspace.state, paneId, tabId);
    if (!tab) return;
    if (!workspace.panes.canMove) {
      const node = workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane-body] > [data-pane-tab="' + CSS.escape(tab.id) + '"]');
      if (node && !await canReopen(node)) return;
    }
    const moved = workspace.ops.moveToSide(workspace.state, paneId, tab.id);
    if (!moved) return;
    workspace.column = "side";
    workspace.sidePane!.open(moved.itemId!);
    workspace.panes.apply();
    workspace.panes.persist();
    sideRoot(moved.id)?.dispatchEvent(new Event("molis-work:focus-object"));
  };
  const moveToMain = async (tabId: string) => {
    const source = sideRoot(tabId);
    if (source && !workspace.panes.canMove && !await canReopen(source)) return;
    const tab = workspace.ops.moveToMain(workspace.state, tabId);
    if (!tab) return;
    const node = workspace.panes.canMove && tab.id === tabId && source;
    const body = node && workspace.panesEl.querySelector<HTMLElement>(
      '[data-tab-pane="' + workspace.state.focusedPaneId + '"] [data-tab-pane-body]',
    );
    if (node && body && workspace.clones.mountedObjects.has(node)) {
      delete node.dataset.surfaceHost;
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
    workspace.column = "main";
    workspace.sidePane!.restore();
    workspace.panes.apply();
    workspace.panes.persist();
    if (node && workspace.panes.focusedRoot === node) node.dispatchEvent(new Event("molis-work:focus-object"));
    else workspace.strip.focusActiveTab();
  };
  const openSettingsPage = (plugin: string, scope = "global") =>
    document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: plugin, scope } }));
  const openPlugin = (plugin: string, view?: string, panel?: string, file?: unknown) => {
    if (workspace.openInSide(plugin)) return;
    if (settingsPageOf(plugin)) {
      openSettingsPage(plugin);
      return;
    }
    if (recall(plugin)) {
      const tab = workspace.ops.sideFront(workspace.state);
      if (typeof view === "string" && tab?.kind === "pane" && tab.plugin === plugin && sideRoot(tab.id)) {
        writeSideView(tab, view);
        selectItem(sideRoot(tab.id)!, null, view, "open", panel);
      }
      return;
    }
    // What opens in the main area takes the focus there .
    workspace.state.focusedPaneId = workspace.ops.focused(workspace.state).id;
    workspace.column = "main";
    workspace.ops.openPlugin(workspace.state, plugin);
    const pane = workspace.ops.focused(workspace.state);
    workspace.panes.apply(pane);
    workspace.panes.persist();
    workspace.host.prepareSurface?.(paneSurface(pane, plugin) as HTMLElement, "open");
    if (typeof view === "string") selectPluginView(pane, plugin, { id: view, panel, intent: "open", ...(file ? { file } : {}) });
    workspace.setMobileView("document");
  };
  const openPluginRecord = (plugin: string, itemId?: string) => {
    // A plugin with no search rows is still opened, and asked for the record by id below (the side panel's files).
    const spec = workspace.searchRowOf(plugin) || [plugin, "[data-record-row-none]", "none"];
    if (typeof itemId !== "string" || !itemId) return;
    if (workspace.openInSide(plugin, itemId)) return;
    workspace.cancelRecordJump?.();
    if (settingsPageOf(plugin)) {
      // The record sits on the plugin's settings page: open it there once it is listed.
      const page = document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(plugin) + '"]')!;
      openSettingsPage(plugin);
      let tries = 0;
      const pick = () => {
        const row = workspace.safeQueryAll(page, spec[1]).find((el) => el.dataset[spec[2]] === itemId);
        if (row) {
          row.click();
          row.scrollIntoView({ block: "nearest", behavior: "instant" });
          return;
        }
        if ((tries += 1) < 50 && workspace.state.exclusive === "settings") setTimeout(pick, 100);
      };
      setTimeout(pick, 0);
      return;
    }
    openPlugin(plugin);
    jumpToRecord(plugin, itemId, false);
  };
  // After a reload the plugin's page reopens the record that was open in it, quietly: a record that is gone is forgotten.
  const reopenRecord = (plugin: string) => {
    const itemId = workspace.openRecords[plugin];
    if (!itemId || workspace.state.panes.length > 1) return;
    const root = workspace.panes.focusedRoot,
      opening = workspace.clones.mountedObjects.get(root!);
    if (!root || root.dataset.expanded === "true") return;
    setTimeout(() => {
      if (
        recordRoot() === root &&
        workspace.clones.mountedObjects.get(root) === opening &&
        (!opening || !workspace.clones.targetedOpenings.has(opening)) &&
        workspace.openRecords[plugin] === itemId
      )
        jumpToRecord(plugin, itemId, true);
    }, 0);
  };
  // Tell the plugin's page which record to open (the shell's `open-record`): its frame claims the ask, hands it to the page once the
  // page is ready (a frame not mounted yet is mounted first) and answers whether the page showed it. A page the workbench draws itself
  // claims nothing and is given the record as its selection.
  const jumpToRecord = (plugin: string, itemId: string, quiet?: boolean) => {
    if (!workspace.searchRowOf(plugin)) return;
    workspace.cancelRecordJump?.();
    const root = recordRoot();
    if (!root || root.dataset.workSurface !== plugin) return;
    const place = root.dataset.paneTab;
    const current = () => recordRoot() === root && root.dataset.paneTab === place;
    let done = false;
    // Withdraws the ask from the plugin's page as well: a quiet reopen still waiting there must not undo the person's choice.
    const asking = new AbortController();
    const finish = () => {
      done = true;
      if (workspace.cancelRecordJump === finish) workspace.cancelRecordJump = null;
      asking.abort();
    };
    workspace.cancelRecordJump = finish;
    const reply = (shown: boolean) => {
      if (done) return;
      const stillCurrent = current();
      finish();
      if (shown) return;
      if (quiet) {
        if (workspace.openRecords[plugin] === itemId) forgetRecord(plugin);
      } // quiet: no error, and only the record it looked for is forgotten
      else if (stillCurrent)
        workspace.showToast?.(globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"), true);
    };
    const request = { id: itemId, reason: quiet ? "restore" : "link" };
    if (
      !document.dispatchEvent(
        new CustomEvent("molis-work:open-record", { cancelable: true, detail: { surface: plugin, request, reply, signal: asking.signal } }),
      )
    )
      return;
    finish();
    if (current()) root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, quiet } }));
  };
  // `opened.from`: the plugin whose own frame asked (plugin-frame/parent), never read from the page's own words.
  const openItem = (plugin: string, itemId: string, title?: string, view?: string, opened?: { from?: string; focus?: boolean } | string) => {
    // The project home has no items and is not a tab (口径 3): an id for it, from a plugin's frame too, opens the home itself.
    if (plugin === "home") return openPlugin(plugin);
    const from = opened && typeof opened === "object" && typeof opened.from === "string" ? opened.from : undefined;
    if (workspace.openInSide(plugin, itemId, title) || workspace.openItemInSide(plugin, itemId, title, from)) return;
    const focus = typeof opened === "object" && opened?.focus;
    if (recall(plugin, itemId)) {
      // An explicit opening selects the existing record in its own frame, also while that frame is mounting.
      const root = focus && recordRoot();
      if (root && root.dataset.workSurface === plugin) selectItem(root, itemId, view, "open");
      return;
    }
    workspace.column = "main";
    const tab = workspace.ops.openItem(workspace.state, plugin, itemId, titleForItem(plugin, itemId, title));
    if (view !== undefined) workspace.ops.writeView(workspace.state, workspace.ops.focused(workspace.state).id, view, tab.id);
    const pane = workspace.ops.focused(workspace.state);
    const current = paneSurface(pane, plugin);
    if (current) delete (current as HTMLElement).dataset.paneKey;
    workspace.panes.apply(focus ? pane : undefined);
    workspace.panes.persist();
    workspace.host.prepareSurface?.(paneSurface(workspace.ops.focused(workspace.state), plugin) as HTMLElement, "open");
    workspace.setMobileView("document");
  };
  // An item (or a plugin's own view) in the pane beside this one; a narrow window has no room, so it opens in place.
  const openBeside = (plugin: string, itemId?: string, title?: string) => {
    // Into its side view: the column flies an item opened there (side-panel.ts).
    if (workspace.openInSide(plugin, itemId, title)) return;
    if (workspace.panes.narrow()) {
      if (itemId) openItem(plugin, itemId, title!);
      else openPlugin(plugin);
      return;
    }
    workspace.column = "main";
    workspace.ops.openBeside(workspace.state, plugin, (itemId || null)!, itemId ? titleForItem(plugin, itemId, title) : undefined);
    workspace.panes.apply();
    workspace.panes.persist();
    // What was opened beside flies into the new pane (spatial transfer, T-29).
    requestTransfer({ to: { kind: "plugin", plugin_id: plugin } });
  };
  // An object that moved to another place no longer opens here: its tabs close (the move card offers the new place).
  const closeItem = (plugin: string, itemId?: string) => {
    let closed = false;
    workspace.state.panes.forEach((pane) =>
      pane.tabs
        .filter((tab) => tab.plugin === plugin && tab.kind === "item" && tab.itemId === itemId)
        .map((tab) => tab.id)
        .forEach((id) => {
          workspace.ops.closeTab(workspace.state, pane.id, id);
          closed = true;
        }),
    );
    const moved = workspace.state.side.blocks.find((tab) => tab.kind === "pane" && tab.plugin === plugin && tab.item === itemId);
    if (moved) {
      workspace.ops.closeSide(workspace.state, moved.id);
      workspace.sidePane!.restore();
      closed = true;
    }
    // Nor does its plugin's page reopen it after a reload.
    if (workspace.openRecords[plugin] === itemId) forgetRecord(plugin);
    if (closed) {
      workspace.panes.apply();
      workspace.panes.persist();
    }
  };
  // The host supplies the containing pane or the moved tab itself. A late call from a
  // closed tab never falls through to the currently focused copy.
  const writeSideView = (tab: Tab, view?: string) => {
    if (view === undefined) delete tab.view;
    else tab.view = view;
    sideRoot(tab.id)!.dataset.paneView = view || "";
    workspace.panes.persist();
  };
  const setItemView = (plugin: string, view: string, paneId?: string) => {
    const side = workspace.state.side.blocks.find((block) => block.kind === "pane" && block.id === paneId);
    if (side) {
      if (side.item && side.plugin === plugin && workspace.sidePane!.shows(side.id)) writeSideView(side, view);
      return;
    }
    const pane = paneId ? workspace.panes.paneById(paneId) : workspace.ops.focused(workspace.state);
    const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
    if (tab?.plugin !== plugin || tab.kind !== "item") return;
    workspace.panes.writeView(pane!.id, view, tab.id);
  };
  // Look up declarations, never another tab's live frame. Closing a tab tears down its previews with it.
  const ownMain = (origin: HTMLElement, surface: string | undefined) => {
    const { pluginOwner, pluginContribution, pluginProducer } = origin.dataset;
    if (!pluginOwner || !pluginContribution || !surface) return;
    return [...workspace.clones.surfaceTemplates.values()].find(({ dataset }) =>
      dataset.pluginSlot === "workbench.main" &&
      dataset.pluginOwner === pluginOwner && dataset.pluginContribution === pluginContribution &&
      dataset.pluginProducer === pluginProducer && dataset.pluginSurface === surface,
    );
  };
  const projectOwnSurface = (pane: Pane | null, plugin: string, selection: Selection, tab: Pick<Tab, "kind" | "id" | "itemId">) => {
    const base = (pane ? paneSurface(pane, plugin) || topLevelSurface(plugin) : sideRoot(tab.id)) as HTMLElement | null;
    if (!base) return false;
    const previews = [...base.querySelectorAll<HTMLElement>(":scope > [data-own-surface-preview]")];
    let target = base;
    if (selection.surface && selection.surface !== base.dataset.pluginSurface) {
      const template = ownMain(base, selection.surface);
      if (!template) return false;
      const current = previews.find(node => node.dataset.workSurface === template.dataset.workSurface);
      target = current ?? (template.cloneNode(true) as HTMLElement);
    }
    for (const node of previews) node.hidden = node !== target;
    const frame = base.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]");
    if (target !== base) {
      target.dataset.ownSurfacePreview = "true";
      target.dataset.paneClone = "true";
      target.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:1";
      target.hidden = false;
      base.dataset.previewTab = tab.id;
      base.dataset.previewView = selection.id || "";
      if (frame) frame.hidden = true;
      if (target.parentElement !== base) base.append(target);
      workspace.host.prepareSurface?.(target, selection.intent === "restore" ? "restore" : "open");
    } else {
      delete base.dataset.previewTab;
      delete base.dataset.previewView;
      if (frame) frame.hidden = false;
    }
    if (pane && selection.intent !== "select") {
      // Only an explicit navigation changes the directory. The same stage can later serve a different tab.
      if (target === base) delete base.dataset.previewDirectory;
      else base.dataset.previewDirectory = target.dataset.workSurface;
      if (pane === workspace.ops.focused(workspace.state)) workspace.setDirectory(directoryOf(plugin), false, false);
    }
    target.dispatchEvent(
      new CustomEvent("molis-work:select-item", {
        detail: {
          ...(target === base ? { itemId: tab.kind === "item" ? tab.itemId : null } : {}),
          view: selection.id,
          panel: selection.panel,
          intent: selection.intent || "open",
          ...(selection.file ? { file: selection.file } : {}),
        },
      }),
    );
    return true;
  };
  const selectSideView = (tab: Tab, selection: Selection) => {
    if (!projectOwnSurface(null, tab.plugin, selection, { id: tab.id, kind: tab.item ? "item" : "plugin", itemId: tab.item })) return false;
    writeSideView(tab, selection.id);
    return true;
  };
  const selectPluginView = (pane: Pane, plugin: string, selection: Selection) => {
    const tab =
      pane.tabs.find((tab) => tab.id === pane.activeTabId) || pane.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === plugin);
    if (!tab || tab.plugin !== plugin) return false;
    // An in-place preview changes this tab's view, without reopening its directory or restoring its main page.
    if (selection.intent === "select") {
      if (!workspace.ops.writeView(workspace.state, pane.id, selection.id, tab.id)) return false;
      workspace.panes.persist();
    } else if (!workspace.panes.writeView(pane.id, selection.id!, tab.id)) return false;
    return projectOwnSurface(pane, plugin, selection, tab);
  };
  // An installed page path binds the homepage reply to the same release as the shell's mount.
  const signedHomeStage = (mount: HTMLElement, owner: string, path: string) => {
    const source = mount.dataset.pluginPageSource;
    if (mount.dataset.installedPlugin !== owner || !source) return null;
    const url = new URL(path, location.origin);
    return url.origin === location.origin && new URL(source, location.origin).href === url.href ? mount : null;
  };
  // The mounted main page of the exact release the homepage's reply names, or nothing.
  const nativeHomeMount = (mount: HTMLElement, result: HomeDestination) => {
    if (typeof result.producer !== "string") return null;
    const proof = JSON.parse(result.producer),
      installation = result.installation!;
    if (
      !Array.isArray(proof) ||
      [installation.scope, installation.install_id, installation.installation_generation, installation.manifest_digest].some(
        (value, index) => value !== proof[index],
      )
    )
      return null;
    return (
      [mount, ...mount.querySelectorAll<HTMLElement>("[data-plugin-producer]")].find(
        (node) =>
          node.dataset.pluginOwner === result.owner_plugin_id &&
          node.dataset.pluginProducer === result.producer &&
          node.dataset.pluginSlot === "workbench.main",
      ) || null
    );
  };
  // Only the shell calls this with the protected homepage's reply. It binds the reply back to this pane and its actual mount.
  const openHomeNavigation = (reply: unknown, pane: Pane, home = true) => {
    const result = reply as HomeDestination;
    if (
      !result ||
      !pane ||
      workspace.state.exclusive ||
      pane !== workspace.ops.focused(workspace.state) ||
      (home && workspace.ops.shownPlugin(pane) !== "home")
    )
      return false;
    if (home && result.kind === "settings" && result.section === "plugins") {
      openSettingsPage(result.section);
      return true;
    }
    if (home && result.kind === "work_event") {
      const target = result.target;
      if (!target || typeof target.id !== "string") return false;
      if (target.surface === "settings") {
        openSettingsPage(target.id);
        return true;
      }
      if (target.surface === "project-settings") {
        openSettingsPage(target.id, "project");
        return true;
      }
      if (target.surface === "assistant") {
        openItem(target.surface, target.id, target.title);
        return true;
      }
      return false;
    }
    if (
      result.kind !== "stage" ||
      !result.selection ||
      !result.installation ||
      typeof result.shell_key !== "string" ||
      typeof result.owner_plugin_id !== "string"
    )
      return false;
    const plugin = result.shell_key,
      mount = findTopLevelSurface(plugin),
      selection = result.selection;
    if (!mount || workspace.removedPlugin(plugin)) return false;
    workspace.state.focusedPaneId = pane.id;
    const mounted = result.frame_path === undefined
      ? nativeHomeMount(mount, result)
      : typeof result.frame_path === "string" && signedHomeStage(mount, result.owner_plugin_id, result.frame_path);
    if (!mounted) return false;
    // The workbench surface is the stage itself. Only additional main surfaces need a same-contribution preview.
    const subview = selection.surface !== "workbench";
    if (subview && !ownMain(mounted, selection.surface)) return false;
    if (result.item_id && !subview) {
      openItem(plugin, result.item_id, result.title, undefined, { focus: true });
      return true;
    }
    openPlugin(plugin);
    if (!selection.panel && !subview) return true;
    const target = subview ? { ...selection, id: result.item_id }
      : { id: selection.id, panel: selection.panel, intent: selection.intent };
    if (workspace.column === "side") {
      const tab = workspace.ops.sideFront(workspace.state);
      return tab?.kind === "pane" && tab.plugin === plugin && !tab.item && selectSideView(tab, target);
    }
    return selectPluginView(workspace.ops.focused(workspace.state), plugin, target);
  };
  const homeNavigationFrom = (source: HTMLElement) => {
    const pane = workspace.panes.paneById(source.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!)!;
    return (result: unknown) =>
      source.isConnected &&
      !source.closest<HTMLElement>("[hidden]") &&
      source.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane === pane?.id &&
      openHomeNavigation(result, pane);
  };
  const positionNavigationFrom = (source: HTMLElement) => {
    const holder = source.ownerDocument.defaultView?.frameElement,
      node = holder || source;
    const pane =
        workspace.panes.paneById(node.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!) || workspace.ops.focused(workspace.state),
      tab = pane?.activeTabId;
    return (result: unknown) =>
      source.isConnected &&
      node.isConnected &&
      !source.closest<HTMLElement>("[hidden]") &&
      !node.closest<HTMLElement>("[hidden]") &&
      pane?.activeTabId === tab &&
      openHomeNavigation(result, pane, false);
  };
  const openView = (origin: HTMLElement, selection: Selection) => {
    if (!origin?.isConnected || origin.closest<HTMLElement>("[hidden]")) return false;
    if (!ownMain(origin, selection.surface)) return false;
    const plugin = origin.dataset.pluginClient!;
    const body = origin.closest<HTMLElement>("[data-side-pane-tab]");
    if (body) {
      const tab = workspace.state.side.blocks.find((block) => block.id === body.dataset.sidePaneTab);
      if (tab?.plugin !== plugin || !workspace.sidePane!.shows(tab.id)) return false;
      if (selection.intent !== "select" && tab!.item) {
        openPlugin(plugin, selection.id, selection.panel);
        return true;
      }
      return selectSideView(tab!, selection);
    }
    const pane =
      workspace.panes.paneById(origin.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!) || workspace.ops.focused(workspace.state);
    if (!pane) return false;
    const active = pane.tabs.find((tab) => tab.id === pane.activeTabId);
    if (selection.intent === "select" && workspace.ops.shownPlugin(pane) !== plugin) return false;
    const navigate = workspace.ops.shownPlugin(pane) !== plugin || (selection.intent !== "select" && active?.kind === "item");
    // A selection already in this owner's page keeps its actual pane, even if focus moved meanwhile.
    if (navigate) {
      workspace.state.focusedPaneId = pane.id;
      workspace.ops.openPlugin(workspace.state, plugin);
    }
    return selectPluginView(pane, plugin, selection);
  };
  return {
    recordRoot,
    selectItem,
    findTopLevelSurface,
    directoryOf,
    applyPluginDefault,
    reopenRecord,
    forgetRecord,
    resetPluginPage,
    topLevelSurface,
    jumpToRecord,
    moveToSide,
    openPlugin,
    openBeside,
    moveToMain,
    recall,
    openPluginRecord,
    titleForItem,
    removeSettingsPages,
    showSideObject,
    openItem,
    openView,
    homeNavigationFrom,
    positionNavigationFrom,
    setItemView,
    closeItem,
  };
}

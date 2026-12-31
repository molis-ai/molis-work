import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { accountTransition } from "../account-transition.js";
import type { Pane, Tab, Workspace } from "./ports.js";
import { requestTransfer } from "./spatial-transfer.js";
import { openHomeDestination, type SurfaceSelection } from "./tab-workspace-places.js";

type OpeningsWorkspace = Workspace;

const sideRootOf = (id: string) =>
  document.querySelector<HTMLElement>(
    '#side-panel [data-side-pane-tab="' + CSS.escape(id) + '"] > [data-work-surface]',
  );

const openSettingsPageEvent = (plugin: string, scope = "global") =>
  document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: plugin, scope } }));

// A surface held inside another plugin's stage, or a pane's copy, is not the plugin's own page.
function findTopLevelSurface(plugin: string) {
  const candidates = [...document.querySelectorAll<HTMLElement>('[data-work-surface="' + plugin + '"]')].filter(
    (node) => !node.closest<HTMLElement>("[data-surface-host]"),
  );
  return candidates.find((node) => !node.hasAttribute("data-pane-clone")) || candidates[0] || null;
}

function paneSurfaceOf(workspace: OpeningsWorkspace, pane: Pane, plugin: string) {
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
}

function selectSurfaceItem(
  workspace: OpeningsWorkspace,
  surface: HTMLElement,
  itemId: string | null,
  view: string | undefined,
  intent = "restore",
  panel?: string,
  directory?: SurfaceSelection["directory"],
) {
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
  const asked = askedKey(surface.dataset.workSurface ?? "", itemId ?? ""), at = workspace.askedAt.get(asked);
  workspace.askedAt.delete(asked);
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
  surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, view, intent, panel, ...(directory && { directory }), ...(at && { at }) } }));
}

function showSideObjectSurface(
  workspace: OpeningsWorkspace,
  selectItem: (
    surface: HTMLElement,
    itemId: string | null,
    view: string | undefined,
    intent?: string,
    panel?: string,
  ) => void,
  body: HTMLElement,
  tab: Tab,
  shown: boolean,
) {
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
      ? (workspace.panesEl.querySelector<HTMLElement>(
          '[data-tab-pane-body] > [data-pane-tab="' + CSS.escape(tab.id) + '"]',
        ) ?? undefined)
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
    if (surface === "materials")
      workspace.clones.mountedMaterialsClones.set(node, workspace.host.mountMaterialsClone(node));
    if (surface === "artifacts") void workspace.clones.loadArtifactClone(node, tab.item!);
    else {
      if (node.hasAttribute("data-deferred-surface")) void workspace.host.prepareSurface(node, "restore");
      selectItem(node, (tab.item ?? null)!, tab.view!);
    }
  }
  node.dataset.paneKey = tab.item
    ? workspace.ops.tabKey({ kind: "item", plugin: surface, itemId: tab.item })
    : "plugin:" + surface;
  node.dataset.paneView = tab.view || "";
}

// Look up declarations, never another tab's live frame. Closing a tab tears down its previews with it.
function findOwnMainTemplate(workspace: OpeningsWorkspace, origin: HTMLElement, surface: string | undefined) {
  const { pluginOwner, pluginContribution, pluginProducer } = origin.dataset;
  if (!pluginOwner || !pluginContribution || !surface) return;
  return [...workspace.clones.surfaceTemplates.values()].find(
    ({ dataset }) =>
      dataset.pluginSlot === "workbench.main" &&
      dataset.pluginOwner === pluginOwner &&
      dataset.pluginContribution === pluginContribution &&
      dataset.pluginProducer === pluginProducer &&
      dataset.pluginSurface === surface,
  );
}

function projectOwnSurfaceView(
  workspace: OpeningsWorkspace,
  directoryOf: (plugin: string) => string,
  topLevelSurface: (plugin: string) => HTMLElement | null,
  pane: Pane | null,
  plugin: string,
  selection: SurfaceSelection,
  tab: Pick<Tab, "kind" | "id" | "itemId">,
) {
  const base = (
    pane ? paneSurfaceOf(workspace, pane, plugin) || topLevelSurface(plugin) : sideRootOf(tab.id)
  ) as HTMLElement | null;
  if (!base) return false;
  const previews = [...base.querySelectorAll<HTMLElement>(":scope > [data-own-surface-preview]")];
  let target = base;
  if (selection.surface && selection.surface !== base.dataset.pluginSurface) {
    const template = findOwnMainTemplate(workspace, base, selection.surface);
    if (!template) return false;
    const current = previews.find((node) => node.dataset.workSurface === template.dataset.workSurface);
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
    void workspace.host.prepareSurface?.(target, selection.intent === "restore" ? "restore" : "open");
  } else {
    delete base.dataset.previewTab;
    delete base.dataset.previewView;
    if (frame) frame.hidden = false;
  }
  if (pane && selection.intent !== "select") {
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
        ...(selection.directory && { directory: selection.directory }),
      },
    }),
  );
  return true;
}

async function canReopenSurface(workspace: OpeningsWorkspace, pendingMoves: WeakSet<HTMLElement>, node: HTMLElement) {
  if (pendingMoves.has(node)) return false;
  pendingMoves.add(node);
  const { state } = workspace,
    pane = workspace.ops.focused(state),
    { activeTabId, viewPlugin } = pane,
    key = node.dataset.paneTab,
    parent = node.parentElement;
  try {
    const saved = await accountTransition()
      .saveBeforeMove(node)
      .catch(() => false);
    if (
      !node.isConnected ||
      node.parentElement !== parent ||
      node.dataset.paneTab !== key ||
      workspace.state !== state ||
      state.exclusive ||
      workspace.ops.focused(state) !== pane ||
      pane.activeTabId !== activeTabId ||
      pane.viewPlugin !== viewPlugin
    )
      return false;
    if (!saved)
      workspace.showToast?.(globalThis.t.text("common.parent.draft-could-not-be-saved-return-page-try"), true);
    return saved;
  } finally {
    pendingMoves.delete(node);
  }
}

function jumpToSurfaceRecord(
  workspace: OpeningsWorkspace,
  recordRoot: () => HTMLElement | null,
  forgetRecord: (plugin: string) => boolean,
  plugin: string,
  itemId: string,
  quiet?: boolean,
) {
  if (!workspace.searchRowOf(plugin)) return;
  workspace.cancelRecordJump?.();
  const root = recordRoot();
  if (!root || root.dataset.workSurface !== plugin) return;
  const place = root.dataset.paneTab,
    current = () => recordRoot() === root && root.dataset.paneTab === place;
  let done = false;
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
    } else if (stillCurrent)
      workspace.showToast?.(
        globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"),
        true,
      );
  };
  const request = { id: itemId, reason: quiet ? "restore" : "link" };
  if (
    !document.dispatchEvent(
      new CustomEvent("molis-work:open-record", {
        cancelable: true,
        detail: { surface: plugin, request, reply, signal: asking.signal },
      }),
    )
  )
    return;
  finish();
  if (current()) root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, quiet } }));
}

function createColumnMoveActions(workspace: OpeningsWorkspace, pendingMoves: WeakSet<HTMLElement>) {
  return {
    async moveToSide(paneId: string, tabId?: string) {
      const tab = workspace.ops.movable(workspace.state, paneId, tabId);
      if (!tab) return;
      if (!workspace.panes.canMove) {
        const node = workspace.panesEl.querySelector<HTMLElement>(
          '[data-tab-pane-body] > [data-pane-tab="' + CSS.escape(tab.id) + '"]',
        );
        if (node && !(await canReopenSurface(workspace, pendingMoves, node))) return;
      }
      const moved = workspace.ops.moveToSide(workspace.state, paneId, tab.id);
      if (!moved) return;
      workspace.column = "side";
      workspace.sidePane!.open(moved.itemId!);
      workspace.panes.apply();
      workspace.panes.persist();
      sideRootOf(moved.id)?.dispatchEvent(new Event("molis-work:focus-object"));
    },
    async moveToMain(tabId: string) {
      const source = sideRootOf(tabId);
      if (source && !workspace.panes.canMove && !(await canReopenSurface(workspace, pendingMoves, source))) return;
      const tab = workspace.ops.moveToMain(workspace.state, tabId);
      if (!tab) return;
      const node = workspace.panes.canMove && tab.id === tabId && source;
      const body =
        node &&
        workspace.panesEl.querySelector<HTMLElement>(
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
    },
  };
}

const settingsPageOf = (ws: OpeningsWorkspace, plugin: string) =>
  plugin &&
  !ws.placeOf(plugin) &&
  document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(plugin) + '"]')
    ? plugin
    : "";

function directoryOf(ws: OpeningsWorkspace, plugin: string) {
  if (plugin === "home" || plugin === "market") return "root";
  const pane = ws.ops.focused(ws.state);
  const base = paneSurfaceOf(ws, pane, plugin) as HTMLElement | null;
  const preview = base?.dataset.previewTab === ws.panes.paneFrameKey(pane) && base?.dataset.previewDirectory;
  const directory = preview || plugin;
  return document.querySelector<HTMLElement>('[data-directory-panel="' + directory + '"]') ? directory : "root";
}

function topLevelSurface(ws: OpeningsWorkspace, plugin: string) {
  const surface = findTopLevelSurface(plugin);
  void ws.host.prepareSurface?.(surface, "restore");
  return surface;
}

function titleForItem(ws: OpeningsWorkspace, plugin: string, itemId: string, fallback?: string) {
  const spec = ws.recordRowOf(plugin);
  const row = spec && ws.safeQueryAll(document, spec[1]).find((el) => el.dataset[spec[2]] === itemId);
  return (
    row?.getAttribute("data-frame-asset-title") ||
    row?.querySelector("strong")?.textContent?.trim() ||
    fallback ||
    itemId
  );
}

function applyPluginDefault(ws: OpeningsWorkspace, plugin: string, targetSurface?: HTMLElement, intent = "restore") {
  if (!plugin) return;
  ws.shellCollapse.add(plugin);
  queueMicrotask(() => ws.shellCollapse.delete(plugin));
  selectSurfaceItem(
    ws,
    (targetSurface || topLevelSurface(ws, plugin))!,
    null,
    ws.panes.readView(ws.ops.focused(ws.state).id),
    intent,
  );
  ws.collapsePluginStage(plugin);
}

function forgetRecord(ws: OpeningsWorkspace, plugin: string) {
  if (!plugin || !ws.openRecords[plugin]) return false;
  delete ws.openRecords[plugin];
  ws.saveRecords();
  return true;
}

function recallOpening(ws: OpeningsWorkspace, plugin: string, itemId?: string) {
  const at = ws.ops.locate(ws.state, plugin, itemId);
  if (!at || at.paneId === ws.ops.focused(ws.state).id) return false;
  ws.showToast?.(
    globalThis.t.text(
      at.side
        ? "workbench.tab-workspace-plugins.already-open-right-went-there"
        : "workbench.tab-workspace-plugins.already-open-another-pane-went-there",
    ),
  );
  if (at.side) {
    ws.column = "side";
    ws.sidePane?.open(at.side);
    return true;
  }
  ws.state.focusedPaneId = at.paneId;
  ws.column = "main";
  return false;
}

function recordRootOf(ws: OpeningsWorkspace) {
  if (ws.state.exclusive) return null;
  const side = ws.places.sideColumn() && ws.ops.sideFront(ws.state);
  return side && side.kind === "pane" ? sideRootOf(side.id) : ws.panes.focusedRoot;
}

function writeSideView(ws: OpeningsWorkspace, tab: Tab, view?: string) {
  if (view === undefined) delete tab.view;
  else tab.view = view;
  sideRootOf(tab.id)!.dataset.paneView = view || "";
  ws.panes.persist();
}

function selectSideView(ws: OpeningsWorkspace, tab: Tab, selection: SurfaceSelection) {
  if (
    !projectOwnSurfaceView(
      ws,
      (p) => directoryOf(ws, p),
      (p) => topLevelSurface(ws, p),
      null,
      tab.plugin,
      selection,
      { id: tab.id, kind: tab.item ? "item" : "plugin", itemId: tab.item },
    )
  )
    return false;
  writeSideView(ws, tab, selection.id);
  return true;
}

function selectPluginView(ws: OpeningsWorkspace, pane: Pane, plugin: string, selection: SurfaceSelection) {
  const tab =
    pane.tabs.find((item) => item.id === pane.activeTabId) ||
    pane.tabs.find((item) => item.kind === "plugin" && item.plugin === plugin);
  if (!tab || tab.plugin !== plugin) return false;
  if (selection.intent === "select") {
    if (!ws.ops.writeView(ws.state, pane.id, selection.id, tab.id)) return false;
    ws.panes.persist();
  } else if (!ws.panes.writeView(pane.id, selection.id!, tab.id)) return false;
  return projectOwnSurfaceView(
    ws,
    (p) => directoryOf(ws, p),
    (p) => topLevelSurface(ws, p),
    pane,
    plugin,
    selection,
    tab,
  );
}

/**
 * A page that is the person's own (`HostSurfaceRegistration.personal`) opens in their space, from whichever project it is asked for.
 * An address that asked for it is replaced, so going back does not come through here again.
 */
export function opensInPersonalSpace(plugin: string, from: "press" | "address" = "press"): boolean {
  if (document.body.dataset.projectId === PERSONAL_SPACE_PROJECT_ID || !findTopLevelSurface(plugin)?.hasAttribute("data-personal-page")) return false;
  const there = objectLink(PERSONAL_SPACE_PROJECT_ID, { surface: plugin });
  if (from === "address") location.replace(there);
  else location.assign(there);
  return true;
}

function openPluginInWorkspace(ws: OpeningsWorkspace, plugin: string, view?: string, panel?: string, file?: unknown, directory?: SurfaceSelection["directory"]) {
  if (opensInPersonalSpace(plugin)) return;
  if (ws.openInSide(plugin)) return;
  if (settingsPageOf(ws, plugin)) return void openSettingsPageEvent(plugin);
  if (recallOpening(ws, plugin)) {
    const tab = ws.ops.sideFront(ws.state);
    if (typeof view === "string" && tab?.kind === "pane" && tab.plugin === plugin && sideRootOf(tab.id)) {
      writeSideView(ws, tab, view);
      selectSurfaceItem(ws, sideRootOf(tab.id)!, null, view, "open", panel, directory);
    }
    return;
  }
  ws.state.focusedPaneId = ws.ops.focused(ws.state).id;
  ws.column = "main";
  ws.ops.openPlugin(ws.state, plugin);
  const pane = ws.ops.focused(ws.state);
  ws.panes.apply(pane);
  ws.panes.persist();
  void ws.host.prepareSurface?.(paneSurfaceOf(ws, pane, plugin) as HTMLElement, "open");
  if (typeof view === "string")
    selectPluginView(ws, pane, plugin, { id: view, panel, intent: "open", ...(file ? { file } : {}), directory });
  ws.setMobileView("document");
}

const jumpToRecordInWorkspace = (ws: OpeningsWorkspace, plugin: string, itemId: string, quiet?: boolean) =>
  jumpToSurfaceRecord(
    ws,
    () => recordRootOf(ws),
    (p) => forgetRecord(ws, p),
    plugin,
    itemId,
    quiet,
  );

const askedKey = (plugin: string, itemId: string) => JSON.stringify([plugin, itemId]);
function openItemInWorkspace(
  ws: OpeningsWorkspace,
  plugin: string,
  itemId: string,
  title?: string,
  view?: string,
  opened?: { from?: string; focus?: boolean; at?: string } | string,
) {
  if (plugin === "home") return openPluginInWorkspace(ws, plugin);
  // A place asked for earlier and not shown is not where this opening goes.
  if (typeof opened === "object" && opened.at) ws.askedAt.set(askedKey(plugin, itemId), opened.at); else ws.askedAt.delete(askedKey(plugin, itemId));
  const from = opened && typeof opened === "object" && typeof opened.from === "string" ? opened.from : undefined;
  if (ws.openInSide(plugin, itemId, title) || ws.openItemInSide(plugin, itemId, title, from)) return;
  const focus = typeof opened === "object" && opened?.focus;
  if (recallOpening(ws, plugin, itemId)) {
    const root = focus && recordRootOf(ws);
    if (root && root.dataset.workSurface === plugin) selectSurfaceItem(ws, root, itemId, view, "open");
    return;
  }
  ws.column = "main";
  const tab = ws.ops.openItem(ws.state, plugin, itemId, titleForItem(ws, plugin, itemId, title));
  if (view !== undefined) ws.ops.writeView(ws.state, ws.ops.focused(ws.state).id, view, tab.id);
  const pane = ws.ops.focused(ws.state);
  const current = paneSurfaceOf(ws, pane, plugin);
  if (current) {
    delete (current as HTMLElement).dataset.paneKey;
    // The tab now has the opener's name for it. The page is told every time, also right after the last, so that it can say the newest.
    ws.lastSelection.delete(current as HTMLElement);
  }
  ws.panes.apply(focus ? pane : undefined);
  ws.panes.persist();
  void ws.host.prepareSurface?.(paneSurfaceOf(ws, ws.ops.focused(ws.state), plugin) as HTMLElement, "open");
  ws.setMobileView("document");
}

function createViewAndRecordActions(workspace: OpeningsWorkspace) {
  return {
    openPluginRecord(plugin: string, itemId?: string, page?: number) {
      const spec = workspace.searchRowOf(plugin) || [plugin, "[data-record-row-none]", "none"];
      if (typeof itemId !== "string" || !itemId) return;
      if (workspace.openInSide(plugin, itemId, undefined, page)) return;
      workspace.cancelRecordJump?.();
      if (settingsPageOf(workspace, plugin)) {
        const page = document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(plugin) + '"]')!;
        openSettingsPageEvent(plugin);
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
      openPluginInWorkspace(workspace, plugin);
      jumpToRecordInWorkspace(workspace, plugin, itemId, false);
    },
    openView(origin: HTMLElement, selection: SurfaceSelection) {
      if (
        !origin?.isConnected ||
        origin.closest<HTMLElement>("[hidden]") ||
        !findOwnMainTemplate(workspace, origin, selection.surface)
      )
        return false;
      const plugin = origin.dataset.pluginClient!;
      const body = origin.closest<HTMLElement>("[data-side-pane-tab]");
      if (body) {
        const tab = workspace.state.side.blocks.find((block) => block.id === body.dataset.sidePaneTab);
        if (tab?.plugin !== plugin || !workspace.sidePane!.shows(tab.id)) return false;
        if (selection.intent !== "select" && tab.item) {
          openPluginInWorkspace(workspace, plugin, selection.id, selection.panel);
          return true;
        }
        return selectSideView(workspace, tab, selection);
      }
      const pane =
        workspace.panes.paneById(origin.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!) ||
        workspace.ops.focused(workspace.state);
      if (!pane) return false;
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId);
      if (selection.intent === "select" && workspace.ops.shownPlugin(pane) !== plugin) return false;
      if (workspace.ops.shownPlugin(pane) !== plugin || (selection.intent !== "select" && active?.kind === "item")) {
        workspace.state.focusedPaneId = pane.id;
        workspace.ops.openPlugin(workspace.state, plugin);
      }
      return selectPluginView(workspace, pane, plugin, selection);
    },
    setItemView(plugin: string, view: string, paneId?: string) {
      const side = workspace.state.side.blocks.find((block) => block.kind === "pane" && block.id === paneId);
      if (side) {
        if (side.item && side.plugin === plugin && workspace.sidePane!.shows(side.id))
          writeSideView(workspace, side, view);
        return;
      }
      const pane = paneId ? workspace.panes.paneById(paneId) : workspace.ops.focused(workspace.state);
      const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
      if (tab?.plugin !== plugin || tab.kind !== "item") return;
      workspace.panes.writeView(pane!.id, view, tab.id);
    },
    closeItem(plugin: string, itemId?: string, show?: { itemId: string; title: string }) {
      let closed = false;
      for (const pane of [...workspace.state.panes]) {
        const ids = pane.tabs.filter((tab) => tab.plugin === plugin && tab.kind === "item" && tab.itemId === itemId).map((tab) => tab.id);
        // As the person's own close: what was in front before it comes back, not whatever stands next to it.
        for (const id of ids) workspace.places.closeTabBack(pane.id, id);
        closed ||= ids.length > 0;
        // Half a window that held it and nothing else goes with it: the plugin's own page was only ever behind it there.
        if (ids.length && workspace.state.panes.length > 1 && workspace.state.panes.includes(pane) && pane.tabs.every((tab) => tab.kind === "plugin" && tab.plugin === plugin))
          workspace.ops.closePane(workspace.state, pane.id);
      }
      const moved = workspace.state.side.blocks.find(
        (tab) => tab.kind === "pane" && tab.plugin === plugin && tab.item === itemId,
      );
      if (moved) {
        workspace.ops.closeSide(workspace.state, moved.id);
        workspace.sidePane!.restore();
        closed = true;
      }
      if (workspace.openRecords[plugin] === itemId) forgetRecord(workspace, plugin);
      if (closed) {
        workspace.panes.apply();
        workspace.panes.persist();
      }
      if (!show) return;
      // It comes in place of what closed, so going to the half it stands in is no surprise to announce.
      const at = workspace.ops.locate(workspace.state, plugin, show.itemId);
      if (at && !at.side) {
        workspace.state.focusedPaneId = at.paneId;
        workspace.column = "main";
      }
      openItemInWorkspace(workspace, plugin, show.itemId, show.title);
    },
  };
}

/** Plugin pages and the records on them: which surface a plugin shows, opening a plugin, a record or an item (here or beside), and closing an item. */
export function createOpenings(workspace: OpeningsWorkspace) {
  const openPlugin = (plugin: string, view?: string, panel?: string, file?: unknown, directory?: SurfaceSelection["directory"]) =>
    openPluginInWorkspace(workspace, plugin, view, panel, file, directory);
  const openItem = (
    plugin: string,
    itemId: string,
    title?: string,
    view?: string,
    opened?: { from?: string; focus?: boolean; at?: string } | string,
  ) => openItemInWorkspace(workspace, plugin, itemId, title, view, opened);
  const navActions = {
    openSettingsPageEvent,
    findTopLevelSurface,
    findOwnMainTemplate: (origin: HTMLElement, surface: string | undefined) =>
      findOwnMainTemplate(workspace, origin, surface),
    openItem,
    openPlugin,
    selectSideView: (tab: Tab, selection: SurfaceSelection) => selectSideView(workspace, tab, selection),
    selectPluginView: (pane: Pane, plugin: string, selection: SurfaceSelection) =>
      selectPluginView(workspace, pane, plugin, selection),
  };
  return {
    recordRoot: () => recordRootOf(workspace),
    selectItem: (
      surface: HTMLElement,
      itemId: string | null,
      view: string | undefined,
      intent = "restore",
      panel?: string,
    ) => selectSurfaceItem(workspace, surface, itemId, view, intent, panel),
    findTopLevelSurface,
    directoryOf: (plugin: string) => directoryOf(workspace, plugin),
    applyPluginDefault: (plugin: string, targetSurface?: HTMLElement, intent = "restore") =>
      applyPluginDefault(workspace, plugin, targetSurface, intent),
    forgetRecord: (plugin: string) => forgetRecord(workspace, plugin),
    topLevelSurface: (plugin: string) => topLevelSurface(workspace, plugin),
    jumpToRecord: (plugin: string, itemId: string, quiet?: boolean) =>
      jumpToRecordInWorkspace(workspace, plugin, itemId, quiet),
    recall: (plugin: string, itemId?: string) => recallOpening(workspace, plugin, itemId),
    titleForItem: (plugin: string, itemId: string, fallback?: string) =>
      titleForItem(workspace, plugin, itemId, fallback),
    openPlugin,
    openItem,
    showSideObject: (body: HTMLElement, tab: Tab, shown: boolean) =>
      showSideObjectSurface(
        workspace,
        (s, i, v, intent, p) => selectSurfaceItem(workspace, s, i, v, intent, p),
        body,
        tab,
        shown,
      ),
    reopenRecord(plugin: string) {
      const itemId = workspace.openRecords[plugin];
      if (!itemId || workspace.state.panes.length > 1) return;
      const root = workspace.panes.focusedRoot,
        opening = workspace.clones.mountedObjects.get(root!);
      if (!root || root.dataset.expanded === "true") return;
      setTimeout(() => {
        if (
          recordRootOf(workspace) === root &&
          workspace.clones.mountedObjects.get(root) === opening &&
          (!opening || !workspace.clones.targetedOpenings.has(opening)) &&
          workspace.openRecords[plugin] === itemId
        )
          jumpToRecordInWorkspace(workspace, plugin, itemId, true);
      }, 0);
    },
    resetPluginPage(plugin: string) {
      if (!plugin) return;
      workspace.cancelRecordJump?.();
      const had = forgetRecord(workspace, plugin);
      applyPluginDefault(workspace, plugin, undefined, "reset");
      workspace.surfaceShows.set(plugin, "page");
      if (had) workspace.places.notePlace();
    },
    openBeside(plugin: string, itemId?: string, title?: string) {
      if (workspace.openInSide(plugin, itemId, title)) return;
      if (workspace.panes.narrow()) {
        if (itemId) openItem(plugin, itemId, title!);
        else openPlugin(plugin);
        return;
      }
      workspace.column = "main";
      workspace.ops.openBeside(
        workspace.state,
        plugin,
        (itemId || null)!,
        itemId ? titleForItem(workspace, plugin, itemId, title) : undefined,
      );
      workspace.panes.apply();
      workspace.panes.persist();
      requestTransfer({ to: { kind: "plugin", plugin_id: plugin } });
    },
    removeSettingsPages() {
      for (const pane of workspace.state.panes || []) {
        if (settingsPageOf(workspace, pane.viewPlugin!)) pane.viewPlugin = null;
        pane.tabs = (pane.tabs || []).filter((tab) => !settingsPageOf(workspace, tab.plugin));
        if (pane.activeTabId && !pane.tabs.some((tab) => tab.id === pane.activeTabId))
          pane.activeTabId = pane.tabs[0]?.id || null;
      }
      workspace.ops.normalizeLayout(workspace.state);
    },
    homeNavigationFrom(source: HTMLElement) {
      const pane = workspace.panes.paneById(source.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!)!;
      return (result: unknown) =>
        source.isConnected &&
        !source.closest<HTMLElement>("[hidden]") &&
        source.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane === pane?.id &&
        openHomeDestination(workspace, navActions, result, pane);
    },
    positionNavigationFrom(source: HTMLElement) {
      const holder = source.ownerDocument.defaultView?.frameElement,
        node = holder || source;
      const pane =
          workspace.panes.paneById(node.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!) ||
          workspace.ops.focused(workspace.state),
        tab = pane?.activeTabId;
      return (result: unknown) =>
        source.isConnected &&
        node.isConnected &&
        !source.closest<HTMLElement>("[hidden]") &&
        !node.closest<HTMLElement>("[hidden]") &&
        pane?.activeTabId === tab &&
        openHomeDestination(workspace, navActions, result, pane, false);
    },
    ...createColumnMoveActions(workspace, new WeakSet<HTMLElement>()),
    ...createViewAndRecordActions(workspace),
  };
}

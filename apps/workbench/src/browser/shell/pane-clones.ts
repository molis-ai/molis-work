import type { FrameHost, FrameScope } from "../plugin-frame/types.js";
import {
  type ClosedTab,
  loadArtifactCloneView,
  type Pane,
  stripDuplicateIds,
  type Tab,
  type TabOps,
  type Workspace,
  type WorkspaceState,
} from "./ports.js";
import { requestTransfer } from "./spatial-transfer.js";

type ClonesWorkspace = Pick<
  Workspace,
  "panesEl" | "plugins" | "host" | "removedPlugin" | "pool" | "panes" | "ops" | "systemTabs" | "state"
>;
type Opening = ReturnType<NonNullable<FrameHost["mountObject"]>> & { itemId?: string };

const RUNTIME_SURFACE_ATTRS = [
  "data-ui-client-state",
  "data-plugin-page",
  "data-expanded",
  "data-assistant-context",
  "data-preview-tab",
  "data-preview-view",
  "data-preview-directory",
  "data-pane-tab",
  "data-pane-key",
  "data-pane-view",
  "data-pane-clone",
  "aria-busy",
];

const ownerOfSurface = (node: HTMLElement) =>
  node.dataset.installedPlugin || node.dataset.pluginOwner || node.dataset.pluginClient;

function makeFramedTemplate(surface: HTMLElement) {
  const clone = surface.cloneNode(false) as HTMLElement;
  stripDuplicateIds(clone);
  RUNTIME_SURFACE_ATTRS.forEach((attr) => clone.removeAttribute(attr));
  clone.hidden = true;
  clone.inert = false;
  clone.setAttribute("data-deferred-surface", "");
  surface
    .querySelectorAll<HTMLTemplateElement>(
      ":scope > script[data-platform-content], :scope > script[data-plugin-initial], :scope > script[data-plugin-help], :scope > template[data-deferred-content]",
    )
    .forEach((child) => clone.append(child.cloneNode(true)));
  return clone;
}

function makeStaticTemplate(surface: HTMLElement, id: string) {
  const copy = surface.cloneNode(true) as HTMLElement;
  stripDuplicateIds(copy);
  RUNTIME_SURFACE_ATTRS.forEach((attr) => copy.removeAttribute(attr));
  if (id === "home") {
    copy
      .querySelectorAll<HTMLElement>("[data-home-groups], [data-home-status], [data-home-margin], [data-home-version], [data-home-bar]")
      .forEach((el) => el.replaceChildren());
  } else if (id === "materials") {
    copy
      .querySelectorAll<HTMLElement>(
        "[data-materials-stage-body], [data-materials-stage-title], [data-materials-stage-meta], [data-stage-materials-held], [data-stage-materials-problem]",
      )
      .forEach((el) => el.replaceChildren());
  } else if (id === "artifacts") {
    copy.querySelectorAll<HTMLElement>("[data-artifact-directory], [data-artifact-detail]").forEach((el) => {
      delete el.dataset.artifactFragmentPath;
      el.replaceChildren();
    });
  }
  copy.hidden = true;
  return copy;
}

function captureAllSurfaceTemplates(surfaceTemplates: Map<string, HTMLElement>) {
  document.querySelectorAll<HTMLElement>("[data-work-surface]:not([data-pane-clone])").forEach((surface) => {
    if (surface.closest<HTMLElement>("[data-surface-host]")) return;
    const id = surface.dataset.workSurface;
    if (!id) return;
    const framed =
      surface.hasAttribute("data-deferred-surface") ||
      surface.dataset.pluginClient ||
      surface.dataset.installedPlugin ||
      surface.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]");
    if (framed) {
      if (!surfaceTemplates.has(id)) surfaceTemplates.set(id, makeFramedTemplate(surface));
    } else if (!surfaceTemplates.has(id) && (id === "home" || id === "artifacts" || id === "materials")) {
      surfaceTemplates.set(id, makeStaticTemplate(surface, id));
    }
  });
}

function promoteSurvivingCloneNodes(
  workspace: ClonesWorkspace,
  surfaceTemplates: Map<string, HTMLElement>,
  removedCanonicalIds: Set<string>,
) {
  const livePlugins = new Set<string>();
  document.querySelectorAll<HTMLElement>("[data-work-surface]:not([data-pane-clone])").forEach((el) => {
    if (!el.closest<HTMLElement>("[data-surface-host]") && el.dataset.workSurface)
      livePlugins.add(el.dataset.workSurface);
  });
  workspace.panesEl
    .querySelectorAll<HTMLElement>("[data-work-surface][data-pane-clone]:not([data-surface-host])")
    .forEach((el) => {
      const id = el.dataset.workSurface;
      if (id && !livePlugins.has(id) && !workspace.removedPlugin(id)) {
        el.removeAttribute("data-pane-clone");
        livePlugins.add(id);
      }
    });
  removedCanonicalIds?.forEach((id) => {
    if (id.startsWith("__") || livePlugins.has(id) || workspace.removedPlugin(id)) return;
    const tpl = surfaceTemplates.get(id);
    if (!tpl) return;
    const restored = tpl.cloneNode(true) as HTMLElement;
    restored.hidden = true;
    workspace.pool.append(restored);
    livePlugins.add(id);
  });
}

function resolvePaneSurfaceNode(
  workspace: ClonesWorkspace,
  surfaceTemplates: Map<string, HTMLElement>,
  isFramedSurface: (plugin: string, canonical: HTMLElement | null) => boolean,
  pane: Pane,
  body: HTMLElement,
  tab: Tab | undefined | null,
  viewPlugin: string | null,
  frameKey: string,
  paneKey: string,
  claimed: Set<Element>,
) {
  if (tab?.kind === "system") return workspace.systemTabs.root(tab);
  const plugin = tab ? tab.plugin : viewPlugin;
  if (!plugin) return null;
  const canonical = workspace.plugins.findTopLevelSurface(plugin);
  if (isFramedSurface(plugin, canonical)) {
    const roots = [...body.children].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.workSurface === plugin && !claimed.has(el),
    );
    const existing = roots.find((el) => el.dataset.paneTab === frameKey);
    if (existing) return existing;
    if (workspace.state.panes.length < 2) {
      const reusable = roots.find(
        (el) =>
          !pane.tabs.some(
            (item) =>
              item.kind === "item" &&
              item.id !== el.dataset.paneTab &&
              workspace.ops.tabKey(item) === el.dataset.paneKey,
          ),
      );
      if (reusable) return reusable;
    }
    const canonicalHasLiveFrame = Boolean(
      canonical?.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]") ||
        canonical?.dataset.uiClientState === "loading",
    );
    const canonicalInOtherPane = Boolean(
      canonical &&
        canonical.parentElement !== workspace.pool &&
        canonical.parentElement !== body &&
        canonical.closest<HTMLElement>("[data-tab-pane], [data-parked-tab]"),
    );
    const canonicalInThisPaneOtherTab = Boolean(
      canonical &&
        canonical.parentElement === body &&
        canonical.dataset.paneTab &&
        canonical.dataset.paneTab !== frameKey &&
        (pane.tabs.some((item) => item.id === canonical.dataset.paneTab) ||
          canonical.dataset.paneTab === pane.id + ":view"),
    );
    if (
      canonical &&
      !claimed.has(canonical) &&
      (!canonicalHasLiveFrame || canonical.parentElement === body) &&
      !canonicalInOtherPane &&
      !canonicalInThisPaneOtherTab
    ) {
      return canonical;
    }
    const tpl = surfaceTemplates.get(plugin) || (canonical ? makeFramedTemplate(canonical) : null);
    if (!tpl) return canonical;
    const clone = tpl.cloneNode(true) as HTMLElement;
    clone.setAttribute("data-pane-clone", "true");
    clone.dataset.paneTab = frameKey || "";
    clone.dataset.paneKey = paneKey;
    return clone;
  }
  if (canonical && !claimed.has(canonical) && (canonical.parentElement === body || workspace.state.panes.length < 2))
    return canonical;
  const existing =
    body && [...body.children].find((el) => (el as HTMLElement).dataset.workSurface === plugin && !claimed.has(el));
  if (existing) return existing as HTMLElement;
  if (
    canonical &&
    !claimed.has(canonical) &&
    (canonical.parentElement === workspace.pool || !canonical.closest<HTMLElement>("[data-tab-pane]"))
  ) {
    return canonical;
  }
  const tpl = surfaceTemplates.get(plugin);
  if (!tpl) return canonical;
  const clone = tpl.cloneNode(true) as HTMLElement;
  clone.setAttribute("data-pane-clone", "true");
  clone.dataset.paneTab = frameKey || "";
  clone.dataset.paneKey = paneKey;
  return clone;
}

function mountSurfaceObject(
  workspace: ClonesWorkspace,
  ctx: {
    surfaceTemplates: Map<string, HTMLElement>;
    mountedObjects: WeakMap<HTMLElement, Opening>;
    stopArtifactClone(node: HTMLElement): void;
    loadArtifactClone(surface: HTMLElement, itemId: string, refresh?: boolean): Promise<boolean | undefined>;
    mountObject: FrameHost["mountObject"];
  },
  container: HTMLElement,
  { plugin, surface, itemId, view, placeKey, reason, record }: Parameters<NonNullable<FrameHost["mountObject"]>>[1],
  selected?: HTMLElement,
  select = workspace.plugins.selectItem,
) {
  const { surfaceTemplates, mountedObjects, stopArtifactClone, loadArtifactClone } = ctx;
  const node = selected || (surfaceTemplates.get(surface)?.cloneNode(true) as HTMLElement | undefined);
  const artifact =
    !selected &&
    surface === "artifacts" &&
    container.dataset.pluginEmbedded === surface &&
    node?.hasAttribute("data-artifact-stage-shell");
  if (
    !node ||
    !container.isConnected ||
    !plugin ||
    !placeKey ||
    node.dataset.workSurface !== surface ||
    (artifact ? "system.artifacts" : ownerOfSurface(node)) !== plugin
  ) {
    throw new Error("Object view unavailable");
  }
  // Only live mounts above this slot are ancestors. Siblings and other panes may show the same object.
  const objectId = itemId ?? record?.request.id;
  if (objectId) {
    for (let parent: HTMLElement | null = container; parent; parent = parent.parentElement) {
      if (parent.dataset.workSurface === surface && mountedObjects.get(parent)?.itemId === objectId)
        throw new DOMException("Cannot embed an ancestor object", "HierarchyRequestError");
    }
  }
  if (container.hasAttribute("data-plugin-embedded") && container.parentElement?.dataset.workSurface === surface)
    throw new Error("An embed requires another surface");
  const live = mountedObjects.get(node);
  if (live && node.dataset.paneTab === placeKey && node.parentElement !== container) {
    const mover = container as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
    if (typeof mover.moveBefore === "function") mover.moveBefore(node, null);
    else container.insertBefore(node, null);
    live.setVisible(true);
    return live;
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
  let client: FrameScope | undefined, finish!: (value: boolean) => void;
  const handle: Opening = {
    root: node,
    itemId: objectId,
    ready: new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
    setVisible(shown: boolean) {
      if (current()) node.hidden = !shown;
    },
    dispose() {
      if (!current()) return;
      mountedObjects.delete(node);
      finish(false);
      if (artifact) stopArtifactClone(node);
      client?.dispose();
      node.remove();
    },
  };
  mountedObjects.set(node, handle);
  if (artifact) {
    void loadArtifactClone(node, "/artifacts/versions/" + encodeURIComponent(itemId!)).then((shown) =>
      finish(Boolean(shown)),
    );
    return handle;
  }
  void workspace.host.prepareSurface(node, { intent, mountObject: ctx.mountObject })!.then((mounted) => {
    if (typeof mounted === "object" && mounted?.alive && current()) client = mounted;
    finish(Boolean(client));
  });
  select(node, (itemId ?? null)!, view, intent);
  if (
    record &&
    document.dispatchEvent(
      new CustomEvent("molis-work:open-record", { cancelable: true, detail: { ...record, surface, root: node } }),
    )
  )
    record.reply(false);
  return handle;
}

function prunePaneCloneNodes(
  workspace: ClonesWorkspace,
  mountedObjects: WeakMap<HTMLElement, Opening>,
  disposeClone: (node: HTMLElement) => void,
  removedCanonicalIds: Set<string>,
) {
  workspace.panesEl.querySelectorAll<HTMLElement>("[data-tab-pane]").forEach((section) => {
    const pane = workspace.panes.paneById(section.dataset.tabPane!);
    const activeKey = pane ? workspace.panes.paneFrameKey(pane) : null;
    const activeTab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
    const activePaneKey = pane
      ? activeTab
        ? workspace.ops.tabKey(activeTab)
        : "plugin:" + (pane.viewPlugin || "home")
      : null;
    const body = section.querySelector<HTMLElement>("[data-tab-pane-body]");
    if (!pane || !body) return;
    [...body.children].forEach((node) => {
      const clone = node.hasAttribute("data-pane-clone");
      if (!clone && !mountedObjects.has(node as HTMLElement)) return;
      const tabKey = (node as HTMLElement).dataset.paneTab;
      const isViewClone = tabKey === pane.id + ":view";
      const isActive = Boolean(
        tabKey && tabKey === activeKey && (!isViewClone || (node as HTMLElement).dataset.paneKey === activePaneKey),
      );
      const kept = isActive || Boolean(tabKey && (pane.tabs.some((item) => item.id === tabKey) || isViewClone));
      if (!kept) {
        if (!clone) removedCanonicalIds.add((node as HTMLElement).dataset.workSurface!);
        disposeClone(node as HTMLElement);
      }
    });
  });
}

/**
 * Single-document multi-pane surface cloning and template management (102-1).
 * Keeps each tab's live Layer 2 plugin iframe across moves between columns, while letting
 * CSS Grid split panes host independent instances of framed plugins, Home, Materials, and Artifacts.
 */
export function createClones(workspace: ClonesWorkspace) {
  const surfaceTemplates = new Map<string, HTMLElement>();
  const mountedObjects = new WeakMap<HTMLElement, Opening>();
  const targetedOpenings = new WeakSet<Opening>();
  const mountedHomeClones = new WeakMap<HTMLElement, ReturnType<typeof workspace.host.mountHomeClone>>();
  const mountedMaterialsClones = new WeakMap<HTMLElement, ReturnType<typeof workspace.host.mountMaterialsClone>>();
  const artifactCloneRequests = new WeakMap<HTMLElement, AbortController>();

  document.addEventListener(
    "molis-work:select-item",
    (event) => {
      const opening = mountedObjects.get(event.target as HTMLElement);
      if (!opening) return;
      const detail = (event as CustomEvent).detail;
      if (detail?.intent === "restore") {
        if (targetedOpenings.has(opening)) event.stopImmediatePropagation();
      } else if (detail?.itemId || detail?.view || detail?.panel) targetedOpenings.add(opening);
    },
    true,
  );
  const stopArtifactClone = (node: HTMLElement) => {
    artifactCloneRequests.get(node)?.abort();
    artifactCloneRequests.delete(node);
  };
  const loadArtifactClone = (surface: HTMLElement, itemId: string, refresh = false) =>
    loadArtifactCloneView(workspace.host, artifactCloneRequests, surface, itemId, refresh);
  const disposeClone = (node: HTMLElement) => {
    if (!node) return;
    const object = mountedObjects.get(node);
    if (object) return object.dispose();
    mountedHomeClones.get(node)?.dispose?.();
    mountedHomeClones.delete(node);
    mountedMaterialsClones.get(node)?.dispose?.();
    mountedMaterialsClones.delete(node);
    stopArtifactClone(node);
    node.remove();
  };
  const captureSurfaceTemplates = () => captureAllSurfaceTemplates(surfaceTemplates);
  captureSurfaceTemplates();
  const mountObject = (
    container: HTMLElement,
    spec: Parameters<NonNullable<FrameHost["mountObject"]>>[1],
    selected?: HTMLElement,
    select = workspace.plugins.selectItem,
  ): Opening =>
    mountSurfaceObject(
      workspace,
      { surfaceTemplates, mountedObjects, stopArtifactClone, loadArtifactClone, mountObject },
      container,
      spec,
      selected,
      select,
    );
  const isFramedSurface = (plugin: string, canonical: HTMLElement | null) =>
    Boolean(
      plugin &&
        plugin !== "home" &&
        plugin !== "artifacts" &&
        plugin !== "materials" &&
        (canonical?.hasAttribute("data-deferred-surface") ||
          canonical?.dataset.pluginClient ||
          canonical?.dataset.installedPlugin ||
          canonical?.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]") ||
          surfaceTemplates.has(plugin)),
    );
  document.addEventListener("molis-work:refresh-artifact-pane", (event) => {
    const detail = event.target as HTMLElement,
      surface = detail.closest?.<HTMLElement>("[data-pane-clone]");
    const path = detail.dataset.artifactFragmentPath;
    if (surface && path && detail === surface.querySelector<HTMLElement>("[data-artifact-detail]"))
      void loadArtifactClone(surface, path, true);
  });
  return {
    mountedObjects,
    targetedOpenings,
    disposeClone,
    ownerOf: ownerOfSurface,
    mountObject,
    isFramedSurface,
    mountedHomeClones,
    mountedMaterialsClones,
    loadArtifactClone,
    surfaceTemplates,
    captureSurfaceTemplates,
    syncHomeClones() {
      workspace.panesEl.querySelectorAll<HTMLElement>('[data-work-surface="home"][data-pane-clone]').forEach((node) => {
        mountedHomeClones.get(node)?.sync?.();
      });
    },
    dropRemovedTemplates(gone: string[]) {
      if (!Array.isArray(gone) || !gone.length) return;
      const removed = new Set(gone);
      surfaceTemplates.forEach((tpl, id) => {
        if (removed.has(id) || removed.has(ownerOfSurface(tpl)!)) surfaceTemplates.delete(id);
      });
      document.querySelectorAll<HTMLElement>("[data-work-surface][data-pane-clone]").forEach((el) => {
        const id = el.dataset.workSurface;
        if (removed.has(id!) || removed.has(ownerOfSurface(el)!)) disposeClone(el);
      });
    },
    promoteSurvivingClones: (removedCanonicalIds: Set<string>) =>
      promoteSurvivingCloneNodes(workspace, surfaceTemplates, removedCanonicalIds),
    // Decision 88 / D17: hidden open-tab clones are never evicted on a frame-count cap; only closed tabs are disposed.
    prunePaneClones: (removedCanonicalIds: Set<string>) =>
      prunePaneCloneNodes(workspace, mountedObjects, disposeClone, removedCanonicalIds),
    resolvePaneNode: (
      pane: Pane,
      body: HTMLElement,
      tab: Tab | undefined | null,
      viewPlugin: string | null,
      frameKey: string,
      paneKey: string,
      claimed: Set<Element>,
    ) =>
      resolvePaneSurfaceNode(
        workspace,
        surfaceTemplates,
        isFramedSurface,
        pane,
        body,
        tab,
        viewPlugin,
        frameKey,
        paneKey,
        claimed,
      ),
  };
}

interface ClosedEntry {
  record: ClosedTab;
  until: number;
  reopen?: () => boolean;
}
interface GroupHost {
  getState(): WorkspaceState;
  ops: TabOps;
  apply(): void;
  persist(): void;
  rows(plugin: string): string[] | null;
  editable(node: HTMLElement): boolean;
  appendTab(parent: HTMLElement, pane: Pane, tab: Tab): void;
  removed?(plugin: string): boolean;
}

/** The group colour of the workbench's own surfaces on the tab strip. Plugin groups use a single neutral tone after Decision 102 retired manifest `hue`. */
const SURFACE_HUES: Readonly<Record<string, string>> = {
  home: "gray",
  characters: "purple",
  workspace: "slate",
  settings: "steel",
};

function renderPluginGroupNode(
  parent: HTMLElement,
  pane: Pane,
  index: number,
  opts: {
    ops: TabOps;
    hueOf(plugin: string): string;
    shows(pane: Pane, tab: Tab): boolean;
    appendTab(parent: HTMLElement, pane: Pane, tab: Tab): void;
    removed(plugin: string): boolean;
  },
) {
  const first = pane.tabs[index];
  if (!opts.ops.isLoose(first)) return -1;
  const plugin = first.plugin;
  let end = index;
  while (end < pane.tabs.length && opts.ops.isLoose(pane.tabs[end]) && pane.tabs[end].plugin === plugin) end += 1;
  const members = pane.tabs.slice(index, end);
  const head = members.find((tab) => tab.kind === "plugin");
  if (!head) return -1;
  const wrap = document.createElement("div");
  wrap.className = "tab-group tab-plugin-group";
  wrap.dataset.pluginGroup = plugin;
  wrap.style.setProperty("--group-color", "var(--hue-" + opts.hueOf(plugin) + ")");
  wrap.dataset.active = String(members.some((tab) => tab.id === pane.activeTabId || opts.shows(pane, tab)));
  if (head.collapsed) wrap.dataset.collapsed = "true";
  const pages = document.createElement("div");
  pages.className = "tab-group-pages";
  members.forEach((tab) => opts.appendTab(pages, pane, tab));
  const items = members.length - 1;
  const trigger = pages.querySelector<HTMLElement>('[data-tab-kind="plugin"] .tab-item-trigger');
  if (trigger && items) {
    trigger.setAttribute("aria-expanded", String(!head.collapsed));
    trigger.setAttribute(
      "aria-label",
      trigger.getAttribute("aria-label") +
        " · " +
        globalThis.t.text("workbench.plugin-tab-groups.tabs-group-n", { n: items }),
    );
  }
  if (head.collapsed && items) {
    const count = document.createElement("span");
    count.className = "tab-group-count";
    count.textContent = String(items);
    count.title = globalThis.t.text("workbench.plugin-tab-groups.tabs-group-n", { n: items });
    count.setAttribute("aria-hidden", "true");
    pages.querySelector<HTMLElement>('[data-tab-kind="plugin"]')?.append(count);
  }
  if (opts.removed(plugin)) {
    wrap.dataset.groupState = "removed";
    const tag = document.createElement("span");
    tag.className = "tab-group-tag";
    tag.textContent = globalThis.t.text("workbench.plugin-tab-groups.removed");
    pages.append(tag);
  }
  wrap.append(pages);
  parent.append(wrap);
  return end;
}

function bindBackgroundRecordClicks(
  ops: TabOps,
  rows: (plugin: string) => string[] | null,
  openBehind: (plugin: string, itemId: string, title?: string, targetPaneId?: string) => void,
) {
  const openInBackground = (event: MouseEvent) => {
    if (
      (event.type === "click" && !(event.metaKey || event.ctrlKey)) ||
      (event.type === "auxclick" && event.button !== 1)
    )
      return;
    const target = event.target as HTMLElement | null;
    if (target?.nodeType !== 1 || target.closest("a[href], [data-tab-strip], [data-titlebar-tabs]")) return;
    const scope = target.closest<HTMLElement>("[data-record-owner], [data-work-surface], [data-plugin-section]");
    if (!scope) return;
    const plugin =
      scope.dataset.recordOwner || ops.pluginOfSurface((scope.dataset.workSurface || scope.dataset.pluginSection)!);
    const spec = rows(plugin);
    if (!spec) return;
    let row: HTMLElement | null;
    try {
      row = target.closest<HTMLElement>(spec[1]);
    } catch {
      return;
    }
    if (!row || !scope.contains(row)) return;
    const itemId = row.dataset[spec[2]];
    if (!itemId || (event.type === "click" && scope.contains(row.closest("[aria-multiselectable=true]")))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openBehind(
      plugin,
      itemId,
      row.getAttribute("data-frame-asset-title") || row.querySelector("strong")?.textContent?.trim() || itemId,
      target.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane,
    );
  };
  window.addEventListener("click", openInBackground, true);
  window.addEventListener("auxclick", openInBackground, true);
}

/**
 * Plugin groups on the tab strip: drawing a plugin's automatic group, the plugin tab as the current place, closing a
 * group with a way back, and ⌘/Ctrl- or middle-click on a record opening it as a tab in its group.
 */
export const createPluginGroups = ({
  getState,
  ops,
  apply,
  persist,
  rows,
  editable,
  appendTab,
  removed = () => false,
}: GroupHost) => {
  const hueOf = (plugin: string) => SURFACE_HUES[plugin] ?? "gray";
  const UNDO_MS = 6000;
  const closed: ClosedEntry[] = [];
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  const shows = (pane: Pane, tab: Tab) =>
    tab.kind === "plugin" && !pane.activeTabId && pane.viewPlugin === tab.plugin && !getState().exclusive;
  const render = (parent: HTMLElement, pane: Pane, index: number) =>
    renderPluginGroupNode(parent, pane, index, { ops, hueOf, shows, appendTab, removed });
  const undoLabel = (record: ClosedTab) =>
    globalThis.t.text("workbench.plugin-tab-groups.reopen-plugin", {
      plugin: (record.side ? record.title : ops.pluginTitle(record.plugin))!,
    });
  const close = (paneId: string, plugin: string) => {
    const record = ops.closePluginGroup(getState(), paneId, plugin);
    if (!record) return record;
    closed.push({ record, until: Date.now() + UNDO_MS });
    window.molisAnnounce?.(
      globalThis.t.text("workbench.plugin-tab-groups.closed-plugin-tab-group", { plugin: ops.pluginTitle(plugin) }) +
        " · " +
        undoLabel(record),
    );
    if (closed.length > 10) closed.shift();
    return record;
  };
  const keep = (record: ClosedTab, reopenIt: () => boolean) => {
    closed.push({ record, until: Date.now() + UNDO_MS, reopen: reopenIt });
    if (closed.length > 10) closed.shift();
  };
  const reopen = (entry = closed.at(-1)) => {
    if (!entry) return false;
    const at = closed.indexOf(entry);
    if (at < 0) return false;
    closed.splice(at, 1);
    if (entry.reopen) return entry.reopen() !== false;
    ops.reopenPluginGroup(getState(), entry.record);
    apply();
    persist();
    return true;
  };
  const undoChip = (paneId: string, expire: (chip: HTMLButtonElement) => void) => {
    const last = closed.at(-1);
    if (!last || last.record.paneId !== paneId) return null;
    const remaining = last.until - Date.now();
    if (remaining <= 0) return null;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tab-undo-chip";
    chip.dataset.tabUndo = "";
    chip.style.setProperty("--group-color", "var(--hue-" + hueOf(last.record.plugin) + ")");
    chip.innerHTML = '<svg aria-hidden="true"><use href="#icon-undo"></use></svg><span></span>';
    chip.querySelector("span")!.textContent = undoLabel(last.record);
    chip.setAttribute("aria-label", undoLabel(last.record));
    chip.title = undoLabel(last.record) + (/Mac|iPhone|iPad/.test(navigator.platform) ? " (⌘⇧T)" : " (Ctrl+Shift+T)");
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      reopen();
    });
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      if (chip.isConnected) expire(chip);
    }, remaining);
    return chip;
  };
  const menu = (
    paneId: string,
    tab: Tab,
    add: (label: string, icon: string, key: string, action: () => void) => void,
  ) => {
    if (tab.kind !== "plugin") return false;
    const pane = getState().panes.find((candidate) => candidate.id === paneId);
    const items = pane ? ops.pluginGroup(pane, tab.plugin).length - 1 : 0;
    if (items > 0)
      add(
        globalThis.t.text(
          tab.collapsed
            ? "workbench.plugin-tab-groups.expand-tab-group"
            : "workbench.plugin-tab-groups.collapse-tab-group",
        ),
        "chevron-down",
        "toggle-plugin-group",
        () => ops.togglePluginGroup(getState(), paneId, tab.plugin),
      );
    return true;
  };
  document.addEventListener("keydown", (event) => {
    if (
      event.key.toLowerCase() !== "t" ||
      !event.shiftKey ||
      event.altKey ||
      !(event.metaKey || event.ctrlKey) ||
      editable(event.target as HTMLElement)
    )
      return;
    if (reopen()) event.preventDefault();
  });
  const openBehind = (plugin: string, itemId: string, title?: string, targetPaneId?: string) => {
    const state = getState();
    const pane = (targetPaneId && state.panes.find((candidate) => candidate.id === targetPaneId)) || ops.focused(state);
    if (pane) state.focusedPaneId = pane.id;
    const before = { activeTabId: pane.activeTabId, viewPlugin: pane.viewPlugin },
      had = new Set(pane.tabs.map((tab) => tab.id));
    ops.openItem(state, plugin, itemId, title);
    pane.activeTabId = before.activeTabId;
    pane.viewPlugin = before.viewPlugin;
    apply();
    persist();
    const tab =
      pane.tabs.find((one) => !had.has(one.id)) ??
      pane.tabs.find((one) => one.plugin === plugin && one.itemId === itemId);
    if (tab) requestTransfer({ to: { kind: "tab-strip", tab_id: tab.id } });
  };
  bindBackgroundRecordClicks(ops, rows, openBehind);
  return {
    shows,
    render,
    close,
    keep,
    reopen,
    recent: () => closed.slice(-5).reverse(),
    undoChip,
    menu,
    hueOf,
    openBehind,
  };
};

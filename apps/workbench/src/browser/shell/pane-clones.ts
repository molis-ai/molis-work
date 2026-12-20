import type { Pane, Tab } from "./tabs.js";
import type { FrameHost, FrameScope } from "../plugin-frame/types.js";
import type { Workspace } from "./tab-workspace.js";

/**
 * Single-document multi-pane surface cloning and template management (102-1).
 * Keeps each tab's live Layer 2 plugin iframe across moves between columns, while letting
 * CSS Grid split panes host independent instances of framed plugins,
 * plugins that draw their own pages (their page client's paneRoot and paneTemplates), Home, and Artifacts in one top workbench document.
 */

export function createClones(
  workspace: Pick<Workspace, "panesEl" | "plugins" | "host" | "removedPlugin" | "pool" | "panes" | "ops" | "systemTabs" | "state">,
) {
  type Opening = ReturnType<NonNullable<FrameHost["mountObject"]>> & { itemId?: string };
  const surfaceTemplates = new Map<string, HTMLElement>();
  const mountedObjects = new WeakMap<HTMLElement, Opening>();
  const targetedOpenings = new WeakSet<Opening>();
  // Startup may finish on either side of frame ready. Its restore (the place's saved view, no record) belongs only to this
  // opening: it does not make the opening targeted, so the page can still reopen its last record, and it cannot clear a
  // selection or record already requested for it.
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
  const mountedHomeClones = new WeakMap<HTMLElement, ReturnType<typeof workspace.host.mountHomeClone>>();
  const mountedMaterialsClones = new WeakMap<HTMLElement, ReturnType<typeof workspace.host.mountMaterialsClone>>();
  const artifactCloneRequests = new WeakMap<HTMLElement, AbortController>();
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
  const stripDuplicateIds = (rootNode: HTMLElement) => {
    if (rootNode.id) rootNode.removeAttribute("id");
    rootNode.querySelectorAll<HTMLElement>("[id]").forEach((el) => el.removeAttribute("id"));
  };
  const makeFramedTemplate = (surface: HTMLElement) => {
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
      .forEach((child) => {
        clone.append(child.cloneNode(true));
      });
    return clone;
  };
  const makeStaticTemplate = (surface: HTMLElement, id: string) => {
    const copy = surface.cloneNode(true) as HTMLElement;
    stripDuplicateIds(copy);
    RUNTIME_SURFACE_ATTRS.forEach((attr) => copy.removeAttribute(attr));
    if (id === "home") {
      copy
        .querySelectorAll<HTMLElement>("[data-home-groups], [data-home-status], [data-home-margin], [data-home-version]")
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
  };
  const stopArtifactClone = (node: HTMLElement) => {
    artifactCloneRequests.get(node)?.abort();
    artifactCloneRequests.delete(node);
  };
  const disposeClone = (node: HTMLElement) => {
    if (!node) return;
    const object = mountedObjects.get(node);
    if (object) {
      object.dispose();
      return;
    }
    mountedHomeClones.get(node)?.dispose?.();
    mountedHomeClones.delete(node);
    mountedMaterialsClones.get(node)?.dispose?.();
    mountedMaterialsClones.delete(node);
    stopArtifactClone(node);
    node.remove();
  };
  const syncHomeClones = () => {
    workspace.panesEl.querySelectorAll<HTMLElement>('[data-work-surface="home"][data-pane-clone]').forEach((node) => {
      mountedHomeClones.get(node)?.sync?.();
    });
  };
  const captureSurfaceTemplates = () => {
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
        if (surfaceTemplates.has(id)) return;
        surfaceTemplates.set(id, makeFramedTemplate(surface));
      } else if (!surfaceTemplates.has(id) && (id === "home" || id === "artifacts" || id === "materials")) {
        surfaceTemplates.set(id, makeStaticTemplate(surface, id));
      }
    });
  };
  captureSurfaceTemplates();
  // Only the workspace supplies a selected root. A move of the same tab keeps the
  // browsing context, including its port, pending opening and edit. Independent slots
  // always start from a declaration, never another page's root or grant.
  const ownerOf = (node: HTMLElement) => node.dataset.installedPlugin || node.dataset.pluginOwner || node.dataset.pluginClient;
  const mountObject = (
    container: HTMLElement,
    { plugin, surface, itemId, view, placeKey, reason, record }: Parameters<NonNullable<FrameHost["mountObject"]>>[1],
    selected?: HTMLElement,
    select = workspace.plugins.selectItem,
  ) => {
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
      (artifact ? "system.artifacts" : ownerOf(node)) !== plugin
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
    const handle = {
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
        finish(false); // A closed view does not wait for a shared script still in flight.
        if (artifact) stopArtifactClone(node);
        client?.dispose();
        node.remove();
      },
    };
    mountedObjects.set(node, handle);
    if (artifact) {
      // A version embedded in a page uses the same project fragment and cancellation as a split pane.
      loadArtifactClone(node, "/artifacts/versions/" + encodeURIComponent(itemId!)).then((shown) => finish(Boolean(shown)));
      return handle;
    }
    workspace.host.prepareSurface(node, { intent, mountObject })!.then((mounted) => {
      if (typeof mounted === "object" && mounted?.alive && current()) client = mounted;
      finish(Boolean(client));
    });
    select(node, (itemId ?? null)!, view, intent);
    if (
      record &&
      document.dispatchEvent(
        new CustomEvent("molis-work:open-record", {
          cancelable: true,
          detail: { ...record, surface, root: node },
        }),
      )
    )
      record.reply(false);
    return handle;
  };
  const isFramedSurface = (plugin: string, canonical: HTMLElement) =>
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
  const dropRemovedTemplates = (gone: string[]) => {
    if (!Array.isArray(gone) || !gone.length) return;
    const removed = new Set(gone);
    surfaceTemplates.forEach((tpl, id) => {
      if (removed.has(id) || removed.has(ownerOf(tpl)!)) {
        surfaceTemplates.delete(id);
      }
    });
    document.querySelectorAll<HTMLElement>("[data-work-surface][data-pane-clone]").forEach((el) => {
      const id = el.dataset.workSurface;
      if (removed.has(id!) || removed.has(ownerOf(el)!)) {
        disposeClone(el);
      }
    });
  };
  const promoteSurvivingClones = (removedCanonicalIds: Set<string>) => {
    const livePlugins = new Set<string>();
    document.querySelectorAll<HTMLElement>("[data-work-surface]:not([data-pane-clone])").forEach((el) => {
      if (!el.closest<HTMLElement>("[data-surface-host]") && el.dataset.workSurface) livePlugins.add(el.dataset.workSurface);
    });
    workspace.panesEl.querySelectorAll<HTMLElement>("[data-work-surface][data-pane-clone]:not([data-surface-host])").forEach((el) => {
      const id = el.dataset.workSurface;
      if (id && !livePlugins.has(id) && !workspace.removedPlugin(id)) {
        el.removeAttribute("data-pane-clone");
        livePlugins.add(id);
      }
    });
    if (removedCanonicalIds?.size) {
      removedCanonicalIds.forEach((id) => {
        if (id.startsWith("__") || livePlugins.has(id) || workspace.removedPlugin(id)) return;
        const tpl = surfaceTemplates.get(id);
        if (!tpl) return;
        const restored = tpl.cloneNode(true) as HTMLElement;
        restored.hidden = true;
        workspace.pool.append(restored);
        livePlugins.add(id);
      });
    }
  };
  // Decision 88 / D17: hidden open-tab clones are never evicted on a frame-count cap; only closed tabs are disposed.
  function prunePaneClones(removedCanonicalIds: Set<string>) {
    workspace.panesEl.querySelectorAll<HTMLElement>("[data-tab-pane]").forEach((section) => {
      const pane = workspace.panes.paneById(section.dataset.tabPane!);
      const activeKey = pane ? workspace.panes.paneFrameKey(pane) : null;
      const activeTab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
      const activePaneKey = pane ? (activeTab ? workspace.ops.tabKey(activeTab) : "plugin:" + (pane.viewPlugin || "home")) : null;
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
  document.addEventListener("molis-work:refresh-artifact-pane", (event) => {
    const detail = event.target,
      surface = (detail as HTMLElement).closest?.<HTMLElement>("[data-pane-clone]");
    const path = (detail as HTMLElement).dataset.artifactFragmentPath;
    if (surface && path && detail === surface.querySelector<HTMLElement>("[data-artifact-detail]"))
      void loadArtifactClone(surface, path, true);
  });
  const loadArtifactClone = async (surface: HTMLElement, itemId: string, refresh = false) => {
    const routeFn = typeof workspace.host.route === "function" ? workspace.host.route : (p: string) => p;
    const base = routeFn("/artifacts");
    const raw = itemId || base;
    const path = !raw.startsWith(base) && raw.startsWith("/artifacts") ? routeFn(raw) : raw;
    const detail = surface.querySelector<HTMLElement>("[data-artifact-detail]");
    const directory = surface.querySelector<HTMLElement>("[data-artifact-directory]");
    if (!detail || !directory) return;
    if (!refresh && detail.dataset.artifactFragmentPath === path) return;
    delete detail.dataset.artifactFragmentPath;
    artifactCloneRequests.get(surface)?.abort();
    const controller = new AbortController();
    artifactCloneRequests.set(surface, controller);
    try {
      const html = await molisWorkRequest<string>(path, {
        as: "text",
        accept: [404],
        headers: { "x-molis-work-fragment": "artifact-workbench" },
        signal: controller.signal,
        fallback: globalThis.t.text("workbench.plugin-workbench.could-not-load-artifacts"),
      });
      if (artifactCloneRequests.get(surface) !== controller || !surface.isConnected) return;
      const tpl = document.createElement("template");
      tpl.innerHTML = html;
      const nextDir = tpl.content.querySelector<HTMLElement>("[data-artifact-directory]");
      const nextDetail = tpl.content.querySelector<HTMLElement>("[data-artifact-detail]");
      if (surface.parentElement?.hasAttribute("data-plugin-embedded")) {
        directory.hidden = true;
        nextDetail?.querySelector<HTMLElement>("[data-artifact-collapse]")?.remove();
      } else if (nextDir) {
        directory.replaceChildren(...nextDir.childNodes);
        stripDuplicateIds(directory);
      }
      if (nextDetail) {
        detail.replaceChildren(...nextDetail.childNodes);
        stripDuplicateIds(detail);
      }
      detail.dataset.artifactFragmentPath = path;
      const selected = Boolean(detail.querySelector<HTMLElement>("[data-artifact-id]"));
      const shellNode = surface.querySelector<HTMLElement>("[data-artifact-stage-shell]") || surface;
      shellNode.setAttribute("data-expanded", String(selected));
      if (detail.parentElement) detail.parentElement.hidden = !selected;
      return selected;
    } catch (error) {
      if (artifactCloneRequests.get(surface) !== controller || !surface.isConnected) return false;
      if (controller.signal.aborted || (error as { name?: string } | null)?.name === "AbortError") return false;
      const box = document.createElement("div");
      box.className = "mw-empty mw-empty--error";
      box.setAttribute("role", "alert");
      const message = document.createElement("p");
      molisWorkRequest.show(message, error, globalThis.t.text("workbench.plugin-workbench.could-not-load-artifacts"));
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "mw-btn mw-btn--secondary mw-btn--sm";
      retryButton.textContent = globalThis.t.text("common.control.retry");
      retryButton.addEventListener("click", () => {
        void loadArtifactClone(surface, path, true);
      });
      box.append(message, retryButton);
      const shellNode = surface.querySelector<HTMLElement>("[data-artifact-stage-shell]") || surface;
      if (surface.parentElement?.hasAttribute("data-plugin-embedded")) {
        directory.hidden = true;
        shellNode.setAttribute("data-expanded", "true");
        if (detail.parentElement) detail.parentElement.hidden = false;
        detail.replaceChildren(box);
      } else if (detail.parentElement && !detail.parentElement.hidden) {
        detail.replaceChildren(box);
      } else {
        shellNode.setAttribute("data-expanded", "false");
        directory.replaceChildren(box);
      }
      return false;
    } finally {
      if (artifactCloneRequests.get(surface) === controller) artifactCloneRequests.delete(surface);
    }
  };
  const resolvePaneNode = (
    pane: Pane,
    body: HTMLElement,
    tab: Tab | undefined | null,
    viewPlugin: string | null,
    frameKey: string,
    paneKey: string,
    claimed: Set<Element>,
  ) => {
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
      // Opening a record from its plugin page can reuse that client. A record with several
      // open copies needs a separate editor per place, even when they share one pane.
      if (workspace.state.panes.length < 2) {
        const reusable = roots.find((el) => !pane.tabs.some((item) =>
          item.kind === "item" && item.id !== el.dataset.paneTab && workspace.ops.tabKey(item) === el.dataset.paneKey,
        ));
        if (reusable) return reusable;
      }
      const canonicalHasLiveFrame = Boolean(
        canonical?.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]") || canonical?.dataset.uiClientState === "loading",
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
          (pane.tabs.some((item) => item.id === canonical.dataset.paneTab) || canonical.dataset.paneTab === pane.id + ":view"),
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
    if (canonical && !claimed.has(canonical) && (canonical.parentElement === body || workspace.state.panes.length < 2)) {
      return canonical;
    }
    const existing = body && [...body.children].find((el) => (el as HTMLElement).dataset.workSurface === plugin && !claimed.has(el));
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
  };
  return {
    mountedObjects,
    targetedOpenings,
    disposeClone,
    prunePaneClones,
    promoteSurvivingClones,
    resolvePaneNode,
    ownerOf,
    mountObject,
    isFramedSurface,
    mountedHomeClones,
    mountedMaterialsClones,
    loadArtifactClone,
    surfaceTemplates,
    dropRemovedTemplates,
    captureSurfaceTemplates,
    syncHomeClones,
  };
}

import { directorySurface, readClientPluginDirectory } from "../../client-directory.js";
import type { Shell } from "./initialization.js";

/** AP3 Workbench client segment: navigation-surfaces. The shell owns directory and work-surface switching (07-1 口径 11: the name
 * no longer says Feed, which left with FI-6). Plugin business clients live in their registered bundles. */

export function createNavigation(
  page: Pick<
    Shell,
    | "desktopDirectoryPanels"
    | "desktopWorkSurfaces"
    | "activeDesktopSurface"
    | "tabWorkspace"
    | "deferredClients"
    | "desktopSurfaceScroll"
    | "editing"
    | "immersiveNavigation"
    | "pluginWorkbench"
    | "queueSave"
    | "documents"
    | "uiScope"
    | "localPathname"
    | "route"
    | "workspace"
    | "treePane"
    | "desktopDirectoryOrigin"
  >,
) {
  const readSurfaceDirectory = readClientPluginDirectory;
  const resolveDirectorySurface = directorySurface;
  const canonicalSurface = (surface: string) => resolveDirectorySurface(readSurfaceDirectory(document), surface);
  const directoryPanelFor = (id: string) =>
    page.desktopDirectoryPanels.some((panel) => panel.dataset.directoryPanel === id) ? id : canonicalSurface(id);

  const scrollPaneOf = (surface: string) => page.desktopWorkSurfaces.find((item) => item.dataset.workSurface === surface);

  const setDesktopWorkSurface = (surface: string, persist = true, restoreScroll = true, intent = "open") => {
    if (!page.desktopWorkSurfaces.length) return false;
    const nextSurface =
      page.desktopWorkSurfaces.find((candidate) => candidate.dataset.workSurface === surface && candidate.isConnected) ||
      [...document.querySelectorAll<HTMLElement>('[data-work-surface="' + surface + '"]')].find(
        (candidate) => !candidate.closest<HTMLElement>("[data-surface-host]"),
      );
    if (!nextSurface) return false;
    const surfaceChanged = page.activeDesktopSurface !== surface;
    // Passive restore must not retry the current failed client, and pooled surfaces mount only once placed in a pane or cover.
    if (
      (!page.tabWorkspace || !nextSurface.closest<HTMLElement>("[data-tab-workspace-pool]")) &&
      (intent !== "restore" || surfaceChanged || nextSurface.dataset.uiClientState !== "failed")
    )
      void page.deferredClients?.prepare(nextSurface);
    if (page.activeDesktopSurface && surfaceChanged) {
      page.desktopSurfaceScroll[page.activeDesktopSurface] = scrollPaneOf(page.activeDesktopSurface)?.scrollTop || 0;
    }
    page.activeDesktopSurface = surface;
    document.body.dataset.desktopSurface = surface;
    if (!page.tabWorkspace) {
      page.desktopWorkSurfaces.forEach((candidate) => {
        if (candidate.closest<HTMLElement>("[data-surface-host]")) return;
        candidate.hidden = candidate !== nextSurface;
      });
    }
    document.querySelectorAll<HTMLElement>("[data-work-surface-open], [data-work-surface-link]").forEach((item) => {
      const active = (item.dataset.workSurfaceOpen || item.dataset.workSurfaceLink) === surface;
      item.classList.toggle("is-current", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
    if (surfaceChanged) page.editing.setWorkspaceMode("focus", false, true);
    page.immersiveNavigation?.sync();
    // The surface already shown, drawn again after a change elsewhere, stays where the person scrolled it.
    if (surfaceChanged || restoreScroll)
      requestAnimationFrame(() => {
        nextSurface.scrollTop = restoreScroll ? Number(page.desktopSurfaceScroll[surface] || 0) : 0;
      });
    page.pluginWorkbench?.open(surface);
    if (persist) page.queueSave();
    return true;
  };

  const directoryTabMode = () => "commit";
  let lastDirectoryOpen = { key: "", at: 0 };
  const openWorkbenchSurface = (surface: string, itemId?: string, title?: string, mode = "commit") => {
    if (!page.tabWorkspace) return false;
    if (surface === "market") {
      page.tabWorkspace.setExclusive(surface);
      return true;
    }
    surface = canonicalSurface(surface);
    if (itemId) page.tabWorkspace.openItem(surface, itemId, title!, undefined, mode);
    else page.tabWorkspace.openPlugin(surface, mode);
    return true;
  };
  const openDirectorySurface = (surface: string, itemId?: string, title?: string, clickEvent?: MouseEvent) => {
    const plugin = surface;
    const key = itemId ? plugin + ":item:" + itemId : plugin + ":view";
    const detail = Number(clickEvent?.detail || 0);
    if (detail > 1 && lastDirectoryOpen.key === key) return true;
    lastDirectoryOpen = { key, at: Date.now() };
    return openWorkbenchSurface(surface, itemId, title, directoryTabMode());
  };

  /* Opening a plugin's place from any entry (the switcher, the Dock, a strip's plugin tab, ?openSurface=) is this one call, so
       no entry presses another's button (specs/product-flow-governance §4.6.2, 口径 8). The origin is the switcher's entry for it,
       when there is one: its place in the directory decides whether the directory column opens. */
  const openSurfaceEntry = (surface: string, origin: HTMLElement | null = null, clickEvent?: MouseEvent) => {
    const directory = directoryPanelFor(surface);
    const nextDirectory = page.desktopDirectoryPanels.some((panel) => panel.dataset.directoryPanel === directory) ? directory : "root";
    setDesktopDirectory(nextDirectory, true, true, origin);
    const pluginId = origin?.dataset.pluginId;
    if (pluginId && pluginId !== "home" && pluginId !== "market" && nextDirectory !== "root")
      page.documents.setDirectoryCollapsed?.(false, false);
    if (!openDirectorySurface(surface, undefined, undefined, clickEvent)) setDesktopWorkSurface(canonicalSurface(surface), true, true);
    if (surface === "home" && page.uiScope === "current" && page.localPathname() !== "/") {
      history.pushState({ workSurface: "home" }, "", page.route("/"));
    }
    if (matchMedia("(max-width: 760px)").matches)
      page.editing.setMobileView(nextDirectory === "root" || surface === "home" || surface === "market" ? "document" : "tree");
  };

  const syncPluginDirectory = (directory: string) => {
    const empty = directory === "root";
    page.workspace.classList.toggle("is-plugin-directory-empty", empty);
    const panel = page.desktopDirectoryPanels.find((item) => item.dataset.directoryPanel === directory);
    const currentSection = panel?.closest<HTMLElement>("[data-plugin-section]")?.dataset.pluginSection;
    document.querySelectorAll<HTMLElement>("[data-plugin-section]").forEach((section) => {
      const show = !empty && section.dataset.pluginSection === currentSection;
      section.hidden = !show;
      if (show) {
        section.classList.add("is-expanded");
        section.dataset.pluginExpanded = "true";
      }
    });
  };

  const setPluginSectionExpanded = (id: string) => {
    const sectionId = directoryPanelFor(id);
    if (!page.desktopDirectoryPanels.some((panel) => panel.dataset.directoryPanel === sectionId)) return;
    page.documents.setDirectoryCollapsed?.(false, false);
    setDesktopDirectory(sectionId, true, false);
  };

  const setDesktopDirectory = (directory: string, persist = true, focusTarget = true, origin: HTMLElement | null = null) => {
    if (!page.desktopDirectoryPanels.length || !page.treePane?.dataset.desktopDirectory) return;
    directory = directoryPanelFor(directory);
    const available = new Set(page.desktopDirectoryPanels.map((panel) => panel.dataset.directoryPanel));
    const next = available.has(directory) || directory === "root" ? directory : "root";
    const current = page.treePane.dataset.desktopDirectory;
    if (current === "root" && next !== "root" && origin?.closest?.<HTMLElement>('[data-directory-panel="root"]')) {
      page.desktopDirectoryOrigin = origin;
    }
    page.treePane.dataset.desktopDirectory = next;
    for (const panel of page.desktopDirectoryPanels) {
      const id = panel.dataset.directoryPanel;
      if (panel.closest<HTMLElement>("[data-plugin-section]")) panel.hidden = id !== next;
    }
    syncPluginDirectory(next);
    if (
      next === "settings" ||
      next === "project-settings" ||
      (persist && origin?.closest?.<HTMLElement>("[data-plugin-strip]") && next !== "root")
    ) {
      page.documents.setDirectoryCollapsed?.(false, false);
      const storedWidth = parseFloat(page.workspace.style.getPropertyValue("--tree-width")) || 0;
      if (storedWidth > 0 && storedWidth < 200) page.workspace.style.setProperty("--tree-width", "240px");
    }
    page.immersiveNavigation?.sync();
    if (focusTarget) {
      requestAnimationFrame(() => {
        const nextFocus = origin?.closest?.<HTMLElement>("[data-plugin-strip]")
          ? origin
          : next === "root" && page.desktopDirectoryOrigin?.isConnected
            ? page.desktopDirectoryOrigin
            : origin;
        nextFocus?.focus?.();
      });
    }
    if (persist) page.queueSave();
  };

  return {
    setDesktopDirectory,
    setDesktopWorkSurface,
    openSurfaceEntry,
    scrollPaneOf,
    canonicalSurface,
    directoryPanelFor,
    openDirectorySurface,
    openWorkbenchSurface,
    setPluginSectionExpanded,
  };
}

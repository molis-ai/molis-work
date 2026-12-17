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

  /* Opening a plugin's place from any entry (the plugins' panel, a directory group, a strip's plugin tab, ?openSurface=) is this one call, so
       no entry presses another's button (specs/product-flow-governance §4.6.2, 口径 8). The origin is the switcher's entry for it,
       when there is one: its place in the directory decides whether the directory column opens. */
  const openSurfaceEntry = (surface: string, origin: HTMLElement | null = null, clickEvent?: MouseEvent) => {
    const directory = directoryPanelFor(surface);
    const nextDirectory = page.desktopDirectoryPanels.some((panel) => panel.dataset.directoryPanel === directory) ? directory : "root";
    setDesktopDirectory(nextDirectory, true, true, origin);
    if (!openDirectorySurface(surface, undefined, undefined, clickEvent)) setDesktopWorkSurface(canonicalSurface(surface), true, true);
    if (surface === "home" && page.uiScope === "current" && page.localPathname() !== "/") {
      history.pushState({ workSurface: "home" }, "", page.route("/"));
    }
    page.editing.setMobileView("document");
  };

  /** The settings' own lists are sections of the pane; everything else is the one list of words. */
  const showSection = (directory: string) => {
    for (const section of page.treePane.querySelectorAll<HTMLElement>("[data-plugin-section]")) section.hidden = section.dataset.pluginSection !== directory;
  };

  const setDesktopDirectory = (directory: string, persist = true, focusTarget = true, origin: HTMLElement | null = null) => {
    if (!page.desktopDirectoryPanels.length || !page.treePane?.dataset.desktopDirectory) return;
    directory = directoryPanelFor(directory);
    const available = new Set(page.desktopDirectoryPanels.map((panel) => panel.dataset.directoryPanel));
    const next = available.has(directory) || directory === "root" ? directory : "root";
    page.treePane.dataset.desktopDirectory = next;
    for (const panel of page.desktopDirectoryPanels) {
      const id = panel.dataset.directoryPanel;
      if (panel.closest<HTMLElement>("[data-plugin-section]")) panel.hidden = id !== next;
    }
    showSection(next);
    page.immersiveNavigation?.sync();
    if (focusTarget) requestAnimationFrame(() => origin?.focus());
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
  };
}

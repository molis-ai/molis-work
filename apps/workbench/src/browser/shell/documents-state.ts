import { directoryWidth } from "./directory-width.js";
import type { Shell } from "./initialization.js";

/** Page-local state: a saved directory from another version is not restored, and the page opens at the root. */
const DESKTOP_NAVIGATION_STATE = 1;

export function createDocuments(
  page: Pick<
    Shell,
    | "treeResizer"
    | "workspace"
    | "queueSave"
    | "treePane"
    | "immersiveNavigation"
    | "activeDesktopSurface"
    | "desktopSurfaceScroll"
    | "navigation"
    | "navigatorView"
    | "desktopWorkSurfaces"
    | "desktopDirectoryPanels"
    | "editing"
    | "storageKey"
  >,
) {
  let searchBusyUntil = 0;

  const revealDeepLinkTarget = (target: HTMLElement) => {
    let disclosure: HTMLDetailsElement | null | undefined = target?.matches?.("details")
      ? (target as HTMLDetailsElement)
      : target?.closest?.("details");
    while (disclosure) {
      disclosure.open = true;
      disclosure = disclosure.parentElement?.closest?.("details");
    }
    return target;
  };

  const revealDeepLinkFromId = async (targetId: string, behavior: ScrollBehavior = "auto") => {
    const target = targetId ? document.getElementById(targetId) : null;
    if (!target) return null;
    revealDeepLinkTarget(target);
    requestAnimationFrame(() => target.scrollIntoView({ behavior, block: "start" }));
    return target;
  };

  const setTreeWidth = (value: number, persist = true) => {
    const immersive = document.body.classList.contains("immersive-workbench");
    if (immersive ? matchMedia("(max-width: 600px)").matches : matchMedia("(max-width: 760px)").matches) return;
    if (!page.treeResizer) return;
    const { minimum, maximum, width } = directoryWidth(value, innerWidth, immersive);
    page.workspace.style.setProperty("--tree-width", width + "px");
    page.treeResizer.setAttribute("aria-valuemin", String(minimum));
    page.treeResizer.setAttribute("aria-valuemax", String(maximum));
    page.treeResizer.setAttribute("aria-valuenow", String(width));
    if (persist) page.queueSave();
  };

  const setDirectoryCollapsed = (collapsed: boolean, persist = true) => {
    const immersiveDesktop = document.body.classList.contains("immersive-workbench") && !matchMedia("(max-width: 600px)").matches;
    const nextCollapsed = immersiveDesktop ? false : Boolean(collapsed);
    if (nextCollapsed && !page.workspace.classList.contains("is-directory-collapsed")) {
      const currentWidth = Math.round(page.treePane?.getBoundingClientRect().width || 0);
      if (currentWidth > 44) page.workspace.style.setProperty("--tree-width", currentWidth + "px");
    }
    page.workspace.classList.toggle("is-directory-collapsed", nextCollapsed);
    document.querySelectorAll<HTMLElement>("[data-directory-toggle]").forEach((button) => {
      button.setAttribute("aria-expanded", String(!nextCollapsed));
      button.setAttribute(
        "aria-label",
        nextCollapsed
          ? globalThis.t.text("workbench.documents-state.expand-directory")
          : globalThis.t.text("workbench.documents-state.collapse-directory"),
      );
      button.setAttribute(
        "title",
        nextCollapsed
          ? globalThis.t.text("workbench.documents-state.expand-directory")
          : globalThis.t.text("workbench.documents-state.collapse-directory"),
      );
    });
    page.treeResizer?.setAttribute("aria-hidden", String(nextCollapsed));
    page.immersiveNavigation?.sync();
    if (persist) page.queueSave();
  };

  const readUiState = () => {
    return {
      disclosures: [...document.querySelectorAll<HTMLDetailsElement>("[data-persist-open][open]")].map((item) => item.dataset.persistOpen!),
      workSurface: page.activeDesktopSurface,
      surfaceScroll: {
        ...page.desktopSurfaceScroll,
        [page.activeDesktopSurface]: page.navigation.scrollPaneOf(page.activeDesktopSurface)?.scrollTop || 0,
      },
      treeWidth:
        parseFloat(page.workspace.style.getPropertyValue("--tree-width")) ||
        (page.treePane.getBoundingClientRect().width > 44 ? page.treePane.getBoundingClientRect().width : 240),
      mobileView: page.workspace.dataset.mobileView || "tree",
      navigatorView: page.navigatorView,
      navigationVersion: DESKTOP_NAVIGATION_STATE,
      directory: page.treePane?.dataset.desktopDirectory || "root",
      directoryCollapsed: page.workspace.classList.contains("is-directory-collapsed"),
    };
  };

  const restoreDisclosures = (root: ParentNode, keys?: string[]) => {
    const open = new Set(keys || []);
    root?.querySelectorAll<HTMLDetailsElement>("[data-persist-open]").forEach((item) => {
      item.open = open.has(item.dataset.persistOpen!);
    });
  };

  const openDefaultView = () => {
    page.editing.setWorkspaceMode("graph", false);
    if (page.desktopDirectoryPanels.length)
      page.navigation.setDesktopDirectory(page.treePane?.dataset.desktopDirectory || "root", false, false);
    if (page.desktopWorkSurfaces.length) page.navigation.setDesktopWorkSurface(page.activeDesktopSurface, false, false);
  };

  const applyUiState = (ui: Partial<ReturnType<typeof readUiState>> & { workspaceMode?: string }) => {
    page.desktopSurfaceScroll = ui?.surfaceScroll && typeof ui.surfaceScroll === "object" ? { ...ui.surfaceScroll } : {};
    const requestedDesktopSurface = ui?.workSurface ? page.navigation.canonicalSurface(ui.workSurface) : "home";
    let nextDesktopSurface = page.desktopWorkSurfaces.some((candidate) => candidate.dataset.workSurface === requestedDesktopSurface)
      ? requestedDesktopSurface
      : "home";
    if (ui?.treeWidth) setTreeWidth(ui.treeWidth, false);
    setDirectoryCollapsed(ui?.directoryCollapsed === true, false);
    if (page.desktopDirectoryPanels.length) {
      const restoredDirectoryRaw = ui?.navigationVersion === DESKTOP_NAVIGATION_STATE ? ui?.directory || "root" : "root";
      const restoredDirectory = page.navigation.directoryPanelFor(restoredDirectoryRaw);
      page.navigation.setDesktopDirectory(restoredDirectory, false, false);
    }
    restoreDisclosures(document, ui?.disclosures);
    page.editing.setWorkspaceMode(ui?.workspaceMode || "graph", false, true);
    if (page.desktopWorkSurfaces.length) page.navigation.setDesktopWorkSurface(nextDesktopSurface, false, false, "restore");
    const restoredMobileView = ui?.mobileView === "document" || ui?.mobileView === "tree" ? ui.mobileView : "tree";
    if (matchMedia("(max-width: 760px)").matches) {
      if (restoredMobileView === "document" && page.workspace.dataset.workspaceMode !== "graph")
        page.editing.setWorkspaceMode("focus", false, true);
    }
    page.editing.setMobileView(restoredMobileView);
  };

  const saveUiState = () => {
    try {
      sessionStorage.setItem(page.storageKey, JSON.stringify(readUiState()));
    } catch {
      /* Ignore sessionStorage write failure while saving UI state. */
    }
  };

  const noteSearchActivity = (delay = 900) => {
    searchBusyUntil = Math.max(searchBusyUntil, Date.now() + delay);
  };

  document.addEventListener(
    "toggle",
    (event) => {
      if ((event.target as HTMLElement).matches?.("[data-persist-open]")) page.queueSave();
    },
    true,
  );

  return {
    openDefaultView,
    saveUiState,
    setDirectoryCollapsed,
    setTreeWidth,
    revealDeepLinkTarget,
    noteSearchActivity,
    applyUiState,
    revealDeepLinkFromId,
  };
}

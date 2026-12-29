import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { homeFrameFrom, sideFrameFrom } from "./pane-messages.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { objectsOf } from "../home/objects.js";
import { directorySurface, readClientPluginDirectory } from "../../client-directory.js";
import type { FrameScope } from "../plugin-frame/types.js";
import { directoryWidth } from "./directory-width.js";
import type { Shell } from "./initialization.js";
import type { Route, ShowToast, ToastOptions } from "./ports.js";
import type { createTabWorkspace } from "./tab-workspace.js";

/** Page-local state: a saved directory from another version is not restored, and the page opens at the root. */
const DESKTOP_NAVIGATION_STATE = 1;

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
  const { desktopDirectoryPanels: dirPanels, desktopWorkSurfaces: workSurfaces, treePane } = page;
  const canonicalSurface = (surface: string) => directorySurface(readClientPluginDirectory(document), surface);
  const directoryPanelFor = (id: string) =>
    dirPanels.some((panel) => panel.dataset.directoryPanel === id) ? id : canonicalSurface(id);
  const scrollPaneOf = (surface: string) => workSurfaces.find((item) => item.dataset.workSurface === surface);

  const setDesktopWorkSurface = (surface: string, persist = true, restoreScroll = true, intent = "open") => {
    if (!workSurfaces.length) return false;
    const nextSurface =
      workSurfaces.find((candidate) => candidate.dataset.workSurface === surface && candidate.isConnected) ||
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
      workSurfaces.forEach((candidate) => {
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

  let lastDirectoryOpen = "";
  const openWorkbenchSurface = (surface: string, itemId?: string, title?: string, mode = "commit") => {
    const ws = page.tabWorkspace;
    if (!ws) return false;
    if (surface === "market") {
      ws.setExclusive(surface);
      return true;
    }
    surface = canonicalSurface(surface);
    if (itemId) ws.openItem(surface, itemId, title!, undefined, mode);
    else ws.openPlugin(surface, mode);
    return true;
  };
  const openDirectorySurface = (surface: string, itemId?: string, title?: string, clickEvent?: MouseEvent) => {
    const key = itemId ? surface + ":item:" + itemId : surface + ":view";
    const detail = Number(clickEvent?.detail || 0);
    if (detail > 1 && lastDirectoryOpen === key) return true;
    lastDirectoryOpen = key;
    return openWorkbenchSurface(surface, itemId, title, "commit");
  };

  /* Opening a plugin's place from any entry (the plugins' panel, a directory group, a strip's plugin tab, ?openSurface=) is this one call, so
     no entry presses another's button (specs/product-flow-governance §4.6.2, 口径 8). The origin is the switcher's entry for it,
     when there is one: its place in the directory decides whether the directory column opens. */
  const openSurfaceEntry = (surface: string, origin: HTMLElement | null = null, clickEvent?: MouseEvent) => {
    const directory = directoryPanelFor(surface);
    const nextDirectory = dirPanels.some((panel) => panel.dataset.directoryPanel === directory) ? directory : "root";
    setDesktopDirectory(nextDirectory, true, true, origin);
    if (!openDirectorySurface(surface, undefined, undefined, clickEvent))
      setDesktopWorkSurface(canonicalSurface(surface), true, true);
    if (surface === "home" && page.uiScope === "current" && page.localPathname() !== "/") {
      history.pushState({ workSurface: "home" }, "", page.route("/"));
    }
    page.editing.setMobileView("document");
  };

  /** The settings' own lists are sections of the pane; everything else is the one list of words. */
  const showSection = (directory: string) => {
    for (const section of treePane.querySelectorAll<HTMLElement>("[data-plugin-section]"))
      section.hidden = section.dataset.pluginSection !== directory;
  };

  const setDesktopDirectory = (
    directory: string,
    persist = true,
    focusTarget = true,
    origin: HTMLElement | null = null,
  ) => {
    if (!dirPanels.length || !treePane?.dataset.desktopDirectory) return;
    directory = directoryPanelFor(directory);
    const available = new Set(dirPanels.map((panel) => panel.dataset.directoryPanel));
    const next = available.has(directory) || directory === "root" ? directory : "root";
    treePane.dataset.desktopDirectory = next;
    for (const panel of dirPanels) {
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

  const readUiState = () => ({
    disclosures: [...document.querySelectorAll<HTMLDetailsElement>("[data-persist-open][open]")].map(
      (item) => item.dataset.persistOpen!,
    ),
    workSurface: page.activeDesktopSurface,
    surfaceScroll: {
      ...page.desktopSurfaceScroll,
      [page.activeDesktopSurface]: page.navigation.scrollPaneOf(page.activeDesktopSurface)?.scrollTop || 0,
    },
    treeWidth:
      parseFloat(page.workspace.style.getPropertyValue("--tree-width")) ||
      (page.treePane.getBoundingClientRect().width > 44 ? page.treePane.getBoundingClientRect().width : 240),
    // The workbench remembers the docked directory per space. A floating list belongs only to this page.
    mobileView: page.immersiveNavigation ? "document" : page.workspace.dataset.mobileView || "tree",
    navigatorView: page.navigatorView,
    navigationVersion: DESKTOP_NAVIGATION_STATE,
    directory: page.treePane?.dataset.desktopDirectory || "root",
  });

  const restoreDisclosures = (root: ParentNode, keys?: string[]) => {
    const open = new Set(keys || []);
    root?.querySelectorAll<HTMLDetailsElement>("[data-persist-open]").forEach((item) => {
      item.open = open.has(item.dataset.persistOpen!);
    });
  };

  const openDefaultView = () => {
    page.editing.setWorkspaceMode("focus", false);
    if (page.desktopDirectoryPanels.length)
      page.navigation.setDesktopDirectory(page.treePane?.dataset.desktopDirectory || "root", false, false);
    if (page.desktopWorkSurfaces.length) page.navigation.setDesktopWorkSurface(page.activeDesktopSurface, false, false);
  };

  const applyUiState = (ui: Partial<ReturnType<typeof readUiState>> & { workspaceMode?: string }) => {
    page.desktopSurfaceScroll =
      ui?.surfaceScroll && typeof ui.surfaceScroll === "object" ? { ...ui.surfaceScroll } : {};
    const requestedDesktopSurface = ui?.workSurface ? page.navigation.canonicalSurface(ui.workSurface) : "home";
    const nextDesktopSurface = page.desktopWorkSurfaces.some(
      (candidate) => candidate.dataset.workSurface === requestedDesktopSurface,
    )
      ? requestedDesktopSurface
      : "home";
    if (ui?.treeWidth) setTreeWidth(ui.treeWidth, false);
    if (page.desktopDirectoryPanels.length) {
      const restoredDirectoryRaw =
        ui?.navigationVersion === DESKTOP_NAVIGATION_STATE ? ui?.directory || "root" : "root";
      const restoredDirectory = page.navigation.directoryPanelFor(restoredDirectoryRaw);
      page.navigation.setDesktopDirectory(restoredDirectory, false, false);
    }
    restoreDisclosures(document, ui?.disclosures);
    page.editing.setWorkspaceMode("focus", false, true);
    if (page.desktopWorkSurfaces.length)
      page.navigation.setDesktopWorkSurface(nextDesktopSurface, false, false, "restore");
    const restoredMobileView = ui?.mobileView === "document" || ui?.mobileView === "tree" ? ui.mobileView : "tree";
    if (matchMedia("(max-width: 760px)").matches && restoredMobileView === "document")
      page.editing.setWorkspaceMode("focus", false, true);
    page.editing.setMobileView(restoredMobileView);
  };

  const saveUiState = () => {
    try {
      sessionStorage.setItem(page.storageKey, JSON.stringify(readUiState()));
    } catch {
      /* Ignore sessionStorage write failure while saving UI state. */
    }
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
    setTreeWidth,
    revealDeepLinkTarget,
    applyUiState,
    revealDeepLinkFromId,
  };
}

type EditingPage = Pick<
  Shell,
  | "workRecords"
  | "toast"
  | "publishing"
  | "immersiveNavigation"
  | "workspace"
  | "treePane"
  | "navigatorView"
  | "queueSave"
  | "tabWorkspace"
  | "deferredClients"
  | "materialsStage"
  | "pageLifetime"
  | "route"
  | "assistantIsland"
  | "project"
  | "readText"
  | "projectHome"
  | "projectPositions"
  | "activeDesktopSurface"
  | "navigation"
>;

function buildShowToast(toast: HTMLElement): ShowToast {
  return (message, errorOrOpts = false, action = null) => {
    const opts: ToastOptions =
      typeof errorOrOpts === "object" && errorOrOpts !== null
        ? errorOrOpts
        : { tone: errorOrOpts ? "error" : "default" };
    const resolvedAction =
      action ||
      opts.action ||
      (typeof opts.undo === "function"
        ? { label: opts.undoLabel || globalThis.t.text("common.control.undo"), onClick: opts.undo }
        : null);
    if (typeof message === "string" && typeof window.molisToast === "function") {
      window.molisToast(message, {
        ...opts,
        ...(resolvedAction && resolvedAction.label && typeof resolvedAction.onClick === "function"
          ? { action: resolvedAction }
          : {}),
      });
      return;
    }
    const error = opts.tone === "error";
    const tiers = { short: 2600, normal: 4200, long: 7000 };
    const ms =
      typeof opts.duration === "number" && Number.isFinite(opts.duration)
        ? Math.min(30_000, Math.max(1200, opts.duration))
        : (opts.duration && tiers[opts.duration as keyof typeof tiers]) ||
          (resolvedAction || error ? tiers.long : opts.tone === "warning" ? tiers.normal : tiers.short);
    molisWorkRequest.toast(
      toast,
      typeof message === "string" ? undefined : message,
      typeof message === "string" ? message : undefined,
      { ms },
    );
    toast.dataset.mwState = error ? "failed" : opts.tone === "warning" ? "waiting" : "done";
    toast.classList.toggle("is-error", error);
    if (resolvedAction && resolvedAction.label && typeof resolvedAction.onClick === "function") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-toast__action";
      button.dataset.toastAction = "";
      button.textContent = resolvedAction.label;
      button.addEventListener(
        "click",
        () => {
          toast.classList.remove("is-visible");
          toast.style.pointerEvents = "";
          resolvedAction.onClick();
        },
        { once: true },
      );
      toast.append(button);
      toast.style.pointerEvents = "auto";
    }
  };
}

type SharedHome = Omit<Parameters<typeof globalThis.molisWorkHomeView.mountHome>[0], "root" | "picker" | "offers">;

function homeHost(page: EditingPage, receipt: ShowToast): SharedHome {
  const { route, project: { project_id: projectKey } } = page;
  return {
    projectKey,
    translate: page.readText,
    receipt,
    shown: () => page.pageLifetime.visible,
    read: (suffix, body, signal, readOnly) =>
      molisWorkRequest(route("/api/host/surface-home" + suffix), { method: "POST", body, signal, readOnly }),
    navigationFrom: (source) => page.tabWorkspace?.homeNavigationFrom(source) ?? (() => false),
    market: () => page.tabWorkspace?.setExclusive("market"),
    write: () => page.assistantIsland?.toNow(),
    records: () => page.workRecords ?? undefined,
    openTask: (open) => {
      if (open.kind === "surface" || !open.id) page.navigation.openSurfaceEntry(open.surface);
      else page.tabWorkspace?.openItem(open.surface, open.id, open.title);
    },
    settingsHref: (section) => route("/settings/" + section),
    ...(projectKey && projectKey !== PERSONAL_SPACE_PROJECT_ID
      ? { arrangeHref: "/onboarding?mode=new-project&project=" + encodeURIComponent(projectKey) } : {}),
    changed: () => {
      page.projectHome?.sync();
      page.tabWorkspace?.syncHomeClones?.();
      page.projectPositions?.invalidate();
      document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
    },
    offerApi: (path, method, body, signal) => molisWorkRequest(route(path), { method, body, signal }),
    routePrefix: route(""),
    objects: (kind, query, signal) => objectsOf(route, kind, query, signal),
    positions: () => page.projectPositions,
    keepPicture: (file, signal) => molisWorkRequest(route("/api/host/surface-home/picture"), { method: "POST", file, signal }),
    headers: () => molisWorkControlHeaders(),
    words: (text, signal) =>
      globalThis.molisWorkSurfaceText?.install(route("/api/ui/locales"), text, signal) ?? Promise.resolve(),
    keepWords: (text, signal) =>
      globalThis.molisWorkSurfaceText?.keep(route("/api/ui/locales"), text, signal) ?? Promise.resolve(),
  };
}

function mountEditingWorkspace(
  page: EditingPage,
  { home, showToast, setWorkspaceMode, setMobileView }: ReturnType<typeof createEditing>,
  startWorkspace: typeof createTabWorkspace,
) {
  try {
    page.tabWorkspace = startWorkspace({
      prepareSurface: (surface, intent) => page.deferredClients?.prepare(surface, intent),
      mountMaterialsClone: (surface) => page.materialsStage?.mountClone?.(surface) || null,
      mountHomeClone: (surface) =>
        globalThis.molisWorkHomeView?.mountHome({
          ...home,
          root: surface,
          picker: () => setTimeout(() => document.querySelector<HTMLElement>('[data-bar-menu="plugins"]')?.click()),
          offers: () => ({ refresh() {}, clear() {} }),
        }),
      returned: () => page.workRecords?.returned(),
      discussionObjects: (container) =>
        page.projectPositions?.discussion(container, (path, body, signal) =>
          // Looking at an object or opening it is asked with a body too. Only what changes one may leave it open whether that was done.
          molisWorkRequest(path, { body, signal, readOnly: !("correct" in body || "offer" in body) }),
        ),
      publishing: () => page.publishing,
      showToast,
      route: page.route,
      translate: page.readText,
      getSurface: () => page.activeDesktopSurface,
      setWorkSurface: (...args) => page.navigation.setDesktopWorkSurface(...args),
      setDirectory: (...args) => page.navigation.setDesktopDirectory(...args),
      setWorkspaceMode,
      setMobileView,
      getProjectId: () => page.project.project_id,
      openEntry: (plugin, origin) => page.navigation.openSurfaceEntry(plugin, origin),
    });
  } catch (error) {
    console.warn("Molis Work tab workspace failed to start", error);
  }
  /** The desktop shell's entries (Shelf's hotkey, the menu bar) name a plugin; the tab workspace decides where it opens. */
  globalThis.molisWorkOpenPlugin = page.tabWorkspace?.openPlugin;
}

export function createEditing(page: EditingPage, startWorkspace?: typeof createTabWorkspace) {
  const showToast = buildShowToast(page.toast);

  const applyMobilePanePresence = () => {
    if (page.immersiveNavigation) {
      page.immersiveNavigation.syncPresence();
      return;
    }
    const narrow = matchMedia("(max-width: 760px)").matches;
    const view = page.workspace.dataset.mobileView || "tree";
    const visiblePane = !narrow ? null : view === "document" ? null : page.treePane;
    if (!narrow) {
      page.treePane.removeAttribute("inert");
      return;
    }
    page.treePane.toggleAttribute("inert", page.treePane !== visiblePane);
  };

  const setMobileView = (view?: string) => {
    page.workspace.dataset.mobileView = view;
    applyMobilePanePresence();
  };

  const syncNavigatorButtons = () => {
    document.querySelectorAll<HTMLButtonElement>("button[data-navigator-view]").forEach((button) => {
      const active = button.dataset.navigatorView === page.navigatorView;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
  };
  const setWorkspaceMode = (_view: string, persist = true, preserveMobile = false) => {
    page.navigatorView = "list";
    page.treePane.dataset.navigatorView = page.navigatorView;
    page.workspace.dataset.navigatorView = page.navigatorView;
    page.workspace.dataset.workspaceMode = "focus";
    page.workspace.classList.remove("is-graph-view");
    syncNavigatorButtons();
    if (matchMedia("(max-width: 760px)").matches) {
      if (!preserveMobile) setMobileView("document");
    } else applyMobilePanePresence();
    if (persist) page.queueSave();
  };

  const editing = { showToast, home: homeHost(page, showToast), setWorkspaceMode, setMobileView, applyMobilePanePresence };
  if (startWorkspace) mountEditingWorkspace(page, editing, startWorkspace);
  return editing;
}

type EventsPage = Pick<
  Shell,
  | "treePane"
  | "treeResizer"
  | "workspace"
  | "documents"
  | "desktopWorkSurfaces"
  | "navigation"
  | "desktopDirectoryPanels"
  | "editing"
  | "tabWorkspace"
  | "immersiveNavigation"
>;

function bindTreeResizer(page: EventsPage) {
  const { treeResizer: resizer, treePane, workspace, documents: docs } = page;
  if (!resizer) return;
  let resizeStartX = 0,
    resizeStartWidth = 0;
  const treeResizeBlocked = () =>
    document.body.classList.contains("immersive-workbench")
      ? matchMedia("(max-width: 600px)").matches
      : matchMedia("(max-width: 760px)").matches;
  const beginTreeResize = (clientX: number) => {
    resizeStartX = clientX;
    resizeStartWidth = treePane.getBoundingClientRect().width;
    resizer.classList.add("is-dragging");
    workspace.classList.add("is-tree-resizing");
  };
  const stopTreeResize = () => {
    resizer.classList.remove("is-dragging");
    workspace.classList.remove("is-tree-resizing");
    docs.saveUiState();
  };
  if ("PointerEvent" in window) {
    resizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || treeResizeBlocked()) return;
      event.preventDefault();
      beginTreeResize(event.clientX);
      const pointerId = event.pointerId;
      let dragging = true;
      try {
        resizer.setPointerCapture(pointerId);
      } catch {
        /* synthetic or non-capturable pointer */
      }
      const move = (moveEvent: PointerEvent) => {
        if (!dragging || moveEvent.pointerId !== pointerId) return;
        docs.setTreeWidth(resizeStartWidth + moveEvent.clientX - resizeStartX);
      };
      const end = (endEvent: PointerEvent) => {
        if (!dragging || (endEvent.pointerId !== undefined && endEvent.pointerId !== pointerId)) return;
        dragging = false;
        try {
          if (resizer.hasPointerCapture(pointerId)) resizer.releasePointerCapture(pointerId);
        } catch {
          /* already released */
        }
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        resizer.removeEventListener("lostpointercapture", end);
        stopTreeResize();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      resizer.addEventListener("lostpointercapture", end);
    });
  } else {
    resizer.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || treeResizeBlocked()) return;
      event.preventDefault();
      beginTreeResize(event.clientX);
      const move = (moveEvent: MouseEvent) => docs.setTreeWidth(resizeStartWidth + moveEvent.clientX - resizeStartX);
      const end = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", end);
        if (resizer.classList.contains("is-dragging")) stopTreeResize();
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", end);
    });
  }
  resizer.addEventListener("dblclick", () => docs.setTreeWidth(innerWidth <= 1050 ? 220 : 240));
  resizer.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    docs.setTreeWidth(treePane.getBoundingClientRect().width + (event.key === "ArrowRight" ? 16 : -16));
  });
}

function bindNavigationClicks(page: EventsPage) {
  const {
    documents: docs,
    navigation: nav,
    desktopWorkSurfaces: workSurfaces,
    desktopDirectoryPanels: dirPanels,
    workspace,
    editing,
  } = page;
  document.addEventListener("click", async (event) => {
    const target = (event.target as HTMLElement)?.nodeType === 1 ? (event.target as HTMLElement) : null;
    if (!target) return;
    const surfaceLink = target.closest<HTMLElement>("[data-work-surface-link]");
    if (surfaceLink) {
      docs.saveUiState();
      const surface = surfaceLink.dataset.workSurfaceLink || "";
      if (surface && workSurfaces.some((candidate) => candidate.dataset.workSurface === surface)) {
        event.preventDefault();
        nav.setDesktopDirectory("root", true, false, surfaceLink);
        if (!nav.openDirectorySurface(surface, undefined, undefined, event))
          nav.setDesktopWorkSurface(surface, true, true);
      }
      return;
    }
    const surfaceOpen = target.closest<HTMLElement>("[data-work-surface-open]");
    if (surfaceOpen) {
      const surface = surfaceOpen.dataset.workSurfaceOpen || "";
      if (surface) nav.openSurfaceEntry(surface, surfaceOpen, event);
      return;
    }
    const directoryOpen = target.closest<HTMLElement>("[data-directory-open]");
    if (directoryOpen && dirPanels.length) {
      if (
        directoryOpen.tagName === "A" &&
        (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
      )
        return;
      event.preventDefault();
      const nextDirectory = directoryOpen.dataset.directoryOpen || "root";
      nav.setDesktopDirectory(nextDirectory, true, true, directoryOpen);
      if (nextDirectory === "settings" || nextDirectory === "project-settings")
        page.tabWorkspace?.setExclusive(nextDirectory);
      // Settings already stand in the margin when there is room. Otherwise open their list over the page.
      if (workspace.dataset.directory === "closed" && directoryOpen.closest("[data-bar-panel], .mw-account-popover"))
        page.immersiveNavigation?.showDirectory();
      return;
    }
    if (target.closest<HTMLElement>("[data-directory-back]") && dirPanels.length) {
      nav.setDesktopDirectory("root");
      if (!nav.openWorkbenchSurface("home")) nav.setDesktopWorkSurface("home");
      return;
    }
    const sectionLink = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (sectionLink) {
      const targetId = sectionLink.getAttribute("href")?.slice(1);
      const targetElement = targetId ? document.getElementById(targetId) : null;
      if (targetId && targetElement) {
        event.preventDefault();
        history.replaceState(null, "", "#" + targetId);
        const deepLinkScrollTarget = docs.revealDeepLinkTarget(targetElement);
        requestAnimationFrame(() =>
          deepLinkScrollTarget.scrollIntoView({
            behavior: isCraftStill() ? "auto" : "smooth",
            block: "start",
          }),
        );
        return;
      }
    }
    const copy = target.closest<HTMLElement>("[data-copy-value]");
    if (copy) {
      if (
        !(await window.molisCopy?.(copy, copy.dataset.copyValue!, {
          done: globalThis.t.text("workbench.events-secondary.copied"),
          failed: globalThis.t.text("workbench.events-secondary.could-not-copy"),
        }))
      )
        editing.showToast(globalThis.t.text("workbench.events-secondary.clipboard-unavailable-copy-manually"), true);
    }
  });
}

export function bindEvents(page: EventsPage) {
  bindTreeResizer(page);
  bindNavigationClicks(page);
}

/** A side view's own frame cannot reach the tab workspace: its "open on the stage" posts here from a side frame, or from a plugin's block on the home, only. */
export function bindSideMainOpen(tabs: () => Shell["tabWorkspace"]) {
  addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.data?.type !== "molis:side-main-open") return;
    const { from, plugin, itemId, title } = event.data;
    if (
      typeof from !== "string" ||
      !WORK_SURFACE.test(from) ||
      typeof plugin !== "string" ||
      !WORK_SURFACE.test(plugin) ||
      typeof itemId !== "string" ||
      !itemId ||
      itemId.length > 1000 ||
      (title !== undefined && (typeof title !== "string" || title.length > 1000))
    )
      return;
    if (!sideFrameFrom(event) && !homeFrameFrom(event)) return;
    tabs()?.openItem(plugin, itemId, title, undefined, { from });
  });
}

/** A project reference (a file in the project that evidence points to) opens in an overlay here, never a new tab. */
export function bindProjectReferenceDialog(route: Route, pageLifetime: FrameScope) {
  const referenceDialog = document.querySelector<HTMLDialogElement>("[data-project-reference-dialog]");
  let referenceRequest: AbortController | null = null;
  referenceDialog?.addEventListener("close", () => {
    if (!referenceDialog.open) {
      referenceRequest?.abort();
      referenceRequest = null;
    }
  });
  pageLifetime.own(() => referenceRequest?.abort());
  referenceDialog?.addEventListener("click", (event) => {
    if ((event.target as HTMLElement)?.closest?.<HTMLElement>("[data-dialog-close]")) referenceDialog.close();
  });
  document.addEventListener("click", async (event) => {
    const link = (event.target as HTMLElement)?.closest?.<HTMLAnchorElement>("a[data-project-reference]");
    if (
      !link ||
      !referenceDialog ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    const href = link.getAttribute("href") || "";
    const url = href.startsWith("/api/") ? route(href) : href;
    referenceRequest?.abort();
    const request = new AbortController();
    referenceRequest = request;
    const body = referenceDialog.querySelector<HTMLElement>("[data-project-reference-body]")!;
    referenceDialog.querySelector<HTMLElement>("#project-reference-title")!.textContent =
      link.textContent.trim() || globalThis.t.text("workbench.initialization.project-reference");
    referenceDialog.querySelector<HTMLAnchorElement>("[data-project-reference-download]")!.href = url;
    body.textContent = globalThis.t.text("workbench.initialization.loading");
    if (!referenceDialog.open) referenceDialog.showModal();
    try {
      const text = await molisWorkRequest<string>(url, {
        as: "text",
        signal: request.signal,
        fallback: globalThis.t.text("workbench.initialization.project-reference-could-not-be-opened"),
      });
      if (referenceRequest === request && referenceDialog.open) body.textContent = text;
    } catch (error) {
      if (referenceRequest === request && referenceDialog.open && !request.signal.aborted)
        molisWorkRequest.show(
          body,
          error,
          globalThis.t.text("workbench.initialization.project-reference-could-not-be-opened"),
        );
    }
  });
}

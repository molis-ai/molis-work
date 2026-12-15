import type { ShowToast, ToastOptions } from "./ports.js";
import { createTabWorkspace } from "./tab-workspace.js";
import type { Shell } from "./initialization.js";

export function createEditing(
  page: Pick<
    Shell,
    | "workRecords"
    | "toast"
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
  >,
) {
  const showToast: ShowToast = (message, errorOrOpts = false, action = null) => {
    const opts: ToastOptions =
      typeof errorOrOpts === "object" && errorOrOpts !== null ? errorOrOpts : { tone: errorOrOpts ? "error" : "default" };
    const resolvedAction =
      action ||
      opts.action ||
      (typeof opts.undo === "function" ? { label: opts.undoLabel || globalThis.t.text("common.control.undo"), onClick: opts.undo } : null);
    if (typeof message === "string" && typeof window.molisToast === "function") {
      window.molisToast(message, {
        ...opts,
        ...(resolvedAction && resolvedAction.label && typeof resolvedAction.onClick === "function" ? { action: resolvedAction } : {}),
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
      page.toast,
      typeof message === "string" ? undefined : message,
      typeof message === "string" ? message : undefined,
      { ms },
    );
    page.toast.dataset.mwState = error ? "failed" : opts.tone === "warning" ? "waiting" : "done";
    page.toast.classList.toggle("is-error", error);
    if (resolvedAction && resolvedAction.label && typeof resolvedAction.onClick === "function") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-toast__action";
      button.dataset.toastAction = "";
      button.textContent = resolvedAction.label;
      button.addEventListener(
        "click",
        () => {
          page.toast.classList.remove("is-visible");
          page.toast.style.pointerEvents = "";
          resolvedAction.onClick();
        },
        { once: true },
      );
      page.toast.append(button);
      page.toast.style.pointerEvents = "auto";
    }
  };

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
    const nextMode = "focus";
    page.navigatorView = "list";
    page.treePane.dataset.navigatorView = page.navigatorView;
    page.workspace.dataset.navigatorView = page.navigatorView;
    page.workspace.dataset.workspaceMode = nextMode;
    page.workspace.classList.remove("is-graph-view");
    syncNavigatorButtons();
    if (matchMedia("(max-width: 760px)").matches) {
      if (!preserveMobile) setMobileView("document");
    } else applyMobilePanePresence();
    if (persist) page.queueSave();
  };

  try {
    page.tabWorkspace = createTabWorkspace({
      prepareSurface: (surface, intent) => page.deferredClients?.prepare(surface, intent),
      mountMaterialsClone: (surface) => page.materialsStage?.mountClone?.(surface) || null,
      mountHomeClone: (surface) =>
        globalThis.molisWorkHomeView?.mountHome({
          root: surface,
          shown: () => page.pageLifetime.visible,
          read: (suffix, body, signal) => molisWorkRequest(page.route("/api/host/surface-home" + suffix), { method: "POST", body, signal }),
          navigationFrom: (source) => page.tabWorkspace?.homeNavigationFrom(source) ?? (() => false),
          market: () => page.tabWorkspace?.setExclusive("market"),
          picker: () => {
            const toggle = document.querySelector<HTMLElement>("[data-plugin-picker-toggle]");
            const popover = document.querySelector<HTMLElement>("[data-plugin-picker-popover]");
            if (toggle) {
              if (popover?.hidden !== false) toggle.click();
            } else page.tabWorkspace?.setExclusive("market");
          },
          write: () => page.assistantIsland?.toNow(),
          settingsHref: (section) => page.route("/settings/" + section),
          offers: () => ({ refresh() {}, clear() {} }),
          projectKey: page.project.project_id || "",
          translate: page.readText,
          receipt: showToast,
          changed: () => {
            page.projectHome?.sync();
            page.tabWorkspace?.syncHomeClones?.();
            page.projectPositions?.invalidate();
          },
          offerApi: (path, method, body, signal) => molisWorkRequest(page.route(path), { method, body, signal }),
          routePrefix: page.route(""),
          headers: () => molisWorkControlHeaders(),
          words: (text, signal) =>
            globalThis.molisWorkSurfaceText?.install(page.route("/api/ui/locales"), text, signal) ?? Promise.resolve(),
        }),
      returned: () => page.workRecords?.returned(),
      discussionObjects: (container) =>
        page.projectPositions?.discussion(container, (path, body, signal) => molisWorkRequest(path, { body, signal })),
      showToast,
      route: page.route,
      translate: page.readText,
      getSurface: () => page.activeDesktopSurface,
      setWorkSurface: (...args) => page.navigation.setDesktopWorkSurface(...args),
      setDirectory: (...args) => page.navigation.setDesktopDirectory(...args),
      setWorkspaceMode: (...args) => setWorkspaceMode(...args),
      setMobileView: (...args) => setMobileView(...args),
      getProjectId: () => page.project.project_id,
      openEntry: (plugin, origin) => page.navigation.openSurfaceEntry(plugin, origin),
    });
  } catch (error) {
    console.warn("Molis Work tab workspace failed to start", error);
  }
  /** The desktop shell's entries (Shelf's hotkey, the menu bar) name a plugin; the tab workspace decides where it opens. */
  globalThis.molisWorkOpenPlugin = page.tabWorkspace?.openPlugin;

  return { showToast, setWorkspaceMode, setMobileView, applyMobilePanePresence };
}

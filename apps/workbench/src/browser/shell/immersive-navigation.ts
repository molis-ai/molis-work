import type { ImmersiveHost } from "./ports.js";

/** What the page keeps beside the directory before the list stands over it instead (docs/design/whole-product: the list floats, the page blurs). */
const PAGE_MIN = 560;

/** The same control opens and closes the list, including on the chooser, which has no project shell. */
export function paintDirectorySwitch(workspace: HTMLElement, toggle: HTMLElement, position: "open" | "over" | "closed", label: string): void {
  const over = position === "over";
  for (const region of workspace.querySelectorAll<HTMLElement>(":scope > :is(.workbench-bar, [data-side-panel], .side-panel-divider)")) {
    region.inert = over;
  }
  toggle.querySelector("use")?.setAttribute("href", over ? "#icon-x" : "#icon-sidebar");
  toggle.setAttribute("aria-expanded", String(position !== "closed"));
  toggle.title = toggle.ariaLabel = label;
}

/**
 * Where the directory stands (decision 101): closed until asked for, and remembered for each space. With room it stands in the margin
 * at the sheet's left; without, it floats over the page, which blurs and waits, and choosing something, a press beside it or Escape
 * puts it away. The settings' own list is the same pane, and is open by itself while settings show.
 */
export const createImmersiveNavigation = (host: ImmersiveHost) => {
  const { workspace, treePane, setMobileView, saveUiState } = host;
  if (!document.body.classList.contains("immersive-workbench")) return null;
  const stage = document.querySelector<HTMLElement>("[data-plugin-stage]")!;
  const scrim = document.querySelector<HTMLElement>("[data-directory-dismiss]")!;
  const list = treePane.querySelector<HTMLElement>("[data-directory-list]")!;
  const toggle = document.querySelector<HTMLElement>("[data-directory-toggle]")!;
  const key = "molis.directory:" + (document.body.dataset.projectId || "");
  let kept = false;
  try {
    kept = localStorage.getItem(key) === "1";
  } catch {
    /* This viewer's convenience only. */
  }
  const inSettings = () => ["settings", "project-settings"].includes(treePane.dataset.desktopDirectory || "");
  let settingsDirectoryOpen = true;
  let wasInSettings = inSettings();
  const room = () => {
    const column = document.body.dataset.sideOpen === "true" ? parseFloat(document.body.style.getPropertyValue("--side-panel-width")) || 0 : 0;
    const width = parseFloat(workspace.style.getPropertyValue("--tree-width")) || 228;
    return innerWidth - (innerWidth > 760 ? column : 0) - width >= PAGE_MIN;
  };
  /** Open in its margin, floating over the page, or closed. */
  // The Assistant borrows the pane. Its switch never changes the page's saved directory or mobile view.
  const standing = (): "open" | "over" | "closed" => {
    const temporary = workspace.dataset.assistantDirectory;
    if (temporary === "open" || temporary === "closed" || temporary === "over") return temporary;
    return room() ? (inSettings() ? (settingsDirectoryOpen ? "open" : "closed") : kept ? "open" : "closed") : workspace.dataset.mobileView === "tree" ? "over" : "closed";
  };
  let shownInSync = false;
  const place = () => {
    const now = standing();
    if (workspace.dataset.directory === now) return;
    const was = workspace.dataset.directory;
    workspace.dataset.directory = now;
    const over = now === "over";
    if (over) {
      list.removeAttribute("data-redrawn");
      list.dataset.directoryOpening = "";
    }
    treePane.inert = now === "closed";
    stage.inert = over;
    paintDirectorySwitch(workspace, toggle, now, globalThis.t.text(
      now === "closed" ? "workbench.settings-navigation.expand-directory" : "workbench.settings-navigation.collapse-directory",
    ));
    if (was === "over" && stage.contains(document.activeElement) === false && treePane.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    try {
      if (now !== "closed" && !workspace.dataset.assistantDirectory) {
        shownInSync = true;
        host.directoryShown();
      }
    } finally {
      if (over) delete list.dataset.directoryOpening;
    }
  };
  const entries = () =>
    document.querySelectorAll<HTMLElement>(
      "[data-plugin-strip] [data-plugin-id], [data-global-menu] [data-plugin-id], .mw-account-popover [data-plugin-id], [data-project-panel] [data-directory-open]",
    );
  /** The page in front, or what its directory is, changed: the entries that lead there say so. */
  const sync = () => {
    const settings = inSettings();
    if (settings && !wasInSettings) settingsDirectoryOpen = true;
    wasInSettings = settings;
    const shown = settings ? treePane.dataset.desktopDirectory : host.canonicalSurface(host.getSurface());
    for (const entry of entries()) {
      if ((entry.dataset.workSurfaceOpen || entry.dataset.directoryOpen) === shown) entry.setAttribute("aria-current", "page");
      else entry.removeAttribute("aria-current");
    }
    // Closing the settings cover also puts away its floating list, and rereads a margin directory that may have gone stale while covered.
    const leavingSettings = list.hidden && !settings;
    shownInSync = false;
    if (leavingSettings) setMobileView("document");
    list.hidden = settings;
    place();
    if (leavingSettings && !shownInSync && workspace.dataset.directory !== "closed") host.directoryShown();
  };
  const hideDirectory = () => {
    if (workspace.dataset.assistantDirectory) return;
    if (workspace.dataset.directory === "over") setMobileView("document");
    place();
  };
  const showDirectory = () => {
    if (room()) {
      if (inSettings()) settingsDirectoryOpen = true;
      else keep(true);
    } else setMobileView("tree");
    place();
    requestAnimationFrame(() => treePane.querySelector<HTMLElement>("[aria-current], button, a[href]")?.focus({ preventScroll: true }));
  };
  const keep = (open: boolean) => {
    kept = open;
    try {
      if (open) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    } catch {
      /* This viewer's convenience only. */
    }
  };
  workspace.addEventListener("molis:assistant-directory", place);
  toggle.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    if (workspace.dataset.directory === "closed") showDirectory();
    else {
      if (workspace.dataset.directory === "open") {
        if (inSettings()) settingsDirectoryOpen = false;
        else keep(false);
      }
      hideDirectory();
    }
    saveUiState();
  });
  scrim.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], .mw-help-card")) return;
    if (workspace.dataset.assistantDirectory || workspace.dataset.directory !== "over") return;
    event.preventDefault();
    hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  addEventListener("resize", place);
  // The right column widened or narrowed by hand: the room the directory has changes with it.
  const column = document.getElementById("side-panel");
  if (column) new ResizeObserver(() => place()).observe(column);
  // A block that opens has what is under the floating list; the list steps back for it.
  document.addEventListener("molis:side-shown", (event) => {
    if ((event as CustomEvent<{ open: boolean }>).detail.open) hideDirectory();
    else place();
  });
  return { sync, syncPresence: place, hideDirectory, showDirectory };
};

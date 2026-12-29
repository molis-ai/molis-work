import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ImmersiveHost } from "./ports.js";

/** What the page keeps beside the directory before the list stands over it instead (docs/design/whole-product: the list floats, the page blurs). */
const PAGE_MIN = 560;
/** Pages side by side beside the open right column: under this each is too narrow to read, and the directory gives way (decision 110 ⑥). */
const COLUMN_MIN = 400;

/** The same control opens and closes the list, including on the chooser, which has no project shell. */
export function paintDirectorySwitch(workspace: HTMLElement, toggle: HTMLElement, position: "open" | "over" | "closed", label: string): void {
  const over = position === "over";
  for (const region of workspace.querySelectorAll<HTMLElement>(":scope > :is(.workbench-bar, [data-side-panel], .side-panel-divider)")) region.inert = over;
  toggle.querySelector("use")?.setAttribute("href", over ? "#icon-x" : "#icon-sidebar");
  toggle.setAttribute("aria-expanded", String(position !== "closed"));
  toggle.title = toggle.ariaLabel = label;
}

function bindImmersiveListeners(
  workspace: HTMLElement,
  toggle: HTMLElement,
  scrim: HTMLElement,
  actions: {
    place(): void;
    showDirectory(): void;
    hideDirectory(): void;
    onCloseOpen(): void;
    saveUiState(): void;
  },
) {
  workspace.addEventListener("molis:assistant-directory", actions.place);
  toggle.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    if (workspace.dataset.directory === "closed") actions.showDirectory();
    else {
      if (workspace.dataset.directory === "open") actions.onCloseOpen();
      actions.hideDirectory();
    }
    actions.saveUiState();
  });
  scrim.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    actions.hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || document.querySelector("dialog[open], .mw-help-card"))
      return;
    if (workspace.dataset.assistantDirectory || workspace.dataset.directory !== "over") return;
    event.preventDefault();
    actions.hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  addEventListener("resize", actions.place);
  // The right column widened or narrowed by hand: the room the directory has changes with it.
  const column = document.getElementById("side-panel");
  if (column) new ResizeObserver(() => actions.place()).observe(column);
  // A split made, turned or closed: how many pages stand side by side changes with it.
  const panes = workspace.querySelector("[data-tab-panes]");
  if (panes) new MutationObserver(() => actions.place()).observe(panes, { subtree: true, attributeFilter: ["data-at-top", "data-at-foot", "data-at-start", "data-at-end", "data-focused-only"] });
  // A block that opens has what is under the floating list; the list steps back for it.
  document.addEventListener("molis:side-shown", (event) => {
    if ((event as CustomEvent<{ open: boolean }>).detail.open) actions.hideDirectory();
    else actions.place();
  });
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
  /** The place is lent to the line of matters while it stands beside a page: open for it, and as the person keeps it once it is given back. */
  let lent = false;
  try {
    kept = localStorage.getItem(key) === "1";
  } catch {
    /* This viewer's convenience only. */
  }
  const inSettings = () => ["settings", "project-settings"].includes(treePane.dataset.desktopDirectory || "");
  let settingsDirectoryOpen = true;
  let wasInSettings = inSettings();
  const room = () => {
    const column =
      document.body.dataset.sideOpen === "true"
        ? parseFloat(document.body.style.getPropertyValue("--side-panel-width")) || 0
        : 0;
    const width = parseFloat(workspace.style.getPropertyValue("--tree-width")) || 228;
    const columns = column && stage.hasAttribute("data-split") && !stage.querySelector("[data-focused-only]")
      ? Math.max(...["top", "foot"].map((edge) => stage.querySelectorAll(`[data-tab-pane][data-at-${edge}]`).length)) : 1;
    return innerWidth - (innerWidth > 760 ? column : 0) - width >= (columns > 1 ? columns * COLUMN_MIN : PAGE_MIN);
  };
  // The Assistant borrows the pane. Its switch never changes the page's saved directory or mobile view.
  const standing = (): "open" | "over" | "closed" => {
    const temporary = workspace.dataset.assistantDirectory;
    if (temporary === "open" || temporary === "closed" || temporary === "over") return temporary;
    return room()
      ? inSettings()
        ? settingsDirectoryOpen
          ? "open"
          : "closed"
        : kept || lent
          ? "open"
          : "closed"
      : workspace.dataset.mobileView === "tree"
        ? "over"
        : "closed";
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
    if (was === "over" && stage.contains(document.activeElement) === false && treePane.contains(document.activeElement))
      toggle.focus({ preventScroll: true });
    try {
      if (now !== "closed" && !workspace.dataset.assistantDirectory) {
        shownInSync = true;
        host.directoryShown();
      }
    } finally {
      if (over) delete list.dataset.directoryOpening;
    }
  };
  const sync = () => {
    const settings = inSettings();
    if (settings && !wasInSettings) settingsDirectoryOpen = true;
    wasInSettings = settings;
    const shown = settings ? treePane.dataset.desktopDirectory : host.canonicalSurface(host.getSurface());
    for (const entry of document.querySelectorAll<HTMLElement>(
      "[data-plugin-strip] [data-plugin-id], [data-global-menu] [data-plugin-id], .mw-account-popover [data-plugin-id], [data-project-panel] [data-directory-open]",
    )) {
      if ((entry.dataset.workSurfaceOpen || entry.dataset.directoryOpen) === shown)
        entry.setAttribute("aria-current", "page");
      else entry.removeAttribute("aria-current");
    }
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
  const keep = (open: boolean) => {
    kept = open;
    try {
      if (open) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    } catch {
      /* This viewer's convenience only. */
    }
  };
  const showDirectory = () => {
    if (room()) {
      if (inSettings()) settingsDirectoryOpen = true;
      else keep(true);
    } else setMobileView("tree");
    place();
    requestAnimationFrame(() =>
      treePane.querySelector<HTMLElement>("[aria-current], button, a[href]")?.focus({ preventScroll: true }),
    );
  };
  bindImmersiveListeners(workspace, toggle, scrim, {
    place,
    showDirectory,
    hideDirectory,
    onCloseOpen: () => {
      if (inSettings()) settingsDirectoryOpen = false;
      else {
        lent = false;
        keep(false);
      }
    },
    saveUiState,
  });
  const lendDirectory = (on: boolean) => {
    lent = on;
    place();
  };
  return { sync, syncPresence: place, hideDirectory, showDirectory, lendDirectory };
};

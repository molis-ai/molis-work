import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DirectoryPageQuery } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { editable, historyShortcut } from "../browser-utils.js";
import { beforeTabChange } from "./tab-draft-save.js";
import { closeAsked, goesWith } from "./close-working.js";
import type { Pane, Tab, Workspace, WorkspaceState } from "./ports.js";

type PlacesWorkspace = Workspace;

const coverOf = (id: string) =>
  String(id).startsWith("cover:") ? String(id).slice("cover:".length).split("|")[0] : "";
const pluginOfPlace = (pane: Pane, id: string) =>
  String(id).startsWith("plugin:")
    ? String(id).slice("plugin:".length).split("|")[0]
    : String(id).startsWith("cover:")
      ? null
      : pane.tabs.find((tab) => tab.id === id)?.plugin || null;
const keptPlace = (pane: Pane, id: string) =>
  id === "plugin:home" ||
  (String(id).startsWith("plugin:")
    ? pane.tabs.some((tab) => tab.kind === "plugin" && tab.plugin === pluginOfPlace(pane, id))
    : String(id).startsWith("cover:") || pane.tabs.some((tab) => tab.id === id));
const showPage = (pane: Pane, plugin: string) => {
  pane.viewPlugin = plugin === "home" ? null : plugin;
  pane.activeTabId = null;
};
const sideButton = (event: MouseEvent) => event.button === 3 || event.button === 4;
const openLayer = () =>
  [
    ...document.querySelectorAll<HTMLDetailsElement>(
      "[data-workspace][data-directory=over], dialog[open], :popover-open:not(.mw-transfer-stage), details[open][data-layer-open], [data-bar-panel]:not([hidden]), #mw-account-menu:not([hidden]), [data-work-lists]:not([hidden]), [data-work-pop]:not([hidden]), [data-work-task-float]:not(:empty), [data-compose-menu]:not([hidden]), [data-assistant-look]:not([hidden]), [data-notifications]:not([hidden]), [data-assistant-works]:not([hidden]), [data-assistant-panel]:not([hidden]), [data-cover-layer]:not([hidden]), form[aria-busy=true]",
    ),
  ].some(
    (node) =>
      !node.closest<HTMLElement>("[hidden], [inert]") &&
      node.getClientRects().length &&
      getComputedStyle(node).visibility === "visible",
  );

function paneHistoryOf(workspace: Pick<Workspace, "tabHistory">, paneId: string) {
  let entry = workspace.tabHistory.get(paneId);
  if (!entry) {
    entry = { stack: [], index: -1 };
    workspace.tabHistory.set(paneId, entry);
  }
  return entry;
}

function prunePlaces(workspace: Pick<Workspace, "tabHistory">, key: string, kept: (id: string) => boolean) {
  const entry = paneHistoryOf(workspace, key);
  const next: string[] = [];
  let index = -1;
  for (let i = 0; i < entry.stack.length; i++) {
    const id = entry.stack[i];
    if (!kept(id) || next[next.length - 1] === id) continue;
    next.push(id);
    if (i <= entry.index) index = next.length - 1;
  }
  entry.stack = next;
  entry.index = index;
}

function rememberPlaceInHistory(
  workspace: Pick<Workspace, "tabHistory" | "historyLock" | "HISTORY_LIMIT">,
  key: string,
  id: string,
  kept: (id: string) => boolean,
) {
  prunePlaces(workspace, key, kept);
  const entry = paneHistoryOf(workspace, key);
  if (entry.stack[entry.index] === id) return;
  if (workspace.historyLock) {
    let found = -1;
    entry.stack.forEach((candidate, index) => {
      if (candidate === id && (found < 0 || Math.abs(index - entry.index) < Math.abs(found - entry.index)))
        found = index;
    });
    if (found >= 0) {
      entry.index = found;
      return;
    }
  }
  entry.stack = entry.stack.slice(0, Math.max(entry.index, -1) + 1);
  if (entry.stack.at(-1) !== id) entry.stack.push(id);
  if (entry.stack.length > workspace.HISTORY_LIMIT) entry.stack.splice(0, entry.stack.length - workspace.HISTORY_LIMIT);
  entry.index = entry.stack.length - 1;
}

function visitWorkspacePlace(
  workspace: PlacesWorkspace,
  pane: Pane,
  id: string,
  openCover: (kind: string, place?: string) => void,
  leaveCoverDirectory: () => void,
) {
  workspace.historyLock = true;
  try {
    if (String(id).startsWith("cover:")) {
      const [kind, ...rest] = String(id).slice("cover:".length).split("|");
      workspace.coverPlace = rest.join("|");
      openCover(kind, workspace.coverPlace);
      return;
    }
    if (workspace.state.exclusive) {
      workspace.ops.setExclusive(workspace.state, null);
      leaveCoverDirectory();
    }
    workspace.state.focusedPaneId = pane.id;
    if (String(id).startsWith("plugin:")) {
      const [plugin, ...rest] = String(id).slice("plugin:".length).split("|");
      const record = rest.join("|");
      const shown = workspace.openRecords[plugin] || "";
      const firstShow = !workspace.surfaceShows.has(plugin);
      if (record) workspace.openRecords[plugin] = record;
      else delete workspace.openRecords[plugin];
      workspace.saveRecords();
      showPage(pane, plugin);
      workspace.panes.apply();
      workspace.panes.persist();
      if (!firstShow && plugin !== "home") {
        const open = workspace.plugins.topLevelSurface(plugin)?.dataset.expanded === "true";
        if (record && (shown !== record || !open)) workspace.plugins.jumpToRecord(plugin, record, true);
        else if (!record && open) {
          workspace.plugins.applyPluginDefault(plugin);
          workspace.surfaceShows.set(plugin, "page");
        }
      }
    } else workspace.strip.activate(pane.id, id);
  } finally {
    workspace.historyLock = false;
    workspace.persistHistory();
  }
}

async function closeTabBackInWorkspace(workspace: PlacesWorkspace, paneId: string, tabId?: string) {
  const ready = beforeTabChange(workspace, state => workspace.ops.closeTab(state, paneId, tabId!));
  if (ready && !(await ready)) return false;
  const pane = workspace.panes.paneById(paneId);
  const plugin = pane?.tabs.find((tab) => tab.id === tabId && tab.kind === "plugin")?.plugin || "";
  let back = null;
  if (
    pane &&
    (pane.activeTabId === tabId || (plugin && workspace.ops.shownPlugin(pane) === plugin && !pane.activeTabId)) &&
    !workspace.state.exclusive
  ) {
    prunePlaces(workspace, pane.id, (id) => keptPlace(pane, id));
    const entry = paneHistoryOf(workspace, pane.id);
    for (let i = entry.index - 1; i >= 0; i -= 1) {
      const id = entry.stack[i];
      if (id === tabId || String(id).startsWith("cover:") || (plugin && pluginOfPlace(pane, id) === plugin)) continue;
      if (String(id).startsWith("plugin:") || pane.tabs.some((tab) => tab.id === id)) {
        back = { index: i, id };
        break;
      }
    }
  }
  if (plugin) workspace.pluginGroups.close(paneId, plugin);
  else workspace.ops.closeTab(workspace.state, paneId, tabId!);
  const after = workspace.panes.paneById(paneId);
  if (back && after && keptPlace(after, back.id) && !String(back.id).startsWith("cover:")) {
    paneHistoryOf(workspace, after.id).index = back.index;
    workspace.historyLock = true;
    try {
      if (String(back.id).startsWith("plugin:")) showPage(after, pluginOfPlace(after, back.id)!);
      else workspace.ops.activate(workspace.state, after.id, back.id);
      workspace.panes.apply();
      workspace.panes.persist();
    } finally {
      workspace.historyLock = false;
      workspace.persistHistory();
    }
    return;
  }
  workspace.panes.apply();
  workspace.panes.persist();
}

function closeWorkspaceCover(
  workspace: PlacesWorkspace,
  placeId: (pane: Pane) => string | null,
  leaveCoverDirectory: () => void,
) {
  if (!workspace.state.exclusive) return false;
  const pane = workspace.ops.focused(workspace.state);
  const entry = pane ? paneHistoryOf(workspace, pane.id) : null;
  const stepBack = Boolean(
    entry &&
      coverOf(entry.stack[entry.index]) === workspace.state.exclusive &&
      entry.index > 0 &&
      entry.stack[entry.index - 1] === placeId(pane),
  );
  if (stepBack) entry!.index -= 1;
  workspace.historyLock = stepBack;
  try {
    workspace.ops.setExclusive(workspace.state, null);
    leaveCoverDirectory();
    workspace.panes.apply();
    workspace.panes.persist();
  } finally {
    workspace.historyLock = false;
    workspace.persistHistory();
  }
  return true;
}

function leaveWorkspacePlugin(
  workspace: PlacesWorkspace,
  plugin: string,
  openCover: (kind: string, place?: string) => void,
  leaveCoverDirectory: () => void,
) {
  if (workspace.state.exclusive || !plugin || plugin === "home") return false;
  const pane = workspace.ops.focused(workspace.state);
  if (!pane || workspace.ops.shownPlugin(pane) !== plugin) return false;
  prunePlaces(workspace, pane.id, (id) => keptPlace(pane, id));
  const entry = paneHistoryOf(workspace, pane.id);
  for (let i = entry.index - 1; i >= 0; i -= 1) {
    const owner = pluginOfPlace(pane, entry.stack[i]);
    if (!owner || owner === plugin) continue;
    entry.index = i;
    visitWorkspacePlace(workspace, pane, entry.stack[i], openCover, leaveCoverDirectory);
    return true;
  }
  workspace.ops.openPlugin(workspace.state, "home");
  workspace.panes.apply();
  workspace.panes.persist();
  return true;
}

function syncPlaceHistoryButtons(workspace: PlacesWorkspace) {
  if (document.body.hasAttribute("data-assistant-max")) return;
  const back = document.querySelector<HTMLButtonElement>("[data-workspace-history=back]");
  const forward = document.querySelector<HTMLButtonElement>("[data-workspace-history=forward]");
  if (!back || !forward) return;
  const pane = workspace.ops.focused(workspace.state);
  if (!pane) {
    back.disabled = forward.disabled = true;
    return;
  }
  prunePlaces(workspace, pane.id, (id) => keptPlace(pane, id));
  const entry = paneHistoryOf(workspace, pane.id);
  back.disabled = entry.index <= 0 && !workspace.state.exclusive;
  forward.disabled = entry.index < 0 || entry.index >= entry.stack.length - 1;
}

function createPlaceCoverUi(workspace: PlacesWorkspace) {
  const coverLabel = (kind: string) =>
    kind === "market"
      ? globalThis.t.text("workbench.tab-workspace-places.plugin-market")
      : kind === "project-settings"
        ? globalThis.t.text("workbench.tab-workspace-places.project-settings")
        : kind === "settings"
          ? globalThis.t.text("workbench.tab-workspace-places.settings")
          : workspace.ops.pluginTitle(kind);
  const coverGlyph = (kind: string) =>
    document
      .querySelector<HTMLElement>(
        (workspace.COVER_OPENERS[kind] || '[data-plugin-id][data-work-surface-open="' + CSS.escape(kind) + '"]') +
          " svg",
      )
      ?.cloneNode(true) || null;
  const coverKindOf = (element: Element) =>
    Object.keys(workspace.COVER_OPENERS).find((kind) => element.closest<HTMLElement>(workspace.COVER_OPENERS[kind])) ||
    null;
  const markCoverOpeners = () => {
    const active = workspace.activeCoverOpener();
    for (const [kind, selector] of Object.entries(workspace.COVER_OPENERS)) {
      document.querySelectorAll<HTMLElement>(selector).forEach((opener) => {
        if (active === kind) opener.setAttribute("aria-current", "page");
        else if (opener.getAttribute("aria-current") === "page" && !opener.matches("[data-work-surface-open]"))
          opener.removeAttribute("aria-current");
      });
    }
  };
  const leaveCoverDirectory = () => {
    const directory = document.querySelector<HTMLElement>("[data-directory-pane]")?.dataset.desktopDirectory;
    if (directory === "settings" || directory === "project-settings") workspace.setDirectory("root", true, false);
  };
  return { coverLabel, coverGlyph, coverKindOf, markCoverOpeners, leaveCoverDirectory };
}

function announceWorkspacePlace(workspace: PlacesWorkspace, historyId: (pane: Pane) => string | null, restoringItem: boolean) {
  const pane = workspace.ops.focused(workspace.state);
  const next = {
    paneId: pane?.id || "",
    place: pane ? historyId(pane) || "" : "",
    cover: workspace.state.exclusive || null,
  };
  if (
    next.paneId === workspace.announcedPlace.paneId &&
    next.place === workspace.announcedPlace.place &&
    next.cover === (workspace.announcedPlace.cover ?? null)
  )
    return;
  const previous = workspace.announcedPlace;
  workspace.announcedPlace = next;
  document.dispatchEvent(new CustomEvent("molis-work:place-changed", { detail: { ...next, previous, restoringItem } }));
}

function stepWorkspaceHistory(
  workspace: PlacesWorkspace,
  openCover: (kind: string, place?: string) => void,
  closeCover: () => boolean,
  leaveCoverDirectory: () => void,
  delta: number,
) {
  if (document.body.hasAttribute("data-assistant-max")) {
    document.dispatchEvent(new CustomEvent("molis:assistant-history", { detail: delta }));
    return true;
  }
  const stepped = (moved: boolean) => {
    if (moved && delta < 0) workspace.host.returned();
    return moved;
  };
  const pane = workspace.ops.focused(workspace.state);
  if (!pane) return stepped(false);
  prunePlaces(workspace, pane.id, (id) => keptPlace(pane, id));
  const entry = paneHistoryOf(workspace, pane.id);
  const i = entry.index + delta;
  if (i < 0 || i >= entry.stack.length) return stepped(delta < 0 && workspace.state.exclusive ? closeCover() : false);
  entry.index = i;
  visitWorkspacePlace(workspace, pane, entry.stack[i], openCover, leaveCoverDirectory);
  return stepped(true);
}

/** Places and the way back: each pane's history, covers over the panes, leaving a plugin, closing a tab back, announcing the place, and stepping back from the keyboard and mouse. */
export function createPlaces(workspace: PlacesWorkspace) {
  const { coverLabel, coverGlyph, coverKindOf, markCoverOpeners, leaveCoverDirectory } = createPlaceCoverUi(workspace);
  const placeId = (pane: Pane) =>
    !pane
      ? null
      : pane.activeTabId ||
        (pane.viewPlugin
          ? "plugin:" +
            pane.viewPlugin +
            (workspace.openRecords[pane.viewPlugin] ? "|" + workspace.openRecords[pane.viewPlugin] : "")
          : "plugin:home");
  const historyId = (pane: Pane) =>
    workspace.state.exclusive
      ? "cover:" + workspace.state.exclusive + (workspace.coverPlace ? "|" + workspace.coverPlace : "")
      : placeId(pane);
  const rememberPlace = (key: string, id: string, kept: (id: string) => boolean) =>
    rememberPlaceInHistory(workspace, key, id, kept);
  const rememberTab = (pane: Pane) => {
    const id = historyId(pane);
    if (id) rememberPlace(pane.id, id, (place) => keptPlace(pane, place));
  };
  const syncHistoryButtons = () => syncPlaceHistoryButtons(workspace);
  const setExclusive = (surface: string | null) => {
    if (surface !== workspace.state.exclusive && !workspace.historyLock) workspace.coverPlace = "";
    workspace.ops.setExclusive(workspace.state, surface);
    workspace.panes.apply();
    workspace.panes.persist();
  };
  const openCover = (kind: string, place = "") => {
    const open = workspace.coverOpeners.get(kind);
    if (open) return open(place);
    workspace.setDirectory(kind === "settings" || kind === "project-settings" ? kind : "root", false, false);
    setExclusive(kind);
  };
  const closeCover = () => closeWorkspaceCover(workspace, placeId, leaveCoverDirectory);
  const goHistory = (delta: number) =>
    stepWorkspaceHistory(workspace, openCover, closeCover, leaveCoverDirectory, delta);
  const leavePlugin = (plugin: string) => leaveWorkspacePlugin(workspace, plugin, openCover, leaveCoverDirectory);
  let restoringItem = false;
  const announcePlace = () => announceWorkspacePlace(workspace, historyId, restoringItem);
  const returnTab = (id: string, surface: string) => {
    const matches = (tab: Tab) => tab.id === id && tab.plugin === surface;
    const side = workspace.state.side.blocks.find((tab) => tab.kind === "pane" && matches(tab));
    if (side) return { side };
    const pane = workspace.state.panes.find((pane) => pane.tabs.some(matches));
    return pane && { pane };
  };
  document.addEventListener("molis-work:layout-holds", (event) => {
    const detail = (event as CustomEvent).detail;
    if (!detail || typeof detail !== "object" || typeof detail.pane !== "string" || typeof detail.surface !== "string")
      return;
    const pane = workspace.panes.paneById(detail.pane);
    detail.answer = Boolean(
      returnTab(detail.pane, detail.surface) ||
        (pane &&
          (detail.surface === "home"
            ? !pane.activeTabId && !pane.viewPlugin
            : pane.viewPlugin === detail.surface || pane.tabs.some((tab) => tab.plugin === detail.surface))),
    );
  });
  async function closeTabAndFocus(paneId: string, tabId?: string, from = document.activeElement, focus = workspace.strip.focusActiveTab) {
    if ((await closeTabBackInWorkspace(workspace, paneId, tabId)) === false) return;
    if (!document.activeElement || document.activeElement === document.body || document.activeElement === from) focus();
  }
  /** What the person closes: asked about first where work would stop with it. `apply` is the same close, on the arrangement it is given. */
  const closing = (apply: (state: WorkspaceState) => unknown, close: () => void) =>
    closeAsked(() => goesWith(workspace.state, apply), { route: workspace.host.route, say: (words, failed) => workspace.showToast?.(words, failed) }, close);
  return {
    coverLabel,
    leaveCoverDirectory,
    closeTabBack: (paneId: string, tabId?: string) => closeTabBackInWorkspace(workspace, paneId, tabId),
    closeTabAndFocus,
    closing,
    /** The person's own close of a tab. `after`: once it is closed, unless they went on somewhere else while its work was being stopped. */
    closeByPerson(paneId: string, tabId: string | undefined, after?: () => void) {
      const from = document.activeElement;
      closing(
        (state) => tabId && workspace.ops.closeTab(state, paneId, tabId),
        () => {
          // It can have been moved to the other half meanwhile.
          const pane = workspace.state.panes.find((one) => one.tabs.some((tab) => tab.id === tabId));
          if (after) void closeTabAndFocus(pane?.id ?? paneId, tabId, from, after);
          else void closeTabBackInWorkspace(workspace, pane?.id ?? paneId, tabId);
        },
      );
    },
    rememberTab,
    announcePlace,
    // Only applying the saved place is a restore. A press while its source is loading is still a new visit.
    restoreItem(apply: () => void) {
      const previous = restoringItem;
      restoringItem = true;
      try {
        apply();
      } finally {
        restoringItem = previous;
      }
    },
    syncHistoryButtons,
    markCoverOpeners,
    coverGlyph,
    closeCover,
    notePlace() {
      const pane = workspace.ops.focused(workspace.state);
      if (!pane || workspace.state.exclusive || workspace.historyLock || workspace.applying) return;
      rememberTab(pane);
      workspace.persistHistory();
      syncHistoryButtons();
      announcePlace();
    },
    sideColumn: () =>
      workspace.column === "side" && !workspace.state.exclusive && Boolean(workspace.sidePane?.isOpen()),
    historyCoverPlace(kind: string) {
      const pane = workspace.ops.focused(workspace.state);
      const entry = pane ? workspace.tabHistory.get(pane.id) : null;
      const id = String(entry?.stack[entry.index] ?? "");
      return coverOf(id) === kind ? id.split("|").slice(1).join("|") : "";
    },
    editable,
    rememberPlace,
    goHistory,
    historyStep: (event: KeyboardEvent) => historyShortcut(event, workspace.MAC),
    sideButton,
    openLayer,
    coverKindOf,
    returnToTab(id: string, surface: string) {
      const target = returnTab(id, surface);
      if (!target) return false;
      if (target.side) {
        workspace.column = "side";
        workspace.sidePane!.open(target.side.itemId!);
      } else {
        workspace.column = "main";
        workspace.strip.activate(target.pane.id, id);
      }
      return true;
    },
    setExclusive,
    leavePlugin,
    openCover,
    registerCover(kind: string, open: (place?: string) => void) {
      if (kind && typeof open === "function") workspace.coverOpeners.set(kind, open);
    },
    noteCover(kind: string, place: string, replace = false) {
      if (workspace.state.exclusive !== kind || workspace.coverPlace === (place || "")) return;
      workspace.coverPlace = place || "";
      markCoverOpeners();
      if (workspace.historyLock) return;
      const pane = workspace.ops.focused(workspace.state);
      if (!pane) return;
      const entry = paneHistoryOf(workspace, pane.id);
      if (entry.stack[entry.index] === "cover:" + kind || (replace && coverOf(entry.stack[entry.index]) === kind))
        entry.stack[entry.index] = historyId(pane)!;
      else rememberTab(pane);
      workspace.persistHistory();
      syncHistoryButtons();
      announcePlace();
    },
    restoredCoverPlace: (kind: string) => (workspace.state.exclusive === kind ? workspace.coverPlace : ""),
  };
}

type ShortcutsWorkspace = Workspace;

function bindTabStripAndCoverShortcuts(workspace: ShortcutsWorkspace) {
  const { panesEl, titlebarStrip, places, strip, MAC } = workspace;
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || composing(event) || event.shiftKey || event.altKey) return;
    if (!(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    const close = event.key.toLowerCase() === "w",
      n = /^Digit[1-9]$/.test(event.code) ? Number(event.code.slice(5)) : 0;
    if (!close && !n) return;
    if (close && document.body.hasAttribute("data-assistant-max")) return;
    if (
      workspace.state.exclusive ||
      workspace.column === "side" ||
      document.querySelector<HTMLElement>("dialog[open]") ||
      (event.target as HTMLElement)?.closest?.<HTMLElement>(".xterm")
    )
      return;
    const activeStrip =
      titlebarStrip && !titlebarStrip.hidden
        ? titlebarStrip
        : panesEl.querySelector<HTMLElement>(
            '[data-tab-pane="' + workspace.state.focusedPaneId + '"] [data-tab-strip]',
          );
    const paneId =
      activeStrip && activeStrip === titlebarStrip ? titlebarStrip.dataset.chromePane : workspace.state.focusedPaneId;
    const tabs = activeStrip
      ? [...activeStrip.querySelectorAll<HTMLElement>("[data-tab-id]")].filter((node) => node.getClientRects().length)
      : [];
    const tab = close
      ? tabs.find((node) => node.hasAttribute("aria-current"))
      : tabs[n === 9 ? tabs.length - 1 : n - 1];
    if (!paneId || !tab) return;
    event.preventDefault();
    if (close) return places.closeByPerson(paneId, tab.dataset.tabId, () => strip.focusActiveTab());
    strip.activate(paneId, tab.dataset.tabId);
    strip.focusActiveTab();
  });
  window.addEventListener("mousedown", (event) => {
    if (places.sideButton(event)) event.preventDefault();
  });
  window.addEventListener("mouseup", (event) => {
    if (!places.sideButton(event)) return;
    event.preventDefault();
    places.goHistory(event.button === 3 ? -1 : 1);
  });
  let escapeHadLayer = false;
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") escapeHadLayer = places.openLayer();
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "Escape" ||
      !workspace.state.exclusive ||
      escapeHadLayer ||
      event.defaultPrevented ||
      places.editable(event.target as HTMLElement)
    )
      return;
    event.preventDefault();
    places.closeCover();
    strip.focusActiveTab();
  });
  window.addEventListener(
    "click",
    (event) => {
      if (!workspace.state.exclusive || (event.target as HTMLElement)?.nodeType !== 1) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const kind = places.coverKindOf(event.target as HTMLElement);
      if (!kind || kind !== workspace.activeCoverOpener()) return;
      event.preventDefault();
      event.stopPropagation();
      (event.target as HTMLElement).closest<HTMLDetailsElement>("details[open]")?.removeAttribute("open");
      places.closeCover();
    },
    true,
  );
  panesEl.addEventListener("keydown", (event) => {
    if (!(event.target as HTMLElement).closest<HTMLElement>("[data-tab-sash]"))
      strip.handleStripKey(
        (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane!,
        event,
      );
  });
}

/** Column focus tracking, keyboard shortcuts (⌘⇧↵, ⌘[/], ⌘W, ⌘1..9, Esc cover), mouse history buttons, and cover toggle clicks. */
export function bindPlaceShortcuts(workspace: ShortcutsWorkspace) {
  const { panesEl, titlebarStrip, panes, places, strip, menus, MAC } = workspace;
  const columnOf = (node: HTMLElement) =>
    node?.closest?.<HTMLElement>("[data-side-panel]")
      ? "side"
      : node?.closest?.<HTMLElement>("[data-tab-panes], [data-titlebar-tabs]")
        ? "main"
        : "";
  const followColumn = (node: HTMLElement) => {
    const next = columnOf(node);
    if (next && next !== workspace.column) {
      workspace.column = next;
      places.syncHistoryButtons();
      strip.markFocus();
    }
    if (next === "main" && node && !node.closest?.<HTMLElement>("[data-tab-strip], [data-tab-close], [data-tab-add]")) {
      const paneId = node.closest?.<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
      if (paneId && paneId !== workspace.state.focusedPaneId && panes.paneById(paneId)) {
        workspace.state.focusedPaneId = paneId;
        panes.apply();
        panes.persist();
      }
    }
  };
  document.addEventListener("pointerdown", (event) => followColumn(event.target as HTMLElement), true);
  document.addEventListener("focusin", (event) => followColumn(event.target as HTMLElement));
  window.addEventListener("blur", () => setTimeout(() => followColumn(document.activeElement! as HTMLElement)));
  document.addEventListener("molis:side-shown", () => {
    if (workspace.state.solo) panes.apply();
    if (workspace.column === "side" && !workspace.sidePane?.isOpen()) {
      workspace.column = "main";
      places.syncHistoryButtons();
      strip.markFocus();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (
      composing(event) ||
      event.key !== "Enter" ||
      !event.shiftKey ||
      event.altKey ||
      !(MAC ? event.metaKey : event.ctrlKey) ||
      places.editable(event.target as HTMLElement)
    )
      return;
    event.preventDefault();
    menus.toggleSolo();
    panes.apply();
    panes.persist();
  });
  panesEl.addEventListener("click", (event) => {
    const pane = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]");
    if (!pane) return;
    if (strip.handleStripClick(pane.dataset.tabPane!, event)) return;
    if (workspace.state.focusedPaneId !== pane.dataset.tabPane)
      strip.activate(
        pane.dataset.tabPane!,
        pane.querySelector<HTMLElement>("[data-tab-id][aria-current]")?.dataset.tabId,
      );
  });
  if (titlebarStrip) {
    titlebarStrip.addEventListener("click", (event) =>
      strip.handleStripClick(titlebarStrip.dataset.chromePane!, event),
    );
    titlebarStrip.addEventListener("keydown", (event) =>
      strip.handleStripKey(titlebarStrip.dataset.chromePane!, event),
    );
  }
  document.addEventListener("molis:assistant-directory", places.syncHistoryButtons);
  document.querySelector<HTMLButtonElement>(".workspace-history")?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-workspace-history]");
    if (!button || button.disabled) return;
    if (button.dataset.workspaceHistory === "back") places.goHistory(-1);
    if (button.dataset.workspaceHistory === "forward") places.goHistory(1);
  });
  document.addEventListener("keydown", (event) => {
    if (composing(event)) return;
    const delta = places.historyStep(event);
    if (
      !delta ||
      document.body.hasAttribute("data-assistant-max") ||
      document.querySelector<HTMLElement>("dialog[open]")
    )
      return;
    event.preventDefault();
    places.goHistory(delta);
  });
  bindTabStripAndCoverShortcuts(workspace);
}

export interface SurfaceSelection {
  directory?: DirectoryPageQuery;
  surface?: string;
  id?: string;
  panel?: string;
  intent?: "open" | "select" | "restore";
  file?: unknown;
}

interface HomeDestination {
  kind: string;
  section?: string;
  title?: string;
  item_id?: string;
  shell_key?: string;
  frame_path?: string;
  owner_plugin_id?: string;
  target?: { surface: string; id: string; title?: string };
  selection?: SurfaceSelection;
  installation?: { scope: string; install_id: string; installation_generation: number; manifest_digest: string };
  producer?: string;
}

// An installed page path binds the homepage reply to the same release as the shell's mount.
function signedHomeStage(mount: HTMLElement, owner: string, path: string) {
  const source = mount.dataset.pluginPageSource;
  if (mount.dataset.installedPlugin !== owner || !source) return null;
  const url = new URL(path, location.origin);
  return url.origin === location.origin && new URL(source, location.origin).href === url.href ? mount : null;
}

// The mounted main page of the exact release the homepage's reply names, or nothing.
function nativeHomeMount(mount: HTMLElement, result: HomeDestination) {
  if (typeof result.producer !== "string") return null;
  const proof = JSON.parse(result.producer),
    installation = result.installation!;
  if (
    !Array.isArray(proof) ||
    [
      installation.scope,
      installation.install_id,
      installation.installation_generation,
      installation.manifest_digest,
    ].some((value, index) => value !== proof[index])
  )
    return null;
  return (
    [mount, ...mount.querySelectorAll<HTMLElement>("[data-plugin-producer]")].find(
      (node) =>
        node.dataset.pluginOwner === result.owner_plugin_id &&
        node.dataset.pluginProducer === result.producer &&
        node.dataset.pluginSlot === "workbench.main",
    ) || null
  );
}

// Only the shell calls this with the protected homepage's reply. It binds the reply back to this pane and its actual mount.
export function openHomeDestination(
  workspace: Pick<Workspace, "state" | "ops" | "column" | "removedPlugin">,
  actions: {
    openSettingsPageEvent(plugin: string, scope?: string): void;
    findTopLevelSurface(plugin: string): HTMLElement | null;
    findOwnMainTemplate(origin: HTMLElement, surface: string | undefined): HTMLElement | undefined;
    openItem(
      plugin: string,
      itemId: string,
      title?: string,
      view?: string,
      opened?: { from?: string; focus?: boolean } | string,
    ): void;
    openPlugin(plugin: string, view?: string, panel?: string, file?: unknown): void;
    selectSideView(tab: Tab, selection: SurfaceSelection): boolean;
    selectPluginView(pane: Pane, plugin: string, selection: SurfaceSelection): boolean;
  },
  reply: unknown,
  pane: Pane,
  home = true,
) {
  const result = reply as HomeDestination;
  const atOrigin = () =>
    !workspace.state.exclusive &&
    pane === workspace.ops.focused(workspace.state) &&
    (!home || workspace.ops.shownPlugin(pane) === "home");
  if (!result || !pane || !atOrigin()) return false;
  if (home && result.kind === "settings" && result.section === "plugins") {
    actions.openSettingsPageEvent(result.section);
    return true;
  }
  if (home && result.kind === "work_event") {
    const target = result.target;
    if (!target || typeof target.id !== "string") return false;
    if (target.surface === "settings") return actions.openSettingsPageEvent(target.id), true;
    if (target.surface === "project-settings") return actions.openSettingsPageEvent(target.id, "project"), true;
    if (target.surface === "assistant" && target.id) {
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: target.id, atOrigin } }));
      return true;
    }
    return false;
  }
  if (
    result.kind !== "stage" ||
    !result.selection ||
    !result.installation ||
    typeof result.shell_key !== "string" ||
    typeof result.owner_plugin_id !== "string"
  )
    return false;
  const plugin = result.shell_key,
    mount = actions.findTopLevelSurface(plugin),
    selection = result.selection;
  if (!mount || workspace.removedPlugin(plugin)) return false;
  workspace.state.focusedPaneId = pane.id;
  const mounted =
    result.frame_path === undefined
      ? nativeHomeMount(mount, result)
      : typeof result.frame_path === "string" && signedHomeStage(mount, result.owner_plugin_id, result.frame_path);
  if (!mounted) return false;
  const subview = selection.surface !== "workbench";
  if (subview && !actions.findOwnMainTemplate(mounted, selection.surface)) return false;
  if (result.item_id && !subview) {
    actions.openItem(plugin, result.item_id, result.title, undefined, { focus: true });
    return true;
  }
  actions.openPlugin(plugin);
  if (!selection.panel && !subview) return true;
  const target = subview
    ? { ...selection, id: result.item_id }
    : { id: selection.id, panel: selection.panel, intent: selection.intent };
  if (workspace.column === "side") {
    const tab = workspace.ops.sideFront(workspace.state);
    return tab?.kind === "pane" && tab.plugin === plugin && !tab.item && actions.selectSideView(tab, target);
  }
  return actions.selectPluginView(workspace.ops.focused(workspace.state), plugin, target);
}

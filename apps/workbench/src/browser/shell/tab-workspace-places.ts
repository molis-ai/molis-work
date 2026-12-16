import type { Pane, Tab } from "./tabs.js";
import type { Workspace } from "./tab-workspace.js";

/** Places and the way back: each pane's history, covers over the panes, leaving a plugin, closing a tab back, announcing the place, and stepping back from the keyboard and mouse. */

export function createPlaces(
  workspace: Pick<
    Workspace,
    | "host"
    | "ops"
    | "COVER_OPENERS"
    | "activeCoverOpener"
    | "tabHistory"
    | "openRecords"
    | "state"
    | "coverPlace"
    | "column"
    | "sidePane"
    | "historyLock"
    | "HISTORY_LIMIT"
    | "coverOpeners"
    | "setDirectory"
    | "surfaceShows"
    | "saveRecords"
    | "panes"
    | "plugins"
    | "strip"
    | "persistHistory"
    | "pluginGroups"
    | "announcedPlace"
    | "applying"
    | "MAC"
  >,
) {
  const coverLabel = (kind: string) =>
    kind === "market"
      ? globalThis.t.text("workbench.tab-workspace-places.plugin-market")
      : kind === "project-settings"
        ? globalThis.t.text("workbench.tab-workspace-places.project-settings")
        : kind === "settings"
          ? globalThis.t.text("workbench.tab-workspace-places.settings")
          : workspace.ops.pluginTitle(kind);
  // The glyph comes from the entry that opened the cover.
  const coverGlyph = (kind: string) =>
    document
      .querySelector<HTMLElement>(
        (workspace.COVER_OPENERS[kind] || '[data-plugin-id][data-work-surface-open="' + CSS.escape(kind) + '"]') + " svg",
      )
      ?.cloneNode(true) || null;
  const coverKindOf = (element: Element) =>
    Object.keys(workspace.COVER_OPENERS).find((kind) => element.closest<HTMLElement>(workspace.COVER_OPENERS[kind])) || null;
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
  const paneHistory = (paneId: string) => {
    let entry = workspace.tabHistory.get(paneId);
    if (!entry) {
      entry = { stack: [], index: -1 };
      workspace.tabHistory.set(paneId, entry);
    }
    return entry;
  };
  // A plugin's page is a place, and so is a record opened on it ("plugin:<id>|<record>"): Back from a note is its list. The
  // project home, shown by a pane with neither, is "plugin:home".
  const placeId = (pane: Pane) =>
    !pane
      ? null
      : pane.activeTabId ||
        (pane.viewPlugin
          ? "plugin:" + pane.viewPlugin + (workspace.openRecords[pane.viewPlugin] ? "|" + workspace.openRecords[pane.viewPlugin] : "")
          : "plugin:home");
  const showPage = (pane: Pane, plugin: string) => {
    pane.viewPlugin = plugin === "home" ? null : plugin;
    pane.activeTabId = null;
  };
  const historyId = (pane: Pane) =>
    workspace.state.exclusive
      ? "cover:" + workspace.state.exclusive + (workspace.coverPlace ? "|" + workspace.coverPlace : "")
      : placeId(pane);
  const coverOf = (id: string) => (String(id).startsWith("cover:") ? String(id).slice("cover:".length).split("|")[0] : "");
  const keptPlace = (pane: Pane, id: string) =>
    id === "plugin:home" ||
    (String(id).startsWith("plugin:")
      ? pane.tabs.some((tab) => tab.kind === "plugin" && tab.plugin === pluginOfPlace(pane, id))
      : String(id).startsWith("cover:") || pane.tabs.some((tab) => tab.id === id));
  const pluginOfPlace = (pane: Pane, id: string) =>
    String(id).startsWith("plugin:")
      ? String(id).slice("plugin:".length).split("|")[0]
      : String(id).startsWith("cover:")
        ? null
        : pane.tabs.find((tab) => tab.id === id)?.plugin || null;
  // A history keeps only the places still there (`kept`): a pane's, or the right side's tabs under "side".
  const prunePlaces = (key: string, kept: (id: string) => boolean) => {
    const entry = paneHistory(key);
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
  };
  const pruneHistory = (pane: Pane) => prunePlaces(pane.id, (id: string) => keptPlace(pane, id));
  const sideKept = (key: string) => workspace.state.side.tabs.some((tab) => tab.itemId === key);
  const sideColumn = () => workspace.column === "side" && !workspace.state.exclusive && Boolean(workspace.sidePane?.isOpen());
  const rememberTab = (pane: Pane) => {
    const id = historyId(pane);
    if (id) rememberPlace(pane.id, id, (place) => keptPlace(pane, place));
  };
  const rememberPlace = (key: string, id: string, kept: (id: string) => boolean) => {
    prunePlaces(key, kept);
    const entry = paneHistory(key);
    if (entry.stack[entry.index] === id) return;
    if (workspace.historyLock) {
      // A step through history already moved the index; settle on the matching entry nearest to it.
      let found = -1;
      entry.stack.forEach((candidate, index) => {
        if (candidate === id && (found < 0 || Math.abs(index - entry.index) < Math.abs(found - entry.index))) found = index;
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
  };
  const syncHistoryButtons = () => {
    const back = document.querySelector<HTMLButtonElement>("[data-workspace-history=back]");
    const forward = document.querySelector<HTMLButtonElement>("[data-workspace-history=forward]");
    if (!back || !forward) return;
    const pane = workspace.ops.focused(workspace.state),
      inSide = sideColumn();
    if (!pane) {
      back.disabled = true;
      forward.disabled = true;
      return;
    }
    if (inSide) prunePlaces("side", sideKept);
    else pruneHistory(pane);
    const entry = paneHistory(inSide ? "side" : pane.id);
    // A cover can always be stepped out of, even when nothing was visited before it.
    back.disabled = entry.index <= 0 && !workspace.state.exclusive;
    forward.disabled = entry.index < 0 || entry.index >= entry.stack.length - 1;
  };
  const registerCover = (kind: string, open: (place?: string) => void) => {
    if (kind && typeof open === "function") workspace.coverOpeners.set(kind, open);
  };
  const openCover = (kind: string, place = "") => {
    const open = workspace.coverOpeners.get(kind);
    if (open) {
      open(place);
      return;
    }
    workspace.setDirectory(kind === "settings" || kind === "project-settings" ? kind : "root", false, false);
    setExclusive(kind);
  };
  // A cover's own directory (settings categories) gives the column back to what the pane shows.
  const leaveCoverDirectory = () => {
    const directory = document.querySelector<HTMLElement>("[data-directory-pane]")?.dataset.desktopDirectory;
    if (directory === "settings" || directory === "project-settings") workspace.setDirectory("root", true, false);
  };
  const visitPlace = (pane: Pane, id: string) => {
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
        // Say what the page will show before showing it, so history settles on this entry and not its neighbour.
        if (record) workspace.openRecords[plugin] = record;
        else delete workspace.openRecords[plugin];
        workspace.saveRecords();
        showPage(pane, plugin);
        workspace.panes.apply();
        workspace.panes.persist();
        // A page shown for the first time reopens its record on its own; otherwise put the page where the entry says.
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
  };
  const goHistory = (delta: number) => {
    // The shell's own back step is where a located target is left: tell the work records (OCL-07「返回」).
    const stepped = (moved: boolean) => {
      if (moved && delta < 0) workspace.host.returned();
      return moved;
    };
    const pane = workspace.ops.focused(workspace.state);
    if (sideColumn()) {
      prunePlaces("side", sideKept);
      const entry = paneHistory("side"),
        i = entry.index + delta;
      if (i < 0 || i >= entry.stack.length) return stepped(false);
      entry.index = i;
      workspace.historyLock = true;
      try {
        workspace.sidePane!.open(entry.stack[i]);
      } finally {
        workspace.historyLock = false;
        workspace.persistHistory();
        syncHistoryButtons();
      }
      return stepped(true);
    }
    if (!pane) return stepped(false);
    pruneHistory(pane);
    const entry = paneHistory(pane.id);
    const i = entry.index + delta;
    if (i < 0 || i >= entry.stack.length) {
      // Back out of a cover that was restored with nothing before it.
      if (delta < 0 && workspace.state.exclusive) return stepped(closeCover());
      return stepped(false);
    }
    entry.index = i;
    visitPlace(pane, entry.stack[i]);
    return stepped(true);
  };
  /** Close the cover over the panes; they show exactly what they showed. Counts as a step back when it is one. */
  const closeCover = () => {
    if (!workspace.state.exclusive) return false;
    const pane = workspace.ops.focused(workspace.state);
    const entry = pane ? paneHistory(pane.id) : null;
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
  };
  /**
   * The bar's second press: a pane showing this plugin (its page or one of its tabs) goes back to where it was
   * before the plugin — the latest earlier place in its history that belongs to something else — or to the
   * project's home when there is none. Covers in between are skipped: they lay over the pane, not in it.
   */
  const leavePlugin = (plugin: string) => {
    if (workspace.state.exclusive || !plugin || plugin === "home") return false;
    const pane = workspace.ops.focused(workspace.state);
    if (!pane || workspace.ops.shownPlugin(pane) !== plugin) return false;
    pruneHistory(pane);
    const entry = paneHistory(pane.id);
    for (let i = entry.index - 1; i >= 0; i -= 1) {
      const owner = pluginOfPlace(pane, entry.stack[i]);
      if (!owner || owner === plugin) continue;
      entry.index = i;
      visitPlace(pane, entry.stack[i]);
      return true;
    }
    workspace.ops.openPlugin(workspace.state, "home");
    workspace.panes.apply();
    workspace.panes.persist();
    return true;
  };
  /** Closing the tab being looked at returns to where the pane was before it, when that place is still there. */
  const closeTabBack = (paneId: string, tabId?: string) => {
    const pane = workspace.panes.paneById(paneId);
    const plugin = pane?.tabs.find((tab) => tab.id === tabId && tab.kind === "plugin")?.plugin || "";
    let back = null;
    if (
      pane &&
      (pane.activeTabId === tabId || (plugin && workspace.ops.shownPlugin(pane) === plugin && !pane.activeTabId)) &&
      !workspace.state.exclusive
    ) {
      pruneHistory(pane);
      const entry = paneHistory(pane.id);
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
      paneHistory(after.id).index = back.index;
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
  };
  // The cover field says which cover lies over the panes (or null), so a cover closing or changing is heard even with no pane focused.
  const announcePlace = () => {
    const pane = workspace.ops.focused(workspace.state);
    const next = { paneId: pane?.id || "", place: pane ? historyId(pane) || "" : "", cover: workspace.state.exclusive || null };
    if (
      next.paneId === workspace.announcedPlace.paneId &&
      next.place === workspace.announcedPlace.place &&
      next.cover === (workspace.announcedPlace.cover ?? null)
    )
      return;
    const previous = workspace.announcedPlace;
    workspace.announcedPlace = next;
    document.dispatchEvent(new CustomEvent("molis-work:place-changed", { detail: { ...next, previous } }));
  };
  // A settings trip follows the original tab even when another copy of its object is visible.
  const returnTab = (id: string, surface: string) => {
    const matches = (tab: Tab) => tab.id === id && tab.plugin === surface;
    const side = workspace.state.side.tabs.find((tab) => tab.kind === "pane" && matches(tab));
    if (side) return { side };
    const pane = workspace.state.panes.find((pane) => pane.tabs.some(matches));
    return pane && { pane };
  };
  const returnToTab = (id: string, surface: string) => {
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
  };
  document.addEventListener("molis-work:layout-holds", (event) => {
    const detail = (event as CustomEvent).detail;
    if (!detail || typeof detail !== "object" || typeof detail.pane !== "string" || typeof detail.surface !== "string") return;
    const pane = workspace.panes.paneById(detail.pane);
    detail.answer = Boolean(
      returnTab(detail.pane, detail.surface) ||
        (pane &&
          (detail.surface === "home"
            ? !pane.activeTabId && !pane.viewPlugin
            : pane.viewPlugin === detail.surface || pane.tabs.some((tab) => tab.plugin === detail.surface))),
    );
  });
  /** The page itself moved (a record opened or closed on it): one step of history, outside any history walk. */
  const notePlace = () => {
    const pane = workspace.ops.focused(workspace.state);
    if (!pane || workspace.state.exclusive || workspace.historyLock || workspace.applying) return;
    rememberTab(pane);
    workspace.persistHistory();
    syncHistoryButtons();
    announcePlace();
  };
  /** A cover says where inside it the person went; the first place replaces the bare entry the cover opened with. */
  const noteCover = (kind: string, place: string, replace = false) => {
    if (workspace.state.exclusive !== kind || workspace.coverPlace === (place || "")) return;
    workspace.coverPlace = place || "";
    markCoverOpeners();
    if (workspace.historyLock) return;
    const pane = workspace.ops.focused(workspace.state);
    if (!pane) return;
    const entry = paneHistory(pane.id);
    if (entry.stack[entry.index] === "cover:" + kind || (replace && coverOf(entry.stack[entry.index]) === kind))
      entry.stack[entry.index] = historyId(pane)!;
    else rememberTab(pane);
    workspace.persistHistory();
    syncHistoryButtons();
    announcePlace();
  };
  /** Where inside a cover restored by a reload the person was (its history entry), so it reopens there, not on its first page. */
  const historyCoverPlace = (kind: string) => {
    const pane = workspace.ops.focused(workspace.state);
    const entry = pane ? workspace.tabHistory.get(pane.id) : null;
    const id = String(entry?.stack[entry.index] ?? "");
    return coverOf(id) === kind ? id.split("|").slice(1).join("|") : "";
  };
  const restoredCoverPlace = (kind: string) => (workspace.state.exclusive === kind ? workspace.coverPlace : "");
  const setExclusive = (surface: string | null) => {
    if (surface !== workspace.state.exclusive && !workspace.historyLock) workspace.coverPlace = "";
    workspace.ops.setExclusive(workspace.state, surface);
    workspace.panes.apply();
    workspace.panes.persist();
  };
  const editable = (node: HTMLElement) =>
    node?.nodeType === 1 &&
    Boolean(node.closest<HTMLTextAreaElement>('input, textarea, select, [contenteditable=""], [contenteditable="true"], .xterm'));
  const historyStep = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat) return 0;
    if (workspace.MAC && event.metaKey && !event.altKey && !event.ctrlKey && (event.key === "[" || event.key === "]"))
      return event.key === "[" ? -1 : 1;
    if (
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !editable(event.target as HTMLElement)
    )
      return event.key === "ArrowLeft" ? -1 : 1;
    return 0;
  };
  // The side buttons would otherwise take the browser away from the workbench.
  const sideButton = (event: MouseEvent) => event.button === 3 || event.button === 4;
  const openLayer = () =>
    [
      ...document.querySelectorAll<HTMLDetailsElement>(
        "dialog[open], :popover-open, details[open][data-layer-open], details[open][data-project-menu], details[open][data-global-menu], [data-plugin-picker-popover]:not([hidden]), [data-top-corner-list]:not([hidden]), #mw-account-menu:not([hidden]), [data-work-lists]:not([hidden]), [data-work-line][data-stack-open], [data-work-task-float]:not(:empty), [data-compose-menu]:not([hidden]), [data-assistant-notices]:not([hidden]), [data-assistant-works]:not([hidden]), [data-side-tabs][data-side-menu]:not([hidden]), [data-assistant-panel]:not([hidden]), [data-cover-layer]:not([hidden]), form[aria-busy=true]",
      ),
    ].some(
      (node) =>
        !node.closest<HTMLElement>("[hidden], [inert]") && node.getClientRects().length && getComputedStyle(node).visibility === "visible",
    );
  return {
    coverLabel,
    leaveCoverDirectory,
    closeTabBack,
    rememberTab,
    announcePlace,
    syncHistoryButtons,
    markCoverOpeners,
    coverGlyph,
    closeCover,
    notePlace,
    sideColumn,
    historyCoverPlace,
    editable,
    rememberPlace,
    sideKept,
    goHistory,
    historyStep,
    sideButton,
    openLayer,
    coverKindOf,
    returnToTab,
    setExclusive,
    leavePlugin,
    openCover,
    registerCover,
    noteCover,
    restoredCoverPlace,
  };
}

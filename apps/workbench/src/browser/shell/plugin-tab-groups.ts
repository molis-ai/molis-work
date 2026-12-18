import type { ClosedTab, Pane, Tab, TabOps, WorkspaceState } from "./tabs.js";
import { requestTransfer } from "./spatial-transfer.js";

interface ClosedEntry {
  record: ClosedTab;
  until: number;
  reopen?: () => boolean;
}
interface GroupHost {
  getState(): WorkspaceState;
  ops: TabOps;
  apply(): void;
  persist(): void;
  rows(plugin: string): string[] | null;
  editable(node: HTMLElement): boolean;
  appendTab(parent: HTMLElement, pane: Pane, tab: Tab): void;
  removed?(plugin: string): boolean;
  hues?: Record<string, string | null | undefined>;
}

/**
 * The group colour of the workbench's own surfaces on the tab strip, which no plugin declares. A plugin's colour is the `hue` its
 * Manifest declares, read from the page's plugin directory (`script[data-plugin-directory]`) and handed in as `hues`; the platform
 * does not keep a list of plugins (W5-02 PR-D, PG-075). If that directory script is absent, plugin groups use the same
 * id-based spare hues as plugins that declare no hue.
 */
const SURFACE_HUES = { home: "gray", characters: "purple", workspace: "slate", settings: "steel" };
/** Hues a plugin outside the catalog (one built in the studio) may get, picked by its id so it keeps it. */
const SPARE_HUES = ["blue", "green", "orange", "purple", "cyan", "pink", "yellow", "mint", "red", "indigo"];

/**
 * Plugin groups on the tab strip: drawing a plugin's automatic group, the plugin tab as the current place, closing a
 * group with a way back, and ⌘/Ctrl- or middle-click on a record opening it as a tab in its group.
 */
export const createPluginGroups = ({
  getState,
  ops,
  apply,
  persist,
  rows,
  editable,
  appendTab,
  removed = () => false,
  hues = {},
}: GroupHost) => {
  const HUES: Record<string, string | null | undefined> = { ...SURFACE_HUES, ...hues };
  const SPARE = SPARE_HUES;
  const hueOf = (plugin: string) =>
    HUES[plugin] || SPARE[[...String(plugin)].reduce((sum, char) => sum + char.charCodeAt(0), 0) % SPARE.length];
  const UNDO_MS = 6000;
  const closed: ClosedEntry[] = [];
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  /** The plugin tab is the current tab while its pane shows that plugin's own page. */
  const shows = (pane: Pane, tab: Tab) =>
    tab.kind === "plugin" && !pane.activeTabId && pane.viewPlugin === tab.plugin && !getState().exclusive;
  /** Draw the automatic group that starts at tabs[index]; answers the index after it, or -1 when no group starts there. */
  const render = (parent: HTMLElement, pane: Pane, index: number) => {
    const first = pane.tabs[index];
    if (!ops.isLoose(first)) return -1;
    const plugin = first.plugin;
    let end = index;
    while (end < pane.tabs.length && ops.isLoose(pane.tabs[end]) && pane.tabs[end].plugin === plugin) end += 1;
    const members = pane.tabs.slice(index, end);
    const head = members.find((tab) => tab.kind === "plugin");
    if (!head) return -1;
    const wrap = document.createElement("div");
    wrap.className = "tab-group tab-plugin-group";
    wrap.dataset.pluginGroup = plugin;
    wrap.style.setProperty("--group-color", "var(--hue-" + hueOf(plugin) + ")");
    wrap.dataset.active = String(members.some((tab) => tab.id === pane.activeTabId || shows(pane, tab)));
    if (head?.collapsed) wrap.dataset.collapsed = "true";
    const pages = document.createElement("div");
    pages.className = "tab-group-pages";
    members.forEach((tab) => appendTab(pages, pane, tab));
    const items = members.length - (head ? 1 : 0);
    const trigger = pages.querySelector<HTMLElement>('[data-tab-kind="plugin"] .tab-item-trigger');
    // A plugin tab with tabs behind it says whether they are shown, and how many, as a person's group label does.
    if (trigger && items) {
      trigger.setAttribute("aria-expanded", String(!head.collapsed));
      trigger.setAttribute(
        "aria-label",
        trigger.getAttribute("aria-label") + " · " + globalThis.t.text("workbench.plugin-tab-groups.tabs-group-n", { n: items }),
      );
    }
    if (head?.collapsed && items) {
      const count = document.createElement("span");
      count.className = "tab-group-count";
      count.textContent = String(items);
      count.title = globalThis.t.text("workbench.plugin-tab-groups.tabs-group-n", { n: items });
      count.setAttribute("aria-hidden", "true");
      pages.querySelector<HTMLElement>('[data-tab-kind="plugin"]')?.append(count);
    }
    // A plugin taken out of the project keeps its group where it was, greyed and marked removed (07-S1 keeps it, S3 draws it).
    if (removed(plugin)) {
      wrap.dataset.groupState = "removed";
      const tag = document.createElement("span");
      tag.className = "tab-group-tag";
      tag.textContent = globalThis.t.text("workbench.plugin-tab-groups.removed");
      pages.append(tag);
    }
    wrap.append(pages);
    parent.append(wrap);
    return end;
  };
  const undoLabel = (record: ClosedTab) =>
    globalThis.t.text("workbench.plugin-tab-groups.reopen-plugin", {
      plugin: (record.side ? record.title : ops.pluginTitle(record.plugin))!,
    });
  // Screen readers hear that a group closed and how to get it back; the chip itself appears with the next render.
  /** Close a plugin's group and keep a way back: the strip offers it for a few seconds, ⌘⇧T / Ctrl+Shift+T after that. */
  const close = (paneId: string, plugin: string) => {
    const record = ops.closePluginGroup(getState(), paneId, plugin);
    if (!record) return record;
    closed.push({ record, until: Date.now() + UNDO_MS });
    window.molisAnnounce?.(
      globalThis.t.text("workbench.plugin-tab-groups.closed-plugin-tab-group", { plugin: ops.pluginTitle(plugin) }) +
        " · " +
        undoLabel(record),
    );
    if (closed.length > 10) closed.shift();
    return record;
  };
  /** Something closed elsewhere in the workspace (a tab of the right side) joins the same way back; it says how it reopens. */
  const keep = (record: ClosedTab, reopenIt: () => boolean) => {
    closed.push({ record, until: Date.now() + UNDO_MS, reopen: reopenIt });
    if (closed.length > 10) closed.shift();
  };
  /** Reopen what closed last, or one chosen from the 刚关掉的 list of ＋ (recent, newest first). */
  const reopen = (entry = closed.at(-1)) => {
    if (!entry) return false;
    const at = closed.indexOf(entry);
    if (at < 0) return false;
    closed.splice(at, 1);
    if (entry.reopen) return entry.reopen() !== false;
    ops.reopenPluginGroup(getState(), entry.record);
    apply();
    persist();
    return true;
  };
  const recent = () => closed.slice(-5).reverse();
  /** The way back after closing a group, at the end of the strip it was closed in: a pane's, or the right side's ("side"). */
  const undoChip = (paneId: string, expire: (chip: HTMLButtonElement) => void) => {
    const last = closed.at(-1);
    if (!last || last.record.paneId !== paneId) return null;
    const remaining = last.until - Date.now();
    if (remaining <= 0) return null;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tab-undo-chip";
    chip.dataset.tabUndo = "";
    chip.style.setProperty("--group-color", "var(--hue-" + hueOf(last.record.plugin) + ")");
    chip.innerHTML = '<svg aria-hidden="true"><use href="#icon-undo"></use></svg><span></span>';
    chip.querySelector("span")!.textContent = undoLabel(last.record);
    chip.setAttribute("aria-label", undoLabel(last.record));
    chip.title = undoLabel(last.record) + (/Mac|iPhone|iPad/.test(navigator.platform) ? " (⌘⇧T)" : " (Ctrl+Shift+T)");
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      reopen();
    });
    // A split or merge can move the chip to a new strip. Keep the original deadline.
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      if (chip.isConnected) expire(chip);
    }, remaining);
    return chip;
  };
  /** The plugin tab's own menu entries. */
  const menu = (paneId: string, tab: Tab, add: (label: string, icon: string, key: string, action: () => void) => void) => {
    if (tab.kind !== "plugin") return false;
    const pane = getState().panes.find((candidate) => candidate.id === paneId);
    const items = pane ? ops.pluginGroup(pane, tab.plugin).length - 1 : 0;
    if (items > 0)
      add(
        globalThis.t.text(
          tab.collapsed ? "workbench.plugin-tab-groups.expand-tab-group" : "workbench.plugin-tab-groups.collapse-tab-group",
        ),
        "chevron-down",
        "toggle-plugin-group",
        () => ops.togglePluginGroup(getState(), paneId, tab.plugin),
      );
    return true;
  };
  document.addEventListener("keydown", (event) => {
    if (
      event.key.toLowerCase() !== "t" ||
      !event.shiftKey ||
      event.altKey ||
      !(event.metaKey || event.ctrlKey) ||
      editable(event.target as HTMLElement)
    )
      return;
    if (reopen()) event.preventDefault();
  });
  /** Open a record as a tab in its plugin's group and keep the current tab in view. */
  const openBehind = (plugin: string, itemId: string, title?: string, targetPaneId?: string) => {
    const state = getState();
    const pane = (targetPaneId && state.panes.find((candidate) => candidate.id === targetPaneId)) || ops.focused(state);
    if (pane) state.focusedPaneId = pane.id;
    const before = { activeTabId: pane.activeTabId, viewPlugin: pane.viewPlugin }, had = new Set(pane.tabs.map((tab) => tab.id));
    ops.openItem(state, plugin, itemId, title);
    pane.activeTabId = before.activeTabId;
    pane.viewPlugin = before.viewPlugin;
    apply();
    persist();
    // The row flies into the tab it opened behind (spatial transfer, D-4 / T-28), or the one it already had.
    const tab = pane.tabs.find((one) => !had.has(one.id)) ?? pane.tabs.find((one) => one.plugin === plugin && one.itemId === itemId);
    if (tab) requestTransfer({ to: { kind: "tab-strip", tab_id: tab.id } });
  };
  /* ⌘/Ctrl- or middle-click on a record row (each plugin's manifest record_row, else its search_row) opens it behind;
     a list that picks several (aria-multiselectable) keeps ⌘/Ctrl-click. */
  const openInBackground = (event: MouseEvent) => {
    if ((event.type === "click" && !(event.metaKey || event.ctrlKey)) || (event.type === "auxclick" && event.button !== 1)) return;
    const target = event.target as HTMLElement | null;
    if (target?.nodeType !== 1 || target.closest("a[href], [data-tab-strip], [data-titlebar-tabs]")) return;
    // Records belong to the plugin whose surface or directory section lists them, or that marks a container of its own.
    const scope = target.closest<HTMLElement>("[data-record-owner], [data-work-surface], [data-plugin-section]");
    if (!scope) return;
    const plugin = scope.dataset.recordOwner || ops.pluginOfSurface((scope.dataset.workSurface || scope.dataset.pluginSection)!);
    const spec = rows(plugin);
    if (!spec) return;
    let row: HTMLElement | null;
    try {
      row = target.closest<HTMLElement>(spec[1]);
    } catch {
      return;
    }
    if (!row || !scope.contains(row)) return;
    const itemId = row.dataset[spec[2]];
    if (!itemId || (event.type === "click" && scope.contains(row.closest("[aria-multiselectable=true]")))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openBehind(
      plugin,
      itemId,
      row.getAttribute("data-frame-asset-title") || row.querySelector("strong")?.textContent?.trim() || itemId,
      target.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane,
    );
  };
  window.addEventListener("click", openInBackground, true);
  window.addEventListener("auxclick", openInBackground, true);
  return { shows, render, close, keep, reopen, recent, undoChip, menu, hueOf, openBehind };
};

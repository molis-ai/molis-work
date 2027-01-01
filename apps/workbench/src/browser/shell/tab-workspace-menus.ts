import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CATEGORY_LABEL_KEYS } from "@molis-ai/molis-work-design-system/browser";
import type { CarryDetail } from "../contextual/carry-source.js";
import type { Group, LayoutNode, Pane, Tab, WorkspaceState } from "./ports.js";
import { beforeTabChange } from "./tab-draft-save.js";
import {
  fillAllTabsMenu,
  fillPlusMenu,
  menuGroup,
  menuRow,
  type MenusWorkspace,
} from "./tab-workspace-picker-menus.js";

/** Keep a popover inside the viewport. Tall menus scroll instead of clipping past the top. */
export function placeLayoutMenu(
  anchor: { top: number; bottom: number; right: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
) {
  const availableHeight = Math.max(0, viewport.height - margin * 2);
  const maxHeight = menu.height > availableHeight ? availableHeight : null;
  const height = maxHeight == null ? menu.height : maxHeight;
  const width = menu.width;
  let top = anchor.bottom + 6;
  if (top + height > viewport.height - margin) {
    const above = anchor.top - 6 - height;
    top = above >= margin ? above : margin;
  }
  if (top < margin) top = margin;
  let left = anchor.right - width;
  const maxLeft = viewport.width - width - margin;
  if (left > maxLeft) left = maxLeft;
  if (left < margin) left = margin;
  return { top, left, maxHeight };
}

const keepFocusedInView = (event: FocusEvent) => (event.target as HTMLElement).scrollIntoView({ block: "nearest" });

function placePopoverMenu(menu: HTMLElement, anchor: HTMLElement, start: boolean) {
  menu.addEventListener("focusin", keepFocusedInView);
  const rect = anchor.getBoundingClientRect();
  menu.style.maxHeight = "";
  menu.showPopover();
  const placed = placeLayoutMenu(
    start ? { top: rect.top, bottom: rect.bottom, right: rect.left + menu.offsetWidth } : rect,
    { width: menu.offsetWidth, height: menu.offsetHeight },
    { width: innerWidth, height: innerHeight },
  );
  if (placed.maxHeight != null) menu.style.maxHeight = placed.maxHeight + "px";
  menu.style.top = placed.top + "px";
  menu.style.left = placed.left + "px";
}

function fillTabMenu(
  workspace: MenusWorkspace,
  pane: Pane,
  tab: Tab,
  add: (label: string, icon: string, key: string, action: () => unknown, disabled?: boolean) => void,
) {
  workspace.tabMenu.replaceChildren();
  workspace.tabMenu.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.tab-actions"));
  const heading = document.createElement("strong");
  heading.textContent = heading.title = workspace.strip.tabLabel(tab);
  workspace.tabMenu.append(heading);
  workspace.pluginGroups.menu(pane.id, tab, add);
  const publish =
    tab.kind === "item"
      ? workspace.host.publishing?.()?.offer(tab.plugin, tab.itemId!, workspace.strip.tabLabel(tab))
      : null;
  if (publish)
    add(
      globalThis.t.text(publish.put ? "workbench.publishing.take" : "workbench.publishing.put"),
      publish.put ? "check" : "plus",
      "to-publish",
      () => {
        publish.toggle();
        return false;
      },
    );
  if (tab.itemId)
    add(globalThis.t.text("workbench.carry.where"), "arrow", "put", () => {
      const item = { plugin: tab.plugin, id: tab.itemId!, title: workspace.strip.tabLabel(tab) };
      document.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { detail: { phase: "put", item } }));
      return false;
    });
  const installed = tab.kind === "system" ? undefined : document.querySelector<HTMLElement>(`[data-work-surface="${CSS.escape(tab.plugin)}"]`)?.dataset.installedPlugin;
  if (installed)
    add(globalThis.t.text("workbench.tab-workspace-menus.what-it-uses"), "key", "uses", () => {
      location.assign(workspace.host.route(`/settings/plugins?plugin=${encodeURIComponent(installed)}`));
      return false;
    });
  add(
    globalThis.t.text(tab.pinned ? "workbench.tab-workspace-menus.unpin-tab" : "workbench.tab-workspace-menus.pin-tab"),
    "lock",
    "pin",
    () => workspace.ops.togglePinned(workspace.state, pane.id, tab.id),
  );
  if (!tab.pinned) {
    add(globalThis.t.text("workbench.tab-workspace-menus.add-new-group"), "frame", "new-group", () =>
      workspace.ops.addTabToNewGroup(workspace.state, pane.id, tab.id),
    );
    (pane.groups || [])
      .filter((group) => group.id !== tab.groupId)
      .forEach((group) => {
        add(
          globalThis.t.text("workbench.tab-workspace-menus.add-group") + (group.title ? " · " + group.title : ""),
          "frame",
          "join-" + group.id,
          () => workspace.ops.addTabToGroup(workspace.state, pane.id, tab.id, group.id),
        );
      });
    if (tab.groupId)
      add(globalThis.t.text("workbench.tab-workspace-menus.remove-group"), "x", "ungroup-tab", () =>
        workspace.ops.removeTabFromGroup(workspace.state, pane.id, tab.id),
      );
  }
  add(
    globalThis.t.text("workbench.tab-workspace-menus.move-right"),
    "arrow",
    "to-side",
    () => (workspace.plugins.moveToSide(pane.id, tab.id), false),
    !workspace.ops.movable(workspace.state, pane.id, tab.id),
  );
  add(
    globalThis.t.text("workbench.tab-workspace-menus.open-side-side"),
    "columns",
    "beside",
    () => workspace.ops.splitPane(workspace.state, pane.id, "right", "copy", pane.id, tab.id),
    workspace.panes.narrow() || tab.kind === "system",
  );
  add(
    globalThis.t.text(
      tab.kind === "plugin"
        ? "workbench.tab-workspace-menus.close-tab-group"
        : "workbench.tab-workspace-menus.close-tab",
    ),
    "x",
    "close",
    () => workspace.places.closeByPerson(pane.id, tab.id),
  );
}

function fillGroupMenu(
  workspace: MenusWorkspace,
  paneId: string,
  group: Group,
  add: (label: string, icon: string, key: string, action: () => unknown, disabled?: boolean) => void,
) {
  workspace.tabMenu.replaceChildren();
  workspace.tabMenu.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.group-actions"));
  const heading = document.createElement("strong");
  heading.textContent = group.title || globalThis.t.text("workbench.tab-workspace-menus.group");
  workspace.tabMenu.append(heading);
  const name = document.createElement("input");
  name.type = "text";
  name.value = group.title || "";
  name.placeholder = globalThis.t.text("workbench.tab-workspace-menus.group-name");
  const commitTitle = () => workspace.ops.setGroupTitle(workspace.state, paneId, group.id, name.value.trim());
  name.addEventListener("change", () => {
    commitTitle();
    workspace.panes.persist();
  });
  name.addEventListener("keydown", (event) => {
    if (composing(event) || event.key !== "Enter") return;
    event.preventDefault();
    commitTitle();
    workspace.tabMenu.hidePopover();
    workspace.panes.apply();
    workspace.panes.persist();
  });
  workspace.tabMenu.append(name);
  const colors = document.createElement("div");
  colors.className = "workspace-tab-menu-colors mw-color-grid";
  workspace.ops.GROUP_COLORS.forEach((color) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.setAttribute("role", "menuitem");
    swatch.dataset.tabMenuAction = "color-" + color;
    swatch.className = "mw-color-dot";
    swatch.title = workspace.readText(CATEGORY_LABEL_KEYS[color]);
    swatch.setAttribute("aria-label", swatch.title);
    swatch.style.setProperty("--category", workspace.GROUP_COLOR[color]);
    if (group.color === color) swatch.setAttribute("aria-current", "true");
    swatch.addEventListener("click", () => {
      workspace.tabMenu.hidePopover();
      workspace.ops.setGroupColor(workspace.state, paneId, group.id, color);
      workspace.panes.apply();
      workspace.panes.persist();
    });
    colors.append(swatch);
  });
  workspace.tabMenu.append(colors);
  add(globalThis.t.text("workbench.tab-workspace-menus.ungroup"), "x", "ungroup", () =>
    workspace.ops.ungroup(workspace.state, paneId, group.id),
  );
  add(globalThis.t.text("workbench.tab-workspace-menus.close-group"), "x", "close-group", () => {
    const close = (state: WorkspaceState) => workspace.ops.closeGroup(state, paneId, group.id);
    workspace.places.closing(
      close,
      async () => {
        const ready = beforeTabChange(workspace, close);
        if (ready && !(await ready)) return;
        close(workspace.state);
        workspace.panes.apply();
        workspace.panes.persist();
        if (!document.activeElement || document.activeElement === document.body) workspace.strip.focusActiveTab();
      },
    );
    return false;
  });
  return name;
}

function equalWidths(node?: LayoutNode | null) {
  if (node?.children) {
    node.ratio = 0.5;
    node.children.forEach(equalWidths);
  }
}

function fillLayoutMenu(
  workspace: MenusWorkspace,
  layoutMenu: HTMLElement,
  closeLayoutMenu: (refocus?: boolean) => void,
  toggleSolo: () => void,
  keyName: (mac: string, other: string) => string,
) {
  const { ops, state } = workspace,
    pane = ops.focused(state),
    split = state.panes.length > 1,
    solo = Boolean(state.solo),
    narrow = workspace.panes.narrow();
  const act = (run: (layout: WorkspaceState) => void, canRemove = false) => async () => {
    closeLayoutMenu(false);
    const ready = canRemove && beforeTabChange(workspace, run);
    if (ready && !(await ready)) return;
    run(state);
    workspace.panes.apply();
    workspace.panes.persist();
    workspace.strip.focusActiveTab();
  };
  layoutMenu.setAttribute("aria-label", globalThis.t.text("workbench.immersive-shell.layout"));
  const soloRow = menuRow(
    globalThis.t.text(
      solo ? "workbench.tab-workspace-menus.one-pane-show-all" : "workbench.tab-workspace-menus.show-only-pane",
    ),
    "maximize",
    act(toggleSolo),
    { keys: keyName("⌘⇧↵", "Ctrl+Shift+Enter"), data: { layoutAction: "solo" } },
  );
  const next = [...state.panes]
    .sort((a, b) => ops.paneNumber(state, a.id) - ops.paneNumber(state, b.id))
    .find((other) => other !== pane);
  const tab = next && ops.movable(state, pane.id);
  layoutMenu.replaceChildren(
    menuGroup(
      "",
      split
        ? [
            menuRow(
              globalThis.t.text("workbench.tab-workspace-menus.merge-into-one-pane"),
              "frame",
              act(layout => ops.mergePanes(layout), true),
              { data: { layoutAction: "merge" } },
            ),
            menuRow(
              globalThis.t.text(
                ops.splitDirection(state) === "row"
                  ? "workbench.tab-workspace-menus.stack-them"
                  : "workbench.tab-workspace-menus.side-by-side",
              ),
              "switch",
              act(() => ops.turnSplit(state)),
              { disabled: narrow, data: { layoutAction: "turn" } },
            ),
            menuRow(
              globalThis.t.text("workbench.tab-workspace-menus.equal-widths"),
              "columns",
              act(() => equalWidths(state.layout.tree!)),
              { disabled: narrow, data: { layoutAction: "equal" } },
            ),
            menuRow(
              globalThis.t.text("workbench.tab-workspace-menus.move-to-other-pane"),
              "arrow",
              act(layout => ops.moveTab(layout, pane.id, tab!.id, next!.id), true),
              { disabled: !tab, data: { layoutAction: "move" } },
            ),
            soloRow,
          ]
        : [
            menuRow(
              globalThis.t.text("workbench.tab-workspace-menus.split-right"),
              "columns",
              act(() => ops.splitBeside(state, "right")),
              { disabled: narrow, data: { layoutSplit: "right" } },
            ),
            menuRow(
              globalThis.t.text("workbench.tab-workspace-menus.split-down"),
              "frame",
              act(() => ops.splitBeside(state, "bottom")),
              { disabled: narrow, data: { layoutSplit: "bottom" } },
            ),
            (solo || state.side.open) && soloRow,
          ],
    ),
  );
  const hint = document.createElement("p");
  hint.className = "tab-menu-hint";
  hint.textContent = globalThis.t.text("workbench.tab-workspace-menus.or-drag-a-tab");
  if (!narrow) layoutMenu.append(hint);
}

function bindMenuPopoverDismissAndKeys(
  plusMenu: HTMLElement,
  allTabsMenu: HTMLElement,
  layoutMenu: HTMLElement,
  anchors: {
    plus: () => HTMLElement | null;
    allTabs: () => HTMLElement | undefined;
    layout: () => HTMLElement | null;
    closePlus: (refocus?: boolean) => void;
    closeAllTabs: (refocus?: boolean) => void;
    closeLayoutMenu: (refocus?: boolean) => void;
  },
) {
  allTabsMenu.addEventListener("toggle", (event) =>
    anchors.allTabs()?.setAttribute("aria-expanded", String((event as ToggleEvent).newState === "open")),
  );
  layoutMenu.addEventListener("toggle", (event) =>
    anchors.layout()?.setAttribute("aria-expanded", String((event as ToggleEvent).newState === "open")),
  );
  for (const type of ["pointerdown", "focusin"] as const) {
    document.addEventListener(type, (event) => {
      const target = event.target as HTMLElement;
      if (!plusMenu.contains(target) && !anchors.plus()?.contains(target)) anchors.closePlus(false);
      if (allTabsMenu.matches(":popover-open") && !allTabsMenu.contains(target) && !anchors.allTabs()?.contains(target))
        anchors.closeAllTabs(false);
      if (layoutMenu.matches(":popover-open") && !layoutMenu.contains(target) && !anchors.layout()?.contains(target))
        anchors.closeLayoutMenu(false);
    });
  }
  plusMenu.addEventListener("keydown", (event) => {
    if (composing(event)) return;
    if (event.key === "Escape") return event.preventDefault(), event.stopPropagation(), anchors.closePlus(true);
    const field = (event.target as HTMLElement).matches("input"),
      items = [...plusMenu.querySelectorAll<HTMLElement>("[role^=menuitem]")].filter(
        (item) => !item.closest<HTMLElement>("[hidden]"),
      );
    if (field && event.key === "ArrowDown") return event.preventDefault(), items[0]?.focus();
    if (event.key !== "Enter" || (!field && !event.altKey)) return;
    const item = field ? items[0] : (event.target as HTMLElement).closest<HTMLElement>("[role^=menuitem]");
    if (!item) return;
    event.preventDefault();
    if (event.altKey && item.dataset.plusOpen) (item.nextElementSibling as HTMLElement).click();
    else item.click();
  });
  allTabsMenu.addEventListener("keydown", (event) => {
    if (composing(event)) return;
    if (event.key === "Escape") return event.preventDefault(), event.stopPropagation(), anchors.closeAllTabs(true);
    const items = [...allTabsMenu.querySelectorAll<HTMLElement>("[role=menuitem]")].filter(
      (item) => !item.closest<HTMLElement>("[hidden]"),
    );
    if (!(event.target as HTMLElement).matches("input")) return;
    if (event.key === "ArrowDown") return event.preventDefault(), items[0]?.focus();
    if (event.key === "Enter" && items[0]) return event.preventDefault(), items[0].click();
  });
  layoutMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return event.preventDefault(), event.stopPropagation(), anchors.closeLayoutMenu(true);
  });
}

/**
 * The menus a tab and a tab group open (right click, ⇧F10), ＋ and the titlebar's one layout button (specs/product-flow-governance
 * §4.6.2 S2; docs/design/workbench-navigation).
 */
export function createMenus(workspace: MenusWorkspace) {
  const keyName = (mac: string, other: string) => (workspace.MAC ? mac : other);
  const makePopover = (attr: string, role?: string) => {
    const el = document.createElement("div");
    el.className = "workspace-layout-menu mw-menu tab-menu";
    el.setAttribute("popover", "manual");
    if (role) el.setAttribute("role", role);
    el.dataset[attr] = "";
    document.body.append(el);
    return el;
  };
  const plusMenu = makePopover("workspaceOpenMenu");
  const allTabsMenu = makePopover("workspaceAllTabs");
  const layoutMenu = makePopover("workspaceLayout", "menu");
  const onlyMenu = (menu: HTMLElement) =>
    [workspace.tabMenu, plusMenu, allTabsMenu, layoutMenu].forEach((other) => {
      if (other !== menu && other.matches(":popover-open")) other.hidePopover();
    });
  let plusAnchor: HTMLElement | null = null,
    layoutAnchor: HTMLElement | null = null;
  const allTabsAnchor = () => {
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-tab-all="' + CSS.escape(allTabsMenu.dataset.forPane || "") + '"]',
      ),
    ];
    return buttons.find((button) => button.getClientRects().length) || buttons[0];
  };
  const closePopover = (menu: HTMLElement, anchor: () => HTMLElement | null | undefined, refocus?: boolean) => {
    if (!menu.matches(":popover-open")) return;
    menu.hidePopover();
    anchor()?.setAttribute("aria-expanded", "false");
    if (refocus) anchor()?.focus({ preventScroll: true });
  };
  const closePlus = (refocus?: boolean) => closePopover(plusMenu, () => plusAnchor, refocus);
  const closeAllTabs = (refocus?: boolean) => closePopover(allTabsMenu, allTabsAnchor, refocus);
  const closeLayoutMenu = (refocus?: boolean) => closePopover(layoutMenu, () => layoutAnchor, refocus);
  bindMenuPopoverDismissAndKeys(plusMenu, allTabsMenu, layoutMenu, {
    plus: () => plusAnchor,
    allTabs: allTabsAnchor,
    layout: () => layoutAnchor,
    closePlus,
    closeAllTabs,
    closeLayoutMenu,
  });
  const menuItem =
    (paneId: string, refocus?: boolean) =>
    (label: string, icon: string, key: string, action: () => unknown, disabled?: boolean) =>
      workspace.tabMenu.append(
        menuRow(
          label,
          icon,
          async () => {
            workspace.tabMenu.hidePopover();
            workspace.state.focusedPaneId = paneId;
            const result = action();
            const stay = result instanceof Promise ? await result : result;
            workspace.panes.apply();
            workspace.panes.persist();
            if (refocus && stay !== false) workspace.strip.focusActiveTab();
          },
          { key, disabled },
        ),
      );
  const toggleSolo = () => {
    workspace.ops.toggleSolo(workspace.state);
    workspace.sidePane?.restore();
  };
  return {
    toggleSolo,
    openTabMenu(paneId: string, anchor: HTMLElement, tabId?: string) {
      const pane = workspace.panes.paneById(paneId),
        tab = pane?.tabs.find((candidate) => candidate.id === tabId);
      if (!pane || !tab) return;
      workspace.tabMenuAnchor = anchor;
      fillTabMenu(workspace, pane, tab, menuItem(paneId, true));
      onlyMenu(workspace.tabMenu);
      placePopoverMenu(workspace.tabMenu, anchor, true);
      workspace.tabMenu.querySelector("button")?.focus();
    },
    openGroupMenu(paneId: string, groupId: string, anchor: HTMLElement) {
      const pane = workspace.panes.paneById(paneId),
        group = pane?.groups.find((candidate) => candidate.id === groupId);
      if (!group) return;
      workspace.tabMenuAnchor = anchor;
      const name = fillGroupMenu(workspace, paneId, group, menuItem(paneId, false));
      onlyMenu(workspace.tabMenu);
      placePopoverMenu(workspace.tabMenu, anchor, true);
      name.focus();
    },
    openPlusMenu(paneId: string, anchor: HTMLElement) {
      if (plusMenu.matches(":popover-open")) return closePlus(true);
      plusAnchor = anchor;
      anchor.setAttribute("aria-expanded", "true");
      const input = fillPlusMenu(workspace, paneId, plusMenu, closePlus, keyName);
      onlyMenu(plusMenu);
      placePopoverMenu(plusMenu, anchor, true);
      input.focus();
    },
    openAllTabs(paneId: string, anchor: HTMLElement) {
      const pane = workspace.panes.paneById(paneId);
      if (!pane || allTabsMenu.matches(":popover-open")) return closeAllTabs(true);
      allTabsMenu.dataset.forPane = paneId;
      const input = fillAllTabsMenu(workspace, pane, anchor, allTabsMenu, allTabsAnchor, closeAllTabs);
      onlyMenu(allTabsMenu);
      placePopoverMenu(allTabsMenu, anchor, false);
      anchor.setAttribute("aria-expanded", "true");
      input.focus();
    },
    openLayoutMenu(anchor: HTMLElement) {
      if (layoutMenu.matches(":popover-open") && layoutAnchor === anchor) return closeLayoutMenu(true);
      layoutAnchor = anchor;
      fillLayoutMenu(workspace, layoutMenu, closeLayoutMenu, toggleSolo, keyName);
      onlyMenu(layoutMenu);
      placePopoverMenu(layoutMenu, anchor, false);
      anchor.setAttribute("aria-expanded", "true");
      layoutMenu.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")?.focus();
    },
  };
}

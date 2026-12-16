import type { LayoutNode, MenuEntry, Tab } from "./tabs.js";
import type { Workspace } from "./tab-workspace.js";

/** Keep a popover inside the viewport. Tall menus scroll instead of clipping past the top.
 * */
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

/**
 * The menus a tab and a tab group open (right click, ⇧F10), ＋ and the titlebar's one layout button (specs/product-flow-governance
 * §4.6.2 S2; docs/design/workbench-navigation). Their rows are the component board's menu rows (mw-menu__item, mw-menu__group),
 * and arrows move through them by the shared roving focus.
 */

export function createMenus(
  workspace: Pick<
    Workspace,
    | "MAC"
    | "tabMenu"
    | "state"
    | "panes"
    | "strip"
    | "tabMenuAnchor"
    | "pluginGroups"
    | "ops"
    | "plugins"
    | "places"
    | "readText"
    | "GROUP_COLOR"
    | "placeOf"
    | "column"
    | "iconOf"
    | "failedPlugin"
    | "directory"
    | "goneRecord"
    | "sidePane"
  >,
) {
  const svg = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  // One row: glyph, label, keys at the end; `checked` makes it a checkbox row, `data` names it for the page and its tests.
  const menuRow = (
    label: string,
    icon: string,
    run: () => void,
    {
      key,
      keys,
      checked,
      disabled,
      data,
    }: { key?: string; keys?: string; checked?: boolean; disabled?: boolean; data?: Record<string, string> } = {},
  ) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mw-menu__item";
    button.disabled = Boolean(disabled);
    button.setAttribute("role", checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (checked !== undefined) button.setAttribute("aria-checked", String(checked));
    if (key) button.dataset.tabMenuAction = key;
    Object.assign(button.dataset, data);
    button.innerHTML =
      (checked === undefined
        ? icon
          ? svg(icon)
          : ""
        : '<span class="mw-menu__check" aria-hidden="true">' + (checked ? svg("check") : "") + "</span>") +
      '<span data-slot="menu-item-label"></span>' +
      (keys ? '<span class="mw-menu__shortcut"></span>' : "");
    button.querySelector<HTMLElement>("[data-slot]")!.textContent = label;
    if (keys) button.lastChild!.textContent = keys;
    button.addEventListener("click", run);
    return button;
  };
  const menuGroup = (label: string, rows: (HTMLElement | null | undefined | false)[]) => {
    const group = document.createElement("div");
    group.className = "mw-menu__group";
    group.setAttribute("role", "group");
    if (label) {
      const head = document.createElement("div");
      head.className = "mw-menu__label";
      head.setAttribute("aria-hidden", "true");
      head.textContent = label;
      group.setAttribute("aria-label", label);
      group.append(head);
    }
    group.append(...rows.filter((row): row is HTMLElement => !!row));
    return group;
  };
  // A menu opens by what opened it and stays inside the window; `start` lines it up with the anchor's left edge, else its right.
  // A capped menu scrolls, and the shared roving focus moves without scrolling: keep the focused item in view. Added on each
  // placing, which adds the one function once (the tab menu is made after this part).
  const keepInView = (event: FocusEvent) => (event.target as HTMLElement).scrollIntoView({ block: "nearest" });
  const placeMenu = (menu: HTMLElement, anchor: HTMLElement, start: boolean) => {
    menu.addEventListener("focusin", keepInView);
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
  };
  const keyName = (mac: string, other: string) => (workspace.MAC ? mac : other);
  // One tab's menu (or a group's) at a time, and none of them under another.
  const onlyMenu = (menu: HTMLElement) =>
    [workspace.tabMenu, plusMenu, allTabsMenu, layoutMenu].forEach((other) => {
      if (other !== menu && other.matches(":popover-open")) other.hidePopover();
    });
  // One item of the tab menu, for a tab's menu and a group's alike; a tab's puts focus back on the active tab unless the item
  // took it somewhere else (it answers false).
  const menuItem =
    (paneId: string, refocus?: boolean) => (label: string, icon: string, key: string, action: () => unknown, disabled?: boolean) =>
      workspace.tabMenu.append(
        menuRow(
          label,
          icon,
          () => {
            workspace.tabMenu.hidePopover();
            workspace.state.focusedPaneId = paneId;
            const stay = action();
            workspace.panes.apply();
            workspace.panes.persist();
            if (refocus && stay !== false) workspace.strip.focusActiveTab();
          },
          { key, disabled },
        ),
      );
  const openTabMenu = (paneId: string, anchor: HTMLElement, tabId?: string) => {
    const pane = workspace.panes.paneById(paneId),
      tab = pane?.tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    workspace.tabMenuAnchor = anchor;
    workspace.tabMenu.replaceChildren();
    workspace.tabMenu.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.tab-actions"));
    const add = menuItem(paneId, true);
    const heading = document.createElement("strong");
    heading.textContent = workspace.strip.tabLabel(tab);
    heading.title = workspace.strip.tabLabel(tab);
    workspace.tabMenu.append(heading);
    workspace.pluginGroups.menu(paneId, tab, add);
    add(
      globalThis.t.text(tab.pinned ? "workbench.tab-workspace-menus.unpin-tab" : "workbench.tab-workspace-menus.pin-tab"),
      "lock",
      "pin",
      () => workspace.ops.togglePinned(workspace.state, paneId, tab.id),
    );
    if (!tab.pinned) {
      add(globalThis.t.text("workbench.tab-workspace-menus.add-new-group"), "frame", "new-group", () =>
        workspace.ops.addTabToNewGroup(workspace.state, paneId, tab.id),
      );
      (pane!.groups || [])
        .filter((group) => group.id !== tab.groupId)
        .forEach((group) => {
          add(
            globalThis.t.text("workbench.tab-workspace-menus.add-group") + (group.title ? " · " + group.title : ""),
            "frame",
            "join-" + group.id,
            () => workspace.ops.addTabToGroup(workspace.state, paneId, tab.id, group.id),
          );
        });
      if (tab.groupId)
        add(globalThis.t.text("workbench.tab-workspace-menus.remove-group"), "x", "ungroup-tab", () =>
          workspace.ops.removeTabFromGroup(workspace.state, paneId, tab.id),
        );
    }
    // The tab's own moves (§4.6.2 S2): to the right side, or its view again in a pane beside this one.
    add(
      globalThis.t.text("workbench.tab-workspace-menus.move-right"),
      "arrow",
      "to-side",
      () => {
        workspace.plugins.moveToSide(paneId, tab.id);
        return false;
      },
      !workspace.ops.movable(workspace.state, paneId, tab.id),
    );
    add(
      globalThis.t.text("workbench.tab-workspace-menus.open-side-side"),
      "columns",
      "beside",
      () => workspace.ops.splitPane(workspace.state, paneId, "right", "copy", paneId, tab.id),
      workspace.panes.narrow() || tab.kind === "system",
    );
    add(
      globalThis.t.text(
        tab.kind === "plugin" ? "workbench.tab-workspace-menus.close-tab-group" : "workbench.tab-workspace-menus.close-tab",
      ),
      "x",
      "close",
      () => workspace.places.closeTabBack(paneId, tab.id),
    );
    onlyMenu(workspace.tabMenu);
    placeMenu(workspace.tabMenu, anchor, true);
    workspace.tabMenu.querySelector("button")?.focus();
  };
  // The right side's tabs open this same menu (07-S2); the side gives the rows (side-panel.ts), each named data-side-menu.
  const openSideTabMenu = (anchor: HTMLElement, entries: MenuEntry[]) => {
    workspace.tabMenuAnchor = anchor;
    workspace.tabMenu.replaceChildren();
    workspace.tabMenu.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.tab-actions"));
    const heading = document.createElement("strong");
    heading.textContent = heading.title = anchor.querySelector<HTMLElement>(".tab-item-name")?.textContent || "";
    workspace.tabMenu.append(heading);
    entries.forEach(({ key, icon, label, run }) =>
      workspace.tabMenu.append(
        menuRow(
          label,
          icon,
          () => {
            workspace.tabMenu.hidePopover();
            run();
          },
          { data: { sideMenu: key } },
        ),
      ),
    );
    onlyMenu(workspace.tabMenu);
    placeMenu(workspace.tabMenu, anchor, false);
    workspace.tabMenu.querySelector("button")?.focus();
  };
  const openGroupMenu = (paneId: string, groupId: string, anchor: HTMLElement) => {
    const pane = workspace.panes.paneById(paneId);
    if (!pane) return;
    const group = pane.groups.find((candidate) => candidate.id === groupId);
    if (!group) return;
    workspace.tabMenuAnchor = anchor;
    workspace.tabMenu.replaceChildren();
    workspace.tabMenu.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.group-actions"));
    const heading = document.createElement("strong");
    heading.textContent = group.title || globalThis.t.text("workbench.tab-workspace-menus.group");
    workspace.tabMenu.append(heading);
    const name = document.createElement("input");
    name.type = "text";
    name.value = group.title || "";
    name.placeholder = globalThis.t.text("workbench.tab-workspace-menus.group-name");
    const commitTitle = () => {
      workspace.ops.setGroupTitle(workspace.state, paneId, groupId, name.value.trim());
    };
    name.addEventListener("change", () => {
      commitTitle();
      workspace.panes.persist();
    });
    name.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        commitTitle();
        workspace.tabMenu.hidePopover();
        workspace.panes.apply();
        workspace.panes.persist();
      }
    });
    workspace.tabMenu.append(name);
    const colors = document.createElement("div");
    colors.className = "workspace-tab-menu-colors";
    const colorNames: Record<string, string> = {
      grey: "workbench.tab-workspace-menus.gray",
      blue: "workbench.tab-workspace-menus.blue",
      red: "workbench.tab-workspace-menus.red",
      yellow: "workbench.tab-workspace-menus.yellow",
      green: "workbench.tab-workspace-menus.green",
      pink: "workbench.tab-workspace-menus.pink",
      purple: "workbench.tab-workspace-menus.purple",
      cyan: "workbench.tab-workspace-menus.cyan",
    };
    workspace.ops.GROUP_COLORS.forEach((color) => {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.setAttribute("role", "menuitem");
      swatch.dataset.tabMenuAction = "color-" + color;
      swatch.title = workspace.readText(colorNames[color]);
      swatch.style.setProperty("--group-color", workspace.GROUP_COLOR[color]);
      if (group.color === color) swatch.setAttribute("aria-current", "true");
      swatch.addEventListener("click", () => {
        workspace.tabMenu.hidePopover();
        workspace.ops.setGroupColor(workspace.state, paneId, groupId, color);
        workspace.panes.apply();
        workspace.panes.persist();
      });
      colors.append(swatch);
    });
    workspace.tabMenu.append(colors);
    const add = menuItem(paneId, false);
    add(globalThis.t.text("workbench.tab-workspace-menus.ungroup"), "x", "ungroup", () =>
      workspace.ops.ungroup(workspace.state, paneId, groupId),
    );
    add(globalThis.t.text("workbench.tab-workspace-menus.close-group"), "x", "close-group", () =>
      workspace.ops.closeGroup(workspace.state, paneId, groupId),
    );
    onlyMenu(workspace.tabMenu);
    placeMenu(workspace.tabMenu, anchor, true);
    name.focus();
  };
  /* ＋ only opens (§4.6.2 S2, 口径 8; PFG-23): the plugins of the Host's directory, never read from the page's buttons, the
     person's own after them, then what was just closed. One already open says where it is, and choosing it goes there (recall).
     ↵ opens in this pane, ⌥↵ or the row's end button beside it; typing narrows the list; Esc puts focus back on ＋. */
  const plusMenu = document.createElement("div");
  plusMenu.className = "workspace-layout-menu mw-menu tab-menu";
  plusMenu.setAttribute("popover", "manual");
  plusMenu.dataset.workspaceOpenMenu = "";
  document.body.append(plusMenu);
  let plusAnchor: HTMLElement | null = null;
  const closePlus = (refocus?: boolean) => {
    if (!plusMenu.matches(":popover-open")) return;
    plusMenu.hidePopover();
    plusAnchor?.setAttribute("aria-expanded", "false");
    if (refocus) plusAnchor?.focus({ preventScroll: true });
  };
  ["pointerdown", "focusin"].forEach((type) =>
    document.addEventListener(type, (event) => {
      if (!plusMenu.contains(event.target as HTMLElement) && !plusAnchor?.contains(event.target as HTMLElement)) closePlus(false);
    }),
  );
  // Where a plugin is open, as seen from a column: the ＋ list and the start page say the same (PFG-24).
  const placeText = (plugin: string, paneId: string) => {
    const side = workspace.placeOf(plugin)?.side;
    const at = side
      ? workspace.state.side.tabs.some((tab) => tab.itemId === side) && { side: true as const }
      : workspace.ops.locate(workspace.state, plugin);
    return !at
      ? ""
      : at.side
        ? globalThis.t.text("workbench.tab-workspace-menus.right")
        : at.paneId === paneId
          ? globalThis.t.text("workbench.tab-workspace-menus.pane")
          : globalThis.t.text("workbench.tab-workspace-menus.pane-n", { n: workspace.ops.paneNumber(workspace.state, at.paneId) });
  };
  /* The start page (the top strip's ＋) says what this list says, while the top strip's own ＋ is put away (specs/work-line §6.5):
     where an open plugin is, seen from the focused column, and what was just closed. */
  const startPage = {
    placeOf: (plugin: string) => placeText(plugin, workspace.state.focusedPaneId),
    recent: () =>
      workspace.pluginGroups
        .recent()
        .map((entry) => ({
          plugin: entry.record.plugin,
          title: entry.record.tab ? entry.record.title : workspace.ops.pluginTitle(entry.record.plugin),
        })),
    reopen: (index: number) => {
      const entry = workspace.pluginGroups.recent()[index];
      if (entry) {
        workspace.column = "main";
        workspace.pluginGroups.reopen(entry);
      }
    },
  };
  const openPlusMenu = (paneId: string, anchor: HTMLElement) => {
    if (plusMenu.matches(":popover-open")) {
      closePlus(true);
      return;
    }
    plusAnchor = anchor;
    anchor.setAttribute("aria-expanded", "true");
    const go = (run: () => void) => () => {
      closePlus(false);
      workspace.state.focusedPaneId = paneId;
      workspace.column = "main";
      run();
    };
    const where = (plugin: string) => placeText(plugin, paneId);
    const row = ({ id }: { id: string }) => {
      const name = workspace.ops.pluginTitle(id),
        place = where(id),
        wrap = document.createElement("div"),
        beside = document.createElement("button");
      const item = menuRow(
        name,
        workspace.iconOf(id),
        go(() => workspace.plugins.openPlugin(id)),
        { key: "open-" + id, data: { plusOpen: id } },
      );
      item.style.setProperty("--group-color", "var(--hue-" + workspace.pluginGroups.hueOf(id) + ")");
      item.setAttribute("aria-keyshortcuts", "Alt+Enter");
      // A plugin that did not start keeps its row, with the amber point it carries wherever it is named (07-1 S4b).
      if (workspace.failedPlugin(id)) {
        const dot = document.createElement("span");
        dot.className = "nav-warn-dot";
        dot.setAttribute("role", "img");
        dot.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.didn-t-start"));
        item.querySelector<HTMLElement>("[data-slot]")!.after(dot);
      }
      if (place) {
        const mark = document.createElement("span");
        mark.className = "tab-menu-where";
        mark.textContent = place;
        item.append(mark);
      }
      // The pointer's way to "beside"; the keyboard's is ⌥↵ on the row, so this button is out of the tab order and the tree.
      beside.type = "button";
      beside.className = "mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm tab-menu-beside";
      beside.tabIndex = -1;
      beside.setAttribute("aria-hidden", "true");
      beside.title =
        globalThis.t.text("workbench.tab-workspace-menus.open-beside") + " · " + name + " (" + keyName("⌥↵", "Alt+Enter") + ")";
      beside.innerHTML = svg("columns");
      beside.addEventListener(
        "click",
        go(() => workspace.plugins.openBeside(id)),
      );
      wrap.className = "tab-menu-row";
      wrap.append(item, beside);
      return wrap;
    };
    const offered = workspace.directory.filter((entry) => Number.isInteger(entry.order)).sort((a, b) => a.order! - b.order!);
    const recent = workspace.pluginGroups.recent().map((entry, index) =>
      menuRow(
        (entry.record.tab ? entry.record.title : workspace.ops.pluginTitle(entry.record.plugin))!,
        workspace.iconOf(entry.record.plugin),
        go(() => workspace.pluginGroups.reopen(entry)),
        { key: "reopen", keys: index ? "" : keyName("⌘⇧T", "Ctrl+Shift+T") },
      ),
    );
    const find = document.createElement("label"),
      list = document.createElement("div"),
      foot = document.createElement("p");
    find.className = "mw-input-group tab-menu-find";
    find.innerHTML = svg("search") + '<input class="mw-input" type="search" autocomplete="off">';
    const input = find.lastChild as HTMLInputElement;
    input.placeholder = globalThis.t.text("workbench.tab-workspace-menus.find-plugin-tab-just-closed");
    input.setAttribute("aria-label", input.placeholder);
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", globalThis.t.text("common.control.open"));
    list.append(menuGroup("", offered.map(row)), menuGroup(globalThis.t.text("workbench.tab-workspace-menus.recently-closed"), recent));
    foot.className = "tab-menu-foot";
    foot.setAttribute("aria-hidden", "true");
    foot.textContent = globalThis.t.text("workbench.tab-workspace-menus.opens-here-opens-beside").replace("⌥", keyName("⌥", "Alt+"));
    const filter = () => {
      const words = input.value.trim().toLowerCase();
      list.querySelectorAll<HTMLElement>("[role^=menuitem]").forEach((item) => {
        (item.closest<HTMLElement>(".tab-menu-row") || item).hidden =
          Boolean(words) && !item.querySelector<HTMLElement>("[data-slot]")!.textContent.toLowerCase().includes(words);
      });
      list.querySelectorAll<HTMLElement>(".mw-menu__group").forEach((group) => {
        group.hidden = ![...group.querySelectorAll<HTMLElement>("[role^=menuitem]")].some((item) => !item.closest<HTMLElement>("[hidden]"));
      });
    };
    input.addEventListener("input", filter);
    plusMenu.replaceChildren(find, list, foot);
    filter();
    onlyMenu(plusMenu);
    placeMenu(plusMenu, anchor, true);
    input.focus();
  };
  plusMenu.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePlus(true);
      return;
    }
    const field = (event.target as HTMLElement).matches("input"),
      items = [...plusMenu.querySelectorAll<HTMLElement>("[role^=menuitem]")].filter((item) => !item.closest<HTMLElement>("[hidden]"));
    if (field && event.key === "ArrowDown") {
      event.preventDefault();
      items[0]?.focus();
      return;
    }
    if (event.key !== "Enter" || (!field && !event.altKey)) return;
    const item = field ? items[0] : (event.target as HTMLElement).closest<HTMLElement>("[role^=menuitem]");
    if (!item) return;
    event.preventDefault();
    if (event.altKey && item.dataset.plusOpen) (item.nextElementSibling as HTMLElement).click();
    else item.click();
  });
  /* 全部标签 (07-1 S3, scheme A; PFG-26): every tab of the pane in sections by group, each with how many it holds, the current one
     marked; choosing one goes to it as its own tab would. It reaches the tabs scrolled out of the strip, and on a phone every tab
     but the current one (pinned ones too). A popover of its own like ＋: typing narrows it, Esc gives the focus back. */
  const allTabsMenu = document.createElement("div");
  allTabsMenu.className = "workspace-layout-menu mw-menu tab-menu";
  allTabsMenu.setAttribute("popover", "manual");
  allTabsMenu.dataset.workspaceAllTabs = "";
  document.body.append(allTabsMenu);
  // The strip may draw itself again while the list is open; its button is found again by the pane it lists.
  const allTabsAnchor = () => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-tab-all="' + CSS.escape(allTabsMenu.dataset.forPane || "") + '"]')];
    return buttons.find((button) => button.getClientRects().length) || buttons[0];
  };
  // Its button says whether it is open as it opens and closes (the toggle event comes a task later); another menu opening closes it too.
  allTabsMenu.addEventListener("toggle", (event) => allTabsAnchor()?.setAttribute("aria-expanded", String(event.newState === "open")));
  const closeAllTabs = (refocus?: boolean) => {
    if (!allTabsMenu.matches(":popover-open")) return;
    allTabsMenu.hidePopover();
    allTabsAnchor()?.setAttribute("aria-expanded", "false");
    if (refocus) allTabsAnchor()?.focus({ preventScroll: true });
  };
  // Manual, so pressing 全部标签 again closes it rather than light-dismissing and reopening; a press or focus elsewhere closes it.
  ["pointerdown", "focusin"].forEach((type) =>
    document.addEventListener(type, (event) => {
      if (
        allTabsMenu.matches(":popover-open") &&
        !allTabsMenu.contains(event.target as HTMLElement) &&
        !allTabsAnchor()?.contains(event.target as HTMLElement)
      )
        closeAllTabs(false);
    }),
  );
  allTabsMenu.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAllTabs(true);
      return;
    }
    const items = [...allTabsMenu.querySelectorAll<HTMLElement>("[role=menuitem]")].filter(
      (item) => !item.closest<HTMLElement>("[hidden]"),
    );
    if (!(event.target as HTMLElement).matches("input")) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[0]?.focus();
    }
    if (event.key === "Enter" && items[0]) {
      event.preventDefault();
      items[0].click();
    }
  });
  const openAllTabs = (paneId: string, anchor: HTMLElement) => {
    const pane = workspace.panes.paneById(paneId);
    if (!pane || allTabsMenu.matches(":popover-open")) {
      closeAllTabs(true);
      return;
    }
    allTabsMenu.dataset.forPane = paneId;
    const go = (tab: Tab) => () => {
      closeAllTabs(false);
      // The strip's own tab does the going, so a plugin's tab, a record and a system tab each behave as when pressed there.
      const own = (allTabsAnchor() || anchor)
        .closest<HTMLElement>(".tab-strip")
        ?.querySelector<HTMLElement>('[data-tab-id="' + CSS.escape(tab.id) + '"] .tab-item-trigger');
      if (own) own.click();
      else {
        workspace.strip.activate(paneId, tab.id);
        workspace.strip.focusActiveTab();
      }
    };
    const sections: { key: string; rows: HTMLElement[]; name: string; color: string; lone?: boolean }[] = [];
    pane.tabs.forEach((tab) => {
      const key = tab.pinned ? "pinned" : tab.groupId ? "group:" + tab.groupId : "plugin:" + (tab.plugin || tab.id);
      let section = sections.at(-1);
      if (section?.key !== key) {
        const group = !tab.pinned && tab.groupId ? (pane.groups || []).find((candidate) => candidate.id === tab.groupId) : null;
        section = {
          key,
          rows: [],
          name: tab.pinned
            ? globalThis.t.text("workbench.tab-workspace-menus.pinned")
            : group
              ? group.title || globalThis.t.text("workbench.tab-workspace-menus.group")
              : tab.kind === "system"
                ? ""
                : workspace.ops.pluginTitle(tab.plugin),
          color:
            tab.pinned || tab.kind === "system"
              ? ""
              : group
                ? workspace.GROUP_COLOR[group.color] || workspace.GROUP_COLOR.grey
                : "var(--hue-" + workspace.pluginGroups.hueOf(tab.plugin) + ")",
        };
        sections.push(section);
      }
      const row = menuRow(workspace.strip.tabLabel(tab), tab.kind === "plugin" ? workspace.iconOf(tab.plugin) : "", go(tab), {
        data: { allTab: tab.id },
      });
      if (tab.id === pane.activeTabId || workspace.pluginGroups.shows(pane, tab)) row.setAttribute("aria-current", "true");
      if (section.color) row.style.setProperty("--group-color", section.color);
      // The list carries the strip's marks: struck through when the record is gone, the amber point when its plugin did not start.
      // Both are said in the row's name as well, as the strip's tab says them.
      const notStarted = tab.kind !== "system" && workspace.failedPlugin(tab.plugin),
        recordGone = workspace.goneRecord(tab);
      if (recordGone) row.dataset.tabState = "gone";
      if (notStarted) row.insertAdjacentHTML("beforeend", '<span class="nav-warn-dot" aria-hidden="true"></span>');
      if (recordGone || notStarted)
        row.setAttribute(
          "aria-label",
          workspace.strip.tabLabel(tab) +
            " · " +
            (recordGone
              ? globalThis.t.text("workbench.tab-workspace-menus.one-no-longer-here")
              : globalThis.t.text("workbench.tab-workspace-menus.didn-t-start")),
        );
      section.rows.push(row);
      section.lone = section.rows.length === 1 && tab.kind === "plugin";
    });
    // A plugin open with nothing behind it is a section of its own name and one row; such plugins share one unnamed section instead.
    for (let index = sections.length - 1; index > 0; index -= 1) {
      if (sections[index].lone && sections[index - 1].lone) {
        sections[index - 1].rows.push(...sections[index].rows);
        sections.splice(index, 1);
      }
    }
    sections.forEach((section) => {
      if (section.lone) {
        section.name = "";
        section.color = "";
      }
    });
    const find = document.createElement("label"),
      list = document.createElement("div");
    find.className = "mw-input-group tab-menu-find";
    find.innerHTML = svg("search") + '<input class="mw-input" type="search" autocomplete="off">';
    const input = find.lastChild as HTMLInputElement;
    input.placeholder = globalThis.t.text("workbench.tab-workspace-menus.find-tab");
    input.setAttribute("aria-label", input.placeholder);
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-menus.all-tabs"));
    list.append(
      ...sections.map(({ name, color, rows }) => {
        const count =
          rows.length === 1
            ? globalThis.t.text("workbench.tab-workspace-menus.value-1-tab")
            : globalThis.t.text("workbench.tab-workspace-menus.n-n", { n: rows.length });
        const group = menuGroup(name ? name + " · " + count : "", rows),
          head = group.querySelector<HTMLElement>(".mw-menu__label");
        if (color && head) {
          const dot = document.createElement("span");
          dot.className = "tab-menu-dot";
          dot.setAttribute("aria-hidden", "true");
          head.prepend(dot);
          group.style.setProperty("--group-color", color);
        }
        return group;
      }),
    );
    input.addEventListener("input", () => {
      const words = input.value.trim().toLowerCase();
      list.querySelectorAll<HTMLElement>("[role=menuitem]").forEach((item) => {
        item.hidden = Boolean(words) && !item.querySelector<HTMLElement>("[data-slot]")!.textContent.toLowerCase().includes(words);
      });
      list.querySelectorAll<HTMLElement>(".mw-menu__group").forEach((group) => {
        group.hidden = !group.querySelector<HTMLElement>("[role=menuitem]:not([hidden])");
      });
    });
    allTabsMenu.replaceChildren(find, list);
    onlyMenu(allTabsMenu);
    placeMenu(allTabsMenu, anchor, false);
    anchor.setAttribute("aria-expanded", "true");
    input.focus();
  };
  /* The titlebar's one layout button (§4.6.2 S2, 口径 6): its menu acts on the column the focus is in, the focused pane or the
     right side, and says which in its title. 独看 is its own state (口径 2), not a cover. */
  const layoutMenu = document.createElement("div");
  layoutMenu.className = "workspace-layout-menu mw-menu tab-menu";
  layoutMenu.setAttribute("popover", "auto");
  layoutMenu.setAttribute("role", "menu");
  layoutMenu.dataset.workspaceLayout = "";
  document.body.append(layoutMenu);
  let layoutAnchor: HTMLElement | null = null;
  layoutMenu.addEventListener("toggle", (event) => layoutAnchor?.setAttribute("aria-expanded", String(event.newState === "open")));
  layoutMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    layoutMenu.hidePopover();
    layoutAnchor?.focus({ preventScroll: true });
  });
  // The focused column goes alone: the right side when the focus is in it (open), otherwise the focused pane (口径 2, PFG-22).
  const toggleSolo = () => {
    workspace.ops.toggleSolo(workspace.state, workspace.column === "side" && Boolean(workspace.sidePane?.isOpen()));
    workspace.sidePane?.restore();
  };
  const equalWidths = (node?: LayoutNode | null) => {
    if (node?.children) {
      node.ratio = 0.5;
      node.children.forEach(equalWidths);
    }
  };
  const openLayoutMenu = (anchor: HTMLElement) => {
    layoutAnchor = anchor;
    const pane = workspace.ops.focused(workspace.state),
      split = workspace.state.panes.length > 1,
      solo = Boolean(workspace.state.solo);
    const sideOpen = Boolean(workspace.sidePane?.isOpen()),
      inSide = workspace.column === "side" && sideOpen,
      sideTab = workspace.ops.sideActive(workspace.state);
    const title = inSide
      ? globalThis.t.text("workbench.tab-workspace-menus.layout-right")
      : split
        ? globalThis.t.text("workbench.tab-workspace-menus.layout-pane-n", { n: workspace.ops.paneNumber(workspace.state, pane.id) })
        : globalThis.t.text("workbench.tab-workspace-menus.layout-main");
    const act = (run: () => void) => () => {
      layoutMenu.hidePopover();
      run();
      workspace.panes.apply();
      workspace.panes.persist();
      if (workspace.column === "side") {
        const tab = document.querySelector<HTMLElement>("[data-side-tabs] [data-side-tab][aria-selected=true]");
        (tab?.getClientRects().length ? tab : document.querySelector<HTMLElement>("[data-side-ear]"))?.focus({ preventScroll: true });
      } else workspace.strip.focusActiveTab();
    };
    const head = document.createElement("p");
    head.className = "tab-menu-head";
    head.setAttribute("aria-hidden", "true");
    head.textContent = title;
    layoutMenu.setAttribute("aria-label", title);
    const soloRow = menuRow(
      globalThis.t.text(solo ? "workbench.tab-workspace-menus.one-pane-show-all" : "workbench.tab-workspace-menus.show-only-pane"),
      "maximize",
      act(toggleSolo),
      { keys: keyName("⌘⇧↵", "Ctrl+Shift+Enter"), disabled: !solo && !inSide && !split && !sideOpen, data: { layoutAction: "solo" } },
    );
    const goTo = [...workspace.state.panes]
      .sort((a, b) => workspace.ops.paneNumber(workspace.state, a.id) - workspace.ops.paneNumber(workspace.state, b.id))
      .map((candidate) =>
        menuRow(
          split
            ? globalThis.t.text("workbench.tab-workspace-menus.pane-n-2", { n: workspace.ops.paneNumber(workspace.state, candidate.id) })
            : globalThis.t.text("workbench.tab-workspace-menus.main"),
          "",
          act(() => {
            workspace.state.focusedPaneId = candidate.id;
            workspace.column = "main";
          }),
          { checked: !inSide && candidate === pane, data: { focusPane: candidate.id } },
        ),
      );
    if (workspace.state.side.tabs.length)
      goTo.push(
        menuRow(
          globalThis.t.text("workbench.tab-workspace-menus.right-2"),
          "",
          act(() => {
            workspace.column = "side";
            if (!sideOpen) workspace.sidePane?.toggle();
          }),
          { checked: inSide, data: { focusPane: "side" } },
        ),
      );
    layoutMenu.replaceChildren(
      head,
      menuGroup(
        "",
        inSide
          ? [
              menuRow(
                globalThis.t.text("workbench.tab-workspace-menus.move-tab-main-area"),
                "arrow",
                () => {
                  layoutMenu.hidePopover();
                  workspace.plugins.moveToMain(sideTab!.id);
                },
                { disabled: sideTab?.kind !== "pane", data: { layoutAction: "to-main" } },
              ),
              soloRow,
            ]
          : [
              menuRow(
                globalThis.t.text("workbench.tab-workspace-menus.split-right"),
                "columns",
                act(() => workspace.ops.splitPane(workspace.state, pane.id, "right", "copy")),
                { disabled: workspace.panes.narrow(), data: { layoutSplit: "right" } },
              ),
              menuRow(
                globalThis.t.text("workbench.tab-workspace-menus.split-down"),
                "frame",
                act(() => workspace.ops.splitPane(workspace.state, pane.id, "bottom", "copy")),
                { disabled: workspace.panes.narrow(), data: { layoutSplit: "bottom" } },
              ),
              menuRow(
                globalThis.t.text("workbench.tab-workspace-menus.move-tab-right"),
                "arrow",
                () => {
                  layoutMenu.hidePopover();
                  workspace.plugins.moveToSide(pane.id);
                },
                { disabled: !workspace.ops.movable(workspace.state, pane.id), data: { layoutAction: "to-side" } },
              ),
              soloRow,
            ],
      ),
      menuGroup("", [
        !inSide &&
          menuRow(
            globalThis.t.text("workbench.tab-workspace-menus.merge-into-one-pane"),
            "minus",
            act(() => workspace.ops.mergePanes(workspace.state)),
            { disabled: !split, data: { layoutAction: "merge" } },
          ),
        menuRow(
          globalThis.t.text(sideOpen ? "workbench.tab-workspace-menus.hide-right-side" : "workbench.tab-workspace-menus.show-right-side"),
          "panel",
          act(() => workspace.sidePane?.toggle()),
          { keys: keyName("⌘\\", "Ctrl+\\"), disabled: !workspace.state.side.tabs.length, data: { layoutAction: "side" } },
        ),
        !inSide &&
          menuRow(
            globalThis.t.text("workbench.tab-workspace-menus.equal-widths"),
            "columns",
            act(() => equalWidths(workspace.state.layout.tree!)),
            { disabled: !split, data: { layoutAction: "equal" } },
          ),
        !inSide &&
          menuRow(
            globalThis.t.text("workbench.tab-workspace-menus.close-pane"),
            "x",
            act(() => workspace.ops.closePane(workspace.state, pane.id)),
            { disabled: !split, data: { layoutAction: "close" } },
          ),
      ]),
      menuGroup(globalThis.t.text("workbench.tab-workspace-menus.go"), goTo),
    );
    onlyMenu(layoutMenu);
    placeMenu(layoutMenu, anchor, false);
    layoutMenu.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")?.focus();
  };
  return { toggleSolo, openTabMenu, openAllTabs, openPlusMenu, openSideTabMenu, openLayoutMenu, openGroupMenu, startPage };
}

import type { CarryDetail } from "../contextual/carry-source.js";
import type { Group, LayoutNode, Pane, Tab, Workspace } from "./ports.js";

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

type MenusWorkspace = Pick<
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
  | "host"
>;

const svgIcon = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
const keepFocusedInView = (event: FocusEvent) => (event.target as HTMLElement).scrollIntoView({ block: "nearest" });

function menuRow(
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
) {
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
        ? svgIcon(icon)
        : ""
      : '<span class="mw-menu__check" aria-hidden="true">' + (checked ? svgIcon("check") : "") + "</span>") +
    '<span data-slot="menu-item-label"></span>' +
    (keys ? '<span class="mw-menu__shortcut"></span>' : "");
  button.querySelector<HTMLElement>("[data-slot]")!.textContent = label;
  if (keys) button.lastChild!.textContent = keys;
  button.addEventListener("click", run);
  return button;
}

function menuGroup(label: string, rows: (HTMLElement | null | undefined | false)[]) {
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
}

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

function groupColorLabel(readText: Workspace["readText"], color: string) {
  switch (color) {
    case "blue":
      return readText("workbench.tab-workspace-menus.blue");
    case "red":
      return readText("workbench.tab-workspace-menus.red");
    case "yellow":
      return readText("workbench.tab-workspace-menus.yellow");
    case "green":
      return readText("workbench.tab-workspace-menus.green");
    case "pink":
      return readText("workbench.tab-workspace-menus.pink");
    case "purple":
      return readText("workbench.tab-workspace-menus.purple");
    case "cyan":
      return readText("workbench.tab-workspace-menus.cyan");
    default:
      return readText("workbench.tab-workspace-menus.gray");
  }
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
    add(globalThis.t.text("workbench.carry.to-assistant"), "plus", "to-assistant", () => {
      const item = { plugin: tab.plugin, id: tab.itemId!, title: workspace.strip.tabLabel(tab) };
      document.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { detail: { phase: "put", item } }));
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
    () => workspace.places.closeTabBack(pane.id, tab.id),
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
    if (event.isComposing || event.keyCode === 229 || event.key !== "Enter") return;
    event.preventDefault();
    commitTitle();
    workspace.tabMenu.hidePopover();
    workspace.panes.apply();
    workspace.panes.persist();
  });
  workspace.tabMenu.append(name);
  const colors = document.createElement("div");
  colors.className = "workspace-tab-menu-colors";
  workspace.ops.GROUP_COLORS.forEach((color) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.setAttribute("role", "menuitem");
    swatch.dataset.tabMenuAction = "color-" + color;
    swatch.title = groupColorLabel(workspace.readText, color);
    swatch.style.setProperty("--group-color", workspace.GROUP_COLOR[color]);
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
  add(globalThis.t.text("workbench.tab-workspace-menus.close-group"), "x", "close-group", () =>
    workspace.ops.closeGroup(workspace.state, paneId, group.id),
  );
  return name;
}

function fillPlusMenu(
  workspace: MenusWorkspace,
  paneId: string,
  plusMenu: HTMLElement,
  closePlus: (refocus?: boolean) => void,
  keyName: (mac: string, other: string) => string,
) {
  const go = (run: () => void) => () => {
    closePlus(false);
    workspace.state.focusedPaneId = paneId;
    workspace.column = "main";
    run();
  };
  const placeText = (plugin: string) => {
    const side = workspace.placeOf(plugin)?.side;
    const at = side
      ? workspace.state.side.blocks.some((block) => block.itemId === side) && { side: true as const }
      : workspace.ops.locate(workspace.state, plugin);
    return !at
      ? ""
      : at.side
        ? globalThis.t.text("workbench.tab-workspace-menus.right")
        : at.paneId === paneId
          ? globalThis.t.text("workbench.tab-workspace-menus.pane")
          : globalThis.t.text("workbench.tab-workspace-menus.pane-n", {
              n: workspace.ops.paneNumber(workspace.state, at.paneId),
            });
  };
  const row = ({ id }: { id: string }) => {
    const name = workspace.ops.pluginTitle(id),
      place = placeText(id),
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
    beside.type = "button";
    beside.className = "mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm tab-menu-beside";
    beside.tabIndex = -1;
    beside.setAttribute("aria-hidden", "true");
    beside.title =
      globalThis.t.text("workbench.tab-workspace-menus.open-beside") +
      " · " +
      name +
      " (" +
      keyName("⌥↵", "Alt+Enter") +
      ")";
    beside.innerHTML = svgIcon("columns");
    beside.addEventListener(
      "click",
      go(() => workspace.plugins.openBeside(id)),
    );
    wrap.className = "tab-menu-row";
    wrap.append(item, beside);
    return wrap;
  };
  const offered = workspace.directory
    .filter((entry) => Number.isInteger(entry.order))
    .sort((a, b) => a.order! - b.order!);
  const recent = workspace.pluginGroups.recent().map((entry, index) =>
    menuRow(
      (entry.record.tab ? entry.record.title : workspace.ops.pluginTitle(entry.record.plugin))!,
      workspace.iconOf(entry.record.plugin),
      go(() => workspace.pluginGroups.reopen(entry)),
      {
        key: "reopen",
        keys: index ? "" : keyName("⌘⇧T", "Ctrl+Shift+T"),
      },
    ),
  );
  const find = document.createElement("label"),
    list = document.createElement("div"),
    foot = document.createElement("p");
  find.className = "mw-input-group tab-menu-find";
  find.innerHTML = svgIcon("search") + '<input class="mw-input" type="search" autocomplete="off">';
  const input = find.lastChild as HTMLInputElement;
  input.placeholder = globalThis.t.text("workbench.tab-workspace-menus.find-plugin-tab-just-closed");
  input.setAttribute("aria-label", input.placeholder);
  list.setAttribute("role", "menu");
  list.setAttribute("aria-label", globalThis.t.text("common.control.open"));
  list.append(
    menuGroup("", offered.map(row)),
    menuGroup(globalThis.t.text("workbench.tab-workspace-menus.recently-closed"), recent),
  );
  foot.className = "tab-menu-foot";
  foot.setAttribute("aria-hidden", "true");
  foot.textContent = globalThis.t
    .text("workbench.tab-workspace-menus.opens-here-opens-beside")
    .replace("⌥", keyName("⌥", "Alt+"));
  const filter = () => {
    const words = input.value.trim().toLowerCase();
    list.querySelectorAll<HTMLElement>("[role^=menuitem]").forEach((item) => {
      (item.closest<HTMLElement>(".tab-menu-row") || item).hidden =
        Boolean(words) && !item.querySelector<HTMLElement>("[data-slot]")!.textContent.toLowerCase().includes(words);
    });
    list.querySelectorAll<HTMLElement>(".mw-menu__group").forEach((group) => {
      group.hidden = ![...group.querySelectorAll<HTMLElement>("[role^=menuitem]")].some(
        (item) => !item.closest<HTMLElement>("[hidden]"),
      );
    });
  };
  input.addEventListener("input", filter);
  plusMenu.replaceChildren(find, list, foot);
  filter();
  return input;
}

function fillAllTabsMenu(
  workspace: MenusWorkspace,
  pane: Pane,
  anchor: HTMLElement,
  allTabsMenu: HTMLElement,
  allTabsAnchor: () => HTMLElement | undefined,
  closeAllTabs: (refocus?: boolean) => void,
) {
  const go = (tab: Tab) => () => {
    closeAllTabs(false);
    const own = (allTabsAnchor() || anchor)
      .closest<HTMLElement>(".tab-strip")
      ?.querySelector<HTMLElement>('[data-tab-id="' + CSS.escape(tab.id) + '"] .tab-item-trigger');
    if (own) own.click();
    else {
      workspace.strip.activate(pane.id, tab.id);
      workspace.strip.focusActiveTab();
    }
  };
  const sections: { key: string; rows: HTMLElement[]; name: string; color: string; lone?: boolean }[] = [];
  pane.tabs.forEach((tab) => {
    const key = tab.pinned ? "pinned" : tab.groupId ? "group:" + tab.groupId : "plugin:" + (tab.plugin || tab.id);
    let section = sections.at(-1);
    if (section?.key !== key) {
      const group =
        !tab.pinned && tab.groupId ? (pane.groups || []).find((candidate) => candidate.id === tab.groupId) : null;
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
    const row = menuRow(
      workspace.strip.tabLabel(tab),
      tab.kind === "plugin" ? workspace.iconOf(tab.plugin) : "",
      go(tab),
      { data: { allTab: tab.id } },
    );
    if (tab.id === pane.activeTabId || workspace.pluginGroups.shows(pane, tab))
      row.setAttribute("aria-current", "true");
    if (section.color) row.style.setProperty("--group-color", section.color);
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
  for (let index = sections.length - 1; index > 0; index -= 1) {
    if (sections[index].lone && sections[index - 1].lone) {
      sections[index - 1].rows.push(...sections[index].rows);
      sections.splice(index, 1);
    }
  }
  sections.forEach((section) => {
    if (section.lone) section.name = section.color = "";
  });
  const find = document.createElement("label"),
    list = document.createElement("div");
  find.className = "mw-input-group tab-menu-find";
  find.innerHTML = svgIcon("search") + '<input class="mw-input" type="search" autocomplete="off">';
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
      item.hidden =
        Boolean(words) && !item.querySelector<HTMLElement>("[data-slot]")!.textContent.toLowerCase().includes(words);
    });
    list.querySelectorAll<HTMLElement>(".mw-menu__group").forEach((group) => {
      group.hidden = !group.querySelector<HTMLElement>("[role=menuitem]:not([hidden])");
    });
  });
  allTabsMenu.replaceChildren(find, list);
  return input;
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
  const act = (run: () => void) => () => {
    closeLayoutMenu(false);
    run();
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
              act(() => ops.mergePanes(state)),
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
              act(() => ops.moveTab(state, pane.id, tab!.id, next!.id)),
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
    if (event.isComposing || event.keyCode === 229) return;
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
    if (event.isComposing || event.keyCode === 229) return;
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

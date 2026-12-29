import type { Pane, Tab, Workspace } from "./ports.js";

export type MenusWorkspace = Pick<
  Workspace,
  | "MAC"
  | "tabMenu"
  | "state"
  | "panes"
  | "panesEl"
  | "showToast"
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

export const svgIcon = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';

export function menuRow(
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

export function menuGroup(label: string, rows: (HTMLElement | null | undefined | false)[]) {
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

export function fillPlusMenu(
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

export function fillAllTabsMenu(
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
    if (section.color) {
      row.classList.add("mw-category");
      row.style.setProperty("--category", section.color);
      row.style.setProperty("--group-color", "var(--category-mark)");
    }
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
        dot.className = "tab-menu-dot mw-category";
        dot.style.setProperty("--category", color);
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

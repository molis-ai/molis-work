import { TAB_SHARE_MAX, TAB_SHARE_MIN, tabScrollAllotment, tabShareMin, tabShareWidth } from "../../tab-split-drop.js";
import type { Pane, Tab, Workspace } from "./ports.js";

type StripWorkspace = Pick<
  Workspace,
  | "ops"
  | "iconOf"
  | "pluginGroups"
  | "placeOf"
  | "removedPlugin"
  | "goneRecord"
  | "failedPlugin"
  | "iconSvgOf"
  | "GROUP_COLOR"
  | "state"
  | "titlebarStrip"
  | "places"
  | "watchTitlebar"
  | "tabShareObserver"
  | "panes"
  | "panesEl"
  | "column"
  | "menus"
  | "plugins"
  | "host"
>;

/** One of the strip's text buttons (workbench-navigation.ts .tab-strip-button): a glyph and its words. */
function makeStripButton(kind: string, glyph: string, words: string, data: Record<string, string>) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tab-strip-button " + kind;
  Object.assign(button.dataset, data);
  button.innerHTML = '<svg aria-hidden="true"><use href="#icon-' + glyph + '"></use></svg><span></span>';
  button.querySelector("span")!.textContent = words;
  return button;
}

function tabHugWidth(node: HTMLElement) {
  if (node.hasAttribute("data-tab-reorder-slot")) {
    const fromVar = Number.parseFloat(getComputedStyle(document.body).getPropertyValue("--tab-reorder-width"));
    return Math.min(TAB_SHARE_MAX, fromVar || node.getBoundingClientRect().width || TAB_SHARE_MIN);
  }
  const cs = getComputedStyle(node);
  const trigger = node.querySelector<HTMLElement>(".tab-item-trigger");
  const name = node.querySelector<HTMLElement>(".tab-item-name");
  const icon = node.querySelector<HTMLElement>(".tab-item-icon");
  const close = node.querySelector<HTMLElement>(".tab-item-close");
  const gap = trigger ? Number.parseFloat(getComputedStyle(trigger).gap) || 0 : 0;
  const itemGap = close ? Number.parseFloat(cs.columnGap) || Number.parseFloat(cs.gap) || 0 : 0;
  const inner =
    (icon ? icon.getBoundingClientRect().width : 0) +
    gap +
    (name ? name.scrollWidth : 0) +
    itemGap +
    (close ? close.getBoundingClientRect().width : 0);
  const chrome =
    Number.parseFloat(cs.paddingLeft) +
    Number.parseFloat(cs.paddingRight) +
    Number.parseFloat(cs.borderLeftWidth) +
    Number.parseFloat(cs.borderRightWidth);
  return Math.min(TAB_SHARE_MAX, Math.ceil(chrome + inner));
}

function shareTabStripLayout(scroll: HTMLElement) {
  if (!scroll) return;
  const strip = scroll.parentElement;
  if (!strip || strip.clientWidth < 1) return;
  const scrollPad = scroll.querySelector<HTMLElement>("[data-tab-scroll-pad]");
  if (scrollPad) scrollPad.style.width = "0px";
  const flexTabs = [
    ...scroll.querySelectorAll<HTMLElement>('.tab-item:not([data-pinned]):not([data-tab-kind="plugin"])'),
  ].filter((tab) => !tab.closest<HTMLElement>('.tab-group[data-collapsed="true"], .is-tab-drag-source'));
  const slot = scroll.querySelector<HTMLElement>("[data-tab-reorder-slot]:not(.is-group)");
  const flexNodes = slot ? flexTabs.concat(slot) : flexTabs;
  const flexSet = new Set(flexNodes);
  const gapOf = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).gap) || 0;
  const scrollBox = getComputedStyle(scroll);
  let reserved = Number.parseFloat(scrollBox.paddingLeft) + Number.parseFloat(scrollBox.paddingRight) || 0;
  const gone = (el: Element) => el.classList?.contains("is-tab-drag-source");
  const drawn = (el: HTMLElement) => !el.matches(".tab-group,.tab-item") || el.getClientRects().length > 0;
  const scrollKids = [...scroll.children].filter((child) => !gone(child) && drawn(child as HTMLElement));
  reserved += gapOf(scroll) * Math.max(0, scrollKids.length - 1);
  for (const child of scrollKids) {
    if (flexSet.has(child as HTMLElement)) continue;
    if (child.classList?.contains("tab-group")) {
      const label = child.querySelector<HTMLElement>(":scope > .tab-group-label");
      if (label) reserved += label.getBoundingClientRect().width;
      reserved +=
        (Number.parseFloat(getComputedStyle(child).paddingLeft) || 0) +
        (Number.parseFloat(getComputedStyle(child).paddingRight) || 0);
      const pages = child.querySelector<HTMLElement>(".tab-group-pages") || child;
      const kids = [...pages.children].filter(
        (el) =>
          (el.classList.contains("tab-item") || el.hasAttribute("data-tab-reorder-slot")) &&
          !gone(el) &&
          el.getClientRects().length,
      );
      reserved += gapOf(pages as HTMLElement) * Math.max(0, kids.length - 1);
      for (const kid of kids) {
        if (flexSet.has(kid as HTMLElement)) continue;
        const box = getComputedStyle(kid);
        reserved +=
          kid.getBoundingClientRect().width +
          (Number.parseFloat(box.marginLeft) || 0) +
          (Number.parseFloat(box.marginRight) || 0);
      }
      continue;
    }
    reserved += child.getBoundingClientRect().width;
  }
  const all = strip.querySelector<HTMLElement>(":scope > [data-tab-all]");
  const phone = window.matchMedia("(max-width: 760px)").matches;
  const min = tabShareMin(window.matchMedia("(max-width: 760px), (pointer: coarse)").matches),
    hugs = flexNodes.map(tabHugWidth);
  const stripStyle = getComputedStyle(strip);
  const innerWidth =
    strip.clientWidth -
    (Number.parseFloat(stripStyle.paddingLeft) || 0) -
    (Number.parseFloat(stripStyle.paddingRight) || 0);
  const allot = () => {
    let siblingChrome = 0;
    const stripKids = [...strip.children].filter((child) => child === scroll || child.getClientRects().length);
    for (const child of stripKids) {
      if (child === scroll) continue;
      if (child.classList.contains("tab-strip-spacer")) {
        siblingChrome += Number.parseFloat(getComputedStyle(child).minWidth) || 0;
        continue;
      }
      const box = getComputedStyle(child);
      siblingChrome +=
        child.getBoundingClientRect().width +
        (Number.parseFloat(box.marginLeft) || 0) +
        (Number.parseFloat(box.marginRight) || 0);
    }
    return tabScrollAllotment(innerWidth, siblingChrome, gapOf(strip), stripKids.length);
  };
  if (strip.hasAttribute("data-titlebar-tabs")) strip.toggleAttribute("data-overflow-fade", phone);
  if (all) all.hidden = !phone || !strip.querySelector("[data-tab-id]");
  let allotted = allot();
  const floor = hugs.reduce((sum, hug) => sum + Math.min(hug, min), 0);
  if (
    all &&
    !phone &&
    scrollKids.some((el) => el.matches(".tab-group,.tab-item")) &&
    reserved + floor > allotted + 0.5
  ) {
    all.hidden = false;
    allotted = allot();
  }
  const share = tabShareWidth(allotted - reserved, hugs, min);
  if (share == null) {
    if (scroll.style.getPropertyValue("--tab-share-width") || scroll.style.width) {
      scroll.style.removeProperty("--tab-share-width");
      scroll.style.removeProperty("width");
    }
    return;
  }
  const next = share + "px",
    nextWidth = allotted + "px";
  if (scroll.style.getPropertyValue("--tab-share-width") === next && scroll.style.width === nextWidth) return;
  scroll.style.setProperty("--tab-share-width", next);
  scroll.style.width = nextWidth;
}

function scrollTabIntoStripView(tab: HTMLElement) {
  const scroller =
    tab?.closest<HTMLElement>("[data-tab-scroll]") ||
    tab?.closest<HTMLElement>(".tab-strip")?.querySelector<HTMLElement>("[data-tab-scroll]");
  if (!tab || !scroller) return;
  const pad = scroller.querySelector<HTMLElement>("[data-tab-scroll-pad]");
  if (pad) pad.style.width = "0px";
  const railBox = () => scroller.getBoundingClientRect();
  if (tab.getBoundingClientRect().width < 1 || railBox().width < 1) return;
  const alignActive = () => {
    const rail = railBox(),
      box = tab.getBoundingClientRect();
    if (box.left < rail.left + 28) scroller.scrollLeft -= rail.left + 28 - box.left;
    else if (box.right > rail.right - 28) scroller.scrollLeft += box.right - rail.right + 28;
  };
  alignActive();
  for (let step = 0; step < 4; step += 1) {
    const rail = railBox();
    const hanging = [...scroller.querySelectorAll<HTMLElement>(".tab-item")].find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.width > 1 && rect.left < rail.left - 1 && rect.right > rail.left + 1;
    });
    if (!hanging) return;
    if (hanging === tab) {
      scroller.scrollLeft -= rail.left - hanging.getBoundingClientRect().left;
      return;
    }
    const hang = hanging.getBoundingClientRect();
    const reveal = rail.left - hang.left;
    if (tab.getBoundingClientRect().right + reveal <= rail.right + 1) scroller.scrollLeft -= reveal;
    else {
      const sliver = Math.max(1, hang.right - rail.left),
        before = scroller.scrollLeft;
      scroller.scrollLeft += sliver;
      if (pad && scroller.scrollLeft < before + sliver - 1) {
        pad.style.width = (Number.parseFloat(pad.style.width) || 0) + sliver + "px";
        scroller.scrollLeft += sliver;
      }
    }
    alignActive();
  }
}

type NamedTab = Pick<Tab, "title"> & { kind?: string; plugin?: string };
const titleOf = (workspace: StripWorkspace, tab: NamedTab) =>
  tab.kind === "plugin" ? workspace.ops.pluginTitle(tab.plugin!) : tab.title;

function labelTab(
  button: HTMLElement,
  label: string,
  trigger = button.querySelector<HTMLElement>(".tab-item-trigger")!,
  name = button.querySelector<HTMLElement>(".tab-item-name")!,
  close = button.querySelector<HTMLElement>("[data-tab-close]"),
) {
  const mark = button.dataset.tabRemoved ? "removed" : button.dataset.tabState;
  name.textContent = label;
  button.title = trigger.ariaLabel = label;
  if (mark)
    button.title = trigger.ariaLabel =
      label +
      " · " +
      (mark === "removed"
        ? globalThis.t.text("workbench.tab-workspace-strip.removed")
        : mark === "gone"
          ? globalThis.t.text("workbench.tab-workspace-strip.one-no-longer-here")
          : globalThis.t.text("workbench.tab-workspace-strip.didn-t-start"));
  if (close) close.title = close.ariaLabel + "·" + label;
}

function appendStripTab(workspace: StripWorkspace, parent: HTMLElement, pane: Pane, tab: Tab) {
  const selected = tab.id === pane.activeTabId || workspace.pluginGroups.shows(pane, tab);
  const button = document.createElement("div");
  button.className = "tab-item" + (selected ? " is-active" : "");
  button.dataset.tabId = tab.id;
  button.dataset.plugin = tab.plugin;
  const owner = workspace.placeOf(tab.plugin)?.id;
  if (owner) button.dataset.tabOwner = owner;
  if (tab.itemId) button.dataset.itemId = tab.itemId;
  button.dataset.tabKind = tab.kind;
  if (tab.pinned) button.dataset.pinned = "true";
  button.style.setProperty("--plugin-color", "var(--ink-soft)");
  button.dataset.tauriDragRegion = "false";
  if (selected) button.setAttribute("aria-current", "page");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.role = "tab";
  trigger.className = "tab-item-trigger";
  trigger.tabIndex = selected ? 0 : -1;
  trigger.setAttribute("aria-selected", String(selected));
  const mark =
    tab.kind === "system"
      ? ""
      : workspace.removedPlugin(tab.plugin)
        ? "removed"
        : workspace.goneRecord(tab)
          ? "gone"
          : workspace.failedPlugin(tab.plugin)
            ? "failed"
            : "";
  if (mark === "removed") button.dataset.tabRemoved = "true";
  else if (mark) button.dataset.tabState = mark;
  const name = document.createElement("span");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "tab-item-close";
  close.dataset.tabClose = tab.id;
  close.ariaLabel = globalThis.t.text(
    tab.kind === "plugin" ? "workbench.tab-workspace-strip.close-tab-group" : "workbench.tab-workspace-strip.close-tab",
  );
  labelTab(button, titleOf(workspace, tab), trigger, name, close);
  close.tabIndex = selected ? 0 : -1;
  close.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
  const systemIcon =
    tab.kind === "system"
      ? document.querySelector<HTMLElement>('[data-system-view-owner="' + CSS.escape(tab.owner!) + '"]')?.dataset
          .systemViewIcon || "sparkles"
      : "";
  const pluginSvgUri = tab.kind === "system" ? null : workspace.iconSvgOf(tab.plugin);
  if (pluginSvgUri) {
    const img = document.createElement("img");
    img.className = "tab-item-icon mw-plugin-svg-icon";
    img.src = pluginSvgUri;
    img.alt = "";
    img.setAttribute("aria-hidden", "true");
    img.draggable = false;
    trigger.append(img);
  } else {
    trigger.innerHTML =
      tab.kind === "system"
        ? '<svg class="tab-item-icon" aria-hidden="true"><use href="#icon-' +
          systemIcon.replace(/[^a-z-]/g, "") +
          '"></use></svg>'
        : '<svg class="tab-item-icon" aria-hidden="true"><use href="#icon-' +
          workspace.iconOf(tab.plugin) +
          '"></use></svg>';
  }
  name.className = "tab-item-name";
  trigger.append(name);
  if (mark === "failed")
    trigger.insertAdjacentHTML("beforeend", '<span class="nav-warn-dot" aria-hidden="true"></span>');
  button.append(trigger);
  if (!tab.pinned) {
    button.append(close);
    trigger.setAttribute("aria-keyshortcuts", "Delete");
  }
  parent.append(button);
}

function renderCoverChip(workspace: StripWorkspace) {
  const kind = workspace.state.exclusive!;
  const cover = document.createElement("span");
  cover.className = "tab-view-chip is-exclusive";
  cover.setAttribute("aria-current", "page");
  cover.dataset.coverChip = kind;
  const glyph = workspace.places.coverGlyph(kind);
  if (glyph) cover.append(glyph);
  const label = document.createElement("span");
  label.textContent = workspace.places.coverLabel(kind);
  cover.append(label);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "tab-view-chip-close";
  close.dataset.coverClose = "";
  close.title = globalThis.t.text("common.control.close") + " · " + workspace.places.coverLabel(kind) + " (Esc)";
  close.setAttribute(
    "aria-label",
    globalThis.t.text("workbench.tab-strip.close-named", { label: workspace.places.coverLabel(kind) }),
  );
  close.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
  cover.append(close);
  return cover;
}

function appendStripTail(
  workspace: StripWorkspace,
  pane: Pane,
  strip: HTMLElement,
  scrollArea: HTMLElement,
  fragment: DocumentFragment,
) {
  const all = makeStripButton("tab-all-button", "rows", globalThis.t.text("workbench.tab-workspace-strip.all-tabs"), {
    tabAll: pane.id,
  });
  const count = document.createElement("span");
  count.className = "tab-all-count";
  count.textContent = String(pane.tabs.length);
  all.append(count);
  all.setAttribute(
    "aria-label",
    globalThis.t.text("workbench.tab-workspace-strip.all-tabs") +
      " · " +
      globalThis.t.text("workbench.tab-workspace-strip.n-n", { n: pane.tabs.length }),
  );
  all.setAttribute("aria-haspopup", "menu");
  all.setAttribute(
    "aria-expanded",
    String(document.querySelector<HTMLElement>("[data-workspace-all-tabs]:popover-open")?.dataset.forPane === pane.id),
  );
  all.hidden = true;
  const add = document.createElement("button");
  add.type = "button";
  add.className = "tab-add-button";
  add.dataset.tabAdd = pane.id;
  add.setAttribute("aria-label", globalThis.t.text("common.control.open"));
  add.title = globalThis.t.text("common.control.open");
  add.setAttribute("aria-haspopup", "menu");
  add.setAttribute("aria-expanded", "false");
  add.innerHTML = '<svg aria-hidden="true"><use href="#icon-plus"></use></svg>';
  const undo = workspace.pluginGroups.undoChip(pane.id, (chip) => {
    const focused = document.activeElement;
    chip.remove();
    shareTabStripLayout(scrollArea);
    if (focused !== chip && !(focused === all && all.hidden)) return;
    const cover = strip.querySelector<HTMLElement>("[data-cover-close]");
    const selected = scrollArea.querySelector<HTMLElement>('.tab-item-trigger[aria-selected="true"]');
    const group = selected
      ?.closest(".tab-group")
      ?.querySelector<HTMLElement>('.tab-group-label, [data-tab-kind="plugin"] .tab-item-trigger');
    [cover, selected, group, all, add].find((button) => button?.checkVisibility())?.focus();
  });
  if (undo) fragment.append(undo);
  if (workspace.state.solo?.paneId === pane.id)
    fragment.append(
      makeStripButton(
        "tab-solo-chip",
        "maximize",
        globalThis.t.text("workbench.tab-workspace-strip.one-pane-show-all"),
        { soloChip: "" },
      ),
    );
  fragment.append(all, add);
  if (strip.hasAttribute("data-titlebar-tabs")) {
    const spacer = document.createElement("div");
    spacer.className = "tab-strip-spacer";
    spacer.setAttribute("aria-hidden", "true");
    if (document.documentElement.dataset.nativeDesktop === "true") spacer.dataset.tauriDragRegion = "";
    fragment.append(spacer);
  }
}

function renderPaneStrip(workspace: StripWorkspace, pane: Pane, strip: HTMLElement) {
  if (!strip) return;
  const scrollLeft = strip.querySelector<HTMLElement>("[data-tab-scroll]")?.scrollLeft || 0;
  const previousActive = strip.querySelector<HTMLElement>("[data-tab-id][aria-current]")?.dataset.tabId;
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", globalThis.t.text("workbench.tab-workspace-strip.workspace-tabs"));
  const fragment = document.createDocumentFragment();
  const scrollArea = document.createElement("div");
  scrollArea.className = "tab-scroll";
  scrollArea.dataset.tabScroll = scrollArea.dataset.overflowFade = "";
  fragment.append(scrollArea);
  if (workspace.ops.paneNumber(workspace.state, pane.id) === 1 || !pane.tabs.length) {
    const tab = document.createElement("div"),
      on = !workspace.state.exclusive && workspace.ops.shownPlugin(pane) === "home";
    tab.className = "tab-item tab-home";
    tab.dataset.tabHome = pane.id;
    if (on) {
      tab.classList.add("is-active");
      tab.setAttribute("aria-current", "page");
    }
    const name = workspace.ops.pluginTitle("home")!;
    tab.innerHTML =
      '<button class="tab-item-trigger" type="button" role="tab" aria-selected="' +
      String(on) +
      '"><svg class="tab-item-icon" aria-hidden="true"><use href="#icon-home"></use></svg><span class="tab-item-name"></span></button>';
    tab.querySelector<HTMLElement>(".tab-item-name")!.textContent = tab.title = name;
    tab.querySelector<HTMLElement>(".tab-item-trigger")!.tabIndex = on ? 0 : -1;
    scrollArea.append(tab);
  }
  for (let index = 0; index < pane.tabs.length; ) {
    const tab = pane.tabs[index];
    if (tab.pinned) {
      const wrap = document.createElement("div");
      wrap.className = "tab-group";
      wrap.dataset.pinnedGroup = "true";
      const pages = document.createElement("div");
      pages.className = "tab-group-pages";
      while (index < pane.tabs.length && pane.tabs[index].pinned) {
        appendStripTab(workspace, pages, pane, pane.tabs[index]);
        index += 1;
      }
      wrap.append(pages);
      scrollArea.append(wrap);
      continue;
    }
    if (tab.groupId) {
      const group = (pane.groups || []).find((candidate) => candidate.id === tab.groupId);
      const wrap = document.createElement("div");
      wrap.className = "tab-group mw-category";
      wrap.dataset.tabGroup = tab.groupId;
      wrap.dataset.active = String(
        pane.tabs.some((candidate) => candidate.groupId === tab.groupId && candidate.id === pane.activeTabId),
      );
      wrap.style.setProperty("--category", workspace.GROUP_COLOR[group?.color!] || workspace.GROUP_COLOR.grey);
      if (group?.collapsed) wrap.dataset.collapsed = "true";
      const label = document.createElement("button");
      label.type = "button";
      label.className = "tab-group-label";
      label.dataset.tabGroupToggle = tab.groupId;
      const groupName = document.createElement("span");
      groupName.className = "tab-group-name";
      groupName.textContent = group?.title || "";
      label.append(groupName);
      const title =
        (group?.collapsed
          ? globalThis.t.text("workbench.tab-workspace-strip.expand-tab-group")
          : globalThis.t.text("workbench.tab-workspace-strip.collapse-tab-group")) +
        (group?.title ? " · " + group.title : "");
      label.title = title;
      label.setAttribute("aria-label", title);
      label.setAttribute("aria-expanded", String(!group?.collapsed));
      wrap.append(label);
      const pages = document.createElement("div");
      pages.className = "tab-group-pages";
      while (index < pane.tabs.length && pane.tabs[index].groupId === tab.groupId) {
        appendStripTab(workspace, pages, pane, pane.tabs[index]);
        index += 1;
      }
      wrap.append(pages);
      scrollArea.append(wrap);
      continue;
    }
    const after = workspace.pluginGroups.render(scrollArea, pane, index);
    if (after > index) {
      index = after;
      continue;
    }
    appendStripTab(workspace, scrollArea, pane, tab);
    index += 1;
  }
  if (workspace.state.exclusive && strip === workspace.titlebarStrip) scrollArea.after(renderCoverChip(workspace));
  const pad = document.createElement("span");
  pad.dataset.tabScrollPad = "";
  pad.setAttribute("aria-hidden", "true");
  scrollArea.append(pad);
  appendStripTail(workspace, pane, strip, scrollArea, fragment);
  if (!(workspace.state.exclusive && strip.hasAttribute("data-titlebar-tabs")))
    fragment.querySelectorAll<HTMLElement>(".tab-item.is-active").forEach((tab) => {
      tab.dataset.ear = "";
    });
  strip.replaceChildren(fragment);
  scrollArea.scrollLeft = scrollLeft;
  shareTabStripLayout(scrollArea);
  const current =
    strip.hasAttribute("data-titlebar-tabs") && strip.scrollWidth > strip.clientWidth + 1
      ? strip.querySelector<HTMLElement>("[data-tab-id][aria-current]")
      : null;
  if (current) {
    const edge = strip.getBoundingClientRect(),
      at = current.getBoundingClientRect();
    if (at.left < edge.left) strip.scrollLeft -= edge.left - at.left;
    else if (at.right > edge.right) strip.scrollLeft += at.right - edge.right;
  }
  if (strip.hasAttribute("data-titlebar-tabs")) workspace.watchTitlebar(strip);
  else workspace.tabShareObserver.observe(strip);
  if (previousActive !== pane.activeTabId)
    requestAnimationFrame(() =>
      scrollTabIntoStripView(strip.querySelector<HTMLElement>("[data-tab-id][aria-current]")!),
    );
}

function handlePaneStripClick(
  workspace: StripWorkspace,
  actions: {
    activate(paneId: string, tabId?: string): void;
    focusActiveTab(): void;
    openHome(paneId: string): void;
  },
  paneId: string,
  event: MouseEvent,
) {
  const { activate, focusActiveTab, openHome } = actions;
  const target = event.target as HTMLElement;
  const focusPane = target.closest<HTMLElement>("[data-focus-pane]");
  if (focusPane) return activate(focusPane.dataset.focusPane!), true;
  if (target.closest<HTMLElement>("[data-solo-chip]")) {
    workspace.menus.toggleSolo();
    workspace.panes.apply();
    workspace.panes.persist();
    focusActiveTab();
    return true;
  }
  if (!paneId) return;
  const all = target.closest<HTMLElement>("[data-tab-all]");
  if (all) return workspace.menus.openAllTabs(paneId, all), true;
  const add = target.closest<HTMLElement>("[data-tab-add]");
  if (add) return workspace.menus.openPlusMenu(paneId, add), true;
  if (target.closest<HTMLElement>("[data-cover-close]")) {
    event.preventDefault();
    workspace.places.closeCover();
    focusActiveTab();
    return true;
  }
  const close = target.closest<HTMLElement>("[data-tab-close]");
  if (close) {
    event.preventDefault();
    workspace.places.closeTabBack(paneId, close.dataset.tabClose);
    focusActiveTab();
    return true;
  }
  if (target.closest<HTMLElement>("[data-tab-home]")) return openHome(paneId), true;
  const toggle = target.closest<HTMLElement>("[data-tab-group-toggle]");
  if (toggle) {
    const strip = toggle.closest<HTMLElement>(".tab-strip");
    workspace.ops.toggleGroup(workspace.state, paneId, toggle.dataset.tabGroupToggle!);
    workspace.panes.apply();
    workspace.panes.persist();
    strip
      ?.querySelector<HTMLElement>('[data-tab-group-toggle="' + CSS.escape(toggle.dataset.tabGroupToggle!) + '"]')
      ?.focus({ preventScroll: true });
    return true;
  }
  const pluginTab = target.closest<HTMLElement>('[data-tab-kind="plugin"]');
  if (pluginTab) {
    const pane = workspace.panes.paneById(paneId);
    if (!pane) return true;
    if (
      workspace.ops.shownPlugin(pane) === pluginTab.dataset.plugin &&
      !pane.activeTabId &&
      workspace.state.focusedPaneId === paneId &&
      !workspace.state.exclusive
    ) {
      workspace.plugins.resetPluginPage(pane.viewPlugin!);
      void workspace.host.prepareSurface?.(workspace.plugins.findTopLevelSurface(pluginTab.dataset.plugin!), "open");
      return true;
    }
    workspace.state.focusedPaneId = paneId;
    const railButton = document.querySelector<HTMLElement>(
      '[data-plugin-strip] [data-work-surface-open="' + CSS.escape(pluginTab.dataset.plugin!) + '"]',
    );
    if (railButton && workspace.ops.shownPlugin(pane) !== pluginTab.dataset.plugin)
      workspace.host.openEntry?.(pluginTab.dataset.plugin!, railButton);
    else activate(paneId, pluginTab.dataset.tabId);
    focusActiveTab();
    return true;
  }
  const tab = target.closest<HTMLElement>("[data-tab-id]");
  if (tab) {
    const pane = workspace.panes.paneById(paneId);
    const switching = pane?.activeTabId !== tab.dataset.tabId ||
      workspace.state.focusedPaneId !== paneId || workspace.state.exclusive;
    if (switching) activate(paneId, tab.dataset.tabId);
    focusActiveTab();
    // A pointer returning to an object can resume the editor its own frame remembers.
    // Arrow keys and keyboard activation stay on the strip for further navigation.
    if (event.detail && switching && tab.dataset.tabKind === "item" && pane?.activeTabId === tab.dataset.tabId)
      workspace.panes.focusedRoot?.dispatchEvent(new Event("molis-work:focus-object"));
    return true;
  }
  return false;
}

function handlePaneStripKey(
  workspace: StripWorkspace,
  actions: {
    activate(paneId: string, tabId?: string): void;
    focusActiveTab(): void;
    openHome(paneId: string): void;
  },
  paneId: string,
  event: KeyboardEvent,
) {
  if (!paneId || (event.target as HTMLElement).closest<HTMLElement>("[data-tab-close], [data-tab-group-toggle]"))
    return;
  const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id], [data-tab-home]");
  if (!tab) return;
  const strip = tab.closest<HTMLElement>(".tab-strip")!;
  const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab-id], [data-tab-home]")].filter(
    (node) => node.getClientRects().length,
  );
  const index = tabs.indexOf(tab);
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    event.preventDefault();
    if (tab.dataset.tabId) workspace.menus.openTabMenu(paneId, tab, tab.dataset.tabId);
    return;
  }
  if (event.key === "Delete") {
    event.preventDefault();
    if (!tab.dataset.tabId) return;
    workspace.places.closeTabBack(paneId, tab.dataset.tabId);
    actions.focusActiveTab();
    return;
  }
  const target =
    event.key === "ArrowRight"
      ? tabs[(index + 1) % tabs.length]
      : event.key === "ArrowLeft"
        ? tabs[(index - 1 + tabs.length) % tabs.length]
        : event.key === "Home"
          ? tabs[0]
          : event.key === "End"
            ? tabs[tabs.length - 1]
            : event.key === "Enter" || event.key === " "
              ? tab
              : null;
  if (!target) return;
  event.preventDefault();
  if (target.dataset.tabId) actions.activate(paneId, target.dataset.tabId);
  else actions.openHome(paneId);
  actions.focusActiveTab();
}

/** The tab strip of a pane: markup, labels and glyphs, sharing the width, scrolling a tab into view, drawing the strip, choosing a tab, and the strip's keys and clicks. */
export function createStrip(workspace: StripWorkspace) {
  const activate = (paneId: string, tabId?: string) => {
    if (tabId) workspace.ops.activate(workspace.state, paneId, tabId);
    else {
      if (!workspace.panes.paneById(paneId)) return;
      workspace.state.focusedPaneId = paneId;
    }
    workspace.panes.apply();
    workspace.panes.persist();
  };
  const focusActiveTab = () => {
    const selected = (
      workspace.titlebarStrip && !workspace.titlebarStrip.hidden
        ? workspace.titlebarStrip
        : workspace.panesEl.querySelector<HTMLElement>(
            '[data-tab-pane="' + workspace.state.focusedPaneId + '"] [data-tab-strip]',
          )
    )?.querySelector<HTMLElement>('.tab-item-trigger[aria-selected="true"]');
    if (selected) {
      selected.focus({ preventScroll: true });
      scrollTabIntoStripView(selected.closest<HTMLElement>(".tab-item")!);
    }
  };
  const openHome = (paneId: string) => {
    workspace.state.focusedPaneId = paneId;
    workspace.host.openEntry?.("home");
  };
  const actions = { activate, focusActiveTab, openHome };
  const setWindowTitle = (tab: Tab) => {
    document.title = titleOf(workspace, tab) + " · Molis Work";
  };
  return {
    renderStrip: (pane: Pane, strip: HTMLElement) => renderPaneStrip(workspace, pane, strip),
    paneMarkup: () =>
      '<nav class="tab-strip" data-tab-strip></nav><div class="tab-pane-body" data-tab-pane-body></div>',
    stripButton: makeStripButton,
    tabLabel: (tab: NamedTab) => titleOf(workspace, tab),
    setWindowTitle,
    updateTitle(tab: Tab) {
      if (!workspace.state.exclusive && workspace.ops.activeTab(workspace.state) === tab) setWindowTitle(tab);
      const selector = '[data-tab-id="' + CSS.escape(tab.id) + '"]';
      const node =
        workspace.titlebarStrip?.querySelector<HTMLElement>(selector) ||
        workspace.panesEl.querySelector<HTMLElement>("[data-tab-strip] " + selector);
      if (!node) return;
      labelTab(node, titleOf(workspace, tab));
      shareTabStripLayout(node.closest<HTMLElement>("[data-tab-scroll]")!);
    },
    focusActiveTab,
    markFocus() {
      const strips = [
        workspace.titlebarStrip,
        ...workspace.panesEl.querySelectorAll<HTMLElement>("[data-tab-pane] > [data-tab-strip]"),
      ].filter(Boolean);
      strips.forEach((node) =>
        node!.toggleAttribute(
          "data-unfocused",
          workspace.column === "side" ||
            (node !== workspace.titlebarStrip &&
              node!.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane !== workspace.state.focusedPaneId),
        ),
      );
    },
    activate,
    shareTabStrip: shareTabStripLayout,
    scrollTabIntoStrip: scrollTabIntoStripView,
    appendTab: (parent: HTMLElement, pane: Pane, tab: Tab) => appendStripTab(workspace, parent, pane, tab),
    iconMarkup: (plugin: string) =>
      '<svg class="tab-item-icon" aria-hidden="true"><use href="#icon-' + workspace.iconOf(plugin) + '"></use></svg>',
    handleStripClick: (paneId: string, event: MouseEvent) => handlePaneStripClick(workspace, actions, paneId, event),
    handleStripKey: (paneId: string, event: KeyboardEvent) => handlePaneStripKey(workspace, actions, paneId, event),
  };
}

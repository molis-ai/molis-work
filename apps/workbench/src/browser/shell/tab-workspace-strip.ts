import type { Pane, Tab } from "./tabs.js";
import { tabShareWidth, tabShareMin, tabScrollAllotment } from "../../tab-strip-share.js";
import { TAB_SHARE_MAX, TAB_SHARE_MIN } from "../../tab-strip-share.js";
import type { Workspace } from "./tab-workspace.js";

/** The tab strip of a pane: markup, labels and glyphs, sharing the width, scrolling a tab into view, drawing the strip, choosing a tab, and the strip's keys and clicks. */

export function createStrip(
  workspace: Pick<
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
  >,
) {
  const paneMarkup = () =>
    '<nav class="tab-strip" data-tab-strip></nav><div class="tab-pane-body" data-tab-pane-body></div><button type="button" class="tab-pane-close" data-tab-pane-close aria-label="' +
    globalThis.t.text("workbench.tab-workspace-strip.close-pane") +
    '"><svg aria-hidden="true"><use href="#icon-x"></use></svg></button><div class="tab-drop-edges" data-tab-edges><button type="button" data-tab-edge="left" aria-label="' +
    globalThis.t.text("workbench.tab-workspace-strip.split-left") +
    '"></button><button type="button" data-tab-edge="right" aria-label="' +
    globalThis.t.text("workbench.tab-workspace-strip.split-right") +
    '"></button><button type="button" data-tab-edge="top" aria-label="' +
    globalThis.t.text("workbench.tab-workspace-strip.split-up") +
    '"></button><button type="button" data-tab-edge="bottom" aria-label="' +
    globalThis.t.text("workbench.tab-workspace-strip.split-down") +
    '"></button></div>';
  /** One of the strip's text buttons (workbench-navigation.ts .tab-strip-button): a glyph and its words. */
  const stripButton = (kind: string, glyph: string, words: string, data: Record<string, string>) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tab-strip-button " + kind;
    Object.assign(button.dataset, data);
    button.innerHTML = '<svg aria-hidden="true"><use href="#icon-' + glyph + '"></use></svg><span></span>';
    button.querySelector("span")!.textContent = words;
    return button;
  };
  const tabLabel = (tab: Pick<Tab, "title"> & { kind?: string; plugin?: string }) =>
    tab.kind === "plugin" ? workspace.ops.pluginTitle(tab.plugin!) : tab.title;
  const iconMarkup = (plugin: string) =>
    '<svg class="tab-item-icon" aria-hidden="true"><use href="#icon-' + workspace.iconOf(plugin) + '"></use></svg>';
  const appendTab = (parent: HTMLElement, pane: Pane, tab: Tab) => {
    const selected = tab.id === pane.activeTabId || workspace.pluginGroups.shows(pane, tab),
      label = tabLabel(tab);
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
    button.draggable = true;
    button.title = label;
    if (selected) button.setAttribute("aria-current", "page");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.role = "tab";
    trigger.className = "tab-item-trigger";
    trigger.tabIndex = selected ? 0 : -1;
    trigger.ariaLabel = label;
    trigger.setAttribute("aria-selected", String(selected));
    // What is wrong with a tab says so on the tab and keeps it where it is (design README, shared part 7): its plugin was taken
    // out of the project (S1 keeps it, the group greys), its record is gone (struck through), or its plugin did not start (amber).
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
    if (mark)
      button.title = trigger.ariaLabel =
        label +
        " · " +
        (mark === "removed"
          ? globalThis.t.text("workbench.tab-workspace-strip.removed")
          : mark === "gone"
            ? globalThis.t.text("workbench.tab-workspace-strip.one-no-longer-here")
            : globalThis.t.text("workbench.tab-workspace-strip.didn-t-start"));
    const name = document.createElement("span");
    name.textContent = label;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-item-close";
    close.dataset.tabClose = tab.id;
    // A plugin tab closes its whole group.
    const closeWords = globalThis.t.text(
      tab.kind === "plugin" ? "workbench.tab-workspace-strip.close-tab-group" : "workbench.tab-workspace-strip.close-tab",
    );
    close.ariaLabel = closeWords;
    close.title = closeWords + "·" + label;
    close.tabIndex = selected ? 0 : -1;
    close.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
    // A system view's owner says its glyph where it registers (`data-system-view-icon`); without one it is the platform's own.
    const systemIcon =
      tab.kind === "system"
        ? document.querySelector<HTMLElement>('[data-system-view-owner="' + CSS.escape(tab.owner!) + '"]')?.dataset.systemViewIcon ||
          "sparkles"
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
          ? '<svg class="tab-item-icon" aria-hidden="true"><use href="#icon-' + systemIcon.replace(/[^a-z-]/g, "") + '"></use></svg>'
          : iconMarkup(tab.plugin);
    }
    name.className = "tab-item-name";
    trigger.append(name);
    if (mark === "failed") trigger.insertAdjacentHTML("beforeend", '<span class="nav-warn-dot" aria-hidden="true"></span>');
    button.append(trigger);
    if (!tab.pinned) {
      button.append(close);
      trigger.setAttribute("aria-keyshortcuts", "Delete");
    } // a tab not chosen keeps its close out of the tab order; Delete is its key
    parent.append(button);
  };
  const tabHugWidth = (node: HTMLElement) => {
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
  };
  const shareTabStrip = (scroll: HTMLElement, settled = false) => {
    if (!scroll) return;
    const strip = scroll.parentElement;
    if (!strip || strip.clientWidth < 1) return;
    const prevStripWidth = strip.clientWidth;
    // Scroll padding aligns a clipped active tab; it is not reserved content
    // for the next layout. Reusing it can alternate between sharing and hug.
    const scrollPad = scroll.querySelector<HTMLElement>("[data-tab-scroll-pad]");
    if (scrollPad) scrollPad.style.width = "0px";
    // Plugin tabs keep their names; the item tabs share what is left.
    const flexTabs = [...scroll.querySelectorAll<HTMLElement>('.tab-item:not([data-pinned]):not([data-tab-kind="plugin"])')].filter(
      (tab) => !tab.closest<HTMLElement>('.tab-group[data-collapsed="true"], .is-tab-drag-source'),
    );
    const slot = scroll.querySelector<HTMLElement>("[data-tab-reorder-slot]:not([data-tab-slot-leaving], .is-group)");
    const flexNodes = slot ? flexTabs.concat(slot) : flexTabs;
    const clearShare = () => {
      scroll.style.removeProperty("--tab-share-width");
      scroll.style.removeProperty("width");
    };
    const flexSet = new Set(flexNodes);
    const gapOf = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).gap) || 0;
    // The room the scroll box keeps at its ends (where a current tab's corners meet the sheet) is not the tabs' to share.
    const scrollBox = getComputedStyle(scroll);
    let reserved = Number.parseFloat(scrollBox.paddingLeft) + Number.parseFloat(scrollBox.paddingRight) || 0;
    // A closing slot and the dragged tab's old place are on their way to nothing; they take no room.
    const gone = (el: Element) => el.hasAttribute?.("data-tab-slot-leaving") || el.classList?.contains("is-tab-drag-source");
    // Nor does a tab or a group that is not drawn (a narrow window draws only the current tab).
    const drawn = (el: HTMLElement) => !el.matches(".tab-group,.tab-item") || el.getClientRects().length > 0;
    const scrollKids = [...scroll.children].filter((child) => !gone(child) && drawn(child as HTMLElement));
    reserved += gapOf(scroll) * Math.max(0, scrollKids.length - 1);
    for (const child of scrollKids) {
      if (flexSet.has(child as HTMLElement)) continue;
      if (child.classList?.contains("tab-group")) {
        const label = child.querySelector<HTMLElement>(":scope > .tab-group-label");
        if (label) reserved += label.getBoundingClientRect().width;
        reserved +=
          (Number.parseFloat(getComputedStyle(child).paddingLeft) || 0) + (Number.parseFloat(getComputedStyle(child).paddingRight) || 0);
        const pages = child.querySelector<HTMLElement>(".tab-group-pages") || child;
        const kids = [...pages.children].filter(
          (el) =>
            (el.classList.contains("tab-item") || el.classList.contains("tab-group-sep") || el.hasAttribute("data-tab-reorder-slot")) &&
            !gone(el) &&
            el.getClientRects().length,
        );
        reserved += gapOf(pages as HTMLElement) * Math.max(0, kids.length - 1);
        for (const kid of kids) {
          if (flexSet.has(kid as HTMLElement)) continue;
          const box = getComputedStyle(kid);
          reserved +=
            kid.getBoundingClientRect().width + (Number.parseFloat(box.marginLeft) || 0) + (Number.parseFloat(box.marginRight) || 0);
        }
        continue;
      }
      reserved += child.getBoundingClientRect().width;
    }
    // 全部标签 takes room only while the tabs, at their narrowest, still do not fit (a phone always shows it, by CSS).
    const all = strip.querySelector<HTMLElement>(":scope > [data-tab-all]");
    const phone = window.matchMedia("(max-width: 760px)").matches;
    const min = tabShareMin(window.matchMedia("(max-width: 760px), (pointer: coarse)").matches),
      hugs = flexNodes.map(tabHugWidth);
    const stripStyle = getComputedStyle(strip);
    const innerWidth =
      strip.clientWidth - (Number.parseFloat(stripStyle.paddingLeft) || 0) - (Number.parseFloat(stripStyle.paddingRight) || 0);
    let chrome = 0;
    const allot = () => {
      let siblingChrome = 0;
      const stripKids = [...strip.children].filter((child) => child === scroll || child.getClientRects().length);
      for (const child of stripKids) {
        if (child === scroll) continue;
        if (child.classList.contains("tab-strip-spacer")) {
          siblingChrome += Number.parseFloat(getComputedStyle(child).minWidth) || 0;
          continue;
        }
        // With its own margins: a cover's chip and the divider after it stand 12px apart from the tabs, which the tabs do not get.
        const box = getComputedStyle(child);
        siblingChrome +=
          child.getBoundingClientRect().width + (Number.parseFloat(box.marginLeft) || 0) + (Number.parseFloat(box.marginRight) || 0);
      }
      chrome = siblingChrome + gapOf(strip) * Math.max(0, stripKids.length - 1);
      return tabScrollAllotment(innerWidth, siblingChrome, gapOf(strip), stripKids.length);
    };
    // On a phone the titlebar's row scrolls when it cannot hold it all (workbench-navigation.ts); its edges fade like other scrollers.
    if (strip.hasAttribute("data-titlebar-tabs")) strip.toggleAttribute("data-overflow-fade", phone);
    if (all) all.hidden = !phone;
    let allotted = allot();
    const floor = hugs.reduce((sum, hug) => sum + Math.min(hug, min), 0);
    if (all && !phone && scrollKids.some((el) => el.matches(".tab-group,.tab-item")) && reserved + floor > allotted + 0.5) {
      all.hidden = false;
      allotted = allot();
    }
    // The titlebar's strip is as wide as its tabs want (＋ follows them). Its box takes that from here, not from its content, so
    // sharing the widths below cannot move the box it was measured in. Measured after the all-tabs button settles, using exact non-scroll chrome
    // so a cover chip arriving in a narrow strip gets its full width on the first pass.
    let hugChanged = false;
    if (strip.hasAttribute("data-titlebar-tabs")) {
      const lacking = [...strip.querySelectorAll<HTMLElement>(":scope > .tab-view-chip > span")].reduce(
        (sum, name) => sum + Math.max(0, name.scrollWidth - name.clientWidth),
        0,
      );
      const around = reserved + chrome + (strip.clientWidth - innerWidth) + 1 + lacking;
      const sizes: Record<string, number> = { "--tabs-hug": hugs.reduce((sum, hug) => sum + hug, 0), "--tabs-floor": floor };
      for (const name in sizes) {
        const value = Math.ceil(around + sizes[name]) + "px";
        if (strip.style.getPropertyValue(name) !== value) {
          strip.style.setProperty(name, value);
          hugChanged = true;
        }
      }
    }
    // Expanding --tabs-hug (e.g. phone cover → desktop) widens the strip synchronously; re-measure allotted before writing scroll.style.width.
    if (hugChanged && !settled && strip.clientWidth !== prevStripWidth) return shareTabStrip(scroll, true);
    const share = tabShareWidth(allotted - reserved, hugs, min);
    if (share == null) {
      if (!(scroll.style.getPropertyValue("--tab-share-width") || scroll.style.width)) return;
      clearShare();
      return;
    }
    const next = share + "px";
    const nextWidth = allotted + "px";
    if (scroll.style.getPropertyValue("--tab-share-width") === next && scroll.style.width === nextWidth) return;
    scroll.style.setProperty("--tab-share-width", next);
    scroll.style.width = nextWidth;
  };
  const scrollTabIntoStrip = (tab: HTMLElement) => {
    const scroller =
      tab?.closest<HTMLElement>("[data-tab-scroll]") ||
      tab?.closest<HTMLElement>(".tab-strip")?.querySelector<HTMLElement>("[data-tab-scroll]");
    if (!tab || !scroller) return;
    const pad = scroller.querySelector<HTMLElement>("[data-tab-scroll-pad]");
    if (pad) pad.style.width = "0px";
    const railBox = () => scroller.getBoundingClientRect();
    if (tab.getBoundingClientRect().width < 1 || railBox().width < 1) return;
    const alignActive = () => {
      const rail = railBox();
      const box = tab.getBoundingClientRect();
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
        const sliver = Math.max(1, hang.right - rail.left);
        const before = scroller.scrollLeft;
        scroller.scrollLeft += sliver;
        if (pad && scroller.scrollLeft < before + sliver - 1) {
          pad.style.width = (Number.parseFloat(pad.style.width) || 0) + sliver + "px";
          scroller.scrollLeft += sliver;
        }
      }
      alignActive();
    }
  };
  const renderStrip = (pane: Pane, strip: HTMLElement) => {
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
    // The project's home is the first tab of the first pane, there for good: it has no × and does not move (decision 101).
    if (workspace.ops.paneNumber(workspace.state, pane.id) === 1) scrollArea.append(homeTab(pane));
    for (let index = 0; index < pane.tabs.length; ) {
      const tab = pane.tabs[index];
      if (tab.pinned) {
        const wrap = document.createElement("div");
        wrap.className = "tab-group";
        wrap.dataset.pinnedGroup = "true";
        const pages = document.createElement("div");
        pages.className = "tab-group-pages";
        while (index < pane.tabs.length && pane.tabs[index].pinned) {
          appendTab(pages, pane, pane.tabs[index]);
          index += 1;
        }
        wrap.append(pages);
        scrollArea.append(wrap);
        continue;
      }
      if (tab.groupId) {
        const group = (pane.groups || []).find((candidate) => candidate.id === tab.groupId);
        const wrap = document.createElement("div");
        wrap.className = "tab-group";
        wrap.dataset.tabGroup = tab.groupId;
        wrap.dataset.active = String(pane.tabs.some((candidate) => candidate.groupId === tab.groupId && candidate.id === pane.activeTabId));
        wrap.style.setProperty("--group-color", workspace.GROUP_COLOR[group?.color!] || workspace.GROUP_COLOR.grey);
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
            : globalThis.t.text("workbench.tab-workspace-strip.collapse-tab-group")) + (group?.title ? " · " + group.title : "");
        label.title = title;
        label.setAttribute("aria-label", title);
        label.setAttribute("aria-expanded", String(!group?.collapsed));
        wrap.append(label);
        const pages = document.createElement("div");
        pages.className = "tab-group-pages";
        while (index < pane.tabs.length && pane.tabs[index].groupId === tab.groupId) {
          appendTab(pages, pane, pane.tabs[index]);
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
      appendTab(scrollArea, pane, tab);
      index += 1;
    }
    if (workspace.state.exclusive && strip === workspace.titlebarStrip) {
      // Market and settings cover the panes: a tab like the others, after them, with its glyph, its whole name and its close
      // (specs/screen-polish §3 方案 C, POLISH-06), in the titlebar's strip so the way out stays in sight over split panes too.
      // It is the current one while it shows; the tabs beneath wait, one click away.
      const cover = document.createElement("span");
      cover.className = "tab-view-chip is-exclusive";
      cover.setAttribute("aria-current", "page");
      cover.dataset.coverChip = workspace.state.exclusive;
      const glyph = workspace.places.coverGlyph(workspace.state.exclusive);
      if (glyph) cover.append(glyph);
      const label = document.createElement("span");
      label.textContent = workspace.places.coverLabel(workspace.state.exclusive);
      cover.append(label);
      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-view-chip-close";
      close.dataset.coverClose = "";
      close.title = globalThis.t.text("common.control.close") + " · " + workspace.places.coverLabel(workspace.state.exclusive) + " (Esc)";
      close.setAttribute(
        "aria-label",
        globalThis.t.text("common.control.close") + " " + workspace.places.coverLabel(workspace.state.exclusive),
      );
      close.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
      cover.append(close);
      scrollArea.after(cover);
    }
    const pad = document.createElement("span");
    pad.dataset.tabScrollPad = "";
    pad.setAttribute("aria-hidden", "true");
    scrollArea.append(pad);
    // What stays at the visible end of the strip, never scrolled away (07-1 S3, scheme A): the way back after a group closed,
    // the way out of 独看, and 全部标签, which appears once the tabs no longer fit (shareTabStrip says when; a phone always shows it).
    const undo = workspace.pluginGroups.undoChip(pane.id);
    if (undo) fragment.append(undo);
    if (workspace.state.solo?.paneId === pane.id)
      fragment.append(
        stripButton("tab-solo-chip", "maximize", globalThis.t.text("workbench.tab-workspace-strip.one-pane-show-all"), { soloChip: "" }),
      );
    const all = stripButton("tab-all-button", "rows", globalThis.t.text("workbench.tab-workspace-strip.all-tabs"), { tabAll: pane.id });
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
    fragment.append(all);
    // A pane of its own with nothing in it says how to fill it; the titlebar's strip over the project home says nothing.
    if (!pane.tabs.length && !strip.hasAttribute("data-titlebar-tabs")) {
      const empty = document.createElement("p");
      empty.className = "tab-pane-empty-hint";
      empty.textContent = globalThis.t.text("workbench.tab-workspace-strip.switch-plugin-below-drag-tab-here");
      scrollArea.append(empty);
    }
    if (strip.hasAttribute("data-titlebar-tabs")) {
      const spacer = document.createElement("div");
      spacer.className = "tab-strip-spacer";
      spacer.setAttribute("aria-hidden", "true");
      if (document.documentElement.dataset.nativeDesktop === "true") {
        spacer.dataset.tauriDragRegion = "";
      }
      fragment.append(spacer);
    }
    const add = document.createElement("button");
    add.type = "button";
    add.className = "tab-add-button";
    add.dataset.tabAdd = pane.id;
    add.setAttribute("aria-label", globalThis.t.text("common.control.open"));
    add.title = globalThis.t.text("common.control.open");
    add.setAttribute("aria-haspopup", "menu");
    add.setAttribute("aria-expanded", "false");
    add.innerHTML = '<svg aria-hidden="true"><use href="#icon-plus"></use></svg>';
    fragment.append(add);
    // The current tab is the ear on its sheet, and the sheet's styles read this one mark (styles/top-strip.ts). Under a cover the
    // cover's own tab is the current piece of the top strip, so no tab there is an ear.
    if (!(workspace.state.exclusive && strip.hasAttribute("data-titlebar-tabs")))
      fragment.querySelectorAll<HTMLElement>(".tab-item.is-active").forEach((tab) => {
        tab.dataset.ear = "";
      });
    strip.replaceChildren(fragment);
    scrollArea.scrollLeft = scrollLeft;
    shareTabStrip(scrollArea);
    // A phone's row that scrolls (the undo chip came in) keeps the current tab in view.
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
      requestAnimationFrame(() => {
        scrollTabIntoStrip(strip.querySelector<HTMLElement>("[data-tab-id][aria-current]")!);
      });
  };
  const homeTab = (pane: Pane) => {
    const tab = document.createElement("div"),
      on = !workspace.state.exclusive && workspace.ops.shownPlugin(pane) === "home";
    tab.className = "tab-item tab-home";
    tab.dataset.tabHome = pane.id;
    if (on) {
      tab.classList.add("is-active");
      tab.setAttribute("aria-current", "page");
    }
    const name = globalThis.t.text("workbench.immersive-navigation.project-home");
    tab.innerHTML = '<button class="tab-item-trigger" type="button"><svg class="tab-item-icon" aria-hidden="true"><use href="#icon-home"></use></svg><span class="tab-item-name"></span></button>';
    tab.querySelector<HTMLElement>(".tab-item-name")!.textContent = tab.title = name;
    return tab;
  };
  const activate = (paneId: string, tabId?: string) => {
    if (tabId) workspace.ops.activate(workspace.state, paneId, tabId);
    else {
      if (!workspace.panes.paneById(paneId)) return;
      workspace.state.focusedPaneId = paneId;
    }
    workspace.panes.apply();
    workspace.panes.persist();
  };
  /** The focused column's current tab is paper and lifted; another column's keeps only its place (design README, shared part 5). */
  const markFocus = () => {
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
  };
  const focusActiveTab = () => {
    const selected = (
      workspace.titlebarStrip && !workspace.titlebarStrip.hidden
        ? workspace.titlebarStrip
        : workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + workspace.state.focusedPaneId + '"] [data-tab-strip]')
    )?.querySelector<HTMLElement>('.tab-item-trigger[aria-selected="true"]');
    if (selected) {
      selected.focus({ preventScroll: true });
      scrollTabIntoStrip(selected.closest<HTMLElement>("[data-tab-id]")!);
      return;
    }
  };
  const handleStripKey = (paneId: string, event: KeyboardEvent) => {
    if (!paneId || (event.target as HTMLElement).closest<HTMLElement>("[data-tab-close], [data-tab-group-toggle], [data-tab-pane-close]"))
      return;
    const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]");
    if (!tab) return;
    const strip = tab.closest<HTMLElement>(".tab-strip")!;
    const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab-id]")].filter((node) => node.getClientRects().length);
    const index = tabs.indexOf(tab);
    let target = null;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      workspace.menus.openTabMenu(paneId, tab, tab.dataset.tabId);
      return;
    }
    if (event.key === "ArrowRight") target = tabs[(index + 1) % tabs.length];
    if (event.key === "ArrowLeft") target = tabs[(index - 1 + tabs.length) % tabs.length];
    if (event.key === "Home") target = tabs[0];
    if (event.key === "End") target = tabs[tabs.length - 1];
    if (event.key === "Enter" || event.key === " ") target = tab;
    if (event.key === "Delete") {
      event.preventDefault();
      workspace.places.closeTabBack(paneId, tab.dataset.tabId);
      focusActiveTab();
    } else if (target) {
      event.preventDefault();
      activate(paneId, target.dataset.tabId);
      focusActiveTab();
    }
  };
  const handleStripClick = (paneId: string, event: MouseEvent) => {
    const focusPane = (event.target as HTMLElement).closest<HTMLElement>("[data-focus-pane]");
    if (focusPane) {
      activate(focusPane.dataset.focusPane!);
      return true;
    }
    if ((event.target as HTMLElement).closest<HTMLElement>("[data-solo-chip]")) {
      workspace.menus.toggleSolo();
      workspace.panes.apply();
      workspace.panes.persist();
      focusActiveTab();
      return true;
    }
    if (!paneId) return;
    const all = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-all]");
    if (all) {
      workspace.menus.openAllTabs(paneId, all);
      return true;
    }
    const add = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-add]");
    if (add) {
      workspace.menus.openPlusMenu(paneId, add);
      return true;
    }
    if ((event.target as HTMLElement).closest<HTMLElement>("[data-cover-close]")) {
      event.preventDefault();
      workspace.places.closeCover();
      focusActiveTab();
      return true;
    }
    const close = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-close]");
    if (close) {
      event.preventDefault();
      workspace.places.closeTabBack(paneId, close.dataset.tabClose);
      focusActiveTab();
      return true;
    }
    if ((event.target as HTMLElement).closest<HTMLElement>("[data-tab-home]")) {
      workspace.state.focusedPaneId = paneId;
      workspace.host.openEntry?.("home");
      return true;
    }
    const toggle = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-group-toggle]");
    if (toggle) {
      const strip = toggle.closest<HTMLElement>(".tab-strip");
      workspace.ops.toggleGroup(workspace.state, paneId, toggle.dataset.tabGroupToggle!);
      workspace.panes.apply();
      workspace.panes.persist();
      const label = strip?.querySelector<HTMLElement>('[data-tab-group-toggle="' + CSS.escape(toggle.dataset.tabGroupToggle!) + '"]');
      label?.focus({ preventScroll: true });
      return true;
    }
    const pluginTab = (event.target as HTMLElement).closest<HTMLElement>('[data-tab-kind="plugin"]');
    if (pluginTab) {
      const pane = workspace.panes.paneById(paneId);
      if (!pane) return true;
      // Already on the plugin's page: its tab goes back to the page's list.
      if (
        workspace.ops.shownPlugin(pane) === pluginTab.dataset.plugin &&
        !pane.activeTabId &&
        workspace.state.focusedPaneId === paneId &&
        !workspace.state.exclusive
      ) {
        workspace.plugins.resetPluginPage(pane.viewPlugin!);
        workspace.host.prepareSurface?.(workspace.plugins.findTopLevelSurface(pluginTab.dataset.plugin), "open");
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
    const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]");
    if (tab) {
      const pane = workspace.panes.paneById(paneId);
      const alreadyActive = pane?.activeTabId === tab.dataset.tabId && workspace.state.focusedPaneId === paneId;
      if (!alreadyActive || workspace.state.exclusive) {
        activate(paneId, tab.dataset.tabId);
      }
      focusActiveTab();
      return true;
    }
    return false;
  };
  return {
    renderStrip,
    paneMarkup,
    stripButton,
    tabLabel,
    focusActiveTab,
    markFocus,
    activate,
    shareTabStrip,
    scrollTabIntoStrip,
    appendTab,
    iconMarkup,
    handleStripClick,
    handleStripKey,
  };
}

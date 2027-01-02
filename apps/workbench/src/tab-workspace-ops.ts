// @ts-nocheck
import {
  TAB_GROUP_COLORS, activateTab, activeTab, addTabToGroup, addTabToNewGroup, closeGroup, closePane, closeTab,
  countTabs, createWorkspace, focusedPane, landAtProjectRoot, moveTab, normalizeLayout, openBeside, openInPane,
  openItem, openPlugin, readView, removeTabFromGroup, setExclusive, setGroupColor, setGroupTitle, shownPlugin,
  splitPane, tabKey, tabUid, toggleGroup, togglePinned, ungroup, viewTab, writeView,
} from "./tab-workspace-core.js";

// Plugins name their tabs with their Manifest views' titles (the page passes `pluginTabTitles`); only the Host's own surfaces are named here.
const HOST_TITLE_KEYS = /* @__PURE__ */ Object.freeze({
  home: "workbench.immersive-navigation.project-home",
  characters: "workbench.characters.title",
  market: "workbench.tab-workspace.plugin-market",
});

/** Pure tab-workspace rules for additive tabs, user groups, and split panes. */
export function createTabWorkspaceOps(titles, pluginOfSurface = surface => surface) {
  const pluginTitle = (plugin) => {
    if (titles && titles[plugin]) return titles[plugin];
    if (typeof globalThis.t?.text === "function") {
      try { return globalThis.t.text(plugin in HOST_TITLE_KEYS ? HOST_TITLE_KEYS[plugin] : "workbench.immersive-shell.plugin"); } catch { /* bare unit tests run without a UI text provider: the id stands in */ }
    }
    return plugin;
  };
  return {
    GROUP_COLORS: TAB_GROUP_COLORS,
    pluginTitle,
    pluginOfSurface,
    tabKey,
    create: createWorkspace,
    openInPane,
    openPlugin,
    openItem,
    activate: activateTab,
    landAtProjectRoot,
    closeTab,
    togglePinned,
    closePane,
    splitPane,
    openBeside,
    moveTab,
    setExclusive,
    toggleGroup,
    addTabToNewGroup,
    addTabToGroup,
    removeTabFromGroup,
    ungroup,
    closeGroup,
    setGroupTitle,
    setGroupColor,
    normalizeLayout,
    focused: focusedPane,
    activeTab,
    viewTab,
    readView,
    writeView,
    shownPlugin,
    countTabs,
  };
}

/* Plugin tabs and their automatic groups, laid over the rules above (specs/plugin-tab-groups). */

/** A tab that belongs to its plugin's automatic group: a plugin or item tab that is neither pinned nor in a user group. */
export function isLoosePluginTab(tab) {
  return Boolean(tab) && (tab.kind === "plugin" || tab.kind === "item") && !tab.pinned && !tab.groupId;
}

/**
 * Settle one pane after any change: a plugin tab chosen means its page is shown, a pane keeps one plugin tab per plugin
 * (the first), a plugin page or a loose item without its plugin tab gets one, and each plugin's loose tabs sit together
 * at the plugin tab (or, without a loose one, at the first of them).
 */
export function settlePluginTabs(pane, newPluginTab, loose) {
  const active = pane.tabs.find((tab) => tab.id === pane.activeTabId);
  if (active?.kind === "plugin") { pane.viewPlugin = active.plugin; pane.activeTabId = null; }
  const heads = new Set();
  pane.tabs = pane.tabs.filter((tab) => tab.kind !== "plugin" || !heads.has(tab.plugin) && Boolean(heads.add(tab.plugin)));
  for (let index = 0; index < pane.tabs.length; index += 1) {
    const tab = pane.tabs[index];
    if (tab.kind === "item" && loose(tab) && !heads.has(tab.plugin)) { pane.tabs.splice(index, 0, newPluginTab(tab.plugin)); heads.add(tab.plugin); index += 1; }
  }
  if (pane.viewPlugin && !heads.has(pane.viewPlugin)) pane.tabs.push(newPluginTab(pane.viewPlugin));
  const members = new Map();
  pane.tabs.forEach((tab) => { if (loose(tab)) members.set(tab.plugin, [...(members.get(tab.plugin) || []), tab]); });
  const anchors = new Map([...members].map(([plugin, group]) => [plugin, (group.find((tab) => tab.kind === "plugin") || group[0]).id]));
  pane.tabs = pane.tabs.flatMap((tab) => {
    if (!loose(tab)) return [tab];
    if (anchors.get(tab.plugin) !== tab.id) return [];
    const group = members.get(tab.plugin);
    return group.filter((member) => member.kind === "plugin").concat(group.filter((member) => member.kind !== "plugin"));
  });
  return pane;
}

/** The tab-workspace rules with plugin tabs: every change is settled, and closing a plugin tab closes its group. */
export function withPluginGroups(base, settlePane, loose) {
  const pluginTab = (plugin) => ({ id: tabUid(), plugin, kind: "plugin", title: base.pluginTitle(plugin) });
  const settle = (state) => { (state.panes || []).forEach((pane) => settlePane(pane, pluginTab, loose)); return state; };
  const settled = (name) => (state, ...args) => { const result = base[name](state, ...args); settle(state); return result; };
  const paneOf = (state, paneId) => state.panes.find((pane) => pane.id === paneId);
  const ops = { ...base };
  for (const name of ["openItem", "activate", "landAtProjectRoot", "togglePinned", "closePane", "openBeside", "addTabToNewGroup",
    "addTabToGroup", "removeTabFromGroup", "ungroup", "normalizeLayout"]) ops[name] = settled(name);
  ops.create = () => settle(base.create());
  ops.openPlugin = (state, plugin) => {
    base.openPlugin(state, plugin);
    settle(state);
    return plugin === "home" ? null : base.focused(state).tabs.find((tab) => tab.kind === "plugin" && tab.plugin === plugin);
  };
  ops.isLoose = loose;
  ops.pluginGroup = (pane, plugin) => pane.tabs.filter((tab) => tab.plugin === plugin && loose(tab));
  ops.closePluginGroup = (state, paneId, plugin) => {
    const pane = paneOf(state, paneId);
    if (!pane) return null;
    const head = pane.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === plugin);
    const closing = head && !loose(head) ? [head] : ops.pluginGroup(pane, plugin);
    if (!closing.length && pane.viewPlugin !== plugin) return null;
    const shown = base.shownPlugin(pane) === plugin;
    const closed = { paneId, plugin, shown, activeTabId: pane.activeTabId, tabs: closing.map((tab) => ({ tab, index: pane.tabs.indexOf(tab) })) };
    const first = closing.length ? pane.tabs.indexOf(closing[0]) : pane.tabs.length;
    pane.tabs = pane.tabs.filter((tab) => !closing.includes(tab));
    if (pane.viewPlugin === plugin) pane.viewPlugin = null;
    if (shown) {
      const neighbor = pane.tabs[first] || pane.tabs[first - 1] || null;
      pane.activeTabId = neighbor?.id || null;
      if (neighbor?.kind === "item") pane.viewPlugin = neighbor.plugin;
    }
    base.normalizeLayout(state);
    settle(state);
    return closed;
  };
  ops.closeTab = (state, paneId, tabId) => {
    const tab = paneOf(state, paneId)?.tabs.find((candidate) => candidate.id === tabId);
    if (tab?.kind !== "plugin") return settled("closeTab")(state, paneId, tabId);
    ops.closePluginGroup(state, paneId, tab.plugin);
    return state;
  };
  /** A user group closed with a plugin tab in it closes that plugin's loose tabs too, instead of growing a new plugin tab. */
  ops.closeGroup = (state, paneId, groupId) => {
    const plugins = (paneOf(state, paneId)?.tabs || []).filter((tab) => tab.groupId === groupId && tab.kind === "plugin").map((tab) => tab.plugin);
    base.closeGroup(state, paneId, groupId);
    plugins.forEach((plugin) => ops.closePluginGroup(state, paneId, plugin));
    return settle(state);
  };
  /** Put a closed group back where it was; tabs that were opened again meanwhile are not doubled. */
  ops.reopenPluginGroup = (state, closed) => {
    const pane = paneOf(state, closed?.paneId) || base.focused(state);
    if (!pane) return state;
    const keys = new Set(pane.tabs.map(base.tabKey));
    closed.tabs.forEach(({ tab, index }) => {
      if (keys.has(base.tabKey(tab))) return;
      pane.tabs.splice(Math.min(index, pane.tabs.length), 0, tab);
    });
    if (closed.shown) {
      state.focusedPaneId = pane.id;
      state.exclusive = null;
      const active = pane.tabs.find((tab) => tab.id === closed.activeTabId);
      pane.viewPlugin = closed.plugin;
      pane.activeTabId = active?.id || null;
    }
    return settle(base.normalizeLayout(state));
  };
  /**
   * A plugin tab moved to another pane takes its loose tabs with it, and the pane it left stops showing that plugin. Where
   * that pane already has the plugin's tab, the group joins it: one plugin tab, and a record already open there is not doubled.
   */
  const relocate = (state, from, to, moving, followers, splitTargetId) => {
    if (!to || to === from) return;
    // Splitting carries the reading position. Dropping onto an existing strip still selects the dragged head.
    const selected = splitTargetId && followers.find(tab => tab.id === from.activeTabId);
    if (state.panes.includes(from)) {
      from.tabs = from.tabs.filter((tab) => !followers.includes(tab));
      if (from.viewPlugin === moving.plugin) { from.viewPlugin = null; if (!from.tabs.some((tab) => tab.id === from.activeTabId)) from.activeTabId = from.tabs[0]?.id || null; }
      if (!from.tabs.length && from.id !== splitTargetId) base.closePane(state, from.id);
    }
    const existing = to.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === moving.plugin && tab !== moving);
    let head = moving;
    if (existing) {
      const keys = new Set(to.tabs.map(base.tabKey));
      followers = followers.filter((tab) => !keys.has(base.tabKey(tab)));
      to.tabs = to.tabs.filter((tab) => tab !== moving);
      if (to.activeTabId === moving.id) to.activeTabId = existing.id;
      head = existing;
    }
    to.tabs.splice(to.tabs.findIndex((tab) => tab.id === head.id) + 1, 0, ...followers);
    if (selected && followers.includes(selected)) to.activeTabId = selected.id;
    base.normalizeLayout(state);
  };
  const movingGroup = (pane, tabId, carry) => {
    const moving = pane?.tabs.find((tab) => tab.id === tabId);
    if (moving?.kind !== "plugin" || !carry) return null;
    // A pinned or manually grouped plugin tab has left the automatic group.
    return { moving, followers: loose(moving) ? ops.pluginGroup(pane, moving.plugin).filter((tab) => tab !== moving) : [] };
  };
  ops.moveTab = (state, fromId, tabId, toId, beforeId, copy = false, targetGroupId = undefined) => {
    const from = paneOf(state, fromId), group = movingGroup(from, tabId, !copy && fromId !== toId);
    const tab = from?.tabs.find((candidate) => candidate.id === tabId), to = paneOf(state, toId);
    // A plugin tab is not doubled: copied where its plugin already has a tab, it shows that plugin's page there.
    const head = copy && tab?.kind === "plugin" && to?.tabs.find((candidate) => candidate.kind === "plugin" && candidate.plugin === tab.plugin);
    if (head) { to.activeTabId = head.id; state.focusedPaneId = to.id; return settle(state); }
    base.moveTab(state, fromId, tabId, toId, beforeId, copy, targetGroupId);
    if (group) relocate(state, from, paneOf(state, toId), group.moving, group.followers);
    return settle(state);
  };
  ops.splitPane = (state, paneId, edge, mode, sourcePaneId = paneId, sourceTabId = null) => {
    const from = paneOf(state, sourcePaneId), group = movingGroup(from, sourceTabId, mode === "move");
    const focused = base.focused(state);
    const view = !sourceTabId && !from?.activeTabId ? base.readView(state, sourcePaneId) : undefined;
    base.splitPane(state, paneId, edge, mode, sourcePaneId, sourceTabId);
    if (group) relocate(state, from, base.focused(state), group.moving, group.followers, paneId);
    settle(state);
    const next = base.focused(state);
    if (view !== undefined && next !== focused) base.writeView(state, next.id, view);
    return state;
  };
  ops.togglePluginGroup = (state, paneId, plugin) => {
    const head = paneOf(state, paneId)?.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === plugin);
    if (head) { if (head.collapsed) delete head.collapsed; else head.collapsed = true; }
    return state;
  };
  return ops;
}

// A mounted frame keeps its key as it navigates. Locate documents by what they show now.
const sidePaneMatch = (side, plugin, itemId) => side.blocks.find(block =>
  block.kind === "pane" && block.plugin === plugin && block.item === itemId,
);
const freeFrameKey = (side, key, id) => side.blocks.some(block => block.itemId === key) ? "pane:" + id : key;

/*
 * The right side (decision 101; docs/design/whole-product): the blocks open beside the work, one under another in the order they
 * were opened, `state.side`. A block is a view the page offers (置物架, 资料, the browser, the discussion, a plugin's `slot: "side"`
 * view), keyed by the view (`itemId`), or a tab moved out of the main area (`kind: "pane"`, with a stable "pane:" frame key;
 * withLayout). Each is there once. The state keeps which are open, which was touched last
 * (`recent`, the last one in front), whether the column shows and how wide it was dragged; a reload, a space switch and ⌘\
 * keep them (PFG-22, PFG-24). The most recently used available view occupies the whole column.
 */
export function withSidePane(base) {
  const createSide = () => ({ id: "side", blocks: [], recent: [], open: false, width: null });
  const blockOf = (side, key) => side.blocks.find((block) => block.itemId === key) || null;
  const touch = (side, id) => { side.recent = side.recent.filter((other) => other !== id).concat(id); };
  const syncSide = (state, views, keep = () => false) => {
    const side = state.side, offered = new Map(views.map((view) => [view.key, view]));
    side.blocks = side.blocks.filter((block) => block.kind === "pane" || offered.has(block.itemId) || keep(block));
    side.blocks.forEach((block) => {
      const view = offered.get(block.itemId);
      if (view) { block.title = view.title; block.plugin = view.plugin || ""; }
    });
    side.recent = side.recent.filter((id) => side.blocks.some((block) => block.id === id));
    if (!side.blocks.length) side.open = false;
    return state;
  };
  const openSide = (state, key, views = []) => {
    const side = state.side, view = views.find((candidate) => candidate.key === key);
    let block = blockOf(side, key);
    if (!block) {
      if (!view) return null;
      block = { id: tabUid(), kind: "side", plugin: view.plugin || "", itemId: key, title: view.title };
      side.blocks.push(block);
    }
    touch(side, block.id);
    side.open = true;
    return block;
  };
  const touchSide = (state, key) => {
    const block = blockOf(state.side, key);
    if (block) touch(state.side, block.id);
    return block;
  };
  const closeSide = (state, id) => {
    const side = state.side, index = side.blocks.findIndex((block) => block.id === id);
    if (index < 0) return null;
    const [tab] = side.blocks.splice(index, 1), collapsed = side.open && !side.blocks.length;
    side.recent = side.recent.filter((other) => other !== id);
    if (collapsed) side.open = false;
    return { paneId: side.id, side: true, plugin: tab.plugin, title: tab.title, tab, index, collapsed };
  };
  const reopenSide = (state, record) => {
    const side = state.side;
    if (!record?.tab) return null;
    const tab = record.tab;
    let block = tab.kind === "pane" ? sidePaneMatch(side, tab.plugin, tab.item) : blockOf(side, tab.itemId);
    if (!block) {
      block = tab.kind === "pane" ? { ...tab, itemId: freeFrameKey(side, tab.itemId, tab.id) } : tab;
      side.blocks.splice(Math.min(record.index, side.blocks.length), 0, block);
    }
    touch(side, block.id);
    if (record.collapsed) side.open = true;
    return block;
  };
  const selectSideRecord = (state, block, item, title) => {
    if (block.item === item && (!title || title === block.title)) return false;
    const existing = sidePaneMatch(state.side, block.plugin, item);
    if (existing && existing !== block) {
      closeSide(state, block.id);
      openSide(state, existing.itemId);
    } else block.item = item;
    if (title) (existing ?? block).title = title;
    return true;
  };
  const setSideOpen = (state, open) => { state.side.open = Boolean(open) && state.side.blocks.length > 0; return state.side.open; };
  /** `own`: the view that keeps a width of its own. The others share the column's. */
  const setSideWidth = (state, width, own) => {
    const value = Number.isFinite(width) ? Math.round(width) : null;
    if (own === undefined) return state.side.width = value;
    const { [own]: _before, ...widths } = state.side.widths ?? {};
    if (value !== null) widths[own] = value;
    if (Object.keys(widths).length) state.side.widths = widths; else delete state.side.widths;
    return value;
  };
  const sideFront = (state) => state.side.blocks.find((block) => block.id === state.side.recent.at(-1)) || state.side.blocks.at(-1) || null;
  return { ...base, create: () => ({ ...base.create(), side: createSide() }),
    syncSide, openSide, touchSide, closeSide, reopenSide, selectSideRecord, setSideOpen, setSideWidth, sideFront };
}

/*
 * The layout button's rules (§4.6.2 S2; 口径 2, 8) over the whole workspace, panes and side together.
 */
export function withLayout(base) {
  const paneOf = (state, paneId) => state.panes.find((pane) => pane.id === paneId);
  const paneNumber = (state, paneId) => {
    const order = [];
    const walk = (node) => { if (node?.children) node.children.forEach(walk); else if (node?.paneId) order.push(node.paneId); };
    walk(state.layout.tree);
    return order.indexOf(paneId) + 1;
  };
  const locate = (state, plugin, itemId) => {
    const key = itemId ? plugin + ":item:" + itemId : plugin + ":plugin";
    const has = (pane) => itemId ? pane.tabs.some((tab) => base.tabKey(tab) === key) : pane.viewPlugin === plugin || pane.tabs.some((tab) => tab.kind === "plugin" && tab.plugin === plugin);
    const pane = [base.focused(state), ...state.panes].find((candidate) => candidate && has(candidate));
    if (pane) return { paneId: pane.id };
    const matched = sidePaneMatch(state.side, plugin, itemId);
    return matched ? { side: matched.itemId } : null;
  };
  const movable = (state, paneId, tabId) => {
    const pane = paneOf(state, paneId);
    const tab = pane && (tabId ? pane.tabs.find((candidate) => candidate.id === tabId)
      : pane.activeTabId ? pane.tabs.find((candidate) => candidate.id === pane.activeTabId)
        : pane.tabs.find((candidate) => candidate.kind === "plugin" && candidate.plugin === pane.viewPlugin));
    return !tab || tab.kind === "system" || tab.kind === "plugin" && base.pluginGroup(pane, tab.plugin).length > 1 ? null : tab;
  };
  const moveToSide = (state, paneId, tabId) => {
    const tab = movable(state, paneId, tabId);
    if (!tab) return null;
    const side = state.side;
    const existing = sidePaneMatch(side, tab.plugin, tab.kind === "item" ? tab.itemId : undefined);
    const key = "pane:" + base.tabKey(tab);
    const targetKey = existing?.itemId ?? freeFrameKey(side, key, tab.id);
    if (!existing) {
      const moved = { id: tab.id, kind: "pane", plugin: tab.plugin, itemId: targetKey, title: tab.kind === "plugin" ? base.pluginTitle(tab.plugin) : tab.title };
      if (tab.kind === "item") moved.item = tab.itemId;
      if (tab.view !== undefined) moved.view = tab.view;
      side.blocks.push(moved);
    }
    if (tab.kind === "plugin") base.closePluginGroup(state, paneId, tab.plugin); else base.closeTab(state, paneId, tab.id);
    return base.openSide(state, targetKey);
  };
  const moveToMain = (state, blockId) => {
    const tab = state.side.blocks.find((block) => block.id === blockId && block.kind === "pane");
    if (!tab) return null;
    base.closeSide(state, tab.id);
    // Bring back the original tab. If this pane already has a copy, openInPane keeps that copy's identity.
    const pane = base.focused(state);
    const shown = base.openInPane(state, pane, { id: tab.id, plugin: tab.plugin, title: tab.title,
      ...(tab.item ? { kind: "item", itemId: tab.item } : { kind: "plugin" }) });
    base.normalizeLayout(state);
    if (tab.view !== undefined) base.writeView(state, pane.id, tab.view, shown.id);
    return shown;
  };
  const toggleSolo = (state) => {
    const solo = state.solo;
    if (solo) { state.solo = null; if (solo.side) base.setSideOpen(state, true); return false; }
    if (state.panes.length < 2 && !state.side.open) return false;
    state.solo = { paneId: base.focused(state).id, side: state.side.open };
    state.side.open = false;
    return true;
  };
  const settleSolo = (state) => {
    const solo = state.solo;
    if (!solo || solo.paneId === state.focusedPaneId && paneOf(state, solo.paneId) && !state.side.open) return state;
    state.solo = null;
    if (solo.side) base.setSideOpen(state, true);
    return state;
  };
  const splitBeside = (state, edge) => {
    const pane = base.focused(state), shown = pane.tabs.find((tab) => tab.id === pane.activeTabId);
    const plugin = shown?.plugin ?? pane.viewPlugin;
    const other = pane.tabs.findLast((tab) => tab !== shown && !(tab.kind === "plugin" && tab.plugin === plugin));
    if (other && (plugin || pane.tabs.length > 1)) return base.splitPane(state, pane.id, edge, "move", pane.id, other.id);
    base.splitPane(state, pane.id, edge, "empty");
    if (!other) return state;
    // The strip keeps home on screen. Dragging the last tab would instead close its source pane.
    const beside = base.focused(state);
    beside.tabs = pane.tabs.splice(0);
    beside.groups = pane.groups.splice(0);
    return base.activate(state, beside.id, other.id);
  };
  const splitAround = (state) => {
    const find = (node) => node?.children ? node.children.some((child) => child.paneId === state.focusedPaneId) ? node : node.children.map(find).find(Boolean) : null;
    return find(state.layout.tree) || state.layout.tree;
  };
  const splitDirection = (state) => splitAround(state)?.direction || state.layout.direction;
  const turnSplit = (state) => {
    const node = splitAround(state);
    if (node?.children) node.direction = node.direction === "row" ? "column" : "row";
    return base.normalizeLayout(state);
  };
  const mergePanes = (state) => {
    const into = base.focused(state), keep = { activeTabId: into.activeTabId, viewPlugin: into.viewPlugin };
    state.panes.filter((pane) => pane !== into).forEach((pane) => pane.tabs.map((tab) => tab.id).forEach((tabId) => base.moveTab(state, pane.id, tabId, into.id)));
    state.panes = [into];
    Object.assign(into, keep);
    state.focusedPaneId = into.id;
    state.layout = { direction: "row", sizes: [1] };
    return base.normalizeLayout(state);
  };
  return { ...base, create: () => ({ ...base.create(), solo: null }), locate, movable, moveToSide, moveToMain, toggleSolo, settleSolo, mergePanes, splitBeside, splitDirection, turnSplit, paneNumber };
}

/* A saved layout read back, level by level. */

const text = (value) => typeof value === "string";
const filled = (value) => text(value) && value !== "";
/** Every one read, or null when one cannot be. */
const readAll = (list, read) => {
  const found = Array.isArray(list) ? list.map(read) : [null];
  return found.includes(null) ? null : found;
};

function readTab(tab) {
  if (!tab || !text(tab.id) || !text(tab.title)) return null;
  const { id, plugin, kind, owner, itemId, title } = tab;
  const placed = { ...(typeof tab.pinned === "boolean" ? { pinned: tab.pinned } : {}), ...(text(tab.groupId) ? { groupId: tab.groupId } : {}) };
  if (kind === "system") return plugin === "" && filled(owner) && filled(itemId) ? { id, kind, owner, plugin, itemId, title, ...placed } : null;
  if (!filled(plugin)) return null;
  if (text(tab.view)) placed.view = tab.view;
  if (kind === "item") return text(itemId) ? { id, plugin, kind, itemId, title, ...placed } : null;
  // The project home is not a tab (口径 3).
  if (kind !== "plugin" || plugin === "home") return null;
  return { id, plugin, kind, title, ...placed, ...(tab.collapsed === true ? { collapsed: true } : {}) };
}

function readGroup(group) {
  if (!group || !text(group.id) || !text(group.title) || !text(group.color) || typeof group.collapsed !== "boolean") return null;
  return { id: group.id, title: group.title, color: group.color, collapsed: group.collapsed };
}

function readPane(pane) {
  if (!pane || !text(pane.id) || pane.activeTabId !== null && !text(pane.activeTabId) || pane.viewPlugin !== null && !filled(pane.viewPlugin)) return null;
  const tabs = readAll(pane.tabs, readTab), groups = readAll(pane.groups, readGroup);
  if (!tabs || !groups) return null;
  const heads = tabs.filter((tab) => tab.kind === "plugin").map((tab) => tab.plugin);
  if (new Set(heads).size !== heads.length) return null;
  return { id: pane.id, tabs, activeTabId: pane.activeTabId, groups, viewPlugin: pane.viewPlugin };
}

function readBlock(block) {
  if (!block || ![block.id, block.itemId, block.title, block.plugin].every(text)) return null;
  const { id, kind, plugin, itemId, title } = block;
  const read = { id, kind, plugin, itemId, title };
  if (kind === "side") return read;
  if (kind !== "pane" || !itemId.startsWith("pane:")) return null;
  return { ...read, ...(text(block.item) ? { item: block.item } : {}), ...(text(block.view) ? { view: block.view } : {}) };
}

function readSide(side) {
  if (!side || side.id !== "side" || typeof side.open !== "boolean" || side.width !== null && !Number.isFinite(side.width)
    || side.widths !== undefined && (!side.widths || typeof side.widths !== "object" || Array.isArray(side.widths) || !Object.values(side.widths).every(Number.isFinite))) return null;
  const blocks = readAll(side.blocks, readBlock);
  if (!blocks || new Set(blocks.map((block) => block.itemId)).size !== blocks.length) return null;
  if (!Array.isArray(side.recent) || !side.recent.every(text)) return null;
  return { id: "side", blocks, recent: [...side.recent], open: side.open, width: side.width, ...(side.widths ? { widths: { ...side.widths } } : {}) };
}

/** The split tree, or null when it is not one: it only arranges the panes, and normalizeLayout lays them side by side without it. */
function readTree(node) {
  if (text(node?.paneId)) return { paneId: node.paneId };
  if (!text(node?.id) || !["row", "column"].includes(node.direction) || !Number.isFinite(node.ratio)) return null;
  const children = readAll(node.children, readTree);
  return children?.length === 2 ? { id: node.id, direction: node.direction, ratio: node.ratio, children } : null;
}
const leaves = (node) => node.paneId ? [node.paneId] : node.children.flatMap(leaves);

/**
 * A saved layout as this version uses it, or null when a new one has to be started (口径 4). A field this version does not know, at any
 * level, is left out, so it is gone with the next save; the same goes for an optional one of another shape. What every layout is written
 * with has to be there and right. A plugin id is a value, not shape: a tab of a plugin this build and Home no longer know (one
 * uninstalled from Home) is read as it is and drawn removed.
 */
export function readTabWorkspace(value): any {
  if (!value || !text(value.focusedPaneId) || value.exclusive !== null && !text(value.exclusive)) return null;
  const { solo, layout } = value;
  // 独看 (口径 2) and the right side are part of every layout.
  if (solo !== null && !(solo && text(solo.paneId) && typeof solo.side === "boolean")) return null;
  if (!layout || !["row", "column"].includes(layout.direction) || !Array.isArray(layout.sizes)) return null;
  const side = readSide(value.side), panes = readAll(value.panes, readPane);
  if (!side || !panes?.length) return null;
  const tree = readTree(layout.tree), placed = tree ? leaves(tree) : [];
  const whole = placed.length === panes.length && panes.every((pane) => placed.includes(pane.id));
  return { panes, focusedPaneId: value.focusedPaneId, exclusive: value.exclusive, side, solo: solo && { paneId: solo.paneId, side: solo.side },
    layout: { direction: layout.direction, sizes: [...layout.sizes], ...(whole ? { tree } : {}) } };
}

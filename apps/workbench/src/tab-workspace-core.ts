// @ts-nocheck
import { CATEGORY_COLOR_IDS } from "@molis-ai/molis-work-plugin-sdk/ui";
/** Core pure tab-workspace rules for panes, user groups, and split trees. */
export const TAB_GROUP_COLORS = [...CATEGORY_COLOR_IDS];

export const tabUid = () => "t" + Math.random().toString(36).slice(2, 10);

const itemTab = (plugin, itemId, title, view) => ({
  id: tabUid(), plugin, kind: "item", itemId, title: title || itemId, ...(typeof view === "string" ? { view } : {}),
});
const pluginViewKey = (plugin) => "plugin:" + plugin;

export const tabKey = (tab) => tab.kind === "system"
  ? "system:" + tab.owner + ":" + tab.itemId
  : tab.kind === "item" ? tab.plugin + ":item:" + tab.itemId : tab.plugin + ":" + tab.kind;

export const countTabs = (state) => state.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
export const focusedPane = (state) => state.panes.find((pane) => pane.id === state.focusedPaneId) || state.panes[0];

const mapTree = (node, fn) => node.paneId ? fn(node) : { ...node, children: node.children.map((child) => mapTree(child, fn)) };
const pruneTree = (node, ids) => {
  if (!node) return null;
  if (node.paneId) return ids.has(node.paneId) ? node : null;
  const children = node.children.map((child) => pruneTree(child, ids)).filter(Boolean);
  return children.length === 2 ? { ...node, children } : children[0] || null;
};

const emptyGroups = (pane) => {
  if (!Array.isArray(pane.groups)) pane.groups = [];
  pane.tabs.forEach((tab) => { if (tab.pinned) delete tab.groupId; });
  const used = new Set(pane.tabs.map((tab) => tab.groupId).filter(Boolean));
  pane.groups = pane.groups.filter((group) => used.has(group.id));
  pane.tabs.forEach((tab) => {
    if (tab.groupId && !used.has(tab.groupId)) delete tab.groupId;
  });
};

const orderPinned = (pane) => { pane.tabs = [...pane.tabs.filter(tab => tab.pinned), ...pane.tabs.filter(tab => !tab.pinned)]; };

const pruneEmptyGroups = (pane) => {
  if (!pane) return;
  const used = new Set(pane.tabs.map((tab) => tab.groupId).filter(Boolean));
  pane.groups = (pane.groups || []).filter((group) => used.has(group.id));
};

// The pane's shown plugin is the plugin of what it shows: an item tab's own plugin, not whichever plugin page
// the pane happened to show before that tab was chosen again.
const followActiveItem = (pane) => {
  const active = pane.tabs.find((tab) => tab.id === pane.activeTabId);
  if (active?.kind === "item") pane.viewPlugin = active.plugin;
};

export const normalizeLayout = (state) => {
  state.panes.forEach((pane) => {
    emptyGroups(pane);
    orderPinned(pane);
    followActiveItem(pane);
  });
  const old = state.layout || { direction: "row", sizes: [] };
  const sizes = state.panes.map((_, index) => Number(old.sizes?.[index]) > 0 ? Number(old.sizes[index]) : 1);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  old.sizes = sizes.map((size) => size / total);
  let tree = pruneTree(old.tree, new Set(state.panes.map((pane) => pane.id)));
  if (!tree && state.panes.length) {
    tree = { paneId: state.panes[0].id };
    state.panes.slice(1).forEach((pane, index) => {
      const before = sizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0);
      tree = { id: tabUid(), direction: old.direction || "row", ratio: before / (before + sizes[index + 1]), children: [tree, { paneId: pane.id }] };
    });
  }
  state.layout = { ...old, tree };
  return state;
};

export const createWorkspace = () => {
  const paneId = tabUid();
  return {
    panes: [{ id: paneId, tabs: [], activeTabId: null, groups: [], viewPlugin: null }],
    layout: { direction: "row", sizes: [1] },
    focusedPaneId: paneId,
    exclusive: null,
  };
};

const activateInPane = (pane, tab) => {
  pane.activeTabId = tab.id;
  if (tab.kind === "item") pane.viewPlugin = tab.plugin;
  return tab;
};

// Choosing a tab is going there: a cover over the panes steps aside.
export const activateTab = (state, paneId, tabId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const tab = pane?.tabs.find((candidate) => candidate.id === tabId);
  if (!pane || !tab) return state;
  state.focusedPaneId = paneId;
  state.exclusive = null;
  activateInPane(pane, tab);
  return state;
};

/** The plugin a pane shows right now: its active tab's, or the plugin page's; home when neither. */
export const shownPlugin = (pane) => {
  const tab = pane?.tabs.find((candidate) => candidate.id === pane.activeTabId);
  return tab ? tab.plugin : pane?.viewPlugin || "home";
};

// Entering a project (not reloading it) starts at its home: a cover left open last time does not greet you.
export const landAtProjectRoot = (state) => {
  state.exclusive = null;
  if (state.panes.some((pane) => pane.tabs.some((tab) => tab.kind === "item"))) return state;
  if (!state.panes.some((pane) => pane.viewPlugin)) return state;
  for (const pane of state.panes) if (pane.viewPlugin) { pane.viewPlugin = null; pane.activeTabId = null; }
  return normalizeLayout(state);
};

const insertIndex = (pane) => {
  const activeIndex = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
  if (activeIndex < 0) return pane.tabs.length;
  const active = pane.tabs[activeIndex];
  if (active.groupId && !active.pinned) {
    let end = activeIndex;
    while (end + 1 < pane.tabs.length && pane.tabs[end + 1].groupId === active.groupId) end += 1;
    return end + 1;
  }
  return activeIndex + 1;
};

export const openInPane = (state, pane, tab, behind = false) => {
  const key = tabKey(tab);
  const matches = candidate => tabKey(candidate) === key;
  const explicit = tab.kind === "item" && tab.view !== undefined;
  // A directory view can point to a different object with the same ID. Reuse its own tab first.
  const sameView = explicit && pane.tabs.find(candidate => matches(candidate) && candidate.view === tab.view);
  const existing = sameView || pane.tabs.find(candidate =>
    matches(candidate) && !(behind && explicit && candidate.id === pane.activeTabId));
  if (existing) {
    if (explicit) existing.view = tab.view;
    if (tab.kind === "item" && tab.title && (explicit || tab.title !== tab.itemId)) existing.title = tab.title;
  } else {
    pane.tabs.splice(insertIndex(pane), 0, tab);
    orderPinned(pane);
  }
  if (behind) return existing || tab;
  state.exclusive = null;
  return activateInPane(pane, existing || tab);
};

// Answers the plugin's page view; the project home has no tab and no view to write to, so it answers null.
export const openPlugin = (state, plugin) => {
  state.exclusive = null;
  const pane = focusedPane(state);
  if (plugin === "home") {
    pane.viewPlugin = null;
    pane.activeTabId = null;
    return null;
  }
  pane.viewPlugin = plugin;
  pane.activeTabId = null;
  return { id: pluginViewKey(plugin), plugin, kind: "view" };
};

export const openItem = (state, plugin, itemId, title, view = undefined) =>
  openInPane(state, focusedPane(state), itemTab(plugin, itemId, title, view));

export const openBehind = (state, plugin, itemId, title, paneId, view) => {
  const pane = state.panes.find(candidate => candidate.id === paneId) || focusedPane(state);
  return openInPane(state, pane, itemTab(plugin, itemId, title, view), true);
};

const nextGroupColor = (pane) => {
  const used = new Set((pane.groups || []).map((group) => group.color));
  return TAB_GROUP_COLORS.find((color) => !used.has(color)) || TAB_GROUP_COLORS[(pane.groups || []).length % TAB_GROUP_COLORS.length];
};

const gatherGroup = (pane, groupId, tab) => {
  const others = pane.tabs.filter((candidate) => candidate.id !== tab.id);
  const last = others.findLastIndex((candidate) => candidate.groupId === groupId);
  if (last < 0) pane.tabs = others.concat(tab);
  else {
    others.splice(last + 1, 0, tab);
    pane.tabs = others;
  }
  orderPinned(pane);
};

export const addTabToNewGroup = (state, paneId, tabId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const tab = pane?.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || tab.pinned) return state;
  const group = { id: tabUid(), title: "", color: nextGroupColor(pane), collapsed: false };
  pane.groups.push(group);
  tab.groupId = group.id;
  return state;
};

export const addTabToGroup = (state, paneId, tabId, groupId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const tab = pane?.tabs.find((candidate) => candidate.id === tabId);
  const group = pane?.groups.find((candidate) => candidate.id === groupId);
  if (!tab || !group || tab.pinned) return state;
  tab.groupId = groupId;
  gatherGroup(pane, groupId, tab);
  pruneEmptyGroups(pane);
  return state;
};

export const removeTabFromGroup = (state, paneId, tabId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const tab = pane?.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return state;
  delete tab.groupId;
  pruneEmptyGroups(pane);
  return state;
};

export const ungroup = (state, paneId, groupId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  if (!pane) return state;
  pane.tabs.forEach((tab) => { if (tab.groupId === groupId) delete tab.groupId; });
  pane.groups = (pane.groups || []).filter((group) => group.id !== groupId);
  return state;
};

export const setGroupTitle = (state, paneId, groupId, title) => {
  const group = state.panes.find((candidate) => candidate.id === paneId)?.groups.find((candidate) => candidate.id === groupId);
  if (group) group.title = String(title || "");
  return state;
};

export const setGroupColor = (state, paneId, groupId, color) => {
  const group = state.panes.find((candidate) => candidate.id === paneId)?.groups.find((candidate) => candidate.id === groupId);
  if (group && TAB_GROUP_COLORS.includes(color)) group.color = color;
  return state;
};

export const togglePinned = (state, paneId, tabId) => {
  const pane = state.panes.find(candidate => candidate.id === paneId);
  const tab = pane?.tabs.find(candidate => candidate.id === tabId);
  if (!tab) return state;
  tab.pinned = !tab.pinned;
  if (tab.pinned) delete tab.groupId;
  orderPinned(pane);
  pruneEmptyGroups(pane);
  return state;
};

export const closePane = (state, paneId) => {
  if (state.panes.length === 1) {
    const pane = state.panes[0];
    pane.tabs = [];
    pane.activeTabId = null;
    pane.groups = [];
    pane.viewPlugin = null;
    return normalizeLayout(state);
  }
  const index = state.panes.findIndex((pane) => pane.id === paneId);
  if (index < 0) return state;
  state.panes.splice(index, 1);
  state.layout.sizes.splice(index, 1);
  if (!state.panes.some((pane) => pane.id === state.focusedPaneId)) state.focusedPaneId = state.panes[Math.max(0, index - 1)].id;
  return normalizeLayout(state);
};

export const closeTab = (state, paneId, tabId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  if (!pane) return state;
  const index = pane.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  pane.tabs.splice(index, 1);
  pruneEmptyGroups(pane);
  if (pane.activeTabId === tabId) {
    pane.activeTabId = (pane.tabs[index] || pane.tabs[index - 1])?.id || null;
  }
  if (!pane.tabs.length && state.panes.length > 1) return closePane(state, paneId);
  return normalizeLayout(state);
};

export const closeGroup = (state, paneId, groupId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  if (!pane) return state;
  pane.tabs.filter((tab) => tab.groupId === groupId).map((tab) => tab.id).forEach((id) => closeTab(state, paneId, id));
  return state;
};

const groupIdAtInsert = (tabs, movingId, beforeId) => {
  const list = tabs.filter((tab) => tab.id !== movingId);
  const insertAt = beforeId ? list.findIndex((tab) => tab.id === beforeId) : list.length;
  const next = insertAt >= 0 && insertAt < list.length ? list[insertAt] : null;
  const prev = insertAt > 0 ? list[insertAt - 1] : null;
  if (next?.groupId && !next.pinned) return next.groupId;
  if (!next && prev?.groupId && !prev.pinned) return prev.groupId;
  return undefined;
};

export const moveTab = (state, fromId, tabId, toId, beforeId, copy = false, targetGroupId = undefined) => {
  const from = state.panes.find((pane) => pane.id === fromId);
  const to = state.panes.find((pane) => pane.id === toId);
  const tab = from?.tabs.find((item) => item.id === tabId);
  if (!tab || !to || (!copy && from === to && beforeId === tabId)) return state;
  if (tab.kind === "system") copy = false;
  const next = copy ? { ...tab, id: tabUid() } : tab;
  if (copy || from !== to) delete next.groupId;
  if (!copy) {
    from.tabs = from.tabs.filter((item) => item.id !== tabId);
    if (from.activeTabId === tabId) {
      from.activeTabId = from.tabs[0]?.id || null;
    }
    pruneEmptyGroups(from);
  }
  if (!next.pinned) {
    const groupId = to.groups.find(group => group.id === targetGroupId)?.id ?? groupIdAtInsert(to.tabs, next.id, beforeId);
    if (groupId) next.groupId = groupId;
    else delete next.groupId;
  }
  const index = to.tabs.findIndex((item) => item.id === beforeId);
  to.tabs.splice(index < 0 ? to.tabs.length : index, 0, next);
  if (next.groupId) gatherGroup(to, next.groupId, next);
  else orderPinned(to);
  to.activeTabId = next.id;
  state.focusedPaneId = to.id;
  if (!from.tabs.length && from !== to && !from.viewPlugin) closePane(state, from.id);
  pruneEmptyGroups(to);
  return normalizeLayout(state);
};

export const splitPane = (state, paneId, edge, mode, sourcePaneId = paneId, sourceTabId = null) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const source = state.panes.find((candidate) => candidate.id === sourcePaneId);
  const active = mode === "empty" ? null : source?.tabs.find((tab) => tab.id === (sourceTabId || source.activeTabId));
  // A pane on the project home splits off another on it; only something shown can be moved.
  if (!pane || !source || !active && !source.viewPlugin && mode === "move") return state;
  if (active?.kind === "system") mode = "move";
  // Splitting the last tab off its own pane leaves the project home there. Moving a bare
  // plugin page without a tab would just move the whole pane.
  if (mode === "move" && pane === source && !active && !source.tabs.length) return state;
  normalizeLayout(state);
  const before = edge === "left" || edge === "top";
  const place = (nextPane) => {
    state.layout.tree = mapTree(state.layout.tree, (node) => node.paneId === paneId
      ? { id: tabUid(), direction: edge === "left" || edge === "right" ? "row" : "column", ratio: .5, children: before ? [{ paneId: nextPane.id }, node] : [node, { paneId: nextPane.id }] } : node);
    state.panes.splice(state.panes.indexOf(pane) + (before ? 0 : 1), 0, nextPane);
    state.focusedPaneId = nextPane.id;
  };
  if (!active) {
    place({ id: tabUid(), tabs: [], activeTabId: null, groups: [], viewPlugin: mode === "empty" ? null : source.viewPlugin });
    if (mode === "move") {
      source.viewPlugin = null;
      if (!source.tabs.length) closePane(state, source.id);
    }
    return normalizeLayout(state);
  }
  const next = { ...active, id: mode === "move" ? active.id : tabUid() };
  delete next.groupId;
  place({ id: tabUid(), tabs: [next], activeTabId: next.id, groups: [], viewPlugin: active.kind === "system" ? null : active.plugin });
  if (mode === "move") {
    source.tabs = source.tabs.filter((tab) => tab.id !== active.id);
    if (source.activeTabId === active.id) source.activeTabId = source.tabs[0]?.id || null;
    pruneEmptyGroups(source);
    if (source !== pane && !source.tabs.length && !source.viewPlugin) closePane(state, source.id);
  }
  return normalizeLayout(state);
};

/**
 * Open an item — or, without one, a plugin's own view — in the pane beside the focused one: the pane to its right
 * when the layout already has one there, otherwise a new pane split off to the right. The focused pane keeps showing
 * what it showed, so two items of one plugin (two Coding sessions, say) can sit side by side. The project home has no
 * tab and no items (口径 3): as in openPlugin, the pane beside shows it by showing nothing else.
 */
export const openBeside = (state, plugin, itemId = null, title = undefined, view = undefined) => {
  state.exclusive = null;
  const home = plugin === "home", viewPlugin = home ? null : plugin;
  normalizeLayout(state);
  const from = focusedPane(state);
  const firstPane = (node) => node.paneId ? node.paneId : firstPane(node.children[0]);
  const trail = (node, steps) => node.paneId ? (node.paneId === from.id ? steps : null)
    : node.children.reduce((found, child, index) => found || trail(child, [...steps, { node, index }]), null);
  const step = [...(trail(state.layout.tree, []) || [])].reverse().find(({ node, index }) => node.direction === "row" && index === 0);
  let pane = step ? state.panes.find((candidate) => candidate.id === firstPane(step.node.children[1])) : null;
  if (!pane) {
    pane = { id: tabUid(), tabs: [], activeTabId: null, groups: [], viewPlugin };
    state.layout.tree = mapTree(state.layout.tree, (node) => node.paneId === from.id
      ? { id: tabUid(), direction: "row", ratio: .5, children: [node, { paneId: pane.id }] } : node);
    state.panes.splice(state.panes.indexOf(from) + 1, 0, pane);
  }
  state.focusedPaneId = pane.id;
  pane.viewPlugin = viewPlugin;
  if (home || itemId === null) pane.activeTabId = null;
  else openInPane(state, pane, itemTab(plugin, itemId, title, view));
  return normalizeLayout(state);
};

export const setExclusive = (state, surface) => {
  state.exclusive = surface || null;
  return state;
};

export const toggleGroup = (state, paneId, groupId) => {
  const pane = state.panes.find((candidate) => candidate.id === paneId);
  const group = pane?.groups.find((candidate) => candidate.id === groupId);
  if (!group) return state;
  group.collapsed = !group.collapsed;
  return state;
};

export const activeTab = (state) => {
  const pane = focusedPane(state);
  return pane?.tabs.find((tab) => tab.id === pane.activeTabId) || null;
};

export const viewTab = (state, paneId, tabId) => {
  const pane = state.panes.find((entry) => entry.id === paneId);
  if (!pane) return null;
  if (tabId !== undefined) return pane.tabs.find((tab) => tab.id === tabId) || null;
  const active = pane.tabs.find((tab) => tab.id === pane.activeTabId);
  return active?.kind === "item" ? active : pane.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === pane.viewPlugin) || null;
};

export const readView = (state, paneId, tabId) => viewTab(state, paneId, tabId)?.view;

export const writeView = (state, paneId, view, tabId) => {
  const tab = viewTab(state, paneId, tabId);
  if (!tab || view !== undefined && typeof view !== "string") return false;
  if (view === undefined) delete tab.view; else tab.view = view;
  return true;
};

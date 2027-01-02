import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pluginTabTitles, railEntries } from "../apps/workbench/src/plugin-catalog.js";
import { clientPluginDirectory } from "../apps/workbench/src/plugin-directory.js";
import { createTabWorkspaceOps as rawCreateTabWorkspaceOps, isLoosePluginTab, readTabWorkspace, settlePluginTabs, withLayout as rawWithLayout, withPluginGroups as rawWithPluginGroups, withSidePane as rawWithSidePane } from "../apps/workbench/src/tab-workspace-ops.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const isCurrentTabWorkspace = (saved: unknown): boolean => readTabWorkspace(saved) !== null;
const CODING_PLUGIN_ID = builtinPluginUuid("coding");
const FEED_PLUGIN_ID = builtinPluginUuid("feed");
const GOALS_PLUGIN_ID = builtinPluginUuid("goals");
const INBOX_PLUGIN_ID = builtinPluginUuid("inbox");
const LINGGUANG_PLUGIN_ID = builtinPluginUuid("lingguang");
const PAGES_PLUGIN_ID = builtinPluginUuid("pages");
const TODO_PLUGIN_ID = builtinPluginUuid("todo");

interface WorkspaceTab { id: string; plugin: string; kind: string; itemId?: string; title?: string; groupId?: string; pinned?: boolean; owner?: string; [key: string]: any }
interface WorkspaceGroup { id: string; title?: string; color?: string; collapsed?: boolean; plugin?: string; [key: string]: any }
interface WorkspacePane { id: string; tabs: WorkspaceTab[]; activeTabId: string | null; groups: WorkspaceGroup[]; viewPlugin: string | null; [key: string]: any }
interface WorkspaceState { panes: WorkspacePane[]; layout: Record<string, any>; focusedPaneId: string; exclusive: any; solo?: any; sidePane?: any; side: { id: string; blocks: WorkspaceTab[]; recent: string[]; open: any; width: number | null; [key: string]: any }; [key: string]: any }
interface TabWorkspaceOps {
  create(): WorkspaceState;
  focused(state: WorkspaceState): WorkspacePane;
  openPlugin(state: WorkspaceState, plugin: string): WorkspaceTab;
  openItem(state: WorkspaceState, plugin: string, itemId: string, title?: string): WorkspaceTab;
  activeTab(state: WorkspaceState): WorkspaceTab | null;
  viewTab(state: WorkspaceState, paneId: string): WorkspaceTab | null;
  pluginGroup(pane: WorkspacePane, plugin: string): WorkspaceTab[];
  closePluginGroup(state: WorkspaceState, paneId: string, plugin: string): { tabs: Array<{ tab: WorkspaceTab }>; [key: string]: any };
  sideFront(state: WorkspaceState): WorkspaceTab;
  [key: string]: any;
}
const createTabWorkspaceOps = rawCreateTabWorkspaceOps as unknown as (titles?: Record<string, string>, pluginOfSurface?: (surface: string) => string) => TabWorkspaceOps;
const withSidePane = rawWithSidePane as unknown as (base: TabWorkspaceOps) => TabWorkspaceOps;
const withLayout = rawWithLayout as unknown as (base: TabWorkspaceOps) => TabWorkspaceOps;
const withPluginGroups = rawWithPluginGroups as unknown as (base: TabWorkspaceOps, settlePane?: unknown, loose?: unknown) => TabWorkspaceOps;

// The workspace the page builds: its right side is part of the saved shape (specs/product-flow-governance §4.6.2 口径 1).
const ops = withLayout(withSidePane(createTabWorkspaceOps()));

// 07-S2 口径 3: the project home is not a tab; an empty pane shows it, and the Dock's 项目主页 goes there.
test("PFG-23 a fresh workspace shows the project home with no tab", () => {
  const state = ops.create();
  assert.equal(ops.countTabs(state), 0);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
  assert.equal(state.exclusive, null);
  assert.equal(state.solo, null);
});

// T-114 (PG-094 ②, PEQ-08): a work surface is its plugin's id; Goals has no alias, and surface aliases like Feed's `sources` come from plugin declarations rather than shell hardcoding.
test("RAC-1932 a work surface names its plugin by its id, with no Goals alias", () => {
  assert.deepEqual([GOALS_PLUGIN_ID, "goal", PAGES_PLUGIN_ID, FEED_PLUGIN_ID, "sources"].map((surface) => ops.pluginOfSurface(surface)), [GOALS_PLUGIN_ID, "goal", PAGES_PLUGIN_ID, FEED_PLUGIN_ID, "sources"]);
  const declared = createTabWorkspaceOps(undefined, surface => surface === "sources" ? FEED_PLUGIN_ID : surface);
  assert.deepEqual([GOALS_PLUGIN_ID, "goal", PAGES_PLUGIN_ID, FEED_PLUGIN_ID, "sources"].map((surface) => declared.pluginOfSurface(surface)), [GOALS_PLUGIN_ID, "goal", PAGES_PLUGIN_ID, FEED_PLUGIN_ID, FEED_PLUGIN_ID]);
});

test("opening a plugin shows its default view without adding a mother tab", () => {
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  assert.equal(ops.countTabs(state), 0);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, GOALS_PLUGIN_ID);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.kind === "mother"), false);
});

test("Feed is a named plugin view, not a later-only plugin", () => {
  const named = createTabWorkspaceOps({ [FEED_PLUGIN_ID]: "Feed" });
  const state = named.create();
  const tab = named.openPlugin(state, FEED_PLUGIN_ID);
  assert.ok(tab);
  assert.equal(tab.plugin, FEED_PLUGIN_ID);
  assert.equal(named.pluginTitle(FEED_PLUGIN_ID), "Feed");
  assert.equal(named.focused(state).viewPlugin, FEED_PLUGIN_ID);
  assert.equal(named.activeTab(state), null);
});

test("RAC-84 PG-060 tab-title rules fall back to a plugin id and take the titles the page passes", () => {
  // Fallback rules only: Manifest title derivation is covered by plugin-declarative-mounting, not this unit test.
  assert.equal(ops.pluginTitle(FEED_PLUGIN_ID), FEED_PLUGIN_ID);
  assert.equal(ops.pluginTitle(LINGGUANG_PLUGIN_ID), LINGGUANG_PLUGIN_ID);
  // Without a UI text provider the Host's own surfaces have no words of their own either: the id stands in, in no language.
  assert.equal(ops.pluginTitle("home"), "home");
  assert.equal(ops.pluginTitle("market"), "market");
  assert.equal(createTabWorkspaceOps({ home: "Project home" }).pluginTitle("home"), "Project home");
  assert.equal(createTabWorkspaceOps({ market: "Plugin market" }).pluginTitle("market"), "Plugin market");
});

test("opening the same plugin again stays on the default view", () => {
  const state = ops.create();
  const first = ops.openPlugin(state, GOALS_PLUGIN_ID);
  const second = ops.openPlugin(state, GOALS_PLUGIN_ID);
  assert.equal(first.id, second.id);
  assert.equal(ops.focused(state).viewPlugin, GOALS_PLUGIN_ID);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).tabs.filter((tab) => tab.kind === "mother").length, 0);
});

test("an item tab opens without a plugin mother tab", () => {
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布");
  const pane = ops.focused(state);
  assert.equal(pane.tabs.filter((tab) => tab.plugin === GOALS_PLUGIN_ID).length, 1);
  assert.equal(ops.activeTab(state)?.itemId, "goal-1");
  assert.equal(pane.groups.length, 0);
  assert.equal(pane.tabs.some((tab) => tab.groupId), false);
  assert.equal(pane.tabs.some((tab) => tab.kind === "mother"), false);
});

test("PFG-23 closing the last tab in the workspace goes to the project home", () => {
  const state = ops.create();
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.focused(state).viewPlugin = null;
  ops.closeTab(state, state.focusedPaneId, goal.id);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
  assert.equal(ops.countTabs(state), 0);
});

test("PFG-23 opening the project home leaves the tabs and shows no current tab", () => {
  const state = ops.create();
  ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  // No tab and no view to write to, so nothing that looks like one comes back.
  assert.equal(ops.openPlugin(state, "home"), null);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, null);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
  assert.equal(ops.countTabs(state), 1);
});

test("moving the last tab out of a plugin view keeps that pane", () => {
  const state = ops.create();
  const paneId = state.focusedPaneId;
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.openPlugin(state, INBOX_PLUGIN_ID);
  ops.splitPane(state, paneId, "left", "move", paneId, goal.id);
  assert.equal(state.panes.length, 2);
  assert.equal(state.panes.some((pane) => pane.viewPlugin === INBOX_PLUGIN_ID && pane.tabs.length === 0), true);
  assert.equal(state.panes.some((pane) => pane.tabs.some((tab) => tab.itemId === "CORE")), true);
});

test("PFG-23 a pane on the project home splits off another on it; nothing shown cannot be moved", () => {
  const state = ops.create();
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  assert.equal(state.panes.length, 2);
  assert.ok(state.panes.every((pane) => ops.shownPlugin(pane) === "home"));
  ops.splitPane(state, state.focusedPaneId, "right", "move");
  assert.equal(state.panes.length, 2);
});

test("empty panes are allowed after a split, and plugin defaults can exist in two panes", () => {
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  assert.equal(state.panes.length, 2);
  assert.equal(state.panes[0].viewPlugin, GOALS_PLUGIN_ID);
  assert.equal(state.panes[1].viewPlugin, GOALS_PLUGIN_ID);
  assert.equal(state.panes.every((pane) => pane.tabs.some((tab) => tab.kind === "mother")), false);
  assert.notEqual(state.panes[0].id, state.panes[1].id);
});

test("split supports nested groups beyond three panes", () => {
  const state = ops.create();
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  assert.equal(state.panes.length, 4);
});

test("closing a split pane restores a single full-width pane", () => {
  const state = ops.create();
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  assert.equal(state.panes.length, 2);
  ops.closePane(state, state.panes[1].id);
  assert.equal(state.panes.length, 1);
  assert.deepEqual(state.layout.sizes, [1]);
});

test("a leftover half-width size is normalized to fill the stage", () => {
  const state = ops.create();
  state.layout.sizes = [0.5];
  ops.normalizeLayout(state);
  assert.deepEqual(state.layout.sizes, [1]);
});

test("market is exclusive and does not add a tab", () => {
  const state = ops.create();
  ops.setExclusive(state, "market");
  assert.equal(state.exclusive, "market");
  assert.equal(ops.countTabs(state), 0);
});


test("PFG-22 a pane's number follows the stage as it reads, not the order the panes were opened in", () => {
  const state = ops.create();
  const first = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.splitPane(state, first, "top", "copy");
  const above = state.focusedPaneId;
  ops.splitPane(state, first, "left", "copy");
  const left = state.focusedPaneId;
  // The list of panes is not the stage: a stored workspace keeps them in whatever order it was written in.
  state.panes.reverse();
  assert.notEqual(state.panes[0]!.id, above);
  assert.deepEqual([above, left, first].map((id) => ops.paneNumber(state, id)), [1, 2, 3], "the one above is 第 1 栏, then left to right below it");
});

test("splitting a target uses the dragged tab and preserves an orthogonal layout", () => {
  const state = ops.create();
  const original = state.focusedPaneId;
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.splitPane(state, original, "right", "copy");
  const right = state.focusedPaneId;
  ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.splitPane(state, right, "bottom", "move", original, goal.id);
  assert.equal(state.layout.tree.direction, "row");
  assert.equal(state.layout.tree.children[1].direction, "column");
  assert.equal(ops.activeTab(state)?.itemId, "CORE");
  assert.equal(state.panes.find(p => p.id === original)!.tabs.some(t => t.id === goal.id), false);
  const restored = JSON.parse(JSON.stringify(state));
  ops.normalizeLayout(restored);
  assert.deepEqual(restored.layout.tree, state.layout.tree);
});

test("moving tabs reorders and closing the last tab merges its split", () => {
  const state = ops.create();
  const first = ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.moveTab(state, state.focusedPaneId, goal.id, state.focusedPaneId, first.id);
  assert.equal(ops.focused(state).tabs[0].id, goal.id);
  ops.splitPane(state, state.focusedPaneId, "bottom", "copy");
  ops.closeTab(state, state.focusedPaneId, ops.activeTab(state)!.id);
  assert.equal(state.panes.length, 1);
  assert.equal(state.layout.tree.paneId, state.panes[0].id);
});

test('pinning keeps tabs first without duplicates and survives moving, copying and restoring', () => {
  const state = ops.create();
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, 'DOC', '文稿');
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, 'CORE', '主目标');
  ops.openPlugin(state, FEED_PLUGIN_ID);
  const pane = ops.focused(state);
  ops.togglePinned(state, pane.id, goal.id);
  assert.equal(pane.tabs[0].id, goal.id);
  assert.equal(pane.tabs[0].pinned, true);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, FEED_PLUGIN_ID);
  ops.openItem(state, GOALS_PLUGIN_ID, 'SECOND', '另一个目标');
  assert.equal(pane.tabs[0].id, goal.id);
  assert.equal(pane.tabs[1].id, doc.id);
  ops.splitPane(state, pane.id, 'bottom', 'copy', pane.id, goal.id);
  const other = ops.focused(state);
  assert.equal(other.tabs[0].pinned, true);
  ops.togglePinned(state, other.id, other.tabs[0].id);
  assert.equal(other.tabs[0].pinned, false);
  assert.equal(pane.tabs[0].pinned, true);
  ops.moveTab(state, pane.id, goal.id, other.id, null);
  assert.equal(other.tabs.filter(tab => tab.itemId === 'CORE').length, 2);
  assert.equal(ops.activeTab(state)?.id, goal.id);
  assert.equal(goal.pinned, true);
  const restored = JSON.parse(JSON.stringify(state));
  ops.normalizeLayout(restored);
  assert.equal(ops.activeTab(restored)?.itemId, 'CORE');
  assert.equal(ops.activeTab(restored)?.pinned, true);
});

test("opening another plugin or item adds a tab without replacing existing ones", () => {
  const state = ops.create();
  const canvas = ops.openPlugin(state, GOALS_PLUGIN_ID);
  assert.equal(ops.countTabs(state), 0);
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布");
  assert.notEqual(goal.id, canvas.id);
  assert.equal(goal.kind, "item");
  assert.equal("preview" in goal, false);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.kind === "mother"), false);
  const again = ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布（已改名）");
  assert.equal(again.id, goal.id);
  assert.equal(again.title, "发布（已改名）");
  const other = ops.openItem(state, GOALS_PLUGIN_ID, "goal-2", "下一个");
  assert.notEqual(other.id, goal.id);
  assert.equal(ops.focused(state).tabs.filter((tab) => tab.plugin === GOALS_PLUGIN_ID).length, 2);
  assert.equal(ops.openPlugin(state, GOALS_PLUGIN_ID).id, canvas.id);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.id === goal.id), true);
});

test("opening an already open item activates it and leaves other tabs", () => {
  const state = ops.create();
  const first = ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布");
  ops.openPlugin(state, INBOX_PLUGIN_ID);
  const again = ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布");
  assert.equal(again.id, first.id);
  assert.equal(ops.focused(state).tabs.filter((tab) => tab.itemId === "goal-1").length, 1);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.plugin === INBOX_PLUGIN_ID && tab.kind === "mother"), false);
  assert.equal(ops.focused(state).viewPlugin, GOALS_PLUGIN_ID);
});

test("a split pane can hold the same plugin default the other pane already has", () => {
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.splitPane(state, left, "right", "copy");
  const right = state.panes.find((pane) => pane.id !== left)!.id;
  state.focusedPaneId = left;
  const leftGoals = ops.openPlugin(state, GOALS_PLUGIN_ID);
  state.focusedPaneId = right;
  const rightGoals = ops.openPlugin(state, GOALS_PLUGIN_ID);
  assert.equal(leftGoals.id, rightGoals.id);
  assert.equal(state.panes.every((pane) => pane.viewPlugin === GOALS_PLUGIN_ID && pane.tabs.every((tab) => tab.kind !== "mother")), true);
  assert.equal(ops.openPlugin(state, GOALS_PLUGIN_ID).id, rightGoals.id);
  state.focusedPaneId = left;
  assert.equal(ops.openPlugin(state, GOALS_PLUGIN_ID).id, leftGoals.id);
});

test("W1-18-TAB-FORMAT-01: current grouped items and nested panes remain valid after serialization", () => {
  const state = ops.create();
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.addTabToNewGroup(state, state.focusedPaneId, goal.id);
  ops.setGroupColor(state, state.focusedPaneId, ops.focused(state).groups[0].id, "lilac");
  ops.toggleGroup(state, state.focusedPaneId, ops.focused(state).groups[0].id);
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Document");
  ops.splitPane(state, state.focusedPaneId, "bottom", "copy");
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(isCurrentTabWorkspace(restored), true);
  ops.normalizeLayout(restored);
  assert.equal(restored.panes.length, 3);
  assert.equal(restored.panes[0].groups[0].color, "lilac");
  assert.equal(restored.panes[0].groups[0].collapsed, true);
  assert.equal(ops.activeTab(restored)!.itemId, "DOC");
  assert.equal(restored.layout.tree.children[1].children.length, 2);
});

test("manual groups stay contiguous, collapse is recorded, and pinning leaves the group", () => {
  const state = ops.create();
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.openPlugin(state, INBOX_PLUGIN_ID);
  const pane = ops.focused(state);
  ops.addTabToNewGroup(state, pane.id, goal.id);
  assert.equal(pane.groups.length, 1);
  ops.addTabToGroup(state, pane.id, doc.id, pane.groups[0].id);
  const grouped = pane.tabs.filter((tab) => tab.groupId === pane.groups[0].id);
  assert.equal(grouped.length, 2);
  assert.equal(pane.tabs.indexOf(grouped[1]), pane.tabs.indexOf(grouped[0]) + 1);
  ops.toggleGroup(state, pane.id, pane.groups[0].id);
  assert.equal(pane.groups[0].collapsed, true);
  ops.togglePinned(state, pane.id, goal.id);
  assert.equal(goal.pinned, true);
  assert.equal(goal.groupId, undefined);
  assert.equal(pane.tabs[0].id, goal.id);
});

test("split copies do not keep the source group", () => {
  const state = ops.create();
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.addTabToNewGroup(state, state.focusedPaneId, goal.id);
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  const copy = ops.activeTab(state)!;
  assert.equal(copy.groupId, undefined);
  assert.equal(ops.focused(state).groups.length, 0);
  assert.equal(state.panes[0].groups.length, 1);
});

test("dropping a tab after a group joins that group", () => {
  const state = ops.create();
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  const session = ops.openItem(state, INBOX_PLUGIN_ID, "s1", "Entry");
  ops.addTabToNewGroup(state, state.focusedPaneId, goal.id);
  ops.moveTab(state, state.focusedPaneId, session.id, state.focusedPaneId, null);
  assert.equal(session.groupId, goal.groupId);
  ops.moveTab(state, state.focusedPaneId, session.id, state.focusedPaneId, doc.id);
  assert.equal(session.groupId, undefined);
});

test("closing the last item returns to the plugin default instead of home", () => {
  const state = ops.create();
  ops.openItem(state, GOALS_PLUGIN_ID, "goal-1", "发布");
  ops.closeTab(state, state.focusedPaneId, ops.activeTab(state)!.id);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, GOALS_PLUGIN_ID);
});

test("PFG-23 opening the project home clears a leftover plugin view", () => {
  const state = ops.create();
  ops.openPlugin(state, "functions");
  assert.equal(ops.focused(state).viewPlugin, "functions");
  ops.openPlugin(state, "home");
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, null);
});

test("project root landing returns a plugin-only pane to home", () => {
  const state = ops.create();
  ops.openPlugin(state, "functions");
  ops.landAtProjectRoot(state);
  assert.equal(ops.focused(state).viewPlugin, null);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
});

test("project root landing keeps item tabs", () => {
  const state = ops.create();
  ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.landAtProjectRoot(state);
  assert.equal(ops.activeTab(state)?.itemId, "CORE");
  assert.equal(ops.focused(state).viewPlugin, GOALS_PLUGIN_ID);
});

test("W1-18-TAB-FORMAT-01: unsupported saved shapes are rejected instead of becoming current tabs", () => {
  for (const alter of ([
    // 口径 3, 4: a home tab is the shape before 07-S2; such a layout is started again, not read with the tab dropped.
    state => { state.panes[0].tabs[0] = { id: "saved", plugin: "home", kind: "home", title: "项目主页" }; },
    state => { delete state.solo; },
    state => { state.solo = "pane"; },
    state => { state.panes[0].tabs[0].kind = "mother"; },
    state => { state.panes[0].tabs[0] = { id: "saved", plugin: "task", kind: "item", goalId: "CORE", title: "Core" }; },
    state => { state.panes[0].tabs[0] = { id: "saved", plugin: "", kind: "item", itemId: "CORE", title: "Core" }; },
  ] as Array<(state: WorkspaceState) => void>)) {
    // 07-S2: the workspace starts with no tab (the project home is the Dock's), so each shape is altered on a Goal's tab.
    const state = ops.create(); ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core"); alter(state);
    assert.equal(isCurrentTabWorkspace(state), false);
  }
});

// 口径 4 (07-S1 review B1): a plugin id is a value in a tab, not the layout's shape. A layout naming a plugin this build and
// Home no longer know (one uninstalled from Home) is read as it is; the page draws that plugin's tabs removed.
test("PFG-22 a saved layout naming a plugin nobody knows any more is still current, tabs, split and side as they were", () => {
  const state = ops.create();
  ops.openItem(state, "gone-plugin", "entry-1", "Entry");
  ops.openBeside(state, GOALS_PLUGIN_ID, "CORE", "Core");
  state.panes[0].viewPlugin = "gone-plugin";
  state.side.blocks.push({ id: "side-gone", kind: "side", plugin: "gone-plugin", itemId: "plugin:gone-plugin/side", title: "Gone" });
  const saved = JSON.parse(JSON.stringify(state));
  assert.deepEqual(readTabWorkspace(saved), saved, "nothing in it is changed by reading it");
});

// User decision 2026-12-21: a field this version does not know costs nobody their tabs.
test("a saved layout with a field this version does not know, at any level, keeps its tabs, groups, split and right side", () => {
  const ops = grouped(), state = ops.create(), first = state.focusedPaneId;
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.writeView(state, first, "work", goal.id);
  ops.addTabToNewGroup(state, first, goal.id);
  ops.openItem(state, PAGES_PLUGIN_ID, "SIDE", "Side");
  ops.moveToSide(state, first);
  ops.openSide(state, "browser", [{ key: "browser", plugin: "", title: "浏览器" }]);
  ops.togglePluginGroup(state, first, GOALS_PLUGIN_ID);
  ops.openBeside(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  ops.toggleSolo(state);
  state.panes[0]!.tabs.push({ id: "system:matters", kind: "system", owner: "matters", plugin: "", itemId: "line", title: "事项" });
  const saved = () => JSON.parse(JSON.stringify(state));
  const levels: Record<string, (layout: WorkspaceState) => object> = {
    layout: layout => layout, solo: layout => layout.solo, side: layout => layout.side, "side view": layout => layout.side.blocks[1]!, "moved tab": layout => layout.side.blocks[0]!,
    split: layout => layout.layout, "split node": layout => layout.layout.tree, "split leaf": layout => layout.layout.tree.children[0], pane: layout => layout.panes[0]!, group: layout => layout.panes[0]!.groups[0]!,
    ...Object.fromEntries(["plugin", "item", "system"].map(kind => [kind + " tab", (layout: WorkspaceState) => layout.panes[0]!.tabs.find(tab => tab.kind === kind)!])),
  };
  assert.deepEqual(readTabWorkspace(saved()), saved());
  const all = saved();
  for (const [level, find] of Object.entries(levels)) {
    const one = saved();
    for (const layout of [one, all]) Object.assign(find(layout), { fromANewerVersion: { any: ["thing"] } });
    assert.deepEqual(readTabWorkspace(one), saved(), level);
  }
  assert.deepEqual(readTabWorkspace(all), saved(), "and it is gone with the next save");
});

test("an optional part of another shape is left out and the tabs stay; nothing saved makes the reading throw", () => {
  const ops = grouped(), state = ops.create();
  ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.openBeside(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  const kept = (alter: (layout: WorkspaceState) => void) => {
    const saved = JSON.parse(JSON.stringify(state)); alter(saved);
    const read = readTabWorkspace(saved) as WorkspaceState | null;
    assert.ok(read);
    ops.normalizeLayout(read);
    assert.deepEqual(read.panes, state.panes);
    return read;
  };
  for (const [field, value] of [["view", 1], ["pinned", "yes"], ["groupId", {}], ["collapsed", "yes"]] as const) {
    kept(layout => { for (const pane of layout.panes) for (const tab of pane.tabs) tab[field] = value; });
  }
  const [left, right] = state.panes.map(pane => pane.id);
  for (const tree of [null, "row", {}, { children: null }, { ...state.layout.tree, children: [{ paneId: left }] }, { ...state.layout.tree, children: [{ paneId: left }, { paneId: left }] },
    { ...state.layout.tree, children: [{ paneId: left }, { paneId: "gone" }] }, { ...state.layout.tree, ratio: "half" }]) {
    const { layout } = kept(saved => { saved.layout.tree = tree; });
    assert.deepEqual(layout.tree.children, [{ paneId: left }, { paneId: right }], "every pane is on screen again");
  }
  for (const saved of [null, undefined, 1, "layout", [], {}, { panes: [] }, { ...state, panes: [null] }, { ...state, panes: [{ ...state.panes[0], tabs: [null] }] }, { ...state, panes: [{ ...state.panes[0], groups: null }] },
    { ...state, side: { ...state.side, blocks: [null] } }, { ...state, side: { ...state.side, blocks: {} } }, { ...state, layout: null }]) assert.equal(readTabWorkspace(saved), null);
});

// 口径 3, 4: the home is not a tab, and a layout saved with one is started again, so opening it beside must not write one.
test("PFG-23 the project home opened beside is a pane with no tab of its own, and the saved layout is read back whole", () => {
  for (const itemId of [undefined, "any"]) {
    const ops = grouped(), state = ops.create(), left = ops.focused(state);
    ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
    ops.openBeside(state, "home", itemId, itemId);
    const right = ops.focused(state);
    assert.equal(state.panes.length, 2);
    assert.notEqual(right.id, left.id);
    assert.deepEqual([right.tabs, right.activeTabId, ops.shownPlugin(right)], [[], null, "home"]);
    assert.equal(left.tabs.find((tab) => tab.id === left.activeTabId)?.itemId, "CORE", "the pane it came from keeps what it showed");
    const saved = JSON.parse(JSON.stringify(state));
    assert.equal(isCurrentTabWorkspace(saved), true);
    ops.normalizeLayout(saved);
    assert.deepEqual(saved, JSON.parse(JSON.stringify(state)), "both panes and their tabs come back as they were");

    // Into a pane already on the right: its tabs stay, and the home shows in front of them.
    ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
    const tabs = right.tabs.map((tab) => tab.id);
    state.focusedPaneId = left.id;
    ops.openBeside(state, "home", itemId, itemId);
    assert.equal(state.panes.length, 2);
    assert.deepEqual([ops.focused(state).id, right.tabs.map((tab) => tab.id), ops.shownPlugin(right)], [right.id, tabs, "home"]);
    assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
  }
});

test("opening beside puts a second item of the same plugin in a pane to the right, and reuses that pane afterwards", () => {
  const state = ops.create();
  ops.openItem(state, CODING_PLUGIN_ID, "session-a", "A");
  const left = ops.focused(state);
  ops.openBeside(state, CODING_PLUGIN_ID, "session-b", "B");
  assert.equal(state.panes.length, 2);
  const right = ops.focused(state);
  assert.notEqual(right.id, left.id);
  assert.equal(ops.activeTab(state)?.itemId, "session-b");
  assert.equal(left.tabs.find((tab) => tab.id === left.activeTabId)?.itemId, "session-a", "the pane it came from keeps showing its session");
  assert.deepEqual(state.layout.tree.children.map((child: { paneId: string }) => child.paneId), [left.id, right.id]);
  assert.equal(state.layout.tree.direction, "row");
  // From the left pane again, the next item goes into the pane already on the right rather than a third one.
  state.focusedPaneId = left.id;
  ops.openBeside(state, CODING_PLUGIN_ID, "session-c", "C");
  assert.equal(state.panes.length, 2);
  assert.equal(ops.focused(state).id, right.id);
  assert.equal(ops.activeTab(state)?.itemId, "session-c");
  // Without an item, the plugin's own view (its session list) opens beside.
  ops.openBeside(state, CODING_PLUGIN_ID);
  assert.equal(state.panes.length, 3, "the right-most pane has nothing to its right, so a new pane opens");
  assert.equal(ops.focused(state).viewPlugin, CODING_PLUGIN_ID);
  assert.equal(ops.activeTab(state), null);
});

// specs/archive/page-interaction-flow: the pane's shown plugin is always the plugin of what it shows.
test("activating an item tab makes that tab's plugin the shown plugin", () => {
  const state = ops.create();
  const inbox = ops.openItem(state, INBOX_PLUGIN_ID, "entry-1", "来源故障");
  ops.openPlugin(state, FEED_PLUGIN_ID);
  assert.equal(ops.focused(state).viewPlugin, FEED_PLUGIN_ID);
  ops.activate(state, state.focusedPaneId, inbox.id);
  assert.equal(ops.focused(state).viewPlugin, INBOX_PLUGIN_ID);
  assert.equal(ops.shownPlugin(ops.focused(state)), INBOX_PLUGIN_ID);
  // A restored pane whose shown plugin went stale is corrected on normalisation.
  ops.focused(state).viewPlugin = FEED_PLUGIN_ID;
  ops.normalizeLayout(state);
  assert.equal(ops.focused(state).viewPlugin, INBOX_PLUGIN_ID);
});

test("closing the item tab being read shows its own plugin's page, not the page shown before it", () => {
  const state = ops.create();
  const inbox = ops.openItem(state, INBOX_PLUGIN_ID, "entry-1", "来源故障");
  ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.activate(state, state.focusedPaneId, inbox.id);
  ops.closeTab(state, state.focusedPaneId, inbox.id);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.focused(state).viewPlugin, INBOX_PLUGIN_ID);
});

test("choosing a tab steps out of a cover, and entering the project does too", () => {
  const state = ops.create();
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.setExclusive(state, "settings");
  ops.activate(state, state.focusedPaneId, doc.id);
  assert.equal(state.exclusive, null);
  ops.closeTab(state, state.focusedPaneId, doc.id);
  ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.setExclusive(state, "project-settings");
  ops.landAtProjectRoot(state);
  assert.equal(state.exclusive, null);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
});

test("shownPlugin names home for a pane on the project home and the plugin for its page", () => {
  const state = ops.create();
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
  ops.openPlugin(state, LINGGUANG_PLUGIN_ID);
  assert.equal(ops.shownPlugin(ops.focused(state)), LINGGUANG_PLUGIN_ID);
});

const grouped = () => withLayout(withSidePane(withPluginGroups(createTabWorkspaceOps(), settlePluginTabs, isLoosePluginTab)));
const strip = (pane: WorkspacePane) => pane.tabs.map((tab) => tab.kind === "item" ? tab.plugin + ":" + tab.itemId : tab.plugin);

test("PTG-01 PTG-02 opening plugins leaves one plugin tab each; choosing one shows that plugin's page", () => {
  const ops = grouped();
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  const feed = ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.openPlugin(state, FEED_PLUGIN_ID);
  const pane = ops.focused(state);
  assert.deepEqual(strip(pane), [GOALS_PLUGIN_ID, FEED_PLUGIN_ID]);
  assert.equal(feed.kind, "plugin");
  assert.equal(pane.viewPlugin, FEED_PLUGIN_ID);
  assert.equal(pane.activeTabId, null);
  ops.activate(state, pane.id, pane.tabs.find((tab) => tab.plugin === GOALS_PLUGIN_ID)!.id);
  assert.equal(pane.viewPlugin, GOALS_PLUGIN_ID);
  assert.equal(pane.activeTabId, null);
  assert.equal(ops.shownPlugin(pane), GOALS_PLUGIN_ID);
});

test("PTG-03 an item joins its plugin's group behind the items already there; a new group opens beside the current one", () => {
  const ops = grouped();
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  ops.openItem(state, INBOX_PLUGIN_ID, "i1", "来信");
  ops.openItem(state, GOALS_PLUGIN_ID, "g2", "节奏");
  assert.deepEqual(strip(ops.focused(state)), [GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}:g1`, `${GOALS_PLUGIN_ID}:g2`, INBOX_PLUGIN_ID, `${INBOX_PLUGIN_ID}:i1`, FEED_PLUGIN_ID]);
  assert.equal(ops.activeTab(state)?.itemId, "g2");
});

test("PTG-04 a tab in a user group leaves its plugin group; pinned tabs join no group", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  const g2 = ops.openItem(state, GOALS_PLUGIN_ID, "g2", "节奏");
  ops.addTabToNewGroup(state, paneId, g2.id);
  const pane = ops.focused(state);
  assert.ok(g2.groupId);
  assert.equal(isLoosePluginTab(g2), false);
  assert.deepEqual(ops.pluginGroup(pane, GOALS_PLUGIN_ID).map((tab) => tab.itemId || tab.kind), ["plugin", "g1"]);
  const g1 = pane.tabs.find((tab) => tab.itemId === "g1")!;
  ops.togglePinned(state, paneId, g1.id);
  assert.equal(isLoosePluginTab(g1), false);
  assert.equal(pane.tabs[0].id, g1.id);
});

test("PRR-07 a pinned plugin tab is not an automatic-group head and closes only itself", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  const pane = ops.focused(state);
  const head = pane.tabs.find((tab) => tab.kind === "plugin" && tab.plugin === GOALS_PLUGIN_ID)!;
  ops.togglePinned(state, paneId, head.id);
  const item = ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  assert.equal(pane.tabs.filter((tab) => tab.kind === "plugin" && tab.plugin === GOALS_PLUGIN_ID).length, 1, "no second plugin tab");
  assert.deepEqual(ops.pluginGroup(pane, GOALS_PLUGIN_ID).map((tab) => tab.id), [item.id], "the pinned head is not part of the automatic group");
  const record = ops.closePluginGroup(state, paneId, GOALS_PLUGIN_ID);
  assert.deepEqual(record.tabs.map((entry) => entry.tab.id), [head.id], "closing the pinned tab closes only it");
  assert.ok(pane.tabs.some((tab) => tab.id === item.id), "the loose item stays");
});

test("PTG-05 closing a plugin tab closes its group, and reopening puts every tab back in order", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  ops.openItem(state, FEED_PLUGIN_ID, "f1", "日报");
  const shown = ops.openItem(state, FEED_PLUGIN_ID, "f2", "周报");
  const head = ops.focused(state).tabs.find((tab) => tab.kind === "plugin" && tab.plugin === FEED_PLUGIN_ID)!;
  const record = ops.closePluginGroup(state, paneId, FEED_PLUGIN_ID);
  const pane = ops.focused(state);
  assert.deepEqual(strip(pane), [GOALS_PLUGIN_ID]);
  assert.equal(ops.shownPlugin(pane), GOALS_PLUGIN_ID);
  ops.reopenPluginGroup(state, record);
  assert.deepEqual(strip(pane), [GOALS_PLUGIN_ID, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}:f1`, `${FEED_PLUGIN_ID}:f2`]);
  assert.equal(pane.activeTabId, shown.id);
  ops.closeTab(state, paneId, head.id);
  assert.deepEqual(strip(pane), [GOALS_PLUGIN_ID]);
});

test("PTG-08 a saved plugin page without its plugin tab gets one, and plugin tabs pass the saved-state check", () => {
  const ops = grouped();
  const base = withLayout(withSidePane(createTabWorkspaceOps()));
  const saved = base.create();
  base.openItem(saved, GOALS_PLUGIN_ID, "g1", "发布");
  base.openPlugin(saved, INBOX_PLUGIN_ID);
  assert.equal(isCurrentTabWorkspace(saved), true);
  ops.normalizeLayout(saved);
  assert.deepEqual(strip(ops.focused(saved)), [GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}:g1`, INBOX_PLUGIN_ID]);
  ops.togglePluginGroup(saved, saved.focusedPaneId, GOALS_PLUGIN_ID);
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(saved))), true);
  const tampered = JSON.parse(JSON.stringify(saved));
  tampered.panes[0].tabs.find((tab: WorkspaceTab) => tab.kind === "item").collapsed = true;
  assert.deepEqual(readTabWorkspace(tampered), JSON.parse(JSON.stringify(saved)), "only a plugin tab folds");
});

test("a plugin tab dragged to another pane takes its group, and the pane it left stops showing it", () => {
  const ops = grouped();
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.openItem(state, FEED_PLUGIN_ID, "f1", "日报");
  ops.openBeside(state, GOALS_PLUGIN_ID);
  const right = state.focusedPaneId;
  const head = state.panes.find((pane) => pane.id === left)!.tabs.find((tab) => tab.kind === "plugin")!;
  ops.moveTab(state, left, head.id, right, null);
  assert.equal(ops.viewTab(state, right)?.id, head.id);
  assert.deepEqual(strip(state.panes.find((pane) => pane.id === right)!), [GOALS_PLUGIN_ID, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}:f1`]);
  // With no home tab to hold it (07-S2), the pane it left had nothing else and closed.
  assert.equal(state.panes.some((pane) => pane.id === left), false);
  assert.equal(state.panes.some((pane) => pane.viewPlugin === FEED_PLUGIN_ID && pane.id !== right), false);
});

test("PTG-11 moving the last plugin to its own edge keeps a usable project home and carries the active record", () => {
  for (const edge of ["left", "top", "right", "bottom"]) for (const withItems of [true, false]) {
    const ops = grouped();
    const state = ops.create();
    const source = ops.focused(state);
    const head = ops.openPlugin(state, PAGES_PLUGIN_ID);
    if (withItems) ops.openItem(state, PAGES_PLUGIN_ID, "a", "First");
    const current = withItems ? ops.openItem(state, PAGES_PLUGIN_ID, "b", "Second") : head;
    const ids = source.tabs.map(tab => tab.id);
    ops.splitPane(state, source.id, edge, "move", source.id, head.id);
    assert.equal(state.panes.length, 2);
    assert.equal(state.panes[["left", "top"].includes(edge) ? 1 : 0].id, source.id);
    assert.equal(ops.shownPlugin(source), "home");
    assert.equal(source.tabs.length, 0);
    assert.deepEqual(ops.focused(state).tabs.map(tab => tab.id), ids);
    assert.equal(ops.viewTab(state, state.focusedPaneId)?.id, current.id);
    assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
    ops.moveTab(state, state.focusedPaneId, head.id, source.id);
    assert.equal(state.panes.length, 1, "merging into another pane still removes the empty source");
    assert.deepEqual(source.tabs.map(tab => tab.id), ids);
    assert.equal(ops.viewTab(state, source.id)?.id, head.id, "merging selects the dragged head");
  }
});

test("PTG-11 splitting a pinned or manually grouped plugin leaves its independent records behind", () => {
  for (const mode of ["pinned", "manual"]) {
    const ops = grouped();
    const state = ops.create();
    const original = ops.focused(state);
    const plugin = ops.openPlugin(state, PAGES_PLUGIN_ID);
    if (mode === "pinned") ops.togglePinned(state, original.id, plugin.id);
    else ops.addTabToNewGroup(state, original.id, plugin.id);
    const active = ops.openItem(state, PAGES_PLUGIN_ID, "page", "Contents");
    ops.splitPane(state, original.id, "left", "move", original.id, plugin.id);
    assert.deepEqual(ops.focused(state).tabs.map(tab => tab.id), [plugin.id]);
    assert.equal(ops.viewTab(state, original.id)?.id, active.id);
    assert.equal(original.tabs.filter(tab => tab.kind === "plugin").length, 1);
    assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
  }
});

test("a plugin tab split off to an edge takes its group into the new pane", () => {
  const ops = grouped();
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  ops.openItem(state, FEED_PLUGIN_ID, "f1", "日报");
  const head = ops.focused(state).tabs.find((tab) => tab.kind === "plugin" && tab.plugin === FEED_PLUGIN_ID)!;
  ops.splitPane(state, left, "right", "move", left, head.id);
  const right = state.panes.find((pane) => pane.id !== left)!;
  assert.deepEqual(strip(right), [FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}:f1`]);
  assert.deepEqual(strip(state.panes.find((pane) => pane.id === left)!), [GOALS_PLUGIN_ID]);
});

const heads = (pane: WorkspacePane) => pane.tabs.filter((tab) => tab.kind === "plugin").map((tab) => tab.plugin);

test("PTG-02 Alt-dragging a plugin tab in its own pane shows that plugin and does not double its plugin tab", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  const pane = ops.focused(state);
  const head = pane.tabs.find((tab) => tab.kind === "plugin")!;
  ops.moveTab(state, paneId, head.id, paneId, pane.tabs[0].id, true);
  assert.deepEqual(strip(pane), [GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}:g1`]);
  assert.equal(pane.tabs.find((tab) => tab.kind === "plugin")!.id, head.id, "the plugin tab that was there stays");
  assert.equal(ops.shownPlugin(pane), GOALS_PLUGIN_ID);
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
});

test("PTG-02 Alt-dragging a plugin tab to a pane that has that plugin shows it there, with one plugin tab", () => {
  const ops = grouped();
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  ops.openBeside(state, GOALS_PLUGIN_ID);
  const right = state.focusedPaneId;
  const rightPane = state.panes.find((pane) => pane.id === right)!;
  ops.openPlugin(state, FEED_PLUGIN_ID);
  const head = state.panes.find((pane) => pane.id === left)!.tabs.find((tab) => tab.kind === "plugin")!;
  ops.moveTab(state, left, head.id, right, null, true);
  assert.deepEqual(heads(rightPane), [GOALS_PLUGIN_ID, FEED_PLUGIN_ID]);
  assert.equal(ops.shownPlugin(rightPane), GOALS_PLUGIN_ID);
  assert.deepEqual(strip(state.panes.find((pane) => pane.id === left)!), [GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}:g1`], "a copy leaves the source as it was");
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
});

test("PTG-02 a plugin's group moved to a pane that has that plugin joins its group there; a record open in both is not doubled", () => {
  const ops = grouped();
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  ops.openItem(state, GOALS_PLUGIN_ID, "g2", "节奏");
  ops.openBeside(state, GOALS_PLUGIN_ID);
  const right = state.focusedPaneId;
  ops.openItem(state, GOALS_PLUGIN_ID, "g2", "节奏");
  const rightPane = state.panes.find((pane) => pane.id === right)!;
  const kept = rightPane.tabs.find((tab) => tab.kind === "plugin")!;
  const head = state.panes.find((pane) => pane.id === left)!.tabs.find((tab) => tab.kind === "plugin")!;
  ops.moveTab(state, left, head.id, right, null);
  assert.deepEqual(heads(rightPane), [GOALS_PLUGIN_ID]);
  assert.equal(rightPane.tabs.find((tab) => tab.kind === "plugin")!.id, kept.id, "the group joins the plugin tab that was there");
  assert.deepEqual(strip(rightPane).filter((key) => key.startsWith(`${GOALS_PLUGIN_ID}:`)).sort(), [`${GOALS_PLUGIN_ID}:g1`, `${GOALS_PLUGIN_ID}:g2`]);
  assert.equal(state.panes.some((pane) => pane.id === left), false, "the pane it left had nothing else and closed");
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
  // Closing the plugin tab now closes the whole group: nothing is left half open.
  ops.closePluginGroup(state, right, GOALS_PLUGIN_ID);
  assert.deepEqual(strip(rightPane).filter((key) => key.startsWith(GOALS_PLUGIN_ID)), []);
});

test("PTG-02 a saved pane with two plugin tabs of one plugin fails the saved-state check", () => {
  const ops = grouped();
  const state = ops.create();
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  const saved = JSON.parse(JSON.stringify(state));
  const pane = saved.panes[0];
  pane.tabs.push({ ...pane.tabs.find((tab: WorkspaceTab) => tab.kind === "plugin"), id: "t-double" });
  assert.equal(isCurrentTabWorkspace(saved), false);
});

// The right side (decision 101): the blocks open beside the work, one under another, each once (PFG-22, PFG-24).
const SHELF = `plugin:${SHELF_PLUGIN_ID}/main`, LINGGUANG = `plugin:${LINGGUANG_PLUGIN_ID}/main`;
const sideViews = [
  { key: SHELF, plugin: SHELF_PLUGIN_ID, title: "Shelf" },
  { key: LINGGUANG, plugin: LINGGUANG_PLUGIN_ID, title: "灵光" },
  { key: "files", plugin: "", title: "资料" },
  { key: "browser", plugin: "", title: "浏览器" },
];
const sideKeys = (state: WorkspaceState) => state.side.blocks.map((block) => block.itemId);

test("PFG-22 switching tools preserves their identities, recent order and manual width", () => {
  const state = ops.create();
  assert.deepEqual(state.side, { id: "side", blocks: [], recent: [], open: false, width: null });
  ops.openSide(state, "browser", sideViews);
  ops.openSide(state, SHELF, sideViews);
  ops.openSide(state, "files", sideViews);
  assert.deepEqual(sideKeys(state), ["browser", SHELF, "files"]);
  assert.equal(state.side.open, true);
  ops.touchSide(state, "browser");
  ops.setSideWidth(state, 411.6);
  const saved: WorkspaceState = JSON.parse(JSON.stringify(state));
  assert.equal(isCurrentTabWorkspace(saved), true);
  assert.equal(saved.side.width, 412);
  assert.equal(ops.sideFront(saved).itemId, "browser", "the one touched last is in front, where it stands does not change");
  assert.deepEqual(saved.side.recent, [saved.side.blocks[1].id, saved.side.blocks[2].id, saved.side.blocks[0].id]);
  // Put away together and brought back as they were.
  ops.setSideOpen(saved, false);
  assert.deepEqual(sideKeys(saved), ["browser", SHELF, "files"]);
  ops.setSideOpen(saved, true);
  assert.deepEqual(saved.side.recent, [saved.side.blocks[1].id, saved.side.blocks[2].id, saved.side.blocks[0].id]);
  assert.equal(ops.setSideWidth(saved, null), null, "back to the page's own width");
});

test("PFG-22 a side with no blocks cannot be open, and closing the last one puts the column away", () => {
  const state = ops.create();
  assert.equal(ops.setSideOpen(state, true), false);
  ops.openSide(state, "files", sideViews);
  const record = ops.closeSide(state, ops.sideFront(state).id);
  assert.equal(state.side.open, false);
  assert.equal(record.collapsed, true);
  assert.equal(ops.sideFront(state), null);
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
  ops.reopenSide(state, record);
  assert.equal(state.side.open, true, "putting back the block whose close put the column away shows it again");
  ops.openSide(state, "browser", sideViews);
  ops.setSideOpen(state, false);
  ops.reopenSide(state, ops.closeSide(state, ops.sideFront(state).id));
  assert.equal(state.side.open, false, "one closed while the column was away comes back with it still away");
});

test("PFG-24 opening a view that is already there brings that block to the front, open, where it stands", () => {
  const state = ops.create();
  const shelf = ops.openSide(state, SHELF, sideViews);
  ops.openSide(state, "browser", sideViews);
  assert.equal(ops.openSide(state, SHELF, sideViews).id, shelf.id);
  assert.deepEqual(sideKeys(state), [SHELF, "browser"]);
  assert.equal(state.side.open, true);
  assert.equal(ops.sideFront(state).id, shelf.id);
  assert.equal(ops.openSide(state, "plugin:missing/view", sideViews), null, "a view the page does not offer is not opened");
});

test("PFG-22 closing a block is undone in place, and an open of the same view meanwhile is not doubled", () => {
  const state = ops.create();
  for (const view of sideViews) ops.openSide(state, view.key, sideViews);
  const files = state.side.blocks[2];
  const record = ops.closeSide(state, files.id);
  assert.equal(record.side, true);
  assert.deepEqual(sideKeys(state), [SHELF, LINGGUANG, "browser"]);
  assert.equal(ops.sideFront(state).itemId, "browser");
  ops.reopenSide(state, record);
  assert.deepEqual(sideKeys(state), [SHELF, LINGGUANG, "files", "browser"]);
  assert.equal(ops.sideFront(state).id, files.id);
  const twice = ops.closeSide(state, files.id);
  ops.openSide(state, "files", sideViews);
  ops.reopenSide(state, twice);
  assert.deepEqual(sideKeys(state), [SHELF, LINGGUANG, "browser", "files"]);
});

test("PFG-22 the views a page offers settle the side: a gone view's block leaves unless it is held, and none is opened for the person", () => {
  const state = ops.create();
  ops.syncSide(state, sideViews);
  assert.deepEqual(sideKeys(state), [], "what is offered is in the tools; a block is there because someone opened it");
  ops.openSide(state, SHELF, sideViews);
  ops.openSide(state, LINGGUANG, sideViews);
  const left = sideViews.filter((view) => view.key !== SHELF && view.key !== LINGGUANG);
  ops.syncSide(state, left, (block: WorkspaceTab) => block.plugin === SHELF_PLUGIN_ID);
  assert.deepEqual(sideKeys(state), [SHELF], "a plugin taken out of the space keeps its block, the other one's is gone");
  assert.equal(ops.sideFront(state).itemId, SHELF);
  ops.syncSide(state, left);
  assert.deepEqual([sideKeys(state), state.side.recent, state.side.open], [[], [], false]);
});

test("PFG-22 口径 4 a saved layout without the side, or with a side of another shape, is not read", () => {
  const plain = createTabWorkspaceOps().create();
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(plain))), false, "a layout saved before the side joined is started again");
  for (const alter of ([
    (state) => { state.side.open = "true"; },
    (state) => { Reflect.set(state.side, "width", "420"); },
    (state) => { Reflect.set(state.side, "recent", [1]); },
    (state) => { state.side.blocks.push({ ...state.side.blocks[0], id: "t-double" }); },
    (state) => { state.side.blocks[0].kind = "item"; },
    (state) => { state.side.blocks[0].kind = "pane"; },
    (state) => { state.side.id = "pane-2"; },
  ] as Array<(state: WorkspaceState) => void>)) {
    const state = ops.create();
    ops.openSide(state, "browser", sideViews);
    assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
    alter(state);
    assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), false);
  }
});

// 07-S2 (specs/product-flow-governance §4.6.2 S2; 口径 2, 8): recall, moving a tab to the right and back, 独看 and merging.
test("PFG-24 locate finds an open view in the focused pane first, then another pane, then the right side", () => {
  const ops = grouped();
  const state = ops.create();
  const left = state.focusedPaneId;
  ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  ops.openBeside(state, GOALS_PLUGIN_ID);
  const right = state.focusedPaneId;
  assert.deepEqual(ops.locate(state, GOALS_PLUGIN_ID), { paneId: right });
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC"), { paneId: left }, "an item open in the other pane is found there");
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID), { paneId: left }, "its plugin's page is where its plugin tab is");
  assert.equal(ops.locate(state, FEED_PLUGIN_ID), null);
  state.focusedPaneId = left;
  ops.openPlugin(state, GOALS_PLUGIN_ID);
  assert.deepEqual(ops.locate(state, GOALS_PLUGIN_ID), { paneId: left }, "the focused pane wins");
  ops.moveToSide(state, left, state.panes.find((pane) => pane.id === left)!.tabs.find((tab) => tab.itemId === "DOC")!.id);
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC"), { side: `pane:${PAGES_PLUGIN_ID}:item:DOC` });
});

test("91B-0a the same plugin page and the same record have separate places in two panes across reloads", () => {
  const ops = grouped();
  for (const item of [false, true]) {
    const state = ops.create(), left = ops.focused(state);
    const original = item ? ops.openItem(state, PAGES_PLUGIN_ID, "DOC") : ops.openPlugin(state, PAGES_PLUGIN_ID);
    ops.splitPane(state, left.id, "right", "copy");
    const right = ops.focused(state);
    const copy = right.tabs.find(tab => tab.kind === original.kind && tab.plugin === original.plugin && tab.itemId === original.itemId);
    assert.ok(copy);
    assert.notEqual(copy.id, original.id);
    const saved: WorkspaceState = JSON.parse(JSON.stringify(state));
    assert.ok(isCurrentTabWorkspace(saved));
    ops.normalizeLayout(saved);
    assert.equal(ops.viewTab(saved, left.id)?.id, original.id);
    assert.equal(ops.viewTab(saved, right.id)?.id, copy.id);
    const moved = ops.moveToSide(saved, left.id, original.id);
    assert.equal(moved.id, original.id);
    assert.equal(ops.moveToMain(saved, moved.id).id, copy.id, "recalling a copy already in the focused pane keeps its place");
  }
});

test("PFG-22 a main tab moved to the right keeps its record and view, opens the side on it, and goes back to the focused pane", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  ops.writeView(state, paneId, "outline", doc.id);
  ops.openItem(state, PAGES_PLUGIN_ID, "DOC2", "Other");
  const moved = ops.moveToSide(state, paneId, doc.id);
  assert.deepEqual({ ...moved }, { id: doc.id, kind: "pane", plugin: PAGES_PLUGIN_ID, itemId: `pane:${PAGES_PLUGIN_ID}:item:DOC`, title: "Doc", item: "DOC", view: "outline" });
  assert.equal(state.side.open, true);
  assert.equal(ops.sideFront(state).id, doc.id);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.itemId === "DOC"), false, "it left the pane");
  const saved = JSON.parse(JSON.stringify(state));
  assert.equal(isCurrentTabWorkspace(saved), true);
  ops.syncSide(saved, sideViews);
  assert.ok(saved.side.blocks.some((tab: WorkspaceTab) => tab.id === doc.id), "a moved tab is not a view the page offers: settling keeps it");
  assert.equal(ops.moveToSide(saved, paneId, doc.id), null, "moving it again from the pane is nothing: it is not there");
  const back = ops.moveToMain(saved, doc.id);
  assert.equal(back.id, doc.id);
  assert.equal(ops.viewTab(saved, paneId)?.id, doc.id);
  assert.equal(back.itemId, "DOC");
  assert.equal(ops.activeTab(saved)!.itemId, "DOC");
  assert.equal(ops.readView(saved, paneId), "outline");
  assert.deepEqual(saved.side.blocks, []);
});

test("PFG-22 a plugin page moves to the right alone; a plugin tab with records behind it does not move", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  const original = ops.openPlugin(state, FEED_PLUGIN_ID);
  const moved = ops.moveToSide(state, paneId);
  assert.equal(moved.id, original.id);
  assert.equal(moved.itemId, `pane:${FEED_PLUGIN_ID}:plugin`);
  assert.equal(ops.focused(state).tabs.some((tab) => tab.plugin === FEED_PLUGIN_ID), false);
  assert.equal(ops.shownPlugin(ops.focused(state)), "home");
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  const head = ops.focused(state).tabs.find((tab) => tab.kind === "plugin")!;
  assert.equal(ops.moveToSide(state, paneId, head.id), null);
  ops.moveToMain(state, moved.id);
  assert.equal(ops.viewTab(state, paneId)?.id, original.id);
  assert.equal(ops.shownPlugin(ops.focused(state)), FEED_PLUGIN_ID);
});

test("PFG-22 口径 2 独看 shows only the focused pane, collapses the side, and brings both back", () => {
  const ops = grouped();
  const state = ops.create();
  ops.openSide(state, "files", sideViews);
  ops.setSideOpen(state, false);
  assert.equal(ops.toggleSolo(state), false, "one pane and a collapsed side: nothing to step aside");
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  ops.openBeside(state, PAGES_PLUGIN_ID);
  ops.setSideOpen(state, true);
  const focused = state.focusedPaneId;
  assert.equal(ops.toggleSolo(state), true);
  assert.deepEqual(state.solo, { paneId: focused, side: true });
  assert.equal(state.exclusive, null, "独看 is not a cover");
  assert.equal(state.side.open, false);
  assert.equal(state.panes.length, 2, "the other pane keeps its place");
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
  ops.settleSolo(state);
  assert.ok(state.solo, "nothing changed: still alone");
  assert.equal(ops.toggleSolo(state), false);
  assert.equal(state.solo, null);
  assert.equal(state.side.open, true, "the side it collapsed opens again");
  // Going to another pane ends it too.
  ops.toggleSolo(state);
  state.focusedPaneId = state.panes.find((pane) => pane.id !== focused)!.id;
  ops.settleSolo(state);
  assert.equal(state.solo, null);
  assert.equal(state.side.open, true);
});

test("merging puts every pane's tabs into the focused one, which keeps what it shows", () => {
  const ops = grouped();
  const state = ops.create();
  ops.openItem(state, GOALS_PLUGIN_ID, "g1", "发布");
  ops.openBeside(state, PAGES_PLUGIN_ID, "DOC", "Doc");
  ops.splitPane(state, state.focusedPaneId, "bottom", "copy");
  const into = state.focusedPaneId;
  ops.mergePanes(state);
  assert.equal(state.panes.length, 1);
  assert.equal(state.panes[0].id, into);
  assert.equal(ops.activeTab(state)!.itemId, "DOC");
  assert.deepEqual(strip(state.panes[0]).sort(), [GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}:g1`, PAGES_PLUGIN_ID, `${PAGES_PLUGIN_ID}:DOC`]);
  assert.equal(state.layout.tree.paneId, into);
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);
});

test("MLN-05 / PFG-22 the shared Matters tab is read back from a saved layout", () => {
  const state = ops.create();
  const pane = state.panes[0];
  pane.tabs.push({ id: "system:matters", kind: "system", owner: "matters", plugin: "", itemId: "line", title: "事项" });
  pane.activeTabId = "system:matters";
  ops.openPlugin(state, TODO_PLUGIN_ID);
  assert.equal(isCurrentTabWorkspace(JSON.parse(JSON.stringify(state))), true);

  // Invalid system tab shapes are still rejected.
  const badOwner = JSON.parse(JSON.stringify(state));
  badOwner.panes[0].tabs[0].owner = "";
  assert.equal(isCurrentTabWorkspace(badOwner), false);
  const badPlugin = JSON.parse(JSON.stringify(state));
  badPlugin.panes[0].tabs[0].plugin = TODO_PLUGIN_ID;
  assert.equal(isCurrentTabWorkspace(badPlugin), false);
});

test("PTG-13 splitting the only system page keeps the saved layout readable, including an Option drop", () => {
  const ops = grouped();
  for (const mode of ["move", "copy"]) {
    const state = ops.create(), source = ops.focused(state);
    const tab = { id: "system:one", kind: "system", owner: "matters", plugin: "", itemId: "line", title: "事项" };
    source.tabs.push(tab);
    source.activeTabId = tab.id;
    ops.splitPane(state, source.id, "right", mode, source.id, tab.id);
    const restored = JSON.parse(JSON.stringify(state));
    assert.ok(isCurrentTabWorkspace(restored));
    assert.equal(restored.panes.length, 2);
    assert.deepEqual(ops.activeTab(restored), tab);
    assert.equal(ops.shownPlugin(restored.panes[0]), "home");
    assert.equal(restored.panes[0].tabs.length, 0);
  }
});

test("PTG-11 a group drop affects only the dragged tab or its copy, including a drop back in place", () => {
  const ops = grouped(), state = ops.create(), pane = ops.focused(state);
  const first = ops.openItem(state, PAGES_PLUGIN_ID, "X");
  ops.addTabToNewGroup(state, pane.id, first.id);
  const group = pane.groups[0]!.id;
  const dragged = ops.openItem(state, PAGES_PLUGIN_ID, "A");
  ops.addTabToGroup(state, pane.id, dragged.id, group);
  const other = ops.openItem(state, TODO_PLUGIN_ID, "B");
  const saved = structuredClone(state);
  ops.moveTab(state, pane.id, dragged.id, pane.id, dragged.id, false, group);
  assert.deepEqual(state, saved);
  ops.moveTab(state, pane.id, other.id, pane.id, undefined, true, group);
  assert.equal(other.groupId, undefined);
  assert.notEqual(ops.activeTab(state)?.id, other.id);
  assert.equal(ops.activeTab(state)?.groupId, group);
});

test("a plugin left in the background after closing its record can split beside home", () => {
  const ops = grouped(), state = ops.create();
  const first = ops.focused(state);
  const doc = ops.openItem(state, PAGES_PLUGIN_ID, "guide", "Guide");
  ops.closeTab(state, first.id, doc.id);
  ops.openPlugin(state, "home");
  const tab = first.tabs[0]!;
  ops.splitBeside(state, "right");
  assert.equal(state.panes.length, 2);
  assert.equal(ops.shownPlugin(state.panes[0]!), "home");
  assert.deepEqual(first.tabs, []);
  const second = ops.focused(state);
  assert.equal(ops.shownPlugin(second), PAGES_PLUGIN_ID);
  assert.deepEqual(second.tabs.map(item => item.id), [tab.id]);
});

test("splitting from the strip puts the other thing open here beside what shows, and home when there is nothing else", () => {
  const state = ops.create();
  ops.openItem(state, PAGES_PLUGIN_ID, "guide", "Guide");
  ops.openItem(state, TODO_PLUGIN_ID, "chairs", "Chairs");
  const first = ops.focused(state)!, shown = first.activeTabId;
  ops.splitBeside(state, "right");
  assert.equal(state.panes.length, 2);
  const second = ops.focused(state)!;
  assert.deepEqual(second.tabs.map(tab => tab.itemId), ["guide"], "moved, not doubled");
  assert.equal(state.panes.find(pane => pane.id === first.id)?.activeTabId, shown, "what was shown still shows");
  assert.equal(ops.splitDirection(state), "row");
  ops.turnSplit(state);
  assert.equal(ops.splitDirection(state), "column", "the same two panes, one over the other");
  assert.deepEqual(state.panes.map(pane => pane.tabs.map(tab => tab.itemId)), [["chairs"], ["guide"]]);

  const alone = ops.create();
  ops.openItem(alone, PAGES_PLUGIN_ID, "guide", "Guide");
  ops.splitBeside(alone, "bottom");
  const home = ops.focused(alone)!;
  assert.deepEqual([alone.panes.length, home.tabs.length, home.activeTabId, home.viewPlugin], [2, 0, null, null]);

  // A page of the platform's own has no second copy to leave behind: it stays where it is.
  const page = ops.create(), pane = ops.focused(page)!;
  pane.tabs.push({ id: "system:one", kind: "system", owner: "reference", plugin: "", itemId: "one", title: "One" });
  pane.activeTabId = "system:one";
  ops.splitBeside(page, "right");
  assert.deepEqual(page.panes.map(({ tabs }) => tabs.map(({ itemId }) => itemId)), [["one"], []]);
});

test("navigating a side pane block updates locate and moveToSide deduping to the current item", () => {
  const ops = grouped();
  const state = ops.create();
  const paneId = state.focusedPaneId;
  const docA = ops.openItem(state, PAGES_PLUGIN_ID, "DOC_A", "Doc A");
  const moved = ops.moveToSide(state, paneId, docA.id);
  assert.equal(moved.item, "DOC_A");
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC_A"), { side: moved.itemId });

  assert.ok(ops.selectSideRecord(state, moved, "DOC_B", "Doc B"));
  assert.equal(ops.locate(state, PAGES_PLUGIN_ID, "DOC_A"), null, "old item is no longer located on the navigated side block");
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC_B"), { side: moved.itemId }, "current navigated item is located on the side block");

  const docB = ops.openItem(state, PAGES_PLUGIN_ID, "DOC_B", "Doc B");
  const deduped = ops.moveToSide(state, paneId, docB.id);
  assert.equal(deduped.id, moved.id, "moving DOC_B to side reuses the existing side block showing DOC_B");
  assert.equal(state.side.blocks.length, 1);
  const again = ops.openItem(state, PAGES_PLUGIN_ID, "DOC_A", "Doc A");
  const separate = ops.moveToSide(state, paneId, again.id);
  assert.notEqual(separate.itemId, moved.itemId);
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC_A"), { side: separate.itemId });
  assert.deepEqual(ops.locate(state, PAGES_PLUGIN_ID, "DOC_B"), { side: moved.itemId });
  assert.ok(readTabWorkspace(state), "the layout still opens with both records");
  const closed = ops.closeSide(state, separate.id);
  assert.ok(ops.selectSideRecord(state, moved, "DOC_A", "Doc A"));
  assert.equal(ops.reopenSide(state, closed).id, moved.id);
  assert.equal(state.side.blocks.length, 1, "Undo reuses the document that is open now");
  const third = ops.openItem(state, PAGES_PLUGIN_ID, "DOC_C", "Doc C");
  const another = ops.moveToSide(state, paneId, third.id);
  assert.ok(ops.selectSideRecord(state, another, "DOC_A"));
  assert.equal(ops.sideFront(state).id, moved.id);
  assert.equal(state.side.blocks.length, 1, "navigating to an open document keeps one frame");
});

for (const locale of ["zh", "en", "ja"]) {
  test(`Session and artifact tabs can reopen in an empty project without appearing in the plugin list (${locale})`, () => {
    const packs = ["workbench", "plugin-builder", "shelf"].map(prefix => shippedPagePack(prefix, locale));
    const text = pageTextForPacks(locale, packs);
    const titles = withPagePacks(locale, packs, () => pluginTabTitles([]));
    const groupedOps = withLayout(withSidePane(withPluginGroups(createTabWorkspaceOps(titles), settlePluginTabs, isLoosePluginTab)));
    const state = groupedOps.create();
    assert.deepEqual(railEntries([], []), []);
    const directory = clientPluginDirectory([]);
    for (const id of ["sessions", "artifacts"]) {
      const entry = directory.find(row => row.id === id);
      assert.ok(entry?.platform);
      assert.equal(entry.order, undefined);
      groupedOps.openPlugin(state, id);
      groupedOps.openPlugin(state, id);
      const closed = groupedOps.closePluginGroup(state, state.focusedPaneId, id);
      assert.equal(closed.tabs.length, 1, "selecting the menu entry again reuses its tab");
      assert.notEqual(groupedOps.shownPlugin(groupedOps.focused(state)), id);
      groupedOps.reopenPluginGroup(state, closed);
      const restored = readTabWorkspace(JSON.parse(JSON.stringify(state)));
      assert.ok(restored);
      const current = groupedOps.shownPlugin(groupedOps.focused(restored));
      assert.equal(current, id);
      assert.equal(groupedOps.pluginTitle(current), text(`workbench.${id}.navigation-name`));
    }
  });
}

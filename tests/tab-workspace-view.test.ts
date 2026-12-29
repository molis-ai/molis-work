import { browserExport } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import * as compiled from "../apps/workbench/dist/tab-workspace-ops.js";
import type { PartitionLabel } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const GLOBAL_SEARCH_FACTORY_SCRIPT = browserExport("shell/global-search", "createGlobalSearch");

const FEED_PLUGIN_ID = builtinPluginUuid("feed");
const GOALS_PLUGIN_ID = builtinPluginUuid("goals");
const PAGES_PLUGIN_ID = builtinPluginUuid("pages");

interface Tab { id: string; plugin: string; kind: string; title: string; itemId?: string; view?: string; pinned?: boolean; groupId?: string }
interface Pane { id: string; tabs: Tab[]; activeTabId: string | null; groups: Array<{ id: string; title: string; color: string; collapsed: boolean }>; viewPlugin: string | null }
interface State { panes: Pane[]; focusedPaneId: string; exclusive: string | null; layout: { direction: string; sizes: number[]; tree?: unknown }; side: { id: string; tabs: unknown[]; activeTabId: string | null; open: boolean; ratio: number; closed: string[] }; solo: { paneId: string; side: boolean } | null }
interface Ops {
  create(): State;
  focused(state: State): Pane;
  activeTab(state: State): Tab | null;
  activate(state: State, paneId: string, tabId: string): State;
  openPlugin(state: State, plugin: string): Tab;
  openItem(state: State, plugin: string, itemId: string, title?: string): Tab;
  readView(state: State, paneId: string, tabId?: string): string | undefined;
  writeView(state: State, paneId: string, view: unknown, tabId?: string): boolean;
  splitPane(state: State, paneId: string, edge: string, mode: string, sourcePaneId?: string, sourceTabId?: string): State;
  moveTab(state: State, from: string, tabId: string, to: string, beforeId?: string | null, copy?: boolean): State;
  togglePinned(state: State, paneId: string, tabId: string): State;
  addTabToNewGroup(state: State, paneId: string, tabId: string): State;
  closePluginGroup(state: State, paneId: string, plugin: string): unknown;
  reopenPluginGroup(state: State, closed: unknown): State;
}

// Call the exact rules shipped in the public browser program, including its grouped-ops composition.
// The shipped composition, withLayout (07-S2: 独看, moves between the main area and the side) outermost.
const fresh = (): Ops => compiled.withLayout(compiled.withSidePane(compiled.withPluginGroups(compiled.createTabWorkspaceOps({}), compiled.settlePluginTabs, compiled.isLoosePluginTab)));
const valid = (value: unknown): boolean => compiled.readTabWorkspace(value) !== null;
const roundTrip = (state: State): State => JSON.parse(JSON.stringify(state));

test("PTG-06 background and split directory openings keep the requested view and its own title after reload", () => {
  const ops = fresh();
  const state = ops.create(), here = state.focusedPaneId, plugin = builtinPluginUuid("jelly");
  const row = "note-1";
  const realm = {
    document: { addEventListener() {}, dispatchEvent() {} }, window: { addEventListener() {} }, CustomEvent: class {},
  };
  const { createPluginGroups } = browserModule("shell/pane-clones", realm);
  const groups = createPluginGroups({ getState: () => state, ops, apply() {}, persist() {} });
  const saved = () => compiled.readTabWorkspace(roundTrip(state))!;
  const event = ops.openItem(state, plugin, row, "Meeting");
  ops.writeView(state, here, "calendar", event.id);
  for (let i = 0; i < 2; i++) groups.openBehind(plugin, row, row, here, "notes");
  const main = ops.focused(saved());
  assert.equal(main.activeTabId, event.id);
  assert.deepEqual(main.tabs.filter((tab: Tab) => tab.itemId === row).map((tab: Tab) => [tab.title, tab.view]),
    [["Meeting", "calendar"], [row, "notes"]]);

  const { createOpenings } = browserModule("shell/tab-workspace-plugins", realm);
  const openings = createOpenings({
    state, ops, openInSide: () => false, panes: { narrow: () => false, apply() {}, persist() {} },
    recordRowOf: () => [plugin, "button", "id"],
    safeQueryAll: () => [{ dataset: { id: row }, getAttribute: () => "Unrelated row" }],
  });
  openings.openBeside(plugin, row, "Meeting", "calendar");
  const right = state.focusedPaneId;
  const split = ops.activeTab(saved())!;
  assert.deepEqual([split.title, split.view], ["Meeting", "calendar"]);
  const working = ops.openItem(state, plugin, "current", "Working");
  ops.activate(state, here, event.id);
  groups.openBehind(plugin, row, row, right, "notes");
  const restored = saved();
  assert.equal(restored.focusedPaneId, here);
  const beside = restored.panes.find((pane: Pane) => pane.id === right)!;
  assert.equal(beside.activeTabId, working.id);
  const reopened = beside.tabs.find((tab: Tab) => tab.id === split.id)!;
  assert.deepEqual([reopened.title, reopened.view], [row, "notes"]);
});

test("JPRV-08 opening a plain item link preserves a saved view in the main and side panes", () => {
  const ops = compiled.withLayout(compiled.withSidePane(compiled.withPluginGroups(compiled.createTabWorkspaceOps({}), compiled.settlePluginTabs, compiled.isLoosePluginTab)));
  const state = ops.create(), pane = ops.focused(state);
  const tab = ops.openItem(state, GOALS_PLUGIN_ID, "plan", "Release");
  ops.writeView(state, pane.id, "work", tab.id);
  const { createOpenings } = browserModule("shell/tab-workspace-plugins", { document: { querySelectorAll: () => [] } });
  const openings = createOpenings({
    state, ops, openInSide: () => false, openItemInSide: () => false, recordRowOf: () => null,
    panesEl: { querySelector: () => null }, panes: { apply() {}, persist() {} }, setMobileView() {}, host: {},
    sidePane: { open: (key: string) => ops.openSide(state, key) },
  });
  const saved = () => compiled.readTabWorkspace(JSON.parse(JSON.stringify(state)));
  openings.openItem(GOALS_PLUGIN_ID, "plan", "Release");
  assert.equal(ops.activeTab(saved()).view, "work");
  ops.moveToSide(state, pane.id, tab.id);
  openings.openItem(GOALS_PLUGIN_ID, "plan", "Release");
  assert.equal(ops.sideFront(saved()).view, "work");
});

test("D17 ui-03: prunePaneClones disposes closed tab clones while preserving all hidden open-tab frames with no eviction cap", () => {
  const ops = fresh();
  const state = ops.create();
  const pane = ops.focused(state);
  const openTabs: Tab[] = [];
  for (let i = 1; i <= 8; i += 1) {
    openTabs.push(ops.openItem(state, "notes", `item-${i}`, `Item ${i}`));
  }
  const activeTab = openTabs.at(-1)!;
  type CloneNode = {
    readonly id: string;
    remove(): void;
    readonly dataset: { paneTab: string; paneKey: string };
    hasAttribute(name: string): boolean;
  };
  const makeClone = (id: string, paneTab: string, paneKey: string): CloneNode => ({
    id,
    remove() { disposed.push(this); },
    dataset: { paneTab, paneKey },
    hasAttribute: name => name === "data-pane-clone",
  });
  const hiddenClones = openTabs.slice(0, -1).map(tab => makeClone(`clone-${tab.id}`, tab.id, `item:notes:${tab.itemId}`));
  const activeClone = makeClone(`clone-${activeTab.id}`, activeTab.id, `item:notes:${activeTab.itemId}`);
  const viewClone = makeClone("clone-view", `${pane.id}:view`, "plugin:notes");
  const closedClone = makeClone("clone-closed", "tab-closed-99", "item:notes:deleted");
  const children: CloneNode[] = [...hiddenClones, activeClone, viewClone, closedClone];
  const disposed: CloneNode[] = [];

  const section = {
    dataset: { tabPane: pane.id },
    querySelector: (selector: string) => (selector === "[data-tab-pane-body]" ? { children } : null),
  };
  const { createClones } = browserModule("shell/pane-clones", { document: { addEventListener() {}, querySelectorAll: () => [] } });
  const { prunePaneClones } = createClones({
    panesEl: { querySelectorAll: (selector: string) => (selector === "[data-tab-pane]" ? [section] : []) },
    panes: { paneById: (id: string) => (id === pane.id ? pane : null),
    paneFrameKey: (targetPane: Pane) => targetPane.activeTabId || `${targetPane.id}:view` },
    ops: { tabKey: (tab: Tab) => `item:${tab.plugin}:${tab.itemId}` },
  });
  prunePaneClones(new Set());
  assert.deepEqual(disposed, [closedClone], "only closed-tab clones are disposed; all 7 hidden open-tab frames, active frame, and view frame survive without KEPT_PANE_FRAMES eviction");
});

test("RAC-2687 generic view is owned by the active item or the default plugin head in the exact pane", () => {
  const ops = fresh(), state = ops.create(), pane = ops.focused(state);
  const head = ops.openPlugin(state, FEED_PLUGIN_ID);
  assert.equal(ops.activeTab(state), null);
  assert.equal(ops.writeView(state, pane.id, "source-a"), true);
  assert.equal(head.view, "source-a");
  assert.equal(ops.readView(state, pane.id), "source-a");
  const item = ops.openItem(state, FEED_PLUGIN_ID, "message-1");
  assert.equal(ops.writeView(state, pane.id, "all"), true);
  assert.equal(item.view, "all");
  assert.equal(ops.readView(state, pane.id, head.id), "source-a");
  const pages = ops.openPlugin(state, PAGES_PLUGIN_ID);
  assert.equal(ops.writeView(state, pane.id, "outline"), true, "the generic owner accepts another plugin's string");
  assert.equal(pages.view, "outline");
  assert.equal(valid(roundTrip(state)), true);
  for (const value of [null, 1, false, {}, []]) assert.equal(ops.writeView(state, pane.id, value), false);
  assert.equal(ops.writeView(state, "missing", "all"), false);
  assert.equal(ops.writeView(state, pane.id, "all", "missing"), false);
  assert.equal(ops.readView(state, "missing"), undefined);
});

test("RAC-2687 Goal Frame is the absent view and work survives grouped pinned nested-pane JSON round trips", () => {
  const ops = fresh(), state = ops.create(), first = ops.focused(state);
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE");
  assert.equal(ops.readView(state, first.id), undefined);
  assert.equal(ops.writeView(state, first.id, "work"), true);
  ops.togglePinned(state, first.id, goal.id);
  const feed = ops.openItem(state, FEED_PLUGIN_ID, "message-1");
  ops.writeView(state, first.id, "source-a", feed.id);
  ops.addTabToNewGroup(state, first.id, feed.id);
  ops.splitPane(state, first.id, "right", "copy", first.id, feed.id);
  const second = ops.focused(state);
  ops.writeView(state, second.id, "all");
  ops.splitPane(state, second.id, "bottom", "copy", second.id, ops.activeTab(state)!.id);
  const saved = roundTrip(state);
  assert.equal(valid(saved), true);
  assert.equal(saved.panes.length, 3);
  assert.equal(ops.readView(saved, first.id, goal.id), "work");
  assert.equal(ops.readView(saved, first.id, feed.id), "source-a");
  assert.equal(ops.readView(saved, second.id), "all");
  assert.equal(saved.panes[0]!.tabs.find(tab => tab.id === goal.id)?.pinned, true);
  assert.ok(saved.panes[0]!.groups.length);
  assert.equal(ops.writeView(saved, first.id, undefined, goal.id), true);
  assert.equal(Object.hasOwn(saved.panes[0]!.tabs.find(tab => tab.id === goal.id)!, "view"), false);
});

test("RAC-2687 a retired field or a view of another shape is left out, in any pane, and the layout stays", () => {
  const ops = fresh(), state = ops.create(), first = ops.focused(state);
  const item = ops.openItem(state, GOALS_PLUGIN_ID, "CORE");
  ops.writeView(state, first.id, "work");
  ops.splitPane(state, first.id, "right", "copy", first.id, item.id);
  for (const field of ["goalView", "feedTask"]) for (const value of [undefined, null, "", "work"]) {
    const stored = roundTrip(state);
    Object.assign(stored.panes[0]!.tabs.find(tab => tab.kind === "item")!, { [field]: value });
    assert.deepEqual(compiled.readTabWorkspace(stored), roundTrip(state), field + " is not read; the view beside it is");
  }
  for (const value of [null, false, 1, {}, []]) {
    const stored = roundTrip(state), expected = roundTrip(state);
    Object.assign(stored.panes[0]!.tabs.find(tab => tab.kind === "item")!, { view: value });
    delete expected.panes[0]!.tabs.find(tab => tab.kind === "item")!.view;
    assert.deepEqual(compiled.readTabWorkspace(stored), expected, "a view is a string or absent");
  }
});

test("RAC-2687 fixed-pane writes cannot follow a later focus or fall back after their pane disappears", () => {
  const ops = fresh(), state = ops.create(), first = ops.focused(state);
  const item = ops.openItem(state, FEED_PLUGIN_ID, "message-1");
  ops.writeView(state, first.id, "source-a");
  ops.splitPane(state, first.id, "right", "copy", first.id, item.id);
  const second = ops.focused(state);
  ops.writeView(state, second.id, "source-b");
  assert.equal(ops.writeView(state, first.id, "all", item.id), true);
  assert.equal(ops.readView(state, first.id, item.id), "all");
  assert.equal(ops.readView(state, second.id), "source-b");
  const before = JSON.stringify(state);
  assert.equal(ops.writeView(state, "closed-pane", "source-c", item.id), false);
  assert.equal(JSON.stringify(state), before);
});

for (const mode of ["copy", "move"]) test(`RAC-2687 splitting a default plugin head by ${mode} retains its view and independent tab identity`, () => {
  const ops = fresh(), state = ops.create(), source = ops.focused(state);
  const head = ops.openPlugin(state, FEED_PLUGIN_ID);
  ops.writeView(state, source.id, "source-a");
  assert.equal(source.activeTabId, null, "exercise the real layout menu's default-sourceTabId branch");
  ops.splitPane(state, source.id, "right", mode);
  const target = ops.focused(state), targetHead = target.tabs.find(tab => tab.kind === "plugin" && tab.plugin === FEED_PLUGIN_ID)!;
  assert.notEqual(target.id, source.id);
  assert.notEqual(targetHead.id, head.id, "the existing default-page split creates its own head");
  assert.equal(target.activeTabId, null);
  assert.equal(ops.readView(state, target.id), "source-a");
  assert.equal(ops.readView(state, source.id, head.id), "source-a");
  ops.writeView(state, target.id, "source-b");
  assert.equal(ops.readView(state, source.id, head.id), "source-a");
  assert.equal(ops.readView(state, target.id), "source-b");
  const before = JSON.stringify(state);
  ops.splitPane(state, "missing-pane", "right", mode, source.id);
  assert.equal(JSON.stringify(state), before, "a rejected split cannot write the source view into the focused neighbour");
  assert.equal(valid(roundTrip(state)), true);
});

test("RAC-2687 copying moving and closing then reopening a plugin group preserve each tab's own view", () => {
  const ops = fresh(), state = ops.create(), first = ops.focused(state);
  const item = ops.openItem(state, FEED_PLUGIN_ID, "message-1");
  ops.writeView(state, first.id, "source-a", item.id);
  const head = first.tabs.find(tab => tab.kind === "plugin" && tab.plugin === FEED_PLUGIN_ID)!;
  ops.writeView(state, first.id, "all", head.id);
  ops.splitPane(state, first.id, "right", "copy", first.id, item.id);
  const second = ops.focused(state), copied = ops.activeTab(state)!;
  assert.equal(copied.view, "source-a");
  ops.writeView(state, second.id, "source-b", copied.id);
  ops.moveTab(state, second.id, copied.id, first.id);
  assert.equal(ops.readView(state, first.id, item.id), "source-a", "merging a duplicate preserves the existing tab's view");
  const closed = ops.closePluginGroup(state, first.id, FEED_PLUGIN_ID);
  assert.ok(closed);
  ops.reopenPluginGroup(state, closed);
  assert.equal(ops.readView(state, first.id, item.id), "source-a");
  assert.equal(ops.readView(state, first.id, head.id), "all");
  assert.equal(valid(roundTrip(state)), true);
});

test("D0037 the shipped divider clamps the snapped ratio to the live pane range", () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const target = (prefix: string) => ({ addEventListener: (type: string, handle: (event: unknown) => void) => listeners.set(prefix + type, handle) });
  const panes = target("panes:"), sash = { ...target("sash:"), dataset: { tabSash: "split" }, classList: { add() {}, remove() {} }, isConnected: true,
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1000 }) }, setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {} };
  const node = { direction: "row", ratio: 0.7 }, root = { classList: { add() {}, remove() {} }, dataset: {} };
  let bounds = [0.55, 0.95];
  const compiled = browserModule("shell/tab-workspace-drag", { window: target("window:"), document: target("document:"), AbortController, ResizeObserver: class { observe() {} disconnect() {} } }).bindSash;
  compiled({ panes, root, find: () => node, sync() {}, persist() {}, range: () => bounds, snap: () => ({ ratio: 0.5, snapped: true }), defaultRatio: 0.5 });
  listeners.get("panes:pointerdown")!({ button: 0, pointerId: 1, clientX: 700, clientY: 0, target: { closest: () => sash }, preventDefault() {} });
  listeners.get("sash:pointermove")!({ pointerId: 1, clientX: 560, clientY: 0, preventDefault() {} });
  assert.equal(node.ratio, 0.55, "a default below the live minimum never escapes the range");
  bounds = [0.1, 0.45];
  listeners.get("sash:pointermove")!({ pointerId: 1, clientX: 440, clientY: 0, preventDefault() {} });
  assert.equal(node.ratio, 0.45, "the maximum is enforced after snapping too");
});

test("the search palette groups the same plugin's results by the labels on the hits, including Home", async () => {
  const input = Object.assign(new EventTarget(), { value: "", removeAttribute() {} });
  const results = Object.assign(new EventTarget(), { innerHTML: "", querySelectorAll: () => [], querySelector: () => null });
  const nodes = new Map<string, EventTarget>([
    ["[data-global-search-dialog]", Object.assign(new EventTarget(), { open: true, querySelector: () => null })],
    ["[data-global-search-form]", new EventTarget()], ["[data-global-search]", input], ["[data-global-search-results]", results],
  ]);
  const document = Object.assign(new EventTarget(), { querySelector: (selector: string) => nodes.get(selector), querySelectorAll: () => [], body: { hasAttribute: () => false } });
  const hit = (id: string, partition_label: PartitionLabel | null) => ({
    hit_id: id, subject: { kind: "note", id }, title: id, plugin_title: "Notes", project_id: partition_label?.partition_id ?? null, partition_label,
  });
  let debounce: (() => void) | undefined;
  let requested = "";
  const palette = vm.runInNewContext("(" + GLOBAL_SEARCH_FACTORY_SCRIPT + ")", {
    document, t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    setTimeout: (callback: () => void) => { debounce = callback; }, clearTimeout() {},
    molisWorkRequest: async (route: string) => {
      requested = route;
      return { hits: [hit("a", { kind: "project", partition_id: "p", title: "Editorial" }),
        hit("b", { kind: "personal", partition_id: "personal" }), hit("c", null)], sources: [] };
    },
  });
  palette({ home: true, route: (path: string) => path, noteSearchActivity() {} });
  input.value = "note";
  input.dispatchEvent(new Event("input"));
  assert.ok(debounce);
  debounce();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requested, "/api/search/query");
  for (const place of ["Editorial", "Personal Space", "Home"]) {
    assert.ok(results.innerHTML.includes("<h3>Notes · " + place + "</h3>"), results.innerHTML);
  }
});

test("shipped global search dedupes hits by plugin and id before the cap", () => {
  const takeSearchHits = browserModule("shell/global-search").takeSearchHits as (
    items: Array<{ plugin: string; id: string; search: string }>, query: string, limit: number,
  ) => Array<{ plugin: string; id: string }>;
  const duplicate = { plugin: "Pages", id: "page-a", search: "jev 的三个待验证问题" };
  const sameTitle = { plugin: "Pages", id: "page-b", search: "jev 的三个待验证问题" };
  const otherPlugin = { plugin: "Feed", id: "page-a", search: "jev 的三个待验证问题" };
  const hits = takeSearchHits([duplicate, duplicate, sameTitle, otherPlugin], "jev", 12);
  assert.deepEqual(Array.from(hits, (item) => [item.plugin, item.id]), [["Pages", "page-a"], ["Pages", "page-b"], ["Feed", "page-a"]]);
  const crowded = [
    { plugin: "Pages", id: "page-a", search: "doc" },
    { plugin: "Pages", id: "page-a", search: "doc" },
    ...Array.from({ length: 12 }, (_, index) => ({ plugin: "Pages", id: "page-" + index, search: "doc" })),
  ];
  const capped = takeSearchHits(crowded, "doc", 12);
  assert.equal(capped.length, 12);
  assert.equal(capped.at(-1)?.id, "page-10");
  assert.equal(takeSearchHits([{ plugin: "Pages", id: "", search: "x" }, { plugin: "Pages", id: "", search: "x" }], "", 8).length, 2);
});

test("shipped layout menu placement stays inside a short viewport and scrolls when taller", () => {
  const placeLayoutMenu = browserModule("shell/tab-workspace-menus").placeLayoutMenu as (
    anchor: { top: number; bottom: number; right: number },
    menu: { width: number; height: number },
    viewport: { width: number; height: number },
  ) => { top: number; left: number; maxHeight: number | null };
  const short = placeLayoutMenu({ top: 4, bottom: 28, right: 240 }, { width: 260, height: 267 }, { width: 1024, height: 340 });
  assert.ok(short.top >= 8 && short.top + 267 <= 340 - 8 && short.maxHeight === null && short.left >= 8 && short.left + 260 <= 1024 - 8);
  const tall = placeLayoutMenu({ top: 4, bottom: 28, right: 240 }, { width: 260, height: 500 }, { width: 1024, height: 340 });
  assert.equal(tall.maxHeight, 340 - 16);
  assert.equal(tall.top, 8);
  assert.ok(tall.top + tall.maxHeight <= 340 - 8);
  const desktop = placeLayoutMenu({ top: 40, bottom: 80, right: 400 }, { width: 260, height: 267 }, { width: 1440, height: 900 });
  assert.equal(desktop.top, 86);
  assert.equal(desktop.left, 140);
  assert.equal(desktop.maxHeight, null);
});

test("pane-clones strips data-preview-directory from templates and keeps embedded documents in place when moveBefore is absent", async () => {
  type MiniNode = {
    attrs: Record<string, string>;
    dataset: Record<string, string>;
    hidden: boolean;
    inert: boolean;
    isConnected: boolean;
    parentElement: MiniNode | null;
    children: MiniNode[];
    hasAttribute(name: string): boolean;
    removeAttribute(name: string): void;
    setAttribute(name: string, value: string): void;
    closest(sel: string): MiniNode | null;
    querySelector(sel: string): MiniNode | null;
    querySelectorAll(sel: string): MiniNode[];
    cloneNode(deep?: boolean): MiniNode;
    append(...nodes: MiniNode[]): void;
    insertBefore(node: MiniNode, before: MiniNode | null): MiniNode;
    remove(): void;
  };
  const makeNode = (dataset: Record<string, string> = {}, attrs: Record<string, string> = {}): MiniNode => {
    const node: MiniNode = {
      attrs: { ...attrs }, dataset: { ...dataset }, hidden: false, inert: false, isConnected: true, parentElement: null, children: [],
      hasAttribute(name) { return Object.hasOwn(node.attrs, name); },
      removeAttribute(name) { delete node.attrs[name]; },
      setAttribute(name, value) { node.attrs[name] = value; },
      closest() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      cloneNode() { return makeNode(node.dataset, node.attrs); },
      append(...items) { for (const item of items) { item.parentElement = node; node.children.push(item); } },
      insertBefore(item, before) {
        if (item.parentElement) item.parentElement.children = item.parentElement.children.filter(c => c !== item);
        item.parentElement = node;
        const at = before ? node.children.indexOf(before) : -1;
        if (at >= 0) node.children.splice(at, 0, item);
        else node.children.push(item);
        return item;
      },
      remove() { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node); node.parentElement = null; },
    };
    return node;
  };

  const canonical = makeNode(
    { workSurface: "notes", pluginClient: "notes", previewDirectory: "notes" },
    { "data-preview-directory": "notes", "data-preview-tab": "tab-1", "data-deferred-surface": "" },
  );
  const containerA = makeNode();
  const containerB = makeNode();
  const { createClones } = browserModule("shell/pane-clones", {
    document: {
      addEventListener() {},
      dispatchEvent: () => true,
      querySelectorAll: (sel: string) => sel === "[data-work-surface]:not([data-pane-clone])" ? [canonical] : [],
    },
    CustomEvent, DOMException,
  });
  const clones = createClones({
    panesEl: { querySelectorAll: () => [] },
    plugins: { selectItem() {} },
    host: { prepareSurface: () => Promise.resolve({ alive: true, dispose() {} }) },
    removedPlugin: () => false,
    pool: makeNode(),
    panes: {},
    ops: {},
    systemTabs: {},
    state: { panes: [] },
  });

  const tpl = clones.surfaceTemplates.get("notes") as MiniNode;
  assert.ok(tpl);
  assert.equal(tpl.hasAttribute("data-preview-directory"), false, "RUNTIME_SURFACE_ATTRS strips data-preview-directory from template");
  assert.equal(tpl.hasAttribute("data-preview-tab"), false);

  const handle = clones.mountObject(containerA, { plugin: "notes", surface: "notes", itemId: "item-1", placeKey: "place-1", reason: "open" });
  assert.equal(containerA.children.length, 1);
  // Move without moveBefore on containerB: falls back to insertBefore and preserves handle.
  const moved = clones.mountObject(containerB, { plugin: "notes", surface: "notes", itemId: "item-1", placeKey: "place-1", reason: "open" }, handle.root);
  assert.equal(moved, handle);
  assert.equal(containerB.children[0], handle.root);
  assert.equal(containerA.children.length, 0);
});

test("#3329 side-panel cancels GIVE_WAY animation on resize/draw(false), preserves givenBack in toggleAll/open, and keeps embedded documents in place", () => {
  type MockEl = {
    attrs: Record<string, string>;
    dataset: Record<string, string>;
    style: Record<string, string> & { setProperty(k: string, v: string): void };
    classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): void; contains(c: string): boolean };
    hidden: boolean;
    isConnected: boolean;
    tabIndex: number;
    id: string;
    className: string;
    textContent: string;
    title: string;
    ariaLabel: string;
    clientHeight: number;
    parentElement: MockEl | null;
    children: MockEl[];
    firstElementChild: MockEl | null;
    nextElementSibling: MockEl | null;
    listeners: Record<string, Array<(event: unknown) => void>>;
    setAttribute(k: string, v: unknown): void;
    getAttribute(k: string): string | null;
    hasAttribute(k: string): boolean;
    removeAttribute(k: string): void;
    toggleAttribute(k: string, force?: boolean): boolean;
    addEventListener(type: string, fn: (event: unknown) => void): void;
    append(...nodes: MockEl[]): void;
    after(): void;
    insertBefore(node: MockEl, before: MockEl | null): MockEl;
    remove(): void;
    focus(): void;
    blur(): void;
    closest(sel: string): MockEl | null;
    querySelector(sel: string): MockEl | null;
    querySelectorAll(sel: string): MockEl[];
    contains(node: unknown): boolean;
    getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
    checkVisibility(): boolean;
    getAnimations(): Array<{ id: string; cancel(): void }>;
    animate(frames: unknown, opts: { id?: string }): { id: string; cancel(): void };
  };
  const syncSiblings = (parent: MockEl) => {
    parent.firstElementChild = parent.children[0] ?? null;
    for (let i = 0; i < parent.children.length; i += 1) parent.children[i]!.nextElementSibling = parent.children[i + 1] ?? null;
  };
  const focused: MockEl[] = [];
  const activeAnimations: Array<{ id: string; cancelled: boolean; cancel(): void }> = [];
  let stageMargin = "0px";
  const makeEl = (overrides: Partial<MockEl> = {}): MockEl => {
    const classes = new Set<string>();
    const el: MockEl = {
      attrs: {}, dataset: {},
      style: Object.assign({} as Record<string, string>, { setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; } }),
      classList: { add(...c) { c.forEach(x => classes.add(x)); }, remove(...c) { c.forEach(x => classes.delete(x)); }, toggle(c, force) { if (force ?? !classes.has(c)) classes.add(c); else classes.delete(c); }, contains(c) { return classes.has(c); } },
      hidden: false, isConnected: true, tabIndex: 0, id: "", className: "", textContent: "", title: "", ariaLabel: "", clientHeight: 800,
      parentElement: null, children: [], firstElementChild: null, nextElementSibling: null, listeners: {},
      setAttribute(k, v) { el.attrs[k] = String(v); },
      getAttribute(k) { return Object.hasOwn(el.attrs, k) ? el.attrs[k]! : null; },
      hasAttribute(k) { return Object.hasOwn(el.attrs, k); },
      removeAttribute(k) { delete el.attrs[k]; },
      toggleAttribute(k, force) { const on = force ?? !Object.hasOwn(el.attrs, k); if (on) el.attrs[k] = ""; else delete el.attrs[k]; return on; },
      addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
      append(...nodes) { for (const n of nodes) { n.parentElement = el; el.children.push(n); } syncSiblings(el); },
      after() {},
      insertBefore(node, before) {
        el.children = el.children.filter(c => c !== node);
        const at = before ? el.children.indexOf(before) : -1;
        node.parentElement = el;
        if (at >= 0) el.children.splice(at, 0, node);
        else el.children.push(node);
        syncSiblings(el);
        return node;
      },
      remove() { el.isConnected = false; if (el.parentElement) { el.parentElement.children = el.parentElement.children.filter(c => c !== el); syncSiblings(el.parentElement); } },
      focus() { focused.push(el); doc.activeElement = el; },
      blur() {},
      closest(sel) {
        for (let cur: MockEl | null = el; cur; cur = cur.parentElement) {
          if (sel === "[data-side-block]" && "sideBlock" in cur.dataset) return cur;
          if (sel === "[data-side-switch]" && "sideFold" in cur.dataset) return cur;
        }
        return null;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(node) { return node === el || el.children.some(c => c.contains(node)); },
      getBoundingClientRect() { return { left: 0, top: 0, right: 1440, bottom: 800, width: 360, height: 800 }; },
      checkVisibility() { return el.isConnected && !el.hidden && !el.closest("[data-side-block]")?.hidden && !el.closest("[data-side-block]")?.hasAttribute("data-folded"); },
      getAnimations() { return activeAnimations.filter(a => !a.cancelled); },
      animate(_frames, opts) {
        const anim = { id: opts.id ?? "", cancelled: false, cancel() { anim.cancelled = true; } };
        activeAnimations.push(anim);
        return anim;
      },
      ...overrides,
    };
    return el;
  };

  const makeSide = (key: string) => {
    const tool = makeEl({ dataset: { sideTool: key }, title: key, ariaLabel: key });
    const block = makeEl({ dataset: { sideBlock: key }, hidden: true });
    const fold = makeEl({ dataset: { sideFold: "" } });
    const frame = makeEl({ dataset: { sideFrame: "" } });
    block.append(fold, frame);
    block.querySelector = sel => sel === "[data-side-switch]" || sel === "[data-side-label]" ? fold : sel === "iframe[data-side-frame]" ? frame : null;
    return { tool, block, fold, frame };
  };
  const a = makeSide("files"), b = makeSide("browser");
  const panel = makeEl({ id: "side-panel" });
  panel.append(b.block, a.block);
  panel.querySelectorAll = sel => sel === "[data-side-block]" ? [b.block, a.block] : [];
  const tools = makeEl();
  tools.querySelectorAll = sel => sel === "[data-side-tool]" ? [a.tool, b.tool] : [];
  const stage = makeEl();
  const editor = makeEl({ id: "main-editor" });
  const docBody = makeEl();
  const windowListeners: Record<string, Array<(event: unknown) => void>> = {};
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const timers: Array<() => void> = [];
  const doc = {
    body: docBody,
    documentElement: makeEl(),
    activeElement: editor as MockEl,
    hasFocus: () => true,
    createElement: () => makeEl(),
    querySelector(sel: string) {
      if (sel === "[data-side-panel]") return panel;
      if (sel === "[data-side-tools]") return tools;
      if (sel === "[data-plugin-stage]") return stage;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener(type: string, fn: (event: unknown) => void) { (documentListeners[type] ||= []).push(fn); },
    dispatchEvent(event: { type: string }) { (documentListeners[event.type] ?? []).forEach(fn => fn(event)); return true; },
  };
  const win = {
    addEventListener(type: string, fn: (event: unknown) => void) { (windowListeners[type] ||= []).push(fn); },
    innerWidth: 1440, innerHeight: 900,
    location: { origin: "http://127.0.0.1:4173" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ marginRight: docBody.dataset.sideOpen === "true" ? "360px" : stageMargin, getPropertyValue: () => "" }),
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    navigator: { platform: "MacIntel" },
    CustomEvent: class { constructor(readonly type: string, readonly init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } },
    t: { text: pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]) },
    document: doc,
  };
  Object.assign(win, { window: win });
  const ops = compiled.withSidePane(compiled.createTabWorkspaceOps({}));
  const state = ops.create();
  const { createSidePane } = browserModule("shell/side-panel", win);
  const pane = createSidePane({ ops, getState: () => state, place: () => ({ url: "/", title: null }) });
  assert.ok(pane);

  // Opening creates a GIVE_WAY animation. Switching must not move or reload embedded frames.
  pane.open("files");
  pane.open("browser");
  assert.deepEqual(panel.children, [b.block, a.block], "keep both original frames in place");
  assert.deepEqual([a.block.hidden, b.block.hidden], [true, false]);
  assert.equal(activeAnimations.length, 1);
  assert.equal(activeAnimations[0]!.cancelled, false);

  // Window resize (paintWidth) cancels the in-flight GIVE_WAY animation immediately.
  for (const fn of windowListeners.resize ?? []) fn({});
  assert.equal(activeAnimations[0]!.cancelled, true, "paintWidth cancels in-flight GIVE_WAY animation");

  // Non-moved draw (restore -> draw(..., false)) also cancels an in-flight GIVE_WAY animation.
  pane.close("browser");
  pane.close("files");
  assert.equal(activeAnimations.length, 2);
  assert.equal(activeAnimations[1]!.cancelled, false);
  pane.restore();
  assert.equal(activeAnimations[1]!.cancelled, true, "draw(..., false) cancels in-flight GIVE_WAY animation");

  // toggleAll() when focus is outside panel (!held) records givenBack so Chromium blur bounce-back restores editor focus.
  pane.open("files");
  doc.activeElement = editor;
  for (const fn of windowListeners.keydown ?? []) fn({ key: "\\", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, preventDefault() {} });
  assert.equal(docBody.dataset.sideOpen, "false");
  // Simulate Chromium bouncing focus into the now-hidden frame inside panel and firing window blur.
  doc.activeElement = a.frame;
  focused.length = 0;
  for (const fn of windowListeners.blur ?? []) fn({});
  timers.splice(0).forEach(fn => fn());
  assert.equal(focused.at(-1), editor, "toggleAll !held remembers outer activeElement as givenBack");

  // Re-opening clears stale givenBack so a later hidden frame bounce cannot steal focus back to editor.
  pane.open("files");
  doc.activeElement = a.frame;
  a.block.hidden = true;
  focused.length = 0;
  for (const fn of windowListeners.blur ?? []) fn({});
  timers.splice(0).forEach(fn => fn());
  assert.deepEqual(focused, [], "open() clears stale givenBack");
});

test("global-search askRecord cancels superseded same-plugin requests and tab switch-backs so stale record-not-shown toasts are discarded", async () => {
  const input = Object.assign(new EventTarget(), { value: "", setAttribute() {}, removeAttribute() {}, focus() {}, select() {} });
  const results = Object.assign(new EventTarget(), { innerHTML: "", querySelectorAll: () => [], querySelector: () => null });
  const dialog = Object.assign(new EventTarget(), { open: true, showModal() { this.open = true; }, close() { this.open = false; }, querySelector: () => null });
  const directoryScript = { textContent: JSON.stringify([{ id: "plugin-p", record_views: { note: "main" } }]) };
  const nodes = new Map<string, unknown>([
    ["[data-global-search-dialog]", dialog],
    ["[data-global-search-form]", new EventTarget()],
    ["[data-global-search]", input],
    ["[data-global-search-results]", results],
    ["script[data-plugin-directory]", directoryScript],
  ]);
  const document = Object.assign(new EventTarget(), {
    querySelector: (selector: string) => nodes.get(selector) ?? null,
    querySelectorAll: () => [],
    body: { hasAttribute: () => true },
  });
  const rootP = { isConnected: true, dataset: { workSurface: "plugin-p", paneTab: "tab-p" }, closest: () => null };
  const rootQ = { isConnected: true, dataset: { workSurface: "plugin-q", paneTab: "tab-q" }, closest: () => null };
  let activeRoot: unknown = rootP;
  const toasts: unknown[] = [];
  const openRecordAsks: Array<{ id: string; root: unknown; hasRoot: boolean; signal?: AbortSignal; reply(shown: boolean): void }> = [];
  document.addEventListener("molis-work:open-record", event => {
    event.preventDefault();
    const detail = (event as CustomEvent<{ root?: unknown; request: { id: string }; signal?: AbortSignal; reply(shown: boolean): void }>).detail;
    openRecordAsks.push({ id: detail.request.id, root: detail.root, hasRoot: "root" in detail, signal: detail.signal, reply: detail.reply });
  });
  let debounce: (() => void) | undefined;
  const hitA = { hit_id: "h-a", plugin_id: "plugin-p", subject: { kind: "note", id: "rec-a" }, title: "A", plugin_title: "P", project_id: "proj", partition_label: null, open: { surface: "plugin-p", id: "rec-a" } };
  const hitB = { hit_id: "h-b", plugin_id: "plugin-p", subject: { kind: "note", id: "rec-b" }, title: "B", plugin_title: "P", project_id: "proj", partition_label: null, open: { surface: "plugin-p", id: "rec-b" } };
  const factory = vm.runInNewContext("(" + GLOBAL_SEARCH_FACTORY_SCRIPT + ")", {
    document,
    window: { top: null },
    Event,
    CustomEvent,
    AbortController,
    queueMicrotask,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    cancelAnimationFrame() {},
    t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    setTimeout: (callback: () => void) => { debounce = callback; return 1; },
    clearTimeout() {},
    molisWorkRequest: async (route: string, { body }: { body: { hit_id?: string } }) => {
      if (route.endsWith("/api/search/query")) return { hits: [hitA, hitB], sources: [] };
      const chosen = body.hit_id === "h-b" ? hitB : hitA;
      return { state: "ok", title: chosen.title, open: chosen.open };
    },
  });
  const palette = factory({
    route: (path: string) => path,
    projectId: "proj",
    itemTabs: [],
    recordRoot: () => activeRoot,
    openPlugin() {},
    setMobileView() {},
    noteSearchActivity() {},
    showToast: (msg: unknown) => toasts.push(msg),
  });
  const flush = async () => { await new Promise<void>(resolve => setImmediate(resolve)); await new Promise<void>(resolve => setImmediate(resolve)); };

  // Search and click hit A, then rapidly search and click hit B in the SAME plugin P.
  palette.open({ nodeType: 1, focus() {} }, "rec");
  assert.ok(debounce);
  debounce();
  await flush();
  const clickHit = (index: number) => {
    const ev = new Event("click", { cancelable: true });
    Object.defineProperty(ev, "target", {
      value: { closest: (sel: string) => sel === "[data-global-search-hit]" ? { dataset: { globalSearchHit: String(index) } } : null },
    });
    results.dispatchEvent(ev);
  };
  clickHit(0);
  await flush();
  assert.equal(openRecordAsks.length, 1);
  const firstAsk = openRecordAsks[0]!;
  assert.equal(firstAsk.id, "rec-a");
  assert.equal(firstAsk.root, undefined, "detail.root stays undefined so bindRecordRoot redirects preview surfaces");
  assert.equal(firstAsk.hasRoot, false, "detail omits root property");
  assert.equal(firstAsk.signal?.aborted, false);

  // Immediately open hit B in the same plugin before hit A finishes.
  palette.open({ nodeType: 1, focus() {} }, "rec");
  debounce!();
  await flush();
  clickHit(1);
  await flush();
  assert.equal(openRecordAsks.length, 2);
  assert.equal(firstAsk.signal?.aborted, true, "second askRecord aborts the first request's signal");
  firstAsk.reply(false);
  await flush();
  assert.deepEqual(toasts, [], "stale reply(false) from superseded request emits no record-not-shown toast");

  // Now simulate tab switch away to Q and immediate switch back to P before hit B replies.
  const secondAsk = openRecordAsks[1]!;
  activeRoot = rootQ;
  document.dispatchEvent(new CustomEvent("molis-work:place-changed"));
  assert.equal(secondAsk.signal?.aborted, true, "leaving the tab cancels the pending askRecord");
  activeRoot = rootP;
  document.dispatchEvent(new CustomEvent("molis-work:place-changed"));
  secondAsk.reply(false);
  await flush();
  assert.deepEqual(toasts, [], "stale reply(false) after tab switch-away and switch-back emits no toast");

  // A genuine active failure still shows the record-not-shown toast once.
  palette.open({ nodeType: 1, focus() {} }, "rec");
  debounce!();
  await flush();
  clickHit(0);
  await flush();
  openRecordAsks[2]!.reply(false);
  await flush();
  assert.equal(toasts.length, 1);
});

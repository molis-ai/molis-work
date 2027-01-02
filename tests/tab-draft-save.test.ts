import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import * as tabs from "../apps/workbench/src/tab-workspace-ops.js";
import type { TabOps } from "../apps/workbench/src/browser/shell/ports.js";

const docs = builtinPluginUuid("pages");
const goals = builtinPluginUuid("goals");

function setup() {
  const ops: TabOps = tabs.withLayout(tabs.withSidePane(tabs.withPluginGroups(
    tabs.createTabWorkspaceOps({}), tabs.settlePluginTabs, tabs.isLoosePluginTab,
  )));
  const state = ops.create(), pane = ops.focused(state);
  const realm = {
    structuredClone, document: { activeElement: {}, body: {}, querySelector: () => null, addEventListener() {} }, window: {}, MutationObserver: class {},
    t: { text: (key: string) => key },
  };
  const transition = browserModule("account-transition", realm).accountTransition({ scope: null });
  const roots = new Map<string, ReturnType<typeof root>>();
  const parentElement = { querySelectorAll: () => [...roots.values()] };
  const events: string[] = [];
  function root(id: string) {
    return {
      dataset: { paneTab: id }, isConnected: true, parentElement, dirty: false,
      contains(node: unknown) { return node === this; },
      querySelectorAll: () => [],
      getAttribute() { return JSON.stringify({ unsaved: this.dirty }); },
    };
  }
  function mount(id: string, save: () => Promise<boolean | void>) {
    const node = root(id);
    roots.set(id, node);
    const dispose = transition.page(node, save, () => {}, () => events.push("resume " + id));
    return { node, dispose };
  }
  const workspace = {
    ops, state, tabHistory: new Map(), persistHistory() {}, panesEl: { querySelectorAll: () => roots.values() },
    panes: { paneById: () => pane, apply() {}, persist() { events.push("persist"); } },
    strip: { focusActiveTab: () => events.push("focus " + pane.activeTabId) },
    pluginGroups: { close: () => ops.closePluginGroup(state, pane.id, docs) },
    showToast: () => events.push("notice"),
  };
  const places = browserModule("shell/tab-workspace-places", realm).createPlaces(workspace);
  const leaveItem = () => browserModule("shell/tab-draft-save", realm).beforeTabChange(workspace, null);
  const close = (id: string) => places.closeTabBack(pane.id, id);
  return { close, ops, state, pane, events, mount, places, leaveItem, document: realm.document };
}

test("MLN-06 switching matters saves both open drafts or leaves both pages in place", async () => {
  const { leaveItem, ops, state, mount, events } = setup();
  const a = ops.openItem(state, docs, "A", "Programme"), b = ops.openItem(state, docs, "B", "Travel");
  let failed = true;
  mount(a.id, async () => failed);
  mount(b.id, async () => false);
  assert.equal(await leaveItem(), false);
  assert.deepEqual(events, ["resume " + a.id, "resume " + b.id, "notice"]);
  failed = false;
  state.exclusive = "market";
  assert.equal(await leaveItem(), true, "the project menu works while the market covers the same tabs");
  assert.equal(ops.focused(state).activeTabId, b.id);
});

test("MLN-06 reopening a matter restores its document and history, not a neighbour's", () => {
  const data = new Map<string, string>(), storage = { getItem: (key: string) => data.get(key) ?? null };
  const { loadInitialTabWorkspaceStorage: start } = browserModule("shell/ports", { localStorage: storage, sessionStorage: storage });
  const keys = start("project", 8);
  data.set(keys.activeItemStorageKey, "travel");
  data.set(keys.recordsKey, JSON.stringify({ [docs]: "contract" }));
  const history = { main: { stack: ["trains", "rooms"], index: 1 } };
  data.set(keys.itemsStorageKey, JSON.stringify({ travel: { openRecords: { [docs]: "rooms" }, history } }));
  const next = start("project", 8);
  assert.equal(next.openRecords[docs], "rooms");
  assert.deepEqual(next.tabHistory.get("main").stack.join(" "), "trains rooms");
});

test("PTG-05 close returns focus to the surviving tab after saving, unless the person moved on", async () => {
  for (const result of ["saved", "moved", "failed"]) {
    const { places, ops, state, pane, mount, events, document } = setup();
    const other = ops.openItem(state, goals, "C", "Next year");
    places.rememberTab(pane);
    const item = ops.openItem(state, docs, "A", "Programme");
    places.rememberTab(pane);
    const saving = Promise.withResolvers<boolean>();
    mount(item.id, () => saving.promise);
    const closing = places.closeTabAndFocus(pane.id, item.id);
    assert.deepEqual(events, []);
    if (result === "moved") document.activeElement = {};
    saving.resolve(result === "failed");
    await closing;
    assert.equal(pane.tabs.includes(item), result === "failed");
    if (result === "failed") assert.deepEqual(events, ["resume " + item.id, "notice"]);
    else {
      assert.equal(pane.activeTabId, other.id);
      const saved = ["resume " + item.id, "persist"];
      assert.deepEqual(events, result === "saved" ? [...saved, "focus " + other.id] : saved);
    }
  }
});

test("PTG-05 a group waits for every draft, including the background tab, and retries as a whole", async () => {
  const { close, ops, state, pane, events, mount } = setup();
  const head = ops.openPlugin(state, docs);
  const first = ops.openItem(state, docs, "A", "Programme");
  const last = ops.openItem(state, docs, "B", "Invitation");
  const other = ops.openItem(state, goals, "C", "Next year");
  const writes: string[] = [];
  const saving = Promise.withResolvers<boolean>();
  mount(first.id, async () => { writes.push("A"); return saving.promise; });
  let offline = true;
  mount(last.id, async () => { writes.push("B"); if (offline) return true; });
  mount(other.id, async () => { writes.push("C"); }).node.dirty = true;
  const closing = close(head.id);
  await close(head.id);
  assert.deepEqual(writes, ["A", "B"]);
  assert.deepEqual(events, []);
  saving.resolve(false);
  await closing;
  assert.deepEqual(pane.tabs.map(tab => tab.itemId).filter(Boolean), ["A", "B", "C"]);
  assert.deepEqual(events, ["resume " + first.id, "resume " + last.id, "notice"]);
  offline = false;
  await close(head.id);
  assert.deepEqual(writes, ["A", "B", "A", "B"]);
  assert.deepEqual(pane.tabs.map(tab => tab.itemId).filter(Boolean), ["C"]);
  assert.equal(events.filter(event => event === "persist").length, 1);
});

test("PTG-05 changing the group while saving cancels the old close, even after returning to the same tab", async () => {
  const { close, ops, state, pane, events, mount } = setup();
  const head = ops.openPlugin(state, docs);
  const first = ops.openItem(state, docs, "A", "Programme");
  const saving = Promise.withResolvers<boolean>();
  mount(first.id, () => saving.promise);
  const closing = close(head.id);
  ops.openItem(state, docs, "B", "Invitation");
  ops.activate(state, pane.id, first.id);
  saving.resolve(false);
  await closing;
  assert.deepEqual(pane.tabs.map(tab => tab.itemId).filter(Boolean), ["A", "B"]);
  assert.deepEqual(events, ["resume " + first.id]);
});

test("PTG-05 a failed save, a remaining edit or a new editor in the same slot prevents disposal", async () => {
  const { close, ops, state, pane, events, mount } = setup();
  const item = ops.openItem(state, docs, "A", "Programme");
  const first = mount(item.id, async () => { throw new Error("offline"); });
  await close(item.id);
  assert.ok(pane.tabs.includes(item));
  first.dispose();
  const next = mount(item.id, async () => false);
  next.node.dirty = true;
  await close(item.id);
  assert.ok(pane.tabs.includes(item));
  next.node.dirty = false;
  const pending = close(item.id);
  next.dispose();
  mount(item.id, async () => false);
  await pending;
  assert.ok(pane.tabs.includes(item));
  assert.equal(events.includes("persist"), false);
  await close(item.id);
  assert.equal(pane.tabs.includes(item), false);
});

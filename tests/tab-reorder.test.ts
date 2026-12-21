import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { LINEAR_DENSITY_STYLES } from "../apps/workbench/src/styles/immersive-navigation.js";
import { TAB_WORKSPACE_STYLES } from "../apps/workbench/src/styles/tab-workspace.js";
import { createTabWorkspaceOps } from "../apps/workbench/src/tab-workspace-ops.js";
import { tabIdsAfterMove, TAB_REORDER_MS } from "../apps/workbench/src/tab-split-drop.js";

test("moveTab preview order matches the drop that will commit", () => {
  const ops = createTabWorkspaceOps(undefined, undefined);
  const state = ops.create();
  const first = ops.openItem(state, PAGES_PLUGIN_ID, "P1", "Page one");
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  const paneId = state.focusedPaneId;
  const moved = tabIdsAfterMove(state, ops, paneId, goal.id, paneId, first.id, false);
  assert.deepEqual(moved.ids, [goal.id, first.id]);
  assert.equal(moved.movingId, goal.id);
  assert.equal(ops.focused(state).tabs[0].id, first.id, "preview clones state and does not mutate the live workspace");
});

test("PTG-11 the same gap can mean the end of either adjacent manual group", () => {
  const ops = createTabWorkspaceOps(undefined, undefined);
  const state = ops.create();
  const pane = ops.focused(state);
  const moving = ops.openItem(state, PAGES_PLUGIN_ID, "P1", "Programme");
  const left = ops.openItem(state, PAGES_PLUGIN_ID, "P2", "Invitation");
  const right = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  ops.addTabToNewGroup(state, pane.id, left.id);
  ops.addTabToNewGroup(state, pane.id, right.id);
  const preview = (group: string) => tabIdsAfterMove(state, ops, pane.id, moving.id, pane.id, right.id, false, group);
  assert.deepEqual(preview(pane.groups[0]!.id).ids, [left.id, moving.id, right.id]);
  assert.deepEqual(preview(pane.groups[1]!.id).ids, [left.id, right.id, moving.id]);
  assert.equal(pane.tabs[0]?.id, moving.id);
});

test("copy preview inserts a new id and leaves the source in place", () => {
  const ops = createTabWorkspaceOps(undefined, undefined);
  const state = ops.create();
  const first = ops.openItem(state, PAGES_PLUGIN_ID, "P1", "Page one");
  const goal = ops.openItem(state, GOALS_PLUGIN_ID, "CORE", "Core");
  const paneId = state.focusedPaneId;
  const copied = tabIdsAfterMove(state, ops, paneId, first.id, paneId, goal.id, true);
  assert.equal(copied.ids.length, 3);
  assert.equal(copied.ids[0], first.id);
  assert.equal(copied.ids[2], goal.id);
  assert.notEqual(copied.movingId, first.id);
  assert.equal(copied.ids[1], copied.movingId);
  assert.equal(ops.focused(state).tabs.length, 2);
});

test("strip reorder preview is a slot the tabs slide around by transform, not a pane overlay", () => {
  assert.equal(TAB_REORDER_MS, 190);
  assert.match(TAB_WORKSPACE_STYLES, /\[data-tab-reorder-slot\]/);
  // The dragged tab, or a plugin's whole group, leaves the flow while its slot holds the place.
  assert.match(TAB_WORKSPACE_STYLES, /:is\(\.tab-item, \.tab-group\)\.is-tab-drag-source/);
  let reduced = false;
  const removed: string[] = [];
  const {createDragSlot} = browserModule("shell/tab-workspace-drag", {
    matchMedia: () => ({ matches: reduced }),
    document: { documentElement: { hasAttribute: () => false }, querySelectorAll: () => [{ remove: () => removed.push("slot") }] },
  });
  const slot = createDragSlot({ms: TAB_REORDER_MS, ease: "ease-out"});
  // A strip of three tabs; the change puts a slot before the first, so the three are seen 80px further right than they will be laid.
  const motions: Array<[string, unknown]> = [];
  const node = (name: string, before: number, after: number, isSlot = false) => {
    let left = before;
    return { name, parentElement: null, set laid(done: boolean) { left = done ? after : before; },
      getBoundingClientRect: () => ({ left }), getAnimations: () => [], matches: (selector: string) => isSlot && selector === "[data-tab-reorder-slot]",
      animate(steps: unknown[], options: { duration: number; easing: string }) {
        assert.equal(options.duration, 190);
        assert.equal(options.easing, "ease-out");
        motions.push([name, steps]);
        return {};
      } };
  };
  const tabs = [node("a", 80, 0), node("b", 160, 80), node("c", 240, 160)], newSlot = node("slot", 0, 0, true);
  let shown: ReturnType<typeof node>[] = tabs;
  const strip = { querySelectorAll: () => shown };
  slot.move([strip], () => { for (const tab of tabs) tab.laid = true; shown = [newSlot, ...tabs]; });
  assert.deepEqual(JSON.parse(JSON.stringify(motions)), [["slot", [{ opacity: 0 }, { opacity: 1 }]],
    ...["a", "b", "c"].map(name => [name, [{ transform: "translateX(80px)" }, { transform: "none" }]])]);
  // Reduced motion: the change lands at once and nothing moves.
  reduced = true;
  motions.length = 0;
  let changed = false;
  slot.move([strip], () => { changed = true; });
  assert.equal(changed, true);
  assert.deepEqual(motions, []);
  slot.clear();
  assert.deepEqual(removed, ["slot"]);
  // PTG-03 the tabs around the slot slide by transform, from where they were seen to where they are now.
  assert.match(LINEAR_DENSITY_STYLES, /\[data-tab-reorder-slot\] \{ height: 26px/);
});

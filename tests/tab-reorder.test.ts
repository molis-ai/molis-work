import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { LINEAR_DENSITY_STYLES } from "../apps/workbench/src/styles/linear-density.js";
import { TAB_WORKSPACE_STYLES } from "../apps/workbench/src/styles/tab-workspace.js";
import { createTabWorkspaceOps } from "../apps/workbench/src/tab-workspace-ops.js";
import { tabIdsAfterMove, TAB_REORDER_MS } from "../apps/workbench/src/tab-reorder.js";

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

test("strip reorder preview is a slot that opens and closes by width, not a pane overlay", () => {
  assert.equal(TAB_REORDER_MS, 190);
  assert.match(TAB_WORKSPACE_STYLES, /\[data-tab-reorder-slot\]/);
  // The dragged tab, or a plugin's whole group, leaves the flow while its slot holds the place.
  assert.match(TAB_WORKSPACE_STYLES, /:is\(\.tab-item, \.tab-group\)\.is-tab-drag-source/);
  let reduced = false, removed = false;
  const frames: string[][] = [];
  const {createDragSlot} = browserModule("shell/tab-drag-slot", {
    matchMedia: () => ({ matches: reduced }), getComputedStyle: () => ({columnGap: "4px"}),
  });
  const slot = createDragSlot({ms: TAB_REORDER_MS, ease: "ease-out"});
  const node = {
    dataset: {}, style: {}, isConnected: true, getAnimations: () => [], remove: () => { removed = true; },
    getBoundingClientRect: () => ({width: 76, height: 26}),
    animate(steps: {width:string}[], options: {duration:number; easing:string}) {
      assert.equal(options.duration, 190);
      assert.equal(options.easing, "ease-out");
      frames.push(Array.from(steps, step => step.width));
      return {};
    },
  };
  slot.open(node);
  slot.close(node);
  assert.deepEqual(frames, [["0px","76px"], ["76px","0px"]]);
  reduced = true;
  slot.close(node);
  assert.ok(removed);
  assert.equal(frames.length, 2);
  // PTG-03 the new slot opens and the old one, and the dragged tab's place, close by width, so the tabs around slide.
  assert.match(LINEAR_DENSITY_STYLES, /\[data-tab-reorder-slot\] \{ height: 26px/);
});

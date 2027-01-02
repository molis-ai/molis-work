import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { createTabWorkspaceOps } from "../apps/workbench/src/tab-workspace-ops.js";
import {
  clampSplitRatio,
  focusedPaneBoxAfterDrop,
  layoutPaneBoxes,
  snapSplitRatio,
  splitDropEdge,
  splitRatioRange,
  splitTreeFits,
  TAB_REORDER_MS,
  TAB_SHARE_MAX,
  TAB_SHARE_MIN,
  TAB_SHARE_MIN_TOUCH,
  TAB_SPLIT_EDGE_X,
  TAB_SPLIT_RATIO,
  tabIdsAfterMove,
  tabScrollAllotment,
  tabShareMin,
  tabShareWidth,
} from "../apps/workbench/src/tab-split-drop.js";

test("split drop edges prefer left/right over top/bottom and leave a center rest zone", () => {
  assert.equal(splitDropEdge(0.1, 0.5), "left");
  assert.equal(splitDropEdge(0.9, 0.5), "right");
  assert.equal(splitDropEdge(0.5, 0.1), "top");
  assert.equal(splitDropEdge(0.5, 0.9), "bottom");
  assert.equal(splitDropEdge(0.4, 0.5), null);
  assert.equal(splitDropEdge(TAB_SPLIT_EDGE_X - 0.001, 0.5), "left");
  assert.equal(splitDropEdge(TAB_SPLIT_EDGE_X + 0.001, 0.5), null);
  assert.equal(splitDropEdge(0.1, 0.1), "left");
  assert.equal(splitDropEdge(0.9, 0.1), "right");
});

test("split ratio clamp is shared by preview layout and sash resizing", () => {
  assert.equal(clampSplitRatio(0.5), 0.5);
  assert.equal(clampSplitRatio(0.05), 0.15);
  assert.equal(clampSplitRatio(0.95), 0.85);
});

test("split preview uses the same half-pane ratio as the real split", () => {
  assert.equal(TAB_SPLIT_RATIO, 0.5);
  const ops = createTabWorkspaceOps({});
  const state = ops.create();
  ops.splitPane(state, state.focusedPaneId, "right", "copy");
  assert.equal((state.layout as { tree?: { ratio: number } }).tree?.ratio, TAB_SPLIT_RATIO);
  const next = ops.focused(state).id;
  const preview = focusedPaneBoxAfterDrop(state, ops, { paneId: next, edge: "bottom" }, false);
  assert.deepEqual([preview?.x, preview?.y, preview?.w, preview?.h], [50, 50, 50, 50]);
});

test("a proposed directory drop respects the available room and neighbours without changing focus or layout", () => {
  const ops = createTabWorkspaceOps({});
  const state = ops.create();
  const first = state.focusedPaneId;
  ops.splitPane(state, first, "right", "empty");
  const saved = structuredClone(state);
  const target = { paneId: first, edge: "left" };
  const narrow = focusedPaneBoxAfterDrop(state, ops, target, false, undefined, undefined, { width: 700, height: 600 });
  assert.equal(narrow, null, "no room for a third column");
  const enough = focusedPaneBoxAfterDrop(state, ops, target, false, undefined, undefined, { width: 800, height: 600 });
  assert.equal(enough?.x, 0);
  assert.equal(Math.round(enough!.w * 8), 244, "the parent grows to accommodate two panes and a gap");
  assert.equal(focusedPaneBoxAfterDrop(state, ops, { paneId: first }, false)?.paneId, first);
  assert.deepEqual(state, saved);
  const right = state.focusedPaneId;
  ops.splitPane(state, first, "left", "empty");
  const center = focusedPaneBoxAfterDrop(state, ops, { paneId: right }, false, undefined, undefined, { width: 800, height: 600 });
  assert.equal(Math.round(center!.x * 8), 488, "a centered drop starts after both columns at their minimum widths");
  assert.equal(Math.round(center!.w * 8), 312);
});

test("layout pane boxes follow nested split ratios", () => {
  const boxes = layoutPaneBoxes({
    direction: "row",
    ratio: 0.5,
    children: [
      { paneId: "left" },
      { direction: "column", ratio: 0.5, children: [{ paneId: "top" }, { paneId: "bottom" }] },
    ],
  });
  assert.deepEqual(boxes.find((box) => box.paneId === "left"), { paneId: "left", x: 0, y: 0, w: 50, h: 100 });
  assert.deepEqual(boxes.find((box) => box.paneId === "top"), { paneId: "top", x: 50, y: 0, w: 50, h: 50 });
  assert.deepEqual(boxes.find((box) => box.paneId === "bottom"), { paneId: "bottom", x: 50, y: 50, w: 50, h: 50 });
});

test("already-split later drags preview the pane that exists after drop", () => {
  const ops = createTabWorkspaceOps(undefined, undefined);
  const state = ops.create();
  const left = state.focusedPaneId;
  // 07-S2 口径 3: the project home is no tab. The left pane holds one tab and stands on the project home (the Dock's
  // home was clicked), so moving that tab leaves nothing in it, as moving the old home tab did, and the pane closes.
  const first = ops.openItem(state, PAGES_PLUGIN_ID, "P1", "Page one");
  ops.openPlugin(state, "home");
  ops.splitPane(state, left, "right", "copy", left, first.id);
  const right = state.focusedPaneId;

  const copyLeft = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "left" }, true, left, first.id);
  assert.equal(copyLeft?.x, 50);
  assert.equal(copyLeft?.y, 0);
  assert.equal(copyLeft?.w, 25);
  assert.equal(copyLeft?.h, 100);

  const copyRight = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "right" }, true, left, first.id);
  assert.equal(copyRight?.x, 75);
  assert.equal(copyRight?.w, 25);

  const copyTop = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "top" }, true, left, first.id);
  assert.equal(copyTop?.x, 50);
  assert.equal(copyTop?.y, 0);
  assert.equal(copyTop?.w, 50);
  assert.equal(copyTop?.h, 50);

  const copyBottom = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "bottom" }, true, left, first.id);
  assert.equal(copyBottom?.x, 50);
  assert.equal(copyBottom?.y, 50);
  assert.equal(copyBottom?.w, 50);
  assert.equal(copyBottom?.h, 50);

  const copyCenter = focusedPaneBoxAfterDrop(state, ops, { paneId: right }, true, left, first.id);
  assert.equal(copyCenter?.x, 50);
  assert.equal(copyCenter?.w, 50);
  assert.equal(copyCenter?.h, 100);

  const moveLeft = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "left" }, false, left, first.id);
  assert.equal(moveLeft?.x, 0);
  assert.equal(moveLeft?.w, 50);
  assert.equal(moveLeft?.h, 100);

  const moveRight = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "right" }, false, left, first.id);
  assert.equal(moveRight?.x, 50);
  assert.equal(moveRight?.w, 50);

  const moveBottom = focusedPaneBoxAfterDrop(state, ops, { paneId: right, edge: "bottom" }, false, left, first.id);
  assert.equal(moveBottom?.x, 0);
  assert.equal(moveBottom?.y, 50);
  assert.equal(moveBottom?.w, 100);
  assert.equal(moveBottom?.h, 50);

  const moveCenter = focusedPaneBoxAfterDrop(state, ops, { paneId: right }, false, left, first.id);
  assert.equal(moveCenter?.x, 0);
  assert.equal(moveCenter?.w, 100);
  assert.equal(moveCenter?.h, 100);

  const samePaneMove = focusedPaneBoxAfterDrop(state, ops, { paneId: left, edge: "left" }, false, left, first.id);
  assert.equal(samePaneMove?.x, 0);
  assert.equal(samePaneMove?.w, 25);
  assert.equal(state.panes.length, 2);

  const single = ops.create();
  ops.normalizeLayout(single);
  const singleId = single.focusedPaneId;
  // A pane whose one tab stands on the project home: moving that tab to its own edge keeps the original home.
  const singleHome = ops.openItem(single, PAGES_PLUGIN_ID, "P1", "Page one");
  ops.openPlugin(single, "home");
  const singleMove = focusedPaneBoxAfterDrop(single, ops, { paneId: singleId, edge: "left" }, false, singleId, singleHome.id);
  assert.equal(singleMove?.w, 50);
  const singleCopy = focusedPaneBoxAfterDrop(single, ops, { paneId: singleId, edge: "left" }, true, singleId, singleHome.id);
  assert.equal(singleCopy?.w, 50);

  const twoTab = ops.create();
  const twoHome = ops.openItem(twoTab, PAGES_PLUGIN_ID, "P1", "Page one");
  const goal = ops.openItem(twoTab, GOALS_PLUGIN_ID, "CORE", "Core");
  const twoLeft = twoTab.focusedPaneId;
  ops.splitPane(twoTab, twoLeft, "right", "copy");
  const twoRight = twoTab.focusedPaneId;
  const nestedKeepSource = focusedPaneBoxAfterDrop(twoTab, ops, { paneId: twoRight, edge: "left" }, false, twoLeft, goal.id);
  assert.equal(nestedKeepSource?.x, 50);
  assert.equal(nestedKeepSource?.w, 25);
  assert.equal(twoTab.panes.find((pane: { id: string }) => pane.id === twoLeft)?.tabs.some((tab: { id: string }) => tab.id === twoHome.id), true);

  ops.splitPane(state, right, "bottom", "copy");
  const bottom = state.focusedPaneId;
  const threeCopyLeft = focusedPaneBoxAfterDrop(state, ops, { paneId: bottom, edge: "left" }, true, left, first.id);
  assert.equal(threeCopyLeft?.x, 50);
  assert.equal(threeCopyLeft?.y, 50);
  assert.equal(threeCopyLeft?.w, 25);
  assert.equal(threeCopyLeft?.h, 50);
});

test("VUX-24 a divider stays inside the room both sides need, takes the narrow layout when they cannot fit, and snaps with hysteresis", () => {
  const pane = (id: string) => ({ paneId: id });
  const two = { id: "s", direction: "row", ratio: 0.5, children: [pane("a"), pane("b")] };
  assert.deepEqual(splitRatioRange(two, 2000), [0.15, 0.85], "a wide stage keeps the 15–85 % the drop preview reads");
  const [low, high] = splitRatioRange(two, 800)!;
  assert.equal(low, 240 / 800); assert.equal(high, 1 - 240 / 800, "each side keeps a pane's 240 px");
  assert.equal(splitRatioRange(two, 470), null, "two 240 px panes do not fit in 470 px: no inverted clamp");
  const three = { id: "t", direction: "row", ratio: 0.5, children: [pane("a"), { id: "u", direction: "row", ratio: 0.5, children: [pane("b"), pane("c")] }] };
  assert.equal(splitRatioRange(three, 1000)![1], 1 - (240 * 2 + 8) / 1000, "a split along the same direction needs its children's room together");
  const across = { id: "v", direction: "row", ratio: 0.5, children: [pane("a"), { id: "w", direction: "column", ratio: 0.5, children: [pane("b"), pane("c")] }] };
  assert.equal(splitRatioRange(across, 1000)![1], 1 - 240 / 1000, "a split across it needs its larger child's");
  assert.equal(splitTreeFits(three, 1000, 600), true);
  assert.equal(splitTreeFits(three, 700, 600), false, "three columns of 240 px do not fit in 700 px");
  assert.equal(splitTreeFits({ direction: "column", ratio: 0.5, children: [pane("a"), pane("b")] }, 1000, 300), false, "two rows of 160 px do not fit in 300 px");
  assert.equal(splitTreeFits(pane("a"), 10, 10), true, "one pane always fits");
  // Hysteresis: in within 8 px, out only past 16 px.
  assert.deepEqual(snapSplitRatio(0.5 + 7 / 1000, 0.5, false, 1000), { ratio: 0.5, snapped: true });
  assert.deepEqual(snapSplitRatio(0.5 + 12 / 1000, 0.5, false, 1000), { ratio: 0.512, snapped: false }, "12 px away does not snap in");
  assert.deepEqual(snapSplitRatio(0.5 + 12 / 1000, 0.5, true, 1000), { ratio: 0.5, snapped: true }, "but holds a divider already settled");
  assert.deepEqual(snapSplitRatio(0.5 + 17 / 1000, 0.5, true, 1000), { ratio: 0.517, snapped: false }, "past 16 px it lets go");
});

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
  let reduced = false;
  const removed: string[] = [];
  const { createDragSlot } = browserModule("shell/tab-workspace-drag", {
    matchMedia: () => ({ matches: reduced }),
    document: { documentElement: { hasAttribute: () => false }, querySelectorAll: () => [{ remove: () => removed.push("slot") }] },
  });
  const slot = createDragSlot({ ms: TAB_REORDER_MS, ease: "ease-out" });
  const motions: Array<[string, unknown]> = [];
  const node = (name: string, before: number, after: number, isSlot = false) => {
    let left = before;
    return {
      name, parentElement: null, set laid(done: boolean) { left = done ? after : before; },
      getBoundingClientRect: () => ({ left }), getAnimations: () => [], matches: (selector: string) => isSlot && selector === "[data-tab-reorder-slot]",
      animate(steps: unknown[], options: { duration: number; easing: string }) {
        assert.equal(options.duration, 190);
        assert.equal(options.easing, "ease-out");
        motions.push([name, steps]);
        return {};
      },
    };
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
});

// PFG-26 (07-1 S3, scheme A): the desktop minimum went from 72px to the settled 96px.
test("PFG-26 tabs hug when they fit, share equally when they overflow, and stop narrowing at 96px", () => {
  assert.equal(TAB_SHARE_MAX, 172);
  assert.equal(TAB_SHARE_MIN, 96);
  assert.equal(TAB_SHARE_MIN_TOUCH, 98);
  assert.equal(tabShareMin(false), 96);
  assert.equal(tabShareMin(true), 98);
  assert.equal(tabShareWidth(400, [80, 90]), null);
  assert.equal(tabShareWidth(200, [120, 120, 120]), 96);
  assert.equal(tabShareWidth(300, [172, 172, 172]), 100);
  assert.equal(tabShareWidth(0, [80]), 96);
  assert.equal(tabShareWidth(200 - 360, [180, 180]), 96, "no leftover still shares at min instead of hugging");
  assert.equal(tabShareWidth(400, [180, 180]), null, "two 180px tabs still hug in a 400px leftover");
  assert.equal(tabShareWidth(300, [180, 180]), 150);
  assert.equal(tabScrollAllotment(400, 30 + 30, 8, 4), 316);
  assert.equal(tabScrollAllotment(0, 60, 8, 4), 0);
  assert.equal(typeof browserModule("shell/tab-workspace-strip").createStrip({}).shareTabStrip, "function");
});

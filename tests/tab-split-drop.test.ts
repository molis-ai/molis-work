import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { TAB_WORKSPACE_FACTORY_SCRIPT } from "../apps/workbench/src/scripts/client/tab-workspace.js";
import { LINEAR_DENSITY_STYLES } from "../apps/workbench/src/styles/linear-density.js";
import { TAB_WORKSPACE_STYLES } from "../apps/workbench/src/styles/tab-workspace.js";
import { createTabWorkspaceOps } from "../apps/workbench/src/tab-workspace-ops.js";
import {
  clampSplitRatio,
  focusedPaneBoxAfterDrop,
  layoutPaneBoxes,
  snapSplitRatio,
  splitDropEdge,
  splitRatioRange,
  splitTreeFits,
  TAB_SPLIT_EDGE_X,
  TAB_SPLIT_EDGE_X_CSS,
  TAB_SPLIT_EDGE_Y,
  TAB_SPLIT_RATIO,
} from "../apps/workbench/src/tab-split-drop.js";
import { COSS_CONTROL_STYLES } from "@molis-ai/molis-work-design-system";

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
  assert.match(createTabWorkspaceOps.toString(), /ratio:\.5/);
  assert.match(TAB_WORKSPACE_STYLES, /\[data-split-drop-preview\]::after \{ content: ""; position: fixed/);
  // The shared 130ms step on --ease-quint (four durations, two curves), with the product's one fade (DESIGN「Motion」).
  assert.match(TAB_WORKSPACE_STYLES, /animation: craft-fade-in var\(--dur-hover\) var\(--ease-quint\)/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /--tab-split-ratio/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /\[data-drop-preview="left"\]::after/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /\[data-drop-preview\]::after \{[^}]*inset: 44px/);
  assert.doesNotMatch(LINEAR_DENSITY_STYLES, /\[data-drop-preview\]::after \{ inset: 32px/);
  assert.match(TAB_WORKSPACE_STYLES, new RegExp(`--tab-split-edge-x: ${TAB_SPLIT_EDGE_X_CSS.replace("%", "\\%")}`));
  assert.match(TAB_WORKSPACE_STYLES, /\[data-split\] \.tab-drop-edges \{ top: var\(--tab-strip-h\); \}/);
  assert.match(TAB_WORKSPACE_STYLES, /\[data-tab-edge="left"\], body\.immersive-workbench \.tab-drop-edges \[data-tab-edge="right"\] \{ top: 0; bottom: 0; width: var\(--tab-split-edge-x\); z-index: 5; \}/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, new RegExp(`const TAB_SPLIT_EDGE_X = ${TAB_SPLIT_EDGE_X}`));
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, new RegExp(`const TAB_SPLIT_EDGE_Y = ${TAB_SPLIT_EDGE_Y}`));
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /const clampSplitRatio/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /paintResultPreview/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /paintTabReorder/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /paintDropPreview/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /focusedPaneBoxAfterDrop/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /tabDragCopy/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /querySelector\("\[data-tab-pane-body\]"\)/);
  assert.match(TAB_WORKSPACE_STYLES, /--tab-sash-gutter: 8px;/);
  assert.match(TAB_WORKSPACE_STYLES, /--tab-sash-hit: 12px;/);
  assert.match(TAB_WORKSPACE_STYLES, /\.tab-sash-handle \{/);
  assert.match(TAB_WORKSPACE_STYLES, /\.tab-split\[data-direction="row"\] > \.tab-sash::before \{[\s\S]*width: 1px;/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /\.tab-sash:hover, body\.immersive-workbench \.tab-sash:focus-visible \{ background: var\(--blue\)/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /\.tab-split\[data-direction="row"\] > \.tab-sash \{ width: 5px;/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /tab-sash-handle/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /#icon-grip/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /TAB_SASH_INSET/);
  assert.match(TAB_WORKSPACE_FACTORY_SCRIPT, /is-dragging/);
  assert.doesNotMatch(COSS_CONTROL_STYLES, /tab-sash:is\(:hover,:active\) \{ background: var\(--blue\)/);
  assert.doesNotMatch(TAB_WORKSPACE_STYLES, /tab-pane\.is-focused > \.tab-strip \{ box-shadow: inset 0 2px var\(--line-strong\)/);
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

  const samePaneNoop = focusedPaneBoxAfterDrop(state, ops, { paneId: left, edge: "left" }, false, left, first.id);
  assert.equal(samePaneNoop?.x, 0);
  assert.equal(samePaneNoop?.w, 50);
  assert.equal(state.panes.length, 2);

  const single = ops.create();
  ops.normalizeLayout(single);
  const singleId = single.focusedPaneId;
  // A pane whose one tab stands on the project home: moving that tab to its own edge changes nothing.
  const singleHome = ops.openItem(single, PAGES_PLUGIN_ID, "P1", "Page one");
  ops.openPlugin(single, "home");
  const singleMove = focusedPaneBoxAfterDrop(single, ops, { paneId: singleId, edge: "left" }, false, singleId, singleHome.id);
  assert.equal(singleMove?.w, 100);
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

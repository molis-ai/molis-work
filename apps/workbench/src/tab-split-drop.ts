/** Drop hit-testing, post-drop preview geometry, live reorder preview, and tab-strip width sharing.
 *  State changes stay in tab-workspace-ops; DOM paint stays in the tab-workspace client. */

export const TAB_SPLIT_EDGE_X = 0.22;
export const TAB_SPLIT_EDGE_Y = 0.24;
/** Same value as splitPane's `ratio: .5` in tab-workspace-ops. Preview reads the tree after that op, not this constant. */
export const TAB_SPLIT_RATIO = 0.5;
/** Visible canvas gap between split panes. */
export const TAB_SASH_GUTTER = 20;
/** Pointer hit strip centered on the gap. */
export const TAB_SASH_HIT = 20;
export const TAB_SASH_INSET = TAB_SASH_GUTTER / 2;
export const TAB_SASH_HALF = TAB_SASH_HIT / 2;

export const TAB_REORDER_MS = 190;

/** Chrome-like tab widths: hug content until the strip overflows, then share equally down to the minimum, then scroll
 *  (07-1 scheme A: tabs narrow first, to 96px, and only then does the strip scroll, with 全部标签 at its end). */
export const TAB_SHARE_MAX = 172;
export const TAB_SHARE_MIN = 96;
/** Narrow/touch: the 10px padding, a 44px title target and the 44px close; 72 cannot hold them. */
export const TAB_SHARE_MIN_TOUCH = 98;

/** A layout tree node as the tab workspace stores it: a pane, or a split of two children along a direction. */
export interface SplitNode { paneId?: string; direction?: string; ratio?: number; children?: SplitNode[] }

export interface SplitDropPane {
  id: string;
  tabs?: Array<{ id: string }>;
}

export interface SplitDropState {
  focusedPaneId?: string;
  panes: SplitDropPane[];
  layout?: { direction?: string; sizes?: number[]; tree?: SplitNode | null };
}

export interface SplitDropTarget {
  paneId?: string;
  edge?: string | null;
  beforeId?: string;
  groupId?: string;
}

export interface SplitDropOps {
  normalizeLayout(state: SplitDropState): unknown;
  splitPane(state: SplitDropState, targetPaneId: string, edge: string, mode: "copy" | "move" | "empty", sourcePaneId?: string, sourceTabId?: string | null): unknown;
  moveTab(state: SplitDropState, sourcePaneId: string, sourceTabId: string, targetPaneId: string, beforeId: string | undefined, copy: boolean, groupId?: string): unknown;
}

export interface TabReorderPane {
  id: string;
  tabs: Array<{ id: string; groupId?: string }>;
}

export interface TabReorderState {
  focusedPaneId?: string;
  panes: TabReorderPane[];
}

export interface TabReorderOps {
  moveTab(
    state: TabReorderState,
    fromId: string,
    tabId: string,
    toId: string,
    beforeId: string | undefined,
    copy: boolean,
    groupId?: string,
  ): unknown;
}

export const clampSplitRatio = (ratio?: number) => Math.min(0.85, Math.max(0.15, ratio || TAB_SPLIT_RATIO));

export const splitDropEdge = (x: number, y: number) => {
  if (x < TAB_SPLIT_EDGE_X) return "left";
  if (x > 1 - TAB_SPLIT_EDGE_X) return "right";
  if (y < TAB_SPLIT_EDGE_Y) return "top";
  if (y > 1 - TAB_SPLIT_EDGE_Y) return "bottom";
  return null;
};

type Size = { width: number; height: number };
type Box = { x: number; y: number; w: number; h: number };

/** Use the same bounds for the preview and the grid, including a neighbour's minimum size. */
export const splitDimensions = (node: SplitNode, box: Box, stage: Size) => {
  const length = (node.direction === "row" ? stage.width * box.w : stage.height * box.h) / 100;
  const bounds = splitRatioRange(node, length) || [0.15, 0.85];
  return { bounds, ratio: Math.min(bounds[1], Math.max(bounds[0], clampSplitRatio(node.ratio))) };
};

/** Percentage boxes for the current tree. The renderer accounts for the gutter inside each one. */
export const layoutPaneBoxes = (node: SplitNode | null | undefined, box?: Box, stage?: Size): (Box & { paneId: string })[] => {
  if (!box) box = { x: 0, y: 0, w: 100, h: 100 };
  if (!node) return [];
  if (node.paneId) return [{ paneId: node.paneId, x: box.x, y: box.y, w: box.w, h: box.h }];
  const ratio = stage ? splitDimensions(node, box, stage).ratio : clampSplitRatio(node.ratio);
  const children = node.children ?? [];
  if (node.direction === "row") {
    return layoutPaneBoxes(children[0], { ...box, w: box.w * ratio }, stage)
      .concat(layoutPaneBoxes(children[1], { ...box, x: box.x + box.w * ratio, w: box.w * (1 - ratio) }, stage));
  }
  return layoutPaneBoxes(children[0], { ...box, h: box.h * ratio }, stage)
    .concat(layoutPaneBoxes(children[1], { ...box, y: box.y + box.h * ratio, h: box.h * (1 - ratio) }, stage));
};

/** Clone state, apply the same drop ops the client uses, then return the pane the drop actually lands in. */
export const focusedPaneBoxAfterDrop = (state: SplitDropState, ops: SplitDropOps, target: SplitDropTarget, copy: boolean, sourcePaneId?: string, sourceTabId?: string, stage?: Size) => {
  if (!target.paneId) return null;
  const next: SplitDropState = JSON.parse(JSON.stringify(state));
  ops.normalizeLayout(next);
  if (sourcePaneId && sourceTabId) {
    if (target.edge) ops.splitPane(next, target.paneId, target.edge, copy ? "copy" : "move", sourcePaneId, sourceTabId);
    else ops.moveTab(next, sourcePaneId, sourceTabId, target.paneId, target.beforeId, copy, target.groupId);
  } else if (target.edge) {
    // A directory entry opens in a fresh pane and leaves the original document in place.
    ops.splitPane(next, target.paneId, target.edge, "empty");
  } else next.focusedPaneId = target.paneId;
  const tree = next.layout?.tree;
  if (stage && tree && !splitTreeFits(tree, stage.width, stage.height)) return null;
  return layoutPaneBoxes(tree, undefined, stage).find(item => item.paneId === next.focusedPaneId) ?? null;
};

/** Clone state, run the same moveTab the drop handler uses, return dest order. */
export const tabIdsAfterMove = (
  state: TabReorderState, ops: TabReorderOps, fromId: string, tabId: string, toId: string,
  beforeId: string | undefined, copy: boolean, groupId?: string,
) => {
  const next: TabReorderState = JSON.parse(JSON.stringify(state));
  ops.moveTab(next, fromId, tabId, toId, beforeId, copy, groupId);
  const dest = next.panes.find((pane: { id: string }) => pane.id === toId)
    || next.panes.find((pane: { id: string }) => pane.id === next.focusedPaneId);
  const tabs = dest?.tabs ?? [];
  const previous = new Set(state.panes.find(pane => pane.id === dest?.id)?.tabs.map(tab => tab.id));
  const movingId = copy ? tabs.find(tab => !previous.has(tab.id))?.id || tabId : tabId;
  return { paneId: dest?.id ?? toId, ids: tabs.map(tab => tab.id), movingId, groupId: tabs.find(tab => tab.id === movingId)?.groupId };
};

// Where a split's divider may go, and how it settles near the default (specs/visual-ui-experience §drag-split, VUX-24).

/**
 * The ratio range a split's divider may take when the split is `size` CSS px long along its direction: each side keeps the
 * room its own panes need (a pane its minimum; a split along the same direction its children's together, with the gap; a
 * split across it its larger child; a pane is 240 px wide or 160 px tall at least, room for its tab strip and a readable
 * column), and never past 15–85 %, the range the drop preview reads. `null` when both sides cannot
 * fit at once: the workspace then takes its narrow layout rather than clamping into an inverted range.
 */
export const splitRatioRange = (node: SplitNode, size: number): [number, number] | null => {
  const need = (item: SplitNode | undefined, direction: string | undefined): number => !item ? 0 : item.paneId ? (direction === "row" ? 240 : 160)
    : item.direction === direction ? need(item.children?.[0], direction) + need(item.children?.[1], direction) + 8
      : Math.max(need(item.children?.[0], direction), need(item.children?.[1], direction));
  const low = Math.max(0.15, need(node.children?.[0], node.direction) / size), high = Math.min(0.85, 1 - need(node.children?.[1], node.direction) / size);
  return size > 0 && low <= high ? [low, high] : null;
};

/** Every split in the tree fits at the stage's size (`width` × `height` CSS px); false when one would invert its range. */
export const splitTreeFits = (node: SplitNode | undefined, width: number, height: number): boolean => {
  if (!node || node.paneId) return true;
  const range = splitRatioRange(node, node.direction === "row" ? width : height);
  if (!range) return false;
  const ratio = Math.min(range[1], Math.max(range[0], node.ratio || 0.5));
  return node.direction === "row"
    ? splitTreeFits(node.children?.[0], width * ratio, height) && splitTreeFits(node.children?.[1], width * (1 - ratio), height)
    : splitTreeFits(node.children?.[0], width, height * ratio) && splitTreeFits(node.children?.[1], width, height * (1 - ratio));
};

/**
 * Snap with hysteresis: within 8 CSS px of `target` the divider settles on it, and once settled it stays until the pointer is
 * 16 px away, so a hand resting near the default does not make the edge flicker between the two.
 */
export const snapSplitRatio = (ratio: number, target: number, snapped: boolean, size: number): { ratio: number; snapped: boolean } => {
  const away = Math.abs(ratio - target) * size;
  const settle = snapped ? away <= 16 : away <= 8;
  return { ratio: settle ? target : ratio, snapped: settle };
};

/** Remaining px after chrome, and each flexible tab's content width. Null means hug. */
export const tabShareWidth = (available: number, hugWidths: number[], min = TAB_SHARE_MIN) => {
  const count = hugWidths.length;
  if (count <= 0) return null;
  if (available <= 0) return min;
  const hug = hugWidths.reduce((sum, width) => sum + width, 0);
  if (hug <= available + 0.5) return null;
  return Math.max(min, Math.floor(available / count));
};

export const tabShareMin = (touch: boolean) => (touch ? TAB_SHARE_MIN_TOUCH : TAB_SHARE_MIN);

/** Space `.tab-scroll` may occupy: strip minus add/split/other chrome and gaps.
 *  Pass the spacer's min-width in siblingChrome, not its stretched used width. */
export const tabScrollAllotment = (stripWidth: number, siblingChrome: number, gap: number, childCount: number) => {
  if (stripWidth <= 0) return 0;
  return Math.max(0, stripWidth - siblingChrome - gap * Math.max(0, childCount - 1));
};

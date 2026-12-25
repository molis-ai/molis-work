import type { BlueprintOpening } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { shownPlugin, tabUid } from "./tab-workspace-core.js";

/** The part of a workspace this reads and makes (`tab-workspace-core.ts`, which keeps it untyped). */
interface PaneLike { id: string; tabs: { plugin: string }[]; activeTabId: string | null; viewPlugin: string | null }
type TreeLike = { paneId?: string; direction?: string; ratio?: number; children?: TreeLike[] };
export interface WorkspaceLike { panes: PaneLike[]; layout: { tree?: TreeLike | null } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * How the panes stand, by the plugins in them (118-4). A plugin is there once however many of its records are open, and which one was is not
 * said. The Host's own pages (materials, settings) are no plugin's and stay out. Null where there is only the home, which every space opens at.
 */
export function openingOf(state: WorkspaceLike): BlueprintOpening | null {
  const panes = new Map(state.panes.map(pane => {
    const plugins = [...new Set([...pane.tabs.map(tab => tab.plugin), pane.viewPlugin ?? ""])].filter(plugin => UUID.test(plugin)), shown = shownPlugin(pane) as string;
    return [pane.id, { plugins, ...(plugins.includes(shown) ? { shown } : {}) }] as const;
  }));
  const walk = ({ paneId = "", direction, ratio = .5, children: [one, two] = [] }: TreeLike): BlueprintOpening => !one || !two ? panes.get(paneId) ?? { plugins: [] }
    : { direction: direction === "column" ? "column" : "row", ratio: Math.min(.95, Math.max(.05, ratio)), panes: [walk(one), walk(two)] };
  const first = panes.get(state.panes[0]?.id ?? "") ?? { plugins: [] };
  if (state.panes.length < 2) return first.plugins.length ? first : null;
  return state.layout.tree ? walk(state.layout.tree) : null;
}

/** A workspace that stands so, of the plugins this space has. Null when none of them is here. */
export function workspaceFrom(opening: BlueprintOpening, has: (plugin: string) => boolean, titleOf: (plugin: string) => string) {
  const panes: { id: string; tabs: { id: string; plugin: string; kind: "plugin"; title: string }[]; activeTabId: null; groups: []; viewPlugin: string | null }[] = [];
  type Node = { paneId: string } | { id: string; direction: "row" | "column"; ratio: number; children: Node[] };
  const walk = (node: BlueprintOpening): Node => {
    if ("panes" in node) return { id: tabUid(), direction: node.direction, ratio: node.ratio, children: [walk(node.panes[0]), walk(node.panes[1])] };
    const id = tabUid(), plugins = node.plugins.filter(has);
    panes.push({ id, tabs: plugins.map(plugin => ({ id: tabUid(), plugin, kind: "plugin" as const, title: titleOf(plugin) })), activeTabId: null, groups: [] as [], viewPlugin: node.shown !== undefined && plugins.includes(node.shown) ? node.shown : null });
    return { paneId: id };
  };
  const tree = walk(opening);
  if (!panes.some(pane => pane.tabs.length)) return null;
  return { panes, focusedPaneId: (panes.find(pane => pane.viewPlugin) ?? panes[0]!).id, layout: { direction: "direction" in tree ? tree.direction : "row", sizes: panes.map(() => 1), tree } };
}

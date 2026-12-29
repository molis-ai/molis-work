import type { ShowToast, Workspace, WorkspaceState } from "./ports.js";

type Layout = Pick<WorkspaceState, "side" | "exclusive"> & Partial<WorkspaceState>;
type Host = Pick<Workspace, "state" | "panesEl" | "showToast">;
const saving = new WeakSet<HTMLElement>();

export const sideRootOf = (id: string) =>
  document.querySelector<HTMLElement>(
    '#side-panel [data-side-pane-tab="' + CSS.escape(id) + '"] > [data-work-surface]',
  );

// Saving a document can change its title. Only the target, group membership and focus matter here.
const position = (state: Layout) => JSON.stringify([
  state.focusedPaneId,
  state.panes?.map(pane => [pane.id, pane.activeTabId, pane.viewPlugin,
    pane.tabs.map(tab => [tab.id, tab.plugin, tab.itemId, tab.groupId, tab.pinned])]),
  state.side.blocks.map(tab => [tab.id, tab.plugin, tab.item]),
]);

export async function saveClosingPages(getState: () => Layout, roots: HTMLElement[], showToast?: ShowToast) {
  const transition = globalThis.molisWorkAccountTransition;
  if (!transition) return false;
  const state = getState();
  if (roots.some(root => saving.has(root))) return false;
  const before = position(state);
  const owners = roots.map(root => [root.parentElement, root.dataset.paneTab]);
  for (const root of roots) saving.add(root);
  try {
    const saved = await transition.saveBeforeMove(roots[0]!, ...roots.slice(1)).catch(() => false);
    if (getState() !== state || state.exclusive || before !== position(state) ||
      roots.some((root, i) => !root.isConnected || root.parentElement !== owners[i]![0] || root.dataset.paneTab !== owners[i]![1]))
      return false;
    if (!saved) showToast?.(globalThis.t.text("common.parent.draft-could-not-be-saved-return-page-try"), true);
    return saved;
  } finally {
    for (const root of roots) saving.delete(root);
  }
}

// Preview the same pure tab operation. A move can keep a live page, drop a duplicate, or take
// a plugin's loose tabs with it. Do not ask retained pages to write or guess which copy survives.
export function beforeTabChange(workspace: Host, change: ((state: WorkspaceState) => void) | null, reopen?: string) {
  if (!globalThis.molisWorkAccountTransition) return;
  const { state } = workspace;
  const keys = (layout: WorkspaceState) => new Set([
    ...layout.panes.flatMap(pane => [pane.id + ":view", ...pane.tabs.map(tab => tab.id)]),
    ...layout.side.blocks.map(tab => tab.id),
  ]);
  const removed = keys(state);
  // Switching work items replaces the entire layout, including side pages.
  if (change) {
    const after = structuredClone(state);
    change(after);
    for (const id of keys(after)) if (id !== reopen) removed.delete(id);
  }
  if (!removed.size) return;
  const roots = [...workspace.panesEl.querySelectorAll<HTMLElement>("[data-tab-pane-body] > [data-pane-tab]")]
    .filter(node => removed.has(node.dataset.paneTab!));
  for (const tab of state.side.blocks) if (tab.kind === "pane" && removed.has(tab.id)) {
    const root = sideRootOf(tab.id);
    if (root) roots.push(root);
  }
  if (roots.length) return saveClosingPages(() => workspace.state, roots, workspace.showToast);
}

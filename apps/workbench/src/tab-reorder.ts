/** Live tab-strip reorder preview.
 *  State changes stay in tab-workspace-ops; DOM paint stays in the tab-workspace client. */

export const TAB_REORDER_MS = 190;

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

import type { SplitNode, SplitDropTarget } from "../../tab-split-drop.js";
import type { TabHost } from "./ports.js";

export interface Tab {
  id: string;
  kind: "plugin" | "item" | "system" | "side" | "pane";
  plugin: string;
  title: string;
  itemId?: string;
  item?: string;
  owner?: string;
  view?: string;
  pinned?: boolean;
  groupId?: string;
  collapsed?: boolean;
}
export interface Group {
  id: string;
  title: string;
  color: string;
  collapsed?: boolean;
}
export interface Pane {
  id: string;
  tabs: Tab[];
  activeTabId: string | null;
  viewPlugin: string | null;
  groups: Group[];
}
export interface SideState {
  side: { id: string; tabs: Tab[]; activeTabId: string | null; open: boolean; ratio: number; closed: string[] };
}
export interface LayoutNode extends SplitNode {
  id?: string;
  children?: LayoutNode[];
}
export interface WorkspaceState extends SideState {
  panes: Pane[];
  focusedPaneId: string;
  layout: { direction: string; sizes: number[]; tree?: LayoutNode | null };
  exclusive: string | null;
  solo: { paneId: string } | null;
}
export interface ClosedTab {
  paneId: string;
  plugin: string;
  side?: boolean;
  title?: string;
  tab?: Tab;
  tabs?: Array<{ tab: Tab; index: number }>;
  collapsed?: boolean;
  active?: boolean;
}
export interface DragTab {
  node: HTMLElement;
  paneId: string;
  tabId: string;
  width: number;
  members?: string[] | null;
  hoverBeforeId?: string;
  homeBeforeId?: string;
}
export interface DropTarget extends SplitDropTarget {
  paneId: string;
  groupId?: string;
  pane?: HTMLElement;
}
export interface SideView {
  key: string;
  title: string;
  plugin?: string;
}
export interface SideOptions {
  close?: boolean;
  tab?: string | null;
  view?: string;
  target?: unknown;
  focus?: boolean | "content";
  restore?: boolean;
}
export interface MenuEntry {
  key: string;
  icon: string;
  label: string;
  run(): void;
}
export interface SideOps {
  SIDE_RATIO: number[];
  sideActive(state: SideState): Tab | null;
  syncSide(state: SideState, views: SideView[], only: string | null, keep: (tab: Tab) => boolean): void;
  selectSide(state: SideState, id: string): void;
  openSide(state: SideState, id: string, views?: SideView[]): void;
  setSideOpen(state: SideState, open: boolean): void;
  setSideRatio(state: SideState, ratio: number): void;
  closeSideTab(state: SideState, id: string): ClosedTab | null;
  reopenSideTab(state: SideState, record: ClosedTab): Tab | null;
}
export interface SideHost {
  ops: SideOps;
  getState(): SideState;
  save?(): void;
  remember?: (record: ClosedTab, reopen: () => boolean) => void;
  undoChip?: (paneId: string) => HTMLElement | null;
  menu?: (button: HTMLElement, entries: MenuEntry[]) => void;
  removed?(plugin: string): boolean;
  gone?(tab: Tab): boolean;
  readText?: typeof globalThis.t.text;
  showObject?: (body: HTMLElement, tab: Tab, shown: boolean) => void;
  disposeObject?: (node: HTMLElement) => void;
  glyph?(plugin: string): string;
  toMain?: (id: string) => void;
  discussionObjects?: TabHost["discussionObjects"];
}

// tab-workspace-ops composes the layout operations in stages. These are the operations the
// view consumes once the side pane, automatic groups and split layout are all installed.
export interface TabOps extends SideOps {
  GROUP_COLORS: string[];
  create(): WorkspaceState;
  focused(state: WorkspaceState): Pane;
  activeTab(state: WorkspaceState): Tab | null;
  normalizeLayout(state: WorkspaceState): WorkspaceState;
  activate(state: WorkspaceState, paneId: string, tabId: string): void;
  setExclusive(state: WorkspaceState, surface: string | null): void;
  landAtProjectRoot(state: WorkspaceState): void;
  pluginTitle(plugin: string): string;
  pluginOfSurface(surface: string): string;
  tabKey(tab: Pick<Tab, "kind" | "plugin" | "itemId">): string;
  isLoose(tab?: Tab): boolean;
  shownPlugin(pane: Pane): string;
  pluginGroup(pane: Pane, plugin: string): Tab[];
  readView(state: WorkspaceState, paneId: string, tabId?: string): string | undefined;
  writeView(state: WorkspaceState, paneId: string, view?: string, tabId?: string): boolean;
  viewTab(state: WorkspaceState, paneId: string, tabId?: string): Tab | undefined;
  closePluginGroup(state: WorkspaceState, paneId: string, plugin: string): ClosedTab | null;
  reopenPluginGroup(state: WorkspaceState, record: ClosedTab): void;
  locate(state: WorkspaceState, plugin: string, itemId?: string): { paneId: string; side?: string } | null;
  movable(state: WorkspaceState, paneId: string, tabId?: string): Tab | null;
  moveToSide(state: WorkspaceState, paneId: string, tabId?: string): Tab | null;
  moveToMain(state: WorkspaceState, tabId: string): Tab | null;
  soloSide(state: WorkspaceState): boolean;
  toggleSolo(state: WorkspaceState, side?: boolean): void;
  settleSolo(state: WorkspaceState, side?: boolean): void;
  paneNumber(state: WorkspaceState, paneId: string): number;
  mergePanes(state: WorkspaceState): void;
  openPlugin(state: WorkspaceState, plugin: string): Tab;
  openItem(state: WorkspaceState, plugin: string, itemId: string, title?: string): Tab;
  openBeside(state: WorkspaceState, plugin: string, itemId?: string, title?: string): Tab;
  openBehind(state: WorkspaceState, plugin: string, itemId: string, title?: string, paneId?: string): void;
  closePane(state: WorkspaceState, paneId: string): void;
  closeTab(state: WorkspaceState, paneId: string, tabId: string): void;
  togglePinned(state: WorkspaceState, paneId: string, tabId: string): void;
  togglePluginGroup(state: WorkspaceState, paneId: string, plugin: string): void;
  toggleGroup(state: WorkspaceState, paneId: string, groupId: string): void;
  closeGroup(state: WorkspaceState, paneId: string, groupId: string): void;
  ungroup(state: WorkspaceState, paneId: string, groupId: string): void;
  addTabToNewGroup(state: WorkspaceState, paneId: string, tabId: string): void;
  addTabToGroup(state: WorkspaceState, paneId: string, tabId: string, groupId: string): void;
  removeTabFromGroup(state: WorkspaceState, paneId: string, tabId: string): void;
  setGroupColor(state: WorkspaceState, paneId: string, groupId: string, color: string): void;
  setGroupTitle(state: WorkspaceState, paneId: string, groupId: string, title: string): void;
  moveTab(state: WorkspaceState, fromId: string, tabId: string, toId: string, beforeId?: string, copy?: boolean): void;
  splitPane(state: WorkspaceState, paneId: string, edge: string, mode: string, sourcePaneId?: string, sourceTabId?: string | null): void;
}

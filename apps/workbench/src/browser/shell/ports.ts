import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { CATEGORY_COLOR_IDS, type CategoryColor } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DirectoryPageQuery } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { UiRequestInit, UiShowToastOptions, UiViewSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ClientDirectoryEntry } from "../../plugin-directory.js";
import { RELOAD_IN_PLACE_KEY } from "../../language-asset.js";
import type { SplitDropTarget, SplitNode } from "../../tab-split-drop.js";
import type { Host as AssistantHost } from "../assistant/types.js";
import type { MakeToolbar } from "../contextual/view.js";
import type { FrameHost, FramePack, FrameScope } from "../plugin-frame/types.js";
import type { PersonalPublishing } from "../publishing/personal.js";
import type { createSettingsReturn } from "../return-trips.js";
import type { createClones, createPluginGroups } from "./pane-clones.js";
import type { createMembership } from "./plugin-membership.js";
import type { createSidePane } from "./side-panel.js";
import type { workRecordsFactory } from "./plugin-event-recovery.js";
import type { createMenus } from "./tab-workspace-menus.js";
import type { createScrollMemory, createSystemTabs } from "./system-tabs.js";
import type { createPanes } from "./tab-workspace-panes.js";
import type { createPlaces } from "./tab-workspace-places.js";
import type { createOpenings } from "./tab-workspace-plugins.js";
import type { createStrip } from "./tab-workspace-strip.js";

export type ReadText = typeof globalThis.t.text;
export type Route = (path: string) => string;
export type ToastOptions = UiShowToastOptions & { action?: { label: string; onClick(): void }; undoLabel?: string };
export type ShowToast = (
  message: unknown,
  options?: boolean | ToastOptions,
  action?: ToastOptions["action"] | null,
) => void;
export type OpenItem = (plugin: string, itemId: string, title?: string, mode?: string) => void;
export type SetDirectory = (directory: string, persist?: boolean, focus?: boolean, origin?: HTMLElement | null) => void;
export type SetSurface = (surface: string, persist?: boolean, restoreScroll?: boolean, intent?: string) => void;
export type SetMode = (view: string, persist?: boolean, preserveMobile?: boolean) => void;
export type Records = ReturnType<typeof workRecordsFactory>;
export type PrepareIntent = string | { intent: string; mountObject?: NonNullable<FrameHost["mountObject"]> };

export interface ShellUi {
  mountPluginClient: FrameHost["mountPluginClient"];
  relay(): void;
  renderFilePreview: typeof import("@molis-ai/molis-work-design-system").renderFilePreviewHtml;
  interaction: AssistantHost["interaction"];
  receipts(text: ReadText): AssistantHost["receipts"];
  toolbar: MakeToolbar;
  connectors(): void;
  packs: FramePack[];
}
export interface PageHost {
  route: Route;
  translate: ReadText;
  projectId: string;
}
export interface MembershipHost extends PageHost {
  saveUiState(): void;
  showToast: ShowToast;
  leavePlugin(plugin: string): boolean;
  trackSurface(node: HTMLElement): void;
  untrackSurface(node: HTMLElement): void;
  directoryChanged(): void;
  leaveSettingsSection(section: string): void;
}
export interface MarketHost extends PageHost {
  mountPluginClient: ShellUi["mountPluginClient"];
  membership: ReturnType<typeof createMembership>;
  setSurface(surface: string): void;
  openTabItem: OpenItem;
  saveUiState(): void;
  setMobileView(view: string): void;
  openPlugin(plugin: string): void;
}
export interface SearchHost extends Pick<PageHost, "route" | "projectId"> {
  home?: boolean;
  itemTabs: string[];
  records?: Records;
  recordRoot?(): HTMLElement | null | undefined;
  openPluginRecord?(plugin: string, id: string): void;
  openPlugin?(plugin: string, view?: string): void;
  askAssistant?(words: string): void;
  /** 「以前的对话」, with these words looked for. */
  lookInPast?(words: string): void;
  /** Makes a project with the words that found nothing (the project list). */
  createProject?(name: string): void;
  showToast?: ShowToast;
  setMobileView(view: string): void;
  openTabItem?: OpenItem;
}
export interface PlacementHost {
  translate: ReadText;
  route: Route;
  headers(): Record<string, string>;
  projectTitle: string;
  itemTabs?: string[];
  openItem: OpenItem;
  openPluginRecord(plugin: string, id: string, page?: number): void;
  openItemView?(plugin: string, view?: string): void;
  closeItem?(plugin: string, id: string, show?: { itemId: string; title: string }): void;
  /** Publishing from the personal space, where this page is it. */
  publishing?(): PersonalPublishing | null | undefined;
}
export interface DirectoryHost {
  projectId: string;
  translate: ReadText;
  setDirectory: SetDirectory;
  setExclusive(surface: string | null): void;
  closeCover(): boolean | undefined;
  openCover(kind: string): void;
  noteCover(kind: string, place: string, replace?: boolean): void;
  registerCover(kind: string, open: (place?: string) => void): void;
  hideDirectory(): void;
  showToast: ShowToast;
  returns: ReturnType<typeof createSettingsReturn>;
  coverKind(): string | null;
}
/** Where a directory place leads, and how it is named and marked there. */
export interface DirectoryPlace {
  surface: string;
  name: string;
  icon?: string;
}
export interface DirectoryDrop {
  plugin: string;
  title: string;
  itemId?: string;
  view?: string;
}
export interface DirectoryListHost {
  drag?(event: PointerEvent, node: HTMLElement, entry: DirectoryDrop): void;
  route: Route;
  /** The list shows (its pane is open on it, not on the settings' own). */
  open(): boolean;
  places(): { home: DirectoryPlace; personal: DirectoryPlace[]; groups: DirectoryPlace[] };
  /** The page and the object in the focused pane. */
  front(): { plugin: string | null; item: string | null; view?: string };
  openPlace(surface: string, beside: boolean): void;
  openGroupView(plugin: string, view: string, panel?: string, directory?: DirectoryPageQuery): void;
  openRow(
    plugin: string,
    row: { id: string; title: string; collection: boolean; view?: string },
    how: "here" | "behind" | "beside",
  ): void;
  /** Something was chosen: where the list floats over the page it steps aside. */
  chosen(): void;
}
export interface ImmersiveHost {
  workspace: HTMLElement;
  treePane: HTMLElement;
  canonicalSurface(surface: string): string;
  getSurface(): string;
  setMobileView(view: string): void;
  saveUiState(): void;
  /** The directory came into sight: what it lists is read now. */
  directoryShown(): void;
}
export interface PluginPanelHost {
  membership: MarketHost["membership"];
  openBeside(plugin: string): void;
  startEntries(): ReturnType<typeof import("../project-home.js").mountStartEntries> | null;
}
export interface TabHost {
  /** Publishing from the personal space, where this page is it. */
  publishing?(): PersonalPublishing | null;
  prepareSurface(
    surface: HTMLElement | null | undefined,
    intent: PrepareIntent,
  ): Promise<boolean | FrameScope> | undefined;
  mountMaterialsClone(
    surface: HTMLElement,
  ): ReturnType<ReturnType<typeof import("../materials/reader.js").mountMaterialsStage>["mountClone"]> | null;
  mountHomeClone(surface: HTMLElement): ReturnType<typeof import("../project-home.js").mountHome> | undefined;
  returned(): void;
  discussionObjects: import("../side-tools/discussion/view.js").DiscussionObjects;
  showToast: ShowToast;
  route: Route;
  translate: ReadText;
  getSurface(): string;
  setWorkSurface: SetSurface;
  setDirectory: SetDirectory;
  setWorkspaceMode: SetMode;
  setMobileView(view: string): void;
  getProjectId(): string;
  openEntry(plugin: string, origin?: HTMLElement | null): void;
}
export interface DeferredHost extends Omit<FrameHost, "openBehind" | "openItem" | "openBeside" | "closeItem" | "openPlugin"> {
  openView(root: HTMLElement, selection: UiViewSelection): void;
  openBehind(plugin: string, itemId: string, title?: string): void;
  openItem(plugin: string, itemId: string, title?: string, view?: string, opened?: { from?: string; focus?: boolean; at?: string }): void;
  openBeside(plugin: string, itemId?: string, title?: string): void;
  closeItem(plugin: string, itemId: string, show?: { itemId: string; title: string }): void;
  openPlugin(plugin: string, view?: string, panel?: string, file?: unknown, directory?: DirectoryPageQuery): void;
  interaction: AssistantHost["interaction"];
  receipts: AssistantHost["receipts"];
  scope: FrameScope;
  translate: ReadText;
  api(path: string, method?: UiRequestInit["method"], body?: unknown, fallback?: string): Promise<unknown>;
  headers(): Record<string, string>;
}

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
  side: { id: string; blocks: Tab[]; recent: string[]; open: boolean; width: number | null };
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
}
export interface DragTab {
  node: HTMLElement;
  paneId: string;
  tabId: string;
  width: number;
  members?: string[] | null;
  hoverBeforeId?: string;
  hoverPaneId?: string;
}
export interface DropTarget extends SplitDropTarget {
  paneId: string;
  strip?: boolean;
}
export interface SideView {
  key: string;
  title: string;
  plugin?: string;
}
/** `molis:side-open`: show a view beside the work (`plugin` with `view` names a plugin's), with what to show in it, or put it away. */
export interface SideRequest {
  tab?: string | null;
  view?: string;
  target?: unknown;
  focus?: boolean;
  close?: boolean;
  /** AI has come to work in it: the column gives it half the window while it stays in front, unless the person set a width. */
  roomy?: boolean;
  /** What the work in front is now about: told to the block when it is in sight, which goes along if it stood beside that work. Opens nothing. */
  follow?: boolean;
}
export interface SideOps {
  sideFront(state: SideState): Tab | null;
  syncSide(state: SideState, views: SideView[], keep: (tab: Tab) => boolean): void;
  openSide(state: SideState, key: string, views?: SideView[]): Tab | null;
  touchSide(state: SideState, key: string): Tab | null;
  closeSide(state: SideState, id: string): ClosedTab | null;
  reopenSide(state: SideState, record: ClosedTab): Tab | null;
  setSideOpen(state: SideState, open: boolean): void;
  setSideWidth(state: SideState, width: number | null): void;
}
export interface SideHost {
  ops: SideOps;
  showToast?: ShowToast;
  getState(): Pick<WorkspaceState, "side" | "exclusive">;
  save?(): void;
  remember?: (record: ClosedTab, reopen: () => boolean) => void;
  removed?(plugin: string): boolean;
  gone?(tab: Tab): boolean;
  /** Where the person is beside the column, for a record that says where it was written. */
  place(): { url: string; title: string | null };
  showObject?: (body: HTMLElement, tab: Tab, shown: boolean) => void;
  disposeObject?: (node: HTMLElement) => void;
  toMain?: (id: string) => void;
  /** The person's own close: `apply` is the same close on the arrangement it is given, `close` does it, once they agreed where work would stop with it. */
  closing?: (apply: (state: WorkspaceState) => unknown, close: () => void) => void;
  discussionObjects?: TabHost["discussionObjects"];
}

// tab-workspace-ops composes the layout operations in stages. These are the operations the
// view consumes once the side pane, automatic groups and split layout are all installed.
export interface TabOps extends SideOps {
  GROUP_COLORS: readonly CategoryColor[];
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
  selectSideRecord(state: WorkspaceState, block: Tab, itemId: string, title?: string): boolean;
  moveToSide(state: WorkspaceState, paneId: string, tabId?: string): Tab | null;
  moveToMain(state: WorkspaceState, tabId: string): Tab | null;
  toggleSolo(state: WorkspaceState): void;
  settleSolo(state: WorkspaceState): void;
  paneNumber(state: WorkspaceState, paneId: string): number;
  mergePanes(state: WorkspaceState): void;
  splitBeside(state: WorkspaceState, edge: string): void;
  splitDirection(state: WorkspaceState): string;
  turnSplit(state: WorkspaceState): void;
  openPlugin(state: WorkspaceState, plugin: string): Tab;
  openItem(state: WorkspaceState, plugin: string, itemId: string, title?: string, view?: string): Tab;
  openBeside(state: WorkspaceState, plugin: string, itemId?: string, title?: string, view?: string): WorkspaceState;
  openBehind(state: WorkspaceState, plugin: string, itemId: string, title?: string, paneId?: string, view?: string): Tab;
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
  moveTab(
    state: WorkspaceState,
    fromId: string,
    tabId: string,
    toId: string,
    beforeId?: string,
    copy?: boolean,
    groupId?: string,
  ): void;
  splitPane(
    state: WorkspaceState,
    paneId: string,
    edge: string,
    mode: string,
    sourcePaneId?: string,
    sourceTabId?: string | null,
  ): void;
}

export interface SavedItemLayout {
  state: WorkspaceState;
  openingSource?: boolean;
  openRecords: Record<string, string>;
  history: Record<string, { stack: string[]; index: number }>;
}

export interface Workspace {
  panes: ReturnType<typeof createPanes>;
  clones: ReturnType<typeof createClones>;
  strip: ReturnType<typeof createStrip>;
  places: ReturnType<typeof createPlaces>;
  plugins: ReturnType<typeof createOpenings>;
  menus: ReturnType<typeof createMenus>;
  readonly root: HTMLElement;
  state: WorkspaceState;
  readonly windowStorageKey: string;
  currentWorkItemId: string | null;
  readonly readLayout: (item: string | null) => { state?: unknown; openingSource?: boolean; openRecords?: unknown; history?: unknown } | undefined;
  readonly readItemLayouts: () => Record<string, SavedItemLayout>;
  openingSource: boolean;
  openRecords: Record<string, string>;
  readonly tabHistory: Map<string, { stack: string[]; index: number }>;
  readonly itemsStorageKey: string;
  readonly storageKey: string;
  unsaved: boolean;
  readonly showToast: TabHost["showToast"];
  readonly ops: TabOps;
  readonly panesEl: HTMLElement;
  readonly host: TabHost;
  readonly removedPlugin: (plugin: string) => boolean;
  readonly pool: HTMLElement;
  systemTabs: ReturnType<typeof createSystemTabs>;
  readonly exclusiveEl: HTMLElement | null;
  applying: boolean;
  applyQueued: boolean;
  readonly titlebarStrip: HTMLElement | null;
  readonly setWorkSurface: TabHost["setWorkSurface"];
  column: string;
  sidePane: ReturnType<typeof createSidePane>;
  readonly getSurface: () => string;
  readonly setDirectory: TabHost["setDirectory"];
  readonly personal: boolean;
  readonly goneRecord: (tab: Tab) => boolean;
  readonly showRemoved: (body: HTMLElement, plugin: string | null) => void;
  readonly showGone: (body: HTMLElement, tab: Tab | null, close: () => void) => void;
  readonly surfaceShows: Map<string, string>;
  restoreScroll: ReturnType<typeof createScrollMemory>["restoreScroll"];
  historyLock: boolean;
  rememberScroll: ReturnType<typeof createScrollMemory>["rememberScroll"];
  readonly persistHistory: () => void;
  pluginRequestedOnLoad: boolean;
  readonly iconOf: (plugin: string) => string;
  pluginGroups: ReturnType<typeof createPluginGroups>;
  readonly placeOf: (plugin: string) => ClientDirectoryEntry | undefined;
  readonly failedPlugin: (plugin: string) => boolean;
  readonly iconSvgOf: (plugin: string) => string | null;
  readonly GROUP_COLOR: Record<string, string>;
  readonly watchTitlebar: (strip: HTMLElement) => void;
  readonly tabShareObserver: ResizeObserver;
  readonly COVER_OPENERS: Record<string, string>;
  readonly activeCoverOpener: () => string | null;
  coverPlace: string;
  readonly HISTORY_LIMIT: number;
  readonly coverOpeners: Map<string, (place: string) => void>;
  readonly saveRecords: () => void;
  announcedPlace: { paneId: string; place: string; cover?: string | null };
  readonly MAC: boolean;
  readonly safeQueryAll: (scope: ParentNode, selector: string) => HTMLElement[];
  readonly recordRowOf: (plugin: string) => string[] | null;
  /** What was asked to be shown of an item as it opens (a round of a conversation), told to its page once. */
  readonly askedAt: Map<string, string>;
  readonly lastSelection: WeakMap<HTMLElement, { paneTab?: string; itemId?: string | null; view?: string; at: number }>;
  readonly shellCollapse: Set<string>;
  readonly collapsePluginStage: (plugin: string) => void;
  cancelRecordJump: (() => void) | null;
  readonly openInSide: (plugin: string, item?: string, title?: string, page?: number) => boolean;
  readonly setMobileView: TabHost["setMobileView"];
  readonly searchRowOf: (plugin: string) => string[] | null;
  readonly openItemInSide: (plugin: string, item: string, title?: string, origin?: string) => boolean;
  readonly tabMenu: HTMLElement;
  tabMenuAnchor: HTMLElement | null;
  readonly readText: typeof globalThis.t.text;
  directory: ClientDirectoryEntry[];
}

declare global {
  var molisWorkHomeView: typeof import("../project-home.js");
  var molisWorkMainline: typeof import("../mainline-entry.js");
  var molisWorkPersonalAccessCard: boolean | undefined;
  var molisWorkAttentionSequence: () => number;
  var molisWorkOpenPlugin: DeferredHost["openPlugin"] | undefined;
  var __molisSideLinks: boolean | undefined;
  var molisCraft: import("@molis-ai/molis-work-plugin-sdk/page-globals").MolisCraft | undefined;
}

export const GROUP_COLOR: Record<string, string> = Object.fromEntries(CATEGORY_COLOR_IDS.map(id => [id, `var(--garden-${id})`]));

export const COVER_OPENERS: Record<string, string> = {
  settings: '[data-directory-open="settings"]',
  capabilities: "[data-capabilities-open]",
  "project-settings": '[data-directory-open="project-settings"]',
  market: '[data-global-menu] [data-plugin-id="market"]',
};

export const safeQueryAll = (scope: ParentNode, selector: string) => {
  try {
    return [...scope.querySelectorAll<HTMLElement>(selector)];
  } catch {
    return [];
  }
};

export const safeClosest = (element: HTMLElement, selector: string) => {
  try {
    return element?.closest<HTMLElement>(selector) || null;
  } catch {
    return null;
  }
};

export function showRemovedStage(ops: TabOps, body: HTMLElement, plugin: string | null) {
  let stage = body?.querySelector<HTMLElement>(":scope > [data-tab-removed-stage]");
  if (!plugin || !body) {
    stage?.remove();
    return;
  }
  if (!stage) {
    stage = document.createElement("div");
    stage.className = "mw-empty tab-removed-stage";
    stage.setAttribute("role", "status");
    body.append(stage);
  }
  if (stage.dataset.tabRemovedStage === plugin) return;
  stage.dataset.tabRemovedStage = plugin;
  const title = document.createElement("h2"),
    note = document.createElement("p");
  title.textContent = globalThis.t.text("workbench.tab-workspace.plugin-was-removed-project", {
    plugin: ops.pluginTitle(plugin),
  });
  note.textContent = globalThis.t.text("workbench.tab-workspace.its-tabs-content-still-here-add-back-project");
  stage.replaceChildren(title, note);
}

export function showGoneStage(
  ops: TabOps,
  openPlugin: (plugin: string) => void,
  body: HTMLElement,
  tab: Tab | null,
  close: () => void,
) {
  let stage = body?.querySelector<HTMLElement>(":scope > [data-tab-gone-stage]");
  if (!tab || !body) {
    stage?.remove();
    return;
  }
  if (!stage) {
    stage = document.createElement("div");
    stage.className = "mw-empty tab-removed-stage";
    stage.setAttribute("role", "status");
    body.append(stage);
  }
  if (stage.dataset.tabGoneStage === tab.id) return;
  stage.dataset.tabGoneStage = tab.id;
  const title = document.createElement("h2"),
    note = document.createElement("p"),
    actions = document.createElement("div");
  title.textContent = globalThis.t.text("workbench.tab-workspace.one-no-longer-here");
  note.textContent = globalThis.t.text("workbench.tab-workspace.may-have-been-deleted-moved-another-project-tab");
  const button = (label: string, variant: string, run: () => void) => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "mw-btn mw-btn--" + variant;
    node.textContent = label;
    node.addEventListener("click", run);
    return node;
  };
  actions.className = "mw-empty__actions";
  actions.append(
    button(globalThis.t.text("workbench.tab-workspace.close-tab"), "secondary", close),
    button(
      globalThis.t.text("workbench.tab-workspace.back-plugin-list", { plugin: ops.pluginTitle(tab.plugin) }),
      "ghost",
      () => openPlugin(tab.plugin),
    ),
  );
  stage.replaceChildren(title, note, actions);
}

export function collapseSurfaceStage(topLevelSurface: (plugin: string) => HTMLElement | null, plugin: string) {
  const surface = topLevelSurface(plugin);
  if (!surface) return;
  surface.setAttribute("data-expanded", "false");
  const workspace = surface.querySelector<HTMLElement>(".plugin-stage-workspace, [data-artifact-stage-workspace]");
  if (workspace) workspace.hidden = true;
  surface.querySelectorAll<HTMLElement>(".is-selected").forEach((row) => {
    row.classList.remove("is-selected");
    if (row.hasAttribute("aria-selected")) row.setAttribute("aria-selected", "false");
  });
  [surface, ...surface.querySelectorAll<HTMLElement>("[data-assistant-context]")].forEach((node) => {
    if (!node.hasAttribute("data-assistant-context")) return;
    try {
      const context = JSON.parse(node.getAttribute("data-assistant-context") || "{}");
      if (!context.object && !context.open_id) return;
      delete context.object;
      delete context.open_id;
      delete context.unsaved;
      node.setAttribute("data-assistant-context", JSON.stringify(context));
    } catch {
      /* Ignore malformed assistant context metadata on surface. */
    }
  });
}

/** A restored window and an in-window switch read the same per-item records and history. */
export function savedOpenRecords(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1]));
}

export function restoreTabHistory(history: Workspace["tabHistory"], value: unknown, limit: number) {
  history.clear();
  if (!isRecord(value)) return;
  for (const [paneId, entry] of Object.entries(value)) {
    if (!isRecord(entry) || !Array.isArray(entry.stack)) continue;
    const stack = entry.stack.filter((id): id is string => typeof id === "string").slice(-limit);
    if (stack.length) history.set(paneId, { stack, index: Math.max(-1, Math.min(Number(entry.index) || 0, stack.length - 1)) });
  }
}

export function loadInitialTabWorkspaceStorage(projectId: string, historyLimit: number) {
  const storageKey = "molis-work-tab-workspace:" + (projectId || "board");
  const itemsStorageKey = storageKey + ":by-item";
  const activeItemStorageKey = storageKey + ":active-item";
  const windowStorageKey = storageKey + ":window";
  const recordsKey = "molis-work-plugin-records:" + (projectId || "board");
  const historyKey = "molis-work-tab-history:" + (projectId || "board");
  function read(get: () => string | null): unknown {
    try { return JSON.parse(get() || "null"); } catch { return null; }
  }
  const readItemLayouts = (): Record<string, SavedItemLayout> => {
    const parsed = read(() => localStorage.getItem(itemsStorageKey));
    return isRecord(parsed) ? parsed as Record<string, SavedItemLayout> : {};
  };
  const readLayout: Workspace["readLayout"] = id => id ? readItemLayouts()[id] : {
    state: read(() => localStorage.getItem(storageKey)),
    openRecords: read(() => localStorage.getItem(recordsKey)),
    history: read(() => sessionStorage.getItem(historyKey)),
  };
  const windowLayout = (() => {
    try {
      if (!sessionStorage.getItem(RELOAD_IN_PLACE_KEY)) return null;
      sessionStorage.removeItem(RELOAD_IN_PLACE_KEY);
      const saved = JSON.parse(sessionStorage.getItem(windowStorageKey) || "null");
      return saved && typeof saved === "object" ? saved : null;
    } catch {
      return null;
    }
  })();
  const currentWorkItemId = windowLayout
    ? typeof windowLayout.item === "string"
      ? windowLayout.item
      : null
    : (() => {
        try {
          return localStorage.getItem(activeItemStorageKey) || null;
        } catch {
          return null;
        }
      })();
  const layout = readLayout(currentWorkItemId);
  const tabHistory: Workspace["tabHistory"] = new Map();
  const openRecords = savedOpenRecords(layout?.openRecords);
  restoreTabHistory(tabHistory, layout?.history, historyLimit);
  return {
    readLayout,
    layout,
    storageKey,
    itemsStorageKey,
    activeItemStorageKey,
    windowStorageKey,
    recordsKey,
    historyKey,
    readItemLayouts,
    windowLayout,
    currentWorkItemId,
    openRecords,
    tabHistory,
  };
}

export function stripDuplicateIds(rootNode: HTMLElement) {
  if (rootNode.id) rootNode.removeAttribute("id");
  rootNode.querySelectorAll<HTMLElement>("[id]").forEach((el) => el.removeAttribute("id"));
}

/** A missing version needs its explanation and way back, but cannot satisfy an embed. */
export function showArtifactDetail(shell: HTMLElement | null, detail: HTMLElement) {
  const selected = Boolean(detail.querySelector("[data-artifact-id]"));
  const expanded = selected || Boolean(detail.querySelector("[data-artifact-missing]"));
  shell?.setAttribute("data-expanded", String(expanded));
  if (detail.parentElement) detail.parentElement.hidden = !expanded;
  return selected;
}

export async function loadArtifactCloneView(
  host: Pick<TabHost, "route">,
  requests: WeakMap<HTMLElement, AbortController>,
  surface: HTMLElement,
  itemId: string,
  refresh = false,
): Promise<boolean | undefined> {
  const routeFn = typeof host.route === "function" ? host.route : (p: string) => p;
  const base = routeFn("/artifacts");
  const raw = itemId || base;
  const path = !raw.startsWith(base) && raw.startsWith("/artifacts") ? routeFn(raw) : raw;
  const detail = surface.querySelector<HTMLElement>("[data-artifact-detail]");
  const directory = surface.querySelector<HTMLElement>("[data-artifact-directory]");
  if (!detail || !directory) return;
  if (!refresh && detail.dataset.artifactFragmentPath === path) return;
  delete detail.dataset.artifactFragmentPath;
  requests.get(surface)?.abort();
  const controller = new AbortController();
  requests.set(surface, controller);
  try {
    const html = await molisWorkRequest<string>(path, {
      as: "text",
      accept: [404],
      headers: { "x-molis-work-fragment": "artifact-workbench" },
      signal: controller.signal,
      fallback: globalThis.t.text("workbench.plugin-workbench.could-not-load-artifacts"),
    });
    if (requests.get(surface) !== controller || !surface.isConnected) return;
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const nextDir = tpl.content.querySelector<HTMLElement>("[data-artifact-directory]");
    const nextDetail = tpl.content.querySelector<HTMLElement>("[data-artifact-detail]");
    if (surface.parentElement?.hasAttribute("data-plugin-embedded")) {
      directory.hidden = true;
      nextDetail?.querySelector<HTMLElement>("[data-artifact-collapse]")?.remove();
    } else if (nextDir) {
      directory.replaceChildren(...nextDir.childNodes);
      stripDuplicateIds(directory);
    }
    if (nextDetail) {
      detail.replaceChildren(...nextDetail.childNodes);
      stripDuplicateIds(detail);
    }
    detail.dataset.artifactFragmentPath = path;
    return showArtifactDetail(surface.querySelector<HTMLElement>("[data-artifact-stage-shell]") || surface, detail);
  } catch (error) {
    if (requests.get(surface) !== controller || !surface.isConnected) return false;
    if (controller.signal.aborted || isAbortError(error)) return false;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    const message = document.createElement("p");
    molisWorkRequest.show(message, error, globalThis.t.text("workbench.plugin-workbench.could-not-load-artifacts"));
    const retryButton = document.createElement("button");
    retryButton.type = "button";
    retryButton.className = "mw-btn mw-btn--secondary mw-btn--sm";
    retryButton.textContent = globalThis.t.text("common.control.retry");
    retryButton.addEventListener("click", () => void loadArtifactCloneView(host, requests, surface, path, true));
    box.append(message, retryButton);
    const shellNode = surface.querySelector<HTMLElement>("[data-artifact-stage-shell]") || surface;
    if (surface.parentElement?.hasAttribute("data-plugin-embedded")) {
      directory.hidden = true;
      shellNode.setAttribute("data-expanded", "true");
      if (detail.parentElement) detail.parentElement.hidden = false;
      detail.replaceChildren(box);
    } else if (detail.parentElement && !detail.parentElement.hidden) {
      detail.replaceChildren(box);
    } else {
      shellNode.setAttribute("data-expanded", "false");
      directory.replaceChildren(box);
    }
    return false;
  } finally {
    if (requests.get(surface) === controller) requests.delete(surface);
  }
}

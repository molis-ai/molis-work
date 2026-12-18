import type { UiRequestInit, UiShowToastOptions, UiViewSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameHost, FramePack, FrameScope } from "../plugin-frame/types.js";
import type { Host as AssistantHost } from "../assistant/types.js";
import type { MakeToolbar } from "../contextual/view.js";
import type { createMembership } from "./plugin-membership.js";
import type { workRecordsFactory } from "./work-records.js";
import type { createSettingsReturn } from "../settings-return.js";
import type { PersonalPublishing } from "../publishing/personal.js";

export type ReadText = typeof globalThis.t.text;
export type Route = (path: string) => string;
export type ToastOptions = UiShowToastOptions & { action?: { label: string; onClick(): void }; undoLabel?: string };
export type ShowToast = (message: unknown, options?: boolean | ToastOptions, action?: ToastOptions["action"] | null) => void;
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
  executors(): ReturnType<NonNullable<ReturnType<typeof import("../assistant/island.js").createAssistant>>["executors"]>;
}
export interface SearchHost extends PageHost {
  home?: boolean;
  itemTabs: string[];
  records?: Records;
  recordRoot?(): HTMLElement | null | undefined;
  openPluginRecord?(plugin: string, id: string): void;
  openPlugin?(plugin: string, view?: string): void;
  askAssistant?(words: string): void;
  showToast?: ShowToast;
  setMobileView(view: string): void;
  noteSearchActivity(delay?: number): void;
  openTabItem?: OpenItem;
  expandDirectory?(id: string): void;
}
export interface PlacementHost {
  translate: ReadText;
  route: Route;
  headers(): Record<string, string>;
  projectTitle: string;
  itemTabs?: string[];
  openItem: OpenItem;
  openPluginRecord(plugin: string, id: string): void;
  openItemView?(plugin: string, view?: string): void;
  closeItem?(plugin: string, id: string): void;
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
  hue?: string | null;
}
export interface DirectoryListHost {
  route: Route;
  /** The list shows (its pane is open on it, not on the settings' own). */
  open(): boolean;
  places(): { home: DirectoryPlace; personal: DirectoryPlace[]; groups: DirectoryPlace[] };
  /** The page and the object in the focused pane. */
  front(): { plugin: string | null; item: string | null };
  openPlace(surface: string, beside: boolean): void;
  openRow(plugin: string, row: { id: string; title: string; collection: boolean }, how: "here" | "behind" | "beside"): void;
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
  prepareSurface(surface: HTMLElement | null | undefined, intent: PrepareIntent): Promise<boolean | FrameScope> | undefined;
  mountMaterialsClone(
    surface: HTMLElement,
  ): ReturnType<ReturnType<typeof import("../materials/stage.js").mountMaterialsStage>["mountClone"]> | null;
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
export interface DeferredHost extends Omit<FrameHost, "openBehind" | "openItem" | "openBeside" | "openPlugin"> {
  openView(root: HTMLElement, selection: UiViewSelection): void;
  openBehind(plugin: string, itemId: string, title?: string): void;
  openItem(plugin: string, itemId: string, title?: string, view?: string, opened?: { from?: string }): void;
  openBeside(plugin: string, itemId?: string, title?: string): void;
  openPlugin(plugin: string, view?: string, panel?: string, file?: unknown): void;
  interaction: AssistantHost["interaction"];
  receipts: AssistantHost["receipts"];
  scope: FrameScope;
  translate: ReadText;
  api(path: string, method?: UiRequestInit["method"], body?: unknown, fallback?: string): Promise<unknown>;
  headers(): Record<string, string>;
}

declare global {
  var molisWorkHomeView: typeof import("../project-home.js");
  var molisWorkMainline: typeof import("../mainline-entry.js");
  var molisWorkPersonalAccessCard: boolean | undefined;
  var molisWorkAttentionSequence: () => number;
  var molisWorkOpenPlugin: DeferredHost["openPlugin"] | undefined;
  var molisWorkbenchPositionFrom: (frame: Element) => { navigationFrom(): (result: unknown) => boolean; changed(): void } | null;
  interface Window {
    molisWorkbenchPositionFrom?: typeof molisWorkbenchPositionFrom;
  }
  var __molisSideLinks: boolean | undefined;
  var molisCraft: import("@molis-ai/molis-work-plugin-sdk/page-globals").MolisCraft | undefined;
}

import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderSideBrowser } from "./side-panel-browser.js";
import { renderSideComputer } from "./side-panel-computer.js";
import { renderSideFiles } from "./side-panel-files.js";
import { renderSideHelp } from "./side-panel-help.js";
import { BACKGROUND_TASKS_STYLES } from "./styles/background-tasks.js";
import { renderBarTools, renderSideBlock, renderSideColumn } from "@molis-ai/molis-work-design-system";
import { DISCUSSION_UNIFIED_STYLES, renderDiscussionDockedPane } from "./discussion-unified.js";

/**
 * The right side of the workbench (decision 101; docs/design/whole-product): the tools at the right end of the bottom bar and the
 * column of blocks they open beside the work. Host layout only: which blocks are open, in what order, which are folded and how
 * wide the column is are kept in the tab workspace's state (`state.side`, the rules in tab-workspace-ops.ts `withSidePane`). What a
 * block shows belongs to its owner: the discussion to `discussion-unified.ts` and the shared server, the browser to the local
 * browser service, 资料 to the plugins that declare file sources, a plugin view to that plugin.
 *
 * Every view is drawn once, hidden, and keeps its own document once opened (browser/shell/side-panel.ts). Other surfaces open
 * one with `molis:side-open`.
 */
export interface SidePanelPrimitives {
  readText(value: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
}

/** A page of the platform's own that the Host draws in the column. */
type SidePage = "item-contents" | "files" | "browser" | "computer" | "discussion" | "conversation" | "help" | "tasks";

/**
 * One view of the right side, the platform's or a plugin's (91B-0a): its tool, its place among the others and where its document
 * comes from. A plugin view is a declared `ui.views[slot="side"]` the Host serves in a frame, never positioned by the plugin; a
 * platform view is a page the Host draws here. Both open, order and close the same way.
 */
export interface SideTab {
  /** Its identity in `molis:side-open` and in the workspace's `state.side`: a platform page's name, or `<plugin_id>/<view_id>`. */
  readonly key: string;
  readonly title: string;
  readonly icon: PluginIconName;
  /** Its place among all the tools (a plugin's Manifest `order`): no tool is first by being the Host's. */
  readonly order: number;
  /** A summon chord (`Mod+Shift+I`): opens and focuses the block from anywhere; again closes it. */
  readonly keys?: string;
  /** Opened only by something that asks for it (a parked card, help, the work item's contents); no tool of its own stands in the bar. */
  readonly onRequest?: true;
  /** The plugin whose focused object this view follows (`context_binding: "focused-object"`); offered while that plugin is in front. */
  readonly follows?: string;
  readonly mount: { readonly page: SidePage } | { readonly src: string };
}

/** Which of the side's own views a page offers: a project's tools, and the background tasks where the page reads them. */
export interface SideViews {
  readonly projectTools?: boolean;
  readonly tasks?: boolean;
}

interface PlatformPage { readonly page: SidePage; readonly icon: PluginIconName; readonly order: number; readonly onRequest?: true }

const PAGE_LABEL = {
  "item-contents": "workbench.side-panel-tab.item-contents",
  files: "workbench.side-panel-tab.materials",
  browser: "workbench.side-panel-tab.browser",
  computer: "workbench.side-panel-tab.computer",
  discussion: "workbench.side-panel-tab.discussion",
  conversation: "workbench.side-panel-tab.conversation",
  help: "workbench.side-panel-tab.help",
  tasks: "workbench.side-panel-tab.background-tasks",
} as const satisfies Record<SidePage, string>;

/** The platform's own pages among the plugins' (side-shelf §3.1: Shelf · 灵光 · 资料 · 浏览器 · 电脑 · 讨论; 资料 was 文件, specs/project-knowledge §8.1). */
const PROJECT_PAGES: readonly PlatformPage[] = [
  { page: "files", icon: "folder", order: 20 },
  { page: "browser", icon: "globe", order: 30 },
  { page: "computer", icon: "system", order: 40 },
  // Right-sidebar IM stays beside the work (Decision 66 R21).
  { page: "discussion", icon: "message", order: 50 },
  // 「这件事的东西」: what belongs to the current work item (specs/work-mainline §4.3, Batch 37-2).
  { page: "item-contents", icon: "folder-tree", order: 52, onRequest: true },
  // 「对话」: the event cards parked beside the work (specs/work-line §4.4, WLN-14), while one is parked there.
  { page: "conversation", icon: "panel", order: 55, onRequest: true },
  // 「帮助」: on-demand help moved here ("在右栏继续看", Batch 03/40 VUX-55).
  { page: "help", icon: "question", order: 58, onRequest: true },
];
/** The background tasks, after them: what was the title bar's button (workbench-navigation「三个方案共用的部分」3). */
const TASKS_PAGE: PlatformPage = { page: "tasks", icon: "activity", order: 60 };

/** A plugin's declared side view as a tab; `src` is where the Host serves its document. */
export function pluginSideTab(view: { readonly plugin_id: string; readonly view_id: string; readonly title: string; readonly icon?: string | null;
  readonly order?: number; readonly keys?: string; readonly context_binding?: "focused-object" }, src: string): SideTab {
  return { key: `${view.plugin_id}/${view.view_id}`, title: view.title, icon: (view.icon ?? "package") as PluginIconName, order: view.order ?? 100,
    ...(view.keys ? { keys: view.keys } : {}), ...(view.context_binding ? { follows: view.plugin_id } : {}), mount: { src } };
}

function sideTabs(pluginTabs: readonly SideTab[], views: SideViews): SideTab[] {
  const pages = [...views.projectTools === false ? [] : PROJECT_PAGES, ...views.tasks ? [TASKS_PAGE] : []]
    .map(({ page, icon, order, onRequest }): SideTab => ({ key: page, title: uiText.text(PAGE_LABEL[page]), icon, order, ...(onRequest ? { onRequest } : {}), mount: { page } }));
  return [...pages, ...pluginTabs].sort((a, b) => a.order - b.order);
}

/** A view's id in the page: a platform page by its name, a plugin view under `plugin:`, so neither can take the other's. */
const domId = (tab: SideTab) => "page" in tab.mount ? tab.key : `plugin:${tab.key}`;

/** The tools at the right end of the bottom bar, one per view; what does not fit goes behind the last one (browser/shell/bar-tools.ts). */
export function renderSideTools(pluginTabs: readonly SideTab[] = [], views: SideViews = {}): string {
  const tools = sideTabs(pluginTabs, views).map(entry => {
    const id = domId(entry), page = "page" in entry.mount ? entry.mount.page : null;
    // A view with a chord says it where it is named: ⌘⇧I in the tip (rewritten to Ctrl+Shift+I off a Mac in the page), and the chord for a screen reader.
    const keys = entry.keys ? { title: `${entry.title} ${entry.keys.replace("Mod+", "⌘").replace("Shift+", "⇧").replace("Alt+", "⌥")}`,
      "aria-keyshortcuts": entry.keys.replace("Mod+", "Meta+"), "data-side-keys": entry.keys } : {};
    return { icon: entry.icon, label: entry.title, attrs: { "data-side-tool": id, ...keys, ...(page ? {} : { "data-side-plugin": entry.key }),
      ...(entry.follows ? { "data-side-context-owner": entry.follows, "data-side-context-surface": entry.follows } : {}),
      ...(entry.onRequest ? { "data-side-on-request": "" } : {}), ...(entry.onRequest || entry.follows ? { hidden: true } : {}) } };
  });
  const more = { icon: "more" as const, label: uiText.text("workbench.side-panel.more-tools"), attrs: { "data-side-more": "", "aria-haspopup": "menu", "aria-expanded": "false", hidden: true } };
  return renderBarTools({ label: uiText.text("workbench.side-panel.tools"), items: [...tools, more] }).replace("<div ", "<div data-side-tools ");
}

export function renderSidePanel(primitives: SidePanelPrimitives, pluginTabs: readonly SideTab[] = [], views: SideViews = {}): string {
  const pages: Record<SidePage, { body: () => string; attrs?: Record<string, string>; fill?: boolean; flush?: boolean }> = {
    "item-contents": { body: () => `<div class="side-item-contents" data-side-item-contents></div>` },
    conversation: { body: () => `<div class="side-parked" data-side-parked data-empty="true"><p class="side-parked-empty mw-empty">${uiText("workbench.work-line.nothing-parked")}</p></div>` },
    help: { body: () => renderSideHelp() },
    discussion: { body: () => renderDiscussionDockedPane(primitives.icon), fill: true, flush: true },
    browser: { body: () => renderSideBrowser(primitives), attrs: { "data-side-browser": "" }, fill: true, flush: true },
    computer: { body: () => renderSideComputer(primitives), attrs: { "data-side-computer": "" }, fill: true, flush: true },
    files: { body: () => renderSideFiles(primitives), attrs: { "data-side-files": "" }, fill: true, flush: true },
    tasks: { body: () => `<div class="side-tasks-list" data-background-tasks-list><p class="side-tasks-empty">${uiText("workbench.attention.loading-background-tasks")}</p></div>` },
  };
  const blocks = sideTabs(pluginTabs, views).map(entry => {
    const id = domId(entry), page = "page" in entry.mount ? pages[entry.mount.page] : null;
    const frame = "src" in entry.mount ? `<iframe title="${primitives.escapeHtml(entry.title)}" data-src="${primitives.escapeHtml(entry.mount.src)}" data-side-frame></iframe>` : "";
    return renderSideBlock({ id, title: entry.title, closeLabel: uiText.text("common.control.close"), fill: page ? page.fill === true : true, flush: page ? page.flush === true : true,
      body: page ? page.body() : frame, attrs: { hidden: true }, bodyAttrs: { "data-side-body": id, ...page?.attrs } });
  });
  return renderSideColumn({ label: uiText.text("workbench.side-panel.right"), blocks, attrs: { id: "side-panel", "data-side-panel": "", hidden: true } });
}

/* The column stands between the top strip and the bottom bar, the work gives way to it (styles/workbench-frame.ts owns the room),
 * and each block is a small sheet of its own. At 760 and under it lies beneath the work instead, one block at a time. */
export const SIDE_PANEL_STYLES = String.raw`
html body.immersive-workbench .mw-side-column{position:fixed;z-index:10;top:var(--side-top);right:var(--frame-gap);bottom:var(--side-bottom);width:var(--side-panel-width,320px)}
html body.immersive-workbench .mw-side-column[hidden]{display:none}
.mw-side-column .mw-side-block{min-height:230px}
.mw-side-column .mw-side-block[data-folded]{min-height:46px}
.mw-side-column .mw-side-block[hidden]{display:none}
.mw-side-block__body{position:relative;container:side-panel/inline-size}
[data-side-pane-tab]>[data-work-surface]{position:absolute;inset:0}
.mw-side-block__body>iframe{border:0;display:block;flex:1;width:100%;min-height:0}
.mw-bar-tool{position:relative}
.side-busy-mark{position:absolute;right:1px;top:1px;width:12px;height:12px}
[data-side-body=discussion]{min-height:0}
${DISCUSSION_UNIFIED_STYLES}
.side-tasks-list{display:flex;flex-direction:column;gap:4px;margin-inline:-10px}
.side-tasks-empty{margin:0;padding:8px 12px;color:var(--muted);font-size:13px}
${BACKGROUND_TASKS_STYLES}
.side-panel-divider{position:fixed;z-index:11;top:calc(var(--side-top) + 16px);bottom:calc(var(--side-bottom) + 16px);right:calc(var(--side-panel-width,320px) + var(--frame-gap) - 1px);width:12px;margin:0;padding:0;border:0;background:transparent;cursor:col-resize;touch-action:none}
.side-panel-divider::after{content:"";position:absolute;top:calc(50% - 14px);left:calc(50% - 1.5px);width:3px;height:28px;border-radius:4px;background:var(--line-strong,var(--line));opacity:0;transition:opacity var(--dur-hover) var(--ease-quint)}
.side-panel-divider:is(:hover,:focus-visible)::after,body.is-side-resizing .side-panel-divider::after{opacity:1}
.side-panel-divider:focus-visible{outline:none}
.side-panel-divider:focus-visible::after{background:var(--accent)}
body:not([data-side-open=true]) .side-panel-divider{display:none}
body.is-side-resizing :is(iframe,canvas){pointer-events:none!important}
body.is-side-resizing{cursor:col-resize;user-select:none}
@media(max-width:760px){
 html body.immersive-workbench .mw-side-column{top:auto;left:var(--frame-gap);width:auto;height:var(--side-sheet-h)}
 html body[data-side-lifted].immersive-workbench .mw-side-column{top:calc(var(--desktop-titlebar-height,48px) + 4px);bottom:var(--side-lift);height:auto}
 /* A citation opens in place of the conversation until the reader goes back. */
 html body[data-side-reading].immersive-workbench .assistant-panel{visibility:hidden}
 html body[data-side-reading][data-side-open=true].immersive-workbench .mw-side-column{top:var(--desktop-titlebar-height,48px);bottom:calc(var(--dock-h) + var(--frame-gap));height:auto}
 .mw-side-column .mw-side-block{flex:1 1 auto}
 .side-panel-divider{display:none}
}
@media(prefers-reduced-motion:reduce){.side-panel-divider::after{transition:none}}
`.replace(/\n\s*/g, "");

export const SIDE_PANEL_SCRIPT = readFileSync(new URL("./side-arrival.js", import.meta.url), "utf8").trim();

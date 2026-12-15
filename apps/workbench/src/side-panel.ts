import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderSideBrowser } from "./side-panel-browser.js";
import { renderSideComputer } from "./side-panel-computer.js";
import { renderSideFiles } from "./side-panel-files.js";
import { renderSideHelp } from "./side-panel-help.js";
import { BACKGROUND_TASKS_STYLES } from "./styles/background-tasks.js";
import { DISCUSSION_UNIFIED_STYLES, renderDiscussionDockedPane } from "./discussion-unified.js";

/**
 * The right side of the workbench (specs/archive/side-panel; specs/product-flow-governance §4.6.2 口径 1). Host layout only:
 * which view shows, how wide, open or collapsed — and those are kept in the tab workspace's state (`state.side`, the rules
 * in tab-workspace-ops.ts `withSidePane`), not here. What a view shows belongs to its owner — discussion to `discussion-unified.ts` and the
 * shared server, the browser to the local browser service, files to the plugins that declare file sources, the background
 * tasks to the plugins that report them, a plugin view to that plugin.
 *
 * Its tabs are glyphs at the right end of the title bar, where they stay when the side collapses; one view shows at a time.
 * Every view keeps its own document once opened (hidden, never torn down), so switching, collapsing and closing lose no
 * draft, page or reading position. Other surfaces open it with `molis:side-open`.
 */
export interface SidePanelPrimitives {
  readText(value: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
}

/** A page of the platform's own that the Host draws in the side. */
type SidePage = "item-contents" | "files" | "browser" | "computer" | "discussion" | "conversation" | "help" | "tasks";

/**
 * One view of the right side, the platform's or a plugin's (91B-0a): its tab, its place among the others and where its document
 * comes from. A plugin view is a declared `ui.views[slot="side"]` the Host serves in a frame, never positioned by the plugin; a
 * platform view is a page the Host draws here. Both open, order and close the same way.
 */
export interface SideTab {
  /** Its identity in `molis:side-open` and in the workspace's `state.side`: a platform page's name, or `<plugin_id>/<view_id>`. */
  readonly key: string;
  readonly title: string;
  readonly icon: PluginIconName;
  /** Its place among all the tabs (a plugin's Manifest `order`): no tab is first by being the Host's. */
  readonly order: number;
  /** A summon chord (`Mod+Shift+I`): opens and focuses the tab from anywhere; again closes it. */
  readonly keys?: string;
  /** Offered only once something asks for it: a parked card, help, the work item's contents. */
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
  { page: "files", icon: "file", order: 20 },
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

/** A tab's id in the page: a platform page by its name, a plugin view under `plugin:`, so neither can take the other's. */
const domId = (tab: SideTab) => "page" in tab.mount ? tab.key : `plugin:${tab.key}`;

/**
 * The side's tabs, for the right end of the title bar: one glyph each, its name written out beside it while it is rested on or
 * focused. The background tasks' glyph carries how many are not done.
 */
export function renderSideStrip(primitives: SidePanelPrimitives, pluginTabs: readonly SideTab[] = [], views: SideViews = {}, options: { menu?: boolean } = {}): string {
  const { icon, escapeHtml } = primitives;
  // A tab with a chord says it where it is named, as its titlebar button did before 07-1 S4b moved it here: ⌘⇧I in the
  // name a pointer rests on (rewritten to Ctrl+Shift+I off a Mac in the page), and the chord for a screen reader.
  const tab = (entry: SideTab) => {
    const id = domId(entry), page = "page" in entry.mount ? entry.mount.page : null;
    const title = entry.keys ? `${entry.title} ${entry.keys.replace("Mod+", "⌘").replace("Shift+", "⇧").replace("Alt+", "⌥")}` : entry.title;
    const attrs = (entry.keys ? ` aria-keyshortcuts="${escapeHtml(entry.keys.replace("Mod+", "Meta+"))}" data-side-keys="${escapeHtml(entry.keys)}"` : "")
      + (page ? "" : ` data-side-plugin="${escapeHtml(entry.key)}"`)
      + (entry.follows ? ` data-side-context-owner="${escapeHtml(entry.follows)}" data-side-context-surface="${escapeHtml(entry.follows)}"` : "")
      + (page === "tasks" ? " data-side-tasks" : "") + (entry.onRequest || entry.follows ? " hidden" : "");
    return `<div class="tab-item" data-glyph-only title="${escapeHtml(title)}"><button class="tab-item-trigger" type="button" role="tab" id="side-tab-${escapeHtml(id)}" aria-controls="side-body-${escapeHtml(id)}" aria-selected="false" tabindex="-1" data-side-tab="${escapeHtml(id)}" aria-label="${escapeHtml(entry.title)}"${attrs}>${icon(entry.icon).replace("<svg", '<svg class="tab-item-icon"')}<span class="tab-item-name" aria-hidden="true">${escapeHtml(entry.title)}</span></button>${page === "tasks" ? `<span class="tab-count-badge" data-background-tasks-count aria-hidden="true" hidden>0</span>` : ""}</div>`;
  };
  const tabs = sideTabs(pluginTabs, views).map(tab).join("");
  // The workbench's strip (specs/screen-polish §3 方案 C): the views are a list that opens from the name on the side sheet, every one with its name.
  if (options.menu) return `<div class="side-strip side-views" id="side-views" role="tablist" aria-orientation="vertical" aria-label="${uiText("workbench.side-panel.right")}" data-side-tabs data-side-menu hidden>${tabs}</div>`;
  return `<div class="side-strip tab-glyph-row" role="tablist" aria-label="${uiText("workbench.side-panel.right")}" data-side-tabs data-overflow-fade>${tabs}</div>`;
}

export function renderSidePanel(primitives: SidePanelPrimitives, pluginTabs: readonly SideTab[] = [], views: SideViews = {}): string {
  const { escapeHtml } = primitives;
  const body = (id: string, label: string, inner: string, extra = "") =>
    `<div class="side-panel-body" id="side-body-${escapeHtml(id)}" role="tabpanel" aria-labelledby="side-tab-${escapeHtml(id)}" aria-label="${escapeHtml(label)}" data-side-body="${escapeHtml(id)}"${extra} hidden>${inner}</div>`;
  const pages: Record<SidePage, () => string> = {
    "item-contents": () => body("item-contents", uiText.text("workbench.side-panel-tab.item-contents"), `<div class="side-item-contents" data-side-item-contents></div>`),
    conversation: () => body("conversation", uiText.text("workbench.side-panel-tab.conversation"), `<div class="side-parked" data-side-parked data-empty="true"><p class="side-parked-empty mw-empty">${uiText("workbench.work-line.nothing-parked")}</p></div>`),
    help: () => body("help", uiText.text("workbench.side-panel-tab.help"), renderSideHelp(primitives)),
    discussion: () => body("discussion", uiText.text("workbench.side-panel.project-discussion"), renderDiscussionDockedPane(primitives.icon)),
    browser: () => body("browser", uiText.text("workbench.side-panel.browser"), renderSideBrowser(primitives), " data-side-browser"),
    computer: () => body("computer", uiText.text("workbench.side-panel.computer"), renderSideComputer(primitives), " data-side-computer"),
    files: () => body("files", uiText.text("workbench.side-panel.project-knowledge"), renderSideFiles(primitives), " data-side-files"),
    tasks: () => body("tasks", uiText.text("workbench.side-panel.background-job"), `<div class="side-tasks"><strong class="side-tasks-title">${uiText("workbench.side-panel.background-job")}</strong><div class="side-tasks-list" data-background-tasks-list><p class="side-tasks-empty">${uiText("workbench.attention.loading-background-tasks")}</p></div></div>`),
  };
  return `<section class="side-panel" id="side-panel" role="region" aria-label="${uiText("workbench.side-panel.right")}" data-side-panel hidden>
        ${sideTabs(pluginTabs, views).map(entry => "page" in entry.mount
          ? pages[entry.mount.page]()
          : body(domId(entry), entry.title, `<iframe title="${escapeHtml(entry.title)}" data-side-frame></iframe>`, ` data-side-src="${escapeHtml(entry.mount.src)}"`)).join("")}
      </section>`;
}

// Both surfaces are already mounted. The current browser and a drawn, floating Assistant share the available width: the Assistant's
// layout script marks it on the root (data-side-shared, assistant-layout.ts), so no rule here re-checks the whole page (VUX-36).
const SHARED_BROWSER = "html body.immersive-workbench[data-side-shared]";

/* 760 and under (--side-sheet-h below) the sheet stands over the lower half of the work. In a short window, with the title bar
 * above and the line below, half the window would leave the work no height at all (700×420), so the sheet takes the
 * smaller of 52dvh and what is left over 160px for the work, but never less than half of the room between the title bar and the line. */
export const SIDE_PANEL_STYLES = String.raw`
html body.immersive-workbench{--side-gap:8px}
html body.immersive-workbench[data-side-open=true] [data-plugin-stage]{margin-right:calc(var(--side-panel-width,35vw) + var(--side-gap) + var(--sheet-inset,14px))}
html body.immersive-workbench .side-panel{position:fixed;display:flex;flex-direction:column;inset:var(--desktop-titlebar-height,32px) var(--sheet-inset,14px) var(--dock-h,48px) auto;width:var(--side-panel-width,35vw);z-index:10;overflow:hidden;border:0;border-radius:var(--r-sheet,14px);background:var(--paper);box-shadow:var(--sheet-shadow);animation:none;opacity:0;transform:translateX(24px);transition:opacity var(--dur-move) var(--ease-quint),transform var(--dur-arrive) var(--ease-quint);pointer-events:none;container:side-panel/inline-size}
html body.immersive-workbench .side-panel[hidden]{display:none}
html body.immersive-workbench[data-side-open=true] .side-panel{opacity:1;transform:none;pointer-events:auto}
.side-strip{order:6;display:flex;align-items:center;justify-content:flex-end;gap:2px;flex:none;min-width:0;padding-right:calc(var(--sheet-inset,14px) - 8px)}
body[data-side-open=true] .side-strip{min-width:calc(var(--side-panel-width,35vw) + var(--sheet-inset,14px) - 8px)}
.side-strip>.tab-item:has(>[role=tab]:is([hidden],[data-side-closed])){display:none}
.side-strip .tab-item[data-tab-state="gone"] .tab-item-name{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--ink-soft)}
.side-strip .tab-item[data-tab-state="gone"] .tab-item-icon{color:var(--muted)}
.immersive-titlebar>.titlebar-layout{order:7;padding-right:calc(var(--sheet-inset,14px) - 8px)}
.immersive-titlebar:has(>.titlebar-layout)>.side-strip{padding-right:0}
@media(max-width:760px),(pointer:coarse){.immersive-titlebar>.titlebar-layout>.mw-btn{width:44px;min-width:44px;height:44px;min-height:44px}}
.side-undo-chip{order:5;flex:none;max-width:220px}
.side-undo-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-busy-mark{display:inline-flex;flex:none;width:16px;height:16px}
.side-panel-body{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;animation:craft-fade-in var(--dur-move) var(--ease-quint)}
.side-panel-body[hidden]{display:none}
.side-panel-body>iframe{border:0;display:block;flex:1;width:100%;min-height:0}
[data-side-body=discussion]{display:flex;flex-direction:column;height:100%;min-height:0}
${DISCUSSION_UNIFIED_STYLES}
.side-tasks{display:flex;flex-direction:column;gap:4px;flex:1;min-height:0;overflow:auto;padding:12px 8px}
.side-tasks-title{padding:4px 12px 8px;font-size:12px;font-weight:var(--weight-control,500);color:var(--muted)}
.side-tasks-empty{margin:0;padding:8px 12px;color:var(--muted);font-size:13px}
${BACKGROUND_TASKS_STYLES}
.side-panel-divider{position:fixed;right:calc(var(--side-panel-width,35vw) + var(--sheet-inset,14px) + var(--side-gap)/2 - 6px);top:var(--desktop-titlebar-height,32px);bottom:var(--dock-h,48px);width:12px;z-index:11;cursor:col-resize;touch-action:none;border:0;padding:0;background:transparent}
.side-panel-divider:after{content:"";position:absolute;top:calc(50% - 14px);left:calc(50% - 1.5px);width:3px;height:28px;border-radius:4px;background:var(--line-strong,var(--line));opacity:0;transition:opacity var(--dur-hover) var(--ease-quint),background-color var(--dur-hover) var(--ease-quint)}
.side-panel-divider:hover:after,.side-panel-divider:focus-visible:after,body.is-side-resizing .side-panel-divider:after{opacity:1}
.side-panel-divider:hover:after,.side-panel-divider:focus-visible:after{background:var(--ink)}
.side-panel-divider:focus-visible{outline:1px solid var(--ink);outline-offset:-2px}
body:not([data-side-open=true]) .side-panel-divider{display:none}
html body.is-side-resizing :is([data-plugin-stage],.side-panel){transition:none!important}
body.is-side-resizing iframe,body.is-side-resizing [data-side-browser] canvas{pointer-events:none!important}
body.is-side-resizing{cursor:col-resize;user-select:none}
@media(max-width:760px){
 html body.immersive-workbench{--side-room:calc(100dvh - var(--workbench-titlebar-bottom,var(--desktop-titlebar-height,48px)) - var(--dock-h,48px) - 24px);--side-sheet-h:min(52dvh,max(calc(var(--side-room)*.5),calc(var(--side-room) - 160px)))}
 html body.immersive-workbench[data-side-open=true] [data-plugin-stage]{margin-right:8px;margin-bottom:calc(var(--side-sheet-h) + var(--side-gap) + var(--sheet-inset,14px))}
 html body.immersive-workbench .side-panel{inset:auto 8px calc(var(--dock-h,48px) + 8px) 8px;width:auto;height:var(--side-sheet-h);transform:translateY(12px)}
 body[data-side-open=true] .side-strip{min-width:0}
 .side-strip{max-width:100%;padding-block:2px;overflow-x:auto;justify-content:safe flex-end}
 .arrival-page .side-strip{flex:0 1 auto}
 .side-panel-divider{display:none!important}
}
/* On a phone the way in draws its row of glyphs with a Home tool with a chord (Issue) leading it: the always-there entry the
   person keeps at the top right (ISSUE-30, decided 10-12); the arrow keys walk the glyphs in the order they are drawn. The
   workbench's strip has no such row: its views are the list that opens from the side's name (styles/top-strip.ts). */
@media(max-width:600px){
 .side-strip.tab-glyph-row>.tab-item:has(>[data-side-keys]){order:-1}
}
/* Between 601 and 760 the title bar's row takes the height of its one 44px row (over craft-finish's fixed titlebar row, which
   names the directory states), and the work and the side sheet start below it. The sheet keeps 28px clear: 8px over the foot,
   and the rest as air under the title bar. */
@media(min-width:601px) and (max-width:760px){
 html body.immersive-workbench .immersive-workspace:is(*,.is-plugin-directory-empty){grid-template-rows:auto minmax(0,1fr) minmax(var(--dock-min),auto)}
 html body.immersive-workbench .immersive-titlebar{height:auto}
 html body.immersive-workbench .side-panel{max-height:calc(100dvh - var(--desktop-titlebar-height) - var(--tab-strip-h) - var(--dock-h,48px) - 28px)}
 ${SHARED_BROWSER}{
   --assistant-float-width:calc((100% - 24px)*.44);
   --float-top:var(--workbench-titlebar-bottom,var(--desktop-titlebar-height,0px))
 }
 ${SHARED_BROWSER} .side-panel{
   left:calc(var(--assistant-float-width) + 16px);
   height:max(52dvh,350px);
   max-height:calc(100dvh - var(--float-top) - var(--dock-h,48px) - 16px)
 }
 ${SHARED_BROWSER} .workbench-bar .assistant-panel{
   --float-bottom:calc(var(--dock-h,76px) + 8px + var(--next-row,0px) + var(--context-row,0px));
   position:fixed;left:8px;right:auto;width:var(--assistant-float-width);bottom:var(--float-bottom);
   height:min(620px,calc(100dvh - max(var(--float-top),var(--return-bar-bottom,0px)) - var(--float-bottom) - 8px))
 }
}
@media(prefers-reduced-motion:reduce){html body.immersive-workbench :is([data-plugin-stage],.side-panel,.side-panel-body){transition:none!important;animation:none!important}.side-panel-divider:after{transition:none!important}}
`.replace(/\n\s*/g, "");


export const SIDE_PANEL_SCRIPT = readFileSync(new URL("./side-arrival.js", import.meta.url), "utf8").trim();

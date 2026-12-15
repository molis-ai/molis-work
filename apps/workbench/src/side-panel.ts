import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SIDE_CONTEXT_FACTORY } from "./side-panel-context.js";
import { SIDE_FORWARD_SCRIPT } from "./scripts/client/pane-messages.js";
import { renderSideBrowser } from "./side-panel-browser.js";
import { renderSideComputer } from "./side-panel-computer.js";
import { renderSideFiles } from "./side-panel-files.js";
import { renderSideHelp } from "./side-panel-help.js";
import { withSidePane } from "./tab-workspace-ops.js";
import { BACKGROUND_TASKS_STYLES } from "./styles/background-tasks.js";
import { DISCUSSION_UNIFIED_CLIENT_SCRIPT, DISCUSSION_UNIFIED_STYLES, renderDiscussionDockedPane } from "./discussion-unified.js";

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
 html body.immersive-workbench:not([data-pane-embedded]) .immersive-workspace:is(*,.is-plugin-directory-empty){grid-template-rows:auto minmax(0,1fr) minmax(var(--dock-min),auto)}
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

/**
 * (Shipped without its full-line comments; they stay here in the source.)
 * Opens, sizes and switches the right side; `ops` are the side's rules (`withSidePane`) and `getState()` the state that holds
 * `side` — the tab workspace's own on a project page, so `save` is its persist, and the page's alone where there is no tab
 * workspace (the way in). `remember(record, reopen)` hands a closed tab's way back to the workspace's list of closed things
 * (⌘⇧T / Ctrl+Shift+T reopens whichever closed last), `undoChip("side")` draws that way back while the last thing closed is
 * the side's, and `menu(tab, entries)` opens a tab's menu ({ key, icon, label, run } rows): the workspace's own, one for both
 * columns (07-S2). The way in, with no workspace, lends the side small ones of its own (SIDE_PANEL_SCRIPT).
 * Public, same-document interface (spec 3.1), as before the side joined the workspace:
 * A Home tool (a tab with `data-side-keys`) is a switch: its chord, here or handed up
 * by a frame as `{ type: "molis:side-key", keys }`, opens it with the keyboard inside its document; pressed again from
 * inside, it closes. ⌘\ / Ctrl+\ (also handed up as `Mod+Backslash`) collapses or opens the side. All view documents load when first shown. A tab's own document may report
 * `{ type: "molis:side-status", status: "busy" | "attention" | "" }`: its tab carries a shared state ring.
 * `molis:side-open` { tab, view?, target?, focus? }. Same-origin frames post the same
 * `{ type: "molis:side-open", ... }`, and `{ type: "molis:side-close" }` to collapse it (the page collapses it from the layout menu). Tab owners hear `molis:side-shown` { tab, target } when their tab shows; a plugin tab's
 * document gets the target as it is (`{ type: "molis:side-target", target }`, to that frame and this origin only), and its
 * page events in `SIDE_FORWARD_SCRIPT` reach this page (`molis:side-forward`), both through the S-30 checks.
 * Answers `{ open(key, target), restore(), toggle(), isOpen() }`: open (or recall) a view, draw the side again from a state the
 * workspace replaced, and collapse or open it as ⌘\ does. On a project page the workspace also hands in `paneSrc(tab)`, the
 * address of the pane page that shows a main tab moved here, `glyph(plugin)`, its tab's glyph, and `toMain(tabId)`, which
 * moves such a tab back (the menu of its tab offers it).
 * A reopened tab takes the focus when the strip had it, so Delete and ⌘⇧T go back and forth on one tab.
 * A tab widens after a rest or on keyboard focus; a press never moves the tabs under the pointer (it cancels a pending widening,
 * and focus from a click leaves the widths as they are).
 */
export const SIDE_PANE_FACTORY = String.raw`({ops,getState,save=()=>{},remember=null,undoChip=()=>null,menu=null,removed=()=>false,gone=()=>false,readText=globalThis.t.text,paneSrc=null,glyph=()=>'',toMain=null,discussionObjects=null})=>{
  const panel=document.querySelector('[data-side-panel]'),strip=document.querySelector('[data-side-tabs]'),stage=document.querySelector('[data-plugin-stage],.arrival-stage');
  if(!panel||!strip||!stage)return null;
  stage.setAttribute('data-plugin-stage','');
  document.querySelector('[data-workspace]').append(panel);
  ${DISCUSSION_UNIFIED_CLIENT_SCRIPT}
  const projectId=document.body.dataset.projectId;
  const forwarded=${SIDE_FORWARD_SCRIPT};
  const MAC=/Mac|iP/.test(navigator.platform);
  const side=()=>getState().side;
  const buttons=()=>[...strip.querySelectorAll('[data-side-tab]')];
  const views=()=>buttons().filter(button=>!button.hasAttribute('data-side-pane')&&!button.hasAttribute('data-side-removed')&&!(button.dataset.sideTab==='help'&&button.hidden)).map(button=>({key:button.dataset.sideTab,plugin:(button.dataset.sidePlugin||'').split('/')[0],title:button.querySelector('.tab-item-name')?.textContent||button.dataset.sideTab}));
  const tabOf=key=>side().tabs.find(tab=>tab.itemId===key);
  const offered=id=>!!id&&buttons().some(button=>button.dataset.sideTab===id&&!button.hidden);
  const tabs=()=>buttons().filter(button=>!button.hidden&&tabOf(button.dataset.sideTab));
  const current=()=>{const key=ops.sideActive(getState())?.itemId;const shown=tabs();return shown.some(button=>button.dataset.sideTab===key)?key:shown[0]?.dataset.sideTab||null;};
  const divider=document.createElement('div');divider.className='side-panel-divider';divider.tabIndex=0;
  divider.setAttribute('role','separator');divider.setAttribute('aria-orientation','vertical');divider.setAttribute('aria-label',globalThis.t.text("workbench.side-panel.resize-side-panel"));divider.setAttribute('aria-controls',panel.id);
  panel.after(divider);
  let open=false,closing=null,trigger=null;
  // The workbench's top strip (specs/screen-polish §3 方案 C): the side's switch at the right end, and over the side sheet the name
  // of the view it shows, which opens the list of views (the strip itself, drawn as a list). The way in has neither and keeps its row of glyphs.
  const ear=strip.hasAttribute('data-side-menu')?document.querySelector('[data-side-ear]'):null,switchButton=document.querySelector('[data-side-toggle]');
  const setMenu=(next,focus)=>{
    if(!ear)return;const on=Boolean(next)&&open;strip.hidden=!on;ear.setAttribute('aria-expanded',on);
    if(on){strip.style.left=Math.max(8,Math.min(ear.getBoundingClientRect().left-ear.parentElement.getBoundingClientRect().left,innerWidth-strip.offsetWidth-8))+'px';if(focus!==false)(strip.querySelector('[data-side-tab][aria-selected="true"]')??strip.querySelector('[data-side-tab]'))?.focus({preventScroll:true});}
    else if(focus===true)ear.focus({preventScroll:true});
  };
  // Where the focus goes when the side is named: the name on its sheet, or (the way in) the current glyph.
  const focusTab=()=>(ear&&strip.hidden?ear:strip.querySelector('[data-side-tab][aria-selected="true"]:not([data-side-closed])'))?.focus({preventScroll:true});
  const drawEar=()=>{
    switchButton?.setAttribute('aria-pressed',open);
    if(!ear)return;const button=buttons().find(node=>node.getAttribute('aria-selected')==='true');
    ear.hidden=!open||!button;if(ear.hidden){if(!strip.hidden)setMenu(false);return;}
    const name=button.querySelector('.tab-item-name')?.textContent||'',id=button.dataset.sideTab,icon=button.querySelector('svg');
    if(ear.dataset.sideEar!==id){ear.dataset.sideEar=id;ear.querySelector('[data-side-ear-glyph]').replaceChildren(...(icon?[icon.cloneNode(true)]:[]));}
    const words=ear.querySelector('[data-side-ear-name]');if(words.textContent!==name)words.textContent=name;
    const label=globalThis.t.text("workbench.side-panel.side-view-name",{name});if(ear.title!==label){ear.title=label;ear.setAttribute('aria-label',label);}
  };
  const size=()=>Math.min(Math.max(innerWidth*side().ratio,360),innerWidth*.55);
  const paint=()=>{const width=Math.round(size());document.body.style.setProperty('--side-panel-width',width+'px');divider.setAttribute('aria-valuenow',String(width));divider.setAttribute('aria-valuemin','360');divider.setAttribute('aria-valuemax',String(Math.floor(innerWidth*.55)));};
  const imVisible=()=>{if(open&&current()==='discussion'){void globalThis.molisWorkDiscussion?.openInSide?.();}};
  const load=(body)=>{
    if(body.dataset.sideBody==='discussion'&&projectId){void globalThis.molisWorkDiscussion?.openInSide?.();}
    const src=body.dataset.sideSrc,inner=body.querySelector('[data-side-frame]');
    if(src&&inner&&!inner.getAttribute('src')){inner.onload=()=>{inner.dataset.loaded='';};inner.onerror=()=>{inner.removeAttribute('src');delete inner.dataset.loaded;};inner.src=src;}
    const pane=body.querySelector('iframe[data-side-pane-src]');if(pane&&!pane.getAttribute('src'))pane.src=pane.dataset.sidePaneSrc;
  };
  // A main tab moved here (kind "pane", 07-S2) has no tab the server drew: its glyph tab leads the strip and its body holds the
  // workbench's own pane page (paneSrc), loaded the first time it shows; moved back or closed, both go.
  const drawPanes=()=>{
    const moved=side().tabs.filter(tab=>tab.kind==='pane'),keys=new Set(moved.map(tab=>tab.itemId));
    strip.querySelectorAll('[data-side-pane]').forEach(button=>{if(keys.has(button.dataset.sideTab))return;button.parentElement.remove();panel.querySelector('[data-side-body="'+CSS.escape(button.dataset.sideTab)+'"]')?.remove();});
    // A record the pane page reported gone (07-AUDIT) is struck through and says so where its tab is drawn; the pane page
    // itself shows the reason. The report crosses documents as a pane message (S-30); the page checks it before marking.
    const markGone=(item,tab)=>{const isGone=gone(tab);if(isGone){item.dataset.tabState='gone';item.title=tab.title+' · '+readText("workbench.side-panel.record-gone");}else{item.removeAttribute('data-tab-state');item.title=tab.title;}item.querySelector('[role=tab]')?.setAttribute('aria-label',item.title);};
    for(const tab of moved.slice().reverse()){
      const existing=strip.querySelector('[data-side-tab="'+CSS.escape(tab.itemId)+'"]');
      if(!paneSrc)continue;
      if(existing){markGone(existing.parentElement,tab);continue;}
      const item=document.createElement('div'),button=document.createElement('button'),name=document.createElement('span'),body=document.createElement('div'),inner=document.createElement('iframe');
      item.className='tab-item';item.dataset.glyphOnly='';item.title=tab.title;
      button.type='button';button.className='tab-item-trigger';button.role='tab';button.tabIndex=-1;button.dataset.sideTab=tab.itemId;button.dataset.sidePane='';button.dataset.sidePlugin=tab.plugin;button.ariaLabel=tab.title;
      button.innerHTML=glyph(tab.plugin);name.className='tab-item-name';name.ariaHidden='true';name.textContent=tab.title;button.append(name);item.append(button);strip.prepend(item);
      markGone(item,tab);
      body.className='side-panel-body';body.role='tabpanel';body.ariaLabel=tab.title;body.dataset.sideBody=tab.itemId;body.hidden=true;
      inner.className='side-pane-frame';inner.title=tab.title;inner.dataset.paneOwner='side';inner.dataset.sidePaneSrc=paneSrc(tab);body.append(inner);
      (panel.querySelector('[data-side-body]')?.parentElement||panel).append(body);
    }
  };
  const expanded=()=>{
    for(const button of buttons()){const item=button.parentElement;if(open&&button.getAttribute('aria-selected')==='true')item.setAttribute('aria-current','page');else item.removeAttribute('aria-current');}
    drawEar();
  };
  // A strip narrower than its tabs (a phone) scrolls by itself; the current tab is kept in view.
  const reveal=()=>{const item=strip.querySelector('[data-side-tab][aria-selected="true"]')?.parentElement;if(!item||strip.scrollWidth<=strip.clientWidth)return;
    const box=strip.getBoundingClientRect(),at=item.getBoundingClientRect();if(at.left<box.left)strip.scrollLeft-=box.left-at.left;else if(at.right>box.right)strip.scrollLeft+=at.right-box.right;};
  let selectionRevision=0;
  const ready=(inner,run)=>'loaded' in inner.dataset?run():inner.addEventListener('load',run,{once:true});
  let undoTimer=0;
  const undoLabel=record=>globalThis.t.text("workbench.side-panel.reopen-plugin",{plugin:record.title});
  const drawUndo=()=>{
    document.querySelector('[data-side-undo]')?.remove();
    const chip=undoChip('side');if(!chip)return;
    chip.dataset.sideUndo='';chip.classList.add('side-undo-chip');strip.before(chip);
  };
  // A tab of a plugin taken out of the project stays where it was, marked removed; its view says how to bring the plugin back.
  let removedIds=0;
  const marks=()=>{
    const live=new Set(views().map(view=>view.key));
    for(const button of strip.querySelectorAll('[data-side-removed]'))if(live.has(button.dataset.sideTab)||!tabOf(button.dataset.sideTab)){button.parentElement.remove();document.getElementById(button.getAttribute('aria-controls'))?.remove();}
    side().tabs.forEach((tab,index)=>{
      if(buttons().some(button=>button.dataset.sideTab===tab.itemId))return;
      const item=document.createElement('div'),body=document.createElement('div'),id='removed-'+ ++removedIds;
      item.className='tab-item';item.dataset.glyphOnly='';item.title=tab.title+' · '+globalThis.t.text("workbench.side-panel.removed");
      item.innerHTML='<button type="button" class="tab-item-trigger" role="tab" aria-selected="false" tabindex="-1" data-side-removed><svg class="tab-item-icon" aria-hidden="true"><use href="#icon-package"></use></svg><span class="tab-item-name" aria-hidden="true"></span></button>';
      const button=item.firstChild;button.id='side-tab-'+id;button.setAttribute('aria-controls','side-body-'+id);button.setAttribute('aria-label',item.title);
      Object.assign(button.dataset,{sideTab:tab.itemId,sidePlugin:tab.plugin+'/'});button.lastChild.textContent=tab.title;
      body.className='side-panel-body';body.id='side-body-'+id;body.hidden=true;body.setAttribute('role','tabpanel');Object.assign(body.dataset,{sideBody:tab.itemId,sideRemovedBody:''});
      body.innerHTML='<div class="mw-empty tab-removed-stage" role="status"><h2></h2><p></p></div>';
      body.querySelector('h2').textContent=globalThis.t.text("workbench.side-panel.plugin-was-removed-project",{plugin:tab.title});body.querySelector('p').textContent=globalThis.t.text("workbench.side-panel.its-tabs-content-still-here-add-back-project");
      const next=side().tabs.slice(index+1).map(other=>buttons().find(node=>node.dataset.sideTab===other.itemId)).find(Boolean);
      strip.insertBefore(item,next?next.parentElement:null);panel.append(body);
    });
  };
  const draw=(target)=>{
    drawPanes();marks();
    const id=current();
    for(const button of buttons()){const on=button.dataset.sideTab===id;button.toggleAttribute('data-side-closed',!tabOf(button.dataset.sideTab));button.setAttribute('aria-selected',String(on));button.tabIndex=on?0:-1;}
    for(const body of panel.querySelectorAll('[data-side-body]')){
      body.hidden=body.dataset.sideBody!==id;
      if(body.hidden||!open)continue;
      load(body);
      const inner=target&&body.querySelector('[data-side-frame]'),revision=selectionRevision;
      if(inner)ready(inner,()=>{
        if(open&&current()===id&&selectionRevision===revision&&inner.isConnected)inner.contentWindow?.postMessage({type:'molis:side-target',target},location.origin);
      });
    }
    expanded();imVisible();drawUndo();reveal();
  };
  const dropHelpTab=()=>{const helpBtn=buttons().find(button=>button.dataset.sideTab==='help');if(helpBtn)helpBtn.hidden=true;const helpRec=tabOf('help');if(helpRec)ops.closeSideTab(getState(),helpRec.id);};
  const choose=id=>{if(!offered(id))return;const state=getState();if(tabOf(id))ops.selectSide(state,id);else{ops.openSide(state,id,views());ops.setSideOpen(state,open);}};
  const select=(id,target,restore=false)=>{
    if(!restore){selectionRevision++;choose(id);}
    if(id&&id!=='help')dropHelpTab();draw(target);
    document.dispatchEvent(new CustomEvent('molis:side-shown',{detail:{tab:current(),target:target??null,open}}));
  };
  const setOpen=(next,options={})=>{
    clearTimeout(closing);
    const was=open;open=Boolean(next)&&(tabs().length>0||offered(options.tab));
    ops.setSideOpen(getState(),open);
    if(open){
      if(!was)trigger=document.activeElement;
      panel.hidden=false;panel.inert=false;paint();void panel.offsetWidth;document.body.dataset.sideOpen='true';
      select(options.tab??current(),options.target,options.restore);
      if(options.focus===true)focusTab();
      const inner=options.focus==='content'&&panel.querySelector('[data-side-body="'+current()+'"] iframe');
      if(inner)ready(inner,()=>{if(open&&!inner.closest('[hidden],[inert]')){inner.focus();inner.contentWindow?.focus();}});
    }else if(was){
      selectionRevision++;
      document.body.dataset.sideOpen='false';panel.inert=true;
      dropHelpTab();
      closing=setTimeout(()=>{if(!open)panel.hidden=true;},matchMedia('(prefers-reduced-motion:reduce)').matches?0:420);
      if(panel.contains(document.activeElement)){const back=trigger?.isConnected&&trigger.getClientRects().length?trigger:switchButton??strip.querySelector('[data-side-tab][aria-selected="true"]');back?.focus({preventScroll:true});if(panel.contains(document.activeElement))document.activeElement.blur();}
      // The side's name and its list go with it: a focus there goes to the switch that opens it again.
      else if(ear&&[ear,strip].some(node=>node.contains(document.activeElement)))switchButton?.focus({preventScroll:true});
      imVisible();document.dispatchEvent(new CustomEvent('molis:side-shown',{detail:{tab:current(),target:null,open:false}}));
    }
    expanded();
  };
  const request=(detail={})=>{
    const tab=detail.tab==='plugin'&&detail.view?'plugin:'+detail.view:detail.tab;
    if(tab==='help'){
      const helpBtn=buttons().find(button=>button.dataset.sideTab==='help');
      if(detail.close===true){dropHelpTab();setOpen(false);save();return true;}
      if(helpBtn)helpBtn.hidden=false;
    }
    if(tab!==undefined&&!offered(tab))return false;
    setOpen(true,{tab,target:detail.target,focus:detail.focus===true});save();
    return true;
  };
  const toggle=()=>{setOpen(!open,{focus:true});save();};
  const reopen=record=>{
    const before=side().open;
    if(!ops.reopenSideTab(getState(),record))return false;
    if(side().open&&!before&&!open)setOpen(true,{tab:record.tab.itemId});else if(record.active&&open)select(record.tab.itemId);else draw();
    if(strip.contains(document.activeElement))buttons().find(button=>button.dataset.sideTab===record.tab.itemId)?.focus({preventScroll:true});
    save();return true;
  };
  const close=button=>{
    const tab=tabOf(button?.dataset.sideTab);if(!tab)return;
    const record=ops.closeSideTab(getState(),tab.id);if(!record)return;
    clearTimeout(undoTimer);undoTimer=setTimeout(drawUndo,6020);
    window.molisAnnounce?.(globalThis.t.text("workbench.side-panel.closed-plugin",{plugin:record.title})+' · '+undoLabel(record));
    remember?.(record,()=>reopen(record));
    if(open&&!side().open)setOpen(false);else if(record.active&&open)select(current());else draw();
    save();
    focusTab();
  };
  const summon=(id,toggle)=>offered(id)&&(open&&current()===id&&toggle?setOpen(false):setOpen(true,{tab:id,focus:'content'}),save(),1);
  const keyed=keys=>{const matches=[...strip.querySelectorAll('[data-side-keys]')].filter(button=>button.dataset.sideKeys===keys&&offered(button.dataset.sideTab));const tab=matches.length===1&&matches[0];return tab&&summon(tab.dataset.sideTab,panel.contains(document.activeElement));};
  // ⌘\ / Ctrl+\ by the character typed (on a German or JIS layout that key types something else), heard last: a key an editor
  // took (Pages clears formatting with it) is the editor's, and a terminal keeps Ctrl+\ for itself.
  addEventListener('keydown',e=>{
    if(e.repeat||e.isComposing||e.defaultPrevented||e.key!=='\\'||!(MAC?e.metaKey:e.ctrlKey)||e.shiftKey||e.altKey)return;
    if(e.target?.closest?.('.xterm'))return;
    e.preventDefault();toggle();
  });
  addEventListener('keydown',e=>{
    if(e.repeat||e.isComposing)return;
    if(keyed((e.metaKey||e.ctrlKey?'Mod+':'')+(e.shiftKey?'Shift+':'')+(e.altKey?'Alt+':'')+String(e.code).replace(/^Key/,'')))e.preventDefault();
  },true);
  if(!MAC)strip.querySelectorAll('[data-side-keys]').forEach(tab=>{const item=tab.parentElement;item.title=item.title.replace('⌘⇧','Ctrl+Shift+');});
  document.addEventListener('molis:side-open',event=>{if(request(event.detail||{}))event.preventDefault();});
  strip.addEventListener('click',event=>{
    const button=event.target?.nodeType===1?event.target.closest('[data-side-tab]'):null;if(!button)return;
    // A Home tool's glyph, pressed, opens it ready to use, as its titlebar button did before 07-1 S4b moved it here; arrow keys
    // and Enter on the strip keep the focus where it is.
    if(button.hasAttribute('data-side-keys')&&event.detail>0)setOpen(true,{tab:button.dataset.sideTab,focus:'content'});
    else if(open)select(button.dataset.sideTab);else setOpen(true,{tab:button.dataset.sideTab});
    // Chosen from the list, a view closes it; the name on the sheet says which one shows.
    if(ear&&!strip.hidden)setMenu(false,!(button.hasAttribute('data-side-keys')&&event.detail>0));
    save();
  });
  ear?.addEventListener('click',()=>setMenu(strip.hidden));
  ear?.addEventListener('keydown',event=>{if(event.key==='ArrowDown'&&strip.hidden){event.preventDefault();setMenu(true);}});
  switchButton?.addEventListener('click',()=>toggle());
  if(ear){
    addEventListener('pointerdown',event=>{if(!strip.hidden&&!strip.contains(event.target)&&!ear.contains(event.target))setMenu(false,false);},true);
    addEventListener('blur',()=>setMenu(false,false));
  }
  strip.addEventListener('keydown',event=>{
    // In the order the glyphs are drawn: a phone draws a Home tool with a chord first (the styles above). That is their flex order,
    // then the document's: on a phone the Home tool sticks to the row's start while the rest scroll under it, so where they stand
    // on screen is not their order.
    const list=tabs().sort((a,b)=>(+getComputedStyle(a.parentElement).order)-(+getComputedStyle(b.parentElement).order)||(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1)),at=list.findIndex(button=>button===document.activeElement);if(at<0)return;
    if(ear&&event.key==='Escape'){event.preventDefault();event.stopPropagation();setMenu(false,true);return;}
    if(ear&&event.key==='Tab'){setMenu(false,false);return;}
    if(event.key==='Delete'){event.preventDefault();close(list[at]);return;}
    if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){event.preventDefault();menuFor(list[at]);return;}
    const next=event.key==='ArrowRight'||ear&&event.key==='ArrowDown'?list[(at+1)%list.length]:event.key==='ArrowLeft'||ear&&event.key==='ArrowUp'?list[(at-1+list.length)%list.length]:event.key==='Home'?list[0]:event.key==='End'?list.at(-1):null;
    // In the list the keys only move the focus; Enter, Space or a click chooses (a view that loads a page is not opened on the way past).
    if(!next)return;event.preventDefault();next.focus();if(open&&!ear){select(next.dataset.sideTab);save();}
  });
  let growTimer=0;
  // A tab widens in place (VUX-07): where the strip runs short, by as little as a fraction of a pixel (which already turns its
  // safe end alignment to the start), it scrolls by what the glyph moved, so the glyph stays put, and
  // keeps it there while the strip is resized around it (the tabs before it share their widths again on the next frame).
  const grown=button=>button.parentElement.classList.contains('is-grown');
  let anchor=null;
  const iconLeft=button=>(button.querySelector('.tab-item-icon')??button).getBoundingClientRect().left;
  // A scroll range stops at a whole pixel, so the last fraction (a glyph that widens at the strip's far end) is drawn back by
  // the glyph itself; a transform, so nothing is laid out again.
  const nudge=(button,by)=>{const icon=button.querySelector('.tab-item-icon');if(icon)icon.style.translate=by?(-by)+'px 0':'';};
  const keep=()=>{if(!anchor||!anchor.button.isConnected||!grown(anchor.button))return;nudge(anchor.button,0);const moved=iconLeft(anchor.button)-anchor.at;if(Math.abs(moved)>0.01)strip.scrollLeft+=moved;
    const rest=iconLeft(anchor.button)-anchor.at;if(Math.abs(rest)>0.01&&Math.abs(rest)<1)nudge(anchor.button,rest);};
  const grow=button=>{
    if(ear)return; // the list names every view
    anchor=button&&!grown(button)?{button,at:iconLeft(button)}:button?anchor:null;
    strip.querySelectorAll('[data-side-tab]').forEach(node=>{node.parentElement.classList.toggle('is-grown',node===button);if(node!==button)nudge(node,0);});
    keep();
  };
  if('ResizeObserver' in window)new ResizeObserver(keep).observe(strip);
  strip.addEventListener('pointerover',event=>{
    const button=event.target.closest?.('[data-side-tab]');if(!button||grown(button))return;
    clearTimeout(growTimer);growTimer=setTimeout(()=>grow(button),strip.querySelector('.is-grown')?0:140);
  });
  strip.addEventListener('pointerout',event=>{
    const button=event.target.closest?.('[data-side-tab]');if(!button||button.contains(event.relatedTarget))return;
    clearTimeout(growTimer);if(!event.relatedTarget?.closest?.('[data-side-tab]')&&!button.matches(':focus-visible'))button.parentElement.classList.remove('is-grown');
  });
  strip.addEventListener('pointerdown',()=>clearTimeout(growTimer));
  strip.addEventListener('focusin',event=>{const button=event.target.closest('[data-side-tab]');if(button?.matches(':focus-visible'))grow(button);});
  strip.addEventListener('focusout',event=>{if(!strip.contains(event.relatedTarget))grow(null);});
  const menuFor=button=>menu?.(button,[
    // A tab moved here from the main area goes back the same way it came (07-S2).
    toMain&&button.hasAttribute('data-side-pane')&&{key:'to-main',icon:'arrow',label:globalThis.t.text("workbench.side-panel.move-main-area"),run:()=>toMain(tabOf(button.dataset.sideTab)?.id)},
    {key:'close',icon:'x',label:globalThis.t.text("workbench.side-panel.close-tab"),run:()=>close(button)},
  ].filter(Boolean));
  strip.addEventListener('contextmenu',event=>{const button=event.target.closest?.('[data-side-tab]');if(!button||!menu)return;event.preventDefault();menuFor(button);});
  // A dialog opened from the panel (the import dialog) closes on its own Escape; the panel stays.
  panel.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&open&&!event.target.closest?.('dialog')){event.preventDefault();setOpen(false);save();}});
  // Native discussion mounts directly in the workbench document (BLIND-25).
  addEventListener('message',async event=>{
    if(event.origin!==location.origin)return;
    if(event.data?.type==='molis:side-forward'){const made=forwarded.from(event)&&forwarded.event(event.data.name,event.data.detail);made&&window.dispatchEvent(made);return;}
    if(event.data?.type==='molis:side-open'&&event.source&&event.source!==window){document.dispatchEvent(new CustomEvent('molis:side-open',{detail:event.data,cancelable:true}));return;}
    if(event.data?.type==='molis:side-close'&&event.source&&event.source!==window){setOpen(false);save();return;}
    // Where the person is beside a side view, for its record ("written on …"): read here, in this page, and handed to the
    // view that asks, so no view reads the page around it (side-view-document.ts SIDE_PLACE_SCRIPT).
    if(event.data?.type==='molis:side-place?'&&[...panel.querySelectorAll('[data-side-frame]')].some(frame=>frame.contentWindow===event.source)){
      const at=document.querySelector('[data-plugin-picker-current] .is-focused')||document.querySelector('[data-plugin-picker-current]');
      const name=document.body.dataset.arrival?readText("workbench.home-plugin-page.home"):(at?.textContent||document.title.replace(/ · Molis Work$/,'')).trim();
      event.source.postMessage({type:'molis:side-place',place:{url:(location.pathname+location.search).slice(0,500),
        title:[name,document.querySelector('.navigator-project-selector strong')?.textContent.trim()].filter(Boolean).join(' · ').slice(0,200)||null}},location.origin);
      return;
    }
    if(event.data?.type==='molis:side-key'&&event.source!==window){
      const keys=event.data.keys;
      if(keys==='Mod+Backslash')toggle();
      else if(keys==='Mod+K'||keys==='Mod+F'){
        const source=forwarded.from(event),body=source?.closest('[data-side-body]');
        if(open&&source&&body?.dataset.sideBody===current()&&!source.closest('[hidden],[inert]')&&source.checkVisibility({checkVisibilityCSS:true})){
          const mac=navigator.userAgentData?.platform?navigator.userAgentData.platform==='macOS':/Mac|iPhone|iPad|iPod/.test(navigator.platform||'');
          window.dispatchEvent(new KeyboardEvent('keydown',{key:keys.slice(-1),metaKey:mac,ctrlKey:!mac,bubbles:true}));
        }
      }else keyed(keys);
      return;
    }
    if(event.data?.type==='molis:side-status'){const body=[...panel.querySelectorAll('[data-side-body]')].find(body=>body.querySelector('iframe')?.contentWindow===event.source);
      if(body)for(const mark of document.querySelectorAll('[data-side-tab="'+body.dataset.sideBody+'"]')){let ring=mark.querySelector('.side-busy-mark');if(event.data.status){mark.dataset.sideBusy=event.data.status;if(!ring){ring=document.createElement('i');ring.className='side-busy-mark';mark.append(ring);}ring.dataset.mwState=event.data.status==='attention'?'answer':'running';}else{delete mark.dataset.sideBusy;ring?.remove();}}return;}
    if(event.data?.type==='molis:im-close'){setOpen(false);save();}
  });
  let drag=null;
  divider.addEventListener('pointerdown',event=>{if(event.button!==0)return;drag={id:event.pointerId};divider.setPointerCapture(event.pointerId);document.body.classList.add('is-side-resizing');event.preventDefault();});
  divider.addEventListener('pointermove',event=>{if(!drag)return;ops.setSideRatio(getState(),(innerWidth-event.clientX-8)/innerWidth);paint();});
  const end=()=>{if(!drag)return;drag=null;document.body.classList.remove('is-side-resizing');save();};
  divider.addEventListener('pointerup',end);divider.addEventListener('lostpointercapture',end);divider.addEventListener('pointercancel',end);
  divider.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const [min,max]=ops.SIDE_RATIO;ops.setSideRatio(getState(),event.key==='Home'?min:event.key==='End'?max:side().ratio+(event.key==='ArrowLeft'?24:-24)/innerWidth);paint();save();});
  divider.addEventListener('dblclick',()=>{ops.setSideRatio(getState(),.35);paint();save();});
  addEventListener('resize',()=>{paint();reveal();});
  document.body.dataset.sideOpen='false';
  // The views the page offers settle the side's tabs; a view it offers later (a plugin added) joins, and one the person closed stays
  // closed, across a reload too: the state remembers it (side.closed). A plugin taken out keeps its tabs, marked removed.
  const settle=()=>{ops.syncSide(getState(),views(),null,tab=>tab.kind==='side'&&Boolean(tab.plugin)&&removed(tab.plugin));drawPanes();};
  settle();
  (${SIDE_CONTEXT_FACTORY})({panel,strip,select,current});
  document.addEventListener('molis-work:plugins-changed',()=>{settle();draw();save();});
  // A view that comes or goes (its tab's hidden) is drawn again; the list itself opening or closing is not, so the undo chip a
  // press lands on is still the one that takes the click.
  new MutationObserver(records=>{if(records.some(record=>record.target!==strip))draw();}).observe(strip,{subtree:true,attributes:true,attributeFilter:['hidden']});
  paint();select(current(),undefined,true);
  // The workspace read another state (a reload's, a reset): the side shows what that one says, without saving it again. A
  // narrow window (760 and under, where only the focused pane shows: the side is a sheet over half the work) loads with the
  // side collapsed, its tabs, current tab and width as kept; the saved open stays, so a wide window opens it again.
  const restore=(changedItem=false)=>{if(changedItem)selectionRevision++;settle();paint();const show=side().open&&!matchMedia('(max-width:760px)').matches;if(show!==open)setOpen(show,{restore:true});else draw();};
  return {open:(key,target)=>request({tab:key,target}),restore,toggle,isOpen:()=>open};
}`.replace(/^[ \t]*\/\/.*\n/gm, "");

/** The side on a page without a tab workspace (the way in): the same rules and the same pane, held by the page alone. */
export const SIDE_PANEL_SCRIPT = String.raw`(() => {
  if(document.body.hasAttribute('data-pane-embedded')||document.querySelector('[data-tab-workspace]'))return;
  const ops=(${withSidePane.toString()})({create:()=>({})}),state=ops.create(),readText=globalThis.t.text;
  // No tab workspace here to lend the side its tab menu and its way back (the workbench's are tab-workspace-menus.ts and
  // plugin-tab-groups.ts), so the side has small ones of its own: one closed tab to bring back, by its chip or ⌘⇧T.
  let last=null;
  const menu=document.createElement('div');menu.className='mw-menu mw-menu--context side-tab-menu';menu.setAttribute('popover','auto');menu.setAttribute('role','menu');document.body.append(menu);
  menu.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();menu.hidePopover();menu.anchor?.focus({preventScroll:true});}});
  const openMenu=(button,entries)=>{
    menu.anchor=button;
    menu.replaceChildren(...entries.map(({key,icon,label,run})=>{const item=document.createElement('button');item.type='button';item.className='mw-menu__item';item.setAttribute('role','menuitem');item.dataset.sideMenu=key;
      item.innerHTML='<svg aria-hidden="true"><use href="#icon-'+icon+'"></use></svg><span></span>';item.lastChild.textContent=label;item.addEventListener('click',()=>{menu.hidePopover();run();});return item;}));
    menu.showPopover();const box=button.getBoundingClientRect();
    menu.style.left=Math.max(8,Math.min(box.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.round(box.bottom+6)+'px';menu.querySelector('button')?.focus();
  };
  const back=()=>{const entry=last;last=null;return entry?.reopen();};
  const undoChip=()=>{
    if(!last||last.until<Date.now())return null;
    const chip=document.createElement('button');chip.type='button';chip.className='mw-btn mw-btn--ghost mw-btn--sm';
    chip.innerHTML='<svg aria-hidden="true"><use href="#icon-undo"></use></svg><span></span>';chip.lastChild.textContent=chip.title=globalThis.t.text("workbench.side-panel.reopen-plugin",{plugin:last.record.title});
    chip.addEventListener('click',back);return chip;
  };
  addEventListener('keydown',e=>{if(last&&!e.repeat&&e.key?.toLowerCase()==='t'&&e.shiftKey&&!e.altKey&&(e.metaKey||e.ctrlKey)){e.preventDefault();back();}},true);
  (${SIDE_PANE_FACTORY})({ops,getState:()=>state,remember:(record,reopen)=>{last={record,reopen,until:Date.now()+6000};},undoChip,menu:openMenu});
})();`;

/**
 * Links that leave Molis Work open in the side panel's browser (specs/archive/side-panel, 存量接入): every plugin's
 * `target="_blank"` link and `window.open` of a web address, without each plugin knowing about the panel. The person
 * keeps the system browser with ⌘/Ctrl/Shift. Same-origin addresses, downloads, `javascript:`/`mailto:` and
 * `window.open("")` (sign-in popups a page fills itself) are left alone. Runs in the workbench, in its embedded panes
 * and in plugin side views; a frame hands the address to the panel in the window above it.
 * Molis Work's own pages never open a second browser tab (specs/artifact-positioning §4): in the workbench a new-tab
 * link or `window.open` of one opens here, as a plain click on it would.
 */
export const SIDE_LINKS_SCRIPT = String.raw`(() => {
  if(globalThis.__molisSideLinks)return;globalThis.__molisSideLinks=true;
  const external=(value)=>{try{const url=new URL(String(value),location.href);return /^https?:$/.test(url.protocol)&&url.origin!==location.origin?url.href:'';}catch{return '';}};
  const hasPanel=()=>!!document.querySelector('[data-side-panel]')&&!document.body?.hasAttribute('data-pane-embedded');
  const own=(value)=>{try{const url=new URL(String(value),location.href);return window.parent===window&&hasPanel()&&url.origin===location.origin&&!/^\/(api|assets)\//.test(url.pathname)&&!/\/api\//.test(url.pathname)?url.href:'';}catch{return '';}};
  const openHere=(href)=>{const link=document.createElement('a');link.href=href;link.hidden=true;document.body.append(link);link.click();link.remove();};
  const open=(url)=>{
    if(hasPanel()){const event=new CustomEvent('molis:side-open',{detail:{tab:'browser',target:{url}},cancelable:true});document.dispatchEvent(event);return event.defaultPrevented;}
    if(window.parent!==window){try{window.parent.postMessage({type:'molis:side-open',tab:'browser',target:{url}},location.origin);return true;}catch{return false;}}
    return false;
  };
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0)return;
    const link=event.target?.nodeType===1?event.target.closest('a[href]'):null;
    if(!link||link.hasAttribute('download')||link.closest('[data-side-links=off]'))return;
    const here=link.target==='_blank'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey?own(link.getAttribute('href')):'';
    if(here){event.preventDefault();openHere(here);return;}
    const url=external(link.getAttribute('href'));
    if(!url||(link.target!=='_blank'&&!link.closest('[data-side-links=on]')))return;
    if(event.metaKey||event.ctrlKey||event.shiftKey){
      // The system browser, on purpose. The desktop shell has its own way out; the web keeps the browser's default.
      if(globalThis.molisWorkOpenExternalUrl){event.preventDefault();void globalThis.molisWorkOpenExternalUrl(url);}
      return;
    }
    if(open(url))event.preventDefault();
  });
  const nativeOpen=window.open.bind(window);
  window.open=(value,target,features)=>{
    const url=value?external(value):'';
    if(url&&open(url))return null;
    const here=value?own(value):'';
    if(here){openHere(here);return null;}
    return nativeOpen(value,target,features);
  };
})();`.replace(/^[ \t]*\/\/.*\n/gm, "");

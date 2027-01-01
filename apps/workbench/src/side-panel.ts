import { readFileSync } from "node:fs";
import { renderButton, t as uiText, type MwButtonVariant, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderBarTools, renderSideBlock, renderSideColumn } from "@molis-ai/molis-work-design-system";
import { renderSideMemory } from "./memory/ui.js";
import { BACKGROUND_TASKS_STYLES } from "./styles/workbench-frame.js";
import { DISCUSSION_STYLES, renderDiscussionPane, renderDiscussionTools } from "./discussion-pane.js";

/**
 * The right side of the workbench (decision 101; docs/design/whole-product): the tools at the right end of the bottom bar and the
 * column of blocks they open beside the work. Host layout only: which blocks are open, which is active and how
 * wide the column is are kept in the tab workspace's state (`state.side`, the rules in tab-workspace-ops.ts `withSidePane`). What a
 * block shows belongs to its owner: the discussion to `discussion-pane.ts` and the shared server, the browser to the local
 * browser service, 资料 to the plugins that declare file sources, a plugin view to that plugin.
 */
export interface SidePanelPrimitives {
  readText(value: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
}

/** A page of the platform's own that the Host draws in the column. */
type SidePage = "acceptance" | "item-contents" | "files" | "browser" | "computer" | "discussion" | "conversation" | "help" | "tasks" | "memory";

export interface SideTab {
  readonly key: string;
  readonly title: string;
  readonly icon: PluginIconName;
  readonly order: number;
  readonly keys?: string;
  readonly onRequest?: true;
  readonly follows?: string;
  readonly mount: { readonly page: SidePage } | { readonly src: string };
}

export interface SideViews {
  readonly projectTools?: boolean;
  readonly tasks?: boolean;
  /** Whether this space has a discussion at all: one that would refuse whoever opens it has no button. */
  readonly discussion?: boolean;
}

interface PlatformPage { readonly page: SidePage; readonly icon: PluginIconName; readonly order: number; readonly onRequest?: true }

const PAGE_LABEL = {
  acceptance: "workbench.acceptance.title",
  "item-contents": "workbench.side-panel-tab.item-contents",
  files: "workbench.side-panel-tab.materials",
  browser: "workbench.side-panel-tab.browser",
  computer: "workbench.side-panel-tab.computer",
  discussion: "workbench.side-panel-tab.discussion",
  conversation: "workbench.side-panel-tab.conversation",
  help: "workbench.side-panel-tab.help",
  tasks: "workbench.side-panel-tab.background-tasks",
  memory: "workbench.memory-page.title",
} as const satisfies Record<SidePage, string>;

const PROJECT_PAGES: readonly PlatformPage[] = [
  { page: "files", icon: "folder", order: 20 },
  { page: "browser", icon: "globe", order: 30 },
  { page: "computer", icon: "system", order: 40 },
  { page: "discussion", icon: "message", order: 50 },
  { page: "item-contents", icon: "folder-tree", order: 52, onRequest: true },
  { page: "conversation", icon: "panel", order: 55, onRequest: true },
  { page: "help", icon: "question", order: 58, onRequest: true },
];
const TASKS_PAGE: PlatformPage = { page: "tasks", icon: "activity", order: 60 };
/** One memory, a card's settings, or what a conversation was given: wherever the person is, opened by what names it. */
const MEMORY_PAGE: PlatformPage = { page: "memory", icon: "note", order: 57, onRequest: true };
/** What is asked of one deliverable, gone through one by one beside it: opened from a card that sums it up. */
const ACCEPTANCE_PAGE: PlatformPage = { page: "acceptance", icon: "list", order: 51, onRequest: true };

/** The reader toolbar for the project's folders (design A「就地预览」), in the side panel and in the main area. */
export function renderMaterialsTools(name: "side-materials" | "stage-materials"): string {
  return `<div class="side-materials-tools" data-${name}-tools role="toolbar" aria-label="${uiText("workbench.picker.use-material")}" hidden>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="quote">${uiText("workbench.picker.quote-selection")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="pin" aria-haspopup="menu" aria-expanded="false">${uiText("workbench.picker.pin-snapshot")}</button>
          <span class="side-materials-held" data-${name}-held hidden></span>
          <button class="mw-btn mw-btn--secondary mw-btn--sm side-materials-add" type="button" data-${name}="add">${uiText("workbench.materials-reader.add-task")}</button>
          <p class="side-materials-problem" data-${name}-problem role="status" hidden></p>
        </div>`;
}

/** The main area's reader of the project's folders (design A「展开到主区」). */
export function renderMaterialsStage(): string {
  return `<section class="desktop-work-surface materials-stage" data-work-surface="materials" data-work-surface-label="${uiText("workbench.settings-agent-diagnostics.materials")}" hidden>
        <header class="materials-stage-head"><div class="side-files-preview-title"><strong data-materials-stage-title></strong><small data-materials-stage-meta></small></div></header>
        ${renderMaterialsTools("stage-materials")}
        <div class="side-files-body materials-stage-body" data-materials-stage-body tabindex="0"></div>
      </section>`;
}

export const MATERIALS_STAGE_STYLES = String.raw`
.materials-stage{display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--paper)}
.materials-stage[hidden]{display:none}
.materials-stage-head{display:flex;align-items:center;gap:8px;flex:none;padding:10px 20px;border-bottom:1px solid var(--line)}
.materials-stage .side-materials-tools{padding:6px 20px}
.materials-stage-body{width:100%;max-width:960px;margin:0 auto}
`;

export function renderSideBrowser({ icon }: SidePanelPrimitives): string {
  const tool = (action: string, label: string, glyph: Parameters<SidePanelPrimitives["icon"]>[0], extra = "") =>
    `<button class="side-browser-tool" type="button" data-browser-action="${action}" aria-label="${label}" title="${label}"${extra}>${icon(glyph)}</button>`;
  return `<div class="side-browser" data-browser>
      <form class="side-browser-bar" data-browser-bar role="toolbar" aria-label="${uiText("workbench.side-panel-browser.browser-address-navigation")}">
        ${tool("back", uiText.text("workbench.side-panel-browser.back"), "back", " disabled")}${tool("forward", uiText.text("workbench.side-panel-browser.forward"), "arrow", " disabled")}${tool("reload", uiText.text("workbench.side-panel-browser.refresh"), "refresh")}${tool("stop", uiText.text("workbench.side-panel-browser.stop-loading"), "x", " hidden")}
        <label class="side-browser-address" data-browser-address-field>
          <span class="side-browser-identity" data-browser-identity aria-hidden="true">${icon("globe")}</span>
          <span class="side-browser-lock" data-browser-lock hidden aria-hidden="true">${icon("lock")}</span>
          <input type="text" inputmode="url" data-mw-plain-input data-browser-address placeholder="${uiText("workbench.side-panel-browser.enter-address-search")}" aria-label="${uiText("workbench.side-panel-browser.address")}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
        </label>
        <button type="submit" class="side-browser-tool side-browser-go" aria-label="${uiText("workbench.side-panel-browser.go")}" title="${uiText("workbench.side-panel-browser.go")}">${icon("arrow")}</button>
        <button type="button" class="side-browser-tool side-browser-more" aria-label="${uiText("common.presentation.more")}" data-browser-more aria-expanded="false">${icon("more")}</button>
        ${tool("sites", uiText.text("workbench.side-panel-browser.what-assistant-may-do-sites"), "shield", ' aria-haspopup="true" aria-expanded="false"')}${tool("give", uiText.text("workbench.side-panel-browser.hand-page-assistant"), "sparkles")}
      </form>
      <div class="side-browser-search" data-search-picker hidden role="group" aria-labelledby="browser-search-prompt">
        <strong id="browser-search-prompt">${uiText("workbench.side-panel-browser.choose-engine")}</strong>
        <div class="side-browser-actions-row" data-search-choices></div>
      </div>
      <div class="side-browser-sites" data-browser-sites hidden role="dialog" aria-label="${uiText("workbench.side-panel-browser.what-assistant-may-do-sites")}"></div>
      <div class="side-browser-approval" data-browser-approval hidden role="alertdialog" aria-live="assertive" aria-labelledby="side-browser-approval-title"></div>
      <div class="side-browser-strip" data-browser-strip hidden></div>
      <div class="side-browser-view" data-browser-view role="application" aria-roledescription="${uiText("workbench.side-panel-browser.web-page")}" aria-label="${uiText("workbench.side-panel-browser.web-page")}">
        <canvas data-browser-canvas aria-hidden="true"></canvas>
        <textarea class="side-browser-keys-textarea" data-browser-keys aria-label="${uiText("workbench.side-panel-browser.type-into-page")}" autocomplete="off" autocapitalize="off" spellcheck="false" tabindex="-1"></textarea>
        <span class="side-browser-marker" data-browser-marker hidden aria-hidden="true"></span>
        <div class="side-browser-cover" data-browser-cover>
          <div><button class="side-browser-recent" data-browser-recent type="button" hidden><small>${uiText("workbench.side-panel-browser.recent")}</small><span>${icon("globe")}<b></b>${icon("chevron-right")}</span></button><div class="side-browser-cover-copy" data-browser-cover-copy>
            <p class="side-browser-cover-title">${uiText("workbench.side-panel-browser.enter-address-above-start-browsing")}</p>
            <p>${uiText("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")}</p>
          </div></div>
        </div>
        <div class="side-browser-sheet" data-browser-sheet hidden role="dialog" aria-modal="false" aria-labelledby="side-browser-sheet-title"></div>
      </div>
      <div class="side-control" data-browser-control hidden>
        <span class="side-control__mark" aria-hidden="true">${icon("sparkles")}${icon("user")}${icon("globe")}</span>
        <div class="side-control__said" role="status"><b></b><small></small></div>
        <div class="side-control__answers" data-browser-control-answers></div>
      </div>
      <p class="side-browser-live" data-browser-live role="alert" hidden></p>
      <input type="file" data-browser-file hidden tabindex="-1">
      <div class="side-browser-pages" id="side-browser-pages" data-browser-pages role="group" aria-label="${uiText("workbench.side-panel-browser.open-pages")}" hidden></div>
    </div>`;
}

/** Whose page the block shows, beside its name: opens the others side by side. Hidden while there is only the person's own. */
export const renderSideBrowserTools = ({ icon }: SidePanelPrimitives): string =>
  `<button class="side-browser-pages-key" type="button" data-browser-pages-open aria-expanded="false" aria-controls="side-browser-pages" hidden><span></span>${icon("chevron-down")}</button>`;

export const SIDE_BROWSER_STYLES = String.raw`
.side-browser{position:relative;display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.side-browser-search{padding:8px;border-bottom:1px solid var(--line)}
.side-browser-search[hidden]{display:none}
.side-browser[data-choosing]>:not(.side-browser-pages){display:none}
.side-browser-bar{display:flex;align-items:center;flex:none;height:36px;margin:0 14px;padding:0 3px;border-radius:11px;background:var(--wash,var(--nav-hover))}
.side-browser-bar .side-browser-tool{width:30px;height:30px}
.side-browser-bar .side-browser-tool svg{width:14px;height:14px}
.side-browser-bar .side-browser-tool[data-browser-action=forward]:disabled,.side-browser-bar:not(:focus-within) .side-browser-go{display:none}
.side-browser-tool{display:inline-grid;place-items:center;flex:none;width:var(--compact-h);height:var(--compact-h);border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-browser-tool svg{width:16px;height:16px}
.side-browser-more{display:none}
@media(pointer:coarse){
  @container side-panel (width < 260px){
    .side-browser-more{display:grid;margin-inline-start:auto}
    .side-browser-bar:not([data-expanded]) [data-browser-action]:is([data-browser-action=forward],[data-browser-action=reload],[data-browser-action=sites]){display:none}
    .side-browser-bar[data-expanded] [data-browser-action]:is([data-browser-action=forward],[data-browser-action=reload],[data-browser-action=sites]){order:2}
  }
}
.side-browser-tool:hover:not(:disabled){background:var(--nav-hover);color:var(--ink)}
.side-browser-tool:disabled{opacity:.4;cursor:default}
.side-browser-tool[hidden]{display:none}
.side-browser-tool:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-browser-address{display:flex;align-items:center;gap:6px;flex:1;min-width:0;height:30px;margin:0 2px;padding:0 8px;border-radius:8px;color:var(--ink)}
.side-browser-address:focus-within{box-shadow:inset 0 0 0 1px var(--control-ring)}
.side-browser-address svg{width:14px;height:14px;flex:none;color:var(--muted)}
.side-browser-address [hidden]{display:none}
.side-browser-address input{flex:1;min-width:0;border:0;padding:0;background:transparent;color:inherit;font:inherit;font-size:13px;outline:none}
.side-browser-address input::placeholder{color:var(--faint,var(--muted))}
.side-browser-strip{display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--ink-soft,var(--ink))}
.side-browser-strip[hidden]{display:none}
.side-browser-strip p{flex:1;min-width:0;margin:0;line-height:1.5}
.side-browser-strip[data-tone=problem]{background:color-mix(in srgb,var(--red) 8%,var(--paper))}
.side-browser-view{position:relative;flex:1;min-height:0;margin:14px;overflow:hidden;border-radius:12px;background:var(--paper);box-shadow:0 0 0 1px var(--line),var(--lift-1);outline:none;cursor:default}
.side-browser-view[data-laid-out]{overflow:visible;border-radius:0;background:none;box-shadow:none}
.side-browser-view[data-laid-out] canvas{inset:0 0 auto;width:auto;height:auto;max-width:100%;max-height:100%;margin:0 auto;border-radius:12px;box-shadow:0 0 0 1px var(--line),var(--lift-1)}
.side-browser-view[data-laid-out=desktop]{flex:0 1 auto;aspect-ratio:1280/800}
.side-browser-view[data-laid-out=phone] canvas{border-radius:18px}
.side-browser-view[data-turning]>:is(canvas,.side-browser-marker){visibility:hidden}
.side-browser-view:focus-within{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--accent) 40%,transparent)}
.side-browser-view canvas{position:absolute;inset:0;display:block;width:100%;height:100%}
.side-browser-keys-textarea{position:absolute;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;resize:none;overflow:hidden;font-size:16px;pointer-events:none}
.side-browser-marker{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 18%,transparent);pointer-events:none;transition:transform var(--dur-move) var(--ease-quint),opacity var(--dur-move) var(--ease-quint)}
.side-browser-marker[hidden]{display:none}
.side-browser-cover{position:absolute;inset:0;overflow:auto;padding:16px;background:var(--paper);color:var(--muted);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.side-browser-cover[hidden]{display:none}
.side-browser-cover-copy p{margin:0 0 6px}
.side-browser-cover-title{color:var(--ink);font-size:15px;font-weight:600}
.side-browser-cover .mw-btn{margin-top:8px}
.side-browser-recent{display:grid;gap:8px;width:100%;text-align:start;padding:0 0 0 10px;color:var(--ink);border:0;border-inline-start:2px solid var(--line-strong);font:inherit;background:none;cursor:pointer;margin:0 0 16px}
.side-browser-recent[hidden]{display:none}
.side-browser-recent small{font-size:12px;color:var(--muted)}
.side-browser-recent span{display:flex;align-items:center;gap:8px;min-height:var(--compact-h)}
.side-browser-recent b{font-weight:var(--weight-control);flex:1;min-width:0;overflow-wrap:anywhere}
.side-browser-recent:hover b{color:var(--accent-strong)}
.side-browser-cover-copy details{border-top:1px solid var(--line);padding-block:10px;color:var(--muted);font-size:12px}
.side-browser-cover-copy summary{cursor:pointer;min-height:var(--compact-h);align-content:center}
.side-browser-sheet{max-height:calc(100% - 24px);overflow:auto;grid-template-columns:minmax(0,1fr);position:absolute;left:12px;right:12px;top:12px;display:grid;gap:10px;padding:16px;border:0;border-radius:12px;background:var(--paper);box-shadow:var(--lift-3);font-size:13px;line-height:1.6}
.side-browser-sheet[hidden]{display:none}
.side-browser-sheet h2{margin:0;font-size:13px;font-weight:600}
.side-browser-sheet p{margin:0;overflow-wrap:anywhere;white-space:pre-wrap;max-height:40vh;overflow:auto}
.side-browser-sheet input[type=text]{height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);font:inherit;font-size:13px}
.side-browser-sheet .side-browser-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.side-browser-view:has(~.side-control:not([hidden])){margin-bottom:6px}
.side-control{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;flex:none;min-height:58px;padding:8px 14px 14px 16px;animation:side-browser-in var(--dur-move) var(--ease-quint)}
.side-control[hidden]{display:none}
.side-control__mark{display:grid;place-items:center;flex:none;width:24px;height:24px;color:var(--muted)}
.side-control__mark svg{display:none;width:17px;height:17px}
.side-control[data-mode=assistant] .side-control__mark{color:var(--accent)}
.side-control[data-mode=assistant] svg:nth-child(1),.side-control[data-mode=you] svg:nth-child(2),.side-control[data-mode=look] svg:nth-child(3){display:block}
.side-control__said{display:grid;flex:1 1 130px;min-width:0;line-height:1.45}
.side-control__said :is(b,small){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-control__said b{font-size:13px;font-weight:560}
.side-control__said small{color:var(--muted);font-size:12px}
.side-control__answers{display:flex;gap:6px;margin-inline-start:auto}
.side-control__answers:empty{display:none}
.mw-side-block[data-side-block=browser]>header>.mw-side-block__title{flex:none}
.mw-side-block[data-side-block=browser]>header>.mw-side-block__tools{flex:1 1 auto;min-width:0;margin-inline-start:0}
@container side-panel (width < 280px){
  .side-browser-bar{flex-wrap:wrap;height:auto;padding:3px}
  .side-browser-address{order:-2;flex-basis:100%;margin:0}
  .side-browser-tool[data-browser-action=sites]{margin-inline-start:auto}
}
.side-browser-pages-key{display:flex;align-items:center;gap:4px;min-width:0;height:30px;padding:0 7px 0 8px;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;font-size:13px;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-browser-pages-key[hidden]{display:none}
.side-browser-pages-key:is(:hover,[aria-expanded=true]){background:var(--nav-hover);color:var(--ink)}
.side-browser-pages-key:focus-visible,.side-browser-page:focus-visible .side-browser-page__look{outline:var(--focus-stroke);outline-offset:2px}
.side-browser-pages-key>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-browser-pages-key>svg{flex:none;width:12px;height:12px;transition:rotate var(--dur-hover) var(--ease-out)}
.side-browser-pages-key[aria-expanded=true]>svg{rotate:180deg}
.side-browser-pages{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,130px),1fr));align-content:start;gap:16px 14px;flex:1;min-height:0;overflow:auto;padding:8px 14px 22px}
.side-browser-pages[hidden]{display:none}
.side-browser-page{--n:0;display:grid;align-content:start;min-width:0;padding:0;border:0;background:none;color:var(--ink);font:inherit;text-align:start;cursor:pointer;outline:none;animation:side-browser-look var(--dur-move) var(--ease-quint) both;animation-delay:calc(var(--n)*22ms)}
.side-browser-page__look{display:block;aspect-ratio:16/10;margin-bottom:7px;overflow:hidden;border-radius:10px;background:var(--wash,var(--nav-hover));box-shadow:0 0 0 1px var(--line),var(--lift-1);transition:box-shadow var(--dur-hover) var(--ease-quint)}
.side-browser-page__look img{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
.side-browser-page__look img[hidden]{display:none}
.side-browser-page:hover .side-browser-page__look{box-shadow:0 0 0 1px var(--line-strong,var(--line)),var(--lift-2)}
.side-browser-page[aria-current=true] .side-browser-page__look{box-shadow:0 0 0 2px var(--paper),0 0 0 4px var(--ink)}
.side-browser-page[data-away] .side-browser-page__look{opacity:.4}
.side-browser-page>:is(b,small){overflow:hidden;padding:0 2px;line-height:1.45;text-overflow:ellipsis;white-space:nowrap}
.side-browser-page>b{font-size:13px;font-weight:500}
.side-browser-page[aria-current=true]>b{font-weight:620}
.side-browser-page>small{min-height:18px;color:var(--muted);font-size:12px}
.side-browser-page>small:is([data-mark=ai],[data-mark=you])::before{content:"";display:inline-block;width:6px;height:6px;margin-inline-end:5px;border-radius:50%;background:var(--accent);vertical-align:1px}
.side-browser-page>small[data-mark=you]::before{background:var(--amber)}
@keyframes side-browser-in{from{opacity:0;transform:translateY(6px)}}
@keyframes side-browser-look{from{opacity:0;transform:scale(.96)}}
@media(prefers-reduced-motion:reduce){.side-control,.side-browser-page{animation:none}}
@media(pointer:coarse){.side-browser-pages-key{min-height:44px}.side-browser-bar{height:auto}}
.side-browser-live{flex:none;margin:0;padding:6px 10px;border-top:1px solid var(--line);font:12px/1.4 var(--font);color:var(--red);overflow-wrap:anywhere}
.side-browser-live[hidden]{display:none}
.side-browser-approval,.side-browser-sites{display:grid;gap:8px;flex:none;padding:12px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.6}
.side-browser-approval{grid-template-columns:minmax(0,1fr);background:var(--amber-soft);max-height:100%;overflow:auto;overflow-wrap:anywhere}
.side-browser :is(.side-browser-approval,.side-browser-strip) .mw-btn{max-width:100%;white-space:normal;height:auto;padding-block:4px}
@media(pointer:coarse){
  .side-browser :is(.mw-btn,.side-browser-tool,.side-browser-address,.side-browser-address input){min-width:44px;min-height:44px}
  .side-browser-address{margin:0;padding-inline:6px}
  @container side-panel (max-width:470px){
    .side-browser-bar{flex-wrap:wrap}
    .side-browser-go{order:-1}
    .side-browser-address{order:-2;flex-basis:calc(100% - var(--compact-h) - 4px)}
    .side-browser-go{order:-1}
  .side-browser-tool[data-browser-action=sites]{margin-inline-start:auto}
    .side-browser-approval{flex-shrink:1;min-height:0}
  }
}
.side-browser-approval[hidden],.side-browser-sites[hidden]{display:none}
.side-browser-sites h2{margin:0;font-size:13px;font-weight:600}
.side-browser-sites p{margin:0;overflow-wrap:anywhere}
.side-browser-actions-row{display:flex;flex-wrap:wrap;gap:8px}
.side-browser-sites ul{display:grid;gap:4px;margin:0;padding:0;list-style:none}
.side-browser-sites li{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-toggle{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-sites li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(pointer:coarse), (min-width:601px) and (max-width:760px){
  @container side-panel (max-width:420px){
    .side-browser-approval{gap:6px;padding-block:8px}
    .side-browser-approval .side-review-answers{flex-wrap:nowrap;gap:6px}
    .side-browser-approval .mw-btn{flex:1 1 0;min-width:0;padding-inline:6px;white-space:normal;overflow-wrap:anywhere;line-height:1.2;text-align:center}
    .side-browser-approval [data-browser-action=approve-site]{flex-grow:1.6}
  }
}
@media(min-width:601px) and (max-width:760px){
  @container side-panel (max-width:420px){
    .side-browser-approval .side-review-copy{display:block;max-height:clamp(26px,calc(33dvh - 159px),120px);overflow:auto}
    .side-browser-approval .side-review-copy:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}
    .side-browser-approval .side-review-copy dl{margin-block-start:4px}
    .side-browser:has(.side-browser-sites:not([hidden])){display:grid;grid-template:min-content min-content min-content minmax(0,1fr) min-content/minmax(0,1fr)}
    .side-browser>*{grid-column:1}
    .side-browser-bar{grid-row:1}
    .side-browser-approval{grid-row:2}
    .side-browser-strip{grid-row:3}
    .side-browser-view,.side-browser-sites{grid-row:4}
    .side-control{grid-row:5}
    .side-browser-sites{z-index:1;align-self:start;min-height:0;max-height:100%;grid-template-columns:minmax(0,1fr);overflow:auto;background:var(--paper)}
    .side-browser-sites ul{grid-template-columns:minmax(0,1fr)}
    @media(max-height:750px){
      .side-control{min-height:0;padding-block:4px}
    }
  }
}
@media(prefers-reduced-motion:reduce){.side-browser-marker{transition:none}}
`.replace(/\n\s*/g, "");

export function renderSideComputer({ icon }: SidePanelPrimitives): string {
  const control = (action: string, label: string, variant: MwButtonVariant = "secondary") =>
    renderButton({ label, size: "sm", variant, attrs: { "data-computer-action": action, hidden: true } });
  return `<div class="side-computer" data-computer>
      <div class="side-computer-approval" data-computer-approval hidden role="alertdialog" aria-live="assertive" aria-labelledby="side-computer-approval-title"></div>
      <div class="side-computer-view" data-computer-view role="application" aria-roledescription="${uiText("workbench.side-panel-computer.computer-screen")}" aria-label="${uiText("workbench.side-panel-computer.computer-screen")}" hidden>
        <canvas data-computer-canvas aria-hidden="true"></canvas>
        <div class="side-computer-blank" aria-hidden="true"><span><i></i><i></i><i></i><b data-computer-app></b></span>${icon("system")}</div>
        <span class="side-computer-marker" data-computer-marker hidden aria-hidden="true"></span>
      </div>
      <div class="side-control" data-computer-strip hidden>
        <span class="side-control__mark" aria-hidden="true">${icon("sparkles")}${icon("user")}</span>
        <div class="side-control__said" role="status"><b data-computer-title></b><small data-computer-activity></small></div>
        <div class="side-control__answers">${control("stop", uiText.text("workbench.side-panel-computer.stop"))}${control("takeover", uiText.text("workbench.side-panel-browser.take-over"))}${control("handback", uiText.text("workbench.side-panel-browser.hand-back-assistant"), "primary")}</div>
      </div>
      <section class="side-computer-queue" data-computer-queue aria-labelledby="side-computer-queue-title" hidden><h3 id="side-computer-queue-title">${uiText("workbench.side-panel-computer.waiting")}</h3><ol></ol></section>
      <div class="side-computer-status" data-computer-status data-setup><h3>${uiText("workbench.side-panel-computer.assistant-has-not-started-using-computer-yet")}</h3><p>${uiText("workbench.side-panel-computer.live-view")}</p></div>
      <p class="side-computer-live" data-computer-live role="status" aria-live="polite"></p>
    </div>`;
}

/** Beside the block's name while a round has a record: puts it on the Shelf. */
export const renderSideComputerTools = (): string => {
  const label = uiText.text("workbench.side-panel-computer.add-shelf");
  return renderButton({ label, size: "sm", variant: "ghost", icon: "archive", iconOnly: true, attrs: { "data-computer-action": "shelf", title: label, hidden: true } });
};

export const SIDE_COMPUTER_STYLES = String.raw`
.side-computer{position:relative;display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;padding-bottom:10px;overflow-wrap:anywhere}
/* The picture is the app's own window. While there is one the card is as tall as what is in it, and the picture is what gives way. */
@media(min-width:761px){.mw-side-column .mw-side-block[data-side-block=computer]:has(.side-computer-view:not([hidden])){flex:0 1 auto}}
.side-computer-view{position:relative;flex:0 99 auto;min-height:0;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);place-items:center;margin:4px 14px 6px}
.side-computer-view[hidden]{display:none}
.side-computer-view canvas{display:none;max-width:100%;max-height:100%;border-radius:12px;box-shadow:0 0 0 1px var(--line),var(--lift-1)}
.side-computer-view[data-drawn] canvas{display:block}
.side-computer-blank{display:grid;grid-template-rows:30px minmax(0,1fr);place-items:center;width:100%;max-height:100%;aspect-ratio:16/10;overflow:hidden;border-radius:12px;background:var(--rail);box-shadow:0 0 0 1px var(--line),var(--lift-1);color:var(--faint,var(--muted))}
.side-computer-view[data-drawn] .side-computer-blank{display:none}
.side-computer-blank>span{position:relative;display:flex;align-items:center;justify-self:stretch;gap:6px;padding-inline:12px;background:color-mix(in srgb,var(--paper) 60%,transparent)}
.side-computer-blank>span{height:100%;box-sizing:border-box}
.side-computer-blank i{flex:none;width:8px;height:8px;border-radius:50%;background:color-mix(in srgb,var(--ink) 16%,transparent)}
.side-computer-blank b{position:absolute;inset-inline:56px;overflow:hidden;color:var(--muted);font-size:12px;font-weight:500;text-align:center;text-overflow:ellipsis;white-space:nowrap}
.side-computer-blank>svg{width:28px;height:28px;opacity:.6}
.side-computer-marker{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 25%,transparent);pointer-events:none;animation:side-computer-ping var(--dur-move) var(--ease-quint)}
.side-computer-marker[hidden]{display:none}
@keyframes side-computer-ping{from{transform:scale(1.8);opacity:0}to{transform:scale(1);opacity:1}}
@media (prefers-reduced-motion: reduce){.side-computer-marker{animation:none}}
.side-computer .side-control{padding-bottom:8px}
.side-computer .side-control__said{flex-basis:96px}
.side-computer .side-control__said small[data-repeating]{white-space:normal;overflow-wrap:anywhere}
.side-computer-queue{flex:0 1 auto;min-height:0;padding:4px 14px 4px 16px;overflow:auto}
.side-computer-queue[hidden]{display:none}
.side-computer-queue h3{margin:0;color:var(--muted);font-size:12px;font-weight:500;line-height:2}
.side-computer-queue ol{display:grid;gap:2px;margin:0;padding:0;list-style:none}
.side-computer-queue li{display:flex;align-items:center;gap:6px;min-height:48px}
.side-computer-queue .side-control__mark{margin-inline-end:4px}
.side-computer-queue .side-control__mark svg{display:block}
.side-computer-queue .side-control__said b{font-weight:500}
.side-computer-status{flex:0 1 auto;min-height:0;overflow-wrap:anywhere;padding:12px 14px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:10px;font:13px/1.45 var(--font);color:var(--ink);overflow:auto}
.side-computer-status[data-setup]{flex:1;padding:16px;border:0;line-height:1.7}
.side-computer-status[data-setup] h3{font-size:15px;line-height:1.55}
.side-computer-status .side-computer-policy{margin-top:4px;padding-top:12px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}
.side-computer:has(.side-computer-approval:not([hidden])) .side-computer-status[data-setup]{display:none}
.side-computer-status[hidden]{display:none}
.side-computer-status p{margin:0;color:var(--ink-soft)}
.side-computer-status h3{font:var(--weight-title,600) 14px/1.3 var(--font);margin:0}
.side-computer-status .side-computer-perm{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.side-computer-approval{flex:0 1 auto;margin:4px 14px 10px;padding:12px 14px;overflow:auto;overflow-wrap:anywhere;border-radius:var(--r-card);background:var(--amber-soft);display:flex;flex-direction:column;gap:10px}
.side-computer-approval[hidden]{display:none}
.side-computer :is(.side-computer-approval,.side-computer-status) .mw-btn{max-width:100%;white-space:normal;height:auto;min-height:var(--compact-h);padding-block:4px}
@media(pointer:coarse){.side-computer .mw-btn{min-height:44px;min-width:44px}}
.side-computer-live{flex:none;margin:0;font:12px/1.4 var(--font);color:var(--muted)}
.side-computer-live:not(:empty){padding:4px 16px 8px}
`.replace(/\n\s*/g, "");

export const SIDE_CONTROLS_SCRIPT = readFileSync(new URL("../dist/side-controls-client.js", import.meta.url), "utf8");

function renderKnowledgeImportDialog(_L: SidePanelPrimitives["readText"]): string {
  return `<dialog class="mw-dialog mw-dialog--form knowledge-import" data-knowledge-import-dialog aria-labelledby="knowledge-import-title">
        <form method="dialog" class="knowledge-import-form" data-knowledge-import-form>
          <header><h2 id="knowledge-import-title">${uiText("workbench.side-panel-files.import")}</h2><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-knowledge-import-close>${uiText("common.control.close")}</button></header>
          <p class="knowledge-import-intro">${uiText("workbench.side-panel-files.imported-files-documents-saved-project-where-its-agents")}</p>
          <div class="knowledge-import-kinds" role="radiogroup" aria-label="${uiText("workbench.side-panel-files.sources")}">
            <label><input type="radio" name="kind" value="files" checked> ${uiText("workbench.side-panel-files.local-file")}</label>
            <label><input type="radio" name="kind" value="online"> ${uiText("workbench.side-panel-files.online-document")}</label>
          </div>
          <div class="knowledge-import-files" data-knowledge-import-local>
            <div class="knowledge-import-drop" data-knowledge-import-drop>
              <span>${uiText("workbench.side-panel-files.drop-files-folders-here")}</span>
              <label class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.side-panel-files.choose-file")}<input type="file" multiple class="mw-sr-only" data-knowledge-import-pick></label>
              <label class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.side-panel-files.choose-folder")}<input type="file" multiple webkitdirectory class="mw-sr-only" data-knowledge-import-folder></label>
            </div>
            <p class="knowledge-import-help">${uiText("workbench.side-panel-files.import-help")}</p>
            <ul class="knowledge-import-picked" data-knowledge-import-picked></ul>
          </div>
          <div class="knowledge-import-online" data-knowledge-import-online hidden>
            <label>${uiText("workbench.side-panel-files.document-source")}<select class="mw-select" name="source" data-knowledge-import-source></select></label>
            <label>${uiText("workbench.side-panel-files.account-connection")}<select class="mw-select" name="connection_id" data-knowledge-import-connection></select></label>
            <p class="knowledge-import-help" data-knowledge-import-connection-note></p>
            <label>${uiText("workbench.side-panel-files.document-url")}<input class="mw-input" name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://" data-knowledge-import-url></label>
          </div>
          <p class="knowledge-import-status" data-knowledge-import-status role="status" aria-live="polite"></p>
          <footer><button class="mw-btn mw-btn--secondary mw-btn--md" type="button" data-knowledge-import-close>${uiText("common.control.cancel")}</button>
            <button class="mw-btn mw-btn--primary mw-btn--md" type="button" data-knowledge-import-submit>${uiText("workbench.side-panel-files.imported")}</button></footer>
        </form>
      </dialog>`;
}

export function renderSideFiles({ readText, icon }: SidePanelPrimitives): string {
  return `<div class="side-files" data-side-files-root>
      <section class="side-files-browse" data-side-files-browse aria-label="${uiText("workbench.side-panel-files.file-list")}">
        <div class="side-files-head">
          <label class="side-files-filter">${icon("search")}<input type="search" data-mw-plain-input data-side-files-filter placeholder="${uiText("workbench.side-panel-files.find-knowledge")}" aria-label="${uiText("workbench.side-panel-files.find-knowledge")}" autocomplete="off"></label>
          <button class="side-files-tool" type="button" data-knowledge-import-open aria-label="${uiText("workbench.side-panel-files.import")}" title="${uiText("workbench.side-panel-files.import")}">${icon("upload")}</button>
          <button class="side-files-tool" type="button" data-side-files-action="refresh" aria-label="${uiText("workbench.side-panel-files.refresh-list")}" title="${uiText("workbench.side-panel-files.refresh-list")}">${icon("refresh")}</button>
        </div>
        <div class="side-files-list" data-side-files-list aria-busy="true"><p class="side-files-note">${uiText("workbench.side-panel-files.loading-materials")}</p></div>
      </section>
      ${renderKnowledgeImportDialog(readText)}
      <template data-side-files-icon>${icon("file")}</template>
      <section class="side-files-preview" data-side-files-preview aria-label="${uiText("workbench.side-panel-files.file-preview")}" hidden>
        <header class="side-files-preview-head">
          <button class="side-files-tool side-files-back" type="button" data-side-files-action="back" aria-label="${uiText("workbench.side-panel-files.back-files")}" title="${uiText("workbench.side-panel-files.back-files")}">${icon("chevron-left")}${uiText("workbench.side-panel-files.back-files")}</button>
          <div data-file-mark></div>
          <div class="side-files-preview-title"><strong data-side-files-title></strong><small data-side-files-meta></small></div>
          <span class="side-files-handlers" data-side-files-handlers hidden></span>
          <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-side-files-action="open" hidden>${icon("external")}<span>${uiText("workbench.side-panel-files.open-its-plugin")}</span></button>
        </header>
        <section class="side-files-card" data-side-files-card aria-label="${uiText("workbench.side-panel-files.card")}" hidden></section>
        ${renderMaterialsTools("side-materials")}
        <div class="side-files-body" data-side-files-body tabindex="0"></div>
      </section>
    </div>`;
}

export const SIDE_FILES_STYLES = String.raw`
.side-files{display:grid;grid-template-columns:minmax(0,1fr);flex:1;min-height:0}
.side-files-browse,.side-files-preview{display:flex;flex-direction:column;min-height:0;min-width:0}
.side-files-browse.is-over{outline:var(--focus-stroke);outline-offset:-2px;background:var(--accent-soft)}
.side-files-browse[hidden],.side-files-preview[hidden]{display:none}
.side-files-head{display:flex;align-items:center;gap:4px;flex:none;padding:2px 12px 6px}
.side-files-filter{display:flex;align-items:center;gap:6px;flex:1;min-width:0;height:var(--compact-h);padding:0 10px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--muted)}
.side-files-filter svg{width:14px;height:14px;flex:none}
.side-files-filter input{flex:1;min-width:0;border:0;background:transparent;color:var(--ink);font:inherit;font-size:13px;outline:none}
.side-files-filter:focus-within{box-shadow:inset 0 0 0 1px var(--control-ring)}
.side-files-tool{display:inline-grid;place-items:center;flex:none;width:var(--compact-h);height:var(--compact-h);border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-files-tool svg{width:16px;height:16px}
.side-files-tool:hover{background:var(--nav-hover);color:var(--ink)}
.side-files-tool:focus-visible,.side-files-row:focus-visible,.side-files-body:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-files-list{flex:1;min-height:0;overflow:auto;padding:0 8px 12px}
.side-files-note{margin:16px;color:var(--muted);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.side-files-group{margin:4px 0 0}
.side-files-group>h3,.side-files-location{display:flex;align-items:center;gap:6px;overflow-wrap:anywhere;margin:0;padding:8px 8px 4px;color:var(--muted);font-size:12px;font-weight:500}
.side-files-location svg{flex:none;width:12px;height:12px}
.side-files-location h3{min-width:0;margin:0;font:inherit}
.side-file-mark{width:28px;height:32px;display:grid;place-items:center;border-radius:6px;color:var(--mark-blue);background:color-mix(in srgb,currentColor 10%,transparent)}
.side-file-mark[data-type=presentation]{color:var(--mark-clay)}
.side-file-mark[data-type=grid]{color:var(--success,var(--mark-blue))}
.side-file-mark[data-type=pdf]{color:var(--danger)}
.side-file-mark svg{width:17px;height:17px;color:inherit}
.side-files-row{display:flex;align-items:center;gap:8px;width:100%;min-height:42px;padding:7px 8px;border:0;border-radius:9px;background:transparent;color:var(--ink);font:inherit;font-size:13px;text-align:left;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint)}
.side-files-row:hover{background:var(--nav-hover)}
.side-files-row[aria-current=true]{background:var(--nav-active)}
.side-files-row svg{width:15px;height:15px;flex:none;color:var(--muted)}
.side-files-row span{flex:1;min-width:0;overflow:hidden;line-height:1.5;text-overflow:ellipsis;overflow-wrap:anywhere}
.side-files-row small{flex:none;color:var(--faint,var(--muted));font-size:11px}
.side-files-more{margin:4px 14px;font-size:12px}
.side-files-preview-head{display:grid;grid-template-columns:28px minmax(0,1fr);align-items:start;gap:8px 10px;flex:none;padding:0 16px 10px}
.side-files-back{display:flex;align-items:center;gap:4px;grid-column:1/-1;width:fit-content;font:inherit;font-size:12px;padding:0 4px}
.side-files-preview-title{display:grid;flex:1 1 15em;min-width:0;gap:4px}
.side-files-preview-title strong{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;font-size:15px;line-height:1.5;font-weight:600}
.side-files-preview-head .mw-btn{width:fit-content;max-width:100%;min-height:var(--compact-h);height:auto;white-space:normal;overflow-wrap:anywhere}
.side-files-handlers,.side-files-preview-head>[data-side-files-action=open]{grid-column:2}
.side-files-preview-title small{color:var(--muted);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.side-files-preview-head .mw-btn[hidden]{display:none}
.side-files-handlers{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%}
.side-files-handlers[hidden]{display:none}
.side-files-body{position:relative;flex:1;min-height:0;overflow:auto;padding:16px 20px 32px;font-size:13px;line-height:1.7;color:var(--ink)}
.side-files-body:has(.side-pages){padding:4px 16px 16px}
.side-page{max-height:52vh;white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere;padding:16px;background:var(--wash,var(--nav-hover));border-radius:8px;line-height:1.7}
.side-page:has(img){padding:0}
.side-pages .side-page:not(:has(img)){min-height:min(30vh,150px);padding:20px}
.side-pages .side-page::first-line{font-size:15px;font-weight:var(--weight-title)}
.side-pages footer{display:grid;justify-items:start;gap:10px;margin-top:10px;font-size:12px;color:var(--muted)}
.side-pages footer .mw-btn{max-width:100%;border-color:transparent;background:none;box-shadow:none;white-space:normal;min-height:var(--compact-h);height:auto}
.side-pages footer .mw-btn:hover{background:var(--nav-hover)}
.side-page img{display:block;width:100%;object-fit:contain}
.side-page-tools{display:flex;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line);padding:6px 0;color:var(--muted);font-size:12px}
.side-page-tools output{min-width:4ch;text-align:center;font-variant-numeric:tabular-nums}
.side-page-tools .mw-btn{margin-left:auto}
.side-page-tools [hidden]{display:none}
.side-page-tools [data-file-zoom]{margin-left:4px}
.side-page-tools [hidden]+[data-file-zoom]{margin-left:auto}
.side-page-zoom{box-sizing:border-box;width:min(90vw,1000px);background:var(--paper);border:1px solid var(--line);border-radius:14px;color:var(--ink)}
.side-page-zoom .side-page{font-size:17px;max-height:76vh}
.side-page-zoom button{margin:0 0 6px auto;display:grid}
.side-files-body pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.side-files-preview[data-returnable] .file-preview-text{background:transparent;font:inherit}
.side-files-preview[data-returnable] mark{background:var(--accent-soft);color:var(--ink);box-shadow:0 0 0 2px var(--accent-soft);border-radius:var(--r-xs,4px)}
.side-files-image{height:100%;min-height:96px;border-radius:var(--r-row)}
.side-files-body iframe{display:block;width:100%;height:100%;min-height:480px;border:0;border-radius:8px}
.side-files-body.is-frame{padding:0;overflow:hidden}
.side-files-body.is-frame iframe{border-radius:0;min-height:0}
.side-files-body h1,.side-files-body h2,.side-files-body h3{margin:1.2em 0 .5em;line-height:1.35;font-weight:600}
.side-files-body h1{font-size:20px}.side-files-body h2{font-size:17px}.side-files-body h3{font-size:15px}
.side-files-body :is(p,ul,ol,blockquote){margin:0 0 .8em}
.side-files-body blockquote{padding-left:12px;border-left:3px solid var(--line);color:var(--ink-soft,var(--ink))}
.side-files-body code{padding:1px 4px;border-radius:4px;background:var(--wash,var(--nav-hover));font:12px var(--font-mono,ui-monospace,monospace)}
.side-files-body a{color:var(--accent-strong)}
.side-files-body .file-preview-table{overflow:auto;border:1px solid var(--line);border-radius:8px}
.side-files-body .file-preview-table table{border-collapse:collapse;min-width:100%;font-size:12px}
.side-files-body .file-preview-table :is(th,td){border-width:0 0 1px;padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis}
.side-files-body .file-preview-table th{position:sticky;top:0;background:var(--paper);font-weight:600}
.side-files-truncated,.side-files-problem{margin:0 0 12px;padding:8px 12px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--ink-soft,var(--ink));font-size:12px}
.side-files-source{margin:0 0 12px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.side-files-link{padding:0;border:0;background:none;color:var(--accent-strong);font:inherit;text-align:left;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.side-files-link:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:2px}
.side-files-row[data-side-file]{display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:2px 10px;padding-block:10px}
.side-files-row[data-side-file] span{font-weight:500;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.side-files-state{grid-area:2/2/3/-1;overflow-wrap:anywhere}
@container side-panel (width < 250px){
  .side-files-head{flex-wrap:wrap;justify-content:flex-end}
  .side-files-head .side-files-filter{flex-basis:100%}
  .side-files-row[data-side-file]{grid-template-columns:28px minmax(0,1fr)}
  .side-files-row[data-side-file] .side-file-mark{grid-row:1/3}
  .side-files-row[data-side-file] small{grid-column:2;overflow-wrap:anywhere}
}
.side-files-state[data-tone=problem]{color:var(--red)}
.side-files-state[data-tone=attention]{color:var(--amber)}
.side-files-hit span{display:grid;gap:1px}
.side-files-hit strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.side-files-hit em{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px;font-style:normal}
.side-files-card{flex:none;display:grid;gap:6px;padding:12px 16px;max-height:45%;overflow:auto;background:var(--control-fill);font-size:12px}
.side-files-card[hidden]{display:none}
.side-files-card p{margin:0;overflow-wrap:anywhere}
.side-files-card-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.side-files-card-error{color:var(--tone-blocked,var(--red))}
.side-files-card-error[hidden]{display:none}
.side-files-card-brief{color:var(--ink);line-height:1.6}
.side-files-card-words{color:var(--muted)}
.side-files-card-actions{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.side-files-card-keep{display:inline-flex;align-items:center;gap:6px;margin-left:auto;color:var(--ink-soft,var(--ink))}
.side-files-card-form{display:grid;gap:8px}
.side-files-card-form label{display:grid;gap:4px;color:var(--ink-soft,var(--ink))}
.side-files-card-form :is(.mw-input,.mw-textarea){width:100%;font-size:13px}
.side-materials-tools{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px;flex:none;padding:6px 12px;border-bottom:1px solid var(--line)}
.side-materials-tools[hidden],.side-materials-held[hidden]{display:none}
.side-materials-menu:popover-open{position:fixed;inset:auto;margin:0}
.side-materials-held{display:inline-flex;align-items:center;gap:2px;min-width:0;max-width:100%;padding-left:8px;border-radius:6px;background:var(--wash,var(--nav-hover));color:var(--ink-soft,var(--ink));font-size:12px}
.side-materials-held>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(pointer:coarse){.side-files :is(.side-files-tool,.side-files-row,.side-files-filter,.side-files-filter input,.mw-btn){min-height:44px;min-width:44px}}
.side-materials-add{margin-left:auto}
.side-materials-problem{flex-basis:100%;margin:2px 0 0;color:var(--tone-blocked,var(--red));font-size:12px}
.side-materials-problem[hidden]{display:none}
.side-materials-passages{position:absolute;z-index:2;top:100%;left:8px;right:8px;max-height:260px;margin:4px 0 0;padding:4px;overflow:auto;list-style:none;border:0;border-radius:8px;background:var(--paper);box-shadow:var(--lift-3);font-size:12px}
.side-materials-passages:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-materials-passages li{padding:6px 8px;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer}
.side-materials-passages li:is([aria-selected="true"],:hover){background:var(--nav-hover)}
.side-files-body .side-materials-text+.side-materials-text{margin-top:0}
.side-materials-more{margin:12px 0 0}
dialog.mw-dialog.knowledge-import{width:min(520px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;padding:20px}
.knowledge-import-form{display:grid;gap:14px}
.knowledge-import-form header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.knowledge-import-form h2{margin:0;font-size:15px;font-weight:var(--weight-title,600)}
.knowledge-import-intro,.knowledge-import-help{margin:0;color:var(--muted);font-size:12px;line-height:1.6}
.knowledge-import-kinds{display:flex;gap:16px;font-size:13px}
.knowledge-import-files,.knowledge-import-online{display:grid;gap:10px}
.knowledge-import-files[hidden],.knowledge-import-online[hidden]{display:none}
.knowledge-import-drop{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:20px 12px;border:1px dashed var(--line);border-radius:10px;color:var(--muted);font-size:13px;text-align:center}
.knowledge-import-drop .mw-btn:focus-within{outline:var(--focus-stroke);outline-offset:2px}
.knowledge-import-drop.is-over{border-color:var(--action,var(--accent));background:var(--nav-hover)}
.knowledge-import-picked{display:grid;gap:2px;max-height:180px;margin:0;padding:0;overflow:auto;list-style:none;font-size:12px}
.knowledge-import-picked li{display:flex;justify-content:space-between;gap:8px;padding:3px 0}
.knowledge-import-picked li span{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.knowledge-import-picked li small{min-width:0;overflow-wrap:anywhere;white-space:pre-line;color:var(--muted)}
.knowledge-import-picked li.is-failed small{color:var(--tone-blocked,var(--red))}
.knowledge-import-picked li.is-done small{color:var(--tone-done,var(--green))}
.knowledge-import-online label{display:grid;min-width:0;gap:6px;font-size:13px}
.knowledge-import-online :is(.mw-select,.mw-input){width:100%;min-width:0}
.knowledge-import-status{margin:0;min-height:1em;white-space:pre-line;overflow-wrap:anywhere;color:var(--muted);font-size:12px}
.knowledge-import-form footer{display:flex;justify-content:flex-end;gap:8px}
@container side-panel (min-width:720px){
 .side-files{grid-template-columns:minmax(220px,300px) minmax(0,1fr)}
 .side-files-browse{border-right:1px solid var(--line)}
 .side-files-browse[hidden]{display:flex}
 [data-side-files-preview]:not([data-returnable]) .side-files-back{display:none}
}
`.replace(/\n\s*/g, "");

export function renderSideHelp(): string {
  return `<div class="mw-help-side" data-side-help tabindex="-1" role="region" aria-label="${uiText("workbench.side-panel-tab.help")}">
    <strong class="mw-help-side__title" data-side-help-title hidden></strong>
    <div class="mw-help-side__ctx" data-side-help-ctx hidden></div>
    <div class="mw-help-side__body" data-side-help-body></div>
  </div>`;
}

export const SIDE_HELP_SCRIPT = readFileSync(new URL("../dist/side-help-client.js", import.meta.url), "utf8");

/** A plugin's declared side view as a tab; `src` is where the Host serves its document. */
export function pluginSideTab(view: { readonly plugin_id: string; readonly view_id: string; readonly title: string; readonly icon?: string | null;
  readonly order?: number; readonly keys?: string; readonly context_binding?: "focused-object" }, src: string): SideTab {
  return {
    key: `${view.plugin_id}/${view.view_id}`, title: view.title, icon: (view.icon ?? "package") as PluginIconName, order: view.order ?? 100,
    ...(view.keys ? { keys: view.keys } : {}), ...(view.context_binding ? { follows: view.plugin_id } : {}), mount: { src },
  };
}

function sideTabs(pluginTabs: readonly SideTab[], views: SideViews): SideTab[] {
  const pages = [...views.projectTools === false ? [] : PROJECT_PAGES.filter(({ page }) => page !== "discussion" || views.discussion !== false), ...views.tasks ? [TASKS_PAGE] : [], MEMORY_PAGE, ACCEPTANCE_PAGE]
    .map(({ page, icon, order, onRequest }): SideTab => ({ key: page, title: uiText.text(PAGE_LABEL[page]), icon, order, ...(onRequest ? { onRequest } : {}), mount: { page } }));
  return [...pages, ...pluginTabs].sort((a, b) => a.order - b.order);
}

const domId = (tab: SideTab) => "page" in tab.mount ? tab.key : `plugin:${tab.key}`;

export function renderSideTools(pluginTabs: readonly SideTab[] = [], views: SideViews = {}): string {
  // The matter owns its contents. Keep the block addressable without offering a button or an overflow-menu entry.
  const tools = sideTabs(pluginTabs, views).filter(entry => entry.key !== "item-contents").map(entry => {
    const id = domId(entry), page = "page" in entry.mount ? entry.mount.page : null;
    const keys = entry.keys ? {
      title: `${entry.title} ${entry.keys.replace("Mod+", "⌘").replace("Shift+", "⇧").replace("Alt+", "⌥")}`,
      "aria-keyshortcuts": entry.keys.replace("Mod+", "Meta+"), "data-side-keys": entry.keys,
    } : {};
    return {
      icon: entry.icon, label: entry.title, attrs: {
        "data-side-tool": id, ...keys, ...(page ? {} : { "data-side-plugin": entry.key }),
        ...(entry.follows ? { "data-side-context-owner": entry.follows, "data-side-context-surface": entry.follows } : {}),
        ...(entry.onRequest ? { "data-side-on-request": "" } : {}), ...(entry.onRequest || entry.follows ? { hidden: true } : {}),
      },
    };
  });
  const more = { icon: "more" as const, label: uiText.text("workbench.side-panel.more-tools"), attrs: { "data-side-more": "", "aria-haspopup": "menu", "aria-expanded": "false", hidden: true } };
  return renderBarTools({ label: uiText.text("workbench.side-panel.tools"), items: [...tools, more] }).replace("<div ", "<div data-side-tools ");
}

export function renderSidePanel(primitives: SidePanelPrimitives, pluginTabs: readonly SideTab[] = [], views: SideViews = {}): string {
  const pages: Record<SidePage, { body: () => string; tools?: () => string; attrs?: Record<string, string>; flush?: boolean }> = {
    acceptance: { body: () => `<div class="work-reqs" data-acceptance-column></div>` },
    "item-contents": { body: () => `<div class="side-item-contents" data-side-item-contents></div>` },
    conversation: { body: () => `<div class="side-parked" data-side-parked data-empty="true"><p class="side-parked-empty mw-empty">${uiText("workbench.work-line.nothing-parked")}</p></div>` },
    help: { body: () => renderSideHelp() },
    memory: { body: () => renderSideMemory() },
    discussion: { body: () => renderDiscussionPane(primitives.icon), tools: () => renderDiscussionTools(primitives.icon), flush: true },
    browser: { body: () => renderSideBrowser(primitives), tools: () => renderSideBrowserTools(primitives), attrs: { "data-side-browser": "" }, flush: true },
    computer: { body: () => renderSideComputer(primitives), tools: renderSideComputerTools, attrs: { "data-side-computer": "" }, flush: true },
    files: { body: () => renderSideFiles(primitives), attrs: { "data-side-files": "" }, flush: true },
    tasks: { body: () => `<div class="side-tasks-list" data-background-tasks-list><p class="side-tasks-empty">${uiText("workbench.attention.loading-background-tasks")}</p></div>` },
  };
  const blocks = sideTabs(pluginTabs, views).map(entry => {
    const id = domId(entry), page = "page" in entry.mount ? pages[entry.mount.page] : null;
    const frame = "src" in entry.mount ? `<iframe title="${primitives.escapeHtml(entry.title)}" data-src="${primitives.escapeHtml(entry.mount.src)}" data-side-frame></iframe>` : "";
    return renderSideBlock({
      id, title: entry.title, switchIcon: entry.icon, closeLabel: uiText.text("common.control.close"), ...(page?.tools ? { tools: page.tools() } : {}), fill: true, flush: !page || page.flush === true,
      body: page ? page.body() : frame, attrs: { hidden: true, ...(id === "item-contents" ? { "data-side-contextual": entry.title } : {}) }, bodyAttrs: { "data-side-body": id, ...page?.attrs },
    });
  });
  return renderSideColumn({ label: uiText.text("workbench.side-panel.right"), blocks, attrs: { id: "side-panel", "data-side-panel": "", hidden: true } });
}

export const SIDE_PANEL_STYLES = String.raw`
html body.immersive-workbench .mw-side-column{position:fixed;z-index:10;top:var(--side-top);right:var(--frame-gap);bottom:var(--side-bottom);width:var(--side-panel-width,320px)}
html body.immersive-workbench .mw-side-column[hidden]{display:none}
/* The column goes the way a block comes into it (side-panel.ts RISE): to the right as it fades, on the short clock. Its blocks are hidden at once, as before; only what is drawn stays for the going. */
@media(width > 760px) and (prefers-reduced-motion:no-preference){
  html body.immersive-workbench .mw-side-column{transition:display var(--dur-hover) allow-discrete}
  html body.immersive-workbench .mw-side-column[hidden]{pointer-events:none}
  html body.immersive-workbench .mw-side-column[hidden]>.mw-side-block{transition:opacity var(--dur-hover) var(--ease-quint),translate var(--dur-hover) var(--ease-quint),display var(--dur-hover) allow-discrete;opacity:0;translate:18px 0}
}
@media(width > 760px){
  body.immersive-workbench[data-side-open=true]>.mw-env-badge{right:calc(var(--side-panel-width,320px) + var(--frame-gap,8px) + 16px)}
}
.mw-side-column .mw-side-block{flex:1 1 0;min-height:0}
.mw-side-column .mw-side-block>header{padding:0 10px;gap:4px;min-height:46px}
.mw-side-column .mw-side-block:not([data-flush])>.mw-side-block__body{padding:4px 16px 20px;overflow-wrap:anywhere}
.mw-side-column [data-side-switch]{display:flex;align-items:center;gap:7px;min-height:var(--compact-h);padding:0 6px;font-size:13px}
.mw-side-column [data-side-switch]:is(:hover,[aria-expanded=true]){background:var(--nav-hover)}
[data-side-switch]>svg{flex:none;width:16px;height:16px;color:var(--ink-soft)}
[data-side-switch]>svg:last-child{width:12px;height:12px;color:var(--muted);margin-inline-start:-3px}
/* The same choices are also used before notifications load their sheet. */
.mw-side-column .notice-menu{position:fixed;inset:auto;margin:0;max-height:calc(100dvh - 60px);overflow:auto}
.mw-side-column .notice-menu__mark[data-empty]{visibility:hidden}
[data-side-label]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(pointer:coarse){.mw-side-column [data-side-switch]{min-height:44px}}
.mw-side-column .mw-side-block[hidden]{display:none}
.mw-side-block__body{position:relative;container:side-panel/inline-size}
[data-side-pane-tab]>[data-work-surface]{position:absolute;inset:0}
.mw-side-block__body>iframe{border:0;display:block;flex:1;width:100%;min-height:0}
.mw-bar-tool{position:relative}
.side-review-copy{display:contents}
.side-review-note{color:var(--ink-soft)}
:is(.side-browser-approval,.side-computer-approval) :is(h2,p,dl,dd){margin:0;overflow-wrap:anywhere}
:is(.side-browser-approval,.side-computer-approval) h2{font-size:15px;font-weight:600;line-height:1.5}
:is(.side-browser-approval,.side-computer-approval) dl{display:grid;grid-template-columns:fit-content(40%) minmax(0,1fr);gap:2px 12px;font-size:12px;line-height:1.65;border-block:1px solid var(--line);padding-block:10px}
:is(.side-browser-approval,.side-computer-approval) dt{color:var(--ink-soft)}
.side-review-answers{display:flex;flex-wrap:wrap;justify-content:flex-start;gap:8px}
.side-review-answers .mw-btn{min-height:var(--compact-h);padding-block:4px}
.side-busy-mark{position:absolute;right:1px;top:1px;width:12px;height:12px}
[data-side-body=discussion]{min-height:0}
${DISCUSSION_STYLES}
.side-tasks-list{display:flex;flex-direction:column;gap:4px;min-height:100%}
:is(.side-tasks-empty,.side-parked-empty,.side-ic-body>.side-ic-empty):only-child{margin:16px 0;text-align:start;padding:0;color:var(--muted);font-size:13px}
[data-side-help]{height:100%}
[data-side-help]>.mw-help-side__title{flex:none;white-space:normal;font-size:15px;padding-top:8px}
[data-side-help]>:is(.mw-help-side__ctx,.mw-help-side__body){padding:10px 0;background:none}
[data-side-help] .mw-help-content{gap:0;line-height:1.75}
[data-side-help] .mw-help-section{padding-block:8px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
[data-side-help] .mw-help-section[data-help-section=what]{color:var(--muted);padding:0 0 12px}
[data-side-help] details>summary{min-height:var(--compact-h);cursor:pointer;display:flex;align-items:center;gap:8px;justify-content:space-between;color:var(--ink);font-weight:var(--weight-control);list-style:none}
[data-side-help] details>summary::-webkit-details-marker{display:none}
[data-side-help] summary::after{content:"";flex:none;width:5px;height:5px;border:solid var(--muted);border-width:0 1px 1px 0;transform:rotate(45deg);margin-inline-end:4px}
[data-side-help] details[open]>summary::after{transform:rotate(225deg)}
[data-side-help] details>div{padding:8px 0}
[data-side-help] .mw-help-content>.mw-btn{align-self:start;margin-top:12px}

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
 /* Talking with others takes the screen, down to the bar: half of one leaves no room for what was said. */
 html body[data-side-open=true].immersive-workbench .mw-side-column:has([data-side-block=discussion]:not([hidden])){top:var(--desktop-titlebar-height,48px);height:auto}
 .mw-side-column .mw-side-block{flex:1 1 auto}
 .side-panel-divider{display:none}
}
@media(prefers-reduced-motion:reduce){.side-panel-divider::after{transition:none}}
`.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n\s*/g, "");

export const SIDE_PANEL_SCRIPT = readFileSync(new URL("./side-arrival.js", import.meta.url), "utf8").trim();

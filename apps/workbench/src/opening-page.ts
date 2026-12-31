import { jsonForScriptText } from "@molis-ai/molis-work-contracts/platform/json";
import { renderButton, renderHelpButton, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderHomeWaiting } from "./home-waiting.js";
import { renderImmersiveHeader, renderWorkbenchBar } from "./immersive-shell.js";

/**
 * A project that is not open yet: its page is sent in two parts. The first is the page's head and this frame, before any plugin starts; the
 * second is the whole page, once they have. The frame is only looked at: it carries none of the names the page's scripts look for, and
 * goes as they start (`shell/initialization.ts`).
 */

/** What the styles of the header and the bar are written against; everything else that starts with `data-` or names an element is the scripts'. */
const STYLED = new Set(["data-work-bar", "data-titlebar-tabs", "data-slot"]);
const looksOnly = (html: string): string => html.replace(/<[a-z][^>]*>/gu, tag =>
  tag.replace(/ (id|for|name|aria-controls|data-[a-z-]+)(?:="[^"]*")?(?=[\s>])/gu, (attribute, name: string) => STYLED.has(name) ? attribute : ""));

export interface OpeningFrame {
  readonly name: string;
  readonly projectId: string;
  /** Whether the project had anything on its line when that was last kept: a project with nothing opens on its input, not on rows. */
  readonly rows: boolean;
  readonly bar: Parameters<typeof renderWorkbenchBar>[1];
  readonly sprite: string;
}

/** A tab other than the home may have been in front, which only this browser knows: then the frame says nothing of what the page holds. */
const LEAVE_HOME = `(function(id){try{var key="molis-work-tab-workspace:"+id,saved=JSON.parse(localStorage.getItem(key)||"null"),panes=saved&&saved.panes||[],entry=performance.getEntriesByType("navigation")[0];
var kept=entry&&entry.type!=="navigate"||panes.some(function(pane){return pane.tabs.some(function(tab){return tab.kind==="item"})});
if(localStorage.getItem(key+":active-item")||saved&&kept&&(saved.exclusive||panes.length!==1||panes[0].activeTabId||panes[0].viewPlugin))document.querySelectorAll("[data-opening] .tab-item,[data-opening] .opening-home").forEach(function(part){part.remove()})}catch(error){}})`;

export function renderOpeningFrame(primitives: { readonly escapeHtml: (value: unknown) => string; readonly icon: (name: PluginIconName) => string }, frame: OpeningFrame): string {
  const { escapeHtml: e, icon } = primitives, home = uiText("workbench.project-home.project-home");
  const tab = `<div class="tab-scroll"><div class="tab-item tab-home is-active"><button class="tab-item-trigger" type="button">${icon("home").replace("<svg", '<svg class="tab-item-icon"')}<span class="tab-item-name">${home}</span></button></div></div>`;
  const page = `<div class="tab-pane-body opening-home"><section class="immersive-home"><div class="home-scroll mw-first-page"><div class="mw-first-page__grid"><div class="mw-first-page__column">
    <div class="mw-first-page__meta"><span>${home}</span><span class="mw-first-page__grow"></span><div class="home-page-actions">${
      renderButton({ label: uiText.text("workbench.home.layout.adjust"), variant: "ghost", size: "sm", icon: "tune" })}${
      renderButton({ label: uiText.text("workbench.home.refresh"), variant: "ghost", size: "sm", icon: "refresh", iconOnly: true })}${
      renderHelpButton({ topic: "workbench-home", label: uiText.text("common.help.title"), size: "sm" })}</div></div>
    <h1>${e(frame.name)}</h1>${frame.rows ? renderHomeWaiting() : ""}</div></div></div></section></div>`;
  return `<div class="opening" data-opening inert>${frame.sprite}<div class="app"><main class="immersive-workspace" aria-hidden="true">${
    looksOnly(renderImmersiveHeader().replace("</nav>", `${tab}</nav>`) + page + renderWorkbenchBar(primitives, frame.bar))}</main></div></div>
  <p class="mw-sr-only" role="status" data-opening-said>${uiText("workbench.opening.said", { name: frame.name })}</p>
  <script>${LEAVE_HOME}(${jsonForScriptText(frame.projectId)})</script>`;
}

/** What the page's own beginning carries is known only now: the second part says it to the document the first one began. */
export function renderOpened(attributes: Readonly<Record<string, string | boolean | null | undefined>>, eventCursor: string | undefined): string {
  return `<script>(function(attributes,cursor){for(var name in attributes){var value=attributes[name];if(value===null||value===false)document.body.removeAttribute(name);else document.body.setAttribute(name,value===true?"":value)}
if(cursor){var meta=document.createElement("meta");meta.name="molis-work-event-cursor";meta.content=cursor;document.head.append(meta)}})(${
    jsonForScriptText(Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, value ?? null])))},${jsonForScriptText(eventCursor ?? null)})</script>`;
}

/** The page is all there: the frame goes behind it in the document, so whatever a script looks for is the page's. */
export const OPENING_BEHIND = `<script>(function(frame){if(frame){frame.dataset.opening="behind";document.body.append(frame)}})(document.querySelector("[data-opening]"))</script>`;

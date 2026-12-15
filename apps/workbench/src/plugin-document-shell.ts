import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, renderIconSprite, STATE_RING_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-design-system";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { CONTROL_CLIENT_SCRIPT } from "./scripts/control.js";
import { renderLanguageHead } from "./language-resource.js";
import { ACCOUNT_REGISTRATION_BODY } from "./document-shell.js";
import { appearanceHead, type WorkbenchAppearance } from "./appearance-document.js";
import { renderPluginFrameSurface } from "./plugin-frame.js";
import { sideViewPlaceKey } from "./side-view-document.js";

import { pluginFrameDeclarations, type ClientDirectoryEntry } from "./plugin-directory.js";

/** Trusted carrier for a standalone embedded view. Its HTML is inert until the common opaque frame mounts it. */
export function renderPluginDocumentShell(input: {
  plugin_id: string; side_view_id?: string; title: string; html: string; lang: string; project_id: string; route_prefix: string;
  page: Record<string, unknown>; control_token: string; authorization: { page_id: string; storage_scope: string };
  ui?: Pick<ClientDirectoryEntry, "search_row" | "record_row" | "style_features" | "page_routes">;
  accountRegistration?: boolean;
  appearance?: WorkbenchAppearance;
}): string {
  const literal = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const placeKey = input.side_view_id ? sideViewPlaceKey(input.plugin_id, input.side_view_id) : `document:${input.plugin_id}`;
  const pack = { ...pluginFrameDeclarations(input.ui), id: input.plugin_id, plugin_id: input.plugin_id, placeKey, bundle: input.plugin_id, assets: [], authorization: input.authorization };
  return '<!doctype html><html lang="' + escapeHtml(input.lang) + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="molis-work-page-session" content="' + escapeHtml(input.control_token) + '"><title>' + escapeHtml(input.title) + '</title>' + renderLanguageHead(input.lang)
    + '<script>' + THEME_BOOTSTRAP_SCRIPT + '</script><link rel="stylesheet" href="/assets/molis-work-workbench.css">' + appearanceHead(input.appearance)
    + '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}[data-work-surface]{position:relative;display:block;width:100%;height:100%}.icon-sprite{position:absolute;width:0;height:0;overflow:hidden}</style></head><body' + (input.accountRegistration ? ACCOUNT_REGISTRATION_BODY : '') + '>'
    + renderIconSprite() + renderPluginFrameSurface(input.html, input.plugin_id, input.title, false)
    + '<script>' + CONTROL_CLIENT_SCRIPT + MICRO_INTERACTION_CLIENT_SCRIPT + COPY_FEEDBACK_CLIENT_SCRIPT + FEEDBACK_CLIENT_SCRIPT + CRAFT_FINISH_CLIENT_SCRIPT + REFLOW_CLIENT_SCRIPT + STATE_RING_CLIENT_SCRIPT + '</script><script src="/assets/molis-work-plugin-frame.js"></script><script>'
    + 'const root=document.querySelector("[data-work-surface]"),holder=frameElement;'
    + 'const owned=holder?.parentElement?.dataset.installedPlugin===' + literal(input.plugin_id) + ',position=()=>owned?parent.molisWorkbenchPositionFrom?.(holder):null;'
    + 'const mounted=molisPluginFrames.mount(root,{translate:s=>s,positionNavigationFrom:()=>position()?.navigationFrom(),positionChanged:()=>position()?.changed(),mountPluginClient:(' + UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT + ')(),'
    + 'projectId:()=>'+ literal(input.project_id) + ',route:path=>' + literal(input.route_prefix) + '+path,page:()=>('+literal(input.page)+')},'+literal(pack)+')'
    + '.catch(error=>{const note=document.createElement("p");note.setAttribute("role","alert");note.textContent=error.message;document.body.append(note);return null;});'
    // Only the owning shell can select a panel, and only in this same carrier's still-current opaque frame.
    + 'if(holder?.parentElement?.dataset.installedPlugin===' + literal(input.plugin_id) + ')window.addEventListener("message",event=>{'
    + 'if(event.source!==parent||event.origin!==location.origin||event.data?.type!=="workbench-view"||event.data.intent!=="open")return;'
    + 'const {panel,itemId}=event.data,text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max;'
    + 'const detail=text(panel,100)&&itemId===undefined?{panel}:text(itemId,1000)&&panel===undefined?{itemId}:null;if(!detail)return;'
    + 'void mounted.then(value=>{if(value?.scope.alive&&root.isConnected&&holder===frameElement&&holder.isConnected&&!holder.closest("[hidden]"))root.dispatchEvent(new CustomEvent("molis-work:select-item",{detail:{...detail,intent:"open"}}));});});'
    + '</script></body></html>';
}

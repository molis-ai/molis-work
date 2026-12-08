import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sanitizePluginFrameStyleFeatures, sanitizeUiRecordRow, type TextArgs, type TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import { SIDE_PAGE_SCRIPT, sideViewBridgeScript } from "./side-view-document.js";
import { renderPluginFrameSurface } from "./plugin-frame.js";
import { t as uiText, escapeHtml, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, DEVICE_PREFERENCES_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, renderIconSprite, ROVING_FOCUS_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, TIP_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT, type DirectoryViewToolbarAction } from "@molis-ai/molis-work-ui-host";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { renderWorkbenchDocument } from "./document-shell.js";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOME_MODEL_SETTINGS_CLIENT_SCRIPT } from "./scripts/home-model-settings.js";
import { homeToolKeysScript } from "./home-plugin-navigation.js";
import { PLACEMENT_FACTORY_SCRIPT } from "./scripts/client/placement.js";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { WorkbenchRendererPorts } from "./renderer.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance } from "./appearance-document.js";
import { renderAppearanceNotice } from "./settings-appearance.js";
import { scriptJson } from "./plugin-directory.js";


function resolveToolbarLabel(label: string | TextRef, fallback: string, readText: WorkbenchRendererPorts["locale"]["readText"]): string {
  if (typeof label === "string") return label;
  if ("literal" in label && label.literal !== undefined) return label.literal;
  const keyed = label as Extract<TextRef, { readonly key: string }>;
  const args: TextArgs | undefined = keyed.args?.length
    ? Object.fromEntries(keyed.args.map(arg => [
      arg.name,
      arg.kind === "text"
        ? arg.text
        : arg.kind === "number"
          ? { kind: "number" as const, number: arg.number, ...(arg.style ? { style: arg.style } : {}) }
          : { kind: "date" as const, at: arg.at, style: arg.style, ...(arg.time_zone ? { time_zone: arg.time_zone } : {}) },
    ]))
    : undefined;
  try {
    const resolved = readText(keyed.key, args);
    return resolved && resolved !== UI_TEXT_UNAVAILABLE ? resolved : (keyed.fallback ?? fallback);
  } catch {
    return keyed.fallback ?? fallback;
  }
}

/** A Home plugin can be opened before any project exists. The same contribution and client also mount in Workbench. */
export function renderHomePluginPage(entry: Pick<PluginRegistration, "project_plugin_id"> & { readonly manifest: Pick<PluginManifest, "name" | "plugin_uuid"> & { readonly ui?: Pick<PluginManifest["ui"], "search_row" | "record_row" | "style_features"> & { readonly views?: PluginManifest["ui"]["views"] } } }, html: string | null, message: string | null, controlToken: string,
  locale: Pick<WorkbenchRendererPorts["locale"], "readText" | "htmlLang"> & Pick<WorkbenchRendererPorts, "accountRegistration"> & { appearance?: WorkbenchAppearance }, retry = false, side = false, project?: { project_id: string; display_name?: string }, frame?: string, lifecycle = true): string {
  const { htmlLang, appearance } = locale;
  const name = escapeHtml(entry.manifest.name), id = entry.project_plugin_id;
  // A page drawn by a document of its own (an installed package's) is framed whole; any other is the plugin's HTML in the common opaque frame.
  const live = Boolean(frame || html);
  const client = pluginSurfaceClients().find(item => item.id === id);
  const route = project ? `/projects/${encodeURIComponent(project.project_id)}` : "";
  const sanitizedSearchRow = sanitizeUiRecordRow(entry.manifest.ui?.search_row);
  const sanitizedRecordRow = sanitizeUiRecordRow(entry.manifest.ui?.record_row);
  const searchRow = sanitizedSearchRow ? { selector: sanitizedSearchRow.selector, idDataset: sanitizedSearchRow.id_dataset } : client?.searchRow;
  const recordRow = sanitizedRecordRow ? { selector: sanitizedRecordRow.selector, idDataset: sanitizedRecordRow.id_dataset } : client?.recordRow;
  const styleFeatures = !client ? sanitizePluginFrameStyleFeatures(entry.manifest.ui?.style_features) : undefined;
  const openingView = entry.manifest.ui?.views?.find(view => view.slot === "stage") ?? entry.manifest.ui?.views?.find(view => view.slot === "navigator");
  const toolbarActions: DirectoryViewToolbarAction[] | undefined = openingView?.toolbar_actions?.length
    ? openingView.toolbar_actions.map(action => ({
      id: action.id,
      label_text: resolveToolbarLabel(action.label_text, action.id, locale.readText),
      ...(typeof action.icon === "string" ? { icon: action.icon } : {}),
      ...(action.action_id ? { action_id: action.action_id } : {}),
      ...(action.event ? { event: action.event } : {}),
    }))
    : undefined;
  const homeConfig = {
    route,
    side: Boolean(side),
    projectId: project?.project_id ?? "",
    projectTitle: project?.display_name ?? "",
    pack: {
      id,
      plugin_id: entry.manifest.plugin_uuid,
      bundle: client?.bundle ?? id,
      assets: client?.assets ?? [],
      ...(searchRow !== undefined ? { searchRow } : {}),
      ...(recordRow !== undefined ? { recordRow } : {}),
      ...(styleFeatures?.length ? { styleFeatures } : {}),
      ...(toolbarActions?.length ? { toolbarActions } : {}),
    },
    lifecycleRoute: `${pluginRouteBase(entry.manifest.plugin_uuid)}/`,
  };
  return renderWorkbenchDocument({ lang: htmlLang(), title: `${entry.manifest.name} · Molis Work`,
    body_attributes: { class: "immersive-workbench home-plugin-page", "data-home-side": side ? "true" : null, "data-side-view": side ? id : null, "data-project-id": project?.project_id ?? null, "data-route-prefix": route, ...(locale.accountRegistration ? {inert:true,'data-account-registering':true}:{}) },
    head_html: `<meta name="molis-work-page-session" content="${escapeHtml(controlToken)}">
    <script>${THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(appearance)}<style>
    .home-plugin-page{height:100dvh;display:flex;flex-direction:column;background:var(--desk);color:var(--ink)}
    .home-plugin-page>header{display:flex;align-items:center;gap:16px;padding:12px 24px;flex:none}.home-plugin-page>header>strong{flex:1}
    html[data-native-desktop="true"] .home-plugin-page>header{padding-left:88px}
    .home-plugin-main{position:relative;flex:1;min-height:0;display:flex;margin:0 8px 8px;background:var(--paper);border-radius:12px;box-shadow:var(--sheet-shadow,var(--surface-shadow)),inset 0 1px 0 var(--edge-highlight,transparent);overflow:hidden}
    .home-plugin-main>.plugin-stage-shell{position:relative;flex:1;min-width:0;height:100%;--tree-width:320px}
    [data-home-side] .home-plugin-main{margin:0;border-radius:0}
    body.home-plugin-page dialog.home-model-settings{width:min(960px,calc(100vw - 32px));max-height:calc(100dvh - 32px)}
    .home-model-settings .mw-dialog__shell{max-height:calc(100dvh - 36px)}
    .home-model-settings .mw-form__header{display:flex;align-items:center;justify-content:space-between;gap:16px}
    .home-model-settings .mw-form__body{overflow:auto;min-height:0}
    .home-model-settings .settings-heading-title{display:none}
    body.home-plugin-page .home-model-settings select{background-repeat:no-repeat;background-position:right 8px center;background-size:14px 14px}
    </style>`, body_html: `${renderIconSprite()}
    ${side && live ? "" : `<header>${side ? "" : `<a class="mw-btn mw-btn--ghost" href="/">${escapeHtml(uiText.text("workbench.home-plugin-page.back-personal-space-projects"))}</a>`}<strong>${name}</strong>
      ${lifecycle ? `<button class="mw-btn mw-btn--ghost" type="button" data-home-lifecycle="${retry ? "retry" : live ? "disable" : "enable"}">${escapeHtml(uiText.text(retry ? "workbench.home-plugin-page.retry-startup" : live ? "workbench.home-plugin-page.disable-plugin" : "workbench.home-plugin-page.enable-plugin"))}</button>` : ""}</header>`}
    <main class="home-plugin-main" data-side-view-root>${frame ? `<iframe src="${escapeHtml(frame)}" title="${name}" style="display:block;flex:1;min-width:0;height:100%;border:0;background:var(--paper)"></iframe>` : html ? renderPluginFrameSurface(html, id, entry.manifest.name, false) : `<div class="mw-empty" role="alert"><h1 data-mw-state="${retry ? "unavailable" : "disabled"}">${name} ${escapeHtml(uiText.text("workbench.home-plugin-page.unavailable"))}</h1>${message === null ? `<p>${uiText("workbench.home-plugin-page.plugin-disabled")}</p>` : `<p translate="no">${escapeHtml(message)}</p>`}</div>`}</main>
    <p role="status" data-home-status hidden></p>
    <dialog class="mw-dialog home-model-settings" data-home-model-settings aria-labelledby="home-model-title">
      <div class="mw-dialog__shell mw-form"><header class="mw-form__header"><h2 id="home-model-title">${escapeHtml(uiText.text("workbench.home-plugin-page.models"))}</h2><button class="mw-btn mw-btn--ghost" type="button" data-home-model-back hidden>${escapeHtml(uiText.text("workbench.home-plugin-page.back-model-settings"))}</button><button class="mw-btn mw-btn--ghost" type="button" data-home-model-close autofocus>${escapeHtml(uiText.text("common.control.close"))}</button></header>
        <div class="mw-form__body"><p role="status" data-home-model-status></p><button class="mw-btn mw-btn--secondary" type="button" data-home-model-retry hidden>${escapeHtml(uiText.text("common.control.retry"))}</button><div data-home-model-content></div></div>
      </div>
    </dialog>${renderAppearanceNotice(appearance)}
    <script type="application/json" data-home-plugin-config>${scriptJson(homeConfig)}</script><script>${UI_REQUEST_CLIENT_SCRIPT}${appearance ? DEVICE_PREFERENCES_CLIENT_SCRIPT : ""}</script>${appearanceClientTag(appearance)}<script src="/assets/molis-work-plugin-frame.js"></script><script>
    const __homeCfg = JSON.parse(document.querySelector('script[data-home-plugin-config]')?.textContent || '{}');
    ${`if(window===top) globalThis.molisPlacement = (${PLACEMENT_FACTORY_SCRIPT})({translate:globalThis.t.text,route:path=>__homeCfg.route+path,headers:()=>molisWorkControlHeaders(),projectTitle:__homeCfg.projectTitle,openItem:(plugin,id)=>location.assign((${objectLinkAt.toString()})(__homeCfg.route,{surface:plugin,id})),openPluginRecord:(plugin,id)=>location.assign((${objectLinkAt.toString()})(__homeCfg.route,{surface:plugin,id}))});`}
    const homeNote=error=>{const note=document.querySelector('[data-home-status]');molisWorkRequest.show(note,error);note.hidden=false;};
    const homeFrameHost={side:__homeCfg.side,mountPluginClient:(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})(),route:path=>__homeCfg.route+path,projectId:()=>__homeCfg.projectId,projectTitle:()=>__homeCfg.projectTitle${side ? `,page:(${SIDE_PAGE_SCRIPT}),status:status=>parent.postMessage({type:'molis:side-status',status},location.origin)` : ""}};
    let homeMounted=null;
    const mountHome=()=>{const root=document.querySelector('[data-deferred-surface]');homeMounted=root?molisPluginFrames.mount(root,homeFrameHost,__homeCfg.pack):null;homeMounted?.catch(homeNote);};
    // Turning the plugin on or off (or starting it again) changes what this page shows: its view, or why it is not there. The page the
    // Host draws now is read and its header and main area take their place here; the old view is closed first (no page reload).
    const followHome=async()=>{
      const next=new DOMParser().parseFromString(await molisWorkRequest(location.pathname+location.search,{as:'text',headers:{Accept:'text/html'}}),'text/html');
      (await homeMounted?.catch(()=>null))?.scope.dispose();homeMounted=null;
      const main=document.querySelector('main.home-plugin-main'),theirMain=next.querySelector('main.home-plugin-main');
      const head=document.querySelector('body > header'),theirHead=next.querySelector('body > header');
      if(head&&!theirHead)head.remove();else if(theirHead){const node=document.importNode(theirHead,true);if(head)head.replaceWith(node);else main?.before(node);}
      if(main&&theirMain)main.replaceWith(document.importNode(theirMain,true));
      document.querySelector('[data-home-status]').hidden=true;
      bindLifecycle();mountHome();
    };
    const bindLifecycle=()=>document.querySelector('[data-home-lifecycle]')?.addEventListener('click',async(event)=>{
      const button=event.currentTarget;button.disabled=true;
      try{await molisWorkRequest(__homeCfg.lifecycleRoute+button.dataset.homeLifecycle,{body:{},fallback:globalThis.t.text("workbench.home-plugin-page.couldn-t-change-plugin-state")});await followHome();
      }catch(error){homeNote(error);button.disabled=false;}
    });
    mountHome();bindLifecycle();${MICRO_INTERACTION_CLIENT_SCRIPT}${COPY_FEEDBACK_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${CRAFT_FINISH_CLIENT_SCRIPT}${REFLOW_CLIENT_SCRIPT}${SCROLL_FOLLOW_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${SELECT_MENU_CLIENT_SCRIPT}${MEDIA_ZOOM_CLIENT_SCRIPT}${DROP_ZONE_CLIENT_SCRIPT}${OVERFLOW_FADE_CLIENT_SCRIPT}${FIELD_FIT_CLIENT_SCRIPT}${ROVING_FOCUS_CLIENT_SCRIPT}${FLOATING_DETAILS_CLIENT_SCRIPT}${TIP_CLIENT_SCRIPT}${HOME_MODEL_SETTINGS_CLIENT_SCRIPT}
    ${side ? sideViewBridgeScript(route) : ""}${homeToolKeysScript()}${side ? `addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open],:popover-open'))parent.postMessage({type:'molis:side-close'},location.origin);});` : ""}</script>` });
}

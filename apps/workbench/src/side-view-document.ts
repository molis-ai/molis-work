import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginFrameSurface } from "./plugin-frame.js";
import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, DEVICE_PREFERENCES_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { renderWorkbenchDocument, WORKBENCH_UI_SLOTS } from "./document-shell.js";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import { pluginDirectoryFor, sideEntries } from "./plugin-catalog.js";
import { createWorkbenchUiHost } from "./ui-composition.js";
import { SIDE_LINKS_SCRIPT } from "./side-panel.js";
import { homeToolKeysScript } from "./home-plugin-navigation.js";
import { PANE_MESSAGES_SCRIPT, SIDE_FORWARD_SCRIPT } from "./scripts/client/pane-messages.js";
import { CONTEXT_PANE_FACTORY_SCRIPT } from "./scripts/client/context-actions.js";
import { knowledgeClientTag } from "./settings-knowledge.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance } from "./appearance-document.js";
import { renderAppearanceNotice } from "./settings-appearance.js";
import { pluginFrameDeclarations, scriptJson, type PluginDirectory } from "./plugin-directory.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientMount } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInstalledPluginBody } from "./installed-plugin/client-asset.js";


/**
 * Where the person is beside this side view, read from the shell around it: the place the work area names and the
 * project. A report for the record ("written on …"), never proof of what was on screen. Every side view hands it to its plugin; the
 * plugin's `status` goes to the side tab as `molis:side-status`, which the panel takes only from its own frame (side-panel.ts).
 */
export const SIDE_PAGE_SCRIPT = String.raw`() => {
  const top = window.top; if (top === window) return null;
  const doc = top.document, place = doc.querySelector('[data-plugin-picker-current] .is-focused') || doc.querySelector('[data-plugin-picker-current]');
  const name = doc.body.dataset.arrival ? globalThis.t.text("workbench.home-plugin-page.home") : (place?.textContent || doc.title.replace(/ · Molis Work$/, '')).trim();
  return { url: (top.location.pathname + top.location.search).slice(0, 500),
    title: [name, doc.querySelector('.navigator-project-selector strong')?.textContent.trim()].filter(Boolean).join(' · ').slice(0, 200) || null };
}`;

/**
 * One plugin tab of the side panel (specs/archive/side-panel D13): the Host serves the declared `side` view in its own
 * document, which the panel loads in a same-origin frame. The plugin supplies the contribution, its stylesheet and
 * client factory, exactly as for its other views; where the tab sits and how wide it is stay the Host's.
 * The model a side contribution receives is only where it is: `{ project_id, route_prefix, view_id }`.
 */
export interface SideViewModel {
  readonly project_id: string;
  readonly route_prefix: string;
  readonly view_id: string;
  /** The same text primitives every other Workbench surface hands a contribution. */
  readonly primitives: { escape(value: unknown): string; text(value: string, values?: Record<string, string | number>): string };
}

export interface SideViewDocumentInput {
  readonly accountRegistration?: boolean;
  readonly projectPluginId: string;
  readonly viewId: string;
  readonly projectId: string;
  readonly routePrefix: string;
  readonly enabled: readonly ProjectPluginId[];
  readonly directory?: PluginDirectory;
  readonly resolve?: (view: ReturnType<typeof sideEntries>[number], model: SideViewModel) =>
    { mount: UiClientMount; projection?: string; producer?: string; html?: string } | undefined;
  readonly lang: string;
  readonly headHtml: string;
  readonly themeBootstrapScript: string;
  readonly translate: (value: string, values?: Record<string, string | number>) => string;
  readonly appearance?: WorkbenchAppearance;
}

const uiHost = createWorkbenchUiHost();

export function sideViewPlaceKey(plugin: string, view: string): string {
  return `side:${plugin}/${view}`;
}

export function renderSideViewDocument(input: SideViewDocumentInput): string | null {
  const directory = pluginDirectoryFor(input.directory);
  const view = sideEntries(input.enabled, directory).find(entry => entry.plugin_id === input.projectPluginId && entry.view_id === input.viewId);
  if (!view) return renderSideEnableDocument(input, directory);
  const model: SideViewModel = { project_id: input.projectId, route_prefix: input.routePrefix, view_id: view.view_id, primitives: { escape: escapeHtml, text: input.translate } };
  const source = input.resolve?.(view, model);
  if (input.resolve && !source) return null;
  const registered = pluginSurfaceClients().find(entry => entry.plugin_id === view.plugin_id);
  const surfaceClient = source?.projection
    ? { id: view.plugin_id, view_id: view.view_id, plugin_id: view.plugin_id, bundle: view.plugin_id, assets: [], projection: source.projection }
    : registered && { id: registered.id, view_id: view.view_id, plugin_id: registered.plugin_id, bundle: registered.bundle, assets: registered.assets };
  if (!surfaceClient) return null;
  let html = source?.html ?? renderInstalledPluginBody(view.plugin_id);
  if (!input.resolve) {
    // The standalone workbench preview has no running partition.
    const descriptor = uiHost.list().find(item => item.contribution_id === view.contribution_id && item.plugin_id === view.plugin_id);
    const surface = descriptor?.surfaces?.find(item => item.target_slot_id === WORKBENCH_UI_SLOTS.side.slot_id);
    if (!surface) return null;
    html = uiHost.mount({ slot: WORKBENCH_UI_SLOTS.side, contribution: { contribution_id: view.contribution_id, surface: surface.surface_id, model } }).html;
  }
  const framed = renderPluginFrameSurface(html, view.plugin_id, view.title, false, false, surfaceClient.bundle, source?.mount,
    view.plugin_id, source?.producer, Boolean(source && !source.projection), source?.projection ? { owner: view.plugin_id, page: source.projection } : undefined);
  const sideConfig = { routePrefix: input.routePrefix, projectId: input.projectId, surfaceClient: { ...pluginFrameDeclarations(directory.find(entry => entry.plugin_id === view.plugin_id)?.ui), ...surfaceClient,
    placeKey: sideViewPlaceKey(view.plugin_id, view.view_id) } };
  const client = `const __sideCfg = JSON.parse(document.querySelector('script[data-side-view-config]')?.textContent || '{}');
      // The view's frame; when it cannot open, the reason and 「重试」 stand in its place, and 「重试」 opens the frame again here.
      const sideRoot=document.querySelector('[data-side-view-root]'), sideSurface=document.querySelector('[data-deferred-surface]');
      const mountSide=()=>{
        sideRoot.querySelector('[data-side-view-failure]')?.remove();sideSurface.hidden=false;sideRoot.inert=true;sideRoot.setAttribute('aria-busy','true');
        void molisPluginFrames.mount(sideSurface, {mountPluginClient, projectId:()=>__sideCfg.projectId, projectTitle:()=>"", route:path=>__sideCfg.routePrefix+path, side:true, page:(${SIDE_PAGE_SCRIPT}), status:status=>parent.postMessage({type:'molis:side-status',status},location.origin), openItem:(plugin,itemId,title)=>parent.postMessage({type:'molis:side-main-open', plugin, itemId, title, from:__sideCfg.surfaceClient.id}, location.origin)}, __sideCfg.surfaceClient).then(()=>{if(sideRoot.isConnected){sideRoot.inert=false;sideRoot.removeAttribute('aria-busy');}}).catch(error=>{if(!sideRoot.isConnected)return;sideRoot.inert=false;sideRoot.removeAttribute('aria-busy');sideSurface.hidden=true;const failure=document.createElement('div');failure.className='mw-empty mw-empty--error';failure.setAttribute('role','alert');failure.dataset.sideViewFailure='';const words=document.createElement('p');molisWorkRequest.show(words,error);const retry=document.createElement('button');retry.type='button';retry.className='mw-btn mw-btn--secondary';retry.textContent=globalThis.t.text("common.control.retry");retry.addEventListener('click',mountSide);failure.append(words,retry);sideRoot.append(failure);});
      };
      mountSide();`;
  return renderWorkbenchDocument({
    lang: input.lang,
    title: `${view.title} · Molis Work`,
    // The workbench's own stylesheet (cached with the page), so a plugin's view looks here as it does on the stage.
    head_html: `<script>${input.themeBootstrapScript}</script>${input.headHtml}<link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(input.appearance)}<style>${SIDE_VIEW_STYLES}</style>`,
    body_attributes: { "data-project-id": input.projectId, "data-route-prefix": input.routePrefix, "data-side-view": `${input.projectPluginId}/${view.view_id}`, ...(input.accountRegistration ? {inert:true,'data-account-registering':true}:{}) },
    body_html: `${renderIconSprite()}<main class="side-view" data-side-view-root inert aria-busy="true">${framed}</main>${renderAppearanceNotice(input.appearance)}
    <script type="application/json" data-side-view-config>${scriptJson(sideConfig)}</script>
    <script src="/assets/molis-work-plugin-frame.js"></script>
    <script>${MICRO_INTERACTION_CLIENT_SCRIPT}
${OVERFLOW_FADE_CLIENT_SCRIPT}
${COPY_FEEDBACK_CLIENT_SCRIPT}
${SCROLL_FOLLOW_CLIENT_SCRIPT}
${DROP_ZONE_CLIENT_SCRIPT}
${FIELD_FIT_CLIENT_SCRIPT}
${ROVING_FOCUS_CLIENT_SCRIPT}
${FLOATING_DETAILS_CLIENT_SCRIPT}
${TIP_CLIENT_SCRIPT}
${STATE_RING_CLIENT_SCRIPT}
${SELECT_MENU_CLIENT_SCRIPT}
${MEDIA_ZOOM_CLIENT_SCRIPT}
${CRAFT_FINISH_CLIENT_SCRIPT}
${REFLOW_CLIENT_SCRIPT}
${FEEDBACK_CLIENT_SCRIPT}
</script>
    <script>${UI_REQUEST_CLIENT_SCRIPT}${input.appearance ? DEVICE_PREFERENCES_CLIENT_SCRIPT : ""}</script>${appearanceClientTag(input.appearance)}
    <script>${SIDE_LINKS_SCRIPT}${homeToolKeysScript()}
      // This document is the view's host: the work surface a plugin reuses here waits, hidden, for its host to show it
      // (the workbench's surface manager does that on the stage), and its client only starts once it is visible.
      for (const surface of document.querySelectorAll('[data-side-view-root] > [data-work-surface][hidden]')) surface.hidden = false;
      const mountPluginClient = (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})();
      ${client}
      ${sideViewBridgeScript(input.routePrefix)}
    </script>${knowledgeClientTag()}`,
  });
}

/**
 * A chord-summoned partition plugin (`ui.views[].keys`, e.g. Issues) the personal space has not enabled yet: its tab offers to enable it
 * there in one step, then shows the view (R14, batch 108). The enabling is the market's request, so the person's own catalog decides.
 * This document only stands in for the view's address until then; once enabled, the tab opens the address again and gets the view's
 * own document (a navigation, not a refresh of this one).
 */
function renderSideEnableDocument(input: SideViewDocumentInput, directory: PluginDirectory): string | null {
  if (input.projectId !== PERSONAL_SPACE_PROJECT_ID) return null;
  // A built-in that has never been enabled here has no running directory entry yet.
  const entry = directory.find(entry => entry.plugin_id === input.projectPluginId)
    ?? pluginDirectoryFor().find(entry => entry.plugin_id === input.projectPluginId);
  if (!entry || input.enabled.includes(entry.plugin_id)
    || !entry.ui.views.some(view => view.slot === "side" && view.view_id === input.viewId && view.keys)) return null;
  const view = sideEntries([entry.plugin_id], [entry]).find(side => side.view_id === input.viewId);
  if (!view) return null;
  const id = scriptJson(entry.plugin_id), space = scriptJson(PERSONAL_SPACE_PROJECT_ID);
  return renderWorkbenchDocument({
    lang: input.lang,
    title: `${view.title} · Molis Work`,
    head_html: `<script>${input.themeBootstrapScript}</script>${input.headHtml}<link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(input.appearance)}<style>${SIDE_VIEW_STYLES}${SIDE_ENABLE_STYLES}</style>`,
    body_attributes: { "data-project-id": input.projectId, "data-route-prefix": input.routePrefix, "data-side-view": `${input.projectPluginId}/${input.viewId}`, "data-side-enable": entry.plugin_id },
    body_html: `${renderIconSprite()}<main class="side-view side-enable" data-side-view-root><p>${escapeHtml(input.translate("workbench.side-view.enable-personal", { name: view.title }))}</p>
      <div class="side-enable-actions"><button class="mw-btn mw-btn--primary" type="button" data-side-enable-confirm>${escapeHtml(input.translate("workbench.side-view.enable-confirm"))}</button></div>
      <p class="side-enable-error" role="alert" data-side-enable-error hidden></p></main>
    <script>${UI_REQUEST_CLIENT_SCRIPT}</script>
    <script>${homeToolKeysScript()}
      {
        const button = document.querySelector('[data-side-enable-confirm]'), problem = document.querySelector('[data-side-enable-error]');
        button.addEventListener('click', async () => {
          button.disabled = true; problem.hidden = true;
          try {
            const { projects } = await molisWorkRequest('/api/settings/project-plugins');
            const revision = projects.find(project => project.project_id === ${space})?.revision;
            await molisWorkRequest('/api/settings/projects/' + encodeURIComponent(${space}) + '/plugins', { method: 'POST', body: { plugin_id: ${id}, expected_revision: revision },
              fallback: globalThis.t.text("workbench.plugin-membership.could-not-add-plugin") });
            location.replace(location.pathname + location.search);
          } catch (error) {
            problem.textContent = molisWorkRequest.text(error, globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"));
            problem.hidden = false; button.disabled = false;
          }
        });
        addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) parent.postMessage({ type: 'molis:side-close' }, location.origin); });
      }
    </script>`,
  });
}

const SIDE_ENABLE_STYLES = `
.side-enable{flex-direction:column;gap:12px;padding:16px;color:var(--ink-soft)}.side-enable>p{margin:0}
.side-enable-actions{display:flex;gap:8px}.side-enable-error{color:var(--red)}
`;

const SIDE_VIEW_STYLES = `
html,body{margin:0;min-height:100%;background:var(--paper);color:var(--ink)}
.icon-sprite{position:absolute;width:0;height:0;overflow:hidden}
.side-view{box-sizing:border-box;height:100dvh;display:flex;font-size:13px;line-height:1.6}.side-view>[data-work-surface]{position:relative;display:flex;flex:1;min-width:0}
`;

/** The same parent protocol serves Runtime Home views and project side views. */
export function sideViewBridgeScript(_routePrefix: string): string {
  return `      // This document and the side panel around it (S-30, the same checks as a split pane): the page events the view may
      // hand up (SIDE_FORWARD_SCRIPT) go to the page; an item the panel was asked to open here comes down as
      // molis:side-target and is handed, as it is, to the view's surface: the view finds it, nobody else reads the id.
      // What the person selects here is in hand as in a split pane (specs/context-program §21.4 W3-C): this document draws
      // the toolbar the top document sends it and sends the choices back, through the same checks.
      {
        const messages = ${PANE_MESSAGES_SCRIPT}, forwarded = ${SIDE_FORWARD_SCRIPT}, bridgeRoute = document.body.dataset.routePrefix || "";
        (${CONTEXT_PANE_FACTORY_SCRIPT})({ translate: globalThis.t.text, paneMessages: messages, route: path => bridgeRoute + path });
        if (window.parent !== window) for (const name of forwarded.names) addEventListener(name, (event) => {
          try { window.parent.postMessage({ type: "molis:side-forward", name, detail: event.detail }, location.origin); }
          catch { /* a detail that cannot be copied stays in this document */ }
        });
        const surface = document.querySelector("[data-side-view-root] > [data-work-surface]");
        let pendingItem;
        const pendingShelf = [];
        const dispatchShelf = (name, detail) => {
          const init = detail !== null && detail !== undefined ? { detail } : undefined;
          if (name === "molis:shelf-refresh") window.dispatchEvent(new CustomEvent("molis:shelf-refresh", init));
          else if (name === "molis:shelf-notice") window.dispatchEvent(new CustomEvent("molis:shelf-notice", init));
        };
        const flush = () => {
          if (!surface || surface.hasAttribute("data-deferred-surface")) return;
          if (pendingItem) {
            const itemId = pendingItem; pendingItem = null;
            surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId } }));
          }
          while (pendingShelf.length) {
            const next = pendingShelf.shift();
            dispatchShelf(next.name, next.detail);
          }
        };
        if (surface) new MutationObserver(flush).observe(surface, {attributes:true, attributeFilter:["data-deferred-surface"]});
        addEventListener("message", (event) => {
          if (!messages.fromParent(event)) return;
          if (event.data.type === "molis:side-target") {
            const item = event.data.target && event.data.target.item;
            if (typeof item === "string" && item) { pendingItem = item; flush(); }
            return;
          }
          if (event.data.type === "molis:shelf-desktop-event") {
            const name = event.data.name;
            if (name !== "molis:shelf-refresh" && name !== "molis:shelf-notice") return;
            if (surface && surface.hasAttribute("data-deferred-surface")) { pendingShelf.push({ name, detail: event.data.detail }); return; }
            dispatchShelf(name, event.data.detail);
          }
        });
      }`;
}

import { readFileSync } from "node:fs";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginFrameSurface } from "./plugin-frame.js";
import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { CONTEXT_TOOLBAR_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, DEVICE_PREFERENCES_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { renderWorkbenchDocument, WORKBENCH_UI_SLOTS } from "./document-shell.js";
import { BUILTIN_PLUGIN_WORKBENCH, pluginSurfaceClients } from "./plugin-workbench.js";
import { pluginDirectoryFor, sideEntries } from "./plugin-catalog.js";
import { createWorkbenchUiHost } from "./ui-composition.js";
import { homeToolKeysScript } from "./home-plugin-navigation.js";
import { knowledgeClientTag } from "./settings-knowledge.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance } from "./appearance-document.js";
import { renderAppearanceNotice } from "./settings-appearance.js";
import { pluginFrameDeclarations, scriptJson, type PluginDirectory } from "./plugin-directory.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientMount } from "@molis-ai/molis-work-contracts/platform/ui";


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
  let mount = source?.mount;
  let html = source?.html;
  if (!input.resolve) {
    // The standalone workbench preview has no running partition.
    const contribution = BUILTIN_PLUGIN_WORKBENCH.find(pack => pack.plugin_uuid === view.plugin_id)
      ?.contributions.find(item => item.descriptor.contribution_id === view.contribution_id);
    const surface = contribution?.descriptor.surfaces?.find(item => item.target_slot_id === WORKBENCH_UI_SLOTS.side.slot_id);
    if (!surface) return null;
    mount = { contribution_id: view.contribution_id, surface: surface.surface_id, target_slot_id: surface.target_slot_id };
    if (contribution?.render) html = uiHost.mount({ slot: WORKBENCH_UI_SLOTS.side, contribution: { ...mount, model } }).html;
  }
  const framed = renderPluginFrameSurface(html ?? {}, view.plugin_id, view.title, false, false, surfaceClient.bundle, mount,
    view.plugin_id, source?.producer, html !== undefined && !source?.projection, source?.projection ? { owner: view.plugin_id, page: source.projection } : undefined);
  const sideConfig = { routePrefix: input.routePrefix, projectId: input.projectId, surfaceClient: { ...pluginFrameDeclarations(directory.find(entry => entry.plugin_id === view.plugin_id)?.ui), ...surfaceClient,
    placeKey: sideViewPlaceKey(view.plugin_id, view.view_id) } };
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
    <script>${SIDE_LINKS_SCRIPT}${homeToolKeysScript()}${SIDE_VIEW}((${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})(), (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}));</script>${knowledgeClientTag()}`,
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
    <script>${homeToolKeysScript()}${SIDE_ENABLE}(${space}, ${id});</script>`,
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

const SIDE_VIEW = readFileSync(new URL("./side-view.js", import.meta.url), "utf8").trim();
const SIDE_ENABLE = readFileSync(new URL("./side-enable.js", import.meta.url), "utf8").trim();
const SIDE_LINKS_SCRIPT = readFileSync(new URL("./side-links.js", import.meta.url), "utf8").trim();

import { readFileSync } from "node:fs";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientMount } from "@molis-ai/molis-work-contracts/platform/ui";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { CONTEXT_TOOLBAR_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, DEVICE_PREFERENCES_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, TIP_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { renderPluginFrameSurface } from "./declared-stages.js";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./browser-assets.js";
import { ACCOUNT_REGISTRATION_BODY, renderWorkbenchDocument } from "./document-shell.js";
import { renderLanguageHead } from "./language-resource.js";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import { hostSurfaceDirectory, panelEntries, pluginDirectoryFor, sideEntries } from "./plugin-catalog.js";
import { pluginSideTab, type SideTab } from "./side-panel.js";
import { knowledgeClientTag } from "./settings-capability-tabs.js";
import { appearanceClientTag, appearanceHead, renderAppearanceNotice, type WorkbenchAppearance } from "./settings-appearance.js";
import { pluginFrameDeclarations, scriptJson, type ClientDirectoryEntry, type PluginDirectory } from "./plugin-directory.js";

/**
 * Home views share their instance; a project side view keeps the project named by its route. A platform part (Shelf, 44B) is in no
 * plugin directory: its tab is drawn from the platform's own surface entry, in every project. A partition plugin whose side view
 * declares a chord (`ui.views[].keys`, e.g. Issues) has its tab in every partition too, showing the personal space's view (R14, batch 108).
 */
export function homePluginSideTabs(routePrefix = "", directory: PluginDirectory = []): SideTab[] {
  const surfaces = hostSurfaceDirectory();
  const personal = `/projects/${encodeURIComponent(PERSONAL_SPACE_PROJECT_ID)}`;
  return [...directory, ...surfaces].flatMap(entry => {
    const plugin = entry.plugin_id;
    const isHome = entry.home === true;
    return entry.ui.views.filter(view => view.slot === "side" && (isHome || view.keys))
      .map(view => {
        const keys = view.keys;
        const path = `/side/${encodeURIComponent(plugin)}/${encodeURIComponent(view.view_id)}`;
        return pluginSideTab({ ...view, plugin_id: plugin, ...(keys ? { keys } : {}) },
          !isHome && keys ? personal + path : routePrefix ? routePrefix + path : `/plugins/${encodeURIComponent(plugin)}?side=${encodeURIComponent(view.view_id)}`);
      });
  });
}

/** The chords frames hand to the shell: the Home tools', and ⌘\ / Ctrl+\, which collapses or opens the right side. */
export function homePluginKeys(directory?: PluginDirectory): string[] {
  return ["Mod+Backslash", ...homePluginSideTabs("", directory).flatMap(tab => tab.keys ? [tab.keys] : [])];
}

/**
 * In a side view, a Home tool's chord goes up to the shell, whose side panel answers it:
 * the chord works wherever the keyboard is. Inline in each document, outside the size-frozen page assets.
 */
export function homeToolKeysScript(keys = homePluginKeys()): string {
  return keys.length ? TOOL_KEYS + "(" + JSON.stringify(keys) + ");" : "";
}

const TOOL_KEYS = readFileSync(new URL("./home-tool-keys.js", import.meta.url), "utf8").trim();

/**
 * One plugin tab of the side panel (specs/archive/side-panel D13): the Host serves the declared `side` view in its own
 * document. The declared module draws inside its isolated frame. The shell supplies the tab's placement and size.
 */
export interface SideViewDocumentInput {
  readonly accountRegistration?: boolean;
  readonly projectPluginId: string;
  readonly viewId: string;
  /** The side panel, or a block of the home: the same document, on another of the plugin's declared places. */
  readonly slot?: "side" | "home";
  readonly projectId: string;
  readonly routePrefix: string;
  readonly enabled: readonly ProjectPluginId[];
  readonly directory?: PluginDirectory;
  readonly resolve?: (view: ReturnType<typeof sideEntries>[number]) =>
    { mount: UiClientMount; projection?: string; producer?: string } | undefined;
  readonly lang: string;
  readonly headHtml: string;
  readonly themeBootstrapScript: string;
  readonly translate: (value: string, values?: Record<string, string | number>) => string;
  readonly appearance?: WorkbenchAppearance;
}

export function sideViewPlaceKey(plugin: string, view: string): string {
  return `side:${plugin}/${view}`;
}

export function renderSideViewDocument(input: SideViewDocumentInput): string | null {
  const directory = pluginDirectoryFor(input.directory);
  const slot = input.slot ?? "side", view = panelEntries(slot, input.enabled, directory).find(entry => entry.plugin_id === input.projectPluginId && entry.view_id === input.viewId);
  if (!view) return slot === "side" ? renderSideEnableDocument(input, directory) : null;
  const source = input.resolve?.(view);
  if (!source) return null;
  const registered = pluginSurfaceClients().find(entry => entry.plugin_id === view.plugin_id);
  const surfaceClient = source?.projection
    ? { id: view.plugin_id, view_id: view.view_id, plugin_id: view.plugin_id, bundle: view.plugin_id, projection: source.projection }
    : registered && { id: registered.id, view_id: view.view_id, plugin_id: registered.plugin_id, bundle: registered.bundle };
  if (!surfaceClient) return null;
  const { mount } = source;
  const framed = renderPluginFrameSurface({
    id: view.plugin_id, title: view.title, hidden: false, bundle: surfaceClient.bundle, mount,
    pluginId: view.plugin_id, producer: source?.producer,
    installed: source?.projection ? { owner: view.plugin_id, page: source.projection } : undefined,
  });
  const sideConfig = { routePrefix: input.routePrefix, projectId: input.projectId, surfaceClient: { ...pluginFrameDeclarations(directory.find(entry => entry.plugin_id === view.plugin_id)?.ui), ...surfaceClient,
    placeKey: slot === "side" ? sideViewPlaceKey(view.plugin_id, view.view_id) : `home:${view.plugin_id}/${view.view_id}` } };
  return renderWorkbenchDocument({
    lang: input.lang,
    title: `${view.title} · Molis Work`,
    head_html: `<script>${input.themeBootstrapScript}</script>${input.headHtml}<link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(input.appearance)}<style>${SIDE_VIEW_STYLES}</style>`,
    body_attributes: { "data-project-id": input.projectId, "data-route-prefix": input.routePrefix, "data-side-view": `${input.projectPluginId}/${view.view_id}`, ...(input.accountRegistration ? { inert: true, "data-account-registering": true } : {}) },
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
    <script>${SIDE_LINKS_SCRIPT}${homeToolKeysScript(homePluginKeys(directory))}${SIDE_VIEW}((${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})(), (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}));</script>${knowledgeClientTag()}`,
  });
}

function renderSideEnableDocument(input: SideViewDocumentInput, directory: PluginDirectory): string | null {
  if (input.projectId !== PERSONAL_SPACE_PROJECT_ID) return null;
  const entry = directory.find(entry => entry.plugin_id === input.projectPluginId);
  if (!entry || input.enabled.includes(entry.plugin_id)
    || !entry.ui.views.some(view => view.slot === "side" && view.view_id === input.viewId && view.keys)) return null;
  const view = sideEntries([entry.plugin_id], [entry]).find(side => side.view_id === input.viewId);
  if (!view) return null;
  const id = scriptJson(entry.plugin_id), space = scriptJson(PERSONAL_SPACE_PROJECT_ID);
  return renderWorkbenchDocument({
    lang: input.lang,
    title: `${view.title} · Molis Work`,
    head_html: `<script>${input.themeBootstrapScript}</script>${input.headHtml}<link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(input.appearance)}<style>${SIDE_VIEW_STYLES}${SIDE_ENABLE_STYLES}</style>`,
    body_attributes: { "data-project-id": input.projectId, "data-route-prefix": input.routePrefix, "data-side-view": `${input.projectPluginId}/${input.viewId}`, "data-side-enable": entry.plugin_id, ...(input.accountRegistration ? { inert: true, "data-account-registering": true } : {}) },
    body_html: `${renderIconSprite()}<main class="side-view side-enable" data-side-view-root><p>${escapeHtml(input.translate("workbench.side-view.enable-personal", { plugin: entry.name }))}</p>
      <div class="side-enable-actions"><button class="mw-btn mw-btn--primary" type="button" data-side-enable-confirm>${escapeHtml(input.translate("workbench.side-view.enable-confirm"))}</button></div>
      <p class="side-enable-error" role="alert" data-side-enable-error hidden></p></main>${renderAppearanceNotice(input.appearance)}
    <script>${UI_REQUEST_CLIENT_SCRIPT}${MICRO_INTERACTION_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${input.appearance ? DEVICE_PREFERENCES_CLIENT_SCRIPT : ""}</script>${appearanceClientTag(input.appearance)}
    <script>${homeToolKeysScript(homePluginKeys(directory))}${SIDE_ENABLE}(${space}, ${id});</script>`,
  });
}

/** Trusted carrier for a standalone view. Its page module starts in the common opaque frame. */
export function renderPluginDocumentShell(input: {
  plugin_id: string; side_view_id?: string; title: string; mount?: UiClientMount; producer?: string; query?: boolean; lang: string; project_id: string; route_prefix: string;
  page: Record<string, unknown>; control_token: string; authorization: { page_id: string; storage_scope: string };
  ui?: Pick<ClientDirectoryEntry, "search_row" | "record_row" | "style_features" | "page_routes">;
  accountRegistration?: boolean;
  appearance?: WorkbenchAppearance;
}): string {
  const literal = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const placeKey = input.side_view_id ? sideViewPlaceKey(input.plugin_id, input.side_view_id) : `document:${input.plugin_id}`;
  const pack = { ...pluginFrameDeclarations(input.ui), id: input.plugin_id, plugin_id: input.plugin_id, placeKey, bundle: input.plugin_id, authorization: input.authorization };
  return '<!doctype html><html lang="' + escapeHtml(input.lang) + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="molis-work-page-session" content="' + escapeHtml(input.control_token) + '"><title>' + escapeHtml(input.title) + '</title>' + renderLanguageHead(input.lang)
    + '<script>' + THEME_BOOTSTRAP_SCRIPT + '</script><link rel="stylesheet" href="/assets/molis-work-workbench.css">' + appearanceHead(input.appearance)
    + '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}[data-work-surface]{position:relative;display:block;width:100%;height:100%}.icon-sprite{position:absolute;width:0;height:0;overflow:hidden}</style></head><body' + (input.accountRegistration ? ACCOUNT_REGISTRATION_BODY : "") + '>'
    + renderIconSprite() + renderPluginFrameSurface({
      id: input.plugin_id, title: input.title, hidden: false, pluginId: input.plugin_id, mount: input.mount, producer: input.producer, packaged: true,
    }, { query: input.query })
    + renderAppearanceNotice(input.appearance)
    + '<script>' + UI_REQUEST_CLIENT_SCRIPT + MICRO_INTERACTION_CLIENT_SCRIPT + COPY_FEEDBACK_CLIENT_SCRIPT + FEEDBACK_CLIENT_SCRIPT + CRAFT_FINISH_CLIENT_SCRIPT + REFLOW_CLIENT_SCRIPT + STATE_RING_CLIENT_SCRIPT
    + (input.appearance ? DEVICE_PREFERENCES_CLIENT_SCRIPT : "") + '</script>' + appearanceClientTag(input.appearance)
    + '<script src="/assets/molis-work-plugin-frame.js"></script><script>'
    + PLUGIN_DOCUMENT + "(" + literal({ pack, project: input.project_id, route: input.route_prefix, page: input.page })
    + ", (" + UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT + ")());</script></body></html>";
}

const SIDE_ENABLE_STYLES = `
.side-enable{flex-direction:column;align-items:center;justify-content:safe center;overflow:auto;gap:16px;padding:24px;text-align:center;overflow-wrap:anywhere;color:var(--ink-soft)}.side-enable>p{margin:0}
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
const PLUGIN_DOCUMENT = readFileSync(new URL("./plugin-document.js", import.meta.url), "utf8").trim();

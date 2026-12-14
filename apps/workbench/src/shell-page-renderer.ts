import type { PreparedStageView } from "./page-view.js";
import { escapeHtml, renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchSurfaceHelpDeclaration } from "./settings-help-topics.js";
import { renderPluginFrameSurface } from "./plugin-frame.js";
import { renderMaterialsStage } from "./materials-stage.js";
import { renderUnavailablePluginStage, type UnavailablePluginStage } from "./unavailable-plugin-stage.js";
import { pluginSurfaceClients, deferredSurfaceClients } from "./plugin-workbench.js";
import { HOST_FRAMED_SURFACES, WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { directorySettingsNavItems, listPluginSettingsNavItems } from "./plugin-settings-catalog.js";
import type { UiRenderRequest, WorkbenchDocumentRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";

import type { PluginIconName as PageIcon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderDialog } from "@molis-ai/molis-work-design-system";
import { directoryPanelIdentity, renderDirectoryPluginSections, renderImmersiveHeader, renderWorkbenchBar, renderPluginRail, renderProjectHome, renderPluginMarket, renderGlobalSearchOverlay, renderWorkspaceChrome } from "./immersive-shell.js";
import { directoryWidthPreferenceScript } from "./directory-width.js";
import { hostSurfaceDirectory, islandEntries, pluginDirectoryFor, pluginStageSummaries, pluginTabTitles, railEntries, sideEntries, sidePlaces } from "./plugin-catalog.js";
import { shownPagePlugins } from "./page-plugin-visibility.js";
import { renderPluginDirectoryData, renderPluginTabTitlesData, type PluginDirectory } from "./plugin-directory.js";
import { renderDeclaredStages, type RenderedStagePage } from "./declared-stages.js";
import { homeToolKeysScript, homePluginSideTabs } from "./home-plugin-navigation.js";
import { renderPersonalMenuItems, renderProjectSettingsDirectorySection, renderProjectSettingsWorkSurface, renderSettingsDirectorySection, renderSettingsWorkSurface } from "./settings-directory.js";
import { renderAppearanceNotice, renderRuntimePlanDialog } from "./settings-appearance.js";
import { renderSessionsOverlays, renderSessionsStage } from "./sessions/ui.js";
import { appearanceHead, type WorkbenchAppearancePorts } from "./appearance-document.js";
import { knowledgeClientTag } from "./settings-knowledge.js";
import { renderInlinePageText } from "./language-resource.js";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectSettingsPagePorts } from "./project-settings-pages.js";
type Translate = (text: string, values?: Record<string, string | number>) => string;
function projectSideTabs(enabled: readonly string[], routePrefix: string, directory: PluginDirectory) {
  const home = homePluginSideTabs(routePrefix, directory);
  return [...home, ...sideEntries(enabled, directory).filter(side => !home.some(tab => tab.key === `${side.plugin_id}/${side.view_id}`))
    .map(side => ({ key: `${side.plugin_id}/${side.view_id}`, title: side.title, ...(side.keys ? { keys: side.keys } : {}), ...(side.context_binding ? { contextOwner: side.plugin_id, contextSurface: side.plugin_id } : {}), icon: (side.icon ?? "package") as PageIcon, order: side.order,
      src: `${routePrefix}/side/${encodeURIComponent(side.plugin_id)}/${encodeURIComponent(side.view_id)}` }))];
}
function stagedFrameSource(view: WorkbenchShellPageView, id: string) {
  const drawn = view.plugin_stage_views?.[`project:${id}`];
  const descriptor = drawn?.descriptor;
  const main = descriptor?.surfaces?.find(surface => surface.surface_id === "workbench" && surface.target_slot_id === "workbench.main");
  if (!drawn?.producer || !descriptor || !main) return null;
  return { producer: drawn.producer, mount: { contribution_id: descriptor.contribution_id, surface: main.surface_id, target_slot_id: main.target_slot_id } };
}

function projectedPageText(view: WorkbenchShellPageView, packsFor: ProjectSettingsPagePorts["catalogTextPacks"]): string {
  const pages = Object.entries(view.plugin_stage_views ?? {}).flatMap(([slot, source]) =>
    source?.producer && source.textPacks ? [{ slot, producer: source.producer, packs: source.textPacks() }] : []);
  const station = HOST_FRAMED_SURFACES.find(entry => entry.manifest.plugin_uuid === PLATFORM_RECEIVE_STATION)?.manifest;
  const title = station?.name_text;
  const key = title && "key" in title ? title.key : undefined;
  if (station && key) {
    const packs = packsFor(station).flatMap(pack => Object.hasOwn(pack.messages, key)
      ? [{ ...pack, messages: { [key]: pack.messages[key]! } }] : []);
    pages.push({ slot: "mainline:receive", producer: station.plugin_uuid, packs });
  }
  return renderInlinePageText(pages);
}

function deferredSurfaces(enabledPlugins: readonly string[], view: WorkbenchShellPageView, directory: PluginDirectory) {
  const deferredIds = new Set(deferredSurfaceClients().map(client => client.id));
  const isolatedIds = new Set(pluginSurfaceClients().map(client => client.id));
  const summaries = pluginStageSummaries(directory), titles = pluginTabTitles(directory);
  const defer = (html: string): string => {
    if (html.includes("data-plugin-client=")) return html;
    const match = html.match(/^(\s*<([a-z][a-z0-9-]*)\b[^>]*data-work-surface="([^"]+)"[^>]*>)([\s\S]*)(<\/\2>\s*)$/);
    if (!match || !deferredIds.has(match[3]!)) return html;
    if (view.pane_plugin && view.pane_plugin !== match[3]) return match[1]!.replace(/>$/, ' data-pane-placeholder>') + match[5];
    if (!isolatedIds.has(match[3]!)) return match[1]!.replace(/>$/, ' data-deferred-surface>') + '<template data-deferred-content>' + match[4] + '</template>' + match[5];
    const id = match[3]!, entry = WORKBENCH_SURFACE_CATALOG.find(plugin => plugin.manifest.plugin_uuid === id);
    const source = entry && stagedFrameSource(view, entry.manifest.plugin_uuid), settings = listPluginSettingsNavItems(enabledPlugins).some(item => item.section_id === id);
    return renderPluginFrameSurface(html, id, (titles[id] ?? entry?.manifest.name ?? uiText.text("workbench.immersive-shell.plugin")), true, settings, id, source?.mount, entry?.manifest.plugin_uuid, source?.producer, Boolean(source));
  };
  return (html: string): string => defer(html).replace(/^(\s*<[a-z][^>]*\bdata-work-surface="([^"]+)"[^>]*)(>)/u,
    (tag, start: string, id: string, close: string) => Object.hasOwn(summaries, id) ? `${start} data-work-surface-description="${escapeHtml(summaries[id]!.summary)}"${close}` : tag);
}

/** The project a page is drawn for: what the shell's title bar and project switcher need. */
export interface ShellProject {
  project_id: string;
  display_name: string;
}

export interface WorkbenchShellPageView {
  page_owner?: string;
  page_stage?: RenderedStagePage;
  /** Presentation-only: an embedded pane requests this plugin, never execution authority. */
  pane_plugin?: string;
  /** Presentation-only URL intent; it never grants access to a plugin or a surface. */
  initial_plugin?: string;
  /** The actual owner contributions already read for this request. */
  plugin_stage_views?: Readonly<Record<string, PreparedStageView | null>>;
  enabled_plugins?: readonly string[];
  /** Ordered user-pinned navigation plugin IDs stored per Home (seeded once on a fresh Home; freely unpinnable/reorderable). */
  pinned_plugins?: readonly string[];
  /** The Catalog observation used to draw the project's plugin picker. */
  project_plugin_revision?: string;
  can_manage_project_plugins?: boolean;
  team_composer_drafts?: true;
  /**
   * Directory panels rendered by Plugins the Host is actually running, keyed by
   * plugin UUID.
   *
   * This is the seam between a Plugin composed at build time and one started by
   * Plugin Runtime: a Plugin that is running supplies its own panel here, and
   * the shell stops knowing how to draw it. Absent — which is every caller
   * today — the shell renders exactly what it rendered before.
   *
   * The HTML is trusted product output, same as the other panel sources.
   */
  plugin_panels?: Readonly<Record<string, string>>;
  plugin_stages?: readonly string[];
  /** Host-owned failures are not plugin HTML and cannot request a page grant. */
  unavailable_plugin_stages?: readonly UnavailablePluginStage[];
  plugin_stage_surfaces?: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  plugin_overlays?: readonly string[];
  /**
   * The declarations of the plugins the Host's Runtimes run in this project, read from their Manifests for this page: built-in
   * and installed at run time alike (W5-06 余项 2). Absent means a page drawn with no Runtime, which reads the built-in catalog's.
   */
  plugin_directory?: PluginDirectory;
  /** Dynamically discovered settings nav items for running non-built-in plugins. */
  dynamic_plugin_settings?: readonly import("./settings-view.js").DynamicPluginSettingsNavItem[];
  project: ShellProject | null;
  projects: ShellProject[];
  route_prefix: string;
}

/** Finite composition ports, not a second Web model or an execution/permission API.
 * HTML ports accept only trusted output from the registered product owners.
 */
export interface WorkbenchShellPageOwners<TView extends WorkbenchShellPageView> {
  readText: Translate;
  catalogTextPacks: ProjectSettingsPagePorts["catalogTextPacks"];
  escapeHtml(value: unknown): string;
  icon(name: PageIcon): string;
  htmlLang(): string;
  controlTokenMeta(token: string): string;
  themeBootstrapScript: string;
  renderIconSprite(): string;
  prefixLocalLinks(html: string, prefix: string): string;
  renderWorkbenchDocument(request: WorkbenchDocumentRenderRequest): string;
  renderDesktopProjectChrome(project: ShellProject | null, projects: readonly ShellProject[], settingsHref: string | null,
    options: { switcherClass: string; manageHref: string; directoryToggle: boolean; globalSearch?: boolean }): string;
  renderProjectSwitcher(project: ShellProject | null, projects: readonly ShellProject[], className: string, manageHref: string): string;
  /** The top strip's first place, 「项目 › 项目主页」, and its list of projects and pages. */
  renderProjectCorner(project: ShellProject | null, projects: readonly ShellProject[], manageHref: string): string;
  /** The model a plugin's declared stage is drawn with, from this page's view. */
  stageModel(projectPluginId: string, view: TView): unknown;
  appearance?: WorkbenchAppearancePorts;
  projectDeletionLabels?(projectId: string): readonly string[];
}

/** A project file that evidence points to opens here, in an overlay over the workbench, never in a new browser tab. */
function renderProjectReferenceDialog(_L: (text: string) => string): string {
  return renderDialog({ labelledBy: "project-reference-title", title: uiText.text("workbench.shell-page-renderer.project-reference"), className: "project-reference-dialog",
    attrs: { "data-project-reference-dialog": true }, closeLabel: uiText.text("common.control.close"),
    body: `<pre class="project-reference-body" data-project-reference-body tabindex="0"></pre>`,
    footer: `<a class="mw-btn mw-btn--secondary" data-project-reference-download download>${uiText("workbench.shell-page-renderer.downloads")}</a><button class="mw-btn mw-btn--primary" value="close">${uiText("common.control.close")}</button>` });
}

interface ResolvedShellStageSelection {
  readonly page: RenderedStagePage | undefined;
  readonly parts: RenderedStagePage["parts"] | undefined;
  readonly offered: ReadonlyArray<{ readonly surface: string }>;
  readonly initialDesktopSurface: string;
  readonly initialDesktopDirectory: string;
  readonly directoryEmpty: boolean;
}

function resolveShellStageSelection<TView extends WorkbenchShellPageView>(
  view: TView,
  enabledPlugins: readonly string[],
  directory: PluginDirectory,
  declared: ReturnType<typeof renderDeclaredStages>,
  directoryPanels: Readonly<Record<string, string>>,
  places: ReturnType<typeof sidePlaces>,
): ResolvedShellStageSelection {
  const page = view.page_stage ?? declared.page;
  const parts = page?.parts;
  const requested = view.pane_plugin ?? view.initial_plugin;
  const surfaces = [...(view.plugin_stage_surfaces ?? []), ...declared.surfaces];
  // The platform's own framed surfaces (the studio, 47-1 C) are on every workbench page, as the studio always was by default.
  const offered = [
    ...railEntries(enabledPlugins, directory),
    ...islandEntries(enabledPlugins, directory),
    ...HOST_FRAMED_SURFACES.map(surface => ({ surface: surface.manifest.plugin_uuid })),
  ];
  const contributions = requested
    ? [
        view.plugin_stage_views?.[`project:${requested}`],
        ...(view.plugin_stage_views ? HOST_FRAMED_SURFACES : WORKBENCH_SURFACE_CATALOG).filter(entry => entry.manifest.plugin_uuid === requested).flatMap(entry => entry.workbench.contributions),
      ]
    : [];
  const requestedMain = Boolean(
    requested
    && offered.some(entry => entry.surface === requested)
    && !Object.hasOwn(places.side, requested)
    && !(view.unavailable_plugin_stages ?? []).some(stage => stage.surface === requested)
    && contributions.some(contribution => contribution?.descriptor.surfaces?.some(surface => surface.surface_id === "workbench"
      && surface.target_slot_id === "workbench.main"
      && surface.format === "declarative-html"
      && surfaces.some(drawn => drawn.contribution_id === contribution.descriptor.contribution_id && drawn.surface === surface.surface_id))),
  );
  const initialDesktopSurface = parts?.open_stage ? page!.owner : requested && requestedMain ? requested : "home";
  const initialDesktopDirectory = railEntries(enabledPlugins, directory).some(entry => entry.surface === initialDesktopSurface
    && directoryPanelIdentity(entry.surface, directoryPanels[entry.surface] ?? "").ids.includes(initialDesktopSurface))
    ? initialDesktopSurface
    : "root";
  return {
    page,
    parts,
    offered,
    initialDesktopSurface,
    initialDesktopDirectory,
    directoryEmpty: initialDesktopDirectory === "root",
  };
}

interface ShellMainBodyInput<TView extends WorkbenchShellPageView> {
  readonly view: TView;
  readonly owners: WorkbenchShellPageOwners<TView>;
  readonly primitives: { readText: Translate; escapeHtml: (value: unknown) => string; icon: (name: PageIcon) => string; htmlLang: () => string };
  readonly enabledPlugins: readonly string[];
  readonly directory: PluginDirectory;
  readonly places: ReturnType<typeof sidePlaces>;
  readonly declared: ReturnType<typeof renderDeclaredStages>;
  readonly directoryPanels: Readonly<Record<string, string>>;
  readonly selection: ResolvedShellStageSelection;
  readonly projectOptions: readonly ShellProject[];
  readonly title: string;
}

function renderShellMainBody<TView extends WorkbenchShellPageView>(input: ShellMainBodyInput<TView>): string {
  const { view, owners, primitives, enabledPlugins, directory, places, declared, directoryPanels, selection, projectOptions, title } = input;
  const { readText, escapeHtml, icon, renderIconSprite, renderDesktopProjectChrome, renderProjectCorner } = owners;
  const { page, parts, offered, initialDesktopDirectory, directoryEmpty } = selection;
  const appearance = owners.appearance?.current();
  const dynamicSettings = [
    ...directorySettingsNavItems(enabledPlugins, directory),
    ...(view.dynamic_plugin_settings ?? []),
  ];
  const settingsDirectory = `${renderSettingsDirectorySection(primitives, enabledPlugins, dynamicSettings)}${view.project ? renderProjectSettingsDirectorySection(primitives) : ""}`;
  const settingsSurfaces = `${renderSettingsWorkSurface(primitives, `${view.route_prefix || ""}/?settings=appearance`,
    appearance && owners.appearance ? { current: appearance, choices: owners.appearance.choices() } : undefined)}${view.project ? renderProjectSettingsWorkSurface({ ...primitives, projectDeletionLabels: owners.projectDeletionLabels }, view.project) : ""}`;
  const defer = deferredSurfaces(enabledPlugins, view, directory);
  const projectTitlebarChrome = renderDesktopProjectChrome(view.project ?? null, projectOptions, view.project ? "__PROJECT_SETTINGS__" : null, { switcherClass: "desktop-project-switcher", manageHref: "__PROJECT_INDEX__", directoryToggle: true, globalSearch: true });
  const sideTabs = projectSideTabs(enabledPlugins, view.route_prefix, directory);
  const bootstrap = parts?.bootstrap;
  return `
  ${renderIconSprite()}
  ${renderPluginDirectoryData([...directory, ...hostSurfaceDirectory().filter(surface => !directory.some(entry => entry.plugin_id === surface.plugin_id))], offered.map(entry => entry.surface), places)}
  ${renderPluginTabTitlesData(pluginTabTitles(directory))}
  <div class="app">
    <main class="immersive-workspace${directoryEmpty ? " is-plugin-directory-empty" : ""}" data-workspace data-mobile-view="document" data-workspace-mode="graph">
      ${renderImmersiveHeader(primitives, sideTabs, {
        enabled: enabledPlugins, directory,
        rail: renderPluginRail(primitives, enabledPlugins, directory, view.can_manage_project_plugins, view.pinned_plugins),
        corner: renderProjectCorner(view.project ?? null, projectOptions, "__PROJECT_INDEX__"),
        projectChrome: renderWorkspaceChrome(primitives, projectTitlebarChrome.replace("<!-- project-menu-extra -->", renderPersonalMenuItems(primitives, !!appearance))),
        hostSurfaces: true,
      })}
      ${renderWorkbenchBar(primitives, { sideTabs })}
      <aside class="mw-sidebar mw-sidebar--directory mw-drawer mw-drawer--left tree-pane" id="shell-directory-pane" data-desktop-directory="${initialDesktopDirectory}" data-directory-pane data-slot="sidebar" aria-label="${uiText("workbench.shell-page-renderer.app-directory")}">
        <div class="mw-scroll directory-content-scroll">
        ${renderDirectoryPluginSections(primitives, enabledPlugins, directoryPanels, directory, initialDesktopDirectory, settingsDirectory)}
        </div>
      </aside>
      <div class="tree-resizer" data-tree-resizer role="separator" tabindex="0" aria-orientation="vertical" aria-label="${uiText("workbench.shell-page-renderer.resize-directory")}" aria-controls="shell-directory-pane" aria-valuemin="200" aria-valuemax="520" aria-valuenow="240" title="${uiText("workbench.shell-page-renderer.drag-resize-directory-double-click-reset")}"></div>
      <button class="immersive-sidebar-scrim" data-directory-dismiss tabindex="-1" aria-label="${uiText("workbench.shell-page-renderer.collapse-directory")}" hidden></button>
      <div class="mw-frame immersive-plugin-stage" data-plugin-stage data-slot="frame">
        <div class="tab-workspace mw-frame__panel" data-tab-workspace>
          <div class="tab-workspace-panes" data-tab-panes></div>
          <div class="tab-workspace-exclusive" data-tab-exclusive hidden></div>
          <div class="tab-workspace-pool" data-surface-pool hidden>
            ${renderProjectHome(view.project?.display_name || title, primitives, view.project?.project_id)}
            ${page?.html ? defer(page.html) : ""}
            <section class="desktop-work-surface immersive-artifact-surface plugin-stage-shell" data-work-surface="artifacts" data-work-surface-label="${uiText("workbench.artifacts.navigation-name")}" data-artifact-stage-shell data-expanded="false" hidden><div class="plugin-stage-list mw-stage-tree" data-artifact-directory></div><div class="plugin-stage-workspace" data-artifact-stage-workspace hidden><div data-artifact-detail></div></div>${renderHelpDeclarationScript(workbenchSurfaceHelpDeclaration("artifacts"))}</section>
            ${view.project ? renderMaterialsStage() : ""}${renderSessionsStage(view.project?.project_id)}
            <section class="desktop-work-surface immersive-market" data-work-surface="market" data-work-surface-label="${uiText("workbench.shell-page-renderer.plugin-market")}" hidden>${renderPluginMarket(primitives, directory)}</section>
            ${settingsSurfaces}
            ${(view.unavailable_plugin_stages ?? []).map(stage => renderUnavailablePluginStage(stage, readText)).join("")}${(view.plugin_stages ?? []).map(defer).join("")}
            ${declared.html.map(defer).join("")}
          </div>
        </div>
      </div>
      ${[...(view.plugin_overlays ?? []), ...declared.overlays].join("")}
      ${renderRuntimePlanDialog({ readText, icon })}${renderSessionsOverlays()}
    </main>
  </div>
  ${page?.before_global_search ?? ""}
  ${renderGlobalSearchOverlay(primitives)}
  ${page?.after_global_search ?? ""}
  <div class="mw-toast toast" data-toast data-settings-toast role="status" aria-live="polite"></div>${renderProjectReferenceDialog(readText)}${renderAppearanceNotice(appearance)}
  ${bootstrap ? `<script id="${escapeHtml(bootstrap.id)}" type="application/json">${JSON.stringify(bootstrap.value).replaceAll("<", "\\u003c")}</script>` : ""}
  <script src="/assets/molis-work-mainline.js"></script><script src="/assets/molis-work-workbench.js"></script>${knowledgeClientTag()}`;
}

const SHELL_DOCUMENT_PREAMBLE = `<!--
THESIS: 在连续工作区内阅读、记录和执行，内容贴齐标签页，避免浮窗套浮窗。
OWN-WORLD: 用户指定的 Linear × coss 方向；石墨中性色、细分隔线、平面选中、44px 标签栏。
STORY: 点左边插件在右边开分组标签；点 item 开一张；可拆栏并排看。
FIRST VIEWPORT: 左侧目录，右侧固定标签栏和全宽内容；项目返回在左上，编辑操作在固定底栏。临时配置贴右边缘。
FORM: 用户指定 continuous-workspace-v11；保留画布节点、分屏及真实 Plugin 数据与 Runtime 契约。控件短反馈，面板轻淡入，无缩放弹起。
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
-->\n`;

/** The shell's whole page: Workbench owns placement while plugin owners retain their own UI and facts. */
export function createWorkbenchShellPageRenderer<TView extends WorkbenchShellPageView>(
  owners: WorkbenchShellPageOwners<TView>,
) {
  const { readText, escapeHtml, icon, htmlLang, controlTokenMeta, themeBootstrapScript, prefixLocalLinks, renderWorkbenchDocument, stageModel } = owners;
  const primitives = { readText, escapeHtml, icon, htmlLang };

  function renderMolisWorkWeb(view: TView, controlToken = "", eventCursor?: string): string {
    const enabledPlugins = shownPagePlugins(view);
    const declared = renderDeclaredStages({
      enabled: view.plugin_stage_views ? [] : enabledPlugins,
      hostSurfaces: true,
      rendered: view.plugin_stage_surfaces ?? [],
      unavailable: (view.unavailable_plugin_stages ?? []).map(stage => stage.surface),
      page_owner: view.page_owner,
      model: key => stageModel(key, view),
    });
    // What the Runtimes run in this project, as their Manifests declare it; a page drawn with no Runtime reads the built-in catalog.
    const directory = pluginDirectoryFor(view.plugin_directory);
    const places = sidePlaces(directory);
    // A running Plugin's own panel wins over the built-in one; initial geometry and the rendered sections use this same set.
    const directoryPanels = { ...declared.panels, ...(view.plugin_panels ?? {}) };
    const selection = resolveShellStageSelection(view, enabledPlugins, directory, declared, directoryPanels, places);
    const title = selection.parts?.title ?? "Molis Work";
    const projectOptions = view.projects.length ? view.projects : view.project ? [view.project] : [];
    const appearance = owners.appearance?.current();
    const collection = selection.parts?.body_attributes?.["data-board-view"];
    const widthPreference = directoryWidthPreferenceScript(
      view.project?.project_id ?? "",
      collection === "archive" || collection === "trash" ? collection : "current",
      view.pane_plugin !== undefined,
    );
    const html = renderWorkbenchDocument({
      preamble_html: SHELL_DOCUMENT_PREAMBLE,
      lang: htmlLang(),
      title,
      head_before_title_html: controlTokenMeta(controlToken) + (eventCursor ? `<meta name="molis-work-event-cursor" content="${escapeHtml(eventCursor)}">` : "") + projectedPageText(view, owners.catalogTextPacks),
      head_html: `<script>${themeBootstrapScript};${homeToolKeysScript()};${widthPreference}</script>
  <link rel="stylesheet" href="__WORKBENCH_CSS__">${appearanceHead(appearance)}`,
      body_attributes: {
        class: "immersive-workbench",
        ...Object.fromEntries(Object.entries(selection.parts?.body_attributes ?? {}).filter(([name]) => /^data-[a-z0-9-]+$/.test(name))),
        "data-route-prefix": view.route_prefix,
        "data-project-id": view.project?.project_id || "",
        "data-project-title": view.project?.display_name || null,
        "data-project-plugin-revision": view.project_plugin_revision ?? null,
        "data-team-composer-drafts": view.team_composer_drafts ?? null,
        "data-desktop-shell": "true",
        "data-desktop-surface": selection.initialDesktopSurface,
        "data-page-owner": selection.page?.owner ?? null,
        "data-page-owns-address": selection.parts?.open_stage ? "true" : null,
        "data-page-address-item": selection.parts?.address_item?.item_id ?? null,
        "data-page-address-title": selection.parts?.address_item?.title ?? null,
        "data-page-address-view": selection.parts?.address_item?.view ?? null,
      },
      body_html: renderShellMainBody({
        view,
        owners,
        primitives,
        enabledPlugins,
        directory,
        places,
        declared,
        directoryPanels,
        selection,
        projectOptions,
        title,
      }),
    });
    return prefixLocalLinks(html, view.route_prefix);
  }
  return { renderMolisWorkWeb };
}



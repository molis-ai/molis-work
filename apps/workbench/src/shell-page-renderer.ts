import { jsonForScriptText } from "@molis-ai/molis-work-contracts/platform/json";
import { readFileSync } from "node:fs";
import type { MolisWorkWebView, PreparedStageView } from "./document-shell.js";
import { renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchSurfaceHelpDeclaration } from "./settings-help-topics.js";
import { renderMaterialsStage, pluginSideTab, renderSidePanel } from "./side-panel.js";
import { renderUnavailablePluginStage, type UnavailablePluginStage } from "./unavailable-plugin-stage.js";
import { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
import { directorySettingsNavItems } from "./plugin-settings-catalog.js";
import type { UiRenderRequest, WorkbenchDocumentRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";

import type { PluginIconName as PageIcon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderDialog } from "@molis-ai/molis-work-design-system";
import { renderDirectoryPane, renderImmersiveHeader, renderWorkbenchBar, renderPluginRail, renderProjectHome, renderPluginMarket, renderGlobalSearchOverlay } from "./immersive-shell.js";
import { hostSurfaceDirectory, islandEntries, pluginDirectoryFor, pluginTabTitles, railEntries, sideEntries, sidePlaces } from "./plugin-catalog.js";
import { shownPagePlugins } from "./client-directory.js";
import { renderPluginDirectoryData, renderPluginTabTitlesData, type PluginDirectory } from "./plugin-directory.js";
import { renderDeclaredStages, type RenderedStagePage } from "./declared-stages.js";
import { homePluginSideTabs } from "./side-view-document.js";
import { renderPersonalMenuItems, renderProjectSettingsDirectorySection, renderProjectSettingsWorkSurface, renderSettingsDirectorySection, renderSettingsWorkSurface } from "./settings-navigation.js";
import { appearanceHead, renderAppearanceNotice, renderRuntimePlanDialog, type WorkbenchAppearancePorts } from "./settings-appearance.js";
import { renderMemoryStage } from "./memory/ui.js";
import { renderSessionsOverlays, renderSessionsStage } from "./sessions/ui.js";
import { knowledgeClientTag } from "./settings-capability-tabs.js";
import { renderInlinePageText } from "./language-resource.js";
import { OPENING_BEHIND, renderOpened, renderOpeningFrame } from "./opening-page.js";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectSettingsPagePorts } from "./project-settings-pages.js";

export { directoryWidth } from "./browser/shell/directory-width.js";

const restoreWidth = readFileSync(new URL("./restore-width.js", import.meta.url), "utf8").trim();

/** The session's directory preference applies before the workspace paints. */
export function directoryWidthPreferenceScript(projectId: string, collection: "current" | "archive" | "trash"): string {
  return projectId ? restoreWidth + "(" + jsonForScriptText(projectId) + "," + JSON.stringify(collection) + ");" : "";
}
type Translate = (text: string, values?: Record<string, string | number>) => string;
function projectSideTabs(enabled: readonly string[], routePrefix: string, directory: PluginDirectory) {
  const home = homePluginSideTabs(routePrefix, directory);
  return [...home, ...sideEntries(enabled, directory).filter(side => !home.some(tab => tab.key === `${side.plugin_id}/${side.view_id}`))
    .map(side => pluginSideTab(side, `${routePrefix}/side/${encodeURIComponent(side.plugin_id)}/${encodeURIComponent(side.view_id)}`))];
}

function receiveStationText(packsFor: ProjectSettingsPagePorts["catalogTextPacks"]): string {
  const station = HOST_FRAMED_SURFACES.find(entry => entry.manifest.plugin_uuid === PLATFORM_RECEIVE_STATION)?.manifest;
  const title = station?.name_text;
  const key = title && "key" in title ? title.key : undefined;
  if (!station || !key) return "";
  const packs = packsFor(station).flatMap(pack => Object.hasOwn(pack.messages, key)
    ? [{ ...pack, messages: { [key]: pack.messages[key]! } }] : []);
  return renderInlinePageText([{ slot: "mainline:receive", producer: station.plugin_uuid, packs }]);
}

/** The project a page is drawn for: what the shell's title bar and project switcher need. */
export interface ShellProject {
  project_id: string;
  display_name: string;
  sharing?: { teamId: string; role: import("@molis-ai/molis-work-contracts/platform/storage").ProjectRole; readOnly: boolean };
}

export interface WorkbenchShellPageView extends Pick<MolisWorkWebView, "stage_request" | "stage_data"> {
  page_owner?: string;
  page_stage?: RenderedStagePage;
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
  /** A team's space has no discussion on this computer: its page then offers none. */
  discussion?: false;
  team_composer_drafts?: true;
  workbench_space?: "local" | "personal" | "team";
  /** The personal space while the person's first run has not ended: its first card, with the round they left part-way when there is one. */
  first_run?: import("./project-home.js").FirstRunCard;
  /** Whether the project had anything on its line when that was last kept: where its home's first things will stand is then shown while they are read. */
  home_rows?: boolean;
  plugin_stages?: readonly string[];
  /** Host-owned failures are not plugin HTML and cannot request a page grant. */
  unavailable_plugin_stages?: readonly UnavailablePluginStage[];
  plugin_stage_surfaces?: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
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
export interface WorkbenchShellPageOwners {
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
  /** The 项目 circle's panel: the spaces, the current one's matters and the ways to another. */
  renderProjectPanel(project: ShellProject | null, projects: readonly ShellProject[], manageHref: string, firstRun?: boolean): string;
  /** The model a plugin's declared stage is drawn with, from this page's view. */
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
}

function resolveShellStageSelection<TView extends WorkbenchShellPageView>(
  view: TView,
  enabledPlugins: readonly string[],
  directory: PluginDirectory,
  declared: ReturnType<typeof renderDeclaredStages>,
  places: ReturnType<typeof sidePlaces>,
): ResolvedShellStageSelection {
  const page = view.page_stage;
  const parts = page?.parts;
  const requested = view.initial_plugin;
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
        ...HOST_FRAMED_SURFACES.filter(entry => entry.manifest.plugin_uuid === requested).flatMap(entry => entry.workbench.contributions),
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
  return {
    page,
    parts,
    offered,
    initialDesktopSurface,
  };
}

interface ShellMainBodyInput<TView extends WorkbenchShellPageView> {
  readonly view: TView;
  readonly owners: WorkbenchShellPageOwners;
  readonly primitives: { readText: Translate; escapeHtml: (value: unknown) => string; icon: (name: PageIcon) => string; htmlLang: () => string };
  readonly enabledPlugins: readonly string[];
  readonly directory: PluginDirectory;
  readonly places: ReturnType<typeof sidePlaces>;
  readonly declared: ReturnType<typeof renderDeclaredStages>;
  readonly selection: ResolvedShellStageSelection;
  readonly projectOptions: readonly ShellProject[];
  readonly title: string;
  /** Just before the page's scripts. */
  readonly complete?: string;
}

function renderShellMainBody<TView extends WorkbenchShellPageView>(input: ShellMainBodyInput<TView>): string {
  const { view, owners, primitives, enabledPlugins, directory, places, declared, selection, projectOptions, title } = input;
  const { readText, icon, renderIconSprite, renderProjectPanel } = owners;
  const { page, offered } = selection;
  const appearance = owners.appearance?.current();
  const dynamicSettings = [
    ...directorySettingsNavItems(enabledPlugins, directory),
    ...(view.dynamic_plugin_settings ?? []),
  ];
  const settingsDirectory = `${renderSettingsDirectorySection(primitives, enabledPlugins, dynamicSettings)}${view.project ? renderProjectSettingsDirectorySection(primitives) : ""}`;
  const settingsSurfaces = `${renderSettingsWorkSurface(primitives, `${view.route_prefix || ""}/?settings=appearance`,
    appearance && owners.appearance ? { current: appearance, choices: owners.appearance.choices() } : undefined)}${view.project ? renderProjectSettingsWorkSurface({ ...primitives, projectDeletionLabels: owners.projectDeletionLabels }, view.project) : ""}`;
  const sideTabs = projectSideTabs(enabledPlugins, view.route_prefix, directory), sideViews = { discussion: view.discussion };
  return `
  ${renderIconSprite()}
  ${renderPluginDirectoryData([...directory, ...hostSurfaceDirectory().filter(surface => !directory.some(entry => entry.plugin_id === surface.plugin_id))], offered.map(entry => entry.surface), places)}
  ${renderPluginTabTitlesData(pluginTabTitles(directory))}
  <div class="app">
    <main class="immersive-workspace" data-workspace data-mobile-view="document" data-workspace-mode="graph">
      ${renderImmersiveHeader()}
      ${renderDirectoryPane(settingsDirectory, Boolean(view.project) && view.project?.project_id !== "personal")}
      <div class="tree-resizer" data-tree-resizer role="separator" tabindex="0" aria-orientation="vertical" aria-label="${uiText("workbench.shell-page-renderer.resize-directory")}" aria-controls="shell-directory-pane" aria-valuemin="200" aria-valuemax="520" aria-valuenow="228" title="${uiText("workbench.shell-page-renderer.drag-resize-directory-double-click-reset")}"></div>
      <button class="immersive-sidebar-scrim" data-directory-dismiss tabindex="-1" aria-label="${uiText("workbench.shell-page-renderer.collapse-directory")}"></button>
      <div class="mw-frame immersive-plugin-stage" data-plugin-stage data-slot="frame">
        <div class="tab-workspace mw-frame__panel" data-tab-workspace>
          <div class="tab-workspace-panes" data-tab-panes></div>
          <div class="tab-workspace-exclusive" data-tab-exclusive hidden></div>
          <div class="tab-workspace-pool" data-surface-pool hidden>
            ${renderProjectHome(view.project?.display_name || title, primitives, view.project?.project_id, view.first_run, view.home_rows)}
            ${page?.html ?? ""}
            <section class="desktop-work-surface immersive-artifact-surface plugin-stage-shell" data-work-surface="artifacts" data-work-surface-label="${uiText("workbench.artifacts.navigation-name")}" data-artifact-stage-shell data-expanded="false" hidden><div class="plugin-stage-list mw-stage-tree" data-artifact-directory></div><div class="plugin-stage-workspace" data-artifact-stage-workspace hidden><div data-artifact-detail></div></div>${renderHelpDeclarationScript(workbenchSurfaceHelpDeclaration("artifacts"))}</section>
            ${view.project ? renderMaterialsStage() : ""}${renderSessionsStage(view.project?.project_id)}${renderMemoryStage()}
            <section class="desktop-work-surface immersive-market" data-work-surface="market" data-work-surface-label="${uiText("workbench.shell-page-renderer.plugin-market")}" hidden>${renderPluginMarket(primitives, directory)}</section>
            ${settingsSurfaces}
            ${(view.unavailable_plugin_stages ?? []).map(stage => renderUnavailablePluginStage(stage, readText)).join("")}${(view.plugin_stages ?? []).join("")}
            ${declared.html.join("")}
          </div>
        </div>
      </div>
      ${renderSidePanel(primitives, sideTabs, sideViews)}
      ${renderWorkbenchBar(primitives, { sideTabs, sideViews, nav: {
        enabled: enabledPlugins, directory, hostSurfaces: true, projectId: view.project?.project_id,
        rail: renderPluginRail(primitives, enabledPlugins, directory, view.can_manage_project_plugins, view.pinned_plugins),
        projects: renderProjectPanel(view.project ?? null, projectOptions, "__PROJECT_INDEX__", !!view.first_run),
        personal: renderPersonalMenuItems(primitives, !!appearance),
      } })}
      ${renderRuntimePlanDialog({ readText, icon })}${renderSessionsOverlays()}
    </main>
  </div>
  ${renderGlobalSearchOverlay(primitives)}
  <div class="mw-toast toast" data-toast role="status" aria-live="polite"></div>${renderProjectReferenceDialog(readText)}${renderAppearanceNotice(appearance)}${input.complete ?? ""}
  <script src="/assets/molis-work-mainline.js"></script><script src="/assets/molis-work-workbench.js"></script>${knowledgeClientTag()}`;
}

const SHELL_DOCUMENT_PREAMBLE = `<!--
THESIS: 在连续工作区内阅读、记录和执行，内容贴齐标签页，避免浮窗套浮窗。
OWN-WORLD: 用户指定的 Linear × coss 方向；石墨中性色、细分隔线、平面选中、44px 标签栏。
STORY: 左下三个圆去哪里（你、项目、插件），中间说要什么，右下六格随手用；上面只管页签和分屏。
FIRST VIEWPORT: 一张正文，没有框和线；目录默认收起，右边开着的一块块和正文并排，挨着底栏的一边淡掉（决定 101、104）。
FORM: 用户指定 continuous-workspace-v11；保留画布节点、分屏及真实 Plugin 数据与 Runtime 契约。控件短反馈，面板轻淡入，无缩放弹起。
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
-->\n`;

/** Where the document of a project that is not open yet is cut in two. */
const CUT = "<!--opening-->";

/** The shell's whole page: Workbench owns placement while plugin owners retain their own UI and facts. */
export function createWorkbenchShellPageRenderer<TView extends WorkbenchShellPageView>(
  owners: WorkbenchShellPageOwners,
) {
  const { readText, escapeHtml, icon, htmlLang, controlTokenMeta, themeBootstrapScript, prefixLocalLinks, renderWorkbenchDocument } = owners;
  const primitives = { readText, escapeHtml, icon, htmlLang };

  /**
   * The whole page; or, for a project that is not open yet, its two parts (opening-page.ts). `opening` needs only what the catalog and the
   * Manifests say. `opened` goes on from it in the same document, whose head and body element are the first part's.
   */
  function renderMolisWorkWeb(view: TView, controlToken = "", eventCursor?: string, part: "whole" | "opening" | "opened" = "whole"): string {
    const enabledPlugins = shownPagePlugins(view);
    const declared = renderDeclaredStages({
      rendered: view.plugin_stage_surfaces ?? [],
      unavailable: (view.unavailable_plugin_stages ?? []).map(stage => stage.surface),
    });
    const directory = pluginDirectoryFor(view.plugin_directory);
    const places = sidePlaces(directory);
    const selection = resolveShellStageSelection(view, enabledPlugins, directory, declared, places);
    const title = selection.parts?.title ?? "Molis Work";
    const projectOptions = view.projects.length ? view.projects : view.project ? [view.project] : [];
    const appearance = owners.appearance?.current();
    const collection = selection.parts?.collection;
    const widthPreference = directoryWidthPreferenceScript(view.project?.project_id ?? "", collection ?? "current");
    const attributes: WorkbenchDocumentRenderRequest["body_attributes"] = {
      class: "immersive-workbench",
      "data-board-view": collection,
      "data-route-prefix": view.route_prefix,
      "data-project-id": view.project?.project_id || "",
      "data-project-title": view.project?.display_name || null,
      "data-project-plugin-revision": view.project_plugin_revision ?? null,
      "data-workbench-space": view.workbench_space ?? null,
      "data-project-read-only": view.project?.sharing && (view.project.sharing.role === "viewer" || view.project.sharing.readOnly) ? "true" : null,
      "data-team-composer-drafts": view.team_composer_drafts ?? null,
      "data-desktop-shell": "true",
      "data-desktop-surface": selection.initialDesktopSurface,
      "data-page-owner": selection.page?.owner ?? null,
      "data-page-owns-address": selection.parts?.open_stage ? "true" : null,
      "data-page-address-item": selection.parts?.address_item?.item_id ?? null,
      "data-page-address-title": selection.parts?.address_item?.title ?? null,
      "data-page-address-view": selection.parts?.address_item?.view ?? null,
    };
    const body = part === "opening"
      ? renderOpeningFrame(primitives, { name: view.project?.display_name || title, projectId: view.project?.project_id ?? "", rows: view.home_rows === true, sprite: owners.renderIconSprite(),
        bar: { sideTabs: projectSideTabs(enabledPlugins, view.route_prefix, directory), sideViews: { discussion: view.discussion } } }) + CUT
      : (part === "opened" ? CUT + renderOpened(attributes, eventCursor) : "") + renderShellMainBody({
        view, owners, primitives, enabledPlugins, directory, places, declared, selection, projectOptions, title,
        ...(part === "opened" ? { complete: OPENING_BEHIND } : {}),
      });
    const html = renderWorkbenchDocument({
      preamble_html: SHELL_DOCUMENT_PREAMBLE,
      lang: htmlLang(),
      title,
      head_before_title_html: controlTokenMeta(controlToken) + (eventCursor ? `<meta name="molis-work-event-cursor" content="${escapeHtml(eventCursor)}">` : "") + receiveStationText(owners.catalogTextPacks),
      head_html: `<script>${themeBootstrapScript};${widthPreference}</script>
  <link rel="stylesheet" href="__WORKBENCH_CSS__">${appearanceHead(appearance)}`,
      body_attributes: attributes,
      body_html: body,
    });
    const shown = part === "opening" ? html.slice(0, html.indexOf(CUT)) : part === "opened" ? html.slice(html.indexOf(CUT) + CUT.length) : html;
    return prefixLocalLinks(shown, view.route_prefix);
  }
  return { renderMolisWorkWeb };
}



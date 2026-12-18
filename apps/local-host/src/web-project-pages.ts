import { PLUGIN_ROUTE_OWNER_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { hostLog } from "./host-log.js";
import { projectSettingForms } from "./web-catalog-settings.js";
import { installedPluginStages } from "./project-plugin-http.js";
import { directoryEntryEnabled } from "@molis-ai/molis-work-ui-host";
import type { IncomingMessage, ServerResponse } from "node:http";
import { partitionUiDirectory, type ProjectPageRoute } from "./page-routes.js";
import { ActionError, type BoundActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalProjectDatabase } from "./project-database.js";
import { type MolisWorkWebView, type WebViewOptions } from "./web-view.js";
import { PROJECT_SETTINGS_SECTIONS, type LocalWebCatalogRunner } from "./web-project-settings.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";
import { sendLocalWebRefusal } from "./web-http.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ensureProjectPlugins } from "./project-plugins.js";
import { renderProjectRuntimeStages, stageErrorsOf, type ProjectPluginSurfacePorts } from "./project-plugin-stages.js";
import { builtinMarketDirectory, mergePluginDirectories } from "./plugin-directory.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
import { molisWorkOnboardingStatus } from "./onboarding.js";
import { withContextJourneys } from "./context-onboarding-store.js";
import { readStorageSpace } from "@molis-ai/molis-work-storage";

const noInstalledStages = (error: unknown): [] => { hostLog.warn("plugins", "installed_stages_unavailable", error); return []; };

interface StageRouteError {
  readonly status: number;
  readonly code?: string;
}

function sendStageRefusal(response: ServerResponse, failure: StageRouteError): void {
  sendLocalWebRefusal(response, failure.status === 404
    ? new ActionError(failure.code ?? "actions.missing", "Stage content not found", { kind: "not_found", text_key: "workbench.web.error.content-missing" })
    : new ActionError(failure.code ?? "actions.input_invalid", "Invalid stage request", { kind: "invalid", text_key: "common.error.invalid" }));
}

interface StageRoutePayload {
  readonly route_error?: StageRouteError;
}

function asStagePayload(value: unknown): StageRoutePayload | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as StageRoutePayload : null;
}

/** The later view may reflect a membership change since the URL was matched. */
function pageStillShown(match: ProjectPageRoute, view: MolisWorkWebView) {
  match.owner.assertCurrent();
  return directoryEntryEnabled(match.directoryEntry, new Set(view.shown_plugins ?? []));
}

function redirectProjectRules(response: ServerResponse, projectId: string): true {
  const query = new URLSearchParams({ view: "project-rules", project: projectId });
  response.writeHead(302, { location: `/settings/authorizations?${query}`, "cache-control": "no-store" });
  response.end();
  return true;
}

function projectSettingsRequirements(homeDirectory: string | undefined, projectId: string, withCatalog: LocalWebCatalogRunner) {
  return withCatalog({ homeDirectory }, catalog => catalog.projectPluginRequirements(projectId).map(({ plugin_id, installed }) => ({ plugin_id, installed })));
}

async function projectPluginStages(ports: ProjectPluginSurfacePorts, view: MolisWorkWebView,
  configuration: { readonly plugins: readonly string[] }) {
  const record = await ensureProjectPlugins(ports);
  const directory = partitionUiDirectory(record, ports.homeDirectory);
  const runtime = renderProjectRuntimeStages(record, ports.store, { routePrefix: view.route_prefix, shown: view.shown_plugins ?? [...configuration.plugins],
    drawn: view.plugin_stage_surfaces ?? [], views: view.plugin_stage_views, page_owner: view.page_owner, stage_request: view.stage_request, stage_data: view.stage_data,
    ...(ports.homeDirectory ? { homeDirectory: ports.homeDirectory } : {}) });
  return { html: runtime.html, surfaces: runtime.surfaces, unavailable: runtime.unavailable, page: runtime.page,
    directory };
}

async function withProjectPluginSurfaces(view: MolisWorkWebView, input: {
  store: LocalProjectDatabase; projectId: string; homeDirectory: string | undefined;
  configuration: { readonly plugins: readonly string[] };
  pluginServices: Pick<ProjectPluginSurfacePorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems">;
  match: ProjectPageRoute | null;
}): Promise<MolisWorkWebView> {
  const { store, homeDirectory, pluginServices } = input;
  const surfacePorts = { ...pluginServices, store, projectId: input.projectId, actorId: LOCAL_PERSON_ACTOR_ID, escapeHtml,
    translate: (value: string) => value, routePrefix: view.route_prefix };
  const builtin = await projectPluginStages(surfacePorts, view, input.configuration);
  view = { ...view, plugin_stages: [...(view.plugin_stages ?? []), ...builtin.html], plugin_stage_surfaces: [...(view.plugin_stage_surfaces ?? []), ...builtin.surfaces],
    ...(builtin.page ? { page_stage: builtin.page } : {}),
    unavailable_plugin_stages: [...(view.unavailable_plugin_stages ?? []), ...builtin.unavailable] };
  const installed = await installedPluginStages({ store, projectId: input.projectId, homeDirectory, routePrefix: view.route_prefix,
    actorId: LOCAL_PERSON_ACTOR_ID, actions: pluginServices.actions,
    ...(pluginServices.dependencyCheck ? { dependencyCheck: pluginServices.dependencyCheck } : {}) }).catch(noInstalledStages);
  const owner = input.match?.owner;
  const pageItem = owner?.packaged && installed.find(item => item.pluginId === owner.entry.manifest.plugin_uuid && item.stage);
  if (owner?.packaged && !pageItem) throw new ActionError("actions.provider_changed", "Original plugin stage replaced", { text_key: "workbench.installed.error.reopen" });
  const hasFrame = (id: string) => view.plugin_stage_views?.[`project:${id}`]?.projection;
  const forms = await projectSettingForms(store, input.projectId, view.shown_plugins ?? input.configuration.plugins);
  return { ...view, ...(forms.length ? { dynamic_plugin_settings: forms } : {}),
    plugin_stages: [...(view.plugin_stages ?? []), ...installed.flatMap(item => item !== pageItem && item.stage && !hasFrame(item.pluginId) ? [item.stage] : [])],
    unavailable_plugin_stages: [...(view.unavailable_plugin_stages ?? []), ...installed.flatMap(item => item.unavailable ? [item.unavailable] : [])],
    plugin_directory: mergePluginDirectories(installed.map(item => item.directory), builtin.directory, view.plugin_directory ?? [], builtinMarketDirectory(homeDirectory)) };
}

/** Platform project page and project settings HTTP dispatcher; imports no plugin package (PEQ-03). */
export function createLocalProjectPagesHttp(ports: {
  withCatalog: LocalWebCatalogRunner;
  renderer: Pick<ReturnType<typeof createLocalHostWorkbenchRenderer>, "renderMolisWorkProjectSettingsHub" | "renderMolisWorkWeb">;
  pageCsp: string;
}) {
  const { withCatalog: withMolisWorkProjectCatalog, pageCsp: PAGE_CSP } = ports;
  const { renderMolisWorkProjectSettingsHub, renderMolisWorkWeb } = ports.renderer;

  async function settings(request: IncomingMessage, response: ServerResponse, url: URL,
    readWebView: () => MolisWorkWebView | Promise<MolisWorkWebView>, controlToken: string, actions: BoundActionClient,
    homeDirectory?: string,
  ): Promise<boolean> {
    const open = PROJECT_SETTINGS_SECTIONS.get(url.pathname) ?? null;
    if (request.method === "GET" && open) {
      const view = await readWebView();
      if (!view.project) {
        sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.request.that-molis-work-project-was-not-found" }));
        return true;
      }
      const embed = url.searchParams.get("embed") === "1";
      if (open === "rules") return redirectProjectRules(response, view.project.project_id);
      let guidance;
      if (open === "guidance") {
        try { guidance = await actions.invoke(pinnedProjectGuidanceRead, {}); }
        catch (error) { sendLocalWebRefusal(response, error); return true; }
      }
      const html = renderMolisWorkProjectSettingsHub(
        { ...view, project: { ...view.project, plugin_requirements: await projectSettingsRequirements(homeDirectory, view.project.project_id, withMolisWorkProjectCatalog) } },
        guidance, controlToken, open, embed ? open : null,
      );
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff" });
      response.end(html);
      return true;
    }
    return false;
  }

  async function page(request: IncomingMessage, response: ServerResponse, url: URL, readMatch: () => Promise<ProjectPageRoute | null>, options: WebViewOptions,
    homeDirectory: string | undefined, readWebView: (match: ProjectPageRoute | null) => MolisWorkWebView | Promise<MolisWorkWebView>, controlToken: string,
    store?: LocalProjectDatabase,
    pluginServices?: Pick<ProjectPluginSurfacePorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems">,
  ): Promise<boolean> {
    if (request.method !== "GET") return false;
    const match = await readMatch();
    const isRoot = url.pathname === "/";
    if (!isRoot && !match) return false;
    if (!isRoot && match) response.setHeader(PLUGIN_ROUTE_OWNER_HEADER, match.plugin_id);
    if (match?.rejected) { sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" })); return true; }
    const eventCursor = homeDirectory ? await pluginPagesFor(homeDirectory).events.settledCursor(options.projectId ?? null) : undefined;
    let view = await readWebView(match);
    if (!isRoot && match) {
      if (!pageStillShown(match, view)) {
        sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" }));
        return true;
      }
      const stageError = stageErrorsOf(view)?.[match.plugin_id];
      if (stageError) {
        sendLocalWebRefusal(response, stageError);
        return true;
      }
      const routeError = asStagePayload(view.stage_data?.[match.plugin_id])?.route_error;
      if (routeError) {
        sendStageRefusal(response, routeError);
        return true;
      }
    }
    const projectConfiguration = options.project
      ? await withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.projectPluginMembership(options.project!.project_id))
      : null;
    if (projectConfiguration) {
      view = { ...view, enabled_plugins: projectConfiguration.plugins,
        project: view.project && store ? { ...view.project, plugin_requirements: await projectSettingsRequirements(homeDirectory, view.project.project_id, withMolisWorkProjectCatalog) } : view.project };
    }
    if (store) {
      if (!pluginServices) throw new Error("Project plugin action service missing");
      view = await withProjectPluginSurfaces(view, { store, projectId: options.projectId, homeDirectory, configuration: projectConfiguration ?? { plugins: view.shown_plugins ?? [] }, pluginServices, match });
    }
    if (!isRoot && match && !view.page_stage) view = { ...view, initial_plugin: match.owner.entry.manifest.plugin_uuid };
    if (url.searchParams.has("openPlugin")) view = { ...view, initial_plugin: url.searchParams.get("openPlugin") || undefined };
    match?.owner.assertCurrent();
    if (homeDirectory && view.project && view.project.project_id !== PERSONAL_SPACE_PROJECT_ID && readStorageSpace(homeDirectory)?.kind === "team")
      view = { ...view, team_composer_drafts: true };
    // The personal space's first card stands while the first run has not ended, and takes up the round the person left part-way.
    if (homeDirectory && view.project?.project_id === PERSONAL_SPACE_PROJECT_ID
      && molisWorkOnboardingStatus(homeDirectory, view.projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID).length).first_run_required)
      view = { ...view, first_run: { resume: withContextJourneys(homeDirectory, store => store.latestIncomplete()) } };
    const html = renderMolisWorkWeb(view, controlToken, eventCursor);
    match?.owner.assertCurrent();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP });
    response.end(html);
    return true;
  }

  return { settings, page };
}

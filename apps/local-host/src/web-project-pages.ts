import { PLUGIN_ROUTE_OWNER_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { localizeWebErrorMessage } from "./ui-error-words.js";
import { hostLog } from "./host-log.js";
import { projectSettingForms } from "./web-catalog-settings.js";
import { installedPluginStages } from "./project-plugin-http.js";
import { directoryEntryEnabled } from "@molis-ai/molis-work-ui-host";
import { renderPluginFrameSurface } from "@molis-ai/molis-work-app-workbench";
import type { StagePageModel } from "@molis-ai/molis-work-contracts/platform/ui";
import type { IncomingMessage, ServerResponse } from "node:http";
import { artifactProducerSources, declaredArtifactTypes } from "./artifact-type-registry.js";
import { partitionUiDirectory, type ProjectPageRoute } from "./page-routes.js";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { ActionError, type BoundActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalProjectDatabase } from "./project-database.js";
import { renderProjectArtifactContext } from "./artifact-library-http.js";
import type { ReadArtifactDisplay } from "./artifact-display-words.js";
import { lookingForArea, type MolisWorkWebView, type WebViewOptions } from "./web-view.js";
import { PROJECT_SETTINGS_SECTIONS, type LocalWebCatalogRunner } from "./web-project-settings.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { installedStageSection, renderWorkbenchRefreshDocument, type createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";
import { sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ensureProjectPlugins } from "./project-plugins.js";
import { projectHomeStageLocation, renderProjectRuntimeStages, stageErrorsOf, type RuntimeStageOwner, type ProjectPluginSurfacePorts } from "./project-plugin-stages.js";
import { builtinMarketDirectory, mergePluginDirectories } from "./plugin-directory.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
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
  readonly artifact_subject_id?: string | null;
  readonly body_attributes?: Readonly<Record<string, string | boolean | null | undefined>>;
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

/** Package markup crosses the frame boundary with its own stage data and public drawing primitives. */
function renderOwnedPageSurface(owner: RuntimeStageOwner, surface: string, stage: StagePageModel, data: unknown, request: Readonly<Record<string, string>>) {
  owner.assertCurrent();
  const model = owner.packaged ? { route_prefix: stage.route_prefix, shown_plugins: stage.shown_plugins, primitives: stage.primitives } : stage;
  if (!owner.view.render) throw new ActionError("actions.unavailable", "This view does not provide a server document", { text_key: "workbench.plugin-page.error.unavailable" });
  const html = owner.view.render({ contribution_id: owner.view.descriptor.contribution_id, surface, model: { ...model, data, request } });
  owner.assertCurrent();
  return html;
}

/** A package's directory is inert in the shell. Opening its frame checks the same producer that drew it. */
export function renderPackageDirectoryPanels(owner: RuntimeStageOwner, surfaces: readonly string[], stage: StagePageModel, data: unknown) {
  const { manifest } = owner.entry, id = manifest.plugin_uuid;
  return surfaces.map(surface => {
    const html = renderOwnedPageSurface(owner, surface, stage, data, stage.request ?? {});
    const mount = { contribution_id: owner.view.descriptor.contribution_id, surface, target_slot_id: "workbench.directory" };
    return html.trim() ? renderPluginFrameSurface(html, id, manifest.name, false, false, id, mount, manifest.plugin_uuid, owner.producer, true) : "";
  }).join("");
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
  configuration: { readonly plugins: readonly string[] },
  model: (projectPluginId: string, view: MolisWorkWebView) => unknown) {
  const record = await ensureProjectPlugins(ports);
  const directory = partitionUiDirectory(record, ports.homeDirectory);
  const stageView = { ...view, plugin_directory: mergePluginDirectories(directory, view.plugin_directory ?? [], builtinMarketDirectory(ports.homeDirectory)) };
  const runtime = renderProjectRuntimeStages(record, ports.store, { routePrefix: view.route_prefix, shown: view.shown_plugins ?? [...configuration.plugins],
    drawn: view.plugin_stage_surfaces ?? [], views: view.plugin_stage_views, page_owner: view.page_owner, model: projectPluginId => model(projectPluginId, stageView),
    ...(ports.homeDirectory ? { homeDirectory: ports.homeDirectory } : {}) });
  return { html: runtime.html, panels: runtime.panels, overlays: runtime.overlays, surfaces: runtime.surfaces, unavailable: runtime.unavailable, page: runtime.page,
    directory };
}

async function withProjectPluginSurfaces(view: MolisWorkWebView, input: {
  store: LocalProjectDatabase; projectId: string; homeDirectory: string | undefined;
  configuration: { readonly plugins: readonly string[] };
  pluginServices: Pick<ProjectPluginSurfacePorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems">;
  match: ProjectPageRoute | null;
  stageModel: (projectPluginId: string, view: MolisWorkWebView) => StagePageModel;
}): Promise<MolisWorkWebView> {
  const { store, homeDirectory, pluginServices } = input;
  const surfacePorts = { ...pluginServices, store, projectId: input.projectId, actorId: LOCAL_PERSON_ACTOR_ID, escapeHtml,
    translate: (value: string) => value, routePrefix: view.route_prefix };
  const builtin = await projectPluginStages(surfacePorts, view, input.configuration, input.stageModel);
  view = { ...view, plugin_stages: [...(view.plugin_stages ?? []), ...builtin.html], plugin_stage_surfaces: [...(view.plugin_stage_surfaces ?? []), ...builtin.surfaces],
    plugin_panels: { ...view.plugin_panels, ...builtin.panels }, plugin_overlays: [...(view.plugin_overlays ?? []), ...builtin.overlays],
    ...(builtin.page ? { page_stage: builtin.page } : {}),
    unavailable_plugin_stages: [...(view.unavailable_plugin_stages ?? []), ...builtin.unavailable] };
  const installed = await installedPluginStages({ store, projectId: input.projectId, homeDirectory, routePrefix: view.route_prefix,
    actorId: LOCAL_PERSON_ACTOR_ID, actions: pluginServices.actions,
    ...(pluginServices.dependencyCheck ? { dependencyCheck: pluginServices.dependencyCheck } : {}) }).catch(noInstalledStages);
  const owner = input.match?.owner;
  const pageItem = owner?.packaged && installed.find(item => item.pluginId === owner.entry.manifest.plugin_uuid && item.stage);
  if (owner?.packaged && !pageItem) throw new ActionError("actions.provider_changed", "Original plugin stage replaced", { text_key: "workbench.installed.error.reopen" });
  if (owner?.view.render && pageItem) {
    const key = owner.entry.manifest.plugin_uuid, main = projectHomeStageLocation(owner.entry.manifest, owner.view);
    if (!main) throw new ActionError("actions.unavailable", "Plugin has no available main stage", { text_key: "workbench.web.error.no-page" });
    const body = renderOwnedPageSurface(owner, main.surface, input.stageModel(key, view), view.stage_data?.[key], view.stage_request?.[key] ?? {});
    view = { ...view, page_stage: { owner: key, parts: { open_stage: true, title: pageItem.label },
      html: installedStageSection({ pluginId: key, label: pageItem.label,
        prefix: view.route_prefix, installation: owner.installation, html: body }), before_global_search: "", after_global_search: "" } };
  }
  const hasFrame = (id: string) => view.plugin_stage_views?.[`project:${id}`]?.projection;
  const forms = await projectSettingForms(store, input.projectId, view.shown_plugins ?? input.configuration.plugins);
  return { ...view, ...(forms.length ? { dynamic_plugin_settings: forms } : {}),
    plugin_stages: [...(view.plugin_stages ?? []), ...installed.flatMap(item => item !== pageItem && item.stage && !hasFrame(item.pluginId) ? [item.stage] : [])],
    unavailable_plugin_stages: [...(view.unavailable_plugin_stages ?? []), ...installed.flatMap(item => item.unavailable ? [item.unavailable] : [])],
    plugin_directory: mergePluginDirectories(installed.map(item => item.directory), builtin.directory, view.plugin_directory ?? [], builtinMarketDirectory(homeDirectory)) };
}

async function readSubjectArtifactContext(subjectId: string, actions: BoundActionClient, readArtifactDisplay: ReadArtifactDisplay, projectId?: string, home?: string) {
  let html: string | undefined, outputs = 0;
  let inputs: Array<{ version_uuid: string; version: number | null; title: string | null; state: "available" | "unavailable" | "archived" | "missing"; reason: string | null }> = [];
  try {
    const { embeds } = await lookingForArea(() => actions.invoke(artifactsActions.subjectEmbeds, { subject_id: subjectId, supported_types: declaredArtifactTypes(artifactProducerSources(projectId, home)) }));
    const delivered = embeds.filter(embed => embed.relationship === "output");
    html = await renderProjectArtifactContext(delivered, readArtifactDisplay);
    outputs = delivered.length;
    inputs = embeds.filter(embed => embed.relationship === "input" && embed.view.requested).map(embed => {
      const selected = embed.view.selected;
      return { version_uuid: embed.view.requested!.version_uuid, version: selected?.version ?? null, title: selected?.title ?? null,
        state: !selected ? "missing" : selected.availability !== "available" ? "unavailable" : selected.lifecycle_state === "archived" ? "archived" : "available",
        reason: selected?.unavailable_reason ?? null };
    });
  } catch (error) {
    if (!(error instanceof ActionError) || !["actions.plugin_disabled", "actions.forbidden", "actions.missing"].includes(error.code)) throw error;
    html = `<p class="empty-state" data-artifact-unavailable>${escapeHtml(localizeWebErrorMessage(error, "common.error.unavailable"))}</p>`;
  }
  return { subject_id: subjectId, ...(html === undefined ? {} : { html, outputs, inputs }) };
}

async function withStageArtifactContexts(view: MolisWorkWebView, artifactActions: BoundActionClient, readArtifactDisplay: ReadArtifactDisplay, homeDirectory?: string, frameOwner?: string): Promise<MolisWorkWebView> {
  if (!view.stage_data) return view;
  const next: Record<string, unknown> = { ...view.stage_data };
  let changed = false;
  for (const [key, value] of Object.entries(view.stage_data)) {
    if (key === frameOwner || !view.plugin_stage_views?.[`project:${key}`]?.render) continue;
    const payload = asStagePayload(value);
    if (!payload?.artifact_subject_id) continue;
    const artifact_context = await readSubjectArtifactContext(payload.artifact_subject_id, artifactActions, readArtifactDisplay, view.project?.project_id, homeDirectory);
    next[key] = { ...payload, artifact_context };
    changed = true;
  }
  return changed ? { ...view, stage_data: next } : view;
}

/** Platform project page, declared fragment, and project settings HTTP dispatcher; imports no plugin package (PEQ-03). */
export function createLocalProjectPagesHttp(ports: {
  withCatalog: LocalWebCatalogRunner;
  renderer: Pick<ReturnType<typeof createLocalHostWorkbenchRenderer>, "renderMolisWorkProjectSettingsHub" | "renderMolisWorkWeb" | "declaredStageModel">;
  pageCsp: string;
}) {
  const { withCatalog: withMolisWorkProjectCatalog, pageCsp: PAGE_CSP } = ports;
  const { renderMolisWorkProjectSettingsHub, renderMolisWorkWeb, declaredStageModel } = ports.renderer;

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

  async function fragments(request: IncomingMessage, response: ServerResponse, url: URL, readMatch: () => Promise<ProjectPageRoute | null>,
    readWebView: (match: ProjectPageRoute) => MolisWorkWebView | Promise<MolisWorkWebView>, artifactActions: BoundActionClient,
    readArtifactDisplay: ReadArtifactDisplay, homeDirectory?: string,
  ): Promise<boolean> {
    if (request.method !== "GET") return false;
    const match = await readMatch();
    if (!match || (match.kind !== "fragment" && match.kind !== "refresh_document")) return false;
    response.setHeader(PLUGIN_ROUTE_OWNER_HEADER, match.plugin_id);
    if (match.rejected) {
      const status = match.kind === "fragment" && !url.searchParams.has(match.rejected.param) ? 404 : 400;
      sendLocalWebRefusal(response, status === 404
        ? new ActionError("actions.missing", "Page content missing", { text_key: "workbench.web.error.content-missing" })
        : new ActionError("actions.input_invalid", "Invalid page parameters", { text_key: "common.error.invalid" }));
      return true;
    }
    const { owner } = match;
    const view = await readWebView(match);
    if (!pageStillShown(match, view)) {
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Page content missing", { text_key: "workbench.web.error.content-missing" }));
      return true;
    }
    const stageError = stageErrorsOf(view)?.[match.plugin_id];
    if (stageError) {
      sendLocalWebRefusal(response, stageError);
      return true;
    }
    const rawStage = view.stage_data?.[match.plugin_id];
    const payload = asStagePayload(rawStage);
    if (payload?.route_error) {
      sendStageRefusal(response, payload.route_error);
      return true;
    }
    if (!owner.view.render) {
      sendLocalWebJson(response, 200, { data: rawStage, request: view.stage_request?.[match.plugin_id] });
      return true;
    }
    const stageData = !owner.packaged && payload?.artifact_subject_id
      ? { ...payload, artifact_context: await readSubjectArtifactContext(payload.artifact_subject_id, artifactActions, readArtifactDisplay, view.project?.project_id, homeDirectory) }
      : rawStage;
    const rendered = renderOwnedPageSurface(owner, match.route_id, declaredStageModel(match.plugin_id, view), stageData, match.params);
    if (!rendered && match.kind === "fragment") {
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Page content missing", { text_key: "workbench.web.error.content-missing" }));
      return true;
    }
    const html = match.kind === "refresh_document"
      ? renderWorkbenchRefreshDocument({ body_html: rendered, body_attributes: !owner.packaged ? payload?.body_attributes ?? {} : {} })
      : rendered;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'self'", "x-content-type-options": "nosniff" });
    response.end(html);
    return true;
  }

  async function page(request: IncomingMessage, response: ServerResponse, url: URL, readMatch: () => Promise<ProjectPageRoute | null>, options: WebViewOptions,
    homeDirectory: string | undefined, readWebView: (match: ProjectPageRoute | null) => MolisWorkWebView | Promise<MolisWorkWebView>, controlToken: string, artifactActions: BoundActionClient,
    readArtifactDisplay: ReadArtifactDisplay, store?: LocalProjectDatabase,
    pluginServices?: Pick<ProjectPluginSurfacePorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems">,
  ): Promise<boolean> {
    if (request.method !== "GET") return false;
    const match = await readMatch();
    const isRoot = url.pathname === "/";
    if (!isRoot && (!match || match.kind !== "page")) return false;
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
    if (store) view = await withStageArtifactContexts(view, artifactActions, readArtifactDisplay, homeDirectory, match?.owner.packaged ? match.plugin_id : undefined);
    if (store) {
      if (!pluginServices) throw new Error("Project plugin action service missing");
      view = await withProjectPluginSurfaces(view, { store, projectId: options.projectId, homeDirectory, configuration: projectConfiguration ?? { plugins: view.shown_plugins ?? [] }, pluginServices, match, stageModel: declaredStageModel });
    }
    if (!isRoot && match && !view.page_stage) view = { ...view, initial_plugin: match.owner.entry.manifest.plugin_uuid };
    if (url.searchParams.has("openPlugin")) view = { ...view, initial_plugin: url.searchParams.get("openPlugin") || undefined };
    match?.owner.assertCurrent();
    if (homeDirectory && view.project && view.project.project_id !== PERSONAL_SPACE_PROJECT_ID && readStorageSpace(homeDirectory)?.kind === "team")
      view = { ...view, team_composer_drafts: true };
    const html = renderMolisWorkWeb(view, controlToken, eventCursor);
    match?.owner.assertCurrent();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP });
    response.end(html);
    return true;
  }

  return { settings, fragments, page };
}

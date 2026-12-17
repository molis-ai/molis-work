import { serveShellEvents } from "./attention-http.js";
import { renderPackageDirectoryPanels } from "./web-project-pages.js";
import { webSurfaceSession } from "./web-sessions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { actionPermission } from "./permission-host.js";
import { handleSkillSettingsHttp } from "./agent-definitions/skill-settings-http.js";
import { handleKitSettingsHttp } from "./kit-settings-http.js";
import { handlePluginConsentSettingsHttp } from "./plugin-consent-settings-http.js";
import { ownerUnavailableCard, refusedOwner, sendOwnerUnavailablePage, withOwnerUnavailablePage } from "./web-owner-unavailable.js";
import { isHomePluginStoreRefusal, withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { agentDefinitionsFor } from "./agent-definitions/agent-definitions.js";
import { builtinRegistrations } from "./agent-definitions/builtin-agents.js";
import { modelRoundLocale } from "./reply-language.js";
import { handleAgentDefinitionsHttp } from "./agent-definitions/agent-definitions-http.js";
import { HOSTED_PART_ROUTES, PLATFORM_SURFACE_ROUTES } from "./platform-surface-routes.js";
import { bindLocalWebAction, bindLocalWebActions, bindWebEntryActions, localPersonCaller, localWebActionContext } from "./local-web-actions.js";
import { arriveAtProjectPage } from "./web-settings-arrival.js";
import { ARTIFACT_ACTION_PERMISSIONS } from "@molis-ai/molis-work-module-artifacts";
import { readArtifactDisplayFor } from "./artifact-display-words.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { readStorageSpace, sqliteErrorName } from "@molis-ai/molis-work-storage";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import type { WebServerOptions, ResolvedWebRequest } from "./web-types.js";
import type { LocalWebComposition } from "./web-composition.js";
import { redirectProjectShellEvents, sendLocalWebNotFound, sendLocalWebRefusal } from "./web-http.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "./ui-error-words.js";
import fs from "node:fs";
import type { MolisWorkPtyHost } from "@molis-ai/molis-work-service-runtime-host";
import { cachedMolisWorkWebView, type MolisWorkWebView, type MolisWorkWebViewCache } from "./web-view.js";
import { readCatalogAccess } from "./team-catalog-access.js";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ensureProjectPlugins } from "./project-plugins.js";
import { handleSurfaceHomeHttp } from "./surface-home-http.js";
import { handleSurfaceAttentionHttp } from "./surface-position-http.js";
import { handleSurfaceSlotHttp } from "./surface-slot-http.js";
import { UI_LANGUAGE_PREVIEW_HEADER } from "./web-ui-preference.js";
import { readRuntimeStageData, renderPartitionPluginStages, stageEntryFor, runtimeStageOwner, setStageErrors, shownRuntimeOwners, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { handlePluginStageFragmentHttp } from "./plugin-stage-fragment-http.js";
import { handleSubjectContextHttp } from "./subject-context-http.js";
import { declaredStageRequests } from "./project-stage-data.js";
import { matchPageRoute, type ProjectPageRoute } from "./page-routes.js";
import { handleLocalProjectReferenceHttp } from "./web-project-reference.js";
import { handleAutomationRecommendationsHttp } from "./automation-recommendations-http.js";
import { isCatalogIndexPath, resolveWebRequest } from "./web-routing.js";
import { catalogErrors } from "./project-catalog-contract.js";
import { projectOrNull } from "./catalog-lookup.js";
import { effectivePageDirectory } from "./plugin-directory.js";
import { defaultNavigationPinSeed, readNavigationPins } from "./navigation-pins-store.js";
import { dispatchWebRoutes, type WebRequestContext, type WebRoute } from "./web-route-table.js";
import { assistantPortsFor, CATALOG_INDEX_ROUTES } from "./web-catalog-index-routes.js";
import { projectPluginServices, projectRequestContext, projectRoutePrefix, readProjectUi, type ProjectRequestContext, type ProjectRuntimeContext } from "./web-project-context.js";
import type { MolisWorkProjectRuntime } from "./project-host.js";
import type { ProjectPluginSurfacePorts } from "./project-plugin-stages.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { handleProjectReviewHttp } from "./project-review-entry.js";
import {
  agentReviewsRoute, boardRoute, directoryGrantRoute, pluginPageRoute, directoryRoutes, homeDockRoute, installedPluginsRoute, projectAssistantRoutes, projectNotFoundRoute,
  projectProbeRoutes, projectRuntimeRoute, projectWriteCheckersRoute, runtimePluginsRoute, sideFilesRoute, sideViewRoute,
  workspaceMembershipRoute,
} from "./web-project-platform-routes.js";

/**
 * Every web request after the local control guard (docs/system/CALL-CHAINS.md chain 1, step 4). Home plugin HTTP answers
 * first; the path then resolves to the chooser (CATALOG_INDEX_ROUTES) or one project (PROJECT_ROUTES, then the routes in
 * its open runtime, PROJECT_RUNTIME_ROUTES). Each table is tried in order, and its last entry answers everything left.
 */
export async function handleMolisWorkWebRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  serverOptions: WebServerOptions,
  runtimeIntegrations: RuntimeIntegrationService,
  webService: MolisWorkWebServiceManager,
  pageToken: string,
  webViewCache: MolisWorkWebViewCache,
  ptyHost: MolisWorkPtyHost,
  webUrl: string,
  localHost: MolisWorkLocalHost,
  composition: LocalWebComposition,
  agentHost: AgentHost,
  agentReady: () => Promise<void>,
): Promise<void> {
  const handle = async () => {
    const context: WebRequestContext = { request, response, url, serverOptions, runtimeIntegrations, webService, controlToken: pageToken, webViewCache,
      ptyHost, webUrl, localHost, composition, agentHost, agentReady };
    if (request.method === "GET" && url.pathname === "/api/events" && serverOptions.homeDirectory) {
      const reader = localPersonCaller(undefined, [], webSurfaceSession());
      serveShellEvents(request, response, pluginPagesFor(serverOptions.homeDirectory).events,
        partition => localHost.overviewReadable(reader, [partition]).includes(partition),
        serverOptions.assertAccountCurrent);
      return;
    }
    if (await dispatchWebRoutes(HOSTED_PART_ROUTES, context)) return;
    const resolved = await resolveOrChooser(context);
    if (!resolved) return;
    // Every registered prompt and role, and the person's edits of them: one register per Home, whichever page asks.
    if (serverOptions.homeDirectory && url.pathname.startsWith("/api/agent-definitions/")
      && await handleAgentDefinitionsHttp(request, response, url, agentDefinitionsFor(serverOptions.homeDirectory, builtinRegistrations), localHost.permissions?.service, modelRoundLocale(serverOptions.homeDirectory), {
        assertAccountCurrent: serverOptions.assertAccountCurrent,
        assertHostRunning: () => { if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" }); },
      })) return;
    if (url.pathname.startsWith("/api/skills/") && await handleSkillSettingsHttp(request, response, url, localHost)) return;
    if (url.pathname.startsWith("/api/kit/") && await handleKitSettingsHttp(request, response, url, localHost)) return;
    if (resolved.kind === "catalog_index") {
      const assistant = serverOptions.homeDirectory ? assistantPortsFor(serverOptions.homeDirectory, composition, localHost, agentHost, agentReady) : null;
      await withOwnerUnavailablePage(context, null, () => dispatchWebRoutes(CATALOG_INDEX_ROUTES, { ...context, projects: resolved.projects, projectCount: resolved.projectCount, assistant }));
      return;
    }
    if (resolved.kind === "project_not_found") {
      sendProjectNotFound(response, resolved.gone === true);
      return;
    }
    if (resolved.kind === "page_not_found") {
      sendLocalWebNotFound(request, response);
      return;
    }
    const scopedStream = url.pathname !== resolved.pathname && resolved.pathname === "/api/events";
    url.pathname = resolved.pathname;
    if (request.method === "GET" && scopedStream) {
      redirectProjectShellEvents(request, response);
      return;
    }
    await withOwnerUnavailablePage(context, resolved.options.project?.project_id ?? null, async () => {
      await refuseUnreadablePluginLedger(context);
      await dispatchWebRoutes(PROJECT_ROUTES, projectRequestContext(context, resolved.options));
    });
  };
  return handle();
}

/**
 * Every project's installations are kept in the Home's one install table (batch 109): while that table cannot be opened, a project's page is
 * the Home plugin ledger's recovery page (RAC-402, RAC-404), not a workbench that reads as nothing installed. Only the ledger's own refusal
 * is passed on; the Home's other start failures are its own entries' to report.
 */
async function refuseUnreadablePluginLedger({ request, url, serverOptions }: WebRequestContext): Promise<void> {
  if (request.method !== "GET" || url.pathname.startsWith("/api/") || !serverOptions.homeDirectory) return;
  try {
    withReadOnlyHomePluginStore(serverOptions.homeDirectory, () => undefined);
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) throw error;
  }
}

function sendProjectNotFound(response: ServerResponse, gone: boolean): void {
  // An open tab stops only when the catalog confirms its project is gone (BL-attention-404-by-code).
  sendLocalWebRefusal(response, gone
    ? catalogErrors.project_not_found("Project no longer in catalog", { key: "workbench.request.that-molis-work-project-was-not-found" })
    : new ActionError("actions.missing", "Project route not found", { text_key: "workbench.request.that-molis-work-project-was-not-found" }));
}

async function respondIfProjectDeleted({ request, response, options, composition }: ProjectRequestContext): Promise<boolean> {
  if (request.method !== "GET" || !options.project || response.headersSent) return false;
  // Deletion commits the catalog first. A request that already resolved the original path can arrive after the directory moves.
  const project = await composition.withCatalog({ homeDirectory: options.homeDirectory }, catalog => projectOrNull(catalog, options.projectId));
  if (project) return false;
  sendProjectNotFound(response, true);
  return true;
}

/**
 * The project list, or (when it cannot be read) the chooser saying so: the chooser is the way in, and the personal space still opens. When
 * the catalog is refused for its version or an upgrade (U3 design §2.4), a page in a project gets the card in its place; the Home's own pages
 * still open with no projects, and one that needs the list meets the same refusal and the same card.
 */
async function resolveOrChooser(context: WebRequestContext): Promise<ResolvedWebRequest | null> {
  const { request, response, url, serverOptions, composition, controlToken } = context;
  try {
    return await resolveWebRequest(serverOptions, url.pathname, composition.withCatalog);
  } catch (error) {
    const owner = refusedOwner(serverOptions.homeDirectory, error);
    if (owner?.block.kind === "projects") {
      if (url.pathname !== "/" && isCatalogIndexPath(url.pathname)) return { kind: "catalog_index", projects: [], projectCount: 0 };
      if (request.method !== "GET" || url.pathname.includes("/api/")) throw error;
      sendOwnerUnavailablePage(context, ownerUnavailableCard(owner, null, url.pathname + url.search, serverOptions.homeDirectory), null);
      return null;
    }
    if (request.method !== "GET" || url.pathname !== "/" || !serverOptions.homeDirectory) throw error;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": composition.PAGE_CSP });
    response.end(composition.workbenchRenderer.renderMolisWorkProjectIndex([], controlToken,
      { eventCursor: pluginPagesFor(serverOptions.homeDirectory).events.cursor, now: new Date().toISOString(), last_project_id: null, opened: {}, load_error: true }));
    return null;
  }
}

/** A project request before its runtime opens; the last entry opens it and runs PROJECT_RUNTIME_ROUTES there. */
const PROJECT_ROUTES: readonly WebRoute<ProjectRequestContext>[] = [
  { id: "automation-recommendations", handle: handleAutomationRecommendationsHttp },
  { id: "settings-arrival", handle: ({ request, response, url, options, serverOptions }) => arriveAtProjectPage(request, response, url,
    options.project ? { project_id: options.project.project_id, routePrefix: options.routePrefix ?? "" } : null,
    serverOptions.homeDirectory) },
  { id: "database-missing", handle: async context => {
    const { response, url, options } = context;
    if (fs.existsSync(options.databasePath)) return false;
    if (await respondIfProjectDeleted(context)) return true;
    if (url.pathname.startsWith("/api/")) {
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Project database missing", { text_key: "common.error.not-found" }));
    } else {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end(`${readWorkbenchText("workbench.request.project-database-missing", null, textArgs({ path: options.databasePath }))}\n`);
    }
    return true;
  } },
  ...HOSTED_PART_ROUTES,
  { id: "surface-home", handle: handleSurfaceHomeHttp },
  { id: "surface-attention", handle: handleSurfaceAttentionHttp },
  { id: "surface-slot", handle: handleSurfaceSlotHttp },
  pluginPageRoute, directoryGrantRoute,
  { id: "project-plugin-consents", handle: context => handlePluginConsentSettingsHttp(context, context.hostReference) },
  sideViewRoute,
  sideFilesRoute,
  { id: "project-runtime", handle: async context => {
    const preview = context.request.headers[UI_LANGUAGE_PREVIEW_HEADER] !== undefined;
    if (preview && !context.localHost.projects().some(project => project.storage_key === context.hostReference.storage_key && project.state === "ready")) {
      sendLocalWebRefusal(context.response, new ActionError("actions.conflict", "Project closed during language preview", { text_key: "workbench.language.project-closed" })); return true;
    }
    try {
      await context.localHost.withProject(context.hostReference, runtime =>
        dispatchWebRoutes(PROJECT_RUNTIME_ROUTES, projectRuntimeContext(context, runtime)));
    } catch (error) {
      const missing = sqliteErrorName(error) === "SQLITE_CANTOPEN" || (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      if (!missing || fs.existsSync(context.options.databasePath) || !await respondIfProjectDeleted(context)) throw error;
    }
    return true;
  } },
];

/** The ports of the project's open runtime, built in the order the page needs them. */
function projectRuntimeContext(context: ProjectRequestContext, runtime: MolisWorkProjectRuntime): ProjectRuntimeContext {
  const { localHost, hostReference, options } = context;
  const { store, artifacts, processItems } = runtime;
  const homeActions = bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS);
  const webEntryActions = bindWebEntryActions(localHost, hostReference, context.request);
  const pluginServices = projectPluginServices(context);
  const pluginPorts: ProjectPluginSurfacePorts = { ...pluginServices, routeCaller: () => localWebActionContext(localHost, hostReference, LOCAL_OWNER_PERMISSIONS), store, artifacts, processItems, projectId: options.projectId, routePrefix: projectRoutePrefix(options),
    actorId: LOCAL_PERSON_ACTOR_ID, escapeHtml: (value) => String(value) };
  let route: Promise<ProjectPageRoute | null> | undefined;
  const readPageRoute = () => route ??= readProjectUi(context).then(async ({ state, directory }) =>
    matchPageRoute(context.url, state, directory, await context.shownPlugins(options.projectId)));
  const withoutView = { ...context, readPageRoute, store, homeActions, webEntryActions, pluginServices, pluginPorts, readArtifactDisplay: readArtifactDisplayFor({ store, localHost, hostReference }) };
  return { ...withoutView, readWebView: projectWebView(withoutView) };
}

/** What the project page shows: the shell view and the stages of the plugins this project shows (PEQ-01, PEQ-03). */
function projectWebView({ options, webViewCache, localHost, hostReference, shownPluginSelection, shownPluginsFresh, composition, pluginPorts, serverOptions }: Omit<ProjectRuntimeContext, "readWebView">,
  { scope = "shell", projectOpen = false }: { scope?: "shell" | "page"; projectOpen?: boolean } = {}) {
  return async (pageMatch?: ProjectPageRoute | null): Promise<MolisWorkWebView> => {
    let view = await cachedMolisWorkWebView(webViewCache, options);
    // The page, its refresh and its fragments use the current membership and the project halves supplied by the Host.
    const { shown, revision } = scope === "page" ? { shown: await shownPluginsFresh(options.projectId), revision: undefined }
      : await shownPluginSelection(options.projectId, projectOpen);
    view = { ...view, shown_plugins: shown, project_plugin_revision: revision };
    if (scope === "shell" && serverOptions.homeDirectory && readStorageSpace(serverOptions.homeDirectory)?.kind === "team") {
      const access = await readCatalogAccess(serverOptions.homeDirectory);
      view = { ...view, can_manage_project_plugins: access.allows("manageProjectPlugins"),
        project: view.project && { ...view.project, can_delete: access.allows("deleteProject") } };
    }
    // Each shown plugin's stage reads its own data, as the person and with only that read's permissions (T-133).
    // A stage is given only the request parameters it names in `stage_data.input`, from its own plugin's declared page route (T-116).
    const owner = pageMatch && shown.includes(pageMatch.plugin_id) ? pageMatch.owner : undefined;
    const stage_request = pageMatch && owner ? declaredStageRequests(shown, { ...pageMatch, ...owner.entry }) : {};
    view = { ...view, ...(pageMatch && !pageMatch.rejected ? { page_owner: pageMatch.plugin_id } : {}),
      ...(Object.keys(stage_request).length > 0 ? { stage_request } : {}) };
    const plugins = await ensureProjectPlugins(pluginPorts, projectOpen ? "open" : "refresh");
    const stagePlugins = scope === "page" ? shown.filter(id => id === pageMatch?.plugin_id) : shown;
    const prepared = await readRuntimeStageData(plugins, stagePlugins,
      (action, owner) => bindLocalWebAction(localHost, hostReference, action, { stage_read: ownerRead(owner) }), stage_request, owner,
      scope === "shell" ? (captured, surfaces, data) => renderPackageDirectoryPanels(captured, surfaces,
        composition.workbenchRenderer.declaredStageModel(captured.entry.manifest.plugin_uuid, view), data) : undefined, view.route_prefix);
    const pinned_plugins = serverOptions.homeDirectory
      ? readNavigationPins(serverOptions.homeDirectory, () => defaultNavigationPinSeed(effectivePageDirectory(undefined, serverOptions.homeDirectory)))
      : undefined;
    view = { ...view, stage_data: prepared.data, plugin_stage_views: prepared.views, plugin_directory: effectivePageDirectory(options.projectId, serverOptions.homeDirectory),
      ...(pinned_plugins !== undefined ? { pinned_plugins } : {}) };
    // A fragment consumes its matched owner's data, not the other stages or the Home shell.
    if (scope === "page") return setStageErrors(view, prepared.errors);
    const partitionStages = renderPartitionPluginStages(prepared.entries.filter(entry => !entry.workbench), { views: prepared.views, page_owner: view.page_owner, directory: view.plugin_directory,
      model: id => composition.workbenchRenderer.declaredStageModel(id, view) });
    return setStageErrors({ ...view, plugin_stages: partitionStages.html, plugin_panels: { ...partitionStages.panels, ...prepared.panels }, plugin_overlays: partitionStages.overlays,
      plugin_stage_surfaces: partitionStages.surfaces, ...(partitionStages.page ? { page_stage: partitionStages.page } : {}), unavailable_plugin_stages: partitionStages.unavailable }, prepared.errors);
  };
}

/** The running owner a page read is bound for: the person's client then reaches only that owner's own declared reads (PG-060). */
const ownerRead = (owner: RuntimeStageOwner) => ({ manifest: owner.entry.manifest, install_id: owner.install_id, installation_generation: owner.installation_generation,
  scope: owner.scope, assertCurrent: owner.assertCurrent });

/** The person in this project, capped by one plugin's permissions and reaching each provider by its own authority (PG-008). */
const asPerson = ({ localHost, hostReference }: ProjectRuntimeContext, permissions: readonly string[]) => bindLocalWebActions(localHost, hostReference, permissions);

/** The project settings pages, the platform's guidance among them (contract-design §9). */
const projectSettingsRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "project-settings", handle: ({ request, response, url, readWebView, controlToken, webEntryActions, composition, serverOptions }) =>
    composition.projectPagesHttp.settings(request, response, url, readWebView, controlToken, webEntryActions, serverOptions.homeDirectory) },
];

/** The stages the project page redraws in place, and the home dock's judgment; both drop the page's cached view when they change it. */
const pageOwnerRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "plugin-stage", handle: ({ request, response, url, webViewCache, options, composition, shownPlugins, localHost, hostReference, pluginPorts, readArtifactDisplay }) =>
    handlePluginStageFragmentHttp(request, response, url, { readArtifactDisplay, homeDirectory: pluginPorts.homeDirectory, shown: () => shownPlugins(options.projectId),
      invalidateWebView: () => webViewCache.delete(options.databasePath), renderer: composition.workbenchRenderer,
      context: { route_prefix: options.routePrefix ?? "", project: options.project ?? null, demo: Boolean(options.demo),
        get plugin_directory() { return effectivePageDirectory(options.projectId, pluginPorts.homeDirectory); } },
      bind: (action, owner, signal, onRead) => bindLocalWebAction(localHost, hostReference, action, { signal, stage_read: { ...ownerRead(owner), onRead } }),
      allowPluginStageRead: (callingPluginUuid, callingProjectId, owner, action) => {
        if (callingProjectId !== options.projectId) return false;
        const permits = actionPermission(() => localHost.permissions?.service);
        return permits(
          { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: options.projectId, audience: "plugin",
            principal: { kind: "plugin", plugin_uuid: callingPluginUuid }, permissions: [] },
          action,
          { provider_id: owner.entry.manifest.plugin_uuid, kind: "plugin", plugin_id: owner.entry.manifest.plugin_uuid,
            plugin_install_id: owner.install_id, title: owner.entry.manifest.name,
            ...(owner.scope === "home" ? {} : { project_id: options.projectId }) },
        );
      },
      owner: async key => {
        const state = await ensureProjectPlugins(pluginPorts);
        const entry = stageEntryFor(state, key);
        return entry ? runtimeStageOwner(state, entry).owner : undefined;
      } }) },
  { id: "subject-context", handle: ({ request, response, url, options, shownPlugins, localHost, hostReference, pluginPorts }) =>
    handleSubjectContextHttp(request, response, url, {
      owners: async () => shownRuntimeOwners(await ensureProjectPlugins(pluginPorts), await shownPlugins(options.projectId)),
      bind: (action, owner, signal) => bindLocalWebAction(localHost, hostReference, action, { signal, stage_read: ownerRead(owner) }) }) },
  homeDockRoute,

];

/** Project shell pages; the project page is tried last, before the 404. */
const projectPageRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "project-reference", handle: context => handleLocalProjectReferenceHttp(context.request, context.response, context.url, asPerson(context, ARTIFACT_ACTION_PERMISSIONS)) },
  { id: "project-fragments", handle: context => context.composition.projectPagesHttp.fragments(context.request, context.response, context.url, context.readPageRoute, projectWebView(context, { scope: "page" }),
    asPerson(context, ARTIFACT_ACTION_PERMISSIONS), context.readArtifactDisplay, context.serverOptions.homeDirectory) },
  { id: "project-page", handle: context => context.composition.projectPagesHttp.page(context.request, context.response, context.url, context.readPageRoute, context.options, context.serverOptions.homeDirectory,
    projectWebView(context, { projectOpen: true }), context.controlToken,
    asPerson(context, ARTIFACT_ACTION_PERMISSIONS), context.readArtifactDisplay, context.store,
    { ...context.pluginServices, artifacts: context.pluginPorts.artifacts, processItems: context.pluginPorts.processItems }) },
];

/** Inside the project's open runtime, tried in this order; the last entry answers every address the project does not have. */
const PROJECT_RUNTIME_ROUTES: readonly WebRoute<ProjectRuntimeContext>[] = [
  projectRuntimeRoute,
  projectWriteCheckersRoute,
  installedPluginsRoute,
  // The platform's own pages (成果库, 角色, 外部会话), from their one registration.
  ...PLATFORM_SURFACE_ROUTES,
  runtimePluginsRoute,
  workspaceMembershipRoute,
  ...projectSettingsRoutes,
  ...projectProbeRoutes,
  agentReviewsRoute,
  { id: "project-approvals", handle: ({ request, response, url, localHost, hostReference, serverOptions }) =>
    handleProjectReviewHttp(request, response, url, localHost, hostReference, serverOptions.assertAccountCurrent, serverOptions.cloudImLease) },
  boardRoute,
  ...directoryRoutes,
  ...projectAssistantRoutes,
  ...pageOwnerRoutes,
  ...projectPageRoutes,
  projectNotFoundRoute,
];

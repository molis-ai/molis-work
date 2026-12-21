import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { MOVED_SETTINGS_ADDRESSES, type WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { handleSearchHttp } from "./search-http.js";
import { HOME_PLATFORM_SURFACE_ROUTES } from "./platform-surface-routes.js";
import { handleRuntimeOverviewHttp } from "./runtime-overview-http.js";
import { pagePluginDirectory } from "./plugin-directory.js";
import { handleComposerDraftsHttp, handleComposerSourcesHttp } from "./composer-sources-http.js";
import { runningHomePluginText } from "./running-plugin-text.js";
import { handlePluginSlotsHttp } from "./plugin-connection-slots-http.js";
import { handleWebSearchSettingsHttp } from "./web-search-http.js";
import { handlePlacementHttp } from "./placement-http.js";
import { handleObservationShellHttp } from "./observation-shell-entry.js";
import { handleObservationHttp } from "./observation-http.js";
import { handleEvaluationHttp } from "./evaluation/http.js";
import { bindLocalWebActions, invokeLocalWebCatalogAction } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { handleFunctionsHttp } from "./judgment-rules-http.js";
import { handleModelSettingsHttp } from "./web-model-settings.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import type { WebServerOptions } from "./web-types.js";
import type { LocalWebComposition } from "./web-composition.js";
import { sendLocalWebJson as sendJson } from "./web-http.js";
import { redirectSettingsAddress } from "./web-settings-arrival.js";
import { handleComponentBoardHttp } from "./web-catalog-board.js";
import { handleLocalRuntimeSettingsHttp, serviceProcessId } from "./web-runtime-settings.js";
import { handleMcpActionSettingsHttp } from "./web-mcp-action-settings.js";
import { handlePersonalAccessHttp } from "./personal-access-http.js";
import { handleLocalConnectorsSettingsHttp } from "./web-connectors-settings.js";
import { handleConnectorConnectionsHttp } from "./web-connector-connections.js";
import { handleConnectorMethodsHttp } from "./web-connector-methods.js";
import { molisWorkOnboardingStatus } from "./onboarding.js";
import { createProjectArrivalHttp } from "./project-arrival-http.js";
import { pruneProjectArrival } from "./project-arrival.js";
import { UI_LANGUAGE_PREVIEW_HEADER } from "@molis-ai/molis-work-host-base";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import { dispatchWebRoutes, type WebRoute } from "./web-route-table.js";
import { handlePluginSettingsPage, handleSettingsPage } from "./web-catalog-settings.js";
import { handleBlueprintHttp } from "./blueprint-http.js";
import { handleStorageUseHttp } from "./web-storage-use.js";
import type { SetProjectPluginFromWeb } from "./web-project-settings.js";

/** What every catalog request carries: the request, and the Host's parts a page of the catalog (no project open) is built from. */
export interface CatalogRequestContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly serverOptions: WebServerOptions;
  readonly runtimeIntegrations: RuntimeIntegrationService;
  readonly webService: MolisWorkWebServiceManager;
  readonly controlToken: string;
  readonly localHost: MolisWorkLocalHost;
  readonly projects: WebProjectNavigation[];
  /** The person's projects without the personal space: what first run and counts read. */
  readonly projectCount: number;
  readonly composition: LocalWebComposition;
  readonly deletionPorts: ProjectDeletionPorts;
  readonly agentRuntimes: () => Promise<readonly AgentRuntimeDescriptor[]>;
}

/** One per Host, so the few-second answer a brief is good for is shared by every look at the chooser. */
const projectArrivalHttps = new WeakMap<MolisWorkLocalHost, ReturnType<typeof createProjectArrivalHttp>>();

/** A settings page's `?project=`, as the Host resolves it: the project's reference, or null when there is no such project. */
const settingsProjectReference = (projectSettings: { settingsProjects(home: string | undefined): Promise<ReadonlyArray<{ project_id: string; database_path: string }>> }, home: string | undefined) =>
  async (projectId: string) => {
    const project = (await projectSettings.settingsProjects(home)).find(row => row.project_id === projectId);
    return project ? molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) : null;
  };

const homeActions = (localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects) => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS);
const noStore = { "cache-control": "no-store" };

/** The person's one Catalog command; resolving its caller does not inspect or start project plugins. */
function projectPluginSetter({ localHost, composition, serverOptions }: CatalogRequestContext): SetProjectPluginFromWeb {
  const action = { ...projectPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  return (projectId, input, signal, sessionCurrent) => invokeLocalWebCatalogAction(localHost, async () => {
    const project = await composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => catalog.getProject(projectId));
    return molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  }, action, input, { signal, sessionCurrent, accountCurrent: serverOptions.assertAccountCurrent });
}

/** The catalog's addresses, in the order they are tried; an entry answers the request or says false and the next one tries. */
export const CATALOG_ROUTES: readonly WebRoute<CatalogRequestContext>[] = [
  { id: "settings-address", handle: ({ request, response, url, serverOptions, composition }) => redirectSettingsAddress(request, response, url, serverOptions.homeDirectory,
    () => composition.projectSettings.settingsProjects(serverOptions.homeDirectory), MOVED_SETTINGS_ADDRESSES) },
  // What the project chooser shows of a project it is only looking at.
  { id: "project-arrival", handle: ({ request, response, url, serverOptions, localHost, composition }) => {
    if (!serverOptions.homeDirectory) return false;
    let arrivalHttp = projectArrivalHttps.get(localHost);
    if (!arrivalHttp) projectArrivalHttps.set(localHost, arrivalHttp = createProjectArrivalHttp({ localHost, withCatalog: composition.withCatalog, renderBrief: composition.workbenchRenderer.renderMolisWorkProjectBrief }));
    return arrivalHttp(request, response, url, serverOptions.homeDirectory);
  } },
  // Without a project, search covers personal content only; the caller's context has no project to widen it.
  { id: "search", handle: ({ request, response, url, localHost }) => handleSearchHttp(request, response, url,
    signal => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal })) },
  ...HOME_PLATFORM_SURFACE_ROUTES,
  // Outside a project the unified input lists the Home sources only (S-composer-source-call).
  { id: "composer-sources", handle: ({ request, response, url, localHost }) => handleComposerSourcesHttp(request, response, url,
    (signal) => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal }), runningHomePluginText(localHost)) },
  // The unified input's start-up sweep (UIC-10): which of this machine's draft places are for a project or plugin now gone.
  { id: "composer-drafts", handle: ({ request, response, url, localHost, projects }) => handleComposerDraftsHttp(request, response, url,
    { projects: () => projects.map((project) => project.project_id), reach: (project) => localHost.projectPluginReach(project) }) },
  { id: "placement", handle: ({ request, response, url, localHost }) => handlePlacementHttp(request, response, url, () => homeActions(localHost)) },
  // The shell's UI stages, through the door that issues this request's entry credential (observation-collection §4).
  { id: "observation-ui", handle: ({ request, response, url, localHost }) => handleObservationShellHttp(request, response, url, localHost) },
  { id: "observation-api", handle: ({ request, response, url, localHost }) => handleObservationHttp(request, response, url, localHost) },
  // 设置 › 评测, the person's own (63-2b).
  { id: "evaluation-api", handle: ({ request, response, url, localHost }) => handleEvaluationHttp(request, response, url, localHost) },
  { id: "functions", handle: async ({ request, response, url, serverOptions, localHost }) => Boolean(serverOptions.homeDirectory && await handleFunctionsHttp(request, response, url, serverOptions.homeDirectory, {
    actions: bindLocalWebActions(localHost, undefined, ["functions:invoke", "functions:manage"]),
  })) },
  { id: "blueprints", handle: ({ request, response, url, serverOptions, localHost, controlToken, composition }) =>
    handleBlueprintHttp(request, response, url, localHost, controlToken, composition, undefined, serverOptions.assertAccountCurrent) },
  { id: "onboarding", handle: ({ request, response, url, serverOptions, projectCount, localHost, controlToken, composition }) => composition.handleOnboarding(request, response, url, serverOptions.homeDirectory, projectCount, localHost, controlToken, serverOptions.assertAccountCurrent) },
  { id: "component-board", handle: ({ request, response, url, composition }) => handleComponentBoardHttp(request, response, url, composition.PAGE_CSP, composition.appearance) },
  { id: "settings-home", handle: ({ request, response, url }) => {
    if (!(request.method === "GET" && url.pathname === "/settings")) return false;
    response.writeHead(302, { location: "/settings/appearance", ...noStore });
    response.end();
    return true;
  } },
  { id: "model-settings", handle: ({ request, response, url, serverOptions, localHost, composition }) => handleModelSettingsHttp(request, response, url, composition.withCatalog, serverOptions.homeDirectory, { assertAccountCurrent: serverOptions.assertAccountCurrent, host: localHost }) },
  { id: "settings-page", handle: handleSettingsPage },
  { id: "plugin-settings-page", handle: handlePluginSettingsPage },
  { id: "connector-connections", handle: async ({ request, response, url, serverOptions, localHost, composition }) =>
    await handleConnectorConnectionsHttp(request, response, url, serverOptions.homeDirectory, localHost.connectorMcp?.remember,
      bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, serverOptions.assertAccountCurrent ? { assertCurrent: serverOptions.assertAccountCurrent } : {}),
      serverOptions.assertAccountCurrent)
      || await handlePluginSlotsHttp(request, response, url, localHost, settingsProjectReference(composition.projectSettings, serverOptions.homeDirectory)) },
  { id: "web-search-settings", handle: ({ request, response, url, localHost, serverOptions }) => handleWebSearchSettingsHttp(request, response, url, localHost, serverOptions.assertAccountCurrent) },
  { id: "connector-methods", handle: ({ request, response, url, serverOptions, localHost }) => handleConnectorMethodsHttp(request, response, url, serverOptions.homeDirectory, localHost, serverOptions.assertAccountCurrent) },
  { id: "connectors-settings", handle: ({ request, response, url, serverOptions }) => handleLocalConnectorsSettingsHttp(request, response, url, serverOptions.homeDirectory) },
  { id: "mcp-action-settings", handle: ({ request, response, url, serverOptions, localHost, composition }) => handleMcpActionSettingsHttp(request, response, url, serverOptions.homeDirectory, localHost, composition.withCatalog, serverOptions.assertAccountCurrent) },
  { id: "mcp-personal-access", handle: ({ request, response, url, serverOptions, localHost }) => handlePersonalAccessHttp(request, response, url, serverOptions.homeDirectory, localHost, serverOptions.assertAccountCurrent) },
  { id: "runtime-settings", handle: ({ request, response, url, runtimeIntegrations, webService, serverOptions, localHost }) => handleLocalRuntimeSettingsHttp(request, response, url, runtimeIntegrations, webService, serverOptions.assertAccountCurrent, localHost) },
  { id: "storage-use", handle: ({ request, response, url, serverOptions, localHost, composition }) => handleStorageUseHttp(request, response, url, serverOptions.homeDirectory, composition.withCatalog, localHost, serverOptions.assertAccountCurrent) },
  { id: "project-settings", handle: context => {
    const { request, response, url, serverOptions, projectCount, deletionPorts, composition, localHost } = context;
    return composition.projectSettings.handle(request, response, url, serverOptions.homeDirectory, projectCount, deletionPorts, projectPluginSetter(context), serverOptions.assertAccountCurrent, localHost);
  } },
  { id: "pty-client", handle: ({ request, response, url, composition }) => {
    if (!(request.method === "GET" && url.pathname === "/desktop/pty-client.js")) return false;
    composition.servePtyClient(request, response);
    return true;
  } },
  { id: "health", handle: ({ request, response, url, projectCount }) => {
    if (!(request.method === "GET" && url.pathname === "/health")) return false;
    sendJson(response, 200, { status: "ok", process_id: process.pid, service_process_id: serviceProcessId(), project_count: projectCount, desktop_tui: true });
    return true;
  } },
  // What runs on its own here and what was missed, from every owner that declares the runs types (resident-runtime-design §2.2).
  { id: "runtime-overview", handle: ({ request, response, url, serverOptions, localHost }) => handleRuntimeOverviewHttp(request, response, url, localHost, serverOptions.homeDirectory, serverOptions.assertAccountCurrent) },
  { id: "project-index", handle: async ({ request, response, url, serverOptions, projects, projectCount, controlToken, composition }) => {
    if (!(request.method === "GET" && url.pathname === "/")) return false;
    const onboarding = molisWorkOnboardingStatus(serverOptions.homeDirectory, projectCount);
    // A new person lands in their own space, where the first card offers the first run (111-3a); an update is said once, on its own page.
    if (onboarding.first_run_required || onboarding.update_required) {
      response.writeHead(302, { location: onboarding.update_required ? "/onboarding?mode=update" : `/projects/${PERSONAL_SPACE_PROJECT_ID}/`, ...noStore });
      response.end();
      return true;
    }
    const eventCursor = serverOptions.homeDirectory ? await pluginPagesFor(serverOptions.homeDirectory).events.settledCursor(null) : undefined;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...noStore, "content-security-policy": composition.PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    const remembered = pruneProjectArrival(serverOptions.homeDirectory, new Set(projects.map(project => project.project_id)), request.headers[UI_LANGUAGE_PREVIEW_HEADER] === undefined);
    response.end(composition.workbenchRenderer.renderMolisWorkProjectIndex(projects, controlToken, {
      now: new Date().toISOString(), last_project_id: remembered.last_project_id,
      opened: Object.fromEntries(Object.entries(remembered.projects).flatMap(([id, record]) => record.last_opened_at ? [[id, record.last_opened_at]] : [])),
      plugin_directory: pagePluginDirectory(serverOptions.homeDirectory),
      eventCursor,
    }));
    return true;
  } },
];

export function dispatchCatalogRoutes(context: CatalogRequestContext): Promise<boolean> {
  return dispatchWebRoutes(CATALOG_ROUTES, context);
}

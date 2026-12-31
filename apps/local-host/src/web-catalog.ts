import { readStorageSpace } from "@molis-ai/molis-work-storage";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { UI_LANGUAGE_PREVIEW_HEADER } from "@molis-ai/molis-work-host-base";
import { handleBlueprintHttp } from "./blueprint-http.js";
import { handleComposerDraftsHttp, handleComposerSourcesHttp } from "./side-files-http.js";
import { handleEvaluationHttp } from "./evaluation/host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { RuntimeIntegrationService, MolisWorkWebServiceManager } from "@molis-ai/molis-work-service-installer";
import { handleFunctionsHttp } from "./judgment-rules-http.js";
import { bindLocalWebActions, invokeLocalWebCatalogAction, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { handleObservationHttp } from "./observation-http.js";
import { handleObservationShellHttp } from "./observation-http.js";
import { molisWorkOnboardingStatus } from "./onboarding.js";
import { handlePersonalAccessHttp } from "./personal-access-http.js";
import { handlePlacementHttp } from "./placement-actions.js";
import { HOME_PLATFORM_SURFACE_ROUTES } from "./platform-surface-routes.js";
import { handlePluginSlotsHttp } from "./plugin-connection-slots-http.js";
import { pagePluginDirectory } from "./plugin-directory.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { pruneProjectArrival } from "./project-arrival.js";
import { handleProjectLinesHttp, projectLinesFor } from "./project-lines.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { runningHomePluginText } from "./running-plugin-text.js";
import { handleOverviewReadHttp } from "./overview-read-http.js";
import { handleSearchHttp } from "./search-actions.js";
import { redirectSettingsAddress } from "./web-appearance.js";
import { handleComponentBoardHttp } from "./web-catalog-board.js";
import { handlePluginSettingsPage, handleSettingsPage, handleWebSearchSettingsHttp } from "./web-catalog-settings.js";
import type { LocalWebComposition } from "./web-composition.js";
import { handleConnectorConnectionsHttp, handleConnectorMethodsHttp, handleLocalConnectorsSettingsHttp } from "./web-connector-connections.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import { handleMcpActionSettingsHttp } from "./web-mcp-action-settings.js";
import { handleModelPreferencesHttp, handleModelSettingsHttp } from "./web-model-settings.js";
import type { SetProjectPluginFromWeb } from "./web-project-settings.js";
import { dispatchWebRoutes, type WebRoute, type WebServerOptions } from "./web-routing.js";
import { handleRecentDeletionsHttp } from "./recent-deletions-http.js";
import { handleLocalRuntimeSettingsHttp, handleStorageUseHttp, serviceProcessId } from "./web-runtime-settings.js";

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

const settingsProjectReference = (projectSettings: { settingsProjects(home: string | undefined): Promise<ReadonlyArray<{ project_id: string; database_path: string }>> }, home: string | undefined) =>
  async (projectId: string) => {
    const project = (await projectSettings.settingsProjects(home)).find(row => row.project_id === projectId);
    return project ? molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) : null;
  };

const homeActions = (localHost: HostPersonEntry) => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS);
const noStore = { "cache-control": "no-store" };

function projectPluginSetter({ localHost, composition, serverOptions }: CatalogRequestContext): SetProjectPluginFromWeb {
  const action = { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  return (projectId, input, signal, sessionCurrent) => invokeLocalWebCatalogAction(localHost, async () => {
    const project = await composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => catalog.getProject(projectId));
    return molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  }, action, input, { signal, sessionCurrent, accountCurrent: serverOptions.assertAccountCurrent });
}

/** The catalog's addresses, in the order they are tried; an entry answers the request or says false and the next one tries. */
export const CATALOG_ROUTES: readonly WebRoute<CatalogRequestContext>[] = [
  { id: "settings-address", handle: ({ request, response, url, serverOptions, composition }) => redirectSettingsAddress(request, response, url, serverOptions.homeDirectory,
    () => composition.projectSettings.settingsProjects(serverOptions.homeDirectory)) },
  { id: "project-lines", handle: ({ request, response, url, serverOptions, localHost, composition }) =>
    serverOptions.homeDirectory ? handleProjectLinesHttp(request, response, url, localHost, serverOptions.homeDirectory, composition.withCatalog) : false },
  { id: "search", handle: ({ request, response, url, localHost }) => handleSearchHttp(request, response, url,
    signal => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal })) },
  ...HOME_PLATFORM_SURFACE_ROUTES,
  { id: "composer-sources", handle: ({ request, response, url, localHost }) => handleComposerSourcesHttp(request, response, url,
    signal => bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal }), runningHomePluginText(localHost)) },
  { id: "composer-drafts", handle: ({ request, response, url, localHost, serverOptions, composition }) => handleComposerDraftsHttp(request, response, url, {
    // Both read at once and here: a project restored meanwhile is never in neither, and the request's own list is empty when the catalog was refused.
    standing: ids => composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => {
      const live = catalog.existingPartitionIds(ids), standing = new Map<string, "live" | "recycled">();
      for (const id of ids) if (live.has(id)) standing.set(id, "live"); else if (catalog.recycle.isRecycled(id)) standing.set(id, "recycled");
      return standing;
    }),
    reach: project => localHost.projectPluginReach(project),
  }) },
  { id: "placement", handle: ({ request, response, url, localHost, serverOptions }) => handlePlacementHttp(request, response, url, () => homeActions(localHost), { homeDirectory: serverOptions.homeDirectory, host: localHost }) },
  { id: "observation-ui", handle: ({ request, response, url, localHost }) => handleObservationShellHttp(request, response, url, localHost) },
  { id: "observation-api", handle: ({ request, response, url, localHost }) => handleObservationHttp(request, response, url, localHost) },
  { id: "evaluation-api", handle: ({ request, response, url, localHost }) => handleEvaluationHttp(request, response, url, localHost) },
  { id: "functions", handle: async ({ request, response, url, serverOptions, localHost }) => Boolean(serverOptions.homeDirectory && await handleFunctionsHttp(request, response, url, {
    homeDirectory: serverOptions.homeDirectory,
    actions: bindLocalWebActions(localHost, undefined, ["functions:invoke", "functions:manage"]),
  })) },
  { id: "blueprints", handle: ({ request, response, url, serverOptions, localHost, controlToken, composition }) =>
    handleBlueprintHttp(request, response, url, localHost, controlToken, composition, undefined, serverOptions.assertAccountCurrent) },
  { id: "onboarding", handle: ({ request, response, url, serverOptions, projectCount, localHost, controlToken, composition }) =>
    composition.handleOnboarding(request, response, url, serverOptions.homeDirectory, projectCount, localHost, controlToken, serverOptions.assertAccountCurrent, serverOptions.chooseDirectory) },
  { id: "component-board", handle: ({ request, response, url, composition }) => handleComponentBoardHttp(request, response, url, composition.PAGE_CSP, composition.appearance) },
  { id: "settings-home", handle: ({ request, response, url }) => {
    if (!(request.method === "GET" && url.pathname === "/settings")) return false;
    response.writeHead(302, { location: "/settings/appearance", ...noStore });
    response.end();
    return true;
  } },
  { id: "model-preferences", handle: ({ request, response, url, serverOptions, localHost }) => handleModelPreferencesHttp(request, response, url, localHost, serverOptions.assertAccountCurrent) },
  { id: "model-settings", handle: ({ request, response, url, serverOptions, localHost, composition }) => handleModelSettingsHttp(request, response, url, composition.withCatalog, serverOptions.homeDirectory, { assertAccountCurrent: serverOptions.assertAccountCurrent, host: localHost }) },
  { id: "settings-page", handle: handleSettingsPage },
  { id: "plugin-settings-page", handle: handlePluginSettingsPage },
  { id: "connector-connections", handle: async ({ request, response, url, serverOptions, localHost, composition }) =>
    await handleConnectorConnectionsHttp(request, response, url, serverOptions.homeDirectory, localHost.connectorMcp?.remember,
      bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal: responseAbortSignal(response), ...(serverOptions.assertAccountCurrent ? { assertCurrent: serverOptions.assertAccountCurrent } : {}) }),
      serverOptions.assertAccountCurrent, localHost)
      || await handlePluginSlotsHttp(request, response, url, localHost, settingsProjectReference(composition.projectSettings, serverOptions.homeDirectory)) },
  { id: "web-search-settings", handle: ({ request, response, url, localHost, serverOptions }) => handleWebSearchSettingsHttp(request, response, url, localHost, serverOptions.assertAccountCurrent) },
  { id: "connector-methods", handle: ({ request, response, url, serverOptions, localHost }) => handleConnectorMethodsHttp(request, response, url, serverOptions.homeDirectory, localHost, serverOptions.assertAccountCurrent) },
  { id: "connectors-settings", handle: ({ request, response, url, serverOptions }) => handleLocalConnectorsSettingsHttp(request, response, url, serverOptions.homeDirectory) },
  { id: "mcp-action-settings", handle: ({ request, response, url, serverOptions, localHost, composition }) => handleMcpActionSettingsHttp(request, response, url, serverOptions.homeDirectory, localHost, composition.withCatalog, serverOptions.assertAccountCurrent) },
  { id: "mcp-personal-access", handle: ({ request, response, url, serverOptions, localHost }) => handlePersonalAccessHttp(request, response, url, serverOptions.homeDirectory, localHost, serverOptions.assertAccountCurrent) },
  { id: "runtime-settings", handle: ({ request, response, url, runtimeIntegrations, webService, serverOptions, localHost }) => handleLocalRuntimeSettingsHttp(request, response, url, runtimeIntegrations, webService, serverOptions.assertAccountCurrent, localHost) },
  { id: "recent-deletions", handle: context => handleRecentDeletionsHttp(context) },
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
  { id: "overview-read", handle: ({ request, response, url, serverOptions, localHost }) => handleOverviewReadHttp(request, response, url, localHost, serverOptions.homeDirectory, serverOptions.assertAccountCurrent) },
  { id: "project-index", handle: async ({ request, response, url, serverOptions, localHost, projects, projectCount, controlToken, composition }) => {
    if (!(request.method === "GET" && url.pathname === "/")) return false;
    const onboarding = molisWorkOnboardingStatus(serverOptions.homeDirectory, projectCount);
    if ((!serverOptions.localWorkbench && onboarding.first_run_required) || onboarding.update_required) {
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
      lines: remembered.projects,
      live: serverOptions.homeDirectory ? projectLinesFor(localHost, serverOptions.homeDirectory).live() : new Set(),
      plugin_directory: pagePluginDirectory(serverOptions.homeDirectory),
      eventCursor,
      space_kind: serverOptions.homeDirectory ? readStorageSpace(serverOptions.homeDirectory)?.kind : undefined,
    }));
    return true;
  } },
];

export function dispatchCatalogRoutes(context: CatalogRequestContext): Promise<boolean> {
  return dispatchWebRoutes(CATALOG_ROUTES, context);
}

/** The catalog's pages and settings: what the Host answers with no project open. The addresses are `CATALOG_ROUTES`, tried in order. */
export async function handleLocalCatalogWebRequest(
  request: IncomingMessage, response: ServerResponse, url: URL, serverOptions: WebServerOptions,
  runtimeIntegrations: RuntimeIntegrationService, webService: MolisWorkWebServiceManager, controlToken: string,
  localHost: MolisWorkLocalHost, projects: WebProjectNavigation[], projectCount: number, composition: LocalWebComposition,
  deletionPorts: ProjectDeletionPorts,
  agentRuntimes: () => Promise<readonly AgentRuntimeDescriptor[]> = async () => [],
): Promise<void> {
  if (await dispatchCatalogRoutes({ request, response, url, serverOptions, runtimeIntegrations, webService, controlToken, localHost, projects, projectCount, composition, deletionPorts, agentRuntimes })) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    sendLocalWebRefusal(response, new ActionError("actions.project_required", "Project selection required", { text_key: "workbench.project-navigation.choose-molis-work-project-first" }));
    return;
  }
  sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" }));
}

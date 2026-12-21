import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
import { handlePluginPageHttp } from "./plugin-page-http.js";
import { handleDirectoryGrantHttp } from "./plugin-directory-http.js";
import { handlePluginConsentSettingsHttp } from "./plugin-consent-settings-http.js";
import { handlePluginContextSettingsHttp } from "./plugin-context-settings-http.js";
import { handlePluginPermissionSettingsHttp } from "./plugin-permission-settings-http.js";
import { projectOrNull } from "./catalog-lookup.js";
import { assistantNotices, assistantServiceFor, handleAssistantHttp, type AssistantHttpPorts } from "./assistant/assistant-http.js";
import { installedPagesPort } from "./assistant/assistant-pages.js";
import { personalAccessAttention } from "./personal-access-http.js";
import { handleAttentionHttp } from "./attention-http.js";
import { validSelectorId } from "./memory/memory-session-binding.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { refuseLocalWebRequest } from "./web-http.js";
import { handleMemoryHttp } from "./memory/memory-host.js";
import { handleUnscopedAgentReviews } from "./agent-review-http.js";
import { computerHolderFor } from "./computer/computer-surfaces.js";
import { handleUnscopedComputerFiles } from "./computer/computer-record-source.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { handleLocalCatalogWebRequest } from "./web-catalog.js";
import { backgroundTaskAttention } from "./home-overview.js";
import { webProjectDeletionPorts } from "./project-deletion-service.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalWebComposition } from "./web-composition.js";
import type { WebRequestContext, WebRoute } from "./web-route-table.js";
import { handleAuthorizationManagementHttp } from "./authorization-management-http.js";
import { handlePersonalCrossSpaceHttp } from "./personal-cross-space-http.js";

/** A request outside any project: the chooser, the global settings, and what the Home shows there. */
interface CatalogIndexContext extends WebRequestContext {
  readonly projects: WebProjectNavigation[];
  readonly projectCount: number;
  readonly assistant: (AssistantHttpPorts & { projectRef?: LocalHostProjectReference }) | null;
}

/** Outside a project, tried in this order; the catalog's own pages and APIs answer last, including the 404s. */
export const CATALOG_INDEX_ROUTES: readonly WebRoute<CatalogIndexContext>[] = [
  { id: "plugin-page", handle: context => handlePluginPageHttp(context) },
  { id: "directory-grant", handle: context => handleDirectoryGrantHttp(context) },
  { id: "plugin-consents", handle: handlePluginConsentSettingsHttp },
  { id: "plugin-permissions", handle: handlePluginPermissionSettingsHttp },
  { id: "plugin-context", handle: handlePluginContextSettingsHttp },
  { id: "authorization-management", handle: handleAuthorizationManagementHttp },
  { id: "personal-cross-space", handle: handlePersonalCrossSpaceHttp },
  { id: "assistant-session-memory-settings", handle: ({ request, response, url, assistant, serverOptions }) => {
    if (request.method !== "GET" || url.pathname !== "/settings/memory" || !assistant) return false;
    const params = url.searchParams, kinds = params.getAll("memory_session_kind"), ids = params.getAll("memory_session_id");
    const [id] = ids;
    if (kinds.length !== 1 || kinds[0] !== "assistant" || ids.length !== 1 || !validSelectorId(id)
      || params.has("memory_session_plugin") || params.has("memory_session_provider")) return false;
    if (pluginPageRequest(request) || !webManagementAuthenticated(request)) { refuseLocalWebRequest(response); return true; }
    serverOptions.assertAccountCurrent?.();
    const { project_ref } = assistantServiceFor(assistant).service.memorySessionBinding(id);
    const selection = new URLSearchParams({ memory_session_kind: "assistant", memory_session_id: id });
    response.writeHead(302, { location: `/projects/${encodeURIComponent(project_ref.project_id)}/settings/memory?${selection}`, "cache-control": "no-store" });
    response.end();
    return true;
  } },
  // Personal memories are managed from the global settings, outside any project.
  { id: "memory", handle: async ({ request, response, url, serverOptions, localHost, assistant }) =>
    Boolean(serverOptions.homeDirectory) && url.pathname.startsWith("/api/memory/") && await handleMemoryHttp(request, response, url,
      { localHost, ...(assistant ? { assistantBinding: id => assistantServiceFor(assistant).service.memorySessionBinding(id) } : {}) }) },
  { id: "assistant", handle: async ({ request, response, url, assistant, serverOptions }) =>
    Boolean(assistant) && url.pathname.startsWith("/api/assistant/") && await handleAssistantHttp(request, response, url, assistant!, serverOptions.assertAccountCurrent) },
  { id: "attention", handle: async ({ request, response, url, assistant, localHost, runtimeIntegrations }) => Boolean(assistant) && await handleAttentionHttp(request, response, url,
    { ...backgroundTaskAttention(localHost), notices: surface => assistantNotices(assistant!, surface), personalAccess: personalAccessAttention(localHost, runtimeIntegrations) }) },
  { id: "side-files", handle: async ({ request, response, url, serverOptions, localHost }) => Boolean(serverOptions.homeDirectory)
    && url.pathname.startsWith("/api/side/files/") && await handleUnscopedComputerFiles(request, response, url, bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS)) },
  { id: "agent-reviews", handle: ({ request, response, url, serverOptions, agentHost, localHost, agentReady }) => handleUnscopedAgentReviews(request, response, url,
    { host: localHost, agentHost, actorId: LOCAL_PERSON_ACTOR_ID, computerHolder: () => computerHolderFor(localHost)?.() ?? null, assertAccountCurrent: serverOptions.assertAccountCurrent, ready: agentReady }) },
  { id: "catalog", handle: async context => {
    const { request, response, url, serverOptions, runtimeIntegrations, webService, controlToken, localHost, projects, projectCount, composition, ptyHost, webViewCache, agentReady, agentHost } = context;
    await handleLocalCatalogWebRequest(request, response, url, serverOptions, runtimeIntegrations, webService, controlToken, localHost, projects, projectCount, composition,
      webProjectDeletionPorts({ isPanelAlive: panelId => ptyHost.alive(panelId), webViewCache, localHost }),
      async () => { await agentReady(); return agentHost.descriptors(); });
    return true;
  } },
];

/** The Assistant's ports for a page: a project page scopes new works to its project; a work started elsewhere looks its own project up. */
export function assistantPortsFor(homeDirectory: string, composition: LocalWebComposition, localHost: MolisWorkLocalHost, agentHost: AgentHost, agentReady: () => Promise<void>,
  page?: { reference: LocalHostProjectReference; title: string | undefined }): AssistantHttpPorts & { projectRef?: LocalHostProjectReference } {
  const home = { homeDirectory };
  return { localHost, homeDirectory, agentHost, agentReady, ...(page ? { projectRef: page.reference } : {}),
    projectReference: async projectId => projectId === page?.reference.project_id ? page.reference : composition.withCatalog(home, catalog => {
      const project = catalog.getProject(projectId); return molisWorkHostProjectReference({ databasePath: project.database_path, projectId }); }),
    projectTitle: async projectId => projectId === page?.reference.project_id && page.title !== undefined ? page.title
      : composition.withCatalog(home, catalog => projectOrNull(catalog, projectId)?.display_name ?? null),
    pages: installedPagesPort(composition.withCatalog, homeDirectory),
  };
}

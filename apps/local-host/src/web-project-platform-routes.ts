import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionView, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginReviewReconcileAnswer, PluginReviewReconcileInput } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { isDirectoryListSource, type DirectoryList, type DirectoryListInput, type DirectoryListRow, type DirectoryTools } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { hostsAgentSessions, resolveProjectRuntime } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostErrors, hostLog } from "@molis-ai/molis-work-host-base";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { isProjectOutputWorkspaceId } from "@molis-ai/molis-work-module-projects";
import { directoryList, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, resolveManifestText, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginOperationOf, waitingPlace, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { platformSurface } from "@molis-ai/molis-work-ui-host";
import { handleAcceptanceHttp } from "./acceptance-http.js";
import { handleSkillSettingsHttp } from "./agent-definitions/skill-settings-http.js";
import { handleAgentReviewHttp, handleUnscopedAgentReviews, noneHandedOver } from "./agent-review-http.js";
import { AGENT_CHECKS_PATH, handleAgentChecksHttp } from "./agent-checks.js";
import { AGENT_NETWORK_PATH, handleAgentNetworkHttp } from "./agent-network.js";
import { AGENT_SURFACE_PATH, handleAgentSurfaceHttp } from "./agent-surface.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { assistantNotifications, assistantServiceFor, handleAssistantHttp, type AssistantHttpPorts } from "./assistant/assistant-http.js";
import { handleAttentionHttp } from "./attention-http.js";
import { handleNotificationsHttp, installedPagesPort } from "./notifications/http.js";
import { handleAuthorizationManagementHttp } from "./agent-review-http.js";
import { handleAutomationRecommendationsHttp } from "./attention-http.js";
import { handleBlueprintHttp } from "./blueprint-http.js";
import { projectOrNull } from "./catalog-lookup.js";
import { handleComposerSourcesHttp } from "./side-files-http.js";
import { computerHolderFor } from "./computer/computer-http.js";
import { handleUnscopedComputerFiles } from "./computer/computer-record-source.js";
import { handleContextualHttp } from "./contextual/contextual-http.js";
import { pickLocalDirectory } from "./directory-picker.js";
import { pluginReachDirectory } from "./effective-plugin-manifests.js";
import { handleEvaluationHttp } from "./evaluation/host.js";
import { HOME_ACTION_PERMISSIONS } from "./home-actions.js";
import { handleHomeDockJudgmentHttp } from "./home-actions.js";
import { backgroundTaskAttention } from "./home-overview.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { installedStagePath } from "./installed-stage-identity.js";
import { handleFunctionsHttp } from "./judgment-rules-http.js";
import { handleKitSettingsHttp } from "./side-files-http.js";
import { handleKnowledgeHttp } from "./knowledge-actions.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { handleMainlineEventSurfacesHttp } from "./mainline-http.js";
import { handleMainlineHttp, mainlineAttention } from "./mainline-http.js";
import { handleMaterialsHttp } from "./side-files-http.js";
import { handleMemoryHttp } from "./memory/memory-host.js";
import { handleObservationHttp } from "./observation-http.js";
import { handleObservationShellHttp } from "./observation-http.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { personalAccessAttention } from "./personal-access-http.js";
import { handlePersonalCrossSpaceHttp } from "./personal-access-http.js";
import { handlePlacementHttp } from "./placement-actions.js";
import { projectActionLocaleReaders } from "./web-mcp-action-settings.js";
import { handlePluginContextSettingsHttp } from "./plugin-context-settings-http.js";
import { handlePluginConsentSettingsHttp, handleDirectoryGrantHttp, handlePluginPermissionSettingsHttp, handlePluginTrustHttp } from "./plugin-page-install-http.js";
import { handlePluginDataHttp } from "./plugin-data-http.js";
import { mergePluginDirectories, pagePluginDirectory } from "./plugin-directory.js";
import { isPluginEventManagementPath } from "./plugin-stage-data-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { handlePluginPageHttp } from "./plugin-page-http.js";
import { projectReachState } from "./project-plugin-state.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { webProjectDeletionPorts } from "./project-deletion-service.js";
import { handleProjectGuidanceHttp } from "./project-arrival.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { handleInstalledPluginHttp, handleProjectPluginHttp } from "./project-plugin-http.js";
import { runtimePanelView } from "./project-plugin-stages.js";
import { projectPluginPlatform } from "./project-plugin-state.js";
import { PROJECT_RUNTIME_KEY, runtimeSettingsActions } from "./project-guidance-actions.js";
import { handleProjectWorkspaceHttp } from "./project-workspace-actions.js";
import { handlePublishingHttp } from "./publishing-host.js";
import { boundReviewFields } from "./plugin-reviews-service.js";
import { whileCheckingOutcome } from "./plugin-vcs-service.js";
import { runningPluginTextIn, type RunningPluginText, type RunningRelease } from "./running-plugin-text.js";
import { handleSearchHttp } from "./search-actions.js";
import { handleSideFilesHttp } from "./side-files-http.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { handleLocalCatalogWebRequest } from "./web-catalog.js";
import type { LocalWebComposition } from "./web-composition.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { decodeLocalWebPathPart, readLocalWebBody as readBody, requestHeader, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { contextualPorts, projectRoutePrefix, readProjectUi, type ProjectRequestContext, type ProjectRuntimeContext } from "./web-project-context.js";
import type { WebRequestContext, WebRoute } from "./web-routing.js";
import { serviceProcessId } from "./web-runtime-settings.js";

/** One plugin's part of the directory as the page draws it: words resolved, or that it could not be read just now. */
export type WorkbenchDirectoryGroup = { readonly plugin: string; readonly sections: ReadonlyArray<{ readonly title?: string; readonly rows: readonly DirectoryListRow[] }>; readonly more: number; readonly partial?: boolean; readonly tools?: DirectoryTools<string> }
  | { readonly plugin: string; readonly unreadable: true };

const DIRECTORY_ROOM = 200;

/** Attach only the terms addressed to this surface. The plugin never sees another group's search. */
function directoryInput(queries: unknown, plugin: string, limit: number): DirectoryListInput {
  const query = Array.isArray(queries) && queries.find(row => isRecord(row) && row.plugin === plugin);
  if (!isRecord(query)) return { limit };
  const filters = Array.isArray(query.filters) ? query.filters.flatMap(choice =>
    isRecord(choice) && typeof choice.id === "string" && typeof choice.value === "string"
      ? [{ id: choice.id, value: choice.value }] : []) : [];
  return { limit, ...(typeof query.search === "string" && { search: query.search }),
    ...(typeof query.opened === "string" && query.opened && { opened: query.opened }), ...(filters.length && { filters }) };
}
const directoryOwnerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;
/** A page the shell draws itself is named by its surface id; its rows come from the platform provider behind it. */
const directoryProviderOf = (surface: string) => platformSurface(surface)?.provider_id ?? surface;

/**
 * The rows of the plugins whose pages are in front (decision 104). The page names them; each is asked through the directory of
 * actions as the person, so a plugin turned off or no longer granted simply has no group, and one that fails leaves the others be.
 */
export async function handleWorkbenchDirectoryHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  actions: (signal: AbortSignal) => BoundActionClient,
  running: (release: RunningRelease) => Promise<RunningPluginText | null>,
): Promise<boolean> {
  if (url.pathname !== "/api/directory/list") return false;
  if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  try {
    const body = await readBody(request), signal = responseAbortSignal(response), client = actions(signal);
    const asked = new Map((Array.isArray(body.plugins) ? body.plugins.filter((id): id is string => typeof id === "string") : []).map(id => [directoryProviderOf(id), id]));
    // The directory has room for a few screens of rows; whatever a plugin answers is kept to it, the rest counted.
    const limit = typeof body.limit === "number" && Number.isSafeInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, DIRECTORY_ROOM) : DIRECTORY_ROOM;
    const sources = (await client.discover()).filter(view => isDirectoryListSource(view.action) && view.availability.available && asked.has(directoryOwnerOf(view)));
    const groups = await Promise.all(sources.map(async (view): Promise<WorkbenchDirectoryGroup> => {
      const plugin = asked.get(directoryOwnerOf(view))!;
      try {
        const answer = await client.invoke<DirectoryListInput, DirectoryList>({ capability_id: view.capability_id, provider_id: view.provider.provider_id, operation: view.operation, action: view.action }, directoryInput(body.queries, plugin, limit));
        const list = directoryList(answer.sections, limit);
        return { plugin, more: answer.more + list.more, ...(answer.partial && { partial: true }), ...await directoryWordsOf(view, { ...list, tools: answer.tools }, running) };
      } catch (error) {
        if (signal.aborted) throw error;
        // One plugin that fails leaves the others be: its group says it could not be read, with a way to try again.
        if (!(error instanceof ActionError)) hostLog.warn("plugins", "directory_list_failed", error, { plugin_id: plugin });
        return { plugin, unreadable: true };
      }
    }));
    sendJson(response, 200, { groups: [...asked.values()].flatMap(id => groups.find(group => group.plugin === id) ?? []) });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}

/** A section named in the plugin's own words is read from the release that is running, in the page's language. */
async function directoryWordsOf(view: ActionView, list: DirectoryList, running: (release: RunningRelease) => Promise<RunningPluginText | null>) {
  const named = list.tools || list.sections.some(section => section.title_text), id = view.provider.plugin_id;
  const release = named && id ? await running({ plugin_id: id, ...(view.provider.plugin_install_id ? { install_id: view.provider.plugin_install_id } : {}) }) : null;
  const resolve = release ? directoryWordResolver(release.reader) : undefined;
  const owner = release ? pluginTextOwner(release.manifest) : null;
  const word = (label: TextRef) => resolveManifestText(owner, "", label, resolve);
  const sections = list.sections.map(({ title, title_text, rows }) => {
    const words = title ?? (title_text ? word(title_text) : "");
    return { ...(words ? { title: words } : {}), rows };
  });
  if (!list.tools || !release) return { sections };
  const { page, search, filters, add } = list.tools;
  const tools: DirectoryTools<string> = {
    ...(page && { page }),
    ...(search && { search: word(search) }),
    ...(filters && { filters: filters.map(({ id, label, choices }) => ({
      id, label: word(label), choices: choices.map(choice => ({ value: choice.value, label: word(choice.label) })),
    })) }),
    ...(add && { add: { ...add, label: word(add.label) } }),
  };
  return { sections, tools };
}

/** The reference as the address carries it; an escape that does not decode is a reference that cannot be opened, not a failure of the Host. */
function decodedProjectReference(encoded: string): string {
  try { return decodeURIComponent(encoded); }
  catch { throw hostErrors.project_reference_invalid("Invalid project reference encoding", { key: "common.error.invalid" }); }
}

export async function handleLocalProjectReferenceHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  actions: BoundActionClient,
): Promise<boolean> {
  const projectReferenceMatch = url.pathname.match(/^\/api\/project-references\/([^/]+)$/);
  if (request.method === "GET" && projectReferenceMatch) {
    try {
      const reference = decodedProjectReference(projectReferenceMatch[1]);
      const opened = await actions.invoke(artifactsActions.projectReference, { reference });
      response.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "content-disposition": `inline; filename="${opened.filename.replaceAll('"', "")}"`,
        "x-content-type-options": "nosniff",
      });
      response.end(Buffer.from(opened.content_base64, "base64"));
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  return false;
}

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
  // Personal memories are managed from the global settings, outside any project.
  { id: "memory", handle: async ({ request, response, url, serverOptions, localHost, assistant }) =>
    Boolean(serverOptions.homeDirectory) && url.pathname.startsWith("/api/memory/") && await handleMemoryHttp(request, response, url,
      { localHost, ...(assistant ? { assistantBinding: id => assistantServiceFor(assistant).service.memorySessionBinding(id) } : {}) }) },
  { id: "assistant", handle: async ({ request, response, url, assistant, serverOptions }) =>
    Boolean(assistant) && url.pathname.startsWith("/api/assistant/") && await handleAssistantHttp(request, response, url, assistant!, serverOptions.assertAccountCurrent) },
  { id: "attention", handle: async ({ request, response, url, assistant, localHost, runtimeIntegrations }) => Boolean(assistant) && await handleAttentionHttp(request, response, url,
    { ...backgroundTaskAttention(localHost), notifications: () => assistantNotifications(assistant!), personalAccess: personalAccessAttention(localHost, runtimeIntegrations) }) },
  // The person's own, whichever project the page is in (125-3a).
  { id: "notifications", handle: async ({ request, response, url, serverOptions, localHost, composition, agentHost, assistant }) => Boolean(assistant)
    && await handleNotificationsHttp(request, response, url, { host: localHost, home: serverOptions.homeDirectory!, pages: installedPagesPort(composition.withCatalog, serverOptions.homeDirectory!),
      current: () => assistantNotifications(assistant!),
      placeOf: id => { const asked = agentHost.reviews.get(id); return asked ? waitingPlace(asked) : undefined; }, assertAccountCurrent: serverOptions.assertAccountCurrent }) },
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
export function assistantPortsFor(
  homeDirectory: string,
  composition: LocalWebComposition,
  localHost: MolisWorkLocalHost,
  agentHost: AgentHost,
  agentReady: () => Promise<void>,
  page?: { reference: LocalHostProjectReference; title: string | undefined },
  accountName?: () => string | undefined,
): AssistantHttpPorts & { projectRef?: LocalHostProjectReference } {
  const home = { homeDirectory };
  return { localHost, homeDirectory, agentHost, agentReady, ...(page ? { projectRef: page.reference } : {}), ...(accountName ? { accountName } : {}),
    projectReference: async projectId => projectId === page?.reference.project_id ? page.reference : composition.withCatalog(home, catalog => {
      const project = catalog.getProject(projectId); return molisWorkHostProjectReference({ databasePath: project.database_path, projectId }); }),
    projectTitle: async projectId => projectId === page?.reference.project_id && page.title !== undefined ? page.title
      : composition.withCatalog(home, catalog => projectOrNull(catalog, projectId)?.display_name ?? null),
  };
}

// The project's own platform routes (specs/archive/repository-anti-corruption W5-07). None names a plugin package; the plugin
// surfaces' entries, and the order of the whole table, are in web-request.ts.

export const pluginPageRoute: WebRoute<ProjectRequestContext> = { id: "plugin-page",
  handle: context => handlePluginPageHttp(context, context.hostReference, () => context.shownPluginsFresh(context.hostReference.project_id)) };

export const directoryGrantRoute: WebRoute<ProjectRequestContext> = { id: "directory-grant",
  handle: context => handleDirectoryGrantHttp(context, context.hostReference) };

/** A plugin's side panel tab (specs/archive/side-panel D13): the declared `side` view, served for a plugin enabled here. */
export const sideViewRoute: WebRoute<ProjectRequestContext> = { id: "side-view", handle: async context => {
  const { request, response, url, options, shownPlugins, composition, controlToken } = context;
  const sideView = /^\/(?:side|home-view)\/([^/]+)\/([^/]+)$/u.exec(url.pathname), slot = url.pathname.startsWith("/home-view/") ? "home" as const : "side" as const;
  if (!sideView || request.method !== "GET" || !options.project) return false;
  const { PAGE_CSP, workbenchRenderer } = composition;
  const projectId = options.project.project_id;
  // The same plugins the page shows: the ones this partition has.
  const { state, directory } = await readProjectUi(context);
  const enabled = await shownPlugins(projectId), routePrefix = projectRoutePrefix(options);
  let projectPluginId: string;
  let viewId: string;
  try {
    projectPluginId = decodeLocalWebPathPart(sideView[1]!);
    viewId = decodeLocalWebPathPart(sideView[2]!);
  } catch (error) {
    sendLocalWebRefusal(response, error);
    return true;
  }
  const html = workbenchRenderer.renderSideViewDocument({ projectPluginId, viewId, slot,
    projectId, routePrefix, enabled, controlToken,
    directory: mergePluginDirectories(directory, pagePluginDirectory(context.serverOptions.homeDirectory)),
    resolve(view) {
      const platform = projectPluginPlatform(state, view.plugin_id), manifest = platform?.supervisor.manifest(view.plugin_id);
      const bound = manifest && runtimePanelView(platform, { manifest }, slot, view.view_id);
      if (!bound) return;
      const { owner, mount } = bound;
      owner.assertCurrent();
      if (owner.packaged) return { mount, projection: installedStagePath(routePrefix, view.plugin_id, owner.installation, { slot, view_id: view.view_id }) };
      return { mount, producer: owner.producer };
    } });
  if (!html) {
    // Shown inside the panel's frame: a sentence in the panel's colours, not a JSON body.
    response.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    response.end(workbenchRenderer.renderUnavailableSideView(slot));
    return true;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(html);
  return true;
} };

/** The side panel's file tab: sources, entries and one preview, read through the action directory as the person. */
export const sideFilesRoute: WebRoute<ProjectRequestContext> = { id: "side-files", handle: async ({ request, response, url, localHost, hostReference, options, shownPluginsFresh }) =>
  url.pathname.startsWith("/api/side/files/") && await handleSideFilesHttp(request, response, url, { localHost, reference: hostReference,
    shownPlugins: async () => new Set(await shownPluginsFresh(options.project?.project_id ?? hostReference.project_id)) }) };

/**
 * The Runtime the project's Agent sessions run on: the registered project setting every caller uses (null is the Home default). This
 * route adapts the form, and says which Runtimes can be picked now and, when the pick is no longer one of them, why: the picker
 * stays in view then so the pick can be changed or reset.
 */
export const projectRuntimeRoute: WebRoute<ProjectRuntimeContext> = { id: "project-runtime", handle: async ({ request, response, url, options, localHost, hostReference, agentHost, agentReady }) => {
  if (url.pathname !== "/api/project-settings/runtime" || !options.project || !["GET", "POST"].includes(request.method ?? "")) return false;
  const actions = bindLocalWebActions(localHost, hostReference, ["projects:settings"]);
  try {
    await agentReady();
    const read = async () => (await actions.invoke(runtimeSettingsActions.read, { keys: [PROJECT_RUNTIME_KEY] })).values[0]!;
    let setting;
    if (request.method === "POST") {
      const { runtime_id: runtimeId, expected_revision, request_id } = await readBody(request);
      if (runtimeId !== null && typeof runtimeId !== "string") throw new ActionError("actions.input_invalid", "Expected a runtime selection or reset", { text_key: "workbench.web.error.choose-runtime" });
      if (typeof request_id !== "string" || (expected_revision !== undefined && typeof expected_revision !== "string")) {
        throw new ActionError("actions.input_invalid", "Invalid request identifier or revision", { text_key: "common.error.invalid" });
      }
      const result = await actions.invoke(runtimeSettingsActions.write, { key: PROJECT_RUNTIME_KEY, layer: "project",
        change: runtimeId === null ? { inherit: true } : { set: runtimeId }, request_id,
        ...(expected_revision !== undefined ? { expected_revision } : {}) });
      setting = result.values[0]!;
    } else {
      setting = await read();
    }
    const runtimes = agentHost.descriptors();
    const selected = setting.state === "ok" && typeof setting.layers?.project === "string" ? setting.layers.project : null;
    const resolved = resolveProjectRuntime(runtimes, selected);
    sendJson(response, 200, { runtimes: runtimes.filter(hostsAgentSessions).map(({ runtime_id, display_name }) => ({ runtime_id, display_name })),
      selected, revision: setting.revision, problem: resolved.picked && !resolved.runtime
        ? uiText.text("workbench.project-settings.runtime-offline", { name: runtimes.find(item => item.runtime_id === selected)?.display_name ?? selected ?? "" }) : null });
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
} };

/** The project's inputs and output (read, and one change at a time) and the folder window, as the person under the project setting's permission. */
export const workspaceMembershipRoute: WebRoute<ProjectRuntimeContext> = { id: "workspace-membership", handle: ({ request, response, url, options, localHost, hostReference, composition, serverOptions }) =>
  handleProjectWorkspaceHttp({ method: request.method, pathname: url.pathname, hasProject: Boolean(options.project),
    actions: bindLocalWebActions(localHost, hostReference, ["projects:settings"]),
    readBody: () => readBody(request), respond: (status, body) => writeLocalJson(response, status, body),
    pickDirectory: () => pickLocalDirectory(),
    defaultOutput: read => composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => defaultOutputOf(catalog, options.project!.project_id, read)) }) };

/**
 * The project's default location and whether it is made: only looked at when it is one of the project's folders (read, never made).
 * `read` is the `projects.directories.get@1` answer the same request already drew, so this adds no second read of the project's directories.
 */
function defaultOutputOf(
  catalog: Pick<MolisWorkProjectCatalog, "defaultOutputDirectoryId" | "prepareWorkspaceDirectory" | "listWorkspaceDirectory">,
  projectId: string,
  read: ProjectDirectories,
) {
  const workspaceId = catalog.defaultOutputDirectoryId(projectId);
  const toolBroughtIds = catalog.listWorkspaceDirectory(projectId)
    .filter(item => !isProjectOutputWorkspaceId(item.workspace_id) && !item.person_project_ids.includes(projectId))
    .map(item => item.workspace_id);
  if (!read.directories.some(item => item.workspace_id === workspaceId)) return { workspace_id: workspaceId, made: true, tool_brought_ids: toolBroughtIds };
  // A folder that cannot be looked at (a symbolic link, say) is not called unmade: its own refusal comes when it is used.
  try { return { workspace_id: workspaceId, made: catalog.prepareWorkspaceDirectory(projectId, workspaceId, "read").exists, tool_brought_ids: toolBroughtIds }; } catch { return { workspace_id: workspaceId, made: true, tool_brought_ids: toolBroughtIds }; }
}

/** The project's installed packages: their pages and calls, each to the package's own sandboxed process (47-1: the platform's). */
export const installedPluginsRoute: WebRoute<ProjectRuntimeContext> = { id: "installed-plugins", handle: ({ request, response, url, store, options, serverOptions, pluginServices, pluginPorts, composition, controlToken }) =>
  handleInstalledPluginHttp(request, response, url, { ...pluginServices, store, artifacts: pluginPorts.artifacts, processItems: pluginPorts.processItems, projectId: options.projectId, homeDirectory: serverOptions.homeDirectory,
    routePrefix: projectRoutePrefix(options), accountRegistration: composition.accountRegistration, pageCsp: composition.PAGE_CSP, actorId: LOCAL_PERSON_ACTOR_ID }, controlToken) };

/** Project routes use the installation's declaration and the same partition switch as its actions. */
export const runtimePluginsRoute: WebRoute<ProjectRuntimeContext> = { id: "runtime-plugins", handle: async ({ request, response, url, options, composition, serverOptions, pluginPorts }) => {
  const updates = url.pathname === "/api/plugins/runtime/updates" || isPluginEventManagementPath(url.pathname);
  const id = updates ? undefined : /^\/api\/plugins\/([^/]+)\//u.exec(url.pathname)?.[1];
  if (!updates && !isPluginOrPlatformId(id)) return false;
  const home = serverOptions.homeDirectory;
  let enabled = !!options.project;
  if (id) {
    const directory = pluginReachDirectory(home);
    if (options.project) enabled = await composition.withCatalog({ homeDirectory: home }, catalog =>
      projectReachState(catalog, options.project!.project_id, home, directory)(id) !== "outside");
  }
  if (!enabled) { sendLocalWebRefusal(response, new ActionError("actions.plugin_disabled", "Plugin disabled in project", { text_key: "common.error.plugin-disabled" })); return true; }
  return handleProjectPluginHttp(request, response, url, pluginPorts);
} };

/** Small reads the shell and the desktop app poll: health, the terminal client, the board cursor. */
export const projectProbeRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "health", handle: ({ request, response, url, options }) => {
    if (request.method !== "GET" || url.pathname !== "/health") return false;
    sendJson(response, 200, { status: "ok", process_id: process.pid, service_process_id: serviceProcessId(), project_id: options.projectId, desktop_tui: true });
    return true;
  } },
  { id: "pty-client", handle: ({ request, response, url, composition }) => {
    if (request.method !== "GET" || url.pathname !== "/desktop/pty-client.js") return false;
    composition.servePtyClient(request, response);
    return true;
  } },
  { id: "board-cursor", handle: ({ request, response, url, store, options, serverOptions }) => {
    if (request.method !== "GET" || url.pathname !== "/api/board/cursor") return false;
    sendJson(response, 200, { observed_event_cursor: projectBoardCursor(store, options.projectId, serverOptions.homeDirectory) });
    return true;
  } },
];

/** The person's checks and hooks by project folder (115-3). */
export const agentChecksRoute: WebRoute<ProjectRuntimeContext> = { id: "agent-checks", handle: async ({ request, response, url, localHost, options, agentHost, agentReady, serverOptions, homeActions, composition }) => {
  if (url.pathname !== AGENT_CHECKS_PATH) return false;
  await agentReady();
  const folders = async () => (await homeActions.invoke(projectDirectoryActions.get, {})).directories.filter(folder => folder.realpath_verified && folder.state !== "missing")
    .sort((a, b) => Number(b.default) - Number(a.default)).map(folder => ({ ...folder, read_only: folder.access !== "read_write",
      // The default location is made the first time something is run or written in it (SSC-24), a check of the person's too.
      ...(folder.state === "not_created" ? { prepare: () => composition.withCatalog({ homeDirectory: serverOptions.homeDirectory! }, catalog => { catalog.prepareWorkspaceDirectory(options.projectId, folder.workspace_id, "write"); }) } : {}) }));
  return handleAgentChecksHttp(request, response, url, { host: localHost, projectId: options.projectId, agentHost, folders, assertAccountCurrent: serverOptions.assertAccountCurrent,
    settingsPage: () => effectivePluginManifests(options.projectId, serverOptions.homeDirectory!).find(manifest => manifest.ui.views?.some(view => view.settings_checks))?.plugin_uuid });
} };

/** The person's network switches beside a conversation (115-2). */
export const agentNetworkRoute: WebRoute<ProjectRuntimeContext> = { id: "agent-network", handle: async ({ request, response, url, localHost, options, agentHost, agentReady, serverOptions }) => {
  if (url.pathname !== AGENT_NETWORK_PATH) return false;
  await agentReady();
  return handleAgentNetworkHttp(request, response, url, { host: localHost, projectId: options.projectId, agentHost, assertAccountCurrent: serverOptions.assertAccountCurrent });
} };

/** The page or the computer a conversation waits for, or did without (115-4). */
export const agentSurfaceRoute: WebRoute<ProjectRuntimeContext> = { id: "agent-surface", handle: async ({ request, response, url, localHost, options, agentHost, agentReady, serverOptions }) => {
  if (url.pathname !== AGENT_SURFACE_PATH) return false;
  await agentReady();
  return handleAgentSurfaceHttp(request, response, url, { host: localHost, projectId: options.projectId, agentHost, assertAccountCurrent: serverOptions.assertAccountCurrent });
} };

/**
 * The Host's review queue, including a confirm for the round that holds the computer while another project is open.
 * Deciding sits under /api/, so the local control guard already required same-origin, the token and a one-time key.
 */
export const agentReviewsRoute: WebRoute<ProjectRuntimeContext> = { id: "agent-reviews", handle: async ({ request, response, url, store, localHost, hostReference, options, agentHost, agentReady, serverOptions }) => {
  if (url.pathname !== "/api/agent/reviews" && !url.pathname.startsWith("/api/agent/reviews/")) return false;
  const projectId = options.projectId;
  if (noneHandedOver(request, response, url, { agentHost, projectId })) return true;
  await agentReady();
  return handleAgentReviewHttp(request, response, url, {
    host: localHost,
    projectId,
    agentHost,
    actorId: LOCAL_PERSON_ACTOR_ID,
    assertAccountCurrent: serverOptions.assertAccountCurrent,
    computerHolder: () => computerHolderFor(localHost)?.() ?? null,
    pluginWords: runningPluginTextIn({ store, localHost, projectId: hostReference.project_id }),
    // An uncertain plugin operation is checked by the kind's own reconcile action, as the person, and only the asking installation's
    // (batch 109-2): the platform reads no plugin's place itself. Its answer is evidence to look at, never proof of who changed it.
    observe: async review => {
      const operation = pluginOperationOf(review);
      if (review.project_id !== projectId || !operation?.reconcile_action) throw new ActionError("actions.unavailable", "Original review action unavailable", { text_key: "workbench.agent-review.reconcile-unavailable" });
      const actions = bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS);
      const view = await actions.discoverOne(operation.reconcile_action);
      if (!view || view.provider.plugin_install_id !== review.reference.owner.install_id) throw new ActionError("actions.unavailable", "Original review action unavailable", { text_key: "workbench.agent-review.reconcile-unavailable" });
      const input: PluginReviewReconcileInput = { review_id: review.review_id, operation_id: operation.operation_id, workspace_id: operation.workspace_id };
      const ask = () => actions.invoke(view, input) as Promise<PluginReviewReconcileAnswer>;
      const answer = await (agentHost.reviews.receipt(review.review_id)?.effect_uncertain ? whileCheckingOutcome(review.reference.owner.install_id, ask) : ask());
      if (typeof answer?.revision !== "string" || !answer.revision || typeof answer.matches_before !== "boolean" || typeof answer.matches_after !== "boolean") {
        throw new ActionError("actions.execution_failed", "Invalid review observation", { text_key: "workbench.agent-review.recovery-unreadable" });
      }
      const { plugin_id, install_id } = review.reference.owner;
      const words = answer.fields === undefined ? null : await runningPluginTextIn({ store, localHost, projectId: hostReference.project_id })({ plugin_id, install_id });
      return { revision: answer.revision, observed_at: new Date().toISOString(), matches_before: answer.matches_before, matches_after: answer.matches_after,
        ...(words ? { fields: boundReviewFields(answer.fields, pluginTextOwner(words.manifest)) } : {}) };
    },
  });
} };

export const boardRoute: WebRoute<ProjectRuntimeContext> = { id: "board", handle: async ({ request, response, url, readWebView }) => {
  if (request.method !== "GET" || url.pathname !== "/api/board") return false;
  const { plugin_stage_views: _views, ...view } = await readWebView();
  sendJson(response, 200, view);
  return true;
} };

/** Search, placement and the context row reach every plugin through the same directory and the person's own authority in this project. */
export const directoryRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "search", handle: ({ request, response, url, localHost, hostReference }) =>
    handleSearchHttp(request, response, url, signal => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS, { signal })) },
  // The unified input's `+` sources (S-composer-source-call): every plugin's `composer_source`, as the person, in this project.
  { id: "composer-sources", handle: ({ request, response, url, store, localHost, hostReference }) =>
    handleComposerSourcesHttp(request, response, url, signal => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS, { signal }),
      runningPluginTextIn({ store, localHost, projectId: hostReference.project_id })) },
  // The workbench directory: the rows of the plugins whose pages are in front, as the person (decision 104).
  { id: "workbench-directory", handle: ({ request, response, url, store, localHost, hostReference }) =>
    handleWorkbenchDirectoryHttp(request, response, url, signal => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS, { signal }),
      runningPluginTextIn({ store, localHost, projectId: hostReference.project_id })) },
  // Project knowledge's management page and side panel tab (specs/project-knowledge §8), as the person.
  { id: "knowledge", handle: ({ request, response, url, localHost, hostReference }) =>
    handleKnowledgeHttp(request, response, url, { localHost, projectRef: hostReference }) },
  // The side panel's reader of the project's folders: open, read on, fix a snapshot or a quote (Files retirement), as the person.
  { id: "materials", handle: ({ request, response, url, localHost, hostReference }) =>
    handleMaterialsHttp(request, response, url, { localHost, projectRef: hostReference }) },
  // A project's plugins: what is installed with what it asked for, installing a package, taking an agreement back (ac-trust T7), as the person.
  { id: "plugin-trust", handle: ({ request, response, url, localHost, hostReference, serverOptions }) =>
    handleSkillSettingsHttp(request, response, url, localHost, hostReference).then(async handled => handled || await handlePluginDataHttp(request, response, url, { localHost, home: serverOptions.homeDirectory }) || handlePluginTrustHttp(request, response, url, { localHost, projectRef: hostReference })) },
  // The 「能力包」 page (specs/archive/capability-pack §4.7, §4.9): the kit, its exports and prompt edits brought back, as the person in this project.
  { id: "kit", handle: ({ request, response, url, localHost, hostReference }) => handleKitSettingsHttp(request, response, url, localHost, hostReference) },
  // The project's guidance in its settings (specs/plugin-equal-standing/contract-design.md §9), as the person.
  { id: "project-guidance", handle: ({ request, response, url, localHost, hostReference }) => handleProjectGuidanceHttp(request, response, url, localHost, hostReference) },
  // The task panel (specs/work-line §6): the project's background tasks and the commands their rows offer, as the person.
  { id: "mainline-event-surfaces", handle: ({ request, response, url, localHost, hostReference }) => handleMainlineEventSurfacesHttp(request, response, url, localHost, hostReference) },
  { id: "mainline", handle: ({ request, response, url, localHost, hostReference }) => handleMainlineHttp(request, response, url, localHost, hostReference) },
  // The requirement column (specs/proactive-assistant §7.3.1): what was asked of a piece of work, how each item was checked, and the person's accept or return.
  { id: "acceptance", handle: ({ request, response, url, localHost, hostReference }) => handleAcceptanceHttp(request, response, url, localHost, hostReference) },
  // The shell's UI stages in this project, through the same door as the Home's (observation-collection §4).
  { id: "observation-ui", handle: ({ request, response, url, localHost, hostReference }) => handleObservationShellHttp(request, response, url, localHost, hostReference) },
  { id: "observation-api", handle: ({ request, response, url, localHost, hostReference }) => handleObservationHttp(request, response, url, localHost, hostReference) },
  // 设置 › 评测 opened inside a project: the evaluation is the Home's, the same as from the Home.
  { id: "evaluation-api", handle: ({ request, response, url, localHost }) => handleEvaluationHttp(request, response, url, localHost) },
  { id: "placement", handle: ({ request, response, url, localHost, hostReference, serverOptions }) =>
    handlePlacementHttp(request, response, url, () => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS), {
      homeDirectory: serverOptions.homeDirectory, projectId: hostReference.project_id, host: localHost,
      projectReaders: () => projectActionLocaleReaders(localHost, hostReference),
    }) },
  { id: "publishing", handle: ({ request, response, url, localHost, hostReference }) =>
    handlePublishingHttp(request, response, url, () => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS)) },
  // What the person has in hand, ranked from the same directory under their own authority (specs/archive/contextual-interaction).
  { id: "contextual", handle: async context => context.url.pathname.startsWith("/api/contextual/")
    && await handleContextualHttp(context.request, context.response, context.url, contextualPorts(context)) },
  { id: "functions", handle: async ({ request, response, url, serverOptions, localHost, hostReference }) => Boolean(serverOptions.homeDirectory)
    && await handleFunctionsHttp(request, response, url, {
      homeDirectory: serverOptions.homeDirectory,
      actions: bindLocalWebActions(localHost, hostReference, [...HOME_ACTION_PERMISSIONS, "functions:manage"]),
    }) },
];

/** This project's memories (and the person's own), the Assistant scoped to this project, and what needs the person's attention. */
export const projectAssistantRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "blueprints", handle: ({ request, response, url, hostReference, localHost, controlToken, composition, serverOptions }) =>
    handleBlueprintHttp(request, response, url, localHost, controlToken, composition, hostReference, serverOptions.assertAccountCurrent, serverOptions.homeDirectory) },
  { id: "memory", handle: async context => {
    const { request, response, url, serverOptions, localHost, hostReference } = context, assistant = projectAssistant(context);
    return Boolean(serverOptions.homeDirectory) && url.pathname.startsWith("/api/memory/") && await handleMemoryHttp(request, response, url,
      { localHost, projectRef: hostReference, ...(assistant ? { assistantBinding: id => assistantServiceFor(assistant).service.memorySessionBinding(id) } : {}) });
  } },
  { id: "assistant", handle: async context => {
    const assistant = projectAssistant(context);
    return Boolean(assistant) && context.url.pathname.startsWith("/api/assistant/") && await handleAssistantHttp(context.request, context.response, context.url, assistant!, context.serverOptions.assertAccountCurrent);
  } },
  // The Assistant's own look at the project's automation (specs/automation-recommender §7): its card goes in this project's work for it, and stands under 「建议」.
  { id: "automation-offer", handle: async context => {
    const assistant = projectAssistant(context);
    if (!assistant || context.url.pathname !== "/api/automation/recommendations/offer") return false;
    const ports = assistant;
    return await handleAutomationRecommendationsHttp(context, {
      place: async (input, assertBeforeStart) => {
        const placed = await assistantServiceFor(ports).service.offers.placeForPerson(input, { project_ref: context.hostReference, assertBeforeStart });
        attentionChanged(context.hostReference.project_id);
        return placed;
      },
    });
  } },
  { id: "attention", handle: async context => {
    const assistant = projectAssistant(context);
    const { request, response, url, store, options, localHost, hostReference, serverOptions } = context;
    const home = url.searchParams.get("view") === "home" && !pluginPageRequest(request);
    return Boolean(assistant) && await handleAttentionHttp(request, response, url, {
      notifications: () => assistantNotifications(assistant!), personalAccess: personalAccessAttention(localHost, context.runtimeIntegrations),
      ...(home ? backgroundTaskAttention(localHost)
        : { boardCursor: () => projectBoardCursor(store, options.projectId, serverOptions.homeDirectory), mainline: mainlineAttention(request, localHost, hostReference, true) }),
    });
  } },
];

/** Monotonic project event cursor across `molis-work.db` and active partition-library plugin journals (`113-4`). */
const projectBoardCursor = (store: ProjectRuntimeContext["store"], projectId: string, homeDirectory?: string): number =>
  store.eventCursor(projectId) + (homeDirectory ? existingPartitionPluginHost(homeDirectory)?.partitionJournalCursor(projectId) ?? 0 : 0);

const projectAssistant = ({ serverOptions, composition, localHost, agentHost, agentReady, hostReference, options }: ProjectRuntimeContext) => serverOptions.homeDirectory
  ? assistantPortsFor(serverOptions.homeDirectory, composition, localHost, agentHost, agentReady, { reference: hostReference, title: options.project?.display_name }, serverOptions.accountName) : null;

export const homeDockRoute: WebRoute<ProjectRuntimeContext> = { id: "home-dock", handle: ({ request, response, url, homeActions, webViewCache, options }) =>
  handleHomeDockJudgmentHttp(request, response, url, { actions: homeActions, invalidateWebView: () => webViewCache.delete(options.databasePath) }) };

/**
 * The last entry: an address this project does not have. A person (a page request, not an API call) lands in the
 * workbench and is told so there, never on a bare error body.
 */
export const projectNotFoundRoute: WebRoute<ProjectRuntimeContext> = { id: "not-found", handle: ({ request, response, url, options }) => {
  if (request.method === "GET" && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/assets/")
    && (requestHeader(request, "accept") ?? "").includes("text/html")) {
    response.writeHead(302, { location: `${options.routePrefix ?? ""}/?missing=${encodeURIComponent(url.pathname)}`, "cache-control": "no-store" });
    response.end();
    return true;
  }
  sendLocalWebRefusal(response, new ActionError("actions.missing", "Page API not found", { text_key: "workbench.project-platform-routes.page-api-not-found" }));
  return true;
} };

import { PROJECT_RUNTIME_KEY, runtimeSettingsActions } from "./project-runtime-setting-actions.js";
import { PLUGIN_ID } from "@molis-ai/molis-work-plugin-sdk";
import { handleSkillSettingsHttp } from "./agent-definitions/skill-settings-http.js";
import { handleKitSettingsHttp } from "./kit-settings-http.js";
import { handleProjectGuidanceHttp } from "./project-guidance-http.js";
import { handleMainlineHttp, mainlineAttention } from "./mainline-http.js";
import { handleAcceptanceHttp } from "./acceptance-http.js";
import { handleWorkTerminalHttp } from "./work-terminal-http.js";
import { handleMainlineEventSurfacesHttp } from "./mainline-event-surfaces-http.js";
import { handlePluginPageHttp } from "./plugin-page-http.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { projectSettingsCapabilities, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentWriteCheckerActions, hostsAgentSessions, resolveProjectRuntime, type AgentWriteCheckerList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { pluginReachable, projectReachablePlugins, reachEntry } from "./project-action-availability.js";
import { homePluginsOutsideBuild } from "./home-registration.js";
import { NO_FAVICON_LINK, t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindLocalWebActions } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { HOME_ACTION_PERMISSIONS } from "./home-actions.js";
import { handleAgentStudioHttp } from "./plugin-builder/agent-surface.js";
import { handleInstalledPluginHttp } from "./installed-plugin-http.js";
import { configuredModelChoices } from "./configured-models.js";
import { handleSideFilesHttp } from "./side-files-http.js";
import { handleProjectWorkspaceHttp } from "./project-workspace-http.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { pickLocalDirectory } from "./directory-picker.js";
import { handleFunctionsHttp } from "./judgment-rules-http.js";
import { handleAgentReviewHttp } from "./agent-review-http.js";
import { computerHolderFor } from "./computer/computer-surfaces.js";
import { pluginOperationOf } from "@molis-ai/molis-work-service-agent-host";
import type { PluginReviewReconcileAnswer, PluginReviewReconcileInput } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { isPluginEventManagementPath } from "./plugin-event-http.js";
import { handleProjectPluginHttp, pluginEventsPending } from "./project-plugin-http.js";
import { assistantNotices, assistantServiceFor, handleAssistantHttp } from "./assistant/assistant-http.js";
import { assistantWords } from "./assistant/assistant-saved-text.js";
import { handleAutomationRecommendationsHttp } from "./automation-recommendations-http.js";
import { handleAttentionHttp } from "./attention-http.js";
import { onAttentionChange } from "./attention-changes.js";
import { hostBackgroundTasks } from "./home-overview.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { handleMemoryHttp } from "./memory/memory-host.js";
import { handleHomeDockJudgmentHttp } from "./home-dock-http.js";
import { handleHomePagesHttp } from "./home-pages-http.js";
import { handleSearchHttp } from "./search-http.js";
import { isProjectOutputWorkspaceId } from "@molis-ai/molis-work-module-projects";
import { handleComposerSourcesHttp } from "./composer-sources-http.js";
import { runningPluginTextIn } from "./running-plugin-text.js";
import { handleDirectoryGrantHttp } from "./plugin-directory-http.js";
import { handleKnowledgeHttp } from "./knowledge-http.js";
import { handleMaterialsHttp } from "./materials-http.js";
import { handlePluginTrustHttp } from "./plugin-trust-http.js";
import { handlePlacementHttp } from "./placement-http.js";
import { handleContextualHttp } from "./contextual/contextual-http.js";
import { serviceProcessId } from "./web-runtime-settings.js";
import { sendLocalWebJson as sendJson, readLocalWebBody as readBody, requestHeader } from "./web-http.js";
import { htmlLang } from "./web-locale.js";
import { assistantPortsFor } from "./web-catalog-index-routes.js";
import { contextualPorts, projectRoutePrefix, type ProjectRequestContext, type ProjectRuntimeContext } from "./web-project-context.js";
import type { WebRoute } from "./web-route-table.js";
import { handleObservationShellHttp } from "./observation-shell-entry.js";
import { handleObservationHttp } from "./observation-http.js";
import { handleBlueprintHttp } from "./blueprint-http.js";

// The project's own platform routes (specs/archive/repository-anti-corruption W5-07). None names a plugin package; the plugin
// surfaces' entries, and the order of the whole table, are in web-request.ts.

export const pluginPageRoute: WebRoute<ProjectRequestContext> = { id: "plugin-page",
  handle: context => handlePluginPageHttp(context, context.hostReference, () => context.shownPluginsFresh(context.hostReference.project_id)) };

export const directoryGrantRoute: WebRoute<ProjectRequestContext> = { id: "directory-grant",
  handle: context => handleDirectoryGrantHttp(context, context.hostReference) };

/** A plugin's side panel tab (specs/archive/side-panel D13): the declared `side` view, served for a plugin enabled here. */
export const sideViewRoute: WebRoute<ProjectRequestContext> = { id: "side-view", handle: async ({ request, response, url, options, shownPlugins, composition, controlToken }) => {
  const sideView = /^\/side\/([^/]+)\/([^/]+)$/u.exec(url.pathname);
  if (!sideView || request.method !== "GET" || !options.project) return false;
  const { PAGE_CSP, workbenchRenderer } = composition;
  const projectId = options.project.project_id;
  // The same plugins the page shows: the ones this partition has.
  const enabled = await shownPlugins(projectId);
  const html = workbenchRenderer.renderSideViewDocument({ projectPluginId: decodeURIComponent(sideView[1]!), viewId: decodeURIComponent(sideView[2]!),
    projectId, routePrefix: `/projects/${encodeURIComponent(projectId)}`, enabled, controlToken });
  if (!html) {
    // Shown inside the panel's frame: a sentence in the panel's colours, not a JSON body.
    response.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP });
    response.end(`<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">${NO_FAVICON_LINK}</head><body style="margin:16px;font:13px/1.6 system-ui,sans-serif;color:GrayText;background:Canvas">${escapeHtml(uiText.text("workbench.project-platform-routes.side-panel-content-gone-plugin-may-have-been"))}</body></html>`);
    return true;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP });
  response.end(html);
  return true;
} };

/** The side panel's file tab: sources, entries and one preview, read through the action directory as the person. */
export const sideFilesRoute: WebRoute<ProjectRequestContext> = { id: "side-files", handle: async ({ request, response, url, localHost, hostReference, options, shownPlugins }) =>
  url.pathname.startsWith("/api/side/files/") && await handleSideFilesHttp(request, response, url, { localHost, reference: hostReference,
    shownPlugins: async () => new Set(await shownPlugins(options.project!.project_id)) }) };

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
      if (runtimeId !== null && typeof runtimeId !== "string") throw new ActionError("actions.input_invalid", "请选择一个运行时，或恢复为默认运行时");
      if (expected_revision === undefined && request_id === undefined) {
        // Older pickers can remember an offline runtime and show its name until it returns.
        await actions.invoke(projectSettingsCapabilities.selectRuntime, [runtimeId]);
        setting = await read();
      } else {
        if (typeof expected_revision !== "string" || typeof request_id !== "string") throw new ActionError("actions.input_invalid", "保存需要已查看的版本和请求编号");
        const result = await actions.invoke(runtimeSettingsActions.write, { key: PROJECT_RUNTIME_KEY, layer: "project",
          change: runtimeId === null ? { inherit: true } : { set: runtimeId }, expected_revision, request_id });
        setting = result.values[0]!;
      }
    } else {
      setting = await read();
    }
    const runtimes = agentHost.descriptors();
    const selected = setting.state === "ok" && typeof setting.layers?.project === "string" ? setting.layers.project : null;
    const resolved = resolveProjectRuntime(runtimes, selected);
    sendJson(response, 200, { runtimes: runtimes.filter(hostsAgentSessions).map(({ runtime_id, display_name }) => ({ runtime_id, display_name })),
      selected, revision: setting.revision, problem: resolved.picked && !resolved.runtime ? resolved.reason : null });
  } catch (error) { const refusal = actionErrorResponse(error); sendJson(response, refusal.status, refusal.body); }
  return true;
} };

/** The project's inputs and output (read, and one change at a time) and the folder window, as the person under the project setting's permission. */
export const workspaceMembershipRoute: WebRoute<ProjectRuntimeContext> = { id: "workspace-membership", handle: ({ request, response, url, options, localHost, hostReference, composition, serverOptions }) =>
  handleProjectWorkspaceHttp({ method: request.method, pathname: url.pathname, hasProject: Boolean(options.project),
    actions: bindLocalWebActions(localHost, hostReference, ["projects:settings"]),
    readBody: () => readBody(request), respond: (status, body) => sendJson(response, status, body),
    pickDirectory: () => pickLocalDirectory(),
    defaultOutput: read => composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => defaultOutputOf(catalog, options.project!.project_id, read)) }) };

/**
 * The project's default output directory and whether it is made: only looked at when it is one of the project's folders (read, never made).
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

/**
 * The after-write checkers of the project's authorized workspaces (specs/prologue-adoption §6.0p.13): the person's own two
 * actions, called as the person. This route only adapts the form: it checks nothing itself and answers a refusal with the
 * action's own code, so a stale version is a 409 and an invalid checker a 400 with the action's words.
 */
export const projectWriteCheckersRoute: WebRoute<ProjectRuntimeContext> = { id: "project-write-checkers", handle: async ({ request, response, url, options, localHost, hostReference }) => {
  if (url.pathname !== "/api/project-settings/write-checkers" || !options.project || !["GET", "POST"].includes(request.method ?? "")) return false;
  const actions = bindLocalWebActions(localHost, hostReference, ["projects:settings"]);
  try {
    sendJson(response, 200, request.method === "POST"
      ? await actions.invoke<unknown, AgentWriteCheckerList>(agentWriteCheckerActions.save, await readBody(request))
      : await actions.invoke(agentWriteCheckerActions.list, {}));
  } catch (error) { const refusal = actionErrorResponse(error); sendJson(response, refusal.status, refusal.body); }
  return true;
} };

/** The project's installed signed packages: their pages and calls, each to the package's own sandboxed process (47-1: the platform's). */
export const installedPluginsRoute: WebRoute<ProjectRuntimeContext> = { id: "installed-plugins", handle: ({ request, response, url, store, options, serverOptions, pluginServices, composition, controlToken }) =>
  handleInstalledPluginHttp(request, response, url, { store, projectId: options.projectId, homeDirectory: serverOptions.homeDirectory,
    routePrefix: projectRoutePrefix(options), accountRegistration: composition.accountRegistration, pageCsp: composition.PAGE_CSP, actorId: LOCAL_PERSON_ACTOR_ID, actions: pluginServices.actions,
    ...(pluginServices.dependencyCheck ? { dependencyCheck: pluginServices.dependencyCheck } : {}) }, controlToken) };

/** The agent-built plugin studio: Prologue designer and code agent, sandboxed plugin backends. */
export const pluginStudioRoute: WebRoute<ProjectRuntimeContext> = { id: "plugin-studio", handle: ({ request, response, url, store, options, serverOptions, pluginServices, composition, controlToken, localHost }) =>
  handleAgentStudioHttp(request, response, url, { store, projectId: options.projectId, homeDirectory: serverOptions.homeDirectory,
    routePrefix: projectRoutePrefix(options), accountRegistration:composition.accountRegistration,
    // The one model list the platform keeps (V-13): what plugins read through `services.model`.
    models: async () => serverOptions.homeDirectory ? configuredModelChoices(serverOptions.homeDirectory) : [], actorId: LOCAL_PERSON_ACTOR_ID,
    actions: pluginServices.actions,
    homeActions: { registry: localHost.actionRegistry(), client: localHost.homeActionClient(), inspect: caller => localHost.inspectActions(caller), project_id: null },
    homeInstallations: async () => {
      const home = localHost.homePlugins;
      if (!home) return [];
      await home.ready();
      return home.installations().filter(record => record.publisher_trust === "pinned" && record.state !== "uninstalled").map(record => ({ record, error: home.packageError(record.plugin_id) }));
    },
    // A generated plugin's design may need a built-in plugin this project has not enabled; the person enables it here.
    ...(options.project ? { enablePlugin: async (pluginId: string) => {
      const entry = builtinPluginByManifestId(pluginId);
      if (!entry) throw new Error('这个插件不能在项目里启用：' + pluginId);
      await composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => catalog.commit(() => catalog.addProjectPlugin({ project_id: options.project!.project_id, plugin_id: entry.project_plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID })));
    } } : {}),
    ...(pluginServices.dependencyCheck ? { dependencyCheck: pluginServices.dependencyCheck } : {}) }, controlToken) };

/**
 * Runtime plugins' HTTP and the plugin update stream. Bundled installations retain project policy; other plugins are
 * admitted by this project's Runtime and its actual lifecycle grants. A plugin not enabled here is refused with the same
 * code the action layer uses; anything else under `/api/plugins/` falls through to the next entry.
 */
export const runtimePluginsRoute: WebRoute<ProjectRuntimeContext> = { id: "runtime-plugins", handle: async ({ request, response, url, options, composition, serverOptions, pluginPorts }) => {
  const runtimeUpdatesRoute = url.pathname === "/api/plugins/runtime/updates" || isPluginEventManagementPath(url.pathname);
  const runtimePluginRoute = runtimeUpdatesRoute ? null : /^\/api\/plugins\/([^/]+)\//u.exec(url.pathname);
  if (runtimePluginRoute && !PLUGIN_ID.test(runtimePluginRoute[1]!)) return false;
  const runtimeEntry = runtimePluginRoute
    ? builtinPluginByManifestId(runtimePluginRoute[1]!) : undefined;
  if (!runtimeUpdatesRoute && !(runtimePluginRoute && (!runtimeEntry || runtimeEntry.manifest.kind === "app" || runtimeEntry.manifest.routes?.length))) return false;
  // The same list the action layer reads (PG-013): a personal plugin the project hides is as unreachable here as one it never enabled,
  // a personal Home plugin outside the build included (by its plugin id, from the Host's own Home registration, #679).
  const home = serverOptions.homeDirectory, reach = runtimePluginRoute ? reachEntry(home, runtimePluginRoute[1]!) : undefined;
  const reachable = !runtimeUpdatesRoute && reach && options.project
    ? await composition.withCatalog({ homeDirectory: home }, catalog => projectReachablePlugins(catalog, options.project!.project_id, homePluginsOutsideBuild(home))) : null;
  const enabled = runtimeUpdatesRoute
    ? Boolean(options.project)
    : reach ? pluginReachable(reach, reachable) : Boolean(options.project);
  if (!enabled) { const refusal = actionErrorResponse(new ActionError("actions.plugin_disabled", "此项目未启用该插件")); sendJson(response, refusal.status, refusal.body); return true; }
  return handleProjectPluginHttp(request, response, url, pluginPorts);
} };

/** Small reads the shell and the desktop app poll: health, which runtimes exist, the terminal client, the board cursor. */
export const projectProbeRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "health", handle: ({ request, response, url, options }) => {
    if (request.method !== "GET" || url.pathname !== "/health") return false;
    sendJson(response, 200, { status: "ok", process_id: process.pid, service_process_id: serviceProcessId(), project_id: options.projectId, desktop_tui: true });
    return true;
  } },
  { id: "runtime-availability", handle: ({ request, response, url, composition }) => {
    if (request.method !== "GET" || url.pathname !== "/api/runtime-availability") return false;
    sendJson(response, 200, composition.desktopRuntimeAvailability());
    return true;
  } },
  { id: "pty-client", handle: ({ request, response, url, composition }) => {
    if (request.method !== "GET" || url.pathname !== "/desktop/pty-client.js") return false;
    composition.servePtyClient(request, response);
    return true;
  } },
  { id: "board-cursor", handle: ({ request, response, url, store, options }) => {
    if (request.method !== "GET" || url.pathname !== "/api/board/cursor") return false;
    sendJson(response, 200, { observed_event_cursor: store.eventCursor(options.projectId) });
    return true;
  } },
];

/**
 * The Host's review queue, including a confirm for the round that holds the computer while another project is open.
 * Deciding sits under /api/, so the local control guard already required same-origin, the token and a one-time key.
 */
export const agentReviewsRoute: WebRoute<ProjectRuntimeContext> = { id: "agent-reviews", handle: async ({ request, response, url, localHost, hostReference, options, agentHost, agentReady, serverOptions }) => {
  if (url.pathname !== "/api/agent/reviews" && !url.pathname.startsWith("/api/agent/reviews/")) return false;
  await agentReady();
  const projectId = options.projectId;
  return handleAgentReviewHttp(request, response, url, {
    host: localHost,
    projectId,
    agentHost,
    actorId: LOCAL_PERSON_ACTOR_ID,
    assertAccountCurrent: serverOptions.assertAccountCurrent,
    computerHolder: () => computerHolderFor(localHost)?.() ?? null,
    // An uncertain plugin operation is checked by the kind's own reconcile action, as the person, and only the asking installation's
    // (batch 109-2): the platform reads no plugin's place itself. Its answer is evidence to look at, never proof of who changed it.
    observe: async review => {
      const operation = pluginOperationOf(review);
      if (review.project_id !== projectId || !operation?.reconcile_action) throw new Error(uiText.text("workbench.agent-review.reconcile-unavailable"));
      const actions = bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS);
      const view = await actions.discoverOne(operation.reconcile_action);
      if (!view || view.provider.plugin_install_id !== review.reference.owner.install_id) throw new Error(uiText.text("workbench.agent-review.reconcile-unavailable"));
      const input: PluginReviewReconcileInput = { review_id: review.review_id, operation_id: operation.operation_id, workspace_id: operation.workspace_id };
      const answer = await actions.invoke(view, input) as PluginReviewReconcileAnswer;
      if (typeof answer?.revision !== "string" || !answer.revision || typeof answer.matches_before !== "boolean" || typeof answer.matches_after !== "boolean") {
        throw new Error(uiText.text("workbench.agent-review.recovery-unreadable"));
      }
      return { revision: answer.revision, observed_at: new Date().toISOString(), matches_before: answer.matches_before, matches_after: answer.matches_after };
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
    handleComposerSourcesHttp(request, response, url, (signal) => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS, { signal }),
      runningPluginTextIn({ store, localHost, projectId: hostReference.project_id })) },
  // Project knowledge's management page and side panel tab (specs/project-knowledge §8), as the person.
  { id: "knowledge", handle: ({ request, response, url, localHost, hostReference }) =>
    handleKnowledgeHttp(request, response, url, { localHost, projectRef: hostReference }) },
  // The side panel's reader of the project's folders: open, read on, fix a snapshot or a quote (Files retirement), as the person.
  { id: "materials", handle: ({ request, response, url, localHost, hostReference }) =>
    handleMaterialsHttp(request, response, url, { localHost, projectRef: hostReference }) },
  // A project's plugins: what is installed with what it asked for, installing a signed package, taking an agreement back (ac-trust T7), as the person.
  { id: "plugin-trust", handle: ({ request, response, url, localHost, hostReference }) =>
    handleSkillSettingsHttp(request, response, url, localHost, hostReference).then(handled => handled || handlePluginTrustHttp(request, response, url, { localHost, projectRef: hostReference })) },
  // The 「能力包」 page (specs/capability-pack §4.7, §4.9): the kit, its exports and prompt edits brought back, as the person in this project.
  { id: "kit", handle: ({ request, response, url, localHost, hostReference }) => handleKitSettingsHttp(request, response, url, localHost, hostReference) },
  // The project's guidance in its settings (specs/plugin-equal-standing/contract-design.md §9), as the person.
  { id: "project-guidance", handle: ({ request, response, url, localHost, hostReference }) => handleProjectGuidanceHttp(request, response, url, localHost, hostReference) },
  // The task panel (specs/work-line §6): the project's background tasks and the commands their rows offer, as the person.
  { id: "mainline-event-surfaces", handle: ({ request, response, url, localHost, hostReference }) => handleMainlineEventSurfacesHttp(request, response, url, localHost, hostReference) },
  { id: "mainline", handle: ({ request, response, url, localHost, hostReference }) => handleMainlineHttp(request, response, url, localHost, hostReference) },
  { id: "home-pages", handle: ({ request, response, url, localHost, hostReference, serverOptions }) =>
    handleHomePagesHttp(request, response, url, localHost, hostReference, serverOptions.homeDirectory) },
  // The requirement column (specs/proactive-assistant §7.3.1): what was asked of a piece of work, how each item was checked, and the person's accept or return.
  { id: "acceptance", handle: ({ request, response, url, localHost, hostReference }) => handleAcceptanceHttp(request, response, url, localHost, hostReference) },
  // Object work terminals (batch 44 item 4, PEQ-17): platform-managed terminals for any plugin declaring `work_terminals`.
  { id: "work-terminals", handle: ({ request, response, url, localHost, hostReference }) => handleWorkTerminalHttp(request, response, url, localHost, hostReference) },
  // The shell's UI stages in this project, through the same door as the Home's (observation-collection §4).
  { id: "observation-ui", handle: ({ request, response, url, localHost, hostReference }) => handleObservationShellHttp(request, response, url, localHost, hostReference) },
  { id: "observation-api", handle: ({ request, response, url, localHost, hostReference }) => handleObservationHttp(request, response, url, localHost, hostReference) },
  { id: "placement", handle: ({ request, response, url, localHost, hostReference }) =>
    handlePlacementHttp(request, response, url, () => bindLocalWebActions(localHost, hostReference, LOCAL_OWNER_PERMISSIONS)) },
  // What the person has in hand, ranked from the same directory under their own authority (specs/archive/contextual-interaction).
  { id: "contextual", handle: async context => context.url.pathname.startsWith("/api/contextual/")
    && await handleContextualHttp(context.request, context.response, context.url, contextualPorts(context)) },
  { id: "functions", handle: async ({ request, response, url, serverOptions, localHost, hostReference }) => Boolean(serverOptions.homeDirectory)
    && await handleFunctionsHttp(request, response, url, serverOptions.homeDirectory!, {
      actions: bindLocalWebActions(localHost, hostReference, [...HOME_ACTION_PERMISSIONS, "functions:manage"]),
    }) },
];

/** This project's memories (and the person's own), the Assistant scoped to this project, and what needs the person's attention. */
export const projectAssistantRoutes: readonly WebRoute<ProjectRuntimeContext>[] = [
  { id: "blueprints", handle: ({ request, response, url, hostReference, localHost, controlToken, composition, serverOptions }) =>
    handleBlueprintHttp(request, response, url, localHost, controlToken, composition, hostReference, serverOptions.assertAccountCurrent) },
  { id: "memory", handle: async context => {
    const { request, response, url, serverOptions, localHost, hostReference } = context, assistant = projectAssistant(context);
    return Boolean(serverOptions.homeDirectory) && url.pathname.startsWith("/api/memory/") && await handleMemoryHttp(request, response, url,
      { localHost, projectRef: hostReference, ...(assistant ? { assistantBinding: id => assistantServiceFor(assistant).service.memorySessionBinding(id) } : {}) });
  } },
  { id: "assistant", handle: async context => {
    const assistant = projectAssistant(context);
    return Boolean(assistant) && context.url.pathname.startsWith("/api/assistant/") && await handleAssistantHttp(context.request, context.response, context.url, assistant!, context.serverOptions.assertAccountCurrent);
  } },
  // The Assistant's own look at the project's automation (specs/automation-recommender §7): its card goes in this project's work for it.
  { id: "automation-offer", handle: async context => {
    const assistant = projectAssistant(context);
    if (!assistant || context.url.pathname !== "/api/automation/recommendations/offer") return false;
    const ports = assistant;
    return await handleAutomationRecommendationsHttp(context, {
      place: (input, assertBeforeStart) => assistantServiceFor(ports).service.offers.placeForPerson(input, { project_ref: context.hostReference, assertBeforeStart }),
      notify: (work, count, dedupe) => { assistantServiceFor(ports).store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "result", work_id: work.work_id, work_title: work.title,
        text: assistantWords("workbench.assistant-notice.automation-found", { count }) }, dedupe); },
    });
  } },
  { id: "attention", handle: async context => {
    const assistant = projectAssistant(context);
    const { request, response, url, store, options, pluginPorts, localHost, hostReference } = context;
    const home = url.searchParams.get("view") === "home" && !pluginPageRequest(request);
    return Boolean(assistant) && await handleAttentionHttp(request, response, url, {
      notices: surface => assistantNotices(assistant!, surface),
      ...(home ? { backgroundTasks: () => hostBackgroundTasks(localHost) }
        : { boardCursor: () => store.eventCursor(options.projectId), mainline: mainlineAttention(request, localHost, hostReference, true) }),
      changes: listener => onAttentionChange(options.projectId, listener),
      ...(options.project ? { pluginEventsPending: () => pluginEventsPending(pluginPorts) } : {}) });
  } },
];

const projectAssistant = ({ serverOptions, composition, localHost, agentHost, agentReady, hostReference, options }: ProjectRuntimeContext) => serverOptions.homeDirectory
  ? assistantPortsFor(serverOptions.homeDirectory, composition, localHost, agentHost, agentReady, { reference: hostReference, title: options.project?.display_name }) : null;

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
  sendJson(response, 404, { error: uiText.text("workbench.project-platform-routes.page-api-not-found") });
  return true;
} };

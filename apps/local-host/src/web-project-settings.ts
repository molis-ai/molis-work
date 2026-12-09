import { pendingTeamCopyProjects } from "./team-copy-stage.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { projectCatalogErrors, projectPluginActions, type SetProjectPluginInput, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { type MolisWorkProjectCatalog, type MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import { sendLocalWebJson as sendJson, readLocalWebBody as readBody } from "./web-http.js";
import { settingsProject, installationDiagnostics } from "./web-project-presentation.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProjectDeletionHttp, removeDemoThroughService, sendDeletionFailure } from "./web-project-deletion.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import { hostLog } from "./host-log.js";
import { projectPluginMembershipForPage } from "./web-owner-unavailable.js";
import type { WebServerOptions } from "./web-types.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { hostErrors } from "./host-errors.js";
import { localizeActionErrorResponse, localizeWebErrorMessage, readErrorWord } from "./ui-error-words.js";

/** The project settings page each path opens; `/settings` alone opens 常规. */
export const PROJECT_SETTINGS_SECTIONS = new Map(PLATFORM_PROJECT_SETTINGS_REGISTRY.map(({ id }) => [`/settings/${id}` as string, id] as const)).set("/settings", "general");

export type LocalWebCatalogRunner = <T>(options: MolisWorkProjectCatalogOptions, operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>) => Promise<T>;
export type SetProjectPluginFromWeb = (projectId: string, input: SetProjectPluginInput, signal: AbortSignal, sessionCurrent: () => void) => Promise<VersionedProjectPluginMembership>;

// The wire shape of a membership change is the action's own input schema, so the transport keeps no second field list: it adds only
// the value the URL carries (POST enables, DELETE removes) and refuses anything the action would refuse.
const acceptsSetProjectPlugin = compileActionSchema(projectPluginActions.set.action.input_schema);
const isSetProjectPluginInput = (value: unknown): value is SetProjectPluginInput => acceptsSetProjectPlugin(value);

async function renameProjectFromHttp(request: IncomingMessage, response: ServerResponse, projectId: string, homeDirectory: string | undefined, withCatalog: LocalWebCatalogRunner): Promise<void> {
  const body = await readBody(request);
  const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
  if (!displayName) {
    sendJson(response, 400, { error: uiText.text("workbench.project-settings.project-name-cannot-be-empty") });
    return;
  }
  try {
    if (typeof body.expected_display_name !== "string") throw projectCatalogErrors.project_name_conflict(readErrorWord("common.error.project-rename-stale"));
    const expectedName = body.expected_display_name;
    await withCatalog({ homeDirectory }, async catalog => {
      const id = decodeURIComponent(projectId);
      const project = await catalog.commit(() => catalog.renameProject(id, displayName, LOCAL_PERSON_ACTOR_ID, expectedName,
        { principal: {kind: "human", entry: "workbench"}, project_id: id }));
      sendJson(response, 200, { project: settingsProject(project) });
    });
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    sendJson(response, failure.status, failure.body);
  }
}

export function createLocalProjectSettingsHttp(withMolisWorkProjectCatalog: LocalWebCatalogRunner, diagnostics?: WebServerOptions["installationDiagnostics"]) {
  const handleProjectDeletion = createProjectDeletionHttp(withMolisWorkProjectCatalog);
  /** Every partition, the personal space first: what a settings or 能力 page resolves a `?project=` it was given against. */
  async function settingsProjects(homeDirectory: string | undefined): Promise<WebSettingsProject[]> {
    return withMolisWorkProjectCatalog({ homeDirectory }, (catalog) => {
      const pending=pendingTeamCopyProjects(catalog.homeDirectory);
      return catalog.listPartitions().map(row=>({...settingsProject(row),...(pending.has(row.project_id)?{copy_pending:true}:{})}));
    });
  }
  /** The person's projects, the list settings shows: the personal space cannot be renamed or deleted and is not among them. */
  async function personProjects(homeDirectory: string | undefined): Promise<WebSettingsProject[]> {
    return withMolisWorkProjectCatalog({ homeDirectory }, (catalog) => {
      const pending=pendingTeamCopyProjects(catalog.homeDirectory);
      return catalog.listProjects().map(row=>({...settingsProject(row),...(pending.has(row.project_id)?{copy_pending:true}:{})}));
    });
  }

  /** `demoSamples` puts the demo's samples in Home plugins back through their own actions once the demo is made or rebuilt. */
  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, projectCount: number, deletionPorts: ProjectDeletionPorts,
    setProjectPlugin: SetProjectPluginFromWeb, demoSamples?: () => Promise<void>): Promise<boolean> {
    if (await handlePluginSettings(withMolisWorkProjectCatalog, request, response, url, homeDirectory, setProjectPlugin)) return true;
    if (request.method === "GET" && url.pathname === "/api/settings/projects") {
      sendJson(response, 200, { projects: await personProjects(homeDirectory) });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/settings/projects") {
      const body = await readBody(request);
      const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
      if (!displayName) {
        sendJson(response, 400, { error: uiText.text("workbench.project-settings.enter-project-name") });
        return true;
      }
      try {
        await withMolisWorkProjectCatalog({ homeDirectory }, async (catalog) => {
          const project = await catalog.createProject({ display_name: displayName, actor_id: LOCAL_PERSON_ACTOR_ID }, undefined,
            { principal: {kind: "human", entry: "workbench"}, project_id: null });
          await catalog.chooseOutput({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
            project.project_id, catalog.defaultOutputDirectoryId(project.project_id));
          sendJson(response, 201, {
            project: settingsProject(project),
            project_path: `/projects/${encodeURIComponent(project.project_id)}/`,
          });
        });
      } catch (error) {
        sendJson(response, 400, { error: localizeWebErrorMessage(error, "common.error.invalid") });
      }
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/settings/demo") {
      const body = await readBody(request);
      const action = body.action === "create" || body.action === "reset" || body.action === "remove"
        ? body.action
        : null;
      if (!action || body.user_confirmed !== true) {
        sendJson(response, 400, { error: uiText.text("workbench.project-settings.confirm-that-want-create-rebuild-delete-demo-data") });
        return true;
      }
      if (action === "remove") {
        try {
          const removed = await removeDemoThroughService(withMolisWorkProjectCatalog, homeDirectory, deletionPorts);
          if (removed) sendJson(response, 200, { ...removed, message: uiText.text("workbench.project-settings.regenerable-demo-deleted-user-projects-were-not-changed") });
          else sendJson(response, 404, { error: uiText.text("workbench.project-settings.demo-project-no-longer-exists") });
        } catch (error) {
          sendDeletionFailure(response, error);
        }
        return true;
      }
      try {
        const result = await withMolisWorkProjectCatalog({ homeDirectory }, catalog => action === "create"
          ? catalog.ensureDemoProject({ actor_id: LOCAL_PERSON_ACTOR_ID, user_confirmed: true })
          : catalog.resetDemoProject({ actor_id: LOCAL_PERSON_ACTOR_ID, user_confirmed: true }));
        let warning: string | undefined;
        try { await demoSamples?.(); }
        catch (error) {
          hostLog.warn("projects", "demo_sample_failed", error, { action, project_id: result.project.project_id });
          warning = uiText.text("workbench.project-settings.shelf-sample-could-not-be-restored-check-shelf");
        }
        sendJson(response, 200, {
          ...result, project: settingsProject(result.project), ...(warning ? { warning } : {}),
          message: action === "reset" ? uiText.text("workbench.project-settings.demo-project-rebuilt-user-projects-were-not-changed")
            : result.status === "existing" ? uiText.text("workbench.project-settings.demo-project-already-exists") : uiText.text("workbench.project-settings.demo-project-created"),
        });
      } catch (error) {
        sendJson(response, 400, { error: localizeWebErrorMessage(error, "common.error.invalid") });
      }
      return true;
    }
    if (await handleProjectDeletion(request, response, url, homeDirectory, deletionPorts)) return true;
    const projectRenameMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/rename$/);
    if (request.method === "POST" && projectRenameMatch) {
      await renameProjectFromHttp(request, response, projectRenameMatch[1], homeDirectory, withMolisWorkProjectCatalog);
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/settings/diagnostics") {
      sendJson(response, 200, diagnostics?.(projectCount)??installationDiagnostics(homeDirectory, projectCount));
      return true;
    }
    return false;
  }
  return { handle, settingsProjects };
}

async function handlePluginSettings(withMolisWorkProjectCatalog: LocalWebCatalogRunner, request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, setProjectPlugin: SetProjectPluginFromWeb): Promise<boolean> {
  if (request.method === "GET" && url.pathname === "/api/settings/project-plugins") {
    const projects = await withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.listPartitions().map(project => ({
      project_id: project.project_id, display_name: project.display_name,
      ...projectPluginMembershipForPage(catalog, project.project_id),
    })));
    const unavailable = projects.find(project => "unavailable" in project)?.unavailable;
    const failure = unavailable ? actionErrorResponse(new ActionError("actions.execution_failed", unavailable, { kind: "unavailable" })) : null;
    sendJson(response, failure?.status ?? 200, { projects, ...failure?.body });
    return true;
  }
  const pluginMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/plugins$/);
  if (!pluginMatch || (request.method !== "POST" && request.method !== "DELETE")) return false;
  const sessionCurrent = captureWebSessionAuthority();
  const abort = new AbortController();
  const disconnected = () => { if (!response.writableFinished) abort.abort(new ActionError("actions.cancelled", uiText.text("workbench.project-settings.connection-disconnected"))); };
  response.once("close", disconnected);
  try {
    if (response.destroyed) disconnected();
    sessionCurrent();
    abort.signal.throwIfAborted();
    const body = await readBody(request);
    // The transport owns `enabled` (POST enables, DELETE removes): a client value is not an input, and the old envelope refused
    // every field but `plugin_id`/`expected_revision`. The action schema alone would accept `enabled`, so refuse it here.
    if (body !== null && typeof body === "object" && Object.hasOwn(body, "enabled")) throw new ActionError("actions.input_invalid", uiText.text("workbench.project-settings.invalid-plugin-membership"));
    const candidate = { ...body, ...(typeof body?.plugin_id === "string" ? { plugin_id: body.plugin_id.trim() } : {}), enabled: request.method === "POST" };
    if (!isSetProjectPluginInput(candidate)) throw new ActionError("actions.input_invalid", uiText.text("workbench.project-settings.invalid-plugin-membership"));
    let projectId: string;
    try { projectId = decodeURIComponent(pluginMatch[1]); }
    catch { throw hostErrors.request_path_invalid(uiText.text("workbench.project-settings.invalid-project-address")); }
    const membership = await setProjectPlugin(projectId, candidate, abort.signal, sessionCurrent);
    sendJson(response, 200, { project_id: projectId, ...membership });
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    sendJson(response, failure.status, failure.body);
  } finally { response.off("close", disconnected); }
  return true;
}

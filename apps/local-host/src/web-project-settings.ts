import type { IncomingMessage, ServerResponse } from "node:http";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { projectPluginActions, type SetProjectPluginInput, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { type MolisWorkProjectCatalog, type MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import { webEffectControl } from "./authorization-settings-control.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { decodeLocalWebPathPart, sendLocalWebJson as sendJson, readLocalWebBody as readBody, respondLocalWebRefusal, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { settingsProject, projectNavigation, installationDiagnostics } from "./web-project-presentation.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProjectDeletionHttp } from "./web-project-deletion.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import { projectPluginMembershipForPage } from "./web-owner-unavailable.js";
import { readCatalogAccess, type CatalogAccess } from "./team-catalog-access.js";
import type { WebServerOptions } from "./web-types.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { hostErrors } from "./host-errors.js";
import { defaultNavigationPinSeed, isValidNavigationPinId, readNavigationPins, writeNavigationPins } from "./navigation-pins-store.js";
import { effectivePageDirectory } from "./plugin-directory.js";
import { pluginChanged } from "./effective-plugin-manifests.js";

/** The project settings page each path opens; `/settings` alone opens 常规. */
export const PROJECT_SETTINGS_SECTIONS = new Map(PLATFORM_PROJECT_SETTINGS_REGISTRY.map(({ id }) => [`/settings/${id}` as string, id] as const)).set("/settings", "general");

export type LocalWebCatalogRunner = <T>(options: MolisWorkProjectCatalogOptions, operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>) => Promise<T>;
export type SetProjectPluginFromWeb = (projectId: string, input: SetProjectPluginInput, signal: AbortSignal, sessionCurrent: () => void) => Promise<VersionedProjectPluginMembership>;

// The wire shape of a membership change is the action's own input schema, so the transport keeps no second field list: it adds only
// the value the URL carries (POST enables, DELETE removes) and refuses anything the action would refuse.
const acceptsSetProjectPlugin = compileActionSchema(projectPluginActions.set.action.input_schema);
const isSetProjectPluginInput = (value: unknown): value is SetProjectPluginInput => acceptsSetProjectPlugin(value);

function sendProjectSettingsFailure(response: ServerResponse, error: unknown) {
  respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status,
    body.code === "host.team_sync_read_only" ? { ...body, code: "TEAM_SYNC_READ_ONLY" } : body) }, error);
}

async function renameProjectFromHttp(
  request: IncomingMessage,
  response: ServerResponse,
  projectId: string,
  homeDirectory: string | undefined,
  withCatalog: LocalWebCatalogRunner,
  assertAccountCurrent?: () => void,
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
): Promise<void> {
  const control = webEffectControl(request, response, host, assertAccountCurrent);
  try {
    control.assertCurrent();
    const id = decodeLocalWebPathPart(projectId);
    const body = await readBody(request);
    control.assertCurrent();
    const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
    if (!displayName) {
      sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Empty project name", { text_key: "workbench.project-settings.project-name-cannot-be-empty" }));
      return;
    }
    const expectedName = typeof body.expected_display_name === "string" ? body.expected_display_name : undefined;
    await withCatalog({ homeDirectory }, async catalog => {
      control.assertCurrent();
      let access: CatalogAccess;
      const project = await catalog.commit(() => {
        control.assertCurrent();
        access.requireWritable();
        return catalog.renameProject(id, displayName, LOCAL_PERSON_ACTOR_ID, expectedName,
          { principal: {kind: "human", entry: "workbench"}, project_id: id });
      }, async () => {
        control.assertCurrent();
        access = await readCatalogAccess(catalog.homeDirectory);
        access.requireWritable();
      });
      sendJson(response, 200, { project: settingsProject(project) });
    });
  } catch (error) {
    sendProjectSettingsFailure(response, error);
  } finally {
    control.dispose();
  }
}

export function createLocalProjectSettingsHttp(withMolisWorkProjectCatalog: LocalWebCatalogRunner, diagnostics?: WebServerOptions["installationDiagnostics"]) {
  const handleProjectDeletion = createProjectDeletionHttp(withMolisWorkProjectCatalog);
  /** Every partition, the personal space first: what a settings or 能力 page resolves a `?project=` it was given against. */
  async function settingsProjects(homeDirectory: string | undefined): Promise<WebSettingsProject[]> {
    return withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.listPartitions().map(settingsProject));
  }
  /** The person's projects, the list settings shows: the personal space cannot be renamed or deleted and is not among them. */
  async function personProjects(homeDirectory: string | undefined): Promise<WebSettingsProject[]> {
    return withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.listProjects().map(settingsProject));
  }

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, projectCount: number, deletionPorts: ProjectDeletionPorts,
    setProjectPlugin: SetProjectPluginFromWeb, assertAccountCurrent?: () => void, host?: Pick<MolisWorkLocalHost, "lifecycle">): Promise<boolean> {
    if (await handlePluginSettings(withMolisWorkProjectCatalog, request, response, url, homeDirectory, setProjectPlugin)) return true;
    if (url.pathname === "/api/settings/navigation-pins") {
      if (request.method === "GET") {
        try {
          assertAccountCurrent?.();
          const pinned = readNavigationPins(homeDirectory, () => defaultNavigationPinSeed(effectivePageDirectory(undefined, homeDirectory)));
          sendJson(response, 200, { pinned });
        } catch (error) {
          if (response.destroyed) return true;
          sendLocalWebRefusal(response, error);
        }
        return true;
      }
      if (request.method === "PUT") {
        const control = webEffectControl(request, response, host, assertAccountCurrent);
        try {
          control.assertCurrent();
          const body = await readBody(request);
          control.assertCurrent();
          const rawPinned: unknown = body && typeof body === "object" ? (body as { pinned?: unknown }).pinned : undefined;
          if (!homeDirectory || !Array.isArray(rawPinned) || !rawPinned.every(isValidNavigationPinId)) {
            sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid project settings request", { text_key: "common.error.invalid" }));
            return true;
          }
          control.assertCurrent();
          const pinned = writeNavigationPins(homeDirectory, rawPinned);
          pluginChanged(homeDirectory);
          sendJson(response, 200, { pinned });
        } catch (error) {
          if (response.destroyed) return true;
          sendLocalWebRefusal(response, error);
        } finally {
          control.dispose();
        }
        return true;
      }
    }
    if (request.method === "GET" && url.pathname === "/api/settings/projects") {
      sendJson(response, 200, { projects: await personProjects(homeDirectory) });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/settings/projects") {
      const control = webEffectControl(request, response, host, assertAccountCurrent);
      try {
        control.assertCurrent();
        const body = await readBody(request);
        control.assertCurrent();
        const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
        if (!displayName) {
          sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Missing project name", { text_key: "workbench.project-settings.enter-project-name" }));
          return true;
        }
        await withMolisWorkProjectCatalog({ homeDirectory }, async (catalog) => {
          control.assertCurrent();
          const project = await catalog.createProject({ display_name: displayName, actor_id: LOCAL_PERSON_ACTOR_ID }, control.assertCurrent,
            { principal: {kind: "human", entry: "workbench"}, project_id: null });
          sendJson(response, 201, {
            project: settingsProject(project),
            project_path: `/projects/${encodeURIComponent(project.project_id)}/`,
          });
        });
      } catch (error) {
        sendProjectSettingsFailure(response, error);
      } finally {
        control.dispose();
      }
      return true;
    }
    if (await handleProjectDeletion(request, response, url, homeDirectory, deletionPorts, assertAccountCurrent, host)) return true;
    const projectRenameMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/rename$/);
    if (request.method === "POST" && projectRenameMatch) {
      await renameProjectFromHttp(request, response, projectRenameMatch[1], homeDirectory, withMolisWorkProjectCatalog, assertAccountCurrent, host);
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
    const projects = await withMolisWorkProjectCatalog({ homeDirectory }, async catalog => {
      const access = await readCatalogAccess(catalog.homeDirectory);
      return catalog.listPartitions().map(project => ({
        project_id: project.project_id, display_name: projectNavigation(project).display_name,
        ...projectPluginMembershipForPage(catalog, project.project_id),
        canManagePlugins: access.allows("manageProjectPlugins"),
      }));
    });
    const unavailable = projects.find(project => "unavailable" in project)?.unavailable;
    if (unavailable) {
      respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status, { projects, ...body }) },
        new ActionError("actions.execution_failed", "Plugin membership store unavailable", { kind: "unavailable", text_key: "workbench.home-plugin-recovery.home-plugin-store-unavailable" }));
    } else sendJson(response, 200, { projects });
    return true;
  }
  const pluginMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/plugins$/);
  if (!pluginMatch || (request.method !== "POST" && request.method !== "DELETE")) return false;
  const sessionCurrent = captureWebSessionAuthority();
  const abort = new AbortController();
  const disconnected = () => { if (!response.writableFinished) abort.abort(new ActionError("actions.cancelled", "Project settings request disconnected", { text_key: "workbench.project-settings.connection-disconnected" })); };
  response.once("close", disconnected);
  try {
    if (response.destroyed) disconnected();
    sessionCurrent();
    abort.signal.throwIfAborted();
    const body = await readBody(request);
    // The transport owns `enabled` (POST enables, DELETE removes): a client value is not an input, and the old envelope refused
    // every field but `plugin_id`/`expected_revision`. The action schema alone would accept `enabled`, so refuse it here.
    if (body !== null && typeof body === "object" && Object.hasOwn(body, "enabled")) throw new ActionError("actions.input_invalid", "Membership body cannot override the HTTP method", { text_key: "workbench.project-settings.invalid-plugin-membership" });
    const candidate = { ...body, ...(typeof body?.plugin_id === "string" ? { plugin_id: body.plugin_id.trim() } : {}), enabled: request.method === "POST" };
    if (!isSetProjectPluginInput(candidate)) throw new ActionError("actions.input_invalid", "Invalid plugin membership request", { text_key: "workbench.project-settings.invalid-plugin-membership" });
    let projectId: string;
    try { projectId = decodeURIComponent(pluginMatch[1]); }
    catch { throw hostErrors.request_path_invalid("Invalid project address encoding", { key: "workbench.project-settings.invalid-project-address" }); }
    const membership = await setProjectPlugin(projectId, candidate, abort.signal, sessionCurrent);
    sendJson(response, 200, { project_id: projectId, ...membership });
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally { response.off("close", disconnected); }
  return true;
}

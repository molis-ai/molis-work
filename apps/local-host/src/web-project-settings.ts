import { visibleProjects } from "./team-project-scope.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { partitionPluginActions, type ProjectPluginMembership, type SetPartitionPluginsInput, type VersionedPartitionPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { captureWebSessionAuthority, hostErrors, readText } from "@molis-ai/molis-work-host-base";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { webEffectControl } from "./authorization-settings-control.js";
import { isHomePluginStoreRefusal } from "./home-plugin-store.js";
import { describeUnavailable, diagnosticId, storeRefusal, type UnavailableOwner } from "./home-stores.js";
import { defaultNavigationPinSeed, isValidNavigationPinId, readNavigationPins } from "./navigation-pins-store.js";
import { effectivePageDirectory, keptPluginDeclarations, pagePluginDirectory } from "./plugin-directory.js";
import { membershipTold } from "./plugin-install-records.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { ownerLabel } from "./project-deleted-hooks.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import { readCatalogAccess } from "./team-spaces.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { decodeLocalWebPathPart, readLocalWebBody as readBody, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { htmlLang } from "./web-locale.js";
import {
  checkProjectRecycleSpace, createProjectCore, deleteProjectCore, deleteScopeCore, hasActionClients,
  listRecycledProjectsCore, projectSettingsActions, projectSettingsDoor, renameProjectCore,
  setRecycledProjectCore, writeNavigationPinsCore, type LocalWebCatalogRunner, type ProjectSettingsHost,
} from "./web-project-settings-actions.js";
import { installationDiagnostics, projectNavigation, settingsProject, type WebRequestContext, type WebServerOptions } from "./web-routing.js";
import { hostRecoveryPages, type OwnerUnavailableCard } from "./workbench-renderer.js";

export { ownerLabel };
export {
  PROJECTS_PROVIDER_ID, projectDeletionLabels, projectSettingsActions, projectSettingsProvider,
  recordMcpProjectDeletionCall, type LocalWebCatalogRunner, type ProjectSettingsHost,
} from "./web-project-settings-actions.js";

/** The project settings page each path opens; `/settings` alone opens 常规. */
export const PROJECT_SETTINGS_SECTIONS = new Map(PLATFORM_PROJECT_SETTINGS_REGISTRY.map(({ id }) => [`/settings/${id}` as string, id] as const)).set("/settings", "general");

export type SetProjectPluginFromWeb = (projectId: string, input: SetPartitionPluginsInput, signal: AbortSignal, sessionCurrent: () => void) => Promise<VersionedPartitionPluginMembership>;

/** GET display projection only. Availability, commands and content routes must use the strict Catalog methods. */
export function projectPluginMembershipForPage(catalog: MolisWorkProjectCatalog, projectId: string) {
  try { return membershipTold(catalog.homeDirectory, projectId, catalog.projectPluginMembershipWithRevision(projectId)); }
  catch (error) {
    if (!isHomePluginStoreRefusal(error)) throw error;
    return { ...catalog.storedProjectPluginMembership(projectId), unavailable: uiText.text("workbench.home-plugin-recovery.home-plugin-store-unavailable") };
  }
}

/** The part's name for the card's title, in the person's words. */
function partTitle(owner: UnavailableOwner, project: { display_name: string } | null, home?: string): string {
  const { block } = owner;
  if (block.kind === "plugin") {
    try {
      const listed = pagePluginDirectory(home).find(entry => entry.plugin_id === block.plugin_id);
      if (listed?.name) return listed.name;
      // Not listed (uninstalled with its data kept, say): the name its installation's package still gives, as for every plugin.
      const kept = home ? keptPluginDeclarations(home)(block.plugin_id) : undefined;
      if (kept) return pluginNameWords(kept.manifest, directoryWordResolver(kept.text)).name;
    } catch { /* The Home plugin ledger may itself be unreadable: then no plugin's name can be read. */ }
    // Never its UUID: a plugin whose name cannot be read is called a plugin, whoever made it (129-6 ③, within the recorded design
    // 「对所有插件一样」).
    return uiText.text("workbench.owner-unavailable.block.plugin");
  }
  if (block.kind === "project") return project?.display_name ?? uiText.text("workbench.owner-unavailable.block.project");
  if (block.kind === "setting") return hostRecoveryPages.settingsSectionLabel(block.page) ?? block.page;
  if (block.kind === "projects") return uiText.text("workbench.owner-unavailable.block.projects");
  if (block.kind === "shelf") return uiText.text("workbench.owner-unavailable.block.shelf");
  return uiText.text("workbench.owner-unavailable.block.home");
}

/** The card for a store an open refused, when it is one of this Home's; otherwise nothing, and the caller lets the error go on as it is. */
export function ownerUnavailableCard(owner: UnavailableOwner, project: { display_name: string } | null, reloadHref: string, home?: string): OwnerUnavailableCard {
  return { title: partTitle(owner, project, home), reason: owner.reason, diagnostic_id: owner.diagnostic_id, reload_href: reloadHref };
}

/**
 * Every store of this Home that an open refused gets the same card in place of the page; the Home plugin ledger's page
 * also keeps the saved plugins it can still list. A read API answers a ledger refusal without substitute data; a write is never caught here.
 * An error from anything that is not one of this Home's stores is not swallowed, whatever its code (RAC-403).
 */
export async function withOwnerUnavailablePage(context: WebRequestContext, projectId: string | null, render: () => Promise<unknown>) {
  try { await render(); }
  catch (error) {
    const { request, response, url, serverOptions, composition } = context, home = serverOptions.homeDirectory;
    if (!(error instanceof ActionError) || request.method !== "GET" || !home || response.headersSent) throw error;
    const refused: ActionError = error, ledger: boolean = isHomePluginStoreRefusal(refused), owner = refusedOwner(home, refused);
    if (!ledger && !owner) throw error;
    if (url.pathname.startsWith("/api/")) {
      // A read answers "unavailable" with the part and the number to quote, never substitute data; keep the store’s own words when it names them.
      sendLocalWebRefusal(response, ledger
        ? new ActionError(error.code, "Plugin store unavailable", { kind: "unavailable", cause: error, text_key: "workbench.home-plugin-recovery.home-plugin-store-unavailable" })
        : new ActionError(refused.code, "Owner store unavailable", { kind: "unavailable", cause: refused,
          text_key: refused.text_key ?? "common.error.unavailable", text_args: refused.text_args, recovery: refused.recovery,
          details: { ...(refused.details ?? {}), block: owner?.block.kind, diagnostic_id: owner?.diagnostic_id, reason: owner?.reason } }));
      return;
    }
    // The unavailable ledger may be the only record of which plugin serves this project URL.
    if (!projectId && url.pathname !== "/" && !/^\/(?:settings|capabilities|planning|assistant|side)(?:\/|$)/u.test(url.pathname)) throw error;
    const selectedId = projectId ?? url.searchParams.get("project");
    const prefix = projectId ? `/projects/${encodeURIComponent(projectId)}` : "", reloadHref = prefix + url.pathname + url.search;
    // The project's name and saved plugins come from the catalog; when the catalog is the store refused, there is nothing to read them from.
    const projection = selectedId && owner?.block.kind !== "projects" ? await composition.withCatalog({ homeDirectory: home }, catalog => ({
      project: catalog.getProject(selectedId), membership: ledger ? catalog.storedProjectPluginMembership(selectedId) : undefined,
    })) : { project: null, membership: ledger ? { plugins: [] } : undefined };
    const card: OwnerUnavailableCard = owner && !ledger ? ownerUnavailableCard(owner, projection.project, reloadHref, home)
      : { title: uiText.text("workbench.owner-unavailable.block.home-plugin-ledger"), reason: owner?.reason ?? "unreadable",
        diagnostic_id: owner?.diagnostic_id ?? diagnosticId("home-plugin-runtime"), reload_href: reloadHref };
    sendOwnerUnavailablePage(context, card, projection.project, projection.membership);
  }
}

/** The owner of a store of this Home that an open refused for its version or structure; nothing for any other error (RAC-403). */
export function refusedOwner(home: string | undefined, error: unknown): UnavailableOwner | undefined {
  const refusal = home ? storeRefusal(error) : undefined;
  return refusal ? describeUnavailable(refusal) : undefined;
}

/** The card page, in place of whatever the request would have drawn: 200, because the page itself is what the person asked for. */
export function sendOwnerUnavailablePage(
  { response, composition }: WebRequestContext,
  card: OwnerUnavailableCard,
  project: { project_id: string; display_name: string } | null,
  membership?: ProjectPluginMembership,
) {
  const html = hostRecoveryPages.ownerUnavailablePage({ project, card, ...(membership ? { membership } : {}) }, { readText, htmlLang, desktop: composition.desktopRenderer });
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": composition.PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(html);
}

/** Mounted behind the existing settings Origin/control/mutation gate. Actor and Home come from that boundary. */
export async function handleProjectRecycleHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  home: string,
  withCatalog: LocalWebCatalogRunner,
  ports: ProjectDeletionPorts,
  assertAccountCurrent?: () => void,
  host?: ProjectSettingsHost,
): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/settings\/projects(?:\/([^/]+))?\/recycle$/);
  if (!match) return false;
  const control = webEffectControl(request, response, host, assertAccountCurrent);
  const check = () => {
    if (control.signal.aborted || request.aborted || response.destroyed) {
      throw new ActionError("actions.forbidden", "Project recycle request disconnected", { text_key: "workbench.web.error.recycle-expired" });
    }
    control.assertCurrent();
  };
  const syncSpaceHeader = typeof request.headers["x-molis-sync-space"] === "string" ? request.headers["x-molis-sync-space"] : undefined;
  try {
    check();
    if (request.method === "GET") {
      const targetId = match[1] ? decodeLocalWebPathPart(match[1]) : undefined;
      const result = await listRecycledProjectsCore(home, withCatalog, targetId, syncSpaceHeader, check);
      sendJson(response, 200, result);
      return true;
    }
    if (request.method !== "POST" || !match[1]) throw new ActionError("actions.input_invalid", "Invalid recycle operation", { text_key: "common.error.invalid" });
    const targetId = decodeLocalWebPathPart(match[1]);
    const { unpublished } = checkProjectRecycleSpace(home, syncSpaceHeader, check);
    if (unpublished.has(targetId)) throw new ActionError("actions.conflict", "Cannot recycle or restore a staged copy", { text_key: "workbench.web.error.copy-pending" });
    const body = await readBody(request);
    check();
    if (Object.keys(body).some(key => !["recycled", "operation_id"].includes(key))) throw new ActionError("actions.input_invalid", "Invalid recycle arguments", { text_key: "common.error.invalid" });
    const item = hasActionClients(host)
      ? await projectSettingsDoor.invoke({
        host,
        request,
        entry: { homeDirectory: home, withCatalog, deletionPorts: ports, assertCurrent: check, syncSpaceHeader },
        signal: control.signal,
        assertCurrent: check,
      }, projectSettingsActions.recycleSet.definition, { project_id: targetId, recycled: body.recycled as boolean, operation_id: body.operation_id as string })
      : await setRecycledProjectCore(home, withCatalog, ports, targetId, body.recycled as boolean, body.operation_id as string, syncSpaceHeader, check);
    sendJson(response, 200, item);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}

/**
 * The project deletion routes: what the confirmation dialog lists, and the deletion itself with the receipt it returns
 * (the owners of project data clear their part after the catalog commits, and a receipt that is not complete is retried
 * by sending the same deletion again).
 */
export function createProjectDeletionHttp(withMolisWorkProjectCatalog: LocalWebCatalogRunner) {
  return async function handle(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    homeDirectory: string | undefined,
    deletionPorts: ProjectDeletionPorts,
    assertAccountCurrent?: () => void,
    host?: ProjectSettingsHost,
  ): Promise<boolean> {
    if (await handleProjectRecycleHttp(request, response, url, homeDirectory ?? resolveConfiguredHome(), withMolisWorkProjectCatalog, deletionPorts, assertAccountCurrent, host)) return true;
    const scopeMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/delete-scope$/);
    if (request.method === "GET" && scopeMatch) {
      // Every owner of project data in this Home that names itself, in the person's language.
      const projectId = decodeLocalWebPathPart(scopeMatch[1]);
      try {
        const result = hasActionClients(host)
          ? await projectSettingsDoor.invoke({
            host,
            request,
            entry: { homeDirectory, withCatalog: withMolisWorkProjectCatalog, assertCurrent: assertAccountCurrent },
            signal: responseAbortSignal(response),
            assertCurrent: assertAccountCurrent,
          }, projectSettingsActions.deleteScope.definition, { project_id: projectId })
          : await deleteScopeCore(homeDirectory, withMolisWorkProjectCatalog, projectId);
        sendJson(response, 200, result);
      } catch (error) {
        sendLocalWebRefusal(response, error);
      }
      return true;
    }
    const projectDeleteMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/delete$/);
    if (request.method === "POST" && projectDeleteMatch) {
      const control = webEffectControl(request, response, host, assertAccountCurrent);
      try {
        control.assertCurrent();
        const body = await readBody(request);
        control.assertCurrent();
        const deletionKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
        if (body.delete_confirmed !== true || deletionKey.length < 8 || deletionKey.length > 200) {
          sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid deletion confirmation", { text_key: "workbench.project-deletion.confirm-project-deletion-provide-valid-deletion-request-key" }));
          return true;
        }
        // Only this page asks the person what happens to the files in the default location; nothing else is taken (SSC-23).
        if (body.output_files !== undefined && body.output_files !== "keep" && body.output_files !== "delete") {
          sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Default output folder must be kept", { text_key: "workbench.project-deletion.files-default-output-folder-can-only-be-kept" }));
          return true;
        }
        const input = {
          project_id: decodeLocalWebPathPart(projectDeleteMatch[1]),
          delete_confirmed: true,
          idempotency_key: deletionKey,
          output_files: body.output_files === "delete" ? "delete" : "keep",
        };
        const result = hasActionClients(host)
          ? await projectSettingsDoor.invoke({
            host,
            request,
            entry: { homeDirectory, withCatalog: withMolisWorkProjectCatalog, deletionPorts, assertCurrent: control.assertCurrent },
            signal: control.signal,
            assertCurrent: control.assertCurrent,
          }, projectSettingsActions.delete.definition, input)
          : await deleteProjectCore(homeDirectory, withMolisWorkProjectCatalog, deletionPorts, input, control.assertCurrent);
        sendJson(response, 200, result);
      } catch (error) {
        sendLocalWebRefusal(response, error);
      } finally {
        control.dispose();
      }
      return true;
    }
    return false;
  };
}

// This route changes one plugin: the body names it and the revision seen, and the URL carries the value (POST enables, DELETE removes). What
// is sent on is the action's own input, refused here by the action's schema where the action would refuse it.
const acceptsPluginChange = compileActionSchema(partitionPluginActions.set.action.input_schema);
const isPluginChange = (value: unknown): value is SetPartitionPluginsInput => acceptsPluginChange(value);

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
  host?: ProjectSettingsHost,
): Promise<void> {
  const control = webEffectControl(request, response, host, assertAccountCurrent);
  try {
    control.assertCurrent();
    const id = decodeLocalWebPathPart(projectId);
    const body = await readBody(request);
    control.assertCurrent();
    const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
    const expectedName = typeof body.expected_display_name === "string" ? body.expected_display_name : undefined;
    const result = hasActionClients(host)
      ? await projectSettingsDoor.invoke({
        host,
        request,
        entry: { homeDirectory, withCatalog, assertCurrent: control.assertCurrent },
        signal: control.signal,
        assertCurrent: control.assertCurrent,
      }, projectSettingsActions.rename.definition, { project_id: id, display_name: displayName, ...(expectedName !== undefined ? { expected_display_name: expectedName } : {}) })
      : await renameProjectCore(homeDirectory, withCatalog, id, displayName, expectedName, control.assertCurrent);
    sendJson(response, 200, result);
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
    return withMolisWorkProjectCatalog({ homeDirectory }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions()).map(settingsProject));
  }
  /** The person's projects, the list settings shows: the personal space cannot be renamed or deleted and is not among them. */
  async function personProjects(homeDirectory: string | undefined): Promise<WebSettingsProject[]> {
    return withMolisWorkProjectCatalog({ homeDirectory }, catalog => visibleProjects(catalog.homeDirectory, catalog.listProjects()).map(settingsProject));
  }

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, projectCount: number, deletionPorts: ProjectDeletionPorts,
    setProjectPlugin: SetProjectPluginFromWeb, assertAccountCurrent?: () => void, host?: ProjectSettingsHost): Promise<boolean> {
    if (await handlePluginSettings(withMolisWorkProjectCatalog, request, response, url, homeDirectory, setProjectPlugin)) return true;
    if (url.pathname === "/api/settings/navigation-pins") {
      if (request.method === "GET") {
        try {
          assertAccountCurrent?.();
          const result = hasActionClients(host)
            ? await projectSettingsDoor.invoke({
              host,
              request,
              entry: { homeDirectory, assertCurrent: assertAccountCurrent },
              signal: responseAbortSignal(response),
              assertCurrent: assertAccountCurrent,
            }, projectSettingsActions.navigationPinsRead.definition, {})
            : { pinned: readNavigationPins(homeDirectory, () => defaultNavigationPinSeed(effectivePageDirectory(undefined, homeDirectory))) };
          sendJson(response, 200, result);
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
          const result = hasActionClients(host)
            ? await projectSettingsDoor.invoke({
              host,
              request,
              entry: { homeDirectory, assertCurrent: control.assertCurrent },
              signal: control.signal,
              assertCurrent: control.assertCurrent,
            }, projectSettingsActions.navigationPinsWrite.definition, { pinned: rawPinned })
            : writeNavigationPinsCore(homeDirectory, rawPinned, control.assertCurrent);
          sendJson(response, 200, result);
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
      const result = hasActionClients(host)
        ? await projectSettingsDoor.invoke({
          host,
          request,
          entry: { homeDirectory, withCatalog: withMolisWorkProjectCatalog, assertCurrent: assertAccountCurrent },
          signal: responseAbortSignal(response),
          assertCurrent: assertAccountCurrent,
        }, projectSettingsActions.list.definition, {})
        : { projects: await personProjects(homeDirectory) };
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/settings/projects") {
      const control = webEffectControl(request, response, host, assertAccountCurrent);
      try {
        control.assertCurrent();
        const body = await readBody(request);
        control.assertCurrent();
        const displayName = typeof body.display_name === "string" ? body.display_name.trim() : "";
        const result = hasActionClients(host)
          ? await projectSettingsDoor.invoke({
            host,
            request,
            entry: { homeDirectory, withCatalog: withMolisWorkProjectCatalog, assertCurrent: control.assertCurrent },
            signal: control.signal,
            assertCurrent: control.assertCurrent,
          }, projectSettingsActions.create.definition, { display_name: displayName })
          : await createProjectCore(homeDirectory, withMolisWorkProjectCatalog, displayName, control.assertCurrent);
        sendJson(response, 201, result);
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
      sendJson(response, 200, diagnostics?.(projectCount) ?? installationDiagnostics(homeDirectory, projectCount));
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
      return visibleProjects(catalog.homeDirectory, catalog.listPartitions()).map(project => ({
        project_id: project.project_id, display_name: projectNavigation(project).display_name,
        ...projectPluginMembershipForPage(catalog, project.project_id),
        canManagePlugins: access.allows("manageProjectPlugins", { projectId: project.project_id }),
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
    // The transport owns `enabled` (POST enables, DELETE removes): a client value is not an input, so it is refused, never overridden.
    if (body !== null && typeof body === "object" && Object.hasOwn(body, "enabled")) throw new ActionError("actions.input_invalid", "Membership body cannot override the HTTP method", { text_key: "workbench.project-settings.invalid-plugin-membership" });
    const change = { plugin_id: typeof body?.plugin_id === "string" ? body.plugin_id.trim() : body?.plugin_id, enabled: request.method === "POST" };
    const candidate = { changes: [change], ...(body?.expected_revision === undefined ? {} : { expected_revision: body.expected_revision }) };
    if (!isPluginChange(candidate)) throw new ActionError("actions.input_invalid", "Invalid plugin membership request", { text_key: "workbench.project-settings.invalid-plugin-membership" });
    let projectId: string;
    try { projectId = decodeURIComponent(pluginMatch[1]); }
    catch { throw hostErrors.request_path_invalid("Invalid project address encoding", { key: "workbench.project-settings.invalid-project-address" }); }
    const { partition_id: _space, ...membership } = await setProjectPlugin(projectId, candidate, abort.signal, sessionCurrent);
    sendJson(response, 200, { project_id: projectId, ...membership });
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally { response.off("close", disconnected); }
  return true;
}

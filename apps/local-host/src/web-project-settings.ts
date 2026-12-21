import { lstatSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { projectPluginActions, type ProjectPluginMembership, type SetProjectPluginInput, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { webEffectControl } from "./authorization-settings-control.js";
import { pluginChanged } from "./effective-plugin-manifests.js";
import { isHomePluginStoreRefusal } from "./home-plugin-store.js";
import { describeUnavailable, diagnosticId, storeRefusal, type UnavailableOwner } from "./home-unavailable-owners.js";
import { hostErrors } from "./host-errors.js";
import { defaultNavigationPinSeed, isValidNavigationPinId, readNavigationPins, writeNavigationPins } from "./navigation-pins-store.js";
import { effectivePageDirectory, keptPluginDeclarations, pagePluginDirectory } from "./plugin-directory.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkProjectCatalog, MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import { readUnpublishedCopyProjectIds } from "./project-copy-journal.js";
import { projectDeletedHooksFor } from "./project-deleted-owners.js";
import { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";
import { namedProjectDataLabel, ownerLabel } from "./project-deletion-words.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { readCatalogAccess, type CatalogAccess } from "./team-catalog-access.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { decodeLocalWebPathPart, readLocalWebBody as readBody, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { htmlLang, readText } from "./web-locale.js";
import { installationDiagnostics, projectNavigation, settingsProject, type WebRequestContext, type WebServerOptions } from "./web-routing.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { hostRecoveryPages, type OwnerUnavailableCard } from "./workbench-renderer.js";

export { ownerLabel };

/** The project settings page each path opens; `/settings` alone opens 常规. */
export const PROJECT_SETTINGS_SECTIONS = new Map(PLATFORM_PROJECT_SETTINGS_REGISTRY.map(({ id }) => [`/settings/${id}` as string, id] as const)).set("/settings", "general");

export type LocalWebCatalogRunner = <T>(options: MolisWorkProjectCatalogOptions, operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>) => Promise<T>;
export type SetProjectPluginFromWeb = (projectId: string, input: SetProjectPluginInput, signal: AbortSignal, sessionCurrent: () => void) => Promise<VersionedProjectPluginMembership>;

/** GET display projection only. Availability, commands and content routes must use the strict Catalog methods. */
export function projectPluginMembershipForPage(catalog: MolisWorkProjectCatalog, projectId: string) {
  try { return catalog.projectPluginMembershipWithRevision(projectId); }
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

/** Both the Settings HTML and the existing output-folder read use this Home's current, ordered owners. */
export function projectDeletionLabels(home: string, projectId?: string) {
  const labels = projectDeletedHooksFor(home).owners().flatMap(owner => owner.label ? [{ owner_id: owner.id, label: ownerLabel(owner) }] : []);
  if (!projectId) return labels;
  // A removed plugin can still own a library. Resolve names from declarations, discover data from this partition only.
  const root = partitionRoot(home, projectId), libraries = join(root, PLUGIN_LIBRARIES_DIRECTORY);
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() || !lstatSync(libraries, { throwIfNoEntry: false })?.isDirectory()) return labels;
  const listed = new Set(labels.map(item => item.owner_id));
  const others = readdirSync(libraries, { withFileTypes: true }).filter(file => file.isFile() && file.name.endsWith(".db"))
    .map(file => file.name.slice(0, -3)).filter(id => isPluginUuid(id) && !listed.has(id));
  if (!others.length) return labels;
  const declarationOf = keptPluginDeclarations(home);
  for (const id of others.sort()) {
    const kept = declarationOf(id);
    const label = kept ? namedProjectDataLabel("workbench.project-deletion.partition", kept.manifest, kept.text).readLabel()
      : uiText.text("workbench.project-deletion.retained-plugin", { id });
    labels.push({ owner_id: id, label });
  }
  return labels;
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
  host?: Pick<MolisWorkLocalHost, "lifecycle">,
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
  try {
    check();
    const space = ensureStorageSpace(home);
    if (request.headers["x-molis-sync-space"] && request.headers["x-molis-sync-space"] !== space.spaceId) {
      throw new ActionError("actions.forbidden", "Personal space changed", { text_key: "common.error.account-changed" });
    }
    if (space.kind === "local") throw new ActionError("actions.forbidden", "Recycling requires cloud space", { text_key: "workbench.web.error.cloud-recycle" });
    const unpublished = space.kind === "personal" ? readUnpublishedCopyProjectIds(home, space.spaceId, check) : new Set<string>();
    if (request.method === "GET") {
      const access = await readCatalogAccess(home);
      check();
      const items = await withCatalog({ homeDirectory: home }, catalog => {
        const itemFor = (projectId: string) => {
          const { database_path: _path, ...item } = catalog.recycle.inspect(projectId);
          const options = item.recycled && space.kind === "team" ? { plugins: catalog.recycle.hasPortablePlugins(projectId) } : undefined;
          return { ...item, canChange: access.allows(item.recycled ? "restoreProject" : "deleteProject", options) };
        };
        if (match[1]) {
          const targetId = decodeLocalWebPathPart(match[1]);
          if (unpublished.has(targetId) || catalog.recycle.isStagedCopy(targetId)) {
            throw new ActionError("actions.conflict", "Cannot recycle or restore a staged copy", { text_key: "workbench.web.error.copy-pending" });
          }
          return [itemFor(targetId)];
        }
        const ids = [
          ...catalog.listProjects().filter(project => project.data_class === "user").map(project => project.project_id),
          ...catalog.recycle.list().map(project => project.project_id),
        ].filter(id => !unpublished.has(id) && !catalog.recycle.isStagedCopy(id));
        return ids.map(itemFor);
      });
      check();
      sendJson(response, 200, { items });
      return true;
    }
    if (request.method !== "POST" || !match[1]) throw new ActionError("actions.input_invalid", "Invalid recycle operation", { text_key: "common.error.invalid" });
    const targetId = decodeLocalWebPathPart(match[1]);
    if (unpublished.has(targetId)) throw new ActionError("actions.conflict", "Cannot recycle or restore a staged copy", { text_key: "workbench.web.error.copy-pending" });
    const body = await readBody(request);
    check();
    if (Object.keys(body).some(key => !["recycled", "operation_id"].includes(key))) throw new ActionError("actions.input_invalid", "Invalid recycle arguments", { text_key: "common.error.invalid" });
    const result = await new ProjectDeletionService(withCatalog, ports).changeRecycled(home,
      { project_id: targetId, actor_id: LOCAL_PERSON_ACTOR_ID, recycled: body.recycled as boolean, operation_id: body.operation_id as string }, check);
    const { database_path: _path, ...item } = result;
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
    host?: Pick<MolisWorkLocalHost, "lifecycle">,
  ): Promise<boolean> {
    if (await handleProjectRecycleHttp(request, response, url, homeDirectory ?? resolveConfiguredHome(), withMolisWorkProjectCatalog, deletionPorts, assertAccountCurrent, host)) return true;
    const scopeMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/delete-scope$/);
    if (request.method === "GET" && scopeMatch) {
      // Every owner of project data in this Home that names itself, in the person's language.
      const projectId = decodeLocalWebPathPart(scopeMatch[1]);
      try {
        // Whether the dialog asks about the files in the default location: only when it has some (§3 「永久删除怎么做」).
        const defaultOutput = await withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.projectDeletion.outputContents(projectId));
        const owners = projectDeletionLabels(homeDirectory ?? resolveConfiguredHome(), projectId);
        sendJson(response, 200, { project_id: projectId, owners, default_output: defaultOutput });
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
        const result = await new ProjectDeletionService(withMolisWorkProjectCatalog, deletionPorts).deleteProject(homeDirectory, {
          project_id: decodeLocalWebPathPart(projectDeleteMatch[1]),
          actor_id: LOCAL_PERSON_ACTOR_ID,
          delete_confirmed: true,
          idempotency_key: deletionKey,
          output_files: body.output_files === "delete" ? "delete" : "keep",
        }, control.assertCurrent);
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
          { principal: { kind: "human", entry: "workbench" }, project_id: id });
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
        await withMolisWorkProjectCatalog({ homeDirectory }, async catalog => {
          control.assertCurrent();
          const project = await catalog.createProject({ display_name: displayName, actor_id: LOCAL_PERSON_ACTOR_ID }, control.assertCurrent,
            { principal: { kind: "human", entry: "workbench" }, project_id: null });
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

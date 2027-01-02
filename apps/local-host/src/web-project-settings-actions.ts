import { visibleProjects } from "./team-project-scope.js";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionProviderRegistration, assertCallerCurrent, bindActionHandler, defineActionUsagesAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import type { ActionCallLog } from "./action-call-log.js";
import { pluginChanged } from "./effective-plugin-manifests.js";
import { defaultNavigationPinSeed, isValidNavigationPinId, readNavigationPins, writeNavigationPins } from "./navigation-pins-store.js";
import { readUnpublishedCopyProjectIds } from "./personal-project-copy.js";
import { effectivePageDirectory, keptPluginDeclarations } from "./plugin-directory.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkProjectCatalog, MolisWorkProjectCatalogOptions } from "./project-catalog.js";
import { namedProjectDataLabel, ownerLabel } from "./project-deleted-hooks.js";
import { ProjectDeletionService, projectDeletedHooksFor, type ProjectDeletionPorts } from "./project-deletion-service.js";
import type { HostActionClients, HostProjects } from "./project-host-ports.js";
import { readCatalogAccess, type CatalogAccess } from "./team-spaces.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { settingsProject } from "./web-routing.js";

export type LocalWebCatalogRunner = <T>(options: MolisWorkProjectCatalogOptions, operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>) => Promise<T>;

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
    const label = kept ? namedProjectDataLabel(kept.manifest, kept.text).readLabel()
      : uiText.text("workbench.project-deletion.retained-plugin", { id });
    labels.push({ owner_id: id, label });
  }
  return labels;
}

export const PROJECTS_PROVIDER_ID = "system.projects";

const navigationPins = (home: string | undefined) => readNavigationPins(home, () => defaultNavigationPinSeed(effectivePageDirectory(undefined, home)));

export type ProjectSettingsHost = Pick<HostProjects, "lifecycle"> & Partial<Pick<HostActionClients, "actionClient" | "homeActionClient">>;

export const hasActionClients = (host: ProjectSettingsHost | undefined): host is Pick<HostProjects, "lifecycle"> & Pick<HostActionClients, "actionClient" | "homeActionClient"> =>
  Boolean(host?.actionClient && host?.homeActionClient);

export interface ProjectSettingsEntry {
  readonly homeDirectory: string | undefined;
  readonly withCatalog?: LocalWebCatalogRunner;
  readonly deletionPorts?: ProjectDeletionPorts;
  readonly assertCurrent?: () => void;
  readonly syncSpaceHeader?: string;
}

export const projectSettingsDoor = webEntryDoor<ProjectSettingsEntry>("project-settings");

function requireCatalog(entry: ProjectSettingsEntry): LocalWebCatalogRunner {
  if (!entry.withCatalog) throw new ActionError("actions.service_unavailable", "Project catalog unavailable", { text_key: "common.error.unavailable" });
  return entry.withCatalog;
}

function requireDeletionPorts(entry: ProjectSettingsEntry): ProjectDeletionPorts {
  if (!entry.deletionPorts) throw new ActionError("actions.service_unavailable", "Project deletion ports unavailable", { text_key: "common.error.unavailable" });
  return entry.deletionPorts;
}

export function checkProjectRecycleSpace(home: string, syncSpaceHeader: string | undefined, check: () => void) {
  check();
  const space = ensureStorageSpace(home);
  if (syncSpaceHeader && syncSpaceHeader !== space.spaceId) {
    throw new ActionError("actions.forbidden", "Personal space changed", { text_key: "common.error.account-changed" });
  }
  if (space.kind === "local") throw new ActionError("actions.forbidden", "Recycling requires cloud space", { text_key: "workbench.web.error.cloud-recycle" });
  const unpublished = space.kind === "personal" ? readUnpublishedCopyProjectIds(home, space.spaceId, check) : new Set<string>();
  return { space, unpublished };
}

export async function listRecycledProjectsCore(
  home: string,
  withCatalog: LocalWebCatalogRunner,
  projectId: string | undefined,
  syncSpaceHeader: string | undefined,
  check: () => void,
) {
  const { space, unpublished } = checkProjectRecycleSpace(home, syncSpaceHeader, check);
  const access = await readCatalogAccess(home);
  check();
  const items = await withCatalog({ homeDirectory: home }, catalog => {
    const visible = (id: string) => space.kind !== "team" || access.status?.projectAccess.some(p => p.projectId === id);
    const itemFor = (id: string) => {
      if (!visible(id)) throw new ActionError("actions.missing", "Project unavailable", { text_key: "common.error.not-found" });
      const { database_path: _path, ...item } = catalog.recycle.inspect(id);
      const options = item.recycled && space.kind === "team" ? { plugins: catalog.recycle.hasPortablePlugins(id) } : undefined;
      return { ...item, canChange: access.allows(item.recycled ? "restoreProject" : "deleteProject", { ...options, projectId: id }) };
    };
    if (projectId !== undefined) {
      if (unpublished.has(projectId) || catalog.recycle.isStagedCopy(projectId)) {
        throw new ActionError("actions.conflict", "Cannot recycle or restore a staged copy", { text_key: "workbench.web.error.copy-pending" });
      }
      return [itemFor(projectId)];
    }
    const ids = [
      ...catalog.listProjects().map(project => project.project_id),
      ...catalog.recycle.list().map(project => project.project_id),
    ].filter(id => visible(id) && !unpublished.has(id) && !catalog.recycle.isStagedCopy(id));
    return ids.map(itemFor);
  });
  check();
  return { items };
}

export async function setRecycledProjectCore(
  home: string,
  withCatalog: LocalWebCatalogRunner,
  ports: ProjectDeletionPorts,
  projectId: string,
  recycled: boolean,
  operationId: string,
  syncSpaceHeader: string | undefined,
  check: () => void,
) {
  const { unpublished } = checkProjectRecycleSpace(home, syncSpaceHeader, check);
  if (unpublished.has(projectId)) throw new ActionError("actions.conflict", "Cannot recycle or restore a staged copy", { text_key: "workbench.web.error.copy-pending" });
  const result = await new ProjectDeletionService(withCatalog, ports).changeRecycled(home,
    { project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, recycled, operation_id: operationId }, check);
  const { database_path: _path, ...item } = result;
  return item;
}

export async function deleteScopeCore(homeDirectory: string | undefined, withCatalog: LocalWebCatalogRunner, projectId: string) {
  // Whether the dialog asks about the files in the default location: only when it has some (§3 「永久删除怎么做」).
  const defaultOutput = await withCatalog({ homeDirectory }, catalog => catalog.projectDeletion.outputContents(projectId));
  const owners = projectDeletionLabels(homeDirectory ?? resolveConfiguredHome(), projectId);
  return { project_id: projectId, owners, default_output: defaultOutput };
}

export function confirmedDeletion(input: { delete_confirmed?: unknown; idempotency_key?: unknown; output_files?: unknown }) {
  const deletionKey = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
  if (input.delete_confirmed !== true || deletionKey.length < 8 || deletionKey.length > 200) {
    throw new ActionError("actions.input_invalid", "Invalid deletion confirmation", { text_key: "workbench.project-deletion.confirm-project-deletion-provide-valid-deletion-request-key" });
  }
  // Only this page asks the person what happens to the files in the default location; nothing else is taken (SSC-23).
  if (input.output_files !== undefined && input.output_files !== "keep" && input.output_files !== "delete") {
    throw new ActionError("actions.input_invalid", "Expected keep or delete for the default output folder", { text_key: "workbench.project-settings.error.choose-output" });
  }
  return { delete_confirmed: true, idempotency_key: deletionKey, output_files: input.output_files === "delete" ? "delete" : "keep" } as const;
}

export async function deleteProjectCore(
  homeDirectory: string | undefined,
  withCatalog: LocalWebCatalogRunner,
  ports: ProjectDeletionPorts,
  input: { readonly project_id: string; readonly delete_confirmed: boolean; readonly idempotency_key: string; readonly output_files?: string },
  check: () => void,
) {
  const confirmation = confirmedDeletion(input);
  return new ProjectDeletionService(withCatalog, ports).deleteProject(homeDirectory, {
    project_id: input.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, ...confirmation,
  }, check);
}

export async function createProjectCore(homeDirectory: string | undefined, withCatalog: LocalWebCatalogRunner, rawDisplayName: string, check: () => void) {
  const displayName = typeof rawDisplayName === "string" ? rawDisplayName.trim() : "";
  if (!displayName) {
    throw new ActionError("actions.input_invalid", "Missing project name", { text_key: "workbench.project-settings.enter-project-name" });
  }
  return withCatalog({ homeDirectory }, async catalog => {
    check();
    const project = await catalog.createProject({ display_name: displayName, actor_id: LOCAL_PERSON_ACTOR_ID }, check,
      { principal: { kind: "human", entry: "workbench" }, project_id: null });
    return {
      project: settingsProject(project),
      project_path: `/projects/${encodeURIComponent(project.project_id)}/`,
    };
  });
}

export async function renameProjectCore(
  homeDirectory: string | undefined,
  withCatalog: LocalWebCatalogRunner,
  projectId: string,
  rawDisplayName: string,
  expectedName: string | undefined,
  check: () => void,
) {
  const displayName = typeof rawDisplayName === "string" ? rawDisplayName.trim() : "";
  if (!displayName) {
    throw new ActionError("actions.input_invalid", "Empty project name", { text_key: "workbench.project-settings.project-name-cannot-be-empty" });
  }
  return withCatalog({ homeDirectory }, async catalog => {
    check();
    let access: CatalogAccess;
    const project = await catalog.commit(() => {
      check();
      access.requireWritable(projectId);
      return catalog.renameProject(projectId, displayName, LOCAL_PERSON_ACTOR_ID, expectedName,
        { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
    }, async () => {
      check();
      access = await readCatalogAccess(catalog.homeDirectory);
      access.requireWritable(projectId);
    });
    return { project: settingsProject(project) };
  });
}

export function writeNavigationPinsCore(homeDirectory: string | undefined, rawPinned: unknown, check: () => void) {
  if (!homeDirectory || !Array.isArray(rawPinned) || !rawPinned.every(isValidNavigationPinId)) {
    throw new ActionError("actions.input_invalid", "Invalid project settings request", { text_key: "common.error.invalid" });
  }
  check();
  const pinned = writeNavigationPins(homeDirectory, rawPinned);
  pluginChanged(homeDirectory);
  return { pinned };
}

export const projectSettingsActions = {
  list: projectSettingsDoor.define({
    capability_id: "projects.list",
    title: "List projects",
    description: "List the person's projects shown in settings (excluding the personal space).",
    scope: "home",
    effect: "read",
    input_schema: { type: "object", properties: {} },
  }, async (entry, _input, caller) => {
    assertCallerCurrent(caller);
    entry.assertCurrent?.();
    const withCatalog = requireCatalog(entry);
    return { projects: await withCatalog({ homeDirectory: entry.homeDirectory }, catalog => visibleProjects(catalog.homeDirectory, catalog.listProjects()).map(settingsProject)) };
  }),
  create: projectSettingsDoor.define({
    capability_id: "projects.create",
    title: "Create project",
    description: "Create a new project in the current Home catalog.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: { display_name: { type: "string" } },
      required: ["display_name"],
    },
  }, async (entry, { display_name }, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent?.();
    };
    check();
    await caller.beforeEffect();
    return createProjectCore(entry.homeDirectory, requireCatalog(entry), display_name, check);
  }),
  rename: projectSettingsDoor.define({
    capability_id: "projects.rename",
    title: "Rename project",
    description: "Rename an existing project in the current Home catalog.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: {
        project_id: { type: "string", minLength: 1 },
        display_name: { type: "string" },
        expected_display_name: { type: "string" },
      },
      required: ["project_id", "display_name"],
    },
  }, async (entry, { project_id, display_name, expected_display_name }, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent?.();
    };
    check();
    await caller.beforeEffect();
    return renameProjectCore(entry.homeDirectory, requireCatalog(entry), project_id, display_name, expected_display_name, check);
  }),
  recycleSet: projectSettingsDoor.define({
    capability_id: "projects.recycle.set",
    title: "Recycle or restore project",
    description: "Move a cloud project into or out of the recycle bin.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: {
        project_id: { type: "string", minLength: 1 },
        recycled: { type: "boolean" },
        operation_id: { type: "string" },
      },
      required: ["project_id", "recycled", "operation_id"],
    },
  }, async (entry, { project_id, recycled, operation_id }, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent?.();
    };
    check();
    await caller.beforeEffect();
    const home = entry.homeDirectory ?? resolveConfiguredHome();
    return setRecycledProjectCore(home, requireCatalog(entry), requireDeletionPorts(entry), project_id, recycled, operation_id, entry.syncSpaceHeader, check);
  }),
  deleteScope: projectSettingsDoor.define({
    capability_id: "projects.delete.scope",
    title: "Inspect project deletion scope",
    description: "List owners and default output contents affected by permanently deleting a project.",
    scope: "home",
    effect: "read",
    input_schema: {
      type: "object",
      properties: { project_id: { type: "string", minLength: 1 } },
      required: ["project_id"],
    },
  }, async (entry, { project_id }, caller) => {
    assertCallerCurrent(caller);
    entry.assertCurrent?.();
    return deleteScopeCore(entry.homeDirectory, requireCatalog(entry), project_id);
  }),
  delete: projectSettingsDoor.define({
    capability_id: "projects.delete",
    title: "Delete project",
    description: "Permanently delete a project and clean up its registered owner data.",
    scope: "home",
    effect: "destructive",
    input_schema: {
      type: "object",
      properties: {
        project_id: { type: "string", minLength: 1 },
        delete_confirmed: { type: "boolean" },
        idempotency_key: { type: "string" },
        output_files: { type: "string" },
      },
      required: ["project_id", "delete_confirmed", "idempotency_key"],
    },
  }, async (entry, input, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent?.();
    };
    check();
    await caller.beforeEffect();
    return deleteProjectCore(entry.homeDirectory, requireCatalog(entry), requireDeletionPorts(entry), input, check);
  }),
  navigationPinsRead: projectSettingsDoor.define({
    capability_id: "navigation.pins.read",
    title: "Read navigation pins",
    description: "Read the person's pinned navigation items for this Home.",
    scope: "home",
    effect: "read",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    assertCallerCurrent(caller);
    entry.assertCurrent?.();
    return { pinned: navigationPins(entry.homeDirectory) };
  }),
  navigationPinsWrite: projectSettingsDoor.define({
    capability_id: "navigation.pins.write",
    title: "Update navigation pins",
    description: "Save the person's pinned navigation items for this Home.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: { pinned: { type: "array", items: { type: "string" } } },
      required: ["pinned"],
    },
  }, async (entry, { pinned }, caller) => {
    const check = () => {
      assertCallerCurrent(caller);
      entry.assertCurrent?.();
    };
    check();
    await caller.beforeEffect();
    return writeNavigationPinsCore(entry.homeDirectory, pinned, check);
  }),
};

const navigationUsages = defineActionUsagesAction("navigation.usages", "Navigation usages", [], "home");
/** The person's own sidebar, as its pins are: nobody else asks about it. A pin opens the plugin, so it is no use of one action. */
const navigationReporter: typeof navigationUsages = { ...navigationUsages, action: { ...navigationUsages.action, audiences: ["user"] } };

export function projectSettingsProvider(home?: string): ActionProviderRegistration {
  const provider = webEntryProvider(
    PROJECTS_PROVIDER_ID,
    "项目",
    Object.values(projectSettingsActions),
    { owner: "workbench", key: "workbench.provider.projects" },
  );
  return !home ? provider : { ...provider, definitions: [...provider.definitions, navigationReporter], handlers: [...provider.handlers,
    bindActionHandler(navigationReporter, ({ plugin_id }, caller) => ({ usages: plugin_id && navigationPins(home).includes(plugin_id)
      ? [{ usage_id: plugin_id, title: readWorkbenchText("workbench.action-usages.navigation.pinned", caller.locale), enabled: true }] : [] }))] };
}

/** Records a completed MCP project deletion in ActionCallLog without touching disk on refused or conflicting calls (S-03/S-07). */
export function recordMcpProjectDeletionCall(callLog: ActionCallLog | undefined, actorId: string): void {
  if (!callLog) return;
  const call_id = currentCallId() ?? newCallId();
  callLog.record(
    {
      call_id,
      actor_id: actorId,
      audience: "mcp",
      principal: { kind: "mcp_client", client_id: actorId },
      project_id: null,
      permissions: [],
    },
    {
      operation: "command",
      capability_id: projectSettingsActions.delete.definition.capability_id,
      provider_id: PROJECTS_PROVIDER_ID,
      provider_title: "项目",
      title: projectSettingsActions.delete.definition.action.title,
      words: {
        title_text: { key: "workbench.capability-library.system-projects--projects-delete.title" },
        provider: {
          kind: "system",
          title_text: { owner: "workbench", key: "workbench.provider.projects" },
        },
      },
    },
    { ok: true },
  );
}

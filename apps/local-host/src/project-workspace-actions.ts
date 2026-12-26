import { isProjectOutputWorkspaceId } from "@molis-ai/molis-work-module-projects";
import { realpathSync } from "node:fs";
import { pageCaller, pageSize } from "@molis-ai/molis-work-plugin-sdk";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { platformActionUnavailable, actionErrorFromAvailability, ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionProviderRegistration, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialOriginActions, materialRecentActions, PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions, projectDirectoryActions as a, projectPluginActions, type ChangeDirectoriesInput, type DirectoryAccess, type DirectoryChange, type DirectoryTarget, type ProjectDirectories, type ProjectDirectoryPage, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { hostErrors, hostLog } from "@molis-ai/molis-work-host-base";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MaterialOriginQuery, MaterialPin, RecentMaterial } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { attentionChanged } from "./attention-reader.js";
import { writeDirectoryAccess } from "./directory-access.js";
import { pickedDirectory, type pickLocalDirectory } from "./directory-picker.js";
import { MaterialRecentUses, readMaterialOrigins, type MaterialRecentCaller } from "@molis-ai/molis-work-service-materials";
import { partitionPluginMembershipChanged } from "./partition-plugin-host.js";
import { endPluginTerminalsInProject } from "./plugin-terminal-service.js";
import { workspacePathAuthorizer, type WorkspacePathCheck } from "./project-capabilities.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { changedProjectPluginEnablement, type ProjectPluginRefreshResult } from "./project-plugin-state.js";
import { readCatalogAccess, type CatalogAccess } from "./team-spaces.js";
import { respondLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { checkWorkspaceFile } from "./workspace-files.js";
import { announceWorkspaceSettingsChange } from "./workspace-settings-events.js";

export { PROJECT_WORKSPACE_PROVIDER_ID };

/** The Home catalog owner the platform injected at startup; project folders are kept there. */
export type ProjectCatalogOwner = () => { home: string; run: LocalWebCatalogRunner } | undefined;
type WithCatalog = <Result>(caller: ActionCallContext, operation: (value: MolisWorkProjectCatalog) => Result | Promise<Result>) => Promise<Result>;
const catalogUnavailable = platformActionUnavailable("actions.service_unavailable", "Project catalog service is not configured");
const workspaceProvider = { provider_id: PROJECT_WORKSPACE_PROVIDER_ID, title: "项目工作目录", title_text: { owner: "workbench", key: "workbench.provider.project-workspaces" }, kind: "system" } as const;

function withProjectCatalog<Result>(owner: ProjectCatalogOwner, operation: (catalog: MolisWorkProjectCatalog) => Result | Promise<Result>): Promise<Result> {
  const catalog = owner();
  if (!catalog) throw actionErrorFromAvailability(catalogUnavailable);
  return catalog.run({ homeDirectory: catalog.home }, operation);
}

/** Tells the project's plugins that its folder settings changed, with the folder it concerns (BL-521); called after the change is committed. */
export type WorkspaceSettingsAnnouncer = (workspaceId: string) => Promise<void>;

/** What the project's materials need besides its folders: the action catalog the owners are found in, its database, and its kept versions. */
export interface ProjectMaterialPorts {
  client: ActionClient;
  /** The project database, where 「最近用过」 is kept (`material_recent_uses`). */
  db: SqliteDatabase;
  /** Whether a pinned version is still kept: a fixed version in the 成果库, a snapshot among the process items. */
  versionKept(pin: Exclude<MaterialPin, { mode: "current" }>): boolean;
  /** Whether a 成果库 version came in as an imported file rather than pinned by a plugin. */
  imported(reference: ArtifactReference): boolean;
  now(): Date;
}

/** The folders a change concerns, so each one's readers look again: what was added or went, and every folder whose access or default changed. */
function touched(before: ProjectDirectories, after: ProjectDirectories): string[] {
  const roles = (directories: ProjectDirectories) => new Map(directories.directories.map(item => [item.workspace_id, `${item.access}:${item.default}:${item.canonical_path}`]));
  const links = (directories: ProjectDirectories) => new Map(directories.source_links.map(link => [link.source_workspace_id, link.workspace_id]));
  const old = roles(before), now = roles(after), ids = new Set<string>();
  for (const [id, value] of now) if (old.get(id) !== value) ids.add(id);
  for (const id of old.keys()) if (!now.has(id)) ids.add(id);
  const oldLinks = links(before), newLinks = links(after);
  for (const [source, target] of newLinks) if (oldLinks.get(source) !== target) { ids.add(target); const previous = oldLinks.get(source); if (previous) ids.add(previous); }
  for (const [source, target] of oldLinks) if (!newLinks.has(source)) ids.add(target);
  return [...ids];
}

/**
 * The switch a committed change leaves to store: `set_access` always, and `add` when it asked for an access the new folder does not have yet
 * (a folder the person links is read-write by default, so adding it read-only stores that). Nothing for any other change.
 */
function accessToStore(change: DirectoryChange, before: ProjectDirectories, after: ProjectDirectories): { workspace_id: string; access: DirectoryAccess } | undefined {
  if (change.kind === "set_access") return { workspace_id: change.workspace_id, access: change.access };
  if (change.kind !== "add" || !change.access) return undefined;
  const had = new Set(before.directories.map(item => item.workspace_id));
  let resolved = change.workspace_path;
  try { resolved = realpathSync.native(resolved); } catch { /* the catalog already refused a path it could not verify */ }
  const linked = after.directories.find(item => !had.has(item.workspace_id)) ?? after.directories.find(item => item.canonical_path === resolved);
  return linked && linked.access !== change.access ? { workspace_id: linked.workspace_id, access: change.access } : undefined;
}

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const PROJECT_WORKSPACE_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(a), ...Object.values(materialRecentActions), ...Object.values(materialOriginActions)];

/**
 * A project's folders (batch 113 D-10): `projects.directories.get@1` and its changes. These are project settings, not a Plugin's: they stay
 * whichever Plugins the project enables, and change only the catalog's rows and the folder's 「只读 / 可读写」 switch, never a folder. Each
 * change is committed after the call's authority is checked again (`beforeEffect`, inside the catalog commit; optional `expected_revision` is
 * informational and single-user local writes do not block on stale revision); a switch is then stored in the Home's unified permission service
 * (`writeDirectoryAccess`), the only place it is kept.
 */
export function projectWorkspaceActionProvider(
  projectId: string,
  catalogOwner: ProjectCatalogOwner,
  announce: WorkspaceSettingsAnnouncer,
  materials: ProjectMaterialPorts,
  readOnly?: (projectId: string) => ProjectDirectories | Promise<ProjectDirectories>,
  checkWorkspacePath?: WorkspacePathCheck,
): ActionProviderRegistration {
  // A Host bound to no catalog (no Home, or one composed for a single project) may be handed the folders to read; it changes none of them.
  const needsCatalog = () => catalogOwner() ? { available: true } as const : catalogUnavailable;
  const withCatalog = <Result>(caller: ActionCallContext, operation: (value: MolisWorkProjectCatalog) => Result | Promise<Result>) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Call belongs to another project", { text_key: "common.error.forbidden" });
    return withProjectCatalog(catalogOwner, operation);
  };
  /**
   * One change: offered to the local user alone, the audience that stands for the person's confirmation. A change that sets a folder's
   * access stores it once the catalog committed, and answers the folders read again.
   */
  const change = <I extends Pick<ChangeDirectoriesInput, "expected_revision">>(definition: ActionDefinition<I, ProjectDirectories>, read: (input: I) => DirectoryChange) =>
    bindActionHandler(definition, async (input, caller) => {
      const expectedRevision = input.expected_revision, asked = read(input);
      await caller.beforeEffect();
      const committed = await withCatalog(caller, catalog => catalog.commit(() => {
        const current = catalog.projectDirectories(projectId);
        return { before: current, after: catalog.changeDirectories({ project_id: projectId, actor_id: caller.actor_id, change: asked, expected_revision: expectedRevision }) };
      }, () => caller.beforeEffect()));
      let after = committed.after;
      const access = accessToStore(asked, committed.before, committed.after);
      if (access) {
        const hadIds = new Set(committed.before.directories.map(item => item.workspace_id));
        const newlyAddedReadOnlyId = asked.kind === "add" && access.access === "read" && !hadIds.has(access.workspace_id)
          ? access.workspace_id
          : undefined;
        try {
          caller.signal?.throwIfAborted();
          await caller.beforeEffect();
          caller.signal?.throwIfAborted();
          const home = catalogOwner()?.home;
          if (!home) throw actionErrorFromAvailability(catalogUnavailable);
          await writeDirectoryAccess(home, caller, projectId, access.workspace_id, access.access);
        } catch (error) {
          if (newlyAddedReadOnlyId) {
            try {
              await withCatalog(caller, catalog => catalog.changeDirectories({
                project_id: projectId,
                actor_id: caller.actor_id,
                change: { kind: "remove", workspace_id: newlyAddedReadOnlyId },
              }));
            } catch {
              // Preserve the original failure when compensating the newly added read-only row.
            }
          }
          throw error;
        }
        after = await withCatalog(caller, catalog => catalog.projectDirectories(projectId));
      }
      if (!caller.signal?.aborted) {
        for (const workspaceId of touched(committed.before, after)) await announce(workspaceId);
      }
      return after;
    }, { availability: needsCatalog });
  const target = (input: DirectoryTarget): DirectoryTarget => "workspace_id" in input ? { workspace_id: input.workspace_id }
    : "workspace_path" in input ? { workspace_path: input.workspace_path } : { default_output: input.default_output };
  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(a.get, (_input, caller) => !catalogOwner() && readOnly && caller.project_id === projectId ? readOnly(projectId)
      : withCatalog(caller, catalog => catalog.projectDirectories(projectId))),
    change(a.add, input => ({ kind: "add", workspace_path: input.workspace_path, ...(input.access !== undefined ? { access: input.access } : {}) })),
    change(a.remove, input => ({ kind: "remove", workspace_id: input.workspace_id })),
    change(a.setAccess, input => ({ kind: "set_access", workspace_id: input.workspace_id, access: input.access })),
    change(a.setDefault, input => ({ kind: "set_default", target: target(input) })),
    change(a.repair, input => ({ kind: "repair", workspace_id: input.workspace_id, workspace_path: input.workspace_path })),
    change(a.mapSource, input => ({ kind: "map_source", source_workspace_id: input.source_workspace_id, target: target(input) })),
    change(a.unmapSource, input => ({ kind: "unmap_source", source_workspace_id: input.source_workspace_id })),
    change(a.setInstructions, input => ({ kind: "set_instructions", off: input.off })),
    ...materialHandlers(projectId, materials, withCatalog, checkWorkspacePath).map(handler => ({ ...handler, availability: needsCatalog })),
  ];
  return {
    provider: { ...workspaceProvider, project_id: projectId },
    definitions: PROJECT_WORKSPACE_DEFINITIONS,
    handlers,
    availability: () => catalogOwner() || readOnly ? { available: true } : catalogUnavailable,
  };
}

/**
 * What follows a partition's members changing, wherever the write was made (the membership actions, a package installed with its
 * `enable_with` companions): a member taken out ends the terminals it opened in this project (a Home instance keeps running, so nothing else
 * ends them), and each member that moved tells the partition assembly.
 */
export function partitionMembersMoved(home: string, projectId: string, before: readonly string[], after: readonly string[]) {
  const changes = changedProjectPluginEnablement(before, after);
  for (const [pluginId, enabled] of changes) {
    if (!enabled) endPluginTerminalsInProject(home, pluginId, projectId);
    partitionPluginMembershipChanged(home, pluginId, projectId, enabled);
  }
  if (changes.size) attentionChanged(projectId);
  return changes;
}

/** The Catalog owns membership even when the project's runtime has never been opened. */
export function projectPluginMembershipActionProvider(
  catalogOwner: ProjectCatalogOwner,
  refreshOpenProjectPlugins: (projectId: string) => Promise<ProjectPluginRefreshResult | null>,
  /** The open project's packages re-read its members: one taken out stops there and its actions, methods and roles go with it. */
  refreshOpenInstalledPlugins: (projectId: string) => Promise<void>,
  /**
   * Q3: enabling a confirmed installation records the person's agreement in this space, before its plugins start.
   */
  recordConsent: (caller: ActionExecutionContext, enabled: readonly string[]) => void,
): ActionProviderRegistration {
  /** One membership write, one change (`projects.plugins.set@1`) or several in any partition (`partitions.plugins.set@1`), and what follows it. */
  const writeMembership = async <Saved extends VersionedProjectPluginMembership>(
    caller: ActionExecutionContext,
    wanted: readonly { readonly plugin_id: string; readonly enabled: boolean }[],
    write: (catalog: MolisWorkProjectCatalog, projectId: string) => Saved,
    read: (catalog: MolisWorkProjectCatalog, projectId: string) => Saved,
  ): Promise<Saved> => {
    const projectId = caller.project_id!;
    // Adding what the person switched off here switches it on, by their own press. A scene, whose call is made inside another action, or a
    // plugin leaves the switch as the person set it.
    const switchesOn = isDirectHuman(caller) && !caller.parent_action ? wanted.filter(change => change.enabled) : [];
    await caller.beforeEffect();
    let access: CatalogAccess;
    const { before, removed, saved } = await withProjectCatalog(catalogOwner, catalog => catalog.commit(() => {
      access.require("manageProjectPlugins");
      const before = catalog.enabledPartitionPlugins(projectId), members = catalog.projectPluginMembership(projectId).plugins;
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
      write(catalog, projectId);
      for (const { plugin_id } of switchesOn) catalog.setPartitionPluginDisabled(projectId, plugin_id, caller.actor_id, false);
      const saved = read(catalog, projectId);
      return { before, saved, removed: members.filter(id => !saved.plugins.includes(id)) };
    }, async () => {
      await caller.beforeEffect();
      access = await readCatalogAccess(catalog.homeDirectory);
      access.require("manageProjectPlugins");
    }));
    // What is on, before and after; a member taken out while it was off moves too, so that what it left running ends.
    const on = saved.plugins.filter(id => !saved.switched_off?.includes(id)), from = [...new Set([...before, ...removed])];
    // Only the person's own press is their agreement (C-05): a call a plugin handed in or a scene runs enables the plugins without it, and
    // never leaves the membership saved with the refresh below skipped.
    const enabled = isDirectHuman(caller) ? on.filter(key => !before.includes(key)) : [];
    if (enabled.length) {
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
      recordConsent(caller, enabled);
    }
    const home = catalogOwner()?.home;
    const changed = home ? partitionMembersMoved(home, projectId, from, on)
      : changedProjectPluginEnablement(from, on);
    if (!changed.size) return saved;
    // The partition owns the first switch and its receipt. Refreshing the package directory first could
    // spend the failed start there and report a successful retry to the person who just changed membership.
    try {
      const unfinished = await refreshOpenProjectPlugins(projectId);
      if (home) await refreshOpenInstalledPlugins(projectId);
      if (!unfinished?.some(item => changed.get(item.plugin_id) === item.desired_enabled)) return saved;
    } catch (error) {
      hostLog.warn("projects", "project_plugins_refresh_failed", error, { project_id: projectId });
    }
    const observation = await withProjectCatalog(catalogOwner, catalog => read(catalog, projectId))
      .then(membership => ({ membership }), () => ({ committed_membership: saved }));
    throw hostErrors.project_plugins_refresh_failed("Plugin selection committed but refresh is incomplete", { key: "workbench.project.error.refresh-pending" }, { committed: true, ...observation });
  };
  const ofProject = (catalog: MolisWorkProjectCatalog, id: string) => catalog.projectPluginMembershipWithRevision(id);
  const ofPartition = (catalog: MolisWorkProjectCatalog, id: string) => catalog.partitionPluginMembership(id);
  const handlers = [
    bindActionHandler(projectPluginActions.get, (_input, caller) => withProjectCatalog(catalogOwner, catalog => ofProject(catalog, caller.project_id!))),
    bindActionHandler(projectPluginActions.set, (input, caller) =>
      writeMembership(caller, [input], (catalog, projectId) => catalog.setProjectPlugin(projectId, caller.actor_id, input), ofProject)),
    bindActionHandler(partitionPluginActions.get, (_input, caller) => withProjectCatalog(catalogOwner, catalog => ofPartition(catalog, caller.project_id!))),
    bindActionHandler(partitionPluginActions.set, (input, caller) =>
      writeMembership(caller, input.changes, (catalog, partitionId) => catalog.setPartitionPlugins(partitionId, caller.actor_id, input), ofPartition)),
  ];
  return {
    provider: workspaceProvider,
    definitions: [...Object.values(projectPluginActions), ...Object.values(partitionPluginActions)],
    handlers,
    availability: () => catalogOwner() ? { available: true } : catalogUnavailable,
  };
}

/** Who a 「最近用过」 list belongs to: the person, or the plugin that made the call, both from the call context and never from input. */
function recentCaller(caller: ActionCallContext): MaterialRecentCaller {
  if (caller.audience !== "plugin") return { kind: "user", id: caller.actor_id };
  const plugin = caller.calling_plugin_uuid;
  if (!plugin) throw new ActionError("actions.forbidden", "Missing caller plugin identity", { text_key: "common.error.forbidden" });
  return { kind: "plugin", id: plugin };
}

/** What a plugin may be given back, or be let keep: an origin it can read now. */
const readable = (origin: RecentMaterial["origin"]) => origin !== null && origin.state !== "forbidden" && origin.state !== "missing" && origin.state !== "unmapped";

/**
 * 「最近用过」 and the origins of references (specs/shared-sources-and-surfaces §2, §2.1), read now under the caller's own authority through
 * `readMaterialOrigins`: nothing about an origin is stored, and a plugin learns nothing of what it cannot read.
 */
function materialHandlers(
  projectId: string,
  materials: ProjectMaterialPorts,
  withCatalog: WithCatalog,
  checkWorkspacePath?: WorkspacePathCheck,
): ActionHandlerBinding[] {
  const recent = new MaterialRecentUses(materials.db, projectId);
  const origins = (caller: ActionCallContext, definition: { capability_id: string }, queries: readonly MaterialOriginQuery[], compare: boolean) =>
    readMaterialOrigins(caller, queries, { compare }, {
      client: materials.client, origin: { capability_id: definition.capability_id, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, projectId,
      folders: () => withCatalog(caller, catalog => ({ directories: catalog.projectDirectories(projectId), default_output_id: catalog.defaultOutputDirectoryId(projectId) })),
      check: (query, workspaces, hash) => checkWorkspaceFile(query, workspaces, hash, {
        authorizePath: workspacePathAuthorizer(checkWorkspacePath, projectId, workspaces, caller),
      }),
      isDefaultOutput: isProjectOutputWorkspaceId, versionKept: materials.versionKept, imported: materials.imported,
    });
  return [
    bindActionHandler(materialRecentActions.read, async (request, caller) => {
      const targetSize = pageSize(request.page_size, 50);
      const who = recentCaller(caller);
      const reader = pageCaller(caller);
      if (caller.audience !== "plugin") {
        const { items: kept, next_cursor } = recent.page(who, request, reader);
        const answers = await origins(caller, materialRecentActions.read, kept.map(ref => ({ ref })), true);
        return { items: kept.map((ref, index) => ({ ref, origin: answers[index]!.origin })), next_cursor };
      }
      // To a plugin, only what it can read now: what it cannot is not named and not counted (SSC-12).
      // Advance across underlying pages so post-filtering never emits a phantom empty page while later readable items exist.
      const items: RecentMaterial[] = [];
      let cursor = request.cursor;
      let next_cursor: string | null = null;
      for (;;) {
        const need = targetSize - items.length;
        const page = recent.page(who, { ...(cursor ? { cursor } : {}), page_size: need }, reader);
        if (!page.items.length) {
          next_cursor = null;
          break;
        }
        const answers = await origins(caller, materialRecentActions.read, page.items.map(ref => ({ ref })), true);
        for (let index = 0; index < page.items.length; index += 1) {
          const origin = answers[index]!.origin;
          if (readable(origin)) items.push({ ref: page.items[index]!, origin });
        }
        if (items.length >= targetSize || page.next_cursor === null) {
          next_cursor = page.next_cursor;
          break;
        }
        cursor = page.next_cursor;
      }
      return { items, next_cursor };
    }),
    bindActionHandler(materialRecentActions.record, async (input, caller) => {
      const given = input.refs;
      for (const ref of given) assertMaterialRef(ref);
      const who = recentCaller(caller);
      // Read without comparing: what the caller cannot read now is dropped without saying so, so a call here cannot probe for an object.
      const answers = await origins(caller, materialRecentActions.record, given.map(ref => ({ ref })), false);
      const keep = given.filter((_, index) => readable(answers[index]!.origin));
      await caller.beforeEffect();
      if (keep.length) recent.record(who, keep, materials.now().toISOString());
      return {};
    }),
    bindActionHandler(materialOriginActions.read, async (input, caller) => {
      for (const item of input.items) if ("ref" in item) assertMaterialRef(item.ref);
      return { items: await origins(caller, materialOriginActions.read, input.items, true) };
    }),
  ];
}

/** The project settings page uses the catalog for directories and each material owner for its own version. */
export function openProjectWorkspaceProvider(
  runtime: MolisWorkProjectRuntime,
  catalogOwner: ProjectCatalogOwner,
  client: ActionClient,
  clock: () => Date,
  readOnly: Parameters<typeof projectWorkspaceActionProvider>[4],
  checkWorkspacePath?: WorkspacePathCheck,
) {
  return projectWorkspaceActionProvider(runtime.project_id, catalogOwner,
    workspaceId => announceWorkspaceSettingsChange(runtime.store, runtime.project_id, workspaceId), {
      client, db: runtime.store.db, now: clock,
      versionKept: pin => (pin.mode === "fixed" ? runtime.artifacts.query : runtime.processItems.query)
        .getArtifactVersion(runtime.project_id, pin.version)?.availability === "available",
      imported: version => runtime.artifacts.query.getArtifactVersion(runtime.project_id, version)?.origin.kind === "imported",
    }, readOnly, checkWorkspacePath);
}

/** The page's half of a project's directories; the directories themselves are the project setting's actions above. */
export interface ProjectWorkspaceHttpContext {
  method: string | undefined;
  pathname: string;
  hasProject: boolean;
  actions: BoundActionClient;
  readBody(): Promise<Record<string, unknown>>;
  /** Writes the final body verbatim. Action refusals have already been localized. */
  respond(status: number, body: unknown): void;
  /** Opens the system folder window on the computer running this host. */
  pickDirectory(): ReturnType<typeof pickLocalDirectory>;
  /** What the page draws besides the directories: the project's default location and whether it is made yet (`directoryPage`), from the directories already read for this request. */
  defaultOutput(read: ProjectDirectories): Promise<{ workspace_id: string; made: boolean; tool_brought_ids?: readonly string[] }>;
}

/**
 * What the settings page draws besides `projects.directories.get@1`: which folder is the project's default location (shown by that name,
 * and offered to set back as the default directory), whether it is made yet (it is made the first time it is used, SSC-24), and which
 * folders were brought into the project by an external tool (`context_bind`) rather than linked by the person.
 * Read for the page only; nothing here is a fact the page could change.
 */
export function directoryPage(
  defaultOutput: { workspace_id: string; made: boolean; tool_brought_ids?: readonly string[] },
): ProjectDirectoryPage & { tool_brought_ids?: string[] } {
  const toolBrought = defaultOutput.tool_brought_ids ? [...defaultOutput.tool_brought_ids] : undefined;
  return {
    default_output_id: defaultOutput.workspace_id,
    default_output_made: defaultOutput.made,
    ...(toolBrought && toolBrought.length > 0 ? { tool_brought_ids: toolBrought } : {}),
  };
}

/** The settings page's changes, each one of `projects.directories.*`, by the name the page posts. */
const DIRECTORY_CHANGES: Readonly<Record<string, ActionDefinition<never, ProjectDirectories>>> = {
  add: a.add as ActionDefinition<never, ProjectDirectories>,
  remove: a.remove as ActionDefinition<never, ProjectDirectories>,
  set_access: a.setAccess as ActionDefinition<never, ProjectDirectories>,
  set_default: a.setDefault as ActionDefinition<never, ProjectDirectories>,
  repair: a.repair as ActionDefinition<never, ProjectDirectories>,
  map_source: a.mapSource as ActionDefinition<never, ProjectDirectories>,
  unmap_source: a.unmapSource as ActionDefinition<never, ProjectDirectories>,
  set_instructions: a.setInstructions as ActionDefinition<never, ProjectDirectories>,
};

async function pickWorkspace(context: ProjectWorkspaceHttpContext) {
  // A body that is not JSON or too large is refused like on every other route, by the Host's exit.
  await context.readBody();
  try {
    const path = pickedDirectory(await context.pickDirectory());
    context.respond(200, path === null ? { cancelled: true } : { path });
  } catch (error) {
    respondLocalWebRefusal(context, error);
  }
}

/**
 * GET reads the directories; POST `{ change, input }` makes one change, its input checked by the action's own schema (with
 * `expected_revision`). Both answer the directories as the action does, with `page` for drawing them (`directoryPage`).
 */
async function directories(context: ProjectWorkspaceHttpContext) {
  const answer = async (read: ProjectDirectories) => ({ ...read, page: directoryPage(await context.defaultOutput(read)) });
  try {
    if (context.method === "GET") { context.respond(200, await answer(await context.actions.invoke(a.get, {}))); return; }
    const body = await context.readBody();
    const definition = typeof body.change === "string" && Object.hasOwn(DIRECTORY_CHANGES, body.change) ? DIRECTORY_CHANGES[body.change] : undefined;
    if (!definition || Object.keys(body).some(key => key !== "change" && key !== "input")) throw new ActionError("actions.input_invalid", "Invalid directory change", { text_key: "common.error.invalid" });
    context.respond(200, await answer(await context.actions.invoke(definition, body.input as never)));
  } catch (error) {
    respondLocalWebRefusal(context, error);
  }
}

function workspaceRoute(method: string | undefined, pathname: string): ((context: ProjectWorkspaceHttpContext) => Promise<void>) | null {
  if (method === "POST" && pathname === "/api/workspaces/pick") return pickWorkspace;
  if ((method === "GET" || method === "POST") && pathname === "/api/project-settings/directories") return directories;
  return null;
}

/**
 * The project's folders as the settings page reads and changes them, and the folder window that picks one. They are a project
 * setting kept by the Home catalog; this only adapts the form to its actions, as the person under the project setting's permission. A
 * refused action answers by its kind and with its code; closing the folder window without a selection is a successful cancellation.
 */
export async function handleProjectWorkspaceHttp(context: ProjectWorkspaceHttpContext): Promise<boolean> {
  const route = workspaceRoute(context.method, context.pathname);
  if (!route) return false;
  if (!context.hasProject) {
    respondLocalWebRefusal(context, new ActionError("actions.project_required", "Directory settings require a project", { text_key: "workbench.project-navigation.choose-molis-work-project-first" }));
    return true;
  }
  await route(context);
  return true;
}

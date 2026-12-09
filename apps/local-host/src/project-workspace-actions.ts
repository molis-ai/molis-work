import { realpathSync } from "node:fs";
import { pageCaller, pageSize } from "@molis-ai/molis-work-plugin-sdk";
import type { MolisWorkProjectRuntime } from "./project-host.js";
import { attentionChanged } from "./attention-changes.js";
import { writeDirectoryAccess } from "./directory-access.js";
import { announceWorkspaceSettingsChange } from "./workspace-settings-events.js";
import { ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialOriginActions, materialRecentActions, PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions, projectDirectoryActions as a, projectPluginActions, type VersionedProjectPluginMembership, type DirectoryAccess, type DirectoryChange, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MaterialOriginQuery, MaterialPin, MaterialRef, RecentMaterial } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { MaterialRecentUses, type MaterialRecentCaller } from "@molis-ai/molis-work-module-projects";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { readMaterialOrigins } from "./material-origins.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { checkWorkspaceFile } from "./workspace-files.js";
import { workspacePathAuthorizer, type WorkspacePathCheck } from "./project-capabilities.js";
import { changedProjectPluginEnablement, type ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import { builtinPluginByManifestId, builtinPluginByProjectKey } from "./plugin-registry.js";
import { partitionPluginMembershipChanged } from "./partition-plugin-host.js";
import { endPluginTerminalsInProject } from "./plugin-terminal-service.js";
import { hostErrors } from "./host-errors.js";
import { hostLog } from "./host-log.js";

export { PROJECT_WORKSPACE_PROVIDER_ID };

/** The Home catalog owner the platform injected at startup; project folders are kept there. */
export type ProjectCatalogOwner = () => { home: string; run: LocalWebCatalogRunner } | undefined;
type WithCatalog = <Result>(caller: ActionCallContext, operation: (value: MolisWorkProjectCatalog) => Result | Promise<Result>) => Promise<Result>;
const catalogUnavailable = { available: false, code: "actions.service_unavailable", reason: "项目目录服务尚未装配" } as const;
const workspaceProvider = { provider_id: PROJECT_WORKSPACE_PROVIDER_ID, title: "项目工作目录", title_text: { owner: "workbench", key: "workbench.provider.project-workspaces" }, kind: "system" } as const;

function withProjectCatalog<Result>(owner: ProjectCatalogOwner, operation: (catalog: MolisWorkProjectCatalog) => Result | Promise<Result>): Promise<Result> {
  const catalog = owner();
  if (!catalog) throw new ActionError(catalogUnavailable.code, catalogUnavailable.reason);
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
  let resolved = change.workspace_path.trim();
  try { resolved = realpathSync.native(resolved); } catch { /* the catalog already refused a path it could not verify */ }
  const linked = after.directories.find(item => !had.has(item.workspace_id)) ?? after.directories.find(item => item.canonical_path === resolved);
  return linked && linked.access !== change.access ? { workspace_id: linked.workspace_id, access: change.access } : undefined;
}

/** What this project platform provider registers, reserved from the Host's start (`platformActions()`). */
export const PROJECT_WORKSPACE_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(a), ...Object.values(materialRecentActions), ...Object.values(materialOriginActions)];

/**
 * A project's folders (batch 113 D-10): `projects.directories.get@1` and its changes. These are project settings, not a Plugin's: they stay
 * whichever Plugins the project enables, and change only the catalog's rows and the folder's 「只读 / 可读写」 switch, never a folder. Each
 * change is committed from the revision the person read, after the call's authority is checked again (`beforeEffect`, inside the catalog
 * commit); a switch is then stored in the Home's unified permission service (`writeDirectoryAccess`), the only place it is kept.
 */
export function projectWorkspaceActionProvider(projectId: string, catalogOwner: ProjectCatalogOwner, announce: WorkspaceSettingsAnnouncer,
  materials: ProjectMaterialPorts,
  readOnly?: (projectId: string) => ProjectDirectories | Promise<ProjectDirectories>,
  checkWorkspacePath?: WorkspacePathCheck): ActionProviderRegistration {
  // A Host bound to no catalog (no Home, or one composed for a single project) may be handed the folders to read; it changes none of them.
  const needsCatalog = () => catalogOwner() ? { available: true } as const : catalogUnavailable;
  const withCatalog = <Result>(caller: ActionCallContext, operation: (value: MolisWorkProjectCatalog) => Result | Promise<Result>) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "调用不属于当前项目");
    return withProjectCatalog(catalogOwner, operation);
  };
  /**
   * One change: offered to the local user alone, the audience that stands for the person's confirmation. A change that sets a folder's
   * access stores it once the catalog committed, and answers the folders read again.
   */
  const change = (definition: ActionDefinition<unknown, ProjectDirectories>, read: (input: Record<string, unknown>) => DirectoryChange): ActionHandlerBinding => ({
    capability_id: definition.capability_id, availability: needsCatalog,
    handle: async (caller, value) => {
      const { expected_revision: expectedRevision, ...rest } = value as Record<string, unknown> & { expected_revision?: string };
      const asked = read(rest);
      await caller.beforeEffect();
      const committed = await withCatalog(caller, catalog => catalog.commit(() => {
        const current = catalog.projectDirectories(projectId);
        // Protected human confirmation switches (`set_access`, `set_instructions`, SYS-15-U9) honor `expected_revision` so a stale dialog
        // confirmed after another window changed folders is refused (`actions.conflict`).
        if ((asked.kind === "set_access" || asked.kind === "set_instructions") && expectedRevision !== undefined && current.revision !== expectedRevision) {
          throw new ActionError("actions.conflict", "项目目录已经变了，请刷新后再改");
        }
        return { before: current, after: catalog.changeDirectories({ project_id: projectId, actor_id: caller.actor_id, change: asked, expected_revision: expectedRevision }) };
      }, () => caller.beforeEffect()));
      let after = committed.after;
      const access = accessToStore(asked, committed.before, committed.after);
      if (access) {
        const home = catalogOwner()?.home;
        if (!home) throw new ActionError(catalogUnavailable.code, catalogUnavailable.reason);
        await writeDirectoryAccess(home, caller, projectId, access.workspace_id, access.access);
        after = await withCatalog(caller, catalog => catalog.projectDirectories(projectId));
      }
      for (const workspaceId of touched(committed.before, after)) await announce(workspaceId);
      return after;
    },
  });
  const target = (input: Record<string, unknown>) => "workspace_id" in input ? { workspace_id: String(input.workspace_id) }
    : "workspace_path" in input ? { workspace_path: String(input.workspace_path) } : { default_output: true as const };
  const handlers: ActionHandlerBinding[] = [
    { ...a.get, handle: caller => !catalogOwner() && readOnly && caller.project_id === projectId ? readOnly(projectId)
      : withCatalog(caller, catalog => catalog.projectDirectories(projectId)) },
    change(a.add as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "add", workspace_path: String(input.workspace_path),
      ...(input.access === "read" || input.access === "read_write" ? { access: input.access } : {}) })),
    change(a.remove as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "remove", workspace_id: String(input.workspace_id) })),
    change(a.setAccess as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "set_access", workspace_id: String(input.workspace_id),
      access: input.access === "read" ? "read" : "read_write" })),
    change(a.setDefault as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "set_default", target: target(input) })),
    change(a.repair as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "repair", workspace_id: String(input.workspace_id), workspace_path: String(input.workspace_path) })),
    change(a.mapSource as ActionDefinition<unknown, ProjectDirectories>, input => {
      const { source_workspace_id: source, ...rest } = input;
      return { kind: "map_source", source_workspace_id: String(source), target: target(rest) };
    }),
    change(a.unmapSource as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "unmap_source", source_workspace_id: String(input.source_workspace_id) })),
    change(a.setInstructions as ActionDefinition<unknown, ProjectDirectories>, input => ({ kind: "set_instructions", off: input.off === true })),
    ...materialHandlers(projectId, materials, withCatalog, checkWorkspacePath).map(handler => ({ ...handler, availability: needsCatalog })),
  ];
  return { provider: { ...workspaceProvider, project_id: projectId },
    definitions: PROJECT_WORKSPACE_DEFINITIONS, handlers,
    availability: () => catalogOwner() || readOnly ? { available: true } : catalogUnavailable };
}

/**
 * What follows a partition's members changing, wherever the write was made (the membership actions, a package installed with its
 * `enable_with` companions): a member taken out ends the terminals it opened in this project (a Home instance keeps running, so nothing else
 * ends them), and each member that moved tells the partition assembly.
 * Answers which kinds moved: built-in plugins, which the open project's plugin platform re-reads, and packages (members that are no
 * built-in plugin), which only its installed plugins re-read.
 */
export function partitionMembersMoved(home: string, projectId: string, before: readonly string[], after: readonly string[]): { builtins: boolean; packages: boolean } {
  const previous = new Set(before), current = new Set(after);
  let builtins = false, packages = false;
  for (const key of new Set([...previous, ...current])) {
    const enabled = current.has(key);
    if (previous.has(key) === enabled) continue;
    const entry = builtinPluginByProjectKey(key) ?? builtinPluginByManifestId(key);
    if (entry) builtins = true; else packages = true;
    const pluginId = entry?.manifest.plugin_uuid ?? key;
    if (!enabled) endPluginTerminalsInProject(home, pluginId, projectId);
    partitionPluginMembershipChanged(home, pluginId, projectId, enabled);
  }
  // The chooser's background tasks come from the committed membership, including resting projects.
  if (builtins || packages) attentionChanged(projectId);
  return { builtins, packages };
}

/** The Catalog owns membership even when the project's runtime has never been opened. */
export function projectPluginMembershipActionProvider(catalogOwner: ProjectCatalogOwner,
  refreshOpenProjectPlugins: (projectId: string) => Promise<ProjectPluginRefreshResult | null>,
  /** The open project's packages re-read its members: one taken out stops there and its actions, methods and roles go with it. */
  refreshOpenInstalledPlugins: (projectId: string) => Promise<void>,
  /**
   * The person's agreement to what the plugins they just turned on in the space use only on a stored allow (`recordInstallConsent`, batch 113
   * P3): enabling is the grant, for a built-in plugin as for a package. Written before the plugins start, so their first call is answered.
   */
  recordConsent: (caller: ActionExecutionContext, projectId: string, enabled: readonly string[]) => Promise<void>): ActionProviderRegistration {
  /** One membership write, one change (`projects.plugins.set@1`) or several in any partition (`partitions.plugins.set@1`), and what follows it. */
  const writeMembership = async <Saved extends VersionedProjectPluginMembership>(caller: ActionExecutionContext,
    write: (catalog: MolisWorkProjectCatalog, projectId: string) => Saved,
    read: (catalog: MolisWorkProjectCatalog, projectId: string) => Saved): Promise<Saved> => {
      const projectId = caller.project_id!;
      await caller.beforeEffect();
      const { before, saved } = await withProjectCatalog(catalogOwner, catalog => catalog.commit(() => {
        const before = catalog.projectPluginMembershipWithRevision(projectId);
        requireSynchronous(caller.assert_authority_current?.());
        caller.signal?.throwIfAborted();
        return { before, saved: write(catalog, projectId) };
      }, caller.beforeEffect));
      // Only the person's own press is their agreement (C-05): a call a plugin handed in or a scene runs enables the plugins without it, and
      // never leaves the membership saved with the refresh below skipped.
      const enabled = isDirectHuman(caller) ? saved.plugins.filter(key => !before.plugins.includes(key)) : [];
      if (enabled.length) await recordConsent(caller, projectId, enabled);
      const home = catalogOwner()?.home;
      const moved = home ? partitionMembersMoved(home, projectId, before.plugins, saved.plugins) : { packages: false };
      if (moved.packages) {
        try { await refreshOpenInstalledPlugins(projectId); }
        catch (error) { hostLog.warn("projects", "project_plugins_refresh_failed", error, { project_id: projectId }); }
      }
      const changed = changedProjectPluginEnablement(before, saved);
      if (changed.size === 0) return saved;
      try {
        const unfinished = await refreshOpenProjectPlugins(projectId);
        if (!unfinished?.some(item => changed.get(item.plugin_id) === item.desired_enabled)) return saved;
      } catch (error) {
        hostLog.warn("projects", "project_plugins_refresh_failed", error, { project_id: projectId });
      }
      const observation = await withProjectCatalog(catalogOwner, catalog => read(catalog, projectId))
        .then(membership => ({ membership }), () => ({ committed_membership: saved }));
      throw hostErrors.project_plugins_refresh_failed("插件选择已保存，切换尚未完成。请刷新项目。", { committed: true, ...observation });
  };
  const handlers = [
    bindActionHandler(projectPluginActions.get, (_input, caller) =>
      withProjectCatalog(catalogOwner, catalog => catalog.projectPluginMembershipWithRevision(caller.project_id!))),
    bindActionHandler(projectPluginActions.set, (input, caller) =>
      writeMembership(caller, (catalog, projectId) => catalog.setProjectPlugin(projectId, caller.actor_id, input),
        (catalog, projectId) => catalog.projectPluginMembershipWithRevision(projectId))),
    bindActionHandler(partitionPluginActions.get, (_input, caller) =>
      withProjectCatalog(catalogOwner, catalog => catalog.partitionPluginMembership(caller.project_id!))),
    bindActionHandler(partitionPluginActions.set, (input, caller) =>
      writeMembership(caller, (catalog, partitionId) => catalog.setPartitionPlugins(partitionId, caller.actor_id, input),
        (catalog, partitionId) => catalog.partitionPluginMembership(partitionId))),
  ];
  return { provider: workspaceProvider, definitions: [...Object.values(projectPluginActions), ...Object.values(partitionPluginActions)], handlers,
    availability: () => catalogOwner() ? { available: true } : catalogUnavailable };
}

/** Who a 「最近用过」 list belongs to: the person, or the plugin that made the call, both from the call context and never from input. */
function recentCaller(caller: ActionCallContext): MaterialRecentCaller {
  if (caller.audience !== "plugin") return { kind: "user", id: caller.actor_id };
  const plugin = caller.calling_plugin_uuid;
  if (!plugin) throw new ActionError("actions.forbidden", "这次调用没有带插件身份");
  return { kind: "plugin", id: plugin };
}
/** What a plugin may be given back, or be let keep: an origin it can read now. */
const readable = (origin: RecentMaterial["origin"]) => origin !== null && origin.state !== "forbidden" && origin.state !== "missing" && origin.state !== "unmapped";

/**
 * 「最近用过」 and the origins of references (specs/shared-sources-and-surfaces §2, §2.1), read now under the caller's own authority through
 * `readMaterialOrigins`: nothing about an origin is stored, and a plugin learns nothing of what it cannot read.
 */
function materialHandlers(projectId: string, materials: ProjectMaterialPorts,
  withCatalog: WithCatalog, checkWorkspacePath?: WorkspacePathCheck): ActionHandlerBinding[] {
  const recent = new MaterialRecentUses(materials.db, projectId);
  const origins = (caller: ActionCallContext, definition: { capability_id: string }, queries: readonly MaterialOriginQuery[], compare: boolean) =>
    readMaterialOrigins(caller, queries, { compare }, {
      client: materials.client, origin: { capability_id: definition.capability_id, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, projectId,
      folders: () => withCatalog(caller, catalog => ({ directories: catalog.projectDirectories(projectId), default_output_id: catalog.defaultOutputDirectoryId(projectId) })),
      check: (query, workspaces, hash) => checkWorkspaceFile(query, workspaces, hash, {
        authorizePath: workspacePathAuthorizer(checkWorkspacePath, projectId, workspaces, caller),
      }),
      versionKept: materials.versionKept, imported: materials.imported,
    });
  const refs = (value: unknown): MaterialRef[] => {
    const list = (value as { refs?: unknown } | null)?.refs;
    if (!Array.isArray(list)) throw new ActionError("actions.input_invalid", "引用无效");
    for (const ref of list) assertMaterialRef(ref);
    return list as MaterialRef[];
  };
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
    { ...materialRecentActions.record, handle: async (caller, input) => {
      const given = refs(input), who = recentCaller(caller);
      // Read without comparing: what the caller cannot read now is dropped without saying so, so a call here cannot probe for an object.
      const answers = await origins(caller, materialRecentActions.record, given.map(ref => ({ ref })), false);
      const keep = given.filter((_, index) => readable(answers[index]!.origin));
      await caller.beforeEffect();
      if (keep.length) recent.record(who, keep, materials.now().toISOString());
      return {};
    } },
    { ...materialOriginActions.read, handle: async (caller, input) => {
      const items = (input as { items?: unknown } | null)?.items;
      if (!Array.isArray(items)) throw new ActionError("actions.input_invalid", "要读出处的引用无效");
      for (const item of items) if (item && typeof item === "object" && "ref" in item) assertMaterialRef((item as { ref: unknown }).ref);
      return { items: await origins(caller, materialOriginActions.read, items as MaterialOriginQuery[], true) };
    } },
  ];
}


/** The project settings page uses the catalog for directories and each material owner for its own version. */
export function openProjectWorkspaceProvider(runtime: MolisWorkProjectRuntime, catalogOwner: ProjectCatalogOwner,
  client: ActionClient, clock: () => Date, readOnly: Parameters<typeof projectWorkspaceActionProvider>[4],
  checkWorkspacePath?: WorkspacePathCheck) {
  return projectWorkspaceActionProvider(runtime.project_id, catalogOwner,
    workspaceId => announceWorkspaceSettingsChange(runtime.store, runtime.project_id, workspaceId), {
      client, db: runtime.store.db, now: clock,
      versionKept: pin => (pin.mode === "fixed" ? runtime.artifacts.query : runtime.processItems.query)
        .getArtifactVersion(runtime.project_id, pin.version)?.availability === "available",
      imported: version => runtime.artifacts.query.getArtifactVersion(runtime.project_id, version)?.origin.kind === "imported",
    }, readOnly, checkWorkspacePath);
}

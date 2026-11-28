import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { availableProjectPluginIds, builtinPluginByManifestId } from "./plugin-registry.js";
import type { ActionAvailability, ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type ReachCatalog = Pick<MolisWorkProjectCatalog, "projectPluginMembership"> & {
  readonly catalogDataStamp?: () => string | null;
  readonly homeDirectory?: string;
};

const projectReachCache = new WeakMap<object, Map<string, { readonly stamp: string; readonly reachable: ReadonlySet<string> | null }>>();

/**
 * Live stamp of the catalog file, data and schema. Returns `null` when the catalog does not expose a live stamp (or is inside a
 * transaction), forcing a direct read.
 */
export function projectReachStamp(catalog: ReachCatalog): string | null {
  if (typeof catalog.catalogDataStamp !== "function") return null;
  return catalog.catalogDataStamp();
}

/**
 * Reuses a project's computed reachable-plugin set while the catalog DB remains at the exact same live stamp. Any membership
 * write or external SQLite edit changes the stamp immediately before the cache is consulted.
 */
export function cachedProjectReachablePlugins(catalog: ReachCatalog, projectId: string): ReadonlySet<string> | null {
  const before = projectReachStamp(catalog);
  if (before !== null) {
    const cached = projectReachCache.get(catalog)?.get(projectId);
    if (cached && cached.stamp === before) return cached.reachable;
  }
  const reachable = projectReachablePlugins(catalog, projectId);
  if (before !== null && projectReachStamp(catalog) === before) {
    let entries = projectReachCache.get(catalog);
    if (!entries) projectReachCache.set(catalog, entries = new Map());
    entries.set(projectId, { stamp: before, reachable });
    while (entries.size > 64) entries.delete(entries.keys().next().value!);
  }
  return reachable;
}

export function projectMembershipReach({ plugins }: ProjectPluginMembership): ReadonlySet<string> {
  return availableProjectPluginIds(plugins);
}

/**
 * The plugins a partition's actions and routes may reach right now (PG-013): the ones it enabled and what those embed. `null` where
 * there is no project record (a deleted project). The one list actions and routes share; it reads the catalog on every call, so adding
 * and taking out count at once.
 */
export function projectReachablePlugins(catalog: Pick<MolisWorkProjectCatalog, "projectPluginMembership">, projectId: string): ReadonlySet<string> | null {
  try {
    return projectMembershipReach(catalog.projectPluginMembership(projectId));
  }
  catch (error) {
    // Deleted or standalone projects have no catalog installation; never crash MCP discovery or grant access.
    if ((error as { code?: string })?.code === "catalog.project_not_found") return null;
    throw error;
  }
}

/** Whether a catalog plugin can be reached from a partition: only when the partition enabled it; where there is no partition, never. */
export function pluginReachable(entry: { readonly project_plugin_id: string }, reachable: ReadonlySet<string> | null): boolean {
  return reachable !== null && reachable.has(entry.project_plugin_id);
}

/**
 * What the reach judgement knows of a plugin: its catalog entry. Anything else (a signed package, a test fixture) is not the catalog's to
 * judge: it runs only where it was installed.
 */
export function reachEntry(pluginId: string): PluginRegistration | undefined {
  return builtinPluginByManifestId(pluginId);
}

/**
 * The judgement of whether this project reaches the plugin behind a provider, by the same rule `projectActionAvailability` applies:
 * the project's enabled plugins are read once here, and each Manifest id is resolved to its catalog key (`reachEntry`) before asking.
 * `undefined` is "not this list's to judge" — a Runtime plugin (installed per partition, its grants are its own), where the caller keeps
 * the old rule. Returned once, so a caller outside the catalog's callback never holds its database open.
 */
export function projectPluginJudge(catalog: ReachCatalog, projectId: string): (pluginId: string) => boolean | undefined {
  const reachable = cachedProjectReachablePlugins(catalog, projectId);
  return pluginId => {
    const entry = reachEntry(pluginId);
    return entry ? pluginReachable(entry, reachable) : undefined;
  };
}

/** Bundled plugins use the existing project installation record; Runtime plugins enforce their own grants. */
export function projectActionAvailability(withCatalog: LocalWebCatalogRunner, homeDirectory: string) {
  const entryOf = (action: Pick<ActionView, "provider">) => action.provider.plugin_id ? reachEntry(action.provider.plugin_id) : undefined;
  const read = async (caller: ActionCallContext): Promise<ReadonlySet<string> | null> => {
    if (!caller.project_id) return null;
    return withCatalog({ homeDirectory }, catalog => cachedProjectReachablePlugins(catalog, caller.project_id!));
  };
  const state = (caller: ActionCallContext, action: Pick<ActionView, "provider">, entry: PluginRegistration | undefined, reachable: ReadonlySet<string> | null): ActionAvailability => {
    // Only Runtime stamps an installation id. A Home provider belongs to its trusted Home registration,
    // not to a project's shown-plugin list; a missing/deleted project is still a project caller.
    const homeRuntime = caller.project_id == null && action.provider.kind === "plugin"
      && !!action.provider.plugin_install_id && action.provider.project_id === undefined
      && entry !== undefined && (!("manifest" in entry) || !!entry.runtime);
    return !entry || homeRuntime || pluginReachable(entry, reachable) ? { available: true }
      : { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" };
  };
  const live = (caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability | Promise<ActionAvailability> => {
    const entry = entryOf(action);
    if (!entry) return { available: true };
    return read(caller).then(reachable => state(caller, action, entry, reachable));
  };
  return Object.assign(live, { snapshotForDiscovery: async (caller: ActionCallContext) => {
    // A later discovery can be the post-await withdrawal check of an aggregate. Never reuse its presentation directory here.
    const reachable = await read(caller);
    return (_caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability => state(caller, action, entryOf(action), reachable);
  } });
}

import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { availableProjectPluginIds, builtinPluginByManifestId } from "./plugin-registry.js";
import type { ActionAvailability, ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { installedPackageMembershipMap, type InstalledPackageMembership } from "./partition-installed-entries.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type ReachCatalog = Pick<MolisWorkProjectCatalog, "projectPluginMembership"> & {
  readonly disabledPartitionPlugins?: (partitionId: string) => readonly string[];
  readonly catalogDataStamp?: () => string | null;
  readonly homeDirectory?: string;
};

interface CachedReach {
  readonly stamp: string;
  readonly reachable: ReadonlySet<string> | null;
  readonly disabled: ReadonlySet<string>;
}

const projectReachCache = new WeakMap<object, Map<string, CachedReach>>();

/**
 * Live stamp of the catalog file, data and schema. Returns `null` when the catalog does not expose a live stamp (or is inside a
 * transaction), forcing a direct read.
 */
export function projectReachStamp(catalog: ReachCatalog): string | null {
  if (typeof catalog.catalogDataStamp !== "function") return null;
  return catalog.catalogDataStamp();
}

function readProjectReach(catalog: ReachCatalog, projectId: string): { readonly reachable: ReadonlySet<string> | null; readonly disabled: ReadonlySet<string> } {
  try {
    const membership = catalog.projectPluginMembership(projectId);
    const disabled = new Set(catalog.disabledPartitionPlugins?.(projectId) ?? []);
    const active = disabled.size ? membership.plugins.filter(id => !disabled.has(id)) : membership.plugins;
    const reachable = new Set(projectMembershipReach({ plugins: active }));
    for (const id of active) if (isPluginUuid(id)) reachable.add(id);
    return { reachable, disabled };
  }
  catch (error) {
    // Deleted or standalone projects have no catalog installation; never crash MCP discovery or grant access.
    if ((error as { code?: string })?.code === "catalog.project_not_found") return { reachable: null, disabled: new Set() };
    throw error;
  }
}

function cachedProjectReach(catalog: ReachCatalog, projectId: string): { readonly reachable: ReadonlySet<string> | null; readonly disabled: ReadonlySet<string> } {
  const before = projectReachStamp(catalog);
  if (before !== null) {
    const cached = projectReachCache.get(catalog)?.get(projectId);
    if (cached && cached.stamp === before) return cached;
  }
  const value = readProjectReach(catalog, projectId);
  if (before !== null && projectReachStamp(catalog) === before) {
    let entries = projectReachCache.get(catalog);
    if (!entries) projectReachCache.set(catalog, entries = new Map());
    entries.set(projectId, { stamp: before, ...value });
    while (entries.size > 64) entries.delete(entries.keys().next().value!);
  }
  return value;
}

/**
 * Reuses a project's computed reachable-plugin set while the catalog DB remains at the exact same live stamp. Any membership
 * write or external SQLite edit changes the stamp immediately before the cache is consulted.
 */
export function cachedProjectReachablePlugins(catalog: ReachCatalog, projectId: string): ReadonlySet<string> | null {
  return cachedProjectReach(catalog, projectId).reachable;
}

export function projectMembershipReach({ plugins }: ProjectPluginMembership): ReadonlySet<string> {
  return availableProjectPluginIds(plugins);
}

/**
 * The plugins a partition's actions and routes may reach right now (PG-013): the ones it enabled and what those embed. `null` where
 * there is no project record (a deleted project). The one list actions and routes share; it reads the catalog on every call, so adding
 * and taking out count at once.
 */
export function projectReachablePlugins(
  catalog: Pick<MolisWorkProjectCatalog, "projectPluginMembership"> & {
    readonly disabledPartitionPlugins?: (partitionId: string) => readonly string[];
  },
  projectId: string,
): ReadonlySet<string> | null {
  return readProjectReach(catalog, projectId).reachable;
}

/** Whether a catalog plugin can be reached from a partition: only when the partition enabled it; where there is no partition, never. */
export function pluginReachable(entry: { readonly project_plugin_id: string }, reachable: ReadonlySet<string> | null): boolean {
  return reachable !== null && reachable.has(entry.project_plugin_id);
}

/**
 * What the reach judgement knows of a plugin: its catalog entry. Anything else (a package, a test fixture) is not the catalog's to
 * judge: it runs only where it was installed.
 */
export function reachEntry(pluginId: string): BuiltinPluginEntry | undefined {
  return builtinPluginByManifestId(pluginId);
}

/**
 * The judgement of whether this project reaches the plugin behind a provider, by the same rule `projectActionAvailability` applies:
 * the project's enabled plugins are read once here, and each Manifest id is resolved to its catalog key (`reachEntry`) before asking.
 * `undefined` is "not this list's to judge" — a non-installed test fixture, where the caller keeps the old rule.
 * Returned once, so a caller outside the catalog's callback never holds its database open.
 */
export function projectPluginJudge(
  catalog: ReachCatalog,
  projectId: string,
  homeDirectory = catalog.homeDirectory,
): (pluginId: string) => boolean | undefined {
  const { reachable, disabled } = cachedProjectReach(catalog, projectId);
  let installed: ReadonlyMap<string, InstalledPackageMembership> | undefined;
  return pluginId => {
    const entry = reachEntry(pluginId);
    if (entry) return pluginReachable(entry, reachable);
    if (!isPluginUuid(pluginId)) return undefined;
    if (homeDirectory) {
      installed ??= installedPackageMembershipMap(homeDirectory);
      const pkg = installed.get(pluginId);
      if (pkg) {
        if (!pkg.available || reachable === null) return false;
        return reachable.has(pluginId) || (pkg.personalScope && !disabled.has(pluginId));
      }
    }
    return reachable !== null && reachable.has(pluginId) ? true : undefined;
  };
}

/**
 * Whether a `projectPluginJudge` refusal means "switched off in this project" (`actions.plugin_disabled`). An uninstalled or
 * Home-disabled package is not: its Runtime answers for it (its routes are gone, its calls refused), as before `P0-1`.
 */
export function switchedOffInProject(verdict: boolean | undefined, pluginId: string, homeDirectory: string | undefined): boolean {
  if (verdict !== false) return false;
  return reachEntry(pluginId) !== undefined || !homeDirectory || installedPackageMembershipMap(homeDirectory).get(pluginId)?.available !== false;
}

const DISABLED_IN_PROJECT: ActionAvailability = { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" };

/**
 * Unified project-level action availability for both built-in plugins and installed external packages (`P0-1 / host-01`):
 * delegates every built-in and UUID plugin check to `projectPluginJudge` so actions, routes, overview and sync share one truth.
 */
export function projectActionAvailability(withCatalog: LocalWebCatalogRunner, homeDirectory: string) {
  const readJudge = async (caller: ActionCallContext): Promise<((pluginId: string) => boolean | undefined) | null> => {
    if (!caller.project_id) return null;
    return withCatalog({ homeDirectory }, catalog => projectPluginJudge(catalog, caller.project_id!, homeDirectory));
  };
  const state = (
    caller: ActionCallContext,
    action: Pick<ActionView, "provider">,
    judge: ((pluginId: string) => boolean | undefined) | null,
  ): ActionAvailability => {
    const pluginId = action.provider.plugin_id;
    if (!pluginId) return { available: true };
    const entry = reachEntry(pluginId);
    if (caller.project_id == null) {
      // Only Runtime stamps an installation id. A Home provider belongs to its trusted Home registration,
      // not to a project's shown-plugin list; a missing/deleted project is still a project caller.
      const homeRuntime = action.provider.kind === "plugin"
        && !!action.provider.plugin_install_id && action.provider.project_id === undefined
        && entry !== undefined && !("manifest" in entry);
      if (entry) return homeRuntime ? { available: true } : DISABLED_IN_PROJECT;
      if (action.provider.project_id !== undefined && isPluginUuid(pluginId) && installedPackageMembershipMap(homeDirectory).get(pluginId)?.available === true) {
        return DISABLED_IN_PROJECT;
      }
      return { available: true };
    }
    if (!entry && !isPluginUuid(pluginId)) return { available: true };
    return switchedOffInProject(judge?.(pluginId), pluginId, homeDirectory) ? DISABLED_IN_PROJECT : { available: true };
  };
  const live = (caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability | Promise<ActionAvailability> => {
    const pluginId = action.provider.plugin_id;
    if (!pluginId) return { available: true };
    const entry = reachEntry(pluginId);
    if (!entry && !isPluginUuid(pluginId)) return { available: true };
    if (caller.project_id == null) return state(caller, action, null);
    return readJudge(caller).then(judge => state(caller, action, judge));
  };
  return Object.assign(live, { snapshotForDiscovery: async (caller: ActionCallContext) => {
    // A later discovery can be the post-await withdrawal check of an aggregate. Never reuse its presentation directory here.
    const judge = await readJudge(caller);
    return (_caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability => state(caller, action, judge);
  } });
}

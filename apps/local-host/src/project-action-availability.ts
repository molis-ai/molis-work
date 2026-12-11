import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionReachesPlugin, pluginReachDirectory, projectKeyOf, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { fixtureDeclarationsFor } from "./home-side.js";
import { isAvailableInstallState } from "./installed-release.js";
import type { ActionAvailability, ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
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
    const reachable = new Set(active);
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

/** Whether a catalog plugin can be reached from a partition: only when the partition enabled it; where there is no partition, never. */
export function pluginReachable(entry: { readonly project_plugin_id: string }, reachable: ReadonlySet<string> | null): boolean {
  return reachable !== null && reachable.has(entry.project_plugin_id);
}

type ReachState = "reachable" | "outside" | "unavailable" | undefined;

export function projectReachState(catalog: ReachCatalog, projectId: string, home = catalog.homeDirectory, directory?: ReadonlyMap<string, PluginDeclaration>) {
  const { reachable, disabled } = cachedProjectReach(catalog, projectId);
  const fixtures = new Set(fixtureDeclarationsFor(home, "project").map(entry => entry.definition.manifest.plugin_uuid));
  return (pluginId: string): ReachState => {
    if (!isPluginUuid(pluginId)) return undefined;
    directory ??= pluginReachDirectory(home);
    const entry = directory.get(pluginId);
    if (!entry) return reachable?.has(pluginId) || disabled.has(pluginId) ? "unavailable" : undefined;
    const key = projectKeyOf({ plugin_uuid: pluginId });
    if (disabled.has(key)) return "outside";
    if (entry.record && !isAvailableInstallState(entry.record)) return "unavailable";
    // R8, C-10: only Host-injected test fixtures outside the build catalog run without a catalog membership.
    const member = partitionReachesPlugin(key, entry.manifest, reachable, disabled, fixtures.has(pluginId) && key === pluginId);
    return member ? "reachable" : "outside";
  };
}

/** A missing installation has no project verdict. A withdrawn installation cannot be reached through a saved membership. */
export function projectPluginJudge(catalog: ReachCatalog, projectId: string, home = catalog.homeDirectory) {
  const judge = projectReachState(catalog, projectId, home);
  return (pluginId: string): boolean | undefined => {
    const state = judge(pluginId);
    return state === undefined ? undefined : state === "reachable";
  };
}

const DISABLED_IN_PROJECT: ActionAvailability = { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" };

/** Installation failures belong to the runtime. Only a project membership refusal is reported as a project switch. */
export function projectActionAvailability(withCatalog: LocalWebCatalogRunner, homeDirectory: string) {
  const projectPolicy = (projectId: string) => withCatalog({ homeDirectory }, catalog => {
    const judge = projectReachState(catalog, projectId, homeDirectory);
    return ({ provider }: Pick<ActionView, "provider">): ActionAvailability =>
      provider.plugin_id && judge(provider.plugin_id) === "outside" ? DISABLED_IN_PROJECT : { available: true };
  });
  const homePolicy = () => {
    let directory: ReadonlyMap<string, PluginDeclaration> | undefined;
    return ({ provider }: Pick<ActionView, "provider">): ActionAvailability => {
      if (!isPluginUuid(provider.plugin_id)) return { available: true };
      directory ??= pluginReachDirectory(homeDirectory);
      const entry = directory.get(provider.plugin_id);
      if (!entry) return { available: true };
      const homeProvider = provider.kind === "plugin" && !!provider.plugin_install_id && provider.project_id === undefined
        && entry.manifest?.runtime?.scope === "home";
      return homeProvider ? { available: true } : DISABLED_IN_PROJECT;
    };
  };
  const live = (caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability | Promise<ActionAvailability> => {
    if (!isPluginUuid(action.provider.plugin_id)) return { available: true };
    return caller.project_id == null ? homePolicy()(action) : projectPolicy(caller.project_id).then(judge => judge(action));
  };
  return Object.assign(live, { snapshotForDiscovery: async (caller: ActionCallContext) => {
    const judge = caller.project_id == null ? homePolicy() : await projectPolicy(caller.project_id);
    return (_caller: ActionCallContext, action: Pick<ActionView, "provider">) => judge(action);
  } });
}

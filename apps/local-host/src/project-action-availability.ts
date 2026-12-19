import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionReachesPlugin, pluginReachDirectory, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { fixtureDeclarationsFor } from "./home-side.js";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import type { ActionAvailability, ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type ReachCatalog = Pick<MolisWorkProjectCatalog, "projectPluginMembership"> & {
  readonly listPartitions?: MolisWorkProjectCatalog["listPartitions"];
  readonly disabledPartitionPlugins?: (partitionId: string) => readonly string[];
  readonly projectPluginRemovals?: MolisWorkProjectCatalog["projectPluginRemovals"];
  readonly catalogDataStamp?: () => string | null;
  readonly homeDirectory?: string;
};

interface ProjectMembership {
  readonly stored: { plugins: readonly string[]; disabled: readonly string[] };
  readonly members: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}

const projectReachCache = new WeakMap<object, Map<string, { stamp: string; value: ProjectMembership | null }>>();

/** Assembly, installed packages and action discovery use the same membership, only while its live catalog stamp agrees. */
export function projectMembership(catalog: ReachCatalog, projectId: string): ProjectMembership | null {
  const before = catalog.catalogDataStamp?.();
  const cached = projectReachCache.get(catalog)?.get(projectId);
  if (cached && cached.stamp === before) return cached.value;
  const value = readProjectMembership(catalog, projectId);
  // A catalog inside a transaction has no stamp and must always be read directly.
  if (before != null && catalog.catalogDataStamp?.() === before) {
    let entries = projectReachCache.get(catalog);
    if (!entries) projectReachCache.set(catalog, entries = new Map());
    entries.set(projectId, { stamp: before, value });
    while (entries.size > 64) entries.delete(entries.keys().next().value!);
  }
  return value;
}

function readProjectMembership(catalog: ReachCatalog, projectId: string): ProjectMembership | null {
  if (catalog.listPartitions && !catalog.listPartitions().some(row => row.project_id === projectId)) return null;
  try {
    const { plugins } = catalog.projectPluginMembership(projectId);
    const disabled = catalog.disabledPartitionPlugins?.(projectId) ?? [];
    const members = new Set(plugins);
    const removed = new Set(catalog.projectPluginRemovals?.(projectId).filter(id => !members.has(id)));
    return { stored: { plugins, disabled }, members, disabled: new Set(disabled), removed };
  } catch (error) {
    // Deleted or standalone projects have no catalog installation; never crash MCP discovery or grant access.
    if ((error as { code?: string })?.code === "catalog.project_not_found") return null;
    throw error;
  }
}

type ReachState = "reachable" | "outside" | "unavailable" | undefined;

export function projectReachState(catalog: ReachCatalog, projectId: string, home = catalog.homeDirectory, directory?: ReadonlyMap<string, PluginDeclaration>) {
  const membership = projectMembership(catalog, projectId);
  const reachable = membership?.members ?? null, disabled = membership?.disabled ?? new Set<string>();
  const fixtures = new Set(fixtureDeclarationsFor(home, "project").map(entry => entry.definition.manifest.plugin_uuid));
  return (pluginId: string): ReachState => {
    if (!isPluginUuid(pluginId)) return undefined;
    if (disabled.has(pluginId)) return "outside";
    directory ??= pluginReachDirectory(home);
    const entry = directory.get(pluginId);
    if (!entry) {
      // An old action cannot finish a write after removal, even if the installation disappeared too.
      if (membership?.removed.has(pluginId)) return "outside";
      if (fixtures.has(pluginId) && !PREINSTALLED_PACKAGES.has(pluginId)) return reachable && !disabled.has(pluginId) ? "reachable" : "outside";
      return reachable?.has(pluginId) ? "unavailable" : undefined;
    }
    if (!entry.manifest || entry.record && !isAvailableInstallState(entry.record)) return "unavailable";
    // R8, C-10: only Host-injected test fixtures outside the build catalog run without a catalog membership.
    const member = partitionReachesPlugin(pluginId, entry.manifest, reachable, disabled, fixtures.has(pluginId) && !PREINSTALLED_PACKAGES.has(pluginId) && !hasPackage(entry.record));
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

const DISABLED_IN_PROJECT: ActionAvailability = { available: false, code: "actions.plugin_disabled", reason: "Plugin disabled in this project", text_key: "common.error.plugin-disabled" };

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
      return directory.has(provider.plugin_id) ? DISABLED_IN_PROJECT : { available: true };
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

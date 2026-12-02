import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginId, ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.generated.js";
import { HOSTED_SURFACES, type HostSurface } from "./host-surface-list.js";
import type { HomePluginEntry } from "./home-plugins.js";
import { ARTIFACTS_PROJECT_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { platformSurface } from "@molis-ai/molis-work-ui-host";

// The platform's facts about the plugins this build ships, derived in this one place from the plugins' own registrations
// (W5-02 PR-B, PG-065 in specs/archive/repository-anti-corruption/privileges.md). scripts/generate-plugin-registry.mjs writes the list
// beside the shell's copy (apps/workbench/src/builtin-plugins.ts); the Host decides from this one, never from the workbench, and
// hands the shell what it needs to draw (S-08, S-15: the start list is one).

export { PLATFORM_PLUGIN_REGISTRATIONS };

/** A declaration the build ships: a catalog plugin's registration, or a platform part the runtime hosts (Shelf, 44B). */
export type ShippedPart = PluginRegistration | HostSurface;

/**
 * Everything this build ships that the runtime runs and whose declaration the platform reads (stores, upgrades, routes, words, owners,
 * observation, data export, project deletion): the plugin catalog and the platform parts the runtime hosts. The catalog alone is for what a
 * person chooses: membership, the market, the directory, enablement.
 */
export function shippedParts(): readonly ShippedPart[] {
  // Read at each use, not copied once: callers that extend the catalog list (tests add a probe plugin to it) are seen.
  return [...PLATFORM_PLUGIN_REGISTRATIONS, ...HOSTED_SURFACES];
}

/** The shipped part a project key names: a catalog plugin or a hosted platform part. */
export function shippedPartByProjectKey(key: string): ShippedPart | undefined {
  return shippedParts().find(entry => entry.project_plugin_id === key);
}

/** The shipped part a Manifest id names: a catalog plugin or a hosted platform part. */
export function shippedPartByManifestId(pluginId: string): ShippedPart | undefined {
  return shippedParts().find(entry => entry.manifest.plugin_uuid === pluginId);
}

/**
 * What makes a catalog unusable (W5-02-REG-02): two entries with one project key, Manifest id or position, a short id in
 * `workbench.clientUses` that names no entry, or a Manifest `dependencies` entry with `enable_with` that names no plugin of the catalog. scripts/generate-plugin-registry.mjs
 * refuses these in the plugins' sources; this holds the built list to the same, and the Host does not start on one. The platform's
 * own framed surfaces (`host-surfaces.ts`, 47-1 C) are held to it beside the plugins: no shared key, Manifest id or class prefix.
 */
export function catalogProblems(catalog: readonly (PluginRegistration | HostSurfaceRegistration)[]): string[] {
  const problems: string[] = [];
  const once = (what: string, values: readonly (string | number)[]) => {
    const seen = new Set<string | number>();
    for (const value of values) {
      if (seen.has(value)) problems.push(`two plugins have ${what} ${value}`);
      seen.add(value);
    }
  };
  once("the project key", catalog.map(entry => entry.project_plugin_id));
  once("the Manifest id", catalog.map(entry => entry.manifest.plugin_uuid));
  once("the catalog position", catalog.flatMap(entry => "catalog_order" in entry ? [entry.catalog_order] : []));
  const listed = new Set(catalog.map(entry => entry.project_plugin_id));
  for (const entry of catalog) {
    // The Artifact key is named for its gate (scripts/gates/artifacts-platform-ui.mjs), whichever surfaces the registration lists.
    if (entry.project_plugin_id === ARTIFACTS_PROJECT_PLUGIN_ID || platformSurface(entry.project_plugin_id)) problems.push(`${entry.project_plugin_id}: the project key belongs to the platform, not a Plugin`);
    if (!("catalog_order" in entry)) continue;
    // A catalog plugin runs once in each partition that enables it; only a hosted platform surface runs in the Home (batch 109-3).
    if (entry.manifest.runtime?.scope === "home" || "runtime" in entry && entry.runtime !== undefined) {
      problems.push(`${entry.project_plugin_id}: a catalog plugin runs in each partition, never in the Home (no runtime.scope, no registration runtime)`);
    }
    for (const id of entry.workbench.clientUses ?? []) if (!listed.has(id)) problems.push(`${entry.project_plugin_id} names ${id} in workbench.clientUses, which is not in the catalog`);
    // A built-in turns on only what this build ships with it: an `enable_with` dependency names a plugin of the catalog.
    for (const dependency of entry.manifest.dependencies ?? []) {
      if (dependency.enable_with && !catalog.some(other => other.manifest.plugin_uuid === dependency.plugin_uuid)) problems.push(`${entry.project_plugin_id} enables ${dependency.plugin_uuid} with it, which is not in the catalog`);
    }
  }
  // Extra class prefixes a plugin declares for its own rules (PG-070): they decide which rules leave the shared sheet, so one
  // must not equal or cover a plugin's id namespace or repeat another prefix; the platform's own prefixes are not a plugin's.
  const claimed = new Map<string, string>();
  for (const entry of catalog) {
    for (const prefix of entry.workbench.stylesheetPrefixes ?? []) {
      if (!/^[a-z][a-z0-9]*-$/u.test(prefix)) problems.push(`${entry.project_plugin_id}: stylesheet prefix ${prefix} is not a lowercase class prefix ending in -`);
      else if (PLATFORM_STYLE_PREFIXES.has(prefix)) problems.push(`${entry.project_plugin_id}: stylesheet prefix ${prefix} is the platform's`);
      else if ([...listed].some(id => id === prefix.slice(0, -1) || id.startsWith(prefix))) problems.push(`${entry.project_plugin_id}: stylesheet prefix ${prefix} repeats a plugin's id`);
      const owner = claimed.get(prefix);
      if (owner !== undefined) problems.push(owner === entry.project_plugin_id
        ? `${entry.project_plugin_id} lists stylesheet prefix ${prefix} twice`
        : `${owner} and ${entry.project_plugin_id} both claim stylesheet prefix ${prefix}`);
      else claimed.set(prefix, entry.project_plugin_id);
    }
  }
  return problems;
}

/** The platform's own class prefixes, which no plugin's extra prefix may take. */
const PLATFORM_STYLE_PREFIXES = new Set(["mw-", "pc-"]);

const CATALOG_PROBLEMS = catalogProblems(PLATFORM_PLUGIN_REGISTRATIONS);
if (CATALOG_PROBLEMS.length > 0) throw new Error(`Built-in plugin catalog: ${CATALOG_PROBLEMS.join("; ")}`);

const byManifestId = new Map<string, PluginRegistration>(), byProjectKey = new Map<ProjectPluginId, PluginRegistration>();
for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) {
  byManifestId.set(entry.manifest.plugin_uuid, entry);
  byProjectKey.set(entry.project_plugin_id, entry);
}

export function builtinPluginByManifestId(pluginId: string): PluginRegistration | undefined {
  return byManifestId.get(pluginId);
}

export function builtinPluginByProjectKey(projectKey: ProjectPluginId): PluginRegistration | undefined {
  return byProjectKey.get(projectKey);
}

/**
 * Every built-in plugin, in catalog order. Each is enabled per partition like any other (batch 108 removed the personal plugins that were
 * on everywhere); a partition shows what it enabled.
 */
export const BUILTIN_PLUGIN_IDS: readonly ProjectPluginId[] = PLATFORM_PLUGIN_REGISTRATIONS.map(entry => entry.project_plugin_id);

/**
 * The plugins whose actions and routes a project may reach: what it enabled and the plugins those declare embedded. No installation or
 * grant mutation.
 */
export function availableProjectPluginIds(
  shown: readonly string[], catalog: readonly PluginRegistration[] = PLATFORM_PLUGIN_REGISTRATIONS,
): ReadonlySet<string> {
  const builtin = catalog === PLATFORM_PLUGIN_REGISTRATIONS;
  const projectKeys = builtin ? byProjectKey : new Map(catalog.map(entry => [entry.project_plugin_id, entry]));
  const manifestIds = builtin ? byManifestId : new Map(catalog.map(entry => [entry.manifest.plugin_uuid, entry]));
  const available = new Set<string>();
  const pending = [...shown];
  while (pending.length) {
    const id = pending.pop()!;
    const entry = projectKeys.get(id);
    if (!entry || available.has(id)) continue;
    available.add(id);
    for (const dependency of entry.manifest.ui.embedded_plugins ?? []) {
      const embedded = manifestIds.get(dependency);
      if (embedded) pending.push(embedded.project_plugin_id);
    }
  }
  return available;
}

/** Whether a catalog entry runs in the Home: its Manifest says so (PG-011), and `catalogProblems` holds that to the registration's code. */
export const runsInHome = (entry: Pick<PluginRegistration, "manifest">): boolean => entry.manifest.runtime?.scope === "home";

/** Each hosted surface's Home definition as the owner-files checks read it (Shelf, 44B). */
export function homeDefinitionEntries(): { definition: PluginDefinition }[] {
  return HOSTED_SURFACES.flatMap(entry => entry.runtime ? [{ definition: entry.runtime.create() }] : []);
}

/** The Home Runtime's start list: each registration that runs there, under its project key, with what deleting a project clears of it. */
export function homePluginEntries(): HomePluginEntry[] {
  return HOSTED_SURFACES.flatMap(entry => entry.runtime ? [{ ...entry.runtime, scope: "home" as const, key: entry.project_plugin_id, manifest: entry.manifest,
    project_data: { owner_id: entry.project_plugin_id } }] : []);
}

/** A project instance a registration declares (PG-067): the factory the project supervisor starts. */
export interface ProjectRuntimeDeclaration {
  readonly key: ProjectPluginId;
  readonly create: () => PluginDefinition;
  readonly package_name: string;
  readonly factory_export: string;
}

/** Each project's built-in start list, in catalog order: every registration that declares a project instance. */
export function projectRuntimeDeclarations(): ProjectRuntimeDeclaration[] {
  return PLATFORM_PLUGIN_REGISTRATIONS.flatMap(entry => entry.project_runtime ? [{ ...entry.project_runtime, key: entry.project_plugin_id }] : []);
}

/**
 * Plugins that must come along, worked out from the Manifests. A Plugin with a **required** input port needs somebody in this
 * project able to publish that type; enabled on its own it could never be bound. Optional ports pull in nothing. The closure is
 * computed here because the Projects service applies companions one level deep: it enables what this returns, not what that in
 * turn needs.
 */
export function requiredCompanions(projectPluginId: ProjectPluginId, catalog: readonly PluginRegistration[] = PLATFORM_PLUGIN_REGISTRATIONS): ProjectPluginId[] {
  const producers = new Map<string, ProjectPluginId>();
  const manifestOf = (key: ProjectPluginId) => catalog === PLATFORM_PLUGIN_REGISTRATIONS ? builtinPluginByProjectKey(key)?.manifest : catalog.find(entry => entry.project_plugin_id === key)?.manifest;
  for (const entry of catalog) {
    for (const port of entry.manifest.ports?.outputs ?? []) {
      const key = `${port.artifact_type_id}@${port.schema_version}`;
      if (!producers.has(key)) producers.set(key, entry.project_plugin_id);
    }
  }
  const needed = new Set<ProjectPluginId>();
  const pending = [projectPluginId];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const manifest = manifestOf(current);
    if (manifest === undefined) continue;
    for (const port of manifest.ports?.inputs ?? []) {
      if (port.optional === true) continue;
      const producer = producers.get(`${port.artifact_type_id}@${port.schema_version}`);
      // A required port with no producer in this build is left alone: enabling an unrelated Plugin would not help.
      if (producer === undefined || producer === projectPluginId || needed.has(producer)) continue;
      needed.add(producer);
      pending.push(producer);
    }
  }
  return [...needed];
}

/**
 * The plugins a Manifest turns on with it (`dependencies` with `enable_with`, V9): the same declaration for every plugin, in place of the
 * registration's old hard-coded companions. Each names a plugin by its Manifest id; what this build does not ship is left out.
 */
export function enabledWith(projectPluginId: ProjectPluginId, catalog: readonly PluginRegistration[] = PLATFORM_PLUGIN_REGISTRATIONS,
  only: "all" | "required" = "all"): ProjectPluginId[] {
  const manifest = catalog.find(entry => entry.project_plugin_id === projectPluginId)?.manifest;
  return (manifest?.dependencies ?? []).flatMap(dependency => {
    if (!dependency.enable_with || (only === "required" && dependency.optional)) return [];
    const other = catalog.find(entry => entry.manifest.plugin_uuid === dependency.plugin_uuid);
    return other && other.project_plugin_id !== projectPluginId ? [other.project_plugin_id] : [];
  });
}

/** Look up an action definition from the generated built-in plugin registry without importing the plugin package. */
export function registeredHostAction<I = unknown, O = unknown>(capabilityId: string, version?: number): ActionDefinition<I, O> | undefined {
  for (const registration of PLATFORM_PLUGIN_REGISTRATIONS) {
    for (const action of registration.manifest.actions ?? []) {
      if (action.capability_id === capabilityId && (version === undefined || action.version === version)) {
        return action as ActionDefinition<I, O>;
      }
    }
  }
  return undefined;
}

/**
 * What a shipped plugin turns on with it (`all`) or cannot be left without (`required`): worked out once per plugin, since the catalog is the
 * build's and Projects asks for every member on each membership read.
 */
const companionsOf = { all: new Map<ProjectPluginId, ProjectPluginId[]>(), required: new Map<ProjectPluginId, ProjectPluginId[]>() };
function shippedCompanions(pluginId: ProjectPluginId, only: "all" | "required"): ProjectPluginId[] {
  let known = companionsOf[only].get(pluginId);
  if (!known) companionsOf[only].set(pluginId, known = [...new Set([...enabledWith(pluginId, PLATFORM_PLUGIN_REGISTRATIONS, only), ...requiredCompanions(pluginId)])]);
  return [...known];
}

/**
 * The registry Projects validates against, derived from what this build ships. Every partition, the personal space included, starts
 * with the plugins marked `default_enabled` (Schedule) and nothing else: there is no personal-space list of its own (decision 66, user
 * 2026-11-25, batch 108). The person enables the rest; a quick entry that needs one offers to enable it in one step.
 */
export const BUILTIN_PLUGIN_REGISTRY: ProjectPluginRegistry = {
  has: pluginId => BUILTIN_PLUGIN_IDS.includes(pluginId),
  initial: () => PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.default_enabled).map(entry => entry.project_plugin_id),
  companions: pluginId => shippedCompanions(pluginId, "all"),
  // Removing an optional companion leaves the plugin enabled (V10: Git may be removed alone; Coding then writes in one workspace).
  requires: pluginId => shippedCompanions(pluginId, "required"),
};

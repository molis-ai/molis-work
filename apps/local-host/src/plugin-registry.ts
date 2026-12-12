import type { ProjectPluginId, ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration, BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.generated.js";
import { SHELF_SURFACE, type HostSurface } from "./host-surface-list.js";
import { ARTIFACTS_PROJECT_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { defaultInitialProjectPluginIds } from "@molis-ai/molis-work-module-projects";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { activeReleaseProfile } from "./active-release-profile.js";
import { defaultProjectPluginUuids } from "./release-profile.js";
import { platformSurface } from "@molis-ai/molis-work-ui-host";

// The platform's facts about the plugins this build ships, derived in this one place from the plugins' own registrations
// (W5-02 PR-B, PG-065 in specs/archive/repository-anti-corruption/privileges.md). scripts/generate-plugin-registry.mjs writes the list
// beside the shell's copy (apps/workbench/src/builtin-plugins.ts); the Host decides from this one, never from the workbench, and
// hands the shell what it needs to draw (S-08, S-15: the start list is one).

export { PLATFORM_PLUGIN_REGISTRATIONS };

/** A declaration the build ships: a catalog plugin's registration, or the platform part the Host mounts (Shelf, 44B, 113-4). */
export type ShippedPart = BuiltinPluginEntry | HostSurface;

/**
 * Everything this build ships that runs and whose declaration the platform reads (stores, upgrades, routes, words, owners,
 * observation, data export, project deletion): the plugin catalog and Shelf, the platform part the Host mounts (`ShelfPart`). The catalog
 * alone is for what a person chooses: membership, the market, the directory, enablement.
 */
export function shippedParts(): readonly ShippedPart[] {
  // Read at each use, not copied once: callers that extend the catalog list (tests add a probe plugin to it) are seen.
  return [...PLATFORM_PLUGIN_REGISTRATIONS, SHELF_SURFACE];
}

/** The shipped part a Manifest id names: a catalog plugin or Shelf. */
export function shippedPartByManifestId(pluginId: string): ShippedPart | undefined {
  return shippedParts().find(entry => entry.manifest.plugin_uuid === pluginId);
}

/**
 * What makes a catalog unusable (W5-02-REG-02): two entries with one project key or Manifest id, or a Manifest
 * `dependencies` entry with `enable_with` that names no plugin of the catalog. scripts/generate-plugin-registry.mjs
 * refuses these in the plugins' sources; this holds the built list to the same, and the Host does not start on one. The platform's
 * own framed surfaces (`host-surfaces.ts`, 47-1 C) are passed beside the catalog via `hostSurfaces` and checked for no shared key or Manifest id.
 */
export function catalogProblems(
  catalog: readonly BuiltinPluginEntry[],
  hostSurfaces: readonly HostSurfaceRegistration[] = [],
): string[] {
  const problems: string[] = [];
  const all = [...catalog, ...hostSurfaces];
  const once = (what: string, values: readonly string[]) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) problems.push(`two plugins have ${what} ${value}`);
      seen.add(value);
    }
  };
  once("the project key", all.map(entry => entry.project_plugin_id));
  once("the Manifest id", all.map(entry => entry.manifest.plugin_uuid));
  for (const entry of all) {
    // The Artifact key is named for its gate (scripts/gates/artifacts-platform-ui.mjs), whichever surfaces the registration lists.
    if (entry.project_plugin_id === ARTIFACTS_PROJECT_PLUGIN_ID || platformSurface(entry.project_plugin_id)) problems.push(`${entry.project_plugin_id}: the project key belongs to the platform, not a Plugin`);
  }
  for (const entry of catalog) {
    // A catalog plugin runs once in each partition that enables it; nothing of the catalog runs in the Home (batch 109-3, 113-4).
    if (entry.manifest.runtime?.scope === "home") {
      problems.push(`${entry.project_plugin_id}: a catalog plugin runs in each partition, never in the Home (no runtime.scope)`);
    }
    // A built-in turns on only what this build ships with it: an `enable_with` dependency names a plugin of the catalog.
    for (const dependency of entry.manifest.dependencies ?? []) {
      if (dependency.enable_with && !catalog.some(other => other.manifest.plugin_uuid === dependency.plugin_uuid)) problems.push(`${entry.project_plugin_id} enables ${dependency.plugin_uuid} with it, which is not in the catalog`);
    }
  }
  return problems;
}

const CATALOG_PROBLEMS = catalogProblems(PLATFORM_PLUGIN_REGISTRATIONS);
if (CATALOG_PROBLEMS.length > 0) throw new Error(`Built-in plugin catalog: ${CATALOG_PROBLEMS.join("; ")}`);

const byManifestId = new Map(PLATFORM_PLUGIN_REGISTRATIONS.map(entry => [entry.manifest.plugin_uuid, entry]));

export function builtinPluginByManifestId(pluginId: string): BuiltinPluginEntry | undefined {
  return byManifestId.get(pluginId);
}

/** R8, C-10: only the build's own declaration supplies a bundled client or its human-facing route. */
export function buildRegistration(manifest: PluginManifest): BuiltinPluginEntry | undefined {
  const entry = builtinPluginByManifestId(manifest.plugin_uuid);
  return entry && (manifest === entry.manifest || pluginManifestDigest(manifest) === pluginManifestDigest(entry.manifest)) ? entry : undefined;
}

/** A workbench surface for a link. Membership, grants and action calls always use the Manifest UUID. */
export const pluginSurface = (manifest: PluginManifest): string => buildRegistration(manifest)?.project_plugin_id ?? manifest.plugin_uuid;

/**
 * Every built-in plugin, in catalog order. Each is enabled per partition like any other (batch 108 removed the personal plugins that were
 * on everywhere); a partition shows what it enabled.
 */
export const BUILTIN_PLUGIN_IDS: readonly ProjectPluginId[] = PLATFORM_PLUGIN_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);

/** A project instance a registration declares (PG-067): the factory the project supervisor starts. */
export interface ProjectRuntimeDeclaration {
  readonly manifest: PluginManifest;
  readonly create: () => PluginDefinition;
  readonly package_name: string;
  readonly factory_export: string;
}

/** Each project's built-in start list, in catalog order: every registration's project instance. */
export function projectRuntimeDeclarations(): ProjectRuntimeDeclaration[] {
  return PLATFORM_PLUGIN_REGISTRATIONS.map(entry => ({ manifest: entry.manifest,
    create: entry.create, package_name: entry.package_name, factory_export: entry.factory_export }));
}

/** The Projects registry reads membership and companion relationships from Manifest UUIDs. */
export type ProjectPluginDeclaration = { manifest: Pick<PluginManifest, "plugin_uuid" | "ports" | "dependencies"> };

/**
 * Plugins that must come along, worked out from the Manifests. A Plugin with a **required** input port needs somebody in this
 * project able to publish that type; enabled on its own it could never be bound. Optional ports pull in nothing. The closure is
 * computed here because the Projects service applies companions one level deep: it enables what this returns, not what that in
 * turn needs.
 */
export function requiredCompanions(projectPluginId: ProjectPluginId, catalog: readonly ProjectPluginDeclaration[] = PLATFORM_PLUGIN_REGISTRATIONS): ProjectPluginId[] {
  const producers = new Map<string, ProjectPluginId>();
  const manifests = new Map(catalog.map(entry => [entry.manifest.plugin_uuid, entry.manifest]));
  for (const entry of catalog) {
    for (const port of entry.manifest.ports?.outputs ?? []) {
      const key = `${port.artifact_type_id}@${port.schema_version}`;
      if (!producers.has(key)) producers.set(key, entry.manifest.plugin_uuid);
    }
  }
  const needed = new Set<ProjectPluginId>();
  const pending = [projectPluginId];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const manifest = manifests.get(current);
    if (manifest === undefined) continue;
    for (const port of manifest.ports?.inputs ?? []) {
      if (port.optional === true) continue;
      const producer = producers.get(`${port.artifact_type_id}@${port.schema_version}`);
      // A required port with no producer in the directory is left alone: enabling an unrelated Plugin would not help.
      if (producer === undefined || producer === projectPluginId || needed.has(producer)) continue;
      needed.add(producer);
      pending.push(producer);
    }
  }
  return [...needed];
}

/**
 * The plugins a Manifest turns on with it (`dependencies` with `enable_with`, V9): the same declaration for every plugin, in place of the
 * registration's old hard-coded companions. Each names a plugin by its Manifest id; absent plugins are left out.
 */
export function enabledWith(projectPluginId: ProjectPluginId, catalog: readonly ProjectPluginDeclaration[] = PLATFORM_PLUGIN_REGISTRATIONS,
  only: "all" | "required" = "all"): ProjectPluginId[] {
  const manifest = catalog.find(entry => entry.manifest.plugin_uuid === projectPluginId)?.manifest;
  return (manifest?.dependencies ?? []).flatMap(dependency => {
    if (!dependency.enable_with || (only === "required" && dependency.optional)) return [];
    const other = catalog.find(entry => entry.manifest.plugin_uuid === dependency.plugin_uuid);
    return other && other.manifest.plugin_uuid !== projectPluginId ? [other.manifest.plugin_uuid] : [];
  });
}

/** Required ports and explicit dependencies use the same catalog for every producer and consumer. */
export function projectCompanions(pluginId: string, catalog: readonly ProjectPluginDeclaration[], only: "all" | "required") {
  return [...new Set([...enabledWith(pluginId, catalog, only), ...requiredCompanions(pluginId, catalog)])];
}

/**
 * The registry Projects validates against, derived from what this build ships. Every partition, the personal space included, starts
 * with the active release profile's `defaultProjectPlugins` and nothing else: there is no personal-space
 * list of its own (decision 66, batch 108; preset data moved out of built-in registrations in batch 113 D-01). The person enables
 * the rest; a quick entry that needs one offers to enable it in one step.
 */
export const BUILTIN_PLUGIN_REGISTRY: ProjectPluginRegistry = {
  has: pluginId => BUILTIN_PLUGIN_IDS.includes(pluginId),
  initial: () => defaultInitialProjectPluginIds(PLATFORM_PLUGIN_REGISTRATIONS, defaultProjectPluginUuids(activeReleaseProfile())),
  companions: pluginId => projectCompanions(pluginId, PLATFORM_PLUGIN_REGISTRATIONS, "all"),
  // Removing an optional companion leaves the plugin enabled (V10: Git may be removed alone; Coding then writes in one workspace).
  requires: pluginId => projectCompanions(pluginId, PLATFORM_PLUGIN_REGISTRATIONS, "required"),
};

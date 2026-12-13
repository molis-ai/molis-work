import type { ProjectPluginId, ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration, PluginWorkbenchRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { readFileSync } from "node:fs";
import { SHELF_SURFACE, type HostSurface } from "./host-surface-list.js";
import { defaultInitialProjectPluginIds } from "@molis-ai/molis-work-module-projects";
import { freezeCatalogActions } from "@molis-ai/molis-work-kernel";
import { freezeCatalogManifest, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { activeReleaseProfile } from "./active-release-profile.js";
import { defaultProjectPluginUuids } from "./release-profile.js";
import { platformSurface } from "@molis-ai/molis-work-ui-host";

/** The build writes the declarations and assets beside the confined entrypoints. No plugin code runs to read them. */
export interface ProjectRuntimeDeclaration {
  readonly manifest: PluginManifest;
  readonly package_name: string;
  readonly localeDigests: Readonly<Record<string, string>>;
  readonly iconDataUris: Readonly<Record<string, string>>;
  readonly workbench?: Pick<PluginWorkbenchRegistration, "clientMounts"> & {
    readonly hasClient: boolean;
    readonly contributions: readonly Pick<PluginWorkbenchRegistration["contributions"][number], "descriptor">[];
  };
}

const catalog: readonly (ProjectRuntimeDeclaration & { readonly checkedSchemas: string })[] =
  JSON.parse(readFileSync(new URL("../dist/builtin-plugins/catalog.json", import.meta.url), "utf8"));
export const PLATFORM_PLUGIN_REGISTRATIONS: readonly ProjectRuntimeDeclaration[] = catalog.map(({ checkedSchemas, ...entry }) => {
  const { manifest } = entry;
  freezeCatalogManifest(manifest);
  if (manifest.actions) freezeCatalogActions(manifest.actions, checkedSchemas);
  return entry;
});

/** A declaration the build ships: a catalog plugin's registration, or the platform part the Host mounts (Shelf, 44B, 113-4). */
export type ShippedPart = ProjectRuntimeDeclaration | HostSurface;

/**
 * Everything this build ships that runs and whose declaration the platform reads (stores, upgrades, routes, words, owners,
 * observation, data export, project deletion): the plugin catalog and Shelf, the platform part the Host mounts (`ShelfPart`). The catalog
 * alone is for what a person chooses: membership, the market, the directory, enablement.
 */
export function shippedParts(): readonly ShippedPart[] {
  return [...PLATFORM_PLUGIN_REGISTRATIONS, SHELF_SURFACE];
}

/** The shipped part a Manifest id names: a catalog plugin or Shelf. */
export function shippedPartByManifestId(pluginId: string): ShippedPart | undefined {
  return shippedParts().find(entry => entry.manifest.plugin_uuid === pluginId);
}

/** Check all Manifest identities together, then verify the catalog's dependencies. */
export function catalogProblems(
  catalog: readonly { manifest: PluginManifest }[],
  hostSurfaces: readonly HostSurfaceRegistration[] = [],
): string[] {
  const problems: string[] = [];
  const all = [...catalog, ...hostSurfaces];
  const seen = new Set<string>();
  for (const { manifest: { plugin_uuid } } of all) {
    if (seen.has(plugin_uuid)) problems.push(`two plugins have the Manifest id ${plugin_uuid}`);
    seen.add(plugin_uuid);
    if (platformSurface(plugin_uuid)) problems.push(`${plugin_uuid}: the id belongs to the platform, not a Plugin`);
  }
  for (const entry of catalog) {
    // A built-in turns on only what this build ships with it: an `enable_with` dependency names a plugin of the catalog.
    for (const dependency of entry.manifest.dependencies ?? []) {
      if (dependency.enable_with && !catalog.some(other => other.manifest.plugin_uuid === dependency.plugin_uuid)) problems.push(`${entry.manifest.plugin_uuid} enables ${dependency.plugin_uuid} with it, which is not in the catalog`);
    }
  }
  return problems;
}

const CATALOG_PROBLEMS = catalogProblems(PLATFORM_PLUGIN_REGISTRATIONS);
if (CATALOG_PROBLEMS.length > 0) throw new Error(`Built-in plugin catalog: ${CATALOG_PROBLEMS.join("; ")}`);

const byManifestId = new Map(PLATFORM_PLUGIN_REGISTRATIONS.map(entry => [entry.manifest.plugin_uuid, entry]));

export function builtinPluginByManifestId(pluginId: string): ProjectRuntimeDeclaration | undefined {
  return byManifestId.get(pluginId);
}

/** R8, C-10: only the build's own declaration supplies a bundled client. */
export function buildRegistration(manifest: PluginManifest): ProjectRuntimeDeclaration | undefined {
  const entry = builtinPluginByManifestId(manifest.plugin_uuid);
  return entry && (manifest === entry.manifest || pluginManifestDigest(manifest) === pluginManifestDigest(entry.manifest)) ? entry : undefined;
}

/** All build-owned UUIDs, independent of partition membership. */
export const BUILTIN_PLUGIN_IDS: readonly ProjectPluginId[] = PLATFORM_PLUGIN_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);

export function projectRuntimeDeclarations(): readonly ProjectRuntimeDeclaration[] {
  return PLATFORM_PLUGIN_REGISTRATIONS;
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

import { pluginManifestDigest, type PluginActiveInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { directoryWordResolver, drawRegisteredText } from "./ui-text-provider.js";
import { pluginTextReader, projectDirectoryWords, type DirectoryWordSource, type PluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import type { BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { projectCompanions, type ProjectPluginDeclaration, PLATFORM_PLUGIN_REGISTRATIONS, builtinPluginByManifestId } from "./plugin-registry.js";
import { effectivePluginManifests, projectPluginCatalog } from "./effective-plugin-manifests.js";
import { isPersonalScopePackage } from "./installed-release.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surface-list.js";

/** What the directory reads of a Runtime's supervisor: which plugins it holds enabled, how each one is doing, and its Manifest. */
export interface DirectorySource {
  enabledPluginIds(): readonly string[];
  activeInstance?(pluginId: string): PluginActiveInstance | undefined;
  state(pluginId: string): { readonly status: string } | null;
  manifest(pluginId: string): (DirectoryWordSource & Pick<PluginManifest, "runtime">) | undefined;
  icons?(pluginId: string): Readonly<Record<string, string>> | undefined;
}

/**
 * The plugins one Runtime runs, as the shell reads them (W5-06 余项 2): the declarations of each enabled plugin's Manifest. A
 * plugin the person turned off, one that was uninstalled or whose consent was withdrawn (not enabled), and one the Runtime
 * refuses to run (blocked) are not in it; one that failed to start still is, because its place in the project stays until it is
 * restarted. Read per page, so the next read after any of those has no entry for it.
 *
 * The build's own Manifest keeps its existing project key (S-75). Every plugin's marks come from its
 * declarations and the installed plugins that can supply its ports, including ones not running here.
 * A platform part the Runtime hosts (Shelf, 44B PR2b) is not in it: the shell frames it from its own surface list in every project.
 */
export function runningPluginDirectory(source: DirectorySource, home?: string): PluginDirectoryEntry[] {
  const runningEntries = source.enabledPluginIds().flatMap(pluginId => {
    const state = source.state(pluginId), running = source.activeInstance?.(pluginId)?.source?.();
    const producer = running?.manifest.plugin_uuid === pluginId ? running : null;
    const manifest = producer ? producer.manifest : source.manifest(pluginId);
    if (!manifest || !state || state.status === "blocked" || hostedPart(manifest)) return [];
    const builtin = buildRegistration(manifest);
    return [{ manifest, producer, builtin, id: builtin?.project_plugin_id ?? manifest.plugin_uuid }];
  });
  const catalog = new Map(projectPluginCatalog(home).map(entry => [entry.manifest.plugin_uuid, entry]));
  for (const { manifest, builtin, id } of runningEntries) {
    // R8, C-10: an unrelated Manifest cannot take the build-owned UUID's project key or relationships.
    if (builtin || !builtinPluginByManifestId(manifest.plugin_uuid)) catalog.set(manifest.plugin_uuid, { manifest, project_plugin_id: id });
  }
  const declarations = [...catalog.values()];
  return runningEntries.map(({ manifest, producer, builtin, id }) => ({
    id, plugin_id: manifest.plugin_uuid, chosen: builtin !== undefined, ...pluginDirectoryMarks(id, manifest, declarations),
    ...projectDirectoryWords(manifest, directoryWordResolver(producer ? pluginTextReader(producer.activation) : null), source.icons?.(manifest.plugin_uuid)),
  }));
}

/** The build's registration for this Manifest: its UUID, and the build's own Manifest; another Manifest that takes the UUID is not the built-in. */
function buildRegistration(manifest: DirectoryWordSource): BuiltinPluginEntry | undefined {
  const registration = builtinPluginByManifestId(manifest.plugin_uuid);
  return registration && (registration.manifest === manifest
    || pluginManifestDigest(registration.manifest) === pluginManifestDigest(manifest as PluginManifest)) ? registration : undefined;
}

function hostedPart(manifest: { readonly plugin_uuid: string }): boolean {
  return HOST_SURFACE_REGISTRATIONS.some(surface => surface.manifest.plugin_uuid === manifest.plugin_uuid);
}

export function pluginDirectoryMarks(id: string, manifest: Pick<PluginManifest, "runtime">, catalog: readonly ProjectPluginDeclaration[]): Pick<PluginDirectoryEntry, "home" | "companions" | "requires"> {
  const companions = projectCompanions(id, catalog, "all");
  return { ...(isPersonalScopePackage(manifest) ? { home: true as const } : {}),
    ...(companions.length ? { companions, requires: projectCompanions(id, catalog, "required") } : {}) };
}

/**
 * The built-ins as the market lists them, with the same marks as a running one: the directory a page is drawn with ends with these, so
 * a built-in no Runtime here runs stays one to add, and the shell reads what it adds along or locks from the Host, never from its own copy.
 */
export function builtinMarketDirectory(home?: string): PluginDirectoryEntry[] {
  const catalog = projectPluginCatalog(home);
  return PLATFORM_PLUGIN_REGISTRATIONS.map(entry => ({ id: entry.project_plugin_id, plugin_id: entry.manifest.plugin_uuid,
    chosen: true, ...pluginDirectoryMarks(entry.project_plugin_id, entry.manifest, catalog), ...drawRegisteredText(entry.manifest, resolve => projectDirectoryWords(entry.manifest, resolve)) }));
}

/** The partition's current declarations, including installed plugins that have no bundle in the shell. */
export function effectivePageDirectory(projectId: string, home?: string): PluginDirectoryEntry[] {
  return effectivePluginManifests(projectId, home).filter(manifest => !hostedPart(manifest)).map(manifest => {
    const builtin = buildRegistration(manifest);
    const words = builtin ? drawRegisteredText(builtin.manifest, resolve => projectDirectoryWords(manifest, resolve)) : projectDirectoryWords(manifest);
    return { id: builtin?.project_plugin_id ?? manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, chosen: !!builtin,
      ...(isPersonalScopePackage(manifest) ? { home: true as const } : {}), ...words };
  });
}

/** The directory a Home's pages read (the project list's as well as each project's): the shipped market directory. */
export function pagePluginDirectory(home?: string): PluginDirectoryEntry[] {
  return builtinMarketDirectory(home);
}

/** Several Runtimes' entries as one directory: a plugin that runs in more than one is listed once, by its first. */
export function mergePluginDirectories(...parts: readonly PluginDirectory[]): PluginDirectoryEntry[] {
  const seen = new Set<string>();
  return parts.flat().filter(entry => !seen.has(entry.id) && (seen.add(entry.id), true));
}

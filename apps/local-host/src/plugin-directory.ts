import type { SpacePlugin, SpacePlugins } from "@molis-ai/molis-work-service-agent-host";
import { listConnectorConnectionViews, supportsAccountSource } from "@molis-ai/molis-work-service-connectors";
import { type PluginActiveInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { declarationText, directoryWordResolver, platformSurfaceText } from "./ui-text-provider.js";
import { pluginNameWords, pluginTextReader, projectDirectoryWords, type DirectoryWordSource, type PluginDirectory, type PluginDirectoryEntry, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { projectCompanions, type ProjectPluginDeclaration } from "./plugin-registry.js";
import { effectiveManifestText, effectivePluginManifests, homeInstallationDirectory, installedPluginDeclarations, installedProjectPlugins, partitionReachesPlugin, projectPluginCatalog, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { activationMatchesInstallation, installedManifestMatches } from "./installed-stage-identity.js";
import { isAvailableInstallState, isPersonalScopePackage } from "./installed-release.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";
import { installedDeclaration } from "./plugin-package-store.js";
import { preinstalledRow } from "./preinstalled-packages.js";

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
 * Every plugin's marks come from its
 * declarations and the installed plugins that can supply its ports, including ones not running here. Its words are the running
 * release's, else its installation's package's, the same for every plugin; an installation's entry is its installed Manifest's.
 * A platform part the Runtime hosts (Shelf, 44B PR2b) is not in it: the shell frames it from its own surface list in every project.
 */
export function runningPluginDirectory(source: DirectorySource, home?: string): PluginDirectoryEntry[] {
  const installations = new Map(installedProjectPlugins(home).map(entry => [entry.plugin_id, entry]));
  const runningEntries = source.enabledPluginIds().flatMap(pluginId => {
    const state = source.state(pluginId), running = source.activeInstance?.(pluginId)?.source?.();
    if (!state || state.status === "blocked" || (running && running.manifest.plugin_uuid !== pluginId)) return [];
    const installation = installations.get(pluginId);
    const producer = running ?? null;
    if (installation?.record && (producer ? !activationMatchesInstallation(installation.record, producer) : state.status === "running")) return [];
    const manifest = producer ? producer.manifest : installation?.record ? installation.manifest : source.manifest(pluginId);
    if (!manifest || manifest.plugin_uuid !== pluginId || hostedPart(manifest)) return [];
    const row = installation?.record ?? (!home ? preinstalledRow(pluginId) : undefined);
    if (installation && (!installation.manifest || !row || !installedManifestMatches(row, manifest as PluginManifest))) return [];
    return [{ manifest, producer, installation }];
  });
  const catalog = new Map<string, ProjectPluginDeclaration>([...installations].flatMap(([id, entry]) => entry.manifest ? [[id, { manifest: entry.manifest }] as const] : []));
  for (const { manifest } of runningEntries) catalog.set(manifest.plugin_uuid, { manifest });
  const declarations = [...catalog.values()];
  return runningEntries.map(({ manifest, producer, installation }) => {
    const reader = (producer && pluginTextReader(producer.activation)) ?? (installation ? declarationText(installation, home) : null);
    return { plugin_id: manifest.plugin_uuid, ...pluginDirectoryMarks(manifest.plugin_uuid, manifest, declarations),
      ...projectDirectoryWords(manifest, directoryWordResolver(reader), source.icons?.(manifest.plugin_uuid)) };
  });
}

function hostedPart(manifest: { readonly plugin_uuid: string }): boolean {
  return HOST_SURFACE_REGISTRATIONS.some(surface => surface.manifest.plugin_uuid === manifest.plugin_uuid);
}

export function pluginDirectoryMarks(id: string, manifest: Pick<PluginManifest, "runtime">, catalog: readonly ProjectPluginDeclaration[]): Pick<PluginDirectoryEntry, "home" | "companions" | "requires"> {
  const companions = projectCompanions(id, catalog, "all");
  return { ...(isPersonalScopePackage(manifest) ? { home: true as const } : {}),
    ...(companions.length ? { companions, requires: projectCompanions(id, catalog, "required") } : {}) };
}

/** The effective partition declarations as a page's directory: the live release's words, else its installation's package's. */
export function effectivePageDirectory(projectId: string | undefined, home?: string): PluginDirectoryEntry[] {
  // One read of the Home's installations for the page: an installation's own declaration takes its package's words through the row it
  // already holds; any other Manifest (a live release) its own.
  const installations = new Map(installedProjectPlugins(home).map(entry => [entry.plugin_id, entry]));
  return effectivePluginManifests(projectId, home).filter(manifest => !hostedPart(manifest)).map(manifest => {
    const installation = installations.get(manifest.plugin_uuid);
    const reader = installation?.manifest === manifest ? declarationText(installation, home) : effectiveManifestText(manifest, home);
    return { plugin_id: manifest.plugin_uuid,
      ...(isPersonalScopePackage(manifest) ? { home: true as const } : {}), ...projectDirectoryWords(manifest, directoryWordResolver(reader)) };
  });
}

/**
 * What a model is told about the plugins of a space: the name the person sees and the one-line summary its author wrote (no plugin is named
 * here). Only plugins with a page of their own: a connector or a Skill package is found through what it offers. Being on is the space's
 * own switch, not whether the plugin runs now: one that is starting, or failed to start, is still on and is never said to be addable.
 */
export function spacePlugins(projectId: string, home: string): SpacePlugins {
  const listed = (manifest: PluginManifest, reader: PluginTextReader | null): readonly SpacePlugin[] => !hostedPart(manifest) && manifest.ui.views?.length && manifest.summary
    ? [{ plugin_id: manifest.plugin_uuid, name: pluginNameWords(manifest, directoryWordResolver(reader)).name, summary: manifest.summary }] : [];
  const reach = readPartitionReachSync(home, projectId), in_use: SpacePlugin[] = [], can_be_added: SpacePlugin[] = [], seen = new Set<string>();
  if (!reach || reach.recycled) return { in_use, can_be_added };
  for (const entry of installedProjectPlugins(home)) {
    const { plugin_id, manifest, record } = entry;
    if (!manifest || !record || !isAvailableInstallState(record)) continue;
    seen.add(plugin_id);
    (partitionReachesPlugin(plugin_id, manifest, reach.reachable, reach.disabled) ? in_use : can_be_added).push(...listed(manifest, declarationText(entry, home)));
  }
  // One registered live without an installation, as a plugin under development is, has no row in the list above.
  for (const manifest of effectivePluginManifests(projectId, home)) if (!seen.has(manifest.plugin_uuid)) in_use.push(...listed(manifest, effectiveManifestText(manifest, home)));
  return { in_use, can_be_added };
}

/**
 * The directory a Home's pages read (the project list's as well as each project's) and the market lists: every plugin the Home has
 * installed, preinstalled or installed by a person alike, with the same marks, and words from its installation's package. The release's
 * plugins come first in the order its list gives them, then the rest by when they were installed (129-6 ③, within the recorded design
 * 「对所有插件一样」). One that was uninstalled is not listed. With no Home, the release's plugins as their rows will be.
 */
export function pagePluginDirectory(home?: string): PluginDirectoryEntry[] {
  const catalog = projectPluginCatalog(home);
  const declared = installedPluginDeclarations(home);
  return declared
    .filter((entry): entry is PluginDeclaration & { manifest: PluginManifest } => entry.source === "installed" && !!entry.manifest
      && !hostedPart(entry.manifest) && entry.record?.state !== "uninstalled")
    .map(entry => ({ plugin_id: entry.plugin_id, ...pluginDirectoryMarks(entry.plugin_id, entry.manifest, catalog),
      ...projectDirectoryWords(entry.manifest, directoryWordResolver(declarationText(entry, home))) }));
}

/**
 * Looks up the declaration and words of a plugin whose data is still here: a library can outlive the running plugin, so both are read together
 * without starting it, from the package its installation runs (a platform part's from its own files). None when no package of an
 * installation declares that UUID.
 */
export function keptPluginDeclarations(home: string): (pluginId: string) => { readonly manifest: PluginManifest; readonly text: PluginTextReader | null } | undefined {
  const installations = homeInstallationDirectory(home);
  return pluginId => {
    const entry = installations.get(pluginId);
    if (!entry?.manifest) return undefined;
    if (entry.source === "platform") return { manifest: entry.manifest, text: platformSurfaceText(entry.manifest) };
    const release = entry.record && installedDeclaration(entry.record, { home });
    return release && { manifest: release.manifest, text: release.localePacks };
  };
}

/** Several Runtimes' entries as one directory: a plugin that runs in more than one is listed once, by its first. */
export function mergePluginDirectories(...parts: readonly PluginDirectory[]): PluginDirectoryEntry[] {
  const seen = new Set<string>();
  return parts.flat().filter(entry => !seen.has(entry.plugin_id) && (seen.add(entry.plugin_id), true));
}

/**
 * The services the person has a working account of, by service id. Only accounts an action can use: a service connected through MCP or its
 * command line is reached there, not by its plugin.
 */
export function connectedAccountServices(home: string): ReadonlySet<string> {
  return new Set(listConnectorConnectionViews(home).flatMap(row => supportsAccountSource(row) && row.enabled && row.state === "connected" ? [row.service_id] : []));
}

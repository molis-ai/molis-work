import { type PluginActiveInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { directoryWordResolver, drawRegisteredText, registeredBuiltinText } from "./ui-text-provider.js";
import { pluginTextReader, projectDirectoryWords, type DirectoryWordSource, type PluginDirectory, type PluginDirectoryEntry, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { projectCompanions, type ProjectPluginDeclaration, PLATFORM_PLUGIN_REGISTRATIONS, buildRegistration } from "./plugin-registry.js";
import { effectiveManifestText, effectivePluginManifests, homeInstallationDirectory, installedProjectPlugins } from "./effective-plugin-manifests.js";
import { activationMatchesInstallation } from "./installed-stage-identity.js";
import { isPersonalScopePackage } from "./installed-release.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surface-list.js";
import { PluginPackageStore } from "./plugin-package-store.js";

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
 * declarations and the installed plugins that can supply its ports, including ones not running here.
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
    const builtin = installation?.source === "builtin" ? buildRegistration(manifest as PluginManifest) : undefined;
    if (installation && (!installation.manifest || installation.source === "builtin" && !builtin)) return [];
    return [{ manifest, producer, builtin }];
  });
  const catalog = new Map<string, ProjectPluginDeclaration>([...installations].flatMap(([id, entry]) => entry.manifest ? [[id, { manifest: entry.manifest }] as const] : []));
  for (const { manifest } of runningEntries) catalog.set(manifest.plugin_uuid, { manifest });
  const declarations = [...catalog.values()];
  const packages = home ? new PluginPackageStore(home) : undefined;
  return runningEntries.map(({ manifest, producer, builtin }) => {
    const record = installations.get(manifest.plugin_uuid)?.record;
    const reader = (producer && pluginTextReader(producer.activation)) ?? (builtin ? registeredBuiltinText(builtin.manifest)
      : record && packages?.installedDeclaration(record)?.localePacks);
    return { plugin_id: manifest.plugin_uuid, ...pluginDirectoryMarks(manifest.plugin_uuid, manifest, declarations),
      ...projectDirectoryWords(manifest, directoryWordResolver(reader ?? null), source.icons?.(manifest.plugin_uuid)) };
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

/**
 * The built-ins as the market lists them, with the same marks as a running one: the directory a page is drawn with ends with these, so
 * a built-in no Runtime here runs stays one to add, and the shell reads what it adds along or locks from the Host, never from its own copy.
 */
export function builtinMarketDirectory(home?: string): PluginDirectoryEntry[] {
  const installed = installedProjectPlugins(home);
  const catalog = installed.flatMap(({ manifest }) => manifest ? [{ manifest }] : []);
  const bundled = new Set(installed.filter(entry => entry.source === "builtin").map(entry => entry.plugin_id));
  return PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => bundled.has(entry.manifest.plugin_uuid)).map(entry => ({ plugin_id: entry.manifest.plugin_uuid,
    ...pluginDirectoryMarks(entry.manifest.plugin_uuid, entry.manifest, catalog), ...drawRegisteredText(entry.manifest, resolve => projectDirectoryWords(entry.manifest, resolve)) }));
}

/** The partition's current declarations, including installed plugins that have no bundle in the shell. */
export function effectivePageDirectory(projectId: string | undefined, home?: string): PluginDirectoryEntry[] {
  const installations = new Map(installedProjectPlugins(home).map(entry => [entry.plugin_id, entry]));
  const packages = home ? new PluginPackageStore(home) : undefined;
  return effectivePluginManifests(projectId, home).filter(manifest => !hostedPart(manifest)).map(manifest => {
    const builtin = buildRegistration(manifest);
    const record = installations.get(manifest.plugin_uuid)?.record;
    const reader = effectiveManifestText(manifest)
      ?? (builtin ? registeredBuiltinText(builtin.manifest) : record && packages?.installedDeclaration(record)?.localePacks)
      ?? null;
    const words = builtin
      ? drawRegisteredText(builtin.manifest, resolve => projectDirectoryWords(manifest, resolve))
      : projectDirectoryWords(manifest, directoryWordResolver(reader));
    return { plugin_id: manifest.plugin_uuid,
      ...(isPersonalScopePackage(manifest) ? { home: true as const } : {}), ...words };
  });
}

/** The directory a Home's pages read (the project list's as well as each project's): shipped and installed plugins alike. */
export function pagePluginDirectory(home?: string): PluginDirectoryEntry[] {
  const builtins = builtinMarketDirectory(home);
  if (!home) return builtins;
  const installed = installedProjectPlugins(home);
  const catalog = installed.flatMap(({ manifest }) => manifest ? [{ manifest }] : []);
  const packages = new PluginPackageStore(home);
  const seen = new Set(builtins.map(entry => entry.plugin_id));
  const external: PluginDirectoryEntry[] = [];
  for (const entry of installed) {
    if (entry.source === "builtin" || !entry.manifest || seen.has(entry.plugin_id) || hostedPart(entry.manifest)) continue;
    if (entry.record?.state === "uninstalled") continue;
    const reader = entry.record ? packages.installedDeclaration(entry.record)?.localePacks ?? null : null;
    external.push({
      plugin_id: entry.plugin_id,
      ...pluginDirectoryMarks(entry.plugin_id, entry.manifest, catalog),
      ...projectDirectoryWords(entry.manifest, directoryWordResolver(reader)),
    });
  }
  return [...builtins, ...external];
}

/**
 * Looks up the declaration and words of a plugin whose data is still here: a library can outlive the running plugin, so both are read together
 * without starting it. None when neither the build nor a kept package declares that UUID.
 */
export function keptPluginDeclarations(home: string): (pluginId: string) => { readonly manifest: PluginManifest; readonly text: PluginTextReader | null } | undefined {
  const installations = homeInstallationDirectory(home), packages = new PluginPackageStore(home);
  return pluginId => {
    const entry = installations.get(pluginId);
    const release = entry?.source === "installed" && entry.record && entry.manifest ? packages.installedDeclaration(entry.record) : undefined;
    const manifest = entry?.source === "builtin" ? entry.manifest : release?.manifest;
    return manifest && { manifest, text: release?.localePacks ?? registeredBuiltinText(manifest) };
  };
}

/** Several Runtimes' entries as one directory: a plugin that runs in more than one is listed once, by its first. */
export function mergePluginDirectories(...parts: readonly PluginDirectory[]): PluginDirectoryEntry[] {
  const seen = new Set<string>();
  return parts.flat().filter(entry => !seen.has(entry.plugin_id) && (seen.add(entry.plugin_id), true));
}

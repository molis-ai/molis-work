import type { ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readInstalledManifest, readPluginRuntimeRecords, resolveActionProviderId, type PluginRuntime, type PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surface-list.js";
import { pluginChanged } from "./plugin-manifest-changes.js";
import { isPersonalScopePackage } from "./installed-release.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { readPartitionReachSync } from "./partition-plugin-reach.js";
import { BUILTIN_PLUGIN_REGISTRY, projectCompanions, shippedParts, shippedPartByManifestId, type ProjectPluginDeclaration } from "./plugin-registry.js";

export { onPluginChanged, pluginChanged } from "./plugin-manifest-changes.js";

/** One assembly's declarations. A known but inactive plugin shadows its install-time declaration. */
export interface PluginManifestView {
  effectiveManifests(): readonly PluginManifest[];
  knownPluginIds(): readonly string[];
  providerId?(pluginId: string): string | undefined;
  alive(): boolean;
  readonly project_id?: string | null;
}

const views = new Map<PluginManifestView, { projectId?: string | null; home?: string }>();
export function watchPluginManifests(view: PluginManifestView, projectId = view.project_id, home?: string): () => void {
  views.set(view, { projectId, home: home && resolveHomeDirectory(home) });
  pluginChanged(home);
  return () => { if (views.delete(view)) pluginChanged(home); };
}

/** Install inventory includes disabled and unreadable installations for status/diagnostic reads. */
export interface PluginDeclaration {
  readonly plugin_id: string;
  readonly manifest?: PluginManifest;
  readonly record?: Pick<PluginInstanceRecord, "install_id" | "state">;
  readonly source: "builtin" | "installed";
}

// A held read-only connection is replaced on a SQLite data/schema change. The package fallback
// stays live so a repaired or removed file can never be vouched for by an old cache entry.
const storedDeclarations = new WeakMap<object, ReadonlyArray<{ record: PluginInstanceRecord; manifest: PluginManifest | null }>>();

function readPluginDeclarations(home: string | undefined, selection: "effective" | "installed" | "reach"): Map<string, PluginDeclaration> {
  const entries = new Map<string, PluginDeclaration>(shippedParts().map(({ manifest }) =>
    [manifest.plugin_uuid, { plugin_id: manifest.plugin_uuid, manifest, source: "builtin" }]));
  if (home) withReadOnlyHomePluginStore(home, db => {
    const packages = new PluginPackageStore(home);
    let stored = storedDeclarations.get(db);
    if (!stored) {
      stored = readPluginRuntimeRecords(db)
        .map(record => ({ record, manifest: record.state === "uninstalled" ? null : readInstalledManifest(db, record) }));
      storedDeclarations.set(db, stored);
    }
    for (const { record, manifest: storedManifest } of stored) {
      if (selection === "effective" && record.state !== "installed" && record.state !== "running") {
        entries.delete(record.plugin_id);
        continue;
      }
      if (record.state === "uninstalled" && selection !== "reach") continue;
      const shipped = entries.get(record.plugin_id);
      const manifest = storedManifest ?? packages.installedManifest(record) ?? shipped?.manifest;
      entries.set(record.plugin_id, { plugin_id: record.plugin_id, manifest, record: { install_id: record.install_id, state: record.state }, source: shipped?.source ?? "installed" });
    }
  });
  return entries;
}

export function installedPluginDeclarations(home?: string): PluginDeclaration[] {
  return [...readPluginDeclarations(home, "installed").values()];
}

/** A reach snapshot retains withdrawn records so a stale partition membership cannot revive them. */
export function pluginReachDirectory(home?: string): ReadonlyMap<string, PluginDeclaration> {
  const entries = readPluginDeclarations(home, "reach");
  for (const surface of HOST_SURFACE_REGISTRATIONS) entries.delete(surface.manifest.plugin_uuid);
  return entries;
}

/** The partition switch wins over both explicit membership and a personal-space declaration. */
export function partitionReachesPlugin(key: string, manifest: Pick<PluginManifest, "runtime"> | undefined,
  reachable: ReadonlySet<string> | null, disabled: ReadonlySet<string>, fixture = false): boolean {
  return reachable !== null && !disabled.has(key) && (reachable.has(key) || isPersonalScopePackage(manifest) || fixture);
}

/**
 * P1. With a partition, local declarations take precedence over shared ones. With a Home, installed
 * packages are readable even before a runtime opens. Reading never starts a plugin or grants access.
 */
export function effectivePluginManifests(projectId?: string | null, home = scopedMolisWorkHome()): PluginManifest[] {
  const homeKey = home && resolveHomeDirectory(home);
  const local: PluginManifestView[] = [], shared: PluginManifestView[] = [];
  for (const [view, owner] of views) {
    if (owner.home !== homeKey) continue;
    if (!view.alive()) { views.delete(view); continue; }
    if (projectId === undefined || (projectId !== null && owner.projectId === projectId)) local.push(view);
    else if (owner.projectId == null) shared.push(view);
  }
  const reach = home && projectId ? readPartitionReachSync(home, projectId) : undefined;
  const unscoped = !home || !projectId || (reach === undefined && everyShippedPluginWithoutCatalog(home));
  const declarations = new Map<string, PluginManifest>();
  const include = (manifest: PluginManifest, source: PluginDeclaration["source"]) => {
    if (home && projectId === null) return manifest.runtime?.scope === "home";
    // R8, directory data: a bare Home without a partition catalog still has the build's declarations. Its scoped runtime supplies active installations below.
    if (reach === undefined) return unscoped || source === "builtin";
    return !!reach && partitionReachesPlugin(projectKeyOf(manifest), manifest, reach.reachable, reach.disabled);
  };
  for (const { manifest, source } of readPluginDeclarations(home, "effective").values()) {
    if (manifest && include(manifest, source)) declarations.set(manifest.plugin_uuid, manifest);
  }
  for (const scope of [shared, local]) {
    for (const view of scope) for (const id of view.knownPluginIds()) declarations.delete(id);
    for (const view of scope) for (const manifest of view.effectiveManifests()) declarations.set(manifest.plugin_uuid, manifest);
  }
  return [...declarations.values()].filter(manifest => !reach?.disabled.has(projectKeyOf(manifest)));
}

/** The existing Projects/display key at the edge of the UUID directory (P1b owns the key contract). */
export const projectKeyOf = (manifest: Pick<PluginManifest, "plugin_uuid">): string =>
  shippedPartByManifestId(manifest.plugin_uuid)?.project_plugin_id ?? manifest.plugin_uuid;

/** Local installation status includes a package whose declaration is unavailable for enablement. */
export function installedProjectPlugins(home?: string) {
  return installedPluginDeclarations(home).flatMap(({ plugin_id, manifest }) =>
    HOST_SURFACE_REGISTRATIONS.some(part => part.manifest.plugin_uuid === plugin_id) ? []
      : [{ project_plugin_id: projectKeyOf({ plugin_uuid: plugin_id }), manifest }]);
}

export function projectPluginCatalog(home?: string): ProjectPluginDeclaration[] {
  return installedProjectPlugins(home).flatMap(({ project_plugin_id, manifest }) => manifest ? [{ project_plugin_id, manifest }] : []);
}

export function homeProjectPlugins(home: string): ProjectPluginRegistry {
  return {
    has: id => projectPluginCatalog(home).some(entry => entry.project_plugin_id === id),
    initial: BUILTIN_PLUGIN_REGISTRY.initial,
    companions: id => projectCompanions(id, projectPluginCatalog(home), "all"),
    requires: id => projectCompanions(id, projectPluginCatalog(home), "required"),
  };
}

export function supervisedPluginManifests(supervisor: PluginSupervisor, runtime: PluginRuntime, alive: () => boolean): PluginManifestView {
  return {
    alive,
    providerId: pluginId => {
      const install = supervisor.installation(pluginId);
      return install ? resolveActionProviderId(runtime.get(install.install_id)) : undefined;
    },
    effectiveManifests: () => {
      const enabled = supervisor.enabledPluginIds();
      if (!enabled.length) return [];
      // S-81: another partition can uninstall the shared record while this instance still holds a contribution.
      const installed = new Set(runtime.list().filter(record => record.state !== "uninstalled").map(record => record.plugin_id));
      return enabled.flatMap(pluginId => {
        const manifest = supervisor.manifest(pluginId);
        return manifest && installed.has(pluginId) && supervisor.contribution(pluginId) ? [manifest] : [];
      });
    },
    knownPluginIds: () => supervisor.states().map(state => state.plugin_id),
  };
}

import type { ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { isInstalledPackage } from "./installed-plugin-common.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { BUILTIN_PLUGIN_REGISTRY, builtinPluginByManifestId } from "./plugin-registry.js";

/**
 * What a partition may enable (`partition_plugins`): the build's plugins, and the signed packages the Home's one install table holds (batch
 * 109-3), each by its Manifest id. A signed package enables with it what its verified Manifest marks `enable_with` (V9), the build's under
 * their catalog key and another installed package under its own id; what is not there is left out, as for a built-in.
 */
export function homeProjectPlugins(homeDirectory: string): ProjectPluginRegistry {
  const installed = (pluginId: string): PluginManifest | undefined => {
    if (BUILTIN_PLUGIN_REGISTRY.has(pluginId) || builtinPluginByManifestId(pluginId)) return undefined;
    return withReadOnlyHomePluginStore(homeDirectory, db => {
      const record = readPluginRuntimeRecords(db).find(item => item.plugin_id === pluginId && item.state !== "uninstalled" && isInstalledPackage(item));
      return record ? new PluginPackageStore(homeDirectory).installedManifest(record) : undefined;
    }) ?? undefined;
  };
  const enabledWith = (pluginId: string, only: "all" | "required") => (installed(pluginId)?.dependencies ?? []).flatMap(dependency => {
    if (!dependency.enable_with || dependency.plugin_uuid === pluginId || (only === "required" && dependency.optional)) return [];
    const builtin = builtinPluginByManifestId(dependency.plugin_uuid);
    if (builtin) return [builtin.project_plugin_id];
    return installed(dependency.plugin_uuid) ? [dependency.plugin_uuid] : [];
  });
  return {
    has: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) || installed(pluginId) !== undefined,
    initial: projectId => BUILTIN_PLUGIN_REGISTRY.initial?.(projectId) ?? [],
    companions: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) ? BUILTIN_PLUGIN_REGISTRY.companions(pluginId) : enabledWith(pluginId, "all"),
    // An optional companion may be removed alone (V10); only what a member cannot work without takes it along.
    requires: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) ? (BUILTIN_PLUGIN_REGISTRY.requires?.(pluginId) ?? []) : enabledWith(pluginId, "required"),
  };
}

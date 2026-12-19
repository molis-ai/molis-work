import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import type { PluginDirectoryEntry, UnavailablePluginStage } from "./workbench-renderer.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";

const recoveryWords = () => ({ name: uiText.text("workbench.immersive-shell.plugin"), ui: { views: [{ view_id: "recovery", slot: "stage" as const, title: uiText.text("workbench.immersive-shell.plugin") }] } });

/** A damaged install keeps its surface key. If its Manifest cannot be verified, only the Host's recovery card is placed there. */
export function installedRepairStage({ record, manifest }: { record: PluginInstanceRecord; manifest?: PluginManifest },
  scope: SurfaceInstallationRef["scope"], prefix: string): { directory: PluginDirectoryEntry; unavailable: UnavailablePluginStage } | undefined {
  if (manifest && !manifest.ui.views?.some(view => view.slot === "stage")) return;
  const pluginId = record.plugin_id;
  if (record.package_source === "release") {
    const words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
    return {
      directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
      unavailable: { scope, surface: pluginId, label: words.name, reason: uiText.text("workbench.installed.error.reinstall-app"),
        plugin_id: pluginId, code: "plugin.package_invalid", restart: null },
    };
  }
  const { install_id, installation_generation, manifest_digest } = record;
  const words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
  return {
    directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
    unavailable: {
      scope, surface: pluginId, label: words.name, reason: uiText.text("workbench.unavailable-plugin-stage.package-damaged"),
      packageRepair: { plugin_id: pluginId, target: { install_id, installation_generation, manifest_digest },
        needsFile: !manifest, uninstallHref: prefix + "/settings/plugins?installation=" + encodeURIComponent(install_id) },
    },
  };
}

/**
 * A member whose package the release no longer ships (129-6 ②, `plugin.package_withdrawn`) keeps its surface key too: the project page says it
 * is unavailable and why, with the same card as any plugin that cannot open, and no way to start it (its data stays until the person
 * uninstalls it in the settings). Named as a damaged one is: by the Manifest its row keeps when that can be read, else 「插件」.
 */
export function installedWithdrawnStage(record: PluginInstanceRecord, manifest: PluginManifest | undefined, scope: SurfaceInstallationRef["scope"],
  reason: string): { directory: PluginDirectoryEntry; unavailable: UnavailablePluginStage } | undefined {
  if (manifest && !manifest.ui.views?.some(view => view.slot === "stage")) return;
  const pluginId = record.plugin_id, words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
  return {
    directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
    unavailable: { scope, surface: pluginId, label: words.name, reason, plugin_id: pluginId, code: "plugin.package_withdrawn", restart: null },
  };
}

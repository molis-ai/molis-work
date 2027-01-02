import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { agreedToHere } from "./installed-release.js";
import { homePermissionServiceFor, unagreedPluginPermissions } from "./permission-host.js";
import { libraryOf, stepsOf, tableLeft } from "./plugin-rows.js";

// What the shell may have to say of a version that took the installed one's place, where the plugin is opened (batch 114-4). Told from the records alone:
// which rows or permissions it is about, the shell reads as the person.

/** Rows that the installed version copies stand in this space's old tables, and are not all known to have come along. */
function leftBehind(home: string, { plugin_id: plugin_uuid, install_id }: PluginInstanceRecord, manifest: PluginManifest, projectId: string): boolean {
  if (!stepsOf(manifest).length) return false;
  try { return tableLeft(libraryOf(home, projectId, { plugin_uuid, install_id }), manifest) !== undefined; } catch { return false; }
}

/** Rows of the version before may not have come along in this space, or nobody here has agreed to what this one asks for besides. */
export function versionStaysOpen(home: string | undefined, pluginId: string, projectId: string | null | undefined): boolean {
  const { record, manifest } = (home === undefined || !projectId ? undefined : homeInstallationDirectory(home).get(pluginId)) ?? {};
  if (!record || !manifest || record.state === "uninstalled") return false;
  return record.went_back !== "is" && leftBehind(home!, record, manifest, projectId!)
    || agreedToHere(record) && unagreedPluginPermissions(homePermissionServiceFor(home!), manifest, projectId!).length > 0;
}

/** Where the installed version does not start: the very installation from which the person can go back to the one before. */
export function wayBackFrom(home: string | undefined, pluginId: string): { readonly goes_back: { readonly plugin_id: string; readonly target: PluginUninstallTarget } } | Record<string, never> {
  const record = home === undefined ? undefined : homeInstallationDirectory(home).get(pluginId)?.record;
  if (!record?.previous || record.went_back === "is" || record.state === "uninstalled") return {};
  const { install_id, installation_generation, manifest_digest } = record;
  return { goes_back: { plugin_id: pluginId, target: { install_id, installation_generation, manifest_digest } } };
}

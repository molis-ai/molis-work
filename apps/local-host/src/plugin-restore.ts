import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { parsePluginPackage, pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageFiles } from "@molis-ai/molis-work-plugin-sdk";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { hasPackage, isPendingUninstall, sameInstalledRelease } from "./installed-release.js";
import { installedPageRelease } from "./installed-stage-identity.js";
import type { PluginRestoreInput } from "./plugin-install-action-schema.js";
import { PREINSTALLED_LIST, preinstalledFile, preinstalledPackageOf, preinstalledRelease, type PreinstalledDeclaration } from "./preinstalled-packages.js";
import { manifestWordResolver } from "./ui-text-provider.js";

function completed(record: PluginInstanceRecord | null): record is PluginInstanceRecord {
  return !!record && record.install_id === record.plugin_id && record.state === "uninstalled" && record.execution === "sandbox"
    && record.package_source === "release" && hasPackage(record) && !isPendingUninstall(record);
}

// Explicit recovery reads even the optional files. A missing or damaged one changes the digest.
// Nothing supplied by the browser or stored in the Home can replace an application file.
function intact(entry: PreinstalledDeclaration): boolean {
  try {
    const files = [...codePackageFiles(entry.manifest).paths].flatMap(path => {
      const bytes = preinstalledFile(entry, path);
      return bytes ? [{ path, content_base64: bytes.toString("base64") }] : [];
    });
    const { payload } = parsePluginPackage({ payload: { manifest: entry.manifest, files } });
    return pluginPackageDigest(payload) === entry.package_digest;
  } catch { return false; }
}

export function restorablePlugins(records: readonly PluginInstanceRecord[], locale?: string): RestorablePlugin[] {
  const removed = new Map(records.filter(completed).map(record => [record.plugin_id, record]));
  return PREINSTALLED_LIST.flatMap(entry => {
    const record = removed.get(entry.plugin_uuid);
    if (!record) return [];
    const { manifest, package_digest } = entry;
    const { name } = projectDirectoryWords(manifest, manifestWordResolver(preinstalledRelease(entry).packaged.localePacks ?? null, locale));
    return [{ plugin_id: record.plugin_id, target: installedPageRelease(record), package_digest, name,
      runtime_scope: manifest.runtime?.scope === "home" ? "home" : "project", data_kept: record.retain_private_data, damaged: !intact(entry) }];
  });
}

/** The old digest may belong to a previous release. The new digest must be the running application's. */
export function restoreRelease(input: PluginRestoreInput, record: PluginInstanceRecord | null) {
  const entry = preinstalledPackageOf(input.plugin_id, input.package_digest);
  if (!entry || !completed(record) || record.plugin_id !== input.plugin_id || !sameInstalledRelease(input.target, record))
    throw new ActionError("actions.provider_changed", "Uninstalled plugin or release changed", { text_key: "workbench.installed.error.changed" });
  if (!intact(entry)) throw pluginErrors.package_invalid("Damaged application package", { key: "workbench.installed.error.reinstall-app" });
  return preinstalledRelease(entry);
}

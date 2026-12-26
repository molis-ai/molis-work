import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstallDependency } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { offeredCapabilities } from "@molis-ai/molis-work-plugin-runtime";
import { type ManifestTextResolver, pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { effectivePluginManifests, installedProjectPlugins } from "./effective-plugin-manifests.js";
import type { PluginRequirementPreview } from "./plugin-install-service.js";
import { requiredCompanions } from "./plugin-registry.js";
import { readPartitionPluginMembershipSet } from "./project-plugin-state.js";
import { declarationText, directoryWordResolver } from "./ui-text-provider.js";

/** Read only. A plugin name is display text, never a key for choosing what the person can turn on. */
export async function installDependencies(
  home: string, manifest: PluginManifest, project: string, requires: readonly PluginRequirementPreview[],
  resolve: ManifestTextResolver | undefined, locale?: string,
): Promise<PluginInstallDependency[]> {
  if (!manifest.dependencies?.length && !requires.length && !manifest.ports?.inputs.some(port => !port.optional)) return [];
  const known = installedProjectPlugins(home).flatMap(entry => entry.manifest && entry.plugin_id !== manifest.plugin_uuid
    ? [{ ...entry, manifest: entry.manifest, offers: offeredCapabilities(entry.manifest) }] : []);
  const on = new Set(effectivePluginManifests(project, home).map(row => row.plugin_uuid));
  const membership = await readPartitionPluginMembershipSet(home, project);
  const here = membership.state === "known" ? membership.value : undefined;
  // Same transitive input providers as project membership, including when a package joins a second space.
  const ports = new Set(requiredCompanions(manifest.plugin_uuid, [...known, { manifest }]));
  const statusFor = (id: string, together: boolean) => {
    if (on.has(id)) return "ready";
    return together && here && !here.members.has(manifest.plugin_uuid) && !here.members.has(id) && !here.disabled.has(id) ? "included" : "off";
  };
  const rows: PluginInstallDependency[] = [];
  const add = (entry: typeof known[number] | undefined, reason: string, optional: boolean, status: PluginInstallDependency["status"]) => {
    if (!entry) {
      rows.push({ reason, optional, status });
      return;
    }
    const name = projectDirectoryWords(entry.manifest, directoryWordResolver(declarationText(entry, home), locale)).name;
    rows.push({ plugin_id: entry.plugin_id, name, reason, optional, status });
  };
  for (const dependency of manifest.dependencies ?? []) {
    const id = dependency.plugin_uuid, entry = known.find(item => item.plugin_id === id);
    const requiredByPort = ports.delete(id);
    add(entry, resolveManifestText(pluginTextOwner(manifest), dependency.reason, dependency.reason_text, resolve), !requiredByPort && !!dependency.optional,
      entry ? statusFor(id, requiredByPort || !!dependency.enable_with) : "missing");
  }
  for (const id of ports) add(known.find(item => item.plugin_id === id), "", false, statusFor(id, true));
  for (const need of requires) {
    const providers = known.filter(item => item.offers.has(need.capability_id));
    const provider = providers.find(item => on.has(item.plugin_id)) ?? (need.satisfied ? undefined : providers[0]);
    if (provider) {
      const index = rows.findIndex(row => row.plugin_id === provider.plugin_id);
      const declared = rows[index];
      if (declared) {
        // An optional capability that comes with a companion needs no separate action. Required ones are checked before membership changes.
        if (need.optional && declared.status === "included") continue;
        rows[index] = {
          ...declared,
          optional: declared.optional && need.optional,
          status: !need.optional && !need.satisfied ? "off" : declared.status,
          reason: declared.reason === need.reason ? declared.reason : [declared.reason, need.reason].join(" "),
        };
        continue;
      }
    }
    add(provider, need.reason, need.optional, need.satisfied ? "ready" : provider ? "off" : "missing");
  }
  return rows;
}

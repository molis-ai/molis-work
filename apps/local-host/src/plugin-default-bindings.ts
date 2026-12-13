import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentKind, PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { consentStands, consentSubject } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginPlatform } from "./plugin-platform.js";

/**
 * Bind what the running plugins' Manifests declare as defaults (BL-087, W4-03): each input port's `default_source` and each
 * plugin's default input group. Only where nothing was previously chosen: a port that already reads another plugin's output or a
 * fixed 成果 version the person gave it keeps what it reads (installing a default would also drop that fixed version), and a
 * plugin whose group was selected keeps it. A default whose source is not running here (in this platform or another instance of the same
 * partition), has no such output, or offers another type is left unbound, as the person would find it; the source's instance joining the
 * partition binds it then.
 *
 * Apply an agreed default to its declared source UUID and port (S-76). Revocation removes an automatic binding.
 * The person's own port choice and an already selected input group keep their existing behavior.
 */
export function bindDeclaredDefaults(platform: PluginPlatform, projectId: string, actorId: string): void {
  if (!platform.supervisor.enabledPluginIds().some(id => {
    const ports = platform.supervisor.manifest(id)?.ports;
    return ports?.inputs.length || ports?.input_groups?.length;
  })) return;
  const rows = new Map<string, readonly PluginConsentRecord[]>();
  const agreed = (manifest: PluginManifest, kind: PluginConsentKind, subject: string): boolean => {
    if (!rows.has(manifest.plugin_uuid)) rows.set(manifest.plugin_uuid, platform.consents?.consents(manifest.plugin_uuid) ?? []);
    return consentStands(rows.get(manifest.plugin_uuid)!, kind, subject);
  };
  // A running plugin or a platform producer can supply the declared output.
  const sourceOf = (pluginId: string) => {
    const system = systemOutputSource(pluginId);
    if (system) return { outputs: system.outputs };
    // A plugin of this platform, or one another instance of the same partition runs (`PartitionPeers`).
    const manifest = platform.wiring.sourceManifest(pluginId);
    return manifest ? { outputs: manifest.ports?.outputs ?? [] } : undefined;
  };
  const wiring = (target: PluginManifest, port: string, source: { plugin_id: string; port: string }): boolean => {
    const available = sourceOf(source.plugin_id);
    return available !== undefined && agreed(target, "default_wiring", consentSubject.defaultWiring(port, source));
  };
  for (const target of platform.wiring.view().plugins) {
    const manifest = platform.supervisor.manifest(target.plugin_id);
    if (!manifest) continue;
    for (const input of manifest.ports?.inputs ?? []) {
      const current = target.ports.find(port => port.port === input.port);
      // A source that runs nowhere here now takes its default off (S-78); its plugin's start in this platform or another instance of the
      // partition binds it again (`PartitionPeers`: each plugin's activation has the others bind their defaults again).
      if (current?.origin === "default" && current.source && !wiring(manifest, input.port, { plugin_id: current.source.source_plugin_id, port: current.source.source_port })) {
        platform.wiring.unbind(target.plugin_id, input.port);
        continue;
      }
      const source = input.default_source;
      if (!source || !wiring(manifest, input.port, source)) continue;
      const output = sourceOf(source.plugin_id)?.outputs.find(port => port.port === source.port);
      if (!output || portTypeKey(output.artifact_type_id, output.schema_version) !== portTypeKey(input.artifact_type_id, input.schema_version)) continue;
      if (current?.source || current?.artifact) continue;
      platform.wiring.bind({ project_id: projectId, actor_id: actorId, target_plugin_id: target.plugin_id, target_port: input.port,
        source_plugin_id: source.plugin_id, source_port: source.port, origin: "default" });
    }
    const group = manifest.ports?.input_groups?.find(candidate => candidate.default === true);
    if (group && agreed(manifest, "default_group", consentSubject.defaultGroup(group.group_id)) && platform.wiring.selectedGroup(target.plugin_id) === undefined) {
      platform.wiring.selectInputGroup(target.plugin_id, group.group_id);
    }
  }
  platform.wiring.evaluateAll();
}

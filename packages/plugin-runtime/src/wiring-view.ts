import {
  portTypeKey,
  requiredPorts,
  type PluginInputPortView,
  type PluginInputSourceCandidate,
  type PluginWiringRepository,
  type PluginWiringView,
} from "@molis-ai/molis-work-contracts/platform/plugin";

import type { SystemOutputSource } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import type { PluginHostLifecycle } from "./lifecycle.js";
import type { PluginArtifactReaderPort, PluginWiringPeers } from "./wiring.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { resolvePortInput } from "./wiring-input.js";

/** Every enabled plugin's output port that offers this type, except the consumer's own. */
function candidatesFor(
  input: { projectId: string; lifecycle: PluginHostLifecycle; repository: PluginWiringRepository; systemSources?: readonly SystemOutputSource[]; peers?: PluginWiringPeers },
  artifactTypeId: string,
  schemaVersion: number,
  excludePluginId: string,
): PluginInputSourceCandidate[] {
  const wanted = portTypeKey(artifactTypeId, schemaVersion);
  const candidates: PluginInputSourceCandidate[] = [];
  // The platform's producers offer their outputs to every project, before the running plugins' (never listed among plugins).
  const sources = [...(input.systemSources ?? []).map(source => ({ pluginId: source.plugin_id, name: source.name, outputs: source.outputs })),
    ...input.lifecycle.enabledPluginIds().map(pluginId => {
      const manifest = input.lifecycle.manifest(pluginId);
      return { pluginId, name: manifest?.name ?? pluginId, outputs: manifest?.ports?.outputs ?? [] };
    }),
    // The plugins the partition's other instances run, as sources alike.
    ...(input.peers?.enabledPluginIds() ?? []).filter(pluginId => !input.lifecycle.manifest(pluginId)).map(pluginId => {
      const manifest = input.peers!.manifest(pluginId);
      return { pluginId, name: manifest?.name ?? pluginId, outputs: manifest?.ports?.outputs ?? [] };
    })];
  for (const { pluginId, name, outputs } of sources) {
    if (pluginId === excludePluginId) continue;
    for (const output of outputs) {
      if (portTypeKey(output.artifact_type_id, output.schema_version) !== wanted) continue;
      const record = input.repository.getOutput(input.projectId, pluginId, output.port);
      candidates.push({
        source_plugin_id: pluginId,
        source_port: output.port,
        title: `${name} · ${output.port}`,
        availability: record === null || record.version_uuid === null
          ? "waiting"
          : record.invalidated_reason !== null
            ? "unavailable"
            : "ready",
      });
    }
  }
  return candidates;
}

/** What each enabled consumer's input ports are given right now: another plugin's output, a fixed 成果 version, or nothing. */
export function buildWiringView(input: {
  projectId: string;
  lifecycle: PluginHostLifecycle;
  repository: PluginWiringRepository;
  artifacts: PluginArtifactReaderPort;
  selectedGroup(pluginId: string): string | undefined;
  systemSources?: readonly SystemOutputSource[];
  peers?: PluginWiringPeers;
}): PluginWiringView {
  const { projectId, lifecycle, repository } = input;
  const plugins = lifecycle.enabledPluginIds()
    .map((pluginId) => {
      const manifest = lifecycle.manifest(pluginId);
      if (!manifest) return null;
      const inputs = manifest.ports?.inputs ?? [];
      const selected = input.selectedGroup(pluginId);
      const required = new Set(requiredPorts(manifest.ports, selected));
      const ports: PluginInputPortView[] = inputs.map((port) => {
        const candidates = candidatesFor(input, port.artifact_type_id, port.schema_version, pluginId);
        const optional = port.optional === true || !required.has(port.port);
        const fixed = repository.getArtifactBinding(projectId, pluginId, port.port);
        const resolved = resolvePortInput({ projectId, manifest, port: port.port, repository, artifacts: input.artifacts, systemSources: input.systemSources });
        const reason = resolved.reason?.text_key ? tryUiText(resolved.reason.text_key) : resolved.reason?.message;
        if (fixed) {
          const readable = resolved.record !== null;
          return {
            port: port.port, artifact_type_id: port.artifact_type_id, schema_version: port.schema_version, optional,
            state: readable ? "selected" : "unavailable", origin: "user",
            artifact: { version_uuid: fixed.version_uuid },
            ...(reason !== undefined ? { reason } : {}), candidates,
          };
        }
        const binding = repository.getBinding(projectId, pluginId, port.port);
        const output = binding
          ? repository.getOutput(projectId, binding.source_plugin_id, binding.source_port)
          : null;
        const state: PluginInputPortView["state"] = binding === null
          ? (candidates.length > 1 ? "ambiguous" : "missing")
          : output === null || output.version_uuid === null
            ? "missing"
            : output.invalidated_reason !== null || resolved.record === null
              ? "unavailable"
              : "selected";
        return {
          port: port.port,
          artifact_type_id: port.artifact_type_id,
          schema_version: port.schema_version,
          optional,
          state,
          ...(binding
            ? {
              origin: binding.origin,
              source: {
                source_plugin_id: binding.source_plugin_id,
                source_port: binding.source_port,
              },
            }
            : {}),
          ...(reason !== undefined ? { reason } : {}),
          candidates,
        };
      });
      return {
        plugin_id: pluginId,
        title: manifest.name,
        enabled: true,
        ports,
        groups: (manifest.ports?.input_groups ?? [])
          .map((group) => ({ group_id: group.group_id, title: group.title })),
        ...(selected === undefined ? {} : { selected_group: selected }),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  return { project_id: projectId, plugins };
}

import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PluginWiringError, portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isOwnerKeptVersion, type ArtifactPluginInput } from "@molis-ai/molis-work-module-artifacts";
import type { PluginPlatform } from "./plugin-platform.js";
import { bindDeclaredDefaults } from "./plugin-default-bindings.js";

/** The enabled plugins' input ports that take this version's type, and what each reads now (artifact-positioning, 2026-10-04). */
export function artifactPluginInputs(platforms: readonly PluginPlatform[], artifact: ArtifactVersionRecord): ArtifactPluginInput[] {
  // A version its owner keeps has no content a port could hand over yet (`consumptionIssue` refuses it the same way).
  if (platforms.length === 0 || isOwnerKeptVersion(artifact)) return [];
  const wanted = portTypeKey(artifact.artifact_type_id, artifact.schema_version);
  const views = platforms.map(platform => ({ platform, view: platform.wiring.view() }));
  const title = (pluginId: string) => {
    for (const { platform, view } of views) {
      const found = view.plugins.find(plugin => plugin.plugin_id === pluginId)?.title ?? platform.supervisor.manifest(pluginId)?.name;
      if (found) return found;
    }
    return pluginId;
  };
  return views.flatMap(({ view }) => view.plugins.flatMap(plugin =>
    plugin.ports.filter(port => portTypeKey(port.artifact_type_id, port.schema_version) === wanted).map(port => ({
      plugin_id: plugin.plugin_id, plugin_title: plugin.title, port: port.port,
      source: port.artifact ? (port.artifact.version_uuid === artifact.version_uuid ? "this" as const : "another-version" as const)
        : port.source ? "plugin" as const : "none" as const,
      source_title: port.source ? title(port.source.source_plugin_id) : null,
    }))));
}

/**
 * Give one input port this version, or put back its former source: the port is cleared and the Host's default wiring
 * fills it again, as when the plugins were first set up. Other ports keep what they read. Putting back applies only while
 * the port still reads this version; otherwise nothing changes and the caller gets the ports as they are. The consumer is
 * re-evaluated whenever something changed.
 */
export function bindArtifactPluginInput(platforms: readonly PluginPlatform[], artifact: ArtifactVersionRecord,
  input: { plugin_id: string; port: string; restore: boolean }, actorId: string, projectId: string): ArtifactPluginInput[] {
  if (platforms.length === 0) throw new ActionError("artifacts.unavailable", "No running plugin to bind the input", { text_key: "workbench.artifacts.error.no-plugin" });
  if (!artifactPluginInputs(platforms, artifact).some(row => row.plugin_id === input.plugin_id && row.port === input.port)) {
    throw new ActionError("actions.input_invalid", "Plugin input does not accept this artifact type", { text_key: "workbench.artifacts.error.input-type" });
  }
  const platform = platforms.find(item => item.wiring.view().plugins.some(plugin => plugin.plugin_id === input.plugin_id));
  if (!platform) throw new ActionError("artifacts.unavailable", "No running plugin to bind the input", { text_key: "workbench.artifacts.error.no-plugin" });
  try {
    if (input.restore) {
      // Only an input that still reads this very version is put back: a page that is out of date must not undo a later choice.
      const reading = platform.wiring.view().plugins.find(plugin => plugin.plugin_id === input.plugin_id)?.ports.find(port => port.port === input.port)?.artifact;
      if (reading?.version_uuid === artifact.version_uuid) {
        platform.wiring.unbind(input.plugin_id, input.port);
        bindDeclaredDefaults(platform, projectId, actorId);
      }
    } else {
      platform.wiring.bindArtifact({ target_plugin_id: input.plugin_id, target_port: input.port, version_uuid: artifact.version_uuid, actor_id: actorId });
      platform.wiring.evaluate(input.plugin_id);
    }
  } catch (error) {
    if (error instanceof PluginWiringError) throw new ActionError("actions.input_invalid", "Invalid artifact input binding", { text_key: "common.error.invalid" });
    throw error;
  }
  return artifactPluginInputs(platforms, artifact);
}

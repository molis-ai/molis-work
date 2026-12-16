import type { ArtifactReference, ArtifactVersionRecord, FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PluginWiringError, type PluginManifest, type PluginUpstreamUnavailableReason, type PluginWiringRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SystemOutputSource } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import type { PluginArtifactReaderPort } from "./wiring.js";

/** The graph and plugin services keep the wiring contract's code and error class. */
export function wiringRefusal(code: PluginWiringError["code"], message: string, words: { text_key: string }) {
  return Object.assign(new PluginWiringError(code, message), words);
}

/**
 * A version a port can hand on: still readable, not archived, and with its content in the record. One its owner keeps itself has none there
 * (`content_ref` is its own UUID); handing the record on would look like an empty version.
 */
export function usableVersion(record: FixedVersionRecord | null): boolean {
  return Boolean(record && record.availability === "available" && record.lifecycle_state === "active"
    && !(record.content_kind === "reference" && record.content_ref === record.version_uuid));
}

export function acceptsLibraryVersion(manifest: PluginManifest, record: ArtifactVersionRecord): boolean {
  return manifest.artifacts.consumes.some(type => type.artifact_type_id === record.artifact_type_id && type.schema_version === record.schema_version);
}

/** Resolve the selected exact version once for status, references and the wiring view. A fixed binding never falls through. */
export function resolvePortInput(input: {
  projectId: string;
  manifest: PluginManifest;
  port: string;
  repository: PluginWiringRepository;
  artifacts: PluginArtifactReaderPort;
  /** The platform's producers: a version on their output must be one they wrote, under the signature they hold now. */
  systemSources?: readonly SystemOutputSource[];
}): { scope: string | null; record: FixedVersionRecord | null; reason?: PluginUpstreamUnavailableReason & { text_key?: string } } {
  const { projectId, manifest, port, repository, artifacts } = input;
  let system: SystemOutputSource | undefined;
  const pluginId = manifest.plugin_uuid;
  const fixed = repository.getArtifactBinding(projectId, pluginId, port);
  const unavailable = (code: PluginUpstreamUnavailableReason["code"], message: string, words?: { text_key: string }) => ({
    scope: null, record: null, reason: { binding_id: `${pluginId}:${port}`, code, message, ...words },
  });
  let reference: ArtifactReference | null = fixed ? { version_uuid: fixed.version_uuid } : null;
  let scope: string | null = null;
  if (!reference) {
    const binding = repository.getBinding(projectId, pluginId, port);
    const output = binding ? repository.getOutput(projectId, binding.source_plugin_id, binding.source_port) : null;
    if (!output || output.version_uuid === null) return { scope, record: null };
    if (output.invalidated_reason !== null) return unavailable("source_invalidated", output.invalidated_reason);
    reference = { version_uuid: output.version_uuid };
    scope = output.scope_key;
    system = binding ? input.systemSources?.find(source => source.plugin_id === binding.source_plugin_id) : undefined;
  }
  const library = artifacts.library?.(reference) ?? null;
  const record = fixed ? library : library ?? artifacts.read(reference);
  const declared = manifest.ports?.inputs.find(candidate => candidate.port === port);
  if (!record || record.version_uuid !== reference.version_uuid || !usableVersion(record) || (library !== null && (!declared
    || library.artifact_type_id !== declared.artifact_type_id || library.schema_version !== declared.schema_version
    || !acceptsLibraryVersion(manifest, library)))) {
    return unavailable("content_unavailable", `Input ${port} is no longer readable`,
      fixed ? { text_key: "workbench.plugin-runtime.error.version-unavailable" } : { text_key: "workbench.plugin-runtime.error.input-unavailable" });
  }
  // A platform source's version carries its registration and, when it is someone's own, its owner (BSH-05): a record another producer
  // wrote, under an old signature, or of a type the port does not read is not this source's output, whatever the output row says.
  if (system && (record.producer_plugin_id !== system.plugin_id || record.producer_binding_signature !== system.signature
    || !declared || record.artifact_type_id !== declared.artifact_type_id || record.schema_version !== declared.schema_version
    || !system.process_items.some(type => type.artifact_type_id === record.artifact_type_id && type.schema_version === record.schema_version))) {
    return unavailable("content_unavailable", `Input ${port} does not match its registered producer`, { text_key: "workbench.plugin-runtime.error.input-unavailable" });
  }
  return { scope, record };
}

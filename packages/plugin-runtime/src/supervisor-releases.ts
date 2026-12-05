import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSupervisorEntry } from "./supervisor.js";
import { comparePluginVersions } from "@molis-ai/molis-work-plugin-sdk";
import { platformDefinition } from "./platform-definitions.js";
import { pluginManifestDigest } from "./identity.js";
import { defaultGrants, directlyUsable } from "./install-rules.js";
import { ownerBuildConsents } from "./consent-rules.js";
import { createPluginRuntimeReleaseArtifact, type PluginRuntimeReleaseArtifactRepository } from "./release-artifacts.js";

/** Whether the Host's build owns a definition (`PluginOwners.owns`, asked through the Runtime). */
export type OwnsDefinition = (definition: PluginDefinition) => boolean;

/**
 * Persist a factory once per exact manifest before activation or restoration. Code the Host's build owns always runs as this build
 * (`directlyUsable`), so its archived code would never be read: only its Manifest is kept, and nothing is bundled for it. (The version
 * engine these branches serve is retired in X-5a.)
 */
export async function persistReleaseArtifact(entry: PluginSupervisorEntry, owns: OwnsDefinition, repository?: PluginRuntimeReleaseArtifactRepository, assertCurrent?: () => void): Promise<void> {
  if (!entry.releaseArtifact) return;
  if (!repository) throw Object.assign(new Error("Native 插件 Runtime 发行物存储未装配"), { code: "plugin.release_store_unavailable" });
  const manifest = entry.definition.manifest;
  const digest = pluginManifestDigest(manifest);
  if (repository.get(manifest.plugin_uuid, manifest.publisher.signature, manifest.version, digest)) return;
  const source = owns(entry.definition) ? undefined : await entry.releaseArtifact.capture();
  assertCurrent?.();
  repository.save(createPluginRuntimeReleaseArtifact(manifest, source));
}

/**
 * The Host agrees to read a default wiring only from code its build owns, the platform's own producers included: any other source is a
 * person's to agree to. Whether a platform source is agreed to on its own is the ledger's rule (`newRows`).
 */
const ownedSourceSignature = (sources: (pluginId: string) => { readonly definition: PluginDefinition } | undefined, owns: OwnsDefinition) =>
  (pluginId: string): string | undefined => {
    const system = systemOutputSource(pluginId);
    if (system) return system.signature;
    const source = sources(pluginId);
    return source && owns(source.definition) ? source.definition.manifest.publisher.signature : undefined;
  };

/**
 * What a start installs an entry with: its own grants, or `defaultGrants`. Code the Host's build owns holds every permission its Manifest
 * declares (`hostBuildGrants`), and the Host agrees, on its build's behalf, to every declaration of the Manifest that asks for consent
 * (`sources` name the publisher signature of a default wiring's source: one of the start list's plugins, or one the partition's other
 * instances may run).
 */
export function startInstallInput(entry: PluginSupervisorEntry, installs: readonly PluginInstanceRecord[],
  sources: (pluginId: string) => { readonly definition: PluginDefinition } | undefined, owns: OwnsDefinition) {
  const manifest = entry.definition.manifest;
  const input = { definition: entry.definition, deployment: entry.deployment ?? "local" as const, grants: entry.grants ?? defaultGrants(manifest, installs) };
  if (!owns(entry.definition)) return input;
  return { ...input, consents: ownerBuildConsents(manifest, ownedSourceSignature(sources, owns)) };
}

function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** Select the exact stored Native definition or a release that already declares compatibility with the recorded version. */
export async function resolveInstalledEntry(candidate: PluginSupervisorEntry, installs: readonly PluginInstanceRecord[], owns: OwnsDefinition,
  repository: PluginRuntimeReleaseArtifactRepository | undefined, assertCurrent?: () => void): Promise<PluginSupervisorEntry> {
  const manifest = candidate.definition.manifest;
  const installed = installs.find(record => record.plugin_id === manifest.plugin_uuid
    && record.publisher_signature === manifest.publisher.signature
    && record.state !== "uninstalled");
  if (!installed || !candidate.releaseArtifact) return candidate;

  if (directlyUsable(manifest, owns(candidate.definition), installed)) {
    await persistReleaseArtifact(candidate, owns, repository, assertCurrent);
    return candidate;
  }

  if (!repository) {
    throw codedError("plugin.release_store_unavailable", "Native 插件需要恢复已安装版本，但 Runtime 发行物存储未装配");
  }
  const artifacts = repository.list(manifest.plugin_uuid, manifest.publisher.signature);
  const exact = artifacts.filter(artifact => artifact.version === installed.version
    && artifact.manifest_digest === installed.manifest_digest);
  const compatible = artifacts.filter(artifact => artifact.version !== installed.version
    && comparePluginVersions(artifact.version, installed.version) >= 0
    && (artifact.manifest.upgrade_compatibility?.compatible_from_versions ?? []).includes(installed.version))
    .sort((left, right) => comparePluginVersions(right.version, left.version));

  for (const artifact of [...exact, ...compatible]) {
    try {
      if (artifact.plugin_id !== manifest.plugin_uuid
        || artifact.publisher_signature !== manifest.publisher.signature
        || artifact.manifest.version !== artifact.version
        || artifact.manifest_digest !== pluginManifestDigest(artifact.manifest)
        || !artifact.module_source?.trim()) continue;
      const definition = await candidate.releaseArtifact.restore(artifact.module_source);
      if (definition.manifest.plugin_uuid !== artifact.plugin_id
        || definition.manifest.publisher.signature !== artifact.publisher_signature
        || definition.manifest.version !== artifact.version
        || pluginManifestDigest(definition.manifest) !== artifact.manifest_digest) continue;
      const host = { ...candidate, definition: platformDefinition(definition) };
      delete host.releaseArtifact;
      return host;
    } catch {
      // An unreadable older artifact must not prevent trying another exact
      // compatible release. If none can be loaded, the installed version stays blocked.
    }
  }
  throw codedError("plugin.release_artifact_missing", `找不到 ${installed.version} 的可运行 Native 发行物；未启动不兼容的新版本`);
}

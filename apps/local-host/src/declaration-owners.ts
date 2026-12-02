import { pluginErrors, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DeclarationOwner, DeclarationOwners } from "@molis-ai/molis-work-plugin-runtime";
import { SandboxPackageStore } from "./sandbox-package-store.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { HOST_ARTIFACT_PRODUCERS } from "./artifact-type-registry.js";
import { heldInstalls, sameInstallScope } from "./plugin-holders.js";
import { shippedParts } from "./plugin-registry.js";
import { fixtureDeclarationsFor } from "./home-side.js";

function exactDefinition(manifest: PluginManifest | undefined, record: PluginInstanceRecord): PluginManifest | undefined {
  return installedManifestMatches(record, manifest) ? manifest : undefined;
}

/** The plugins this build ships and the Host's own producers: their artifact names are reserved on every Home. */
const shippedOwners = (): DeclarationOwner[] => [...shippedParts().map(entry => ({ plugin_id: entry.manifest.plugin_uuid, artifacts: entry.manifest.artifacts })),
  ...HOST_ARTIFACT_PRODUCERS.map(host => ({ plugin_id: host.plugin_id, artifacts: { produces: host.produces, consumes: [] } }))];

/** A development run has only its own installation and the artifact names the build reserves (S-82). */
export function developmentDeclarationOwners() {
  const shipped = shippedOwners();
  return (): readonly DeclarationOwner[] => shipped;
}

/**
 * Artifact types and link kinds keep one owner across the Home (S-82). Setting keys are not checked here: a key is named under the plugin that
 * declares it, so different plugins may declare the same one, in one project or in several (user decision 2026-11-28, batch 109).
 */
export function declarationOwnersFor(home: string | null, current: NonNullable<Parameters<typeof heldInstalls>[1]>,
  running: (pluginId: string) => PluginManifest | undefined = () => undefined): DeclarationOwners {
  const shipped = shippedOwners();
  const shippedIds = new Set(shipped.map(owner => owner.plugin_id));
  const packages = home ? new SandboxPackageStore(home) : undefined;
  const unreadable = (record: PluginInstanceRecord) => new Error(`读不到已装插件 ${record.plugin_id} 的 Manifest`);
  // The one install table holds every partition's installations (batch 109-3), each checked by the Runtimes of the Home and of every other
  // partition. A definition the Host was handed to run in-process (a test's fixture; none in production, RAC-995) keeps no release row, so
  // a Runtime that does not run it reads its Manifest from the list the Host was given, still only when it is the exact installed edition.
  const given = (record: PluginInstanceRecord) => home === null ? undefined
    : fixtureDeclarationsFor(home, "project").find(entry => entry.definition.manifest.plugin_uuid === record.plugin_id)?.definition.manifest;

  return manifest => {
    if (shippedIds.has(manifest.plugin_uuid) || (manifest.artifacts.produces.length === 0 && !manifest.artifacts.links?.length)) return shipped;
    const artifactOwner = (record: PluginInstanceRecord) => !shippedIds.has(record.plugin_id) && record.plugin_id !== manifest.plugin_uuid;
    try {
      return [...shipped, ...heldInstalls(home, current, undefined, record => artifactOwner(record)).map(item => {
        // Signed packages keep their manifest in their verified bundle, including before their supervisor starts.
        const readable = item.manifest ?? (sameInstallScope(item.scope, current.scope) ? exactDefinition(running(item.record.plugin_id), item.record) : undefined)
          ?? exactDefinition(packages?.installedManifest(item.record), item.record) ?? exactDefinition(given(item.record), item.record);
        if (!readable) throw unreadable(item.record);
        return { plugin_id: item.record.plugin_id, artifacts: readable.artifacts };
      })];
    } catch (error) {
      throw pluginErrors.definition_conflict(`${manifest.plugin_uuid} 声明的成果类型和链接种类，现在核不了有没有被别的插件占着（${error instanceof Error ? error.message : String(error)}）`);
    }
  };
}

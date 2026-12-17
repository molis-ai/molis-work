import type { PluginManifestView } from "./effective-plugin-manifests.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACT_PRODUCER } from "@molis-ai/molis-work-module-artifacts";
import { installedReleaseManifest, pluginInstallRecords } from "./plugin-install-records.js";
import { artifactManifestSource, artifactTypeDeclarationKey, artifactTypeDeclarations, HOST_ARTIFACT_PRODUCERS } from "./artifact-type-registry.js";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { installedManifestMatches } from "./installed-stage-identity.js";

type Declares = { artifacts: Pick<PluginManifest["artifacts"], "produces">; process_items?: PluginManifest["process_items"] };

// The supervisors of one project, by its database connection: a project can run more than one (its own plugins, and the installed
// ones). A write is judged by the project it is written in, never by what other projects have open.
const projectViews = new WeakMap<object, Set<PluginManifestView>>();

/** The project whose database is `db` has this supervisor's installs to answer for. Returns the way to let go of it when the platform closes. */
export function bindProjectArtifacts(db: object, view: PluginManifestView): () => void {
  const views = projectViews.get(db) ?? new Set<PluginManifestView>();
  projectViews.set(db, views.add(view));
  return () => { views.delete(view); };
}

/** Resolve a fixed version using this project's running installation and the producer recorded when it was written. */
export function projectArtifactDeclaration(db: PluginRuntimeDatabase, version: ArtifactVersionRecord) {
  const id = version.producer_plugin_id;
  const sameType = (type: { artifact_type_id: string; schema_version: number }) => type.artifact_type_id === version.artifact_type_id && type.schema_version === version.schema_version;
  const host = HOST_ARTIFACT_PRODUCERS.find(row => row.plugin_id === id);
  if (host) {
    const binding = ARTIFACT_PRODUCER.binding_signature;
    if (binding !== version.producer_binding_signature) return undefined;
    const source = { ...host, artifacts: { produces: host.produces.filter(sameType), consumes: [] } };
    return artifactTypeDeclarations([source]).get(artifactTypeDeclarationKey(id, version.artifact_type_id));
  }
  const views = [...projectViews.get(db) ?? []].filter(view => view.alive());
  const installation = views.flatMap(view => view.effectiveManifests().filter(m => m.plugin_uuid === id).map(manifest => ({ manifest, provider: view.providerId?.(id) })))[0];
  const known = views.some(view => view.knownPluginIds().includes(id));
  const manifest = installation?.manifest ?? (known ? undefined : offlineReadManifest(db, id));
  if (!manifest) return undefined;
  const source = artifactManifestSource(manifest);
  const declaration = artifactTypeDeclarations([{ ...source, artifacts: { ...source.artifacts, produces: source.artifacts.produces.filter(sameType) } }]).get(artifactTypeDeclarationKey(id, version.artifact_type_id));
  return declaration && { ...declaration, provider_id: installation?.provider ?? id };
}

/** Offline read fallback for an already-written version: installed package release first, then built-in manifest when no record shadows it. */
function offlineReadManifest(db: PluginRuntimeDatabase, pluginId: string): PluginManifest | undefined {
  const record = pluginInstallRecords(db).get(pluginId);
  if (record) {
    if (record.state === "uninstalled") return undefined;
    const stored = installedReleaseManifest(db, record) ?? undefined;
    if (installedManifestMatches(record, stored)) return stored;
    const builtin = builtinPluginByManifestId(pluginId)?.manifest;
    return installedManifestMatches(record, builtin) ? builtin : undefined;
  }
  return builtinPluginByManifestId(pluginId)?.manifest;
}

/** Host-owned platform producers (`ARTIFACTS_HOST_PRODUCER`); plugins always require a live supervisor declaration when writing. */
function hostProducerDeclaration(pluginId: string): Declares | undefined {
  return HOST_ARTIFACT_PRODUCERS.filter(host => host.plugin_id === pluginId).map(host => ({ artifacts: { produces: host.produces } }))[0];
}

/**
 * What a project's version stores ask before they write (specs/artifact-positioning A7; S-81). A producer writes only the types the
 * Manifest of its installation in THIS project declares, to the store it declares them for: 成果 under `artifacts.produces`,
 * process items under `process_items.produces`. A built-in plugin or the Host's own producer is held to the Manifest it is running
 * (the build's, where the project has no supervisor for it). Any other producer must be an installation in effect in this project;
 * one that was disabled or uninstalled here writes nothing, and a project the Host holds no supervisor for, or one that cannot be
 * asked, writes nothing for it either: the answer is a refusal, never a pass.
 * `restoring` is the one exception (S-81): a project rebuilt from a work-assets bundle takes the history of producers it has not installed
 * yet, and says so in its warnings. Its fresh connection reads the target's persisted installations and their exact release Manifests,
 * including disabled installations, without starting them. An unreadable installation or release refuses; ordinary writes still ask only their supervisors.
 */
export function projectTypeDeclared(db: PluginRuntimeDatabase, restoring = false) {
  return (producer: { plugin_id: string }, type: { artifact_type_id: string; schema_version: number }, kind: "artifact" | "process_item"): string | null => {
    const store = kind === "artifact" ? "artifacts" : "process items";
    // A platform producer (the materials service) is never installed: its one registration says what it writes, and it writes only process items.
    const system = systemOutputSource(producer.plugin_id);
    if (system) return kind === "process_item" && system.process_items.some(item => item.artifact_type_id === type.artifact_type_id && item.schema_version === type.schema_version)
      ? null : `${producer.plugin_id} does not declare ${store} of type ${type.artifact_type_id}@${type.schema_version}`;
    const views = [...projectViews.get(db) ?? []];
    let installed: PluginManifest | undefined, known = false;
    try {
      if (restoring) {
        // The restore opens another connection, with no supervisor bound to it. Ask the target's own persistent owner instead.
        const record = pluginInstallRecords(db).list().find(row => row.install_id === producer.plugin_id);
        known = !!record;
        if (record && record.state !== "uninstalled") {
          installed = installedReleaseManifest(db, record) ?? undefined;
          if (!installedManifestMatches(record, installed)) throw new Error("Installed plugin manifest unavailable");
        }
      } else {
        installed = views.flatMap(view => view.effectiveManifests()).find(manifest => manifest.plugin_uuid === producer.plugin_id);
        known = views.some(view => view.knownPluginIds().includes(producer.plugin_id));
      }
    } catch {
      return "Unable to inspect installed producer";
    }
    if (known && !installed) return `${producer.plugin_id} is disabled or uninstalled and cannot write ${store}`;
    const source: Declares | undefined = installed ?? hostProducerDeclaration(producer.plugin_id);
    if (!source && restoring && !known) return null;
    if (!source) return views.length === 0 ? `${producer.plugin_id} has no project supervisor to authorize writing ${store}`
      : known ? `${producer.plugin_id} is disabled or uninstalled and cannot write ${store}` : `${producer.plugin_id} is not installed in this project and cannot write ${store}`;
    const field = kind === "artifact" ? "artifacts.produces" : "process_items.produces";
    const list = kind === "artifact" ? source.artifacts.produces : source.process_items?.produces ?? [];
    return list.some(item => item.artifact_type_id === type.artifact_type_id && item.schema_version === type.schema_version) ? null
      : `${producer.plugin_id} does not declare in ${field} ${type.artifact_type_id}@${type.schema_version} and cannot write ${store}`;
  };
}

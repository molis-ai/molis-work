import type { ArtifactConsumerType } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { intakeMaterial, isArtifactLinkSubjectsAction, isArtifactReferrersAction, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACTS_HOST_PRODUCER, artifactLinkKindKey, type ArtifactLinkKind, type ArtifactLinkKinds } from "@molis-ai/molis-work-module-artifacts";
export { artifactLinkKindKey };
import type { ArtifactFileDeclaration, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { effectiveManifestText, effectivePluginManifests } from "./effective-plugin-manifests.js";
import { pluginDisplayName } from "./ui-text-provider.js";

// The platform's table of 成果 types, read from what each producer's Manifest declares (PG-079, PG-064 in
// specs/archive/repository-anti-corruption/privileges.md; slices/ac-artifacts.md §3.3). It lives in the Host with the other platform
// registrations (`plugin-registry.ts`); the workbench draws from what the Host hands it and exports none of it.

/** A visible 成果 type as its declaring producer defines it (specs/artifact-positioning A4; scoped by `(plugin_uuid, artifact_type_id)` per S-82). */
export interface ArtifactTypeDeclaration {
  readonly artifact_type_id: string;
  readonly title: string;
  readonly plugin_id: string;
  readonly plugin_title: string;
  readonly provider_id?: string;
  /** The owner's surface in the workbench, where its work objects open. */
  readonly surface: string;
  readonly preview: ActionDefinition | null;
  /** The owner's action that pins one of its work objects on the spot (A5), when the type has one. */
  readonly pin: ActionDefinition | null;
  /** The owner's action that says whether a version still matches its work object (A4b). */
  readonly compare: ActionDefinition | null;
  /** Payload keys the owner declares as reading text, for system search (M12). */
  readonly searchable_fields?: readonly string[];
}

/** Composite map key scoping a declared 成果 type to its declaring plugin (`(plugin_uuid, artifact_type_id)`). */
export function artifactTypeDeclarationKey(pluginId: string, artifactTypeId: string): string {
  return `${pluginId}\u0000${artifactTypeId}`;
}

/** A plugin that can start new work from a 成果 type (「从这一版继续」, A4b), whether it owns the type or only reads it. */
export interface ArtifactContinuer {
  readonly plugin_id: string;
  readonly plugin_title: string;
  readonly action: ActionDefinition;
  /** The files it reads when the type is an imported file (its intake's `file`); none means it takes every one. */
  readonly file?: ArtifactFileDeclaration;
}

/** Whether a plugin that continues from an imported file can read this one: by its declared extensions, or by the text kept for a stored original. */
export function continuerReadsFile(continuer: Pick<ArtifactContinuer, "file">, file: { filename: string; stored?: unknown; text?: string | null }): boolean {
  const declared = continuer.file;
  if (!declared) return true;
  if (file.stored && declared.stored_text) return Boolean(file.text?.trim());
  const name = file.filename.toLowerCase();
  return declared.extensions.some(extension => name.endsWith(extension));
}

/** What the registry reads of one producer: the Manifest's declarations, and the workbench surface its work objects open on. */
export interface ArtifactProducerSource {
  readonly plugin_id: string;
  readonly name: string;
  readonly surface: string;
  readonly artifacts: PluginManifest["artifacts"];
  readonly process_items?: PluginManifest["process_items"];
  readonly actions: readonly ActionDefinition[];
}

/**
 * A 成果 producer that is part of the Host, not a plugin (Characters): what it writes, declared as a Manifest's `artifacts.produces`
 * would be, its actions, and the workbench surface its work objects open on. Wherever the Manifests' declarations are read, these
 * are read with them.
 */
export interface HostArtifactProducer {
  readonly plugin_id: string;
  readonly name: string;
  readonly surface: string;
  readonly produces: PluginManifest["artifacts"]["produces"];
  readonly actions: readonly ActionDefinition[];
}

export const HOST_ARTIFACT_PRODUCERS: readonly HostArtifactProducer[] = [
  // The 成果库's own imported-file type (PG-077): the platform writes it, so it is declared here and not in the 成果 plugin's Manifest.
  { ...ARTIFACTS_HOST_PRODUCER, surface: "artifacts" },
];

export const artifactManifestSource = (manifest: PluginManifest, home?: string): ArtifactProducerSource => ({ plugin_id: manifest.plugin_uuid,
  name: pluginDisplayName(manifest, effectiveManifestText(manifest, home)), surface: manifest.plugin_uuid,
  artifacts: manifest.artifacts, ...manifest.process_items ? { process_items: manifest.process_items } : {}, actions: manifest.actions ?? [] });

/**
 * Every producer the registry reads: the plugins this build ships, the Host's own, and the plugins installed on this Host. A plugin
 * that is installed and enabled is read from its installed Manifest (an upgrade shows); one that has been installed here but is no
 * longer in effect (disabled, uninstalled) declares nothing, so its types and link kinds are no longer written.
 */
export function artifactProducerSources(projectId?: string | null, home?: string): readonly ArtifactProducerSource[] {
  return [
    ...effectivePluginManifests(projectId, home).map(manifest => artifactManifestSource(manifest, home)),
    ...HOST_ARTIFACT_PRODUCERS.map(host => ({ plugin_id: host.plugin_id, name: host.name, surface: host.surface, artifacts: { produces: host.produces, consumes: [] }, actions: host.actions })),
  ];
}

/**
 * The plugins that can continue from this exact type and schema: an intake that accepts `artifact` with it (contract-design §2.3), on the
 * plugin's continue action, with the files it reads of an imported one. One per plugin.
 */
export function artifactContinuers(version: ArtifactConsumerType, sources: readonly ArtifactProducerSource[] = artifactProducerSources()): ArtifactContinuer[] {
  const continuers: ArtifactContinuer[] = [];
  for (const source of sources) for (const action of source.actions) {
    const material = intakeMaterial(action.action.intake, "artifact");
    if (!material?.artifact_types.some(type => type.artifact_type_id === version.artifact_type_id && type.schema_version === version.schema_version)) continue;
    continuers.push({ plugin_id: source.plugin_id, plugin_title: source.name, action, ...(material.file ? { file: material.file } : {}) });
    break;
  }
  return continuers;
}

/** The plugins that can say which of their objects link to a 成果 version (「被谁引用」, artifact-positioning 五.1). */
export function artifactReferrerActions(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): readonly ArtifactContinuer[] {
  return sources.flatMap(source => source.actions.filter(action => isArtifactReferrersAction(action.action))
    .map(action => ({ plugin_id: source.plugin_id, plugin_title: source.name, action })));
}

/** The plugins that name their own objects behind the link kinds they declare (「被谁引用」, BL-646), by plugin id. */
export function artifactLinkSubjectActions(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): ReadonlyMap<string, ArtifactProducerSource["actions"][number]> {
  return new Map(sources.flatMap(source => {
    const action = source.actions.find(item => isArtifactLinkSubjectsAction(item.action));
    return action ? [[source.plugin_id, action] as const] : [];
  }));
}

/** Each declared 成果 type, keyed by `artifactTypeDeclarationKey(plugin_uuid, artifact_type_id)`: display name, preview and pin actions, and producer. */
export function artifactTypeDeclarations(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): ReadonlyMap<string, ArtifactTypeDeclaration> {
  const declarations = new Map<string, ArtifactTypeDeclaration>();
  for (const source of sources) for (const type of source.artifacts.produces) {
    if (!type.title) continue;
    const action = (declared?: { capability_id: string }) => declared ? source.actions.find(item => item.capability_id === declared.capability_id) ?? null : null;
    declarations.set(artifactTypeDeclarationKey(source.plugin_id, type.artifact_type_id), { artifact_type_id: type.artifact_type_id, title: type.title, plugin_id: source.plugin_id, plugin_title: source.name,
      surface: source.surface, preview: action(type.preview), pin: action(type.pin), compare: action(type.compare),
      ...(type.searchable_fields ? { searchable_fields: type.searchable_fields } : {}) });
  }
  return declarations;
}

/** What a platform part that takes text out of projects (Shelf) may read: the types producers mark `copy_out`, each only as its marker wrote it. */
export interface CopyOutTypes {
  /** The marked types, as a consumer names them. */
  readonly artifacts: PluginManifest["artifacts"]["consumes"];
  readonly process_items: PluginManifest["artifacts"]["consumes"];
  /** A process item type may have several producers (BL-375): a record is copied out only when its own producer marked its type. */
  allows(record: { readonly artifact_type_id: string; readonly producer_plugin_id: string }): boolean;
}

/**
 * The 成果 and process item types their producers let a person copy out of the project as text (`copy_out`). Shelf reads these instead
 * of naming any plugin's types (44B review P-07); a producer no longer in effect is not among the sources, so its types drop out.
 */
export function copyOutTypes(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): CopyOutTypes {
  const marked = new Set<string>(), key = (pluginId: string, typeId: string) => `${pluginId}\u0000${typeId}`;
  const consumed = (source: ArtifactProducerSource, types: ReadonlyArray<{ artifact_type_id: string; schema_version: number; copy_out?: true }> | undefined) =>
    (types ?? []).filter(type => type.copy_out === true).map(type => {
      marked.add(key(source.plugin_id, type.artifact_type_id));
      return { artifact_type_id: type.artifact_type_id, schema_version: type.schema_version };
    });
  const artifacts = sources.flatMap(source => consumed(source, source.artifacts.produces));
  const process_items = sources.flatMap(source => consumed(source, source.process_items?.produces));
  return { artifacts, process_items, allows: record => marked.has(key(record.producer_plugin_id, record.artifact_type_id)) };
}

/** Every 成果 type the producers declare, as consumers name types (id and schema version). */
export function declaredArtifactTypes(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): Array<{ artifact_type_id: string; schema_version: number }> {
  return sources.flatMap(source => source.artifacts.produces).map(type => ({ artifact_type_id: type.artifact_type_id, schema_version: type.schema_version }));
}

/**
 * The kinds of ledger edge Plugins declare from their objects to a 成果 version (`artifacts.links`), keyed by
 * `artifactLinkKindKey(plugin_uuid, kind)` (User 2026-12-08 S-82 ruling, Decision 70); the 成果库 reads links
 * with this and names no kind itself, attributing every edge strictly to the plugin that declared `(plugin_uuid, kind)`.
 */
export function artifactLinkKinds(sources: readonly ArtifactProducerSource[] = artifactProducerSources()): ArtifactLinkKinds {
  const kinds = new Map<string, ArtifactLinkKind>();
  for (const source of sources) for (const link of source.artifacts.links ?? []) {
    const key = artifactLinkKindKey(source.plugin_id, link.kind);
    if (!kinds.has(key)) kinds.set(key, { surface: source.surface, plugin_id: source.plugin_id, plugin_title: source.name, kind: link.kind, role: link.role, proposal: link.proposal === true });
  }
  return kinds;
}

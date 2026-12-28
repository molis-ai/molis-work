import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetUuid, BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { capability, permissionSubjectOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import {
  LIBRARY_BODY_MEDIA_TYPE, contentAssetOf, isLibraryBodyMediaType, isLibraryKeptVersion,
  libraryBodyAsset, libraryOriginalAsset, type KeptContent, type KeptOriginal,
} from "@molis-ai/molis-work-module-artifacts";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { assetBlobErrors, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { HOST_ARTIFACT_PRODUCERS, artifactManifestSource, artifactTypeDeclarationKey, artifactTypeDeclarations } from "./artifact-type-registry.js";
import type { PluginManifestView } from "./effective-plugin-manifests.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { installedReleaseManifest, pluginInstallRecords } from "./plugin-install-records.js";

// ---- Permission-checked asset blob reader (C-11) ----

export interface AssetReaderPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check"> | undefined;
}

export function openAssetBlob(ports: AssetReaderPorts, caller: ActionCallContext, assetUuid: AssetUuid): BlobHandle {
  const { store, admitted } = admission(ports, caller, assetUuid);
  const { asset_uuid, sha256, size, media_type, local } = admitted();
  async function* stream(): AsyncIterable<Uint8Array> {
    admitted();
    for await (const chunk of store.stream(assetUuid, caller.signal)) {
      // A move can change the permission decision while a read is in flight (C-09, C-11).
      admitted();
      yield chunk;
    }
  }
  return {
    info: { asset_uuid, sha256, size, media_type, local },
    stream,
    async bytes() {
      const chunks: Uint8Array[] = [];
      for await (const chunk of stream()) chunks.push(chunk);
      // Finishing and closing the stream can yield after the final chunk, even for a one-chunk file.
      caller.signal?.throwIfAborted();
      admitted();
      return Buffer.concat(chunks);
    },
  };
}

export function readAssetBlobNow(ports: AssetReaderPorts, caller: ActionCallContext, assetUuid: AssetUuid): Uint8Array {
  const { store, admitted } = admission(ports, caller, assetUuid);
  admitted();
  return store.bytesSync(assetUuid);
}

function admission(ports: AssetReaderPorts, caller: ActionCallContext, assetUuid: AssetUuid) {
  const store = openAssetBlobStore(ports.homeDirectory), here = caller.project_id;
  const assertReadable = (assetPartition: string) => {
    const permissions = ports.permissions();
    if (!permissions) throw new ActionError("actions.service_unavailable", "Asset permission service unavailable", { text_key: "common.error.unavailable", kind: "unavailable" });
    const decision = permissions.check({
      scope: here === null ? { kind: "home" } : { kind: "partition", partitionId: here }, subject: permissionSubjectOf(caller.principal), caller,
      capability: capability.assetRead(assetUuid), assetPartition, effect: "read",
    });
    if (decision.verdict !== "allow") throw new ActionError("actions.forbidden", "Caller cannot read this asset in the current space", { text_key: "workbench.assets.error.read-denied", kind: "forbidden" });
  };
  const admitted = () => {
    const record = store.record(assetUuid);
    if (!record) throw assetBlobErrors.not_found("Asset not found", { key: "common.error.not-found" });
    assertReadable(record.partition_id);
    return record;
  };
  return { store, admitted };
}

// ---- Artifact version body & original readers ----

export type VersionBodyRecord = Pick<ArtifactVersionRecord, "project_id" | "artifact_id" | "version_uuid" | "content_kind" | "content_ref" | "content_digest" | "media_type">;
export type LibraryOriginalRecord = Pick<ArtifactVersionRecord, "project_id" | "artifact_id" | "version_uuid" | "content_kind" | "content_ref">;

const unavailable = () => new ActionError("actions.subject_unavailable", "Artifact version body unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });

export function openVersionBody(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): BlobHandle {
  return openAssetBlob(ports, caller, bodyAssetOf(ports, record));
}

export async function versionBodyJson(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await openVersionBody(ports, caller, record).bytes())) as unknown;
}

export async function versionBodyContent(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord, read: { readonly bytes: boolean } = { bytes: false }): Promise<KeptContent> {
  const handle = openVersionBody(ports, caller, record);
  if (handle.info.media_type === LIBRARY_BODY_MEDIA_TYPE) return { json: JSON.parse(new TextDecoder().decode(await handle.bytes())) as unknown };
  return { media_type: handle.info.media_type, bytes: read.bytes ? await handle.bytes() : null };
}

export function libraryBodyJsonNow(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): unknown {
  if (!isLibraryKeptVersion(record)) throw unavailable();
  return JSON.parse(new TextDecoder().decode(readAssetBlobNow(ports, caller, bodyAssetOf(ports, record, true)))) as unknown;
}

export function openLibraryOriginal(ports: AssetReaderPorts, caller: ActionCallContext, record: LibraryOriginalRecord,
  original: Pick<KeptOriginal, "mime" | "sha256" | "size_bytes">): BlobHandle {
  if (!isLibraryKeptVersion(record)) throw unavailable();
  const expected = libraryOriginalAsset(record, original.mime), kept = openAssetBlobStore(ports.homeDirectory).record(expected.asset_uuid);
  if (!kept || kept.owner !== expected.owner || kept.partition_id !== expected.partition_id || kept.object_id !== expected.object_id
    || kept.media_type !== expected.media_type || kept.sha256 !== original.sha256 || kept.size !== original.size_bytes) throw unavailable();
  return openAssetBlob(ports, caller, expected.asset_uuid);
}

function bodyAssetOf(ports: Pick<AssetReaderPorts, "homeDirectory">, record: VersionBodyRecord, json = false): string {
  const asset = contentAssetOf(record);
  if (!asset) throw unavailable();
  if (asset !== record.version_uuid) {
    const expected = libraryBodyAsset(record), kept = openAssetBlobStore(ports.homeDirectory).record(asset);
    if (!kept || kept.owner !== expected.owner || kept.partition_id !== expected.partition_id || kept.object_id !== expected.object_id
      || !(json ? kept.media_type === LIBRARY_BODY_MEDIA_TYPE : isLibraryBodyMediaType(record, kept.media_type)) || `sha256:${kept.sha256}` !== record.content_digest) throw unavailable();
  }
  return asset;
}

// ---- Declared artifact & process-item producer types (S-81) ----

type Declares = { artifacts: Pick<PluginManifest["artifacts"], "produces">; process_items?: PluginManifest["process_items"] };

const projectViews = new WeakMap<object, Set<PluginManifestView>>();

export function bindProjectArtifacts(db: object, view: PluginManifestView): () => void {
  const views = projectViews.get(db) ?? new Set<PluginManifestView>();
  projectViews.set(db, views.add(view));
  return () => { views.delete(view); };
}

export function projectArtifactDeclaration(db: PluginRuntimeDatabase, version: ArtifactVersionRecord) {
  const id = version.producer_plugin_id;
  const sameType = (type: { artifact_type_id: string; schema_version: number }) => type.artifact_type_id === version.artifact_type_id && type.schema_version === version.schema_version;
  const host = HOST_ARTIFACT_PRODUCERS.find(row => row.plugin_id === id);
  if (host) {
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

function offlineReadManifest(db: PluginRuntimeDatabase, pluginId: string): PluginManifest | undefined {
  const record = pluginInstallRecords(db).get(pluginId);
  if (!record || record.state === "uninstalled") return undefined;
  const stored = installedReleaseManifest(db, record) ?? undefined;
  return installedManifestMatches(record, stored) ? stored : undefined;
}

function hostProducerDeclaration(pluginId: string): Declares | undefined {
  return HOST_ARTIFACT_PRODUCERS.filter(host => host.plugin_id === pluginId).map(host => ({ artifacts: { produces: host.produces } }))[0];
}

export function projectTypeDeclared(db: PluginRuntimeDatabase, restoring = false) {
  return (producer: { plugin_id: string }, type: { artifact_type_id: string; schema_version: number }, kind: "artifact" | "process_item"): string | null => {
    const store = kind === "artifact" ? "artifacts" : "process items";
    const system = systemOutputSource(producer.plugin_id);
    if (system) return kind === "process_item" && system.process_items.some(item => item.artifact_type_id === type.artifact_type_id && item.schema_version === type.schema_version)
      ? null : `${producer.plugin_id} does not declare ${store} of type ${type.artifact_type_id}@${type.schema_version}`;
    const views = [...projectViews.get(db) ?? []];
    let installed: PluginManifest | undefined, known = false;
    try {
      if (restoring) {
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

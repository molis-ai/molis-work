import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { contentAssetOf, isLibraryBodyMediaType, isLibraryKeptVersion, LIBRARY_BODY_MEDIA_TYPE, libraryBodyAsset, libraryOriginalAsset, type KeptContent, type KeptOriginal } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { openAssetBlob, readAssetBlobNow, type AssetReaderPorts } from "./asset-reader.js";

/** The fields of a 成果库 row that say where its body is and what it must be. */
export type VersionBodyRecord = Pick<ArtifactVersionRecord, "project_id" | "artifact_id" | "version_uuid" | "content_kind" | "content_ref" | "content_digest" | "media_type">;

const unavailable = () => new ActionError("actions.subject_unavailable", "Artifact version body unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });

/**
 * Opens the asset that holds a 成果库 version's body (`contentAssetOf`), for `caller`, through the one asset reader (C-11): an owner-kept version
 * is its owner's own asset. A body the 成果库 keeps itself (batch 111-3b) is handed out only when the asset is that very body: kept by the 成果库
 * (`system.artifacts`), in the row's project, for the row's line, as JSON or (a body restored as bytes) of the row's own media type, with the
 * digest the row records. Anything else is the version being unavailable, never another owner's or object's bytes; the reader then checks the
 * bytes against that digest as they are read.
 */
export function openVersionBody(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): BlobHandle {
  return openAssetBlob(ports, caller, bodyAssetOf(ports, record));
}

/** The body as JSON. A body whose bytes do not parse is not shown as some other content: the parse fails. */
export async function versionBodyJson(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await openVersionBody(ports, caller, record).bytes())) as unknown;
}

/**
 * The body as the 成果库's readers take it, an owner's or the 成果库's own alike: JSON when the asset is JSON; otherwise its media type, and its
 * bytes only when `bytes` is asked for (nothing else is read).
 */
export async function versionBodyContent(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord, read: { readonly bytes: boolean } = { bytes: false }): Promise<KeptContent> {
  const handle = openVersionBody(ports, caller, record);
  if (handle.info.media_type === LIBRARY_BODY_MEDIA_TYPE) return { json: JSON.parse(new TextDecoder().decode(await handle.bytes())) as unknown };
  return { media_type: handle.info.media_type, bytes: read.bytes ? await handle.bytes() : null };
}

/**
 * The body of a version the 成果库 keeps itself, as JSON, read at once under the same checks for a reader that answers synchronously (a delivery's
 * review card names the file it will send before the call runs). An owner-kept version is not read this way.
 */
export function libraryBodyJsonNow(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): unknown {
  if (!isLibraryKeptVersion(record)) throw unavailable();
  return JSON.parse(new TextDecoder().decode(readAssetBlobNow(ports, caller, bodyAssetOf(ports, record, true)))) as unknown;
}

/**
 * Opens the original over the inline size that a library-kept version's body names (`original_file` with its digest and size, batch 111-3b), for
 * `caller`, through the one asset reader (C-11). It is handed out only when the asset is that very original: kept by the 成果库, in the row's
 * project, for the row's line, of the media type, digest and size the body records. Anything else is the version being unavailable, never
 * another owner's, object's or file's bytes; the reader then checks the bytes against that digest as they are read.
 */
export function openLibraryOriginal(ports: AssetReaderPorts, caller: ActionCallContext, record: LibraryOriginalRecord,
  original: Pick<KeptOriginal, "mime" | "sha256" | "size_bytes">): BlobHandle {
  if (!isLibraryKeptVersion(record)) throw unavailable();
  const expected = libraryOriginalAsset(record, original.mime), kept = openAssetBlobStore(ports.homeDirectory).record(expected.asset_uuid);
  if (!kept || kept.owner !== expected.owner || kept.partition_id !== expected.partition_id || kept.object_id !== expected.object_id
    || kept.media_type !== expected.media_type || kept.sha256 !== original.sha256 || kept.size !== original.size_bytes) throw unavailable();
  return openAssetBlob(ports, caller, expected.asset_uuid);
}

/** The fields of a 成果库 row that say which original it names. */
export type LibraryOriginalRecord = Pick<ArtifactVersionRecord, "project_id" | "artifact_id" | "version_uuid" | "content_kind" | "content_ref">;

/** Which asset holds the body, once a library-kept one is that very body (see `openVersionBody`); `json`: only a JSON one. */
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

import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { contentAssetOf, libraryBodyAsset } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { openAssetBlob, type AssetReaderPorts } from "./asset-reader.js";

/** The fields of a 成果库 row that say where its body is and what it must be. */
export type VersionBodyRecord = Pick<ArtifactVersionRecord, "project_id" | "artifact_id" | "version_uuid" | "content_kind" | "content_ref" | "content_digest">;

const unavailable = () => new ActionError("actions.subject_unavailable", "Artifact version body unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });

/**
 * Opens the asset that holds a 成果库 version's body (`contentAssetOf`), for `caller`, through the one asset reader (C-11): an owner-kept version
 * is its owner's own asset. A body the 成果库 keeps itself (batch 111-3b) is handed out only when the asset is that very body: kept by the 成果库
 * (`system.artifacts`), in the row's project, for the row's line, as JSON, with the digest the row records. Anything else is the version being
 * unavailable, never another owner's or object's bytes; the reader then checks the bytes against that digest as they are read.
 */
export function openVersionBody(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): BlobHandle {
  const asset = contentAssetOf(record);
  if (!asset) throw unavailable();
  if (asset !== record.version_uuid) {
    const expected = libraryBodyAsset(record), kept = openAssetBlobStore(ports.homeDirectory).record(asset);
    if (!kept || kept.owner !== expected.owner || kept.partition_id !== expected.partition_id || kept.object_id !== expected.object_id
      || kept.media_type !== expected.media_type || `sha256:${kept.sha256}` !== record.content_digest) throw unavailable();
  }
  return openAssetBlob(ports, caller, asset);
}

/** The body as JSON. A body whose bytes do not parse is not shown as some other content: the parse fails. */
export async function versionBodyJson(ports: AssetReaderPorts, caller: ActionCallContext, record: VersionBodyRecord): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await openVersionBody(ports, caller, record).bytes())) as unknown;
}

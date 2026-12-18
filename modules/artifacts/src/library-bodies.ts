import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AssetOwner } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { ArtifactVersionRecord, ReferencedArtifactContent } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACTS_PLUGIN_ID } from "./artifact-provider.js";
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, normalizeArtifactPayload } from "./content.js";

/**
 * Versions the 成果库 keeps itself (batch 111-3b, publish-and-reference 第 5、6 步 item 4: a person's imported files, versions restored from a
 * work-asset bundle) keep their body in the Home's asset store, owned by the 成果库 (`system.artifacts`). The row stays the fact: a reference whose
 * `content_ref` is the body's asset UUID, with the digest and size of the body. The row is not owner-kept (`isOwnerKeptVersion`), so it is
 * replicated with the library and the kept-version rebuild never touches it.
 */
export const LIBRARY_BODY_MEDIA_TYPE = "application/json";

/**
 * The asset that holds one library-kept version's body in one project. Asset UUIDs are the Home's and one asset lives in one partition, so the
 * same version in two projects has two bodies. Spelled like a UUID.
 */
export function libraryBodyUuid(projectId: string, versionUuid: string): string {
  const hex = createHash("sha256").update(`molis.library-body\0${projectId}\0${versionUuid}`).digest("hex");
  return uuidFromDigest(hex);
}

/** Whether a 成果库 version keeps its body in the store, owned by the 成果库 itself. */
export function isLibraryKeptVersion(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "content_kind" | "content_ref">): boolean {
  return record.content_kind === "reference" && record.content_ref === libraryBodyUuid(record.project_id, record.version_uuid);
}

/** What the asset holding a library-kept body must say of itself: the 成果库's, in the row's project, for the row's line. */
export function libraryBodyAsset(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">): {
  readonly asset_uuid: string; readonly owner: AssetOwner; readonly partition_id: string; readonly object_id: string; readonly media_type: string;
} {
  return { asset_uuid: libraryBodyUuid(record.project_id, record.version_uuid), owner: ARTIFACTS_PLUGIN_ID, partition_id: record.project_id,
    object_id: record.artifact_id, media_type: LIBRARY_BODY_MEDIA_TYPE };
}

/**
 * A body the 成果库 keeps itself: the asset to put (canonical JSON of what would have been the inline payload) and the content to register the row
 * with once it is kept. The digest and size are those an inline row of the same payload would record.
 */
export function libraryBodyOf(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, payload: unknown): {
  readonly asset: ReturnType<typeof libraryBodyAsset> & { readonly content: Uint8Array };
  readonly content: ReferencedArtifactContent;
} {
  const serialized = canonicalArtifactJson(normalizeArtifactPayload(payload)), asset = libraryBodyAsset(record);
  return { asset: { ...asset, content: new TextEncoder().encode(serialized) },
    content: { kind: "reference", content_ref: asset.asset_uuid, digest: artifactContentDigest(serialized), size_bytes: artifactContentSize(serialized) } };
}

import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ArtifactVersionRecord, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";

/**
 * Versions an owner keeps in its own library (batch 111, publish-and-reference §2) are only indexed in the 成果库: one row per version with
 * `content_kind: "reference"`, no content, the owner's UUID, and what it looked like when it was fixed. The index is rebuilt from the owner
 * on each device and is never replicated as a fact; what the person did in the 成果库 (archiving) stays on the row through a rebuild.
 */

/** The 成果库 line of one of an owner's objects: the same object, wherever it moves, is the same line. Spelled like a UUID. */
export function ownerLineId(owner: string, objectKind: string, objectId: string): string {
  const hex = createHash("sha256").update(`molis.fixed-line\0${owner}\0${objectKind}\0${objectId}`).digest("hex");
  return uuidFromDigest(hex);
}

export interface OwnerVersionIndexInput {
  readonly project_id: string;
  readonly owner_plugin_id: string;
  readonly owner_binding_signature: string;
  /** Who the version is recorded as made by in the 成果库: the caller of the pin, or the person for a rebuild. */
  readonly actor_id: string;
  readonly version: PluginFixedVersion;
}

/** The registration that indexes one owner-kept version. An object with no revision of its own stands at its content's digest. */
export function ownerVersionRegistration(input: OwnerVersionIndexInput): RegisterArtifactVersionInput {
  const version = input.version;
  return {
    project_id: input.project_id, actor_id: input.actor_id, version_uuid: version.version_uuid,
    artifact_id: ownerLineId(input.owner_plugin_id, version.object_kind, version.object_id), version: version.ordinal,
    artifact_type_id: version.artifact_type_id, schema_version: version.schema_version,
    producer: { plugin_id: input.owner_plugin_id, binding_signature: input.owner_binding_signature },
    content: { kind: "reference", content_ref: version.version_uuid, digest: `sha256:${version.sha256}`, size_bytes: version.size },
    origin: { kind: "pinned", subject: { kind: version.object_kind, id: version.object_id }, revision: version.source_revision ?? version.sha256 },
    title: version.title, media_type: version.media_type, supersedes_version: null,
  };
}

/** Whether a 成果库 version is an owner-kept one, read by its UUID from the owner rather than from the row. */
export function isOwnerKeptVersion(record: Pick<ArtifactVersionRecord, "content_kind" | "content_ref" | "version_uuid">): boolean {
  return record.content_kind === "reference" && record.content_ref === record.version_uuid;
}

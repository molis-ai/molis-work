import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ArtifactVersionRecord, FixedVersionRecord, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactErrors } from "./errors.js";
import { normalizeRegistration } from "./registration.js";
import { isLibraryKeptVersion } from "./library-bodies.js";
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
  readonly version: PluginFixedVersion;
}

/** The registration that indexes one owner-kept version. An object with no revision of its own stands at its content's digest. */
export function ownerVersionRegistration(input: OwnerVersionIndexInput): RegisterArtifactVersionInput {
  const version = input.version;
  return {
    project_id: input.project_id, actor_id: version.fixed_by, version_uuid: version.version_uuid,
    artifact_id: ownerLineId(input.owner_plugin_id, version.object_kind, version.object_id), version: version.ordinal,
    artifact_type_id: version.artifact_type_id, schema_version: version.schema_version,
    producer: { plugin_id: input.owner_plugin_id, binding_signature: input.owner_binding_signature },
    content: { kind: "reference", content_ref: version.version_uuid, digest: `sha256:${version.sha256}`, size_bytes: version.size },
    origin: { kind: "pinned", subject: { kind: version.object_kind, id: version.object_id }, revision: version.source_revision ?? version.sha256 },
    // The 成果库 lists by title and refuses none; an owner that gave none is listed by its object.
    title: version.title.trim() || version.object_id, media_type: version.media_type, supersedes_version: null,
  };
}

/**
 * Refuses a record the 成果库 could not list, with its own rule and reason. Asked before a version is fixed or taken from another device, so
 * what an owner holds is always something the library shows.
 */
export function assertOwnerVersionListable(version: PluginFixedVersion, owner: string): void {
  if (version.size < 1) throw artifactErrors.content_invalid("No content to pin", { key: "workbench.artifacts.error.content-empty" });
  normalizeRegistration<ArtifactVersionRecord>(ownerVersionRegistration({ project_id: "check", owner_plugin_id: owner, owner_binding_signature: owner, version }),
    { library: true, readOwner: stored => stored });
}

/** The `content_ref` prefix used for restored work-asset versions whose body was left out of the bundle. */
export const UNAVAILABLE_CONTENT_PREFIX = "unavailable://";

/** Whether a 成果库 version is an owner-kept one, read by its UUID from the owner rather than from the row. */
export function isOwnerKeptVersion(record: Pick<FixedVersionRecord, "content_kind" | "content_ref" | "version_uuid">): boolean {
  return record.content_kind === "reference" && record.content_ref === record.version_uuid;
}

/** Whether a 成果库 version is a restored `unavailable://` placeholder whose body was not included in the bundle. */
export function isUnavailablePlaceholderVersion(record: Pick<FixedVersionRecord, "content_kind" | "content_ref">): boolean {
  return record.content_kind === "reference" && typeof record.content_ref === "string" && record.content_ref.startsWith(UNAVAILABLE_CONTENT_PREFIX);
}

/**
 * Which asset holds a 成果库 version's body: the owner's own version for an owner-kept one, the 成果库's body for a library-kept one (batch
 * 111-3b); null when the row names none (the `unavailable://` placeholder of a restored bundle, or a process item, which holds its content).
 */
export function contentAssetOf(record: Pick<FixedVersionRecord, "project_id" | "content_kind" | "content_ref" | "version_uuid">): string | null {
  if (isOwnerKeptVersion(record)) return record.version_uuid;
  if (isLibraryKeptVersion(record)) return record.content_ref;
  return null;
}

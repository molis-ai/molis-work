import type {
  ArtifactScope,
  FixedVersionCommandApi,
  FixedVersionRecord,
  RecordFixedVersionInput,
  ReferencedArtifactContent,
} from "@molis-ai/molis-work-contracts/modules/artifacts";

import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, normalizeArtifactPayload } from "./content.js";
import { artifactErrors } from "./errors.js";
import { libraryBodyUuid } from "./library-bodies.js";
import { libraryFields, nonNegativeInteger, normalizedDigest, normalizedMetadata, positiveInteger, requiredText } from "./validation.js";

/** What a registration is checked against: whether it is the 成果库 (which also records origin and title), and how an owner reads. */
interface RegistrationContext {
  library: boolean;
  readOwner(stored: string, scope: ArtifactScope): string;
}

/** A registration checked and shaped into the version it will be written as; the store's own rules (identity, order) apply after. */
export function normalizeRegistration<R extends FixedVersionRecord>(
  input: Parameters<FixedVersionCommandApi<R, RecordFixedVersionInput>["registerVersion"]>[0],
  { library, readOwner }: RegistrationContext,
): Omit<R, "created_at"> {
  const projectId = requiredText(input.project_id, "project_id");
  const artifactId = requiredText(input.artifact_id, "artifact_id");
  const actorId = requiredText(input.actor_id, "actor_id");
  const artifactTypeId = requiredText(input.artifact_type_id, "artifact_type_id");
  const version = positiveInteger(input.version, "version");
  const schemaVersion = positiveInteger(input.schema_version, "schema_version");
  const pluginId = requiredText(input.producer?.plugin_id, "producer.plugin_id");
  const bindingSignature = requiredText(
    input.producer?.binding_signature,
    "producer.binding_signature",
  );
  const scope = input.scope ?? "personal";
  if (scope !== "personal" && scope !== "team_project") {
    throw artifactErrors.scope_invalid("Invalid artifact scope", { key: "common.error.invalid" });
  }
  if (scope === "team_project" && input.team_share_authorized !== true) {
    throw artifactErrors.team_share_not_authorized("Team project sharing lacks explicit authorization", { key: "workbench.artifacts.error.team-permission-required" });
  }

  const ownerActorId = ownerOf(input, scope, actorId, readOwner);
  // A 成果 is a reference to its body (batch 111-3b); only a process item keeps its content in its row.
  if (library && input.content?.kind !== "reference") throw artifactErrors.content_invalid("Library version must reference its body", { key: "common.error.invalid" });

  let payload: FixedVersionRecord["payload"] = null;
  let contentRef: string | null = null;
  let digest: string;
  let sizeBytes: number;
  let availability: FixedVersionRecord["availability"] = "available";
  if (input.content.kind === "inline") {
    try {
      payload = normalizeArtifactPayload(input.content.payload);
    } catch (failure) {
      throw artifactErrors.payload_invalid("Inline artifact payload is not JSON-serializable", { key: "common.error.invalid" }, {
        cause: failure instanceof Error ? failure.message : String(failure),
      });
    }
    const serialized = canonicalArtifactJson(payload);
    digest = artifactContentDigest(serialized);
    sizeBytes = artifactContentSize(serialized);
  } else if (input.content.kind === "reference") {
    contentRef = requiredText(input.content.content_ref, "content.content_ref");
    digest = normalizedDigest(input.content.digest, "content.digest");
    sizeBytes = nonNegativeInteger(input.content.size_bytes, "content.size_bytes");
    if (input.content.observed_digest) {
      const observed = normalizedDigest(input.content.observed_digest, "content.observed_digest");
      if (observed !== digest) {
        throw artifactErrors.hash_mismatch("Observed artifact digest differs from the declared digest", { key: "common.error.invalid" });
      }
    }
    if (input.content.available === false) {
      availability = "unavailable";
    }
  } else {
    throw artifactErrors.content_invalid("Invalid artifact content kind", { key: "common.error.invalid" });
  }
  if (input.expected_digest) {
    const expected = normalizedDigest(input.expected_digest, "expected_digest");
    if (expected !== digest) {
      throw artifactErrors.hash_mismatch("Artifact digest differs from the expected digest", { key: "common.error.invalid" });
    }
  }

  if (input.content.kind === "reference") assertReferenceNamesItsBody(input.version_uuid, contentRef!, input.content.available, projectId, library);
  // A version the 成果库 stores itself is named by what it is: the same line, version and content give the same UUID on every device, so
  // two devices that registered it apart agree without a second step. Different content under the same version is refused anyway.
  const versionUuid = input.version_uuid === undefined ? derivedVersionUuid(library, artifactId, version, digest) : assetUuidOf(input.version_uuid);
  const base: Omit<FixedVersionRecord, "created_at"> = {
    version_uuid: versionUuid,
    project_id: projectId,
    artifact_id: artifactId,
    version,
    artifact_type_id: artifactTypeId,
    schema_version: schemaVersion,
    producer_plugin_id: pluginId,
    producer_binding_signature: bindingSignature,
    owner_actor_id: ownerActorId,
    content_kind: input.content.kind,
    payload,
    content_ref: contentRef,
    content_digest: digest,
    size_bytes: sizeBytes,
    metadata: normalizedMetadata(input.metadata),
    scope,
    availability,
    // The reader explains an unavailable reference from its availability. There is no additional reason from the owner.
    unavailable_reason: null,
    lifecycle_state: "active",
    supersedes_version: input.supersedes_version == null
      ? null
      : positiveInteger(input.supersedes_version, "supersedes_version"),
    created_by: actorId,
    archived_at: null,
    archived_by: null,
  };
  // The 成果库 also keeps what people see: where the version came from, its title and its real media type (A1).
  return (library ? { ...base, ...libraryFields(input) } : base) as Omit<R, "created_at">;
}

/**
 * Who a registration belongs to: the owner it names, else its producer. In a Home that names its owner every personal 成果
 * belongs to that person, so a registration naming anyone else as the owner of a personal version is refused.
 */
function ownerOf(input: Pick<RecordFixedVersionInput, "owner_actor_id">, scope: ArtifactScope, actorId: string,
  readOwner: RegistrationContext["readOwner"]): string {
  const named = input.owner_actor_id === undefined ? undefined : requiredText(input.owner_actor_id, "owner_actor_id");
  const owner = readOwner(named ?? actorId, scope);
  if (named !== undefined && owner !== named) {
    throw artifactErrors.owner_invalid("Personal artifact owner does not match the local owner", { key: "common.error.invalid" }, { owner_actor_id: named, home_owner: owner });
  }
  return owner;
}

/** The placeholder a restored bundle registers for content it did not bring; see `apps/local-host/src/work-assets.ts`. */
const UNAVAILABLE_CONTENT = "unavailable://";

/**
 * What a reference may name. In the 成果库 every version is a reference to its body (batch 111-3b), so the reference names that body and nothing
 * else: the owner's own version (an owner-kept one, indexed under the owner's UUID, never another), the body the 成果库 keeps itself for this
 * version in this project, or, for content that was not there when it was registered, the `unavailable://` placeholder, which points at no one's
 * version. Anything else (another version's asset, a plugin's asset, the body of another project, a file locator) is refused. A process item
 * keeps its own rule: when it names a version UUID and is available, it names that version.
 */
function assertReferenceNamesItsBody(versionUuid: unknown, contentRef: string, available: ReferencedArtifactContent["available"], projectId: string, library: boolean): void {
  if (!library) {
    if (available !== false && versionUuid !== undefined && versionUuid !== contentRef) {
      throw artifactErrors.content_invalid("Owner-kept artifact version UUID mismatch", { key: "common.error.invalid" });
    }
    return;
  }
  const placeholder = available === false && contentRef.startsWith(UNAVAILABLE_CONTENT);
  const named = available !== false && typeof versionUuid === "string"
    && (contentRef === versionUuid || contentRef === libraryBodyUuid(projectId, versionUuid));
  if (!placeholder && !named) throw artifactErrors.content_invalid("Library reference names no body of this version", { key: "common.error.invalid" });
}

function assetUuidOf(value: unknown): string {
  if (!isAssetUuid(value)) throw artifactErrors.content_invalid("Invalid artifact version UUID", { key: "common.error.invalid" });
  return value;
}

/**
 * The UUID a version the 成果库 stores itself is registered under, when the registration names none: its line, version and content's digest. A
 * library-kept version names its body by this UUID before it is registered (an import puts the body first), so the import works it out here.
 */
export function libraryVersionUuid(artifactId: string, version: number, digest: string): string {
  return derivedVersionUuid(true, artifactId, version, digest);
}

function derivedVersionUuid(library: boolean, artifactId: string, version: number, digest: string): string {
  const hex = createHash("sha256").update(`molis.stored-version\0${library ? "library" : "internal"}\0${artifactId}\0${version}\0${digest}`).digest("hex");
  return uuidFromDigest(hex);
}

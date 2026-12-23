import type {
  ArtifactConsumerType,
  ArtifactConsumptionCompatibility,
  ArtifactOrigin,
  ArtifactReference,
  ArtifactScope,
  ArtifactVersionRecord,
  FixedVersionCommandApi,
  FixedVersionRecord,
  RecordFixedVersionInput,
  ReferencedArtifactContent,
  RegisterArtifactVersionInput,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactErrors } from "./errors.js";
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, domainUuid, isLibraryKeptVersion, libraryBodyUuid, normalizeArtifactMetadata, normalizeArtifactPayload } from "./library-bodies.js";

export const MEDIA_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u;
export const UNSAFE_FILENAME_PATTERN = /[\\/\u0000-\u001f]/u;
/** The `content_ref` prefix used for restored work-asset versions whose body was left out of the bundle. */
export const UNAVAILABLE_CONTENT_PREFIX = "unavailable://";

/** One owner policy for both an already-read page and an exact-version lookup. */
export function versionConsumptionCompatibility(
  artifact: Pick<FixedVersionRecord, "version_uuid" | "artifact_type_id" | "schema_version" | "lifecycle_state" | "availability">,
  supportedTypes: readonly ArtifactConsumerType[],
): ArtifactConsumptionCompatibility {
  const reference = { version_uuid: artifact.version_uuid };
  if (artifact.lifecycle_state === "archived") return { artifact: reference, consumable: false, reason: "artifact_archived" };
  if (artifact.availability === "unavailable") return { artifact: reference, consumable: false, reason: "artifact_unavailable" };
  const compatible = supportedTypes.some(type => type.artifact_type_id === artifact.artifact_type_id && type.schema_version === artifact.schema_version);
  return { artifact: reference, consumable: compatible, reason: compatible ? "compatible_consumer" : "consumer_missing" };
}

export function requiredText(value: unknown, path: string, words: ActionErrorText = { key: "common.error.invalid" }): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw artifactErrors.input_invalid(`Missing required artifact field: ${path}`, words, { path });
  return normalized;
}

export function normalizedMetadata(value: unknown): ArtifactVersionRecord["metadata"] {
  try {
    return normalizeArtifactMetadata(value);
  } catch (cause) {
    throw artifactErrors.metadata_invalid("Artifact metadata is not a JSON object", { key: "common.error.invalid" }, {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export function normalizedDigest(value: unknown, path: string): string {
  const digest = requiredText(value, path).toLowerCase();
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    throw artifactErrors.digest_invalid(`Expected a SHA-256 digest at ${path}`, { key: "common.error.invalid" }, { path });
  }
  return digest;
}

function integerField(value: unknown, path: string, min: number, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < min) {
    throw artifactErrors.input_invalid(`Expected a ${label} integer at ${path}`, { key: "common.error.invalid" }, { path });
  }
  return Number(value);
}

function boundedText(value: unknown, path: "origin.file_name" | "origin.revision", limit: number): string {
  const words: ActionErrorText = path === "origin.file_name"
    ? { key: "workbench.artifacts.error.filename-limit", args: { max: limit } }
    : { key: "common.error.invalid" };
  const text = requiredText(value, path, words);
  if (text.length > limit) throw artifactErrors.input_invalid(`Artifact field ${path} exceeds ${limit} characters`, words, { path });
  return text;
}

function originOf(value: unknown): ArtifactOrigin {
  const origin = value as Partial<ArtifactOrigin> | null | undefined;
  if (origin?.kind === "pinned") {
    const subject = (origin as { subject?: { kind?: unknown; id?: unknown } }).subject;
    return {
      kind: "pinned",
      subject: { kind: requiredText(subject?.kind, "origin.subject.kind"), id: requiredText(subject?.id, "origin.subject.id") },
      revision: boundedText((origin as { revision?: unknown }).revision, "origin.revision", 200),
    };
  }
  if (origin?.kind === "imported") {
    return { kind: "imported", file_name: boundedText((origin as { file_name?: unknown }).file_name, "origin.file_name", 255) };
  }
  throw artifactErrors.origin_invalid("Artifact lacks a pinned or imported origin", { key: "common.error.invalid" });
}

function traceOf(value: unknown): ArtifactReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw artifactErrors.input_invalid("Artifact trace must be an array", { key: "common.error.invalid" }, { path: "trace" });
  return value.map((item: { version_uuid?: unknown } | null, index) => {
    if (!isUuid(item?.version_uuid)) throw artifactErrors.input_invalid(`Invalid process item version UUID at trace[${index}]`, { key: "common.error.invalid" }, { path: `trace[${index}].version_uuid` });
    return { version_uuid: item.version_uuid };
  });
}

function libraryFields(value: unknown): Pick<ArtifactVersionRecord, "origin" | "title" | "media_type" | "trace"> {
  const input = value as Partial<RegisterArtifactVersionInput>;
  const mediaType = requiredText(input.media_type, "media_type").toLowerCase();
  if (!MEDIA_TYPE_PATTERN.test(mediaType)) throw artifactErrors.input_invalid("Invalid artifact media type", { key: "common.error.invalid" }, { path: "media_type" });
  return {
    origin: originOf(input.origin),
    title: requiredText(input.title, "title", { key: "workbench.artifacts.error.title-required" }),
    media_type: mediaType,
    trace: traceOf(input.trace),
  };
}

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
  const version = integerField(input.version, "version", 1, "positive");
  const schemaVersion = integerField(input.schema_version, "schema_version", 1, "positive");
  const pluginId = requiredText(input.producer?.plugin_id, "producer.plugin_id");
  const bindingSignature = requiredText(input.producer?.binding_signature, "producer.binding_signature");
  const scope = input.scope ?? "personal";
  if (scope !== "personal" && scope !== "team_project") throw artifactErrors.scope_invalid("Invalid artifact scope", { key: "common.error.invalid" });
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
    sizeBytes = integerField(input.content.size_bytes, "content.size_bytes", 0, "nonnegative");
    if (input.content.observed_digest && normalizedDigest(input.content.observed_digest, "content.observed_digest") !== digest) {
      throw artifactErrors.hash_mismatch("Observed artifact digest differs from the declared digest", { key: "common.error.invalid" });
    }
    if (input.content.available === false) availability = "unavailable";
  } else {
    throw artifactErrors.content_invalid("Invalid artifact content kind", { key: "common.error.invalid" });
  }
  if (input.expected_digest && normalizedDigest(input.expected_digest, "expected_digest") !== digest) {
    throw artifactErrors.hash_mismatch("Artifact digest differs from the expected digest", { key: "common.error.invalid" });
  }
  if (input.content.kind === "reference") assertReferenceNamesItsBody(input.version_uuid, contentRef!, input.content.available, projectId, library);
  const versionUuid = input.version_uuid === undefined ? derivedVersionUuid(library, artifactId, version, digest) : assetUuidOf(input.version_uuid);
  const base: Omit<FixedVersionRecord, "created_at"> = {
    version_uuid: versionUuid, project_id: projectId, artifact_id: artifactId, version,
    artifact_type_id: artifactTypeId, schema_version: schemaVersion,
    producer_plugin_id: pluginId, producer_binding_signature: bindingSignature, owner_actor_id: ownerActorId,
    content_kind: input.content.kind, payload, content_ref: contentRef, content_digest: digest, size_bytes: sizeBytes,
    metadata: normalizedMetadata(input.metadata), scope, availability, unavailable_reason: null, lifecycle_state: "active",
    supersedes_version: input.supersedes_version == null ? null : integerField(input.supersedes_version, "supersedes_version", 1, "positive"),
    created_by: actorId, archived_at: null, archived_by: null,
  };
  return (library ? { ...base, ...libraryFields(input) } : base) as Omit<R, "created_at">;
}

function ownerOf(input: Pick<RecordFixedVersionInput, "owner_actor_id">, scope: ArtifactScope, actorId: string, readOwner: RegistrationContext["readOwner"]): string {
  const named = input.owner_actor_id === undefined ? undefined : requiredText(input.owner_actor_id, "owner_actor_id");
  const owner = readOwner(named ?? actorId, scope);
  if (named !== undefined && owner !== named) {
    throw artifactErrors.owner_invalid("Personal artifact owner does not match the local owner", { key: "common.error.invalid" }, { owner_actor_id: named, home_owner: owner });
  }
  return owner;
}

/**
 * In the 成果库 every reference must name the owner's own version UUID, this version's library-kept body UUID, or an
 * `unavailable://` placeholder when unavailable (batch 111-3b). Process items only require matching when available.
 */
function assertReferenceNamesItsBody(versionUuid: unknown, contentRef: string, available: ReferencedArtifactContent["available"], projectId: string, library: boolean): void {
  if (!library) {
    if (available !== false && versionUuid !== undefined && versionUuid !== contentRef) {
      throw artifactErrors.content_invalid("Owner-kept artifact version UUID mismatch", { key: "common.error.invalid" });
    }
    return;
  }
  const placeholder = available === false && contentRef.startsWith(UNAVAILABLE_CONTENT_PREFIX);
  const named = available !== false && typeof versionUuid === "string"
    && (contentRef === versionUuid || contentRef === libraryBodyUuid(projectId, versionUuid));
  if (!placeholder && !named) throw artifactErrors.content_invalid("Library reference names no body of this version", { key: "common.error.invalid" });
}

function assetUuidOf(value: unknown): string {
  if (!isAssetUuid(value)) throw artifactErrors.content_invalid("Invalid artifact version UUID", { key: "common.error.invalid" });
  return value;
}

/** Deterministic UUID a library-kept version registers under when none is given, so imports can stage its body first. */
export function libraryVersionUuid(artifactId: string, version: number, digest: string): string {
  return derivedVersionUuid(true, artifactId, version, digest);
}

function derivedVersionUuid(library: boolean, artifactId: string, version: number, digest: string): string {
  return domainUuid("molis.stored-version", library ? "library" : "internal", artifactId, version, digest);
}

/** The 成果库 line of one of an owner's objects: the same object, wherever it moves, is the same line. */
export function ownerLineId(owner: string, objectKind: string, objectId: string): string {
  return domainUuid("molis.fixed-line", owner, objectKind, objectId);
}

export interface OwnerVersionIndexInput {
  readonly project_id: string;
  readonly owner_plugin_id: string;
  readonly owner_binding_signature: string;
  readonly version: PluginFixedVersion;
}

/** The registration that indexes one owner-kept version. An object with no revision of its own stands at its content's digest. */
export function ownerVersionRegistration(input: OwnerVersionIndexInput): RegisterArtifactVersionInput {
  const { version } = input;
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

/** Refuses a record the 成果库 could not list, with its own rule and reason. */
export function assertOwnerVersionListable(version: PluginFixedVersion, owner: string): void {
  if (version.size < 1) throw artifactErrors.content_invalid("No content to pin", { key: "workbench.artifacts.error.content-empty" });
  normalizeRegistration<ArtifactVersionRecord>(
    ownerVersionRegistration({ project_id: "check", owner_plugin_id: owner, owner_binding_signature: owner, version }),
    { library: true, readOwner: stored => stored },
  );
}

/** Whether a 成果库 version is an owner-kept one, read by its UUID from the owner rather than from the row. */
export function isOwnerKeptVersion(record: Pick<FixedVersionRecord, "content_kind" | "content_ref" | "version_uuid">): boolean {
  return record.content_kind === "reference" && record.content_ref === record.version_uuid;
}

/** Whether a 成果库 version is a restored `unavailable://` placeholder whose body was not included in the bundle. */
export function isUnavailablePlaceholderVersion(record: Pick<FixedVersionRecord, "content_kind" | "content_ref">): boolean {
  return record.content_kind === "reference" && typeof record.content_ref === "string" && record.content_ref.startsWith(UNAVAILABLE_CONTENT_PREFIX);
}

/** Which asset holds a 成果库 version's body (owner-kept or library-kept), or null for placeholders and process items. */
export function contentAssetOf(record: Pick<FixedVersionRecord, "project_id" | "content_kind" | "content_ref" | "version_uuid">): string | null {
  if (isOwnerKeptVersion(record)) return record.version_uuid;
  if (isLibraryKeptVersion(record)) return record.content_ref;
  return null;
}

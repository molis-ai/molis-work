import { UUID_PATTERN, isUuid } from "../platform/uuid.js";
import type { TextRef } from "../platform/ui-surface-types.js";
import type { PluginDataSectionSnapshot } from "../platform/plugin-data-specs.js";

// ── artifact-reference.ts ──

/**
 * One fixed version, named by its own UUID (batch 111): whichever line it is on, in whichever project, and whether the 成果库 stores it or
 * only indexes a version its owner keeps. Anything outside the 成果库 keeps this and reads the version back by it; the line and the number
 * shown next to it are facts of the version, not its name.
 */
export interface ArtifactReference {
  version_uuid: string;
}

/** The wire shape of an `ArtifactReference`. */
export const ARTIFACT_REFERENCE_SCHEMA = {
  type: "object", properties: { version_uuid: { type: "string", pattern: UUID_PATTERN } }, required: ["version_uuid"],
} as const;

// ── artifacts.ts ──

/** Above this size a document names its original in the per-project store. */
export const ARTIFACT_ORIGINAL_INLINE_MAX_BYTES = 6_000_000;

export type ArtifactJsonValue =
  | null
  | boolean
  | number
  | string
  | ArtifactJsonValue[]
  | { [key: string]: ArtifactJsonValue };

export type ArtifactMetadata = Record<string, ArtifactJsonValue>;
/** Every version is its owner's own. Data from outside (a bundle, another device) that names any other scope is refused. */
export type ArtifactScope = "personal";
export type ArtifactAvailability = "available" | "unavailable";
export type ArtifactLifecycleState = "active" | "archived";

export const ARTIFACT_SUBJECT_KIND = "artifact";

/** Imports a file into the caller's current project through its owner. */
export const ARTIFACT_FILE_IMPORT_ACTION = { capability_id: "artifacts.import.file", provider_id: "system.artifacts" } as const;

/**
 * An imported file or document in the 成果库 (specs/artifact-positioning A3): its type, and its original file as imported
 * (bytes for any file, or only the text when a text or external document import keeps no original). The 成果库 shows it; a plugin that continues from it reads it.
 */
export const IMPORTED_DOCUMENT_TYPE = "io.molis.work.document";
export const IMPORTED_DOCUMENT_SCHEMA_VERSION = 1;
export const IMPORTED_DOCUMENT_READ_TYPES = [{ artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION }];
export type ImportedDocumentWarning = Extract<TextRef, { readonly key: string }>;

export function isImportedDocumentVersion(artifact: Pick<FixedVersionRecord, "artifact_type_id" | "schema_version">): boolean {
  return artifact.artifact_type_id === IMPORTED_DOCUMENT_TYPE && artifact.schema_version === IMPORTED_DOCUMENT_SCHEMA_VERSION;
}

/**
 * `data_base64`: the original's bytes, kept in the version's body (up to 6 MB). `stored`: a bigger original, kept as the 成果库's own asset
 * for the version and read through the 成果库 (its file route, or the Host's reader); `text` then is the text read out of it, for a reader
 * that continues from text. Both are current shapes, chosen by the original's size (onboarding limits, 2026-10-22; batch 111-3b).
 */
export interface ImportedDocumentFile { filename: string; mime: string; data_base64?: string; stored?: { sha256: string; size_bytes: number }; text?: string }
/**
 * Read off the version's payload: the body the 成果库 keeps in the store, read for the one version asked for (batch 111-3b). A version whose body
 * was not read has no payload, and so no file.
 */
export function importedDocumentFile(artifact: Pick<FixedVersionRecord, "artifact_type_id" | "schema_version" | "availability" | "payload"> & { title: string } | null): ImportedDocumentFile | null {
  if (!artifact || !isImportedDocumentVersion(artifact) || artifact.availability !== "available" || artifact.payload === null) return null;
  const payload = artifact.payload as { content?: unknown; format?: unknown; original_file?: { filename?: unknown; mime?: unknown; data_base64?: unknown; sha256?: unknown; size_bytes?: unknown } } | null;
  const original = payload?.original_file;
  if (original && typeof original.filename === "string" && typeof original.mime === "string" && typeof original.data_base64 === "string") {
    return { filename: original.filename, mime: original.mime, data_base64: original.data_base64 };
  }
  if (original && typeof original.filename === "string" && typeof original.mime === "string" && typeof original.sha256 === "string"
    && /^[0-9a-f]{64}$/u.test(original.sha256) && Number.isSafeInteger(original.size_bytes) && Number(original.size_bytes) >= 0) {
    return { filename: original.filename, mime: original.mime, stored: { sha256: original.sha256, size_bytes: Number(original.size_bytes) },
      ...typeof payload?.content === "string" ? { text: payload.content } : {} };
  }
  if (typeof payload?.content !== "string") return null;
  const text = payload.format === "text";
  return { filename: `${artifact.title}.${text ? "txt" : "md"}`, mime: `${text ? "text/plain" : "text/markdown"}; charset=utf-8`, text: payload.content };
}

/** Whether a version can still be read and used: its content is here and nobody archived it. */
export function isUsableVersion(record: { readonly availability: string; readonly lifecycle_state: string } | null | undefined): boolean {
  return record?.availability === "available" && record.lifecycle_state === "active";
}

/** A subject names one immutable version: its UUID. */
export function artifactSubjectId(reference: ArtifactReference): string {
  if (!isUuid(reference.version_uuid)) throw new TypeError("Artifact subject requires the version's UUID");
  return reference.version_uuid;
}

/** The version a subject id names, or null when it is not one version's UUID (there is no implicit "latest"). */
export function parseArtifactSubjectId(subjectId: string): ArtifactReference | null {
  return isUuid(subjectId) ? { version_uuid: subjectId } : null;
}

/** Who produced a version: an installed plugin's UUID or a platform provider's id, stamped by the Host and never taken from a plugin's input. */
export interface ArtifactProducerIdentity {
  plugin_id: string;
}

export interface InlineArtifactContent {
  kind: "inline";
  payload: ArtifactJsonValue;
}

export interface ReferencedArtifactContent {
  kind: "reference";
  content_ref: string;
  /** Digest attested by the Storage/Blob adapter. */
  digest: string;
  size_bytes: number;
  /** Optional observed digest lets the Module reject a caller-side hash mismatch. */
  observed_digest?: string | null;
  available?: boolean;
}

export type ArtifactContentInput = InlineArtifactContent | ReferencedArtifactContent;

export interface ArtifactIdentityRecord {
  project_id: string;
  artifact_id: string;
  owner_actor_id: string;
  producer_plugin_id: string;
  created_at: string;
}

/** The fields every immutable version has, in the 成果库 and in process items alike. */
export interface FixedVersionRecord extends ArtifactReference {
  /** The line the version is on (one work object, one import) and its number on it: shown and grouped by, never what names it. */
  artifact_id: string;
  version: number;
  project_id: string;
  artifact_type_id: string;
  schema_version: number;
  producer_plugin_id: string;
  owner_actor_id: string;
  content_kind: ArtifactContentInput["kind"];
  payload: ArtifactJsonValue | null;
  content_ref: string | null;
  content_digest: string;
  size_bytes: number;
  metadata: ArtifactMetadata;
  scope: ArtifactScope;
  availability: ArtifactAvailability;
  unavailable_reason: string | null;
  lifecycle_state: ArtifactLifecycleState;
  supersedes_version: number | null;
  created_by: string;
  created_at: string;
  archived_at: string | null;
  archived_by: string | null;
}

/**
 * Where a 成果 came from (specs/artifact-positioning A1): one of the producer's work objects pinned at a revision, or a
 * file someone imported. The subject belongs to the producing plugin, so it names only the object's kind and id.
 */
export type ArtifactOrigin =
  | { kind: "pinned"; subject: { kind: string; id: string }; revision: string }
  | { kind: "imported"; file_name: string };

/**
 * One version in the 成果库: what people keep, cite and hand in. Every one is a reference to its body (batch 111-3b): its owner's own version, the
 * body the 成果库 keeps itself, or a placeholder for one that is not there. `payload` is only filled by a reader that read the body for one version.
 */
export interface ArtifactVersionRecord extends FixedVersionRecord {
  content_kind: "reference";
  origin: ArtifactOrigin;
  /** What people see in lists and links; never guessed from the payload. */
  title: string;
  /** The real media type of the content, e.g. `text/markdown`, `application/json`, `application/pdf`. */
  media_type: string;
  /** The process items this version was made from, newest first; each stays with the plugin that produced it. */
  trace: ArtifactReference[];
}

/** Exchange data plugins hand to each other (A2): the same immutable versions, without a place in the 成果库. */
export type ProcessItemRecord = FixedVersionRecord;
/**
 * In a process item's metadata, `true`: its content is read back by the person acting directly (`isDirectHuman`) and by no one else. Its
 * producer says so as it records it: the materials service, of a snapshot of a credential file (C-03).
 */
export const PERSON_ONLY_ITEM = "person_only";

/** The fields every version is written with, in either store. */
export interface RecordFixedVersionInput {
  artifact_id: string;
  version: number;
  /**
   * The UUID the version already has: required for a version its owner keeps (the owner's). Otherwise it is worked out from the line, the
   * number and the content, so the same version has the same UUID on every device.
   */
  version_uuid?: string;
  project_id: string;
  /** Who produced this version (a person, a workflow, an Agent, an MCP client): provenance, kept as `created_by`. */
  actor_id: string;
  /**
   * Who the version belongs to; defaults to the producer. In a Home that names its owner (`homeOwner` of the module), every
   * personal 成果 belongs to that person whoever produced it, so a pin or an import passes the person here.
   */
  owner_actor_id?: string;
  artifact_type_id: string;
  schema_version: number;
  producer: ArtifactProducerIdentity;
  content: ArtifactContentInput;
  expected_digest?: string | null;
  metadata?: ArtifactMetadata;
  scope?: ArtifactScope;
  supersedes_version?: number | null;
}

export type RecordProcessItemInput = RecordFixedVersionInput;

/** A 成果库 version is registered as a reference to its body, never with inline content: only a process item keeps its content in its row. */
export interface RegisterArtifactVersionInput extends RecordFixedVersionInput {
  content: ReferencedArtifactContent;
  origin: ArtifactOrigin;
  title: string;
  media_type: string;
  trace?: ArtifactReference[];
}

export interface MarkArtifactUnavailableInput extends ArtifactReference {
  project_id: string;
  actor_id: string;
  reason: string;
}

export interface ArchiveArtifactVersionInput extends ArtifactReference {
  project_id: string;
  actor_id: string;
}

export interface FixedVersionResult<R extends FixedVersionRecord = FixedVersionRecord> {
  artifact: R;
  observed_event_cursor: number;
  replayed: boolean;
}

export type ArtifactVersionResult = FixedVersionResult<ArtifactVersionRecord>;
export type ProcessItemResult = FixedVersionResult<ProcessItemRecord>;

export interface ArtifactListQuery {
  /** An explicit page, up to 200 versions; omit for a complete owner-maintenance traversal. */
  limit?: number;
  offset?: number;
  artifact_type_id?: string;
  schema_version?: number;
  lifecycle_state?: ArtifactLifecycleState;
  availability?: ArtifactAvailability;
  /** A declaration set is filtered inside the owner, before paging or reading content. */
  supported_types?: readonly ArtifactConsumerType[];
  /** Only versions that belong to this person; platform consumers supply their trusted actor. */
  owner_actor_id?: string;
  /** Only versions of lines the platform recorded this plugin as producing. */
  producer_plugin_id?: string;
}

export interface ArtifactConsumerType {
  artifact_type_id: string;
  schema_version: number;
}

export interface ArtifactConsumptionCompatibility {
  artifact: ArtifactReference;
  consumable: boolean;
  reason: "compatible_consumer" | "consumer_missing" | "artifact_unavailable" | "artifact_archived";
}

export interface FixedVersionQueryApi<R extends FixedVersionRecord> {
  getArtifactVersion(projectId: string, reference: ArtifactReference): R | null;
  /** Reads a version strictly by UUID without triggering owner-kept index reconciliation writes. */
  peekArtifactVersion?(projectId: string, reference: ArtifactReference): R | null;
  /** One version by its line and number on it: for the 成果库's own lists and for rows that still record a line (batch 111 transition). */
  getLineVersion(projectId: string, artifactId: string, version: number): R | null;
  listArtifactVersions(projectId: string, artifactId: string): R[];
  latestArtifactVersion(projectId: string, artifactId: string): R | null;
  listArtifacts(projectId: string, query?: ArtifactListQuery): R[];
  /** Exact existence only, without loading content; at most 200 fixed references. */
  existingReferences(projectId: string, references: readonly ArtifactReference[]): ArtifactReference[];
  consumptionCompatibility(
    projectId: string,
    reference: ArtifactReference,
    supportedTypes: ArtifactConsumerType[],
  ): ArtifactConsumptionCompatibility;
}

// The store validates and normalizes these open JSON fields when it writes a version; a store that takes only references takes no payload.
type RegistrationContent<C> = C extends InlineArtifactContent ? { kind: "inline"; payload: unknown } : C;
type FixedVersionRegistrationInput<I extends RecordFixedVersionInput> = Omit<I, "content" | "metadata"> & {
  content: RegistrationContent<I["content"]>;
  metadata?: unknown;
};

export interface FixedVersionCommandApi<R extends FixedVersionRecord, I extends RecordFixedVersionInput> {
  /** Runs at the end of a new version's synchronous write transaction. Replays do not insert a version. */
  registerVersion(input: FixedVersionRegistrationInput<I>, options?: { beforeCommit?: () => void }): FixedVersionResult<R>;
  markUnavailable(input: MarkArtifactUnavailableInput): FixedVersionResult<R>;
  archiveVersion(input: ArchiveArtifactVersionInput): FixedVersionResult<R>;
}

/** What an owner answers about the versions it keeps itself (batch 111): all of them, or that it cannot be read now. */
export type KeptVersionsAnswer =
  | { readonly unavailable: true; readonly reason: string }
  | { readonly versions: readonly import("../platform/plugin-fixed-versions.js").PluginFixedVersion[] };

/** What one answer changed: versions listed, taken off, and left out because the library cannot list their record. */
export interface KeptVersionsReconciled { readonly added: number; readonly removed: number; readonly skipped: number }

/** The 成果库's index of versions their owners keep (batch 111): rebuilt from each owner, never replicated. */
export interface KeptVersionIndexApi {
  /** The owners whose kept versions this project indexes now. */
  keptVersionOwners(projectId: string): string[];
  reconcileOwnerVersions(projectId: string, ownerPluginId: string, answer: KeptVersionsAnswer): KeptVersionsReconciled;
}

export type ArtifactsQueryApi = FixedVersionQueryApi<ArtifactVersionRecord>;
export type ArtifactsCommandApi = FixedVersionCommandApi<ArtifactVersionRecord, RegisterArtifactVersionInput> & KeptVersionIndexApi;

export interface ArtifactsApplicationApi {
  query: ArtifactsQueryApi;
  commands: ArtifactsCommandApi;
}

/** The process items store (A2): kept apart from the 成果库, written without an origin or title. */
export interface ProcessItemsApplicationApi {
  query: FixedVersionQueryApi<ProcessItemRecord>;
  commands: FixedVersionCommandApi<ProcessItemRecord, RecordProcessItemInput>;
}

/**
 * The work-assets bundle (`molis-work-assets`): the versions of a shared project one person explicitly selected, exported by the collaboration
 * server and restored into a new project by the Host (batch 111-3b). Each version carries its body itself, or says why it does not. There is one
 * version of the format; a restore refuses any other (pre-1.0, no older bundles).
 */
export const WORK_ASSET_BUNDLE_FORMAT = "molis-work-assets";
export const WORK_ASSET_BUNDLE_VERSION = 2;
/** The most bytes one version may bring (its body, and an imported file's original beside it): what one sync attachment may hold. */
export const WORK_ASSET_VERSION_MAX_BYTES = 96 * 1024 * 1024;
/** The most bytes a bundle may bring in all, so the bundle stays well inside one JavaScript string. */
export const WORK_ASSET_BUNDLE_MAX_BYTES = 256 * 1024 * 1024;

/** Why a version came without its body: over the per-version limit, past the bundle's limit, or not readable when it was exported. */
export type WorkAssetLeftOut = "too_large" | "bundle_full" | "unavailable";

/**
 * A version's body in the bundle. `json`: the body as JSON, and for an imported file whose original is kept beside its body, that original's
 * bytes; `bytes`: a body that is not JSON (an owner's picture), of the entry's media type; `unavailable`: no body, and why.
 */
export type WorkAssetContent =
  | { readonly kind: "json"; readonly payload: ArtifactJsonValue; readonly original?: { readonly data_base64: string } }
  | { readonly kind: "bytes"; readonly data_base64: string }
  | { readonly kind: "unavailable"; readonly reason: WorkAssetLeftOut };

/** One version as the bundle records it: its identity, producer and presentation, and its body with the digest and size it was fixed with. */
export interface WorkAssetVersion {
  readonly version_uuid: string;
  readonly artifact_id: string;
  readonly version: number;
  readonly artifact_type_id: string;
  readonly schema_version: number;
  readonly owner_actor_id: string;
  readonly producer: ArtifactProducerIdentity;
  readonly content: WorkAssetContent;
  readonly content_digest: string;
  readonly size_bytes: number;
  readonly metadata: ArtifactMetadata;
  readonly scope: ArtifactScope;
  readonly origin: ArtifactOrigin;
  readonly title: string;
  readonly media_type: string;
  readonly trace: readonly ArtifactReference[];
  readonly availability: ArtifactAvailability;
  readonly lifecycle_state: ArtifactLifecycleState;
  readonly supersedes_version: null;
}

/** A whole bundle: the project it came from, its plugins' data sections, and the versions. */
export interface WorkAssetBundle {
  readonly format: typeof WORK_ASSET_BUNDLE_FORMAT;
  readonly version: typeof WORK_ASSET_BUNDLE_VERSION;
  readonly source_project_id: string;
  readonly title: string;
  readonly sections: readonly PluginDataSectionSnapshot[];
  readonly artifacts: readonly WorkAssetVersion[];
  /** Each version's producer, and whether its body has to be brought back from its source (it came without one). */
  readonly dependencies: ReadonlyArray<{ readonly plugin_id: string; readonly credential_required: boolean }>;
}

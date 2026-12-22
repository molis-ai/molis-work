import { createHash } from "node:crypto";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, type ArtifactJsonValue, type ArtifactMetadata, type ArtifactVersionRecord, type FixedVersionRecord, type ReferencedArtifactContent } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AssetOwner } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { ARTIFACTS_PLUGIN_ID } from "./artifact-provider.js";
import { artifactErrors } from "./errors.js";

/** Internal SHA-256 hex digest helper shared across content hashing, imports, sync, and domain-scoped UUID derivation. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Deterministic UUID derived from a domain tag and NUL-separated parts. */
export function domainUuid(domain: string, ...parts: Array<string | number>): string {
  return uuidFromDigest(sha256Hex([domain, ...parts].join("\0")));
}

function normalizedValue(value: unknown): ArtifactJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number in artifact data");
    return value;
  }
  if (Array.isArray(value)) return value.map(normalizedValue);
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Expected a plain object in artifact data");
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([key, item]) => [key, normalizedValue(item)]),
    );
  }
  throw new TypeError("Artifact value is not JSON-serializable");
}

export function normalizeArtifactPayload(value: unknown): ArtifactJsonValue {
  return normalizedValue(value);
}

export function normalizeArtifactMetadata(value: unknown): ArtifactMetadata {
  const normalized = normalizedValue(value ?? {});
  if (!normalized || Array.isArray(normalized) || typeof normalized !== "object") {
    throw new TypeError("Artifact metadata must be a JSON object");
  }
  return normalized;
}

export function canonicalArtifactJson(value: ArtifactJsonValue): string {
  return canonicalJsonText(normalizedValue(value), "null");
}

export function artifactContentDigest(serializedContent: string): string {
  return `sha256:${sha256Hex(serializedContent)}`;
}

export function artifactContentSize(serializedContent: string): number {
  return Buffer.byteLength(serializedContent, "utf8");
}

/**
 * Versions the 成果库 keeps itself (batch 111-3b: imported files, versions restored from a work-asset bundle) keep their body
 * in the Home's asset store, owned by `system.artifacts`. Readers tell JSON bodies from raw-byte bodies by the asset's media type.
 */
export const LIBRARY_BODY_MEDIA_TYPE = "application/json";

/** Asset UUID holding one library-kept version's body in one project. */
export function libraryBodyUuid(projectId: string, versionUuid: string): string {
  return domainUuid("molis.library-body", projectId, versionUuid);
}

/** Whether a 成果库 version keeps its body in the store, owned by the 成果库 itself. */
export function isLibraryKeptVersion(record: Pick<FixedVersionRecord, "project_id" | "version_uuid" | "content_kind" | "content_ref">): boolean {
  return record.content_kind === "reference" && record.content_ref === libraryBodyUuid(record.project_id, record.version_uuid);
}

/** What an asset the 成果库 keeps for one of its versions must say of itself: the 成果库's, in the row's project, for the row's line. */
export interface LibraryAsset {
  readonly asset_uuid: string; readonly owner: AssetOwner; readonly partition_id: string; readonly object_id: string; readonly media_type: string;
}

export function libraryBodyAsset(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, mediaType = LIBRARY_BODY_MEDIA_TYPE): LibraryAsset {
  return { asset_uuid: libraryBodyUuid(record.project_id, record.version_uuid), owner: ARTIFACTS_PLUGIN_ID, partition_id: record.project_id,
    object_id: record.artifact_id, media_type: mediaType };
}

/** Whether a library-kept body's asset may be of this media type: JSON, or the row's own media type for a body kept as bytes. */
export function isLibraryBodyMediaType(record: Pick<ArtifactVersionRecord, "media_type">, mediaType: string): boolean {
  return mediaType === LIBRARY_BODY_MEDIA_TYPE || mediaType === record.media_type;
}

/** Asset UUID holding an imported file's original bigger than `ARTIFACT_ORIGINAL_INLINE_MAX_BYTES` for one library-kept version. */
export function libraryOriginalUuid(projectId: string, versionUuid: string): string {
  return domainUuid("molis.library-original", projectId, versionUuid);
}

/** What the asset holding a version's big original must say of itself: as its body's, with the original's own media type. */
export function libraryOriginalAsset(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, mime: string): LibraryAsset {
  return { ...libraryBodyAsset(record), asset_uuid: libraryOriginalUuid(record.project_id, record.version_uuid), media_type: mime };
}

/** An original a body names without holding it: kept as its own asset (`libraryOriginalAsset`). */
export interface KeptOriginal { readonly filename: string; readonly mime: string; readonly sha256: string; readonly size_bytes: number }

/**
 * The original an imported document's body names without holding its bytes, or null when it holds them (base64) or has none.
 * A body naming one in any other shape (bytes as well, malformed digest, size within inline limit) is refused.
 */
export function keptOriginalOf(body: unknown, refuse: () => Error): KeptOriginal | null {
  const original = body && typeof body === "object" && !Array.isArray(body) ? (body as { original_file?: unknown }).original_file : undefined;
  if (!original || typeof original !== "object" || Array.isArray(original) || !("sha256" in original)) return null;
  const { filename, mime, sha256, size_bytes } = original as Record<string, unknown>;
  if ("data_base64" in original || typeof filename !== "string" || typeof mime !== "string" || !mime || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(sha256)
    || typeof size_bytes !== "number" || !Number.isSafeInteger(size_bytes) || size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) throw refuse();
  return { filename, mime, sha256, size_bytes };
}

/** Canonical-JSON body asset and row reference content for a library-kept version. */
export function libraryBodyOf(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, payload: unknown): {
  readonly asset: LibraryAsset & { readonly content: Uint8Array };
  readonly content: ReferencedArtifactContent;
} {
  const serialized = canonicalArtifactJson(normalizeArtifactPayload(payload)), asset = libraryBodyAsset(record);
  return { asset: { ...asset, content: new TextEncoder().encode(serialized) },
    content: { kind: "reference", content_ref: asset.asset_uuid, digest: artifactContentDigest(serialized), size_bytes: artifactContentSize(serialized) } };
}

/** Raw-bytes body asset and row reference content for a library-kept version restored from a bundle as bytes. */
export function libraryBytesBodyOf(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id" | "media_type">, bytes: Uint8Array): {
  readonly asset: LibraryAsset & { readonly content: Uint8Array };
  readonly content: ReferencedArtifactContent;
} {
  if (record.media_type === LIBRARY_BODY_MEDIA_TYPE || bytes.byteLength < 1) throw artifactErrors.content_invalid("A JSON or empty body is not kept as bytes", { key: "common.error.invalid" });
  const asset = libraryBodyAsset(record, record.media_type);
  return { asset: { ...asset, content: bytes },
    content: { kind: "reference", content_ref: asset.asset_uuid, digest: `sha256:${sha256Hex(bytes)}`, size_bytes: bytes.byteLength } };
}

/** The writes of each 成果库 line under way in this process, by project and line. */
const lineWrites = new Map<string, Promise<void>>();

/** Runs one write of a 成果库 line after earlier writes of that line in this process finish, so a failing write cannot release another's staged assets. */
export async function withLibraryLine<T>(projectId: string, artifactId: string, run: () => Promise<T>): Promise<T> {
  const key = `${projectId}\0${artifactId}`, before = lineWrites.get(key) ?? Promise.resolve();
  let finish!: () => void;
  const turn = before.then(() => new Promise<void>(resolve => { finish = resolve; }));
  lineWrites.set(key, turn);
  try {
    await before;
    return await run();
  } finally {
    finish();
    if (lineWrites.get(key) === turn) lineWrites.delete(key);
  }
}

/** Runs one write spanning several lines in deterministic order so concurrent multi-line writes cannot deadlock. */
export async function withLibraryLines<T>(projectId: string, artifactIds: Iterable<string>, run: () => Promise<T>): Promise<T> {
  const lines = [...new Set(artifactIds)].sort();
  const take = (index: number): Promise<T> => index === lines.length ? run() : withLibraryLine(projectId, lines[index]!, () => take(index + 1));
  return take(0);
}

import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AssetOwner } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, type ArtifactVersionRecord, type ReferencedArtifactContent } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACTS_PLUGIN_ID } from "./artifact-provider.js";
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, normalizeArtifactPayload } from "./content.js";
import { artifactErrors } from "./errors.js";

/**
 * Versions the 成果库 keeps itself (batch 111-3b, publish-and-reference 第 5、6 步 item 4: a person's imported files, versions restored from a
 * work-asset bundle) keep their body in the Home's asset store, owned by the 成果库 (`system.artifacts`). The row stays the fact: a reference whose
 * `content_ref` is the body's asset UUID, with the digest and size of the body. The row is not owner-kept (`isOwnerKeptVersion`), so it is
 * replicated with the library and the kept-version rebuild never touches it. A body is JSON (what would have been the inline payload), or, for
 * a version restored from a bundle that brought it as bytes (an owner's picture), the bytes themselves, of the row's own media type: readers
 * tell the two apart by the asset's media type, as they do an owner's.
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

/** What an asset the 成果库 keeps for one of its versions must say of itself: the 成果库's, in the row's project, for the row's line. */
export interface LibraryAsset {
  readonly asset_uuid: string; readonly owner: AssetOwner; readonly partition_id: string; readonly object_id: string; readonly media_type: string;
}

/**
 * What the asset holding a library-kept body must say of itself: the 成果库's, in the row's project, for the row's line, as JSON, or, for a body
 * kept as bytes, of the media type given (the row's own, `isLibraryBodyMediaType`).
 */
export function libraryBodyAsset(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, mediaType = LIBRARY_BODY_MEDIA_TYPE): LibraryAsset {
  return { asset_uuid: libraryBodyUuid(record.project_id, record.version_uuid), owner: ARTIFACTS_PLUGIN_ID, partition_id: record.project_id,
    object_id: record.artifact_id, media_type: mediaType };
}

/** Whether a library-kept body's asset may be of this media type: JSON, or the row's own media type for a body kept as bytes. */
export function isLibraryBodyMediaType(record: Pick<ArtifactVersionRecord, "media_type">, mediaType: string): boolean {
  return mediaType === LIBRARY_BODY_MEDIA_TYPE || mediaType === record.media_type;
}

/**
 * The asset that holds the original of an imported file bigger than `ARTIFACT_ORIGINAL_INLINE_MAX_BYTES`, for one library-kept version in one
 * project (user 2026-12-17: the 成果库's own originals folder went away). Named like the body, under its own domain, so the body need not store
 * it: the body's `original_file` keeps the name, type, digest and size, and this UUID follows from the version. An original up to that size stays
 * in the body as base64. The same file imported twice is kept twice.
 */
export function libraryOriginalUuid(projectId: string, versionUuid: string): string {
  const hex = createHash("sha256").update(`molis.library-original\0${projectId}\0${versionUuid}`).digest("hex");
  return uuidFromDigest(hex);
}

/** What the asset holding a version's big original must say of itself: as its body's, with the original's own media type. */
export function libraryOriginalAsset(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, mime: string): LibraryAsset {
  return { ...libraryBodyAsset(record), asset_uuid: libraryOriginalUuid(record.project_id, record.version_uuid), media_type: mime };
}

/** An original a body names without holding it: kept as its own asset (`libraryOriginalAsset`). */
export interface KeptOriginal { readonly filename: string; readonly mime: string; readonly sha256: string; readonly size_bytes: number }

/**
 * The original an imported document's body names without holding its bytes, or null when it holds them (base64) or has none. A body that names
 * one in any other shape (bytes as well, a malformed digest, a size the body could have held) is refused, never read as having none.
 */
export function keptOriginalOf(body: unknown, refuse: () => Error): KeptOriginal | null {
  const original = body && typeof body === "object" && !Array.isArray(body) ? (body as { original_file?: unknown }).original_file : undefined;
  if (!original || typeof original !== "object" || Array.isArray(original) || !("sha256" in original)) return null;
  const { filename, mime, sha256, size_bytes } = original as Record<string, unknown>;
  if ("data_base64" in original || typeof filename !== "string" || typeof mime !== "string" || !mime || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(sha256)
    || typeof size_bytes !== "number" || !Number.isSafeInteger(size_bytes) || size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) throw refuse();
  return { filename, mime, sha256, size_bytes };
}

/**
 * A body the 成果库 keeps itself: the asset to put (canonical JSON of what would have been the inline payload) and the content to register the row
 * with once it is kept. The digest and size are those an inline row of the same payload would record.
 */
export function libraryBodyOf(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id">, payload: unknown): {
  readonly asset: LibraryAsset & { readonly content: Uint8Array };
  readonly content: ReferencedArtifactContent;
} {
  const serialized = canonicalArtifactJson(normalizeArtifactPayload(payload)), asset = libraryBodyAsset(record);
  return { asset: { ...asset, content: new TextEncoder().encode(serialized) },
    content: { kind: "reference", content_ref: asset.asset_uuid, digest: artifactContentDigest(serialized), size_bytes: artifactContentSize(serialized) } };
}

/**
 * A body the 成果库 keeps itself as bytes (a version restored from a bundle that brought it so): the asset to put, of the row's media type, and the
 * content to register the row with. The digest and size are the bytes' own, which an owner that kept the same bytes recorded too. A JSON body is
 * kept from its payload (`libraryBodyOf`), never as bytes.
 */
export function libraryBytesBodyOf(record: Pick<ArtifactVersionRecord, "project_id" | "version_uuid" | "artifact_id" | "media_type">, bytes: Uint8Array): {
  readonly asset: LibraryAsset & { readonly content: Uint8Array };
  readonly content: ReferencedArtifactContent;
} {
  if (record.media_type === LIBRARY_BODY_MEDIA_TYPE || bytes.byteLength < 1) throw artifactErrors.content_invalid("A JSON or empty body is not kept as bytes", { key: "common.error.invalid" });
  const asset = libraryBodyAsset(record, record.media_type);
  return { asset: { ...asset, content: bytes },
    content: { kind: "reference", content_ref: asset.asset_uuid, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size_bytes: bytes.byteLength } };
}

/** The writes of each 成果库 line under way in this process, by project and line. */
const lineWrites = new Map<string, Promise<void>>();

/**
 * Runs one write of a 成果库 line (put its assets, then register or let go of them) after the line's earlier writes in this process have
 * finished. Assets are named by version, so two writes of the same content into one line put the same assets: without taking turns, one that
 * fails could let go of what the other has just put and is about to register.
 */
export async function withLibraryLine<T>(projectId: string, artifactId: string, run: () => Promise<T>): Promise<T> {
  const key = `${projectId}\0${artifactId}`, before = lineWrites.get(key) ?? Promise.resolve();
  let finish!: () => void;
  const turn = before.then(() => new Promise<void>(resolve => { finish = resolve; }));
  lineWrites.set(key, turn);
  try {
    await before;
    return await run();
  } finally {
    // `turn`'s callback was attached to `before` ahead of the `await`, so it has run and set `finish` by now.
    finish();
    if (lineWrites.get(key) === turn) lineWrites.delete(key);
  }
}

/**
 * Runs one write that spans several lines of a project (a restore puts and registers every version of a bundle at once) after each line's
 * earlier writes in this process, taking the lines' turns one by one in a fixed order, so two such writes never wait on each other.
 */
export async function withLibraryLines<T>(projectId: string, artifactIds: Iterable<string>, run: () => Promise<T>): Promise<T> {
  const lines = [...new Set(artifactIds)].sort();
  const take = (index: number): Promise<T> => index === lines.length ? run() : withLibraryLine(projectId, lines[index]!, () => take(index + 1));
  return take(0);
}

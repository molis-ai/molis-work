import type { AssetBlobInfo, AssetOwner, AssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { SYNC_BLOB_MAX_BYTES, type SyncBlobReference, type SyncBlobSource, type SyncContentCodec } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { artifactErrors } from "./errors.js";
import { canonicalArtifactJson, isLibraryBodyMediaType, isLibraryKeptVersion, keptOriginalOf, LIBRARY_BODY_MEDIA_TYPE, libraryBodyAsset, libraryOriginalAsset, normalizeArtifactPayload, sha256Hex, withLibraryLine, type LibraryAsset } from "./library-bodies.js";
import { ARTIFACT_INLINE_ENCODING, validateFixedVersionBundle } from "./replication.js";

/** The other value of the bundle's `format`: how a 成果库 line travels, its bodies as attachments. */
const ARTIFACT_ATTACHED_ENCODING = { format: 2 } as const;

const invalidOriginal = () => artifactErrors.content_invalid("Synced original missing or inconsistent", { key: "common.error.invalid" });
const unavailableBody = () => artifactErrors.content_invalid("Library-kept body missing or inconsistent", { key: "workbench.artifacts.error.version-unavailable" });
const foreignBody = () => artifactErrors.hash_mismatch("Synced library body does not match its version", { key: "common.error.invalid" });
const invalidPayload = () => artifactErrors.payload_invalid("Invalid synced artifact payload", { key: "common.error.invalid" });

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidPayload();
  return value as Record<string, unknown>;
}

/**
 * The Home's asset store as this codec sees it: where the bodies the 成果库 keeps itself live, and the originals over the inline size
 * their bodies name (batch 111-3b). `put` keeps nothing unless `beforeEffect` still passes right before it would.
 */
export interface LibraryBodyStore {
  record(assetUuid: AssetUuid): (AssetBlobInfo & { readonly owner: AssetOwner; readonly partition_id: string; readonly object_id: string }) | null;
  /** The kept bytes in order; fails at the end when they are not the ones that were kept. */
  stream(assetUuid: AssetUuid): AsyncIterable<Uint8Array>;
  put(input: LibraryAsset & { readonly content: Uint8Array }, write: { readonly beforeEffect: () => void | Promise<void> }): Promise<unknown>;
  release(assetUuids: readonly AssetUuid[]): void;
}

type KeptAsset = { readonly asset: LibraryAsset; readonly reference: SyncBlobReference };
type KeptBody = KeptAsset & { readonly row: { readonly project_id: string; readonly version_uuid: string; readonly artifact_id: string; readonly media_type: string } };

/** A row whose body the 成果库 keeps itself, with the attachment digest/size it travels as. */
function keptBodyOf(projectId: unknown, version: Record<string, unknown>, mediaType = LIBRARY_BODY_MEDIA_TYPE): KeptBody | null {
  const { version_uuid, artifact_id, content_kind, content_ref, content_digest: digest, size_bytes: size, media_type } = version;
  if (content_kind !== "reference" || typeof projectId !== "string" || typeof version_uuid !== "string" || typeof artifact_id !== "string"
    || typeof content_ref !== "string" || !isLibraryKeptVersion({ project_id: projectId, version_uuid, content_kind, content_ref })) return null;
  if (typeof digest !== "string" || !digest.startsWith("sha256:") || !/^[a-f0-9]{64}$/.test(digest.slice(7))
    || !Number.isSafeInteger(size) || Number(size) < 1 || Number(size) > SYNC_BLOB_MAX_BYTES
    || typeof media_type !== "string" || !isLibraryBodyMediaType({ media_type }, mediaType)) throw foreignBody();
  const row = { project_id: projectId, version_uuid, artifact_id, media_type };
  return { row, asset: libraryBodyAsset(row, mediaType), reference: { digest: digest.slice(7), size: Number(size) } };
}

/** The original over the inline size a body names, or null when the body holds its own. */
function keptOriginalAsset(body: KeptBody, bytes: Uint8Array): KeptAsset | null {
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw foreignBody(); }
  const original = keptOriginalOf(parsed, invalidOriginal);
  if (!original) return null;
  if (original.size_bytes > SYNC_BLOB_MAX_BYTES) throw invalidOriginal();
  return { asset: libraryOriginalAsset(body.row, original.mime), reference: { digest: original.sha256, size: original.size_bytes } };
}

/** Bytes that are a canonical-JSON body as the 成果库 writes one (`libraryBodyOf`). */
function isCanonicalBody(bytes: Uint8Array): boolean {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return canonicalArtifactJson(normalizeArtifactPayload(JSON.parse(text))) === text;
  } catch { return false; }
}

function envelopeOf(spaceId: string, key: string, input: unknown) {
  const locator: unknown = JSON.parse(key), value = object(input), project = object(value.project), artifact = object(value.artifact);
  if (!Array.isArray(locator) || locator.length !== 3 || locator[1] !== "artifact" || project.id !== locator[0] || artifact.projectId !== locator[0]
    || artifact.spaceId !== spaceId || object(artifact.identity).artifact_id !== locator[2]
    || !Array.isArray(artifact.versions) || artifact.versions.length < 1 || artifact.versions.length > 1000) {
    throw artifactErrors.scope_invalid("Synced artifact space, project or identity mismatch", { key: "common.error.invalid" });
  }
  return { value, artifact, versions: artifact.versions.map(object) };
}

function projectContent(
  spaceId: string,
  key: string,
  input: unknown,
  kept: Map<string, SyncBlobSource & { readonly media_type: string }>,
  originals: Map<string, SyncBlobSource>,
) {
  const { value, artifact, versions } = envelopeOf(spaceId, key, input);
  if (artifact.format !== ARTIFACT_INLINE_ENCODING.format) throw invalidPayload();
  const blobs = new Map<string, SyncBlobSource>();
  const projected = versions.map(version => {
    const libraryBody = keptBodyOf(artifact.projectId, version);
    if (!libraryBody) throw invalidPayload();
    const source = kept.get(libraryBody.asset.asset_uuid);
    if (!source) throw unavailableBody();
    const { media_type, ...attachment } = source;
    blobs.set(attachment.digest, attachment);
    const original = originals.get(libraryBody.asset.asset_uuid);
    if (original) blobs.set(original.digest, original);
    return { ...version, payload: { body: libraryBody.reference, file: original ? { digest: original.digest, size: original.size } : null,
      ...(media_type === LIBRARY_BODY_MEDIA_TYPE ? {} : { media_type }) } };
  });
  return { value: { ...value, artifact: { ...artifact, ...ARTIFACT_ATTACHED_ENCODING, versions: projected } },
    blobs: [...blobs.values()].sort((a, b) => compareCodeUnits(a.digest, b.digest)) };
}

async function readVerifiedAttachment(read: (ref: SyncBlobReference) => Promise<Uint8Array>, input: unknown): Promise<Uint8Array> {
  const ref = object(input);
  if (typeof ref.digest !== "string" || !/^[a-f0-9]{64}$/.test(ref.digest) || !Number.isSafeInteger(ref.size) || Number(ref.size) < 1) {
    throw artifactErrors.content_invalid("Invalid synced attachment reference", { key: "common.error.invalid" });
  }
  const reference = { digest: ref.digest, size: Number(ref.size) };
  const bytes = await read(reference);
  if (bytes.byteLength !== reference.size || sha256Hex(bytes) !== reference.digest) {
    throw artifactErrors.hash_mismatch("Synced attachment digest or size mismatch", { key: "common.error.invalid" });
  }
  return bytes;
}

/**
 * Sync codec for immutable library-kept artifact lines (batch 111-3b): each row travels as a reference with its body (and any
 * out-of-line original) carried as attachments verified against the row's digest and size.
 */
export function createArtifactSyncContent(spaceId: string, store?: { authorize(): void; bodies?: LibraryBodyStore }): SyncContentCodec {
  const bodies = () => { if (!store?.bodies) throw unavailableBody(); store.authorize(); return store.bodies; };
  const asKept = (body: KeptBody): KeptBody => {
    const mediaType = bodies().record(body.asset.asset_uuid)?.media_type;
    return mediaType && mediaType !== body.asset.media_type && isLibraryBodyMediaType(body.row, mediaType) ? { ...body, asset: libraryBodyAsset(body.row, mediaType) } : body;
  };
  const keptHere = (kept: KeptAsset, refuse: () => Error) => {
    const record = bodies().record(kept.asset.asset_uuid);
    if (!record) return null;
    if (record.owner !== kept.asset.owner || record.partition_id !== kept.asset.partition_id || record.object_id !== kept.asset.object_id
      || record.media_type !== kept.asset.media_type || record.sha256 !== kept.reference.digest || record.size !== kept.reference.size) throw refuse();
    return record;
  };
  const readKept = async (kept: KeptAsset, refuse: () => Error) => {
    if (!keptHere(kept, refuse)?.local) throw refuse();
    const { size, digest } = kept.reference, bytes = Buffer.alloc(size);
    let offset = 0;
    for await (const chunk of bodies().stream(kept.asset.asset_uuid)) {
      if (offset + chunk.byteLength > size) throw refuse();
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (offset !== size || sha256Hex(bytes) !== digest) throw refuse();
    return bytes;
  };
  return {
    encode(key, input) { return projectContent(spaceId, key, input, new Map(), new Map()); },
    async encodeAsync(key, input) {
      const { artifact, versions } = envelopeOf(spaceId, key, input);
      const kept = new Map<string, SyncBlobSource & { readonly media_type: string }>(), originals = new Map<string, SyncBlobSource>();
      for (const version of versions) {
        const found = keptBodyOf(artifact.projectId, version);
        if (!found || kept.has(found.asset.asset_uuid)) continue;
        const body = asKept(found), bytes = await readKept(body, unavailableBody);
        kept.set(body.asset.asset_uuid, { ...body.reference, bytes, media_type: body.asset.media_type });
        if (body.asset.media_type !== LIBRARY_BODY_MEDIA_TYPE) continue;
        const original = keptOriginalAsset(body, bytes);
        if (original) originals.set(body.asset.asset_uuid, { ...original.reference, bytes: await readKept(original, invalidOriginal) });
      }
      store?.authorize();
      return projectContent(spaceId, key, input, kept, originals);
    },
    async prepare(key, input) {
      if (input === null) return;
      const { artifact, versions } = envelopeOf(spaceId, key, input);
      for (const version of versions) {
        const found = keptBodyOf(artifact.projectId, version);
        if (!found) continue;
        const body = asKept(found), bytes = await readKept(body, unavailableBody);
        const original = body.asset.media_type === LIBRARY_BODY_MEDIA_TYPE ? keptOriginalAsset(body, bytes) : null;
        if (original && !keptHere(original, unavailableBody)?.local) throw unavailableBody();
      }
      store?.authorize();
    },
    async decode(key, input, read) {
      const { value, artifact, versions } = envelopeOf(spaceId, key, input);
      if (artifact.format !== ARTIFACT_ATTACHED_ENCODING.format) throw invalidPayload();
      const restored = [], arriving: { kept: KeptAsset; bytes: Uint8Array; refuse: () => Error }[] = [];
      for (const version of versions) {
        const content = object(version.payload);
        if (!("body" in content) || !("file" in content)) throw invalidPayload();
        if ("media_type" in content && (typeof content.media_type !== "string" || content.media_type === LIBRARY_BODY_MEDIA_TYPE)) throw foreignBody();
        const json = !("media_type" in content), body = keptBodyOf(artifact.projectId, version, json ? LIBRARY_BODY_MEDIA_TYPE : String(content.media_type));
        if (!body) throw foreignBody();
        const ref = object(content.body);
        if (ref.digest !== body.reference.digest || ref.size !== body.reference.size) throw foreignBody();
        let bytes: Uint8Array;
        if (keptHere(body, foreignBody)?.local) bytes = await readKept(body, foreignBody);
        else {
          bytes = await readVerifiedAttachment(read, ref);
          if (json && !isCanonicalBody(bytes)) throw foreignBody();
          arriving.push({ kept: body, bytes, refuse: foreignBody });
        }
        const original = json ? keptOriginalAsset(body, bytes) : null;
        if (!original) { if (content.file !== null) throw foreignBody(); }
        else {
          const file = content.file === null ? null : object(content.file);
          if (!file || file.digest !== original.reference.digest || file.size !== original.reference.size) throw invalidOriginal();
          if (!keptHere(original, invalidOriginal)?.local) arriving.unshift({ kept: original, bytes: await readVerifiedAttachment(read, file), refuse: invalidOriginal });
        }
        restored.push({ ...version, payload: null });
      }
      const decoded = { ...value, artifact: { ...artifact, ...ARTIFACT_INLINE_ENCODING, versions: restored } };
      if (arriving.length) {
        const authorize = () => { store!.authorize(); };
        validateFixedVersionBundle(decoded.artifact, { spaceId, projectId: String(artifact.projectId), authorize }, true);
        await withLibraryLine(String(artifact.projectId), arriving[0]!.kept.asset.object_id, async () => {
          const put: string[] = [];
          try {
            authorize();
            for (const { kept, bytes, refuse } of arriving) {
              if (keptHere(kept, refuse)?.local) continue;
              await bodies().put({ ...kept.asset, content: bytes }, { beforeEffect: authorize });
              put.push(kept.asset.asset_uuid);
            }
            authorize();
          } catch (error) {
            if (put.length) store!.bodies!.release(put);
            throw error;
          }
        });
      }
      return decoded;
    },
  };
}

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { createSyncJsonContent, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { SyncContentCodec } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetOwner } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { HOME_PIECE_CONTENT_SCHEMA, SURFACES_PROVIDER_ID, type HomePiece, type HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { imageTypeOf } from "@molis-ai/molis-work-service-materials";
import { openAssetBlobStore, type AssetBlobRecord } from "@molis-ai/molis-work-storage";
import { readRequestBytes } from "./native-plugin-http.js";

/**
 * The pictures a person puts on their home (decision 132). Each is a fixed asset of the home's own service, in the project's partition and
 * under the person's own object, so it is in nobody else's page, not in the project's outputs, and goes when the project does. The page
 * names it from a piece; one that no piece names is let go of the next time the arrangement changes.
 */
export const HOME_PICTURE_PATH = "/api/host/surface-home/picture";
/** A picture is kept before the arrangement that shows it is saved, so a new one is left alone for this long. */
const UNPLACED_MS = 60 * 60 * 1000;
const OWNER: AssetOwner = SURFACES_PROVIDER_ID;

type Person = Pick<ActionCallContext, "actor_id"> & { project_id: string };
const objectOf = ({ actor_id }: Person) => `home:${actor_id}`;
const missing = () => new ActionError("actions.missing", "Home picture not found", { text_key: "common.error.not-found" });

export const readHomePictureBody = (request: IncomingMessage): Promise<Buffer> => readRequestBytes(request, MATERIAL_FILE_MAX_BYTES,
  () => new ActionError("actions.input_too_large", "Home picture exceeds the byte limit", { details: { max_bytes: MATERIAL_FILE_MAX_BYTES }, text_key: "common.error.request-too-large", text_args: { limit: MATERIAL_FILE_MAX_BYTES } }));

/** Keeps a picture by what its bytes are; the name and type it was sent with say nothing. A drawing in markup (SVG) is not one: it can carry a program. */
export async function keepHomePicture(home: string, person: Person, content: Uint8Array, options: { signal: AbortSignal; beforeEffect(): Promise<void> }): Promise<HomePictureKept> {
  const media_type = imageTypeOf(content);
  if (!media_type) throw new ActionError("actions.input_invalid", "Not a PNG, JPEG, GIF or WebP picture", { text_key: "workbench.home.picture.not-a-picture" });
  const { asset_uuid } = await openAssetBlobStore(home).put({ asset_uuid: randomUUID(), owner: OWNER, object_id: objectOf(person), partition_id: person.project_id, media_type, content }, options);
  return { asset: asset_uuid, media_type };
}

/** The person's own picture on this project's home, and nobody else's. */
export function homePicture(home: string, person: Person, asset: string): AssetBlobRecord {
  const record = openAssetBlobStore(home).record(asset);
  if (!record || record.owner !== OWNER || record.object_id !== objectOf(person) || record.partition_id !== person.project_id) throw missing();
  return record;
}

export async function sendHomePicture(home: string, record: AssetBlobRecord, response: ServerResponse, signal: AbortSignal): Promise<void> {
  const content = openAssetBlobStore(home).stream(record.asset_uuid, signal)[Symbol.asyncIterator]();
  // The first read is what finds a file that is not on this device, while the answer can still say so.
  const first = await content.next();
  // An asset never changes, so the page need not ask for it twice; nothing between the two may keep it.
  response.writeHead(200, { "content-type": record.media_type, "content-length": record.size, "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "default-src 'none'; sandbox" });
  await pipeline(async function* () { for (let step = first; !step.done; step = await content.next()) yield step.value; }, response, { signal });
}

/** Lets go of the pictures neither the arrangement in effect nor the one undo brings back shows. Whoever changed it: the person, the assistant or another device. */
export function releaseHomePictures(home: string, person: Person, pieces: () => readonly HomePiece[], now = Date.now()): void {
  const store = openAssetBlobStore(home), kept = store.ofObject({ owner: OWNER, partition_id: person.project_id, object_id: objectOf(person) });
  if (!kept.length) return;
  const shown = new Set(pieces().flatMap(({ content }) => content.kind === "picture" ? [content.asset] : []));
  store.release(OWNER, kept.filter(record => !shown.has(record.asset_uuid) && now - Date.parse(record.kept_at) > UNPLACED_MS).map(record => record.asset_uuid));
}

/** What another device sent as a piece is one this version can show. */
export function isHomePieceContent(content: unknown): boolean {
  try { assertActionInput(HOME_PIECE_CONTENT_SCHEMA, content); return true; } catch { return false; }
}

/**
 * A piece of the home on its way to the person's other devices: a picture goes with its file, and the file is kept there under the same
 * name before the piece that shows it. A picture whose file is not on this device waits here; everything else is its JSON.
 */
export function homePieceSyncContent(home: string, actor_id: string, transport: { spaceId: string; authorize(): void }): SyncContentCodec {
  const store = openAssetBlobStore(home);
  const placeOf = (key: string): Person => ({ actor_id, project_id: (JSON.parse(key) as string[])[0]! });
  const pictureOf = (value: unknown): { asset: string; media_type: string } | null => {
    const content = isRecord(value) && isRecord(value.data) && isRecord(value.data.content) ? value.data.content : null;
    return content?.kind === "picture" && typeof content.asset === "string" && typeof content.media_type === "string" ? { asset: content.asset, media_type: content.media_type } : null;
  };
  const codec = (bytes?: Uint8Array) => createSyncJsonContent({ ...transport,
    project: (_key, value, put) => pictureOf(value) && bytes ? { piece: value, file: put(bytes) } : { piece: value },
    async restore(key, value, read) {
      if (!isRecord(value)) throw missing();
      const { piece, file } = value, picture = pictureOf(piece);
      if (!picture) return piece;
      const { digest, size } = isRecord(file) ? file : {}, person = placeOf(key), held = store.record(picture.asset);
      if (typeof digest !== "string" || typeof size !== "number") throw missing();
      if (held ? held.owner !== OWNER || held.object_id !== objectOf(person) || held.partition_id !== person.project_id || held.sha256 !== digest : false) throw missing();
      if (held?.local) return piece;
      const content = await read({ digest, size });
      // By what its bytes are, as when it was put on the page: what another device says of it is not taken on trust.
      if (size > MATERIAL_FILE_MAX_BYTES || imageTypeOf(content) !== picture.media_type) throw missing();
      await store.put({ asset_uuid: picture.asset, owner: OWNER, object_id: objectOf(person), partition_id: person.project_id, media_type: picture.media_type, content }, { beforeEffect: async () => transport.authorize() });
      return piece;
    } });
  return {
    encode: (key, value) => { if (pictureOf(value)) throw missing(); return codec().encode(key, value); },
    async encodeAsync(key, value) {
      const picture = pictureOf(value);
      if (!picture) return codec().encodeAsync!(key, value);
      const record = homePicture(home, placeOf(key), picture.asset), chunks: Uint8Array[] = [];
      for await (const chunk of store.stream(record.asset_uuid)) chunks.push(chunk);
      transport.authorize();
      return codec(Buffer.concat(chunks)).encodeAsync!(key, value);
    },
    decode: (key, value, read) => codec().decode(key, value, read),
  };
}

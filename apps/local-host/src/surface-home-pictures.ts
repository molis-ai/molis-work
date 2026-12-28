import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetOwner } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { SURFACES_PROVIDER_ID, type HomePiece, type HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { imageTypeOf } from "@molis-ai/molis-work-service-materials";
import { openAssetBlobStore, type AssetBlobRecord } from "@molis-ai/molis-work-storage";
import { readRequestBytes } from "./native-plugin-http.js";

/**
 * The pictures a person puts on their home (decision 130). Each is a fixed asset of the home's own service, in the project's partition and
 * under the person's own object, so it is in nobody else's page, not in the project's outputs, and goes when the project does. The page
 * names it from a piece; one that no piece names is let go of the next time the arrangement changes.
 */
export const HOME_PICTURE_PATH = "/api/host/surface-home/picture";
const PICTURE_BYTES = 32 * 1024 * 1024;
/** A picture is kept before the arrangement that shows it is saved, so a new one is left alone for this long. */
const UNPLACED_MS = 60 * 60 * 1000;
const OWNER: AssetOwner = SURFACES_PROVIDER_ID;

type Person = Pick<ActionCallContext, "actor_id"> & { project_id: string };
const objectOf = ({ actor_id }: Person) => `home:${actor_id}`;
const missing = () => new ActionError("actions.missing", "Home picture not found", { text_key: "common.error.not-found" });

export const readHomePictureBody = (request: IncomingMessage): Promise<Buffer> => readRequestBytes(request, PICTURE_BYTES,
  () => new ActionError("actions.input_too_large", "Home picture exceeds the byte limit", { details: { max_bytes: PICTURE_BYTES }, text_key: "common.error.request-too-large", text_args: { limit: PICTURE_BYTES } }));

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

/** Lets go of the pictures neither the arrangement in effect nor the one undo brings back shows. */
export function releaseHomePictures(home: string, person: Person, pieces: () => readonly HomePiece[], now = Date.now()): void {
  const store = openAssetBlobStore(home), kept = store.ofObject({ owner: OWNER, partition_id: person.project_id, object_id: objectOf(person) });
  if (!kept.length) return;
  const shown = new Set(pieces().flatMap(({ content }) => content.kind === "picture" ? [content.asset] : []));
  store.release(OWNER, kept.filter(record => !shown.has(record.asset_uuid) && now - Date.parse(record.kept_at) > UNPLACED_MS).map(record => record.asset_uuid));
}

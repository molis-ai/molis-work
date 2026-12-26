import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import type { PagesBody } from "./contract.js";

/**
 * How a picture stands in a document's body. The library keeps its bytes once, in a row of their own, and the body holds
 * `picture:<SHA-256 of the bytes>`; whatever leaves the library (a fixed version, a sync record, a file, another space) carries it whole,
 * as a data address, because the reference means nothing elsewhere.
 */
const PICTURE_REF = /^picture:[0-9a-f]{64}$/u;
const DATA_PICTURE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/]+={0,2})$/iu;

/** L5-16: one picture is held whole in memory while it is stored, read or handed over, so it is as large as any one file here may be. */
const MAX_PICTURE_DATA_CHARS = "data:image/jpeg;base64,".length + Math.ceil(MATERIAL_FILE_MAX_BYTES / 3) * 4;

export type PictureRef = `picture:${string}`;
export const isPictureRef = (value: unknown): value is PictureRef => typeof value === "string" && PICTURE_REF.test(value);
export const pictureRef = (sha256: string): PictureRef => `picture:${sha256}`;
export const pictureDigest = (ref: string) => ref.slice("picture:".length);

/** The type and Base64 of a picture carried whole; null for an address, a reference, another kind, or one over the limit. */
export function dataPicture(src: unknown): { readonly media_type: string; readonly base64: string } | null {
  if (typeof src !== "string" || !src.startsWith("data:") || src.length > MAX_PICTURE_DATA_CHARS) return null;
  const found = DATA_PICTURE.exec(src);
  return found && { media_type: found[1]!.toLowerCase(), base64: found[2]! };
}

/** How the bytes of each kind begin, as Base64 writes them. */
const PICTURE_BEGINS: Readonly<Record<string, string>> = { "image/png": "iVBORw0KGgo", "image/jpeg": "/9j/", "image/gif": "R0lGOD", "image/webp": "UklGR" };

/** Whether an address carries a picture whole, by its bytes and not only by what it says it is: anything else would be refused when it is kept. */
export const carriesPicture = (src: unknown): boolean => {
  const given = dataPicture(src);
  return given !== null && given.base64.startsWith(PICTURE_BEGINS[given.media_type]!);
};

/** The body with `change` applied to the address of every picture in it; the same object when nothing changed. */
export function mapPictures<T>(node: T, change: (src: string) => string): T {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    const next = node.map(child => mapPictures(child, change));
    return next.some((child, index) => child !== node[index]) ? next as T : node;
  }
  const { type, attrs, content } = node as { type?: unknown; attrs?: { src?: unknown }; content?: unknown };
  if (type === "image" && typeof attrs?.src === "string") {
    const src = change(attrs.src);
    return src === attrs.src ? node : { ...node, attrs: { ...attrs, src } };
  }
  const next = mapPictures(content, change);
  return next === content ? node : { ...node, content: next };
}

/** The address of every picture in a body, each once, in the order they stand. */
export function pictureSources(body: unknown): string[] {
  const found = new Set<string>();
  mapPictures(body, src => { found.add(src); return src; });
  return [...found];
}

/** The body as its text is measured: the data of a picture carried whole is not text. */
export const withoutPictureData = (body: PagesBody): PagesBody => mapPictures(body, src => dataPicture(src) ? "" : src);

/** The address of a picture in HTML: itself when it came along whole, else its reference when it has a real one, else where it says it is. */
export const pictureAddress = (img: Element | null | undefined): string | null => {
  const src = img?.getAttribute("src") ?? null, ref = img?.getAttribute("data-pages-picture");
  return isPictureRef(ref) && !dataPicture(src) ? ref : src;
};

/** The selected pictures, whole (`heldPicturesPlugin`): what the clipboard carries beside the reference. */
export const heldPictures = new Map<string, string>();

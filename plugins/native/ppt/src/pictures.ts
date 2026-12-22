import type { PptPicture, PptPictureType } from "./contract.js";

/** What one request with a picture may weigh. The page makes a larger one smaller before it sends it. */
export const PPT_PICTURE_BODY_BYTES = 8_000_000;

type Size = readonly [width: number, height: number];

function pngSize(bytes: Buffer): Size | null {
  return bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null;
}

function gifSize(bytes: Buffer): Size | null {
  return bytes.length >= 10 && bytes.toString("latin1", 0, 3) === "GIF" ? [bytes.readUInt16LE(6), bytes.readUInt16LE(8)] : null;
}

/** The frame header says the size; every segment before it says how long it is. */
function jpegSize(bytes: Buffer): Size | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

const SIZES: Readonly<Record<PptPictureType, (bytes: Buffer) => Size | null>> = { "image/png": pngSize, "image/jpeg": jpegSize, "image/gif": gifSize };

/** A picture by what its bytes are, not by what it is called; null when it is none of the three formats. */
export function readPicture(data: unknown): (PptPicture & { readonly width: number; readonly height: number }) | null {
  if (typeof data !== "string" || !data) return null;
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) return null;
  for (const [media_type, sizeOf] of Object.entries(SIZES) as [PptPictureType, (bytes: Buffer) => Size | null][]) {
    const size = sizeOf(bytes);
    if (size) return size[0] > 0 && size[1] > 0 ? { media_type, data, width: size[0], height: size[1] } : null;
  }
  return null;
}

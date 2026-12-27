import { promisify } from "node:util";
import { crc32, deflate, inflate } from "node:zlib";
import type { CoverRect } from "./surface-cover.js";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COVER = [0x1d, 0x1d, 0x1f, 0xff];
/** Bytes per pixel of the two kinds Chrome writes: RGB and RGBA. */
const PIXEL: Readonly<Record<number, number>> = { 2: 3, 6: 4 };

function chunk(type: string, data: Buffer): Buffer {
  const named = Buffer.concat([Buffer.from(type, "ascii"), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(named));
  return Buffer.concat([length, named, sum]);
}

/**
 * Fills areas of a screenshot with one dark colour, so what was there is gone from the picture itself. `scale` is picture pixels per unit
 * of the areas. When `expected` is provided, verifies the PNG's actual IHDR dimensions match `expected * scale` (within 1px) so a DPR or
 * viewport race can never shift masks off sensitive fields. Throws for a picture it cannot read or verify: one that could not be covered must not be shown.
 */
export async function coverPng(
  png: Uint8Array,
  areas: readonly CoverRect[],
  scale: number,
  expected?: { readonly width: number; readonly height: number },
): Promise<Uint8Array> {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Invalid cover scale");
  const from = Buffer.from(png.buffer, png.byteOffset, png.byteLength), parts: Buffer[] = [];
  if (from.length < 8 || !from.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG");
  let header: Buffer | undefined;
  for (let at = 8; at < from.length;) {
    if (at + 12 > from.length) throw new Error("Truncated PNG chunk");
    const length = from.readUInt32BE(at), type = from.toString("ascii", at + 4, at + 8);
    if (at + 12 + length > from.length) throw new Error("Truncated PNG chunk payload");
    const data = from.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = data;
    if (type === "IDAT") parts.push(data);
    at += 12 + length;
  }
  const size = header && header.length >= 13 ? PIXEL[header[9]!] : undefined;
  if (!header || !size || header[8] !== 8 || header[12] !== 0) throw new Error("Unsupported PNG");
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4), line = width * size + 1;
  if (width === 0 || height === 0) throw new Error("Empty PNG");
  if (expected) {
    const expectedWidth = expected.width * scale, expectedHeight = expected.height * scale;
    if (!Number.isFinite(expectedWidth) || !Number.isFinite(expectedHeight)
      || expectedWidth <= 0 || expectedHeight <= 0
      || Math.abs(width - expectedWidth) > 1 || Math.abs(height - expectedHeight) > 1) {
      throw new Error(`PNG dimensions ${width}x${height} do not match expected ${expectedWidth}x${expectedHeight}`);
    }
  }
  const pixels = await promisify(inflate)(Buffer.concat(parts));
  if (pixels.length !== line * height) throw new Error("PNG has the wrong length");
  // Each line is written as differences from its neighbours, so all of them are worked out before any is painted over.
  for (let row = 0; row < height; row++) {
    const start = row * line, filter = pixels[start]!;
    pixels[start] = 0;
    for (let at = start + 1; at < start + line; at++) {
      const left = at - start > size ? pixels[at - size]! : 0, up = row ? pixels[at - line]! : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const corner = row && at - start > size ? pixels[at - line - size]! : 0;
        const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      } else if (filter !== 0) throw new Error("Unknown PNG filter");
      pixels[at] = (pixels[at]! + add) & 0xff;
    }
  }
  const paint = Buffer.from(COVER.slice(0, size));
  for (const area of areas) {
    const left = Math.max(0, Math.floor(area.left * scale)), right = Math.min(width, Math.ceil(area.right * scale));
    for (let row = Math.max(0, Math.floor(area.top * scale)); left < right && row < Math.min(height, Math.ceil(area.bottom * scale)); row++) {
      pixels.fill(paint, row * line + 1 + left * size, row * line + 1 + right * size);
    }
  }
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", await promisify(deflate)(pixels)), chunk("IEND", Buffer.alloc(0))]);
}

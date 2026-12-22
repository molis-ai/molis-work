import { crc32, deflateSync, inflateSync } from "node:zlib";

export interface RedactRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MASK_RGB: readonly [number, number, number] = [0x1d, 0x1d, 0x1f];

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  const crc = crc32(data, crc32(typeBytes));
  chunk.writeUInt32BE(crc >>> 0, 8 + data.length);
  return chunk;
}

/**
 * Paints opaque `#1d1d1f` rectangles directly onto a PNG buffer in CSS-pixel coordinates scaled to the image's
 * actual pixel dimensions. Throws on malformed or unsupported PNG inputs so callers fail closed.
 */
export function redactPngRects(
  png: Uint8Array,
  rects: readonly RedactRect[],
  viewport: { readonly width: number; readonly height: number },
): Uint8Array {
  if (rects.length === 0) return png;
  if (!(viewport.width > 0) || !(viewport.height > 0)) {
    throw new Error("Invalid screenshot viewport dimensions");
  }
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  let ihdr: Buffer | undefined;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, compression = 0, filterMethod = 0, interlace = 0;
  const idat: Buffer[] = [];
  let sawIend = false;
  for (let offset = 8; offset + 12 <= buf.length;) {
    const length = buf.readUInt32BE(offset);
    if (offset + 12 + length > buf.length) throw new Error("Truncated PNG chunk");
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      if (length !== 13) throw new Error("Invalid PNG IHDR length");
      ihdr = Buffer.from(data);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      compression = data[10]!;
      filterMethod = data[11]!;
      interlace = data[12]!;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset += 12 + length;
  }
  if (!ihdr || !sawIend || idat.length === 0 || width <= 0 || height <= 0) {
    throw new Error("Incomplete PNG structure");
  }
  if (bitDepth !== 8 || compression !== 0 || filterMethod !== 0 || interlace !== 0) {
    throw new Error(`Unsupported PNG format: depth=${bitDepth} interlace=${interlace}`);
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (bpp === 0) throw new Error(`Unsupported PNG color type: ${colorType}`);

  const stride = width * bpp;
  const expectedRawLength = height * (stride + 1);
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < expectedRawLength) throw new Error("Truncated PNG pixel data");

  // Reconstruct unfiltered scanlines (filter byte = 0 per row) so pixel redactions apply cleanly.
  const decoded = Buffer.allocUnsafe(expectedRawLength);
  for (let row = 0; row < height; row++) {
    const srcRow = row * (stride + 1);
    const dstRow = row * (stride + 1);
    const filter = raw[srcRow]!;
    decoded[dstRow] = 0;
    const prevRow = (row - 1) * (stride + 1) + 1;
    const currRow = dstRow + 1;
    for (let i = 0; i < stride; i++) {
      const value = raw[srcRow + 1 + i]!;
      const a = i >= bpp ? decoded[currRow + i - bpp]! : 0;
      const b = row > 0 ? decoded[prevRow + i]! : 0;
      const c = row > 0 && i >= bpp ? decoded[prevRow + i - bpp]! : 0;
      let recon: number;
      if (filter === 0) recon = value;
      else if (filter === 1) recon = (value + a) & 0xff;
      else if (filter === 2) recon = (value + b) & 0xff;
      else if (filter === 3) recon = (value + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        recon = (value + pr) & 0xff;
      } else {
        throw new Error(`Unknown PNG scanline filter: ${filter}`);
      }
      decoded[currRow + i] = recon;
    }
  }

  const scaleX = width / viewport.width;
  const scaleY = height / viewport.height;
  for (const rect of rects) {
    const x1 = Math.max(0, Math.floor(rect.left * scaleX));
    const y1 = Math.max(0, Math.floor(rect.top * scaleY));
    const x2 = Math.min(width, Math.ceil(rect.right * scaleX));
    const y2 = Math.min(height, Math.ceil(rect.bottom * scaleY));
    if (x2 <= x1 || y2 <= y1) continue;
    for (let y = y1; y < y2; y++) {
      const rowBase = y * (stride + 1) + 1;
      for (let x = x1; x < x2; x++) {
        const at = rowBase + x * bpp;
        if (bpp === 4) {
          decoded[at] = MASK_RGB[0];
          decoded[at + 1] = MASK_RGB[1];
          decoded[at + 2] = MASK_RGB[2];
          decoded[at + 3] = 0xff;
        } else if (bpp === 3) {
          decoded[at] = MASK_RGB[0];
          decoded[at + 1] = MASK_RGB[1];
          decoded[at + 2] = MASK_RGB[2];
        } else if (bpp === 2) {
          decoded[at] = MASK_RGB[0];
          decoded[at + 1] = 0xff;
        } else {
          decoded[at] = MASK_RGB[0];
        }
      }
    }
  }

  const compressed = deflateSync(decoded);
  return new Uint8Array(Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]));
}

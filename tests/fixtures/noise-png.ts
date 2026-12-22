import { crc32, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";

/** A real PNG of `side`×`side` noise, about 3·side² bytes: noise does not compress, so its size is chosen, and `seed` makes another picture. */
export function noisePng(side: number, seed = "picture"): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4), tail = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header.set([8, 2, 0, 0, 0], 8);
  const noise = createHash("shake256", { outputLength: side * (1 + side * 3) }).update(seed).digest();
  for (let row = 0; row < side; row += 1) noise[row * (1 + side * 3)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(noise, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}
export const dataUrl = (bytes: Uint8Array, type = "image/png") => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Writes what arrives to a new file as it comes, never holding it whole, and answers its digest and size. More than `max_bytes`, a broken
 * source or a cancelled `signal` leaves no file behind.
 */
export async function receiveFile(body: Readable | Buffer, path: string,
  options: { signal?: AbortSignal; max_bytes?: number; too_large?: () => Error } = {}): Promise<{ sha256: string; size_bytes: number }> {
  const hash = createHash("sha256");
  let size = 0;
  const take = (chunk: Buffer) => {
    size += chunk.length;
    if (options.max_bytes !== undefined && size > options.max_bytes) throw options.too_large?.() ?? new RangeError("The file is larger than allowed");
    hash.update(chunk);
  };
  try {
    if (Buffer.isBuffer(body)) { take(body); await writeFile(path, body, { flag: "wx", ...(options.signal ? { signal: options.signal } : {}) }); }
    else await pipeline(body, new Transform({ transform(chunk: Buffer, _encoding, done) {
      try { take(chunk); done(null, chunk); } catch (error) { done(error as Error); }
    } }), createWriteStream(path, { flags: "wx", mode: 0o600 }), ...(options.signal ? [{ signal: options.signal }] : []));
    return { sha256: hash.digest("hex"), size_bytes: size };
  } catch (error) {
    // A file that was there before is not this call's to remove.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(path, { force: true });
    throw error;
  }
}

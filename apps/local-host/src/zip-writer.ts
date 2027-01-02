import type { FileHandle } from "node:fs/promises";
import { crc32, createDeflateRaw, deflateRawSync } from "node:zlib";
import { once } from "node:events";

// A ZIP archive written to a file as its entries are made, so that neither their number nor their size is held in memory (batch 114-4). Sizes and
// places beyond 4 GiB and more than 65 535 entries are written the ZIP64 way.

const LIMIT = 0xffff_ffff, MANY = 0xffff;
/** Names are UTF-8; the sizes of an entry are written into its header once they are known. */
const UTF8 = 0x0800, DEFLATE = 8, VERSION = 45, BY_UNIX = 3 << 8;

interface Entry { readonly name: Buffer; readonly at: number; readonly time: number; readonly date: number; readonly crc: number; readonly packed: number; readonly size: number }

/** A date as ZIP has it: local time, in steps of two seconds, and not before 1980. */
function stamp(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return { time: date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1, date: year - 1980 << 9 | date.getMonth() + 1 << 5 | date.getDate() };
}

/** The sizes in a local header: always as ZIP64, for an entry's size is not known before it is written. */
function localHeader({ name, time, date, crc, packed, size }: Omit<Entry, "at">): Buffer {
  const head = Buffer.alloc(50);
  head.writeUInt32LE(0x0403_4b50, 0); head.writeUInt16LE(VERSION, 4); head.writeUInt16LE(UTF8, 6); head.writeUInt16LE(DEFLATE, 8);
  head.writeUInt16LE(time, 10); head.writeUInt16LE(date, 12); head.writeUInt32LE(crc, 14); head.writeUInt32LE(LIMIT, 18); head.writeUInt32LE(LIMIT, 22);
  head.writeUInt16LE(name.byteLength, 26); head.writeUInt16LE(20, 28);
  const extra = head.subarray(30);
  extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2); extra.writeBigUInt64LE(BigInt(size), 4); extra.writeBigUInt64LE(BigInt(packed), 12);
  return Buffer.concat([head.subarray(0, 30), name, extra]);
}

function directoryEntry({ name, at, time, date, crc, packed, size }: Entry): Buffer {
  const large = [size, packed, at].filter(value => value >= LIMIT), extra = Buffer.alloc(large.length ? 4 + 8 * large.length : 0), head = Buffer.alloc(46);
  if (large.length) {
    extra.writeUInt16LE(1, 0); extra.writeUInt16LE(8 * large.length, 2);
    large.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + 8 * index));
  }
  head.writeUInt32LE(0x0201_4b50, 0); head.writeUInt16LE(BY_UNIX | VERSION, 4); head.writeUInt16LE(VERSION, 6); head.writeUInt16LE(UTF8, 8); head.writeUInt16LE(DEFLATE, 10);
  head.writeUInt16LE(time, 12); head.writeUInt16LE(date, 14); head.writeUInt32LE(crc, 16); head.writeUInt32LE(Math.min(packed, LIMIT), 20); head.writeUInt32LE(Math.min(size, LIMIT), 24);
  head.writeUInt16LE(name.byteLength, 28); head.writeUInt16LE(extra.byteLength, 30);
  // A plain file its owner reads and writes.
  head.writeUInt32LE((0o100600 << 16) >>> 0, 38); head.writeUInt32LE(Math.min(at, LIMIT), 42);
  return Buffer.concat([head, name, extra]);
}

export class ZipWriter {
  readonly #entries: Entry[] = [];
  #at = 0;

  constructor(private readonly file: FileHandle, private readonly now: () => Date = () => new Date()) {}

  get bytes(): number { return this.#at; }

  async #write(bytes: Uint8Array, at?: number): Promise<void> {
    let done = 0;
    while (done < bytes.byteLength) done += (await this.file.write(bytes, done, bytes.byteLength - done, (at ?? this.#at) + done)).bytesWritten;
    if (at === undefined) this.#at += bytes.byteLength;
  }

  /** Writes one entry from its parts. What `parts` throws leaves the archive as it was before the entry, and the next one goes in its place. */
  async add(name: string, parts: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>): Promise<number> {
    const at = this.#at, named = { name: Buffer.from(name, "utf8"), ...stamp(this.now()) };
    // A few words need no machinery of their own to be made smaller.
    if (Array.isArray(parts)) {
      const bytes = Buffer.concat((parts as (Uint8Array | string)[]).map(part => typeof part === "string" ? Buffer.from(part, "utf8") : part)), small = deflateRawSync(bytes), entry = { ...named, at, crc: crc32(bytes), size: bytes.byteLength, packed: small.byteLength };
      await this.#write(Buffer.concat([localHeader(entry), small]));
      this.#entries.push(entry);
      return bytes.byteLength;
    }
    let crc = 0, size = 0;
    await this.#write(localHeader({ ...named, crc, packed: 0, size }));
    const from = this.#at, deflate = createDeflateRaw();
    const written = (async () => { for await (const chunk of deflate) await this.#write(chunk as Uint8Array); })();
    // Awaited below; one that fails first is told there, not as a rejection nobody took.
    written.catch(() => undefined);
    try {
      for await (const part of parts) {
        const bytes = typeof part === "string" ? Buffer.from(part, "utf8") : part;
        if (!bytes.byteLength) continue;
        crc = crc32(bytes, crc); size += bytes.byteLength;
        if (!deflate.write(bytes)) await Promise.race([once(deflate, "drain"), written]);
      }
      deflate.end();
      await written;
    } catch (error) {
      deflate.destroy();
      await written.catch(() => undefined);
      this.#at = at;
      throw error;
    }
    const entry = { ...named, at, crc, size, packed: this.#at - from };
    await this.#write(localHeader(entry), at);
    this.#entries.push(entry);
    return size;
  }

  /** The list of entries, without which the file is no archive. */
  async end(): Promise<number> {
    const at = this.#at;
    for (const entry of this.#entries) await this.#write(directoryEntry(entry));
    const size = this.#at - at, count = this.#entries.length;
    if (count >= MANY || at >= LIMIT || size >= LIMIT) {
      const tail = Buffer.alloc(76);
      tail.writeUInt32LE(0x0606_4b50, 0); tail.writeBigUInt64LE(44n, 4); tail.writeUInt16LE(BY_UNIX | VERSION, 12); tail.writeUInt16LE(VERSION, 14);
      tail.writeBigUInt64LE(BigInt(count), 24); tail.writeBigUInt64LE(BigInt(count), 32); tail.writeBigUInt64LE(BigInt(size), 40); tail.writeBigUInt64LE(BigInt(at), 48);
      tail.writeUInt32LE(0x0706_4b50, 56); tail.writeBigUInt64LE(BigInt(this.#at), 64); tail.writeUInt32LE(1, 72);
      await this.#write(tail);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x0605_4b50, 0); end.writeUInt16LE(Math.min(count, MANY), 8); end.writeUInt16LE(Math.min(count, MANY), 10);
    end.writeUInt32LE(Math.min(size, LIMIT), 12); end.writeUInt32LE(Math.min(at, LIMIT), 16);
    await this.#write(end);
    await this.file.truncate(this.#at);
    return this.#at;
  }
}

import { materialErrors } from "../material-text-core.js";

/** An Office 97–2003 file is an OLE2 compound file: a small FAT file system whose streams hold the document ([MS-CFB]). */
const SIGNATURE = Buffer.from("d0cf11e0a1b11ae1", "hex");
/** Sector numbers from here up are markers (end of chain, free, FAT), never a place in the file. */
const FIRST_MARKER = 0xfffffffa;
const NO_ENTRY = 0xffffffff;
const HEADER_FAT_SECTORS = 109;
const MINI_SECTOR = 64;
const ENTRY = 128;

export const badDocument = (message: string) => materialErrors.invalid_document(message, { key: "workbench.material.error.bad-document" });
export const lockedDocument = (message: string) => materialErrors.locked_office(message, { key: "workbench.material.error.office-locked" });
export const tooOldDocument = (message: string) => materialErrors.office_too_old(message, { key: "workbench.material.error.office-too-old" });

export const isCompoundFile = (bytes: Uint8Array): boolean => SIGNATURE.equals(bytes.subarray(0, SIGNATURE.length));

/** The content of one stream at the top of the file, or undefined when there is none of that name, whatever its case. */
export type StreamReader = (name: string) => Buffer | undefined;

/**
 * Reads the directory and hands back the top-level streams only: an embedded object keeps its own `WordDocument` or `Workbook`
 * further down, which is not this document. A chain that loops or leaves the file is refused, so no stream is longer than the file.
 */
export function openCompoundFile(bytes: Buffer): StreamReader {
  const shift = bytes.readUInt16LE(30);
  if ((shift !== 9 && shift !== 12) || bytes.readUInt16LE(32) !== 6) throw badDocument("Unsupported compound file sector size");
  const size = 1 << shift, sectors = Math.ceil(bytes.length / size) - 1;
  const sector = (index: number): Buffer => {
    if (index >= sectors) throw badDocument("Compound file sector is outside the file");
    return bytes.subarray((index + 1) * size, (index + 2) * size);
  };
  const chain = (start: number, next: (index: number) => number, longest: number): number[] => {
    const found: number[] = [];
    for (let at = start; at < FIRST_MARKER; at = next(at)) {
      if (found.length >= longest) throw badDocument("Compound file chain does not end");
      found.push(at);
    }
    return found;
  };

  const perSector = size / 4;
  const listNext = (index: number) => sector(index).readUInt32LE(size - 4);
  const fat = [
    ...Array.from({ length: HEADER_FAT_SECTORS }, (_, index) => bytes.readUInt32LE(76 + index * 4)),
    ...chain(bytes.readUInt32LE(68), listNext, sectors)
      .flatMap(index => Array.from({ length: perSector - 1 }, (_, slot) => sector(index).readUInt32LE(slot * 4))),
  ].filter(index => index < FIRST_MARKER);
  const next = (index: number): number => {
    const holder = fat[Math.floor(index / perSector)];
    if (holder === undefined) throw badDocument("Compound file sector has no allocation entry");
    return sector(holder).readUInt32LE((index % perSector) * 4);
  };
  const read = (start: number) => Buffer.concat(chain(start, next, sectors).map(sector));

  const directory = read(bytes.readUInt32LE(48));
  const miniLimit = bytes.readUInt32LE(56), miniFat = read(bytes.readUInt32LE(60)), mini = read(directory.readUInt32LE(116));
  const readMini = (start: number) => Buffer.concat(chain(start, index => miniFat.readUInt32LE(index * 4), miniFat.length / 4)
    .map(index => mini.subarray(index * MINI_SECTOR, (index + 1) * MINI_SECTOR)));

  const streams = new Map<string, { start: number; length: number }>();
  const pending = [directory.readUInt32LE(76)], seen = new Set<number>();
  while (pending.length) {
    const id = pending.pop()!, at = id * ENTRY;
    if (id === NO_ENTRY || seen.has(id)) continue;
    seen.add(id);
    const nameEnd = at + Math.min(64, Math.max(2, directory.readUInt16LE(at + 64))) - 2;
    if (directory[at + 66] === 2) {
      streams.set(directory.toString("utf16le", at, nameEnd).toUpperCase(), { start: directory.readUInt32LE(at + 116), length: directory.readUInt32LE(at + 120) });
    }
    pending.push(directory.readUInt32LE(at + 68), directory.readUInt32LE(at + 72));
  }
  return name => {
    const stream = streams.get(name.toUpperCase());
    return stream && (stream.length < miniLimit ? readMini(stream.start) : read(stream.start)).subarray(0, stream.length);
  };
}

/** Parts of a real file never overlap, so reading them all costs at most the stream. Records that point at each other run out here. */
export function readingAllowance(stream: Buffer): (bytes: number) => void {
  let left = stream.length;
  return bytes => {
    left -= bytes;
    if (left < 0) throw badDocument("Document parts overlap");
  };
}

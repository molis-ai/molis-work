import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/**
 * Real Word, Excel and PowerPoint 97 files, written by LibreOffice 26 (`textutil.doc`: by macOS) from text made up for these tests.
 * They hold what a hand-built file would get wrong: the writers' own sector layout, property pages and record order.
 */
export type Office97Sample = "report.doc" | "textutil.doc" | "long.doc" | "ledger.xls" | "customers.xls" | "deck.ppt";
export const office97 = (name: Office97Sample): Buffer => gunzipSync(readFileSync(new URL(`./office-97/${name}.gz`, import.meta.url)));

const SECTOR = 512;
const END = 0xfffffffe, NONE = 0xffffffff;

/** A compound file holding the given streams, for the cases no office suite will write: damaged, hostile or locked ones. */
export function compoundFile(streams: Record<string, Buffer>): Buffer {
  const names = Object.keys(streams), chains: number[] = [], body: Buffer[] = [];
  const put = (data: Buffer): number => {
    const start = body.length, count = Math.max(1, Math.ceil(data.length / SECTOR));
    for (let index = 0; index < count; index += 1) {
      body.push(Buffer.concat([data.subarray(index * SECTOR, (index + 1) * SECTOR)], SECTOR));
      chains.push(index === count - 1 ? END : start + index + 1);
    }
    return start;
  };
  const directory = Buffer.alloc((names.length + 1) * 128);
  const entry = (index: number, name: string, type: number, start: number, length: number, right: number, child: number) => {
    const at = index * 128;
    directory.write(name, at, "utf16le");
    directory.writeUInt16LE(name.length * 2 + 2, at + 64);
    directory[at + 66] = type;
    for (const [offset, value] of [[68, NONE], [72, right], [76, child], [116, start], [120, length]] as const) directory.writeUInt32LE(value, at + offset);
  };
  entry(0, "Root Entry", 5, END, 0, NONE, names.length ? 1 : NONE);
  names.forEach((name, index) => entry(index + 1, name, 2, put(streams[name]!), streams[name]!.length, index + 2 <= names.length ? index + 2 : NONE, NONE));
  const directoryStart = put(directory), fatStart = body.length;
  // The header lists the first 109 table sectors. A file past some 7 MB lists the rest in sectors of their own.
  let fatSectors = 1, listSectors = 0;
  while ((body.length + fatSectors + listSectors) * 4 > fatSectors * SECTOR) { fatSectors += 1; listSectors = Math.ceil(Math.max(0, fatSectors - 109) / 127); }
  const fat = Buffer.alloc(fatSectors * SECTOR, 0xff);
  chains.forEach((next, index) => fat.writeUInt32LE(next, index * 4));
  const header = Buffer.alloc(SECTOR);
  header.write("d0cf11e0a1b11ae1", "hex");
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  // No stream is short enough for the mini stream: the real files cover that.
  for (const [offset, value] of [[48, directoryStart], [56, 0], [60, END], [68, listSectors ? fatStart + fatSectors : END]] as const) header.writeUInt32LE(value, offset);
  header.fill(0xff, 76);
  const lists = Buffer.alloc(listSectors * SECTOR, 0xff);
  for (let index = 0; index < fatSectors; index += 1) {
    const listed = index - 109, list = Math.floor(listed / 127);
    if (listed < 0) header.writeUInt32LE(fatStart + index, 76 + index * 4);
    else lists.writeUInt32LE(fatStart + index, list * SECTOR + listed % 127 * 4);
  }
  for (let list = 0; list < listSectors; list += 1) lists.writeUInt32LE(list === listSectors - 1 ? END : fatStart + fatSectors + list + 1, (list + 1) * SECTOR - 4);
  return Buffer.concat([header, ...body, fat, lists]);
}

const u16 = (...values: number[]) => { const out = Buffer.alloc(values.length * 2); values.forEach((value, index) => out.writeUInt16LE(value, index * 2)); return out; };
const u32 = (...values: number[]) => { const out = Buffer.alloc(values.length * 4); values.forEach((value, index) => out.writeUInt32LE(value >>> 0, index * 4)); return out; };
export const bytesOf = { u16, u32 };

/** One Excel record. */
export const biff = (type: number, ...data: Buffer[]): Buffer => { const body = Buffer.concat(data); return Buffer.concat([u16(type, body.length), body]); };
/** An Excel string: its length in one or two bytes, its width, its characters. */
export const biffText = (text: string, options: { short?: boolean; wide?: boolean } = {}): Buffer => {
  const wide = options.wide ?? /[^\u0000-\u00ff]/u.test(text);
  return Buffer.concat([options.short ? Buffer.from([text.length]) : u16(text.length), Buffer.from([wide ? 1 : 0]), Buffer.from(text, wide ? "utf16le" : "latin1")]);
};
const BIFF_END = biff(0x000a);
/** A workbook from its global records and its sheets' records. `at` puts a sheet's entry on another sheet's place. */
export function workbook(globals: Buffer[], sheets: Array<{ name: string; cells: Buffer[]; at?: number }>): Buffer {
  const start = (kind: number) => biff(0x0809, u16(0x0600, kind, 0, 0), u32(0, 0));
  const bodies = sheets.map(sheet => Buffer.concat([start(0x10), ...sheet.cells, BIFF_END]));
  const build = (places: number[]) => Buffer.concat([start(5), ...globals,
    ...sheets.map((sheet, index) => biff(0x0085, u32(places[index]!), Buffer.from([0, 0]), biffText(sheet.name, { short: true }))), BIFF_END]);
  let next = build(sheets.map(() => 0)).length;
  const places = bodies.map(body => { const place = next; next += body.length; return place; });
  return compoundFile({ Workbook: Buffer.concat([build(sheets.map((sheet, index) => places[sheet.at ?? index]!)), ...bodies]) });
}

/** One PowerPoint record; a container holds other records. */
export const pptAtom = (type: number, data: Buffer, instance = 0): Buffer => Buffer.concat([u16(instance << 4, type), u32(data.length), data]);
export const pptContainer = (type: number, children: Buffer[], instance = 0): Buffer => {
  const data = Buffer.concat(children);
  return Buffer.concat([u16(instance << 4 | 15, type), u32(data.length), data]);
};
/** A deck saved once per entry of `saves`: each save holds the objects it wrote, by number. Object 1 is the document. */
export function deck(saves: Array<Record<number, Buffer>>, token = 0xe391c05f): Buffer {
  let stream = Buffer.alloc(0), edit = 0;
  for (const objects of saves) {
    const entries: Buffer[] = [];
    for (const [number, object] of Object.entries(objects)) {
      entries.push(u32(Number(number) | 1 << 20, stream.length));
      stream = Buffer.concat([stream, object]);
    }
    const directory = stream.length;
    stream = Buffer.concat([stream, pptAtom(0x1772, Buffer.concat(entries))]);
    const previous = edit;
    edit = stream.length;
    stream = Buffer.concat([stream, pptAtom(0x0ff5, u32(0, 0, previous, directory, 1, 0, 0))]);
  }
  return compoundFile({ "PowerPoint Document": stream, "Current User": Buffer.concat([u16(0, 0x0ff6), u32(24, 20, token, edit), Buffer.alloc(12)]) });
}

/** One Word property: its code and its operand. */
export const sprm = (code: number, ...operand: number[]): Buffer => Buffer.concat([u16(code), Buffer.from(operand)]);
interface WordRun { length: number; list?: Buffer }
interface WordOptions { ident?: number; version?: number; flags?: number; lists?: Buffer[]; characters?: WordRun[]; paragraphs?: WordRun[]; data?: Buffer }

/** A page of properties for runs that follow each other from `start`. */
function propertyPage(start: number, runs: readonly WordRun[], width: number, encode: (list: Buffer) => Buffer): Buffer {
  const page = Buffer.alloc(SECTOR);
  let from = start, free = SECTOR - 2;
  page[SECTOR - 1] = runs.length;
  runs.forEach((run, index) => {
    page.writeUInt32LE(from, index * 4);
    page.writeUInt32LE(from += run.length, index * 4 + 4);
    if (!run.list) return;
    const entry = encode(run.list);
    free = (free - entry.length) & ~1;
    entry.copy(page, free);
    page[(runs.length + 1) * 4 + index * width] = free / 2;
  });
  return page;
}

/**
 * A Word document whose body is the given pieces, narrow ones in Windows-1252. `change` is what a fast save writes beside a piece and
 * `lists` the properties it can refer to; `characters` and `paragraphs` format the text of narrow pieces from the first character on.
 */
export function wordPieces(pieces: Array<{ text: string; wide: boolean; change?: number }>, options: WordOptions = {}): Buffer {
  const encoded = pieces.map(piece => piece.wide ? Buffer.from(piece.text, "utf16le") : Buffer.from([...piece.text].map(char => char === "’" ? 0x92 : char === "€" ? 0x80 : char.charCodeAt(0))));
  const main = Buffer.alloc(4 * SECTOR), places: Buffer[] = [], positions = [0];
  let at = main.length;
  pieces.forEach((piece, index) => {
    places.push(u16(0), u32(piece.wide ? at : (at * 2 | 0x40000000)), u16(piece.change ?? 0));
    positions.push(positions[index]! + piece.text.length);
    at += encoded[index]!.length;
  });
  const plc = Buffer.concat([u32(...positions), ...places]);
  const clx = Buffer.concat([...(options.lists ?? []).flatMap(list => [Buffer.from([1]), u16(list.length), list]), Buffer.from([2]), u32(plc.length), plc]);
  main.writeUInt16LE(options.ident ?? 0xa5ec, 0);
  main.writeUInt16LE(options.version ?? 0xc1, 2);
  main.writeUInt16LE(options.flags ?? 0, 0x0a);
  main.writeUInt32LE(positions.at(-1)!, 0x4c);
  main.writeUInt32LE(clx.length, 0x1a6);
  const tables = [clx];
  const format = (runs: readonly WordRun[] | undefined, location: number, number: number, width: number, encode: (list: Buffer) => Buffer) => {
    if (!runs) return;
    propertyPage(main.length, runs, width, encode).copy(main, number * SECTOR);
    main.writeUInt32LE(Buffer.concat(tables).length, location);
    main.writeUInt32LE(12, location + 4);
    tables.push(u32(main.length, at, number));
  };
  format(options.characters, 0xfa, 2, 1, list => Buffer.concat([Buffer.from([list.length]), list]));
  format(options.paragraphs, 0x102, 3, 13, list => Buffer.concat([Buffer.from([0, Math.ceil(list.length / 2) + 1]), u16(0), list, Buffer.alloc(list.length % 2)]));
  return compoundFile({ WordDocument: Buffer.concat([main, ...encoded]), "0Table": Buffer.concat(tables), ...(options.data ? { Data: options.data } : {}) });
}

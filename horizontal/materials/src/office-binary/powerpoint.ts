import type { OutputBudget } from "../ooxml-archive.js";
import { badDocument, lockedDocument, readingAllowance, type StreamReader } from "./compound-file.js";

/** The records that lead to the text of slides and speaker notes ([MS-PPT] 2.13.24). */
const RECORD = {
  document: 0x03e8, slidePersist: 0x03f3, notesFacts: 0x03f1, outlineReference: 0x0f9e, textHeader: 0x0f9f, wideText: 0x0fa0, narrowText: 0x0fa8,
  slideList: 0x0ff0, userEdit: 0x0ff5, persistDirectory: 0x1772,
} as const;
/** Slide number, two kinds of date, header, footer, and a date with its own format: each stands in the text as one `*`. */
const PLACEHOLDERS: ReadonlySet<number> = new Set([0x0fd8, 0x0ff7, 0x0ff8, 0x0ff9, 0x0ffa, 0x1015]);
const ENCRYPTED = 0xf3d1c4df;
const HEADER = 8;
/** Groups of shapes nest; a real deck stays far below this. */
const MAX_DEPTH = 64;

interface PptRecord { type: number; instance: number; container: boolean; data: Buffer }
interface Listed { persist: number; slideId: number; outline: string[] }

function recordAt(stream: Buffer, at: number): PptRecord & { end: number } {
  const version = stream.readUInt16LE(at), end = at + HEADER + stream.readUInt32LE(at + 4);
  if (end > stream.length) throw badDocument("PowerPoint record is outside its container");
  return { type: stream.readUInt16LE(at + 2), instance: version >> 4, container: (version & 15) === 15, data: stream.subarray(at + HEADER, end), end };
}

function* children(data: Buffer): Generator<PptRecord> {
  for (let at = 0; at + HEADER <= data.length;) {
    const record = recordAt(data, at);
    yield record;
    at = record.end;
  }
}

/** Every record below a container that is not one itself, in order. */
function* leaves(data: Buffer, depth = 0): Generator<PptRecord> {
  if (depth > MAX_DEPTH) throw badDocument("PowerPoint records nest too deeply");
  for (const record of children(data)) {
    if (record.container) yield* leaves(record.data, depth + 1);
    else yield record;
  }
}

/** Where each numbered object is. Every save adds an edit that points back to the one before; the latest place counts. */
function persistedObjects(stream: Buffer, latestEdit: number, spend: (bytes: number) => void): { document: number; places: Map<number, number> } {
  const places = new Map<number, number>();
  let document: number | undefined;
  for (let at = latestEdit, before = stream.length; at;) {
    if (at >= before) throw badDocument("PowerPoint edits do not lead back");
    before = at;
    const edit = recordAt(stream, at);
    if (edit.type !== RECORD.userEdit) throw badDocument("PowerPoint edit is missing");
    document ??= edit.data.readUInt32LE(16);
    const directory = recordAt(stream, edit.data.readUInt32LE(12));
    if (directory.type !== RECORD.persistDirectory) throw badDocument("PowerPoint object directory is missing");
    spend(2 * HEADER + edit.data.length + directory.data.length);
    for (let entry = 0; entry + 4 <= directory.data.length;) {
      const packed = directory.data.readUInt32LE(entry), first = packed & 0xfffff, count = packed >>> 20;
      entry += 4;
      for (let index = 0; index < count; index += 1, entry += 4) {
        const place = directory.data.readUInt32LE(entry);
        if (!places.has(first + index)) places.set(first + index, place);
      }
    }
    at = edit.data.readUInt32LE(8);
  }
  if (document === undefined) throw badDocument("PowerPoint file has no edit");
  return { document, places };
}

const plainText = (text: string) => text.replace(/\r\n?|\u000b/gu, "\n").replace(/[\u0000-\u0008\u000c-\u001f]/gu, "").trim();

/**
 * The text blocks of a slide or of a list of slides, in order. A placeholder's `*` is dropped: the number or date it stands for is
 * worked out when the slide is shown. `outline` holds the texts a slide only refers to.
 */
function textBlocks(records: Iterable<PptRecord>, budget: OutputBudget, outline: readonly string[] = []): string[] {
  const blocks: string[] = [];
  let text: string | undefined, dropped: Set<number> = new Set();
  const end = () => {
    if (text !== undefined) blocks.push(dropped.size ? text.split("").filter((_, at) => !dropped.has(at)).join("") : text);
    text = undefined;
    dropped = new Set();
  };
  for (const { type, data } of records) {
    if (type === RECORD.wideText || type === RECORD.narrowText) {
      end();
      text = data.toString(type === RECORD.wideText ? "utf16le" : "latin1");
      budget.consume(text.length);
    } else if (type === RECORD.outlineReference) {
      end();
      const referred = outline[data.readUInt32LE(0)] ?? "";
      budget.consume(referred.length);
      blocks.push(referred);
    } else if (PLACEHOLDERS.has(type) && text !== undefined) dropped.add(data.readUInt32LE(0));
  }
  end();
  return blocks;
}

/** The slides (list 0) or notes (list 2) in their order, with the texts the list keeps for each. */
function listed(document: PptRecord, list: number, budget: OutputBudget): Listed[] {
  const found: Listed[] = [];
  for (const { type, instance, data } of children(document.data)) {
    if (type !== RECORD.slideList || instance !== list) continue;
    let current: (Listed & { texts: PptRecord[] }) | undefined;
    // One header per text, so an empty text still takes its place in the numbering.
    const close = () => {
      if (!current) return;
      const texts: PptRecord[][] = [];
      for (const record of current.texts) { if (record.type === RECORD.textHeader) texts.push([]); else texts.at(-1)?.push(record); }
      current.outline.push(...texts.map(group => textBlocks(group, budget).join("\n")));
      found.push({ persist: current.persist, slideId: current.slideId, outline: current.outline });
    };
    for (const record of children(data)) {
      if (record.type === RECORD.slidePersist) {
        close();
        current = { persist: record.data.readUInt32LE(0), slideId: record.data.readUInt32LE(12), outline: [], texts: [] };
      } else current?.texts.push(record);
    }
    close();
  }
  return found;
}

/** Each slide's text and speaker notes under its number, the way a PPTX deck is read. */
export function extractPowerPoint(stream: StreamReader, deck: Buffer, budget: OutputBudget): string {
  const user = stream("Current User");
  if (!user) throw badDocument("PowerPoint file has no current user stream");
  if (user.readUInt32LE(12) === ENCRYPTED) throw lockedDocument("PowerPoint file is encrypted");
  const spend = readingAllowance(deck), { document, places } = persistedObjects(deck, user.readUInt32LE(16), spend);
  const object = (persist: number): PptRecord | undefined => {
    const place = places.get(persist);
    if (place === undefined) return undefined;
    const record = recordAt(deck, place);
    spend(HEADER + record.data.length);
    return record;
  };
  const root = object(document);
  if (root?.type !== RECORD.document) throw badDocument("PowerPoint document is missing");

  const notes = new Map<number, string[]>(), usedNotes = new Set<number>();
  for (const { persist } of listed(root, 2, budget)) {
    const page = object(persist), records = page ? [...leaves(page.data)] : [], facts = records.find(record => record.type === RECORD.notesFacts);
    if (facts) notes.set(facts.data.readUInt32LE(0), textBlocks(records, budget));
  }
  return listed(root, 0, budget).flatMap(({ persist, slideId, outline }, index) => {
    // A slide the file no longer holds still has the text the list kept for it.
    const slide = object(persist), slideNotes = notes.get(slideId);
    if (slideNotes) {
      if (usedNotes.has(slideId)) for (const block of slideNotes) budget.consume(block.length);
      else usedNotes.add(slideId);
    }
    const lines = [...slide ? textBlocks(leaves(slide.data), budget, outline) : outline, ...slideNotes ?? []].map(plainText).filter(Boolean);
    if (!lines.length) return [];
    const heading = `## Slide ${index + 1}\n`;
    budget.consume(heading.length + lines.length);
    return [`${heading}${lines.join("\n")}`];
  }).join("\n\n");
}

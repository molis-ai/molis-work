import type { OutputBudget } from "../ooxml-archive.js";
import { badDocument, lockedDocument, tooOldDocument, type StreamReader } from "./compound-file.js";

/** Offsets into the File Information Block, and the paragraph and character properties read here ([MS-DOC] 2.5, 2.6). */
const FIB = { ident: 0, version: 2, flags: 0x0a, lengths: 0x4c, characterPages: 0xfa, paragraphPages: 0x102, pieces: 0x1a2 } as const;
const WORD_97 = 0xa5ec, WORD_95 = 0xa5dc;
const SPRM = { deleted: 0x0800, inTable: 0x2416, rowEnd: 0x2417, hugeParagraph: [0x6645, 0x6646], tableDefinition: 0xd608, changeTabs: 0xc615 } as const;
/** Operand bytes by the operation's top three bits; 6 is counted by its own first byte. */
const OPERAND_BYTES = [1, 1, 2, 4, 2, 2, 0, 3];
const PAGE = 512;

interface Run { from: number; to: number }
interface Paragraph extends Run { heading: number; inTable: boolean; rowEnd: boolean }

const slice = (buffer: Buffer, start: number, length: number): Buffer => {
  if (start + length > buffer.length) throw badDocument("Word table is outside its stream");
  return buffer.subarray(start, start + length);
};

/** Each operation of a property list with its operand. */
function* operations(list: Buffer): Generator<{ code: number; operand: Buffer }> {
  for (let at = 0; at + 2 < list.length;) {
    const code = list.readUInt16LE(at), kind = code >> 13;
    at += 2;
    // A tab change of 255 has its length spread over its content. Nothing read here follows one.
    if (code === SPRM.changeTabs && list[at] === 255) return;
    const length = kind !== 6 ? OPERAND_BYTES[kind]! : code === SPRM.tableDefinition ? list.readUInt16LE(at) + 1 : list[at]! + 1;
    yield { code, operand: list.subarray(at, at + length) };
    at += length;
  }
}

/** The formatted runs a table of 512-byte property pages describes. `width` is the size of one run's entry in the page. */
function* formattedRuns(main: Buffer, table: Buffer, location: number, width: number): Generator<Run & { page: Buffer; at: number }> {
  const plc = slice(table, main.readUInt32LE(location), main.readUInt32LE(location + 4));
  const count = Math.floor((plc.length - 4) / 8), pages = new Set<number>();
  for (let index = 0; index < count; index += 1) pages.add(plc.readUInt32LE((count + 1 + index) * 4) & 0x3fffff);
  for (const number of pages) {
    const page = slice(main, number * PAGE, PAGE), runs = page[PAGE - 1]!;
    for (let run = 0; run < runs; run += 1) {
      yield { from: page.readUInt32LE(run * 4), to: page.readUInt32LE(run * 4 + 4), page, at: page[(runs + 1) * 4 + run * width]! * 2 };
    }
  }
}

const byStart = (a: Run, b: Run) => a.from - b.from;

/** Text struck out by change tracking is still in the file. It is no longer what the document says. */
function deletedRuns(main: Buffer, table: Buffer): Run[] {
  const deleted: Run[] = [];
  for (const { from, to, page, at } of formattedRuns(main, table, FIB.characterPages, 1)) {
    if (!at) continue;
    for (const { code, operand } of operations(page.subarray(at + 1, at + 1 + page[at]!))) {
      if (code === SPRM.deleted && operand[0]) deleted.push({ from, to });
    }
  }
  return deleted.sort(byStart);
}

function paragraphs(main: Buffer, table: Buffer, data: Buffer | undefined): Paragraph[] {
  const found: Paragraph[] = [];
  for (const { from, to, page, at } of formattedRuns(main, table, FIB.paragraphPages, 13)) {
    const paragraph: Paragraph = { from, to, heading: 0, inTable: false, rowEnd: false };
    found.push(paragraph);
    if (!at) continue;
    const properties = page[at] ? page.subarray(at + 1, at + page[at]! * 2) : page.subarray(at + 2, at + 2 + page[at + 1]! * 2);
    // Styles 1 to 9 are Word's own Heading 1 to Heading 9 in every document.
    const style = properties.length >= 2 ? properties.readUInt16LE(0) : 0;
    if (style <= 9) paragraph.heading = Math.min(style, 6);
    const apply = (list: Buffer, nested: boolean): void => {
      for (const { code, operand } of operations(list)) {
        if (code === SPRM.inTable) paragraph.inTable = operand[0] === 1;
        else if (code === SPRM.rowEnd) paragraph.rowEnd = operand[0] === 1;
        else if (!nested && data && (SPRM.hugeParagraph as readonly number[]).includes(code)) {
          // The properties of a wide table's row outgrow the page and are kept in the Data stream.
          const start = operand.readUInt32LE(0);
          apply(slice(data, start + 2, data.readUInt16LE(start)), true);
        }
      }
    };
    apply(properties.subarray(2), false);
  }
  return found.sort(byStart);
}

/** The first run that ends after `offset`. */
function runFrom(runs: readonly Run[], offset: number): number {
  let low = 0, high = runs.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (runs[middle]!.to <= offset) low = middle + 1; else high = middle;
  }
  return low;
}

interface Piece { start: number; end: number; offset: number; wide: boolean }

/** The document's text is kept in pieces, in reading order, each at its own place in the stream. */
function textPieces(main: Buffer, table: Buffer): Piece[] {
  const clx = slice(table, main.readUInt32LE(FIB.pieces), main.readUInt32LE(FIB.pieces + 4));
  let at = 0;
  while (clx[at] === 1) at += 3 + clx.readUInt16LE(at + 1);
  if (clx[at] !== 2) throw badDocument("Word document has no piece table");
  const plc = slice(clx, at + 5, clx.readUInt32LE(at + 1)), count = Math.floor((plc.length - 4) / 12);
  return Array.from({ length: count }, (_, index) => {
    const place = plc.readUInt32LE((count + 1) * 4 + index * 8 + 2), narrow = (place & 0x40000000) !== 0;
    return { start: plc.readUInt32LE(index * 4), end: plc.readUInt32LE(index * 4 + 4),
      offset: narrow ? (place & 0x3fffffff) >>> 1 : place & 0x3fffffff, wide: !narrow };
  });
}

const tableCell = (text: string) => text.trim().replace(/\s*\n\s*/gu, " ").replaceAll("|", "\\|");

/** Collects blocks of Markdown from Word's text, whose control characters mark paragraphs, cells and fields. */
class WordBlocks {
  readonly blocks: string[] = [];
  private text = "";
  private row: string[] = [];
  private rows: string[][] = [];
  /** Open fields, innermost last; true while the field's instruction, not its result, is being read. */
  private fields: boolean[] = [];
  private instructions = 0;

  constructor(private readonly paragraphs: readonly Paragraph[]) {}

  add(token: string, offset: number): void {
    const code = token.charCodeAt(0);
    if (code === 0x13) { this.fields.push(true); this.instructions += 1; }
    else if (code === 0x14 || code === 0x15) {
      if (this.fields.pop()) this.instructions -= 1;
      if (code === 0x14) this.fields.push(false);
    }
    else if (this.instructions) return;
    else if (code >= 0x20) this.text += token;
    else if (code === 0x07) this.endCell(this.at(offset)?.rowEnd === true);
    else if (code === 0x0d || code === 0x0c) {
      const paragraph = this.at(offset);
      if (paragraph?.inTable) this.text += "\n"; else this.endParagraph(paragraph?.heading ?? 0);
    }
    else if (code === 0x09) this.text += "\t";
    else if (code === 0x0a || code === 0x0b || code === 0x0e) this.text += "\n";
    else if (code === 0x1e) this.text += "-";
    // The rest stand for pictures, note numbers and optional hyphens, which have no text.
  }

  /** The end of the body, or of the notes or text boxes kept after it. */
  finish(): void {
    if (this.row.length) this.endCell(true);
    this.endParagraph(0);
    this.fields = [];
    this.instructions = 0;
  }

  private at(offset: number): Paragraph | undefined {
    const paragraph = this.paragraphs[runFrom(this.paragraphs, offset)];
    return paragraph && paragraph.from <= offset ? paragraph : undefined;
  }

  private endCell(rowEnd: boolean): void {
    if (!rowEnd) this.row.push(tableCell(this.text));
    else if (this.row.length) { this.rows.push(this.row); this.row = []; }
    this.text = "";
  }

  private endParagraph(heading: number): void {
    if (this.rows.length) {
      const [head, ...rest] = this.rows.map(row => `| ${row.join(" | ")} |`);
      this.blocks.push([head, `|${" --- |".repeat(this.rows[0]!.length)}`, ...rest].join("\n"));
      this.rows = [];
    }
    const text = this.text.trim();
    if (text) this.blocks.push(heading ? `${"#".repeat(heading)} ${text.replace(/\s*\n\s*/gu, " ")}` : text);
    this.text = "";
  }
}

/** Body, footnotes, endnotes and text boxes as Markdown. Headers, footers and comments are left out, as they are for DOCX. */
export function extractWord(stream: StreamReader, main: Buffer, budget: OutputBudget): string {
  const ident = main.readUInt16LE(FIB.ident), flags = main.readUInt16LE(FIB.flags);
  if (ident === WORD_95 || (ident === WORD_97 && main.readUInt16LE(FIB.version) < 0xc0)) throw tooOldDocument("Word document predates Word 97");
  if (ident !== WORD_97) throw badDocument("Not a Word document stream");
  if (flags & 0x100) throw lockedDocument("Word document is encrypted");
  const table = stream(flags & 0x200 ? "1Table" : "0Table");
  if (!table) throw badDocument("Word document has no table stream");

  const pieces = textPieces(main, table), deleted = deletedRuns(main, table);
  const blocks = new WordBlocks(paragraphs(main, table, stream("Data")));
  const decoder = new TextDecoder("windows-1252");
  const [body, footnotes, headers, , comments, endnotes, textBoxes] = Array.from({ length: 7 }, (_, index) => main.readUInt32LE(FIB.lengths + index * 4));
  let position = 0;
  for (const [length, shown] of [[body!, true], [footnotes!, true], [headers!, false], [comments!, false], [endnotes!, true], [textBoxes!, true]] as const) {
    const start = position, end = position += length;
    if (!shown || !length) continue;
    for (const piece of pieces) {
      const from = Math.max(piece.start, start), count = Math.min(piece.end, end) - from;
      if (count <= 0) continue;
      budget.consume(count);
      const unit = piece.wide ? 2 : 1, offset = piece.offset + (from - piece.start) * unit;
      const bytes = slice(main, offset, count * unit), text = piece.wide ? bytes.toString("utf16le") : decoder.decode(bytes);
      const add = (first: number, last: number) => {
        for (const token of text.slice(first, last).matchAll(/[^\u0000-\u001f]+|[\u0000-\u001f]/gu)) blocks.add(token[0], offset + (first + token.index) * unit);
      };
      let kept = 0;
      for (let index = runFrom(deleted, offset); index < deleted.length && deleted[index]!.from < offset + bytes.length; index += 1) {
        const gone = deleted[index]!;
        add(kept, Math.max(kept, Math.floor((gone.from - offset) / unit)));
        kept = Math.max(kept, Math.ceil((gone.to - offset) / unit));
      }
      add(kept, count);
    }
    blocks.finish();
  }
  return blocks.blocks.join("\n\n");
}

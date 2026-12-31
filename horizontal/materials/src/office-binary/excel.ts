import type { OutputBudget } from "../ooxml-archive.js";
import { excelNumber, excelNumberKinds } from "../excel-numbers.js";
import { normalizeCellText, sheetsText, type WorkbookCell as Cell, type WorkbookRow, type WorkbookSheet } from "../ooxml-extract.js";
import { badDocument, lockedDocument, readingAllowance, tooOldDocument } from "./compound-file.js";

/** The BIFF8 records that carry text, values or the formats that make a number a date ([MS-XLS] 2.3). */
const RECORD = {
  formula: 0x0006, eof: 0x000a, date1904: 0x0022, filePass: 0x002f, continued: 0x003c, sheet: 0x0085, multipleRk: 0x00bd, richText: 0x00d6,
  cellFormat: 0x00e0, sharedStrings: 0x00fc, sharedText: 0x00fd, number: 0x0203, text: 0x0204, booleanOrError: 0x0205, formulaText: 0x0207,
  rk: 0x027e, numberFormat: 0x041e, start: 0x0809,
} as const;
const BIFF8 = 0x0600;
const ERRORS: Readonly<Record<number, string>> = {
  0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A",
};
const words = (text: string): Cell => ({ kind: "text", text: normalizeCellText(text) });

interface BiffRecord { type: number; data: Buffer; parts: Buffer[] }

/** Records from `start` on; a record's CONTINUE records come with it as further parts. */
function* records(book: Buffer, start: number, spend: (bytes: number) => void): Generator<BiffRecord> {
  for (let at = start; at + 4 <= book.length;) {
    const type = book.readUInt16LE(at), parts: Buffer[] = [], from = at;
    do {
      const end = at + 4 + book.readUInt16LE(at + 2);
      parts.push(book.subarray(at + 4, end));
      at = end;
    } while (at + 4 <= book.length && book.readUInt16LE(at) === RECORD.continued);
    spend(Math.min(at, book.length) - from);
    yield { type, data: parts[0]!, parts };
  }
}

/** Strings that run on over CONTINUE records. The characters restate their width at each break; the data after them does not. */
class StringReader {
  private part = 0;
  constructor(private readonly parts: readonly Buffer[], private at = 0) {}

  get done(): boolean {
    while (this.part < this.parts.length && this.at >= this.parts[this.part]!.length) this.nextPart();
    return this.part >= this.parts.length;
  }

  /** A string with its flags; `long` strings count their characters in two bytes. */
  read(long: boolean): string {
    if (this.done) throw badDocument("Excel string is missing");
    const count = this.number(long ? 2 : 1), flags = this.number(1);
    const runs = flags & 8 ? this.number(2) * 4 : 0, phonetic = flags & 4 ? this.number(4) : 0;
    const text = this.characters(count, (flags & 1) !== 0);
    this.skip(runs + phonetic);
    return text;
  }

  skip(bytes: number): void {
    for (let left = bytes; left > 0 && !this.done;) {
      const step = Math.min(left, this.parts[this.part]!.length - this.at);
      this.at += step;
      left -= step;
    }
  }

  private number(bytes: number): number {
    const value = this.parts[this.part]!.readUIntLE(this.at, bytes);
    this.at += bytes;
    return value;
  }

  private nextPart(): void { this.part += 1; this.at = 0; }

  private characters(count: number, wide: boolean): string {
    let text = "";
    for (let left = count; left > 0;) {
      if (this.at >= this.parts[this.part]!.length) {
        this.nextPart();
        if (this.done) throw badDocument("Excel string ends early");
        wide = (this.number(1) & 1) !== 0;
      }
      const unit = wide ? 2 : 1, data = this.parts[this.part]!, step = Math.min(left, Math.floor((data.length - this.at) / unit));
      if (!step) throw badDocument("Excel string ends inside a character");
      text += data.toString(wide ? "utf16le" : "latin1", this.at, this.at += step * unit);
      left -= step;
    }
    return text;
  }
}

function rkNumber(value: number): number {
  let number: number;
  if (value & 2) number = value >> 2;
  else {
    const double = Buffer.alloc(8);
    double.writeInt32LE(value & ~3, 4);
    number = double.readDoubleLE(0);
  }
  return value & 1 ? number / 100 : number;
}

interface Workbook {
  sheets: Array<{ name: string; start: number }>;
  strings: string[];
  number(value: number, cellFormat: number): Cell | undefined;
}

function readGlobals(book: Buffer, spend: (bytes: number) => void): Workbook {
  const sheets: Workbook["sheets"] = [], strings: string[] = [], cellFormats: number[] = [], formats = new Map<number, string>();
  let epoch1904 = false, sawStart = false;
  for (const { type, data, parts } of records(book, 0, spend)) {
    if (type === RECORD.eof) break;
    if (type === RECORD.start) {
      sawStart = true;
      if (data.readUInt16LE(0) !== BIFF8) throw tooOldDocument("Excel workbook predates Excel 97");
    }
    if (type === RECORD.filePass) throw lockedDocument("Excel workbook is encrypted");
    if (type === RECORD.date1904) epoch1904 = data.readUInt16LE(0) === 1;
    else if (type === RECORD.cellFormat) cellFormats.push(data.readUInt16LE(2));
    else if (type === RECORD.numberFormat) formats.set(data.readUInt16LE(0), new StringReader(parts, 2).read(true));
    // Type 0 is a worksheet; charts and macro sheets hold no cells to read.
    else if (type === RECORD.sheet && data[5] === 0) sheets.push({ start: data.readUInt32LE(0), name: new StringReader(parts, 6).read(false) });
    else if (type === RECORD.sharedStrings) {
      const reader = new StringReader(parts, 8);
      for (let left = data.readUInt32LE(4); left > 0 && !reader.done; left -= 1) strings.push(normalizeCellText(reader.read(true)));
    }
  }
  if (!sawStart) throw badDocument("Excel workbook has no start record");
  const kinds = excelNumberKinds(cellFormats, formats);
  return { sheets, strings, number: (value, cellFormat) => excelNumber(value, kinds[cellFormat], epoch1904) };
}

function sheetCells(book: Buffer, start: number, workbook: Workbook, spend: (bytes: number) => void, budget: OutputBudget): WorkbookRow[] {
  const rows = new Map<number, Map<number, Cell>>();
  const put = (row: number, column: number, value: Cell | undefined) => {
    if (!value?.text) return;
    budget.consume(value.text.length + 1);
    let cells = rows.get(row);
    if (!cells) rows.set(row, cells = new Map());
    cells.set(column, value);
  };
  let depth = 0, formula: { row: number; column: number } | undefined;
  for (const { type, data, parts } of records(book, start, spend)) {
    // A chart placed on the sheet is a sheet of its own inside this one.
    if (type === RECORD.start) depth += 1;
    else if (type === RECORD.eof) { if (--depth <= 0) break; }
    if (depth !== 1) continue;
    if (type === RECORD.formulaText) {
      if (formula) put(formula.row, formula.column, words(new StringReader(parts).read(true)));
      formula = undefined;
    } else if (type === RECORD.multipleRk) {
      const first = data.readUInt16LE(2);
      for (let at = 4; at + 6 <= data.length - 2; at += 6) put(data.readUInt16LE(0), first + (at - 4) / 6, workbook.number(rkNumber(data.readInt32LE(at + 2)), data.readUInt16LE(at)));
    } else if (type === RECORD.sharedText || type === RECORD.number || type === RECORD.text || type === RECORD.richText || type === RECORD.rk
      || type === RECORD.booleanOrError || type === RECORD.formula) {
      const row = data.readUInt16LE(0), column = data.readUInt16LE(2), format = data.readUInt16LE(4);
      const truth = (value: number, isError: boolean): Cell => isError ? { kind: "error", text: ERRORS[value] ?? "#ERROR" } : { kind: "boolean", text: value ? "TRUE" : "FALSE" };
      if (type === RECORD.sharedText) put(row, column, words(workbook.strings[data.readUInt32LE(6)] ?? ""));
      else if (type === RECORD.text || type === RECORD.richText) put(row, column, words(new StringReader(parts, 6).read(true)));
      else if (type === RECORD.rk) put(row, column, workbook.number(rkNumber(data.readInt32LE(6)), format));
      else if (type === RECORD.booleanOrError) put(row, column, truth(data.readUInt8(6), data.readUInt8(7) === 1));
      else if (type === RECORD.number || data.readUInt16LE(12) !== 0xffff) put(row, column, workbook.number(data.readDoubleLE(6), format));
      // A formula's other results: its text follows in a record of its own, a truth value or an error is here, and 3 is empty.
      else if (data[6] === 0) formula = { row, column };
      else if (data[6] === 1 || data[6] === 2) put(row, column, truth(data.readUInt8(8), data[6] === 2));
    }
  }
  return [...rows].sort(([a], [b]) => a - b).map(([row, cells]) => ({ row: row + 1, cells, width: Math.max(...cells.keys()) + 1 }));
}

/** Every worksheet with its cells, each under its own column. */
export function readExcelSheets(book: Buffer, budget: OutputBudget): WorkbookSheet[] {
  const spend = readingAllowance(book), workbook = readGlobals(book, spend);
  return workbook.sheets.map(({ name, start }) => ({ name, rows: sheetCells(book, start, workbook, spend, budget) }));
}

/** Every worksheet as its name and tab-separated rows, the way an XLSX workbook is read. */
export function extractExcel(book: Buffer, budget: OutputBudget): string {
  return sheetsText(readExcelSheets(book, budget), budget);
}

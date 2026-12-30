import {
  OFFICE_ARCHIVE_LIMITS,
  type OfficeArchiveLimits,
  inspectOfficeZip,
  OoxmlExtractionError,
  OutputBudget,
  parseRels,
  readZipEntryBytes,
  scanXml,
  type InflateAccounting,
  type OoxmlErrorReason,
  type ZipEntry,
} from "./ooxml-archive.js";
import { excelNumber, excelNumberKinds, type ExcelNumberKind } from "./excel-numbers.js";

export { OoxmlExtractionError, type OoxmlErrorReason };

/** Excel's valid column range: A (1) .. XFD (16,384). */
const MAX_XLSX_COLUMNS = 16_384;

/** Show isolated cells beyond the tabular area by address instead of padding out thousands of blank columns. */
function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

/** Check an OOXML part before handing its bytes to a third-party reader. */
export function checkOfficeXml(name: string, bytes: Buffer): void {
  if (/\.(?:xml|rels)$/iu.test(name)) scanXml(bytes.toString("utf8"), OFFICE_ARCHIVE_LIMITS, {});
}

/** Third-party readers unpack the whole archive. Verify its actual expansion before dispatch. */
export function checkOfficeArchive(bytes: Buffer): void {
  const accounting: InflateAccounting = { totalExpandedBytes: 0, totalCompressedBytes: 0 };
  for (const entry of inspectOfficeZip(bytes).values()) {
    const content = readZipEntryBytes(bytes, entry, accounting, OFFICE_ARCHIVE_LIMITS);
    if (content.length !== entry.uncompressedSize) throw new OoxmlExtractionError("invalid_zip", "ZIP entry size mismatch");
    checkOfficeXml(entry.name, content);
  }
}

function columnIndexFromCellRef(ref: string | undefined): number | null {
  if (!ref) return null;
  const match = /^([A-Za-z]{1,3})(?:\d|$)/u.exec(ref);
  if (!match) return null;
  let col = 0;
  const letters = match[1]!.toUpperCase();
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col >= 1 && col <= MAX_XLSX_COLUMNS ? col - 1 : null;
}

function numericSuffix(name: string): number {
  const match = /(\d+)\.xml$/iu.exec(name);
  return match ? Number.parseInt(match[1]!, 10) : Number.MAX_SAFE_INTEGER;
}

type EntryTextReader = (entryPath: string) => string | null;

function createEntryTextReader(
  bytes: Buffer,
  entries: Map<string, ZipEntry>,
  accounting: InflateAccounting,
  limits: OfficeArchiveLimits,
  signal?: AbortSignal,
): EntryTextReader {
  return (entryPath: string): string | null => {
    const entry = entries.get(entryPath);
    return entry ? readZipEntryBytes(bytes, entry, accounting, limits, signal).toString("utf8") : null;
  };
}

export const normalizeCellText = (raw: string): string => raw.replace(/\r\n?/gu, "\n").replace(/\t/gu, " ").trim();

function parseSharedStrings(sharedXml: string, limits: OfficeArchiveLimits, signal?: AbortSignal): string[] {
  const sharedStrings: string[] = [];
  let inSi = false;
  let phoneticDepth = 0;
  let inText = false;
  let buf = "";
  scanXml(sharedXml, limits, {
    onOpen(_tag, local, _attrs, selfClosing) {
      if (local === "si") {
        inSi = true;
        buf = "";
        if (selfClosing) {
          sharedStrings.push("");
          inSi = false;
        }
      } else if (inSi && local === "rPh" && !selfClosing) {
        phoneticDepth += 1;
      } else if (inSi && phoneticDepth === 0 && local === "t" && !selfClosing) {
        inText = true;
      }
    },
    onText(text) {
      if (inSi && inText && phoneticDepth === 0) buf += text;
    },
    onClose(_tag, local) {
      if (local === "t") inText = false;
      else if (local === "rPh" && phoneticDepth > 0) phoneticDepth -= 1;
      else if (local === "si" && inSi) {
        sharedStrings.push(normalizeCellText(buf));
        inSi = false;
      }
    },
  }, signal);
  return sharedStrings;
}

/** One worksheet's rows as tab-separated lines, each value under its own column. `width` is the column after the row's last cell. */
export function createSheetRowWriter(budget: OutputBudget): (rowNumber: number, cells: ReadonlyMap<number, string>, width: number) => string {
  let tableWidth = 0;
  return (rowNumber, cells, width) => {
    const ordered = [...cells.entries()].sort((a, b) => a[0] - b[0]);
    const parts: string[] = [];
    let prevCol = -1;
    // A dense heading establishes the width for later rows. Never move a value under a nearer heading.
    const addressed = ordered.some(([col], i) => col >= tableWidth && col - (ordered[i - 1]?.[0] ?? -1) - 1 > 64);
    if (!addressed) tableWidth = Math.max(tableWidth, width);
    for (const [col, text] of ordered) {
      const gap = col - prevCol - 1;
      budget.consume(gap);
      if (addressed) {
        const address = "[" + columnName(col) + rowNumber + "] ";
        budget.consume(address.length);
        if (prevCol !== -1) parts.push(" ");
        parts.push(address);
      } else {
        parts.push("\t".repeat(col - Math.max(0, prevCol)));
      }
      parts.push(text);
      prevCol = col;
    }
    return parts.join("");
  };
}

/** One value of a sheet as it is read. A date is ISO text: what the workbook stores for it is a day count. */
export interface WorkbookCell { readonly kind: "text" | "number" | "date" | "boolean" | "error"; readonly text: string }
/** `cells`: by column, the first being 0; one with nothing in it is not there. `width`: the column after the row's last cell. */
export interface WorkbookRow { readonly row: number; readonly cells: ReadonlyMap<number, WorkbookCell>; readonly width: number }
export interface WorkbookSheet { readonly name: string; readonly rows: readonly WorkbookRow[] }

/** Sheets as their names and tab-separated rows; one with nothing in it is left out. */
export function sheetsText(sheets: readonly WorkbookSheet[], budget: OutputBudget): string {
  const sections: string[] = [];
  for (const { name, rows } of sheets) {
    if (!rows.length) continue;
    const line = createSheetRowWriter(budget);
    const lines = rows.map(({ row, cells, width }) => line(row, new Map([...cells].map(([column, cell]) => [column, cell.text])), width));
    budget.consume(name.length + 3 + (sections.length > 0 ? 2 : 0));
    sections.push(`# ${name}\n${lines.join("\n")}`);
  }
  return sections.join("\n\n");
}

/** What the workbook's styles make of a number, by the index a cell names (`s`). */
function parseNumberKinds(stylesXml: string | null, limits: OfficeArchiveLimits, signal?: AbortSignal): ExcelNumberKind[] {
  if (!stylesXml) return [];
  const written = new Map<number, string>(), cellFormats: number[] = [];
  let inCellFormats = false;
  scanXml(stylesXml, limits, {
    onOpen(_tag, local, attrs, selfClosing) {
      if (local === "numFmt" && attrs.formatCode !== undefined) written.set(Number(attrs.numFmtId), attrs.formatCode);
      else if (local === "cellXfs") inCellFormats = !selfClosing;
      else if (local === "xf" && inCellFormats) cellFormats.push(Number(attrs.numFmtId ?? 0));
    },
    onClose(_tag, local) { if (local === "cellXfs") inCellFormats = false; },
  }, signal);
  return excelNumberKinds(cellFormats, written);
}

/** A plain number as SpreadsheetML writes one; anything else a cell without a type holds is read as it is written. */
const WRITTEN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

function readSheetRows(
  sheetXml: string,
  sharedStrings: readonly string[],
  numbers: { readonly kinds: readonly ExcelNumberKind[]; readonly epoch1904: boolean },
  budget: OutputBudget,
  limits: OfficeArchiveLimits,
  signal?: AbortSignal,
): WorkbookRow[] {
  const rows: WorkbookRow[] = [];
  let rowNumber = 0;
  let inRow = false;
  let cells = new Map<number, WorkbookCell>();
  let nextCol = 0;
  let inCell = false;
  let cellType = "";
  let cellStyle = 0;
  let cellCol: number | null = null;
  let inValue = false;
  let inInline = false;
  let inInlineText = false;
  let valueBuf = "";
  let inlineBuf = "";

  scanXml(sheetXml, limits, {
    onOpen(_tag, local, attrs, selfClosing) {
      if (local === "row") {
        rowNumber = Number.isSafeInteger(Number(attrs.r)) && Number(attrs.r) > 0 ? Number(attrs.r) : rowNumber + 1;
        inRow = !selfClosing;
        cells = new Map<number, WorkbookCell>();
        nextCol = 0;
      } else if (inRow && local === "c") {
        inCell = !selfClosing;
        cellType = attrs.t ?? "";
        cellStyle = Number(attrs.s ?? 0);
        cellCol = columnIndexFromCellRef(attrs.r);
        valueBuf = "";
        inlineBuf = "";
        inValue = false;
        inInline = false;
        inInlineText = false;
      } else if (inCell && local === "v" && !selfClosing) {
        inValue = true;
      } else if (inCell && local === "is" && !selfClosing) {
        inInline = true;
      } else if (inCell && inInline && local === "t" && !selfClosing) {
        inInlineText = true;
      }
    },
    onText(text) {
      if (!inCell) return;
      if (inValue) valueBuf += text;
      else if (inInlineText) inlineBuf += text;
    },
    onClose(_tag, local) {
      if (local === "v") {
        inValue = false;
      } else if (local === "t") {
        inInlineText = false;
      } else if (local === "is") {
        inInline = false;
      } else if (local === "c" && inCell) {
        const written = valueBuf.trim();
        let cell: WorkbookCell | undefined;
        if (cellType === "s") {
          const idx = Number.parseInt(written, 10);
          cell = { kind: "text", text: Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "" };
        } else if (cellType === "inlineStr") {
          cell = { kind: "text", text: normalizeCellText(inlineBuf) };
        } else if (cellType === "b") {
          cell = { kind: "boolean", text: written === "1" ? "TRUE" : written === "0" ? "FALSE" : written };
        } else if ((cellType === "" || cellType === "n") && WRITTEN_NUMBER.test(written)) {
          cell = excelNumber(Number(written), numbers.kinds[cellStyle], numbers.epoch1904);
        } else {
          cell = { kind: cellType === "e" ? "error" : cellType === "d" ? "date" : "text", text: normalizeCellText(valueBuf || inlineBuf) };
        }
        const targetCol = cellCol ?? nextCol;
        nextCol = targetCol + 1;
        if (cell?.text) {
          // Charge cell text + separator immediately so sharedStrings fan-out aborts before row assembly.
          budget.consume(cell.text.length + 1);
          cells.set(targetCol, cell);
        }
        inCell = false;
      } else if (local === "row" && inRow) {
        if (cells.size > 0) {
          rows.push({ row: rowNumber, cells, width: nextCol });
        }
        inRow = false;
      }
    },
  }, signal);

  return rows;
}

function readXlsx(bytes: Buffer, entries: Map<string, ZipEntry>, accounting: InflateAccounting, budget: OutputBudget, limits: OfficeArchiveLimits, signal?: AbortSignal): WorkbookSheet[] {
  const readEntryText = createEntryTextReader(bytes, entries, accounting, limits, signal);

  // Validate workbook or at least one worksheet exists.
  const workbookXml = readEntryText("xl/workbook.xml");
  const fallbackSheets = [...entries.keys()]
    .filter(name => /^xl\/worksheets\/[^/]+\.xml$/iu.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b) || a.localeCompare(b));
  if (!workbookXml && fallbackSheets.length === 0) {
    throw new OoxmlExtractionError("invalid_zip", "Invalid XLSX workbook");
  }

  // Parse shared strings (if present), pre-normalized so repeated cell references do not re-allocate.
  const sharedXml = readEntryText("xl/sharedStrings.xml");
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml, limits, signal) : [];

  // Determine ordered sheet list.
  const sheets: Array<{ name: string; path: string }> = [];
  let epoch1904 = false;
  if (workbookXml) {
    const relsXml = readEntryText("xl/_rels/workbook.xml.rels");
    const rels = relsXml ? parseRels(relsXml, "xl/", limits, signal) : new Map<string, { target: string; type: string }>();
    scanXml(workbookXml, limits, {
      onOpen(_tag, local, attrs) {
        if (local === "workbookPr") epoch1904 = attrs.date1904 === "1" || attrs.date1904 === "true";
        if (local !== "sheet") return;
        const relId = attrs["r:id"] ?? attrs.id;
        const name = attrs.name?.trim() || `Sheet${sheets.length + 1}`;
        const target = relId ? rels.get(relId)?.target : undefined;
        if (target && entries.has(target)) sheets.push({ name, path: target });
      },
    }, signal);
  }
  if (sheets.length === 0) {
    for (let idx = 0; idx < fallbackSheets.length; idx += 1) {
      sheets.push({ name: `Sheet${idx + 1}`, path: fallbackSheets[idx]! });
    }
  }

  const numbers = { kinds: parseNumberKinds(readEntryText("xl/styles.xml"), limits, signal), epoch1904 };
  return sheets.map(({ name, path }) => {
    signal?.throwIfAborted();
    const sheetXml = readEntryText(path);
    return { name, rows: sheetXml ? readSheetRows(sheetXml, sharedStrings, numbers, budget, limits, signal) : [] };
  });
}

function extractDrawingParagraphs(
  xml: string,
  limits: OfficeArchiveLimits,
  skipSlideNumber: boolean,
  budget: OutputBudget,
  signal?: AbortSignal,
): string[] {
  const paragraphs: string[] = [];
  let inParagraph = false;
  let inText = false;
  let skipFieldDepth = 0;
  let buf = "";

  scanXml(xml, limits, {
    onOpen(_tag, local, attrs, selfClosing) {
      if (skipSlideNumber && local === "fld" && attrs.type === "slidenum" && !selfClosing) {
        skipFieldDepth += 1;
        return;
      }
      if (local === "p") {
        inParagraph = !selfClosing;
        buf = "";
      } else if (inParagraph && skipFieldDepth === 0) {
        if (local === "t" && !selfClosing) inText = true;
        else if (local === "br") buf += "\n";
        else if (local === "tab") buf += "\t";
      }
    },
    onText(text) {
      if (inParagraph && inText && skipFieldDepth === 0) buf += text;
    },
    onClose(_tag, local) {
      if (local === "t") inText = false;
      else if (local === "fld" && skipFieldDepth > 0) skipFieldDepth -= 1;
      else if (local === "p" && inParagraph) {
        const cleaned = buf.replace(/\r\n?/gu, "\n").trim();
        if (cleaned) {
          budget.consume(cleaned.length + 1);
          paragraphs.push(cleaned);
        }
        inParagraph = false;
      }
    },
  }, signal);

  return paragraphs;
}

function presentationSlides(entries: Map<string, ZipEntry>, readEntryText: ReturnType<typeof createEntryTextReader>, limits: OfficeArchiveLimits, signal?: AbortSignal): string[] {

  const presentationXml = readEntryText("ppt/presentation.xml");
  const fallbackSlides = [...entries.keys()]
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/iu.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b) || a.localeCompare(b));
  if (!presentationXml && fallbackSlides.length === 0) {
    throw new OoxmlExtractionError("invalid_zip", "Invalid PPTX presentation");
  }

  const slidePaths: string[] = [];
  if (presentationXml) {
    const relsXml = readEntryText("ppt/_rels/presentation.xml.rels");
    const rels = relsXml ? parseRels(relsXml, "ppt/", limits, signal) : new Map<string, { target: string; type: string }>();
    scanXml(presentationXml, limits, {
      onOpen(_tag, local, attrs) {
        if (local !== "sldId") return;
        const relId = attrs["r:id"] ?? attrs.id;
        const target = relId ? rels.get(relId)?.target : undefined;
        if (target && entries.has(target)) slidePaths.push(target);
      },
    }, signal);
  }
  return slidePaths.length ? slidePaths : fallbackSlides;
}

/** One slide, not the speaker notes. Never fetch a linked image or interpret active content in the archive. */
export function readPresentationSlide(bytes: Buffer, number: number) {
  const limits = OFFICE_ARCHIVE_LIMITS;
  const entries = inspectOfficeZip(bytes, limits);
  const accounting = { totalExpandedBytes: 0, totalCompressedBytes: 0 };
  const read = createEntryTextReader(bytes, entries, accounting, limits);
  const slides = presentationSlides(entries, read, limits);
  const path = slides[number - 1];
  if (!path) throw new OoxmlExtractionError("invalid_zip", "Slide not found");
  const xml = read(path)!;
  const text = extractDrawingParagraphs(xml, limits, false, new OutputBudget(limits.maxExpandedBytes)).join("\n");
  const result = { number, total: slides.length, text };
  const cover = number === 1 && ["docProps/thumbnail.jpeg", "docProps/thumbnail.jpg", "docProps/thumbnail.png"].find(name => entries.has(name));
  const entry = cover && entries.get(cover);
  // A cover is optional. Keep the raster under 512 KiB so a preview never ships the full presentation as JSON.
  if (!entry || entry.uncompressedSize > 512 * 1024) return result;
  const image = readZipEntryBytes(bytes, entry, accounting, limits);
  const mime = image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png"
    : image[0] === 255 && image[1] === 216 && image[2] === 255 ? "image/jpeg" : null;
  return mime ? { ...result, preview: { mime, base64: image.toString("base64") } } : result;
}

function extractPptx(bytes: Buffer, entries: Map<string, ZipEntry>, accounting: InflateAccounting, limits: OfficeArchiveLimits, signal?: AbortSignal): string {
  const budget = new OutputBudget(limits.maxExpandedBytes);
  const readEntryText = createEntryTextReader(bytes, entries, accounting, limits, signal);
  const slidePaths = presentationSlides(entries, readEntryText, limits, signal);

  const slides: string[] = [];
  for (let idx = 0; idx < slidePaths.length; idx += 1) {
    signal?.throwIfAborted();
    const slidePath = slidePaths[idx]!;
    const slideXml = readEntryText(slidePath);
    if (!slideXml) continue;

    const lines = extractDrawingParagraphs(slideXml, limits, false, budget, signal);

    // Check slide notes (if linked from slide's .rels).
    const slash = slidePath.lastIndexOf("/");
    const dir = slash >= 0 ? slidePath.slice(0, slash + 1) : "";
    const file = slash >= 0 ? slidePath.slice(slash + 1) : slidePath;
    const slideRelsXml = readEntryText(`${dir}_rels/${file}.rels`);
    if (slideRelsXml) {
      const slideRels = parseRels(slideRelsXml, dir, limits, signal);
      for (const rel of slideRels.values()) {
        if (!rel.type.endsWith("/notesSlide")) continue;
        const notesXml = readEntryText(rel.target);
        if (!notesXml) continue;
        const noteLines = extractDrawingParagraphs(notesXml, limits, true, budget, signal);
        if (noteLines.length > 0) lines.push(...noteLines);
      }
    }

    if (lines.length > 0) {
      const heading = `## Slide ${idx + 1}\n`;
      budget.consume(heading.length + (slides.length > 0 ? 2 : 0));
      slides.push(`${heading}${lines.join("\n")}`);
    }
  }
  return slides.join("\n\n").trim();
}

export interface ExtractOoxmlOptions {
  signal?: AbortSignal;
  limits?: Partial<OfficeArchiveLimits>;
}

/**
 * Extracts readable text from an `.xlsx` workbook or `.pptx` presentation using pure JS ZIP/XML parsing
 * with strict L5 decompression-bomb, entry-count, size, path, entity, and XML-depth guards.
 */
export function extractOoxmlText(
  bytes: Uint8Array,
  kind: "xlsx" | "pptx",
  options: ExtractOoxmlOptions = {},
): string {
  const { buffer, entries, accounting, limits } = openOoxml(bytes, options), budget = new OutputBudget(limits.maxExpandedBytes);
  return kind === "xlsx"
    ? sheetsText(readXlsx(buffer, entries, accounting, budget, limits, options.signal), budget).trim()
    : extractPptx(buffer, entries, accounting, limits, options.signal);
}

function openOoxml(bytes: Uint8Array, options: ExtractOoxmlOptions) {
  const limits: OfficeArchiveLimits = { ...OFFICE_ARCHIVE_LIMITS, ...options.limits };
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const accounting: InflateAccounting = { totalExpandedBytes: 0, totalCompressedBytes: 0 };
  return { buffer, entries: inspectOfficeZip(buffer, limits, options.signal), accounting, limits };
}

/** An `.xlsx` workbook's sheets cell by cell, under the same guards. */
export function readOoxmlSheets(bytes: Uint8Array, options: ExtractOoxmlOptions = {}): WorkbookSheet[] {
  const { buffer, entries, accounting, limits } = openOoxml(bytes, options);
  return readXlsx(buffer, entries, accounting, new OutputBudget(limits.maxExpandedBytes), limits, options.signal);
}

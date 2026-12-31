import { isMaterialFailure, materialErrors } from "../material-text-core.js";
import { OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError, OutputBudget } from "../ooxml-archive.js";
import type { WorkbookSheet } from "../ooxml-extract.js";
import { badDocument, lockedDocument, openCompoundFile, tooOldDocument } from "./compound-file.js";
import { extractExcel, readExcelSheets } from "./excel.js";
import { extractPowerPoint } from "./powerpoint.js";
import { extractWord } from "./word.js";

/**
 * The text of a Word, Excel or PowerPoint 97–2003 file, read from its own bytes with nothing started or fetched. Macros, embedded
 * objects and pictures are never opened. What the file holds decides how it is read, not its suffix.
 */
export function extractBinaryOffice(bytes: Buffer, maxCharacters: number = OFFICE_ARCHIVE_LIMITS.maxExpandedBytes): string {
  return reading(() => {
    const stream = openCompoundFile(bytes), budget = new OutputBudget(maxCharacters);
    const word = stream("WordDocument"), book = stream("Workbook"), deck = stream("PowerPoint Document");
    if (word) return extractWord(stream, word, budget);
    if (book) return extractExcel(book, budget).trim();
    if (deck) return extractPowerPoint(stream, deck, budget);
    // Excel 5 and 95 and PowerPoint 95 name their streams differently; a newer file with a password is wrapped in a compound file.
    const old = stream("Book");
    if (old) return extractExcel(old, budget).trim();
    if (stream("PP40")) throw tooOldDocument("PowerPoint file predates PowerPoint 97");
    if (stream("EncryptedPackage")) throw lockedDocument("Office document is encrypted");
    throw badDocument("Compound file holds no Office document");
  });
}

/** An Excel 97–2003 workbook's sheets cell by cell. */
export function readBinaryWorkbook(bytes: Buffer): WorkbookSheet[] {
  return reading(() => {
    const stream = openCompoundFile(bytes), book = stream("Workbook") ?? stream("Book");
    if (book) return readExcelSheets(book, new OutputBudget(OFFICE_ARCHIVE_LIMITS.maxExpandedBytes));
    if (stream("EncryptedPackage")) throw lockedDocument("Office document is encrypted");
    throw badDocument("Compound file holds no workbook");
  });
}

function reading<T>(read: () => T): T {
  try { return read(); } catch (error) {
    if (isMaterialFailure(error)) throw error;
    if (error instanceof OoxmlExtractionError) throw materialErrors.too_large("Office text exceeds the size limit", { key: "workbench.material.error.split" });
    // A length or offset in the file that points past its end.
    if (error instanceof RangeError) throw badDocument("Office document is damaged");
    throw error;
  }
}

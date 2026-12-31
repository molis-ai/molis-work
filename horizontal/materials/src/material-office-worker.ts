import { materialErrors, materialWorkerRefusal } from "./material-text-core.js";
import { badDocument, isCompoundFile } from "./office-binary/compound-file.js";
import { extractBinaryOffice, readBinaryWorkbook } from "./office-binary/index.js";
import { archiveOverLimit, OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError } from "./ooxml-archive.js";
import { checkOfficeArchive, extractOoxmlText, readOoxmlSheets, readPresentationSlide } from "./ooxml-extract.js";
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { parseOffice, type OfficeParserConfig } from "officeparser";

// Office, OpenDocument, RTF and EPUB as Markdown, through officeparser (specs/project-knowledge PMAT-47); Office 97–2003 through the
// readers beside this file. Runs in its own worker with a memory cap, like the PDF and HTML readers: the bytes are an untrusted
// upload. No OCR (images are the macOS helper's), no attachments, no comments; the zip limits stop an archive that inflates past
// what the import keeps.
//
// `plain` asks for a workbook's or a deck's words alone, through this package's own reader: tab-separated rows under their sheet's name,
// slides with their notes. A conversation reads this one. It holds a sheet of any length within the worker's memory, where a Markdown table
// does not; a document someone will read on a page takes the Markdown.

/** R8: what a file with an old suffix really holds. Word and WPS also save RTF as .doc, and a newer file is often just renamed. */
function parserType(bytes: Buffer, declared: string): string {
  if (declared !== "doc" && declared !== "xls" && declared !== "ppt") return declared;
  if (bytes.toString("latin1", 0, 5) === "{\\rtf") return "rtf";
  if (bytes.toString("latin1", 0, 4) === "PK\u0003\u0004") return `${declared}x`;
  throw badDocument("Not an Office document");
}

async function readOffice(bytes: Buffer, declared: string, plain: boolean): Promise<string> {
  if (isCompoundFile(bytes)) return extractBinaryOffice(bytes);
  const fileType = parserType(bytes, declared) as OfficeParserConfig["fileType"];
  if (plain && (fileType === "xlsx" || fileType === "pptx")) return extractOoxmlText(bytes, fileType);
  // R8: RTF is the one non-ZIP format in the Office reader's declared catalog.
  if (fileType !== "rtf") checkOfficeArchive(bytes);
  const ast = await parseOffice(bytes, {
    fileType, ocr: false, extractAttachments: false, ignoreComments: true, ignoreHeadersAndFooters: true, includeRawContent: false,
    decompressionLimits: { maxUncompressedBytes: OFFICE_ARCHIVE_LIMITS.maxExpandedBytes, maxZipEntries: OFFICE_ARCHIVE_LIMITS.maxEntries },
  });
  const converted = await ast.to("md", { generateIds: false, includeFormatting: false, mdConfig: { fallbackToHtml: false, dialect: "github" } });
  // OfficeParser omits the YAML block for an untitled deck. A slide divider is followed by a blank
  // line, not a metadata field. Treating the next divider as the closing fence loses slide one.
  return String(converted.value).replace(/^---\n(?=[^\n:]+: )[\s\S]*?\n---\n+/u, "").replace(/^(?:---\n+)+/u, "").trim();
}

/** A workbook's cells under their columns, as plain data for the thread that asked: `null` where a row has nothing in a column. */
function readTables(bytes: Buffer, declared: string) {
  const sheets = isCompoundFile(bytes) ? readBinaryWorkbook(bytes) : parserType(bytes, declared) === "xlsx" ? readOoxmlSheets(bytes) : undefined;
  if (!sheets) throw badDocument("Not a workbook");
  return sheets.map(({ name, rows }) => ({ name, rows: rows.map(({ row, cells, width }) => ({ row, cells: Array.from({ length: width }, (_, column) => cells.get(column) ?? null) })) }));
}

try {
  const bytes = typeof workerData.path === "string" ? readFileSync(workerData.path) : Buffer.from(workerData.bytes as Uint8Array);
  const result = workerData.tables ? readTables(bytes, workerData.type) : workerData.slide && workerData.type === "pptx" && !isCompoundFile(bytes)
    ? readPresentationSlide(bytes, workerData.slide)
    : { text: await readOffice(bytes, workerData.type, workerData.plain === true) };
  parentPort!.postMessage({ result });
} catch (error) {
  parentPort!.postMessage(materialWorkerRefusal(!(error instanceof OoxmlExtractionError) ? error
    : archiveOverLimit(error) ? materialErrors.too_large("Office archive exceeds its limits", { key: "workbench.material.error.split" })
    : badDocument("Not a readable Office archive")));
}

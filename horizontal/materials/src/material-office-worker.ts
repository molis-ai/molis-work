import { materialErrors, materialWorkerRefusal } from "./material-text-core.js";
import { badDocument, isCompoundFile } from "./office-binary/compound-file.js";
import { extractBinaryOffice } from "./office-binary/index.js";
import { checkOfficeArchive } from "./ooxml-extract.js";
import { OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError } from "./ooxml-archive.js";
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { parseOffice, type OfficeParserConfig } from "officeparser";

// Office, OpenDocument, RTF and EPUB as Markdown, through officeparser (specs/project-knowledge PMAT-47); Office 97–2003 through the
// readers beside this file. Runs in its own worker with a memory cap, like the PDF and HTML readers: the bytes are an untrusted
// upload. No OCR (images are the macOS helper's), no attachments, no comments; the zip limits stop an archive that inflates past
// what the import keeps.

/** R8: what a file with an old suffix really holds. Word and WPS also save RTF as .doc, and a newer file is often just renamed. */
function parserType(bytes: Buffer, declared: string): string {
  if (declared !== "doc" && declared !== "xls" && declared !== "ppt") return declared;
  if (bytes.toString("latin1", 0, 5) === "{\\rtf") return "rtf";
  if (bytes.toString("latin1", 0, 4) === "PK\u0003\u0004") return `${declared}x`;
  throw badDocument("Not an Office document");
}

async function readOffice(bytes: Buffer, declared: string): Promise<string> {
  if (isCompoundFile(bytes)) return extractBinaryOffice(bytes);
  const fileType = parserType(bytes, declared) as OfficeParserConfig["fileType"];
  // R8: RTF is the one non-ZIP format in the Office reader's declared catalog.
  if (fileType !== "rtf") checkOfficeArchive(bytes);
  const ast = await parseOffice(bytes, {
    fileType, ocr: false, extractAttachments: false, ignoreComments: true, ignoreHeadersAndFooters: true, includeRawContent: false,
    decompressionLimits: { maxUncompressedBytes: OFFICE_ARCHIVE_LIMITS.maxExpandedBytes, maxZipEntries: OFFICE_ARCHIVE_LIMITS.maxEntries },
  });
  const converted = await ast.to("md", { generateIds: false, includeFormatting: false, mdConfig: { fallbackToHtml: false, dialect: "github" } });
  // The Markdown generator always writes the document's metadata as YAML front matter; the title is the import's, the rest is noise.
  return String(converted.value).replace(/^---\n[\s\S]*?\n---\n+/u, "").replace(/^(?:---\n+)+/u, "").trim();
}

try {
  const bytes = typeof workerData.path === "string" ? readFileSync(workerData.path) : Buffer.from(workerData.bytes as Uint8Array);
  parentPort!.postMessage({ result: { text: await readOffice(bytes, workerData.type) } });
} catch (error) {
  const mapped = error instanceof OoxmlExtractionError && (error.reason === "expanded_too_large" || error.reason === "compression_bomb" || error.reason === "too_many_entries")
    ? materialErrors.too_large("Office document exceeds size limits", { key: "workbench.material.error.split" })
    : error;
  parentPort!.postMessage(materialWorkerRefusal(mapped));
}

import { materialWorkerRefusal } from "./material-text-core.js";
import { checkOfficeArchive } from "./assistant/ooxml-extract.js";
import { OFFICE_ARCHIVE_LIMITS } from "./office-archive-limits.js";
import { parentPort, workerData } from "node:worker_threads";
import { parseOffice } from "officeparser";

// Office, OpenDocument, RTF and EPUB as Markdown, through officeparser (specs/project-knowledge PMAT-47). Runs in its own worker
// with a memory cap, like the PDF and HTML readers: the bytes are an untrusted upload. No OCR (images are the macOS helper's),
// no attachments, no comments; the zip limits stop an archive that inflates past what the import keeps.
try {
  const bytes = Buffer.from(workerData.bytes as Uint8Array);
  // R8: RTF is the one non-ZIP format in the Office reader's declared catalog.
  if (workerData.type !== "rtf") checkOfficeArchive(bytes);
  const ast = await parseOffice(bytes, {
    fileType: workerData.type, ocr: false, extractAttachments: false, ignoreComments: true, ignoreHeadersAndFooters: true, includeRawContent: false,
    decompressionLimits: { maxUncompressedBytes: OFFICE_ARCHIVE_LIMITS.maxExpandedBytes, maxZipEntries: OFFICE_ARCHIVE_LIMITS.maxEntries },
  });
  const converted = await ast.to("md", { generateIds: false, includeFormatting: false, mdConfig: { fallbackToHtml: false, dialect: "github" } });
  // The Markdown generator always writes the document's metadata as YAML front matter; the title is the import's, the rest is noise.
  const text = String(converted.value).replace(/^---\n[\s\S]*?\n---\n+/u, "").replace(/^(?:---\n+)+/u, "").trim();
  parentPort!.postMessage({ result: { text } });
} catch (error) { parentPort!.postMessage(materialWorkerRefusal(error)); }

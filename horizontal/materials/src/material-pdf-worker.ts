import { closeSync, openSync, readSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import type { MaterialExtraction, MaterialLimits } from "@molis-ai/molis-work-contracts/services/materials";
import { boundedMaterialText, materialErrors } from "./material-text-core.js";

export type PdfWorkerIssue =
  | { kind: "page-no-text"; page: number }
  | { kind: "text-limit" }
  | { kind: "page-limit"; max: number };

export type RawPdfExtraction = Omit<MaterialExtraction, "coverage"> & {
  coverage: Omit<MaterialExtraction["coverage"], "issues"> & { issues: PdfWorkerIssue[] };
};

const INVALID_PDF = { key: "workbench.material-native.error.invalid-pdf" } as const;
/** L5: the most of a PDF its reader is given at once. */
const MAX_PDF_RANGE_BYTES = 64 * 1024 * 1024;
/** Every PDF ends with where its table of contents is. A file that does not say so this near its end is damaged or cut short. */
const PDF_ENDING_BYTES = 1024 * 1024;

/** A PDF on disk, given to the reader in the parts it asks for: a file of hundreds of megabytes is never whole in memory. */
async function fileRange(path: string, size: number) {
  const { PDFDataRangeTransport } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const file = openSync(path, "r");
  const part = (from: number, to: number) => { const bytes = new Uint8Array(to - from); return bytes.subarray(0, readSync(file, bytes, 0, bytes.length, from)); };
  // Without it the reader looks for one backwards through the whole file, starting over at every part: minutes for a large file, and all its memory.
  if (!Buffer.from(part(Math.max(0, size - PDF_ENDING_BYTES), size)).includes("startxref")) { closeSync(file); throw materialErrors.invalid_pdf("PDF has no ending", INVALID_PDF); }
  class FileRange extends PDFDataRangeTransport {
    // Text never needs this much in one piece. The reader asks for it only to search a damaged file from end to end, which takes minutes.
    override requestDataRange(from: number, to: number) {
      if (to - from > MAX_PDF_RANGE_BYTES) { parentPort!.postMessage({ text: INVALID_PDF }); return; }
      this.onDataRange(from, part(from, Math.min(to, size)));
    }
    override abort() {}
  }
  return { range: new FileRange(size, part(0, Math.min(size, 65_536))), close: () => closeSync(file) };
}

async function extract(source: { bytes?: Uint8Array; path?: string; size?: number }, limits: MaterialLimits, startPage = 1, includePages = true): Promise<RawPdfExtraction> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const file = source.path === undefined ? undefined : await fileRange(source.path, source.size!);
  const task = getDocument({ ...(file ? { range: file.range, disableAutoFetch: true, disableStream: true } : { data: source.bytes! }), useSystemFonts: false, disableFontFace: true,
    useWorkerFetch: false, isOffscreenCanvasSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise, pages: MaterialExtraction["pages"] = [], issues: PdfWorkerIssue[] = [];
    const remaining = Math.max(0, pdf.numPages - startPage + 1);
    const endPage = startPage + Math.min(remaining, limits.maxPages) - 1;
    let text = "", textBytes = 0, processedPages = 0, lastPage = 0, hitTextLimit = false;
    for (let number = startPage; number <= endPage; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        const raw = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
        if (!raw) issues.push({ kind: "page-no-text", page: number });
        const separator = text ? "\n\n" : "";
        const separatorBytes = Buffer.byteLength(separator);
        const available = { maxCharacters: Math.max(0, limits.maxCharacters - text.length - separator.length),
          maxTextBytes: Math.max(0, limits.maxTextBytes - textBytes - separatorBytes) };
        const body = boundedMaterialText(raw, available);
        processedPages += 1;
        lastPage = number;
        if (includePages) pages.push({ number, text: body, method: "pdf-text", confidence: null });
        if (body) { text += separator + body; textBytes += separatorBytes + Buffer.byteLength(body); }
        if (body !== raw) { hitTextLimit = true; issues.push({ kind: "text-limit" }); break; }
      } finally { page.cleanup(); }
    }
    const reachedEnd = startPage > pdf.numPages || (processedPages > 0 && lastPage >= pdf.numPages);
    if (!reachedEnd && !hitTextLimit) issues.unshift({ kind: "page-limit", max: limits.maxPages });
    const truncated = hitTextLimit || !reachedEnd;
    return { text, extractor: "pdfjs-text", pages, coverage: { status: !text ? "insufficient" : issues.length ? "partial" : "sufficient",
      truncated, processed_pages: processedPages, total_pages: pdf.numPages, issues } };
  } finally { await task.destroy(); file?.close(); }
}

try { parentPort!.postMessage({ result: await extract(workerData, workerData.limits, workerData.startPage, workerData.includePages ?? true) }); }
catch (error) {
  parentPort!.postMessage(error instanceof Error && error.name === "PasswordException"
    ? { passwordRequired: true } : { text: INVALID_PDF });
}

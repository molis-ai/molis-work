import { runMaterialWorker } from "./material-worker.js";
import { materialFormatOf, type MaterialExtraction, type MaterialExtractionOptions, type MaterialExtractor, type MaterialLimits, type MaterialSource } from "@molis-ai/molis-work-contracts/services/materials";
import { extractNativeMaterial, type NativeMaterialOptions } from "./material-native.js";
import { boundedMaterialText, extractMaterialText, materialErrors } from "./material-text.js";
import { readWorkbenchText } from "./ui-error-words.js";
import { activeLocale } from "./web-locale.js";

// R8 L5-16: one worker reply holds both text and page objects. startPage continues the PDF text window.
const defaults: MaterialLimits = { maxBytes: 25 * 1024 * 1024, maxCharacters: 2_000_000, maxTextBytes: 8_000_000, maxPages: 200 };
const ceilings: MaterialLimits = { ...defaults, maxBytes: 32 * 1024 * 1024 };
function checkedLimits(options: MaterialExtractionOptions): MaterialLimits {
  const limits = { ...defaults, ...options.limits };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > ceilings[key as keyof MaterialLimits]) throw materialErrors.invalid_limits("Invalid extraction size limit", { key: "common.error.invalid" });
  }
  if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0)) throw materialErrors.invalid_limits("Invalid extraction timeout", { key: "common.error.invalid" });
  return limits;
}
function checkedStartPage(options: MaterialExtractionOptions): number {
  if (options.startPage === undefined) return 1;
  if (!Number.isSafeInteger(options.startPage) || options.startPage <= 0) throw materialErrors.invalid_limits("Invalid extraction start page", { key: "common.error.invalid" });
  return options.startPage;
}
function extractPdf(source: MaterialSource, options: MaterialExtractionOptions, limits: MaterialLimits, startPage: number): Promise<MaterialExtraction> {
  return runMaterialWorker("material-pdf-worker.js", { bytes: new Uint8Array(source.bytes), limits, startPage, locale: activeLocale() ?? undefined }, options, "PDF");
}

async function extractOffice(source: MaterialSource, type: string, options: MaterialExtractionOptions, limits: MaterialLimits): Promise<MaterialExtraction> {
  const read = await runMaterialWorker<{ text: string }>("material-office-worker.js", { bytes: new Uint8Array(source.bytes), type }, options, "Document");
  const text = boundedMaterialText(read.text, limits), truncated = text !== read.text;
  return { text, extractor: "office-markdown", pages: [{ number: 1, text, method: "office-markdown", confidence: null }],
    coverage: { status: !text ? "insufficient" : truncated ? "partial" : "sufficient", truncated, processed_pages: 1, total_pages: 1,
      issues: truncated ? [readWorkbenchText("workbench.material.issue.text-limit")] : [] } };
}

/** Untruncated HTML conversion for document import; the caller owns its input/output and empty-content rules. */
export function readMaterialHtml(html: string, options: Pick<MaterialExtractionOptions, 'signal' | 'timeoutMs'> = {}): Promise<{ title?: string; text: string }> {
  if (Buffer.byteLength(html) > defaults.maxBytes) throw materialErrors.invalid_data("HTML exceeds extraction limit", { key: "workbench.material.error.page-large" });
  return runMaterialWorker("material-html-worker.js", { kind: "document", html }, options, "HTML");
}

export function createMaterialExtractor(native: NativeMaterialOptions = {}): MaterialExtractor {
  return async (source, options = {}) => {
    options.signal?.throwIfAborted();
    const limits = checkedLimits(options), startPage = checkedStartPage(options), format = materialFormatOf(source.file_name), type = format?.extractor;
    if (!source.bytes.length || source.bytes.length > limits.maxBytes) throw materialErrors.invalid_data("Empty file or extraction limit exceeded", { key: "workbench.material.error.file-size" });
    if (!type && !format?.office) throw materialErrors.unsupported("Unsupported material format", { key: "workbench.material.error.format" });
    let normalizedOptions = options;
    if (options.ocrLanguages !== undefined) {
      const tags = options.ocrLanguages;
      if (!Array.isArray(tags) || !tags.length || tags.some(tag => typeof tag !== "string"))
        throw materialErrors.invalid_limits("Invalid OCR language", { key: "workbench.material-native.error.unsupported-language" });
      try {
        normalizedOptions = { ...options, ocrLanguages: Intl.getCanonicalLocales(tags) };
      } catch { throw materialErrors.invalid_limits("Invalid OCR language", { key: "workbench.material-native.error.unsupported-language" }); }
    }
    const result = format?.office ? await extractOffice(source, format.office, options, limits)
      : type === "html" ? await runMaterialWorker<MaterialExtraction>("material-html-worker.js",
      { kind: "extraction", bytes: new Uint8Array(source.bytes), format: format?.document, markdown: options.textFormat === "markdown", limits }, options, "HTML")
      : type === "text" || type === "data" ? extractMaterialText(source.bytes, format?.document, options.textFormat === "markdown", limits)
      : type === "pdf" && options.pdfMode !== "ocr" ? await extractPdf(source, options, limits, startPage)
      : await extractNativeMaterial(source, normalizedOptions, limits, native);
    options.signal?.throwIfAborted();
    return result;
  };
}
export const extractMaterial: MaterialExtractor = createMaterialExtractor();

/** No cap of its own: the whole text, as far as the reader's worker can hold it (its memory cap still stops a file it cannot). */
const WHOLE: MaterialLimits = { maxBytes: Number.MAX_SAFE_INTEGER, maxCharacters: Number.MAX_SAFE_INTEGER, maxTextBytes: Number.MAX_SAFE_INTEGER, maxPages: Number.MAX_SAFE_INTEGER };
/**
 * Whether `readWholeMaterial` reads a file by its kind (one the extractor reads for its words, or a Word file) rather than for
 * whatever text it holds (ONB-37: a stranger suffix, or none, is read by content).
 */
export function readsWholeByKind(fileName: string): boolean {
  const format = materialFormatOf(fileName);
  return !!format?.extractor && format.extractor !== "image" || format?.document === "word";
}

/**
 * The whole text of a person's material, for the Host's own reading in onboarding (no limits, user 2026-10-22; no wall-clock timeout, Decision 88 / D8): text files decoded
 * in full, HTML's visible text, every page of a PDF's text layer, a Word file's body as Markdown. Unlike the extractor above it takes
 * no limits from its caller; a file its worker cannot hold fails with the worker's reason, by itself.
 */
export async function readWholeMaterial(source: MaterialSource, signal?: AbortSignal): Promise<MaterialExtraction> {
  const format = materialFormatOf(source.file_name), type = format?.extractor, options = signal ? { signal } : {};
  if (!source.bytes.length) throw materialErrors.invalid_data("Empty file", { key: "common.error.empty-upload-data" });
  if (type === "html") return runMaterialWorker<MaterialExtraction>("material-html-worker.js",
    { kind: "extraction", bytes: new Uint8Array(source.bytes), format: format?.document, markdown: true, limits: WHOLE }, options, "HTML");
  if (type === "pdf") return runMaterialWorker<MaterialExtraction>("material-pdf-worker.js", { bytes: new Uint8Array(source.bytes), limits: WHOLE }, options, "PDF");
  if (format?.document === "word" && format.office) return extractOffice(source, format.office, options, WHOLE);
  return extractMaterialText(source.bytes, format?.document, true, WHOLE);
}

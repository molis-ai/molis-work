import path from "node:path";
import { runMaterialWorker } from "./material-worker.js";
import { materialTypeOf, type MaterialExtraction, type MaterialExtractionOptions, type MaterialExtractor, type MaterialLimits, type MaterialSource } from "@molis-ai/molis-work-contracts/services/materials";
import { extractNativeMaterial, type NativeMaterialOptions } from "./material-native.js";
import { extractMaterialText, materialErrors } from "./material-text.js";

const defaults: MaterialLimits = { maxBytes: 25 * 1024 * 1024, maxCharacters: 2_000_000, maxTextBytes: 8_000_000, maxPages: 200 };
const ceilings: MaterialLimits = { ...defaults, maxBytes: 32 * 1024 * 1024 };
/** The recognition languages the macOS helper takes (`native/materials/MolisMaterial.swift` keeps the same list). */
const OCR_LANGUAGES: readonly string[] = ["zh-Hans", "zh-Hant", "en-US", "ja-JP"];
function checkedLimits(options: MaterialExtractionOptions): MaterialLimits {
  const limits = { ...defaults, ...options.limits };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > ceilings[key as keyof MaterialLimits]) throw materialErrors.invalid_limits("提取容量上限无效");
  }
  if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0)) throw materialErrors.invalid_limits("提取超时设置无效");
  if (options.ocrLanguages !== undefined && (!options.ocrLanguages.length || options.ocrLanguages.length > OCR_LANGUAGES.length
    || options.ocrLanguages.some(language => !OCR_LANGUAGES.includes(language)))) throw materialErrors.invalid_limits("文字识别语言无效");
  return limits;
}
function extractPdf(source: MaterialSource, options: MaterialExtractionOptions, limits: MaterialLimits): Promise<MaterialExtraction> {
  return runMaterialWorker("material-pdf-worker.js", { bytes: new Uint8Array(source.bytes), limits }, options, "PDF");
}

/** Untruncated HTML conversion for document import; the caller owns its input/output and empty-content rules. */
export function readMaterialHtml(html: string, options: Pick<MaterialExtractionOptions, 'signal' | 'timeoutMs'> = {}): Promise<{ title?: string; text: string }> {
  if (Buffer.byteLength(html) > defaults.maxBytes) throw materialErrors.invalid_data("HTML 超过提取容量上限");
  return runMaterialWorker("material-html-worker.js", { kind: "document", html }, options, "HTML");
}

export function createMaterialExtractor(native: NativeMaterialOptions = {}): MaterialExtractor {
  return async (source, options = {}) => {
    options.signal?.throwIfAborted();
    const limits = checkedLimits(options), extension = path.extname(source.file_name).toLowerCase(), type = materialTypeOf(source.file_name);
    if (!source.bytes.length || source.bytes.length > limits.maxBytes) throw materialErrors.invalid_data("文件为空或超过提取容量上限");
    if (type === null) throw materialErrors.unsupported("不支持该材料格式");
    const normalizedOptions = options.ocrLanguages !== undefined
      ? { ...options, ocrLanguages: [...new Set(options.ocrLanguages)] }
      : options;
    const result = type === "html" ? await runMaterialWorker<MaterialExtraction>("material-html-worker.js",
      { kind: "extraction", bytes: new Uint8Array(source.bytes), extension, markdown: options.textFormat === "markdown", limits }, options, "HTML")
      : type === "text" || type === "data" ? extractMaterialText(source.bytes, extension, options.textFormat === "markdown", limits)
      : type === "pdf" && options.pdfMode !== "ocr" ? await extractPdf(source, options, limits)
      : await extractNativeMaterial(source, normalizedOptions, limits, native);
    options.signal?.throwIfAborted();
    return result;
  };
}
export const extractMaterial: MaterialExtractor = createMaterialExtractor();

/** No cap of its own: the whole text, as far as the reader's worker can hold it (its memory cap still stops a file it cannot). */
const WHOLE: MaterialLimits = { maxBytes: Number.MAX_SAFE_INTEGER, maxCharacters: Number.MAX_SAFE_INTEGER, maxTextBytes: Number.MAX_SAFE_INTEGER, maxPages: Number.MAX_SAFE_INTEGER };
/** The one kind `readWholeMaterial` reads beyond the extractor's (`extractableMaterialTypes`): a Word file, as Markdown. */
const WORD = ".docx";

/**
 * Whether `readWholeMaterial` reads a file by its kind (one the extractor reads for its words, or a Word file) rather than for
 * whatever text it holds (ONB-37: a stranger suffix, or none, is read by content).
 */
export function readsWholeByKind(fileName: string): boolean {
  const type = materialTypeOf(fileName);
  return (type !== null && type !== "image") || path.extname(fileName).toLowerCase() === WORD;
}

/**
 * The whole text of a person's material, for the Host's own reading in onboarding (no limits, user 2026-10-22; no wall-clock timeout, Decision 88 / D8): text files decoded
 * in full, HTML's visible text, every page of a PDF's text layer, a Word file's body as Markdown. Unlike the extractor above it takes
 * no limits from its caller; a file its worker cannot hold fails with the worker's reason, by itself.
 */
export async function readWholeMaterial(source: MaterialSource, signal?: AbortSignal): Promise<MaterialExtraction> {
  const extension = path.extname(source.file_name).toLowerCase(), type = materialTypeOf(source.file_name), options = signal ? { signal } : {};
  if (!source.bytes.length) throw materialErrors.invalid_data("文件为空");
  if (type === "html") return runMaterialWorker<MaterialExtraction>("material-html-worker.js",
    { kind: "extraction", bytes: new Uint8Array(source.bytes), extension, markdown: true, limits: WHOLE }, options, "HTML");
  if (type === "pdf") return runMaterialWorker<MaterialExtraction>("material-pdf-worker.js", { bytes: new Uint8Array(source.bytes), limits: WHOLE }, options, "PDF");
  if (extension === WORD) {
    const read = await runMaterialWorker<{ text: string }>("material-office-worker.js", { bytes: new Uint8Array(source.bytes), type: "docx" }, options, "文档");
    return { text: read.text, extractor: "office-markdown", pages: [{ number: 1, text: read.text, method: "office-markdown", confidence: null }],
      coverage: { status: read.text ? "sufficient" : "insufficient", truncated: false, processed_pages: 1, total_pages: 1, issues: [] } };
  }
  return extractMaterialText(source.bytes, extension, true, WHOLE);
}

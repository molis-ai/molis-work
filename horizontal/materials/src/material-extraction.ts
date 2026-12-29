import { execFile } from "node:child_process";
import { accessSync, constants, createReadStream } from "node:fs";
import { access, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import {
  MATERIAL_FILE_MAX_BYTES,
  documentExtensions, materialFormatOf,
  type MaterialDocumentBatch, type MaterialDocumentOptions, type MaterialDocumentReader,
  type MaterialExtraction, type MaterialExtractionOptions, type MaterialExtractor,
  type MaterialBytes, type MaterialFormat, type MaterialLimits, type MaterialPage, type MaterialSource, type MaterialUpload,
} from "@molis-ai/molis-work-contracts/services/materials";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activeLocale, hostLog, hostProcess, readWorkbenchText, resolveActionErrorText, untilAborted } from "@molis-ai/molis-work-host-base";
import type { DocumentWorkerWarning, RawMaterialDocumentBatch } from "./material-documents-parser.js";
import type { PdfWorkerIssue, RawPdfExtraction } from "./material-pdf-worker.js";
import {
  boundedMaterialText, decodeMaterialText, extractMaterialHtml, extractMaterialTextRaw,
  isMaterialFailure, materialErrors, materialFailure, materialWorkerRefusal,
  type MaterialWorkerRefusal, type RawMaterialTextExtraction, type TextWorkerIssue,
} from "./material-text-core.js";

export {
  boundedMaterialText, decodeMaterialText, extractMaterialHtml, extractMaterialTextRaw,
  isMaterialFailure, materialErrors, materialFailure, materialWorkerRefusal,
  type RawMaterialTextExtraction, type TextWorkerIssue,
};

export function formatMaterialTextIssue(issue: TextWorkerIssue, locale?: string): string {
  switch (issue.kind) {
    case "text-limit": return readWorkbenchText("workbench.material.issue.text-limit", locale);
    case "html-visible-only": return readWorkbenchText("workbench.material.issue.html-visible-only", locale);
    case "no-readable-text": return readWorkbenchText("workbench.material.issue.no-readable-text", locale);
  }
}

export function extractMaterialText(bytes: Uint8Array, format: MaterialFormat["document"], markdown: boolean, limits: MaterialLimits): MaterialExtraction {
  const raw = extractMaterialTextRaw(bytes, format, markdown, limits);
  return { ...raw, coverage: { ...raw.coverage, issues: raw.coverage.issues.map(issue => formatMaterialTextIssue(issue)) } };
}

type MaterialWorker = "material-pdf-worker.js" | "material-documents-worker.js" | "material-html-worker.js" | "material-office-worker.js";

/** Production parsers use their packaged worker, including when a test imports this package's source. */
export async function runMaterialWorker<T>(module: MaterialWorker, data: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number }, _subject: string): Promise<T> {
  options.signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) throw materialErrors.invalid_limits("Invalid extraction timeout", { key: "common.error.invalid" });
  const worker = new Worker(new URL(`./${module}`, import.meta.resolve("@molis-ai/molis-work-service-materials")),
    { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } });
  let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(options.signal!.reason);
      worker.once("message", (message: { result?: T; passwordRequired?: boolean } & Partial<MaterialWorkerRefusal>) => {
        if (options.signal?.aborted) { reject(options.signal.reason); return; }
        if (message.result !== undefined) resolve(message.result);
        else if (module === "material-pdf-worker.js" && message.passwordRequired) reject(materialErrors.locked_pdf("PDF requires a password", { key: "workbench.material-native.error.locked-pdf" }));
        else if (message.reason && message.text) reject(materialErrors[message.reason](`Refused in ${module}`, message.text));
        else reject(materialErrors.extraction_failed(`Extraction failed in ${module}`, message.text ?? { key: "workbench.material-native.error.extraction-failed" }));
      });
      worker.once("error", error => {
        const failure = materialErrors.extraction_failed("Material parser worker failed", { key: "workbench.material.error.split" });
        failure.cause = error; reject(failure);
      });
      worker.once("exit", () => reject(materialErrors.extraction_failed("Material worker exited before replying", { key: "workbench.material-native.error.extraction-failed" })));
      options.signal?.addEventListener("abort", abort, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(() => reject(materialErrors.timeout(`Extraction timed out in ${module}`, { key: "workbench.material-native.error.timeout" })), timeoutMs);
      if (options.signal?.aborted) abort();
    });
  } finally {
    clearTimeout(timer); if (abort) options.signal?.removeEventListener("abort", abort);
    await worker.terminate();
  }
}

const execFileAsync = promisify(execFile);

interface NativeMaterialIssue { code: string; page?: number | null; limit?: number | null }

const NATIVE_ERROR_KEYS: Readonly<Record<string, string>> = {
  invalid_file: "workbench.material-native.error.invalid-file",
  file_too_large: "workbench.material-native.error.file-too-large",
  image_too_large: "workbench.material-native.error.image-too-large",
  unsupported_language: "workbench.material-native.error.unsupported-language",
  invalid_image: "workbench.material-native.error.invalid-image",
  invalid_pdf: "workbench.material-native.error.invalid-pdf",
  locked_pdf: "workbench.material-native.error.locked-pdf",
  empty_pdf: "workbench.material-native.error.empty-pdf",
  invalid_arguments: "common.error.invalid",
  extraction_failed: "workbench.material-native.error.extraction-failed",
};

function localizeNativeIssue(issue: NativeMaterialIssue, locale?: string): string {
  switch (issue.code) {
    case "first_frame_only": return readWorkbenchText("workbench.material-native.issue.first-frame-only", locale);
    case "no_readable_text": return readWorkbenchText("workbench.material-native.issue.no-readable-text", locale);
    case "pdf_page_limit": return readWorkbenchText("workbench.material-native.issue.pdf-page-limit", locale, textArgs({ limit: issue.limit ?? 100 }));
    case "pdf_page_unreadable": return readWorkbenchText("workbench.material-native.issue.pdf-page-unreadable", locale, textArgs({ page: issue.page ?? 1 }));
    case "unsupported_language": return readWorkbenchText("workbench.material-native.error.unsupported-language", locale);
    case "pdf_page_ocr_failed": return readWorkbenchText("workbench.material-native.issue.pdf-page-ocr-failed", locale, textArgs({ page: issue.page ?? 1 }));
    case "pdf_page_render_failed": return readWorkbenchText("workbench.material-native.issue.pdf-page-render-failed", locale, textArgs({ page: issue.page ?? 1 }));
    case "pdf_page_empty": return readWorkbenchText("workbench.material-native.issue.pdf-page-empty", locale, textArgs({ page: issue.page ?? 1 }));
    case "character_limit": return readWorkbenchText("workbench.material-native.issue.character-limit", locale, textArgs({ limit: issue.limit ?? 2_000_000 }));
    default: return readWorkbenchText("workbench.material-native.issue.unknown", locale);
  }
}

function isNativeIssueEntry(entry: unknown): entry is NativeMaterialIssue {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const candidate = entry as NativeMaterialIssue;
  if (typeof candidate.code !== "string" || candidate.code.length === 0) return false;
  if (candidate.page != null && (!Number.isSafeInteger(candidate.page) || candidate.page <= 0)) return false;
  if (candidate.limit != null && (!Number.isSafeInteger(candidate.limit) || candidate.limit <= 0)) return false;
  return true;
}

/** Trusted Host configuration. The path must never come from an Action input. */
export interface NativeMaterialOptions {
  helperPath?: string;
  platform?: NodeJS.Platform;
  locale?: string;
  beforeEffect?: () => void | Promise<void>;
}

function requireResult(condition: unknown, diagnostic: string): asserts condition {
  if (!condition) throw materialErrors.invalid_result(diagnostic, { key: "common.error.upstream" });
}

function validateNativeResult(raw: unknown, locale?: string): MaterialExtraction {
  requireResult(raw && typeof raw === "object" && !Array.isArray(raw), "Expected a native result object");
  const value = raw as MaterialExtraction & { coverage?: MaterialExtraction["coverage"] & { issue_codes?: unknown } };
  const issueCodes = value.coverage?.issue_codes;
  const hasIssueCodes = issueCodes !== undefined;
  const validIssues = Array.isArray(value.coverage?.issues)
    ? value.coverage.issues.every(issue => typeof issue === "string")
    : hasIssueCodes && value.coverage?.issues === undefined;
  requireResult(
    typeof value.text === "string" && value.text.length <= 4_100_000 && typeof value.extractor === "string"
    && Array.isArray(value.pages) && value.pages.length <= 100 && value.coverage
    && ["sufficient", "partial", "insufficient"].includes(value.coverage.status)
    && Number.isSafeInteger(value.coverage.processed_pages) && Number.isSafeInteger(value.coverage.total_pages)
    && value.coverage.processed_pages >= 0 && value.coverage.total_pages >= value.coverage.processed_pages
    && validIssues && (!hasIssueCodes || (Array.isArray(issueCodes) && issueCodes.every(isNativeIssueEntry))),
    "Invalid native extraction coverage",
  );
  for (const page of value.pages) {
    requireResult(
      page && Number.isSafeInteger(page.number) && page.number > 0 && typeof page.text === "string" && typeof page.method === "string"
      && (page.confidence == null || (typeof page.confidence === "number" && page.confidence >= 0 && page.confidence <= 1)),
      "Invalid native page",
    );
    if (page.lines !== undefined) {
      requireResult(
        Array.isArray(page.lines) && page.lines.length <= 100_000
        && page.lines.every(line => line && typeof line.text === "string" && (line.confidence === null || (Number.isFinite(line.confidence) && line.confidence >= 0 && line.confidence <= 1)))
        && page.lines.map(line => line.text).join("\n") === page.text,
        "Invalid native text lines",
      );
    }
  }
  const localizedIssues = Array.isArray(issueCodes) && issueCodes.length > 0
    ? (issueCodes as NativeMaterialIssue[]).map(issue => localizeNativeIssue(issue, locale))
    : (value.coverage.issues ?? []);
  const truncated = value.coverage.truncated === true || (Array.isArray(issueCodes)
    && issueCodes.some(issue => issue.code === "character_limit" || issue.code === "pdf_page_limit"));
  const text = value.extractor === "macos-pdfkit-vision"
    ? value.pages
      .filter(page => page.text.length > 0)
      .map(page => `${readWorkbenchText("workbench.material-native.page-marker", locale, textArgs({ page: page.number }))}\n${page.text}`)
      .join("\n\n")
    : value.text;
  return {
    text, extractor: value.extractor,
    coverage: { ...(truncated ? { truncated } : {}), status: truncated && value.coverage.status === "sufficient" ? "partial" : value.coverage.status, processed_pages: value.coverage.processed_pages, total_pages: value.coverage.total_pages, issues: localizedIssues },
    pages: value.pages.map(page => ({ ...page, confidence: page.confidence ?? null })),
  };
}

/** The helper ships with the Host's application (`apps/local-host/native/materials`); the Host says where that is. */
const packageHelper = () => path.join(hostProcess().nativeDirectory(), "materials/bin/molis-material");

/** Passive discovery for UI; never starts the helper. */
export function materialImageTextAvailable(native: NativeMaterialOptions = {}): boolean {
  if ((native.platform ?? process.platform) !== "darwin") return false;
  try { accessSync(native.helperPath ?? packageHelper(), constants.X_OK); return true; }
  catch { return false; }
}

/** Vision owns this catalog. Only successful reads are cached for the running Host. */
let languageCatalog: Promise<readonly string[]> | undefined;
export function materialOcrLanguages(): Promise<readonly string[]> {
  if (!materialImageTextAvailable()) return Promise.resolve([]);
  return languageCatalog ??= execFileAsync(packageHelper(), ["languages"], { env: hostChildEnvironment(process.env) })
    .then(({ stdout }) => {
      const tags: unknown = JSON.parse(stdout);
      if (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string")) throw materialErrors.invalid_result("Invalid OCR language list", { key: "common.error.upstream" });
      return Intl.getCanonicalLocales(tags);
    }).catch(error => {
      hostLog.warn("materials", "ocr_languages_unavailable", error);
      languageCatalog = undefined;
      return []; // Automatic recognition remains available and the next catalog read can retry.
    });
}

const fileSizeRefused = () => materialErrors.invalid_data("Empty file or extraction limit exceeded", { key: "workbench.material.error.file-size" });

/**
 * The handle's parts, counted as they come: a plugin can hand in a handle of its own, so the size it states bounds nothing. A cancelled read
 * ends at once, even while the handle's owner has not answered.
 */
async function* boundedParts(blob: BlobSource, maxBytes: number, signal?: AbortSignal): AsyncGenerator<Uint8Array, void> {
  const within = <Answer>(answer: Promise<Answer>) => signal ? untilAborted(answer, signal) : answer;
  const iterable = blob.stream();
  if (!iterable || typeof iterable[Symbol.asyncIterator] !== "function") throw materialErrors.invalid_data("Material handle did not answer a stream", { key: "common.error.invalid" });
  const parts = iterable[Symbol.asyncIterator]();
  if (typeof parts?.next !== "function") throw materialErrors.invalid_data("Material stream has no iterator", { key: "common.error.invalid" });
  let total = 0, ended = false;
  try {
    for (;;) {
      const part = await within(Promise.resolve(parts.next()));
      if (part.done) { ended = true; break; }
      if (!(part.value instanceof Uint8Array)) throw materialErrors.invalid_data("Material handle did not answer bytes", { key: "common.error.invalid" });
      if (!part.value.byteLength) continue;
      total += part.value.byteLength;
      if (total > maxBytes) throw fileSizeRefused();
      yield part.value;
    }
    if (!total) throw fileSizeRefused();
  } finally {
    // Not awaited: a handle that never answers its last part would not answer this either.
    if (!ended) void (async () => parts.return?.())().catch(() => {});
  }
}

async function wholeBytes(blob: BlobSource, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  // A producer can reuse its scratch space as soon as we ask for the next part.
  for await (const part of boundedParts(blob, maxBytes, signal)) parts.push(Buffer.from(part));
  return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
}

async function extractNativeMaterial(source: MaterialSource, options: MaterialExtractionOptions, limits: MaterialLimits, native: NativeMaterialOptions): Promise<MaterialExtraction> {
  const locale = native.locale;
  options.signal?.throwIfAborted();
  if ((native.platform ?? process.platform) !== "darwin") throw materialErrors.native_unavailable("Native extraction requires macOS", { key: "workbench.material-native.error.macos-required" });
  const extension = path.extname(source.file_name).toLowerCase();
  const helper = native.helperPath ?? packageHelper();
  try { await access(helper, constants.X_OK); }
  catch { throw materialErrors.native_unavailable("Native extractor is not executable", { key: "workbench.material-native.error.helper-not-built" }); }
  options.signal?.throwIfAborted();
  await native.beforeEffect?.();
  options.signal?.throwIfAborted();
  const work = await mkdtemp(path.join(tmpdir(), "molis-material-"));
  try {
    options.signal?.throwIfAborted();
    const input = path.join(work, `source${extension}`);
    await writeFile(input, boundedParts(source.blob, limits.maxBytes, options.signal), { mode: 0o600 });
    await native.beforeEffect?.();
    options.signal?.throwIfAborted();
    const args = ["extract", input];
    const preferred = locale ?? activeUiIntlLocale();
    if (options.ocrLanguages) args.push("--languages", options.ocrLanguages.join(","));
    else if (preferred) args.push("--prefer-language", preferred);
    const pending = execFileAsync(helper, args, {
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      maxBuffer: 20 * 1024 * 1024, encoding: "utf8", env: hostChildEnvironment(process.env), shell: false, windowsHide: true, killSignal: "SIGKILL",
    });
    const closed = new Promise<void>(resolve => pending.child.once("close", () => resolve()));
    // execFile forwards signal to spawn without its killSignal; own cancellation so it cannot hang on SIGTERM.
    const abort = () => { pending.child.kill("SIGKILL"); };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    try {
      const { stdout } = await pending;
      options.signal?.throwIfAborted();
      const result = validateNativeResult(JSON.parse(stdout), locale);
      if (!(result.text.length <= limits.maxCharacters && Buffer.byteLength(result.text) <= limits.maxTextBytes && result.pages.length <= limits.maxPages))
        throw materialErrors.output_too_large("Native extraction exceeds output limits", { key: "workbench.material-native.error.output-too-large" });
      return result;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (isMaterialFailure(error)) throw error;
      const failure = error as NodeJS.ErrnoException & { stdout?: string; killed?: boolean };
      if (failure.stdout) {
        try {
          const detail = JSON.parse(failure.stdout) as { error?: string; message?: string };
          if (typeof detail.error === "string" && typeof detail.message === "string") {
            const key = Object.hasOwn(NATIVE_ERROR_KEYS, detail.error) ? NATIVE_ERROR_KEYS[detail.error]! : "workbench.material-native.error.extraction-failed";
            throw materialFailure(detail.error, { key });
          }
        } catch (parsed) {
          if (isMaterialFailure(parsed)) throw parsed;
        }
      }
      throw failure.killed
        ? materialErrors.timeout("Native extractor timed out", { key: "workbench.material-native.error.timeout" })
        : materialErrors.extraction_failed("Native extraction failed", { key: "workbench.material-native.error.extraction-failed" });
    } finally {
      options.signal?.removeEventListener("abort", abort);
      await closed;
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// R8 L5-16: one worker reply holds both text and page objects. startPage continues the PDF text window.
const defaults: MaterialLimits = { maxBytes: 25 * 1024 * 1024, maxCharacters: 2_000_000, maxTextBytes: 8_000_000, maxPages: 200 };
const ceilings: MaterialLimits = { ...defaults, maxBytes: MATERIAL_FILE_MAX_BYTES };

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

function formatPdfIssue(issue: PdfWorkerIssue, locale?: string): string {
  switch (issue.kind) {
    case "page-no-text": return readWorkbenchText("workbench.material.issue.pdf-page-no-text", locale, textArgs({ page: String(issue.page) }));
    case "text-limit": return readWorkbenchText("workbench.material.issue.pdf-text-limit", locale);
    case "page-limit": return readWorkbenchText("workbench.material.issue.pdf-page-limit", locale, textArgs({ max: String(issue.max) }));
  }
}

/**
 * Pages without a text layer are pictures of text (a scan): they are recognized, whichever way the file came in, and the reading with more
 * words is kept. The coverage says what came of it; where nothing can be recognized the text layer stands, with its gaps named.
 */
async function withScannedPages(layer: MaterialExtraction, file: () => MaterialSource, options: MaterialExtractionOptions, limits: MaterialLimits, native: NativeMaterialOptions): Promise<MaterialExtraction> {
  const say = (line: string, recognition: MaterialExtraction["coverage"]["recognition"], read = layer) =>
    ({ ...read, coverage: { ...read.coverage, recognition, issues: [...read.coverage.issues, line] } });
  let scanned: MaterialExtraction;
  try { scanned = await extractNativeMaterial(file(), options, limits, native); }
  catch (error) {
    options.signal?.throwIfAborted();
    if (!isMaterialFailure(error)) throw error;
    return say(resolveActionErrorText(error, native.locale) ?? readWorkbenchText("workbench.material-native.error.extraction-failed", native.locale),
      error.code === "material.native_unavailable" ? "unavailable" : error.code === "material.timeout" ? "timeout" : "failed");
  }
  const words = (read: MaterialExtraction) => read.pages.reduce((sum, page) => sum + page.text.trim().length, 0);
  return words(scanned) > layer.text.trim().length ? say(readWorkbenchText("workbench.material-native.issue.recognized", native.locale), "used", scanned) : layer;
}

/** The Host's own recognizer, for the readers that take no choices from their caller. */
const homeNative = (): NativeMaterialOptions => ({ helperPath: process.env.MOLIS_MATERIAL_NATIVE_HELPER, locale: activeLocale() ?? undefined });

/** Bytes in memory, or a file on the Host's disk its worker reads by itself. */
type WorkerInput = Uint8Array | { path: string; size?: number };

async function runPdfWorker(input: WorkerInput, limits: MaterialLimits, startPage: number | undefined, options: MaterialExtractionOptions, locale?: string, includePages = true, native?: NativeMaterialOptions): Promise<MaterialExtraction> {
  const raw = await runMaterialWorker<RawPdfExtraction>("material-pdf-worker.js",
    { ...(input instanceof Uint8Array ? { bytes: input } : input), limits, ...(startPage === undefined ? {} : { startPage }), includePages }, options, "PDF");
  const layer = { ...raw, coverage: { ...raw.coverage, issues: raw.coverage.issues.map(issue => formatPdfIssue(issue, locale)) } };
  if (!native || !raw.coverage.issues.some(issue => issue.kind === "page-no-text")) return layer;
  return withScannedPages(layer, () => ({ file_name: "source.pdf", blob: input instanceof Uint8Array ? blobFromBytes(input) : { info: { size: input.size! }, stream: () => createReadStream(input.path) } }), options, limits, native);
}

async function runHtmlWorker(bytes: Uint8Array, format: string | undefined, markdown: boolean, limits: MaterialLimits, options: MaterialExtractionOptions): Promise<MaterialExtraction> {
  const raw = await runMaterialWorker<RawMaterialTextExtraction>("material-html-worker.js",
    { kind: "extraction", bytes, format, markdown, limits }, options, "HTML");
  return { ...raw, coverage: { ...raw.coverage, issues: raw.coverage.issues.map(issue => formatMaterialTextIssue(issue)) } };
}

function extractPdf(source: MaterialBytes, options: MaterialExtractionOptions, limits: MaterialLimits, startPage: number, native: NativeMaterialOptions): Promise<MaterialExtraction> {
  // Pages after the first window are asked for by their text layer.
  return runPdfWorker(new Uint8Array(source.bytes), limits, startPage, options, activeLocale() ?? undefined, true, options.pdfMode === undefined && startPage === 1 ? native : undefined);
}

/** `plain`: the words alone, for a conversation to read (`material-office-worker.ts`); a page shows the Markdown. */
async function extractOffice(source: MaterialBytes | { path: string }, type: string, options: MaterialExtractionOptions, limits: MaterialLimits, plain = options.textFormat === "text"): Promise<MaterialExtraction> {
  const slide = options.slidePreview && type === "pptx" ? checkedStartPage(options) : undefined;
  const read = await runMaterialWorker<{ text: string; total?: number; preview?: MaterialPage["preview"] }>("material-office-worker.js",
    { ...("path" in source ? { path: source.path } : { bytes: new Uint8Array(source.bytes) }), type, plain, slide }, options, "Document");
  const text = boundedMaterialText(read.text, limits), truncated = text !== read.text;
  if (slide && read.total) {
    return {
      text, extractor: "pptx-slide", pages: [{ number: slide, text, method: "pptx-slide", confidence: null, ...(read.preview && { preview: read.preview }) }],
      coverage: { status: truncated ? "partial" : "sufficient", truncated, processed_pages: 1, total_pages: read.total,
        issues: truncated ? [readWorkbenchText("workbench.material.issue.text-limit")] : [] },
    };
  }
  return {
    text, extractor: "office-markdown", pages: [{ number: 1, text, method: "office-markdown", confidence: null }],
    coverage: {
      status: !text ? "insufficient" : truncated ? "partial" : "sufficient", truncated, processed_pages: 1, total_pages: 1,
      issues: truncated ? [readWorkbenchText("workbench.material.issue.text-limit")] : [],
    },
  };
}

/** Untruncated HTML conversion for document import; the caller owns its input/output and empty-content rules. */
export function readMaterialHtml(html: string, options: Pick<MaterialExtractionOptions, "signal" | "timeoutMs"> = {}): Promise<{ title?: string; text: string }> {
  if (Buffer.byteLength(html) > defaults.maxBytes) throw materialErrors.invalid_data("HTML exceeds extraction limit", { key: "workbench.material.error.page-large" });
  return runMaterialWorker("material-html-worker.js", { kind: "document", html }, options, "HTML");
}

export function createMaterialExtractor(native: NativeMaterialOptions = {}): MaterialExtractor {
  return async (source, options = {}) => {
    options.signal?.throwIfAborted();
    const limits = checkedLimits(options), startPage = checkedStartPage(options), format = materialFormatOf(source.file_name), type = format?.extractor;
    if (typeof source.blob?.stream !== "function" || typeof source.blob.info?.size !== "number") throw materialErrors.invalid_data("Material source has no blob handle", { key: "common.error.invalid" });
    if (!Number.isSafeInteger(source.blob.info.size) || source.blob.info.size <= 0 || source.blob.info.size > limits.maxBytes) throw fileSizeRefused();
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
    let result: MaterialExtraction;
    if (type === "image" || (type === "pdf" && options.pdfMode === "ocr")) result = await extractNativeMaterial(source, normalizedOptions, limits, native);
    else {
      const read = { file_name: source.file_name, bytes: await wholeBytes(source.blob, limits.maxBytes, options.signal) };
      result = format?.office ? await extractOffice(read, format.office, options, limits)
        : type === "pdf" ? await extractPdf(read, normalizedOptions, limits, startPage, native)
        : type === "html" ? await runHtmlWorker(new Uint8Array(read.bytes), format?.document, options.textFormat === "markdown", limits, options)
        : extractMaterialText(read.bytes, format?.document, options.textFormat === "markdown", limits);
    }
    options.signal?.throwIfAborted();
    return result;
  };
}

export const extractMaterial: MaterialExtractor = createMaterialExtractor();

/** Host configuration only. Plugins give a handle and choices, never the helper path or the Home directory. */
export interface HomeMaterialOptions extends MaterialExtractionOptions, NativeMaterialOptions {}

/** Existing Host extraction; reading keeps no business record or uploaded copy. */
export async function extractHomeMaterial(source: MaterialSource, options: HomeMaterialOptions = {}) {
  const check = async () => { options.signal?.throwIfAborted(); await options.beforeEffect?.(); options.signal?.throwIfAborted(); };
  await check();
  const extract = createMaterialExtractor({
    helperPath: options.helperPath ?? process.env.MOLIS_MATERIAL_NATIVE_HELPER,
    platform: options.platform, locale: options.locale, beforeEffect: options.beforeEffect,
  });
  const result = await extract(source, options);
  await check();
  return result;
}

/** No cap of its own: the whole text, as far as the reader's worker can hold it (its memory cap still stops a file it cannot). */
const WHOLE: MaterialLimits = { maxBytes: Number.MAX_SAFE_INTEGER, maxCharacters: Number.MAX_SAFE_INTEGER, maxTextBytes: Number.MAX_SAFE_INTEGER, maxPages: Number.MAX_SAFE_INTEGER };

/**
 * Whether `readWholeMaterial` reads a file by its kind (one the extractor reads for its words, or an Office file) rather than for
 * whatever text it holds (ONB-37: a stranger suffix, or none, is read by content).
 */
export function readsWholeByKind(fileName: string): boolean {
  const format = materialFormatOf(fileName);
  return (!!format?.extractor && format.extractor !== "image") || !!format?.office;
}

/**
 * The whole text of a person's material, for the Host's own reading in onboarding (no limits, user 2026-10-22; no wall-clock timeout, Decision 88 / D8): text files decoded
 * in full, HTML's visible text, every page of a PDF's text layer, an Office file's text. Unlike the extractor above it takes
 * no limits from its caller; a file its worker cannot hold fails with the worker's reason, by itself.
 */
export async function readWholeMaterial(source: MaterialBytes, signal?: AbortSignal): Promise<MaterialExtraction> {
  const format = materialFormatOf(source.file_name), type = format?.extractor, options = signal ? { signal } : {};
  if (!source.bytes.length) throw materialErrors.invalid_data("Empty file", { key: "common.error.empty-upload-data" });
  if (type === "html") return runHtmlWorker(new Uint8Array(source.bytes), format?.document, true, WHOLE, options);
  if (type === "pdf") return runPdfWorker(new Uint8Array(source.bytes), WHOLE, undefined, options, activeLocale() ?? undefined, true, homeNative());
  if (format?.office) return extractOffice(source, format.office, options, WHOLE, true);
  return extractMaterialText(source.bytes, format?.document, true, WHOLE);
}

/**
 * A document already in memory, bounded to `textBytes` of extracted text (L5-16 conversation attachment buffer): every page of a PDF's
 * text layer is read without duplicating per-page text copies, HTML and plain text stay within the same cap, and coverage reports truncation.
 */
export async function readMaterialBytes(source: MaterialBytes, textBytes: number, options: { signal?: AbortSignal } = {}): Promise<MaterialExtraction> {
  const format = materialFormatOf(source.file_name), type = format?.extractor;
  if (!source.bytes.length) throw materialErrors.invalid_data("Empty file", { key: "common.error.empty-upload-data" });
  const limits: MaterialLimits = { ...WHOLE, maxCharacters: textBytes, maxTextBytes: textBytes };
  if (type === "html") return runHtmlWorker(new Uint8Array(source.bytes), format?.document, true, limits, options);
  if (type === "pdf") return runPdfWorker(new Uint8Array(source.bytes), limits, undefined, options, activeLocale() ?? undefined, false, homeNative());
  if (format?.office) return extractOffice(source, format.office, options, limits, true);
  return extractMaterialText(source.bytes, format?.document, true, limits);
}

/**
 * A large document read from the Host's own disk: a PDF by the parts it needs, an Office file inside its worker, a text by its first
 * `textBytes`. The text kept is bounded the same way, and what was left out is said (`coverage`).
 */
export async function readMaterialFile(source: { file_name: string; path: string; size: number }, textBytes: number, options: { signal?: AbortSignal } = {}): Promise<MaterialExtraction> {
  const format = materialFormatOf(source.file_name), type = format?.extractor;
  const limits: MaterialLimits = { ...WHOLE, maxCharacters: textBytes, maxTextBytes: textBytes };
  if (format?.office) return extractOffice({ path: source.path }, format.office, options, limits, true);
  if (type === "pdf") return runPdfWorker({ path: source.path, size: source.size }, limits, undefined, options, activeLocale() ?? undefined, false, homeNative());
  if (type === "image") {
    if (source.size > MATERIAL_FILE_MAX_BYTES) throw fileSizeRefused();
    const bytes = await readFile(source.path, options);
    return extractHomeMaterial({ file_name: source.file_name, blob: { info: { size: bytes.length }, async *stream() { yield bytes; } } }, { ...options, textFormat: "markdown", limits: { maxBytes: MATERIAL_FILE_MAX_BYTES } });
  }
  const handle = await open(source.path, "r"), part = Buffer.alloc(Math.min(source.size, textBytes));
  let length = 0;
  try {
    for (; length < part.length;) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(part, length, Math.min(8 * 1024 * 1024, part.length - length), length);
      if (!bytesRead) break;
      length += bytesRead;
    }
  } finally { await handle.close(); }
  options.signal?.throwIfAborted();
  const cut = length < source.size;
  const bytes = cut ? part.subarray(0, wholeCharacters(part.subarray(0, length))) : part.subarray(0, length);
  const read = type === "html" ? await runHtmlWorker(new Uint8Array(bytes), format?.document, true, limits, options) : extractMaterialText(bytes, format?.document, true, limits);
  return !cut || read.coverage.truncated ? read : { ...read, coverage: { ...read.coverage, status: read.text ? "partial" : "insufficient", truncated: true, issues: [...read.coverage.issues, readWorkbenchText("workbench.material.issue.text-limit")] } };
}

/** A marked UTF-16 file can end mid-unit or between surrogates. Otherwise keep the complete UTF-8 prefix. */
function wholeCharacters(bytes: Uint8Array): number {
  const little = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (little || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    const end = bytes.byteLength - bytes.byteLength % 2;
    const high = bytes[end - (little ? 1 : 2)]!;
    return high >= 0xd8 && high <= 0xdb ? end - 2 : end;
  }
  let start = bytes.length - 1;
  while (start > bytes.length - 4 && start >= 0 && (bytes[start]! & 0xc0) === 0x80) start -= 1;
  const lead = bytes[start] ?? 0, need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return start + need > bytes.length ? start : bytes.length;
}

function formatDocumentWarning(warning: DocumentWorkerWarning): string {
  switch (warning.kind) {
    case "nested-archive": return readWorkbenchText("workbench.material.warning.nested-archive", undefined, textArgs({ name: warning.name }));
    case "unsupported-file": return readWorkbenchText("workbench.material.warning.unsupported-file", undefined, textArgs({ name: warning.name }));
    case "docx-images": return readWorkbenchText("workbench.material.warning.docx-images", undefined, textArgs({ count: warning.count }));
    case "word-note": return readWorkbenchText("workbench.material.warning.word-note");
    case "empty-body": return readWorkbenchText("workbench.material.warning.empty-body");
    case "ignored-metadata": return readWorkbenchText("workbench.material.warning.ignored-metadata", undefined, textArgs({ name: warning.name, count: warning.count }));
  }
}

function invalidDocument(message: string, text: ActionErrorText): never { throw materialErrors.invalid_document(message, text); }
function checkDocumentCount(sources: readonly unknown[]): void {
  if (!Array.isArray(sources) || !sources.length) invalidDocument("No files selected for import", { key: "workbench.native-files.select-files-you-want-use" });
}
function checkDocumentName(name: string): void {
  if (typeof name !== "string" || !name.trim() || name.length > 1024 || /[\u0000-\u001f]/.test(name)) invalidDocument("Invalid import file metadata", { key: "common.error.invalid" });
}

export const readMaterialDocuments: MaterialDocumentReader = async (sources, options = {}) => {
  options.signal?.throwIfAborted(); checkDocumentCount(sources);
  for (const source of sources) checkDocumentName(source.file_name);
  const raw = await runMaterialWorker<RawMaterialDocumentBatch>("material-documents-worker.js", { sources }, options, "Document");
  const result: MaterialDocumentBatch = {
    documents: raw.documents.map(doc => ({
      ...doc,
      coverage: { ...doc.coverage, issues: [...new Set(doc.coverage.issues.map(formatDocumentWarning))] },
    })),
    warnings: raw.warnings.map(formatDocumentWarning),
  };
  // Only the calling process has the reader's language for the list of supported types.
  if (!result.documents.length) {
    throw materialErrors.extraction_failed("No supported documents to import",
      { key: "workbench.material.error.import-types", args: { types: listArg(documentExtensions) } });
  }
  return result;
};

/** Validate transport before allocating decoded bytes and before transferring to the parser worker. */
export async function readMaterialUploads(uploads: readonly MaterialUpload[], options: MaterialDocumentOptions = {}): Promise<MaterialDocumentBatch> {
  options.signal?.throwIfAborted(); checkDocumentCount(uploads);
  const sources: MaterialBytes[] = [];
  for (const upload of uploads) {
    checkDocumentName(upload?.file_name);
    if (typeof upload.data_base64 !== "string") invalidDocument("Invalid import file metadata", { key: "common.error.invalid" });
    if (upload.data_base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(upload.data_base64)) invalidDocument("Invalid upload base64", { key: "workbench.material.error.invalid-upload", args: { name: upload.file_name } });
    const bytes = Buffer.from(upload.data_base64, "base64");
    if (bytes.toString("base64") !== upload.data_base64) invalidDocument("Invalid upload base64", { key: "workbench.material.error.invalid-upload", args: { name: upload.file_name } });
    sources.push({ file_name: upload.file_name, bytes });
  }
  return readMaterialDocuments(sources, options);
}

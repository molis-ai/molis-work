import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { defineErrorCodes, type ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialExtraction, MaterialFormat, MaterialLimits } from "@molis-ai/molis-work-contracts/services/materials";
import { htmlText } from "@molis-ai/molis-work-plugin-sdk/html-text";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * Worker-safe core for material extraction: zero UI/locale/runtime imports so 256 MB parser workers
 * (`material-pdf-worker`, `material-documents-worker`, `material-html-worker`, `material-office-worker`)
 * never pull `ui-error-words` / `ui-text-provider` / workbench dictionaries onto the worker heap.
 */

export type TextWorkerIssue =
  | { kind: "text-limit" }
  | { kind: "html-visible-only" }
  | { kind: "no-readable-text" };

export type RawMaterialTextExtraction = Omit<MaterialExtraction, "coverage"> & {
  coverage: Omit<MaterialExtraction["coverage"], "issues"> & { issues: TextWorkerIssue[] };
};

/**
 * The text extractor's error codes, every one `material.<reason>`. The kind is the sort of failure; the Host's edges turn it into the status
 * (plugin SDK `actionHttpStatus`), so the extractor keeps no status of its own. A refusal of the person's file or link is `invalid`
 * (before: 400, or 415 and 422, which have no kind), what the file or page holds too much of is `too_large`, a helper that failed or timed
 * out is `upstream`, and a native helper that is not built is `unavailable`.
 * The native helper (Swift) names its refusals in the same words, so what they report is looked up here by reason (`materialFailure`).
 */
export const materialErrors = defineErrorCodes("material", {
  empty: "invalid",
  empty_pdf: "invalid",
  encoding: "invalid",
  extraction_failed: "upstream",
  file_too_large: "too_large",
  http: "invalid",
  image_too_large: "too_large",
  invalid_arguments: "invalid",
  invalid_data: "invalid",
  invalid_document: "invalid",
  invalid_file: "invalid",
  invalid_image: "invalid",
  invalid_limits: "invalid",
  invalid_pdf: "invalid",
  invalid_result: "upstream",
  locked_office: "invalid",
  locked_pdf: "invalid",
  native_unavailable: "unavailable",
  office_too_old: "invalid",
  output_too_large: "too_large",
  redirect: "invalid",
  timeout: "upstream",
  too_large: "too_large",
  unsupported: "invalid",
  unsupported_language: "invalid",
  url: "invalid",
});

/** Whether a failure is the extractor's own (read by its code, not its class: another copy of the contracts makes another class). */
export function isMaterialFailure(error: unknown): error is ActionError {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("material.");
}

/**
 * Workers return the refusal words, never a parser message or file contents. The caller owns the extraction failure code, except for
 * the Office refusals each reader answers in its own words: the person can take the password off, save a newer format, or split the file.
 */
const SAID_BY_READERS = ["locked_office", "office_too_old", "too_large"] as const;
export interface MaterialWorkerRefusal { text: ActionErrorText; reason?: (typeof SAID_BY_READERS)[number] }
export function materialWorkerRefusal(error: unknown): MaterialWorkerRefusal {
  const reason = isMaterialFailure(error) ? SAID_BY_READERS.find(one => error.code === `material.${one}`) : undefined;
  return { ...(reason ? { reason } : {}), text: isMaterialFailure(error) && error.text_key ? { key: error.text_key, args: error.text_args }
    : { key: "workbench.material-native.error.extraction-failed" } };
}

/** The refusal a native helper reported under its own word; a word the extractor does not know is a failed extraction. */
export function materialFailure(reason: string, text: ActionErrorText): ActionError {
  const raise = Object.hasOwn(materialErrors, reason) ? materialErrors[reason as keyof typeof materialErrors] : materialErrors.extraction_failed;
  return raise("Native material extraction failed", text);
}

/** Truncate on a code point boundary under both independent output budgets. */
export function boundedMaterialText(text: string, limits: Pick<MaterialLimits, "maxCharacters" | "maxTextBytes">): string {
  const end = cutHead(text, limits.maxCharacters).length;
  let result = text.slice(0, end);
  if (Buffer.byteLength(result) > limits.maxTextBytes) {
    const bytes = Buffer.from(result), decoder = new TextDecoder("utf-8", { fatal: true });
    let count = Math.min(bytes.length, limits.maxTextBytes);
    while (count > 0 && (bytes[count]! & 0xC0) === 0x80) count--;
    result = decoder.decode(bytes.subarray(0, count));
  }
  return result;
}

/** A page or an HTML file as its reader sees it: what it hides is not read. `markdown` keeps its structure and, of a web page, its own article. */
export function extractMaterialHtml(source: string, markdown: boolean): { text: string; title?: string } {
  return htmlText(source, { markdown, scripted: true, ...(markdown ? { article: { without: ["nav", "footer"] } } : {}) });
}

/** A web page's text in the encoding it says it is in, by its header or its own first lines; otherwise as any text file is read. */
export function decodePageText(bytes: Uint8Array, contentType: string): string {
  const named = /;\s*charset\s*=\s*["']?([\w.:-]+)/iu.exec(contentType)?.[1]
    ?? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/iu.exec(Buffer.from(bytes.subarray(0, 1024)).toString("latin1"))?.[1];
  if (named) try { return new TextDecoder(named).decode(bytes); } catch { /* no encoding by that name */ }
  return fileText(bytes) ?? new TextDecoder().decode(bytes);
}

export function decodeMaterialText(bytes: Uint8Array): string {
  const source = fileText(bytes);
  if (source !== null) return source;
  if (bytes.includes(0)) throw materialErrors.encoding("Binary content in text file", { key: "workbench.material.error.binary" });
  throw materialErrors.encoding("Unknown text encoding", { key: "workbench.material.error.encoding" });
}

export function extractMaterialTextRaw(bytes: Uint8Array, format: MaterialFormat["document"], markdown: boolean, limits: MaterialLimits): RawMaterialTextExtraction {
  const source = decodeMaterialText(bytes);
  const html = format === "html";
  const parsed = html ? extractMaterialHtml(source, markdown) : { text: source.trim(),
    title: format === "markdown" ? /^# ([^\r\n]+)/mu.exec(source)?.[1] : undefined };
  const text = boundedMaterialText(parsed.text, limits), truncated = text !== parsed.text;
  const issues: TextWorkerIssue[] = truncated ? [{ kind: "text-limit" }] : [];
  if (html) issues.push({ kind: "html-visible-only" });
  if (!text) issues.push({ kind: "no-readable-text" });
  const extractor = html ? markdown ? "html-markdown" : "html-text" : "utf8-text";
  // Whole characters, not UTF-16 units: unit 500 can fall inside a two-unit character. The first slice bounds what is spread.
  return { text, ...(parsed.title ? { title: parsed.title } : {}), extractor,
    pages: [{ number: 1, text, method: extractor, confidence: null }],
    coverage: { status: !text ? "insufficient" : truncated || html ? "partial" : "sufficient", truncated, processed_pages: 1, total_pages: 1, issues } };
}

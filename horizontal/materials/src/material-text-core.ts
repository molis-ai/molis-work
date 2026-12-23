import { defineErrorCodes, type ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialExtraction, MaterialFormat, MaterialLimits } from "@molis-ai/molis-work-contracts/services/materials";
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
 * the specific Office refusals each reader answers in its own words: password-locked, pre-97 format, or expanded past size limits.
 */
export interface MaterialWorkerRefusal { text: ActionErrorText; reason?: "locked_office" | "office_too_old" | "too_large" }
export function materialWorkerRefusal(error: unknown): MaterialWorkerRefusal {
  const code = isMaterialFailure(error) ? error.code : undefined;
  const reason = code === "material.locked_office" ? "locked_office"
    : code === "material.office_too_old" ? "office_too_old"
    : code === "material.too_large" || code === "material.file_too_large" || code === "material.output_too_large" ? "too_large"
    : undefined;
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

function entities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#(?:x[\da-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi, (whole, token: string) => {
    if (!token.startsWith("#")) return named[token.toLowerCase()] ?? whole;
    const code = token[1]?.toLowerCase() === "x" ? parseInt(token.slice(2), 16) : parseInt(token.slice(1), 10);
    return code > 0 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF) ? String.fromCodePoint(code) : whole;
  });
}
const stripTags = (value: string) => value
  .replace(/<\/?(?:td|th|table|caption|div|section|article|header|aside|ul|ol|li|blockquote)\b[^>]*>/gi, " ")
  .replace(/<[^>]*>/g, "");
/** Local content only. Unclosed active blocks consume the remainder, never their script text. */
export function extractMaterialHtml(source: string, markdown: boolean): { text: string; title?: string } {
  const clean = source.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|object|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(clean);
  const title = titleMatch ? entities(stripTags(titleMatch[1]!)).replace(/\s+/g, " ").trim() : undefined;
  let text = clean;
  if (markdown) {
    text = text.replace(/<(head|nav|footer)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "\n");
    text = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(text)?.[1]
      ?? /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(text)?.[1] ?? text;
    text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, body: string) => `\n\n\`\`\`\n${stripTags(body)}\n\`\`\`\n\n`)
      .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, body: string) => `\n${"#".repeat(Number(level))} ${stripTags(body)}\n`)
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<\/?p\b[^>]*>/gi, "\n\n");
  }
  text = text.replace(/<(br|hr)\b[^>]*>/gi, "\n").replace(/<\/(p|div|section|article|li|h[1-6]|tr|pre|blockquote)\s*>/gi, "\n");
  return { text: entities(stripTags(text)).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim(), ...(title ? { title } : {}) };
}

export function decodeMaterialText(bytes: Uint8Array, options: { allowUtf16Bom?: boolean } = {}): string {
  let source: string;
  const encoding = options.allowUtf16Bom && bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : options.allowUtf16Bom && bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try { source = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw materialErrors.encoding("Invalid text encoding", { key: "workbench.material.error.encoding" }); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(source)) throw materialErrors.encoding("Binary content in text file", { key: "workbench.material.error.binary" });
  return source;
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

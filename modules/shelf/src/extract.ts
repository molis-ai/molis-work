import { isProxyConfigurationError } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { MaterialExtraction, MaterialWebsiteReader } from "@molis-ai/molis-work-contracts/services/materials";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfMaterialPorts } from "./contract.js";

export function markdownFromExtract(sourceName: string, text: string): string {
  return `# ${sourceName.replace(/\.[^.]+$/, "")}\n\n${text.trim()}\n`;
}

export function resultNameForExtract(kind: string): string {
  if (kind === "pdf") return "pdf.md";
  return kind === "image" ? "ocr.md" : "extract.md";
}

export function extractionText(extracted: MaterialExtraction): string {
  return extracted.text + extractionNote(extracted);
}

export function extractionNote(extracted: MaterialExtraction): string {
  const incomplete = extracted.coverage.status !== "sufficient" || extracted.coverage.truncated;
  if (!incomplete) return "";
  const { issues } = extracted.coverage;
  const detail = issues.length ? listArg(issues) : tryUiText("shelf.extract.partial-default") ?? "Only part of the content was extracted; check the original file.";
  const note = tryUiText("shelf.extract.note", { issues: detail }) ?? `Extraction note: ${issues.length ? issues.join("; ") : detail}`;
  return `\n\n${note}`;
}

export interface ShelfOcrLine {
  readonly text: string;
  readonly confidence: number | null;
}

export const OCR_LOW_CONFIDENCE = 0.5;

/** DropAgent `ImageText.markdown`: one line each, low confidence marked. */
export function ocrMarkdown(pages: readonly { name: string; lines: readonly ShelfOcrLine[] }[]): string {
  const noText = () => tryUiText("shelf.ocr.no-text") ?? "No text was recognized.";
  const uncertain = (text: string) => tryUiText("shelf.ocr.uncertain", { text }) ?? `${text} (needs review)`;
  if (!pages.length) return `${noText()}\n`;
  const blocks = pages.map((page) => {
    const lines: string[] = [];
    if (pages.length > 1) lines.push(`## ${page.name}`, "");
    if (!page.lines.length) lines.push(noText());
    else for (const line of page.lines) lines.push(line.confidence === null || line.confidence < OCR_LOW_CONFIDENCE ? uncertain(line.text) : line.text);
    return lines.join("\n");
  });
  return `${blocks.join("\n\n")}\n`;
}

export const SAMPLE_PDF_TEXT = "Put materials in. Take results out. The original file is not modified.";

export function createExtractablePdf(text = SAMPLE_PDF_TEXT): Buffer {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, body] of objects.entries()) {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const startxref = Buffer.byteLength(out);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  out += `${xref}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Shelf's product representation; transport and parsing are supplied by the Host. */
export interface ShelfWebsiteCapture {
  readonly title: string;
  readonly url: string;
  readonly markdown: string;
  readonly captured: boolean;
  readonly status?: number;
}
export const WEBSITE_MIME = "text/x-shelf-website";

export async function captureWebsite(url: string, read?: ShelfMaterialPorts["readWebsite"], options: Parameters<MaterialWebsiteReader>[1] = {}): Promise<ShelfWebsiteCapture> {
  const trimmed = url.trim();
  options.signal?.throwIfAborted();
  let page: Awaited<ReturnType<MaterialWebsiteReader>> | undefined;
  let status: number | undefined;
  try { page = await read?.(trimmed, options); status = page?.status; }
  catch (error) {
    options.signal?.throwIfAborted();
    if (isProxyConfigurationError(error)) throw error;
    const failure = error as { code?: string; kind?: string; details?: { status?: number } } | null;
    if (failure?.kind === "forbidden" || failure?.kind === "cancelled" || failure?.code === "material.source.private_address" || failure?.code === "material.source.invalid_url") throw error;
    // An HTTP error keeps the original link and the upstream status. Offline failures have no status.
    status = failure?.details?.status;
  }
  options.signal?.throwIfAborted();
  const title = page?.title || hostOf(trimmed) || "page", body = page?.text ?? "";
  // A truncated extraction is useful, but its incompleteness must survive saving as Markdown.
  const content = page?.coverage.truncated
    ? `${body}\n\n${tryUiText("shelf.website.body-truncated") ?? "(The body exceeded the extraction limit; only part of its content was saved.)"}`
    : body;
  return { title, url: trimmed, markdown: websiteMarkdown(title, trimmed, content), captured: Boolean(body), status };
}

export function websiteMarkdown(title: string, url: string, body: string): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`, "");
  lines.push(url.trim());
  if (body.trim()) lines.push("", body.trim());
  else lines.push("", tryUiText("shelf.website.no-body") ?? "No body text was captured. The link is still here and can be opened directly.");
  return `${lines.join("\n")}\n`;
}

export function websiteFilename(title: string, url: string): string {
  const seed = title.trim() || hostOf(url) || "page";
  const safe = cutHead(seed.replaceAll(/[\\/:*?"<>|\u0000-\u001f]/gu, " ").replace(/\s+/gu, " ").trim(), 60);
  return `${safe || "page"}.md`;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname; }
  catch { return ""; }
}

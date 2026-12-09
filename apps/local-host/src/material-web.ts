import type { MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { extractMaterial } from "./material-extraction.js";
import { materialErrors } from "./material-text.js";

const MAX_BYTES = 4 * 1024 * 1024, TIMEOUT_MS = 12_000, MAX_REDIRECTS = 5;
/** The limits every page reader keeps, public or local. */
export const MATERIAL_PAGE_LIMITS = Object.freeze({ maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS, maxRedirects: MAX_REDIRECTS });
/** What every reader of a fetched page accepts, and how its bytes become text: one place, so a local page reads like a public one. */
export function assertReadablePageType(type: string): void {
  if (type && !["text/html", "application/xhtml+xml", "application/xml", "text/xml", "text/plain"].includes(type)) throw materialErrors.unsupported("链接没有返回可读取的网页正文");
}
export async function extractMaterialPage(type: string, bytes: Buffer, signal: AbortSignal): Promise<MaterialExtraction> {
  const result = await extractMaterial({ file_name: type === "text/plain" ? "page.txt" : "page.html", bytes },
    { signal, textFormat: "markdown", limits: { maxBytes: MAX_BYTES, maxCharacters: 2_000_000, maxTextBytes: 4 * 1024 * 1024 } });
  signal.throwIfAborted();
  return result;
}

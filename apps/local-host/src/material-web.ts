import type { MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { extractMaterial } from "./material-extraction.js";
import { materialErrors } from "./material-text.js";

const MAX_BYTES = 4 * 1024 * 1024, MAX_REDIRECTS = 5;
/**
 * The bounds a page read keeps (CODE-QUALITY §4): the body is buffered whole in the Host's memory before the extractor reads it, so its
 * wire and decoded bytes are bounded and a larger page is refused (`material.too_large`), never cut; the redirect count stops a loop. No
 * wall clock: the read runs until it ends or the caller's signal stops it (decision 88 D8).
 */
export const MATERIAL_PAGE_LIMITS = Object.freeze({ maxBytes: MAX_BYTES, maxRedirects: MAX_REDIRECTS });
/** What every reader of a fetched page accepts, and how its bytes become text: one place, so a local page reads like a public one. */
export function assertReadablePageType(type: string): void {
  if (type && !["text/html", "application/xhtml+xml", "application/xml", "text/xml", "text/plain"].includes(type)) throw materialErrors.unsupported("Unexpected page content type", { key: "workbench.material.error.page-format" });
}
export async function extractMaterialPage(type: string, bytes: Buffer, signal: AbortSignal): Promise<MaterialExtraction> {
  const result = await extractMaterial({ file_name: type === "text/plain" ? "page.txt" : "page.html", bytes },
    { signal, textFormat: "markdown", limits: { maxBytes: MAX_BYTES, maxCharacters: 2_000_000, maxTextBytes: 4 * 1024 * 1024 } });
  signal.throwIfAborted();
  return result;
}

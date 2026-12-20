import { parentPort, workerData } from "node:worker_threads";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MaterialExtraction, MaterialLimits } from "@molis-ai/molis-work-contracts/services/materials";
import { boundedMaterialText } from "./material-text.js";
import { readWorkbenchText } from "./ui-error-words.js";

async function extract(bytes: Uint8Array, limits: MaterialLimits, startPage = 1, locale?: string): Promise<MaterialExtraction> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, useSystemFonts: false, disableFontFace: true,
    useWorkerFetch: false, isOffscreenCanvasSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise, pages: MaterialExtraction["pages"] = [], issues: string[] = [];
    const remaining = Math.max(0, pdf.numPages - startPage + 1);
    const endPage = startPage + Math.min(remaining, limits.maxPages) - 1;
    let text = "", hitTextLimit = false;
    for (let number = startPage; number <= endPage; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        const raw = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
        if (!raw) issues.push(readWorkbenchText("workbench.material.issue.pdf-page-no-text", locale, textArgs({ page: String(number) })));
        const separator = text ? "\n\n" : "";
        const available = { maxCharacters: Math.max(0, limits.maxCharacters - text.length - separator.length),
          maxTextBytes: Math.max(0, limits.maxTextBytes - Buffer.byteLength(text + separator)) };
        const body = boundedMaterialText(raw, available);
        pages.push({ number, text: body, method: "pdf-text", confidence: null });
        if (body) text += separator + body;
        if (body !== raw) { hitTextLimit = true; issues.push(readWorkbenchText("workbench.material.issue.pdf-text-limit", locale)); break; }
      } finally { page.cleanup(); }
    }
    const reachedEnd = startPage > pdf.numPages || (pages.length > 0 && pages.at(-1)!.number >= pdf.numPages);
    if (!reachedEnd && !hitTextLimit) issues.unshift(readWorkbenchText("workbench.material.issue.pdf-page-limit", locale, textArgs({ max: String(limits.maxPages) })));
    const truncated = hitTextLimit || !reachedEnd;
    return { text, extractor: "pdfjs-text", pages, coverage: { status: !text ? "insufficient" : issues.length ? "partial" : "sufficient",
      truncated, processed_pages: pages.length, total_pages: pdf.numPages, issues } };
  } finally { await task.destroy(); }
}

try { parentPort!.postMessage({ result: await extract(workerData.bytes, workerData.limits, workerData.startPage, workerData.locale) }); }
catch (error) {
  parentPort!.postMessage(error instanceof Error && error.name === "PasswordException"
    ? { passwordRequired: true } : { text: { key: "workbench.material-native.error.invalid-pdf" } });
}

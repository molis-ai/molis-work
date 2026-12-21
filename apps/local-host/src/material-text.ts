import type { MaterialExtraction, MaterialFormat, MaterialLimits } from "@molis-ai/molis-work-contracts/services/materials";
import {
  boundedMaterialText,
  decodeMaterialText,
  extractMaterialHtml,
  extractMaterialTextRaw,
  isMaterialFailure,
  materialErrors,
  materialFailure,
  materialWorkerRefusal,
  type RawMaterialTextExtraction,
  type TextWorkerIssue,
} from "./material-text-core.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

export {
  boundedMaterialText,
  decodeMaterialText,
  extractMaterialHtml,
  extractMaterialTextRaw,
  isMaterialFailure,
  materialErrors,
  materialFailure,
  materialWorkerRefusal,
  type RawMaterialTextExtraction,
  type TextWorkerIssue,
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

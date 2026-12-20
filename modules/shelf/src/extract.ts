import type { MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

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
  const separator = tryUiText("shelf.ai.issue-separator") ?? "; ";
  const issues = extracted.coverage.issues.join(separator)
    || (tryUiText("shelf.extract.partial-default") ?? "Only part of the content was extracted; check the original file.");
  return `\n\n${tryUiText("shelf.extract.note", { issues }) ?? `Extraction note: ${issues}`}`;
}

import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";

export function editableFile(kind: string, name: string): boolean {
  if (kind === "pdf" || kind === "image" || kind === "folder" || kind === "url" || kind === "website") return false;
  const format = materialFormatOf(name);
  if (format?.extractor === "html") return false;
  return kind === "markdown" || kind === "text" || format?.extractor === "text"
    || format?.extractor === "data" || format?.editable_source === true;
}

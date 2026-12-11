import { isSkippedFolder, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";

export function ignoredPath(path: string): boolean {
  return path.split("/").some(part => isSkippedFolder(part, "linked"));
}

export function linkedFileType(path: string) {
  const format = materialFormatOf(path);
  if (format?.extractor === "text") return { text: true, mime: "text/plain; charset=utf-8" };
  return format?.linked_media && format.mime ? { text: false, mime: format.mime } : null;
}

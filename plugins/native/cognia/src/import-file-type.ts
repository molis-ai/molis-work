import { isSkippedFolder, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";

/** Shared by file selection, directory scanning and the host's checks on decoded bytes. */
export const COGNIA_LIMITS = { files: 1000, text_bytes: 2_000_000, attachment_bytes: 8_000_000, batch_bytes: 32_000_000 } as const;

export function ignoredPath(path: string): boolean {
  return path.split("/").some(part => isSkippedFolder(part, "linked"));
}

export function fileType(path: string) {
  const format = materialFormatOf(path);
  if (format?.extractor === "text") return { text: true, limit: COGNIA_LIMITS.text_bytes, mime: "text/plain; charset=utf-8" };
  return format?.linked_media && format.mime ? { text: false, limit: COGNIA_LIMITS.attachment_bytes, mime: format.mime } : null;
}

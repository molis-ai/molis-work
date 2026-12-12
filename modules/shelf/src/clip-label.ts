import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { ShelfClipboardRecord } from "./contract.js";

/**
 * How a clip is named where it is listed: a link by its site, a text by its opening words on one line. Display only (decision 91):
 * the clip keeps the copied text whole and stores no title cut from it; opening the clip shows all of it.
 */
export function clipLabel(clip: Pick<ShelfClipboardRecord, "kind" | "body">): string {
  if (clip.kind === "url") {
    try {
      const host = new URL(clip.body).hostname;
      if (host) return host;
    } catch {
      /* named by its text */
    }
  }
  return cutWithEllipsis(clip.body.replace(/\s+/gu, " ").trim(), 40, { prefixLength: 40, trimEnd: true });
}

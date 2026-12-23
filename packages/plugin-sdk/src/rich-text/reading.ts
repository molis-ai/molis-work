import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, safeExternalHref } from "../ui/html.js";
import { format } from "../ui/text.js";
import { renderArtifactReading } from "../ui/citations.js";

export const BLOCK_TAG_PATTERN = /<\/?(?:p|div|h[1-6]|blockquote|ul|ol|li|pre|hr|table|thead|tbody|tr|th|td|details|summary)\b[^>]*>/giu;

/** A carriage return inside a fenced block rides through the sanitizer as NUL; input cannot carry one (Micromark and the HTML parser turn NUL into U+FFFD). */
export const HELD_CR = "\u0000";

export function frameReading(block: UiFrameBlock, richText: (body: string) => string): string {
  if (block.kind === "artifact") return renderArtifactReading(block.version);
  const { body, source, time, empty, original } = block.reading;
  const href = safeExternalHref(original?.href);
  const meta = [escapeHtml(source), time ? format.date(time, "month-day-time") : ""].filter(Boolean).join(" · ");
  return `<article class="frame-reading" data-frame-reading="stage">
    ${meta ? `<p class="frame-reading-meta">${meta}</p>` : ""}
    <div class="mw-prose">${richText(body) || `<p>${escapeHtml(empty)}</p>`}</div>
    ${href && original ? `<p class="frame-reading-link"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(original.label)}</a></p>` : ""}
  </article>`;
}

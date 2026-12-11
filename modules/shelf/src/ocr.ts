import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface ShelfOcrLine {
  readonly text: string;
  readonly confidence: number | null;
}

export const OCR_LOW_CONFIDENCE = 0.5;
export const OCR_MISSING = "这台机器还没有本机文字识别";

export function ocrMissingText(): string {
  return tryUiText("shelf.bar.this-mac-has-no-on") ?? OCR_MISSING;
}

/** DropAgent `ImageText.markdown`: one line each, low confidence marked. */
export function ocrMarkdown(pages: readonly { name: string; lines: readonly ShelfOcrLine[] }[]): string {
  const noText = () => tryUiText("shelf.ocr.no-text") ?? "没有识别到文字。";
  const uncertain = (text: string) => tryUiText("shelf.ocr.uncertain", { text }) ?? `${text}（待确认）`;
  if (!pages.length) return `${noText()}\n`;
  const blocks = pages.map((page) => {
    const lines: string[] = [];
    if (pages.length > 1) {
      lines.push(`## ${page.name}`, "");
    }
    if (!page.lines.length) {
      lines.push(noText());
    } else {
      for (const line of page.lines) {
        lines.push(line.confidence === null || line.confidence < OCR_LOW_CONFIDENCE ? uncertain(line.text) : line.text);
      }
    }
    return lines.join("\n");
  });
  return `${blocks.join("\n\n")}\n`;
}

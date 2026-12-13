/**
 * Screen text for a window whose accessibility tree is too sparse to act on (specs/computer-use §9, CU-G10). The helper
 * reads it from the same target-window screenshot the person already sees: a password field in the crop refuses the
 * capture, so no text is produced then. The text is the app's content, never an instruction.
 */
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activeLocale, dateTimeLocale } from "../web-locale.js";

type Helper = { call<T>(op: string, payload?: Record<string, unknown>): Promise<T> };

interface OcrLine {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly confidence?: number;
}

interface OcrResult {
  readonly lines: readonly OcrLine[];
}

export async function ocrText(helper: Helper, pid: number, rect: readonly [number, number, number, number], sparse: boolean): Promise<string> {
  if (!sparse) return "";
  // The interface language of the work under way, when there is one; the helper adds the system's own languages (CQ §8 R6).
  const locale = activeLocale();
  const result = await helper.call<OcrResult>("observe.ocr", { pid, rect, scale: 2, languages: locale ? [dateTimeLocale(locale)] : [] }).catch(() => null);
  const lines = (result?.lines ?? [])
    .filter(line => typeof line.text === "string" && line.text.trim().length > 0);
  if (lines.length === 0) return "";
  const body = lines.map(line => {
    const text = line.text.trim();
    return `- ${text} @(${Math.round(line.x + line.width / 2)},${Math.round(line.y + line.height / 2)})`;
  }).join("\n");
  return `\n\n${uiText.text("workbench.computer-record.ocr")}\n${body}`;
}

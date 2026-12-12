import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_WEB_LOCALE, type WebLocale } from "@molis-ai/molis-work-app-workbench/board-parts";
import { catalogBoardSay } from "./board-text.js";

export type BoardSampleText = WebLocale | "mixed";
export type SampleWord = (key: string, mixedKey?: string) => string;

/** The frame can preview a different body language. Mixed samples alternate Chinese and English by design. */
export function boardSampleText(text: BoardSampleText = activeUiLocale() ?? DEFAULT_WEB_LOCALE): SampleWord {
  const say = catalogBoardSay(text === "mixed" ? "zh" : text);
  return (key, mixedKey) => say(text === "mixed" && mixedKey ? mixedKey : key);
}

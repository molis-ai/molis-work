import { isFrameUiLanguage } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installLanguageText } from "../language-text.js";
import type { FrameLanguage } from "./language.js";

/** The frame installs the language it opened with. Switching language reloads the page and reopens the frame. */
export function frameLanguage(initial: FrameLanguage): void {
  const { language } = initial;
  if (!isFrameUiLanguage(language)) throw new Error("View language is invalid");
  installLanguageText(language.tag, initial.packs, tag => tag === language.tag ? language.intl : undefined);
  document.documentElement.lang = language.html_lang;
  document.documentElement.dir = language.direction;
  document.documentElement.dataset.uiLanguageTag = language.tag;
}

import { DEFAULT_WEB_LOCALE, WORKBENCH_LANGUAGES, type WebLocale } from "./web-locale.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { lastUsedLocale } from "./ui-locale-memory.js";

const NAMES: ReadonlyMap<string, string> = new Map(WORKBENCH_LANGUAGES.languages.map(({ tag, name }) => [tag, name]));

/** The current call's language, or this Home's most recent language when a round did not come from a page. */
export function modelRoundLocale(home: string | undefined): WebLocale {
  return activeLocale() ?? (home ? lastUsedLocale(home) : DEFAULT_WEB_LOCALE);
}

/**
 * The language a round or a direct call replies in, as the Agent Host and the prompt register take it: its tag, for the record, and its own
 * name (`languages.json`). The sentence that says so is one fixed English text (`replyLanguageLine`, horizontal/prompts).
 */
export function replyLanguage(locale: WebLocale): { locale: WebLocale; name: string } {
  const name = NAMES.get(locale);
  return name ? { locale, name } : { locale: DEFAULT_WEB_LOCALE, name: NAMES.get(DEFAULT_WEB_LOCALE)! };
}

import type { UiLanguageCatalog, UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";

/**
 * The platform's own words and languages. The Workbench owns both; the Host provides them once a process loads its text tools (`ui-text-provider.ts`),
 * so what is below the Host's services (error wording, the request's language) reads them without depending on the Workbench.
 */
export interface PlatformText {
  readonly languages: UiLanguageCatalog;
  readonly words: PluginTextReader;
  /** Whether the Host's text tools are installed in this process: a sentence is then said through them. */
  readonly hostTextInstalled: () => boolean;
}

let provided: { readonly text: PlatformText; readonly locales: readonly UiLanguageTag[] } | undefined;

export function providePlatformText(text: PlatformText): void {
  const { languages } = text;
  // The platform's languages, its default first, worked out once: `activeLocale` checks against them on every read.
  const locales = Object.freeze([languages.default, ...languages.languages.map(language => language.tag).filter(tag => tag !== languages.default)]);
  provided = { text, locales };
}

function current() {
  if (!provided) throw new Error("Platform text is not provided: the Host provides it when its text tools load (ui-text-provider)");
  return provided;
}

export function platformText(): PlatformText {
  return current().text;
}

/** The platform's languages, its default first. */
export const platformLocales = (): readonly UiLanguageTag[] => current().locales;
export const defaultPlatformLocale = (): UiLanguageTag => current().text.languages.default;
export const platformLanguage = (tag: UiLanguageTag) => current().text.languages.languages.find(language => language.tag === tag);
export const isPlatformLocale = (value: unknown): value is UiLanguageTag => current().locales.some(tag => tag === value);

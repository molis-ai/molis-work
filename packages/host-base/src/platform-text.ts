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

let provided: PlatformText | undefined;

export function providePlatformText(text: PlatformText): void {
  provided = text;
}

export function platformText(): PlatformText {
  if (!provided) throw new Error("Platform text is not provided: the Host provides it when its text tools load (ui-text-provider)");
  return provided;
}

/** The platform's languages, its default first. */
export const platformLocales = (): readonly UiLanguageTag[] => {
  const { languages } = platformText();
  return [languages.default, ...languages.languages.map(language => language.tag).filter(tag => tag !== languages.default)];
};
export const defaultPlatformLocale = (): UiLanguageTag => platformText().languages.default;
export const platformLanguage = (tag: UiLanguageTag) => platformText().languages.languages.find(language => language.tag === tag);
export const isPlatformLocale = (value: unknown): value is UiLanguageTag => platformLocales().some(tag => tag === value);

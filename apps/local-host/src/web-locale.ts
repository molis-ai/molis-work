import { createWorkbenchLocale, DEFAULT_WEB_LOCALE, WORKBENCH_LANGUAGES, webLanguage, type WebLocale } from "@molis-ai/molis-work-app-workbench";
import { pageLocale } from "@molis-ai/molis-work-host-base";

export { DEFAULT_WEB_LOCALE, LOCALE_COOKIE, WEB_LOCALES, LOCALE_SWITCH_STYLES, type WebLocale, type WebLocalePreference } from "@molis-ai/molis-work-app-workbench";
export { WORKBENCH_LANGUAGES, webLanguage };

/** The Workbench's language helpers, bound to the language of the request under way; the language scope itself is in `@molis-ai/molis-work-host-base`. */
const workbenchLocale = createWorkbenchLocale(() => pageLocale() ?? DEFAULT_WEB_LOCALE);
export const isWebLocale: (value: unknown) => value is WebLocale = workbenchLocale.isWebLocale;
export const { currentLocale, htmlLang, dateTimeLocale, resolveWebLocale, resolveWebLocaleChoice, safeNextPath, localePreference, localeSetCookie, localeSwitchHref, renderLocaleSwitch } = workbenchLocale;

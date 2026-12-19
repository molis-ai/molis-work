import { escapeHtml, preferredHttpLanguages, preferredUiLanguage, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORKBENCH_LANGUAGES } from "./platform-languages.js";

export type WebLocale = UiLanguageTag;
export type WebLocalePreference = WebLocale | "system";


export const LOCALE_COOKIE = "molis_work_locale";

export const DEFAULT_WEB_LOCALE = WORKBENCH_LANGUAGES.default;
export const WEB_LOCALES = Object.freeze([DEFAULT_WEB_LOCALE, ...WORKBENCH_LANGUAGES.languages.map(language => language.tag).filter(tag => tag !== DEFAULT_WEB_LOCALE)]);

export function isWebLocale(value: unknown): value is WebLocale {
  return WEB_LOCALES.some(tag => tag === value);
}

export const webLanguage = (tag: WebLocale) => WORKBENCH_LANGUAGES.languages.find(language => language.tag === tag);


export const LOCALE_SWITCH_STYLES = `
  .locale-switch { height: 28px; margin-right: 10px; padding: 2px; gap: 2px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); display: inline-flex; align-items: center; flex: 0 0 auto; white-space: nowrap; max-width: 100%; }
  .locale-switch a { min-width: 36px; height: 24px; padding: 0 8px; border-radius: 3px; display: grid; place-items: center; flex: 0 0 auto; white-space: nowrap; color: var(--muted); font-size: 12px; font-weight: 400; text-decoration: none; }
  .locale-switch a:hover { color: var(--ink); background: var(--nav-hover); }
  .locale-switch a[aria-current=true] { color: var(--ink); background: var(--nav-active); }
  @media (max-width: 760px) {
    .locale-switch { margin-right: 6px; }
    .locale-switch a { min-width: 0; padding: 0 6px; font-size: 11px; }
  }
  @media (max-width: 420px) {
    .locale-switch { margin-right: 4px; }
    .locale-switch a { padding: 0 5px; }
  }
`;

/** Platform-independent locale behavior; the Host supplies request-local state. */
export function createWorkbenchLocale(currentLocale: () => WebLocale) {

function htmlLang(locale: WebLocale = currentLocale()): string {
  return (webLanguage(locale) ?? webLanguage(DEFAULT_WEB_LOCALE)!).html_lang;
}

function dateTimeLocale(locale: WebLocale = currentLocale()): string {
  return (webLanguage(locale) ?? webLanguage(DEFAULT_WEB_LOCALE)!).intl;
}



function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [rawName, ...rest] = part.split("=");
    if (rawName?.trim() !== name) continue;
    return rest.join("=").trim();
  }
  return undefined;
}

function resolveWebLocaleChoice(
  cookieHeader?: string | string[] | null,
  acceptLanguage?: string | string[] | null,
): { tag: WebLocale; source: "explicit" | "system" | "default" } {
  const cookie = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
  const fromCookie = cookieValue(cookie ?? undefined, LOCALE_COOKIE);
  if (isWebLocale(fromCookie)) return { tag: fromCookie, source: "explicit" };

  const accept = Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage;
  const match = preferredUiLanguage(WORKBENCH_LANGUAGES, preferredHttpLanguages(accept));
  return match ? { tag: match.tag, source: "system" } : { tag: DEFAULT_WEB_LOCALE, source: "default" };
}

const resolveWebLocale = (...args: Parameters<typeof resolveWebLocaleChoice>): WebLocale => resolveWebLocaleChoice(...args).tag;

/**
 * Where a language switch lands: a path of this site, else `/`. The refusals read the decoded form, so an encoded `//`, backslash or
 * line break is refused too; what is returned keeps the address's own encoding and is always a legal `location` header.
 */
function safeNextPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const value = raw.trim();
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.includes("\\") || /[\r\n]/.test(decoded)) return "/";
    // A path encoded as a whole (`%2Fprojects%2F`) is read decoded; one already starting with `/` keeps its escapes (`%26`, `%23`).
    return (value.startsWith("/") ? value : decoded).replace(/[^\x21-\x7e]+/gu, encodeURIComponent);
  } catch {
    return "/";
  }
}

function localePreference(cookieHeader?: string | null): WebLocalePreference {
  const preferred = cookieValue(cookieHeader ?? undefined, LOCALE_COOKIE);
  return isWebLocale(preferred) ? preferred : "system";
}

function localeSetCookie(locale: WebLocalePreference): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

function localeSwitchHref(locale: WebLocalePreference, nextPath: string): string {
  return `/locale?lang=${locale}&next=${encodeURIComponent(safeNextPath(nextPath))}`;
}

function renderLocaleSwitch(nextPath: string): string {
  const locale = currentLocale();
  return `<nav class="locale-switch" aria-label="${escapeHtml(uiText.text("workbench.i18n.language"))}">
    ${WORKBENCH_LANGUAGES.languages.map(language => `<a href="${localeSwitchHref(language.tag, nextPath)}" hreflang="${language.html_lang}" lang="${language.html_lang}" data-ui-language="${language.tag}"${locale === language.tag ? ' aria-current="true"' : ""}>${escapeHtml(language.name)}</a>`).join("")}
  </nav>`;
}

  return { currentLocale, isWebLocale, htmlLang, dateTimeLocale, resolveWebLocale, resolveWebLocaleChoice, safeNextPath, localePreference, localeSetCookie, localeSwitchHref, renderLocaleSwitch };
}

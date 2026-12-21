import { createAppearanceOwner, type AppearanceOwner } from "@molis-ai/molis-work-service-appearance";
import { hostLog, repeatingFailure, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { resolveConfiguredHome } from "./product-home.js";
import { isWebLocale, DEFAULT_WEB_LOCALE, type WebLocale } from "./web-locale.js";
import { dropHomeTable, homeSlot, homeTable } from "./home-tables.js";

export { UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";

const readFailures = repeatingFailure("ui_locale", "read_failed");
const writeFailures = repeatingFailure("ui_locale", "write_failed");
const owners = homeSlot("appearance", (home: string) => createAppearanceOwner<WebLocale>(home, {
  locale: { defaultLocale: DEFAULT_WEB_LOCALE, isSupported: isWebLocale, readFailed: readFailures.failed,
    writeFailed: writeFailures.failed, writeSucceeded: writeFailures.worked },
  listenerFailed: error => hostLog.warn("appearance", "listener_failed", error),
}), { release: owner => owner.close() });

/** The composition root and its transports share one owner for the canonical Home. */
export const appearanceForHome = (homeDirectory: string): AppearanceOwner<WebLocale> => homeTable(resolveConfiguredHome(homeDirectory), owners);

/** The caller supplies the canonical Home bound at startup, even if it has since moved. */
export function closeHomeAppearance(home: string | undefined): void {
  if (!home) return;
  dropHomeTable(home, owners);
}

/** The narrow Home-language entry also used by golden replay and Host diagnostics. */
export const readUiLocale = (home: string): WebLocale | null => appearanceForHome(home).locale.read();
export const lastUsedLocale = (home: string): WebLocale => appearanceForHome(home).locale.lastUsed();
export const rememberUiLocale = (home: string, locale: unknown): void => appearanceForHome(home).locale.remember(locale);

/** One new background operation reads this Home's preference once, independent of any initiating page. */
export function runBackgroundWorkIn<T>(home: string, operation: (locale: WebLocale) => T): T {
  const locale = lastUsedLocale(home);
  return runBackgroundWork(locale, () => operation(locale));
}

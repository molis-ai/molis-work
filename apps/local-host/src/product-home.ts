import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { activeLocale, hostLog, provideHostProcess, repeatingFailure, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { createAppearanceOwner, type AppearanceOwner } from "@molis-ai/molis-work-service-appearance";
import { resolveHomeDirectory, resolveMolisWorkHome, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { packagedDesktopHome } from "./active-release-profile.js";
import { dropHomeTable, homeSlot, homeTable } from "./home-tables.js";
import { releaseApplication } from "./release-profile.js";
import { DEFAULT_WEB_LOCALE, isWebLocale, WORKBENCH_LANGUAGES, type WebLocale } from "./web-locale.js";

export { UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";

/**
 * An explicit Home, otherwise the product Home, as its real path. Every place a Home enters (`--home`, the Host, an installer or
 * maintenance service) asks here, so the path handed down is the one the snapshot and purge compare store paths with (S-11).
 */
export function resolveConfiguredHome(homeDirectory?: string): string {
  if (homeDirectory !== undefined) return resolveHomeDirectory(homeDirectory);
  const scoped = scopedMolisWorkHome();
  if (scoped) return scoped;
  const packaged = packagedDesktopHome();
  return packaged ? resolveHomeDirectory(join(homedir(), packaged)) : resolveMolisWorkHome();
}

// What sits below the Host (computer use, reading materials) reads which application this is, the Home it serves and where its native helpers lie
// through this.
provideHostProcess({
  applicationIdentifier: releaseApplication.identifier,
  configuredHome: () => resolveConfiguredHome(),
  nativeDirectory: () => resolve(dirname(fileURLToPath(import.meta.resolve("@molis-ai/molis-work-app-local-host"))), "../native"),
});

export const ACCOUNT_SPACES_DIRECTORY = "spaces";
export const TEAM_REPLICAS_DIRECTORY = "teams";

/** The launcher and account router share this layout, even before a space has any data or metadata. */
export function installationDataRoot(homeDirectory: string): string {
  const home = resolveHomeDirectory(homeDirectory);
  const spaces = dirname(home);
  const teams = dirname(spaces);
  if (basename(teams) === TEAM_REPLICAS_DIRECTORY && [home, spaces].every(directory => /^space_[a-f0-9]{64}$/u.test(basename(directory)))) {
    return dirname(teams);
  }
  return basename(spaces) === ACCOUNT_SPACES_DIRECTORY ? dirname(spaces) : home;
}

/** Where a Home keeps its keys, tokens and sign-ins (C-02): a snapshot leaves them out, and AI work cannot read them. */
export const HOME_CREDENTIAL_PATHS = ["agent-runtime/storage.key", "security/secrets.key", "config/native-session-token", "config/web-control-token",
  "config/casebook.json", "browser/profile"] as const;

/**
 * The folders holding them in every Home of this installation, wherever in it this one lies: each account's and team's Home has its own,
 * and any of them opens the local service. The folder rather than the file, as a new token is first written beside the old one.
 */
export function installationCredentialFolders(homeDirectory: string): string[] {
  const root = installationDataRoot(homeDirectory);
  // No such folder means no such Homes. One that cannot be read may hold some, so the command or file operation asking is refused.
  const below = (directory: string) => {
    try { return readdirSync(directory).map(name => join(directory, name)); }
    catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return []; throw error; }
  };
  const homes = [root, ...below(join(root, ACCOUNT_SPACES_DIRECTORY)), ...below(join(root, TEAM_REPLICAS_DIRECTORY)).flatMap(below)];
  const folders = new Set(HOME_CREDENTIAL_PATHS.map(path => path === "browser/profile" ? path : dirname(path)));
  return homes.flatMap(home => [...folders].map(folder => join(home, folder)));
}

const readFailures = repeatingFailure("ui_locale", "read_failed");
const writeFailures = repeatingFailure("ui_locale", "write_failed");
const owners = homeSlot("appearance", (home: string) => createAppearanceOwner<WebLocale>(home, {
  locale: {
    defaultLocale: DEFAULT_WEB_LOCALE,
    isSupported: isWebLocale,
    readFailed: readFailures.failed,
    writeFailed: writeFailures.failed,
    writeSucceeded: writeFailures.worked,
  },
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

const LOCALE_NAMES: ReadonlyMap<string, string> = new Map(WORKBENCH_LANGUAGES.languages.map(({ tag, name }) => [tag, name]));

/** The current call's language, or this Home's most recent language when a round did not come from a page. */
export function modelRoundLocale(home: string | undefined): WebLocale {
  return activeLocale() ?? (home ? lastUsedLocale(home) : DEFAULT_WEB_LOCALE);
}

/**
 * The language a round or a direct call replies in, as the Agent Host and the prompt register take it: its tag, for the record, and its own
 * name (`languages.json`). The sentence that says so is one fixed English text (`replyLanguageLine`, horizontal/prompts).
 */
export function replyLanguage(locale: WebLocale): { locale: WebLocale; name: string } {
  const name = LOCALE_NAMES.get(locale);
  return name ? { locale, name } : { locale: DEFAULT_WEB_LOCALE, name: LOCALE_NAMES.get(DEFAULT_WEB_LOCALE)! };
}

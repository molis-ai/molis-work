import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cliText, dispatchCli, type CliCommandPorts, cliFlagValue, resolveEnvCliLocale, withCliText, type CliTextFn } from "@molis-ai/molis-work-app-cli";
import { UI_LOCALE_FILE, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { resolveConfiguredHome } from "./product-home.js";
import { workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";
import { DEFAULT_WEB_LOCALE, WEB_LOCALES, isWebLocale, type WebLocale } from "./web-locale.js";
import { runLocalInstallCli, runLocalServiceCli } from "./cli-install-service.js";
import { runLocalUninstallCli } from "./cli-project-maintenance.js";
import { runV1CliScoped, type V1CliOptions } from "./cli-project.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { runHomeCommand } from "./cli-home.js";
import type { WorkAssetRestoreWarning } from "./work-assets.js";

/** Read the saved Home language without creating a Home or a watcher. An inaccessible file falls back to the default. */
function readHomeCliLocale(homeDirectory: string | undefined, args: readonly string[]): WebLocale | null {
  const flagHome = cliFlagValue([...args], "--home");
  const candidate = homeDirectory
    ?? (flagHome && !flagHome.startsWith("--") ? flagHome : undefined)
    ?? process.env.MOLIS_WORK_HOME
    ?? (process.env.MOLIS_WORK_TEST ? undefined : (() => { try { return resolveConfiguredHome(); } catch { return undefined; } })());
  if (!candidate) return null;
  try {
    const raw = readFileSync(join(candidate, UI_LOCALE_RELATIVE_PATH), "utf8");
    const { locale } = UI_LOCALE_FILE.parse(JSON.parse(raw));
    return isWebLocale(locale) ? locale : null;
  } catch {
    return null;
  }
}

function resolveLocalCliLocale(homeDirectory: string | undefined, args: readonly string[] = []): WebLocale {
  const envLocale = resolveEnvCliLocale(WEB_LOCALES);
  if (isWebLocale(envLocale)) return envLocale;
  return readHomeCliLocale(homeDirectory, args) ?? DEFAULT_WEB_LOCALE;
}

function createLocalCliText(locale: WebLocale): CliTextFn {
  const reader = workbenchDisplayReader(locale);
  const { owner } = workbenchPlatformText;
  return (key, values) => {
    const args = values ? textArgs(values) : undefined;
    return reader.text({ owner, key, ...(args?.length ? { args } : {}) });
  };
}

function runWithLocalCliLocale<T>(homeDirectory: string | undefined, args: readonly string[], run: (locale: WebLocale) => T): T {
  const locale = resolveLocalCliLocale(homeDirectory, args);
  return withCliText(createLocalCliText(locale), () => run(locale));
}

/**
 * A work-assets restore, or a read of one, as the command line prints it: its warnings in the words of the destination Home's language (the
 * language the environment or that Home names), resolved only here, at the last boundary (decision 97).
 */
export function workAssetsForCli<R extends { readonly warnings: readonly WorkAssetRestoreWarning[] }>(destination: string, run: () => Promise<R>): Promise<Omit<R, "warnings"> & { warnings: string[] }> {
  return runWithLocalCliLocale(destination, [], async () => {
    const result = await run();
    return { ...result, warnings: result.warnings.map(warning => cliText(warning.key, warning.args)) };
  });
}

export function runV1Cli(args: string[], options: V1CliOptions = {}): Promise<number> {
  return runWithLocalCliLocale(options.homeDirectory, args, () => runV1CliScoped(args, options));
}

export function runLocalHomeCli(args: string[]): Promise<number> {
  return runWithLocalCliLocale(undefined, args, () => runHomeCommand(args));
}

export interface LocalCliOptions {
  defaultSourceDirectory(): string;
  withCatalog: LocalWebCatalogRunner;
  runPlugin: CliCommandPorts["plugin"];
}

/** dispatchCli prints a caught error as is. Resolve the words only at this last boundary. */
function cliResult(result: Promise<number>): Promise<number> {
  return result.catch((error: unknown) => {
    if (!(error instanceof ActionError) || !error.text_key) throw error;
    console.error(cliText("workbench.cli.error-prefix", { message: cliText(error.text_key, error.text_args) }));
    return 1;
  });
}

export function runLocalCli(args: string[], options: LocalCliOptions): Promise<number> {
  return runWithLocalCliLocale(undefined, args, () => dispatchCli(args, {
    home: homeArgs => cliResult(runHomeCommand(homeArgs)),
    plugin: options.runPlugin,
    install: installArgs => cliResult(runLocalInstallCli(installArgs, options.defaultSourceDirectory)),
    service: serviceArgs => cliResult(runLocalServiceCli(serviceArgs)),
    uninstall: uninstallArgs => runLocalUninstallCli(uninstallArgs, options.withCatalog),
    v1: projectArgs => cliResult(runV1CliScoped(projectArgs, {})),
  }));
}

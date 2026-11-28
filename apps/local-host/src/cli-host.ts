import { dispatchCli, type CliCommandPorts } from "@molis-ai/molis-work-app-cli";
import { runWithLocalCliLocale } from "./cli-locale.js";
import { runLocalInstallCli, runLocalServiceCli } from "./cli-install-service.js";
import { runLocalDemoCli, runLocalUninstallCli } from "./cli-project-maintenance.js";
import { runV1Cli } from "./cli-project.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { runLocalHomeCli } from "./cli-home.js";
import type { HomeRestoreCatalogInspector } from "./home-restore-contract.js";

export interface LocalCliOptions {
  defaultSourceDirectory(): string;
  withCatalog: LocalWebCatalogRunner;
  runPlugin: CliCommandPorts["plugin"];
  inspectCatalog?: HomeRestoreCatalogInspector;
}

export function runLocalCli(args: string[], options: LocalCliOptions): Promise<number> {
  return runWithLocalCliLocale(undefined, args, () => dispatchCli(args, {
    home: homeArgs => runLocalHomeCli(homeArgs, options.inspectCatalog),
    plugin: options.runPlugin,
    install: installArgs => runLocalInstallCli(installArgs, options.defaultSourceDirectory),
    service: runLocalServiceCli,
    demo: demoArgs => runLocalDemoCli(demoArgs, options.withCatalog),
    uninstall: uninstallArgs => runLocalUninstallCli(uninstallArgs, options.withCatalog),
    v1: runV1Cli,
  }));
}

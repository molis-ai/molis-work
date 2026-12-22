import { installMolisWorkHome, prepareDesktopHome } from "./home.js";
import type { MolisWorkHomeInstallOptions, MolisWorkHomeInstallResult } from "./home-contract.js";
import type { InstallerHost } from "./installer-host.js";
import { RuntimeIntegrationService } from "./runtime-integration.js";
import type { RuntimeIntegrationServiceOptions } from "./runtime-integration-contract.js";
import { createMolisWorkRuntimePayload, type MolisWorkRuntimePayloadOptions } from "./runtime-payload.js";
import { MolisWorkUninstallService } from "./uninstall.js";
import type { MolisWorkUninstallServiceOptions } from "./uninstall-files.js";
import { MolisWorkWebServiceManager } from "./web-service.js";
import type { MolisWorkWebServiceManagerOptions } from "./web-service-platform.js";

/** Everything that puts Molis Work on this machine, connects it, keeps its web entry running and takes it off again. */
export interface Installer {
  /** Installs or refreshes the program in a Home. */
  installHome(options: MolisWorkHomeInstallOptions): Promise<MolisWorkHomeInstallResult>;
  /** Sets up a new Home the desktop app is about to open, whose program came with the app. */
  prepareDesktopHome(home: string): Promise<void>;
  /** The connections of the coding tools on this machine to one Home. */
  runtimeIntegrations(options?: RuntimeIntegrationServiceOptions): RuntimeIntegrationService;
  /** The background service that keeps one Home's web entry running. */
  webService(options?: MolisWorkWebServiceManagerOptions): MolisWorkWebServiceManager;
  uninstall(options: MolisWorkUninstallServiceOptions): MolisWorkUninstallService;
  /** The self-contained program the desktop app carries. */
  runtimePayload(options: MolisWorkRuntimePayloadOptions): Promise<{ directory: string; version: string }>;
}

export function createInstaller(host: InstallerHost): Installer {
  return Object.freeze<Installer>({
    installHome: options => installMolisWorkHome(host, options),
    prepareDesktopHome: home => prepareDesktopHome(host, home),
    runtimeIntegrations: options => new RuntimeIntegrationService(host, options),
    webService: options => new MolisWorkWebServiceManager(host, options),
    uninstall: options => new MolisWorkUninstallService(host, options),
    runtimePayload: options => createMolisWorkRuntimePayload(host, options),
  });
}

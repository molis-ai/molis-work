import { createLocalWebCoreFactory, createLocalWebServerFactory, TERMINAL_RUNTIMES, terminalRuntimeRecipe } from "@molis-ai/molis-work-app-local-host";
import { localSearchPath, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "./project-catalog.js";
import { desktopWorkbenchRendererPorts } from "./shell.js";
import { isDesktopShellRequest, NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "./shell.js";

async function desktopRuntimeAvailability(): Promise<Record<string, boolean>> {
  const searchPath = await localSearchPath();
  return Object.fromEntries(TERMINAL_RUNTIMES.map(runtime => [runtime, resolveLocalExecutable(terminalRuntimeRecipe(runtime).command, searchPath) !== null]));
}

function desktopWebPlatform(assets: { ptyClientFilePath(): string }) {
  return {
    withCatalog: withMolisWorkProjectCatalog,
    openCatalog: openMolisWorkProjectCatalog,
    desktopRenderer: desktopWorkbenchRendererPorts,
    cliAvailability: desktopRuntimeAvailability,
    isDesktopShellRequest, nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT,
    ptyClientFilePath: assets.ptyClientFilePath,
  };
}

export function createDesktopWebHost(assets: { ptyClientFilePath(): string }) {
  return createLocalWebServerFactory(desktopWebPlatform(assets));
}

/** One already selected Home. The installation entrypoint above owns account selection and switching. */
export function createDesktopWebCore(assets: { ptyClientFilePath(): string }) {
  return createLocalWebCoreFactory(desktopWebPlatform(assets));
}

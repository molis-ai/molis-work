import { createLocalWebCoreFactory, createLocalWebServerFactory, singleHomeWebServer, type SpaceWebSurface, type WebServerOptions } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "./host-adapters.js";
import { desktopWorkbenchRendererPorts, NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "./shell.js";

function desktopWebPlatform(assets: { ptyClientFilePath(): string }) {
  return {
    withCatalog: withMolisWorkProjectCatalog,
    openCatalog: openMolisWorkProjectCatalog,
    desktopRenderer: desktopWorkbenchRendererPorts,
    nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT,
    ptyClientFilePath: assets.ptyClientFilePath,
  };
}

export function createDesktopWebHost(assets: { ptyClientFilePath(): string }) {
  return createLocalWebServerFactory(desktopWebPlatform(assets));
}

/** One Home's web core, driven by a listener that hands it requests and upgrades (`createSpaceWebServer`, `singleHomeWebServer`). */
export function createDesktopHomeCore(assets: { ptyClientFilePath(): string }): (options?: WebServerOptions) => SpaceWebSurface {
  return createLocalWebCoreFactory(desktopWebPlatform(assets));
}

/** One already selected Home on a listener of its own (tests, scripts). The installation entrypoint above owns account selection and switching. */
export function createDesktopWebCore(assets: { ptyClientFilePath(): string }) {
  const createCore = createDesktopHomeCore(assets);
  return (options: WebServerOptions = {}) => singleHomeWebServer(options, createCore);
}

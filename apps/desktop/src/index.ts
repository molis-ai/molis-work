/** Molis Work Desktop product shell and native bridge public entrypoint. */
export * from "./shell.js";

export {
  createDesktopUninstallService,
  MolisWorkServer,
  openMolisWorkProjectCatalog,
  withMolisWorkProjectCatalog,
} from "./host-adapters.js";
export { createDesktopHomeCore, createDesktopWebHost, createDesktopWebCore } from "./web-host.js";
export { runServer, type ServerCompositionPorts } from "./server.js";

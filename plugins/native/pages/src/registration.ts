import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createPagesPlugin, pagesManifest, PAGES_STYLES, pagesUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: pagesManifest,
  create: createPagesPlugin,
  package_name: "@molis-ai/molis-work-plugin-pages",
  factory_export: "createPagesPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 9,
  contributions: [pagesUiContribution],
  stylesheet: PAGES_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

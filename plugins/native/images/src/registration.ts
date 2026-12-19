import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { imagesManifest, imagesUiContribution, IMAGES_STYLES, createImagesPlugin } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: imagesManifest,
  create: createImagesPlugin,
  package_name: "@molis-ai/molis-work-plugin-images",
  factory_export: "createImagesPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 2,
  contributions: [imagesUiContribution],
  stylesheet: IMAGES_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

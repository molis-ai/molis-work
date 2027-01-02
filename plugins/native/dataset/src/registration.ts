import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createDatasetPlugin, datasetManifest } from "./index.js";
import { DATASET_STYLES, datasetUiContribution } from "./ui.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: datasetManifest,
  create: createDatasetPlugin,
  package_name: "@molis-ai/molis-work-plugin-dataset",
  factory_export: "createDatasetPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 11,
  contributions: [datasetUiContribution],
  stylesheet: DATASET_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

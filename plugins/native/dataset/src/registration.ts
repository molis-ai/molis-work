import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createDatasetPlugin, datasetManifest, DATASET_CLIENT_FACTORY_SCRIPT, DATASET_STYLES, datasetUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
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
  clientFactory: DATASET_CLIENT_FACTORY_SCRIPT,
};

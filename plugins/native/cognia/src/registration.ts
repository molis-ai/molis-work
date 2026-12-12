import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { cogniaManifest, COGNIA_CLIENT_FACTORY_SCRIPT, COGNIA_STYLES, cogniaUiContribution, createCogniaPlugin } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: cogniaManifest,
  create: createCogniaPlugin,
  package_name: "@molis-ai/molis-work-plugin-cognia",
  factory_export: "createCogniaPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 0,
  contributions: [cogniaUiContribution],
  stylesheet: COGNIA_STYLES,
  clientFactory: COGNIA_CLIENT_FACTORY_SCRIPT,
};

import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createPptPlugin, pptManifest, PPT_CLIENT_FACTORY_SCRIPT, PPT_STYLES, pptUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: pptManifest,
  create: createPptPlugin,
  package_name: "@molis-ai/molis-work-plugin-ppt",
  factory_export: "createPptPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 12,
  contributions: [pptUiContribution],
  stylesheet: PPT_STYLES,
  clientFactory: PPT_CLIENT_FACTORY_SCRIPT,
};

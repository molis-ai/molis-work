import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createFormPlugin, formManifest, FORM_CLIENT_FACTORY_SCRIPT, FORM_STYLES, formUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: formManifest,
  create: createFormPlugin,
  package_name: "@molis-ai/molis-work-plugin-form",
  factory_export: "createFormPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 10,
  contributions: [formUiContribution],
  stylesheet: FORM_STYLES,
  clientFactory: FORM_CLIENT_FACTORY_SCRIPT,
};

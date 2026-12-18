import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createCodingPlugin, CODING_STYLES, codingManifest, codingSettingsContribution, codingUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: codingManifest,
  create: createCodingPlugin,
  package_name: "@molis-ai/molis-work-plugin-coding",
  factory_export: "createCodingPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 20,
  contributions: [codingUiContribution, codingSettingsContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
  clientMounts: "surfaces",
  stylesheet: CODING_STYLES,
};

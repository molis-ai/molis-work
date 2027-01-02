import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createFormPlugin, formManifest } from "./index.js";
import { FORM_STYLES, formUiContribution } from "./ui.js";

/** Build input for this package. The application loads its installed files. */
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
  clientFactory: new URL("./client.mjs", import.meta.url),
};

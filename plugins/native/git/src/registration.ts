import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createGitPlugin, GIT_STYLES, gitManifest, gitUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: gitManifest,
  create: createGitPlugin,
  package_name: "@molis-ai/molis-work-plugin-git",
  factory_export: "createGitPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 22,
  contributions: [gitUiContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
  stylesheet: GIT_STYLES,
};

import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { issuesManifest, issuesUiContribution, createIssuesPlugin } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: issuesManifest,
  create: createIssuesPlugin,
  package_name: "@molis-ai/molis-work-plugin-issues",
  factory_export: "createIssuesPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 5,
  contributions: [issuesUiContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
};

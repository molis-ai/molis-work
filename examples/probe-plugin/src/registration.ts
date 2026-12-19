import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { probeManifest } from "./manifest.js";
import { createProbePlugin, page } from "./plugin.js";
import { PROBE_STYLES } from "./styles.js";

/** Build input when the comparison test copies this package into its temporary workspace. */
export const registration: PluginRegistration = {
  manifest: probeManifest,
  create: createProbePlugin,
  package_name: "@molis-ai/molis-work-plugin-probe",
  factory_export: "createProbePlugin",
};

/** This plugin's own workbench entry: its stage contributions, page client and the page's stylesheet. */
export const workbench: PluginWorkbenchRegistration = {
  order: 900,
  contributions: [page],
  stylesheet: PROBE_STYLES,
  clientFactory: new URL("./client.js", import.meta.url),
};

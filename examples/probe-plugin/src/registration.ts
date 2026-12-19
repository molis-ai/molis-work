import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { probeManifest } from "./manifest.js";
import { createProbePlugin, page } from "./plugin.js";
import { PROBE_STYLES } from "./styles.js";

/**
 * The probe's catalog entry, read by `node scripts/generate-plugin-registry.mjs` once its test copies the package into
 * plugins/native/probe in a copy of the repository. It ships in no build.
 */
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

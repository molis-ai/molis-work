import type { PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { packageAuthor, codeBundle } from "./code-package.js";

// What the two halves of S-package-install-sheet share (tests/security-invariants-package-install-sheet.test.ts for the Host's route,
// its .e2e twin for the shell's sheet): one signed package asking for a site.

export const SHEET_PLUGIN_ID = "84410a05-5a5c-4e11-99cf-0add96ee4dc8";
export const SHEET_KEY_VALUE = "fixture-key-value-for-install-sheet";

/** The notes package asking for a site, which its Manifest declares for the whole plugin (S-93) and the sheet lists with the rest. */
export const sheetPackage = (publisher = packageAuthor(), version = "1.0.0", more: (manifest: PluginManifest) => void = () => undefined): PluginPackageBundle =>
  codeBundle(publisher, (_files, manifest) => {
    manifest.permissions = [...manifest.permissions, { permission: "network:api.example.test", reason: "Read the calendar" }];
    more(manifest);
  }, { pluginId: SHEET_PLUGIN_ID, version });

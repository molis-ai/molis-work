import { readFileSync } from "node:fs";
import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createShelfSyncContent, openShelfReplica } from "../index.js";
import { SHELF_PLUGIN_ID, shelfManifest } from "./manifest.js";
import { shelfSettingsUiContribution } from "./settings-ui.js";
import { SHELF_STYLES } from "./styles.js";
import { shelfUiContribution } from "./ui.js";

export { SHELF_PLUGIN_ID, shelfManifest };

/**
 * Shelf's page client, as the workbench mounts it: a factory `(host) => …`, bundled from `src/surface/browser/factory.ts`
 * into `dist/surface/shelf-client.js` when the package builds.
 */
export const SHELF_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("./shelf-client.js", import.meta.url), "utf8").trim();

/** The same owner document as normal Shelf actions. Discovery neither seeds a sample nor probes a runtime. */
export const shelfSyncDocument = {
  content: createShelfSyncContent,
  open: openShelfReplica,
};

/** Shelf as the platform hosts it (44B, decision 66; 113-4): always present in the side panel, never installed or switched off. */
export const shelfSurface: HostSurfaceRegistration = {
  syncDocuments: { copies: shelfSyncDocument },
  manifest: shelfManifest,
  workbench: {
    order: 8,
    contributions: [shelfUiContribution, shelfSettingsUiContribution],
    stylesheet: SHELF_STYLES,
    platformClient: SHELF_CLIENT_FACTORY_SCRIPT,
  },
};

import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { SHELF_PROJECT_PLUGIN_ID, shelfManifest } from "./manifest.js";
import { shelfSyncDocument } from "./sync.js";
import { shelfUiContribution } from "./ui.js";
import { shelfSettingsUiContribution } from "./settings-ui.js";
import { SHELF_STYLES } from "./styles.js";
import { SHELF_CLIENT_FACTORY_SCRIPT } from "./client.js";
import { SHELF_SETTINGS_CLIENT_SCRIPT } from "./settings-client.js";
import { shelfBoardSpecimens } from "./board-specimens.js";

/**
 * Shelf as the platform hosts it (44B, decision 66; 113-4): a platform part the Host mounts itself (`ShelfPart` in apps/local-host, from
 * `createShelfPart`), listed with the platform's own surfaces (apps/local-host/src/host-surfaces.ts and apps/workbench/src/host-surfaces.ts),
 * never in the plugin catalog. No install a person makes, no switch to turn it off, nothing to add to or remove from a project: the side
 * panel always has it. The sample goes on a new shelf once, in its own `start`: reading the shelf writes nothing.
 */
export const shelfSurface: HostSurfaceRegistration = {
  sync: { copies: shelfSyncDocument },
  project_plugin_id: SHELF_PROJECT_PLUGIN_ID,
  manifest: shelfManifest,
  workbench: {
    order: 8,
    contributions: [shelfUiContribution, shelfSettingsUiContribution],
    stylesheet: SHELF_STYLES,
    frameStyleFeatures: ["settings-document"],
    clientFactory: SHELF_CLIENT_FACTORY_SCRIPT,
    settingsClient: SHELF_SETTINGS_CLIENT_SCRIPT,
    specimens: shelfBoardSpecimens,
  },
};

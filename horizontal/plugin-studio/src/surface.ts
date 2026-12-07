import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { builderManifest, builderUiContribution, AGENT_STUDIO_STYLES, AGENT_STUDIO_CLIENT_FACTORY_SCRIPT } from "./index.js";

/**
 * The studio as the platform draws it (47-1 C, user 2026-11-22): not a plugin, so not in the plugin catalog, Settings › 插件, the market
 * or a project's plugins. The shell gives it its button beside the market; its stage is framed like any page.
 */
export const studioSurface: HostSurfaceRegistration = {
  project_plugin_id: "plugin-builder",
  manifest: builderManifest,
  workbench: {
    order: 1,
    contributions: [builderUiContribution],
    stylesheet: AGENT_STUDIO_STYLES,
    stylesheetPrefixes: ["as-", "pb-"],
    clientFactory: AGENT_STUDIO_CLIENT_FACTORY_SCRIPT,
  },
};

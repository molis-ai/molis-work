import type { PluginUnreadable } from "@molis-ai/molis-work-contracts/platform/plugin-trust";

/** Why a plugin does not open whose package cannot be read, and what to do about it: what its own page says and what its row in the settings says are one. */
export const UNREADABLE_PACKAGE = {
  application: "workbench.installed.error.reinstall-app", studio: "workbench.unavailable-plugin-stage.package-in-studio", package: "workbench.unavailable-plugin-stage.package-damaged",
} as const satisfies Record<PluginUnreadable, string>;

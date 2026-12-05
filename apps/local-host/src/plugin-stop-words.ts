import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginPlatform } from "./plugin-platform.js";

/**
 * Why a plugin of a project is not running, in the platform's own words for the current language: never the message its start threw, which
 * may be the plugin's own words or the Runtime's in one language. A quarantined installation and a failed start each say what brings it back
 * (the page's restart controls); a plugin held back by what it needs says so. Anything else is said by the caller's own words.
 */
export function pluginStopReason(platform: PluginPlatform, pluginId: string): string | null {
  const state = platform.supervisor.state(pluginId);
  if (!state) return null;
  if (state.status === "blocked") return uiText.text("workbench.project-plugin-stages.blocked");
  if (state.status !== "failed" || state.code === "plugin.revoked") return null;
  let quarantined = false;
  try { quarantined = state.install_id !== null && platform.installRecords.get(state.install_id)?.state === "quarantined"; } catch { /* no record: a failed start */ }
  return uiText.text(quarantined ? "workbench.project-plugin-stages.quarantined" : "workbench.project-plugin-stages.start-failed");
}

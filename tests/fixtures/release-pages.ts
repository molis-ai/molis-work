import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PREINSTALLED_LIST, preinstalledFile } from "../../apps/local-host/dist/preinstalled-packages.js";

/** Read the exact bytes the release ships, including build-time CSS processing. */
export function releasePage(pluginId: string) {
  const entry = PREINSTALLED_LIST.find(item => item.plugin_uuid === pluginId);
  if (!entry) throw new Error("No released page for " + pluginId);
  return {
    client: preinstalledFile(entry, PLUGIN_PACKAGE_FILES.client)?.toString("utf8") ?? null,
    style: preinstalledFile(entry, PLUGIN_PACKAGE_FILES.style)?.toString("utf8") ?? null,
  };
}

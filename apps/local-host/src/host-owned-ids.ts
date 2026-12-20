import type { PluginOwners } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_PLUGIN_IDS } from "./host-plugin-ids.js";
import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";

/** The ids the Host's build owns: the part of `HOST_CODE_OWNERS` a check of one installation's identity needs (S-75, S-34). */
export const HOST_OWNED_IDS: Pick<PluginOwners, "ids" | "preinstalled"> = { ids: HOST_PLUGIN_IDS, preinstalled: PREINSTALLED_PACKAGES };

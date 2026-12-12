import { PLATFORM_PLUGIN_REGISTRATIONS } from "../../apps/local-host/dist/plugin-registry.generated.js";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";

/** Resolve a fixture package to the UUID its Manifest declares. */
const packages = new Map(PLATFORM_PLUGIN_REGISTRATIONS.map(({ package_name, manifest }) => [package_name, manifest.plugin_uuid]));
export const SHELF_PLUGIN_ID = shelfSurface.manifest.plugin_uuid;
export const BUILDER_PLUGIN_ID = studioSurface.manifest.plugin_uuid;

export function builtinPluginUuid(name: string): string {
  const uuid = packages.get("@molis-ai/molis-work-plugin-" + name);
  if (!uuid) throw new Error(`Unknown fixture package ${name}`);
  return uuid;
}

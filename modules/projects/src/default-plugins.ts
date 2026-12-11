import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";

export interface DefaultProjectPluginCatalogEntry {
  readonly manifest: { readonly plugin_uuid: string };
}

/** Release-profile defaults (Q5), restricted to installed UUIDs and kept in profile order. */
export function defaultInitialProjectPluginIds(
  catalog: readonly DefaultProjectPluginCatalogEntry[],
  uuids: readonly string[],
): ProjectPluginId[] {
  const installed = new Set(catalog.map(entry => entry.manifest.plugin_uuid));
  return [...new Set(uuids)].filter(uuid => installed.has(uuid));
}

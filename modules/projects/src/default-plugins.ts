import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";

export interface DefaultProjectPluginCatalogEntry {
  readonly project_plugin_id: ProjectPluginId;
  readonly manifest: { readonly plugin_uuid: string };
}

/**
 * Resolves the plugin UUIDs a new project or personal space starts with (Decision 66 / D-01, Q5) to their catalog
 * `project_plugin_id`s in the given order. The UUID list is release configuration (`defaultProjectPlugins` of the active
 * release profile), handed in by the Host; this module holds no plugin identity. Stored as ordinary membership and freely
 * removable afterwards. An empty list gives no defaults.
 */
export function defaultInitialProjectPluginIds(
  catalog: readonly DefaultProjectPluginCatalogEntry[],
  uuids: readonly string[],
): ProjectPluginId[] {
  const byUuid = new Map(catalog.map(entry => [entry.manifest.plugin_uuid, entry.project_plugin_id]));
  const result: ProjectPluginId[] = [];
  for (const uuid of uuids) {
    const id = byUuid.get(uuid);
    if (id !== undefined && !result.includes(id)) result.push(id);
  }
  return result;
}

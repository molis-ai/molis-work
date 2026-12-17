import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownerFileSegments } from "./plugin-owner-files-paths.js";
import type { PluginPlatformHome } from "./home-side.js";

export interface PluginOwnerFilesEntry {
  readonly definition: PluginDefinition;
}

/**
 * The Home-level definitions' files, checked before any managed owner IO or initializer (Shelf, `ShelfPart`; a project plugin that declares
 * them is refused by `assertHomeOnlyDeclarations`). A definition's files are what its Manifest declares (`owner_files`), in its own folder
 * `<root>/plugin-files/<plugin_uuid>/`: the UUID alone places them, so no two plugins can share one and nothing here needs a registry.
 */
export function assertOwnerFilesEntries(homeEntries: readonly PluginOwnerFilesEntry[], home: PluginPlatformHome | null): void {
  for (const entry of homeEntries) {
    const { definition } = entry, files = definition.manifest.owner_files;
    if (!files) continue;
    const id = definition.manifest.plugin_uuid;
    if (!home) throw new Error(`Owner files for plugin ${id} require a Home`);
    const permissions = new Set(definition.manifest.permissions.map(item => item.permission));
    for (const permission of ["storage:private", files.read_permission, files.write_permission]) {
      if (!permission || !permissions.has(permission)) throw pluginErrors.declaration_invalid(`Plugin ${id} did not declare file permission ${permission}`, { key: "common.error.invalid" });
    }
    if (!Array.isArray(files.entries) || !files.entries.length) throw pluginErrors.declaration_invalid("Owner files require at least one top-level entry", { key: "common.error.invalid" });
    const names = new Set<string>();
    for (const item of files.entries) {
      if (ownerFileSegments(item.name).length !== 1 || !["file", "directory"].includes(item.kind) || names.has(item.name)) {
        throw pluginErrors.declaration_invalid("Owner file entries must be unique top-level files or directories", { key: "common.error.invalid" });
      }
      names.add(item.name);
    }
  }
}

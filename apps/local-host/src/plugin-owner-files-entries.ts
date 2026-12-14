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
    if (!home) throw new Error(`插件 ${id} 的文件服务需要 Home`);
    const permissions = new Set(definition.manifest.permissions.map(item => item.permission));
    for (const permission of ["storage:private", files.read_permission, files.write_permission]) {
      if (!permission || !permissions.has(permission)) throw pluginErrors.declaration_invalid(`插件 ${id} 未声明文件权限 ${permission}`);
    }
    if (!Array.isArray(files.entries) || !files.entries.length) throw pluginErrors.declaration_invalid("主人文件声明至少需要一个顶层条目");
    const names = new Set<string>();
    for (const item of files.entries) {
      if (ownerFileSegments(item.name).length !== 1 || !["file", "directory"].includes(item.kind) || names.has(item.name)) {
        throw pluginErrors.declaration_invalid("主人文件条目必须是名称唯一的顶层普通文件或目录");
      }
      names.add(item.name);
    }
  }
}

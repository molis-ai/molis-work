import { homeDefinitionEntries } from "./plugin-registry.js";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertHomeOnlyDeclarations } from "./plugin-declared-services.js";
import { ownerFileSegments } from "./plugin-owner-files-paths.js";
import type { PluginPlatformHome } from "./home-side.js";

export interface PluginOwnerFilesEntry {
  readonly definition: PluginDefinition;
}
/**
 * The same catalog used by the Home supervisor, without starting any instance. Fixtures run per partition, never in the Home.
 */
export function homeOwnerFilesEntries(): PluginOwnerFilesEntry[] {
  return homeDefinitionEntries();
}

/**
 * Both scopes are checked together before any managed owner IO or initializer. A definition's files are what its Manifest declares
 * (`owner_files`), in its own folder `<root>/plugin-files/<plugin_uuid>/`: the UUID alone places them, so no two plugins can share one and
 * nothing here needs a registry. A project plugin that declares them is refused.
 */
export function assertOwnerFilesEntries(homeEntries: readonly PluginOwnerFilesEntry[], projectEntries: readonly PluginOwnerFilesEntry[], home: PluginPlatformHome | null): void {
  assertHomeOnlyDeclarations(projectEntries);
  // Without a Home no Home instance starts, so only the project list has anything to check.
  const all = [...home ? homeEntries : [], ...projectEntries];
  for (const entry of all) {
    const { definition } = entry, files = definition.manifest.owner_files;
    if (!files) continue;
    const id = definition.manifest.plugin_uuid;
    if (projectEntries.includes(entry)) continue;
    if (!home) throw new Error(`插件 ${id} 的文件服务需要 Home`);
    if (definition.execution === "sandbox") throw new Error(`代码包 ${id} 不在宿主的启动名单里声明主人文件服务：它的文件走按安装分开的文件端口`);
    const permissions = new Set(definition.manifest.permissions.map(item => item.permission));
    for (const permission of ["storage:private", files.read_permission, files.write_permission]) {
      if (!permission || !permissions.has(permission)) throw new Error(`插件 ${id} 未声明文件权限 ${permission}`);
    }
    if (!Array.isArray(files.entries) || !files.entries.length) throw new Error("主人文件声明至少需要一个顶层条目");
    const names = new Set<string>();
    for (const item of files.entries) {
      if (ownerFileSegments(item.name).length !== 1 || !["file", "directory"].includes(item.kind) || names.has(item.name)) {
        throw new Error("主人文件条目必须是名称唯一的顶层普通文件或目录");
      }
      names.add(item.name);
    }
  }
}

import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pluginErrors, type PluginDefinition, type PluginOwnerFilesClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginOwnerFilesClient } from "@molis-ai/molis-work-plugin-runtime";
import { partitionRoot, partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginOrPlatformId, isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isOwnerFilesSegment, OWNER_FILES_DIRECTORY, preparedOwnerFilesBase, removeOwnerFiles } from "@molis-ai/molis-work-storage";
import { openPluginOwnerFiles } from "./plugin-owner-files.js";

// The declared files of a plugin (`owner_files`, S-64): the one path rule for an owner's files, `<root>/plugin-files/<owner>/` in `packages/storage`
// (`ownerFilesBase`), with the plugin's UUID as the owner and the declared entries directly inside. In a partition the root is the partition
// (`partitionRoot`: personal-space/ or projects/<project>/; deleting it deletes the files with it); for a Home instance it is the Home. The folder
// has one owner, kept by Plugin Runtime on the install row (`holds_owner_files`): the installation whose version first declared files, through
// its later versions and an uninstall that keeps the data. A package of another publisher that declares files is refused, at install and at a
// version change, while it is held; one that declares none may run beside it and never opens the folder. Only the owner's uninstall or discard
// that keeps nothing removes it (`cleanup.owner_files`, handed to the executors' `uninstalled` and `keptDataDiscarded`), at once, whoever else is
// installed under the UUID, in the Home and in every partition on disk (`ownerFilesRoots`); another publisher's uninstall, discard or reinstall
// cleanup never touches it. One that keeps it leaves the folder to the same installation, which a reinstall reuses, as it does the private data.

/** Where an installation runs: a partition, or the Home (`project_id: null`). */
export interface PluginOwnerFilesScope {
  readonly home?: { readonly directory: string } | null;
  readonly project_id: string | null;
}

/**
 * The root an installation's files sit under: its project's partition, or the Home for the Home Runtime (`project_id: null`). Resolved through
 * the Home's real path, so the containment checks in `packages/storage` compare real paths.
 */
export function ownerFilesRoot(homeDirectory: string, projectId: string | null): string {
  const home = realpathSync(homeDirectory);
  if (projectId === null) return home;
  if (!isOwnerFilesSegment(projectId)) throw pluginErrors.declaration_invalid("插件的主人文件根需要项目 ID 是一个普通目录名");
  return partitionRoot(home, projectId);
}

/**
 * A plugin's declared files (`owner_files`, S-64), for every plugin alike, shipped or installed: under `<root>/plugin-files/<plugin_uuid>/`, where
 * the root is the partition the instance runs in (the Home for a Home instance); the folder is made on the first write, and deleting the
 * partition deletes it with it. A per-partition
 * instance's are its own partition's, never another's. The UUID is the one the Host started this definition under, never one the plugin names.
 * Code run in the ExtensionHost is not told where they are: its `rootPath()` is refused (RAC-354). `base` is for the trusted shell only.
 */
export function pluginOwnerFilesFor(scope: PluginOwnerFilesScope & { readonly partitionScope?: { readonly install_id: string; readonly partition_id: string } },
  definition: PluginDefinition, context: Pick<PluginStartContext, "install_id" | "installation_generation" | "requireGrant">, assertActive: () => void): { readonly client: PluginOwnerFilesClient; readonly base: string } | undefined {
  const declaration = definition.manifest.owner_files;
  if (declaration === undefined) return undefined;
  // The folder's name is its owner: a plugin's UUID, or a platform part's own `system.` id (Shelf's files are `plugin-files/system.shelf/`).
  // No package installs under that prefix (S-reserved-host-prefix), so a package's folder is always its UUID.
  if (!isPluginOrPlatformId(definition.manifest.plugin_uuid)) throw pluginErrors.declaration_invalid("主人文件夹只按插件 UUID 或平台部件自己的 system. 名字存放");
  if (scope.partitionScope && (scope.partitionScope.install_id !== context.install_id || scope.partitionScope.partition_id !== scope.project_id)) {
    throw pluginErrors.declaration_invalid(`插件 ${definition.manifest.plugin_uuid} 的文件只给它在这个分区里的实例`);
  }
  if (!scope.home) throw pluginErrors.declaration_invalid(`插件 ${definition.manifest.plugin_uuid} 声明了主人文件，但这个插件平台没有 Home`);
  const base = preparedOwnerFilesBase(ownerFilesRoot(scope.home.directory, scope.project_id), definition.manifest.plugin_uuid);
  const { client } = createPluginOwnerFilesClient(definition.manifest, declaration, openPluginOwnerFiles(base, declaration),
    { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission) },
    definition.execution === "sandbox" ? undefined : base);
  return { client, base };
}

/**
 * Every root an owner's folder may sit under: the Home, and each partition root on disk (`partitionRootsOnDisk`, the personal space and every
 * project, staging and deletion directories too). A partition root that is a link is skipped, as `discardPartitionLibraries` skips it: it is not
 * one of the Home's own, so nothing outside the Home is touched.
 */
export function ownerFilesRoots(homeDirectory: string): string[] {
  const home = realpathSync(homeDirectory);
  return [home, ...partitionRootsOnDisk(home).filter(root => lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() === false)];
}

/**
 * Every root (`ownerFilesRoots`), each checked before any is touched: a root whose `plugin-files/` is a link or resolves anywhere else is refused,
 * whether or not the owner's folder sits behind it, so a cleanup across roots never removes one root's folder and then meets a link into it from
 * another (S-partition-isolation, S-64). The refusal is this installation's to fix; nothing is moved or removed before it.
 */
export function checkedOwnerFilesRoots(homeDirectory: string): string[] {
  const roots = ownerFilesRoots(homeDirectory);
  for (const root of roots) {
    const folder = join(root, OWNER_FILES_DIRECTORY);
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || realpathSync(folder) !== folder)) {
      throw pluginErrors.declaration_invalid("存它文件的文件夹指向这个空间之外，为稳妥没有动；处理好后可以重试");
    }
  }
  return roots;
}

/**
 * The platform's cleanup when the folder's owner is uninstalled or discarded and keeps no private data (S-64): the plugin's folder in every root
 * goes, and nothing else. An installation may run in several partitions and write in each, and only its owner writes there, so none of it is left
 * without an owner. Every root is checked first (`checkedOwnerFilesRoots`) and a refusal removes nothing; then every root is tried, and the first
 * failure is thrown once all are tried, so the owner stays the owner (`holds_owner_files`) and a retry can finish it.
 */
export function removePluginOwnerFiles(homeDirectory: string, pluginUuid: string): void {
  // Only an installed package's folder is cleaned up, and a package installs under a UUID only: no other name reaches the delete.
  if (!isPluginUuid(pluginUuid)) throw pluginErrors.declaration_invalid("只清理按插件 UUID 存放的主人文件夹");
  const failures: unknown[] = [];
  for (const root of checkedOwnerFilesRoots(homeDirectory)) {
    try {
      removeOwnerFiles(root, pluginUuid);
    } catch (error) {
      failures.push(error instanceof ActionError && error.code === "actions.forbidden" ? pluginErrors.declaration_invalid(error.message) : error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

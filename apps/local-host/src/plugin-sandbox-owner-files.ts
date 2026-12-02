import { realpathSync } from "node:fs";
import { join } from "node:path";
import { pluginErrors, type PluginDefinition, type PluginOwnerFilesClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginOwnerFilesClient } from "@molis-ai/molis-work-plugin-runtime";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureOwnerFilesBase, isOwnerFilesSegment, removeOwnerFiles } from "@molis-ai/molis-work-storage";
import { openPluginOwnerFiles } from "./plugin-owner-files.js";

// The declared files of a sandboxed plugin (`owner_files`, PG-017 P2c, S-64). A shipped plugin's root is a directory of the Home its store registry holds
// for it. A sandboxed package is installed, not registered, so it has no registry entry and its root is one installation's: the one path rule for an
// owner's files, `<root>/plugin-files/<owner>/` in `packages/storage` (`ownerFilesBase`), with the installation id as the owner and `<store_name>/` inside:
// in a project the root is its partition (`partitionRoot`: personal-space/ or projects/<project>/; another project's activation of the same package has
// another root, and deleting the project deletes the files with it); on the Home Runtime it is the Home (a registered Home store, so a purge takes it).
// Another installation has another root. The client is the same one the Host's own plugins get, over the same port; the sandbox's broker reduces it to
// what a channel can carry. An uninstall that keeps no data removes the installation's folder (`removeOwnerFiles`, called from the executors'
// `uninstalled`); one that keeps it leaves the folder to the same installation id, which a reinstall reuses, as it does the private data.

/** Where a sandboxed installation runs: a project's platform, or the Home Runtime (`project_id: null`). */
export interface SandboxOwnerFilesScope {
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
  if (!isOwnerFilesSegment(projectId)) throw pluginErrors.declaration_invalid("沙箱插件的主人文件根需要项目 ID是一个普通目录名");
  return partitionRoot(home, projectId);
}

/**
 * A per-partition instance's declared files (batch 108, §5 插件文件): the same root a sandboxed installation has in that partition,
 * `<partition root>/plugin-files/<installation>/<store_name>/`, whatever runs the code; deleting the partition deletes them with it.
 */
export function partitionOwnerFilesFor(scope: SandboxOwnerFilesScope & { readonly partitionScope?: { readonly install_id: string; readonly partition_id: string } },
  definition: PluginDefinition, context: Pick<PluginStartContext, "install_id" | "installation_generation" | "requireGrant">, assertActive: () => void): { readonly client: PluginOwnerFilesClient } | undefined {
  if (!scope.partitionScope || !definition.manifest.databases?.partition || definition.manifest.owner_files === undefined) return undefined;
  if (scope.partitionScope.install_id !== context.install_id || scope.partitionScope.partition_id !== scope.project_id) {
    throw pluginErrors.declaration_invalid(`插件 ${definition.manifest.plugin_uuid} 的文件只给它在这个分区里的实例`);
  }
  return ownFiles(scope, definition, context, assertActive, true);
}

export function sandboxOwnerFilesFor(scope: SandboxOwnerFilesScope, definition: PluginDefinition,
  context: Pick<PluginStartContext, "install_id" | "installation_generation" | "requireGrant">, assertActive: () => void): { readonly client: PluginOwnerFilesClient } | undefined {
  if (definition.execution !== "sandbox" || definition.manifest.owner_files === undefined) return undefined;
  return ownFiles(scope, definition, context, assertActive, false);
}

function ownFiles(scope: SandboxOwnerFilesScope, definition: PluginDefinition,
  context: Pick<PluginStartContext, "install_id" | "installation_generation" | "requireGrant">, assertActive: () => void, located: boolean): { readonly client: PluginOwnerFilesClient } {
  const declaration = definition.manifest.owner_files!;
  if (!scope.home) throw pluginErrors.declaration_invalid(`沙箱插件 ${definition.manifest.plugin_uuid} 声明了主人文件，但这个插件平台没有 Home`);
  const base = ensureOwnerFilesBase(ownerFilesRoot(scope.home.directory, scope.project_id), context.install_id);
  // A sandboxed package is given no location: `rootPath()` answers "unavailable", and the sandbox's broker has no method for it either way.
  return createPluginOwnerFilesClient(definition.manifest, declaration, openPluginOwnerFiles(base, declaration),
    { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission) },
    located ? join(base, declaration.store_name) : undefined);
}

/**
 * The platform's cleanup when a sandboxed installation is uninstalled and keeps no private data: its folder goes, and nothing else (S-64). A folder
 * that is not where the Host made it is refused as this installation's to fix, so the uninstall record stays and a retry can finish it.
 */
export function removeInstallationFiles(homeDirectory: string, projectId: string | null, installId: string): void {
  try {
    removeOwnerFiles(ownerFilesRoot(homeDirectory, projectId), installId);
  } catch (error) {
    if (error instanceof ActionError && error.code === "actions.forbidden") throw pluginErrors.declaration_invalid(error.message);
    throw error;
  }
}

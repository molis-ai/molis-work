import { realpathSync } from "node:fs";
import type { HomePluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { applySqliteBaseline, openLibraryFile, pluginLibraryFile, type PartitionLibrary } from "@molis-ai/molis-work-storage";

/** A Home-level plugin's library file: `<Home>/libraries/<plugin_uuid>.db`, the same rule as in a partition (`pluginLibraryFile`). */
export function homePluginLibraryFile(home: string, pluginUuid: string): string {
  return pluginLibraryFile(realpathSync(home), pluginUuid);
}

/**
 * Opens a Home-level plugin's library at its UUID's path, made the first time with the declared tables. The name is the UUID the Host
 * started the plugin under, never one the plugin names, so no two plugins can reach the same file.
 */
export function openHomePluginLibrary(home: string, pluginUuid: string, declaration: HomePluginDatabaseDeclaration): PartitionLibrary {
  const root = realpathSync(home), file = pluginLibraryFile(root, pluginUuid);
  return openLibraryFile(root, root, file, db => applySqliteBaseline(db, file, declaration));
}

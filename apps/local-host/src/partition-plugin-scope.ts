import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { pluginLibraryFile, realPathThroughExisting } from "@molis-ai/molis-work-storage";

// Where one partition's files are, and the check that a path stays there (S-partition-isolation). A leaf: the assembly, the platform's
// records and the Attention reader all ask it, and it asks none of them.

/** What a per-partition instance may reach: its own partition's root and the paths under it, nothing above or beside it. */
export interface PartitionPluginScope {
  readonly partition_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  /** The partition's root, resolved (`partitionRoot`). */
  readonly root: string;
  /** `<partition root>/libraries/<plugin_uuid>.db` (U2): named by the plugin's UUID alone, so no two plugins share one. */
  libraryPath(): string;
  /** Refuses a path that is not under this partition's root once links are resolved: another partition's library or files among them. */
  assertOwnPath(candidate: string): string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** The scope of one (plugin, partition) instance: every path is derived from `partitionRoot` and the plugin's UUID, never named by the plugin. */
export function partitionPluginScope(home: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  return scopedPartitionRoot(partitionRoot(realpathSync(home), partitionId), partitionId, pluginId, installId);
}

/** The scope of one (plugin, partition) instance in a Home-free standalone project directory (PG094-CLI-02/03). */
export function standalonePartitionPluginScope(rootDirectory: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  return scopedPartitionRoot(realpathSync(rootDirectory), partitionId, pluginId, installId);
}

function scopedPartitionRoot(root: string, partitionId: string, pluginId: string, installId: string): PartitionPluginScope {
  if (!SEGMENT.test(installId)) throw new ActionError("actions.plugin_unavailable", "Invalid installation directory name", { text_key: "common.error.unavailable" });
  const inside = (candidate: string): string => {
    const resolved = realPathThroughExisting(candidate);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
    }
    return resolved;
  };
  return Object.freeze({
    partition_id: partitionId, plugin_id: pluginId, install_id: installId, root,
    libraryPath: () => pluginLibraryFile(root, pluginId),
    assertOwnPath: inside,
  });
}

/** Verifies `candidate` stays strictly inside `partitionId`'s root under `home`, rejecting any symlink segment or outside realpath (S-partition-isolation). */
export function assertOwnPartitionFile(home: string, partitionId: string, candidate: string): string {
  const rawHome = path.resolve(home);
  const realHome = realpathSync(rawHome);
  const root = partitionRoot(realHome, partitionId);
  let normalized = path.resolve(candidate);
  if (normalized.startsWith(rawHome + path.sep)) {
    normalized = path.join(realHome, path.relative(rawHome, normalized));
  }
  if (normalized !== root && !normalized.startsWith(root + path.sep)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  const relative = path.relative(realHome, normalized);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  let current = realHome;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
    } catch (error) {
      if (error instanceof ActionError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw error;
    }
  }
  const resolved = realPathThroughExisting(normalized);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ActionError("actions.forbidden", "Plugin storage access outside its partition", { text_key: "common.error.forbidden" });
  }
  return resolved;
}

import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { listCatalogWorkspaceRoots } from "@molis-ai/molis-work-module-projects";
import { readSqliteStore } from "@molis-ai/molis-work-storage";

/**
 * The linked workspace folders a Home's project catalog lists, per partition and workspace. A leaf module: the extension-host launcher
 * reads it while sandboxing a worker, and must not pull in the permission host (that import closes a cycle back to the integration registry).
 */
export function catalogWorkspaceRoots(home: string): (partitionId?: string, workspaceId?: string) => readonly string[] {
  const catalogPath = join(home, "projects", "catalog.db");
  const outputsDirectory = join(realHome(home), "outputs");
  return (partitionId, workspaceId) => {
    if (!existsSync(catalogPath)) return [];
    try {
      return readSqliteStore(catalogPath, db => listCatalogWorkspaceRoots(db, outputsDirectory, partitionId, workspaceId));
    } catch (error) {
      if (partitionId === undefined) throw error;
      return [];
    }
  };
}

function realHome(home: string): string {
  const resolved = resolve(home);
  if (!existsSync(resolved)) return resolved;
  try { return realpathSync(resolved); } catch { return resolved; }
}

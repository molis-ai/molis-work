import { existsSync } from "node:fs";
import { join } from "node:path";
import { listCatalogWorkspaceRoots } from "@molis-ai/molis-work-module-projects";
import { readSqliteStore } from "@molis-ai/molis-work-storage";
import { homeTablesKey } from "./home-tables.js";

/**
 * The linked workspace folders a Home's project catalog lists, per partition and workspace. A leaf module: the extension-host launcher
 * reads it while sandboxing a worker, and must not pull in the permission host (that import closes a cycle back to the integration registry).
 */
export function catalogWorkspaceRoots(home: string): (partitionId?: string, workspaceId?: string) => readonly string[] {
  const catalogPath = join(home, "projects", "catalog.db");
  // The catalog names a project's own output folder under the Home in the disk's letter case (`project-catalog.ts`), and the permission
  // service takes a root only as its own real path (`C-03`): another spelling of the Home must not turn that folder into a refused root.
  const outputsDirectory = join(homeTablesKey(home), "outputs");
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

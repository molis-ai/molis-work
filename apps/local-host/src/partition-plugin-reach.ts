import { existsSync } from "node:fs";
import path from "node:path";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { BUILTIN_PLUGIN_REGISTRY } from "./plugin-registry.js";

/**
 * Reads `partitionId`'s enabled plugin keys read-only without creating `catalog.db` or waking any plugin: `undefined` when no catalog
 * exists, `null` when the catalog says the partition is not there. A catalog that cannot be read throws: that tells nothing of the partition.
 */
export function readPartitionReachSync(home: string, partitionId: string): { readonly reachable: ReadonlySet<string>; readonly disabled: ReadonlySet<string>; readonly recycled: boolean } | null | undefined {
  const catalogPath = path.join(home, "projects", "catalog.db");
  if (!existsSync(catalogPath)) return undefined;
  const storage = new LocalSqliteStorage(catalogPath, { readonly: true });
  try {
    const projects = new ProjectsModule({
      db: storage.db,
      projects_directory: path.join(home, "projects"),
      outputs_directory: path.join(home, "outputs"),
      plugins: BUILTIN_PLUGIN_REGISTRY,
    });
    const membership = projects.query.projectPluginMembership(partitionId);
    return { reachable: new Set(membership.plugins), disabled: new Set(projects.query.disabledPartitionPlugins(partitionId)), recycled: projects.recycle.isRecycled(partitionId) };
  } catch (error) {
    if ((error as { code?: string }).code === "catalog.project_not_found") return null;
    throw error;
  } finally {
    storage.close();
  }
}

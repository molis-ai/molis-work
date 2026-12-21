import { existsSync } from "node:fs";
import path from "node:path";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { BUILTIN_PLUGIN_REGISTRY } from "./plugin-registry.js";

export interface PartitionReach { readonly reachable: ReadonlySet<string>; readonly disabled: ReadonlySet<string>; readonly recycled: boolean }

/** One read-only look at the catalog, without creating `catalog.db` or waking any plugin: `undefined` when there is none. One that cannot be read throws. */
function withCatalogReach<T>(home: string, read: (projects: ProjectsModule, reachOf: (partitionId: string) => PartitionReach) => T): T | undefined {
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
    return read(projects, partitionId => ({ reachable: new Set(projects.query.projectPluginMembership(partitionId).plugins),
      disabled: new Set(projects.query.disabledPartitionPlugins(partitionId)), recycled: projects.recycle.isRecycled(partitionId) }));
  } finally {
    storage.close();
  }
}

/** `partitionId`'s enabled plugin keys: `undefined` when no catalog exists, `null` when the catalog says the partition is not there. */
export function readPartitionReachSync(home: string, partitionId: string): PartitionReach | null | undefined {
  return withCatalogReach(home, (_projects, reachOf) => {
    try { return reachOf(partitionId); }
    catch (error) {
      if ((error as { code?: string }).code === "catalog.project_not_found") return null;
      throw error;
    }
  });
}

/** The same of every live partition, the personal space among them; none when no catalog exists. */
export function readPartitionReachesSync(home: string): PartitionReach[] {
  return withCatalogReach(home, (projects, reachOf) => projects.query.listPartitions().map(({ project_id }) => reachOf(project_id))) ?? [];
}

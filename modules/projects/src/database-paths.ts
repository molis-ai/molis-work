import type { ProjectsSqliteDatabase } from "./sqlite.js";
import { PROJECT_OUTPUT_PATH_PREFIX, projectOutputDirectoryPath } from "./project-output.js";
import { projectDatabasePath } from "./project-paths.js";

/** Inspect where the catalog's projects keep their databases without opening or migrating the full catalog. */
export function listProjectDatabasePaths(db: Pick<ProjectsSqliteDatabase, "prepare">, projectsDirectory: string): string[] {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()) return [];
  const rows = db.prepare("SELECT project_id FROM projects").all() as Array<{ project_id: string }>;
  return rows.map(row => projectDatabasePath(projectsDirectory, row.project_id));
}

/**
 * Every partition the catalog lists and whether it is in the recycle bin, read without initializing anything: a whole-Home snapshot or
 * restore checks the partitions it carries against it.
 */
export function listCatalogPartitions(db: Pick<ProjectsSqliteDatabase, "prepare">): Array<{ project_id: string; recycled: boolean }> {
  const rows = db.prepare(`
    SELECT project_id, project_id IN (SELECT project_id FROM project_recycle WHERE recycled = 1) AS recycled FROM projects
  `).all() as Array<{ project_id: unknown; recycled: unknown }>;
  return rows.map(row => ({ project_id: String(row.project_id), recycled: Number(row.recycled) === 1 }));
}

/**
 * Read a partition's authorized workspace root paths (`workspaces.canonical_path`, resolving `project-output:<id>` under
 * `outputsDirectory` and excluding recycled projects when present) without initializing or mutating the catalog (`C-03`).
 */
export function listCatalogWorkspaceRoots(
  db: Pick<ProjectsSqliteDatabase, "prepare">,
  outputsDirectory: string,
  partitionId: string,
  workspaceId?: string,
): string[] {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspaces'").get()) return [];
  const hasRecycle = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project_recycle'").get());
  const recycleFilter = hasRecycle ? " AND m.project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled = 1)" : "";
  const rows = (workspaceId !== undefined
    ? db.prepare(`SELECT w.canonical_path FROM workspaces w
        JOIN workspace_project_memberships m ON m.workspace_id = w.workspace_id
        WHERE m.project_id = ? AND w.workspace_id = ?${recycleFilter}`).all(partitionId, workspaceId)
    : db.prepare(`SELECT w.canonical_path FROM workspaces w
        JOIN workspace_project_memberships m ON m.workspace_id = w.workspace_id
        WHERE m.project_id = ?${recycleFilter}`).all(partitionId)) as Array<{ canonical_path?: unknown }>;
  const roots: string[] = [];
  for (const row of rows) {
    if (typeof row.canonical_path !== "string" || row.canonical_path.length === 0) continue;
    roots.push(row.canonical_path.startsWith(PROJECT_OUTPUT_PATH_PREFIX)
      ? projectOutputDirectoryPath(outputsDirectory, row.canonical_path.slice(PROJECT_OUTPUT_PATH_PREFIX.length))
      : row.canonical_path);
  }
  return roots;
}

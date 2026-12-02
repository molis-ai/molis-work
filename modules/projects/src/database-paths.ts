import type { ProjectsSqliteDatabase } from "./sqlite.js";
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

import type {ProjectsSqliteDatabase} from './sqlite.js';
/** Read removal history once per project. A later addition takes precedence through current membership. */
export function projectPluginRemovals(db: ProjectsSqliteDatabase, projectId: string): string[] {
  const rows = db.prepare(`SELECT DISTINCT json_extract(payload_json, '$.plugin_id') AS plugin_id
    FROM project_events WHERE project_id = ? AND type = 'project.plugin_removed'`).all(projectId) as { plugin_id: string }[];
  return rows.map(row => row.plugin_id);
}

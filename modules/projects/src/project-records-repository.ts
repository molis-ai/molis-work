import type { ProjectPluginId, ProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";

import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

import { projectDatabasePath } from "./project-paths.js";
import { text, type ProjectsSqliteDatabase, type Row } from "./sqlite.js";
import type { StorageSpace } from '@molis-ai/molis-work-contracts/platform/storage';
import { recordPartitionEnablement } from './partition-enablement.js';

export interface StoredPluginMembershipFacts {
  plugins: ProjectPluginId[];
  latest_event_id: string | null;
}

/** The rows that are the project itself: `projects`, the plugins it enabled, and its events. */
export class ProjectRecordsRepository {
  constructor(private readonly db: ProjectsSqliteDatabase, private readonly projectsDirectory: string, readonly spaceId?: string,
    private readonly spaceKind?: StorageSpace['kind']) {}

  /** The person's projects: every live partition but the personal space (specs/unified-partition-plugins C2). */
  listProjects(): ProjectRecord[] {
    return this.listPartitions().filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID);
  }

  /** Every live partition, the personal space first: what a platform loop walks (sync, search, schedules, backups, upgrades, clean-up). */
  listPartitions(): ProjectRecord[] {
    return (this.db.prepare(
      "SELECT * FROM projects WHERE project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1) ORDER BY project_id <> ?, display_name COLLATE NOCASE, created_at, project_id",
    ).all(PERSONAL_SPACE_PROJECT_ID) as Row[]).map(row => ({ ...mapProject(row, this.projectsDirectory), ...(this.spaceId ? { spaceId: this.spaceId } : {}) }));
  }

  existingPartitionIds(ids: readonly string[]): ReadonlySet<string> {
    const rows = this.db.prepare(`SELECT project_id FROM projects
      WHERE project_id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM project_recycle r WHERE r.project_id=projects.project_id AND r.recycled=1)`)
      .all(JSON.stringify(ids)) as Row[];
    return new Set(rows.map(row => String(row.project_id)));
  }

  getProject(projectId: string): ProjectRecord | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE project_id = ? AND project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)").get(projectId) as Row | undefined;
    return row ? ({ ...mapProject(row, this.projectsDirectory), ...(this.spaceId ? { spaceId: this.spaceId } : {}) }) : null;
  }

  insertProject(record: ProjectRecord): void {
    if (record.spaceId && record.spaceId !== this.spaceId) throw new ActionError("projects.space_ownership_mismatch", "SPACE_OWNERSHIP_MISMATCH", { kind: "forbidden", text_key: "common.error.forbidden" });
    this.db.prepare(`
      INSERT INTO projects (
        project_id, display_name, source,
        data_class, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      record.project_id,
      record.display_name,
      "created",
      record.data_class,
      record.created_at,
      record.updated_at,
    );
  }

  removeProject(projectId: string): number {
    return Number(this.db.prepare("DELETE FROM projects WHERE project_id = ?").run(projectId).changes);
  }

  listProjectPlugins(projectId: string): ProjectPluginId[] {
    return (this.db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id = ? ORDER BY plugin_id")
      .all(projectId) as { plugin_id: ProjectPluginId }[]).map(row => row.plugin_id);
  }

  addProjectPlugin(projectId: string, pluginId: ProjectPluginId, at: string, actorId: string): boolean {
    const activeChanged = Number(this.db.prepare("INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .run(projectId, pluginId, at, actorId).changes) > 0;
    // Only a real join is a choice to record: a member already here (on, or 「停用」) keeps its state, so what goes up always matches it.
    if (activeChanged) recordPartitionEnablement(this.db, projectId, pluginId, true, at);
    return activeChanged;
  }

  /** The members the person switched off here (「停用」), still members of the partition; `ORDER BY plugin_id`. */
  listDisabledPartitionPlugins(partitionId: string): ProjectPluginId[] {
    return (this.db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id = ? AND disabled_at IS NOT NULL ORDER BY plugin_id")
      .all(partitionId) as { plugin_id: ProjectPluginId }[]).map(row => row.plugin_id);
  }

  /** Records or clears the person's 「停用」 of one member here; false when it is not a member or already so. */
  setPartitionPluginDisabled(partitionId: string, pluginId: ProjectPluginId, change: { disabled: boolean; at: string; by: string }): boolean {
    const changes = change.disabled
      ? this.db.prepare("UPDATE partition_plugins SET disabled_at = ?, disabled_by = ? WHERE partition_id = ? AND plugin_id = ? AND disabled_at IS NULL")
        .run(change.at, change.by, partitionId, pluginId).changes
      : this.db.prepare("UPDATE partition_plugins SET disabled_at = NULL, disabled_by = NULL WHERE partition_id = ? AND plugin_id = ? AND disabled_at IS NOT NULL")
        .run(partitionId, pluginId).changes;
    if (Number(changes) > 0 && this.spaceKind!=='team') recordPartitionEnablement(this.db, partitionId, pluginId, !change.disabled, change.at);
    return Number(changes) > 0;
  }

  removeProjectPlugin(projectId: string, pluginId: ProjectPluginId, at: string): boolean {
    const activeChanged = Number(this.db.prepare("DELETE FROM partition_plugins WHERE partition_id = ? AND plugin_id = ?")
      .run(projectId, pluginId).changes) > 0;
    if (activeChanged) recordPartitionEnablement(this.db, projectId, pluginId, false, at);
    return activeChanged;
  }

  /**
   * A live project's stored members and latest member add or remove, in one statement; null when there is no such project. The latest
   * event is what lets a revision tell an add-then-remove from no change. The list keeps `ORDER BY plugin_id`.
   */
  pluginMembershipFacts(projectId: string): StoredPluginMembershipFacts | null {
    // The append order (rowid) is independent of the supplied clock and event id.
    const rows = this.db.prepare(`
      SELECT 'project' AS kind, (
        SELECT event_id FROM project_events
        WHERE project_id = ?1 AND type IN ('project.plugin_added', 'project.plugin_removed')
        ORDER BY rowid DESC LIMIT 1
      ) AS value
      FROM projects WHERE project_id = ?1 AND project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)
      UNION ALL SELECT 'plugin', plugin_id FROM partition_plugins WHERE partition_id = ?1
      ORDER BY kind, value
    `).all(projectId) as { kind: "project" | "plugin"; value: string | null }[];
    const project = rows.find(row => row.kind === "project");
    if (!project) return null;
    return { plugins: rows.filter(row => row.kind === "plugin").map(row => text(row.value)), latest_event_id: project.value == null ? null : text(project.value) };
  }

  renameProject(projectId: string, displayName: string, updatedAt: string): void {
    this.db.prepare("UPDATE projects SET display_name = ?, updated_at = ? WHERE project_id = ?")
      .run(displayName, updatedAt, projectId);
  }

  touchProject(projectId: string, updatedAt: string): void {
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE project_id = ?").run(updatedAt, projectId);
  }

  appendEvent(input: {
    event_id: string;
    project_id: string;
    type: string;
    actor_id: string;
    payload: Record<string, unknown>;
    created_at: string;
  }): void {
    this.db.prepare(`
      INSERT INTO project_events (event_id, project_id, type, actor_id, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      input.event_id,
      input.project_id,
      input.type,
      input.actor_id,
      JSON.stringify(input.payload),
      input.created_at,
    );
  }
}

function projectDataClass(_value: unknown): ProjectRecord["data_class"] {
  return "user";
}

function mapProject(row: Row, projectsDirectory: string): ProjectRecord {
  return {
    project_id: text(row.project_id),
    display_name: text(row.display_name),
    database_path: projectDatabasePath(projectsDirectory, text(row.project_id)),
    source: "created",
    data_class: projectDataClass(row.data_class),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
  };
}

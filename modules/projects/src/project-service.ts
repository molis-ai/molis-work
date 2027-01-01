import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { projectCatalogErrors as errors } from "@molis-ai/molis-work-contracts/modules/projects";
import type {
  ProjectPluginInput,
  ProjectDeletionReceipt,
  ProjectPluginId,
  ProjectPluginMembership,
  ProjectPluginRegistry,
  ProjectRecord,
  ProjectSelection,
  SetPartitionPluginsInput,
  VersionedPartitionPluginMembership,
  VersionedProjectPluginMembership,
} from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";

import { deletionRecord, type StoredProjectDeletion } from "./deletions.js";
import { insertProjectOutput } from "./project-output.js";
import { assertOrdinaryPartition, projectDatabasePath } from "./project-paths.js";
import { recordPartitionEnablement } from "./replication.js";
import { markTeamProjectTitleDraft, type ProjectsRepository } from "./repository.js";
import {
  appendCatalogEvent,
  requiredActorId,
  requiredProjectId,
  text,
  withReadTransaction,
  withTransaction,
  type ProjectsSqliteDatabase,
  type Row,
} from "./sqlite.js";

export interface DefaultProjectPluginCatalogEntry {
  readonly manifest: { readonly plugin_uuid: string };
}

/** Release-profile defaults (Q5), restricted to installed UUIDs and kept in profile order. */
export function defaultInitialProjectPluginIds(
  catalog: readonly DefaultProjectPluginCatalogEntry[],
  uuids: readonly string[],
): ProjectPluginId[] {
  const installed = new Set(catalog.map(entry => entry.manifest.plugin_uuid));
  return [...new Set(uuids)].filter(uuid => installed.has(uuid));
}

/** Read removal history once per project. A later addition takes precedence through current membership. */
export function projectPluginRemovals(db: ProjectsSqliteDatabase, projectId: string): string[] {
  const rows = db.prepare(`SELECT DISTINCT json_extract(payload_json, '$.plugin_id') AS plugin_id
    FROM project_events WHERE project_id = ? AND type = 'project.plugin_removed'`).all(projectId) as { plugin_id: string }[];
  return rows.map(row => row.plugin_id);
}

function mapProject(row: Row, projectsDirectory: string, spaceId?: string): ProjectRecord {
  const projectId = text(row.project_id);
  return {
    project_id: projectId,
    ...(spaceId ? { spaceId } : {}),
    display_name: text(row.display_name),
    database_path: projectDatabasePath(projectsDirectory, projectId),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
  };
}

/** The rows that are the project itself: `projects`, the plugins it enabled, and its events. */
export function createProjectRecordsStore(
  db: ProjectsSqliteDatabase,
  projectsDirectory: string,
  spaceId?: string,
  spaceKind?: StorageSpace["kind"],
) {
  const listPartitions = (): ProjectRecord[] =>
    (db.prepare(
      "SELECT * FROM projects WHERE project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1) ORDER BY project_id <> ?, display_name COLLATE NOCASE, created_at, project_id",
    ).all(PERSONAL_SPACE_PROJECT_ID) as Row[]).map(row => mapProject(row, projectsDirectory, spaceId));

  return {
    spaceId,
    listProjects: () => listPartitions().filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID),
    listPartitions,
    existingPartitionIds(ids: readonly string[]): ReadonlySet<string> {
      const rows = db.prepare(`SELECT project_id FROM projects
        WHERE project_id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM project_recycle r WHERE r.project_id=projects.project_id AND r.recycled=1)`)
        .all(JSON.stringify(ids)) as Row[];
      return new Set(rows.map(row => String(row.project_id)));
    },
    getProject(projectId: string): ProjectRecord | null {
      const row = db.prepare("SELECT * FROM projects WHERE project_id = ? AND project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)").get(projectId) as Row | undefined;
      return row ? mapProject(row, projectsDirectory, spaceId) : null;
    },
    insertProject(record: ProjectRecord): void {
      if (record.spaceId && record.spaceId !== spaceId) {
        throw new ActionError("projects.space_ownership_mismatch", "SPACE_OWNERSHIP_MISMATCH", { kind: "forbidden", text_key: "common.error.forbidden" });
      }
      db.prepare("INSERT INTO projects (project_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run(record.project_id, record.display_name, record.created_at, record.updated_at);
    },
    removeProject: (projectId: string) => Number(db.prepare("DELETE FROM projects WHERE project_id = ?").run(projectId).changes),
    listProjectPlugins: (projectId: string): ProjectPluginId[] =>
      (db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id = ? ORDER BY plugin_id")
        .all(projectId) as { plugin_id: ProjectPluginId }[]).map(row => row.plugin_id),
    addProjectPlugin(projectId: string, pluginId: ProjectPluginId, at: string, actorId: string): boolean {
      const activeChanged = Number(db.prepare("INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
        .run(projectId, pluginId, at, actorId).changes) > 0;
      if (activeChanged) recordPartitionEnablement(db, projectId, pluginId, true, at);
      return activeChanged;
    },
    listDisabledPartitionPlugins: (partitionId: string): ProjectPluginId[] =>
      (db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id = ? AND disabled_at IS NOT NULL ORDER BY plugin_id")
        .all(partitionId) as { plugin_id: ProjectPluginId }[]).map(row => row.plugin_id),
    setPartitionPluginDisabled(partitionId: string, pluginId: ProjectPluginId, change: { disabled: boolean; at: string; by: string }): boolean {
      const changes = change.disabled
        ? db.prepare("UPDATE partition_plugins SET disabled_at = ?, disabled_by = ? WHERE partition_id = ? AND plugin_id = ? AND disabled_at IS NULL")
          .run(change.at, change.by, partitionId, pluginId).changes
        : db.prepare("UPDATE partition_plugins SET disabled_at = NULL, disabled_by = NULL WHERE partition_id = ? AND plugin_id = ? AND disabled_at IS NOT NULL")
          .run(partitionId, pluginId).changes;
      if (Number(changes) > 0 && spaceKind !== "team") recordPartitionEnablement(db, partitionId, pluginId, !change.disabled, change.at);
      return Number(changes) > 0;
    },
    removeProjectPlugin(projectId: string, pluginId: ProjectPluginId, at: string): boolean {
      const activeChanged = Number(db.prepare("DELETE FROM partition_plugins WHERE partition_id = ? AND plugin_id = ?")
        .run(projectId, pluginId).changes) > 0;
      if (activeChanged) recordPartitionEnablement(db, projectId, pluginId, false, at);
      return activeChanged;
    },
    pluginMembershipFacts(projectId: string): { plugins: ProjectPluginId[]; switched_off: ProjectPluginId[]; latest_event_id: string | null } | null {
      const rows = db.prepare(`
        SELECT 'project' AS kind, (
          SELECT event_id FROM project_events
          WHERE project_id = ?1 AND type IN ('project.plugin_added', 'project.plugin_removed')
          ORDER BY rowid DESC LIMIT 1
        ) AS value
        FROM projects WHERE project_id = ?1 AND project_id NOT IN (SELECT project_id FROM project_recycle WHERE recycled=1)
        UNION ALL SELECT 'plugin', plugin_id FROM partition_plugins WHERE partition_id = ?1
        UNION ALL SELECT 'off', plugin_id FROM partition_plugins WHERE partition_id = ?1 AND disabled_at IS NOT NULL
        ORDER BY kind, value
      `).all(projectId) as { kind: "project" | "plugin" | "off"; value: string | null }[];
      const project = rows.find(row => row.kind === "project");
      if (!project) return null;
      return {
        plugins: rows.filter(row => row.kind === "plugin").map(row => text(row.value)),
        switched_off: rows.filter(row => row.kind === "off").map(row => text(row.value)),
        latest_event_id: project.value == null ? null : text(project.value),
      };
    },
    renameProject: (projectId: string, displayName: string, updatedAt: string) =>
      void db.prepare("UPDATE projects SET display_name = ?, updated_at = ? WHERE project_id = ?").run(displayName, updatedAt, projectId),
    touchProject: (projectId: string, updatedAt: string) =>
      void db.prepare("UPDATE projects SET updated_at = ? WHERE project_id = ?").run(updatedAt, projectId),
    appendEvent: (input: Parameters<typeof appendCatalogEvent>[1]) => appendCatalogEvent(db, input),
  };
}

export interface ProjectRecordDraftInput {
  project_id?: string;
  display_name: string;
  /** Only Home initialization's provisioning of the personal space sets this; every other record refuses the reserved id. */
  reserved_partition?: true;
}

function assertRegisteredPlugin(plugins: ProjectPluginRegistry, pluginId: string, message: string, key: string): void {
  if (!isPluginUuid(pluginId) || !plugins.has(pluginId)) throw errors.plugin_not_found(message, { key });
}

function isRecoverableTitle(trackTeamDrafts: boolean, actor: string, author: PermissionCaller): boolean {
  return trackTeamDrafts && actor === LOCAL_PERSON_ACTOR_ID && isDirectHuman(author);
}

function collectPluginRemovals(plugins: ProjectPluginRegistry, stored: readonly ProjectPluginId[], rootId: ProjectPluginId): Set<ProjectPluginId> {
  // Only what a member cannot work without takes it along; an optional companion leaves it in place (V10).
  const requires = (id: ProjectPluginId) => plugins.requires?.(id) ?? plugins.companions(id);
  const removing = new Set<ProjectPluginId>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of stored) {
      if (removing.has(id)) continue;
      if (requires(id).some((companion) => removing.has(companion))) {
        removing.add(id);
        changed = true;
      }
    }
  }
  return removing;
}

export class ProjectService {
  constructor(
    private readonly repository: ProjectsRepository,
    private readonly projectsDirectory: string,
    private readonly now: () => string,
    private readonly id: (prefix: string) => string,
    /** Which Plugins exist is a Host fact. Projects only validates against it. */
    private readonly plugins: ProjectPluginRegistry,
    private readonly trackTeamDrafts: boolean,
  ) {}

  list(): ProjectRecord[] {
    return this.repository.projects.listProjects();
  }

  partitions(): ProjectRecord[] {
    return this.repository.projects.listPartitions();
  }

  existingPartitionIds(ids: readonly string[]): ReadonlySet<string> {
    return this.repository.projects.existingPartitionIds(ids);
  }

  selections(): ProjectSelection[] {
    return this.list().map((project) => ({ project_id: project.project_id, display_name: project.display_name }));
  }

  get(projectId: string): ProjectRecord {
    const normalized = requiredProjectId(projectId);
    const project = this.repository.projects.getProject(normalized);
    if (!project) throw errors.project_not_found(`Project not found: ${normalized}`, { key: "workbench.index.project-not-found" });
    return project;
  }

  prepareRecord(input: ProjectRecordDraftInput): ProjectRecord {
    if (!input.reserved_partition) assertOrdinaryPartition(input.project_id, "create");
    const projectId = input.project_id?.trim() || this.id("project");
    const displayName = this.requiredName(input.display_name);
    const at = this.now();
    return {
      project_id: projectId,
      ...(this.repository.projects.spaceId ? { spaceId: this.repository.projects.spaceId } : {}),
      display_name: displayName,
      database_path: projectDatabasePath(this.projectsDirectory, projectId),
      created_at: at,
      updated_at: at,
    };
  }

  register(record: ProjectRecord, eventType: string, actorId: string, author?: PermissionCaller): void {
    this.repository.transaction(() => {
      const recoverTitle = eventType === "project.created" && author?.project_id === null
        && isRecoverableTitle(this.trackTeamDrafts, actorId, author);
      this.repository.projects.insertProject(record);
      for (const pluginId of new Set(this.plugins.initial?.(record.project_id) ?? [])) {
        assertRegisteredPlugin(this.plugins, pluginId, "Default project plugin is not registered", "common.error.invalid");
        this.repository.projects.addProjectPlugin(record.project_id, pluginId, record.created_at, requiredActorId(actorId));
      }
      const eventId = this.appendEvent(record.project_id, eventType, requiredActorId(actorId), {
        project_id: record.project_id,
        ...(recoverTitle ? { display_name: record.display_name } : {}),
      });
      if (recoverTitle) markTeamProjectTitleDraft(this.repository.db, record.project_id, eventId);
      insertProjectOutput(this.repository.db, record.project_id, record.created_at, requiredActorId(actorId));
    });
  }

  rollbackRegistration(projectId: string): void {
    const id = requiredProjectId(projectId);
    this.repository.transaction(() => {
      this.repository.workspaces.removeWorkspaceMembershipsForProject(id);
      this.repository.projects.removeProject(id);
    });
  }

  listPlugins(projectId: string): ProjectPluginId[] {
    return this.repository.projects.listProjectPlugins(this.get(projectId).project_id);
  }

  /** The members that are off here: switched off by the person, or held back by the Host for now. Every reader of what a partition runs asks this. */
  disabledPlugins(partitionId: string): ProjectPluginId[] {
    const id = this.get(partitionId).project_id, off = this.repository.projects.listDisabledPartitionPlugins(id), held = this.plugins.heldBack?.(id);
    return held?.size ? this.repository.projects.listProjectPlugins(id).filter(plugin => held.has(plugin) || off.includes(plugin)) : off;
  }

  enabledPlugins(partitionId: string): ProjectPluginId[] {
    const off = new Set(this.disabledPlugins(partitionId));
    return this.listPlugins(partitionId).filter(id => !off.has(id));
  }

  setPluginDisabled(partitionId: string, pluginId: ProjectPluginId, actorId: string, disabled: boolean): boolean {
    const partition = this.get(partitionId), actor = requiredActorId(actorId);
    if (!isPluginUuid(pluginId)) throw errors.plugin_not_found("Invalid project plugin UUID", { key: "common.error.invalid" });
    if (!disabled) this.plugins.assertMayJoin?.(pluginId, partition.project_id);
    return this.repository.projects.setPartitionPluginDisabled(partition.project_id, pluginId, { disabled, at: this.now(), by: actor });
  }

  pluginMembership(projectId: string): ProjectPluginMembership {
    return { plugins: this.listPlugins(projectId) };
  }

  pluginMembershipWithLatestEvent(projectId: string): { membership: ProjectPluginMembership; switched_off: ProjectPluginId[]; latest_event_id: string | null } {
    const normalized = requiredProjectId(projectId);
    const facts = this.repository.projects.pluginMembershipFacts(normalized);
    if (!facts) throw errors.project_not_found(`Project not found: ${normalized}`, { key: "workbench.index.project-not-found" });
    return { membership: { plugins: facts.plugins }, switched_off: facts.switched_off, latest_event_id: facts.latest_event_id };
  }

  addPlugin(input: ProjectPluginInput): ProjectPluginId[] {
    const project = this.get(input.project_id);
    const actor = requiredActorId(input.actor_id);
    assertRegisteredPlugin(this.plugins, input.plugin_id, "Project plugin not found", "workbench.projects.error.plugin-not-found");
    return this.repository.transaction(() => {
      const at = this.now();
      for (const pluginId of [input.plugin_id, ...this.plugins.companions(input.plugin_id)]) {
        this.plugins.assertMayJoin?.(pluginId, project.project_id);
        if (this.repository.projects.addProjectPlugin(project.project_id, pluginId, at, actor)) {
          this.appendEvent(project.project_id, "project.plugin_added", actor, { plugin_id: pluginId });
        }
      }
      return this.listPlugins(project.project_id);
    });
  }

  removePlugin(input: ProjectPluginInput): ProjectPluginMembership {
    const project = this.get(input.project_id);
    const actor = requiredActorId(input.actor_id);
    assertRegisteredPlugin(this.plugins, input.plugin_id, "Project plugin not found", "workbench.projects.error.plugin-not-found");
    return this.repository.transaction(() => {
      const removing = collectPluginRemovals(this.plugins, this.listPlugins(project.project_id), input.plugin_id);
      const at = this.now();
      for (const id of removing) {
        if (this.repository.projects.removeProjectPlugin(project.project_id, id, at)) {
          this.appendEvent(project.project_id, "project.plugin_removed", actor, { plugin_id: id });
        }
      }
      return { plugins: this.listPlugins(project.project_id) };
    });
  }

  rename(projectId: string, displayName: string, actorId: string, _expectedDisplayName?: string, author?: PermissionCaller): ProjectRecord {
    assertOrdinaryPartition(projectId, "rename");
    const nextName = this.requiredName(displayName);
    const actor = requiredActorId(actorId);
    return this.repository.transaction(() => {
      const existing = this.get(projectId);
      if (existing.display_name === nextName) return existing;
      this.repository.projects.renameProject(existing.project_id, nextName, this.now());
      const eventId = this.appendEvent(existing.project_id, "project.renamed", actor, {
        previous_display_name: existing.display_name,
        display_name: nextName,
      });
      if (author?.project_id === existing.project_id && isRecoverableTitle(this.trackTeamDrafts, actor, author)) {
        markTeamProjectTitleDraft(this.repository.db, existing.project_id, eventId);
      }
      return this.get(existing.project_id);
    });
  }

  touch(projectId: string, eventType: string, actorId: string, payload: Record<string, unknown>): ProjectRecord {
    const project = this.get(projectId);
    const actor = requiredActorId(actorId);
    this.repository.transaction(() => {
      this.repository.projects.touchProject(project.project_id, this.now());
      this.appendEvent(project.project_id, eventType, actor, payload);
    });
    return this.get(project.project_id);
  }

  appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): string {
    const eventId = this.id("project-event");
    this.repository.projects.appendEvent({
      event_id: eventId,
      project_id: requiredProjectId(projectId),
      type,
      actor_id: requiredActorId(actorId),
      payload,
      created_at: this.now(),
    });
    return eventId;
  }

  removeFacts(projectId: string): number {
    assertOrdinaryPartition(projectId, "delete");
    return this.repository.projects.removeProject(requiredProjectId(projectId));
  }

  syncStagedPlugins(projectId: string, desiredPlugins: readonly ProjectPluginId[], actorId: string, switchedOff: readonly ProjectPluginId[]): void {
    const id = requiredProjectId(projectId), actor = requiredActorId(actorId);
    const desired = new Set(desiredPlugins), disabled = new Set(switchedOff);
    if (!desiredPlugins.every(isPluginUuid) || !switchedOff.every(plugin => desired.has(plugin))) {
      throw errors.plugin_not_found("Invalid staged plugin UUID", { key: "common.error.invalid" });
    }
    // A plugin the person is only trying joins no project: one copied here goes without it, as it does without one this Home does not have.
    const joins = (pluginId: ProjectPluginId): boolean => {
      try { this.plugins.assertMayJoin?.(pluginId, id); return true; }
      catch (error) { if ((error as { code?: unknown }).code === "plugin.trial_only") return false; throw error; }
    };
    this.repository.transaction(() => {
      const at = this.now();
      for (const existing of this.repository.projects.listProjectPlugins(id)) {
        if (!desired.has(existing)) this.repository.projects.removeProjectPlugin(id, existing, at);
      }
      for (const pluginId of desired) {
        if (!this.plugins.has(pluginId) || !joins(pluginId)) continue;
        this.repository.projects.addProjectPlugin(id, pluginId, at, actor);
        this.repository.projects.setPartitionPluginDisabled(id, pluginId, { disabled: disabled.has(pluginId), at, by: actor });
      }
    });
  }

  listDeletions(): ProjectDeletionReceipt[] {
    return this.repository.deletions.listProjectDeletions();
  }

  findDeletion(actorId: string, idempotencyKey: string): StoredProjectDeletion | null {
    return this.repository.deletions.findDeletion(requiredActorId(actorId), idempotencyKey.trim());
  }

  insertDeletion(record: StoredProjectDeletion): void {
    assertOrdinaryPartition(record.project_id, "delete");
    this.repository.deletions.insertDeletion(record);
  }

  getDeletion(deletionId: string): StoredProjectDeletion {
    const record = this.repository.deletions.getDeletion(deletionId);
    if (!record) throw errors.project_storage_invalid("Project deletion record is missing", { key: "common.error.invalid" });
    return record;
  }

  updateDeletionCleanup(
    deletionId: string,
    input: { state: "complete" | "pending"; error: string | null; cleaned_at: string | null },
  ): StoredProjectDeletion {
    this.repository.deletions.updateDeletionCleanup(deletionId, input);
    return this.getDeletion(deletionId);
  }

  deletionRecord(record: StoredProjectDeletion): ProjectDeletionReceipt {
    return deletionRecord(record);
  }

  requiredName(value: string): string {
    const name = value.trim();
    if (!name) throw errors.invalid_name("Project display name is empty", { key: "workbench.project-settings.project-name-cannot-be-empty" });
    return name;
  }
}

/** Versioned plugin membership reads and writes, separate from the authorization path's membership projection. */
export function createPluginMembershipService(db: ProjectsSqliteDatabase, records: ProjectService) {
  const readSnapshot = (projectId: string): VersionedProjectPluginMembership => {
    const { membership, switched_off, latest_event_id: lastEvent } = records.pluginMembershipWithLatestEvent(projectId);
    const revision = sha256Json([projectId, [...membership.plugins].sort(), [...switched_off].sort(), lastEvent]);
    return { ...membership, ...(switched_off.length ? { switched_off } : {}), revision };
  };

  const applyChanges = (id: string, actorId: string, changes: readonly { plugin_id: string; enabled: boolean }[]) => {
    for (const change of changes) {
      const one = { project_id: id, actor_id: actorId, plugin_id: change.plugin_id };
      if (change.enabled) records.addPlugin(one);
      else records.removePlugin(one);
    }
    return readSnapshot(id);
  };

  const get = (projectId: string): VersionedProjectPluginMembership =>
    withReadTransaction(db, () => readSnapshot(projectId.trim()));

  return {
    get,
    getPartition(partitionId: string): VersionedPartitionPluginMembership {
      const id = partitionId.trim();
      return { partition_id: id, ...get(id) };
    },
    setMany(partitionId: string, actorId: string, input: SetPartitionPluginsInput): VersionedPartitionPluginMembership {
      const changes = Array.isArray(input?.changes) ? input.changes : [];
      const normalized = changes.map(change => ({
        plugin_id: typeof change?.plugin_id === "string" ? change.plugin_id.trim() : "",
        enabled: change?.enabled,
      }));
      const ids = normalized.map(change => change.plugin_id);
      if (
        !changes.length
        || new Set(ids).size !== ids.length
        || normalized.some(change => !change.plugin_id || typeof change.enabled !== "boolean")
      ) {
        throw new ActionError("actions.input_invalid", "Project membership requires a nonempty list of unique plugins", { text_key: "workbench.projects.error.plugins-required" });
      }
      return withTransaction(db, () => {
        const id = partitionId.trim();
        return { partition_id: id, ...applyChanges(id, actorId, normalized) };
      });
    },
  };
}

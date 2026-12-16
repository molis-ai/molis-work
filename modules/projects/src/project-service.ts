import { projectCatalogErrors as errors } from "@molis-ai/molis-work-contracts/modules/projects";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";

import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { insertProjectOutput } from "./project-output.js";
import type {
  AddProjectPluginInput,
  ProjectDeletionReceipt,
  ProjectPluginId,
  ProjectPluginMembership,
  ProjectPluginRegistry,
  ProjectRecord,
  ProjectSelection,
  RemoveProjectPluginInput,
} from "@molis-ai/molis-work-contracts/modules/projects";

import { projectDatabasePath } from "./project-paths.js";
import { assertOrdinaryPartition } from "./reserved-partition.js";
import { deletionRecord, type StoredProjectDeletion } from "./deletion-repository.js";
import type { ProjectsRepository } from "./repository.js";
import { markTeamProjectTitleDraft } from "./project-title-drafts.js";

export interface ProjectRecordDraftInput {
  project_id?: string;
  display_name: string;
  data_class: ProjectRecord["data_class"];
  /** Only Home initialization's provisioning of the personal space sets this; every other record refuses the reserved id. */
  reserved_partition?: true;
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
    return this.list().map((project) => ({
      project_id: project.project_id,
      display_name: project.display_name,
    }));
  }

  get(projectId: string): ProjectRecord {
    const normalized = this.requiredProjectId(projectId);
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
      ...(this.repository.projects.spaceId?{spaceId:this.repository.projects.spaceId}:{}),
      display_name: displayName,
      database_path: projectDatabasePath(this.projectsDirectory, projectId),
      source: "created",
      data_class: input.data_class,
      created_at: at,
      updated_at: at,
    };
  }

  register(record: ProjectRecord, eventType: string, actorId: string, author?: PermissionCaller): void {
    this.repository.transaction(() => {
      const recoverTitle = eventType === "project.created" && author?.project_id === null && this.recoverableTitle(record, actorId, author);
      this.repository.projects.insertProject(record);
      for (const pluginId of new Set(this.plugins.initial?.(record.project_id) ?? [])) {
        if (!isPluginUuid(pluginId) || !this.plugins.has(pluginId)) throw errors.plugin_not_found("Default project plugin is not registered", { key: "common.error.invalid" });
        this.repository.projects.addProjectPlugin(record.project_id, pluginId, record.created_at, this.requiredActorId(actorId));
      }
      const eventId = this.appendEvent(record.project_id, eventType, this.requiredActorId(actorId), {
        project_id: record.project_id, ...(recoverTitle ? { display_name: record.display_name } : {}),
      });
      if (recoverTitle) markTeamProjectTitleDraft(this.repository.db, record.project_id, eventId);
      // Every way a project is made comes here, so every project has its output from the start (§3); the folder waits until first used.
      insertProjectOutput(this.repository.db, record.project_id, record.created_at, this.requiredActorId(actorId));
    });
  }

  rollbackRegistration(projectId: string): void {
    const id = this.requiredProjectId(projectId);
    // The default location's row went in with the project; it goes with it, not left behind with no member.
    this.repository.transaction(() => {
      this.repository.workspaces.removeWorkspaceMembershipsForProject(id);
      this.repository.projects.removeProject(id);
    });
  }

  /** The members a partition stored (`partition_plugins`): what it enabled, nothing on by default elsewhere. */
  listPlugins(projectId: string): ProjectPluginId[] {
    return this.repository.projects.listProjectPlugins(this.get(projectId).project_id);
  }

  /** The members the person switched off in this partition (「停用」), kept until they enable them again. */
  disabledPlugins(partitionId: string): ProjectPluginId[] {
    return this.repository.projects.listDisabledPartitionPlugins(this.get(partitionId).project_id);
  }

  /** Records or clears the person's 「停用」 of one member here; membership is unchanged, so its revision is too. */
  setPluginDisabled(partitionId: string, pluginId: ProjectPluginId, actorId: string, disabled: boolean): boolean {
    const partition = this.get(partitionId), actor = this.requiredActorId(actorId);
    if (!isPluginUuid(pluginId)) throw errors.plugin_not_found("Invalid project plugin UUID", { key: "common.error.invalid" });
    return this.repository.projects.setPartitionPluginDisabled(partition.project_id, pluginId, { disabled, at: this.now(), by: actor });
  }

  pluginMembership(projectId: string): ProjectPluginMembership {
    return { plugins: this.listPlugins(projectId) };
  }

  /**
   * `pluginMembership` and the project's latest member add or remove from one read of the owner's rows, for a versioned read. The
   * list follows the same rules as `listPlugins`.
   */
  pluginMembershipWithLatestEvent(projectId: string): { membership: ProjectPluginMembership; latest_event_id: string | null } {
    const normalized = this.requiredProjectId(projectId);
    const facts = this.repository.projects.pluginMembershipFacts(normalized);
    if (!facts) throw errors.project_not_found(`Project not found: ${normalized}`, { key: "workbench.index.project-not-found" });
    const membership = { plugins: facts.plugins };
    return { membership, latest_event_id: facts.latest_event_id };
  }

  addPlugin(input: AddProjectPluginInput): ProjectPluginId[] {
    const project = this.get(input.project_id);
    const actor = this.requiredActorId(input.actor_id);
    if (!isPluginUuid(input.plugin_id) || !this.plugins.has(input.plugin_id)) {
      throw errors.plugin_not_found("Project plugin not found", { key: "workbench.projects.error.plugin-not-found" });
    }
    return this.repository.transaction(() => {
      const at = this.now();
      for (const pluginId of [input.plugin_id, ...this.plugins.companions(input.plugin_id)]) {
        if (this.repository.projects.addProjectPlugin(project.project_id, pluginId, at, actor)) {
          this.appendEvent(project.project_id, "project.plugin_added", actor, { plugin_id: pluginId });
        }
      }
      return this.listPlugins(project.project_id);
    });
  }

  removePlugin(input: RemoveProjectPluginInput): ProjectPluginMembership {
    const project = this.get(input.project_id);
    const actor = this.requiredActorId(input.actor_id);
    if (!isPluginUuid(input.plugin_id) || !this.plugins.has(input.plugin_id)) {
      throw errors.plugin_not_found("Project plugin not found", { key: "workbench.projects.error.plugin-not-found" });
    }
    return this.repository.transaction(() => {
      const stored = this.listPlugins(project.project_id);
      // Only what a member cannot work without takes it along; an optional companion leaves it in place (V10).
      const requires = (id: ProjectPluginId) => this.plugins.requires?.(id) ?? this.plugins.companions(id);
      const removing = new Set<ProjectPluginId>([input.plugin_id]);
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
    const actor = this.requiredActorId(actorId);
    return this.repository.transaction(() => {
      const existing = this.get(projectId);
      if (existing.display_name === nextName) return existing;
      this.repository.projects.renameProject(existing.project_id, nextName, this.now());
      const eventId = this.appendEvent(existing.project_id, "project.renamed", actor, {
        previous_display_name: existing.display_name,
        display_name: nextName,
      });
      if (author?.project_id === existing.project_id && this.recoverableTitle(existing, actor, author)) {
        markTeamProjectTitleDraft(this.repository.db, existing.project_id, eventId);
      }
      return this.get(existing.project_id);
    });
  }

  private recoverableTitle(record: ProjectRecord, actor: string, author: PermissionCaller): boolean {
    return this.trackTeamDrafts && actor === LOCAL_PERSON_ACTOR_ID && isDirectHuman(author) && record.data_class === "user";
  }

  touch(projectId: string, eventType: string, actorId: string, payload: Record<string, unknown>): ProjectRecord {
    const project = this.get(projectId);
    this.repository.transaction(() => {
      this.repository.projects.touchProject(project.project_id, this.now());
      this.appendEvent(project.project_id, eventType, this.requiredActorId(actorId), payload);
    });
    return this.get(project.project_id);
  }

  appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): string {
    const eventId = this.id("project-event");
    this.repository.projects.appendEvent({
      event_id: eventId,
      project_id: this.requiredProjectId(projectId),
      type,
      actor_id: this.requiredActorId(actorId),
      payload,
      created_at: this.now(),
    });
    return eventId;
  }

  removeFacts(projectId: string): number {
    assertOrdinaryPartition(projectId, "delete");
    return this.repository.projects.removeProject(this.requiredProjectId(projectId));
  }

  /** Synchronize a staged (hidden) project's stored plugin membership to match its source project exactly. */
  syncStagedPlugins(projectId: string, desiredPlugins: readonly ProjectPluginId[], actorId: string): void {
    const id = this.requiredProjectId(projectId);
    if (!desiredPlugins.every(isPluginUuid)) throw errors.plugin_not_found("Invalid staged plugin UUID", { key: "common.error.invalid" });
    const desired = new Set(desiredPlugins);
    this.repository.transaction(() => {
      const at = this.now();
      for (const existing of this.repository.projects.listProjectPlugins(id)) {
        if (!desired.has(existing)) {
          this.repository.projects.removeProjectPlugin(id, existing, at);
        }
      }
      for (const pluginId of desired) {
        if (!this.plugins.has(pluginId)) continue;
        this.repository.projects.addProjectPlugin(id, pluginId, at, this.requiredActorId(actorId));
      }
    });
  }

  listDeletions(): ProjectDeletionReceipt[] {
    return this.repository.deletions.listProjectDeletions();
  }

  findDeletion(actorId: string, idempotencyKey: string): StoredProjectDeletion | null {
    return this.repository.deletions.findDeletion(this.requiredActorId(actorId), idempotencyKey.trim());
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

  deletionRecord(record: StoredProjectDeletion): ProjectDeletionReceipt { return deletionRecord(record); }

  requiredName(value: string): string {
    const name = value.trim();
    if (!name) throw errors.invalid_name("Project display name is empty", { key: "workbench.project-settings.project-name-cannot-be-empty" });
    return name;
  }

  private requiredProjectId(value: string): string {
    const projectId = value.trim();
    if (!projectId) throw errors.project_not_found("Missing project ID", { key: "common.error.not-found" });
    return projectId;
  }

  private requiredActorId(value: string): string {
    const actorId = value.trim();
    if (!actorId) throw errors.user_confirmation_required("Missing actor for project operation", { key: "common.error.invalid" });
    return actorId;
  }
}

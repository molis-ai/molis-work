import { ProjectRecycle } from "./recycle.js";
import {wasProjectPluginRemoved} from "./plugin-removal.js";
import { randomUUID } from "node:crypto";
import { dirname as dirnameOf } from "node:path";
import { projectDirectoryErrors } from "@molis-ai/molis-work-contracts/modules/projects";

import type { ProjectDeletionRecord, ProjectDeletionStep, ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";

import type {
  ProjectsApplicationApi,
  ProjectsCommandApi,
  ProjectsQueryApi,
} from "@molis-ai/molis-work-contracts/modules/projects";

import {
  ProjectService,
  type ProjectRecordDraftInput,
} from "./project-service.js";
import { ProjectPluginMembershipService } from "./project-plugin-membership.js";
import type { StoredProjectDeletion } from "./deletion-repository.js";
import {
  createProjectsSchema,
  ProjectsRepository,
} from "./repository.js";
import type { ProjectsSqliteDatabase } from "./sqlite.js";
import { normalizeProjectWorkspace, ProjectWorkspaceService, type StoredDirectoryAccess } from "./workspace.js";
import { PROJECT_OUTPUT_PATH_PREFIX, prepareProjectOutputDirectory, projectOutputId } from "./project-output.js";
import { ProjectDeletionSteps } from "./deletion-steps.js";
import type { StorageSpace } from '@molis-ai/molis-work-contracts/platform/storage';

export interface ProjectsModuleOptions {
  db: ProjectsSqliteDatabase;
  /** Immutable store ownership, supplied by the Host rather than project input. */
  spaceId?: string;
  spaceKind?: StorageSpace['kind'];
  /** Where the Host keeps the project databases. The catalog stores no path: a project's is `<projects_directory>/<project_id>/molis-work.db` (W5-17). */
  projects_directory: string;
  /**
   * Where the Host keeps default locations: the realpath of the Home joined with `outputs`. The catalog stores no path for them:
   * a project's is `<outputs_directory>/<project_id>/` (specs/shared-sources-and-surfaces §3).
   */
  outputs_directory: string;
  /** The root Home, which a folder named for another device's directory may neither be in nor hold. The Home itself when absent. */
  root_home_directory?: string;
  /**
   * The person's stored read-only / read-write switch for a folder in a project, read from the unified permission service (batch 113 D-10).
   * Absent (no Home bound to a permission service yet), every folder has its default access.
   */
  directory_access?: StoredDirectoryAccess;
  now?: () => string;
  id?: (prefix: string) => string;
  /** The Plugins a project may enable and their companions; the Host derives it from what it ships. */
  plugins: ProjectPluginRegistry;
}

/**
 * Public Projects Module entrypoint. Consumers use `query` and `commands`;
 * the local composition root uses `lifecycle`; file provisioning stays with
 * the host's catalog adapter.
 */
export class ProjectsModule implements ProjectsApplicationApi {
  readonly records: ProjectService;
  readonly workspaces: ProjectWorkspaceService;
  readonly deletionSteps: ProjectDeletionSteps;
  readonly recycle: ProjectRecycle;

  readonly query: ProjectsQueryApi;
  readonly commands: Omit<ProjectsCommandApi, "renameProject"> & { renameProject: ProjectService["rename"] };

  readonly lifecycle: {
    transaction<T>(operation: () => T): T;
    prepareRecord(input: ProjectRecordDraftInput): ReturnType<ProjectService["prepareRecord"]>;
    register: ProjectService["register"];
    rollbackRegistration(projectId: string): void;
    touch(
      projectId: string,
      eventType: string,
      actorId: string,
      payload: Record<string, unknown>,
    ): ReturnType<ProjectService["touch"]>;
    appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): void;
    removeFacts(projectId: string): number;
    syncStagedPlugins(projectId: string, desiredPlugins: readonly string[], actorId: string): void;
    removeWorkspaceMembershipsForProject(projectId: string): number;
    findDeletion(actorId: string, idempotencyKey: string): StoredProjectDeletion | null;
    insertDeletion(record: StoredProjectDeletion): void;
    /** The owners of project data that must clear it after this deletion, one pending step each; in the receipt's transaction. */
    insertDeletionSteps(deletionId: string, ownerIds: readonly string[]): void;
    updateDeletionStep(deletionId: string, ownerId: string, input: { state: ProjectDeletionStep["state"]; error: string | null }): void;
    deletionSteps(deletionId: string): ProjectDeletionStep[];
    getDeletion(deletionId: string): StoredProjectDeletion;
    /** Receipts whose clean-up is not finished, oldest first; a project id narrows them to that project's. */
    pendingDeletions(projectId?: string): StoredProjectDeletion[];
    updateDeletionCleanup(
      deletionId: string,
      input: { state: "complete" | "pending"; error: string | null; cleaned_at: string | null },
    ): StoredProjectDeletion;
    deletionRecord(record: StoredProjectDeletion): ProjectDeletionRecord;
    normalizeWorkspace: typeof normalizeProjectWorkspace;
    /**
     * Before anything touches a folder of a project on disk (§3 「碰磁盘之前」): `write` for what writes or starts a process there, `read`
     * for what only reads. A default location is checked level by level and, for `write`, made; a folder the person chose is
     * answered as it is. `exists: false` means the default location is not made yet (a listing reads it as empty).
     */
    prepareWorkspaceDirectory(workspaceId: string, mode: "read" | "write"): { path: string; exists: boolean };
    upsertWorkspaceMembership: ProjectWorkspaceService["upsertMembership"];
    unlinkWorkspaceMembership: ProjectWorkspaceService["unlink"];
  };

  constructor(options: ProjectsModuleOptions) {
    const now = options.now ?? (() => new Date().toISOString());
    const id = options.id ?? ((prefix: string) => `${prefix}-${randomUUID()}`);
    const repository = new ProjectsRepository(options.db, options.projects_directory, options.outputs_directory, options.spaceId, options.spaceKind);
    this.records = new ProjectService(repository, options.projects_directory, now, id, options.plugins, options.spaceKind === "team");
    const membership = new ProjectPluginMembershipService(repository, this.records);
    this.recycle = new ProjectRecycle(options.db, now, options.projects_directory);
    this.workspaces = new ProjectWorkspaceService(repository, now, id, options.root_home_directory ?? dirnameOf(options.outputs_directory), options.directory_access);
    this.deletionSteps = new ProjectDeletionSteps(options.db, now);
    const withSteps = (receipt: StoredProjectDeletion): ProjectDeletionRecord => ({ ...this.records.deletionRecord(receipt), owner_steps: this.deletionSteps.list(receipt.deletion_id) });
    this.query = {
      wasProjectPluginRemoved:(projectId,pluginId)=>{this.records.get(projectId);return wasProjectPluginRemoved(options.db,projectId,pluginId);},
      storedProjectPluginMembership: projectId => {
        this.records.get(projectId);
        return { plugins: repository.projects.listProjectPlugins(projectId) };
      },
      projectPluginMembership: (projectId) => this.records.pluginMembership(projectId),
      projectPluginMembershipWithRevision: (projectId) => membership.get(projectId),
      partitionPluginMembership: (partitionId) => membership.getPartition(partitionId),
      listProjectPlugins: (projectId) => this.records.listPlugins(projectId),
      disabledPartitionPlugins: (partitionId) => this.records.disabledPlugins(partitionId),
      listProjects: () => this.records.list(),
      listPartitions: () => this.records.partitions(),
      existingPartitionIds: ids => this.records.existingPartitionIds(ids),
      getProject: (projectId) => this.records.get(projectId),
      selections: () => this.records.selections(),
      listWorkspaceMemberships: () => this.workspaces.listMemberships(),
      listWorkspaceDirectory: (projectId) => this.workspaces.listDirectory(projectId),
      projectDirectories: (projectId) => this.workspaces.directories(projectId),
      defaultDirectory: (projectId) => this.workspaces.defaultDirectory(projectId),
      defaultOutputDirectoryId: (projectId) => projectOutputId(repository.db, this.records.get(projectId).project_id),
      workspaceIdAt: (canonicalPath) => {
        const place = repository.workspaces.placeOf(canonicalPath);
        return place.kind === "inside-outputs" ? null : place.row?.workspace_id ?? null;
      },
      workspaceProjectSelections: (workspaceId) => repository.workspaces.workspaceProjectSelections(workspaceId),
      listProjectDeletions: () => this.records.listDeletions().map(receipt => ({ ...receipt, owner_steps: this.deletionSteps.list(receipt.deletion_id) })),
    };
    this.commands = {
      addProjectPlugin: (input) => this.records.addPlugin(input),
      removeProjectPlugin: (input) => this.records.removePlugin(input),
      setProjectPlugin: (projectId, actorId, input) => membership.set(projectId, actorId, input),
      setPartitionPlugins: (partitionId, actorId, input) => membership.setMany(partitionId, actorId, input),
      setPartitionPluginDisabled: (partitionId, pluginId, actorId, disabled) => this.records.setPluginDisabled(partitionId, pluginId, actorId, disabled),
      renameProject: (projectId, displayName, actorId, expectedDisplayName, author) => this.records.rename(projectId, displayName, actorId, expectedDisplayName, author),
      addWorkspaceProject: (input) => this.workspaces.add(input),
      changeDirectories: (input) => this.workspaces.change(input),
    };
    this.lifecycle = {
      transaction: <T>(operation: () => T) => repository.transaction(operation),
      prepareRecord: (input) => this.records.prepareRecord(input),
      register: (record, eventType, actorId, author) => this.records.register(record, eventType, actorId, author),
      rollbackRegistration: (projectId) => this.records.rollbackRegistration(projectId),
      touch: (projectId, eventType, actorId, payload) =>
        this.records.touch(projectId, eventType, actorId, payload),
      appendEvent: (projectId, type, actorId, payload) =>
        this.records.appendEvent(projectId, type, actorId, payload),
      removeFacts: (projectId) => this.records.removeFacts(projectId),
      syncStagedPlugins: (projectId, desiredPlugins, actorId) => this.records.syncStagedPlugins(projectId, desiredPlugins, actorId),
      removeWorkspaceMembershipsForProject: (projectId) =>
        repository.workspaces.removeWorkspaceMembershipsForProject(projectId),
      findDeletion: (actorId, idempotencyKey) => this.records.findDeletion(actorId, idempotencyKey),
      insertDeletion: (record) => this.records.insertDeletion(record),
      insertDeletionSteps: (deletionId, ownerIds) => this.deletionSteps.begin(deletionId, ownerIds),
      updateDeletionStep: (deletionId, ownerId, input) => this.deletionSteps.settle(deletionId, ownerId, input),
      deletionSteps: (deletionId) => this.deletionSteps.list(deletionId),
      getDeletion: (deletionId) => this.records.getDeletion(deletionId),
      pendingDeletions: (projectId) => this.records.listDeletions()
        .filter(receipt => receipt.cleanup_state === "pending" && (projectId === undefined || receipt.project_id === projectId))
        .map(receipt => this.records.getDeletion(receipt.deletion_id)),
      updateDeletionCleanup: (deletionId, input) => this.records.updateDeletionCleanup(deletionId, input),
      deletionRecord: withSteps,
      normalizeWorkspace: normalizeProjectWorkspace,
      prepareWorkspaceDirectory: (workspaceId, mode) => {
        const stored = repository.workspaces.storedPath(workspaceId);
        if (stored === null) throw projectDirectoryErrors.directory_revoked("No project has access to this directory", { key: "workbench.projects.error.directory-revoked" });
        if (!stored.startsWith(PROJECT_OUTPUT_PATH_PREFIX)) return { path: stored, exists: true };
        return prepareProjectOutputDirectory(options.outputs_directory, stored.slice(PROJECT_OUTPUT_PATH_PREFIX.length), mode);
      },
      upsertWorkspaceMembership: (workspace, projectId, actorId) =>
        this.workspaces.upsertMembership(workspace, projectId, actorId),
      unlinkWorkspaceMembership: (workspaceId, projectId, actorId) =>
        this.workspaces.unlink(workspaceId, projectId, actorId),
    };
  }
}

export {
  createProjectsSchema,
  normalizeProjectWorkspace,
  ProjectService,
  ProjectWorkspaceService,
};
export type {
  StoredDirectoryAccess,
  ProjectRecordDraftInput,
  ProjectsSqliteDatabase,
  StoredProjectDeletion,
};
export { listCatalogProjectsForUninstall } from "./installation-inspection.js";
export { MATERIAL_RECENT_USES_SCHEMA_SQL, MaterialRecentUses, type MaterialRecentCaller } from "./material-recent.js";
export {
  isProjectOutputWorkspaceId, prepareProjectOutputDirectory, projectOutputContents, projectOutputDirectoryPath, projectOutputHash, projectOutputWorkspaceId,
  removeProjectOutputDirectory,
} from "./project-output.js";
export { listCatalogPartitions, listCatalogWorkspaceRoots, listProjectDatabasePaths } from "./database-paths.js";
export {projectReplicationOwner,validatePortableProject,validateProjectSyncKey,projectPluginRequirements,installProjectReplicationJournal} from './portable-project.js';
export {partitionEnablementOwner,partitionEnablementKey,parsePartitionEnablementKey,validatePortablePartitionEnablement,assertPartitionEnablementReady,installPartitionEnablementJournal,type PortablePartitionEnablement,type PartitionEnablementOptions} from './partition-enablement.js';
export type {PortableProject,ProjectReplicationOptions} from './portable-project.js';

export { ProjectRecycle } from "./recycle.js";
export type { ProjectRecycleInput, ProjectRecycleObservation } from "./recycle.js";
export { matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath, PERSONAL_SPACE_DIRECTORY, PROJECTS_DIRECTORY, partitionDatabasePath, partitionOfDatabasePath, partitionRoot, partitionRootsOnDisk, projectDatabasePath, projectDirectoryPath, recordedStagedProjectDirectoryPath, stagedProjectDirectoryPath } from "./project-paths.js";
export { createTeamProjectTitleDraftSchema, pendingTeamProjectTitleRevisions } from "./project-title-drafts.js";
export { PROJECT_ROOT_SCHEMA_SQL, SINGLE_PROJECT_ROOT_SQL, writeProjectRoot, listProjectRoots, type ProjectRootDatabase, type ProjectRootRow } from "./project-root.js";
export {
  PROJECT_GUIDANCE, createProjectGuidance, projectGuidanceContentHash, projectGuidancePromptPrefix, PROJECT_GUIDANCE_EVENT_PREFIX, PROJECT_GUIDANCE_OBJECT_TYPE,
  PROJECT_GUIDANCE_RECEIPTS, PROJECT_GUIDANCE_SCHEMA_SQL, PROJECT_GUIDANCE_TABLES, type ProjectGuidanceJournal, type ProjectGuidancePorts, type ProjectGuidance,
} from "./project-guidance.js";
export { PROJECT_GUIDANCE_JOURNAL, projectGuidanceReplica, pendingTeamGuidanceRevisions } from "./project-guidance-replica.js";
export {
  defaultInitialProjectPluginIds,
  type DefaultProjectPluginCatalogEntry,
} from "./default-plugins.js";
